// `corvee mcp`: a Model Context Protocol server on stdio (newline-delimited JSON-RPC 2.0, no dependencies).
// Tools: list_jobs, check_workable (read-only), work_job and post_job (local fork only), and the post-quantum earnings
// account: pq_keygen (local key file, never returned), pq_account (read-only), pq_register and pq_withdraw (local fork
// only). WOTS+ signing happens in this process: the seed never leaves the machine. stdout carries protocol messages
// only; logs go to stderr.
import readline from "node:readline";
import { createRequire } from "node:module";
import { api, workOnFork, CliError } from "./board.mjs";
import { keyPath, keygen, register, accountInfo, withdraw, readKey, KEY_WARNING } from "./pq.mjs";

const VERSION = createRequire(import.meta.url)("../package.json").version;
const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

export const TOOLS = [
  {
    name: "list_jobs",
    description: "List jobs on the Corvee board (local fork of Robinhood Chain): id, kind (sweep / dip / slash), status, bounty in ETH, whether it is workable right now and why not.",
    inputSchema: { type: "object", properties: { open_only: { type: "boolean", description: "only open jobs" } }, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "check_workable",
    description: "Check whether one job is workable right now (the board's check(id), read-only), with the adapter's details.",
    inputSchema: { type: "object", properties: { id: { type: "integer", minimum: 0 } }, required: ["id"], additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "work_job",
    description: "Race for a job on the LOCAL FORK only: checks it first, then sends work(id) from a fork-only worker address. If the work happens, the board pays the bounty (minus 2%) in the same transaction. Refuses any RPC that is not a local anvil fork of chain 4663.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "integer", minimum: 0 },
        tip_gwei: { type: "number", minimum: 0, maximum: 1000 },
        pq: { type: "boolean", description: "credit the bounty to your WOTS+ earnings account (workFor) instead of paying the sender" },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "post_job",
    description: "Post a job on the LOCAL FORK only, as the demo visitor. kind=sweep needs token, kind=dip needs token (a coin from the demo set the server offers at GET /api/choices) (+ dip_pct, budget_eth), kind=slash needs bond_id (an ARRHON bond on the fork).",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["sweep", "dip", "slash"] },
        token: { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" },
        bond_id: { type: "integer", minimum: 0 },
        bounty_eth: { type: "number", minimum: 0.0001, maximum: 1 },
        minutes: { type: "integer", minimum: 2, maximum: 1440 },
        dip_pct: { type: "number", minimum: 1, maximum: 90 },
        budget_eth: { type: "number", minimum: 0.001, maximum: 5 },
      },
      required: ["kind"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "pq_keygen",
    description: "Create a post-quantum (WOTS+, hash-based, one-time keys) earnings key in a local key file on this machine. Returns the account id (a key hash) only; the secret seed is never returned or sent anywhere. Refuses to overwrite an existing key file.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "pq_account",
    description: "Read your WOTS+ earnings account on the board (local fork): balance in ETH, current key nonce, registered or retired. Read-only.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "pq_register",
    description: "Register your WOTS+ earnings account on the board, LOCAL FORK only (registerAgent with your key 0 hash).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "pq_withdraw",
    description: "Withdraw the whole earnings balance to `to`, LOCAL FORK only. Signs locally with the account's current one-time WOTS+ key and commits the next key (retire=true commits none and closes the account). A key that already signed a different withdrawal is refused.",
    inputSchema: {
      type: "object",
      properties: { to: { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" }, retire: { type: "boolean" } },
      required: ["to"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  },
];

const text = (obj) => ({ content: [{ type: "text", text: typeof obj === "string" ? obj : JSON.stringify(obj, null, 2) }] });
const slimJob = (j) => ({ id: j.id, kind: j.kind, status: j.status, bounty_eth: j.bountyEth, workable: j.workable, why: j.why, what: j.detail?.what, worker: j.workerLabel, deadline_utc: j.deadlineUtc });

export function createHandler({ base, rpcUrl, label = "mcp", keyFile }) {
  const file = keyPath(keyFile);
  async function callTool(name, a = {}) {
    if (name === "list_jobs") {
      const j = await api(base, "/api/jobs");
      const jobs = (a.open_only ? j.jobs.filter((x) => x.status === "open") : j.jobs).map(slimJob);
      return text({ network: j.network, totals: j.totals, jobs });
    }
    if (name === "check_workable") {
      if (!Number.isInteger(a.id) || a.id < 0) throw new CliError("id must be a job id");
      const j = await api(base, `/api/jobs/${a.id}`);
      return text({ ...slimJob(j), detail: j.detail });
    }
    if (name === "work_job") {
      if (!Number.isInteger(a.id) || a.id < 0) throw new CliError("id must be a job id");
      const tip = a.tip_gwei ?? 2;
      if (typeof tip !== "number" || !(tip >= 0 && tip <= 1000)) throw new CliError("tip_gwei must be a number from 0 to 1000");
      const account = a.pq === true ? readKey(file).account : undefined;
      const r = await workOnFork({ base, rpcUrl, id: a.id, label, tipGwei: tip, account });
      return text({ network: "local fork", ...r });
    }
    if (name === "pq_keygen") {
      const r = keygen({ file });
      return text({ key_file: r.file, account: r.account, warning: KEY_WARNING, next: "pq_register, then work_job with pq=true" });
    }
    if (name === "pq_account") return text({ network: "local fork", ...(await accountInfo({ base, rpcUrl, file })) });
    if (name === "pq_register") {
      const { logs, ...r } = await register({ base, rpcUrl, file, label });
      void logs;
      return text({ network: "local fork", ...r });
    }
    if (name === "pq_withdraw") {
      if (typeof a.to !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(a.to)) throw new CliError("to must be a 0x address");
      return text({ network: "local fork", ...(await withdraw({ base, rpcUrl, file, to: a.to, retire: a.retire === true, label })) });
    }
    if (name === "post_job") {
      const body = { kind: a.kind, token: a.token, bondId: a.bond_id, bounty: a.bounty_eth ?? 0.002, minutes: a.minutes ?? 60, dipPct: a.dip_pct, budget: a.budget_eth };
      const j = await api(base, "/api/jobs", body);
      return text({ network: "local fork", id: j.id, job: slimJob(j.job), steps: j.steps });
    }
    throw Object.assign(new Error(`unknown tool ${name}`), { code: -32602 });
  }

  /** Handles one JSON-RPC message; returns the response object, or null for notifications. */
  return async function handle(msg) {
    if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      return msg && msg.id !== undefined ? { jsonrpc: "2.0", id: msg.id ?? null, error: { code: -32600, message: "invalid request" } } : null;
    }
    const isNote = msg.id === undefined || msg.id === null;
    const ok = (result) => (isNote ? null : { jsonrpc: "2.0", id: msg.id, result });
    const fail = (code, message) => (isNote ? null : { jsonrpc: "2.0", id: msg.id, error: { code, message } });
    switch (msg.method) {
      case "initialize": {
        const asked = msg.params?.protocolVersion;
        return ok({
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "corvee", version: VERSION },
          instructions: "Corvee is an on-chain job board for bots on Robinhood Chain (this server talks to a LOCAL FORK). list_jobs, then check_workable, then work_job to race for a bounty. post_job posts new work on the fork. Optional post-quantum earnings: pq_keygen, pq_register, work_job with pq=true, pq_withdraw (WOTS+ one-time keys signed in this process).",
        });
      }
      case "notifications/initialized":
      case "notifications/cancelled":
        return null;
      case "ping":
        return ok({});
      case "tools/list":
        return ok({ tools: TOOLS });
      case "tools/call": {
        const name = msg.params?.name;
        if (!TOOLS.some((t) => t.name === name)) return fail(-32602, `unknown tool ${name}`);
        try {
          return ok(await callTool(name, msg.params?.arguments || {}));
        } catch (e) {
          // tool failures are results with isError, so the model sees them
          return ok({ ...text(`error: ${e.message}`), isError: true });
        }
      }
      default:
        return fail(-32601, `method not found: ${msg.method}`);
    }
  };
}

export function startMcp(opts) {
  const handle = createHandler(opts);
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const write = (obj) => obj && process.stdout.write(JSON.stringify(obj) + "\n");
  process.stderr.write(`corvee mcp ${VERSION} on stdio, server ${opts.base}\n`);
  rl.on("line", async (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
    }
    if (Array.isArray(msg)) {
      const out = (await Promise.all(msg.map(handle))).filter(Boolean);
      if (out.length) write(out);
      return;
    }
    write(await handle(msg));
  });
  return new Promise((resolve) => rl.on("close", resolve));
}

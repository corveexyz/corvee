// CLI + MCP smoke tests, offline: one stub HTTP server plays both the Corvee API and a local anvil fork.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { run, parseArgs, CliError, HELP } from "../lib/cli.mjs";
import { createHandler, TOOLS } from "../lib/mcp.mjs";
import { decodeCheck, encodeCall, SEL, WORKED_TOPIC, workerAddress, assertLocalFork } from "../lib/board.mjs";
import { createRpc } from "../lib/rpc.mjs";

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "corvee.mjs");
const BOARD = "0x" + "b0".repeat(20);
const capture = () => {
  const lines = [];
  return { lines, print: (l) => lines.push(String(l)) };
};
const word = (n) => BigInt(n).toString(16).padStart(64, "0");
const reason32 = (s) => Buffer.from(s.padEnd(32, "\0")).toString("hex");

// ------------------------------------------------------------------ stub server (API + fake anvil)
const JOB = (id, workable) => ({ id, kind: "sweep", status: "open", workable, why: workable ? null : "NO_FEES", bountyEth: "0.002", deadlineUtc: "2026-12-15T03:00:00.000Z", detail: { what: "sweep the fees waiting on $TEST's curve", symbol: "TEST" } });
const sent = [];
const posted = [];
let server;
let base;
let clientVersion = "anvil/v1.5.0";

before(async () => {
  server = http.createServer(async (req, res) => {
    const send = (code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
    let body = "";
    for await (const d of req) body += d;
    if (req.url === "/rpc") {
      const m = JSON.parse(body);
      const r = (result) => send(200, { jsonrpc: "2.0", id: m.id, result });
      if (m.method === "web3_clientVersion") return r(clientVersion);
      if (m.method === "eth_chainId") return r("0x1237");
      if (m.method === "eth_call") {
        const id = Number(BigInt("0x" + m.params[0].data.slice(10)));
        return r("0x" + word(id === 1 ? 1 : 0) + (id === 1 ? "0".repeat(64) : reason32("NO_FEES")));
      }
      if (m.method === "eth_getBalance") return r("0x0");
      if (m.method === "anvil_setBalance") return r(null);
      if (m.method === "eth_estimateGas") return r("0x30000");
      if (m.method === "eth_getBlockByNumber") return r({ baseFeePerGas: "0x10" });
      if (m.method === "eth_sendTransaction") {
        sent.push(m.params[0]);
        return r("0x" + "ab".repeat(32));
      }
      if (m.method === "eth_getTransactionReceipt") {
        return r({ status: "0x1", blockNumber: "0x10", gasUsed: "0x2e000", effectiveGasPrice: "0x3b9aca00", logs: [{ topics: [WORKED_TOPIC], data: "0x" + word(5) + word(1960000000000000n) + word(40000000000000n) }] });
      }
      return send(200, { jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "nope" } });
    }
    if (req.url === "/api/jobs" && req.method === "GET") return send(200, { network: "local fork of Robinhood Chain (demo)", totals: { count: 2, open: 2, worked: 0, cancelled: 0, workable: 1 }, jobs: [JOB(1, true), JOB(0, false)] });
    if (req.url === "/api/jobs" && req.method === "POST") {
      posted.push(JSON.parse(body));
      return send(200, { id: 2, job: { ...JOB(2, false), bountyEth: "0.003" }, steps: [{ step: "post the job", tx: "0x" + "cd".repeat(32), block: 9 }] });
    }
    const m = /^\/api\/jobs\/(\d+)$/.exec(req.url);
    if (m) return Number(m[1]) < 2 ? send(200, JOB(Number(m[1]), Number(m[1]) === 1)) : send(404, { ok: false, error: `no job #${m[1]}` });
    if (req.url === "/api/deployment") return send(200, { network: "local fork", board: BOARD, rpc: `${base}/rpc` });
    send(404, { ok: false, error: "no such API route" });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

// ------------------------------------------------------------------ CLI
test("bin: --help and --version exit 0", () => {
  const h = spawnSync(process.execPath, [BIN, "--help"], { encoding: "utf8" });
  assert.equal(h.status, 0);
  assert.match(h.stdout, /corvee work <id> --fork/);
  assert.match(h.stdout, /corvee mcp/);
  const v = spawnSync(process.execPath, [BIN, "--version"], { encoding: "utf8" });
  assert.equal(v.status, 0);
  assert.match(v.stdout.trim(), /^\d+\.\d+\.\d+$/);
});

test("bin: unknown command exits 1 with a hint", () => {
  const r = spawnSync(process.execPath, [BIN, "frobnicate"], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unknown command/);
});

test("parseArgs handles positionals, values and flags", () => {
  assert.deepEqual(parseArgs(["work", "3", "--fork", "--api", "http://x"]), { _: ["work", "3"], fork: true, api: "http://x" });
});

test("write commands refuse to run without --fork", async () => {
  for (const argv of [["work", "0"], ["post", "--kind", "sweep"], ["watch", "--work"]]) {
    await assert.rejects(run([...argv, "--api", base], capture()), (e) => e instanceof CliError && /--fork/.test(e.message));
  }
});

test("help text never offers a live-chain write", () => {
  assert.match(HELP, /Nothing in this tool can send a\s+transaction to Robinhood Chain itself/);
});

test("jobs and check read the API", async () => {
  const c = capture();
  await run(["jobs", "--api", base], c);
  assert.match(c.lines[0], /2 jobs \(newest 2 listed\), 2 open \(1 workable now\)/);
  assert.match(c.lines[1], /#1 .*WORKABLE/);
  const k = capture();
  await run(["check", "0", "--api", base], k);
  assert.match(k.lines.at(-1), /not workable: NO_FEES/);
});

test("work --fork: not workable sends nothing", async () => {
  sent.length = 0;
  const c = capture();
  await run(["work", "0", "--fork", "--api", base], c);
  assert.match(c.lines[0], /not sent\. NO_FEES\. Nothing was sent\./);
  assert.equal(sent.length, 0);
});

test("work --fork: workable job sends work(id) to the board and reports the payout", async () => {
  sent.length = 0;
  const c = capture();
  await run(["work", "1", "--fork", "--api", base, "--as", "tester"], c);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, BOARD);
  assert.equal(sent[0].data, SEL.work + word(1));
  assert.equal(sent[0].from, workerAddress("tester"));
  assert.match(c.lines[0], /WORKED on the local fork\. You were paid 0\.00196 ETH/);
});

test("work refuses an RPC that is not a local anvil on 4663", async () => {
  await assert.rejects(assertLocalFork("https://rpc.mainnet.chain.robinhood.com"), /not a local fork URL/);
  clientVersion = "geth/1.0";
  await assert.rejects(assertLocalFork(`${base}/rpc`), /not a local anvil fork of chain 4663/);
  clientVersion = "anvil/v1.5.0";
});

test("post --fork sends the job to the API", async () => {
  posted.length = 0;
  const c = capture();
  await run(["post", "--kind", "dip", "--token", "0x" + "11".repeat(20), "--dip", "15", "--budget", "0.05", "--bounty", "0.003", "--fork", "--api", base], c);
  assert.deepEqual(posted[0], { kind: "dip", bounty: 0.003, minutes: 60, token: "0x" + "11".repeat(20), dipPct: 15, budget: 0.05 });
  assert.match(c.lines[0], /job #2 posted on the local fork/);
});

test("watch prints board changes", async () => {
  const c = capture();
  await run(["watch", "--api", base, "--ticks", "1"], c);
  assert.match(c.lines.join("\n"), /#0 .*NO_FEES/);
});

test("abi helpers: check() decoding and call encoding", () => {
  assert.deepEqual(decodeCheck("0x" + word(0) + reason32("NOT_OPERATOR")), { ok: false, why: "NOT_OPERATOR" });
  assert.deepEqual(decodeCheck("0x" + word(1) + "0".repeat(64)), { ok: true, why: "" });
  assert.equal(encodeCall(SEL.check, 255), SEL.check + word(255));
});

test("read-only rpc refuses send methods before any network call", async () => {
  const rpc = createRpc("http://127.0.0.1:1", { readOnly: true });
  await assert.rejects(rpc.call("eth_sendRawTransaction", ["0x00"]), /read-only/);
  await assert.rejects(rpc.batch([["eth_sendTransaction", [{}]]]), /read-only/);
});

// ------------------------------------------------------------------ MCP
test("mcp handler: initialize, tools/list, tools/call, errors", async () => {
  const h = createHandler({ base });
  const init = await h({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.equal(init.result.serverInfo.name, "corvee");
  assert.equal(await h({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
  const list = await h({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.deepEqual(list.result.tools.map((t) => t.name), ["list_jobs", "check_workable", "work_job", "post_job", "pq_keygen", "pq_account", "pq_register", "pq_withdraw"]);
  const jobs = await h({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_jobs", arguments: { open_only: true } } });
  assert.equal(JSON.parse(jobs.result.content[0].text).jobs.length, 2);
  const chk = await h({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "check_workable", arguments: { id: 7 } } });
  assert.equal(chk.result.isError, true);
  const bad = await h({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "drain", arguments: {} } });
  assert.equal(bad.error.code, -32602);
  const nf = await h({ jsonrpc: "2.0", id: 6, method: "resources/list" });
  assert.equal(nf.error.code, -32601);
  assert.equal(TOOLS.find((t) => t.name === "work_job").annotations.readOnlyHint, false);
});

test("mcp over stdio: corvee mcp answers initialize and work_job on the fork", async () => {
  const child = spawn(process.execPath, [BIN, "mcp", "--api", base], { stdio: ["pipe", "pipe", "pipe"] });
  const replies = [];
  let buf = "";
  child.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      replies.push(JSON.parse(buf.slice(0, i)));
      buf = buf.slice(i + 1);
    }
  });
  const send = (m) => child.stdin.write(JSON.stringify(m) + "\n");
  const waitFor = async (id) => {
    for (let k = 0; k < 100; k++) {
      const r = replies.find((x) => x.id === id);
      if (r) return r;
      await new Promise((t) => setTimeout(t, 50));
    }
    throw new Error("no reply " + id);
  };
  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
  assert.equal((await waitFor(1)).result.serverInfo.name, "corvee");
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  sent.length = 0;
  send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "work_job", arguments: { id: 1 } } });
  const w = JSON.parse((await waitFor(2)).result.content[0].text);
  assert.equal(w.won, true);
  assert.equal(w.payoutEth, "0.00196");
  assert.equal(sent.length, 1);
  child.stdin.end();
  await new Promise((ok) => child.on("exit", ok));
});

test("refused work() reverts read as words", async () => {
  const { explainRevert } = await import("../lib/board.mjs");
  assert.match(explainRevert({ message: "execution reverted: custom error 0x1478b336: 0000" }), /NotOpen: another agent already worked it/);
  assert.match(explainRevert({ data: "0x1289ac15" + "0".repeat(128) }), /NotWorkable/);
});

test("rpc never retries a send (a timed-out send may already be accepted)", async () => {
  let hits = 0;
  const s = http.createServer((req, res) => { hits++; res.writeHead(503); res.end("{}"); });
  await new Promise((ok) => s.listen(0, "127.0.0.1", ok));
  const rpc = createRpc(`http://127.0.0.1:${s.address().port}`, { retries: 3 });
  await assert.rejects(rpc.call("eth_sendTransaction", [{}]));
  assert.equal(hits, 1);
  hits = 0;
  await assert.rejects(rpc.call("eth_blockNumber"));
  assert.equal(hits, 4, "reads are retried");
  s.closeAllConnections();
  s.close();
});

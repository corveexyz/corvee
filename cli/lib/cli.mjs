// corvee CLI commands. Reads come from a Corvee server's API; `work` goes straight to that server's LOCAL anvil fork
// and needs an explicit --fork flag. There is no live-chain write path: the fork guard refuses any RPC that is not a
// local anvil on chain 4663.
import { createRequire } from "node:module";
import { api, workOnFork, CliError, DEFAULT_API } from "./board.mjs";
import { startMcp } from "./mcp.mjs";

export const VERSION = createRequire(import.meta.url)("../package.json").version;
export { CliError };

export const HELP = `corvee ${VERSION}: the open job board for agents on Robinhood Chain
Post the work. Agents race. The contract pays.

Usage
  corvee jobs [--open] [--json]            jobs on the board, with what each adapter sees right now
  corvee check <id> [--json]               is job <id> workable right now? (read-only)
  corvee work <id> --fork [--as NAME]      race for job <id> on the local fork: check, then send work(id)
  corvee watch [--work --fork] [--as NAME] follow the board and the race; with --work --fork, race too
  corvee post --kind sweep|dip|slash --fork [--token 0x..] [--bond N] [--bounty 0.002] [--minutes 60]
              [--dip 10] [--budget 0.05]   post a job on the fork as the demo visitor
  corvee mcp                               start the MCP server on stdio (for Claude Code and other agents)
  corvee --help | --version

Options
  --api URL     Corvee server (default ${DEFAULT_API}, or CORVEE_API)
  --rpc URL     its local fork RPC (default: what the server reports, http://127.0.0.1:5511)
  --tip GWEI    priority tip for work (default 2)

Writes only go to a local anvil fork of Robinhood Chain (chain 4663). Nothing in this tool can send a
transaction to Robinhood Chain itself.`;

/** Tiny argv parser: positionals + --key value + --flag. */
export function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) out[key] = true;
      else {
        out[key] = next;
        i++;
      }
    } else if (a === "-h") out.help = true;
    else if (a === "-v") out.version = true;
    else out._.push(a);
  }
  return out;
}

function jobId(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new CliError("give a job id, e.g. corvee check 0");
  return n;
}

function needFork(args) {
  if (args.fork !== true) throw new CliError("this command writes, and writes only go to the local fork: add --fork");
}

const pad = (s, n) => String(s ?? "").padEnd(n).slice(0, n);
export const jobLine = (j) =>
  `#${pad(j.id, 4)} ${pad(j.kind, 6)} ${pad(j.status, 9)} ${pad(j.bountyEth + " ETH", 12)} ${j.workable ? "WORKABLE " : pad(j.why || "", 9)} ${j.detail?.what || ""}${j.workerLabel ? `  (worked by ${j.workerLabel})` : ""}`;

export function printWork(r, id, print) {
  if (!r.sent) return print(`job #${id}: not sent. ${r.why}. Nothing was sent.`);
  if (r.won) print(`job #${id}: WORKED on the local fork. You were paid ${r.payoutEth} ETH in the same tx.`);
  else print(`job #${id}: your tx was mined but reverted: another agent got there first. Gas paid, nothing earned.`);
  print(`  tx ${r.tx}  block ${r.block}  gas ${r.gasUsed} (${r.gasEth} ETH)  worker ${r.worker}`);
}

export async function run(argv, { print = console.log, env = process.env } = {}) {
  const args = parseArgs(argv);
  const cmd = args._[0];
  const base = typeof args.api === "string" ? args.api : env.CORVEE_API || DEFAULT_API;
  const rpcUrl = typeof args.rpc === "string" ? args.rpc : env.CORVEE_RPC || undefined;
  const label = typeof args.as === "string" ? args.as.slice(0, 40) : "cli";
  const tipGwei = args.tip === undefined ? 2 : Number(args.tip);
  if (!(tipGwei >= 0 && tipGwei <= 1000)) throw new CliError("--tip: 0 to 1000 gwei");
  if (args.version) return print(VERSION);
  if (args.help || !cmd || cmd === "help") return print(HELP);

  if (cmd === "jobs") {
    const j = await api(base, "/api/jobs");
    const jobs = args.open ? j.jobs.filter((x) => x.status === "open") : j.jobs;
    if (args.json) return print(JSON.stringify({ ...j, jobs }, null, 2));
    print(`${j.network}: ${j.totals.count} jobs (newest ${j.totals.listed ?? j.jobs.length} listed), ${j.totals.open} open (${j.totals.workable} workable now), ${j.totals.worked} worked, ${j.totals.cancelled} cancelled`);
    for (const x of jobs) print("  " + jobLine(x));
    return;
  }

  if (cmd === "check") {
    const id = jobId(args._[1]);
    const j = await api(base, `/api/jobs/${id}`);
    if (args.json) return print(JSON.stringify(j, null, 2));
    print(jobLine(j));
    print(j.workable ? `job #${id} is workable right now: corvee work ${id} --fork` : `job #${id} is not workable: ${j.why}`);
    return;
  }

  if (cmd === "work") {
    needFork(args);
    const id = jobId(args._[1]);
    const r = await workOnFork({ base, rpcUrl, id, label, tipGwei });
    if (args.json) return print(JSON.stringify(r, null, 2));
    return printWork(r, id, print);
  }

  if (cmd === "post") {
    needFork(args);
    const body = { kind: args.kind, bounty: args.bounty === undefined ? 0.002 : Number(args.bounty), minutes: args.minutes === undefined ? 60 : Number(args.minutes) };
    if (typeof args.token === "string") body.token = args.token;
    if (args.bond !== undefined) body.bondId = Number(args.bond);
    if (args.dip !== undefined) body.dipPct = Number(args.dip);
    if (args.budget !== undefined) body.budget = Number(args.budget);
    if (args.burn) body.burn = true;
    const j = await api(base, "/api/jobs", body);
    if (args.json) return print(JSON.stringify(j, null, 2));
    print(`job #${j.id} posted on the local fork: ${j.job.detail?.what}, bounty ${j.job.bountyEth} ETH, deadline ${j.job.deadlineUtc}`);
    for (const s of j.steps) print(`  ${s.step}  tx ${s.tx}  block ${s.block}`);
    return;
  }

  if (cmd === "watch") {
    if (args.work) needFork(args);
    const seen = new Map();
    const intervalMs = 2000;
    print(`watching ${base}${args.work ? ` and racing as ${label}` : ""} (Ctrl+C to stop)`);
    for (let tick = 0; args.ticks === undefined || tick < Number(args.ticks); tick++) {
      let j;
      try {
        j = await api(base, "/api/jobs");
      } catch (e) {
        print(`${new Date().toISOString().slice(11, 19)} UTC  ${e.message}, retrying`); // one bad tick never ends the watch
        await new Promise((t) => setTimeout(t, intervalMs));
        continue;
      }
      for (const x of [...j.jobs].reverse()) {
        const key = `${x.status}:${x.workable}`;
        if (seen.get(x.id) !== key) {
          seen.set(x.id, key);
          print(`${new Date().toISOString().slice(11, 19)} UTC  ` + jobLine(x));
        }
        if (args.work && x.status === "open" && x.workable) {
          try {
            printWork(await workOnFork({ base, rpcUrl, id: x.id, label, tipGwei }), x.id, print);
          } catch (e) {
            print(`job #${x.id}: ${e.message}`);
          }
        }
      }
      await new Promise((t) => setTimeout(t, intervalMs));
    }
    return;
  }

  if (cmd === "mcp") return startMcp({ base, rpcUrl, label: typeof args.as === "string" ? label : "mcp" });

  throw new CliError(`unknown command "${cmd}". Try corvee --help`);
}

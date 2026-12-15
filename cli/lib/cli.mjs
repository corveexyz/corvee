// corvee CLI commands. Reads come from a Corvee server's API; `work` goes straight to that server's LOCAL anvil fork
// and needs an explicit --fork flag. There is no live-chain write path: the fork guard refuses any RPC that is not a
// local anvil on chain 4663.
import { createRequire } from "node:module";
import { api, workOnFork, CliError, DEFAULT_API } from "./board.mjs";
import { startMcp } from "./mcp.mjs";
import { keyPath, keygen, register, accountInfo, withdraw, readKey, KEY_WARNING } from "./pq.mjs";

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

Post-quantum earnings account (WOTS+ hash-based one-time keys, signed on this machine)
  corvee keygen [--key FILE] [--force]     make a secret seed in a local key file (default ~/.corvee/pq-key.json)
  corvee register --fork                   open the earnings account on the board (its id = your key 0 hash)
  corvee account [--json]                  balance and key nonce of your account (read-only)
  corvee work <id> --fork --pq             race as usual, but the bounty is credited to your account
  corvee withdraw --fork --to 0x.. [--retire]
                                           sign with your current key, commit the next one, pay out the balance
  corvee --help | --version

Options
  --api URL     Corvee server (default ${DEFAULT_API}, or CORVEE_API)
  --rpc URL     its local fork RPC (default: what the server reports, http://127.0.0.1:5511)
  --tip GWEI    priority tip for work (default 2)
  --key FILE    PQ key file (default ~/.corvee/pq-key.json, or CORVEE_PQ_KEY)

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
  if (r.won && r.creditedTo) print(`job #${id}: WORKED on the local fork. ${r.payoutEth} ETH credited to your PQ account ${r.creditedTo.slice(0, 12)}.. (corvee withdraw --fork --to 0x..).`);
  else if (r.won) print(`job #${id}: WORKED on the local fork. You were paid ${r.payoutEth} ETH in the same tx.`);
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
    const account = args.pq ? readKey(keyPath(args.key)).account : undefined;
    const r = await workOnFork({ base, rpcUrl, id, label, tipGwei, account });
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

  if (cmd === "keygen") {
    const r = keygen({ file: keyPath(args.key), force: args.force === true });
    if (args.json) return print(JSON.stringify(r, null, 2));
    print(`new WOTS+ earnings key in ${r.file} (built in ${r.ms} ms, nothing sent anywhere)`);
    print(`  account ${r.account}`);
    print(`  WARNING: ${KEY_WARNING}`);
    print(`next: corvee register --fork, then corvee work <id> --fork --pq`);
    return;
  }

  if (cmd === "register") {
    needFork(args);
    const r = await register({ base, rpcUrl, file: keyPath(args.key), label });
    if (args.json) return print(JSON.stringify({ ...r, logs: undefined }, null, 2));
    if (!r.sent) return print(`account ${r.account}: not sent. ${r.why}.`);
    print(r.ok ? `account ${r.account} registered on the local fork board.` : `register reverted on the fork.`);
    print(`  tx ${r.tx}  block ${r.block}  gas ${r.gasUsed}  (sent by fork-only address ${r.from}; ECDSA only pays gas)`);
    return;
  }

  if (cmd === "account") {
    const r = await accountInfo({ base, rpcUrl, file: keyPath(args.key) });
    if (args.json) return print(JSON.stringify(r, null, 2));
    print(`account ${r.account}`);
    print(r.registered ? `  ${r.retired ? "retired" : "active"}, key #${r.keyNonce}, balance ${r.balanceEth} ETH (board ${r.board})` : "  not registered on this board: corvee register --fork");
    return;
  }

  if (cmd === "withdraw") {
    needFork(args);
    const r = await withdraw({ base, rpcUrl, file: keyPath(args.key), to: args.to, retire: args.retire === true, label });
    if (args.json) return print(JSON.stringify(r, null, 2));
    if (!r.sent) return print(`withdraw: not sent. ${r.why}. The signed message is kept in the key file; rerun the same command to resend it.`);
    if (!r.ok) return print(`withdraw: mined but reverted (tx ${r.tx}). The signed message is kept in the key file; rerun the same command.`);
    print(`withdrew ${r.amountEth} ETH to ${r.recipient} on the local fork, verified on chain by a WOTS+ signature (key #${r.keyNonce}).`);
    print(`  signature ${r.signatureBytes} bytes, signed here in ${r.signMs} ms; calldata ${r.calldataBytes} bytes; gas ${r.gasUsed}; tx ${r.tx}`);
    print(r.retired ? "  account retired: no key controls it any more." : `  key #${r.keyNonce} is spent; key #${r.keyNonce + 1} (${r.nextKey.slice(0, 12)}..) now controls the account.`);
    return;
  }

  if (cmd === "mcp") return startMcp({ base, rpcUrl, label: typeof args.as === "string" ? label : "mcp", keyFile: args.key });

  throw new CliError(`unknown command "${cmd}". Try corvee --help`);
}

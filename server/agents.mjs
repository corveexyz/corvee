// The race, live: two labelled reference agents run on the local fork and race for every open job on the board.
// Each agent polls on its own clock, asks the board check(id) with an eth_call, prices the work (bounty after the 2%
// fee vs gas), and sends work(id) with its own priority tip. anvil mines a block every second and orders it by tip,
// so when both agents see a job in the same block the higher tip wins and the other agent's tx is mined and reverts
// (gas paid, nothing earned). Every number in the feed comes from a fork receipt.
import { encodeFunctionData, formatEther } from "viem";
import { abis, D, readCall, actor, setBalance, assertFork, waitReceipt, explainError, reason, forkState } from "./fork.mjs";
import { fork } from "./chain.mjs";
import { getJob, setLabel } from "./jobs.mjs";

const GWEI = 10n ** 9n;
export const AGENTS = [
  { key: "A", name: "demo agent A", addr: actor("agent-a"), pollMs: 400, tipGwei: 1n, style: "polls every 0.4 s, tips 1 gwei" },
  { key: "B", name: "demo agent B", addr: actor("agent-b"), pollMs: 1100, tipGwei: 3n, style: "polls every 1.1 s, tips 3 gwei" },
];
for (const a of AGENTS) setLabel(a.addr, a.name);

const FEED_MAX = 60;
const feed = []; // newest first: one entry per job that was raced
const stats = Object.fromEntries(AGENTS.map((a) => [a.key, { wins: 0, losses: 0, skipped: 0, earnedWei: 0n, gasWei: 0n }]));
const attempting = new Map(); // `${agent}:${jobId}` -> true while a tx is in flight
let openIds = [];
let running = false;

const eth = (wei, dp = 6) => Number(formatEther(BigInt(wei))).toFixed(dp).replace(/\.?0+$/, "") || "0";

/** One shared scan of which jobs are open (agents still check each job themselves before they send). */
async function refreshOpen() {
  const A = abis();
  const count = Number(await readCall(D().board, A.board.abi, "jobCount"));
  const from = Math.max(0, count - 200);
  const ids = [];
  const reads = [];
  for (let i = from; i < count; i++) reads.push(readCall(D().board, A.board.abi, "getJob", [BigInt(i)]).then((j) => Number(j.status) === 1 && ids.push(i)));
  await Promise.all(reads);
  openIds = ids.sort((a, b) => a - b);
}

function entryFor(jobId) {
  let e = feed.find((x) => x.jobId === jobId);
  if (!e) {
    e = { jobId, kind: null, what: null, symbol: null, bountyEth: null, attempts: [], winner: null, block: null, at: new Date().toISOString() };
    feed.unshift(e);
    if (feed.length > FEED_MAX) feed.pop();
  }
  return e;
}

async function tryJob(agent, id) {
  const k = `${agent.key}:${id}`;
  if (attempting.has(k)) return;
  const A = abis();
  const board = D().board;
  const [ok] = await readCall(board, A.board.abi, "check", [BigInt(id)]);
  if (!ok) return;
  attempting.set(k, true);
  const seenBlock = Number(await fork.call("eth_blockNumber"));
  const data = encodeFunctionData({ abi: A.board.abi, functionName: "work", args: [BigInt(id)] });
  const e = entryFor(id);
  try {
    const job = await getJob(id);
    Object.assign(e, { kind: job.kind, what: job.detail?.what || null, symbol: job.detail?.symbol || null, bountyEth: job.bountyEth });
    // price the work: payout after the 2% reserve fee must beat the gas
    const gas = BigInt(await fork.call("eth_estimateGas", [{ from: agent.addr, to: board, data }]));
    const base = BigInt((await fork.call("eth_getBlockByNumber", ["latest", false])).baseFeePerGas || "0x0");
    const tip = agent.tipGwei * GWEI;
    const maxFee = base * 2n + tip;
    const payoutWei = (BigInt(Math.round(Number(job.bountyEth) * 1e9)) * 10n ** 9n * 98n) / 100n;
    if (gas * maxFee >= payoutWei) {
      stats[agent.key].skipped++;
      e.attempts.push({ agent: agent.name, key: agent.key, result: "skipped", note: "bounty does not cover gas", seenBlock });
      return;
    }
    const hash = await fork.call("eth_sendTransaction", [{
      from: agent.addr, to: board, data, gas: "0x" + ((gas * 13n) / 10n).toString(16),
      maxPriorityFeePerGas: "0x" + tip.toString(16), maxFeePerGas: "0x" + maxFee.toString(16),
    }]);
    const r = await waitReceipt(hash, { allowRevert: true });
    const gasWei = BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice || maxFee);
    stats[agent.key].gasWei += gasWei;
    const won = r.status === "0x1";
    const att = { agent: agent.name, key: agent.key, tx: hash, block: Number(r.blockNumber), index: Number(r.transactionIndex), gasUsed: Number(r.gasUsed), gasEth: eth(gasWei, 9), tipGwei: Number(agent.tipGwei), seenBlock, result: won ? "won" : "lost" };
    if (won) {
      const workedLog = r.logs.find((l) => l.address.toLowerCase() === board.toLowerCase());
      const payout = workedLog ? BigInt("0x" + workedLog.data.slice(66, 130)) : 0n; // Worked(task, payout, fee): payout is word 2
      stats[agent.key].wins++;
      stats[agent.key].earnedWei += payout;
      att.payoutEth = eth(payout, 9);
      e.winner = agent.name;
      e.block = Number(r.blockNumber);
    } else {
      stats[agent.key].losses++;
      // replay the losing call at its block to show why it reverted (another agent already worked the job)
      const why = await fork.call("eth_call", [{ from: agent.addr, to: board, data }, r.blockNumber]).then(() => null).catch((err) => explainError(err));
      att.note = why?.name === "NotOpen" ? "reverted: NotOpen, the job was already worked in this block" : why ? `reverted: ${why.name}` : "reverted";
    }
    e.attempts.push(att);
  } catch (err) {
    // the job looked open, but by the time this agent priced it another tx had already been mined: no tx sent
    const x = explainError(err);
    if (!e.attempts.some((a) => a.key === agent.key)) {
      stats[agent.key].skipped++;
      e.attempts.push({ agent: agent.name, key: agent.key, result: "too late", note: x.name === "NotOpen" ? "already worked before it could send, no tx" : `simulation failed: ${x.name}, no tx`, seenBlock });
    }
  } finally {
    attempting.delete(k);
    e.attempts.sort((a, b) => (a.block ?? 1e12) - (b.block ?? 1e12) || (a.index ?? 0) - (b.index ?? 0));
  }
}

async function loop(agent) {
  while (running) {
    const started = Date.now();
    try {
      if (forkState.status === "ready") await Promise.all(openIds.map((id) => tryJob(agent, id)));
    } catch {
      /* a failed poll is retried on the next tick */
    }
    await new Promise((t) => setTimeout(t, Math.max(50, agent.pollMs - (Date.now() - started))));
  }
}

export async function startAgents() {
  await assertFork();
  for (const a of AGENTS) await setBalance(a.addr, 10n ** 18n);
  running = true;
  (async () => {
    while (running) {
      try {
        if (forkState.status === "ready") await refreshOpen();
      } catch {
        /* retried next tick */
      }
      await new Promise((t) => setTimeout(t, 300));
    }
  })();
  for (const a of AGENTS) loop(a);
}

export function stopAgents() {
  running = false;
}

export function raceFeed() {
  return { network: "local fork (demo agents)", feed: feed.filter((e) => e.attempts.length) };
}

export async function leaderboard() {
  const rows = await Promise.all(AGENTS.map(async (a) => {
    const s = stats[a.key];
    const bal = BigInt(await fork.call("eth_getBalance", [a.addr, "latest"]).catch(() => "0x0"));
    return {
      key: a.key, name: a.name, address: a.addr, style: a.style, wins: s.wins, losses: s.losses, skipped: s.skipped,
      earnedEth: eth(s.earnedWei, 9), gasEth: eth(s.gasWei, 9), netEth: eth(s.earnedWei - s.gasWei, 9), balanceEth: eth(bal, 6),
    };
  }));
  return { network: "local fork (demo agents)", agents: rows.sort((x, y) => y.wins - x.wins) };
}

export { reason };

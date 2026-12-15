// The job board on the local fork: read jobs (with what each adapter sees right now), post and cancel jobs as the
// visitor (a fork-only address), and the fork-only market moves the demo needs (trades that build fees, a dump that
// makes a dip, a dev who moves the bag). Every send goes through fork.mjs sendTx (anvil on chain 4663 only).
import { encodeFunctionData, parseEther, formatEther, isAddress, getAddress, parseAbi } from "viem";
import {
  abis, D, readCall, sendTx, serial, decodeLogs, explainError, reason, symbolOf, curveFees, actor, setBalance,
  ERC20, CURVE, PONS, VISITOR, SEEDER, WHALE, DEAD, forkState,
} from "./fork.mjs";
import { fork, live } from "./chain.mjs";
import { CONFIG } from "./env.mjs";

export class UserError extends Error {
  constructor(message, status = 400, detail) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

const STATUS = ["none", "open", "worked", "cancelled"];
const DIP_STATUS = ["none", "waiting", "bought", "cancelled"];
const BOND_STATUS = ["none", "holding", "slashed", "released"];
const eth = (wei, dp = 6) => Number(formatEther(BigInt(wei))).toFixed(dp).replace(/\.?0+$/, "") || "0";
const short = (a) => `${a.slice(0, 6)}..${a.slice(-4)}`;
const nowSec = async () => Number((await fork.call("eth_getBlockByNumber", ["latest", false])).timestamp);

// worker / poster labels for the feed (the demo agents register theirs)
const LABELS = new Map([[VISITOR.toLowerCase(), "you (visitor)"], [SEEDER.toLowerCase(), "seed poster"]]);
export const labelOf = (a) => (a ? LABELS.get(a.toLowerCase()) || short(a) : null);
export const setLabel = (a, l) => LABELS.set(a.toLowerCase(), l);

export function kindOf(adapter) {
  const a = D().adapters;
  const k = adapter.toLowerCase();
  return k === a.sweep.toLowerCase() ? "sweep" : k === a.dip.toLowerCase() ? "dip" : k === a.slash.toLowerCase() ? "slash" : "custom";
}

// ------------------------------------------------------------------ reads
async function detail(kind, task) {
  const A = abis();
  const d = D();
  if (kind === "sweep") {
    const t = await readCall(d.adapters.sweep, A.sweep.abi, "getTask", [task]);
    const fees = await readCall(d.adapters.sweep, A.sweep.abi, "feesWaiting", [task]).catch(() => 0n);
    return { token: t.token, curve: t.curve, symbol: await symbolOf(t.token), feesWaitingEth: eth(fees, 8), what: `sweep the fees waiting on $${await symbolOf(t.token)}'s curve` };
  }
  if (kind === "dip") {
    const t = await readCall(d.adapters.dip, A.dip.abi, "getTask", [task]);
    const [price, trigger] = await Promise.all([
      readCall(d.adapters.dip, A.dip.abi, "currentPrice", [task]).catch(() => 0n),
      readCall(d.adapters.dip, A.dip.abi, "triggerPrice", [task]).catch(() => 0n),
    ]);
    const sym = await symbolOf(t.token);
    return {
      token: t.token, curve: t.curve, symbol: sym, budgetEth: eth(t.budget || 0n), dipPct: Number(t.dipBps) / 100,
      burn: t.recipient.toLowerCase() === DEAD, taskStatus: DIP_STATUS[Number(t.status)], tokensBought: t.tokensBought.toString(),
      priceVsRefPct: t.refPrice > 0n ? Number(((price - t.refPrice) * 10000n) / t.refPrice) / 100 : null,
      triggerVsRefPct: -Number(t.dipBps) / 100, price: price.toString(), trigger: trigger.toString(),
      what: `buy $${sym} with ${eth(t.budget || 0n)} ETH when it dips ${Number(t.dipBps) / 100}%`,
    };
  }
  if (kind === "slash") {
    const t = await readCall(d.adapters.slash, A.slash.abi, "getTask", [task]).catch(() => null);
    const b = t && (await readCall(d.arrhon.bond, A.arrhonBond.abi, "getBond", [t.bondId]).catch(() => null));
    if (!b) return { what: `slash an ARRHON bond (unknown task ${task})` };
    const [, devBalance, pledge] = await readCall(d.arrhon.bond, A.arrhonBond.abi, "check", [t.bondId]);
    const sym = await symbolOf(b.token);
    return {
      token: b.token, symbol: sym, bondId: Number(t.bondId), dev: b.dev, bondEth: eth(b.amount), pledge: pledge.toString(), devBalance: devBalance.toString(),
      minTokensPerEth: t.minTokensPerEth.toString(), bondStatus: BOND_STATUS[Number(b.status)],
      what: `slash ARRHON bond #${t.bondId} on $${sym} if the dev moves the bag`,
    };
  }
  return { what: "custom adapter (not one of Corvee's, unverified)" };
}

export async function getJob(id, { withDetail = true } = {}) {
  const A = abis();
  const d = D();
  const j = await readCall(d.board, A.board.abi, "getJob", [BigInt(id)]).catch((e) => {
    const x = explainError(e);
    throw new UserError(x.name === "UnknownJob" ? `no job #${id}` : `cannot read job #${id}: ${x.name}`, 404);
  });
  const [ok, why] = await readCall(d.board, A.board.abi, "check", [BigInt(id)]);
  const kind = kindOf(j.adapter);
  const status = STATUS[Number(j.status)];
  const now = await nowSec();
  return {
    id: Number(id), kind, status: status === "open" && now > Number(j.deadline) ? "expired" : status,
    workable: ok, why: ok ? null : reason(why), poster: j.poster, posterLabel: labelOf(j.poster), adapter: j.adapter, task: j.task.toString(),
    bountyEth: eth(j.bounty || 0n), postedAt: new Date(Number(j.postedAt) * 1000).toISOString(),
    deadline: Number(j.deadline), deadlineUtc: new Date(Number(j.deadline) * 1000).toISOString(),
    worker: /^0x0{40}$/i.test(j.worker) ? null : j.worker, workerLabel: /^0x0{40}$/i.test(j.worker) ? null : labelOf(j.worker),
    workedAt: Number(j.workedAt) ? new Date(Number(j.workedAt) * 1000).toISOString() : null,
    ...(withDetail ? { detail: await detail(kind, j.task).catch((e) => ({ what: "could not read: " + explainError(e).name })) } : {}),
  };
}

const MAX_LIST = 120;
// several tabs poll this: one board read per second at most (single flight), not one per request
let listCache = { at: 0, value: null, inflight: null };
export function listJobs() {
  if (listCache.value && Date.now() - listCache.at < 1000) return Promise.resolve(listCache.value);
  listCache.inflight ||= readJobs()
    .then((value) => { listCache = { at: Date.now(), value, inflight: null }; return value; })
    .catch((e) => { listCache.inflight = null; throw e; });
  return listCache.inflight;
}
export const dropJobsCache = () => { listCache = { at: 0, value: null, inflight: null }; };

async function readJobs() {
  const A = abis();
  const count = Number(await readCall(D().board, A.board.abi, "jobCount"));
  const ids = [];
  for (let i = count - 1; i >= 0 && ids.length < MAX_LIST; i--) ids.push(i);
  const jobs = await Promise.all(ids.map((i) => getJob(i)));
  const sum = (s) => jobs.filter((j) => j.status === s).length;
  const reserveWei = BigInt(await fork.call("eth_getBalance", [D().reserve, "latest"]));
  return {
    network: "local fork of Robinhood Chain (demo)",
    board: D().board,
    reserveEth: eth(reserveWei, 8),
    fork: { epoch: forkState.epoch || 1, forkBlock: forkState.forkBlock, forkedAt: forkState.forkedAt || forkState.startedAt },
    // count is every job on the board; the other totals describe the listed (newest MAX_LIST) jobs
    totals: { count, listed: jobs.length, open: sum("open"), worked: sum("worked"), cancelled: sum("cancelled"), expired: sum("expired"), workable: jobs.filter((j) => j.workable).length },
    jobs,
  };
}

// ------------------------------------------------------------------ validation
const num = (v, name, min, max) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new UserError(`${name} must be a number from ${min} to ${max}`);
  return n;
};
const addr = (v, name = "token") => {
  if (typeof v !== "string" || !isAddress(v)) throw new UserError(`${name} must be a 0x address`);
  return getAddress(v);
};

export function validatePost(b) {
  const kind = b.kind;
  if (!["sweep", "dip", "slash"].includes(kind)) throw new UserError('kind must be "sweep", "dip" or "slash"');
  const out = { kind, bountyEth: num(b.bounty ?? 0.002, "bounty (ETH)", 0.0001, 1), minutes: Math.round(num(b.minutes ?? 60, "minutes", 2, 1440)) };
  if (kind === "sweep") out.token = addr(b.token);
  if (kind === "dip") {
    out.token = addr(b.token);
    out.dipPct = num(b.dipPct ?? 10, "dipPct", 1, 90);
    out.budgetEth = num(b.budget ?? 0.05, "budget (ETH)", 0.001, 5);
    out.burn = b.burn === true;
  }
  if (kind === "slash") {
    const n = Number(b.bondId);
    if (!Number.isInteger(n) || n < 0 || n > 1e6) throw new UserError("bondId must be an ARRHON bond id");
    out.bondId = n;
  }
  return out;
}

// ------------------------------------------------------------------ writes (visitor, fork only)
const sweepTasks = new Map(); // token -> task id (one task per coin, reused by every sweep job)

async function sweepTask(token, from) {
  const k = token.toLowerCase();
  if (sweepTasks.has(k)) return sweepTasks.get(k);
  const A = abis();
  const r = await sendTx({ from, to: D().adapters.sweep, data: encodeFunctionData({ abi: A.sweep.abi, functionName: "create", args: [token, 0n] }) });
  const ev = decodeLogs(r).find((l) => l.event === "TaskCreated");
  sweepTasks.set(k, BigInt(ev.args.task));
  return BigInt(ev.args.task);
}

/** The sweep task for a coin (created once per fork, shared by every sweep job on that coin). */
export const sweepTaskFor = (token, from) => sweepTask(token, from);

async function postOnBoard(from, adapter, task, bountyEth, minutes) {
  const A = abis();
  const deadline = BigInt((await nowSec()) + minutes * 60);
  const r = await sendTx({ from, to: D().board, value: parseEther(String(bountyEth)), data: encodeFunctionData({ abi: A.board.abi, functionName: "post", args: [adapter, task, deadline] }) });
  const ev = decodeLogs(r).find((l) => l.event === "Posted");
  return { id: Number(ev.args.id), tx: r.transactionHash, block: Number(r.blockNumber), gasUsed: Number(r.gasUsed) };
}

const wrap = async (fn) => {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof UserError) throw e;
    const x = explainError(e);
    throw new UserError(`the fork refused it: ${x.name}${x.args.length ? `(${x.args.join(", ")})` : ""}`, 400, x);
  }
};

// The fork reads uncached mainnet state at its fork block, and the public RPC prunes old state: a read on a coin that
// was never pre-warmed can hit pruned state, and that re-forks (wiping every visitor's jobs). So visitors and the
// market moves only get the pre-warmed demo coins (the same set /api/choices offers).
export function assertOffered(token) {
  const k = String(token).toLowerCase();
  const set = [...(forkState.sweepCoins || []), ...(forkState.dipCoins || [])];
  if (!set.some((c) => c.token.toLowerCase() === k)) throw new UserError("that coin is not in the demo set on this fork: pick one from /api/choices");
}

export function postJob(body, from = VISITOR) {
  const v = validatePost(body);
  if (from === VISITOR && v.token) assertOffered(v.token);
  return serial(() => wrap(async () => {
    const A = abis();
    const d = D();
    const steps = [];
    let adapter;
    let task;
    if (v.kind === "sweep") {
      const coin = await readCall(PONS_FACTORY(), FACTORY_ABI, "getLaunchedToken", [v.token]).catch(() => null);
      if (!coin?.exists || /^0x0{40}$/i.test(coin.curve)) throw new UserError("that token is not a Pons curve coin");
      adapter = d.adapters.sweep;
      task = await sweepTask(v.token, from);
    } else if (v.kind === "dip") {
      adapter = d.adapters.dip;
      // the market runs up first (a fork whale buys), so the reference price is above where the dip will land
      const coin = await readCall(PONS_FACTORY(), FACTORY_ABI, "getLaunchedToken", [v.token]).catch(() => null);
      if (!coin?.exists || /^0x0{40}$/i.test(coin.curve)) throw new UserError("that token is not a Pons curve coin");
      if (await readCall(coin.curve, CURVE, "graduated")) throw new UserError("that coin has graduated: v1 dip buybacks are curve-only");
      const run = await sendTx({ from: WHALE, to: coin.curve, value: parseEther("1"), data: encodeFunctionData({ abi: CURVE, functionName: "buy", args: [parseEther("1"), 0n, WHALE] }) });
      steps.push({ step: "a fork whale buys 1 ETH on the real curve (the run-up the dip will undo)", tx: run.transactionHash, block: Number(run.blockNumber) });
      // commit the reference price: quote it now, accept at most 1% above (a pump between quote and create reverts)
      const quoted = await readCall(adapter, A.dip.abi, "priceOf", [coin.curve]);
      const r = await sendTx({
        from, to: adapter, value: parseEther(String(v.budgetEth)),
        data: encodeFunctionData({ abi: A.dip.abi, functionName: "create", args: [v.token, Math.round(v.dipPct * 100), 1000, v.burn, (quoted * 101n) / 100n] }),
      });
      task = BigInt(decodeLogs(r).find((l) => l.event === "TaskCreated").args.task);
      steps.push({ step: "escrow the buy budget in DipBuybackJob", tx: r.transactionHash, block: Number(r.blockNumber) });
    } else {
      adapter = d.adapters.slash;
      const bond = await readCall(d.arrhon.bond, A.arrhonBond.abi, "getBond", [BigInt(v.bondId)]).catch(() => { throw new UserError(`no ARRHON bond #${v.bondId} on the fork`); });
      if (Number(bond.status) !== 1) throw new UserError(`ARRHON bond #${v.bondId} is ${BOND_STATUS[Number(bond.status)]}, nothing left to slash`);
      // price floor: quote the slash buy now (eth_call of the burner with the bond's ETH) and accept 20% less
      const burned = await readCall(d.burner, A.burner.abi, "buyAndBurn", [bond.token, 0n], WHALE, bond.amount);
      const floor = (burned * 10n ** 18n * 80n) / (bond.amount * 100n);
      if (floor === 0n) throw new UserError("could not quote the slash buy for this bond");
      const r = await sendTx({ from, to: adapter, data: encodeFunctionData({ abi: A.slash.abi, functionName: "create", args: [BigInt(v.bondId), floor] }) });
      task = BigInt(decodeLogs(r).find((l) => l.event === "TaskCreated").args.task);
      steps.push({ step: `commit a price floor of 80% of the quoted slash buy (${burned} tokens for ${eth(bond.amount)} ETH)`, tx: r.transactionHash, block: Number(r.blockNumber) });
    }
    let p;
    try {
      p = await postOnBoard(from, adapter, task, v.bountyEth, v.minutes);
    } catch (e) {
      // never leave a dip budget stranded in the adapter without a job on the board
      if (v.kind === "dip") await sendTx({ from, to: adapter, data: encodeFunctionData({ abi: A.dip.abi, functionName: "cancel", args: [task] }) }).catch(() => {});
      throw e;
    }
    steps.push({ step: `post the job with a ${v.bountyEth} ETH bounty in escrow`, tx: p.tx, block: p.block, gasUsed: p.gasUsed });
    return { id: p.id, job: await getJob(p.id), steps, network: "local fork" };
  }));
}

export function cancelJob(id, from = VISITOR) {
  return serial(() => wrap(async () => {
    const A = abis();
    const j = await getJob(id, { withDetail: false });
    if (j.poster.toLowerCase() !== from.toLowerCase()) throw new UserError("only the poster can cancel before the deadline (this job was not posted by the visitor)", 403);
    if (j.status !== "open" && j.status !== "expired") throw new UserError(`job #${id} is ${j.status}`);
    const steps = [];
    const r = await sendTx({ from, to: D().board, data: encodeFunctionData({ abi: A.board.abi, functionName: "cancel", args: [BigInt(id)] }) });
    steps.push({ step: `bounty ${j.bountyEth} ETH back to the poster`, tx: r.transactionHash, block: Number(r.blockNumber) });
    if (j.kind === "dip") {
      const t = await readCall(D().adapters.dip, A.dip.abi, "getTask", [BigInt(j.task)]);
      if (Number(t.status) === 1) {
        const r2 = await sendTx({ from, to: D().adapters.dip, data: encodeFunctionData({ abi: A.dip.abi, functionName: "cancel", args: [BigInt(j.task)] }) });
        steps.push({ step: `buy budget ${eth(t.budget)} ETH back to the poster`, tx: r2.transactionHash, block: Number(r2.blockNumber) });
      }
    }
    return { cancelled: true, job: await getJob(id), steps };
  }));
}

// ------------------------------------------------------------------ fork-only market moves (demo)
const PONS_FACTORY = () => PONS.curveFactory;
const FACTORY_ABI = parseAbi([
  "struct Launch { address token; address curve; address deployer; address creatorFeeRecipient; address pairToken; uint256 graduationThreshold; uint24 poolFee; int24 tickSpacing; uint16 creatorTaxBps; bool buybackEnabled; uint8 phase; uint256 sweptQuote; uint256 sweptTokens; uint256 sweptAt; bool exists; }",
  "function getLaunchedToken(address token) view returns (Launch)",
]);

export async function launchOf(token) {
  assertOffered(addr(token));
  const l = await readCall(PONS_FACTORY(), FACTORY_ABI, "getLaunchedToken", [addr(token)]).catch(() => null);
  if (!l?.exists || /^0x0{40}$/i.test(l.curve)) throw new UserError("that token is not a Pons curve coin");
  return l;
}

/** A fork whale buys `ethIn` on the curve: trading builds fees (sweep) and lifts the price. */
export function simTrade(token, ethIn = 0.5) {
  return serial(() => wrap(async () => {
    const l = await launchOf(token);
    if (await readCall(l.curve, CURVE, "graduated")) throw new UserError("that coin has graduated off its curve");
    const before = await curveFees(l.curve);
    const r = await sendTx({ from: WHALE, to: l.curve, value: parseEther(String(ethIn)), data: encodeFunctionData({ abi: CURVE, functionName: "buy", args: [parseEther(String(ethIn)), 0n, WHALE] }) });
    const after = await curveFees(l.curve);
    return { what: `a fork whale bought ${ethIn} ETH of $${await symbolOf(token)} on the real curve`, feesBeforeEth: eth(before, 8), feesAfterEth: eth(after, 8), tx: r.transactionHash, block: Number(r.blockNumber) };
  }));
}

/** The fork whale dumps its bag on the curve: makes a dip for dip-buyback jobs. */
export function simDump(token, pct = 90) {
  return serial(() => wrap(async () => {
    const l = await launchOf(token);
    const bal = await readCall(token, ERC20, "balanceOf", [WHALE]);
    if (bal === 0n) throw new UserError("the fork whale holds none of this coin yet: post a dip job (it buys first) or run a trade");
    const [q0, t0] = await readCall(l.curve, CURVE, "getReserves");
    await sendTx({ from: WHALE, to: token, data: encodeFunctionData({ abi: ERC20, functionName: "approve", args: [l.curve, bal] }) });
    const amount = (bal * BigInt(Math.round(pct))) / 100n;
    const r = await sendTx({ from: WHALE, to: l.curve, data: encodeFunctionData({ abi: CURVE, functionName: "sell", args: [amount, 0n, WHALE] }) });
    const [q1, t1] = await readCall(l.curve, CURVE, "getReserves");
    const p0 = (q0 * 10n ** 18n) / t0;
    const p1 = (q1 * 10n ** 18n) / t1;
    return { what: `a fork whale sold ${pct}% of its $${await symbolOf(token)} on the real curve`, priceChangePct: Number(((p1 - p0) * 10000n) / p0) / 100, tx: r.transactionHash, block: Number(r.blockNumber) };
  }));
}

/** The bond's real dev (impersonated, fork only) moves part of the bag to a fresh address. */
export function simMoveBag(bondId, pct = 25) {
  return serial(() => wrap(async () => {
    const A = abis();
    const b = await readCall(D().arrhon.bond, A.arrhonBond.abi, "getBond", [BigInt(bondId)]).catch(() => { throw new UserError(`no ARRHON bond #${bondId}`); });
    const bal = await readCall(b.token, ERC20, "balanceOf", [b.dev]);
    const amount = (bal * BigInt(Math.round(pct))) / 100n;
    if (amount === 0n) throw new UserError("the dev holds nothing left to move");
    await setBalance(b.dev, 10n ** 17n);
    const r = await sendTx({ from: b.dev, to: b.token, data: encodeFunctionData({ abi: ERC20, functionName: "transfer", args: [actor("dev-side-wallet"), amount] }) });
    return { what: `the dev of $${await symbolOf(b.token)} moved ${pct}% of the bag to another wallet (impersonated on the fork)`, tx: r.transactionHash, block: Number(r.blockNumber) };
  }));
}

// ------------------------------------------------------------------ choices for the try-it form
// ------------------------------------------------------------------ the coin set the demo offers
// The public RPC keeps recent state only, and the fork reads uncached storage at its fork block. So at boot the
// server picks a fixed set of coins and pre-warms every slot the demo flows touch (eth_call simulations), and the
// try-it form only offers that set. If a read still hits pruned state, serve.mjs re-forks from the latest block.
export async function choices() {
  const A = abis();
  const d = D();
  const sweep = [];
  for (const c of forkState.sweepCoins || []) {
    try {
      if (await readCall(c.curve, CURVE, "graduated")) continue;
      // a swept coin stays on the list at 0: a whale trade on the fork builds new fees
      const fees = await curveFees(c.curve);
      sweep.push({ token: c.token, symbol: c.symbol, feesWaitingEth: eth(fees, 8), hasFees: fees > 0n });
    } catch {
      /* skip coins that fail to read */
    }
  }
  const dip = [];
  for (const c of forkState.dipCoins || []) {
    try {
      if (!(await readCall(c.curve, CURVE, "graduated"))) dip.push({ token: c.token, symbol: c.symbol });
    } catch {
      /* skip */
    }
  }
  const bonds = [];
  let holdingCount = 0;
  const n = Number(await readCall(d.arrhon.bond, A.arrhonBond.abi, "bondCount"));
  for (let i = 0; i < n; i++) {
    const b = await readCall(d.arrhon.bond, A.arrhonBond.abi, "getBond", [BigInt(i)]);
    const [slashable, devBalance, pledge] = await readCall(d.arrhon.bond, A.arrhonBond.abi, "check", [BigInt(i)]);
    if (Number(b.status) === 1) holdingCount++;
    bonds.push({ bondId: i, token: b.token, symbol: await symbolOf(b.token), dev: b.dev, bondEth: eth(b.amount), status: BOND_STATUS[Number(b.status)], slashable, devBalance: devBalance.toString(), pledge: pledge.toString() });
  }
  if (holdingCount === 0) replenishBonds();
  return { network: "local fork", visitor: VISITOR, sweep, dip, bonds };
}

/** eth_call simulations that read every slot a sweep / dip / slash flow on this coin will touch, so anvil caches them. */
async function prewarm(c) {
  const d = D();
  const A = abis();
  const sims = [
    readCall(PONS_FACTORY(), FACTORY_ABI, "getLaunchedToken", [c.token]),
    readCall(c.curve, CURVE, "getReserves"),
    curveFees(c.curve),
    readCall(c.token, ERC20, "balanceOf", [DEAD]),
    readCall(c.token, ERC20, "balanceOf", [WHALE]),
    readCall(c.token, ERC20, "balanceOf", [VISITOR]),
    readCall(c.curve, CURVE, "buy", [10n ** 18n, 0n, WHALE], WHALE, 10n ** 18n),
    readCall(c.curve, CURVE, "buy", [10n ** 16n, 0n, VISITOR], d.adapters.dip, 10n ** 16n).catch(() => null),
    fork.call("eth_call", [{ from: d.adapters.sweep, to: c.curve, data: encodeFunctionData({ abi: parseAbi(["function sweepFees(uint256)"]), functionName: "sweepFees", args: [0n] }) }, "latest"]).catch(() => null),
    readCall(d.burner, A.burner.abi, "route", [c.token]),
  ];
  await Promise.all(sims);
}

// ------------------------------------------------------------------ boot seeding
/** Pick the demo coin set: real curve coins with fees waiting (sweep) and the newest curve coins (dip), pre-warmed. */
export async function pickCoins(waiting) {
  const sweepCoins = [];
  for (const c of (waiting?.candidates || []).slice(0, 30)) {
    if (sweepCoins.length >= 8) break;
    try {
      if (await readCall(c.curve, CURVE, "graduated")) continue;
      const l = await readCall(PONS_FACTORY(), FACTORY_ABI, "getLaunchedToken", [c.token]);
      if (!l.exists || l.buybackEnabled || (await curveFees(c.curve)) === 0n) continue;
      await prewarm(c);
      sweepCoins.push({ token: getAddress(c.token), curve: getAddress(c.curve), symbol: c.symbol });
    } catch {
      /* not readable on this fork: skip */
    }
  }
  forkState.sweepCoins = sweepCoins;
  return sweepCoins;
}

/** Real curve coins with fees waiting: the seed poster puts small sweep bounties on the first few. */
export async function seedSweeps(n = 3) {
  const out = [];
  for (const c of forkState.sweepCoins || []) {
    if (out.length >= n) break;
    try {
      const r = await postJob({ kind: "sweep", token: c.token, bounty: 0.002, minutes: 240 }, SEEDER);
      out.push({ id: r.id, symbol: c.symbol });
    } catch {
      /* skip */
    }
  }
  return out;
}

/** ARRHON bonds posted by real deployers of recent curve coins who still hold a bag (impersonated, fork only). */
export async function seedBonds(n = 2) {
  const A = abis();
  const items = [];
  let cursor = "";
  for (let page = 0; page < 4; page++) {
    const res = await fetch(`${CONFIG.ponsApi}/launches?sort=newest&stage=curve${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, { signal: AbortSignal.timeout(30_000) });
    const j = await res.json();
    items.push(...(j.items || []).filter((i) => i.quote?.isNative && isAddress(i.deployer || "") && isAddress(i.curve || "")));
    if (!j.nextCursor) break;
    cursor = j.nextCursor;
  }
  // dip coins: the newest coins that exist at the fork block (the API may already list coins launched after it)
  const dip = [];
  for (const i of items) {
    if (dip.length >= 10) break;
    const c = await onForkCoin(i).catch(() => null);
    if (c) dip.push(c);
  }
  forkState.dipCoins = dip.map(({ deployer, ...c }) => c);
  // bonds: deployers who still hold a bag, found with a read-only balanceOf on the live chain (most sell early)
  const holders = [];
  for (let k = 0; k < items.length && holders.length < 10; k += 10) {
    const batch = items.slice(k, k + 10);
    const bals = await Promise.all(batch.map((it) => live.call("eth_call", [{ to: it.address, data: encodeFunctionData({ abi: ERC20, functionName: "balanceOf", args: [it.deployer] }) }, "latest"]).then(BigInt).catch(() => 0n)));
    batch.forEach((it, j) => bals[j] > 10n ** 18n && holders.push(it));
  }
  forkState.bondCandidates = holders;
  return postBonds(n);
}

/** Post up to n ARRHON bonds from the remaining candidates (real deployers who still hold, impersonated on the fork). */
async function postBonds(n) {
  const A = abis();
  const out = [];
  const now = await nowSec();
  const used = (forkState.bondDevs ||= new Set());
  while (out.length < n && (forkState.bondCandidates || []).length) {
    const h = forkState.bondCandidates.shift();
    if (used.has(h.deployer.toLowerCase())) continue;
    try {
      const it = await onForkCoin(h);
      if (!it) continue;
      const bal = await readCall(it.token, ERC20, "balanceOf", [it.deployer]);
      if (bal < 10n ** 18n) continue;
      await setBalance(it.deployer, 10n ** 18n);
      const r = await sendTx({
        from: it.deployer, to: D().arrhon.bond, value: parseEther("0.25"),
        data: encodeFunctionData({ abi: A.arrhonBond.abi, functionName: "post", args: [it.token, bal, BigInt(now + 7 * 86400)] }),
      });
      const ev = decodeLogs(r).find((l) => l.event === "Posted");
      // warm the slash path too: the dev's side wallet and the burner's buy
      await readCall(it.token, ERC20, "balanceOf", [actor("dev-side-wallet")]);
      await readCall(D().burner, A.burner.abi, "buyAndBurn", [it.token, 0n], WHALE, 10n ** 17n).catch(() => null);
      used.add(it.deployer.toLowerCase());
      out.push({ bondId: Number(ev.args.id), symbol: it.symbol, dev: it.deployer.toLowerCase() });
    } catch {
      /* skip coins that fail on the fork */
    }
  }
  return out;
}

/** When every bond on the fork is slashed or released, post the next real one so the slash demo keeps working. */
export function replenishBonds() {
  if (forkState.replenishing || !(forkState.bondCandidates || []).length) return;
  forkState.replenishing = true;
  serial(() => postBonds(1)).catch(() => []).finally(() => { forkState.replenishing = false; });
}

/** A Pons API item as a pre-warmed coin, or null when it does not exist at the fork block. */
async function onForkCoin(i) {
  const l = await readCall(PONS_FACTORY(), FACTORY_ABI, "getLaunchedToken", [i.address]);
  if (!l.exists) return null;
  const c = { token: getAddress(i.address), curve: getAddress(i.curve), symbol: String(i.symbol || "?").slice(0, 24), deployer: i.deployer };
  await prewarm(c);
  return c;
}

/** Forget per-fork caches (after a re-fork the same addresses hold fresh contracts). */
export function resetForkCaches() {
  sweepTasks.clear();
  forkState.bondDevs = new Set();
  dropJobsCache();
}

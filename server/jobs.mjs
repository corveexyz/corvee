// The job board on the local fork: read jobs (with what each adapter sees right now), post and cancel jobs as the
// visitor (a fork-only address), and the fork-only market moves the demo needs (trades that build fees, a dump that
// makes a dip, a dev who moves the bag). Every send goes through fork.mjs sendTx (anvil on chain 4663 only).
import { encodeFunctionData, parseEther, formatEther, isAddress, getAddress, parseAbi } from "viem";
import {
  abis, D, readCall, sendTx, serial, decodeLogs, explainError, reason, symbolOf, curveFees, actor, setBalance,
  ERC20, CURVE, PONS, VISITOR, SEEDER, WHALE, DEAD, forkState,
} from "./fork.mjs";
import { fork } from "./chain.mjs";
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
    const b = await readCall(d.arrhon.bond, A.arrhonBond.abi, "getBond", [task]).catch(() => null);
    if (!b) return { what: `slash ARRHON bond #${task} (unknown bond)` };
    const [, devBalance, pledge] = await readCall(d.arrhon.bond, A.arrhonBond.abi, "check", [task]);
    const sym = await symbolOf(b.token);
    return {
      token: b.token, symbol: sym, bondId: Number(task), dev: b.dev, bondEth: eth(b.amount), pledge: pledge.toString(), devBalance: devBalance.toString(),
      bondStatus: BOND_STATUS[Number(b.status)], what: `slash ARRHON bond #${task} on $${sym} if the dev moves the bag`,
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
export async function listJobs() {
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
    totals: { count, open: sum("open"), worked: sum("worked"), cancelled: sum("cancelled"), expired: sum("expired"), workable: jobs.filter((j) => j.workable).length },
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

export function postJob(body, from = VISITOR) {
  const v = validatePost(body);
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
      const r = await sendTx({
        from, to: adapter, value: parseEther(String(v.budgetEth)),
        data: encodeFunctionData({ abi: A.dip.abi, functionName: "create", args: [v.token, Math.round(v.dipPct * 100), 1000, v.burn] }),
      });
      task = BigInt(decodeLogs(r).find((l) => l.event === "TaskCreated").args.task);
      steps.push({ step: "escrow the buy budget in DipBuybackJob", tx: r.transactionHash, block: Number(r.blockNumber) });
    } else {
      adapter = d.adapters.slash;
      await readCall(d.arrhon.bond, A.arrhonBond.abi, "getBond", [BigInt(v.bondId)]).catch(() => { throw new UserError(`no ARRHON bond #${v.bondId} on the fork`); });
      task = BigInt(v.bondId);
    }
    const p = await postOnBoard(from, adapter, task, v.bountyEth, v.minutes);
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
export async function choices(waiting) {
  const A = abis();
  const d = D();
  const sweep = [];
  for (const c of (waiting?.candidates || []).slice(0, 40)) {
    if (sweep.length >= 8) break;
    try {
      if (await readCall(c.curve, CURVE, "graduated")) continue;
      const fees = await curveFees(c.curve);
      if (fees > 0n) sweep.push({ token: c.token, symbol: c.symbol, feesWaitingEth: eth(fees, 8) });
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
  const n = Number(await readCall(d.arrhon.bond, A.arrhonBond.abi, "bondCount"));
  for (let i = 0; i < n; i++) {
    const b = await readCall(d.arrhon.bond, A.arrhonBond.abi, "getBond", [BigInt(i)]);
    const [slashable, devBalance, pledge] = await readCall(d.arrhon.bond, A.arrhonBond.abi, "check", [BigInt(i)]);
    bonds.push({ bondId: i, token: b.token, symbol: await symbolOf(b.token), dev: b.dev, bondEth: eth(b.amount), status: BOND_STATUS[Number(b.status)], slashable, devBalance: devBalance.toString(), pledge: pledge.toString() });
  }
  return { network: "local fork", visitor: VISITOR, sweep, dip, bonds };
}

// ------------------------------------------------------------------ boot seeding
/** Real curve coins with fees waiting: the seed poster puts small sweep bounties on the top few. */
export async function seedSweeps(waiting, n = 3) {
  const out = [];
  for (const c of (waiting?.candidates || []).slice(0, 20)) {
    if (out.length >= n) break;
    try {
      if (await readCall(c.curve, CURVE, "graduated")) continue;
      if ((await curveFees(c.curve)) === 0n) continue;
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
  const res = await fetch(`${CONFIG.ponsApi}/launches?sort=newest&stage=curve`, { signal: AbortSignal.timeout(30_000) });
  const items = ((await res.json()).items || []).filter((i) => i.quote?.isNative && isAddress(i.deployer || "") && isAddress(i.curve || ""));
  forkState.dipCoins = items.slice(0, 12).map((i) => ({ token: getAddress(i.address), curve: getAddress(i.curve), symbol: String(i.symbol || "?").slice(0, 24) }));
  const out = [];
  const now = await nowSec();
  for (const it of items) {
    if (out.length >= n) break;
    if (out.some((o) => o.dev === it.deployer.toLowerCase())) continue;
    try {
      const bal = await readCall(it.address, ERC20, "balanceOf", [it.deployer]);
      if (bal < 10n ** 18n) continue;
      await setBalance(it.deployer, 10n ** 18n);
      const r = await sendTx({
        from: it.deployer, to: D().arrhon.bond, value: parseEther("0.25"),
        data: encodeFunctionData({ abi: A.arrhonBond.abi, functionName: "post", args: [it.address, bal, BigInt(now + 7 * 86400)] }),
      });
      const ev = decodeLogs(r).find((l) => l.event === "Posted");
      out.push({ bondId: Number(ev.args.id), symbol: it.symbol, dev: it.deployer.toLowerCase() });
    } catch {
      /* skip coins that fail on the fork */
    }
  }
  return out;
}

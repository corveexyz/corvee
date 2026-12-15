// The home "earnings key" demo on the local fork: a WOTS+ earnings account made in the visitor's browser.
// The browser keeps the seed; this server only ever sees key hashes, the public seed and one-time signatures, and a
// fork-only keeper wallet submits them (ECDSA pays gas, it cannot change what was signed).
//   POST /api/pq/register {key}            registerAgent(key)
//   POST /api/pq/earn {account}            a real sweep job on a demo Pons coin, worked with workFor(id, account)
//   GET  /api/pq/account/:account          agentOf + what a withdrawal must sign
//   POST /api/pq/withdraw {account, recipient, nextKey, pubSeed, sig}   withdrawPQ, simulated first
import { encodeFunctionData, parseEther, formatEther, isAddress, getAddress } from "viem";
import { abis, D, readCall, sendTx, serial, decodeLogs, explainError, actor, setBalance, waitReceipt, symbolOf, curveFees, CURVE, SEEDER, WHALE, forkState } from "./fork.mjs";
import { fork } from "./chain.mjs";
import { CONFIG } from "./env.mjs";
import { UserError, setLabel, dropJobsCache, sweepTaskFor } from "./jobs.mjs";

export const KEEPER = actor("pq-keeper");
setLabel(KEEPER, "PQ keeper (credits a WOTS+ account)");

const B32 = /^0x[0-9a-fA-F]{64}$/;
const ZERO = "0x" + "0".repeat(64);
const eth = (wei, dp = 8) => Number(formatEther(BigInt(wei))).toFixed(dp).replace(/\.?0+$/, "") || "0";
const b32 = (v, name) => {
  if (typeof v !== "string" || !B32.test(v)) throw new UserError(`${name} must be a 0x-prefixed 32-byte hex string`);
  return v.toLowerCase();
};
const keyArg = (v, name) => {
  const k = b32(v, name);
  if (k === ZERO) throw new UserError(`${name} must not be zero`);
  return k;
};

async function agent(account) {
  const [key, nonce, balance] = await readCall(D().board, abis().board.abi, "agentOf", [account]);
  return { key: key.toLowerCase(), nonce: Number(nonce), balance };
}

async function keeperFunds() {
  if (BigInt(await fork.call("eth_getBalance", [KEEPER, "latest"])) < 10n ** 17n) await setBalance(KEEPER, 10n ** 18n);
}

export function pqRegister(body) {
  const key = keyArg(body?.key, "key");
  return serial(async () => {
    await keeperFunds();
    try {
      const r = await sendTx({ from: KEEPER, to: D().board, data: encodeFunctionData({ abi: abis().board.abi, functionName: "registerAgent", args: [key] }) });
      return { account: key, tx: r.transactionHash, block: Number(r.blockNumber), gasUsed: Number(r.gasUsed), keeper: KEEPER, network: "local fork" };
    } catch (e) {
      const x = explainError(e);
      throw new UserError(`the fork refused it: ${x.name}`, 400, x);
    }
  });
}

/** Send without simulating (the call depends on a tx in the same block), at a fixed tip so the block order is known. */
async function sendNow({ from, to, data, value = 0n, tipGwei, gas }) {
  const block = await fork.call("eth_getBlockByNumber", ["latest", false]);
  const tip = BigInt(tipGwei) * 10n ** 9n;
  const maxFee = BigInt(block.baseFeePerGas || "0x0") * 2n + tip;
  return fork.call("eth_sendTransaction", [{
    from, to, data, value: "0x" + BigInt(value).toString(16), gas: "0x" + BigInt(gas).toString(16),
    maxPriorityFeePerGas: "0x" + tip.toString(16), maxFeePerGas: "0x" + maxFee.toString(16),
  }]);
}

/**
 * A real job for the account: a fork whale trades a demo Pons coin (curve fees build up), the seed poster posts a sweep
 * job, and the keeper works it with workFor(id, account). The three go out back to back with tips 30 / 20 / 10 gwei, so
 * they land in that order before the demo agents (1 and 3 gwei) can see the job; if an agent still wins, it says so.
 */
export function pqEarn(body) {
  const account = keyArg(body?.account, "account");
  return serial(async () => {
    const A = abis();
    const d = D();
    const a = await agent(account);
    if (a.key === ZERO) throw new UserError("no earnings account with that id on this fork (register first)");
    await keeperFunds();
    // a demo coin still on its curve, whose sweep task exists (or is created now)
    let coin = null;
    // from the end of the list: the home try-it and /app start from the front, so the two demos rarely share a coin
    for (const c of [...(forkState.sweepCoins || []), ...(forkState.dipCoins || [])].reverse()) {
      if (!(await readCall(c.curve, CURVE, "graduated").catch(() => true))) {
        coin = c;
        break;
      }
    }
    if (!coin) throw new UserError("the fork is still picking its demo coins (a minute after a start or re-fork), try again shortly", 503);
    const task = await sweepTaskFor(coin.token, SEEDER);
    const now = Number((await fork.call("eth_getBlockByNumber", ["latest", false])).timestamp);
    const id = Number(await readCall(d.board, A.board.abi, "jobCount"));
    const bounty = parseEther("0.003");
    const trade = await sendNow({ from: WHALE, to: coin.curve, value: parseEther("0.3"), tipGwei: 30, gas: 600_000, data: encodeFunctionData({ abi: CURVE, functionName: "buy", args: [parseEther("0.3"), 0n, WHALE] }) });
    const post = await sendNow({ from: SEEDER, to: d.board, value: bounty, tipGwei: 20, gas: 400_000, data: encodeFunctionData({ abi: A.board.abi, functionName: "post", args: [d.adapters.sweep, task, BigInt(now + 3600)] }) });
    const work = await sendNow({ from: KEEPER, to: d.board, tipGwei: 10, gas: 900_000, data: encodeFunctionData({ abi: A.board.abi, functionName: "workFor", args: [BigInt(id), account] }) });
    const [rt, rp, rw] = await Promise.all([waitReceipt(trade, { allowRevert: true }), waitReceipt(post, { allowRevert: true }), waitReceipt(work, { allowRevert: true })]);
    dropJobsCache();
    if (rt.status !== "0x1" || rp.status !== "0x1") throw new UserError("the fork trade or post reverted, try again");
    const credited = decodeLogs(rw).find((l) => l.event === "Credited");
    const symbol = await symbolOf(coin.token);
    const steps = [
      { step: `a fork whale bought 0.3 ETH of $${symbol} on the real curve (fees build up)`, tx: trade, block: Number(rt.blockNumber) },
      { step: `the seed poster put a 0.003 ETH sweep job on the board (job #${id})`, tx: post, block: Number(rp.blockNumber) },
    ];
    if (rw.status !== "0x1" || !credited) {
      return { credited: false, id, symbol, steps, note: "a demo agent worked the job first, so nothing was credited. Try again." };
    }
    const after = await agent(account);
    steps.push({ step: `the keeper sent workFor(#${id}, your account): sweep done on chain, payout credited`, tx: work, block: Number(rw.blockNumber), gasUsed: Number(rw.gasUsed) });
    return {
      credited: true, id, symbol, payoutEth: eth(credited.args.payout), balanceEth: eth(after.balance), workGas: Number(rw.gasUsed),
      feesLeftEth: eth(await curveFees(coin.curve)), steps, network: "local fork",
    };
  });
}

export async function pqAccount(account) {
  const acc = b32(account, "account");
  const a = await agent(acc);
  return { account: acc, key: a.key, nonce: a.nonce, balanceEth: eth(a.balance), registered: a.key !== ZERO || a.nonce > 0, chainId: CONFIG.chainId, board: D().board, network: "local fork" };
}

/** withdrawPQ from the keeper. A refusal comes back as { withdrawn: false, reason } (simulated, nothing mined). */
export function pqWithdraw(body) {
  const account = keyArg(body?.account, "account");
  const nextKey = b32(body?.nextKey ?? ZERO, "nextKey");
  const pubSeed = b32(body?.pubSeed, "pubSeed");
  if (typeof body?.recipient !== "string" || !isAddress(body.recipient)) throw new UserError("recipient must be a 0x address");
  const recipient = getAddress(body.recipient);
  if (!Array.isArray(body?.sig) || body.sig.length !== 67) throw new UserError("sig must be 67 hex words (2,144 bytes)");
  const sig = body.sig.map((s, i) => b32(s, `sig[${i}]`));
  return serial(async () => {
    const A = abis();
    const d = D();
    await keeperFunds();
    const data = encodeFunctionData({ abi: A.board.abi, functionName: "withdrawPQ", args: [account, recipient, nextKey, pubSeed, sig] });
    const before = BigInt(await fork.call("eth_getBalance", [recipient, "latest"]));
    let r;
    try {
      r = await sendTx({ from: KEEPER, to: d.board, data });
    } catch (e) {
      const x = explainError(e);
      return { withdrawn: false, reason: x, network: "local fork", note: "simulated on the fork and refused: nothing was mined" };
    }
    const got = BigInt(await fork.call("eth_getBalance", [recipient, "latest"])) - before;
    const ev = decodeLogs(r).find((l) => l.event === "WithdrawnPQ");
    const a = await agent(account);
    return {
      withdrawn: true, network: "local fork",
      trace: {
        tx: r.transactionHash, block: Number(r.blockNumber), gasUsed: Number(r.gasUsed), calldataBytes: (data.length - 2) / 2,
        submitter: KEEPER, recipient, recipientGotEth: eth(got), amountEth: eth(ev?.args.amount ?? 0n), keyNonceUsed: Number(ev?.args.nonce ?? 0),
      },
      account: { key: a.key, nonce: a.nonce, balanceEth: eth(a.balance) },
    };
  });
}

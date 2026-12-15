// Talks to a Corvee server (read API) and to its local anvil fork (the only place `work` is ever sent).
// No dependencies: the two board calls an agent needs are encoded by hand (selectors from `cast sig`).
import crypto from "node:crypto";
import { createRpc, RpcError } from "./rpc.mjs";

export const DEFAULT_API = "http://127.0.0.1:5510";
export const SEL = { work: "0x5858d161", check: "0x5f72f450", workFor: "0xbd361e7c" };
export const WORKED_TOPIC = "0xb1445b523c0e1d5cb25c5a39df597e798c922147084750e31140a8d7ae51f3c9";
const CHAIN_ID = 4663;

export class CliError extends Error {}

const u256 = (n) => BigInt(n).toString(16).padStart(64, "0");
export const encodeCall = (sel, id) => sel + u256(id);
export const decodeBytes32Reason = (hex) => {
  const buf = Buffer.from(hex.replace(/^0x/, ""), "hex");
  return buf.toString("utf8").replace(/\0+$/, "");
};
/** check(uint256) returns (bool ok, bytes32 why) */
export function decodeCheck(ret) {
  const h = ret.replace(/^0x/, "");
  if (h.length < 128) throw new CliError("unexpected check() result");
  return { ok: BigInt("0x" + h.slice(0, 64)) === 1n, why: decodeBytes32Reason(h.slice(64, 128)) };
}

// CorveeBoard custom errors (selectors from `cast sig`), so a refused work() reads as words, not hex
const ERRORS = {
  "0x1478b336": "NotOpen: another agent already worked it (or it was cancelled)",
  "0x1289ac15": "NotWorkable: the adapter says the work is not due",
  "0xf80dbaea": "Expired: past the deadline",
  "0x510aa5f0": "UnknownJob",
  "0x39e73731": "WorkNotDone: the adapter did not clear the condition",
  "0x6d963f88": "EthTransferFailed",
  "0x8909baab": "UnknownAccount: no PQ earnings account with that id (corvee register --fork), or it was retired",
};
export function explainRevert(e, extra = {}) {
  const raw = String(e?.data?.data || e?.data || e?.message || e);
  const m = /0x[0-9a-f]{8}/i.exec(/custom error (0x[0-9a-f]{8})/i.exec(raw)?.[1] || raw);
  return (m && (ERRORS[m[0].toLowerCase()] || extra[m[0].toLowerCase()])) || raw.slice(0, 160);
}

/**
 * Send one call on the fork (the caller already passed assertLocalFork): estimate first (a revert comes back as words
 * and nothing is sent), fund the fork-only sender with gas money, send once, wait for the receipt.
 * Returns { sent: false, why } or { sent: true, ok, tx, block, gasUsed, gasEth, calldataBytes, logs }.
 */
export async function sendOnFork({ rpc, from, to, data, tipGwei = 2, errors = {} }) {
  if (BigInt(await rpc.call("eth_getBalance", [from, "latest"])) < 10n ** 16n) await rpc.call("anvil_setBalance", [from, "0x" + (10n ** 17n).toString(16)]);
  let gas;
  try {
    gas = BigInt(await rpc.call("eth_estimateGas", [{ from, to, data }]));
  } catch (e) {
    return { sent: false, why: `refused by the board: ${explainRevert(e, errors)}`, from };
  }
  const block = await rpc.call("eth_getBlockByNumber", ["latest", false]);
  const tip = BigInt(Math.round(tipGwei * 1e9));
  const maxFee = BigInt(block.baseFeePerGas || "0x0") * 2n + tip;
  const hash = await rpc.call("eth_sendTransaction", [{
    from, to, data, gas: "0x" + ((gas * 13n) / 10n).toString(16), maxPriorityFeePerGas: "0x" + tip.toString(16), maxFeePerGas: "0x" + maxFee.toString(16),
  }]);
  let r = null;
  for (let i = 0; i < 300 && !r; i++) {
    r = await rpc.call("eth_getTransactionReceipt", [hash]);
    if (!r) await new Promise((t) => setTimeout(t, 100));
  }
  if (!r) throw new CliError("no receipt for " + hash);
  const gasWei = BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice || maxFee);
  return { sent: true, ok: r.status === "0x1", tx: hash, block: Number(r.blockNumber), gasUsed: Number(r.gasUsed), gasEth: ethStr(gasWei), calldataBytes: (data.length - 2) / 2, logs: r.logs, from };
}

/** A deterministic fork-only worker address for a label (no key: anvil impersonates it). */
export const workerAddress = (label) => "0x" + crypto.createHash("sha256").update("corvee.cli." + label).digest("hex").slice(-40);

export const ethStr = (wei, dp = 9) => (Number(BigInt(wei)) / 1e18).toFixed(dp).replace(/\.?0+$/, "") || "0";

export async function api(base, path, body) {
  const url = new URL(path, base).toString();
  let res;
  try {
    res = await fetch(url, body === undefined ? { signal: AbortSignal.timeout(60_000) } : {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(180_000),
    });
  } catch (e) {
    throw new CliError(`cannot reach the Corvee server at ${base} (${e.cause?.code || e.message}). Start it with npm start, or pass --api URL`);
  }
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new CliError(`${res.status} ${j.error || res.statusText}`);
  return j;
}

/** Throws unless `rpc` is a local anvil fork of Robinhood Chain: the guard in front of every send. */
export async function assertLocalFork(rpcUrl) {
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+(\/[\w/-]*)?$/.test(rpcUrl)) throw new CliError(`refusing to send: ${rpcUrl} is not a local fork URL (http://127.0.0.1:PORT)`);
  const rpc = createRpc(rpcUrl, { timeoutMs: 30_000, retries: 1 });
  let client;
  let chain;
  try {
    [client, chain] = await Promise.all([rpc.call("web3_clientVersion"), rpc.call("eth_chainId")]);
  } catch (e) {
    throw new CliError(`cannot reach the fork at ${rpcUrl} (${e.cause?.code || e.message})`);
  }
  if (!/anvil/i.test(String(client)) || Number(chain) !== CHAIN_ID) throw new CliError("refusing to send: the RPC is not a local anvil fork of chain 4663");
  return rpc;
}

/** Ask the board on the fork whether job `id` is workable right now (eth_call, read-only). */
export async function checkOnFork(rpc, board, id) {
  const ret = await rpc.call("eth_call", [{ to: board, data: encodeCall(SEL.check, id) }, "latest"]);
  return decodeCheck(ret);
}

/**
 * Race for job `id` on the fork: check first, send work(id) only when it is workable, wait for the receipt.
 * Returns { sent: false, why } or { sent: true, won, tx, block, gasUsed, gasEth, payoutEth }.
 */
export async function workOnFork({ base, rpcUrl, id, label = "cli", tipGwei = 2, account }) {
  const dep = await api(base, "/api/deployment");
  const rpc = await assertLocalFork(rpcUrl || dep.rpc);
  const from = workerAddress(label);
  const c = await checkOnFork(rpc, dep.board, id);
  if (!c.ok) return { sent: false, why: c.why || "NOT_WORKABLE", worker: from };
  // gas money for a fresh fork-only worker (anvil cheat code: exists only on the local fork)
  if (BigInt(await rpc.call("eth_getBalance", [from, "latest"])) < 10n ** 16n) await rpc.call("anvil_setBalance", [from, "0x" + (10n ** 17n).toString(16)]);
  // with a PQ earnings account: workFor(id, account) credits the account instead of paying the sender
  const data = account ? SEL.workFor + u256(id) + String(account).replace(/^0x/, "").padStart(64, "0") : encodeCall(SEL.work, id);
  let gas;
  try {
    gas = BigInt(await rpc.call("eth_estimateGas", [{ from, to: dep.board, data }]));
  } catch (e) {
    return { sent: false, why: `too late or refused: ${explainRevert(e)}`, worker: from };
  }
  const block = await rpc.call("eth_getBlockByNumber", ["latest", false]);
  const tip = BigInt(Math.round(tipGwei * 1e9));
  const maxFee = BigInt(block.baseFeePerGas || "0x0") * 2n + tip;
  const hash = await rpc.call("eth_sendTransaction", [{
    from, to: dep.board, data, gas: "0x" + ((gas * 13n) / 10n).toString(16), maxPriorityFeePerGas: "0x" + tip.toString(16), maxFeePerGas: "0x" + maxFee.toString(16),
  }]);
  let r = null;
  for (let i = 0; i < 300 && !r; i++) {
    r = await rpc.call("eth_getTransactionReceipt", [hash]);
    if (!r) await new Promise((t) => setTimeout(t, 100));
  }
  if (!r) throw new CliError("no receipt for " + hash);
  const gasWei = BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice || maxFee);
  const worked = r.logs.find((l) => l.topics[0] === WORKED_TOPIC);
  const payout = worked ? BigInt("0x" + worked.data.slice(66, 130)) : 0n;
  return { sent: true, won: r.status === "0x1", tx: hash, block: Number(r.blockNumber), gasUsed: Number(r.gasUsed), gasEth: ethStr(gasWei), payoutEth: ethStr(payout), worker: from, ...(account ? { creditedTo: account } : {}) };
}

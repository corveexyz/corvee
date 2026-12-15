// "Work waiting on mainnet right now": how many Pons curve coins have fees waiting to be swept, and how much ETH.
// Read-only: Pons API (list of curve-stage ETH-paired coins, newest first) + eth_call on the live Robinhood Chain RPC
// (curve.quoteFeeBalance() + curve.creatorTaxBalance()), batched, all at one pinned block. Cached in data/waiting.json.
import fs from "node:fs";
import path from "node:path";
import { CONFIG } from "./env.mjs";
import { encodeFunctionData, decodeFunctionResult, parseAbi } from "viem";
import { live } from "./chain.mjs";

export const SEL = { quoteFeeBalance: "0xed479c47", creatorTaxBalance: "0xdb2bd533" };
export const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11";
const MULTICALL_ABI = parseAbi([
  "struct Call3 { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call3[] calls) payable returns (Result[] returnData)",
]);
const FILE = path.join(CONFIG.dataDir, "waiting.json");
const MAX_PAGES = 1000; // 40 coins per page
const BATCH = 150; // curves per Multicall3 eth_call (2 reads each)

/** Every curve-stage, ETH-paired Pons coin the API lists (newest first), up to MAX_PAGES pages. */
export async function listCurveCoins({ ponsApi = CONFIG.ponsApi, maxPages = MAX_PAGES } = {}) {
  const coins = [];
  let cursor = "";
  let complete = false;
  for (let page = 0; page < maxPages; page++) {
    const url = `${ponsApi}/launches?sort=newest&stage=curve${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`Pons API ${res.status}`);
    const j = await res.json();
    for (const i of j.items || []) {
      if (i.stage === "curve" && /^0x[0-9a-f]{40}$/i.test(i.curve || "") && i.quote?.isNative) {
        coins.push({ token: i.address, curve: i.curve, symbol: String(i.symbol || "?").slice(0, 24), name: String(i.name || "").slice(0, 60), deployer: i.deployer, createdAt: i.createdAt, creatorTaxBps: i.creatorTaxBps ?? null });
      }
    }
    if (!j.nextCursor) {
      complete = true;
      break;
    }
    cursor = j.nextCursor;
    await sleep(150);
  }
  return { coins, complete };
}

const sleep = (ms) => new Promise((t) => setTimeout(t, ms));

/** One eth_call through Multicall3 for a slice of curves: [[quoteFee, creatorTax] | null, ...]. */
async function multiRead(slice, blockTag, rpc) {
  const calls = slice.flatMap((c) => [
    { target: c.curve, allowFailure: true, callData: SEL.quoteFeeBalance },
    { target: c.curve, allowFailure: true, callData: SEL.creatorTaxBalance },
  ]);
  const data = encodeFunctionData({ abi: MULTICALL_ABI, functionName: "aggregate3", args: [calls] });
  for (let attempt = 0; ; attempt++) {
    try {
      const ret = await rpc.call("eth_call", [{ to: MULTICALL3, data }, blockTag]);
      const res = decodeFunctionResult({ abi: MULTICALL_ABI, functionName: "aggregate3", data: ret });
      return slice.map((_, k) => {
        const q = res[2 * k];
        const t = res[2 * k + 1];
        return q.success && t.success && q.returnData.length === 66 && t.returnData.length === 66 ? [BigInt(q.returnData), BigInt(t.returnData)] : null;
      });
    } catch (e) {
      // the public RPC answers 429 "Rate Limit Hit, limit will reset in 60 seconds": wait it out, a few times
      if (attempt >= 4) throw e;
      await sleep(/rate limit/i.test(String(e.message)) ? 20_000 : 2_000);
    }
  }
}

/** Reads the fees waiting on each curve at one block. Returns rows with fees > 0, largest first. */
export async function readFees(coins, blockTag, rpc = live) {
  const rows = [];
  let errors = 0;
  for (let i = 0; i < coins.length; i += BATCH) {
    const slice = coins.slice(i, i + BATCH);
    const out = await multiRead(slice, blockTag, rpc);
    slice.forEach((c, k) => {
      if (!out[k]) return errors++;
      const [q, t] = out[k];
      const fees = q + t;
      if (fees > 0n) rows.push({ ...c, quoteFee: q.toString(), creatorTax: t.toString(), fees: fees.toString() });
    });
    await sleep(600); // stay well under the public RPC's rate limit (the fork shares it)
  }
  rows.sort((a, b) => (BigInt(b.fees) > BigInt(a.fees) ? 1 : -1));
  return { rows, errors };
}

export const fmtEth = (wei, dp = 4) => {
  const v = Number(BigInt(wei)) / 1e18;
  return v.toFixed(dp);
};

export async function computeWaiting() {
  const started = Date.now();
  const { coins, complete } = await listCurveCoins();
  const block = await live.call("eth_getBlockByNumber", ["latest", false]);
  const blockTag = block.number;
  const { rows, errors } = await readFees(coins, blockTag);
  const total = rows.reduce((s, r) => s + BigInt(r.fees), 0n);
  return {
    computedAt: new Date().toISOString(),
    block: Number(block.number),
    blockTime: new Date(Number(block.timestamp) * 1000).toISOString(),
    coinsScanned: coins.length,
    listComplete: complete,
    coinsWithFees: rows.length,
    totalFeesWei: total.toString(),
    totalFeesEth: fmtEth(total, 4),
    top: rows.slice(0, 25).map((r) => ({ ...r, feesEth: fmtEth(r.fees, 6) })),
    candidates: rows.slice(0, 60).map((r) => ({ token: r.token, curve: r.curve, symbol: r.symbol, fees: r.fees })),
    errors,
    seconds: Math.round((Date.now() - started) / 1000),
    method:
      "Pons API /launches?stage=curve (every curve-stage, ETH-paired coin it lists) -> quoteFeeBalance() + creatorTaxBalance() " +
      "on each bonding curve via eth_call on the Robinhood Chain RPC, all at the same block. Read-only. Graduated coins are not " +
      "counted (their fees live in the Uniswap v4 hook, not on a curve).",
  };
}

export function readWaiting() {
  try {
    return JSON.parse(fs.readFileSync(FILE, "utf8"));
  } catch {
    return null;
  }
}

export function writeWaiting(w) {
  fs.writeFileSync(FILE + ".tmp", JSON.stringify(w, null, 2));
  fs.renameSync(FILE + ".tmp", FILE);
}

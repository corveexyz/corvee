// End-to-end WOTS+ earnings round trip against a running `npm start` (local fork), through the same API the home demo
// uses: key made here -> registerAgent -> a real sweep job worked with workFor -> withdrawPQ signed here.
// Also: a flipped bit and a replay must be refused. Writes docs/pq-demo.json (gas, sizes, txs). `--runs N` repeats.
import fs from "node:fs";
import crypto from "node:crypto";
import { keyOf, sign, keyFromSig, withdrawDigest, toHex, fromHex, SIG_BYTES } from "../cli/lib/wots.mjs";

const BASE = process.env.CORVEE_API || "http://127.0.0.1:5510";
const runs = Number(process.argv[process.argv.indexOf("--runs") + 1]) || 1;
const post = async (p, body) => {
  const r = await fetch(BASE + p, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(`${p}: ${r.status} ${j.error}`);
  return j;
};
const get = async (p) => (await fetch(BASE + p)).json();
const check = (cond, what) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${what}`);
  if (!cond) process.exitCode = 1;
};

const out = [];
for (let n = 0; n < runs; n++) {
  const seed = new Uint8Array(crypto.randomBytes(32));
  let t0 = performance.now();
  const k0 = keyOf(seed, 0);
  const keyMs = Math.round(performance.now() - t0);
  const reg = await post("/api/pq/register", { key: k0.key });
  check(reg.account === k0.key, `registerAgent gas ${reg.gasUsed}`);
  const earn = await post("/api/pq/earn", { account: k0.key });
  check(earn.credited, `earn: job #${earn.id} on $${earn.symbol} credited ${earn.payoutEth} ETH, workFor gas ${earn.workGas}`);
  const acc = await get(`/api/pq/account/${k0.key}`);
  check(acc.nonce === 0 && Number(acc.balanceEth) > 0, `account balance ${acc.balanceEth} ETH, key #${acc.nonce}`);
  const recipient = toHex(crypto.randomBytes(20));
  const nextKey = keyOf(seed, 1).key;
  const digest = withdrawDigest({ chainId: acc.chainId, board: acc.board, account: k0.key, nonce: 0, recipient, nextKey });
  t0 = performance.now();
  const sig = sign(seed, 0, digest);
  const signMs = Math.round(performance.now() - t0);
  check(keyFromSig(digest, sig, k0.pubSeed, 0) === k0.key, `signed here in ${signMs} ms, ${SIG_BYTES} bytes, verifies here`);
  const bad = [...sig];
  const b = fromHex(bad[7]);
  b[31] ^= 1;
  bad[7] = toHex(b);
  const forged = await post("/api/pq/withdraw", { account: k0.key, recipient, nextKey, pubSeed: k0.pubSeed, sig: bad });
  check(!forged.withdrawn && forged.reason.name === "BadPQSignature", `flipped bit refused: ${forged.reason?.name}`);
  const w = await post("/api/pq/withdraw", { account: k0.key, recipient, nextKey, pubSeed: k0.pubSeed, sig });
  check(w.withdrawn && w.trace.recipientGotEth === acc.balanceEth, `withdrawPQ verified on chain: recipient got ${w.trace?.recipientGotEth} ETH, gas ${w.trace?.gasUsed}, calldata ${w.trace?.calldataBytes} bytes`);
  check(w.account?.key === nextKey && w.account?.nonce === 1, "key #1 now controls the account");
  const replay = await post("/api/pq/withdraw", { account: k0.key, recipient, nextKey, pubSeed: k0.pubSeed, sig });
  check(!replay.withdrawn && replay.reason.name === "BadPQSignature", `replay refused: ${replay.reason?.name}`);
  out.push({ keyMs, signMs, registerGas: reg.gasUsed, workForGas: earn.workGas, withdrawGas: w.trace?.gasUsed, calldataBytes: w.trace?.calldataBytes, signatureBytes: SIG_BYTES, payoutEth: earn.payoutEth, coin: earn.symbol, withdrawTx: w.trace?.tx });
}
fs.writeFileSync(new URL("../docs/pq-demo.json", import.meta.url), JSON.stringify({ note: "scripts/pq-demo.mjs against npm start (local fork of Robinhood Chain); whole-tx gas from receipts", at: new Date().toISOString(), runs: out }, null, 2) + "\n");
console.log(process.exitCode ? "PQ DEMO FAILED" : `PQ DEMO OK (${runs} run${runs > 1 ? "s" : ""})`);

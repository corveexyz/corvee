// WOTS+ JS signer (cli/lib/wots.mjs) and its zero-dependency keccak: checked against @noble/hashes, round trips,
// tamper checks, and the committed vector that PQ.t.sol spends on chain.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { keccak_256 } from "@noble/hashes/sha3";
import { keccak256 } from "../cli/lib/keccak.mjs";
import { keyOf, sign, keyFromSig, withdrawDigest, cancelDigest, digits, toHex, fromHex, SIG_BYTES, ZERO32 } from "../cli/lib/wots.mjs";

const hx = (b) => Buffer.from(b).toString("hex");

test("keccak256 matches @noble/hashes on every block edge", () => {
  for (const n of [0, 1, 31, 32, 33, 64, 135, 136, 137, 271, 272, 273, 1000, 2176, 5000]) {
    const d = crypto.randomBytes(n);
    assert.equal(hx(keccak256(d)), hx(keccak_256(d)), `length ${n}`);
  }
  assert.equal(hx(keccak256(new Uint8Array())), "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470");
});

test("digits: 64 nibbles + a 3-nibble checksum", () => {
  const d = digits(new Uint8Array(32).fill(0xff));
  assert.equal(d.length, 67);
  assert.deepEqual(d.slice(64), [0, 0, 0]);
  const z = digits(new Uint8Array(32));
  assert.deepEqual(z.slice(64), [3, 12, 0]); // 960 = 0x3c0
});

test("sign then keyFromSig gives the key; any change breaks it", () => {
  const seed = new Uint8Array(crypto.randomBytes(32));
  const k = keyOf(seed, 3);
  const d = withdrawDigest({ chainId: 4663, board: "0x" + "b0".repeat(20), account: k.key, nonce: 3, recipient: "0x" + "c0".repeat(20), nextKey: keyOf(seed, 4).key });
  const sig = sign(seed, 3, d);
  assert.equal(sig.length * 32, SIG_BYTES);
  assert.equal(keyFromSig(d, sig, k.pubSeed, 3), k.key);
  const bad = [...sig];
  const b = fromHex(bad[20]);
  b[0] ^= 0x80;
  bad[20] = toHex(b);
  assert.notEqual(keyFromSig(d, bad, k.pubSeed, 3), k.key, "flipped bit");
  assert.notEqual(keyFromSig(d, sig, k.pubSeed, 2), k.key, "wrong leaf");
  const d2 = withdrawDigest({ chainId: 4663, board: "0x" + "b0".repeat(20), account: k.key, nonce: 3, recipient: "0x" + "c1".repeat(20), nextKey: ZERO32 });
  assert.notEqual(keyFromSig(d2, sig, k.pubSeed, 3), k.key, "other message");
});

test("digests bind chain id, board, job id and recipient", () => {
  const base = { chainId: 4663, board: "0x" + "b0".repeat(20), id: 5, recipient: "0x" + "c0".repeat(20) };
  const d = cancelDigest(base);
  assert.notEqual(cancelDigest({ ...base, chainId: 1 }), d);
  assert.notEqual(cancelDigest({ ...base, board: "0x" + "b1".repeat(20) }), d);
  assert.notEqual(cancelDigest({ ...base, id: 6 }), d);
  assert.notEqual(cancelDigest({ ...base, recipient: "0x" + "c1".repeat(20) }), d);
});

test("the committed forge vector matches this signer (scripts/pq-vector.mjs --check)", () => {
  const r = spawnSync(process.execPath, ["scripts/pq-vector.mjs", "--check"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});

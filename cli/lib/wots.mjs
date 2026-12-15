// WOTS+ over keccak256 (n = 32, w = 16, 67 chains): the JS twin of contracts/src/WotsVerifier.sol and of the Solidity
// reference signer contracts/test/PQKeys.sol. No dependencies (keccak.mjs), so the same file runs in the CLI, the
// server, the tests and the browser bundle (web-src/js/lib/pq.js). Adapted from ARRHON's server/wots.mjs.
//
// Corvee keys: one 32-byte secret seed gives a sequence of one-time keys, one per key nonce:
//   pubSeed(n) = keccak256("CORVEE-PQ-PUB" ++ seed ++ uint32 n)
//   sk(n)[i]   = keccak256("CORVEE-PQ-SK" ++ seed ++ uint32 n ++ uint8 i)
//   pk(n)[i]   = chain(sk[i], 0 -> 15), masks use leaf index n
//   key(n)     = keccak256(pubSeed ++ pk[0] ++ ... ++ pk[66])       (what the board stores)
// An earnings account is key(0) of a seed; every withdrawal signs with key(n) and commits key(n + 1).
// A cancel key is key(0) of its own fresh seed and signs exactly one cancel.
import { keccak256 } from "./keccak.mjs";

export const LEN = 67;
export const SIG_BYTES = LEN * 32; // 2,144
export const PQ_MAX_NONCE = 1023;

const enc = new TextEncoder();
export const keccak = (b) => keccak256(b);

export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
export function toHex(b) {
  let s = "0x";
  for (const x of b) s += x.toString(16).padStart(2, "0");
  return s;
}
export function fromHex(h) {
  const s = String(h).replace(/^0x/, "");
  if (s.length % 2 || /[^0-9a-f]/i.test(s)) throw new Error("bad hex");
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16);
  return out;
}
const u32 = (n) => new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const word = (big) => fromHex(BigInt(big).toString(16).padStart(64, "0"));
const addrWord = (a) => {
  if (!/^0x[0-9a-fA-F]{40}$/.test(a)) throw new Error("bad address");
  return concat(new Uint8Array(12), fromHex(a));
};
const b32 = (h) => {
  const b = typeof h === "string" ? fromHex(h) : h;
  if (b.length !== 32) throw new Error("expected 32 bytes");
  return b;
};
const checkNonce = (n) => {
  if (!Number.isInteger(n) || n < 0 || n > PQ_MAX_NONCE) throw new Error("key nonce: 0 to 1023");
};

/** The 67 base-16 digits: 64 message nibbles (high first) + 3 checksum nibbles. */
export function digits(msgHash) {
  if (msgHash.length !== 32) throw new Error("message hash must be 32 bytes");
  const d = [];
  let csum = 0;
  for (let i = 0; i < 32; i++) d.push(msgHash[i] >> 4, msgHash[i] & 15);
  for (let i = 0; i < 64; i++) csum += 15 - d[i];
  d.push((csum >> 8) & 15, (csum >> 4) & 15, csum & 15);
  return d;
}

/** mask = keccak256(pubSeed ++ uint256(leaf << 16 | i << 8 | j)); next = keccak256(pubSeed ++ (x xor mask)). */
export function chain(x, leaf, i, from, to, pubSeed) {
  const mbuf = new Uint8Array(64);
  const fbuf = new Uint8Array(64);
  mbuf.set(pubSeed, 0);
  fbuf.set(pubSeed, 0);
  let cur = x;
  for (let j = from; j < to; j++) {
    const idx = leaf * 65536 + (i << 8) + j; // leaf <= 1023: fits in 26 bits
    mbuf[60] = (idx >>> 24) & 255;
    mbuf[61] = (idx >>> 16) & 255;
    mbuf[62] = (idx >>> 8) & 255;
    mbuf[63] = idx & 255;
    const m = keccak(mbuf);
    for (let k = 0; k < 32; k++) fbuf[32 + k] = cur[k] ^ m[k];
    cur = keccak(fbuf);
  }
  return cur;
}

export function pubSeedOf(seed, nonce) {
  checkNonce(nonce);
  return keccak(concat(enc.encode("CORVEE-PQ-PUB"), seed, u32(nonce)));
}
export function skOf(seed, nonce, i) {
  return keccak(concat(enc.encode("CORVEE-PQ-SK"), seed, u32(nonce), new Uint8Array([i])));
}

/** { nonce, pubSeed, key } for key `nonce` of `seed` (67 x 15 chain steps, ~2,000 keccak calls). */
export function keyOf(seed, nonce = 0) {
  if (!(seed instanceof Uint8Array) || seed.length !== 32) throw new Error("seed must be 32 bytes");
  const pubSeed = pubSeedOf(seed, nonce);
  const ends = [];
  for (let i = 0; i < LEN; i++) ends.push(chain(skOf(seed, nonce, i), nonce, i, 0, 15, pubSeed));
  return { nonce, pubSeed: toHex(pubSeed), key: toHex(keccak(concat(pubSeed, ...ends))) };
}

/** Sign a 32-byte digest with key `nonce`: 67 chain values (hex), 2,144 bytes. */
export function sign(seed, nonce, digest) {
  const h = b32(digest);
  const pubSeed = pubSeedOf(seed, nonce);
  const d = digits(h);
  return d.map((di, i) => toHex(chain(skOf(seed, nonce, i), nonce, i, 0, di, pubSeed)));
}

/** The key hash a signature implies (what the contract recomputes). Valid iff it equals the stored key. */
export function keyFromSig(digest, sig, pubSeed, nonce) {
  const h = b32(digest);
  if (!Array.isArray(sig) || sig.length !== LEN) throw new Error("signature must have 67 elements");
  const ps = b32(pubSeed);
  const d = digits(h);
  const ends = sig.map((s, i) => chain(b32(s), nonce, i, d[i], 15, ps));
  return toHex(keccak(concat(ps, ...ends)));
}

const TAG_WITHDRAW = keccak(enc.encode("CORVEE-PQ-WITHDRAW-V1"));
const TAG_CANCEL = keccak(enc.encode("CORVEE-PQ-CANCEL-V1"));

/** keccak256(abi.encode(PQ_WITHDRAW, chainid, board, account, nonce, recipient, nextKey)): CorveeBoard.pqWithdrawDigest. */
export function withdrawDigest({ chainId, board, account, nonce, recipient, nextKey }) {
  return toHex(keccak(concat(TAG_WITHDRAW, word(chainId), addrWord(board), b32(account), word(nonce), addrWord(recipient), b32(nextKey))));
}
/** keccak256(abi.encode(PQ_CANCEL, chainid, board, id, recipient)): CorveeBoard.pqCancelDigest. */
export function cancelDigest({ chainId, board, id, recipient }) {
  return toHex(keccak(concat(TAG_CANCEL, word(chainId), addrWord(board), word(id), addrWord(recipient))));
}

export const ZERO32 = "0x" + "0".repeat(64);

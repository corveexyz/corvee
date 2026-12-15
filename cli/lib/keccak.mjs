// keccak256 (the Ethereum one: Keccak-f[1600], rate 136, pad 0x01..0x80), no dependencies, so the CLI stays
// install-free. 64-bit lanes are kept as two 32-bit halves. test/pq.test.mjs checks it against @noble/hashes.
const RC = [
  "0000000000000001", "0000000000008082", "800000000000808a", "8000000080008000", "000000000000808b", "0000000080000001",
  "8000000080008081", "8000000000008009", "000000000000008a", "0000000000000088", "0000000080008009", "000000008000000a",
  "000000008000808b", "800000000000008b", "8000000000008089", "8000000000008003", "8000000000008002", "8000000000000080",
  "000000000000800a", "800000008000000a", "8000000080008081", "8000000000008080", "0000000080000001", "8000000080008008",
].map((h) => [parseInt(h.slice(8), 16) | 0, parseInt(h.slice(0, 8), 16) | 0]); // [lo, hi]
// rotation offsets r[x + 5y]
const ROT = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];
// pi: lane x + 5y moves to y + 5 * ((2x + 3y) % 5)
const PI = [];
for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) PI[x + 5 * y] = y + 5 * ((2 * x + 3 * y) % 5);

const C = new Int32Array(10);
const B = new Int32Array(50);

function f1600(s) {
  for (let round = 0; round < 24; round++) {
    // theta
    for (let x = 0; x < 5; x++) {
      C[2 * x] = s[2 * x] ^ s[2 * x + 10] ^ s[2 * x + 20] ^ s[2 * x + 30] ^ s[2 * x + 40];
      C[2 * x + 1] = s[2 * x + 1] ^ s[2 * x + 11] ^ s[2 * x + 21] ^ s[2 * x + 31] ^ s[2 * x + 41];
    }
    for (let x = 0; x < 5; x++) {
      const p = 2 * ((x + 4) % 5);
      const n = 2 * ((x + 1) % 5);
      const dl = C[p] ^ ((C[n] << 1) | (C[n + 1] >>> 31));
      const dh = C[p + 1] ^ ((C[n + 1] << 1) | (C[n] >>> 31));
      for (let y = 0; y < 25; y += 5) {
        s[2 * (x + y)] ^= dl;
        s[2 * (x + y) + 1] ^= dh;
      }
    }
    // rho + pi
    for (let i = 0; i < 25; i++) {
      const lo = s[2 * i];
      const hi = s[2 * i + 1];
      const r = ROT[i];
      const t = 2 * PI[i];
      if (r === 0) {
        B[t] = lo;
        B[t + 1] = hi;
      } else if (r < 32) {
        B[t] = (lo << r) | (hi >>> (32 - r));
        B[t + 1] = (hi << r) | (lo >>> (32 - r));
      } else if (r === 32) {
        B[t] = hi;
        B[t + 1] = lo;
      } else {
        const m = r - 32;
        B[t] = (hi << m) | (lo >>> (32 - m));
        B[t + 1] = (lo << m) | (hi >>> (32 - m));
      }
    }
    // chi
    for (let y = 0; y < 25; y += 5) {
      for (let x = 0; x < 5; x++) {
        const a = 2 * (x + y);
        const b = 2 * (((x + 1) % 5) + y);
        const c = 2 * (((x + 2) % 5) + y);
        s[a] = B[a] ^ (~B[b] & B[c]);
        s[a + 1] = B[a + 1] ^ (~B[b + 1] & B[c + 1]);
      }
    }
    // iota
    s[0] ^= RC[round][0];
    s[1] ^= RC[round][1];
  }
}

const RATE = 136;

/** keccak256(bytes) -> Uint8Array(32) */
export function keccak256(data) {
  const s = new Int32Array(50);
  const len = data.length;
  const blocks = Math.floor(len / RATE) + 1;
  const block = new Uint8Array(RATE);
  for (let b = 0; b < blocks; b++) {
    block.fill(0);
    const start = b * RATE;
    const end = Math.min(start + RATE, len);
    block.set(data.subarray ? data.subarray(start, end) : data.slice(start, end));
    if (b === blocks - 1) {
      block[end - start] ^= 0x01;
      block[RATE - 1] ^= 0x80;
    }
    for (let i = 0; i < RATE / 4; i++) s[i] ^= block[4 * i] | (block[4 * i + 1] << 8) | (block[4 * i + 2] << 16) | (block[4 * i + 3] << 24);
    f1600(s);
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 8; i++) {
    const w = s[i];
    out[4 * i] = w & 255;
    out[4 * i + 1] = (w >>> 8) & 255;
    out[4 * i + 2] = (w >>> 16) & 255;
    out[4 * i + 3] = (w >>> 24) & 255;
  }
  return out;
}

// Post-quantum earnings account for an agent (WOTS+ over keccak256, see wots.mjs and /docs#pq).
// The secret seed is made and kept on this machine, in a local key file (default ~/.corvee/pq-key.json, mode 0600).
// Nothing secret is ever sent anywhere: the board only sees key hashes, public seeds and one-time signatures.
// Writes (register, withdraw) go to the LOCAL FORK only, through the same anvil guard as `work`.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { keccak, keyOf, sign, keyFromSig, withdrawDigest, toHex, fromHex, ZERO32, SIG_BYTES, PQ_MAX_NONCE } from "./wots.mjs";
import { api, assertLocalFork, sendOnFork, workerAddress, ethStr, CliError } from "./board.mjs";

const CHAIN_ID = 4663;
export const DEFAULT_KEY_FILE = path.join(os.homedir(), ".corvee", "pq-key.json");
export const KEY_WARNING =
  "SECRET. This seed controls your Corvee earnings account. Anyone who reads this file can withdraw your earnings. " +
  "Keep it off shared machines, never paste it anywhere, back it up offline. Each key signs ONCE: never copy this file to a " +
  "second machine that also withdraws, or a key may sign twice and leak.";

const sel = (sig) => toHex(keccak(new TextEncoder().encode(sig)).slice(0, 4));
export const PQ_SEL = {
  registerAgent: sel("registerAgent(bytes32)"),
  workFor: sel("workFor(uint256,bytes32)"),
  withdrawPQ: sel("withdrawPQ(bytes32,address,bytes32,bytes32,bytes32[67])"),
  agentOf: sel("agentOf(bytes32)"),
  pqWithdrawDigest: sel("pqWithdrawDigest(bytes32,uint256,address,bytes32)"),
};
export const PQ_ERRORS = Object.fromEntries([
  ["ZeroKey()", "ZeroKey: the key hash is zero"],
  ["KeyUsed(bytes32)", "KeyUsed: this key hash was already used on the board (one-time keys)"],
  ["UnknownAccount(bytes32)", "UnknownAccount: no earnings account with that id (or it was retired)"],
  ["BadPQSignature()", "BadPQSignature: the WOTS+ signature does not match the account's current key"],
  ["ZeroRecipient()", "ZeroRecipient"],
  ["TooManyKeys()", "TooManyKeys: the account has used all 1,024 keys"],
].map(([s, m]) => [sel(s), m]));

export const WITHDRAWN_TOPIC = toHex(keccak(new TextEncoder().encode("WithdrawnPQ(bytes32,address,uint256,uint256,bytes32)")));
export const CREDITED_TOPIC = toHex(keccak(new TextEncoder().encode("Credited(uint256,bytes32,uint256)")));

const hex32 = (h) => String(h).replace(/^0x/, "").padStart(64, "0");
const addr32 = (a) => a.toLowerCase().replace(/^0x/, "").padStart(64, "0");
const isAddr = (a) => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a);

// ------------------------------------------------------------------ key file
export function keyPath(p) {
  return path.resolve(typeof p === "string" ? p : process.env.CORVEE_PQ_KEY || DEFAULT_KEY_FILE);
}

export function readKey(file) {
  if (!fs.existsSync(file)) throw new CliError(`no key file at ${file}: run corvee keygen first`);
  const k = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!/^0x[0-9a-f]{64}$/i.test(k.seed || "") || !/^0x[0-9a-f]{64}$/i.test(k.account || "")) throw new CliError(`${file} is not a Corvee PQ key file`);
  return k;
}

export function writeKey(file, k) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ WARNING: KEY_WARNING, ...k }, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file); // atomic: a crash never leaves half a key file
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* Windows: ACLs, not modes */
  }
}

/** corvee keygen: a fresh seed on this machine; the account id is key 0's hash. Never touches a network. */
export function keygen({ file, force = false }) {
  if (fs.existsSync(file) && !force) throw new CliError(`${file} already exists. It may hold earnings: refusing to overwrite (pass --force only if you are sure)`);
  const seed = crypto.randomBytes(32);
  const t0 = Date.now();
  const k0 = keyOf(new Uint8Array(seed), 0);
  const k = { version: 1, scheme: "WOTS+ keccak256 w=16 (67 chains), Corvee key derivation", seed: toHex(seed), account: k0.key, nonce: 0, createdAt: new Date().toISOString() };
  writeKey(file, k);
  return { file, account: k0.key, pubSeed: k0.pubSeed, ms: Date.now() - t0 };
}

// ------------------------------------------------------------------ board reads
async function agentOf(rpc, board, account) {
  const ret = await rpc.call("eth_call", [{ to: board, data: PQ_SEL.agentOf + hex32(account) }, "latest"]);
  const h = ret.replace(/^0x/, "");
  if (h.length < 192) throw new CliError("unexpected agentOf() result: is this a PQ-capable board?");
  return { key: "0x" + h.slice(0, 64), nonce: Number(BigInt("0x" + h.slice(64, 128))), balance: BigInt("0x" + h.slice(128, 192)) };
}

async function forkContext(base, rpcUrl) {
  const dep = await api(base, "/api/deployment");
  const rpc = await assertLocalFork(rpcUrl || dep.rpc);
  return { dep, rpc, board: dep.board };
}

/** corvee account: the on-chain state of the key file's account (read-only). */
export async function accountInfo({ base, rpcUrl, file }) {
  const k = readKey(file);
  const { rpc, board } = await forkContext(base, rpcUrl);
  const a = await agentOf(rpc, board, k.account);
  return {
    account: k.account, registered: a.key !== ZERO32 || a.nonce > 0, retired: a.key === ZERO32 && a.nonce > 0,
    keyNonce: a.nonce, fileNonce: k.nonce, balanceEth: ethStr(a.balance), balanceWei: a.balance.toString(), currentKey: a.key, board,
  };
}

/** corvee register --fork: registerAgent(account) on the fork, sent from a fork-only worker address. */
export async function register({ base, rpcUrl, file, label = "cli" }) {
  const k = readKey(file);
  const { rpc, board } = await forkContext(base, rpcUrl);
  const a = await agentOf(rpc, board, k.account);
  if (a.key !== ZERO32 || a.nonce > 0) return { sent: false, why: "already registered on this board", account: k.account };
  const r = await sendOnFork({ rpc, from: workerAddress(label), to: board, data: PQ_SEL.registerAgent + hex32(k.account), errors: PQ_ERRORS });
  return { ...r, account: k.account };
}

/**
 * corvee withdraw --fork --to 0x..: sign a withdrawal of the whole balance with the current key, committing the next key
 * (or zero with retire), and submit withdrawPQ on the fork.
 * One-time-key safety: before sending, the exact signed message is saved in the key file as `pending`. A retry for the
 * same key nonce resends that same message (same signature, nothing new leaks); a DIFFERENT message for a key that has
 * already signed is refused.
 */
export async function withdraw({ base, rpcUrl, file, to, retire = false, label = "cli" }) {
  if (!isAddr(to)) throw new CliError("--to must be the 0x address that receives the earnings");
  const k = readKey(file);
  const seed = fromHex(k.seed);
  const { rpc, board } = await forkContext(base, rpcUrl);
  const a = await agentOf(rpc, board, k.account);
  if (a.key === ZERO32) throw new CliError(a.nonce > 0 ? "this account is retired" : "this account is not registered on this board: corvee register --fork");
  const nonce = a.nonce;
  if (nonce < k.nonce) throw new CliError(`the board says key #${nonce} but the key file is at #${k.nonce}: this file does not match the board (a re-forked demo board?). Refusing to sign.`);
  if (nonce >= PQ_MAX_NONCE && !retire) throw new CliError("the account is on its last key: withdraw with --retire");
  // the board's current key must be this file's key `nonce`, or signing is pointless (and could leak a key)
  const cur = keyOf(seed, nonce);
  if (cur.key.toLowerCase() !== a.key.toLowerCase()) throw new CliError("this key file does not control the account's current key. Refusing to sign.");

  let msg = { nonce, recipient: to.toLowerCase(), nextKey: retire ? ZERO32 : keyOf(seed, nonce + 1).key };
  const p = k.pending;
  if (p && p.nonce === nonce && (p.recipient !== msg.recipient || p.nextKey !== msg.nextKey)) {
    throw new CliError(`key #${nonce} already signed a withdrawal to ${p.recipient} (next key ${p.nextKey.slice(0, 10)}..). A one-time key must never sign a second, different message. Resend that one: corvee withdraw --fork --to ${p.recipient}${p.nextKey === ZERO32 ? " --retire" : ""}`);
  }
  const digest = withdrawDigest({ chainId: CHAIN_ID, board, account: k.account, ...msg });
  // the board computes the same message (eth_call): never sign something the contract would read differently
  const onChain = await rpc.call("eth_call", [{ to: board, data: PQ_SEL.pqWithdrawDigest + hex32(k.account) + hex32(nonce.toString(16)) + addr32(msg.recipient) + hex32(msg.nextKey) }, "latest"]);
  if (onChain.toLowerCase() !== digest.toLowerCase()) throw new CliError("the board's withdraw digest differs from the one computed here. Not signing.");

  const t0 = Date.now();
  const sig = sign(seed, nonce, digest);
  const signMs = Date.now() - t0;
  if (keyFromSig(digest, sig, cur.pubSeed, nonce).toLowerCase() !== a.key.toLowerCase()) throw new CliError("self-check failed: the signature does not verify here. Not sending.");
  writeKey(file, { ...k, pending: { ...msg, digest } }); // saved BEFORE the send

  const data = PQ_SEL.withdrawPQ + hex32(k.account) + addr32(msg.recipient) + hex32(msg.nextKey) + hex32(cur.pubSeed) + sig.map(hex32).join("");
  const r = await sendOnFork({ rpc, from: workerAddress(label), to: board, data, errors: PQ_ERRORS });
  if (r.sent && r.ok) {
    const { pending, ...rest } = readKey(file);
    void pending;
    writeKey(file, { ...rest, nonce: nonce + 1, retired: retire || undefined, lastWithdraw: { nonce, recipient: msg.recipient, tx: r.tx, at: new Date().toISOString() } });
  }
  const ev = (r.logs || []).find((l) => l.topics?.[0] === WITHDRAWN_TOPIC);
  return {
    ...r, logs: undefined, account: k.account, recipient: msg.recipient, amountEth: ethStr(ev ? BigInt("0x" + ev.data.slice(2, 66)) : a.balance), keyNonce: nonce, nextKey: msg.nextKey, retired: retire,
    signatureBytes: SIG_BYTES, calldataBytes: (data.length - 2) / 2, signMs, digest,
  };
}

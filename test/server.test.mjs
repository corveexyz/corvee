// Server unit tests (offline): read-only proxy filter, admin login/session/config, job input validation, limiter,
// the fees-waiting Multicall3 reader (stub RPC), the fork guard.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { encodeFunctionResult, parseAbi } from "viem";
import { filterRpcBody, READ_METHODS } from "../server/proxy.mjs";
import { createAdmin, validateConfig, DEFAULT_CONFIG } from "../server/admin.mjs";
import { validatePost, UserError, assertOffered } from "../server/jobs.mjs";
import { createLimiter } from "../server/limit.mjs";
import { readFees, MULTICALL3, SEL } from "../server/waiting.mjs";
import { reason, forkState } from "../server/fork.mjs";
import { CONFIG } from "../server/env.mjs";

test("proxy: read methods pass, every send/sign/cheat method is refused", () => {
  const { allowed, refused } = filterRpcBody([
    { id: 1, method: "eth_call" },
    { id: 2, method: "eth_sendRawTransaction" },
    { id: 3, method: "eth_sendTransaction" },
    { id: 4, method: "anvil_setBalance" },
    { id: 5, method: "eth_getLogs" },
    { id: 6, method: "personal_sign" },
    { id: 7, method: "evm_mine" },
  ]);
  assert.deepEqual(allowed.map((a) => a.id), [1, 5]);
  assert.deepEqual(refused.map((r) => r.id), [2, 3, 4, 6, 7]);
  for (const m of READ_METHODS) assert.doesNotMatch(m, /send|sign|anvil|hardhat|evm_/);
});

test("proxy: a single refused call returns a JSON-RPC error", () => {
  const r = filterRpcBody({ id: 9, method: "eth_sendRawTransaction" });
  assert.equal(r.batch, false);
  assert.equal(r.allowed.length, 0);
  assert.equal(r.refused[0].error.code, -32601);
});

function hashOf(pw) {
  const salt = crypto.randomBytes(16);
  return `scrypt$${salt.toString("hex")}$${crypto.scryptSync(pw, salt, 32, { N: 16384, r: 8, p: 1 }).toString("hex")}`;
}

test("admin: login once, session cookie gates config edits, rate limit on wrong passwords", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "corvee-admin-"));
  const admin = createAdmin({ dataDir: dir, env: { ADMIN_HASH: hashOf("correct horse battery"), SESSION_SECRET: crypto.randomBytes(32).toString("hex") } });
  assert.equal(admin.update("", { ca: "" }).status, 401);
  assert.equal(admin.login("1.1.1.1", "nope").status, 401);
  const ok = admin.login("1.1.1.1", "correct horse battery");
  assert.equal(ok.status, 200);
  const cookie = ok.setCookie.split(";")[0];
  assert.match(ok.setCookie, /^cv_admin=.*HttpOnly; Secure; SameSite=Strict/);
  assert.equal(admin.update(cookie, { launched: true }).status, 400, "launched needs a CA");
  const r = admin.update(cookie, { ca: "0x" + "ab".repeat(20), launched: true, buyUrl: "https://pons.family/x" });
  assert.equal(r.status, 200);
  assert.equal(admin.read().launched, true);
  assert.equal(admin.update(cookie.replace(/.$/, (c) => (c === "A" ? "B" : "A")), { launched: false }).status, 401, "tampered cookie");
  for (let i = 0; i < 8; i++) admin.login("2.2.2.2", "wrong");
  assert.equal(admin.login("2.2.2.2", "correct horse battery").status, 429);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("admin: not configured refuses login", () => {
  const admin = createAdmin({ dataDir: os.tmpdir(), env: {} });
  assert.equal(admin.login("1.1.1.1", "x").status, 503);
});

test("admin config validation", () => {
  assert.equal(validateConfig({ buyUrl: "javascript:alert(1)" }, DEFAULT_CONFIG).ok, false);
  assert.equal(validateConfig({ ca: "0x123" }, DEFAULT_CONFIG).ok, false);
  assert.equal(validateConfig({ x: "https://x.com/corvee" }, DEFAULT_CONFIG).ok, true);
  assert.equal(validateConfig({ launched: "yes" }, DEFAULT_CONFIG).value.launched, false, "only true switches it on");
});

test("job post validation", () => {
  const tok = "0x" + "12".repeat(20);
  assert.deepEqual(validatePost({ kind: "sweep", token: tok }), { kind: "sweep", bountyEth: 0.002, minutes: 60, token: "0x1212121212121212121212121212121212121212" });
  const d = validatePost({ kind: "dip", token: tok, dipPct: 15, budget: 0.1, bounty: 0.01, minutes: 30, burn: true });
  assert.equal(d.dipPct, 15);
  assert.equal(d.burn, true);
  assert.equal(validatePost({ kind: "slash", bondId: 3 }).bondId, 3);
  const bad = [
    { kind: "drain" },
    { kind: "sweep" },
    { kind: "sweep", token: "0x12" },
    { kind: "sweep", token: tok, bounty: 5 },
    { kind: "sweep", token: tok, bounty: 0 },
    { kind: "sweep", token: tok, minutes: 1 },
    { kind: "dip", token: tok, dipPct: 95 },
    { kind: "dip", token: tok, budget: 50 },
    { kind: "slash", bondId: -1 },
    { kind: "slash", bondId: "1; drop" },
  ];
  for (const b of bad) assert.throws(() => validatePost(b), UserError, JSON.stringify(b));
});

test("limiter: max per window per key", () => {
  const l = createLimiter({ max: 2, windowMs: 60_000 });
  assert.equal(l.take("a"), true);
  assert.equal(l.take("a"), true);
  assert.equal(l.take("a"), false);
  assert.equal(l.take("b"), true);
});

test("fees waiting: Multicall3 reader sums quoteFee + creatorTax, skips failures, sorts by fees", async () => {
  const abi = parseAbi(["struct Result { bool success; bytes returnData; }", "function aggregate3((address,bool,bytes)[] calls) payable returns (Result[] returnData)"]);
  const w = (n) => "0x" + BigInt(n).toString(16).padStart(64, "0");
  const coins = [
    { token: "0x" + "01".repeat(20), curve: "0x" + "a1".repeat(20), symbol: "ONE" },
    { token: "0x" + "02".repeat(20), curve: "0x" + "a2".repeat(20), symbol: "TWO" },
    { token: "0x" + "03".repeat(20), curve: "0x" + "a3".repeat(20), symbol: "ZERO" },
    { token: "0x" + "04".repeat(20), curve: "0x" + "a4".repeat(20), symbol: "BROKEN" },
  ];
  const seen = [];
  const rpc = {
    call: async (method, [tx, tag]) => {
      seen.push({ method, to: tx.to, tag, sel: tx.data.slice(0, 10) });
      return encodeFunctionResult({ abi, functionName: "aggregate3", result: [
        { success: true, returnData: w(100) }, { success: true, returnData: w(50) },
        { success: true, returnData: w(1000) }, { success: true, returnData: w(0) },
        { success: true, returnData: w(0) }, { success: true, returnData: w(0) },
        { success: false, returnData: "0x" }, { success: true, returnData: w(7) },
      ] });
    },
  };
  const { rows, errors } = await readFees(coins, "0x10", rpc);
  assert.equal(seen.length, 1, "one eth_call for the whole slice");
  assert.equal(seen[0].to, MULTICALL3);
  assert.equal(seen[0].tag, "0x10", "pinned block");
  assert.deepEqual(rows.map((r) => [r.symbol, r.fees]), [["TWO", "1000"], ["ONE", "150"]]);
  assert.equal(errors, 1);
  assert.equal(SEL.quoteFeeBalance, "0xed479c47");
  assert.equal(SEL.creatorTaxBalance, "0xdb2bd533");
});

test("bytes32 reason codes decode", () => {
  assert.equal(reason("0x" + Buffer.from("NOT_OPERATOR".padEnd(32, "\0")).toString("hex")), "NOT_OPERATOR");
});

test("config: fork RPC is local, ports are Corvee's", () => {
  assert.match(CONFIG.forkRpc, /^http:\/\/(127\.0\.0\.1|localhost):\d+$/);
  if (!process.env.PORT) assert.equal(CONFIG.sitePort, 5510);
  if (!process.env.ANVIL_PORT) assert.equal(CONFIG.anvilPort, 5511);
  if (!process.env.PROXY_PORT) assert.equal(CONFIG.proxyPort, 5512);
});

test("admin: logout revokes the session server-side", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "corvee-admin-"));
  const admin = createAdmin({ dataDir: dir, env: { ADMIN_HASH: hashOf("correct horse battery"), SESSION_SECRET: crypto.randomBytes(32).toString("hex") } });
  const cookie = admin.login("3.3.3.3", "correct horse battery").setCookie.split(";")[0];
  assert.equal(admin.valid(cookie), true);
  admin.logout(`theme=dark; ${cookie}`); // not the first cookie in the header
  assert.equal(admin.valid(cookie), false, "a copied cookie dies with the logout");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("visitor coins: only the pre-warmed demo set (a cold coin could hit pruned state and force a re-fork)", () => {
  const warm = "0x1111111111111111111111111111111111111111";
  const saved = [forkState.sweepCoins, forkState.dipCoins];
  forkState.sweepCoins = [{ token: warm }];
  forkState.dipCoins = [];
  try {
    assert.doesNotThrow(() => assertOffered(warm.toUpperCase().replace("0X", "0x")));
    assert.throws(() => assertOffered("0x2222222222222222222222222222222222222222"), UserError);
  } finally {
    [forkState.sweepCoins, forkState.dipCoins] = saved;
  }
});

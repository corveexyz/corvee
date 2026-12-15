// PQ earnings account in the CLI, offline: a stub fork that answers like CorveeBoard (agentOf, pqWithdrawDigest) and
// records what is sent. Checks: the key file (0600, no overwrite, seed never printed), the withdrawPQ calldata verifies
// against the account key, the next key is committed, and a one-time key is never asked to sign a second message.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { run } from "../lib/cli.mjs";
import { createHandler } from "../lib/mcp.mjs";
import { keyOf, keyFromSig, withdrawDigest, fromHex, ZERO32 } from "../lib/wots.mjs";
import { PQ_SEL, readKey, WITHDRAWN_TOPIC } from "../lib/pq.mjs";
import { SEL } from "../lib/board.mjs";

const BOARD = "0x" + "b0".repeat(20);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "corvee-pq-"));
const FILE = path.join(dir, "pq-key.json");
const capture = () => {
  const lines = [];
  return { lines, print: (l) => lines.push(String(l)) };
};
const word = (n) => BigInt(n).toString(16).padStart(64, "0");
const chain = { account: null, key: ZERO32, nonce: 0, balance: 0n }; // the one account the stub board holds
const sent = [];
let server;
let base;

before(async () => {
  server = http.createServer(async (req, res) => {
    const send = (code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
    let body = "";
    for await (const d of req) body += d;
    if (req.url === "/rpc") {
      const m = JSON.parse(body);
      const r = (result) => send(200, { jsonrpc: "2.0", id: m.id, result });
      if (m.method === "web3_clientVersion") return r("anvil/v1.5.0");
      if (m.method === "eth_chainId") return r("0x1237");
      if (m.method === "eth_call") {
        const d = m.params[0].data;
        const w = (i) => "0x" + d.slice(10 + 64 * i, 74 + 64 * i);
        if (d.startsWith(PQ_SEL.agentOf)) return r(w(0) === chain.account ? "0x" + chain.key.slice(2) + word(chain.nonce) + word(chain.balance) : "0x" + "0".repeat(192));
        if (d.startsWith(PQ_SEL.pqWithdrawDigest)) {
          return r(withdrawDigest({ chainId: 4663, board: BOARD, account: w(0), nonce: Number(BigInt(w(1))), recipient: "0x" + w(2).slice(26), nextKey: w(3) }));
        }
        if (d.startsWith(SEL.check)) return r("0x" + word(1) + "0".repeat(64));
        return r("0x");
      }
      if (m.method === "eth_getBalance") return r("0x0");
      if (m.method === "anvil_setBalance") return r(null);
      if (m.method === "eth_estimateGas") return r("0x50000");
      if (m.method === "eth_getBlockByNumber") return r({ baseFeePerGas: "0x10" });
      if (m.method === "eth_sendTransaction") {
        const tx = m.params[0];
        sent.push(tx);
        // play the board: registerAgent stores the key; withdrawPQ verifies and rotates
        if (tx.data.startsWith(PQ_SEL.registerAgent)) chain.account = chain.key = "0x" + tx.data.slice(10, 74);
        if (tx.data.startsWith(PQ_SEL.withdrawPQ)) {
          const w = (i) => "0x" + tx.data.slice(10 + 64 * i, 74 + 64 * i);
          const sig = Array.from({ length: 67 }, (_, i) => w(4 + i));
          const digest = withdrawDigest({ chainId: 4663, board: BOARD, account: w(0), nonce: chain.nonce, recipient: "0x" + w(1).slice(26), nextKey: w(2) });
          tx.verified = keyFromSig(digest, sig, w(3), chain.nonce) === chain.key;
          if (tx.verified) {
            tx.amount = chain.balance;
            chain.key = w(2);
            chain.nonce++;
            chain.balance = 0n;
          }
        }
        return r("0x" + "ab".repeat(32));
      }
      if (m.method === "eth_getTransactionReceipt") {
        const tx = sent.at(-1);
        const ok = !tx.data.startsWith(PQ_SEL.withdrawPQ) || tx.verified;
        const logs = tx.amount !== undefined ? [{ topics: [WITHDRAWN_TOPIC], data: "0x" + word(tx.amount) + word(0) + "0".repeat(64) }] : [];
        return r({ status: ok ? "0x1" : "0x0", blockNumber: "0x10", gasUsed: "0x40000", effectiveGasPrice: "0x3b9aca00", logs });
      }
      return send(200, { jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "nope" } });
    }
    if (req.url === "/api/deployment") return send(200, { network: "local fork", board: BOARD, rpc: `${base}/rpc` });
    send(404, { ok: false, error: "no such API route" });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("keygen: writes a local key file, prints the account and a warning, never the seed, refuses to overwrite", async () => {
  const c = capture();
  await run(["keygen", "--key", FILE], c);
  const k = readKey(FILE);
  const out = c.lines.join("\n");
  assert.match(out, /account 0x[0-9a-f]{64}/);
  assert.match(out, /WARNING: SECRET/);
  assert.ok(!out.includes(k.seed.slice(2)), "seed never printed");
  assert.equal(k.account, keyOf(fromHex(k.seed), 0).key, "account = key 0 hash of the seed");
  assert.match(fs.readFileSync(FILE, "utf8"), /"WARNING": "SECRET/);
  if (process.platform !== "win32") assert.equal(fs.statSync(FILE).mode & 0o777, 0o600);
  await assert.rejects(run(["keygen", "--key", FILE], capture()), /already exists/);
});

test("register --fork and work --fork --pq send registerAgent(account) and workFor(id, account)", async () => {
  const k = readKey(FILE);
  await assert.rejects(run(["register", "--key", FILE, "--api", base], capture()), /--fork/);
  const c = capture();
  await run(["register", "--fork", "--key", FILE, "--api", base], c);
  assert.equal(sent.at(-1).data, PQ_SEL.registerAgent + k.account.slice(2));
  assert.match(c.lines[0], /registered on the local fork board/);
  await run(["work", "4", "--fork", "--pq", "--key", FILE, "--api", base], capture());
  assert.equal(sent.at(-1).data, SEL.workFor + word(4) + k.account.slice(2));
});

test("withdraw --fork: the WOTS+ signature verifies against the account key and commits key #1", async () => {
  chain.balance = 9_800_000_000_000_000n;
  const k = readKey(FILE);
  const to = "0x" + "c0".repeat(20);
  await assert.rejects(run(["withdraw", "--key", FILE, "--api", base, "--to", to], capture()), /--fork/);
  const c = capture();
  await run(["withdraw", "--fork", "--key", FILE, "--api", base, "--to", to], c);
  const tx = sent.at(-1);
  assert.ok(tx.data.startsWith(PQ_SEL.withdrawPQ));
  assert.equal((tx.data.length - 2) / 2, 4 + 71 * 32, "2,276 bytes of calldata");
  assert.equal(tx.verified, true, "the stub board verified the signature");
  assert.equal(chain.key, keyOf(fromHex(k.seed), 1).key, "next key committed");
  assert.match(c.lines[0], /withdrew 0\.0098 ETH to 0xc0c0/);
  assert.match(c.lines[1], /signature 2144 bytes/);
  const after = readKey(FILE);
  assert.equal(after.nonce, 1);
  assert.equal(after.pending, undefined);
});

test("withdraw: a key that already signed one message refuses to sign a different one", async () => {
  const k = readKey(FILE);
  const to = "0x" + "c1".repeat(20);
  // simulate a crash after signing key #1 for `to` (pending saved, tx never landed)
  fs.writeFileSync(FILE, JSON.stringify({ ...k, pending: { nonce: 1, recipient: to, nextKey: keyOf(fromHex(k.seed), 2).key } }));
  await assert.rejects(run(["withdraw", "--fork", "--key", FILE, "--api", base, "--to", "0x" + "dd".repeat(20)], capture()), /must never sign a second, different message/);
  const n = sent.length;
  // resending the same message is allowed (same signature, nothing new leaks)
  await run(["withdraw", "--fork", "--key", FILE, "--api", base, "--to", to], capture());
  assert.equal(sent.length, n + 1);
  assert.equal(sent.at(-1).verified, true);
  assert.equal(readKey(FILE).nonce, 2);
});

test("withdraw refuses a key file that does not control the account", async () => {
  const other = path.join(dir, "other.json");
  await run(["keygen", "--key", other], capture());
  const k = readKey(other);
  fs.writeFileSync(other, JSON.stringify({ ...k, account: readKey(FILE).account }));
  await assert.rejects(run(["withdraw", "--fork", "--key", other, "--api", base, "--to", "0x" + "c0".repeat(20)], capture()), /does not control/);
});

test("mcp: pq tools never return the seed; pq_account reads the board", async () => {
  const fresh = path.join(dir, "mcp.json");
  const h = createHandler({ base, keyFile: fresh });
  const g = await h({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "pq_keygen", arguments: {} } });
  const out = JSON.parse(g.result.content[0].text);
  assert.match(out.account, /^0x[0-9a-f]{64}$/);
  assert.ok(!g.result.content[0].text.includes(readKey(fresh).seed.slice(2)));
  const a = await h({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "pq_account", arguments: {} } });
  assert.equal(JSON.parse(a.result.content[0].text).registered, false);
  const w = await h({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "pq_withdraw", arguments: { to: "nope" } } });
  assert.equal(w.result.isError, true);
});

// Read-only JSON-RPC proxy to Robinhood Chain mainnet on 127.0.0.1:5502. anvil forks through it, so the fork can
// read live state but nothing can be sent upstream: only an allowlist of read methods passes, everything else
// gets a JSON-RPC error. Batches are checked item by item.
import http from "node:http";
import { CONFIG } from "./env.mjs";

export const READ_METHODS = new Set([
  "eth_chainId", "net_version", "web3_clientVersion", "eth_blockNumber", "eth_getBlockByNumber", "eth_getBlockByHash",
  "eth_getBalance", "eth_getCode", "eth_getStorageAt", "eth_getTransactionCount", "eth_call", "eth_estimateGas",
  "eth_getLogs", "eth_getTransactionByHash", "eth_getTransactionReceipt", "eth_gasPrice", "eth_maxPriorityFeePerGas",
  "eth_feeHistory", "eth_getProof", "eth_getBlockReceipts",
]);

const MAX_BODY = 1_000_000;

/** Splits a JSON-RPC body into what may pass and the errors for what may not. */
export function filterRpcBody(body) {
  const batch = Array.isArray(body);
  const items = batch ? body : [body];
  const allowed = [];
  const refused = [];
  for (const it of items) {
    if (it && typeof it === "object" && typeof it.method === "string" && READ_METHODS.has(it.method)) allowed.push(it);
    else refused.push({ jsonrpc: "2.0", id: it?.id ?? null, error: { code: -32601, message: `method ${it?.method} refused: read-only proxy` } });
  }
  return { batch, allowed, refused };
}

export function startProxy({ port = CONFIG.proxyPort, upstream = CONFIG.liveRpc } = {}) {
  const stats = { requests: 0, refused: 0, errors: 0, lastError: null, lastOkAt: null };
  const server = http.createServer(async (req, res) => {
    const send = (code, obj) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(obj));
    };
    if (req.method !== "POST") return send(405, { error: "POST JSON-RPC only" });
    // only anvil (no Origin header) talks to this proxy; a web page must not be able to use it
    if (req.headers.origin) return send(403, { error: "browser requests are refused" });
    let size = 0;
    const parts = [];
    try {
      for await (const d of req) {
        size += d.length;
        if (size > MAX_BODY) return send(413, { error: "body too large" });
        parts.push(d);
      }
    } catch {
      return; // client went away mid-body
    }
    let body;
    try {
      body = JSON.parse(Buffer.concat(parts).toString());
    } catch {
      return send(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
    }
    stats.requests++;
    const { batch, allowed, refused } = filterRpcBody(body);
    stats.refused += refused.length;
    let results = [];
    if (allowed.length) {
      try {
        const r = await fetch(upstream, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(batch ? allowed : allowed[0]),
          signal: AbortSignal.timeout(60_000),
        });
        const j = await r.json();
        results = Array.isArray(j) ? j : [j];
        stats.lastOkAt = new Date().toISOString();
        stats.lastError = null;
      } catch (e) {
        stats.errors++;
        stats.lastError = String(e.message || e);
        results = allowed.map((it) => ({ jsonrpc: "2.0", id: it.id ?? null, error: { code: -32603, message: "upstream error" } }));
      }
    }
    const all = [...results, ...refused];
    send(200, batch ? all : all[0]);
  });
  return new Promise((ok, bad) => {
    server.once("error", bad);
    server.listen(port, "127.0.0.1", () => ok({ server, stats }));
  });
}

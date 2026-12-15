// Minimal JSON-RPC client (Node >= 20 fetch, no dependencies). readOnly allows only an explicit list of read methods,
// so nothing that sends, signs or changes node state can pass.
export const READ_METHODS = new Set([
  "eth_chainId", "net_version", "web3_clientVersion", "eth_blockNumber", "eth_getBlockByNumber", "eth_getBlockByHash",
  "eth_getBalance", "eth_getCode", "eth_getStorageAt", "eth_getTransactionCount", "eth_call", "eth_estimateGas",
  "eth_getLogs", "eth_getTransactionByHash", "eth_getTransactionReceipt", "eth_gasPrice", "eth_maxPriorityFeePerGas",
  "eth_feeHistory", "eth_getProof", "eth_getBlockReceipts",
]);
const sleep = (ms) => new Promise((t) => setTimeout(t, ms));

export class RpcError extends Error {
  constructor(message, code, data) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

export function createRpc(url, { readOnly = false, timeoutMs = 25_000, retries = 3 } = {}) {
  let id = 0;
  async function call(method, params = []) {
    if (readOnly && !READ_METHODS.has(method)) throw new RpcError(`${method} refused: this RPC is read-only`, -32601);
    // a send that timed out may still have been accepted: never send it twice
    const tries = /^eth_send/.test(method) ? 0 : retries;
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if ((res.status === 429 || res.status >= 500) && attempt < tries) {
          await sleep(400 * (attempt + 1));
          continue;
        }
        if (!res.ok) throw new RpcError(`HTTP ${res.status} from the RPC`, res.status);
        const j = await res.json();
        if (j.error) throw new RpcError(j.error.message || "rpc error", j.error.code, j.error.data);
        return j.result;
      } catch (e) {
        if (e instanceof RpcError || attempt >= tries) throw e;
        await sleep(400 * (attempt + 1));
      }
    }
  }
  /** JSON-RPC batch: [[method, params], ...] -> results in order (an item error becomes an RpcError in its slot). */
  async function batch(calls) {
    if (!calls.length) return [];
    for (const [method] of calls) if (readOnly && !READ_METHODS.has(method)) throw new RpcError(`${method} refused: this RPC is read-only`, -32601);
    for (let attempt = 0; ; attempt++) {
      try {
        const first = ++id;
        id += calls.length;
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(calls.map(([method, params = []], i) => ({ jsonrpc: "2.0", id: first + i, method, params }))),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if ((res.status === 429 || res.status >= 500) && attempt < retries) {
          await sleep(400 * (attempt + 1));
          continue;
        }
        const j = await res.json();
        if (!Array.isArray(j)) throw new RpcError(j?.error?.message || "batch not supported", j?.error?.code);
        const byId = new Map(j.map((r) => [r.id, r]));
        return calls.map((_, i) => {
          const r = byId.get(first + i);
          return !r ? new RpcError("missing batch result") : r.error ? new RpcError(r.error.message, r.error.code, r.error.data) : r.result;
        });
      } catch (e) {
        if (e instanceof RpcError || attempt >= retries) throw e;
        await sleep(400 * (attempt + 1));
      }
    }
  }

  return { url, call, batch };
}

export const toHex = (n) => "0x" + BigInt(n).toString(16);
export const padAddr = (a) => "0x" + a.toLowerCase().replace(/^0x/, "").padStart(64, "0");
export const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

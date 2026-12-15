// Config: ports, RPC URLs, paths. Reads .env (KEY=VALUE lines) without overriding real environment variables.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const envFile = path.join(ROOT, ".env");
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

const int = (v, d) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : d);

export const CONFIG = {
  host: process.env.HOST || "127.0.0.1",
  sitePort: int(process.env.PORT, 5510),
  anvilPort: int(process.env.ANVIL_PORT, 5511),
  proxyPort: int(process.env.PROXY_PORT, 5512),
  liveRpc: process.env.LIVE_RPC || "https://rpc.mainnet.chain.robinhood.com",
  ponsApi: process.env.PONS_API || "https://ponsfamily.com/api",
  chainId: 4663,
  get forkRpc() {
    return process.env.FORK_RPC || `http://127.0.0.1:${this.anvilPort}`;
  },
  get proxyUrl() {
    return `http://127.0.0.1:${this.proxyPort}`;
  },
  dataDir: path.join(ROOT, "data"),
  webDir: path.join(ROOT, "web"),
  webLaunchedDir: path.join(ROOT, "web-launched"),
  artifacts: path.join(ROOT, "contracts", "out"),
  noFork: process.env.CORVEE_NO_FORK === "1",
};

// The fork RPC must always be local: everything that sends a transaction goes through it.
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(CONFIG.forkRpc)) throw new Error("FORK_RPC must be a local anvil URL");
fs.mkdirSync(CONFIG.dataDir, { recursive: true });

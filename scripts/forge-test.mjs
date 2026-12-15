// npm run test:forge: runs `forge test` in contracts/ against a fork of Robinhood Chain and saves the output for /verify.
// Before the run it picks one recent real curve coin that has fees waiting on mainnet right now (Pons API + read-only
// eth_call on the live RPC) and passes it as CORVEE_REAL_COIN, so test_realCoinWithFeesWaiting_sweepJob sweeps a live
// coin. Forge forks locally: nothing is sent to the chain.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CONFIG, ROOT } from "../server/env.mjs";
import { live } from "../server/chain.mjs";

const SEL = { quoteFeeBalance: "0xed479c47", creatorTaxBalance: "0xdb2bd533" };
const forge = process.env.FORGE || (fs.existsSync(path.join(os.homedir(), ".foundry", "bin", "forge.exe")) ? path.join(os.homedir(), ".foundry", "bin", "forge.exe") : "forge");

async function pickRealCoin() {
  const r = await fetch(`${CONFIG.ponsApi}/launches?sort=newest`, { signal: AbortSignal.timeout(30_000) });
  const items = ((await r.json()).items || []).filter((i) => i.stage === "curve" && i.curve && i.quote?.isNative);
  for (const it of items) {
    const [q, c] = await Promise.all(Object.values(SEL).map((data) => live.call("eth_call", [{ to: it.curve, data }, "latest"]).then(BigInt).catch(() => 0n)));
    if (q + c > 0n) return { ...it, fees: q + c };
  }
  return null;
}

const coin = await pickRealCoin().catch(() => null);
const env = { ...process.env, CORVEE_FORK_RPC: process.env.CORVEE_FORK_RPC || CONFIG.liveRpc };
if (coin) env.CORVEE_REAL_COIN = coin.address;
const header = [
  `# forge test, ${new Date().toISOString()}`,
  `# fork: ${env.CORVEE_FORK_RPC} (latest block, local fork in forge)`,
  coin ? `# live coin for test_realCoinWithFeesWaiting_sweepJob: ${coin.symbol} ${coin.address} (curve ${coin.curve}, ${coin.fees} wei of fees waiting)` : "# no live coin with fees found: test_realCoinWithFeesWaiting_sweepJob skipped",
  "",
].join("\n");
const r = spawnSync(forge, ["test", "-vv", "--gas-report"], { cwd: path.join(ROOT, "contracts"), env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const out = ((r.stdout || "") + (r.stderr || "")).replace(/\x1b\[[0-9;]*m/g, "");
fs.mkdirSync(path.join(ROOT, "docs"), { recursive: true });
fs.writeFileSync(path.join(ROOT, "docs", "forge-test.txt"), header + out);
const gas = out.split(/\r?\n/).filter((l) => /^[|╭╰├]/.test(l.trim()));
fs.writeFileSync(path.join(ROOT, "docs", "gas.txt"), gas.join("\n") + "\n");
process.stdout.write(header + out);
process.exit(r.status ?? 1);

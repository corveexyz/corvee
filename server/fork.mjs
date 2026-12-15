// The local anvil fork of Robinhood Chain (127.0.0.1:5511, forked through the read-only proxy on :5512).
// Boot: spawn anvil with 1 s interval mining (so racing work() calls land in the same block and the higher tip wins),
// deploy the Corvee contracts from contracts/out, make the ONE fork-only change to Pons (the meme hook owner, impersonated,
// points feeSweepOperator at the SweepFees adapter), deploy a copy of ARRHON for the BondSlash job.
// Every write in this file goes to the fork, and sendTx() refuses to run unless the node answers as anvil on chain 4663.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  encodeFunctionData, decodeFunctionResult, decodeErrorResult, decodeEventLog, encodeDeployData, parseAbi, keccak256, toHex as vToHex, hexToString,
} from "viem";
import { CONFIG, ROOT } from "./env.mjs";
import { fork } from "./chain.mjs";

export const DEAD = "0x000000000000000000000000000000000000dead";
export const PONS = {
  curveFactory: "0x7eD598BcEf8bd9Edd8C97A195C6d13f40801EC7e",
  poolFactory: "0x134216dE473810945cD63d6c874e7a5c42E64ced",
  universalRouter: "0x8876789976dEcBfCbBbe364623C63652db8C0904",
};
export const DEPLOY_FILE = path.join(CONFIG.dataDir, "fork.json");

export const ERC20 = parseAbi([
  "function balanceOf(address) view returns (uint256)", "function symbol() view returns (string)", "function name() view returns (string)",
  "function decimals() view returns (uint8)", "function approve(address,uint256) returns (bool)", "function transfer(address,uint256) returns (bool)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);
export const CURVE = parseAbi([
  "function sell(uint256 tokensIn, uint256 minQuoteOut, address recipient) returns (uint256)",
  "function buy(uint256 quoteIn, uint256 minTokensOut, address recipient) payable returns (uint256)",
  "function graduated() view returns (bool)",
  "function quoteFeeBalance() view returns (uint256)",
  "function creatorTaxBalance() view returns (uint256)",
  "function getReserves() view returns (uint256 quoteReserve, uint256 tokenReserve)",
]);
export const HOOK = parseAbi([
  "function owner() view returns (address)", "function feeSweepOperator() view returns (address)", "function setFeeSweepOperator(address)",
]);
export const FACTORY = parseAbi(["function memeHook() view returns (address)"]);

const art = (file, name) => JSON.parse(fs.readFileSync(path.join(CONFIG.artifacts, `${file}.sol`, `${name}.json`), "utf8"));
let ABI = null;
export function abis() {
  if (ABI) return ABI;
  if (!fs.existsSync(path.join(CONFIG.artifacts, "CorveeBoard.sol", "CorveeBoard.json"))) buildContracts();
  ABI = {
    board: art("CorveeBoard", "CorveeBoard"),
    reserve: art("Reserve", "Reserve"),
    burner: art("PonsBurner", "PonsBurner"),
    sweep: art("SweepFeesJob", "SweepFeesJob"),
    dip: art("DipBuybackJob", "DipBuybackJob"),
    slash: art("BondSlashJob", "BondSlashJob"),
    arrhonBond: art("ArrhonBond", "ArrhonBond"),
    arrhonReserve: art("ArrhonReserve", "ArrhonReserve"),
  };
  ABI.errors = Object.values(ABI).flatMap((a) => a.abi.filter((x) => x.type === "error"));
  return ABI;
}

function buildContracts() {
  const forge = process.env.FORGE || path.join(os.homedir(), ".foundry", "bin", process.platform === "win32" ? "forge.exe" : "forge");
  const r = spawnSync(fs.existsSync(forge) ? forge : "forge", ["build"], { cwd: path.join(ROOT, "contracts"), stdio: "inherit" });
  if (r.status !== 0) throw new Error("forge build failed: install Foundry (https://getfoundry.sh) and run `forge build` in contracts/");
}

// Fork-only actors: deterministic addresses with no mainnet history.
export const actor = (label) => "0x" + keccak256(vToHex("corvee.fork." + label)).slice(-40);
export const DEPLOYER = actor("deployer");
export const VISITOR = actor("visitor");
export const SEEDER = actor("seed-poster");
export const WHALE = actor("whale");

// ------------------------------------------------------------------ anvil
let anvilProc = null;
export const forkState = { status: "stopped", error: null, startedAt: null, forkBlock: null, deployment: null, seeded: [] };

export async function startAnvil() {
  const bin = process.env.ANVIL || path.join(os.homedir(), ".foundry", "bin", process.platform === "win32" ? "anvil.exe" : "anvil");
  forkState.status = "starting";
  anvilProc = spawn(fs.existsSync(bin) ? bin : "anvil", [
    "--fork-url", CONFIG.proxyUrl, "--port", String(CONFIG.anvilPort), "--host", "127.0.0.1", "--chain-id", String(CONFIG.chainId),
    "--auto-impersonate", "--silent", "--block-time", "1", "--order", "fees",
    "--allow-origin", `http://127.0.0.1:${CONFIG.sitePort}`, "--timeout", "60000", "--no-rate-limit",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  let spawnError = null;
  anvilProc.on("error", (e) => { spawnError = e; forkState.status = "error"; forkState.error = `anvil could not start: ${e.message}. Install Foundry: https://getfoundry.sh`; });
  let stderr = "";
  anvilProc.stderr.on("data", (d) => { stderr = (stderr + d).slice(-400); forkState.error = stderr; });
  anvilProc.on("exit", (code) => { if (forkState.status !== "stopped") { forkState.status = "down"; forkState.error = `anvil exited (${code})${stderr ? ": " + stderr.trim() : ""}`; } });
  for (let i = 0; i < 240; i++) {
    if (spawnError) throw new Error(forkState.error);
    if (anvilProc.exitCode !== null) throw new Error(`anvil exited (${anvilProc.exitCode}): ${forkState.error || "no output"}`);
    try {
      await fork.call("eth_chainId");
      forkState.forkBlock = Number(await fork.call("eth_blockNumber"));
      forkState.startedAt = new Date().toISOString();
      forkState.forkedAt = forkState.startedAt;
      forkState.error = null;
      return;
    } catch {
      await new Promise((t) => setTimeout(t, 500));
    }
  }
  throw new Error("anvil did not start on :" + CONFIG.anvilPort);
}

export function stopAnvil() {
  forkState.status = "stopped";
  anvilProc?.kill();
}

/** Throws unless the fork RPC is a local anvil on chain 4663: the guard in front of every send. */
let verifiedAnvil = false;
export async function assertFork() {
  if (verifiedAnvil) return;
  const [client, chain] = await Promise.all([fork.call("web3_clientVersion"), fork.call("eth_chainId")]);
  if (!/anvil/i.test(String(client)) || Number(chain) !== CONFIG.chainId) throw new Error("refusing to send: the fork RPC is not a local anvil on chain 4663");
  verifiedAnvil = true;
}

// ------------------------------------------------------------------ calls and sends
export const readCall = async (to, abi, functionName, args = [], from, value) => {
  const data = encodeFunctionData({ abi, functionName, args });
  const ret = await fork.call("eth_call", [{ to, data, ...(from ? { from } : {}), ...(value ? { value: "0x" + BigInt(value).toString(16) } : {}) }, "latest"]);
  return decodeFunctionResult({ abi, functionName, data: ret });
};

export const reason = (b32) => {
  try {
    return hexToString(b32, { size: 32 }).replace(/\0+$/, "");
  } catch {
    return String(b32);
  }
};

export function explainError(e) {
  const data = e?.data?.data || e?.data;
  if (typeof data === "string" && data.startsWith("0x") && data.length >= 10) {
    try {
      const d = decodeErrorResult({ abi: abis().errors, data });
      const args = (d.args || []).map((a) => (typeof a === "string" && /^0x[0-9a-f]{64}$/i.test(a) ? reason(a) : String(a)));
      return { name: d.errorName, args };
    } catch {
      /* not one of ours */
    }
  }
  const msg = String(e?.message || e);
  const m = /execution reverted: ([\w ]+)/.exec(msg);
  return { name: m ? m[1] : "Reverted", args: m ? [] : [msg.slice(0, 200)] };
}

// one server-side write at a time, so traces and nonces stay clean (the racing agents send on their own)
let queue = Promise.resolve();
export function serial(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

export async function setBalance(addr, wei) {
  await assertFork();
  await fork.call("anvil_setBalance", [addr, "0x" + BigInt(wei).toString(16)]);
}

export async function waitReceipt(hash, { allowRevert = false } = {}) {
  for (let i = 0; i < 600; i++) {
    const r = await fork.call("eth_getTransactionReceipt", [hash]);
    if (r) {
      if (r.status !== "0x1" && !allowRevert) throw Object.assign(new Error("transaction reverted on the fork: " + hash), { receipt: r });
      return r;
    }
    await new Promise((t) => setTimeout(t, 100));
  }
  throw new Error("no receipt for " + hash);
}

export async function sendTx({ from, to, data, value = 0n }) {
  await assertFork();
  const tx = { from, data, value: "0x" + BigInt(value).toString(16), ...(to ? { to } : {}) };
  // simulate first so a revert comes back decoded and nothing is mined
  if (to) await fork.call("eth_call", [tx, "latest"]);
  const gas = await fork.call("eth_estimateGas", [tx]);
  const hash = await fork.call("eth_sendTransaction", [{ ...tx, gas: "0x" + ((BigInt(gas) * 13n) / 10n).toString(16) }]);
  return waitReceipt(hash);
}

export function decodeLogs(receipt) {
  const A = abis();
  const out = [];
  const sets = [A.board.abi, A.sweep.abi, A.dip.abi, A.slash.abi, A.arrhonBond.abi, A.reserve.abi, ERC20];
  for (const log of receipt.logs) {
    for (const abi of sets) {
      try {
        const ev = decodeEventLog({ abi, data: log.data, topics: log.topics });
        out.push({ address: log.address, event: ev.eventName, args: Object.fromEntries(Object.entries(ev.args).map(([k, v]) => [k, typeof v === "bigint" ? v.toString() : v])) });
        break;
      } catch {
        /* try the next abi */
      }
    }
  }
  return out;
}

// ------------------------------------------------------------------ deploy
export async function deploy() {
  const A = abis();
  await setBalance(DEPLOYER, 10n ** 20n);
  await setBalance(VISITOR, 10n ** 20n);
  await setBalance(SEEDER, 10n ** 20n);
  await setBalance(WHALE, 10n ** 21n);
  const create = async (artifact, args) => {
    const data = encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode.object, args });
    const r = await sendTx({ from: DEPLOYER, data });
    return r.contractAddress;
  };
  const burner = await create(A.burner, [PONS.curveFactory, PONS.poolFactory, PONS.universalRouter]);
  const reserve = await create(A.reserve, [burner]);
  const board = await create(A.board, [reserve]);
  const sweep = await create(A.sweep, [board, PONS.curveFactory]);
  const dip = await create(A.dip, [board, PONS.curveFactory]);
  const arrhonReserve = await create(A.arrhonReserve, [burner]);
  const arrhonBond = await create(A.arrhonBond, [burner, arrhonReserve]);
  const slash = await create(A.slash, [board, arrhonBond]);

  // the one fork-only change to Pons: its meme hook owner hands the fee-sweep role to the SweepFees adapter
  const hook = await readCall(PONS.curveFactory, FACTORY, "memeHook");
  const hookOwner = await readCall(hook, HOOK, "owner");
  const mainnetOperator = await readCall(hook, HOOK, "feeSweepOperator");
  await setBalance(hookOwner, 10n ** 18n);
  const op = await sendTx({ from: hookOwner, to: hook, data: encodeFunctionData({ abi: HOOK, functionName: "setFeeSweepOperator", args: [sweep] }) });

  const d = {
    chainId: CONFIG.chainId, board, reserve, burner, adapters: { sweep, dip, slash }, arrhon: { bond: arrhonBond, reserve: arrhonReserve },
    deployer: DEPLOYER, visitor: VISITOR, forkBlock: forkState.forkBlock, deployedAt: new Date().toISOString(),
    forkOnlyChanges: [{
      what: "Pons meme hook setFeeSweepOperator(SweepFeesJob), sent as the hook owner (impersonated, fork only)",
      hook, hookOwner, mainnetOperator, newOperator: sweep, tx: op.transactionHash,
    }],
  };
  fs.writeFileSync(DEPLOY_FILE, JSON.stringify(d, null, 2));
  forkState.deployment = d;
  return d;
}

export const D = () => {
  if (!forkState.deployment) throw Object.assign(new Error("the fork is not ready yet"), { status: 503 });
  return forkState.deployment;
};

// ------------------------------------------------------------------ coin reads (fork mirrors mainnet)
const symbolCache = new Map();
export async function symbolOf(token) {
  const k = token.toLowerCase();
  if (!symbolCache.has(k)) symbolCache.set(k, await readCall(token, ERC20, "symbol").then((s) => String(s).slice(0, 24)).catch(() => "?"));
  return symbolCache.get(k);
}

export async function curveFees(curve) {
  const [q, t] = await Promise.all([readCall(curve, CURVE, "quoteFeeBalance"), readCall(curve, CURVE, "creatorTaxBalance")]);
  return q + t;
}

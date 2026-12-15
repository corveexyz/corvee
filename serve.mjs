// npm start: read-only mainnet proxy (:5512) -> anvil fork (:5511) -> deploy Corvee on the fork -> seed real jobs ->
// two demo agents race -> site + API (:5510). The site is static (web/ before launch, web-launched/ after the admin flips
// Launched); everything dynamic is /api/*, so a redesign only touches web-src/.
import http from "node:http";
import fs from "node:fs";
import zlib from "node:zlib";
import crypto from "node:crypto";
import path from "node:path";
import { CONFIG, ROOT } from "./server/env.mjs";
import { startProxy } from "./server/proxy.mjs";
import { startAnvil, stopAnvil, deploy, forkState } from "./server/fork.mjs";
import { listJobs, getJob, postJob, cancelJob, simTrade, simDump, simMoveBag, choices, seedSweeps, seedBonds, pickCoins, resetForkCaches, UserError } from "./server/jobs.mjs";
import { pqRegister, pqEarn, pqAccount, pqWithdraw } from "./server/pq.mjs";
import { startAgents, stopAgents, resetAgents, raceFeed, leaderboard, AGENTS } from "./server/agents.mjs";
import { computeWaiting, readWaiting, writeWaiting } from "./server/waiting.mjs";
import { createAdmin } from "./server/admin.mjs";
import { live, fork } from "./server/chain.mjs";
import { createLimiter } from "./server/limit.mjs";

const log = (m) => console.log(`[corvee] ${new Date().toISOString()} ${m}`);
const admin = createAdmin({ dataDir: CONFIG.dataDir });
const writeLimit = createLimiter({ max: 60, windowMs: 10 * 60_000 });
// market moves change the shared fork for every visitor: a global cap on top of the per-IP one
const simLimit = createLimiter({ max: 20, windowMs: 60_000 });
const WAITING_TTL_MS = 30 * 60_000;
const sources = {
  ponsApi: { lastOkAt: null, error: null },
  liveRpc: { lastOkAt: null, error: null, block: null },
  waiting: { running: false, error: null },
  proxy: null,
};

// ------------------------------------------------------------------ background data
async function refreshWaiting() {
  if (sources.waiting.running) return;
  sources.waiting.running = true;
  try {
    const w = await computeWaiting();
    writeWaiting(w);
    sources.waiting.error = null;
    sources.ponsApi = { lastOkAt: new Date().toISOString(), error: null };
    log(`fees waiting: ${w.coinsWithFees} of ${w.coinsScanned} curve coins, ${w.totalFeesEth} ETH at block ${w.block}`);
  } catch (e) {
    sources.waiting.error = String(e.message || e);
    sources.ponsApi.error = sources.waiting.error;
    log("fees-waiting scan failed: " + sources.waiting.error);
  } finally {
    sources.waiting.running = false;
  }
}

let blockCache = { at: 0, value: null };
async function liveBlock() {
  if (Date.now() - blockCache.at < 2500 && blockCache.value) return blockCache.value;
  try {
    const b = await live.call("eth_getBlockByNumber", ["latest", false]);
    blockCache = { at: Date.now(), value: { number: Number(b.number), timestamp: Number(b.timestamp), hash: b.hash } };
    sources.liveRpc = { lastOkAt: new Date().toISOString(), error: null, block: blockCache.value.number };
  } catch (e) {
    sources.liveRpc.error = String(e.message || e);
    if (!blockCache.value) throw e;
  }
  return blockCache.value;
}

/** Deploy on the (fresh) fork, pick and pre-warm the demo coins, seed jobs, start the agents. */
async function setupFork() {
  const d = await deploy();
  log(`deployed on the fork: board ${d.board}, sweep ${d.adapters.sweep}, dip ${d.adapters.dip}, slash ${d.adapters.slash}`);
  forkState.status = "ready";
  // seed before the agents start, so the first races show in the feed
  const bonds = await seedBonds(2).catch((e) => (log("bond seeding failed: " + e.message), []));
  let waiting = readWaiting();
  for (let i = 0; !waiting && i < 60; i++) {
    await new Promise((t) => setTimeout(t, 5000));
    waiting = readWaiting();
  }
  const coins = await pickCoins(waiting).catch((e) => (log("coin pick failed: " + e.message), []));
  const sweeps = await seedSweeps(3).catch((e) => (log("sweep seeding failed: " + e.message), []));
  forkState.seeded = { bonds, sweeps };
  log(`seeded ${bonds.length} ARRHON bonds and ${sweeps.length} sweep jobs; ${coins.length} sweep coins and ${(forkState.dipCoins || []).length} dip coins pre-warmed`);
}

async function bootFork() {
  if (CONFIG.noFork) {
    forkState.status = "disabled";
    return;
  }
  try {
    sources.proxy = (await startProxy()).stats;
    log(`read-only mainnet proxy on :${CONFIG.proxyPort}`);
    // the public RPC rate-limits bursts (and other local projects share it): retry the fork start with a pause
    for (let attempt = 1; ; attempt++) {
      try {
        await startAnvil();
        break;
      } catch (e) {
        if (attempt >= 5) throw e;
        log(`anvil start attempt ${attempt} failed (${clean(e.message)}), retrying in 30 s`);
        await new Promise((t) => setTimeout(t, 30_000));
      }
    }
    log(`anvil fork on :${CONFIG.anvilPort} at block ${forkState.forkBlock} (1 s blocks, ordered by tip)`);
    await setupFork();
    await startAgents();
    log(`agents racing: ${AGENTS.map((a) => a.name).join(", ")}`);
  } catch (e) {
    forkState.status = "error";
    forkState.error = String(e.message || e);
    log("fork boot failed: " + forkState.error);
  }
}

// The public RPC prunes old state. When the fork needs a slot it never cached and the node no longer has it, re-fork
// from the latest block (anvil_reset), redeploy and reseed. Jobs and race history of the old fork are gone; the
// epoch counter on /status says so. At most once every 3 minutes.
let lastRecycle = 0;
let lastVisitorWrite = 0;
const PRUNED = /historical state|missing trie node|header not found/i;
async function recycleFork(reason) {
  if (forkState.status !== "ready" || Date.now() - lastRecycle < 180_000) return;
  lastRecycle = Date.now();
  forkState.status = "refreshing";
  log("re-forking from the latest block: " + clean(reason));
  // the public RPC rate-limits bursts (a re-fork reads a lot): retry with a pause instead of giving up
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      await fork.call("anvil_reset", [{ forking: { jsonRpcUrl: CONFIG.proxyUrl } }]);
      forkState.forkBlock = Number(await fork.call("eth_blockNumber"));
      forkState.forkedAt = new Date().toISOString();
      forkState.epoch = (forkState.epoch || 1) + 1;
      resetForkCaches();
      await resetAgents();
      await setupFork();
      forkState.error = null;
      log(`fork epoch ${forkState.epoch} ready at block ${forkState.forkBlock}`);
      return;
    } catch (e) {
      forkState.status = "refreshing";
      forkState.error = `re-fork attempt ${attempt} failed: ${String(e.message || e).slice(0, 160)}`;
      log(forkState.error);
      await new Promise((t) => setTimeout(t, 75_000));
    }
  }
  forkState.status = "error";
  log("re-fork gave up after 6 attempts; restart npm start");
}

// ------------------------------------------------------------------ http helpers
const TYPES = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".avif": "image/avif",
  ".woff2": "font/woff2", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8", ".sol": "text/plain; charset=utf-8", ".xml": "application/xml",
};
const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "content-security-policy": "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

const gzipOk = (res) => /\bgzip\b/.test(res.req?.headers["accept-encoding"] || "");
const COMPRESSIBLE = new Set([".html", ".css", ".js", ".mjs", ".json", ".svg", ".txt", ".xml"]);

function json(res, status, body, extra = {}) {
  const text = JSON.stringify(body);
  const zip = text.length > 1024 && gzipOk(res);
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", vary: "accept-encoding", ...(zip ? { "content-encoding": "gzip" } : {}), ...SECURITY_HEADERS, ...extra });
  res.end(zip ? zlib.gzipSync(text) : text);
}

// built files never change while the server runs: gzip each text file once and keep it (key: path + mtime)
const gzCache = new Map();
function gzipped(file) {
  const k = `${file}:${fs.statSync(file).mtimeMs}`;
  if (!gzCache.has(k)) gzCache.set(k, zlib.gzipSync(fs.readFileSync(file), { level: 9 }));
  return gzCache.get(k);
}

async function readJson(req, max = 8192) {
  if (!/^application\/json/.test(req.headers["content-type"] || "")) throw new UserError("send Content-Type: application/json", 415);
  let size = 0;
  const parts = [];
  for await (const d of req) {
    size += d.length;
    if (size > max) throw new UserError("body too large", 413);
    parts.push(d);
  }
  try {
    const v = JSON.parse(Buffer.concat(parts).toString() || "{}");
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error();
    return v;
  } catch {
    throw new UserError("body must be a JSON object");
  }
}

// behind a reverse proxy set TRUST_PROXY=1 so limits key on the client, not the proxy (only then is X-Forwarded-For read)
const ipOf = (req) => (process.env.TRUST_PROXY === "1" && String(req.headers["x-forwarded-for"] || "").split(",")[0].trim()) || req.socket.remoteAddress || "?";
// DNS-rebinding guard: only answer for the hosts this server is meant to be reached by (ALLOWED_HOSTS adds more)
const ALLOWED_HOSTS = new Set([`127.0.0.1:${CONFIG.sitePort}`, `localhost:${CONFIG.sitePort}`, ...(process.env.ALLOWED_HOSTS || "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean)]);
const hostOk = (req) => ALLOWED_HOSTS.has(String(req.headers.host || "").toLowerCase());
const hostOnly = (u) => { try { return new URL(u).host; } catch { return "?"; } };
const clean = (e) => (e ? String(e).replace(/https?:\/\/[^\s"')]+/g, (u) => hostOnly(u)).slice(0, 200) : e);
const sameOrigin = (req) => {
  const o = req.headers.origin;
  return !o || o === `http://${req.headers.host}` || o === `https://${req.headers.host}`;
};

function serveStatic(req, res, pathname) {
  const dir = admin.read().launched ? CONFIG.webLaunchedDir : CONFIG.webDir;
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return json(res, 400, { ok: false, error: "bad path" });
  }
  if (rel === "/") rel = "/index.html";
  else if (!path.extname(rel)) rel = rel.replace(/\/$/, "") + ".html";
  const file = path.normalize(path.join(dir, rel));
  if (!file.startsWith(dir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    const nf = path.join(dir, "404.html");
    res.writeHead(404, { "content-type": TYPES[".html"], ...SECURITY_HEADERS });
    return res.end(fs.existsSync(nf) ? fs.readFileSync(nf) : "not found");
  }
  const ext = path.extname(file);
  // /assets/ URLs carry a build version (?v= and hashed chunk names) and fonts never change: cache them for a year
  const cache = /^\/(assets|fonts)\//.test(rel) ? "public, max-age=31536000, immutable" : /^\/art\//.test(rel) ? "public, max-age=2592000" : "no-cache";
  const zip = COMPRESSIBLE.has(ext) && gzipOk(res);
  res.writeHead(200, {
    "content-type": TYPES[ext] || "application/octet-stream",
    "cache-control": cache,
    vary: "accept-encoding",
    ...(zip ? { "content-encoding": "gzip" } : {}),
    ...SECURITY_HEADERS,
  });
  if (req.method === "HEAD") return res.end();
  if (zip) return res.end(gzipped(file));
  fs.createReadStream(file).on("error", () => res.destroy()).pipe(res);
}

// ------------------------------------------------------------------ routes
const forkReady = () => {
  if (forkState.status !== "ready") throw new UserError(`the local fork is ${forkState.status}${forkState.error ? ": " + clean(forkState.error) : ""}`, 503);
};
const idOf = (s) => {
  const n = Number(s);
  if (!Number.isInteger(n) || n < 0 || n > 1e9) throw new UserError("bad job id", 400);
  return n;
};

function waitingPublic() {
  const w = readWaiting();
  if (!w) return null;
  const { candidates, ...rest } = w;
  void candidates;
  return { ...rest, refreshing: sources.waiting.running };
}

async function api(req, res, url) {
  const p = url.pathname;
  const m = req.method;
  if (m === "POST" && !p.startsWith("/api/admin/")) lastVisitorWrite = Date.now();
  if (m === "POST") {
    if (!sameOrigin(req)) throw new UserError("cross-origin writes are refused", 403);
    if (!p.startsWith("/api/admin/") && !writeLimit.take(ipOf(req))) throw new UserError("too many requests, try again in a few minutes", 429);
  } else if (m !== "GET") throw new UserError("method not allowed", 405);

  if (m === "GET" && p === "/api/health") return json(res, 200, { ok: true, fork: forkState.status });
  if (m === "GET" && p === "/api/config") {
    const c = admin.read();
    return json(res, 200, c.launched ? { launched: true, ca: c.ca, buyUrl: c.buyUrl, x: c.x, github: c.github } : { launched: false, x: c.x, github: c.github });
  }
  if (m === "GET" && p === "/api/live-block") return json(res, 200, { ...(await liveBlock()), chainId: CONFIG.chainId, source: "Robinhood Chain RPC" });
  if (m === "GET" && p === "/api/waiting") {
    const w = waitingPublic();
    if (!w) return json(res, 503, { ok: false, error: "the first mainnet scan is running, try again in a few minutes" });
    return json(res, 200, w);
  }
  if (m === "GET" && p === "/api/status") return json(res, 200, await statusReport());
  if (m === "GET" && p === "/api/verify") return json(res, 200, verifyReport());
  if (m === "GET" && p === "/api/deployment") {
    forkReady();
    return json(res, 200, { network: "local fork", rpc: `http://127.0.0.1:${CONFIG.anvilPort}`, ...forkState.deployment });
  }
  if (m === "GET" && p === "/api/jobs") {
    forkReady();
    return json(res, 200, await listJobs());
  }
  if (m === "GET" && p === "/api/feed") {
    forkReady();
    return json(res, 200, raceFeed());
  }
  if (m === "GET" && p === "/api/agents") {
    forkReady();
    return json(res, 200, await leaderboard());
  }
  if (m === "GET" && p === "/api/choices") {
    forkReady();
    return json(res, 200, await choices());
  }
  let mm;
  if (m === "GET" && (mm = /^\/api\/jobs\/(\d+)$/.exec(p))) {
    forkReady();
    return json(res, 200, await getJob(idOf(mm[1])));
  }
  if (m === "POST" && p === "/api/jobs") {
    forkReady();
    return json(res, 200, await postJob(await readJson(req)));
  }
  if (m === "POST" && (mm = /^\/api\/jobs\/(\d+)\/cancel$/.exec(p))) {
    forkReady();
    return json(res, 200, await cancelJob(idOf(mm[1])));
  }
  // post-quantum earnings demo (home #pq): the browser signs, a fork-only keeper submits
  if (m === "POST" && p === "/api/pq/register") {
    forkReady();
    return json(res, 200, await pqRegister(await readJson(req)));
  }
  if (m === "POST" && p === "/api/pq/earn") {
    forkReady();
    if (!simLimit.take("all")) throw new UserError("the market on the fork is busy, try again in a minute", 429);
    return json(res, 200, await pqEarn(await readJson(req)));
  }
  if (m === "GET" && (mm = /^\/api\/pq\/account\/(0x[0-9a-fA-F]{64})$/.exec(p))) {
    forkReady();
    return json(res, 200, await pqAccount(mm[1]));
  }
  if (m === "POST" && p === "/api/pq/withdraw") {
    forkReady();
    return json(res, 200, await pqWithdraw(await readJson(req, 16384)));
  }
  if (m === "POST" && (mm = /^\/api\/sim\/(trade|dump|move-bag)$/.exec(p))) {
    forkReady();
    const body = await readJson(req);
    if (!simLimit.take("all")) throw new UserError("the market on the fork is busy, try again in a minute", 429);
    if (mm[1] === "trade") return json(res, 200, await simTrade(body.token));
    if (mm[1] === "dump") return json(res, 200, await simDump(body.token));
    const id = Number(body.bondId);
    if (!Number.isInteger(id) || id < 0 || id > 1e6) throw new UserError("bondId must be an ARRHON bond id");
    return json(res, 200, await simMoveBag(id));
  }

  // admin
  if (m === "GET" && p === "/api/admin/session") return json(res, 200, { configured: admin.configured(), loggedIn: admin.valid(req.headers.cookie), config: admin.valid(req.headers.cookie) ? admin.read() : null });
  if (m === "POST" && p === "/api/admin/login") {
    const body = await readJson(req, 1024);
    const r = admin.login(ipOf(req), body.password);
    return json(res, r.status, r.body, r.setCookie ? { "set-cookie": r.setCookie } : {});
  }
  if (m === "POST" && p === "/api/admin/logout") {
    const r = admin.logout(req.headers.cookie);
    return json(res, r.status, r.body, { "set-cookie": r.setCookie });
  }
  if (m === "POST" && p === "/api/admin/config") {
    const r = admin.update(req.headers.cookie, await readJson(req));
    return json(res, r.status, r.body);
  }
  throw new UserError("no such API route", 404);
}

async function statusReport() {
  const w = readWaiting();
  let forkBlock = null;
  try {
    if (forkState.status === "ready") forkBlock = Number(await fork.call("eth_blockNumber"));
  } catch {
    /* reported through forkState */
  }
  await liveBlock().catch(() => null);
  return {
    now: new Date().toISOString(),
    sources: [
      { name: "Robinhood Chain RPC (read-only)", url: hostOnly(CONFIG.liveRpc), ok: !sources.liveRpc.error, lastOkAt: sources.liveRpc.lastOkAt, detail: sources.liveRpc.block ? `block ${sources.liveRpc.block}` : null, error: clean(sources.liveRpc.error) },
      { name: "Pons API (read-only)", url: hostOnly(CONFIG.ponsApi), ok: !sources.ponsApi.error, lastOkAt: sources.ponsApi.lastOkAt || w?.computedAt || null, detail: null, error: clean(sources.ponsApi.error) },
      { name: "Fees-waiting scan (mainnet, cached)", url: "/api/waiting", ok: Boolean(w) && !sources.waiting.error, lastOkAt: w?.computedAt || null, detail: w ? `${w.coinsScanned} curve coins at block ${w.block}, ${w.errors} read errors${sources.waiting.running ? ", refreshing" : ""}` : "computing", error: clean(sources.waiting.error) },
      { name: "Read-only mainnet proxy", url: `127.0.0.1:${CONFIG.proxyPort}`, ok: Boolean(sources.proxy) && !sources.proxy?.lastError, lastOkAt: sources.proxy?.lastOkAt || null, detail: sources.proxy ? `${sources.proxy.requests} requests, ${sources.proxy.refused} refused` : "not running", error: clean(sources.proxy?.lastError) || null },
      { name: "Local anvil fork", url: `127.0.0.1:${CONFIG.anvilPort}`, ok: forkState.status === "ready", lastOkAt: forkState.startedAt, detail: `${forkState.status}, epoch ${forkState.epoch || 1}${forkBlock ? `, block ${forkBlock} (forked at ${forkState.forkBlock})` : ""}`, error: forkState.error && forkState.status !== "ready" ? clean(forkState.error) : null },
      { name: "Demo agents A and B", url: "/api/agents", ok: forkState.status === "ready", lastOkAt: forkState.startedAt, detail: AGENTS.map((a) => `${a.name}: ${a.style}`).join("; "), error: null },
    ],
    deployment: forkState.deployment,
  };
}

function verifyReport() {
  const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : null);
  const src = path.join(ROOT, "contracts", "src");
  const files = [];
  const walk = (dir, rel = "") => {
    for (const f of fs.readdirSync(dir)) {
      const full = path.join(dir, f);
      if (fs.statSync(full).isDirectory()) walk(full, rel + f + "/");
      else if (f.endsWith(".sol")) files.push({ name: rel + f, source: fs.readFileSync(full, "utf8") });
    }
  };
  walk(src);
  const forgeFile = path.join(ROOT, "docs", "forge-test.txt");
  return {
    forge: read(forgeFile),
    forgeRanAt: fs.existsSync(forgeFile) ? fs.statSync(forgeFile).mtime.toISOString() : null,
    gas: read(path.join(ROOT, "docs", "gas.txt")),
    contracts: files,
    deployment: forkState.deployment,
    note: "Contracts are deployed on a local anvil fork of Robinhood Chain only. Nothing is deployed on Robinhood Chain itself.",
  };
}

// ------------------------------------------------------------------ server
const server = http.createServer(async (req, res) => {
  if (!hostOk(req)) {
    res.writeHead(421, { "content-type": "text/plain" });
    return res.end("unknown host");
  }
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (url.pathname.startsWith("/api/")) return await api(req, res, url);
    if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { ok: false, error: "method not allowed" });
    return serveStatic(req, res, url.pathname);
  } catch (e) {
    if (PRUNED.test(`${e.message} ${JSON.stringify(e.detail || "")}`)) {
      recycleFork(e.message);
      if (!res.headersSent) json(res, 503, { ok: false, error: "the local fork is refreshing from the latest mainnet block, try again in a minute" });
      return;
    }
    const status = e.status || 500;
    if (status >= 500 && !(e instanceof UserError)) log(`error ${req.method} ${url.pathname}: ${e.stack || e}`);
    const body = { ok: false, error: status >= 500 && !(e instanceof UserError) ? "internal error" : e.message };
    if (e.detail) body.detail = e.detail;
    if (!res.headersSent) json(res, status, body);
  }
});

server.listen(CONFIG.sitePort, CONFIG.host, () => log(`site on http://${CONFIG.host}:${CONFIG.sitePort}`));
const shutdown = () => { stopAgents(); stopAnvil(); process.exit(0); };
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("exit", () => stopAnvil());
process.on("unhandledRejection", (e) => log("unhandled rejection: " + (e?.stack || e)));

const cached = readWaiting();
if (!cached || Date.now() - Date.parse(cached.computedAt) > WAITING_TTL_MS) refreshWaiting();
setInterval(refreshWaiting, WAITING_TTL_MS).unref();
bootFork();
// probe: read a never-cached balance at the fork block. Once the public node has pruned that block, clients that
// talk to the fork directly (CLI, MCP) with a new worker address would fail, so re-fork, but only while nobody is
// using the try-it (no visitor write for 3 minutes): an active session is never wiped by the probe.
let forkPruned = false;
setInterval(async () => {
  if (forkState.status !== "ready") return;
  if (!forkPruned) {
    try {
      await fork.call("eth_getBalance", ["0x" + crypto.randomBytes(20).toString("hex"), "latest"]);
      return;
    } catch (e) {
      if (!PRUNED.test(String(e.message))) return;
      forkPruned = true;
    }
  }
  if (Date.now() - lastVisitorWrite > 180_000) {
    forkPruned = false;
    recycleFork("base block pruned by the public RPC (probe)");
  }
}, 60_000).unref();

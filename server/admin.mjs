// Launch admin (adapted from the CANARIUM/OBSIGN admin): log in ONCE (scrypt hash from .env), then edit the public
// config with no password per change. Session = HMAC-signed cookie (HttpOnly, Secure, SameSite=Strict), 12 h.
// Login is rate-limited per IP. Env: ADMIN_HASH = "scrypt$<saltHex>$<hashHex>" and SESSION_SECRET (hex), both
// written by `node scripts/admin-hash.mjs`.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const SESSION_HOURS = 12;
const LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_MAX = 8;
const COOKIE = "cv_admin";

export const DEFAULT_CONFIG = {
  launched: false,
  ca: "",
  buyUrl: "",
  x: "https://x.com/corvee",
  github: "https://github.com/corveexyz/corvee",
};

/** Validate an admin edit. Returns { ok, value } or { ok: false, error }. */
export function validateConfig(input, current) {
  const next = { ...current };
  const url = (v) => v === "" || /^https:\/\/[^\s"'<>]{3,300}$/.test(v);
  for (const k of ["buyUrl", "x", "github"]) {
    if (input[k] === undefined) continue;
    const v = String(input[k]).trim();
    if (!url(v)) return { ok: false, error: `${k} must be empty or an https:// URL` };
    next[k] = v;
  }
  if (input.ca !== undefined) {
    const v = String(input.ca).trim();
    if (v !== "" && !/^0x[0-9a-fA-F]{40}$/.test(v)) return { ok: false, error: "ca must be empty or a 0x address" };
    next.ca = v;
  }
  if (input.launched !== undefined) next.launched = input.launched === true;
  if (next.launched && !next.ca) return { ok: false, error: "set the CA before switching Launched on" };
  return { ok: true, value: next };
}

export function createAdmin({ dataDir, env = process.env }) {
  const file = path.join(dataDir, "config.json");
  const read = () => {
    try {
      return { ...DEFAULT_CONFIG, ...JSON.parse(fs.readFileSync(file, "utf8")) };
    } catch {
      return { ...DEFAULT_CONFIG };
    }
  };
  // a malformed SESSION_SECRET would give a short HMAC key: fall back to a random one (sessions end on restart)
  const secret = /^[0-9a-fA-F]{64,}$/.test(env.SESSION_SECRET || "") ? Buffer.from(env.SESSION_SECRET, "hex") : crypto.randomBytes(32);
  const hash = env.ADMIN_HASH || "";
  const attempts = new Map();
  // live sessions by nonce: logout revokes server-side (a stolen cookie dies with it); a restart ends all sessions
  const sessions = new Set();

  function verifyPassword(pw) {
    const [kind, saltHex, hashHex] = hash.split("$");
    if (kind !== "scrypt" || !saltHex || !hashHex || typeof pw !== "string" || pw.length > 200) return false;
    const got = crypto.scryptSync(pw, Buffer.from(saltHex, "hex"), 32, { N: 16384, r: 8, p: 1 });
    const want = Buffer.from(hashHex, "hex");
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  }

  const sign = (payload) => crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  function issue() {
    const nonce = crypto.randomBytes(16).toString("hex");
    sessions.add(nonce);
    const payload = `admin.${Date.now() + SESSION_HOURS * 3600_000}.${nonce}`;
    return `${payload}.${sign(payload)}`;
  }
  function valid(cookieHeader = "") {
    const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(cookieHeader);
    if (!m) return false;
    const parts = m[1].split(".");
    if (parts.length !== 4) return false;
    const payload = parts.slice(0, 3).join(".");
    const sig = Buffer.from(parts[3]);
    const want = Buffer.from(sign(payload));
    if (sig.length !== want.length || !crypto.timingSafeEqual(sig, want)) return false;
    return Number(parts[1]) > Date.now() && sessions.has(parts[2]);
  }
  function limited(ip) {
    const now = Date.now();
    const list = (attempts.get(ip) || []).filter((t) => now - t < LOGIN_WINDOW_MS);
    attempts.set(ip, list);
    return list.length >= LOGIN_MAX;
  }

  const cookie = (v, maxAge) => `${COOKIE}=${v}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${maxAge}`;

  return {
    read,
    configured: () => Boolean(hash),
    valid,
    login(ip, password) {
      if (!hash) return { status: 503, body: { ok: false, error: "admin is not configured: run node scripts/admin-hash.mjs" } };
      if (limited(ip)) return { status: 429, body: { ok: false, error: "too many attempts, wait 15 minutes" } };
      if (!verifyPassword(password)) {
        attempts.get(ip).push(Date.now());
        return { status: 401, body: { ok: false, error: "wrong password" } };
      }
      attempts.delete(ip);
      return { status: 200, body: { ok: true }, setCookie: cookie(issue(), SESSION_HOURS * 3600) };
    },
    logout(cookieHeader = "") {
      const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(cookieHeader);
      if (m) sessions.delete(m[1].split(".")[2]);
      return { status: 200, body: { ok: true }, setCookie: cookie("", 0) };
    },
    update(cookieHeader, input) {
      if (!valid(cookieHeader)) return { status: 401, body: { ok: false, error: "log in first" } };
      const r = validateConfig(input || {}, read());
      if (!r.ok) return { status: 400, body: { ok: false, error: r.error } };
      fs.writeFileSync(file, JSON.stringify(r.value, null, 2));
      return { status: 200, body: { ok: true, data: r.value } };
    },
  };
}

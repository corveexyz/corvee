// Shared front-end helpers: API calls, safe DOM building (no innerHTML with data), formatting, reveal, launch gate.
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export class ApiError extends Error {
  constructor(message, status, detail) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

export async function api(path, body) {
  const init = body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
  let res;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiError("The site server is not reachable.", 0);
  }
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(j.error || `Request failed (${res.status})`, res.status, j.detail);
  return j;
}

/** Element builder: h("td", { class: "num" }, "text", child) */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

export const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
export const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");

export function fmtAmount(v, digits = 4) {
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  if (n === 0) return "0";
  if (n >= 1e9) return (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(2) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";
  return n.toLocaleString("en-US", { maximumFractionDigits: digits });
}

export function fmtLeft(s) {
  if (s <= 0) return "unlocked";
  const d = Math.floor(s / 86400), hr = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${hr}h` : hr ? `${hr}h ${m}m` : `${m}m`;
}

export const utc = (iso) => (iso ? new Date(iso).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "-");

export function explain(e) {
  if (e.detail && e.detail.name) return `${e.message}: ${e.detail.name}${e.detail.args?.length ? ` (${e.detail.args.join(", ")})` : ""}`;
  return e.message;
}

export function setMsg(el, text, isErr = false) {
  if (!el) return;
  el.textContent = text;
  el.classList.toggle("err", isErr);
}

/** Scroll reveal: content is visible without JS; .js hides .rise until it enters the viewport. */
export function reveal() {
  if (reduced() || !("IntersectionObserver" in window)) return;
  document.documentElement.classList.add("js");
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); }
  }, { rootMargin: "0px 0px -8% 0px" });
  $$(".rise").forEach((el) => io.observe(el));
}

/** Launch gate on the client: fills CA / buy links only in the launched build (web-launched/). */
export async function gate() {
  if (!__LAUNCHED__) return;
  try {
    const c = await api("/api/config");
    if (!c.launched) return;
    $$("[data-ca]").forEach((el) => (el.textContent = c.ca));
    $$("[data-buy]").forEach((el) => c.buyUrl && el.setAttribute("href", c.buyUrl));
    $$("[data-copy-ca]").forEach((b) => b.addEventListener("click", async () => {
      await navigator.clipboard?.writeText(c.ca).catch(() => {});
      b.textContent = "Copied";
      setTimeout(() => (b.textContent = "Copy"), 1600);
    }));
  } catch {
    /* gate stays as built */
  }
}

export function markNav() {
  const p = location.pathname.replace(/\.html$/, "");
  $$(".nav ul a").forEach((a) => { if (a.getAttribute("href") === p) a.setAttribute("aria-current", "page"); });
}

export function boot() {
  reveal();
  gate();
  markNav();
}

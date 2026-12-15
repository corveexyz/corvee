// Lighthouse 12 (npx) against a running npm start, with the Playwright Chromium. Desktop preset and the default mobile
// preset (4x CPU slowdown, slow 4G). Writes docs/lighthouse/<page>-<form>.json (git-ignored) + summary.txt.
// node scripts/lighthouse.mjs [/ /app ...]
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { SITE } from "./browser.mjs";

const pages = process.argv.slice(2).length ? process.argv.slice(2) : ["/", "/app", "/jobs"];
const chrome = process.env.CHROME_PATH || (() => {
  const base = path.join(process.env.LOCALAPPDATA || "", "ms-playwright");
  const d = fs.readdirSync(base).filter((x) => /^chromium-\d+$/.test(x)).sort().pop();
  return path.join(base, d, "chrome-win64", "chrome.exe");
})();
fs.mkdirSync("docs/lighthouse", { recursive: true });
const lines = [`# Lighthouse 12, Playwright Chromium headless, against npm start on ${SITE}`];
for (const p of pages) {
  for (const form of ["desktop", "mobile"]) {
    const name = `${p === "/" ? "home" : p.slice(1)}-${form}`;
    const out = `docs/lighthouse/${name}.json`;
    const args = ["-y", "lighthouse@12", SITE + p, "--quiet", "--output=json", `--output-path=${out}`, `--chrome-flags="--headless=new --no-sandbox"`, "--only-categories=performance,accessibility,best-practices,seo"];
    if (form === "desktop") args.push("--preset=desktop");
    const r = spawnSync(process.platform === "win32" ? "npx.cmd" : "npx", args, { env: { ...process.env, CHROME_PATH: chrome }, encoding: "utf8", shell: process.platform === "win32" });
    if (!fs.existsSync(out)) { lines.push(`${name}: FAILED ${(r.stderr || "").slice(-300)}`); continue; }
    const j = JSON.parse(fs.readFileSync(out, "utf8"));
    const c = j.categories, a = j.audits;
    const s = (k) => Math.round((c[k]?.score ?? 0) * 100);
    lines.push(`${name}: performance ${s("performance")}, accessibility ${s("accessibility")}, best-practices ${s("best-practices")}, seo ${s("seo")} | LCP ${a["largest-contentful-paint"].displayValue} TBT ${a["total-blocking-time"].displayValue} CLS ${a["cumulative-layout-shift"].displayValue} | cpu x${j.configSettings.throttling.cpuSlowdownMultiplier} | ${j.fetchTime}`);
    console.log(lines.at(-1));
  }
}
fs.writeFileSync("docs/lighthouse/summary.txt", lines.join("\n") + "\n");

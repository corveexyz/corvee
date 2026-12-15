// Admin + launch gate click-through on a second, fork-less server (port 5519) with a throwaway password:
// log in, set a CA and buy URL, flip Launched, check the public page now shows the ticker and CA, flip back.
// data/config.json is restored afterwards. node scripts/e2e-admin.mjs
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { launch } from "./browser.mjs";

const PORT = 5519;
const SITE = `http://127.0.0.1:${PORT}`;
const CFG = "data/config.json";
const pw = crypto.randomBytes(12).toString("hex");
const salt = crypto.randomBytes(16);
const hash = `scrypt$${salt.toString("hex")}$${crypto.scryptSync(pw, salt, 32, { N: 16384, r: 8, p: 1 }).toString("hex")}`;
const saved = fs.existsSync(CFG) ? fs.readFileSync(CFG) : null;

const child = spawn(process.execPath, ["serve.mjs"], {
  env: { ...process.env, PORT: String(PORT), CORVEE_NO_FORK: "1", ADMIN_HASH: hash, SESSION_SECRET: crypto.randomBytes(32).toString("hex") },
  stdio: "ignore",
});
const results = [];
const ok = (name, pass, detail = "") => { results.push(pass); console.log(`${pass ? "PASS" : "FAIL"} ${name}${detail ? ": " + detail : ""}`); };
const CA = "0x" + "ab".repeat(20);
let browser;
try {
  for (let i = 0; i < 40; i++) {
    if (await fetch(`${SITE}/api/health`).then((r) => r.ok).catch(() => false)) break;
    await new Promise((t) => setTimeout(t, 250));
  }
  browser = await launch();
  const ctx = await browser.newContext({ bypassCSP: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));

  await page.goto(`${SITE}/`);
  ok("pre-launch: no ticker on the page", !(await page.content()).includes("$CORVEE"));
  await page.goto(`${SITE}/admin`);
  await page.fill("#a-pw", pw);
  await page.click("[data-login] button[type=submit]");
  await page.waitForSelector("[data-config]:not([hidden])", { timeout: 10_000 });
  ok("admin login with the right password (Secure cookie over http://127.0.0.1)", true);
  await page.fill("#a-ca", CA);
  await page.fill("#a-buy", "https://ponsfamily.com/");
  await page.check("[name=launched]");
  await page.click("[data-config] button[type=submit]");
  await page.waitForFunction(() => /Saved/.test(document.querySelector("main [data-msg]").textContent), null, { timeout: 10_000 });
  ok("save config + Launched on", true, await page.locator("main [data-msg]").innerText());

  await page.goto(`${SITE}/`);
  await page.waitForFunction((ca) => document.querySelector("[data-ca]")?.textContent === ca, CA, { timeout: 10_000 }).catch(() => {});
  const html = await page.content();
  ok("launched: ticker shown", html.includes("$CORVEE"));
  ok("launched: CA filled from config", (await page.locator("[data-ca]").first().innerText()) === CA);
  ok("launched: buy link set", (await page.locator("[data-buy]").first().getAttribute("href")) === "https://ponsfamily.com/");

  await page.goto(`${SITE}/admin`);
  await page.waitForSelector("[data-config]:not([hidden])");
  await page.uncheck("[name=launched]");
  await page.click("[data-config] button[type=submit]");
  await page.waitForFunction(() => /pre-launch/.test(document.querySelector("main [data-msg]").textContent), null, { timeout: 10_000 });
  await page.goto(`${SITE}/`);
  ok("switch back: ticker hidden again", !(await page.content()).includes("$CORVEE"));
  await page.goto(`${SITE}/admin`);
  await page.click("[data-logout]");
  await page.waitForSelector("[data-login]:not([hidden])");
  ok("logout", true);
  ok("no page errors", errors.length === 0, errors.join(" | "));
} catch (e) {
  ok("admin flow", false, String(e.message || e));
} finally {
  await browser?.close();
  child.kill();
  if (saved) fs.writeFileSync(CFG, saved);
  else fs.rmSync(CFG, { force: true });
}
console.log(`${results.filter(Boolean).length}/${results.length} passed (config.json restored)`);
process.exit(results.every(Boolean) ? 0 : 1);

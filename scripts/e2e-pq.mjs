// Click-through of the home "Earnings key" demo in Chromium against a running `npm start` (local fork): key made in the
// page, account registered, a real sweep credited with workFor, withdrawal signed in the page and verified on chain,
// tampered signature and replay refused. Also /docs#pq, 390 px without horizontal scroll, 0 console errors.
// Screenshots to shots/pq-*.png. Exits 1 on any failure. node scripts/e2e-pq.mjs
import fs from "node:fs";
import { launch, SITE } from "./browser.mjs";

const browser = await launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, bypassCSP: true });
const page = await ctx.newPage();
const errors = [];
const requests = [];
page.on("console", (m) => m.type() === "error" && errors.push(`${page.url()}: ${m.text()}`));
page.on("pageerror", (e) => errors.push(`${page.url()}: ${e}`));
page.on("request", (r) => r.method() === "POST" && requests.push(r.postData() || ""));
let failed = 0;
const ok = (name, pass, detail = "") => {
  if (!pass) failed++;
  console.log(`${pass ? "PASS" : "FAIL"} ${name}${detail ? ": " + detail : ""}`);
};
const out = (k) => page.locator(`[data-out="${k}"]`).innerText();
const msg = () => page.locator("[data-pq-msg]").innerText();
const step = async (k, re, ms = 90_000) => {
  await page.click(`[data-pq="${k}"]`);
  await page.waitForFunction(([key, src]) => new RegExp(src).test(document.querySelector(`[data-out="${key}"]`).textContent) || document.querySelector("[data-pq-msg]").classList.contains("err"), [k, re.source], { timeout: ms });
  return out(k);
};
fs.mkdirSync("shots", { recursive: true });

await page.goto(SITE + "/");
const sec = page.locator("#pq");
await sec.scrollIntoViewIfNeeded();
ok("home #pq section renders the brand pq_line", /post-quantum key: a hash-based WOTS\+ signature/.test(await sec.innerText()));
ok("section names what is NOT post-quantum", /still ECDSA/.test(await sec.innerText()) && /signs once/.test(await sec.innerText()));
ok("only step 1 enabled at first", !(await page.locator('[data-pq="key"]').isDisabled()) && (await page.locator('[data-pq="open"]').isDisabled()));

const k = await step("key", /Account/);
ok("key generated in the browser", /Account 0x/.test(k), k.replace(/\n/g, " | "));
const o = await step("open", /Gas/);
ok("registerAgent on the fork", /Gas \d/.test(o), o.replace(/\n/g, " | "));
const e = await step("earn", /Credited/, 120_000);
ok("real sweep job credited to the account (workFor)", /Credited 0\.\d+ ETH/.test(e), e.replace(/\n/g, " | "));
const s = await step("sign", /Signature/);
ok("withdrawal signed in the page, 2,144 bytes, checks out", /2,144 bytes/.test(s) && /Checks out here yes/.test(s), s.replace(/\n/g, " | "));
await page.click('[data-pq="forge"]');
await page.waitForFunction(() => /Refused|Unexpected/.test(document.querySelector("[data-pq-msg]").textContent), null, { timeout: 60_000 });
ok("flipped bit refused on chain", /Refused on the fork: BadPQSignature/.test(await msg()), await msg());
const w = await step("send", /Verified on chain/);
ok("withdrawPQ verified on chain, recipient paid", /Verified on chain yes/.test(w) && /Recipient got 0\.\d+ ETH/.test(w), w.replace(/\n/g, " | "));
await page.click('[data-pq="replay"]');
await page.waitForFunction(() => /Refused|Unexpected/.test(document.querySelector("[data-pq-msg]").textContent) && /spent/.test(document.querySelector("[data-pq-msg]").textContent), null, { timeout: 60_000 });
ok("replay refused on chain", /BadPQSignature/.test(await msg()), await msg());
// every POST body carries only public fields (key hashes, the public seed, an address, the signature)
const ALLOWED = new Set(["key", "account", "recipient", "nextKey", "pubSeed", "sig"]);
const fields = requests.flatMap((b) => Object.keys(JSON.parse(b || "{}")));
ok("the seed never left the page", fields.every((f) => ALLOWED.has(f)) && requests.length >= 5, `${requests.length} POST bodies, fields: ${[...new Set(fields)].join(", ")}`);
await sec.screenshot({ path: "shots/pq-home-1440.png" });

await page.goto(SITE + "/docs#pq");
const d = await page.locator("#pq").evaluate((h) => h.parentElement.innerText);
ok("/docs#pq: scheme, sizes, gas, one-time rule, not-PQ list", /2,144 bytes/.test(d) && /one-time rule/i.test(d) && /What is not post-quantum/.test(d) && /withdrawPQ/.test(d));

const m = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, bypassCSP: true });
const mp = await m.newPage();
mp.on("console", (x) => x.type() === "error" && errors.push(`390 ${mp.url()}: ${x.text()}`));
mp.on("pageerror", (x) => errors.push(`390 ${mp.url()}: ${x}`));
for (const p of ["/", "/docs"]) {
  await mp.goto(SITE + p);
  await mp.waitForTimeout(800);
  const sw = await mp.evaluate(() => document.documentElement.scrollWidth);
  ok(`390 px ${p}: no horizontal scroll`, sw <= 390, `scrollWidth ${sw}`);
}
await mp.goto(SITE + "/");
await mp.locator("#pq").scrollIntoViewIfNeeded();
await mp.click('[data-pq="key"]');
await mp.waitForFunction(() => /Account/.test(document.querySelector('[data-out="key"]').textContent));
await mp.locator("#pq").screenshot({ path: "shots/pq-home-390.png" });
ok("390 px: key step works", true);

ok("0 console errors", errors.length === 0, errors.join(" || "));
await browser.close();
console.log(failed ? `E2E-PQ FAILED (${failed})` : "E2E-PQ OK");
process.exit(failed ? 1 : 0);

// Outsider click-through against a running `npm start`: home try-it (real sweep job raced and paid), /app posts of all
// three job kinds with the market moves that make them workable (each must be won by a demo agent), cancel of an own
// job, copy buttons, /jobs, /status, /verify, /admin (wrong password) and every internal link on every page.
// Exits 1 on any failure or console error. node scripts/e2e.mjs
import { launch, SITE } from "./browser.mjs";

const browser = await launch();
// bypassCSP: the site CSP has no unsafe-eval, which Playwright polling needs; the site itself is unchanged
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, bypassCSP: true, permissions: ["clipboard-read", "clipboard-write"] });
const page = await ctx.newPage();
const errors = [];
page.on("console", (m) => m.type() === "error" && errors.push(`${page.url()}: ${m.text()}`));
page.on("pageerror", (e) => errors.push(`${page.url()}: ${e}`));
const results = [];
const ok = (name, pass, detail = "") => { results.push({ name, pass, detail }); console.log(`${pass ? "PASS" : "FAIL"} ${name}${detail ? ": " + detail : ""}`); };
const text = (sel) => page.locator(sel).first().innerText();
const api = async (p) => (await page.request.get(SITE + p)).json();
const waitWon = async (id, ms = 60_000) => {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const f = await api("/api/feed");
    const e = f.feed.find((x) => x.jobId === id && x.winner);
    if (e) return e;
    await page.waitForTimeout(700);
  }
  return null;
};
const lastPostedId = async () => Number(/Job #(\d+) posted/.exec(await text("[data-msg]"))?.[1]);

// 1. home: copy the command, run the try-it sweep end to end
await page.goto(SITE + "/");
await page.click("[data-copy-cmd]");
ok("hero command copied", (await page.evaluate(() => navigator.clipboard.readText())) === "npx corvee-cli watch");
await page.waitForFunction(() => /\d/.test(document.querySelector("[data-fees-coins]").textContent), null, { timeout: 60_000 });
ok("fees waiting number shown", true, `${await text("[data-fees-coins]")} coins, ${await text("[data-fees-meta]")}`);
await page.click("[data-run]");
await page.waitForFunction(() => /Done|No agent|No curve|error|refused/i.test(document.querySelector("[data-run-msg]").textContent), null, { timeout: 120_000 });
ok("try it: sweep job posted, raced, paid", /Done/.test(await text("[data-run-msg]")), await text('[data-k="paid"] [data-out]'));
await page.click('[data-copy="snip-mcp"]');
ok("MCP snippet copied", /claude mcp add corvee/.test(await page.evaluate(() => navigator.clipboard.readText())));

// 2. /app: sweep (needs fees: whale trade first), dip (dump), slash (dev moves bag)
await page.goto(SITE + "/app");
await page.waitForFunction(() => document.querySelector("#f-token option")?.value, null, { timeout: 60_000 });
await page.click('[data-sim="trade"]');
await page.waitForFunction(() => /bought|refused|error/i.test(document.querySelector("[data-sim-msg]").textContent), null, { timeout: 60_000 });
ok("market: whale trade builds fees", /fees now/.test(await text("[data-sim-msg]")), await text("[data-sim-msg]"));
await page.click("[data-post] button[type=submit]");
await page.waitForFunction(() => /posted|refused|must|error/i.test(document.querySelector("[data-msg]").textContent), null, { timeout: 60_000 });
let id = await lastPostedId();
ok("sweep job posted", Number.isInteger(id), await text("[data-msg]"));
let won = await waitWon(id);
ok("sweep job won by a demo agent", Boolean(won), won ? `${won.winner}, ${won.attempts.map((a) => `${a.key} ${a.result}`).join(", ")}` : "");

await page.click('[data-kind="dip"]');
await page.waitForFunction(() => document.querySelector("#f-token option")?.value, null, { timeout: 30_000 });
await page.click("[data-post] button[type=submit]");
await page.waitForFunction(() => /posted|refused|must|error/i.test(document.querySelector("[data-msg]").textContent), null, { timeout: 90_000 });
id = await lastPostedId();
ok("dip job posted (not workable yet)", Number.isInteger(id) && /NO_DIP/.test(await text("[data-msg]")), await text("[data-msg]"));
await page.click('[data-sim="dump"]');
await page.waitForFunction(() => /sold|refused|error|holds none/i.test(document.querySelector("[data-sim-msg]").textContent), null, { timeout: 60_000 });
ok("market: whale dump", /sold/.test(await text("[data-sim-msg]")), await text("[data-sim-msg]"));
won = await waitWon(id);
ok("dip job won by a demo agent", Boolean(won), won ? `${won.winner}, ${won.attempts.map((a) => `${a.key} ${a.result}`).join(", ")}` : "");

await page.click('[data-kind="slash"]');
await page.waitForFunction(() => document.querySelector("#f-bond option")?.value !== "", null, { timeout: 30_000 });
// a bond that still holds (a previous run may have slashed the first one)
const holding = await page.$$eval("#f-bond option", (os) => os.find((o) => /holding/.test(o.textContent))?.value);
ok("a holding ARRHON bond is offered", holding !== undefined);
if (holding === undefined) { await browser.close(); process.exit(1); }
await page.selectOption("#f-bond", holding);
await page.click("[data-post] button[type=submit]");
await page.waitForFunction(() => /posted|refused|must|error|nothing left/i.test(document.querySelector("[data-msg]").textContent), null, { timeout: 60_000 });
id = await lastPostedId();
ok("slash job posted", Number.isInteger(id), await text("[data-msg]"));
await page.click('[data-sim="move-bag"]');
await page.waitForFunction(() => /moved|refused|error/i.test(document.querySelector("[data-sim-msg]").textContent), null, { timeout: 60_000 });
ok("market: dev moves the bag", /moved/.test(await text("[data-sim-msg]")), await text("[data-sim-msg]"));
won = await waitWon(id);
ok("slash job won by a demo agent", Boolean(won), won ? `${won.winner}, ${won.attempts.map((a) => `${a.key} ${a.result}`).join(", ")}` : "");

// 3. a slashed bond is refused, then cancel an own job that will not be worked soon (a dip job waiting for -80%)
await page.click("[data-post] button[type=submit]");
await page.waitForFunction(() => /nothing left|posted/i.test(document.querySelector("[data-msg]").textContent), null, { timeout: 60_000 });
ok("a second slash job on the slashed bond is refused", /nothing left to slash/.test(await text("[data-msg]")), await text("[data-msg]"));
await page.click('[data-kind="dip"]');
await page.fill("#f-dip", "80");
await page.click("[data-post] button[type=submit]");
await page.waitForFunction(() => /Job #\d+ posted.*80%|refused|must|error/i.test(document.querySelector("[data-msg]").textContent), null, { timeout: 90_000 });
id = await lastPostedId();
await page.waitForSelector("[data-board] button.copy", { timeout: 15_000 });
await page.locator("[data-board] button.copy").first().click();
await page.waitForFunction(() => /cancelled|refused|error/i.test(document.querySelector("[data-board-msg]").textContent), null, { timeout: 60_000 });
ok("cancel returns the bounty and the dip budget", /bounty .* back to the poster.*buy budget .* back to the poster/.test(await text("[data-board-msg]")), await text("[data-board-msg]"));

// 4. bad input is refused with a reason
const bad = await page.request.post(SITE + "/api/jobs", { data: { kind: "sweep", token: "0x1234" } });
ok("API refuses a bad token", bad.status() === 400, (await bad.json()).error);
const cross = await page.request.post(SITE + "/api/jobs", { data: { kind: "sweep" }, headers: { origin: "https://evil.example" } });
ok("API refuses cross-origin writes", cross.status() === 403);

// 5. jobs / status / verify / admin
await page.goto(SITE + "/jobs");
await page.waitForFunction(() => /listed\): \d+ open/.test(document.querySelector("[data-totals]").textContent), null, { timeout: 30_000 });
ok("jobs board totals", true, await text("[data-totals]"));
await page.goto(SITE + "/status");
await page.waitForFunction(() => document.querySelectorAll("[data-status-rows] tr").length >= 6, null, { timeout: 30_000 });
ok("status lists 6 sources", true, (await page.locator("[data-status-rows] .pill").allInnerTexts()).join(","));
await page.goto(SITE + "/verify");
await page.waitForFunction(() => /tests passed/.test(document.querySelector("[data-forge]").textContent), null, { timeout: 30_000 });
ok("verify shows forge output", true, (await text("[data-forge]")).split("\n").filter((l) => /tests passed/.test(l)).pop());
ok("verify shows the fork-only change", /setFeeSweepOperator/.test(await text("[data-changes]")));
await page.goto(SITE + "/admin");
await page.waitForSelector("[data-login]:not([hidden])", { timeout: 15_000 }).catch(() => {});
if (await page.locator("[data-login]:not([hidden])").count()) {
  await page.fill("#a-pw", "definitely-wrong");
  await page.click("[data-login] button[type=submit]");
  await page.waitForFunction(() => document.querySelector("main [data-msg]").textContent.length > 0, null, { timeout: 15_000 });
  ok("admin wrong password refused", /wrong password|too many/.test(await text("main [data-msg]")), await text("main [data-msg]"));
} else ok("admin shows not-configured note", /not configured/.test(await text("main [data-msg]")), await text("main [data-msg]"));

// 6. every internal link resolves
errors.splice(0, errors.length, ...errors.filter((e) => !/status of (401|400|403)/.test(e)));
const links = new Set();
for (const p of ["/", "/app", "/jobs", "/agents", "/verify", "/status", "/docs", "/manifesto"]) {
  await page.goto(SITE + p);
  for (const href of await page.$$eval("a[href]", (as) => as.map((a) => a.getAttribute("href")))) if (href.startsWith("/")) links.add(href.split("#")[0] || "/");
}
for (const l of links) {
  const r = await page.request.get(SITE + l);
  ok(`link ${l}`, r.status() === 200, String(r.status()));
}
ok("no console errors", errors.length === 0, errors.join(" | "));
await browser.close();
const failed = results.filter((r) => !r.pass);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);

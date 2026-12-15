// Screenshots of every page at 1440 and 390 into shots/, plus a per-page check: console errors, failed requests,
// horizontal overflow. Writes shots/report.json; exits 1 on any console error, 404 or overflow. Needs `npm start`.
// node scripts/shots.mjs
import fs from "node:fs";
import { launch, SITE } from "./browser.mjs";

const PAGES = ["/", "/app", "/jobs", "/agents", "/verify", "/status", "/docs", "/manifesto", "/admin", "/nope-404"];
const SIZES = [["1440", { width: 1440, height: 900 }], ["390", { width: 390, height: 844 }]];
fs.mkdirSync("shots", { recursive: true });
const browser = await launch();
const report = [];
for (const [tag, viewport] of SIZES) {
  for (const p of PAGES) {
    const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
    const errors = [], failed = [];
    page.on("console", (m) => m.type() === "error" && !(p === "/nope-404" && /status of 404/.test(m.text())) && errors.push(m.text()));
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("response", (r) => r.status() >= 400 && !r.url().endsWith("/nope-404") && failed.push(`${r.status()} ${r.url()}`));
    // home at 1440 uses ?still=1 (preserved WebGL buffer): headless screenshots of a non-preserved buffer come out blank
    await page.goto(SITE + p + "", { waitUntil: "load" });
    await page.waitForTimeout(p === "/" ? 4000 : 2500);
    // walk the page so lazy images and the finale canvas load, then return to the top
    for (let y = 0, H = await page.evaluate(() => document.body.scrollHeight); y < H; y += viewport.height * 0.8) {
      await page.evaluate((yy) => window.scrollTo(0, yy), y);
      await page.waitForTimeout(250);
    }
    await page.waitForTimeout(800);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(500);
    await page.evaluate(() => { document.documentElement.classList.remove("js"); document.querySelectorAll(".rise").forEach((e) => { e.style.opacity = 1; e.style.transform = "none"; }); });
    const scrollW = await page.evaluate(() => document.documentElement.scrollWidth);
    const name = (p === "/" ? "home" : p.slice(1)) + `-${tag}`;
    await page.screenshot({ path: `shots/${name}.png`, fullPage: true });
    if (p === "/") await page.screenshot({ path: `shots/home-hero-${tag}.png` });
    report.push({ page: p, width: viewport.width, scrollW, overflow: scrollW > viewport.width, errors, failed });
    await page.close();
  }
}
await browser.close();
fs.writeFileSync("shots/report.json", JSON.stringify(report, null, 2));
const bad = report.filter((r) => r.overflow || r.errors.length || r.failed.length);
for (const r of report) console.log(`${r.width} ${r.page.padEnd(11)} scrollW ${r.scrollW} errors ${r.errors.length} failed ${r.failed.length}`);
if (bad.length) { console.log(JSON.stringify(bad, null, 2)); process.exit(1); }
console.log("shots ok");

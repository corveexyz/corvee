// athens home check: hero, push-in, hands, desk, race, full page, phone.
// node scripts/v3-shots.mjs   (native scroll in headless; Lenis only smooths wheel input)
import fs from "node:fs";
import { launch, SITE } from "./browser.mjs";

const out = "shots/athens";
fs.mkdirSync(out, { recursive: true });
const browser = await launch();
const errors = [];

async function run(page, tag) {
  page.on("pageerror", (e) => errors.push(`${tag}: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && errors.push(`${tag} console: ${m.text()}`));
  await page.goto(SITE + "/", { waitUntil: "load", timeout: 60000 });
  await page.mouse.move(500, 380).catch(() => {});
  await page.waitForTimeout(3000);
  await page.screenshot({ path: `${out}/${tag}-0-hero.png` });
  const y = await page.evaluate(() => {
    const at = (sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return r.top + scrollY + r.height / 2 - innerHeight / 2; };
    const a = document.querySelector("[data-athens]"); const top = a.offsetTop, len = a.offsetHeight - innerHeight; return { len, top, desk: at(".desk") };
  });
  const stops = [["1-push", y.top + y.len * .3], ["2-deep", y.top + y.len * .55], ["3-hands", y.top + y.len * .98], ["4-desk", y.desk]];
  for (const [name, pos] of stops) {
    await page.evaluate((v) => scrollTo(0, v), Math.round(pos));
    await page.waitForTimeout(900);
    await page.screenshot({ path: `${out}/${tag}-${name}.png` });
  }
  await page.evaluate(() => scrollTo(0, 0)); await page.waitForTimeout(500);
  await page.screenshot({ path: `${out}/${tag}-5-full.png`, fullPage: true });
  return page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
}

const desk = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const hDesk = await run(desk, "d");
const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const hPhone = await run(phone, "p");
await browser.close();
console.log(JSON.stringify({ errors, hscroll: { desk: hDesk, phone: hPhone } }, null, 1));

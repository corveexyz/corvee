// Side-by-side comparisons into shots/vs-nulith/ (local only, git-ignored: they contain third-party screenshots).
// Captures our frames live from a running npm start (1440x900, the same frame size as the refs).
// node scripts/compare.mjs
import fs from "node:fs";
import path from "node:path";
import { launch, SITE } from "./browser.mjs";

fs.mkdirSync("shots/vs-nulith", { recursive: true });
const browser = await launch();
const live = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await live.goto(SITE + "/", { waitUntil: "load" });
await live.waitForTimeout(4500);
await live.screenshot({ path: "shots/vs-nulith/_ours-hero.png" });
// process + the start of the finale, like the nulith process frame
await live.evaluate(() => document.getElementById("process-h").scrollIntoView({ block: "start" }));
await live.evaluate(() => window.scrollBy(0, -110));
await live.waitForTimeout(2500);
await live.evaluate(() => { document.documentElement.classList.remove("js"); });
await live.screenshot({ path: "shots/vs-nulith/_ours-process.png" });
await live.evaluate(() => document.getElementById("finale-h").scrollIntoView({ block: "center" }));
await live.waitForTimeout(3000);
await live.screenshot({ path: "shots/vs-nulith/_ours-finale.png" });

const pairs = [
  ["hero", "ref/hero-1440.jpg", "shots/vs-nulith/_ours-hero.png", "nulith.xyz hero (quality bar)", "Corvee hero"],
  ["process", "ref/process-1440.jpg", "shots/vs-nulith/_ours-process.png", "nulith.xyz process + globe finale", "Corvee process"],
  ["finale", "ref/process-1440.jpg", "shots/vs-nulith/_ours-finale.png", "nulith.xyz globe finale", "Corvee finale (particle field)"],
  ["layout-cosmic", "ref/design-v2-cosmic.jpg", "shots/home-1440.png", "V2 layout ref (cosmic)", "Corvee full home"],
];
const uri = (f) => `data:image/${path.extname(f) === ".png" ? "png" : "jpeg"};base64,${fs.readFileSync(f).toString("base64")}`;
const page = await browser.newPage({ viewport: { width: 2000, height: 1000 } });
for (const [name, a, b, la, lb] of pairs) {
  await page.setContent(`<body style="margin:0;background:#222;color:#ddd;font:14px sans-serif;display:flex;gap:16px;padding:16px;align-items:flex-start">
    <figure style="margin:0;flex:1"><figcaption>${la}</figcaption><img src="${uri(a)}" style="width:100%"></figure>
    <figure style="margin:0;flex:1"><figcaption>${lb}</figcaption><img src="${uri(b)}" style="width:100%"></figure></body>`);
  await page.waitForTimeout(300);
  await page.screenshot({ path: `shots/vs-nulith/${name}.png`, fullPage: true });
  console.log(`shots/vs-nulith/${name}.png`);
}
await browser.close();

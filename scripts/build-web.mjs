// web-src -> web/ (before launch) and web-launched/ (after the admin flips Launched).
// - partials: <!--#head title="..." desc="..." page="..."-->, <!--#nav-->, <!--#foot-->
// - launch gate: <!--pre-->...<!--/pre--> only in web/, <!--launched-->...<!--/launched--> only in web-launched/.
//   web/ must not contain the ticker; the build fails if it does.
// - copy guards: no em/en dashes, no banned words; the build fails on any.
// - JS: esbuild bundles web-src/js/*.js entries (three.js only inside the lazily imported hero chunk).
// node scripts/build-web.mjs
import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";

const SRC = "web-src";
const brand = JSON.parse(fs.readFileSync("brand.json", "utf8"));
const version = Date.now().toString(36);
const part = (n) => fs.readFileSync(path.join(SRC, "partials", n + ".html"), "utf8");
const BANNED = [/insurance/i, /\bWIB\b/, /indonesia/i, /\bNFA\b/, /not financial advice/i, /not affiliated/i, /dev buy/i, /\btax\b/i];

function render(html, launched) {
  html = html.replace(/<!--#head title="([^"]*)" desc="([^"]*)"(?: page="([^"]*)")?-->/, (_, title, desc, page) =>
    part("head").replaceAll("{{title}}", title).replaceAll("{{desc}}", desc).replaceAll("{{page}}", page || ""));
  html = html.replace("<!--#nav-->", part("nav")).replace("<!--#foot-->", part("foot"));
  html = launched
    ? html.replace(/<!--pre-->[\s\S]*?<!--\/pre-->/g, "").replace(/<!--\/?launched-->/g, "")
    : html.replace(/<!--launched-->[\s\S]*?<!--\/launched-->/g, "").replace(/<!--\/?pre-->/g, "");
  return html
    .replaceAll("{{v}}", version + (launched ? "-l" : "")) // distinct URLs: a cached pre-launch bundle never serves the launched page
    .replaceAll("{{x_url}}", `https://x.com/${brand.x}`)
    .replaceAll("{{gh_url}}", brand.github)
    .replaceAll("{{tagline}}", brand.tagline)
    .replaceAll("{{pq_line}}", brand.pq_line);
}

function check(file, html, launched) {
  const text = html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<style[\s\S]*?<\/style>/g, "");
  if (/[–—]/.test(text)) throw new Error(`${file}: em/en dash`);
  for (const re of BANNED) if (re.test(text.replace(/<[^>]+>/g, " "))) throw new Error(`${file}: banned copy ${re}`);
  if (!launched && /\$CORVEE|>CORVEE</.test(html)) throw new Error(`${file}: ticker leaked into the pre-launch build`);
}

// build into <dir>.next, then swap, so a running server never serves a half-built or deleted site
for (const [dest, launched] of [["web", false], ["web-launched", true]]) {
  const out = dest + ".next";
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(path.join(out, "assets"), { recursive: true });
  for (const f of fs.readdirSync(SRC).filter((f) => f.endsWith(".html"))) {
    const html = render(fs.readFileSync(path.join(SRC, f), "utf8"), launched);
    check(`${dest}/${f}`, html, launched);
    fs.writeFileSync(path.join(out, f), html);
  }
  for (const dir of ["fonts", "art"]) if (fs.existsSync(path.join(SRC, dir))) fs.cpSync(path.join(SRC, dir), path.join(out, dir), { recursive: true });
  fs.copyFileSync(path.join(SRC, "css", "site.css"), path.join(out, "assets", "site.css"));
  for (const f of ["robots.txt", "favicon.svg"]) if (fs.existsSync(path.join(SRC, f))) fs.copyFileSync(path.join(SRC, f), path.join(out, f));
  await build({
    entryPoints: fs.readdirSync(path.join(SRC, "js")).filter((f) => /^page-.*\.js$/.test(f)).map((f) => path.join(SRC, "js", f)),
    bundle: true, splitting: true, format: "esm", minify: true, target: "es2022", outdir: path.join(out, "assets"),
    chunkNames: "c-[name]-[hash]", entryNames: "[name]", legalComments: "none", logLevel: "warning",
    define: { __LAUNCHED__: String(launched) },
  });
  fs.rmSync(dest + ".old", { recursive: true, force: true });
  if (fs.existsSync(dest)) fs.renameSync(dest, dest + ".old");
  fs.renameSync(out, dest);
  fs.rmSync(dest + ".old", { recursive: true, force: true });
}
console.log(`built web/ and web-launched/ (${version})`);

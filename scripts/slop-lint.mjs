// Runs the web-craft slop-lint on every built page with assets/site.css inlined (the linter reads only inline
// <style>, the browser gets the same CSS from /assets/site.css). node scripts/slop-lint.mjs [path/to/slop-lint.cjs]
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const lint = process.argv[2] || path.join(os.homedir(), ".claude", "skills", "web-craft", "slop-lint.cjs");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "corvee-lint-"));
const css = fs.readFileSync("web/assets/site.css", "utf8");
const files = fs.readdirSync("web").filter((f) => f.endsWith(".html")).map((f) => {
  const out = path.join(tmp, f);
  fs.writeFileSync(out, fs.readFileSync(path.join("web", f), "utf8").replace(/<link rel="stylesheet"[^>]*>/, `<style>${css}</style>`));
  return out;
});
const r = spawnSync(process.execPath, [lint, ...files], { encoding: "utf8" });
process.stdout.write((r.stdout + r.stderr).replaceAll(tmp + path.sep, "web/"));
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(r.status ?? 1);

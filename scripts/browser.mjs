// Shared headless Chromium launcher for stills, shots and the click-through (playwright-core, no bundled browser).
// Uses CHROME_PATH, else the newest Playwright-installed Chromium under %LOCALAPPDATA%/ms-playwright.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const base = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), ".cache"), "ms-playwright");
  const dirs = fs.existsSync(base) ? fs.readdirSync(base).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse() : [];
  for (const d of dirs) {
    for (const rel of ["chrome-win64/chrome.exe", "chrome-win/chrome.exe", "chrome-linux64/chrome", "chrome-linux/chrome"]) {
      const p = path.join(base, d, rel);
      if (fs.existsSync(p)) return p;
    }
  }
  throw new Error("no Chromium found: set CHROME_PATH or run npx playwright install chromium");
}

export const SITE = process.env.SITE_URL || "http://127.0.0.1:5510";

export function launch() {
  return chromium.launch({
    executablePath: findChrome(),
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
  });
}

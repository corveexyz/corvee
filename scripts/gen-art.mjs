// Generates the night scenes in web-src/art/ with Gemini image generation (same call as the image-gen skill), keeps
// the raw PNGs in art-src/ (git-ignored) and writes compressed webp (< 250 KB) for the site. Prompts live in ART.md
// too. Key: GEMINI_API_KEY or ~/.gemini_key (never printed). node scripts/gen-art.mjs [name ...] [--n 2]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";

export const SCENES = {
  hero: {
    aspect: "16:9",
    width: 1920,
    prompt:
      "Cinematic surreal night photograph, wide shot, 16:9. A lone humanoid robot seen from behind, small, standing in the lower centre of the frame on a dark grassy ridge, head tilted up. Its head dissolves into a rising stream of glowing warm gold and a few lime-green particles that drift upward and turn into a constellation of small glowing nodes linked by faint thin lines high in the sky. A band of dark, heavy storm clouds crosses the upper third of the frame and leaves the very top dark. Deep night-blue sky (#1b2a4a) full of fine stars, deep blacks, high contrast, subtle film grain, photoreal, no text, no logos, no people.",
  },
  race: {
    aspect: "16:9",
    width: 1920,
    prompt:
      "Cinematic surreal night photograph, ultra wide, 16:9. A vast dark valley between two steep black canyon walls at night. A river of tiny warm gold light points flows along the valley floor toward the far horizon, where two small bright lights race side by side. Above, a deep blue starry sky with a faint galaxy band. Very dark foreground with empty black space in the lower left third. Photoreal, deep blacks, film grain, no people, no text, no logos.",
  },
  garden: {
    aspect: "4:3",
    width: 1400,
    prompt:
      "Cinematic night photograph, 4:3. A precise machined dark graphite drum mechanism with a ring of escapement teeth, half hidden among wild night flowers and tall grass, a single small lime-green signal light glowing inside the drum, warm gold glow catching the petals and the metal edges, pure black background, shallow depth of field, macro lens, photoreal, quiet and still, no text, no logos.",
  },
  field: {
    aspect: "16:9",
    width: 1920,
    prompt:
      "Cinematic surreal night photograph, wide, 16:9. A dark field of tall grass under a huge night sky. Thousands of tiny warm gold sparks rise from the grass and stream upward toward a scattered constellation of bright points in the deep navy sky. The horizon sits low, in the bottom fifth of the frame; the centre of the sky is calm and dark so text can sit there. Photoreal, deep blacks, film grain, no people, no text, no logos.",
  },
};

function key() {
  if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY;
  const f = path.join(os.homedir(), ".gemini_key");
  if (fs.existsSync(f)) return fs.readFileSync(f, "utf8").trim();
  throw new Error("no Gemini key: set GEMINI_API_KEY or ~/.gemini_key");
}

/** Free fallback (Pollinations "sana", 1 image per ~45 s per IP, flaky): used when Gemini is out of quota. */
async function pollinations(prompt, aspect) {
  const [w, h] = aspect.split(":").map(Number);
  const W = 1280;
  const q = new URLSearchParams({ width: String(W), height: String(Math.round((W * h) / w)), model: "sana", nologo: "true", seed: String(1 + Math.floor(Math.random() * 1e6)) });
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(`https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?${q}`, { signal: AbortSignal.timeout(240_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      if (attempt >= 3) throw e;
      console.log(`  pollinations: ${String(e.message).slice(0, 80)}, retry in 46 s`);
      await new Promise((t) => setTimeout(t, 46_000));
    }
  }
}

async function generate(prompt, aspect) {
  if (process.env.ART_PROVIDER === "pollinations") return pollinations(prompt, aspect);
  const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent", {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": key() },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseModalities: ["IMAGE", "TEXT"], imageConfig: { aspectRatio: aspect } } }),
    signal: AbortSignal.timeout(180_000),
  });
  const j = await res.json();
  for (const c of j.candidates || []) for (const p of c.content?.parts || []) {
    const inl = p.inlineData || p.inline_data;
    if (inl) return Buffer.from(inl.data, "base64");
  }
  throw new Error("no image returned: " + JSON.stringify(j).slice(0, 300));
}

/** Compress to webp under the byte budget, lowering quality step by step. */
export async function toWebp(buf, width, out, maxBytes = 250_000) {
  for (let q = 80; q >= 40; q -= 8) {
    const w = await sharp(buf).resize({ width, withoutEnlargement: false }).webp({ quality: q, effort: 6 }).toBuffer();
    if (w.length <= maxBytes || q <= 40) {
      fs.writeFileSync(out, w);
      return { bytes: w.length, quality: q };
    }
  }
}

const args = process.argv.slice(2);
const nIdx = args.indexOf("--n");
const n = nIdx >= 0 ? Number(args[nIdx + 1]) : 1;
const names = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--n");
fs.mkdirSync("art-src", { recursive: true });
fs.mkdirSync("web-src/art", { recursive: true });
for (const name of names.length ? names : Object.keys(SCENES)) {
  const s = SCENES[name];
  for (let i = 1; i <= n; i++) {
    const png = await generate(s.prompt, s.aspect);
    const raw = path.join("art-src", `${name}-${i}.png`);
    fs.writeFileSync(raw, png);
    const meta = await sharp(png).metadata();
    console.log(`${raw} ${meta.width}x${meta.height}`);
  }
}
// pick: art-src/<name>-<k>.png -> web-src/art/<name>.webp (node scripts/gen-art.mjs --pick hero=2 race=1 ...)

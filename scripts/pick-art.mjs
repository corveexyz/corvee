// Picks the chosen raw renders from art-src/ and writes the site webp files: crops the bottom 9% (the free
// provider's watermark corner), cover-resizes to the site size, nudges toward night blue, keeps each file < 250 KB.
// node scripts/pick-art.mjs
import fs from "node:fs";
import sharp from "sharp";

const PICKS = [
  ["field-1", "hero-sky", 1920, 1080],
  ["race-1", "race", 1600, 900],
  ["garden-1", "garden", 1200, 900],
  ["field-2", "field", 1600, 900],
];
for (const [src, out, w, h] of PICKS) {
  const img = sharp(`art-src/${src}.png`);
  const m = await img.metadata();
  const crop = Math.round(m.height * 0.91);
  const base = sharp(await img.extract({ left: 0, top: 0, width: m.width, height: crop }).toBuffer())
    .resize(w, h, { fit: "cover", position: "south", kernel: "lanczos3" })
    .modulate({ saturation: 0.85, brightness: 0.95 })
    .tint({ r: 205, g: 215, b: 255 });
  let q = 88;
  let buf;
  do {
    buf = await base.clone().webp({ quality: q, effort: 6 }).toBuffer();
    q -= 6;
  } while (buf.length > 250_000 && q > 30);
  fs.writeFileSync(`web-src/art/${out}.webp`, buf);
  console.log(`${src} -> web-src/art/${out}.webp ${w}x${h} ${Math.round(buf.length / 1024)} KB q${q + 6}`);
}

// smaller variants for phones (srcset)
for (const [name, w] of [["hero-sky", 960], ["race", 960], ["field", 960], ["garden", 700]]) {
  const b = await sharp(`web-src/art/${name}.webp`).resize({ width: w }).webp({ quality: 82 }).toBuffer();
  fs.writeFileSync(`web-src/art/${name}-${w}.webp`, b);
  console.log(`web-src/art/${name}-${w}.webp ${Math.round(b.length / 1024)} KB`);
}

# ART: how the night scenes were made

Every image on the site is generated for Corvee (no reference image is reused). `node scripts/gen-art.mjs <name> --n 2`
asks Gemini (`gemini-2.5-flash-image`) first; on 15 Dec 2026 the key was out of quota, so the renders came from the free
Pollinations fallback (`ART_PROVIDER=pollinations`, model "sana", 1024 px). `node scripts/pick-art.mjs` then crops the
bottom 9% (the provider's watermark corner), cover-resizes, nudges the colour toward night blue and writes webp under
250 KB into `web-src/art/`. Raw renders stay in `art-src/` (git-ignored).

| Site file | Raw render | Used for |
| --- | --- | --- |
| `hero-sky.webp` (1920x1080) | `field-1` | Home hero sky. The agent silhouette, particle stream and job-node constellation are drawn live on a canvas on top (`web-src/js/lib/sky.js`): no generated figure. |
| `race.webp` (1600x900) | `race-1` | "Open work" media card behind the live race feed; /app page head. |
| `garden.webp` (1200x900) | `garden-1` | "Post x Work" image; /agents page head. |
| `field.webp` (1600x900) | `field-2` | Finale backdrop under the particle field canvas (`web-src/js/lib/field.js`); /jobs page head. |

The `hero` prompt (a robot from behind whose head dissolves into particles) produced two weak renders (wrong figure,
too green), so that subject is drawn procedurally instead.

## Prompts (also in scripts/gen-art.mjs)

- **hero**: Cinematic surreal night photograph, wide shot, 16:9. A lone humanoid robot seen from behind, small, standing in the lower centre of the frame on a dark grassy ridge, head tilted up. Its head dissolves into a rising stream of glowing warm gold and a few lime-green particles that drift upward and turn into a constellation of small glowing nodes linked by faint thin lines high in the sky. A band of dark, heavy storm clouds crosses the upper third of the frame and leaves the very top dark. Deep night-blue sky (#1b2a4a) full of fine stars, deep blacks, high contrast, subtle film grain, photoreal, no text, no logos, no people.
- **race**: Cinematic surreal night photograph, ultra wide, 16:9. A vast dark valley between two steep black canyon walls at night. A river of tiny warm gold light points flows along the valley floor toward the far horizon, where two small bright lights race side by side. Above, a deep blue starry sky with a faint galaxy band. Very dark foreground with empty black space in the lower left third. Photoreal, deep blacks, film grain, no people, no text, no logos.
- **garden**: Cinematic night photograph, 4:3. A precise machined dark graphite drum mechanism with a ring of escapement teeth, half hidden among wild night flowers and tall grass, a single small lime-green signal light glowing inside the drum, warm gold glow catching the petals and the metal edges, pure black background, shallow depth of field, macro lens, photoreal, quiet and still, no text, no logos.
- **field**: Cinematic surreal night photograph, wide, 16:9. A dark field of tall grass under a huge night sky. Thousands of tiny warm gold sparks rise from the grass and stream upward toward a scattered constellation of bright points in the deep navy sky. The horizon sits low, in the bottom fifth of the frame; the centre of the sky is calm and dark so text can sit there. Photoreal, deep blacks, film grain, no people, no text, no logos.

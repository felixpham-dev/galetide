# GALETIDE — One Wave

One button, one storm swell. Hold to tuck into the wave, release to pop off the crest, stay ahead of the closeout wall. No assets, no backend, no accounts — a static Three.js site, free on Cloudflare Pages.

**Live:** https://galetide.pages.dev

## Play — One Wave (default)

- **Hold Space / mouse / touch** — tuck into the face: builds speed and pocket multiplier, stores pop charge
- **Release** — pop off the surf: use charge to launch over white water and through high rings
- **R** — instant restart · **Space / Enter** — start / ride again

How it works:

- Every day has its own **daily swell** (`?seed=YYYY-MM-DD`); the same seed always reproduces the same ocean.
- **Tuck on the downslope** to accelerate and charge; tucking uphill bogs you down and bleeds speed.
- **Pocket** rides build a multiplier up to **x5.0** — it decays while you are in the air or coasting.
- **Buoys** (cyan, on the water) and **high rings** (amber, in the air) add score and push the closeout wall back. High rings only collect if you pop high enough.
- The **closeout wall** behind you keeps accelerating. When the gap hits zero you are swallowed; a hard landing is a wipeout. Either way, results come with **Save Postcard** (PNG) and **Copy Link** (`?seed=...#s=score`).
- Best score is saved locally per swell.

### Legacy mode

The earlier 12-gate **Storm Race** is still available at [`race.html`](https://galetide.pages.dev/race.html) or by opening `?mode=race`. It has 12 gates (standard / narrow / amber crest gates), rock hazards with beacons, boost, extreme SURGE, combo, rival ghost and split deltas — see git history through commit `6d005d9` for its controls.

## Develop

```bash
npm install
npm run dev       # local dev server
npm run check     # assert-based sim self-check (waves, boat, course, ghost, surf)
npm run build     # tsc --noEmit && vite build → dist/ (index.html + race.html)
```

## Deploy (Cloudflare Pages, free tier)

```bash
npm run build
npx wrangler@4 pages deploy dist --project-name galetide --branch main
```

## Stack

- Vite + TypeScript (strict) + three.js 0.187, classic `WebGLRenderer` + WebGL2 GLSL
- 6-wave Gerstner sum shared between vertex shader and CPU physics sampler; `makeOneWaveSet` adds a dominant swell rolling in from ahead for One Wave
- Fixed 60 Hz sim: `src/sim/surf.ts` (One Wave tuck/pop/pocket/closeout) and `src/sim/boat.ts`/`course.ts`/`hazards.ts`/`par.ts` (legacy Storm Race)
- Procedural sky/storm, closeout wall shader, rain, splash/wake particles, lightning, WebAudio (no files)
- Quantized transform-sample ghosts (10 Hz, int16, deflate-raw) in `localStorage` and URL `#g=` (legacy race)

## License

ISC (to be finalized — check before public release).

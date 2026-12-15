# GALETIDE — Storm Race

A 60–90 second storm boat-racing game on a procedural Gerstner ocean. No assets, no backend, no accounts — one static Three.js bundle, free on Cloudflare Pages.

**Live:** https://galetide.pages.dev

## Play

- **A / D** or **← / →** — steer
- **Shift / W / ↑** — boost (drains the boost bar; clean air refills it)
- **R** — restart run · **Enter / Space** — start / race again

Ride the swell, launch off crests, and thread all 12 gates before the storm peaks.

- **Amber crest gates** (3 per course) only count if you fly through the hoop high above the water; white rings are standard, small white rings are narrow.
- Landing on the **downhill face** of a wave gives a **PERFECT LANDING** bonus; landing uphill costs speed.
- A **rival ghost** always races beside you (your best, a friend's shared ghost, or a par run) with live split deltas at every gate.
- Three scripted storm beats: **SQUALL LINE**, **ROGUE SET**, **TEMPEST**.
- Your best run is saved locally; **Copy Ghost Link** shares a seed + compressed ghost in the URL fragment so friends can race you.

## Develop

```bash
npm install
npm run dev       # local dev server
npm run check     # assert-based sim self-check (waves, boat, course, ghost)
npm run build     # tsc --noEmit && vite build → dist/
```

## Deploy (Cloudflare Pages, free tier)

First time:

```bash
npm run build
npx wrangler@4 pages project create galetide --force
npx wrangler@4 pages deploy dist --project-name galetide --branch main
```

The subdomain `galetide.pages.dev` was unclaimed at project creation; if Cloudflare appends a suffix, the assigned URL is printed by the deploy command.

## Stack

- Vite + TypeScript (strict) + three.js 0.187, classic `WebGLRenderer` + WebGL2 GLSL
- 6-wave Gerstner sum shared between vertex shader and CPU physics sampler
- Fixed 60 Hz arcade boat sim (4 hull probes + spring-damper buoyancy, planing, air, wipeout)
- Procedural sky/storm, rain, splash particles, lightning, WebAudio (no files)
- Quantized transform-sample ghosts (10 Hz, int16, deflate-raw) in `localStorage` and URL `#g=`

## License

ISC (to be finalized — check before public release).

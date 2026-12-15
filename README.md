# GALETIDE — Storm Race

A 60–90 second storm boat-racing game on a procedural Gerstner ocean. No assets, no backend, no accounts — one static Three.js bundle, free on Cloudflare Pages.

**Live:** https://galetide.pages.dev

## Play

- **W / ↑** — throttle · **S / ↓** — brake
- **A / D** or **← / →** — steer
- **Shift** — boost (drains the boost bar; clean air refills it)
- **Space** — extreme boost (needs a full SURGE meter)
- **R** — restart run · **Enter** — start / race again

Ride the swell, launch off crests, and thread all 12 gates before the storm peaks.

- **Rock hazards**: dark sea stacks with blinking amber beacons and foam rings sit on the racing line and beside turns. Hitting one at hull height is a **ROCK STRIKE** wipeout; jump above its top to clear it. Passing close without hitting earns a **CLOSE CALL** bonus and combo.
- **Amber crest gates** (3 per course) only count if you fly through the hoop high above the water; white rings are standard, small white rings are narrow.
- **Perfect launch**: tap boost within a beat of leaving a crest for a speed/height pop and surge charge.
- **Carve**: steering with the downhill wave slope keeps speed; steering against it bleeds speed. Braking scrubs speed hard.
- Landing on the **downhill face** of a wave gives a **PERFECT LANDING** bonus; landing uphill costs speed.
- **Combo** multiplier (up to x3.0) grows with airtime, perfect landings, tight gate lines and crest gates; it decays if you coast and resets on a missed gate or wipeout.
- **SURGE**: charges from air, tight lines, gates and time. At 100% press **Space** for 2.6 s of extreme boost (top speed, FOV punch, cyan thruster glow).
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

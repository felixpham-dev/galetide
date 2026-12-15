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

### Broadside Duel

Mode at `/duel` (multi-page `duel.html`): 1v1 sailing duel against an AI ship in a storm arena. Procedural tall ships with billowing sails, rigging, lanterns, storm VFX, cannon broadsides, damage smoke/fire and sinking.

- **W / S** — throttle target 0–100% · **A / D** — rudder (left / right)
- **Space / click** — fire the loaded broadside that bears (target 60–120° off the bow, 25–150 m)
- **R** — instant restart · **Esc** — pause
- Hold a broadside on the enemy to fire; turn bow-on while reloading to deny theirs. 100 hull, 6 damage per ball, 4 guns/side, 5 s reload. First to sink the other wins.
- Greybox go/kill gate (day 5) still needs a human playtest — see `docs/PIRATE_PIVOT.md` §8.

### Legacy mode

The earlier 12-gate **Storm Race** is still available at [`race.html`](https://galetide.pages.dev/race.html) or by opening `?mode=race`. It has 12 gates (standard / narrow / amber crest gates), rock hazards with beacons, boost, extreme SURGE, combo, rival ghost and split deltas — see git history through commit `6d005d9` for its controls.

## Develop

```bash
npm install
npm run dev       # local dev server
npm run check     # assert-based sim self-check (waves, boat, course, ghost, surf, duel)
npm run build     # tsc --noEmit && vite build → dist/ (index.html + race.html + duel.html)
```

## Deploy (Cloudflare Pages, free tier)

```bash
npm run build
npx wrangler@4 pages deploy dist --project-name galetide --branch main
```

## Stack

- Vite + TypeScript (strict) + three.js 0.187, classic `WebGLRenderer` + WebGL2 GLSL
- 6-wave Gerstner sum shared between vertex shader and CPU physics sampler; `makeOneWaveSet` adds a dominant swell rolling in from ahead for One Wave; `makeDuelWaveSet` uses longer swell for 35 m tall ships
- Fixed 60 Hz sim: `src/sim/surf.ts` (One Wave), `src/sim/duel.ts` (Broadside Duel: kinematic sailing, broadside arc/lead/shells, damage/sink, AI FSM) and `src/sim/boat.ts`/`course.ts`/`hazards.ts`/`par.ts` (legacy Storm Race)
- Procedural tall ships (`src/render/ship.ts`, `textures.ts`), pooled instanced-billboard FX (`src/render/fx.ts`), gameplay-neutral bloom (`src/render/postfx.ts`), sky/storm, ocean foam/SSS, storm wall, rain/lightning, WebAudio synth (no asset files)
- `?low=1` on `/duel` forces the low-quality path (no bloom, reduced particles)
- Quantized transform-sample ghosts (10 Hz, int16, deflate-raw) in `localStorage` and URL `#g=` (legacy race)

## License

ISC (to be finalized — check before public release).

# GALETIDE — Broadside Duel

Sail a tall ship in a storm and out-gun your rival. No assets, no backend, no accounts — a static Three.js site, free on Cloudflare Pages.

**Live:** https://galetide.pages.dev (root redirects to `/duel`)

## Play — Broadside Duel (default `/` → `/duel`)

The root URL opens Broadside Duel. Legacy **One Wave** moved to `/onewave` (off the default route).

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

### Broadside Duel (`/duel`)

`/duel` (multi-page `duel.html`): a single 1v1 sailing duel against the default AI ship in a storm arena. Procedural tall ships with billowing sails, rigging, lanterns, storm VFX, cannon broadsides, damage smoke/fire and sinking. **Casual assist is on by default**; `/run` always uses Standard.

- **W / S** or **↑/↓** — throttle target 0–100% · **A / D** or **←/→** — steer (left = LEFT GUNS / port, right = RIGHT GUNS / starboard)
- **Tap Space / click** — fire the loaded broadside that bears (target 60–120° off the bow, 25–150 m)
- **Hold Space / click ≥ 0.45 s, then release** — double-shot: 8 shells × 5 damage, wider spread, 7.5 s reload
- **Q / E** — look around · **C** — cycle camera (Chase / Wide / Tactical) · **V** — recenter · **Z / X** — zoom
- **R** — instant restart · **Esc** — pause (Pause + Help/Settings card; shorter/skipped transition pacing)
- **Casual assist** — auto-sail cruise (W boost · S brake · release = cruise), faster handling and a wider left/right gun arc. Switch to Standard manual throttle/rudder with `CASUAL ASSIST` in Pause.
- **First-visit Practice** — the first duel is a practice run against a Rookie AI with no arena hazards, a grace period and contextual coach hints; skip it with `SKIP PRACTICE` in Pause.
- Hold a broadside on the enemy to fire; turn bow-on while reloading to deny theirs. 100 hull, 6 damage per ball, 4 guns/side, 5 s reload. First to sink the other wins. Broadside HUD boxes are labelled **LEFT GUNS** / **RIGHT GUNS** and show state strings such as `TURN LEFT 12°`, `3.2s` (reload) or `FIRE`; the enemy marker pill auto-sizes for guidance like `TURN LEFT 12°`, `FIRE [SPACE]`, `TOO FAR` or `ENEMY · 80m`. The footer lists `A/D steer · W/S speed · SPACE / click fire · HOLD = double · C camera`.
- **Rake shot** — a hit along the target's bow/stern axis deals 9 damage instead of 6 (beats bow/stern spheres).
- **Low-Hull Tempest** — shows when either ship is low: ≤ 30 hull, or ≤ 30% for small hulls such as Cinder's 28; a low enemy reloads 24% faster.
- **Arena hazards** — each match seeds 4 reef clusters (radius 5–8 m) that block ship movement and shells: hitting one costs 15 hull, halves speed and triggers a 1.2 s cooldown, while shells below the rock top are destroyed on impact. Two telegraphed lightning strikes (2.8 s ring + beam + rising tone, radius 12 m, centred on the target's current position — player first, then enemy) deal 20 hull damage and add +2 s to both reload batteries; move clear before the strike. AI avoids telegraphs and reefs and holds fire when a reef blocks its line.
- **Pause / Help & Settings** — `QUALITY` Auto / High / Med / Low, `MOTION` Auto / Reduce / Full (Reduce mirrors the `prefers-reduced-motion`/`data-motion='reduce'` path), `SHAKE` Off / Low / Full, a `SOUND` volume slider (0–100) and the full control reference (mouse / left click fires only; it does not steer or aim).
- **Daily Duel** — `/duel` defaults to today's UTC seed `YYYYMMDD` (same as `?seed=YYYYMMDD`; any numeric seed works for free play). Standard and Casual keep separate daily buckets (`CASUAL DAILY` for assisted runs): the first completed attempt of the day counts toward that mode's local daily best and streak; later replays that day are practice only. The top tag shows `DAILY DUEL · YYYY-MM-DD · STREAK N`, `CASUAL DAILY · YYYY-MM-DD · STREAK N` or `BROADSIDE DUEL · SEED N · CASUAL`.
- **Ghost Challenge v2** — **Copy Challenge Link** copies a versioned URL hash with the seed, your result and your 5 Hz recorded path (`#v=2...`; `a=1` marks a Casual/assisted run). Cross-mode Standard vs Casual comparisons are unranked; older `#v=1...` links are still accepted. Opening a link replays your run as a ghost to beat; if the path is too long or the version is incompatible, the link falls back to seed + result only.
- **Save Poster** — downloads a WANTED / LAST BROADSIDE PNG of the result.

### Storm Run (`/run`)

`/run` (multi-page `run.html`): a 3-fight ladder with the same sailing and broadside controls (always Standard mode, with the same camera keys, LEFT/RIGHT GUNS labels and Pause quality/motion/shake/sound settings), arena hazards (reefs + lightning, with a fresh seeded reef layout each stage), against three AI archetypes:

1. **Cinder** (`Redhowl`) — a 28-hull powder ship with no guns that closes to within 30 m and lights a 2.5 s fuse (35 m blast, 35 damage), slowing while it burns; sink her first or clear the blast radius.
2. **Long Tom** — a long-range mortar ketch whose guns cannot reach inside 100 m; close in and fight her up close.
3. **Barnacle** — a slow, heavily armoured ironclad (160 hull) with hard-hitting, slow-reloading broadsides; hit her during the reload and rake her decks.

Between fights, repair **+25 hull** (capped at 100) or choose one refit (refits persist for the rest of the run):

- **Quick Powder** — reload −15%
- **Plated Hull** — first hit taken in a duel takes −50% damage
- **Sharp Helm** — turn rate +25%

Losing ends the run. **R** retries the current fight while sailing/counting down, is ignored once sinking or at the refit screen, and starts a new run from the result screen. Local best (most fights cleared out of 3) and win streak (consecutive completed runs) are saved in `localStorage`. Stage transitions use the shorter/skipped pacing pass, and `/run` never offers Casual assist or practice skip.

### Legacy modes

The earlier 12-gate **Storm Race** is still available at [`race.html`](https://galetide.pages.dev/race.html). It has 12 gates (standard / narrow / amber crest gates), rock hazards with beacons, boost, extreme SURGE, combo, rival ghost and split deltas — see git history through commit `6d005d9` for its controls. Legacy **One Wave** is kept off the default route at `/onewave`; its controls are below.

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

## Develop

```bash
npm install
npm run dev       # local dev server
npm run check     # assert-based sim self-check (waves, boat, course, ghost, surf, duel)
npm run build     # tsc --noEmit && vite build → dist/ (index.html redirect + onewave.html + race.html + duel.html + run.html)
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
- `?low=1` forces the low-quality path (no bloom, reduced particles); `?debug=1` exposes `window.__galetideDebug` snapshot/perf hooks
- Quantized transform-sample ghosts (10 Hz, int16, deflate-raw) in `localStorage` and URL `#g=` (legacy race)

## License

ISC (to be finalized — check before public release).

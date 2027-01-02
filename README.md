# GALETIDE — Broadside Duel

Sail a tall ship in a storm and out-gun your rival. Solo modes are a static Three.js site, no external assets, no accounts, free on Cloudflare Pages. Broadside Quick Match (`/quick`), linked from the Main Menu, adds a 1v1 relay on Cloudflare Workers + Durable Objects, also within the $0 free tier.

**Live:** https://galetide.pages.dev (root opens the Main Menu)

## Play — Main Menu, Broadside Duel & Storm Run

The root URL opens the Main Menu: **Broadside Duel** (`/duel`), a **Quick Match** (`/quick`) card, and **Storm Run** (`/run`) under **More ways to play**. When the Quick Match Worker is reachable (build-time `VITE_NET_BASE`), a **Today on the water** panel shows anonymous live 1v1 totals: plays left today, duels started today, players sailing now, players waiting to match, fastest 1v1 win today (if any) and the 00:00 UTC reset. It updates every 30 s while the tab is visible, totals are cached up to 10 s and active-player rows expire after 150 s, and it hides itself on build without Worker config, mode off, timeout or error; the rest of the menu and solo modes never depend on it. The gear button opens Settings (sound volume/mute, quality, motion, shake, controls reference and privacy); settings are stored in the same `galetide.duel.*` keys solo uses and apply to `/duel` and `/run`; `/quick` reads the quality, motion, sound and mute preferences read-only (it never writes them). Phones and tablets load the game directly — `/duel` and `/run` are touch-first on coarse/touch devices (rotate to landscape to play), while desktop keeps keyboard + mouse. If WebGL2 or game boot fails, the page falls back to `/mobile` with a reason and a safe retry link back to the original `/duel`/`/run`/`/quick` URL. The site is also a PWA-lite installable app (manifest + self-generated icons, no service worker).

### Touch controls (phones / tablets)

- **Steer** — hold ◀ / ▶ on the left (both = straight) · **Throttle** — drag the slider (Standard) or hold BOOST / BRAKE on the right near FIRE (Casual; `/duel` defaults to Casual, `/run` is Standard)
- **Fire** — tap FIRE · hold 0.45 s, then release for a double-shot
- **Top bar** — PAUSE · CAM cycles Chase / Wide / Tactical · ⟲ chases · RESTART twice to confirm
- **Pause / Help** — shows the touch control reference; rotate to landscape to play, and in solo modes the fight auto-pauses if you leave or turn upright (Quick Match has no pause)
- **First-visit coaching** — `/duel` starts with Practice and an on-screen coach; `/run` shows a first-run touch coach (same `galetide.duel.onboarded.v1` flag). Results show `Tap SAIL AGAIN above to sail again.`

### URL flags & fallback

- `?desktop=1` is a legacy snapshot/debug flag only: it no longer gates entry or changes touch/quality; phones no longer need it.
- `?low=1` forces the low-quality path (no bloom, reduced particles).
- `/mobile?reason=webgl2|load|init&retry=...` is the static fallback page: one inline script, no game bundle, copy per reason, and a sanitized same-origin retry back to `/duel`, `/run` or `/quick` preserving query + hash. Opening `/mobile` directly shows generic WebGL2 guidance. Boot falls back on missing WebGL2, failed module import, or init errors.

### Broadside Duel (`/duel`)

`/duel` (multi-page `duel.html`): a single 1v1 sailing duel against the default AI ship in a storm arena. Procedural tall ships with billowing sails, rigging, lanterns, storm VFX, cannon broadsides, damage smoke/fire and sinking. **Casual assist is on by default**; `/run` always uses Standard.

- **W / S** or **↑/↓** — throttle target 0–100% · **A / D** or **←/→** — steer (left = LEFT GUNS / port, right = RIGHT GUNS / starboard)
- **Tap Space / F / click** — fire the loaded broadside that bears (target 60–120° off the bow, 25–150 m)
- **Hold Space / F / click ≥ 0.45 s, then release** — double-shot: 8 shells × 5 damage, wider spread, 7.5 s reload. The hold bar only shows `DOUBLE READY — RELEASE` when a loaded side actually bears and is in range; otherwise it tells you `RELOADING`, `TURN TO AIM`, `TOO CLOSE` or `TOO FAR` and a failed release toasts the reason
- **Q / E** — look around · **C** — cycle camera (Chase / Wide / Tactical) · **V** — recenter · **Z / X** — zoom
- **R** — instant restart · **Esc** — pause (Pause + Help/Settings card; shorter/skipped transition pacing)
- **Casual assist** — auto-sail cruise (W boost · S brake · release = cruise), faster handling and a wider left/right gun arc. Switch to Standard manual throttle/rudder with `CASUAL ASSIST` in Pause.
- **First-visit Practice** — the first duel is a practice run against a Rookie AI with no arena hazards, a grace period and contextual coach hints (touch-specific lines on phones/tablets); skip it with `SKIP PRACTICE` in Pause.
- Hold a broadside on the enemy to fire; turn bow-on while reloading to deny theirs. 100 hull, 6 damage per ball, 4 guns/side, 5 s reload. First to sink the other wins. Broadside HUD boxes are labelled **LEFT GUNS** / **RIGHT GUNS** and show state strings such as `TURN LEFT 12°`, `3.2s` (reload) or `FIRE`; the enemy marker pill auto-sizes for guidance like `TURN LEFT 12°`, `FIRE [SPACE]`, `TOO FAR` or `ENEMY · 80m`. The footer lists `A/D steer · W/S speed · SPACE / F / click fire · HOLD = double · C camera`.
- **Rake shot** — a hit along the target's bow/stern axis deals 9 damage instead of 6 (beats bow/stern spheres).
- **Low-Hull Tempest** — shows when either ship is low: ≤ 30 hull, or ≤ 30% for small hulls such as Cinder's 28; a low enemy reloads 24% faster.
- **Arena hazards** — each match seeds 4 reef clusters (radius 5–8 m) that block ship movement and shells: hitting one costs 15 hull, halves speed and triggers a 1.2 s cooldown, while shells below the rock top are destroyed on impact. Two telegraphed lightning strikes (2.8 s ring + beam + rising tone, radius 12 m, centred on the target's current position — player first, then enemy) deal 20 hull damage and add +2 s to both reload batteries; move clear before the strike. AI avoids telegraphs and reefs and holds fire when a reef blocks its line.
- **Pause / Help & Settings** — `QUALITY` Auto / High / Med / Low, `MOTION` Auto / Reduce / Full (Reduce mirrors the `prefers-reduced-motion`/`data-motion='reduce'` path), `SHAKE` Off / Low / Full, a `SOUND` volume slider (0–100) and the full control reference; on touch devices (phones/tablets/touchscreens) the card swaps to the touch reference (steer ◀/▶ left, throttle slider or BOOST/BRAKE on the right, FIRE tap/hold, PAUSE/CAM/⟲/RESTART). On desktop keyboard/mouse play, mouse / left click fires only; it does not steer or aim.
- **Daily Duel** — `/duel` defaults to today's UTC seed `YYYYMMDD` (same as `?seed=YYYYMMDD`; any numeric seed works for free play). Standard and Casual keep separate daily buckets (`CASUAL DAILY` for assisted runs): the first completed attempt of the day counts toward that mode's local daily best and streak; later replays that day are practice only. The top tag shows `DAILY DUEL · YYYY-MM-DD · STREAK N`, `CASUAL DAILY · YYYY-MM-DD · STREAK N` or `BROADSIDE DUEL · SEED N · CASUAL`.
- **Ghost Challenge v2** — **Copy Challenge Link** copies a versioned URL hash with the seed, your result and your 5 Hz recorded path (`#v=2...`; `a=1` marks a Casual/assisted run). Cross-mode Standard vs Casual comparisons are unranked; older `#v=1...` links are still accepted. Opening a link replays your run as a ghost to beat; if the path is too long or the version is incompatible, the link falls back to seed + result only.
- **Save Poster** — downloads a WANTED / LAST BROADSIDE PNG of the result.

### Storm Run (`/run`)

Reachable from the `/duel` result screen via **WANT TO TRY ANOTHER MODE? · STORM RUN · 3 FIGHTS**. `/run` (multi-page `run.html`): a 3-fight ladder with the same sailing and broadside controls (always Standard mode, with the same camera keys, LEFT/RIGHT GUNS labels and Pause quality/motion/shake/sound settings), arena hazards (reefs + lightning, with a fresh seeded reef layout each stage), against three AI archetypes:

1. **Cinder** (`Redhowl`) — a 28-hull powder ship with no guns that closes to within 30 m and lights a 2.5 s fuse (35 m blast, 35 damage), slowing while it burns; sink her first or clear the blast radius.
2. **Long Tom** — a long-range mortar ketch whose guns cannot reach inside 100 m; close in and fight her up close.
3. **Barnacle** — a slow, heavily armoured ironclad (160 hull) with hard-hitting, slow-reloading broadsides; hit her during the reload and rake her decks.

Between fights, repair **+25 hull** (capped at 100) or choose one refit (refits persist for the rest of the run):

- **Quick Powder** — reload −15%
- **Plated Hull** — first hit taken in a duel takes −50% damage
- **Sharp Helm** — turn rate +25%

Losing ends the run. **R** retries the current fight while sailing/counting down, is ignored once sinking or at the refit screen, and starts a new run from the result screen. Local best (most fights cleared out of 3) and win streak (consecutive completed runs) are saved in `localStorage`. Stage transitions use the shorter/skipped pacing pass, and `/run` never offers Casual assist or practice skip. First run on a touch device shows the touch coach lines (steer ◀/▶, drag THROTTLE, tap FIRE, hold for a double-shot).

### Broadside Quick Match (`/quick`)

`/quick` is a 1v1 unranked duel against a random stranger, linked from the Main Menu **Quick Match** card (and reachable directly at `/quick`). `/duel`, `/run`, the manifest and 404 page do not link to it. Match state lives only in memory on Cloudflare Durable Objects and in your browser; there are no accounts, chat, match history, analytics, ads or payments. No match replay or stored results.

- **Controls** — In-match controls and HUD match solo Broadside Duel. Desktop: W/S or Up/Down throttle, A/D or Left/Right steer, Space / F / left click fire (tap = broadside; hold 0.45 s, release = double-shot; click only fires, never steers/aims), C cycles camera (V reset Chase, Q/E look, Z/X zoom), Esc or Leave = concede (touch controls are hidden on desktop; F still works while Leave is focused, while Space/Enter activates buttons). Touch: solo layout — hold ◀ / ▶ to steer, drag THROTTLE (Standard) or hold BOOST / BRAKE (Casual), tap FIRE or hold 0.45 s and release for a double-shot, CAM/⟲ cycle/reset camera, LEAVE = concede. Quick reads the solo `galetide.duel.casual.v1` preference read-only (default Casual like `/duel`; change it in solo Pause) and never writes it; match rules remain quick-v1 Standard handling. Touch preflight blocks starting in portrait; rotating portrait, hiding the tab or losing focus during countdown cancels the match before it starts; once racing, rotating portrait shows a rotate overlay (no pause), clears input and allows 3 seconds to return to landscape before conceding (a brief window blur warns first, hiding concedes immediately). Rotate to landscape to unlock preflight and resume within the grace window. **No pause online; leaving, hiding the tab or locking the screen before the start cancels the match; once racing, leaving, hiding or locking concedes the duel.** Keep the screen on during a duel. With `?debug=1`, `window.__quickDebug.snapshot()` exposes the read-only debug snapshot (net, phase, audio state/volume/mute, input, framing, camera, match identity callsigns/regions/flags/pill); the hook is absent otherwise.
- **Region & identity** — your approximate region comes from the Cloudflare edge connection, is held in memory only (never stored or logged), and is used to prefer cross-region pairing. Your rival still receives your approximate region when matched; the preflight toggle only hides it on your screen (region text and your own ship's country flag). A true hide-from-rival option needs a protocol change. Each match derives the same deterministic callsigns (`Storm Gull 27`) on both clients from the shared seed; there are no custom names, accounts or chat. Approximate regions (which can be wrong with VPN/Tor; `XX`/`T1`/invalid fall back to `Unknown region`) also pick a real country flag on each ship's masthead and the rival's floating pill from a local same-origin atlas (`public/flags/atlas.png`, `public/flags/atlas.json`, MIT notice in `public/flags/NOTICE`), loaded only by `/quick` — no external CDN. The rival pill shows the rival's flag, callsign and approximate region over the ship during play.
- **Session lifecycle & connection loss** — cancelling/leaving or hiding the tab before the match starts closes the queue/room cleanly and returns to preflight with a notice; late `matched` frames from an old attempt are ignored and delayed room-close timers are generation-checked. Countdown start is synchronized client-only: the guest sends a `ping` before `ready` and shortens its countdown by half the measured RTT (no protocol or Worker change). A malformed or transient room frame is ignored while racing. If your own connection drops, the guest watchdog expires, or the socket closes unexpectedly, `/quick` leaves to a neutral “Connection lost” error panel instead of showing a false win/loss (the relay still awards the surviving peer a disconnect win); the operator kill switch (`ctrl stop`, 1012/503) keeps the terminal unavailable panel. An early or duplicate guest `finish` is ignored safely; leave confirmation closes whenever the phase changes. A dropped connection cannot be resumed; there is no reconnect/rejoin or TURN fallback.
- **In-match HUD & fire FX** — The in-match HUD is copied from solo Broadside Duel: hull bars with YOU/RIVAL callsigns, LEFT/RIGHT GUNS pips + state, throttle bar/%, speed, heading, sea vane, fire-charge (`HOLD FOR DOUBLE` → `DOUBLE READY — RELEASE`), enemy marker/edge arrow, double-reload and low-hull cues; a compact online strip above the hulls keeps the relay pill, timer, CAM/⟲ (touch) and LEAVE. The rival callsign pill is clamped between the hull band and bottom HUD/touch instead of flickering around mid-screen. A guest's muzzle flash, cannon audio and shake come from the host's authoritative `fired` event (a small RTT + interpolation delay) instead of local prediction, so rejected taps/holds never produce phantom FX or suppress real shots; failed double releases only show the solo toast cue. Queued fire is cleared on entering racing.
- **Privacy & logs** — no IP address, token, header or payload is logged. The Worker writes a small allowlisted anonymous operations record (`queue`, `match`, `finish`, `error` with an ephemeral random match id, role, outcome, reason, duration and message count) to Cloudflare Workers Logs (7-day retention, sampled); automatic invocation logs (which could include headers/URL tokens) are disabled in `wrangler.toml`, and `wrangler tail` must not be used on the production Worker. No cookies are set by Quick Match; `localStorage` stores only the screen toggle `galetide.quick.showRegion.v1` and reads solo quality/motion/sound/mute and control-scheme (`galetide.duel.casual.v1`) preferences without writing them. The Main Menu stats panel and `/api/stats` expose only anonymous totals (counts, waiting/active player counts, fastest time in ms and UTC day) — no IP, token, room id, callsign or region; the `Stats` DO stores only one per-day counter row and short-lived active-room rows (no room ids exposed publicly; rows are ignored after 150 s and stale rows are pruned on the next snapshot; a finish deletes only its own room row).
- **Daily 1v1 cap (global, $0 guard)** — the Worker enforces one global daily cap (`DAILY_MATCH_CAP`, default **100**, integer 1–900; invalid/missing falls back to 100) on the UTC day (`00:00 UTC` reset, same as Cloudflare quota reset). A match is reserved atomically in the `Stats` Durable Object before room tokens are issued, so `matchesToday` can never exceed the cap. The next player is rejected on upgrade with HTTP `503 {"error":"daily_limit"}` plus `Retry-After` seconds to 00:00 UTC (no-store), and a queued pair that loses the reserve race is closed with `1012 daily_limit` and `/quick` shows `DAILY 1V1 LIMIT REACHED` / `Free daily 1v1 plays are used up. Resets 00:00 UTC.` with TRY AGAIN, MAIN MENU and SAIL SOLO (preflight checks `/api/stats`, queued race losers get close `1012 daily_limit`, and lobby failures re-check `/api/stats?fresh=1`); matches already in progress finish normally. `GET /api/stats` returns `{v, day, dailyCap, matchesToday, remainingToday, activePlayers, waitingPlayers, fastestWinMs}` (CORS allowlist like `/api/geo`, no-store, cached `10 s` per Worker isolate (in-flight coalesced; optional `?fresh=1` bypasses the cache for post-failure classification at most once per 5 s per isolate; throttled fresh requests fail closed with `503 fresh_throttled` + `Retry-After` instead of returning a cached snapshot); `activePlayers` ignores rows older than 150 s and stale rows are pruned on snapshot; a finish deletes only its own room row). The cap is global, not per user/IP; missing/failing `STATS` fails closed (`server_misconfigured`/`unavailable`). Fastest 1v1 win only counts `sunk` non-draw wins with `0 < durationMs <= 100000`, and is an anonymous number (no name or region). Solo/AI fastest (`/duel`, `/run`) is not collected in this version (deferred; solo stays client-side/offline).
- **Fallback** — if WebGL2 or boot fails, `/quick` redirects to `/mobile` with a safe retry link back to `/quick`.
- **Security headers** — `public/_headers` scopes a strict CSP to `/quick` and `/quick.html` (`script-src 'self'`, `style-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`, `connect-src 'self'` plus Worker http/ws origins injected at build time from `VITE_NET_BASE` by `scripts/buildHeaders.ts`). Solo pages keep their existing inline scripts/styles and are untouched.

#### Quick Match ops, quota & kill switch

- **Free-tier budget (no card):** Workers 100k requests/day, Durable Objects 100k requests/day + 13k GB-s/day, WebSocket incoming messages free 20:1 vs outgoing, Workers Logs 0.5 GB/day retained 7 days; quotas reset 00:00 UTC. Derived worst case is ~110 DO requests + ~9 GB-s per 70 s match; the Q3 `Stats` DO adds ~4–6 DO requests/match (reserve, finish, lobby cap check) and tiny duration, and the menu `/api/stats` request is cached 10 s per Worker isolate. At `DAILY_MATCH_CAP=100`, estimated usage is ~11.5% of DO requests and ~7–13% of DO GB-s/day; keep soft launch under ~10% of daily budget (~10k requests/day, ~80–90 matches/day), watch menu `/api/stats` volume as traffic grows, and check the Cloudflare dashboard weekly. If a quota is exceeded the relay fails closed: `/api/geo` stops advertising `quick`, clients show the error panel with `TRY AGAIN` / solo links, the menu stats panel hides, and solo modes keep working. Never add a credit card, paid plan or usage-billed service.
- **Kill switch:** the Worker/DO reads `QUICK_MATCH_MODE` (`on` | `drain` | `stop`). `drain` rejects new queue joins and `/api/geo` reports `quick:false` while existing matches finish; `stop` rejects joins and closes sockets that send traffic (`ctrl stop` + 1012). Idle hibernated sockets without traffic cannot be closed by a timerless DO — treat them as a known limit and confirm in a live drill. Change the mode with `wrangler deploy --var QUICK_MATCH_MODE:drain|stop --var DAILY_MATCH_CAP:<1-900>` only with explicit owner permission; the committed default is `stop` with `DAILY_MATCH_CAP="100"`.
- **Deploy boundary:** this repository never deploys or mutates Cloudflare secrets automatically. Deploying the Worker (`wrangler deploy` with `TICKET_SECRET`, `ALLOWED_ORIGINS`, explicit `QUICK_MATCH_MODE` and `DAILY_MATCH_CAP`, applying the `Stats` DO migration v2), fighting live drills, real-device mobile lock/background/audio checks and CSP on Pages are O6 steps requiring explicit permission and a staging check first.


## Develop

```bash
npm install
npm run dev           # local dev server
npm run check         # assert-based sim + static/meta/manifest/help self-check
npm run check:mobile  # fallback reason + retry URL sanitizer + fallback URL checks
npm run check:smoke   # headless Chrome CDP lane suite (run "npm run build" first)
npm run check:net     # pure net core + Worker hardening/logging tests
npm run check:worker  # Worker/DO TypeScript check
npm run check:quick-smoke  # local Wrangler + Chrome/CDP quick match + kill/mock lanes
npm run build         # tsc --noEmit && vite builds → dist/ (menu index + duel/run/mobile + 404.html + manifest/icons + quick + buildHeaders → dist/_headers)
```

Quick Match local relay (optional; no Cloudflare account needed):

```bash
npx wrangler dev --config workers/net/wrangler.toml --local --port 8787 \
  --var QUICK_MATCH_MODE:on --var DAILY_MATCH_CAP:100 --var TICKET_SECRET:<local-test-secret> \
  --var ALLOWED_ORIGINS:http://127.0.0.1:4173
VITE_NET_BASE=http://127.0.0.1:8787 npm run build   # injects Worker origins into the /quick CSP
```

## Deploy (Cloudflare Pages, free tier)

```bash
VITE_NET_BASE=https://galetide-net.felixpham-ai.workers.dev npm run build   # injects Worker origins into the /quick CSP
npx wrangler@4 pages deploy dist --project-name galetide --branch main
```

This deploys the static Pages site only. The Quick Match Worker (`workers/net`) is deployed separately (`wrangler deploy` in `workers/net` with `--var QUICK_MATCH_MODE:on --var DAILY_MATCH_CAP:100`, keeping the `TICKET_SECRET` secret; the first deploy applies migration v2 adding the `Stats` DO) and only with explicit owner approval; its committed `QUICK_MATCH_MODE` default is `stop`. A plain `npm run build` without `VITE_NET_BASE` keeps the `/quick` CSP same-origin only (menu/solo still work, but Quick Match cannot reach the Worker).

**Rollback:** with explicit owner approval, redeploy the previous Pages build or Worker version, or switch the Worker to `QUICK_MATCH_MODE=drain|stop`; solo modes stay available either way.

## Stack

- Vite + TypeScript (strict) + three.js 0.187, classic `WebGLRenderer` + WebGL2 GLSL
- 6-wave Gerstner sum shared between vertex shader and CPU physics sampler; `makeDuelWaveSet` uses longer swell for 35 m tall ships
- Fixed 60 Hz sim: `src/sim/duel.ts` (Broadside Duel: kinematic sailing, broadside arc/lead/shells, damage/sink, AI FSM) and `src/sim/ladder.ts` (Storm Run stages/refits)
- Procedural tall ships (`src/render/ship.ts`, `textures.ts`), pooled instanced-billboard FX (`src/render/fx.ts`), gameplay-neutral bloom (`src/render/postfx.ts`), sky/storm, ocean foam/SSS, storm wall, rain/lightning, WebAudio synth (no asset files)
- `?low=1` forces the low-quality path (no bloom, reduced particles); `?desktop=1` is a legacy debug/snapshot flag; `?debug=1` exposes `window.__galetideDebug` snapshot/perf/fx/fxEvent hooks
- PWA-lite: `public/manifest.webmanifest` (`start_url: /`, `display: standalone`) and self-generated PNG icons in `public/icons/` (192 / 512 / 512 maskable / apple-touch 180); no service worker, no external assets

## License

ISC (to be finalized — check before public release).

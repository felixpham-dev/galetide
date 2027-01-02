import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { buildHeadersText, netOrigins } from './buildHeaders.ts';
import {
  sideCue as quickSideCue,
  quickBroadsideHud,
  quickChargeHud,
  QUICK_DOUBLE_HOLD_MS,
} from '../src/quick/hud.ts';
import {
  TouchControls,
  TOUCH_DOUBLE_HOLD_MS,
  TOUCH_RESTART_CONFIRM_MS,
  controlRole,
} from '../src/sim/touchControls.ts';
import {
  AudioLifecycle,
  normalizeAudioState,
  type AudioContextLike,
  type AudioState,
} from '../src/sim/audioPolicy.ts';
import {
  RESIZE_DEBOUNCE_MS,
  isPortraitViewport,
  isActivePhase,
  shouldAutoPause,
  shouldRotateLock,
  shouldShowRotateOverlay,
  canResume,
} from '../src/sim/viewportPolicy.ts';
import { mulberry32, hashSeed, dailySeed } from '../src/sim/rng.ts';
import {
  makeDuelWaveSet,
  sampleWave,
  WAVE_COUNT,
  G,
  type WaveSet,
} from '../src/sim/waves.ts';
import {
  sampleStormField,
  STORM_RAIN_WIND_BASE,
  STORM_FX_WIND_BASE,
} from '../src/sim/stormField.ts';
import {
  LIGHTNING_LOD,
  buildLightningPlan,
  type LightningMode,
} from '../src/sim/lightningPlan.ts';
import {
  WAKE_LOD,
  WAKE_SPEED_MIN,
  WAKE_SPEED_FULL,
  WAKE_STERN_OFFSET,
  WAKE_LIFT,
  wakeStrength,
  wakeAliveFactor,
  wakeHalfWidth,
  wakeAlpha,
  waveChop,
  crestFactor,
  WakeHistory,
} from '../src/sim/wake.ts';
import {
  VFX_CUE_CAPS,
  VFX_CUE_REDUCED_CAPS,
  VFX_CUE_REDUCED_SCALE,
  VFX_CUE_DECAY_TAU,
  createVfxCues,
  addCue,
  clampCuesReduced,
  stepCues,
  resetCues,
  type VfxCueKind,
} from '../src/render/vfxCues.ts';
import {
  SOFT_FX_LAYER,
  SOFT_DISTANCE_BY_TILE,
  softDistanceForTile,
  sanitizeSoftCamera,
  linearizeDepth,
  softParticleFade,
} from '../src/render/softDepth.ts';
import {
  IMPACT_LOD,
  IMPACT_CROWN_POOL,
  IMPACT_RING_POOL,
  IMPACT_RING_RADIAL_ROWS,
  impactLod,
  impactParams,
  pickRecycleSlot,
  crownEnvelope,
  ringEnvelope,
  reducedImpact,
} from '../src/sim/waterImpact.ts';
import {
  PLUME_STEPS,
  PLUME_HULL_MAX,
  PLUME_RADIUS,
  PLUME_HEIGHT,
  PLUME_DECK_OFFSET,
  PLUME_SOFT_DISTANCE,
  PLUME_NOISE_SIZE,
  PLUME_FADE_IN,
  PLUME_FADE_OUT,
  plumeGate,
  plumeTargetIntensity,
  stepPlumeEnvelope,
  fillPlumeNoise,
} from '../src/sim/volumePlume.ts';
import {
  makeDuel,
  stepDuel,
  solveBallistic,
  pickFireSide,
  broadsideBears,
  playerBroadsideBears,
  bearingTo,
  distanceBetween,
  lowHullTempestActive,
  lowHullThreshold,
  ENEMY_PRESETS,
  DUEL_FIXED_DT,
  ARENA_RADIUS,
  BROADSIDE_RELOAD,
  BROADSIDE_MIN_RANGE,
  BROADSIDE_MAX_RANGE,
  BROADSIDE_MIN_ANGLE,
  BROADSIDE_MAX_ANGLE,
  SHELL_SPEED,
  SHIP_SPEED_MAX,
  SHIP_ACCEL,
  SHIP_DECEL,
  SHIP_TURN_RATE,
  STANDARD_PLAYER_HANDLING,
  CASUAL_PLAYER_HANDLING,
  SINK_TIME,
  BALL_DAMAGE,
  DOUBLE_GUNS,
  DOUBLE_DAMAGE,
  DOUBLE_HOLD_TIME,
  DOUBLE_RELOAD,
  LOW_HULL_TEMPEST,
  LOW_HULL_RELOAD_MULT,
  CINDER_FUSE_TIME,
  CINDER_FUSE_DIST,
  CINDER_BLAST_RADIUS,
  CINDER_BLAST_DAMAGE,
  wrapAngle,
  type DuelState,
  type PlayerMods,
} from '../src/sim/duel.ts';
import {
  RUN_STAGES,
  REFITS,
  REPAIR_AMOUNT,
  RUN_LENGTH,
  RUN_BEST_KEY,
  RUN_STREAK_KEY,
  applyRefit,
  applyRepair,
  stageDuelOptions,
  stageSeed,
  type RefitId,
} from '../src/sim/ladder.ts';
import {
  packGhost,
  unpackGhost,
  ghostAt,
  encodeGhost,
  decodeGhost,
  GHOST_HZ,
  GHOST_MAX_SAMPLES,
  GHOST_MAX_DECODED_BYTES,
  type GhostSample,
} from '../src/sim/ghost.ts';
import {
  DUEL_CHALLENGE_MAX_URL,
  DUEL_CHALLENGE_PREFERRED_URL,
  isChallengeHashShape,
  DUEL_DAILY_KEY,
  DUEL_DAILY_CASUAL_KEY,
  DUEL_GHOST_MAX_SAMPLES,
  DUEL_GHOST_VERSION,
  buildChallengeUrl,
  compareDuelResults,
  currentDailyStreak,
  dailyDateLabel,
  decodeDuelChallenge,
  emptyDailyState,
  formatResultParam,
  ghostSampleFromShip,
  normalizeDailyState,
  parseResultParam,
  prevUtcDay,
  recordDailyResult,
  type DuelOutcomeMeta,
} from '../src/sim/duelGhost.ts';
import {
  makeReefs,
  REEF_COUNT,
  REEF_MIN_RADIUS,
  REEF_MAX_RADIUS,
  REEF_MIN_SEP,
  REEF_MIN_DIST,
  REEF_MAX_DIST,
  REEF_SPAWN_CLEARANCE,
  REEF_SHIP_RADIUS,
  REEF_DAMAGE,
  REEF_HIT_COOLDOWN,
  LIGHTNING_RADIUS,
  LIGHTNING_TELEGRAPH,
  LIGHTNING_DAMAGE,
  LIGHTNING_RELOAD_PENALTY,
  LIGHTNING_MAX_STRIKES,
  REEF_SLOW_MULT,
} from '../src/sim/hazards.ts';
import {
  DUEL_QUALITY_KEY,
  DUEL_MOTION_KEY,
  DUEL_SHAKE_KEY,
  DUEL_SOUND_KEY,
  DUEL_MUTE_KEY,
  parseMuted,
  encodeMuted,
  DUEL_CASUAL_KEY,
  DUEL_ONBOARDED_KEY,
  parseQualityPref,
  encodeQualityPref,
  parseMotionPref,
  encodeMotionPref,
  parseShakePref,
  encodeShakePref,
  shakeScale,
  parseSoundVolume,
  encodeSoundVolume,
  parseCasualMode,
  encodeCasualMode,
  parseOnboarded,
  effectiveReduceMotion,
  bootQuality,
  clampQualityPref,
  qualityDpr,
  qualityPostfx,
  qualityFxScale,
  qualityFpsCap,
  fpsFrameDue,
  clampFrameDt,
  MAX_FRAME_DT_SECONDS,
  qualityAnisotropy,
  qualityLod,
  makeQualityMonitor,
  observeQualityFrame,
  commitPendingQuality,
  setQualityPreference,
  resetQualityWindow,
  type QualityMonitor,
} from '../src/sim/duelSettings.ts';

import {
  PVP_COUNTDOWN_TICKS,
  PVP_MAX_FIGHT_TICKS,
  PVP_RULES,
  PVP_TIME_LIMIT_MS,
  PVP_AMP_SCALE,
  makePvp,
  nextU32,
  endPvp,
  pvpOutcomeWire,
  stepPvp,
  type PvpEvent,
  type PvpInput,
  type PvpState,
} from '../src/sim/pvp.ts';
import {
  perspectiveFor,
  renderSideFor,
  hudModel,
  resultCopy,
  toRenderDuel,
  extraRenderZones,
} from '../src/render/perspective.ts';

let checks = 0;
function ok(cond: boolean, msg: string): void {
  assert.ok(cond, msg);
  checks++;
}
function approx(a: number, b: number, eps: number, msg: string): void {
  assert.ok(Math.abs(a - b) <= eps, `${msg} (${a} vs ${b}, eps ${eps})`);
  checks++;
}

// --- rng ---
{
  const a = mulberry32(42);
  const b = mulberry32(42);
  const seqA = [a(), a(), a()];
  const seqB = [b(), b(), b()];
  assert.deepEqual(seqA, seqB);
  ok(seqA.every((v) => v >= 0 && v < 1), 'mulberry32 in [0,1)');
  ok(hashSeed('galetide') !== hashSeed('galetide!'), 'hashSeed differs');
  const d = dailySeed(new Date(Date.UTC(2026, 11, 15, 23, 59)));
  ok(d === 20261215, `dailySeed UTC (${d})`);
}

// --- waves ---
{
  const set: WaveSet = makeDuelWaveSet(20261215);
  ok(set.dx.length === WAVE_COUNT && set.q.length === WAVE_COUNT, 'wave arrays sized');
  const dirLen = Math.hypot(set.dx[0], set.dz[0]);
  approx(dirLen, 1, 1e-5, 'wave direction unit');
  let chop = 0;
  for (let i = 0; i < WAVE_COUNT; i++) {
    chop += set.q[i] * set.wl[i] * 0 + set.q[i] * ((2 * Math.PI) / set.wl[i]) * set.amp[i];
    ok(set.wl[i] > 0 && set.amp[i] > 0 && set.q[i] > 0, 'wave params positive');
  }
  ok(chop < 1, `sum Q*k*A < 1 (${chop.toFixed(3)})`);

  let maxAmp = 0;
  for (let i = 0; i < WAVE_COUNT; i++) maxAmp += set.amp[i];
  const s1 = sampleWave(set, 12.5, -40.2, 3.7, 1.0);
  const s2 = sampleWave(set, 12.5, -40.2, 3.7, 1.0);
  approx(s1.y, s2.y, 1e-9, 'wave sample deterministic');
  ok(Number.isFinite(s1.y) && Number.isFinite(s1.nx) && Number.isFinite(s1.nz), 'sample finite');
  approx(Math.hypot(s1.nx, s1.ny, s1.nz), 1, 1e-6, 'normal unit length');
  ok(s1.ny > 0.5, 'normal points up');
  ok(Math.abs(s1.y) <= maxAmp + 0.01, 'wave height bounded by amplitude sum');
  const sScaled = sampleWave(set, 12.5, -40.2, 3.7, 2.0);
  ok(Number.isFinite(sScaled.y) && Math.abs(sScaled.y) <= maxAmp * 2 + 0.01, 'scaled wave bounded');
  ok(Math.abs(sScaled.y - s1.y) > 0.05, 'storm scale changes height');
  const sTime = sampleWave(set, 12.5, -40.2, 4.7, 1.0);
  ok(Math.abs(sTime.y - s1.y) > 1e-4, 'wave evolves with time');
  // Continuity: small step should not jump the surface.
  const sNear = sampleWave(set, 12.6, -40.2, 3.7, 1.0);
  ok(Math.abs(sNear.y - s1.y) < 1.5, 'wave surface continuous');
  ok(G > 9 && G < 10, 'gravity sane');
}

// --- storm field ---
{
  const waves = makeDuelWaveSet(20261215);
  const a = sampleStormField(waves, 12.3, 0.85, false);
  const b = sampleStormField(waves, 12.3, 0.85, false);
  assert.deepEqual(a, b);
  ok(Number.isFinite(a.dirX) && Number.isFinite(a.dirZ), 'storm dir finite');
  approx(Math.hypot(a.dirX, a.dirZ), 1, 1e-6, 'storm dir unit length');
  ok(a.gust >= 0.8 - 1e-9 && a.gust <= 1.2 + 1e-9, `storm gust bounded (${a.gust})`);
  ok(a.speed > 0, 'storm speed positive');
  approx(a.speed, (0.75 + 0.35 * 0.85) * a.gust, 1e-6, 'storm speed formula');
  approx(a.windX, a.dirX * a.speed, 1e-6, 'storm windX = dirX * speed');
  approx(a.windZ, a.dirZ * a.speed, 1e-6, 'storm windZ = dirZ * speed');
  ok(a.tempestMul === 1, 'storm tempestMul defaults to 1');

  let sx = 0;
  let sz = 0;
  for (let i = 0; i < waves.dx.length; i++) {
    sx += waves.amp[i] * waves.dx[i];
    sz += waves.amp[i] * waves.dz[i];
  }
  const sl = Math.hypot(sx, sz);
  approx(a.dirX, sx / sl, 1e-6, 'storm dirX weighted by amplitude');
  approx(a.dirZ, sz / sl, 1e-6, 'storm dirZ weighted by amplitude');

  const temp = sampleStormField(waves, 12.3, 0.85, true);
  ok(temp.tempestMul === 1.3, 'tempest multiplier is 1.3');
  approx(temp.speed, a.speed * 1.3, 1e-6, 'tempest scales speed by 1.3');
  approx(temp.gust, a.gust, 1e-9, 'tempest leaves gust unchanged');

  const calm = sampleStormField(waves, 12.3, 0.2, false);
  ok(a.speed > calm.speed, 'storm increases speed');
  const later = sampleStormField(waves, 13.9, 0.85, false);
  ok(Math.abs(later.gust - a.gust) > 1e-4, 'gust evolves with time');
  assert.deepEqual(sampleStormField(waves, 5, 2, false), sampleStormField(waves, 5, 1, false));
  assert.deepEqual(sampleStormField(waves, 5, -1, false), sampleStormField(waves, 5, 0, false));

  for (const seed of [0, 1, 20261215, 0xffffffff]) {
    const w = makeDuelWaveSet(seed);
    for (const time of [-1e5, 0, 100, 1e5, 1e308, -1e308, NaN, Infinity]) {
      for (const storm of [-1, 0, 0.85, 2, NaN]) {
        for (const tempest of [false, true]) {
          const f = sampleStormField(w, time, storm, tempest);
          ok(
            Number.isFinite(f.dirX) && Number.isFinite(f.dirZ) &&
              Number.isFinite(f.gust) && Number.isFinite(f.speed) &&
              Number.isFinite(f.windX) && Number.isFinite(f.windZ) &&
              Number.isFinite(f.tempestMul) && f.speed > 0 &&
              f.gust >= 0.8 - 1e-9 && f.gust <= 1.2 + 1e-9 &&
              Math.abs(Math.hypot(f.dirX, f.dirZ) - 1) <= 1e-6,
            'storm field finite and bounded across inputs',
          );
        }
      }
    }
  }

  const mk = (pairs: [number, number, number][]): WaveSet => {
    const n = pairs.length;
    const w: WaveSet = {
      dx: new Float32Array(n), dz: new Float32Array(n),
      amp: new Float32Array(n), wl: new Float32Array(n),
      q: new Float32Array(n), phase: new Float32Array(n),
    };
    pairs.forEach(([dx, dz, amp], i) => {
      w.dx[i] = dx; w.dz[i] = dz; w.amp[i] = amp; w.wl[i] = 10; w.q[i] = 0.6;
    });
    return w;
  };
  const same = sampleStormField(mk([[1, 0, 2], [1, 0, 1]]), 1, 0.5, false);
  approx(same.dirX, 1, 1e-6, 'same-direction waves point +x');
  approx(same.dirZ, 0, 1e-6, 'same-direction waves have zero z');
  const opposite = sampleStormField(mk([[1, 0, 1], [-1, 0, 1]]), 1, 0.5, false);
  approx(opposite.dirX, 0, 1e-6, 'zero-sum waves fallback x');
  approx(opposite.dirZ, 1, 1e-6, 'zero-sum waves fallback z');
  const phaseRef = sampleStormField(mk([[1, 0, 2], [1, 0, 1]]), 12.3, 0.85, false);
  for (const badPhase of [NaN, Infinity, -Infinity]) {
    const bad = mk([[1, 0, 2], [1, 0, 1]]);
    bad.phase[0] = badPhase;
    const f = sampleStormField(bad, 12.3, 0.85, false);
    ok(
      f.dirX === phaseRef.dirX && f.dirZ === phaseRef.dirZ && f.gust === phaseRef.gust &&
        f.speed === phaseRef.speed && f.tempestMul === phaseRef.tempestMul &&
        f.windX === phaseRef.windX && f.windZ === phaseRef.windZ &&
        f.gust >= 0.8 && f.gust <= 1.2 && f.speed > 0 &&
        Number.isFinite(f.gust) && Number.isFinite(f.speed) &&
        Number.isFinite(f.windX) && Number.isFinite(f.windZ),
      `storm bad phase ${String(badPhase)} matches zero and stays finite`,
    );
  }
  ok(STORM_RAIN_WIND_BASE === 6.5 && STORM_FX_WIND_BASE === 2.5, 'storm base wind scales fixed');
}

// --- lightning plan ---
{
  assert.deepEqual(LIGHTNING_LOD.high, { segments: 16, branches: 3, flickerHz: 16 });
  assert.deepEqual(LIGHTNING_LOD.medium, { segments: 12, branches: 2, flickerHz: 12 });
  assert.deepEqual(LIGHTNING_LOD.low, { segments: 8, branches: 1, flickerHz: 9 });
  ok(true, 'lightning LOD constants');

  const start = [10, 50, -20] as const;
  const end = [18, 430, -12] as const;
  const baseInput = { mode: 'sky' as LightningMode, tier: 'high' as const, seed: 12345, start, end, spread: 80 };
  const a = buildLightningPlan(baseInput);
  const b = buildLightningPlan(baseInput);
  assert.deepEqual(a, b);
  ok(a.mode === 'sky' && a.tier === 'high' && a.seed === 12345, 'lightning plan identity');
  ok(a.segments === 16 && a.branches === 3 && a.flickerHz === 16, 'lightning plan LOD fields');
  ok(a.strands.length === 4, 'lightning plan strand count');
  assert.deepEqual(a.trunkStart, start);
  assert.deepEqual(a.trunkEnd, end);
  const trunk = a.strands[0];
  assert.deepEqual(trunk.start, start);
  assert.deepEqual(trunk.end, end);
  ok(!trunk.branch && trunk.parentU === -1 && trunk.trunkSeed === a.seed && trunk.seed === a.seed, 'trunk strand metadata');
  ok(trunk.width > 0 && trunk.jitter > 0, 'trunk width and jitter positive');

  for (const s of a.strands) {
    for (const v of [...s.start, ...s.end]) ok(Number.isFinite(v), 'lightning strand finite');
    ok(s.width > 0 && s.jitter > 0, 'lightning strand width/jitter positive');
  }
  for (const br of a.strands.slice(1)) {
    ok(br.branch === true, 'branch flag true');
    ok(br.parentU > 0 && br.parentU < 1, 'branch parentU within trunk');
    for (let i = 0; i < 3; i++) {
      approx(br.start[i], start[i] + (end[i] - start[i]) * br.parentU, 1e-4, 'branch root on trunk');
    }
    const dx = br.end[0] - br.start[0];
    const dy = br.end[1] - br.start[1];
    const dz = br.end[2] - br.start[2];
    ok(Math.hypot(dx, dy, dz) > 0.5, 'branch length positive');
    ok(br.end[1] >= Math.min(start[1], end[1]) - 1e-6 && br.end[1] <= Math.max(start[1], end[1]) + 1e-6, 'branch tip y bounded');
    ok(br.seed !== br.trunkSeed && br.trunkSeed === a.seed, 'branch seeds distinct from trunk');
    ok(br.width < trunk.width && br.jitter < trunk.jitter, 'branch thinner than trunk');
  }

  const seed2 = buildLightningPlan({ ...baseInput, seed: 54321 });
  ok(JSON.stringify(seed2.strands.slice(1)) !== JSON.stringify(a.strands.slice(1)), 'plan varies with seed');

  for (const tier of ['high', 'medium', 'low'] as const) {
    for (const mode of ['sky', 'strike'] as LightningMode[]) {
      const p = buildLightningPlan({
        mode, tier, seed: 777,
        start: [0, 84, 0], end: [0, 0, 0], spread: 6,
      });
      ok(p.strands.length === 1 + LIGHTNING_LOD[tier].branches, `strand count ${mode}/${tier}`);
      ok(p.segments === LIGHTNING_LOD[tier].segments && p.flickerHz === LIGHTNING_LOD[tier].flickerHz, `LOD applied ${mode}/${tier}`);
      ok(p.strands.every((s) => s.start.every(Number.isFinite) && s.end.every(Number.isFinite)), `finite ${mode}/${tier}`);
      for (const br of p.strands.slice(1)) {
        for (let i = 0; i < 3; i++) {
          approx(br.start[i], p.trunkStart[i] + (p.trunkEnd[i] - p.trunkStart[i]) * br.parentU, 1e-4, 'tier branch root on trunk');
        }
        ok(Math.hypot(br.end[0] - br.start[0], br.end[1] - br.start[1], br.end[2] - br.start[2]) > 0, 'tier branch length positive');
        ok(br.end[1] >= Math.min(p.trunkStart[1], p.trunkEnd[1]) - 1e-6 && br.end[1] <= Math.max(p.trunkStart[1], p.trunkEnd[1]) + 1e-6, 'tier branch tip y bounded');
        ok(br.seed !== br.trunkSeed && br.trunkSeed === p.seed, 'tier branch seed distinct');
      }
    }
  }

  const tx = end[0] - start[0];
  const tz = end[2] - start[2];
  const hl = Math.hypot(tx, tz) || 1;
  const px = -tz / hl;
  const pz = tx / hl;
  for (const br of a.strands.slice(1)) {
    const lateral = Math.abs((br.end[0] - br.start[0]) * px + (br.end[2] - br.start[2]) * pz);
    ok(lateral <= 80 + 1e-6, 'branch lateral offset bounded by spread');
  }

  const strike = buildLightningPlan({
    mode: 'strike', tier: 'high', seed: 42,
    start: [0, 84, 0], end: [0, 0, 0], spread: 6, widthScale: 1,
  });
  const strike2 = buildLightningPlan({
    mode: 'strike', tier: 'high', seed: 42,
    start: [0, 84, 0], end: [0, 0, 0], spread: 6, widthScale: 2,
  });
  approx(strike2.strands[0].width, strike.strands[0].width * 2, 1e-6, 'widthScale doubles width');
  const skyPlan = buildLightningPlan({
    mode: 'sky', tier: 'high', seed: 42,
    start: [0, 84, 0], end: [0, 0, 0], spread: 6,
  });
  ok(skyPlan.strands[0].width > strike.strands[0].width, 'sky ribbon wider than strike in world units');

  for (const bad of [
    { mode: 'sky' as const, tier: 'nope' as unknown as 'high', seed: NaN, start: [0, 0, 0] as const, end: [0, 0, 0] as const, spread: NaN },
    { mode: 'strike' as const, tier: 'low' as const, seed: 0xffffffff, start: [5, 84, 5] as const, end: [5, 84, 5] as const, spread: -10 },
    { mode: 'strike' as const, tier: 'medium' as const, seed: 0, start: [0, 84, 0] as const, end: [0, 0, 0] as const, spread: Infinity },
  ]) {
    const p = buildLightningPlan(bad);
    ok(p.strands.every((s) => s.start.every(Number.isFinite) && s.end.every(Number.isFinite) && s.width > 0 && s.jitter > 0), 'edge plan finite');
    ok(p.strands.every((s) => Number.isFinite(s.seed) && Number.isFinite(s.trunkSeed) && Number.isFinite(s.parentU)), 'edge plan seeds finite');
    ok(p.strands.slice(1).every((s) => Math.hypot(s.end[0] - s.start[0], s.end[1] - s.start[1], s.end[2] - s.start[2]) > 0), 'edge branch length positive');
    assert.deepEqual(buildLightningPlan(bad), p);
    ok(p.strands.length === 1 + LIGHTNING_LOD[p.tier].branches, 'edge plan LOD valid');
  }
  const badTier = buildLightningPlan({
    mode: 'sky', tier: 'nope' as unknown as 'high', seed: 1,
    start: [0, 0, 0], end: [0, 100, 0], spread: 20,
  });
  ok(badTier.tier === 'low' && badTier.strands.length === 2, 'invalid tier falls back to low');
}

// --- wake ---
{
  assert.deepEqual(WAKE_LOD.high, { maxSamples: 48, sampleInterval: 0.06, maxAge: 2.8, noiseOctaves: 2 });
  assert.deepEqual(WAKE_LOD.medium, { maxSamples: 32, sampleInterval: 0.07, maxAge: 2.1, noiseOctaves: 1 });
  assert.deepEqual(WAKE_LOD.low, { maxSamples: 18, sampleInterval: 0.08, maxAge: 1.35, noiseOctaves: 0 });
  ok(WAKE_SPEED_MIN === 1.5 && WAKE_SPEED_FULL === 11 && WAKE_STERN_OFFSET === -15.5 && WAKE_LIFT === 0.14, 'wake constants');
  ok(wakeStrength(WAKE_SPEED_MIN) === 0 && wakeStrength(0) === 0 && wakeStrength(-5) === 0 && wakeStrength(NaN) === 0 && wakeStrength(Infinity) === 0, 'wake strength lower/edge');
  ok(wakeStrength(WAKE_SPEED_FULL) === 1 && wakeStrength(20) === 1, 'wake strength full');
  const s1 = wakeStrength(1.6);
  const s2 = wakeStrength(4);
  const s3 = wakeStrength(7);
  const s4 = wakeStrength(10);
  ok(s1 > 0 && s1 < s2 && s2 < s3 && s3 < s4 && s4 < 1, 'wake strength monotonic');
  ok(wakeStrength(6.25) > 0.4 && wakeStrength(6.25) < 0.6, 'wake strength midpoint');

  approx(wakeHalfWidth(0, 2.8, 1), 1.8, 1e-6, 'wake half width at stern');
  approx(wakeHalfWidth(2.8, 2.8, 1), 7.6, 1e-6, 'wake half width at max age');
  ok(wakeHalfWidth(1.4, 2.8, 1) > wakeHalfWidth(0.7, 2.8, 1), 'wake half width grows with age');
  ok(wakeHalfWidth(1.4, 2.8, 1) > wakeHalfWidth(1.4, 2.8, 0), 'wake half width grows with strength');
  approx(wakeHalfWidth(NaN, 2.8, 1), 1.8, 1e-6, 'wake half width NaN age uses t=0');
  approx(wakeHalfWidth(-1, 2.8, 1), 1.8, 1e-6, 'wake half width negative age uses t=0');
  approx(wakeHalfWidth(1, 0, 1), 1.8, 1e-6, 'wake half width bad maxAge uses t=0');
  approx(wakeHalfWidth(1, 2.8, NaN), wakeHalfWidth(1, 2.8, 0), 1e-6, 'wake half width NaN strength uses s=0');

  approx(wakeAlpha(0, 2.8, 1), 0.70, 1e-6, 'wake alpha at stern');
  ok(wakeAlpha(2.8, 2.8, 1) === 0 && wakeAlpha(3, 2.8, 1) === 0, 'wake alpha expires at max age');
  ok(wakeAlpha(0.7, 2.8, 1) > wakeAlpha(1.4, 2.8, 1) && wakeAlpha(1.4, 2.8, 1) > wakeAlpha(2.1, 2.8, 1), 'wake alpha decays with age');
  ok(wakeAlpha(1.4, 2.8, 1) > wakeAlpha(1.4, 2.8, 0.2), 'wake alpha grows with strength');
  ok(wakeAlpha(1.4, 2.8, 1) >= 0 && wakeAlpha(1.4, 2.8, 1) <= 1, 'wake alpha bounded');
  ok(wakeAlpha(NaN, 2.8, 1) === 0 && wakeAlpha(1, 0, 1) === 0 && wakeAlpha(1, NaN, 1) === 0, 'wake alpha bad input zero');
  approx(wakeAlpha(1, 2.8, NaN), wakeAlpha(1, 2.8, 0), 1e-6, 'wake alpha NaN strength uses s=0');
  approx(wakeAlpha(-1, 2.8, 1), wakeAlpha(0, 2.8, 1), 1e-6, 'wake alpha negative age clamps to zero');
  ok(wakeAliveFactor(false, 0) === 1 && wakeAliveFactor(false, 10) === 1, 'wake alive factor alive');
  ok(wakeAliveFactor(true, 0) === 1 && wakeAliveFactor(true, -1) === 1 && wakeAliveFactor(true, NaN) === 1, 'wake alive factor dead start safe');
  approx(wakeAliveFactor(true, 0.25), 0.5, 1e-6, 'wake alive factor midpoint');
  ok(wakeAliveFactor(true, 0.5) === 0 && wakeAliveFactor(true, 0.8) === 0, 'wake alive factor clears at half second');

  const wakeWaves = makeDuelWaveSet(123);
  let expectedChop = 0;
  for (let i = 0; i < WAVE_COUNT; i++) {
    expectedChop += wakeWaves.q[i] * ((Math.PI * 2) / wakeWaves.wl[i]) * wakeWaves.amp[i];
  }
  const chop = waveChop(wakeWaves);
  approx(chop, Math.max(0.05, expectedChop), 1e-6, 'wave chop matches ocean formula');
  ok(Number.isFinite(chop) && chop >= 0.05, 'wave chop finite');
  const badWaveSet: WaveSet = {
    dx: wakeWaves.dx.slice(), dz: wakeWaves.dz.slice(), amp: wakeWaves.amp.slice(),
    wl: wakeWaves.wl.slice(), q: wakeWaves.q.slice(), phase: wakeWaves.phase.slice(),
  };
  badWaveSet.wl[0] = 0;
  badWaveSet.amp[1] = NaN;
  let badExpected = 0;
  for (let i = 2; i < WAVE_COUNT; i++) {
    badExpected += wakeWaves.q[i] * ((Math.PI * 2) / wakeWaves.wl[i]) * wakeWaves.amp[i];
  }
  const badChop = waveChop(badWaveSet);
  approx(badChop, Math.max(0.05, badExpected), 1e-6, 'wave chop skips invalid waves and sums valid');
  ok(Number.isFinite(badChop) && badChop >= 0.05, 'wave chop bad waves safe');

  const testChop = 0.25;
  ok(crestFactor({ jacobian: 1 }, testChop) === 0, 'crest flat zero');
  approx(crestFactor({ jacobian: 1 - 0.32 * testChop }, testChop), 0, 1e-6, 'crest smoothstep low edge');
  approx(crestFactor({ jacobian: 1 - 0.92 * testChop }, testChop), 1, 1e-6, 'crest smoothstep high edge');
  const cMid = crestFactor({ jacobian: 1 - 0.62 * testChop }, testChop);
  approx(cMid, 0.5, 1e-4, 'crest smoothstep midpoint');
  ok(crestFactor({ jacobian: 0.95 }, testChop) < crestFactor({ jacobian: 0.85 }, testChop), 'crest increases with compression');
  ok(crestFactor({ jacobian: 0 }, testChop) === 1 && crestFactor({ jacobian: -0.5 }, testChop) === 1, 'crest folds clamp one');
  ok(crestFactor({ jacobian: NaN }, testChop) === 0 && crestFactor({ jacobian: 0.8 }, NaN) === 0, 'crest NaN input zero');
  ok(crestFactor({ jacobian: 1 }, 0) === 0 && crestFactor({ jacobian: 1 }, -1) === 0, 'crest non-positive chop flat zero');
  ok(crestFactor({ jacobian: 0 }, 0) === 1 && crestFactor({ jacobian: 0 }, -1) === 1, 'crest non-positive chop folds one');

  const defaultHist = new WakeHistory();
  ok(defaultHist.tier === 'low' && defaultHist.maxSamples === 18, 'wake history default tier low');
  const h0 = new WakeHistory('high');
  ok(h0.tier === 'high' && h0.maxSamples === 48 && h0.maxAge === 2.8 && h0.interval === 0.06 && h0.points.length === 0, 'wake history init');
  ok(h0.push(1, 2, 0.1, 0.5) === true, 'wake history push');
  ok(h0.push(3, 4, 0.2, 2) === true && h0.push(5, 6, 0.3, -1) === true, 'wake history push clamps strength');
  ok(h0.points.length === 3 && h0.points[0].x === 1 && h0.points[0].z === 2 && h0.points[0].t === 0.1 && h0.points[0].strength === 0.5, 'wake history oldest first');
  ok(h0.points[1].strength === 1 && h0.points[2].strength === 0, 'wake history strength clamp');
  ok(h0.push(NaN, 0, 1, 1) === false && h0.push(0, Infinity, 1, 1) === false && h0.push(0, 0, NaN, 1) === false && h0.push(0, 0, Infinity, 1) === false, 'wake history rejects invalid coords/time');
  ok(h0.points.length === 3, 'wake history invalid push leaves length');
  ok(h0.push(7, 8, 0.4, NaN) === true && h0.points[h0.points.length - 1].strength === 0, 'wake history NaN strength becomes zero');

  const capHist = new WakeHistory('high');
  for (let i = 0; i < 55; i++) capHist.push(i, -i, i * 0.06, 1);
  ok(capHist.points.length === 48, 'wake history cap enforced');
  ok(capHist.points[0].x === 7 && capHist.points[47].x === 54, 'wake history evicts oldest');
  ok(
    capHist.points.every((p, i) => p.x === i + 7 && (i === 47 || p.t <= capHist.points[i + 1].t)),
    'wake history chronological',
  );

  const pruneHist = new WakeHistory('high');
  pruneHist.push(0, 0, 0, 1);
  pruneHist.push(1, 0, 1, 1);
  pruneHist.push(2, 0, 2, 1);
  ok(pruneHist.prune(2.8) === 0 && pruneHist.points.length === 3, 'wake prune keeps exact max age boundary');
  ok(pruneHist.prune(2.81) === 1 && pruneHist.points.length === 2 && pruneHist.points[0].t === 1, 'wake prune removes expired oldest');
  ok(pruneHist.prune(NaN) === 0 && pruneHist.points.length === 2, 'wake prune NaN time safe');
  ok(pruneHist.prune(2.81) === 0, 'wake prune idempotent');
  pruneHist.reset();
  ok(pruneHist.points.length === 0, 'wake history reset');

  const tierHist = new WakeHistory('high');
  for (let i = 0; i < 20; i++) tierHist.push(i, 0, i * 0.06, 1);
  tierHist.setTier('low');
  ok(tierHist.tier === 'low' && tierHist.maxSamples === 18 && tierHist.maxAge === 1.35 && tierHist.interval === 0.08, 'wake history setTier low');
  ok(tierHist.points.length === 18 && tierHist.points[0].x === 2 && tierHist.points[17].x === 19, 'wake history setTier trims oldest');
  tierHist.setTier('nope' as unknown as 'high');
  ok(tierHist.tier === 'low', 'wake history invalid tier fallback low');
  const badTierHist = new WakeHistory('nope' as unknown as 'high');
  ok(badTierHist.tier === 'low' && badTierHist.maxSamples === 18, 'wake history bad constructor tier low');

  const detA = new WakeHistory('medium');
  const detB = new WakeHistory('medium');
  for (let i = 0; i < 25; i++) {
    const x = Math.sin(i * 0.7) * 10;
    const z = Math.cos(i * 0.3) * 8;
    detA.push(x, z, i * 0.07, (i % 5) / 4);
    detB.push(x, z, i * 0.07, (i % 5) / 4);
  }
  assert.deepEqual(detA.points, detB.points);
  detA.prune(1.2);
  detB.prune(1.2);
  assert.deepEqual(detA.points, detB.points);
  ok(detA.points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.z) && Number.isFinite(p.t) && p.strength >= 0 && p.strength <= 1), 'wake history samples finite');
}

// --- vfx cues ---
{
  assert.deepEqual(VFX_CUE_CAPS, { bloomSpike: 0.6, exposureBoost: 0.25, whiteout: 0.16 });
  assert.deepEqual(VFX_CUE_REDUCED_CAPS, { bloomSpike: 0.21, exposureBoost: 0.0875, whiteout: 0.04 });
  assert.deepEqual(VFX_CUE_DECAY_TAU, { bloomSpike: 0.16, exposureBoost: 0.2, whiteout: 0.075 });
  ok(VFX_CUE_REDUCED_SCALE === 0.35, 'vfx reduced scale');

  const c = createVfxCues();
  ok(c.bloomSpike === 0 && c.exposureBoost === 0 && c.whiteout === 0, 'vfx cues start zero');
  ok(c !== createVfxCues(), 'vfx cues fresh object');

  addCue(c, 'bloomSpike', 0.2);
  approx(c.bloomSpike, 0.2, 1e-9, 'vfx add bloom');
  addCue(c, 'bloomSpike', 0.1);
  approx(c.bloomSpike, 0.3, 1e-9, 'vfx add bloom accumulates');
  addCue(c, 'bloomSpike', 10);
  approx(c.bloomSpike, VFX_CUE_CAPS.bloomSpike, 1e-9, 'vfx bloom cap');
  addCue(c, 'exposureBoost', 10);
  approx(c.exposureBoost, VFX_CUE_CAPS.exposureBoost, 1e-9, 'vfx exposure cap');
  addCue(c, 'whiteout', 10);
  approx(c.whiteout, VFX_CUE_CAPS.whiteout, 1e-9, 'vfx whiteout cap');
  ok(c.exposureBoost > 0 && c.whiteout > 0, 'vfx independent keys');

  const badCues = createVfxCues();
  addCue(badCues, 'bloomSpike', 0);
  addCue(badCues, 'bloomSpike', -1);
  addCue(badCues, 'bloomSpike', NaN);
  addCue(badCues, 'bloomSpike', Infinity);
  addCue(badCues, 'bloomSpike', -Infinity);
  approx(badCues.bloomSpike, 0, 0, 'vfx invalid amount ignored');
  addCue(badCues, 'nope' as unknown as VfxCueKind, 1);
  ok(badCues.bloomSpike === 0 && badCues.exposureBoost === 0 && badCues.whiteout === 0, 'vfx unknown kind ignored');
  (badCues as any).bloomSpike = -5;
  addCue(badCues, 'bloomSpike', 0.1);
  approx(badCues.bloomSpike, 0.1, 1e-9, 'vfx negative current repaired');
  (badCues as any).bloomSpike = NaN;
  addCue(badCues, 'bloomSpike', 0.1);
  approx(badCues.bloomSpike, 0.1, 1e-9, 'vfx NaN current repaired');
  const kept = createVfxCues();
  kept.bloomSpike = 0.3;
  kept.exposureBoost = 0.1;
  kept.whiteout = 0.05;
  for (const bad of [0, -1, NaN, Infinity, -Infinity]) addCue(kept, 'bloomSpike', bad);
  ok(kept.bloomSpike === 0.3 && kept.exposureBoost === 0.1 && kept.whiteout === 0.05, 'vfx invalid amount keeps existing cue');

  const rc = createVfxCues();
  addCue(rc, 'bloomSpike', 0.4, true);
  approx(rc.bloomSpike, 0.4 * VFX_CUE_REDUCED_SCALE, 1e-9, 'vfx reduced scales impulse');
  addCue(rc, 'exposureBoost', 10, true);
  approx(rc.exposureBoost, VFX_CUE_REDUCED_CAPS.exposureBoost, 1e-9, 'vfx reduced exposure cap');
  addCue(rc, 'whiteout', 10, true);
  approx(rc.whiteout, VFX_CUE_REDUCED_CAPS.whiteout, 1e-9, 'vfx reduced whiteout cap');
  addCue(rc, 'bloomSpike', 10, true);
  approx(rc.bloomSpike, VFX_CUE_REDUCED_CAPS.bloomSpike, 1e-9, 'vfx reduced bloom cap');
  const rc2 = createVfxCues();
  addCue(rc2, 'bloomSpike', 0.6);
  addCue(rc2, 'bloomSpike', 0.1, true);
  approx(rc2.bloomSpike, VFX_CUE_REDUCED_CAPS.bloomSpike, 1e-9, 'vfx reduced clamps existing high cue');
  addCue(rc2, 'bloomSpike', 0.4);
  approx(rc2.bloomSpike, VFX_CUE_CAPS.bloomSpike, 1e-9, 'vfx normal cap after reduced');
  for (const kind of ['bloomSpike', 'exposureBoost', 'whiteout'] as VfxCueKind[]) rc2[kind] = VFX_CUE_CAPS[kind];
  addCue(rc2, 'bloomSpike', 0.01, true);
  addCue(rc2, 'exposureBoost', 0.01, true);
  addCue(rc2, 'whiteout', 0.01, true);
  for (const kind of ['bloomSpike', 'exposureBoost', 'whiteout'] as VfxCueKind[]) {
    approx(rc2[kind], VFX_CUE_REDUCED_CAPS[kind], 1e-9, `vfx reduced clamps existing ${kind}`);
  }

  const clamp = createVfxCues();
  clamp.bloomSpike = VFX_CUE_CAPS.bloomSpike;
  clamp.exposureBoost = VFX_CUE_CAPS.exposureBoost;
  clamp.whiteout = VFX_CUE_CAPS.whiteout;
  clampCuesReduced(clamp);
  for (const kind of ['bloomSpike', 'exposureBoost', 'whiteout'] as VfxCueKind[]) {
    approx(clamp[kind], VFX_CUE_REDUCED_CAPS[kind], 1e-9, `vfx toggle reduced clamps ${kind}`);
  }
  const clampLow = createVfxCues();
  clampLow.bloomSpike = 0.05;
  clampLow.exposureBoost = 0.02;
  clampLow.whiteout = 0.01;
  clampCuesReduced(clampLow);
  ok(clampLow.bloomSpike === 0.05 && clampLow.exposureBoost === 0.02 && clampLow.whiteout === 0.01, 'vfx clamp reduced keeps low cue');
  const clampBad = { bloomSpike: NaN, exposureBoost: -1, whiteout: Infinity };
  clampCuesReduced(clampBad);
  ok(clampBad.bloomSpike === 0 && clampBad.exposureBoost === 0 && clampBad.whiteout === 0, 'vfx clamp reduced guards invalid');

  const step = createVfxCues();
  const baseStep = createVfxCues();
  for (const kind of ['bloomSpike', 'exposureBoost', 'whiteout'] as VfxCueKind[]) {
    step[kind] = 0.5;
    baseStep[kind] = 0.5;
  }
  const snap = { ...step };
  stepCues(step, 0);
  assert.deepEqual(step, snap);
  stepCues(step, -1);
  assert.deepEqual(step, snap);
  stepCues(step, NaN);
  assert.deepEqual(step, snap);
  stepCues(step, Infinity);
  assert.deepEqual(step, snap);
  ok(step.bloomSpike === 0.5 && step.exposureBoost === 0.5 && step.whiteout === 0.5, 'vfx step dt<=0 holds');

  stepCues(step, 0.1);
  for (const kind of ['bloomSpike', 'exposureBoost', 'whiteout'] as VfxCueKind[]) {
    approx(step[kind], 0.5 * Math.exp(-0.1 / VFX_CUE_DECAY_TAU[kind]), 1e-9, `vfx decay ${kind}`);
  }
  const afterMid = { ...step };
  stepCues(step, 0.05);
  ok(step.bloomSpike < afterMid.bloomSpike && step.exposureBoost < afterMid.exposureBoost && step.whiteout < afterMid.whiteout, 'vfx decay monotonic');
  stepCues(step, 1e9);
  ok(step.bloomSpike === 0 && step.exposureBoost === 0 && step.whiteout === 0, 'vfx large dt zero');

  const small = createVfxCues();
  small.bloomSpike = 0.0005;
  small.exposureBoost = 0.0005;
  small.whiteout = 0.0005;
  stepCues(small, 0.016);
  ok(small.bloomSpike === 0 && small.exposureBoost === 0 && small.whiteout === 0, 'vfx epsilon snaps to zero');
  const nasty = createVfxCues();
  (nasty as any).bloomSpike = NaN;
  (nasty as any).exposureBoost = -2;
  (nasty as any).whiteout = 0.5;
  stepCues(nasty, 0.1);
  ok(nasty.bloomSpike === 0 && nasty.exposureBoost === 0 && nasty.whiteout > 0 && nasty.whiteout <= 0.5, 'vfx step guards NaN/negative');
  resetCues(nasty);
  ok(nasty.bloomSpike === 0 && nasty.exposureBoost === 0 && nasty.whiteout === 0, 'vfx reset zeros');
}

// --- soft depth ---
{
  ok(SOFT_FX_LAYER === 1, 'soft fx layer is 1');
  assert.deepEqual([...SOFT_DISTANCE_BY_TILE], [0.3, 0.25, 2.0, 1.8, 1.2, 0.2, 1.1, 0.2]);
  ok(SOFT_DISTANCE_BY_TILE.every((v) => Number.isFinite(v) && v > 0), 'soft distances finite positive');
  for (let i = 0; i < SOFT_DISTANCE_BY_TILE.length; i++) {
    approx(softDistanceForTile(i), SOFT_DISTANCE_BY_TILE[i], 1e-9, `soft distance tile ${i}`);
  }
  approx(softDistanceForTile(2.4), 2.0, 1e-9, 'soft distance rounds near integer down');
  approx(softDistanceForTile(2.6), 1.8, 1e-9, 'soft distance rounds near integer up');
  for (const bad of [-1, 8, 99, NaN, Infinity, -Infinity]) {
    ok(softDistanceForTile(bad) === 0, `soft distance invalid ${String(bad)} returns 0`);
  }

  assert.deepEqual(sanitizeSoftCamera(0.3, 5000), { near: 0.3, far: 5000 });
  assert.deepEqual(sanitizeSoftCamera(1, 100), { near: 1, far: 100 });
  for (const bad of [
    [6000, NaN],
    [0, 5000],
    [-1, 100],
    [5, 1],
    [0.3, 0.3],
    [NaN, 100],
    [0.3, Infinity],
  ] as const) {
    assert.deepEqual(sanitizeSoftCamera(bad[0], bad[1]), { near: 0.3, far: 5000 }, `soft camera invalid ${String(bad)}`);
  }

  approx(linearizeDepth(0, 0.3, 5000), 0.3, 1e-9, 'linear depth near plane');
  approx(linearizeDepth(1, 0.3, 5000), 5000, 1e-9, 'linear depth far plane');
  approx(linearizeDepth(0.5, 1, 100), 200 / 101, 1e-9, 'linear depth midpoint formula');
  let prevD = -1;
  for (const raw of [0, 0.1, 0.3, 0.5, 0.75, 0.9, 1]) {
    const d = linearizeDepth(raw, 0.3, 5000);
    ok(Number.isFinite(d) && d >= 0.3 && d <= 5000 && d > prevD, `linear depth monotonic raw ${raw}`);
    prevD = d;
  }
  approx(linearizeDepth(-1, 0.3, 5000), 0.3, 1e-9, 'linear depth clamps raw low');
  approx(linearizeDepth(2, 0.3, 5000), 5000, 1e-9, 'linear depth clamps raw high');
  for (const bad of [
    [NaN, 0.3, 5000],
    [0.5, 0, 5000],
    [0.5, 0.3, 0.3],
    [0.5, 5, 1],
    [0.5, NaN, 5000],
    [0.5, 0.3, Infinity],
  ] as const) {
    ok(Number.isNaN(linearizeDepth(bad[0], bad[1], bad[2])), `linear depth invalid ${String(bad)} is NaN`);
  }

  const rawAt = (dist: number, near: number, far: number): number =>
    (((far + near - (2 * near * far) / dist) / (far - near)) + 1) / 2;
  const near = 1;
  const far = 100;
  ok(softParticleFade(2.5, rawAt(2.5, near, far), near, far, 2) === 0, 'soft fade at contact is 0');
  ok(softParticleFade(3, rawAt(2.5, near, far), near, far, 2) === 0, 'soft fade behind occluder is 0');
  approx(softParticleFade(2, rawAt(3, near, far), near, far, 2), 0.5, 1e-9, 'soft fade midpoint is 0.5');
  approx(softParticleFade(2, rawAt(2.5, near, far), near, far, 2), 0.15625, 1e-9, 'soft fade quarter smoothstep');
  ok(softParticleFade(2, rawAt(4, near, far), near, far, 2) === 1, 'soft fade beyond distance is 1');
  ok(softParticleFade(20, 1, 0.3, 5000, 2) === 1, 'soft fade sky cleared depth is 1');
  for (const badSoft of [0, -1, NaN, Infinity, -Infinity]) {
    ok(softParticleFade(2, rawAt(1.5, near, far), near, far, badSoft) === 1, `soft fade disabled ${String(badSoft)}`);
  }
  ok(softParticleFade(NaN, rawAt(3, near, far), near, far, 2) === 1, 'soft fade NaN frag distance keeps particle');
  ok(softParticleFade(2, NaN, near, far, 2) === 1, 'soft fade NaN scene depth keeps particle');
  ok(softParticleFade(2, 0.5, 0, far, 2) === 1, 'soft fade invalid near keeps particle');
  ok(softParticleFade(2, 0.5, near, near, 2) === 1, 'soft fade invalid far keeps particle');
  let prevFade = -1;
  for (const dist of [1, 2, 2.25, 2.5, 2.75, 3, 4, 5]) {
    const f = softParticleFade(2, rawAt(dist, near, far), near, far, 2);
    ok(Number.isFinite(f) && f >= 0 && f <= 1 && f >= prevFade, `soft fade monotonic scene dist ${dist}`);
    prevFade = f;
  }
}

// --- water impact ---
{
  ok(IMPACT_CROWN_POOL === 2 && IMPACT_RING_POOL === 2, 'water impact pool sizes');
  ok(IMPACT_RING_RADIAL_ROWS === 2, 'water impact ring radial rows');
  for (const tier of ['high', 'medium', 'low'] as const) {
    const lod = IMPACT_LOD[tier];
    ok(Number.isInteger(lod.segments) && lod.segments >= 8, `water impact ${tier} segments`);
    ok(Number.isInteger(lod.crownRows) && lod.crownRows >= 2, `water impact ${tier} crown rows`);
  }
  ok(IMPACT_LOD.high.segments > IMPACT_LOD.medium.segments && IMPACT_LOD.medium.segments > IMPACT_LOD.low.segments, 'water impact segments descend by tier');
  ok(IMPACT_LOD.high.crownRows > IMPACT_LOD.medium.crownRows && IMPACT_LOD.medium.crownRows > IMPACT_LOD.low.crownRows, 'water impact rows descend by tier');
  assert.deepEqual(impactLod('high'), IMPACT_LOD.high);
  for (const bad of ['ultra', '', null, undefined, NaN, 3] as const) {
    assert.deepEqual(impactLod(bad), IMPACT_LOD.low, `water impact invalid tier ${String(bad)}`);
  }

  const strike = impactParams('strike', 12);
  approx(strike.baseRadius, 4.8, 1e-9, 'strike base radius');
  approx(strike.height, 10.8, 1e-9, 'strike height');
  approx(strike.ringEnd, 13.8, 1e-9, 'strike ring end');
  approx(strike.ringStart, 2.5, 1e-9, 'strike ring start');
  approx(strike.ringWidth, 1.6, 1e-9, 'strike ring width');
  approx(strike.crownLife, 0.85, 1e-9, 'strike crown life');
  approx(strike.ringLife, 1.1, 1e-9, 'strike ring life');
  ok(strike.kind === 'strike' && strike.lobes === 7, 'strike kind and lobes');
  const explosion = impactParams('explosion', 35);
  approx(explosion.baseRadius, 9.1, 1e-9, 'explosion base radius');
  approx(explosion.height, 14.7, 1e-9, 'explosion height');
  approx(explosion.ringEnd, 33.25, 1e-9, 'explosion ring end');
  approx(explosion.ringStart, 2.5, 1e-9, 'explosion ring start');
  approx(explosion.ringWidth, 2.75, 1e-9, 'explosion ring width');
  approx(explosion.crownLife, 1.05, 1e-9, 'explosion crown life');
  approx(explosion.ringLife, 1.35, 1e-9, 'explosion ring life');
  ok(explosion.kind === 'explosion' && explosion.lobes === 9, 'explosion kind and lobes');
  assert.deepEqual(impactParams('strike', 12), strike);
  assert.deepEqual(impactParams('explosion', 35), explosion);
  for (const p of [strike, explosion]) {
    ok(Number.isFinite(p.radius) && Number.isFinite(p.baseRadius) && Number.isFinite(p.height), `water impact ${p.kind} finite dimensions`);
    ok(p.baseRadius > 0 && p.height > 0 && p.ringStart > 0 && p.ringEnd > p.ringStart && p.ringWidth > 0, `water impact ${p.kind} positive dimensions`);
    ok(Number.isInteger(p.lobes) && p.lobes >= 3, `water impact ${p.kind} integer lobes`);
    ok(p.crownAlpha > 0 && p.crownAlpha <= 1 && p.ringAlpha > 0 && p.ringAlpha <= 1, `water impact ${p.kind} alpha in range`);
    ok(p.tint.length === 3 && p.tint.every((v) => Number.isFinite(v) && v > 0.5 && v < 2), `water impact ${p.kind} tint bounded`);
    ok(p.crownLife > 0 && p.crownLife < 2 && p.ringLife > p.crownLife && p.ringLife < 2, `water impact ${p.kind} lives ordered`);
  }

  const weirdKind = impactParams('volcano', 12);
  ok(weirdKind.kind === 'strike', 'water impact invalid kind falls back to strike');
  for (const bad of [NaN, Infinity, -Infinity, undefined, null] as const) {
    assert.deepEqual(impactParams('strike', bad), strike, `water impact strike radius fallback ${String(bad)}`);
    assert.deepEqual(impactParams('explosion', bad), explosion, `water impact explosion radius fallback ${String(bad)}`);
  }
  const tiny = impactParams('strike', -50);
  ok(tiny.radius === 4 && tiny.ringStart < tiny.ringEnd, 'water impact radius clamps low');
  const huge = impactParams('explosion', 1e9);
  ok(huge.radius === 120 && huge.baseRadius <= 18 && huge.height <= 30 && huge.ringEnd <= 45, 'water impact radius clamps high and params bounded');
  const debugSmall = impactParams('explosion', 35 * 0.25);
  const debugBig = impactParams('explosion', 35 * 3);
  ok(debugSmall.ringEnd > debugSmall.ringStart && debugBig.ringEnd <= 45 && debugBig.baseRadius <= 18, 'water impact debug scales bounded');

  const c0 = crownEnvelope(0);
  approx(c0.rise, 0, 1e-9, 'crown envelope rise starts 0');
  approx(c0.alpha, 0, 1e-9, 'crown envelope alpha starts 0');
  approx(c0.radiusScale, 0.78, 1e-9, 'crown envelope radius starts 0.78');
  const c1 = crownEnvelope(1);
  approx(c1.rise, 0, 1e-9, 'crown envelope rise ends 0');
  approx(c1.alpha, 0, 1e-9, 'crown envelope alpha ends 0');
  approx(c1.radiusScale, 1.2, 1e-9, 'crown envelope radius ends 1.2');
  const cmid = crownEnvelope(0.5);
  approx(cmid.rise, 1, 1e-9, 'crown envelope rise peaks mid');
  ok(cmid.alpha > 0 && cmid.alpha <= 1, 'crown envelope alpha positive mid');
  let prevRS = 0;
  for (let i = 0; i <= 20; i++) {
    const e = crownEnvelope(i / 20);
    ok(Number.isFinite(e.rise) && Number.isFinite(e.alpha) && Number.isFinite(e.radiusScale), `crown envelope finite ${i}`);
    ok(e.rise >= 0 && e.rise <= 1 && e.alpha >= 0 && e.alpha <= 1, `crown envelope bounded ${i}`);
    ok(e.radiusScale >= prevRS - 1e-9, `crown envelope radius monotonic ${i}`);
    prevRS = e.radiusScale;
  }
  for (const bad of [NaN, -1, 2, Infinity, -Infinity] as const) {
    const e = crownEnvelope(bad);
    ok(Number.isFinite(e.rise) && Number.isFinite(e.alpha) && Number.isFinite(e.radiusScale), `crown envelope invalid ${String(bad)} finite`);
    ok(e.alpha >= 0 && e.alpha <= 1 && e.rise >= 0 && e.rise <= 1, `crown envelope invalid ${String(bad)} bounded`);
  }

  const r0 = ringEnvelope(0);
  approx(r0.expand, 0, 1e-9, 'ring envelope expand starts 0');
  approx(r0.alpha, 0, 1e-9, 'ring envelope alpha starts 0');
  const r1 = ringEnvelope(1);
  approx(r1.expand, 1, 1e-9, 'ring envelope expand ends 1');
  approx(r1.alpha, 0, 1e-9, 'ring envelope alpha ends 0');
  ok(ringEnvelope(0.5).expand > 0.5, 'ring envelope ease-out expands fast');
  let prevExpand = -1;
  for (let i = 0; i <= 20; i++) {
    const e = ringEnvelope(i / 20);
    ok(Number.isFinite(e.expand) && Number.isFinite(e.alpha), `ring envelope finite ${i}`);
    ok(e.expand >= 0 && e.expand <= 1 && e.alpha >= 0 && e.alpha <= 1, `ring envelope bounded ${i}`);
    ok(e.expand >= prevExpand - 1e-9, `ring envelope expand monotonic ${i}`);
    prevExpand = e.expand;
  }
  for (const bad of [NaN, -1, 2, Infinity, -Infinity] as const) {
    const e = ringEnvelope(bad);
    ok(Number.isFinite(e.expand) && Number.isFinite(e.alpha) && e.expand >= 0 && e.expand <= 1 && e.alpha >= 0 && e.alpha <= 1, `ring envelope invalid ${String(bad)} safe`);
  }

  const red = reducedImpact(true);
  ok(red.height > 0 && red.height < 1 && red.alpha > 0 && red.alpha < 1, 'reduced impact scales down');
  assert.deepEqual(reducedImpact(false), { height: 1, alpha: 1 });
  assert.deepEqual(reducedImpact(0), { height: 1, alpha: 1 });
  assert.deepEqual(reducedImpact(NaN), { height: 1, alpha: 1 });

  ok(pickRecycleSlot([]) === -1, 'pick recycle slot empty returns -1');
  ok(pickRecycleSlot([{ active: false, order: 1 }, { active: false, order: 2 }]) === 0, 'pick recycle slot prefers first inactive');
  ok(pickRecycleSlot([{ active: true, order: 1 }, { active: false, order: 2 }, { active: false, order: 3 }]) === 1, 'pick recycle slot finds later inactive');
  ok(pickRecycleSlot([{ active: true, order: 5 }, { active: true, order: 2 }, { active: true, order: 7 }]) === 1, 'pick recycle slot old order');
  ok(pickRecycleSlot([{ active: true, order: 3 }, { active: true, order: 3 }]) === 0, 'pick recycle slot tied order deterministic');
  // Same-frame bursts: a capacity-2 pool must end up holding the two newest spawns.
  const pool = [{ active: false, order: 0 }, { active: false, order: 0 }];
  for (let order = 1; order <= 4; order++) {
    const idx = pickRecycleSlot(pool);
    pool[idx].active = true;
    pool[idx].order = order;
  }
  assert.deepEqual(pool.map((s) => s.order), [3, 4]);
  ok(pool.every((s) => s.active), 'same-frame spam keeps pool full with latest two');
}

// --- volume plume ---
{
  ok(PLUME_STEPS >= 8 && PLUME_STEPS <= 10 && PLUME_STEPS === 8, 'volume plume steps in 8..10');
  ok(PLUME_HULL_MAX === 38, 'volume plume hull threshold 38');
  for (const [name, v] of [
    ['radius', PLUME_RADIUS],
    ['height', PLUME_HEIGHT],
    ['deckOffset', PLUME_DECK_OFFSET],
    ['softDistance', PLUME_SOFT_DISTANCE],
    ['fadeIn', PLUME_FADE_IN],
    ['fadeOut', PLUME_FADE_OUT],
  ] as const) {
    ok(Number.isFinite(v) && v > 0, `volume plume ${name} positive finite`);
  }
  ok(PLUME_NOISE_SIZE === 32, 'volume plume noise size 32');

  ok(plumeGate('high', true, true, false) === true, 'plume gate high enabled');
  ok(plumeGate('high', NaN, true, false) === false, 'plume gate rejects NaN soft');
  ok(plumeGate('high', true, NaN, false) === false, 'plume gate rejects NaN available');
  for (const [tier, soft, avail, failed, label] of [
    ['medium', true, true, false, 'medium tier'],
    ['low', true, true, false, 'low tier'],
    ['ultra', true, true, false, 'unknown tier'],
    [null, true, true, false, 'null tier'],
    ['high', false, true, false, 'soft disabled'],
    ['high', null, true, false, 'soft null'],
    ['high', true, false, false, 'unavailable'],
    ['high', true, true, true, 'failed'],
    ['high', true, null, false, 'null available'],
  ] as const) {
    ok(plumeGate(tier, soft, avail, failed) === false, `plume gate rejects ${label}`);
  }

  ok(plumeTargetIntensity(38, false, false) === 0, 'plume intensity zero at threshold');
  ok(plumeTargetIntensity(50, false, false) === 0, 'plume intensity zero above threshold');
  ok(plumeTargetIntensity(20, true, false) === 0, 'plume intensity zero dead');
  ok(plumeTargetIntensity(NaN, false, false) === 0, 'plume intensity zero NaN hull');
  ok(plumeTargetIntensity(Infinity, false, false) === 0, 'plume intensity zero infinite hull');
  ok(plumeTargetIntensity(-Infinity, false, false) === 0, 'plume intensity zero negative infinite hull');
  approx(plumeTargetIntensity(20, false, false), 1, 1e-9, 'plume intensity full at low hull');
  approx(plumeTargetIntensity(0, false, false), 1, 1e-9, 'plume intensity clamps full below ramp');
  const justBurning = plumeTargetIntensity(37.9, false, false);
  ok(justBurning > 0.45 && justBurning < 0.6, 'plume intensity ramps near threshold');
  ok(plumeTargetIntensity(30, false, false) > plumeTargetIntensity(36, false, false), 'plume intensity rises as hull drops');
  const red20 = plumeTargetIntensity(20, false, true);
  ok(red20 > 0.4 && red20 < 0.7 && red20 < plumeTargetIntensity(20, false, false), 'plume reduced scales intensity down');
  ok(plumeTargetIntensity(20, false, 0) === plumeTargetIntensity(20, false, false), 'plume falsy reduced ignored');

  approx(stepPlumeEnvelope(0.2, 0.8, 0), 0.2, 1e-9, 'plume envelope dt 0 holds');
  approx(stepPlumeEnvelope(0.2, 0.8, NaN), 0.2, 1e-9, 'plume envelope NaN dt holds');
  approx(stepPlumeEnvelope(0.2, 0.8, -5), 0.2, 1e-9, 'plume envelope negative dt holds');
  const up1 = stepPlumeEnvelope(0, 1, 0.016);
  ok(up1 > 0 && up1 < 1 && up1 <= 0.016 / PLUME_FADE_IN + 1e-9, 'plume envelope fades in at rate');
  let env = 0;
  for (let i = 0; i < 100; i++) env = stepPlumeEnvelope(env, 1, 0.016);
  approx(env, 1, 1e-9, 'plume envelope reaches target without overshoot');
  let down = 1;
  for (let i = 0; i < 100; i++) down = stepPlumeEnvelope(down, 0, 0.016);
  approx(down, 0, 1e-9, 'plume envelope fades out no undershoot');
  ok(stepPlumeEnvelope(1, 0, 0.016) < 1 && stepPlumeEnvelope(1, 0, 0.016) >= 0, 'plume envelope fades out immediately');
  ok(stepPlumeEnvelope(5, 2, 0.016) >= 0 && stepPlumeEnvelope(5, 2, 0.016) <= 1, 'plume envelope clamps inputs');
  ok(stepPlumeEnvelope(NaN, 0.5, 0.016) >= 0 && stepPlumeEnvelope(NaN, 0.5, 0.016) <= 1, 'plume envelope NaN current safe');
  ok(stepPlumeEnvelope(0.5, NaN, 0.016) >= 0 && stepPlumeEnvelope(0.5, NaN, 0.016) <= 1, 'plume envelope NaN target safe');
  const envSnap = stepPlumeEnvelope(0.25, 0.75, 1e9);
  approx(envSnap, 0.75, 1e-9, 'plume envelope large dt clamps to target');
  const envInfCur = stepPlumeEnvelope(Infinity, 0.5, 0.016);
  ok(Number.isFinite(envInfCur) && envInfCur >= 0 && envInfCur <= 1, 'plume envelope Infinity current safe');
  const envInfTarget = stepPlumeEnvelope(0.2, Infinity, 0.016);
  ok(Number.isFinite(envInfTarget) && envInfTarget >= 0 && envInfTarget <= 1, 'plume envelope Infinity target safe');
  const envInfDt = stepPlumeEnvelope(0.2, 0.8, Infinity);
  ok(Number.isFinite(envInfDt) && envInfDt >= 0 && envInfDt <= 1, 'plume envelope Infinity dt safe');

  const noiseSize = 4;
  const n1 = new Uint8Array(noiseSize ** 3 * 4);
  const n2 = new Uint8Array(noiseSize ** 3 * 4);
  fillPlumeNoise(n1, noiseSize);
  fillPlumeNoise(n2, noiseSize);
  assert.deepEqual(n1, n2);
  let min = 255, max = 0, sum = 0;
  for (const b of n1) { if (b < min) min = b; if (b > max) max = b; sum += b; }
  ok(min < max, 'plume noise varies');
  const mean = sum / n1.length;
  ok(mean > 80 && mean < 175, 'plume noise mean near midpoint');
  const short = new Uint8Array(10).fill(7);
  fillPlumeNoise(short, noiseSize);
  ok(short.every((b) => b === 7), 'plume noise short buffer untouched');
  const full = new Uint8Array(32 ** 3 * 4);
  fillPlumeNoise(full);
  let fmin = 255, fmax = 0;
  for (const b of full) { if (b < fmin) fmin = b; if (b > fmax) fmax = b; }
  ok(full.length === 131072 && fmin < fmax, 'plume noise 32^3 RGBA 128KiB');
  const chMin = [255, 255, 255, 255], chMax = [0, 0, 0, 0], chSum = [0, 0, 0, 0];
  for (let i = 0; i < full.length; i += 4) {
    for (let ch = 0; ch < 4; ch++) {
      const b = full[i + ch];
      if (b < chMin[ch]) chMin[ch] = b;
      if (b > chMax[ch]) chMax[ch] = b;
      chSum[ch] += b;
    }
  }
  const chCount = 32 ** 3;
  ok(chMin.every((m, ch) => m < chMax[ch]), 'plume noise every channel varies');
  ok(chSum.every((s) => s / chCount > 80 && s / chCount < 175), 'plume noise every channel mean near midpoint');
}

// --- ghost ---
{
  const samples: GhostSample[] = [];
  for (let i = 0; i < 60; i++) {
    samples.push({
      x: i * 3.25 - 87.6,
      y: 1.2 + Math.sin(i) * 2,
      z: -i * 4.1 + 33.3,
      yaw: -Math.PI + i * 0.05,
      pitch: 0.12 * Math.sin(i * 0.4),
      roll: 0.2 * Math.cos(i * 0.3),
    });
  }
  const packed = packGhost(samples);
  ok(packed.length === samples.length * 9, 'ghost packed length');
  const back = unpackGhost(packed);
  ok(back.length === samples.length, 'ghost unpacked length');
  for (let i = 0; i < samples.length; i++) {
    approx(back[i].x, samples[i].x, 0.3, 'ghost x precision');
    approx(back[i].y, samples[i].y, 0.021, 'ghost y precision');
    approx(back[i].z, samples[i].z, 0.3, 'ghost z precision');
    approx(back[i].yaw, samples[i].yaw, 0.02, 'ghost yaw precision');
  }

  const duration = (samples.length - 1) / GHOST_HZ;
  const ghost = { samples: back, duration };
  const mid = ghostAt(ghost, 0.1);
  ok(mid !== null, 'ghostAt returns sample');
  if (mid) approx(mid.x, (back[0].x + back[1].x) / 2, 0.11, 'ghost interpolation midpoint');
  ok(ghostAt(ghost, duration + 1) === null, 'ghost hidden after finish');

  const code = await encodeGhost(samples, duration);
  ok(code.startsWith('v2'), 'ghost code versioned');
  const decoded = await decodeGhost(code);
  ok(decoded !== null, 'ghost code decodes');
  if (decoded) {
    approx(decoded.duration, duration, 0.011, 'ghost duration round-trip');
    ok(decoded.samples.length === samples.length, 'ghost sample count preserved');
    approx(decoded.samples[10].x, samples[10].x, 0.3, 'ghost x round-trip');
    approx(decoded.samples[10].yaw, samples[10].yaw, 0.02, 'ghost yaw round-trip');
  }
  ok((await decodeGhost('v2z.bad.!!!')) === null, 'rejects malformed code');
  ok((await decodeGhost('hello')) === null, 'rejects garbage');

  // A full-length run should stay compact enough for a URL fragment.
  const long: GhostSample[] = [];
  for (let i = 0; i < 90 * GHOST_HZ; i++) {
    const t = i / GHOST_HZ;
    long.push({
      x: Math.sin(t * 0.25) * 40,
      y: 1.5 + Math.sin(t * 1.2) * 2,
      z: -t * 9,
      yaw: Math.PI + Math.sin(t * 0.35) * 0.5,
      pitch: Math.sin(t * 1.0) * 0.2,
      roll: Math.cos(t * 1.0) * 0.2,
    });
  }
  const longCode = await encodeGhost(long, 90);
  ok(longCode.length < 4000, `90 s ghost code compact (${longCode.length} chars)`);
}

// --- duel ghost + daily duel helpers ---
{
  ok(DUEL_GHOST_VERSION === 2, 'duel ghost version');
  ok(DUEL_GHOST_MAX_SAMPLES === 1500, 'duel ghost max samples');
  ok(DUEL_DAILY_KEY === 'galetide.duel.daily', 'duel daily key');
  ok(DUEL_DAILY_CASUAL_KEY === 'galetide.duel.daily.casual', 'duel daily casual key');
  ok(dailySeed(new Date(Date.UTC(2026, 11, 15, 0, 0))) === 20261215, 'dailySeed standard matches UTC date');
  ok(dailySeed(new Date(Date.UTC(2024, 1, 29, 23, 59))) === 20240229, 'dailySeed leap day');

  ok(dailyDateLabel(20261215) === '2026-12-15', 'dailyDateLabel valid');
  ok(dailyDateLabel(20260101) === '2026-01-01', 'dailyDateLabel pads month/day');
  ok(dailyDateLabel(20240229) === '2024-02-29', 'dailyDateLabel leap day');
  ok(dailyDateLabel(20260229) === null, 'dailyDateLabel rejects non-leap Feb 29');
  ok(dailyDateLabel(20260230) === null, 'dailyDateLabel rejects Feb 30');
  ok(dailyDateLabel(20261301) === null, 'dailyDateLabel rejects month 13');
  ok(dailyDateLabel(0) === null && dailyDateLabel(-1) === null && dailyDateLabel(20261215.5) === null, 'dailyDateLabel rejects invalid numbers');

  ok(prevUtcDay(20260301) === 20260228, 'prevUtcDay month boundary');
  ok(prevUtcDay(20240301) === 20240229, 'prevUtcDay leap year boundary');
  ok(prevUtcDay(20260101) === 20251231, 'prevUtcDay year boundary');
  ok(prevUtcDay(20261231) === 20261230, 'prevUtcDay same month');
  ok(prevUtcDay(20260230) === 0 && prevUtcDay(0) === 0, 'prevUtcDay invalid seed returns 0');

  const empty = emptyDailyState();
  ok(
    empty.date === 0 && empty.attempts === 0 && empty.firstWin === null && empty.firstTime === null &&
      empty.firstHull === null && empty.streak === 0 && empty.lastWinDate === null,
    'emptyDailyState shape',
  );
  const snapshot = JSON.stringify(empty);
  const day1 = recordDailyResult(empty, 20261215, 'win', 72.34, 99.6);
  ok(JSON.stringify(empty) === snapshot, 'recordDailyResult does not mutate input');
  ok(day1.counted && day1.state.date === 20261215, 'recordDailyResult first attempt counted');
  ok(day1.state.attempts === 1 && day1.state.firstWin === true, 'recordDailyResult first attempt fields');
  ok(day1.state.firstTime === 72.3 && day1.state.firstHull === 100, 'recordDailyResult rounds time/hull');
  ok(day1.state.streak === 1 && day1.state.lastWinDate === 20261215, 'recordDailyResult first win streak');
  const replay = recordDailyResult(day1.state, 20261215, 'lose', 12.3, 20);
  ok(!replay.counted, 'recordDailyResult replay not counted');
  ok(replay.state.attempts === 2, 'recordDailyResult replay increments attempts');
  ok(
    replay.state.firstWin === true && replay.state.firstTime === 72.3 && replay.state.firstHull === 100 &&
      replay.state.streak === 1 && replay.state.lastWinDate === 20261215,
    'recordDailyResult replay preserves first/streak fields',
  );
  ok(day1.state.attempts === 1, 'recordDailyResult replay does not mutate input');
  const invalidDay = recordDailyResult(day1.state, 20260230, 'win', 10, 50);
  ok(!invalidDay.counted && invalidDay.state.date === 20261215, 'recordDailyResult invalid day not counted');
  const badNumbers = recordDailyResult(emptyDailyState(), 20261215, 'win', Number.NaN, Number.POSITIVE_INFINITY);
  ok(badNumbers.counted && badNumbers.state.firstTime === 0 && badNumbers.state.firstHull === 0, 'recordDailyResult sanitizes non-finite numbers');

  const day2 = recordDailyResult(day1.state, 20261216, 'win', 80, 60);
  ok(day2.state.streak === 2 && day2.counted, 'streak increments on consecutive win day');
  ok(currentDailyStreak(day2.state, 20261216) === 2, 'currentDailyStreak on played today');
  ok(currentDailyStreak(day2.state, 20261217) === 2, 'currentDailyStreak carries to next day');
  ok(currentDailyStreak(day2.state, 20261218) === 0, 'currentDailyStreak resets after missed day');
  const day3Loss = recordDailyResult(day2.state, 20261217, 'lose', 40, 0);
  ok(day3Loss.state.streak === 0 && day3Loss.state.firstWin === false && day3Loss.state.lastWinDate === 20261216, 'loss resets streak and keeps lastWinDate');
  const gapWin = recordDailyResult(day1.state, 20261218, 'win', 70, 80);
  ok(gapWin.state.streak === 1, 'streak resets after gap');
  ok(currentDailyStreak(day3Loss.state, 20261217) === 0, 'currentDailyStreak shows zero after loss');

  const corrupt = normalizeDailyState({
    date: 20260230,
    attempts: -3,
    firstWin: 'yes',
    firstTime: Number.NaN,
    firstHull: Number.POSITIVE_INFINITY,
    streak: 2.9,
    lastWinDate: 20261301,
  });
  ok(
    corrupt.date === 0 && corrupt.attempts === 0 && corrupt.firstWin === null &&
      corrupt.firstTime === null && corrupt.firstHull === null && corrupt.streak === 2 && corrupt.lastWinDate === null,
    'normalizeDailyState handles corrupt values',
  );
  const partial = normalizeDailyState({ date: 20261215, attempts: 3, firstWin: false, firstTime: 40.5, firstHull: 30, streak: 1, lastWinDate: 20261214 });
  ok(
    partial.date === 20261215 && partial.attempts === 3 && partial.firstWin === false &&
      partial.firstTime === 40.5 && partial.firstHull === 30 && partial.streak === 1 && partial.lastWinDate === 20261214,
    'normalizeDailyState preserves valid partial state',
  );
  ok(normalizeDailyState(null).date === 0 && normalizeDailyState('nope').attempts === 0, 'normalizeDailyState rejects primitives');

  const meta: DuelOutcomeMeta = { outcome: 'win', time: 72.34, hull: 99.6, salvos: 5.2, hits: 3 };
  const formatted = formatResultParam(meta);
  ok(formatted === 'w72.3-100-5-3', `formatResultParam (${formatted})`);
  assert.deepEqual(parseResultParam(formatted), { outcome: 'win', time: 72.3, hull: 100, salvos: 5, hits: 3 });
  checks++;
  const loseMeta: DuelOutcomeMeta = { outcome: 'lose', time: 30, hull: 0, salvos: 4, hits: 1 };
  assert.deepEqual(parseResultParam(formatResultParam(loseMeta)), loseMeta);
  checks++;
  ok(parseResultParam('garbage') === null && parseResultParam('w72.3-100-5') === null, 'parseResultParam rejects malformed');
  ok(parseResultParam('w-1-100-5-3') === null && parseResultParam(null) === null && parseResultParam('') === null, 'parseResultParam rejects bad/null');
  ok(formatResultParam({ outcome: 'lose', time: Number.NaN, hull: -5, salvos: Number.POSITIVE_INFINITY, hits: 2.6 }) === 'l0.0-0-0-3', 'formatResultParam sanitizes bad numbers');

  ok(compareDuelResults({ outcome: 'win', time: 50, hull: 10, salvos: 0, hits: 0 }, { outcome: 'lose', time: 10, hull: 100, salvos: 0, hits: 0 }) === 1, 'compare win beats lose');
  ok(compareDuelResults({ outcome: 'lose', time: 10, hull: 100, salvos: 0, hits: 0 }, { outcome: 'win', time: 50, hull: 10, salvos: 0, hits: 0 }) === -1, 'compare lose worse than win');
  ok(compareDuelResults({ outcome: 'win', time: 40, hull: 10, salvos: 0, hits: 0 }, { outcome: 'win', time: 50, hull: 90, salvos: 0, hits: 0 }) === 1, 'compare win lower time wins');
  ok(compareDuelResults({ outcome: 'win', time: 40, hull: 80, salvos: 0, hits: 0 }, { outcome: 'win', time: 40, hull: 70, salvos: 0, hits: 0 }) === 1, 'compare win higher hull breaks time tie');
  ok(compareDuelResults({ outcome: 'lose', time: 20, hull: 60, salvos: 0, hits: 0 }, { outcome: 'lose', time: 40, hull: 50, salvos: 0, hits: 0 }) === 1, 'compare lose higher hull wins');
  ok(compareDuelResults({ outcome: 'lose', time: 50, hull: 60, salvos: 0, hits: 0 }, { outcome: 'lose', time: 40, hull: 60, salvos: 0, hits: 0 }) === 1, 'compare lose longer survival wins hull tie');
  ok(compareDuelResults({ outcome: 'win', time: 10, hull: 50, salvos: 0, hits: 0 }, { outcome: 'win', time: 10, hull: 50, salvos: 0, hits: 0 }) === 0, 'compare tie returns 0');
  ok(compareDuelResults({ outcome: 'win', time: Number.NaN, hull: 50, salvos: 0, hits: 0 }, { outcome: 'win', time: 5, hull: 50, salvos: 0, hits: 0 }) === 1, 'compare guards non-finite time');

  const ship = ghostSampleFromShip({ x: 1, y: 2, z: 3, yaw: 4, pitch: 5, roll: 6, extra: 7 } as { x: number; y: number; z: number; yaw: number; pitch: number; roll: number });
  assert.deepEqual(ship, { x: 1, y: 2, z: 3, yaw: 4, pitch: 5, roll: 6 });
  checks++;
  assert.deepEqual(ghostSampleFromShip({ x: Number.NaN, y: 1, z: Number.POSITIVE_INFINITY, yaw: 0, pitch: 0, roll: 0 }), { x: 0, y: 1, z: 0, yaw: 0, pitch: 0, roll: 0 });
  checks++;

  const duelSamples: GhostSample[] = [];
  for (let i = 0; i < 30; i++) {
    duelSamples.push({ x: i * 2, y: 1 + i * 0.05, z: -i * 1.5, yaw: i * 0.03, pitch: 0.01, roll: -0.02 });
  }
  const duelDuration = 5.8;
  const duelCode = await encodeGhost(duelSamples, duelDuration);

  const built = buildChallengeUrl('https://galetide.example/duel?foo=1#old', 20261215, meta, duelCode);
  ok(built.ghostIncluded, 'buildChallengeUrl includes small ghost');
  ok(built.length === built.url.length && built.length <= DUEL_CHALLENGE_MAX_URL, 'buildChallengeUrl returns length within limit');
  const builtUrl = new URL(built.url);
  ok(builtUrl.searchParams.get('seed') === '20261215', 'buildChallengeUrl sets seed param');
  ok(builtUrl.searchParams.get('foo') === '1', 'buildChallengeUrl keeps other params');
  ok(builtUrl.hash.includes('v=2') && builtUrl.hash.includes('r=w72.3-100-5-3') && builtUrl.hash.includes(`g=${duelCode}`), 'buildChallengeUrl hash compact');
  const builtHash = builtUrl.hash;
  ok(buildChallengeUrl('https://galetide.example/duel', 20261215, meta, null).ghostIncluded === false, 'buildChallengeUrl omits null ghost');

  const huge = buildChallengeUrl('https://galetide.example/duel', 20261215, meta, 'x'.repeat(5000));
  ok(!huge.ghostIncluded && huge.length <= DUEL_CHALLENGE_MAX_URL, 'buildChallengeUrl drops oversized ghost');
  ok(huge.url.includes('seed=20261215') && new URL(huge.url).hash.includes('r=w72.3-100-5-3') && !new URL(huge.url).hash.includes('&g='), 'buildChallengeUrl keeps seed+result on ghost fallback');

  const decoded = await decodeDuelChallenge(builtHash);
  ok(decoded.version === 2 && decoded.versionOk, 'decodeDuelChallenge version ok');
  ok(decoded.result !== null && decoded.result.outcome === 'win' && decoded.result.time === 72.3 && decoded.result.hull === 100, 'decodeDuelChallenge parses result');
  ok(decoded.ghost !== null && decoded.ghostCode === duelCode && decoded.ghostDropped === null, 'decodeDuelChallenge roundtrip ghost');
  if (decoded.ghost) {
    ok(decoded.ghost.samples.length === duelSamples.length, 'decodeDuelChallenge ghost sample count');
    approx(decoded.ghost.duration, duelDuration, 0.011, 'decodeDuelChallenge ghost duration');
    ok(ghostAt(decoded.ghost, 0) !== null, 'decodeDuelChallenge ghost playable');
  }
  ok((await decodeDuelChallenge(builtHash.slice(1))).ghost !== null, 'decodeDuelChallenge tolerates missing leading #');

  const wrongVersion = await decodeDuelChallenge(`#v=2&r=w72.3-100-5-3&g=${duelCode}`, 1);
  ok(!wrongVersion.versionOk && wrongVersion.version === 2, 'decodeDuelChallenge version mismatch detected');
  ok(wrongVersion.ghost === null && wrongVersion.ghostCode === null && wrongVersion.ghostDropped === 'version', 'decodeDuelChallenge version mismatch drops ghost');
  ok(wrongVersion.result !== null && wrongVersion.result.outcome === 'win', 'decodeDuelChallenge version mismatch keeps result');

  const futureVersion = await decodeDuelChallenge(`#v=3&r=w72.3-100-5-3&a=1&g=${duelCode}`);
  ok(
    !futureVersion.versionOk &&
      futureVersion.version === 3 &&
      futureVersion.assisted === false &&
      futureVersion.ghost === null &&
      futureVersion.ghostDropped === 'version' &&
      futureVersion.result !== null,
    'decodeDuelChallenge default rejects unknown future version',
  );

  const oversizedHash = `#v=1&r=w72.3-100-5-3&g=${'A'.repeat(DUEL_CHALLENGE_MAX_URL + 100)}`;
  const oversize = await decodeDuelChallenge(oversizedHash);
  ok(oversize.ghost === null && oversize.ghostDropped === 'length', 'decodeDuelChallenge oversized hash drops ghost');
  ok(oversize.result !== null && oversize.result.time === 72.3, 'decodeDuelChallenge oversized hash keeps result');

  const malformedGhost = await decodeDuelChallenge('#v=1&r=l30.0-40-2-1&g=not-a-ghost');
  ok(malformedGhost.versionOk && malformedGhost.ghost === null && malformedGhost.ghostCode === null && malformedGhost.ghostDropped === 'invalid', 'decodeDuelChallenge malformed ghost invalid');
  ok(malformedGhost.result !== null && malformedGhost.result.outcome === 'lose', 'decodeDuelChallenge malformed ghost keeps result');

  const emptyDecoded = await decodeDuelChallenge('');
  ok(emptyDecoded.version === null && emptyDecoded.versionOk === false && emptyDecoded.result === null && emptyDecoded.ghost === null && emptyDecoded.ghostDropped === null, 'decodeDuelChallenge empty returns null result');
  const garbageDecoded = await decodeDuelChallenge('#not&a=challenge');
  ok(garbageDecoded.version === null && garbageDecoded.result === null && garbageDecoded.ghost === null, 'decodeDuelChallenge garbage returns null result');
  const resultOnly = await decodeDuelChallenge('#v=1&r=w55.5-70-3-2');
  ok(resultOnly.versionOk && resultOnly.result !== null && resultOnly.ghost === null && resultOnly.ghostDropped === null, 'decodeDuelChallenge seed-only result');
}

// --- duel waves ---
{
  const dw = makeDuelWaveSet(20261215);
  const dw2 = makeDuelWaveSet(20261215);
  let chop = 0;
  for (let i = 0; i < WAVE_COUNT; i++) {
    chop += dw.q[i] * ((2 * Math.PI) / dw.wl[i]) * dw.amp[i];
    ok(
      dw.wl[i] === dw2.wl[i] && dw.amp[i] === dw2.amp[i] && dw.phase[i] === dw2.phase[i],
      'duel wave set deterministic',
    );
  }
  ok(chop < 1, `duel sum Q*k*A < 1 (${chop.toFixed(3)})`);
  ok(dw.wl[0] > 110 && dw.wl[0] < 130, `duel dominant wavelength ~120m (${dw.wl[0].toFixed(1)})`);
  const period = (2 * Math.PI) / Math.sqrt((G * 2 * Math.PI) / dw.wl[0]);
  ok(period > 8, `duel dominant period > 8s (${period.toFixed(2)})`);
  let maxAmp = 0;
  for (let i = 0; i < WAVE_COUNT; i++) maxAmp += dw.amp[i];
  const s = sampleWave(dw, 10, -20, 1.5, 0.9);
  ok(Number.isFinite(s.y) && Math.abs(s.y) <= maxAmp * 0.9 + 0.01, 'duel wave sample bounded');
}

// --- duel sim ---
{
  const dw = makeDuelWaveSet(20261215);
  const dt = DUEL_FIXED_DT;
  const place = (d: DuelState, px: number, pz: number, pyaw: number, ex: number, ez: number, eyaw: number) => {
    d.player.x = px;
    d.player.z = pz;
    d.player.yaw = pyaw;
    d.player.speed = 0;
    d.player.throttle = 0;
    d.player.reloadPort = 0;
    d.player.reloadStar = 0;
    d.enemy.x = ex;
    d.enemy.z = ez;
    d.enemy.yaw = eyaw;
    d.enemy.speed = 0;
    d.enemy.throttle = 0;
    d.enemy.reloadPort = 0;
    d.enemy.reloadStar = 0;
  };

  // Initial layout: 110 m apart, bow-on, full hull, both batteries loaded.
  const init = makeDuel(dw, 1);
  approx(Math.hypot(init.enemy.x - init.player.x, init.enemy.z - init.player.z), 110, 0.01, 'duel starts 110m apart');
  ok(init.player.hull === 100 && init.enemy.hull === 100, 'duel starts at full hull');
  ok(init.player.reloadPort === 0 && init.enemy.reloadPort === 0, 'duel starts loaded');
  approx(bearingTo(init.player, init.enemy.x, init.enemy.z), 0, 1e-6, 'duel starts bow-on');

  // READY countdown freeze: ships bob in place; AI/reload/positions do not advance.
  {
    const d = makeDuel(dw, 9);
    const ex = d.enemy.x;
    const ez = d.enemy.z;
    const eyaw = d.enemy.yaw;
    const espeed = d.enemy.speed;
    const aiTick = d.ai.tick;
    const aiState = d.ai.state;
    for (let i = 0; i < 90; i++) stepDuel(d, { throttle: 0, rudder: 0, fire: false, frozen: true }, dt);
    approx(d.enemy.x, ex, 1e-12, 'frozen countdown keeps enemy x');
    approx(d.enemy.z, ez, 1e-12, 'frozen countdown keeps enemy z');
    approx(d.enemy.yaw, eyaw, 1e-12, 'frozen countdown keeps enemy yaw');
    ok(d.enemy.speed === espeed, 'frozen countdown keeps enemy speed');
    ok(d.ai.tick === aiTick && d.ai.state === aiState, 'frozen countdown keeps AI idle');
    ok(d.t > 1.4 && Number.isFinite(d.enemy.y) && Number.isFinite(d.player.y), 'frozen countdown advances time/buoyancy only');
    ok(d.runT === 0, 'frozen countdown does not advance runT/grace');
  }

  // Broadside arc + range gating (port = +x at yaw 0).
  {
    const d = makeDuel(dw, 2);
    place(d, 0, 0, 0, 80, 0, 0);
    ok(pickFireSide(d.player, d.enemy.x, d.enemy.z) === 1, 'port broadside bears at +90 deg / 80m');
    d.enemy.x = -80;
    ok(pickFireSide(d.player, d.enemy.x, d.enemy.z) === -1, 'starboard broadside bears at -90 deg');
    d.enemy.x = 0;
    d.enemy.z = 80;
    ok(pickFireSide(d.player, d.enemy.x, d.enemy.z) === 0, 'bow-on target is outside broadside arc');
    d.enemy.x = 0;
    d.enemy.z = -80;
    ok(pickFireSide(d.player, d.enemy.x, d.enemy.z) === 0, 'stern-on target is outside broadside arc');
    const r = 80;
    d.enemy.x = r * Math.sin((60 * Math.PI) / 180);
    d.enemy.z = r * Math.cos((60 * Math.PI) / 180);
    ok(pickFireSide(d.player, d.enemy.x, d.enemy.z) === 1, 'arc includes 60 deg edge');
    d.enemy.x = r * Math.sin((50 * Math.PI) / 180);
    d.enemy.z = r * Math.cos((50 * Math.PI) / 180);
    ok(pickFireSide(d.player, d.enemy.x, d.enemy.z) === 0, 'arc rejects 50 deg');
    d.enemy.x = r * Math.sin((130 * Math.PI) / 180);
    d.enemy.z = r * Math.cos((130 * Math.PI) / 180);
    ok(pickFireSide(d.player, d.enemy.x, d.enemy.z) === 0, 'arc rejects 130 deg');
    d.enemy.x = r * Math.sin((120 * Math.PI) / 180);
    d.enemy.z = r * Math.cos((120 * Math.PI) / 180);
    ok(
      playerBroadsideBears(d, d.enemy.x, d.enemy.z, 1) === broadsideBears(d.player, d.enemy.x, d.enemy.z, 1),
      'standard player arc matches AI predicate at 120 deg boundary',
    );
    d.enemy.x = 10;
    d.enemy.z = 0;
    ok(pickFireSide(d.player, d.enemy.x, d.enemy.z) === 0, 'range rejects target closer than 25m');
    d.enemy.x = 200;
    ok(pickFireSide(d.player, d.enemy.x, d.enemy.z) === 0, 'range rejects target beyond 150m');
    d.enemy.x = 140;
    ok(pickFireSide(d.player, d.enemy.x, d.enemy.z) === 1, 'range accepts 140m');
  }

  // Player fire: 4 guns, port reload 5s, starboard stays loaded.
  {
    const d = makeDuel(dw, 3);
    place(d, 0, 0, 0, 80, 0, 0);
    d.ai.tick = 1e9;
    d.enemy.reloadPort = 999;
    d.enemy.reloadStar = 999;
    const ev = stepDuel(d, { throttle: 0, rudder: 0, fire: true }, dt);
    ok(ev.fired.length === 1 && ev.fired[0].owner === 'player' && ev.fired[0].side === 1, 'player fires port broadside');
    ok(d.shells.length === 4, 'broadside spawns 4 shells');
    approx(d.player.reloadPort, BROADSIDE_RELOAD, 1e-9, 'port reload starts at 5s');
    ok(d.player.reloadStar === 0, 'starboard reload independent');
    const ev2 = stepDuel(d, { throttle: 0, rudder: 0, fire: true }, dt);
    ok(ev2.fired.length === 0, 'port cannot fire again while reloading');
    // Rotate target to starboard; the other battery fires immediately.
    d.enemy.x = -80;
    d.enemy.z = 0;
    const ev3 = stepDuel(d, { throttle: 0, rudder: 0, fire: true }, dt);
    ok(ev3.fired.length === 1 && ev3.fired[0].side === -1, 'starboard fires while port reloads');
    approx(d.player.reloadStar, BROADSIDE_RELOAD, 1e-6, 'starboard reload starts at 5s');
    ok(d.player.reloadPort > 0 && d.player.reloadPort < BROADSIDE_RELOAD, 'port reload ticking down');
  }

  // Reload returns after 5.0s.
  {
    const d = makeDuel(dw, 4);
    place(d, 0, 0, 0, 80, 0, 0);
    d.ai.tick = 1e9;
    d.enemy.reloadPort = 999;
    d.enemy.reloadStar = 999;
    stepDuel(d, { throttle: 0, rudder: 0, fire: true }, dt);
    for (let i = 0; i < 294; i++) stepDuel(d, { throttle: 0, rudder: 0, fire: false }, dt);
    ok(d.player.reloadPort > 0, 'reload not finished before 5s');
    for (let i = 0; i < 10; i++) stepDuel(d, { throttle: 0, rudder: 0, fire: false }, dt);
    ok(d.player.reloadPort === 0, 'reload finishes after 5s');
  }

  // Ballistic solution with gravity.
  {
    const sol = solveBallistic(0, 2, 0, 80, 2, 0, SHELL_SPEED);
    ok(sol !== null, 'ballistic solution exists');
    if (sol) {
      approx(Math.hypot(sol.vx, sol.vy, sol.vz), SHELL_SPEED, 1e-6, 'shell speed preserved');
      const x = sol.vx * sol.time;
      const y = 2 + sol.vy * sol.time - 0.5 * G * sol.time * sol.time;
      approx(x, 80, 1e-4, 'ballistic lands at aim x');
      approx(y, 2, 1e-4, 'ballistic lands at aim height');
    }
    const high = solveBallistic(0, 2, 0, 70, 12, 30, SHELL_SPEED);
    ok(high !== null, 'elevated ballistic solution exists');
    if (high) {
      const t = high.time ?? 0;
      const x = high.vx * t;
      const y = 2 + high.vy * t - 0.5 * G * t * t;
      const z = high.vz * t;
      approx(x, 70, 1e-4, 'elevated ballistic x');
      approx(y, 12, 1e-4, 'elevated ballistic y');
      approx(z, 30, 1e-4, 'elevated ballistic z');
      void t;
    }
    ok(solveBallistic(0, 2, 0, 0.1, 2, 0, SHELL_SPEED) === null, 'ballistic rejects near-zero range');
  }

  // Lead: moving target pulls shell velocity ahead along its motion.
  {
    const makeLead = (moving: boolean) => {
      const d = makeDuel(dw, 555);
      place(d, 0, 0, 0, 80, 0, 0);
      d.ai.tick = 1e9;
      d.enemy.reloadPort = 999;
      d.enemy.reloadStar = 999;
      d.enemy.speed = moving ? 5 : 0;
      d.enemy.throttle = moving ? 5 / SHIP_SPEED_MAX : 0;
      stepDuel(d, { throttle: 0, rudder: 0, fire: true }, dt);
      let sum = 0;
      for (const sh of d.shells) sum += sh.vz;
      return sum / Math.max(1, d.shells.length);
    };
    const stat = makeLead(false);
    const move = makeLead(true);
    ok(move - stat > 2, `lead adds forward velocity (${stat.toFixed(2)} -> ${move.toFixed(2)})`);
  }

  // Damage per hit, sinking, win.
  {
    const d = makeDuel(dw, 20261215);
    place(d, 0, 0, 0, 80, 0, 0);
    d.ai.tick = 1e9;
    d.enemy.reloadPort = 999;
    d.enemy.reloadStar = 999;
    let totalHits = 0;
    let salvos = 0;
    for (let s = 0; s < 40 && !d.enemy.dead; s++) {
      d.player.reloadPort = 0;
      d.player.reloadStar = 0;
      const ev0 = stepDuel(d, { throttle: 0, rudder: 0, fire: true }, dt);
      if (ev0.fired.length > 0) salvos++;
      totalHits += ev0.hits.length;
      for (let k = 0; k < 180 && !d.enemy.dead; k++) {
        const ev = stepDuel(d, { throttle: 0, rudder: 0, fire: false }, dt);
        totalHits += ev.hits.length;
      }
    }
    ok(salvos > 0, 'player salvos fired in damage test');
    ok(totalHits > 0, 'shells hit the broadside target');
    ok(totalHits <= 17, `enemy sunk within 17 hits (${totalHits})`);
    ok(d.enemy.dead && d.outcome === 'win', 'enemy sinks and player wins');
    ok(d.enemy.hull === Math.max(0, 100 - totalHits * 6), `each hit deals 6 damage (hull ${d.enemy.hull})`);
    ok(d.player.hull === 100, 'enemy stayed silent while disabled');
    const after = stepDuel(d, { throttle: 0, rudder: 0, fire: false }, dt);
    ok(after.fired.length === 0, 'no firing after outcome');
    for (let i = 0; i < Math.ceil((SINK_TIME + 0.2) / dt); i++) {
      stepDuel(d, { throttle: 0, rudder: 0, fire: false }, dt);
    }
    ok(d.enemy.sinkT > 0.95, 'sinking completes in SINK_TIME');
  }

  // AI: approaches, presents broadside, fires; stays in arena; crosses while reloading.
  {
    const d = makeDuel(dw, 42);
    let enemyFired = false;
    let sawBroadside = false;
    let maxR = 0;
    for (let i = 0; i < 60 * 25; i++) {
      const ev = stepDuel(d, { throttle: 0.3, rudder: 0, fire: false }, dt);
      if (ev.fired.some((f) => f.owner === 'enemy')) enemyFired = true;
      if (d.ai.state === 'broadside') sawBroadside = true;
      maxR = Math.max(maxR, Math.hypot(d.enemy.x, d.enemy.z));
    }
    ok(enemyFired, 'AI fires within 25s');
    ok(sawBroadside, 'AI presents broadside');
    ok(maxR <= ARENA_RADIUS + 1e-6, `AI stays inside arena (${maxR.toFixed(1)})`);
  }

  // AI reload-window: both batteries empty -> cross, reload done -> broadside.
  {
    const d = makeDuel(dw, 43);
    place(d, 0, 0, 0, 80, 0, 0);
    d.ai.state = 'broadside';
    d.ai.tick = 0;
    d.enemy.reloadPort = 3;
    d.enemy.reloadStar = 3;
    const dirToPlayer = Math.atan2(d.player.x - d.enemy.x, d.player.z - d.enemy.z);
    const yawBefore = d.enemy.yaw;
    stepDuel(d, { throttle: 0, rudder: 0, fire: false }, dt);
    ok((d.ai.state as string) === 'cross', 'AI enters cross when both batteries reload');
    ok(
      Math.abs(wrapAngle(dirToPlayer - d.enemy.yaw)) < Math.abs(wrapAngle(dirToPlayer - yawBefore)),
      'AI turns bow toward player while crossing',
    );
    d.enemy.reloadPort = 0;
    d.ai.tick = 0;
    stepDuel(d, { throttle: 0, rudder: 0, fire: false }, dt);
    ok((d.ai.state as string) === 'broadside', 'AI returns to broadside when a battery is ready');
  }

  // Arena clamp + boundary steer-in.
  {
    const d = makeDuel(dw, 44);
    place(d, 0, 300, 0, 500, 0, Math.PI / 2);
    d.ai.tick = 1e9;
    d.enemy.speed = 11;
    d.enemy.throttle = 1;
    stepDuel(d, { throttle: 0, rudder: 0, fire: false }, dt);
    ok(Math.hypot(d.enemy.x, d.enemy.z) <= ARENA_RADIUS + 1e-6, 'arena clamps ships at radius');

    const b = makeDuel(dw, 45);
    place(b, 0, 315, 0, 315, 0, Math.PI / 2);
    b.ai.tick = 0;
    b.enemy.speed = 11;
    b.enemy.throttle = 1;
    let maxDotCenter = -1;
    let maxR = 0;
    for (let i = 0; i < 60 * 15; i++) {
      stepDuel(b, { throttle: 0, rudder: 0, fire: false }, dt);
      const r = Math.hypot(b.enemy.x, b.enemy.z);
      maxR = Math.max(maxR, r);
      const fx = Math.sin(b.enemy.yaw);
      const fz = Math.cos(b.enemy.yaw);
      if (r > 290) {
        const dot = (fx * -b.enemy.x + fz * -b.enemy.z) / r;
        if (dot > maxDotCenter) maxDotCenter = dot;
      }
    }
    ok(maxR <= ARENA_RADIUS + 1e-6, 'AI stays inside arena wall');
    ok(maxDotCenter > 0.8, `AI steers back toward center near boundary (${maxDotCenter.toFixed(2)})`);
  }

  // Buoyancy stays clamped and finite.
  {
    const d = makeDuel(dw, 46);
    for (let i = 0; i < 600; i++) stepDuel(d, { throttle: 0.7, rudder: i < 300 ? 1 : -1, fire: false }, dt);
    ok(Number.isFinite(d.player.y) && Number.isFinite(d.player.pitch) && Number.isFinite(d.player.roll), 'ship state finite');
    ok(Math.abs(d.player.pitch) <= (10 * Math.PI) / 180 + 1e-9, 'pitch clamped to 10 deg');
    ok(Math.abs(d.player.roll) <= (8 * Math.PI) / 180 + 1e-9, 'roll clamped to 8 deg');
    ok(Math.hypot(d.player.x, d.player.z) <= ARENA_RADIUS + 1e-6, 'player clamped to arena');
  }

  // Determinism: same seed + same inputs => same state.
  {
    const run = () => {
      const d = makeDuel(dw, 777);
      for (let i = 0; i < 360; i++) {
        stepDuel(
          d,
          { throttle: i < 180 ? 0.8 : 0.4, rudder: i < 100 ? 1 : i < 220 ? -1 : 0, fire: i === 30 || i === 250 },
          dt,
        );
      }
      return d;
    };
    const a = run();
    const b = run();
    approx(a.player.x, b.player.x, 1e-9, 'duel deterministic player x');
    approx(a.player.z, b.player.z, 1e-9, 'duel deterministic player z');
    approx(a.enemy.x, b.enemy.x, 1e-9, 'duel deterministic enemy x');
    approx(a.enemy.hull, b.enemy.hull, 1e-9, 'duel deterministic hull');
    ok(a.shells.length === b.shells.length, 'duel deterministic shells count');
    approx(a.player.hull, b.player.hull, 1e-9, 'duel deterministic player hull');
  }
}

// --- duel combat features, enemy archetypes, ladder ---
{
  const dw = makeDuelWaveSet(20261215);
  const dt = DUEL_FIXED_DT;
  const place = (d: DuelState, px: number, pz: number, pyaw: number, ex: number, ez: number, eyaw: number) => {
    d.player.x = px;
    d.player.z = pz;
    d.player.yaw = pyaw;
    d.player.speed = 0;
    d.player.throttle = 0;
    d.player.reloadPort = 0;
    d.player.reloadStar = 0;
    d.enemy.x = ex;
    d.enemy.z = ez;
    d.enemy.yaw = eyaw;
    d.enemy.speed = 0;
    d.enemy.throttle = 0;
    d.enemy.reloadPort = 0;
    d.enemy.reloadStar = 0;
  };
  const silenceAi = (d: DuelState) => {
    d.ai.tick = 1e9;
    d.enemy.reloadPort = 999;
    d.enemy.reloadStar = 999;
  };
  const idle = { throttle: 0, rudder: 0, fire: false };

  // A. Double-shot: 8 shells, 5 damage, 7.5s reload; normal is 4/6/5 and flag false.
  {
    const d = makeDuel(dw, 101);
    place(d, 0, 0, 0, 80, 0, 0);
    silenceAi(d);
    const ev = stepDuel(d, { throttle: 0, rudder: 0, fire: true, doubleShot: true }, dt);
    ok(ev.fired.length === 1 && ev.fired[0].owner === 'player' && ev.fired[0].double === true, 'double shot flagged');
    ok(d.shells.length === DOUBLE_GUNS, 'double shot spawns 8 shells');
    ok(d.shells.every((s) => s.damage === DOUBLE_DAMAGE), 'double shot shells deal 5');
    approx(d.player.reloadPort, DOUBLE_RELOAD, 1e-9, 'double shot reload starts at 7.5s');
    for (let i = 0; i < 444; i++) stepDuel(d, idle, dt);
    ok(d.player.reloadPort > 0, 'double shot reload not finished at 7.4s');
    for (let i = 0; i < 10; i++) stepDuel(d, idle, dt);
    ok(d.player.reloadPort === 0, 'double shot reload finished after 7.5s');

    const explicit = makeDuel(dw, 102);
    place(explicit, 0, 0, 0, 80, 0, 0);
    silenceAi(explicit);
    const evExplicit = stepDuel(explicit, { throttle: 0, rudder: 0, fire: true, doubleShot: false }, dt);
    ok(evExplicit.fired[0]?.double === false, 'explicit doubleShot false is normal');
    ok(explicit.shells.length === 4 && explicit.shells.every((s) => s.damage === BALL_DAMAGE), 'normal shot 4 shells of 6');
    approx(explicit.player.reloadPort, BROADSIDE_RELOAD, 1e-9, 'normal shot reload 5s');

    const omitted = makeDuel(dw, 103);
    place(omitted, 0, 0, 0, 80, 0, 0);
    silenceAi(omitted);
    const evOmitted = stepDuel(omitted, { throttle: 0, rudder: 0, fire: true }, dt);
    ok(evOmitted.fired[0]?.double === false, 'omitted doubleShot is normal');
    ok(omitted.shells.length === 4 && omitted.shells.every((s) => s.damage === BALL_DAMAGE), 'omitted doubleShot 4 shells of 6');
  }

  // B. Rake shot: bow/stern axial hits deal 9 (6*1.5); perpendicular/broadside hits deal 6.
  {
    const d = makeDuel(dw, 201);
    place(d, 0, -80, -Math.PI / 2, 0, 0, Math.PI);
    silenceAi(d);
    ok(pickFireSide(d.player, d.enemy.x, d.enemy.z) === 1, 'rake geometry port bears');
    const hits: { damage: number; rake: boolean }[] = [];
    let salvos = 0;
    for (let s = 0; s < 40 && !d.enemy.dead; s++) {
      d.player.reloadPort = 0;
      d.player.reloadStar = 0;
      const ev0 = stepDuel(d, { throttle: 0, rudder: 0, fire: true }, dt);
      if (ev0.fired.length > 0) salvos++;
      for (const h of ev0.hits) if (h.target === 'enemy') hits.push({ damage: h.damage, rake: h.rake });
      for (let k = 0; k < 120 && !d.enemy.dead; k++) {
        const ev = stepDuel(d, idle, dt);
        for (const h of ev.hits) if (h.target === 'enemy') hits.push({ damage: h.damage, rake: h.rake });
      }
    }
    ok(salvos > 0 && hits.length > 0, `rake geometry landed hits (${hits.length})`);
    ok(hits.every((h) => typeof h.rake === 'boolean'), 'every hit reports boolean rake');
    ok(hits.some((h) => h.rake && h.damage === 9), 'raking hit deals 9 damage');
    ok(hits.every((h) => (h.rake ? h.damage === 9 : h.damage === 6)), 'rake 9 / non-rake 6 damage');
  }
  {
    const d = makeDuel(dw, 202);
    place(d, 0, 0, 0, 80, 0, 0);
    silenceAi(d);
    const hits: { damage: number; rake: boolean }[] = [];
    for (let s = 0; s < 12 && !d.enemy.dead; s++) {
      d.player.reloadPort = 0;
      d.player.reloadStar = 0;
      const ev0 = stepDuel(d, { throttle: 0, rudder: 0, fire: true }, dt);
      for (const h of ev0.hits) if (h.target === 'enemy') hits.push({ damage: h.damage, rake: h.rake });
      for (let k = 0; k < 120 && !d.enemy.dead; k++) {
        const ev = stepDuel(d, idle, dt);
        for (const h of ev.hits) if (h.target === 'enemy') hits.push({ damage: h.damage, rake: h.rake });
      }
    }
    ok(hits.length > 0, 'broadside geometry landed hits');
    ok(hits.every((h) => h.rake === false && h.damage === 6), 'perpendicular broadside hits are non-rake 6');
  }
  {
    const d = makeDuel(dw, 203);
    place(d, 0, -80, -Math.PI / 2, 0, 0, Math.PI);
    silenceAi(d);
    const hits: { damage: number; rake: boolean }[] = [];
    let doubleFlag = false;
    for (let s = 0; s < 40 && !d.enemy.dead; s++) {
      d.player.reloadPort = 0;
      d.player.reloadStar = 0;
      const ev0 = stepDuel(d, { throttle: 0, rudder: 0, fire: true, doubleShot: true }, dt);
      if (ev0.fired[0]?.double === true) doubleFlag = true;
      for (const h of ev0.hits) if (h.target === 'enemy') hits.push({ damage: h.damage, rake: h.rake });
      for (let k = 0; k < 120 && !d.enemy.dead; k++) {
        const ev = stepDuel(d, idle, dt);
        for (const h of ev.hits) if (h.target === 'enemy') hits.push({ damage: h.damage, rake: h.rake });
      }
    }
    ok(doubleFlag, 'double-shot rake salvos flagged');
    ok(hits.length > 0, 'double-shot rake landed hits');
    ok(hits.some((h) => h.rake && h.damage === Math.round(DOUBLE_DAMAGE * 1.5)), 'double-shot rake deals 8 (5*1.5)');
    ok(hits.every((h) => (h.rake ? h.damage === Math.round(DOUBLE_DAMAGE * 1.5) : h.damage === DOUBLE_DAMAGE)), 'double rake 8 / non-rake 5');
  }
  {
    const d = makeDuel(dw, 204);
    place(d, 0, 0, 0, 80, 0, 0);
    silenceAi(d);
    const hits: { damage: number; rake: boolean }[] = [];
    for (let s = 0; s < 20 && !d.enemy.dead; s++) {
      d.player.reloadPort = 0;
      d.player.reloadStar = 0;
      const ev0 = stepDuel(d, { throttle: 0, rudder: 0, fire: true, doubleShot: true }, dt);
      for (const h of ev0.hits) if (h.target === 'enemy') hits.push({ damage: h.damage, rake: h.rake });
      for (let k = 0; k < 120 && !d.enemy.dead; k++) {
        const ev = stepDuel(d, idle, dt);
        for (const h of ev.hits) if (h.target === 'enemy') hits.push({ damage: h.damage, rake: h.rake });
      }
    }
    ok(hits.length > 0, 'double broadside landed hits');
    ok(hits.every((h) => h.rake === false && h.damage === DOUBLE_DAMAGE), 'double broadside non-rake 5');
  }

  // C. Player refit mods: reloadMul, turnMul, firstHitHalf.
  {
    const rp = makeDuel(dw, 301, { playerMods: { reloadMul: 0.85 } });
    place(rp, 0, 0, 0, 80, 0, 0);
    silenceAi(rp);
    stepDuel(rp, { throttle: 0, rudder: 0, fire: true }, dt);
    approx(rp.player.reloadPort, BROADSIDE_RELOAD * 0.85, 1e-9, 'quick powder normal reload 4.25');

    const rd = makeDuel(dw, 302, { playerMods: { reloadMul: 0.85 } });
    place(rd, 0, 0, 0, 80, 0, 0);
    silenceAi(rd);
    stepDuel(rd, { throttle: 0, rudder: 0, fire: true, doubleShot: true }, dt);
    approx(rd.player.reloadPort, DOUBLE_RELOAD * 0.85, 1e-9, 'quick powder double reload 6.375');
  }
  {
    const turnRun = (mods?: Partial<PlayerMods>) => {
      const d = makeDuel(dw, 305, mods ? { playerMods: mods } : {});
      place(d, 0, 0, 0, 80, 0, 0);
      d.ai.tick = 1e9;
      const y0 = d.player.yaw;
      for (let i = 0; i < 180; i++) stepDuel(d, { throttle: 1, rudder: 1, fire: false }, dt);
      return wrapAngle(d.player.yaw - y0);
    };
    const baseTurn = turnRun();
    const modTurn = turnRun({ turnMul: 1.25 });
    ok(Math.abs(baseTurn) > 0.1, 'base turn made progress');
    approx(modTurn / baseTurn, 1.25, 1e-6, 'sharp helm turn ratio 1.25');
  }
  {
    const blastAt = (firstHitHalf: boolean) => {
      const d = makeDuel(dw, 306, { enemyKind: 'cinder', playerMods: { firstHitHalf } });
      place(d, 0, 0, 0, 0, 25, Math.PI);
      for (let i = 0; i < 60 * 11; i++) {
        const ev = stepDuel(d, idle, dt);
        if (ev.explosions.length > 0) return { d, explosion: ev.explosions[0] };
      }
      return null;
    };
    const half = blastAt(true);
    ok(half !== null, 'firstHitHalf cinder blast occurred');
    if (half) {
      ok(half.explosion.damage === 18, 'firstHitHalf rounds blast 35 to 18');
      ok(half.d.player.hull === 82, 'firstHitHalf player hull 100->82');
    }
    const full = blastAt(false);
    ok(full !== null, 'full cinder blast occurred');
    if (full) {
      ok(full.explosion.damage === 35, 'without firstHitHalf blast deals 35');
      ok(full.d.player.hull === 65, 'full blast player hull 100->65');
    }
  }
  {
    const d = makeDuel(dw, 307, { playerMods: { firstHitHalf: true } });
    place(d, 0, 0, 0, 60, 0, 0);
    d.ai.tick = 1e9;
    d.enemy.reloadPort = 999;
    d.enemy.reloadStar = 0;
    d.ai.react = 0;
    const playerHits: number[] = [];
    for (let i = 0; i < 60 * 20 && playerHits.length < 2; i++) {
      const ev = stepDuel(d, idle, dt);
      for (const h of ev.hits) if (h.target === 'player') playerHits.push(h.damage);
    }
    ok(playerHits.length >= 2, `enemy landed two hits on player (${playerHits.length})`);
    ok(playerHits[0] === 3, 'firstHitHalf first shell deals 3');
    ok(playerHits.slice(1).every((dmg) => dmg === 6), 'firstHitHalf only applies once');
    ok(d.firstHitUsed, 'firstHitHalf guard consumed');
  }

  // D. Low-hull Tempest + enemy reload only.
  {
    const d = makeDuel(dw, 401);
    d.player.hull = 31;
    d.enemy.hull = 100;
    ok(!lowHullTempestActive(d), 'low hull inactive at 31');
    d.player.hull = LOW_HULL_TEMPEST;
    ok(lowHullTempestActive(d), 'low hull active for player at 30');
    d.player.hull = 31;
    d.enemy.hull = LOW_HULL_TEMPEST;
    ok(lowHullTempestActive(d), 'low hull active for enemy at 30');
    d.enemy.hull = 31;
    ok(!lowHullTempestActive(d), 'low hull inactive for enemy at 31');
    d.player.hull = LOW_HULL_TEMPEST;
    d.player.dead = true;
    ok(!lowHullTempestActive(d), 'low hull inactive when player dead');
    d.player.dead = false;
    d.player.hull = 31;
    d.enemy.hull = LOW_HULL_TEMPEST;
    d.enemy.dead = true;
    ok(!lowHullTempestActive(d), 'low hull inactive when enemy dead');
  }
  {
    const c = makeDuel(dw, 404, { enemyKind: 'cinder' });
    const th = lowHullThreshold(c.enemy);
    approx(th, 8.4, 1e-9, 'cinder low-hull threshold is 30% of 28 hull');
    ok(!lowHullTempestActive(c), 'cinder at full 28 hull is not low-hull');
    c.enemy.hull = th + 0.01;
    ok(!lowHullTempestActive(c), 'cinder above threshold is not low-hull');
    c.enemy.hull = th - 0.01;
    ok(lowHullTempestActive(c), 'cinder at/below threshold is low-hull');
    c.enemy.hull = 28;
    ok(!lowHullTempestActive(c), 'cinder restored to full is not low-hull');
  }
  {
    const enemyReload = (kind: 'duel' | 'barnacle', enemyHull: number, playerHull = 100) => {
      const d = makeDuel(dw, 402, { enemyKind: kind, enemyHull, playerHull });
      place(d, 0, 0, 0, 60, 0, 0);
      d.ai.tick = 1e9;
      d.enemy.reloadPort = 999;
      d.enemy.reloadStar = 0;
      d.ai.react = 0;
      let fired = false;
      for (let i = 0; i < 60 * 3 && !fired; i++) {
        const ev = stepDuel(d, idle, dt);
        if (ev.fired.some((f) => f.owner === 'enemy')) fired = true;
      }
      ok(fired, `enemy ${kind} fires at hull ${enemyHull}`);
      return d.enemy.reloadStar;
    };
    approx(enemyReload('duel', 30), BROADSIDE_RELOAD * LOW_HULL_RELOAD_MULT, 1e-9, 'low hull enemy reload 3.8');
    approx(enemyReload('duel', 31), BROADSIDE_RELOAD, 1e-9, 'enemy hull 31 reload 5');
    approx(enemyReload('barnacle', 30), ENEMY_PRESETS.barnacle.reload * LOW_HULL_RELOAD_MULT, 1e-9, 'low hull barnacle reload 6.08');
    approx(enemyReload('barnacle', 31), ENEMY_PRESETS.barnacle.reload, 1e-9, 'barnacle hull 31 reload 8');
    approx(enemyReload('duel', 100, 30), BROADSIDE_RELOAD, 1e-9, 'player low hull does not speed enemy reload');

    const pd = makeDuel(dw, 403, { playerHull: 30 });
    place(pd, 0, 0, 0, 80, 0, 0);
    silenceAi(pd);
    stepDuel(pd, { throttle: 0, rudder: 0, fire: true }, dt);
    approx(pd.player.reloadPort, BROADSIDE_RELOAD, 1e-9, 'low hull player keeps normal reload');
  }

  // E. Cinder fuse and blast.
  {
    const base = makeDuel(dw, 501, { enemyKind: 'cinder' });
    ok(base.enemy.hullMax === 28 && base.enemy.hull === 28, 'cinder hull 28');
    ok(base.preset.kind === 'cinder', 'cinder preset kind');
  }
  {
    const d = makeDuel(dw, 502, { enemyKind: 'cinder' });
    place(d, 0, 0, 0, 0, 25, Math.PI);
    let fuseFirst = -1;
    let fuseStep = -1;
    let explosionStep = -1;
    let explosion: ReturnType<typeof stepDuel>['explosions'][number] | null = null;
    let enemyFired = false;
    for (let i = 0; i < 60 * 11; i++) {
      const ev = stepDuel(d, idle, dt);
      if (ev.fired.some((f) => f.owner === 'enemy')) enemyFired = true;
      if (fuseFirst < 0 && d.enemyFuse >= 0) {
        fuseFirst = d.enemyFuse;
        fuseStep = i;
      }
      if (ev.explosions.length > 0) {
        explosion = ev.explosions[0];
        explosionStep = i;
        break;
      }
    }
    ok(fuseFirst > 0 && Math.abs(fuseFirst - CINDER_FUSE_TIME) <= dt + 1e-9, `cinder fuse starts at ${CINDER_FUSE_TIME}s (${fuseFirst.toFixed(3)})`);
    ok(explosion !== null, 'cinder blast fired');
    if (explosion) {
      const fuseTime = (explosionStep - fuseStep + 1) * dt;
      ok(Math.abs(fuseTime - CINDER_FUSE_TIME) <= 2 * dt + 1e-9, `cinder fuse lasts ${CINDER_FUSE_TIME}s (${fuseTime.toFixed(3)})`);
      ok(explosion.owner === 'enemy' && explosion.radius === CINDER_BLAST_RADIUS, 'cinder blast owner/radius');
      ok(explosion.hit === true && explosion.damage === CINDER_BLAST_DAMAGE, 'cinder close blast hits for 35');
      ok(d.player.hull === 65, 'cinder blast hull 100->65');
      ok(d.enemy.dead && d.outcome === 'win', 'cinder dies to own blast, player wins');
    }
    ok(!enemyFired, 'cinder never fires guns');
  }
  {
    const d = makeDuel(dw, 503, { enemyKind: 'cinder', playerMods: { firstHitHalf: true } });
    place(d, 0, 0, 0, 0, 25, Math.PI);
    let explosion: ReturnType<typeof stepDuel>['explosions'][number] | null = null;
    let fused = false;
    for (let i = 0; i < 60 * 11; i++) {
      if (fused) {
        d.player.x = d.enemy.x;
        d.player.z = d.enemy.z - 40;
      }
      const ev = stepDuel(d, idle, dt);
      if (d.enemyFuse >= 0) fused = true;
      if (ev.explosions.length > 0) {
        explosion = ev.explosions[0];
        break;
      }
    }
    ok(fused && explosion !== null, 'cinder far blast occurred');
    if (explosion) {
      ok(explosion.hit === false && explosion.damage === 0, 'cinder far blast misses');
      ok(d.player.hull === 100, 'far blast leaves player untouched');
      ok(d.enemy.dead && d.outcome === 'win', 'far blast still kills cinder');
      ok(!d.firstHitUsed, 'missed blast does not consume firstHitHalf');
    }
  }
  {
    const d = makeDuel(dw, 504, { enemyKind: 'cinder', playerHull: 20 });
    place(d, 0, 0, 0, 0, 25, Math.PI);
    let explosion: ReturnType<typeof stepDuel>['explosions'][number] | null = null;
    for (let i = 0; i < 60 * 11; i++) {
      const ev = stepDuel(d, idle, dt);
      if (ev.explosions.length > 0) {
        explosion = ev.explosions[0];
        break;
      }
    }
    ok(explosion !== null && explosion.hit === true, 'cinder lethal blast hit');
    ok(d.player.dead && d.player.hull === 0, 'cinder blast kills 20-hull player');
    ok(d.enemy.dead && d.outcome === 'lose', 'mutual destruction is a loss');
  }

  // Cinder sunk by gunfire while fuse is lit: no blast, fuse state cleared.
  {
    const d = makeDuel(dw, 1, { enemyKind: 'cinder', enemyHull: 1 });
    place(d, 0, 0, 0, 80, 0, 0);
    d.ai.tick = 1e9;
    d.enemyFuse = CINDER_FUSE_TIME;
    let explosions = 0;
    let ev = stepDuel(d, { throttle: 0, rudder: 0, fire: true }, dt);
    explosions += ev.explosions.length;
    for (let i = 0; i < 120 && d.enemy.hull > 0; i++) {
      ev = stepDuel(d, idle, dt);
      explosions += ev.explosions.length;
    }
    ok(ev.hits.some((h) => h.target === 'enemy'), 'cinder sunk by gunfire while fuse lit');
    ok(d.enemy.dead && d.outcome === 'win', 'cinder gunfire win before blast');
    ok(d.enemyFuse === -1, 'enemyFuse cleared when cinder sunk');
    ok(explosions === 0, 'no blast after cinder sunk');
  }

  // F. Enemy archetypes and AI.
  {
    ok(ENEMY_PRESETS.cinder.speed === 11 && ENEMY_PRESETS.cinder.hull === 28, 'cinder preset values');
    ok(
      ENEMY_PRESETS.longtom.reload === 6 &&
        ENEMY_PRESETS.longtom.minRange === 100 &&
        ENEMY_PRESETS.longtom.maxRange === 170 &&
        ENEMY_PRESETS.longtom.react === 0.3,
      'longtom preset values',
    );
    ok(
      ENEMY_PRESETS.barnacle.hull === 160 &&
        ENEMY_PRESETS.barnacle.speed === 6.5 &&
        ENEMY_PRESETS.barnacle.reload === 8 &&
        ENEMY_PRESETS.barnacle.damage === 9 &&
        ENEMY_PRESETS.barnacle.react === 1.4,
      'barnacle preset values',
    );
  }
  {
    const d = makeDuel(dw, 601);
    place(d, 0, 0, 0, 120, 0, 0);
    d.player.reloadPort = 0;
    d.player.reloadStar = 999;
    ok(pickFireSide(d.player, d.enemy.x, d.enemy.z, 100, 170) === 1, 'longtom arc accepts 120m');
    d.enemy.x = 90;
    ok(pickFireSide(d.player, d.enemy.x, d.enemy.z, 100, 170) === 0, 'longtom arc rejects 90m');
    d.enemy.x = 180;
    ok(pickFireSide(d.player, d.enemy.x, d.enemy.z, 100, 170) === 0, 'longtom arc rejects 180m');
    d.enemy.x = 160;
    ok(pickFireSide(d.player, d.enemy.x, d.enemy.z, 100, 170) === 1, 'longtom arc accepts 160m');
    ok(pickFireSide(d.player, d.enemy.x, d.enemy.z) === 0, 'default arc rejects 160m');
    ok(pickFireSide(d.player, d.enemy.x, d.enemy.z, BROADSIDE_MIN_RANGE, BROADSIDE_MAX_RANGE) === 0, 'default range max 150');
  }
  {
    const d = makeDuel(dw, 602, { enemyKind: 'longtom' });
    place(d, 0, 0, 0, 160, 0, 0);
    d.ai.state = 'broadside';
    d.ai.tick = 0;
    d.ai.react = 0;
    d.enemy.reloadPort = 999;
    d.enemy.reloadStar = 0;
    let fired = false;
    let fireDist = 0;
    for (let i = 0; i < 60 * 4 && !fired; i++) {
      const ev = stepDuel(d, idle, dt);
      if (ev.fired.some((f) => f.owner === 'enemy')) {
        fired = true;
        fireDist = distanceBetween(d.player, d.enemy);
      }
    }
    ok(fired && fireDist > 150 && fireDist <= ENEMY_PRESETS.longtom.maxRange, `longtom fires beyond 150m (${fireDist.toFixed(1)})`);
    approx(d.enemy.reloadStar, ENEMY_PRESETS.longtom.reload, 1e-9, 'longtom reload 6');
  }
  {
    const throttleAt = (dist: number) => {
      const d = makeDuel(dw, 603, { enemyKind: 'longtom' });
      place(d, 0, 0, 0, dist, 0, 0);
      d.ai.state = 'broadside';
      d.ai.tick = 0;
      d.ai.react = 0;
      d.enemy.reloadPort = 999;
      d.enemy.reloadStar = 0;
      stepDuel(d, idle, dt);
      return d.enemy.throttle;
    };
    ok(throttleAt(120) === 0, 'longtom throttle 0 inside 130m');
    approx(throttleAt(140), 0.4, 1e-9, 'longtom throttle 0.4 mid range');
    approx(throttleAt(155), 0.85, 1e-9, 'longtom throttle 0.85 beyond 150m');
  }
  {
    const d = makeDuel(dw, 604, { enemyKind: 'barnacle' });
    place(d, 0, 0, 0, 80, 0, 0);
    d.ai.state = 'broadside';
    d.ai.tick = 0;
    d.ai.react = 0;
    d.enemy.reloadPort = 3;
    d.enemy.reloadStar = 3;
    let sawCross = false;
    let sawApproach = false;
    let sawBroadside = false;
    let maxSpeed = 0;
    for (let i = 0; i < 60 * 4; i++) {
      stepDuel(d, idle, dt);
      if ((d.ai.state as string) === 'cross') sawCross = true;
      if ((d.ai.state as string) === 'approach') sawApproach = true;
      if ((d.ai.state as string) === 'broadside') sawBroadside = true;
      maxSpeed = Math.max(maxSpeed, d.enemy.speed);
    }
    ok(!sawCross && sawBroadside && !sawApproach, 'barnacle never crosses and holds broadside');
    ok(maxSpeed <= ENEMY_PRESETS.barnacle.speed + 1e-6, `barnacle speed capped (${maxSpeed.toFixed(2)})`);
  }
  {
    // Long-range Barnacle: stays broadside, never crosses/approaches, presents its side and closes.
    const d = makeDuel(dw, 607, { enemyKind: 'barnacle' });
    place(d, 0, 0, 0, 0, 200, Math.PI - Math.PI / 3);
    d.ai.tick = 0;
    d.enemy.reloadPort = 999;
    d.enemy.reloadStar = 999;
    const startDist = distanceBetween(d.player, d.enemy);
    stepDuel(d, idle, dt);
    ok(d.ai.state === 'broadside', 'barnacle at 200m is broadside after a tick');
    let badState = false;
    let minBearing = Infinity;
    for (let i = 0; i < 60 * 6; i++) {
      stepDuel(d, idle, dt);
      if (d.ai.state !== 'broadside') badState = true;
      if (i > 60) minBearing = Math.min(minBearing, Math.abs(bearingTo(d.enemy, d.player.x, d.player.z)));
    }
    const endDist = distanceBetween(d.player, d.enemy);
    ok(!badState, 'barnacle stays broadside at long range');
    ok(endDist < startDist - 10, `barnacle closes from 200m (${startDist.toFixed(1)} -> ${endDist.toFixed(1)})`);
    ok(minBearing > (45 * Math.PI) / 180, `barnacle presents its side at long range (${((minBearing * 180) / Math.PI).toFixed(1)} deg)`);

    const k = makeDuel(dw, 608, { enemyKind: 'barnacle' });
    place(k, 0, 0, 0, 0, 200, Math.PI - Math.PI / 3);
    k.ai.tick = 0;
    let kiteBad = false;
    for (let i = 0; i < 60 * 6; i++) {
      stepDuel(k, { throttle: 1, rudder: 0.3, fire: false }, dt);
      if (k.ai.state !== 'broadside') kiteBad = true;
    }
    ok(!kiteBad, 'barnacle stays broadside while player kites');
  }
  {
    // Non-finite hulls and mods fall back to safe finite defaults.
    const d = makeDuel(dw, 901, {
      playerHull: Number.NaN,
      enemyHull: Number.NaN,
      playerMods: { reloadMul: Number.NaN, turnMul: Number.POSITIVE_INFINITY },
    });
    ok(Number.isFinite(d.player.hull) && d.player.hull === 100, 'makeDuel NaN playerHull falls back to 100');
    ok(
      Number.isFinite(d.enemy.hull) && d.enemy.hull === ENEMY_PRESETS.duel.hull,
      'makeDuel NaN enemyHull falls back to preset hull',
    );
    ok(Number.isFinite(d.mods.reloadMul) && d.mods.reloadMul === 1, 'makeDuel NaN reloadMul falls back to 1');
    ok(Number.isFinite(d.mods.turnMul) && d.mods.turnMul === 1, 'makeDuel Infinity turnMul falls back to 1');
    const inf = makeDuel(dw, 902, {
      enemyKind: 'barnacle',
      playerHull: Number.POSITIVE_INFINITY,
      enemyHull: Number.POSITIVE_INFINITY,
    });
    ok(
      inf.player.hull === 100 && inf.enemy.hull === ENEMY_PRESETS.barnacle.hull,
      'makeDuel Infinity hulls clamp to max',
    );
    const cinderNan = makeDuel(dw, 903, { enemyKind: 'cinder', enemyHull: Number.NaN });
    ok(cinderNan.enemy.hull === 28, 'makeDuel cinder NaN enemyHull falls back to preset');
  }
  {
    const d = makeDuel(dw, 605, { enemyKind: 'barnacle' });
    place(d, 0, 0, 0, 80, 0, 0);
    d.ai.tick = 1e9;
    d.enemy.reloadPort = 999;
    d.enemy.reloadStar = 0;
    d.ai.react = 0;
    let fired = false;
    let shellCount = 0;
    let shellDamage: number[] = [];
    for (let i = 0; i < 60 * 5 && !fired; i++) {
      const ev = stepDuel(d, idle, dt);
      if (ev.fired.some((f) => f.owner === 'enemy')) {
        fired = true;
        shellCount = d.shells.length;
        shellDamage = d.shells.map((s) => s.damage);
      }
    }
    ok(fired, 'barnacle fires');
    ok(shellCount === 4 && shellDamage.every((v) => v === 9), 'barnacle shells deal 9');
    approx(d.enemy.reloadStar, ENEMY_PRESETS.barnacle.reload, 1e-9, 'barnacle reload 8');
    const hits: { damage: number; rake: boolean }[] = [];
    for (let i = 0; i < 120; i++) {
      const ev = stepDuel(d, idle, dt);
      for (const h of ev.hits) if (h.target === 'player') hits.push({ damage: h.damage, rake: h.rake });
    }
    ok(hits.length > 0, `barnacle landed hits (${hits.length})`);
    ok(hits.every((h) => h.damage === 9 && h.rake === false), 'barnacle hits deal 9 non-rake');
  }
  {
    const d = makeDuel(dw, 606, { enemyKind: 'cinder' });
    place(d, 0, 0, 0, 0, 110, Math.PI);
    let sawApproach = false;
    let otherState = false;
    let enemyFired = false;
    let maxSpeed = 0;
    let fuseDist = -1;
    for (let i = 0; i < 60 * 13; i++) {
      const ev = stepDuel(d, idle, dt);
      if (d.outcome === null) {
        if (d.ai.state === 'approach') sawApproach = true;
        else otherState = true;
      }
      if (ev.fired.some((f) => f.owner === 'enemy')) enemyFired = true;
      maxSpeed = Math.max(maxSpeed, d.enemy.speed);
      if (fuseDist < 0 && d.enemyFuse >= 0) fuseDist = distanceBetween(d.player, d.enemy);
      if (ev.explosions.length > 0) break;
    }
    ok(sawApproach && !otherState, 'cinder AI stays in approach');
    ok(!enemyFired, 'cinder AI never fires guns');
    ok(maxSpeed > ENEMY_PRESETS.cinder.speed - 0.1 && maxSpeed <= ENEMY_PRESETS.cinder.speed + 1e-6, `cinder speed reaches 11 (${maxSpeed.toFixed(2)})`);
    ok(fuseDist > 0 && fuseDist <= CINDER_FUSE_DIST + 1e-6, `cinder fuse triggers at <=30m (${fuseDist.toFixed(2)})`);
  }
  {
    const enemyShot = (seed: number, dist: number, playerReload: number) => {
      const d = makeDuel(dw, seed);
      place(d, 0, 0, 0, dist, 0, 0);
      d.ai.tick = 1e9;
      d.enemy.reloadPort = 999;
      d.enemy.reloadStar = 0;
      d.ai.react = 0;
      d.player.reloadPort = playerReload;
      d.player.reloadStar = playerReload;
      for (let i = 0; i < 60 * 3; i++) {
        const ev = stepDuel(d, idle, dt);
        const f = ev.fired.find((e) => e.owner === 'enemy');
        if (f) return { d, double: f.double, shells: d.shells.map((s) => s.damage), reload: d.enemy.reloadStar };
      }
      return null;
    };
    const near = enemyShot(701, 55, 8);
    ok(near !== null && near.double === true, 'enemy AI doubles inside 65m while player reloads');
    if (near) {
      ok(near.shells.length === 8 && near.shells.every((v) => v === 5), 'enemy double shot 8 shells of 5');
      approx(near.reload, DOUBLE_RELOAD, 1e-9, 'enemy double reload 7.5');
    }
    const far = enemyShot(702, 80, 8);
    ok(far !== null && far.double === false, 'enemy AI single-shot beyond 65m');
    if (far) {
      ok(far.shells.length === 4 && far.shells.every((v) => v === 6), 'enemy single shot 4 shells of 6');
      approx(far.reload, BROADSIDE_RELOAD, 1e-9, 'enemy single reload 5');
    }
    const ready = enemyShot(703, 55, 0);
    ok(ready !== null && ready.double === false, 'enemy AI single-shot when player batteries loaded');
    if (ready) ok(ready.shells.length === 4 && ready.shells.every((v) => v === 6), 'ready-player enemy shot 4 shells of 6');
  }
  {
    const runPath = (kind: 'duel' | 'cinder', seed: number, doubleShot: boolean) => {
      const d = makeDuel(dw, seed, { enemyKind: kind });
      place(d, 0, 0, 0, 80, 0, 0);
      let eventCount = 0;
      for (let i = 0; i < 240; i++) {
        const ev = stepDuel(
          d,
          { throttle: 0.5, rudder: i % 60 < 30 ? 1 : -1, fire: i % 90 === 0, doubleShot },
          dt,
        );
        eventCount += ev.fired.length + ev.hits.length + ev.splashes.length + ev.explosions.length;
      }
      return { d, eventCount };
    };
    for (const [kind, seed, dbl] of [
      ['duel', 801, true],
      ['cinder', 802, true],
    ] as const) {
      const a = runPath(kind, seed, dbl);
      const b = runPath(kind, seed, dbl);
      approx(a.d.player.x, b.d.player.x, 1e-9, `${kind} deterministic player x`);
      approx(a.d.player.z, b.d.player.z, 1e-9, `${kind} deterministic player z`);
      approx(a.d.enemy.x, b.d.enemy.x, 1e-9, `${kind} deterministic enemy x`);
      approx(a.d.enemy.hull, b.d.enemy.hull, 1e-9, `${kind} deterministic enemy hull`);
      approx(a.d.player.hull, b.d.player.hull, 1e-9, `${kind} deterministic player hull`);
      ok(a.d.shells.length === b.d.shells.length, `${kind} deterministic shells count`);
      ok(a.d.outcome === b.d.outcome && a.eventCount === b.eventCount, `${kind} deterministic events/outcome`);
    }
  }

  // G. Ladder data and helpers.
  {
    ok(RUN_LENGTH === 3 && RUN_STAGES.length === 3, 'ladder length 3');
    ok(RUN_STAGES.map((s) => s.id).join(',') === 'cinder,longtom,barnacle', 'ladder stage order');
    ok(
      RUN_STAGES.every((s) => s.enemyKind === s.id && s.captain.length > 0 && s.shipName.length > 0 && s.title.length > 0),
      'ladder stage identity fields',
    );
    ok(
      RUN_STAGES.every((s) => s.intro.length > 0 && s.win.length > 0 && s.loss.length > 0),
      'ladder stage text fields nonempty',
    );
    ok(
      REFITS.map((r) => r.id).join(',') === 'quick_powder,plated_hull,sharp_helm' && REFITS.every((r) => r.name.length > 0),
      'refit ids and names',
    );
    ok(REPAIR_AMOUNT === 25, 'repair amount 25');
    ok(RUN_BEST_KEY === 'galetide.run.best' && RUN_STREAK_KEY === 'galetide.run.streak', 'run storage keys');

    const base: PlayerMods = { reloadMul: 1, turnMul: 1, firstHitHalf: false };
    const powder = applyRefit(base, 'quick_powder');
    ok(powder !== base && base.reloadMul === 1 && base.turnMul === 1 && base.firstHitHalf === false, 'applyRefit does not mutate');
    approx(powder.reloadMul, 0.85, 1e-12, 'quick powder reloadMul 0.85');
    ok(powder.firstHitHalf === false && powder.turnMul === 1, 'quick powder keeps other mods');
    const plated = applyRefit(base, 'plated_hull');
    ok(plated.firstHitHalf === true && plated.reloadMul === 1 && plated.turnMul === 1, 'plated hull firstHitHalf');
    const helm = applyRefit(base, 'sharp_helm');
    approx(helm.turnMul, 1.25, 1e-12, 'sharp helm turnMul 1.25');
    const stacked = applyRefit(powder, 'quick_powder');
    approx(stacked.reloadMul, 0.7225, 1e-12, 'quick powder stacks to 0.7225');
    const unknown = applyRefit(base, 'not_a_refit' as RefitId);
    ok(unknown !== base && unknown.reloadMul === 1 && unknown.turnMul === 1 && unknown.firstHitHalf === false, 'unknown refit returns copy');

    ok(applyRepair(90) === 100, 'repair caps at 100');
    ok(applyRepair(10) === 35, 'repair adds 25');
    ok(applyRepair(200) === 100, 'repair caps high input');
    ok(applyRepair(-100) === 0, 'repair clamps negative result');
    ok(applyRepair(-10) === 15, 'repair adds to negative hull then clamps');
    ok(applyRepair(Number.NaN) === 25, 'repair NaN treated as 0 + 25');
    ok(applyRepair(Number.POSITIVE_INFINITY) === 100, 'repair Infinity clamps to 100');

    const ladderMods: PlayerMods = { reloadMul: 0.85, turnMul: 1.25, firstHitHalf: true };
    const opts0 = stageDuelOptions(0, 42, ladderMods);
    ok(opts0.enemyKind === 'cinder' && opts0.playerHull === 42, 'stage 0 options');
    ok(stageDuelOptions(1, 42, ladderMods).enemyKind === 'longtom', 'stage 1 options');
    ok(stageDuelOptions(2, 42, ladderMods).enemyKind === 'barnacle', 'stage 2 options');
    ok(stageDuelOptions(-1, 42, ladderMods).enemyKind === 'cinder', 'stage index clamps low');
    ok(stageDuelOptions(99, 42, ladderMods).enemyKind === 'barnacle', 'stage index clamps high');
    ok(stageDuelOptions(1.9, 42, ladderMods).enemyKind === 'longtom', 'stage index truncates');
    ok(stageDuelOptions(Number.NaN, 42, ladderMods).enemyKind === 'cinder', 'stage index NaN falls back');
    ok(stageDuelOptions(0, -5, ladderMods).playerHull === 1, 'stage hull clamps low to 1');
    ok(stageDuelOptions(0, 0, ladderMods).playerHull === 1, 'stage hull 0 clamps to 1');
    ok(stageDuelOptions(0, 150, ladderMods).playerHull === 100, 'stage hull clamps high to 100');
    ok(stageDuelOptions(0, Number.NaN, ladderMods).playerHull === 100, 'stage hull NaN falls back to 100');
    ok(stageDuelOptions(0, Number.POSITIVE_INFINITY, ladderMods).playerHull === 100, 'stage hull Infinity falls back to 100');
    const nanMods: PlayerMods = { reloadMul: Number.NaN, turnMul: Number.POSITIVE_INFINITY, firstHitHalf: false };
    const nanStage = stageDuelOptions(0, 42, nanMods);
    ok(nanStage.playerMods?.reloadMul === 1, 'stage options NaN reloadMul falls back to 1');
    ok(nanStage.playerMods?.turnMul === 1, 'stage options Infinity turnMul falls back to 1');
    const copied = stageDuelOptions(0, 42, ladderMods).playerMods;
    ok(copied !== undefined && copied !== ladderMods, 'stage options copies playerMods');
    if (copied) {
      approx(copied.reloadMul!, 0.85, 1e-12, 'stage options mods reloadMul');
      approx(copied.turnMul!, 1.25, 1e-12, 'stage options mods turnMul');
      ok(copied.firstHitHalf === true, 'stage options mods firstHitHalf');
    }
    ladderMods.reloadMul = 0;
    if (copied) approx(copied.reloadMul!, 0.85, 1e-12, 'stage options mods detached from input');

    ok(stageSeed(1234, 0) === stageSeed(1234, 0), 'stage seed deterministic');
    ok(stageSeed(1234, 0) === 1234 >>> 0, 'stage seed base');
    ok(stageSeed(1234, 1) === (1234 + 7919) >>> 0, 'stage seed offset 1');
    ok(new Set([stageSeed(1234, 0), stageSeed(1234, 1), stageSeed(1234, 2)]).size === 3, 'stage seeds distinct');
  }

  // H. Simple deterministic broadside bot sanity across the three ladder stages.
  {
    const botMods: PlayerMods = { reloadMul: 1, turnMul: 1, firstHitHalf: false };
    const stats: string[] = [];
    for (let stage = 0; stage < RUN_LENGTH; stage++) {
      const d = makeDuel(dw, stageSeed(20261215, stage), stageDuelOptions(stage, 100, botMods));
      const cap = 60 * 120;
      let steps = 0;
      let salvos = 0;
      let hits = 0;
      let finite = true;
      for (; steps < cap && d.outcome === null; steps++) {
        const ang = bearingTo(d.player, d.enemy.x, d.enemy.z);
        const portReady = d.player.reloadPort <= 0;
        const starReady = d.player.reloadStar <= 0;
        // Cinder: hold the preferred broadside instead of spinning to a cold starboard battery.
        const side = stage === 0
          ? (ang >= 0 ? 1 : -1)
          : (portReady && !starReady ? 1 : starReady && !portReady ? -1 : ang >= 0 ? 1 : -1);
        const toTarget = Math.atan2(d.enemy.x - d.player.x, d.enemy.z - d.player.z);
        const desiredYaw = toTarget - side * (Math.PI / 2);
        const rudder = Math.max(-1, Math.min(1, wrapAngle(desiredYaw - d.player.yaw) * 3));
        const dist = distanceBetween(d.player, d.enemy);
        const throttle = stage === 0 ? 0.45 : dist > 100 ? 1 : dist < 40 ? 0.2 : 0.45;
        const fire = pickFireSide(d.player, d.enemy.x, d.enemy.z) !== 0;
        const ev = stepDuel(d, { throttle, rudder, fire }, dt);
        for (const f of ev.fired) if (f.owner === 'player') salvos++;
        for (const h of ev.hits) if (h.target === 'enemy') hits++;
        if (!Number.isFinite(d.player.x + d.player.z + d.player.yaw + d.player.hull + d.enemy.x + d.enemy.z + d.enemy.hull + d.t)) {
          finite = false;
        }
      }
      ok(finite, `bot stage ${stage} state finite`);
      ok(d.outcome === 'win', `bot stage ${stage} wins (${d.outcome ?? 'timeout'})`);
      ok(hits > 0, `bot stage ${stage} lands player hits`);
      stats.push(
        `${RUN_STAGES[stage].id}:${d.outcome ?? 'timeout'}@${(steps * dt).toFixed(1)}s salvos=${salvos} hits=${hits} php=${d.player.hull.toFixed(0)} ehp=${d.enemy.hull.toFixed(0)}`,
      );
    }
    ok(stats[0] === 'cinder:win@10.2s salvos=2 hits=4 php=100 ehp=0', 'bot cinder baseline unchanged');
    ok(stats[1] === 'longtom:win@35.5s salvos=5 hits=15 php=100 ehp=0', 'bot longtom baseline unchanged');
    ok(stats[2] === 'barnacle:win@72.0s salvos=11 hits=27 php=18 ehp=0', 'bot barnacle baseline unchanged');
    console.log(`bot: ${stats.join(' | ')}`);
  }
}

// --- duel hazards: reefs + telegraphed lightning ---
{
  const dw = makeDuelWaveSet(20261215);
  const dt = DUEL_FIXED_DT;
  const idle = { throttle: 0, rudder: 0, fire: false };
  const place = (d: DuelState, px: number, pz: number, pyaw: number, ex: number, ez: number, eyaw: number) => {
    d.player.x = px;
    d.player.z = pz;
    d.player.yaw = pyaw;
    d.player.speed = 0;
    d.player.throttle = 0;
    d.player.reloadPort = 0;
    d.player.reloadStar = 0;
    d.enemy.x = ex;
    d.enemy.z = ez;
    d.enemy.yaw = eyaw;
    d.enemy.speed = 0;
    d.enemy.throttle = 0;
    d.enemy.reloadPort = 0;
    d.enemy.reloadStar = 0;
  };
  const silenceAi = (d: DuelState) => {
    d.ai.tick = 1e9;
    d.enemy.reloadPort = 999;
    d.enemy.reloadStar = 999;
    d.lightning.nextAt = Infinity;
  };
  const segDist = (px: number, pz: number, ax: number, az: number, bx: number, bz: number): number => {
    const dx = bx - ax;
    const dz = bz - az;
    const l2 = dx * dx + dz * dz;
    let t = l2 > 1e-12 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
  };

  // 1. makeReefs layout invariants across seeds, plus hazards-off default.
  {
    const layouts = new Set<string>();
    for (let seed = 1; seed <= 20; seed++) {
      const a = makeReefs(seed);
      const b = makeReefs(seed);
      ok(JSON.stringify(a) === JSON.stringify(b), `makeReefs deterministic seed ${seed}`);
      layouts.add(JSON.stringify(a));
      ok(a.length === REEF_COUNT, `makeReefs seed ${seed} length ${REEF_COUNT}`);
      for (const r of a) {
        ok(
          r.radius >= REEF_MIN_RADIUS && r.radius <= REEF_MAX_RADIUS,
          `reef radius in [${REEF_MIN_RADIUS},${REEF_MAX_RADIUS}] (${r.radius})`,
        );
        ok(Number.isFinite(r.height) && r.height > 0, 'reef height finite/positive');
        approx(r.height, 5 + r.radius * 0.75, 1e-9, 'reef height 5 + 0.75*radius');
        const dist = Math.hypot(r.x, r.z);
        ok(dist >= REEF_MIN_DIST - 1e-9 && dist <= REEF_MAX_DIST + 1e-9, `reef center dist in range (${dist.toFixed(1)})`);
        ok(
          Math.hypot(r.x, r.z + 55) >= REEF_SPAWN_CLEARANCE - 1e-9,
          'reef clear of player start',
        );
        ok(
          Math.hypot(r.x, r.z - 55) >= REEF_SPAWN_CLEARANCE - 1e-9,
          'reef clear of enemy start',
        );
        ok(
          segDist(r.x, r.z, 0, -55, 0, 55) >= r.radius + 18 - 1e-9,
          `reef clear of opening lane (${segDist(r.x, r.z, 0, -55, 0, 55).toFixed(1)})`,
        );
      }
      for (let i = 0; i < a.length; i++) {
        for (let j = i + 1; j < a.length; j++) {
          ok(
            Math.hypot(a[i].x - a[j].x, a[i].z - a[j].z) >= REEF_MIN_SEP - 1e-9,
            `reef pair separation >= ${REEF_MIN_SEP}`,
          );
        }
      }
    }
    ok(layouts.size > 1, 'makeReefs varies across seeds');

    const off = makeDuel(dw, 20261215);
    ok(off.reefs.length === 0, 'hazards default off: no reefs');
    ok(off.lightning.nextAt === Infinity, 'hazards default off: lightning nextAt Infinity');
    ok(off.lightning.zone === null && off.lightning.strikesDone === 0, 'hazards default off: lightning idle');
    let hazardEvents = 0;
    for (let i = 0; i < 60 * 15; i++) {
      const ev = stepDuel(off, idle, dt);
      hazardEvents += ev.hazards.length;
    }
    ok(hazardEvents === 0, 'hazards default off: no hazard events over 15s idle');
  }

  // 2. Hazards-on initial state and deterministic setup.
  {
    const a = makeDuel(dw, 20261215, { hazards: true });
    const b = makeDuel(dw, 20261215, { hazards: true });
    ok(a.reefs.length === REEF_COUNT, 'hazards on: 4 reefs');
    ok(JSON.stringify(a.reefs) === JSON.stringify(b.reefs), 'hazards on: reefs deterministic by seed');
    ok(a.lightning.nextAt >= 10 && a.lightning.nextAt <= 12, `lightning nextAt in [10,12] (${a.lightning.nextAt})`);
    ok(a.lightning.nextGap >= 10 && a.lightning.nextGap <= 14, `lightning nextGap in [10,14] (${a.lightning.nextGap})`);
    ok(a.lightning.strikesDone === 0 && a.lightning.zone === null, 'lightning starts idle');
    ok(
      a.lightning.nextAt === b.lightning.nextAt && a.lightning.nextGap === b.lightning.nextGap,
      'lightning schedule deterministic by seed',
    );
  }

  // 3. Reef ship collision: damage, slow, push-out, cooldown, re-hit.
  {
    const d = makeDuel(dw, 3101, { hazards: true });
    place(d, 100, -14, 0, -250, -250, 0);
    d.reefs = [{ x: 100, z: 0, radius: 6, height: 9 }];
    silenceAi(d);
    d.player.speed = 8;
    const ev = stepDuel(d, idle, dt);
    const hit = ev.hazards.find((h) => h.kind === 'reefShipHit');
    ok(hit !== undefined && hit.kind === 'reefShipHit', 'reef collision emits reefShipHit');
    if (hit && hit.kind === 'reefShipHit') {
      ok(hit.target === 'player' && hit.damage === REEF_DAMAGE, 'reef hit target player damage 15');
    }
    ok(d.player.hull === 85, 'reef hit player hull 100 -> 85');
    ok(d.player.speed <= 4, `reef hit halves speed (${d.player.speed.toFixed(2)})`);
    ok(
      Math.hypot(d.player.x - 100, d.player.z) >= 6 + REEF_SHIP_RADIUS - 1e-9,
      'reef hit pushes ship to boundary',
    );
    approx(d.reefCooldown[0], REEF_HIT_COOLDOWN, 1e-12, 'reef hit starts 1.2s cooldown');

    const ev2 = stepDuel(d, idle, dt);
    ok(!ev2.hazards.some((h) => h.kind === 'reefShipHit'), 'reef cooldown blocks immediate re-hit');
    ok(d.player.hull === 85, 'no damage during reef cooldown');

    // Hold at the exact boundary for >cooldown: no new hit.
    d.player.x = 100;
    d.player.z = -18;
    d.player.speed = 0;
    d.player.throttle = 0;
    let cooldownHits = 0;
    for (let i = 0; i < 80; i++) {
      const e = stepDuel(d, idle, dt);
      if (e.hazards.some((h) => h.kind === 'reefShipHit')) cooldownHits++;
    }
    ok(cooldownHits === 0 && d.player.hull === 85, 'boundary contact after cooldown deals no damage');
    ok(d.reefCooldown[0] === 0, 'reef cooldown expired');

    // Move back inside after cooldown: second hit lands.
    d.player.x = 100;
    d.player.z = -14;
    const ev3 = stepDuel(d, idle, dt);
    ok(ev3.hazards.some((h) => h.kind === 'reefShipHit'), 'reef re-hit after cooldown');
    ok(d.player.hull === 70, 'second reef hit player hull 85 -> 70');
  }
  {
    const d = makeDuel(dw, 3102, { hazards: true, playerMods: { firstHitHalf: true } });
    place(d, 100, -14, 0, -250, -250, 0);
    d.reefs = [{ x: 100, z: 0, radius: 6, height: 9 }];
    silenceAi(d);
    const ev = stepDuel(d, idle, dt);
    const hit = ev.hazards.find((h) => h.kind === 'reefShipHit');
    ok(hit !== undefined && hit.kind === 'reefShipHit' && hit.damage === 8, 'firstHitHalf reef damage 8');
    ok(d.player.hull === 92, 'firstHitHalf reef hull 100 -> 92');
    ok(d.firstHitUsed, 'firstHitHalf guard consumed by reef');
  }

  // 4. Reefs block player shells: no hits/splashes, only reefShellHit events.
  {
    const d = makeDuel(dw, 3103, { hazards: true });
    place(d, 0, 0, 0, 80, 0, 0);
    d.reefs = [{ x: 40, z: 0, radius: 8, height: 20 }];
    silenceAi(d);
    let reefHits = 0;
    let enemyHits = 0;
    let splashes = 0;
    let fired = 0;
    const ev0 = stepDuel(d, { throttle: 0, rudder: 0, fire: true }, dt);
    fired += ev0.fired.length;
    for (const h of ev0.hazards) {
      if (h.kind === 'reefShellHit' && h.owner === 'player') reefHits++;
    }
    for (const h of ev0.hits) if (h.target === 'enemy') enemyHits++;
    splashes += ev0.splashes.length;
    for (let i = 0; i < 300 && d.shells.length > 0; i++) {
      const ev = stepDuel(d, idle, dt);
      for (const h of ev.hazards) {
        if (h.kind === 'reefShellHit' && h.owner === 'player') reefHits++;
      }
      for (const h of ev.hits) if (h.target === 'enemy') enemyHits++;
      splashes += ev.splashes.length;
    }
    ok(fired === 1, 'reef block test fired one broadside');
    ok(reefHits >= 1, `shells hit reef (${reefHits} events)`);
    ok(enemyHits === 0, 'no shells reached enemy through reef');
    ok(splashes === 0, 'no water splashes for reef-blocked shells');
    ok(d.enemy.hull === 100, 'enemy hull unchanged behind reef');
  }

  // 5. Natural lightning schedule, telegraph, damage, reload penalty.
  {
    const d = makeDuel(dw, 3104, { hazards: true });
    d.ai.tick = 1e9;
    const nextAt0 = d.lightning.nextAt;
    type WarnRec = { target: 'player' | 'enemy'; x: number; z: number; radius: number; duration: number; t: number };
    type StrikeRec = {
      x: number; y: number; z: number; radius: number;
      playerHit: boolean; enemyHit: boolean; playerDamage: number; enemyDamage: number;
      reloadPenalty: number; t: number; pHull: number; eHull: number;
      pPort: number; pStar: number; ePort: number; eStar: number;
    };
    const warns: WarnRec[] = [];
    const strikes: StrikeRec[] = [];
    for (let i = 0; i < 60 * 45; i++) {
      const ev = stepDuel(d, idle, dt);
      for (const h of ev.hazards) {
        if (h.kind === 'lightningWarn') {
          warns.push({ target: h.target, x: h.x, z: h.z, radius: h.radius, duration: h.duration, t: d.t });
        } else if (h.kind === 'lightningStrike') {
          strikes.push({
            x: h.x, y: h.y, z: h.z, radius: h.radius,
            playerHit: h.playerHit, enemyHit: h.enemyHit,
            playerDamage: h.playerDamage, enemyDamage: h.enemyDamage,
            reloadPenalty: h.reloadPenalty, t: d.t,
            pHull: d.player.hull, eHull: d.enemy.hull,
            pPort: d.player.reloadPort, pStar: d.player.reloadStar,
            ePort: d.enemy.reloadPort, eStar: d.enemy.reloadStar,
          });
        }
      }
    }
    ok(warns.length === 2, `natural lightning emits 2 warns (${warns.length})`);
    ok(strikes.length === 2, `natural lightning emits 2 strikes (${strikes.length})`);
    if (warns.length === 2 && strikes.length === 2) {
      approx(warns[0].t, nextAt0, dt + 1e-9, 'first lightning warn at nextAt');
      ok(warns[0].target === 'player', 'first warn targets player');
      approx(warns[0].x, 0, 1e-6, 'first warn x centered on player');
      approx(warns[0].z, -55, 1e-6, 'first warn z centered on player');
      ok(warns[0].radius === LIGHTNING_RADIUS && warns[0].duration === LIGHTNING_TELEGRAPH, 'warn radius/duration');
      ok(warns[1].target === 'enemy', 'second warn targets enemy');
      approx(warns[1].x, 0, 1e-6, 'second warn x centered on enemy');
      approx(warns[1].z, 55, 1e-6, 'second warn z centered on enemy');
      ok(warns[1].t > strikes[0].t, 'second warn follows first strike');
      approx(strikes[0].t - warns[0].t, LIGHTNING_TELEGRAPH, 1e-9, 'first lightning telegraph lasts exactly 2.8s');
      approx(strikes[1].t - warns[1].t, LIGHTNING_TELEGRAPH, 1e-9, 'second lightning telegraph lasts exactly 2.8s');
      ok(
        Math.round((strikes[0].t - warns[0].t) / dt) === 168 &&
          Math.round((strikes[1].t - warns[1].t) / dt) === 168,
        'lightning strikes resolve at 168 steps (2.800s)',
      );

      ok(strikes[0].playerHit && !strikes[0].enemyHit, 'first strike hits only player');
      ok(strikes[0].playerDamage === LIGHTNING_DAMAGE && strikes[0].enemyDamage === 0, 'first strike deals 20 to player');
      ok(strikes[0].pHull === 80 && strikes[0].eHull === 100, 'first strike hulls 80/100');
      approx(strikes[0].pPort, LIGHTNING_RELOAD_PENALTY, 1e-9, 'first strike adds port reload penalty 2.0');
      approx(strikes[0].pStar, LIGHTNING_RELOAD_PENALTY, 1e-9, 'first strike adds star reload penalty 2.0');
      approx(strikes[0].ePort, 0, 1e-9, 'first strike leaves enemy reload untouched');

      ok(strikes[1].enemyHit && !strikes[1].playerHit, 'second strike hits only enemy');
      ok(strikes[1].enemyDamage === LIGHTNING_DAMAGE && strikes[1].playerDamage === 0, 'second strike deals 20 to enemy');
      ok(strikes[1].eHull === 80 && strikes[1].pHull === 80, 'second strike hulls 80/80');
      approx(strikes[1].ePort, LIGHTNING_RELOAD_PENALTY, 1e-9, 'second strike adds enemy port reload penalty 2.0');
      approx(strikes[1].eStar, LIGHTNING_RELOAD_PENALTY, 1e-9, 'second strike adds enemy star reload penalty 2.0');
      approx(strikes[1].pPort, 0, 1e-9, 'second strike leaves player port reload untouched');
      ok(strikes[0].radius === LIGHTNING_RADIUS && strikes[0].reloadPenalty === LIGHTNING_RELOAD_PENALTY, 'strike fields');
    }
    ok(d.lightning.strikesDone === LIGHTNING_MAX_STRIKES, 'strikesDone reaches max 2');
    ok(d.lightning.nextAt === Infinity && d.lightning.zone === null, 'lightning stops after 2 strikes');
  }
  {
    const d = makeDuel(dw, 3105, { hazards: true, playerMods: { firstHitHalf: true } });
    silenceAi(d);
    d.lightning.zone = { x: d.player.x, z: d.player.z, radius: LIGHTNING_RADIUS, timer: 0.05, target: 'player' };
    let strike: ReturnType<typeof stepDuel>['hazards'][number] | undefined;
    for (let i = 0; i < 20 && !strike; i++) {
      const ev = stepDuel(d, idle, dt);
      strike = ev.hazards.find((h) => h.kind === 'lightningStrike');
    }
    ok(strike !== undefined && strike.kind === 'lightningStrike', 'firstHitHalf lightning strike occurred');
    if (strike && strike.kind === 'lightningStrike') {
      ok(strike.playerHit && strike.playerDamage === 10, 'firstHitHalf lightning deals 10');
    }
    ok(d.player.hull === 90, 'firstHitHalf lightning hull 100 -> 90');
    ok(d.firstHitUsed, 'firstHitHalf guard consumed by lightning');
  }
  {
    const d = makeDuel(dw, 3106, { hazards: true, playerMods: { firstHitHalf: true } });
    silenceAi(d);
    d.lightning.zone = { x: 200, z: 200, radius: LIGHTNING_RADIUS, timer: 0.05, target: 'player' };
    let strike: ReturnType<typeof stepDuel>['hazards'][number] | undefined;
    for (let i = 0; i < 20 && !strike; i++) {
      const ev = stepDuel(d, idle, dt);
      strike = ev.hazards.find((h) => h.kind === 'lightningStrike');
    }
    ok(strike !== undefined && strike.kind === 'lightningStrike', 'missed lightning strike occurred');
    if (strike && strike.kind === 'lightningStrike') {
      ok(!strike.playerHit && !strike.enemyHit, 'missed lightning hits neither ship');
      ok(strike.playerDamage === 0 && strike.enemyDamage === 0, 'missed lightning deals 0 damage');
    }
    ok(d.player.hull === 100 && d.enemy.hull === 100, 'missed lightning leaves hulls 100');
    ok(!d.firstHitUsed, 'missed lightning does not consume firstHitHalf');
  }

  // 6. AI clears a telegraphed lightning zone centered on itself.
  {
    const d = makeDuel(dw, 3107, { hazards: true, enemyKind: 'barnacle' });
    d.reefs = [];
    d.ai.tick = 0;
    d.enemy.speed = ENEMY_PRESETS.barnacle.speed;
    d.enemy.throttle = 1;
    d.lightning.nextAt = Infinity;
    const sx = d.enemy.x;
    const sz = d.enemy.z;
    d.lightning.zone = { x: sx, z: sz, radius: LIGHTNING_RADIUS, timer: LIGHTNING_TELEGRAPH, target: 'enemy' };
    let strike: ReturnType<typeof stepDuel>['hazards'][number] | undefined;
    for (let i = 0; i < 60 * 5 && !strike; i++) {
      const ev = stepDuel(d, idle, dt);
      strike = ev.hazards.find((h) => h.kind === 'lightningStrike');
    }
    ok(strike !== undefined && strike.kind === 'lightningStrike', 'AI lightning zone struck');
    if (strike && strike.kind === 'lightningStrike') {
      ok(!strike.enemyHit, 'AI escaped lightning zone');
      ok(strike.enemyDamage === 0, 'AI took no lightning damage');
    }
    ok(d.enemy.hull === ENEMY_PRESETS.barnacle.hull, 'AI hull untouched by lightning');
    ok(
      Math.hypot(d.enemy.x - sx, d.enemy.z - sz) > LIGHTNING_RADIUS,
      `AI moved outside lightning radius (${Math.hypot(d.enemy.x - sx, d.enemy.z - sz).toFixed(1)}m)`,
    );
  }

  // 7. AI line-of-fire blocked by a reef; clears once reef removed.
  {
    const d = makeDuel(dw, 3108, { hazards: true });
    place(d, 0, 0, 0, 80, 0, 0);
    d.reefs = [{ x: 40, z: 0, radius: 7, height: 10 }];
    d.ai.tick = 1e9;
    d.ai.react = 0;
    d.enemy.reloadPort = 999;
    d.enemy.reloadStar = 0;
    d.lightning.nextAt = Infinity;
    let enemyFired = false;
    for (let i = 0; i < 120; i++) {
      const ev = stepDuel(d, idle, dt);
      if (ev.fired.some((f) => f.owner === 'enemy')) enemyFired = true;
    }
    ok(!enemyFired, 'reef blocks AI line of fire');
    d.reefs = [];
    d.enemy.reloadStar = 0;
    d.ai.react = 0;
    for (let i = 0; i < 60 && !enemyFired; i++) {
      const ev = stepDuel(d, idle, dt);
      if (ev.fired.some((f) => f.owner === 'enemy')) enemyFired = true;
    }
    ok(enemyFired, 'AI fires once reef line-of-fire blocker removed');
  }

  // AI steers around a reef directly ahead (long run: approaches, passes, clears).
  {
    const d = makeDuel(dw, 3109, { hazards: true });
    place(d, 0, 100, Math.PI, 0, 0, 0);
    const reef = { x: 0, z: 40, radius: 7, height: 10 };
    d.reefs = [reef];
    d.ai.tick = 0;
    d.ai.react = 0;
    d.enemy.reloadPort = 999;
    d.enemy.reloadStar = 999;
    d.lightning.nextAt = Infinity;
    let reefHits = 0;
    let minDist = Infinity;
    let passedReef = false;
    const boundary = reef.radius + REEF_SHIP_RADIUS;
    for (let i = 0; i < 60 * 10; i++) {
      const ev = stepDuel(d, idle, dt);
      if (ev.hazards.some((h) => h.kind === 'reefShipHit' && h.target === 'enemy')) reefHits++;
      minDist = Math.min(minDist, Math.hypot(d.enemy.x - reef.x, d.enemy.z - reef.z));
      if (d.enemy.z > reef.z) passedReef = true;
    }
    ok(reefHits === 0, 'AI does not run into reef ahead');
    ok(d.enemy.hull === 100, 'AI hull untouched by reef');
    ok(minDist >= boundary - 1e-9, `AI stays outside reef boundary (${minDist.toFixed(1)}m)`);
    ok(minDist < boundary + 10, `AI approaches within influence range of reef (${minDist.toFixed(1)}m)`);
    ok(minDist < 40 - 1, `AI closes on reef from rest (${minDist.toFixed(1)}m < 39)`);
    ok(passedReef, 'AI passes the reef');
    ok(
      Math.abs(bearingTo(d.enemy, d.player.x, d.player.z)) < Math.PI / 3,
      'AI resumes normal pursuit after clearing the reef',
    );
  }
  {
    // Reef cooldown: push-out always runs; only damage/slow/event are gated by cooldown.
    const d = makeDuel(dw, 3112, { hazards: true });
    place(d, 100, -30, 0, -250, -250, 0);
    const reef = { x: 100, z: 0, radius: 6, height: 9 };
    d.reefs = [reef];
    silenceAi(d);
    d.reefCooldown[0] = 2.0;
    d.player.speed = 8;
    d.player.throttle = 0.6;
    const boundary = reef.radius + REEF_SHIP_RADIUS;
    let minDist = Infinity;
    let hitsDuringCooldown = 0;
    let damageDuringCooldown = false;
    let hitsAfterCooldown = 0;
    for (let i = 0; i < 180; i++) {
      const beforeCd = d.reefCooldown[0];
      const hullBefore = d.player.hull;
      const ev = stepDuel(d, { throttle: 0.6, rudder: 0, fire: false }, dt);
      const dist = Math.hypot(d.player.x - reef.x, d.player.z - reef.z);
      minDist = Math.min(minDist, dist);
      const hit = ev.hazards.some((h) => h.kind === 'reefShipHit' && h.target === 'player');
      if (beforeCd > dt + 1e-9) {
        if (hit) hitsDuringCooldown++;
        if (d.player.hull !== hullBefore) damageDuringCooldown = true;
      } else if (hit) {
        hitsAfterCooldown++;
      }
    }
    ok(minDist >= boundary - 1e-9, `reef push-out holds even during cooldown (${minDist.toFixed(2)}m)`);
    ok(hitsDuringCooldown === 0 && !damageDuringCooldown, 'no reef damage/events during cooldown');
    ok(hitsAfterCooldown >= 1, 'reef damages again after cooldown expires');
    ok(d.player.hull <= 100 - REEF_DAMAGE, `reef cooldown re-hit costs hull (${d.player.hull})`);
  }

  // 7b. Lightning escape from rest/low speed with realistic AI ticks.
  {
    for (const kind of ['duel', 'barnacle'] as const) {
      const d = makeDuel(dw, 3114, { hazards: true, enemyKind: kind });
      place(d, 0, 100, Math.PI, 0, 0, 0);
      d.reefs = [];
      d.ai.tick = 0.2;
      d.ai.react = 0;
      d.enemy.speed = 0;
      d.enemy.throttle = 0;
      d.enemy.reloadPort = 999;
      d.enemy.reloadStar = 999;
      d.lightning.nextAt = Infinity;
      const sx = d.enemy.x;
      const sz = d.enemy.z;
      d.lightning.zone = { x: sx, z: sz, radius: LIGHTNING_RADIUS, timer: LIGHTNING_TELEGRAPH, target: 'enemy' };
      let strike: ReturnType<typeof stepDuel>['hazards'][number] | undefined;
      let strikeStep = -1;
      for (let i = 0; i < 60 * 5 && !strike; i++) {
        const ev = stepDuel(d, idle, dt);
        strike = ev.hazards.find((h) => h.kind === 'lightningStrike');
        if (strike) strikeStep = i + 1;
      }
      ok(strike !== undefined && strike.kind === 'lightningStrike', `${kind} from rest lightning zone struck`);
      ok(strikeStep === 168, `${kind} telegraph resolves at 168 steps (${strikeStep})`);
      if (strike && strike.kind === 'lightningStrike') {
        ok(!strike.enemyHit && strike.enemyDamage === 0, `${kind} from rest escapes lightning`);
      }
      ok(d.enemy.hull === ENEMY_PRESETS[kind].hull, `${kind} from rest hull untouched by lightning`);
      const moved = Math.hypot(d.enemy.x - sx, d.enemy.z - sz);
      ok(moved > LIGHTNING_RADIUS, `${kind} from rest moves outside lightning radius (${moved.toFixed(1)}m)`);
    }
  }
  {
    // Long Tom broadside throttle 0 inside 130m still escapes, then normal throttle rules restore.
    const d = makeDuel(dw, 3115, { hazards: true, enemyKind: 'longtom' });
    place(d, 0, 80, 0, 0, 0, 0);
    d.reefs = [];
    d.ai.tick = 0.1;
    d.ai.state = 'broadside';
    d.ai.react = 0;
    d.enemy.reloadPort = 999;
    d.enemy.reloadStar = 0;
    d.lightning.nextAt = Infinity;
    const sx = d.enemy.x;
    const sz = d.enemy.z;
    d.lightning.zone = { x: sx, z: sz, radius: LIGHTNING_RADIUS, timer: LIGHTNING_TELEGRAPH, target: 'enemy' };
    let strike: ReturnType<typeof stepDuel>['hazards'][number] | undefined;
    let strikeStep = -1;
    let speedAtStrike = 0;
    for (let i = 0; i < 60 * 5 && !strike; i++) {
      const ev = stepDuel(d, idle, dt);
      strike = ev.hazards.find((h) => h.kind === 'lightningStrike');
      if (strike) {
        strikeStep = i + 1;
        speedAtStrike = d.enemy.speed;
      }
    }
    ok(strike !== undefined && strike.kind === 'lightningStrike', 'longtom broadside lightning zone struck');
    ok(strikeStep === 168, `longtom telegraph resolves at 168 steps (${strikeStep})`);
    if (strike && strike.kind === 'lightningStrike') {
      ok(!strike.enemyHit && strike.enemyDamage === 0, 'throttle-0 longtom escapes lightning');
    }
    ok(d.enemy.hull === 100, 'longtom hull untouched by lightning');
    const moved = Math.hypot(d.enemy.x - sx, d.enemy.z - sz);
    ok(moved > LIGHTNING_RADIUS, `longtom moves outside lightning radius (${moved.toFixed(1)}m)`);
    for (let i = 0; i < 60; i++) stepDuel(d, idle, dt);
    ok(d.enemy.throttle === 0, 'longtom returns to broadside throttle 0 after zone');
    ok(d.enemy.speed < speedAtStrike, `longtom speed decays normally after zone (${d.enemy.speed.toFixed(1)} < ${speedAtStrike.toFixed(1)})`);
  }
  {
    // Natural Long Tom ladder stage: second strike targets the enemy while broadside throttle is 0.
    const mods: PlayerMods = { reloadMul: 1, turnMul: 1, firstHitHalf: false };
    const d = makeDuel(dw, stageSeed(20261215, 1), stageDuelOptions(1, 100, mods));
    let warns = 0;
    let strikes = 0;
    let enemyWarnThrottle: number | null = null;
    let enemyWarnState = '';
    let secondStrikeEnemyHit: boolean | null = null;
    let secondStrikeEnemyDamage = -1;
    for (let step = 0; step < 60 * 120 && d.outcome === null && strikes < 2; step++) {
      const ang = bearingTo(d.player, d.enemy.x, d.enemy.z);
      const portReady = d.player.reloadPort <= 0;
      const starReady = d.player.reloadStar <= 0;
      const side = portReady && !starReady ? 1 : starReady && !portReady ? -1 : ang >= 0 ? 1 : -1;
      const toTarget = Math.atan2(d.enemy.x - d.player.x, d.enemy.z - d.player.z);
      const desiredYaw = toTarget - side * (Math.PI / 2);
      const rudder = Math.max(-1, Math.min(1, wrapAngle(desiredYaw - d.player.yaw) * 3));
      const dist = distanceBetween(d.player, d.enemy);
      const throttle = dist > 100 ? 1 : dist < 40 ? 0.2 : 0.45;
      const fire = pickFireSide(d.player, d.enemy.x, d.enemy.z) !== 0;
      const ev = stepDuel(d, { throttle, rudder, fire }, dt);
      for (const h of ev.hazards) {
        if (h.kind === 'lightningWarn') {
          warns++;
          if (h.target === 'enemy') {
            enemyWarnThrottle = d.enemy.throttle;
            enemyWarnState = d.ai.state;
          }
        } else if (h.kind === 'lightningStrike') {
          strikes++;
          if (strikes === 2) {
            secondStrikeEnemyHit = h.enemyHit;
            secondStrikeEnemyDamage = h.enemyDamage;
          }
        }
      }
    }
    ok(warns === 2 && strikes === 2, `natural longtom stage emits 2 warns/strikes (${warns}/${strikes})`);
    ok(enemyWarnState === 'broadside' && enemyWarnThrottle === 0, 'second longtom warn occurs while broadside throttle 0');
    ok(secondStrikeEnemyHit === false && secondStrikeEnemyDamage === 0, 'longtom stage enemy avoids second lightning strike');
  }

  // 8. Cinder killed by lightning while fuse lit: no blast, fuse cleared.
  {
    const d = makeDuel(dw, 3110, { hazards: true, enemyKind: 'cinder', enemyHull: 5 });
    place(d, 0, 0, 0, 0, 25, Math.PI);
    d.reefs = [];
    d.ai.tick = 1e9;
    d.enemy.reloadPort = 999;
    d.enemy.reloadStar = 999;
    d.lightning.nextAt = Infinity;
    d.enemyFuse = CINDER_FUSE_TIME;
    d.lightning.zone = { x: d.enemy.x, z: d.enemy.z, radius: LIGHTNING_RADIUS, timer: 0.02, target: 'enemy' };
    let strike: ReturnType<typeof stepDuel>['hazards'][number] | undefined;
    let explosions = 0;
    for (let i = 0; i < 20 && !strike; i++) {
      const ev = stepDuel(d, idle, dt);
      explosions += ev.explosions.length;
      strike = ev.hazards.find((h) => h.kind === 'lightningStrike');
    }
    ok(strike !== undefined && strike.kind === 'lightningStrike', 'cinder lightning strike occurred');
    if (strike && strike.kind === 'lightningStrike') {
      ok(strike.enemyHit && strike.enemyDamage === LIGHTNING_DAMAGE, 'lightning hits cinder for 20');
    }
    ok(d.enemy.dead && d.outcome === 'win', 'lightning kills cinder, player wins');
    ok(d.enemyFuse === -1, 'enemyFuse cleared when cinder killed by lightning');
    for (let i = 0; i < 180; i++) {
      const ev = stepDuel(d, idle, dt);
      explosions += ev.explosions.length;
    }
    ok(explosions === 0, 'no cinder blast after lightning kill');
  }

  // Reef also kills a fuse-lit Cinder cleanly (no blast, fuse cleared).
  {
    const d = makeDuel(dw, 3111, { hazards: true, enemyKind: 'cinder', enemyHull: 5 });
    place(d, 0, 0, 0, 100, -10, 0);
    d.reefs = [{ x: 100, z: 0, radius: 6, height: 9 }];
    d.ai.tick = 1e9;
    d.enemy.reloadPort = 999;
    d.enemy.reloadStar = 999;
    d.lightning.nextAt = Infinity;
    d.enemyFuse = CINDER_FUSE_TIME;
    const ev = stepDuel(d, idle, dt);
    ok(
      ev.hazards.some((h) => h.kind === 'reefShipHit' && h.target === 'enemy' && h.damage === REEF_DAMAGE),
      'reef hits fuse-lit cinder',
    );
    ok(d.enemy.dead && d.outcome === 'win', 'reef kills cinder, player wins');
    ok(d.enemyFuse === -1, 'enemyFuse cleared when cinder killed by reef');
    ok(ev.explosions.length === 0, 'no cinder blast on reef kill');
  }

  // 9. Outcome clears active lightning zone immediately; no warns for dead ships.
  {
    const d = makeDuel(dw, 3120, { hazards: true, playerHull: 5 });
    place(d, 0, 0, 0, -250, -250, 0);
    d.reefs = [{ x: 0, z: 0, radius: 6, height: 9 }];
    silenceAi(d);
    d.lightning.zone = { x: 100, z: 100, radius: LIGHTNING_RADIUS, timer: 1.0, target: 'enemy' };
    const ev = stepDuel(d, idle, dt);
    ok(ev.hazards.some((h) => h.kind === 'reefShipHit' && h.target === 'player'), 'reef kills low-hull player');
    ok(d.player.dead && d.outcome === 'lose', 'player reef death assigns lose immediately');
    ok(d.lightning.zone === null, 'active lightning zone cleared when outcome assigned');
  }
  {
    const d = makeDuel(dw, 3121, { hazards: true, playerHull: 5, enemyHull: 5 });
    place(d, 0, 0, 0, 60, 0, 0);
    d.reefs = [
      { x: 0, z: 0, radius: 6, height: 9 },
      { x: 60, z: 0, radius: 6, height: 9 },
    ];
    silenceAi(d);
    d.lightning.nextAt = dt;
    const ev = stepDuel(d, idle, dt);
    ok(d.player.dead && d.enemy.dead, 'reefs kill both ships on due lightning step');
    ok(!ev.hazards.some((h) => h.kind === 'lightningWarn'), 'no lightning warn when both ships dead');
    ok(d.lightning.zone === null && d.lightning.strikesDone === 0, 'no lightning zone for dead ships');
    ok(d.outcome === 'lose', 'mutual reef death assigns lose');
  }

  // 10. Dead targets neither fire nor get fired at on the same step.
  {
    const d = makeDuel(dw, 3122, { hazards: true });
    place(d, 0, 0, 0, 80, 0, 0);
    d.reefs = [{ x: 80, z: 0, radius: 6, height: 9 }];
    silenceAi(d);
    d.enemy.hull = 5;
    const ev = stepDuel(d, { throttle: 0, rudder: 0, fire: true }, dt);
    ok(d.enemy.dead && d.outcome === 'win', 'reef kills enemy before player salvo');
    ok(!ev.fired.some((f) => f.owner === 'player'), 'player does not fire at enemy killed same step');
    ok(d.shells.length === 0, 'no player shells spawned at dead enemy');
  }
  {
    const d = makeDuel(dw, 3123, { hazards: true });
    place(d, 0, 0, 0, 80, 0, 0);
    d.reefs = [{ x: 0, z: 0, radius: 6, height: 9 }];
    silenceAi(d);
    d.player.hull = 5;
    d.enemy.reloadPort = 999;
    d.enemy.reloadStar = 0;
    d.ai.react = d.preset.react;
    const ev = stepDuel(d, { throttle: 0, rudder: 0, fire: false }, dt);
    ok(d.player.dead && d.outcome === 'lose', 'reef kills player before enemy salvo');
    ok(!ev.fired.some((f) => f.owner === 'enemy'), 'enemy does not fire at player killed same step');
    ok(d.shells.length === 0, 'no enemy shells spawned at dead player');
  }

  // 11. Above-rock shell passes over a low reef and splashes past it.
  {
    const d = makeDuel(dw, 3124, { hazards: true });
    place(d, 0, 0, 0, -200, -200, 0);
    silenceAi(d);
    const reef = { x: 40, z: 0, radius: 8, height: 5 };
    d.reefs = [reef];
    d.shells.push({ x: 20, y: 20, z: 0, vx: 40, vy: 0, vz: 0, owner: 'player', damage: 6, age: 0 });
    let reefShellHits = 0;
    let splashes = 0;
    let minYOverReef = Infinity;
    let passedReef = false;
    for (let i = 0; i < 60 * 5; i++) {
      const ev = stepDuel(d, idle, dt);
      for (const h of ev.hazards) if (h.kind === 'reefShellHit') reefShellHits++;
      splashes += ev.splashes.length;
      const sh = d.shells[0];
      if (sh) {
        if (Math.hypot(sh.x - reef.x, sh.z - reef.z) <= reef.radius) minYOverReef = Math.min(minYOverReef, sh.y);
        if (sh.x > reef.x + reef.radius) passedReef = true;
      }
    }
    ok(reefShellHits === 0, 'shell above reef height is not blocked by reef');
    ok(minYOverReef > reef.height, `shell stays above reef height while crossing (${minYOverReef.toFixed(1)} > ${reef.height})`);
    ok(passedReef, 'above-reef shell continues past reef');
    ok(splashes === 1, `above-reef shell splashes after passing (${splashes})`);
    ok(d.shells.length === 0, 'above-reef shell retired after splash');
  }

  // 12. Hazard RNG is a separate stream: shell spread is identical with hazards off/on.
  {
    const fireOnce = (hazards: boolean) => {
      const d = makeDuel(dw, 3125, { hazards });
      place(d, 0, 0, 0, 80, 0, 0);
      d.reefs = [];
      d.ai.tick = 1e9;
      d.enemy.reloadPort = 999;
      d.enemy.reloadStar = 999;
      const ev = stepDuel(d, { throttle: 0, rudder: 0, fire: true }, dt);
      return {
        fired: ev.fired,
        shells: d.shells.map((s) => ({ x: s.x, y: s.y, z: s.z, vx: s.vx, vy: s.vy, vz: s.vz })),
      };
    };
    const off = fireOnce(false);
    const on = fireOnce(true);
    ok(off.fired.length === 1 && on.fired.length === 1, 'both hazard modes fire one salvo');
    ok(off.shells.length === 4 && on.shells.length === 4, 'both hazard modes spawn 4 shells');
    for (let i = 0; i < 4; i++) {
      ok(
        off.shells[i].vx === on.shells[i].vx &&
          off.shells[i].vy === on.shells[i].vy &&
          off.shells[i].vz === on.shells[i].vz,
        `hazard stream does not perturb shell ${i} spread`,
      );
      ok(
        off.shells[i].x === on.shells[i].x && off.shells[i].z === on.shells[i].z,
        `hazard stream does not perturb shell ${i} spawn`,
      );
    }
  }

  // 13. Frozen READY countdown skips hazards completely.
  {
    const d = makeDuel(dw, 3126, { hazards: true });
    const reef = d.reefs[0];
    d.player.x = reef.x;
    d.player.z = reef.z;
    d.reefCooldown[0] = 1.0;
    const nextAt = d.lightning.nextAt;
    const zoneTimer = 2.0;
    d.lightning.zone = { x: d.player.x, z: d.player.z, radius: LIGHTNING_RADIUS, timer: zoneTimer, target: 'player' };
    const hull = d.player.hull;
    let hazardEvents = 0;
    for (let i = 0; i < 90; i++) {
      const ev = stepDuel(d, { throttle: 0, rudder: 0, fire: false, frozen: true }, dt);
      hazardEvents += ev.hazards.length;
    }
    ok(hazardEvents === 0, 'frozen countdown emits no hazard events');
    ok(d.lightning.nextAt === nextAt, 'frozen countdown leaves lightning nextAt unchanged');
    ok(d.lightning.zone !== null && d.lightning.zone.timer === zoneTimer, 'frozen countdown leaves zone timer unchanged');
    ok(d.reefCooldown[0] === 1.0, 'frozen countdown leaves reef cooldown unchanged');
    ok(d.player.hull === hull && !d.player.dead, 'frozen countdown skips reef damage even overlapping');
  }
}

// --- Package D: casual handling, rookie difficulty, grace, challenge v2 ---
{
  const dw = makeDuelWaveSet(20261215);
  const dt = DUEL_FIXED_DT;
  const idle = { throttle: 0, rudder: 0, fire: false };
  const quiet = (
    d: DuelState,
    px = 0,
    pz = 0,
    pyaw = 0,
    ex = 0,
    ez = 200,
    eyaw = Math.PI,
  ): void => {
    d.player.x = px;
    d.player.z = pz;
    d.player.yaw = pyaw;
    d.player.speed = 0;
    d.player.throttle = 0;
    d.player.rudder = 0;
    d.player.reloadPort = 0;
    d.player.reloadStar = 0;
    d.player.hull = 100;
    d.player.dead = false;
    d.enemy.x = ex;
    d.enemy.z = ez;
    d.enemy.yaw = eyaw;
    d.enemy.speed = 0;
    d.enemy.throttle = 0;
    d.enemy.rudder = 0;
    d.enemy.reloadPort = 999;
    d.enemy.reloadStar = 999;
    d.ai.tick = 1e9;
    d.ai.react = 0;
    d.outcome = null;
    d.outcomeT = 0;
  };

  // Standard handling and explicit-standard equivalence.
  ok(
    STANDARD_PLAYER_HANDLING.accel === SHIP_ACCEL &&
      STANDARD_PLAYER_HANDLING.decel === SHIP_DECEL &&
      STANDARD_PLAYER_HANDLING.turnRate === SHIP_TURN_RATE &&
      STANDARD_PLAYER_HANDLING.authorityMin === 0.25 &&
      STANDARD_PLAYER_HANDLING.authoritySpeed === 4 &&
      STANDARD_PLAYER_HANDLING.minAngle === BROADSIDE_MIN_ANGLE &&
      STANDARD_PLAYER_HANDLING.maxAngle === BROADSIDE_MAX_ANGLE,
    'standard player handling matches constants',
  );
  ok(
    CASUAL_PLAYER_HANDLING.accel === 2.4 &&
      CASUAL_PLAYER_HANDLING.decel === 3.4 &&
      CASUAL_PLAYER_HANDLING.authorityMin === 0.4 &&
      CASUAL_PLAYER_HANDLING.authoritySpeed === 2.5,
    'casual accel/decel/authority values',
  );
  approx(CASUAL_PLAYER_HANDLING.turnRate, (16 * Math.PI) / 180, 1e-15, 'casual turn rate 16 deg/s');
  approx(CASUAL_PLAYER_HANDLING.minAngle, (50 * Math.PI) / 180, 1e-15, 'casual min broadside angle 50 deg');
  approx(CASUAL_PLAYER_HANDLING.maxAngle, (130 * Math.PI) / 180, 1e-15, 'casual max broadside angle 130 deg');

  {
    const snap = (d: DuelState) => ({
      t: d.t,
      runT: d.runT,
      grace: d.grace,
      playerCasual: d.playerCasual,
      hand: { ...d.hand },
      player: { ...d.player },
      enemy: { ...d.enemy },
      shells: d.shells.map((s) => ({ ...s })),
      outcome: d.outcome,
      outcomeT: d.outcomeT,
      ai: { ...d.ai },
      preset: { ...d.preset },
      mods: { ...d.mods },
      enemyFuse: d.enemyFuse,
    });
    const a = makeDuel(dw, 9001);
    const b = makeDuel(dw, 9001, { casual: false, difficulty: 'standard', grace: 0 });
    ok(a.playerCasual === false && a.hand === STANDARD_PLAYER_HANDLING && a.grace === 0 && a.runT === 0, 'standard duel defaults');
    ok(b.hand === STANDARD_PLAYER_HANDLING && b.preset === ENEMY_PRESETS.duel, 'explicit standard uses shared preset');
    assert.deepEqual(snap(a), snap(b));
    checks++;
    for (let i = 0; i < 600; i++) {
      const inp = {
        throttle: i < 200 ? 0.45 : i < 400 ? 0.9 : 0.3,
        rudder: i < 120 ? 1 : i < 300 ? -1 : 0,
        fire: i % 90 === 0,
      };
      stepDuel(a, inp, dt);
      stepDuel(b, inp, dt);
      if (i % 120 === 119) {
        assert.deepEqual(snap(a), snap(b));
        checks++;
      }
    }
  }

  // Casual movement: 0->max ~4.58s, accel/decel, turn authority.
  {
    const accelDuel = makeDuel(dw, 9010, { casual: true });
    quiet(accelDuel);
    ok(accelDuel.playerCasual === true && accelDuel.hand === CASUAL_PLAYER_HANDLING, 'casual duel flags');
    stepDuel(accelDuel, { throttle: 1, rudder: 0, fire: false }, dt);
    approx(accelDuel.player.speed, 2.4 * dt, 1e-12, 'casual first-step acceleration');

    const d = makeDuel(dw, 9011, { casual: true });
    quiet(d);
    let tMax = 0;
    for (let i = 0; i < 600 && d.player.speed < SHIP_SPEED_MAX - 1e-9; i++) {
      stepDuel(d, { throttle: 1, rudder: 0, fire: false }, dt);
      tMax += dt;
    }
    ok(d.player.speed >= SHIP_SPEED_MAX - 1e-9, 'casual reaches max speed');
    approx(tMax, SHIP_SPEED_MAX / 2.4, dt + 1e-9, 'casual 0->max speed ~4.58s +/-1 tick');

    const dec = makeDuel(dw, 9012, { casual: true });
    quiet(dec);
    dec.player.speed = SHIP_SPEED_MAX;
    stepDuel(dec, idle, dt);
    approx(dec.player.speed, SHIP_SPEED_MAX - 3.4 * dt, 1e-9, 'casual deceleration at 3.4 m/s2');

    const yawRate = (speed0: number, throttle: number, turnMul = 1): number => {
      const y = makeDuel(dw, 9013, { casual: true, playerMods: { turnMul } });
      quiet(y);
      y.player.speed = speed0;
      const yaw0 = y.player.yaw;
      stepDuel(y, { throttle, rudder: 1, fire: false }, dt);
      return wrapAngle(y.player.yaw - yaw0) / dt;
    };
    approx(yawRate(SHIP_SPEED_MAX, 1), (16 * Math.PI) / 180, 1e-9, 'casual full rudder at cruise 16 deg/s');
    approx(yawRate(SHIP_SPEED_MAX, 1, 1.5), ((16 * Math.PI) / 180) * 1.5, 1e-9, 'casual turnMul applies');
    approx(yawRate(0, 0), ((16 * Math.PI) / 180) * 0.4, 1e-9, 'casual rudder at rest authority 0.4 = 6.4 deg/s');
  }

  // Broadside arcs: casual 50..130, standard/AI 60..120, range 25..150.
  {
    const casual = makeDuel(dw, 9030, { casual: true });
    quiet(casual);
    const r = 80;
    const at = (deg: number) => ({ x: r * Math.sin((deg * Math.PI) / 180), z: r * Math.cos((deg * Math.PI) / 180) });
    const p49 = at(49);
    const p50 = at(50);
    const p60 = at(60);
    const p119 = at(119);
    const p120 = at(120);
    const p130 = at(130);
    const p131 = at(131);
    ok(playerBroadsideBears(casual, p50.x, p50.z, 1), 'casual player arc accepts 50 deg port');
    ok(!playerBroadsideBears(casual, p50.x, p50.z, -1), 'casual 50 deg port does not bear on starboard');
    ok(!playerBroadsideBears(casual, p49.x, p49.z, 1), 'casual player arc rejects 49 deg');
    ok(playerBroadsideBears(casual, p130.x, p130.z, 1), 'casual player arc accepts 130 deg');
    ok(!playerBroadsideBears(casual, p131.x, p131.z, 1), 'casual player arc rejects 131 deg');
    ok(!broadsideBears(casual.player, p50.x, p50.z, 1), 'standard broadsideBears rejects 50 deg');
    ok(broadsideBears(casual.player, p60.x, p60.z, 1), 'standard broadsideBears accepts 60 deg');

    const std = makeDuel(dw, 9031);
    quiet(std);
    ok(
      std.hand === STANDARD_PLAYER_HANDLING &&
        std.hand.minAngle === BROADSIDE_MIN_ANGLE &&
        std.hand.maxAngle === BROADSIDE_MAX_ANGLE,
      'standard player arc bounds 60/120',
    );
    ok(!playerBroadsideBears(std, p50.x, p50.z, 1) && !playerBroadsideBears(std, p130.x, p130.z, 1), 'standard player arc rejects 50/130');
    ok(
      playerBroadsideBears(std, p60.x, p60.z, 1) &&
        playerBroadsideBears(std, p119.x, p119.z, 1) &&
        playerBroadsideBears(std, p120.x, p120.z, 1),
      'standard player arc accepts 60/120 edges',
    );
    ok(playerBroadsideBears(std, 25, 0, 1) && playerBroadsideBears(std, 150, 0, 1), 'standard player range keeps 25/150 inclusive');
    ok(!playerBroadsideBears(std, 24.99, 0, 1) && !playerBroadsideBears(std, 150.01, 0, 1), 'standard player range rejects outside 25..150');
    ok(
      playerBroadsideBears(casual, 25, 0, 1) &&
        playerBroadsideBears(casual, 150, 0, 1) &&
        !playerBroadsideBears(casual, 24, 0, 1) &&
        !playerBroadsideBears(casual, 151, 0, 1),
      'casual player range keeps 25..150',
    );

    const fire = makeDuel(dw, 9032, { casual: true });
    quiet(fire);
    fire.enemy.x = p50.x;
    fire.enemy.z = p50.z;
    const ev = stepDuel(fire, { throttle: 0, rudder: 0, fire: true }, dt);
    ok(ev.fired.length === 1 && ev.fired[0].owner === 'player' && ev.fired[0].side === 1, 'casual manual fire uses 50 deg arc');

    const sfire = makeDuel(dw, 9033);
    quiet(sfire);
    sfire.enemy.x = p50.x;
    sfire.enemy.z = p50.z;
    const sev = stepDuel(sfire, { throttle: 0, rudder: 0, fire: true }, dt);
    ok(sev.fired.length === 0, 'standard manual fire rejects 50 deg');

    const dbl = makeDuel(dw, 9034, { casual: true });
    quiet(dbl);
    dbl.enemy.x = p130.x;
    dbl.enemy.z = p130.z;
    const dev = stepDuel(dbl, { throttle: 0, rudder: 0, fire: true, doubleShot: true }, dt);
    ok(
      dev.fired.length === 1 &&
        dev.fired[0].double === true &&
        dbl.shells.length === DOUBLE_GUNS &&
        dbl.player.reloadPort === DOUBLE_RELOAD,
      'casual double-shot uses 130 deg arc and keeps double stats',
    );
  }

  // Rookie difficulty preset scaling without mutating shared presets.
  {
    const rook = makeDuel(dw, 9050, { difficulty: 'rookie' });
    ok(rook.preset !== ENEMY_PRESETS.duel, 'rookie preset is a new object');
    ok(
      rook.preset.kind === 'duel' && rook.preset.hull === 75 && rook.enemy.hullMax === 75 && rook.enemy.hull === 75,
      'rookie duel hull 75',
    );
    approx(rook.preset.reload, 6.25, 1e-12, 'rookie duel reload 6.25');
    approx(rook.preset.damage, 4.5, 1e-12, 'rookie duel damage 4.5');
    approx(rook.preset.react, 1.8, 1e-12, 'rookie duel react 1.8');
    approx(rook.preset.speed, 10.45, 1e-12, 'rookie duel speed 10.45');
    approx((rook.preset.turn * 180) / Math.PI, 11.9, 1e-9, 'rookie duel turn 11.9 deg/s');
    ok(
      rook.preset.minRange === BROADSIDE_MIN_RANGE &&
        rook.preset.maxRange === BROADSIDE_MAX_RANGE &&
        rook.preset.supportsDouble === true,
      'rookie keeps kind/ranges/double',
    );

    const rcinder = makeDuel(dw, 9051, { enemyKind: 'cinder', difficulty: 'rookie' });
    ok(rcinder.preset !== ENEMY_PRESETS.cinder && rcinder.preset.hull === 28 && rcinder.enemy.hull === 28, 'rookie cinder hull stays 28');
    const rbarn = makeDuel(dw, 9052, { enemyKind: 'barnacle', difficulty: 'rookie' });
    ok(rbarn.preset.kind === 'barnacle' && rbarn.preset.hull === 120 && rbarn.enemy.hull === 120, 'rookie barnacle hull scales 120');
    approx(rbarn.preset.reload, 10, 1e-12, 'rookie barnacle reload 10');
    approx(rbarn.preset.damage, 6.75, 1e-12, 'rookie barnacle damage 6.75');
    approx(rbarn.preset.react, 2.8, 1e-12, 'rookie barnacle react 2.8');
    approx(rbarn.preset.speed, 6.5 * 0.95, 1e-12, 'rookie barnacle speed scaled');
    approx(rbarn.preset.turn, ((9 * Math.PI) / 180) * 0.85, 1e-12, 'rookie barnacle turn scaled');

    ok(
      ENEMY_PRESETS.duel.hull === 100 &&
        ENEMY_PRESETS.duel.reload === BROADSIDE_RELOAD &&
        ENEMY_PRESETS.duel.damage === BALL_DAMAGE &&
        ENEMY_PRESETS.duel.react === 0.9 &&
        ENEMY_PRESETS.duel.speed === SHIP_SPEED_MAX &&
        ENEMY_PRESETS.duel.turn === SHIP_TURN_RATE,
      'shared duel preset not mutated',
    );
    ok(
      ENEMY_PRESETS.cinder.hull === 28 &&
        ENEMY_PRESETS.barnacle.hull === 160 &&
        ENEMY_PRESETS.barnacle.reload === 8 &&
        ENEMY_PRESETS.barnacle.damage === 9,
      'shared presets not mutated',
    );
    const clampR = makeDuel(dw, 9053, { difficulty: 'rookie', enemyHull: 100 });
    ok(clampR.enemy.hull === 75 && clampR.enemy.hullMax === 75, 'rookie enemyHull clamps to rookie hull');
    const customR = makeDuel(dw, 9054, { difficulty: 'rookie', enemyHull: 40 });
    ok(customR.enemy.hull === 40, 'rookie enemyHull below cap applies');
    const stdR = makeDuel(dw, 9055);
    ok(
      stdR.preset === ENEMY_PRESETS.duel &&
        stdR.enemy.hullMax === 100 &&
        stdR.preset.reload === BROADSIDE_RELOAD &&
        stdR.preset.damage === BALL_DAMAGE &&
        stdR.preset.react === 0.9,
      'standard preset untouched',
    );

    const rlong = makeDuel(dw, 9056, { enemyKind: 'longtom', difficulty: 'rookie' });
    ok(rlong.preset !== ENEMY_PRESETS.longtom && rlong.preset.hull === 75 && rlong.enemy.hull === 75, 'rookie longtom hull scales');
    approx(rlong.preset.reload, 7.5, 1e-12, 'rookie longtom reload 7.5');
    approx(rlong.preset.damage, 4.5, 1e-12, 'rookie longtom damage 4.5');
    approx(rlong.preset.speed, 9.5, 1e-12, 'rookie longtom speed 9.5');
    approx((rlong.preset.turn * 180) / Math.PI, 9.35, 1e-9, 'rookie longtom turn 9.35 deg/s');

    const firstEnemyHit = (opts: { difficulty?: 'rookie' }) => {
      const d = makeDuel(dw, 9070, opts);
      quiet(d, 80, 0, 0, 0, 0, 0);
      d.enemy.reloadPort = 0;
      d.enemy.reloadStar = 999;
      let fired = false;
      let reloadAfter = -1;
      let drop = -1;
      let hull = d.player.hull;
      for (let i = 0; i < 600 && drop < 0; i++) {
        const ev = stepDuel(d, idle, dt);
        for (const f of ev.fired) {
          if (f.owner === 'enemy' && !fired) {
            fired = true;
            reloadAfter = d.enemy.reloadPort;
          }
        }
        if (d.player.hull < hull) {
          drop = hull - d.player.hull;
          hull = d.player.hull;
        }
      }
      return { fired, reloadAfter, drop };
    };
    const stdHit = firstEnemyHit({});
    const rookHit = firstEnemyHit({ difficulty: 'rookie' });
    ok(stdHit.fired && rookHit.fired, 'enemy fires in standard and rookie step tests');
    approx(stdHit.reloadAfter, BROADSIDE_RELOAD, 0.05, 'standard preset reload wired into step');
    approx(rookHit.reloadAfter, 6.25, 0.05, 'rookie preset reload wired into step');
    approx(stdHit.drop, BALL_DAMAGE, 1e-9, 'standard preset damage wired into step');
    approx(rookHit.drop, 4.5, 1e-6, 'rookie preset damage wired into step');
  }

  // Grace window: enemy fire/reaction and Cinder fuse ignition wait; lit fuse keeps burning.
  {
    const grace = 2;
    const d = makeDuel(dw, 9060, { grace });
    quiet(d, 80, 0, 0, 0, 0, 0);
    d.enemy.reloadPort = 0;
    d.enemy.reloadStar = 999;
    ok(d.grace === grace && d.runT === 0, 'grace configured');
    let firedDuring = 0;
    let maxReactDuring = 0;
    for (let i = 0; i < 119; i++) {
      const ev = stepDuel(d, idle, dt);
      if (ev.fired.some((f) => f.owner === 'enemy')) firedDuring++;
      maxReactDuring = Math.max(maxReactDuring, d.ai.react);
    }
    ok(d.runT < grace, 'grace test steps remain inside grace');
    ok(firedDuring === 0 && d.player.hull === 100, 'enemy does not fire during grace');
    ok(maxReactDuring === 0 && d.ai.react === 0, 'enemy reaction timer held during grace');
    let fireT = -1;
    for (let i = 0; i < 180 && fireT < 0; i++) {
      const ev = stepDuel(d, idle, dt);
      if (ev.fired.some((f) => f.owner === 'enemy')) fireT = d.runT;
    }
    ok(fireT >= grace && fireT <= grace + 0.9 + 2 * dt, `enemy fires after grace (${fireT.toFixed(3)})`);

    const std = makeDuel(dw, 9061);
    quiet(std, 80, 0, 0, 0, 0, 0);
    std.enemy.reloadPort = 0;
    std.enemy.reloadStar = 999;
    let stdFireT = -1;
    for (let i = 0; i < 120 && stdFireT < 0; i++) {
      const ev = stepDuel(std, idle, dt);
      if (ev.fired.some((f) => f.owner === 'enemy')) stdFireT = std.runT;
    }
    ok(std.grace === 0 && std.runT > 0, 'standard grace 0 runs immediately');
    ok(stdFireT > 0 && stdFireT <= 1.2, `standard enemy fires promptly (${stdFireT.toFixed(3)})`);

    const c = makeDuel(dw, 9062, { enemyKind: 'cinder', grace });
    quiet(c, 0, 0, 0, 0, 25, Math.PI);
    let fusedEarly = false;
    for (let i = 0; i < 119; i++) {
      stepDuel(c, idle, dt);
      if (c.enemyFuse >= 0) fusedEarly = true;
    }
    ok(!fusedEarly && c.enemyFuse < 0 && c.runT < grace, 'cinder fuse not ignited before grace');
    let fuseT = -1;
    for (let i = 0; i < 120 && fuseT < 0; i++) {
      stepDuel(c, idle, dt);
      if (c.enemyFuse >= 0) fuseT = c.runT;
    }
    ok(fuseT >= grace && fuseT <= grace + 2 * dt, `cinder fuse ignites after grace (${fuseT.toFixed(3)})`);

    const lit = makeDuel(dw, 9063, { enemyKind: 'cinder', grace });
    quiet(lit, 0, 0, 0, 0, 25, Math.PI);
    lit.enemyFuse = CINDER_FUSE_TIME;
    stepDuel(lit, idle, dt);
    approx(lit.enemyFuse, CINDER_FUSE_TIME - dt, 1e-9, 'lit cinder fuse keeps counting during grace');

    ok(
      makeDuel(dw, 9064, { grace: -5 }).grace === 0 &&
        makeDuel(dw, 9065, { grace: Number.NaN }).grace === 0,
      'grace sanitizes negative/non-finite',
    );
  }

  // Challenge URL v2: assisted flag, fallbacks, v1 compatibility, custom version mismatch.
  {
    const meta: DuelOutcomeMeta = { outcome: 'win', time: 72.34, hull: 99.6, salvos: 5.2, hits: 3 };
    const samples: GhostSample[] = [];
    for (let i = 0; i < 30; i++) {
      samples.push({ x: i * 2, y: 1 + i * 0.05, z: -i * 1.5, yaw: i * 0.03, pitch: 0.01, roll: -0.02 });
    }
    const code = await encodeGhost(samples, 5.8);

    const assisted = buildChallengeUrl('https://galetide.example/duel', 20261215, meta, code, { assisted: true });
    const aUrl = new URL(assisted.url);
    ok(
      assisted.ghostIncluded &&
        aUrl.hash.includes('v=2') &&
        aUrl.hash.includes('a=1') &&
        aUrl.hash.includes(`g=${code}`),
      'assisted challenge emits v=2 and a=1',
    );
    const aDec = await decodeDuelChallenge(aUrl.hash);
    ok(aDec.version === 2 && aDec.versionOk && aDec.assisted === true, 'assisted challenge decode flags');
    ok(
      aDec.result !== null &&
        aDec.result.outcome === 'win' &&
        aDec.result.time === 72.3 &&
        aDec.ghost !== null &&
        aDec.ghostCode === code &&
        aDec.ghostDropped === null,
      'assisted challenge ghost roundtrip',
    );
    if (aDec.ghost) approx(aDec.ghost.duration, 5.8, 0.011, 'assisted challenge ghost duration');

    const hugeAssisted = buildChallengeUrl('https://galetide.example/duel', 20261215, meta, 'x'.repeat(5000), { assisted: true });
    const hUrl = new URL(hugeAssisted.url);
    ok(!hugeAssisted.ghostIncluded && hugeAssisted.length <= DUEL_CHALLENGE_MAX_URL, 'assisted oversized drops ghost');
    ok(
      hUrl.hash.includes('v=2') &&
        hUrl.hash.includes('a=1') &&
        hUrl.hash.includes('r=w72.3-100-5-3') &&
        !hUrl.hash.includes('&g='),
      'assisted ghost fallback keeps a=1',
    );
    const hDec = await decodeDuelChallenge(hUrl.hash);
    ok(
      hDec.versionOk && hDec.assisted === true && hDec.ghost === null && hDec.ghostDropped === null && hDec.result !== null && hDec.result.time === 72.3,
      'assisted fallback decodes result and flag',
    );
    const nullAssisted = buildChallengeUrl('https://galetide.example/duel', 20261215, meta, null, { assisted: true });
    ok(
      !nullAssisted.ghostIncluded && new URL(nullAssisted.url).hash.includes('a=1'),
      'assisted non-ghost link keeps a=1',
    );

    const plain = buildChallengeUrl('https://galetide.example/duel', 20261215, meta, code);
    const pUrl = new URL(plain.url);
    ok(
      plain.ghostIncluded && pUrl.hash.includes('v=2') && !pUrl.hash.includes('a=1'),
      'standard challenge emits v=2 without a=1',
    );
    const pDec = await decodeDuelChallenge(pUrl.hash);
    ok(pDec.versionOk && pDec.version === 2 && pDec.assisted === false && pDec.ghost !== null, 'unassisted v2 decodes assisted false');

    const v1 = await decodeDuelChallenge(`#v=1&r=w72.3-100-5-3&g=${code}`);
    ok(
      v1.version === 1 &&
        v1.versionOk &&
        v1.assisted === false &&
        v1.ghost !== null &&
        v1.ghostCode === code &&
        v1.ghostDropped === null,
      'v1 code remains valid and unassisted',
    );
    const v1AssistParam = await decodeDuelChallenge(`#v=1&r=w72.3-100-5-3&a=1&g=${code}`);
    ok(v1AssistParam.versionOk && v1AssistParam.assisted === false, 'v1 ignores a=1');
    const wrong = await decodeDuelChallenge(`#v=2&r=w72.3-100-5-3&a=1&g=${code}`, 1);
    ok(
      !wrong.versionOk &&
        wrong.assisted === false &&
        wrong.ghost === null &&
        wrong.ghostCode === null &&
        wrong.ghostDropped === 'version' &&
        wrong.result !== null &&
        wrong.result.outcome === 'win',
      'custom expectedVersion mismatch drops ghost and keeps result',
    );
    const wrong3 = await decodeDuelChallenge(`#v=2&r=w72.3-100-5-3&a=1&g=${code}`, 3);
    ok(
      !wrong3.versionOk && wrong3.assisted === false && wrong3.ghost === null && wrong3.ghostDropped === 'version' && wrong3.result !== null,
      'custom expectedVersion 3 mismatch drops ghost',
    );
    const noVersion = await decodeDuelChallenge('#r=w72.3-100-5-3&a=1');
    ok(
      noVersion.version === null && !noVersion.versionOk && noVersion.assisted === false && noVersion.result !== null,
      'assisted flag requires valid version',
    );
    ok(DUEL_DAILY_CASUAL_KEY === 'galetide.duel.daily.casual', 'duel daily casual key export');
  }
}

// --- duel settings: preference codecs and adaptive quality ---
{
  const feed = (m: QualityMonitor, frameMs: number, frames: number, nowMs = 0, active = true): void => {
    for (let i = 0; i < frames; i++) observeQualityFrame(m, frameMs, nowMs, active);
  };

  ok(
    DUEL_QUALITY_KEY === 'galetide.duel.quality.v1' &&
      DUEL_MOTION_KEY === 'galetide.duel.motion.v1' &&
      DUEL_SHAKE_KEY === 'galetide.duel.shake.v1' &&
      DUEL_SOUND_KEY === 'galetide.duel.sound.v1' &&
      DUEL_CASUAL_KEY === 'galetide.duel.casual.v1' &&
      DUEL_ONBOARDED_KEY === 'galetide.duel.onboarded.v1',
    'duel settings storage keys',
  );

  ok(
    parseQualityPref(null) === 'auto' &&
      parseQualityPref('') === 'auto' &&
      parseQualityPref('ultra') === 'auto' &&
      parseQualityPref('auto') === 'auto' &&
      parseQualityPref('high') === 'high' &&
      parseQualityPref('medium') === 'medium' &&
      parseQualityPref('low') === 'low',
    'quality pref parse defaults and valid values',
  );
  ok(
    encodeQualityPref('auto') === 'auto' &&
      encodeQualityPref('high') === 'high' &&
      encodeQualityPref('medium') === 'medium' &&
      encodeQualityPref('low') === 'low',
    'quality pref encode identity',
  );

  ok(
    parseMotionPref(null) === 'auto' &&
      parseMotionPref('0') === 'auto' &&
      parseMotionPref('auto') === 'auto' &&
      parseMotionPref('3') === 'auto' &&
      parseMotionPref('1') === 'reduce' &&
      parseMotionPref('reduce') === 'reduce' &&
      parseMotionPref('2') === 'full' &&
      parseMotionPref('full') === 'full',
    'motion pref parse names, legacy numbers and fallback',
  );
  ok(
    encodeMotionPref('auto') === '0' &&
      encodeMotionPref('reduce') === '1' &&
      encodeMotionPref('full') === '2',
    'motion pref encode legacy numbers',
  );

  ok(
    parseShakePref(null) === 'full' &&
      parseShakePref('bogus') === 'full' &&
      parseShakePref('100') === 'full' &&
      parseShakePref('full') === 'full' &&
      parseShakePref('50') === 'low' &&
      parseShakePref('low') === 'low' &&
      parseShakePref('0') === 'off' &&
      parseShakePref('off') === 'off',
    'shake pref parse names, legacy values and full default',
  );
  ok(
    encodeShakePref('off') === '0' && encodeShakePref('low') === '50' && encodeShakePref('full') === '100',
    'shake pref encode percentages',
  );
  ok(shakeScale('off') === 0 && shakeScale('low') === 0.5 && shakeScale('full') === 1, 'shake scale mapping');

  ok(
    parseSoundVolume(null) === 55 &&
      parseSoundVolume('') === 55 &&
      parseSoundVolume('   ') === 55 &&
      parseSoundVolume('abc') === 55 &&
      parseSoundVolume('NaN') === 55 &&
      parseSoundVolume('Infinity') === 55 &&
      parseSoundVolume('-10') === 0 &&
      parseSoundVolume('0') === 0 &&
      parseSoundVolume('55') === 55 &&
      parseSoundVolume('100') === 100 &&
      parseSoundVolume('150') === 100 &&
      parseSoundVolume('42.6') === 43,
    'sound volume parse default, invalid, clamp and rounding',
  );
  ok(
    encodeSoundVolume(NaN) === '55' &&
      encodeSoundVolume(Infinity) === '55' &&
      encodeSoundVolume(-5) === '0' &&
      encodeSoundVolume(42.6) === '43' &&
      encodeSoundVolume(55) === '55' &&
      encodeSoundVolume(150) === '100',
    'sound volume encode clamp, rounding and non-finite default',
  );

  ok(
    parseCasualMode(null) === true &&
      parseCasualMode('') === true &&
      parseCasualMode('1') === true &&
      parseCasualMode('false') === true &&
      parseCasualMode('0') === false,
    'casual mode defaults on and only 0 disables',
  );
  ok(encodeCasualMode(true) === '1' && encodeCasualMode(false) === '0', 'casual mode encode');
  ok(
    parseOnboarded('1') === true &&
      parseOnboarded(null) === false &&
      parseOnboarded('0') === false &&
      parseOnboarded('true') === false,
    'onboarded flag strict parse',
  );

  ok(
    effectiveReduceMotion('reduce', false) === true &&
      effectiveReduceMotion('full', true) === false &&
      effectiveReduceMotion('auto', true) === true &&
      effectiveReduceMotion('auto', false) === false,
    'effective reduce motion follows explicit pref or OS for auto',
  );

  ok(
    bootQuality('high', { lowOverride: true, coarse: true, lowCores: true }) === 'low' &&
      bootQuality('auto', { lowOverride: true }) === 'low',
    'boot quality low override wins',
  );
  ok(
    bootQuality('high', { coarse: true, lowCores: true }) === 'high' &&
      bootQuality('medium', {}) === 'medium' &&
      bootQuality('low', { coarse: false, lowCores: false }) === 'low',
    'boot quality explicit preference beats heuristics',
  );
  ok(
    bootQuality('auto', { coarse: true }) === 'medium' &&
      bootQuality('auto', { lowCores: true }) === 'medium' &&
      bootQuality('auto', { coarse: true, lowCores: false }) === 'medium' &&
      bootQuality('auto', { coarse: true, lowCores: true }) === 'low' &&
      bootQuality('auto', {}) === 'high',
    'boot quality auto heuristics',
  );
  ok(
    clampQualityPref('high', { coarse: true, canHigh: false }) === 'medium' &&
      clampQualityPref('high', { coarse: true, canHigh: true }) === 'high' &&
      clampQualityPref('high', { coarse: false, canHigh: false }) === 'medium' &&
      clampQualityPref('medium', { coarse: true, canHigh: false }) === 'medium' &&
      bootQuality('high', { coarse: true, canHigh: false }) === 'medium' &&
      bootQuality('high', { coarse: false, canHigh: false }) === 'medium' &&
      bootQuality('high', { coarse: true, canHigh: true }) === 'high' &&
      bootQuality('auto', { coarse: true, lowCores: true, canHigh: false }) === 'low' &&
      bootQuality('auto', { canHigh: false }) === 'medium' &&
      bootQuality('auto', { canHigh: true }) === 'high',
    'boot quality High requires HDR capability guard',
  );

  ok(
    qualityDpr('high', 2) === 1.5 &&
      qualityDpr('high', 1.25) === 1.25 &&
      qualityDpr('medium', 2) === 1 &&
      qualityDpr('medium', 0.8) === 0.8 &&
      qualityDpr('low', 2) === 0.75 &&
      qualityDpr('low', 0.6) === 0.6,
    'quality DPR caps per tier',
  );
  ok(
    qualityDpr('high', 0.2) === 0.5 &&
      qualityDpr('medium', 0.1) === 0.5 &&
      qualityDpr('low', 0.25) === 0.5 &&
      qualityDpr('high', NaN) === 1 &&
      qualityDpr('medium', Infinity) === 1 &&
      qualityDpr('low', NaN) === 0.75 &&
      qualityDpr('high', -1) === 1,
    'quality DPR floor, invalid fallback and fallback cap',
  );
  ok(
    qualityPostfx('high') === true && qualityPostfx('medium') === false && qualityPostfx('low') === false,
    'quality postfx only on high tier',
  );
  ok(
    qualityFxScale('high') === 1 && qualityFxScale('medium') === 1 && qualityFxScale('low') === 0.5,
    'quality FX scale halves only on low tier',
  );

  const median = makeQualityMonitor('auto', 'high');
  for (const bad of [NaN, 0, -1, 251, Infinity]) observeQualityFrame(median, bad, 0, true);
  ok(
    median.samples.length === 0 && median.slowWindows === 0 && median.fastWindows === 0 && median.outliers === 1,
    'quality monitor ignores invalid frame times and records outliers',
  );

  feed(median, 30, 30);
  ok(median.samples.length === 30 && median.slowWindows === 0, 'quality monitor buffers below 60 frames');
  feed(median, 10, 30);
  ok(
    median.samples.length === 0 && median.slowWindows === 0 && median.fastWindows === 0,
    'quality median window clears after 60 samples and averages mixed samples',
  );
  feed(median, 24, 60);
  feed(median, 14, 60);
  ok(median.slowWindows === 0 && median.fastWindows === 0, 'quality thresholds are strict at 24ms and 14ms');
  feed(median, 13.9, 60);
  ok(median.fastWindows === 1 && median.slowWindows === 0, 'median below 14ms counts as fast window');
  feed(median, 24.1, 60);
  ok(median.slowWindows === 1 && median.fastWindows === 0, 'median above 24ms counts as slow and resets fast');

  const exact36 = makeQualityMonitor('auto', 'high');
  feed(exact36, 36, 60, 0);
  ok(exact36.slowWindows === 1 && exact36.pending === null, 'median 36ms is slow but not very slow');

  const slow2 = makeQualityMonitor('auto', 'high');
  feed(slow2, 30, 60, 0);
  ok(slow2.pending === null && slow2.slowWindows === 1, 'one slow window below very-slow does not queue downgrade');
  feed(slow2, 30, 60, 0);
  ok(slow2.pending === 'medium' && slow2.slowWindows === 2, 'two slow windows queue one-tier downgrade');
  ok(commitPendingQuality(slow2, 1000) === 'medium', 'commit applies queued tier');
  ok(
    slow2.tier === 'medium' &&
      slow2.pending === null &&
      slow2.samples.length === 0 &&
      slow2.slowWindows === 0 &&
      slow2.fastWindows === 0 &&
      slow2.changes === 1 &&
      slow2.lastChangeAt === 1000 &&
      slow2.cooldownUntil === 11000,
    'commit resets window state and starts cooldown',
  );
  ok(
    commitPendingQuality(slow2, 2000) === null && slow2.tier === 'medium' && slow2.changes === 1,
    'commit with no pending is a no-op',
  );

  const very = makeQualityMonitor('auto', 'high');
  feed(very, 40, 60, 0);
  ok(very.pending === 'medium', 'single very-slow window queues downgrade');
  feed(very, 40, 60, 0);
  ok(very.pending === 'medium', 'queued downgrade is not escalated before commit');
  const midVery = makeQualityMonitor('auto', 'medium');
  feed(midVery, 37, 60, 0);
  ok(midVery.pending === 'low', 'very-slow window steps medium down to low');
  const lowVery = makeQualityMonitor('auto', 'low');
  feed(lowVery, 40, 60, 0);
  ok(lowVery.pending === null && lowVery.tier === 'low', 'very-slow window at low tier does not queue');

  const fastLow = makeQualityMonitor('auto', 'low');
  feed(fastLow, 10, 60 * 7, 0);
  ok(fastLow.fastWindows === 7 && fastLow.pending === null, 'seven fast windows do not queue upgrade');
  feed(fastLow, 10, 60, 0);
  ok(fastLow.fastWindows === 8 && fastLow.pending === 'medium', 'eight fast windows queue one-tier upgrade');
  ok(commitPendingQuality(fastLow, 0) === 'medium' && fastLow.tier === 'medium', 'commit applies fast upgrade');
  const fastMid = makeQualityMonitor('auto', 'medium');
  feed(fastMid, 10, 60 * 8, 0);
  ok(fastMid.pending === 'high', 'fast upgrade steps medium up to high');
  const fastHigh = makeQualityMonitor('auto', 'high');
  feed(fastHigh, 10, 60 * 8, 0);
  ok(fastHigh.pending === null && fastHigh.fastWindows === 8, 'fast windows at high tier do not queue');

  const hyst = makeQualityMonitor('auto', 'medium');
  feed(hyst, 30, 60, 0);
  feed(hyst, 10, 60, 0);
  feed(hyst, 30, 60, 0);
  ok(
    hyst.pending === null && hyst.slowWindows === 1 && hyst.fastWindows === 0,
    'alternating slow and fast windows reset each other without pending',
  );
  const hystFast = makeQualityMonitor('auto', 'low');
  feed(hystFast, 10, 60 * 7, 0);
  feed(hystFast, 30, 60, 0);
  ok(
    hystFast.fastWindows === 0 && hystFast.slowWindows === 1 && hystFast.pending === null,
    'slow window breaks fast upgrade streak',
  );

  const manual = makeQualityMonitor('medium', 'medium');
  feed(manual, 40, 60, 0);
  feed(manual, 10, 60 * 8, 0);
  ok(manual.pending === null && manual.tier === 'medium', 'manual preference never auto-changes tier');

  const auto = makeQualityMonitor('auto', 'high');
  feed(auto, 40, 60, 0);
  ok(commitPendingQuality(auto, 1000) === 'medium' && auto.cooldownUntil === 11000, 'commit starts 10s cooldown');
  feed(auto, 40, 60, 10999);
  ok(auto.pending === null && auto.tier === 'medium', 'cooldown blocks auto downgrade before expiry');
  feed(auto, 40, 60, 11000);
  ok(auto.pending === 'low', 'auto downgrade allowed at cooldown boundary');
  ok(
    commitPendingQuality(auto, 11000) === 'low' &&
      auto.changes === 2 &&
      auto.downgrades === 2 &&
      auto.upgrades === 0,
    'second auto downgrade applies and records direction counters',
  );
  feed(auto, 10, 60 * 8, 50000);
  ok(auto.pending === 'medium', 'auto recovery is not hard-locked after two changes');
  ok(commitPendingQuality(auto, 50000) === 'medium' && auto.upgrades === 1, 'recovery upgrade applies after cooldown');
  feed(auto, 10, 60 * 8, 60000);
  ok(auto.pending === 'high', 'second cautious upgrade queues at medium');
  ok(commitPendingQuality(auto, 60000) === 'high' && auto.upgrades === 2, 'second upgrade applies');
  feed(auto, 10, 60 * 8, 70000);
  ok(auto.pending === null && auto.tier === 'high', 'third auto upgrade is blocked by cautious cap');

  const idle = makeQualityMonitor('auto', 'high');
  feed(idle, 40, 60, 0);
  feed(idle, 20, 30, 0);
  observeQualityFrame(idle, 20, 0, false);
  ok(
    idle.samples.length === 0 && idle.slowWindows === 0 && idle.fastWindows === 0 && idle.pending === 'medium',
    'inactive frame clears samples and window counters but keeps pending',
  );

  const pref = makeQualityMonitor('auto', 'high');
  feed(pref, 40, 60, 0);
  ok(pref.pending === 'medium', 'auto monitor queues pending before preference tests');
  ok(setQualityPreference(pref, 'auto', 5000) === null, 'setting auto returns null');
  ok(
    pref.pref === 'auto' &&
      pref.tier === 'high' &&
      pref.pending === null &&
      pref.samples.length === 0 &&
      pref.slowWindows === 0 &&
      pref.fastWindows === 0 &&
      pref.changes === 0 &&
      pref.cooldownUntil === 5000,
    'setting auto keeps tier, clears pending and resets auto budget cooldown',
  );
  feed(pref, 40, 60, 5000);
  ok(setQualityPreference(pref, 'medium', 6000) === 'medium', 'explicit preference returns applied tier');
  ok(
    pref.pref === 'medium' &&
      pref.tier === 'medium' &&
      pref.pending === null &&
      pref.samples.length === 0 &&
      pref.slowWindows === 0 &&
      pref.fastWindows === 0 &&
      pref.changes === 0 &&
      pref.cooldownUntil === 16000,
    'explicit preference sets tier, clears pending and starts cooldown',
  );
  feed(pref, 40, 60, 6000);
  feed(pref, 10, 60 * 8, 10000);
  ok(pref.pending === null && pref.tier === 'medium', 'explicit preference disables auto adjustments');
  ok(
    setQualityPreference(pref, 'auto', 20000) === null && pref.tier === 'medium' && pref.cooldownUntil === 20000,
    'switching back to auto keeps current tier',
  );
}

// --- M4 performance policy, FPS gate, LOD and monitor hardening ---
{
  const feedM4 = (m: QualityMonitor, frameMs: number, frames: number, nowMs = 0, active = true): void => {
    for (let i = 0; i < frames; i++) observeQualityFrame(m, frameMs, nowMs, active);
  };

  ok(
    qualityFpsCap('low') === 30 &&
      qualityFpsCap('medium') === 60 &&
      qualityFpsCap('high') === 60,
    'M4 FPS caps: low 30, medium/high 60',
  );

  ok(MAX_FRAME_DT_SECONDS === 0.05, 'M4 max frame dt constant is 50ms');
  ok(
    clampFrameDt(1000) === 0.05 &&
      clampFrameDt(50) === 0.05 &&
      clampFrameDt(49.9) === 0.0499 &&
      clampFrameDt(16.6667) === 0.0166667 &&
      clampFrameDt(0) === 0 &&
      clampFrameDt(-5) === 0 &&
      clampFrameDt(Number.NaN) === 0 &&
      clampFrameDt(Number.POSITIVE_INFINITY) === 0,
    'M4 clampFrameDt caps at 50ms and sanitizes invalid values',
  );

  const runGate = (cap: 30 | 60, hz: number, frames: number): number[] => {
    const accepted: number[] = [];
    let last = 0;
    for (let i = 0; i < frames; i++) {
      const now = 1000 + (i * 1000) / hz;
      if (fpsFrameDue(last, now, cap)) {
        accepted.push(i);
        last = now;
      }
    }
    return accepted;
  };
  ok(
    JSON.stringify(runGate(60, 120, 12)) === JSON.stringify([0, 2, 4, 6, 8, 10]) &&
      JSON.stringify(runGate(30, 120, 12)) === JSON.stringify([0, 4, 8]) &&
      JSON.stringify(runGate(60, 60, 6)) === JSON.stringify([0, 1, 2, 3, 4, 5]) &&
      JSON.stringify(runGate(30, 60, 6)) === JSON.stringify([0, 2, 4]),
    'M4 fpsFrameDue gates 120Hz/60Hz displays to 60/30fps',
  );
  ok(
    fpsFrameDue(0, 5, 60) === true &&
      fpsFrameDue(1000, 1015, 60) === false &&
      fpsFrameDue(1000, 1015.6667, 60) === true &&
      fpsFrameDue(1000, 1032.3334, 30) === true &&
      fpsFrameDue(1000, 1032, 30) === false &&
      fpsFrameDue(1000, Number.NaN, 60) === false &&
      fpsFrameDue(1000, 5000, 0) === true &&
      fpsFrameDue(1000, 5000, Number.NaN) === true,
    'M4 fpsFrameDue 1ms tolerance and invalid inputs',
  );

  const intervalsFrom = (cap: 30 | 60, hz: number, frames: number): { tick: number; ms: number[] } => {
    const accepted = runGate(cap, hz, frames);
    const ms: number[] = [];
    for (let i = 1; i < accepted.length; i++) ms.push(((accepted[i] - accepted[i - 1]) * 1000) / hz);
    return { tick: 1000 / hz, ms };
  };
  const beat75 = intervalsFrom(60, 75, 8);
  const m75 = makeQualityMonitor('auto', 'high');
  for (let i = 0; i < 60; i++) observeQualityFrame(m75, beat75.ms[i % beat75.ms.length], i * 26.667, true, beat75.tick);
  ok(
    beat75.ms.length > 0 &&
      beat75.ms.every((ms) => Math.abs(ms - 26.6667) < 0.01) &&
      m75.slowWindows === 0 &&
      m75.fastWindows === 0 &&
      m75.pending === null,
    'M4 75Hz gate-paced 26.7ms beat is neutral for monitor',
  );
  const beat80 = intervalsFrom(60, 80, 8);
  const m80 = makeQualityMonitor('auto', 'high');
  for (let i = 0; i < 60; i++) observeQualityFrame(m80, beat80.ms[i % beat80.ms.length], i * 25, true, beat80.tick);
  ok(
    beat80.ms.length > 0 &&
      beat80.ms.every((ms) => Math.abs(ms - 25) < 0.01) &&
      m80.slowWindows === 0 &&
      m80.fastWindows === 0 &&
      m80.pending === null,
    'M4 80Hz gate-paced 25ms beat is neutral for monitor',
  );
  const beatLow = intervalsFrom(30, 75, 8);
  const mLowBeat = makeQualityMonitor('auto', 'low', { coarse: true, canHigh: true });
  for (let i = 0; i < 60; i++) observeQualityFrame(mLowBeat, beatLow.ms[i % beatLow.ms.length], i * 40, true, beatLow.tick);
  ok(
    beatLow.ms.length > 0 &&
      beatLow.ms.every((ms) => Math.abs(ms - 40) < 0.01) &&
      mLowBeat.slowWindows === 0 &&
      mLowBeat.pending === null,
    'M4 Low 30fps cap at 75Hz paces at 40ms without slow window',
  );
  const realSlow75 = makeQualityMonitor('auto', 'high');
  for (let i = 0; i < 60; i++) observeQualityFrame(realSlow75, 30, i * 30, true, 1000 / 75);
  ok(
    realSlow75.slowWindows === 1 && realSlow75.pending === null,
    'M4 30ms frames on 75Hz tick are slow, not beat-paced',
  );
  for (let i = 0; i < 60; i++) observeQualityFrame(realSlow75, 30, 600 + i * 30, true, 1000 / 75);
  ok(realSlow75.pending === 'medium', 'M4 sustained 30ms frames on 75Hz still queue downgrade');
  const verySlow75 = makeQualityMonitor('auto', 'high');
  for (let i = 0; i < 60; i++) observeQualityFrame(verySlow75, 40, i * 40, true, 1000 / 75);
  ok(
    verySlow75.slowWindows === 1 && verySlow75.pending === 'medium',
    'M4 40ms 3-tick frames on 75Hz are very slow, not the 2-tick cap beat',
  );
  const slow120 = makeQualityMonitor('auto', 'high');
  for (let i = 0; i < 60; i++) observeQualityFrame(slow120, 25, i * 25, true, 1000 / 120);
  ok(
    slow120.slowWindows === 1 && slow120.pending === null,
    'M4 25ms 3-tick frames on 120Hz are slow, not the 2-tick cap beat',
  );
  for (let i = 0; i < 60; i++) observeQualityFrame(slow120, 25, 1500 + i * 25, true, 1000 / 120);
  ok(slow120.pending === 'medium', 'M4 sustained 25ms frames on 120Hz queue downgrade');

  ok(
    qualityAnisotropy('low') === 1 &&
      qualityAnisotropy('medium') === 2 &&
      qualityAnisotropy('high') === 4,
    'M4 anisotropy caps per tier',
  );
  const highLod = qualityLod('high');
  const mediumLod = qualityLod('medium');
  const lowLod = qualityLod('low');
  ok(
    highLod.skyWidthSegments === 32 &&
      highLod.skyHeightSegments === 20 &&
      highLod.skyCloudOctaves === 4 &&
      highLod.skyScudOctaves === 3 &&
      highLod.oceanRings === 150 &&
      highLod.oceanSectors === 128,
    'M4 High LOD preserves legacy sky/ocean constants',
  );
  ok(
    mediumLod.skyWidthSegments === 32 &&
      mediumLod.skyHeightSegments === 20 &&
      mediumLod.skyCloudOctaves === 4 &&
      mediumLod.skyScudOctaves === 3 &&
      mediumLod.oceanRings === 112 &&
      mediumLod.oceanSectors === 96,
    'M4 Medium LOD trims ocean grid only',
  );
  ok(
    lowLod.skyWidthSegments === 24 &&
      lowLod.skyHeightSegments === 14 &&
      lowLod.skyCloudOctaves === 3 &&
      lowLod.skyScudOctaves === 2 &&
      lowLod.oceanRings === 80 &&
      lowLod.oceanSectors === 64,
    'M4 Low LOD trims sky octaves/grid and ocean grid',
  );

  const coarseAuto = makeQualityMonitor('auto', 'medium', { coarse: true, canHigh: true });
  feedM4(coarseAuto, 10, 60 * 8, 0);
  ok(coarseAuto.pending === null && coarseAuto.fastWindows === 8, 'M4 coarse auto monitor never queues High');
  const coarseFromLow = makeQualityMonitor('auto', 'low', { coarse: true, canHigh: true });
  feedM4(coarseFromLow, 10, 60 * 8, 0);
  ok(coarseFromLow.pending === 'medium', 'M4 coarse auto may recover Low to Medium');
  const noCapAuto = makeQualityMonitor('auto', 'medium', { coarse: false, canHigh: false });
  feedM4(noCapAuto, 10, 60 * 8, 0);
  ok(noCapAuto.pending === null, 'M4 missing HDR capability blocks auto High');
  const desktopAuto = makeQualityMonitor('auto', 'medium', { coarse: false, canHigh: true });
  feedM4(desktopAuto, 10, 60 * 8, 0);
  ok(desktopAuto.pending === 'high', 'M4 desktop-capable auto can still queue High');

  const postCap = makeQualityMonitor('auto', 'medium', { coarse: true, canHigh: true });
  feedM4(postCap, 1000 / 60, 60 * 10, 0);
  ok(postCap.pending === null && postCap.fastWindows === 0 && postCap.slowWindows === 0, 'M4 60fps-capped frames are neutral for monitor');
  const outlier = makeQualityMonitor('auto', 'high');
  feedM4(outlier, 251, 3, 0);
  feedM4(outlier, 30, 60, 0);
  ok(outlier.outliers === 3 && outlier.samples.length === 0 && outlier.slowWindows === 1, 'M4 >250ms frames count as outliers only');
  const reset = makeQualityMonitor('auto', 'high');
  feedM4(reset, 40, 60, 0);
  ok(reset.pending === 'medium', 'M4 reset fixture queues pending');
  resetQualityWindow(reset);
  ok(
    reset.samples.length === 0 && reset.slowWindows === 0 && reset.fastWindows === 0 && reset.pending === 'medium',
    'M4 resetQualityWindow clears samples/windows and keeps pending',
  );

  const capUp = makeQualityMonitor('auto', 'low', { coarse: false, canHigh: true });
  feedM4(capUp, 10, 60 * 8, 0);
  ok(commitPendingQuality(capUp, 0) === 'medium' && capUp.upgrades === 1, 'M4 upgrade counter starts at one');
  feedM4(capUp, 10, 60 * 8, 10000);
  ok(commitPendingQuality(capUp, 10000) === 'high' && capUp.upgrades === 2, 'M4 second cautious upgrade reaches High');
  feedM4(capUp, 10, 60 * 8, 25000);
  ok(capUp.pending === null && capUp.tier === 'high', 'M4 third auto upgrade blocked by cautious cap');
  ok(
    setQualityPreference(capUp, 'auto', 30000) === null &&
      capUp.upgrades === 0 &&
      capUp.downgrades === 0 &&
      capUp.changes === 0 &&
      capUp.pending === null &&
      capUp.samples.length === 0,
    'M4 preference change resets auto budget and window',
  );
}

// --- touch controls ---
{
  ok(TOUCH_DOUBLE_HOLD_MS === DOUBLE_HOLD_TIME * 1000, 'touch double-hold threshold matches DOUBLE_HOLD_TIME');
  ok(TOUCH_RESTART_CONFIRM_MS === 1500, 'touch restart confirm window is 1500ms');
  ok(controlRole('steer-left') === 'steer' && controlRole('steer-right') === 'steer', 'both steer buttons share steer role');
  ok(controlRole('throttle') === 'throttle' && controlRole('boost') === 'throttle' && controlRole('brake') === 'throttle', 'throttle controls share throttle role');
  ok(controlRole('fire') === 'fire', 'fire control role');

  const tc = new TouchControls();
  let s = tc.snapshot();
  ok(s.scheme === 'standard' && s.steer === 0 && s.throttle === null && !s.fireHeld && s.pointers === 0, 'touch initial snapshot neutral');
  ok(tc.claim(1, 'steer-left', 100), 'claim steer-left');
  ok(tc.snapshot().steer === 1 && tc.controlOf(1) === 'steer-left', 'steer-left gives +1');
  ok(tc.claim(2, 'steer-right', 100), 'claim steer-right simultaneously with other pointer');
  ok(tc.snapshot().steer === 0 && tc.snapshot().pointers === 2, 'both steer buttons cancel to neutral');
  ok(!tc.claim(3, 'steer-left', 100), 'duplicate steer-left control rejected');
  ok(!tc.claim(1, 'fire', 100), 'one pointer one role enforced');
  ok(tc.release(2, 180)?.control === 'steer-right' && tc.snapshot().steer === 1, 'releasing right restores left steer');
  ok(tc.release(1, 190)?.fireShot === 'none' && tc.snapshot().steer === 0, 'releasing steer returns neutral');
  ok(tc.release(99, 200) === null, 'unclaimed pointerup ignored');

  ok(tc.setThrottle(0.4) === 0.4 && tc.snapshot().throttle === 0.4, 'standard throttle set');
  ok(tc.setThrottle(1.7) === 1 && tc.setThrottle(-2) === 0, 'standard throttle clamps to [0,1]');
  ok(
    tc.setThrottle(0.4) === 0.4 &&
      tc.setThrottle(Number.NaN) === 0.4 &&
      tc.snapshot().throttle === 0.4,
    'standard throttle ignores non-finite and keeps previous',
  );
  ok(tc.claim(4, 'throttle', 0), 'standard throttle pointer claimed');
  ok(!tc.claim(5, 'throttle', 0), 'second throttle pointer rejected');
  ok(!tc.claim(5, 'boost', 0) && !tc.claim(5, 'brake', 0), 'casual controls rejected in standard scheme');
  tc.setThrottle(0.8);
  tc.release(4, 50);
  ok(tc.snapshot().throttle === 0.8, 'standard throttle persists after release');
  ok(tc.claim(4, 'throttle', 60) && tc.release(4, 70) !== null, 'standard throttle can be reclaimed');

  tc.setScheme('casual');
  ok(tc.snapshot().scheme === 'casual' && tc.snapshot().throttle === null, 'casual throttle neutral until button held');
  ok(tc.claim(10, 'boost', 0) && tc.snapshot().throttle === 1, 'casual boost gives throttle 1');
  ok(!tc.claim(11, 'brake', 0), 'casual boost/brake share throttle role');
  ok(!tc.claim(12, 'throttle', 0), 'standard slider rejected in casual scheme');
  tc.release(10, 100);
  ok(tc.snapshot().throttle === null, 'casual boost release returns cruise');
  ok(tc.claim(11, 'brake', 120) && tc.snapshot().throttle === 0, 'casual brake gives throttle 0');
  tc.release(11, 150);
  ok(tc.snapshot().throttle === null, 'casual brake release returns cruise');
  tc.setScheme('standard');
  ok(tc.snapshot().throttle === 0.8, 'standard throttle value survives scheme round-trip');

  const sc = new TouchControls();
  sc.setScheme('casual');
  ok(sc.claim(1, 'boost', 0) && sc.claim(2, 'steer-left', 0) && sc.claim(3, 'fire', 0), 'casual multi-role pointer claims');
  sc.setScheme('standard');
  ok(sc.controlOf(1) === null && sc.controlOf(2) === 'steer-left' && sc.controlOf(3) === 'fire', 'scheme switch drops throttle-role pointers only');

  const fc = new TouchControls();
  ok(fc.claim(1, 'fire', 1000), 'touch fire claim');
  const tap = fc.release(1, 1449);
  ok(tap?.fireShot === 'single' && tap.durationMs === 449 && !fc.snapshot().fireHeld, '449ms hold releases single');
  ok(fc.claim(2, 'fire', 2000), 'second fire pointer claim after release');
  const hold = fc.release(2, 2450);
  ok(hold?.fireShot === 'double' && hold.durationMs === 450, '450ms hold boundary releases double');
  ok(fc.claim(3, 'fire', 3000), 'fire claim before cancel');
  ok(!fc.claim(4, 'fire', 3010), 'second simultaneous fire pointer rejected');
  ok(fc.cancel(3) && fc.snapshot().fireHeld === false && fc.snapshot().fireOwner === null, 'fire cancel drops hold without shot');
  ok(fc.release(3, 3500) === null, 'release after cancel ignored (no queued shot)');
  ok(fc.claim(5, 'fire', 4000) && fc.release(5, 3900)?.fireShot === 'single', 'negative hold duration clamps to single');
  ok(!fc.claim(Number.NaN, 'fire', 0) && fc.claim(6, 'steer-left', Number.NaN), 'invalid pointer id rejected, non-finite clock sanitized');
  ok(fc.snapshot().steer === 1, 'steer claim with non-finite clock still works');
  fc.release(6, 0);
  ok(fc.claim(7, 'fire', Number.NaN) && fc.snapshot().holdStartedAt === 0, 'fire claim with non-finite clock starts at 0');
  ok(fc.release(7, 450)?.fireShot === 'double', 'non-finite clock sanitized to 0 for duration');

  ok(fc.startExternalFire('key', 6000), 'keyboard fire owns hold');
  s = fc.snapshot();
  ok(s.fireHeld && s.fireOwner === 'key' && s.holdStartedAt === 6000, 'snapshot reports keyboard fire owner');
  ok(!fc.claim(8, 'fire', 6010), 'touch fire ignored while keyboard owns fire');
  ok(!fc.startExternalFire('mouse', 6020), 'second source mouse not promoted while key owns fire');
  ok(fc.releaseExternalFire('mouse', 6100) === null, 'non-owner release ignored');
  ok(!fc.release(8, 6100), 'unclaimed touch pointer not promoted on key release');
  const keyRel = fc.releaseExternalFire('key', 6450);
  ok(keyRel?.fireShot === 'double' && keyRel.durationMs === 450 && !fc.snapshot().fireHeld, 'keyboard release resolves exactly once');
  ok(fc.startExternalFire('mouse', 7000) && !fc.claim(9, 'fire', 7010), 'mouse fire blocks touch fire');
  ok(fc.cancelExternalFire('mouse') && !fc.snapshot().fireHeld, 'mouse fire cancel clears owner');
  ok(fc.claim(9, 'fire', 8000) && !fc.startExternalFire('key', 8010), 'keyboard source rejected while touch owns fire');
  fc.release(9, 8100);

  const cc = new TouchControls();
  cc.setScheme('casual');
  cc.setThrottle(0.25);
  cc.claim(1, 'steer-left', 10);
  cc.claim(2, 'boost', 10);
  cc.claim(3, 'fire', 10);
  ok(cc.snapshot().steer === 1 && cc.snapshot().throttle === 1 && cc.snapshot().fireHeld, 'three simultaneous controls active');
  ok(cc.cancelAll('pause') === 3, 'cancelAll reports cleared touch pointers');
  s = cc.snapshot();
  ok(s.steer === 0 && s.throttle === null && !s.fireHeld && s.pointers === 0 && s.controls.length === 0, 'cancelAll clears all touch state');
  ok(cc.cancelAll('pause') === 0 && cc.release(3, 20) === null, 'cancelAll is idempotent and queues no shot');
  cc.startExternalFire('key', 30);
  ok(cc.cancelAll('blur') === 1 && !cc.snapshot().fireHeld, 'cancelAll also drops external fire owner');
  cc.setScheme('standard');
  cc.setThrottle(0.6);
  cc.claim(4, 'steer-left', 40);
  cc.claim(5, 'fire', 40);
  ok(cc.cancelAll('hidden') === 2 && cc.snapshot().steer === 0 && !cc.snapshot().fireHeld, 'cancelAll clears pointers');
  ok(cc.snapshot().throttle === 0.6, 'cancelAll preserves persistent standard throttle');
  ok(cc.claim(4, 'steer-left', 50) && cc.snapshot().steer === 1, 'controls reclaimable after cancelAll');
  cc.cancelAll('reset');
  ok(cc.snapshot().steer === 0, 'reclaimable controls stay cleared after second cancelAll');

  const rc = new TouchControls();
  rc.setScheme('casual');
  rc.setThrottle(0.9);
  rc.claim(1, 'boost', 0);
  rc.startExternalFire('key', 0);
  rc.requestRestart(0);
  rc.reset();
  s = rc.snapshot();
  ok(s.controls.length === 0 && !s.fireHeld && !s.restartArmed && s.throttle === null, 'reset clears pointers, external fire, restart arm and throttle');
  rc.setScheme('standard');
  ok(rc.snapshot().throttle === null, 'reset clears persistent standard throttle');

  const ac = new TouchControls();
  ok(!ac.requestRestart(1000) && ac.snapshot().restartArmed, 'first restart tap arms confirmation');
  ok(!ac.requestRestart(2501) && ac.snapshot().restartArmed, 'restart arm expires after 1500ms and re-arms');
  ok(ac.requestRestart(4001) && !ac.snapshot().restartArmed, 'restart confirms at 1500ms boundary');
  ok(!ac.requestRestart(5000) && ac.snapshot().restartArmed, 'restart re-arms after a confirmed attempt');
  ok(ac.cancelRestart() && !ac.snapshot().restartArmed && !ac.cancelRestart(), 'cancelRestart clears once');
  ac.requestRestart(6000);
  ok(ac.cancelAll('pause') === 0 && !ac.snapshot().restartArmed, 'cancelAll clears restart arm');
  ok(!ac.requestRestart(7000) && ac.requestRestart(7100) && !ac.snapshot().restartArmed, 'cancel-free arm/confirm sequence');

  const cam = new TouchControls();
  ok(cam.pulseCamera() === 1 && cam.pulseCamera() === 2 && cam.snapshot().cameraCycle === 2, 'camera pulse counter');
  ok(cam.isHeld('fire') === false && cam.isHeld('steer-left') === false, 'isHeld false when idle');
  cam.claim(1, 'steer-left', 0);
  ok(cam.isHeld('steer-left') === true && cam.snapshot().controls[0] === 'steer-left', 'isHeld reflects active control');

  const bad = new TouchControls();
  bad.setScheme('bogus' as 'standard');
  ok(bad.snapshot().scheme === 'standard', 'invalid scheme ignored');
  ok(!bad.claim(1, 'bogus' as 'fire', 0), 'unknown control rejected');
  ok(controlRole('nope' as 'fire') === 'menu', 'controlRole falls back to menu for unknown control');
  ok(bad.steer() === 0 && bad.throttle() === null, 'scalar touch accessors neutral when idle');
}

// --- viewport / orientation / lifecycle policy ---
{
  ok(RESIZE_DEBOUNCE_MS === 120, 'resize debounce constant is 120ms');
  ok(isPortraitViewport(390, 844) && isPortraitViewport(768, 1024), 'portrait viewports detected');
  ok(!isPortraitViewport(844, 390) && !isPortraitViewport(1024, 768), 'landscape viewports not portrait');
  ok(!isPortraitViewport(500, 500), 'square viewport is not portrait');
  ok(
    !isPortraitViewport(0, 844) &&
      !isPortraitViewport(390, 0) &&
      !isPortraitViewport(-390, 844) &&
      !isPortraitViewport(Number.NaN, 844) &&
      !isPortraitViewport(390, Number.POSITIVE_INFINITY),
    'invalid viewport dimensions are not portrait',
  );
  ok(
    isActivePhase('countdown') && isActivePhase('racing') && isActivePhase('sinking'),
    'active gameplay phases',
  );
  ok(
    !isActivePhase('over') && !isActivePhase('refit') && !isActivePhase('') && !isActivePhase('bogus'),
    'non-active phases rejected',
  );
  ok(shouldAutoPause('racing', false) && shouldAutoPause('countdown', false) && shouldAutoPause('sinking', false), 'auto pause active and unpaused');
  ok(!shouldAutoPause('racing', true) && !shouldAutoPause('over', false) && !shouldAutoPause('refit', false), 'auto pause skipped when paused or inactive');

  ok(shouldRotateLock(true, 390, 844, 'racing'), 'touch portrait active locks rotation');
  ok(shouldRotateLock(true, 320, 568, 'countdown') && shouldRotateLock(true, 768, 1024, 'sinking'), 'touch portrait locks in all active phases');
  ok(!shouldRotateLock(true, 844, 390, 'racing'), 'touch landscape does not lock');
  ok(!shouldRotateLock(true, 390, 844, 'over') && !shouldRotateLock(true, 390, 844, 'refit'), 'inactive phases do not lock');
  ok(!shouldRotateLock(false, 390, 844, 'racing'), 'desktop portrait never locks');
  ok(!shouldRotateLock(true, 390, 844, 'bogus'), 'unknown phase never locks');
  ok(!shouldRotateLock(true, 500, 500, 'racing'), 'square touch viewport does not lock');

  ok(shouldShowRotateOverlay(true, 390, 844, 'racing', true, 'rotate'), 'rotate overlay shown when auto-paused by rotation');
  ok(shouldShowRotateOverlay(true, 390, 844, 'racing', true, 'hidden'), 'rotate overlay shown when auto-paused hidden in portrait');
  ok(shouldShowRotateOverlay(true, 390, 844, 'countdown', true, 'blur'), 'rotate overlay shown for blur auto-pause in portrait');
  ok(!shouldShowRotateOverlay(true, 390, 844, 'racing', true, 'user'), 'portrait user pause menu is not covered by rotate overlay');
  ok(!shouldShowRotateOverlay(true, 390, 844, 'racing', false, 'rotate'), 'rotate overlay hidden when unpaused');
  ok(!shouldShowRotateOverlay(true, 390, 844, 'racing', true, null), 'rotate overlay hidden when no pause reason');
  ok(!shouldShowRotateOverlay(true, 844, 390, 'racing', true, 'rotate'), 'rotate overlay hidden in landscape');
  ok(!shouldShowRotateOverlay(false, 390, 844, 'racing', true, 'rotate'), 'rotate overlay hidden on desktop');
  ok(!shouldShowRotateOverlay(true, 390, 844, 'over', true, 'rotate'), 'rotate overlay hidden when not active');

  ok(canResume(true, 844, 390, 'racing'), 'touch landscape can resume');
  ok(!canResume(true, 390, 844, 'racing'), 'touch portrait active cannot resume');
  ok(!canResume(true, 390, 844, 'countdown') && !canResume(true, 390, 844, 'sinking'), 'touch portrait cannot resume during countdown/sinking');
  ok(canResume(false, 390, 844, 'racing'), 'desktop can resume even in portrait');
  ok(canResume(true, 390, 844, 'over') && canResume(true, 390, 844, 'refit'), 'inactive phases allow resume');
  ok(canResume(true, 500, 500, 'racing'), 'square viewport allows resume');
}

// --- M3 audio lifecycle policy ---
{
  ok(normalizeAudioState('running') === 'running', 'audio normalize running');
  ok(normalizeAudioState('suspended') === 'suspended', 'audio normalize suspended');
  ok(normalizeAudioState('interrupted') === 'interrupted', 'audio normalize interrupted');
  ok(normalizeAudioState('closed') === 'failed', 'audio normalize closed -> failed');
  ok(normalizeAudioState('weird') === 'suspended' && normalizeAudioState(null) === 'suspended', 'audio normalize unknown -> suspended');

  class FakeCtx implements AudioContextLike {
    state = 'suspended';
    resumeCalls = 0;
    suspendCalls = 0;
    closeCalls = 0;
    resumeImpl: () => Promise<void> = () => {
      this.state = 'running';
      return Promise.resolve();
    };
    suspendImpl: () => Promise<void> = () => {
      this.state = 'suspended';
      return Promise.resolve();
    };
    resume(): Promise<void> {
      this.resumeCalls++;
      return this.resumeImpl();
    }
    suspend(): Promise<void> {
      this.suspendCalls++;
      return this.suspendImpl();
    }
    close(): Promise<void> {
      this.closeCalls++;
      return Promise.resolve();
    }
  }

  let created = 0;
  let ctx: FakeCtx | null = null;
  let timers: Array<{ id: number; fn: () => void; ms: number; cleared: boolean }> = [];
  let nextTimer = 1;
  const fakeSetTimeout = (fn: () => void, ms: number): number => {
    const id = nextTimer++;
    timers.push({ id, fn, ms, cleared: false });
    return id;
  };
  const fakeClearTimeout = (id: number): void => {
    const t = timers.find((x) => x.id === id);
    if (t) t.cleared = true;
  };
  const advance = (ms: number): void => {
    for (const t of timers) {
      if (!t.cleared && t.ms <= ms) {
        t.cleared = true;
        t.fn();
      }
    }
  };
  const states: AudioState[] = [];
  const lc = new AudioLifecycle({
    create: () => {
      created++;
      ctx = new FakeCtx();
      return ctx;
    },
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    resumeTimeoutMs: 500,
    onStateChange: (s) => states.push(s),
  });
  ok(lc.state === 'idle' && !lc.ready && !lc.running && !lc.pendingResume, 'audio lazy idle before start');
  ok(created === 0, 'audio create not called before start');

  let resolveResume: (() => void) | null = null;
  ctx = null;
  // First start creates context; fake resume stays pending until resolved.
  const first = new AudioLifecycle({
    create: () => {
      created++;
      const c = new FakeCtx();
      c.resumeImpl = () => new Promise<void>((res) => { resolveResume = res; });
      ctx = c;
      return c;
    },
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    resumeTimeoutMs: 500,
    onStateChange: (s) => states.push(s),
  });
  first.start();
  ok(created === 1 && first.ready && first.pendingResume && first.state === 'suspended', 'audio first start creates one suspended context and resumes');
  ok(ctx !== null && (ctx as unknown as FakeCtx).resumeCalls === 1, 'audio resume called once on first gesture');
  first.start();
  ok(created === 1 && (ctx as unknown as FakeCtx).resumeCalls === 1, 'audio repeated start does not duplicate context or resume');
  if (ctx) (ctx as unknown as FakeCtx).state = 'running';
  if (resolveResume) (resolveResume as () => void)();
  await Promise.resolve();
  await Promise.resolve();
  ok(first.state === 'running' && first.running && !first.pendingResume, 'audio resume resolves to running');
  ok(!first.needsGesture, 'audio running needs no gesture prompt');

  // Timeout then retry on next gesture.
  const retry = new AudioLifecycle({
    create: () => {
      const c = new FakeCtx();
      c.resumeImpl = () => new Promise<void>(() => {});
      ctx = c;
      return c;
    },
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    resumeTimeoutMs: 500,
  });
  retry.start();
  ok(retry.pendingResume && retry.state === 'suspended', 'audio pending resume before timeout');
  advance(500);
  ok(!retry.pendingResume && retry.state === 'suspended' && retry.needsGesture, 'audio resume timeout clears pending and keeps prompt');
  retry.start();
  ok(ctx !== null && (ctx as unknown as FakeCtx).resumeCalls === 2 && retry.pendingResume, 'audio next gesture retries resume');
  if (ctx) (ctx as unknown as FakeCtx).state = 'running';
  retry.sync();
  ok(retry.state === 'running' && !retry.pendingResume, 'audio statechange sync clears pending');

  // Interrupted state resumes only on gesture.
  const interrupted = new AudioLifecycle({
    create: () => {
      const c = new FakeCtx();
      c.state = 'interrupted';
      c.resumeImpl = () => {
        c.state = 'running';
        return Promise.resolve();
      };
      ctx = c;
      return c;
    },
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    resumeTimeoutMs: 500,
  });
  interrupted.start();
  await Promise.resolve();
  await Promise.resolve();
  ok(interrupted.state === 'running' && ctx !== null && (ctx as unknown as FakeCtx).resumeCalls === 1, 'audio interrupted resumes on gesture');

  // Hidden suspend, no auto-resume on visible.
  const vis = new AudioLifecycle({
    create: () => {
      const c = new FakeCtx();
      c.state = 'running';
      ctx = c;
      return c;
    },
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    resumeTimeoutMs: 500,
  });
  vis.start();
  ok(vis.state === 'running', 'audio running context starts without resume');
  vis.setHidden(true);
  ok(vis.state === 'suspended' && ctx !== null && (ctx as unknown as FakeCtx).suspendCalls === 1, 'audio hidden suspends context');
  vis.setHidden(false);
  ok(vis.state === 'suspended' && ctx !== null && (ctx as unknown as FakeCtx).resumeCalls === 0, 'audio visible does not auto-resume');
  vis.start();
  ok(ctx !== null && (ctx as unknown as FakeCtx).resumeCalls === 1, 'audio gesture after visible resumes');

  // Missing AudioContext -> failed, retry create on next gesture.
  let attempts = 0;
  const missing = new AudioLifecycle({
    create: () => {
      attempts++;
      return null;
    },
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
  });
  missing.start();
  ok(missing.state === 'failed' && !missing.ready && !missing.needsGesture, 'audio missing context fails cleanly');
  missing.start();
  ok(attempts === 2 && missing.state === 'failed', 'audio failed create retries on next gesture');

  // Statechange sync to interrupted.
  const syncLc = new AudioLifecycle({
    create: () => {
      const c = new FakeCtx();
      c.state = 'running';
      ctx = c;
      return c;
    },
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
  });
  syncLc.start();
  if (ctx) (ctx as unknown as FakeCtx).state = 'interrupted';
  syncLc.sync();
  ok(syncLc.state === 'interrupted' && syncLc.needsGesture, 'audio statechange sync detects interrupted');

  // Stale in-flight resume must not override a later suspend/hidden.
  let staleResolve: (() => void) | null = null;
  let staleCtx: FakeCtx | null = null;
  const stale = new AudioLifecycle({
    create: () => {
      const c = new FakeCtx();
      c.resumeImpl = () => new Promise<void>((res) => { staleResolve = res; });
      staleCtx = c;
      return c;
    },
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    resumeTimeoutMs: 500,
  });
  stale.start();
  const sc = staleCtx as unknown as FakeCtx | null;
  ok(stale.pendingResume && stale.state === 'suspended', 'audio stale test starts pending resume');
  stale.setHidden(true);
  ok(stale.state === 'suspended' && !stale.pendingResume && sc !== null && sc.suspendCalls === 1, 'audio hidden suspends pending resume');
  if (sc) sc.state = 'running';
  const resolveStale = staleResolve as unknown as (() => void) | null;
  if (resolveStale) resolveStale();
  await Promise.resolve();
  await Promise.resolve();
  ok(stale.state === 'suspended' && !stale.running, 'audio late resume resolution ignored while hidden');
  stale.sync();
  ok(
    stale.state === 'suspended' && !stale.running && sc !== null && sc.suspendCalls === 2 && sc.state === 'suspended',
    'audio hidden sync requests real suspend and clamps state',
  );
  if (sc) sc.state = 'suspended';
  stale.setHidden(false);
  stale.suspend();
  ok(sc !== null && sc.suspendCalls === 2 && stale.state === 'suspended', 'audio suspend is idempotent when already suspended');

  // Visible return must not promote a context that stayed running while hidden.
  let hiddenSafeCtx: FakeCtx | null = null;
  const hiddenSafe = new AudioLifecycle({
    create: () => {
      const c = new FakeCtx();
      c.state = 'running';
      hiddenSafeCtx = c;
      return c;
    },
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    resumeTimeoutMs: 500,
  });
  hiddenSafe.start();
  hiddenSafe.setHidden(true);
  const hsc = hiddenSafeCtx as unknown as FakeCtx | null;
  ok(hiddenSafe.state === 'suspended' && hsc !== null && hsc.suspendCalls === 1, 'audio hidden suspend starts');
  if (hsc) hsc.state = 'running';
  hiddenSafe.setHidden(false);
  await Promise.resolve();
  await Promise.resolve();
  ok(
    hiddenSafe.state === 'suspended' &&
      !hiddenSafe.running &&
      hsc !== null &&
      hsc.suspendCalls === 2 &&
      hsc.state === 'suspended',
    'audio visible re-suspends a context left running while hidden',
  );
  hiddenSafe.start();
  await Promise.resolve();
  await Promise.resolve();
  ok(hiddenSafe.state === 'running' && hsc !== null && hsc.resumeCalls === 1, 'audio gesture recovers after hidden-cycle suspension');

  // Gesture arriving while a hidden re-suspend is still pending must win and force a resume.
  let raceCtx: FakeCtx | null = null;
  const suspendResolvers: Array<() => void> = [];
  const resumeResolvers: Array<() => void> = [];
  const race = new AudioLifecycle({
    create: () => {
      const c = new FakeCtx();
      c.state = 'running';
      c.suspendImpl = () =>
        new Promise<void>((res) => {
          suspendResolvers.push(() => {
            c.state = 'suspended';
            res();
          });
        });
      c.resumeImpl = () =>
        new Promise<void>((res) => {
          resumeResolvers.push(() => {
            c.state = 'running';
            res();
          });
        });
      raceCtx = c;
      return c;
    },
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    resumeTimeoutMs: 500,
  });
  race.start();
  race.setHidden(true);
  race.setHidden(false);
  race.start();
  const rc = raceCtx as unknown as FakeCtx | null;
  ok(rc !== null && rc.resumeCalls === 1 && resumeResolvers.length === 1, 'audio gesture during pending hidden re-suspend forces resume');
  for (const resolve of suspendResolvers.splice(0)) resolve();
  await Promise.resolve();
  await Promise.resolve();
  for (const resolve of resumeResolvers.splice(0)) resolve();
  await Promise.resolve();
  await Promise.resolve();
  ok(
    race.state === 'running' && race.running && rc !== null && rc.state === 'running' && !race.hidden,
    'audio late hidden suspend resolution cannot silence explicit gesture resume',
  );

  // Closed context during a pending hidden suspend must stay failed after late resolution.
  let closedCtx: FakeCtx | null = null;
  const closedSuspends: Array<() => void> = [];
  const closed = new AudioLifecycle({
    create: () => {
      const c = new FakeCtx();
      c.state = 'running';
      c.suspendImpl = () =>
        new Promise<void>((res) => {
          closedSuspends.push(() => {
            c.state = 'suspended';
            res();
          });
        });
      closedCtx = c;
      return c;
    },
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    resumeTimeoutMs: 500,
  });
  closed.start();
  closed.setHidden(true);
  closed.setHidden(false);
  const clc = closedCtx as unknown as FakeCtx | null;
  if (clc) clc.state = 'closed';
  closed.start();
  for (const resolve of closedSuspends.splice(0)) resolve();
  await Promise.resolve();
  await Promise.resolve();
  ok(
    closed.state === 'failed' && !closed.running && !closed.needsGesture && clc !== null && clc.resumeCalls === 0,
    'audio closed-context start invalidates late hidden suspend',
  );

  // Interrupted statechange during a pending resume clears pending so next gesture retries.
  let interCtx: FakeCtx | null = null;
  const inter = new AudioLifecycle({
    create: () => {
      const c = new FakeCtx();
      c.resumeImpl = () => new Promise<void>(() => {});
      interCtx = c;
      return c;
    },
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    resumeTimeoutMs: 500,
  });
  inter.start();
  const ic = interCtx as unknown as FakeCtx | null;
  ok(inter.pendingResume && ic !== null && ic.resumeCalls === 1, 'audio interrupted test starts pending resume');
  if (ic) ic.state = 'interrupted';
  inter.sync();
  ok(!inter.pendingResume && inter.state === 'interrupted' && inter.needsGesture, 'audio interrupted statechange clears pending resume');
  inter.start();
  ok(ic !== null && ic.resumeCalls === 2 && inter.pendingResume, 'audio next gesture retries after interrupted pending');

  // Creation exception is caught and becomes failed; next gesture can retry.
  let throwOnce = true;
  let throwCreated = 0;
  const throwing = new AudioLifecycle({
    create: () => {
      if (throwOnce) {
        throwOnce = false;
        throw new Error('AudioContext exploded');
      }
      throwCreated++;
      const c = new FakeCtx();
      c.state = 'running';
      interCtx = c;
      return c;
    },
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
  });
  throwing.start();
  ok(throwing.state === 'failed' && !throwing.ready, 'audio create throw becomes failed without escaping');
  throwing.start();
  ok(throwCreated === 1 && throwing.state === 'running' && throwing.ready, 'audio gesture retries create after failure');

  // Dispose closes the context and clears ready/state.
  let dispCtx: FakeCtx | null = null;
  const disp = new AudioLifecycle({
    create: () => {
      const c = new FakeCtx();
      c.state = 'running';
      dispCtx = c;
      return c;
    },
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
  });
  disp.start();
  disp.dispose();
  const dc = dispCtx as unknown as FakeCtx | null;
  ok(!disp.ready && disp.state === 'failed' && dc !== null && dc.closeCalls === 1, 'audio dispose closes context and clears state');

  ok(DUEL_MUTE_KEY === 'galetide.duel.mute.v1', 'mute storage key');
  ok(parseMuted(null) === false && parseMuted('0') === false && parseMuted('1') === true, 'parseMuted');
  ok(encodeMuted(true) === '1' && encodeMuted(false) === '0', 'encodeMuted');
}

// --- M3 ghost caps / hash shape / preferred URL ---
{
  ok(GHOST_MAX_SAMPLES === 1500 && GHOST_MAX_DECODED_BYTES === 13500, 'ghost decoded caps exported');
  ok(DUEL_CHALLENGE_PREFERRED_URL === 2000, 'challenge preferred URL constant');

  const many: GhostSample[] = [];
  for (let i = 0; i < GHOST_MAX_SAMPLES + 1; i++) {
    many.push({ x: i * 0.1, y: 1, z: 0, yaw: 0, pitch: 0, roll: 0 });
  }
  const rawOver = packGhost(many);
  let overBin = '';
  for (let i = 0; i < rawOver.length; i++) overBin += String.fromCharCode(rawOver[i]);
  const overBody = btoa(overBin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const overCode = `v2r.${(30000).toString(36)}.${overBody}`;
  ok((await decodeGhost(overCode)) === null, 'decodeGhost rejects over max samples');
  const truncatedCode = await encodeGhost(many, 300);
  const truncatedDec = await decodeGhost(truncatedCode);
  ok(truncatedDec !== null && truncatedDec.samples.length === GHOST_MAX_SAMPLES, 'encodeGhost truncates samples to max cap');
  ok((await decodeGhost('v2r.10!.AAAAAAAAAAAA')) === null, 'decodeGhost rejects non-base36 duration character');
  ok((await decodeGhost('v2r.zzzz.AAAAAAAAAAAA')) === null, 'decodeGhost rejects duration over 600s cap');
  ok((await decodeGhost('v2r.10.AAAA')) === null, 'decodeGhost rejects wrong sample byte length');
  ok((await decodeGhost('v2r.0.')) === null, 'decodeGhost rejects empty body');
  ok((await decodeGhost(`v2r.0.${'A'.repeat(200001)}`)) === null, 'decodeGhost rejects over code length');

  const one: GhostSample[] = [{ x: 1, y: 2, z: 3, yaw: 0.1, pitch: 0.2, roll: 0.3 }];
  const oneCode = await encodeGhost(one, 0);
  const oneDec = await decodeGhost(oneCode);
  ok(oneDec !== null && oneDec.samples.length === 1, 'decodeGhost accepts single-sample ghost');

  const bombRaw = new Uint8Array((GHOST_MAX_SAMPLES + 1) * 9);
  const bombStream = new CompressionStream('deflate-raw');
  const bombWriter = bombStream.writable.getWriter();
  void bombWriter.write(bombRaw);
  void bombWriter.close();
  const bombReader = bombStream.readable.getReader();
  const bombParts: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await bombReader.read();
    if (done) break;
    bombParts.push(value);
  }
  const bombBytes = new Uint8Array(bombParts.reduce((sum, part) => sum + part.length, 0));
  let bombOffset = 0;
  for (const part of bombParts) {
    bombBytes.set(part, bombOffset);
    bombOffset += part.length;
  }
  let bombBin = '';
  for (let i = 0; i < bombBytes.length; i++) bombBin += String.fromCharCode(bombBytes[i]);
  const bombBody = btoa(bombBin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const bomb = `v2z.${(1000).toString(36)}.${bombBody}`;
  ok(bomb.startsWith('v2z.') && (await decodeGhost(bomb)) === null, 'decodeGhost rejects compressed bomb over decoded byte cap');
  const overChallenge = await decodeDuelChallenge(`#v=2&r=w72.3-100-5-3&g=${bomb}`);
  ok(
    overChallenge.ghost === null &&
      overChallenge.ghostDropped === 'invalid' &&
      overChallenge.result?.outcome === 'win',
    'decodeDuelChallenge rejects over max samples and keeps result',
  );
  let fakeCancelled = false;
  const realDecompression = globalThis.DecompressionStream;
  class FakeDecompressionStream {
    writable = {
      getWriter: () => ({
        write: () => Promise.resolve(),
        close: () => Promise.resolve(),
      }),
    };
    readable = {
      getReader: () => ({
        read: () => Promise.resolve({ done: false, value: new Uint8Array(9000) }),
        cancel: () => {
          fakeCancelled = true;
          return Promise.resolve();
        },
      }),
    };
  }
  try {
    (globalThis as unknown as { DecompressionStream: unknown }).DecompressionStream = FakeDecompressionStream;
    const capped = await decodeGhost('v2z.0.AAAA');
    ok(capped === null && fakeCancelled, 'decodeGhost cancels streaming once decoded byte cap is exceeded');
  } finally {
    (globalThis as unknown as { DecompressionStream: unknown }).DecompressionStream = realDecompression;
  }
  const clampedDur = await encodeGhost(one, 999);
  const clampedDurDec = await decodeGhost(clampedDur);
  ok(clampedDurDec !== null && clampedDurDec.duration === 600, 'encodeGhost clamps duration to decode cap');

  const clamped = parseResultParam('w9999.9-999-99999-99999');
  ok(
    clamped !== null && clamped.time <= 3600 && clamped.hull <= 100 && clamped.salvos <= 10000 && clamped.hits <= 10000,
    'parseResultParam bounds absurd metadata',
  );
  ok(
    parseResultParam(null) === null &&
      parseResultParam('') === null &&
      parseResultParam('w1.0-100-0-0-extra') === null &&
      parseResultParam('w-1.0-100-0-0') === null &&
      parseResultParam('x1.0-100-0-0') === null &&
      parseResultParam('wNaN-1-1-1') === null,
    'parseResultParam rejects malformed or out-of-grammar inputs',
  );
  const fracMeta = parseResultParam('l12.34-50-3-2');
  ok(
    fracMeta !== null &&
      fracMeta.outcome === 'lose' &&
      fracMeta.time === 12.34 &&
      fracMeta.hull === 50 &&
      fracMeta.salvos === 3 &&
      fracMeta.hits === 2,
    'parseResultParam accepts fractional time and exact fields',
  );

  ok(isChallengeHashShape('#v=2&r=w72.3-100-5-3'), 'challenge hash shape valid v2');
  ok(isChallengeHashShape('#v=1&r=l30.0-40-2-1&g=abc'), 'challenge hash shape valid v1 with ghost');
  ok(!isChallengeHashShape(''), 'challenge hash shape empty false');
  ok(!isChallengeHashShape('#garbage'), 'challenge hash shape garbage false');
  ok(!isChallengeHashShape('#v=2'), 'challenge hash shape missing result false');
  ok(!isChallengeHashShape('#v=x&r=w72.3-100-5-3'), 'challenge hash shape non-numeric version false');
  ok(!isChallengeHashShape('#v=2&r=bad'), 'challenge hash shape bad result false');

  const meta: DuelOutcomeMeta = { outcome: 'win', time: 72.3, hull: 100, salvos: 5, hits: 3 };
  const preferred = buildChallengeUrl('https://galetide.example/duel', 20261215, meta, 'x'.repeat(2500));
  ok(!preferred.ghostIncluded && preferred.length <= DUEL_CHALLENGE_PREFERRED_URL, 'buildChallengeUrl drops ghost over preferred 2000');
  ok(preferred.url.includes('seed=20261215') && new URL(preferred.url).hash.includes('r=w72.3-100-5-3'), 'preferred fallback keeps seed and result');
  const oldInvalidHash = `#v=1&r=w72.3-100-5-3&g=${'A'.repeat(2500)}`;
  const oldLink = await decodeDuelChallenge(oldInvalidHash);
  ok(
    oldInvalidHash.length <= 4000 &&
      oldLink.version === 1 &&
      oldLink.versionOk &&
      oldLink.result?.outcome === 'win' &&
      oldLink.result.time === 72.3 &&
      oldLink.result.hull === 100 &&
      oldLink.result.salvos === 5 &&
      oldLink.result.hits === 3 &&
      oldLink.ghost === null &&
      oldLink.ghostDropped === 'invalid',
    'decode keeps exact result and rejects invalid ghost inside old 4000-window hash',
  );
  const v1Link = await decodeDuelChallenge('#v=1&r=l30.0-40-2-1');
  ok(
    v1Link.version === 1 &&
      v1Link.versionOk &&
      !v1Link.assisted &&
      v1Link.result?.outcome === 'lose' &&
      v1Link.result.time === 30 &&
      v1Link.result.hull === 40 &&
      v1Link.result.salvos === 2 &&
      v1Link.result.hits === 1 &&
      v1Link.ghost === null &&
      v1Link.ghostDropped === null,
    'decodeDuelChallenge accepts legacy v1 result-only link',
  );

  const oldSamples: GhostSample[] = [];
  for (let i = 0; i < 200; i++) {
    oldSamples.push({
      x: 10 * Math.sin(i * 0.37) + i * 0.13,
      y: 1 + 2 * Math.sin(i * 0.11),
      z: -i * 0.45 + Math.cos(i * 1.7),
      yaw: Math.sin(i * 0.23) * 1.3,
      pitch: Math.cos(i * 0.31) * 0.12,
      roll: Math.sin(i * 0.43) * 0.2,
    });
  }
  const oldCode = await encodeGhost(oldSamples, 40);
  const oldHash = `#v=2&r=w72.3-100-5-3&g=${oldCode}`;
  const oldDecoded = await decodeDuelChallenge(oldHash);
  ok(
    oldHash.length > 2000 &&
      oldHash.length <= 4000 &&
      oldDecoded.version === 2 &&
      oldDecoded.versionOk &&
      oldDecoded.ghostDropped === null &&
      oldDecoded.result?.outcome === 'win' &&
      oldDecoded.result.time === 72.3 &&
      oldDecoded.ghost !== null &&
      oldDecoded.ghost.samples.length === 200,
    'decodeDuelChallenge accepts valid 2001-4000 char ghost link while preferred cap drops it',
  );
  const oldBuilt = buildChallengeUrl('https://galetide.example/duel', 20261215, meta, oldCode);
  ok(!oldBuilt.ghostIncluded && oldBuilt.length <= DUEL_CHALLENGE_PREFERRED_URL, 'buildChallengeUrl drops valid old-window ghost over 2000');
}

// --- mobile HTML parity (duel/run) ---
{
  const duelHtml = readFileSync(new URL('../duel.html', import.meta.url), 'utf8');
  const runHtml = readFileSync(new URL('../run.html', import.meta.url), 'utf8');
  const hooks = [
    'id="sr-status"',
    'id="rotate-overlay"',
    'id="rotate-pause-btn"',
    'class="help-keyboard"',
    'class="help-touch"',
    'id="run-refit"',
    'class="panel refit-panel" tabindex="-1"',
    'class="status help-touch"',
    'id="share-url"',
    'id="poster-modal"',
    'id="poster-close"',
    'id="poster-download"',
    'id="sound-mute-btn"',
    'id="audio-resume-btn"',
  ];
  ok(hooks.every((hook) => duelHtml.includes(hook)), 'duel.html contains M2 hooks');
  ok(hooks.every((hook) => runHtml.includes(hook)), 'run.html contains M2 hooks');
  ok(
    ['role="dialog"', 'aria-modal="true"', 'aria-labelledby="rotate-title"', 'aria-describedby="rotate-desc"'].every(
      (attr) => duelHtml.includes(attr) && runHtml.includes(attr),
    ),
    'duel.html and run.html rotate overlay has dialog aria attributes',
  );
  const m3Hooks = [
    'id="poster-modal" class="overlay" hidden role="dialog" aria-modal="true" aria-labelledby="poster-title" aria-describedby="poster-desc"',
    'class="panel poster-panel" tabindex="-1"',
    '<img id="poster-img" class="poster-img" alt="GALETIDE match poster" />',
    'id="poster-close"',
    'id="poster-download"',
    'id="poster-status" class="status" role="status"',
    'id="share-url" class="share-url" type="text" readonly hidden aria-label="Challenge link" autocomplete="off" spellcheck="false"',
    'id="sound-mute-btn" class="toggle-btn" type="button" aria-pressed="false" aria-label="Mute sound"',
    'id="audio-resume-btn" class="secondary audio-resume" type="button" hidden',
    'id="duel-result" class="overlay" hidden role="dialog" aria-modal="true"',
  ];
  ok(m3Hooks.every((hook) => duelHtml.includes(hook)), 'duel.html contains M3 dialog/share/mute a11y hooks');
  ok(m3Hooks.every((hook) => runHtml.includes(hook)), 'run.html contains M3 dialog/share/mute a11y hooks');
  const m4Hooks = [
    'id="context-overlay" class="overlay context-overlay" hidden role="dialog" aria-modal="true" aria-labelledby="context-title" aria-describedby="context-desc"',
    'class="panel context-panel" tabindex="-1"',
    'id="context-resume-btn" class="primary" type="button" disabled',
  ];
  ok(m4Hooks.every((hook) => duelHtml.includes(hook)), 'duel.html contains M4 context-loss overlay hooks');
  ok(m4Hooks.every((hook) => runHtml.includes(hook)), 'run.html contains M4 context-loss overlay hooks');
  ok(
    duelHtml.indexOf('id="context-overlay"') > duelHtml.indexOf('id="poster-modal"') &&
      runHtml.indexOf('id="context-overlay"') > runHtml.indexOf('id="poster-modal"'),
    'context overlay follows poster modal so it stacks on top',
  );
}

// --- M5 mobile entry/fallback, PWA-lite and onboarding/help ---
{
  const readText = (rel: string): string => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
  const readBytes = (rel: string): Buffer => readFileSync(new URL(`../${rel}`, import.meta.url));
  const duelHtml = readText('duel.html');
  const runHtml = readText('run.html');
  const mobileHtml = readText('mobile.html');
  const indexHtml = readText('index.html');
  const notFoundHtml = readText('public/404.html');
  const headers = readText('public/_headers');
  const duelMainSrc = readText('src/duelMain.ts');
  const bootSrc = readText('src/duelBoot.ts');
  const pages = [
    ['duel.html', duelHtml],
    ['run.html', runHtml],
    ['mobile.html', mobileHtml],
    ['index.html', indexHtml],
    ['public/404.html', notFoundHtml],
  ] as const;

  type ManifestShape = {
    name?: unknown;
    short_name?: unknown;
    start_url?: unknown;
    scope?: unknown;
    display?: unknown;
    background_color?: unknown;
    theme_color?: unknown;
    icons?: { src?: unknown; sizes?: unknown; type?: unknown; purpose?: unknown }[];
  };
  let manifest: ManifestShape | null = null;
  try {
    manifest = JSON.parse(readText('public/manifest.webmanifest')) as ManifestShape;
  } catch {
    manifest = null;
  }
  ok(
    !!manifest &&
      manifest.name === 'GALETIDE' &&
      manifest.short_name === 'GALETIDE' &&
      manifest.start_url === '/' &&
      manifest.scope === '/' &&
      manifest.display === 'standalone' &&
      manifest.background_color === '#0a1219' &&
      manifest.theme_color === '#0a1219',
    'M5 manifest is valid JSON with required PWA-lite fields',
  );
  const icons = manifest?.icons ?? [];
  ok(
    icons.length === 3 &&
      JSON.stringify(icons[0]) === JSON.stringify({ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' }) &&
      JSON.stringify(icons[1]) === JSON.stringify({ src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' }) &&
      JSON.stringify(icons[2]) === JSON.stringify({ src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }),
    'M5 manifest declares any 192/512 and dedicated maskable 512 icons',
  );

  const pngDims = (rel: string): [number, number] | null => {
    try {
      const b = readBytes(rel);
      if (b.length < 24 || b.readUInt32BE(0) !== 0x89504e47 || b.readUInt32BE(4) !== 0x0d0a1a0a) return null;
      if (b.toString('ascii', 12, 16) !== 'IHDR') return null;
      return [b.readUInt32BE(16), b.readUInt32BE(20)];
    } catch {
      return null;
    }
  };
  const iconFiles: [string, [number, number]][] = [
    ['public/icons/icon-192.png', [192, 192]],
    ['public/icons/icon-512.png', [512, 512]],
    ['public/icons/icon-maskable-512.png', [512, 512]],
    ['public/icons/apple-touch-icon-180.png', [180, 180]],
  ];
  for (const [file, dims] of iconFiles) {
    const got = pngDims(file);
    ok(!!got && got[0] === dims[0] && got[1] === dims[1], `M5 icon ${file} is a valid ${dims[0]}x${dims[1]} PNG`);
  }

  for (const [name, html] of pages) {
    ok(
      html.includes('<link rel="manifest" href="/manifest.webmanifest"') &&
        html.includes('<link rel="apple-touch-icon" sizes="180x180" href="/icons/apple-touch-icon-180.png"') &&
        html.includes('<meta name="apple-mobile-web-app-capable" content="yes"') &&
        html.includes('<meta name="mobile-web-app-capable" content="yes"') &&
        html.includes('<meta name="apple-mobile-web-app-title" content="GALETIDE"') &&
        html.includes('<meta name="apple-mobile-web-app-status-bar-style" content="black"'),
      `M5 ${name} links manifest, apple-touch-icon and iOS/Android standalone meta`,
    );
    ok(
      html.includes('name="theme-color" content="#0a1219"') && html.includes('viewport-fit=cover'),
      `M5 ${name} has theme-color and viewport-fit=cover`,
    );
  }
  ok(headers.includes('/manifest.webmanifest') && headers.includes('Content-Type: application/manifest+json; charset=utf-8'), 'M5 _headers serves manifest as application/manifest+json');
  ok(headers.includes('! Content-Type'), 'M5 _headers removes upstream Content-Type for manifest');
  ok(!readdirSync(new URL('../public', import.meta.url)).some((f) => /service.?worker|sw\.js/i.test(f)), 'M5 public/ has no service worker file');
  ok(
    !pages.some(([, html]) => /serviceWorker|service-worker\.js|sw\.js/i.test(html)) &&
      !/serviceWorker/.test(duelMainSrc) &&
      !/serviceWorker/.test(bootSrc),
    'M5 no service worker registration in pages or boot/duel code',
  );
  ok(
    bootSrc.includes('webgl2Available()') &&
      bootSrc.includes("redirectToFallback('webgl2')") &&
      bootSrc.includes("import('./duelMain.ts').catch") &&
      bootSrc.includes('galetideFallback === true') &&
      bootSrc.includes("redirectToFallback('load')") &&
      duelMainSrc.includes('fallbackError.galetideFallback = true') &&
      duelMainSrc.includes("redirectToFallback('init')"),
    'M5 boot/init failure wiring maps webgl2/load/init and suppresses double redirect',
  );
  ok(
    !indexHtml.includes('http-equiv="refresh"') &&
      !/location\.replace\(/.test(indexHtml) &&
      /<link\b(?=[^>]*\brel=["']canonical["'])(?=[^>]*\bhref=["']\/["'])[^>]*>/i.test(indexHtml) &&
      indexHtml.includes('id="menu-duel-link"') &&
      indexHtml.includes('href="/duel"') &&
      indexHtml.includes('href="/run"'),
    'M5 index is the landing menu (no redirect; /duel and /run links)',
  );
  ok(
    pages.every(
      ([, html]) =>
        !/(?:src|href)\s*=\s*["']https?:\/\//i.test(html) && !/url\(\s*["']?https?:\/\//i.test(html),
    ),
    'M5 pages reference no external http(s) script/link/image/url assets',
  );

  ok(
    mobileHtml.includes('<title>GALETIDE — Can\'t Start</title>') &&
      mobileHtml.includes('GALETIDE couldn\'t start') &&
      mobileHtml.includes('id="retry-link"') &&
      mobileHtml.includes('href="/duel"') &&
      mobileHtml.includes('href="/run"') &&
      mobileHtml.includes('id="fallback-reason"'),
    'M5 /mobile fallback copy, reason slot, retry and /duel /run links present',
  );
  const externalScripts = [...mobileHtml.matchAll(/<script\b([^>]*)>/gi)].filter((m) => /\bsrc\s*=/.test(m[1] ?? ''));
  const inlineScripts = [...mobileHtml.matchAll(/<script\b([^>]*)>/gi)].filter((m) => !/\bsrc\s*=/.test(m[1] ?? ''));
  ok(externalScripts.length === 0 && inlineScripts.length === 1, 'M5 /mobile has zero external scripts and one inline retry script');
  ok(!/<canvas/i.test(mobileHtml) && !mobileHtml.includes('/assets/'), 'M5 /mobile fallback has no canvas or game asset reference');
  ok(
    /location\.origin/.test(mobileHtml) &&
      mobileHtml.includes("'/duel'") &&
      mobileHtml.includes("'/run'") &&
      mobileHtml.includes("u.protocol === 'http:'") &&
      mobileHtml.includes("'https:'") &&
      mobileHtml.includes('!u.username') &&
      mobileHtml.includes('!u.password') &&
      mobileHtml.includes('decodeURIComponent(rawPath)') &&
      mobileHtml.includes('target.length <= 4500') &&
      mobileHtml.includes(".length <= 4000") &&
      /textContent/.test(mobileHtml) &&
      !/innerHTML/.test(mobileHtml),
    'M5 /mobile inline script sanitizes retry to same-origin /duel or /run and uses textContent only',
  );

  const helpTouchHooks = [
    '<strong>PAUSE</strong> — top-right button · <strong>CAM</strong> cycle · <strong>⟲</strong> chase · <strong>RESTART</strong> twice to confirm',
    'Tap SAIL AGAIN above to sail again.',
  ];
  ok(helpTouchHooks.every((hook) => duelHtml.includes(hook)), 'M5 duel.html touch help copy updated');
  ok(helpTouchHooks.every((hook) => runHtml.includes(hook)), 'M5 run.html touch help copy updated');
  ok(
    duelHtml.includes('W/S or ↑/↓ throttle · A/D or ←/→ steer') && runHtml.includes('W/S or ↑/↓ throttle · A/D or ←/→ steer'),
    'M5 keyboard/mouse pause help preserved',
  );
  ok(
    duelMainSrc.includes('Hold ◀ / ▶ to steer; drag THROTTLE to set speed.') &&
      duelMainSrc.includes('Hold ◀ / ▶ to steer; hold BOOST / BRAKE on the right.') &&
      duelMainSrc.includes('When a gun panel says FIRE, tap FIRE.') &&
      duelMainSrc.includes('Hold FIRE 0.45s, then release, to fire a double-shot.'),
    'M5 coach has touch copy for standard/casual stages',
  );
  ok(
    duelMainSrc.includes('W/S sets speed, A/D steers. Keep a broadside toward the enemy.') &&
      duelMainSrc.includes('When a gun panel says FIRE, press SPACE or click.') &&
      duelMainSrc.includes('Hold SPACE or click, then release, to fire a double-shot.'),
    'M5 keyboard coach lines preserved verbatim',
  );
  ok(
    duelMainSrc.includes("if (isRun) return touchCapable && !onboarded && params.get('tips') !== '1';") &&
      duelMainSrc.includes("if (params.get('tips') === '1') return true;"),
    'M5 run coach is touch first-run only and tips cannot enable desktop /run coach',
  );
  ok(
    !duelMainSrc.includes('if (!isRun) hideCoachLine();') &&
      /pauseGame[\s\S]{0,1200}hideCoachLine\(\);/.test(duelMainSrc),
    'M5 pause hides coach line on both duel and run',
  );
}

// --- M6 audit hardening, accessibility and copy ---
{
  const readText = (rel: string): string => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
  const duelHtml = readText('duel.html');
  const runHtml = readText('run.html');
  const mobileHtml = readText('mobile.html');
  const indexHtml = readText('index.html');
  const notFoundHtml = readText('public/404.html');
  const headers = readText('public/_headers');
  const css = readText('src/styles.css');
  const duelMainSrc = readText('src/duelMain.ts');
  const mobileSrc = readText('src/deviceGate.ts');
  const readme = readText('README.md');
  const pkg = JSON.parse(readText('package.json')) as { description?: string };
  const pages = [
    ['duel.html', duelHtml],
    ['run.html', runHtml],
    ['mobile.html', mobileHtml],
    ['index.html', indexHtml],
    ['public/404.html', notFoundHtml],
  ] as const;
  for (const [name, html] of pages) {
    ok(/<link[^>]+rel="icon"/.test(html), `M6 ${name} declares a favicon link`);
  }
  ok(headers.includes('X-Frame-Options: DENY'), 'M6 _headers denies framing');
  ok(
    !/@import\s+(?:url\()?['"]?https?:/i.test(css) && !/url\(\s*['"]?https?:/i.test(css),
    'M6 stylesheet has no external @import or remote url()',
  );
  const mobileInline = (mobileHtml.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? '');
  ok(mobileInline.length > 100, 'M6 /mobile inline script extracted');
  ok(
    !/(?:innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\s*\(|new Function|setTimeout\s*\(\s*['"]|javascript:)/.test(mobileInline),
    'M6 /mobile inline script avoids DOM/JS sinks and javascript: URLs',
  );
  for (const [name, html, mode] of [
    ['duel.html', duelHtml, 'duel'],
    ['run.html', runHtml, 'run'],
  ] as const) {
    ok(
      new RegExp(`<canvas[^>]*id="scene"[^>]*role="img"[^>]*aria-label="[^"]+"[^>]*aria-describedby="scene-desc"[^>]*tabindex="-1"`).test(html) ||
        (/<canvas[^>]*id="scene"/.test(html) &&
          /role="img"/.test(html) &&
          /aria-label="[^"]+"/.test(html) &&
          /aria-describedby="scene-desc"/.test(html) &&
          /tabindex="-1"/.test(html)),
      `M6 ${name} canvas exposes role, label, description and programmatic focus`,
    );
    ok(
      html.includes('id="scene-desc"') &&
        html.includes('class="sr-only"') &&
        html.includes(mode === 'duel' ? '<h1 class="sr-only">GALETIDE — Broadside Duel</h1>' : '<h1 class="sr-only">GALETIDE — Storm Run</h1>'),
      `M6 ${name} adds hidden h1 and scene description`,
    );
  }
  ok(
    duelHtml.includes('THROTTLE</strong> — drag slider (Standard) or hold BOOST / BRAKE on the right (Casual)') &&
      runHtml.includes('THROTTLE</strong> — drag slider (Standard) or hold BOOST / BRAKE on the right (Casual)'),
    'M6 touch help places BOOST/BRAKE on the right',
  );
  ok(
    [duelHtml, runHtml].every(
      (html) =>
        html.includes('<div class="touch-right">') &&
        html.indexOf('class="touch-left"') < html.indexOf('class="touch-right"') &&
        html.indexOf('class="touch-right"') < html.indexOf('id="touch-casual-controls"') &&
        html.indexOf('id="touch-casual-controls"') < html.indexOf('id="touch-fire"'),
    ),
    'M6 duel/run parity keeps casual controls in the right cluster before FIRE',
  );
  ok(
    duelMainSrc.includes('Hold ◀ / ▶ to steer; hold BOOST / BRAKE on the right.'),
    'M6 casual touch coach places BOOST/BRAKE on the right',
  );
  ok(
    duelHtml.includes('R — instant rematch') && runHtml.includes('R — new run'),
    'M6 result keyboard line matches duel rematch vs run new run',
  );
  ok(
    duelMainSrc.includes("window.addEventListener('pagehide'") &&
      duelMainSrc.includes("window.addEventListener('pageshow'") &&
      duelMainSrc.includes("document.addEventListener('freeze'") &&
      duelMainSrc.includes("document.addEventListener('resume'") &&
      /const onAppHidden[\s\S]{0,600}pauseGame\('hidden'\)/.test(duelMainSrc) &&
      /const onAppVisible[\s\S]{0,120}if \(document\.hidden\) return;/.test(duelMainSrc) &&
      /const onAppVisible[\s\S]{0,600}resetFrameClock\(\)/.test(duelMainSrc),
    'M6 hidden/visible lifecycle is shared across visibility, pagehide/pageshow and freeze/resume',
  );
  ok(
    /syncModalState[\s\S]{0,1600}el\('canvas'\)\.focus/.test(duelMainSrc) ||
      /else \{[\s\S]{0,400}el\('canvas'\)\?\.focus/.test(duelMainSrc) ||
      /previousFocus = null;[\s\S]{0,500}canvas[\s\S]{0,200}focus/.test(duelMainSrc),
    'M6 modal close falls back to focusing the scene canvas',
  );
  ok(
    typeof pkg.description === 'string' &&
      /tall-ship/i.test(pkg.description) &&
      /Broadside Duel/i.test(pkg.description) &&
      !/boat racing/i.test(pkg.description),
    'M6 package description matches tall-ship duel game',
  );
  ok(
    /BOOST \/ BRAKE on the right/i.test(readme) || /on the right near FIRE/i.test(readme),
    'M6 README places BOOST/BRAKE on the right',
  );
  ok(
    /404\.html/.test(readme),
    'M6 README dist notes 404.html',
  );
  ok(
    mobileSrc.includes("target.pathname === '/mobile'") &&
      mobileSrc.includes('target.replace(url)'),
    'M6 deviceGate redirect guard and replace stay wired',
  );
}

// --- O3 PvP sim, solo trace hash, perspective, purity ---
{
  const dt = DUEL_FIXED_DT;
  const neutral: PvpInput = { throttle: 0, rudder: 0, fire: null };
  const finiteTree = (v: unknown): boolean => {
    if (typeof v === 'number') return Number.isFinite(v);
    if (typeof v === 'string' || typeof v === 'boolean' || v === null) return true;
    if (Array.isArray(v)) return v.every(finiteTree);
    if (typeof v === 'object') return Object.values(v as Record<string, unknown>).every(finiteTree);
    return false;
  };
  const toLive = (seed: number, opts: Parameters<typeof makePvp>[1] = {}): PvpState => {
    const s = makePvp(seed, opts);
    for (let i = 0; i < PVP_COUNTDOWN_TICKS; i++) {
      const ev = stepPvp(s, [neutral, neutral], dt);
      ok(ev.length === 0, 'PvP countdown emits no events');
    }
    return s;
  };
  const broadside = (s: PvpState, dist: number, forStarboard = false): void => {
    const a = s.ships[0];
    const b = s.ships[1];
    const sign = forStarboard ? -1 : 1;
    a.x = (-dist / 2) * sign;
    a.z = 0;
    a.yaw = 0;
    a.speed = 0;
    a.reloadPort = 0;
    a.reloadStar = 0;
    b.x = (dist / 2) * sign;
    b.z = 0;
    b.yaw = Math.PI;
    b.speed = 0;
    b.reloadPort = 0;
    b.reloadStar = 0;
  };

  // Pinned solo trace hash from main d25f8b7 (must stay byte-identical after helper extraction).
  {
    const seeds = [1, 7, 424242, 2147483646];
    const TICKS = 900;
    const scenarios: { seed: number; hazards: boolean; casual: boolean; lowHull: boolean }[] = [];
    for (const seed of seeds) {
      for (const hazards of [false, true]) {
        for (const casual of [false, true]) scenarios.push({ seed, hazards, casual, lowHull: false });
      }
    }
    for (const seed of seeds) {
      for (const hazards of [false, true]) scenarios.push({ seed, hazards, casual: false, lowHull: true });
    }
    const combined = createHash('sha256');
    const lines: string[] = [];
    let lowHullLose = 0;
    for (const sc of scenarios) {
      const waves = makeDuelWaveSet(sc.seed);
      const duel = makeDuel(waves, sc.seed, {
        hazards: sc.hazards,
        casual: sc.casual,
        enemyKind: 'duel',
        ...(sc.lowHull ? { playerHull: 12, enemyHull: 12 } : {}),
      });
      const h = createHash('sha256');
      for (let tick = 0; tick < TICKS; tick++) {
        const phase = Math.floor(tick / 45) % 4;
        const input = {
          throttle: 0.85,
          rudder: phase === 0 ? 1 : phase === 2 ? -1 : 0,
          fire: tick % 20 === 0,
          doubleShot: tick % 80 === 0,
          frozen: false,
        };
        const ev = stepDuel(duel, input, dt);
        const snap = {
          t: duel.t,
          runT: duel.runT,
          grace: duel.grace,
          player: duel.player,
          enemy: duel.enemy,
          shells: duel.shells,
          outcome: duel.outcome,
          outcomeT: duel.outcomeT,
          ai: duel.ai,
          presetKind: duel.preset.kind,
          mods: duel.mods,
          playerCasual: duel.playerCasual,
          hand: duel.hand,
          firstHitUsed: duel.firstHitUsed,
          enemyFuse: duel.enemyFuse,
          reefs: duel.reefs,
          reefCooldown: duel.reefCooldown,
          lightning: duel.lightning,
        };
        const line = JSON.stringify({ snap, ev }) + '\n';
        h.update(line);
        combined.update(line);
      }
      if (sc.lowHull && duel.outcome === 'lose') lowHullLose++;
      const label = `${sc.seed}/${sc.hazards ? 'hazards' : 'clear'}/${sc.casual ? 'casual' : 'standard'}/${sc.lowHull ? 'lowhull' : 'normal'}`;
      lines.push(`${label} ticks=${TICKS} outcome=${duel.outcome ?? 'running'} sha256=${h.digest('hex')}`);
    }
    ok(scenarios.length === 24 && lines.length === 24, 'O3 solo trace matrix has 24 scenarios x 900 ticks');
    ok(lowHullLose === 8, 'O3 solo trace low-hull scenarios keep solo outcome lose');
    const digest = combined.digest('hex');
    ok(
      digest === '8b1e7c8a1ca7dab6e72238e836f5c6563012a9ec222b907d0c35ca48c32b8b79',
      `O3 solo trace hash pinned byte-identical (got ${digest})`,
    );
  }

  // quick-v1 constants and initial state.
  {
    ok(PVP_RULES.rulesetHash === 'quick-v1', 'PvP ruleset is quick-v1');
    ok(PVP_COUNTDOWN_TICKS === 90 && PVP_MAX_FIGHT_TICKS === 6000 && PVP_TIME_LIMIT_MS === 100000, 'PvP timing constants match O1 config');
    ok(PVP_AMP_SCALE === 1, 'PvP wave amp scale matches quick-v1 ampScale=1');
    ok(PVP_RULES.ballDamage === 6 && PVP_RULES.broadsideReload === 5, 'PvP broadside 6 dmg / 5 s');
    ok(PVP_RULES.doubleDamage === 5 && PVP_RULES.doubleReload === 7.5, 'PvP double 5 dmg / 7.5 s');
    approx(PVP_RULES.doubleSpread, (6.5 * Math.PI) / 180, 1e-12, 'PvP double spread 6.5 deg');
    ok(PVP_RULES.rakeDamageMult === 1.5, 'PvP rake x1.5');
    ok(PVP_RULES.lowHullReloadMult === 0.76, 'PvP low-hull reload x0.76');
    const s = makePvp(42);
    ok(s.tick === 0 && s.outcome === null && s.timeLeftMs === 100000, 'PvP initial tick/time/outcome');
    ok(s.ships[0].side === 'player' && s.ships[1].side === 'enemy', 'PvP ships keep legacy slot sides');
    ok(s.ships[0].z === -55 && s.ships[1].z === 55, 'PvP spawns at +/-55 on z');
    ok(s.ships[0].yaw === 0 && Math.abs(s.ships[1].yaw - Math.PI) < 1e-12, 'PvP spawns facing each other');
    ok(s.ships[0].hull === 100 && s.ships[1].hull === 100, 'PvP starts at 100 hull');
    ok(s.shells.length === 0 && s.lightning.zones.length === 0, 'PvP starts with no shells/zones');
    ok(Number.isInteger(s.rngState.ship[0]) && s.rngState.ship[0] >= 0 && s.rngState.ship[0] <= 0xffffffff, 'PvP rng stream uint32');
    approx(s.ships[0].y, s.ships[1].y, 1e-9, 'PvP symmetric spawn wave height');
    const off = makePvp(42, { hazards: false });
    ok(off.reefs.length === 0 && off.lightning.nextAtTick === null && off.lightning.roundsDone === 2, 'PvP hazards off disables reefs/lightning');
    ok(off.ships[0].hull === 100 && off.ships[1].hull === 100, 'PvP hazards off still two ships');
    const custom = makePvp(42, { playerHull: 30, enemyHull: 31 });
    ok(custom.ships[0].hull === 30 && custom.ships[1].hull === 31, 'PvP init hull options');
    const bad = makePvp(Number.NaN);
    ok(Number.isInteger(bad.seed) && bad.seed >= 1 && bad.seed <= 0x7fffffff, 'PvP non-finite seed sanitized');
    const tall = makePvp(42, { playerHull: 999, enemyHull: -5 });
    ok(tall.ships[0].hull === 100 && tall.ships[1].hull === 0, 'PvP init hull options clamped');
  }

  // Pure RNG matches mulberry32 and reef layout is centrally symmetric/deterministic.
  {
    for (const seed of [1, 77, 0x9e3779b9]) {
      const ref = mulberry32(seed);
      let st = seed >>> 0;
      for (let i = 0; i < 8; i++) {
        const out = nextU32(st);
        approx(out.value, ref(), 1e-12, 'PvP nextU32 matches mulberry32');
        ok(Number.isInteger(out.state) && out.state >= 0 && out.state <= 0xffffffff, 'PvP nextU32 state uint32');
        st = out.state;
      }
    }
    for (const seed of [1, 11, 424242]) {
      const a = makePvp(seed);
      const b = makePvp(seed);
      ok(JSON.stringify(a.reefs) === JSON.stringify(b.reefs), 'PvP reefs deterministic from seed');
      ok(a.reefs.length === 4 && a.reefs.length % 2 === 0, 'PvP reefs come in pairs');
      for (let i = 0; i < a.reefs.length; i += 2) {
        const r = a.reefs[i];
        const twin = a.reefs[i + 1];
        ok(r !== undefined && twin !== undefined, 'PvP reef pair present');
        if (!r || !twin) continue;
        approx(r.x, -twin.x, 1e-9, 'PvP reef pair x mirrored');
        approx(r.z, -twin.z, 1e-9, 'PvP reef pair z mirrored');
        approx(r.radius, twin.radius, 1e-12, 'PvP reef pair same radius');
        approx(r.height, twin.height, 1e-12, 'PvP reef pair same height');
        ok(Math.hypot(r.x, r.z) <= ARENA_RADIUS - r.radius, 'PvP reef inside arena');
        ok(Math.hypot(r.x, r.z + 55) >= REEF_SPAWN_CLEARANCE - 1e-9 || Math.hypot(r.x, r.z - 55) >= REEF_SPAWN_CLEARANCE - 1e-9, 'PvP reef clear of spawn');
      }
      const clone = JSON.parse(JSON.stringify(a)) as PvpState;
      const rec = makePvp(clone.seed);
      ok(JSON.stringify(rec.reefs) === JSON.stringify(clone.reefs), 'PvP reefs reconstruct from seed after JSON round-trip');
    }
  }

  // Countdown, live timing, movement, arena clamp, unsafe input normalization.
  {
    const s = makePvp(5, { hazards: false });
    const x0 = s.ships[0].x;
    const z0 = s.ships[0].z;
    const x1 = s.ships[1].x;
    const z1 = s.ships[1].z;
    for (let i = 0; i < PVP_COUNTDOWN_TICKS; i++) {
      const ev = stepPvp(s, [{ throttle: 1, rudder: 1, fire: 'tap' }, { throttle: 1, rudder: -1, fire: 'double' }], dt);
      ok(ev.length === 0, 'PvP inputs ignored during countdown');
    }
    ok(s.tick === 90, 'PvP tick 90 after countdown');
    ok(s.timeLeftMs === 100000, 'PvP clock frozen during countdown');
    approx(s.ships[0].x, x0, 1e-12, 'PvP countdown keeps x');
    approx(s.ships[0].z, z0, 1e-12, 'PvP countdown keeps z');
    approx(s.ships[1].x, x1, 1e-12, 'PvP countdown keeps slot1 x');
    approx(s.ships[1].z, z1, 1e-12, 'PvP countdown keeps slot1 z');
    ok(s.ships[0].reloadPort === 0 && s.ships[0].reloadStar === 0 && s.shells.length === 0, 'PvP no fire during countdown');
    ok(Number.isFinite(s.ships[0].y) && Number.isFinite(s.ships[0].pitch), 'PvP buoyancy finite during countdown');
    stepPvp(s, [neutral, neutral], dt);
    ok(s.tick === 91 && s.timeLeftMs === 99983, 'PvP first live tick 91 and 99983 ms left');
    const start0 = s.ships[0].z;
    const start1 = s.ships[1].z;
    for (let i = 0; i < 180; i++) stepPvp(s, [{ throttle: 1, rudder: 0 }, { throttle: 1, rudder: 0 }], dt);
    ok(s.ships[0].z > start0 + 3, 'PvP slot0 advances forward');
    ok(s.ships[1].z < start1 - 3, 'PvP slot1 advances forward');
    ok(s.ships[0].speed > 0 && s.ships[0].speed <= SHIP_SPEED_MAX + 1e-9, 'PvP speed bounded');
    ok(Math.hypot(s.ships[0].x - s.ships[1].x, s.ships[0].z - s.ships[1].z) >= 27 - 1e-6 || s.ships[0].dead || s.ships[1].dead, 'PvP ship collision keeps separation');
    const wall = makePvp(5, { hazards: false });
    for (let i = 0; i < 90; i++) stepPvp(wall, [neutral, neutral], dt);
    wall.ships[0].x = 900;
    wall.ships[0].z = 0;
    stepPvp(wall, [neutral, neutral], dt);
    ok(Math.hypot(wall.ships[0].x, wall.ships[0].z) <= ARENA_RADIUS + 1e-6, 'PvP arena clamp');
    const bad = makePvp(5, { hazards: false });
    for (let i = 0; i < 90; i++) stepPvp(bad, [neutral, neutral], dt);
    const badEv = stepPvp(
      bad,
      [
        { throttle: Number.NaN, rudder: Number.POSITIVE_INFINITY, fire: 'bogus' as unknown as null },
        null as unknown as PvpInput,
      ],
      dt,
    );
    ok(badEv.length === 0 && bad.ships[0].throttle === 0 && bad.ships[0].rudder === 0, 'PvP non-finite input normalizes neutral');
    ok(bad.ships[1].throttle === 0 && bad.ships[1].rudder === 0, 'PvP null input normalizes neutral');
    ok(finiteTree(bad), 'PvP unsafe input never creates NaN/Infinity');
    stepPvp(bad, [{ throttle: 9, rudder: -9 }, { throttle: -3, rudder: 7 }], dt);
    ok(bad.ships[0].throttle === 1 && bad.ships[0].rudder === -1, 'PvP throttle/rudder clamp high/low slot0');
    ok(bad.ships[1].throttle === 0 && bad.ships[1].rudder === 1, 'PvP throttle/rudder clamp high/low slot1');
  }

  // Fire edge, broadside volley, held-fire contract, double, low hull, port/starboard priority, rake.
  {
    const s = toLive(1, { hazards: false });
    broadside(s, 26);
    const ev0 = stepPvp(s, [{ throttle: 0, rudder: 0, fire: 'tap' }, { throttle: 0, rudder: 0, fire: 'tap' }], dt);
    const fired0 = ev0.filter((e) => e.t === 'fired');
    ok(fired0.length === 2, 'PvP tap fires once per slot');
    ok(fired0.every((f) => f.t === 'fired' && f.side === 1 && !f.double), 'PvP tap fires port side once');
    ok(s.shells.length === 8, 'PvP tap adds 4 shells per slot');
    ok(s.shells.filter((sh) => sh.owner === 'player').length === 4 && s.shells.filter((sh) => sh.owner === 'enemy').length === 4, 'PvP shell owners by slot label');
    ok(s.shells.every((sh) => sh.damage === 6), 'PvP tap shell damage 6');
    approx(s.ships[0].reloadPort, 5, 1e-12, 'PvP tap reload port 5 s');
    approx(s.ships[1].reloadPort, 5, 1e-12, 'PvP tap reload slot1 5 s');
    ok(s.ships[0].reloadStar === 0 && s.ships[1].reloadStar === 0, 'PvP port priority leaves starboard ready');
    const duringReload = stepPvp(s, [{ throttle: 0, rudder: 0, fire: 'tap' }, { throttle: 0, rudder: 0, fire: 'tap' }], dt);
    ok(duringReload.every((e) => e.t !== 'fired'), 'PvP fire ignored while reloading');
    let totalFired = fired0.length;
    for (let i = 0; i < 360; i++) {
      const ev = stepPvp(s, [neutral, neutral], dt);
      totalFired += ev.filter((e) => e.t === 'fired').length;
    }
    ok(totalFired === 2, 'PvP tap is edge one-shot, never auto-fires when reload finishes');
    ok(s.ships[0].reloadPort === 0 && s.ships[1].reloadPort === 0, 'PvP reload finishes but does not refire');
    ok(s.ships[0].hull === 76 && s.ships[1].hull === 76, 'PvP broadside shells damage target hull by 6 each');
    ok(s.shells.length === 0, 'PvP shells resolve after flight');

    const empty = toLive(1, { hazards: false });
    broadside(empty, 26);
    for (let i = 0; i < 5; i++) {
      const ev = stepPvp(empty, [{ throttle: 0, rudder: 0, fire: null }, neutral], dt);
      ok(ev.every((e) => e.t !== 'fired') && empty.shells.length === 0, 'PvP fire:null does not fire');
    }

    const star = toLive(1, { hazards: false });
    broadside(star, 26, true);
    const evStar = stepPvp(star, [{ throttle: 0, rudder: 0, fire: 'tap' }, { throttle: 0, rudder: 0, fire: 'tap' }], dt);
    const firedStar = evStar.filter((e) => e.t === 'fired');
    ok(firedStar.length === 2 && firedStar.every((f) => f.t === 'fired' && f.side === -1), 'PvP starboard fires when target is on starboard');
    approx(star.ships[0].reloadStar, 5, 1e-12, 'PvP starboard reload 5 s');
    ok(star.ships[0].reloadPort === 0, 'PvP starboard fire leaves port ready');

    const dbl = toLive(1, { hazards: false });
    broadside(dbl, 26);
    const evDbl = stepPvp(dbl, [{ throttle: 0, rudder: 0, fire: 'double' }, { throttle: 0, rudder: 0, fire: 'double' }], dt);
    const firedDbl = evDbl.filter((e) => e.t === 'fired');
    ok(firedDbl.length === 2 && firedDbl.every((f) => f.t === 'fired' && f.double && f.side === 1), 'PvP double fires 8-gun volley');
    ok(dbl.shells.length === 16 && dbl.shells.every((sh) => sh.damage === 5), 'PvP double adds 16 shells at 5 dmg');
    approx(dbl.ships[0].reloadPort, 7.5, 1e-12, 'PvP double reload 7.5 s');
    approx(dbl.ships[1].reloadPort, 7.5, 1e-12, 'PvP double reload slot1 7.5 s');

    const low = toLive(1, { hazards: false });
    broadside(low, 26);
    low.ships[0].hull = 30;
    low.ships[1].hull = 31;
    stepPvp(low, [{ throttle: 0, rudder: 0, fire: 'tap' }, { throttle: 0, rudder: 0, fire: 'tap' }], dt);
    approx(low.ships[0].reloadPort, 5 * 0.76, 1e-12, 'PvP low-hull slot0 reload x0.76 at 30 hull');
    approx(low.ships[1].reloadPort, 5, 1e-12, 'PvP slot1 at 31 hull keeps normal reload');
    const low1 = toLive(1, { hazards: false });
    broadside(low1, 26);
    low1.ships[0].hull = 31;
    low1.ships[1].hull = 30;
    stepPvp(low1, [{ throttle: 0, rudder: 0, fire: 'tap' }, { throttle: 0, rudder: 0, fire: 'tap' }], dt);
    approx(low1.ships[0].reloadPort, 5, 1e-12, 'PvP slot0 at 31 hull keeps normal reload');
    approx(low1.ships[1].reloadPort, 5 * 0.76, 1e-12, 'PvP low-hull slot1 reload x0.76 independent of slot0');

    const rakeState = toLive(1, { hazards: false });
    const a = rakeState.ships[0];
    const b = rakeState.ships[1];
    a.x = 0;
    a.z = 0;
    a.yaw = 0;
    a.speed = 0;
    a.reloadPort = 0;
    b.x = 50;
    b.z = 0;
    b.yaw = Math.PI / 2;
    b.speed = 0;
    b.reloadPort = 0;
    b.reloadStar = 0;
    stepPvp(rakeState, [{ throttle: 0, rudder: 0, fire: 'tap' }, neutral], dt);
    const rakeHits: PvpEvent[] = [];
    for (let i = 0; i < 120; i++) {
      for (const e of stepPvp(rakeState, [neutral, neutral], dt)) if (e.t === 'hit') rakeHits.push(e);
    }
    ok(rakeHits.length === 4, 'PvP raking volley lands 4 hits');
    ok(rakeHits.every((h) => h.t === 'hit' && h.rake && h.damage === 9), 'PvP rake hit deals 9 (6 x 1.5)');
    ok(rakeState.ships[1].hull === 64 && rakeState.ships[0].hull === 100, 'PvP rake damage applied to target only');

    const dead = toLive(1, { hazards: false });
    broadside(dead, 26);
    dead.ships[0].dead = true;
    dead.ships[0].hull = 0;
    const evDead = stepPvp(dead, [{ throttle: 0, rudder: 0, fire: 'tap' }, { throttle: 0, rudder: 0, fire: 'tap' }], dt);
    const deadFired = evDead.filter((e) => e.t === 'fired');
    ok(deadFired.length === 0, 'PvP no ship fires once a ship is dead');
    ok(dead.outcome !== null && dead.outcome.winner === 1 && dead.outcome.reason === 'sunk', 'PvP dead ship already sunk gives win');
    const liveDead = toLive(1, { hazards: false });
    broadside(liveDead, 26);
    liveDead.ships[0].hull = 0;
    liveDead.ships[0].dead = true;
    const evLD = stepPvp(liveDead, [{ throttle: 0, rudder: 0, fire: 'tap' }, { throttle: 0, rudder: 0, fire: 'tap' }], dt);
    ok(evLD.every((e) => e.t !== 'fired'), 'PvP dead/outcome blocks firing');
  }

  // Reefs: symmetric simultaneous damage, slow, cooldown, simultaneous reef kill is draw.
  {
    const s = toLive(11);
    const [r0, r1] = s.reefs;
    ok(r0 !== undefined && r1 !== undefined, 'PvP reef pair exists');
    if (r0 && r1) {
      const a = s.ships[0];
      const b = s.ships[1];
      a.x = r0.x;
      a.z = r0.z;
      a.speed = 5;
      a.reloadPort = 0;
      a.reloadStar = 0;
      b.x = r1.x;
      b.z = r1.z;
      b.speed = 5;
      b.reloadPort = 0;
      b.reloadStar = 0;
      const ev = stepPvp(s, [neutral, neutral], dt);
      const reefHits = ev.filter((e) => e.t === 'reef');
      ok(reefHits.length === 2 && reefHits.every((h) => h.t === 'reef' && h.damage === REEF_DAMAGE), 'PvP both twin reefs hit same tick for 15');
      ok(s.ships[0].hull === 85 && s.ships[1].hull === 85, 'PvP reef damage simultaneous and symmetric');
      ok(s.reefCooldown[0] === REEF_HIT_COOLDOWN && s.reefCooldown[1] === REEF_HIT_COOLDOWN, 'PvP reef cooldown set per slot');
      approx(Math.hypot(a.x - r0.x, a.z - r0.z), r0.radius + REEF_SHIP_RADIUS, 1e-9, 'PvP reef pushes ship to boundary');
      approx(Math.hypot(b.x - r1.x, b.z - r1.z), r1.radius + REEF_SHIP_RADIUS, 1e-9, 'PvP twin reef pushes twin ship');
      approx(a.speed, (5 - 2.6 * dt) * REEF_SLOW_MULT, 1e-4, 'PvP reef slows ship x0.5');
      ok(a.speed < 5 * REEF_SLOW_MULT + 1e-9, 'PvP reef speed half');
      let cooldownHits = 0;
      for (let i = 0; i < 71; i++) {
        a.x = r0.x;
        a.z = r0.z;
        b.x = r1.x;
        b.z = r1.z;
        cooldownHits += stepPvp(s, [neutral, neutral], dt).filter((e) => e.t === 'reef').length;
      }
      ok(cooldownHits === 0 && s.ships[0].hull === 85 && s.ships[1].hull === 85, 'PvP reef cooldown blocks damage for 1.2 s');
      a.x = r0.x;
      a.z = r0.z;
      b.x = r1.x;
      b.z = r1.z;
      const after = stepPvp(s, [neutral, neutral], dt);
      ok(after.filter((e) => e.t === 'reef').length === 2 && s.ships[0].hull === 70 && s.ships[1].hull === 70, 'PvP reef hits again after 1.2 s cooldown');
    }
    const drawReef = toLive(11, { playerHull: 15, enemyHull: 15 });
    const rr0 = drawReef.reefs[0];
    const rr1 = drawReef.reefs[1];
    if (rr0 && rr1) {
      drawReef.ships[0].x = rr0.x;
      drawReef.ships[0].z = rr0.z;
      drawReef.ships[1].x = rr1.x;
      drawReef.ships[1].z = rr1.z;
      stepPvp(drawReef, [neutral, neutral], dt);
      ok(drawReef.outcome !== null && drawReef.outcome.winner === null && drawReef.outcome.reason === 'sunk', 'PvP simultaneous reef death is draw');
      ok(drawReef.ships[0].dead && drawReef.ships[1].dead, 'PvP both dead on reef draw');
    }
  }

  // Lightning: paired current-position telegraph/strike, dodge, two rounds, simultaneous kill draw.
  {
    const s = makePvp(1);
    let firstWarn: { tick: number; zones: { x: number; z: number; radius: number; timer: number; slot: number }[] } | null = null;
    let firstStrike: { tick: number; event: PvpEvent } | null = null;
    let secondWarnTick = 0;
    let secondStrike: PvpEvent | null = null;
    let strikeCount = 0;
    for (let i = 0; i < 4000; i++) {
      const ev = stepPvp(s, [neutral, neutral], dt);
      for (const e of ev) {
        if (e.t === 'lightningWarn') {
          if (!firstWarn) firstWarn = { tick: s.tick, zones: e.zones.map((z) => ({ ...z })) };
          else secondWarnTick = s.tick;
        }
        if (e.t === 'lightningStrike') {
          strikeCount++;
          if (!firstStrike) {
            firstStrike = { tick: s.tick, event: e };
            ok(s.ships[0].hull === 80 && s.ships[1].hull === 80, 'PvP lightning damages both hulls 20 simultaneously');
            ok(s.ships[0].reloadPort === LIGHTNING_RELOAD_PENALTY && s.ships[0].reloadStar === LIGHTNING_RELOAD_PENALTY, 'PvP lightning reload penalty slot0');
            ok(s.ships[1].reloadPort === LIGHTNING_RELOAD_PENALTY && s.ships[1].reloadStar === LIGHTNING_RELOAD_PENALTY, 'PvP lightning reload penalty slot1');
            ok(s.lightning.roundsDone === 1 && s.lightning.nextAtTick !== null, 'PvP lightning advances to second round');
          } else {
            secondStrike = e;
            ok(s.ships[0].hull === 60 && s.ships[1].hull === 60, 'PvP second lightning round damages both again');
            ok(s.lightning.roundsDone === 2 && s.lightning.nextAtTick === null, 'PvP lightning stops after 2 rounds');
          }
        }
      }
    }
    ok(firstWarn !== null && firstStrike !== null, 'PvP lightning warn and strike occur');
    ok(strikeCount === 2 && secondStrike !== null && s.tick === 4000 && s.lightning.roundsDone === 2, 'PvP no third lightning round');
    if (secondStrike && secondStrike.t === 'lightningStrike') {
      ok(secondStrike.round === 2 && secondStrike.tick === 1725, 'PvP second strike event carries round 2 and strike tick');
    }
    if (firstWarn && firstStrike) {
      ok(firstWarn.tick === 713 && firstStrike.tick === 881, 'PvP lightning schedule seeded and 2.8 s telegraph');
      ok(firstStrike.tick - firstWarn.tick === 168, 'PvP lightning strike 168 ticks after warn');
      ok(firstWarn.zones.length === 2, 'PvP lightning warns 2 zones');
      ok(firstWarn.zones[0]?.slot === 0 && firstWarn.zones[1]?.slot === 1, 'PvP lightning zones paired by slot');
      approx(firstWarn.zones[0]?.x ?? NaN, 0, 1e-9, 'PvP zone0 at slot0 x');
      approx(firstWarn.zones[0]?.z ?? NaN, -55, 1e-9, 'PvP zone0 at slot0 z');
      approx(firstWarn.zones[1]?.x ?? NaN, 0, 1e-9, 'PvP zone1 at slot1 x');
      approx(firstWarn.zones[1]?.z ?? NaN, 55, 1e-9, 'PvP zone1 at slot1 z');
      ok(firstWarn.zones.every((z) => z.radius === LIGHTNING_RADIUS && z.timer === LIGHTNING_TELEGRAPH), 'PvP lightning zones same radius/telegraph');
      ok(secondWarnTick === 1557, 'PvP second lightning warn uses seeded gap');
      const st = firstStrike.event;
      if (st.t === 'lightningStrike') {
        ok(st.zones.length === 2, 'PvP strike reports both zones');
        ok(st.hitSlots[0] && st.hitSlots[1], 'PvP lightning hits both stationary ships');
        ok(st.damage[0] === 20 && st.damage[1] === 20, 'PvP strike damage pair 20/20');
        ok(st.reloadPenalty === LIGHTNING_RELOAD_PENALTY, 'PvP strike reload penalty 2');
        ok(st.round === 1 && st.tick === firstStrike.tick, 'PvP strike event carries round and tick');
      }
    }

    for (const mode of ['slot1Away', 'bothAway'] as const) {
      const d = makePvp(1);
      let warned = false;
      for (let i = 0; i < 900 && !warned; i++) {
        const ev = stepPvp(d, [neutral, neutral], dt);
        if (ev.some((e) => e.t === 'lightningWarn')) {
          warned = true;
          if (mode === 'slot1Away') {
            d.ships[1].x = 200;
            d.ships[1].z = 200;
          } else {
            d.ships[0].x = -200;
            d.ships[0].z = -200;
            d.ships[1].x = 200;
            d.ships[1].z = 200;
          }
          let strike: PvpEvent | null = null;
          for (let j = 0; j < 200 && !strike; j++) {
            const ev2 = stepPvp(d, [neutral, neutral], dt);
            strike = ev2.find((e) => e.t === 'lightningStrike') ?? null;
          }
          ok(strike !== null && strike.t === 'lightningStrike', `PvP lightning strike occurs in ${mode}`);
          if (strike && strike.t === 'lightningStrike') {
            if (mode === 'slot1Away') {
              ok(strike.hitSlots[0] && !strike.hitSlots[1], 'PvP lightning dodge: slot0 hit, slot1 safe');
              ok(strike.damage[0] === 20 && strike.damage[1] === 0, 'PvP lightning dodge damage per slot');
              ok(d.ships[0].hull === 80 && d.ships[1].hull === 100, 'PvP dodge hulls');
              ok(d.ships[0].reloadPort === 2 && d.ships[0].reloadStar === 2, 'PvP hit ship gets reload penalty');
              ok(d.ships[1].reloadPort === 0 && d.ships[1].reloadStar === 0, 'PvP safe ship gets no reload penalty');
            } else {
              ok(!strike.hitSlots[0] && !strike.hitSlots[1], 'PvP both dodge lightning');
              ok(strike.damage[0] === 0 && strike.damage[1] === 0, 'PvP both dodge zero damage');
              ok(d.ships[0].hull === 100 && d.ships[1].hull === 100, 'PvP dodge keeps full hulls');
            }
          }
        }
      }
      ok(warned, `PvP lightning warn occurs in ${mode}`);
    }

    const drawLit = makePvp(1, { playerHull: 20, enemyHull: 20 });
    let litOutcome = false;
    for (let i = 0; i < 1000 && !litOutcome; i++) {
      stepPvp(drawLit, [neutral, neutral], dt);
      if (drawLit.outcome) litOutcome = true;
    }
    ok(drawLit.outcome !== null && drawLit.outcome.winner === null && drawLit.outcome.reason === 'sunk', 'PvP simultaneous lightning death is draw');
    ok(drawLit.outcome?.tick === 881 && drawLit.ships[0].dead && drawLit.ships[1].dead, 'PvP lightning draw at strike tick');
    ok(pvpOutcomeWire(drawLit.outcome)?.winner === 'draw', 'PvP lightning draw maps wire draw');
  }

  // Outcome atomicity, timeout, endPvp helper, wire mapping.
  {
    const draw = toLive(1, { hazards: false, playerHull: 1, enemyHull: 1 });
    broadside(draw, 26);
    const ev = stepPvp(draw, [{ throttle: 0, rudder: 0, fire: 'tap' }, { throttle: 0, rudder: 0, fire: 'tap' }], dt);
    ok(ev.filter((e) => e.t === 'fired').length === 2, 'PvP draw scenario both volleys fired');
    let drawOutcome = false;
    for (let i = 0; i < 120 && !drawOutcome; i++) {
      stepPvp(draw, [neutral, neutral], dt);
      if (draw.outcome) drawOutcome = true;
    }
    ok(draw.outcome !== null && draw.outcome.winner === null && draw.outcome.reason === 'sunk', 'PvP simultaneous shell death is draw');
    ok(draw.outcome?.tick === 105 && draw.ships[0].dead && draw.ships[1].dead, 'PvP simultaneous shells resolve same tick');
    const wireDraw = pvpOutcomeWire(draw.outcome);
    ok(wireDraw?.winner === 'draw' && wireDraw.reason === 'sunk' && wireDraw.tick === 105, 'PvP draw wire map');

    const win1 = toLive(1, { hazards: false, playerHull: 6, enemyHull: 100 });
    broadside(win1, 26);
    stepPvp(win1, [{ throttle: 0, rudder: 0, fire: 'tap' }, { throttle: 0, rudder: 0, fire: 'tap' }], dt);
    for (let i = 0; i < 120 && !win1.outcome; i++) stepPvp(win1, [neutral, neutral], dt);
    ok(win1.outcome !== null && win1.outcome.winner === 1 && win1.outcome.reason === 'sunk', 'PvP single shell death gives other slot win');
    ok(win1.outcome?.tick === 105, 'PvP sunk win tick');
    const wireGuest = pvpOutcomeWire(win1.outcome);
    ok(wireGuest?.winner === 'guest' && wireGuest.reason === 'sunk', 'PvP slot1 win maps wire guest');

    // Hazard death and shell death on the same tick resolve to a draw (no early outcome).
    {
      const atomic = toLive(11, { playerHull: 15, enemyHull: 6 });
      const reef0 = atomic.reefs[0];
      const b = atomic.ships[1];
      b.x = 0;
      b.z = 0;
      b.yaw = 0;
      b.speed = 0;
      stepPvp(atomic, [neutral, neutral], dt);
      if (reef0) {
        const a = atomic.ships[0];
        a.x = reef0.x;
        a.z = reef0.z;
        a.speed = 0;
        a.hull = 15;
        b.hull = 6;
        atomic.shells.push({ x: 0, y: b.y + 1.5, z: -3, vx: 0, vy: 0, vz: 12, owner: 'player', damage: 6, age: 0 });
        const evAtomic = stepPvp(atomic, [neutral, neutral], dt);
        ok(evAtomic.some((e) => e.t === 'reef' && e.slot === 0), 'PvP atomic tick emits reef kill slot0');
        ok(evAtomic.some((e) => e.t === 'hit' && e.targetSlot === 1), 'PvP atomic tick shell kills slot1');
        ok(atomic.outcome !== null && atomic.outcome.winner === null && atomic.outcome.reason === 'sunk', 'PvP hazard+shell same-tick deaths draw');
        ok(atomic.outcome?.tick === 92 && atomic.ships[0].dead && atomic.ships[1].dead, 'PvP atomic draw at same tick');
      }
    }

    // Final live tick: shell damage applies before timeout compares hulls.
    {
      const fin = toLive(9, { hazards: false, playerHull: 100, enemyHull: 95 });
      const fa = fin.ships[0];
      const fb = fin.ships[1];
      fa.x = -13;
      fa.z = 0;
      fa.yaw = 0;
      fa.speed = 0;
      fb.x = 13;
      fb.z = 0;
      fb.yaw = Math.PI;
      fb.speed = 0;
      stepPvp(fin, [neutral, neutral], dt);
      fin.tick = PVP_COUNTDOWN_TICKS + PVP_MAX_FIGHT_TICKS - 1;
      fin.timeLeftMs = Math.round(PVP_TIME_LIMIT_MS - ((PVP_MAX_FIGHT_TICKS - 1) * 1000) / 60);
      fin.shells.push({ x: -13, y: fa.y + 1.5, z: -3, vx: 0, vy: 0, vz: 12, owner: 'enemy', damage: 10, age: 0 });
      const evFin = stepPvp(fin, [neutral, neutral], dt);
      ok(evFin.some((e) => e.t === 'hit' && e.targetSlot === 0 && e.damage === 10), 'PvP final live tick shell damage lands');
      ok(fin.ships[0].hull === 90 && fin.ships[1].hull === 95, 'PvP final live tick hulls updated before timeout');
      ok(fin.outcome !== null && fin.outcome.winner === 1 && fin.outcome.reason === 'timeout' && fin.outcome.tick === 6090, 'PvP final-tick shell flips timeout winner');
      ok(fin.timeLeftMs === 0, 'PvP final-tick timeout clock clamps to 0');
    }

    const tdraw = makePvp(9, { hazards: false });
    for (let i = 0; i < 6100; i++) stepPvp(tdraw, [neutral, neutral], dt);
    ok(tdraw.outcome !== null && tdraw.outcome.winner === null && tdraw.outcome.reason === 'timeout', 'PvP equal-hull timeout is draw');
    ok(tdraw.outcome?.tick === 6090 && tdraw.tick === 6100 && tdraw.timeLeftMs === 0, 'PvP timeout tick 6090, timeLeft clamps 0');
    const held = tdraw.outcome;
    stepPvp(tdraw, [{ throttle: 1, rudder: 1, fire: 'tap' }, { throttle: 1, rudder: 1, fire: 'tap' }], dt);
    ok(tdraw.outcome === held && tdraw.timeLeftMs === 0, 'PvP outcome immutable and clock frozen after terminal');
    ok(tdraw.ships[0].x === 0 && tdraw.ships[0].z === -55, 'PvP no combat/movement after outcome');
    const wireTimeoutDraw = pvpOutcomeWire(tdraw.outcome);
    ok(wireTimeoutDraw?.winner === 'draw' && wireTimeoutDraw.reason === 'timeout' && wireTimeoutDraw.tick === 6090, 'PvP timeout draw wire map');

    const tw0 = makePvp(9, { hazards: false, playerHull: 90, enemyHull: 80 });
    const tw1 = makePvp(9, { hazards: false, playerHull: 80, enemyHull: 90 });
    for (let i = 0; i < 6100; i++) {
      stepPvp(tw0, [neutral, neutral], dt);
      stepPvp(tw1, [neutral, neutral], dt);
    }
    ok(tw0.outcome?.winner === 0 && tw0.outcome.reason === 'timeout', 'PvP timeout higher hull wins slot0');
    ok(tw1.outcome?.winner === 1 && tw1.outcome.reason === 'timeout', 'PvP timeout higher hull wins slot1');
    ok(pvpOutcomeWire(tw0.outcome)?.winner === 'host' && pvpOutcomeWire(tw1.outcome)?.winner === 'guest', 'PvP timeout wire host/guest');
    ok(pvpOutcomeWire(null) === null, 'PvP null outcome wire null');

    const end = toLive(3, { hazards: false });
    end.lightning.zones.push({ x: 0, z: 0, radius: 12, timer: 1, slot: 0 });
    ok(endPvp(end, 1, 'surrender') === true, 'PvP endPvp surrender accepted');
    ok(end.outcome !== null && end.outcome.winner === 1 && end.outcome.reason === 'surrender' && end.outcome.tick === 90, 'PvP endPvp sets outcome at current tick');
    ok(end.lightning.zones.length === 0, 'PvP endPvp clears lightning zones');
    ok(endPvp(end, 0, 'disconnect') === false && end.outcome?.winner === 1, 'PvP endPvp first outcome wins');
    const e2 = toLive(3, { hazards: false });
    ok(endPvp(e2, null, 'disconnect') === false && e2.outcome === null, 'PvP endPvp rejects draw disconnect');
    ok(endPvp(e2, null, 'idle') === false && e2.outcome === null, 'PvP endPvp rejects draw idle');
    ok(endPvp(e2, null, 'surrender') === false && e2.outcome === null, 'PvP endPvp rejects draw surrender');
    ok(endPvp(e2, 2 as unknown as 0, 'sunk') === false && e2.outcome === null, 'PvP endPvp rejects bad winner slot');
    ok(endPvp(e2, 0, 'bogus' as unknown as 'sunk') === false && e2.outcome === null, 'PvP endPvp rejects bad reason');
    ok(endPvp(e2, 0, 'disconnect') === true && e2.outcome?.winner === 0, 'PvP endPvp disconnect takes surviving slot');
    const e3 = toLive(3, { hazards: false });
    ok(endPvp(e3, null, 'timeout') === true && e3.outcome?.winner === null, 'PvP endPvp allows draw timeout');
    const bob = toLive(1, { hazards: false });
    ok(endPvp(bob, 0, 'sunk'), 'PvP post-outcome buoyancy fixture');
    const bobY = bob.ships[0].y;
    const bobX = bob.ships[0].x;
    stepPvp(bob, [neutral, neutral], dt);
    ok(Number.isFinite(bob.ships[0].y) && Math.abs(bob.ships[0].y - bobY) > 1e-9, 'PvP post-outcome advances buoyancy');
    ok(bob.ships[0].x === bobX && bob.ships[0].z === -55, 'PvP post-outcome keeps ship position');
  }

  // Determinism, JSON round-trip, mirror symmetry (10 fixed scenarios), snapshot/event budgets.
  {
    const scripted = (i: number, fireTicks: number[], fire: 'tap' | 'double' = 'tap'): [PvpInput, PvpInput] => {
      const live = i >= 90;
      const f = live && fireTicks.includes(i) ? fire : null;
      return [
        { throttle: 0.7, rudder: i > 200 && i < 300 ? 1 : 0, fire: f },
        { throttle: 0.4, rudder: i > 250 && i < 350 ? -1 : 0, fire: f },
      ];
    };
    const runFresh = (seed: number, ticks: number, fireTicks: number[]) => {
      const s = makePvp(seed, { hazards: true });
      broadside(s, 26);
      const events: PvpEvent[] = [];
      for (let i = 0; i < ticks; i++) events.push(...stepPvp(s, scripted(i, fireTicks), dt));
      return { state: s, events };
    };
    const r1 = runFresh(77, 600, [120, 260]);
    const r2 = runFresh(77, 600, [120, 260]);
    ok(JSON.stringify(r1.state) === JSON.stringify(r2.state), 'PvP fresh runs same seed/inputs identical state');
    ok(JSON.stringify(r1.events) === JSON.stringify(r2.events), 'PvP fresh runs same seed/inputs identical events');
    ok(r1.events.some((e) => e.t === 'fired') && r1.events.some((e) => e.t === 'hit' || e.t === 'splash'), 'PvP determinism script emits combat events');

    const mid = makePvp(77, { hazards: true });
    broadside(mid, 26);
    for (let i = 0; i < 600; i++) stepPvp(mid, scripted(i, [120, 260]), dt);
    const clone = JSON.parse(JSON.stringify(mid)) as PvpState;
    ok(!('waves' in clone), 'PvP state has no waves cache field');
    const contA: PvpEvent[] = [];
    const contB: PvpEvent[] = [];
    for (let i = 600; i < 900; i++) {
      contA.push(...stepPvp(mid, scripted(i, [620]), dt));
      contB.push(...stepPvp(clone, scripted(i, [620]), dt));
    }
    ok(JSON.stringify(mid) === JSON.stringify(clone), 'PvP JSON round-trip at tick 600 continues identical');
    ok(JSON.stringify(contA) === JSON.stringify(contB), 'PvP JSON round-trip events identical');
    ok(finiteTree(mid) && finiteTree(contA), 'PvP determinism state/events finite');

    // Mirror transform: rotate 180 deg, swap slots/streams/zones/shells/reefs, swap inputs.
    const q = (n: number): number => (Math.abs(n) < 5e-7 ? 0 : Math.round(n * 1e6) / 1e6);
    const mirrorState = (s: PvpState): PvpState => {
      const swapSide = (side: 'player' | 'enemy'): 'player' | 'enemy' => (side === 'player' ? 'enemy' : 'player');
      const rotShip = (sh: PvpState['ships'][number], slot: 0 | 1) => ({
        ...sh,
        side: slot === 0 ? ('player' as const) : ('enemy' as const),
        x: -sh.x,
        z: -sh.z,
        yaw: wrapAngle(sh.yaw + Math.PI),
      });
      return {
        seed: s.seed,
        tick: s.tick,
        rngState: {
          ship: [s.rngState.ship[1], s.rngState.ship[0]],
          hazards: s.rngState.hazards,
          lightning: s.rngState.lightning,
        },
        ships: [rotShip(s.ships[1], 0), rotShip(s.ships[0], 1)],
        shells: s.shells.map((sh) => ({ ...sh, owner: swapSide(sh.owner), x: -sh.x, z: -sh.z, vx: -sh.vx, vz: -sh.vz })).reverse(),
        reefs: s.reefs.map((r) => ({ ...r, x: -r.x, z: -r.z })).reverse(),
        lightning: {
          nextAtTick: s.lightning.nextAtTick,
          nextGapTicks: s.lightning.nextGapTicks,
          zones: s.lightning.zones
            .map((z) => ({ ...z, slot: (1 - z.slot) as 0 | 1, x: -z.x, z: -z.z }))
            .sort((a, b) => a.slot - b.slot),
          roundsDone: s.lightning.roundsDone,
        },
        outcome: s.outcome
          ? {
              ...s.outcome,
              winner: s.outcome.winner === 0 ? 1 : s.outcome.winner === 1 ? 0 : null,
            }
          : null,
        timeLeftMs: s.timeLeftMs,
        reefCooldown: [s.reefCooldown[1], s.reefCooldown[0]],
      };
    };
    const canonState = (s: PvpState): string =>
      JSON.stringify({
        seed: s.seed,
        tick: s.tick,
        rngState: s.rngState,
        ships: s.ships.map((sh) => ({
          side: sh.side,
          x: q(sh.x),
          y: q(sh.y),
          z: q(sh.z),
          yaw: q(sh.yaw),
          speed: q(sh.speed),
          throttle: q(sh.throttle),
          rudder: q(sh.rudder),
          hull: q(sh.hull),
          hullMax: q(sh.hullMax),
          reloadPort: q(sh.reloadPort),
          reloadStar: q(sh.reloadStar),
          pitch: q(sh.pitch),
          roll: q(sh.roll),
          dead: sh.dead,
          sinkT: q(sh.sinkT),
        })),
        shells: s.shells
          .map((sh) =>
            JSON.stringify({
              owner: sh.owner,
              x: q(sh.x),
              y: q(sh.y),
              z: q(sh.z),
              vx: q(sh.vx),
              vy: q(sh.vy),
              vz: q(sh.vz),
              damage: q(sh.damage),
              age: q(sh.age),
            }),
          )
          .sort(),
        reefs: s.reefs.map((r) => JSON.stringify({ x: q(r.x), z: q(r.z), radius: q(r.radius), height: q(r.height) })).sort(),
        lightning: {
          nextAtTick: s.lightning.nextAtTick,
          nextGapTicks: s.lightning.nextGapTicks,
          roundsDone: s.lightning.roundsDone,
          zones: s.lightning.zones
            .map((z) => JSON.stringify({ x: q(z.x), z: q(z.z), radius: q(z.radius), timer: q(z.timer), slot: z.slot }))
            .sort(),
        },
        outcome: s.outcome,
        timeLeftMs: s.timeLeftMs,
        reefCooldown: [q(s.reefCooldown[0]), q(s.reefCooldown[1])],
      });
    const mirrorEvent = (e: PvpEvent): PvpEvent => {
      const swapSlot = (slot: 0 | 1): 0 | 1 => (1 - slot) as 0 | 1;
      const swapSide = (side: 'player' | 'enemy'): 'player' | 'enemy' => (side === 'player' ? 'enemy' : 'player');
      switch (e.t) {
        case 'fired':
          return { ...e, slot: swapSlot(e.slot), x: -e.x, z: -e.z };
        case 'hit':
          return { ...e, slot: swapSlot(e.slot), targetSlot: swapSlot(e.targetSlot), x: -e.x, z: -e.z };
        case 'splash':
          return { ...e, slot: swapSlot(e.slot), x: -e.x, z: -e.z };
        case 'reef':
          return { ...e, slot: swapSlot(e.slot), x: -e.x, z: -e.z };
        case 'reefShellHit':
          return { ...e, slot: swapSlot(e.slot), x: -e.x, z: -e.z };
        case 'lightningWarn':
          return {
            ...e,
            zones: e.zones.map((z) => ({ ...z, slot: swapSlot(z.slot), x: -z.x, z: -z.z })).sort((a, b) => a.slot - b.slot),
          };
        case 'lightningStrike':
          return {
            ...e,
            hitSlots: [e.hitSlots[1], e.hitSlots[0]],
            damage: [e.damage[1], e.damage[0]],
            zones: e.zones.map((z) => ({ ...z, slot: swapSlot(z.slot), x: -z.x, z: -z.z })).sort((a, b) => a.slot - b.slot),
          };
      }
      // Unreachable exhaustive helper, keep side swap referenced for future event kinds.
      void swapSide;
    };
    const canonEvent = (e: PvpEvent): string => {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(e)) {
        if (typeof v === 'number') out[k] = q(v);
        else if (Array.isArray(v)) {
          out[k] = v.map((x) =>
            typeof x === 'number' ? q(x) : x && typeof x === 'object' && 'x' in x ? { ...(x as object), x: q((x as { x: number }).x), z: q((x as { z: number }).z), radius: q((x as { radius: number }).radius), timer: q((x as { timer: number }).timer) } : x,
          );
        } else out[k] = v;
      }
      return JSON.stringify(out);
    };
    const mirrorScenario = (name: string, seed: number, ticks: number, inputs: (i: number) => [PvpInput, PvpInput], setup?: (s: PvpState) => void): void => {
      const A = makePvp(seed, name === 'lightning' || name === 'reef' ? {} : { hazards: false });
      setup?.(A);
      const B = mirrorState(A);
      let mismatch = '';
      let outcomeEvents = 0;
      for (let i = 0; i < ticks && !mismatch; i++) {
        const [in0, in1] = inputs(i);
        const evA = stepPvp(A, [in0, in1], dt);
        const evB = stepPvp(B, [in1, in0], dt);
        if (canonState(A) !== canonState(mirrorState(B))) mismatch = `state tick ${A.tick}`;
        const ea = evA.map(canonEvent).sort();
        const eb = evB.map(mirrorEvent).map(canonEvent).sort();
        if (JSON.stringify(ea) !== JSON.stringify(eb)) mismatch = `events tick ${A.tick}`;
        outcomeEvents += evA.length + evB.length;
      }
      ok(mismatch === '', `PvP mirror 180+swap ${name} matches (${mismatch || 'ok'})`);
      if (A.seed === 1 && name === 'draw') ok(A.outcome?.winner === null && B.outcome?.winner === null, 'PvP mirror draw outcome symmetric');
      if (name === 'timeout') ok(A.outcome !== null && B.outcome !== null && A.outcome.reason === 'timeout' && B.outcome.reason === 'timeout', 'PvP mirror timeout outcome');
      if (name === 'fire' || name === 'double' || name === 'rake') ok(outcomeEvents > 0, `PvP mirror ${name} emits events`);
    };
    mirrorScenario('idle', 1, 300, () => [neutral, neutral]);
    mirrorScenario('thrust', 2, 400, () => [{ throttle: 1, rudder: 0 }, { throttle: 1, rudder: 0 }]);
    mirrorScenario('turn', 3, 400, (i) => [{ throttle: 0.8, rudder: i < 200 ? 1 : -1 }, { throttle: 0.6, rudder: i < 200 ? -1 : 1 }]);
    mirrorScenario('fire', 1, 400, (i) => scripted(i, [120, 220]), (s) => broadside(s, 26));
    mirrorScenario('double', 4, 500, (i) => scripted(i, [100, 300], 'double'), (s) => broadside(s, 28));
    mirrorScenario(
      'rake',
      1,
      300,
      (i) => [{ throttle: 0, rudder: 0, fire: i === 90 ? 'tap' : null }, neutral],
      (s) => {
        const a = s.ships[0];
        const b = s.ships[1];
        a.x = 0;
        a.z = 0;
        a.yaw = 0;
        a.speed = 0;
        a.reloadPort = 0;
        a.reloadStar = 0;
        b.x = 50;
        b.z = 0;
        b.yaw = Math.PI / 2;
        b.speed = 0;
        b.reloadPort = 0;
        b.reloadStar = 0;
      },
    );
    mirrorScenario('reef', 11, 200, () => [neutral, neutral], (s) => {
      const [r0, r1] = s.reefs;
      if (r0 && r1) {
        s.ships[0].x = r0.x;
        s.ships[0].z = r0.z;
        s.ships[0].speed = 5;
        s.ships[1].x = r1.x;
        s.ships[1].z = r1.z;
        s.ships[1].speed = 5;
      }
    });
    mirrorScenario('lightning', 1, 1000, () => [neutral, neutral]);
    mirrorScenario('draw', 1, 200, (i) => [{ throttle: 0, rudder: 0, fire: i === 90 ? 'tap' : null }, { throttle: 0, rudder: 0, fire: i === 90 ? 'tap' : null }], (s) => {
      broadside(s, 26);
      s.ships[0].hull = 1;
      s.ships[1].hull = 1;
    });
    mirrorScenario('timeout', 9, 6100, () => [neutral, neutral]);

    // Snapshot/event worst-case budgets from an active mid-game state.
    const midSize = JSON.stringify(mid).length;
    const evSize = JSON.stringify(contA).length;
    ok(midSize <= 4096, `PvP snapshot size <= 4 KB (${midSize} B)`);
    ok(evSize <= 8192, `PvP event batch size <= 8 KB (${evSize} B)`);
  }

  // Fuzz 2x300 seeds x 600 ticks + 8 seeds x 6000 ticks: finite, bounded, deterministic.
  {
    let maxSnap = 0;
    let maxEvents = 0;
    const fuzzInputs = (seed: number, i: number, run: number): [PvpInput, PvpInput] => {
      const r = mulberry32((seed * 2654435761 + i * 40503 + run * 17) >>> 0);
      const rand = (n: number) => Math.floor(r() * n);
      const mk = (): PvpInput => {
        const roll = rand(100);
        if (roll === 0) return { throttle: Number.NaN, rudder: Number.POSITIVE_INFINITY, fire: 'bogus' as unknown as null };
        if (roll === 1) return null as unknown as PvpInput;
        const froll = rand(100);
        const fire: PvpInput['fire'] = froll < 3 ? 'tap' : froll < 5 ? 'double' : froll < 8 ? null : null;
        return { throttle: rand(101) / 100, rudder: rand(201) / 100 - 1, fire };
      };
      return [mk(), mk()];
    };
    const validate = (s: PvpState, ev: PvpEvent[], label: string): void => {
      ok(finiteTree(s) && finiteTree(ev), `${label} finite`);
      for (const ship of s.ships) {
        ok(ship.hull >= 0 && ship.hull <= 100, `${label} hull bounds`);
        ok(ship.reloadPort >= 0 && ship.reloadStar >= 0, `${label} reload bounds`);
        ok(Math.hypot(ship.x, ship.z) <= ARENA_RADIUS + 1e-6, `${label} ship arena bounds`);
        ok(ship.speed >= 0 && ship.speed <= SHIP_SPEED_MAX + 1e-6, `${label} ship speed bounds`);
        ok(ship.yaw >= -Math.PI - 1e-9 && ship.yaw <= Math.PI + 1e-9, `${label} yaw wrapped`);
      }
      ok(s.rngState.ship.every((v) => Number.isInteger(v) && v >= 0 && v <= 0xffffffff), `${label} rng ship uint32`);
      ok(Number.isInteger(s.rngState.hazards) && s.rngState.hazards >= 0 && s.rngState.hazards <= 0xffffffff, `${label} rng hazards uint32`);
      ok(Number.isInteger(s.rngState.lightning) && s.rngState.lightning >= 0 && s.rngState.lightning <= 0xffffffff, `${label} rng lightning uint32`);
      ok(s.timeLeftMs >= 0 && s.timeLeftMs <= PVP_TIME_LIMIT_MS, `${label} timeLeft bounds`);
      if (s.outcome) {
        ok(s.outcome.winner === 0 || s.outcome.winner === 1 || s.outcome.winner === null, `${label} outcome winner`);
        ok(['sunk', 'timeout', 'surrender', 'disconnect', 'idle'].includes(s.outcome.reason), `${label} outcome reason`);
        ok(s.outcome.tick >= 0 && s.outcome.tick <= s.tick, `${label} outcome tick`);
      }
      for (const sh of s.shells) {
        ok(Math.hypot(sh.x, sh.z) <= ARENA_RADIUS + 501 && sh.age <= 8 + 1 / 60, `${label} shell bounds`);
      }
    };

    for (let seed = 1; seed <= 300; seed++) {
      const states: PvpState[] = [];
      const eventLogs: string[] = [];
      for (let run = 0; run < 2; run++) {
        const s = makePvp(seed);
        const events: PvpEvent[] = [];
        for (let i = 0; i < 600; i++) {
          const ev = stepPvp(s, fuzzInputs(seed, i, 0), dt);
          events.push(...ev);
          const evBytes = JSON.stringify(ev).length;
          if (evBytes > maxEvents) maxEvents = evBytes;
          if (i % 30 === 29) validate(s, ev, `PvP fuzz seed ${seed} run ${run} tick ${i}`);
        }
        validate(s, [], `PvP fuzz final seed ${seed}`);
        const snapBytes = JSON.stringify(s).length;
        if (snapBytes > maxSnap) maxSnap = snapBytes;
        states.push(s);
        eventLogs.push(JSON.stringify(events));
      }
      if (seed % 25 === 0) {
        ok(JSON.stringify(states[0]) === JSON.stringify(states[1]), `PvP fuzz deterministic state seed ${seed}`);
        ok(eventLogs[0] === eventLogs[1], `PvP fuzz deterministic events seed ${seed}`);
      }
    }
    ok(maxSnap <= 4096, `PvP fuzz worst snapshot <= 4 KB (${maxSnap} B)`);
    ok(maxEvents <= 8192, `PvP fuzz worst events frame <= 8 KB (${maxEvents} B)`);

    for (const seed of [1, 2, 3, 7, 42, 777, 12345, 2147483646]) {
      const s = makePvp(seed);
      for (let i = 0; i < 6000; i++) {
        const ev = stepPvp(s, fuzzInputs(seed, i, 9), dt);
        const snapBytes = JSON.stringify(s).length;
        if (snapBytes > maxSnap) maxSnap = snapBytes;
        const evBytes = JSON.stringify(ev).length;
        if (evBytes > maxEvents) maxEvents = evBytes;
        if (i % 600 === 599) validate(s, ev, `PvP long fuzz seed ${seed} tick ${i}`);
      }
      validate(s, [], `PvP long fuzz final seed ${seed}`);
    }
    ok(maxSnap <= 4096, `PvP long fuzz snapshot <= 4 KB (${maxSnap} B)`);
    ok(maxEvents <= 8192, `PvP long fuzz events frame <= 8 KB (${maxEvents} B)`);
    console.log(`O3 fuzz budgets: max snapshot ${maxSnap} B, max events ${maxEvents} B`);
  }

  // Perspective helpers: mapping, HUD, result copy, render adapter, lightning zones.
  {
    const p0 = perspectiveFor(0);
    const p1 = perspectiveFor(1);
    ok(p0.localSlot === 0 && p0.localSide === 'player' && p0.selfSlot === 0 && p0.foeSlot === 1, 'perspective host maps slot0/self');
    ok(p1.localSlot === 1 && p1.localSide === 'enemy' && p1.selfSlot === 1 && p1.foeSlot === 0, 'perspective guest maps slot1/self');
    ok(renderSideFor(0, 0) === 'player' && renderSideFor(0, 1) === 'enemy', 'renderSide host');
    ok(renderSideFor(1, 1) === 'player' && renderSideFor(1, 0) === 'enemy', 'renderSide guest');
    ok(perspectiveFor(1).selfSlot === 1 && perspectiveFor(0).foeSlot === 1, 'perspective self/foe slots');

    const s = toLive(5, { hazards: false });
    s.ships[0].hull = 30;
    s.ships[1].hull = 31;
    s.ships[0].reloadPort = 1.25;
    s.ships[1].reloadStar = 2.5;
    s.ships[0].x = -10;
    s.ships[1].x = 20;
    const h0 = hudModel(s, 0);
    const h1 = hudModel(s, 1);
    ok(h0.self.slot === 0 && h0.self.label === 'You' && h0.foe.slot === 1 && h0.foe.label === 'Rival', 'HUD host labels self/foe');
    ok(h1.self.slot === 1 && h1.self.label === 'You' && h1.foe.slot === 0 && h1.foe.label === 'Rival', 'HUD guest labels self/foe');
    ok(h0.self.hull === 30 && h0.foe.hull === 31 && h1.self.hull === 31 && h1.foe.hull === 30, 'HUD hull swaps with perspective');
    ok(h0.self.lowHull === true && h0.foe.lowHull === false && h1.foe.lowHull === true && h1.self.lowHull === false, 'HUD lowHull is per slot');
    approx(h0.self.reloadPort, 1.25, 1e-12, 'HUD self reload port');
    approx(h0.foe.reloadStar, 2.5, 1e-12, 'HUD foe reload star');
    ok(h0.timeLeftMs === s.timeLeftMs && h0.outcome === null, 'HUD time/outcome');
    const deadShip = makePvp(5, { hazards: false });
    deadShip.ships[0].hull = 20;
    deadShip.ships[0].dead = true;
    ok(hudModel(deadShip, 0).self.lowHull === false && hudModel(deadShip, 0).self.dead === true, 'HUD dead ship is not low-hull');

    const rcRun = resultCopy(null, 0);
    ok(rcRun.kind === 'running' && rcRun.title === '', 'resultCopy running');
    const sunk0 = { winner: 0 as const, reason: 'sunk' as const, tick: 100 };
    const rcWin = resultCopy(sunk0, 0);
    const rcLose = resultCopy(sunk0, 1);
    ok(rcWin.kind === 'win' && rcWin.title === 'VICTORY' && rcWin.detail === 'RIVAL SHIP SUNK', 'resultCopy host sunk win copy');
    ok(rcLose.kind === 'lose' && rcLose.title === 'DEFEAT' && rcLose.detail === 'YOUR SHIP SANK', 'resultCopy guest sunk lose copy');
    const drawSunk = resultCopy({ winner: null, reason: 'sunk', tick: 100 }, 0);
    ok(drawSunk.kind === 'draw' && drawSunk.title === 'DRAW', 'resultCopy sunk draw');
    const drawTimeout = resultCopy({ winner: null, reason: 'timeout', tick: 100 }, 1);
    ok(drawTimeout.kind === 'draw' && drawTimeout.title === 'DRAW' && drawTimeout.detail === 'TIME EXPIRED', 'resultCopy timeout draw');
    const winTimeout = resultCopy({ winner: 1, reason: 'timeout', tick: 100 }, 1);
    const loseTimeout = resultCopy({ winner: 1, reason: 'timeout', tick: 100 }, 0);
    ok(winTimeout.kind === 'win' && winTimeout.title === 'VICTORY' && winTimeout.detail === 'TIME EXPIRED', 'resultCopy timeout win');
    ok(loseTimeout.kind === 'lose' && loseTimeout.title === 'DEFEAT' && loseTimeout.detail === 'TIME EXPIRED', 'resultCopy timeout lose');
    const surrender = resultCopy({ winner: 0, reason: 'surrender', tick: 100 }, 1);
    ok(surrender.kind === 'lose' && surrender.title === 'DEFEAT', 'resultCopy forfeit lose');

    const ra = toLive(1, { hazards: false });
    broadside(ra, 26);
    stepPvp(ra, [{ throttle: 0, rudder: 0, fire: 'tap' }, neutral], dt);
    ra.ships[0].hull = 75;
    ra.ships[1].hull = 50;
    ra.ships[0].reloadPort = 3.5;
    ra.ships[1].reloadStar = 4.5;
    const beforeState = JSON.stringify(ra);
    const r0 = toRenderDuel(ra, 0, 0.5);
    const r1 = toRenderDuel(ra, 1, 0.5);
    ok(JSON.stringify(ra) === beforeState, 'toRenderDuel never mutates sim state');
    ok(ra.ships[0].side === 'player' && ra.ships[1].side === 'enemy', 'toRenderDuel never swaps ShipState.side');
    ok(r0.player.side === 'player' && r0.player.hull === 75 && r0.player.x === ra.ships[0].x, 'render host player is slot0');
    ok(r0.enemy.side === 'enemy' && r0.enemy.hull === 50 && r0.enemy.x === ra.ships[1].x, 'render host enemy is slot1');
    ok(r1.player.side === 'player' && r1.player.hull === 50 && r1.player.x === ra.ships[1].x, 'render guest player is slot1');
    ok(r1.enemy.side === 'enemy' && r1.enemy.hull === 75 && r1.enemy.x === ra.ships[0].x, 'render guest enemy is slot0');
    approx(r0.player.reloadPort, 3.5, 1e-12, 'render host self reload');
    approx(r1.player.reloadStar, 4.5, 1e-12, 'render guest self reload');
    ok(r0.shells.length === 4 && r0.shells.every((sh) => sh.owner === 'player'), 'render host shell owners map to player');
    ok(r1.shells.length === 4 && r1.shells.every((sh) => sh.owner === 'enemy'), 'render guest shell owners map to enemy');
    ok(r0.player !== ra.ships[0] && r0.enemy !== ra.ships[1], 'toRenderDuel clones ships');
    ok(r0.reefs === ra.reefs && r0.ampScale === PVP_AMP_SCALE && r0.enemyFuse === -1, 'render adapter carries reefs/amp/fuse');
    ok(r0.outcome === null && r0.outcomeT === 0 && r1.outcome === null, 'render adapter running outcome');
    ok(r0.hand === STANDARD_PLAYER_HANDLING && r0.playerCasual === false && r0.grace === 0, 'render adapter PvP rules fields');
    approx(r0.t, ra.tick / 60, 1e-12, 'render adapter time from sim tick');
    approx(r0.runT, Math.max(0, ra.tick - 90) / 60, 1e-12, 'render adapter runT from live ticks');

    const outState = toLive(2, { hazards: false });
    ok(endPvp(outState, 0, 'sunk'), 'perspective outcome fixture slot0 win');
    const o0 = toRenderDuel(outState, 0, 1.25);
    const o1 = toRenderDuel(outState, 1, 1.25);
    ok(o0.outcome === 'win' && o1.outcome === 'lose', 'render outcome maps host win/guest lose');
    approx(o0.outcomeT, 1.25, 1e-12, 'render outcomeT passthrough');
    const outState1 = toLive(2, { hazards: false });
    ok(endPvp(outState1, 1, 'sunk'), 'perspective outcome fixture slot1 win');
    ok(toRenderDuel(outState1, 0, 0).outcome === 'lose' && toRenderDuel(outState1, 1, 0).outcome === 'win', 'render outcome maps slot1 win');
    const outDraw = toLive(2, { hazards: false });
    ok(endPvp(outDraw, null, 'sunk'), 'perspective outcome fixture draw');
    ok(toRenderDuel(outDraw, 0, 0).outcome !== null && toRenderDuel(outDraw, 1, 0).outcome !== null, 'render draw outcome non-null for both perspectives');
    ok(resultCopy(outDraw.outcome, 0).kind === 'draw' && resultCopy(outDraw.outcome, 1).kind === 'draw', 'draw persists in resultCopy both perspectives');

    const plainStateForZone = (): PvpState => {
      const z = toLive(1, { hazards: false });
      z.lightning.zones.push({ x: 7, z: 7, radius: 12, timer: 2, slot: 1 });
      return z;
    };
    const lit = makePvp(1);
    let litWarn = false;
    for (let i = 0; i < 900 && !litWarn; i++) {
      litWarn = stepPvp(lit, [neutral, neutral], dt).some((e) => e.t === 'lightningWarn');
    }
    ok(litWarn && lit.lightning.zones.length === 2, 'perspective lightning fixture has two zones');
    const lr0 = toRenderDuel(lit, 0, 0);
    const lr1 = toRenderDuel(lit, 1, 0);
    const lz0 = lr0.lightning.zone;
    const lz1 = lr1.lightning.zone;
    ok(lz0 !== null && lz0.target === 'player', 'render host primary zone targets local player');
    ok(lz1 !== null && lz1.target === 'player', 'render guest primary zone targets local player');
    approx(lz0?.x ?? NaN, 0, 1e-9, 'render host zone x');
    approx(lz0?.z ?? NaN, -55, 1e-9, 'render host zone z at self');
    approx(lz1?.x ?? NaN, 0, 1e-9, 'render guest zone x');
    approx(lz1?.z ?? NaN, 55, 1e-9, 'render guest zone z at self');
    const ex0 = extraRenderZones(lit, 0);
    const ex1 = extraRenderZones(lit, 1);
    ok(ex0.length === 1 && ex0[0]?.slot === 1 && ex1.length === 1 && ex1[0]?.slot === 0, 'extraRenderZones maps the foe zone per perspective');
    const lone = JSON.parse(JSON.stringify(plainStateForZone())) as PvpState;
    ok(lone.lightning.zones.length === 1 && lone.lightning.zones[0]?.slot === 1, 'lone foe zone fixture');
    const loneHost = toRenderDuel(lone, 0, 0);
    ok(loneHost.lightning.zone !== null && loneHost.lightning.zone.target === 'enemy' && loneHost.lightning.zone.x === 7, 'lone foe zone drawn once as host primary');
    ok(extraRenderZones(lone, 0).length === 0 && extraRenderZones(lone, 1).length === 0, 'lone foe zone is never duplicated as extra');
    const plain = toLive(1, { hazards: false });
    ok(toRenderDuel(plain, 0, 0).lightning.zone === null && extraRenderZones(plain, 0).length === 0, 'render no zone when idle');
  }

  // Purity static scan for O3 pure modules.
  {
    const root = new URL('../', import.meta.url);
    const files = ['src/sim/pvp.ts', 'src/sim/duelShared.ts', 'src/render/perspective.ts'];
    const forbidden = [
      /\bwindow\b/,
      /\bdocument\b/,
      /\blocalStorage\b/,
      /Date\.now/,
      /Math\.random/,
      /\bperformance\b/,
      /fetch\s*\(/,
      /from\s+['"][^'"]*\/net\//,
      /from\s+['"][^'"]*\/render\//,
      /from\s+['"]three['"]/,
      /\bconsole\./,
    ];
    for (const rel of files) {
      const text = readFileSync(new URL(rel, root), 'utf8');
      for (const re of forbidden) ok(!re.test(text), `O3 purity: ${rel} must not match ${re}`);
    }
    const pvpSrc = readFileSync(new URL('src/sim/pvp.ts', root), 'utf8');
    ok(pvpSrc.includes("'./duelShared.ts'") && !pvpSrc.includes('../net/'), 'O3 purity: pvp imports only sim leaves');
    const perspectiveSrc = readFileSync(new URL('src/render/perspective.ts', root), 'utf8');
    ok(!/from\s+['"]three['"]/.test(perspectiveSrc) && !/\bwindow\b|\bdocument\b/.test(perspectiveSrc), 'O3 purity: perspective has no three/DOM');
    const duelSharedSrc = readFileSync(new URL('src/sim/duelShared.ts', root), 'utf8');
    ok(!/fireBroadside|updateAi|makeDuel\b|updateHazards|updateShells|CINDER/.test(duelSharedSrc), 'O3 purity: duelShared keeps only leaf helpers');

    const quickMainSrc = readFileSync(new URL('src/quickMain.ts', root), 'utf8');
    const quickHtml = readFileSync(new URL('quick.html', root), 'utf8');
    const quickBootSrc = readFileSync(new URL('src/quickBoot.ts', root), 'utf8');
    const quickTransportSrc = readFileSync(new URL('src/quick/transport.ts', root), 'utf8');
    const quickViewSrc = readFileSync(new URL('src/quick/view.ts', root), 'utf8');
    const quickInputSrc = readFileSync(new URL('src/quick/input.ts', root), 'utf8');
    const quickCss = readFileSync(new URL('src/quick/quick.css', root), 'utf8');
    const quickConfig = readFileSync(new URL('vite.quick.config.ts', root), 'utf8');
    const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')) as { scripts?: Record<string, string>; dependencies?: Record<string, string> };
    ok(quickMainSrc.includes('/net/client.ts') && quickMainSrc.includes('/quick/transport.ts'), 'O4 quickMain wires net client + transport');
    ok(!/duelMain|duelBoot|selfcheck/.test(quickMainSrc), 'O4 quickMain does not import solo/boot/selfcheck');
    ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\s*\(|new Function|sendBeacon|XMLHttpRequest/.test(quickMainSrc + quickTransportSrc + quickViewSrc + quickInputSrc), 'O4 quick sources avoid unsafe DOM/network APIs');
    ok(quickMainSrc.includes('stepPvp') === false && quickMainSrc.includes('reduceSession(') && quickMainSrc.includes('toNetDebug('), 'O4 quickMain uses FSM + debug helper');
    ok(!/demoCheck|viewBtn|restartBtn|setPerspective|__quickDebug\s*=\s*\{[^}]*step/s.test(quickMainSrc), 'O4 quickMain has no harness demo/toggle/step hooks');
    ok(/galetide\.quick\.showRegion\.v1/.test(quickMainSrc) && !/localStorage\.setItem\([^)]*token/i.test(quickMainSrc), 'O4 localStorage stores only showRegion preference');
    ok(/encodeTokenProtocols\(creds\.token\)/.test(quickTransportSrc) && !/\?token=/.test(quickTransportSrc + quickMainSrc), 'O4 token only via WebSocket subprotocol');
    ok(/probeGeo\(\)/.test(quickTransportSrc) && /mode === 'on'/.test(quickTransportSrc), 'O4 geo preflight requires mode on');
    ok(/get isOpen|send\(obj/.test(quickTransportSrc) && /onclose/.test(quickTransportSrc), 'O4 room socket close handling');
    ok(quickMainSrc.includes('setDuelEnemyKind') === false && quickViewSrc.includes("setDuelEnemyKind('duel')") && quickViewSrc.includes('setDuelGhost(null)'), 'O4 view disables ghost/daily and sets duel enemy kind');
    ok(/applyWireEvents/.test(quickViewSrc) && !/predictLocalFire|skipSelfFired|localFireCueAt/.test(quickViewSrc) && /broadsideFx/.test(quickViewSrc) && /extraRenderZones/.test(quickViewSrc), 'Q4 view maps authoritative fired events without local prediction/skip');
    ok(/44px/.test(quickCss) && /safe-area-inset/.test(quickCss) && /prefers-reduced-motion/.test(quickCss), 'O4 quick CSS mobile/a11y rules');
    ok(/id="touch-controls"/.test(quickHtml) && /data-touch-control="fire"/.test(quickHtml) && /id="touch-controls"[^>]*hidden/.test(quickHtml), 'O4 quick html single local touch control set (solo touch parity)');
    ok(!/QUICK PVP HARNESS|demoCheck|viewBtn|restartBtn/.test(quickHtml), 'O4 quick html removed harness chrome');
    ok(/<script type="module" src="\/src\/quickBoot\.ts"><\/script>/.test(quickHtml) && /<link rel="stylesheet" href="\/src\/quick\/quick\.css"/.test(quickHtml) && !/https?:\/\//.test(quickHtml), 'O4 quick html loads only local boot/css, no external URLs');
    ok(quickHtml.includes('BROADSIDE QUICK MATCH') && quickHtml.includes('No accounts, chat or match history.') && /TRY AGAIN/.test(quickHtml), 'O4 preflight/error copy present');
    ok(quickHtml.includes('FIND NEW RIVAL') && quickHtml.includes('SAIL SOLO') && /LEAVE DUEL\?/.test(quickHtml), 'O4 result/leave copy present');
    ok(/webgl2Available/.test(quickBootSrc) && /import\('\.\/quickMain\.ts'\)/.test(quickBootSrc) && /redirectToFallback\('webgl2'\)/.test(quickBootSrc), 'O4 quickBoot gate + lazy main + fallback');
    ok(/quick:\s*`\$\{root\}quick\.html`/.test(quickConfig) && /emptyOutDir:\s*false/.test(quickConfig), 'O4 separate quick Vite build config');
    ok(pkg.scripts?.build?.includes('vite build --config vite.quick.config.ts') === true && typeof pkg.scripts?.['check:quick-smoke'] === 'string', 'O4 build chain + quick-smoke script');
    const dbgFn = quickMainSrc.slice(quickMainSrc.indexOf('function debugSnapshot('), quickMainSrc.indexOf('let hostAcc'));
    ok(/debugMode/.test(quickMainSrc) && /params\.get\('debug'\) === '1'/.test(quickMainSrc) && /__quickDebug[^}]*snapshot: \(\) => debugSnapshot\(\)/.test(quickMainSrc), 'O4 debug hook only behind ?debug=1 and exposes snapshot only');
    ok(dbgFn.length > 0 && !/creds|token|\bip\b|Authorization|location|url/i.test(dbgFn), 'O4 debugSnapshot references no creds/token/ip/url');
    ok(/Object\.freeze\(\{[^}]*snapshot: \(\) => debugSnapshot\(\)/.test(quickMainSrc), 'O4 debug hook object is frozen');
    ok(!/\bconsole\.(log|warn|error|info|debug)\s*\(/.test(quickMainSrc + quickTransportSrc + quickViewSrc + quickInputSrc + quickBootSrc), 'O4 quick sources have no console logging');
    const lsKeys = Array.from((quickMainSrc + quickTransportSrc + quickViewSrc).matchAll(/localStorage\.(?:getItem|setItem|removeItem)\(\s*'([^']+)'/g)).map((m) => m[1]);
    ok(lsKeys.length > 0 && lsKeys.every((k) => k === 'galetide.quick.showRegion.v1'), 'O4 localStorage only touches showRegion key');
    ok(!/bootErrorText\.textContent\s*=\s*`[^`]*\$\{/.test(quickMainSrc), 'O4 boot error copy is static (no error interpolation)');
    const dbgMet = quickMainSrc.slice(quickMainSrc.indexOf('function debugMetrics('), quickMainSrc.indexOf('function debugSnapshot('));
    ok(['queueMs', 'rttMs', 'tick', 'snapAgeMs', 'inputs', 'drops'].every((k) => dbgMet.includes(k + ':')) && !/creds|token|\bip\b|Authorization/i.test(dbgMet), 'O4 debugMetrics returns whitelisted numeric fields only');
    ok(!!pkg.dependencies && Object.keys(pkg.dependencies).length === 1 && pkg.dependencies.three === '0.187.0', 'O4 no new dependencies');
    const viteCfg = readFileSync(new URL('vite.config.ts', root), 'utf8');
    ok(!/quick/i.test(viteCfg), 'O4 solo vite.config.ts unchanged (no quick entry)');
    for (const page of ['duel.html', 'run.html']) {
      const pageSrc = readFileSync(new URL(page, root), 'utf8');
      ok(!/quick\.html|quickMain|\/quick\b/.test(pageSrc), `O4 ${page} does not expose quick by default`);
    }
    {
      const menuSrc = readFileSync(new URL('index.html', root), 'utf8');
      ok(!/quick\.html|quickMain|assets\/quick/.test(menuSrc) && (menuSrc.match(/\/quick\b/g) ?? []).length === 1, 'Q2 menu: index exposes only the /quick card link, no quick bundles');
    }
    // O5: mobile.html keeps the fallback whitelist only (single /quick token on the whitelist line, no link/exposure).
    const mobileSrc = readFileSync(new URL('mobile.html', root), 'utf8');
    const mobileQuickLines = mobileSrc.split('\n').filter((line) => /\/quick\b/.test(line));
    ok(!/quick\.html|quickMain/.test(mobileSrc) && mobileQuickLines.length === 1 && /path === '\/quick'/.test(mobileQuickLines[0]) && !/href|src=|window\.location|location\.href/.test(mobileQuickLines[0]), 'O5 mobile.html only whitelists /quick retry target');
  }
}

// ---------- O5: hardening, a11y, audio/quality, CSP, docs static audit ----------
{
  const root = new URL('../', import.meta.url);
  const read = (rel: string): string => readFileSync(new URL(rel, root), 'utf8');
  const quickHtml = read('quick.html');
  const quickCss = read('src/quick/quick.css');
  const quickMain = read('src/quickMain.ts');
  const quickView = read('src/quick/view.ts');
  const quickInput = read('src/quick/input.ts');
  const quickCopy = read('src/quick/copy.ts');
  const transport = read('src/quick/transport.ts');
  const headers = read('public/_headers');
  const wrangler = read('workers/net/wrangler.toml');
  const readme = read('README.md');
  const pkg = JSON.parse(read('package.json')) as { scripts?: Record<string, string> };

  // CSP scoped to /quick + /quick.html
  const cspLines = headers.split('\n').filter((l) => l.includes('Content-Security-Policy:'));
  ok(cspLines.length === 2 && headers.includes('/quick\n') && headers.includes('/quick.html\n'), 'O5 headers: CSP scoped to /quick and /quick.html only');
  for (const line of cspLines) {
    ok(/default-src 'self'/.test(line) && /script-src 'self'/.test(line) && /style-src 'self'/.test(line), 'O5 headers: strict default/script/style');
    ok(/object-src 'none'/.test(line) && /frame-ancestors 'none'/.test(line) && /worker-src 'none'/.test(line) && /base-uri 'self'/.test(line) && /form-action 'none'/.test(line), 'O5 headers: CSP lockdown directives');
    ok(/connect-src 'self'/.test(line) && !/unsafe-inline|unsafe-eval/.test(line), 'O5 headers: connect-src self and no unsafe directives');
  }
  ok(headers.includes('X-Frame-Options: DENY') && headers.includes('X-Content-Type-Options: nosniff') && headers.includes('Referrer-Policy: strict-origin-when-cross-origin'), 'O5 headers: global security headers kept');
  const injected = buildHeadersText(headers, 'https://galetide-net.felixpham-ai.workers.dev');
  ok(injected.includes("connect-src 'self' wss://galetide-net.felixpham-ai.workers.dev https://galetide-net.felixpham-ai.workers.dev; manifest-src"), 'O5 headers: buildHeaders injects worker http+ws origins');
  ok(buildHeadersText(headers, undefined) === headers, 'O5 headers: unset VITE_NET_BASE keeps same-origin CSP');
  const trailing = buildHeadersText("/*\n  Content-Security-Policy: default-src 'self'; connect-src 'self' https://static.example; img-src 'self'", 'https://net.example.workers.dev');
  ok(trailing.includes("connect-src 'self' wss://net.example.workers.dev https://net.example.workers.dev https://static.example; img-src 'self'"), 'O5 headers: buildHeaders keeps existing connect-src sources');
  ok(/invalid VITE_NET_BASE/.test(read('scripts/buildHeaders.ts')), 'O5 headers: buildHeaders fails closed on invalid VITE_NET_BASE');
  ok(netOrigins('http://127.0.0.1:8787').join(',') === 'ws://127.0.0.1:8787,http://127.0.0.1:8787', 'O5 headers: local http worker maps to ws+http');
  ok(netOrigins('javascript:alert(1)').length === 0 && netOrigins('not a url').length === 0, 'O5 headers: invalid base yields no origins');
  ok(pkg.scripts?.build?.includes('scripts/buildHeaders.ts') === true, 'O5 build chain runs buildHeaders');
  ok(!/\sstyle=/.test(quickHtml) && !/<style/.test(quickHtml) && !/\son[a-z]+\s*=/.test(quickHtml), 'O5 quick.html stays clean for strict CSP');

  // A11y/copy/help/privacy
  ok(quickHtml.includes('aria-describedby="qmErrorText"'), 'O5 a11y: error dialog describedby');
  ok(/id="qmSelfBlock"[^>]*role="group"/.test(quickHtml) && /id="qmFoeBlock"[^>]*role="group"/.test(quickHtml) && /aria-label="Your ship"/.test(quickHtml) && /aria-label="Rival ship"/.test(quickHtml), 'O5 a11y: ship HUD groups');
  ok(/id="quickCanvas"[^>]*role="img"/.test(quickHtml), 'O5 a11y: canvas role img + label');
  ok(/id="qmToast"[^>]*role="status"[^>]*aria-live="polite"/.test(quickHtml) && !/id="qmToast"[^>]*aria-hidden/.test(quickHtml) && /id="qmSrStatus"[^>]*role="status"/.test(quickHtml), 'Q4 a11y: toast live status + sr status for non-toast announces');
  ok(quickHtml.includes('<details id="qmHelp"') && quickHtml.includes('<summary>Help &amp; controls</summary>'), 'O5 help: accessible details reference');
  ok(quickHtml.includes('Leaving, hiding or locking before the start cancels the match; once racing, leaving, hiding or locking concedes the duel.'), 'O5/Q6 help: pre-match cancel vs racing concede warning');
  ok(quickHtml.includes('W/S or Up/Down throttle') && quickHtml.includes('hold 0.45s, release for double-shot') && quickHtml.includes('tap FIRE, hold 0.45s and release for a double-shot') && quickHtml.includes('Rotate to landscape to play'), 'O5 help: desktop + touch controls reference (solo parity)');
  ok(quickHtml.includes('Rivals still receive your approximate region'), 'O5 region: honest local-only notice');
  ok(quickHtml.includes('No accounts, chat or match history.') && /no analytics or ads/.test(quickHtml) && /no IP, token or payload logs/i.test(quickHtml), 'O5 privacy: notice wording');
  ok(quickHtml.includes('SHOW MY REGION ON SCREEN') || quickMain.includes('SHOW MY REGION ON SCREEN'), 'O5 region: local-only toggle label');
  ok(quickMain.includes("'HIDE MY REGION ON SCREEN'") && quickMain.includes("'SHOW MY REGION ON SCREEN'"), 'O5 region: toggle labels wired');
  ok(/const modal = name !== null;/.test(quickMain), 'O5 a11y: countdown is modal/inert');
  ok(/lastFocusOutside/.test(quickMain) && /heading\.focus\(\)/.test(quickMain) && /removeEventListener\('change', this\.applyComfort\)/.test(quickView), 'O5 a11y: focus restore + view listener cleanup');
  ok(/const first = focusables\[0\]/.test(quickMain) && /activeFocusable/.test(quickMain), 'O5 a11y: focus trap containment');
  ok(quickMain.includes('errorPanelTitle') && quickMain.includes('errorRetryLabel') && quickCopy.includes("'CONNECTION FAILED'"), 'O5 copy: timeout error panel uses pure helper');
  ok(/RIVAL DISCONNECTED/.test(quickCopy) && /YOU WERE IDLE/.test(quickCopy) && /RIVAL WENT IDLE/.test(quickCopy) && /'SURRENDER'/.test(quickCopy), 'O5 copy: result reasons mapped for win/lose/draw');
  ok(quickMain.includes('PEER_IDLE_TEXT') && quickMain.includes('announceOnce') && /resetAnnounce\(\)/.test(quickMain), 'O5 copy: single announce channel');
  ok(/result\|\$\{fsm\.attemptId\}/.test(quickMain), 'O5 copy: result announced once per attempt');
  ok(quickCss.includes('.qm-btn:disabled') && !/\.qm-btn:disabled \{ opacity: 0\.55/.test(quickCss) && /box-shadow: inset 0 0 0 1px #9ff3ff/.test(quickCss), 'O5 a11y: disabled contrast + non-color pressed cue');
  ok(/prefers-reduced-motion: reduce[\s\S]*transition: none/.test(quickCss), 'O5 a11y: reduced-motion CSS expanded');

  // Input keyboard/AT + cleanup
  ok(/AbortController/.test(quickInput) && /touchAbort\?\.abort\(\)/.test(quickInput), 'O5 input: rebind/destroy aborts listeners');
  ok(/isTextEntryTarget/.test(quickInput) && /isControlTarget/.test(quickInput) && /activation/.test(quickInput), 'O5 input: global keys guard text entry/control activation');
  ok(/preventCtx/.test(quickInput) && /addEventListener\('click'/.test(quickInput) && /touch\.release\(/.test(quickInput) && /queueShot\(released\.durationMs\)/.test(quickInput), 'O5 input: touch buttons prevent click/contextmenu, release queues tap/double');
  ok(/addEventListener\('keydown'/.test(quickInput) && /const activation = e\.code === 'Space' \|\| e\.code === 'Enter' \|\| e\.key === ' ' \|\| e\.key === 'Enter'/.test(quickInput) && /startExternalFire\('key'/.test(quickInput), 'O5 input: hold controls keyboard support + activation guard');

  // Lifecycle
  ok(quickMain.includes('BLUR_AWAY_GRACE_MS = 3000') && quickMain.includes('armAwayGrace') && quickMain.includes("'portrait'") && quickMain.includes('awayConcede'), 'O5 lifecycle: shared away grace + portrait + concede');
  ok(quickMain.includes("addEventListener('blur'") && quickMain.includes("addEventListener('focus'") && quickMain.includes("addEventListener('pageshow'") && quickMain.includes("addEventListener('offline'") && quickMain.includes("addEventListener('online'"), 'O5 lifecycle: blur/focus/pageshow/offline/online handlers');
  ok(/if \(away \|\| document\.hidden\) return;/.test(quickMain) && /\|\| away \|\| document\.hidden\)/.test(quickMain), 'O5 lifecycle: host stepping gated when hidden/away');
  ok(quickMain.includes('wakeLock') && /navigator as Navigator & \{ wakeLock/.test(quickMain), 'O5 lifecycle: guarded wake lock');
  ok(quickMain.includes('function syncPill') && !/pill\.textContent = 'Live via relay'/.test(quickMain), 'O5 lifecycle: single pill sync (no blind online live text)');
  ok(/pendingPing = null;\s*lastPingSentAt = 0;/.test(quickMain) && /gen: t\.gen/.test(quickMain), 'O5 lifecycle: reconcile deadlines with gen + clear pending ping');
  ok(quickMain.includes('pagehide') && /bestEffortBye\(\)/.test(quickMain), 'O5 lifecycle: pagehide/offline best-effort bye');
  ok(/window\.addEventListener\('blur'/.test(quickMain) && !/match continues/.test(quickMain), 'O5 lifecycle: no old hidden-match-continues copy');

  // Audio/quality/reduced motion
  ok(/import \{ GameAudio \} from '\.\/audio\.ts'/.test(quickMain) && /const audio = new GameAudio\(\)/.test(quickMain), 'O5 audio: single GameAudio singleton');
  ok(/findBtn\.addEventListener\('click', \(\) => \{\s*(?:if \([^\n]*\) return;\s*)?startAudio\(\);/.test(quickMain) && /function startAudio/.test(quickMain), 'O5 audio: start inside FIND RIVAL gesture');
  ok(/audio\.setHidden\(true\)/.test(quickMain) && /audio\.sync\(\)/.test(quickMain) && /audio\.suspend\(\)/.test(quickMain) && /audio\.dispose\(\)/.test(quickMain), 'O5 audio: visibility lifecycle hooks');
  ok(/audio\.sinking\(/.test(quickMain) && /audio\.stinger\(/.test(quickMain), 'O5 audio: outcome cues');
  ok(/setAudio\(/.test(quickMain) && /audio\?\.cannon\(/.test(quickView) && /audio\?\.hitWood\(/.test(quickView) && /audio\?\.splash\(/.test(quickView) && /audio\?\.reefHit\(/.test(quickView) && /audio\?\.lightningWarn\(/.test(quickView) && /audio\?\.lightningStrike\(/.test(quickView), 'O5 audio: existing cue map wired without new cues');
  ok(/DUEL_QUALITY_KEY/.test(quickView) && /DUEL_MOTION_KEY/.test(quickView) && /bootQuality\(/.test(quickView) && /setDuelQuality\(tier\)/.test(quickView), 'O5 quality: read-only solo tier + setDuelQuality');
  ok(/setDuelComfort\(reduced, reduced \? 0 : 1\)/.test(quickView) && /effectiveReduceMotion\(/.test(quickView), 'O5 motion: effective reduce motion + shakeScale 0');
  ok(/localStorage\.getItem\(key\)/.test(quickView) && !/localStorage\.(setItem|removeItem)/.test(quickView), 'O5 quality: solo prefs read-only (never written by quick)');
  ok(!/new AudioContext/.test(quickMain + quickView + transport), 'O5 audio: no second AudioContext outside GameAudio');

  // MN1/Q5 Quick UI/input parity: solo touch layout, orientation, framing, read-only audio.
  {
    const scene = read('src/render/scene.ts');
    const readmeNow = read('README.md');
    ok(/id="touch-controls"/.test(quickHtml) && /id="touch-throttle"/.test(quickHtml) && /class="touch-left"/.test(quickHtml) && /class="touch-right"/.test(quickHtml) && /id="touch-casual-controls"/.test(quickHtml), 'MN1/Q5 html: solo touch layout left throttle/steer + right boost/brake/fire');
    ok(['throttle', 'steer-left', 'steer-right', 'boost', 'brake', 'fire'].every((c) => quickHtml.includes(`data-touch-control="${c}"`)) && /id="touch-controls"[^>]*aria-hidden="true"[^>]*hidden/.test(quickHtml), 'MN1/Q5 html: six solo touch controls + hidden/aria-hidden by default');
    ok(['BOOST', 'BRAKE', 'FIRE', 'THROTTLE', '◀', '▶'].every((t) => quickHtml.includes(t)) && /aria-label="Steer left"/.test(quickHtml) && /aria-label="Steer right"/.test(quickHtml) && /aria-label="Fire"/.test(quickHtml) && !/Slow or cut throttle|Double shot/.test(quickHtml), 'MN1/Q5 html: solo touch labels + aria labels, no SLOW/DOUBLE buttons');
    ok(/id="qmHint"/.test(quickHtml) && /class="qm-help-kb"/.test(quickHtml) && /class="qm-help-touch"/.test(quickHtml) && /id="qmRotateNote"/.test(quickHtml) && /id="qmRotate"/.test(quickHtml), 'MN1 html: hint + device help split + rotate note/overlay');
    ok((quickHtml.match(/data-qm-start/g) || []).length === 1, 'Q5 html: single preflight match-entry link (SAIL SOLO) gated');
    ok(/\.touch-controls\[hidden\][\s\S]{0,80}body:not\(\.touch-input\) \.touch-controls/.test(quickCss), 'MN1/Q5 css: desktop/hidden hides touch controls');
    ok(/\.touch-left\s*\{/.test(quickCss) && /\.touch-right\s*\{[^}]*gap:\s*8px/.test(quickCss) && /\.touch-btn\s*\{[^}]*min-height:\s*56px/.test(quickCss) && /\.touch-casual-controls\s*\{[^}]*gap:\s*8px/.test(quickCss) && /\.touch-fire-btn\s*\{[^}]*width:\s*88px[^}]*height:\s*88px/.test(quickCss), 'MN1/Q5 css: solo touch clusters + >=56px controls + 88px round fire');
    ok(/body\.touch-input \.duel-controls\s*\{[^}]*display:\s*none/.test(quickCss) && /body\.touch-input \.qm-help-kb/.test(quickCss) && /body:not\(\.touch-input\) \.qm-help-touch/.test(quickCss) && /\.qm-rotate-note/.test(quickCss), 'MN1 css: device-aware help/hint + rotate note');
    ok(/isTextEntryTarget/.test(quickInput) && /isControlTarget/.test(quickInput) && /new TouchControls\(\)/.test(quickInput) && /fireHoldState\(/.test(quickInput) && /debugState\(/.test(quickInput) && /cameraAxes\(/.test(quickInput), 'MN1/Q5 input: guard helpers + TouchControls state + debug/camera state');
    ok(/isTouchPortrait/.test(quickMain) && /orientationchange/.test(quickMain) && /armAwayGrace/.test(quickMain) && /rotateActive/.test(quickMain) && !/portraitTimer/.test(quickMain), 'MN1 orientation: single shared timer + portrait gate');
    ok(/maxDuelAspect/.test(scene) && /getDuelFramingInfo/.test(scene) && /clampDuelFov/.test(scene) && /QUICK_MAX_DUEL_ASPECT\s*=\s*1\.84/.test(quickView) && /maxDuelAspect:\s*QUICK_MAX_DUEL_ASPECT/.test(quickView) && /debugFraming/.test(quickView), 'MN1 framing: default-off opt-in + actual metrics');
    ok(/DUEL_SOUND_KEY/.test(quickView) && /DUEL_MUTE_KEY/.test(quickView) && /parseSoundVolume/.test(quickView) && /parseMuted/.test(quickView) && /readQuickAudioPrefs/.test(quickView), 'MN1 audio: solo sound/mute read-only helper');
    ok(/readQuickAudioPrefs/.test(quickMain) && /audio\.setVolume\(/.test(quickMain) && /audio\.setMuted\(/.test(quickMain) && /audioVolume:/.test(quickMain) && /audioMuted:/.test(quickMain) && /addEventListener\('storage'/.test(quickMain), 'MN1 audio: prefs applied + live storage + debug fields');
    ok(/input:\s*(?:input\.debugState\(\)|\{)/.test(quickMain) && /framing:/.test(quickMain) && /__quickDebug[^}]*snapshot: \(\) => debugSnapshot\(\)/.test(quickMain), 'MN1 debug: additive input/framing/audio snapshot only');
    ok(/hold 0\.45 s/.test(readmeNow) && /BOOST \/ BRAKE/.test(readmeNow) && /Rotate to landscape/.test(readmeNow) && !/hold L \/ FWD \/ R/.test(readmeNow), 'MN1/Q5 README: Quick controls updated');
    ok(/quality, motion, sound and mute preferences read-only/i.test(readmeNow) && /control-scheme \(`galetide\.duel\.casual\.v1`\) preferences without writing/.test(readmeNow) && /__quickDebug/.test(readmeNow), 'MN1/Q5 README: solo prefs read-only (incl. casual) + debug hook documented');
    ok(/isControlTarget/.test(quickInput) && /'button, a\[href\], summary, \[role="button"\], input, select, textarea'/.test(quickInput) && /querySelector<HTMLElement>\('#touch-controls'\)/.test(quickInput) && /querySelector<HTMLElement>\('#quickCanvas'\)/.test(quickInput) && /'contextmenu'/.test(quickInput) && /pointercancel/.test(quickInput) && /lostpointercapture/.test(quickInput), 'MN1/Q5 input: non-text controls + touch cluster/canvas contextmenu + cancel/lostcapture');
    ok(/keydown[\s\S]{0,200}isTouchPortrait\(\)[\s\S]{0,80}preventDefault/.test(quickMain) && /coarseQuery\.addEventListener\('change', onPointerMediaChange\)/.test(quickMain) && /fineQuery\.addEventListener\('change', onPointerMediaChange\)/.test(quickMain) && /summary, input, select, textarea/.test(quickMain) && /wakeLockEpoch/.test(quickMain) && /addEventListener\('focus'[\s\S]{0,600}input\.clear\(\)/.test(quickMain), 'MN1/Q5 lifecycle: portrait link keydown, coarse/fine clear, summary tab, wake-lock epoch, focus portrait clear');
    ok(/reason !== 'portrait' \|\| awayReason === 'portrait'/.test(quickMain) && /framing: fsm\.phase === 'racing'/.test(quickMain), 'MN1 orientation/debug: portrait grace takeover + framing null outside racing');
    const quickPrefCalls = Array.from(quickView.matchAll(/readSoloPref\(([^)]+)\)/g)).map((m) => m[1].trim()).filter((k) => !k.includes(':'));
    ok(quickPrefCalls.length >= 4 && quickPrefCalls.every((k) => ['DUEL_QUALITY_KEY', 'DUEL_MOTION_KEY', 'DUEL_SOUND_KEY', 'DUEL_MUTE_KEY'].includes(k)) && !/sessionStorage|localStorage\.(?:clear|removeItem|setItem)/.test(quickView), 'MN1 audio: solo prefs read-only + allowlisted keys only');
    ok(!/sessionStorage|localStorage\.(?:clear|removeItem)/.test(quickMain) && !/sessionStorage/.test(quickInput), 'MN1 storage: no remove/clear/sessionStorage in quick');
  }
  // Worker logging/obs config
  ok(/\[observability\]/.test(wrangler) && /\[observability\.logs\]/.test(wrangler) && /invocation_logs = false/.test(wrangler) && /head_sampling_rate = 0\.1/.test(wrangler), 'O5 worker: observability without invocation logs');
  ok(/QUICK_MATCH_MODE = "stop"/.test(wrangler), 'O5 worker: committed mode stays stop');
  const workerHttp = read('workers/net/src/http.ts');
  ok(/Connection/.test(workerHttp) && /Sec-WebSocket-Version/.test(workerHttp) && /origin === 'null'/.test(workerHttp) && /u\.origin === entry/.test(workerHttp), 'O5 worker: upgrade Connection/version + Origin null + ALLOWED_ORIGINS validation');
  ok(/headers\.get\('Connection'\)/.test(workerHttp) && /=== 'upgrade'/.test(workerHttp) && /Sec-WebSocket-Version'\)\?\.trim\(\) === '13'/.test(workerHttp), 'O5 worker: upgrade requires Connection upgrade + version 13');
  ok(/logEvent\('queue'/.test(read('workers/net/src/lobby.ts')) && /logEvent\('match'/.test(read('workers/net/src/lobby.ts')) && /logEvent\('finish'/.test(read('workers/net/src/relay.ts')) && /logEvent\('error'/.test(read('workers/net/src/relay.ts')), 'O5 worker: obs insert points');

  // README / privacy / ops
  ok(readme.includes('### Broadside Quick Match (`/quick`)'), 'Q2 README: quick section');
  ok(/no IP address, token, header or payload is logged/i.test(readme) && /7-day retention/.test(readme) && /wrangler tail/.test(readme), 'O5 README: privacy + log retention + tail ban');
  ok(/Kill switch/.test(readme) && /QUICK_MATCH_MODE/.test(readme) && /100k requests\/day/.test(readme) && /10%/.test(readme), 'O5 README: quota + ops + kill switch');
  ok(/VITE_NET_BASE/.test(readme) && /check:quick-smoke/.test(readme) && /only with explicit owner approval/.test(readme), 'O5 README: dev commands + deploy boundary');
  ok(/Rivals? still receive|rival still receives/i.test(readme) && /toggle only hides it on your screen/.test(readme), 'O5 README: region Option B honesty');
  ok(/Main Menu[\s\S]{0,160}Quick Match/i.test(readme) && !/unlisted/i.test(readme), 'Q2 README: Quick Match card linked from Main Menu, no unlisted policy');
  ok(/VITE_NET_BASE=https:\/\/galetide-net\.felixpham-ai\.workers\.dev npm run build/.test(readme) && /plain `npm run build` without `VITE_NET_BASE`/.test(readme), 'Q2 README: production deploy injects Worker origins into /quick CSP');
  ok(!/no backend, no accounts/.test(readme), 'O5 README: no false no-backend claim');

  // No console outside obs.ts in workers/net
  const workerDir = new URL('workers/net/src/', root);
  for (const entry of readdirSync(workerDir, { withFileTypes: true })) {
    if (!entry.name.endsWith('.ts') || entry.name === 'obs.ts') continue;
    ok(!/console\./.test(readFileSync(new URL(entry.name, workerDir), 'utf8')), `O5 worker: ${entry.name} no console`);
  }
  ok(/console\.log/.test(read('workers/net/src/obs.ts')), 'O5 worker: obs.ts owns console.log');
}


// --- MN0 landing menu, unified settings & MAIN MENU links ---
{
  const read = (rel: string): string => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
  const indexHtml = read('index.html');
  const menuMain = read('src/menuMain.ts');
  const menuCss = read('src/menu.css');
  const duelHtml = read('duel.html');
  const runHtml = read('run.html');
  const quickHtml = read('quick.html');
  const notFoundHtml = read('public/404.html');
  const manifestText = read('public/manifest.webmanifest');
  const postfx = read('src/render/postfx.ts');
  const postfxSupport = read('src/sim/postfxSupport.ts');
  const stylesCss = read('src/styles.css');
  const readme = read('README.md');

  ok(!indexHtml.includes('http-equiv="refresh"') && !/location\.replace\(/.test(indexHtml), 'MN0 menu: index has no redirect');
  ok(/<link\b(?=[^>]*\brel=["']canonical["'])(?=[^>]*\bhref=["']\/["'])[^>]*>/i.test(indexHtml) && /<title>[^<]*GALETIDE[^<]*<\/title>/.test(indexHtml), 'MN0 menu: canonical / and title');
  {
    const scriptTags = [...indexHtml.matchAll(/<script\b([^>]*)>/gi)];
    ok(
      scriptTags.length === 1 &&
        /\btype="module"/.test(scriptTags[0]?.[1] ?? '') &&
        /\bsrc="\/src\/menuMain\.ts"/.test(scriptTags[0]?.[1] ?? ''),
      'MN0 menu: single external module script',
    );
  }
  ok(!/<style\b/i.test(indexHtml) && !/\sstyle=/.test(indexHtml) && !/\son[a-z]+\s*=/.test(indexHtml), 'MN0 menu: no inline style or handlers');
  ok(indexHtml.includes('id="menu-duel-link"') && indexHtml.includes('href="/duel"') && indexHtml.includes('BROADSIDE DUEL') && indexHtml.includes('PLAY DUEL'), 'MN0 menu: Duel card link');
  {
    const start = indexHtml.indexOf('<a id="menu-quick-card"');
    const end = indexHtml.indexOf('</a>', start);
    const card = start >= 0 && end > start ? indexHtml.slice(start, end + 4) : '';
    ok(
      card.length > 0 &&
        card.includes('href="/quick"') &&
        card.includes('class="menu-card menu-card-primary"') &&
        card.includes('1v1 ONLINE') &&
        card.includes('QUICK MATCH') &&
        card.includes('Race a stranger online — no accounts, no chat.') &&
        card.includes('PLAY QUICK MATCH') &&
        card.includes('id="menu-quick-title"') &&
        card.includes('id="menu-quick-desc"') &&
        !/COMING SOON|Not open yet|aria-disabled|menu-card-locked|menu-badge/i.test(card),
      'Q2 menu: Quick Match card is a live link to /quick',
    );
  }
  {
    const start = indexHtml.indexOf('<details id="menu-more"');
    const end = indexHtml.indexOf('</details>', start);
    const more = start >= 0 && end > start ? indexHtml.slice(start, end + 10) : '';
    ok(
      start >= 0 &&
        !/<details id="menu-more"[^>]*\bopen\b/.test(indexHtml) &&
        /<details id="menu-more"[^>]*>\s*<summary>More ways to play<\/summary>/.test(indexHtml) &&
        more.includes('id="menu-run-link"') &&
        more.includes('href="/run"') &&
        more.includes('STORM RUN') &&
        more.includes('START STORM RUN'),
      'MN0 menu: More ways native details closed by default with Storm Run link',
    );
  }
  ok(
    indexHtml.includes('id="menu-settings-btn"') &&
      indexHtml.includes('aria-label="Settings"') &&
      indexHtml.includes('aria-haspopup="dialog"') &&
      indexHtml.includes('aria-controls="menu-settings"'),
    'MN0 menu: gear Settings button wired',
  );
  ok(
    indexHtml.includes('No accounts · No ads · No tracking') &&
      indexHtml.includes('id="menu-privacy-btn"') &&
      indexHtml.includes('>Privacy</button>'),
    'MN0 menu: footer trust line + Privacy opener',
  );
  ok(
    indexHtml.includes('<dialog id="menu-settings"') &&
      indexHtml.includes('aria-labelledby="menu-settings-title"') &&
      indexHtml.includes('aria-modal="true"') &&
      indexHtml.includes('id="menu-settings-title"') &&
      indexHtml.includes('id="menu-settings-close"') &&
      indexHtml.includes('id="menu-settings-done"'),
    'MN0 settings: native dialog + close/done controls',
  );
  {
    const sound = indexHtml.indexOf('id="menu-sound-title"');
    const display = indexHtml.indexOf('id="menu-display-title"');
    const controls = indexHtml.indexOf('id="menu-controls-title"');
    const privacy = indexHtml.indexOf('id="menu-privacy-title"');
    ok(sound > 0 && sound < display && display < controls && controls < privacy, 'MN0 settings: section order Sound→Display→Controls→Privacy');
  }
  ok(
    /<input\s+id="menu-sound-range"[^>]*type="range"[^>]*min="0"[^>]*max="100"[^>]*step="5"[^>]*value="55"/.test(indexHtml) &&
      indexHtml.includes('id="menu-sound-value"') &&
      indexHtml.includes('id="menu-sound-mute"') &&
      indexHtml.includes('aria-label="Sound volume"') &&
      indexHtml.includes('aria-label="Mute sound"'),
    'MN0 settings: sound volume slider + mute control defaults',
  );
  for (const [group, label, ids, labels] of [
    ['quality', 'Quality', ['auto', 'high', 'medium', 'low'], ['AUTO', 'HIGH', 'MED', 'LOW']],
    ['motion', 'Motion', ['auto', 'reduce', 'full'], ['AUTO', 'REDUCE', 'FULL']],
    ['shake', 'Shake', ['off', 'low', 'full'], ['OFF', 'LOW', 'FULL']],
  ] as const) {
    ok(
      indexHtml.includes(`aria-labelledby="menu-${group}-label"`) &&
        indexHtml.includes(`id="menu-${group}-label">${label.toUpperCase()}</span>`) &&
        ids.every((id, i) => indexHtml.includes(`id="menu-${group}-${id}"`) && indexHtml.includes(`>${labels[i]}</button>`)),
      `MN0 settings: ${label} segmented options`,
    );
  }
  ok(
    indexHtml.includes('data-scheme="keyboard"') &&
      indexHtml.includes('data-scheme="touch"') &&
      indexHtml.includes('W/S or ↑/↓') &&
      indexHtml.includes('STEER') &&
      indexHtml.includes('Quick Match: W/S throttle · A/D steer · SPACE / F / click fire (hold 0.45s, release = double-shot) · C camera · Esc/Leave concede (no pause). Touch: hold ◀/▶, drag THROTTLE (Standard) or hold BOOST/BRAKE (Casual), tap FIRE, hold 0.45s, release for a double-shot, CAM/⟲, LEAVE; landscape only. Leaving, hiding the tab or locking the screen concedes the duel.') &&
      !/Quick Match controls will be listed here when it opens/.test(indexHtml),
    'Q2 settings: Controls reference keyboard/touch + Quick note',
  );
  ok(
    /No accounts, no ads, no analytics\./.test(indexHtml) &&
      indexHtml.includes('relayed by Cloudflare') &&
      indexHtml.includes('approximate country/region'),
    'MN0 settings: Privacy copy',
  );
  ok((indexHtml.match(/\/quick\b/g) ?? []).length === 1 && /<a\b[^>]*id="menu-quick-card"[^>]*href="\/quick"/.test(indexHtml), 'Q2 menu: index.html exposes /quick only via the Quick Match card');
  for (const [name, src] of [
    ['src/menuMain.ts', menuMain],
    ['src/menu.css', menuCss],
    ['duel.html', duelHtml],
    ['run.html', runHtml],
    ['public/404.html', notFoundHtml],
    ['public/manifest.webmanifest', manifestText],
  ] as const) {
    ok(!/\/quick\b/.test(src), `Q2 listed: ${name} does not expose /quick`);
  }
  ok(/### Broadside Quick Match \(`\/quick`\)/.test(readme) && /Main Menu[\s\S]{0,160}Quick Match/i.test(readme) && !/unlisted/i.test(readme), 'Q2 README: Quick Match listed from Main Menu, no unlisted policy');
  for (const [name, src] of [
    ['index.html', indexHtml],
    ['src/menuMain.ts', menuMain],
    ['src/menu.css', menuCss],
  ] as const) {
    ok(
      !/(?:src|href)\s*=\s*["']https?:\/\//i.test(src) &&
        !/url\(\s*["']?https?:\/\//i.test(src) &&
        !/(?:src|href)\s*=\s*["']\/\//i.test(src) &&
        !/url\(\s*["']?\/\//i.test(src) &&
        !/@import\s+(?:url\()?["']?\/\//i.test(src) &&
        !/https?:\/\/[^\s'"`]+/.test(name === 'index.html' ? src.replace(/href="data:[^"]*"/g, '') : src),
      `MN0 assets: ${name} has no external URLs`,
    );
  }
  {
    const menuImports = [...menuMain.matchAll(/from ['"]([^'"]+)['"]/g)].map((m) => m[1]);
    const allowedImports = new Set(['./sim/duelSettings.ts', './sim/postfxSupport.ts', './net/statsCore.ts']);
    ok(
      /import ['"]\.\/menu\.css['"]/.test(menuMain) &&
        menuImports.length === allowedImports.size &&
        menuImports.every((spec) => allowedImports.has(spec ?? '')) &&
        !/deviceGate/.test(menuMain) &&
        !/\b(?:THREE|GameView|WebGLRenderer)\b/.test(menuMain),
      'MN0 bundle: menu imports only lightweight shared modules + CSS (incl. pure statsCore)',
    );
  }
  {
    const lum = (hex: string): number => {
      const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    };
    const ratio = (a: string, b: string): number => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    ok(
      ratio('#e8f2f8', '#0a1219') >= 7 &&
        ratio('#9db4c4', '#0a1219') >= 4.5 &&
        ratio('#c8d8e2', '#081016') >= 4.5 &&
        ratio('#041018', '#4fc9dc') >= 4.5 &&
        ratio('#b7c9d5', '#0e202c') >= 4.5 &&
        ratio('#6fe3f2', '#0a1219') >= 4.5 &&
        ratio('#ffcf8a', '#0a1219') >= 4.5,
      'MN0 contrast: palette pairs meet WCAG AA (luminance ratio)',
    );
  }
  ok(
    /aria-label[\s\S]{0,80}Unmute sound|Unmute sound/.test(menuMain) &&
      menuMain.includes('showModal()') &&
      menuMain.includes('menu-dialog-open') &&
      menuMain.includes('highPostfxSupported()') &&
      menuMain.includes("matchMedia('(pointer: coarse)')") &&
      menuMain.includes('touch-input') &&
      menuMain.includes('effectiveReduceMotion') &&
      menuMain.includes('aria-valuetext') &&
      menuMain.includes('prefers-reduced-motion: reduce'),
    'MN0 menuMain: dialog/touch/motion/capability wiring',
  );
  ok(
    !/console\./.test(menuMain) &&
      !/innerHTML/.test(menuMain) &&
      (menuMain.match(/\bfetch\s*\(/g) ?? []).length === 1 &&
      /fetch\(statsBase \+ '\/api\/stats'/.test(menuMain) &&
      /credentials: 'omit'/.test(menuMain) &&
      !/WebSocket|AudioContext/.test(menuMain) &&
      !/localStorage\.(?:clear|removeItem)/.test(menuMain),
    'MN0 menuMain: no console/innerHTML; only /api/stats fetch; no audio/clear',
  );
  ok(
    /parseQualityPref/.test(menuMain) &&
      /encodeQualityPref/.test(menuMain) &&
      /clampQualityPref/.test(menuMain) &&
      /parseMotionPref/.test(menuMain) &&
      /encodeMotionPref/.test(menuMain) &&
      /parseShakePref/.test(menuMain) &&
      /encodeShakePref/.test(menuMain) &&
      /parseSoundVolume/.test(menuMain) &&
      /encodeSoundVolume/.test(menuMain) &&
      /parseMuted/.test(menuMain) &&
      /encodeMuted/.test(menuMain) &&
      /DUEL_QUALITY_KEY/.test(menuMain) &&
      /DUEL_MOTION_KEY/.test(menuMain) &&
      /DUEL_SHAKE_KEY/.test(menuMain) &&
      /DUEL_SOUND_KEY/.test(menuMain) &&
      /DUEL_MUTE_KEY/.test(menuMain) &&
      !/DUEL_CASUAL_KEY|DUEL_ONBOARDED_KEY|galetide\.duel\./.test(menuMain),
    'MN0 settings: menu uses existing duelSettings encoders/keys only',
  );
  ok(
    menuCss.includes('prefers-reduced-motion: reduce') &&
      menuCss.includes("[data-motion='reduce']") &&
      menuCss.includes('env(safe-area-inset-top)') &&
      menuCss.includes('env(safe-area-inset-bottom)') &&
      menuCss.includes('env(safe-area-inset-left)') &&
      menuCss.includes('env(safe-area-inset-right)') &&
      menuCss.includes(':focus-visible') &&
      !/outline:\s*none/.test(menuCss) &&
      menuCss.includes('@media (max-width: 720px)') &&
      menuCss.includes('::backdrop') &&
      !/@import\b/.test(menuCss),
    'MN0 menuCSS: responsive/safe-area/focus/reduced-motion/backdrop',
  );
  ok(
    postfxSupport.includes('export function floatColorBuffersSupported') &&
      postfxSupport.includes("'EXT_color_buffer_float'") &&
      postfxSupport.includes("'EXT_color_buffer_half_float'"),
    'MN0 capability: pure float color buffer predicate exists',
  );
  ok(
    postfxSupport.includes('export function highPostfxSupported') &&
      /highPostfxSupported[\s\S]{0,500}floatColorBuffersSupported/.test(postfxSupport) &&
      /WEBGL_lose_context/.test(postfxSupport) &&
      /postfxSupported[\s\S]{0,200}floatColorBuffersSupported/.test(postfx),
    'MN0 capability: shared predicate + raw WebGL2 probe releases context (no Three)',
  );
  {
    let predicate: ((has: (name: string) => boolean) => boolean) | null = null;
    try {
      const mod = (await import('../src/sim/postfxSupport.ts')) as {
        floatColorBuffersSupported?: (has: (name: string) => boolean) => boolean;
      };
      predicate = mod.floatColorBuffersSupported ?? null;
    } catch {
      predicate = null;
    }
    ok(
      typeof predicate === 'function' &&
        predicate(() => false) === false &&
        predicate((name) => name === 'EXT_color_buffer_float') === true &&
        predicate((name) => name === 'EXT_color_buffer_half_float') === true &&
        predicate((name) => name === 'EXT_color_buffer_float' || name === 'EXT_color_buffer_half_float') === true,
      'MN0 capability: floatColorBuffersSupported truth table',
    );
  }
  for (const [name, html] of [
    ['duel.html', duelHtml],
    ['run.html', runHtml],
  ] as const) {
    const pauseStart = html.indexOf('id="duel-pause"');
    const pauseActionsEnd = html.indexOf('id="pause-settings"', pauseStart);
    const pauseActions = pauseStart >= 0 && pauseActionsEnd > pauseStart ? html.slice(pauseStart, pauseActionsEnd) : '';
    ok(
      /<a id="duel-pause-menu-link" class="secondary" href="\/">MAIN MENU<\/a>/.test(pauseActions) &&
        pauseActions.indexOf('id="resume-btn"') >= 0 &&
        pauseActions.indexOf('id="resume-btn"') < pauseActions.indexOf('duel-pause-menu-link'),
      `MN0 nav: ${name} Pause MAIN MENU anchor after resume`,
    );
    const resultStart = html.indexOf('id="duel-result"');
    const resultEnd = html.indexOf('id="rotate-overlay"', resultStart);
    const result = resultStart >= 0 && resultEnd > resultStart ? html.slice(resultStart, resultEnd) : '';
    ok(
      /<a id="result-menu-link" class="secondary" href="\/">MAIN MENU<\/a>/.test(result) &&
        result.indexOf('id="postcard-btn"') >= 0 &&
        result.indexOf('id="postcard-btn"') < result.indexOf('result-menu-link') &&
        result.indexOf('result-menu-link') < result.indexOf('id="run-offer"') &&
        result.includes('<a id="duel-run-link" href="/run">'),
      `MN0 nav: ${name} Result MAIN MENU anchor after postcard, run link intact`,
    );
  }
  ok(
    /#duel-pause \.actions a\.secondary,#duel-result \.actions a\.secondary\s*\{[^}]*display: inline-flex;[^}]*min-height: 44px;[^}]*text-decoration: none;/.test(stylesCss),
    'MN0 nav: solo anchor .secondary display + 44px target rule',
  );
  {
    const panel = (id: string): string => {
      const start = quickHtml.indexOf(`id="${id}"`);
      const end = quickHtml.indexOf('</section>', start);
      return start >= 0 && end > start ? quickHtml.slice(start, end) : '';
    };
    for (const id of ['qmPreflight', 'qmResult', 'qmError']) {
      const body = panel(id);
      ok(
        /<a class="qm-btn" href="\/">MAIN MENU<\/a>/.test(body) &&
          body.includes('SAIL SOLO') &&
          body.lastIndexOf('MAIN MENU') > body.lastIndexOf('SAIL SOLO'),
        `MN0 nav: quick ${id} MAIN MENU anchor after SAIL SOLO`,
      );
    }
    ok(!panel('qmLeaveConfirm').includes('MAIN MENU'), 'MN0 nav: quick leave confirm has no MAIN MENU link');
  }
  ok(
    /<a\b[^>]*href="\/"[^>]*>Main Menu<\/a>/.test(notFoundHtml) &&
      notFoundHtml.includes('href="/duel"') &&
      notFoundHtml.includes('href="/run"') &&
      !notFoundHtml.includes('/quick'),
    'MN0 404: Main Menu + Duel + Storm Run links, no /quick',
  );
  ok(
    /Main Menu/.test(readme) &&
      /start_url: \//.test(readme) &&
      /Quick Match/.test(readme) &&
      !/root redirects to `\/duel`/.test(readme),
    'Q2 README: menu entry, start_url and Quick Match card documented',
  );
}

// --- MN2 solo pause alignment + closeout ---
{
  const read = (rel: string): string => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
  const indexHtml = read('index.html');
  const menuMain = read('src/menuMain.ts');
  const duelHtml = read('duel.html');
  const runHtml = read('run.html');
  const quickHtml = read('quick.html');
  const readme = read('README.md');
  const duelMainSrc = read('src/duelMain.ts');
  const fireCopy = '<p><strong>SPACE / F / click</strong> — broadside · hold 0.45s, release — double-shot</p>';
  ok(
    duelHtml.includes(fireCopy) &&
      runHtml.includes(fireCopy) &&
      !duelHtml.includes('SPACE / click') &&
      !runHtml.includes('SPACE / click') &&
      indexHtml.includes(fireCopy),
    'MN2 copy: Pause duel/run fire line lists F and matches menu',
  );
  ok(
    menuMain.includes("muteBtn.setAttribute('aria-label', soundMuted ? 'Unmute sound' : 'Mute sound')") &&
      menuMain.includes("soundRange.setAttribute('aria-valuetext', soundMuted ? `Muted, volume ${soundVolume}` : String(soundVolume))") &&
      duelMainSrc.includes("muteBtn.setAttribute('aria-label', soundMuted ? 'Unmute sound' : 'Mute sound')") &&
      duelMainSrc.includes("(el('soundRange') as HTMLInputElement).setAttribute('aria-valuetext', soundMuted ? `Muted, volume ${soundVolume}` : String(soundVolume))"),
    'MN2 a11y: Pause mute aria-label + sound range aria-valuetext match menu',
  );
  {
    const quickViewSrc = read('src/quick/view.ts');
    const quickMainSrc = read('src/quickMain.ts');
    ok(
      !/DUEL_SHAKE_KEY|parseShakePref|galetide\.duel\.shake|shake\.v1/.test(quickViewSrc + quickMainSrc),
      'MN2 Quick read-only: quick sources never read shake key',
    );
  }
  ok(
    quickHtml.includes('hold 0.45s, release for double-shot') &&
      quickHtml.includes('tap FIRE, hold 0.45s and release for a double-shot') &&
      !/double-click/i.test(quickHtml) &&
      !/G or double-click/i.test(readme) &&
      /Tap Space \/ F \/ click/.test(readme) &&
      /Hold Space \/ F \/ click ≥ 0\.45 s/.test(readme) &&
      !/tap DOUBLE|G double shot|hold SLOW/.test(quickHtml),
    'MN2/Q5 copy: Quick help follows solo hold-to-double; README solo desktop lists F',
  );
  ok(
    DUEL_QUALITY_KEY === 'galetide.duel.quality.v1' &&
      DUEL_MOTION_KEY === 'galetide.duel.motion.v1' &&
      DUEL_SHAKE_KEY === 'galetide.duel.shake.v1' &&
      DUEL_SOUND_KEY === 'galetide.duel.sound.v1' &&
      DUEL_MUTE_KEY === 'galetide.duel.mute.v1' &&
      parseQualityPref(null) === 'auto' &&
      parseMotionPref(null) === 'auto' &&
      parseShakePref(null) === 'full' &&
      parseSoundVolume(null) === 55 &&
      parseMuted(null) === false &&
      encodeMotionPref('reduce') === '1' &&
      encodeShakePref('low') === '50' &&
      encodeMuted(true) === '1',
    'MN2 parity: shared 5 keys + defaults/encodings',
  );
  {
    const menuSounds = ['menu-quality-auto', 'menu-quality-high', 'menu-quality-medium', 'menu-quality-low'];
    const pauseSounds = ['quality-auto', 'quality-high', 'quality-medium', 'quality-low'];
    const labels = ['AUTO', 'HIGH', 'MED', 'LOW', 'REDUCE', 'FULL', 'OFF'];
    const flat = (html: string) => html.replace(/\s+/g, ' ');
    const rangeOk = (html: string, id: string) =>
      flat(html).includes(`<input id="${id}" type="range" min="0" max="100" step="5" value="55" aria-label="Sound volume" />`);
    const muteOk = (html: string) =>
      /<button id="(?:menu-)?sound-mute[^>]*aria-pressed="false" aria-label="Mute sound"/.test(flat(html));
    ok(
      [...menuSounds, ...pauseSounds].every((id) => indexHtml.includes(`id="${id}"`) || duelHtml.includes(`id="${id}"`)) &&
        pauseSounds.every((id) => runHtml.includes(`id="${id}"`)) &&
        labels.every((label) => indexHtml.includes(`>${label}</button>`) && duelHtml.includes(`>${label}</button>`) && runHtml.includes(`>${label}</button>`)) &&
        rangeOk(indexHtml, 'menu-sound-range') &&
        rangeOk(duelHtml, 'sound-range') &&
        rangeOk(runHtml, 'sound-range') &&
        muteOk(indexHtml) &&
        muteOk(duelHtml) &&
        /<button id="sound-mute-btn"[^>]*aria-pressed="false" aria-label="Mute sound"/.test(runHtml),
      'MN2 parity: menu vs Pause options/defaults/range/mute markup',
    );
    const order = ['menu-sound-title', 'menu-display-title', 'menu-controls-title', 'menu-privacy-title'].map((id) => indexHtml.indexOf(`id="${id}"`));
    ok(order.every((v, i) => v >= 0 && (i === 0 || v > order[i - 1]!)), 'MN2 parity: menu section order preserved');
    ok(
      duelHtml.includes('id="setting-casual"') &&
        duelHtml.includes('id="audio-resume-btn"') &&
        runHtml.includes('id="audio-resume-btn"') &&
        !duelHtml.includes('menu-privacy-title') &&
        !runHtml.includes('menu-privacy-title') &&
        !duelHtml.includes('Quick Match controls will be listed here'),
      'MN2 parity: Intentional Pause differences (Casual, audio-resume, no Privacy/Quick note)',
    );
  }
}

// --- Q1 Quick Match opponent country flag + callsign ---
{
  const root = new URL('../', import.meta.url);
  const read = (rel: string): string => readFileSync(new URL(rel, root), 'utf8');
  const { gzipSync } = await import('node:zlib');

  // Callsign generator: pure, deterministic, ASCII <=20, distinct slots.
  const cs = (await import('../src/quick/callsign.ts')) as { matchCallsigns?: (seed: number) => [string, string] };
  ok(typeof cs.matchCallsigns === 'function', 'Q1 callsign: matchCallsigns exported');
  const matchCallsigns = cs.matchCallsigns!;
  const vectors: [number, [string, string]][] = [
    [0, ['Frost Falcon 68', 'Iron Shoal 24']],
    [1, ['Calm Heron 31', 'Wild Wave 28']],
    [2, ['Frost Drift 71', 'Amber Skiff 85']],
    [42, ['Salt Ketch 63', 'Gale Ketch 77']],
    [123456789, ['Wild Frigate 27', 'Foam Anchor 81']],
    [0x7fffffff, ['Marlin Ketch 80', 'Storm Sloop 79']],
  ];
  for (const [seed, expected] of vectors) {
    const a = matchCallsigns(seed);
    const b = matchCallsigns(seed);
    ok(
      Array.isArray(a) && a.length === 2 && a[0] === expected[0] && a[1] === expected[1] && a[0] === b[0] && a[1] === b[1],
      `Q1 callsign: seed ${seed} deterministic vector`,
    );
  }
  const csSrc = read('src/quick/callsign.ts');
  ok(/export function matchCallsigns\(seed: number\): \[string, string\]/.test(csSrc), 'Q1 callsign: typed signature');
  ok(
    !/Math\.random|Date\.|localStorage|sessionStorage|fetch\s*\(|document\.|window\.|console\.|from\s+['"]/.test(csSrc),
    'Q1 callsign: pure no random/time/DOM/storage/network/imports',
  );
  {
    let bad = 0;
    let same = 0;
    let maxLen = 0;
    const re = /^[A-Z][a-z]+ [A-Z][a-z]+ \d{2}$/;
    for (let s = 0; s < 5000; s++) {
      const [a, b] = matchCallsigns(s);
      if (!re.test(a) || !re.test(b) || a.length > 20 || b.length > 20) bad++;
      if (a === b) same++;
      maxLen = Math.max(maxLen, a.length, b.length);
    }
    ok(bad === 0 && same === 0 && maxLen <= 20, `Q1 callsign: 5000 seeds ASCII format <=20 distinct slots (max ${maxLen})`);
  }

  // Flag atlas local assets + pure helpers.
  const fl = (await import('../src/quick/flags.ts')) as {
    flagCode?: (raw: string | null | undefined) => string | null;
    flagSourceRect?: (atlas: unknown, code: string | null | undefined) => { x: number; y: number; w: number; h: number };
    loadFlagAtlas?: () => Promise<unknown>;
    drawFlagIcon?: (canvas: unknown, atlas: unknown, code: string | null | undefined) => boolean;
  };
  ok(
    typeof fl.flagCode === 'function' &&
      typeof fl.flagSourceRect === 'function' &&
      typeof fl.loadFlagAtlas === 'function' &&
      typeof fl.drawFlagIcon === 'function',
    'Q1 flags: exports present',
  );
  const flagCode = fl.flagCode!;
  ok(
    flagCode('vn') === 'VN' &&
      flagCode(' VN ') === 'VN' &&
      flagCode('GB') === 'GB' &&
      flagCode('XX') === null &&
      flagCode('T1') === null &&
      flagCode('USA') === null &&
      flagCode('') === null &&
      flagCode(null) === null &&
      flagCode(undefined) === null &&
      flagCode('V1') === null &&
      flagCode('12') === null,
    'Q1 flags: flagCode accepts ISO-2 only, rejects XX/T1/invalid',
  );
  const atlasJson = JSON.parse(read('public/flags/atlas.json')) as {
    cellW: number;
    cellH: number;
    cols: number;
    rows: number;
    fallback: string;
    flags: Record<string, number>;
  };
  const png = readFileSync(new URL('public/flags/atlas.png', root));
  const isPng = png.length > 24 && png[0] === 0x89 && png.subarray(1, 4).toString() === 'PNG';
  const pngW = png.readUInt32BE(16);
  const pngH = png.readUInt32BE(20);
  ok(
    isPng && atlasJson.cellW >= 32 && atlasJson.cellH >= 24 && atlasJson.cols > 0 && atlasJson.rows > 0 && pngW === atlasJson.cellW * atlasJson.cols && pngH === atlasJson.cellH * atlasJson.rows,
    `Q1 atlas: PNG ${pngW}x${pngH} matches JSON grid ${atlasJson.cellW}x${atlasJson.cellH} x ${atlasJson.cols}x${atlasJson.rows}`,
  );
  const cells = atlasJson.cols * atlasJson.rows;
  ok(
    atlasJson.fallback === 'XX' &&
      typeof atlasJson.flags.XX === 'number' &&
      ['VN', 'US', 'GB', 'BR', 'JP', 'FR', 'DE', 'CN', 'IN', 'AU'].every((c) => typeof atlasJson.flags[c] === 'number') &&
      Object.keys(atlasJson.flags).length >= 200,
    'Q1 atlas: map has common ISO flags + neutral fallback XX',
  );
  ok(
    Object.entries(atlasJson.flags).every(([k, v]) => /^[A-Z]{2}$/.test(k) && Number.isInteger(v) && v >= 0 && v < cells),
    'Q1 atlas: codes/indexes in bounds',
  );
  const atlasJsonBytes = readFileSync(new URL('public/flags/atlas.json', root)).length;
  const rawBytes = png.length + atlasJsonBytes;
  const gzBytes = gzipSync(png).length + gzipSync(read('public/flags/atlas.json')).length;
  ok(rawBytes <= 200 * 1024 && gzBytes <= 100 * 1024, `Q1 atlas: budget raw ${rawBytes} <= 204800, gzip ${gzBytes} <= 102400`);
  const notice = read('public/flags/NOTICE');
  ok(
    /flag-icons/i.test(notice) && /MIT License/i.test(notice) && /Copyright \(c\) 2013 Panayiotis Lipiridis/.test(notice) && /public\/flags\/atlas\.png/.test(notice),
    'Q1 atlas: NOTICE source/license/attribution',
  );
  ok(!/https?:\/\//.test(read('public/flags/atlas.json')), 'Q1 atlas: JSON has no external URLs');
  const fakeAtlas = { image: {} as CanvasImageSource, cellW: 64, cellH: 48, cols: 4, rows: 2, fallback: 'XX', flags: { VN: 5, XX: 0 } };
  const rectVN = fl.flagSourceRect!(fakeAtlas, 'VN');
  const rectXX = fl.flagSourceRect!(fakeAtlas, 'XX');
  const rectBad = fl.flagSourceRect!(fakeAtlas, 'ZZ');
  ok(rectVN.x === 64 && rectVN.y === 48 && rectVN.w === 64 && rectVN.h === 48, 'Q1 flags: flagSourceRect maps code to cell');
  ok(rectXX.x === 0 && rectXX.y === 0 && rectBad.x === 0 && rectBad.y === 0, 'Q1 flags: flagSourceRect falls back to XX for XX/unknown');
  const flagsSrc = read('src/quick/flags.ts');
  ok(
    !/https?:\/\/|cdn\.|innerHTML|outerHTML|insertAdjacentHTML|console\.|createObjectURL|blob:/.test(flagsSrc),
    'Q1 flags: no external URL/unsafe DOM/console/blob',
  );
  ok(
    /\/flags\/atlas\.json/.test(flagsSrc) && /\/flags\/atlas\.png/.test(flagsSrc) && /new Image\(\)/.test(flagsSrc) && /atlasPromise/.test(flagsSrc),
    'Q1 flags: lazy same-origin atlas loader + cached promise',
  );
  ok(!/localStorage|sessionStorage/.test(flagsSrc + csSrc), 'Q1 privacy: callsign/flags no storage');

  // CSP + DOM/CSS contract.
  const headers = read('public/_headers');
  const cspLines = headers.split('\n').filter((l) => l.includes('Content-Security-Policy:'));
  ok(
    cspLines.length === 2 && cspLines.every((l) => l.includes("img-src 'self' data:") && l.includes("connect-src 'self'") && !/unsafe-inline|unsafe-eval/.test(l)),
    'Q1 CSP: /quick img-src self data + connect-src self, no unsafe directives',
  );
  const quickHtml = read('quick.html');
  const quickCss = read('src/quick/quick.css');
  const quickMain = read('src/quickMain.ts');
  const quickView = read('src/quick/view.ts');
  ok(
    /id="qmRivalPill"[^>]*aria-hidden="true"[^>]*hidden/.test(quickHtml) &&
      /id="qmRivalPillFlag"/.test(quickHtml) &&
      /id="qmRivalPillName"/.test(quickHtml) &&
      /id="qmRivalPillRegion"/.test(quickHtml),
    'Q1 html: rival pill + flag/name/region nodes, hidden/aria-hidden',
  );
  ok(/id="qmFoeTitle"/.test(quickHtml) && /id="qmSelfTitle"/.test(quickHtml), 'Q1 html: HUD callsign title nodes');
  ok(!/qmRivalPill[^>]*\son[a-z]+\s*=/.test(quickHtml) && !/https?:\/\//.test(quickHtml), 'Q1 html: no inline handlers/external URLs');
  ok(
    /\.qm-rival-pill\s*\{[^}]*pointer-events:\s*none/.test(quickCss) &&
      /\.qm-rival-pill\s*\{[^}]*z-index:\s*4\b/.test(quickCss) &&
      /\.qm-rival-pill-flag\s*\{[^}]*width:\s*20px[^}]*height:\s*15px/.test(quickCss),
    'Q1 css: pill pointer-events none, z-index below HUD, 20x15 flag',
  );
  ok(
    /prefers-reduced-motion: reduce[\s\S]*\.qm-rival-pill/.test(quickCss) &&
      /\.hull-head \.label > span\s*\{[^}]*overflow:\s*hidden/.test(quickCss) &&
      /\.hull-head \.label > span\s*\{[^}]*text-overflow:\s*ellipsis/.test(quickCss) &&
      /\.hull-head \.label > span\s*\{[^}]*white-space:\s*nowrap/.test(quickCss),
    'Q1/Q5 css: reduced-motion + HUD callsign ellipsis on solo hull label',
  );

  // quickMain/QuickView wiring.
  ok(
    /from '\.\/quick\/callsign\.ts'/.test(quickMain) && /matchCallsigns\(seed\)/.test(quickMain) &&
      /const \[hostCs, guestCs\] = matchCallsigns\(seed\)/.test(quickMain) &&
      /ownCallsign = msg\.role === 'host' \? hostCs : guestCs/.test(quickMain) &&
      /rivalCallsign = msg\.role === 'host' \? guestCs : hostCs/.test(quickMain),
    'Q1 callsign: quickMain derives own/rival from seed + role',
  );
  ok(
    /from '\.\/quick\/flags\.ts'/.test(quickMain) && /loadFlagAtlas\(\)/.test(quickMain) && /flagCode\(/.test(quickMain) && /drawFlagIcon\(/.test(quickMain),
    'Q1 flags: quickMain lazy-loads atlas + uses pure helpers',
  );
  ok(
    /let ownCallsign = ''/.test(quickMain) && /let rivalCallsign = ''/.test(quickMain) && /let rivalRegion = 'XX'/.test(quickMain),
    'Q1 state: per-match callsign/region state declared',
  );
  ok(/function rivalCopy\(\): string \{[\s\S]{0,260}rivalCallsign[\s\S]{0,160}regionLabel\(rivalRegion\)/.test(quickMain), 'Q1 copy: rivalCopy includes callsign + approx stored region');
  ok(/'Matched\. ' \+ rivalCopy\(\)/.test(quickMain) && /resultRival\.textContent = rivalCopy\(\)/.test(quickMain) && /rivalLabel\.textContent = rivalCopy\(\)/.test(quickMain), 'Q1 copy: matched/announce/result all use rivalCopy');
  ok(
    /RIVAL · \$\{rivalCallsign\}/.test(quickMain) &&
      /Rival ship: \$\{rivalCallsign\}, approx\. \$\{regionLabel\(rivalRegion\)\}/.test(quickMain) &&
      /YOU · \$\{ownCallsign\}/.test(quickMain),
    'Q1 HUD: rival/self callsign titles + rival aria-label with callsign + region',
  );
  ok(
    /function updateRivalPill\(\)/.test(quickMain) &&
      /projectRivalMast\(\)/.test(quickMain) &&
      /function frame\(nowMs: number\): void \{[\s\S]*updateRivalPill\(\)/.test(quickMain) &&
      /function hideRivalPill\(\)/.test(quickMain),
    'Q1 pill: per-frame projection + hide helper',
  );
  ok(
    /regionHidden = !regionHidden;[\s\S]{0,260}applyIdentityToView\(\)/.test(quickMain) &&
      /function resetMatchObjects\(\): void \{[\s\S]{0,520}ownCallsign = ''[\s\S]{0,200}rivalCallsign = ''[\s\S]{0,200}rivalRegion = 'XX'/.test(quickMain),
    'Q1 lifecycle: region toggle updates own flag; reset clears identity',
  );
  ok(
    /identity: Object\.freeze\(\{[\s\S]{0,600}ownCallsign,[\s\S]{0,200}rivalCallsign,[\s\S]{0,200}ownRegion,[\s\S]{0,200}rivalRegion,[\s\S]{0,200}ownFlag,[\s\S]{0,200}rivalFlag,[\s\S]{0,200}pillVisible:[\s\S]{0,200}pillText/.test(quickMain),
    'Q1 debug: frozen identity fields in snapshot',
  );
  ok(
    /setIdentity\(/.test(quickView) && /setFlagAtlas\(/.test(quickView) && /projectRivalMast\(/.test(quickView) &&
      /debugIdentityFlags\(/.test(quickView) && /dispose\(\): void/.test(quickView),
    'Q1 QuickView: identity/atlas/projection/debug/dispose wiring',
  );

  // Ship/scene/texture render contract.
  const shipSrc = read('src/render/ship.ts');
  const sceneSrc = read('src/render/scene.ts');
  const texturesSrc = read('src/render/textures.ts');
  ok(
    /setCountryFlag\(code: string \| null/.test(shipSrc) &&
      /countryMat = flagMat\.clone\(\)/.test(shipSrc) &&
      /buildFlagGeometry\(2\.8, 1\.75, 0, 30\.3/.test(shipSrc) &&
      /getFlagTexture\(/.test(shipSrc) &&
      /countryGroup\.visible = false/.test(shipSrc) &&
      /setCountryFlag, dispose/.test(shipSrc),
    'Q1 ship: separate country flag mesh/material at masthead, team flag kept, hidden default, dispose',
  );
  ok(/export function getCountryFlagTexture/.test(texturesSrc) && /country-/.test(texturesSrc), 'Q1 textures: cached country flag texture from atlas cell');
  ok(
    /setDuelCountryFlags\(/.test(sceneSrc) && /setDuelFlagAtlas\(/.test(sceneSrc) && /applyDuelCountryFlags\(/.test(sceneSrc) &&
      /const distance = Math\.hypot/.test(sceneSrc) && /return \{ x: px, y: py, visible, infront, distance \}/.test(sceneSrc) && /duelShips\?\.player\.dispose\(\)/.test(sceneSrc),
    'Q1 scene: duel country flags/atlas API + project distance + dispose',
  );
  ok(!/callsign|countryFlag/i.test(read('src/net/protocol.ts')), 'Q1 protocol: no callsign/flag wire fields');
  ok(
    /callsign/i.test(read('README.md')) &&
      /approximate region/i.test(read('README.md')) &&
      /XX/.test(read('README.md')) &&
      /T1/.test(read('README.md')) &&
      /VPN/.test(read('README.md')) &&
      /custom name/i.test(read('README.md')) &&
      /flags\/atlas/.test(read('README.md')),
    'Q1 README: callsign/flag/fallback/no custom name/local atlas documented',
  );
}


// --- Q3 live stats + daily cap closeout ---
{
  const read = (rel: string): string => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
  const indexHtml = read('index.html');
  const menuMain = read('src/menuMain.ts');
  const menuCss = read('src/menu.css');
  const readme = read('README.md');
  const quickMain = read('src/quickMain.ts');
  const quickTransport = read('src/quick/transport.ts');
  const quickCopy = read('src/quick/copy.ts');
  const fsm = read('src/net/sessionFsm.ts');
  const statsCore = read('src/net/statsCore.ts');
  const statsDo = read('workers/net/src/stats.ts');
  const workerIndex = read('workers/net/src/index.ts');
  const lobby = read('workers/net/src/lobby.ts');
  const relay = read('workers/net/src/relay.ts');
  const workerHttp = read('workers/net/src/http.ts');
  const wrangler = read('workers/net/wrangler.toml');

  ok(
    indexHtml.includes('id="menu-stats"') &&
      indexHtml.includes('Today on the water') &&
      indexHtml.includes('id="menu-stats-remaining"') &&
      indexHtml.includes('id="menu-stats-matches"') &&
      indexHtml.includes('id="menu-stats-active"') &&
      indexHtml.includes('id="menu-stats-waiting"') &&
      indexHtml.includes('id="menu-stats-fastest"') &&
      /id="menu-stats"[^>]*\bhidden\b/.test(indexHtml) &&
      indexHtml.includes('Resets 00:00 UTC · anonymous totals') &&
      indexHtml.indexOf('id="menu-modes"') < indexHtml.indexOf('id="menu-stats"') &&
      indexHtml.indexOf('id="menu-stats"') < indexHtml.indexOf('id="menu-more"'),
    'Q3 menu HTML: hidden stats section between modes and more, all fields + footnote',
  );
  ok(
    menuMain.includes("'./net/statsCore.ts'") &&
      menuMain.includes('statsSlot.hidden = false') &&
      menuMain.includes('VITE_NET_BASE') &&
      menuMain.includes('resolveHttpBase') &&
      menuMain.includes('parseStatsBody') &&
      menuMain.includes('statsPanelCopy') &&
      menuMain.includes("document.visibilityState !== 'visible'") &&
      menuMain.includes('30000') &&
      menuMain.includes('AbortController') &&
      menuMain.includes('5000') &&
      menuMain.includes('statsSection.hidden = true') &&
      !/innerHTML|console\./.test(menuMain) &&
      /statsBase !== null[\s\S]{0,300}statsSlot\.hidden = false[\s\S]{0,120}statsSection\.hidden = false/.test(menuMain),
    'Q3 menuMain: env-gated fetch, 30s visible refresh, 5s timeout, hide on error, no innerHTML/console',
  );
  ok(
    menuCss.includes('.menu-stats') &&
      menuCss.includes('.menu-stats-primary') &&
      menuCss.includes('.menu-stats-note') &&
      /\.menu-stats\s*\{[\s\S]{0,180}min-height:/.test(menuCss) &&
      /max-width: 720px[\s\S]{0,1200}\.menu-stats\s*\{[\s\S]{0,120}min-height:/.test(menuCss) &&
      /max-height: 480px[\s\S]{0,2000}\.menu-stats\s*\{/.test(menuCss) &&
      menuCss.includes("[data-motion='reduce']") &&
      menuCss.includes('prefers-reduced-motion: reduce'),
    'Q3 menuCSS: stats panel responsive + reserved height + reduced motion',
  );
  ok(
    fsm.includes("| 'daily_limit'") &&
      quickCopy.includes("daily_limit: 'Free daily 1v1 plays are used up. Resets 00:00 UTC.'") &&
      quickCopy.includes("if (code === 'daily_limit') return 'DAILY 1V1 LIMIT REACHED'") &&
      quickTransport.includes('probeStats') &&
      quickTransport.includes("netBase() + '/api/stats'") &&
      quickTransport.includes('parseStatsBody') &&
      quickMain.includes('probeStats') &&
      quickMain.includes('remainingToday === 0') &&
      /preflightFail', code: 'daily_limit'/.test(quickMain) &&
      /function maybeDailyLimit\(attempt: number\)/.test(quickMain) &&
      /setTimeout\(check, 500\)/.test(quickMain),
    'Q3 quick client: daily_limit copy + stats precheck + lobby-failure refine',
  );
  ok(
    statsCore.includes('DEFAULT_DAILY_MATCH_CAP = 100') &&
      statsCore.includes('MAX_DAILY_MATCH_CAP = 900') &&
      statsCore.includes('ACTIVE_TTL_MS = 150000') &&
      statsCore.includes('STATS_CACHE_MS = 10000') &&
      statsCore.includes('export function parseDailyCap') &&
      statsCore.includes('export function dayKey') &&
      statsCore.includes('export function retryAfterSeconds') &&
      statsCore.includes('export function parseStatsBody') &&
      statsCore.includes('export function statsPanelCopy') &&
      !/new Date|Date\.now|fetch\s*\(|window\.|document\./.test(statsCore),
    'Q3 statsCore: pure shared cap/day/snapshot/copy helpers',
  );
  ok(
    wrangler.includes('DAILY_MATCH_CAP = "100"') &&
      wrangler.includes('QUICK_MATCH_MODE = "stop"') &&
      /name = "STATS"\s*\nclass_name = "Stats"/.test(wrangler) &&
      /tag = "v1"[\s\S]{0,80}new_sqlite_classes = \["Lobby", "Relay"\]/.test(wrangler) &&
      /tag = "v2"[\s\S]{0,80}new_sqlite_classes = \["Stats"\]/.test(wrangler),
    'Q3 wrangler: STATS binding, migration v2, DAILY_MATCH_CAP default 100, mode default stop',
  );
  ok(
    workerHttp.includes('STATS?: DurableObjectNamespace') &&
      workerHttp.includes('DAILY_MATCH_CAP?: string') &&
      statsDo.includes('export class Stats') &&
      statsDo.includes('CREATE TABLE IF NOT EXISTS daily') &&
      statsDo.includes('CREATE TABLE IF NOT EXISTS active') &&
      statsDo.includes('ON CONFLICT(day) DO UPDATE SET matches = daily.matches + 1 WHERE daily.matches < ?') &&
      statsDo.includes('transactionSync') &&
      statsDo.includes('DELETE FROM active WHERE started_ms < ?') &&
      statsDo.includes('DELETE FROM active WHERE room = ?') &&
      statsDo.includes('nextFastestWin') &&
      statsDo.includes('dayKey(startMs)') &&
      statsDo.includes('SELECT started_ms FROM active WHERE room = ?') &&
      !/console\./.test(statsDo),
    'Q3 Stats DO: SQLite daily/active tables, atomic cap reserve, stale cleanup, fastest filter, no console',
  );
  ok(
    workerIndex.includes("export { Stats } from './stats.ts'") &&
      workerIndex.includes("pathname === '/api/stats'") &&
      workerIndex.includes('async function handleStats') &&
      workerIndex.includes('statsCounters(env') &&
      workerIndex.includes('lobbyQueueCount') &&
      workerIndex.includes('/internal/queue-count') &&
      workerIndex.includes('STATS_CACHE_MS') &&
      workerIndex.includes('statsCache = null') &&
      workerIndex.includes('buildStatsSnapshot') &&
      workerIndex.includes('fresh_throttled') &&
      workerIndex.includes('!fresh && statsInflight') &&
      workerIndex.includes('statsCacheSeq') &&
      /lobbyQueueCount[\s\S]{0,400}AbortSignal\.timeout\(5000\)/.test(workerIndex) &&
      workerIndex.includes('!env.TICKET_SECRET || !env.LOBBY || !env.STATS') &&
      /body\.error === 'daily_limit'/.test(workerIndex) &&
      /jsonResponse\(\{ error: 'daily_limit' \}, 503/.test(workerIndex) &&
      workerIndex.includes("url.searchParams.has('token')") &&
      workerIndex.includes("pathname === '/api/geo'"),
    'Q3 Worker HTTP: /api/stats cached snapshot, queue count, daily_limit pass-through, fail-closed, token/geo intact',
  );
  ok(
    lobby.includes('/internal/queue-count') &&
      lobby.includes('statsCounters') &&
      lobby.includes("peekMsg.value.t === 'poll'") &&
      lobby.includes('reserveMatch') &&
      lobby.includes('/internal/queue-count') &&
      /error: 'daily_limit'[\s\S]{0,120}Retry-After/.test(lobby) &&
      lobby.includes('retryAfterSeconds(now)') &&
      /reserved = await reserveMatch[\s\S]{0,1600}let hostToken/.test(lobby) &&
      relay.includes('reportFinish') &&
      relay.includes('finishMatch') &&
      relay.includes('dayKey(now)') &&
      relay.includes('startedAt') &&
      relay.includes('waitUntil?.') &&
      relay.includes('if (finishInfo) this.reportFinish(room, finishInfo.durationMs') &&
      relay.includes('disconnectFinish') &&
      relay.includes('closedRoles') &&
      relay.includes("ctx.mode !== 'stop'") &&
      !/disconnectFinish = [^\n]*ctx\.mode === 'on'/.test(relay),
    'Q3 Lobby/Relay: early daily_limit, reserve before tokens, queue count, best-effort finish report',
  );
  ok(
    /Today on the water/.test(readme) &&
      /DAILY_MATCH_CAP/.test(readme) &&
      /00:00 UTC/.test(readme) &&
      /daily_limit/.test(readme) &&
      /\/api\/stats/.test(readme) &&
      /anonymous totals/i.test(readme) &&
      /global, not per user/i.test(readme) &&
      /Solo\/AI fastest[\s\S]{0,120}not collected/i.test(readme) &&
      /Stats` DO/.test(readme) &&
      readme.includes('--var QUICK_MATCH_MODE:on --var DAILY_MATCH_CAP:100'),
    'Q3 README: stats panel, cap/reset env, /api/stats, anonymous totals, global cap, solo AI deferred, deploy var',
  );
}

// --- Q4: HUD in-match, guest authoritative fire/FX, shell sampling, input dedupe ---
{
  const read = (rel: string): string => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
  const quickMain = read('src/quickMain.ts');
  const quickHtml = read('quick.html');
  const quickCss = read('src/quick/quick.css');
  const quickView = read('src/quick/view.ts');
  const quickInput = read('src/quick/input.ts');
  const fxQueueSrc = read('src/quick/fxQueue.ts');
  const timeline = read('src/net/timeline.ts');
  const readme = read('README.md');

  ok(!/predictGuestFire|predictLocalFire|skipSelfFired|localFireCueAt/.test(quickMain + quickView), 'Q4 fire: guest local prediction + fired skip removed');
  ok(/applyWireEvents\(events: WireEvent\[\], renderTick: number\): number/.test(quickView) && !/!isHost && e\.slot === this\.localSlot/.test(quickView) && /this\.audio\?\.cannon\(e\.double \? 1 : 0\.7, 0, e\.double\)/.test(quickView), 'Q4 fire: every authoritative fired event applies FX/audio/shake once');
  ok(/from '\.\/quick\/fxQueue\.ts'/.test(quickMain) && /enqueueFx\(/.test(quickMain) && /takeDueFx\(/.test(quickMain), 'Q4 fxQueue: quickMain uses pure queue helper');
  ok(/FX_QUEUE_MAX\s*=\s*128/.test(fxQueueSrc) && /FX_QUEUE_MAX_WAIT_MS\s*=\s*750/.test(fxQueueSrc) && /export function enqueueFx/.test(fxQueueSrc) && /export function takeDueFx/.test(fxQueueSrc) && !/\bwindow\b|\bdocument\b|\bperformance\b|Date\.now|new\s+Date|setTimeout|\bfetch\s*\(/.test(fxQueueSrc), 'Q4 fxQueue: pure helper with 128 cap + 750ms wall-clock expiry');
  ok(/fx:\s*Object\.freeze\(/.test(quickMain) && /firedApplied/.test(quickMain) && /muzzleCues/.test(quickMain) && /shells/.test(quickMain) && /queuedFx/.test(quickMain), 'Q4 debug: snapshot exposes frozen firedApplied/muzzleCues/shells/queuedFx');
  ok(/debugFx\(/.test(quickView) && /firedApplied/.test(quickView) && /muzzleCues/.test(quickView) && /queuedFx/.test(quickView) && /shells: this\.lastFrame\?\.shells\.length \?\? 0/.test(quickView), 'Q4 debug: view counts fired/muzzle/shells');

  ok(/clearFire\(\)/.test(quickInput) && /if \(e\.ctrlKey \|\| e\.metaKey \|\| e\.altKey\) return;/.test(quickInput) && /if \(e\.repeat\) return;/.test(quickInput) && /isTextEntryTarget/.test(quickInput) && /isControlTarget\(target\)/.test(quickInput) && /startExternalFire\('key'/.test(quickInput) && /releaseExternalFire\('key'/.test(quickInput) && /queueShot\(/.test(quickInput), 'Q4/Q5 input: modifier/repeat/text-entry/control guards + hold-release fire + clearFire');
  ok(/input\.clearFire\(\)/.test(quickMain), 'Q4 input: pre-fire queue cleared on entering racing');

  ok(/#duel-hud\s*\{[^}]*position:\s*absolute/.test(quickCss) && /\.duel-hulls\s*\{[^}]*position:\s*absolute/.test(quickCss) && /\.duel-bottom\s*\{[^}]*position:\s*absolute/.test(quickCss) && /#quickHud\s*\{[^}]*pointer-events:\s*none/.test(quickCss), 'Q4/Q5 CSS: solo HUD top hulls + bottom anchored panels, HUD layer non-blocking');
  ok(/\.qm-toast\s*\{[^}]*z-index:\s*26\b/.test(quickCss) && /\.qm-toast\s*\{[^}]*bottom:\s*max\(176px,\s*calc\(env\(safe-area-inset-bottom\) \+ 168px\)\)/.test(quickCss) && /@media \(max-height: 380px\)[\s\S]{0,1600}\.qm-toast\s*\{[^}]*top:\s*calc\(108px/.test(quickCss), 'Q4/Q5 CSS: toast above overlay + offset above solo touch/bottom HUD, compact top on short screens');
  ok(/id="qmPill"[^>]*hidden/.test(quickHtml), 'Q4 html: relay pill hidden by default');
  ok(/const showHud = phase === 'countdown' \|\| phase === 'racing' \|\| phase === 'sinking';/.test(quickMain), 'Q4 HUD: visible countdown/racing/sinking only, hidden on result');
  ok(/pill\.hidden = !\(phase === 'racing' \|\| phase === 'sinking'\)/.test(quickMain), 'Q4 pill: relay status pill phase-gated');

  ok(/pillShipsBottom/.test(quickMain) && !/above >= minTop/.test(quickMain) && /const minTop = Math\.max\(pillTopBarBottom, pillShipsBottom\)/.test(quickMain), 'Q4 rival pill: stable clamp below HUD band, no ships rectangle hide/flicker');
  ok(/const layoutKey = `\$\{vw\}x\$\{vh\}\|\$\{touchCapable \? 1 : 0\}\|\$\{touchEl\.hidden \? 0 : 1\}\|\$\{hintEl\.hidden \? 0 : 1\}\|\$\{rivalCallsign\}\|\$\{regionText\}\|\$\{flagAtlas \? 1 : 0\}`;/.test(quickMain) && /if \(pillLayoutKey !== layoutKey\) \{\s*pillLayoutKey = layoutKey;\s*pillSizeW = rivalPill\.offsetWidth;\s*pillSizeH = rivalPill\.offsetHeight;/.test(quickMain), 'Q4 rival pill: layout-aware size cache invalidates on viewport/touch/hint/callsign/font/atlas');
  ok(!/announceOnce\('notify-peer-idle'|announceOnce\('notify-cooldown'/.test(quickMain) && /showToast\(PEER_IDLE_TEXT/.test(quickMain) && /showToast\(ERROR_COPY\.cooldown\)/.test(quickMain) && /fsm\.error !== code/.test(quickMain), 'Q4 toast: live region avoids double announce with sr channel');

  ok(/back = \(1 - alpha\) \* \(span \/ 60\)/.test(timeline) && /out\.sort\(\(x, y\) => x\.a - y\.a/.test(timeline) && /0\.05 \* Math\.hypot\(b\.vx - a\.vx/.test(timeline), 'Q4 timeline: a-order matches + velocity cost + back-extrap constant');
  ok(/fsm\.phase !== 'racing' && fsm\.phase !== 'sinking'\) return;/.test(quickMain) && /if \(fxQueue\.length > 0 && \(fsm\.phase === 'racing' \|\| fsm\.phase === 'sinking'\)\)/.test(quickMain) && /takeDueFx\(fxQueue, sample\.tick, performance\.now\(\)\)/.test(quickMain), 'Q4 fxQueue: late result-phase ev ignored, queue drains only racing/sinking on consistent clock');
  ok(/toastEl\.hidden = false;\s*toastEl\.textContent = text;/.test(quickMain) && /toastEl\.hidden = true;\s*toastEl\.textContent = '';/.test(quickMain), 'Q4 toast: live region exposed before text mutation and cleared after hide');
  ok(/authoritative `fired` event/.test(readme) && /In-match HUD & fire FX/.test(readme) && /compact online strip above the hulls/.test(readme), 'Q4/Q5 README: guest authoritative fire/FX + solo HUD/online strip documented');
}

// --- Q5: Quick Match solo HUD/controls parity, touch detection, copy/help/links ---
{
  const read = (rel: string): string => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
  const quickMain = read('src/quickMain.ts');
  const quickHtml = read('quick.html');
  const quickCss = read('src/quick/quick.css');
  const quickInput = read('src/quick/input.ts');
  const quickView = read('src/quick/view.ts');
  const quickHudSrc = read('src/quick/hud.ts');
  const indexHtml = read('index.html');
  const readme = read('README.md');

  // Pure HUD helper contract (AC6) — no DOM/window/net in module.
  ok(!/\b(document|window|localStorage|fetch|WebSocket|navigator)\b/.test(quickHudSrc.replace(/\/\/[^\n]*/g, '')), 'Q5 hud: pure module (no DOM/net/localStorage)');
  ok(QUICK_DOUBLE_HOLD_MS === TOUCH_DOUBLE_HOLD_MS && QUICK_DOUBLE_HOLD_MS === 450 && QUICK_DOUBLE_HOLD_MS === DOUBLE_HOLD_TIME * 1000, 'Q5 hud: hold threshold matches solo TouchControls/DOUBLE_HOLD_TIME');
  {
    const minA = STANDARD_PLAYER_HANDLING.minAngle;
    const maxA = STANDARD_PLAYER_HANDLING.maxAngle;
    const port = quickSideCue(1, Math.PI / 2, minA, maxA);
    const star = quickSideCue(-1, Math.PI / 2, minA, maxA);
    ok(port.angleBearing && port.deg === 1 && port.turn === 'LEFT', 'Q5 hud: sideCue port bearing within 60-120 deg');
    ok(!star.angleBearing && star.deg === 150 && star.turn === 'LEFT', 'Q5 hud: sideCue star bearing needs 150 deg left turn');
    const ahead = quickSideCue(1, Math.PI / 6, minA, maxA);
    ok(!ahead.angleBearing && ahead.turn === 'RIGHT' && ahead.deg === 30, 'Q5 hud: sideCue ahead-port target turns right 30 deg');
    const behindStar = quickSideCue(-1, -Math.PI / 6, minA, maxA);
    ok(!behindStar.angleBearing && behindStar.turn === 'LEFT' && behindStar.deg === 30, 'Q5 hud: sideCue starboard ±30 deg turns left 30 deg');
  }
  {
    const base = {
      self: { x: 0, z: 0, yaw: 0, reloadPort: 0, reloadStar: 0 },
      foe: { x: 60, z: 0 },
    };
    const fire = quickBroadsideHud(base);
    ok(fire.port.loaded && fire.port.bears && fire.port.fire && fire.port.cueText === 'FIRE', 'Q5 hud: port loaded+bearing at 90 deg = FIRE');
    ok(fire.star.loaded && !fire.star.bears && !fire.star.fire && fire.star.cueText === 'TURN LEFT 150°', 'Q5 hud: starboard loaded but not bearing = turn cue');
    ok(fire.ready && fire.inArc && fire.inRange && Math.abs(fire.dist - 60) < 1e-9, 'Q5 hud: ready/inArc/inRange/dist');
    ok(fire.markerCue === 'FIRE [SPACE]' && fire.markerReady && !fire.markerInArc && !fire.markerFarRange, 'Q5 hud: marker ready cue/classes');
    ok(fire.port.doubleReload === false && fire.star.doubleReload === false, 'Q5 hud: double-reload flags default false');
    const dbl = quickBroadsideHud({ ...base, doublePort: true });
    ok(dbl.port.doubleReload && !dbl.star.doubleReload, 'Q5 hud: double-reload flag carried per side');

    // Range boundaries (25 / 150 inclusive).
    const nearOk = quickBroadsideHud({ ...base, foe: { x: 25, z: 0 } });
    const farOk = quickBroadsideHud({ ...base, foe: { x: 150, z: 0 } });
    ok(nearOk.port.cueText === 'FIRE' && nearOk.inRange && nearOk.ready, 'Q5 hud: 25 m boundary still FIRE/ready');
    ok(farOk.port.cueText === 'FIRE' && farOk.inRange && farOk.ready, 'Q5 hud: 150 m boundary still FIRE/ready');
    const tooClose = quickBroadsideHud({ ...base, foe: { x: 24.99, z: 0 } });
    ok(tooClose.port.cueText === 'TOO CLOSE' && !tooClose.port.bears && !tooClose.ready && !tooClose.inRange && tooClose.markerCue === 'TOO CLOSE' && tooClose.markerFarRange, 'Q5 hud: <25 m TOO CLOSE + far-range marker class matches solo');
    const tooFar = quickBroadsideHud({ ...base, foe: { x: 150.01, z: 0 } });
    ok(tooFar.port.cueText === 'TOO FAR' && !tooFar.port.bears && !tooFar.ready && !tooFar.inRange && tooFar.markerCue === 'TOO FAR', 'Q5 hud: >150 m TOO FAR');

    // Turn marker picks nearest loaded side; 0/0 NaN-safe.
    const ahead = quickBroadsideHud({ ...base, foe: { x: 25, z: 43.301270189 } });
    ok(ahead.port.cueText === 'TURN RIGHT 30°' && ahead.star.cueText === 'TURN LEFT 90°' && !ahead.inArc && ahead.markerCue === 'TURN RIGHT 30°' && !ahead.markerInArc, 'Q5 hud: target ahead picks nearest loaded side turn cue + inarc marker class');
    const reloading = quickBroadsideHud({ ...base, self: { ...base.self, reloadPort: 2.345, reloadStar: 0.5 } });
    ok(reloading.port.cueText === '2.3s' && reloading.star.cueText === '0.5s' && !reloading.port.fire && !reloading.ready && reloading.markerCue === 'ENEMY · 60m' && reloading.markerInArc, 'Q5 hud: reload countdown text and enemy distance marker');
    const nan = quickBroadsideHud({ self: { x: NaN, z: NaN, yaw: NaN, reloadPort: NaN, reloadStar: -1 }, foe: { x: NaN, z: NaN } });
    ok(nan.port.loaded && nan.star.loaded && Number.isFinite(nan.dist) && Number.isFinite(nan.portCue.deg) && Number.isFinite(nan.starCue.deg) && nan.markerCue === 'TURN RIGHT 60°', 'Q5 hud: NaN/negative input stays finite and safe');
  }
  {
    const ctx = { held: true, anyLoaded: true, ready: true, inArc: true, dist: 80 };
    const off = quickChargeHud(100, { ...ctx, held: false });
    ok(off.hidden && off.pct === 0 && off.label === 'HOLD FOR DOUBLE' && !off.ready, 'Q5 charge: hidden when not held');
    ok(quickChargeHud(null, ctx).hidden, 'Q5 charge: hidden when hold start missing');
    const t0 = quickChargeHud(0, ctx);
    ok(!t0.hidden && t0.pct === 0 && t0.label === 'HOLD FOR DOUBLE' && !t0.ready, 'Q5 charge: 0 ms HOLD FOR DOUBLE');
    const t449 = quickChargeHud(449, ctx);
    ok(t449.label === 'HOLD FOR DOUBLE' && !t449.ready && t449.pct > 99 && t449.pct < 100, 'Q5 charge: 449 ms still charging');
    const t450 = quickChargeHud(450, ctx);
    ok(t450.pct === 100 && t450.label === 'DOUBLE READY — RELEASE' && t450.ready, 'Q5 charge: 450 ms DOUBLE READY — RELEASE');
    const reload = quickChargeHud(450, { ...ctx, anyLoaded: false, ready: false });
    ok(reload.label === 'RELOADING — RELEASE' && !reload.ready, 'Q5 charge: reload release label');
    ok(quickChargeHud(100, { ...ctx, anyLoaded: false }).label === 'RELOADING — HOLD', 'Q5 charge: reloading hold label');
    ok(quickChargeHud(450, { ...ctx, ready: false, inArc: false }).label === 'TURN TO AIM — RELEASE', 'Q5 charge: turn to aim release label');
    ok(quickChargeHud(450, { ...ctx, ready: false, inArc: true, dist: 24 }).label === 'TOO CLOSE — RELEASE', 'Q5 charge: too close release label');
    ok(quickChargeHud(450, { ...ctx, ready: false, inArc: true, dist: 151 }).label === 'TOO FAR — RELEASE', 'Q5 charge: too far release label');
    const weird = quickChargeHud(Number.NaN, ctx);
    ok(weird.pct === 0 && weird.label === 'HOLD FOR DOUBLE' && !weird.ready, 'Q5 charge: NaN elapsed safe');
    ok(quickChargeHud(-50, ctx).pct === 0 && quickChargeHud(9999, ctx).pct === 100, 'Q5 charge: negative/overshoot pct clamped');
    ok(quickChargeHud(449, { ...ctx, doubleHoldMs: 900 }).label === 'HOLD FOR DOUBLE' && quickChargeHud(900, { ...ctx, doubleHoldMs: 900 }).ready, 'Q5 charge: explicit hold threshold respected');
  }

  // Static HTML/CSS contract (AC1/AC2/AC5).
  ok(/id="qmOnlineTop"[\s\S]*id="qmPill"[^>]*hidden[\s\S]*id="qmTimer"[\s\S]*id="qmCam"[\s\S]*id="qmCamReset"[\s\S]*id="qmLeave"/.test(quickHtml), 'Q5 html: online top strip keeps relay pill/timer + touch CAM/reset + LEAVE');
  ok(/id="duel-hud"/.test(quickHtml) && /class="duel-hulls"/.test(quickHtml) && /id="qmSelfBlock"/.test(quickHtml) && /id="qmFoeBlock"/.test(quickHtml) && /id="hull-player"/.test(quickHtml) && /id="hull-enemy"/.test(quickHtml) && /id="hull-player-num"/.test(quickHtml) && /id="hull-enemy-num"/.test(quickHtml), 'Q5 html: solo hull bars + numbers + callsign blocks copied');
  ok(/id="port-box"[\s\S]{0,220}id="port-pips"[^>]*>(?:<span><\/span>){4}[\s\S]{0,120}id="port-state"/.test(quickHtml) && /id="star-box"[\s\S]{0,220}id="star-pips"[^>]*>(?:<span><\/span>){4}[\s\S]{0,120}id="star-state"/.test(quickHtml), 'Q5 html: LEFT/RIGHT GUNS 4 pips + state nodes copied');
  ok(/id="throttle-fill"/.test(quickHtml) && /id="throttle-val"/.test(quickHtml) && /id="duel-speed"/.test(quickHtml) && /id="duel-hdg"/.test(quickHtml) && /id="sea-vane"/.test(quickHtml) && /id="fire-charge"[^>]*hidden[\s\S]{0,200}id="fire-charge-fill"[\s\S]{0,120}id="fire-charge-label"/.test(quickHtml) && /id="enemy-marker"[^>]*hidden[\s\S]{0,200}id="enemy-marker-dist"/.test(quickHtml) && /id="enemy-arrow"[^>]*hidden/.test(quickHtml), 'Q5 html: solo ship info, vane, fire charge, enemy marker/arrow copied');
  ok(/id="qmHint"[^>]*class="duel-controls"/.test(quickHtml) && /A\/D steer · W\/S speed · SPACE \/ F \/ click fire · HOLD = double · C camera · LEAVE concede/.test(quickHtml), 'Q5 html: solo desktop footer hint copied');
  {
    const help = quickHtml.match(/<details id="qmHelp"[\s\S]*?<\/details>/)?.[0] ?? '';
    ok(help.includes('Desktop: W/S or Up/Down throttle, A/D or Left/Right steer, SPACE / F / click fire — hold 0.45s, release for double-shot, C camera (V reset, Q/E look, Z/X zoom), Esc or Leave = concede.') && help.includes('Touch: hold ◀ / ▶ to steer') && help.includes('drag THROTTLE (Standard) or hold BOOST / BRAKE (Casual)') && help.includes('tap FIRE, hold 0.45s and release for a double-shot') && help.includes('CAM cycles camera') && help.includes('⟲ resets') && help.includes('LEAVE = concede') && help.includes('No pause online. Leaving, hiding or locking before the start cancels the match; once racing, leaving, hiding or locking concedes the duel.') && !/G double|double-click|tap DOUBLE|DOUBLE shot|hold SLOW|Slow or cut throttle/i.test(help), 'Q5/Q6 help: desktop+touch controls include click/camera/leave/no-pause + pre-match cancel wording');
  }
  ok(/id="touch-controls"[^>]*aria-hidden="true"[^>]*hidden/.test(quickHtml) && /id="touch-throttle"/.test(quickHtml) && /id="touch-steer-left"/.test(quickHtml) && /id="touch-steer-right"/.test(quickHtml) && /id="touch-casual-controls"[^>]*hidden/.test(quickHtml) && /id="touch-boost"/.test(quickHtml) && /id="touch-brake"/.test(quickHtml) && /id="touch-fire"/.test(quickHtml), 'Q5 html: solo touch controls copied (casual hidden until scheme applied)');
  ok(!/qm-hud-ships|qmSelfHull|qmFoeHull|qmSelfReload|qmFoeReload|qmTouchLeft|data-qc=|data-touch-control="slow"|data-touch-control="double"|tap DOUBLE|SLOW<\/button>|DOUBLE<\/button>/.test(quickHtml), 'Q5 html: old text HUD + binary SLOW/DOUBLE/THROTTLE touch buttons removed');
  ok(/<symbol id="i-ship"/.test(quickHtml) && /<symbol id="i-cannon"/.test(quickHtml) && /<symbol id="i-compass"/.test(quickHtml) && /<symbol id="i-chevron"/.test(quickHtml), 'Q5 html: solo SVG sprite symbols inline');
  for (const id of ['qmPreflight', 'qmQueue', 'qmMatched', 'qmCountdown', 'qmResult', 'qmError', 'qmRotate', 'qmLeaveConfirm']) {
    ok(quickHtml.includes(`id="${id}"`), `Q5 html: Quick overlay ${id} kept`);
  }
  ok(!/id="[^"]*(pause|restart|settings)/i.test(quickHtml) && !/>\s*(PAUSE|RESTART|SETTINGS)\s*</.test(quickHtml), 'Q5 html: no online pause/restart/settings controls');
  ok(!/PRACTICE VS AI<\/a>\s*<a[^>]*SAIL SOLO/.test(quickHtml) && (quickHtml.match(/data-qm-start/g) ?? []).length === 1 && /data-qm-start>SAIL SOLO</.test(quickHtml), 'Q5 copy: single preflight SAIL SOLO link');
  ok(!/PLAY GHOST/.test(quickHtml) && /id="qmGhost"[^>]*>PRACTICE VS AI</.test(quickHtml) && /Practice vs AI — not a live opponent/.test(quickHtml), 'Q5 copy: ghost offer is PRACTICE VS AI + note, no duplicate PLAY GHOST');
  ok(/location\.href = '\/duel\?practice=1'/.test(quickMain) && /function onQueueGhost\(\): void \{\s*dispatch\(\{ t: 'cancel' \}\);/.test(quickMain), 'Q5 copy: ghost offer cancels queue and navigates to solo practice');
  ok(/id="qmResult"[\s\S]{0,700}href="\/duel">SAIL SOLO/.test(quickHtml) && /id="qmError"[\s\S]{0,700}href="\/duel">SAIL SOLO/.test(quickHtml), 'Q5 copy: result and error keep single SAIL SOLO link');
  ok(!/G double shot|G double|tap DOUBLE|DOUBLE shot|hold SLOW|Tap DOUBLE/i.test(quickHtml) && !/PRACTICE VS AI[\s\S]{0,40}PRACTICE VS AI/.test(quickHtml), 'Q5 copy: no old G/DOUBLE/SLOW wording');

  // CSS contract.
  ok(/\.duel-hulls\s*\{/.test(quickCss) && /\.hull-fill\.low\s*\{/.test(quickCss) && /\.duel-bottom\s*\{/.test(quickCss) && /\.broadside\.fire\s*\{/.test(quickCss) && /\.broadside\.double-reload\s*\{/.test(quickCss) && /\.fire-charge\.ready\s*\{/.test(quickCss) && /#enemy-marker\s*\{/.test(quickCss) && /#enemy-arrow\s*\{/.test(quickCss), 'Q5 css: solo HUD blocks (hulls/low/bottom/fire/double-reload/charge/marker/arrow) copied');
  ok(/\.touch-controls\s*\{/.test(quickCss) && /body:not\(\.touch-input\) \.touch-controls\s*\{[^}]*display:\s*none/.test(quickCss) && /body\.touch-input \.duel-controls\s*\{[^}]*display:\s*none/.test(quickCss) && /#quickCanvas\s*\{[^}]*touch-action:\s*none/.test(quickCss), 'Q5 css: touch/desktop mutual exclusion + canvas touch-action none');
  ok(/\.qm-cam-btn\s*\{[^}]*display:\s*none/.test(quickCss) && /body\.touch-input \.qm-online-top \.qm-cam-btn\s*\{[^}]*display:\s*inline-flex/.test(quickCss) && /body\.touch-input \.qm-online-top \.qm-btn\s*\{[^}]*min-height:\s*44px[^}]*min-width:\s*44px/.test(quickCss), 'Q5 css: CAM/reset touch-only, online strip buttons >=44px on touch');
  ok(/body\.touch-input \.duel-hulls\s*\{[^}]*top:\s*calc\(60px \+ env\(safe-area-inset-top\)\)/.test(quickCss) && /body\.touch-input \.duel-bottom\s*\{[^}]*left: calc\(24px \+ env\(safe-area-inset-left\) \+ min\(190px, 42vw\) \+ 20px\)/.test(quickCss) && /@media \(max-width: 720px\) and \(orientation: landscape\)[\s\S]{0,1600}\.ship-info\s*\{\s*display:\s*none/.test(quickCss) && /@media \(max-height: 300px\)/.test(quickCss), 'Q5 css: solo responsive geometry preserves touch clusters + online strip (compact 720/380/300)');
  ok(/@media \(prefers-reduced-motion: reduce\)[\s\S]*\.hull-fill[\s\S]*\.fire-charge/.test(quickCss) && /44px/.test(quickCss) && /env\(safe-area-inset/.test(quickCss), 'Q5 css: reduced motion + 44px + safe-area');

  // Input contract.
  ok(/TouchControls/.test(quickInput) && /from '\.\.\/sim\/touchControls\.ts'/.test(quickInput) && /TOUCH_DOUBLE_HOLD_MS/.test(quickInput), 'Q5 input: reuses solo TouchControls state machine + hold threshold');
  ok(/DUEL_CASUAL_KEY/.test(quickInput) && /parseCasualMode/.test(quickInput) && /parseCasualMode\(localStorage\.getItem\(DUEL_CASUAL_KEY\)\)/.test(quickInput) && !/localStorage\.(setItem|removeItem|clear)/.test(quickInput), 'Q5 input: reads solo casual preference read-only, never writes');
  ok(/setScheme\(readSoloCasualPref\(\) \? 'casual' : 'standard'\)/.test(quickInput) && /document\.body\.classList\.toggle\('casual-mode'/.test(quickInput) && /touch\.setScheme\(scheme\)/.test(quickInput), 'Q5 input: default Casual + body casual-mode + TouchControls scheme');
  ok(/goal = down \? 0 : up \? 1 : 0\.5/.test(quickInput) && /const rate = goal > this\.throttleTarget \? 4\.0 : 5\.0/.test(quickInput) && /this\.throttleTarget \+ 1\.4 \* dt/.test(quickInput) && /this\.throttleTarget - 1\.8 \* dt/.test(quickInput), 'Q5 input: solo Casual 4.0/5.0 cruise 50% + Standard 1.4/1.8 rates');
  ok(/durationMs >= TOUCH_DOUBLE_HOLD_MS \? 'double' : 'tap'/.test(quickInput) && /queueShot\(released\.durationMs\)/.test(quickInput) && /startExternalFire\('key'/.test(quickInput) && /releaseExternalFire\('key'/.test(quickInput) && /startExternalFire\('mouse'/.test(quickInput) && /releaseExternalFire\('mouse'/.test(quickInput), 'Q5 input: tap <450ms / hold-release >=450ms double for touch, keys, mouse');
  ok(/pointerType !== 'mouse'/.test(quickInput) && /e\.button !== 0/.test(quickInput) && /private onPointerUp = \(e: PointerEvent\): void => \{\s*if \(e\.pointerType !== 'mouse'\) return;\s*if \(e\.button !== 0\) return;/.test(quickInput) && /closest\('button, a, \.overlay, input, select, textarea, label, #touch-controls, #qmOnlineTop'\)/.test(quickInput), 'Q5 input: mouse click fires only on canvas/background; right-button release ignored');
  ok(/if \(e\.ctrlKey \|\| e\.metaKey \|\| e\.altKey\) return;/.test(quickInput) && /if \(isTextEntryTarget\(target\)\) return;/.test(quickInput) && /if \(e\.repeat\) return;/.test(quickInput) && /if \(isControlTarget\(target\)\) \{\s*if \(activation\) return;/.test(quickInput) && !/KeyG/.test(quickInput), 'Q5 input: Q4 guards kept + G double removed');
  ok(/MOVE_KEYS = new Set\(\['KeyW', 'KeyS', 'KeyA', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'\]\)/.test(quickInput) && /CAMERA_KEYS = new Set\(\['KeyQ', 'KeyE', 'KeyZ', 'KeyX'\]\)/.test(quickInput) && /e\.code === 'KeyC' \|\| e\.code === 'KeyV'/.test(quickInput) && /onCameraCycle\?\.\(\)/.test(quickInput) && /onCameraReset\?\.\(\)/.test(quickInput) && /cameraAxes\(\)/.test(quickInput), 'Q5 input: solo move/camera key map (Q/E/Z/X/C/V hooks)');
  ok(/this\.touch\.reset\(\)/.test(quickInput) && /touch\.cancelAll\('clear'\)/.test(quickInput) && /pointercancel/.test(quickInput) && /lostpointercapture/.test(quickInput) && /visibilitychange/.test(quickInput), 'Q5 input: hold cancel on reset/clear/cancel/lostcapture/visibility');
  ok(/fireHoldState\(\)/.test(quickInput) && /debugState\(\)/.test(quickInput) && /scheme: this\.scheme/.test(quickInput) && /fireEdges: this\.fireEdges/.test(quickInput) && /lastFire: this\.lastQueuedFire/.test(quickInput), 'Q5 input: debug shape scheme/throttle/rudder/fireHeld/fireEdges/lastFire');

  ok(/this\.doubleReloadPort = true;/.test(quickView) && /this\.doubleReloadStar = true;/.test(quickView) && /doubleReloadForSelf\(\)/.test(quickView) && /projectFoePoint\(/.test(quickView) && /cameraBearingTo\(/.test(quickView) && /setDuelCamera\(mode, lookYaw, zoom\)/.test(quickView), 'Q5 view: authoritative double flags + projection/camera/double-reload wrappers');

  // quickMain wiring.
  ok(/from '\.\/quick\/hud\.ts'/.test(quickMain) && /quickBroadsideHud\(/.test(quickMain) && /quickChargeHud\(/.test(quickMain) && /setPips\(portPips, hud\.port\.loaded\)/.test(quickMain) && /setPips\(starPips, hud\.star\.loaded\)/.test(quickMain), 'Q5 HUD: pure helper drives pips/cues');
  ok(/selfHullFill\.style\.width/.test(quickMain) && /selfHullFill\.classList\.toggle\('low'/.test(quickMain) && /selfHullNum\.textContent/.test(quickMain) && /portState\.textContent = hud\.port\.cueText/.test(quickMain) && /starState\.textContent = hud\.star\.cueText/.test(quickMain) && /doubleReload = v\.doubleReloadForSelf\(\)/.test(quickMain), 'Q5 HUD: hull bars/low/numbers + side cue text + double-reload');
  ok(/throttleFill\.style\.width/.test(quickMain) && /throttleVal\.textContent = `\$\{throttlePct\}%`/.test(quickMain) && /\* 1\.94384\)\.toFixed\(0\)\} kn/.test(quickMain) && /HDG \$\{String\(hdg\)\.padStart\(3, '0'\)\}°/.test(quickMain) && /const seaAng = Math\.atan2/.test(quickMain) && /vaneEl\.style\.transform = `rotate\(/.test(quickMain), 'Q5 HUD: throttle %, speed kn, heading, sea vane');
  ok(/const hold = input\.fireHoldState\(\)/.test(quickMain) && /quickChargeHud\(/.test(quickMain) && /fireChargeLabel\.textContent = charge\.label/.test(quickMain) && /fireCharge\.classList\.toggle\('ready', charge\.ready\)/.test(quickMain) && /charge\.ready && !chargeReadySent/.test(quickMain) && /audio\.chargeReady\(\)/.test(quickMain), 'Q5 HUD: fire charge labels + ready pulse + one-shot audio cue');
  ok(/projectFoePoint\(13\)/.test(quickMain) && /projectFoePoint\(8\)/.test(quickMain) && /enemyMarkerDist\.textContent = hud\.markerCue/.test(quickMain) && /cameraBearingTo\(model\.foe\.x, model\.foe\.z\)/.test(quickMain) && /const hideFoe = model\.foe\.dead \|\| phase === 'sinking' \|\| phase === 'result'/.test(quickMain), 'Q5 HUD: enemy marker projected + arrow offscreen + hidden when dead/sinking/result');
  ok(/const showHud = phase === 'countdown' \|\| phase === 'racing' \|\| phase === 'sinking';/.test(quickMain) && /hud\.hidden = !showHud;/.test(quickMain) && /if \(before === 'racing' && fsm\.phase !== 'racing'\)[\s\S]{0,400}fireCharge\.hidden = true;[\s\S]{0,200}enemyMarker\.hidden = true;[\s\S]{0,200}enemyArrow\.hidden = true;/.test(quickMain), 'Q5 HUD: visible countdown/racing/sinking only; cues cleared leaving racing');
  ok(/const coarse = typeof window\.matchMedia === 'function' && window\.matchMedia\('\(pointer: coarse\)'\)\.matches;/.test(quickMain) && /const fine = typeof window\.matchMedia === 'function' && window\.matchMedia\('\(any-pointer: fine\)'\)\.matches;/.test(quickMain) && /return coarse \|\| \(!fine && \(navigator\.maxTouchPoints \?\? 0\) > 0\);/.test(quickMain) && !/return coarse \|\| \(navigator\.maxTouchPoints/.test(quickMain), 'Q5 touch detection: coarse OR (no fine AND maxTouchPoints) keeps hybrid laptops desktop');
  ok(/const fineQuery = window\.matchMedia\('\(any-pointer: fine\)'\);/.test(quickMain) && /coarseQuery\.addEventListener\('change', onPointerMediaChange\)/.test(quickMain) && /fineQuery\.addEventListener\('change', onPointerMediaChange\)/.test(quickMain) && /function syncDeviceUi\(\)[\s\S]{0,500}document\.body\.classList\.toggle\('touch-input', touchCapable\)/.test(quickMain) && /touchEl\.hidden = !touchCapable;/.test(quickMain) && /hintEl\.hidden = touchCapable;/.test(quickMain), 'Q5 touch detection: syncDeviceUi class/hint/touch + media change listeners');
  ok(/function syncOrientation\(\): void \{\s*syncDeviceUi\(\);/.test(quickMain) && /const onPointerMediaChange = \(\): void => \{\s*input\.clear\(\);\s*syncOrientation\(\);\s*syncDeviceUi\(\);\s*\};/.test(quickMain), 'Q5 touch detection: orientation + pointer media change resync UI/input');
  ok(/let camMode: 'chase' \| 'wide' \| 'tactical' = 'chase';/.test(quickMain) && /let camLook = 0;/.test(quickMain) && /let camZoom = 1;/.test(quickMain) && /function cycleCamera\(\): void \{[\s\S]{0,420}showToast\(`CAMERA: \$\{camMode\.toUpperCase\(\)\}`\)/.test(quickMain) && /function resetCameraChase\(\): void \{[\s\S]{0,300}showToast\('CAMERA: CHASE'\)/.test(quickMain), 'Q5 camera: local cycle/reset + CAMERA toast');
  ok(/function applyCamera\(\): void \{\s*view\?\.setCamera\(camMode, camLook, camZoom\);\s*\}/.test(quickMain) && /onCameraCycle: \(\) => cycleCamera\(\)/.test(quickMain) && /onCameraReset: \(\) => resetCameraChase\(\)/.test(quickMain) && /const axes = input\.cameraAxes\(\)/.test(quickMain) && /v\.setCamera\(camMode, camLook, camZoom\)/.test(quickMain), 'Q5 camera: input hooks + per-frame camera axes applied locally');
  ok(/camBtn\.addEventListener\('click', \(\) => \{\s*startAudio\(\);\s*cycleCamera\(\);/.test(quickMain) && /camResetBtn\.addEventListener\('click', \(\) => \{\s*startAudio\(\);\s*resetCameraChase\(\);/.test(quickMain) && /camBtn\.addEventListener\('pointerdown', \(e\) => \{ e\.preventDefault\(\); e\.stopPropagation\(\); \}\);/.test(quickMain), 'Q5 camera: touch CAM/reset buttons wired without firing');
  ok(/camera: Object\.freeze\(\{ mode: camMode, lookYaw: camLook, zoom: camZoom \}\)/.test(quickMain) && /function resetCameraState\(\): void \{/.test(quickMain) && /input\.resetInputState\(\);\s*resetCameraState\(\);/.test(quickMain), 'Q5 camera: debug camera state + reset per match');
  ok(/input\.read\(true, racing\)/.test(quickMain) && /input\.read\(false, true\)/.test(quickMain) && /input\.clearFire\(\)/.test(quickMain) && /input\.clear\(\)/.test(quickMain) && /input\.resetInputState\(\)/.test(quickMain), 'Q5 input wiring: host reads fire, guest axes-only, clear/reset lifecycle');
  ok(/quick\.hud|hold 0\.45 s|galetide\.duel\.casual\.v1/.test(readme) && /Quick Match: W\/S throttle · A\/D steer · SPACE \/ F \/ click fire/.test(indexHtml) && indexHtml.includes('tap FIRE, hold 0.45s, release for a double-shot') && !/tap or hold FIRE/.test(indexHtml) && !/Quick Match: W\/S throttle · A\/D steer · F\/Space fire · G double-shot/.test(indexHtml) && !/SLOW|DOUBLE, LEAVE/.test(indexHtml.match(/Quick Match:[^<]*/)?.[0] ?? ''), 'Q5 copy: README + menu Settings reflect solo controls/HUD (tap single, hold release double), no G/DOUBLE/SLOW');
}


// ---------- Q6: session lifecycle & match stability static/copy contracts ----------
{
  const q6Root = new URL('../', import.meta.url);
  const read = (rel: string): string => readFileSync(new URL(rel, q6Root), 'utf8');
  const quickHtml = read('quick.html');
  const quickMain = read('src/quickMain.ts');
  const quickCopy = read('src/quick/copy.ts');
  const quickFsm = read('src/net/sessionFsm.ts');
  const readme = read('README.md');

  // FSM neutral lifecycle + interrupt + countdown sync + attempt bump.
  ok(quickFsm.includes('| \'interrupted\';') && quickFsm.includes("export function guestCountdownMsForRtt("), 'Q6 fsm: interrupted error code + RTT countdown helper');
  ok(/event\.id === 'peerLost' && next\.role === 'guest'[\s\S]{0,160}toPreflight\('disconnected', \{ closeRoom: true, notify: 'disconnected' \}\)/.test(quickFsm), 'Q6 fsm: guest peerLost exits neutrally instead of conceding');
  const peerLostBlock = quickFsm.slice(quickFsm.indexOf("if (event.id === 'peerLost'"), quickFsm.indexOf("if (event.id === 'idleWarn'"));
  ok(peerLostBlock.length > 0 && !/concede\(/.test(peerLostBlock), 'Q6 fsm: peerLost never calls concede');
  const socketBlock = quickFsm.slice(quickFsm.indexOf("case 'socketClosed'"), quickFsm.indexOf("case 'roomError'"));
  const roomErrBlock = quickFsm.slice(quickFsm.indexOf("case 'roomError'"), quickFsm.indexOf("case 'finishReceived'"));
  ok(!/concede\(/.test(socketBlock) && !/concede\(/.test(roomErrBlock) && /toPreflight\(closeErr, \{ closeRoom: true, notify: closeErr \}\)/.test(socketBlock) && /toPreflight\(errCode, \{ closeRoom: true, notify: errCode \}\)/.test(roomErrBlock), 'Q6 fsm: racing socketClosed/roomError exit neutrally (no concede)');
  ok(/next\.attemptId = state\.attemptId \+ 1;/.test(quickFsm) && /case 'interrupt':[\s\S]{0,320}toPreflight\('interrupted'/.test(quickFsm), 'Q6 fsm: excerpt/interrupt bump attempt + preflight interrupted');
  ok(/countdownMs\?: number/.test(quickFsm) && /event\.countdownMs/.test(quickFsm) && /Math\.max\(0, Math\.min\(cfg\.countdownMs, rawMs\)\)/.test(quickFsm), 'Q6 fsm: startReceived honors clamped countdownMs');
  ok(/return Math\.max\(0, Math\.min\(countdownMs, countdownMs - Math\.round\(rttMs \/ 2\)\)\);/.test(quickFsm), 'Q6 fsm: guestCountdownMsForRtt subtracts half RTT');

  // quickMain: leave confirm cleanup, matched guard, ping before ready, frame drop, finish ignore, hidden/away, timers.
  ok(/if \(fsm\.phase !== before\) \{\s*leaveConfirmOpen = false;/.test(quickMain), 'Q6 leaveConfirm: cleared on every phase transition in dispatch');
  ok(/if \(msg\.t === 'matched'\) \{\s*if \(fsm\.phase !== 'queued' \|\| fsm\.attemptId !== attempt\) return;/.test(quickMain), 'Q6 lobby: matched guarded by phase+attempt before mutating state/view');
  ok(/if \(msg\.t === 'queued'\) \{\s*if \(fsm\.phase !== 'queued' \|\| fsm\.attemptId !== attempt\) return;/.test(quickMain), 'Q6 lobby: queued guarded by phase+attempt');
  ok(/if \(fsm\.role === 'guest' && fsm\.phase === 'roomConnecting'\) sendGuestPingNow\(\);\s*dispatch\(\{ t: 'peerJoined', attemptId: attempt \}\)/.test(quickMain) && /function sendGuestPingNow\(\): void \{[\s\S]{0,300}room\.send\(\{ v: 1, t: 'ctrl', c: 'ping'/.test(quickMain), 'Q6 countdown: guest sends ping before ready on peer join');
  ok(/guestCountdownMsForRtt\(rtt, DEFAULT_CONFIG\.countdownMs\)/.test(quickMain) && /dispatch\(\{ t: 'startReceived', countdownMs:/.test(quickMain), 'Q6 countdown: guest startReceived uses measured RTT countdownMs');
  ok(/const badRoomFrame = \(\): void => \{\s*if \(fsm\.phase !== 'racing' && fsm\.phase !== 'sinking'\) dispatch\(\{ t: 'roomError', code: 'network', attemptId: attempt \}\);\s*\};/.test(quickMain) && (quickMain.match(/badRoomFrame\(\);/g) ?? []).length >= 3 && /if \(!v\.ok\) \{\s*if \(fsm\.phase !== 'racing' && fsm\.phase !== 'sinking'\) dispatch\(\{ t: 'roomError', code: 'network', attemptId: attempt \}\);\s*return;\s*\}/.test(quickMain), 'Q6 frames: malformed/invalid room frames drop while racing/sinking but error pre-race');
  ok(/if \(msg\.c === 'start'\) \{\s*if \(msg\.seed !== [\s\S]{0,220}if \(fsm\.phase !== 'racing' && fsm\.phase !== 'sinking'\) dispatch\(\{ t: 'roomError', code: 'version_mismatch', attemptId: attempt \}\);\s*return;/.test(quickMain), 'Q6 frames: invalid guest start drops while racing/sinking instead of ending the match');
  ok(/\} else \{\s*if \(fsm\.phase !== 'connecting' && fsm\.phase !== 'queued'\) return;/.test(quickMain), 'Q6 lobby: lobbyError guarded to connecting/queued phases');
  ok(/errCode !== 'relay_unavailable' && \(fsm\.phase === 'racing' \|\| fsm\.phase === 'sinking'\)\) return;/.test(quickMain), 'Q6 frames: transient error message ignored while racing/sinking');
  const finishFn = quickMain.slice(quickMain.indexOf('function onGuestFinish('), quickMain.indexOf('// ---------- UI ----------'));
  ok(finishFn.length > 0 && /if \(fsm\.attemptId !== attempt\) return;/.test(finishFn) && /if \(fsm\.phase !== 'racing'\) return;/.test(finishFn) && /invalidSemantic/.test(finishFn) && /Number\.isSafeInteger\(tick\)/.test(finishFn) && !finishFn.includes("roomError") && !finishFn.includes("room.close(1000, 'protocol')"), 'Q6 finish: early/duplicate/invalid guest finish (semantics/tick/phase/attempt) ignored silently, no protocol roomError');
  ok(/fsm\.phase === 'connecting' \|\| fsm\.phase === 'queued' \|\| fsm\.phase === 'matched' \|\|\s*fsm\.phase === 'roomConnecting' \|\| fsm\.phase === 'countdown'\s*\) \{\s*dispatch\(\{ t: 'interrupt', attemptId: fsm\.attemptId \}\)/.test(quickMain), 'Q6 hidden: pre-match phases interrupt to preflight');
  ok(/if \(document\.hidden\) \{\s*if \(fsm\.phase === 'preflight'\) dispatch\(\{ t: 'preflightFail', code: 'interrupted' \}\);/.test(quickMain), 'Q6 hidden: pending relay probe search cancels before startSearch');
  ok(/window\.addEventListener\('blur'[\s\S]{0,420}if \(fsm\.phase === 'countdown'\) \{\s*dispatch\(\{ t: 'interrupt', attemptId: fsm\.attemptId \}\);\s*return;\s*\}\s*if \(fsm\.phase !== 'racing'\) return;\s*showToast\('Focus lost/.test(quickMain), 'Q6 blur: countdown interrupts immediately; racing keeps 3s grace toast');
  const awayFn = quickMain.slice(quickMain.indexOf('function awayConcede('), quickMain.indexOf("window.addEventListener('keydown'"));
  ok(awayFn.length > 0 && !awayFn.includes('socketClosed') && /dispatch\(\{ t: 'surrender', attemptId: fsm\.attemptId \}\)/.test(awayFn), 'Q6 away: host fallback concedes authoritatively instead of neutral socketClosed');
  ok(/if \(msg\.c === 'ping'\) \{\s*room\.send\(\{ v: 1, t: 'ctrl', c: 'pong', id: msg\.id, ts: msg\.ts \}\);/.test(quickMain), 'Q6 countdown: host replies pong to guest ping during room setup');
  ok(/Error_COPY|interrupted/.test(quickCopy) === true && quickCopy.includes("network: 'Connection lost. Try again.'") && quickCopy.includes("relay_unavailable: 'Quick Match is unavailable right now'") && quickCopy.includes("version_mismatch: 'Please refresh to update Quick Match.'") && quickCopy.includes("rate_limited: 'Too many attempts — wait a moment and try again.'") && quickCopy.includes("oversize: 'Connection error. Please try again.'") && quickCopy.includes("busy: 'Quick Match is busy right now — try again shortly.'"), 'Q6 copy: neutral close-code error copy mapping present');

  ok(/const inMatch = fsm\.phase === 'racing';[\s\S]{0,140}if \(portrait && fsm\.phase === 'countdown'\)/.test(quickMain) === false && /if \(portrait && fsm\.phase === 'countdown'\) \{\s*input\.clear\(\);\s*dispatch\(\{ t: 'interrupt'/.test(quickMain), 'Q6 portrait: countdown interrupts pre-race before rotate overlay/grace');
  const armFn = quickMain.slice(quickMain.indexOf('function armAwayGrace('), quickMain.indexOf('function syncOrientation('));
  ok(!armFn.includes("phase === 'countdown'") && !armFn.includes('shortcut: countdown') && /if \(fsm\.phase !== 'racing'\) return;/.test(armFn), 'Q6 away: grace timer only concedes during racing, no countdown shortcut');
  ok(!/The match will be cancelled in 3 seconds/.test(quickMain) && /You will concede in 3 seconds if it stays upright\./.test(quickMain) && /if \(rotateActive && phase === 'racing'\)/.test(quickMain), 'Q6 rotate: racing-only rotate overlay with concede copy');
  ok(/function scheduleRoomClose\([\s\S]{0,520}const attempt = fsm\.attemptId;[\s\S]{0,80}const gen = roomGen;[\s\S]{0,240}if \(fsm\.attemptId !== attempt \|\| roomGen !== gen \|\| !room\.isOpen\) return;[\s\S]{0,260}room\.close\(1000, reason\);/.test(quickMain), 'Q6 timers: scheduleRoomClose guards attemptId + roomGen + isOpen');
  ok(/if \(runtimeTimers\.get\(id\)\?\.handle !== handle\) return;\s*runtimeTimers\.delete\(id\);\s*if \(fsm\.attemptId !== attempt\) return;/.test(quickMain), 'Q6 timers: stale timer callback cannot delete a newer timer handle for the same id');
  ok(!/setTimeout\(\(\) => room\.close/.test(quickMain) && !/window\.setTimeout\(\(\) => \{[\s\S]{0,100}room\.close/.test(quickMain), 'Q6 timers: no raw setTimeout room.close left');
  ok(/scheduleRoomClose\(80, 'surrender'\)/.test(quickMain) && /scheduleRoomClose\(60, source\)/.test(quickMain) && /scheduleRoomClose\(60, 'finish'\)/.test(quickMain), 'Q6 timers: all deferred room closes go through guarded helper');
  ok(/roomGen\+\+;\s*room\.open\(c,/.test(quickMain) && /room\.close\(1000, 'bye'\);\s*roomGen\+\+;/.test(quickMain), 'Q6 timers: roomGen bumps on room open/close');
  const offlineFn = quickMain.slice(quickMain.indexOf("window.addEventListener('offline'"), quickMain.indexOf("window.addEventListener('online'"));
  ok(!/forceOutcome/.test(offlineFn) && /dispatch\(\{ t: 'socketClosed', attemptId: fsm\.attemptId, closeCode: 1006 \}\)/.test(offlineFn), 'Q6 offline: local offline exits neutrally without fabricating finish');

  // Copy + README.
  ok(quickCopy.includes("interrupted: 'Cancelled — you left before the match started.'"), 'Q6 copy: interrupted error copy');
  ok(/<section id="qmCountdown"[\s\S]{0,500}Leaving, hiding or locking before the start cancels the match\./.test(quickHtml) && !/id="qmCountdown"[\s\S]{0,500}Leaving concedes the duel/.test(quickHtml), 'Q6 copy: countdown modal explains pre-start cancel');
  ok(quickHtml.includes('Leaving, hiding or locking before the start cancels the match; once racing, it concedes the duel.') && quickHtml.includes('No pause online. Leaving, hiding or locking before the start cancels the match; once racing, leaving, hiding or locking concedes the duel.'), 'Q6 copy: preflight/help explain pre-start cancel vs racing concede');
  ok(readme.includes('cancels the match before it starts') && readme.includes('Session lifecycle & connection loss') && readme.includes('Countdown start is synchronized client-only') && readme.includes('neutral “Connection lost”') && /Rotate to landscape/.test(readme), 'Q6 README: lifecycle, countdown sync, neutral loss, countdown cancel documented');
  ok(!/match will be cancelled in 3 seconds/i.test(quickMain + quickHtml), 'Q6 copy: no stale countdown-cancel-in-3s promise');
}

console.log(`selfcheck: ${checks} assertions passed`);

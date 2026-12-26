/**
 * Pure preference parsing/encoding and adaptive quality helpers for duel mode.
 * No DOM or storage access: callers own persistence and rendering.
 */

export type DuelQualityTier = 'high' | 'medium' | 'low';
export type DuelQualityPref = 'auto' | DuelQualityTier;
export type DuelMotionPref = 'auto' | 'reduce' | 'full';
export type DuelShakePref = 'off' | 'low' | 'full';

export const DUEL_QUALITY_KEY = 'galetide.duel.quality.v1';
export const DUEL_MOTION_KEY = 'galetide.duel.motion.v1';
export const DUEL_SHAKE_KEY = 'galetide.duel.shake.v1';
export const DUEL_SOUND_KEY = 'galetide.duel.sound.v1';
export const DUEL_MUTE_KEY = 'galetide.duel.mute.v1';
export const DUEL_CASUAL_KEY = 'galetide.duel.casual.v1';
export const DUEL_ONBOARDED_KEY = 'galetide.duel.onboarded.v1';

/** Absent or unrecognised values fall back to automatic quality. */
export function parseQualityPref(raw: string | null): DuelQualityPref {
  return raw === 'high' || raw === 'medium' || raw === 'low' || raw === 'auto' ? raw : 'auto';
}

export function encodeQualityPref(pref: DuelQualityPref): string {
  return pref;
}

/** Accepts legacy numeric values as well as the current names. */
export function parseMotionPref(raw: string | null): DuelMotionPref {
  if (raw === '1' || raw === 'reduce') return 'reduce';
  if (raw === '2' || raw === 'full') return 'full';
  return 'auto';
}

export function encodeMotionPref(pref: DuelMotionPref): string {
  return pref === 'reduce' ? '1' : pref === 'full' ? '2' : '0';
}

/** Accepts legacy numeric percentages as well as the current names. */
export function parseShakePref(raw: string | null): DuelShakePref {
  if (raw === '0' || raw === 'off') return 'off';
  if (raw === '50' || raw === 'low') return 'low';
  return 'full';
}

export function encodeShakePref(pref: DuelShakePref): string {
  return pref === 'off' ? '0' : pref === 'low' ? '50' : '100';
}

export function shakeScale(pref: DuelShakePref): number {
  return pref === 'off' ? 0 : pref === 'low' ? 0.5 : 1;
}

/** Integer 0..100; missing, blank or non-numeric input defaults to 55. */
export function parseSoundVolume(raw: string | null): number {
  if (raw === null || raw.trim() === '') return 55;
  const value = Number(raw);
  if (!Number.isFinite(value)) return 55;
  return Math.min(100, Math.max(0, Math.round(value)));
}

/** Encodes an integer 0..100; out-of-range clamps, non-finite defaults to 55. */
export function encodeSoundVolume(volume: number): string {
  if (!Number.isFinite(volume)) return '55';
  return String(Math.min(100, Math.max(0, Math.round(volume))));
}

export function parseMuted(raw: string | null): boolean {
  return raw === '1';
}

export function encodeMuted(muted: boolean): string {
  return muted ? '1' : '0';
}

/** Casual mode defaults ON; only an explicit stored `'0'` turns it off. */
export function parseCasualMode(raw: string | null): boolean {
  return raw !== '0';
}

export function encodeCasualMode(on: boolean): string {
  return on ? '1' : '0';
}

export function parseOnboarded(raw: string | null): boolean {
  return raw === '1';
}

export function effectiveReduceMotion(pref: DuelMotionPref, osReduce: boolean): boolean {
  return pref === 'reduce' ? true : pref === 'full' ? false : osReduce;
}

/** High needs HDR color-buffer support; unsupported devices fall back to Medium. */
export function clampQualityPref(
  pref: DuelQualityPref,
  opts: { coarse?: boolean; canHigh?: boolean },
): DuelQualityPref {
  if (pref === 'high' && opts.canHigh === false) return 'medium';
  return pref;
}

/** Boot tier: forced low wins, then an explicit preference, then heuristics. */
export function bootQuality(
  pref: DuelQualityPref,
  opts: { lowOverride?: boolean; coarse?: boolean; lowCores?: boolean; canHigh?: boolean },
): DuelQualityTier {
  if (opts.lowOverride) return 'low';
  const effective = clampQualityPref(pref, opts);
  if (effective !== 'auto') return effective;
  if (opts.coarse) return opts.lowCores ? 'low' : 'medium';
  return opts.lowCores || opts.canHigh === false ? 'medium' : 'high';
}

/** Render-resolution multiplier, capped per tier and floored at 0.5. */
export function qualityDpr(tier: DuelQualityTier, dpr: number): number {
  const safe = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const cap = tier === 'high' ? 1.5 : tier === 'medium' ? 1 : 0.75;
  return Math.max(0.5, Math.min(safe, cap));
}

export function qualityPostfx(tier: DuelQualityTier): boolean {
  return tier === 'high';
}

export function qualityFxScale(tier: DuelQualityTier): number {
  return tier === 'low' ? 0.5 : 1;
}

export function qualityFpsCap(tier: DuelQualityTier): 30 | 60 {
  return tier === 'low' ? 30 : 60;
}

/** 1ms tolerance absorbs sub-ms rAF timestamp jitter on 120Hz panels. */
export function fpsFrameDue(lastRenderMs: number, nowMs: number, capFps: number): boolean {
  if (!Number.isFinite(lastRenderMs) || lastRenderMs <= 0) return true;
  if (!Number.isFinite(nowMs)) return false;
  if (!Number.isFinite(capFps) || capFps <= 0) return true;
  const interval = 1000 / capFps;
  if (!Number.isFinite(interval) || interval <= 1) return true;
  return nowMs - lastRenderMs >= interval - 1;
}

export const MAX_FRAME_DT_SECONDS = 0.05;

export function clampFrameDt(rawMs: number): number {
  if (!Number.isFinite(rawMs) || rawMs <= 0) return 0;
  return Math.min(MAX_FRAME_DT_SECONDS, rawMs / 1000);
}

/**
 * A rendered interval above the slow threshold can be a pacing beat (e.g. 75Hz
 * display with a 60fps cap renders every 2nd tick) instead of GPU slowness.
 */
export function isGatePacedBeat(medianMs: number, tier: DuelQualityTier, tickMs?: number): boolean {
  if (tickMs === undefined || !Number.isFinite(tickMs) || tickMs <= 0) return false;
  if (!Number.isFinite(medianMs) || medianMs <= 24) return false;
  const capInterval = 1000 / qualityFpsCap(tier);
  if (tickMs >= capInterval - 1) return false;
  const ticks = Math.round(medianMs / tickMs);
  const expected = Math.ceil((capInterval - 1) / tickMs);
  return (
    ticks === expected &&
    ticks >= 2 &&
    Math.abs(medianMs - ticks * tickMs) <= Math.max(1.5, tickMs * 0.1)
  );
}

export function qualityAnisotropy(tier: DuelQualityTier): 1 | 2 | 4 {
  return tier === 'high' ? 4 : tier === 'medium' ? 2 : 1;
}

export interface QualityLod {
  skyWidthSegments: number;
  skyHeightSegments: number;
  skyCloudOctaves: number;
  skyScudOctaves: number;
  oceanRings: number;
  oceanSectors: number;
}

/** High values are the legacy scene constants and must stay exact. */
export function qualityLod(tier: DuelQualityTier): QualityLod {
  if (tier === 'low') {
    return {
      skyWidthSegments: 24,
      skyHeightSegments: 14,
      skyCloudOctaves: 3,
      skyScudOctaves: 2,
      oceanRings: 80,
      oceanSectors: 64,
    };
  }
  if (tier === 'medium') {
    return {
      skyWidthSegments: 32,
      skyHeightSegments: 20,
      skyCloudOctaves: 4,
      skyScudOctaves: 3,
      oceanRings: 112,
      oceanSectors: 96,
    };
  }
  return {
    skyWidthSegments: 32,
    skyHeightSegments: 20,
    skyCloudOctaves: 4,
    skyScudOctaves: 3,
    oceanRings: 150,
    oceanSectors: 128,
  };
}

export const MAX_AUTO_UPGRADES = 2;

export interface QualityMonitor {
  pref: DuelQualityPref;
  tier: DuelQualityTier;
  pending: DuelQualityTier | null;
  samples: number[];
  slowWindows: number;
  fastWindows: number;
  lastChangeAt: number;
  changes: number;
  downgrades: number;
  upgrades: number;
  outliers: number;
  cooldownUntil: number;
  coarse: boolean;
  canHigh: boolean;
}

export function makeQualityMonitor(
  pref: DuelQualityPref,
  tier: DuelQualityTier,
  opts: { coarse?: boolean; canHigh?: boolean } = {},
): QualityMonitor {
  return {
    pref,
    tier,
    pending: null,
    samples: [],
    slowWindows: 0,
    fastWindows: 0,
    lastChangeAt: 0,
    changes: 0,
    downgrades: 0,
    upgrades: 0,
    outliers: 0,
    cooldownUntil: 0,
    coarse: !!opts.coarse,
    canHigh: opts.canHigh !== false,
  };
}

export function resetQualityWindow(m: QualityMonitor): void {
  m.samples = [];
  m.slowWindows = 0;
  m.fastWindows = 0;
}

/**
 * Samples one active rendered frame (ms, after the FPS cap). Every 60 valid
 * frames (0 < frameMs <= 250), classifies the median window: >24ms slow,
 * >36ms very slow, <14ms fast. A slow window resets fastWindows and vice versa.
 * Auto mode queues one-tier steps after cooldown: down on very slow / 2 slow
 * windows; up on 8 fast windows, at most MAX_AUTO_UPGRADES and never to High
 * on coarse or non-HDR devices. A gate-paced beat on displays faster than the
 * cap (tickMs) counts as neutral, not slow. Inactive calls clear the window but
 * keep pending.
 */
export function observeQualityFrame(
  m: QualityMonitor,
  frameMs: number,
  nowMs: number,
  active: boolean,
  tickMs?: number,
): void {
  if (!active) {
    resetQualityWindow(m);
    return;
  }
  if (!Number.isFinite(frameMs) || frameMs <= 0) return;
  if (frameMs > 250) {
    m.outliers++;
    return;
  }

  m.samples.push(frameMs);
  if (m.samples.length < 60) return;

  const sorted = m.samples.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const median =
    sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  m.samples = [];

  const paced = isGatePacedBeat(median, m.tier, tickMs);
  const slow = median > 24 && !paced;
  const verySlow = median > 36 && !paced;
  const fast = median < 14;
  if (slow) {
    m.slowWindows++;
    m.fastWindows = 0;
  } else if (fast) {
    m.fastWindows++;
    m.slowWindows = 0;
  }

  if (m.pref !== 'auto' || m.pending !== null) return;
  if (nowMs < m.cooldownUntil) return;

  if (verySlow || m.slowWindows >= 2) {
    if (m.tier === 'high') m.pending = 'medium';
    else if (m.tier === 'medium') m.pending = 'low';
  } else if (m.fastWindows >= 8 && m.upgrades < MAX_AUTO_UPGRADES) {
    if (m.tier === 'low') m.pending = 'medium';
    else if (m.tier === 'medium' && !m.coarse && m.canHigh) m.pending = 'high';
  }
}

/**
 * Applies a queued tier, starts a 10s cooldown and records the direction.
 * Downgrades may repeat after cooldown; upgrades are capped per preference window.
 */
export function commitPendingQuality(m: QualityMonitor, nowMs: number): DuelQualityTier | null {
  if (m.pending === null) return null;
  const order: DuelQualityTier[] = ['low', 'medium', 'high'];
  const previous = order.indexOf(m.tier);
  const next = order.indexOf(m.pending);
  m.tier = m.pending;
  m.pending = null;
  resetQualityWindow(m);
  m.changes++;
  if (next > previous) m.upgrades++;
  else if (next < previous) m.downgrades++;
  m.lastChangeAt = nowMs;
  m.cooldownUntil = nowMs + 10000;
  return m.tier;
}

/**
 * Explicit choices apply immediately and clear the automatic-change budget.
 * Choosing auto keeps the current tier, clears the budget and lifts cooldown.
 */
export function setQualityPreference(
  m: QualityMonitor,
  pref: DuelQualityPref,
  nowMs: number,
): DuelQualityTier | null {
  m.pref = pref;
  m.pending = null;
  resetQualityWindow(m);
  m.changes = 0;
  m.downgrades = 0;
  m.upgrades = 0;
  if (pref === 'auto') {
    m.cooldownUntil = nowMs;
    return null;
  }
  m.tier = pref;
  m.cooldownUntil = nowMs + 10000;
  return pref;
}

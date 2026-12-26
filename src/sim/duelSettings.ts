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

/** Boot tier: forced low wins, then an explicit preference, then heuristics. */
export function bootQuality(
  pref: DuelQualityPref,
  opts: { lowOverride?: boolean; coarse?: boolean; lowCores?: boolean },
): DuelQualityTier {
  if (opts.lowOverride) return 'low';
  if (pref !== 'auto') return pref;
  return opts.coarse || opts.lowCores ? 'medium' : 'high';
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

export interface QualityMonitor {
  pref: DuelQualityPref;
  tier: DuelQualityTier;
  pending: DuelQualityTier | null;
  samples: number[];
  slowWindows: number;
  fastWindows: number;
  lastChangeAt: number;
  changes: number;
  cooldownUntil: number;
}

export function makeQualityMonitor(pref: DuelQualityPref, tier: DuelQualityTier): QualityMonitor {
  return {
    pref,
    tier,
    pending: null,
    samples: [],
    slowWindows: 0,
    fastWindows: 0,
    lastChangeAt: 0,
    changes: 0,
    cooldownUntil: 0,
  };
}

/**
 * Samples one active frame (ms). Every 60 valid frames (0 < frameMs <= 250),
 * classifies the median window: >24ms slow, >36ms very slow, <14ms fast.
 * A slow window resets fastWindows and vice versa; normal windows keep both.
 * Only auto mode with no pending change, outside cooldown and under 2 changes
 * may queue a one-tier step (down on very slow or 2 slow windows, up on 8 fast).
 * Inactive calls drop samples and window counters but keep a pending change.
 */
export function observeQualityFrame(
  m: QualityMonitor,
  frameMs: number,
  nowMs: number,
  active: boolean,
): void {
  if (!active) {
    m.samples = [];
    m.slowWindows = 0;
    m.fastWindows = 0;
    return;
  }
  if (!Number.isFinite(frameMs) || frameMs <= 0 || frameMs > 250) return;

  m.samples.push(frameMs);
  if (m.samples.length < 60) return;

  const sorted = m.samples.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const median =
    sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  m.samples = [];

  const slow = median > 24;
  const verySlow = median > 36;
  const fast = median < 14;
  if (slow) {
    m.slowWindows++;
    m.fastWindows = 0;
  } else if (fast) {
    m.fastWindows++;
    m.slowWindows = 0;
  }

  if (m.pref !== 'auto' || m.pending !== null) return;
  if (nowMs < m.cooldownUntil || m.changes >= 2) return;

  if (verySlow || m.slowWindows >= 2) {
    if (m.tier === 'high') m.pending = 'medium';
    else if (m.tier === 'medium') m.pending = 'low';
  } else if (m.fastWindows >= 8) {
    if (m.tier === 'low') m.pending = 'medium';
    else if (m.tier === 'medium') m.pending = 'high';
  }
}

/**
 * Applies a queued tier, starts a 10s cooldown and consumes one of the two
 * automatic-change slots. Returns the new tier, or null if nothing was queued.
 */
export function commitPendingQuality(m: QualityMonitor, nowMs: number): DuelQualityTier | null {
  if (m.pending === null) return null;
  m.tier = m.pending;
  m.pending = null;
  m.samples = [];
  m.slowWindows = 0;
  m.fastWindows = 0;
  m.changes++;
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
  m.samples = [];
  m.slowWindows = 0;
  m.fastWindows = 0;
  m.changes = 0;
  if (pref === 'auto') {
    m.cooldownUntil = nowMs;
    return null;
  }
  m.tier = pref;
  m.cooldownUntil = nowMs + 10000;
  return pref;
}

// Pure snapshot clock/interpolation for O4 (no browser APIs, no clocks, no timers).
import type { SnapMsg, SnapShip, SnapShell, SnapOutcome } from './protocol.ts';

export const TICK_MS = 1000 / 60;
export const INTERP_DELAY_TICKS = 6; // 100 ms
export const EXTRAP_CAP_TICKS = 5; // 83 ms
export const ESTIMATE_CAP_TICKS = 6;
export const SNAP_BUFFER_MAX = 3;

export interface SnapBuffer {
  snaps: SnapMsg[];
  latestRecvMs: number;
}

export interface ClockTarget {
  renderTick: number;
  estimatedNowTick: number;
  mode: 'hold' | 'interpolate' | 'extrapolate';
  extrapTicks: number;
  latestTick: number;
}

export function emptySnapBuffer(): SnapBuffer {
  return { snaps: [], latestRecvMs: 0 };
}

export function pushSnapshot(buf: SnapBuffer, snap: SnapMsg, recvMs: number): SnapBuffer {
  const snaps = buf.snaps.slice();
  const at = snaps.findIndex((s) => s.tick === snap.tick);
  if (at >= 0) snaps[at] = snap;
  else snaps.push(snap);
  snaps.sort((a, b) => a.tick - b.tick);
  const trimmed = snaps.slice(-SNAP_BUFFER_MAX);
  return { snaps: trimmed, latestRecvMs: recvMs };
}

export function isStaleSnapshot(buf: SnapBuffer, snap: SnapMsg): boolean {
  const last = buf.snaps[buf.snaps.length - 1];
  return !!last && snap.tick < last.tick;
}

export function computeClock(buf: SnapBuffer, nowMs: number, outcome: SnapOutcome | null = null): ClockTarget {
  const snaps = buf.snaps;
  if (snaps.length === 0) {
    return { renderTick: 0, estimatedNowTick: 0, mode: 'hold', extrapTicks: 0, latestTick: 0 };
  }
  const latest = snaps[snaps.length - 1]!;
  const oldest = snaps[0]!;
  const base = outcome ? Math.min(latest.tick, outcome.tick) : latest.tick;
  const elapsed = Math.max(0, nowMs - buf.latestRecvMs);
  const e = elapsed / TICK_MS;
  const estimatedNowTick = base + Math.min(e, ESTIMATE_CAP_TICKS);
  let target = Math.min(base + EXTRAP_CAP_TICKS, estimatedNowTick, base + e - INTERP_DELAY_TICKS);
  if (outcome) target = Math.min(target, outcome.tick);
  if (target < oldest.tick && e < INTERP_DELAY_TICKS) target = oldest.tick;
  const clamped = outcome ? Math.min(outcome.tick, Math.max(oldest.tick, target)) : Math.max(oldest.tick, target);
  const extrapTicks = Math.max(0, clamped - base);
  const mode: ClockTarget['mode'] = clamped > base ? 'extrapolate' : clamped === base ? 'hold' : 'interpolate';
  return { renderTick: clamped, estimatedNowTick, mode, extrapTicks, latestTick: base };
}

export function lerp(a: number, b: number, alpha: number): number {
  return a + (b - a) * alpha;
}

export function lerpAngle(a: number, b: number, alpha: number): number {
  const TAU = Math.PI * 2;
  let d = (b - a) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return a + d * alpha;
}

export function interpolateShip(a: SnapShip, b: SnapShip, alpha: number): SnapShip {
  return {
    x: lerp(a.x, b.x, alpha),
    y: lerp(a.y, b.y, alpha),
    z: lerp(a.z, b.z, alpha),
    yaw: lerpAngle(a.yaw, b.yaw, alpha),
    speed: lerp(a.speed, b.speed, alpha),
    throttle: lerp(a.throttle, b.throttle, alpha),
    rudder: lerp(a.rudder, b.rudder, alpha),
    hull: a.hull,
    reloadPort: lerp(a.reloadPort, b.reloadPort, alpha),
    reloadStar: lerp(a.reloadStar, b.reloadStar, alpha),
    dead: a.dead,
    sinkT: lerp(a.sinkT, b.sinkT, alpha),
  };
}

export function extrapolateShip(snap: SnapShip, ticks: number, dt: number): SnapShip {
  if (snap.dead || ticks <= 0) return { ...snap };
  const t = ticks * dt;
  const yaw = snap.yaw;
  return {
    ...snap,
    x: snap.x + Math.sin(yaw) * snap.speed * t,
    z: snap.z + Math.cos(yaw) * snap.speed * t,
  };
}

export function sampleShipPair(
  buf: SnapBuffer,
  tick: number,
  slot: 0 | 1,
): { ship: SnapShip; mode: 'hold' | 'interpolate' | 'extrapolate' } {
  const snaps = buf.snaps;
  const latest = snaps[snaps.length - 1]!;
  const oldest = snaps[0]!;
  if (tick >= latest.tick) {
    const ticks = Math.min(EXTRAP_CAP_TICKS, tick - latest.tick);
    return { ship: extrapolateShip(latest.ships[slot], ticks, 1 / 60), mode: ticks > 0 ? 'extrapolate' : 'hold' };
  }
  if (tick <= oldest.tick) return { ship: { ...oldest.ships[slot] }, mode: 'hold' };
  for (let i = 0; i < snaps.length - 1; i++) {
    const a = snaps[i]!;
    const b = snaps[i + 1]!;
    if (tick >= a.tick && tick <= b.tick) {
      const span = Math.max(1, b.tick - a.tick);
      const alpha = (tick - a.tick) / span;
      return { ship: interpolateShip(a.ships[slot], b.ships[slot], alpha), mode: 'interpolate' };
    }
  }
  return { ship: { ...latest.ships[slot] }, mode: 'hold' };
}

interface ShellMatch {
  a: number;
  b: number;
}

function matchShells(aSnaps: SnapShell[], bSnaps: SnapShell[], dtTicks: number): ShellMatch[] {
  const pairs: { a: number; b: number; d: number }[] = [];
  for (let i = 0; i < aSnaps.length; i++) {
    const a = aSnaps[i]!;
    const dt = dtTicks / 60;
    const px = a.x + a.vx * dt;
    const py = a.y + a.vy * dt;
    const pz = a.z + a.vz * dt;
    for (let j = 0; j < bSnaps.length; j++) {
      const b = bSnaps[j]!;
      if (b.owner !== a.owner) continue;
      // Small velocity term separates crossing shells that land on the same predicted point.
      const d = Math.hypot(b.x - px, b.y - py, b.z - pz) + 0.05 * Math.hypot(b.vx - a.vx, b.vy - a.vy, b.vz - a.vz);
      pairs.push({ a: i, b: j, d });
    }
  }
  // shortcut: greedy O(S^3) matching, snapshots are <=64 shells and 15 Hz; revisit if shell counts grow.
  pairs.sort((x, y) => x.d - y.d || x.a - y.a || x.b - y.b);
  const usedA = new Set<number>();
  const usedB = new Set<number>();
  const out: ShellMatch[] = [];
  for (const p of pairs) {
    if (usedA.has(p.a) || usedB.has(p.b)) continue;
    usedA.add(p.a);
    usedB.add(p.b);
    out.push({ a: p.a, b: p.b });
  }
  out.sort((x, y) => x.a - y.a || x.b - y.b);
  return out;
}

function interpolateShell(a: SnapShell, b: SnapShell, alpha: number): SnapShell {
  return {
    x: lerp(a.x, b.x, alpha),
    y: lerp(a.y, b.y, alpha),
    z: lerp(a.z, b.z, alpha),
    vx: lerp(a.vx, b.vx, alpha),
    vy: lerp(a.vy, b.vy, alpha),
    vz: lerp(a.vz, b.vz, alpha),
    owner: a.owner,
    damage: a.damage,
    age: lerp(a.age, b.age, alpha),
  };
}

function extrapolateShell(a: SnapShell, ticks: number): SnapShell {
  const t = ticks / 60;
  return { ...a, x: a.x + a.vx * t, y: a.y + a.vy * t, z: a.z + a.vz * t };
}

export function sampleShells(buf: SnapBuffer, tick: number): SnapShell[] {
  const snaps = buf.snaps;
  const latest = snaps[snaps.length - 1]!;
  const oldest = snaps[0]!;
  if (tick >= latest.tick) {
    const extra = Math.min(EXTRAP_CAP_TICKS, tick - latest.tick);
    return latest.shells.map((s) => extrapolateShell(s, extra));
  }
  if (tick <= oldest.tick) return oldest.shells.map((s) => ({ ...s }));
  for (let i = 0; i < snaps.length - 1; i++) {
    const a = snaps[i]!;
    const b = snaps[i + 1]!;
    if (tick < a.tick || tick > b.tick) continue;
    const span = Math.max(1, b.tick - a.tick);
    const alpha = (tick - a.tick) / span;
    const matches = matchShells(a.shells, b.shells, span);
    const out: SnapShell[] = [];
    const seenB = new Set<number>();
    for (const m of matches) {
      seenB.add(m.b);
      out.push(interpolateShell(a.shells[m.a]!, b.shells[m.b]!, alpha));
    }
    const back = (1 - alpha) * (span / 60);
    for (let j = 0; j < b.shells.length; j++) {
      if (seenB.has(j)) continue;
      const s = b.shells[j]!;
      out.push({
        ...s,
        x: s.x - s.vx * back,
        y: s.y - s.vy * back,
        z: s.z - s.vz * back,
        age: Math.max(0, s.age - back),
      });
    }
    return out;
  }
  return latest.shells.map((s) => ({ ...s }));
}

export interface TimelineSample {
  tick: number;
  ships: [SnapShip, SnapShip];
  shells: SnapShell[];
  mode: 'hold' | 'interpolate' | 'extrapolate';
  extrapTicks: number;
}

/** Sample both ships and shells on one world timeline. */
export function sampleTimeline(buf: SnapBuffer, tick: number): TimelineSample {
  const s0 = sampleShipPair(buf, tick, 0);
  const s1 = sampleShipPair(buf, tick, 1);
  const shells = sampleShells(buf, tick);
  const latestTick = buf.snaps[buf.snaps.length - 1]!.tick;
  const extrapTicks = Math.max(0, Math.min(EXTRAP_CAP_TICKS, tick - latestTick));
  return { tick, ships: [s0.ship, s1.ship], shells, mode: s0.mode, extrapTicks };
}

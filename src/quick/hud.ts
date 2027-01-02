// Pure Quick in-match HUD cue math copied from solo Broadside Duel (no DOM/window/net).
import {
  BROADSIDE_MAX_RANGE,
  BROADSIDE_MIN_RANGE,
  STANDARD_PLAYER_HANDLING,
  bearingTo,
  broadsideBearsWith,
  type BroadsideSide,
} from '../sim/duelShared.ts';

export const QUICK_DOUBLE_HOLD_MS = 450;

export interface SideCue {
  angleBearing: boolean;
  deg: number;
  turn: 'LEFT' | 'RIGHT';
}

export interface BroadsideHudSide {
  loaded: boolean;
  bears: boolean;
  fire: boolean;
  doubleReload: boolean;
  cueText: string;
}

export interface BroadsideHudInput {
  self: { x: number; z: number; yaw: number; reloadPort: number; reloadStar: number };
  foe: { x: number; z: number; dead?: boolean };
  doublePort?: boolean;
  doubleStar?: boolean;
  minAngle?: number;
  maxAngle?: number;
}

export interface QuickBroadsideHud {
  port: BroadsideHudSide;
  star: BroadsideHudSide;
  portCue: SideCue;
  starCue: SideCue;
  portBears: boolean;
  starBears: boolean;
  ready: boolean;
  inArc: boolean;
  inRange: boolean;
  dist: number;
  markerCue: string;
  markerReady: boolean;
  markerInArc: boolean;
  markerFarRange: boolean;
}

export interface ChargeHudInput {
  held: boolean;
  anyLoaded: boolean;
  ready: boolean;
  inArc: boolean;
  dist: number;
  doubleHoldMs?: number;
}

export interface ChargeHud {
  hidden: boolean;
  pct: number;
  label: string;
  ready: boolean;
}

const MIN_RANGE = BROADSIDE_MIN_RANGE;
const MAX_RANGE = BROADSIDE_MAX_RANGE;

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

/** Same angle guidance as solo `sideCue` in src/duelMain.ts. */
export function sideCue(side: BroadsideSide, ang: number, minAngle: number, maxAngle: number): SideCue {
  const eps = 1e-9;
  const a = side === 1 ? ang : -ang;
  const angleBearing = a >= minAngle - eps && a <= maxAngle + eps;
  let aim: number;
  if (side === 1) aim = ang < minAngle ? minAngle : ang > maxAngle ? maxAngle : ang;
  else aim = ang > -minAngle ? -minAngle : ang < -maxAngle ? -maxAngle : ang;
  let delta = ang - aim;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;
  return {
    angleBearing,
    deg: Math.max(1, Math.round((Math.abs(delta) * 180) / Math.PI)),
    turn: delta >= 0 ? 'LEFT' : 'RIGHT',
  };
}

function sideText(
  reload: number,
  bears: boolean,
  cue: SideCue,
  dist: number,
  doubleReload: boolean,
): BroadsideHudSide {
  const loaded = reload <= 0;
  let cueText: string;
  if (loaded) {
    if (!cue.angleBearing) cueText = `TURN ${cue.turn} ${cue.deg}°`;
    else if (dist < MIN_RANGE) cueText = 'TOO CLOSE';
    else if (dist > MAX_RANGE) cueText = 'TOO FAR';
    else cueText = 'FIRE';
  } else {
    cueText = `${Math.max(0, finiteOr(reload, 0)).toFixed(1)}s`;
  }
  return { loaded, bears, fire: loaded && bears, doubleReload, cueText };
}

export function quickBroadsideHud(input: BroadsideHudInput): QuickBroadsideHud {
  const self = input.self;
  const foe = input.foe;
  const sx = finiteOr(self.x, 0);
  const sz = finiteOr(self.z, 0);
  const syaw = finiteOr(self.yaw, 0);
  const fx = finiteOr(foe.x, 0);
  const fz = finiteOr(foe.z, 0);
  const ship = { x: sx, z: sz, yaw: syaw };
  const minAngle = input.minAngle ?? STANDARD_PLAYER_HANDLING.minAngle;
  const maxAngle = input.maxAngle ?? STANDARD_PLAYER_HANDLING.maxAngle;
  const dist = Math.hypot(fx - sx, fz - sz);
  const ang = bearingTo(ship as Parameters<typeof bearingTo>[0], fx, fz);
  const portCue = sideCue(1, ang, minAngle, maxAngle);
  const starCue = sideCue(-1, ang, minAngle, maxAngle);
  const bears = (side: BroadsideSide): boolean =>
    broadsideBearsWith(
      ship as Parameters<typeof broadsideBearsWith>[0],
      fx,
      fz,
      side,
      MIN_RANGE,
      MAX_RANGE,
      minAngle,
      maxAngle,
      1e-12,
    );
  const portBears = bears(1);
  const starBears = bears(-1);
  const portReload = Math.max(0, finiteOr(self.reloadPort, 0));
  const starReload = Math.max(0, finiteOr(self.reloadStar, 0));
  const port = sideText(portReload, portBears, portCue, dist, input.doublePort === true);
  const star = sideText(starReload, starBears, starCue, dist, input.doubleStar === true);
  const portReady = port.loaded;
  const starReady = star.loaded;
  const inArc = portCue.angleBearing || starCue.angleBearing;
  const inRange = dist >= MIN_RANGE && dist <= MAX_RANGE;
  const ready = (portBears && portReady) || (starBears && starReady);
  let markerCue = `ENEMY · ${Math.round(dist)}m`;
  if (ready) {
    markerCue = 'FIRE [SPACE]';
  } else if (inArc && !inRange) {
    markerCue = dist < MIN_RANGE ? 'TOO CLOSE' : 'TOO FAR';
  } else if (!inArc && (portReady || starReady)) {
    let pick = portCue;
    if (portReady && starReady) pick = portCue.deg <= starCue.deg ? portCue : starCue;
    else if (starReady) pick = starCue;
    markerCue = `TURN ${pick.turn} ${pick.deg}°`;
  }
  return {
    port,
    star,
    portCue,
    starCue,
    portBears,
    starBears,
    ready,
    inArc,
    inRange,
    dist,
    markerCue,
    markerReady: ready,
    markerInArc: inArc && !ready,
    markerFarRange: !inRange,
  };
}

/** Same charge labels/threshold as solo `updateHud` fire-charge block. */
export function quickChargeHud(elapsedMs: number | null, ctx: ChargeHudInput): ChargeHud {
  if (!ctx.held || elapsedMs === null) {
    return { hidden: true, pct: 0, label: 'HOLD FOR DOUBLE', ready: false };
  }
  const holdMs = Number.isFinite(ctx.doubleHoldMs) && (ctx.doubleHoldMs as number) > 0
    ? (ctx.doubleHoldMs as number)
    : QUICK_DOUBLE_HOLD_MS;
  const elapsed = Math.max(0, finiteOr(elapsedMs, 0)) / holdMs;
  const charged = elapsed >= 1;
  let label = ctx.anyLoaded ? 'HOLD FOR DOUBLE' : 'RELOADING — HOLD';
  if (charged) {
    if (ctx.ready) label = 'DOUBLE READY — RELEASE';
    else if (!ctx.anyLoaded) label = 'RELOADING — RELEASE';
    else if (!ctx.inArc) label = 'TURN TO AIM — RELEASE';
    else label = ctx.dist < MIN_RANGE ? 'TOO CLOSE — RELEASE' : 'TOO FAR — RELEASE';
  }
  return {
    hidden: false,
    pct: Math.min(1, elapsed) * 100,
    label,
    ready: charged && ctx.ready,
  };
}

// Pure O4 netcode: wire codecs, host authority, guest prediction/reconciliation.
// No browser APIs, clocks, timers, storage or networking (netcheck purity scan enforces this).
import { DEFAULT_CONFIG, RULESET_HASH, type NetConfig } from './config.ts';
import {
  byteLength,
  createInputTracker,
  ingestInput,
  round3,
  takeInputForTick,
  type CtrlFinishMsg,
  type CtrlStartMsg,
  type EvMsg,
  type InMsg,
  type InputTracker,
  type JsonObject,
  type MatchedMsg,
  type SnapMsg,
  type SnapOutcome,
  type SnapShell,
  type SnapShip,
} from './protocol.ts';
import {
  PVP_COUNTDOWN_TICKS,
  endPvp,
  makePvp,
  pvpOutcomeWire,
  slotOfSide,
  stepPvp,
  type PvpEvent,
  type PvpInput,
  type PvpLightningZone,
  type PvpOutcomeReason,
  type PvpSlot,
  type PvpState,
} from '../sim/pvp.ts';
import {
  ARENA_RADIUS,
  SHIP_ACCEL,
  SHIP_DECEL,
  SHIP_SPEED_MAX,
  SHIP_TURN_RATE,
  wrapAngle,
  type ShipSide,
  type ShipState,
} from '../sim/duelShared.ts';
import {
  INTERP_DELAY_TICKS,
  computeClock,
  emptySnapBuffer,
  isStaleSnapshot,
  pushSnapshot,
  sampleTimeline,
  type ClockTarget,
  type SnapBuffer,
  type TimelineSample,
} from './timeline.ts';

export const SNAPSHOT_EVERY_TICKS = 4;
export const INPUT_EVERY_TICKS = 4;
export const MAX_HISTORY_TICKS = 64;
export const PREDICT_BLEND_MS = 100;
export const PREDICT_SMALL = 0.05;
export const PREDICT_SNAP = 1.0;

// ---------- codecs ----------

function finite3(n: number): number {
  return Number.isFinite(n) ? round3(n) : 0;
}

export function mapShip(ship: ShipState): SnapShip {
  return {
    x: finite3(ship.x),
    y: finite3(ship.y),
    z: finite3(ship.z),
    yaw: finite3(ship.yaw),
    speed: finite3(ship.speed),
    throttle: finite3(ship.throttle),
    rudder: finite3(ship.rudder),
    hull: finite3(ship.hull),
    reloadPort: finite3(ship.reloadPort),
    reloadStar: finite3(ship.reloadStar),
    dead: !!ship.dead,
    sinkT: finite3(ship.sinkT),
  };
}

export function mapShell(sh: { x: number; y: number; z: number; vx: number; vy: number; vz: number; owner: ShipSide; damage: number; age: number }): SnapShell {
  return {
    x: finite3(sh.x),
    y: finite3(sh.y),
    z: finite3(sh.z),
    vx: finite3(sh.vx),
    vy: finite3(sh.vy),
    vz: finite3(sh.vz),
    owner: slotOfSide(sh.owner),
    damage: finite3(sh.damage),
    age: finite3(sh.age),
  };
}

export function encodeLightning(zones: PvpLightningZone[]): { zones: PvpLightningZone[] } | undefined {
  if (zones.length === 0) return undefined;
  return {
    zones: zones.map((z) => ({
      x: finite3(z.x),
      z: finite3(z.z),
      radius: finite3(z.radius),
      timer: finite3(z.timer),
      slot: z.slot,
    })),
  };
}

export function extractZones(lightning: unknown): PvpLightningZone[] {
  if (!lightning || typeof lightning !== 'object') return [];
  const raw = (lightning as { zones?: unknown }).zones;
  if (!Array.isArray(raw)) return [];
  const out: PvpLightningZone[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const z = item as Record<string, unknown>;
    if (
      typeof z.x !== 'number' || !Number.isFinite(z.x) ||
      typeof z.z !== 'number' || !Number.isFinite(z.z) ||
      typeof z.radius !== 'number' || !Number.isFinite(z.radius) ||
      typeof z.timer !== 'number' || !Number.isFinite(z.timer) ||
      (z.slot !== 0 && z.slot !== 1)
    ) continue;
    out.push({ x: z.x, z: z.z, radius: z.radius, timer: z.timer, slot: z.slot });
  }
  return out.slice(0, 2);
}

export function encodeSnapshot(state: PvpState, tracker: InputTracker, cfg: NetConfig = DEFAULT_CONFIG): SnapMsg {
  const lightning = encodeLightning(state.lightning.zones);
  const base: SnapMsg = {
    v: 1,
    t: 'snap',
    tick: state.tick,
    ackIn: Math.max(0, tracker.ackIn),
    ships: [mapShip(state.ships[0]), mapShip(state.ships[1])],
    shells: state.shells.slice(0, cfg.maxShells).map(mapShell),
    outcome: pvpOutcomeWire(state.outcome) as SnapOutcome | null,
    timeLeftMs: Math.max(0, Math.round(state.timeLeftMs)),
    ...(lightning ? { lightning } : {}),
  };
  let snaps = base.shells;
  while (byteLength(JSON.stringify({ ...base, shells: snaps })) > cfg.snapshotTargetBytes && snaps.length > 0) {
    snaps = snaps.slice(1);
  }
  const out: SnapMsg = { ...base, shells: snaps };
  if (byteLength(JSON.stringify(out)) > cfg.snapshotTargetBytes) {
    const { lightning: _drop, ...noLightning } = out;
    return noLightning;
  }
  return out;
}

export type WireEvent =
  | { k: 'fired'; tick: number; slot: PvpSlot; side: 1 | -1; x: number; y: number; z: number; double: boolean }
  | { k: 'hit'; tick: number; slot: PvpSlot; targetSlot: PvpSlot; x: number; y: number; z: number; damage: number; rake: boolean }
  | { k: 'splash'; tick: number; slot: PvpSlot; x: number; y: number; z: number; near: boolean }
  | { k: 'reef'; tick: number; slot: PvpSlot; x: number; y: number; z: number; damage: number }
  | { k: 'reefShellHit'; tick: number; slot: PvpSlot; x: number; y: number; z: number }
  | { k: 'lightningWarn'; tick: number; zones: PvpLightningZone[] }
  | {
      k: 'lightningStrike';
      tick: number;
      round: number;
      zones: PvpLightningZone[];
      hitSlots: [boolean, boolean];
      damage: [number, number];
      reloadPenalty: number;
    };

export function encodeEvent(e: PvpEvent, tick: number): WireEvent {
  switch (e.t) {
    case 'fired':
      return { k: 'fired', tick, slot: e.slot, side: e.side, x: finite3(e.x), y: finite3(e.y), z: finite3(e.z), double: !!e.double };
    case 'hit':
      return { k: 'hit', tick, slot: e.slot, targetSlot: e.targetSlot, x: finite3(e.x), y: finite3(e.y), z: finite3(e.z), damage: finite3(e.damage), rake: !!e.rake };
    case 'splash':
      return { k: 'splash', tick, slot: e.slot, x: finite3(e.x), y: finite3(e.y), z: finite3(e.z), near: !!e.near };
    case 'reef':
      return { k: 'reef', tick, slot: e.slot, x: finite3(e.x), y: finite3(e.y), z: finite3(e.z), damage: finite3(e.damage) };
    case 'reefShellHit':
      return { k: 'reefShellHit', tick, slot: e.slot, x: finite3(e.x), y: finite3(e.y), z: finite3(e.z) };
    case 'lightningWarn':
      return { k: 'lightningWarn', tick, zones: encodeLightning(e.zones)?.zones ?? [] };
    case 'lightningStrike':
      return {
        k: 'lightningStrike',
        tick,
        round: e.round,
        zones: encodeLightning(e.zones)?.zones ?? [],
        hitSlots: [!!e.hitSlots[0], !!e.hitSlots[1]],
        damage: [finite3(e.damage[0]), finite3(e.damage[1])],
        reloadPenalty: finite3(e.reloadPenalty),
      };
  }
}

const EVENT_KEYS: Record<string, string[]> = {
  fired: ['double', 'k', 'side', 'slot', 'tick', 'x', 'y', 'z'],
  hit: ['damage', 'k', 'rake', 'slot', 'targetSlot', 'tick', 'x', 'y', 'z'],
  splash: ['k', 'near', 'slot', 'tick', 'x', 'y', 'z'],
  reef: ['damage', 'k', 'slot', 'tick', 'x', 'y', 'z'],
  reefShellHit: ['k', 'slot', 'tick', 'x', 'y', 'z'],
  lightningWarn: ['k', 'tick', 'zones'],
  lightningStrike: ['damage', 'hitSlots', 'k', 'reloadPenalty', 'round', 'tick', 'zones'],
};

function exactKeys(obj: JsonObject, keys: string[]): boolean {
  const got = Object.keys(obj).sort();
  return got.length === keys.length && got.every((k, i) => k === keys[i]);
}

function num(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

export function decodeEvent(raw: unknown): WireEvent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as JsonObject;
  const k = o.k;
  if (typeof k !== 'string' || !EVENT_KEYS[k] || !exactKeys(o, EVENT_KEYS[k]!)) return null;
  const tick = o.tick;
  if (!Number.isSafeInteger(tick) || (tick as number) < 0) return null;
  const slotOk = (v: unknown): v is PvpSlot => v === 0 || v === 1;
  switch (k) {
    case 'fired':
      if (!slotOk(o.slot) || (o.side !== 1 && o.side !== -1) || typeof o.double !== 'boolean' || !num(o.x) || !num(o.y) || !num(o.z)) return null;
      return { k, tick: tick as number, slot: o.slot, side: o.side, x: o.x, y: o.y, z: o.z, double: o.double };
    case 'hit':
      if (!slotOk(o.slot) || !slotOk(o.targetSlot) || typeof o.rake !== 'boolean' || !num(o.damage) || !num(o.x) || !num(o.y) || !num(o.z)) return null;
      return { k, tick: tick as number, slot: o.slot, targetSlot: o.targetSlot, x: o.x, y: o.y, z: o.z, damage: o.damage, rake: o.rake };
    case 'splash':
      if (!slotOk(o.slot) || typeof o.near !== 'boolean' || !num(o.x) || !num(o.y) || !num(o.z)) return null;
      return { k, tick: tick as number, slot: o.slot, x: o.x, y: o.y, z: o.z, near: o.near };
    case 'reef':
      if (!slotOk(o.slot) || !num(o.damage) || !num(o.x) || !num(o.y) || !num(o.z)) return null;
      return { k, tick: tick as number, slot: o.slot, x: o.x, y: o.y, z: o.z, damage: o.damage };
    case 'reefShellHit':
      if (!slotOk(o.slot) || !num(o.x) || !num(o.y) || !num(o.z)) return null;
      return { k, tick: tick as number, slot: o.slot, x: o.x, y: o.y, z: o.z };
    case 'lightningWarn': {
      const zones = extractZones({ zones: o.zones });
      return { k, tick: tick as number, zones };
    }
    case 'lightningStrike': {
      if (!Number.isSafeInteger(o.round) || !Array.isArray(o.hitSlots) || o.hitSlots.length !== 2 || !Array.isArray(o.damage) || o.damage.length !== 2 || !num(o.reloadPenalty)) return null;
      if (typeof o.hitSlots[0] !== 'boolean' || typeof o.hitSlots[1] !== 'boolean' || !num(o.damage[0]) || !num(o.damage[1])) return null;
      return {
        k,
        tick: tick as number,
        round: o.round as number,
        zones: extractZones({ zones: o.zones }),
        hitSlots: [o.hitSlots[0], o.hitSlots[1]],
        damage: [o.damage[0], o.damage[1]],
        reloadPenalty: o.reloadPenalty,
      };
    }
    default:
      return null;
  }
}

export function makeStartMsg(seed: number): CtrlStartMsg {
  return { v: 1, t: 'ctrl', c: 'start', seed, rulesetHash: RULESET_HASH, tick: 0, countdownTicks: PVP_COUNTDOWN_TICKS as 90, hostSlot: 0 };
}

export function normalizeInput(input: PvpInput | null | undefined): PvpInput {
  if (!input) return { throttle: 0, rudder: 0, fire: null };
  const throttle = Number.isFinite(input.throttle) ? Math.max(0, Math.min(1, input.throttle)) : 0;
  const rudder = Number.isFinite(input.rudder) ? Math.max(-1, Math.min(1, input.rudder)) : 0;
  const fire = input.fire === 'tap' || input.fire === 'double' ? input.fire : null;
  return { throttle, rudder, fire };
}

export function reefsFromSeed(seed: number): PvpState['reefs'] {
  return makePvp(seed, { hazards: true }).reefs;
}

// ---------- host authority ----------

export interface HostStepOutput {
  snap: SnapMsg | null;
  events: EvMsg[];
  finish: CtrlFinishMsg | null;
  simEvents: PvpEvent[];
  acceptedInput: boolean;
}

export class HostSession {
  readonly cfg: NetConfig;
  state: PvpState;
  tracker: InputTracker = createInputTracker();
  evSeq = 0;
  ticksSinceSnap = SNAPSHOT_EVERY_TICKS; // first racing tick emits a snapshot
  finishSent = false;
  pending: WireEvent[] = [];
  finalTick = -1;

  constructor(seed: number, cfg: NetConfig = DEFAULT_CONFIG) {
    this.cfg = cfg;
    this.state = makePvp(seed, { hazards: true });
  }

  acceptInput(msg: InMsg, tick: number): boolean {
    if (this.finishSent || this.state.outcome !== null) return false;
    const r = ingestInput(this.tracker, msg, tick, this.cfg);
    this.tracker = r.tracker;
    return r.accepted;
  }

  private commandForGuest(tick: number): PvpInput {
    const r = takeInputForTick(this.tracker, tick, this.cfg);
    this.tracker = r.tracker;
    return { throttle: r.command.throttle, rudder: r.command.rudder, fire: r.command.fire };
  }

  private drainEvents(tick: number, out: EvMsg[]): void {
    while (this.pending.length > 0) {
      const batch = this.pending.splice(0, this.cfg.maxEventsPerFrame);
      if (batch.length === 0) break;
      const ev: EvMsg = {
        v: 1,
        t: 'ev',
        evSeq: ++this.evSeq,
        tick,
        events: batch.map((e) => ({ ...e }) as unknown as JsonObject),
      };
      while (byteLength(JSON.stringify(ev)) > this.cfg.maxFrameBytes && batch.length > 1) {
        batch.pop();
        ev.events = batch.map((e) => ({ ...e }) as unknown as JsonObject);
      }
      out.push(ev);
    }
  }

  step(localInput: PvpInput | null, racing: boolean): HostStepOutput {
    const out: HostStepOutput = { snap: null, events: [], finish: null, simEvents: [], acceptedInput: false };
    if (this.finishSent) return out;
    const tick = this.state.tick + 1;
    const local = normalizeInput(localInput);
    const guest = racing ? this.commandForGuest(tick) : { throttle: 0, rudder: 0, fire: null };
    const wasRunning = this.state.outcome === null;
    const simEvents = stepPvp(this.state, [local, guest], 1 / 60);
    out.simEvents = simEvents;
    if (racing && wasRunning) {
      for (const e of simEvents) this.pending.push(encodeEvent(e, this.state.tick));
    }
    if (racing) this.ticksSinceSnap++;
    if (racing && this.ticksSinceSnap >= SNAPSHOT_EVERY_TICKS) {
      this.ticksSinceSnap = 0;
      this.drainEvents(this.state.tick, out.events);
      out.snap = encodeSnapshot(this.state, this.tracker, this.cfg);
    }
    if (this.state.outcome !== null) {
      // force a final snapshot before finish so the guest sees the authoritative outcome state
      this.ticksSinceSnap = 0;
      this.drainEvents(this.state.tick, out.events);
      out.snap = encodeSnapshot(this.state, this.tracker, this.cfg);
      const wire = pvpOutcomeWire(this.state.outcome)!;
      out.finish = { v: 1, t: 'ctrl', c: 'finish', winner: wire.winner, reason: wire.reason, tick: wire.tick };
      this.finishSent = true;
      this.finalTick = this.state.tick;
    }
    return out;
  }

  forceOutcome(winner: PvpSlot | null, reason: PvpOutcomeReason): CtrlFinishMsg | null {
    if (this.finishSent) return null;
    if (!endPvp(this.state, winner, reason)) return null;
    const wire = pvpOutcomeWire(this.state.outcome)!;
    this.finishSent = true;
    this.finalTick = this.state.tick;
    return { v: 1, t: 'ctrl', c: 'finish', winner: wire.winner, reason: wire.reason, tick: wire.tick };
  }
}

// ---------- guest prediction / reconciliation ----------

export interface InputRecord {
  seq: number;
  throttle: number;
  rudder: number;
  fire: 'tap' | 'double' | null;
  fireSeq?: number;
}

export interface PredictionOffset {
  x: number;
  z: number;
  yaw: number;
  ttlMs: number;
}

export interface ReconcileResult {
  x: number;
  z: number;
  yaw: number;
  speed: number;
  error: number;
  action: 'none' | 'blend' | 'snap';
  replayed: number;
}

function predictOneTick(ship: { x: number; z: number; yaw: number; speed: number; throttle: number; rudder: number }, input: InputRecord, dt: number): void {
  const throttle = Math.max(0, Math.min(1, input.throttle));
  const rudder = Math.max(-1, Math.min(1, input.rudder));
  const target = throttle * SHIP_SPEED_MAX;
  if (ship.speed < target) ship.speed = Math.min(target, ship.speed + SHIP_ACCEL * dt);
  else ship.speed = Math.max(target, ship.speed - SHIP_DECEL * dt);
  const authority = Math.max(0.25, Math.min(1, ship.speed / 4));
  ship.yaw = wrapAngle(ship.yaw + rudder * SHIP_TURN_RATE * authority * dt);
  ship.x += Math.sin(ship.yaw) * ship.speed * dt;
  ship.z += Math.cos(ship.yaw) * ship.speed * dt;
  const r = Math.hypot(ship.x, ship.z);
  if (r > ARENA_RADIUS) {
    ship.x *= ARENA_RADIUS / r;
    ship.z *= ARENA_RADIUS / r;
  }
}

/** Replay unacked inputs over `ticksAhead` ticks from the authoritative snapshot ship. */
export function replayPrediction(
  auth: { x: number; z: number; yaw: number; speed: number; throttle: number; rudder: number },
  history: InputRecord[],
  ackIn: number,
  ticksAhead: number,
): { x: number; z: number; yaw: number; speed: number; replayed: number } {
  const pending = history.filter((h) => h.seq > ackIn);
  const ship = { x: auth.x, z: auth.z, yaw: auth.yaw, speed: auth.speed, throttle: auth.throttle, rudder: auth.rudder };
  const ticks = Math.max(0, Math.min(6, Math.floor(ticksAhead)));
  if (pending.length === 0 || ticks === 0) return { x: ship.x, z: ship.z, yaw: ship.yaw, speed: ship.speed, replayed: 0 };
  const dt = 1 / 60;
  let replayed = 0;
  for (let i = 0; i < ticks; i++) {
    const ticksAgo = ticks - i;
    let idx = pending.length - Math.ceil(ticksAgo / 4);
    if (idx < 0) idx = 0;
    if (idx >= pending.length) idx = pending.length - 1;
    predictOneTick(ship, pending[idx]!, dt);
    replayed++;
  }
  return { x: ship.x, z: ship.z, yaw: ship.yaw, speed: ship.speed, replayed };
}

function angleDiff(a: number, b: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export function poseError(ax: number, az: number, ayaw: number, bx: number, bz: number, byaw: number): number {
  return Math.hypot(ax - bx, az - bz) + Math.abs(angleDiff(ayaw, byaw)) * 0.25;
}

export interface GuestSample extends TimelineSample {
  clock: ClockTarget;
  predictedSelf: { x: number; z: number; yaw: number; speed: number; throttle: number; rudder: number } | null;
  offset: PredictionOffset;
  zones: PvpLightningZone[];
  outcome: SnapOutcome | null;
  reefs: PvpState['reefs'];
  seed: number;
  timeLeftMs: number;
}

export interface GuestOptions {
  seed: number;
  predictSelf?: boolean;
  cfg?: NetConfig;
}

export class GuestSession {
  readonly cfg: NetConfig;
  readonly seed: number;
  readonly predictSelf: boolean;
  buf: SnapBuffer = emptySnapBuffer();
  history: InputRecord[] = [];
  lastEvSeq = 0;
  predicted: { x: number; z: number; yaw: number; speed: number; throttle: number; rudder: number } | null = null;
  predictedTick: number | null = null;
  offset: PredictionOffset = { x: 0, z: 0, yaw: 0, ttlMs: 0 };
  reefs: PvpState['reefs'];
  outcome: SnapOutcome | null = null;
  lastReconcile: ReconcileResult | null = null;
  hardSnaps = 0;

  constructor(opts: GuestOptions) {
    this.cfg = opts.cfg ?? DEFAULT_CONFIG;
    this.seed = opts.seed;
    this.predictSelf = opts.predictSelf !== false;
    this.reefs = reefsFromSeed(opts.seed);
  }

  recordInput(msg: InMsg): void {
    this.history.push({
      seq: msg.seq,
      throttle: msg.throttle,
      rudder: msg.rudder,
      fire: msg.fire ?? null,
      fireSeq: msg.fireSeq,
    });
    if (this.history.length > MAX_HISTORY_TICKS) this.history = this.history.slice(-MAX_HISTORY_TICKS);
  }

  onSnapshot(snap: SnapMsg, recvMs: number): { accepted: boolean; reconcile: ReconcileResult | null } {
    if (isStaleSnapshot(this.buf, snap)) return { accepted: false, reconcile: null };
    if (!this.outcome && snap.outcome) this.outcome = snap.outcome;
    this.buf = pushSnapshot(this.buf, snap, recvMs);
    const prev = this.buf.snaps[this.buf.snaps.length - 1]!;
    this.history = this.history.filter((h) => h.seq > snap.ackIn);
    const self = snap.ships[1];
    if (!this.predictSelf || self.dead) {
      this.predicted = { x: self.x, z: self.z, yaw: self.yaw, speed: self.speed, throttle: self.throttle, rudder: self.rudder };
      this.predictedTick = snap.tick;
      this.offset = { x: 0, z: 0, yaw: 0, ttlMs: 0 };
      this.lastReconcile = { x: self.x, z: self.z, yaw: self.yaw, speed: self.speed, error: 0, action: 'none', replayed: 0 };
      return { accepted: true, reconcile: this.lastReconcile };
    }
    const pendingCount = this.history.filter((h) => h.seq > snap.ackIn).length;
    const ticksAhead = Math.min(6, pendingCount * 4);
    const predTick = snap.tick + ticksAhead;
    const pred = replayPrediction(self, this.history, snap.ackIn, ticksAhead);
    const before = this.predicted;
    let prevAdv: { x: number; z: number; yaw: number } | null = null;
    if (before && this.predictedTick !== null) {
      const delta = Math.max(0, Math.min(6, predTick - this.predictedTick));
      const adv = replayPrediction(before, this.history, snap.ackIn, delta);
      prevAdv = { x: adv.x, z: adv.z, yaw: adv.yaw };
    }
    const err = prevAdv ? poseError(prevAdv.x, prevAdv.z, prevAdv.yaw, pred.x, pred.z, pred.yaw) : 0;
    let action: ReconcileResult['action'] = 'none';
    if (err > PREDICT_SNAP) {
      action = 'snap';
      this.hardSnaps++;
      this.offset = { x: 0, z: 0, yaw: 0, ttlMs: 0 };
    } else if (err > PREDICT_SMALL && prevAdv) {
      action = 'blend';
      // render-only offset: keep the previous predicted pose at the same horizon, decay over 100 ms.
      this.offset = { x: prevAdv.x - pred.x, z: prevAdv.z - pred.z, yaw: angleDiff(pred.yaw, prevAdv.yaw), ttlMs: PREDICT_BLEND_MS };
    }
    this.predicted = { x: pred.x, z: pred.z, yaw: pred.yaw, speed: pred.speed, throttle: self.throttle, rudder: self.rudder };
    this.predictedTick = predTick;
    this.lastReconcile = { x: pred.x, z: pred.z, yaw: pred.yaw, speed: pred.speed, error: err, action, replayed: pred.replayed };
    void prev;
    return { accepted: true, reconcile: this.lastReconcile };
  }

  onEvents(ev: EvMsg, cfg: NetConfig = this.cfg): WireEvent[] {
    if (!Number.isSafeInteger(ev.evSeq) || ev.evSeq <= this.lastEvSeq) return [];
    if (ev.events.length === 0 || ev.events.length > cfg.maxEventsPerFrame) return [];
    const out: WireEvent[] = [];
    for (const raw of ev.events) {
      const decoded = decodeEvent(raw);
      if (decoded) out.push(decoded);
    }
    this.lastEvSeq = ev.evSeq;
    return out;
  }

  sample(nowMs: number, dtMs: number): GuestSample | null {
    const latest = this.buf.snaps[this.buf.snaps.length - 1];
    if (!latest) return null;
    const clock = computeClock(this.buf, nowMs, this.outcome);
    const sampled = sampleTimeline(this.buf, clock.renderTick);
    let predictedSelf: GuestSample['predictedSelf'] = null;
    if (this.predictSelf && this.predicted && !this.outcome && !latest.ships[1].dead) {
      // advance predicted self by local elapsed since last snapshot (bounded like timeline)
      const elapsed = Math.max(0, nowMs - this.buf.latestRecvMs);
      const est = clock.latestTick + Math.min(elapsed / (1000 / 60), 6);
      const ship = { ...this.predicted };
      const ticks = Math.max(0, Math.min(6, Math.floor(est - clock.latestTick)));
      if (ticks > 0) {
        const last = this.history[this.history.length - 1];
        if (last) for (let i = 0; i < ticks; i++) predictOneTick(ship, last, 1 / 60);
      }
      predictedSelf = ship;
    }
    // decay render-only blend offset
    if (this.offset.ttlMs > 0) {
      const next = Math.max(0, this.offset.ttlMs - Math.max(0, dtMs));
      const k = this.offset.ttlMs > 0 ? next / this.offset.ttlMs : 0;
      this.offset = { ...this.offset, x: this.offset.x * k, z: this.offset.z * k, yaw: this.offset.yaw * k, ttlMs: next };
    }
    return {
      ...sampled,
      clock,
      predictedSelf,
      offset: { ...this.offset },
      zones: extractZones(latest.lightning),
      outcome: this.outcome,
      reefs: this.reefs,
      seed: this.seed,
      timeLeftMs: latest.timeLeftMs,
    };
  }
}

export function parseMatchedSeed(matched: MatchedMsg): number {
  return matched.seed & 0x7fffffff;
}

export { INTERP_DELAY_TICKS };

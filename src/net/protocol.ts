import { COUNTDOWN_TICKS, DEFAULT_CONFIG, MATCH_CAP_TICKS, PROTOCOL_VERSION, RULESET_HASH, type NetConfig } from './config.ts';

export { PROTOCOL_VERSION, RULESET_HASH };

export type RoomRole = 'host' | 'guest';
export type FireKind = 'tap' | 'double';
export type OutcomeReason = 'sunk' | 'timeout' | 'surrender' | 'disconnect' | 'idle';
export type OutcomeWinner = 'host' | 'guest' | 'draw';
export type ErrorCode = 'version' | 'busy' | 'protocol' | 'rate' | 'unavailable' | 'internal';
export type CloseCode = 1000 | 1009 | 1011 | 1012 | 1013 | 4001 | 4002 | 4003 | 4004;
export type JsonObject = Record<string, unknown>;

export type Result<T> =
  | { ok: true; value: T }
  | { ok: false; code: CloseCode; reason: string };

export interface LobbyHelloMsg {
  v: 1;
  t: 'hello';
  rulesetHash: string;
}
export interface LobbyPollMsg {
  v: 1;
  t: 'poll';
}
export interface LobbyByeMsg {
  v: 1;
  t: 'bye';
}
export type LobbyClientMsg = LobbyHelloMsg | LobbyPollMsg | LobbyByeMsg;

export interface LobbyQueuedMsg {
  v: 1;
  t: 'queued';
  region: string;
  relaxAfterMs: number;
  maxWaitMs: number;
}
export interface MatchedMsg {
  v: 1;
  t: 'matched';
  roomId: string;
  role: RoomRole;
  token: string;
  relayPath: '/ws/room';
  peerRegion: string;
  seed: number;
  rulesetHash: string;
}
export interface ErrorMsg {
  v: 1;
  t: 'error';
  code: ErrorCode;
  msg: string;
}
export type LobbyServerMsg = LobbyQueuedMsg | MatchedMsg | ErrorMsg;

export interface InMsg {
  v: 1;
  t: 'in';
  seq: number;
  throttle: number;
  rudder: number;
  fire?: FireKind;
  fireSeq?: number;
}

export interface SnapShip {
  x: number;
  y: number;
  z: number;
  yaw: number;
  speed: number;
  throttle: number;
  rudder: number;
  hull: number;
  reloadPort: number;
  reloadStar: number;
  dead: boolean;
  sinkT: number;
}
export interface SnapShell {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  owner: 0 | 1;
  damage: number;
  age: number;
}
export interface SnapOutcome {
  winner: OutcomeWinner;
  reason: OutcomeReason;
  tick: number;
}
export interface SnapMsg {
  v: 1;
  t: 'snap';
  tick: number;
  ackIn: number;
  ships: [SnapShip, SnapShip];
  shells: SnapShell[];
  outcome: SnapOutcome | null;
  timeLeftMs: number;
  lightning?: unknown;
}
export interface EvMsg {
  v: 1;
  t: 'ev';
  evSeq: number;
  tick: number;
  events: JsonObject[];
}
export interface CtrlReadyMsg {
  v: 1;
  t: 'ctrl';
  c: 'ready';
  loaded: true;
}
export interface CtrlSurrenderMsg {
  v: 1;
  t: 'ctrl';
  c: 'surrender';
}
export interface CtrlByeMsg {
  v: 1;
  t: 'ctrl';
  c: 'bye';
}
export interface CtrlStopMsg {
  v: 1;
  t: 'ctrl';
  c: 'stop';
}
export interface CtrlPingMsg {
  v: 1;
  t: 'ctrl';
  c: 'ping';
  id: number;
  ts: number;
}
export interface CtrlPongMsg {
  v: 1;
  t: 'ctrl';
  c: 'pong';
  id: number;
  ts: number;
}
export interface CtrlStartMsg {
  v: 1;
  t: 'ctrl';
  c: 'start';
  seed: number;
  rulesetHash: string;
  tick: 0;
  countdownTicks: 90;
  hostSlot: 0;
}
export interface CtrlFinishMsg {
  v: 1;
  t: 'ctrl';
  c: 'finish';
  winner: OutcomeWinner;
  reason: OutcomeReason;
  tick: number;
}
export type GuestCtrlMsg = CtrlReadyMsg | CtrlSurrenderMsg | CtrlByeMsg | CtrlPingMsg;
export type HostCtrlMsg = CtrlStartMsg | CtrlFinishMsg | CtrlByeMsg | CtrlPongMsg;
export type RoomClientMsg = InMsg | SnapMsg | EvMsg | GuestCtrlMsg | HostCtrlMsg;
export interface PeerMsg {
  v: 1;
  t: 'peer';
  joined: boolean;
}
export type RoomServerMsg = PeerMsg | ErrorMsg | CtrlStopMsg;

export const CLOSE_CODES = Object.freeze({
  bye: 1000,
  done: 1000,
  stale: 1000,
  too_big: 1009,
  internal: 1011,
  unavailable: 1012,
  busy: 1013,
  version: 4001,
  room_full: 4002,
  role_taken: 4002,
  not_member: 4002,
  protocol: 4003,
  bad_json: 4003,
  field: 4003,
  type: 4003,
  state: 4003,
  rate: 4004,
} satisfies Record<string, CloseCode>);

const ROOM_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{1,512}\.[A-Za-z0-9_-]{43}$/;
const REGION_RE = /^[A-Z]{2}$/;
const PRINTABLE_RE = /^[\x20-\x7e]*$/;
const ERROR_CODES: readonly ErrorCode[] = ['version', 'busy', 'protocol', 'rate', 'unavailable', 'internal'];
const OUTCOME_WINNERS: readonly OutcomeWinner[] = ['host', 'guest', 'draw'];
const OUTCOME_REASONS: readonly OutcomeReason[] = ['sunk', 'timeout', 'surrender', 'disconnect', 'idle'];
const SHIP_KEYS = [
  'x', 'y', 'z', 'yaw', 'speed', 'throttle', 'rudder', 'hull', 'reloadPort', 'reloadStar', 'dead', 'sinkT',
] as const;
const SHELL_KEYS = ['x', 'y', 'z', 'vx', 'vy', 'vz', 'owner', 'damage', 'age'] as const;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_TICK_BOUND = MATCH_CAP_TICKS + COUNTDOWN_TICKS + 100; // mirrors PVP match cap + countdown + slack
const MAX_TIME_LEFT_MS = 100000 + 1000; // PVP_TIME_LIMIT_MS + 1s slack
const MAX_SEQ = 1_000_000;
const MAX_PING_ID = 1_000_000_000;
const MAX_PING_TS = 1_000_000_000_000_000;
const MAX_RULESET_HASH_CHARS = 64;
const MAX_JSON_DEPTH = 8;
const MAX_JSON_KEYS = 32;
const MAX_JSON_ARRAY = 64;

const encoder = new TextEncoder();

export function byteLength(text: string): number {
  return encoder.encode(text).byteLength;
}

export function round3(n: number): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) return 0;
  const r = Math.round(n * 1000) / 1000;
  if (!Number.isFinite(r)) return 0;
  return Object.is(r, -0) ? 0 : r;
}

function fail<T>(code: CloseCode, reason: string): Result<T> {
  return { ok: false, code, reason };
}

function checkVersion(msg: JsonObject): Result<true> {
  if (!Object.prototype.hasOwnProperty.call(msg, 'v') || typeof msg.v !== 'number') return fail(4003, 'field');
  if (msg.v !== PROTOCOL_VERSION) return fail(4001, 'version');
  return { ok: true, value: true };
}

function isPlainObject(v: unknown): v is JsonObject {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isSafeInt(v: unknown, min = 0): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= min;
}

function hasExactKeys(obj: JsonObject, required: readonly string[], optional: readonly string[] = []): boolean {
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.has(key) || !allowed.has(key)) return false;
  }
  for (const key of required) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) return false;
  }
  return true;
}

function isJsonFinite(v: unknown): boolean {
  // Iterative so deep nesting within the frame byte cap cannot overflow the stack; O5 bounds
  // depth/keys/array size so a tiny-but-pathological JSON graph cannot burn validator time.
  const stack: Array<{ x: unknown; depth: number }> = [{ x: v, depth: 0 }];
  while (stack.length > 0) {
    const { x, depth } = stack.pop()!;
    if (depth > MAX_JSON_DEPTH) return false;
    if (x === null || typeof x === 'string' || typeof x === 'boolean') continue;
    if (typeof x === 'number') {
      if (!Number.isFinite(x)) return false;
      continue;
    }
    if (Array.isArray(x)) {
      if (x.length > MAX_JSON_ARRAY) return false;
      for (const item of x) stack.push({ x: item, depth: depth + 1 });
      continue;
    }
    if (isPlainObject(x)) {
      const keys = Object.keys(x);
      if (keys.length > MAX_JSON_KEYS) return false;
      for (const key of keys) {
        if (FORBIDDEN_KEYS.has(key)) return false;
        stack.push({ x: x[key], depth: depth + 1 });
      }
      continue;
    }
    return false;
  }
  return true;
}

export function parseJsonFrame(raw: string | ArrayBuffer, maxBytes: number = DEFAULT_CONFIG.maxFrameBytes): Result<JsonObject> {
  if (typeof raw !== 'string') return fail(4003, 'protocol');
  // UTF-8 bytes >= UTF-16 code units, so this rejects huge inputs before encoding.
  if (raw.length > maxBytes || byteLength(raw) > maxBytes) return fail(1009, 'too_big');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fail(4003, 'bad_json');
  }
  if (!isPlainObject(parsed)) return fail(4003, 'bad_json');
  return { ok: true, value: parsed };
}

function validateErrorFields(obj: JsonObject, maxChars: number): Result<ErrorMsg> {
  if (!hasExactKeys(obj, ['v', 't', 'code', 'msg'])) return fail(4003, 'field');
  if (typeof obj.code !== 'string' || !ERROR_CODES.includes(obj.code as ErrorCode)) return fail(4003, 'field');
  if (typeof obj.msg !== 'string' || obj.msg.length > maxChars || !PRINTABLE_RE.test(obj.msg)) return fail(4003, 'field');
  return { ok: true, value: { v: 1, t: 'error', code: obj.code as ErrorCode, msg: obj.msg } };
}

export function validateLobbyClientMsg(msg: unknown): Result<LobbyClientMsg> {
  if (!isPlainObject(msg)) return fail(4003, 'bad_json');
  const ver = checkVersion(msg);
  if (!ver.ok) return ver;
  if (typeof msg.t !== 'string') return fail(4003, 'type');
  if (msg.t === 'hello') {
    if (!hasExactKeys(msg, ['v', 't', 'rulesetHash'])) return fail(4003, 'field');
    if (typeof msg.rulesetHash !== 'string' || msg.rulesetHash.length > MAX_RULESET_HASH_CHARS) return fail(4003, 'field');
    if (msg.rulesetHash !== RULESET_HASH) return fail(4001, 'version');
    return { ok: true, value: { v: 1, t: 'hello', rulesetHash: RULESET_HASH } };
  }
  if (msg.t === 'poll' || msg.t === 'bye') {
    if (!hasExactKeys(msg, ['v', 't'])) return fail(4003, 'field');
    return { ok: true, value: { v: 1, t: msg.t } };
  }
  return fail(4003, 'type');
}

export function validateLobbyServerMsg(msg: unknown): Result<LobbyServerMsg> {
  if (!isPlainObject(msg)) return fail(4003, 'bad_json');
  const ver = checkVersion(msg);
  if (!ver.ok) return ver;
  if (typeof msg.t !== 'string') return fail(4003, 'type');
  if (msg.t === 'queued') {
    if (!hasExactKeys(msg, ['v', 't', 'region', 'relaxAfterMs', 'maxWaitMs'])) return fail(4003, 'field');
    if (typeof msg.region !== 'string' || !REGION_RE.test(msg.region)) return fail(4003, 'field');
    if (msg.relaxAfterMs !== DEFAULT_CONFIG.relaxAfterMs || msg.maxWaitMs !== DEFAULT_CONFIG.clientEndMs) {
      return fail(4003, 'field');
    }
    return {
      ok: true,
      value: {
        v: 1,
        t: 'queued',
        region: msg.region,
        relaxAfterMs: msg.relaxAfterMs,
        maxWaitMs: msg.maxWaitMs,
      },
    };
  }
  if (msg.t === 'matched') {
    if (!hasExactKeys(msg, ['v', 't', 'roomId', 'role', 'token', 'relayPath', 'peerRegion', 'seed', 'rulesetHash'])) {
      return fail(4003, 'field');
    }
    if (typeof msg.roomId !== 'string' || !ROOM_ID_RE.test(msg.roomId)) return fail(4003, 'field');
    if (msg.role !== 'host' && msg.role !== 'guest') return fail(4003, 'field');
    if (typeof msg.token !== 'string' || msg.token.length > 1024 || !TOKEN_RE.test(msg.token)) {
      return fail(4003, 'field');
    }
    if (msg.relayPath !== '/ws/room') return fail(4003, 'field');
    if (typeof msg.peerRegion !== 'string' || !REGION_RE.test(msg.peerRegion)) return fail(4003, 'field');
    if (!isSafeInt(msg.seed) || msg.seed > 0x7fffffff) return fail(4003, 'field');
    if (typeof msg.rulesetHash !== 'string') return fail(4003, 'field');
    if (msg.rulesetHash !== RULESET_HASH) return fail(4001, 'version');
    return {
      ok: true,
      value: {
        v: 1,
        t: 'matched',
        roomId: msg.roomId,
        role: msg.role,
        token: msg.token,
        relayPath: '/ws/room',
        peerRegion: msg.peerRegion,
        seed: msg.seed,
        rulesetHash: RULESET_HASH,
      },
    };
  }
  if (msg.t === 'error') {
    return validateErrorFields(msg, DEFAULT_CONFIG.maxErrorMsgChars);
  }
  return fail(4003, 'type');
}

function validateInMsg(msg: JsonObject, cfg: NetConfig, rawBytes?: number): Result<InMsg> {
  if (!hasExactKeys(msg, ['v', 't', 'seq', 'throttle', 'rudder'], ['fire', 'fireSeq'])) return fail(4003, 'field');
  if (msg.t !== 'in') return fail(4003, 'type');
  if (!isSafeInt(msg.seq) || msg.seq > MAX_SEQ) return fail(4003, 'field');
  if (!isFiniteNumber(msg.throttle) || msg.throttle < 0 || msg.throttle > 1) return fail(4003, 'field');
  if (!isFiniteNumber(msg.rudder) || msg.rudder < -1 || msg.rudder > 1) return fail(4003, 'field');
  const size = rawBytes ?? byteLength(JSON.stringify(msg));
  if (size > cfg.maxInputBytes) return fail(rawBytes !== undefined ? 1009 : 4003, rawBytes !== undefined ? 'too_big' : 'field');
  const hasFire = Object.prototype.hasOwnProperty.call(msg, 'fire');
  const hasFireSeq = Object.prototype.hasOwnProperty.call(msg, 'fireSeq');
  if (hasFire !== hasFireSeq) return fail(4003, 'field');
  if (hasFire) {
    if (msg.fire !== 'tap' && msg.fire !== 'double') return fail(4003, 'field');
    if (!isSafeInt(msg.fireSeq, 1) || msg.fireSeq > MAX_SEQ) return fail(4003, 'field');
  }
  const out: InMsg = {
    v: 1,
    t: 'in',
    seq: msg.seq,
    throttle: msg.throttle,
    rudder: msg.rudder,
  };
  if (hasFire) {
    out.fire = msg.fire as FireKind;
    out.fireSeq = msg.fireSeq as number;
  }
  return { ok: true, value: out };
}

function validateShip(v: unknown): v is SnapShip {
  if (!isPlainObject(v) || !hasExactKeys(v, SHIP_KEYS)) return false;
  for (const k of SHIP_KEYS) {
    if (k === 'dead') {
      if (typeof v[k] !== 'boolean') return false;
    } else if (!isFiniteNumber(v[k])) {
      return false;
    }
  }
  return true;
}

function validateShell(v: unknown): v is SnapShell {
  if (!isPlainObject(v) || !hasExactKeys(v, SHELL_KEYS)) return false;
  for (const k of SHELL_KEYS) {
    if (k === 'owner') {
      if (v[k] !== 0 && v[k] !== 1) return false;
    } else if (!isFiniteNumber(v[k])) {
      return false;
    }
  }
  return true;
}

function validateOutcome(v: unknown): v is SnapOutcome {
  if (!isPlainObject(v) || !hasExactKeys(v, ['winner', 'reason', 'tick'])) return false;
  if (typeof v.winner !== 'string' || !OUTCOME_WINNERS.includes(v.winner as OutcomeWinner)) return false;
  if (typeof v.reason !== 'string' || !OUTCOME_REASONS.includes(v.reason as OutcomeReason)) return false;
  return isSafeInt(v.tick) && v.tick <= MAX_TICK_BOUND;
}

function validateSnapMsg(msg: JsonObject, cfg: NetConfig, rawBytes?: number): Result<SnapMsg> {
  if (rawBytes !== undefined && rawBytes > cfg.snapshotTargetBytes) return fail(1009, 'too_big');
  if (!hasExactKeys(
    msg,
    ['v', 't', 'tick', 'ackIn', 'ships', 'shells', 'outcome', 'timeLeftMs'],
    ['lightning'],
  )) {
    return fail(4003, 'field');
  }
  if (!isSafeInt(msg.tick) || msg.tick > MAX_TICK_BOUND || !isSafeInt(msg.ackIn) || msg.ackIn > MAX_TICK_BOUND) {
    return fail(4003, 'field');
  }
  if (!Array.isArray(msg.ships) || msg.ships.length !== 2 || !validateShip(msg.ships[0]) || !validateShip(msg.ships[1])) {
    return fail(4003, 'field');
  }
  if (!Array.isArray(msg.shells) || msg.shells.length > cfg.maxShells) return fail(4003, 'field');
  for (const shell of msg.shells) {
    if (!validateShell(shell)) return fail(4003, 'field');
  }
  if (msg.outcome !== null && !validateOutcome(msg.outcome)) return fail(4003, 'field');
  if (!isSafeInt(msg.timeLeftMs) || msg.timeLeftMs > MAX_TIME_LEFT_MS) return fail(4003, 'field');
  if (Object.prototype.hasOwnProperty.call(msg, 'lightning')) {
    const l = msg.lightning;
    if ((!isPlainObject(l) && !Array.isArray(l)) || !isJsonFinite(l)) return fail(4003, 'field');
  }
  return {
    ok: true,
    value: {
      v: 1,
      t: 'snap',
      tick: msg.tick,
      ackIn: msg.ackIn,
      ships: [msg.ships[0], msg.ships[1]],
      shells: msg.shells as SnapShell[],
      outcome: msg.outcome as SnapOutcome | null,
      timeLeftMs: msg.timeLeftMs,
      ...(Object.prototype.hasOwnProperty.call(msg, 'lightning') ? { lightning: msg.lightning } : {}),
    },
  };
}

function validateEvMsg(msg: JsonObject, cfg: NetConfig, rawBytes?: number): Result<EvMsg> {
  if (rawBytes !== undefined && rawBytes > cfg.maxFrameBytes) return fail(1009, 'too_big');
  if (!hasExactKeys(msg, ['v', 't', 'evSeq', 'tick', 'events'])) return fail(4003, 'field');
  if (!isSafeInt(msg.evSeq, 1) || msg.evSeq > MAX_SEQ || !isSafeInt(msg.tick) || msg.tick > MAX_TICK_BOUND) {
    return fail(4003, 'field');
  }
  if (!Array.isArray(msg.events) || msg.events.length < 1 || msg.events.length > cfg.maxEventsPerFrame) {
    return fail(4003, 'field');
  }
  for (const ev of msg.events) {
    if (!isPlainObject(ev) || !isJsonFinite(ev)) return fail(4003, 'field');
  }
  return {
    ok: true,
    value: { v: 1, t: 'ev', evSeq: msg.evSeq, tick: msg.tick, events: msg.events as JsonObject[] },
  };
}

export function parseIn(msg: unknown, cfg: NetConfig = DEFAULT_CONFIG): Result<InMsg> {
  if (!isPlainObject(msg)) return fail(4003, 'bad_json');
  const ver = checkVersion(msg);
  if (!ver.ok) return ver;
  if (msg.t !== 'in') return fail(4003, 'type');
  return validateInMsg(msg, cfg);
}

export function validateSnap(msg: unknown, cfg: NetConfig = DEFAULT_CONFIG, rawBytes?: number): Result<SnapMsg> {
  if (!isPlainObject(msg)) return fail(4003, 'bad_json');
  const ver = checkVersion(msg);
  if (!ver.ok) return ver;
  if (msg.t !== 'snap') return fail(4003, 'type');
  return validateSnapMsg(msg, cfg, rawBytes);
}

export function validateEv(msg: unknown, cfg: NetConfig = DEFAULT_CONFIG): Result<EvMsg> {
  if (!isPlainObject(msg)) return fail(4003, 'bad_json');
  const ver = checkVersion(msg);
  if (!ver.ok) return ver;
  if (msg.t !== 'ev') return fail(4003, 'type');
  return validateEvMsg(msg, cfg);
}

export function validateRoomClientMsg(
  role: RoomRole,
  msg: unknown,
  cfg: NetConfig = DEFAULT_CONFIG,
  rawBytes?: number,
): Result<RoomClientMsg> {
  if (!isPlainObject(msg)) return fail(4003, 'bad_json');
  const ver = checkVersion(msg);
  if (!ver.ok) return ver;
  if (typeof msg.t !== 'string') return fail(4003, 'type');
  const t = msg.t;
  if (t === 'in') {
    if (role !== 'guest') return fail(4003, 'type');
    return validateInMsg(msg, cfg, rawBytes);
  }
  if (t === 'snap') {
    if (role !== 'host') return fail(4003, 'type');
    return validateSnapMsg(msg, cfg, rawBytes);
  }
  if (t === 'ev') {
    if (role !== 'host') return fail(4003, 'type');
    return validateEvMsg(msg, cfg, rawBytes);
  }
  if (t !== 'ctrl') return fail(4003, 'type');
  if (typeof msg.c !== 'string') return fail(4003, 'field');
  const c = msg.c;
  if (role === 'guest') {
    if (c === 'ready') {
      if (!hasExactKeys(msg, ['v', 't', 'c', 'loaded'])) return fail(4003, 'field');
      if (msg.loaded !== true) return fail(4003, 'field');
      return { ok: true, value: { v: 1, t: 'ctrl', c: 'ready', loaded: true } };
    }
    if (c === 'surrender' || c === 'bye') {
      if (!hasExactKeys(msg, ['v', 't', 'c'])) return fail(4003, 'field');
      return { ok: true, value: { v: 1, t: 'ctrl', c } };
    }
    if (c === 'ping') {
      if (!hasExactKeys(msg, ['v', 't', 'c', 'id', 'ts'])) return fail(4003, 'field');
      if (!isSafeInt(msg.id, 1) || msg.id > MAX_PING_ID) return fail(4003, 'field');
      if (!isFiniteNumber(msg.ts) || msg.ts < 0 || msg.ts > MAX_PING_TS) return fail(4003, 'field');
      return { ok: true, value: { v: 1, t: 'ctrl', c: 'ping', id: msg.id, ts: msg.ts } };
    }
    return fail(4003, 'type');
  }
  if (c === 'start') {
    if (!hasExactKeys(msg, ['v', 't', 'c', 'seed', 'rulesetHash', 'tick', 'countdownTicks', 'hostSlot'])) {
      return fail(4003, 'field');
    }
    if (typeof msg.rulesetHash !== 'string' || msg.rulesetHash.length > MAX_RULESET_HASH_CHARS) return fail(4003, 'field');
    if (msg.rulesetHash !== RULESET_HASH) return fail(4001, 'version');
    if (!isSafeInt(msg.seed) || msg.seed > 0x7fffffff) return fail(4003, 'field');
    if (msg.tick !== 0 || msg.countdownTicks !== 90 || msg.hostSlot !== 0) return fail(4003, 'field');
    return {
      ok: true,
      value: {
        v: 1,
        t: 'ctrl',
        c: 'start',
        seed: msg.seed,
        rulesetHash: RULESET_HASH,
        tick: 0,
        countdownTicks: 90,
        hostSlot: 0,
      },
    };
  }
  if (c === 'finish') {
    if (!hasExactKeys(msg, ['v', 't', 'c', 'winner', 'reason', 'tick'])) return fail(4003, 'field');
    if (typeof msg.winner !== 'string' || !OUTCOME_WINNERS.includes(msg.winner as OutcomeWinner)) {
      return fail(4003, 'field');
    }
    if (typeof msg.reason !== 'string' || !OUTCOME_REASONS.includes(msg.reason as OutcomeReason)) {
      return fail(4003, 'field');
    }
    if (!isSafeInt(msg.tick) || msg.tick > MAX_TICK_BOUND) return fail(4003, 'field');
    return {
      ok: true,
      value: {
        v: 1,
        t: 'ctrl',
        c: 'finish',
        winner: msg.winner as OutcomeWinner,
        reason: msg.reason as OutcomeReason,
        tick: msg.tick,
      },
    };
  }
  if (c === 'bye') {
    if (!hasExactKeys(msg, ['v', 't', 'c'])) return fail(4003, 'field');
    return { ok: true, value: { v: 1, t: 'ctrl', c: 'bye' } };
  }
  if (c === 'pong') {
    if (!hasExactKeys(msg, ['v', 't', 'c', 'id', 'ts'])) return fail(4003, 'field');
    if (!isSafeInt(msg.id, 1) || msg.id > MAX_PING_ID) return fail(4003, 'field');
    if (!isFiniteNumber(msg.ts) || msg.ts < 0 || msg.ts > MAX_PING_TS) return fail(4003, 'field');
    return { ok: true, value: { v: 1, t: 'ctrl', c: 'pong', id: msg.id, ts: msg.ts } };
  }
  return fail(4003, 'type');
}

export function validateRoomServerMsg(msg: unknown, cfg: NetConfig = DEFAULT_CONFIG): Result<RoomServerMsg> {
  if (!isPlainObject(msg)) return fail(4003, 'bad_json');
  const ver = checkVersion(msg);
  if (!ver.ok) return ver;
  if (typeof msg.t !== 'string') return fail(4003, 'type');
  if (msg.t === 'peer') {
    if (!hasExactKeys(msg, ['v', 't', 'joined']) || typeof msg.joined !== 'boolean') return fail(4003, 'field');
    return { ok: true, value: { v: 1, t: 'peer', joined: msg.joined } };
  }
  if (msg.t === 'error') return validateErrorFields(msg, cfg.maxErrorMsgChars);
  if (msg.t === 'ctrl') {
    if (!hasExactKeys(msg, ['v', 't', 'c']) || msg.c !== 'stop') return fail(4003, 'field');
    return { ok: true, value: { v: 1, t: 'ctrl', c: 'stop' } };
  }
  return fail(4003, 'type');
}

export interface InputTracker {
  lastSeq: number;
  lastFireSeq: number;
  throttle: number;
  rudder: number;
  lastTick: number | null;
  queuedFire: FireKind[];
  ackIn: number;
}

export interface TickCommand {
  throttle: number;
  rudder: number;
  fire: FireKind | null;
}

const MAX_QUEUED_FIRE = 4;

export function createInputTracker(): InputTracker {
  return {
    lastSeq: -1,
    lastFireSeq: 0,
    throttle: 0,
    rudder: 0,
    lastTick: null,
    queuedFire: [],
    ackIn: -1,
  };
}

function cloneTracker(tracker: InputTracker): InputTracker {
  return { ...tracker, queuedFire: [...tracker.queuedFire] };
}

export function ingestInput(
  tracker: InputTracker,
  msg: InMsg,
  tick: number,
  _cfg: NetConfig = DEFAULT_CONFIG,
): { tracker: InputTracker; accepted: boolean } {
  if (msg.seq <= tracker.lastSeq) return { tracker: cloneTracker(tracker), accepted: false };
  const next: InputTracker = {
    lastSeq: msg.seq,
    lastFireSeq: tracker.lastFireSeq,
    throttle: msg.throttle,
    rudder: msg.rudder,
    lastTick: tick,
    queuedFire: [...tracker.queuedFire],
    ackIn: msg.seq,
  };
  if (msg.fire !== undefined && msg.fireSeq !== undefined && msg.fireSeq > next.lastFireSeq) {
    next.lastFireSeq = msg.fireSeq;
    if (next.queuedFire.length < MAX_QUEUED_FIRE) next.queuedFire.push(msg.fire);
  }
  return { tracker: next, accepted: true };
}

export function takeInputForTick(
  tracker: InputTracker,
  tick: number,
  cfg: NetConfig = DEFAULT_CONFIG,
): { tracker: InputTracker; command: TickCommand; ackIn: number } {
  const ackIn = tracker.ackIn;
  if (tracker.lastTick === null) {
    return { tracker: cloneTracker(tracker), command: { throttle: 0, rudder: 0, fire: null }, ackIn };
  }
  if (tick - tracker.lastTick > cfg.guestInputStaleTicks) {
    return {
      tracker: { ...tracker, queuedFire: [] },
      command: { throttle: 0, rudder: 0, fire: null },
      ackIn,
    };
  }
  const queued = [...tracker.queuedFire];
  const fire = queued.shift() ?? null;
  return {
    tracker: { ...tracker, queuedFire: queued },
    command: { throttle: tracker.throttle, rudder: tracker.rudder, fire },
    ackIn,
  };
}

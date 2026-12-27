import { DEFAULT_CONFIG, type Mode, type NetConfig } from './config.ts';
import {
  byteLength,
  parseJsonFrame,
  validateRoomClientMsg,
  type CloseCode,
  type OutcomeReason,
  type OutcomeWinner,
  type RoomClientMsg,
  type RoomRole,
  type RoomServerMsg,
} from './protocol.ts';

export interface RateBucket {
  tokens: number;
  last: number;
}

export interface RoomMember {
  connId: string;
  bucket: RateBucket;
}

export interface RoomOutcome {
  winner: OutcomeWinner;
  reason: OutcomeReason;
  tick: number;
}

export interface RoomState {
  members: { host?: RoomMember; guest?: RoomMember };
  guestReady: boolean;
  started: boolean;
  finished: boolean;
  outcome: RoomOutcome | null;
}

export type RoomEvent =
  | { t: 'join'; connId: string; role: RoomRole }
  | { t: 'leave'; connId: string }
  | { t: 'message'; connId: string; raw: string | ArrayBuffer | Uint8Array }
  | { t: 'stop' };

export type RoomEffect =
  | { t: 'send'; connId: string; msg: unknown }
  | { t: 'close'; connId: string; code: CloseCode; reason: string };

export interface RoomCtx {
  now: number;
  config: NetConfig;
  mode: Mode;
}

export function emptyRoomState(): RoomState {
  return { members: {}, guestReady: false, started: false, finished: false, outcome: null };
}

function cloneMembers(state: RoomState): RoomState['members'] {
  const members: RoomState['members'] = {};
  if (state.members.host) members.host = { connId: state.members.host.connId, bucket: { ...state.members.host.bucket } };
  if (state.members.guest) members.guest = { connId: state.members.guest.connId, bucket: { ...state.members.guest.bucket } };
  return members;
}

function roleOf(state: RoomState, connId: string): RoomRole | null {
  if (state.members.host?.connId === connId) return 'host';
  if (state.members.guest?.connId === connId) return 'guest';
  return null;
}

function otherRole(role: RoomRole): RoomRole {
  return role === 'host' ? 'guest' : 'host';
}

export function reduceRoom(state: RoomState, event: RoomEvent, ctx: RoomCtx): { state: RoomState; effects: RoomEffect[] } {
  const cfg = ctx.config ?? DEFAULT_CONFIG;
  const now = ctx.now;
  const effects: RoomEffect[] = [];
  const send = (connId: string, msg: unknown): void => {
    effects.push({ t: 'send', connId, msg });
  };
  const close = (connId: string, code: CloseCode, reason: string): void => {
    effects.push({ t: 'close', connId, code, reason });
  };
  const stopAll = (): { state: RoomState; effects: RoomEffect[] } => {
    for (const role of ['host', 'guest'] as const) {
      const m = state.members[role];
      if (m) {
        send(m.connId, { v: 1, t: 'ctrl', c: 'stop' } satisfies RoomServerMsg);
        close(m.connId, 1012, 'unavailable');
      }
    }
    return { state: emptyRoomState(), effects };
  };

  if (event.t === 'stop') return stopAll();

  if (ctx.mode === 'stop') {
    const out = stopAll();
    if (event.t === 'join') close(event.connId, 1012, 'unavailable');
    return out;
  }

  const next: RoomState = {
    members: cloneMembers(state),
    guestReady: state.guestReady,
    started: state.started,
    finished: state.finished,
    outcome: state.outcome,
  };

  if (event.t === 'join') {
    if (ctx.mode !== 'on') {
      close(event.connId, 1012, 'unavailable');
      return { state: next, effects };
    }
    if (next.finished) {
      close(event.connId, 4003, 'finished');
      return { state: next, effects };
    }
    if (next.members[event.role] || roleOf(next, event.connId)) {
      close(event.connId, 4002, 'role_taken');
      return { state: next, effects };
    }
    if (next.members.host && next.members.guest) {
      close(event.connId, 4002, 'room_full');
      return { state: next, effects };
    }
    const existing = next.members[otherRole(event.role)];
    next.members[event.role] = {
      connId: event.connId,
      bucket: { tokens: cfg.roomBucket.capacity, last: now },
    };
    send(event.connId, { v: 1, t: 'peer', joined: existing !== undefined } satisfies RoomServerMsg);
    if (existing) send(existing.connId, { v: 1, t: 'peer', joined: true } satisfies RoomServerMsg);
    return { state: next, effects };
  }

  if (event.t === 'leave') {
    const role = roleOf(next, event.connId);
    if (!role) return { state: next, effects };
    delete next.members[role];
    if (role === 'guest' && !next.started) next.guestReady = false;
    const peer = next.members[otherRole(role)];
    if (peer) send(peer.connId, { v: 1, t: 'peer', joined: false } satisfies RoomServerMsg);
    if (!next.members.host && !next.members.guest) return { state: emptyRoomState(), effects };
    return { state: next, effects };
  }

  // message
  const role = roleOf(next, event.connId);
  if (!role) {
    close(event.connId, 4002, 'not_member');
    return { state: next, effects };
  }
  const member = next.members[role]!;
  const bucket: RateBucket = { ...member.bucket };
  const safeNow = Number.isFinite(now) ? now : bucket.last;
  const elapsed = Math.max(0, safeNow - bucket.last) / 1000;
  bucket.tokens = Math.min(cfg.roomBucket.capacity, bucket.tokens + elapsed * cfg.roomBucket.refillPerSec);
  bucket.last = Math.max(bucket.last, safeNow);
  if (bucket.tokens < 1) {
    next.members[role] = { connId: member.connId, bucket };
    close(event.connId, 4004, 'rate');
    return { state: next, effects };
  }
  bucket.tokens -= 1;
  next.members[role] = { connId: member.connId, bucket };

  const rawBytes = typeof event.raw === 'string'
    ? byteLength(event.raw)
    : event.raw instanceof ArrayBuffer
      ? event.raw.byteLength
      : event.raw.byteLength;
  // Binary frames are not part of the MVP wire protocol; cap them at the input budget before parsing.
  if (typeof event.raw !== 'string' && rawBytes > cfg.maxInputBytes) {
    close(event.connId, 1009, 'too_big');
    return { state: next, effects };
  }
  const rawForParse: string | ArrayBuffer = typeof event.raw === 'string'
    ? event.raw
    : event.raw instanceof ArrayBuffer
      ? event.raw
      : event.raw.buffer.slice(event.raw.byteOffset, event.raw.byteOffset + event.raw.byteLength) as ArrayBuffer;
  const parsed = parseJsonFrame(rawForParse, cfg.maxFrameBytes);
  if (!parsed.ok) {
    close(event.connId, parsed.code, parsed.reason);
    return { state: next, effects };
  }
  if (parsed.value.t === 'in' && rawBytes > cfg.maxInputBytes) {
    close(event.connId, 1009, 'too_big');
    return { state: next, effects };
  }
  if (parsed.value.t === 'snap' && rawBytes > cfg.snapshotTargetBytes) {
    close(event.connId, 1009, 'too_big');
    return { state: next, effects };
  }
  const validated = validateRoomClientMsg(role, parsed.value, cfg, rawBytes);
  if (!validated.ok) {
    close(event.connId, validated.code, validated.reason);
    return { state: next, effects };
  }
  const msg: RoomClientMsg = validated.value;
  const peer = next.members[otherRole(role)];

  if (msg.t === 'in') {
    if (!next.started || next.finished) return { state: next, effects };
    if (peer) send(peer.connId, msg);
    return { state: next, effects };
  }
  if (msg.t === 'snap' || msg.t === 'ev') {
    if (!next.started || next.finished) return { state: next, effects };
    if (peer) send(peer.connId, msg);
    return { state: next, effects };
  }

  const c = msg.c;
  if (c === 'ready') {
    if (next.started || next.guestReady) return { state: next, effects };
    next.guestReady = true;
    if (peer) send(peer.connId, msg);
    return { state: next, effects };
  }
  if (c === 'start') {
    if (!next.guestReady || next.started) {
      close(event.connId, 4003, 'state');
      return { state: next, effects };
    }
    next.started = true;
    if (peer) send(peer.connId, msg);
    return { state: next, effects };
  }
  if (c === 'finish') {
    if (!next.started) {
      close(event.connId, 4003, 'state');
      return { state: next, effects };
    }
    if (next.finished) return { state: next, effects };
    next.finished = true;
    next.outcome = { winner: msg.winner, reason: msg.reason, tick: msg.tick };
    if (peer) send(peer.connId, msg);
    return { state: next, effects };
  }
  if (c === 'surrender') {
    if (!next.started || next.finished) return { state: next, effects };
    if (peer) send(peer.connId, msg);
    return { state: next, effects };
  }
  if (c === 'ping') {
    if (next.finished) return { state: next, effects };
    if (peer) send(peer.connId, msg);
    return { state: next, effects };
  }
  if (c === 'pong') {
    if (next.finished) return { state: next, effects };
    if (peer) send(peer.connId, msg);
    return { state: next, effects };
  }
  // bye
  if (peer) {
    send(peer.connId, msg);
    send(peer.connId, { v: 1, t: 'peer', joined: false } satisfies RoomServerMsg);
  }
  close(event.connId, 1000, 'bye');
  delete next.members[role];
  if (role === 'guest' && !next.started) next.guestReady = false;
  if (!next.members.host && !next.members.guest) return { state: emptyRoomState(), effects };
  return { state: next, effects };
}

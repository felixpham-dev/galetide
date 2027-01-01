import { DEFAULT_CONFIG, parseMode, validateConfig } from '../../../src/net/config.ts';
import { dayKey } from '../../../src/net/statsCore.ts';
import type { RoomRole } from '../../../src/net/protocol.ts';
import { BASE_PROTOCOL, randomId } from '../../../src/net/tokens.ts';
import {
  emptyRoomState,
  reduceRoom,
  type RoomCtx,
  type RoomEffect,
  type RoomState,
} from '../../../src/net/roomCore.ts';
import { jsonResponse, modeOf, ROOM_ID_RE, safeClose, safeSend, socketUsable, type Env } from './http.ts';
import { logEvent } from './obs.ts';
import { finishMatch } from './stats.ts';

interface RelayAttachment {
  v: 2;
  connId: string;
  role: RoomRole;
  room: string;
  state: RoomState;
  startedAt?: number;
}

interface MemberSocket {
  connId: string;
  role: RoomRole;
  ws: WebSocket;
}

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const OUTCOME_WINNERS = new Set<string>(['host', 'guest', 'draw']);
const OUTCOME_REASONS = new Set<string>(['sunk', 'timeout', 'surrender', 'disconnect', 'idle']);
const MAX_TICK = 6190;

function isRoomMember(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const m = value as Record<string, unknown>;
  if (typeof m.connId !== 'string' || m.connId.length === 0 || m.connId.length > 64 || DANGEROUS_KEYS.has(m.connId)) return false;
  if (!m.bucket || typeof m.bucket !== 'object' || Array.isArray(m.bucket)) return false;
  const b = m.bucket as Record<string, unknown>;
  if (typeof b.tokens !== 'number' || !Number.isFinite(b.tokens) || b.tokens < 0 || b.tokens > DEFAULT_CONFIG.roomBucket.capacity) return false;
  return typeof b.last === 'number' && Number.isFinite(b.last) && b.last >= 0;
}

function isRoomState(value: unknown): value is RoomState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const s = value as Record<string, unknown>;
  if (Object.keys(s).some((k) => DANGEROUS_KEYS.has(k))) return false;
  if (!s.members || typeof s.members !== 'object' || Array.isArray(s.members)) return false;
  const m = s.members as Record<string, unknown>;
  if (Object.keys(m).some((k) => k !== 'host' && k !== 'guest')) return false;
  if (m.host !== undefined && !isRoomMember(m.host)) return false;
  if (m.guest !== undefined && !isRoomMember(m.guest)) return false;
  const host = m.host as { connId: string } | undefined;
  const guest = m.guest as { connId: string } | undefined;
  if (host && guest && host.connId === guest.connId) return false;
  if (typeof s.guestReady !== 'boolean' || typeof s.started !== 'boolean' || typeof s.finished !== 'boolean') return false;
  if (s.finished !== (s.outcome !== null)) return false;
  if (s.outcome !== null) {
    if (!s.started) return false;
    if (!s.outcome || typeof s.outcome !== 'object' || Array.isArray(s.outcome)) return false;
    const o = s.outcome as Record<string, unknown>;
    if (Object.keys(o).some((k) => k !== 'winner' && k !== 'reason' && k !== 'tick')) return false;
    if (typeof o.winner !== 'string' || !OUTCOME_WINNERS.has(o.winner)) return false;
    if (typeof o.reason !== 'string' || !OUTCOME_REASONS.has(o.reason)) return false;
    if (typeof o.tick !== 'number' || !Number.isSafeInteger(o.tick) || o.tick < 0 || o.tick > MAX_TICK) return false;
  }
  return true;
}

function readAttachment(ws: WebSocket): RelayAttachment | null {
  try {
    const raw = ws.deserializeAttachment();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const o = raw as Record<string, unknown>;
    if (o.v !== 2) return null;
    if (typeof o.connId !== 'string' || o.connId.length === 0 || o.connId.length > 64 || DANGEROUS_KEYS.has(o.connId)) return null;
    if (o.role !== 'host' && o.role !== 'guest') return null;
    if (typeof o.room !== 'string' || !ROOM_ID_RE.test(o.room)) return null;
    if (!isRoomState(o.state)) return null;
    if (o.startedAt !== undefined && (typeof o.startedAt !== 'number' || !Number.isFinite(o.startedAt) || o.startedAt < 0)) return null;
    const own = o.state.members[o.role];
    const other = o.state.members[o.role === 'host' ? 'guest' : 'host'];
    if (!own || own.connId !== o.connId) return null;
    if (other && other.connId === o.connId) return null;
    return o as unknown as RelayAttachment;
  } catch {
    return null;
  }
}

export class Relay {
  private readonly ctx: DurableObjectState;
  private readonly env: Env;
  // Anonymous per-room correlation id; ephemeral DO memory, never roomId/token/IP.
  private readonly matchId = randomId(12);
  private matchStartedAt = 0;
  private msgIn = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.env = env;
    const check = validateConfig(DEFAULT_CONFIG);
    if (!check.ok) throw new Error('invalid_net_config:' + check.reason);
  }

  private ctxOf(now: number): RoomCtx {
    return { now, config: DEFAULT_CONFIG, mode: parseMode(this.env.QUICK_MATCH_MODE) };
  }

  private dropSocket(ws: WebSocket, code: number, reason: string): void {
    if (parseMode(this.env.QUICK_MATCH_MODE) === 'stop') {
      safeSend(ws, { v: 1, t: 'ctrl', c: 'stop' });
      safeClose(ws, 1012, 'unavailable');
    } else {
      safeClose(ws, code, reason);
    }
  }

  private load(room: string): { state: RoomState; sockets: Map<string, WebSocket>; members: MemberSocket[] } {
    const sockets = new Map<string, WebSocket>();
    const members: MemberSocket[] = [];
    const bound = this.ctx.id.name;
    const seen = new Map<string, { ws: WebSocket; att: RelayAttachment }>();
    for (const ws of this.ctx.getWebSockets()) {
      if (!socketUsable(ws)) continue;
      const att = readAttachment(ws);
      if (!att || att.room !== room || (bound !== undefined && att.room !== bound)) {
        this.dropSocket(ws, 1011, 'internal');
        continue;
      }
      // Duplicate connId: the newest socket wins; invalidate the older attachment before
      // closing so its close event cannot remove the winning socket's member.
      const prev = seen.get(att.connId);
      if (prev) {
        try {
          prev.ws.serializeAttachment({ v: 0 });
        } catch {
          // ignore
        }
        this.dropSocket(prev.ws, 1011, 'duplicate');
      }
      seen.set(att.connId, { ws, att });
    }
    let state: RoomState | null = null;
    let stateJson = '';
    for (const { ws, att } of seen.values()) {
      if (members.some((m) => m.role === att.role)) {
        this.dropSocket(ws, 1011, 'internal');
        continue;
      }
      const json = JSON.stringify(att.state);
      if (state === null) {
        state = att.state;
        stateJson = json;
      } else if (json !== stateJson) {
        this.dropSocket(ws, 1011, 'internal');
        continue;
      }
      sockets.set(att.connId, ws);
      members.push({ connId: att.connId, role: att.role, ws });
      if (typeof att.startedAt === 'number' && att.startedAt > 0 && this.matchStartedAt === 0) {
        this.matchStartedAt = att.startedAt;
      }
    }
    return { state: state ?? emptyRoomState(), sockets, members };
  }

  private persist(state: RoomState, members: MemberSocket[], room: string): string[] {
    const failed: string[] = [];
    for (const m of members) {
      if (!socketUsable(m.ws)) continue;
      const att: RelayAttachment = {
        v: 2,
        connId: m.connId,
        role: m.role,
        room,
        state,
        ...(this.matchStartedAt > 0 ? { startedAt: this.matchStartedAt } : {}),
      };
      try {
        m.ws.serializeAttachment(att);
      } catch {
        failed.push(m.connId);
        safeClose(m.ws, 1011, 'internal');
      }
    }
    return failed;
  }

  private applyEffects(effects: RoomEffect[], sockets: Map<string, WebSocket>, members?: MemberSocket[]): string[] {
    const failed: string[] = [];
    for (const e of effects) {
      const ws = sockets.get(e.connId);
      if (e.t === 'send') {
        if (!ws || !socketUsable(ws)) {
          if (!failed.includes(e.connId)) failed.push(e.connId);
          continue;
        }
        try {
          ws.send(JSON.stringify(e.msg));
        } catch {
          if (!failed.includes(e.connId)) failed.push(e.connId);
        }
      } else {
        // Atomic cleanup: remove the member/socket before closing so a closing socket can never be
        // resurrected or conflict with a fresh joiner while the close handshake is in flight.
        sockets.delete(e.connId);
        if (members) {
          const idx = members.findIndex((m) => m.connId === e.connId);
          if (idx >= 0) members.splice(idx, 1);
        }
        if (ws) safeClose(ws, e.code, e.reason);
      }
    }
    return failed;
  }

  private sweepStop(cur: { sockets: Map<string, WebSocket>; members: MemberSocket[] }, mode: RoomCtx['mode']): void {
    if (mode !== 'stop') return;
    for (const [connId, ws] of [...cur.sockets]) {
      safeSend(ws, { v: 1, t: 'ctrl', c: 'stop' });
      safeClose(ws, 1012, 'unavailable');
      cur.sockets.delete(connId);
    }
    cur.members.length = 0;
  }

  private cleanupFailedSends(failed: string[], room: string, ctx: RoomCtx, baseState?: RoomState): RoomState {
    let state = baseState ?? this.load(room).state;
    const queue = [...new Set(failed)];
    const seen = new Set<string>();
    while (queue.length > 0) {
      const connId = queue.shift()!;
      if (seen.has(connId)) continue;
      seen.add(connId);
      const cur = this.load(room);
      const leavingRole = state.members.host?.connId === connId ? 'host' : state.members.guest?.connId === connId ? 'guest' : null;
      const res = reduceRoom(state, { t: 'leave', connId }, ctx);
      state = res.state;
      const nextFailed = this.applyEffects(res.effects, cur.sockets, cur.members);
      const w = cur.sockets.get(connId);
      if (w) safeClose(w, 1011, 'internal');
      for (const f of nextFailed) if (!seen.has(f)) queue.push(f);
      this.sweepStop(cur, ctx.mode);
      if (leavingRole && !state.finished && ctx.mode !== 'stop') {
        const durationMs = this.matchStartedAt > 0 ? Math.max(0, ctx.now - this.matchStartedAt) : 0;
        this.reportFinish(room, durationMs, 'disconnect', leavingRole === 'host' ? 'guest' : 'host', ctx.now);
      }
      const pfailed = this.persist(state, cur.members, room);
      for (const f of pfailed) if (!seen.has(f)) queue.push(f);
    }
    return state;
  }

  private finishReduction(
    room: string,
    cur: { state: RoomState; sockets: Map<string, WebSocket>; members: MemberSocket[] },
    ctx: RoomCtx,
    res: { state: RoomState; effects: RoomEffect[] },
  ): RoomState {
    const closed: string[] = [];
    for (const e of res.effects) if (e.t === 'close') closed.push(e.connId);
    const preState = cur.state;
    const closedRoles = new Map<string, RoomRole>();
    for (const connId of closed) {
      const role = preState.members.host?.connId === connId ? 'host' : preState.members.guest?.connId === connId ? 'guest' : null;
      if (role) closedRoles.set(connId, role);
    }
    const failed = this.applyEffects(res.effects, cur.sockets, cur.members);
    let state = res.state;
    if (failed.length > 0) {
      this.cleanupFailedSends(failed, room, ctx, state);
      const fresh = this.load(room);
      cur.state = fresh.state;
      cur.sockets = fresh.sockets;
      cur.members = fresh.members;
      state = fresh.state;
    }
    for (const connId of closed) {
      const role = closedRoles.get(connId);
      if (!role) continue;
      if (ctx.mode === 'stop') {
        state = emptyRoomState();
        break;
      }
      if (state.members[role]?.connId === connId) {
        const leaveRes = reduceRoom(state, { t: 'leave', connId }, ctx);
        state = leaveRes.state;
        const failedLeave = this.applyEffects(leaveRes.effects, cur.sockets, cur.members);
        if (failedLeave.length > 0) {
          this.cleanupFailedSends(failedLeave, room, ctx, state);
          const fresh = this.load(room);
          cur.state = fresh.state;
          cur.sockets = fresh.sockets;
          cur.members = fresh.members;
          state = fresh.state;
        }
      }
      if (!preState.finished) {
        const durationMs = this.matchStartedAt > 0 ? Math.max(0, ctx.now - this.matchStartedAt) : 0;
        this.reportFinish(room, durationMs, 'disconnect', role === 'host' ? 'guest' : 'host', ctx.now);
      }
    }
    this.sweepStop(cur, ctx.mode);
    const pfailed = this.persist(state, cur.members, room);
    if (pfailed.length > 0) state = this.cleanupFailedSends(pfailed, room, ctx, state);
    return state;
  }

  private reportFinish(room: string, durationMs: number, reason: string, winner: string, now: number): void {
    if (!this.env.STATS) return;
    const task = finishMatch(this.env, dayKey(now), room, durationMs, reason, winner, now).catch(() => false);
    try {
      this.ctx.waitUntil?.(task);
    } catch {
      // Best-effort only; an unawaited finish never affects the match.
    }
  }

  private handleLeave(room: string, connId: string): void {
    const cur = this.load(room);
    const now = Date.now();
    const ctx = this.ctxOf(now);
    const role = cur.state.members.host?.connId === connId ? 'host' : cur.state.members.guest?.connId === connId ? 'guest' : null;
    if (role === null) return;
    // Clear the reserved active row even if the room dies before start; only a started match logs finish.
    const disconnectFinish = !cur.state.finished && ctx.mode !== 'stop';
    const startedLeave = cur.state.started && disconnectFinish;
    const durationMs = this.matchStartedAt > 0 ? Math.max(0, now - this.matchStartedAt) : 0;
    if (startedLeave) {
      logEvent('finish', {
        matchId: this.matchId,
        role,
        outcome: 'defeat',
        reason: 'disconnect',
        msgIn: this.msgIn + 1,
        durationMs,
      });
    }
    this.msgIn += 1;
    const res = reduceRoom(cur.state, { t: 'leave', connId }, ctx);
    this.finishReduction(room, cur, ctx, res);
    if (disconnectFinish) this.reportFinish(room, durationMs, 'disconnect', role === 'host' ? 'guest' : 'host', now);
  }

  async fetch(request: Request): Promise<Response> {
    const mode = modeOf(this.env);
    if (mode !== 'on') return jsonResponse({ error: 'quick_unavailable', mode }, 503, { 'Retry-After': '60' });
    if (!this.env.TICKET_SECRET) return jsonResponse({ error: 'server_misconfigured' }, 503, { 'Retry-After': '60' });
    const url = new URL(request.url);
    const role = request.headers.get('x-gal-role');
    const headerRoom = request.headers.get('x-gal-room') ?? '';
    const queryRoom = url.searchParams.get('room') ?? '';
    if (role !== 'host' && role !== 'guest') return jsonResponse({ error: 'bad_role' }, 400);
    if (!ROOM_ID_RE.test(headerRoom) || headerRoom !== queryRoom) return jsonResponse({ error: 'bad_room' }, 400);
    const room = headerRoom;
    const bound = this.ctx.id.name;
    if (bound !== undefined && bound !== room) return jsonResponse({ error: 'bad_room' }, 400);
    const cur = this.load(room);
    if (cur.state.members[role]) return jsonResponse({ error: 'role_taken' }, 409);
    // Kept as a contract/backstop: unreachable while role is one of the two slots above.
    if (cur.state.members.host && cur.state.members.guest) return jsonResponse({ error: 'room_full' }, 409);
    const now = Date.now();
    const ctx = this.ctxOf(now);
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    const connId = randomId(16);
    const res = reduceRoom(cur.state, { t: 'join', connId, role }, ctx);
    let newClose: { code: number; reason: string } | null = null;
    for (const e of res.effects) {
      if (e.t === 'close' && e.connId === connId) newClose = { code: e.code, reason: e.reason };
    }
    if (newClose) {
      const status = newClose.code === 4002 ? 409 : 503;
      const body =
        newClose.code === 4002 && (newClose.reason === 'role_taken' || newClose.reason === 'room_full')
          ? { error: newClose.reason }
          : { error: 'unavailable' };
      return jsonResponse(body, status, status === 503 ? { 'Retry-After': '60' } : {});
    }
    cur.sockets.set(connId, server);
    cur.members.push({ connId, role, ws: server });
    this.ctx.acceptWebSocket(server);
    const pfailed = this.persist(res.state, cur.members, room);
    const failed = this.applyEffects(res.effects, cur.sockets, cur.members);
    const allFailed = [...new Set([...failed, ...pfailed])];
    if (allFailed.length > 0) this.cleanupFailedSends(allFailed, room, ctx, res.state);
    if (pfailed.includes(connId)) return jsonResponse({ error: 'unavailable' }, 503, { 'Retry-After': '60' });
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { 'Sec-WebSocket-Protocol': BASE_PROTOCOL },
    });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    try {
      const att = readAttachment(ws);
      if (!att) {
        safeClose(ws, 1011, 'internal');
        return;
      }
      const room = this.ctx.id.name ?? att.room;
      if (att.room !== room) {
        safeClose(ws, 1011, 'internal');
        return;
      }
      const cur = this.load(room);
      if (!cur.sockets.has(att.connId)) {
        safeClose(ws, 1011, 'internal');
        return;
      }
      const now = Date.now();
      const ctx = this.ctxOf(now);
      const wasStarted = cur.state.started;
      const wasFinished = cur.state.finished;
      this.msgIn += 1;
      const res = reduceRoom(cur.state, { t: 'message', connId: att.connId, raw }, ctx);
      if ((!wasStarted || this.matchStartedAt === 0) && res.state.started) this.matchStartedAt = now;
      const durationMs = this.matchStartedAt > 0 ? Math.max(0, now - this.matchStartedAt) : 0;
      for (const e of res.effects) {
        if (e.t === 'close' && e.connId === att.connId && e.code !== 1000 && ctx.mode === 'on') {
          logEvent('error', { matchId: this.matchId, role: att.role, reason: e.reason, msgIn: this.msgIn, durationMs });
        }
      }
      let finishInfo: { durationMs: number; reason: string; winner: string } | null = null;
      if (!wasFinished && res.state.finished && res.state.outcome && ctx.mode !== 'stop') {
        const w = res.state.outcome.winner;
        const outcome = w === 'draw' ? 'draw' : w === att.role ? 'victory' : 'defeat';
        finishInfo = { durationMs, reason: res.state.outcome.reason, winner: w };
        logEvent('finish', {
          matchId: this.matchId,
          role: att.role,
          outcome,
          reason: res.state.outcome.reason,
          msgIn: this.msgIn,
          durationMs,
        });
      }
      this.finishReduction(room, cur, ctx, res);
      if (finishInfo) this.reportFinish(room, finishInfo.durationMs, finishInfo.reason, finishInfo.winner, now);
    } catch {
      safeClose(ws, 1011, 'internal');
    }
  }

  webSocketClose(ws: WebSocket, code: number, reason: string): void {
    const att = readAttachment(ws);
    if (att) this.handleLeave(this.ctx.id.name ?? att.room, att.connId);
    if (code !== 1006) safeClose(ws, code, reason);
  }

  webSocketError(ws: WebSocket): void {
    const att = readAttachment(ws);
    if (att) {
      try {
        this.handleLeave(this.ctx.id.name ?? att.room, att.connId);
      } catch {
        // best effort
      }
    }
    safeClose(ws, 1011, 'ws_error');
  }
}

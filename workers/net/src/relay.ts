import { DEFAULT_CONFIG, parseMode } from '../../../src/net/config.ts';
import type { RoomRole } from '../../../src/net/protocol.ts';
import { BASE_PROTOCOL, randomId } from '../../../src/net/tokens.ts';
import {
  emptyRoomState,
  reduceRoom,
  type RoomCtx,
  type RoomEffect,
  type RoomState,
} from '../../../src/net/roomCore.ts';
import { jsonResponse, modeOf, ROOM_ID_RE, safeClose, socketUsable, type Env } from './http.ts';

interface RelayAttachment {
  v: 2;
  connId: string;
  role: RoomRole;
  room: string;
  state: RoomState;
}

interface MemberSocket {
  connId: string;
  role: RoomRole;
  ws: WebSocket;
}

function isRoomMember(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const m = value as Record<string, unknown>;
  if (typeof m.connId !== 'string' || m.connId.length === 0) return false;
  if (!m.bucket || typeof m.bucket !== 'object' || Array.isArray(m.bucket)) return false;
  const b = m.bucket as Record<string, unknown>;
  return typeof b.tokens === 'number' && Number.isFinite(b.tokens) && typeof b.last === 'number' && Number.isFinite(b.last);
}

function isRoomState(value: unknown): value is RoomState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const s = value as Record<string, unknown>;
  if (!s.members || typeof s.members !== 'object' || Array.isArray(s.members)) return false;
  const m = s.members as Record<string, unknown>;
  if (m.host !== undefined && !isRoomMember(m.host)) return false;
  if (m.guest !== undefined && !isRoomMember(m.guest)) return false;
  if (typeof s.guestReady !== 'boolean' || typeof s.started !== 'boolean' || typeof s.finished !== 'boolean') return false;
  if (s.outcome !== null) {
    if (!s.outcome || typeof s.outcome !== 'object' || Array.isArray(s.outcome)) return false;
    const o = s.outcome as Record<string, unknown>;
    if (typeof o.winner !== 'string' || typeof o.reason !== 'string' || typeof o.tick !== 'number') return false;
  }
  return true;
}

function readAttachment(ws: WebSocket): RelayAttachment | null {
  try {
    const raw = ws.deserializeAttachment();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const o = raw as Record<string, unknown>;
    if (o.v !== 2) return null;
    if (typeof o.connId !== 'string' || o.connId.length === 0 || o.connId.length > 64) return null;
    if (o.role !== 'host' && o.role !== 'guest') return null;
    if (typeof o.room !== 'string' || !ROOM_ID_RE.test(o.room)) return null;
    if (!isRoomState(o.state)) return null;
    const host = o.state.members.host;
    const guest = o.state.members.guest;
    if (host && guest && host.connId === guest.connId) return null;
    const own = o.state.members[o.role];
    const other = o.state.members[o.role === 'host' ? 'guest' : 'host'];
    if (own && own.connId !== o.connId) return null;
    if (other && other.connId === o.connId) return null;
    return o as unknown as RelayAttachment;
  } catch {
    return null;
  }
}

export class Relay {
  private readonly ctx: DurableObjectState;
  private readonly env: Env;

  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }

  private ctxOf(now: number): RoomCtx {
    return { now, config: DEFAULT_CONFIG, mode: parseMode(this.env.QUICK_MATCH_MODE) };
  }

  private load(room: string): { state: RoomState; sockets: Map<string, WebSocket>; members: MemberSocket[] } {
    const sockets = new Map<string, WebSocket>();
    const members: MemberSocket[] = [];
    const bound = this.ctx.id.name;
    let state: RoomState | null = null;
    let stateJson = '';
    for (const ws of this.ctx.getWebSockets()) {
      if (!socketUsable(ws)) continue;
      const att = readAttachment(ws);
      if (!att || att.room !== room || (bound !== undefined && att.room !== bound)) {
        safeClose(ws, 1011, 'internal');
        continue;
      }
      if (sockets.has(att.connId) || members.some((m) => m.role === att.role)) {
        safeClose(ws, 1011, 'internal');
        continue;
      }
      const json = JSON.stringify(att.state);
      if (state === null) {
        state = att.state;
        stateJson = json;
      } else if (json !== stateJson) {
        safeClose(ws, 1011, 'internal');
        continue;
      }
      sockets.set(att.connId, ws);
      members.push({ connId: att.connId, role: att.role, ws });
    }
    return { state: state ?? emptyRoomState(), sockets, members };
  }

  private persist(state: RoomState, members: MemberSocket[], room: string): void {
    for (const m of members) {
      if (!socketUsable(m.ws)) continue;
      const att: RelayAttachment = { v: 2, connId: m.connId, role: m.role, room, state };
      try {
        m.ws.serializeAttachment(att);
      } catch {
        safeClose(m.ws, 1011, 'internal');
      }
    }
  }

  private applyEffects(effects: RoomEffect[], sockets: Map<string, WebSocket>): string[] {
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
      } else if (ws) {
        safeClose(ws, e.code, e.reason);
      }
    }
    return failed;
  }

  private cleanupFailedSends(failed: string[], room: string, ctx: RoomCtx): void {
    const queue = [...new Set(failed)];
    const seen = new Set<string>();
    while (queue.length > 0) {
      const connId = queue.shift()!;
      if (seen.has(connId)) continue;
      seen.add(connId);
      const cur = this.load(room);
      const res = reduceRoom(cur.state, { t: 'leave', connId }, ctx);
      this.persist(res.state, cur.members, room);
      const nextFailed = this.applyEffects(res.effects, cur.sockets);
      const w = cur.sockets.get(connId);
      if (w) safeClose(w, 1011, 'internal');
      for (const f of nextFailed) if (!seen.has(f)) queue.push(f);
    }
  }

  private handleLeave(room: string, connId: string): void {
    const cur = this.load(room);
    const ctx = this.ctxOf(Date.now());
    const res = reduceRoom(cur.state, { t: 'leave', connId }, ctx);
    this.persist(res.state, cur.members, room);
    const failed = this.applyEffects(res.effects, cur.sockets);
    if (failed.length > 0) this.cleanupFailedSends(failed, room, ctx);
  }

  async fetch(request: Request): Promise<Response> {
    const mode = modeOf(this.env);
    if (mode !== 'on') return jsonResponse({ error: 'quick_unavailable', mode }, 503, { 'Retry-After': '60' });
    if (!this.env.TICKET_SECRET) return jsonResponse({ error: 'server_misconfigured' }, 503);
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
    this.persist(res.state, cur.members, room);
    const failed = this.applyEffects(res.effects, cur.sockets);
    if (failed.length > 0) this.cleanupFailedSends(failed, room, ctx);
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
      const ctx = this.ctxOf(Date.now());
      const res = reduceRoom(cur.state, { t: 'message', connId: att.connId, raw }, ctx);
      this.persist(res.state, cur.members, room);
      const failed = this.applyEffects(res.effects, cur.sockets);
      if (failed.length > 0) this.cleanupFailedSends(failed, room, ctx);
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

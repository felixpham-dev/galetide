import {
  FASTEST_WIN_MAX_MS,
  MAX_DAILY_MATCH_CAP,
  activeCutoff,
  dayKey,
  isValidFastestWin,
  nextFastestWin,
} from '../../../src/net/statsCore.ts';
import { jsonResponse, ROOM_ID_RE, type Env } from './http.ts';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const REASON_RE = /^(sunk|timeout|surrender|disconnect|idle)$/;
const WINNER_RE = /^(host|guest|draw)$/;

export interface StatsCounters {
  matchesToday: number;
  fastestWinMs: number | null;
  activeRooms: number;
}

function statsStub(env: Env): Fetcher | null {
  return env.STATS ? env.STATS.get(env.STATS.idFromName('stats')) : null;
}

function postInternal(stub: Fetcher, path: string, body: unknown): Promise<Response> {
  return stub.fetch(
    new Request('https://stats.internal' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    }),
  );
}

function isInt(v: unknown, min: number, max = Number.MAX_SAFE_INTEGER): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
}

function isDay(v: unknown): v is string {
  return typeof v === 'string' && DAY_RE.test(v);
}

export async function statsCounters(env: Env, day: string, cap: number, nowMs: number): Promise<StatsCounters | null> {
  try {
    const stub = statsStub(env);
    if (!stub) return null;
    const res = await postInternal(stub, '/internal/snapshot', { day, cap, nowMs });
    if (!res.ok) return null;
    const body = (await res.json()) as { matchesToday?: unknown; fastestWinMs?: unknown; activeRooms?: unknown };
    if (!isInt(body.matchesToday, 0)) return null;
    if (!isInt(body.activeRooms, 0)) return null;
    const f = body.fastestWinMs;
    if (f !== null && !isInt(f, 1, FASTEST_WIN_MAX_MS)) return null;
    return { matchesToday: body.matchesToday, fastestWinMs: f, activeRooms: body.activeRooms };
  } catch {
    return null;
  }
}

export async function reserveMatch(
  env: Env,
  room: string,
  day: string,
  cap: number,
  nowMs: number,
): Promise<{ ok: boolean; remaining: number } | null> {
  try {
    const stub = statsStub(env);
    if (!stub) return null;
    const res = await postInternal(stub, '/internal/reserve', { room, day, cap, nowMs });
    if (!res.ok) return null;
    const body = (await res.json()) as { ok?: unknown; remaining?: unknown };
    if (typeof body.ok !== 'boolean') return null;
    const remaining = isInt(body.remaining, 0) ? body.remaining : 0;
    return { ok: body.ok, remaining };
  } catch {
    return null;
  }
}

export async function finishMatch(
  env: Env,
  day: string,
  room: string,
  durationMs: number,
  reason: string,
  winner: string,
  nowMs: number,
): Promise<boolean> {
  try {
    const stub = statsStub(env);
    if (!stub) return false;
    const res = await postInternal(stub, '/internal/finish', { day, room, durationMs, reason, winner, nowMs });
    return res.ok;
  } catch {
    return false;
  }
}

export class Stats {
  private readonly ctx: DurableObjectState;
  private readonly sql: SqlStorage;

  constructor(ctx: DurableObjectState) {
    this.ctx = ctx;
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS daily (day TEXT PRIMARY KEY, matches INTEGER NOT NULL, fastest_ms INTEGER)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS active (room TEXT PRIMARY KEY, started_ms INTEGER NOT NULL)');
  }

  private async readBody(request: Request): Promise<Record<string, unknown> | null> {
    try {
      const raw = await request.text();
      if (raw.length === 0 || raw.length > 1024) return null;
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      return parsed as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  private snapshot(body: Record<string, unknown>): Response {
    const { day, cap, nowMs } = body;
    if (!isDay(day) || !isInt(cap, 1, MAX_DAILY_MATCH_CAP) || !isInt(nowMs, 0)) {
      return jsonResponse({ error: 'bad_request' }, 400);
    }
    const cutoff = activeCutoff(nowMs);
    const daily = this.sql
      .exec<{ matches: number; fastest_ms: number | null }>('SELECT matches, fastest_ms FROM daily WHERE day = ?', day)
      .toArray()[0];
    this.sql.exec('DELETE FROM active WHERE started_ms < ?', cutoff);
    const active = this.sql.exec<{ room: string }>('SELECT room FROM active WHERE started_ms >= ?', cutoff).toArray();
    const matches = daily ? Number(daily.matches) : 0;
    const rawFastest = daily && daily.fastest_ms !== null ? Number(daily.fastest_ms) : null;
    const fastestWinMs = isInt(rawFastest, 1, FASTEST_WIN_MAX_MS) ? rawFastest : null;
    return jsonResponse(
      {
        matchesToday: isInt(matches, 0) ? matches : 0,
        fastestWinMs,
        activeRooms: active.length,
      },
      200,
    );
  }

  private reserve(body: Record<string, unknown>): Response {
    const { room, day, cap, nowMs } = body;
    if (!isDay(day) || !isInt(cap, 1, MAX_DAILY_MATCH_CAP) || !isInt(nowMs, 0)) {
      return jsonResponse({ error: 'bad_request' }, 400);
    }
    if (typeof room !== 'string' || !ROOM_ID_RE.test(room)) return jsonResponse({ error: 'bad_request' }, 400);
    const matches = this.ctx.storage.transactionSync(() => {
      const rows = this.sql
        .exec<{ matches: number }>(
          `INSERT INTO daily (day, matches, fastest_ms) VALUES (?, 1, NULL)
           ON CONFLICT(day) DO UPDATE SET matches = daily.matches + 1 WHERE daily.matches < ?
           RETURNING matches`,
          day,
          cap,
        )
        .toArray();
      if (rows.length === 0) return null;
      const count = Number(rows[0]!.matches);
      if (!isInt(count, 1, cap)) return null;
      this.sql.exec(
        `INSERT INTO active (room, started_ms) VALUES (?, ?)
         ON CONFLICT(room) DO UPDATE SET started_ms = excluded.started_ms`,
        room,
        nowMs,
      );
      return count;
    });
    if (matches === null) return jsonResponse({ ok: false, remaining: 0 }, 200);
    return jsonResponse({ ok: true, remaining: Math.max(0, cap - matches) }, 200);
  }

  private finish(body: Record<string, unknown>): Response {
    const { room, day, durationMs, reason, winner, nowMs } = body;
    if (!isDay(day) || !isInt(nowMs, 0)) return jsonResponse({ error: 'bad_request' }, 400);
    if (typeof room !== 'string' || !ROOM_ID_RE.test(room)) return jsonResponse({ error: 'bad_request' }, 400);
    if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) return jsonResponse({ error: 'bad_request' }, 400);
    if (typeof reason !== 'string' || !REASON_RE.test(reason)) return jsonResponse({ error: 'bad_request' }, 400);
    if (typeof winner !== 'string' || !WINNER_RE.test(winner)) return jsonResponse({ error: 'bad_request' }, 400);
    this.ctx.storage.transactionSync(() => {
      const activeRow = this.sql
        .exec<{ started_ms: number }>('SELECT started_ms FROM active WHERE room = ?', room)
        .toArray()[0];
      this.sql.exec('DELETE FROM active WHERE room = ?', room);
      if (!isValidFastestWin(durationMs, reason, winner)) return;
      const startMs = activeRow ? Number(activeRow.started_ms) : Number.NaN;
      // Attribute a cross-UTC-midnight finish to the UTC day the match was reserved on.
      const matchDay = isInt(startMs, 0) ? dayKey(startMs) : day;
      const row = this.sql
        .exec<{ fastest_ms: number | null }>('SELECT fastest_ms FROM daily WHERE day = ?', matchDay)
        .toArray()[0];
      if (!row) return;
      const prev = isInt(row.fastest_ms, 1, FASTEST_WIN_MAX_MS) ? row.fastest_ms : null;
      const next = nextFastestWin(prev, durationMs, reason, winner);
      if (next !== null && next !== prev) this.sql.exec('UPDATE daily SET fastest_ms = ? WHERE day = ?', next, matchDay);
    });
    return jsonResponse({ ok: true }, 200);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/internal/snapshot' || url.pathname === '/internal/reserve' || url.pathname === '/internal/finish') {
      if (request.method !== 'POST') return jsonResponse({ error: 'method_not_allowed' }, 405, { Allow: 'POST' });
      const body = await this.readBody(request);
      if (!body) return jsonResponse({ error: 'bad_request' }, 400);
      if (url.pathname === '/internal/snapshot') return this.snapshot(body);
      if (url.pathname === '/internal/reserve') return this.reserve(body);
      return this.finish(body);
    }
    return jsonResponse({ error: 'not_found' }, 404);
  }
}

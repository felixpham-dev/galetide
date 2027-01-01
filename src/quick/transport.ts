// Browser-only transport: geo preflight, WebSocket lobby/room, build-time base URL.
import { encodeTokenProtocols } from '../net/tokens.ts';
import { normalizeRegion } from '../net/config.ts';
import { parseStatsBody, type StatsSnapshot } from '../net/statsCore.ts';
import type { MatchedMsg } from '../net/protocol.ts';

export interface GeoInfo {
  healthy: boolean;
  country: string;
  mode: string;
}

function envBase(): string | undefined {
  const m = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  const v = m?.VITE_NET_BASE;
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
}

/** Single build-time Worker base; empty -> same origin. No runtime query override. */
export function netBase(): string {
  const raw = envBase();
  if (!raw) return location.origin;
  try {
    const u = new URL(raw);
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) return 'https://invalid.invalid';
    return u.origin;
  } catch {
    return 'https://invalid.invalid';
  }
}

export function wsBase(): string {
  const base = netBase();
  return base.startsWith('https://') ? 'wss://' + base.slice(8) : base.startsWith('http://') ? 'ws://' + base.slice(7) : base;
}

/** Pure geo body parser: tolerates older Workers without `quick`, but `quick:false` is unhealthy. */
export function parseGeoBody(body: unknown): GeoInfo {
  const b = (body ?? {}) as { v?: unknown; country?: unknown; mode?: unknown; quick?: unknown };
  if (b.v !== 1) return { healthy: false, country: 'XX', mode: 'stop' };
  const mode = typeof b.mode === 'string' ? b.mode : 'stop';
  const country = normalizeRegion(b.country);
  const quickOk = b.quick === undefined ? true : b.quick === true;
  return { healthy: mode === 'on' && quickOk, country, mode };
}

export async function probeGeo(): Promise<GeoInfo> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch(netBase() + '/api/geo', { method: 'GET', cache: 'no-store', credentials: 'omit', signal: ctrl.signal });
    if (!res.ok) return { healthy: false, country: 'XX', mode: 'stop' };
    return parseGeoBody(await res.json());
  } catch {
    return { healthy: false, country: 'XX', mode: 'stop' };
  } finally {
    clearTimeout(timer);
  }
}

export async function probeStats(fresh = false, timeoutMs = 5000): Promise<StatsSnapshot | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(netBase() + '/api/stats' + (fresh ? '?fresh=1' : ''), { method: 'GET', cache: 'no-store', credentials: 'omit', signal: ctrl.signal });
    if (!res.ok) return null;
    return parseStatsBody(await res.json());
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface LobbyHandlers {
  onOpen: () => void;
  onMessage: (raw: string) => void;
  onClose: (code: number, reason: string, intentional: boolean) => void;
}

export class LobbySocket {
  private ws: WebSocket | null = null;
  private intentional = false;

  open(h: LobbyHandlers): void {
    this.intentional = false;
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsBase() + '/ws/lobby');
    } catch {
      h.onClose(1006, 'connect_failed', false);
      return;
    }
    this.ws = ws;
    ws.onopen = () => h.onOpen();
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') h.onMessage(ev.data);
    };
    ws.onclose = (ev) => h.onClose(ev.code, ev.reason, this.intentional);
    ws.onerror = () => {
      // close follows; avoid double dispatch
    };
  }

  send(obj: unknown): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(obj));
    return true;
  }

  close(code = 1000, reason = 'bye'): void {
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    this.intentional = true;
    try {
      if (ws.readyState === WebSocket.OPEN) ws.close(code, reason);
      else if (ws.readyState === WebSocket.CONNECTING) ws.close();
    } catch {
      // ignore
    }
  }
}

export interface RoomHandlers {
  onOpen: () => void;
  onMessage: (raw: string) => void;
  onClose: (code: number, reason: string, intentional: boolean) => void;
}

export class RoomSocket {
  private ws: WebSocket | null = null;
  private intentional = false;

  open(creds: MatchedMsg, h: RoomHandlers): void {
    this.intentional = false;
    const url = wsBase() + creds.relayPath + '?room=' + encodeURIComponent(creds.roomId);
    let ws: WebSocket;
    try {
      const protocols = encodeTokenProtocols(creds.token).split(',').map((s) => s.trim());
      ws = new WebSocket(url, protocols);
    } catch {
      h.onClose(1006, 'connect_failed', false);
      return;
    }
    this.ws = ws;
    ws.onopen = () => h.onOpen();
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') h.onMessage(ev.data);
    };
    ws.onclose = (ev) => h.onClose(ev.code, ev.reason, this.intentional);
    ws.onerror = () => {
      // close follows
    };
  }

  send(obj: unknown): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(obj));
      return true;
    } catch {
      return false;
    }
  }

  get isOpen(): boolean {
    return !!this.ws && this.ws.readyState === WebSocket.OPEN;
  }

  close(code = 1000, reason = 'bye'): void {
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    this.intentional = true;
    try {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close(code, reason);
    } catch {
      // ignore
    }
  }

  /** Clear handlers so late callbacks are dropped by generation checks. */
  detach(): void {
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    this.intentional = true;
    ws.onopen = null;
    ws.onmessage = null;
    ws.onclose = null;
    ws.onerror = null;
    try {
      ws.close(1000, 'bye');
    } catch {
      // ignore
    }
  }
}

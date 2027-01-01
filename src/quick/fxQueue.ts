// Pure guest FX queue: release by presentation tick or wall-clock fallback so stalled timelines never leak FX.
import type { WireEvent } from '../net/client.ts';

export interface QueuedFx {
  tick: number;
  at: number;
  ev: WireEvent;
}

export const FX_QUEUE_MAX = 128;
export const FX_QUEUE_MAX_WAIT_MS = 750;

export function enqueueFx(queue: QueuedFx[], ev: WireEvent, nowMs: number, maxLen = FX_QUEUE_MAX): QueuedFx[] {
  const next = [...queue, { tick: ev.tick, at: nowMs, ev }];
  const cap = Number.isFinite(maxLen) ? Math.max(1, Math.floor(maxLen)) : FX_QUEUE_MAX;
  return next.length > cap ? next.slice(next.length - cap) : next;
}

export function takeDueFx(
  queue: QueuedFx[],
  renderTick: number,
  nowMs: number,
  maxWaitMs = FX_QUEUE_MAX_WAIT_MS,
): { due: WireEvent[]; rest: QueuedFx[] } {
  const due: WireEvent[] = [];
  const rest: QueuedFx[] = [];
  const waitMs = Number.isFinite(maxWaitMs) ? Math.max(0, maxWaitMs) : FX_QUEUE_MAX_WAIT_MS;
  for (const item of queue) {
    if (item.tick <= renderTick || nowMs - item.at >= waitMs) due.push(item.ev);
    else rest.push(item);
  }
  return { due, rest };
}

// Pure Quick Match copy helpers (no DOM) so netcheck/selfcheck can test them.
import type { QuickErrorCode } from '../net/sessionFsm.ts';
import type { PvpOutcome } from '../sim/pvp.ts';

export const ERROR_COPY: Record<QuickErrorCode, string> = {
  version_mismatch: 'Please refresh to update Quick Match.',
  relay_unavailable: 'Quick Match is unavailable right now',
  queue_timeout: 'No stranger available right now.',
  room_timeout: "Couldn't connect to the match.",
  peer_left: 'Your opponent left.',
  peer_idle: 'Rival is idle',
  disconnected: 'Connection lost. Try again.',
  surrender: 'You conceded the duel.',
  oversize: 'Connection error. Please try again.',
  rate_limited: 'Too many attempts — wait a moment and try again.',
  token_expired: 'Your seat expired. Search again.',
  network: 'Connection lost. Try again.',
  busy: 'Quick Match is busy right now — try again shortly.',
  cooldown: 'Wait a moment before searching again.',
  daily_limit: 'Free daily 1v1 plays are used up. Resets 00:00 UTC.',
  interrupted: 'Cancelled — you left before the match started.',
};

export const PEER_IDLE_TEXT = 'Rival is idle';

export function errorPanelTitle(code: QuickErrorCode): string {
  if (code === 'queue_timeout') return 'NO STRANGER AVAILABLE';
  if (code === 'version_mismatch') return 'UPDATE REQUIRED';
  if (code === 'room_timeout') return 'CONNECTION FAILED';
  if (code === 'daily_limit') return 'DAILY 1V1 LIMIT REACHED';
  return 'QUICK MATCH';
}

export function errorRetryLabel(code: QuickErrorCode): string {
  if (code === 'queue_timeout') return 'SEARCH AGAIN';
  if (code === 'version_mismatch') return 'RELOAD';
  return 'TRY AGAIN';
}

function reasonDetail(reason: string, win: boolean | null): string {
  switch (reason) {
    case 'sunk':
      return win === null ? 'BOTH SHIPS SUNK' : win ? 'RIVAL SHIP SUNK' : 'YOUR SHIP SANK';
    case 'timeout':
      return 'TIME EXPIRED';
    case 'surrender':
      return win === null ? 'DRAW — SURRENDER' : 'SURRENDER';
    case 'disconnect':
      return win === null ? 'DRAW — DISCONNECT' : win ? 'RIVAL DISCONNECTED' : 'YOU DISCONNECTED';
    case 'idle':
      return win === null ? 'DRAW — IDLE' : win ? 'RIVAL WENT IDLE' : 'YOU WERE IDLE';
    default:
      return String(reason).toUpperCase();
  }
}

export function resultCopyLocal(outcome: PvpOutcome, localSlot: 0 | 1): { title: string; detail: string } {
  if (outcome.winner === null) {
    return { title: 'DRAW', detail: reasonDetail(outcome.reason, null) };
  }
  const win = outcome.winner === localSlot;
  return { title: win ? 'VICTORY' : 'DEFEAT', detail: reasonDetail(outcome.reason, win) };
}

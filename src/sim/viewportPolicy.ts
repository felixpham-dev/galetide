export const RESIZE_DEBOUNCE_MS = 120;

export type AutoPauseReason = 'user' | 'rotate' | 'hidden' | 'blur';

export function isPortraitViewport(width: number, height: number): boolean {
  return (
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width > 0 &&
    height > 0 &&
    width < height
  );
}

export function isActivePhase(phase: string): boolean {
  return phase === 'countdown' || phase === 'racing' || phase === 'sinking';
}

export function shouldAutoPause(phase: string, paused: boolean): boolean {
  return isActivePhase(phase) && !paused;
}

export function shouldRotateLock(
  touchCapable: boolean,
  width: number,
  height: number,
  phase: string,
): boolean {
  return touchCapable && isActivePhase(phase) && isPortraitViewport(width, height);
}

export function shouldShowRotateOverlay(
  touchCapable: boolean,
  width: number,
  height: number,
  phase: string,
  paused: boolean,
  reason: AutoPauseReason | null,
): boolean {
  return (
    touchCapable &&
    isActivePhase(phase) &&
    isPortraitViewport(width, height) &&
    paused &&
    reason !== null &&
    reason !== 'user'
  );
}

export function canResume(
  touchCapable: boolean,
  width: number,
  height: number,
  phase: string,
): boolean {
  return !shouldRotateLock(touchCapable, width, height, phase);
}

// Single local ship input: keyboard + touch, neutral on blur/pointercancel.
import type { PvpFire, PvpInput } from '../sim/pvp.ts';

type Control = 'left' | 'right' | 'thr' | 'fire' | 'dbl';

export interface LocalInputHooks {
  onNeutral?: () => void;
}

export class LocalInput {
  private keys = new Set<string>();
  private held = { left: false, right: false, thr: false };
  private fireQueue: PvpFire[] = [];
  private pointers = new Map<number, { control: Control; button: HTMLElement }>();
  private buttons: HTMLElement[] = [];
  private hooks: LocalInputHooks;
  fireEdges = 0;

  constructor(hooks: LocalInputHooks = {}) {
    this.hooks = hooks;
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.clear);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerUp);
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  bindButtons(root: ParentNode): void {
    this.buttons = Array.from(root.querySelectorAll<HTMLElement>('[data-qc]'));
    for (const button of this.buttons) {
      const control = button.dataset.qc as Control;
      if (!['left', 'right', 'thr', 'fire', 'dbl'].includes(control)) continue;
      button.addEventListener('pointerdown', (e) => {
        const pe = e as PointerEvent;
        pe.preventDefault();
        if (this.pointers.has(pe.pointerId)) return;
        this.pointers.set(pe.pointerId, { control, button });
        button.setAttribute('aria-pressed', 'true');
        try {
          button.setPointerCapture(pe.pointerId);
        } catch {
          // best-effort
        }
        if (control === 'fire') this.queueFire('tap');
        else if (control === 'dbl') this.queueFire('double');
        else this.held[control] = true;
      });
      const release = (e: Event) => this.releasePointer((e as PointerEvent).pointerId);
      button.addEventListener('pointerup', release);
      button.addEventListener('pointercancel', release);
      button.addEventListener('lostpointercapture', release);
      button.addEventListener('contextmenu', (e) => e.preventDefault());
    }
  }

  destroy(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.clear);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerUp);
    document.removeEventListener('visibilitychange', this.onVisibility);
  }

  private onVisibility = (): void => {
    if (document.hidden) this.clear();
  };

  private onPointerUp = (e: PointerEvent): void => this.releasePointer(e.pointerId);

  private releasePointer(id: number): void {
    const entry = this.pointers.get(id);
    if (!entry) return;
    this.pointers.delete(id);
    entry.button.removeAttribute('aria-pressed');
    if (entry.control === 'left' || entry.control === 'right' || entry.control === 'thr') this.held[entry.control] = false;
  }

  private queueFire(kind: PvpFire): void {
    if (!kind) return;
    if (this.fireQueue.length < 4) this.fireQueue.push(kind);
    this.fireEdges++;
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (document.querySelector('.qm-overlay:not([hidden])')) return;
    const move = e.code === 'KeyW' || e.code === 'ArrowUp' || e.code === 'KeyS' || e.code === 'ArrowDown' || e.code === 'KeyA' || e.code === 'ArrowLeft' || e.code === 'KeyD' || e.code === 'ArrowRight';
    const fire = e.code === 'KeyF' || e.code === 'Space' || e.code === 'KeyG';
    if (!move && !fire) return;
    e.preventDefault();
    if (e.repeat) return;
    if (fire) {
      this.queueFire(e.code === 'KeyG' ? 'double' : 'tap');
      return;
    }
    this.keys.add(e.code);
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  clear = (): void => {
    this.keys.clear();
    this.held.left = this.held.right = this.held.thr = false;
    this.fireQueue = [];
    for (const [, entry] of this.pointers) entry.button.removeAttribute('aria-pressed');
    this.pointers.clear();
    this.hooks.onNeutral?.();
  };

  /** Consume pending fire edge for this send/tick. */
  takeFire(): PvpFire {
    return this.fireQueue.shift() ?? null;
  }

  peekFire(): PvpFire {
    return this.fireQueue[0] ?? null;
  }

  read(consumeFire = true): PvpInput {
    const up = this.held.thr || this.keys.has('KeyW') || this.keys.has('ArrowUp');
    const down = this.keys.has('KeyS') || this.keys.has('ArrowDown');
    const throttle = up && !down ? 1 : 0;
    let rudder = 0;
    if (this.held.left || this.keys.has('KeyA') || this.keys.has('ArrowLeft')) rudder += 1;
    if (this.held.right || this.keys.has('KeyD') || this.keys.has('ArrowRight')) rudder -= 1;
    return { throttle, rudder: Math.max(-1, Math.min(1, rudder)), fire: consumeFire ? this.takeFire() : null };
  }
}

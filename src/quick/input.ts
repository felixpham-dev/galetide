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
  private buttonAbort: AbortController | null = null;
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
    // Rebind aborts the previous listeners so a second bind can never double-fire.
    this.buttonAbort?.abort();
    const controller = new AbortController();
    this.buttonAbort = controller;
    const signal = controller.signal;
    this.buttons = Array.from(root.querySelectorAll<HTMLElement>('[data-qc]'));
    for (const button of this.buttons) {
      const control = button.dataset.qc as Control;
      if (!['left', 'right', 'thr', 'fire', 'dbl'].includes(control)) continue;
      const isHold = control === 'left' || control === 'right' || control === 'thr';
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
        else if (isHold) this.held[control as 'left' | 'right' | 'thr'] = true;
      }, { signal });
      button.addEventListener('click', (e) => {
        // Keyboard/AT activation produces a detail-0 click; pointer taps already fired on pointerdown.
        if ((e as MouseEvent).detail !== 0) return;
        if (control === 'fire') this.queueFire('tap');
        else if (control === 'dbl') this.queueFire('double');
      }, { signal });
      if (isHold) {
        button.addEventListener('keydown', (e) => {
          const ke = e as KeyboardEvent;
          if (ke.key !== ' ' && ke.key !== 'Enter') return;
          ke.preventDefault();
          if (ke.repeat) return;
          this.held[control as 'left' | 'right' | 'thr'] = true;
          button.setAttribute('aria-pressed', 'true');
        }, { signal });
        button.addEventListener('keyup', (e) => {
          const ke = e as KeyboardEvent;
          if (ke.key !== ' ' && ke.key !== 'Enter') return;
          ke.preventDefault();
          this.held[control as 'left' | 'right' | 'thr'] = false;
          button.removeAttribute('aria-pressed');
        }, { signal });
      }
      const release = (e: Event) => this.releasePointer((e as PointerEvent).pointerId);
      button.addEventListener('pointerup', release, { signal });
      button.addEventListener('pointercancel', release, { signal });
      button.addEventListener('lostpointercapture', release, { signal });
      button.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
    }
  }

  destroy(): void {
    this.buttonAbort?.abort();
    this.buttonAbort = null;
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.clear);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerUp);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.clear();
    this.buttons = [];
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
    const target = e.target as HTMLElement | null;
    if (target && typeof target.closest === 'function' && target.closest('button, a, input, select, textarea, [role="button"], [contenteditable="true"]')) {
      return;
    }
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
    for (const button of this.buttons) button.removeAttribute('aria-pressed');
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

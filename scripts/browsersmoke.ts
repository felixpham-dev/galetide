import { spawn, type ChildProcess } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const DEFAULT_DIST = join(REPO_ROOT, 'dist');
const DEFAULT_OUT = join(REPO_ROOT, 'docs/captures/mobile/smoke');
const SEED = '20261215';
const PHONE_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const DESKTOP_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const MOBILE_TITLE = "GALETIDE — Can't Start";
const MOBILE_H1 = "GALETIDE couldn't start";

type ProfileName =
  | 'phone'
  | 'phone-landscape'
  | 'phone-ios'
  | 'phone-small'
  | 'phone-430'
  | 'phone-568'
  | 'phone-932'
  | 'tablet'
  | 'tablet-landscape'
  | 'desktop';
type LaneKind = 'game' | 'notice' | 'fallback' | 'menu';
type M1Scenario =
  | 'layout'
  | 'duel-touch'
  | 'standard-reset'
  | 'run-touch'
  | 'rotation'
  | 'desktop-input'
  | 'rotate-portrait'
  | 'rotate-duel'
  | 'rotate-run'
  | 'lifecycle'
  | 'resize'
  | 'matrix-small'
  | 'matrix-portrait'
  | 'matrix-large'
  | 'a11y'
  | 'desktop-a11y'
  | 'result-a11y'
  | 'refit-a11y'
  | 'm3-audio'
  | 'm3-share'
  | 'm3-poster'
  | 'm3-poster-fail'
  | 'm3-challenge'
  | 'm3-desktop'
  | 'm4-mobile-low'
  | 'm4-mobile-medium'
  | 'm4-loop'
  | 'm4-context'
  | 'm4-memory'
  | 'm4-desktop'
  | 'm5-mobile-entry'
  | 'm5-tablet-entry'
  | 'm5-phone-challenge'
  | 'm5-fallback-webgl2'
  | 'm5-fallback-init'
  | 'm5-onboarding-help'
  | 'm5-run-touch-help'
  | 'm5-pwa-mobile'
  | 'menu-desktop'
  | 'menu-mobile'
  | 'menu-storage-fail'
  | 'menu-canhigh-false'
  | 'menu-low-override'
  | 'menu-malformed'
  | 'mn2-solo-storage-fail'
  | 'mn2-pause-viewport'
  | 'mn2-pause-mobile-viewport'
  | 'm6-casual-layout'
  | 'm6-a11y'
  | 'm6-coach-stages'
  | 'm6-fallback-load';

interface LaneSpec {
  name: string;
  kind: LaneKind;
  profile: ProfileName;
  path: string;
  expectPath: string;
  screenshot: string;
  desktopOverride?: boolean;
  scenario?: M1Scenario;
  preScript?: string;
  expectedQuery?: string[];
  fallbackReason?: 'webgl2' | 'load' | 'init';
  expectGameChunk?: boolean;
  blockedUrls?: string[];
  expectedNetworkErrors?: string[];
  expectedConsoleErrors?: string[];
}

const AUDIO_STUB_SCRIPT = `(() => {
  const stub = window.__audioStub = {
    created: 0,
    resumeCalls: 0,
    suspendCalls: 0,
    closeCalls: 0,
    autoResume: true,
    autoSuspend: true,
    resumeMode: 'resolve',
    contexts: [],
    setState(state) {
      for (const c of stub.contexts) {
        c.state = state;
        if (typeof c.onstatechange === 'function') c.onstatechange();
      }
    },
    resolvePending() {
      for (const c of stub.contexts) {
        if (c.__pendingResolve) {
          c.state = 'running';
          const resolve = c.__pendingResolve;
          c.__pendingResolve = null;
          if (typeof c.onstatechange === 'function') c.onstatechange();
          resolve();
        }
      }
    },
  };
  class Param {
    constructor(v) { this.value = v === undefined ? 0 : v; }
    setValueAtTime(v) { this.value = v; }
    setTargetAtTime(v) { this.value = v; }
    linearRampToValueAtTime(v) { this.value = v; }
    exponentialRampToValueAtTime(v) { this.value = v; }
    cancelScheduledValues() {}
  }
  class FakeNode {
    connect() { return this; }
    disconnect() {}
  }
  class FakeCtx {
    constructor() {
      this.state = 'suspended';
      this.sampleRate = 48000;
      this.currentTime = 0;
      this.destination = new FakeNode();
      this.onstatechange = null;
      this.__pendingResolve = null;
      stub.created++;
      stub.contexts.push(this);
    }
    createGain() { const n = new FakeNode(); n.gain = new Param(1); return n; }
    createDynamicsCompressor() {
      const n = new FakeNode();
      n.threshold = new Param(-24);
      n.knee = new Param(30);
      n.ratio = new Param(12);
      n.attack = new Param(0.003);
      n.release = new Param(0.25);
      return n;
    }
    createBuffer(channels, length) {
      const data = new Float32Array(length);
      return { length, numberOfChannels: channels, sampleRate: 48000, getChannelData: () => data };
    }
    createBufferSource() {
      const n = new FakeNode();
      n.buffer = null;
      n.loop = false;
      n.start = () => {};
      n.stop = () => {};
      return n;
    }
    createBiquadFilter() {
      const n = new FakeNode();
      n.type = 'lowpass';
      n.frequency = new Param(350);
      n.Q = new Param(1);
      n.gain = new Param(0);
      return n;
    }
    createOscillator() {
      const n = new FakeNode();
      n.type = 'sine';
      n.frequency = new Param(440);
      n.detune = new Param(0);
      n.start = () => {};
      n.stop = () => {};
      return n;
    }
    resume() {
      stub.resumeCalls++;
      if (stub.resumeMode === 'reject') return Promise.reject(new Error('blocked'));
      if (stub.resumeMode === 'pending') {
        return new Promise((resolve) => {
          this.__pendingResolve = resolve;
        });
      }
      if (stub.autoResume) {
        this.state = 'running';
        if (typeof this.onstatechange === 'function') this.onstatechange();
      }
      return Promise.resolve();
    }
    suspend() {
      stub.suspendCalls++;
      if (stub.autoSuspend) {
        this.state = 'suspended';
        if (typeof this.onstatechange === 'function') this.onstatechange();
      }
      return Promise.resolve();
    }
    close() {
      stub.closeCalls++;
      this.state = 'closed';
      if (typeof this.onstatechange === 'function') this.onstatechange();
      return Promise.resolve();
    }
  }
  window.AudioContext = FakeCtx;
  window.webkitAudioContext = FakeCtx;
})()`;

const SHARE_STUB_SCRIPT = `(() => {
  const stub = window.__shareStub = {
    shareCalls: [],
    canShareCalls: [],
    clipboardCalls: [],
    clipboardActive: [],
    pendingResolvers: [],
    shareMode: 'resolve',
    canShareFiles: false,
    clipboardMode: 'resolve',
  };
  const isActive = () => (navigator.userActivation ? navigator.userActivation.isActive : null);
  const eventTrusted = () => (typeof window.event !== 'undefined' && window.event ? window.event.isTrusted : null);
  const share = (data) => {
    stub.shareCalls.push({
      title: data && data.title,
      text: data && data.text,
      url: data && data.url,
      files: data && data.files ? data.files.length : 0,
      fileInfo: data && data.files
        ? Array.from(data.files).map((f) => ({ name: f.name, size: f.size, type: f.type }))
        : [],
      active: isActive(),
      trustedEvent: eventTrusted(),
    });
    if (stub.shareMode === 'abort') {
      const err = new Error('aborted');
      err.name = 'AbortError';
      return Promise.reject(err);
    }
    if (stub.shareMode === 'reject') return Promise.reject(new Error('share failed'));
    if (stub.shareMode === 'pending') {
      return new Promise((resolve, reject) => {
        stub.pendingResolvers.push({ resolve, reject });
      });
    }
    return Promise.resolve();
  };
  const canShare = (data) => {
    stub.canShareCalls.push({ files: data && data.files ? data.files.length : 0, active: isActive() });
    return stub.canShareFiles === true;
  };
  const clipboard = {
    writeText(text) {
      stub.clipboardCalls.push(text);
      stub.clipboardActive.push(isActive());
      if (stub.clipboardMode === 'reject') return Promise.reject(new Error('clipboard denied'));
      return Promise.resolve();
    },
  };
  try { Object.defineProperty(navigator, 'share', { configurable: true, writable: true, value: share }); } catch {}
  try { Object.defineProperty(navigator, 'canShare', { configurable: true, writable: true, value: canShare }); } catch {}
  try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard }); } catch {}
  const urlStub = window.__urlStub = { created: [], revoked: [], blobs: [] };
  const origCreate = URL.createObjectURL.bind(URL);
  const origRevoke = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (blob) => {
    const url = origCreate(blob);
    urlStub.created.push(url);
    urlStub.blobs.push({
      url,
      size: blob && blob.size ? blob.size : 0,
      type: blob && blob.type ? blob.type : '',
    });
    return url;
  };
  URL.revokeObjectURL = (url) => {
    urlStub.revoked.push(url);
    return origRevoke(url);
  };
})()`;

const POSTER_FAIL_SCRIPT = `(() => {
  const stub = window.__posterStub = { mode: 'throw' };
  HTMLCanvasElement.prototype.toBlob = function (cb) {
    if (stub.mode === 'throw') throw new Error('toBlob exploded');
    if (stub.mode === 'null') {
      cb(null);
      return;
    }
  };
})()`;

const LOW_CORES_SCRIPT = `(() => {
  try { Object.defineProperty(Navigator.prototype, 'hardwareConcurrency', { configurable: true, get: () => 4 }); } catch {}
})()`;
const HIGH_CORES_SCRIPT = `(() => {
  try { Object.defineProperty(Navigator.prototype, 'hardwareConcurrency', { configurable: true, get: () => 8 }); } catch {}
})()`;
const NO_HDR_SCRIPT = `(() => {
  try {
    const proto = window.WebGL2RenderingContext && WebGL2RenderingContext.prototype;
    if (!proto || typeof proto.getExtension !== 'function') return;
    const orig = proto.getExtension;
    proto.getExtension = function (name) {
      if (name === 'EXT_color_buffer_float' || name === 'EXT_color_buffer_half_float') return null;
      return orig.call(this, name);
    };
  } catch {}
})()`;
const NO_WEBGL2_SCRIPT = `(() => {
  try {
    const orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
      if (type === 'webgl2' || (typeof type === 'string' && type.startsWith('webgl2'))) return null;
      return orig.call(this, type, ...rest);
    };
  } catch {}
})()`;
const MENU_WRITE_SPY_SCRIPT = `(() => {
  try {
    const orig = Storage.prototype.setItem;
    window.__menuBootWrites = [];
    Storage.prototype.setItem = function (k, v) {
      window.__menuBootWrites.push([String(k), String(v)]);
      return orig.call(this, k, v);
    };
  } catch {}
})();`;
const MUTATION_OBSERVER_FAIL_SCRIPT = `(() => {
  try {
    window.MutationObserver = function () {
      throw new Error('m5 injected init failure');
    };
  } catch {}
})()`;

const LANES: LaneSpec[] = [
  {
    name: 'phone-duel-entry',
    kind: 'game',
    profile: 'phone',
    path: `/duel?debug=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm0-phone-duel-entry.png',
  },
  {
    name: 'phone-run-entry',
    kind: 'game',
    profile: 'phone',
    path: `/run?debug=1&seed=${SEED}`,
    expectPath: '/run',
    screenshot: 'm0-phone-run-entry.png',
  },
  {
    name: 'phone-desktop-override',
    kind: 'game',
    profile: 'phone',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm0-phone-desktop1-duel.png',
    desktopOverride: true,
  },
  {
    name: 'mobile-fallback',
    kind: 'notice',
    profile: 'phone',
    path: '/mobile',
    expectPath: '/mobile',
    screenshot: 'm0-mobile-notice.png',
  },
  {
    name: 'desktop-baseline',
    kind: 'game',
    profile: 'desktop',
    path: `/duel?debug=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm0-desktop-duel-1280x720.png',
  },
  {
    name: 'm1-duel-touch',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm1-duel-touch-844x390.png',
    desktopOverride: true,
    scenario: 'duel-touch',
  },
  {
    name: 'm1-duel-standard-reset',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm1-duel-standard-844x390.png',
    desktopOverride: true,
    scenario: 'standard-reset',
    preScript: "try { localStorage.setItem('galetide.duel.casual.v1', '0'); } catch {}",
  },
  {
    name: 'm1-run-touch',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/run?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/run',
    screenshot: 'm1-run-touch-844x390.png',
    desktopOverride: true,
    scenario: 'run-touch',
  },
  {
    name: 'm1-small-portrait',
    kind: 'game',
    profile: 'phone-small',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm1-duel-rotate-320x568.png',
    desktopOverride: true,
    scenario: 'rotate-portrait',
    preScript: "try { localStorage.setItem('galetide.duel.casual.v1', '0'); } catch {}",
  },
  {
    name: 'm1-tablet-touch',
    kind: 'game',
    profile: 'tablet',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm1-duel-rotate-768x1024.png',
    desktopOverride: true,
    scenario: 'rotate-portrait',
    preScript: "try { localStorage.setItem('galetide.duel.casual.v1', '0'); } catch {}",
  },
  {
    name: 'm1-rotation',
    kind: 'game',
    profile: 'phone',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm1-duel-rotation-844x390.png',
    desktopOverride: true,
    scenario: 'rotation',
    preScript: "try { localStorage.setItem('galetide.duel.casual.v1', '0'); } catch {}",
  },
  {
    name: 'm1-desktop-duel',
    kind: 'game',
    profile: 'desktop',
    path: `/duel?debug=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm1-desktop-duel.png',
    scenario: 'desktop-input',
  },
  {
    name: 'm1-desktop-run',
    kind: 'game',
    profile: 'desktop',
    path: `/run?debug=1&seed=${SEED}`,
    expectPath: '/run',
    screenshot: 'm1-desktop-run.png',
    scenario: 'desktop-input',
  },
  {
    name: 'm2-rotate-duel',
    kind: 'game',
    profile: 'phone',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm2-duel-rotate-390x844.png',
    desktopOverride: true,
    scenario: 'rotate-duel',
  },
  {
    name: 'm2-rotate-run',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/run?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/run',
    screenshot: 'm2-run-resume-844x390.png',
    desktopOverride: true,
    scenario: 'rotate-run',
  },
  {
    name: 'm2-lifecycle',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm2-lifecycle-844x390.png',
    desktopOverride: true,
    scenario: 'lifecycle',
  },
  {
    name: 'm2-resize',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm2-resize-1024x768.png',
    desktopOverride: true,
    scenario: 'resize',
    preScript: "try { localStorage.setItem('galetide.duel.casual.v1', '0'); } catch {}",
  },
  {
    name: 'm2-matrix-568',
    kind: 'game',
    profile: 'phone-568',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm2-matrix-568x320.png',
    desktopOverride: true,
    scenario: 'matrix-small',
    preScript: "try { localStorage.setItem('galetide.duel.casual.v1', '0'); } catch {}",
  },
  {
    name: 'm2-matrix-430',
    kind: 'game',
    profile: 'phone-430',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm2-matrix-430x932.png',
    desktopOverride: true,
    scenario: 'matrix-portrait',
    preScript: "try { localStorage.setItem('galetide.duel.casual.v1', '0'); } catch {}",
  },
  {
    name: 'm2-matrix-932',
    kind: 'game',
    profile: 'phone-932',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm2-matrix-932x430.png',
    desktopOverride: true,
    scenario: 'matrix-large',
    preScript: "try { localStorage.setItem('galetide.duel.casual.v1', '0'); } catch {}",
  },
  {
    name: 'm2-a11y',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm2-a11y-844x390.png',
    desktopOverride: true,
    scenario: 'a11y',
    preScript: "try { localStorage.setItem('galetide.duel.casual.v1', '0'); } catch {}",
  },
  {
    name: 'm2-desktop-a11y',
    kind: 'game',
    profile: 'desktop',
    path: `/duel?debug=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm2-desktop-a11y-1280x720.png',
    scenario: 'desktop-a11y',
  },
  {
    name: 'm2-result-a11y',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm2-result-a11y-844x390.png',
    desktopOverride: true,
    scenario: 'result-a11y',
    preScript: "try { localStorage.setItem('galetide.duel.casual.v1', '0'); } catch {}",
  },
  {
    name: 'm2-refit-a11y',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/run?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/run',
    screenshot: 'm2-refit-a11y-844x390.png',
    desktopOverride: true,
    scenario: 'refit-a11y',
  },
  {
    name: 'm3-audio',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm3-audio-844x390.png',
    desktopOverride: true,
    scenario: 'm3-audio',
    preScript: AUDIO_STUB_SCRIPT,
  },
  {
    name: 'm3-share',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm3-share-844x390.png',
    desktopOverride: true,
    scenario: 'm3-share',
    preScript: SHARE_STUB_SCRIPT,
  },
  {
    name: 'm3-poster',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm3-poster-844x390.png',
    desktopOverride: true,
    scenario: 'm3-poster',
    preScript: SHARE_STUB_SCRIPT,
  },
  {
    name: 'm3-poster-fail',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm3-poster-fail-844x390.png',
    desktopOverride: true,
    scenario: 'm3-poster-fail',
    preScript: SHARE_STUB_SCRIPT + ';\n' + POSTER_FAIL_SCRIPT,
  },
  {
    name: 'm3-challenge',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/duel?debug=1&desktop=1&seed=${SEED}#v=2&r=w72.3-100-5-3&g=v2z.g4.NcZZCkBQAIbRP7sgQ4ZwM2TIlGtDVmpRipTvPB1JciXnvnQ-nv3jk4CEJCIxSUhKMpKTgpTEkIrUpCEt6UhPBjKSicxkISvZyE4sOb68`,
    expectPath: '/duel',
    screenshot: 'm3-challenge-844x390.png',
    desktopOverride: true,
    scenario: 'm3-challenge',
  },
  {
    name: 'm3-desktop',
    kind: 'game',
    profile: 'desktop',
    path: `/duel?debug=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm3-desktop-1280x720.png',
    scenario: 'm3-desktop',
    preScript: AUDIO_STUB_SCRIPT + ';\n' + SHARE_STUB_SCRIPT,
  },
  {
    name: 'm4-mobile-low',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm4-mobile-low-844x390.png',
    desktopOverride: true,
    scenario: 'm4-mobile-low',
    preScript: LOW_CORES_SCRIPT + ';\n' + NO_HDR_SCRIPT,
  },
  {
    name: 'm4-mobile-medium',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm4-mobile-medium-844x390.png',
    desktopOverride: true,
    scenario: 'm4-mobile-medium',
    preScript: HIGH_CORES_SCRIPT + ';\n' + NO_HDR_SCRIPT,
  },
  {
    name: 'm4-loop',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm4-loop-844x390.png',
    desktopOverride: true,
    scenario: 'm4-loop',
    preScript: HIGH_CORES_SCRIPT,
  },
  {
    name: 'm4-context',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm4-context-844x390.png',
    desktopOverride: true,
    scenario: 'm4-context',
    preScript: HIGH_CORES_SCRIPT + ';\n' + AUDIO_STUB_SCRIPT,
  },
  {
    name: 'm4-memory',
    kind: 'game',
    profile: 'desktop',
    path: `/duel?debug=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm4-memory-1280x720.png',
    scenario: 'm4-memory',
  },
  {
    name: 'm4-desktop',
    kind: 'game',
    profile: 'desktop',
    path: `/duel?debug=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm4-desktop-1280x720.png',
    scenario: 'm4-desktop',
  },
  {
    name: 'm5-mobile-entry',
    kind: 'game',
    profile: 'phone-ios',
    path: `/duel?debug=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm5-mobile-entry-844x390.png',
    scenario: 'm5-mobile-entry',
  },
  {
    name: 'm5-menu-desktop',
    kind: 'menu',
    profile: 'desktop',
    path: '/',
    expectPath: '/',
    screenshot: 'm5-menu-desktop-1280x720.png',
    preScript: MENU_WRITE_SPY_SCRIPT,
    scenario: 'menu-desktop',
  },
  {
    name: 'm5-menu-mobile',
    kind: 'menu',
    profile: 'phone',
    path: '/',
    expectPath: '/',
    screenshot: 'm5-menu-mobile-390x844.png',
    preScript: MENU_WRITE_SPY_SCRIPT,
    scenario: 'menu-mobile',
  },
  {
    name: 'm5-menu-storage-fail',
    kind: 'menu',
    profile: 'desktop',
    path: '/',
    expectPath: '/',
    screenshot: 'm5-menu-storage-fail-1280x720.png',
    preScript: `(() => {
      const fail = () => { throw new Error('storage blocked'); };
      try { Storage.prototype.getItem = fail; Storage.prototype.setItem = fail; Storage.prototype.removeItem = fail; } catch {}
    })()`,
    scenario: 'menu-storage-fail',
  },
  {
    name: 'm5-menu-canhigh-false',
    kind: 'menu',
    profile: 'desktop',
    path: '/',
    expectPath: '/',
    screenshot: 'm5-menu-canhigh-false-1280x720.png',
    preScript: `try { localStorage.setItem('galetide.duel.quality.v1', 'high'); } catch {}\n${MENU_WRITE_SPY_SCRIPT}\n${NO_HDR_SCRIPT}`,
    scenario: 'menu-canhigh-false',
  },
  {
    name: 'm5-menu-low-override',
    kind: 'menu',
    profile: 'desktop',
    path: '/?low=1',
    expectPath: '/',
    screenshot: 'm5-menu-low-override-1280x720.png',
    preScript: `try { localStorage.setItem('galetide.duel.quality.v1', 'medium'); } catch {}\n${MENU_WRITE_SPY_SCRIPT}`,
    scenario: 'menu-low-override',
  },
  {
    name: 'm5-menu-malformed',
    kind: 'menu',
    profile: 'desktop',
    path: '/',
    expectPath: '/',
    screenshot: 'm5-menu-malformed-1280x720.png',
    preScript: `try {
      localStorage.setItem('galetide.duel.quality.v1', 'bogus');
      localStorage.setItem('galetide.duel.motion.v1', 'reduce');
      localStorage.setItem('galetide.duel.shake.v1', '50');
      localStorage.setItem('galetide.duel.sound.v1', '999');
      localStorage.setItem('galetide.duel.mute.v1', '1');
    } catch {}
${MENU_WRITE_SPY_SCRIPT}`,
    scenario: 'menu-malformed',
  },
  {
    name: 'm5-tablet-entry',
    kind: 'game',
    profile: 'tablet-landscape',
    path: `/run?debug=1&seed=${SEED}`,
    expectPath: '/run',
    screenshot: 'm5-tablet-entry-1024x768.png',
    scenario: 'm5-tablet-entry',
  },
  {
    name: 'm5-phone-challenge',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/duel?debug=1&seed=${SEED}#v=2&r=w72.3-100-5-3&g=v2z.g4.NcZZCkBQAIbRP7sgQ4ZwM2TIlGtDVmpRipTvPB1JciXnvnQ-nv3jk4CEJCIxSUhKMpKTgpTEkIrUpCEt6UhPBjKSicxkISvZyE4sOb68`,
    expectPath: '/duel',
    screenshot: 'm5-phone-challenge-844x390.png',
    scenario: 'm5-phone-challenge',
  },
  {
    name: 'm5-fallback-webgl2',
    kind: 'fallback',
    profile: 'phone-landscape',
    path: `/duel?debug=1&desktop=1&seed=${SEED}&low=1#v=2&r=w72.3-100-5-3`,
    expectPath: '/mobile',
    screenshot: 'm5-fallback-webgl2-844x390.png',
    fallbackReason: 'webgl2',
    preScript: NO_WEBGL2_SCRIPT,
    scenario: 'm5-fallback-webgl2',
  },
  {
    name: 'm5-fallback-init',
    kind: 'fallback',
    profile: 'phone-landscape',
    path: '/run?debug=1&low=1',
    expectPath: '/mobile',
    screenshot: 'm5-fallback-init-844x390.png',
    fallbackReason: 'init',
    expectGameChunk: true,
    preScript: MUTATION_OBSERVER_FAIL_SCRIPT,
    scenario: 'm5-fallback-init',
  },
  {
    name: 'm5-onboarding-help',
    kind: 'game',
    profile: 'phone-landscape',
    path: '/duel?debug=1',
    expectPath: '/duel',
    screenshot: 'm5-onboarding-help-844x390.png',
    expectedQuery: ['debug=1'],
    scenario: 'm5-onboarding-help',
  },
  {
    name: 'm5-run-touch-help',
    kind: 'game',
    profile: 'phone-landscape',
    path: '/run?debug=1',
    expectPath: '/run',
    screenshot: 'm5-run-touch-help-844x390.png',
    expectedQuery: ['debug=1'],
    scenario: 'm5-run-touch-help',
  },
  {
    name: 'm5-pwa-mobile',
    kind: 'notice',
    profile: 'phone',
    path: '/mobile',
    expectPath: '/mobile',
    screenshot: 'm5-pwa-mobile-390x844.png',
    scenario: 'm5-pwa-mobile',
  },
  {
    name: 'm6-casual-568',
    kind: 'game',
    profile: 'phone-568',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm6-casual-568x320.png',
    desktopOverride: true,
    scenario: 'm6-casual-layout',
  },
  {
    name: 'm6-casual-844',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm6-casual-844x390.png',
    desktopOverride: true,
    scenario: 'm6-casual-layout',
  },
  {
    name: 'm6-casual-932',
    kind: 'game',
    profile: 'phone-932',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm6-casual-932x430.png',
    desktopOverride: true,
    scenario: 'm6-casual-layout',
  },
  {
    name: 'm6-casual-1024',
    kind: 'game',
    profile: 'tablet-landscape',
    path: `/duel?debug=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm6-casual-1024x768.png',
    scenario: 'm6-casual-layout',
  },
  {
    name: 'm6-a11y',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm6-a11y-844x390.png',
    desktopOverride: true,
    scenario: 'm6-a11y',
  },
  {
    name: 'm6-coach-stages',
    kind: 'game',
    profile: 'phone-landscape',
    path: '/duel?debug=1',
    expectPath: '/duel',
    screenshot: 'm6-coach-stages-844x390.png',
    expectedQuery: ['debug=1'],
    scenario: 'm6-coach-stages',
  },
  {
    name: 'm6-fallback-load',
    kind: 'fallback',
    profile: 'phone-landscape',
    path: `/duel?debug=1&desktop=1&seed=${SEED}&low=1#v=2&r=w72.3-100-5-3`,
    expectPath: '/mobile',
    screenshot: 'm6-fallback-load-844x390.png',
    fallbackReason: 'load',
    blockedUrls: ['*/assets/duelMain-*.js'],
    expectedNetworkErrors: ['/assets/duelMain-'],
    expectedConsoleErrors: ['Failed to load resource: net::ERR_BLOCKED_BY_CLIENT'],
    scenario: 'm6-fallback-load',
  },
  {
    name: 'm6-mobile-bad-retry',
    kind: 'notice',
    profile: 'phone',
    path: '/mobile?reason=webgl2&retry=%2F%2Fevil.example%2Fduel',
    expectPath: '/mobile',
    screenshot: 'm6-mobile-bad-retry-390x844.png',
  },
  {
    name: 'mn2-solo-storage-fail',
    kind: 'game',
    profile: 'desktop',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'mn2-solo-storage-fail-1280x720.png',
    desktopOverride: true,
    preScript: `(() => {
      const fail = () => { throw new Error('storage blocked'); };
      try { Storage.prototype.getItem = fail; Storage.prototype.setItem = fail; Storage.prototype.removeItem = fail; } catch {}
    })()`,
    scenario: 'mn2-solo-storage-fail',
  },
  {
    name: 'mn2-pause-viewport',
    kind: 'game',
    profile: 'desktop',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'mn2-pause-viewport-1280x720.png',
    desktopOverride: true,
    scenario: 'mn2-pause-viewport',
  },
  {
    name: 'mn2-pause-mobile-viewport',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/duel?debug=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'mn2-pause-mobile-viewport-844x390.png',
    preScript: "try { localStorage.setItem('galetide.duel.casual.v1', '0'); localStorage.setItem('galetide.duel.onboarded.v1', '1'); } catch {}",
    scenario: 'mn2-pause-mobile-viewport',
  },
];

interface ProfileConfig {
  ua: string;
  width: number;
  height: number;
  dpr: number;
  mobile: boolean;
  touch: number;
  platform: string;
  orientation: { type: 'portraitPrimary' | 'landscapePrimary'; angle: number };
  media: { name: string; value: string }[];
}

function profileConfig(profile: ProfileName): ProfileConfig {
  if (profile !== 'desktop') {
    const configs: Record<Exclude<ProfileName, 'desktop'>, { width: number; height: number; dpr: number; landscape: boolean }> = {
      phone: { width: 390, height: 844, dpr: 3, landscape: false },
      'phone-landscape': { width: 844, height: 390, dpr: 3, landscape: true },
      'phone-ios': { width: 844, height: 390, dpr: 3, landscape: true },
      'phone-small': { width: 320, height: 568, dpr: 2, landscape: false },
      'phone-430': { width: 430, height: 932, dpr: 3, landscape: false },
      'phone-568': { width: 568, height: 320, dpr: 2, landscape: true },
      'phone-932': { width: 932, height: 430, dpr: 3, landscape: true },
      tablet: { width: 768, height: 1024, dpr: 2, landscape: false },
      'tablet-landscape': { width: 1024, height: 768, dpr: 2, landscape: true },
    };
    const phone = configs[profile];
    return {
      ua: profile === 'phone-ios' ? IPHONE_UA : PHONE_UA,
      width: phone.width,
      height: phone.height,
      dpr: phone.dpr,
      mobile: true,
      touch: 5,
      platform: profile === 'phone-ios' ? 'iPhone' : 'Linux armv8l',
      orientation: phone.landscape
        ? { type: 'landscapePrimary', angle: 90 }
        : { type: 'portraitPrimary', angle: 0 },
      media: [
        { name: 'pointer', value: 'coarse' },
        { name: 'hover', value: 'none' },
        { name: 'any-pointer', value: 'coarse' },
        { name: 'any-hover', value: 'none' },
      ],
    };
  }
  return {
    ua: DESKTOP_UA,
    width: 1280,
    height: 720,
    dpr: 1,
    mobile: false,
    touch: 0,
    platform: 'Linux x86_64',
    orientation: { type: 'landscapePrimary', angle: 90 },
    media: [
      { name: 'pointer', value: 'fine' },
      { name: 'hover', value: 'hover' },
      { name: 'any-pointer', value: 'fine' },
      { name: 'any-hover', value: 'hover' },
    ],
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// --- types -----------------------------------------------------------------

interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
  sessionId?: string;
}

type CdpHandler = (params: Record<string, unknown>, sessionId: string | undefined) => void;

interface CdpPending {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface ChromeVersion {
  product: string;
  userAgent: string;
  jsVersion: string;
}

interface ChromeHandle {
  cdp: CdpClient;
  version: ChromeVersion;
  close: () => Promise<void>;
}

interface ServerRequest {
  path: string;
  status: number;
}

interface StaticServer {
  origin: string;
  distDir: string;
  beginLane: () => ServerRequest[];
  close: () => Promise<void>;
}

interface CheckResult {
  name: string;
  ok: boolean;
  detail?: string;
}

interface RequestEntry {
  path: string;
  status: number;
  type: string;
  failed?: string;
}

interface EmulationNote {
  metrics: string;
  touch: boolean;
  media: boolean;
  mediaError?: string;
}

interface PageState {
  path: string;
  search: string;
  ready: string;
  title: string;
  hasScene: boolean;
  scriptCount: number;
  externalScripts: number;
  inlineScripts: number;
  hasDebug: boolean;
  h1: string | null;
  fallbackReason: string | null;
  retryHref: string | null;
  fallbackLinks: string[];
}

interface DebugQuality {
  tier?: string;
  pref?: string;
  pending?: boolean | null;
  changes?: number;
  pixelRatio?: number;
  postfx?: boolean;
}

interface DebugDevice {
  viewport: { width: number; height: number; dpr: number };
  screen: { width: number; height: number };
  maxTouchPoints: number;
  coarsePointer: boolean;
  lowCores: boolean;
  gate: { desktopOverride: boolean };
  bundle: { src: string | null };
}

interface DebugTouch {
  overlay: boolean;
  scheme: string;
  steer: number;
  throttle: number | null;
  fireHeld: boolean;
  holdStartedAt: number | null;
  fireOwner: string | null;
  controls: string[];
  pointers: number;
  restartArmed: boolean;
  cameraCycle: number;
}

interface DebugSnapshotLite {
  mode: string;
  seed: number;
  t: number;
  phase: string;
  paused: boolean;
  countdown: number;
  quality?: DebugQuality;
  device?: DebugDevice;
  camera?: { mode: string; lookYaw: number; zoom: number };
  touch?: DebugTouch;
  layout?: LayoutState;
  lifecycle?: LifecycleState;
}

interface GameState {
  path: string;
  search: string;
  ready: string;
  hooks: Record<string, string> | null;
  snapshotKeys: string[];
  snapshot: DebugSnapshotLite | null;
}

interface LaneRecord {
  profile: ProfileName;
  url: string;
  expectPath: string;
  final: { path: string; search: string; ready: string };
  emulation: EmulationNote;
  checks: CheckResult[];
  requests: RequestEntry[];
  serverRequests: ServerRequest[];
  consoleErrors: string[];
  exceptions: string[];
  networkErrors: string[];
  crossOrigin: string[];
  dialogs: string[];
  crashes: string[];
  snapshot: DebugSnapshotLite | null;
  screenshot: string | null;
}

// --- CDP client ------------------------------------------------------------

class CdpClient {
  private readonly ws: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<number, CdpPending>();
  private readonly handlers = new Map<string, Set<CdpHandler>>();
  private closed = false;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener('message', (event) => this.onMessage(event));
    ws.addEventListener('close', () => this.onClose());
    ws.addEventListener('error', () => {
      // A close event follows; pending commands are rejected there.
    });
  }

  static async connect(url: string, timeoutMs = 10000): Promise<CdpClient> {
    const ws = new WebSocket(url);
    await new Promise<void>((done, fail) => {
      let settled = false;
      const finish = (err?: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        ws.removeEventListener('open', onOpen);
        ws.removeEventListener('error', onError);
        ws.removeEventListener('close', onClose);
        if (err) fail(err);
        else done();
      };
      const onOpen = (): void => finish();
      const onError = (): void => finish(new Error(`CDP websocket error: ${url}`));
      const onClose = (): void => finish(new Error(`CDP websocket closed while connecting: ${url}`));
      const timer = setTimeout(() => finish(new Error(`CDP websocket open timeout: ${url}`)), timeoutMs);
      ws.addEventListener('open', onOpen);
      ws.addEventListener('error', onError);
      ws.addEventListener('close', onClose);
    });
    return new CdpClient(ws);
  }

  private onMessage(event: MessageEvent): void {
    const raw = typeof event.data === 'string' ? event.data : String(event.data);
    let msg: CdpMessage;
    try {
      msg = JSON.parse(raw) as CdpMessage;
    } catch {
      return;
    }
    if (typeof msg.id === 'number') {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error) pending.reject(new Error(`CDP error ${msg.error.code}: ${msg.error.message}`));
      else pending.resolve(msg.result ?? {});
      return;
    }
    if (typeof msg.method === 'string') {
      const set = this.handlers.get(msg.method);
      if (!set) return;
      for (const handler of set) handler(msg.params ?? {}, msg.sessionId);
    }
  }

  private onClose(): void {
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('CDP connection closed'));
    }
    this.pending.clear();
  }

  send<T extends Record<string, unknown> = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
    timeoutMs = 10000,
  ): Promise<T> {
    if (this.closed) return Promise.reject(new Error('CDP connection is closed'));
    const id = this.nextId++;
    const payload: Record<string, unknown> = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise<T>((done, fail) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        fail(new Error(`CDP timeout after ${timeoutMs}ms: ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => done(value as T),
        reject: fail,
        timer,
      });
      try {
        this.ws.send(JSON.stringify(payload));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        fail(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  on(method: string, handler: CdpHandler): () => void {
    let set = this.handlers.get(method);
    if (!set) {
      set = new Set();
      this.handlers.set(method, set);
    }
    set.add(handler);
    return () => {
      set.delete(handler);
      if (set.size === 0) this.handlers.delete(method);
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('CDP connection closed'));
    }
    this.pending.clear();
    try {
      this.ws.close();
    } catch {
      // already closed
    }
  }
}

// --- static server ---------------------------------------------------------

function mimeFor(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  if (ext === '.js') return 'text/javascript; charset=utf-8';
  if (ext === '.css') return 'text/css; charset=utf-8';
  if (ext === '.html') return 'text/html; charset=utf-8';
  if (ext === '.json') return 'application/json; charset=utf-8';
  if (ext === '.webmanifest') return 'application/manifest+json; charset=utf-8';
  if (ext === '.png') return 'image/png';
  if (ext === '.svg') return 'image/svg+xml';
  return 'application/octet-stream';
}

const ROUTES: Record<string, string> = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/duel': 'duel.html',
  '/duel/': 'duel.html',
  '/duel.html': 'duel.html',
  '/run': 'run.html',
  '/run/': 'run.html',
  '/run.html': 'run.html',
  '/mobile': 'mobile.html',
  '/mobile/': 'mobile.html',
  '/mobile.html': 'mobile.html',
};

async function startStaticServer(distDir: string): Promise<StaticServer> {
  let current: ServerRequest[] = [];
  const assetsRoot = resolve(distDir, 'assets');

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const method = req.method ?? 'GET';
    let pathname = '/';
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      pathname = decodeURIComponent(url.pathname);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }

    const record = (status: number): void => {
      current.push({ path: pathname, status });
    };
    const send = (status: number, body: Buffer | string, type?: string): void => {
      const buf = typeof body === 'string' ? Buffer.from(body) : body;
      const headers: Record<string, string | number> = {
        'Content-Length': buf.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      };
      if (type) headers['Content-Type'] = type;
      res.writeHead(status, headers);
      if (method === 'HEAD') res.end();
      else res.end(buf);
      record(status);
    };
    const send404 = async (): Promise<void> => {
      try {
        const body = await readFile(join(distDir, '404.html'));
        send(404, body, 'text/html; charset=utf-8');
      } catch {
        send(404, 'Not Found', 'text/plain; charset=utf-8');
      }
    };

    void (async (): Promise<void> => {
      if (method !== 'GET' && method !== 'HEAD') {
        send(405, 'Method Not Allowed', 'text/plain; charset=utf-8');
        return;
      }
      if (pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        record(204);
        return;
      }
      const mapped = ROUTES[pathname];
      if (mapped) {
        try {
          const body = await readFile(join(distDir, mapped));
          send(200, body, 'text/html; charset=utf-8');
        } catch {
          await send404();
        }
        return;
      }
      if (pathname.startsWith('/assets/')) {
        const rel = pathname.slice('/assets/'.length);
        const filePath = resolve(assetsRoot, rel);
        if (!filePath.startsWith(assetsRoot + sep)) {
          await send404();
          return;
        }
        try {
          const body = await readFile(filePath);
          send(200, body, mimeFor(filePath));
        } catch {
          await send404();
        }
        return;
      }
      if (pathname === '/manifest.webmanifest' || pathname.startsWith('/icons/')) {
        const root = resolve(distDir);
        const filePath = resolve(root, pathname.slice(1));
        if (!filePath.startsWith(root + sep)) {
          await send404();
          return;
        }
        try {
          const body = await readFile(filePath);
          send(200, body, mimeFor(filePath));
        } catch {
          await send404();
        }
        return;
      }
      await send404();
    })().catch(() => {
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Internal error');
      record(500);
    });
  });

  await new Promise<void>((done, fail) => {
    const onError = (err: Error): void => fail(err);
    server.once('error', onError);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', onError);
      done();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('static server did not bind a TCP port');
  }
  return {
    origin: `http://127.0.0.1:${address.port}`,
    distDir,
    beginLane: () => {
      current = [];
      return current;
    },
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}

// --- Chrome lifecycle ------------------------------------------------------

function chromeArgs(profileDir: string): string[] {
  return [
    '--headless=new',
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-component-update',
    '--disable-sync',
    '--disable-background-networking',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--disable-dev-shm-usage',
    '--disable-breakpad',
    '--password-store=basic',
    '--use-mock-keychain',
    '--mute-audio',
    '--hide-scrollbars',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
    '--window-size=1280,720',
    'about:blank',
  ];
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((done) => {
    let settled = false;
    const finish = (exited: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off('exit', onExit);
      done(exited);
    };
    const onExit = (): void => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    child.once('exit', onExit);
  });
}

async function findChrome(explicit: string | null): Promise<string> {
  const candidates: string[] = [];
  const envPath = process.env.CHROME_PATH;
  if (explicit) candidates.push(explicit);
  else if (envPath) candidates.push(envPath);
  else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
    );
  }
  for (const candidate of candidates) {
    try {
      await access(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // try next
    }
  }
  throw new Error(`Chrome/Chromium not found (${candidates.join(', ')}); pass --chrome <path> or CHROME_PATH`);
}

async function launchChrome(
  chromePath: string,
  registerCleanup: (cleanup: () => Promise<void>) => void,
): Promise<ChromeHandle> {
  const profileDir = await mkdtemp(join(tmpdir(), 'galetide-smoke-'));
  let child: ChildProcess | null = null;
  let cdp: CdpClient | null = null;
  let stderr = '';
  let closed = false;

  const killTree = (signal: NodeJS.Signals): void => {
    const pid = child?.pid;
    if (!pid) return;
    try {
      process.kill(-pid, signal);
    } catch {
      // process group already gone
    }
  };

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    if (cdp) {
      try {
        await cdp.send('Browser.close', {}, undefined, 1500);
      } catch {
        // browser may close the socket before replying
      }
      cdp.close();
    }
    if (child) {
      if (!(await waitForExit(child, 2000))) {
        killTree('SIGTERM');
        if (!(await waitForExit(child, 2000))) {
          killTree('SIGKILL');
          await waitForExit(child, 1000);
        }
      }
      child.stderr?.destroy();
    }
    let removed = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await rm(profileDir, { recursive: true, force: true });
        removed = true;
        break;
      } catch {
        await delay(100);
      }
    }
    if (!removed) console.error(`browsersmoke: warning: could not remove temp profile ${profileDir}`);
  };
  registerCleanup(close);

  try {
    child = spawn(chromePath, chromeArgs(profileDir), {
      detached: true,
      shell: false,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let spawnError: Error | null = null;
    child.on('error', (err) => {
      spawnError = err;
    });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderr = (stderr + String(chunk)).slice(-16000);
    });

    const activePortFile = join(profileDir, 'DevToolsActivePort');
    const deadline = Date.now() + 15000;
    let lastError = 'DevToolsActivePort not ready';
    while (Date.now() < deadline) {
      if (spawnError) throw spawnError;
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(
          `Chrome exited before debugging port was ready (code ${String(child.exitCode ?? child.signalCode)}): ${stderr.trim().slice(-600)}`,
        );
      }
      try {
        const content = await readFile(activePortFile, 'utf8');
        const lines = content.trim().split('\n');
        const port = Number(lines[0]);
        const wsPath = (lines[1] ?? '').trim();
        if (Number.isInteger(port) && port > 0 && wsPath.startsWith('/devtools/browser/')) {
          try {
            cdp = await CdpClient.connect(`ws://127.0.0.1:${port}${wsPath}`, 2000);
            break;
          } catch (err) {
            lastError = errorText(err);
            cdp = null;
          }
        }
      } catch {
        // file not written yet
      }
      await delay(100);
    }
    if (!cdp) {
      throw new Error(`timed out connecting to CDP (${lastError}): ${stderr.trim().slice(-600)}`);
    }
    const raw = await cdp.send<Record<string, unknown>>('Browser.getVersion', {}, undefined, 5000);
    const version: ChromeVersion = {
      product: String(raw.product ?? ''),
      userAgent: String(raw.userAgent ?? ''),
      jsVersion: String(raw.jsVersion ?? ''),
    };
    return { cdp, version, close };
  } catch (err) {
    await close();
    throw err;
  }
}

// --- lane event collector --------------------------------------------------

function pathOnly(urlPath: string): string {
  const idx = urlPath.indexOf('?');
  return idx === -1 ? urlPath : urlPath.slice(0, idx);
}

function isGameAsset(urlPath: string): boolean {
  return /^\/assets\/duelMain-[^/]+\.(?:js|css)$/.test(pathOnly(urlPath));
}

function isGameJs(urlPath: string): boolean {
  return /^\/assets\/duelMain-[^/]+\.js$/.test(pathOnly(urlPath));
}

function isGameCss(urlPath: string): boolean {
  return /^\/assets\/duelMain-[^/]+\.css$/.test(pathOnly(urlPath));
}

function isBootAsset(urlPath: string): boolean {
  return /^\/assets\/duelBoot-[^/]+\.js$/.test(pathOnly(urlPath));
}

function displayPath(url: string, origin: string): string {
  if (!url.startsWith(origin)) return url;
  try {
    const parsed = new URL(url);
    return parsed.pathname + parsed.search;
  } catch {
    return url;
  }
}

interface InternalRequest {
  url: string;
  method: string;
  type: string;
  status: number;
  failed: string;
}

class LaneCollector {
  readonly requests = new Map<string, InternalRequest>();
  readonly consoleErrors: string[] = [];
  readonly exceptions: string[] = [];
  readonly networkErrors: string[] = [];
  readonly crossOrigin: string[] = [];
  readonly dialogs: string[] = [];
  readonly crashes: string[] = [];
  private readonly offs: (() => void)[] = [];
  private readonly cdp: CdpClient;
  private readonly sessionId: string;
  private readonly origin: string;

  constructor(cdp: CdpClient, sessionId: string, origin: string) {
    this.cdp = cdp;
    this.sessionId = sessionId;
    this.origin = origin;
    this.attach();
  }

  private attach(): void {
    const own = (handler: CdpHandler): CdpHandler => (params, sid) => {
      if (sid === this.sessionId) handler(params, sid);
    };

    this.offs.push(
      this.cdp.on(
        'Network.requestWillBeSent',
        own((params) => {
          const req = asRecord(params.request);
          const url = typeof req.url === 'string' ? req.url : '';
          if (!url.startsWith('http://') && !url.startsWith('https://')) return;
          if (displayPath(url, this.origin) === '/favicon.ico') return;
          const id = typeof params.requestId === 'string' ? params.requestId : '';
          if (!id) return;
          if (!url.startsWith(this.origin + '/') && url !== this.origin) this.crossOrigin.push(url);
          this.requests.set(id, {
            url,
            method: typeof req.method === 'string' ? req.method : 'GET',
            type: typeof params.type === 'string' ? params.type : '',
            status: 0,
            failed: '',
          });
        }),
      ),
    );

    this.offs.push(
      this.cdp.on(
        'Network.responseReceived',
        own((params) => {
          const id = typeof params.requestId === 'string' ? params.requestId : '';
          const info = this.requests.get(id);
          if (!info) return;
          const res = asRecord(params.response);
          if (typeof res.status === 'number') info.status = res.status;
          if (info.url.startsWith(this.origin + '/') && info.status >= 400) {
            this.networkErrors.push(`HTTP ${info.status} ${displayPath(info.url, this.origin)}`);
          }
        }),
      ),
    );

    this.offs.push(
      this.cdp.on(
        'Network.loadingFailed',
        own((params) => {
          if (params.canceled === true) return;
          const id = typeof params.requestId === 'string' ? params.requestId : '';
          const info = this.requests.get(id);
          const rawText = typeof params.errorText === 'string' ? params.errorText : '';
          const blockedReason = typeof params.blockedReason === 'string' ? params.blockedReason : '';
          const text = rawText || (blockedReason ? `blocked(${blockedReason})` : 'loading failed');
          if (info) {
            info.failed = text;
            this.networkErrors.push(`${text} ${displayPath(info.url, this.origin)}`);
          } else {
            this.networkErrors.push(text);
          }
        }),
      ),
    );

    this.offs.push(
      this.cdp.on(
        'Runtime.consoleAPICalled',
        own((params) => {
          if (params.type !== 'error' && params.type !== 'assert') return;
          const args = Array.isArray(params.args) ? params.args : [];
          const text = args
            .map((arg) => {
              const rec = asRecord(arg);
              if (typeof rec.value === 'string') return rec.value;
              if (typeof rec.value === 'number' || typeof rec.value === 'boolean') return String(rec.value);
              if (typeof rec.description === 'string') return rec.description;
              return typeof rec.type === 'string' ? rec.type : '?';
            })
            .join(' ');
          this.consoleErrors.push(text || `console.${String(params.type)}`);
        }),
      ),
    );

    this.offs.push(
      this.cdp.on(
        'Runtime.exceptionThrown',
        own((params) => {
          const details = asRecord(params.exceptionDetails);
          const exception = asRecord(details.exception);
          const base = typeof details.text === 'string' ? details.text : 'exception';
          const desc = typeof exception.description === 'string' ? exception.description : '';
          this.exceptions.push(desc ? `${base}: ${desc}` : base);
        }),
      ),
    );

    this.offs.push(
      this.cdp.on(
        'Log.entryAdded',
        own((params) => {
          const entry = asRecord(params.entry);
          if (entry.level !== 'error') return;
          const text = typeof entry.text === 'string' ? entry.text : 'log error';
          const url = typeof entry.url === 'string' ? entry.url : '';
          if (url.startsWith(this.origin) && displayPath(url, this.origin) === '/favicon.ico') return;
          this.consoleErrors.push(text);
        }),
      ),
    );

    this.offs.push(
      this.cdp.on(
        'Page.javascriptDialogOpening',
        own((params) => {
          const text = `${String(params.type ?? 'dialog')}: ${String(params.message ?? '')}`;
          this.dialogs.push(text);
          void this.cdp
            .send('Page.handleJavaScriptDialog', { accept: false }, this.sessionId, 3000)
            .catch(() => undefined);
        }),
      ),
    );

    this.offs.push(
      this.cdp.on(
        'Inspector.targetCrashed',
        own(() => {
          this.crashes.push('target crashed');
        }),
      ),
    );
  }

  dispose(): void {
    for (const off of this.offs) off();
    this.offs.length = 0;
  }

  requestList(origin: string): RequestEntry[] {
    return [...this.requests.values()].map((r) => {
      const entry: RequestEntry = {
        path: displayPath(r.url, origin),
        status: r.status,
        type: r.type,
      };
      if (r.failed) entry.failed = r.failed;
      return entry;
    });
  }
}

// --- evaluation & emulation ------------------------------------------------

async function evaluate<T>(
  cdp: CdpClient,
  sessionId: string,
  expression: string,
  awaitPromise = false,
): Promise<T | undefined> {
  const res = await cdp.send<{
    result?: { value?: unknown };
    exceptionDetails?: { text?: string; exception?: { description?: string } };
  }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise }, sessionId, 5000);
  if (res.exceptionDetails) {
    throw new Error(
      `evaluate failed: ${res.exceptionDetails.text ?? ''} ${res.exceptionDetails.exception?.description ?? ''}`.trim(),
    );
  }
  return res.result?.value as T | undefined;
}

async function tryEvaluate<T>(cdp: CdpClient, sessionId: string, expression: string): Promise<T | null> {
  try {
    const value = await evaluate<T>(cdp, sessionId, expression);
    return value === undefined ? null : value;
  } catch {
    return null;
  }
}

async function applyEmulation(cdp: CdpClient, sessionId: string, profile: ProfileName): Promise<EmulationNote> {
  const cfg = profileConfig(profile);
  await cdp.send(
    'Emulation.setDeviceMetricsOverride',
    {
      width: cfg.width,
      height: cfg.height,
      deviceScaleFactor: cfg.dpr,
      mobile: cfg.mobile,
      screenWidth: cfg.width,
      screenHeight: cfg.height,
      screenOrientation: cfg.orientation,
    },
    sessionId,
  );
  await cdp.send(
    'Emulation.setTouchEmulationEnabled',
    cfg.touch > 0 ? { enabled: true, maxTouchPoints: cfg.touch } : { enabled: false },
    sessionId,
  );
  await cdp.send(
    'Emulation.setUserAgentOverride',
    { userAgent: cfg.ua, acceptLanguage: 'en-US,en;q=0.9', platform: cfg.platform },
    sessionId,
  );
  const note: EmulationNote = { metrics: `${cfg.width}x${cfg.height}@${cfg.dpr}`, touch: cfg.touch > 0, media: true };
  try {
    await cdp.send('Emulation.setEmulatedMedia', { media: 'screen', features: cfg.media }, sessionId);
  } catch (err) {
    note.media = false;
    note.mediaError = errorText(err);
  }
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true }, sessionId);
  return note;
}

// --- page state expressions ------------------------------------------------

const PAGE_STATE_EXPR = `(() => {
  const h1 = document.querySelector('h1');
  return {
    path: location.pathname,
    search: location.search,
    ready: document.readyState,
    title: document.title,
    hasScene: document.getElementById('scene') !== null,
    scriptCount: document.scripts.length,
    externalScripts: document.querySelectorAll('script[src]').length,
    inlineScripts: [...document.scripts].filter((s) => !s.getAttribute('src')).length,
    hasDebug: typeof window.__galetideDebug !== 'undefined',
    h1: h1 ? h1.textContent : null,
    fallbackReason: document.getElementById('fallback-reason')?.textContent ?? null,
    retryHref: document.getElementById('retry-link')?.getAttribute('href') ?? null,
    fallbackLinks: [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href') ?? ''),
  };
})()`;

const GAME_STATE_EXPR = `(() => {
  const d = window.__galetideDebug;
  if (!d || typeof d.snapshot !== 'function') {
    return {
      path: location.pathname,
      search: location.search,
      ready: document.readyState,
      hooks: null,
      snapshotKeys: [],
      snapshot: null,
    };
  }
  const s = d.snapshot();
  return {
    path: location.pathname,
    search: location.search,
    ready: document.readyState,
    hooks: {
      snapshot: typeof d.snapshot,
      perf: typeof d.perf,
      fx: typeof d.fx,
      fxEvent: typeof d.fxEvent,
    },
    snapshotKeys: Object.keys(s),
    snapshot: {
      mode: s.mode,
      seed: s.seed,
      t: s.t,
      phase: s.phase,
      paused: s.paused,
      countdown: s.countdown,
      quality: s.quality,
      device: s.device,
      camera: s.camera,
      touch: s.touch,
      layout: s.layout,
      lifecycle: s.lifecycle,
    },
  };
})()`;

// --- M1 touch scenarios -----------------------------------------------------

const TOUCH_RECT_IDS = [
  'touch-steer-left',
  'touch-steer-right',
  'touch-fire',
  'touch-boost',
  'touch-brake',
  'touch-throttle',
  'touch-pause',
  'touch-camera',
  'touch-camera-reset',
  'touch-restart',
];

interface TouchRect {
  x: number;
  y: number;
  w: number;
  h: number;
  visible: boolean;
}

interface LayoutInfo {
  viewport: { w: number; h: number };
  scrollWidth: number;
  root: { hidden: boolean; display: string } | null;
  items: Record<string, TouchRect | null>;
}

interface LayoutState {
  orientation: string;
  portrait: boolean;
  width: number;
  height: number;
  source: string;
  visualViewport: { width: number; height: number; scale: number } | null;
  canvas: { width: number; height: number; clientWidth: number; clientHeight: number };
  renderer: { width: number; height: number; pixelRatio: number };
  cameraAspect: number;
  resizeCount: number;
}

interface LifecycleState {
  autoPaused: boolean;
  pauseReason: string | null;
  lastAutoPauseReason: string | null;
  rotateOverlay: boolean;
  resumePrompt: boolean;
  modal: string | null;
  inertCount: number;
  activeElement: string | null;
}

interface AudioStateInfo {
  state: string;
  running: boolean;
  ready: boolean;
  pendingResume: boolean;
  needsResumePrompt: boolean;
  muted: boolean;
  effectiveVolume: number;
}

interface ShareStateInfo {
  url: string;
  ghostIncluded: boolean;
  ready: boolean;
  fallbackVisible: boolean;
  posterModal: boolean;
  posterReady: boolean;
  posterBusy: boolean;
}

interface ChallengeStateInfo {
  result: { outcome: string; time: number; hull: number; salvos: number; hits: number } | null;
  hasGhost: boolean;
  versionOk: boolean;
  version: number | null;
  assisted: boolean;
  ghostDropped: string | null;
}

interface ComfortStateInfo {
  soundMuted: boolean;
  soundVolume: number;
  motionPref: string;
  shakePref: string;
  reduceMotion: boolean;
  shakeScale: number;
}

interface FullGameState {
  phase: string;
  paused: boolean;
  outcome: string | null;
  practiceMode: boolean;
  onboarded: boolean;
  attemptCasual: boolean;
  coach: { on: boolean; stage: number; active: boolean };
  t: number;
  sessionTime: number;
  mode: string;
  seed: number;
  runStage: number;
  stageStarts: number;
  salvos: number;
  shotsByType: { normal: number; double: number };
  fireHeld: boolean;
  camera: { mode: string; lookYaw: number; zoom: number };
  touch: DebugTouch;
  layout: LayoutState;
  lifecycle: LifecycleState;
  comfort: ComfortStateInfo;
  audio: AudioStateInfo;
  share: ShareStateInfo;
  challenge: ChallengeStateInfo;
  ghost: { samples: number; duration: number; shareUrl: string; shareGhostIncluded: boolean };
  player: { speed: number; yaw: number; x: number; z: number };
  enemy: { x: number; z: number };
  restartLabel: string | null;
  quality: {
    tier: string;
    pref: string;
    pending: string | null;
    changes: number;
    downgrades: number;
    upgrades: number;
    outliers: number;
    samples: number;
    slowWindows: number;
    fastWindows: number;
    warmup: boolean;
    fpsCap: number;
    postfx: boolean;
    pixelRatio: number;
    anisotropy: number;
    contextLost: boolean;
    renderPath: string;
    lod: {
      skyWidthSegments: number;
      skyHeightSegments: number;
      skyCloudOctaves: number;
      skyScudOctaves: number;
      oceanRings: number;
      oceanSectors: number;
      oceanVertices: number;
      skyVertices: number;
    };
  };
  loop: {
    running: boolean;
    rendered: number;
    gated: number;
    cap: number;
    lastDtMs: number;
    tickMs: number;
  };
  context: { lost: boolean };
  device: {
    coarsePointer: boolean;
    lowCores: boolean;
    highPostfxSupported: boolean;
    viewport: { width: number; height: number; dpr: number };
    maxTouchPoints: number;
    gate: { desktopOverride: boolean };
  };
}

interface TouchPointInput {
  id: number;
  x: number;
  y: number;
}

const FULL_STATE_EXPR = `(() => {
  const d = window.__galetideDebug;
  if (!d || typeof d.snapshot !== 'function') return null;
  const s = d.snapshot();
  return {
    phase: s.phase,
    paused: s.paused,
    outcome: s.outcome,
    practiceMode: s.practiceMode,
    onboarded: s.onboarded,
    attemptCasual: s.attemptCasual,
    coach: s.coach,
    t: s.t,
    sessionTime: s.sessionTime,
    mode: s.mode,
    seed: s.seed,
    runStage: s.runStage,
    stageStarts: s.stageStarts,
    salvos: s.salvos,
    shotsByType: s.shotsByType,
    fireHeld: s.fireHeld,
    camera: s.camera,
    touch: s.touch,
    layout: s.layout,
    lifecycle: s.lifecycle,
    comfort: s.comfort,
    audio: s.audio,
    share: s.share,
    challenge: s.challenge,
    ghost: s.ghost,
    player: { speed: s.player.speed, yaw: s.player.yaw, x: s.player.x, z: s.player.z },
    enemy: { x: s.enemy.x, z: s.enemy.z },
    restartLabel: document.getElementById('touch-restart')?.textContent ?? null,
    quality: s.quality,
    loop: s.loop,
    context: s.context,
    device: s.device,
  };
})()`;

const LAYOUT_EXPR = `(() => {
  const ids = ${JSON.stringify(TOUCH_RECT_IDS)};
  const items = {};
  for (const id of ids) {
    const el = document.getElementById(id);
    if (!el) {
      items[id] = null;
      continue;
    }
    const b = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    items[id] = {
      x: b.left,
      y: b.top,
      w: b.width,
      h: b.height,
      visible: cs.display !== 'none' && cs.visibility !== 'hidden' && b.width > 0 && b.height > 0,
    };
  }
  const root = document.getElementById('touch-controls');
  return {
    viewport: { w: window.innerWidth, h: window.innerHeight },
    scrollWidth: document.documentElement.scrollWidth,
    root: root ? { hidden: root.hidden, display: getComputedStyle(root).display } : null,
    items,
  };
})()`;

async function readFullState(cdp: CdpClient, sessionId: string): Promise<FullGameState | null> {
  return (await tryEvaluate<FullGameState>(cdp, sessionId, FULL_STATE_EXPR)) ?? null;
}

async function readLayout(cdp: CdpClient, sessionId: string): Promise<LayoutInfo | null> {
  return (await tryEvaluate<LayoutInfo>(cdp, sessionId, LAYOUT_EXPR)) ?? null;
}

async function waitForPhase(
  cdp: CdpClient,
  sessionId: string,
  phase: string,
  timeoutMs = 12000,
): Promise<FullGameState | null> {
  const deadline = Date.now() + timeoutMs;
  let state: FullGameState | null = null;
  while (Date.now() < deadline) {
    state = await readFullState(cdp, sessionId);
    if (state?.phase === phase) return state;
    await delay(80);
  }
  return null;
}

async function elementPoint(
  cdp: CdpClient,
  sessionId: string,
  selector: string,
  xFraction = 0.5,
): Promise<{ x: number; y: number } | null> {
  const expr = `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const b = el.getBoundingClientRect();
    if (b.width <= 0 || b.height <= 0) return null;
    return { x: b.left + b.width * ${xFraction}, y: b.top + b.height / 2 };
  })()`;
  return (await tryEvaluate<{ x: number; y: number }>(cdp, sessionId, expr)) ?? null;
}

function touchPoint(id: number, at: { x: number; y: number }): TouchPointInput {
  return { id, x: Math.round(at.x), y: Math.round(at.y) };
}

async function sendTouch(
  cdp: CdpClient,
  sessionId: string,
  type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel',
  points: TouchPointInput[],
): Promise<void> {
  await cdp.send(
    'Input.dispatchTouchEvent',
    {
      type,
      touchPoints: points.map((p) => ({ id: p.id, x: p.x, y: p.y, radiusX: 4, radiusY: 4, force: 1 })),
    },
    sessionId,
    5000,
  );
}

async function touchTap(
  cdp: CdpClient,
  sessionId: string,
  at: { x: number; y: number },
  holdMs = 60,
): Promise<void> {
  await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(1, at)]);
  await delay(holdMs);
  await sendTouch(cdp, sessionId, 'touchEnd', []);
}

// SwiftShader frames can delay two real CDP taps past the 1500ms confirm window;
// the first tap still uses real touch, the confirm tap uses the same DOM event path in-page.
async function tapRestartConfirm(cdp: CdpClient, sessionId: string): Promise<void> {
  await evaluate(
    cdp,
    sessionId,
    `(() => {
      const btn = document.getElementById('touch-restart');
      if (!btn) return;
      const init = { pointerId: 77, pointerType: 'touch', button: 0, buttons: 1, bubbles: true, cancelable: true };
      btn.dispatchEvent(new PointerEvent('pointerdown', init));
      btn.dispatchEvent(new PointerEvent('pointerup', { ...init, buttons: 0 }));
    })()`,
  );
}

async function dispatchKey(
  cdp: CdpClient,
  sessionId: string,
  type: 'keyDown' | 'keyUp',
  code: string,
  key: string,
  vk: number,
): Promise<void> {
  await cdp.send(
    'Input.dispatchKeyEvent',
    { type, code, key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk },
    sessionId,
    5000,
  );
}

async function keyboardDownUp(
  cdp: CdpClient,
  sessionId: string,
  code: string,
  key: string,
  vk: number,
  holdMs = 40,
): Promise<void> {
  if (code === 'Enter') {
    await cdp.send(
      'Input.dispatchKeyEvent',
      { type: 'keyDown', code, key, text: '\r', unmodifiedText: '\r', windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk },
      sessionId,
      5000,
    );
    await delay(holdMs);
    await dispatchKey(cdp, sessionId, 'keyUp', code, key, vk);
    return;
  }
  await dispatchKey(cdp, sessionId, 'keyDown', code, key, vk);
  await delay(holdMs);
  await dispatchKey(cdp, sessionId, 'keyUp', code, key, vk);
}

async function dispatchMouse(
  cdp: CdpClient,
  sessionId: string,
  type: 'mousePressed' | 'mouseReleased',
  at: { x: number; y: number },
  pointerType: 'mouse' | 'pen' = 'mouse',
): Promise<void> {
  await cdp.send(
    'Input.dispatchMouseEvent',
    {
      type,
      x: Math.round(at.x),
      y: Math.round(at.y),
      button: 'left',
      buttons: type === 'mousePressed' ? 1 : 0,
      clickCount: 1,
      pointerType,
    },
    sessionId,
    5000,
  );
}

async function dispatchMouseMove(
  cdp: CdpClient,
  sessionId: string,
  at: { x: number; y: number },
): Promise<void> {
  await cdp.send(
    'Input.dispatchMouseEvent',
    {
      type: 'mouseMoved',
      x: Math.round(at.x),
      y: Math.round(at.y),
      button: 'none',
      buttons: 0,
      pointerType: 'mouse',
    },
    sessionId,
    5000,
  );
}

async function clickElement(cdp: CdpClient, sessionId: string, selector: string): Promise<boolean> {
  const at = await tryEvaluate<{ x: number; y: number }>(
    cdp,
    sessionId,
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!(el instanceof HTMLElement)) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const b = el.getBoundingClientRect();
      if (b.width <= 0 || b.height <= 0) return null;
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    })()`,
  );
  if (!at) return false;
  await dispatchMouseMove(cdp, sessionId, at);
  await dispatchMouse(cdp, sessionId, 'mousePressed', at);
  await delay(30);
  await dispatchMouse(cdp, sessionId, 'mouseReleased', at);
  return true;
}

function checkLayout(
  check: (name: string, ok: boolean, detail?: string) => void,
  prefix: string,
  layout: LayoutInfo | null,
  scheme: 'standard' | 'casual',
): void {
  if (!layout) {
    check(`${prefix}: layout readable`, false, 'layout expression returned null');
    return;
  }
  const rootOk = !!layout.root && !layout.root.hidden && layout.root.display !== 'none';
  check(`${prefix}: touch overlay visible`, rootOk, layout.root ? JSON.stringify(layout.root) : 'missing root');
  check(
    `${prefix}: no horizontal overflow`,
    layout.scrollWidth <= layout.viewport.w,
    `scrollWidth=${layout.scrollWidth} viewport=${layout.viewport.w}`,
  );
  const within = (r: TouchRect): boolean =>
    r.x >= -0.5 && r.y >= -0.5 && r.x + r.w <= layout.viewport.w + 0.5 && r.y + r.h <= layout.viewport.h + 0.5;
  for (const id of ['touch-steer-left', 'touch-steer-right', 'touch-fire']) {
    const r = layout.items[id] ?? null;
    check(
      `${prefix}: ${id} visible 56px+ in viewport`,
      !!r && r.visible && r.w >= 56 && r.h >= 56 && within(r),
      r ? JSON.stringify(r) : 'missing',
    );
  }
  for (const id of ['touch-pause', 'touch-camera', 'touch-camera-reset', 'touch-restart']) {
    const r = layout.items[id] ?? null;
    check(
      `${prefix}: ${id} visible 44px+ in viewport`,
      !!r && r.visible && r.w >= 44 && r.h >= 44 && within(r),
      r ? JSON.stringify(r) : 'missing',
    );
  }
  const fire = layout.items['touch-fire'];
  const centerX = layout.viewport.w / 2;
  const overlaps = (a: TouchRect | null | undefined, b: TouchRect | null | undefined): boolean =>
    !!a && !!b && a.visible && b.visible && a.x < b.x + b.w - 0.5 && a.x + a.w > b.x + 0.5 && a.y < b.y + b.h - 0.5 && a.y + a.h > b.y + 0.5;
  if (scheme === 'standard') {
    const slider = layout.items['touch-throttle'] ?? null;
    check(
      `${prefix}: standard throttle slider visible 56px+`,
      !!slider && slider.visible && slider.w >= 56 && slider.h >= 56 && within(slider),
      slider ? JSON.stringify(slider) : 'missing',
    );
    check(
      `${prefix}: standard throttle slider stays on left`,
      !!slider && slider.visible && slider.x + slider.w <= centerX + 0.5,
      slider ? JSON.stringify(slider) : 'missing',
    );
    check(
      `${prefix}: casual buttons hidden in standard`,
      !layout.items['touch-boost']?.visible && !layout.items['touch-brake']?.visible,
      `${JSON.stringify(layout.items['touch-boost'])} ${JSON.stringify(layout.items['touch-brake'])}`,
    );
  } else {
    for (const id of ['touch-boost', 'touch-brake']) {
      const r = layout.items[id] ?? null;
      check(
        `${prefix}: ${id} visible 56px+ in viewport`,
        !!r && r.visible && r.w >= 56 && r.h >= 56 && within(r),
        r ? JSON.stringify(r) : 'missing',
      );
    }
    check(`${prefix}: throttle slider hidden in casual`, !layout.items['touch-throttle']?.visible);
    const boost = layout.items['touch-boost'];
    const brake = layout.items['touch-brake'];
    const steer = [...(layout.items['touch-steer-left'] ? [layout.items['touch-steer-left']] : []), ...(layout.items['touch-steer-right'] ? [layout.items['touch-steer-right']] : [])];
    const topBtns = ['touch-pause', 'touch-camera', 'touch-camera-reset', 'touch-restart'].map((id) => layout.items[id]);
    check(
      `${prefix}: casual boost/brake cluster sits on the right`,
      !!boost && !!brake && boost.visible && brake.visible && boost.x >= centerX - 0.5 && brake.x >= centerX - 0.5,
      `boost=${JSON.stringify(boost)} brake=${JSON.stringify(brake)} center=${centerX}`,
    );
    check(
      `${prefix}: casual boost stacks above brake, left of fire`,
      !!boost &&
        !!brake &&
        !!fire &&
        boost.visible &&
        brake.visible &&
        fire.visible &&
        boost.y + boost.h <= brake.y + 0.5 &&
        boost.x + boost.w <= fire.x + 0.5 &&
        brake.x + brake.w <= fire.x + 0.5,
      `boost=${JSON.stringify(boost)} brake=${JSON.stringify(brake)} fire=${JSON.stringify(fire)}`,
    );
    const clusterClear =
      !!boost &&
      !!brake &&
      !overlaps(boost, brake) &&
      !overlaps(boost, fire) &&
      !overlaps(brake, fire) &&
      !steer.some((s) => overlaps(boost, s) || overlaps(brake, s)) &&
      !topBtns.some((t) => overlaps(boost, t) || overlaps(brake, t));
    check(
      `${prefix}: casual boost/brake clear of steer, fire and top buttons`,
      clusterClear,
      `boost=${JSON.stringify(boost)} brake=${JSON.stringify(brake)} fire=${JSON.stringify(fire)} steer=${JSON.stringify(steer)} top=${JSON.stringify(topBtns)}`,
    );
  }
  check(
    `${prefix}: fire stays on right of center`,
    !!fire && fire.visible && fire.x >= centerX - 0.5,
    fire ? JSON.stringify(fire) : 'missing',
  );
  const restart = layout.items['touch-restart'];
  if (fire && restart) {
    const overlap =
      fire.x < restart.x + restart.w &&
      fire.x + fire.w > restart.x &&
      fire.y < restart.y + restart.h &&
      fire.y + fire.h > restart.y;
    check(
      `${prefix}: restart separated from fire`,
      !overlap && fire.y > restart.y + restart.h,
      `fire=${JSON.stringify(fire)} restart=${JSON.stringify(restart)}`,
    );
  }
}

function checkTouchHudClear(
  check: (name: string, ok: boolean, detail?: string) => void,
  prefix: string,
  ui: UiMetrics,
): void {
  const top = unionRect([
    ui.rects.topPause,
    ui.rects.topCam,
    ui.rects.topReset,
    ui.rects.topRestart,
  ]);
  check(
    `${prefix}: touch top clear of hull HUD`,
    !rectsOverlap(top, ui.rects.hulls),
    `top=${JSON.stringify(top)} hulls=${JSON.stringify(ui.rects.hulls)}`,
  );
  check(
    `${prefix}: touch top clear of run bar`,
    !rectsOverlap(top, ui.rects.runHud),
    `top=${JSON.stringify(top)} runHud=${JSON.stringify(ui.rects.runHud)}`,
  );
  const bottomRects = [ui.rects.left, ui.rects.fire, ui.rects.boost, ui.rects.brake];
  const bottomStamp = `left=${JSON.stringify(ui.rects.left)} fire=${JSON.stringify(ui.rects.fire)} boost=${JSON.stringify(ui.rects.boost)} brake=${JSON.stringify(ui.rects.brake)}`;
  check(
    `${prefix}: touch top clear of casual cluster`,
    !rectsOverlap(top, ui.rects.boost) && !rectsOverlap(top, ui.rects.brake),
    `top=${JSON.stringify(top)} boost=${JSON.stringify(ui.rects.boost)} brake=${JSON.stringify(ui.rects.brake)}`,
  );
  check(
    `${prefix}: bottom touch clear of bottom HUD`,
    bottomRects.every((r) => !rectsOverlap(r, ui.rects.bottom)),
    `${bottomStamp} bottom=${JSON.stringify(ui.rects.bottom)}`,
  );
  check(
    `${prefix}: bottom touch clear of fire charge`,
    bottomRects.every((r) => !rectsOverlap(r, ui.rects.fireCharge)),
    `${bottomStamp} charge=${JSON.stringify(ui.rects.fireCharge)}`,
  );
}

function checkFontsMin(
  check: (name: string, ok: boolean, detail?: string) => void,
  prefix: string,
  ui: UiMetrics,
  keys: string[],
  min = 12,
): void {
  const entries: Record<string, number | null> = {};
  let ok = true;
  for (const key of keys) {
    const value = ui.fonts[key] ?? null;
    entries[key] = value;
    if (typeof value !== 'number' || value < min) ok = false;
  }
  check(`${prefix}: text >= ${min}px`, ok, JSON.stringify(entries));
}

function checkPauseOverlay(
  check: (name: string, ok: boolean, detail?: string) => void,
  prefix: string,
  ui: UiMetrics,
  expectTouch: boolean,
  includeCasual = true,
): void {
  const vp = ui.viewport;
  const panel = ui.rects.pausePanel;
  check(
    `${prefix}: pause panel within viewport`,
    !!panel &&
      panel.visible &&
      panel.x >= -0.5 &&
      panel.y >= -0.5 &&
      panel.x + panel.w <= vp.w + 0.5 &&
      panel.y + panel.h <= vp.h + 0.5,
    panel ? JSON.stringify(panel) : 'missing',
  );
  check(
    `${prefix}: pause panel scrollable`,
    !!panel && (panel.overflowY === 'auto' || panel.overflowY === 'scroll'),
    panel ? `overflowY=${panel.overflowY} scroll=${panel.scrollHeight}/${panel.clientHeight}` : 'missing',
  );
  const keys = includeCasual ? ['resume', 'settingCasual', 'qualityAuto'] : ['resume', 'qualityAuto'];
  const targets: Array<[string, number, number, boolean]> = [];
  for (const key of keys) {
    const r = ui.rects[key];
    targets.push([key, r?.w ?? 0, r?.h ?? 0, r?.visible === true]);
  }
  const sound = ui.rects.soundRange;
  targets.push(['soundRange', sound?.w ?? 0, sound?.h ?? 0, sound?.visible === true]);
  if (expectTouch) {
    check(
      `${prefix}: pause targets >=44px`,
      targets.every(([, w, h, visible]) => visible && w >= 44 && h >= 44),
      JSON.stringify(targets),
    );
  } else {
    check(
      `${prefix}: pause targets visible`,
      targets.every(([, w, h, visible]) => visible && w > 0 && h > 0),
      JSON.stringify(targets),
    );
  }
  if (expectTouch) {
    check(
      `${prefix}: pause help shows touch copy`,
      ui.styles.helpTouchHidden === false && ui.styles.helpKeyboardHidden === true,
      JSON.stringify({ touchHidden: ui.styles.helpTouchHidden, keyboardHidden: ui.styles.helpKeyboardHidden }),
    );
  } else {
    check(
      `${prefix}: pause help shows keyboard copy`,
      ui.styles.helpTouchHidden === true && ui.styles.helpKeyboardHidden === false,
      JSON.stringify({ touchHidden: ui.styles.helpTouchHidden, keyboardHidden: ui.styles.helpKeyboardHidden }),
    );
  }
}

async function prepareShot(cdp: CdpClient, sessionId: string): Promise<void> {
  await evaluate(
    cdp,
    sessionId,
    `(() => {
      const d = window.__galetideDebug;
      d?.setHull?.(100, 100);
      d?.setShips?.(0, 0, 0, 60, 0, Math.PI);
      d?.setReloads?.(0, 0, 999, 999);
    })()`,
  );
}

async function waitForSalvos(
  cdp: CdpClient,
  sessionId: string,
  prevSalvos: number,
  timeoutMs = 3000,
): Promise<FullGameState | null> {
  const deadline = Date.now() + timeoutMs;
  let state: FullGameState | null = null;
  while (Date.now() < deadline) {
    state = await readFullState(cdp, sessionId);
    if (state && state.salvos > prevSalvos && !state.fireHeld) return state;
    await delay(60);
  }
  return state;
}

async function waitForTAdvance(
  cdp: CdpClient,
  sessionId: string,
  prevT: number,
  delta = 0.08,
  timeoutMs = 2000,
): Promise<FullGameState | null> {
  const deadline = Date.now() + timeoutMs;
  let state: FullGameState | null = null;
  while (Date.now() < deadline) {
    state = await readFullState(cdp, sessionId);
    if (state && state.t >= prevT + delta) return state;
    await delay(60);
  }
  return state;
}

async function waitForTouchCleared(
  cdp: CdpClient,
  sessionId: string,
  timeoutMs = 1500,
): Promise<FullGameState | null> {
  const deadline = Date.now() + timeoutMs;
  let state: FullGameState | null = null;
  while (Date.now() < deadline) {
    state = await readFullState(cdp, sessionId);
    if (state && !state.fireHeld && state.touch.pointers === 0) return state;
    await delay(60);
  }
  return state;
}

const UI_METRICS_EXPR = `(() => {
  const rect = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const b = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return {
      x: b.left,
      y: b.top,
      w: b.width,
      h: b.height,
      visible: cs.display !== 'none' && cs.visibility !== 'hidden' && b.width > 0 && b.height > 0,
      overflowY: cs.overflowY,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    };
  };
  const font = (sel) => {
    const el = document.querySelector(sel);
    return el ? parseFloat(getComputedStyle(el).fontSize) : null;
  };
  const helpTouch = document.querySelector('.help-touch');
  const helpKeyboard = document.querySelector('.help-keyboard');
  const controls = document.querySelector('.duel-controls');
  return {
    viewport: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio },
    rects: {
      hulls: rect('.duel-hulls'),
      runHud: rect('#run-hud'),
      bottom: rect('.duel-bottom'),
      fireCharge: rect('#fire-charge'),
      toast: rect('#duel-toast'),
      topPause: rect('#touch-pause'),
      topCam: rect('#touch-camera'),
      topReset: rect('#touch-camera-reset'),
      topRestart: rect('#touch-restart'),
      left: rect('.touch-left'),
      throttle: rect('#touch-throttle'),
      casual: rect('#touch-casual-controls'),
      boost: rect('#touch-boost'),
      brake: rect('#touch-brake'),
      fire: rect('#touch-fire'),
      pausePanel: rect('#duel-pause .panel'),
      resume: rect('#resume-btn'),
      skipPractice: rect('#skip-practice-btn'),
      settingCasual: rect('#setting-casual'),
      qualityAuto: rect('#quality-auto'),
      soundRange: rect('#sound-range'),
      rotatePanel: rect('#rotate-overlay .panel'),
      rotateBtn: rect('#rotate-pause-btn'),
      rotateTitle: rect('#rotate-title'),
      resultPanel: rect('#duel-result .panel'),
      duelAgain: rect('#duel-again'),
      shareBtn: rect('#share-btn'),
      postcardBtn: rect('#postcard-btn'),
      runLink: rect('#duel-run-link'),
      refitPanel: rect('#run-refit .panel'),
      refitRepair: rect('#refit-repair'),
      refitQuick: rect('#refit-quick'),
      refitPlated: rect('#refit-plated'),
      refitHelm: rect('#refit-helm'),
      muteBtn: rect('#sound-mute-btn'),
      audioResume: rect('#audio-resume-btn'),
      shareUrl: rect('#share-url'),
      shareStatus: rect('#share-status'),
      posterModal: rect('#poster-modal'),
      posterPanel: rect('#poster-modal .panel'),
      posterImg: rect('#poster-img'),
      posterClose: rect('#poster-close'),
      posterDownload: rect('#poster-download'),
      posterStatus: rect('#poster-status'),
      challengeBanner: rect('#challenge-banner'),
    },
    fonts: {
      touchBtn: font('#touch-fire'),
      topBtn: font('#touch-pause'),
      hullLabel: font('.duel-hulls .label'),
      hullValue: font('.duel-hulls .value'),
      broadsideLabel: font('.broadside .label'),
      sideState: font('.side-state'),
      runHud: font('#run-hud'),
      pauseControlsTouch: font('#pause-controls .help-touch p'),
      pauseControlsKeyboard: font('#pause-controls .help-keyboard p'),
      pauseLabel: font('.pause-label'),
      segBtn: font('.seg-btn'),
      rotateDesc: font('#rotate-desc'),
      rotateTitle: font('#rotate-title'),
      rotateBtn: font('#rotate-pause-btn'),
      resultTitle: font('#duel-result-title'),
      resultStatus: font('#duel-result .status.help-touch'),
      resultRunOffer: font('#duel-result .run-offer'),
      resultRunLink: font('#duel-result .run-offer a'),
      resultResCaptain: font('#duel-result .res-captain'),
      resultResDaily: font('#duel-result .res-daily'),
      resultResChallenge: font('#duel-result .res-challenge'),
      refitSpan: font('.refit-btn span'),
      refitStrong: font('.refit-btn strong'),
      fireChargeLabel: font('.fire-charge-label'),
      fuseWarning: font('.fuse-warning'),
      markerDist: font('#enemy-marker .marker-dist'),
      shareUrl: font('#share-url'),
      shareStatus: font('#share-status'),
      muteBtn: font('#sound-mute-btn'),
      audioResume: font('#audio-resume-btn'),
      posterDesc: font('#poster-desc'),
      posterStatus: font('#poster-status'),
      posterClose: font('#poster-close'),
      posterDownload: font('#poster-download'),
    },
    styles: {
      controlsDisplay: controls ? getComputedStyle(controls).display : null,
      helpTouchHidden: helpTouch ? helpTouch.hidden || getComputedStyle(helpTouch).display === 'none' : null,
      helpKeyboardHidden: helpKeyboard ? helpKeyboard.hidden || getComputedStyle(helpKeyboard).display === 'none' : null,
      srStatus: document.getElementById('sr-status')?.textContent ?? '',
      srStatusInert: !!document.getElementById('sr-status')?.closest('[inert]'),
      resultHelpTouch: (() => {
        const el = document.querySelector('#duel-result .status.help-touch');
        if (!el) return null;
        const cs = getComputedStyle(el);
        return {
          display: cs.display,
          hidden: el.hidden,
          text: (el.textContent ?? '').trim(),
        };
      })(),
      resultHelpKeyboard: (() => {
        const el = document.querySelector('#duel-result .status.help-keyboard');
        if (!el) return null;
        const cs = getComputedStyle(el);
        return { display: cs.display, hidden: el.hidden };
      })(),
      shareStatusText: document.getElementById('share-status')?.textContent ?? '',
      shareUrlHidden: !!document.getElementById('share-url')?.hidden,
      shareUrlValue: (() => {
        const el = document.getElementById('share-url');
        return el instanceof HTMLInputElement ? el.value : '';
      })(),
      shareUrlReadonly: document.getElementById('share-url')?.hasAttribute('readonly') ?? false,
      shareUrlSelection: (() => {
        const el = document.getElementById('share-url');
        if (!(el instanceof HTMLInputElement)) return null;
        return {
          start: el.selectionStart,
          end: el.selectionEnd,
          active: document.activeElement === el,
          length: el.value.length,
        };
      })(),
      shareBtnDisabled: !!document.getElementById('share-btn')?.disabled,
      postcardBtnDisabled: !!document.getElementById('postcard-btn')?.disabled,
      posterModalHidden: !!document.getElementById('poster-modal')?.hidden,
      posterImgSrc: document.getElementById('poster-img')?.getAttribute('src') ?? '',
      posterImgAlt: document.getElementById('poster-img')?.getAttribute('alt') ?? '',
      posterDownloadHref: document.getElementById('poster-download')?.getAttribute('href') ?? '',
      posterDownloadName: document.getElementById('poster-download')?.getAttribute('download') ?? '',
      posterStatusText: document.getElementById('poster-status')?.textContent ?? '',
      soundMutePressed: document.getElementById('sound-mute-btn')?.getAttribute('aria-pressed') ?? '',
      soundMuteText: (document.getElementById('sound-mute-btn')?.textContent ?? '').trim(),
      soundValText: (document.getElementById('sound-val')?.textContent ?? '').trim(),
      audioResumeHidden: !!document.getElementById('audio-resume-btn')?.hidden,
      challengeBannerText: (document.getElementById('challenge-banner')?.textContent ?? '').trim(),
      challengeBannerHidden: !!document.getElementById('challenge-banner')?.hidden,
    },
  };
})()`;

interface UiRect extends TouchRect {
  overflowY?: string;
  scrollHeight?: number;
  clientHeight?: number;
}

interface UiMetrics {
  viewport: { w: number; h: number; dpr: number };
  rects: Record<string, UiRect | null>;
  fonts: Record<string, number | null>;
  styles: Record<string, unknown>;
}

async function readUi(cdp: CdpClient, sessionId: string): Promise<UiMetrics | null> {
  return (await tryEvaluate<UiMetrics>(cdp, sessionId, UI_METRICS_EXPR)) ?? null;
}

function rectsOverlap(a: TouchRect | null | undefined, b: TouchRect | null | undefined): boolean {
  if (!a || !b || !a.visible || !b.visible) return false;
  return a.x < b.x + b.w - 1 && a.x + a.w > b.x + 1 && a.y < b.y + b.h - 1 && a.y + a.h > b.y + 1;
}

function unionRect(rects: Array<TouchRect | null | undefined>): TouchRect | null {
  const visible = rects.filter((r): r is TouchRect => !!r && r.visible);
  if (visible.length === 0) return null;
  const x = Math.min(...visible.map((r) => r.x));
  const y = Math.min(...visible.map((r) => r.y));
  const right = Math.max(...visible.map((r) => r.x + r.w));
  const bottom = Math.max(...visible.map((r) => r.y + r.h));
  return { x, y, w: right - x, h: bottom - y, visible: true };
}

function rectInsideViewport(r: TouchRect | null | undefined, viewport: { w: number; h: number }): boolean {
  if (!r || !r.visible) return false;
  return r.x >= -0.5 && r.y >= -0.5 && r.x + r.w <= viewport.w + 0.5 && r.y + r.h <= viewport.h + 0.5;
}

async function waitForState(
  cdp: CdpClient,
  sessionId: string,
  predicate: (s: FullGameState) => boolean,
  timeoutMs = 4000,
): Promise<FullGameState | null> {
  const deadline = Date.now() + timeoutMs;
  let state: FullGameState | null = null;
  while (Date.now() < deadline) {
    state = await readFullState(cdp, sessionId);
    if (state && predicate(state)) return state;
    await delay(60);
  }
  return state;
}

interface PerfInfo {
  calls: number;
  triangles: number;
  points: number;
  textures: number;
  geometries: number;
}

interface FxTelemetryInfo {
  tier: string;
  low: boolean;
  particles: { alpha: number; add: number; pending: number };
  softDepth: { available: boolean; enabled: boolean; width: number; height: number };
  volumePlume: { available: boolean; failed: boolean; enabled: boolean; active: number; steps: number; pool: number };
  waterImpact: { segments: number; crownRows: number };
}

interface ContextUiInfo {
  hidden: boolean | null;
  display: string | null;
  buttonDisabled: boolean | null;
  buttonText: string;
  sr: string;
  active: string;
  activeInOverlay: boolean;
}

async function readPerf(cdp: CdpClient, sessionId: string): Promise<PerfInfo | null> {
  return (
    (await tryEvaluate<PerfInfo>(
      cdp,
      sessionId,
      `(() => { const d = window.__galetideDebug; return d && typeof d.perf === 'function' ? d.perf() : null; })()`,
    )) ?? null
  );
}

async function readFxTelemetry(cdp: CdpClient, sessionId: string): Promise<FxTelemetryInfo | null> {
  return (
    (await tryEvaluate<FxTelemetryInfo>(
      cdp,
      sessionId,
      `(() => { const d = window.__galetideDebug; return d && typeof d.fx === 'function' ? d.fx() : null; })()`,
    )) ?? null
  );
}

async function readContextUi(cdp: CdpClient, sessionId: string): Promise<ContextUiInfo | null> {
  return (
    (await tryEvaluate<ContextUiInfo>(
      cdp,
      sessionId,
      `(() => {
        const overlay = document.getElementById('context-overlay');
        const btn = document.getElementById('context-resume-btn');
        const cs = overlay ? getComputedStyle(overlay) : null;
        return {
          hidden: overlay ? overlay.hidden : null,
          display: cs ? cs.display : null,
          buttonDisabled: btn ? btn.disabled : null,
          buttonText: btn ? (btn.textContent || '').trim() : '',
          sr: document.getElementById('sr-status')?.textContent ?? '',
          active: document.activeElement instanceof HTMLElement ? document.activeElement.id || document.activeElement.tagName : '',
          activeInOverlay: overlay ? overlay.contains(document.activeElement) : false,
        };
      })()`,
    )) ?? null
  );
}

function contextOverlayShown(ui: ContextUiInfo | null): boolean {
  return !!ui && ui.hidden === false && ui.display !== 'none';
}

interface AudioStubInfo {
  created: number;
  resumeCalls: number;
  suspendCalls: number;
  closeCalls: number;
}

interface ShareCallInfo {
  title?: string;
  text?: string;
  url?: string;
  files: number;
  fileInfo: { name: string; size: number; type: string }[];
  active?: boolean | null;
  trustedEvent?: boolean | null;
}

interface ShareStubInfo {
  shareCalls: ShareCallInfo[];
  canShareCalls: { files: number; active?: boolean | null }[];
  clipboardCalls: string[];
  clipboardActive: (boolean | null)[];
}

interface UrlStubInfo {
  created: string[];
  revoked: string[];
  blobs: { url: string; size: number; type: string }[];
}

async function readAudioStub(cdp: CdpClient, sessionId: string): Promise<AudioStubInfo | null> {
  return (
    (await tryEvaluate<AudioStubInfo>(
      cdp,
      sessionId,
      `(() => {
        const s = window.__audioStub;
        return s ? { created: s.created, resumeCalls: s.resumeCalls, suspendCalls: s.suspendCalls, closeCalls: s.closeCalls } : null;
      })()`,
    )) ?? null
  );
}

async function readShareStub(cdp: CdpClient, sessionId: string): Promise<ShareStubInfo | null> {
  return (
    (await tryEvaluate<ShareStubInfo>(
      cdp,
      sessionId,
      `(() => {
        const s = window.__shareStub;
        return s ? { shareCalls: s.shareCalls, canShareCalls: s.canShareCalls, clipboardCalls: s.clipboardCalls, clipboardActive: s.clipboardActive } : null;
      })()`,
    )) ?? null
  );
}

async function readUrlStub(cdp: CdpClient, sessionId: string): Promise<UrlStubInfo | null> {
  return (
    (await tryEvaluate<UrlStubInfo>(
      cdp,
      sessionId,
      `(() => {
        const s = window.__urlStub;
        return s ? { created: s.created, revoked: s.revoked, blobs: s.blobs } : null;
      })()`,
    )) ?? null
  );
}

async function waitForText(
  cdp: CdpClient,
  sessionId: string,
  id: string,
  predicate: (text: string) => boolean,
  timeoutMs = 2500,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let text = '';
  while (Date.now() < deadline) {
    text =
      (await tryEvaluate<string>(cdp, sessionId, `document.getElementById(${JSON.stringify(id)})?.textContent ?? ''`)) ??
      '';
    if (predicate(text)) return text;
    await delay(40);
  }
  return text;
}

async function setViewport(
  cdp: CdpClient,
  sessionId: string,
  width: number,
  height: number,
  dpr: number,
  dispatchOrientation = true,
): Promise<void> {
  const landscape = width >= height;
  await cdp.send(
    'Emulation.setDeviceMetricsOverride',
    {
      width,
      height,
      deviceScaleFactor: dpr,
      mobile: true,
      screenWidth: width,
      screenHeight: height,
      screenOrientation: { type: landscape ? 'landscapePrimary' : 'portraitPrimary', angle: landscape ? 90 : 0 },
    },
    sessionId,
    5000,
  );
  if (dispatchOrientation) {
    await evaluate(cdp, sessionId, "window.dispatchEvent(new Event('orientationchange'))");
  }
}

async function pressTab(cdp: CdpClient, sessionId: string, shift = false): Promise<void> {
  const modifiers = shift ? 8 : 0;
  await cdp.send(
    'Input.dispatchKeyEvent',
    { type: 'keyDown', code: 'Tab', key: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9, modifiers },
    sessionId,
    5000,
  );
  await cdp.send(
    'Input.dispatchKeyEvent',
    { type: 'keyUp', code: 'Tab', key: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9, modifiers },
    sessionId,
    5000,
  );
}

async function dispatchBlur(cdp: CdpClient, sessionId: string): Promise<void> {
  await evaluate(cdp, sessionId, "window.dispatchEvent(new Event('blur'))");
}

async function setSyntheticHidden(cdp: CdpClient, sessionId: string, hidden: boolean): Promise<void> {
  await evaluate(
    cdp,
    sessionId,
    `(() => {
      if (${hidden}) Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      else delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    })()`,
  );
}

async function probeSafeArea(
  cdp: CdpClient,
  sessionId: string,
): Promise<{ supported: boolean; env?: { top: number; right: number; bottom: number; left: number }; error?: string }> {
  try {
    await cdp.send(
      'Emulation.setSafeAreaInsetsOverride',
      { insets: { top: 30, left: 44, bottom: 20, right: 44 } },
      sessionId,
      1500,
    );
    const env = await evaluate<{ top: number; right: number; bottom: number; left: number }>(
      cdp,
      sessionId,
      `(() => {
        const d = document.createElement('div');
        d.style.cssText = 'position:fixed;inset:0;pointer-events:none;visibility:hidden;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);';
        document.body.appendChild(d);
        const cs = getComputedStyle(d);
        const out = {
          top: parseFloat(cs.paddingTop),
          right: parseFloat(cs.paddingRight),
          bottom: parseFloat(cs.paddingBottom),
          left: parseFloat(cs.paddingLeft),
        };
        d.remove();
        return out;
      })()`,
    );
    return { supported: !!env, env: env ?? undefined };
  } catch (err) {
    return { supported: false, error: errorText(err) };
  }
}

async function clearSafeArea(cdp: CdpClient, sessionId: string): Promise<void> {
  try {
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: {} }, sessionId, 1500);
  } catch {
    // older Chrome without safe-area override
  }
}

interface ScenarioResult {
  screenshotWidth?: number;
  screenshotHeight?: number;
}

// --- MN0 landing menu scenario helpers --------------------------------------

interface MenuSettingsState {
  open: boolean;
  modal: boolean;
  activeId: string;
  activeInDialog: boolean;
  lock: boolean;
  quality: { auto: boolean; high: boolean; medium: boolean; low: boolean };
  qualityDisabled: { auto: boolean; high: boolean; medium: boolean; low: boolean };
  motion: { auto: boolean; reduce: boolean; full: boolean };
  shake: { off: boolean; low: boolean; full: boolean };
  volume: string;
  valueText: string;
  valueAttr: string;
  muteText: string;
  muteLabel: string;
  mutePressed: boolean;
  hasCasual: boolean;
  sectionOrder: string[];
  storage: Record<string, string | null> | null;
  writes: Array<[string, string]>;
}

interface MenuDialogGeom {
  open: boolean;
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  vw: number;
  vh: number;
  sw: number;
  cw: number;
  radiusTop: number;
  bodyScrollHeight: number;
  bodyClientHeight: number;
  doneVisible: boolean;
  doneHit: boolean;
  lock: boolean;
}

interface MenuLayoutInfo {
  sw: number;
  cw: number;
  vw: number;
  vh: number;
  gear: { w: number; h: number; left: number; top: number; right: number; bottom: number };
  duel: { top: number; left: number; width: number; height: number; bottom: number };
  quick: { top: number; left: number; width: number; height: number; bottom: number };
  summary: { w: number; h: number };
  privacy: { w: number; h: number };
  minW: number;
  minH: number;
  smallTargets: string[];
}

const MENU_SETTINGS_EXPR = `(() => {
  const d = document.getElementById('menu-settings');
  const pressed = (id) => {
    const el = document.getElementById(id);
    return !!el && el.getAttribute('aria-pressed') === 'true';
  };
  const disabled = (id) => {
    const el = document.getElementById(id);
    return el instanceof HTMLButtonElement ? el.disabled : true;
  };
  const a = document.activeElement;
  let storage = {};
  try {
    for (const k of ['quality', 'motion', 'shake', 'sound', 'mute', 'casual', 'onboarded']) {
      storage['galetide.duel.' + k + '.v1'] = localStorage.getItem('galetide.duel.' + k + '.v1');
    }
  } catch {
    storage = null;
  }
  const range = document.getElementById('menu-sound-range');
  const mute = document.getElementById('menu-sound-mute');
  const value = document.getElementById('menu-sound-value');
  return {
    open: !!d && d.open === true,
    modal: !!d && d.matches(':modal'),
    activeId: a && a.id ? a.id : '',
    activeInDialog: !!d && !!a && d.contains(a),
    lock: document.documentElement.classList.contains('menu-dialog-open'),
    quality: { auto: pressed('menu-quality-auto'), high: pressed('menu-quality-high'), medium: pressed('menu-quality-medium'), low: pressed('menu-quality-low') },
    qualityDisabled: { auto: disabled('menu-quality-auto'), high: disabled('menu-quality-high'), medium: disabled('menu-quality-medium'), low: disabled('menu-quality-low') },
    motion: { auto: pressed('menu-motion-auto'), reduce: pressed('menu-motion-reduce'), full: pressed('menu-motion-full') },
    shake: { off: pressed('menu-shake-off'), low: pressed('menu-shake-low'), full: pressed('menu-shake-full') },
    volume: range instanceof HTMLInputElement ? range.value : '',
    valueText: value ? value.textContent || '' : '',
    valueAttr: range ? range.getAttribute('aria-valuetext') || '' : '',
    muteText: mute ? mute.textContent || '' : '',
    muteLabel: mute ? mute.getAttribute('aria-label') || '' : '',
    mutePressed: pressed('menu-sound-mute'),
    hasCasual: !!d && Array.from(d.querySelectorAll('button')).some((b) => /casual/i.test(b.textContent || '')),
    sectionOrder: d ? Array.from(d.querySelectorAll('.menu-section h3')).map((e) => e.id) : [],
    storage,
    writes: Array.isArray(window.__menuWrites) ? window.__menuWrites : [],
  };
})()`;

async function menuWaitReady(cdp: CdpClient, sessionId: string): Promise<boolean> {
  for (let i = 0; i < 80; i++) {
    const ready = await tryEvaluate<boolean>(
      cdp,
      sessionId,
      "document.readyState === 'complete' && !!document.getElementById('menu-settings-btn')",
    );
    if (ready) return true;
    await delay(100);
  }
  return false;
}

async function menuReload(cdp: CdpClient, sessionId: string): Promise<boolean> {
  await evaluate(cdp, sessionId, 'window.__menuReloadMarker = 1');
  await cdp.send('Page.reload', { ignoreCache: true }, sessionId, 10000);
  for (let i = 0; i < 80; i++) {
    const ready = await tryEvaluate<boolean>(
      cdp,
      sessionId,
      "typeof window.__menuReloadMarker === 'undefined' && document.readyState === 'complete' && !!document.getElementById('menu-settings-btn')",
    );
    if (ready) return true;
    await delay(100);
  }
  return false;
}

async function menuReadSettings(cdp: CdpClient, sessionId: string): Promise<MenuSettingsState | null> {
  return tryEvaluate<MenuSettingsState>(cdp, sessionId, MENU_SETTINGS_EXPR);
}

async function menuPressEscape(cdp: CdpClient, sessionId: string): Promise<void> {
  await dispatchKey(cdp, sessionId, 'keyDown', 'Escape', 'Escape', 27);
  await dispatchKey(cdp, sessionId, 'keyUp', 'Escape', 'Escape', 27);
  await delay(80);
}

async function menuDialogGeom(cdp: CdpClient, sessionId: string): Promise<MenuDialogGeom | null> {
  return tryEvaluate<MenuDialogGeom>(
    cdp,
    sessionId,
    `(() => {
      const d = document.getElementById('menu-settings');
      if (!d) return null;
      const body = d.querySelector('.menu-settings-body');
      if (body) body.scrollTop = body.scrollHeight;
      const r = d.getBoundingClientRect();
      const done = document.getElementById('menu-settings-done');
      const dr = done ? done.getBoundingClientRect() : null;
      const hit = dr ? document.elementFromPoint(dr.left + dr.width / 2, dr.top + dr.height / 2) : null;
      const cs = getComputedStyle(d);
      return {
        open: d.open === true,
        left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height,
        vw: window.innerWidth, vh: window.innerHeight,
        sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth,
        radiusTop: parseFloat(cs.borderTopLeftRadius) || 0,
        bodyScrollHeight: body ? body.scrollHeight : 0,
        bodyClientHeight: body ? body.clientHeight : 0,
        doneVisible: !!dr && dr.width > 0 && dr.height >= 44 && dr.top >= -1 && dr.bottom <= window.innerHeight + 1,
        doneHit: !!done && !!hit && (hit === done || done.contains(hit)),
        lock: document.documentElement.classList.contains('menu-dialog-open'),
      };
    })()`,
  );
}

async function menuLayoutInfo(cdp: CdpClient, sessionId: string): Promise<MenuLayoutInfo | null> {
  return tryEvaluate<MenuLayoutInfo>(
    cdp,
    sessionId,
    `(() => {
      const rect = (sel) => {
        const e = document.querySelector(sel);
        if (!e) return null;
        const r = e.getBoundingClientRect();
        return { top: r.top, left: r.left, width: r.width, height: r.height, w: r.width, h: r.height, bottom: r.bottom, right: r.right };
      };
      const targets = [...document.querySelectorAll('button, a[href], summary, input[type=range]')]
        .filter((e) => {
          if (e.closest('dialog') || e.closest('[hidden]')) return false;
          const r = e.getBoundingClientRect();
          const cs = getComputedStyle(e);
          return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none';
        })
        .map((e) => {
          const r = e.getBoundingClientRect();
          return { id: e.id || e.tagName, w: r.width, h: r.height };
        });
      const small = targets.filter((t) => t.w < 44 || t.h < 44);
      return {
        sw: document.documentElement.scrollWidth,
        cw: document.documentElement.clientWidth,
        vw: window.innerWidth,
        vh: window.innerHeight,
        gear: rect('#menu-settings-btn'),
        duel: rect('#menu-duel-link'),
        quick: rect('#menu-quick-card'),
        summary: rect('#menu-more summary'),
        privacy: rect('#menu-privacy-btn'),
        minW: targets.length ? Math.min(...targets.map((t) => t.w)) : 0,
        minH: targets.length ? Math.min(...targets.map((t) => t.h)) : 0,
        smallTargets: small.map((t) => t.id + ':' + Math.round(t.w) + 'x' + Math.round(t.h)),
      };
    })()`,
  );
}

interface PausePrefsInfo {
  visible: boolean;
  quality: { auto: boolean; high: boolean; medium: boolean; low: boolean };
  motion: { auto: boolean; reduce: boolean; full: boolean };
  shake: { off: boolean; low: boolean; full: boolean };
  volume: string;
  valueText: string;
  valueAttr: string;
  muteText: string;
  muteLabel: string;
  mutePressed: boolean;
  casualHidden: boolean;
  keyboardText: string;
  menuLink: { visible: boolean; href: string | null; text: string; h: number; w: number; focusable: boolean };
  storage: Record<string, string | null> | null;
}

const PAUSE_PREFS_EXPR = `(() => {
  const q = (id) => document.getElementById(id);
  const pressed = (id) => { const e = q(id); return !!e && e.getAttribute('aria-pressed') === 'true'; };
  const range = q('sound-range');
  const val = q('sound-val');
  const mute = q('sound-mute-btn');
  const overlay = q('duel-pause');
  const casual = q('setting-casual');
  const kb = document.querySelector('#pause-controls .help-keyboard');
  const link = q('duel-pause-menu-link');
  const lr = link ? link.getBoundingClientRect() : null;
  let storage = null;
  try {
    storage = {};
    for (const k of ['quality', 'motion', 'shake', 'sound', 'mute']) storage['galetide.duel.' + k + '.v1'] = localStorage.getItem('galetide.duel.' + k + '.v1');
  } catch { storage = null; }
  return {
    visible: !!overlay && !overlay.hidden && getComputedStyle(overlay).display !== 'none',
    quality: { auto: pressed('quality-auto'), high: pressed('quality-high'), medium: pressed('quality-medium'), low: pressed('quality-low') },
    motion: { auto: pressed('motion-auto'), reduce: pressed('motion-reduce'), full: pressed('motion-full') },
    shake: { off: pressed('shake-off'), low: pressed('shake-low'), full: pressed('shake-full') },
    volume: range instanceof HTMLInputElement ? range.value : '',
    valueText: val ? val.textContent || '' : '',
    valueAttr: range ? range.getAttribute('aria-valuetext') || '' : '',
    muteText: mute ? mute.textContent || '' : '',
    muteLabel: mute ? mute.getAttribute('aria-label') || '' : '',
    mutePressed: pressed('sound-mute-btn'),
    casualHidden: !casual || casual.hidden || getComputedStyle(casual).display === 'none',
    keyboardText: kb ? kb.textContent || '' : '',
    menuLink: {
      visible: !!link && !!lr && lr.width >= 44 && lr.height >= 44 && !!overlay && !overlay.hidden,
      href: link ? link.getAttribute('href') : null,
      text: link ? (link.textContent || '').trim() : '',
      h: lr ? lr.height : 0,
      w: lr ? lr.width : 0,
      focusable: !!link && link.tabIndex >= 0,
    },
    storage,
  };
})()`;

async function readPausePrefs(cdp: CdpClient, sessionId: string): Promise<PausePrefsInfo | null> {
  return tryEvaluate<PausePrefsInfo>(cdp, sessionId, PAUSE_PREFS_EXPR);
}

async function waitSoloPathRacing(cdp: CdpClient, sessionId: string, path: string, timeoutMs = 18000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await tryEvaluate<boolean>(
      cdp,
      sessionId,
      `location.pathname === ${JSON.stringify(path)} && !!window.__galetideDebug && window.__galetideDebug.snapshot().phase === 'racing'`,
    );
    if (ready) return true;
    await delay(150);
  }
  return false;
}

async function waitMenuPath(cdp: CdpClient, sessionId: string, timeoutMs = 10000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await tryEvaluate<boolean>(
      cdp,
      sessionId,
      "location.pathname === '/' && document.readyState === 'complete' && !!document.getElementById('menu-settings-btn')",
    );
    if (ready) return true;
    await delay(100);
  }
  return false;
}

async function runMenuDesktopScenario(
  cdp: CdpClient,
  sessionId: string,
  check: (name: string, ok: boolean, detail?: string) => void,
): Promise<void> {
  check('menu: page ready', await menuWaitReady(cdp, sessionId));
  const bootWrites = await tryEvaluate<Array<[string, string]>>(cdp, sessionId, "Array.isArray(window.__menuBootWrites) ? window.__menuBootWrites : null");
  check('menu: no storage writes during boot', Array.isArray(bootWrites) && bootWrites.length === 0, JSON.stringify(bootWrites));
  const info = await tryEvaluate<{
    path: string; title: string; canonical: string | null; refresh: boolean; h1: string;
    duelHref: string | null; quickTag: string; quickHref: string | null; quickDisabled: string | null;
    detailsOpen: boolean; runHref: string | null; runVisible: boolean; gearLabel: string | null;
    gearHaspopup: string | null; gearControls: string | null; manifestHref: string | null;
    appleHref: string | null; theme: string | null; viewportFit: boolean; favicon: boolean; footer: string;
  }>(
    cdp,
    sessionId,
    `(() => {
      const q = (sel) => document.querySelector(sel);
      const duel = q('#menu-duel-link');
      const quick = q('#menu-quick-card');
      const run = q('#menu-run-link');
      const gear = q('#menu-settings-btn');
      const details = q('#menu-more');
      const rr = run ? run.getBoundingClientRect() : null;
      return {
        path: location.pathname,
        title: document.title,
        canonical: q('link[rel="canonical"]') ? q('link[rel="canonical"]').getAttribute('href') : null,
        refresh: !!q('meta[http-equiv="refresh"]'),
        h1: q('h1') ? q('h1').textContent : '',
        duelHref: duel ? duel.getAttribute('href') : null,
        quickTag: quick ? quick.tagName : '',
        quickHref: quick ? quick.getAttribute('href') : null,
        quickDisabled: quick ? quick.getAttribute('aria-disabled') : null,
        detailsOpen: !!details && details.open === true,
        runHref: run ? run.getAttribute('href') : null,
        runVisible: !!rr && rr.width > 0 && rr.height > 0,
        gearLabel: gear ? gear.getAttribute('aria-label') : null,
        gearHaspopup: gear ? gear.getAttribute('aria-haspopup') : null,
        gearControls: gear ? gear.getAttribute('aria-controls') : null,
        manifestHref: q('link[rel="manifest"]') ? q('link[rel="manifest"]').getAttribute('href') : null,
        appleHref: q('link[rel="apple-touch-icon"]') ? q('link[rel="apple-touch-icon"]').getAttribute('href') : null,
        theme: q('meta[name="theme-color"]') ? q('meta[name="theme-color"]').getAttribute('content') : null,
        viewportFit: !!q('meta[name="viewport"]') && (q('meta[name="viewport"]').getAttribute('content') || '').includes('viewport-fit=cover'),
        favicon: !!q('link[rel="icon"]'),
        footer: q('.menu-footer') ? q('.menu-footer').textContent : '',
      };
    })()`,
  );
  check('menu: stays on / with menu title/h1/canonical', !!info && info.path === '/' && info.title === 'GALETIDE — Main Menu' && info.h1 === 'Choose your seas.' && info.canonical === '/' && !info.refresh, JSON.stringify(info));
  check('menu: PWA head preserved (manifest/apple/theme/favicon)', !!info && info.manifestHref === '/manifest.webmanifest' && info.appleHref === '/icons/apple-touch-icon-180.png' && info.theme === '#0a1219' && info.viewportFit && info.favicon, JSON.stringify(info));
  check('menu: Duel card link /duel', !!info && info.duelHref === '/duel');
  check('menu: Quick Match card links to /quick', !!info && info.quickTag === 'A' && info.quickHref === '/quick' && info.quickDisabled === null, JSON.stringify(info));
  check('menu: More ways closed by default; Storm Run hidden', !!info && info.detailsOpen === false && info.runHref === '/run' && info.runVisible === false, JSON.stringify(info));
  check('menu: gear attrs + footer trust copy', !!info && info.gearLabel === 'Settings' && info.gearHaspopup === 'dialog' && info.gearControls === 'menu-settings' && info.footer.includes('No accounts · No ads · No tracking') && info.footer.includes('Privacy'), JSON.stringify(info));
  const menuQuick = await tryEvaluate<{ href: string | null; text: string; hasQuickBundle: boolean; quickTokenCount: number }>(
    cdp,
    sessionId,
    "(() => { const q = document.getElementById('menu-quick-card'); const html = document.documentElement.outerHTML; return { href: q ? q.getAttribute('href') : null, text: q ? (q.textContent || '').trim() : '', hasQuickBundle: /quickMain|quick\\.html|assets\\/quick/.test(html), quickTokenCount: (html.match(/\\/quick\\b/g) || []).length }; })()",
  );
  check(
    'menu: built HTML exposes Quick Match link /quick without quick bundles',
    !!menuQuick && menuQuick.href === '/quick' && menuQuick.text.includes('PLAY QUICK MATCH') && !menuQuick.hasQuickBundle && menuQuick.quickTokenCount === 1,
    JSON.stringify(menuQuick),
  );

  // OS reduced motion preference toggles dataset and disables transitions.
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }, sessionId, 5000);
  let osReduce: { matches: boolean; motion: string; dur: string; anim: string } | null = null;
  for (let i = 0; i < 20; i++) {
    await delay(50);
    osReduce = await tryEvaluate<{ matches: boolean; motion: string; dur: string; anim: string }>(
      cdp,
      sessionId,
      "(() => { const c = getComputedStyle(document.getElementById('menu-duel-link')); return { matches: window.matchMedia('(prefers-reduced-motion: reduce)').matches, motion: document.documentElement.dataset.motion || '', dur: c.transitionDuration, anim: c.animationName }; })()",
    );
    if (osReduce && osReduce.motion === 'reduce') break;
  }
  check('menu motion: OS prefers-reduced-motion disables transitions/animations', !!osReduce && osReduce.matches && osReduce.motion === 'reduce' && /^0s(?:, 0s)*$/.test(osReduce.dur) && osReduce.anim === 'none', JSON.stringify(osReduce));
  await cdp.send('Emulation.setEmulatedMedia', { features: [] }, sessionId, 5000);
  let osClear: { matches: boolean; motion: string } | null = null;
  for (let i = 0; i < 20; i++) {
    await delay(50);
    osClear = await tryEvaluate<{ matches: boolean; motion: string }>(
      cdp,
      sessionId,
      "({ matches: window.matchMedia('(prefers-reduced-motion: reduce)').matches, motion: document.documentElement.dataset.motion || '' })",
    );
    if (osClear && !osClear.matches && osClear.motion !== 'reduce') break;
  }
  check('menu motion: clearing OS reduce restores auto motion', !!osClear && !osClear.matches && osClear.motion !== 'reduce', JSON.stringify(osClear));

  // Quick card is a real keyboard-focusable link.
  const quickFocus = await tryEvaluate<{ tag: string; href: string | null; tabIndex: number; focused: boolean }>(
    cdp,
    sessionId,
    "(() => { const q = document.getElementById('menu-quick-card'); if (!q) return null; q.focus(); return { tag: q.tagName, href: q.getAttribute('href'), tabIndex: q.tabIndex, focused: document.activeElement === q }; })()",
  );
  check('menu: Quick Match card is a keyboard-focusable link', !!quickFocus && quickFocus.tag === 'A' && quickFocus.href === '/quick' && quickFocus.tabIndex === 0 && quickFocus.focused, JSON.stringify(quickFocus));
  const probeQuickClick = "(() => { window.__q2QuickClick = null; window.addEventListener('click', (e) => { const t = e.target && e.target.closest ? e.target.closest('#menu-quick-card') : null; if (!t) return; window.__q2QuickClick = { href: t.getAttribute('href'), preventedBefore: e.defaultPrevented, trusted: e.isTrusted }; e.preventDefault(); }, { once: true }); })()";
  await evaluate(cdp, sessionId, probeQuickClick);
  await clickElement(cdp, sessionId, '#menu-quick-card');
  await delay(40);
  const quickClick = await tryEvaluate<{ href: string; preventedBefore: boolean; trusted: boolean } | null>(cdp, sessionId, 'window.__q2QuickClick');
  check('menu: real click on Quick Match card reaches /quick link unhooked by app', !!quickClick && quickClick.href === '/quick' && !quickClick.preventedBefore && quickClick.trusted, JSON.stringify(quickClick));
  await evaluate(cdp, sessionId, "document.getElementById('menu-quick-card').focus()");
  await evaluate(cdp, sessionId, probeQuickClick);
  await keyboardDownUp(cdp, sessionId, 'Enter', 'Enter', 13);
  await delay(40);
  const quickEnter = await tryEvaluate<{ href: string; preventedBefore: boolean; trusted: boolean } | null>(cdp, sessionId, 'window.__q2QuickClick');
  check('menu: Enter on focused Quick Match card activates /quick link', !!quickEnter && quickEnter.href === '/quick' && !quickEnter.preventedBefore && quickEnter.trusted, JSON.stringify(quickEnter));
  check('menu: Quick Match link probes kept menu on /', (await tryEvaluate<boolean>(cdp, sessionId, "location.pathname === '/'")) === true);
  await evaluate(cdp, sessionId, "document.getElementById('menu-quick-card').blur()");

  // Native details toggles.
  await clickElement(cdp, sessionId, '#menu-more summary');
  await delay(60);
  const moreOpen = await tryEvaluate<{ open: boolean; visible: boolean }>(cdp, sessionId, "(() => { const d=document.getElementById('menu-more'); const a=document.getElementById('menu-run-link'); const r=a?a.getBoundingClientRect():null; return { open: d.open === true, visible: !!r && r.width>0 && r.height>0 }; })()");
  check('menu: More ways opens via click and reveals /run', !!moreOpen && moreOpen.open === true && moreOpen.visible === true, JSON.stringify(moreOpen));
  await clickElement(cdp, sessionId, '#menu-more summary');
  await delay(60);
  const moreClosed = await tryEvaluate<boolean>(cdp, sessionId, "document.getElementById('menu-more').open === false");
  check('menu: More ways closes again', moreClosed === true);
  await evaluate(cdp, sessionId, "document.querySelector('#menu-more summary').focus()");
  await keyboardDownUp(cdp, sessionId, 'Enter', 'Enter', 13);
  await delay(60);
  const moreKeyOpen = await tryEvaluate<{ open: boolean; focused: boolean }>(cdp, sessionId, "(() => { const s = document.querySelector('#menu-more summary'); const d = document.getElementById('menu-more'); return { open: d.open === true, focused: document.activeElement === s }; })()");
  await keyboardDownUp(cdp, sessionId, 'Space', ' ', 32);
  await delay(60);
  const moreKeyClosed = await tryEvaluate<{ open: boolean; focused: boolean }>(cdp, sessionId, "(() => { const s = document.querySelector('#menu-more summary'); const d = document.getElementById('menu-more'); return { open: d.open === true, focused: document.activeElement === s }; })()");
  check('menu: More ways Enter/Space keyboard toggle keeps focus', !!moreKeyOpen && moreKeyOpen.open && moreKeyOpen.focused && !!moreKeyClosed && !moreKeyClosed.open && moreKeyClosed.focused, JSON.stringify({ open: moreKeyOpen, closed: moreKeyClosed }));

  // Gear opens native modal dialog; focus enters and stays trapped.
  await clickElement(cdp, sessionId, '#menu-settings-btn');
  await delay(100);
  const opened = await menuReadSettings(cdp, sessionId);
  check(
    'menu dialog: opens modal, focus inside, scroll locked',
    !!opened && opened.open && opened.modal && opened.activeInDialog && opened.activeId === 'menu-settings-close' && opened.lock,
    JSON.stringify(opened),
  );
  const trap: Array<{ id: string; inDialog: boolean }> = [];
  for (let i = 0; i < 14; i++) {
    await pressTab(cdp, sessionId);
    const st = await tryEvaluate<{ id: string; inDialog: boolean }>(cdp, sessionId, "(() => { const d=document.getElementById('menu-settings'); const a=document.activeElement; return { id: a && a.id ? a.id : '', inDialog: !!d && !!a && d.contains(a) }; })()");
    if (st) trap.push(st);
  }
  for (let i = 0; i < 4; i++) {
    await pressTab(cdp, sessionId, true);
    const st = await tryEvaluate<{ id: string; inDialog: boolean }>(cdp, sessionId, "(() => { const d=document.getElementById('menu-settings'); const a=document.activeElement; return { id: a && a.id ? a.id : '', inDialog: !!d && !!a && d.contains(a) }; })()");
    if (st) trap.push(st);
  }
  check('menu dialog: Tab/Shift+Tab trapped inside', trap.length === 18 && trap.every((t) => t.inDialog) && new Set(trap.map((t) => t.id)).size >= 3, JSON.stringify(trap));
  await evaluate(cdp, sessionId, "document.activeElement instanceof HTMLElement && document.activeElement.blur()");
  await pressTab(cdp, sessionId);
  const recovered = await tryEvaluate<{ id: string; inDialog: boolean }>(cdp, sessionId, "(() => { const d=document.getElementById('menu-settings'); const a=document.activeElement; return { id: a && a.id ? a.id : '', inDialog: !!d && !!a && d.contains(a) }; })()");
  check('menu dialog: Tab from blurred/outside focus wraps back inside', !!recovered && recovered.inDialog && recovered.id === 'menu-settings-close', JSON.stringify(recovered));

  const initial = await menuReadSettings(cdp, sessionId);
  check(
    'menu settings: defaults + section order + no Casual',
    !!initial &&
      initial.quality.auto && !initial.quality.high && !initial.quality.medium && !initial.quality.low &&
      initial.motion.auto && !initial.motion.reduce && !initial.motion.full &&
      initial.shake.full && !initial.shake.off && !initial.shake.low &&
      initial.volume === '55' && initial.valueText === '55' && initial.valueAttr === '55' && initial.muteText === 'MUTE' && !initial.mutePressed &&
      !initial.hasCasual &&
      initial.sectionOrder.join(',') === 'menu-sound-title,menu-display-title,menu-controls-title,menu-privacy-title',
    JSON.stringify(initial),
  );

  // Spy writes: only changed key is written; clicking selected value is a no-op.
  await evaluate(
    cdp,
    sessionId,
    `(() => {
      window.__menuWrites = [];
      if (!window.__menuOrigSetItem) window.__menuOrigSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) { window.__menuWrites.push([String(k), String(v)]); return window.__menuOrigSetItem.call(this, k, v); };
    })()`,
  );
  await clickElement(cdp, sessionId, '#menu-motion-reduce');
  await delay(50);
  let st = await menuReadSettings(cdp, sessionId);
  check('menu settings: motion writes encoded key only', !!st && st.motion.reduce && !st.motion.auto && st.writes.length === 1 && st.writes[0]?.[0] === 'galetide.duel.motion.v1' && st.writes[0]?.[1] === '1', JSON.stringify(st?.writes));
  await clickElement(cdp, sessionId, '#menu-motion-reduce');
  await delay(50);
  st = await menuReadSettings(cdp, sessionId);
  check('menu settings: clicking selected value does not rewrite', !!st && st.writes.length === 1, JSON.stringify(st?.writes));

  await clickElement(cdp, sessionId, '#menu-shake-low');
  await delay(50);
  st = await menuReadSettings(cdp, sessionId);
  check('menu settings: shake low writes 50', !!st && st.shake.low && st.writes.length === 2 && st.writes[1]?.[0] === 'galetide.duel.shake.v1' && st.writes[1]?.[1] === '50', JSON.stringify(st?.writes));

  await clickElement(cdp, sessionId, '#menu-quality-medium');
  await delay(50);
  st = await menuReadSettings(cdp, sessionId);
  check('menu settings: quality medium writes medium', !!st && st.quality.medium && st.writes.length === 3 && st.writes[2]?.[0] === 'galetide.duel.quality.v1' && st.writes[2]?.[1] === 'medium', JSON.stringify(st?.writes));

  await evaluate(cdp, sessionId, "(() => { const r = document.getElementById('menu-sound-range'); r.value = '80'; r.dispatchEvent(new Event('input', { bubbles: true })); })()");
  await delay(50);
  st = await menuReadSettings(cdp, sessionId);
  check('menu settings: volume 80 writes sound key + value', !!st && st.volume === '80' && st.valueText === '80' && st.writes.length === 4 && st.writes[3]?.[0] === 'galetide.duel.sound.v1' && st.writes[3]?.[1] === '80', JSON.stringify({ writes: st?.writes, value: st?.valueText }));

  await clickElement(cdp, sessionId, '#menu-sound-mute');
  await delay(50);
  st = await menuReadSettings(cdp, sessionId);
  check('menu settings: mute writes 1 + UNMUTE/MUTED state + range valuetext', !!st && st.mutePressed && st.muteText === 'UNMUTE' && st.muteLabel === 'Unmute sound' && st.valueText === 'MUTED' && st.valueAttr.includes('Muted') && st.valueAttr.includes('80') && st.writes.length === 5 && st.writes[4]?.[0] === 'galetide.duel.mute.v1' && st.writes[4]?.[1] === '1', JSON.stringify({ writes: st?.writes, value: st?.valueText, attr: st?.valueAttr, text: st?.muteText, label: st?.muteLabel }));

  await evaluate(cdp, sessionId, "(() => { const r = document.getElementById('menu-sound-range'); r.value = '85'; r.dispatchEvent(new Event('input', { bubbles: true })); })()");
  await delay(50);
  st = await menuReadSettings(cdp, sessionId);
  check('menu settings: slider while muted stores volume, keeps MUTED label', !!st && st.volume === '85' && st.valueText === 'MUTED' && st.valueAttr.includes('Muted') && st.valueAttr.includes('85') && st.mutePressed && st.writes.length === 6 && st.writes[5]?.[1] === '85', JSON.stringify({ writes: st?.writes, value: st?.valueText, attr: st?.valueAttr }));

  await clickElement(cdp, sessionId, '#menu-sound-mute');
  await delay(50);
  st = await menuReadSettings(cdp, sessionId);
  check(
    'menu settings: unmute writes 0 + restores volume label',
    !!st &&
      !st.mutePressed && st.muteText === 'MUTE' && st.muteLabel === 'Mute sound' && st.valueText === '85' && st.valueAttr === '85' && st.writes.length === 7 && st.writes[6]?.[1] === '0' &&
      st.storage?.['galetide.duel.quality.v1'] === 'medium' &&
      st.storage?.['galetide.duel.motion.v1'] === '1' &&
      st.storage?.['galetide.duel.shake.v1'] === '50' &&
      st.storage?.['galetide.duel.sound.v1'] === '85' &&
      st.storage?.['galetide.duel.mute.v1'] === '0' &&
      st.storage?.['galetide.duel.casual.v1'] === null &&
      st.storage?.['galetide.duel.onboarded.v1'] === null,
    JSON.stringify({ writes: st?.writes, storage: st?.storage }),
  );

  // Close via Done returns focus to gear.
  await clickElement(cdp, sessionId, '#menu-settings-done');
  await delay(80);
  const closed = await tryEvaluate<{ open: boolean; active: string; lock: boolean; focusables: number }>(cdp, sessionId, "(() => { const d=document.getElementById('menu-settings'); return { open: d.open === true, active: document.activeElement ? document.activeElement.id : '', lock: document.documentElement.classList.contains('menu-dialog-open'), focusables: document.querySelectorAll('a[href],button:not([disabled]),summary,input:not([disabled])').length }; })()");
  check('menu dialog: Done closes, unlocks scroll, returns focus to gear', !!closed && !closed.open && closed.active === 'menu-settings-btn' && !closed.lock, JSON.stringify(closed));

  // Reload restores persisted settings and More ways stays closed.
  check('menu: reload ready', await menuReload(cdp, sessionId));
  const moreAfterReload = await tryEvaluate<boolean>(cdp, sessionId, "document.getElementById('menu-more').open === false");
  check('menu: More ways remains closed after reload', moreAfterReload === true);
  await clickElement(cdp, sessionId, '#menu-settings-btn');
  await delay(80);
  const afterReload = await menuReadSettings(cdp, sessionId);
  check(
    'menu settings: reload restores saved values',
    !!afterReload &&
      afterReload.open &&
      afterReload.quality.medium && !afterReload.quality.auto &&
      afterReload.motion.reduce && !afterReload.motion.auto &&
      afterReload.shake.low && !afterReload.shake.full &&
      afterReload.volume === '85' && afterReload.valueText === '85' && afterReload.muteText === 'MUTE' && !afterReload.mutePressed,
    JSON.stringify(afterReload),
  );
  const storedReduce = await tryEvaluate<{ motion: string; dur: string; anim: string; matches: boolean }>(
    cdp,
    sessionId,
    "(() => { const c = getComputedStyle(document.getElementById('menu-duel-link')); return { motion: document.documentElement.dataset.motion || '', dur: c.transitionDuration, anim: c.animationName, matches: window.matchMedia('(prefers-reduced-motion: reduce)').matches }; })()",
  );
  check('menu motion: stored REDUCE disables transitions/animations', !!storedReduce && storedReduce.motion === 'reduce' && /^0s(?:, 0s)*$/.test(storedReduce.dur) && storedReduce.anim === 'none' && !storedReduce.matches, JSON.stringify(storedReduce));
  await menuPressEscape(cdp, sessionId);
  const afterEsc = await tryEvaluate<{ open: boolean; active: string; lock: boolean }>(cdp, sessionId, "(() => { const d=document.getElementById('menu-settings'); return { open: d.open === true, active: document.activeElement ? document.activeElement.id : '', lock: document.documentElement.classList.contains('menu-dialog-open') }; })()");
  check('menu dialog: Escape closes and returns focus to gear', !!afterEsc && !afterEsc.open && afterEsc.active === 'menu-settings-btn' && !afterEsc.lock, JSON.stringify(afterEsc));

  // Footer Privacy opens dialog focused on Privacy heading; Escape returns to opener.
  await clickElement(cdp, sessionId, '#menu-privacy-btn');
  await delay(80);
  const privacyOpen = await menuReadSettings(cdp, sessionId);
  check('menu dialog: Privacy opener focuses privacy section', !!privacyOpen && privacyOpen.open && privacyOpen.activeId === 'menu-privacy-title' && privacyOpen.activeInDialog, JSON.stringify({ open: privacyOpen?.open, active: privacyOpen?.activeId }));
  await menuPressEscape(cdp, sessionId);
  const privacyClosed = await tryEvaluate<{ active: string; open: boolean }>(cdp, sessionId, "(() => { const d=document.getElementById('menu-settings'); return { active: document.activeElement ? document.activeElement.id : '', open: d.open === true }; })()");
  check('menu dialog: Escape from Privacy returns focus to footer button', !!privacyClosed && !privacyClosed.open && privacyClosed.active === 'menu-privacy-btn', JSON.stringify(privacyClosed));

  // Backdrop click closes; click inside panel does not.
  await clickElement(cdp, sessionId, '#menu-settings-btn');
  await delay(80);
  await clickElement(cdp, sessionId, '#menu-sound-title');
  await delay(50);
  const inside = await tryEvaluate<boolean>(cdp, sessionId, "document.getElementById('menu-settings').open === true");
  check('menu dialog: click inside panel keeps it open', inside === true);
  const dragFrom = await elementPoint(cdp, sessionId, '#menu-sound-title');
  if (dragFrom) {
    await dispatchMouseMove(cdp, sessionId, dragFrom);
    await dispatchMouse(cdp, sessionId, 'mousePressed', dragFrom);
    await dispatchMouseMove(cdp, sessionId, { x: 4, y: 4 });
    await dispatchMouse(cdp, sessionId, 'mouseReleased', { x: 4, y: 4 });
    await delay(60);
  }
  const afterDrag = await tryEvaluate<boolean>(cdp, sessionId, "document.getElementById('menu-settings').open === true");
  check('menu dialog: drag from inside ending on backdrop does not close', !!dragFrom && afterDrag === true);
  await dispatchMouseMove(cdp, sessionId, { x: 4, y: 4 });
  await dispatchMouse(cdp, sessionId, 'mousePressed', { x: 4, y: 4 });
  await delay(30);
  await dispatchMouse(cdp, sessionId, 'mouseReleased', { x: 4, y: 4 });
  await delay(80);
  const backdrop = await tryEvaluate<{ open: boolean; active: string }>(cdp, sessionId, "(() => { const d=document.getElementById('menu-settings'); return { open: d.open === true, active: document.activeElement ? document.activeElement.id : '' }; })()");
  check('menu dialog: backdrop click closes and restores focus', !!backdrop && !backdrop.open && backdrop.active === 'menu-settings-btn', JSON.stringify(backdrop));

  // Viewport matrix: menu layout, targets, dialog sheet/modal + scrollable Done.
  const viewports: Array<[number, number]> = [[1280, 800], [844, 390], [568, 320], [640, 280], [390, 844]];
  for (const [vw, vh] of viewports) {
    const landscape = vw >= vh;
    await cdp.send(
      'Emulation.setDeviceMetricsOverride',
      { width: vw, height: vh, deviceScaleFactor: 1, mobile: false, screenWidth: vw, screenHeight: vh, screenOrientation: { type: landscape ? 'landscapePrimary' : 'portraitPrimary', angle: landscape ? 90 : 0 } },
      sessionId,
      5000,
    );
    await delay(120);
    const layout = await menuLayoutInfo(cdp, sessionId);
    const twoCol = vw > 720;
    const layoutOk =
      !!layout &&
      layout.sw <= layout.cw + 1 &&
      layout.vw === vw &&
      layout.vh === vh &&
      layout.minW >= 44 &&
      layout.minH >= 44 &&
      layout.gear.w >= 44 &&
      layout.gear.h >= 44 &&
      layout.summary.h >= 44 &&
      layout.privacy.h >= 44 &&
      layout.privacy.w >= 44 &&
      (twoCol
        ? Math.abs(layout.duel.top - layout.quick.top) < 2
        : layout.quick.top >= layout.duel.bottom - 1 && Math.abs(layout.quick.left - layout.duel.left) < 2);
    check(`menu viewport ${vw}x${vh}: no overflow, targets >= 44, ${twoCol ? '2 cols' : '1 col'}`, layoutOk, JSON.stringify(layout));

    await evaluate(cdp, sessionId, "document.getElementById('menu-settings-btn').click()");
    await delay(100);
    const geom = await menuDialogGeom(cdp, sessionId);
    const fits =
      !!geom &&
      geom.open &&
      geom.sw <= geom.cw + 1 &&
      geom.left >= -1 &&
      geom.right <= geom.vw + 1 &&
      geom.top >= -1 &&
      geom.bottom <= geom.vh + 1 &&
      geom.doneVisible &&
      geom.doneHit;
    const sheetOk = twoCol ? geom !== null && geom.width <= 560 + 1 : geom !== null && geom.radiusTop >= 8 && Math.abs(geom.bottom - geom.vh) <= 2 && Math.abs(geom.width - geom.vw) <= 2;
    check(`menu dialog ${vw}x${vh}: fits viewport, Done reachable, ${twoCol ? 'modal' : 'bottom sheet'}`, fits && sheetOk, JSON.stringify(geom));
    await evaluate(cdp, sessionId, "document.getElementById('menu-settings').close()");
    await delay(60);
  }
  await cdp.send(
    'Emulation.setDeviceMetricsOverride',
    { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false, screenWidth: 1280, screenHeight: 720, screenOrientation: { type: 'landscapePrimary', angle: 90 } },
    sessionId,
    5000,
  );
  await delay(100);

  // Persist mute ON through the menu UI so solo Pause round-trips all five settings.
  await clickElement(cdp, sessionId, '#menu-settings-btn');
  await delay(80);
  await clickElement(cdp, sessionId, '#menu-sound-mute');
  await delay(60);
  const mutedForSolo = await menuReadSettings(cdp, sessionId);
  check('menu settings: mute ON before solo roundtrip', !!mutedForSolo && mutedForSolo.mutePressed && mutedForSolo.muteText === 'UNMUTE' && mutedForSolo.muteLabel === 'Unmute sound' && mutedForSolo.storage?.['galetide.duel.mute.v1'] === '1', JSON.stringify({ mute: mutedForSolo?.muteText, label: mutedForSolo?.muteLabel, stored: mutedForSolo?.storage?.['galetide.duel.mute.v1'] }));
  await clickElement(cdp, sessionId, '#menu-settings-done');
  await delay(60);

  // Solo Pause MAIN MENU link + menu settings roundtrip: real game pause -> values match -> click returns to menu.
  await evaluate(cdp, sessionId, `location.href = '/duel?debug=1&desktop=1&seed=${SEED}'`);
  let racing = false;
  for (let i = 0; i < 120; i++) {
    racing = (await tryEvaluate<boolean>(cdp, sessionId, "location.pathname === '/duel' && !!window.__galetideDebug && window.__galetideDebug.snapshot().phase === 'racing'")) ?? false;
    if (racing) break;
    await delay(150);
  }
  check('solo MAIN MENU: /duel reaches racing', racing);
  if (racing) {
    await dispatchKey(cdp, sessionId, 'keyDown', 'Escape', 'Escape', 27);
    await dispatchKey(cdp, sessionId, 'keyUp', 'Escape', 'Escape', 27);
    await delay(120);
    const soloPrefs = await readPausePrefs(cdp, sessionId);
    check(
      'solo Pause: menu settings roundtrip (quality/motion/shake/sound/mute)',
      !!soloPrefs &&
        soloPrefs.visible &&
        soloPrefs.quality.medium && !soloPrefs.quality.high &&
        soloPrefs.motion.reduce && soloPrefs.shake.low &&
        soloPrefs.volume === '85' && soloPrefs.valueText === 'MUTED' &&
        soloPrefs.mutePressed && soloPrefs.muteText === 'UNMUTE' &&
        soloPrefs.storage?.['galetide.duel.quality.v1'] === 'medium' &&
        soloPrefs.storage?.['galetide.duel.motion.v1'] === '1' &&
        soloPrefs.storage?.['galetide.duel.shake.v1'] === '50' &&
        soloPrefs.storage?.['galetide.duel.sound.v1'] === '85' &&
        soloPrefs.storage?.['galetide.duel.mute.v1'] === '1',
      JSON.stringify(soloPrefs),
    );
    check(
      'MN2 Pause: mute aria-label + valuetext + F keyboard copy match menu',
      !!soloPrefs &&
        soloPrefs.muteLabel === 'Unmute sound' &&
        soloPrefs.valueAttr === 'Muted, volume 85' &&
        soloPrefs.keyboardText.includes('SPACE / F / click') &&
        soloPrefs.keyboardText.includes('hold 0.45s, release — double-shot') &&
        !soloPrefs.keyboardText.includes('SPACE / click') &&
        soloPrefs.menuLink.visible && soloPrefs.menuLink.focusable && soloPrefs.menuLink.href === '/' && soloPrefs.menuLink.text === 'MAIN MENU',
      JSON.stringify({ label: soloPrefs?.muteLabel, attr: soloPrefs?.valueAttr, kb: soloPrefs?.keyboardText.slice(0, 180), link: soloPrefs?.menuLink }),
    );
    await clickElement(cdp, sessionId, '#sound-mute-btn');
    await delay(80);
    const duetUnmuted = await readPausePrefs(cdp, sessionId);
    check(
      'MN2 Pause: unmute updates aria-label + range valuetext',
      !!duetUnmuted &&
        !duetUnmuted.mutePressed && duetUnmuted.muteText === 'MUTE' && duetUnmuted.muteLabel === 'Mute sound' &&
        duetUnmuted.valueText === '85' && duetUnmuted.valueAttr === '85' &&
        duetUnmuted.storage?.['galetide.duel.mute.v1'] === '0',
      JSON.stringify({ pressed: duetUnmuted?.mutePressed, text: duetUnmuted?.muteText, label: duetUnmuted?.muteLabel, val: duetUnmuted?.valueText, attr: duetUnmuted?.valueAttr, stored: duetUnmuted?.storage?.['galetide.duel.mute.v1'] }),
    );
    await clickElement(cdp, sessionId, '#sound-mute-btn');
    await delay(80);
    const duelMutedAgain = await readPausePrefs(cdp, sessionId);
    check(
      'MN2 Pause: re-mute restores aria-label + valuetext',
      !!duelMutedAgain &&
        duelMutedAgain.mutePressed && duelMutedAgain.muteText === 'UNMUTE' && duelMutedAgain.muteLabel === 'Unmute sound' &&
        duelMutedAgain.valueText === 'MUTED' && duelMutedAgain.valueAttr === 'Muted, volume 85' &&
        duelMutedAgain.storage?.['galetide.duel.mute.v1'] === '1',
      JSON.stringify({ label: duelMutedAgain?.muteLabel, attr: duelMutedAgain?.valueAttr, stored: duelMutedAgain?.storage?.['galetide.duel.mute.v1'] }),
    );
    const pauseLink = await tryEvaluate<{ visible: boolean; href: string | null; text: string; h: number; resultDom: boolean }>(
      cdp,
      sessionId,
      `(() => {
        const panel = document.getElementById('duel-pause');
        const a = panel ? panel.querySelector('a[href="/"]') : null;
        const r = a ? a.getBoundingClientRect() : null;
        const rr = document.querySelector('#duel-result a[href="/"]');
        return { visible: !!a && !!r && r.width >= 44 && r.height >= 44 && panel.hidden === false, href: a ? a.getAttribute('href') : null, text: a ? a.textContent || '' : '', h: r ? r.height : 0, resultDom: !!rr && (rr.textContent || '') === 'MAIN MENU' && parseFloat(getComputedStyle(rr).minHeight || '0') >= 44 };
      })()`,
    );
    check('solo MAIN MENU: Pause link visible >= 44 + Result DOM present', !!pauseLink && pauseLink.visible && pauseLink.href === '/' && pauseLink.text === 'MAIN MENU' && pauseLink.resultDom, JSON.stringify(pauseLink));
    // Panel content settles a frame or two after opening; wait for the link rect to hold still before clicking.
    let prevRect = '';
    let stable = 0;
    for (let i = 0; i < 20; i++) {
      const r = (await tryEvaluate<string>(cdp, sessionId, "(() => { const b=document.getElementById('duel-pause-menu-link').getBoundingClientRect(); return b.left+','+b.top+','+b.width+','+b.height; })()")) ?? '';
      if (r && r === prevRect) stable++;
      else stable = 0;
      prevRect = r;
      if (stable >= 3) break;
      await delay(50);
    }
    const clicked = await clickElement(cdp, sessionId, '#duel-pause-menu-link');
    let back = false;
    for (let i = 0; i < 80; i++) {
      back = (await tryEvaluate<boolean>(cdp, sessionId, "location.pathname === '/' && !!document.getElementById('menu-settings-btn')")) ?? false;
      if (back) break;
      await delay(100);
    }
    const finalSoloPath = await tryEvaluate<string>(cdp, sessionId, 'location.pathname + location.search + "|" + document.title');
    check('solo MAIN MENU: clicking Pause link returns to / menu', clicked && back, JSON.stringify({ clicked, back, finalSoloPath }));

    if (back) {
      await clickElement(cdp, sessionId, '#menu-settings-btn');
      await delay(80);
      const menuAfterDuel = await menuReadSettings(cdp, sessionId);
      check(
        'MN2 menu roundtrip: 5 settings preserved after /duel Pause MAIN MENU',
        !!menuAfterDuel &&
          menuAfterDuel.open && menuAfterDuel.quality.medium && menuAfterDuel.motion.reduce && menuAfterDuel.shake.low &&
          menuAfterDuel.volume === '85' && menuAfterDuel.mutePressed && menuAfterDuel.muteText === 'UNMUTE' && menuAfterDuel.muteLabel === 'Unmute sound' &&
          menuAfterDuel.valueAttr === 'Muted, volume 85' &&
          menuAfterDuel.storage?.['galetide.duel.quality.v1'] === 'medium' &&
          menuAfterDuel.storage?.['galetide.duel.motion.v1'] === '1' &&
          menuAfterDuel.storage?.['galetide.duel.shake.v1'] === '50' &&
          menuAfterDuel.storage?.['galetide.duel.sound.v1'] === '85' &&
          menuAfterDuel.storage?.['galetide.duel.mute.v1'] === '1',
        JSON.stringify({ q: menuAfterDuel?.quality, m: menuAfterDuel?.motion, s: menuAfterDuel?.shake, v: menuAfterDuel?.volume, mute: menuAfterDuel?.muteText, label: menuAfterDuel?.muteLabel, attr: menuAfterDuel?.valueAttr }),
      );
      await clickElement(cdp, sessionId, '#menu-settings-done');
      await delay(60);

      // MN2 roundtrip: /run Pause shows the same 5 settings, hides Casual, and returns to menu.
      await evaluate(cdp, sessionId, `location.href = '/run?debug=1&desktop=1&seed=${SEED}'`);
      const runRacing = await waitSoloPathRacing(cdp, sessionId, '/run');
      check('MN2 /run roundtrip: reaches racing', runRacing);
      if (runRacing) {
        await dispatchKey(cdp, sessionId, 'keyDown', 'Escape', 'Escape', 27);
        await dispatchKey(cdp, sessionId, 'keyUp', 'Escape', 'Escape', 27);
        await delay(120);
        const runPrefs = await readPausePrefs(cdp, sessionId);
        check(
          'MN2 /run Pause: 5 settings + dynamic aria + F copy + Casual hidden',
          !!runPrefs &&
            runPrefs.visible && runPrefs.casualHidden &&
            runPrefs.quality.medium && !runPrefs.quality.high &&
            runPrefs.motion.reduce && runPrefs.shake.low &&
            runPrefs.volume === '85' && runPrefs.valueText === 'MUTED' &&
            runPrefs.mutePressed && runPrefs.muteText === 'UNMUTE' && runPrefs.muteLabel === 'Unmute sound' &&
            runPrefs.valueAttr === 'Muted, volume 85' &&
            runPrefs.keyboardText.includes('SPACE / F / click') && !runPrefs.keyboardText.includes('SPACE / click') &&
            runPrefs.menuLink.visible && runPrefs.menuLink.focusable && runPrefs.menuLink.href === '/' &&
            runPrefs.storage?.['galetide.duel.quality.v1'] === 'medium' &&
            runPrefs.storage?.['galetide.duel.motion.v1'] === '1' &&
            runPrefs.storage?.['galetide.duel.shake.v1'] === '50' &&
            runPrefs.storage?.['galetide.duel.sound.v1'] === '85' &&
            runPrefs.storage?.['galetide.duel.mute.v1'] === '1',
          JSON.stringify(runPrefs),
        );
        await clickElement(cdp, sessionId, '#duel-pause-menu-link');
        const runBack = await waitMenuPath(cdp, sessionId);
        check('MN2 /run MAIN MENU: returns to /', runBack);
        if (runBack) {
          await clickElement(cdp, sessionId, '#menu-settings-btn');
          await delay(80);
          const menuAfterRun = await menuReadSettings(cdp, sessionId);
          check(
            'MN2 menu roundtrip: 5 settings preserved after /run Pause MAIN MENU',
            !!menuAfterRun &&
              menuAfterRun.open && menuAfterRun.quality.medium && menuAfterRun.motion.reduce && menuAfterRun.shake.low &&
              menuAfterRun.volume === '85' && menuAfterRun.mutePressed,
            JSON.stringify({ q: menuAfterRun?.quality, m: menuAfterRun?.motion, s: menuAfterRun?.shake, v: menuAfterRun?.volume, mute: menuAfterRun?.mutePressed }),
          );
          await clickElement(cdp, sessionId, '#menu-settings-done');
          await delay(60);

          // MN2 shared/challenge link -> racing -> Pause -> MAIN MENU keeps settings.
          const challengePath = `/duel?debug=1&desktop=1&seed=${SEED}#v=2&r=w72.3-100-5-3&g=v2z.g4.NcZZCkBQAIbRP7sgQ4ZwM2TIlGtDVmpRipTvPB1JciXnvnQ-nv3jk4CEJCIxSUhKMpKTgpTEkIrUpCEt6UhPBjKSicxkISvZyE4sOb68`;
          await evaluate(cdp, sessionId, `location.href = ${JSON.stringify(challengePath)}`);
          const challengeRacing = await waitSoloPathRacing(cdp, sessionId, '/duel');
          check('MN2 challenge roundtrip: challenge link reaches racing', challengeRacing);
          if (challengeRacing) {
            await dispatchKey(cdp, sessionId, 'keyDown', 'Escape', 'Escape', 27);
            await dispatchKey(cdp, sessionId, 'keyUp', 'Escape', 'Escape', 27);
            await delay(120);
            const challengePrefs = await readPausePrefs(cdp, sessionId);
            check(
              'MN2 challenge roundtrip: Pause MAIN MENU anchor visible/focusable + settings intact',
              !!challengePrefs &&
                challengePrefs.visible && challengePrefs.menuLink.visible && challengePrefs.menuLink.focusable &&
                challengePrefs.menuLink.href === '/' && challengePrefs.menuLink.text === 'MAIN MENU' &&
                challengePrefs.quality.medium && challengePrefs.motion.reduce && challengePrefs.shake.low &&
                challengePrefs.volume === '85' && challengePrefs.mutePressed && challengePrefs.muteLabel === 'Unmute sound' &&
                challengePrefs.valueAttr === 'Muted, volume 85',
              JSON.stringify({ visible: challengePrefs?.visible, link: challengePrefs?.menuLink, q: challengePrefs?.quality, v: challengePrefs?.volume }),
            );
            await clickElement(cdp, sessionId, '#duel-pause-menu-link');
            const challengeBack = await waitMenuPath(cdp, sessionId);
            check('MN2 challenge roundtrip: MAIN MENU returns to /', challengeBack);
            if (challengeBack) {
              await clickElement(cdp, sessionId, '#menu-settings-btn');
              await delay(80);
              const menuAfterChallenge = await menuReadSettings(cdp, sessionId);
              check(
                'MN2 challenge roundtrip: settings preserved on menu',
                !!menuAfterChallenge &&
                  menuAfterChallenge.open && menuAfterChallenge.quality.medium && menuAfterChallenge.motion.reduce && menuAfterChallenge.shake.low &&
                  menuAfterChallenge.volume === '85' && menuAfterChallenge.mutePressed && menuAfterChallenge.muteText === 'UNMUTE',
                JSON.stringify({ q: menuAfterChallenge?.quality, m: menuAfterChallenge?.motion, s: menuAfterChallenge?.shake, v: menuAfterChallenge?.volume, mute: menuAfterChallenge?.mutePressed }),
              );
              await clickElement(cdp, sessionId, '#menu-settings-done');
              await delay(60);
            }
          }
        }
      }
    }
  }
}

async function runMenuMobileScenario(
  cdp: CdpClient,
  sessionId: string,
  check: (name: string, ok: boolean, detail?: string) => void,
): Promise<void> {
  check('menu mobile: page ready', await menuWaitReady(cdp, sessionId));
  const mobileBootWrites = await tryEvaluate<Array<[string, string]>>(cdp, sessionId, "Array.isArray(window.__menuBootWrites) ? window.__menuBootWrites : null");
  check('menu mobile: no storage writes during boot', Array.isArray(mobileBootWrites) && mobileBootWrites.length === 0, JSON.stringify(mobileBootWrites));
  const touch = await tryEvaluate<{ coarse: boolean; maxTouch: number; touchClass: boolean; kbBorder: string; touchBorder: string; kbBg: string; touchBg: string; sw: number; cw: number; sameRow: boolean }>(
    cdp,
    sessionId,
    `(() => {
      const kb = document.querySelector('.menu-control-block[data-scheme="keyboard"]');
      const tt = document.querySelector('.menu-control-block[data-scheme="touch"]');
      const duel = document.getElementById('menu-duel-link').getBoundingClientRect();
      const quick = document.getElementById('menu-quick-card').getBoundingClientRect();
      const kcs = kb ? getComputedStyle(kb) : null;
      const tcs = tt ? getComputedStyle(tt) : null;
      return {
        coarse: window.matchMedia('(pointer: coarse)').matches,
        maxTouch: navigator.maxTouchPoints || 0,
        touchClass: document.body.classList.contains('touch-input'),
        kbBorder: kcs ? kcs.borderColor : '',
        touchBorder: tcs ? tcs.borderColor : '',
        kbBg: kcs ? kcs.backgroundColor : '',
        touchBg: tcs ? tcs.backgroundColor : '',
        sw: document.documentElement.scrollWidth,
        cw: document.documentElement.clientWidth,
        sameRow: Math.abs(duel.top - quick.top) < 2,
      };
    })()`,
  );
  check(
    'menu mobile: coarse pointer + touch-input class + Controls touch highlighted',
    !!touch && touch.coarse && touch.maxTouch > 0 && touch.touchClass && touch.sw <= touch.cw && !touch.sameRow && (touch.touchBorder !== touch.kbBorder || touch.touchBg !== touch.kbBg),
    JSON.stringify(touch),
  );

  const gear = await elementPoint(cdp, sessionId, '#menu-settings-btn');
  if (gear) await touchTap(cdp, sessionId, gear);
  await delay(120);
  const opened = await menuReadSettings(cdp, sessionId);
  check('menu mobile: touch tap gear opens dialog, focus inside', !!opened && opened.open && opened.modal && opened.activeInDialog && opened.lock, JSON.stringify({ open: opened?.open, active: opened?.activeId }));
  const geom = await menuDialogGeom(cdp, sessionId);
  check(
    'menu mobile: bottom sheet anchored bottom, full width, Done reachable',
    !!geom && geom.open && geom.sw <= geom.cw + 1 && geom.radiusTop >= 8 && Math.abs(geom.bottom - geom.vh) <= 2 && Math.abs(geom.width - geom.vw) <= 2 && geom.doneVisible && geom.doneHit,
    JSON.stringify(geom),
  );
  // Tap backdrop at top-left closes sheet.
  await touchTap(cdp, sessionId, { x: 5, y: 5 });
  await delay(120);
  const closed = await tryEvaluate<{ open: boolean; active: string }>(cdp, sessionId, "(() => { const d=document.getElementById('menu-settings'); return { open: d.open === true, active: document.activeElement ? document.activeElement.id : '' }; })()");
  check('menu mobile: backdrop touch closes sheet and returns focus to gear', !!closed && !closed.open && closed.active === 'menu-settings-btn', JSON.stringify(closed));

  // Touch tap More ways summary toggles; run link target >= 44.
  const summaryPoint = await elementPoint(cdp, sessionId, '#menu-more summary');
  if (summaryPoint) await touchTap(cdp, sessionId, summaryPoint);
  await delay(80);
  const moreOpen = await tryEvaluate<{ open: boolean; h: number; w: number; sw: number; cw: number }>(cdp, sessionId, "(() => { const d=document.getElementById('menu-more'); const a=document.getElementById('menu-run-link'); const r=a?a.getBoundingClientRect():null; return { open: d.open === true, h: r?r.height:0, w: r?r.width:0, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }; })()");
  check('menu mobile: tap More ways opens and /run target >= 44 no overflow', !!moreOpen && moreOpen.open && moreOpen.h >= 44 && moreOpen.w >= 44 && moreOpen.sw <= moreOpen.cw, JSON.stringify(moreOpen));
  if (summaryPoint) await touchTap(cdp, sessionId, summaryPoint);
  await delay(80);
  const moreClosed = await tryEvaluate<boolean>(cdp, sessionId, "document.getElementById('menu-more').open === false");
  check('menu mobile: second tap closes More ways', moreClosed === true);
}

async function runMenuSpecialScenario(
  cdp: CdpClient,
  sessionId: string,
  scenario: M1Scenario,
  check: (name: string, ok: boolean, detail?: string) => void,
): Promise<void> {
  check(`${scenario}: page ready`, await menuWaitReady(cdp, sessionId));
  const bootWrites = await tryEvaluate<Array<[string, string]>>(cdp, sessionId, "Array.isArray(window.__menuBootWrites) ? window.__menuBootWrites : null");
  if (scenario !== 'menu-storage-fail') check(`${scenario}: no storage writes during boot`, Array.isArray(bootWrites) && bootWrites.length === 0, JSON.stringify(bootWrites));
  if (scenario !== 'menu-storage-fail') await evaluate(cdp, sessionId, 'window.__menuWrites = window.__menuBootWrites');
  await evaluate(cdp, sessionId, "document.getElementById('menu-settings-btn').click()");
  await delay(100);
  if (scenario === 'menu-storage-fail') {
    const initial = await menuReadSettings(cdp, sessionId);
    check('menu storage fail: defaults render without crash', !!initial && initial.open && initial.storage === null && initial.quality.auto && initial.motion.auto && initial.shake.full && initial.volume === '55' && initial.muteText === 'MUTE', JSON.stringify(initial));
    await clickElement(cdp, sessionId, '#menu-motion-reduce');
    await delay(50);
    await evaluate(cdp, sessionId, "(() => { const r = document.getElementById('menu-sound-range'); r.value = '70'; r.dispatchEvent(new Event('input', { bubbles: true })); })()");
    await delay(50);
    await clickElement(cdp, sessionId, '#menu-sound-mute');
    await delay(80);
    const changed = await menuReadSettings(cdp, sessionId);
    check('menu storage fail: settings still update in memory', !!changed && changed.motion.reduce && changed.volume === '70' && changed.valueText === 'MUTED' && changed.mutePressed, JSON.stringify({ motion: changed?.motion, volume: changed?.volume, value: changed?.valueText }));
    await clickElement(cdp, sessionId, '#menu-settings-done');
    await delay(60);
    const closed = await tryEvaluate<boolean>(cdp, sessionId, "document.getElementById('menu-settings').open === false");
    check('menu storage fail: dialog still closes', closed === true);
    return;
  }
  if (scenario === 'menu-canhigh-false') {
    const initial = await menuReadSettings(cdp, sessionId);
    check(
      'menu canHigh false: HIGH disabled, stored high displays MED without boot rewrite',
      !!initial && initial.qualityDisabled.high && !initial.qualityDisabled.medium && initial.quality.medium && !initial.quality.high && initial.storage?.['galetide.duel.quality.v1'] === 'high' && initial.writes.length === 0,
      JSON.stringify({ q: initial?.quality, d: initial?.qualityDisabled, stored: initial?.storage, writes: initial?.writes }),
    );
    await clickElement(cdp, sessionId, '#menu-quality-medium');
    await delay(60);
    const chosen = await menuReadSettings(cdp, sessionId);
    check('menu canHigh false: choosing displayed MED persists explicit medium', !!chosen && chosen.quality.medium && chosen.storage?.['galetide.duel.quality.v1'] === 'medium' && chosen.writes.length === 1 && chosen.writes[0]?.[0] === 'galetide.duel.quality.v1' && chosen.writes[0]?.[1] === 'medium', JSON.stringify({ q: chosen?.quality, stored: chosen?.storage?.['galetide.duel.quality.v1'], writes: chosen?.writes }));
    await clickElement(cdp, sessionId, '#menu-quality-medium');
    await delay(60);
    const same = await menuReadSettings(cdp, sessionId);
    check('menu canHigh false: clicking persisted MED again does not rewrite', !!same && same.quality.medium && same.storage?.['galetide.duel.quality.v1'] === 'medium' && same.writes.length === 1, JSON.stringify({ q: same?.quality, stored: same?.storage?.['galetide.duel.quality.v1'], writes: same?.writes }));
    await clickElement(cdp, sessionId, '#menu-quality-low');
    await delay(60);
    const changed = await menuReadSettings(cdp, sessionId);
    check('menu canHigh false: choosing LOW writes low', !!changed && changed.quality.low && changed.storage?.['galetide.duel.quality.v1'] === 'low' && changed.writes.length === 2, JSON.stringify({ q: changed?.quality, stored: changed?.storage?.['galetide.duel.quality.v1'], writes: changed?.writes }));
    await clickElement(cdp, sessionId, '#menu-settings-done');
    await delay(60);
    return;
  }
  if (scenario === 'menu-low-override') {
    const initial = await menuReadSettings(cdp, sessionId);
    check(
      'menu ?low=1: LOW shown, all quality disabled, storage untouched',
      !!initial &&
        initial.quality.low &&
        initial.qualityDisabled.auto && initial.qualityDisabled.high && initial.qualityDisabled.medium && initial.qualityDisabled.low &&
        initial.storage?.['galetide.duel.quality.v1'] === 'medium',
      JSON.stringify({ q: initial?.quality, d: initial?.qualityDisabled, stored: initial?.storage }),
    );
    const lowStyles = await tryEvaluate<{ low: string; auto: string }>(cdp, sessionId, "(() => { const s = (id) => { const c = getComputedStyle(document.getElementById(id)); return c.backgroundColor + '|' + c.backgroundImage; }; return { low: s('menu-quality-low'), auto: s('menu-quality-auto') }; })()");
    check('menu ?low=1: selected disabled LOW is visually distinct', !!lowStyles && lowStyles.low !== lowStyles.auto, JSON.stringify(lowStyles));
    await evaluate(cdp, sessionId, "document.getElementById('menu-quality-auto').click()");
    await delay(60);
    const after = await menuReadSettings(cdp, sessionId);
    check('menu ?low=1: quality click is no-op, no write', !!after && after.quality.low && after.storage?.['galetide.duel.quality.v1'] === 'medium' && after.writes.length === 0, JSON.stringify({ q: after?.quality, writes: after?.writes, stored: after?.storage }));
    await clickElement(cdp, sessionId, '#menu-settings-done');
    await delay(60);
    return;
  }
  if (scenario === 'menu-malformed') {
    const initial = await menuReadSettings(cdp, sessionId);
    check(
      'menu malformed/legacy: safe parsing + no rewrite',
      !!initial &&
        initial.quality.auto &&
        initial.motion.reduce &&
        initial.shake.low &&
        initial.volume === '100' &&
        initial.valueText === 'MUTED' &&
        initial.mutePressed &&
        initial.muteText === 'UNMUTE' &&
        initial.storage?.['galetide.duel.quality.v1'] === 'bogus' &&
        initial.storage?.['galetide.duel.motion.v1'] === 'reduce' &&
        initial.storage?.['galetide.duel.shake.v1'] === '50' &&
        initial.storage?.['galetide.duel.sound.v1'] === '999' &&
        initial.storage?.['galetide.duel.mute.v1'] === '1',
      JSON.stringify({ q: initial?.quality, m: initial?.motion, s: initial?.shake, v: initial?.volume, val: initial?.valueText, mute: initial?.muteText, stored: initial?.storage }),
    );
    await clickElement(cdp, sessionId, '#menu-settings-done');
    await delay(60);
  }
}

async function runMn2SoloStorageFailScenario(
  cdp: CdpClient,
  sessionId: string,
  check: (name: string, ok: boolean, detail?: string) => void,
): Promise<void> {
  const duelRacing = await waitSoloPathRacing(cdp, sessionId, '/duel');
  check('MN2 solo storage-fail: /duel reaches racing without storage', duelRacing);
  if (!duelRacing) return;
  await dispatchKey(cdp, sessionId, 'keyDown', 'Escape', 'Escape', 27);
  await dispatchKey(cdp, sessionId, 'keyUp', 'Escape', 'Escape', 27);
  let pause: PausePrefsInfo | null = null;
  for (let i = 0; i < 30; i++) {
    await delay(80);
    pause = await readPausePrefs(cdp, sessionId);
    if (pause?.visible) break;
  }
  check(
    'MN2 solo storage-fail: /duel boots to racing + Pause renders defaults',
    !!pause &&
      pause.visible &&
      pause.quality.auto && !pause.quality.medium &&
      pause.motion.auto && pause.shake.full &&
      pause.volume === '55' && pause.valueText === '55' && pause.valueAttr === '55' &&
      pause.mutePressed === false && pause.muteText === 'MUTE' && pause.muteLabel === 'Mute sound' &&
      pause.keyboardText.includes('SPACE / F / click') &&
      pause.storage === null,
    JSON.stringify(pause),
  );
  await clickElement(cdp, sessionId, '#motion-reduce');
  await delay(60);
  await evaluate(cdp, sessionId, "(() => { const r = document.getElementById('sound-range'); r.value = '70'; r.dispatchEvent(new Event('input', { bubbles: true })); })()");
  await delay(60);
  await clickElement(cdp, sessionId, '#sound-mute-btn');
  await delay(80);
  const changed = await readPausePrefs(cdp, sessionId);
  check(
    'MN2 solo storage-fail: /duel Pause updates motion/volume/mute in memory',
    !!changed &&
      changed.visible && changed.motion.reduce && !changed.motion.auto &&
      changed.volume === '70' && changed.valueText === 'MUTED' && changed.valueAttr === 'Muted, volume 70' &&
      changed.mutePressed && changed.muteText === 'UNMUTE' && changed.muteLabel === 'Unmute sound' &&
      changed.storage === null,
    JSON.stringify({ m: changed?.motion, v: changed?.volume, val: changed?.valueText, attr: changed?.valueAttr, mute: changed?.muteLabel, storage: changed?.storage }),
  );
  await clickElement(cdp, sessionId, '#resume-btn');
  let resumed = false;
  for (let i = 0; i < 30; i++) {
    resumed = (await tryEvaluate<boolean>(cdp, sessionId, "!!window.__galetideDebug && window.__galetideDebug.snapshot().paused === false && window.__galetideDebug.snapshot().phase === 'racing'")) ?? false;
    if (resumed) break;
    await delay(100);
  }
  check('MN2 solo storage-fail: /duel resume works without storage', resumed);

  await evaluate(cdp, sessionId, `location.href = '/run?debug=1&desktop=1&seed=${SEED}'`);
  const runRacing = await waitSoloPathRacing(cdp, sessionId, '/run');
  check('MN2 solo storage-fail: /run boots to racing without crash', runRacing);
  if (!runRacing) return;
  await dispatchKey(cdp, sessionId, 'keyDown', 'Escape', 'Escape', 27);
  await dispatchKey(cdp, sessionId, 'keyUp', 'Escape', 'Escape', 27);
  let runPause: PausePrefsInfo | null = null;
  for (let i = 0; i < 30; i++) {
    await delay(80);
    runPause = await readPausePrefs(cdp, sessionId);
    if (runPause?.visible) break;
  }
  check(
    'MN2 solo storage-fail: /run Pause renders defaults (Casual hidden)',
    !!runPause &&
      runPause.visible && runPause.casualHidden &&
      runPause.quality.auto && runPause.motion.auto && runPause.shake.full &&
      runPause.volume === '55' && runPause.valueAttr === '55' &&
      runPause.muteLabel === 'Mute sound' &&
      runPause.keyboardText.includes('SPACE / F / click') &&
      runPause.storage === null,
    JSON.stringify(runPause),
  );
  await clickElement(cdp, sessionId, '#motion-reduce');
  await delay(60);
  await clickElement(cdp, sessionId, '#sound-mute-btn');
  await delay(80);
  const runChanged = await readPausePrefs(cdp, sessionId);
  check(
    'MN2 solo storage-fail: /run Pause updates in memory + dynamic aria',
    !!runChanged &&
      runChanged.visible && runChanged.motion.reduce &&
      runChanged.mutePressed && runChanged.muteText === 'UNMUTE' && runChanged.muteLabel === 'Unmute sound' &&
      runChanged.valueAttr === 'Muted, volume 55' &&
      runChanged.storage === null,
    JSON.stringify({ m: runChanged?.motion, mute: runChanged?.muteLabel, attr: runChanged?.valueAttr }),
  );
}

async function pauseGeometryCheck(
  cdp: CdpClient,
  sessionId: string,
  check: (name: string, ok: boolean, detail?: string) => void,
  label: string,
  minAction = 44,
): Promise<boolean> {
  const geom = await tryEvaluate<{
    visible: boolean;
    sw: number; cw: number; vw: number; vh: number;
    left: number; right: number; top: number; bottom: number;
    panelScrollHeight: number; panelClientHeight: number; overflowY: string;
    actionsOk: boolean; controlsReachable: boolean; minSegH: number;
    targets: Array<{ id: string; w: number; h: number; hit: boolean; inView: boolean }>;
  }>(
    cdp,
    sessionId,
    `(() => {
      const overlay = document.getElementById('duel-pause');
      const panel = overlay ? overlay.querySelector('.panel') : null;
      if (!overlay || !panel || overlay.hidden) return null;
      panel.scrollTop = 0;
      const r = panel.getBoundingClientRect();
      const ids = ['resume-btn', 'duel-pause-menu-link', 'quality-auto', 'quality-low', 'motion-auto', 'motion-full', 'shake-off', 'shake-full', 'sound-range', 'sound-mute-btn'];
      const targets = ids.map((id) => {
        const e = document.getElementById(id);
        if (!e) return { id, w: 0, h: 0, hit: false, inView: false };
        e.scrollIntoView({ block: 'center', inline: 'nearest' });
        const b = e.getBoundingClientRect();
        const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
        return { id, w: b.width, h: b.height, hit: !!hit && (hit === e || e.contains(hit)), inView: b.top >= -1 && b.bottom <= window.innerHeight + 1 && b.left >= -1 && b.right <= window.innerWidth + 1 };
      });
      panel.scrollTop = 0;
      const actionIds = ['resume-btn', 'duel-pause-menu-link'];
      const actionsOk = actionIds.every((id) => {
        const t = targets.find((x) => x.id === id);
        return !!t && t.w >= 44 && t.h >= ${minAction} && t.hit && t.inView;
      });
      const controls = targets.filter((x) => !actionIds.includes(x.id));
      const controlsReachable = controls.every((x) => x.hit && x.inView && x.w >= 44 && x.h >= 36);
      const segs = targets.filter((x) => /^(quality|motion|shake)-/.test(x.id));
      const minSegH = segs.length ? Math.min(...segs.map((x) => x.h)) : 0;
      return {
        visible: true,
        sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth,
        vw: window.innerWidth, vh: window.innerHeight,
        left: r.left, right: r.right, top: r.top, bottom: r.bottom,
        panelScrollHeight: panel.scrollHeight, panelClientHeight: panel.clientHeight,
        overflowY: getComputedStyle(panel).overflowY,
        actionsOk, controlsReachable, minSegH, targets,
      };
    })()`,
  );
  const fits =
    !!geom &&
    geom.visible &&
    geom.sw <= geom.cw + 1 &&
    geom.left >= -1 &&
    geom.right <= geom.vw + 1 &&
    geom.top >= -1 &&
    geom.bottom <= geom.vh + 1 &&
    geom.overflowY === 'auto' &&
    geom.panelScrollHeight >= geom.panelClientHeight &&
    geom.actionsOk &&
    geom.controlsReachable;
  check(label, fits, JSON.stringify(geom));
  return fits;
}

async function runMn2PauseViewportScenario(
  cdp: CdpClient,
  sessionId: string,
  check: (name: string, ok: boolean, detail?: string) => void,
): Promise<void> {
  const racing = await waitSoloPathRacing(cdp, sessionId, '/duel');
  check('MN2 Pause viewport: /duel reaches racing', racing);
  if (!racing) return;
  await dispatchKey(cdp, sessionId, 'keyDown', 'Escape', 'Escape', 27);
  await dispatchKey(cdp, sessionId, 'keyUp', 'Escape', 'Escape', 27);
  let visible = false;
  for (let i = 0; i < 30; i++) {
    await delay(80);
    visible = (await readPausePrefs(cdp, sessionId))?.visible ?? false;
    if (visible) break;
  }
  check('MN2 Pause viewport: Escape opens Pause', visible);
  if (!visible) return;
  const focus0 = await tryEvaluate<{ active: string; inPause: boolean }>(
    cdp,
    sessionId,
    "(() => { const p = document.getElementById('duel-pause'); const a = document.activeElement; return { active: a && a.id ? a.id : '', inPause: !!p && !!a && p.contains(a) }; })()",
  );
  check('MN2 Pause viewport: initial focus inside dialog on resume', !!focus0 && focus0.active === 'resume-btn' && focus0.inPause, JSON.stringify(focus0));
  await pressTab(cdp, sessionId, true);
  const wrapBack = await tryEvaluate<string | null>(cdp, sessionId, "document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null");
  await pressTab(cdp, sessionId, false);
  const wrapFwd = await tryEvaluate<string | null>(cdp, sessionId, "document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null");
  check('MN2 Pause viewport: Shift+Tab/Tab wrap inside dialog', wrapBack !== null && wrapBack !== 'resume-btn' && wrapFwd === 'resume-btn', JSON.stringify({ wrapBack, wrapFwd }));

  const viewports: Array<[number, number]> = [[1280, 800], [844, 390], [568, 320], [640, 280], [390, 844]];
  for (const [vw, vh] of viewports) {
    const landscape = vw >= vh;
    await cdp.send(
      'Emulation.setDeviceMetricsOverride',
      { width: vw, height: vh, deviceScaleFactor: 1, mobile: false, screenWidth: vw, screenHeight: vh, screenOrientation: { type: landscape ? 'landscapePrimary' : 'portraitPrimary', angle: landscape ? 90 : 0 } },
      sessionId,
      5000,
    );
    await delay(150);
    const minAction = vh <= 480 ? 40 : 44;
    await pauseGeometryCheck(cdp, sessionId, check, `MN2 Pause viewport ${vw}x${vh}: no overflow, actions >=${minAction}, controls reachable`, minAction);
  }
  await cdp.send(
    'Emulation.setDeviceMetricsOverride',
    { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false, screenWidth: 1280, screenHeight: 720, screenOrientation: { type: 'landscapePrimary', angle: 90 } },
    sessionId,
    5000,
  );
  await delay(150);

  // Escape closes Pause; Escape reopens with focus and focus trap intact.
  await dispatchKey(cdp, sessionId, 'keyDown', 'Escape', 'Escape', 27);
  await dispatchKey(cdp, sessionId, 'keyUp', 'Escape', 'Escape', 27);
  let closed = false;
  for (let i = 0; i < 20; i++) {
    await delay(80);
    closed = (await tryEvaluate<boolean>(cdp, sessionId, "!!window.__galetideDebug && window.__galetideDebug.snapshot().paused === false")) ?? false;
    if (closed) break;
  }
  check('MN2 Pause viewport: Escape closes Pause', closed);
  if (closed) {
    await dispatchKey(cdp, sessionId, 'keyDown', 'Escape', 'Escape', 27);
    await dispatchKey(cdp, sessionId, 'keyUp', 'Escape', 'Escape', 27);
    let reopened = false;
    for (let i = 0; i < 20; i++) {
      await delay(80);
      reopened = (await readPausePrefs(cdp, sessionId))?.visible ?? false;
      if (reopened) break;
    }
    const focus1 = await tryEvaluate<{ active: string; inPause: boolean }>(
      cdp,
      sessionId,
      "(() => { const p = document.getElementById('duel-pause'); const a = document.activeElement; return { active: a && a.id ? a.id : '', inPause: !!p && !!a && p.contains(a) }; })()",
    );
    check('MN2 Pause viewport: Escape reopens Pause with focus restored', reopened && !!focus1 && focus1.active === 'resume-btn' && focus1.inPause, JSON.stringify({ reopened, focus1 }));
  }
}

async function runMn2PauseMobileViewportScenario(
  cdp: CdpClient,
  sessionId: string,
  check: (name: string, ok: boolean, detail?: string) => void,
): Promise<void> {
  const racing = await waitSoloPathRacing(cdp, sessionId, '/duel');
  check('MN2 mobile Pause: /duel reaches racing', racing);
  if (!racing) return;
  const point = await elementPoint(cdp, sessionId, '#touch-pause');
  check('MN2 mobile Pause: touch pause button present', !!point);
  if (!point) return;
  await touchTap(cdp, sessionId, point);
  let visible = false;
  for (let i = 0; i < 30; i++) {
    await delay(80);
    visible = (await readPausePrefs(cdp, sessionId))?.visible ?? false;
    if (visible) break;
  }
  check('MN2 mobile Pause: touch opens Pause', visible);
  if (!visible) return;
  const help = await tryEvaluate<{ touchVisible: boolean; kbVisible: boolean; touchText: string }>(
    cdp,
    sessionId,
    `(() => {
      const vis = (e) => !!e && !e.hidden && getComputedStyle(e).display !== 'none';
      const t = document.querySelector('#pause-controls .help-touch');
      const k = document.querySelector('#pause-controls .help-keyboard');
      return { touchVisible: vis(t), kbVisible: vis(k), touchText: t ? t.textContent || '' : '' };
    })()`,
  );
  check(
    'MN2 mobile Pause: touch help visible, keyboard hidden',
    !!help && help.touchVisible && !help.kbVisible && help.touchText.includes('hold 0.45s, release') && help.touchText.includes('PAUSE — top-right button'),
    JSON.stringify(help),
  );
  for (const [vw, vh] of [[844, 390], [568, 320]] as Array<[number, number]>) {
    await cdp.send(
      'Emulation.setDeviceMetricsOverride',
      { width: vw, height: vh, deviceScaleFactor: 3, mobile: true, screenWidth: vw, screenHeight: vh, screenOrientation: { type: 'landscapePrimary', angle: 90 } },
      sessionId,
      5000,
    );
    await delay(150);
    await pauseGeometryCheck(cdp, sessionId, check, `MN2 mobile Pause ${vw}x${vh}: no overflow, actions >=44, controls reachable`);
  }
  await cdp.send(
    'Emulation.setDeviceMetricsOverride',
    { width: 844, height: 390, deviceScaleFactor: 3, mobile: true, screenWidth: 844, screenHeight: 390, screenOrientation: { type: 'landscapePrimary', angle: 90 } },
    sessionId,
    5000,
  );
  await delay(150);
}

async function runScenario(
  cdp: CdpClient,
  sessionId: string,
  spec: LaneSpec,
  check: (name: string, ok: boolean, detail?: string) => void,
): Promise<ScenarioResult> {
  const scenario = spec.scenario;
  if (!scenario) return {};
  if (scenario === 'menu-desktop') {
    await runMenuDesktopScenario(cdp, sessionId, check);
    return {};
  }
  if (scenario === 'menu-mobile') {
    await runMenuMobileScenario(cdp, sessionId, check);
    return {};
  }
  if (scenario === 'menu-storage-fail' || scenario === 'menu-canhigh-false' || scenario === 'menu-low-override' || scenario === 'menu-malformed') {
    await runMenuSpecialScenario(cdp, sessionId, scenario, check);
    return {};
  }
  if (scenario === 'mn2-solo-storage-fail') {
    await runMn2SoloStorageFailScenario(cdp, sessionId, check);
    return {};
  }
  if (scenario === 'mn2-pause-viewport') {
    await runMn2PauseViewportScenario(cdp, sessionId, check);
    return {};
  }
  if (scenario === 'mn2-pause-mobile-viewport') {
    await runMn2PauseMobileViewportScenario(cdp, sessionId, check);
    return {};
  }

  if (scenario === 'layout') {
    const state = await readFullState(cdp, sessionId);
    const layout = await readLayout(cdp, sessionId);
    check('layout: debug state readable', !!state);
    if (state) {
      check('layout: touch overlay flag true', state.touch.overlay === true);
      check('layout: scheme is standard', state.touch.scheme === 'standard', state.touch.scheme);
    }
    checkLayout(check, 'layout', layout, 'standard');
    return {};
  }

  if (scenario === 'duel-touch') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('duel-touch: reached racing phase', !!racing, racing ? `t=${racing.t}` : 'timeout');
    if (!racing) return {};
    check('duel-touch: mode is duel', racing.mode === 'duel', racing.mode);
    check('duel-touch: overlay visible', racing.touch.overlay === true);
    check('duel-touch: default scheme casual', racing.touch.scheme === 'casual', racing.touch.scheme);
    checkLayout(check, 'duel-touch', await readLayout(cdp, sessionId), 'casual');

    const steerLeft = await elementPoint(cdp, sessionId, '#touch-steer-left');
    const steerRight = await elementPoint(cdp, sessionId, '#touch-steer-right');
    const fire = await elementPoint(cdp, sessionId, '#touch-fire');
    const boost = await elementPoint(cdp, sessionId, '#touch-boost');
    const brake = await elementPoint(cdp, sessionId, '#touch-brake');
    const layout = await readLayout(cdp, sessionId);
    const canvasPoint = layout ? { x: layout.viewport.w / 2, y: layout.viewport.h * 0.45 } : null;
    check(
      'duel-touch: control points resolved',
      !!steerLeft && !!steerRight && !!fire && !!boost && !!brake && !!canvasPoint,
    );
    if (!steerLeft || !steerRight || !fire || !boost || !brake || !canvasPoint) return {};

    await prepareShot(cdp, sessionId);
    const beforeCombo = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, steerLeft), touchPoint(1, fire)]);
    await delay(150);
    const combo = await readFullState(cdp, sessionId);
    check(
      'duel-touch: steer-left + fire simultaneous active',
      !!combo &&
        combo.touch.steer === 1 &&
        combo.touch.fireHeld === true &&
        combo.touch.fireOwner === 'touch' &&
        combo.touch.pointers === 2 &&
        combo.touch.controls.includes('steer-left') &&
        combo.touch.controls.includes('fire') &&
        combo.fireHeld === true,
      combo ? JSON.stringify(combo.touch) : 'missing',
    );
    await sendTouch(cdp, sessionId, 'touchEnd', []);
    const afterCombo = beforeCombo
      ? await waitForSalvos(cdp, sessionId, beforeCombo.salvos)
      : await readFullState(cdp, sessionId);
    check(
      'duel-touch: two-pointer release clears state',
      !!afterCombo &&
        afterCombo.touch.steer === 0 &&
        afterCombo.touch.fireHeld === false &&
        afterCombo.fireHeld === false &&
        afterCombo.touch.pointers === 0,
      afterCombo ? JSON.stringify(afterCombo.touch) : 'missing',
    );
    check(
      'duel-touch: two-pointer release queues one salvo',
      !!beforeCombo &&
        !!afterCombo &&
        afterCombo.salvos === beforeCombo.salvos + 1 &&
        afterCombo.shotsByType.normal + afterCombo.shotsByType.double ===
          beforeCombo.shotsByType.normal + beforeCombo.shotsByType.double + 1,
      beforeCombo && afterCombo
        ? `salvos ${beforeCombo.salvos}->${afterCombo.salvos} normal ${beforeCombo.shotsByType.normal}->${afterCombo.shotsByType.normal} double ${beforeCombo.shotsByType.double}->${afterCombo.shotsByType.double}`
        : 'missing',
    );

    const beforeSteer = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, steerLeft)]);
    await delay(350);
    const steering = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchEnd', []);
    await delay(100);
    const afterSteer = await readFullState(cdp, sessionId);
    const yawDelta =
      beforeSteer && steering ? Math.abs(steering.player.yaw - beforeSteer.player.yaw) : 0;
    check(
      'duel-touch: steer hold changes heading',
      yawDelta > 0.01,
      `yawDelta=${yawDelta.toFixed(4)}`,
    );
    check(
      'duel-touch: steer release returns neutral',
      !!steering &&
        steering.touch.steer === 1 &&
        !!afterSteer &&
        afterSteer.touch.steer === 0 &&
        afterSteer.touch.pointers === 0,
    );

    await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, steerRight)]);
    await delay(120);
    const rightHeld = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchEnd', []);
    await delay(100);
    const rightReleased = await readFullState(cdp, sessionId);
    check(
      'duel-touch: steer-right gives -1 then releases',
      !!rightHeld && rightHeld.touch.steer === -1 && !!rightReleased && rightReleased.touch.steer === 0,
      rightHeld ? JSON.stringify(rightHeld.touch) : 'missing',
    );

    await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, boost)]);
    await delay(150);
    const boostHeld = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchEnd', []);
    await delay(100);
    const boostReleased = await readFullState(cdp, sessionId);
    check(
      'duel-touch: casual boost holds throttle 1',
      !!boostHeld && boostHeld.touch.throttle === 1 && boostHeld.touch.controls.includes('boost'),
      boostHeld ? JSON.stringify(boostHeld.touch) : 'missing',
    );
    check(
      'duel-touch: casual boost release returns cruise',
      !!boostReleased && boostReleased.touch.throttle === null && boostReleased.touch.pointers === 0,
      boostReleased ? JSON.stringify(boostReleased.touch) : 'missing',
    );

    await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, brake)]);
    await delay(120);
    const brakeHeld = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchEnd', []);
    await delay(100);
    const brakeReleased = await readFullState(cdp, sessionId);
    check(
      'duel-touch: casual brake holds throttle 0',
      !!brakeHeld && brakeHeld.touch.throttle === 0,
      brakeHeld ? JSON.stringify(brakeHeld.touch) : 'missing',
    );
    check(
      'duel-touch: casual brake release returns cruise',
      !!brakeReleased && brakeReleased.touch.throttle === null,
      brakeReleased ? JSON.stringify(brakeReleased.touch) : 'missing',
    );

    await prepareShot(cdp, sessionId);
    const beforeTap = await readFullState(cdp, sessionId);
    // Back-to-back touch events keep the tap under the 450ms double threshold on SwiftShader.
    await touchTap(cdp, sessionId, fire, 0);
    const afterTap = beforeTap
      ? await waitForSalvos(cdp, sessionId, beforeTap.salvos)
      : await readFullState(cdp, sessionId);
    check(
      'duel-touch: tap fire queues single',
      !!beforeTap &&
        !!afterTap &&
        afterTap.salvos === beforeTap.salvos + 1 &&
        afterTap.shotsByType.normal === beforeTap.shotsByType.normal + 1 &&
        afterTap.shotsByType.double === beforeTap.shotsByType.double,
      beforeTap && afterTap
        ? `normal ${beforeTap.shotsByType.normal}->${afterTap.shotsByType.normal} double ${beforeTap.shotsByType.double}->${afterTap.shotsByType.double}`
        : 'missing',
    );

    await prepareShot(cdp, sessionId);
    const beforeHold = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, fire)]);
    await delay(520);
    const holding = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchEnd', []);
    const afterHold = beforeHold
      ? await waitForSalvos(cdp, sessionId, beforeHold.salvos)
      : await readFullState(cdp, sessionId);
    check(
      'duel-touch: hold fire keeps fireHeld',
      !!holding && holding.fireHeld === true && holding.touch.fireHeld === true,
      holding ? JSON.stringify(holding.touch) : 'missing',
    );
    check(
      'duel-touch: 520ms hold releases double',
      !!beforeHold &&
        !!afterHold &&
        afterHold.shotsByType.double === beforeHold.shotsByType.double + 1 &&
        afterHold.shotsByType.normal === beforeHold.shotsByType.normal &&
        afterHold.fireHeld === false &&
        afterHold.touch.fireHeld === false,
      beforeHold && afterHold
        ? `normal ${beforeHold.shotsByType.normal}->${afterHold.shotsByType.normal} double ${beforeHold.shotsByType.double}->${afterHold.shotsByType.double}`
        : 'missing',
    );

    await prepareShot(cdp, sessionId);
    const beforeCancel = await readFullState(cdp, sessionId);
    await evaluate(
      cdp,
      sessionId,
      `(() => {
        window.__m1LostCancel = [];
        document.addEventListener('lostpointercapture', (e) => {
          window.__m1LostCancel.push(e.pointerId);
        }, { capture: true, once: true });
      })()`,
    );
    await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, fire)]);
    await delay(120);
    const cancelling = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchCancel', []);
    const afterCancel = cancelling
      ? await waitForTAdvance(cdp, sessionId, cancelling.t, 0.1)
      : await readFullState(cdp, sessionId);
    const lostCancel = await tryEvaluate<number[]>(cdp, sessionId, 'window.__m1LostCancel');
    check(
      'duel-touch: touchCancel releases capture without shot',
      !!cancelling &&
        cancelling.fireHeld === true &&
        !!afterCancel &&
        afterCancel.fireHeld === false &&
        afterCancel.touch.fireHeld === false &&
        afterCancel.touch.pointers === 0 &&
        afterCancel.salvos === beforeCancel?.salvos &&
        Array.isArray(lostCancel) &&
        lostCancel.length === 1,
      beforeCancel && afterCancel
        ? JSON.stringify({
            salvos: [beforeCancel.salvos, afterCancel.salvos],
            fireHeld: cancelling?.fireHeld,
            afterFire: afterCancel?.fireHeld,
            afterPointers: afterCancel.touch.pointers,
            lostCancel,
          })
        : 'missing',
    );

    await prepareShot(cdp, sessionId);
    await evaluate(
      cdp,
      sessionId,
      `(() => {
        window.__m1LostPointerId = null;
        document.getElementById('touch-fire')?.addEventListener(
          'pointerdown',
          (e) => {
            window.__m1LostPointerId = e.pointerId;
          },
          { capture: true, once: true },
        );
      })()`,
    );
    const beforeLost = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, fire)]);
    await delay(120);
    const lostHeld = await readFullState(cdp, sessionId);
    const lostId = await tryEvaluate<number | null>(cdp, sessionId, 'window.__m1LostPointerId');
    const lostCapture = await tryEvaluate<Record<string, unknown>>(
      cdp,
      sessionId,
      `(() => {
        const el = document.getElementById('touch-fire');
        const id = window.__m1LostPointerId;
        try {
          const before = el?.hasPointerCapture?.(id);
          el?.releasePointerCapture?.(id);
          return { before, after: el?.hasPointerCapture?.(id) };
        } catch (err) {
          return { error: String(err) };
        }
      })()`,
    );
    // Chrome 152 headless flips hasPointerCapture on releasePointerCapture but emits no
    // lostpointercapture, so fire a non-bubbling synthetic event to exercise the capture handler.
    await evaluate(
      cdp,
      sessionId,
      `document.getElementById('touch-fire')?.dispatchEvent(
        new PointerEvent('lostpointercapture', {
          pointerId: window.__m1LostPointerId,
          bubbles: false,
          cancelable: true,
        }),
      )`,
    );
    const afterLost = await waitForTouchCleared(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchEnd', []);
    const afterLostCleanup = lostHeld
      ? await waitForTAdvance(cdp, sessionId, lostHeld.t, 0.1)
      : await readFullState(cdp, sessionId);
    check(
      'duel-touch: lostpointercapture cancels fire without shot',
      typeof lostId === 'number' &&
        !!lostHeld &&
        lostHeld.fireHeld === true &&
        lostHeld.touch.fireHeld === true &&
        (lostCapture?.before === true || lostCapture?.error !== undefined) &&
        !!afterLost &&
        afterLost.fireHeld === false &&
        afterLost.touch.fireHeld === false &&
        afterLost.touch.pointers === 0 &&
        !!afterLostCleanup &&
        afterLostCleanup.fireHeld === false &&
        afterLostCleanup.salvos === beforeLost?.salvos,
      beforeLost && afterLostCleanup
        ? JSON.stringify({
            lostId,
            lostCapture,
            heldFire: lostHeld?.fireHeld,
            afterFire: afterLost?.fireHeld,
            afterPointers: afterLost?.touch.pointers,
            salvos: [beforeLost.salvos, afterLostCleanup.salvos],
          })
        : 'missing',
    );

    const beforeCanvas = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, canvasPoint)]);
    await delay(80);
    const canvasHeld = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchEnd', []);
    const afterCanvas = canvasHeld
      ? await waitForTAdvance(cdp, sessionId, canvasHeld.t, 0.1)
      : await readFullState(cdp, sessionId);
    check(
      'duel-touch: canvas touch does not fire',
      !!canvasHeld &&
        canvasHeld.fireHeld === false &&
        !!afterCanvas &&
        afterCanvas.salvos === beforeCanvas?.salvos &&
        afterCanvas.touch.controls.length === 0,
      JSON.stringify({
        heldFire: canvasHeld?.fireHeld,
        afterFire: afterCanvas?.fireHeld,
        beforeSalvos: beforeCanvas?.salvos,
        afterSalvos: afterCanvas?.salvos,
        controls: afterCanvas?.touch.controls,
        touchFire: afterCanvas?.touch.fireHeld,
      }),
    );
    return {};
  }

  if (scenario === 'standard-reset') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('standard: reached racing phase', !!racing);
    if (!racing) return {};
    check('standard: scheme is standard', racing.touch.scheme === 'standard', racing.touch.scheme);
    checkLayout(check, 'standard', await readLayout(cdp, sessionId), 'standard');

    const slider30 = await elementPoint(cdp, sessionId, '#touch-throttle', 0.3);
    const slider80 = await elementPoint(cdp, sessionId, '#touch-throttle', 0.8);
    check('standard: slider points resolved', !!slider30 && !!slider80);
    if (!slider30 || !slider80) return {};

    await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, slider30)]);
    await delay(80);
    const sliderDown = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchMove', [touchPoint(0, slider80)]);
    await delay(80);
    const sliderMoved = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchEnd', []);
    await delay(100);
    const sliderReleased = await readFullState(cdp, sessionId);
    check(
      'standard: slider drag sets throttle ~0.3->0.8',
      !!sliderDown &&
        !!sliderMoved &&
        sliderDown.touch.throttle !== null &&
        Math.abs(sliderDown.touch.throttle - 0.3) <= 0.08 &&
        sliderMoved.touch.throttle !== null &&
        Math.abs(sliderMoved.touch.throttle - 0.8) <= 0.08,
      sliderDown && sliderMoved
        ? `down=${JSON.stringify(sliderDown.touch.throttle)} moved=${JSON.stringify(sliderMoved.touch.throttle)}`
        : 'missing',
    );
    check(
      'standard: throttle persists after release',
      !!sliderReleased &&
        sliderReleased.touch.throttle !== null &&
        Math.abs(sliderReleased.touch.throttle - 0.8) <= 0.08 &&
        sliderReleased.touch.pointers === 0,
      sliderReleased ? JSON.stringify(sliderReleased.touch) : 'missing',
    );

    const steerLeft = await elementPoint(cdp, sessionId, '#touch-steer-left');
    if (steerLeft) {
      await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, steerLeft)]);
      await delay(80);
      const held = await readFullState(cdp, sessionId);
      await sendTouch(cdp, sessionId, 'touchCancel', []);
      await delay(120);
      const cancelled = await readFullState(cdp, sessionId);
      check(
        'standard: touchCancel clears steer without stuck',
        !!held && held.touch.steer === 1 && !!cancelled && cancelled.touch.steer === 0 && cancelled.touch.pointers === 0,
        cancelled ? JSON.stringify(cancelled.touch) : 'missing',
      );

      await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, steerLeft)]);
      await delay(80);
      const beforeBlur = await readFullState(cdp, sessionId);
      await dispatchBlur(cdp, sessionId);
      const afterBlur = await waitForState(
        cdp,
        sessionId,
        (s) => s.paused && s.lifecycle.pauseReason === 'blur',
      );
      await sendTouch(cdp, sessionId, 'touchEnd', []);
      await delay(60);
      const afterBlurCleanup = await readFullState(cdp, sessionId);
      check(
        'standard: window blur auto-pauses and clears held steer',
        !!beforeBlur &&
          beforeBlur.touch.steer === 1 &&
          !!afterBlur &&
          !!afterBlurCleanup &&
          afterBlurCleanup.paused === true &&
          afterBlurCleanup.lifecycle.pauseReason === 'blur' &&
          afterBlurCleanup.lifecycle.autoPaused === true &&
          afterBlurCleanup.lifecycle.modal === 'duel-pause' &&
          afterBlurCleanup.touch.overlay === false &&
          afterBlurCleanup.touch.steer === 0 &&
          afterBlurCleanup.touch.controls.length === 0 &&
          afterBlurCleanup.touch.pointers === 0,
        afterBlurCleanup
          ? JSON.stringify({
              paused: afterBlurCleanup.paused,
              lifecycle: afterBlurCleanup.lifecycle,
              touch: afterBlurCleanup.touch,
            })
          : 'missing',
      );
      await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
      await waitForState(cdp, sessionId, (s) => !s.paused);
      await delay(80);
      const resumedBlurState = await readFullState(cdp, sessionId);
      check(
        'standard: resume after blur restores touch overlay',
        !!resumedBlurState &&
          resumedBlurState.paused === false &&
          resumedBlurState.touch.overlay === true &&
          resumedBlurState.lifecycle.modal === null,
        resumedBlurState
          ? JSON.stringify({ paused: resumedBlurState.paused, overlay: resumedBlurState.touch.overlay, lifecycle: resumedBlurState.lifecycle })
          : 'missing',
      );
    }

    const pause = await elementPoint(cdp, sessionId, '#touch-pause');
    const resumeVisible = `(() => {
      const pause = document.getElementById('duel-pause');
      const root = document.getElementById('touch-controls');
      const resume = document.getElementById('resume-btn');
      return {
        pauseHidden: pause ? pause.hidden : null,
        rootDisplay: root ? getComputedStyle(root).display : null,
        resume: resume ? resume.getBoundingClientRect().toJSON() : null,
      };
    })()`;
    if (pause) {
      await touchTap(cdp, sessionId, pause);
      await delay(140);
      const paused = await readFullState(cdp, sessionId);
      const overlay = await tryEvaluate<{ pauseHidden: boolean; rootDisplay: string }>(cdp, sessionId, resumeVisible);
      check(
        'standard: touch pause opens overlay and clears input',
        !!paused &&
          paused.paused === true &&
          paused.touch.pointers === 0 &&
          paused.touch.steer === 0 &&
          !paused.fireHeld,
        paused ? JSON.stringify({ paused: paused.paused, touch: paused.touch }) : 'missing',
      );
      check(
        'standard: touch overlay hidden under pause overlay',
        !!overlay && overlay.pauseHidden === false && overlay.rootDisplay === 'none',
        overlay ? JSON.stringify(overlay) : 'missing',
      );
      await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
      await delay(140);
      const resumed = await readFullState(cdp, sessionId);
      const resumedOverlay = await tryEvaluate<{ pauseHidden: boolean; rootDisplay: string }>(cdp, sessionId, resumeVisible);
      check(
        'standard: resume restores touch overlay',
        !!resumed &&
          resumed.paused === false &&
          !!resumedOverlay &&
          resumedOverlay.pauseHidden === true &&
          resumedOverlay.rootDisplay !== 'none',
        resumed ? JSON.stringify({ paused: resumed.paused, overlay: resumedOverlay }) : 'missing',
      );

      await touchTap(cdp, sessionId, pause);
      await delay(100);
      await evaluate(cdp, sessionId, "document.getElementById('setting-casual')?.click()");
      await delay(80);
      await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
      await delay(120);
      const toggled = await readFullState(cdp, sessionId);
      const toggledLayout = await readLayout(cdp, sessionId);
      check(
        'standard: pause casual toggle keeps current-attempt controls consistent',
        !!toggled &&
          toggled.touch.scheme === 'standard' &&
          toggledLayout?.items['touch-throttle']?.visible === true &&
          toggledLayout?.items['touch-boost']?.visible === false,
        toggled
          ? JSON.stringify({
              scheme: toggled.touch.scheme,
              slider: toggledLayout?.items['touch-throttle']?.visible,
              boost: toggledLayout?.items['touch-boost']?.visible,
            })
          : 'missing',
      );
      await touchTap(cdp, sessionId, pause);
      await delay(100);
      await evaluate(cdp, sessionId, "document.getElementById('setting-casual')?.click()");
      await delay(80);
      await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
      await delay(120);
    }

    const cameraBtn = await elementPoint(cdp, sessionId, '#touch-camera');
    const cameraResetBtn = await elementPoint(cdp, sessionId, '#touch-camera-reset');
    if (cameraBtn && cameraResetBtn) {
      const beforeCam = await readFullState(cdp, sessionId);
      await touchTap(cdp, sessionId, cameraBtn);
      await delay(100);
      const cycled = await readFullState(cdp, sessionId);
      await touchTap(cdp, sessionId, cameraResetBtn);
      await delay(100);
      const resetCam = await readFullState(cdp, sessionId);
      check(
        'standard: touch camera cycles mode',
        !!beforeCam &&
          !!cycled &&
          cycled.camera.mode !== beforeCam.camera.mode &&
          cycled.touch.cameraCycle === beforeCam.touch.cameraCycle + 1,
        beforeCam && cycled
          ? `${beforeCam.camera.mode}->${cycled.camera.mode} cycle=${cycled.touch.cameraCycle}`
          : 'missing',
      );
      check(
        'standard: touch camera reset returns chase',
        !!resetCam && resetCam.camera.mode === 'chase' && resetCam.camera.lookYaw === 0 && resetCam.camera.zoom === 1,
        resetCam ? JSON.stringify(resetCam.camera) : 'missing',
      );
    }

    const restartBtn = await elementPoint(cdp, sessionId, '#touch-restart');
    if (restartBtn) {
      const beforeRestart = await readFullState(cdp, sessionId);
      await touchTap(cdp, sessionId, restartBtn);
      await delay(60);
      const armed = await readFullState(cdp, sessionId);
      check(
        'standard: first restart tap arms confirm only',
        !!beforeRestart &&
          !!armed &&
          armed.touch.restartArmed === true &&
          armed.stageStarts === beforeRestart.stageStarts &&
          armed.restartLabel === 'CONFIRM?',
        armed ? `armed=${armed.touch.restartArmed} label=${armed.restartLabel} stageStarts=${armed.stageStarts}` : 'missing',
      );
      await tapRestartConfirm(cdp, sessionId);
      await delay(80);
      const restarted = await readFullState(cdp, sessionId);
      check(
        'standard: second restart tap restarts',
        !!beforeRestart &&
          !!restarted &&
          restarted.stageStarts === beforeRestart.stageStarts + 1 &&
          restarted.touch.restartArmed === false &&
          restarted.restartLabel === 'RESTART' &&
          restarted.phase === 'countdown',
        restarted
          ? JSON.stringify({
              stageStarts: restarted.stageStarts,
              phase: restarted.phase,
              armed: restarted.touch.restartArmed,
              label: restarted.restartLabel,
            })
          : 'missing',
      );
    }
    return {};
  }

  if (scenario === 'run-touch') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('run-touch: reached racing phase', !!racing);
    if (!racing) return {};
    check('run-touch: mode is run', racing.mode === 'run', racing.mode);
    check('run-touch: overlay visible', racing.touch.overlay === true);
    check('run-touch: scheme is standard', racing.touch.scheme === 'standard', racing.touch.scheme);
    checkLayout(check, 'run-touch', await readLayout(cdp, sessionId), 'standard');

    const slider70 = await elementPoint(cdp, sessionId, '#touch-throttle', 0.7);
    const steerRight = await elementPoint(cdp, sessionId, '#touch-steer-right');
    const fire = await elementPoint(cdp, sessionId, '#touch-fire');
    const pause = await elementPoint(cdp, sessionId, '#touch-pause');
    const camera = await elementPoint(cdp, sessionId, '#touch-camera');
    const cameraReset = await elementPoint(cdp, sessionId, '#touch-camera-reset');
    const restart = await elementPoint(cdp, sessionId, '#touch-restart');
    check(
      'run-touch: control points resolved',
      !!slider70 && !!steerRight && !!fire && !!pause && !!camera && !!cameraReset && !!restart,
    );
    if (!slider70 || !steerRight || !fire || !pause || !camera || !cameraReset || !restart) return {};

    await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, slider70)]);
    await delay(60);
    await sendTouch(cdp, sessionId, 'touchEnd', []);
    await delay(80);
    const throttle = await readFullState(cdp, sessionId);
    check(
      'run-touch: slider sets persistent throttle',
      !!throttle && throttle.touch.throttle !== null && Math.abs(throttle.touch.throttle - 0.7) <= 0.08,
      throttle ? JSON.stringify(throttle.touch) : 'missing',
    );

    await prepareShot(cdp, sessionId);
    const beforeCombo = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, steerRight), touchPoint(1, fire)]);
    await delay(140);
    const combo = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchEnd', []);
    const afterCombo = beforeCombo
      ? await waitForSalvos(cdp, sessionId, beforeCombo.salvos)
      : await readFullState(cdp, sessionId);
    check(
      'run-touch: steer-right + fire simultaneous active',
      !!combo &&
        combo.touch.steer === -1 &&
        combo.touch.fireHeld === true &&
        combo.touch.pointers === 2 &&
        combo.fireHeld === true,
      combo ? JSON.stringify(combo.touch) : 'missing',
    );
    check(
      'run-touch: release queues one salvo and clears state',
      !!beforeCombo &&
        !!afterCombo &&
        afterCombo.touch.steer === 0 &&
        afterCombo.fireHeld === false &&
        afterCombo.salvos === beforeCombo.salvos + 1 &&
        afterCombo.shotsByType.normal + afterCombo.shotsByType.double ===
          beforeCombo.shotsByType.normal + beforeCombo.shotsByType.double + 1,
      beforeCombo && afterCombo
        ? `salvos ${beforeCombo.salvos}->${afterCombo.salvos}`
        : 'missing',
    );

    await touchTap(cdp, sessionId, pause);
    await delay(140);
    const paused = await readFullState(cdp, sessionId);
    check(
      'run-touch: pause touch opens pause overlay',
      !!paused && paused.paused === true && paused.touch.pointers === 0,
      paused ? JSON.stringify({ paused: paused.paused, touch: paused.touch }) : 'missing',
    );
    await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
    await delay(140);
    const resumed = await readFullState(cdp, sessionId);
    check('run-touch: resume closes pause', !!resumed && resumed.paused === false);

    const beforeCam = await readFullState(cdp, sessionId);
    await touchTap(cdp, sessionId, camera);
    await delay(100);
    const cycled = await readFullState(cdp, sessionId);
    await touchTap(cdp, sessionId, cameraReset);
    await delay(100);
    const resetCam = await readFullState(cdp, sessionId);
    check(
      'run-touch: camera cycle and reset work',
      !!beforeCam &&
        !!cycled &&
        cycled.camera.mode !== beforeCam.camera.mode &&
        !!resetCam &&
        resetCam.camera.mode === 'chase' &&
        resetCam.touch.cameraCycle === beforeCam.touch.cameraCycle + 1,
      cycled && resetCam ? `${beforeCam?.camera.mode}->${cycled.camera.mode}->${resetCam.camera.mode}` : 'missing',
    );

    const beforeRestart = await readFullState(cdp, sessionId);
    await touchTap(cdp, sessionId, restart);
    await delay(60);
    const armed = await readFullState(cdp, sessionId);
    await tapRestartConfirm(cdp, sessionId);
    await delay(80);
    const afterRestart = await readFullState(cdp, sessionId);
    check(
      'run-touch: restart confirms current stage only',
      !!beforeRestart &&
        !!armed &&
        armed.touch.restartArmed === true &&
        armed.stageStarts === beforeRestart.stageStarts &&
        !!afterRestart &&
        afterRestart.touch.restartArmed === false &&
        afterRestart.stageStarts === beforeRestart.stageStarts + 1 &&
        afterRestart.runStage === beforeRestart.runStage &&
        (afterRestart.phase === 'countdown' || afterRestart.phase === 'racing'),
      beforeRestart && afterRestart
        ? JSON.stringify({
            armed: armed?.touch.restartArmed,
            stageStarts: [beforeRestart.stageStarts, afterRestart.stageStarts],
            runStage: afterRestart.runStage,
            phase: afterRestart.phase,
            afterArmed: afterRestart.touch.restartArmed,
          })
        : 'missing',
    );
    return {};
  }

  if (scenario === 'rotation') {
    const initial = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.rotateOverlay && s.layout.portrait,
    );
    const layoutPortrait = await readLayout(cdp, sessionId);
    const uiPortrait = await readUi(cdp, sessionId);
    check(
      'rotation: portrait auto-pauses with rotate overlay',
      !!initial &&
        initial.paused === true &&
        initial.lifecycle.pauseReason === 'rotate' &&
        initial.lifecycle.rotateOverlay === true &&
        initial.lifecycle.modal === 'rotate-overlay',
      initial ? JSON.stringify({ paused: initial.paused, lifecycle: initial.lifecycle }) : 'missing',
    );
    check(
      'rotation: portrait overlay hides touch controls',
      !!layoutPortrait &&
        layoutPortrait.scrollWidth <= layoutPortrait.viewport.w &&
        (layoutPortrait.root?.hidden === true || layoutPortrait.root?.display === 'none') &&
        !!uiPortrait &&
        rectInsideViewport(uiPortrait.rects.rotateBtn, uiPortrait.viewport) &&
        (uiPortrait.rects.rotateBtn?.h ?? 0) >= 44,
      uiPortrait ? JSON.stringify(uiPortrait.rects.rotateBtn) : 'missing',
    );

    await setViewport(cdp, sessionId, 844, 390, 3, true);
    const rotated = await waitForState(
      cdp,
      sessionId,
      (s) =>
        s.layout.width === 844 &&
        s.layout.height === 390 &&
        s.lifecycle.rotateOverlay === false &&
        s.lifecycle.modal === 'duel-pause',
    );
    check(
      'rotation: landscape keeps paused with resume prompt',
      !!rotated &&
        rotated.paused === true &&
        rotated.lifecycle.pauseReason === 'rotate' &&
        rotated.lifecycle.resumePrompt === true &&
        rotated.lifecycle.modal === 'duel-pause' &&
        rotated.lifecycle.activeElement === 'resume-btn',
      rotated ? JSON.stringify({ paused: rotated.paused, lifecycle: rotated.lifecycle }) : 'missing',
    );
    await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
    const resumed = await waitForState(cdp, sessionId, (s) => !s.paused && s.touch.overlay);
    await delay(200);
    const layout = await readLayout(cdp, sessionId);
    check(
      'rotation: resume after landscape resumes game',
      !!resumed && resumed.paused === false && resumed.lifecycle.modal === null,
      resumed ? JSON.stringify({ paused: resumed.paused, lifecycle: resumed.lifecycle }) : 'missing',
    );
    check(
      'rotation: viewport rotated to 844x390',
      !!layout && layout.viewport.w === 844 && layout.viewport.h === 390,
      layout ? JSON.stringify(layout.viewport) : 'missing',
    );
    checkLayout(check, 'rotation-landscape', layout, 'standard');
    return { screenshotWidth: 844 * 3, screenshotHeight: 390 * 3 };
  }

  if (scenario === 'rotate-portrait') {
    const state = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.rotateOverlay && s.lifecycle.modal === 'rotate-overlay',
    );
    const ui = await readUi(cdp, sessionId);
    const layout = await readLayout(cdp, sessionId);
    check(
      'rotate-portrait: auto-paused in portrait',
      !!state &&
        state.paused === true &&
        state.lifecycle.pauseReason === 'rotate' &&
        state.lifecycle.autoPaused === true,
      state ? JSON.stringify(state.lifecycle) : 'missing',
    );
    check(
      'rotate-portrait: rotate dialog active with inert backdrop',
      !!state &&
        state.lifecycle.rotateOverlay === true &&
        state.lifecycle.modal === 'rotate-overlay' &&
        state.lifecycle.inertCount > 0 &&
        state.lifecycle.activeElement === 'rotate-pause-btn',
      state ? JSON.stringify(state.lifecycle) : 'missing',
    );
    check(
      'rotate-portrait: touch controls hidden and no overflow',
      !!state &&
        state.touch.overlay === false &&
        !!layout &&
        layout.scrollWidth <= layout.viewport.w &&
        (layout.root?.hidden === true || layout.root?.display === 'none'),
      layout ? JSON.stringify({ scrollWidth: layout.scrollWidth, root: layout.root }) : 'missing',
    );
    const panel = ui?.rects.rotatePanel;
    const btn = ui?.rects.rotateBtn;
    check(
      'rotate-portrait: rotate panel and button fit viewport',
      !!ui &&
        rectInsideViewport(panel, ui.viewport) &&
        rectInsideViewport(btn, ui.viewport) &&
        (btn?.w ?? 0) >= 44 &&
        (btn?.h ?? 0) >= 44,
      ui ? JSON.stringify({ panel, btn }) : 'missing',
    );
    if (ui) {
      checkFontsMin(check, 'rotate-portrait', ui, ['rotateTitle', 'rotateDesc', 'rotateBtn']);
      check(
        'rotate-portrait: live status announces rotation pause outside inert',
        typeof ui.styles.srStatus === 'string' &&
          ui.styles.srStatus.includes('Rotate device') &&
          ui.styles.srStatusInert === false,
        JSON.stringify({ sr: ui.styles.srStatus, inert: ui.styles.srStatusInert }),
      );
    }
    return {};
  }

  if (scenario === 'rotate-duel') {
    const pausedPortrait = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.rotateOverlay && s.lifecycle.modal === 'rotate-overlay',
    );
    check(
      'rotate-duel: portrait auto-pauses with rotate overlay',
      !!pausedPortrait &&
        pausedPortrait.lifecycle.pauseReason === 'rotate' &&
        pausedPortrait.lifecycle.autoPaused === true &&
        pausedPortrait.lifecycle.inertCount > 0 &&
        pausedPortrait.lifecycle.activeElement === 'rotate-pause-btn',
      pausedPortrait ? JSON.stringify(pausedPortrait.lifecycle) : 'missing',
    );
    check(
      'rotate-duel: touch overlay hidden under rotate overlay',
      !!pausedPortrait && pausedPortrait.touch.overlay === false,
      pausedPortrait ? String(pausedPortrait.touch.overlay) : 'missing',
    );

    await evaluate(cdp, sessionId, "document.getElementById('rotate-pause-btn')?.click()");
    const menu = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.pauseReason === 'user' && s.lifecycle.modal === 'duel-pause',
    );
    const uiMenu = await readUi(cdp, sessionId);
    check(
      'rotate-duel: portrait pause menu opens from rotate overlay',
      !!menu &&
        menu.lifecycle.rotateOverlay === false &&
        menu.lifecycle.resumePrompt === false &&
        menu.lifecycle.activeElement === 'resume-btn',
      menu ? JSON.stringify(menu.lifecycle) : 'missing',
    );
    if (uiMenu) {
      checkPauseOverlay(check, 'rotate-duel', uiMenu, true);
      checkFontsMin(check, 'rotate-duel', uiMenu, ['pauseControlsTouch', 'pauseLabel', 'segBtn'], 12);
    }

    await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
    const backToRotate = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.rotateOverlay && s.lifecycle.modal === 'rotate-overlay',
    );
    check(
      'rotate-duel: resume in portrait returns to rotate overlay',
      !!backToRotate &&
        backToRotate.paused === true &&
        backToRotate.lifecycle.pauseReason === 'rotate',
      backToRotate ? JSON.stringify(backToRotate.lifecycle) : 'missing',
    );

    await setViewport(cdp, sessionId, 844, 390, 3, true);
    const landscapePrompt = await waitForState(
      cdp,
      sessionId,
      (s) =>
        s.layout.width === 844 &&
        s.layout.height === 390 &&
        s.lifecycle.rotateOverlay === false &&
        s.lifecycle.modal === 'duel-pause',
    );
    check(
      'rotate-duel: landscape shows deliberate resume prompt',
      !!landscapePrompt &&
        landscapePrompt.paused === true &&
        landscapePrompt.lifecycle.resumePrompt === true &&
        landscapePrompt.lifecycle.pauseReason === 'rotate' &&
        landscapePrompt.lifecycle.activeElement === 'resume-btn',
      landscapePrompt ? JSON.stringify(landscapePrompt.lifecycle) : 'missing',
    );
    const uiPrompt = await readUi(cdp, sessionId);
    if (uiPrompt) {
      checkPauseOverlay(check, 'rotate-duel-prompt', uiPrompt, true);
      const resume = uiPrompt.rects.resume;
      check(
        'rotate-duel: landscape resume button in viewport',
        rectInsideViewport(resume, uiPrompt.viewport),
        resume ? JSON.stringify(resume) : 'missing',
      );
      checkTouchHudClear(check, 'rotate-duel', uiPrompt);
      checkFontsMin(check, 'rotate-duel', uiPrompt, [
        'touchBtn',
        'topBtn',
        'hullLabel',
        'broadsideLabel',
        'sideState',
      ]);
      check(
        'rotate-duel: live status announces landscape pause prompt',
        typeof uiPrompt.styles.srStatus === 'string' && uiPrompt.styles.srStatus.includes('Resume'),
        String(uiPrompt.styles.srStatus),
      );
    }

    await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
    const resumed = await waitForState(cdp, sessionId, (s) => !s.paused && s.touch.overlay);
    check(
      'rotate-duel: tap resume resumes landscape game',
      !!resumed && resumed.lifecycle.modal === null && resumed.lifecycle.inertCount === 0,
      resumed ? JSON.stringify(resumed.lifecycle) : 'missing',
    );
    const layoutAfterResume = await readLayout(cdp, sessionId);
    const uiAfterResume = await readUi(cdp, sessionId);
    checkLayout(check, 'rotate-resume', layoutAfterResume, 'casual');
    if (uiAfterResume) {
      checkTouchHudClear(check, 'rotate-resume', uiAfterResume);
      checkFontsMin(check, 'rotate-resume', uiAfterResume, [
        'touchBtn',
        'hullLabel',
        'hullValue',
        'broadsideLabel',
        'sideState',
      ]);
    }

    await setViewport(cdp, sessionId, 390, 844, 3, true);
    const repaused = await waitForState(
      cdp,
      sessionId,
      (s) =>
        s.layout.width === 390 &&
        s.layout.height === 844 &&
        s.paused &&
        s.lifecycle.rotateOverlay &&
        s.lifecycle.modal === 'rotate-overlay',
    );
    check(
      'rotate-duel: rotating back to portrait re-pauses',
      !!repaused &&
        repaused.lifecycle.pauseReason === 'rotate' &&
        repaused.touch.overlay === false &&
        repaused.lifecycle.activeElement === 'rotate-pause-btn',
      repaused ? JSON.stringify(repaused.lifecycle) : 'missing',
    );
    return {};
  }

  if (scenario === 'rotate-run') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('rotate-run: reached racing phase', !!racing);
    if (!racing) return {};
    check('rotate-run: mode is run', racing.mode === 'run', racing.mode);
    checkLayout(check, 'rotate-run', await readLayout(cdp, sessionId), 'standard');

    const steerRight = await elementPoint(cdp, sessionId, '#touch-steer-right');
    check('rotate-run: steer control point resolved', !!steerRight);
    if (steerRight) {
      await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, steerRight)]);
      await delay(100);
    }
    const held = await readFullState(cdp, sessionId);
    await setViewport(cdp, sessionId, 390, 844, 3, true);
    const portrait = await waitForState(
      cdp,
      sessionId,
      (s) => s.layout.portrait && s.paused && s.lifecycle.rotateOverlay && s.lifecycle.modal === 'rotate-overlay',
    );
    await sendTouch(cdp, sessionId, 'touchEnd', []);
    await delay(80);
    const portraitClean = await readFullState(cdp, sessionId);
    check(
      'rotate-run: rotate to portrait auto-pauses and clears input',
      !!held &&
        held.touch.steer === -1 &&
        !!portrait &&
        !!portraitClean &&
        portraitClean.paused === true &&
        portraitClean.lifecycle.pauseReason === 'rotate' &&
        portraitClean.touch.steer === 0 &&
        portraitClean.touch.pointers === 0 &&
        portraitClean.touch.overlay === false,
      portraitClean
        ? JSON.stringify({ paused: portraitClean.paused, lifecycle: portraitClean.lifecycle, touch: portraitClean.touch })
        : 'missing',
    );
    const uiPortrait = await readUi(cdp, sessionId);
    check(
      'rotate-run: portrait rotate overlay fits viewport',
      !!uiPortrait &&
        rectInsideViewport(uiPortrait.rects.rotatePanel, uiPortrait.viewport) &&
        rectInsideViewport(uiPortrait.rects.rotateBtn, uiPortrait.viewport) &&
        (uiPortrait.rects.rotateBtn?.h ?? 0) >= 44,
      uiPortrait ? JSON.stringify(uiPortrait.rects.rotateBtn) : 'missing',
    );

    await setViewport(cdp, sessionId, 844, 390, 3, true);
    const prompt = await waitForState(
      cdp,
      sessionId,
      (s) =>
        s.layout.width === 844 &&
        s.layout.height === 390 &&
        s.lifecycle.rotateOverlay === false &&
        s.lifecycle.modal === 'duel-pause',
    );
    check(
      'rotate-run: landscape shows resume prompt without auto-resume',
      !!prompt &&
        prompt.paused === true &&
        prompt.lifecycle.resumePrompt === true &&
        prompt.lifecycle.pauseReason === 'rotate' &&
        prompt.runStage === racing.runStage &&
        prompt.lifecycle.activeElement === 'resume-btn',
      prompt ? JSON.stringify({ paused: prompt.paused, lifecycle: prompt.lifecycle, runStage: prompt.runStage }) : 'missing',
    );
    const uiPrompt = await readUi(cdp, sessionId);
    if (uiPrompt) {
      checkPauseOverlay(check, 'rotate-run-prompt', uiPrompt, true, false);
      checkTouchHudClear(check, 'rotate-run', uiPrompt);
    }
    await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
    const resumed = await waitForState(cdp, sessionId, (s) => !s.paused && s.touch.overlay);
    const beforeAdvance = await readFullState(cdp, sessionId);
    const advanced = beforeAdvance
      ? await waitForTAdvance(cdp, sessionId, beforeAdvance.t, 0.05)
      : null;
    check(
      'rotate-run: resume continues run from same stage',
      !!resumed &&
        !!advanced &&
        advanced.stageStarts === racing.stageStarts &&
        advanced.runStage === racing.runStage &&
        advanced.t > (beforeAdvance?.t ?? 0),
      advanced
        ? JSON.stringify({ stageStarts: advanced.stageStarts, runStage: advanced.runStage, t: advanced.t })
        : 'missing',
    );

    const probe = await probeSafeArea(cdp, sessionId);
    const env = probe.env;
    const probeApplied =
      probe.supported &&
      !!env &&
      Math.abs(env.top - 30) <= 1 &&
      Math.abs(env.left - 44) <= 1 &&
      Math.abs(env.right - 44) <= 1 &&
      Math.abs(env.bottom - 20) <= 1;
    if (probeApplied && env) {
      await delay(80);
      const uiSafe = await readUi(cdp, sessionId);
      if (uiSafe) {
        const top = unionRect([
          uiSafe.rects.topPause,
          uiSafe.rects.topCam,
          uiSafe.rects.topReset,
          uiSafe.rects.topRestart,
        ]);
        const hulls = uiSafe.rects.hulls;
        const runHud = uiSafe.rects.runHud;
        const left = uiSafe.rects.left;
        const fire = uiSafe.rects.fire;
        check('rotate-run: safe-area insets emulate via CDP', true, JSON.stringify(env));
        check(
          'rotate-run: run HUD, hulls and controls respect emulated safe-area insets',
          !!top &&
            !!hulls &&
            !!runHud &&
            !!left &&
            !!fire &&
            top.y >= 30 + 24 - 1 &&
            runHud.y >= 30 + 8 - 1 &&
            runHud.x >= 44 + 8 &&
            runHud.x + runHud.w <= uiSafe.viewport.w - 44 - 176 + 1 &&
            hulls.y >= 30 + 44 - 1 &&
            hulls.x >= 44 + 12 - 1 &&
            hulls.x + hulls.w <= uiSafe.viewport.w - 44 - 176 + 1 &&
            left.x >= 44 + 24 - 1 &&
            left.y + left.h <= uiSafe.viewport.h - 20 - 24 + 1 &&
            fire.x + fire.w <= uiSafe.viewport.w - 44 - 24 + 1 &&
            fire.y + fire.h <= uiSafe.viewport.h - 20 - 24 + 1,
          JSON.stringify({ env, top, hulls, runHud, left, fire, vp: uiSafe.viewport }),
        );
        checkTouchHudClear(check, 'rotate-run-safe', uiSafe);
      }
      await clearSafeArea(cdp, sessionId);
      await delay(120);
    } else {
      const cssEnv = await tryEvaluate<Record<string, boolean>>(
        cdp,
        sessionId,
        `(() => {
          const text = [...document.styleSheets].flatMap((sheet) => {
            try { return [...sheet.cssRules].map((rule) => rule.cssText); } catch { return []; }
          }).join('\n');
          return {
            top: text.includes('env(safe-area-inset-top)'),
            right: text.includes('env(safe-area-inset-right)'),
            bottom: text.includes('env(safe-area-inset-bottom)'),
            left: text.includes('env(safe-area-inset-left)'),
          };
        })()`,
      );
      check(
        'rotate-run: safe-area env() CSS fallback present',
        !!cssEnv && cssEnv.top && cssEnv.right && cssEnv.bottom && cssEnv.left,
        JSON.stringify({ probe, cssEnv }),
      );
    }
    return {};
  }

  if (scenario === 'lifecycle') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('lifecycle: reached racing phase', !!racing);
    if (!racing) return {};
    checkLayout(check, 'lifecycle', await readLayout(cdp, sessionId), 'casual');
    const steerLeft = await elementPoint(cdp, sessionId, '#touch-steer-left');
    const fire = await elementPoint(cdp, sessionId, '#touch-fire');
    check('lifecycle: touch points resolved', !!steerLeft && !!fire);
    if (steerLeft && fire) {
      await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, steerLeft), touchPoint(1, fire)]);
      await delay(120);
    }
    const held = await readFullState(cdp, sessionId);
    await dispatchBlur(cdp, sessionId);
    const blurred = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.pauseReason === 'blur',
    );
    await sendTouch(cdp, sessionId, 'touchEnd', []);
    await delay(120);
    const afterBlur = await readFullState(cdp, sessionId);
    check(
      'lifecycle: blur auto-pauses and clears touch input without shot',
      !!held &&
        held.touch.steer === 1 &&
        held.touch.fireHeld === true &&
        !!blurred &&
        !!afterBlur &&
        afterBlur.paused === true &&
        afterBlur.lifecycle.pauseReason === 'blur' &&
        afterBlur.lifecycle.autoPaused === true &&
        afterBlur.lifecycle.modal === 'duel-pause' &&
        afterBlur.lifecycle.inertCount > 0 &&
        afterBlur.lifecycle.activeElement === 'resume-btn' &&
        afterBlur.touch.overlay === false &&
        afterBlur.touch.steer === 0 &&
        afterBlur.touch.fireHeld === false &&
        afterBlur.fireHeld === false &&
        afterBlur.touch.pointers === 0 &&
        afterBlur.salvos === held.salvos,
      afterBlur
        ? JSON.stringify({
            paused: afterBlur.paused,
            lifecycle: afterBlur.lifecycle,
            tool: { steer: afterBlur.touch.steer, fireHeld: afterBlur.fireHeld, salvos: [held?.salvos, afterBlur.salvos] },
          })
        : 'missing',
    );

    const uiBlur = await readUi(cdp, sessionId);
    check(
      'lifecycle: blur auto-pause announces via live status',
      !!uiBlur &&
        typeof uiBlur.styles.srStatus === 'string' &&
        uiBlur.styles.srStatus.includes('Game paused') &&
        uiBlur.styles.srStatusInert === false,
      uiBlur ? JSON.stringify({ sr: uiBlur.styles.srStatus, inert: uiBlur.styles.srStatusInert }) : 'missing',
    );
    await evaluate(cdp, sessionId, "window.dispatchEvent(new Event('focus'))");
    await delay(120);
    const afterFocus = await readFullState(cdp, sessionId);
    check(
      'lifecycle: focus does not auto-resume',
      !!afterFocus && afterFocus.paused === true && afterFocus.lifecycle.pauseReason === 'blur',
      afterFocus ? JSON.stringify(afterFocus.lifecycle) : 'missing',
    );
    await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
    const resumedAfterBlur = await waitForState(cdp, sessionId, (s) => !s.paused && s.touch.overlay);
    check(
      'lifecycle: deliberate resume after blur restores controls',
      !!resumedAfterBlur && resumedAfterBlur.lifecycle.modal === null && resumedAfterBlur.touch.overlay === true,
      resumedAfterBlur ? JSON.stringify(resumedAfterBlur.lifecycle) : 'missing',
    );

    const pausePoint = await elementPoint(cdp, sessionId, '#touch-pause');
    if (pausePoint) {
      await touchTap(cdp, sessionId, pausePoint);
      const userPaused = await waitForState(
        cdp,
        sessionId,
        (s) => s.paused && s.lifecycle.pauseReason === 'user' && s.lifecycle.modal === 'duel-pause',
      );
      await dispatchBlur(cdp, sessionId);
      await delay(120);
      const stillUser = await readFullState(cdp, sessionId);
      check(
        'lifecycle: blur while user-paused keeps state',
        !!userPaused &&
          !!stillUser &&
          stillUser.paused === true &&
          stillUser.lifecycle.pauseReason === 'user' &&
          stillUser.lifecycle.resumePrompt === false &&
          stillUser.lifecycle.modal === 'duel-pause',
        stillUser ? JSON.stringify(stillUser.lifecycle) : 'missing',
      );
      await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
      const resumedUser = await waitForState(cdp, sessionId, (s) => !s.paused && s.touch.overlay);
      check('lifecycle: user pause resumes normally', !!resumedUser && resumedUser.lifecycle.modal === null);
    }

    await setSyntheticHidden(cdp, sessionId, true);
    const hiddenState = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.pauseReason === 'hidden',
    );
    check(
      'lifecycle: visibility hidden auto-pauses',
      !!hiddenState &&
        hiddenState.paused === true &&
        hiddenState.lifecycle.autoPaused === true &&
        hiddenState.lifecycle.modal === 'duel-pause' &&
        hiddenState.touch.overlay === false &&
        hiddenState.touch.pointers === 0,
      hiddenState ? JSON.stringify(hiddenState.lifecycle) : 'missing',
    );
    const uiHidden = await readUi(cdp, sessionId);
    check(
      'lifecycle: visibility hidden auto-pause announces via live status',
      !!uiHidden &&
        typeof uiHidden.styles.srStatus === 'string' &&
        uiHidden.styles.srStatus.includes('Game paused') &&
        uiHidden.styles.srStatusInert === false,
      uiHidden ? JSON.stringify({ sr: uiHidden.styles.srStatus, inert: uiHidden.styles.srStatusInert }) : 'missing',
    );
    await setSyntheticHidden(cdp, sessionId, false);
    await delay(150);
    const visibleState = await readFullState(cdp, sessionId);
    check(
      'lifecycle: returning visible does not auto-resume',
      !!visibleState &&
        visibleState.paused === true &&
        visibleState.lifecycle.pauseReason === 'hidden' &&
        visibleState.lifecycle.modal === 'duel-pause',
      visibleState ? JSON.stringify(visibleState.lifecycle) : 'missing',
    );
    await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
    const resumedHidden = await waitForState(cdp, sessionId, (s) => !s.paused && s.touch.overlay);
    check(
      'lifecycle: deliberate resume after hidden resumes game',
      !!resumedHidden && resumedHidden.lifecycle.modal === null && resumedHidden.lifecycle.inertCount === 0,
      resumedHidden ? JSON.stringify(resumedHidden.lifecycle) : 'missing',
    );

    await dispatchBlur(cdp, sessionId);
    const blurAgain = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.pauseReason === 'blur',
    );
    await setSyntheticHidden(cdp, sessionId, true);
    const upgraded = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.pauseReason === 'hidden',
    );
    await setSyntheticHidden(cdp, sessionId, false);
    await delay(120);
    const upgradedVisible = await readFullState(cdp, sessionId);
    check(
      'lifecycle: hidden upgrades blur auto-pause reason',
      !!blurAgain &&
        !!upgraded &&
        !!upgradedVisible &&
        upgradedVisible.paused === true &&
        upgradedVisible.lifecycle.pauseReason === 'hidden' &&
        upgradedVisible.lifecycle.lastAutoPauseReason === 'hidden' &&
        upgradedVisible.lifecycle.modal === 'duel-pause',
      upgradedVisible ? JSON.stringify(upgradedVisible.lifecycle) : 'missing',
    );
    await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
    const resumedUpgraded = await waitForState(cdp, sessionId, (s) => !s.paused && s.touch.overlay);
    check(
      'lifecycle: resume after hidden-upgraded pause restores controls',
      !!resumedUpgraded && resumedUpgraded.lifecycle.modal === null && resumedUpgraded.lifecycle.inertCount === 0,
      resumedUpgraded ? JSON.stringify(resumedUpgraded.lifecycle) : 'missing',
    );

    await evaluate(cdp, sessionId, "window.dispatchEvent(new Event('pagehide'))");
    const pageHidden = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.pauseReason === 'hidden' && s.loop.running === false && s.lifecycle.modal === 'duel-pause',
      4000,
    );
    check(
      'lifecycle: pagehide auto-pauses hidden and stops loop',
      !!pageHidden && pageHidden.touch.pointers === 0 && pageHidden.lifecycle.autoPaused === true,
      pageHidden ? JSON.stringify({ lifecycle: pageHidden.lifecycle, loop: pageHidden.loop, touch: pageHidden.touch }) : 'missing',
    );
    const frozenT = pageHidden?.t ?? -1;
    await evaluate(cdp, sessionId, "window.dispatchEvent(new Event('pageshow'))");
    await delay(150);
    const pageShown = await readFullState(cdp, sessionId);
    check(
      'lifecycle: pageshow keeps deliberate resume prompt and stopped loop',
      !!pageShown &&
        pageShown.paused === true &&
        pageShown.lifecycle.pauseReason === 'hidden' &&
        pageShown.lifecycle.modal === 'duel-pause' &&
        pageShown.loop.running === false &&
        pageShown.t === frozenT,
      pageShown ? JSON.stringify({ lifecycle: pageShown.lifecycle, loop: pageShown.loop, t: [frozenT, pageShown.t] }) : 'missing',
    );
    await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
    const pageResumed = await waitForState(cdp, sessionId, (s) => !s.paused && s.loop.running === true && s.t > frozenT, 3000);
    check(
      'lifecycle: resume after pageshow restarts loop with fresh clock',
      !!pageResumed && pageResumed.lifecycle.modal === null,
      pageResumed ? JSON.stringify({ lifecycle: pageResumed.lifecycle, loop: pageResumed.loop, t: pageResumed.t }) : 'missing',
    );

    await evaluate(cdp, sessionId, "document.dispatchEvent(new Event('freeze'))");
    const frozen = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.pauseReason === 'hidden' && s.loop.running === false && s.lifecycle.modal === 'duel-pause',
      4000,
    );
    check('lifecycle: freeze auto-pauses hidden and stops loop', !!frozen, frozen ? JSON.stringify(frozen.lifecycle) : 'missing');
    await evaluate(cdp, sessionId, "document.dispatchEvent(new Event('resume'))");
    await delay(150);
    const thawed = await readFullState(cdp, sessionId);
    check(
      'lifecycle: resume event keeps pause prompt and stopped loop',
      !!thawed &&
        thawed.paused === true &&
        thawed.lifecycle.pauseReason === 'hidden' &&
        thawed.lifecycle.modal === 'duel-pause' &&
        thawed.loop.running === false,
      thawed ? JSON.stringify({ lifecycle: thawed.lifecycle, loop: thawed.loop }) : 'missing',
    );
    await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
    const thawedResumed = await waitForState(cdp, sessionId, (s) => !s.paused && s.loop.running === true, 3000);
    check('lifecycle: resume after freeze restarts loop', !!thawedResumed && thawedResumed.lifecycle.modal === null);
    return {};
  }

  if (scenario === 'resize') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('resize: reached racing phase', !!racing);
    if (!racing) return {};
    const initial = await readFullState(cdp, sessionId);
    const initialResizeCount = initial?.layout.resizeCount ?? -1;
    const rendererMatches = (state: FullGameState | null, w: number, h: number): boolean =>
      !!state &&
      Math.abs(state.layout.width - w) <= 1 &&
      Math.abs(state.layout.height - h) <= 1 &&
      Math.abs(state.layout.canvas.clientWidth - w) <= 1 &&
      Math.abs(state.layout.canvas.clientHeight - h) <= 1 &&
      Math.abs(state.layout.renderer.width - Math.round(w * state.layout.renderer.pixelRatio)) <= 1 &&
      Math.abs(state.layout.renderer.height - Math.round(h * state.layout.renderer.pixelRatio)) <= 1 &&
      Math.abs(state.layout.cameraAspect - w / h) < 0.02;
    check(
      'resize: initial renderer matches viewport',
      rendererMatches(initial, 844, 390),
      initial ? JSON.stringify(initial.layout) : 'missing',
    );
    check(
      'resize: layout reads visualViewport dimensions',
      !!initial &&
        initial.layout.source === 'visualViewport' &&
        !!initial.layout.visualViewport &&
        Math.abs(initial.layout.visualViewport.width - initial.layout.width) <= 1 &&
        Math.abs(initial.layout.visualViewport.height - initial.layout.height) <= 1,
      initial ? JSON.stringify({ source: initial.layout.source, vv: initial.layout.visualViewport }) : 'missing',
    );
    await setViewport(cdp, sessionId, 932, 430, 3, true);
    const duringDebounce = await readFullState(cdp, sessionId);
    check(
      'resize: debounce defers renderer update',
      !!duringDebounce &&
        duringDebounce.layout.resizeCount === initialResizeCount &&
        !rendererMatches(duringDebounce, 932, 430),
      duringDebounce ? JSON.stringify(duringDebounce.layout) : 'missing',
    );
    const resized1 = await waitForState(
      cdp,
      sessionId,
      (s) => rendererMatches(s, 932, 430),
      2500,
    );
    check(
      'resize: 932x430 debounced renderer update',
      rendererMatches(resized1, 932, 430),
      resized1 ? JSON.stringify(resized1.layout) : 'missing',
    );
    check(
      'resize: debounced update runs once',
      !!resized1 && resized1.layout.resizeCount === initialResizeCount + 1,
      resized1 ? `resizeCount=${resized1.layout.resizeCount} initial=${initialResizeCount}` : 'missing',
    );
    check(
      'resize: game state preserved across resize',
      !!initial &&
        !!resized1 &&
        resized1.phase === initial.phase &&
        resized1.stageStarts === initial.stageStarts &&
        resized1.runStage === initial.runStage &&
        resized1.sessionTime >= initial.sessionTime,
      resized1
        ? JSON.stringify({
            phase: [initial?.phase, resized1.phase],
            stageStarts: [initial?.stageStarts, resized1.stageStarts],
            sessionTime: [initial?.sessionTime, resized1.sessionTime],
          })
        : 'missing',
    );
    const beforeAdvance = resized1;
    const advanced = beforeAdvance
      ? await waitForTAdvance(cdp, sessionId, beforeAdvance.t, 0.05)
      : null;
    check(
      'resize: loop continues after debounce',
      !!advanced && advanced.t > (beforeAdvance?.t ?? 0),
      advanced ? `t=${advanced.t}` : 'missing',
    );
    await evaluate(
      cdp,
      sessionId,
      "window.dispatchEvent(new Event('resize')); window.visualViewport?.dispatchEvent(new Event('resize'));",
    );
    await delay(220);
    const sameSize = await readFullState(cdp, sessionId);
    check(
      'resize: same-size resize ignored',
      !!sameSize && !!resized1 && sameSize.layout.resizeCount === resized1.layout.resizeCount,
      sameSize && resized1
        ? `resizeCount=${sameSize.layout.resizeCount} before=${resized1.layout.resizeCount}`
        : 'missing',
    );

    await setViewport(cdp, sessionId, 1024, 768, 2, true);
    const resized2 = await waitForState(
      cdp,
      sessionId,
      (s) => rendererMatches(s, 1024, 768),
      2500,
    );
    check(
      'resize: 1024x768 tablet landscape renderer update',
      rendererMatches(resized2, 1024, 768),
      resized2 ? JSON.stringify(resized2.layout) : 'missing',
    );
    check(
      'resize: second debounced update runs once',
      !!resized2 && !!resized1 && resized2.layout.resizeCount === resized1.layout.resizeCount + 1,
      resized2 && resized1
        ? `resizeCount=${resized2.layout.resizeCount} before=${resized1.layout.resizeCount}`
        : 'missing',
    );
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 }, sessionId, 5000);
    await delay(120);
    const zoomInfo = await tryEvaluate<{ scale: number; innerW: number; innerH: number }>(
      cdp,
      sessionId,
      `({
        scale: window.visualViewport?.scale ?? 1,
        innerW: window.innerWidth,
        innerH: window.innerHeight,
      })`,
    );
    const zoomed = await readFullState(cdp, sessionId);
    if (zoomInfo && zoomInfo.scale > 1.05) {
      check(
        'resize: pinch zoom keeps layout viewport size',
        !!zoomed &&
          zoomed.layout.source === 'window' &&
          Math.abs(zoomed.layout.width - zoomInfo.innerW) <= 1 &&
          Math.abs(zoomed.layout.height - zoomInfo.innerH) <= 1 &&
          Math.abs(zoomed.layout.cameraAspect - zoomInfo.innerW / zoomInfo.innerH) < 0.02,
        zoomed ? JSON.stringify({ zoomInfo, layout: zoomed.layout }) : 'missing',
      );
    }
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 }, sessionId, 5000);
    await delay(160);
    check(
      'resize: state preserved through second resize',
      !!resized2 &&
        !!initial &&
        resized2.phase === initial.phase &&
        resized2.stageStarts === initial.stageStarts &&
        resized2.touch.overlay === true,
      resized2 ? JSON.stringify({ phase: resized2.phase, stageStarts: resized2.stageStarts, overlay: resized2.touch.overlay }) : 'missing',
    );
    await setViewport(cdp, sessionId, 844, 390, 3, true);
    await evaluate(cdp, sessionId, "window.__galetideDebug?.setQuality?.('medium')");
    const qualityCommit = await readFullState(cdp, sessionId);
    check(
      'resize: quality commit during pending resize updates camera aspect',
      !!qualityCommit &&
        Math.abs(qualityCommit.layout.cameraAspect - 844 / 390) < 0.02 &&
        Math.abs(qualityCommit.layout.renderer.width - Math.round(844 * qualityCommit.layout.renderer.pixelRatio)) <= 1 &&
        Math.abs(qualityCommit.layout.renderer.height - Math.round(390 * qualityCommit.layout.renderer.pixelRatio)) <= 1,
      qualityCommit ? JSON.stringify(qualityCommit.layout) : 'missing',
    );
    await evaluate(cdp, sessionId, "window.__galetideDebug?.setQuality?.('high')");
    await setViewport(cdp, sessionId, 1024, 768, 2, true);
    const restored = await waitForState(cdp, sessionId, (s) => rendererMatches(s, 1024, 768), 2500);
    check(
      'resize: viewport restored after quality commit check',
      rendererMatches(restored, 1024, 768),
      restored ? JSON.stringify(restored.layout) : 'missing',
    );
    const layout = await readLayout(cdp, sessionId);
    const ui = await readUi(cdp, sessionId);
    checkLayout(check, 'resize-1024', layout, 'standard');
    if (ui) {
      checkTouchHudClear(check, 'resize-1024', ui);
      checkFontsMin(check, 'resize-1024', ui, ['touchBtn', 'topBtn', 'hullLabel', 'broadsideLabel', 'sideState']);
    }
    return { screenshotWidth: 1024 * 2, screenshotHeight: 768 * 2 };
  }

  if (scenario === 'matrix-small') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('matrix-568: reached racing phase', !!racing);
    if (!racing) return {};
    const layout = await readLayout(cdp, sessionId);
    const ui = await readUi(cdp, sessionId);
    checkLayout(check, 'matrix-568', layout, 'standard');
    if (ui) {
      checkTouchHudClear(check, 'matrix-568', ui);
      checkFontsMin(check, 'matrix-568', ui, [
        'touchBtn',
        'topBtn',
        'hullLabel',
        'hullValue',
        'broadsideLabel',
        'sideState',
        'resultStatus',
        'resultRunOffer',
        'resultRunLink',
        'resultResCaptain',
        'resultResDaily',
        'resultResChallenge',
        'refitSpan',
        'refitStrong',
        'fireChargeLabel',
        'fuseWarning',
        'markerDist',
      ]);
      check(
        'matrix-568: desktop control hint hidden on touch',
        ui.styles.controlsDisplay === 'none',
        String(ui.styles.controlsDisplay),
      );
    }
    const pausePoint = await elementPoint(cdp, sessionId, '#touch-pause');
    if (pausePoint) {
      await touchTap(cdp, sessionId, pausePoint);
      const paused = await waitForState(cdp, sessionId, (s) => s.paused && s.lifecycle.modal === 'duel-pause');
      const uiPause = await readUi(cdp, sessionId);
      check(
        'matrix-568: pause opens',
        !!paused && paused.paused === true && paused.touch.overlay === false && paused.lifecycle.modal === 'duel-pause',
        paused ? JSON.stringify(paused.lifecycle) : 'missing',
      );
      if (uiPause) {
        checkPauseOverlay(check, 'matrix-568-pause', uiPause, true);
        checkFontsMin(check, 'matrix-568-pause', uiPause, [
          'pauseControlsTouch',
          'pauseLabel',
          'segBtn',
          'rotateDesc',
          'rotateBtn',
        ]);
      }
      await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
      const resumed = await waitForState(cdp, sessionId, (s) => !s.paused && s.touch.overlay);
      check('matrix-568: pause closes on resume', !!resumed && resumed.lifecycle.modal === null);
    }
    return {};
  }

  if (scenario === 'matrix-portrait') {
    const state = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.rotateOverlay && s.lifecycle.modal === 'rotate-overlay',
    );
    const layout = await readLayout(cdp, sessionId);
    const ui = await readUi(cdp, sessionId);
    check(
      'matrix-430: portrait auto-pauses with rotate overlay',
      !!state &&
        state.lifecycle.pauseReason === 'rotate' &&
        state.lifecycle.rotateOverlay === true &&
        state.touch.overlay === false,
      state ? JSON.stringify(state.lifecycle) : 'missing',
    );
    check(
      'matrix-430: no overflow in portrait',
      !!layout && layout.scrollWidth <= layout.viewport.w,
      layout ? `${layout.scrollWidth}/${layout.viewport.w}` : 'missing',
    );
    if (ui) {
      check(
        'matrix-430: rotate panel fits viewport',
        rectInsideViewport(ui.rects.rotatePanel, ui.viewport) &&
          rectInsideViewport(ui.rects.rotateBtn, ui.viewport) &&
          (ui.rects.rotateBtn?.h ?? 0) >= 44,
        JSON.stringify(ui.rects.rotateBtn),
      );
      checkFontsMin(check, 'matrix-430', ui, ['rotateTitle', 'rotateDesc', 'rotateBtn']);
    }
    await evaluate(cdp, sessionId, "document.getElementById('rotate-pause-btn')?.click()");
    const menu = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.pauseReason === 'user' && s.lifecycle.modal === 'duel-pause',
    );
    const uiMenu = await readUi(cdp, sessionId);
    check('matrix-430: pause menu reachable in portrait', !!menu && menu.lifecycle.rotateOverlay === false);
    if (uiMenu) {
      checkPauseOverlay(check, 'matrix-430-pause', uiMenu, true);
      checkFontsMin(check, 'matrix-430-pause', uiMenu, ['pauseControlsTouch', 'pauseLabel', 'segBtn']);
    }
    await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
    const blocked = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.rotateOverlay && s.lifecycle.modal === 'rotate-overlay',
    );
    check(
      'matrix-430: resume blocked in portrait returns to rotate prompt',
      !!blocked && blocked.lifecycle.pauseReason === 'rotate',
      blocked ? JSON.stringify(blocked.lifecycle) : 'missing',
    );
    return {};
  }

  if (scenario === 'matrix-large') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('matrix-932: reached racing phase', !!racing);
    if (!racing) return {};
    const layout = await readLayout(cdp, sessionId);
    const ui = await readUi(cdp, sessionId);
    checkLayout(check, 'matrix-932', layout, 'standard');
    if (ui) {
      checkTouchHudClear(check, 'matrix-932', ui);
      checkFontsMin(check, 'matrix-932', ui, [
        'touchBtn',
        'topBtn',
        'hullLabel',
        'hullValue',
        'broadsideLabel',
        'sideState',
        'resultStatus',
        'resultRunOffer',
        'resultRunLink',
        'resultResCaptain',
        'resultResDaily',
        'resultResChallenge',
        'refitSpan',
        'refitStrong',
        'fireChargeLabel',
        'fuseWarning',
        'markerDist',
      ]);
      check(
        'matrix-932: desktop control hint hidden on touch',
        ui.styles.controlsDisplay === 'none',
        String(ui.styles.controlsDisplay),
      );
    }

    const probe = await probeSafeArea(cdp, sessionId);
    const env = probe.env;
    const probeApplied =
      probe.supported &&
      !!env &&
      Math.abs(env.top - 30) <= 1 &&
      Math.abs(env.left - 44) <= 1 &&
      Math.abs(env.right - 44) <= 1 &&
      Math.abs(env.bottom - 20) <= 1;
    if (probeApplied && env) {
      await delay(80);
      const uiSafe = await readUi(cdp, sessionId);
      if (uiSafe) {
        const top = unionRect([
          uiSafe.rects.topPause,
          uiSafe.rects.topCam,
          uiSafe.rects.topReset,
          uiSafe.rects.topRestart,
        ]);
        const left = uiSafe.rects.left;
        const fire = uiSafe.rects.fire;
        const hulls = uiSafe.rects.hulls;
        check(
          'matrix-932: safe-area insets emulate via CDP',
          true,
          JSON.stringify(env),
        );
        const bottom = uiSafe.rects.bottom;
        const fireCharge = uiSafe.rects.fireCharge;
        const toast = uiSafe.rects.toast;
        const bottomOk =
          !bottom ||
          !bottom.visible ||
          (bottom.x >= 44 + 8 &&
            bottom.x + bottom.w <= uiSafe.viewport.w - (24 + 44 + 88 + 20) + 1 &&
            bottom.y + bottom.h <= uiSafe.viewport.h - 20 - 16 + 1);
        const fireChargeOk =
          !fireCharge ||
          !fireCharge.visible ||
          (fireCharge.x >= 44 + 8 &&
            fireCharge.x + fireCharge.w <= uiSafe.viewport.w - 44 - 8 + 1 &&
            fireCharge.y + fireCharge.h <= uiSafe.viewport.h - 20 - 122 + 1);
        const toastOk =
          !toast ||
          !toast.visible ||
          (toast.x >= 44 + 8 &&
            toast.x + toast.w <= uiSafe.viewport.w - 44 - 8 + 1 &&
            toast.y >= 30 + 8 - 1);
        check(
          'matrix-932: touch controls respect emulated safe-area insets',
          !!top &&
            !!left &&
            !!fire &&
            !!hulls &&
            top.y >= 30 + 24 - 1 &&
            left.x >= 44 + 24 - 1 &&
            left.y + left.h <= uiSafe.viewport.h - 20 - 24 + 1 &&
            fire.x + fire.w <= uiSafe.viewport.w - 44 - 24 + 1 &&
            fire.y + fire.h <= uiSafe.viewport.h - 20 - 24 + 1 &&
            hulls.y >= 30 + 8 - 1 &&
            hulls.x >= 44 + 12 - 1 &&
            hulls.x + hulls.w <= uiSafe.viewport.w - 44 - 176 + 1 &&
            bottomOk &&
            fireChargeOk &&
            toastOk,
          JSON.stringify({ env, top, left, fire, hulls, bottom, fireCharge, toast, vp: uiSafe.viewport }),
        );
        checkTouchHudClear(check, 'matrix-932-safe', uiSafe);
      }
      const pauseSafePoint = await elementPoint(cdp, sessionId, '#touch-pause');
      if (pauseSafePoint) {
        await touchTap(cdp, sessionId, pauseSafePoint);
        const safePaused = await waitForState(
          cdp,
          sessionId,
          (s) => s.paused && s.lifecycle.modal === 'duel-pause',
        );
        const uiSafePause = await readUi(cdp, sessionId);
        const safePanel = uiSafePause?.rects.pausePanel ?? null;
        check(
          'matrix-932: pause overlay respects emulated safe-area padding',
          !!safePaused &&
            !!safePanel &&
            safePanel.x >= 44 + 11 &&
            safePanel.y >= 30 + 11 &&
            safePanel.x + safePanel.w <= 932 - 44 - 11 &&
            safePanel.y + safePanel.h <= 430 - 20 - 11,
          JSON.stringify({ paused: safePaused?.paused, panel: safePanel }),
        );
        if (uiSafePause) checkPauseOverlay(check, 'matrix-932-safe-pause', uiSafePause, true);
        await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
        await waitForState(cdp, sessionId, (s) => !s.paused && s.touch.overlay);
      }
    } else {
      const cssEnv = await tryEvaluate<Record<string, boolean>>(
        cdp,
        sessionId,
        `(() => {
          const text = [...document.styleSheets].flatMap((sheet) => {
            try { return [...sheet.cssRules].map((rule) => rule.cssText); } catch { return []; }
          }).join('\n');
          return {
            top: text.includes('env(safe-area-inset-top)'),
            right: text.includes('env(safe-area-inset-right)'),
            bottom: text.includes('env(safe-area-inset-bottom)'),
            left: text.includes('env(safe-area-inset-left)'),
          };
        })()`,
      );
      check(
        'matrix-932: safe-area env() CSS fallback present',
        !!cssEnv && cssEnv.top && cssEnv.right && cssEnv.bottom && cssEnv.left,
        JSON.stringify({ probe, cssEnv }),
      );
    }
    await clearSafeArea(cdp, sessionId);
    return {};
  }

  if (scenario === 'a11y') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('a11y: reached racing phase', !!racing);
    if (!racing) return {};
    const uiInitial = await readUi(cdp, sessionId);
    const ariaTouch = await tryEvaluate<{ hidden: string | null; sliderRole: string | null; sliderTab: string | null }>(
      cdp,
      sessionId,
      `(() => {
        const root = document.getElementById('touch-controls');
        const slider = document.getElementById('touch-throttle');
        return {
          hidden: root ? root.getAttribute('aria-hidden') : null,
          sliderRole: slider ? slider.getAttribute('role') : null,
          sliderTab: slider ? slider.getAttribute('tabindex') : null,
        };
      })()`,
    );
    check(
      'a11y: touch help toggled for touchCapable',
      !!uiInitial &&
        uiInitial.styles.controlsDisplay === 'none' &&
        uiInitial.styles.helpTouchHidden === false &&
        uiInitial.styles.helpKeyboardHidden === true,
      uiInitial ? JSON.stringify(uiInitial.styles) : 'missing',
    );
    check(
      'a11y: pointer-only touch controls stay aria-hidden without fake slider role',
      !!ariaTouch &&
        ariaTouch.hidden === 'true' &&
        ariaTouch.sliderRole === null &&
        ariaTouch.sliderTab === '-1',
      JSON.stringify(ariaTouch),
    );
    checkLayout(check, 'a11y', await readLayout(cdp, sessionId), 'standard');
    const pausePoint = await elementPoint(cdp, sessionId, '#touch-pause');
    check('a11y: touch pause point resolved', !!pausePoint);
    if (!pausePoint) return {};
    await touchTap(cdp, sessionId, pausePoint);
    const paused = await waitForState(cdp, sessionId, (s) => s.paused && s.lifecycle.modal === 'duel-pause');
    const focusInfo = await tryEvaluate<{
      ids: string[];
      active: string | null;
      canvasInert: boolean;
      pauseContainsActive: boolean;
      pageInert: string[];
    }>(
      cdp,
      sessionId,
      `(() => {
        const modal = document.getElementById('duel-pause');
        const sel = 'button:not([disabled]):not([hidden]), a[href], input:not([disabled]):not([hidden]), select:not([disabled]):not([hidden]), textarea:not([disabled]):not([hidden]), [tabindex]:not([tabindex="-1"])';
        return {
          ids: modal ? [...modal.querySelectorAll(sel)].filter((n) => !n.closest('[hidden]') && n.getClientRects().length > 0).map((n) => n.id || n.tagName) : [],
          active: document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null,
          canvasInert: document.getElementById('scene')?.inert === true,
          pauseContainsActive: modal ? modal.contains(document.activeElement) : false,
          pageInert: [...document.body.children].filter((c) => c instanceof HTMLElement && c.inert).map((c) => c.id || c.tagName),
        };
      })()`,
    );
    check(
      'a11y: pause dialog sets inert backdrop and focus',
      !!paused &&
        !!focusInfo &&
        focusInfo.canvasInert === true &&
        focusInfo.pageInert.includes('scene') &&
        focusInfo.pageInert.includes('duel-hud') &&
        focusInfo.pageInert.includes('touch-controls') &&
        focusInfo.active === 'resume-btn' &&
        focusInfo.pauseContainsActive === true &&
        focusInfo.pageInert.length > 5,
      focusInfo ? JSON.stringify(focusInfo) : 'missing',
    );
    await pressTab(cdp, sessionId, true);
    const afterShiftTab = await tryEvaluate<string | null>(
      cdp,
      sessionId,
      "document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null",
    );
    const lastId = focusInfo?.ids[focusInfo.ids.length - 1] ?? null;
    check(
      'a11y: Shift+Tab wraps to last modal focusable',
      !!focusInfo &&
        focusInfo.ids.length > 1 &&
        afterShiftTab === lastId &&
        afterShiftTab !== 'resume-btn',
      `active=${String(afterShiftTab)} last=${String(lastId)} ids=${JSON.stringify(focusInfo?.ids)}`,
    );
    await pressTab(cdp, sessionId, false);
    const afterWrapTab = await tryEvaluate<string | null>(
      cdp,
      sessionId,
      "document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null",
    );
    check(
      'a11y: Tab wraps from last back to first focusable',
      afterWrapTab === 'resume-btn',
      `active=${String(afterWrapTab)}`,
    );
    await pressTab(cdp, sessionId, false);
    const afterNextTab = await tryEvaluate<string | null>(
      cdp,
      sessionId,
      "document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null",
    );
    check(
      'a11y: Tab moves inside pause dialog',
      !!focusInfo &&
        focusInfo.ids.length > 1 &&
        afterNextTab === focusInfo.ids[1] &&
        afterNextTab !== 'resume-btn',
      `active=${String(afterNextTab)} second=${String(focusInfo?.ids[1])}`,
    );
    await pressTab(cdp, sessionId, true);
    const afterBackTab = await tryEvaluate<string | null>(
      cdp,
      sessionId,
      "document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null",
    );
    check('a11y: Shift+Tab moves back to resume', afterBackTab === 'resume-btn', String(afterBackTab));

    const uiPause = await readUi(cdp, sessionId);
    if (uiPause) {
      checkPauseOverlay(check, 'a11y-pause', uiPause, true);
      checkFontsMin(check, 'a11y-pause', uiPause, ['pauseControlsTouch', 'pauseLabel', 'segBtn']);
    }

    await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
    const resumed = await waitForState(cdp, sessionId, (s) => !s.paused && s.lifecycle.modal === null);
    const afterClose = await tryEvaluate<{
      canvasInert: boolean;
      inertCount: number;
      activeInPause: boolean;
    }>(
      cdp,
      sessionId,
      `({
        canvasInert: document.getElementById('scene')?.inert === true,
        inertCount: document.querySelectorAll('[inert]').length,
        activeInPause: !!document.getElementById('duel-pause')?.contains(document.activeElement),
      })`,
    );
    check(
      'a11y: closing modal removes inert and restores focus outside dialog',
      !!resumed &&
        resumed.lifecycle.inertCount === 0 &&
        !!afterClose &&
        afterClose.canvasInert === false &&
        afterClose.inertCount === 0 &&
        afterClose.activeInPause === false,
      afterClose ? JSON.stringify(afterClose) : 'missing',
    );

    await cdp.send(
      'Emulation.setEmulatedMedia',
      {
        media: 'screen',
        features: [
          { name: 'pointer', value: 'coarse' },
          { name: 'hover', value: 'none' },
          { name: 'prefers-reduced-motion', value: 'reduce' },
        ],
      },
      sessionId,
      5000,
    );
    const reduced = await tryEvaluate<{
      matches: boolean;
      animation: string;
      rotateAnimation: string;
      rotateTransition: string;
      panelTransition: string;
    }>(
      cdp,
      sessionId,
      `(() => {
        const rotate = getComputedStyle(document.getElementById('rotate-overlay'));
        const panel = getComputedStyle(document.querySelector('#rotate-overlay .panel'));
        return {
          matches: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
          animation: getComputedStyle(document.getElementById('fuse-warning')).animationName,
          rotateAnimation: rotate.animationName,
          rotateTransition: rotate.transitionDuration,
          panelTransition: panel.transitionDuration,
        };
      })()`,
    );
    check(
      'a11y: reduced-motion disables fuse animation',
      !!reduced && reduced.matches === true && reduced.animation === 'none',
      JSON.stringify(reduced),
    );
    check(
      'a11y: reduced-motion disables rotate overlay animation/transition',
      !!reduced &&
        reduced.rotateAnimation === 'none' &&
        reduced.rotateTransition === '0s' &&
        reduced.panelTransition === '0s',
      JSON.stringify(reduced),
    );
    const motionAttr = await tryEvaluate<{ animation: string; transition: string }>(
      cdp,
      sessionId,
      `(() => {
        document.documentElement.dataset.motion = 'reduce';
        const cs = getComputedStyle(document.querySelector('#rotate-overlay .panel'));
        const out = { animation: cs.animationName, transition: cs.transitionDuration };
        delete document.documentElement.dataset.motion;
        return out;
      })()`,
    );
    check(
      'a11y: data-motion reduce disables rotate overlay animation/transition',
      !!motionAttr && motionAttr.animation === 'none' && motionAttr.transition === '0s',
      JSON.stringify(motionAttr),
    );

    await touchTap(cdp, sessionId, pausePoint);
    const pausedHover = await waitForState(cdp, sessionId, (s) => s.paused && s.lifecycle.modal === 'duel-pause');
    const resumePoint = await elementPoint(cdp, sessionId, '#resume-btn');
    const HOVER_STYLE_EXPR = `(() => {
      const cs = getComputedStyle(document.getElementById('resume-btn'));
      return {
        hoverMedia: window.matchMedia('(hover: hover)').matches,
        bg: cs.backgroundColor,
        bgImage: cs.backgroundImage,
        border: cs.borderColor,
        shadow: cs.boxShadow,
        color: cs.color,
      };
    })()`;
    const hoverBefore = await tryEvaluate<{
      hoverMedia: boolean;
      bg: string;
      bgImage: string;
      border: string;
      shadow: string;
      color: string;
    }>(cdp, sessionId, HOVER_STYLE_EXPR);
    let hoverAfter: typeof hoverBefore = null;
    if (resumePoint) {
      await dispatchMouseMove(cdp, sessionId, resumePoint);
      await delay(120);
      hoverAfter = await tryEvaluate<typeof hoverBefore>(cdp, sessionId, HOVER_STYLE_EXPR);
    }
    check(
      'a11y: hover styles guarded under hover:none',
      !!pausedHover &&
        !!resumePoint &&
        !!hoverBefore &&
        !!hoverAfter &&
        hoverBefore.hoverMedia === false &&
        hoverAfter.hoverMedia === false &&
        hoverBefore.bg === hoverAfter.bg &&
        hoverBefore.bgImage === hoverAfter.bgImage &&
        hoverBefore.border === hoverAfter.border &&
        hoverBefore.shadow === hoverAfter.shadow &&
        hoverBefore.color === hoverAfter.color,
      JSON.stringify({ before: hoverBefore, after: hoverAfter }),
    );
    await cdp.send(
      'Emulation.setEmulatedMedia',
      { media: 'screen', features: [{ name: 'pointer', value: 'coarse' }, { name: 'hover', value: 'none' }] },
      sessionId,
      5000,
    );
    return {};
  }

  if (scenario === 'desktop-a11y') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('desktop-a11y: reached racing phase', !!racing);
    if (!racing) return {};
    const uiInitial = await readUi(cdp, sessionId);
    check(
      'desktop-a11y: desktop help copy and control hint visible',
      !!uiInitial &&
        uiInitial.styles.controlsDisplay !== 'none' &&
        uiInitial.styles.helpTouchHidden === true &&
        uiInitial.styles.helpKeyboardHidden === false,
      uiInitial ? JSON.stringify(uiInitial.styles) : 'missing',
    );
    check('desktop-a11y: touch overlay hidden', racing.touch.overlay === false);

    await dispatchBlur(cdp, sessionId);
    const blurred = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.pauseReason === 'blur' && s.lifecycle.modal === 'duel-pause',
    );
    check(
      'desktop-a11y: blur auto-pauses desktop',
      !!blurred &&
        blurred.lifecycle.autoPaused === true &&
        blurred.lifecycle.inertCount > 0 &&
        blurred.lifecycle.activeElement === 'resume-btn',
      blurred ? JSON.stringify(blurred.lifecycle) : 'missing',
    );
    const uiBlur = await readUi(cdp, sessionId);
    check(
      'desktop-a11y: blur auto-pause announces via live status',
      !!uiBlur &&
        typeof uiBlur.styles.srStatus === 'string' &&
        uiBlur.styles.srStatus.includes('Game paused') &&
        uiBlur.styles.srStatusInert === false,
      uiBlur ? JSON.stringify({ sr: uiBlur.styles.srStatus, inert: uiBlur.styles.srStatusInert }) : 'missing',
    );
    const focusBefore = await tryEvaluate<string | null>(
      cdp,
      sessionId,
      "document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null",
    );
    await pressTab(cdp, sessionId, false);
    const focusAfterTab = await tryEvaluate<{
      active: string | null;
      inside: boolean;
      canvasInert: boolean;
    }>(
      cdp,
      sessionId,
      `({
        active: document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null,
        inside: !!document.getElementById('duel-pause')?.contains(document.activeElement),
        canvasInert: document.getElementById('scene')?.inert === true,
      })`,
    );
    check(
      'desktop-a11y: Tab stays inside pause dialog',
      focusBefore === 'resume-btn' &&
        !!focusAfterTab &&
        focusAfterTab.inside === true &&
        focusAfterTab.canvasInert === true &&
        focusAfterTab.active !== null,
      JSON.stringify({ focusBefore, focusAfterTab }),
    );
    const uiPrompt = await readUi(cdp, sessionId);
    if (uiPrompt) checkPauseOverlay(check, 'desktop-a11y-pause', uiPrompt, false);
    await keyboardDownUp(cdp, sessionId, 'Escape', 'Escape', 27);
    const resumed = await waitForState(cdp, sessionId, (s) => !s.paused && s.lifecycle.modal === null);
    const afterClose = await tryEvaluate<{ canvasInert: boolean; inertCount: number }>(
      cdp,
      sessionId,
      `({
        canvasInert: document.getElementById('scene')?.inert === true,
        inertCount: document.querySelectorAll('[inert]').length,
      })`,
    );
    check(
      'desktop-a11y: Escape resumes and clears inert',
      !!resumed &&
        !!afterClose &&
        afterClose.canvasInert === false &&
        afterClose.inertCount === 0,
      afterClose ? JSON.stringify(afterClose) : 'missing',
    );
    await keyboardDownUp(cdp, sessionId, 'Escape', 'Escape', 27);
    const pausedAgain = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.pauseReason === 'user' && s.lifecycle.modal === 'duel-pause',
    );
    check('desktop-a11y: Escape opens user pause', !!pausedAgain);
    await keyboardDownUp(cdp, sessionId, 'Escape', 'Escape', 27);
    const resumedAgain = await waitForState(cdp, sessionId, (s) => !s.paused && s.lifecycle.modal === null);
    check('desktop-a11y: Escape closes user pause', !!resumedAgain);
    return {};
  }

  if (scenario === 'result-a11y') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('result-a11y: reached racing phase', !!racing);
    if (!racing) return {};
    const opened = await evaluate<boolean>(
      cdp,
      sessionId,
      "window.__galetideDebug?.openResult?.('win') === true",
    );
    check('result-a11y: debug seam opens result', opened === true, String(opened));
    const resultState = await waitForState(
      cdp,
      sessionId,
      (s) => s.phase === 'over' && s.lifecycle.modal === 'duel-result' && s.lifecycle.activeElement === 'duel-again',
    );
    check(
      'result-a11y: result dialog opens with inert backdrop and focus',
      !!resultState &&
        resultState.paused === false &&
        resultState.lifecycle.inertCount > 0 &&
        resultState.lifecycle.activeElement === 'duel-again',
      resultState ? JSON.stringify(resultState.lifecycle) : 'missing',
    );
    const focusInfo = await tryEvaluate<{
      ids: string[];
      active: string | null;
      canvasInert: boolean;
      resultContainsActive: boolean;
      pageInert: string[];
      srInert: boolean;
    }>(
      cdp,
      sessionId,
      `(() => {
        const modal = document.getElementById('duel-result');
        const sel = 'button:not([disabled]):not([hidden]), a[href], input:not([disabled]):not([hidden]), select:not([disabled]):not([hidden]), textarea:not([disabled]):not([hidden]), [tabindex]:not([tabindex="-1"])';
        return {
          ids: modal ? [...modal.querySelectorAll(sel)].filter((n) => !n.closest('[hidden]') && n.getClientRects().length > 0).map((n) => n.id || n.tagName) : [],
          active: document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null,
          canvasInert: document.getElementById('scene')?.inert === true,
          resultContainsActive: modal ? modal.contains(document.activeElement) : false,
          pageInert: [...document.body.children].filter((c) => c instanceof HTMLElement && c.inert).map((c) => c.id || c.tagName),
          srInert: !!document.getElementById('sr-status')?.closest('[inert]'),
        };
      })()`,
    );
    check(
      'result-a11y: result modal inert and focus containment',
      !!focusInfo &&
        focusInfo.canvasInert === true &&
        focusInfo.resultContainsActive === true &&
        focusInfo.active === 'duel-again' &&
        focusInfo.pageInert.includes('scene') &&
        focusInfo.pageInert.includes('touch-controls') &&
        focusInfo.srInert === false &&
        focusInfo.ids.length > 1,
      focusInfo ? JSON.stringify(focusInfo) : 'missing',
    );
    await pressTab(cdp, sessionId, true);
    const afterShiftTab = await tryEvaluate<string | null>(
      cdp,
      sessionId,
      "document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null",
    );
    const lastId = focusInfo?.ids[focusInfo.ids.length - 1] ?? null;
    check(
      'result-a11y: Shift+Tab wraps to last result focusable',
      !!focusInfo &&
        focusInfo.ids.length > 1 &&
        afterShiftTab === lastId &&
        afterShiftTab !== 'duel-again',
      `active=${String(afterShiftTab)} last=${String(lastId)} ids=${JSON.stringify(focusInfo?.ids)}`,
    );
    await pressTab(cdp, sessionId, false);
    const afterWrap = await tryEvaluate<string | null>(
      cdp,
      sessionId,
      "document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null",
    );
    check('result-a11y: Tab wraps back to first result focusable', afterWrap === 'duel-again', String(afterWrap));
    const uiResult = await readUi(cdp, sessionId);
    if (uiResult) {
      const panel = uiResult.rects.resultPanel;
      const again = uiResult.rects.duelAgain;
      const share = uiResult.rects.shareBtn;
      const postcard = uiResult.rects.postcardBtn;
      const runLink = uiResult.rects.runLink;
      check(
        'result-a11y: result panel and buttons fit touch targets',
        !!panel &&
          rectInsideViewport(panel, uiResult.viewport) &&
          !!again &&
          again.visible &&
          again.w >= 44 &&
          again.h >= 44 &&
          !!share &&
          share.visible &&
          share.w >= 44 &&
          share.h >= 44 &&
          !!postcard &&
          postcard.visible &&
          postcard.w >= 44 &&
          postcard.h >= 44 &&
          !!runLink &&
          runLink.visible &&
          runLink.h >= 44,
        JSON.stringify({ panel, again, share, postcard, runLink, vp: uiResult.viewport }),
      );
      checkFontsMin(check, 'result-a11y', uiResult, [
        'resultTitle',
        'resultStatus',
        'resultRunOffer',
        'resultRunLink',
        'resultResCaptain',
        'resultResDaily',
        'resultResChallenge',
      ]);
      const resultStyles = uiResult.styles as {
        resultHelpTouch?: { display: string; hidden: boolean; text: string } | null;
        resultHelpKeyboard?: { display: string; hidden: boolean } | null;
      };
      check(
        'result-a11y: result touch hint replaces keyboard hint',
        !!resultStyles.resultHelpTouch &&
          resultStyles.resultHelpTouch.display !== 'none' &&
          resultStyles.resultHelpTouch.hidden === false &&
          resultStyles.resultHelpTouch.text === 'Tap SAIL AGAIN above to sail again.' &&
          !!resultStyles.resultHelpKeyboard &&
          (resultStyles.resultHelpKeyboard.display === 'none' ||
            resultStyles.resultHelpKeyboard.hidden === true),
        JSON.stringify({
          touch: resultStyles.resultHelpTouch,
          keyboard: resultStyles.resultHelpKeyboard,
        }),
      );
    }
    await evaluate(cdp, sessionId, "document.getElementById('duel-again')?.click()");
    const restarted = await waitForState(
      cdp,
      sessionId,
      (s) =>
        s.lifecycle.modal === null &&
        s.lifecycle.inertCount === 0 &&
        s.touch.overlay &&
        s.stageStarts > racing.stageStarts,
    );
    const afterClose = await tryEvaluate<{ canvasInert: boolean; activeInResult: boolean }>(
      cdp,
      sessionId,
      `({
        canvasInert: document.getElementById('scene')?.inert === true,
        activeInResult: !!document.getElementById('duel-result')?.contains(document.activeElement),
      })`,
    );
    check(
      'result-a11y: closing result restarts and clears inert',
      !!restarted &&
        restarted.paused === false &&
        restarted.phase !== 'over' &&
        !!afterClose &&
        afterClose.canvasInert === false &&
        afterClose.activeInResult === false,
      JSON.stringify({ restarted: restarted?.lifecycle, afterClose }),
    );
    return {};
  }

  if (scenario === 'refit-a11y') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('refit-a11y: reached racing phase', !!racing);
    if (!racing) return {};
    const opened = await evaluate<boolean>(
      cdp,
      sessionId,
      'window.__galetideDebug?.openRefit?.(70) === true',
    );
    check('refit-a11y: debug seam opens refit', opened === true, String(opened));
    const refitState = await waitForState(
      cdp,
      sessionId,
      (s) => s.phase === 'refit' && s.lifecycle.modal === 'run-refit' && s.lifecycle.activeElement === 'refit-repair',
    );
    check(
      'refit-a11y: refit dialog opens with inert backdrop and first focusable',
      !!refitState &&
        refitState.paused === false &&
        refitState.lifecycle.inertCount > 0 &&
        refitState.lifecycle.activeElement === 'refit-repair',
      refitState ? JSON.stringify(refitState.lifecycle) : 'missing',
    );
    const focusInfo = await tryEvaluate<{
      ids: string[];
      active: string | null;
      canvasInert: boolean;
      refitContainsActive: boolean;
      pageInert: string[];
      srInert: boolean;
    }>(
      cdp,
      sessionId,
      `(() => {
        const modal = document.getElementById('run-refit');
        const sel = 'button:not([disabled]):not([hidden]), a[href], input:not([disabled]):not([hidden]), select:not([disabled]):not([hidden]), textarea:not([disabled]):not([hidden]), [tabindex]:not([tabindex="-1"])';
        return {
          ids: modal ? [...modal.querySelectorAll(sel)].filter((n) => !n.closest('[hidden]') && n.getClientRects().length > 0).map((n) => n.id || n.tagName) : [],
          active: document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null,
          canvasInert: document.getElementById('scene')?.inert === true,
          refitContainsActive: modal ? modal.contains(document.activeElement) : false,
          pageInert: [...document.body.children].filter((c) => c instanceof HTMLElement && c.inert).map((c) => c.id || c.tagName),
          srInert: !!document.getElementById('sr-status')?.closest('[inert]'),
        };
      })()`,
    );
    check(
      'refit-a11y: refit modal inert and focus containment',
      !!focusInfo &&
        focusInfo.canvasInert === true &&
        focusInfo.refitContainsActive === true &&
        focusInfo.active === 'refit-repair' &&
        focusInfo.pageInert.includes('scene') &&
        focusInfo.pageInert.includes('touch-controls') &&
        focusInfo.srInert === false &&
        focusInfo.ids.length > 1,
      focusInfo ? JSON.stringify(focusInfo) : 'missing',
    );
    await pressTab(cdp, sessionId, true);
    const afterShiftTab = await tryEvaluate<string | null>(
      cdp,
      sessionId,
      "document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null",
    );
    const lastId = focusInfo?.ids[focusInfo.ids.length - 1] ?? null;
    check(
      'refit-a11y: Shift+Tab wraps to last refit focusable',
      !!focusInfo &&
        focusInfo.ids.length > 1 &&
        afterShiftTab === lastId &&
        afterShiftTab !== 'refit-repair',
      `active=${String(afterShiftTab)} last=${String(lastId)} ids=${JSON.stringify(focusInfo?.ids)}`,
    );
    await pressTab(cdp, sessionId, false);
    const afterWrap = await tryEvaluate<string | null>(
      cdp,
      sessionId,
      "document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null",
    );
    check('refit-a11y: Tab wraps back to first refit focusable', afterWrap === 'refit-repair', String(afterWrap));
    const uiRefit = await readUi(cdp, sessionId);
    if (uiRefit) {
      const panel = uiRefit.rects.refitPanel;
      const buttons = [
        uiRefit.rects.refitRepair,
        uiRefit.rects.refitQuick,
        uiRefit.rects.refitPlated,
        uiRefit.rects.refitHelm,
      ];
      check(
        'refit-a11y: refit panel and buttons fit touch targets',
        !!panel &&
          rectInsideViewport(panel, uiRefit.viewport) &&
          buttons.every((b) => !!b && b.visible && b.w >= 44 && b.h >= 44),
        JSON.stringify({ panel, buttons, vp: uiRefit.viewport }),
      );
      checkFontsMin(check, 'refit-a11y', uiRefit, ['refitSpan', 'refitStrong']);
    }
    await evaluate(cdp, sessionId, "document.getElementById('refit-quick')?.click()");
    const advanced = await waitForState(
      cdp,
      sessionId,
      (s) =>
        s.lifecycle.modal === null &&
        s.lifecycle.inertCount === 0 &&
        s.touch.overlay &&
        s.runStage === racing.runStage + 1 &&
        s.stageStarts > racing.stageStarts,
    );
    const afterClose = await tryEvaluate<{ canvasInert: boolean; activeInRefit: boolean }>(
      cdp,
      sessionId,
      `({
        canvasInert: document.getElementById('scene')?.inert === true,
        activeInRefit: !!document.getElementById('run-refit')?.contains(document.activeElement),
      })`,
    );
    check(
      'refit-a11y: choosing refit advances stage and clears inert',
      !!advanced &&
        advanced.phase !== 'refit' &&
        !!afterClose &&
        afterClose.canvasInert === false &&
        afterClose.activeInRefit === false,
      JSON.stringify({ advanced: advanced?.lifecycle, runStage: advanced?.runStage, afterClose }),
    );
    return {};
  }

  if (scenario === 'desktop-input') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('desktop: reached racing phase', !!racing);
    if (!racing) return {};
    const expectedMode = spec.expectPath === '/run' ? 'run' : 'duel';
    check('desktop: mode matches route', racing.mode === expectedMode, racing.mode);
    check('desktop: touch overlay flag false', racing.touch.overlay === false);
    const layout = await readLayout(cdp, sessionId);
    check(
      'desktop: touch overlay hidden in DOM',
      !!layout && !!layout.root && (layout.root.hidden || layout.root.display === 'none'),
      layout?.root ? JSON.stringify(layout.root) : 'missing',
    );

    await keyboardDownUp(cdp, sessionId, 'Escape', 'Escape', 27);
    await delay(140);
    const paused = await readFullState(cdp, sessionId);
    await keyboardDownUp(cdp, sessionId, 'Escape', 'Escape', 27);
    await delay(140);
    const resumed = await readFullState(cdp, sessionId);
    check(
      'desktop: Escape toggles pause',
      !!paused && paused.paused === true && !!resumed && resumed.paused === false,
      paused && resumed ? `paused=${paused.paused}->${resumed.paused}` : 'missing',
    );

    const beforeCam = await readFullState(cdp, sessionId);
    await keyboardDownUp(cdp, sessionId, 'KeyC', 'c', 67);
    await delay(100);
    const cycled = await readFullState(cdp, sessionId);
    await keyboardDownUp(cdp, sessionId, 'KeyV', 'v', 86);
    await delay(100);
    const resetCam = await readFullState(cdp, sessionId);
    check(
      'desktop: C cycles and V resets camera',
      !!beforeCam &&
        !!cycled &&
        cycled.camera.mode !== beforeCam.camera.mode &&
        !!resetCam &&
        resetCam.camera.mode === 'chase' &&
        resetCam.camera.lookYaw === 0 &&
        resetCam.camera.zoom === 1,
      beforeCam && cycled && resetCam
        ? `${beforeCam.camera.mode}->${cycled.camera.mode}->${resetCam.camera.mode}`
        : 'missing',
    );

    await prepareShot(cdp, sessionId);
    const beforeSpace = await readFullState(cdp, sessionId);
    await dispatchKey(cdp, sessionId, 'keyDown', 'Space', ' ', 32);
    await delay(100);
    const spaceHeld = await readFullState(cdp, sessionId);
    await dispatchKey(cdp, sessionId, 'keyUp', 'Space', ' ', 32);
    const afterSpace = beforeSpace
      ? await waitForSalvos(cdp, sessionId, beforeSpace.salvos)
      : await readFullState(cdp, sessionId);
    check(
      'desktop: Space hold fires single',
      !!spaceHeld &&
        spaceHeld.fireHeld === true &&
        !!afterSpace &&
        afterSpace.fireHeld === false &&
        !!beforeSpace &&
        afterSpace.salvos === beforeSpace.salvos + 1 &&
        afterSpace.shotsByType.normal === beforeSpace.shotsByType.normal + 1,
      beforeSpace && afterSpace
        ? `fireHeld=${spaceHeld?.fireHeld} salvos ${beforeSpace.salvos}->${afterSpace.salvos}`
        : 'missing',
    );

    const canvasPoint = layout ? { x: layout.viewport.w / 2, y: layout.viewport.h * 0.45 } : null;
    if (canvasPoint) {
      await prepareShot(cdp, sessionId);
      const beforeMouse = await readFullState(cdp, sessionId);
      await dispatchMouse(cdp, sessionId, 'mousePressed', canvasPoint);
      await delay(100);
      const mouseHeld = await readFullState(cdp, sessionId);
      await dispatchMouse(cdp, sessionId, 'mouseReleased', canvasPoint);
      const afterMouse = beforeMouse
        ? await waitForSalvos(cdp, sessionId, beforeMouse.salvos)
        : await readFullState(cdp, sessionId);
      check(
        'desktop: mouse hold fires single',
        !!mouseHeld &&
          mouseHeld.fireHeld === true &&
          !!afterMouse &&
          afterMouse.fireHeld === false &&
          !!beforeMouse &&
          afterMouse.salvos === beforeMouse.salvos + 1 &&
          afterMouse.shotsByType.normal === beforeMouse.shotsByType.normal + 1,
        beforeMouse && afterMouse
          ? `fireHeld=${mouseHeld?.fireHeld} salvos ${beforeMouse.salvos}->${afterMouse.salvos}`
          : 'missing',
      );
    }
    if (canvasPoint) {
      await prepareShot(cdp, sessionId);
      const beforePen = await readFullState(cdp, sessionId);
      await dispatchMouse(cdp, sessionId, 'mousePressed', canvasPoint, 'pen');
      await delay(100);
      const penHeld = await readFullState(cdp, sessionId);
      await dispatchMouse(cdp, sessionId, 'mouseReleased', canvasPoint, 'pen');
      await delay(120);
      const afterPen = await readFullState(cdp, sessionId);
      check(
        'desktop: pen pointer does not fire',
        !!beforePen &&
          !!penHeld &&
          penHeld.fireHeld === false &&
          !!afterPen &&
          afterPen.fireHeld === false &&
          afterPen.salvos === beforePen.salvos &&
          afterPen.shotsByType.normal === beforePen.shotsByType.normal,
        beforePen && afterPen
          ? `fireHeld=${penHeld?.fireHeld} salvos ${beforePen.salvos}->${afterPen.salvos}`
          : 'missing',
      );
    }
    const finalState = await readFullState(cdp, sessionId);
    check(
      'desktop: overlay remains hidden after input',
      !!finalState && finalState.touch.overlay === false,
      finalState ? String(finalState.touch.overlay) : 'missing',
    );
    return {};
  }

  if (scenario === 'm3-audio') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('m3-audio: reached racing phase', !!racing);
    if (!racing) return {};
    const initial = await readFullState(cdp, sessionId);
    const initialStub = await readAudioStub(cdp, sessionId);
    const initialUi = await readUi(cdp, sessionId);
    check(
      'm3-audio: lazy — no AudioContext before gesture',
      !!initial &&
        initial.audio.state === 'idle' &&
        initial.audio.ready === false &&
        initial.audio.running === false &&
        !!initialStub &&
        initialStub.created === 0 &&
        initialUi?.styles.audioResumeHidden === true,
      initial ? JSON.stringify({ audio: initial.audio, stub: initialStub }) : 'missing',
    );
    const layout = await readLayout(cdp, sessionId);
    const center = layout
      ? { x: layout.viewport.w / 2, y: layout.viewport.h * 0.45 }
      : { x: 422, y: 175 };
    await dispatchMouse(cdp, sessionId, 'mousePressed', center);
    await delay(30);
    await dispatchMouse(cdp, sessionId, 'mouseReleased', center);
    const unlocked = await waitForState(cdp, sessionId, (s) => s.audio.state === 'running');
    const unlockedStub = await readAudioStub(cdp, sessionId);
    check(
      'm3-audio: gesture creates one context and starts running',
      !!unlocked &&
        unlocked.audio.ready === true &&
        unlocked.audio.running === true &&
        unlocked.audio.pendingResume === false &&
        unlocked.audio.needsResumePrompt === false &&
        !!unlockedStub &&
        unlockedStub.created === 1 &&
        unlockedStub.resumeCalls === 1,
      unlocked ? JSON.stringify({ audio: unlocked.audio, stub: unlockedStub }) : 'missing',
    );
    await dispatchMouse(cdp, sessionId, 'mousePressed', center);
    await delay(20);
    await dispatchMouse(cdp, sessionId, 'mouseReleased', center);
    await delay(120);
    const repeatedStub = await readAudioStub(cdp, sessionId);
    const repeatedState = await readFullState(cdp, sessionId);
    check(
      'm3-audio: repeated gesture does not create a second context',
      !!repeatedStub &&
        repeatedStub.created === 1 &&
        repeatedStub.resumeCalls === 1 &&
        !!repeatedState &&
        repeatedState.audio.state === 'running',
      JSON.stringify({ stub: repeatedStub, audio: repeatedState?.audio }),
    );
    const pausePoint = await elementPoint(cdp, sessionId, '#touch-pause');
    check('m3-audio: pause control point resolved', !!pausePoint);
    if (!pausePoint) return {};
    await touchTap(cdp, sessionId, pausePoint);
    const paused = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused === true && s.audio.state === 'suspended',
    );
    const pausedUi = await readUi(cdp, sessionId);
    const pausedStub = await readAudioStub(cdp, sessionId);
    check(
      'm3-audio: pause suspends audio and shows resume prompt',
      !!paused &&
        paused.lifecycle.modal === 'duel-pause' &&
        paused.audio.running === false &&
        paused.audio.needsResumePrompt === true &&
        paused.audio.pendingResume === false &&
        !!pausedStub &&
        pausedStub.suspendCalls >= 1 &&
        pausedUi?.styles.audioResumeHidden === false &&
        !!pausedUi.rects.audioResume &&
        pausedUi.rects.audioResume.visible &&
        pausedUi.rects.audioResume.h >= 44 &&
        !!pausedUi.rects.muteBtn &&
        pausedUi.rects.muteBtn.visible &&
        pausedUi.rects.muteBtn.h >= 44,
      paused
        ? JSON.stringify({
            audio: paused.audio,
            stub: pausedStub,
            resume: pausedUi?.rects.audioResume,
            mute: pausedUi?.rects.muteBtn,
          })
        : 'missing',
    );
    await evaluate(cdp, sessionId, "document.getElementById('audio-resume-btn')?.click()");
    const resumedAudio = await waitForState(cdp, sessionId, (s) => s.audio.state === 'running');
    const resumedStub = await readAudioStub(cdp, sessionId);
    const resumedUi = await readUi(cdp, sessionId);
    check(
      'm3-audio: gesture on prompt resumes audio and keeps pause',
      !!resumedAudio &&
        resumedAudio.paused === true &&
        resumedAudio.audio.running === true &&
        resumedAudio.audio.needsResumePrompt === false &&
        !!resumedStub &&
        resumedStub.resumeCalls === 2 &&
        resumedUi?.styles.audioResumeHidden === true,
      resumedAudio
        ? JSON.stringify({ audio: resumedAudio.audio, stub: resumedStub, hidden: resumedUi?.styles.audioResumeHidden })
        : 'missing',
    );
    await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
    const unpaused = await waitForState(cdp, sessionId, (s) => s.paused === false);
    check('m3-audio: resume button resumes play with audio running', !!unpaused && unpaused.audio.state === 'running');
    await touchTap(cdp, sessionId, pausePoint);
    const paused2 = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused === true && s.audio.state === 'suspended',
    );
    await evaluate(
      cdp,
      sessionId,
      "window.__audioStub.resumeMode = 'pending'; document.getElementById('audio-resume-btn')?.click()",
    );
    const pendingState = await waitForState(cdp, sessionId, (s) => s.audio.pendingResume === true, 1000);
    const pendingUi = await readUi(cdp, sessionId);
    check(
      'm3-audio: pending resume exposes retry prompt without hanging UI',
      !!paused2 &&
        !!pendingState &&
        pendingState.audio.running === false &&
        pendingState.audio.needsResumePrompt === true &&
        pendingState.audio.pendingResume === true &&
        pendingUi?.styles.audioResumeHidden === false,
      pendingState
        ? JSON.stringify({ audio: pendingState.audio, hidden: pendingUi?.styles.audioResumeHidden })
        : 'missing',
    );
    await delay(620);
    const timedOut = await readFullState(cdp, sessionId);
    const stubBeforeRetry = await readAudioStub(cdp, sessionId);
    check(
      'm3-audio: resume timeout clears pending and allows retry',
      !!timedOut &&
        timedOut.audio.pendingResume === false &&
        timedOut.audio.state === 'suspended' &&
        timedOut.audio.needsResumePrompt === true &&
        !!stubBeforeRetry,
      timedOut ? JSON.stringify({ audio: timedOut.audio, stub: stubBeforeRetry }) : 'missing',
    );
    await evaluate(
      cdp,
      sessionId,
      "window.__audioStub.resumeMode = 'resolve'; document.getElementById('audio-resume-btn')?.click()",
    );
    const retried = await waitForState(cdp, sessionId, (s) => s.audio.state === 'running');
    const stubAfterRetry = await readAudioStub(cdp, sessionId);
    check(
      'm3-audio: gesture retry succeeds after timeout',
      !!retried &&
        retried.audio.running === true &&
        retried.audio.pendingResume === false &&
        !!stubAfterRetry &&
        stubAfterRetry.resumeCalls > (stubBeforeRetry?.resumeCalls ?? 0),
      retried ? JSON.stringify({ audio: retried.audio, stub: stubAfterRetry }) : 'missing',
    );
    await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
    const unpaused2 = await waitForState(cdp, sessionId, (s) => s.paused === false);
    check('m3-audio: game resumes after retry pause', !!unpaused2 && unpaused2.audio.state === 'running');
    await evaluate(cdp, sessionId, "window.__audioStub.setState('interrupted')");
    const interrupted = await waitForState(cdp, sessionId, (s) => s.audio.state === 'interrupted');
    const interruptedUi = await readUi(cdp, sessionId);
    check(
      'm3-audio: interrupted state surfaces prompt',
      !!interrupted &&
        interrupted.audio.running === false &&
        interrupted.audio.needsResumePrompt === true &&
        interruptedUi?.styles.audioResumeHidden === false,
      interrupted
        ? JSON.stringify({ audio: interrupted.audio, hidden: interruptedUi?.styles.audioResumeHidden })
        : 'missing',
    );
    await dispatchMouse(cdp, sessionId, 'mousePressed', center);
    await delay(20);
    await dispatchMouse(cdp, sessionId, 'mouseReleased', center);
    const recovered = await waitForState(cdp, sessionId, (s) => s.audio.state === 'running');
    const recoveredUi = await readUi(cdp, sessionId);
    check(
      'm3-audio: gesture recovers from interrupted',
      !!recovered &&
        recovered.audio.running === true &&
        recovered.audio.needsResumePrompt === false &&
        recoveredUi?.styles.audioResumeHidden === true,
      recovered
        ? JSON.stringify({ audio: recovered.audio, hidden: recoveredUi?.styles.audioResumeHidden })
        : 'missing',
    );
    const beforeHiddenStub = await readAudioStub(cdp, sessionId);
    await setSyntheticHidden(cdp, sessionId, true);
    const hiddenState = await waitForState(
      cdp,
      sessionId,
      (s) =>
        s.paused === true &&
        s.lifecycle.pauseReason === 'hidden' &&
        s.audio.state === 'suspended',
    );
    const hiddenStub = await readAudioStub(cdp, sessionId);
    check(
      'm3-audio: visibility hidden suspends audio and pauses game',
      !!hiddenState &&
        hiddenState.audio.running === false &&
        hiddenState.audio.needsResumePrompt === true &&
        !!hiddenStub &&
        hiddenStub.suspendCalls > (beforeHiddenStub?.suspendCalls ?? 0),
      hiddenState
        ? JSON.stringify({ audio: hiddenState.audio, stub: hiddenStub, lifecycle: hiddenState.lifecycle })
        : 'missing',
    );
    await setSyntheticHidden(cdp, sessionId, false);
    await delay(180);
    const visibleState = await readFullState(cdp, sessionId);
    const visibleStub = await readAudioStub(cdp, sessionId);
    check(
      'm3-audio: visible does not auto-resume audio or game',
      !!visibleState &&
        visibleState.paused === true &&
        visibleState.audio.state === 'suspended' &&
        visibleState.audio.running === false &&
        visibleState.audio.pendingResume === false &&
        visibleState.audio.needsResumePrompt === true &&
        !!visibleStub &&
        visibleStub.resumeCalls === (hiddenStub?.resumeCalls ?? -1),
      visibleState
        ? JSON.stringify({ audio: visibleState.audio, paused: visibleState.paused, stub: visibleStub })
        : 'missing',
    );
    await evaluate(cdp, sessionId, "document.getElementById('audio-resume-btn')?.click()");
    const visibleResumed = await waitForState(cdp, sessionId, (s) => s.audio.state === 'running');
    check(
      'm3-audio: gesture after visibility return resumes audio',
      !!visibleResumed && visibleResumed.paused === true && visibleResumed.audio.running === true,
      visibleResumed ? JSON.stringify(visibleResumed.audio) : 'missing',
    );
    await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
    await waitForState(cdp, sessionId, (s) => s.paused === false);
    const beforeHideStub = await readAudioStub(cdp, sessionId);
    await evaluate(cdp, sessionId, "window.dispatchEvent(new Event('pagehide'))");
    const pageHidden = await waitForState(cdp, sessionId, (s) => s.audio.state === 'suspended');
    await evaluate(cdp, sessionId, "window.dispatchEvent(new Event('pageshow'))");
    await delay(150);
    const pageShown = await readFullState(cdp, sessionId);
    const pageStub = await readAudioStub(cdp, sessionId);
    check(
      'm3-audio: pagehide suspends and pageshow does not auto-resume',
      !!pageHidden &&
        !!pageShown &&
        pageShown.audio.state === 'suspended' &&
        pageShown.audio.running === false &&
        pageShown.audio.needsResumePrompt === true &&
        !!pageStub &&
        pageStub.resumeCalls === (beforeHideStub?.resumeCalls ?? -1),
      pageShown ? JSON.stringify({ audio: pageShown.audio, stub: pageStub }) : 'missing',
    );
    await dispatchMouse(cdp, sessionId, 'mousePressed', center);
    await delay(20);
    await dispatchMouse(cdp, sessionId, 'mouseReleased', center);
    const pageRecovered = await waitForState(cdp, sessionId, (s) => s.audio.state === 'running');
    check('m3-audio: gesture after pageshow resumes audio', !!pageRecovered && pageRecovered.audio.running === true);
    await touchTap(cdp, sessionId, pausePoint);
    await waitForState(cdp, sessionId, (s) => s.paused === true);
    await evaluate(cdp, sessionId, "document.getElementById('sound-mute-btn')?.click()");
    const muted = await waitForState(cdp, sessionId, (s) => s.comfort.soundMuted === true);
    const mutedUi = await readUi(cdp, sessionId);
    const mutedStored = await tryEvaluate<string>(cdp, sessionId, "localStorage.getItem('galetide.duel.mute.v1')");
    check(
      'm3-audio: mute toggle persists, zeroes gain and updates UI',
      !!muted &&
        muted.audio.muted === true &&
        muted.audio.effectiveVolume === 0 &&
        muted.comfort.soundMuted === true &&
        mutedStored === '1' &&
        mutedUi?.styles.soundMutePressed === 'true' &&
        mutedUi.styles.soundMuteText === 'UNMUTE' &&
        mutedUi.styles.soundValText === 'MUTED' &&
        mutedUi.styles.audioResumeHidden === true,
      muted ? JSON.stringify({ audio: muted.audio, stored: mutedStored, styles: mutedUi?.styles }) : 'missing',
    );
    await evaluate(cdp, sessionId, 'window.__m3ReloadMarker = 1');
    await cdp.send('Page.reload', {}, sessionId, 10000);
    const reloadDeadline = Date.now() + 12000;
    let reloadedState: FullGameState | null = null;
    while (Date.now() < reloadDeadline) {
      const markerPresent = await tryEvaluate<boolean>(cdp, sessionId, 'window.__m3ReloadMarker === 1');
      if (markerPresent === false) {
        const candidate = await readFullState(cdp, sessionId);
        if (candidate && candidate.phase === 'racing' && candidate.comfort.soundMuted === true) {
          reloadedState = candidate;
          break;
        }
      }
      await delay(120);
    }
    const reloadedStub = await readAudioStub(cdp, sessionId);
    const reloadedUi = await readUi(cdp, sessionId);
    check(
      'm3-audio: mute persists across reload and audio stays lazy',
      !!reloadedState &&
        reloadedState.comfort.soundMuted === true &&
        reloadedState.audio.muted === true &&
        reloadedState.audio.effectiveVolume === 0 &&
        reloadedState.audio.state === 'idle' &&
        reloadedState.audio.ready === false &&
        !!reloadedStub &&
        reloadedStub.created === 0 &&
        reloadedUi?.styles.soundMutePressed === 'true' &&
        reloadedUi.styles.soundMuteText === 'UNMUTE' &&
        reloadedUi.styles.soundValText === 'MUTED' &&
        reloadedUi.styles.audioResumeHidden === true,
      reloadedState
        ? JSON.stringify({
            audio: reloadedState.audio,
            comfort: reloadedState.comfort,
            stub: reloadedStub,
            styles: reloadedUi?.styles,
          })
        : 'missing',
    );
    await evaluate(cdp, sessionId, "document.getElementById('sound-mute-btn')?.click()");
    const unmuted = await waitForState(cdp, sessionId, (s) => s.comfort.soundMuted === false);
    const unmutedUi = await readUi(cdp, sessionId);
    const unmutedStored = await tryEvaluate<string>(cdp, sessionId, "localStorage.getItem('galetide.duel.mute.v1')");
    check(
      'm3-audio: unmute restores volume, UI and localStorage',
      !!unmuted &&
        unmuted.audio.muted === false &&
        unmuted.audio.effectiveVolume > 0 &&
        unmuted.comfort.soundMuted === false &&
        unmutedStored === '0' &&
        unmutedUi?.styles.soundMutePressed === 'false' &&
        unmutedUi.styles.soundMuteText === 'MUTE' &&
        unmutedUi.styles.soundValText === '55',
      unmuted ? JSON.stringify({ audio: unmuted.audio, stored: unmutedStored, styles: unmutedUi?.styles }) : 'missing',
    );
    return {};
  }

  if (scenario === 'm3-share') {
    const racing = await waitForState(
      cdp,
      sessionId,
      (s) => s.phase === 'racing' && s.ghost.samples >= 3,
      6000,
    );
    check(
      'm3-share: racing with ghost samples',
      !!racing,
      racing ? `samples=${racing.ghost.samples}` : 'missing',
    );
    if (!racing) return {};
    const opened = await evaluate<{ disabled: boolean; status: string; ready: boolean; url: string }>(
      cdp,
      sessionId,
      `(() => {
        window.__galetideDebug.openResult('win');
        const s = window.__galetideDebug.snapshot();
        return {
          disabled: document.getElementById('share-btn').disabled,
          status: document.getElementById('share-status').textContent,
          ready: s.share.ready,
          url: s.share.url,
        };
      })()`,
    );
    check(
      'm3-share: link precomputes before button enables',
      !!opened && opened.disabled === true && opened.ready === false && opened.status === 'Preparing link…',
      JSON.stringify(opened),
    );
    const ready = await waitForState(
      cdp,
      sessionId,
      (s) => s.phase === 'over' && s.share.ready && s.share.url.length > 0,
      5000,
    );
    check(
      'm3-share: prepared URL has seed, result and ghost under preferred cap',
      !!ready &&
        ready.share.ghostIncluded === true &&
        ready.share.url.length <= 2000 &&
        ready.share.url.includes(`seed=${SEED}`) &&
        ready.share.url.includes('#v=2&r=w') &&
        ready.share.url.includes('&g=v2'),
      ready
        ? JSON.stringify({ len: ready.share.url.length, ghost: ready.share.ghostIncluded, url: ready.share.url })
        : 'missing',
    );
    if (!ready) return {};
    const shareUrl = ready.share.url;
    const resultUi = await readUi(cdp, sessionId);
    check(
      'm3-share: result share button enabled and touch-sized',
      resultUi?.styles.shareBtnDisabled === false &&
        !!resultUi.rects.shareBtn &&
        resultUi.rects.shareBtn.visible &&
        resultUi.rects.shareBtn.w >= 44 &&
        resultUi.rects.shareBtn.h >= 44 &&
        resultUi.rects.postcardBtn?.visible === true,
      JSON.stringify({ disabled: resultUi?.styles.shareBtnDisabled, shareBtn: resultUi?.rects.shareBtn }),
    );
    const shareClick1 = await clickElement(cdp, sessionId, '#share-btn');
    const sharedText = await waitForText(cdp, sessionId, 'share-status', (t) => t === 'Shared.');
    const shareStub1 = await readShareStub(cdp, sessionId);
    check(
      'm3-share: Web Share called in trusted gesture with prepared URL',
      shareClick1 === true &&
        sharedText === 'Shared.' &&
        !!shareStub1 &&
        shareStub1.shareCalls.length === 1 &&
        shareStub1.shareCalls[0]?.url === shareUrl &&
        shareStub1.shareCalls[0]?.files === 0 &&
        shareStub1.shareCalls[0]?.active === true &&
        shareStub1.shareCalls[0]?.trustedEvent === true &&
        shareStub1.clipboardCalls.length === 0,
      JSON.stringify({ click: shareClick1, text: sharedText, stub: shareStub1 }),
    );
    await evaluate(cdp, sessionId, "window.__shareStub.shareMode = 'pending'");
    await clickElement(cdp, sessionId, '#share-btn');
    await clickElement(cdp, sessionId, '#share-btn');
    const pendingStub = await readShareStub(cdp, sessionId);
    const pendingUi = await readUi(cdp, sessionId);
    await evaluate(
      cdp,
      sessionId,
      "(() => { const p = window.__shareStub.pendingResolvers.shift(); if (p) p.resolve(); })()",
    );
    await delay(80);
    const settledStub = await readShareStub(cdp, sessionId);
    check(
      'm3-share: double-tap is ignored while Web Share is pending',
      !!pendingStub &&
        pendingStub.shareCalls.length === 2 &&
        pendingUi?.styles.shareStatusText === 'Shared.' &&
        !!settledStub &&
        settledStub.shareCalls.length === 2,
      JSON.stringify({ pending: pendingStub, settled: settledStub, status: pendingUi?.styles.shareStatusText }),
    );
    await evaluate(cdp, sessionId, "window.__shareStub.shareMode = 'abort'");
    await clickElement(cdp, sessionId, '#share-btn');
    const abortText = await waitForText(cdp, sessionId, 'share-status', (t) => t === 'Share cancelled.');
    const abortStub = await readShareStub(cdp, sessionId);
    const abortState = await readFullState(cdp, sessionId);
    check(
      'm3-share: AbortError cancels without clipboard fallback',
      abortText === 'Share cancelled.' &&
        !!abortStub &&
        abortStub.shareCalls.length === 3 &&
        abortStub.shareCalls[2]?.active === true &&
        abortStub.clipboardCalls.length === 0 &&
        abortState?.share.fallbackVisible === false,
      JSON.stringify({ text: abortText, stub: abortStub }),
    );
    await evaluate(
      cdp,
      sessionId,
      "window.__shareStub.shareMode = 'reject'; window.__shareStub.clipboardMode = 'resolve'",
    );
    await clickElement(cdp, sessionId, '#share-btn');
    const copiedText = await waitForText(cdp, sessionId, 'share-status', (t) => t.startsWith('Link copied ('));
    const copiedStub = await readShareStub(cdp, sessionId);
    const copiedUi = await readUi(cdp, sessionId);
    check(
      'm3-share: Web Share rejection falls back to clipboard',
      copiedText.includes(`Link copied (${shareUrl.length} chars, with ghost)`) &&
        !copiedText.includes(shareUrl) &&
        !!copiedStub &&
        copiedStub.shareCalls.length === 4 &&
        copiedStub.clipboardCalls.length === 1 &&
        copiedStub.clipboardCalls[0] === shareUrl &&
        copiedStub.clipboardActive[0] === true &&
        copiedUi?.styles.shareUrlHidden === true &&
        copiedUi.styles.shareUrlValue === '',
      JSON.stringify({ text: copiedText, stub: copiedStub, hidden: copiedUi?.styles.shareUrlHidden }),
    );
    await evaluate(
      cdp,
      sessionId,
      `(() => {
        Object.defineProperty(navigator, 'share', { configurable: true, writable: true, value: undefined });
        window.__shareStub.clipboardMode = 'reject';
        document.execCommand = () => false;
      })()`,
    );
    await clickElement(cdp, sessionId, '#share-btn');
    const fallbackText = await waitForText(
      cdp,
      sessionId,
      'share-status',
      (t) => t === 'Copy failed — select the link below.',
    );
    const fallbackState = await waitForState(cdp, sessionId, (s) => s.share.fallbackVisible === true, 2500);
    const fallbackUi = await readUi(cdp, sessionId);
    const fallbackStub = await readShareStub(cdp, sessionId);
    const sel = fallbackUi?.styles.shareUrlSelection as
      | { start: number; end: number; active: boolean; length: number }
      | null
      | undefined;
    check(
      'm3-share: failed copy exposes focused, selected, readonly URL',
      fallbackText === 'Copy failed — select the link below.' &&
        !fallbackText.includes(shareUrl) &&
        fallbackText.length < 80 &&
        !!fallbackState &&
        fallbackState.share.fallbackVisible === true &&
        fallbackUi?.styles.shareUrlHidden === false &&
        fallbackUi.styles.shareUrlValue === shareUrl &&
        fallbackUi.styles.shareUrlReadonly === true &&
        !!sel &&
        sel.active === true &&
        sel.start === 0 &&
        sel.end === shareUrl.length &&
        sel.length === shareUrl.length &&
        !!fallbackUi.rects.shareUrl &&
        fallbackUi.rects.shareUrl.visible &&
        fallbackUi.rects.shareUrl.w >= 44 &&
        fallbackUi.rects.shareUrl.h >= 44 &&
        rectInsideViewport(fallbackUi.rects.shareUrl, fallbackUi.viewport),
      JSON.stringify({
        text: fallbackText,
        valueMatches: fallbackUi?.styles.shareUrlValue === shareUrl,
        sel,
        rect: fallbackUi?.rects.shareUrl,
        vp: fallbackUi?.viewport,
      }),
    );
    check(
      'm3-share: selectable fallback keeps status URL-free and clipboard attempted once',
      !!fallbackStub &&
        fallbackStub.clipboardCalls.length === 2 &&
        fallbackStub.clipboardCalls[1] === shareUrl &&
        fallbackStub.shareCalls.length === 4,
      JSON.stringify(fallbackStub),
    );
    return {};
  }

  if (scenario === 'm3-poster') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('m3-poster: reached racing phase', !!racing);
    if (!racing) return {};
    const opened = await evaluate<boolean>(
      cdp,
      sessionId,
      "window.__galetideDebug?.openResult?.('win') === true",
    );
    check('m3-poster: debug seam opens result', opened === true, String(opened));
    if (opened !== true) return {};
    const prepared = await waitForState(
      cdp,
      sessionId,
      (s) => s.phase === 'over' && s.share.posterReady === true && s.share.posterBusy === false && s.share.ready === true,
      6000,
    );
    check('m3-poster: poster blob precomputed before click', !!prepared, prepared ? JSON.stringify(prepared.share) : 'missing');
    if (!prepared) return {};
    const preparedUi = await readUi(cdp, sessionId);
    check(
      'm3-poster: postcard button enabled after precompute',
      preparedUi?.styles.postcardBtnDisabled === false &&
        !!preparedUi.rects.postcardBtn &&
        preparedUi.rects.postcardBtn.visible &&
        preparedUi.rects.postcardBtn.w >= 44 &&
        preparedUi.rects.postcardBtn.h >= 44,
      JSON.stringify({ disabled: preparedUi?.styles.postcardBtnDisabled, rect: preparedUi?.rects.postcardBtn }),
    );
    const fileName = `galetide-last-broadside-${SEED}.png`;
    const waitPosterImage = async (): Promise<boolean> => {
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        const info = await tryEvaluate<{ complete: boolean; w: number; h: number }>(
          cdp,
          sessionId,
          `(() => {
            const img = document.getElementById('poster-img');
            return img ? { complete: img.complete, w: img.naturalWidth, h: img.naturalHeight } : null;
          })()`,
        );
        if (info?.complete && info.w === 1200 && info.h === 630) return true;
        await delay(50);
      }
      return false;
    };
    await evaluate(
      cdp,
      sessionId,
      `(() => {
        window.__shareStub.canShareFiles = true;
        window.__shareStub.shareMode = 'resolve';
      })()`,
    );
    const postcardClick1 = await clickElement(cdp, sessionId, '#postcard-btn');
    const sharedText = await waitForText(cdp, sessionId, 'share-status', (t) => t === 'Poster shared.');
    const shareStub = await readShareStub(cdp, sessionId);
    const afterShareUi = await readUi(cdp, sessionId);
    const shareCall = shareStub?.shareCalls[0];
    check(
      'm3-poster: Web Share files uses cached PNG in trusted gesture',
      postcardClick1 === true &&
        sharedText === 'Poster shared.' &&
        !!shareStub &&
        shareStub.canShareCalls.length === 1 &&
        shareStub.canShareCalls[0]?.files === 1 &&
        shareStub.canShareCalls[0]?.active === true &&
        shareStub.shareCalls.length === 1 &&
        shareCall?.files === 1 &&
        shareCall.fileInfo[0]?.name === fileName &&
        shareCall.fileInfo[0]?.type === 'image/png' &&
        (shareCall.fileInfo[0]?.size ?? 0) > 0 &&
        shareCall.url === undefined &&
        shareCall.active === true &&
        shareCall.trustedEvent === true &&
        afterShareUi?.styles.posterModalHidden === true,
      JSON.stringify({ click: postcardClick1, text: sharedText, stub: shareStub, modalHidden: afterShareUi?.styles.posterModalHidden }),
    );
    const urlStub0 = await readUrlStub(cdp, sessionId);
    check(
      'm3-poster: Web Share files path creates no object URL',
      !!urlStub0 && urlStub0.created.length === 0,
      JSON.stringify(urlStub0),
    );
    await evaluate(cdp, sessionId, "window.__shareStub.shareMode = 'pending'");
    await clickElement(cdp, sessionId, '#postcard-btn');
    await clickElement(cdp, sessionId, '#postcard-btn');
    const posterPendingStub = await readShareStub(cdp, sessionId);
    await evaluate(
      cdp,
      sessionId,
      "(() => { const p = window.__shareStub.pendingResolvers.shift(); if (p) p.resolve(); })()",
    );
    await delay(80);
    const posterSettledStub = await readShareStub(cdp, sessionId);
    check(
      'm3-poster: double-tap is ignored while poster Web Share is pending',
      !!posterPendingStub &&
        posterPendingStub.shareCalls.length === 2 &&
        !!posterSettledStub &&
        posterSettledStub.shareCalls.length === 2 &&
        posterSettledStub.canShareCalls.length === 2,
      JSON.stringify({ pending: posterPendingStub, settled: posterSettledStub }),
    );
    await evaluate(cdp, sessionId, "window.__shareStub.shareMode = 'resolve'; window.__shareStub.canShareFiles = false");
    await clickElement(cdp, sessionId, '#postcard-btn');
    const modalState = await waitForState(cdp, sessionId, (s) => s.share.posterModal === true, 3000);
    const imgReady1 = await waitPosterImage();
    check('m3-poster: poster image decodes at 1200x630', imgReady1);
    const modalText = await waitForText(
      cdp,
      sessionId,
      'poster-status',
      (t) => t === 'Poster ready — long-press the image to save.',
    );
    const urlStub1 = await readUrlStub(cdp, sessionId);
    const modalUi = await readUi(cdp, sessionId);
    const modalCreated = urlStub1?.created[0] ?? '';
    const modalBlob = urlStub1?.blobs[0];
    check(
      'm3-poster: fallback opens modal with blob img and download link',
      !!modalState &&
        modalState.share.posterModal === true &&
        modalState.lifecycle.modal === 'poster-modal' &&
        modalState.lifecycle.activeElement === 'poster-close' &&
        modalState.lifecycle.inertCount > 0 &&
        modalText === 'Poster ready — long-press the image to save.' &&
        !!urlStub1 &&
        urlStub1.created.length === 1 &&
        urlStub1.revoked.length === 0 &&
        modalBlob?.type === 'image/png' &&
        (modalBlob?.size ?? 0) > 0 &&
        modalUi?.styles.posterModalHidden === false &&
        modalUi.styles.posterImgSrc === modalCreated &&
        modalUi.styles.posterImgSrc.startsWith('blob:') &&
        String(modalUi.styles.posterImgAlt).includes(fileName) &&
        modalUi.styles.posterDownloadHref === modalCreated &&
        modalUi.styles.posterDownloadName === fileName &&
        modalUi.styles.posterStatusText === 'Poster ready — long-press the image to save.' &&
        modalUi.styles.shareStatusText === '',
      JSON.stringify({ state: modalState?.lifecycle, share: modalState?.share, urls: urlStub1, styles: modalUi?.styles }),
    );
    const modalFocus = await tryEvaluate<{
      active: string | null;
      modalInert: boolean;
      resultInert: boolean;
      sceneInert: boolean;
      srInert: boolean;
      contains: boolean;
      ids: string[];
    }>(
      cdp,
      sessionId,
      `(() => {
        const modal = document.getElementById('poster-modal');
        const sel = 'button:not([disabled]):not([hidden]), a[href], input:not([disabled]):not([hidden]), select:not([disabled]):not([hidden]), textarea:not([disabled]):not([hidden]), [tabindex]:not([tabindex="-1"])';
        return {
          active: document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null,
          modalInert: modal ? modal.inert : null,
          resultInert: document.getElementById('duel-result')?.inert === true,
          sceneInert: document.getElementById('scene')?.inert === true,
          srInert: !!document.getElementById('sr-status')?.closest('[inert]'),
          contains: modal ? modal.contains(document.activeElement) : false,
          ids: modal ? [...modal.querySelectorAll(sel)].filter((n) => !n.closest('[hidden]') && n.getClientRects().length > 0).map((n) => n.id || n.tagName) : [],
        };
      })()`,
    );
    check(
      'm3-poster: poster modal traps focus and inerts backdrop',
      !!modalFocus &&
        modalFocus.active === 'poster-close' &&
        modalFocus.modalInert === false &&
        modalFocus.resultInert === true &&
        modalFocus.sceneInert === true &&
        modalFocus.srInert === false &&
        modalFocus.contains === true &&
        modalFocus.ids.join(',') === 'poster-close,poster-download',
      JSON.stringify(modalFocus),
    );
    await pressTab(cdp, sessionId, true);
    const shiftActive = await tryEvaluate<string | null>(
      cdp,
      sessionId,
      "document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null",
    );
    check('m3-poster: Shift+Tab wraps from close to download', shiftActive === 'poster-download', String(shiftActive));
    await pressTab(cdp, sessionId, false);
    const tabActive = await tryEvaluate<string | null>(
      cdp,
      sessionId,
      "document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null",
    );
    check('m3-poster: Tab wraps from download back to close', tabActive === 'poster-close', String(tabActive));
    check(
      'm3-poster: modal image, actions and text fit viewport/touch targets',
      !!modalUi &&
        rectInsideViewport(modalUi.rects.posterModal, modalUi.viewport) &&
        rectInsideViewport(modalUi.rects.posterPanel, modalUi.viewport) &&
        !!modalUi.rects.posterImg &&
        modalUi.rects.posterImg.visible &&
        modalUi.rects.posterImg.w > 0 &&
        modalUi.rects.posterImg.h >= 80 &&
        !!modalUi.rects.posterClose &&
        modalUi.rects.posterClose.visible &&
        modalUi.rects.posterClose.w >= 44 &&
        modalUi.rects.posterClose.h >= 44 &&
        !!modalUi.rects.posterDownload &&
        modalUi.rects.posterDownload.visible &&
        modalUi.rects.posterDownload.w >= 44 &&
        modalUi.rects.posterDownload.h >= 44,
      JSON.stringify({
        modal: modalUi?.rects.posterModal,
        panel: modalUi?.rects.posterPanel,
        img: modalUi?.rects.posterImg,
        close: modalUi?.rects.posterClose,
        download: modalUi?.rects.posterDownload,
        vp: modalUi?.viewport,
      }),
    );
    if (modalUi) checkFontsMin(check, 'm3-poster-modal', modalUi, ['posterDesc', 'posterStatus']);
    await delay(2300);
    const urlStubWait = await readUrlStub(cdp, sessionId);
    const modalStill = await readFullState(cdp, sessionId);
    check(
      'm3-poster: object URL stays alive past old 2s revoke window',
      !!urlStubWait &&
        urlStubWait.created.length === 1 &&
        urlStubWait.revoked.length === 0 &&
        modalStill?.share.posterModal === true,
      JSON.stringify({
        created: urlStubWait?.created.length,
        revoked: urlStubWait?.revoked.length,
        modal: modalStill?.share.posterModal,
      }),
    );
    await keyboardDownUp(cdp, sessionId, 'Escape', 'Escape', 27);
    const afterEscape = await waitForState(
      cdp,
      sessionId,
      (s) =>
        s.share.posterModal === false &&
        s.lifecycle.modal === 'duel-result' &&
        s.lifecycle.activeElement === 'postcard-btn',
      2500,
    );
    const escapeUi = await readUi(cdp, sessionId);
    const escapeUrlStub = await readUrlStub(cdp, sessionId);
    check(
      'm3-poster: Escape closes poster modal, revokes URL and keeps game unpaused',
      !!afterEscape &&
        afterEscape.paused === false &&
        afterEscape.share.posterModal === false &&
        afterEscape.lifecycle.modal === 'duel-result' &&
        afterEscape.lifecycle.activeElement === 'postcard-btn' &&
        escapeUi?.styles.posterModalHidden === true &&
        escapeUi.styles.posterImgSrc === '' &&
        escapeUi.styles.posterStatusText === '' &&
        !!escapeUrlStub &&
        escapeUrlStub.revoked.includes(modalCreated),
      JSON.stringify({
        state: afterEscape?.lifecycle,
        paused: afterEscape?.paused,
        ui: escapeUi?.styles,
        revoked: escapeUrlStub?.revoked,
      }),
    );
    await clickElement(cdp, sessionId, '#postcard-btn');
    const modal2 = await waitForState(cdp, sessionId, (s) => s.share.posterModal === true, 2500);
    await waitPosterImage();
    const urlStub2 = await readUrlStub(cdp, sessionId);
    const secondUrl = urlStub2?.created[1] ?? '';
    await clickElement(cdp, sessionId, '#poster-close');
    const afterClose = await waitForState(
      cdp,
      sessionId,
      (s) =>
        s.share.posterModal === false &&
        s.lifecycle.modal === 'duel-result' &&
        s.lifecycle.activeElement === 'postcard-btn',
      2500,
    );
    const urlStub3 = await readUrlStub(cdp, sessionId);
    check(
      'm3-poster: close button closes modal and revokes its blob URL',
      !!modal2 &&
        secondUrl !== '' &&
        secondUrl !== modalCreated &&
        !!afterClose &&
        afterClose.paused === false &&
        afterClose.share.posterModal === false &&
        afterClose.lifecycle.modal === 'duel-result' &&
        afterClose.lifecycle.activeElement === 'postcard-btn' &&
        !!urlStub3 &&
        urlStub3.created.length === 2 &&
        urlStub3.revoked.includes(secondUrl),
      JSON.stringify({ secondUrl, created: urlStub3?.created.length, revoked: urlStub3?.revoked }),
    );
    await clickElement(cdp, sessionId, '#postcard-btn');
    const modal3 = await waitForState(cdp, sessionId, (s) => s.share.posterModal === true, 2500);
    await waitPosterImage();
    const urlStub4 = await readUrlStub(cdp, sessionId);
    const thirdUrl = urlStub4?.created[2] ?? '';
    await evaluate(cdp, sessionId, "window.dispatchEvent(new Event('pagehide'))");
    const afterPagehide = await waitForState(cdp, sessionId, (s) => s.share.posterModal === false, 2000);
    const pagehideUi = await readUi(cdp, sessionId);
    const urlStub5 = await readUrlStub(cdp, sessionId);
    check(
      'm3-poster: pagehide closes modal and revokes blob URL',
      !!modal3 &&
        thirdUrl !== '' &&
        !!afterPagehide &&
        afterPagehide.share.posterModal === false &&
        pagehideUi?.styles.posterModalHidden === true &&
        pagehideUi.styles.posterImgSrc === '' &&
        !!urlStub5 &&
        urlStub5.created.length === 3 &&
        urlStub5.revoked.includes(thirdUrl),
      JSON.stringify({
        thirdUrl,
        modal: afterPagehide?.share.posterModal,
        ui: pagehideUi?.styles,
        revoked: urlStub5?.revoked,
      }),
    );
    await evaluate(cdp, sessionId, "window.dispatchEvent(new Event('pageshow'))");
    await evaluate(
      cdp,
      sessionId,
      `(() => {
        window.__m3PosterTimers = [];
        const realSetTimeout = window.setTimeout;
        window.__m3RealSetTimeout = realSetTimeout;
        window.setTimeout = function (fn, ms) {
          if (ms === 60000) {
            window.__m3PosterTimers.push(ms);
            return realSetTimeout.call(window, fn, 150);
          }
          return realSetTimeout.apply(window, arguments);
        };
      })()`,
    );
    await clickElement(cdp, sessionId, '#postcard-btn');
    const modal4 = await waitForState(cdp, sessionId, (s) => s.share.posterModal === true, 2500);
    await waitPosterImage();
    const urlStub6 = await readUrlStub(cdp, sessionId);
    const fourthUrl = urlStub6?.created[3] ?? '';
    const afterAutoRevoke = await waitForState(
      cdp,
      sessionId,
      (s) => s.share.posterModal === false && s.lifecycle.modal === 'duel-result',
      2500,
    );
    const autoUi = await readUi(cdp, sessionId);
    const autoTimers = await tryEvaluate<number[]>(cdp, sessionId, 'window.__m3PosterTimers');
    const urlStub7 = await readUrlStub(cdp, sessionId);
    await evaluate(cdp, sessionId, 'window.setTimeout = window.__m3RealSetTimeout');
    check(
      'm3-poster: 60s revoke timer closes modal and releases URL (accelerated)',
      !!modal4 &&
        fourthUrl !== '' &&
        Array.isArray(autoTimers) &&
        autoTimers.length === 1 &&
        autoTimers[0] === 60000 &&
        !!afterAutoRevoke &&
        afterAutoRevoke.share.posterModal === false &&
        afterAutoRevoke.lifecycle.modal === 'duel-result' &&
        autoUi?.styles.posterModalHidden === true &&
        autoUi.styles.posterImgSrc === '' &&
        !!urlStub7 &&
        urlStub7.created.length === 4 &&
        urlStub7.revoked.includes(fourthUrl),
      JSON.stringify({
        fourthUrl,
        timers: autoTimers,
        modal: afterAutoRevoke?.share.posterModal,
        ui: autoUi?.styles,
        revoked: urlStub7?.revoked,
      }),
    );
    await clickElement(cdp, sessionId, '#postcard-btn');
    const finalModal = await waitForState(cdp, sessionId, (s) => s.share.posterModal === true, 2500);
    const imgReadyFinal = await waitPosterImage();
    check(
      'm3-poster: modal reopens for screenshot evidence',
      !!finalModal && finalModal.share.posterModal === true && imgReadyFinal,
    );
    return {};
  }

  if (scenario === 'm3-poster-fail') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('m3-poster-fail: reached racing phase', !!racing);
    if (!racing) return {};
    const opened = await evaluate<boolean>(
      cdp,
      sessionId,
      "window.__galetideDebug?.openResult?.('win') === true",
    );
    check('m3-poster-fail: debug seam opens result', opened === true, String(opened));
    if (opened !== true) return {};
    const preparedThrow = await waitForState(
      cdp,
      sessionId,
      (s) => s.phase === 'over' && s.share.posterBusy === false && s.share.posterReady === false,
      4000,
    );
    const throwUi = await readUi(cdp, sessionId);
    check(
      'm3-poster-fail: toBlob throw leaves postcard clickable with no cached blob',
      !!preparedThrow &&
        preparedThrow.share.posterReady === false &&
        preparedThrow.share.posterModal === false &&
        throwUi?.styles.postcardBtnDisabled === false,
      JSON.stringify({ share: preparedThrow?.share, disabled: throwUi?.styles.postcardBtnDisabled }),
    );
    await evaluate(cdp, sessionId, "document.getElementById('postcard-btn')?.click()");
    const throwText = await waitForText(
      cdp,
      sessionId,
      'share-status',
      (t) => t === 'Could not create poster in this browser.',
    );
    const throwState = await readFullState(cdp, sessionId);
    const throwUi2 = await readUi(cdp, sessionId);
    const throwUrls = await readUrlStub(cdp, sessionId);
    check(
      'm3-poster-fail: toBlob throw reports honest error without modal or URL',
      throwText === 'Could not create poster in this browser.' &&
        !!throwState &&
        throwState.share.posterModal === false &&
        throwUi2?.styles.posterModalHidden === true &&
        throwUi2.styles.shareStatusText === 'Could not create poster in this browser.' &&
        !!throwUrls &&
        throwUrls.created.length === 0,
      JSON.stringify({ text: throwText, modal: throwState?.share.posterModal, urls: throwUrls }),
    );
    await evaluate(cdp, sessionId, "document.getElementById('duel-again')?.click()");
    const racing2 = await waitForPhase(cdp, sessionId, 'racing');
    check('m3-poster-fail: restart reaches racing', !!racing2);
    if (!racing2) return {};
    await evaluate(cdp, sessionId, "window.__posterStub.mode = 'null'");
    const opened2 = await evaluate<boolean>(
      cdp,
      sessionId,
      "window.__galetideDebug?.openResult?.('win') === true",
    );
    check('m3-poster-fail: debug seam opens second result', opened2 === true, String(opened2));
    if (opened2 !== true) return {};
    const preparedNull = await waitForState(
      cdp,
      sessionId,
      (s) => s.phase === 'over' && s.share.posterBusy === false && s.share.posterReady === false,
      4000,
    );
    const nullUi = await readUi(cdp, sessionId);
    check(
      'm3-poster-fail: toBlob null leaves postcard clickable with no cached blob',
      !!preparedNull &&
        preparedNull.share.posterReady === false &&
        preparedNull.share.posterModal === false &&
        nullUi?.styles.postcardBtnDisabled === false,
      JSON.stringify({ share: preparedNull?.share, disabled: nullUi?.styles.postcardBtnDisabled }),
    );
    await evaluate(cdp, sessionId, "document.getElementById('postcard-btn')?.click()");
    const nullText = await waitForText(
      cdp,
      sessionId,
      'share-status',
      (t) => t === 'Could not create poster in this browser.',
    );
    const nullState = await readFullState(cdp, sessionId);
    const nullUi2 = await readUi(cdp, sessionId);
    const nullUrls = await readUrlStub(cdp, sessionId);
    check(
      'm3-poster-fail: toBlob null reports honest error without false success',
      nullText === 'Could not create poster in this browser.' &&
        !!nullState &&
        nullState.share.posterModal === false &&
        nullUi2?.styles.posterModalHidden === true &&
        nullUi2.styles.shareStatusText === 'Could not create poster in this browser.' &&
        !!nullUrls &&
        nullUrls.created.length === 0,
      JSON.stringify({ text: nullText, modal: nullState?.share.posterModal, urls: nullUrls }),
    );
    return {};
  }

  if (scenario === 'm3-challenge') {
    type BannerInfo = { text: string; hidden: boolean };
    const readBanner = async (): Promise<BannerInfo | null> =>
      (await tryEvaluate<BannerInfo>(
        cdp,
        sessionId,
        `(() => {
          const b = document.getElementById('challenge-banner');
          return b ? { text: (b.textContent ?? '').trim(), hidden: b.hidden } : null;
        })()`,
      )) ?? null;
    const waitChallenge = (
      predicate: (s: FullGameState) => boolean,
      timeoutMs = 12000,
    ): Promise<FullGameState | null> =>
      waitForState(cdp, sessionId, (s) => s.phase === 'racing' && predicate(s), timeoutMs);
    const setHashAndWait = async (
      hash: string,
      predicate: (s: FullGameState) => boolean,
    ): Promise<FullGameState | null> => {
      await evaluate(
        cdp,
        sessionId,
        `(() => { window.__m3HashMarker = 1; location.hash = ${JSON.stringify(hash)}; })()`,
      );
      const state = await waitChallenge(predicate, 12000);
      const markerPresent = await tryEvaluate<boolean>(cdp, sessionId, 'window.__m3HashMarker === 1');
      check(
        `m3-challenge: hashchange reloads document (${hash.slice(0, 14)})`,
        !!state && markerPresent === false,
        `state=${!!state} marker=${String(markerPresent)}`,
      );
      return state;
    };
    const initial = await waitChallenge(
      (s) => s.challenge.version === 2 && s.challenge.versionOk === true && s.challenge.hasGhost === true,
    );
    const initialBanner = await readBanner();
    check(
      'm3-challenge: old v2 ghost link decodes with result and ghost',
      !!initial &&
        initial.challenge.result?.outcome === 'win' &&
        initial.challenge.result.time === 72.3 &&
        initial.challenge.result.hull === 100 &&
        initial.challenge.result.salvos === 5 &&
        initial.challenge.result.hits === 3 &&
        initial.challenge.versionOk === true &&
        initial.challenge.version === 2 &&
        initial.challenge.assisted === false &&
        initial.challenge.ghostDropped === null &&
        initial.challenge.hasGhost === true &&
        initial.practiceMode === false &&
        !!initialBanner &&
        initialBanner.hidden === false &&
        initialBanner.text.includes('GHOST CHALLENGE — WIN · 72.3s · 100 HULL') &&
        initialBanner.text.includes('GHOST SHIP ABOARD'),
      initial ? JSON.stringify({ challenge: initial.challenge, banner: initialBanner, practice: initial.practiceMode }) : 'missing',
    );
    const invalid = await setHashAndWait(
      '#v=2&r=l30.0-40-2-1&g=not-a-ghost',
      (s) => s.challenge.result?.outcome === 'lose' && s.challenge.ghostDropped === 'invalid',
    );
    const invalidBanner = await readBanner();
    check(
      'm3-challenge: invalid ghost keeps result and marks result-only',
      !!invalid &&
        invalid.challenge.versionOk === true &&
        invalid.challenge.version === 2 &&
        invalid.challenge.result?.time === 30 &&
        invalid.challenge.result.hull === 40 &&
        invalid.challenge.result.salvos === 2 &&
        invalid.challenge.result.hits === 1 &&
        invalid.challenge.hasGhost === false &&
        invalid.challenge.ghostDropped === 'invalid' &&
        !!invalidBanner &&
        invalidBanner.hidden === false &&
        invalidBanner.text.includes('GHOST CHALLENGE — LOSS · 30.0s · 40 HULL') &&
        invalidBanner.text.includes('RESULT ONLY'),
      invalid ? JSON.stringify({ challenge: invalid.challenge, banner: invalidBanner }) : 'missing',
    );
    const hugeGhost = 'A'.repeat(4100);
    const oversized = await setHashAndWait(
      `#v=2&r=w10.0-90-1-1&g=${hugeGhost}`,
      (s) => s.challenge.result?.time === 10 && s.challenge.ghostDropped === 'length',
    );
    const oversizedBanner = await readBanner();
    check(
      'm3-challenge: oversized ghost keeps result and drops ghost',
      !!oversized &&
        oversized.challenge.versionOk === true &&
        oversized.challenge.result?.outcome === 'win' &&
        oversized.challenge.result.hull === 90 &&
        oversized.challenge.result.salvos === 1 &&
        oversized.challenge.result.hits === 1 &&
        oversized.challenge.hasGhost === false &&
        oversized.challenge.ghostDropped === 'length' &&
        !!oversizedBanner &&
        oversizedBanner.hidden === false &&
        oversizedBanner.text.includes('GHOST CHALLENGE — WIN · 10.0s · 90 HULL') &&
        oversizedBanner.text.includes('RESULT ONLY'),
      oversized ? JSON.stringify({ challenge: oversized.challenge, banner: oversizedBanner }) : 'missing',
    );
    const v1 = await setHashAndWait(
      '#v=1&r=w72.3-100-5-3',
      (s) =>
        s.challenge.version === 1 &&
        s.challenge.versionOk === true &&
        s.challenge.result?.outcome === 'win' &&
        s.challenge.ghostDropped === null,
    );
    const v1Banner = await readBanner();
    check(
      'm3-challenge: legacy v1 result-only link stays compatible',
      !!v1 &&
        v1.challenge.versionOk === true &&
        v1.challenge.result?.time === 72.3 &&
        v1.challenge.result.hull === 100 &&
        v1.challenge.hasGhost === false &&
        v1.challenge.ghostDropped === null &&
        !!v1Banner &&
        v1Banner.hidden === false &&
        v1Banner.text.includes('GHOST CHALLENGE — WIN · 72.3s · 100 HULL') &&
        !v1Banner.text.includes('GHOST SHIP ABOARD') &&
        !v1Banner.text.includes('RESULT ONLY'),
      v1 ? JSON.stringify({ challenge: v1.challenge, banner: v1Banner }) : 'missing',
    );
    const garbage = await setHashAndWait(
      '#garbage',
      (s) => s.challenge.result === null && s.challenge.versionOk === false && s.challenge.hasGhost === false,
    );
    const garbageBanner = await readBanner();
    check(
      'm3-challenge: garbage hash clears incoming challenge',
      !!garbage &&
        garbage.challenge.result === null &&
        garbage.challenge.version === null &&
        garbage.challenge.versionOk === false &&
        garbage.challenge.hasGhost === false &&
        garbage.challenge.ghostDropped === null &&
        garbage.practiceMode === false &&
        garbage.seed === Number(SEED) &&
        !!garbageBanner &&
        garbageBanner.hidden === true,
      garbage ? JSON.stringify({ challenge: garbage.challenge, banner: garbageBanner, practice: garbage.practiceMode }) : 'missing',
    );
    await evaluate(
      cdp,
      sessionId,
      `(() => {
        window.__m3NavMarker = 1;
        location.href = location.pathname + '?debug=1&desktop=1#garbage';
      })()`,
    );
    const noSeedGarbage = await waitChallenge(
      (s) => s.practiceMode === true && s.challenge.result === null && s.challenge.versionOk === false,
      15000,
    );
    const noSeedGarbageMarker = await tryEvaluate<boolean>(cdp, sessionId, 'window.__m3NavMarker === 1');
    const noSeedGarbageBanner = await readBanner();
    check(
      'm3-challenge: garbage hash without seed is not a fixed challenge',
      !!noSeedGarbage &&
        noSeedGarbageMarker === false &&
        noSeedGarbage.challenge.result === null &&
        noSeedGarbage.challenge.versionOk === false &&
        noSeedGarbage.practiceMode === true &&
        !!noSeedGarbageBanner &&
        noSeedGarbageBanner.hidden === true,
      noSeedGarbage
        ? JSON.stringify({
            challenge: noSeedGarbage.challenge,
            practice: noSeedGarbage.practiceMode,
            banner: noSeedGarbageBanner,
            marker: noSeedGarbageMarker,
          })
        : 'missing',
    );
    await evaluate(
      cdp,
      sessionId,
      `(() => {
        window.__m3NavMarker = 1;
        location.href = location.pathname + '?debug=1&desktop=1#v=1&r=w72.3-100-5-3';
      })()`,
    );
    const noSeedValid = await waitChallenge(
      (s) =>
        s.practiceMode === false &&
        s.challenge.version === 1 &&
        s.challenge.versionOk === true &&
        s.challenge.result?.outcome === 'win',
      15000,
    );
    const noSeedValidMarker = await tryEvaluate<boolean>(cdp, sessionId, 'window.__m3NavMarker === 1');
    const noSeedValidBanner = await readBanner();
    check(
      'm3-challenge: valid challenge hash without seed stays fixed challenge',
      !!noSeedValid &&
        noSeedValidMarker === false &&
        noSeedValid.challenge.result?.time === 72.3 &&
        noSeedValid.challenge.result.hull === 100 &&
        noSeedValid.challenge.hasGhost === false &&
        noSeedValid.practiceMode === false &&
        !!noSeedValidBanner &&
        noSeedValidBanner.hidden === false &&
        noSeedValidBanner.text.includes('GHOST CHALLENGE — WIN · 72.3s · 100 HULL'),
      noSeedValid
        ? JSON.stringify({
            challenge: noSeedValid.challenge,
            practice: noSeedValid.practiceMode,
            banner: noSeedValidBanner,
            marker: noSeedValidMarker,
          })
        : 'missing',
    );
    return {};
  }

  if (scenario === 'm3-desktop') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('m3-desktop: reached racing phase', !!racing);
    if (!racing) return {};
    const layout = await readLayout(cdp, sessionId);
    const ui0 = await readUi(cdp, sessionId);
    check(
      'm3-desktop: desktop touch overlay hidden and keyboard hints visible',
      !!layout &&
        (layout.root?.hidden === true || layout.root?.display === 'none') &&
        !!ui0 &&
        ui0.styles.controlsDisplay !== 'none' &&
        ui0.rects.shareBtn?.visible !== true,
      JSON.stringify({ root: layout?.root, controls: ui0?.styles.controlsDisplay }),
    );
    const audio0 = await readFullState(cdp, sessionId);
    const stub0 = await readAudioStub(cdp, sessionId);
    check(
      'm3-desktop: audio starts lazy with no context',
      !!audio0 &&
        audio0.audio.state === 'idle' &&
        audio0.audio.ready === false &&
        !!stub0 &&
        stub0.created === 0,
      JSON.stringify({ audio: audio0?.audio, stub: stub0 }),
    );
    await keyboardDownUp(cdp, sessionId, 'Escape', 'Escape', 27);
    const paused = await waitForState(cdp, sessionId, (s) => s.paused === true, 2000);
    const pausedAudio = await readAudioStub(cdp, sessionId);
    const pausedUi = await readUi(cdp, sessionId);
    check(
      'm3-desktop: keyboard pause creates context, suspends audio and shows prompt',
      !!paused &&
        paused.lifecycle.modal === 'duel-pause' &&
        paused.audio.state === 'suspended' &&
        paused.audio.ready === true &&
        paused.audio.needsResumePrompt === true &&
        !!pausedAudio &&
        pausedAudio.created === 1 &&
        pausedAudio.suspendCalls >= 1 &&
        pausedUi?.styles.audioResumeHidden === false,
      paused
        ? JSON.stringify({
            audio: paused.audio,
            stub: pausedAudio,
            hidden: pausedUi?.styles.audioResumeHidden,
          })
        : 'missing',
    );
    await keyboardDownUp(cdp, sessionId, 'Escape', 'Escape', 27);
    const resumed = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused === false && s.audio.state === 'running',
      2000,
    );
    const resumedAudio = await readAudioStub(cdp, sessionId);
    const resumedUi = await readUi(cdp, sessionId);
    check(
      'm3-desktop: Escape resume gesture restores running audio',
      !!resumed &&
        resumed.audio.needsResumePrompt === false &&
        !!resumedAudio &&
        resumedAudio.created === 1 &&
        resumedAudio.resumeCalls >= 2 &&
        resumedUi?.styles.audioResumeHidden === true,
      resumed ? JSON.stringify({ audio: resumed.audio, stub: resumedAudio }) : 'missing',
    );
    const ghostReady = await waitForState(cdp, sessionId, (s) => s.ghost.samples >= 2, 3000);
    check(
      'm3-desktop: ghost sampling active before result',
      !!ghostReady,
      ghostReady ? `samples=${ghostReady.ghost.samples}` : 'missing',
    );
    await evaluate(
      cdp,
      sessionId,
      `(() => {
        window.__shareStub.canShareFiles = true;
        window.__galetideDebug.openResult('win');
      })()`,
    );
    const over = await waitForState(
      cdp,
      sessionId,
      (s) => s.phase === 'over' && s.share.ready && s.share.url.length > 0 && s.share.posterReady === true,
      6000,
    );
    check(
      'm3-desktop: result prepares share URL and poster blob',
      !!over &&
        over.share.url.length <= 2000 &&
        over.share.url.includes(`seed=${SEED}`) &&
        over.share.url.includes('#v=2&r=w') &&
        over.share.posterReady === true &&
        over.share.posterModal === false,
      over
        ? JSON.stringify({ len: over.share.url.length, ghost: over.share.ghostIncluded, poster: over.share.posterReady })
        : 'missing',
    );
    if (!over) return {};
    const url = over.share.url;
    const resultUi = await readUi(cdp, sessionId);
    check(
      'm3-desktop: result panel and share button fit desktop viewport',
      !!resultUi &&
        rectInsideViewport(resultUi.rects.resultPanel, resultUi.viewport) &&
        !!resultUi.rects.shareBtn &&
        resultUi.rects.shareBtn.visible &&
        resultUi.rects.shareBtn.h >= 44 &&
        resultUi.styles.shareBtnDisabled === false,
      JSON.stringify({ panel: resultUi?.rects.resultPanel, share: resultUi?.rects.shareBtn, vp: resultUi?.viewport }),
    );
    const desktopShareClick = await clickElement(cdp, sessionId, '#share-btn');
    const copyText = await waitForText(cdp, sessionId, 'share-status', (t) => t.startsWith('Link copied ('));
    const copyStub = await readShareStub(cdp, sessionId);
    const copyUi = await readUi(cdp, sessionId);
    check(
      'm3-desktop: trusted share click copies via clipboard despite Web Share stub',
      desktopShareClick === true &&
        copyText.includes(`Link copied (${url.length} chars`) &&
        copyText.includes('with ghost') &&
        !copyText.includes(url) &&
        !!copyStub &&
        copyStub.shareCalls.length === 0 &&
        copyStub.canShareCalls.length === 0 &&
        copyStub.clipboardCalls.length === 1 &&
        copyStub.clipboardCalls[0] === url &&
        copyStub.clipboardActive[0] === true &&
        copyUi?.styles.shareUrlHidden === true,
      JSON.stringify({ click: desktopShareClick, text: copyText, stub: copyStub, hidden: copyUi?.styles.shareUrlHidden }),
    );
    const desktopPosterClick = await clickElement(cdp, sessionId, '#postcard-btn');
    const downloadText = await waitForText(
      cdp,
      sessionId,
      'share-status',
      (t) => t === 'Poster download started.',
    );
    const downloadState = await readFullState(cdp, sessionId);
    const downloadUi = await readUi(cdp, sessionId);
    const urlStub = await readUrlStub(cdp, sessionId);
    const desktopPosterStub = await readShareStub(cdp, sessionId);
    check(
      'm3-desktop: postcard downloads PNG via anchor without Web Share or modal',
      desktopPosterClick === true &&
        downloadText === 'Poster download started.' &&
        !!downloadState &&
        downloadState.share.posterModal === false &&
        downloadUi?.styles.posterModalHidden === true &&
        !!urlStub &&
        urlStub.created.length === 1 &&
        urlStub.blobs[0]?.type === 'image/png' &&
        (urlStub.blobs[0]?.size ?? 0) > 0 &&
        urlStub.revoked.length === 0 &&
        !!desktopPosterStub &&
        desktopPosterStub.shareCalls.length === 0 &&
        desktopPosterStub.canShareCalls.length === 0,
      JSON.stringify({
        text: downloadText,
        state: downloadState?.share,
        urls: urlStub,
        styles: downloadUi?.styles,
        stub: desktopPosterStub,
      }),
    );
    return {};
  }

  if (scenario === 'm4-mobile-low') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('m4-mobile-low: reached racing phase', !!racing);
    if (!racing) return {};
    const st = await waitForState(cdp, sessionId, (s) => s.quality.tier === 'low' && s.loop.running && s.quality.renderPath === 'direct', 4000);
    const lod = st?.quality.lod;
    check(
      'm4-mobile-low: coarse low-core device boots Low',
      !!st &&
        st.device.lowCores === true &&
        st.device.coarsePointer === true &&
        st.device.highPostfxSupported === false &&
        st.quality.tier === 'low' &&
        st.quality.pref === 'auto',
      st ? JSON.stringify({ device: st.device, quality: st.quality }) : 'missing',
    );
    check(
      'm4-mobile-low: Low DPR cap, anisotropy, FPS cap and LOD',
      !!st &&
        st.quality.pixelRatio === 0.75 &&
        st.quality.postfx === false &&
        st.quality.renderPath === 'direct' &&
        st.quality.anisotropy === 1 &&
        st.quality.fpsCap === 30 &&
        st.loop.cap === 30 &&
        !!lod &&
        lod.skyWidthSegments === 24 &&
        lod.skyHeightSegments === 14 &&
        lod.skyCloudOctaves === 3 &&
        lod.skyScudOctaves === 2 &&
        lod.oceanRings === 80 &&
        lod.oceanSectors === 64 &&
        lod.oceanVertices === 81 * 65 &&
        lod.skyVertices === 25 * 15,
      st ? JSON.stringify({ quality: st.quality, loop: st.loop }) : 'missing',
    );
    const lowWin0 = await evaluate<{ now: number; rendered: number; gated: number; cap: number }>(
      cdp,
      sessionId,
      `(() => { const l = window.__galetideDebug.snapshot().loop; return { now: performance.now(), rendered: l.rendered, gated: l.gated, cap: l.cap }; })()`,
    );
    await delay(650);
    const lowWin1 = await evaluate<{ now: number; rendered: number; gated: number; cap: number }>(
      cdp,
      sessionId,
      `(() => { const l = window.__galetideDebug.snapshot().loop; return { now: performance.now(), rendered: l.rendered, gated: l.gated, cap: l.cap }; })()`,
    );
    const lowWinMs = lowWin0 && lowWin1 ? lowWin1.now - lowWin0.now : 0;
    const lowWinFrames = lowWin0 && lowWin1 ? lowWin1.rendered - lowWin0.rendered : 0;
    check(
      'm4-mobile-low: rendered frames in wall window stay under 30fps cap',
      !!lowWin0 &&
        !!lowWin1 &&
        lowWin0.cap === 30 &&
        lowWinMs > 0 &&
        lowWinFrames > 0 &&
        lowWinFrames <= Math.floor((lowWinMs / 1000) * lowWin0.cap) + 2,
      JSON.stringify({ ms: lowWinMs, frames: lowWinFrames, gated: (lowWin1?.gated ?? 0) - (lowWin0?.gated ?? 0), cap: lowWin0?.cap }),
    );
    const fx = await readFxTelemetry(cdp, sessionId);
    check(
      'm4-mobile-low: no PostFX, soft depth or plume allocated',
      !!fx &&
        fx.tier === 'low' &&
        fx.low === true &&
        fx.softDepth.available === false &&
        fx.softDepth.enabled === false &&
        fx.volumePlume.available === false &&
        fx.volumePlume.enabled === false,
      JSON.stringify(fx),
    );
    const highDisabled = await evaluate<boolean>(cdp, sessionId, "document.getElementById('quality-high')?.disabled === true");
    const clamped = await evaluate<string>(cdp, sessionId, "window.__galetideDebug.setQuality('high')");
    const afterClamp = await readFullState(cdp, sessionId);
    check(
      'm4-mobile-low: explicit High clamps to Medium without HDR',
      clamped === 'medium' &&
        !!afterClamp &&
        afterClamp.quality.tier === 'medium' &&
        afterClamp.quality.pref === 'medium' &&
        afterClamp.quality.postfx === false &&
        highDisabled === true,
      JSON.stringify({ clamped, highDisabled, quality: afterClamp?.quality }),
    );
    await evaluate(cdp, sessionId, "window.__galetideDebug.setQuality('auto')");
    const autoCommit = await evaluate<{ tier: string; pending: string | null }>(
      cdp,
      sessionId,
      `(() => {
        const d = window.__galetideDebug;
        d.feedQuality(Array(480).fill(10), performance.now() + 11000);
        return d.commitQuality();
      })()`,
    );
    check(
      'm4-mobile-low: coarse auto monitor never promotes to High',
      !!autoCommit && autoCommit.tier === 'medium' && autoCommit.pending === null,
      JSON.stringify(autoCommit),
    );
    await evaluate(cdp, sessionId, "window.__galetideDebug.setQuality('low')");
    await waitForState(cdp, sessionId, (s) => s.quality.tier === 'low', 1500);
    return {};
  }

  if (scenario === 'm4-mobile-medium') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('m4-mobile-medium: reached racing phase', !!racing);
    if (!racing) return {};
    const st = await waitForState(cdp, sessionId, (s) => s.quality.tier === 'medium' && s.loop.running && s.quality.renderPath === 'direct', 4000);
    const lod = st?.quality.lod;
    check(
      'm4-mobile-medium: coarse high-core device boots Medium',
      !!st &&
        st.device.lowCores === false &&
        st.device.coarsePointer === true &&
        st.device.highPostfxSupported === false &&
        st.quality.tier === 'medium' &&
        st.quality.pref === 'auto',
      st ? JSON.stringify({ device: st.device, quality: st.quality }) : 'missing',
    );
    check(
      'm4-mobile-medium: Medium DPR cap, anisotropy, FPS cap and LOD',
      !!st &&
        st.quality.pixelRatio === 1 &&
        st.quality.postfx === false &&
        st.quality.renderPath === 'direct' &&
        st.quality.anisotropy === 2 &&
        st.quality.fpsCap === 60 &&
        st.loop.cap === 60 &&
        !!lod &&
        lod.skyWidthSegments === 32 &&
        lod.skyHeightSegments === 20 &&
        lod.skyCloudOctaves === 4 &&
        lod.skyScudOctaves === 3 &&
        lod.oceanRings === 112 &&
        lod.oceanSectors === 96 &&
        lod.oceanVertices === 113 * 97 &&
        lod.skyVertices === 33 * 21,
      st ? JSON.stringify({ quality: st.quality, loop: st.loop }) : 'missing',
    );
    const fx = await readFxTelemetry(cdp, sessionId);
    check(
      'm4-mobile-medium: no PostFX, soft depth or plume allocated',
      !!fx &&
        fx.tier === 'medium' &&
        fx.low === false &&
        fx.softDepth.available === false &&
        fx.softDepth.enabled === false &&
        fx.volumePlume.available === false &&
        fx.volumePlume.enabled === false,
      JSON.stringify(fx),
    );
    const highDisabled = await evaluate<boolean>(cdp, sessionId, "document.getElementById('quality-high')?.disabled === true");
    const clamped = await evaluate<string>(cdp, sessionId, "window.__galetideDebug.setQuality('high')");
    check(
      'm4-mobile-medium: explicit High clamps and disables High button',
      clamped === 'medium' && highDisabled === true,
      JSON.stringify({ clamped, highDisabled }),
    );
    await evaluate(cdp, sessionId, "window.__galetideDebug.setQuality('low')");
    const low = await waitForState(cdp, sessionId, (s) => s.quality.tier === 'low', 1500);
    const fxLow = await readFxTelemetry(cdp, sessionId);
    check(
      'm4-mobile-medium: switching to Low updates DPR/LOD/anisotropy/FPS cap',
      !!low &&
        low.quality.pixelRatio === 0.75 &&
        low.quality.anisotropy === 1 &&
        low.quality.lod.oceanRings === 80 &&
        low.quality.lod.skyWidthSegments === 24 &&
        low.loop.cap === 30 &&
        fxLow?.tier === 'low' &&
        fxLow.low === true,
      low ? JSON.stringify({ quality: low.quality, loop: low.loop, fx: fxLow }) : 'missing',
    );
    await evaluate(cdp, sessionId, "window.__galetideDebug.setQuality('medium')");
    const mid = await waitForState(cdp, sessionId, (s) => s.quality.tier === 'medium' && s.quality.renderPath === 'direct', 2500);
    check(
      'm4-mobile-medium: switching back to Medium restores DPR/LOD/anisotropy/FPS cap',
      !!mid &&
        mid.quality.pixelRatio === 1 &&
        mid.quality.anisotropy === 2 &&
        mid.quality.lod.oceanRings === 112 &&
        mid.quality.lod.oceanSectors === 96 &&
        mid.loop.cap === 60,
      mid ? JSON.stringify({ quality: mid.quality, loop: mid.loop }) : 'missing',
    );
    return {};
  }

  if (scenario === 'm4-loop') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('m4-loop: reached racing phase', !!racing);
    if (!racing) return {};
    const s0 = await waitForState(cdp, sessionId, (s) => s.loop.running, 1500);
    await delay(350);
    const s1 = await readFullState(cdp, sessionId);
    check(
      'm4-loop: running loop renders and clamps dt',
      !!s0 &&
        !!s1 &&
        s1.loop.running === true &&
        s1.loop.rendered > s0.loop.rendered &&
        s1.loop.lastDtMs > 0 &&
        s1.loop.lastDtMs <= 50.001,
      s1 ? JSON.stringify({ before: s0?.loop, after: s1.loop }) : 'missing',
    );
    const loopWin0 = await evaluate<{ now: number; rendered: number; gated: number; cap: number }>(
      cdp,
      sessionId,
      `(() => { const l = window.__galetideDebug.snapshot().loop; return { now: performance.now(), rendered: l.rendered, gated: l.gated, cap: l.cap }; })()`,
    );
    await delay(650);
    const loopWin1 = await evaluate<{ now: number; rendered: number; gated: number; cap: number }>(
      cdp,
      sessionId,
      `(() => { const l = window.__galetideDebug.snapshot().loop; return { now: performance.now(), rendered: l.rendered, gated: l.gated, cap: l.cap }; })()`,
    );
    const loopWinMs = loopWin0 && loopWin1 ? loopWin1.now - loopWin0.now : 0;
    const loopWinFrames = loopWin0 && loopWin1 ? loopWin1.rendered - loopWin0.rendered : 0;
    check(
      'm4-loop: rendered frames in wall window stay under 60fps cap',
      !!loopWin0 &&
        !!loopWin1 &&
        loopWin0.cap === 60 &&
        loopWinMs > 0 &&
        loopWinFrames > 0 &&
        loopWinFrames <= Math.floor((loopWinMs / 1000) * loopWin0.cap) + 2,
      JSON.stringify({ ms: loopWinMs, frames: loopWinFrames, cap: loopWin0?.cap }),
    );
    await keyboardDownUp(cdp, sessionId, 'Escape', 'Escape', 27);
    const p0 = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused === true && s.loop.running === false && s.lifecycle.modal === 'duel-pause',
      2500,
    );
    await delay(350);
    const p1 = await readFullState(cdp, sessionId);
    check(
      'm4-loop: pause cancels rAF and freezes sim/render counters',
      !!p0 &&
        !!p1 &&
        p0.paused === true &&
        p0.loop.running === false &&
        p1.loop.running === false &&
        p1.loop.rendered === p0.loop.rendered &&
        p1.loop.gated === p0.loop.gated &&
        p1.t === p0.t &&
        p1.quality.samples === 0 &&
        p1.quality.slowWindows === 0 &&
        p1.quality.fastWindows === 0,
      p1 ? JSON.stringify({ pause: p0?.loop, later: p1.loop, t: [p0?.t, p1.t], quality: p1.quality }) : 'missing',
    );
    await keyboardDownUp(cdp, sessionId, 'Escape', 'Escape', 27);
    const r0 = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused === false && s.loop.running === true && s.lifecycle.modal === null,
      2500,
    );
    await delay(300);
    const r1 = await readFullState(cdp, sessionId);
    check(
      'm4-loop: resume restarts rAF, resets warmup window and keeps dt clamped',
      !!r0 &&
        !!r1 &&
        r1.loop.running === true &&
        r1.loop.rendered > r0.loop.rendered &&
        r1.loop.lastDtMs <= 50.001 &&
        r0.quality.warmup === true &&
        r0.quality.samples === 0,
      r1 ? JSON.stringify({ resume: r0?.loop, warmup: r0?.quality.warmup, samples: r0?.quality.samples, later: r1.loop }) : 'missing',
    );
    await setSyntheticHidden(cdp, sessionId, true);
    const h0 = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused === true && s.lifecycle.pauseReason === 'hidden' && s.loop.running === false,
      2500,
    );
    await delay(300);
    const h1 = await readFullState(cdp, sessionId);
    check(
      'm4-loop: visibility hidden stops rAF and freezes counters',
      !!h0 &&
        !!h1 &&
        h1.loop.running === false &&
        h1.loop.rendered === h0.loop.rendered &&
        h1.loop.gated === h0.loop.gated &&
        h1.t === h0.t &&
        h1.quality.samples === 0 &&
        h1.quality.slowWindows === 0 &&
        h1.quality.fastWindows === 0,
      h1 ? JSON.stringify({ hidden: h0?.loop, later: h1.loop, t: [h0?.t, h1.t], quality: h1.quality }) : 'missing',
    );
    await setSyntheticHidden(cdp, sessionId, false);
    await delay(250);
    const h2 = await readFullState(cdp, sessionId);
    check(
      'm4-loop: visibility visible stays paused until deliberate resume',
      !!h2 && h2.paused === true && h2.loop.running === false && h2.lifecycle.modal === 'duel-pause',
      h2 ? JSON.stringify({ lifecycle: h2.lifecycle, loop: h2.loop }) : 'missing',
    );
    const resumedClick = await clickElement(cdp, sessionId, '#resume-btn');
    const r2 = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused === false && s.loop.running === true && s.lifecycle.modal === null,
      2500,
    );
    await delay(300);
    const r3 = await readFullState(cdp, sessionId);
    check(
      'm4-loop: resume button restarts loop after hidden pause',
      resumedClick === true && !!r2 && !!r3 && !!h1 && r3.loop.running === true && r3.loop.rendered > h1.loop.rendered,
      r3 ? JSON.stringify({ click: resumedClick, loop: r3.loop }) : 'missing',
    );
    await evaluate(cdp, sessionId, "window.__galetideDebug.setQuality('low')");
    const cadenceBase = await waitForState(
      cdp,
      sessionId,
      (s) => s.quality.tier === 'low' && s.quality.renderPath === 'direct' && s.loop.running,
      2500,
    );
    await evaluate(cdp, sessionId, "window.__galetideDebug.setQuality('auto')");
    const cadence = await evaluate<{
      pending: string | null;
      fastWindows: number;
      slowWindows: number;
      samples: number;
      tier: string;
      pref: string;
    }>(
      cdp,
      sessionId,
      `(() => {
        const d = window.__galetideDebug;
        d.feedQuality(Array(480).fill(1000 / 60), performance.now() + 11000);
        const q = d.snapshot().quality;
        return { pending: q.pending, fastWindows: q.fastWindows, slowWindows: q.slowWindows, samples: q.samples, tier: q.tier, pref: q.pref };
      })()`,
    );
    check(
      'm4-loop: capped 60fps cadence at Low stays neutral for monitor',
      !!cadenceBase &&
        !!cadence &&
        cadence.tier === 'low' &&
        cadence.pref === 'auto' &&
        cadence.pending === null &&
        cadence.fastWindows === 0 &&
        cadence.slowWindows === 0 &&
        cadence.samples === 0,
      JSON.stringify({ base: cadenceBase?.quality.tier, cadence }),
    );
    return {};
  }

  if (scenario === 'm4-context') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('m4-context: reached racing phase', !!racing);
    if (!racing) return {};
    const initial = await waitForState(cdp, sessionId, (s) => s.loop.running && !s.context.lost, 1500);
    const ui0 = await readContextUi(cdp, sessionId);
    check(
      'm4-context: overlay hidden and context alive before loss',
      !!initial && !!ui0 && initial.context.lost === false && ui0.hidden === true,
      JSON.stringify({ context: initial?.context, ui: ui0 }),
    );
    const queued = await evaluate<{ tier: string; pending: string | null }>(
      cdp,
      sessionId,
      `(() => {
        const d = window.__galetideDebug;
        d.feedQuality(Array(60).fill(40), performance.now() + 11000);
        const q = d.snapshot().quality;
        return { tier: q.tier, pending: q.pending };
      })()`,
    );
    check(
      'm4-context: pending downgrade queued before loss',
      !!queued && queued.tier === 'medium' && queued.pending === 'low',
      JSON.stringify(queued),
    );
    const lose = await evaluate<boolean>(cdp, sessionId, 'window.__galetideDebug.loseContext()');
    check('m4-context: loseContext debug helper accepted', lose === true, String(lose));
    const lost = await waitForState(
      cdp,
      sessionId,
      (s) => s.context.lost === true && s.paused === true && s.loop.running === false && s.lifecycle.modal === 'context-overlay',
      3000,
    );
    const uiLost = await readContextUi(cdp, sessionId);
    check(
      'm4-context: loss pauses loop, keeps pending quality, shows context overlay',
      !!lost &&
        lost.context.lost === true &&
        lost.quality.contextLost === true &&
        lost.quality.tier === 'medium' &&
        lost.quality.pending === 'low' &&
        lost.paused === true &&
        lost.loop.running === false &&
        lost.lifecycle.modal === 'context-overlay' &&
        contextOverlayShown(uiLost) &&
        uiLost?.activeInOverlay === true &&
        uiLost?.buttonDisabled === true &&
        (uiLost?.buttonText ?? '').includes('RESTORING') &&
        (uiLost?.sr ?? '').includes('Graphics context lost'),
      lost ? JSON.stringify({ context: lost.context, quality: lost.quality, loop: lost.loop, ui: uiLost }) : 'missing',
    );
    if (!lost) return {};
    await delay(300);
    const lostLater = await readFullState(cdp, sessionId);
    check(
      'm4-context: loop stays stopped while context is lost',
      !!lostLater &&
        lostLater.loop.running === false &&
        lostLater.loop.rendered === lost.loop.rendered &&
        lostLater.t === lost.t,
      lostLater ? JSON.stringify({ loop: lostLater.loop, t: lostLater.t }) : 'missing',
    );
    await keyboardDownUp(cdp, sessionId, 'Escape', 'Escape', 27);
    await delay(150);
    const afterEscape = await readFullState(cdp, sessionId);
    check(
      'm4-context: Escape does not dismiss overlay or resume while lost',
      !!afterEscape &&
        afterEscape.context.lost === true &&
        afterEscape.paused === true &&
        afterEscape.loop.running === false &&
        afterEscape.lifecycle.modal === 'context-overlay',
      afterEscape ? JSON.stringify({ context: afterEscape.context, lifecycle: afterEscape.lifecycle }) : 'missing',
    );
    const restore = await evaluate<boolean>(cdp, sessionId, 'window.__galetideDebug.restoreContext()');
    check('m4-context: restoreContext debug helper accepted', restore === true, String(restore));
    const restored = await waitForState(
      cdp,
      sessionId,
      (s) => s.context.lost === false && s.paused === true && s.loop.running === false && s.lifecycle.modal === 'context-overlay',
      5000,
    );
    const uiRestored = await readContextUi(cdp, sessionId);
    check(
      'm4-context: restore clears lost flag, applies pending tier, focuses tap-to-resume, keeps loop paused',
      !!restored &&
        restored.context.lost === false &&
        restored.quality.contextLost === false &&
        restored.quality.tier === 'low' &&
        restored.quality.pending === null &&
        restored.paused === true &&
        restored.loop.running === false &&
        restored.lifecycle.modal === 'context-overlay' &&
        contextOverlayShown(uiRestored) &&
        uiRestored?.buttonDisabled === false &&
        uiRestored?.activeInOverlay === true &&
        uiRestored?.active === 'context-resume-btn' &&
        (uiRestored?.buttonText ?? '').includes('TAP TO RESUME') &&
        (uiRestored?.sr ?? '').includes('Graphics restored'),
      restored ? JSON.stringify({ context: restored.context, quality: restored.quality, loop: restored.loop, ui: uiRestored }) : 'missing',
    );
    if (!restored) return {};
    const click = await clickElement(cdp, sessionId, '#context-resume-btn');
    const resumed = await waitForState(
      cdp,
      sessionId,
      (s) =>
        s.context.lost === false &&
        s.paused === false &&
        s.loop.running === true &&
        s.lifecycle.modal === null &&
        s.loop.rendered > restored.loop.rendered,
      4000,
    );
    await delay(120);
    const after = (await waitForState(cdp, sessionId, (s) => s.loop.rendered > restored.loop.rendered, 2000)) ?? (await readFullState(cdp, sessionId));
    const uiAfter = await readContextUi(cdp, sessionId);
    const perf = await readPerf(cdp, sessionId);
    check(
      'm4-context: tap-to-resume restarts loop and renders again',
      click === true &&
        !!resumed &&
        !!after &&
        after.context.lost === false &&
        after.paused === false &&
        after.loop.running === true &&
        after.loop.rendered > restored.loop.rendered &&
        after.t > restored.t &&
        after.lifecycle.modal === null &&
        uiAfter?.hidden === true &&
        !!perf &&
        perf.calls > 0,
      after ? JSON.stringify({ click, loop: after.loop, ui: uiAfter, perf }) : 'missing',
    );
    const beforeRestartStages = after?.stageStarts ?? 0;
    await evaluate(cdp, sessionId, 'window.__galetideDebug.restart()');
    const restarted = await waitForPhase(cdp, sessionId, 'racing', 12000);
    check(
      'm4-context: restart after restore reaches racing with loop running',
      !!restarted &&
        restarted.stageStarts >= beforeRestartStages + 1 &&
        restarted.loop.running === true &&
        restarted.context.lost === false,
      restarted ? JSON.stringify({ stages: [beforeRestartStages, restarted.stageStarts], loop: restarted.loop }) : 'missing',
    );
    if (!restarted) return {};
    await evaluate(cdp, sessionId, 'window.__galetideDebug.loseContext()');
    const lost2 = await waitForState(
      cdp,
      sessionId,
      (s) => s.context.lost === true && s.paused === true && s.loop.running === false && s.lifecycle.modal === 'context-overlay',
      3000,
    );
    await evaluate(cdp, sessionId, 'window.__galetideDebug.restoreContext()');
    const restored2 = await waitForState(
      cdp,
      sessionId,
      (s) => s.context.lost === false && s.paused === true && s.loop.running === false && s.lifecycle.modal === 'context-overlay',
      5000,
    );
    const click2 = await clickElement(cdp, sessionId, '#context-resume-btn');
    const resumed2 = await waitForState(
      cdp,
      sessionId,
      (s) =>
        s.context.lost === false &&
        s.paused === false &&
        s.loop.running === true &&
        s.lifecycle.modal === null &&
        s.loop.rendered > restarted.loop.rendered,
      4000,
    );
    check(
      'm4-context: second loss/restore after restart resumes cleanly',
      !!lost2 && !!restored2 && click2 === true && !!resumed2 && resumed2.loop.running === true,
      JSON.stringify({ lost: lost2?.context, restored: restored2?.context, click2, loop: resumed2?.loop }),
    );
    await evaluate(cdp, sessionId, "window.__galetideDebug.setQuality('medium')");
    await waitForState(cdp, sessionId, (s) => s.quality.tier === 'medium' && s.loop.running, 3000);
    return {};
  }

  if (scenario === 'm4-memory') {
    const racing = await waitForPhase(cdp, sessionId, 'racing', 12000);
    check('m4-memory: reached racing phase', !!racing);
    if (!racing) return {};
    const s0 = await waitForState(
      cdp,
      sessionId,
      (s) => s.quality.tier === 'high' && s.quality.postfx && s.quality.renderPath === 'postfx' && s.loop.running,
      5000,
    );
    const fx0 = await readFxTelemetry(cdp, sessionId);
    const perf0 = await readPerf(cdp, sessionId);
    check(
      'm4-memory: desktop High starts with PostFX, soft depth, plume and high LOD',
      !!s0 &&
        s0.quality.tier === 'high' &&
        s0.quality.pref === 'auto' &&
        s0.quality.postfx === true &&
        s0.quality.anisotropy === 4 &&
        s0.quality.fpsCap === 60 &&
        s0.quality.lod.skyWidthSegments === 32 &&
        s0.quality.lod.skyHeightSegments === 20 &&
        s0.quality.lod.skyCloudOctaves === 4 &&
        s0.quality.lod.skyScudOctaves === 3 &&
        s0.quality.lod.oceanRings === 150 &&
        s0.quality.lod.oceanSectors === 128 &&
        s0.quality.lod.oceanVertices === 151 * 129 &&
        s0.quality.lod.skyVertices === 33 * 21 &&
        !!fx0 &&
        fx0.softDepth.available === true &&
        fx0.softDepth.enabled === true &&
        fx0.softDepth.width > 0 &&
        fx0.softDepth.height > 0 &&
        fx0.volumePlume.available === true,
      JSON.stringify({ quality: s0?.quality, fx: fx0 }),
    );
    check(
      'm4-memory: initial renderer.info has live calls/geometries/textures',
      !!perf0 && perf0.calls > 0 && perf0.geometries > 0 && perf0.textures > 0,
      JSON.stringify(perf0),
    );
    await evaluate(cdp, sessionId, "window.__galetideDebug.setQuality('medium')");
    const med = await waitForState(
      cdp,
      sessionId,
      (s) => s.quality.tier === 'medium' && s.quality.postfx === false && s.quality.renderPath === 'direct',
      4000,
    );
    await delay(120);
    const fxMed = await readFxTelemetry(cdp, sessionId);
    const perfMed = await readPerf(cdp, sessionId);
    check(
      'm4-memory: High to Medium disposes PostFX/plume and updates LOD/anisotropy',
      !!med &&
        !!fxMed &&
        !!perfMed &&
        !!perf0 &&
        med.quality.postfx === false &&
        med.quality.anisotropy === 2 &&
        med.quality.lod.oceanRings === 112 &&
        med.quality.lod.oceanSectors === 96 &&
        fxMed.softDepth.available === false &&
        fxMed.volumePlume.available === false &&
        perfMed.textures < perf0.textures &&
        perfMed.geometries <= perf0.geometries + 2,
      JSON.stringify({ quality: med?.quality, fx: fxMed, perf0, perfMed }),
    );
    await evaluate(cdp, sessionId, "window.__galetideDebug.setQuality('high')");
    const high1 = await waitForState(
      cdp,
      sessionId,
      (s) => s.quality.tier === 'high' && s.quality.postfx === true && s.quality.renderPath === 'postfx',
      5000,
    );
    await delay(120);
    const fxHigh1 = await readFxTelemetry(cdp, sessionId);
    const perfHigh1 = await readPerf(cdp, sessionId);
    check(
      'm4-memory: Medium back to High recreates PostFX/plume without growth',
      !!high1 &&
        !!fxHigh1 &&
        !!perfHigh1 &&
        !!perf0 &&
        high1.quality.anisotropy === 4 &&
        high1.quality.lod.oceanRings === 150 &&
        fxHigh1.softDepth.available === true &&
        fxHigh1.softDepth.enabled === true &&
        fxHigh1.volumePlume.available === true &&
        perfHigh1.textures <= perf0.textures + 2 &&
        perfHigh1.geometries <= perf0.geometries + 2,
      JSON.stringify({ quality: high1?.quality, fx: fxHigh1, perf0, perfHigh1 }),
    );
    for (let i = 0; i < 2; i++) {
      await evaluate(cdp, sessionId, "window.__galetideDebug.setQuality('medium')");
      await waitForState(
        cdp,
        sessionId,
        (s) => s.quality.tier === 'medium' && s.quality.postfx === false && s.quality.renderPath === 'direct',
        4000,
      );
      await evaluate(cdp, sessionId, "window.__galetideDebug.setQuality('high')");
      await waitForState(
        cdp,
        sessionId,
        (s) => s.quality.tier === 'high' && s.quality.postfx === true && s.quality.renderPath === 'postfx',
        5000,
      );
    }
    await delay(120);
    const perfCycle = await readPerf(cdp, sessionId);
    check(
      'm4-memory: repeated High/Medium cycles keep renderer.info bounded',
      !!perfCycle &&
        !!perf0 &&
        perfCycle.textures <= perf0.textures + 2 &&
        perfCycle.geometries <= perf0.geometries + 2 &&
        perfCycle.calls > 0 &&
        perfCycle.calls <= perf0.calls + 10,
      JSON.stringify({ perf0, perfCycle }),
    );
    const base = await readFullState(cdp, sessionId);
    const perfBase = await readPerf(cdp, sessionId);
    const baseStages = base?.stageStarts ?? 0;
    let restarted = 0;
    for (let i = 1; i <= 5; i++) {
      await evaluate(cdp, sessionId, 'window.__galetideDebug.restart()');
      const st = await waitForState(
        cdp,
        sessionId,
        (s) =>
          s.stageStarts >= baseStages + i &&
          (s.phase === 'countdown' || s.phase === 'racing') &&
          s.quality.renderPath === 'postfx',
        5000,
      );
      if (st) restarted++;
      await delay(60);
    }
    const afterRestart = await readFullState(cdp, sessionId);
    const perfRestart = await readPerf(cdp, sessionId);
    check(
      'm4-memory: five restarts reuse scene resources without unbounded growth',
      restarted === 5 &&
        !!afterRestart &&
        afterRestart.stageStarts === baseStages + 5 &&
        afterRestart.loop.running === true &&
        !!perfBase &&
        !!perfRestart &&
        perfRestart.textures <= perfBase.textures + 2 &&
        perfRestart.geometries <= perfBase.geometries + 2 &&
        perfRestart.calls > 0 &&
        perfRestart.calls <= perfBase.calls + 10,
      JSON.stringify({ restarted, perfBase, perfRestart }),
    );
    const beforeResize = await readFullState(cdp, sessionId);
    const resizeBase = beforeResize?.layout.resizeCount ?? -1;
    await setViewport(cdp, sessionId, 1024, 768, 1, false);
    const resizedSmall = await waitForState(
      cdp,
      sessionId,
      (s) =>
        s.layout.resizeCount === resizeBase + 1 &&
        Math.abs(s.layout.width - 1024) <= 1 &&
        Math.abs(s.layout.height - 768) <= 1 &&
        s.quality.postfx === true &&
        s.quality.renderPath === 'postfx',
      4000,
    );
    const fxResized = await readFxTelemetry(cdp, sessionId);
    check(
      'm4-memory: High resize debounces once and keeps PostFX intact',
      !!resizedSmall &&
        resizedSmall.quality.postfx === true &&
        !!fxResized &&
        fxResized.softDepth.available === true &&
        fxResized.softDepth.enabled === true &&
        fxResized.softDepth.width > 0 &&
        fxResized.volumePlume.available === true,
      JSON.stringify({ resized: resizedSmall?.layout, quality: resizedSmall?.quality, fx: fxResized }),
    );
    await setViewport(cdp, sessionId, 1280, 720, 1, false);
    const resizedBack = await waitForState(
      cdp,
      sessionId,
      (s) =>
        !!resizedSmall &&
        s.layout.resizeCount === resizedSmall.layout.resizeCount + 1 &&
        Math.abs(s.layout.width - 1280) <= 1 &&
        Math.abs(s.layout.height - 720) <= 1 &&
        s.quality.postfx === true &&
        s.quality.renderPath === 'postfx',
      4000,
    );
    await delay(100);
    const perfAfterResize = await readPerf(cdp, sessionId);
    check(
      'm4-memory: desktop 1280x720 High PostFX restored after resize with bounded draw calls',
      !!resizedBack &&
        !!perf0 &&
        !!perfAfterResize &&
        resizedBack.quality.tier === 'high' &&
        resizedBack.quality.anisotropy === 4 &&
        resizedBack.loop.running === true &&
        perfAfterResize.calls > 0 &&
        perfAfterResize.calls <= perf0.calls + 10 &&
        perfAfterResize.textures <= perf0.textures + 2,
      resizedBack
        ? JSON.stringify({ layout: resizedBack.layout, quality: resizedBack.quality, perf0, perfAfterResize })
        : 'missing',
    );
    return {};
  }

  if (scenario === 'm4-desktop') {
    const racing = await waitForPhase(cdp, sessionId, 'racing', 12000);
    check('m4-desktop: reached racing phase', !!racing);
    if (!racing) return {};
    const s0 = await waitForState(
      cdp,
      sessionId,
      (s) => s.quality.tier === 'high' && s.quality.postfx && s.quality.renderPath === 'postfx' && s.loop.running,
      5000,
    );
    const fx0 = await readFxTelemetry(cdp, sessionId);
    const perf0 = await readPerf(cdp, sessionId);
    check(
      'm4-desktop: High desktop keeps postfx, soft depth, plume, LOD and anisotropy',
      !!s0 &&
        s0.device.coarsePointer === false &&
        s0.device.highPostfxSupported === true &&
        s0.quality.tier === 'high' &&
        s0.quality.pref === 'auto' &&
        s0.quality.pixelRatio === 1 &&
        s0.quality.postfx === true &&
        s0.quality.renderPath === 'postfx' &&
        s0.quality.anisotropy === 4 &&
        s0.quality.fpsCap === 60 &&
        s0.loop.cap === 60 &&
        s0.quality.lod.skyWidthSegments === 32 &&
        s0.quality.lod.skyHeightSegments === 20 &&
        s0.quality.lod.skyCloudOctaves === 4 &&
        s0.quality.lod.skyScudOctaves === 3 &&
        s0.quality.lod.oceanRings === 150 &&
        s0.quality.lod.oceanSectors === 128 &&
        s0.quality.lod.oceanVertices === 151 * 129 &&
        s0.quality.lod.skyVertices === 33 * 21 &&
        !!fx0 &&
        fx0.softDepth.available === true &&
        fx0.softDepth.enabled === true &&
        fx0.volumePlume.available === true &&
        !!perf0 &&
        perf0.calls > 0,
      JSON.stringify({ quality: s0?.quality, fx: fx0, perf: perf0 }),
    );
    const lose = await evaluate<boolean>(cdp, sessionId, 'window.__galetideDebug.loseContext()');
    const lost = await waitForState(
      cdp,
      sessionId,
      (s) => s.context.lost === true && s.paused === true && s.loop.running === false && s.lifecycle.modal === 'context-overlay',
      3000,
    );
    const restore = await evaluate<boolean>(cdp, sessionId, 'window.__galetideDebug.restoreContext()');
    const restored = await waitForState(
      cdp,
      sessionId,
      (s) => s.context.lost === false && s.paused === true && s.loop.running === false && s.lifecycle.modal === 'context-overlay',
      5000,
    );
    const uiRestored = await readContextUi(cdp, sessionId);
    check(
      'm4-desktop: High PostFX context loss/restore arms tap-to-resume',
      lose === true &&
        !!lost &&
        restore === true &&
        !!restored &&
        restored.quality.postfx === true &&
        contextOverlayShown(uiRestored) &&
        uiRestored?.buttonDisabled === false &&
        uiRestored?.activeInOverlay === true &&
        uiRestored?.active === 'context-resume-btn' &&
        (uiRestored?.buttonText ?? '').includes('TAP TO RESUME'),
      JSON.stringify({ lose, lost: lost?.context, restore, restored: restored?.context, ui: uiRestored }),
    );
    if (!restored) return {};
    await keyboardDownUp(cdp, sessionId, 'Escape', 'Escape', 27);
    const resumed = await waitForState(
      cdp,
      sessionId,
      (s) =>
        s.context.lost === false &&
        s.paused === false &&
        s.loop.running === true &&
        s.lifecycle.modal === null &&
        s.loop.rendered > restored!.loop.rendered &&
        s.quality.renderPath === 'postfx',
      5000,
    );
    await delay(120);
    const after = await waitForState(
      cdp,
      sessionId,
      (s) => s.loop.rendered > restored!.loop.rendered && s.quality.renderPath === 'postfx',
      3000,
    );
    const fxAfter = await readFxTelemetry(cdp, sessionId);
    const perfAfter = await readPerf(cdp, sessionId);
    check(
      'm4-desktop: Escape resumes and High PostFX/soft depth/plume render again after restore',
      !!resumed &&
        !!after &&
        after.quality.tier === 'high' &&
        after.quality.postfx === true &&
        after.quality.renderPath === 'postfx' &&
        after.quality.anisotropy === 4 &&
        after.quality.lod.oceanRings === 150 &&
        after.loop.running === true &&
        after.loop.rendered > restored!.loop.rendered &&
        !!fxAfter &&
        fxAfter.softDepth.available === true &&
        fxAfter.softDepth.enabled === true &&
        fxAfter.volumePlume.available === true &&
        !!perfAfter &&
        perfAfter.calls > 0,
      JSON.stringify({ quality: after?.quality, loop: after?.loop, fx: fxAfter, perf: perfAfter }),
    );
    return {};
  }

  if (scenario === 'm5-mobile-entry') {
    const racing = await waitForPhase(cdp, sessionId, 'racing', 15000);
    check('m5-mobile-entry: reached racing phase', !!racing, racing ? `t=${racing.t}` : 'timeout');
    if (!racing) return {};
    const search = await tryEvaluate<string>(cdp, sessionId, 'location.search');
    const ua = await tryEvaluate<string>(cdp, sessionId, 'navigator.userAgent');
    check(
      'm5-mobile-entry: iPhone UA enters /duel directly with touch overlay and mobile tier',
      racing.mode === 'duel' &&
        racing.touch.overlay === true &&
        racing.touch.scheme === 'casual' &&
        racing.device.coarsePointer === true &&
        racing.device.gate.desktopOverride === false &&
        ['low', 'medium'].includes(racing.quality.tier) &&
        racing.quality.postfx === false &&
        typeof ua === 'string' &&
        ua.includes('iPhone') &&
        typeof search === 'string' &&
        search.includes('seed=') &&
        !search.includes('desktop=1'),
      JSON.stringify({
        mode: racing.mode,
        touch: racing.touch.overlay,
        scheme: racing.touch.scheme,
        device: racing.device,
        quality: { tier: racing.quality.tier, postfx: racing.quality.postfx },
        search,
        ua,
      }),
    );
    check(
      'm5-mobile-entry: game loop advancing without ?desktop=1',
      racing.loop.running === true && racing.loop.rendered > 0,
      JSON.stringify(racing.loop),
    );
    checkLayout(check, 'm5-mobile-entry', await readLayout(cdp, sessionId), 'casual');
    return {};
  }

  if (scenario === 'm5-tablet-entry') {
    const racing = await waitForPhase(cdp, sessionId, 'racing', 15000);
    check('m5-tablet-entry: reached racing phase', !!racing, racing ? `t=${racing.t}` : 'timeout');
    if (!racing) return {};
    const search = await tryEvaluate<string>(cdp, sessionId, 'location.search');
    const ua = await tryEvaluate<string>(cdp, sessionId, 'navigator.userAgent');
    check(
      'm5-tablet-entry: tablet coarse enters /run directly with touch overlay and mobile tier',
      racing.mode === 'run' &&
        racing.touch.overlay === true &&
        racing.touch.scheme === 'standard' &&
        racing.device.coarsePointer === true &&
        racing.device.maxTouchPoints >= 1 &&
        racing.device.gate.desktopOverride === false &&
        ['low', 'medium'].includes(racing.quality.tier) &&
        racing.quality.postfx === false &&
        racing.loop.running === true &&
        racing.loop.rendered > 0 &&
        typeof ua === 'string' &&
        ua.includes('Android') &&
        typeof search === 'string' &&
        search.includes('seed=') &&
        !search.includes('desktop=1'),
      JSON.stringify({
        mode: racing.mode,
        touch: racing.touch.overlay,
        scheme: racing.touch.scheme,
        device: racing.device,
        quality: { tier: racing.quality.tier, postfx: racing.quality.postfx },
        loop: racing.loop,
        search,
        ua,
      }),
    );
    checkLayout(check, 'm5-tablet-entry', await readLayout(cdp, sessionId), 'standard');
    return {};
  }

  if (scenario === 'm5-phone-challenge') {
    const state = await waitForState(
      cdp,
      sessionId,
      (s) =>
        s.phase === 'racing' &&
        s.challenge.version === 2 &&
        s.challenge.versionOk === true &&
        s.challenge.hasGhost === true,
      15000,
    );
    const banner = await tryEvaluate<{ text: string; hidden: boolean } | null>(
      cdp,
      sessionId,
      `(() => {
        const b = document.getElementById('challenge-banner');
        return b ? { text: (b.textContent ?? '').trim(), hidden: b.hidden } : null;
      })()`,
    );
    const locationInfo = await tryEvaluate<{ path: string; search: string; hash: string }>(
      cdp,
      sessionId,
      '({ path: location.pathname, search: location.search, hash: location.hash })',
    );
    check(
      'm5-phone-challenge: phone opens challenge link directly without desktop override',
      !!state &&
        state.challenge.result?.outcome === 'win' &&
        state.challenge.result.time === 72.3 &&
        state.challenge.result.hull === 100 &&
        state.challenge.result.salvos === 5 &&
        state.challenge.result.hits === 3 &&
        state.challenge.versionOk === true &&
        state.challenge.version === 2 &&
        state.challenge.assisted === false &&
        state.challenge.ghostDropped === null &&
        state.challenge.hasGhost === true &&
        state.practiceMode === false &&
        state.device.gate.desktopOverride === false &&
        state.touch.overlay === true &&
        !!banner &&
        banner.hidden === false &&
        banner.text.includes('GHOST CHALLENGE — WIN · 72.3s · 100 HULL') &&
        banner.text.includes('GHOST SHIP ABOARD') &&
        !!locationInfo &&
        locationInfo.path === '/duel' &&
        !locationInfo.search.includes('desktop=1') &&
        locationInfo.hash.startsWith('#v=2&r=w72.3-100-5-3&g=v2z.g4.'),
      JSON.stringify({
        state: state
          ? {
              challenge: state.challenge,
              practice: state.practiceMode,
              gate: state.device.gate,
              touch: state.touch.overlay,
            }
          : null,
        banner,
        locationInfo,
      }),
    );
    return {};
  }

  if (scenario === 'm5-fallback-webgl2' || scenario === 'm5-fallback-init' || scenario === 'm6-fallback-load') {
    const expectedRetry =
      scenario === 'm5-fallback-webgl2'
        ? `/duel?debug=1&desktop=1&seed=${SEED}&low=1#v=2&r=w72.3-100-5-3`
        : scenario === 'm6-fallback-load'
          ? `/duel?debug=1&desktop=1&seed=${SEED}&low=1#v=2&r=w72.3-100-5-3`
          : '/run?debug=1&low=1';
    const info = await tryEvaluate<{
      path: string;
      reason: string;
      retryParam: string | null;
      retryHref: string | null;
      copy: string;
      links: string[];
    }>(
      cdp,
      sessionId,
      `(() => {
        const params = new URLSearchParams(location.search);
        return {
          path: location.pathname,
          reason: params.get('reason') ?? '',
          retryParam: params.get('retry'),
          retryHref: document.getElementById('retry-link')?.getAttribute('href') ?? null,
          copy: document.getElementById('fallback-reason')?.textContent ?? '',
          links: [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href') ?? ''),
        };
      })()`,
    );
    const expectedReason = scenario === 'm5-fallback-webgl2' ? 'webgl2' : scenario === 'm6-fallback-load' ? 'load' : 'init';
    const copyOk =
      scenario === 'm5-fallback-webgl2'
        ? info?.copy.includes('WebGL2') === true && info.copy.includes('hardware acceleration')
        : scenario === 'm6-fallback-load'
          ? info?.copy.includes("couldn't load") === true && info.copy.includes('connection')
          : info?.copy.includes("couldn't start") === true && info.copy.includes('?low=1');
    check(
      `m5-${expectedReason}-fallback: lands on /mobile with reason copy and exact retry target`,
      !!info &&
        info.path === '/mobile' &&
        info.reason === expectedReason &&
        info.retryParam === expectedRetry &&
        info.retryHref === expectedRetry &&
        copyOk &&
        info.links.includes('/duel') &&
        info.links.includes('/run'),
      JSON.stringify({ info, expectedRetry, expectedReason }),
    );
    const links = await tryEvaluate<Array<{ href: string | null }>>(
      cdp,
      sessionId,
      `[...document.querySelectorAll('#retry-link, main a[href]')].map((a) => ({ href: a.getAttribute('href') }))`,
    );
    check(
      `m5-${expectedReason}-fallback: retry link stays same-origin path`,
      !!links &&
        links.length >= 3 &&
        links.every((l) => typeof l.href === 'string' && l.href.startsWith('/') && !l.href.startsWith('//')),
      JSON.stringify(links),
    );
    return {};
  }

  if (scenario === 'm5-onboarding-help') {
    const racing = await waitForState(
      cdp,
      sessionId,
      (s) => s.phase === 'racing' && s.coach.on === true && s.coach.active === true,
      15000,
    );
    const coachInfo = await tryEvaluate<{ text: string; hidden: boolean; isCoach: boolean } | null>(
      cdp,
      sessionId,
      `(() => {
        const el = document.getElementById('captain-bark');
        if (!el) return null;
        return {
          text: (el.textContent ?? '').trim(),
          hidden: el.hidden || getComputedStyle(el).display === 'none',
          isCoach: el.classList.contains('coach'),
        };
      })()`,
    );
    const search = await tryEvaluate<string>(cdp, sessionId, 'location.search');
    const hash = await tryEvaluate<string>(cdp, sessionId, 'location.hash');
    const uiInitial = await readUi(cdp, sessionId);
    check(
      'm5-onboarding-help: first-run practice coach speaks touch casual lines',
      !!racing &&
        racing.practiceMode === true &&
        racing.onboarded === false &&
        racing.attemptCasual === true &&
        racing.coach.on === true &&
        racing.coach.active === true &&
        racing.coach.stage === 0 &&
        racing.touch.overlay === true &&
        racing.touch.scheme === 'casual' &&
        racing.device.coarsePointer === true &&
        racing.device.gate.desktopOverride === false &&
        typeof search === 'string' &&
        search.includes('debug=1') &&
        !search.includes('desktop=1') &&
        !search.includes('seed=') &&
        hash === '' &&
        !!coachInfo &&
        coachInfo.hidden === false &&
        coachInfo.isCoach === true &&
        coachInfo.text === 'Hold ◀ / ▶ to steer; hold BOOST / BRAKE on the right.' &&
        !!uiInitial &&
        uiInitial.styles.helpTouchHidden === false &&
        uiInitial.styles.helpKeyboardHidden === true,
      JSON.stringify({
        state: racing
          ? {
              practiceMode: racing.practiceMode,
              onboarded: racing.onboarded,
              attemptCasual: racing.attemptCasual,
              coach: racing.coach,
              touch: racing.touch.overlay,
              scheme: racing.touch.scheme,
              gate: racing.device.gate,
            }
          : null,
        coachInfo,
        search,
        hash,
        ui: uiInitial?.styles
          ? { helpTouchHidden: uiInitial.styles.helpTouchHidden, helpKeyboardHidden: uiInitial.styles.helpKeyboardHidden }
          : null,
      }),
    );

    const pausePoint = await elementPoint(cdp, sessionId, '#touch-pause');
    check('m5-onboarding-help: touch pause point resolved', !!pausePoint);
    if (pausePoint) {
      await touchTap(cdp, sessionId, pausePoint);
      const paused = await waitForState(
        cdp,
        sessionId,
        (s) => s.paused === true && s.lifecycle.modal === 'duel-pause',
        5000,
      );
      const pauseHelp = await tryEvaluate<{
        touchVisible: boolean;
        keyboardVisible: boolean;
        touchText: string;
        keyboardText: string;
      } | null>(
        cdp,
        sessionId,
        `(() => {
          const vis = (el) => !!el && !el.hidden && getComputedStyle(el).display !== 'none';
          const touch = document.querySelector('#pause-controls .help-touch');
          const keyboard = document.querySelector('#pause-controls .help-keyboard');
          return {
            touchVisible: vis(touch),
            keyboardVisible: vis(keyboard),
            touchText: touch ? touch.textContent ?? '' : '',
            keyboardText: keyboard ? keyboard.textContent ?? '' : '',
          };
        })()`,
      );
      check(
        'm5-onboarding-help: pause help shows touch copy and hides keyboard copy',
        !!paused &&
          !!pauseHelp &&
          pauseHelp.touchVisible === true &&
          pauseHelp.keyboardVisible === false &&
          pauseHelp.touchText.includes('STEER') &&
          pauseHelp.touchText.includes('hold ◀ / ▶') &&
          pauseHelp.touchText.includes('THROTTLE') &&
          pauseHelp.touchText.includes('drag slider') &&
          pauseHelp.touchText.includes('FIRE') &&
          pauseHelp.touchText.includes('hold 0.45s, release') &&
          pauseHelp.touchText.includes(
            'PAUSE — top-right button · CAM cycle · ⟲ chase · RESTART twice to confirm',
          ) &&
          pauseHelp.keyboardText.includes('SPACE / F / click') &&
          !pauseHelp.keyboardText.includes('SPACE / click') &&
          pauseHelp.keyboardText.includes('ESC'),
        JSON.stringify({ paused: paused?.lifecycle, pauseHelp }),
      );
      await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
      await waitForState(cdp, sessionId, (s) => s.paused === false && s.lifecycle.modal === null, 5000);
    }

    const opened = await evaluate<boolean>(cdp, sessionId, "window.__galetideDebug?.openResult?.('win') === true");
    const resultState = await waitForState(
      cdp,
      sessionId,
      (s) => s.phase === 'over' && s.lifecycle.modal === 'duel-result',
      6000,
    );
    const uiResult = await readUi(cdp, sessionId);
    const resultHelp = uiResult?.styles.resultHelpTouch as
      | { display: string; hidden: boolean; text: string }
      | undefined;
    const resultKeyboard = uiResult?.styles.resultHelpKeyboard as
      | { display: string; hidden: boolean }
      | undefined;
    check(
      'm5-onboarding-help: result screen shows touch rematch line and hides keyboard line',
      opened === true &&
        !!resultState &&
        !!resultHelp &&
        resultHelp.hidden === false &&
        resultHelp.display !== 'none' &&
        resultHelp.text === 'Tap SAIL AGAIN above to sail again.' &&
        !!resultKeyboard &&
        resultKeyboard.hidden === true &&
        resultKeyboard.display === 'none',
      JSON.stringify({
        opened,
        result: resultState ? { phase: resultState.phase, modal: resultState.lifecycle.modal } : null,
        resultHelp,
        resultKeyboard,
      }),
    );
    return {};
  }

  if (scenario === 'm5-run-touch-help') {
    const racing = await waitForState(
      cdp,
      sessionId,
      (s) => s.phase === 'racing' && s.coach.on === true && s.coach.active === true,
      15000,
    );
    const coachInfo = await tryEvaluate<{ text: string; hidden: boolean; isCoach: boolean } | null>(
      cdp,
      sessionId,
      `(() => {
        const el = document.getElementById('captain-bark');
        if (!el) return null;
        return {
          text: (el.textContent ?? '').trim(),
          hidden: el.hidden || getComputedStyle(el).display === 'none',
          isCoach: el.classList.contains('coach'),
        };
      })()`,
    );
    const search = await tryEvaluate<string>(cdp, sessionId, 'location.search');
    const uiInitial = await readUi(cdp, sessionId);
    check(
      'm5-run-touch-help: first-run /run coach speaks touch standard lines',
      !!racing &&
        racing.mode === 'run' &&
        racing.practiceMode === false &&
        racing.onboarded === false &&
        racing.attemptCasual === false &&
        racing.coach.on === true &&
        racing.coach.active === true &&
        racing.coach.stage === 0 &&
        racing.touch.overlay === true &&
        racing.touch.scheme === 'standard' &&
        racing.device.coarsePointer === true &&
        racing.device.gate.desktopOverride === false &&
        typeof search === 'string' &&
        search.includes('debug=1') &&
        !search.includes('desktop=1') &&
        !!coachInfo &&
        coachInfo.hidden === false &&
        coachInfo.isCoach === true &&
        coachInfo.text === 'Hold ◀ / ▶ to steer; drag THROTTLE to set speed.' &&
        !!uiInitial &&
        uiInitial.styles.helpTouchHidden === false &&
        uiInitial.styles.helpKeyboardHidden === true,
      JSON.stringify({
        state: racing
          ? {
              mode: racing.mode,
              practiceMode: racing.practiceMode,
              onboarded: racing.onboarded,
              attemptCasual: racing.attemptCasual,
              coach: racing.coach,
              touch: racing.touch.overlay,
              scheme: racing.touch.scheme,
              gate: racing.device.gate,
            }
          : null,
        coachInfo,
        search,
        ui: uiInitial?.styles
          ? { helpTouchHidden: uiInitial.styles.helpTouchHidden, helpKeyboardHidden: uiInitial.styles.helpKeyboardHidden }
          : null,
      }),
    );
    checkLayout(check, 'm5-run-touch-help', await readLayout(cdp, sessionId), 'standard');

    const pausePoint = await elementPoint(cdp, sessionId, '#touch-pause');
    check('m5-run-touch-help: touch pause point resolved', !!pausePoint);
    if (pausePoint) {
      await touchTap(cdp, sessionId, pausePoint);
      const paused = await waitForState(
        cdp,
        sessionId,
        (s) => s.paused === true && s.lifecycle.modal === 'duel-pause',
        5000,
      );
      const pauseHelp = await tryEvaluate<{
        touchVisible: boolean;
        keyboardVisible: boolean;
        coachHidden: boolean;
        touchText: string;
      } | null>(
        cdp,
        sessionId,
        `(() => {
          const vis = (el) => !!el && !el.hidden && getComputedStyle(el).display !== 'none';
          const touch = document.querySelector('#pause-controls .help-touch');
          const keyboard = document.querySelector('#pause-controls .help-keyboard');
          const bark = document.getElementById('captain-bark');
          return {
            touchVisible: vis(touch),
            keyboardVisible: vis(keyboard),
            coachHidden: !bark || bark.hidden || getComputedStyle(bark).display === 'none',
            touchText: touch ? touch.textContent ?? '' : '',
          };
        })()`,
      );
      check(
        'm5-run-touch-help: pause help shows touch copy and hides keyboard copy and coach line',
        !!paused &&
          !!pauseHelp &&
          pauseHelp.touchVisible === true &&
          pauseHelp.keyboardVisible === false &&
          pauseHelp.coachHidden === true &&
          pauseHelp.touchText.includes('THROTTLE — drag slider') &&
          pauseHelp.touchText.includes('FIRE — tap broadside') &&
          pauseHelp.touchText.includes(
            'PAUSE — top-right button · CAM cycle · ⟲ chase · RESTART twice to confirm',
          ),
        JSON.stringify({ paused: paused?.lifecycle, pauseHelp }),
      );
      await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
      const resumedCoach = await waitForState(
        cdp,
        sessionId,
        (s) => s.paused === false && s.lifecycle.modal === null && s.coach.active === true,
        5000,
      );
      check(
        'm5-run-touch-help: coach line returns after resume',
        !!resumedCoach && resumedCoach.coach.on === true && resumedCoach.coach.active === true,
        JSON.stringify(resumedCoach ? resumedCoach.coach : null),
      );
    }
    return {};
  }

  if (scenario === 'm5-pwa-mobile') {
    type PwaInfo = {
      manifest: {
        status: number;
        ok: boolean;
        type: string;
        error: string | null;
        json: {
          name?: string;
          short_name?: string;
          start_url?: string;
          scope?: string;
          display?: string;
          background_color?: string;
          theme_color?: string;
          icons?: Array<{ src?: string; sizes?: string; type?: string; purpose?: string }>;
        } | null;
      };
      icons: Array<{
        src: string;
        status: number;
        type: string;
        width: number;
        height: number;
        bytes: number;
        png: boolean;
      }>;
      linkHref: string | null;
      appleIconHref: string | null;
      appleIconSizes: string | null;
      metas: {
        appleCapable: string | null;
        mobileCapable: string | null;
        appleTitle: string | null;
        appleStatus: string | null;
      };
      theme: string | null;
      viewport: string | null;
      serviceWorker: {
        supported: boolean;
        controller: boolean;
        registrations: number | null;
        error: string | null;
      };
    };
    const info = await evaluate<PwaInfo>(
      cdp,
      sessionId,
      `(async () => {
        const manifestRes = await fetch('/manifest.webmanifest');
        const manifest = {
          status: manifestRes.status,
          ok: manifestRes.ok,
          type: manifestRes.headers.get('content-type') ?? '',
          error: null,
          json: null,
        };
        try {
          manifest.json = await manifestRes.json();
        } catch (err) {
          manifest.error = String(err);
        }
        const iconSpecs = [
          ['/icons/icon-192.png', 192, 192],
          ['/icons/icon-512.png', 512, 512],
          ['/icons/icon-maskable-512.png', 512, 512],
          ['/icons/apple-touch-icon-180.png', 180, 180],
        ];
        const icons = [];
        for (const [src] of iconSpecs) {
          const res = await fetch(src);
          const buf = new Uint8Array(await res.arrayBuffer());
          const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
          const png =
            buf.length > 24 && dv.getUint32(0) === 0x89504e47 && dv.getUint32(4) === 0x0d0a1a0a;
          icons.push({
            src,
            status: res.status,
            type: res.headers.get('content-type') ?? '',
            width: png ? dv.getUint32(16) : 0,
            height: png ? dv.getUint32(20) : 0,
            bytes: buf.length,
            png,
          });
        }
        const sw = { supported: 'serviceWorker' in navigator, controller: false, registrations: null, error: null };
        try {
          if (navigator.serviceWorker) {
            sw.controller = !!navigator.serviceWorker.controller;
            const regs = await navigator.serviceWorker.getRegistrations();
            sw.registrations = regs.length;
          }
        } catch (err) {
          sw.error = String(err);
        }
        return {
          manifest,
          icons,
          linkHref: document.querySelector('link[rel="manifest"]')?.getAttribute('href') ?? null,
          appleIconHref: document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href') ?? null,
          appleIconSizes: document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('sizes') ?? null,
          metas: {
            appleCapable:
              document.querySelector('meta[name="apple-mobile-web-app-capable"]')?.getAttribute('content') ?? null,
            mobileCapable:
              document.querySelector('meta[name="mobile-web-app-capable"]')?.getAttribute('content') ?? null,
            appleTitle:
              document.querySelector('meta[name="apple-mobile-web-app-title"]')?.getAttribute('content') ?? null,
            appleStatus:
              document
                .querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')
                ?.getAttribute('content') ?? null,
          },
          theme: document.querySelector('meta[name="theme-color"]')?.getAttribute('content') ?? null,
          viewport: document.querySelector('meta[name="viewport"]')?.getAttribute('content') ?? null,
          serviceWorker: sw,
        };
      })()`,
      true,
    );
    const manifest = info?.manifest;
    const manifestJson = manifest?.json ?? null;
    const manifestIcons = manifestJson?.icons ?? [];
    const expectedManifestIcons = [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png' },
    ];
    check(
      'm5-pwa-mobile: manifest loads 200 as manifest JSON with required fields',
      !!manifest &&
        manifest.status === 200 &&
        manifest.ok === true &&
        manifest.type.includes('application/manifest+json') &&
        manifest.error === null &&
        !!manifestJson &&
        typeof manifestJson.name === 'string' &&
        manifestJson.name.includes('GALETIDE') &&
        manifestJson.short_name === 'GALETIDE' &&
        manifestJson.start_url === '/' &&
        manifestJson.scope === '/' &&
        manifestJson.display === 'standalone' &&
        manifestJson.background_color === '#0a1219' &&
        manifestJson.theme_color === '#0a1219' &&
        manifestIcons.length === 3 &&
        expectedManifestIcons.every((e) =>
          manifestIcons.some(
            (icon) =>
              icon.src === e.src &&
              icon.sizes === e.sizes &&
              icon.type === e.type &&
              ((e.src === '/icons/icon-maskable-512.png' && icon.purpose === 'maskable') ||
                (e.src !== '/icons/icon-maskable-512.png' && icon.purpose === 'any')),
          ),
        ),
      JSON.stringify(manifest),
    );
    const expectedIconDims: Record<string, { width: number; height: number }> = {
      '/icons/icon-192.png': { width: 192, height: 192 },
      '/icons/icon-512.png': { width: 512, height: 512 },
      '/icons/icon-maskable-512.png': { width: 512, height: 512 },
      '/icons/apple-touch-icon-180.png': { width: 180, height: 180 },
    };
    const icons = info?.icons ?? [];
    check(
      'm5-pwa-mobile: all four self-generated PNG icons load with valid dimensions',
      icons.length === 4 &&
        icons.every((icon) => {
          const dims = expectedIconDims[icon.src];
          return (
            !!dims &&
            icon.status === 200 &&
            icon.type.startsWith('image/png') &&
            icon.png === true &&
            icon.bytes > 500 &&
            icon.width === dims.width &&
            icon.height === dims.height
          );
        }),
      JSON.stringify(icons),
    );
    check(
      'm5-pwa-mobile: install meta tags and manifest links present on fallback page',
      !!info &&
        info.linkHref === '/manifest.webmanifest' &&
        info.appleIconHref === '/icons/apple-touch-icon-180.png' &&
        info.appleIconSizes === '180x180' &&
        info.metas.appleCapable === 'yes' &&
        info.metas.mobileCapable === 'yes' &&
        info.metas.appleTitle === 'GALETIDE' &&
        info.metas.appleStatus === 'black' &&
        info.theme === '#0a1219' &&
        typeof info.viewport === 'string' &&
        info.viewport.includes('viewport-fit=cover'),
      JSON.stringify({
        linkHref: info?.linkHref,
        appleIconHref: info?.appleIconHref,
        appleIconSizes: info?.appleIconSizes,
        metas: info?.metas,
        theme: info?.theme,
        viewport: info?.viewport,
      }),
    );
    check(
      'm5-pwa-mobile: no service worker registered or controlling the page',
      !!info &&
        info.serviceWorker.supported === true &&
        info.serviceWorker.controller === false &&
        info.serviceWorker.registrations === 0 &&
        info.serviceWorker.error === null,
      JSON.stringify(info?.serviceWorker),
    );
    return {};
  }

  if (scenario === 'm6-casual-layout') {
    const racing = await waitForPhase(cdp, sessionId, 'racing', 15000);
    check('m6-casual-layout: reached racing phase', !!racing, racing ? `t=${racing.t}` : 'timeout');
    if (!racing) return {};
    check(
      'm6-casual-layout: default touch scheme is casual',
      racing.touch.overlay === true && racing.touch.scheme === 'casual',
      JSON.stringify(racing.touch),
    );
    const layout = await readLayout(cdp, sessionId);
    checkLayout(check, 'm6-casual-layout', layout, 'casual');
    const ui = await readUi(cdp, sessionId);
    if (ui) {
      checkTouchHudClear(check, 'm6-casual-layout', ui);
      checkFontsMin(check, 'm6-casual-layout', ui, [
        'touchBtn',
        'topBtn',
        'hullLabel',
        'hullValue',
        'broadsideLabel',
        'sideState',
        'resultStatus',
        'resultRunOffer',
        'resultRunLink',
        'refitSpan',
        'refitStrong',
        'fireChargeLabel',
        'fuseWarning',
        'markerDist',
      ]);
    }
    const hudBounds = await tryEvaluate<{
      cards: Array<{ id: string; inside: boolean; scrollOk: boolean; rect: unknown }>;
      labels: Array<{ text: string; inside: boolean; rect: unknown }>;
    } | null>(
      cdp,
      sessionId,
      `(() => {
        const bottom = document.querySelector('.duel-bottom');
        if (!bottom) return null;
        const b = bottom.getBoundingClientRect();
        const visible = (el) => {
          const cs = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
        };
        const inside = (r) => r.left >= b.left - 1 && r.right <= b.right + 1 && r.top >= b.top - 1 && r.bottom <= b.bottom + 1;
        return {
          cards: [...bottom.querySelectorAll('.broadside, .ship-info')].filter(visible).map((el) => {
            const r = el.getBoundingClientRect();
            return {
              id: el.id || el.className,
              inside: inside(r),
              scrollOk: el.scrollWidth <= el.clientWidth + 1,
              rect: { x: r.left, y: r.top, w: r.width, h: r.height, sw: el.scrollWidth, cw: el.clientWidth },
            };
          }),
          labels: [...bottom.querySelectorAll('.label, .side-state')].filter(visible).map((el) => {
            const r = el.getBoundingClientRect();
            return { text: (el.textContent ?? '').trim(), inside: inside(r), rect: { x: r.left, y: r.top, w: r.width, h: r.height } };
          }),
        };
      })()`,
    );
    check(
      'm6-casual-layout: HUD cards and labels stay within bottom row without clipping',
      !!hudBounds &&
        hudBounds.cards.length > 0 &&
        hudBounds.cards.every((c) => c.inside && c.scrollOk) &&
        hudBounds.labels.every((l) => l.inside),
      JSON.stringify(hudBounds),
    );
    const vw = layout?.viewport.w ?? 0;
    if (vw >= 500) {
      const steerLeft = await elementPoint(cdp, sessionId, '#touch-steer-left');
      const steerRight = await elementPoint(cdp, sessionId, '#touch-steer-right');
      const boost = await elementPoint(cdp, sessionId, '#touch-boost');
      const brake = await elementPoint(cdp, sessionId, '#touch-brake');
      const fire = await elementPoint(cdp, sessionId, '#touch-fire');
      check(
        'm6-casual-layout: steer/boost/brake/fire points resolved',
        !!steerLeft && !!steerRight && !!boost && !!brake && !!fire,
      );
      if (steerLeft && steerRight && boost && brake) {
        await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, steerLeft), touchPoint(1, boost)]);
        await delay(160);
        const comboBoost = await readFullState(cdp, sessionId);
        check(
          'm6-casual-layout: steer-left + boost simultaneous active',
          !!comboBoost &&
            comboBoost.touch.steer === 1 &&
            comboBoost.touch.throttle === 1 &&
            comboBoost.touch.pointers === 2 &&
            comboBoost.touch.controls.includes('steer-left') &&
            comboBoost.touch.controls.includes('boost') &&
            comboBoost.fireHeld === false,
          comboBoost ? JSON.stringify(comboBoost.touch) : 'missing',
        );
        await sendTouch(cdp, sessionId, 'touchEnd', []);
        await delay(120);
        const releasedBoost = await readFullState(cdp, sessionId);
        check(
          'm6-casual-layout: steer/boost release clears to cruise',
          !!releasedBoost &&
            releasedBoost.touch.steer === 0 &&
            releasedBoost.touch.throttle === null &&
            releasedBoost.touch.pointers === 0,
          releasedBoost ? JSON.stringify(releasedBoost.touch) : 'missing',
        );

        await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, steerRight), touchPoint(1, brake)]);
        await delay(160);
        const comboBrake = await readFullState(cdp, sessionId);
        check(
          'm6-casual-layout: steer-right + brake simultaneous active',
          !!comboBrake &&
            comboBrake.touch.steer === -1 &&
            comboBrake.touch.throttle === 0 &&
            comboBrake.touch.pointers === 2 &&
            comboBrake.touch.controls.includes('steer-right') &&
            comboBrake.touch.controls.includes('brake'),
          comboBrake ? JSON.stringify(comboBrake.touch) : 'missing',
        );
        await sendTouch(cdp, sessionId, 'touchEnd', []);
        await delay(120);
        const releasedBrake = await readFullState(cdp, sessionId);
        check(
          'm6-casual-layout: steer/brake release clears to cruise',
          !!releasedBrake &&
            releasedBrake.touch.steer === 0 &&
            releasedBrake.touch.throttle === null &&
            releasedBrake.touch.pointers === 0,
          releasedBrake ? JSON.stringify(releasedBrake.touch) : 'missing',
        );
      }
    }
    if (vw === 844 || vw === 932) {
      const safePrefix = `m6-casual-${vw}-safe`;
      const probe = await probeSafeArea(cdp, sessionId);
      const env = probe.env;
      const probeApplied =
        probe.supported &&
        !!env &&
        Math.abs(env.top - 30) <= 1 &&
        Math.abs(env.left - 44) <= 1 &&
        Math.abs(env.right - 44) <= 1 &&
        Math.abs(env.bottom - 20) <= 1;
      check(`${safePrefix}: safe-area insets emulate via CDP`, probeApplied, JSON.stringify(probe));
      if (probeApplied && env) {
        await delay(80);
        const safeLayout = await readLayout(cdp, sessionId);
        const safeUi = await readUi(cdp, sessionId);
        checkLayout(check, safePrefix, safeLayout, 'casual');
        if (safeUi) {
          checkTouchHudClear(check, safePrefix, safeUi);
          const top = unionRect([
            safeUi.rects.topPause,
            safeUi.rects.topCam,
            safeUi.rects.topReset,
            safeUi.rects.topRestart,
          ]);
          const boost = safeUi.rects.boost;
          const brake = safeUi.rects.brake;
          const fire = safeUi.rects.fire;
          const steer = safeUi.rects.left;
          check(
            `${safePrefix}: right casual cluster respects safe-area insets`,
            !!top &&
              !!boost &&
              !!brake &&
              !!fire &&
              !!steer &&
              top.y >= 30 + 24 - 1 &&
              steer.x >= 44 + 24 - 1 &&
              boost.x >= 44 &&
              brake.x >= 44 &&
              fire.x + fire.w <= safeUi.viewport.w - 44 - 24 + 1 &&
              fire.y + fire.h <= safeUi.viewport.h - 20 - 24 + 1 &&
              boost.y + boost.h <= brake.y + 0.5 &&
              brake.x + brake.w <= fire.x + 0.5,
            JSON.stringify({ env, top, steer, boost, brake, fire, vp: safeUi.viewport }),
          );
        }
      }
      await clearSafeArea(cdp, sessionId);
    }
    return {};
  }

  if (scenario === 'm6-a11y') {
    const racing = await waitForPhase(cdp, sessionId, 'racing', 15000);
    check('m6-a11y: reached racing phase', !!racing);
    if (!racing) return {};
    const info = await tryEvaluate<{
      canvasRole: string | null;
      canvasLabel: string | null;
      canvasDescribedby: string | null;
      canvasTabindex: string | null;
      descText: string;
      descHidden: boolean;
      h1Text: string;
      h1Hidden: boolean;
      touchAriaHidden: string | null;
      faviconHref: string | null;
    }>(
      cdp,
      sessionId,
      `(() => {
        const canvas = document.getElementById('scene');
        const desc = document.getElementById('scene-desc');
        const h1 = document.querySelector('h1');
        const favicon = document.querySelector('link[rel="icon"]');
        const descRect = desc ? desc.getBoundingClientRect() : null;
        const h1Rect = h1 ? h1.getBoundingClientRect() : null;
        return {
          canvasRole: canvas?.getAttribute('role') ?? null,
          canvasLabel: canvas?.getAttribute('aria-label') ?? null,
          canvasDescribedby: canvas?.getAttribute('aria-describedby') ?? null,
          canvasTabindex: canvas?.getAttribute('tabindex') ?? null,
          descText: desc ? (desc.textContent ?? '').trim() : '',
          descHidden: !desc || desc.hidden || (descRect ? descRect.width <= 1 && descRect.height <= 1 : true),
          h1Text: h1 ? (h1.textContent ?? '').trim() : '',
          h1Hidden: !h1 || (h1Rect ? h1Rect.width <= 1 && h1Rect.height <= 1 : true),
          touchAriaHidden: document.getElementById('touch-controls')?.getAttribute('aria-hidden') ?? null,
          faviconHref: favicon?.getAttribute('href') ?? null,
        };
      })()`,
    );
    check(
      'm6-a11y: scene canvas exposes role, label and control description',
      !!info &&
        info.canvasRole === 'img' &&
        typeof info.canvasLabel === 'string' &&
        info.canvasLabel.length > 10 &&
        info.canvasDescribedby === 'scene-desc' &&
        info.canvasTabindex === '-1' &&
        info.descText.toLowerCase().includes('steer') &&
        info.descText.includes('FIRE') &&
        info.descText.includes('W/S') &&
        info.descHidden === true,
      JSON.stringify(info),
    );
    check(
      'm6-a11y: page exposes one visually hidden h1 and favicon',
      !!info &&
        info.h1Text === 'GALETIDE — Broadside Duel' &&
        info.h1Hidden === true &&
        info.touchAriaHidden === 'true' &&
        typeof info.faviconHref === 'string' &&
        info.faviconHref.startsWith('data:image/svg+xml'),
      JSON.stringify(info),
    );
    const pausePoint = await elementPoint(cdp, sessionId, '#touch-pause');
    check('m6-a11y: touch pause point resolved', !!pausePoint);
    if (!pausePoint) return {};
    await touchTap(cdp, sessionId, pausePoint);
    const paused = await waitForState(cdp, sessionId, (s) => s.paused && s.lifecycle.modal === 'duel-pause', 4000);
    check('m6-a11y: pause dialog opened', !!paused);
    await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
    const resumed = await waitForState(cdp, sessionId, (s) => !s.paused && s.lifecycle.modal === null, 4000);
    const afterClose = await tryEvaluate<{ active: string | null; inertCount: number; canvasInert: boolean }>(
      cdp,
      sessionId,
      `({
        active: document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null,
        inertCount: document.querySelectorAll('[inert]').length,
        canvasInert: document.getElementById('scene')?.inert === true,
      })`,
    );
    check(
      'm6-a11y: closing modal without previous focus falls back to labelled canvas',
      !!resumed &&
        !!afterClose &&
        afterClose.inertCount === 0 &&
        afterClose.canvasInert === false &&
        afterClose.active === 'scene',
      afterClose ? JSON.stringify(afterClose) : 'missing',
    );
    return {};
  }

  if (scenario === 'm6-coach-stages') {
    const stage0 = await waitForState(
      cdp,
      sessionId,
      (s) => s.phase === 'racing' && s.coach.on === true && s.coach.stage === 0 && s.coach.active === true,
      15000,
    );
    const readBark = async (): Promise<{ text: string; hidden: boolean; isCoach: boolean } | null> =>
      tryEvaluate<{ text: string; hidden: boolean; isCoach: boolean } | null>(
        cdp,
        sessionId,
        `(() => {
          const el = document.getElementById('captain-bark');
          if (!el) return null;
          return {
            text: (el.textContent ?? '').trim(),
            hidden: el.hidden || getComputedStyle(el).display === 'none',
            isCoach: el.classList.contains('coach'),
          };
        })()`,
      );
    const bark0 = await readBark();
    check(
      'm6-coach-stages: stage 0 shows touch casual steering/throttle line',
      !!stage0 &&
        !!bark0 &&
        bark0.hidden === false &&
        bark0.isCoach === true &&
        bark0.text.includes('to steer') &&
        bark0.text.includes('BOOST') &&
        bark0.text.includes('BRAKE'),
      JSON.stringify({ coach: stage0?.coach, bark0 }),
    );
    const stage1 = await waitForState(
      cdp,
      sessionId,
      (s) => s.phase === 'racing' && !s.paused && s.coach.on === true && s.coach.stage === 1 && s.coach.active === true,
      20000,
    );
    const bark1 = await readBark();
    check(
      'm6-coach-stages: stage 1 shows FIRE prompt after 4.5s without firing',
      !!stage1 &&
        !!bark1 &&
        bark1.hidden === false &&
        bark1.isCoach === true &&
        bark1.text === 'When a gun panel says FIRE, tap FIRE.',
      JSON.stringify({ coach: stage1?.coach, bark1, t: stage1?.t }),
    );
    const fire = await elementPoint(cdp, sessionId, '#touch-fire');
    check('m6-coach-stages: fire point resolved', !!fire);
    if (fire) {
      await prepareShot(cdp, sessionId);
      const before = await readFullState(cdp, sessionId);
      // Back-to-back touch events keep the tap under the 450ms double-shot threshold on SwiftShader.
      await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(1, fire)]);
      await sendTouch(cdp, sessionId, 'touchEnd', []);
      const stage2 = await waitForState(
        cdp,
        sessionId,
        (s) => s.phase === 'racing' && s.coach.stage === 2 && s.coach.active === true,
        6000,
      );
      const bark2 = await readBark();
      const after = await readFullState(cdp, sessionId);
      check(
        'm6-coach-stages: single fire advances to stage 2 double-shot coach line',
        !!before &&
          !!stage2 &&
          !!after &&
          after.salvos > before.salvos &&
          !!bark2 &&
          bark2.hidden === false &&
          bark2.isCoach === true &&
          bark2.text === 'Hold FIRE 0.45s, then release, to fire a double-shot.',
        JSON.stringify({ before: before?.salvos, after: after?.salvos, coach: stage2?.coach, bark2 }),
      );
    }
    return {};
  }

  return {};
}

// --- lane runner -----------------------------------------------------------

async function runLane(
  cdp: CdpClient,
  server: StaticServer,
  outDir: string,
  spec: LaneSpec,
): Promise<LaneRecord> {
  const cfg = profileConfig(spec.profile);
  const emulation: EmulationNote = { metrics: `${cfg.width}x${cfg.height}@${cfg.dpr}`, touch: cfg.touch > 0, media: false };
  const checks: CheckResult[] = [];
  const check = (name: string, ok: boolean, detail?: string): void => {
    const entry: CheckResult = { name, ok };
    if (detail !== undefined && detail !== '') entry.detail = detail;
    checks.push(entry);
  };
  const detailOrUndefined = (items: string[]): string | undefined => (items.length > 0 ? items.join(' | ') : undefined);

  let browserContextId = '';
  let targetId = '';
  let sessionId = '';
  let collector: LaneCollector | null = null;
  let serverLog: ServerRequest[] = [];
  let snapshot: DebugSnapshotLite | null = null;
  let screenshot: string | null = null;
  let finalState: { path: string; search: string; ready: string } = { path: '', search: '', ready: '' };
  let scenarioResult: ScenarioResult = {};

  try {
    const ctx = await cdp.send<{ browserContextId: string }>('Target.createBrowserContext', {
      disposeOnDetach: true,
    });
    browserContextId = ctx.browserContextId;
    const created = await cdp.send<{ targetId: string }>('Target.createTarget', {
      url: 'about:blank',
      browserContextId,
    });
    targetId = created.targetId;
    const attached = await cdp.send<{ sessionId: string }>('Target.attachToTarget', {
      targetId,
      flatten: true,
    });
    sessionId = attached.sessionId;
    collector = new LaneCollector(cdp, sessionId, server.origin);

    for (const method of ['Page.enable', 'Network.enable', 'Runtime.enable', 'Log.enable', 'Inspector.enable']) {
      await cdp.send(method, {}, sessionId);
    }
    const emu = await applyEmulation(cdp, sessionId, spec.profile);
    emulation.media = emu.media;
    if (emu.mediaError) emulation.mediaError = emu.mediaError;
    if (spec.preScript) {
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: spec.preScript }, sessionId);
    }
    if (spec.blockedUrls && spec.blockedUrls.length > 0) {
      await cdp.send('Network.setBlockedURLs', { urls: spec.blockedUrls }, sessionId);
    }

    serverLog = server.beginLane();
    const nav = await cdp.send<{ errorText?: string }>('Page.navigate', { url: server.origin + spec.path }, sessionId);
    if (typeof nav.errorText === 'string' && nav.errorText) {
      collector.networkErrors.push(`navigation: ${nav.errorText}`);
    }

    if (spec.kind === 'notice' || spec.kind === 'fallback') {
      const deadline = Date.now() + 30000;
      let pageState: PageState | null = null;
      while (Date.now() < deadline) {
        const state = await tryEvaluate<PageState>(cdp, sessionId, PAGE_STATE_EXPR);
        if (state) {
          pageState = state;
          if (state.path === spec.expectPath && state.ready === 'complete') break;
        }
        await delay(100);
      }
      await delay(300);
      const finalPageState = (await tryEvaluate<PageState>(cdp, sessionId, PAGE_STATE_EXPR)) ?? pageState;

      if (!finalPageState) {
        check('page state readable', false, 'Runtime.evaluate returned no state');
      } else {
        finalState = {
          path: finalPageState.path,
          search: finalPageState.search,
          ready: finalPageState.ready,
        };
        check('final path is expected', finalPageState.path === spec.expectPath, `${finalPageState.path}${finalPageState.search}`);
        check('page title is fallback title', finalPageState.title === MOBILE_TITLE, finalPageState.title);
        check('fallback heading present', finalPageState.h1 === MOBILE_H1, finalPageState.h1 ?? 'missing');
        check('fallback page has no external scripts', finalPageState.externalScripts === 0, String(finalPageState.externalScripts));
        check('fallback page has one inline script', finalPageState.inlineScripts === 1, String(finalPageState.inlineScripts));
        check('no game canvas on fallback page', !finalPageState.hasScene);
        check('no debug global on fallback page', !finalPageState.hasDebug);
        check(
          'fallback static links include /duel and /run',
          finalPageState.fallbackLinks.includes('/duel') && finalPageState.fallbackLinks.includes('/run'),
          JSON.stringify(finalPageState.fallbackLinks),
        );
        check(
          'fallback reason text present',
          typeof finalPageState.fallbackReason === 'string' && finalPageState.fallbackReason.length > 10,
          finalPageState.fallbackReason ?? 'missing',
        );

        const requests = collector.requestList(server.origin);
        const cdpGame = requests.filter((r) => isGameAsset(r.path));
        const srvGame = serverLog.filter((r) => isGameAsset(r.path));
        if (spec.kind === 'notice') {
          check('default fallback retry link is /duel', finalPageState.retryHref === '/duel', finalPageState.retryHref ?? 'missing');
          check(
            'default fallback copy names WebGL2',
            (finalPageState.fallbackReason ?? '').includes('WebGL2'),
            finalPageState.fallbackReason ?? '',
          );
          const assetRequests = requests.filter((r) => r.path.startsWith('/assets/'));
          const srvAssets = serverLog.filter((r) => r.path.startsWith('/assets/'));
          check('zero asset requests on /mobile (CDP)', assetRequests.length === 0, detailOrUndefined(assetRequests.map((r) => r.path)));
          check('zero asset requests on /mobile (server)', srvAssets.length === 0, detailOrUndefined(srvAssets.map((r) => r.path)));
        } else {
          const initialPath = spec.path.split('?')[0] ?? spec.path;
          check(
            'initial document served 200',
            serverLog.some((r) => r.path === initialPath && r.status === 200),
            initialPath,
          );
          const bootLoaded = requests.some((r) => isBootAsset(r.path) && r.status === 200);
          check('fallback boot chunk loaded 200', bootLoaded);
          check(
            'fallback retry link restores original URL',
            finalPageState.retryHref === spec.path,
            `${String(finalPageState.retryHref)} vs ${spec.path}`,
          );
          const reasonParam = new URLSearchParams(finalPageState.search).get('reason');
          check('fallback reason param matches', reasonParam === (spec.fallbackReason ?? ''), String(reasonParam));
          if (spec.blockedUrls && spec.blockedUrls.length > 0) {
            const cdpGameJs = requests.filter((r) => isGameJs(r.path));
            const srvGameJs = serverLog.filter((r) => isGameJs(r.path));
            check(
              'game chunk request attempted and blocked by test',
              cdpGameJs.length > 0 &&
                cdpGameJs.every((r) => typeof r.failed === 'string' && r.failed.length > 0),
              detailOrUndefined(cdpGameJs.map((r) => `${r.path} ${r.failed ?? 'no-failure'}`)),
            );
            check(
              'blocked game chunk never reached server',
              srvGameJs.length === 0,
              detailOrUndefined(srvGameJs.map((r) => r.path)),
            );
          } else if (spec.expectGameChunk) {
            check(
              'game chunk loaded before init fallback',
              requests.some((r) => isGameJs(r.path) && r.status === 200),
              detailOrUndefined(requests.filter((r) => isGameJs(r.path)).map((r) => r.path)),
            );
          } else {
            check('zero game chunk requests (CDP)', cdpGame.length === 0, detailOrUndefined(cdpGame.map((r) => r.path)));
            check('zero game chunk requests (server)', srvGame.length === 0, detailOrUndefined(srvGame.map((r) => r.path)));
          }
        }
      }
    } else if (spec.kind === 'menu') {
      const deadline = Date.now() + 15000;
      let pageState: PageState | null = null;
      while (Date.now() < deadline) {
        const state = await tryEvaluate<PageState>(cdp, sessionId, PAGE_STATE_EXPR);
        if (state) {
          pageState = state;
          if (state.path === spec.expectPath && state.ready === 'complete') break;
        }
        await delay(100);
      }
      await delay(150);
      const finalPageState = (await tryEvaluate<PageState>(cdp, sessionId, PAGE_STATE_EXPR)) ?? pageState;
      if (!finalPageState) {
        check('page state readable', false, 'Runtime.evaluate returned no state');
      } else {
        finalState = { path: finalPageState.path, search: finalPageState.search, ready: finalPageState.ready };
        check('final path is expected', finalPageState.path === spec.expectPath, `${finalPageState.path}${finalPageState.search}`);
        check('menu title present', finalPageState.title === 'GALETIDE — Main Menu', finalPageState.title);
        check('menu h1 present', finalPageState.h1 === 'Choose your seas.', finalPageState.h1 ?? 'missing');
        check('menu has no game canvas/debug', !finalPageState.hasScene && !finalPageState.hasDebug);
        check(
          'menu has one external script and no inline scripts',
          finalPageState.externalScripts === 1 && finalPageState.inlineScripts === 0,
          JSON.stringify({ ext: finalPageState.externalScripts, inline: finalPageState.inlineScripts }),
        );
      }
      const requests = collector.requestList(server.origin);
      const assets = requests.filter((r) => r.path.startsWith('/assets/'));
      const statsRequests = requests.filter((r) => pathOnly(r.path).startsWith('/api/stats'));
      check(
        'menu default build (no VITE_NET_BASE) loads only local assets and makes zero /api/stats requests',
        statsRequests.length === 0 &&
          requests.every(
            (r) =>
              /^\/(?:|favicon\.ico|assets\/[^/]+|manifest\.webmanifest|icons\/[^/]+)$/.test(pathOnly(r.path)) &&
              !/duelMain|quickMain|three|quick/i.test(pathOnly(r.path)),
          ),
        detailOrUndefined(requests.map((r) => r.path)),
      );
      const menuStatsHidden = await tryEvaluate<{ slot: boolean; section: boolean }>(
        cdp,
        sessionId,
        "(() => ({ slot: document.getElementById('menu-stats-slot').hidden === true, section: document.getElementById('menu-stats').hidden === true }))()",
      );
      check(
        'menu default build hides stats slot/panel (env empty)',
        menuStatsHidden?.slot === true && menuStatsHidden?.section === true,
        JSON.stringify(menuStatsHidden),
      );
      check('menu requests no game assets', requests.every((r) => !isGameAsset(r.path) && !/quick/i.test(pathOnly(r.path))));
      let totalGzip = 0;
      let assetText = '';
      for (const relPath of new Set(assets.map((r) => pathOnly(r.path)))) {
        try {
          const buf = await readFile(join(server.distDir, relPath.slice(1)));
          totalGzip += gzipSync(buf).length;
          if (/\.(?:js|css)$/.test(relPath)) assetText += buf.toString('utf8') + '\n';
        } catch {
          // missing asset already surfaces as a failed/404 request
        }
      }
      check(
        'menu asset gzip budget <= 20 kB',
        assets.length > 0 && totalGzip > 0 && totalGzip <= 20 * 1024,
        `gzip=${totalGzip} assets=${assets.length}`,
      );
      check(
        'menu assets contain no Three/game/quick code',
        assetText.length > 0 && !/WebGLRenderer|GameView|THREE\.|duelMain|quickMain|\/quick\b/.test(assetText),
        `bytes=${assetText.length}`,
      );
    } else {
      const deadline = Date.now() + 30000;
      let gameState: GameState | null = null;
      let firstT: number | null = null;
      while (Date.now() < deadline) {
        const state = await tryEvaluate<GameState>(cdp, sessionId, GAME_STATE_EXPR);
        if (state) {
          gameState = state;
          if (
            state.path === spec.expectPath &&
            state.ready === 'complete' &&
            state.snapshot &&
            typeof state.snapshot.t === 'number'
          ) {
            firstT = state.snapshot.t;
            break;
          }
          if (state.path === '/mobile' && spec.expectPath !== '/mobile') break;
        }
        await delay(100);
      }
      let finalGameState = gameState;
      if (gameState?.snapshot) {
        await delay(350);
        const second = await tryEvaluate<GameState>(cdp, sessionId, GAME_STATE_EXPR);
        if (second) finalGameState = second;
      }

      if (!finalGameState) {
        check('game state readable', false, 'Runtime.evaluate returned no state');
      } else {
        finalState = { path: finalGameState.path, search: finalGameState.search, ready: finalGameState.ready };
        const snap = finalGameState.snapshot;
        snapshot = snap;
        check('final path is expected', finalGameState.path === spec.expectPath, `${finalGameState.path}${finalGameState.search}`);
        const expectedQuery =
          spec.expectedQuery ?? [`debug=1`, `seed=${SEED}`, ...(spec.desktopOverride ? ['desktop=1'] : [])];
        check(
          'query preserved',
          expectedQuery.every((part) => finalGameState.search.includes(part)),
          finalGameState.search,
        );
        const hooksOk =
          finalGameState.hooks !== null &&
          ['snapshot', 'perf', 'fx', 'fxEvent'].every((key) => finalGameState.hooks?.[key] === 'function');
        check('debug hooks present', hooksOk, JSON.stringify(finalGameState.hooks));
        check('debug snapshot exists', snap !== null);

        if (snap) {
          const expectedMode = spec.expectPath === '/run' ? 'run' : 'duel';
          check(`snapshot mode is ${expectedMode}`, snap.mode === expectedMode, String(snap.mode));
          if (expectedQuery.some((part) => part.startsWith('seed='))) {
            check('snapshot seed matches', snap.seed === Number(SEED), String(snap.seed));
          }
          check(
            'existing snapshot keys preserved',
            ['mode', 'seed', 'quality', 'device', 'phase', 't', 'sessionTime'].every((key) =>
              finalGameState.snapshotKeys.includes(key),
            ),
            finalGameState.snapshotKeys.join(','),
          );
          const t1 = firstT ?? -1;
          const pausedAtBoot = cfg.width < cfg.height;
          if (pausedAtBoot) {
            check(
              'portrait game starts paused',
              snap.paused === true && typeof snap.t === 'number' && snap.t === t1,
              `paused=${String(snap.paused)} t1=${t1} t2=${String(snap.t)}`,
            );
          } else {
            check('game loop advancing', typeof snap.t === 'number' && snap.t > t1, `t1=${t1} t2=${String(snap.t)}`);
          }
          check(
            'quality snapshot present',
            !!snap.quality &&
              ['low', 'medium', 'high'].includes(String(snap.quality.tier)) &&
              typeof snap.quality.pref === 'string',
            snap.quality ? `tier=${String(snap.quality.tier)} pref=${String(snap.quality.pref)}` : 'missing',
          );
          check(
            'viewport matches emulation',
            !!snap.device &&
              snap.device.viewport.width === cfg.width &&
              snap.device.viewport.height === cfg.height &&
              snap.device.viewport.dpr === cfg.dpr,
            snap.device ? JSON.stringify(snap.device.viewport) : 'missing',
          );
          check(
            'maxTouchPoints matches profile',
            !!snap.device &&
              (cfg.touch > 0 ? snap.device.maxTouchPoints >= 1 : snap.device.maxTouchPoints === 0),
            snap.device ? String(snap.device.maxTouchPoints) : 'missing',
          );
          check(
            'screen matches emulation',
            !!snap.device && snap.device.screen.width === cfg.width && snap.device.screen.height === cfg.height,
            snap.device ? JSON.stringify(snap.device.screen) : 'missing',
          );
          check(
            'lowCores debug boolean',
            !!snap.device && typeof snap.device.lowCores === 'boolean',
            snap.device ? String(snap.device.lowCores) : 'missing',
          );
          if (cfg.touch > 0 && emulation.media) {
            check(
              'coarse pointer emulated',
              !!snap.device && snap.device.coarsePointer === true,
              snap.device ? String(snap.device.coarsePointer) : 'missing',
            );
          }
          if (spec.profile === 'desktop') {
            check(
              'coarse pointer false on desktop',
              !!snap.device && snap.device.coarsePointer === false,
              snap.device ? String(snap.device.coarsePointer) : 'missing',
            );
          }
          check(
            'gate debug fields',
            !!snap.device &&
              snap.device.gate.desktopOverride === (spec.desktopOverride === true) &&
              !('mobile' in snap.device.gate),
            snap.device ? JSON.stringify(snap.device.gate) : 'missing',
          );
          check(
            'bundle src points at duelMain chunk',
            !!snap.device &&
              typeof snap.device.bundle.src === 'string' &&
              /\/assets\/duelMain-[^/]+\.js$/.test(snap.device.bundle.src),
            snap.device ? String(snap.device.bundle.src) : 'missing',
          );
        }

        const requests = collector.requestList(server.origin);
        const gameJs = requests.filter((r) => isGameJs(r.path) && r.status === 200);
        const gameCss = requests.filter((r) => isGameCss(r.path) && r.status === 200);
        check('duelMain JS chunk loaded 200', gameJs.length > 0, detailOrUndefined(gameJs.map((r) => r.path)));
        check('duelMain CSS loaded 200', gameCss.length > 0, detailOrUndefined(gameCss.map((r) => r.path)));
      }
    }

    if (spec.scenario) {
      scenarioResult = await runScenario(cdp, sessionId, spec, check);
    }

    if (spec.screenshot) {
      try {
        const shot = await cdp.send<{ data?: string }>(
          'Page.captureScreenshot',
          { format: 'png', fromSurface: true, captureBeyondViewport: false },
          sessionId,
          20000,
        );
        const buf = Buffer.from(shot.data ?? '', 'base64');
        const isPng = buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
        if (!isPng) throw new Error('screenshot was not a PNG');
        const width = buf.readUInt32BE(16);
        const height = buf.readUInt32BE(20);
        const expectedW = scenarioResult.screenshotWidth ?? cfg.width * cfg.dpr;
        const expectedH = scenarioResult.screenshotHeight ?? cfg.height * cfg.dpr;
        if (width !== expectedW || height !== expectedH) {
          throw new Error(`unexpected screenshot size ${width}x${height}, expected ${expectedW}x${expectedH}`);
        }
        const file = spec.screenshot;
        await writeFile(join(outDir, file), buf);
        screenshot = file;
        check('screenshot written', true, `${file} (${buf.length} bytes, ${width}x${height})`);
      } catch (err) {
        check('screenshot written', false, errorText(err));
      }
    }
  } catch (err) {
    check('lane completed without harness error', false, errorText(err));
  } finally {
    collector?.dispose();
    if (targetId) {
      try {
        await cdp.send('Target.closeTarget', { targetId }, undefined, 2000);
      } catch {
        // already gone
      }
    }
    if (browserContextId) {
      try {
        await cdp.send('Target.disposeBrowserContext', { browserContextId }, undefined, 2000);
      } catch {
        // already disposed
      }
    }
  }

  const requests = collector ? collector.requestList(server.origin) : [];
  const rawConsoleErrors = collector ? [...collector.consoleErrors] : [];
  const exceptions = collector ? [...collector.exceptions] : [];
  const rawNetworkErrors = collector ? [...collector.networkErrors] : [];
  const crossOrigin = collector ? [...collector.crossOrigin] : [];
  const dialogs = collector ? [...collector.dialogs] : [];
  const crashes = collector ? [...collector.crashes] : [];
  const allowed = (text: string, patterns: string[] | undefined): boolean =>
    !!patterns && patterns.some((part) => text.includes(part));
  if (spec.blockedUrls && spec.blockedUrls.length > 0) {
    const blockedFailures = rawNetworkErrors.filter((msg) => allowed(msg, spec.expectedNetworkErrors));
    check(
      'expected blocked request failure observed',
      blockedFailures.length > 0 && blockedFailures.some((msg) => /blocked/i.test(msg)),
      detailOrUndefined(rawNetworkErrors),
    );
  }
  const consoleErrors = rawConsoleErrors.filter((msg) => !allowed(msg, spec.expectedConsoleErrors));
  const networkErrors = rawNetworkErrors.filter((msg) => !allowed(msg, spec.expectedNetworkErrors));

  check('no console errors', consoleErrors.length === 0, detailOrUndefined(consoleErrors));
  check('no uncaught exceptions', exceptions.length === 0, detailOrUndefined(exceptions));
  check('no failed requests', networkErrors.length === 0, detailOrUndefined(networkErrors));
  check('no cross-origin requests', crossOrigin.length === 0, detailOrUndefined(crossOrigin));
  check('no javascript dialogs', dialogs.length === 0, detailOrUndefined(dialogs));
  check('no target crashes', crashes.length === 0, detailOrUndefined(crashes));

  return {
    profile: spec.profile,
    url: spec.path,
    expectPath: spec.expectPath,
    final: finalState,
    emulation,
    checks,
    requests,
    serverRequests: serverLog.filter((r) => r.path !== '/favicon.ico'),
    consoleErrors,
    exceptions,
    networkErrors,
    crossOrigin,
    dialogs,
    crashes,
    snapshot,
    screenshot,
  };
}

// --- CLI -------------------------------------------------------------------

interface CliOptions {
  outDir: string;
  distDir: string;
  chrome: string | null;
  help: boolean;
}

class UsageError extends Error {}

function usageText(): string {
  return [
    'Usage: npm run check:smoke -- [options]',
    '',
    'Options:',
    `  --out <dir>      Evidence output directory (default: ${DEFAULT_OUT})`,
    `  --dist <dir>     Built static site to serve (default: ${DEFAULT_DIST}; run "npm run build" first)`,
    '  --chrome <path>  Chrome/Chromium binary (default: CHROME_PATH or system Chrome)',
    '  --help, -h       Show this help',
    '',
    'Lanes:',
    ...LANES.map((lane) => `  - ${lane.name}: ${lane.profile} ${lane.path} (expect ${lane.expectPath})`),
  ].join('\n');
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    outDir: DEFAULT_OUT,
    distDir: DEFAULT_DIST,
    chrome: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      continue;
    }
    if (arg === '--out' || arg === '--dist' || arg === '--chrome') {
      const value = argv[++i];
      if (!value) throw new UsageError(`${arg} needs a value`);
      if (arg === '--out') options.outDir = value;
      else if (arg === '--dist') options.distDir = value;
      else options.chrome = value;
      continue;
    }
    throw new UsageError(`unknown option: ${arg}`);
  }
  return options;
}

async function validateDist(distDir: string): Promise<void> {
  for (const file of ['index.html', 'duel.html', 'run.html', 'mobile.html', '404.html']) {
    try {
      await access(join(distDir, file));
    } catch {
      throw new Error(`missing ${join(distDir, file)} — run "npm run build" first`);
    }
  }
  let assets: string[];
  try {
    assets = await readdir(join(distDir, 'assets'));
  } catch {
    throw new Error(`missing ${join(distDir, 'assets')} — run "npm run build" first`);
  }
  if (!assets.some((name) => /^duelBoot-.*\.js$/.test(name))) {
    throw new Error(`no duelBoot-*.js in ${join(distDir, 'assets')} — run "npm run build" first`);
  }
  if (!assets.some((name) => /^duelMain-.*\.js$/.test(name))) {
    throw new Error(`no duelMain-*.js in ${join(distDir, 'assets')} — run "npm run build" first`);
  }
}

async function main(): Promise<number> {
  let options: CliOptions;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`browsersmoke: ${errorText(err)}`);
    console.error(usageText());
    return 2;
  }
  if (options.help) {
    console.log(usageText());
    return 0;
  }

  const outDir = resolve(options.outDir);
  let server: StaticServer | null = null;
  let chrome: ChromeHandle | null = null;
  let cleanupChrome: (() => Promise<void>) | null = null;
  let shuttingDown = false;
  const envInfo = (chromeProduct: string | null): Record<string, string | null> => ({
    node: process.version,
    chrome: chromeProduct,
    platform: `${process.platform}-${process.arch}`,
    headless: 'new',
    gpu: 'swiftshader',
  });
  const shutdown = async (): Promise<void> => {
    const closeChrome = chrome ? chrome.close : cleanupChrome;
    chrome = null;
    cleanupChrome = null;
    if (closeChrome) {
      try {
        await closeChrome();
      } catch (err) {
        console.error(`browsersmoke: cleanup warning: ${errorText(err)}`);
      }
    }
    if (server) {
      const activeServer = server;
      server = null;
      try {
        await activeServer.close();
      } catch (err) {
        console.error(`browsersmoke: cleanup warning: ${errorText(err)}`);
      }
    }
  };
  const onSignal = (signal: NodeJS.Signals): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    void shutdown().finally(() => process.exit(signal === 'SIGINT' ? 130 : 143));
  };
  const onCrash = (err: unknown): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.error(`browsersmoke: fatal: ${errorText(err)}`);
    void shutdown()
      .catch(() => undefined)
      .finally(() => process.exit(1));
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  process.on('uncaughtException', onCrash);
  process.on('unhandledRejection', onCrash);

  const lanes: Record<string, LaneRecord> = {};
  let passed = 0;
  let failed = 0;
  let exitCode = 0;
  try {
    await mkdir(outDir, { recursive: true });
    await rm(join(outDir, 'smoke.json'), { force: true });
    for (const spec of LANES) await rm(join(outDir, spec.screenshot), { force: true });
    const distDir = resolve(options.distDir);
    const chromePath = await findChrome(options.chrome);
    await validateDist(distDir);
    server = await startStaticServer(distDir);
    const launched = await launchChrome(chromePath, (cleanup) => {
      cleanupChrome = cleanup;
    });
    if (shuttingDown) {
      try {
        await launched.close();
      } catch {
        // cleanup already in progress
      }
      return 130;
    }
    chrome = launched;
    for (const spec of LANES) {
      if (shuttingDown) return 130;
      const lane = await runLane(launched.cdp, server, outDir, spec);
      if (shuttingDown) return 130;
      lanes[spec.name] = lane;
      for (const c of lane.checks) {
        if (c.ok) passed++;
        else failed++;
      }
    }
    if (shuttingDown) return 130;

    const totalConsole = Object.values(lanes).reduce((sum, lane) => sum + lane.consoleErrors.length, 0);
    const totalExceptions = Object.values(lanes).reduce((sum, lane) => sum + lane.exceptions.length, 0);
    const report = {
      env: envInfo(launched.version.product),
      lanes,
      summary: {
        checks: passed + failed,
        passed,
        failed,
        consoleErrors: totalConsole,
        exceptions: totalExceptions,
      },
    };
    await writeFile(join(outDir, 'smoke.json'), `${JSON.stringify(report, null, 2)}\n`);
    console.log(
      `browsersmoke: ${passed}/${passed + failed} checks passed, ${totalConsole} console errors, ${totalExceptions} exceptions`,
    );
    for (const [name, lane] of Object.entries(lanes)) {
      const bad = lane.checks.filter((c) => !c.ok);
      if (bad.length === 0) {
        console.log(`  PASS ${name}`);
        continue;
      }
      console.log(`  FAIL ${name} (${bad.length})`);
      for (const c of bad) console.log(`    - ${c.name}${c.detail ? `: ${c.detail}` : ''}`);
    }
    console.log(`browsersmoke: evidence -> ${join(outDir, 'smoke.json')}`);
    exitCode = failed > 0 || totalConsole > 0 || totalExceptions > 0 ? 1 : 0;
  } catch (err) {
    if (shuttingDown) return 130;
    const message = errorText(err);
    console.error(`browsersmoke: fatal: ${message}`);
    const totalConsole = Object.values(lanes).reduce((sum, lane) => sum + lane.consoleErrors.length, 0);
    const totalExceptions = Object.values(lanes).reduce((sum, lane) => sum + lane.exceptions.length, 0);
    const fatalReport = {
      env: envInfo(chrome ? chrome.version.product : null),
      lanes,
      summary: {
        checks: passed + failed + 1,
        passed,
        failed: failed + 1,
        consoleErrors: totalConsole,
        exceptions: totalExceptions,
      },
      error: message,
    };
    try {
      await writeFile(join(outDir, 'smoke.json'), `${JSON.stringify(fatalReport, null, 2)}\n`);
    } catch (writeErr) {
      console.error(`browsersmoke: could not write smoke.json: ${errorText(writeErr)}`);
    }
    exitCode = 1;
  } finally {
    await shutdown();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    process.off('uncaughtException', onCrash);
    process.off('unhandledRejection', onCrash);
  }
  return exitCode;
}

void main().then((code) => {
  process.exitCode = code;
});

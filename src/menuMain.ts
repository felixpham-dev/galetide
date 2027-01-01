import './menu.css';
import {
  DUEL_MOTION_KEY,
  DUEL_MUTE_KEY,
  DUEL_QUALITY_KEY,
  DUEL_SHAKE_KEY,
  DUEL_SOUND_KEY,
  clampQualityPref,
  effectiveReduceMotion,
  encodeMotionPref,
  encodeMuted,
  encodeQualityPref,
  encodeShakePref,
  encodeSoundVolume,
  parseMotionPref,
  parseMuted,
  parseQualityPref,
  parseShakePref,
  parseSoundVolume,
  type DuelMotionPref,
  type DuelQualityPref,
  type DuelShakePref,
} from './sim/duelSettings.ts';
import { highPostfxSupported } from './sim/postfxSupport.ts';
import { parseStatsBody, resolveHttpBase, statsPanelCopy, type StatsSnapshot } from './net/statsCore.ts';

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`menu missing #${id}`);
  return el as T;
}

function readStoredRaw(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStoredRaw(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage denied: keep the setting in memory for this session.
  }
}

const params = new URLSearchParams(location.search);
const lowOverride = params.get('low') === '1';
const coarseQuery = window.matchMedia('(pointer: coarse)');
let coarsePointer = coarseQuery.matches;
let touchCapable = coarsePointer || (navigator.maxTouchPoints ?? 0) > 0;
const canHigh = highPostfxSupported();
const osMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

let qualityPref: DuelQualityPref = parseQualityPref(readStoredRaw(DUEL_QUALITY_KEY));
let motionPref: DuelMotionPref = parseMotionPref(readStoredRaw(DUEL_MOTION_KEY));
let shakePref: DuelShakePref = parseShakePref(readStoredRaw(DUEL_SHAKE_KEY));
let soundVolume = parseSoundVolume(readStoredRaw(DUEL_SOUND_KEY));
let soundMuted = parseMuted(readStoredRaw(DUEL_MUTE_KEY));

const qualityButtons: Array<[DuelQualityPref, HTMLButtonElement]> = [
  ['auto', byId('menu-quality-auto')],
  ['high', byId('menu-quality-high')],
  ['medium', byId('menu-quality-medium')],
  ['low', byId('menu-quality-low')],
];
const motionButtons: Array<[DuelMotionPref, HTMLButtonElement]> = [
  ['auto', byId('menu-motion-auto')],
  ['reduce', byId('menu-motion-reduce')],
  ['full', byId('menu-motion-full')],
];
const shakeButtons: Array<[DuelShakePref, HTMLButtonElement]> = [
  ['off', byId('menu-shake-off')],
  ['low', byId('menu-shake-low')],
  ['full', byId('menu-shake-full')],
];
const soundRange = byId<HTMLInputElement>('menu-sound-range');
const soundValue = byId('menu-sound-value');
const muteBtn = byId<HTMLButtonElement>('menu-sound-mute');
const settingsDialog = byId<HTMLDialogElement>('menu-settings');
const settingsBtn = byId<HTMLButtonElement>('menu-settings-btn');
const privacyBtn = byId<HTMLButtonElement>('menu-privacy-btn');
const privacyTitle = byId('menu-privacy-title');
const closeBtn = byId<HTMLButtonElement>('menu-settings-close');
const doneBtn = byId<HTMLButtonElement>('menu-settings-done');

function setPressed(el: HTMLButtonElement, pressed: boolean): void {
  el.setAttribute('aria-pressed', pressed ? 'true' : 'false');
}

function syncMotion(): void {
  const reduce = effectiveReduceMotion(motionPref, osMotionQuery.matches);
  document.documentElement.dataset.motion = reduce ? 'reduce' : 'full';
}

function syncTouchScheme(): void {
  document.body.classList.toggle('touch-input', touchCapable);
}

function updateUI(): void {
  const shownQuality: DuelQualityPref = lowOverride
    ? 'low'
    : clampQualityPref(qualityPref, { coarse: coarsePointer, canHigh });
  for (const [pref, btn] of qualityButtons) {
    setPressed(btn, shownQuality === pref);
    btn.disabled = lowOverride || (pref === 'high' && !canHigh);
  }
  for (const [pref, btn] of motionButtons) setPressed(btn, motionPref === pref);
  for (const [pref, btn] of shakeButtons) setPressed(btn, shakePref === pref);
  soundRange.value = String(soundVolume);
  soundRange.setAttribute('aria-valuetext', soundMuted ? `Muted, volume ${soundVolume}` : String(soundVolume));
  soundValue.textContent = soundMuted ? 'MUTED' : String(soundVolume);
  muteBtn.textContent = soundMuted ? 'UNMUTE' : 'MUTE';
  muteBtn.setAttribute('aria-label', soundMuted ? 'Unmute sound' : 'Mute sound');
  setPressed(muteBtn, soundMuted);
}

function chooseQuality(pref: DuelQualityPref): void {
  if (lowOverride) return;
  const safe = clampQualityPref(pref, { coarse: coarsePointer, canHigh });
  if (safe !== qualityPref) {
    qualityPref = safe;
    writeStoredRaw(DUEL_QUALITY_KEY, encodeQualityPref(safe));
  }
  updateUI();
}

function chooseMotion(pref: DuelMotionPref): void {
  if (pref !== motionPref) {
    motionPref = pref;
    writeStoredRaw(DUEL_MOTION_KEY, encodeMotionPref(pref));
  }
  syncMotion();
  updateUI();
}

function chooseShake(pref: DuelShakePref): void {
  if (pref !== shakePref) {
    shakePref = pref;
    writeStoredRaw(DUEL_SHAKE_KEY, encodeShakePref(pref));
  }
  updateUI();
}

function onVolumeInput(): void {
  const next = parseSoundVolume(encodeSoundVolume(Number(soundRange.value)));
  if (next !== soundVolume) {
    soundVolume = next;
    writeStoredRaw(DUEL_SOUND_KEY, encodeSoundVolume(next));
  }
  updateUI();
}

function toggleMute(): void {
  soundMuted = !soundMuted;
  writeStoredRaw(DUEL_MUTE_KEY, encodeMuted(soundMuted));
  updateUI();
}

let lastSettingsOpener: HTMLElement | null = null;
let backdropPointerDown = false;

function openSettings(focusPrivacy: boolean, opener: HTMLElement): void {
  lastSettingsOpener = opener;
  if (!settingsDialog.open) {
    settingsDialog.showModal();
    document.documentElement.classList.add('menu-dialog-open');
  }
  if (focusPrivacy) {
    privacyTitle.focus({ preventScroll: true });
    privacyTitle.scrollIntoView({ block: 'nearest' });
  } else {
    closeBtn.focus({ preventScroll: true });
  }
}

function closeSettings(): void {
  document.documentElement.classList.remove('menu-dialog-open');
  if (settingsDialog.open) settingsDialog.close();
}

document.addEventListener('keydown', (event) => {
  if (!settingsDialog.open || event.key !== 'Tab') return;
  const focusables = Array.from(
    settingsDialog.querySelectorAll<HTMLElement>(
      'button:not([disabled]):not([hidden]), a[href], input:not([disabled]):not([hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => el.getClientRects().length > 0);
  if (focusables.length === 0) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  if (event.shiftKey && (active === first || !settingsDialog.contains(active))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || !settingsDialog.contains(active))) {
    event.preventDefault();
    first.focus();
  }
});

for (const [pref, btn] of qualityButtons) btn.addEventListener('click', () => chooseQuality(pref));
for (const [pref, btn] of motionButtons) btn.addEventListener('click', () => chooseMotion(pref));
for (const [pref, btn] of shakeButtons) btn.addEventListener('click', () => chooseShake(pref));
soundRange.addEventListener('input', onVolumeInput);
muteBtn.addEventListener('click', toggleMute);
settingsBtn.addEventListener('click', () => openSettings(false, settingsBtn));
privacyBtn.addEventListener('click', () => openSettings(true, privacyBtn));
closeBtn.addEventListener('click', closeSettings);
doneBtn.addEventListener('click', closeSettings);

settingsDialog.addEventListener('cancel', () => {
  document.documentElement.classList.remove('menu-dialog-open');
});

settingsDialog.addEventListener('close', () => {
  backdropPointerDown = false;
  document.documentElement.classList.remove('menu-dialog-open');
  const opener = lastSettingsOpener;
  lastSettingsOpener = null;
  if (opener?.isConnected) opener.focus({ preventScroll: true });
});

function outsideDialog(event: MouseEvent): boolean {
  const rect = settingsDialog.getBoundingClientRect();
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  );
}

settingsDialog.addEventListener('pointerdown', (event) => {
  backdropPointerDown = event.target === settingsDialog && outsideDialog(event);
});

settingsDialog.addEventListener('click', (event) => {
  const fromBackdrop = backdropPointerDown;
  backdropPointerDown = false;
  if (!fromBackdrop || event.target !== settingsDialog || !outsideDialog(event)) return;
  closeSettings();
});

coarseQuery.addEventListener('change', () => {
  coarsePointer = coarseQuery.matches;
  touchCapable = coarsePointer || (navigator.maxTouchPoints ?? 0) > 0;
  syncTouchScheme();
  updateUI();
});
osMotionQuery.addEventListener('change', syncMotion);

const statsSlot = byId('menu-stats-slot');
const statsSection = byId('menu-stats');
const statsRemaining = byId('menu-stats-remaining');
const statsMatches = byId('menu-stats-matches');
const statsActive = byId('menu-stats-active');
const statsWaiting = byId('menu-stats-waiting');
const statsFastest = byId('menu-stats-fastest');
const statsBase = resolveHttpBase(
  (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_NET_BASE,
);
let statsRequest = 0;

function renderMenuStats(snapshot: StatsSnapshot): void {
  const copy = statsPanelCopy(snapshot);
  statsRemaining.textContent = copy.remainingLine;
  statsRemaining.classList.toggle('menu-stats-limit', copy.limitReached);
  statsMatches.textContent = copy.matchesLine;
  statsActive.textContent = copy.activeLine;
  statsWaiting.textContent = copy.waitingLine;
  statsFastest.hidden = copy.fastestLine === null;
  if (copy.fastestLine !== null) statsFastest.textContent = copy.fastestLine;
  statsSection.hidden = false;
}

async function refreshMenuStats(): Promise<void> {
  if (statsBase === null || document.visibilityState !== 'visible') return;
  const request = ++statsRequest;
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch(statsBase + '/api/stats', {
      method: 'GET',
      cache: 'no-store',
      credentials: 'omit',
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error('stats_http');
    const snapshot = parseStatsBody(await res.json());
    if (!snapshot) throw new Error('stats_shape');
    if (request !== statsRequest) return;
    renderMenuStats(snapshot);
  } catch {
    if (request === statsRequest) statsSection.hidden = true;
  } finally {
    window.clearTimeout(timer);
  }
}

if (statsBase !== null) {
  // The slot keeps a reserved height so an error/timeout hides the panel without shifting the menu.
  statsSlot.hidden = false;
  statsSection.hidden = false;
  void refreshMenuStats();
  window.setInterval(() => {
    if (document.visibilityState === 'visible') void refreshMenuStats();
  }, 30000);
}

syncTouchScheme();
syncMotion();
updateUI();

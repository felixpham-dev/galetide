// Same-origin local flag atlas loader + pure code/cell helpers; failures resolve null.
import type { CountryFlagAtlas } from '../render/textures.ts';

export type FlagAtlas = CountryFlagAtlas;

export function flagCode(raw: string | null | undefined): string | null {
  const c = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (!/^[A-Z]{2}$/.test(c) || c === 'XX' || c === 'T1') return null;
  return c;
}

export function flagSourceRect(
  atlas: CountryFlagAtlas,
  code: string | null | undefined,
): { x: number; y: number; w: number; h: number } {
  const c = flagCode(code);
  const cells = atlas.cols * atlas.rows;
  let idx = c !== null ? atlas.flags[c] : undefined;
  if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= cells) idx = atlas.flags[atlas.fallback];
  if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= cells) idx = 0;
  return {
    x: (idx % atlas.cols) * atlas.cellW,
    y: Math.floor(idx / atlas.cols) * atlas.cellH,
    w: atlas.cellW,
    h: atlas.cellH,
  };
}

let atlasPromise: Promise<FlagAtlas | null> | null = null;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('flag atlas image'));
    img.src = src;
  });
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('flag atlas timeout')), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

function parseAtlas(raw: unknown, image: HTMLImageElement): FlagAtlas | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const cellW = o.cellW;
  const cellH = o.cellH;
  const cols = o.cols;
  const rows = o.rows;
  const fallback = o.fallback;
  const rawFlags = o.flags;
  if (![cellW, cellH, cols, rows].every((v) => typeof v === 'number' && Number.isInteger(v) && v > 0)) return null;
  if (typeof fallback !== 'string' || !rawFlags || typeof rawFlags !== 'object') return null;
  const w = cellW as number;
  const h = cellH as number;
  const c = cols as number;
  const r = rows as number;
  const map: Record<string, number> = {};
  for (const [k, v] of Object.entries(rawFlags as Record<string, unknown>)) {
    if (/^[A-Z]{2}$/.test(k) && typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < c * r) map[k] = v;
  }
  if (typeof map[fallback] !== 'number') return null;
  return { image, cellW: w, cellH: h, cols: c, rows: r, fallback, flags: map };
}

async function loadAtlas(): Promise<FlagAtlas | null> {
  try {
    const [res, image] = await withTimeout(
      Promise.all([
        fetch('/flags/atlas.json', { cache: 'force-cache', credentials: 'omit' }),
        loadImage('/flags/atlas.png'),
      ]),
      8000,
    );
    if (!res.ok) return null;
    return parseAtlas(await res.json(), image);
  } catch {
    return null;
  }
}

export function loadFlagAtlas(): Promise<FlagAtlas | null> {
  if (!atlasPromise) atlasPromise = loadAtlas();
  return atlasPromise;
}

export function drawFlagIcon(canvas: HTMLCanvasElement, atlas: FlagAtlas, code: string | null | undefined): boolean {
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  const rect = flagSourceRect(atlas, code);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  try {
    ctx.drawImage(atlas.image, rect.x, rect.y, rect.w, rect.h, 0, 0, canvas.width, canvas.height);
  } catch {
    return false;
  }
  return true;
}

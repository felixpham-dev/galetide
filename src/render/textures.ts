import * as THREE from 'three';
import { PLUME_NOISE_SIZE, fillPlumeNoise } from '../sim/volumePlume.ts';

// Procedural canvas textures shared by ships and FX — no external image assets.
const cache = new Map<string, THREE.Texture>();
const anisotropic = new Set<THREE.Texture>();
let anisotropyLevel = 4;

export function getTextureAnisotropy(): number {
  return anisotropyLevel;
}

/** Applies the tier cap to every texture that opted into anisotropic filtering. */
export function setTextureAnisotropy(level: number): void {
  const safe = Number.isFinite(level) ? Math.max(1, Math.min(4, Math.round(level))) : 1;
  if (safe === anisotropyLevel) return;
  anisotropyLevel = safe;
  for (const tex of anisotropic) {
    tex.anisotropy = safe;
    tex.needsUpdate = true;
  }
}

export function disposeTextureCache(): void {
  for (const tex of cache.values()) tex.dispose();
  cache.clear();
  anisotropic.clear();
}

function makeCanvas(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d canvas context unavailable');
  return { canvas, ctx };
}

function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function finish(canvas: HTMLCanvasElement, srgb = true): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  return tex;
}

/** 4x2 atlas (256x128) of 64px white-on-transparent effect sprites, tinted in shader. */
export function getFxAtlas(): THREE.CanvasTexture {
  const key = 'fx-atlas';
  const hit = cache.get(key);
  if (hit) return hit as THREE.CanvasTexture;
  const size = 64;
  const { canvas, ctx } = makeCanvas(size * 4, size * 2);
  const rnd = seeded(1337);

  const cell = (tile: number, draw: (c: CanvasRenderingContext2D, s: number) => void) => {
    const cx = (tile % 4) * size;
    const cy = Math.floor(tile / 4) * size;
    ctx.save();
    ctx.beginPath();
    ctx.rect(cx, cy, size, size);
    ctx.clip();
    ctx.translate(cx, cy);
    draw(ctx, size);
    ctx.restore();
  };

  // 0: soft radial glow.
  cell(0, (c, s) => {
    const g = c.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.35, 'rgba(255,255,255,0.55)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g;
    c.fillRect(0, 0, s, s);
  });

  // 1: muzzle star flash.
  cell(1, (c, s) => {
    const g = c.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.22, 'rgba(255,255,255,0.75)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g;
    c.fillRect(0, 0, s, s);
    c.fillStyle = 'rgba(255,255,255,0.95)';
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.3;
      const len = i % 2 === 0 ? s * 0.46 : s * 0.28;
      c.save();
      c.translate(s / 2, s / 2);
      c.rotate(a);
      c.beginPath();
      c.moveTo(0, -2.5);
      c.lineTo(len, 0);
      c.lineTo(0, 2.5);
      c.closePath();
      c.fill();
      c.restore();
    }
  });

  // 2: powder smoke puff (clustered soft lobes).
  cell(2, (c, s) => {
    for (let i = 0; i < 9; i++) {
      const px = s * (0.28 + rnd() * 0.44);
      const py = s * (0.28 + rnd() * 0.44);
      const r = s * (0.18 + rnd() * 0.2);
      const g = c.createRadialGradient(px, py, 0, px, py, r);
      g.addColorStop(0, 'rgba(255,255,255,0.5)');
      g.addColorStop(0.55, 'rgba(255,255,255,0.24)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = g;
      c.fillRect(px - r, py - r, r * 2, r * 2);
    }
  });

  // 3: water splash plume (tall tapered column, anchored at bottom).
  cell(3, (c, s) => {
    const g = c.createLinearGradient(0, s, 0, 0);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(0.18, 'rgba(255,255,255,0.55)');
    g.addColorStop(0.55, 'rgba(255,255,255,0.9)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g;
    c.beginPath();
    c.moveTo(s * 0.22, s);
    c.quadraticCurveTo(s * 0.34, s * 0.55, s * 0.44, s * 0.12);
    c.quadraticCurveTo(s * 0.5, 0, s * 0.56, s * 0.12);
    c.quadraticCurveTo(s * 0.66, s * 0.55, s * 0.78, s);
    c.closePath();
    c.fill();
    for (let i = 0; i < 8; i++) {
      const px = s * (0.25 + rnd() * 0.5);
      const py = s * (0.05 + rnd() * 0.45);
      const r = s * (0.04 + rnd() * 0.07);
      const dg = c.createRadialGradient(px, py, 0, px, py, r);
      dg.addColorStop(0, 'rgba(255,255,255,0.8)');
      dg.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = dg;
      c.fillRect(px - r, py - r, r * 2, r * 2);
    }
  });

  // 4: foam ring / splash halo.
  cell(4, (c, s) => {
    const g = c.createRadialGradient(s / 2, s / 2, s * 0.2, s / 2, s / 2, s * 0.5);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(0.55, 'rgba(255,255,255,0)');
    g.addColorStop(0.7, 'rgba(255,255,255,0.75)');
    g.addColorStop(0.85, 'rgba(255,255,255,0.35)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g;
    c.fillRect(0, 0, s, s);
  });

  // 5: spark / droplet streak.
  cell(5, (c, s) => {
    const g = c.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s * 0.3);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.4, 'rgba(255,255,255,0.6)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g;
    c.beginPath();
    c.ellipse(s / 2, s / 2, s * 0.12, s * 0.46, 0, 0, Math.PI * 2);
    c.fill();
  });

  // 6: flame tongue.
  cell(6, (c, s) => {
    const g = c.createRadialGradient(s / 2, s * 0.7, 0, s / 2, s * 0.58, s * 0.52);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.35, 'rgba(255,255,255,0.72)');
    g.addColorStop(0.75, 'rgba(255,255,255,0.22)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g;
    c.beginPath();
    c.moveTo(s * 0.5, s * 0.08);
    c.quadraticCurveTo(s * 0.78, s * 0.5, s * 0.66, s * 0.8);
    c.quadraticCurveTo(s * 0.5, s * 0.98, s * 0.34, s * 0.8);
    c.quadraticCurveTo(s * 0.2, s * 0.5, s * 0.5, s * 0.08);
    c.fill();
  });

  // 7: wooden splinter chip.
  cell(7, (c, s) => {
    c.fillStyle = 'rgba(255,255,255,0.95)';
    c.beginPath();
    c.moveTo(s * 0.1, s * 0.56);
    c.lineTo(s * 0.56, s * 0.42);
    c.lineTo(s * 0.92, s * 0.44);
    c.lineTo(s * 0.58, s * 0.6);
    c.lineTo(s * 0.14, s * 0.66);
    c.closePath();
    c.fill();
    c.strokeStyle = 'rgba(0,0,0,0.35)';
    c.lineWidth = 1.5;
    c.beginPath();
    c.moveTo(s * 0.18, s * 0.6);
    c.lineTo(s * 0.84, s * 0.47);
    c.stroke();
  });

  const tex = finish(canvas, true);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  cache.set(key, tex);
  return tex;
}

/** 32^3 RGBA noise tile (128 KiB) for the High-tier volume plume. */
export function getPlumeNoise3D(): THREE.Data3DTexture {
  const key = 'plume-noise-3d';
  const hit = cache.get(key);
  if (hit) return hit as THREE.Data3DTexture;
  const size = PLUME_NOISE_SIZE;
  const data = new Uint8Array(size * size * size * 4);
  fillPlumeNoise(data, size);
  const tex = new THREE.Data3DTexture(data, size, size, size);
  tex.name = 'PlumeNoise.3d';
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.wrapR = THREE.RepeatWrapping;
  tex.generateMipmaps = false;
  tex.unpackAlignment = 1;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  cache.set(key, tex);
  return tex;
}

/** 64x64 soft radial glow for lantern halos / point sprites. */
export function getGlowTexture(): THREE.CanvasTexture {
  const key = 'glow';
  const hit = cache.get(key);
  if (hit) return hit as THREE.CanvasTexture;
  const { canvas, ctx } = makeCanvas(64, 64);
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.3, 'rgba(255,255,255,0.5)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  cache.set(key, tex);
  return tex;
}

function plankTexture(key: string, base: string, dark: string, light: string, seed: number): THREE.CanvasTexture {
  const hit = cache.get(key);
  if (hit) return hit as THREE.CanvasTexture;
  const { canvas, ctx } = makeCanvas(256, 256);
  const rnd = seeded(seed);
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, 256, 256);
  const rows = 8;
  const rh = 256 / rows;
  for (let r = 0; r < rows; r++) {
    const y = r * rh;
    // Subtle per-strake shade.
    ctx.fillStyle = `rgba(${rnd() < 0.5 ? '255,255,255' : '0,0,0'},${(0.03 + rnd() * 0.05).toFixed(3)})`;
    ctx.fillRect(0, y, 256, rh);
    // Grain streaks.
    for (let i = 0; i < 22; i++) {
      const gx = rnd() * 256;
      const gy = y + rnd() * rh;
      ctx.strokeStyle = `rgba(0,0,0,${(0.04 + rnd() * 0.06).toFixed(3)})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(gx, gy);
      ctx.lineTo(gx + 10 + rnd() * 30, gy + (rnd() - 0.5) * 2);
      ctx.stroke();
    }
    // Caulk seam.
    ctx.fillStyle = dark;
    ctx.fillRect(0, y, 256, 2);
    // Staggered butt joints.
    const joint = ((r * 97) % 256 + 40) % 256;
    ctx.fillStyle = dark;
    ctx.fillRect(joint, y, 2, rh);
    ctx.fillStyle = light;
    ctx.fillRect(0, y + 2, 256, 1);
  }
  // Weathering blotches.
  for (let i = 0; i < 18; i++) {
    const bx = rnd() * 256;
    const by = rnd() * 256;
    const br = 10 + rnd() * 34;
    const g = ctx.createRadialGradient(bx, by, 0, bx, by, br);
    g.addColorStop(0, `rgba(0,0,0,${(0.05 + rnd() * 0.08).toFixed(3)})`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(bx - br, by - br, br * 2, br * 2);
  }
  const tex = finish(canvas, true);
  tex.anisotropy = anisotropyLevel;
  anisotropic.add(tex);
  cache.set(key, tex);
  return tex;
}

export function getHullTexture(albedoHex: string, darkHex: string, lightHex: string, seed: number): THREE.CanvasTexture {
  return plankTexture(`hull-${albedoHex}-${darkHex}-${lightHex}-${seed}`, albedoHex, darkHex, lightHex, seed);
}

export function getDeckTexture(seed = 7): THREE.CanvasTexture {
  return plankTexture(`deck-${seed}`, '#2a2620', '#15120f', '#3d372c', seed);
}

export function getSailTexture(base: string, seam: string, emblem: 'star' | 'chevron', accent: string): THREE.CanvasTexture {
  const key = `sail-${base}-${seam}-${emblem}-${accent}`;
  const hit = cache.get(key);
  if (hit) return hit as THREE.CanvasTexture;
  const { canvas, ctx } = makeCanvas(256, 256);
  const rnd = seeded(emblem === 'star' ? 41 : 42);
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, 256, 256);
  // Cloth panel seams (vertical panels).
  for (let i = 0; i <= 8; i++) {
    const x = (i / 8) * 256;
    ctx.fillStyle = seam;
    ctx.fillRect(x, 0, 2, 256);
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fillRect(x + 2, 0, 1, 256);
  }
  // Horizontal reef band.
  ctx.fillStyle = 'rgba(0,0,0,0.10)';
  ctx.fillRect(0, 74, 256, 5);
  ctx.fillStyle = seam;
  ctx.fillRect(0, 72, 256, 2);
  // Stains and patches.
  for (let i = 0; i < 14; i++) {
    const bx = rnd() * 256;
    const by = rnd() * 256;
    const br = 12 + rnd() * 30;
    const g = ctx.createRadialGradient(bx, by, 0, bx, by, br);
    g.addColorStop(0, `rgba(30,26,20,${(0.06 + rnd() * 0.08).toFixed(3)})`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(bx - br, by - br, br * 2, br * 2);
  }
  // Bold side emblem so sails read from 70m.
  ctx.globalAlpha = 0.85;
  ctx.fillStyle = accent;
  if (emblem === 'star') {
    ctx.save();
    ctx.translate(128, 128);
    for (let i = 0; i < 4; i++) {
      ctx.rotate(Math.PI / 2);
      ctx.beginPath();
      ctx.moveTo(0, -46);
      ctx.lineTo(11, -11);
      ctx.lineTo(0, 0);
      ctx.lineTo(-11, -11);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  } else {
    ctx.save();
    ctx.translate(128, 128);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 15;
    ctx.lineJoin = 'miter';
    for (let k = -1; k <= 1; k++) {
      ctx.beginPath();
      ctx.moveTo(-34, -32 + k * 30);
      ctx.lineTo(0, -2 + k * 30);
      ctx.lineTo(34, -32 + k * 30);
      ctx.stroke();
    }
    ctx.restore();
  }
  ctx.globalAlpha = 1;
  const tex = finish(canvas, true);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = anisotropyLevel;
  anisotropic.add(tex);
  cache.set(key, tex);
  return tex;
}

export function getFlagTexture(field: string, keyline: string, glyph: string, count: number, kind: 'star' | 'chevron'): THREE.CanvasTexture {
  const key = `flag-${field}-${keyline}-${glyph}-${count}-${kind}`;
  const hit = cache.get(key);
  if (hit) return hit as THREE.CanvasTexture;
  const { canvas, ctx } = makeCanvas(192, 112);
  ctx.fillStyle = field;
  ctx.fillRect(0, 0, 192, 112);
  ctx.fillStyle = keyline;
  ctx.fillRect(0, 0, 16, 112);
  ctx.fillRect(0, 0, 192, 7);
  ctx.fillRect(0, 105, 192, 7);
  ctx.fillStyle = glyph;
  if (kind === 'star') {
    ctx.save();
    ctx.translate(104, 56);
    for (let i = 0; i < 4; i++) {
      ctx.rotate(Math.PI / 2);
      ctx.beginPath();
      ctx.moveTo(0, -34);
      ctx.lineTo(9, -9);
      ctx.lineTo(0, 0);
      ctx.lineTo(-9, -9);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  } else {
    ctx.strokeStyle = glyph;
    ctx.lineWidth = 11;
    ctx.lineJoin = 'miter';
    for (let k = 0; k < count; k++) {
      const x = 38 + k * 34;
      ctx.beginPath();
      ctx.moveTo(x, 26);
      ctx.lineTo(x + 24, 56);
      ctx.lineTo(x, 86);
      ctx.stroke();
    }
  }
  const tex = finish(canvas, true);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  cache.set(key, tex);
  return tex;
}

export interface CountryFlagAtlas {
  image: CanvasImageSource;
  cellW: number;
  cellH: number;
  cols: number;
  rows: number;
  fallback: string;
  flags: Record<string, number>;
}

export function getCountryFlagTexture(atlas: CountryFlagAtlas, code: string | null): THREE.CanvasTexture {
  const raw = typeof code === 'string' ? code.trim().toUpperCase() : '';
  const valid = /^[A-Z]{2}$/.test(raw) && raw !== 'XX' && raw !== 'T1';
  const cells = atlas.cols * atlas.rows;
  let idx = valid ? atlas.flags[raw] : atlas.flags[atlas.fallback];
  let label = valid && typeof idx === 'number' ? raw : 'fallback';
  if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= cells) {
    idx = atlas.flags[atlas.fallback];
    label = 'fallback';
  }
  if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= cells) idx = 0;
  const key = `country-${label}-${idx}`;
  const hit = cache.get(key);
  if (hit) return hit as THREE.CanvasTexture;
  const { canvas, ctx } = makeCanvas(atlas.cellW, atlas.cellH);
  ctx.drawImage(
    atlas.image,
    (idx % atlas.cols) * atlas.cellW,
    Math.floor(idx / atlas.cols) * atlas.cellH,
    atlas.cellW,
    atlas.cellH,
    0,
    0,
    atlas.cellW,
    atlas.cellH,
  );
  const tex = finish(canvas, true);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  cache.set(key, tex);
  return tex;
}

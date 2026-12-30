import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  getCountryFlagTexture,
  getDeckTexture,
  getFlagTexture,
  getGlowTexture,
  getHullTexture,
  getSailTexture,
  type CountryFlagAtlas,
} from './textures.ts';
import type { EnemyKind } from '../sim/duel.ts';

// Procedural tall ship for the broadside duel. Local +z is the bow, y=0 the waterline.
// One lofted hull generator serves every livery; static parts are merged per material.

export interface ShipEnv {
  time: number;
  flash: number;
  keyDir: THREE.Vector3;
  keyColor: THREE.Color;
  rimDir: THREE.Vector3;
  rimColor: THREE.Color;
  ambient: THREE.Color;
  fogColor: THREE.Color;
  fogDensity: number;
  flashColor: THREE.Color;
  windSpeed: number;
}

export interface TallShipVisual {
  group: THREE.Group;
  update(env: ShipEnv, speed: number, hullRatio: number): void;
  setEnemyKind(kind: EnemyKind): void;
  setFuseGlow(v: number): void;
  setCountryFlag(code: string | null, atlas: CountryFlagAtlas | null): void;
  dispose(): void;
}

interface EnemyLook {
  scale: number;
  hull: [string, string, string];
  seed: number;
  trim: string;
  sail: [string, string, string];
  warm: string;
  flag: [string, string, string];
  hullEmissive: string;
  hullMetalness: number;
  hullRoughness: number;
  trimMetalness: number;
}

// duel matches the original enemy livery; the other kinds only change cached textures and per-instance materials.
const ENEMY_LOOKS: Record<EnemyKind, EnemyLook> = {
  duel: {
    scale: 1,
    hull: ['#4a2026', '#1c0a0c', '#6d3a3a'],
    seed: 23,
    trim: '#a8763a',
    sail: ['#cfbfa6', '#8f7f6a', '#d6553c'],
    warm: '#ff9a52',
    flag: ['#b81f2e', '#1a0a10', '#ffd9a0'],
    hullEmissive: '#000000',
    hullMetalness: 0.06,
    hullRoughness: 0.62,
    trimMetalness: 0.42,
  },
  cinder: {
    scale: 0.86,
    hull: ['#5a2416', '#220b06', '#a8502a'],
    seed: 29,
    trim: '#e06a2c',
    sail: ['#d8a67a', '#9a5a34', '#ff5a22'],
    warm: '#ff7a2a',
    flag: ['#c2271a', '#240a08', '#ffd070'],
    hullEmissive: '#220a04',
    hullMetalness: 0.05,
    hullRoughness: 0.55,
    trimMetalness: 0.35,
  },
  longtom: {
    scale: 0.95,
    hull: ['#3a3330', '#141110', '#5e544a'],
    seed: 31,
    trim: '#7c6a4e',
    sail: ['#a8a08e', '#6e675a', '#8c7a54'],
    warm: '#e0aa66',
    flag: ['#6e5a2e', '#1a1510', '#d8c890'],
    hullEmissive: '#000000',
    hullMetalness: 0.04,
    hullRoughness: 0.78,
    trimMetalness: 0.25,
  },
  barnacle: {
    scale: 1.18,
    hull: ['#2c3a3c', '#0e1516', '#4c6460'],
    seed: 37,
    trim: '#5f6e6b',
    sail: ['#8c9a96', '#586360', '#4a6e5c'],
    warm: '#9fd4c0',
    flag: ['#2f4a42', '#0e1816', '#b8d8c8'],
    hullEmissive: '#000000',
    hullMetalness: 0.32,
    hullRoughness: 0.42,
    trimMetalness: 0.58,
  },
};

const HALF_LEN = 16;
const BEAM_HALF = 4.75;
const KEEL_Y = -3.4;
const HALF_N = 7;
const RING_N = HALF_N * 2 - 1;
const STATIONS = 23;
// [width fraction of half-beam, height fraction from keel (0) to rail (1)].
const PROFILE: [number, number][] = [
  [0.06, 0.0],
  [0.34, 0.16],
  [0.68, 0.34],
  [0.93, 0.55],
  [1.0, 0.74],
  [0.96, 0.88],
  [0.85, 1.0],
];

function planWidth(s: number): number {
  if (s <= 0.54) {
    const t = s / 0.54;
    return 0.72 + 0.28 * Math.sin((t * Math.PI) / 2);
  }
  const t = (s - 0.54) / 0.46;
  return 0.045 + 0.955 * Math.pow(1 - t, 0.62);
}

function railHeight(s: number): number {
  const stern = Math.pow(Math.max(0, (0.32 - s) / 0.32), 1.5) * 1.35;
  const bow = Math.pow(Math.max(0, (s - 0.72) / 0.28), 1.5) * 0.95;
  return 2.65 + stern + bow;
}

function keelHeight(s: number): number {
  return KEEL_Y + 1.15 * Math.pow(Math.abs(s - 0.5) * 2, 2.4);
}

function stationS(i: number): number {
  return 0.5 - 0.5 * Math.cos((Math.PI * i) / (STATIONS - 1));
}

function buildHullGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i < STATIONS; i++) {
    const s = stationS(i);
    const z = -HALF_LEN + s * HALF_LEN * 2;
    const B = BEAM_HALF * planWidth(s);
    const railY = railHeight(s);
    const keelY = keelHeight(s);
    const pts: [number, number][] = PROFILE.map(([fx, fy]) => [fx * B, keelY + fy * (railY - keelY)]);
    const ring: [number, number][] = [];
    for (let k = HALF_N - 1; k >= 0; k--) ring.push(pts[k]);
    for (let k = 1; k < HALF_N; k++) ring.push([-pts[k][0], pts[k][1]]);
    for (let j = 0; j < RING_N; j++) {
      positions.push(ring[j][0], ring[j][1], z);
      uvs.push(s * 4, (j / (RING_N - 1)) * 2.4);
    }
  }
  for (let i = 0; i < STATIONS - 1; i++) {
    for (let j = 0; j < RING_N - 1; j++) {
      const a = i * RING_N + j;
      const b = a + 1;
      const c = a + RING_N;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  // Transom and stem caps (duplicated ring verts so cap normals stay crisp).
  const addCap = (stationIndex: number, centerY: number, reverse: boolean): void => {
    const base = positions.length / 3;
    const z = -HALF_LEN + stationS(stationIndex) * HALF_LEN * 2;
    const s = stationS(stationIndex);
    const B = BEAM_HALF * planWidth(s);
    const railY = railHeight(s);
    const keelY = keelHeight(s);
    const pts: [number, number][] = PROFILE.map(([fx, fy]) => [fx * B, keelY + fy * (railY - keelY)]);
    const ring: [number, number][] = [];
    for (let k = HALF_N - 1; k >= 0; k--) ring.push(pts[k]);
    for (let k = 1; k < HALF_N; k++) ring.push([-pts[k][0], pts[k][1]]);
    for (const p of ring) {
      positions.push(p[0], p[1], z);
      uvs.push(0.5, p[1] * 0.25 + 0.5);
    }
    positions.push(0, centerY, z);
    uvs.push(0.5, 0.5);
    const ci = base + RING_N;
    for (let j = 0; j < RING_N - 1; j++) {
      if (reverse) indices.push(ci, base + j + 1, base + j);
      else indices.push(ci, base + j, base + j + 1);
    }
  };
  addCap(0, 1.2, false);
  addCap(STATIONS - 1, 0.6, true);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function buildDeckGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i < STATIONS; i++) {
    const s = stationS(i);
    const z = -HALF_LEN + s * HALF_LEN * 2;
    const B = BEAM_HALF * planWidth(s) * 0.86;
    const y = railHeight(s) - 0.55;
    positions.push(B, y, z, -B, y, z);
    uvs.push(s * 3, 0, s * 3, 2);
  }
  for (let i = 0; i < STATIONS - 1; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = c + 1;
    indices.push(a, b, c, b, d, c);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function makeBox(w: number, h: number, d: number, x: number, y: number, z: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return g;
}

function cylinderBetween(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  rA: number,
  rB: number,
  radial = 6,
  heightSeg = 1,
): THREE.BufferGeometry {
  const dir = new THREE.Vector3(bx - ax, by - ay, bz - az);
  const len = dir.length();
  const g = new THREE.CylinderGeometry(rB, rA, len, radial, heightSeg);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2),
    q,
    new THREE.Vector3(1, 1, 1),
  );
  g.applyMatrix4(m);
  return g;
}

interface SailSpec {
  mastZ: number;
  yTop: number;
  width: number;
  height: number;
  phase: number;
}

const SAILS: SailSpec[] = [
  { mastZ: 8.5, yTop: 16.2, width: 12.4, height: 8.8, phase: 0.3 },
  { mastZ: 8.5, yTop: 21.2, width: 9.6, height: 5.0, phase: 1.7 },
  { mastZ: 0.5, yTop: 15.8, width: 13.4, height: 9.6, phase: 2.9 },
  { mastZ: 0.5, yTop: 21.6, width: 10.4, height: 5.6, phase: 4.1 },
  { mastZ: 0.5, yTop: 25.2, width: 7.2, height: 3.3, phase: 5.2 },
  { mastZ: -7.8, yTop: 15.2, width: 9.4, height: 6.8, phase: 0.9 },
  { mastZ: -7.8, yTop: 19.4, width: 7.0, height: 4.0, phase: 3.6 },
];

function buildSailsGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const phases: number[] = [];
  const sailMeta: number[] = [];
  const indices: number[] = [];
  const nx = 8;
  const ny = 6;
  let vBase = 0;
  for (const sail of SAILS) {
    const z = sail.mastZ + 0.34;
    for (let iy = 0; iy <= ny; iy++) {
      const t = iy / ny; // 0 top, 1 bottom
      const y = sail.yTop - t * sail.height;
      for (let ix = 0; ix <= nx; ix++) {
        const u = ix / nx;
        const x = (u - 0.5) * sail.width;
        positions.push(x, y, z);
        uvs.push(u, 1 - t);
        phases.push(sail.phase);
        sailMeta.push(sail.width, sail.height);
      }
    }
    const row = nx + 1;
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        const a = vBase + iy * row + ix;
        const b = a + 1;
        const c = a + row;
        const d = c + 1;
        indices.push(a, b, c, b, d, c);
      }
    }
    vBase += (nx + 1) * (ny + 1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aPhase', new THREE.Float32BufferAttribute(phases, 1));
  geo.setAttribute('aSail', new THREE.Float32BufferAttribute(sailMeta, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 15, 0), 34);
  return geo;
}

function buildFlagGeometry(width: number, height: number, x: number, y: number, z: number, phase: number): THREE.BufferGeometry {
  const nx = 8;
  const ny = 2;
  const positions: number[] = [];
  const uvs: number[] = [];
  const phases: number[] = [];
  const indices: number[] = [];
  for (let iy = 0; iy <= ny; iy++) {
    for (let ix = 0; ix <= nx; ix++) {
      const u = ix / nx;
      const v = iy / ny;
      positions.push(x + u * width, y - v * height, z);
      uvs.push(u, 1 - v);
      phases.push(phase);
    }
  }
  const row = nx + 1;
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const a = iy * row + ix;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aPhase', new THREE.Float32BufferAttribute(phases, 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function buildRigging(): THREE.BufferGeometry {
  const pts: number[] = [];
  const seg = (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => {
    pts.push(ax, ay, az, bx, by, bz);
  };
  const masts: { z: number; topY: number; topZ: number; midY: number }[] = [
    { z: 8.5, topY: 22.4, topZ: 8.0, midY: 13.5 },
    { z: 0.5, topY: 25.4, topZ: -0.1, midY: 14.5 },
    { z: -7.8, topY: 19.4, topZ: -8.3, midY: 12.0 },
  ];
  for (const m of masts) {
    // Shrouds from mast top to channels on both rails.
    for (const side of [-1, 1]) {
      for (let k = -1; k <= 1; k++) {
        seg(0, m.topY - 1.2, m.topZ, side * 4.35, 2.85, m.z + k * 1.5);
      }
      // Ratlines (two short horizontal lines per side).
      for (let r = 0; r < 2; r++) {
        const y = m.topY - 3.4 - r * 2.2;
        const t = (m.topY - 1.2 - y) / (m.topY - 1.2 - 2.85);
        const cx = side * 4.35 * t;
        const cz = m.topZ + (m.z - m.topZ) * t;
        seg(cx, y, cz - 0.8, cx, y, cz + 0.8);
      }
    }
  }
  // Stays / backstays.
  seg(0, 22.4, 8.0, 0, 6.0, 27.0); // fore top to bowsprit tip
  seg(0, 25.4, -0.1, 0, 20.0, 8.2); // main top to fore upper
  seg(0, 19.4, -8.3, 0, 22.0, 0.2); // mizzen top to main
  seg(0, 25.4, -0.1, 0, 4.2, -15.6);
  seg(0, 22.4, 8.0, 0, 3.6, 15.6);
  // Yard braces to mast/next mast (simplified silhouette lines).
  seg(6.4, 16.2, 8.8, 0, 17.0, 0.7);
  seg(-6.4, 16.2, 8.8, 0, 17.0, 0.7);
  seg(6.8, 15.8, 0.8, 0, 18.5, -7.5);
  seg(-6.8, 15.8, 0.8, 0, 18.5, -7.5);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  return geo;
}

export function createTallShip(variant: 'player' | 'enemy'): TallShipVisual {
  const isPlayer = variant === 'player';
  const group = new THREE.Group();
  group.rotation.order = 'YXZ';

  const duelLook = ENEMY_LOOKS.duel;
  const hullHex = isPlayer ? '#1f4a57' : duelLook.hull[0];
  const trimHex = isPlayer ? '#d0b784' : duelLook.trim;
  const sailHex = isPlayer ? '#b9c7c9' : duelLook.sail[0];
  const accentHex = isPlayer ? '#2fb7c4' : duelLook.sail[2];
  const flagField = isPlayer ? '#18cfc9' : duelLook.flag[0];
  const flagKey = isPlayer ? '#0b2b33' : duelLook.flag[1];
  const flagGlyph = isPlayer ? '#f4f1e0' : duelLook.flag[2];
  const warmHex = isPlayer ? '#ffc070' : duelLook.warm;

  const hullTex = isPlayer
    ? getHullTexture(hullHex, '#0d1c23', '#3a6a76', 11)
    : getHullTexture(duelLook.hull[0], duelLook.hull[1], duelLook.hull[2], duelLook.seed);
  const hullMat = new THREE.MeshStandardMaterial({
    map: hullTex,
    roughness: duelLook.hullRoughness,
    metalness: duelLook.hullMetalness,
    side: THREE.DoubleSide,
  });
  const deckMat = new THREE.MeshStandardMaterial({
    map: getDeckTexture(),
    roughness: 0.86,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: trimHex,
    roughness: 0.42,
    metalness: 0.42,
    emissive: new THREE.Color(trimHex).multiplyScalar(0.08),
  });
  const mastMat = new THREE.MeshStandardMaterial({
    color: 0x2a2119,
    roughness: 0.82,
    metalness: 0.05,
  });
  const darkMat = new THREE.MeshStandardMaterial({
    color: 0x0a0d10,
    roughness: 0.9,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
  const glassColor = new THREE.Color(warmHex).multiplyScalar(2.6);
  const baseGlassColor = glassColor.clone();
  const glassMat = new THREE.MeshBasicMaterial({ color: glassColor });
  const rigMat = new THREE.LineBasicMaterial({
    color: 0x16120e,
    transparent: true,
    opacity: 0.88,
  });

  // --- Hull + superstructures ---
  const hullParts: THREE.BufferGeometry[] = [buildHullGeometry()];
  // Stern castle / quarterdeck and forecastle (slightly tapered boxes).
  hullParts.push(makeBox(6.6, 4.0, 8.2, 0, 4.1, -11.6));
  hullParts.push(makeBox(6.0, 3.2, 4.4, 0, 3.7, -13.8));
  hullParts.push(makeBox(5.2, 2.0, 4.6, 0, 3.1, 11.8));
  const hullMesh = new THREE.Mesh(mergeGeometries(hullParts, false)!, hullMat);
  group.add(hullMesh);

  const deckMesh = new THREE.Mesh(buildDeckGeometry(), deckMat);
  group.add(deckMesh);

  // --- Trim: taffrail, balusters, gallery frame, rails ---
  const trimParts: THREE.BufferGeometry[] = [
    makeBox(6.9, 0.22, 0.3, 0, 6.34, -15.85),
    makeBox(6.9, 0.12, 0.12, 0, 6.92, -15.85),
    makeBox(4.6, 0.16, 0.34, 0, 4.58, -15.86),
    makeBox(5.2, 0.16, 4.8, 0, 4.14, 11.8),
  ];
  for (let i = -2; i <= 2; i++) {
    trimParts.push(makeBox(0.1, 0.5, 0.1, i * 1.35, 6.6, -15.85));
  }
  // Quarterdeck side rails.
  for (const side of [-1, 1]) {
    trimParts.push(makeBox(0.14, 0.12, 7.6, side * 3.25, 6.28, -11.6));
    for (let k = 0; k < 4; k++) {
      trimParts.push(makeBox(0.09, 0.4, 0.09, side * 3.25, 6.05, -14.4 + k * 1.9));
    }
  }
  const trimMesh = new THREE.Mesh(mergeGeometries(trimParts, false)!, trimMat);
  group.add(trimMesh);

  // --- Dark details: gunports, stern gallery backing, hatch ---
  const darkParts: THREE.BufferGeometry[] = [makeBox(5.9, 1.32, 0.14, 0, 3.75, -15.9)];
  const portZ = [-6.4, -3.6, -0.8, 2.0, 4.8, 7.6];
  for (const side of [-1, 1]) {
    for (const z of portZ) {
      const s = (z + HALF_LEN) / (HALF_LEN * 2);
      const B = BEAM_HALF * planWidth(s);
      const x = side * (B * 0.965 + 0.03);
      darkParts.push(makeBox(0.07, 0.72, 0.82, x, 1.1, z));
    }
    // Dark side gallery windows on the quarterdeck.
    for (const z of [-9.5, -12.5]) {
      darkParts.push(makeBox(0.08, 0.72, 0.62, side * 3.32, 4.8, z));
    }
  }
  darkParts.push(makeBox(1.7, 0.1, 2.3, 0, 2.18, 4.4));
  const darkMesh = new THREE.Mesh(mergeGeometries(darkParts, false)!, darkMat);
  group.add(darkMesh);

  // --- Warm emissive windows + lantern cores ---
  const glassParts: THREE.BufferGeometry[] = [];
  for (const x of [-2.0, -1.0, 0, 1.0, 2.0]) {
    glassParts.push(makeBox(0.66, 0.86, 0.06, x, 3.78, -15.99));
  }
  for (const side of [-1, 1]) {
    for (const z of [-9.5, -12.5]) {
      glassParts.push(makeBox(0.06, 0.56, 0.44, side * 3.38, 4.8, z));
    }
  }
  for (const x of [-2.7, 2.7]) {
    glassParts.push(makeBox(0.28, 0.42, 0.28, x, 6.82, -15.95));
  }
  const glassMesh = new THREE.Mesh(mergeGeometries(glassParts, false)!, glassMat);
  group.add(glassMesh);

  // --- Masts, yards, bowsprit, tops (merged, dark wood) ---
  const mastParts: THREE.BufferGeometry[] = [];
  const mastSpecs: { z: number; h: number; rake: number }[] = [
    { z: 8.5, h: 20.6, rake: 0.55 },
    { z: 0.5, h: 23.6, rake: 0.62 },
    { z: -7.8, h: 17.6, rake: 0.45 },
  ];
  for (const m of mastSpecs) {
    const baseY = 2.4;
    const topY = baseY + m.h;
    const topZ = m.z - m.rake;
    mastParts.push(cylinderBetween(0, baseY, m.z, 0, topY, topZ, 0.36, 0.17, 8));
    // Fighting top.
    const midY = baseY + m.h * 0.58;
    const midZ = m.z - m.rake * 0.58;
    const top = new THREE.CylinderGeometry(1.05, 0.78, 0.34, 8);
    top.translate(0, midY, midZ);
    mastParts.push(top);
    // Small topmast extension.
    mastParts.push(cylinderBetween(0, topY - 0.5, topZ, 0, topY + 2.0, topZ - 0.15, 0.13, 0.07, 6));
  }
  // Yards matching sails (slightly forward of mast).
  const yardSpecs: [number, number, number][] = [
    [8.5, 16.35, 13.2],
    [8.5, 21.35, 10.2],
    [0.5, 15.95, 14.2],
    [0.5, 21.75, 11.0],
    [0.5, 25.35, 7.8],
    [-7.8, 15.35, 10.0],
    [-7.8, 19.55, 7.4],
  ];
  for (const [mz, y, w] of yardSpecs) {
    mastParts.push(cylinderBetween(-w / 2, y, mz + 0.45, w / 2, y, mz + 0.45, 0.11, 0.11, 6));
  }
  // Bowsprit + jibboom.
  mastParts.push(cylinderBetween(0, 3.6, 15.0, 0, 5.6, 26.8, 0.3, 0.14, 8));
  mastParts.push(cylinderBetween(0, 5.6, 26.8, 0, 6.5, 33.0, 0.12, 0.06, 6));
  const mastMesh = new THREE.Mesh(mergeGeometries(mastParts, false)!, mastMat);
  group.add(mastMesh);

  // --- Rigging ---
  const rigMesh = new THREE.LineSegments(buildRigging(), rigMat);
  group.add(rigMesh);

  // --- Sails ---
  const sailTex = getSailTexture(sailHex, isPlayer ? '#7f8f8b' : duelLook.sail[1], isPlayer ? 'star' : 'chevron', accentHex);
  const sailUniforms = {
    uTime: { value: 0 },
    uFlash: { value: 0 },
    uWind: { value: 0.75 },
    uSpeed: { value: 0 },
    uDamage: { value: 0 },
    uBillow: { value: isPlayer ? 1.25 : 1.2 },
    uKeyDir: { value: new THREE.Vector3(0.35, 0.55, -0.65).normalize() },
    uKeyColor: { value: new THREE.Color(0xb4cde2) },
    uRimDir: { value: new THREE.Vector3(-0.35, 0.22, 0.9).normalize() },
    uRimColor: { value: new THREE.Color(0x74a6d0) },
    uAmbient: { value: new THREE.Color(0x3a4a58) },
    uFogColor: { value: new THREE.Color(0x263b4b) },
    uFogDensity: { value: 0.0018 },
    uFlashColor: { value: new THREE.Color(0xdceaff) },
    uCloth: { value: sailTex },
  };
  const sailMat = new THREE.ShaderMaterial({
    uniforms: sailUniforms,
    vertexShader: /* glsl */ `
      attribute float aPhase;
      attribute vec2 aSail;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vNormalW;
      uniform float uTime;
      uniform float uWind;
      uniform float uSpeed;
      uniform float uDamage;
      uniform float uBillow;

      float dispAt(float s, float t) {
        float env = (1.0 - s * s) * smoothstep(0.0, 0.22, t);
        float wob = sin(6.0 * t + 1.6 * s - uTime * (4.2 + 0.25 * uSpeed) + aPhase)
                  + 0.5 * sin(11.0 * t - 3.0 * s - uTime * 7.1 + aPhase * 1.7);
        float belly = env * (0.55 + 0.45 * t) * (0.75 + 0.25 * wob);
        float amp = uBillow * (0.30 + 0.70 * uWind) * (1.0 - 0.35 * uDamage);
        return amp * (belly + 0.12 * wob * env);
      }

      void main() {
        vUv = uv;
        float s = uv.x * 2.0 - 1.0;
        float t = 1.0 - uv.y;
        vec3 pos = position;
        float z0 = dispAt(s, t);
        pos.z += z0;
        pos.y += 0.12 * (1.0 - s * s) * t * uBillow * (0.35 + 0.65 * uWind);
        float e = 0.07;
        float dzds = (dispAt(s + e, t) - z0) / (e * aSail.x * 0.5);
        float dzdt = (dispAt(s, t + e) - z0) / (-e * aSail.y);
        vec3 localN = normalize(vec3(-dzds, -dzdt, 1.0));
        vec4 wp = modelMatrix * vec4(pos, 1.0);
        vWorldPos = wp.xyz;
        vNormalW = normalize(mat3(modelMatrix) * localN);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uCloth;
      uniform vec3 uKeyDir;
      uniform vec3 uKeyColor;
      uniform vec3 uRimDir;
      uniform vec3 uRimColor;
      uniform vec3 uAmbient;
      uniform vec3 uFogColor;
      uniform vec3 uFlashColor;
      uniform float uFogDensity;
      uniform float uFlash;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vNormalW;

      void main() {
        vec3 base = texture2D(uCloth, vUv).rgb;
        vec3 N = normalize(vNormalW) * (gl_FrontFacing ? 1.0 : -1.0);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float diff = max(dot(N, uKeyDir), 0.0);
        float rimD = max(dot(N, uRimDir), 0.0);
        float fres = pow(1.0 - abs(dot(N, V)), 3.0);
        float back = pow(max(dot(-N, uKeyDir), 0.0), 2.0);
        vec3 col = base * (uAmbient + uKeyColor * (diff * 0.85 + back * 0.35) + uRimColor * rimD * 0.55);
        col += uKeyColor * back * base * 0.28;
        col += uRimColor * fres * 0.35;
        col += uFlashColor * uFlash * (0.22 + fres * 0.6);
        float dist = length(cameraPosition - vWorldPos);
        float fog = 1.0 - exp(-uFogDensity * dist);
        col = mix(col, uFogColor, fog);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    side: THREE.DoubleSide,
  });
  const sailMesh = new THREE.Mesh(buildSailsGeometry(), sailMat);
  sailMesh.frustumCulled = false;
  group.add(sailMesh);

  // --- Jibs (fore-aft triangles, visible in broadside silhouette) ---
  const jibPositions = new Float32Array([
    0, 19.0, 8.4, 0, 5.0, 26.4, 0, 4.3, 11.2,
    0, 16.0, 7.4, 0, 5.2, 21.5, 0, 4.0, 10.0,
  ]);
  const jibUvs = new Float32Array([0, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0]);
  const jibPhases = new Float32Array([1.1, 1.1, 1.1, 2.3, 2.3, 2.3]);
  const jibMeta = new Float32Array([8, 12, 8, 12, 8, 12, 7, 10, 7, 10, 7, 10]);
  const jibGeo = new THREE.BufferGeometry();
  jibGeo.setAttribute('position', new THREE.BufferAttribute(jibPositions, 3));
  jibGeo.setAttribute('uv', new THREE.BufferAttribute(jibUvs, 2));
  jibGeo.setAttribute('aPhase', new THREE.BufferAttribute(jibPhases, 1));
  jibGeo.setAttribute('aSail', new THREE.BufferAttribute(jibMeta, 2));
  jibGeo.computeVertexNormals();
  const jibMat = sailMat.clone();
  jibMat.uniforms = THREE.UniformsUtils.clone(sailUniforms);
  // Jibs are near-vertical triangles; skip billow by zeroing amplitude through a dedicated uniform.
  (jibMat.uniforms.uBillow as { value: number }).value = 0.25;
  const jibMesh = new THREE.Mesh(jibGeo, jibMat);
  jibMesh.frustumCulled = false;
  group.add(jibMesh);

  // --- Flags ---
  const flagTex = getFlagTexture(flagField, flagKey, flagGlyph, 3, isPlayer ? 'star' : 'chevron');
  const flagGeo = mergeGeometries(
    [
      buildFlagGeometry(3.2, 0.95, 0, 27.9, -0.2, 0.4),
      buildFlagGeometry(2.4, 1.25, 0, 21.6, -8.5, 1.9),
    ],
    false,
  )!;
  const flagUniforms = {
    uTime: { value: 0 },
    uMap: { value: flagTex },
    uAmp: { value: 0.55 },
    uFogColor: { value: new THREE.Color(0x263b4b) },
    uFogDensity: { value: 0.0018 },
    uFlash: { value: 0 },
  };
  const flagMat = new THREE.ShaderMaterial({
    uniforms: flagUniforms,
    vertexShader: /* glsl */ `
      attribute float aPhase;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      uniform float uTime;
      uniform float uAmp;
      void main() {
        vUv = uv;
        vec3 pos = position;
        float u = uv.x;
        float w = uAmp * pow(u, 1.25);
        pos.z += w * (sin(u * 5.5 - uTime * 6.5 + aPhase) + 0.4 * sin(u * 9.0 - uTime * 9.0 + aPhase * 1.7));
        pos.y -= 0.18 * u * u;
        vec4 wp = modelMatrix * vec4(pos, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform float uFlash;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      void main() {
        vec3 col = texture2D(uMap, vUv).rgb * (0.82 + 0.35 * uFlash + 0.12);
        float dist = length(cameraPosition - vWorldPos);
        float fog = 1.0 - exp(-uFogDensity * dist);
        col = mix(col, uFogColor, fog);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    side: THREE.DoubleSide,
  });
  const flagMesh = new THREE.Mesh(flagGeo, flagMat);
  flagMesh.frustumCulled = false;
  group.add(flagMesh);

  // --- Country flag (separate mesh/material above the team flag; hidden until matched) ---
  const countryGeo = buildFlagGeometry(2.8, 1.75, 0, 30.3, -0.25, 0.9);
  const countryMat = flagMat.clone();
  const countryUniforms = countryMat.uniforms;
  const countryMesh = new THREE.Mesh(countryGeo, countryMat);
  countryMesh.frustumCulled = false;
  const countryPoleGeo = new THREE.CylinderGeometry(0.07, 0.07, 3.2, 6);
  const countryPole = new THREE.Mesh(countryPoleGeo, mastMat);
  countryPole.position.set(0, 28.8, -0.25);
  const countryGroup = new THREE.Group();
  countryGroup.add(countryMesh, countryPole);
  countryGroup.visible = false;
  group.add(countryGroup);

  // --- Lantern halos (sprites, bloom-friendly) ---
  const baseHaloColor = new THREE.Color(warmHex).multiplyScalar(1.8);
  const haloMat = new THREE.SpriteMaterial({
    map: getGlowTexture(),
    color: baseHaloColor,
    transparent: true,
    opacity: 0.62,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const halos: THREE.Sprite[] = [];
  for (const [x, y, z] of [
    [-2.7, 6.82, -15.95],
    [2.7, 6.82, -15.95],
    [0, 7.4, -13.0],
  ] as const) {
    const sp = new THREE.Sprite(haloMat);
    sp.position.set(x, y, z);
    sp.scale.setScalar(2.3);
    group.add(sp);
    halos.push(sp);
  }

  const baseHullEmissive = new THREE.Color(0);
  const baseTrimEmissive = trimMat.emissive.clone();
  const activeWarm = new THREE.Color(warmHex);
  const fuseTint = new THREE.Color();
  let fuseGlow = 0;

  // Per-instance materials and cached textures: switching kinds never recolors the player ship.
  const setEnemyKind = (kind: EnemyKind): void => {
    if (isPlayer) return;
    const look = ENEMY_LOOKS[kind];
    hullMat.map = getHullTexture(look.hull[0], look.hull[1], look.hull[2], look.seed);
    hullMat.needsUpdate = true;
    hullMat.metalness = look.hullMetalness;
    hullMat.roughness = look.hullRoughness;
    baseHullEmissive.set(look.hullEmissive);
    hullMat.emissive.copy(baseHullEmissive);
    trimMat.color.set(look.trim);
    trimMat.emissive.set(look.trim).multiplyScalar(0.08);
    trimMat.metalness = look.trimMetalness;
    baseTrimEmissive.copy(trimMat.emissive);
    const sailTex = getSailTexture(look.sail[0], look.sail[1], 'chevron', look.sail[2]);
    (sailMat.uniforms.uCloth.value as THREE.Texture) = sailTex;
    (jibMat.uniforms.uCloth.value as THREE.Texture) = sailTex;
    (flagUniforms.uMap.value as THREE.Texture) = getFlagTexture(look.flag[0], look.flag[1], look.flag[2], 3, 'chevron');
    activeWarm.set(look.warm);
    baseGlassColor.set(look.warm).multiplyScalar(2.6);
    glassMat.color.copy(baseGlassColor);
    baseHaloColor.set(look.warm).multiplyScalar(1.8);
    haloMat.color.copy(baseHaloColor);
    group.scale.setScalar(look.scale);
    fuseGlow = 0;
  };

  const setFuseGlow = (v: number): void => {
    fuseGlow = Math.max(0, Math.min(1, v));
  };

  const setCountryFlag = (code: string | null, atlas: CountryFlagAtlas | null): void => {
    if (!atlas) {
      countryGroup.visible = false;
      return;
    }
    countryUniforms.uMap.value = getCountryFlagTexture(atlas, code);
    countryGroup.visible = true;
  };

  const dispose = (): void => {
    countryGeo.dispose();
    countryPoleGeo.dispose();
    countryMat.dispose();
  };

  const update = (env: ShipEnv, speed: number, hullRatio: number): void => {
    const damage = Math.max(0, Math.min(1, 1 - hullRatio / 0.7));
    const sailWind = Math.max(0.25, Math.min(0.95, 0.30 + 0.40 * env.windSpeed));
    for (const mat of [sailMat, jibMat]) {
      const u = mat.uniforms;
      (u.uTime as { value: number }).value = env.time;
      (u.uFlash as { value: number }).value = env.flash;
      (u.uWind as { value: number }).value = sailWind;
      (u.uSpeed as { value: number }).value = speed;
      (u.uDamage as { value: number }).value = damage;
      (u.uKeyDir.value as THREE.Vector3).copy(env.keyDir);
      (u.uKeyColor.value as THREE.Color).copy(env.keyColor);
      (u.uRimDir.value as THREE.Vector3).copy(env.rimDir);
      (u.uRimColor.value as THREE.Color).copy(env.rimColor);
      (u.uAmbient.value as THREE.Color).copy(env.ambient);
      (u.uFogColor.value as THREE.Color).copy(env.fogColor);
      (u.uFogDensity as { value: number }).value = env.fogDensity;
      (u.uFlashColor.value as THREE.Color).copy(env.flashColor);
    }
    (flagUniforms.uTime as { value: number }).value = env.time;
    (flagUniforms.uFlash as { value: number }).value = env.flash;
    (flagUniforms.uAmp as { value: number }).value =
      0.55 * Math.max(0.4, Math.min(1.2, 0.65 + 0.35 * env.windSpeed));
    (flagUniforms.uFogColor.value as THREE.Color).copy(env.fogColor);
    (flagUniforms.uFogDensity as { value: number }).value = env.fogDensity;
    const flagAmp = 0.55 * Math.max(0.4, Math.min(1.2, 0.65 + 0.35 * env.windSpeed));
    countryUniforms.uTime.value = env.time;
    countryUniforms.uFlash.value = env.flash;
    countryUniforms.uAmp.value = flagAmp;
    (countryUniforms.uFogColor.value as THREE.Color).copy(env.fogColor);
    countryUniforms.uFogDensity.value = env.fogDensity;
    const haloPulse = 0.58 + 0.1 * Math.sin(env.time * 11.3 + (isPlayer ? 0 : 2.1)) + 0.06 * Math.sin(env.time * 23.0);
    haloMat.opacity = Math.min(1, haloPulse * (0.75 + 0.5 * env.flash) + fuseGlow * 0.35);
    const glow = fuseGlow;
    glassMat.color.copy(baseGlassColor).multiplyScalar(1 + glow * 2.4);
    haloMat.color.copy(baseHaloColor).multiplyScalar(1 + glow * 1.8);
    hullMat.emissive.copy(baseHullEmissive).add(fuseTint.copy(activeWarm).multiplyScalar(glow * 0.85));
    trimMat.emissive.copy(baseTrimEmissive).add(fuseTint.copy(activeWarm).multiplyScalar(glow * 0.7));
    for (let i = 0; i < halos.length; i++) {
      const s = 2.2 + 0.18 * Math.sin(env.time * 7.0 + i * 1.7) + glow * (1.3 + 0.25 * Math.sin(env.time * 21.0 + i * 1.9));
      halos[i].scale.setScalar(s);
    }
  };

  return { group, update, setEnemyKind, setFuseGlow, setCountryFlag, dispose };
}

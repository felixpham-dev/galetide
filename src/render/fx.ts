import * as THREE from 'three';
import { getFxAtlas } from './textures.ts';
import { mulberry32 } from '../sim/rng.ts';
import { qualityFxScale, type DuelQualityTier } from '../sim/duelSettings.ts';
import { SOFT_DISTANCE_BY_TILE, SOFT_FX_LAYER, sanitizeSoftCamera } from './softDepth.ts';

// Pooled instanced-billboard FX: two draw calls (alpha + additive) backed by a canvas atlas.
// Particles are simulated in fixed SoA-ish object pools and written into dynamic instance attributes.

const FX_RNG_SALT = 0x85ebca6b;

const TILE_GLOW = 0;
const TILE_STAR = 1;
const TILE_SMOKE = 2;
const TILE_SPLASH = 3;
const TILE_RING = 4;
const TILE_SPARK = 5;
const TILE_FLAME = 6;
const TILE_SPLINTER = 7;

interface Particle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  s0x: number;
  s0y: number;
  s1x: number;
  s1y: number;
  rot: number;
  rotV: number;
  tile: number;
  r: number;
  g: number;
  b: number;
  a: number;
  drag: number;
  grav: number;
  wind: number;
  water: boolean;
  fadeIn: number;
}

interface PendingMuzzle {
  delay: number;
  x: number;
  y: number;
  z: number;
  lx: number;
  lz: number;
  owner: 'player' | 'enemy';
  double: boolean;
}

interface Batch {
  mesh: THREE.Mesh;
  geometry: THREE.InstancedBufferGeometry;
  material: THREE.ShaderMaterial;
  center: Float32Array;
  size: Float32Array;
  rot: Float32Array;
  tile: Float32Array;
  color: Float32Array;
  attrs: {
    center: THREE.InstancedBufferAttribute;
    size: THREE.InstancedBufferAttribute;
    rot: THREE.InstancedBufferAttribute;
    tile: THREE.InstancedBufferAttribute;
    color: THREE.InstancedBufferAttribute;
  };
}

function makeParticle(): Particle {
  return {
    x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, age: 0, life: 1,
    s0x: 1, s0y: 1, s1x: 1, s1y: 1, rot: 0, rotV: 0, tile: 0,
    r: 1, g: 1, b: 1, a: 1, drag: 0, grav: 0, wind: 0, water: false, fadeIn: 0.08,
  };
}

function createBatch(scene: THREE.Scene, atlas: THREE.Texture, additive: boolean, cap: number): Batch {
  const base = new THREE.PlaneGeometry(1, 1);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = base.index;
  geometry.setAttribute('position', base.getAttribute('position'));
  geometry.setAttribute('uv', base.getAttribute('uv'));
  const center = new Float32Array(cap * 3);
  const size = new Float32Array(cap * 2);
  const rot = new Float32Array(cap);
  const tile = new Float32Array(cap);
  const color = new Float32Array(cap * 4);
  const mk = (arr: Float32Array, n: number) => {
    const a = new THREE.InstancedBufferAttribute(arr, n);
    a.setUsage(THREE.DynamicDrawUsage);
    return a;
  };
  const attrs = {
    center: mk(center, 3),
    size: mk(size, 2),
    rot: mk(rot, 1),
    tile: mk(tile, 1),
    color: mk(color, 4),
  };
  geometry.setAttribute('aCenter', attrs.center);
  geometry.setAttribute('aSize', attrs.size);
  geometry.setAttribute('aRot', attrs.rot);
  geometry.setAttribute('aTile', attrs.tile);
  geometry.setAttribute('aColor', attrs.color);
  geometry.instanceCount = 0;

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uAtlas: { value: atlas },
      uFogColor: { value: new THREE.Color(0x263b4b) },
      uFogDensity: { value: 0.0018 },
      uDepth: { value: null as THREE.Texture | null },
      uResolution: { value: new THREE.Vector2(1, 1) },
      uCameraNear: { value: 0.3 },
      uCameraFar: { value: 5000 },
      uSoftEnabled: { value: 0 },
      uSoftDistance: { value: new Float32Array(SOFT_DISTANCE_BY_TILE) },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aCenter;
      attribute vec2 aSize;
      attribute float aRot;
      attribute float aTile;
      attribute vec4 aColor;
      uniform float uSoftEnabled;
      uniform float uSoftDistance[8];
      varying vec2 vUv;
      varying vec4 vCol;
      varying float vDist;
      varying float vSoftDist;
      void main() {
        vec4 mv = modelViewMatrix * vec4(aCenter, 1.0);
        float c = cos(aRot);
        float s = sin(aRot);
        vec2 p = position.xy * aSize;
        mv.xy += mat2(c, -s, s, c) * p;
        gl_Position = projectionMatrix * mv;
        vec2 cell = vec2(mod(aTile, 4.0), floor(aTile / 4.0));
        vUv = (cell + vec2(uv.x, 1.0 - uv.y) * 0.96 + 0.02) * vec2(0.25, 0.5);
        vCol = aColor;
        vDist = -mv.z;
        int softIdx = int(aTile + 0.5);
        vSoftDist = (uSoftEnabled > 0.5 && softIdx >= 0 && softIdx < 8) ? uSoftDistance[softIdx] : 0.0;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uAtlas;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform sampler2D uDepth;
      uniform vec2 uResolution;
      uniform float uCameraNear;
      uniform float uCameraFar;
      uniform float uSoftEnabled;
      varying vec2 vUv;
      varying vec4 vCol;
      varying float vDist;
      varying float vSoftDist;
      void main() {
        vec4 t = texture2D(uAtlas, vUv);
        if (t.a < 0.012) discard;
        vec3 rgb = t.rgb * vCol.rgb;
        float fog = 1.0 - exp(-uFogDensity * vDist);
        rgb = mix(rgb, uFogColor, fog * 0.55);
        float soft = 1.0;
        if (uSoftEnabled > 0.5 && vSoftDist > 0.0) {
          // mirrors softDepth.ts linearizeDepth; keep in sync
          float raw = clamp(texture2D(uDepth, gl_FragCoord.xy / uResolution).r, 0.0, 1.0);
          float denom = (uCameraFar + uCameraNear) - (raw * 2.0 - 1.0) * (uCameraFar - uCameraNear);
          float sceneDist = denom > 1e-6 ? (2.0 * uCameraNear * uCameraFar) / denom : uCameraFar;
          float gap = sceneDist - vDist;
          if (gap <= 0.0) discard;
          float x = clamp(gap / vSoftDist, 0.0, 1.0);
          soft = x * x * (3.0 - 2.0 * x);
        }
        gl_FragColor = vec4(rgb, t.a * vCol.a * soft);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = additive ? 12 : 11;
  mesh.visible = false;
  scene.add(mesh);
  return { mesh, geometry, material, center, size, rot, tile, color, attrs };
}

export interface FxQuality {
  tier: DuelQualityTier;
}

export class FxSystem {
  private scene: THREE.Scene;
  private disposed = false;
  private alphaBatch: Batch;
  private addBatch: Batch;
  private alphaPool: Particle[] = [];
  private addPool: Particle[] = [];
  private alphaCount = 0;
  private addCount = 0;
  private pending: PendingMuzzle[] = [];
  private tier: DuelQualityTier;
  private rand: () => number = mulberry32(1);
  private windX = 0;
  private windZ = 0;

  constructor(scene: THREE.Scene, quality: FxQuality = { tier: 'high' }, seed = 1) {
    this.scene = scene;
    const atlas = getFxAtlas();
    this.tier = quality.tier;
    this.setSeed(seed);
    this.alphaBatch = createBatch(scene, atlas, false, 512);
    this.addBatch = createBatch(scene, atlas, true, 256);
    for (let i = 0; i < 512; i++) this.alphaPool.push(makeParticle());
    for (let i = 0; i < 256; i++) this.addPool.push(makeParticle());
  }

  setTier(tier: DuelQualityTier): void {
    if (tier !== 'high' && tier !== 'medium' && tier !== 'low') tier = 'high';
    this.tier = tier;
  }

  setSoftDepth(
    enabled: boolean,
    depth: THREE.Texture | null,
    width: number,
    height: number,
    near: number,
    far: number,
  ): void {
    const on = !!enabled && depth !== null;
    const w = Number.isFinite(width) && width > 0 ? Math.max(1, Math.floor(width)) : 1;
    const h = Number.isFinite(height) && height > 0 ? Math.max(1, Math.floor(height)) : 1;
    const cam = sanitizeSoftCamera(near, far);
    for (const batch of [this.alphaBatch, this.addBatch]) {
      const u = batch.material.uniforms;
      u.uSoftEnabled.value = on ? 1 : 0;
      u.uDepth.value = on ? depth : null;
      u.uResolution.value.set(w, h);
      u.uCameraNear.value = cam.near;
      u.uCameraFar.value = cam.far;
      batch.material.depthTest = !on;
      batch.mesh.layers.set(on ? SOFT_FX_LAYER : 0);
    }
  }

  getTier(): DuelQualityTier {
    return this.tier;
  }

  setSeed(seed: number): void {
    const s = Number.isFinite(seed) ? seed >>> 0 : 1;
    this.rand = mulberry32((s ^ FX_RNG_SALT) >>> 0);
  }

  getFxCounts(): { alpha: number; add: number; pending: number } {
    return { alpha: this.alphaCount, add: this.addCount, pending: this.pending.length };
  }

  setWind(x: number, z: number): void {
    this.windX = x;
    this.windZ = z;
  }

  reset(): void {
    this.alphaCount = 0;
    this.addCount = 0;
    this.pending.length = 0;
    this.alphaBatch.geometry.instanceCount = 0;
    this.addBatch.geometry.instanceCount = 0;
    this.alphaBatch.mesh.visible = false;
    this.addBatch.mesh.visible = false;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.reset();
    for (const batch of [this.alphaBatch, this.addBatch]) {
      this.scene.remove(batch.mesh);
      batch.geometry.dispose();
      batch.material.dispose();
    }
  }

  private countN(n: number): number {
    const scale = qualityFxScale(this.tier);
    return scale >= 1 ? n : Math.max(1, Math.round(n * scale));
  }

  private spawnAdd(
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    life: number, tile: number,
    s0x: number, s0y: number, s1x: number, s1y: number,
    r: number, g: number, b: number, a: number,
    grav = 0, drag = 0, wind = 0, rot = this.rand() * Math.PI * 2, rotV = 0,
  ): void {
    if (this.addCount >= this.addPool.length) return;
    const p = this.addPool[this.addCount++];
    p.x = x; p.y = y; p.z = z;
    p.vx = vx; p.vy = vy; p.vz = vz;
    p.age = 0; p.life = life;
    p.s0x = s0x; p.s0y = s0y; p.s1x = s1x; p.s1y = s1y;
    p.rot = rot; p.rotV = rotV; p.tile = tile;
    p.r = r; p.g = g; p.b = b; p.a = a;
    p.drag = drag; p.grav = grav; p.wind = wind; p.water = false; p.fadeIn = 0.06;
  }

  private spawnAlpha(
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    life: number, tile: number,
    s0x: number, s0y: number, s1x: number, s1y: number,
    r: number, g: number, b: number, a: number,
    grav = 0, drag = 0, wind = 0, rot = this.rand() * Math.PI * 2, rotV = 0,
    water = false, fadeIn = 0.08,
  ): void {
    if (this.alphaCount >= this.alphaPool.length) return;
    const p = this.alphaPool[this.alphaCount++];
    p.x = x; p.y = y; p.z = z;
    p.vx = vx; p.vy = vy; p.vz = vz;
    p.age = 0; p.life = life;
    p.s0x = s0x; p.s0y = s0y; p.s1x = s1x; p.s1y = s1y;
    p.rot = rot; p.rotV = rotV; p.tile = tile;
    p.r = r; p.g = g; p.b = b; p.a = a;
    p.drag = drag; p.grav = grav; p.wind = wind; p.water = water; p.fadeIn = fadeIn;
  }

  /** Queue a 4-gun staggered broadside from a ship's side. */
  broadside(x: number, y: number, z: number, yaw: number, side: 1 | -1, owner: 'player' | 'enemy', double = false): void {
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const lx = Math.cos(yaw) * side;
    const lz = -Math.sin(yaw) * side;
    const offsets = [-5.25, -1.75, 1.75, 5.25];
    for (let g = 0; g < 4; g++) {
      const off = offsets[g];
      this.pending.push({
        delay: g * 0.032,
        x: x + lx * 5.1 + fx * off,
        y: y + 1.45,
        z: z + lz * 5.1 + fz * off,
        lx,
        lz,
        owner,
        double,
      });
    }
  }

  private fireMuzzle(m: PendingMuzzle): void {
    const { x, y, z, lx, lz } = m;
    const pwr = m.owner === 'player' ? 1 : 0.8;
    const heavy = m.double;
    // Bright core + star.
    this.spawnAdd(
      x + lx * 0.4, y, z + lz * 0.4,
      lx * 2, 0.4, lz * 2,
      heavy ? 0.14 : 0.10, TILE_GLOW,
      heavy ? 1.9 : 1.6, heavy ? 1.9 : 1.6,
      (heavy ? 5.0 : 4.4) * pwr, (heavy ? 5.0 : 4.4) * pwr,
      heavy ? 4.0 : 3.2, heavy ? 2.3 : 1.8, heavy ? 0.85 : 0.7, 0.9,
      0, 0, 0, this.rand() * 6.28, 2,
    );
    this.spawnAdd(
      x + lx * (heavy ? 1.1 : 0.8), y, z + lz * (heavy ? 1.1 : 0.8),
      lx * (heavy ? 6 : 4), 0.6, lz * (heavy ? 6 : 4),
      heavy ? 0.13 : 0.09, TILE_STAR,
      (heavy ? 2.2 : 1.8) * pwr, (heavy ? 2.2 : 1.8) * pwr,
      (heavy ? 7.4 : 6.0) * pwr, (heavy ? 7.4 : 6.0) * pwr,
      heavy ? 4.4 : 3.8, heavy ? 2.9 : 2.5, heavy ? 1.35 : 1.1, 0.95,
      0, 0, 0, this.rand() * 6.28, 3,
    );
    if (heavy) {
      // Second wider star layer for the double shot.
      this.spawnAdd(
        x + lx * 0.9, y, z + lz * 0.9,
        lx * 5, 0.5, lz * 5,
        0.11, TILE_STAR,
        1.5 * pwr, 1.5 * pwr, 9.0 * pwr, 9.0 * pwr,
        4.0, 2.6, 1.2, 0.75,
        0, 0, 0, this.rand() * 6.28, 4,
      );
    }
    // Embers.
    const embers = this.countN(heavy ? 9 : 5);
    for (let i = 0; i < embers; i++) {
      const spread = (this.rand() - 0.5) * (heavy ? 28 : 22);
      const tx = -lz;
      const tz = lx;
      const sp = (heavy ? 12 : 10) + this.rand() * (heavy ? 18 : 14);
      this.spawnAdd(
        x + lx * 1.0, y, z + lz * 1.0,
        lx * sp + tx * spread * 0.35, 2 + this.rand() * (heavy ? 8 : 6), lz * sp + tz * spread * 0.35,
        (heavy ? 0.55 : 0.45) + this.rand() * (heavy ? 0.75 : 0.6), TILE_SPARK,
        0.28, 0.8, 0.1, 0.32,
        heavy ? 3.6 : 3.2, 1.6, 0.45, 0.9,
        8, 1.2, 0,
      );
    }
    // Powder smoke puffs drifting outboard.
    const puffs = this.countN(heavy ? 4 : 2);
    for (let i = 0; i < puffs; i++) {
      const tx = -lz;
      const tz = lx;
      const lat = (this.rand() - 0.5) * (heavy ? 3.4 : 2.4);
      const out = (heavy ? 11 : 9) + this.rand() * (heavy ? 8 : 6);
      const push = heavy ? 1.4 : 1.2;
      this.spawnAlpha(
        x + lx * (push + this.rand() * 1.4) + tx * lat,
        y + (this.rand() - 0.3) * 0.8,
        z + lz * (push + this.rand() * 1.4) + tz * lat,
        lx * out + tx * (this.rand() - 0.5) * 4,
        1.0 + this.rand() * 1.6,
        lz * out + tz * (this.rand() - 0.5) * 4,
        2.1 + this.rand() * 1.2, TILE_SMOKE,
        heavy ? 1.6 : 1.4, heavy ? 1.6 : 1.4,
        (heavy ? 6.0 : 5.2) + this.rand() * (heavy ? 2.6 : 2.0),
        (heavy ? 6.0 : 5.2) + this.rand() * (heavy ? 2.6 : 2.0),
        0.30, 0.34, 0.38, (heavy ? 0.42 : 0.36) * pwr,
        0, 1.8, 0.55,
        this.rand() * 6.28, (this.rand() - 0.5) * 0.5,
        false, 0.12,
      );
    }
  }

  woodHit(x: number, y: number, z: number, nx: number, nz: number, rake = false): void {
    this.spawnAdd(
      x, y, z, nx * 2, 1, nz * 2,
      rake ? 0.2 : 0.13, TILE_GLOW,
      rake ? 1.3 : 0.7, rake ? 1.3 : 0.7,
      rake ? 5.2 : 3.0, rake ? 5.2 : 3.0,
      rake ? 4.4 : 3.2, rake ? 3.0 : 2.0, rake ? 1.1 : 0.9, 0.95,
      0, 0, 0, this.rand() * 6.28, 2,
    );
    const sparks = this.countN(rake ? 14 : 7);
    for (let i = 0; i < sparks; i++) {
      const tx = -nz;
      const tz = nx;
      const sp = (rake ? 8 : 6) + this.rand() * (rake ? 16 : 12);
      const side = (this.rand() - 0.5) * (rake ? 14 : 10);
      this.spawnAdd(
        x, y, z,
        nx * sp + tx * side, 2 + this.rand() * (rake ? 10 : 8), nz * sp + tz * side,
        (rake ? 0.45 : 0.35) + this.rand() * (rake ? 0.55 : 0.45), TILE_SPARK,
        rake ? 0.34 : 0.26, rake ? 0.9 : 0.75, rake ? 0.12 : 0.08, rake ? 0.26 : 0.22,
        rake ? 4.6 : 3.4, rake ? 2.9 : 1.9, rake ? 1.0 : 0.55, 0.95,
        13, 0.8, 0,
      );
    }
    const chips = this.countN(rake ? 10 : 5);
    for (let i = 0; i < chips; i++) {
      const sp = (rake ? 5 : 3) + this.rand() * (rake ? 11 : 8);
      const tx = -nz;
      const tz = nx;
      const side = (this.rand() - 0.5) * (rake ? 11 : 8);
      this.spawnAlpha(
        x, y, z,
        nx * sp + tx * side, 3 + this.rand() * (rake ? 9 : 7), nz * sp + tz * side,
        (rake ? 0.9 : 0.8) + this.rand() * (rake ? 0.8 : 0.7), TILE_SPLINTER,
        rake ? 0.85 : 0.75, rake ? 0.24 : 0.2, rake ? 0.6 : 0.5, rake ? 0.18 : 0.14,
        0.46, 0.31, 0.19, 0.95,
        15, 0.4, 0,
        this.rand() * 6.28, (this.rand() - 0.5) * (rake ? 17 : 14),
        false, 0.02,
      );
    }
    const dust = this.countN(rake ? 4 : 2);
    for (let i = 0; i < dust; i++) {
      const push = rake ? 1.6 : 1;
      const spread = rake ? 1.8 : 1.2;
      this.spawnAlpha(
        x + nx * 0.4, y + 0.2, z + nz * 0.4,
        nx * (1 + this.rand() * 2) * push, 0.5 + this.rand() * spread, nz * (1 + this.rand() * 2) * push,
        0.8 + this.rand() * 0.5, TILE_SMOKE,
        rake ? 1.0 : 0.8, rake ? 1.0 : 0.8, rake ? 3.4 : 2.6, rake ? 3.4 : 2.6,
        rake ? 0.5 : 0.42, rake ? 0.42 : 0.37, rake ? 0.32 : 0.32, 0.32,
        0, 1.5, 0.4,
        this.rand() * 6.28, 0,
        false, 0.1,
      );
    }
  }

  /** Rock/reef impact: stone chips, dust, sparks, and a small splash when low over the sea. */
  reefHit(x: number, y: number, z: number, scale = 1): void {
    const s = Math.max(0.25, Math.min(scale, 2.5));
    // Gray/tan stone chips.
    const chips = this.countN(Math.round(11 * s));
    for (let i = 0; i < chips; i++) {
      const a = this.rand() * Math.PI * 2;
      const sp = (2.5 + this.rand() * 6.5) * (0.7 + 0.3 * s);
      const sz = (0.65 + this.rand() * 0.55) * s;
      const tan = this.rand() < 0.55;
      this.spawnAlpha(
        x + (this.rand() - 0.5) * 0.9 * s, y + (this.rand() - 0.5) * 0.6 * s, z + (this.rand() - 0.5) * 0.9 * s,
        Math.cos(a) * sp, 3 + this.rand() * (4 + 3 * s), Math.sin(a) * sp,
        1.1 + this.rand() * 1.1, TILE_SPLINTER,
        0.7 * sz, 0.2 * sz, 0.95 * sz, 0.24 * sz,
        tan ? 0.58 : 0.46, tan ? 0.47 : 0.48, tan ? 0.34 : 0.52, 0.95,
        15, 0.3, 0.1,
        this.rand() * 6.28, (this.rand() - 0.5) * 10,
        false, 0.02,
      );
    }
    // Sandy dust with darker smoke mixed in.
    const dust = this.countN(Math.round(5 * s));
    for (let i = 0; i < dust; i++) {
      const a = this.rand() * Math.PI * 2;
      const rr = this.rand() * 1.2 * s;
      const sz = (0.85 + this.rand() * 0.45) * s;
      const dark = i % 3 === 2;
      this.spawnAlpha(
        x + Math.cos(a) * rr, y + 0.2 + this.rand() * 0.9 * s, z + Math.sin(a) * rr,
        Math.cos(a) * (0.8 + this.rand() * 2.2 * s), 0.9 + this.rand() * 1.8, Math.sin(a) * (0.8 + this.rand() * 2.2 * s),
        1.1 + this.rand() * 1.0, TILE_SMOKE,
        sz, sz, sz * 4.0, sz * 4.0,
        dark ? 0.24 : 0.55, dark ? 0.24 : 0.49, dark ? 0.23 : 0.4, dark ? 0.34 : 0.32,
        0, 1.2, 0.5,
        this.rand() * 6.28, (this.rand() - 0.5) * 0.4,
        false, 0.12,
      );
    }
    // A few warm sparks/glints off the stone.
    const sparks = this.countN(Math.round(4 * s));
    for (let i = 0; i < sparks; i++) {
      const a = this.rand() * Math.PI * 2;
      const sp = (7 + this.rand() * 10) * (0.75 + 0.25 * s);
      this.spawnAdd(
        x, y + 0.25, z,
        Math.cos(a) * sp, 2 + this.rand() * 7, Math.sin(a) * sp,
        0.3 + this.rand() * 0.35, TILE_SPARK,
        0.24 * s, 0.7 * s, 0.08 * s, 0.22 * s,
        3.0, 2.4, 1.4, 0.9,
        11, 0.5, 0,
      );
    }
    // Mean sea level is y=0; swell stays within a few metres.
    if (y < 3.5) {
      this.spawnAlpha(
        x, y + 0.15, z, 0, 0, 0,
        0.8 + 0.1 * s, TILE_RING,
        1.2 * s, 1.2 * s, 5.2 * s, 5.2 * s,
        0.7, 0.8, 0.86, 0.56,
        0, 0, 0, 0, 0,
        false, 0.05,
      );
      this.spawnAlpha(
        x, y + 1.1 * s, z, 0, 1.1, 0,
        0.62 + 0.1 * s, TILE_SPLASH,
        0.9 * s, 0.8 * s, 2.8 * s, 5.2 * s,
        0.66, 0.77, 0.83, 0.68,
        -4, 0.5, 0,
        0, 0, false, 0.06,
      );
    }
  }

  /** Big Cinder detonation: flash, fireball, dark smoke, sparks/splinters, and a foam ring at `y`. */
  explosion(x: number, y: number, z: number, radius = 35): void {
    const s = Math.max(0.35, Math.min(radius / 35, 3));
    // Flash core + star.
    this.spawnAdd(
      x, y + 2 * s, z, 0, 0.5, 0,
      0.22 + 0.08 * s, TILE_GLOW,
      2.2 * s, 2.2 * s, 14 * s, 14 * s,
      3.6, 2.3, 0.9, 0.95,
      0, 0, 0, this.rand() * 6.28, 2,
    );
    this.spawnAdd(
      x, y + 2 * s, z, 0, 0.3, 0,
      0.16 + 0.06 * s, TILE_STAR,
      1.6 * s, 1.6 * s, 11 * s, 11 * s,
      4.2, 2.7, 1.0, 0.9,
      0, 0, 0, this.rand() * 6.28, 3,
    );
    // Staggered fireball flames around the blast point.
    const flames = this.countN(Math.round(10 + 4 * s));
    for (let i = 0; i < flames; i++) {
      const a = this.rand() * Math.PI * 2;
      const rr = this.rand() * radius * 0.28;
      const fs = 0.7 + this.rand() * 0.6;
      this.spawnAdd(
        x + Math.cos(a) * rr, y + 1 + this.rand() * radius * 0.18, z + Math.sin(a) * rr,
        Math.cos(a) * (2 + this.rand() * 3 * s), 3 + this.rand() * 5 * s, Math.sin(a) * (2 + this.rand() * 3 * s),
        0.45 + this.rand() * 0.45, TILE_FLAME,
        1.4 * s * fs, 1.4 * s * fs, 3.2 * s * fs, 5.0 * s * fs,
        3.4, 1.4 + this.rand() * 0.3, 0.3, 0.9,
        0, 0.7, 0.3,
        this.rand() * 6.28, (this.rand() - 0.5) * 1.5,
      );
    }
    // Heavy dark smoke puffs.
    const puffs = this.countN(Math.round(7 + 3 * s));
    for (let i = 0; i < puffs; i++) {
      const a = this.rand() * Math.PI * 2;
      const rr = this.rand() * radius * 0.3;
      const psz = 2.0 * s * (0.8 + this.rand() * 0.5);
      this.spawnAlpha(
        x + Math.cos(a) * rr, y + 1.5 + this.rand() * 3 * s, z + Math.sin(a) * rr,
        Math.cos(a) * (1 + this.rand() * 2 * s), 2 + this.rand() * 3 * s, Math.sin(a) * (1 + this.rand() * 2 * s),
        2.0 + this.rand() * 1.2, TILE_SMOKE,
        psz, psz, psz * 3.8, psz * 3.8,
        0.16, 0.14, 0.13, 0.42,
        0, 0.7, 0.6,
        this.rand() * 6.28, (this.rand() - 0.5) * 0.4,
        false, 0.12,
      );
    }
    // Radial sparks.
    const sparks = this.countN(Math.round(10 + 6 * s));
    for (let i = 0; i < sparks; i++) {
      const a = this.rand() * Math.PI * 2;
      const sp = (8 + this.rand() * 14) * s;
      this.spawnAdd(
        x + Math.cos(a) * radius * 0.08, y + 0.5, z + Math.sin(a) * radius * 0.08,
        Math.cos(a) * sp, (3 + this.rand() * 12) * s, Math.sin(a) * sp,
        0.45 + this.rand() * 0.55, TILE_SPARK,
        0.28 * s, 0.8 * s, 0.12 * s, 0.25 * s,
        3.6, 2.0, 0.6, 0.9,
        9, 0.6, 0,
      );
    }
    // Splinter burst.
    this.plankBurst(x, y, z, Math.round(10 + 6 * s));
    // Water/foam ring at the provided sea-level y.
    const ring = Math.max(0.6, s);
    this.spawnAlpha(
      x, y + 0.15, z, 0, 0, 0,
      0.9 + 0.2 * s, TILE_RING,
      2.5 * ring, 2.5 * ring, 11 * ring + 4, 11 * ring + 4,
      0.72, 0.82, 0.88, 0.65,
      0, 0, 0, 0, 0,
      false, 0.04,
    );
    this.spawnAlpha(
      x, y + 1.5 * s, z, 0, 2, 0,
      0.9, TILE_SPLASH,
      1.5 * s, 1.5 * s, 5 * s, 8 * s,
      0.66, 0.76, 0.82, 0.62,
      -4, 0.6, 0,
      0, 0, false, 0.06,
    );
    const mists = this.countN(2 + Math.round(s));
    for (let i = 0; i < mists; i++) {
      const a = this.rand() * Math.PI * 2;
      const rr = radius * 0.22 * this.rand();
      this.spawnAlpha(
        x + Math.cos(a) * rr, y + 0.8, z + Math.sin(a) * rr,
        (this.rand() - 0.5) * 2, 1.6 + this.rand() * 1.8, (this.rand() - 0.5) * 2,
        1.6 + this.rand() * 0.8, TILE_SMOKE,
        1.8 * ring, 1.8 * ring, 6.0 * ring, 6.0 * ring,
        0.60, 0.69, 0.75, 0.22,
        0, 1.0, 0.5,
        this.rand() * 6.28, 0,
        false, 0.1,
      );
    }
  }

  /** Tall water column + expanding foam ring + droplets + mist. */
  waterSplash(x: number, y: number, z: number, scale = 1): void {
    const s = scale;
    this.spawnAlpha(
      x, y + 2.0 * s, z, 0, 2.2, 0,
      0.95, TILE_SPLASH,
      1.1 * s, 1.0 * s, 3.0 * s, 8.5 * s,
      0.66, 0.76, 0.82, 0.82,
      -4, 0.6, 0,
      0, 0, false, 0.06,
    );
    this.spawnAlpha(
      x, y + 0.2, z, 0, 0, 0,
      0.95, TILE_RING,
      1.4 * s, 1.4 * s, 7.5 * s, 7.5 * s,
      0.70, 0.80, 0.86, 0.55,
      0, 0, 0, 0, 0, false, 0.05,
    );
    const drops = this.countN(8);
    for (let i = 0; i < drops; i++) {
      const a = this.rand() * Math.PI * 2;
      const r = 2 + this.rand() * 6;
      this.spawnAdd(
        x, y + 0.4, z,
        Math.cos(a) * r, 6 + this.rand() * 7 * s, Math.sin(a) * r,
        0.5 + this.rand() * 0.45, TILE_SPARK,
        0.28 * s, 0.85 * s, 0.1 * s, 0.3 * s,
        1.3, 1.7, 2.1, 0.9,
        14, 0.3, 0,
      );
    }
    const mists = this.countN(2);
    for (let i = 0; i < mists; i++) {
      this.spawnAlpha(
        x + (this.rand() - 0.5) * 2 * s, y + 0.8, z + (this.rand() - 0.5) * 2 * s,
        (this.rand() - 0.5) * 2, 0.8 + this.rand(), (this.rand() - 0.5) * 2,
        1.0 + this.rand() * 0.6, TILE_SMOKE,
        1.6 * s, 1.6 * s, 5.2 * s, 5.2 * s,
        0.60, 0.69, 0.75, 0.22,
        0, 1.0, 0.5,
        this.rand() * 6.28, 0,
        false, 0.1,
      );
    }
  }

  /** Blue-white lightning strike on the sea: flash, sparks, splash/ring, and rising steam. */
  lightningStrike(x: number, y: number, z: number, radius = 12): void {
    const s = Math.max(0.55, Math.min(radius / 12, 2));
    // White-hot core and star flash just above the impact.
    this.spawnAdd(
      x, y + 0.7 * s, z, 0, 0.6, 0,
      0.2 + 0.06 * s, TILE_GLOW,
      2.4 * s, 2.4 * s, 13 * s, 13 * s,
      2.4, 3.6, 4.8, 0.95,
      0, 0, 0, this.rand() * 6.28, 2,
    );
    this.spawnAdd(
      x, y + 1.1 * s, z, 0, 0.3, 0,
      0.17 + 0.05 * s, TILE_STAR,
      1.8 * s, 1.8 * s, 11 * s, 11 * s,
      3.2, 4.4, 5.5, 0.95,
      0, 0, 0, this.rand() * 6.28, 3,
    );
    // Fast radial white-cyan spark fan.
    const sparks = this.countN(Math.round(12 + 8 * s));
    for (let i = 0; i < sparks; i++) {
      const a = this.rand() * Math.PI * 2;
      const sp = (10 + this.rand() * 16) * s;
      this.spawnAdd(
        x + Math.cos(a) * 0.4 * s, y + 0.4 + this.rand() * 0.6 * s, z + Math.sin(a) * 0.4 * s,
        Math.cos(a) * sp, 2 + this.rand() * 9 * s, Math.sin(a) * sp,
        0.35 + this.rand() * 0.4, TILE_SPARK,
        0.3 * s, 0.9 * s, 0.1 * s, 0.28 * s,
        2.5, 3.6, 4.4, 0.95,
        8, 0.6, 0,
      );
    }
    // Electric shock ring.
    this.spawnAdd(
      x, y + 0.15, z, 0, 0, 0,
      0.34 + 0.06 * s, TILE_RING,
      1.8 * s, 1.8 * s, (9.5 + 2.5 * s) * s, (9.5 + 2.5 * s) * s,
      1.7, 2.7, 3.6, 0.65,
      0, 0, 0, 0, 0,
    );
    // Foam ring and short water column.
    this.spawnAlpha(
      x, y + 0.15, z, 0, 0, 0,
      0.85 + 0.15 * s, TILE_RING,
      1.8 * s, 1.8 * s, 10 * s, 10 * s,
      0.68, 0.8, 0.88, 0.64,
      0, 0, 0, 0, 0,
      false, 0.04,
    );
    this.spawnAlpha(
      x, y + 1.6 * s, z, 0, 1.6, 0,
      0.72 + 0.1 * s, TILE_SPLASH,
      1.2 * s, 1.0 * s, 4.0 * s, 7.0 * s,
      0.66, 0.78, 0.85, 0.8,
      -4, 0.5, 0,
      0, 0, false, 0.05,
    );
    // Pale steam/mist rising off the strike.
    const steam = this.countN(Math.round(5 + 3 * s));
    for (let i = 0; i < steam; i++) {
      const a = this.rand() * Math.PI * 2;
      const rr = this.rand() * 2.4 * s;
      const sz = (1.1 + this.rand() * 0.5) * s;
      this.spawnAlpha(
        x + Math.cos(a) * rr, y + 0.6 + this.rand() * 1.0 * s, z + Math.sin(a) * rr,
        Math.cos(a) * (0.5 + this.rand()), 1.7 + this.rand() * 2.0, Math.sin(a) * (0.5 + this.rand()),
        1.2 + this.rand() * 0.8, TILE_SMOKE,
        sz, sz, sz * 4.2, sz * 4.2,
        0.66, 0.78, 0.86, 0.3,
        0, 0.9, 0.5,
        this.rand() * 6.28, (this.rand() - 0.5) * 0.35,
        false, 0.12,
      );
    }
    // A few dark smoke puffs mixed into the steam.
    const dark = this.countN(Math.round(2 + s));
    for (let i = 0; i < dark; i++) {
      const a = this.rand() * Math.PI * 2;
      const rr = this.rand() * 2.0 * s;
      const sz = (0.9 + this.rand() * 0.4) * s;
      this.spawnAlpha(
        x + Math.cos(a) * rr, y + 0.8 + this.rand() * 1.2 * s, z + Math.sin(a) * rr,
        Math.cos(a) * (0.4 + this.rand() * 0.8), 1.4 + this.rand() * 1.6, Math.sin(a) * (0.4 + this.rand() * 0.8),
        1.5 + this.rand() * 0.9, TILE_SMOKE,
        sz, sz, sz * 4.6, sz * 4.6,
        0.17, 0.19, 0.22, 0.34,
        0, 0.85, 0.55,
        this.rand() * 6.28, (this.rand() - 0.5) * 0.3,
        false, 0.14,
      );
    }
  }

  /** Foam patch riding the wave surface. */
  foam(x: number, y: number, z: number, size: number, life: number, alpha: number, driftX = 0, driftZ = 0): void {
    this.spawnAlpha(
      x, y, z, driftX, 0, driftZ,
      life, TILE_SMOKE,
      0.7 * size, 0.7 * size, 2.0 * size, 2.0 * size,
      0.74, 0.83, 0.88, alpha,
      0, 0.2, 0.15,
      this.rand() * 6.28, (this.rand() - 0.5) * 0.4,
      true, 0.1,
    );
  }

  /** Tiny glowing tracer bead left behind a shell. */
  shellTrail(x: number, y: number, z: number): void {
    this.spawnAdd(
      x, y, z, 0, 0.1, 0,
      0.22, TILE_GLOW,
      0.55, 0.55, 0.12, 0.12,
      2.6, 1.7, 0.7, 0.55,
      0, 0, 0,
    );
  }

  /** Small bow spray burst. */
  spray(x: number, y: number, z: number, dx: number, dz: number, strength: number): void {
    const n = this.countN(3);
    for (let i = 0; i < n; i++) {
      const side = (this.rand() - 0.5) * 4;
      const tx = -dz;
      const tz = dx;
      this.spawnAdd(
        x, y, z,
        dx * (2 + this.rand() * 3 * strength) + tx * side,
        2.5 + this.rand() * 3.5 * strength,
        dz * (2 + this.rand() * 3 * strength) + tz * side,
        0.45 + this.rand() * 0.4, TILE_SPARK,
        0.25, 0.6, 0.1, 0.25,
        1.0, 1.35, 1.65, 0.75,
        10, 0.5, 0,
      );
    }
  }

  smokePuff(x: number, y: number, z: number, dark: number, size = 1): void {
    this.spawnAlpha(
      x + (this.rand() - 0.5) * 1.6, y, z + (this.rand() - 0.5) * 1.6,
      (this.rand() - 0.5) * 1.2, 2.6 + this.rand() * 2.2, (this.rand() - 0.5) * 1.2,
      2.2 + this.rand() * 1.4, TILE_SMOKE,
      1.0 * size, 1.0 * size, 4.6 * size, 4.6 * size,
      dark, dark * 1.08, dark * 1.16, 0.34,
      0, 0.7, 0.7,
      this.rand() * 6.28, (this.rand() - 0.5) * 0.3,
      false, 0.15,
    );
  }

  flame(x: number, y: number, z: number, scale = 1): void {
    this.spawnAdd(
      x + (this.rand() - 0.5) * 0.8 * scale, y, z + (this.rand() - 0.5) * 0.8 * scale,
      (this.rand() - 0.5) * 1.2, 1.4 + this.rand() * 1.8, (this.rand() - 0.5) * 1.2,
      0.35 + this.rand() * 0.3, TILE_FLAME,
      0.9 * scale, 1.2 * scale, 1.3 * scale, 2.0 * scale,
      3.4, 1.45, 0.32, 0.85,
      0, 0.8, 0.3,
      this.rand() * 0.6 - 0.3, (this.rand() - 0.5) * 1.5,
    );
  }

  plankBurst(x: number, y: number, z: number, count: number): void {
    const n = this.countN(count);
    for (let i = 0; i < n; i++) {
      const a = this.rand() * Math.PI * 2;
      const sp = 3 + this.rand() * 7;
      this.spawnAlpha(
        x + (this.rand() - 0.5) * 4, y + 0.3, z + (this.rand() - 0.5) * 4,
        Math.cos(a) * sp, 4 + this.rand() * 7, Math.sin(a) * sp,
        1.4 + this.rand() * 1.2, TILE_SPLINTER,
        1.0, 0.28, 0.7, 0.18,
        0.42, 0.29, 0.18, 0.95,
        13, 0.3, 0.2,
        this.rand() * 6.28, (this.rand() - 0.5) * 9,
        false, 0.02,
      );
    }
  }

  update(dt: number, _time: number, waterY?: (x: number, z: number) => number): void {
    // Staggered muzzle queue.
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const m = this.pending[i];
      m.delay -= dt;
      if (m.delay <= 0) {
        this.fireMuzzle(m);
        this.pending.splice(i, 1);
      }
    }
    this.stepPool(this.alphaPool, this.alphaCount, this.alphaBatch, dt, waterY);
    this.alphaCount = this.countAfterStep;
    this.stepPool(this.addPool, this.addCount, this.addBatch, dt, waterY);
    this.addCount = this.countAfterStep;
  }

  private countAfterStep = 0;

  private stepPool(pool: Particle[], count: number, batch: Batch, dt: number, waterY?: (x: number, z: number) => number): void {
    let i = 0;
    while (i < count) {
      const p = pool[i];
      p.age += dt;
      if (p.age >= p.life) {
        count--;
        pool[i] = pool[count];
        pool[count] = p;
        continue;
      }
      if (p.drag > 0) {
        const k = Math.exp(-p.drag * dt);
        p.vx *= k;
        p.vy *= k;
        p.vz *= k;
      }
      p.vy -= p.grav * dt;
      p.x += (p.vx + this.windX * p.wind) * dt;
      p.y += p.vy * dt;
      p.z += (p.vz + this.windZ * p.wind) * dt;
      p.rot += p.rotV * dt;
      if (p.water && waterY) p.y = waterY(p.x, p.z) + 0.06;
      i++;
    }
    this.countAfterStep = count;
    if (count === 0) {
      batch.geometry.instanceCount = 0;
      batch.mesh.visible = false;
      return;
    }
    batch.mesh.visible = true;
    for (let n = 0; n < count; n++) {
      const p = pool[n];
      const t = p.age / p.life;
      const o3 = n * 3;
      const o2 = n * 2;
      const o4 = n * 4;
      batch.center[o3] = p.x;
      batch.center[o3 + 1] = p.y;
      batch.center[o3 + 2] = p.z;
      batch.size[o2] = p.s0x + (p.s1x - p.s0x) * t;
      batch.size[o2 + 1] = p.s0y + (p.s1y - p.s0y) * t;
      batch.rot[n] = p.rot;
      batch.tile[n] = p.tile;
      const fadeIn = Math.min(1, t / Math.max(0.001, p.fadeIn));
      const fadeOut = 1 - Math.pow(t, 1.6);
      const alpha = p.a * fadeIn * fadeOut;
      batch.color[o4] = p.r;
      batch.color[o4 + 1] = p.g;
      batch.color[o4 + 2] = p.b;
      batch.color[o4 + 3] = alpha;
    }
    batch.attrs.center.needsUpdate = true;
    batch.attrs.size.needsUpdate = true;
    batch.attrs.rot.needsUpdate = true;
    batch.attrs.tile.needsUpdate = true;
    batch.attrs.color.needsUpdate = true;
    batch.geometry.instanceCount = count;
  }
}

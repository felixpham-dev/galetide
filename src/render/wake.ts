import * as THREE from 'three';
import type { DuelQualityTier } from '../sim/duelSettings.ts';
import type { ShipState } from '../sim/duel.ts';
import { sampleWave, type WaveSet } from '../sim/waves.ts';
import {
  WAKE_LIFT,
  WAKE_LOD,
  WAKE_SPEED_MIN,
  WAKE_STERN_OFFSET,
  WakeHistory,
  crestFactor,
  wakeAlpha,
  wakeAliveFactor,
  wakeHalfWidth,
  wakeStrength,
} from '../sim/wake.ts';

const MAX_ROWS = WAKE_LOD.high.maxSamples + 1;
const MAX_VERTS = MAX_ROWS * 2;
const MAX_INDEX = (MAX_ROWS - 1) * 6;

type WakeShip = Pick<ShipState, 'x' | 'z' | 'yaw' | 'speed' | 'dead' | 'sinkT'>;

const vertexShader = /* glsl */ `
attribute vec2 aFoam;
attribute float aAlpha;
varying float vAcross;
varying float vAlpha;
varying float vDist;
varying float vViewDist;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  vAcross = aFoam.y;
  vAlpha = aAlpha;
  vDist = aFoam.x;
  vViewDist = -mv.z;
}
`;

const fragmentShader = /* glsl */ `
uniform float uTime;
uniform float uSeed;
uniform float uOctaves;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform vec3 uFoamColor;
varying float vAcross;
varying float vAlpha;
varying float vDist;
varying float vViewDist;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

void main() {
  float edge = smoothstep(0.0, 0.28, 1.0 - abs(vAcross));
  float n = 1.0;
  if (uOctaves >= 0.5) {
    n = vnoise(vec2(vDist * 0.55 + uSeed * 13.1, vAcross * 1.9 + uTime * 0.18));
    if (uOctaves >= 1.5) {
      n = n * 0.65 + 0.35 * vnoise(vec2(vDist * 1.25 - uTime * 0.12, vAcross * 4.2 + uSeed * 7.7));
    }
    n = mix(0.68, 1.0, smoothstep(0.22, 0.78, n));
  }
  float alpha = clamp(vAlpha * edge * n, 0.0, 1.0);
  if (alpha < 0.01) discard;
  vec3 col = uFoamColor * (0.82 + 0.18 * n);
  float fog = 1.0 - exp(-uFogDensity * vViewDist);
  col = mix(col, uFogColor, fog * 0.55);
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function normalizeTier(tier: DuelQualityTier): DuelQualityTier {
  return tier === 'high' || tier === 'medium' || tier === 'low' ? tier : 'low';
}

function buildIndices(): Uint16Array {
  const index = new Uint16Array(MAX_INDEX);
  let o = 0;
  for (let i = 0; i < MAX_ROWS - 1; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    index[o++] = a;
    index[o++] = c;
    index[o++] = b;
    index[o++] = b;
    index[o++] = c;
    index[o++] = d;
  }
  return index;
}

export class WakeRibbon {
  private readonly history: WakeHistory;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly mesh: THREE.Mesh;
  private readonly uniforms: {
    uTime: { value: number };
    uSeed: { value: number };
    uOctaves: { value: number };
    uFogColor: { value: THREE.Color };
    uFogDensity: { value: number };
    uFoamColor: { value: THREE.Vector3 };
  };
  private readonly positions = new Float32Array(MAX_VERTS * 3);
  private readonly foam = new Float32Array(MAX_VERTS * 2);
  private readonly alphas = new Float32Array(MAX_VERTS);
  private readonly posAttr: THREE.BufferAttribute;
  private readonly foamAttr: THREE.BufferAttribute;
  private readonly alphaAttr: THREE.BufferAttribute;
  private readonly rowX = new Float32Array(MAX_ROWS);
  private readonly rowZ = new Float32Array(MAX_ROWS);
  private readonly rowT = new Float32Array(MAX_ROWS);
  private readonly rowStrength = new Float32Array(MAX_ROWS);
  private accum = 0;

  constructor(scene: THREE.Scene, tier: DuelQualityTier, seed = 1) {
    const t = normalizeTier(tier);
    this.history = new WakeHistory(t);
    this.posAttr = new THREE.BufferAttribute(this.positions, 3);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.foamAttr = new THREE.BufferAttribute(this.foam, 2);
    this.foamAttr.setUsage(THREE.DynamicDrawUsage);
    this.alphaAttr = new THREE.BufferAttribute(this.alphas, 1);
    this.alphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', this.posAttr);
    this.geometry.setAttribute('aFoam', this.foamAttr);
    this.geometry.setAttribute('aAlpha', this.alphaAttr);
    this.geometry.setIndex(new THREE.BufferAttribute(buildIndices(), 1));
    this.geometry.setDrawRange(0, 0);
    this.uniforms = {
      uTime: { value: 0 },
      uSeed: { value: (Number.isFinite(seed) ? Math.abs(seed) : 1) % 97 },
      uOctaves: { value: WAKE_LOD[t].noiseOctaves },
      uFogColor: { value: new THREE.Color(0x263b4b) },
      uFogDensity: { value: 0.0018 },
      uFoamColor: { value: new THREE.Vector3(0.78, 0.88, 0.93) },
    };
    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader,
      fragmentShader,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  setTier(tier: DuelQualityTier): void {
    const t = normalizeTier(tier);
    this.history.setTier(t);
    this.uniforms.uOctaves.value = WAKE_LOD[t].noiseOctaves;
  }

  reset(): void {
    this.history.reset();
    this.accum = 0;
    this.geometry.setDrawRange(0, 0);
    this.mesh.visible = false;
  }

  sampleCount(): number {
    return this.history.points.length;
  }

  isActive(): boolean {
    return this.mesh.visible;
  }

  update(
    dt: number,
    time: number,
    ampScale: number,
    waves: WaveSet,
    chop: number,
    ship: WakeShip,
  ): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
    const tNow = Number.isFinite(time) ? time : 0;
    const amp = Number.isFinite(ampScale) ? ampScale : 1;
    const chopValue = Number.isFinite(chop) ? chop : 0.05;
    this.uniforms.uTime.value = tNow;

    const aliveFactor = wakeAliveFactor(ship.dead, ship.sinkT);
    const moving =
      !ship.dead &&
      aliveFactor > 0 &&
      Number.isFinite(ship.speed) &&
      ship.speed > WAKE_SPEED_MIN;
    const strength = moving ? wakeStrength(ship.speed) : 0;
    const yaw = Number.isFinite(ship.yaw) ? ship.yaw : 0;
    const sx = Math.sin(yaw);
    const sz = Math.cos(yaw);
    const shipX = Number.isFinite(ship.x) ? ship.x : 0;
    const shipZ = Number.isFinite(ship.z) ? ship.z : 0;
    const sternX = shipX + sx * WAKE_STERN_OFFSET;
    const sternZ = shipZ + sz * WAKE_STERN_OFFSET;

    if (aliveFactor <= 0) {
      this.history.reset();
      this.accum = 0;
    } else {
      if (moving && safeDt > 0) {
        if (this.history.points.length === 0) {
          this.history.push(sternX, sternZ, tNow, strength);
          this.accum = 0;
        } else {
          this.accum = Math.min(this.accum + safeDt, this.history.interval);
          if (this.accum >= this.history.interval) {
            this.history.push(sternX, sternZ, tNow, strength);
            this.accum = 0;
          }
        }
      } else if (!moving) {
        this.accum = 0;
      }
      this.history.prune(tNow);
    }

    let rows = 0;
    if (aliveFactor > 0) {
      for (const p of this.history.points) {
        if (rows >= MAX_ROWS - 1) break;
        this.rowX[rows] = p.x;
        this.rowZ[rows] = p.z;
        this.rowT[rows] = p.t;
        this.rowStrength[rows] = p.strength;
        rows++;
      }
      if (moving && rows > 0 && rows < MAX_ROWS) {
        const last = rows - 1;
        const dx = sternX - this.rowX[last];
        const dz = sternZ - this.rowZ[last];
        if (tNow - this.rowT[last] > 1e-4 || Math.hypot(dx, dz) > 0.05) {
          this.rowX[rows] = sternX;
          this.rowZ[rows] = sternZ;
          this.rowT[rows] = tNow;
          this.rowStrength[rows] = strength;
          rows++;
        }
      }
    }

    if (rows < 2 || aliveFactor <= 0) {
      this.geometry.setDrawRange(0, 0);
      this.mesh.visible = false;
      return;
    }

    const maxAge = this.history.maxAge;
    let dist = 0;
    const fallbackNx = -sz;
    const fallbackNz = sx;
    for (let i = 0; i < rows; i++) {
      const px = this.rowX[i];
      const pz = this.rowZ[i];
      const age = Math.max(0, tNow - this.rowT[i]);
      const rowStrength = this.rowStrength[i];

      const prev = i > 0 ? i - 1 : i;
      const next = i < rows - 1 ? i + 1 : i;
      let tx = this.rowX[next] - this.rowX[prev];
      let tz = this.rowZ[next] - this.rowZ[prev];
      if (i === rows - 1 && rows > 1) {
        tx = this.rowX[i] - this.rowX[i - 1];
        tz = this.rowZ[i] - this.rowZ[i - 1];
      } else if (i === 0) {
        tx = this.rowX[1] - this.rowX[0];
        tz = this.rowZ[1] - this.rowZ[0];
      }
      const len = Math.hypot(tx, tz);
      const nx = len > 1e-4 ? -tz / len : fallbackNx;
      const nz = len > 1e-4 ? tx / len : fallbackNz;
      if (i > 0) dist += Math.hypot(px - this.rowX[i - 1], pz - this.rowZ[i - 1]);

      const sample = sampleWave(waves, px, pz, tNow, amp);
      const centerY = sample.y + WAKE_LIFT;
      const halfW = wakeHalfWidth(age, maxAge, rowStrength);
      const crest = crestFactor(sample, chopValue);
      const alpha = clamp(wakeAlpha(age, maxAge, rowStrength) * (0.85 + 0.3 * crest) * aliveFactor, 0, 0.85);
      const offX = nx * halfW;
      const offZ = nz * halfW;
      const ny = Math.max(0.25, sample.ny);
      const rawSlope = -(sample.nx * offX + sample.nz * offZ) / ny;
      const slope = Number.isFinite(rawSlope) && sample.ny > 0 ? clamp(rawSlope, -1.5, 1.5) : 0;

      const v0 = i * 2;
      const v1 = v0 + 1;
      const p0 = v0 * 3;
      const p1 = v1 * 3;
      this.positions[p0] = px - offX;
      this.positions[p0 + 1] = centerY - slope;
      this.positions[p0 + 2] = pz - offZ;
      this.positions[p1] = px + offX;
      this.positions[p1 + 1] = centerY + slope;
      this.positions[p1 + 2] = pz + offZ;
      const f0 = v0 * 2;
      const f1 = v1 * 2;
      this.foam[f0] = dist;
      this.foam[f0 + 1] = -1;
      this.foam[f1] = dist;
      this.foam[f1 + 1] = 1;
      this.alphas[v0] = alpha;
      this.alphas[v1] = alpha;
    }

    this.posAttr.needsUpdate = true;
    this.foamAttr.needsUpdate = true;
    this.alphaAttr.needsUpdate = true;
    this.geometry.setDrawRange(0, (rows - 1) * 6);
    this.mesh.visible = true;
  }

  dispose(): void {
    this.reset();
    this.mesh.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
  }
}

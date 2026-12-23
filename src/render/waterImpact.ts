import * as THREE from 'three';
import type { DuelQualityTier } from '../sim/duelSettings.ts';
import { sampleWave, type WaveSet } from '../sim/waves.ts';
import {
  IMPACT_CROWN_POOL,
  IMPACT_RING_POOL,
  crownEnvelope,
  impactLod,
  impactParams,
  pickRecycleSlot,
  reducedImpact,
  ringEnvelope,
  type ImpactKind,
  type ImpactParams,
} from '../sim/waterImpact.ts';

// Pooled splash crown + wave-conforming shockwave ring for large water impacts (V6).
// Scene layer 0, transparent depth-tested meshes: hidden by ocean/hull via hardware depth,
// drawn after default transparents (order 0) and before wake (10) / FX billboards (11/12).

const RING_LIFT = 0.12;
const FOAM_COLOR = new THREE.Color(0xb4c4c8);
const UP = new THREE.Vector3(0, 1, 0);

const crownVert = /* glsl */ `
attribute float aAngle;
uniform float uRise;
uniform float uRadiusScale;
uniform float uBaseRadius;
uniform float uHeight;
uniform float uLobes;
varying float vV;
varying vec3 vWorld;
varying vec3 vNormal;
varying float vViewDist;

void main() {
  float aV = position.y;
  vec2 dir = position.xz;
  float lobe = pow(abs(cos(aAngle * uLobes * 0.5)), 2.0);
  float r = uBaseRadius * uRadiusScale * (1.0 + 0.22 * lobe * aV + 0.16 * aV * aV);
  float heightY = uHeight * uRise * aV * (0.65 + 0.35 * lobe);
  float y = mix(-0.8, heightY, smoothstep(0.0, 0.35, aV));
  vec3 pos = vec3(dir.x * r, y, dir.y * r);
  vec4 wp = modelMatrix * vec4(pos, 1.0);
  vWorld = wp.xyz;
  vec4 mv = viewMatrix * wp;
  vViewDist = -mv.z;
  vec3 nLocal = vec3(dir.x, 0.25, dir.y);
  vNormal = normalize((modelMatrix * vec4(nLocal, 0.0)).xyz);
  vV = aV;
  gl_Position = projectionMatrix * mv;
}
`;

const crownFrag = /* glsl */ `
uniform float uTime;
uniform float uSeed;
uniform float uAlpha;
uniform float uFlash;
uniform float uFogDensity;
uniform vec3 uTint;
uniform vec3 uFoamColor;
uniform vec3 uFogColor;
varying float vV;
varying vec3 vWorld;
varying vec3 vNormal;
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
  vec3 viewDir = normalize(cameraPosition - vWorld);
  float fresnel = pow(1.0 - abs(dot(normalize(vNormal), viewDir)), 3.0);
  float lip = smoothstep(0.55, 1.0, vV);
  float n = 0.65 + 0.35 * vnoise(vec2(vWorld.x * 0.6 + vWorld.z * 0.6 + uSeed * 0.013, vWorld.y * 0.8 - uTime * 0.6));
  vec3 col = mix(uFoamColor * 0.8, uTint, 0.35 + 0.35 * lip) * (0.78 + 0.28 * n)
    + uTint * fresnel * 0.55 + uTint * uFlash * 0.25;
  float alpha = uAlpha * (0.42 + 0.38 * lip + 0.20 * fresnel) * (0.72 + 0.28 * n) * smoothstep(0.0, 0.2, vV);
  if (alpha < 0.01) discard;
  float fog = 1.0 - exp(-uFogDensity * vViewDist);
  col = mix(col, uFogColor, fog * 0.55);
  gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const ringVert = /* glsl */ `
attribute float aAngle;
attribute float aRadial;
varying float vRadial;
varying float vAngle;
varying vec3 vWorld;
varying float vViewDist;

void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  vec4 mv = viewMatrix * wp;
  vViewDist = -mv.z;
  vRadial = aRadial;
  vAngle = aAngle;
  gl_Position = projectionMatrix * mv;
}
`;

const ringFrag = /* glsl */ `
uniform float uTime;
uniform float uSeed;
uniform float uProgress;
uniform float uAlpha;
uniform float uFlash;
uniform float uFogDensity;
uniform vec3 uTint;
uniform vec3 uFoamColor;
uniform vec3 uFogColor;
varying float vRadial;
varying float vAngle;
varying vec3 vWorld;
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
  vec3 viewDir = normalize(cameraPosition - vWorld);
  float fresnel = pow(1.0 - abs(viewDir.y), 2.0);
  float band = smoothstep(0.0, 0.55, vRadial) * (1.0 - smoothstep(0.82, 1.0, vRadial));
  float ripple = 0.5 + 0.5 * sin(vRadial * 10.0 - uProgress * 16.0 + uSeed * 0.1);
  float n = 0.60 + 0.40 * vnoise(vec2(vWorld.x * 0.22 + uSeed * 0.013, vWorld.z * 0.22 - uTime * 0.35 + vAngle * 1.5));
  vec3 col = mix(uFoamColor, uTint, 0.30 + 0.25 * fresnel) * (0.78 + 0.22 * n)
    + uTint * (fresnel * 0.45 + uFlash * 0.22);
  float alpha = uAlpha * band * (0.55 + 0.45 * n) * (0.72 + 0.28 * ripple);
  if (alpha < 0.01) discard;
  float fog = 1.0 - exp(-uFogDensity * vViewDist);
  col = mix(col, uFogColor, fog * 0.55);
  gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

type CrownUniforms = {
  uTime: { value: number };
  uSeed: { value: number };
  uRise: { value: number };
  uRadiusScale: { value: number };
  uAlpha: { value: number };
  uBaseRadius: { value: number };
  uHeight: { value: number };
  uLobes: { value: number };
  uTint: { value: THREE.Vector3 };
  uFoamColor: { value: THREE.Color };
  uFogColor: { value: THREE.Color };
  uFogDensity: { value: number };
  uFlash: { value: number };
};

type RingUniforms = {
  uTime: { value: number };
  uSeed: { value: number };
  uProgress: { value: number };
  uAlpha: { value: number };
  uTint: { value: THREE.Vector3 };
  uFoamColor: { value: THREE.Color };
  uFogColor: { value: THREE.Color };
  uFogDensity: { value: number };
  uFlash: { value: number };
};

interface CrownSlot {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  uniforms: CrownUniforms;
  active: boolean;
  order: number;
  age: number;
  life: number;
  x: number;
  z: number;
  seed: number;
  params: ImpactParams;
}

interface RingSlot {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  uniforms: RingUniforms;
  geometry: THREE.BufferGeometry;
  posAttr: THREE.BufferAttribute;
  active: boolean;
  order: number;
  age: number;
  life: number;
  x: number;
  z: number;
  seed: number;
  params: ImpactParams;
}

function normalizeTier(tier: DuelQualityTier): DuelQualityTier {
  return tier === 'high' || tier === 'medium' || tier === 'low' ? tier : 'low';
}

function defaultParams(): ImpactParams {
  return impactParams('strike', 12);
}

function makeCrownMaterial(): { material: THREE.ShaderMaterial; uniforms: CrownUniforms } {
  const uniforms: CrownUniforms = {
    uTime: { value: 0 },
    uSeed: { value: 0 },
    uRise: { value: 0 },
    uRadiusScale: { value: 0.78 },
    uAlpha: { value: 0 },
    uBaseRadius: { value: 1 },
    uHeight: { value: 1 },
    uLobes: { value: 7 },
    uTint: { value: new THREE.Vector3(1, 1, 1) },
    uFoamColor: { value: FOAM_COLOR.clone() },
    uFogColor: { value: new THREE.Color(0x263b4b) },
    uFogDensity: { value: 0.0018 },
    uFlash: { value: 0 },
  };
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: crownVert,
    fragmentShader: crownFrag,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.NormalBlending,
    side: THREE.FrontSide,
    fog: false,
  });
  return { material, uniforms };
}

function makeRingMaterial(): { material: THREE.ShaderMaterial; uniforms: RingUniforms } {
  const uniforms: RingUniforms = {
    uTime: { value: 0 },
    uSeed: { value: 0 },
    uProgress: { value: 0 },
    uAlpha: { value: 0 },
    uTint: { value: new THREE.Vector3(1, 1, 1) },
    uFoamColor: { value: FOAM_COLOR.clone() },
    uFogColor: { value: new THREE.Color(0x263b4b) },
    uFogDensity: { value: 0.0018 },
    uFlash: { value: 0 },
  };
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: ringVert,
    fragmentShader: ringFrag,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.NormalBlending,
    side: THREE.FrontSide,
    fog: false,
  });
  return { material, uniforms };
}

export class WaterImpactSystem {
  private readonly scene: THREE.Scene;
  private tier: DuelQualityTier;
  private lod = impactLod('high');
  private crownGeometry: THREE.BufferGeometry;
  private readonly crowns: CrownSlot[] = [];
  private readonly rings: RingSlot[] = [];
  private readonly ringCos = new Float32Array(64);
  private readonly ringSin = new Float32Array(64);
  private readonly tmpNormal = new THREE.Vector3();
  private spawnCounter = 0;
  private nextOrder = 1;

  constructor(scene: THREE.Scene, tier: DuelQualityTier) {
    this.scene = scene;
    this.tier = normalizeTier(tier);
    this.lod = impactLod(this.tier);
    this.crownGeometry = this.buildCrownGeometry(this.lod.segments, this.lod.crownRows);
    this.cacheRingDirs(this.lod.segments);
    for (let i = 0; i < IMPACT_CROWN_POOL; i++) {
      const { material, uniforms } = makeCrownMaterial();
      const mesh = new THREE.Mesh(this.crownGeometry, material);
      mesh.frustumCulled = false;
      mesh.renderOrder = 9;
      mesh.visible = false;
      scene.add(mesh);
      this.crowns.push({
        mesh,
        material,
        uniforms,
        active: false,
        order: 0,
        age: 0,
        life: 0,
        x: 0,
        z: 0,
        seed: 0,
        params: defaultParams(),
      });
    }
    for (let i = 0; i < IMPACT_RING_POOL; i++) {
      const { material, uniforms } = makeRingMaterial();
      const { geometry, posAttr } = this.buildRingGeometry(this.lod.segments);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.frustumCulled = false;
      mesh.renderOrder = 9;
      mesh.visible = false;
      scene.add(mesh);
      this.rings.push({
        mesh,
        material,
        uniforms,
        geometry,
        posAttr,
        active: false,
        order: 0,
        age: 0,
        life: 0,
        x: 0,
        z: 0,
        seed: 0,
        params: defaultParams(),
      });
    }
  }

  private buildCrownGeometry(segments: number, rows: number): THREE.BufferGeometry {
    const count = segments * rows;
    const positions = new Float32Array(count * 3);
    const angles = new Float32Array(count);
    for (let r = 0; r < rows; r++) {
      const v = r / (rows - 1);
      for (let s = 0; s < segments; s++) {
        const theta = (s / segments) * Math.PI * 2;
        const i = r * segments + s;
        positions[i * 3] = Math.cos(theta);
        positions[i * 3 + 1] = v;
        positions[i * 3 + 2] = Math.sin(theta);
        angles[i] = theta;
      }
    }
    const indices = new Uint16Array((rows - 1) * segments * 6);
    let o = 0;
    for (let r = 0; r < rows - 1; r++) {
      for (let s = 0; s < segments; s++) {
        const s1 = (s + 1) % segments;
        const a = r * segments + s;
        const b = (r + 1) * segments + s;
        const c = r * segments + s1;
        const d = (r + 1) * segments + s1;
        indices[o++] = a;
        indices[o++] = b;
        indices[o++] = c;
        indices[o++] = b;
        indices[o++] = d;
        indices[o++] = c;
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('aAngle', new THREE.BufferAttribute(angles, 1));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 5000);
    return geometry;
  }

  private buildRingGeometry(segments: number): { geometry: THREE.BufferGeometry; posAttr: THREE.BufferAttribute } {
    const count = segments * 2;
    const positions = new Float32Array(count * 3);
    const radial = new Float32Array(count);
    const angles = new Float32Array(count);
    for (let r = 0; r < 2; r++) {
      for (let s = 0; s < segments; s++) {
        const theta = (s / segments) * Math.PI * 2;
        const i = r * segments + s;
        const radius = r === 0 ? 0.5 : 1;
        positions[i * 3] = Math.cos(theta) * radius;
        positions[i * 3 + 1] = 0;
        positions[i * 3 + 2] = Math.sin(theta) * radius;
        radial[i] = r;
        angles[i] = theta;
      }
    }
    const indices = new Uint16Array(segments * 6);
    let o = 0;
    for (let s = 0; s < segments; s++) {
      const s1 = (s + 1) % segments;
      const a = s;
      const b = s1;
      const c = segments + s;
      const d = segments + s1;
      indices[o++] = a;
      indices[o++] = b;
      indices[o++] = c;
      indices[o++] = b;
      indices[o++] = d;
      indices[o++] = c;
    }
    const geometry = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(positions, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('position', posAttr);
    geometry.setAttribute('aRadial', new THREE.BufferAttribute(radial, 1));
    geometry.setAttribute('aAngle', new THREE.BufferAttribute(angles, 1));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 5000);
    return { geometry, posAttr };
  }

  private cacheRingDirs(segments: number): void {
    for (let s = 0; s < segments; s++) {
      const theta = (s / segments) * Math.PI * 2;
      this.ringCos[s] = Math.cos(theta);
      this.ringSin[s] = Math.sin(theta);
    }
  }

  private nextSeed(): number {
    const n = this.spawnCounter++ >>> 0;
    return (Math.imul(n, 0x9e3779b9) ^ (n << 7)) >>> 0;
  }

  private pickCrown(): CrownSlot {
    return this.crowns[pickRecycleSlot(this.crowns)];
  }

  private pickRing(): RingSlot {
    return this.rings[pickRecycleSlot(this.rings)];
  }

  bigSplash(kind: ImpactKind, x: number, z: number, radius: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    const params = impactParams(kind, radius);
    const seed = this.nextSeed();
    const order = this.nextOrder++;
    const crown = this.pickCrown();
    crown.active = true;
    crown.order = order;
    crown.age = 0;
    crown.life = params.crownLife;
    crown.x = x;
    crown.z = z;
    crown.seed = seed;
    crown.params = params;
    crown.mesh.visible = false;
    const ring = this.pickRing();
    ring.active = true;
    ring.order = order;
    ring.age = 0;
    ring.life = params.ringLife;
    ring.x = x;
    ring.z = z;
    ring.seed = seed;
    ring.params = params;
    ring.mesh.visible = false;
  }

  setTier(tier: DuelQualityTier): void {
    const t = normalizeTier(tier);
    if (t === this.tier) return;
    this.reset();
    this.tier = t;
    this.lod = impactLod(t);
    this.crownGeometry.dispose();
    this.crownGeometry = this.buildCrownGeometry(this.lod.segments, this.lod.crownRows);
    for (const slot of this.crowns) slot.mesh.geometry = this.crownGeometry;
    this.cacheRingDirs(this.lod.segments);
    for (const slot of this.rings) {
      slot.geometry.dispose();
      const built = this.buildRingGeometry(this.lod.segments);
      slot.geometry = built.geometry;
      slot.posAttr = built.posAttr;
      slot.mesh.geometry = built.geometry;
    }
  }

  reset(): void {
    this.nextOrder = 1;
    for (const slot of this.crowns) {
      slot.active = false;
      slot.order = 0;
      slot.age = 0;
      slot.life = 0;
      slot.mesh.visible = false;
    }
    for (const slot of this.rings) {
      slot.active = false;
      slot.order = 0;
      slot.age = 0;
      slot.life = 0;
      slot.mesh.visible = false;
    }
  }

  update(
    dt: number,
    time: number,
    ampScale: number,
    waves: WaveSet,
    reduced: boolean,
    flash: number,
    fogColor: THREE.Color,
    fogDensity: number,
  ): void {
    let anyActive = false;
    for (const slot of this.crowns) if (slot.active) anyActive = true;
    for (const slot of this.rings) if (slot.active) anyActive = true;
    if (!anyActive) return;

    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
    const t = Number.isFinite(time) ? time : 0;
    const amp = Number.isFinite(ampScale) ? ampScale : 1;
    const flashSafe = Number.isFinite(flash) ? Math.max(0, Math.min(2, flash)) : 0;
    const fogD = Number.isFinite(fogDensity) ? fogDensity : 0.0018;
    const red = reducedImpact(reduced);
    const segments = this.lod.segments;

    for (const slot of this.crowns) {
      if (!slot.active) continue;
      slot.age += safeDt;
      if (slot.age >= slot.life) {
        slot.active = false;
        slot.mesh.visible = false;
        continue;
      }
      const p = slot.life > 0 ? Math.min(1, slot.age / slot.life) : 1;
      const env = crownEnvelope(p);
      const params = slot.params;
      const sample = sampleWave(waves, slot.x, slot.z, t, amp);
      const seaY = Number.isFinite(sample.y) ? sample.y : 0;
      slot.mesh.position.set(slot.x, seaY, slot.z);
      const nx = Number.isFinite(sample.nx) ? sample.nx : 0;
      const ny = Number.isFinite(sample.ny) ? sample.ny : 1;
      const nz = Number.isFinite(sample.nz) ? sample.nz : 0;
      this.tmpNormal.set(nx, ny, nz);
      if (this.tmpNormal.lengthSq() < 1e-8) this.tmpNormal.set(0, 1, 0);
      else this.tmpNormal.normalize();
      slot.mesh.quaternion.setFromUnitVectors(UP, this.tmpNormal);
      const u = slot.uniforms;
      u.uTime.value = t;
      u.uSeed.value = slot.seed;
      u.uRise.value = env.rise;
      u.uRadiusScale.value = env.radiusScale;
      u.uAlpha.value = params.crownAlpha * env.alpha * red.alpha;
      u.uBaseRadius.value = params.baseRadius;
      u.uHeight.value = params.height * red.height;
      u.uLobes.value = params.lobes;
      u.uTint.value.set(params.tint[0], params.tint[1], params.tint[2]);
      u.uFlash.value = flashSafe;
      u.uFogColor.value.copy(fogColor);
      u.uFogDensity.value = fogD;
      slot.mesh.visible = true;
    }

    for (const slot of this.rings) {
      if (!slot.active) continue;
      slot.age += safeDt;
      if (slot.age >= slot.life) {
        slot.active = false;
        slot.mesh.visible = false;
        continue;
      }
      const p = slot.life > 0 ? Math.min(1, slot.age / slot.life) : 1;
      const env = ringEnvelope(p);
      const params = slot.params;
      const outerR = params.ringStart + (params.ringEnd - params.ringStart) * env.expand;
      const innerR = Math.max(0, outerR - params.ringWidth);
      const arr = slot.posAttr.array as Float32Array;
      for (let s = 0; s < segments; s++) {
        const dx = this.ringCos[s];
        const dz = this.ringSin[s];
        for (let r = 0; r < 2; r++) {
          const rad = r === 0 ? innerR : outerR;
          const wx = slot.x + dx * rad;
          const wz = slot.z + dz * rad;
          const wy = sampleWave(waves, wx, wz, t, amp).y + RING_LIFT;
          const o = (r * segments + s) * 3;
          arr[o] = wx;
          arr[o + 1] = Number.isFinite(wy) ? wy : RING_LIFT;
          arr[o + 2] = wz;
        }
      }
      slot.posAttr.needsUpdate = true;
      const u = slot.uniforms;
      u.uTime.value = t;
      u.uSeed.value = slot.seed;
      u.uProgress.value = p;
      u.uAlpha.value = params.ringAlpha * env.alpha * red.alpha;
      u.uTint.value.set(params.tint[0], params.tint[1], params.tint[2]);
      u.uFlash.value = flashSafe;
      u.uFogColor.value.copy(fogColor);
      u.uFogDensity.value = fogD;
      slot.mesh.visible = true;
    }
  }

  getInfo(): {
    crownPool: number;
    ringPool: number;
    activeCrowns: number;
    activeRings: number;
    segments: number;
    crownRows: number;
  } {
    let activeCrowns = 0;
    let activeRings = 0;
    for (const slot of this.crowns) if (slot.active) activeCrowns++;
    for (const slot of this.rings) if (slot.active) activeRings++;
    return {
      crownPool: IMPACT_CROWN_POOL,
      ringPool: IMPACT_RING_POOL,
      activeCrowns,
      activeRings,
      segments: this.lod.segments,
      crownRows: this.lod.crownRows,
    };
  }

  dispose(): void {
    this.reset();
    for (const slot of this.crowns) {
      this.scene.remove(slot.mesh);
      slot.material.dispose();
    }
    this.crownGeometry.dispose();
    for (const slot of this.rings) {
      this.scene.remove(slot.mesh);
      slot.geometry.dispose();
      slot.material.dispose();
    }
  }
}

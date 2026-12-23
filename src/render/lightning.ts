import * as THREE from 'three';
import type { DuelQualityTier } from '../sim/duelSettings.ts';
import { LIGHTNING_LOD, type LightningMode, type LightningPlan } from '../sim/lightningPlan.ts';

const MAX_STRANDS = 4;
const SKY_DURATION = 0.24;
const STRIKE_DURATION = 0.32;

const vertexShader = /* glsl */ `
attribute vec3 aStart;
attribute vec3 aEnd;
attribute float aSeed;
attribute float aWidth;
attribute float aJitter;
attribute float aParentU;
attribute float aTrunkSeed;
attribute float aBranch;

uniform float uAge;
uniform float uFlickerHz;
uniform float uSegments;
uniform vec3 uTrunkStart;
uniform vec3 uTrunkEnd;
uniform float uTrunkJitter;

varying float vV;
varying float vBranch;

vec2 hash2(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(vec2(p.x * p.y + p.x, p.y * p.x + p.y));
}

vec3 basisA(vec3 dir) {
  vec3 up = abs(dir.y) < 0.92 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 a = cross(dir, up);
  float l = length(a);
  return l > 1e-5 ? a / l : normalize(vec3(1.0, 0.0, 0.0));
}

vec3 basisB(vec3 dir, vec3 a) {
  vec3 b = cross(dir, a);
  float l = length(b);
  return l > 1e-5 ? b / l : normalize(vec3(0.0, 0.0, 1.0));
}

vec3 jitterAt(vec3 dir, float stepU, float seed, float amp, float envU) {
  float stepK = floor(uAge * uFlickerHz + seed * 16.0);
  vec2 r = hash2(vec2(stepU + seed * 17.0, stepK + seed * 53.0)) - 0.5;
  vec3 a = basisA(dir);
  vec3 b = basisB(dir, a);
  float env = sin(3.14159265 * clamp(envU, 0.0, 1.0));
  return (a * r.x + b * r.y) * (2.0 * amp * env);
}

vec3 jitterOffset(vec3 dir, float u, float segments, float seed, float amp) {
  return jitterAt(dir, floor(u * segments + 0.0001), seed, amp, u);
}

vec3 trunkVertexAt(float idx, vec3 trunkDir) {
  float t = clamp(idx / uSegments, 0.0, 1.0);
  return mix(uTrunkStart, uTrunkEnd, t) + jitterAt(trunkDir, idx, aTrunkSeed, uTrunkJitter, t);
}

vec3 ribbonPoint(float u, vec3 dir) {
  vec3 p = mix(aStart, aEnd, u) + jitterOffset(dir, u, uSegments, aSeed, aJitter);
  if (aParentU >= 0.0) {
    vec3 trunkDir = uTrunkEnd - uTrunkStart;
    float tl = length(trunkDir);
    trunkDir = tl > 1e-4 ? trunkDir / tl : vec3(0.0, 1.0, 0.0);
    float pu = clamp(aParentU, 0.0, 1.0);
    float fu = pu * uSegments;
    float k = min(floor(fu), uSegments - 1.0);
    float f = fu - k;
    // Match the rendered straight interpolation between trunk vertices k and k+1.
    vec3 anchor = mix(trunkVertexAt(k, trunkDir), trunkVertexAt(k + 1.0, trunkDir), f);
    vec3 straightRoot = mix(uTrunkStart, uTrunkEnd, pu);
    p += (anchor - straightRoot) * (1.0 - u);
  }
  return p;
}

void main() {
  float u = clamp(position.x, 0.0, 1.0);
  vec3 axis = aEnd - aStart;
  float al = length(axis);
  vec3 dir = al > 1e-4 ? axis / al : vec3(0.0, 1.0, 0.0);

  vec4 mv0 = modelViewMatrix * vec4(ribbonPoint(u, dir), 1.0);
  vec4 mv1 = modelViewMatrix * vec4(ribbonPoint(min(u + 0.04, 1.0), dir), 1.0);
  vec2 dd = mv1.xy - mv0.xy;
  float dl = length(dd);
  vec2 perp = dl > 1e-5 ? vec2(-dd.y, dd.x) / dl : vec2(1.0, 0.0);

  float taper = aBranch > 0.5
    ? pow(max(1.0 - u, 0.0), 0.55)
    : pow(max(0.0, 1.0 - pow(2.0 * u - 1.0, 2.0)), 0.35);
  mv0.xy += perp * (position.y * 0.5 * aWidth * taper);

  gl_Position = projectionMatrix * mv0;
  vV = position.y;
  vBranch = aBranch;
}
`;

const fragmentShader = /* glsl */ `
uniform vec3 uCoreColor;
uniform vec3 uCoronaColor;
uniform float uOpacity;

varying float vV;
varying float vBranch;

void main() {
  float d = abs(vV);
  float core = exp(-d * d * 13.0);
  float corona = exp(-d * 2.35);
  float edge = smoothstep(0.0, 0.18, 1.0 - d);
  float fade = mix(1.0, 0.72, vBranch);
  vec3 col = uCoronaColor * (corona * 0.65) + uCoreColor * (core * (0.55 + 0.65 * core));
  gl_FragColor = vec4(col * fade * edge * uOpacity, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

function buildRibbonGeometry(segments: number): THREE.BufferGeometry {
  const verts = (segments + 1) * 2;
  const positions = new Float32Array(verts * 3);
  let p = 0;
  for (let i = 0; i <= segments; i++) {
    const u = i / segments;
    positions[p++] = u;
    positions[p++] = -1;
    positions[p++] = 0;
    positions[p++] = u;
    positions[p++] = 1;
    positions[p++] = 0;
  }
  const index = new Uint16Array(segments * 6);
  let q = 0;
  for (let i = 0; i < segments; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    index[q++] = a;
    index[q++] = b;
    index[q++] = c;
    index[q++] = c;
    index[q++] = b;
    index[q++] = d;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  return geo;
}

function makeAttr(array: Float32Array, itemSize: number): THREE.InstancedBufferAttribute {
  const attr = new THREE.InstancedBufferAttribute(array, itemSize);
  attr.setUsage(THREE.DynamicDrawUsage);
  return attr;
}

function shaderSeed(seed: number): number {
  return ((seed >>> 0) / 4294967296) % 1;
}

function normalizeTier(tier: DuelQualityTier): DuelQualityTier {
  return tier === 'high' || tier === 'medium' || tier === 'low' ? tier : 'low';
}

export class LightningRibbon {
  private readonly mode: LightningMode;
  private tier: DuelQualityTier;
  private geometry!: THREE.InstancedBufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly mesh: THREE.Mesh;
  private readonly uniforms: {
    uAge: { value: number };
    uFlickerHz: { value: number };
    uSegments: { value: number };
    uOpacity: { value: number };
    uTrunkStart: { value: THREE.Vector3 };
    uTrunkEnd: { value: THREE.Vector3 };
    uTrunkJitter: { value: number };
    uCoreColor: { value: THREE.Vector3 };
    uCoronaColor: { value: THREE.Vector3 };
  };
  private readonly startArr = new Float32Array(MAX_STRANDS * 3);
  private readonly endArr = new Float32Array(MAX_STRANDS * 3);
  private readonly seedArr = new Float32Array(MAX_STRANDS);
  private readonly widthArr = new Float32Array(MAX_STRANDS);
  private readonly jitterArr = new Float32Array(MAX_STRANDS);
  private readonly parentUArr = new Float32Array(MAX_STRANDS);
  private readonly trunkSeedArr = new Float32Array(MAX_STRANDS);
  private readonly branchArr = new Float32Array(MAX_STRANDS);
  private readonly startAttr: THREE.InstancedBufferAttribute;
  private readonly endAttr: THREE.InstancedBufferAttribute;
  private readonly seedAttr: THREE.InstancedBufferAttribute;
  private readonly widthAttr: THREE.InstancedBufferAttribute;
  private readonly jitterAttr: THREE.InstancedBufferAttribute;
  private readonly parentUAttr: THREE.InstancedBufferAttribute;
  private readonly trunkSeedAttr: THREE.InstancedBufferAttribute;
  private readonly branchAttr: THREE.InstancedBufferAttribute;
  private active = false;
  private age = 0;
  private duration = 0;
  private flickerHz = 0;
  private seedPhase = 0;

  constructor(scene: THREE.Scene, mode: LightningMode, tier: DuelQualityTier) {
    this.mode = mode;
    this.tier = normalizeTier(tier);
    this.startAttr = makeAttr(this.startArr, 3);
    this.endAttr = makeAttr(this.endArr, 3);
    this.seedAttr = makeAttr(this.seedArr, 1);
    this.widthAttr = makeAttr(this.widthArr, 1);
    this.jitterAttr = makeAttr(this.jitterArr, 1);
    this.parentUAttr = makeAttr(this.parentUArr, 1);
    this.trunkSeedAttr = makeAttr(this.trunkSeedArr, 1);
    this.branchAttr = makeAttr(this.branchArr, 1);
    this.uniforms = {
      uAge: { value: 0 },
      uFlickerHz: { value: 0 },
      uSegments: { value: LIGHTNING_LOD[this.tier].segments },
      uOpacity: { value: 0 },
      uTrunkStart: { value: new THREE.Vector3() },
      uTrunkEnd: { value: new THREE.Vector3() },
      uTrunkJitter: { value: 1 },
      uCoreColor: {
        value: mode === 'sky' ? new THREE.Vector3(2.8, 3.6, 4.8) : new THREE.Vector3(3.0, 4.0, 5.2),
      },
      uCoronaColor: {
        value: mode === 'sky' ? new THREE.Vector3(0.35, 0.78, 1.25) : new THREE.Vector3(0.4, 0.85, 1.35),
      },
    };
    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader,
      fragmentShader,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.geometry = this.buildGeometry();
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  private buildGeometry(): THREE.InstancedBufferGeometry {
    const base = buildRibbonGeometry(LIGHTNING_LOD[this.tier].segments);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = base.index;
    geo.setAttribute('position', base.getAttribute('position'));
    geo.setAttribute('aStart', this.startAttr);
    geo.setAttribute('aEnd', this.endAttr);
    geo.setAttribute('aSeed', this.seedAttr);
    geo.setAttribute('aWidth', this.widthAttr);
    geo.setAttribute('aJitter', this.jitterAttr);
    geo.setAttribute('aParentU', this.parentUAttr);
    geo.setAttribute('aTrunkSeed', this.trunkSeedAttr);
    geo.setAttribute('aBranch', this.branchAttr);
    geo.instanceCount = 0;
    return geo;
  }

  setTier(tier: DuelQualityTier): void {
    tier = normalizeTier(tier);
    if (tier === this.tier) return;
    this.tier = tier;
    this.reset();
    this.geometry.dispose();
    this.geometry = this.buildGeometry();
    this.mesh.geometry = this.geometry;
    this.uniforms.uSegments.value = LIGHTNING_LOD[tier].segments;
  }

  fire(plan: LightningPlan): void {
    const targetTier = normalizeTier(plan.tier);
    if (targetTier !== this.tier) this.setTier(targetTier);
    const count = Math.min(MAX_STRANDS, plan.strands.length);
    this.duration = this.mode === 'sky' ? SKY_DURATION : STRIKE_DURATION;
    this.age = 0;
    this.active = count > 0;
    this.flickerHz = plan.flickerHz;
    this.seedPhase = ((plan.seed % 1024) / 1024) * Math.PI * 2;
    for (let i = 0; i < count; i++) {
      const s = plan.strands[i];
      const o3 = i * 3;
      this.startArr[o3] = s.start[0];
      this.startArr[o3 + 1] = s.start[1];
      this.startArr[o3 + 2] = s.start[2];
      this.endArr[o3] = s.end[0];
      this.endArr[o3 + 1] = s.end[1];
      this.endArr[o3 + 2] = s.end[2];
      this.seedArr[i] = shaderSeed(s.seed);
      this.widthArr[i] = s.width;
      this.jitterArr[i] = s.jitter;
      this.parentUArr[i] = s.parentU;
      this.trunkSeedArr[i] = shaderSeed(s.trunkSeed);
      this.branchArr[i] = s.branch ? 1 : 0;
    }
    this.startAttr.needsUpdate = true;
    this.endAttr.needsUpdate = true;
    this.seedAttr.needsUpdate = true;
    this.widthAttr.needsUpdate = true;
    this.jitterAttr.needsUpdate = true;
    this.parentUAttr.needsUpdate = true;
    this.trunkSeedAttr.needsUpdate = true;
    this.branchAttr.needsUpdate = true;
    const trunk = plan.strands[0];
    this.uniforms.uSegments.value = LIGHTNING_LOD[this.tier].segments;
    this.uniforms.uAge.value = 0;
    this.uniforms.uFlickerHz.value = plan.flickerHz;
    this.uniforms.uOpacity.value = 1;
    this.uniforms.uTrunkStart.value.set(plan.trunkStart[0], plan.trunkStart[1], plan.trunkStart[2]);
    this.uniforms.uTrunkEnd.value.set(plan.trunkEnd[0], plan.trunkEnd[1], plan.trunkEnd[2]);
    this.uniforms.uTrunkJitter.value = trunk ? trunk.jitter : 1;
    this.geometry.instanceCount = count;
    this.mesh.visible = count > 0;
  }

  update(dt: number, time: number, reducedMotion: boolean): void {
    if (!this.active) return;
    const step = Number.isFinite(dt) && dt > 0 ? dt : 0;
    this.age = Math.min(this.duration, this.age + step);
    if (this.age >= this.duration) {
      this.active = false;
      this.mesh.visible = false;
      this.geometry.instanceCount = 0;
      this.uniforms.uOpacity.value = 0;
      return;
    }
    let opacity: number;
    if (this.mode === 'sky') {
      const age = this.age;
      const pulse = Math.max(
        Math.exp(-16 * age),
        0.55 * Math.exp(-Math.pow((age - 0.075) / 0.02, 2)),
      );
      opacity = Math.max(0, Math.min(1, pulse * (reducedMotion ? 0.35 : 1)));
    } else {
      const k = (this.duration - this.age) / this.duration;
      const t = Number.isFinite(time) ? time : 0;
      const flick = (0.72 + 0.28 * Math.sin(t * 95 + this.seedPhase)) * (reducedMotion ? 0.35 : 1);
      opacity = Math.max(0, Math.min(1, Math.min(1, k * 1.3) * flick));
    }
    this.uniforms.uAge.value = this.age;
    this.uniforms.uFlickerHz.value = reducedMotion ? 0 : this.flickerHz;
    this.uniforms.uOpacity.value = opacity;
  }

  reset(): void {
    this.active = false;
    this.age = 0;
    this.duration = 0;
    this.uniforms.uOpacity.value = 0;
    this.geometry.instanceCount = 0;
    this.mesh.visible = false;
  }

  isActive(): boolean {
    return this.active;
  }

  remaining(): number {
    return this.active ? Math.max(0, this.duration - this.age) : 0;
  }

  dispose(): void {
    this.reset();
    this.mesh.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
  }
}

import * as THREE from 'three';
import type { DuelQualityTier } from '../sim/duelSettings.ts';
import {
  PLUME_DECK_OFFSET,
  PLUME_HEIGHT,
  PLUME_HULL_MAX,
  PLUME_RADIUS,
  PLUME_SOFT_DISTANCE,
  PLUME_STEPS,
  plumeGate,
  plumeTargetIntensity,
  stepPlumeEnvelope,
} from '../sim/volumePlume.ts';
import { SOFT_FX_LAYER } from './softDepth.ts';
import { getPlumeNoise3D } from './textures.ts';
import type { SoftDepthState } from './postfx.ts';

export interface PlumeShipState {
  x: number;
  y: number;
  z: number;
  yaw: number;
  hull: number;
  dead: boolean;
}

const plumeVert = /* glsl */ `
varying vec3 vBack;
varying vec3 vEye;
varying vec3 vBackView;
varying vec3 vEyeView;
void main() {
  vBack = position;
  vEye = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz;
  vBackView = (modelViewMatrix * vec4(position, 1.0)).xyz;
  vEyeView = (modelViewMatrix * vec4(vEye, 1.0)).xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const plumeFrag = /* glsl */ `
uniform sampler3D uNoise;
uniform sampler2D uDepth;
uniform vec2 uResolution;
uniform float uCameraNear;
uniform float uCameraFar;
uniform float uSoftEnabled;
uniform float uSoftDistance;
uniform float uTime;
uniform float uSeed;
uniform float uEnv;
uniform float uDensity;
uniform float uFire;
uniform float uFlicker;
uniform vec2 uWind;
uniform vec3 uBoxHalf;
uniform float uFlash;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform vec3 uLightDirLocal;
uniform vec3 uSmokeDark;
uniform vec3 uSmokeLit;
uniform vec3 uFireColor;
uniform vec3 uAmbient;
varying vec3 vBack;
varying vec3 vEye;
varying vec3 vBackView;
varying vec3 vEyeView;

void main() {
  vec3 ro = vEye;
  vec3 ray = vBack - vEye;
  float rayLen = max(0.0001, length(ray));
  vec3 rd = ray / rayLen;
  vec3 inv = 1.0 / (rd + vec3(1e-6));
  vec3 t0 = (-1.0 - ro) * inv;
  vec3 t1 = (1.0 - ro) * inv;
  vec3 tmin = min(t0, t1);
  vec3 tmax = max(t0, t1);
  float tEnter = max(max(tmin.x, tmin.y), tmin.z);
  float tExit = min(min(tmax.x, tmax.y), tmax.z);
  float tStart = max(tEnter, 0.0);
  float tEnd = tExit;
  if (tEnd <= tStart) discard;

  float sceneZ = 100000.0;
  if (uSoftEnabled > 0.5) {
    float raw = texture2D(uDepth, gl_FragCoord.xy / uResolution).r;
    float denom = (uCameraFar + uCameraNear) - (raw * 2.0 - 1.0) * (uCameraFar - uCameraNear);
    sceneZ = (2.0 * uCameraNear * uCameraFar) / max(0.0001, denom);
  }

  float span = tEnd - tStart;
  float ds = span / ${PLUME_STEPS}.0;
  float jitter = 0.5;
  float worldPerLocal = max(0.0001, length(rd * uBoxHalf));
  float dsWorld = ds * worldPerLocal;
  float flick = 0.78 + 0.22 * sin(uTime * 16.0 + uSeed * 11.0) * uFlicker;
  vec3 drift = vec3(0.045, -0.12, 0.03) * uTime + vec3(uSeed * 3.7, uSeed * 1.3, uSeed * 5.1);

  float trans = 1.0;
  vec3 accum = vec3(0.0);
  for (int i = 0; i < ${PLUME_STEPS}; i++) {
    float t = min(tEnd, tStart + ds * (float(i) + 0.25 + 0.5 * jitter));
    vec3 p = ro + rd * t;
    vec3 pView = mix(vEyeView, vBackView, clamp(t / rayLen, 0.0, 1.0));
    float stepZ = -pView.z;
    float gap = sceneZ - stepZ;
    if (uSoftEnabled > 0.5 && gap <= 0.0) break;
    float contact = uSoftEnabled > 0.5 ? smoothstep(0.0, max(0.05, uSoftDistance), gap) : 1.0;
    if (contact <= 0.001) continue;

    float h = p.y * 0.5 + 0.5;
    float edge = smoothstep(0.0, 0.04, h) * (1.0 - smoothstep(0.84, 1.0, h));
    if (edge <= 0.001) continue;
    float boxFade = 1.0 - smoothstep(0.78, 1.0, max(abs(p.x), abs(p.z)));
    if (boxFade <= 0.001) continue;
    vec2 q = p.xz - uWind * (h * h) * 0.55;
    float band = mix(0.46, 0.80, smoothstep(0.04, 0.62, h));
    band *= mix(1.0, 0.82, smoothstep(0.70, 1.0, h));
    float col = band - length(q);
    float cap = 0.40 - length(vec3(q.x, (p.y - 0.15) * 0.85, q.y));
    float shape = max(col, cap);

    vec3 nc = vec3(q.x * 0.62, p.y * 0.58, q.y * 0.62) + drift;
    vec3 n = texture(uNoise, nc).rgb;
    shape += (n.r - 0.5) * 0.7 + (n.g - 0.5) * 0.35;
    float dens = smoothstep(-0.16, 0.26, shape) * edge * boxFade * uDensity * uEnv;
    if (dens <= 0.002) continue;

    float litN = texture(uNoise, nc + uLightDirLocal * 0.22).r;
    float shade = clamp(0.5 + 1.8 * (n.r - litN) + 0.3 * dot(p, uLightDirLocal), 0.1, 1.0);
    vec3 smoke = mix(uSmokeDark, uSmokeLit, clamp(0.1 + 0.9 * shade, 0.0, 1.0));
    smoke = smoke * (uAmbient + 0.65 * shade) + vec3(0.55, 0.70, 1.0) * uFlash * 0.28;

    float heat = (1.0 - smoothstep(0.03, 0.34, h)) * smoothstep(0.06, 0.62, n.b) * flick * uFire;
    vec3 fireTint = uFireColor * (1.5 + 1.5 * heat);
    smoke = mix(smoke, fireTint, clamp(heat * 0.9, 0.0, 1.0));
    vec3 emission = uFireColor * (heat * heat * 0.9 + heat * 0.12);

    float sigma = dens * 14.0 * dsWorld * contact;
    float a = 1.0 - exp(-sigma);
    accum += trans * a * smoke;
    accum += trans * emission * dens * dsWorld * contact * 1.5;
    trans *= 1.0 - a;
    if (trans < 0.015) break;
  }

  float alpha = 1.0 - trans;
  if (alpha < 0.004) discard;
  vec3 col = accum / max(alpha, 1e-4);
  float midU = clamp((tStart + tEnd) * 0.5 / rayLen, 0.0, 1.0);
  float midDist = max(0.0, -mix(vEyeView, vBackView, midU).z);
  float fog = 1.0 - exp(-uFogDensity * midDist);
  col = mix(col, uFogColor, fog * 0.55);
  gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

type PlumeUniforms = {
  uNoise: { value: THREE.Data3DTexture | null };
  uDepth: { value: THREE.Texture | null };
  uResolution: { value: THREE.Vector2 };
  uCameraNear: { value: number };
  uCameraFar: { value: number };
  uSoftEnabled: { value: number };
  uSoftDistance: { value: number };
  uTime: { value: number };
  uSeed: { value: number };
  uEnv: { value: number };
  uDensity: { value: number };
  uFire: { value: number };
  uFlicker: { value: number };
  uWind: { value: THREE.Vector2 };
  uBoxHalf: { value: THREE.Vector3 };
  uFlash: { value: number };
  uFogColor: { value: THREE.Color };
  uFogDensity: { value: number };
  uLightDirLocal: { value: THREE.Vector3 };
  uSmokeDark: { value: THREE.Vector3 };
  uSmokeLit: { value: THREE.Vector3 };
  uFireColor: { value: THREE.Vector3 };
  uAmbient: { value: THREE.Vector3 };
};

interface PlumeSlot {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  uniforms: PlumeUniforms;
  env: number;
}

function normalizeTier(tier: DuelQualityTier): DuelQualityTier {
  return tier === 'high' || tier === 'medium' || tier === 'low' ? tier : 'low';
}

export class VolumePlumeSystem {
  readonly steps = PLUME_STEPS;
  private readonly scene: THREE.Scene;
  private readonly geometry: THREE.BoxGeometry;
  private readonly slots: PlumeSlot[] = [];
  private readonly coversFlag: [boolean, boolean] = [false, false];
  private tier: DuelQualityTier;
  private available = true;
  private failed = false;
  private enabled = false;
  private softOn = false;
  private softDepth: THREE.Texture | null = null;
  private width = 1;
  private height = 1;
  private near = 0.3;
  private far = 5000;
  private readonly tmpLight = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.tier = 'high';
    let noise: THREE.Data3DTexture | null = null;
    try {
      noise = getPlumeNoise3D();
      if (!noise) throw new Error('plume noise unavailable');
    } catch {
      this.available = false;
      this.failed = true;
      noise = null;
    }
    this.geometry = new THREE.BoxGeometry(2, 2, 2);
    for (let i = 0; i < 2; i++) {
      const uniforms: PlumeUniforms = {
        uNoise: { value: noise },
        uDepth: { value: null },
        uResolution: { value: new THREE.Vector2(1, 1) },
        uCameraNear: { value: 0.3 },
        uCameraFar: { value: 5000 },
        uSoftEnabled: { value: 0 },
        uSoftDistance: { value: PLUME_SOFT_DISTANCE },
        uTime: { value: 0 },
        uSeed: { value: i === 0 ? 0.37 : 0.71 },
        uEnv: { value: 0 },
        uDensity: { value: 1 },
        uFire: { value: 0 },
        uFlicker: { value: 1 },
        uWind: { value: new THREE.Vector2(0, 0) },
        uBoxHalf: { value: new THREE.Vector3(PLUME_RADIUS, PLUME_HEIGHT * 0.5, PLUME_RADIUS) },
        uFlash: { value: 0 },
        uFogColor: { value: new THREE.Color(0x263b4b) },
        uFogDensity: { value: 0.0018 },
        uLightDirLocal: { value: new THREE.Vector3(0.35, 0.55, -0.65).normalize() },
        uSmokeDark: { value: new THREE.Vector3(0.012, 0.014, 0.018) },
        uSmokeLit: { value: new THREE.Vector3(0.18, 0.2, 0.24) },
        uFireColor: { value: new THREE.Vector3(1.1, 0.11, 0.01) },
        uAmbient: { value: new THREE.Vector3(0.3, 0.34, 0.42) },
      };
      const material = new THREE.ShaderMaterial({
        uniforms,
        vertexShader: plumeVert,
        fragmentShader: plumeFrag,
        side: THREE.BackSide,
        transparent: true,
        depthWrite: false,
        depthTest: false,
        blending: THREE.NormalBlending,
        fog: false,
      });
      const mesh = new THREE.Mesh(this.geometry, material);
      mesh.frustumCulled = false;
      mesh.renderOrder = 10;
      mesh.visible = false;
      mesh.layers.set(SOFT_FX_LAYER);
      scene.add(mesh);
      this.slots.push({ mesh, material, uniforms, env: 0 });
    }
  }

  setTier(tier: DuelQualityTier): void {
    const t = normalizeTier(tier);
    if (t === this.tier) return;
    this.tier = t;
    this.hideAll();
    if (t !== 'high') {
      this.enabled = false;
      this.applySoftUniforms();
    }
  }

  setSoftDepth(state: SoftDepthState | null): void {
    const on = !!state && state.enabled === true && state.depth !== null && state.width > 0 && state.height > 0;
    const w = on && state ? Math.floor(state.width) : 1;
    const h = on && state ? Math.floor(state.height) : 1;
    const n = on && state ? state.near : 0.3;
    const f = on && state ? state.far : 5000;
    const nextEnabled = on && plumeGate(this.tier, on, this.available, this.failed);
    if (
      nextEnabled === this.enabled &&
      on === this.softOn &&
      this.softDepth === (on && state ? state.depth : null) &&
      this.width === w &&
      this.height === h &&
      this.near === n &&
      this.far === f
    ) {
      return;
    }
    if (this.enabled && !nextEnabled) this.hideAll();
    this.enabled = nextEnabled;
    this.softOn = on;
    this.softDepth = on && state ? state.depth : null;
    this.width = w;
    this.height = h;
    this.near = n;
    this.far = f;
    this.applySoftUniforms();
  }

  private applySoftUniforms(): void {
    for (const slot of this.slots) {
      const u = slot.uniforms;
      u.uDepth.value = this.enabled ? this.softDepth : null;
      u.uResolution.value.set(this.width, this.height);
      u.uCameraNear.value = this.near;
      u.uCameraFar.value = this.far;
      u.uSoftEnabled.value = this.enabled ? 1 : 0;
    }
  }

  private hideAll(): void {
    this.coversFlag[0] = false;
    this.coversFlag[1] = false;
    for (const slot of this.slots) {
      slot.env = 0;
      slot.uniforms.uEnv.value = 0;
      slot.uniforms.uFire.value = 0;
      slot.mesh.visible = false;
    }
  }

  covers(index: 0 | 1): boolean {
    return this.coversFlag[index] === true;
  }

  update(
    dt: number,
    time: number,
    ships: readonly [PlumeShipState, PlumeShipState],
    windX: number,
    windZ: number,
    reduced: boolean,
    flash: number,
    fogColor: THREE.Color,
    fogDensity: number,
    sunDir: THREE.Vector3,
  ): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
    const t = Number.isFinite(time) ? time : 0;
    const wl = Math.hypot(Number.isFinite(windX) ? windX : 0, Number.isFinite(windZ) ? windZ : 0);
    const ws = wl > 1.2 ? 1.2 / wl : 1;
    const wx = (Number.isFinite(windX) ? windX : 0) * ws;
    const wz = (Number.isFinite(windZ) ? windZ : 0) * ws;
    const flashSafe = Number.isFinite(flash) ? Math.max(0, Math.min(2, flash)) : 0;
    const fogD = Number.isFinite(fogDensity) ? fogDensity : 0.0018;
    const sxSun = Number.isFinite(sunDir.x) ? sunDir.x : 0.35;
    const sySun = Number.isFinite(sunDir.y) ? sunDir.y : 0.55;
    const szSun = Number.isFinite(sunDir.z) ? sunDir.z : -0.65;
    const lightLocal = this.tmpLight.set(
      sxSun / PLUME_RADIUS,
      sySun / (PLUME_HEIGHT * 0.5),
      szSun / PLUME_RADIUS,
    );
    if (lightLocal.lengthSq() < 1e-8) lightLocal.set(0, 1, 0);
    else lightLocal.normalize();

    for (let i = 0; i < 2; i++) {
      const slot = this.slots[i];
      const ship = ships[i];
      const finiteShip =
        !!ship &&
        Number.isFinite(ship.x) &&
        Number.isFinite(ship.y) &&
        Number.isFinite(ship.z) &&
        Number.isFinite(ship.yaw) &&
        Number.isFinite(ship.hull);
      const burning = finiteShip && !ship.dead && ship.hull < PLUME_HULL_MAX;
      const covered = this.enabled && burning;
      this.coversFlag[i] = covered;
      const target = covered ? plumeTargetIntensity(ship.hull, ship.dead, reduced) : 0;
      let env = stepPlumeEnvelope(slot.env, target, safeDt);
      if (!this.enabled || this.failed) env = 0;
      slot.env = env;
      const u = slot.uniforms;
      u.uEnv.value = env;
      u.uFire.value = env;
      if (!this.enabled || env <= 0.002 || !ship || !finiteShip) {
        slot.mesh.visible = false;
        continue;
      }
      const sx = Math.sin(ship.yaw);
      const sz = Math.cos(ship.yaw);
      const ax = ship.x + sx * 1.0;
      const az = ship.z + sz * 1.0;
      slot.mesh.position.set(ax, ship.y + PLUME_DECK_OFFSET + PLUME_HEIGHT * 0.5, az);
      slot.mesh.quaternion.identity();
      slot.mesh.scale.set(PLUME_RADIUS, PLUME_HEIGHT * 0.5, PLUME_RADIUS);
      u.uTime.value = t;
      u.uDensity.value = 1;
      u.uFlicker.value = reduced ? 0.35 : 1;
      u.uWind.value.set(wx, wz);
      u.uFlash.value = flashSafe;
      u.uFogColor.value.copy(fogColor);
      u.uFogDensity.value = fogD;
      u.uLightDirLocal.value.copy(lightLocal);
      slot.mesh.visible = true;
    }
  }

  reset(): void {
    this.hideAll();
  }

  markFailed(): void {
    this.failed = true;
    this.available = false;
    this.enabled = false;
    this.hideAll();
    this.applySoftUniforms();
  }

  getInfo(): {
    available: boolean;
    failed: boolean;
    enabled: boolean;
    active: number;
    steps: number;
    pool: number;
  } {
    let active = 0;
    for (const slot of this.slots) if (slot.mesh.visible) active++;
    return {
      available: this.available,
      failed: this.failed,
      enabled: this.enabled,
      active,
      steps: PLUME_STEPS,
      pool: this.slots.length,
    };
  }

  dispose(): void {
    this.reset();
    for (const slot of this.slots) {
      this.scene.remove(slot.mesh);
      slot.material.dispose();
    }
    this.geometry.dispose();
  }
}

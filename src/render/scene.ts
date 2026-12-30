import * as THREE from 'three';
import { sampleWave, type WaveSet } from '../sim/waves.ts';
import { ARENA_RADIUS, bearingTo, type BroadsideSide, type DuelState, type EnemyKind, type ShipState } from '../sim/duel.ts';
import { qualityAnisotropy, qualityDpr, type DuelQualityTier } from '../sim/duelSettings.ts';
import { LIGHTNING_RADIUS, LIGHTNING_TELEGRAPH, type Reef } from '../sim/hazards.ts';
import { mulberry32 } from '../sim/rng.ts';
import { RESIZE_DEBOUNCE_MS } from '../sim/viewportPolicy.ts';
import {
  sampleStormField,
  STORM_FX_WIND_BASE,
  STORM_RAIN_WIND_BASE,
  type StormField,
} from '../sim/stormField.ts';
import { buildLightningPlan } from '../sim/lightningPlan.ts';
import { WAKE_SPEED_MIN, WAKE_STERN_OFFSET, crestFactor, waveChop } from '../sim/wake.ts';
import { LightningRibbon } from './lightning.ts';
import { WakeRibbon } from './wake.ts';
import { WaterImpactSystem } from './waterImpact.ts';
import { VolumePlumeSystem, type PlumeShipState } from './volumePlume.ts';
import { addCue, clampCuesReduced, createVfxCues, resetCues, stepCues, type VfxCueKind, type VfxCues } from './vfxCues.ts';
import { createTallShip, type ShipEnv, type TallShipVisual } from './ship.ts';
import { FxSystem } from './fx.ts';
import { PostFX, postfxSupported } from './postfx.ts';
import type { GhostSample } from '../sim/ghost.ts';
import { createOcean, disposeOcean, setOceanLod, type OceanHandle } from './ocean.ts';
import { createSky, disposeSky, setSkyLod, type SkyHandle } from './sky.ts';
import { disposeTextureCache, getTextureAnisotropy, setTextureAnisotropy, type CountryFlagAtlas } from './textures.ts';

export type DuelCameraMode = 'chase' | 'wide' | 'tactical';

export type DuelFxEventName = 'broadside' | 'explosion' | 'splash' | 'strike' | 'skybolt';

export interface DuelFxEventParams {
  x?: number;
  y?: number;
  z?: number;
  scale?: number;
  yaw?: number;
  side?: 1 | -1;
}

const SCENE_RNG_SALT = 0x27d4eb2d;

const PALETTE_CALM = {
  top: new THREE.Color(0x14212e),
  horizon: new THREE.Color(0x42586c),
  fog: new THREE.Color(0x2b3f50),
  deep: new THREE.Color(0x040b11),
  shallow: new THREE.Color(0x0f2c38),
};

const PALETTE_DUEL = {
  top: new THREE.Color(0x050b12),
  horizon: new THREE.Color(0x2a4052),
  fog: new THREE.Color(0x263b4b),
  deep: new THREE.Color(0x02070c),
  shallow: new THREE.Color(0x0b3036),
};

const DUEL_MOON_DIR = new THREE.Vector3(-0.28, 0.32, 0.9).normalize();
const DUEL_AMBIENT = new THREE.Color(0x3a4a58);
const DUEL_KEY_COLOR = new THREE.Color(0xb4cde2);
const DUEL_RIM_COLOR = new THREE.Color(0x74a6d0);
const DUEL_FLASH_COLOR = new THREE.Color(0xdceaff);

const stormWallVert = /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const stormWallFrag = /* glsl */ `
uniform float uTime;
uniform float uAlert;
uniform float uFlash;
uniform vec3 uFogColor;
varying vec3 vWorld;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}
float fbm3(vec2 p) {
  float v = 0.0;
  float a = 0.55;
  for (int i = 0; i < 3; i++) {
    v += noise(p) * a;
    p = p * 2.07 + vec2(11.3, 7.1);
    a *= 0.5;
  }
  return v;
}

void main() {
  float ang = atan(vWorld.z, vWorld.x);
  float h = vWorld.y;
  // World-anchored noise wrapped around the ring via azimuth + height.
  float n = fbm3(vec2(ang * 14.0 + vWorld.x * 0.004, h * 0.045 - uTime * 0.45));
  float n2 = fbm3(vec2(ang * 31.0 - uTime * 0.1, h * 0.09 - uTime * 0.8));
  float base = smoothstep(10.0, 0.0, h);
  float crest = smoothstep(0.36, 0.74, n + (h - 62.0) * 0.0045) * smoothstep(0.0, 22.0, h);
  float torn = smoothstep(0.38, 0.7, n2 + 0.18);
  float topFade = 1.0 - smoothstep(80.0, 108.0, h + n * 18.0);
  vec3 body = vec3(0.016, 0.042, 0.058);
  vec3 foam = vec3(0.56, 0.68, 0.74) * (0.55 + 0.55 * base + 0.35 * crest);
  float foamMix = clamp(base * 0.9 + crest * torn * 0.85, 0.0, 1.0);
  vec3 col = mix(body, foam, foamMix);
  float alpha = (0.34 + 0.46 * base + 0.36 * crest * torn) * topFade;
  alpha *= 0.7 + 0.3 * smoothstep(0.2, 0.8, n);
  // Alert pulse along the base when a ship nears the wall.
  float pulse = 0.5 + 0.5 * sin(uTime * 6.0 - ang * 10.0);
  alpha *= 1.0 + 0.35 * uAlert * (0.4 + 0.6 * base);
  col += vec3(0.35, 0.78, 0.9) * uAlert * (base * 0.55 + pulse * 0.18);
  col += vec3(0.65, 0.78, 1.0) * uFlash * (0.25 + crest * 0.6);
  float dist = length(cameraPosition - vWorld);
  float fog = 1.0 - exp(-dist * 0.0026);
  col = mix(col, uFogColor, fog * 0.82);
  gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.9));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const telegraphBeamVert = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const telegraphBeamFrag = /* glsl */ `
uniform float uTime;
uniform float uOpacity;
uniform vec3 uColor;
varying vec2 vUv;
void main() {
  float bands = 0.62 + 0.38 * sin(vUv.y * 34.0 - uTime * 11.0);
  float fade = smoothstep(0.0, 0.07, vUv.y) * (1.0 - smoothstep(0.55, 1.0, vUv.y));
  vec3 col = uColor * (1.8 + 1.2 * bands);
  gl_FragColor = vec4(col, uOpacity * bands * fade);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const STRIKE_DURATION = 0.32;
const STRIKE_BEAM_HEIGHT = 84;

/** Dark basalt cluster merged into one flat-shaded geometry (wet band near the waterline). */
function buildReefGeometry(reef: Reef, index: number, low: boolean): THREE.BufferGeometry {
  const radius = Math.max(1.5, reef.radius);
  const height = Math.max(1.5, reef.height);
  const seed = ((Math.round(reef.x * 73.1) * 73856093) ^ (Math.round(reef.z * 191.7) * 19349663) ^ ((index + 1) * 83492791)) >>> 0;
  const rnd = mulberry32(seed);
  const parts = low ? 3 : 4 + Math.floor(rnd() * 2);
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const wet = new THREE.Color(0x121a20);
  const mid = new THREE.Color(0x2c3740);
  const top = new THREE.Color(0x51606b);
  const col = new THREE.Color();
  const base = new THREE.DodecahedronGeometry(1, 0);
  const mat4 = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const euler = new THREE.Euler();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  for (let p = 0; p < parts; p++) {
    const main = p === 0;
    const ang = rnd() * Math.PI * 2;
    const off = main ? 0 : (0.26 + rnd() * 0.24) * radius;
    const topY = main ? height : height * (0.36 + rnd() * 0.44);
    const bottomY = -2.4 - rnd() * 1.4;
    const sx = main ? radius * (0.5 + rnd() * 0.2) : radius * (0.26 + rnd() * 0.18);
    const sz = main ? radius * (0.5 + rnd() * 0.2) : radius * (0.24 + rnd() * 0.18);
    const sy = (topY - bottomY) * 0.55;
    const cy = (topY + bottomY) * 0.5;
    // Direction-hashed bulge keeps duplicated polyhedron vertices welded.
    const g = base.clone();
    const ga = g.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < ga.count; i++) {
      const vx = ga.getX(i);
      const vy = ga.getY(i);
      const vz = ga.getZ(i);
      const bump =
        1 +
        0.14 * Math.sin(vx * 5.3 + vy * 3.1 + seed * 0.001) +
        0.11 * Math.sin(vz * 4.7 - vy * 2.3 + p * 1.7);
      ga.setXYZ(i, vx * bump, vy * bump, vz * bump);
    }
    g.computeVertexNormals();
    euler.set((rnd() - 0.5) * 0.45, rnd() * Math.PI * 2, (rnd() - 0.5) * 0.45);
    quat.setFromEuler(euler);
    pos.set(Math.cos(ang) * off, cy, Math.sin(ang) * off);
    scl.set(sx, sy, sz);
    mat4.compose(pos, quat, scl);
    g.applyMatrix4(mat4);
    const gp = g.getAttribute('position') as THREE.BufferAttribute;
    const gn = g.getAttribute('normal') as THREE.BufferAttribute;
    for (let i = 0; i < gp.count; i++) {
      const x = gp.getX(i);
      const y = gp.getY(i);
      const z = gp.getZ(i);
      positions.push(x, y, z);
      normals.push(gn.getX(i), gn.getY(i), gn.getZ(i));
      const h = (y + 1.5) / (height + 1.5);
      if (h < 0.3) col.copy(wet).lerp(mid, Math.max(0, h / 0.3));
      else col.copy(mid).lerp(top, Math.min(1, (h - 0.3) / 0.55));
      colors.push(col.r, col.g, col.b);
    }
    g.dispose();
  }
  base.dispose();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeBoundingSphere();
  return geo;
}

const tmpColorA = new THREE.Color();
const tmpColorB = new THREE.Color();
const tmpColorC = new THREE.Color();

function mixColor(out: THREE.Color, a: THREE.Color, b: THREE.Color, t: number): THREE.Color {
  return out.copy(a).lerp(b, t);
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smooth01(t: number): number {
  return t * t * (3 - 2 * t);
}

export function readViewportSize(): {
  width: number;
  height: number;
  source: 'visualViewport' | 'window';
} {
  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  // Pinch-zoom scales visualViewport; keep layout px so renderer/camera match DOM HUD.
  if (
    vv &&
    Math.abs(vv.scale - 1) < 0.01 &&
    Number.isFinite(vv.width) &&
    Number.isFinite(vv.height) &&
    vv.width > 0 &&
    vv.height > 0
  ) {
    return { width: vv.width, height: vv.height, source: 'visualViewport' };
  }
  return {
    width: typeof window !== 'undefined' ? window.innerWidth : 1,
    height: typeof window !== 'undefined' ? window.innerHeight : 1,
    source: 'window',
  };
}

export interface GameViewOptions {
  /** Optional horizontal framing cap (Quick-only opt-in); null keeps the original duel FOV. */
  maxDuelAspect?: number | null;
}

export class GameView {
  readonly renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private ocean: OceanHandle;
  private sky: SkyHandle;
  private hemi: THREE.HemisphereLight;
  private sun: THREE.DirectionalLight;
  private fog: THREE.Fog;
  private waves: WaveSet;
  private duelShips: { player: TallShipVisual; enemy: TallShipVisual } | null = null;
  private duelFlagAtlas: CountryFlagAtlas | null = null;
  private duelCountryFlags: { player: string | null; enemy: string | null } = { player: null, enemy: null };
  private duelGhost: TallShipVisual | null = null;
  private duelGhostMat: THREE.MeshBasicMaterial | null = null;
  private duelGhostLineMat: THREE.LineBasicMaterial | null = null;
  private duelGhostSample: GhostSample | null = null;
  private shellPool: THREE.Mesh[] = [];
  private wakeAccumDuel = [0, 0];
  private sprayAccumDuel = [0, 0];
  private smokeAccumDuel = [0, 0];
  private fireAccumDuel = [0, 0];
  private sinkFxDone = [false, false];
  private tmpVec = new THREE.Vector3();
  private tmpVec2 = new THREE.Vector3();
  private fx: FxSystem | null = null;
  private postfx: PostFX | null = null;
  private cues: VfxCues = createVfxCues();
  private baseExposure = 1.08;
  private visualSeed = 1;
  private rand: () => number = mulberry32(1);
  private lastStormField: StormField;
  private lastDuelTime = 0;
  private lastAmpScale = 0.9;
  private fxEventSeq = 0;
  private rimLight!: THREE.DirectionalLight;
  private flashLight!: THREE.DirectionalLight;
  private pointLights: THREE.PointLight[] = [];
  private muzzleLightT = [0, 0];
  private muzzleLightPower = [1, 1];
  private recoil = [
    { roll: 0, pitch: 0, y: 0 },
    { roll: 0, pitch: 0, y: 0 },
  ];
  private enemyFuseAccum = 0;
  private blastFlash = 0;
  private stormWallUniforms: { uTime: { value: number }; uAlert: { value: number }; uFlash: { value: number }; uFogColor: { value: THREE.Color } } | null = null;
  private rainLines: THREE.LineSegments | null = null;
  private rainLinePositions: Float32Array | null = null;
  private rainDrops: Float32Array | null = null;
  private skyLightning: LightningRibbon | null = null;
  private strikeLightning: LightningRibbon | null = null;
  private wakePlayer: WakeRibbon | null = null;
  private wakeEnemy: WakeRibbon | null = null;
  private waterImpact: WaterImpactSystem | null = null;
  private volumePlume: VolumePlumeSystem | null = null;
  private plumeShips: [PlumeShipState, PlumeShipState] | null = null;
  private duelCamSide = 1;
  private duelLow = false;
  private reefGroup: THREE.Group;
  private reefRockMat: THREE.MeshStandardMaterial;
  private reefFoamMat: THREE.MeshBasicMaterial;
  private reefFoamGeo: THREE.RingGeometry;
  private reefClusters: { rock: THREE.Mesh; foam: THREE.Mesh; x: number; z: number; radius: number }[] = [];
  private reefSource: readonly Reef[] | null = null;
  private reefCount = 0;
  private reefSignature = '';
  private zoneGroup!: THREE.Group;
  private zoneRing!: THREE.Mesh;
  private zoneDisc!: THREE.Mesh;
  private zoneInner!: THREE.Mesh;
  private zoneBeam!: THREE.Mesh;
  private extraZone: { group: THREE.Group; ring: THREE.Mesh; disc: THREE.Mesh; inner: THREE.Mesh; beam: THREE.Mesh } | null = null;
  private zoneRingMat!: THREE.MeshBasicMaterial;
  private zoneDiscMat!: THREE.MeshBasicMaterial;
  private zoneInnerMat!: THREE.MeshBasicMaterial;
  private zoneBeamMat!: THREE.ShaderMaterial;
  private strikeGroup!: THREE.Group;
  private strikeColumn!: THREE.Mesh;
  private strikeColumnMat!: THREE.MeshBasicMaterial;
  private strikeRing!: THREE.Mesh;
  private strikeRingMat!: THREE.MeshBasicMaterial;
  private strikeFlash = 0;
  private strikeRingBase = LIGHTNING_RADIUS;
  private strikeSeed = 0;
  private duelEnv: ShipEnv = {
    time: 0,
    flash: 0,
    keyDir: new THREE.Vector3(0.35, 0.55, -0.65).normalize(),
    keyColor: new THREE.Color(0xb4cde2),
    rimDir: DUEL_MOON_DIR.clone(),
    rimColor: new THREE.Color(0x74a6d0),
    ambient: new THREE.Color(0x3a4a58),
    fogColor: new THREE.Color(0x263b4b),
    fogDensity: 0.0018,
    flashColor: new THREE.Color(0xdceaff),
    windSpeed: 1,
  };

  private camPos = new THREE.Vector3();
  private camTarget = new THREE.Vector3();
  private shake = 0;
  private sunDir = new THREE.Vector3(0.35, 0.55, -0.65).normalize();
  private duelCameraMode: DuelCameraMode = 'chase';
  private duelLookYaw = 0;
  private duelZoom = 1;
  private duelLookYawSm = 0;
  private duelZoomSm = 1;
  private duelEnemyDist = 0;
  private duelFov = 57;
  private duelMaxAspect: number | null = null;
  private fovKickSm = 0;
  private duelShakeTime = 0;
  private duelQualityTier: DuelQualityTier = 'high';
  private duelReduceMotion = false;
  private duelShakeScale = 1;
  private resizeTimer: number | null = null;
  private lastResizeWidth = 0;
  private lastResizeHeight = 0;
  private lastResizeDpr = 0;
  private resizeCount = 0;
  private contextLost = false;
  private disposed = false;
  private lastRenderPath: 'none' | 'direct' | 'postfx' = 'none';
  onContextLost: (() => void) | null = null;
  onContextRestored: (() => void) | null = null;
  private readonly handleContextLost = (event: Event): void => {
    event.preventDefault();
    if (this.contextLost) return;
    this.contextLost = true;
    this.lastRenderPath = 'none';
    this.onContextLost?.();
  };
  private readonly handleContextRestored = (): void => {
    this.contextLost = false;
    this.applyDuelQuality();
    this.onContextRestored?.();
  };

  constructor(canvas: HTMLCanvasElement, waves: WaveSet, visualSeed = 1, options?: GameViewOptions) {
    const maxAspect = options?.maxDuelAspect;
    this.duelMaxAspect = typeof maxAspect === 'number' && Number.isFinite(maxAspect) && maxAspect > 0 ? maxAspect : null;
    this.waves = waves;
    this.visualSeed = Number.isFinite(visualSeed) ? visualSeed >>> 0 : 1;
    this.rand = mulberry32((this.visualSeed ^ SCENE_RNG_SALT) >>> 0);
    this.lastStormField = sampleStormField(this.waves, 0, 0.15, false);
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    const initialSize = readViewportSize();
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.setSize(initialSize.width, initialSize.height);
    this.lastResizeWidth = initialSize.width;
    this.lastResizeHeight = initialSize.height;
    this.lastResizeDpr = this.renderer.getPixelRatio();
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.fog = new THREE.Fog(PALETTE_CALM.fog, 120, 1500);
    this.scene.fog = this.fog;

    this.camera = new THREE.PerspectiveCamera(
      62,
      initialSize.width / initialSize.height,
      0.3,
      5000,
    );

    this.hemi = new THREE.HemisphereLight(0x8aa6bd, 0x0a141c, 0.6);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0x9fb8cc, 0.6);
    this.sun.position.copy(this.sunDir).multiplyScalar(100);
    this.scene.add(this.sun);

    this.ocean = createOcean(waves);
    this.scene.add(this.ocean.mesh);

    this.sky = createSky();
    this.scene.add(this.sky.mesh);

    // Duel reef visuals (empty until resetCameraDuel receives reefs).
    this.reefGroup = new THREE.Group();
    this.scene.add(this.reefGroup);
    this.reefRockMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.04,
      flatShading: true,
    });
    this.reefFoamGeo = new THREE.RingGeometry(0.62, 1.12, 28);
    this.reefFoamMat = new THREE.MeshBasicMaterial({
      color: 0xa9deea,
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
      fog: false,
    });

    window.addEventListener('resize', this.scheduleResize);
    window.addEventListener('orientationchange', this.scheduleResize);
    window.visualViewport?.addEventListener('resize', this.scheduleResize);
    this.renderer.domElement.addEventListener('webglcontextlost', this.handleContextLost, false);
    this.renderer.domElement.addEventListener('webglcontextrestored', this.handleContextRestored, false);
  }

  private readonly scheduleResize = (): void => {
    if (this.resizeTimer !== null) window.clearTimeout(this.resizeTimer);
    this.resizeTimer = window.setTimeout(() => {
      this.resizeTimer = null;
      this.onResize();
    }, RESIZE_DEBOUNCE_MS);
  };

  getLayoutInfo(): {
    canvas: { width: number; height: number; clientWidth: number; clientHeight: number };
    renderer: { width: number; height: number; pixelRatio: number };
    cameraAspect: number;
    resizeCount: number;
  } {
    const canvas = this.renderer.domElement;
    return {
      canvas: {
        width: canvas.width,
        height: canvas.height,
        clientWidth: canvas.clientWidth,
        clientHeight: canvas.clientHeight,
      },
      renderer: {
        width: canvas.width,
        height: canvas.height,
        pixelRatio: this.renderer.getPixelRatio(),
      },
      cameraAspect: this.camera.aspect,
      resizeCount: this.resizeCount,
    };
  }

  private clampDuelFov(fov: number): number {
    if (this.duelMaxAspect === null) return fov;
    const aspect = this.camera.aspect;
    if (!Number.isFinite(aspect) || aspect <= 0 || aspect <= this.duelMaxAspect) return fov;
    const half = (Math.max(1, Math.min(170, fov)) * Math.PI) / 360;
    return (Math.atan(Math.tan(half) * (this.duelMaxAspect / aspect)) * 360) / Math.PI;
  }

  getDuelFramingInfo(): {
    aspect: number;
    fov: number;
    maxDuelAspect: number | null;
    horizontalSpanFactor: number;
    verticalSpanFactor: number;
    resizeCount: number;
  } {
    const aspect = this.camera.aspect;
    const fov = this.camera.fov;
    const verticalSpanFactor = Math.tan((fov * Math.PI) / 360);
    return {
      aspect,
      fov,
      maxDuelAspect: this.duelMaxAspect,
      horizontalSpanFactor: verticalSpanFactor * aspect,
      verticalSpanFactor,
      resizeCount: this.resizeCount,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.duelShips?.player.dispose();
    this.duelShips?.enemy.dispose();
    this.duelGhost?.dispose();
    this.duelShips = null;
    this.duelGhost = null;
    this.duelFlagAtlas = null;
    this.duelCountryFlags = { player: null, enemy: null };
    if (this.resizeTimer !== null) {
      window.clearTimeout(this.resizeTimer);
      this.resizeTimer = null;
    }
    window.removeEventListener('resize', this.scheduleResize);
    window.removeEventListener('orientationchange', this.scheduleResize);
    window.visualViewport?.removeEventListener('resize', this.scheduleResize);
    this.renderer.domElement.removeEventListener('webglcontextlost', this.handleContextLost, false);
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.handleContextRestored, false);
    this.postfx?.dispose();
    this.postfx = null;
    this.volumePlume?.dispose();
    this.volumePlume = null;
    this.fx?.dispose();
    this.fx = null;
    this.skyLightning?.dispose();
    this.strikeLightning?.dispose();
    this.wakePlayer?.dispose();
    this.wakeEnemy?.dispose();
    this.waterImpact?.dispose();
    this.clearReefs();
    this.reefRockMat.dispose();
    this.reefFoamGeo.dispose();
    this.reefFoamMat.dispose();
    disposeSky(this.sky);
    disposeOcean(this.ocean);
    disposeTextureCache();
    this.renderer.dispose();
  }

  supportsHighPostfx(): boolean {
    return postfxSupported(this.renderer);
  }

  private duelTierDpr(tier: DuelQualityTier): number {
    return qualityDpr(tier, typeof window !== 'undefined' ? window.devicePixelRatio : 1);
  }

  private duelTierAnisotropy(tier: DuelQualityTier): number {
    const max = this.renderer.capabilities.getMaxAnisotropy();
    return Math.min(qualityAnisotropy(tier), Number.isFinite(max) && max > 0 ? max : 1);
  }

  private emitCue(kind: VfxCueKind, amount: number): void {
    if (this.duelQualityTier !== 'high') return;
    addCue(this.cues, kind, amount, this.duelReduceMotion);
  }

  private applyDuelQuality(): void {
    if (this.contextLost) return;
    const tier = this.duelQualityTier;
    const dpr = this.duelTierDpr(tier);
    const size = readViewportSize();
    const resized =
      this.lastResizeWidth > 0 &&
      (Math.abs(size.width - this.lastResizeWidth) >= 0.5 ||
        Math.abs(size.height - this.lastResizeHeight) >= 0.5 ||
        dpr !== this.lastResizeDpr);
    if (resized) this.resizeCount++;
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(size.width, size.height);
    this.camera.aspect = size.width / size.height;
    if (this.duelMaxAspect !== null) {
      this.camera.fov = this.clampDuelFov(this.duelFov);
    }
    this.camera.updateProjectionMatrix();
    this.lastResizeWidth = size.width;
    this.lastResizeHeight = size.height;
    this.lastResizeDpr = dpr;
    setTextureAnisotropy(this.duelTierAnisotropy(tier));
    setSkyLod(this.sky, tier);
    setOceanLod(this.ocean, tier);
    const low = tier === 'low';
    if (low !== this.duelLow) {
      this.duelLow = low;
      this.reefSignature = '';
    }
    this.fx?.setTier(tier);
    this.skyLightning?.setTier(tier);
    this.strikeLightning?.setTier(tier);
    this.wakePlayer?.setTier(tier);
    this.wakeEnemy?.setTier(tier);
    this.waterImpact?.setTier(tier);
    this.volumePlume?.setTier(tier);
    const wantPost = tier === 'high';
    if (!wantPost) {
      resetCues(this.cues);
      if (this.postfx) {
        this.postfx.dispose();
        this.postfx = null;
      }
      if (this.volumePlume) {
        this.volumePlume.dispose();
        this.volumePlume = null;
      }
      this.fx?.setSoftDepth(false, null, 1, 1, this.camera.near, this.camera.far);
    } else if (this.duelShips) {
      if (!this.volumePlume) {
        try {
          this.volumePlume = new VolumePlumeSystem(this.scene);
        } catch {
          this.volumePlume = null;
        }
      }
      if (!this.postfx && this.supportsHighPostfx()) {
        try {
          this.postfx = new PostFX(this.renderer, this.scene, this.camera, this.fx);
        } catch {
          this.postfx = null;
        }
      }
    }
    if (this.postfx) {
      this.postfx.setSize(size.width, size.height, this.renderer.getPixelRatio());
      this.postfx.setEnabled(wantPost);
    }
    this.syncPlumeSoft();
  }

  private syncPlumeSoft(): void {
    this.volumePlume?.setSoftDepth(this.postfx ? this.postfx.getSoftDepth() : null);
  }

  setDuelQuality(tier: DuelQualityTier): void {
    if (tier !== 'high' && tier !== 'medium' && tier !== 'low') tier = 'high';
    this.duelQualityTier = tier;
    this.applyDuelQuality();
  }

  getDuelQuality(): {
    tier: DuelQualityTier;
    pixelRatio: number;
    postfx: boolean;
    anisotropy: number;
    contextLost: boolean;
    renderPath: 'none' | 'direct' | 'postfx';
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
  } {
    return {
      tier: this.duelQualityTier,
      pixelRatio: this.renderer.getPixelRatio(),
      postfx: this.duelQualityTier === 'high' && this.postfx !== null,
      anisotropy: getTextureAnisotropy(),
      contextLost: this.contextLost,
      renderPath: this.lastRenderPath,
      lod: {
        skyWidthSegments: this.sky.widthSegments,
        skyHeightSegments: this.sky.heightSegments,
        skyCloudOctaves: this.sky.cloudOctaves,
        skyScudOctaves: this.sky.scudOctaves,
        oceanRings: this.ocean.rings,
        oceanSectors: this.ocean.sectors,
        oceanVertices: (this.ocean.mesh.geometry.getAttribute('position') as THREE.BufferAttribute).count,
        skyVertices: (this.sky.mesh.geometry.getAttribute('position') as THREE.BufferAttribute).count,
      },
    };
  }

  setVisualSeed(seed: number): void {
    this.visualSeed = Number.isFinite(seed) ? seed >>> 0 : 1;
    this.rand = mulberry32((this.visualSeed ^ SCENE_RNG_SALT) >>> 0);
    this.fx?.setSeed(this.visualSeed);
    const drops = this.rainDrops;
    if (drops) {
      for (let i = 0; i < drops.length; i += 3) {
        drops[i] = (this.rand() - 0.5) * 90;
        drops[i + 1] = (this.rand() - 0.5) * 40;
        drops[i + 2] = -55 + (this.rand() - 0.5) * 90;
      }
    }
  }

  getDuelFxTelemetry(): {
    enabled: boolean;
    tier: DuelQualityTier;
    low: boolean;
    seed: number;
    eventSeq: number;
    particles: { alpha: number; add: number; pending: number };
    wind: { dirX: number; dirZ: number; gust: number; speed: number; windX: number; windZ: number };
    lightning: { skyActive: boolean; skyTimer: number; strikeT: number };
    wake: { player: number; enemy: number };
    cues: { bloomSpike: number; exposureBoost: number; whiteout: number };
    softDepth: { available: boolean; enabled: boolean; width: number; height: number };
    waterImpact: {
      crownPool: number;
      ringPool: number;
      activeCrowns: number;
      activeRings: number;
      segments: number;
      crownRows: number;
    };
    volumePlume: {
      available: boolean;
      failed: boolean;
      enabled: boolean;
      active: number;
      steps: number;
      pool: number;
    };
  } {
    const f = this.lastStormField;
    return {
      enabled: this.fx !== null,
      tier: this.duelQualityTier,
      low: this.duelLow,
      seed: this.visualSeed,
      eventSeq: this.fxEventSeq,
      particles: this.fx ? this.fx.getFxCounts() : { alpha: 0, add: 0, pending: 0 },
      wind: {
        dirX: f.dirX,
        dirZ: f.dirZ,
        gust: f.gust,
        speed: f.speed,
        windX: f.windX,
        windZ: f.windZ,
      },
      lightning: {
        skyActive: this.skyLightning ? this.skyLightning.isActive() : false,
        skyTimer: this.skyLightning ? this.skyLightning.remaining() : 0,
        strikeT: this.strikeLightning ? this.strikeLightning.remaining() : 0,
      },
      wake: {
        player: this.wakePlayer ? this.wakePlayer.sampleCount() : 0,
        enemy: this.wakeEnemy ? this.wakeEnemy.sampleCount() : 0,
      },
      cues: {
        bloomSpike: this.cues.bloomSpike,
        exposureBoost: this.cues.exposureBoost,
        whiteout: this.cues.whiteout,
      },
      softDepth: this.postfx
        ? this.postfx.getSoftInfo()
        : { available: false, enabled: false, width: 0, height: 0 },
      waterImpact: this.waterImpact
        ? this.waterImpact.getInfo()
        : { crownPool: 0, ringPool: 0, activeCrowns: 0, activeRings: 0, segments: 0, crownRows: 0 },
      volumePlume: this.volumePlume
        ? this.volumePlume.getInfo()
        : { available: false, failed: false, enabled: false, active: 0, steps: 0, pool: 0 },
    };
  }

  triggerDuelFxEvent(name: string, params: DuelFxEventParams = {}): { accepted: boolean; eventSeq: number } {
    const reject = (): { accepted: boolean; eventSeq: number } => ({
      accepted: false,
      eventSeq: this.fxEventSeq,
    });
    if (name !== 'broadside' && name !== 'explosion' && name !== 'splash' && name !== 'strike' && name !== 'skybolt') {
      return reject();
    }
    for (const value of [params.x, params.y, params.z, params.scale, params.yaw]) {
      if (value !== undefined && !Number.isFinite(value)) return reject();
    }
    if (params.side !== undefined && params.side !== 1 && params.side !== -1) return reject();
    const x = params.x ?? 0;
    const z = params.z ?? 0;
    const y = params.y ?? sampleWave(this.waves, x, z, this.lastDuelTime, this.lastAmpScale).y;
    const scale = Math.max(0.25, Math.min(3, params.scale ?? 1));
    const yaw = params.yaw ?? 0;
    const side: 1 | -1 = params.side === -1 ? -1 : 1;
    const before = this.fxEventSeq;
    if (name === 'broadside') this.broadsideFx({ x, y, z, yaw, side: 'player' }, side, false);
    else if (name === 'explosion') this.explosionFx(x, y, z, 35 * scale);
    else if (name === 'splash') this.splashFx(x, y, z, scale);
    else if (name === 'strike') this.lightningStrikeFx(x, y, z, LIGHTNING_RADIUS);
    else this.triggerLightning();
    if (this.fxEventSeq === before) this.fxEventSeq++;
    return { accepted: true, eventSeq: this.fxEventSeq };
  }

  setDuelCamera(mode: DuelCameraMode, lookYaw: number, zoom: number): void {
    if (mode !== 'chase' && mode !== 'wide' && mode !== 'tactical') mode = 'chase';
    this.duelCameraMode = mode;
    this.duelLookYaw = Number.isFinite(lookYaw)
      ? Math.max(-Math.PI / 3, Math.min(Math.PI / 3, lookYaw))
      : 0;
    this.duelZoom = Number.isFinite(zoom) ? Math.max(0.75, Math.min(1.35, zoom)) : 1;
  }

  setDuelComfort(reduceMotion: boolean, shakeScale: number): void {
    const next = Number.isFinite(shakeScale) ? Math.max(0, Math.min(1, shakeScale)) : 1;
    const prev = this.duelShakeScale;
    this.duelReduceMotion = !!reduceMotion;
    this.duelShakeScale = next;
    if (this.duelReduceMotion) {
      clampCuesReduced(this.cues);
      this.shake = 0;
      this.fovKick = 0;
      this.fovKickSm = 0;
      for (const r of this.recoil) {
        r.roll = 0;
        r.pitch = 0;
        r.y = 0;
      }
      this.camera.fov = this.clampDuelFov(this.duelFov);
      this.camera.updateProjectionMatrix();
    } else if (prev > 0 && next !== prev) {
      this.shake = Math.min(0.65, this.shake * (next / prev));
    }
  }

  private onResize(): void {
    if (this.contextLost) return;
    const size = readViewportSize();
    const dpr = this.duelTierDpr(this.duelQualityTier);
    if (
      Math.abs(size.width - this.lastResizeWidth) < 0.5 &&
      Math.abs(size.height - this.lastResizeHeight) < 0.5 &&
      dpr === this.lastResizeDpr
    ) {
      return;
    }
    this.resizeCount++;
    this.lastResizeWidth = size.width;
    this.lastResizeHeight = size.height;
    this.lastResizeDpr = dpr;
    this.camera.aspect = size.width / size.height;
    if (this.duelMaxAspect !== null) {
      this.camera.fov = this.clampDuelFov(this.duelFov);
    }
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(size.width, size.height);
    if (this.postfx) {
      this.postfx.setSize(size.width, size.height, this.renderer.getPixelRatio());
    }
    this.syncPlumeSoft();
  }

  private renderFrame(): void {
    if (this.contextLost) return;
    const high = this.duelQualityTier === 'high';
    this.renderer.toneMappingExposure = this.baseExposure * (high ? 1 + this.cues.exposureBoost : 1);
    const post = this.postfx;
    if (post && high) {
      this.lastRenderPath = 'postfx';
      post.setCues(this.cues);
      post.render();
    } else {
      this.lastRenderPath = 'direct';
      this.renderer.render(this.scene, this.camera);
    }
  }

  snapshot(): HTMLCanvasElement {
    this.renderFrame();
    return this.renderer.domElement;
  }

  addShake(amount: number): void {
    if (this.duelReduceMotion) return;
    this.shake = Math.min(0.65, this.shake + amount * this.duelShakeScale);
  }

  private updateEnvironment(
    dt: number,
    time: number,
    storm: number,
    ampScale: number,
    flash: number,
    cx: number,
    cz: number,
    tempest = false,
  ): void {
    const field = this.lastStormField;
    const stormDuel = storm * field.tempestMul;
    const stormMix = Math.min(1, stormDuel);
    mixColor(tmpColorA, PALETTE_CALM.top, PALETTE_DUEL.top, stormMix);
    mixColor(tmpColorB, PALETTE_CALM.horizon, PALETTE_DUEL.horizon, stormMix);
    mixColor(tmpColorC, PALETTE_CALM.fog, PALETTE_DUEL.fog, stormMix);
    mixColor(this.ocean.uniforms.uDeep.value, PALETTE_CALM.deep, PALETTE_DUEL.deep, stormMix);
    mixColor(this.ocean.uniforms.uShallow.value, PALETTE_CALM.shallow, PALETTE_DUEL.shallow, stormMix);
    if (tempest) {
      tmpColorA.multiplyScalar(0.84);
      tmpColorB.multiplyScalar(0.84);
      tmpColorC.multiplyScalar(0.84);
      this.ocean.uniforms.uDeep.value.multiplyScalar(0.84);
      this.ocean.uniforms.uShallow.value.multiplyScalar(0.84);
    }
    this.fog.near = tempest ? 20 : 26;
    this.fog.far = tempest ? 240 : 330;
    this.baseExposure = (1.04 + 0.16 * stormMix) * (tempest ? 0.88 : 1);
    this.fog.color.copy(tmpColorC);
    this.ocean.uniforms.uSkyTop.value.copy(tmpColorA);
    this.ocean.uniforms.uSkyHorizon.value.copy(tmpColorB);
    this.ocean.uniforms.uFogColor.value.copy(tmpColorC);
    this.ocean.uniforms.uSunDir.value.copy(this.sunDir);
    this.ocean.uniforms.uSunColor.value.setHex(0xb8d2ea);
    this.ocean.uniforms.uTime.value = time;
    this.ocean.uniforms.uStorm.value = ampScale;
    this.ocean.uniforms.uCenter.value.set(cx, cz);
    this.ocean.uniforms.uWind.value.set(field.dirX, field.dirZ);
    this.ocean.uniforms.uFlash.value = flash;
    this.ocean.uniforms.uFlashDir.value.copy(DUEL_MOON_DIR);
    this.ocean.uniforms.uSSSColor.value.setHex(0x1b6f73);
    this.ocean.uniforms.uFoamColor.value.setHex(0xb4c4c8);

    this.sky.uniforms.uTop.value.copy(tmpColorA);
    this.sky.uniforms.uHorizon.value.copy(tmpColorB);
    this.sky.uniforms.uFogColor.value.copy(tmpColorC);
    this.sky.uniforms.uTime.value = time;
    this.sky.uniforms.uStorm.value = stormMix;
    this.sky.uniforms.uFlash.value = flash;
    this.sky.uniforms.uFlashColor.value.setHex(0xdceaff);
    this.sky.uniforms.uMoonDir.value.copy(DUEL_MOON_DIR);
    this.sky.uniforms.uMoonColor.value.setHex(0xbfd9ff);
    this.sky.uniforms.uMoonStrength.value = 0.35 + 0.72 * stormDuel;
    this.sky.mesh.position.copy(this.camera.position);

    this.hemi.color.setHex(0x8aa8c2);
    this.hemi.groundColor.setHex(0x12222c);
    this.hemi.intensity = 1.05 - 0.2 * stormDuel + 0.6 * flash;
    this.sun.color.copy(DUEL_KEY_COLOR);
    this.sun.intensity = (2.6 - 0.5 * stormDuel) * (1 - 0.35 * flash);
    if (this.rimLight) {
      this.rimLight.color.copy(DUEL_RIM_COLOR);
      this.rimLight.intensity = 0.5 + 1.2 * stormDuel + 1.5 * flash;
      this.rimLight.position.copy(DUEL_MOON_DIR).multiplyScalar(100);
    }
    if (this.flashLight) {
      this.flashLight.color.copy(DUEL_FLASH_COLOR);
      this.flashLight.intensity = 4.5 * flash;
    }

    // Rain line streaks around the camera.
    const rl = this.rainLines;
    const drops = this.rainDrops;
    const linePos = this.rainLinePositions;
    if (!rl || !drops || !linePos) return;
    const rlMat = rl.material as THREE.LineBasicMaterial;
    rlMat.opacity = 0.14 + stormDuel * 0.2 + flash * 0.35;
    rlMat.color.setRGB(0.62 + flash * 0.35, 0.74 + flash * 0.3, 0.82 + flash * 0.25);
    const fall = 30 + stormDuel * 8;
    const windX = field.windX * STORM_RAIN_WIND_BASE;
    const windZ = field.windZ * STORM_RAIN_WIND_BASE;
    const camX = this.camera.position.x;
    const camY = this.camera.position.y;
    const camZ = this.camera.position.z;
    const tail = 0.05;
    for (let i = 0; i < drops.length; i += 3) {
      drops[i] += windX * dt;
      drops[i + 1] -= fall * dt;
      drops[i + 2] += windZ * dt;
      if (
        drops[i + 1] < camY - 12 ||
        Math.abs(drops[i] - camX) > 52 ||
        Math.abs(drops[i + 2] - camZ) > 52
      ) {
        drops[i] = camX + (this.rand() - 0.5) * 90;
        drops[i + 1] = camY + 8 + this.rand() * 28;
        drops[i + 2] = camZ + (this.rand() - 0.5) * 90;
      }
      const o = (i / 3) * 6;
      linePos[o] = drops[i];
      linePos[o + 1] = drops[i + 1];
      linePos[o + 2] = drops[i + 2];
      linePos[o + 3] = drops[i] - windX * tail;
      linePos[o + 4] = drops[i + 1] + fall * tail;
      linePos[o + 5] = drops[i + 2] - windZ * tail;
    }
    const attr = rl.geometry.getAttribute('position') as THREE.BufferAttribute;
    attr.needsUpdate = true;
  }

  enableDuel(opts: { postfx?: boolean; low?: boolean } = {}): void {
    this.duelLow = !!opts.low;
    this.duelQualityTier = opts.low ? 'low' : opts.postfx === false ? 'medium' : 'high';
    setTextureAnisotropy(this.duelTierAnisotropy(this.duelQualityTier));
    this.duelCameraMode = 'chase';
    this.duelLookYaw = 0;
    this.duelZoom = 1;
    this.duelLookYawSm = 0;
    this.duelZoomSm = 1;
    this.duelEnemyDist = 0;
    this.duelFov = 57;
    if (this.duelMaxAspect !== null) this.camera.fov = this.clampDuelFov(57);
    this.fovKick = 0;
    this.fovKickSm = 0;
    this.duelShakeTime = 0;
    this.shake = 0;
    for (const r of this.recoil) {
      r.roll = 0;
      r.pitch = 0;
      r.y = 0;
    }
    this.duelGhostSample = null;
    if (this.duelGhost) this.duelGhost.group.visible = false;
    if (this.duelShips) {
      this.applyDuelQuality();
      return;
    }

    // Duel-only lights.
    this.rimLight = new THREE.DirectionalLight(0x74a6d0, 0);
    this.rimLight.position.copy(DUEL_MOON_DIR).multiplyScalar(100);
    this.scene.add(this.rimLight);
    this.flashLight = new THREE.DirectionalLight(0xdceaff, 0);
    this.flashLight.position.set(40, 120, 60);
    this.scene.add(this.flashLight);
    for (let i = 0; i < 4; i++) {
      const light = new THREE.PointLight(i < 2 ? 0xffd08a : 0xff8a3c, 0, i < 2 ? 46 : 30, 2);
      light.position.set(0, 10, -50);
      this.scene.add(light);
      this.pointLights.push(light);
    }

    this.fx = new FxSystem(this.scene, { tier: this.duelQualityTier }, this.visualSeed);
    this.waterImpact = new WaterImpactSystem(this.scene, this.duelQualityTier);
    const prevShaderError = this.renderer.debug.onShaderError;
    this.renderer.debug.onShaderError = (gl, program, vs, fs) => {
      this.volumePlume?.markFailed();
      if (prevShaderError) prevShaderError(gl, program, vs, fs);
    };

    const player = createTallShip('player');
    const enemy = createTallShip('enemy');
    this.scene.add(player.group);
    this.scene.add(enemy.group);
    this.duelShips = { player, enemy };

    // Read-only spectral replay of the recorded player path (shared basic materials, no textures/shadows).
    this.duelGhostMat = new THREE.MeshBasicMaterial({
      color: 0x7fe9ff,
      transparent: true,
      opacity: 0.26,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.duelGhostLineMat = new THREE.LineBasicMaterial({
      color: 0x7fe9ff,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const ghostMat = this.duelGhostMat;
    const ghostLineMat = this.duelGhostLineMat;
    const duelGhost = createTallShip('player');
    duelGhost.group.traverse((obj) => {
      if ((obj as THREE.Sprite).isSprite) {
        obj.visible = false;
        return;
      }
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.material = ghostMat;
        mesh.castShadow = false;
        mesh.receiveShadow = false;
      } else if ((obj as THREE.Line).isLine) {
        (obj as THREE.Line).material = ghostLineMat;
      }
    });
    duelGhost.group.visible = false;
    this.scene.add(duelGhost.group);
    this.duelGhost = duelGhost;

    this.setDuelEnemyKind('duel');
    this.applyDuelQuality();

    // Towering storm wall around the arena.
    this.stormWallUniforms = {
      uTime: { value: 0 },
      uAlert: { value: 0 },
      uFlash: { value: 0 },
      uFogColor: { value: new THREE.Color(0x263b4b) },
    };
    const wallGeo = new THREE.CylinderGeometry(ARENA_RADIUS, ARENA_RADIUS, 112, 128, 1, true);
    const wallMat = new THREE.ShaderMaterial({
      uniforms: this.stormWallUniforms,
      vertexShader: stormWallVert,
      fragmentShader: stormWallFrag,
      transparent: true,
      depthWrite: false,
      side: THREE.BackSide,
      fog: false,
    });
    const wall = new THREE.Mesh(wallGeo, wallMat);
    wall.position.y = 52;
    wall.frustumCulled = false;
    this.scene.add(wall);

    // Camera-following rain streaks.
    const rainCount = 1100;
    this.rainDrops = new Float32Array(rainCount * 3);
    this.rainLinePositions = new Float32Array(rainCount * 6);
    for (let i = 0; i < rainCount; i++) {
      const o = i * 3;
      this.rainDrops[o] = (this.rand() - 0.5) * 90;
      this.rainDrops[o + 1] = (this.rand() - 0.5) * 40;
      this.rainDrops[o + 2] = -55 + (this.rand() - 0.5) * 90;
    }
    const rainLineGeo = new THREE.BufferGeometry();
    rainLineGeo.setAttribute('position', new THREE.BufferAttribute(this.rainLinePositions, 3));
    const rainLineMat = new THREE.LineBasicMaterial({
      color: 0x9fbdd2,
      transparent: true,
      opacity: 0.3,
      depthWrite: false,
    });
    this.rainLines = new THREE.LineSegments(rainLineGeo, rainLineMat);
    this.rainLines.frustumCulled = false;
    this.scene.add(this.rainLines);

    // Sky lightning ribbon (procedural, instanced strands).
    this.skyLightning = new LightningRibbon(this.scene, 'sky', this.duelQualityTier);

    // Shells: bright tracer capsules aligned to velocity.
    const shellGeo = new THREE.CylinderGeometry(0.1, 0.16, 2.4, 6);
    const shellMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(3.0, 2.0, 1.0) });
    for (let i = 0; i < 48; i++) {
      const shell = new THREE.Mesh(shellGeo, shellMat);
      shell.visible = false;
      shell.frustumCulled = false;
      this.scene.add(shell);
      this.shellPool.push(shell);
    }

    // Lightning strike-zone telegraph (cyan-white, additive) + strike column/ring.
    const zoneSeg = opts.low ? 22 : 44;
    const zoneRingGeo = new THREE.TorusGeometry(1, 0.024, 6, zoneSeg);
    const zoneInnerGeo = new THREE.TorusGeometry(1, 0.04, 6, zoneSeg);
    const zoneDiscGeo = new THREE.CircleGeometry(1, opts.low ? 18 : 36);
    const zoneBeamGeo = new THREE.CylinderGeometry(0.55, 1, 1, opts.low ? 10 : 20, 1, true);
    this.zoneRingMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(1.5, 2.8, 3.5),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
      side: THREE.DoubleSide,
    });
    this.zoneDiscMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.7, 1.6, 2.2),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
      side: THREE.DoubleSide,
    });
    this.zoneInnerMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.2, 3.8, 4.6),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
      side: THREE.DoubleSide,
    });
    this.zoneBeamMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uOpacity: { value: 0 },
        uColor: { value: new THREE.Color(0.55, 0.88, 1.0) },
      },
      vertexShader: telegraphBeamVert,
      fragmentShader: telegraphBeamFrag,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.FrontSide,
    });
    this.zoneGroup = new THREE.Group();
    this.zoneGroup.visible = false;
    this.zoneRing = new THREE.Mesh(zoneRingGeo, this.zoneRingMat);
    this.zoneRing.rotation.x = -Math.PI / 2;
    this.zoneRing.position.y = 0.24;
    this.zoneRing.frustumCulled = false;
    this.zoneGroup.add(this.zoneRing);
    this.zoneDisc = new THREE.Mesh(zoneDiscGeo, this.zoneDiscMat);
    this.zoneDisc.rotation.x = -Math.PI / 2;
    this.zoneDisc.position.y = 0.18;
    this.zoneDisc.frustumCulled = false;
    this.zoneGroup.add(this.zoneDisc);
    this.zoneInner = new THREE.Mesh(zoneInnerGeo, this.zoneInnerMat);
    this.zoneInner.rotation.x = -Math.PI / 2;
    this.zoneInner.position.y = 0.3;
    this.zoneInner.frustumCulled = false;
    this.zoneGroup.add(this.zoneInner);
    this.zoneBeam = new THREE.Mesh(zoneBeamGeo, this.zoneBeamMat);
    this.zoneBeam.position.y = STRIKE_BEAM_HEIGHT * 0.5;
    this.zoneBeam.frustumCulled = false;
    this.zoneBeam.scale.set(LIGHTNING_RADIUS * 0.27, STRIKE_BEAM_HEIGHT, LIGHTNING_RADIUS * 0.27);
    this.zoneGroup.add(this.zoneBeam);
    this.scene.add(this.zoneGroup);
    // Second telegraph group (PvP paired lightning) shares the same geometry/materials/progress.
    const extraGroup = new THREE.Group();
    extraGroup.visible = false;
    const extraRing = new THREE.Mesh(zoneRingGeo, this.zoneRingMat);
    extraRing.rotation.x = -Math.PI / 2;
    extraRing.position.y = 0.24;
    extraRing.frustumCulled = false;
    extraGroup.add(extraRing);
    const extraDisc = new THREE.Mesh(zoneDiscGeo, this.zoneDiscMat);
    extraDisc.rotation.x = -Math.PI / 2;
    extraDisc.position.y = 0.18;
    extraDisc.frustumCulled = false;
    extraGroup.add(extraDisc);
    const extraInner = new THREE.Mesh(zoneInnerGeo, this.zoneInnerMat);
    extraInner.rotation.x = -Math.PI / 2;
    extraInner.position.y = 0.3;
    extraInner.frustumCulled = false;
    extraGroup.add(extraInner);
    const extraBeam = new THREE.Mesh(zoneBeamGeo, this.zoneBeamMat);
    extraBeam.position.y = STRIKE_BEAM_HEIGHT * 0.5;
    extraBeam.frustumCulled = false;
    extraBeam.scale.set(LIGHTNING_RADIUS * 0.27, STRIKE_BEAM_HEIGHT, LIGHTNING_RADIUS * 0.27);
    extraGroup.add(extraBeam);
    this.scene.add(extraGroup);
    this.extraZone = { group: extraGroup, ring: extraRing, disc: extraDisc, inner: extraInner, beam: extraBeam };

    this.strikeLightning = new LightningRibbon(this.scene, 'strike', this.duelQualityTier);
    this.strikeGroup = new THREE.Group();
    this.strikeGroup.visible = false;
    this.strikeColumnMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(1.8, 3.2, 4.4),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
      side: THREE.DoubleSide,
    });
    this.strikeColumn = new THREE.Mesh(
      new THREE.CylinderGeometry(0.45, 1, 1, opts.low ? 10 : 16, 1, true),
      this.strikeColumnMat,
    );
    this.strikeColumn.frustumCulled = false;
    this.strikeGroup.add(this.strikeColumn);
    this.strikeRingMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.4, 4.0, 4.8),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
      side: THREE.DoubleSide,
    });
    this.strikeRing = new THREE.Mesh(zoneRingGeo, this.strikeRingMat);
    this.strikeRing.rotation.x = -Math.PI / 2;
    this.strikeRing.frustumCulled = false;
    this.strikeGroup.add(this.strikeRing);
    this.scene.add(this.strikeGroup);
    this.wakePlayer = new WakeRibbon(this.scene, this.duelQualityTier, this.rand());
    this.wakeEnemy = new WakeRibbon(this.scene, this.duelQualityTier, this.rand());
  }

  /** Called when the storm is about to flash so the sky ribbon appears. */
  triggerLightning(): void {
    if (!this.skyLightning) return;
    const dir = this.tmpVec.subVectors(this.camTarget, this.camPos);
    dir.y = 0;
    if (dir.lengthSq() < 1) dir.set(0, 0, 1);
    dir.normalize();
    const yaw = Math.atan2(dir.x, dir.z) + (this.rand() - 0.5) * 1.1;
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    const dist = 620;
    const baseX = this.camPos.x + fx * dist;
    const baseZ = this.camPos.z + fz * dist;
    this.skyLightning.fire(
      buildLightningPlan({
        mode: 'sky',
        tier: this.duelQualityTier,
        seed: (this.rand() * 0x100000000) >>> 0,
        start: [baseX, 46, baseZ],
        end: [baseX, 486, baseZ],
        spread: 80,
      }),
    );
    if (this.flashLight) {
      this.flashLight.position.set(fx * 140 + rx * (this.rand() - 0.5) * 120, 160, fz * 140 + rz * (this.rand() - 0.5) * 120);
    }
    this.emitCue('bloomSpike', 0.16);
    this.emitCue('exposureBoost', 0.04);
  }

  resetDuelFx(): void {
    if (this.duelGhost) this.duelGhost.group.visible = false;
    this.duelGhostSample = null;
    this.fx?.reset();
    this.wakeAccumDuel = [0, 0];
    this.sprayAccumDuel = [0, 0];
    this.smokeAccumDuel = [0, 0];
    this.fireAccumDuel = [0, 0];
    this.sinkFxDone = [false, false];
    this.muzzleLightT = [0, 0];
    this.muzzleLightPower = [1, 1];
    for (const r of this.recoil) {
      r.roll = 0;
      r.pitch = 0;
      r.y = 0;
    }
    this.enemyFuseAccum = 0;
    this.blastFlash = 0;
    resetCues(this.cues);
    this.fovKick = 0;
    this.fovKickSm = 0;
    this.duelShakeTime = 0;
    this.strikeFlash = 0;
    this.fxEventSeq = 0;
    this.lastDuelTime = 0;
    this.lastAmpScale = 0.9;
    this.lastStormField = sampleStormField(this.waves, 0, 0.15, false);
    this.duelShips?.enemy.setFuseGlow(0);
    this.skyLightning?.reset();
    this.strikeLightning?.reset();
    this.wakePlayer?.reset();
    this.wakeEnemy?.reset();
    this.waterImpact?.reset();
    this.volumePlume?.reset();
    if (this.strikeGroup) {
      this.strikeGroup.visible = false;
      this.strikeColumnMat.opacity = 0;
      this.strikeRingMat.opacity = 0;
    }
    this.hideZone();
  }

  setDuelEnemyKind(kind: EnemyKind): void {
    this.duelShips?.enemy.setEnemyKind(kind);
    this.enemyFuseAccum = 0;
    this.duelShips?.enemy.setFuseGlow(0);
  }

  setDuelFlagAtlas(atlas: CountryFlagAtlas | null): void {
    this.duelFlagAtlas = atlas;
    this.applyDuelCountryFlags();
  }

  setDuelCountryFlags(flags: { player: string | null; enemy: string | null }): void {
    this.duelCountryFlags = { player: flags.player, enemy: flags.enemy };
    this.applyDuelCountryFlags();
  }

  private applyDuelCountryFlags(): void {
    if (!this.duelShips) return;
    this.duelShips.player.setCountryFlag(this.duelCountryFlags.player, this.duelFlagAtlas);
    this.duelShips.enemy.setCountryFlag(this.duelCountryFlags.enemy, this.duelFlagAtlas);
  }

  setDuelGhost(sample: GhostSample | null): void {
    this.duelGhostSample = sample
      ? { x: sample.x, y: sample.y, z: sample.z, yaw: sample.yaw, pitch: sample.pitch, roll: sample.roll }
      : null;
    if (!sample && this.duelGhost) this.duelGhost.group.visible = false;
  }

  duelRecoil(ship: ShipState, strength = 1, side?: BroadsideSide): void {
    if (this.duelReduceMotion) return;
    const r = this.recoil[ship.side === 'player' ? 0 : 1];
    // Explicit side is authoritative; reload comparison is a fallback for hits.
    const rollSign = side !== undefined ? side : ship.reloadPort >= ship.reloadStar ? 1 : -1;
    r.pitch = Math.min(0.07, r.pitch + 0.025 * strength);
    r.roll = Math.max(-0.09, Math.min(0.09, r.roll + rollSign * 0.045 * strength));
    r.y = Math.max(-0.65, r.y - 0.22 * strength);
  }

  hitKick(degrees: number): void {
    if (this.duelReduceMotion) return;
    this.fovKick = Math.max(0, Math.min(1.0, this.fovKick + degrees));
  }

  broadsideFx(ship: Pick<ShipState, 'x' | 'y' | 'z' | 'yaw' | 'side'>, side: 1 | -1, double = false): void {
    if (!this.fx) return;
    this.fx.broadside(ship.x, ship.y, ship.z, ship.yaw, side, ship.side, double);
    const idx = ship.side === 'player' ? 0 : 1;
    this.muzzleLightT[idx] = 0.1;
    this.muzzleLightPower[idx] = double ? 1.7 : 1;
    this.emitCue('bloomSpike', double ? 0.24 : 0.12);
    this.emitCue('exposureBoost', double ? 0.08 : 0.04);
    this.fxEventSeq++;
  }

  woodHitFx(ship: ShipState, x: number, y: number, z: number, rake = false): void {
    if (!this.fx) return;
    this.fxEventSeq++;
    let nx = x - ship.x;
    let nz = z - ship.z;
    const len = Math.hypot(nx, nz);
    if (len < 0.01) {
      nx = Math.cos(ship.yaw);
      nz = -Math.sin(ship.yaw);
    } else {
      nx /= len;
      nz /= len;
    }
    this.fx.woodHit(x, y, z, nx, nz, rake);
    this.emitCue('bloomSpike', rake ? 0.1 : 0.06);
    this.emitCue('exposureBoost', rake ? 0.03 : 0.02);
    if (ship.side === 'player') {
      this.hitKick(rake ? 1.6 : 0.9);
      this.addShake(rake ? 0.22 : 0.1);
    }
  }

  explosionFx(x: number, y: number, z: number, radius = 35): void {
    this.fx?.explosion(x, y, z, radius);
    this.waterImpact?.bigSplash('explosion', x, z, radius);
    this.fxEventSeq++;
    this.addShake(0.9);
    this.hitKick(1.5);
    this.blastFlash = Math.min(1, this.blastFlash + 0.85);
    this.emitCue('bloomSpike', 0.45);
    this.emitCue('exposureBoost', 0.18);
    this.emitCue('whiteout', 0.05);
  }

  splashFx(x: number, y: number, z: number, scale = 1): void {
    this.fx?.waterSplash(x, y, z, scale);
    this.emitCue('bloomSpike', 0.04);
    this.emitCue('exposureBoost', 0.01);
    this.fxEventSeq++;
  }

  /** Reef strike: bolt from the cloud deck to the zone, flash, shake and FOV kick. */
  lightningStrikeFx(x: number, y: number, z: number, radius = LIGHTNING_RADIUS): void {
    this.fx?.lightningStrike(x, y, z, radius);
    this.waterImpact?.bigSplash('strike', x, z, radius);
    this.fxEventSeq++;
    this.addShake(0.6);
    this.hitKick(0.9);
    this.strikeFlash = 1;
    this.emitCue('bloomSpike', 0.5);
    this.emitCue('exposureBoost', 0.2);
    this.emitCue('whiteout', 0.06);
    if (this.flashLight) this.flashLight.position.set(x + 34, 128, z + 44);
    if (this.strikeGroup) {
      this.hideZone();
      this.strikeRingBase = radius;
      this.strikeSeed = this.rand() * Math.PI * 2;
    }
    this.strikeLightning?.fire(
      buildLightningPlan({
        mode: 'strike',
        tier: this.duelQualityTier,
        seed: (this.rand() * 0x100000000) >>> 0,
        start: [x, y + STRIKE_BEAM_HEIGHT, z],
        end: [x, y, z],
        spread: radius * 0.5,
        widthScale: radius / LIGHTNING_RADIUS,
      }),
    );
    if (!this.strikeGroup) return;
    this.strikeColumn.position.set(x, y + STRIKE_BEAM_HEIGHT * 0.5, z);
    this.strikeColumn.scale.set(radius * 0.18, STRIKE_BEAM_HEIGHT, radius * 0.18);
    this.strikeRing.position.set(x, y + 0.3, z);
    this.strikeRing.scale.set(radius * 0.6, radius * 0.6, 1);
    this.strikeColumnMat.opacity = 0.85;
    this.strikeRingMat.opacity = 0.95;
    this.strikeGroup.visible = true;
  }

  /** Cannonball chipping a reef: small rock burst, faint shake. */
  reefShellFx(x: number, y: number, z: number): void {
    this.fx?.reefHit(x, y, z, 0.65);
    this.emitCue('bloomSpike', 0.03);
    this.emitCue('exposureBoost', 0.01);
    this.fxEventSeq++;
    this.addShake(0.06);
  }

  /** Ship grounding on a reef: heavier rock burst, dampened recoil, kick and shake. */
  reefShipFx(ship: ShipState, x: number, y: number, z: number): void {
    this.fx?.reefHit(x, y, z, 1.5);
    this.emitCue('bloomSpike', 0.12);
    this.emitCue('exposureBoost', 0.04);
    this.fxEventSeq++;
    this.duelRecoil(ship, 0.6);
    this.hitKick(0.8);
    this.addShake(ship.side === 'player' ? 0.35 : 0.18);
  }

  private syncReefs(reefs: readonly Reef[]): void {
    this.reefSource = reefs;
    this.reefCount = reefs.length;
    const sig = reefs
      .map((r) => `${r.x.toFixed(2)},${r.z.toFixed(2)},${r.radius.toFixed(2)},${r.height.toFixed(2)}`)
      .join(';');
    if (sig === this.reefSignature) return;
    this.reefSignature = sig;
    this.clearReefs();
    for (let i = 0; i < reefs.length; i++) {
      const reef = reefs[i];
      const rock = new THREE.Mesh(buildReefGeometry(reef, i, this.duelLow), this.reefRockMat);
      rock.position.set(reef.x, 0, reef.z);
      const foam = new THREE.Mesh(this.reefFoamGeo, this.reefFoamMat);
      foam.rotation.x = -Math.PI / 2;
      foam.position.set(reef.x, 0.16, reef.z);
      const s = reef.radius * 1.12;
      foam.scale.set(s, s, 1);
      this.reefGroup.add(rock);
      this.reefGroup.add(foam);
      this.reefClusters.push({ rock, foam, x: reef.x, z: reef.z, radius: reef.radius });
    }
  }

  private clearReefs(): void {
    for (const c of this.reefClusters) {
      this.reefGroup.remove(c.rock);
      this.reefGroup.remove(c.foam);
      c.rock.geometry.dispose();
    }
    this.reefClusters.length = 0;
  }

  private hideZone(): void {
    if (!this.zoneGroup) return;
    this.zoneGroup.visible = false;
    if (this.extraZone) this.extraZone.group.visible = false;
    this.zoneRingMat.opacity = 0;
    this.zoneDiscMat.opacity = 0;
    this.zoneInnerMat.opacity = 0;
    this.zoneBeamMat.uniforms.uOpacity.value = 0;
  }

  private fovKick = 0;

  resetCameraDuel(duel: DuelState): void {
    const p = duel.player;
    const fx = Math.sin(p.yaw);
    const fz = Math.cos(p.yaw);
    let rx = p.x - fx * 63;
    let rz = p.z - fz * 63;
    const maxR = ARENA_RADIUS - 5;
    const rr = Math.hypot(rx, rz);
    if (rr > maxR) {
      rx *= maxR / rr;
      rz *= maxR / rr;
    }
    this.camPos.set(rx, p.y + 23, rz);
    this.camTarget.set(p.x + fx * 18, p.y + 4, p.z + fz * 18);
    this.duelCameraMode = 'chase';
    this.duelLookYaw = 0;
    this.duelZoom = 1;
    this.duelLookYawSm = 0;
    this.duelZoomSm = 1;
    this.duelEnemyDist = Math.hypot(duel.enemy.x - p.x, duel.enemy.z - p.z);
    this.duelFov = 57;
    this.camera.fov = this.clampDuelFov(57);
    this.camera.updateProjectionMatrix();
    this.shake = 0;
    this.fovKick = 0;
    this.fovKickSm = 0;
    this.duelShakeTime = 0;
    const ang = bearingTo(p, duel.enemy.x, duel.enemy.z);
    this.duelCamSide = ang >= 0 ? 1 : -1;
    this.resetDuelFx();
    this.lastAmpScale = duel.ampScale;
    this.syncReefs(duel.reefs);
  }

  projectPoint(x: number, y: number, z: number): { x: number; y: number; visible: boolean; infront: boolean; distance: number } {
    this.camera.updateMatrixWorld();
    const local = this.tmpVec.set(x, y, z).applyMatrix4(this.camera.matrixWorldInverse);
    const infront = local.z < 0;
    const ndc = this.tmpVec2.set(x, y, z).project(this.camera);
    const size = readViewportSize();
    const px = (ndc.x * 0.5 + 0.5) * size.width;
    const py = (-ndc.y * 0.5 + 0.5) * size.height;
    const visible = infront && Math.abs(ndc.x) <= 0.95 && Math.abs(ndc.y) <= 0.95;
    const distance = Math.hypot(x - this.camera.position.x, y - this.camera.position.y, z - this.camera.position.z);
    return { x: px, y: py, visible, infront, distance };
  }

  /** Signed horizontal bearing (rad, positive = left on screen) from the active camera. */
  cameraBearingTo(tx: number, tz: number): number {
    const dir = this.camera.getWorldDirection(this.tmpVec);
    const fx = dir.x;
    const fz = dir.z;
    const dx = tx - this.camera.position.x;
    const dz = tz - this.camera.position.z;
    return Math.atan2(fz * dx - fx * dz, fx * dx + fz * dz);
  }

  updateDuel(
    dt: number,
    duel: DuelState,
    time: number,
    storm: number,
    ampScale: number,
    flash: number,
    tempest = false,
    extraZone: { x: number; z: number; radius: number } | null = null,
  ): void {
    const p = duel.player;
    const e = duel.enemy;
    this.lastDuelTime = time;
    this.lastAmpScale = ampScale;
    this.lastStormField = sampleStormField(this.waves, time, storm, tempest);
    this.fx?.setWind(
      this.lastStormField.windX * STORM_FX_WIND_BASE,
      this.lastStormField.windZ * STORM_FX_WIND_BASE,
    );
    const fuseLit = duel.enemyFuse >= 0 && !e.dead;
    const fuseUrgency = fuseLit ? Math.min(1, 1 / (0.35 + duel.enemyFuse)) : 0;
    const blastFlash = this.blastFlash;
    this.blastFlash = Math.max(0, this.blastFlash - dt * 3.5);
    this.strikeFlash = Math.max(0, this.strikeFlash - dt * 4.5);
    const vfxFlash = Math.min(2.2, flash + blastFlash + this.strikeFlash) * (this.duelReduceMotion ? 0.35 : 1);
    const reduced = this.duelReduceMotion;
    stepCues(this.cues, dt);
    this.skyLightning?.update(dt, time, reduced);
    this.strikeLightning?.update(dt, time, reduced);
    const lowQ = this.duelQualityTier === 'low';

    // Auto framing: bounded angular look offset near the player, continuous side blend.
    const ang = bearingTo(p, e.x, e.z);
    const absAng = Math.abs(ang);
    const wrapFade = 1 - smooth01(clamp01((absAng - 0.72 * Math.PI) / (0.24 * Math.PI)));
    const enemyFocus = e.dead ? 0 : clamp01(1 - e.sinkT / 0.5);
    const outcomeFade = duel.outcome ? clamp01(duel.outcomeT * 2.2) : 0;
    const autos = reduced ? 0 : enemyFocus * (1 - outcomeFade);
    const side = Math.tanh(ang / 0.25) * wrapFade;
    this.duelCamSide = side >= 0 ? 1 : -1;
    const ws = smooth01(clamp01((absAng - 0.8) / 0.75));

    const rawDist = enemyFocus > 0 ? Math.hypot(e.x - p.x, e.z - p.z) : 0;
    const kDist = 1 - Math.exp(-2.0 * dt);
    this.duelEnemyDist += (rawDist - this.duelEnemyDist) * kDist;
    const dist = this.duelEnemyDist;
    const near = clamp01((55 - dist) / 35);
    const far = clamp01((dist - 90) / 110);

    const kInput = 1 - Math.exp(-6.0 * dt);
    this.duelLookYawSm += (this.duelLookYaw - this.duelLookYawSm) * kInput;
    this.duelZoomSm += (this.duelZoom - this.duelZoomSm) * kInput;
    const lookYaw = this.duelLookYawSm;
    const zoom = this.duelZoomSm;
    const mode = this.duelCameraMode;

    let desX: number;
    let desY: number;
    let desZ: number;
    let tgtX: number;
    let tgtY: number;
    let tgtZ: number;
    let fovWs: number;
    if (mode === 'tactical') {
      const midW = reduced ? 0 : 0.5 * enemyFocus * (1 - outcomeFade);
      const focusX = p.x + (e.x - p.x) * midW;
      const focusZ = p.z + (e.z - p.z) * midW;
      const focusY = p.y + (e.y - p.y) * midW;
      const tDist = reduced ? 0 : dist;
      const tBack = Math.min(96, (46 + tDist * 0.14) * zoom);
      const tHeight = Math.min(94, (58 + tDist * 0.18) * zoom);
      desX = focusX + Math.sin(lookYaw) * tBack;
      desZ = focusZ + Math.cos(lookYaw) * tBack;
      desY = focusY + tHeight;
      tgtX = focusX;
      tgtY = focusY + 1.5;
      tgtZ = focusZ;
      fovWs = 0;
    } else {
      const wide = mode === 'wide';
      const baseBack = wide ? 95 : 63;
      const baseHeight = wide ? 34 : 23;
      const latAmp = wide ? 2.0 : 4.5;
      const pull = (wide ? 4.0 * far - 1.5 * near : 2.5 * far - 1.0 * near) * autos;
      const back = (baseBack + pull) * zoom;
      const height = (baseHeight + 1.5 * far * autos) * zoom;
      const lateral = latAmp * ws * side * autos * zoom;
      const yawCam = p.yaw + lookYaw;
      const cfx = Math.sin(yawCam);
      const cfz = Math.cos(yawCam);
      desX = p.x - cfx * back + Math.cos(yawCam) * lateral;
      desZ = p.z - cfz * back - Math.sin(yawCam) * lateral;
      desY = p.y + height;
      const lookTheta =
        Math.max(-0.65, Math.min(0.65, ang * 0.35)) * autos * (1 + (1 - zoom) * 0.5);
      const tYaw = yawCam + lookTheta;
      const ahead = 18 * (zoom < 1 ? 1 + (1 - zoom) * 0.35 : 1);
      tgtX = p.x + Math.sin(tYaw) * ahead;
      tgtZ = p.z + Math.cos(tYaw) * ahead;
      tgtY = p.y + 4 + Math.max(-2, Math.min(2, e.y - p.y)) * 0.25 * autos;
      fovWs = ws * autos;
    }

    const maxR = ARENA_RADIUS - 5;
    const camR = Math.hypot(desX, desZ);
    if (camR > maxR) {
      const s = maxR / camR;
      desX *= s;
      desZ *= s;
    }

    const kPos = 1 - Math.exp(-3.2 * dt);
    const kCamY = 1 - Math.exp(-2.6 * dt);
    const kTgt = 1 - Math.exp(-3.0 * dt);
    const kTgtY = 1 - Math.exp(-3.4 * dt);
    this.camPos.x += (desX - this.camPos.x) * kPos;
    this.camPos.z += (desZ - this.camPos.z) * kPos;
    this.camPos.y += (desY - this.camPos.y) * kCamY;
    const camPosR = Math.hypot(this.camPos.x, this.camPos.z);
    if (camPosR > maxR) {
      this.camPos.x *= maxR / camPosR;
      this.camPos.z *= maxR / camPosR;
    }
    this.camTarget.x += (tgtX - this.camTarget.x) * kTgt;
    this.camTarget.z += (tgtZ - this.camTarget.z) * kTgt;
    this.camTarget.y += (tgtY - this.camTarget.y) * kTgtY;
    const minCamY = sampleWave(this.waves, this.camPos.x, this.camPos.z, time, ampScale).y + 4.5;
    if (this.camPos.y < minCamY) this.camPos.y += (minCamY - this.camPos.y) * Math.min(1, 8 * dt);

    this.shake = Math.max(0, this.shake - dt * 2.8);
    if (this.shake > 0.65) this.shake = 0.65;
    this.fovKick = Math.max(0, this.fovKick - dt * 6.5);
    if (reduced) {
      this.shake = 0;
      this.fovKick = 0;
      this.fovKickSm = 0;
    }
    const recoilDecay = Math.exp(-dt * 7.5);
    for (const r of this.recoil) {
      r.roll *= recoilDecay;
      r.pitch *= recoilDecay;
      r.y *= recoilDecay;
    }
    this.duelShakeTime += dt;
    const qScale = lowQ ? 0.6 : 1;
    const shakeAmp = this.shake * (0.4 + 0.6 * this.shake) * 0.55 * qScale;
    const st = this.duelShakeTime;
    const jx = shakeAmp * (0.7 * Math.sin(st * 38.956) + 0.3 * Math.sin(st * 59.062 + 1.3));
    const jy = shakeAmp * 0.65 * Math.sin(st * 59.062 + 2.1);
    const jz = shakeAmp * (0.35 * Math.sin(st * 38.956 + 0.7) + 0.65 * Math.sin(st * 59.062 + 3.4));

    this.camera.position.set(this.camPos.x + jx, this.camPos.y + jy, this.camPos.z + jz);
    const outcomeBonus = !reduced && duel.outcome ? 0.8 : 0;
    const fovTarget = 57 + 3.4 * far * autos - 0.5 * near * autos + 1.2 * fovWs + outcomeBonus;
    this.duelFov += (fovTarget - this.duelFov) * kPos;
    this.fovKickSm += (this.fovKick - this.fovKickSm) * (1 - Math.exp(-12 * dt));
    this.camera.fov = this.clampDuelFov(this.duelFov + (reduced ? 0 : this.fovKickSm * qScale));
    this.camera.updateProjectionMatrix();
    this.camera.lookAt(this.camTarget.x, this.camTarget.y, this.camTarget.z);

    this.updateEnvironment(dt, time, storm, ampScale, vfxFlash, p.x, p.z, tempest);
    if (mode === 'tactical') {
      const camDist = Math.hypot(
        this.camPos.x - this.camTarget.x,
        this.camPos.y - this.camTarget.y,
        this.camPos.z - this.camTarget.z,
      );
      this.fog.far = Math.max(this.fog.far, camDist + 220);
    }

    // Ship visuals + env uniforms.
    if (this.duelShips) {
      const env = this.duelEnv;
      env.time = time;
      env.flash = vfxFlash;
      env.keyDir.copy(this.sunDir);
      env.keyColor.copy(DUEL_KEY_COLOR);
      env.rimDir.copy(DUEL_MOON_DIR);
      env.rimColor.copy(DUEL_RIM_COLOR);
      env.ambient.copy(DUEL_AMBIENT);
      env.fogColor.copy(this.fog.color);
      env.fogDensity = tempest ? 0.0018 * 1.3 : 0.0018;
      env.flashColor.copy(DUEL_FLASH_COLOR);
      env.windSpeed = this.lastStormField.speed;
      const place = (vis: TallShipVisual, s: ShipState): void => {
        const sink = s.sinkT;
        const rec = this.recoil[s.side === 'player' ? 0 : 1];
        const g = vis.group;
        g.position.set(s.x, s.y - sink * sink * 24 + rec.y, s.z);
        g.rotation.y = s.yaw;
        g.rotation.x = -(s.pitch + rec.pitch) + sink * 0.35;
        g.rotation.z = s.roll + rec.roll + sink * 1.15 * (s.side === 'player' ? 1 : -1);
        g.visible = sink < 0.99;
        vis.update(env, s.dead ? 0 : s.speed, s.hull / (s.hullMax || 100));
      };
      place(this.duelShips.player, p);
      place(this.duelShips.enemy, e);
      if (this.duelGhost) {
        const gs = this.duelGhostSample;
        const g = this.duelGhost.group;
        if (gs) {
          g.visible = true;
          g.position.set(gs.x, gs.y, gs.z);
          g.rotation.y = gs.yaw;
          g.rotation.x = -gs.pitch;
          g.rotation.z = gs.roll;
        } else {
          g.visible = false;
        }
      }
      if (fuseLit) {
        const hz = 2.2 + 3.2 * fuseUrgency;
        const pulse = 0.5 + 0.5 * Math.sin(time * hz * Math.PI * 2);
        this.duelShips.enemy.setFuseGlow(pulse * (0.45 + 0.55 * fuseUrgency));
      } else {
        this.duelShips.enemy.setFuseGlow(0);
        this.enemyFuseAccum = 0;
      }
    }

    // Storm wall alert.
    if (this.stormWallUniforms) {
      const pr = Math.hypot(p.x, p.z);
      const alert = Math.max(0, Math.min(1, (pr - (ARENA_RADIUS - 70)) / 60));
      this.stormWallUniforms.uTime.value = time;
      this.stormWallUniforms.uAlert.value = tempest ? Math.min(1, alert * 1.3) : alert;
      this.stormWallUniforms.uFlash.value = vfxFlash;
      this.stormWallUniforms.uFogColor.value.copy(this.fog.color);
    }
    // Reefs: foam collars ride the swell; rock clusters stay fixed to mean sea.
    if (duel.reefs !== this.reefSource || duel.reefs.length !== this.reefCount) this.syncReefs(duel.reefs);
    for (let i = 0; i < this.reefClusters.length; i++) {
      const c = this.reefClusters[i];
      const seaY = sampleWave(this.waves, c.x, c.z, time, ampScale).y;
      c.foam.position.y = seaY + 0.16;
      const s = c.radius * (1.12 + 0.04 * Math.sin(time * 2.1 + i * 1.9));
      c.foam.scale.set(s, s, 1);
    }

    // Lightning strike-zone telegraph: outer ring, fill, shrinking progress ring, sky beam.
    const zone = duel.lightning.zone;
    if (this.zoneGroup && zone && duel.outcome === null) {
      const seaY = sampleWave(this.waves, zone.x, zone.z, time, ampScale).y;
      this.zoneGroup.position.set(zone.x, seaY, zone.z);
      const progress = Math.max(0, Math.min(1, 1 - zone.timer / LIGHTNING_TELEGRAPH));
      const pulse = 0.5 + 0.5 * Math.sin(time * (2.2 + 7.2 * progress) * Math.PI * 2);
      const r = zone.radius;
      this.zoneRing.scale.set(r, r, 1);
      this.zoneRingMat.opacity = (0.45 + 0.4 * progress) * (0.62 + 0.38 * pulse);
      this.zoneDisc.scale.set(r * 0.98, r * 0.98, 1);
      this.zoneDiscMat.opacity = (0.05 + 0.15 * progress) * (0.65 + 0.35 * pulse);
      const shrink = Math.max(0.24, 1 - progress * 0.82);
      this.zoneInner.scale.set(r * shrink, r * shrink, 1);
      this.zoneInnerMat.opacity = (0.5 + 0.5 * pulse) * (0.5 + 0.5 * progress);
      this.zoneBeam.scale.set(r * 0.27, STRIKE_BEAM_HEIGHT, r * 0.27);
      this.zoneBeamMat.uniforms.uTime.value = time;
      this.zoneBeamMat.uniforms.uOpacity.value = (0.05 + 0.16 * progress) * (0.72 + 0.28 * pulse);
      this.zoneGroup.visible = true;
      const extra = this.extraZone;
      if (extra && extraZone) {
        const extraSea = sampleWave(this.waves, extraZone.x, extraZone.z, time, ampScale).y;
        extra.group.position.set(extraZone.x, extraSea, extraZone.z);
        const er = extraZone.radius;
        extra.ring.scale.set(er, er, 1);
        extra.disc.scale.set(er * 0.98, er * 0.98, 1);
        extra.inner.scale.set(er * shrink, er * shrink, 1);
        extra.beam.scale.set(er * 0.27, STRIKE_BEAM_HEIGHT, er * 0.27);
        extra.group.visible = true;
      } else if (extra) {
        extra.group.visible = false;
      }
    } else {
      this.hideZone();
    }

    // Strike pillar and shock ring fade-out (the ribbon ages itself).
    if (this.strikeGroup) {
      const strikeT = this.strikeLightning ? this.strikeLightning.remaining() : 0;
      if (strikeT > 0) {
        const k = strikeT / STRIKE_DURATION;
        const flick = (0.72 + 0.28 * Math.sin(time * 95 + this.strikeSeed)) * (reduced ? 0.35 : 1);
        this.strikeColumnMat.opacity = k * k * 0.9 * flick;
        this.strikeRingMat.opacity = k * k * 0.95 * (reduced ? 0.35 : 1);
        const rs = this.strikeRingBase * (0.55 + 0.5 * (1 - k));
        this.strikeRing.scale.set(rs, rs, 1);
        this.strikeGroup.visible = true;
      } else {
        this.strikeGroup.visible = false;
      }
    }

    const chop = waveChop(this.waves);
    this.wakePlayer?.update(dt, time, ampScale, this.waves, chop, p);
    this.wakeEnemy?.update(dt, time, ampScale, this.waves, chop, e);

    this.syncPlumeSoft();
    let plumeShips = this.plumeShips;
    if (!plumeShips) {
      plumeShips = [p, e];
      this.plumeShips = plumeShips;
    } else {
      plumeShips[0] = p;
      plumeShips[1] = e;
    }
    this.volumePlume?.update(
      dt,
      time,
      plumeShips,
      this.lastStormField.windX,
      this.lastStormField.windZ,
      this.duelReduceMotion,
      vfxFlash,
      this.fog.color,
      tempest ? 0.0018 * 1.3 : 0.0018,
      this.sunDir,
    );

    // FX: damage smoke/fire, wakes, sinking debris.
    if (this.fx) {
      const fxs = this.fx;
      const ships: [ShipState, number][] = [
        [p, 0],
        [e, 1],
      ];
      for (const [s, si] of ships) {
        const sx = Math.sin(s.yaw);
        const sz = Math.cos(s.yaw);
        const wx = Math.cos(s.yaw);
        const wz = -Math.sin(s.yaw);
        if (s.dead) {
          if (!this.sinkFxDone[si] && s.sinkT > 0.12) {
            this.sinkFxDone[si] = true;
            fxs.plankBurst(s.x, s.y + 1.0, s.z, 10);
            fxs.waterSplash(s.x, s.y + 0.2, s.z, 1.4);
            this.addShake(0.25);
          }
          if (s.sinkT < 0.88) {
            this.wakeAccumDuel[si] += 16 * dt;
            while (this.wakeAccumDuel[si] >= 1) {
              this.wakeAccumDuel[si] -= 1;
              const a = this.rand() * Math.PI * 2;
              const r = 7 + this.rand() * 10;
              fxs.foam(s.x + Math.cos(a) * r, s.y, s.z + Math.sin(a) * r, 1.5 + this.rand() * 0.8, 1.6 + this.rand(), 0.5);
            }
          }
          continue;
        }
        const hull = s.hull;
        const covered = this.volumePlume?.covers(si === 0 ? 0 : 1) === true;
        if (hull < 60) {
          const rate = hull < 25 ? 11 : hull < 45 ? 6 : 2.5;
          this.smokeAccumDuel[si] += rate * dt;
          while (this.smokeAccumDuel[si] >= 1) {
            this.smokeAccumDuel[si] -= 1;
            const fwd = -3 + this.rand() * 8;
            const jx = (this.rand() - 0.5) * 3;
            const jz = (this.rand() - 0.5) * 3;
            if (!covered) {
              fxs.smokePuff(
                s.x + sx * fwd + jx,
                s.y + 4.2,
                s.z + sz * fwd + jz,
                hull < 25 ? 0.16 : 0.25,
                hull < 25 ? 1.25 : 0.95,
              );
            }
          }
        } else {
          this.smokeAccumDuel[si] = 0;
        }
        if (hull < 38) {
          this.fireAccumDuel[si] += 14 * dt;
          while (this.fireAccumDuel[si] >= 1) {
            this.fireAccumDuel[si] -= 1;
            const fwd = -2 + this.rand() * 6;
            const jx = this.rand() - 0.5;
            const jy = this.rand();
            const jz = this.rand() - 0.5;
            const extra = this.rand() < 0.35;
            if (!covered) {
              fxs.flame(s.x + sx * fwd + jx * 2.2, s.y + 3.6 + jy * 1.4, s.z + sz * fwd + jz * 2.2, 1.1);
              if (extra) fxs.smokePuff(s.x + sx * fwd, s.y + 5.5, s.z + sz * fwd, 0.12, 1.3);
            }
          }
        } else {
          this.fireAccumDuel[si] = 0;
        }
        // Foam breakup puffs + bow spray; the WakeRibbon carries the main wake.
        if (s.speed > WAKE_SPEED_MIN) {
          const sternX = s.x + sx * WAKE_STERN_OFFSET;
          const sternZ = s.z + sz * WAKE_STERN_OFFSET;
          const sternSample = sampleWave(this.waves, sternX, sternZ, time, ampScale);
          const crestStern = crestFactor(sternSample, chop);
          this.wakeAccumDuel[si] += (0.7 + s.speed * 0.38) * (0.75 + 0.5 * crestStern) * dt;
          while (this.wakeAccumDuel[si] >= 1) {
            this.wakeAccumDuel[si] -= 1;
            const lat = (this.rand() - 0.5) * 2 * (2.0 + s.speed * 0.12);
            const sternFwd = -14 - this.rand() * 3;
            fxs.foam(
              s.x + sx * sternFwd + wx * lat,
              sternSample.y + 0.15,
              s.z + sz * sternFwd + wz * lat,
              0.7 + s.speed * 0.1,
              1.2 + this.rand() * 0.7,
              0.22 + 0.08 * crestStern,
              -sx * 0.4,
              -sz * 0.4,
            );
          }
        } else {
          this.wakeAccumDuel[si] = 0;
        }
        if (s.speed > 4) {
          const bowX = s.x + sx * 15.5;
          const bowZ = s.z + sz * 15.5;
          const bowSample = sampleWave(this.waves, bowX, bowZ, time, ampScale);
          const crestBow = crestFactor(bowSample, chop);
          this.sprayAccumDuel[si] += (s.speed / 11) * 2.4 * (0.65 + 0.7 * crestBow) * dt;
          while (this.sprayAccumDuel[si] >= 1) {
            this.sprayAccumDuel[si] -= 1;
            const strength = Math.min(1.1, (s.speed / 11) * (0.8 + 0.35 * crestBow));
            fxs.spray(bowX, bowSample.y + 0.4, bowZ, sx, sz, strength);
          }
        } else {
          this.sprayAccumDuel[si] = 0;
        }
      }

      // Cinder fuse telegraph: sparks/flame/smoke on the enemy deck at 12-20Hz scaled by urgency.
      if (fuseLit && !e.dead) {
        this.enemyFuseAccum += (12 + 8 * fuseUrgency) * dt;
        const sx = Math.sin(e.yaw);
        const sz = Math.cos(e.yaw);
        const wx = Math.cos(e.yaw);
        const wz = -Math.sin(e.yaw);
        while (this.enemyFuseAccum >= 1) {
          this.enemyFuseAccum -= 1;
          const fwd = -3 + this.rand() * 6;
          const lat = (this.rand() - 0.5) * 3.2;
          const bx = e.x + sx * fwd + wx * lat;
          const bz = e.z + sz * fwd + wz * lat;
          fxs.flame(bx, e.y + 3.4 + this.rand() * 1.4, bz, 0.65 + 0.65 * fuseUrgency);
          if (this.rand() < 0.4) fxs.smokePuff(bx, e.y + 4.9, bz, 0.12, 0.85 + 0.4 * fuseUrgency);
        }
      } else {
        this.enemyFuseAccum = 0;
      }

      // Point light pool: 2 muzzle flashes + 2 deck fires.
      for (let i = 0; i < 2; i++) {
        const ship = i === 0 ? p : e;
        const idx = ship.side === 'player' ? 0 : 1;
        this.muzzleLightT[idx] = Math.max(0, this.muzzleLightT[idx] - dt);
        const fl = this.pointLights[idx];
        if (fl) {
          const sx = Math.sin(ship.yaw);
          const sz = Math.cos(ship.yaw);
          const lx = Math.cos(ship.yaw) * this.duelCamSide;
          const lz = -Math.sin(ship.yaw) * this.duelCamSide;
          fl.position.set(ship.x + lx * 6 + sx * 2, ship.y + 2.0, ship.z + lz * 6 + sz * 2);
          fl.intensity = 150 * this.muzzleLightPower[idx] * (this.muzzleLightT[idx] / 0.1);
        }
      }
      for (let i = 0; i < 2; i++) {
        const ship = i === 0 ? p : e;
        const fl = this.pointLights[2 + i];
        if (!fl) continue;
        if (!ship.dead && ship.hull < 38) {
          const flicker = 0.75 + 0.25 * Math.sin(time * 17 + i * 2.3) * Math.sin(time * 7.1 + i);
          fl.position.set(ship.x, ship.y + 4.5, ship.z);
          fl.intensity = 22 * flicker;
        } else {
          fl.intensity = 0;
        }
      }

      // Live shell tracers + trails.
      const up = this.tmpVec2.set(0, 1, 0);
      const dir = this.tmpVec.set(0, 0, 1);
      for (let i = 0; i < this.shellPool.length; i++) {
        const mesh = this.shellPool[i];
        const shl = duel.shells[i];
        if (shl) {
          mesh.visible = true;
          mesh.position.set(shl.x, shl.y, shl.z);
          dir.set(shl.vx, shl.vy, shl.vz).normalize();
          mesh.quaternion.setFromUnitVectors(up, dir);
          if (this.rand() < 0.55) fxs.shellTrail(shl.x, shl.y, shl.z);
        } else {
          mesh.visible = false;
        }
      }

      fxs.update(dt, time, (x, z) => sampleWave(this.waves, x, z, time, ampScale).y);
    }
    this.waterImpact?.update(
      dt,
      time,
      ampScale,
      this.waves,
      this.duelReduceMotion,
      vfxFlash,
      this.fog.color,
      tempest ? 0.0018 * 1.3 : 0.0018,
    );

    this.renderFrame();
  }
}

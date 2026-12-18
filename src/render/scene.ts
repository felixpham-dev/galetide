import * as THREE from 'three';
import { sampleWave, type WaveSet } from '../sim/waves.ts';
import { ARENA_RADIUS, bearingTo, type BroadsideSide, type DuelState, type EnemyKind, type ShipState } from '../sim/duel.ts';
import { qualityDpr } from '../sim/duelSettings.ts';
import { LIGHTNING_RADIUS, LIGHTNING_TELEGRAPH, type Reef } from '../sim/hazards.ts';
import { mulberry32 } from '../sim/rng.ts';
import { createTallShip, type ShipEnv, type TallShipVisual } from './ship.ts';
import { FxSystem } from './fx.ts';
import { PostFX } from './postfx.ts';
import type { BoatState } from '../sim/boat.ts';
import type { GhostSample } from '../sim/ghost.ts';
import type { Course, Gate } from '../sim/course.ts';
import { createOcean, type OceanHandle } from './ocean.ts';
import { createSky, type SkyHandle } from './sky.ts';

export type GateVisual = 'pending' | 'passed' | 'missed';

export interface SurfViewMark {
  x: number;
  y: number;
  z: number;
  kind: 'low' | 'high';
}

export interface SurfViewData {
  wallZ: number;
  tuck: number;
  marks: SurfViewMark[];
}

export type DuelCameraMode = 'chase' | 'wide' | 'tactical';
export type DuelQualityTier = 'high' | 'medium' | 'low';

const closeoutVert = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const closeoutFrag = /* glsl */ `
uniform float uTime;
varying vec2 vUv;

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
float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.55;
  for (int i = 0; i < 4; i++) {
    v += noise(p) * a;
    p = p * 2.03 + vec2(13.1, 7.7);
    a *= 0.5;
  }
  return v;
}

void main() {
  float n = fbm(vec2(vUv.x * 7.0 + uTime * 0.25, vUv.y * 3.2 - uTime * 0.9));
  float foam = smoothstep(0.26, 0.72, n + vUv.y * 0.38);
  vec3 dark = vec3(0.012, 0.03, 0.04);
  vec3 white = vec3(0.66, 0.77, 0.82);
  vec3 col = mix(dark, white, foam);
  float topFade = smoothstep(1.0, 0.82, vUv.y);
  float alpha = mix(0.62, 0.98, smoothstep(0.0, 0.65, vUv.y)) * (0.75 + 0.25 * foam) * topFade;
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const PALETTE_CALM = {
  top: new THREE.Color(0x14212e),
  horizon: new THREE.Color(0x42586c),
  fog: new THREE.Color(0x2b3f50),
  deep: new THREE.Color(0x040b11),
  shallow: new THREE.Color(0x0f2c38),
};

const PALETTE_STORM = {
  top: new THREE.Color(0x04080d),
  horizon: new THREE.Color(0x1a2732),
  fog: new THREE.Color(0x121d26),
  deep: new THREE.Color(0x010407),
  shallow: new THREE.Color(0x06141b),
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
const STRIKE_BOLT_FLOATS = 3 * 12 * 6;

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

function createHullGeometry(): THREE.BufferGeometry {
  const stations = [
    { z: -2.7, w: 0.78, keel: -0.18, top: 0.34 },
    { z: -1.5, w: 1.0, keel: -0.5, top: 0.38 },
    { z: 0.7, w: 1.04, keel: -0.52, top: 0.4 },
    { z: 2.1, w: 0.78, keel: -0.36, top: 0.42 },
    { z: 3.05, w: 0.04, keel: 0.12, top: 0.42 },
  ];
  const ringSize = 4;
  const positions: number[] = [];

  for (const st of stations) {
    positions.push(
      st.w, st.top, st.z, // port deck edge
      st.w * 0.45, st.keel, st.z, // port keel
      -st.w * 0.45, st.keel, st.z, // starboard keel
      -st.w, st.top, st.z, // starboard deck edge
    );
  }

  const indices: number[] = [];
  const quad = (a: number, b: number, c: number, d: number) => {
    indices.push(a, b, c, a, c, d);
  };
  for (let s = 0; s < stations.length - 1; s++) {
    const base = s * ringSize;
    const next = (s + 1) * ringSize;
    for (let e = 0; e < ringSize; e++) {
      const e2 = (e + 1) % ringSize;
      quad(base + e, base + e2, next + e2, next + e);
    }
  }
  // Caps.
  const last = (stations.length - 1) * ringSize;
  quad(0, 1, 2, 3);
  quad(last, last + 1, last + 2, last + 3);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

interface BoatMesh {
  group: THREE.Group;
  boostGlow: THREE.Mesh;
}

function createBoatMesh(ghost = false): BoatMesh {
  const group = new THREE.Group();
  group.rotation.order = 'YXZ';

  const hullGeo = createHullGeometry();
  const hullMat = ghost
    ? new THREE.MeshBasicMaterial({
        color: 0xffb05c,
        transparent: true,
        opacity: 0.32,
        depthWrite: false,
      })
    : new THREE.MeshStandardMaterial({
        color: 0x182833,
        metalness: 0.55,
        roughness: 0.38,
        side: THREE.DoubleSide,
      });
  const hull = new THREE.Mesh(hullGeo, hullMat);
  group.add(hull);

  const boostGlow = new THREE.Mesh(
    new THREE.SphereGeometry(0.22, 10, 8),
    new THREE.MeshBasicMaterial({
      color: 0xff8a3d,
      transparent: true,
      opacity: 0.85,
    }),
  );
  boostGlow.position.set(0, 0.12, -2.85);
  boostGlow.scale.set(1, 0.6, 1.9);
  boostGlow.visible = false;
  group.add(boostGlow);

  if (!ghost) {
    const cabin = new THREE.Mesh(
      new THREE.BoxGeometry(0.92, 0.5, 1.45),
      new THREE.MeshStandardMaterial({ color: 0x0e1a24, metalness: 0.4, roughness: 0.5 }),
    );
    cabin.position.set(0, 0.62, -0.35);
    group.add(cabin);

    const stripe = new THREE.Mesh(
      new THREE.BoxGeometry(0.98, 0.08, 2.6),
      new THREE.MeshStandardMaterial({ color: 0x2f6b7a, metalness: 0.3, roughness: 0.45 }),
    );
    stripe.position.set(0, 0.42, 0.25);
    group.add(stripe);

    const mastMat = new THREE.MeshStandardMaterial({ color: 0x22323f, metalness: 0.5, roughness: 0.4 });
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.06, 2.4, 6), mastMat);
    mast.position.set(0, 1.9, -0.15);
    group.add(mast);

    const mastLight = new THREE.Mesh(
      new THREE.SphereGeometry(0.09, 8, 6),
      new THREE.MeshBasicMaterial({ color: 0xfff2cc }),
    );
    mastLight.position.set(0, 3.12, -0.15);
    group.add(mastLight);

    const portLight = new THREE.Mesh(
      new THREE.SphereGeometry(0.07, 8, 6),
      new THREE.MeshBasicMaterial({ color: 0xff3b30 }),
    );
    portLight.position.set(0.62, 0.48, 1.45);
    group.add(portLight);

    const starLight = new THREE.Mesh(
      new THREE.SphereGeometry(0.07, 8, 6),
      new THREE.MeshBasicMaterial({ color: 0x35e06a }),
    );
    starLight.position.set(-0.62, 0.48, 1.45);
    group.add(starLight);
  }

  return { group, boostGlow };
}

interface GateMesh {
  mesh: THREE.Mesh;
  gate: Gate;
}

export class GameView {
  readonly renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private ocean: OceanHandle;
  private sky: SkyHandle;
  private boat: BoatMesh;
  private ghost: BoatMesh;
  private gates: GateMesh[] = [];
  private rocks: THREE.Object3D[] = [];
  private rockMat: THREE.MeshStandardMaterial;
  private beanconMat: THREE.MeshBasicMaterial;
  private rockGeo: THREE.DodecahedronGeometry;
  private beaconGeo: THREE.SphereGeometry;
  private foamRingGeo: THREE.RingGeometry;
  private foamMat: THREE.MeshBasicMaterial;
  private hemi: THREE.HemisphereLight;
  private sun: THREE.DirectionalLight;
  private fog: THREE.Fog;
  private rain: THREE.Points;
  private rainPositions: Float32Array;
  private splash: THREE.Points;
  private splashPositions: Float32Array;
  private splashVel: Float32Array;
  private splashLife: Float32Array;
  private splashCursor = 0;
  private wake: THREE.Points;
  private wakePositions: Float32Array;
  private wakeVel: Float32Array;
  private wakeLife: Float32Array;
  private wakeCursor = 0;
  private wakeAccum = 0;

  private gateMats: {
    next: THREE.MeshBasicMaterial;
    nextCrest: THREE.MeshBasicMaterial;
    future: THREE.MeshBasicMaterial;
    passed: THREE.MeshBasicMaterial;
    missed: THREE.MeshBasicMaterial;
  };
  private gateTorus: THREE.TorusGeometry;

  private closeout: THREE.Mesh;
  private closeoutUniforms: { uTime: { value: number } };
  private lowBuoys: THREE.Mesh[] = [];
  private highRings: THREE.Mesh[] = [];

  private waves: WaveSet;
  private duelShips: { player: TallShipVisual; enemy: TallShipVisual } | null = null;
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
  private bolt: THREE.LineSegments | null = null;
  private boltMat: THREE.LineBasicMaterial | null = null;
  private boltTimer = 0;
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
  private zoneRingMat!: THREE.MeshBasicMaterial;
  private zoneDiscMat!: THREE.MeshBasicMaterial;
  private zoneInnerMat!: THREE.MeshBasicMaterial;
  private zoneBeamMat!: THREE.ShaderMaterial;
  private strikeGroup!: THREE.Group;
  private strikeBolt!: THREE.LineSegments;
  private strikeBoltMat!: THREE.LineBasicMaterial;
  private strikeBoltPositions!: Float32Array;
  private strikeColumn!: THREE.Mesh;
  private strikeColumnMat!: THREE.MeshBasicMaterial;
  private strikeRing!: THREE.Mesh;
  private strikeRingMat!: THREE.MeshBasicMaterial;
  private strikeT = 0;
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
  private fovKickSm = 0;
  private duelShakeTime = 0;
  private duelQualityTier: DuelQualityTier = 'high';
  private duelReduceMotion = false;
  private duelShakeScale = 1;

  constructor(canvas: HTMLCanvasElement, waves: WaveSet) {
    this.waves = waves;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.fog = new THREE.Fog(PALETTE_CALM.fog, 120, 1500);
    this.scene.fog = this.fog;

    this.camera = new THREE.PerspectiveCamera(
      62,
      window.innerWidth / window.innerHeight,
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

    this.boat = createBoatMesh(false);
    this.scene.add(this.boat.group);

    this.ghost = createBoatMesh(true);
    this.ghost.group.visible = false;
    this.scene.add(this.ghost.group);

    this.gateMats = {
      next: new THREE.MeshBasicMaterial({ color: 0x5fe6ff }),
      nextCrest: new THREE.MeshBasicMaterial({ color: 0xffb05c }),
      future: new THREE.MeshBasicMaterial({
        color: 0x24424f,
        transparent: true,
        opacity: 0.72,
      }),
      passed: new THREE.MeshBasicMaterial({
        color: 0x2c5d4a,
        transparent: true,
        opacity: 0.22,
      }),
      missed: new THREE.MeshBasicMaterial({
        color: 0xc94b3a,
        transparent: true,
        opacity: 0.35,
      }),
    };
    this.gateTorus = new THREE.TorusGeometry(6.5, 0.32, 10, 44);

    this.rockMat = new THREE.MeshStandardMaterial({
      color: 0x1c242a,
      roughness: 0.92,
      metalness: 0.05,
      flatShading: true,
    });
    this.beanconMat = new THREE.MeshBasicMaterial({ color: 0xffb05c });
    this.rockGeo = new THREE.DodecahedronGeometry(1, 0);
    this.beaconGeo = new THREE.SphereGeometry(0.3, 8, 6);
    this.foamRingGeo = new THREE.RingGeometry(1.05, 1.32, 24);
    this.foamMat = new THREE.MeshBasicMaterial({
      color: 0xb8d8e4,
      transparent: true,
      opacity: 0.3,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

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

    this.closeoutUniforms = { uTime: { value: 0 } };
    this.closeout = new THREE.Mesh(
      new THREE.PlaneGeometry(320, 34, 1, 1),
      new THREE.ShaderMaterial({
        uniforms: this.closeoutUniforms,
        vertexShader: closeoutVert,
        fragmentShader: closeoutFrag,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    this.closeout.visible = false;
    this.closeout.frustumCulled = false;
    this.scene.add(this.closeout);

    const lowGeo = new THREE.SphereGeometry(0.85, 12, 10);
    const lowMat = new THREE.MeshBasicMaterial({ color: 0x6fe3f2 });
    const ringGeo = new THREE.TorusGeometry(2.6, 0.22, 8, 28);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xffb05c });
    for (let i = 0; i < 8; i++) {
      const low = new THREE.Mesh(lowGeo, lowMat);
      low.visible = false;
      this.scene.add(low);
      this.lowBuoys.push(low);
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.visible = false;
      this.scene.add(ring);
      this.highRings.push(ring);
    }

    // Rain.
    const rainCount = 1600;
    this.rainPositions = new Float32Array(rainCount * 3);
    for (let i = 0; i < rainCount; i++) {
      this.rainPositions[i * 3] = (Math.random() - 0.5) * 80;
      this.rainPositions[i * 3 + 1] = Math.random() * 30;
      this.rainPositions[i * 3 + 2] = (Math.random() - 0.5) * 80;
    }
    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute('position', new THREE.BufferAttribute(this.rainPositions, 3));
    this.rain = new THREE.Points(
      rainGeo,
      new THREE.PointsMaterial({
        color: 0xa8c4d8,
        size: 0.09,
        sizeAttenuation: true,
        transparent: true,
        opacity: 0.4,
        depthWrite: false,
      }),
    );
    this.rain.frustumCulled = false;
    this.scene.add(this.rain);

    // Splash particle pool.
    const splashCount = 240;
    this.splashPositions = new Float32Array(splashCount * 3);
    this.splashVel = new Float32Array(splashCount * 3);
    this.splashLife = new Float32Array(splashCount);
    for (let i = 0; i < splashCount; i++) this.splashPositions[i * 3 + 1] = -999;
    const splashGeo = new THREE.BufferGeometry();
    splashGeo.setAttribute('position', new THREE.BufferAttribute(this.splashPositions, 3));
    this.splash = new THREE.Points(
      splashGeo,
      new THREE.PointsMaterial({
        color: 0xdff1ff,
        size: 0.3,
        sizeAttenuation: true,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    this.splash.frustumCulled = false;
    this.scene.add(this.splash);

    // Wake / rooster-tail foam pool.
    const wakeCount = 200;
    this.wakePositions = new Float32Array(wakeCount * 3);
    this.wakeVel = new Float32Array(wakeCount * 3);
    this.wakeLife = new Float32Array(wakeCount);
    for (let i = 0; i < wakeCount; i++) this.wakePositions[i * 3 + 1] = -999;
    const wakeGeo = new THREE.BufferGeometry();
    wakeGeo.setAttribute('position', new THREE.BufferAttribute(this.wakePositions, 3));
    this.wake = new THREE.Points(
      wakeGeo,
      new THREE.PointsMaterial({
        color: 0xd7ebf2,
        size: 0.55,
        sizeAttenuation: true,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
      }),
    );
    this.wake.frustumCulled = false;
    this.scene.add(this.wake);

    window.addEventListener('resize', () => this.onResize());
  }

  private duelTierDpr(tier: DuelQualityTier): number {
    return qualityDpr(tier, typeof window !== 'undefined' ? window.devicePixelRatio : 1);
  }

  private applyDuelQuality(): void {
    const dpr = this.duelTierDpr(this.duelQualityTier);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    const low = this.duelQualityTier === 'low';
    if (low !== this.duelLow) {
      this.duelLow = low;
      this.reefSignature = '';
    }
    this.fx?.setQuality(low);
    const wantPost = this.duelQualityTier === 'high' && this.postfxEnabled;
    if (wantPost && !this.postfx && this.duelShips) {
      try {
        this.postfx = new PostFX(this.renderer, this.scene, this.camera);
      } catch {
        this.postfx = null;
      }
    }
    if (this.postfx) {
      this.postfx.setEnabled(wantPost);
      this.postfx.setSize(window.innerWidth, window.innerHeight, this.renderer.getPixelRatio());
    }
  }

  setDuelQuality(tier: DuelQualityTier): void {
    if (tier !== 'high' && tier !== 'medium' && tier !== 'low') tier = 'high';
    this.duelQualityTier = tier;
    this.applyDuelQuality();
  }

  getDuelQuality(): { tier: DuelQualityTier; pixelRatio: number; postfx: boolean } {
    return {
      tier: this.duelQualityTier,
      pixelRatio: this.renderer.getPixelRatio(),
      postfx: this.duelQualityTier === 'high' && this.postfx !== null && this.postfxEnabled,
    };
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
      this.shake = 0;
      this.fovKick = 0;
      this.fovKickSm = 0;
      for (const r of this.recoil) {
        r.roll = 0;
        r.pitch = 0;
        r.y = 0;
      }
      this.camera.fov = this.duelFov;
      this.camera.updateProjectionMatrix();
    } else if (prev > 0 && next !== prev) {
      this.shake = Math.min(0.65, this.shake * (next / prev));
    }
  }

  private onResize(): void {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(this.duelTierDpr(this.duelQualityTier));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    if (this.postfx) {
      this.postfx.setSize(window.innerWidth, window.innerHeight, this.renderer.getPixelRatio());
    }
  }

  setCourse(course: Course): void {
    for (const g of this.gates) {
      this.scene.remove(g.mesh);
    }
    this.gates = course.gates.map((gate) => {
      const mesh = new THREE.Mesh(this.gateTorus, this.gateMats.future);
      mesh.position.set(gate.x, gate.y, gate.z);
      mesh.rotation.y = gate.yaw;
      this.scene.add(mesh);
      return { mesh, gate };
    });

    for (const r of this.rocks) this.scene.remove(r);
    this.rocks = [];
    for (const rock of course.rocks) {
      const group = new THREE.Group();
      const body = new THREE.Mesh(this.rockGeo, this.rockMat);
      const halfH = (rock.height + 1.2) / 2;
      body.position.set(0, 0, 0);
      body.scale.set(rock.radius, halfH, rock.radius);
      body.rotation.y = (rock.x * 12.9898 + rock.z * 78.233) % Math.PI;
      group.add(body);

      const ring = new THREE.Mesh(this.foamRingGeo, this.foamMat);
      ring.rotation.x = -Math.PI / 2;
      ring.scale.setScalar(rock.radius * 1.1);
      ring.position.y = 0.08 - (halfH - 1.2);
      group.add(ring);

      const beacon = new THREE.Mesh(this.beaconGeo, this.beanconMat);
      beacon.position.set(0, halfH + 0.22, 0);
      group.add(beacon);

      group.position.set(rock.x, halfH - 1.2, rock.z);
      this.scene.add(group);
      this.rocks.push(group);
    }
  }

  setGateVisual(index: number, state: GateVisual): void {
    const g = this.gates[index];
    if (!g) return;
    if (state === 'passed') g.mesh.material = this.gateMats.passed;
    else if (state === 'missed') g.mesh.material = this.gateMats.missed;
    else g.mesh.material = this.gateMats.future;
  }

  resetCamera(boat: BoatState): void {
    const fx = Math.sin(boat.yaw);
    const fz = Math.cos(boat.yaw);
    this.camPos.set(boat.x - fx * 13.5, boat.y + 5.8, boat.z - fz * 13.5);
    this.camTarget.set(boat.x + fx * 9, boat.y + 1.4, boat.z + fz * 9);
    this.shake = 0;
  }

  resetCameraSurf(x: number, y: number, z: number): void {
    this.camPos.set(x, y + 4.6, z - 11.5);
    this.camTarget.set(x, y + 1.2, z + 6);
    this.shake = 0;
  }

  snapshot(): HTMLCanvasElement {
    this.renderer.render(this.scene, this.camera);
    return this.renderer.domElement;
  }

  addShake(amount: number): void {
    if (this.duelReduceMotion) return;
    const cap = this.duelShips ? 0.65 : 1.4;
    this.shake = Math.min(cap, this.shake + amount * this.duelShakeScale);
  }

  splashAt(x: number, y: number, z: number, count: number, power: number): void {
    for (let k = 0; k < count; k++) {
      const i = this.splashCursor;
      this.splashCursor = (this.splashCursor + 1) % this.splashLife.length;
      const a = Math.random() * Math.PI * 2;
      const sp = (0.5 + Math.random() * 0.8) * power * 5;
      this.splashPositions[i * 3] = x;
      this.splashPositions[i * 3 + 1] = y + 0.2;
      this.splashPositions[i * 3 + 2] = z;
      this.splashVel[i * 3] = Math.cos(a) * sp;
      this.splashVel[i * 3 + 1] = (2.5 + Math.random() * 3.5) * power;
      this.splashVel[i * 3 + 2] = Math.sin(a) * sp;
      this.splashLife[i] = 0.5 + Math.random() * 0.5;
    }
  }

  update(
    dt: number,
    boat: BoatState,
    ghostSample: GhostSample | null,
    time: number,
    storm: number,
    ampScale: number,
    flash: number,
    nextGateIndex: number,
    surf?: SurfViewData,
  ): void {
    const fx = Math.sin(boat.yaw);
    const fz = Math.cos(boat.yaw);

    // Camera: surf mode watches the boat from ahead so the closeout wall behind it stays in frame.
    const speed = Math.abs(boat.speed);
    const kPos = 1 - Math.exp(-6.5 * dt);
    const kTgt = 1 - Math.exp(-8.5 * dt);
    if (surf) {
      // Chase camera behind the boat moving forward (+z), matching player expectation.
      this.camPos.x += (boat.x - this.camPos.x) * kPos;
      this.camPos.y += (boat.y + 4.6 - this.camPos.y) * kPos;
      this.camPos.z += (boat.z - 11.5 - this.camPos.z) * kPos;
      this.camTarget.x += (boat.x - this.camTarget.x) * kTgt;
      this.camTarget.y += (boat.y + 1.2 - this.camTarget.y) * kTgt;
      this.camTarget.z += (boat.z + 6 - this.camTarget.z) * kTgt;
    } else {
      const follow = 11.8 + Math.min(speed * 0.09, 3);
      this.camPos.x += (boat.x - fx * follow - this.camPos.x) * kPos;
      this.camPos.y += (boat.y + 4.8 - this.camPos.y) * kPos;
      this.camPos.z += (boat.z - fz * follow - this.camPos.z) * kPos;
      this.camTarget.x += (boat.x + fx * 9 - this.camTarget.x) * kTgt;
      this.camTarget.y += (boat.y + 1.1 - this.camTarget.y) * kTgt;
      this.camTarget.z += (boat.z + fz * 9 - this.camTarget.z) * kTgt;
    }

    const extreme = boat.surgeTimer > 0;
    this.shake = Math.max(0, this.shake - dt * 2.4);
    const sh = this.shake * this.shake;
    const jit = surf ? 0.015 + surf.tuck * 0.02 : extreme ? 0.075 : boat.boosting ? 0.05 : 0;
    this.camera.position.set(
      this.camPos.x + (Math.random() - 0.5) * (sh * 0.8 + jit),
      this.camPos.y + (Math.random() - 0.5) * (sh * 0.6 + jit),
      this.camPos.z + (Math.random() - 0.5) * (sh * 0.8 + jit),
    );
    const fovTarget = surf
      ? 58 + Math.min(speed * 0.45, 11) + (surf.tuck > 0.5 ? 2 : 0)
      : 62 + (extreme ? 21 : boat.boosting ? 14 : 0) + Math.min(speed * 0.16, 4);
    this.camera.fov += (fovTarget - this.camera.fov) * kPos;
    this.camera.updateProjectionMatrix();
    this.camera.lookAt(
      this.camTarget.x + (Math.random() - 0.5) * sh * 0.3,
      this.camTarget.y + (Math.random() - 0.5) * sh * 0.2,
      this.camTarget.z + (Math.random() - 0.5) * sh * 0.3,
    );
    this.camera.rotateZ(
      surf
        ? -(surf.tuck - 0.5) * 0.05 - boat.roll * 0.12
        : -boat.steer * 0.04 * Math.min(speed / 18, 1) - boat.roll * 0.12,
    );

    this.updateEnvironment(dt, time, storm, ampScale, flash, boat.x, boat.z);

    // Boat + ghost transforms.
    this.boat.group.position.set(boat.x, boat.y, boat.z);
    this.boat.group.rotation.y = boat.yaw;
    this.boat.group.rotation.x = -boat.pitch;
    this.boat.group.rotation.z = boat.roll;
    this.boat.boostGlow.visible = (boat.boosting || extreme) && boat.wipeout <= 0;
    if (this.boat.boostGlow.visible) {
      const glowMat = this.boat.boostGlow.material as THREE.MeshBasicMaterial;
      glowMat.color.setHex(extreme ? 0x9ff3ff : 0xff8a3d);
      const gs = extreme ? 2.3 : boat.boosting ? 1.2 : 1;
      this.boat.boostGlow.scale.set(gs, gs * 0.6, gs * 1.9);
    }

    if (ghostSample) {
      this.ghost.group.visible = true;
      this.ghost.group.position.set(ghostSample.x, ghostSample.y, ghostSample.z);
      this.ghost.group.rotation.y = ghostSample.yaw;
      this.ghost.group.rotation.x = -ghostSample.pitch;
      this.ghost.group.rotation.z = ghostSample.roll;
    } else {
      this.ghost.group.visible = false;
    }

    // Rock beacons blink so hazards read in the dark storm.
    const beaconPulse = 0.55 + 0.45 * Math.sin(time * 3.4);
    this.beanconMat.color.setRGB(beaconPulse, 0.68 * beaconPulse, 0.34 * beaconPulse);

    // Gates: highlight the next one, pulse it gently. Crest gates glow amber.
    if (!surf) {
      for (let i = 0; i < this.gates.length; i++) {
        const g = this.gates[i];
        const isNext = i === nextGateIndex;
        if (isNext) {
          g.mesh.material = g.gate.kind === 'crest' ? this.gateMats.nextCrest : this.gateMats.next;
          const s = 1 + 0.045 * Math.sin(time * 4.5);
          g.mesh.scale.set(s, s, s);
        } else {
          g.mesh.scale.set(1, 1, 1);
        }
      }
    }

    // Surf mode: closeout wall + buoy / ring markers.
    if (surf) {
      this.closeout.visible = true;
      this.closeout.position.set(boat.x, 13.5, surf.wallZ);
      this.closeoutUniforms.uTime.value = time;
      for (const b of this.lowBuoys) b.visible = false;
      for (const r of this.highRings) r.visible = false;
      let li = 0;
      let hi = 0;
      for (const m of surf.marks) {
        if (m.kind === 'low' && li < this.lowBuoys.length) {
          const b = this.lowBuoys[li++];
          b.visible = true;
          b.position.set(m.x, m.y + Math.sin(time * 3 + m.z) * 0.15, m.z);
          const bp = 1 + 0.08 * Math.sin(time * 4 + m.z);
          b.scale.set(bp, bp, bp);
        } else if (m.kind === 'high' && hi < this.highRings.length) {
          const r = this.highRings[hi++];
          r.visible = true;
          r.position.set(m.x, m.y, m.z);
          r.rotation.z = time * 1.2;
          const rs = 1 + 0.05 * Math.sin(time * 4.5 + m.z);
          r.scale.set(rs, rs, rs);
        }
      }
    } else {
      this.closeout.visible = false;
      for (const b of this.lowBuoys) b.visible = false;
      for (const r of this.highRings) r.visible = false;
    }

    // Wake foam and rooster tail while moving on water.
    if (boat.wipeout <= 0 && !boat.airborne && speed > 3) {
      const rate = 18 + speed * 1.6 + (boat.boosting ? 24 : 0) + (extreme ? 42 : 0);
      this.wakeAccum += rate * dt;
      const rx = -Math.cos(boat.yaw);
      const rz = Math.sin(boat.yaw);
      while (this.wakeAccum >= 1) {
        this.wakeAccum -= 1;
        const i = this.wakeCursor;
        this.wakeCursor = (this.wakeCursor + 1) % this.wakeLife.length;
        const side = Math.random() < 0.5 ? -1 : 1;
        const lateral = side * (0.35 + Math.random() * 0.7);
        const o = i * 3;
        this.wakePositions[o] = boat.x - fx * 2.5 + rx * lateral;
        this.wakePositions[o + 1] = boat.y - 0.22;
        this.wakePositions[o + 2] = boat.z - fz * 2.5 + rz * lateral;
        const back = 1.2 + Math.random() * 2.2;
        this.wakeVel[o] = -fx * back + rx * side * (0.6 + Math.random());
        this.wakeVel[o + 1] = 0.25 + Math.random() * 0.7 + (boat.boosting ? 0.5 : 0);
        this.wakeVel[o + 2] = -fz * back + rz * side * (0.6 + Math.random());
        this.wakeLife[i] = 0.7 + Math.random() * 0.7;
      }
    } else {
      this.wakeAccum = 0;
    }
    for (let i = 0; i < this.wakeLife.length; i++) {
      if (this.wakeLife[i] <= 0) continue;
      this.wakeLife[i] -= dt;
      const o = i * 3;
      if (this.wakeLife[i] <= 0) {
        this.wakePositions[o + 1] = -999;
        continue;
      }
      this.wakeVel[o + 1] -= 1.2 * dt;
      this.wakePositions[o] += this.wakeVel[o] * dt;
      this.wakePositions[o + 1] += this.wakeVel[o + 1] * dt;
      this.wakePositions[o + 2] += this.wakeVel[o + 2] * dt;
    }
    (this.wake.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;

    this.renderer.render(this.scene, this.camera);
  }

  private updateEnvironment(
    dt: number,
    time: number,
    storm: number,
    ampScale: number,
    flash: number,
    cx: number,
    cz: number,
    mode: 'legacy' | 'duel' = 'legacy',
    tempest = false,
  ): void {
    const duel = mode === 'duel';
    const stormDuel = duel && tempest ? storm * 1.3 : storm;
    const stormMix = Math.min(1, stormDuel);
    if (duel) {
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
      this.renderer.toneMappingExposure = (1.04 + 0.16 * stormMix) * (tempest ? 0.88 : 1);
    } else {
      mixColor(tmpColorA, PALETTE_CALM.top, PALETTE_STORM.top, storm);
      mixColor(tmpColorB, PALETTE_CALM.horizon, PALETTE_STORM.horizon, storm);
      mixColor(tmpColorC, PALETTE_CALM.fog, PALETTE_STORM.fog, storm);
      mixColor(this.ocean.uniforms.uDeep.value, PALETTE_CALM.deep, PALETTE_STORM.deep, storm);
      mixColor(this.ocean.uniforms.uShallow.value, PALETTE_CALM.shallow, PALETTE_STORM.shallow, storm);
      this.fog.near = 120;
      this.fog.far = 1500;
      this.renderer.toneMappingExposure = 1.08;
    }
    this.fog.color.copy(tmpColorC);
    this.ocean.uniforms.uSkyTop.value.copy(tmpColorA);
    this.ocean.uniforms.uSkyHorizon.value.copy(tmpColorB);
    this.ocean.uniforms.uFogColor.value.copy(tmpColorC);
    this.ocean.uniforms.uSunDir.value.copy(this.sunDir);
    this.ocean.uniforms.uSunColor.value.setHex(duel ? 0xb8d2ea : 0xa9c4d8);
    this.ocean.uniforms.uTime.value = time;
    this.ocean.uniforms.uStorm.value = ampScale;
    this.ocean.uniforms.uCenter.value.set(cx, cz);
    this.ocean.uniforms.uFlash.value = flash;
    if (duel) {
      this.ocean.uniforms.uFlashDir.value.copy(DUEL_MOON_DIR);
      this.ocean.uniforms.uSSSColor.value.setHex(0x1b6f73);
      this.ocean.uniforms.uFoamColor.value.setHex(0xb4c4c8);
    } else {
      this.ocean.uniforms.uFlashDir.value.copy(this.sunDir);
    }

    this.sky.uniforms.uTop.value.copy(tmpColorA);
    this.sky.uniforms.uHorizon.value.copy(tmpColorB);
    this.sky.uniforms.uFogColor.value.copy(tmpColorC);
    this.sky.uniforms.uTime.value = time;
    this.sky.uniforms.uStorm.value = duel ? stormMix : storm;
    this.sky.uniforms.uFlash.value = flash;
    this.sky.uniforms.uFlashColor.value.setHex(0xdceaff);
    this.sky.uniforms.uMoonDir.value.copy(DUEL_MOON_DIR);
    this.sky.uniforms.uMoonColor.value.setHex(0xbfd9ff);
    this.sky.uniforms.uMoonStrength.value = duel ? 0.35 + 0.72 * stormDuel : 0;
    this.sky.mesh.position.copy(this.camera.position);

    if (duel) {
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
    } else {
      this.hemi.color.setHex(0x8aa6bd);
      this.hemi.groundColor.setHex(0x0a141c);
      this.hemi.intensity = 0.62 - 0.26 * storm + flash * 1.5;
      this.sun.color.setHex(0x9fb8cc);
      this.sun.intensity = 0.72 - 0.38 * storm + flash * 0.9;
      if (this.rimLight) this.rimLight.intensity = 0;
      if (this.flashLight) this.flashLight.intensity = 0;
    }

    // Rain: line streaks for duel, legacy point sprites otherwise.
    if (duel) {
      this.rain.visible = false;
      const rl = this.rainLines;
      const drops = this.rainDrops;
      const linePos = this.rainLinePositions;
      if (rl && drops && linePos) {
        const rlMat = rl.material as THREE.LineBasicMaterial;
        rlMat.opacity = 0.14 + stormDuel * 0.2 + flash * 0.35;
        rlMat.color.setRGB(0.62 + flash * 0.35, 0.74 + flash * 0.3, 0.82 + flash * 0.25);
        const fall = 30 + stormDuel * 8;
        const windX = 5.5 * (tempest ? 1.3 : 1);
        const windZ = -4.0 * (tempest ? 1.3 : 1);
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
            drops[i] = camX + (Math.random() - 0.5) * 90;
            drops[i + 1] = camY + 8 + Math.random() * 28;
            drops[i + 2] = camZ + (Math.random() - 0.5) * 90;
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
    } else {
      this.rain.visible = true;
      const rainMat = this.rain.material as THREE.PointsMaterial;
      rainMat.opacity = 0.08 + storm * 0.5;
      if (storm > 0.03) {
        const fall = (20 + storm * 16) * dt;
        const camX = this.camera.position.x;
        const camY = this.camera.position.y;
        const camZ = this.camera.position.z;
        for (let i = 0; i < this.rainPositions.length; i += 3) {
          this.rainPositions[i + 1] -= fall;
          this.rainPositions[i] += 2.2 * dt;
          this.rainPositions[i + 2] -= 1.1 * dt;
          if (
            this.rainPositions[i + 1] < camY - 10 ||
            Math.abs(this.rainPositions[i] - camX) > 45 ||
            Math.abs(this.rainPositions[i + 2] - camZ) > 45
          ) {
            this.rainPositions[i] = camX + (Math.random() - 0.5) * 70;
            this.rainPositions[i + 1] = camY + 8 + Math.random() * 14;
            this.rainPositions[i + 2] = camZ + (Math.random() - 0.5) * 70;
          }
        }
        (this.rain.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      }

      // Legacy splash particle pool.
      for (let i = 0; i < this.splashLife.length; i++) {
        if (this.splashLife[i] <= 0) continue;
        this.splashLife[i] -= dt;
        const o = i * 3;
        if (this.splashLife[i] <= 0) {
          this.splashPositions[o + 1] = -999;
          continue;
        }
        this.splashVel[o + 1] -= 14 * dt;
        this.splashPositions[o] += this.splashVel[o] * dt;
        this.splashPositions[o + 1] += this.splashVel[o + 1] * dt;
        this.splashPositions[o + 2] += this.splashVel[o + 2] * dt;
      }
      (this.splash.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  enableDuel(opts: { postfx?: boolean; low?: boolean } = {}): void {
    this.duelLow = !!opts.low;
    this.duelQualityTier = opts.low ? 'low' : opts.postfx === false ? 'medium' : 'high';
    this.duelCameraMode = 'chase';
    this.duelLookYaw = 0;
    this.duelZoom = 1;
    this.duelLookYawSm = 0;
    this.duelZoomSm = 1;
    this.duelEnemyDist = 0;
    this.duelFov = 57;
    this.fovKick = 0;
    this.fovKickSm = 0;
    this.duelShakeTime = 0;
    this.shake = 0;
    for (const r of this.recoil) {
      r.roll = 0;
      r.pitch = 0;
      r.y = 0;
    }
    this.boat.group.visible = false;
    this.ghost.group.visible = false;
    this.duelGhostSample = null;
    if (this.duelGhost) this.duelGhost.group.visible = false;
    this.closeout.visible = false;
    for (const b of this.lowBuoys) b.visible = false;
    for (const r of this.highRings) r.visible = false;
    for (const g of this.gates) g.mesh.visible = false;
    for (const r of this.rocks) r.visible = false;
    this.rain.visible = false;
    if (this.duelShips) {
      this.applyDuelQuality();
      return;
    }

    // Duel-only lights (kept out of legacy modes so their shading stays untouched).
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

    this.fx = new FxSystem(this.scene, { low: !!opts.low });
    this.fx.setWind(this.waves.dx[0] * 2.6, this.waves.dz[0] * 2.6);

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

    if (opts.postfx !== false && this.duelQualityTier === 'high' && !this.postfx) {
      try {
        this.postfx = new PostFX(this.renderer, this.scene, this.camera);
      } catch {
        this.postfx = null;
      }
    }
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
      this.rainDrops[o] = (Math.random() - 0.5) * 90;
      this.rainDrops[o + 1] = (Math.random() - 0.5) * 40;
      this.rainDrops[o + 2] = -55 + (Math.random() - 0.5) * 90;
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

    // Lightning bolt strands.
    const boltGeo = new THREE.BufferGeometry();
    boltGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6 * 14 * 3), 3));
    this.boltMat = new THREE.LineBasicMaterial({
      color: new THREE.Color(3.2, 4.0, 5.6),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.bolt = new THREE.LineSegments(boltGeo, this.boltMat);
    this.bolt.frustumCulled = false;
    this.bolt.visible = false;
    this.scene.add(this.bolt);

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

    // Lightning strike-zone telegraph (cyan-white, additive) + reusable strike bolt.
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

    this.strikeGroup = new THREE.Group();
    this.strikeGroup.visible = false;
    this.strikeBoltPositions = new Float32Array(STRIKE_BOLT_FLOATS);
    const strikeBoltGeo = new THREE.BufferGeometry();
    const strikeBoltAttr = new THREE.BufferAttribute(this.strikeBoltPositions, 3);
    strikeBoltAttr.setUsage(THREE.DynamicDrawUsage);
    strikeBoltGeo.setAttribute('position', strikeBoltAttr);
    this.strikeBoltMat = new THREE.LineBasicMaterial({
      color: new THREE.Color(3.0, 4.6, 6.0),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    });
    this.strikeBolt = new THREE.LineSegments(strikeBoltGeo, this.strikeBoltMat);
    this.strikeBolt.frustumCulled = false;
    this.strikeGroup.add(this.strikeBolt);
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
  }

  /** Called when the storm is about to flash so the bolt geometry appears in the sky. */
  triggerLightning(): void {
    if (!this.bolt || !this.boltMat) return;
    this.boltTimer = 0.24;
    const dir = this.tmpVec.subVectors(this.camTarget, this.camPos);
    dir.y = 0;
    if (dir.lengthSq() < 1) dir.set(0, 0, 1);
    dir.normalize();
    const yaw = Math.atan2(dir.x, dir.z) + (Math.random() - 0.5) * 1.1;
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    const dist = 620;
    const baseX = this.camPos.x + fx * dist;
    const baseZ = this.camPos.z + fz * dist;
    const pos: number[] = [];
    for (let s = -1; s <= 1; s++) {
      let px = baseX + rx * s * 1.5;
      let py = 46;
      let pz = baseZ + rz * s * 1.5;
      for (let i = 0; i < 14; i++) {
        const t = (i + 1) / 14;
        const y = 46 + t * 440;
        const off = (Math.random() - 0.5) * (s === 0 ? 74 : 108) + s * 2.4;
        const nx = baseX + rx * off + fx * (Math.random() - 0.5) * 22;
        const nz = baseZ + rz * off + fz * (Math.random() - 0.5) * 22;
        pos.push(px, py, pz, nx, y, nz);
        px = nx;
        py = y;
        pz = nz;
      }
    }
    this.bolt.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    this.bolt.visible = true;
    this.boltMat.opacity = 1;
    if (this.flashLight) {
      this.flashLight.position.set(fx * 140 + rx * (Math.random() - 0.5) * 120, 160, fz * 140 + rz * (Math.random() - 0.5) * 120);
    }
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
    this.boltTimer = 0;
    this.fovKick = 0;
    this.fovKickSm = 0;
    this.duelShakeTime = 0;
    this.strikeT = 0;
    this.strikeFlash = 0;
    this.duelShips?.enemy.setFuseGlow(0);
    if (this.bolt) this.bolt.visible = false;
    if (this.strikeGroup) {
      this.strikeGroup.visible = false;
      this.strikeBoltMat.opacity = 0;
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

  broadsideFx(ship: ShipState, side: 1 | -1, double = false): void {
    if (!this.fx) return;
    this.fx.broadside(ship.x, ship.y, ship.z, ship.yaw, side, ship.side, double);
    const idx = ship.side === 'player' ? 0 : 1;
    this.muzzleLightT[idx] = 0.1;
    this.muzzleLightPower[idx] = double ? 1.7 : 1;
  }

  woodHitFx(ship: ShipState, x: number, y: number, z: number, rake = false): void {
    if (!this.fx) return;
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
    if (ship.side === 'player') {
      this.hitKick(rake ? 1.6 : 0.9);
      this.addShake(rake ? 0.22 : 0.1);
    }
  }

  explosionFx(x: number, y: number, z: number, radius = 35): void {
    this.fx?.explosion(x, y, z, radius);
    this.addShake(0.9);
    this.hitKick(1.5);
    this.blastFlash = Math.min(1, this.blastFlash + 0.85);
  }

  splashFx(x: number, y: number, z: number, scale = 1): void {
    this.fx?.waterSplash(x, y, z, scale);
  }

  /** Reef strike: bolt from the cloud deck to the zone, flash, shake and FOV kick. */
  lightningStrikeFx(x: number, y: number, z: number, radius = LIGHTNING_RADIUS): void {
    this.fx?.lightningStrike(x, y, z, radius);
    this.addShake(0.6);
    this.hitKick(0.9);
    this.strikeFlash = 1;
    this.strikeT = STRIKE_DURATION;
    if (this.flashLight) this.flashLight.position.set(x + 34, 128, z + 44);
    if (!this.strikeGroup) return;
    this.hideZone();
    this.strikeRingBase = radius;
    this.strikeSeed = Math.random() * Math.PI * 2;
    const strands = this.duelLow ? 2 : 3;
    const segs = this.duelLow ? 8 : 12;
    const pos = this.strikeBoltPositions;
    const topY = y + STRIKE_BEAM_HEIGHT;
    let o = 0;
    for (let s = 0; s < strands; s++) {
      const spread = s === 0 ? 0 : 0.6 * radius;
      const topX = x + (Math.random() - 0.5) * spread;
      const topZ = z + (Math.random() - 0.5) * spread;
      const bottomX = x + (Math.random() - 0.5) * (s === 0 ? 0 : radius * 0.3);
      const bottomZ = z + (Math.random() - 0.5) * (s === 0 ? 0 : radius * 0.3);
      const amp = s === 0 ? 3.8 : 2.4;
      let px = topX;
      let py = topY;
      let pz = topZ;
      for (let i = 1; i <= segs; i++) {
        const t = i / segs;
        const bend = amp * Math.sin(t * Math.PI);
        const nx = topX + (bottomX - topX) * t + (Math.random() - 0.5) * bend * 2;
        const nz = topZ + (bottomZ - topZ) * t + (Math.random() - 0.5) * bend * 2;
        const ny = topY + (y - topY) * t + (i < segs ? (Math.random() - 0.5) * 3 : 0);
        pos[o++] = px;
        pos[o++] = py;
        pos[o++] = pz;
        pos[o++] = nx;
        pos[o++] = ny;
        pos[o++] = nz;
        px = nx;
        py = ny;
        pz = nz;
      }
    }
    const attr = this.strikeBolt.geometry.getAttribute('position') as THREE.BufferAttribute;
    attr.needsUpdate = true;
    this.strikeBolt.geometry.setDrawRange(0, strands * segs * 2);
    this.strikeColumn.position.set(x, y + STRIKE_BEAM_HEIGHT * 0.5, z);
    this.strikeColumn.scale.set(radius * 0.18, STRIKE_BEAM_HEIGHT, radius * 0.18);
    this.strikeRing.position.set(x, y + 0.3, z);
    this.strikeRing.scale.set(radius * 0.6, radius * 0.6, 1);
    this.strikeBoltMat.opacity = 1;
    this.strikeColumnMat.opacity = 0.85;
    this.strikeRingMat.opacity = 0.95;
    this.strikeGroup.visible = true;
  }

  /** Cannonball chipping a reef: small rock burst, faint shake. */
  reefShellFx(x: number, y: number, z: number): void {
    this.fx?.reefHit(x, y, z, 0.65);
    this.addShake(0.06);
  }

  /** Ship grounding on a reef: heavier rock burst, dampened recoil, kick and shake. */
  reefShipFx(ship: ShipState, x: number, y: number, z: number): void {
    this.fx?.reefHit(x, y, z, 1.5);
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
    this.camera.fov = 57;
    this.camera.updateProjectionMatrix();
    this.shake = 0;
    this.fovKick = 0;
    this.fovKickSm = 0;
    this.duelShakeTime = 0;
    const ang = bearingTo(p, duel.enemy.x, duel.enemy.z);
    this.duelCamSide = ang >= 0 ? 1 : -1;
    this.resetDuelFx();
    this.syncReefs(duel.reefs);
  }

  projectPoint(x: number, y: number, z: number): { x: number; y: number; visible: boolean; infront: boolean } {
    this.camera.updateMatrixWorld();
    const local = this.tmpVec.set(x, y, z).applyMatrix4(this.camera.matrixWorldInverse);
    const infront = local.z < 0;
    const ndc = this.tmpVec2.set(x, y, z).project(this.camera);
    const px = (ndc.x * 0.5 + 0.5) * window.innerWidth;
    const py = (-ndc.y * 0.5 + 0.5) * window.innerHeight;
    const visible = infront && Math.abs(ndc.x) <= 0.95 && Math.abs(ndc.y) <= 0.95;
    return { x: px, y: py, visible, infront };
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
  ): void {
    const p = duel.player;
    const e = duel.enemy;
    const fuseLit = duel.enemyFuse >= 0 && !e.dead;
    const fuseUrgency = fuseLit ? Math.min(1, 1 / (0.35 + duel.enemyFuse)) : 0;
    const blastFlash = this.blastFlash;
    this.blastFlash = Math.max(0, this.blastFlash - dt * 3.5);
    this.strikeFlash = Math.max(0, this.strikeFlash - dt * 4.5);
    this.strikeT = Math.max(0, this.strikeT - dt);
    const vfxFlash = Math.min(2.2, flash + blastFlash + this.strikeFlash) * (this.duelReduceMotion ? 0.35 : 1);
    const reduced = this.duelReduceMotion;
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
    this.camera.fov = this.duelFov + (reduced ? 0 : this.fovKickSm * qScale);
    this.camera.updateProjectionMatrix();
    this.camera.lookAt(this.camTarget.x, this.camTarget.y, this.camTarget.z);

    this.updateEnvironment(dt, time, storm, ampScale, vfxFlash, p.x, p.z, 'duel', tempest);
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

    // Storm wall alert + lightning bolt fade.
    if (this.stormWallUniforms) {
      const pr = Math.hypot(p.x, p.z);
      const alert = Math.max(0, Math.min(1, (pr - (ARENA_RADIUS - 70)) / 60));
      this.stormWallUniforms.uTime.value = time;
      this.stormWallUniforms.uAlert.value = tempest ? Math.min(1, alert * 1.3) : alert;
      this.stormWallUniforms.uFlash.value = vfxFlash;
      this.stormWallUniforms.uFogColor.value.copy(this.fog.color);
    }
    if (this.boltTimer > 0 && this.bolt && this.boltMat) {
      this.boltTimer = Math.max(0, this.boltTimer - dt);
      const age = 0.24 - this.boltTimer;
      const pulse = Math.max(Math.exp(-16 * age), 0.55 * Math.exp(-Math.pow((age - 0.075) / 0.02, 2)));
      this.boltMat.opacity = Math.max(0, Math.min(1, pulse * (reduced ? 0.35 : 1)));
      this.bolt.visible = this.boltTimer > 0;
    } else if (this.bolt) {
      this.bolt.visible = false;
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
    } else {
      this.hideZone();
    }

    // Strike bolt, pillar and shock ring fade-out.
    if (this.strikeGroup) {
      if (this.strikeT > 0) {
        const k = this.strikeT / STRIKE_DURATION;
        const flick = (0.72 + 0.28 * Math.sin(time * 95 + this.strikeSeed)) * (reduced ? 0.35 : 1);
        this.strikeBoltMat.opacity = Math.min(1, k * 1.3) * flick;
        this.strikeColumnMat.opacity = k * k * 0.9 * flick;
        this.strikeRingMat.opacity = k * k * 0.95 * (reduced ? 0.35 : 1);
        const rs = this.strikeRingBase * (0.55 + 0.5 * (1 - k));
        this.strikeRing.scale.set(rs, rs, 1);
        this.strikeGroup.visible = true;
      } else {
        this.strikeGroup.visible = false;
      }
    }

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
              const a = Math.random() * Math.PI * 2;
              const r = 7 + Math.random() * 10;
              fxs.foam(s.x + Math.cos(a) * r, s.y, s.z + Math.sin(a) * r, 1.5 + Math.random() * 0.8, 1.6 + Math.random(), 0.5);
            }
          }
          continue;
        }
        const hull = s.hull;
        if (hull < 60) {
          const rate = hull < 25 ? 11 : hull < 45 ? 6 : 2.5;
          this.smokeAccumDuel[si] += rate * dt;
          while (this.smokeAccumDuel[si] >= 1) {
            this.smokeAccumDuel[si] -= 1;
            const fwd = -3 + Math.random() * 8;
            fxs.smokePuff(
              s.x + sx * fwd + (Math.random() - 0.5) * 3,
              s.y + 4.2,
              s.z + sz * fwd + (Math.random() - 0.5) * 3,
              hull < 25 ? 0.16 : 0.25,
              hull < 25 ? 1.25 : 0.95,
            );
          }
        } else {
          this.smokeAccumDuel[si] = 0;
        }
        if (hull < 38) {
          this.fireAccumDuel[si] += 14 * dt;
          while (this.fireAccumDuel[si] >= 1) {
            this.fireAccumDuel[si] -= 1;
            const fwd = -2 + Math.random() * 6;
            fxs.flame(s.x + sx * fwd + (Math.random() - 0.5) * 2.2, s.y + 3.6 + Math.random() * 1.4, s.z + sz * fwd + (Math.random() - 0.5) * 2.2, 1.1);
            if (Math.random() < 0.35) fxs.smokePuff(s.x + sx * fwd, s.y + 5.5, s.z + sz * fwd, 0.12, 1.3);
          }
        } else {
          this.fireAccumDuel[si] = 0;
        }
        // Foam wake + bow spray.
        if (s.speed > 1.5) {
          this.wakeAccumDuel[si] += (3 + s.speed * 1.7) * dt;
          while (this.wakeAccumDuel[si] >= 1) {
            this.wakeAccumDuel[si] -= 1;
            const lat = (Math.random() - 0.5) * 2 * (2.0 + s.speed * 0.12);
            const sternFwd = -14 - Math.random() * 3;
            fxs.foam(
              s.x + sx * sternFwd + wx * lat,
              s.y,
              s.z + sz * sternFwd + wz * lat,
              0.75 + s.speed * 0.13,
              1.5 + Math.random() * 0.8,
              0.34,
              -sx * 0.4,
              -sz * 0.4,
            );
          }
        } else {
          this.wakeAccumDuel[si] = 0;
        }
        if (s.speed > 4) {
          this.sprayAccumDuel[si] += (s.speed / 11) * 2.4 * dt;
          while (this.sprayAccumDuel[si] >= 1) {
            this.sprayAccumDuel[si] -= 1;
            const bowX = s.x + sx * 15.5;
            const bowZ = s.z + sz * 15.5;
            const bowY = sampleWave(this.waves, bowX, bowZ, time, ampScale).y + 0.4;
            fxs.spray(bowX, bowY, bowZ, sx, sz, s.speed / 11);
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
          const fwd = -3 + Math.random() * 6;
          const lat = (Math.random() - 0.5) * 3.2;
          const bx = e.x + sx * fwd + wx * lat;
          const bz = e.z + sz * fwd + wz * lat;
          fxs.flame(bx, e.y + 3.4 + Math.random() * 1.4, bz, 0.65 + 0.65 * fuseUrgency);
          if (Math.random() < 0.4) fxs.smokePuff(bx, e.y + 4.9, bz, 0.12, 0.85 + 0.4 * fuseUrgency);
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
          if (Math.random() < 0.55) fxs.shellTrail(shl.x, shl.y, shl.z);
        } else {
          mesh.visible = false;
        }
      }

      fxs.update(dt, time, (x, z) => sampleWave(this.waves, x, z, time, ampScale).y);
    }

    const post = this.postfx;
    if (post && this.postfxEnabled && this.duelQualityTier === 'high') post.render();
    else this.renderer.render(this.scene, this.camera);
  }

  private postfxEnabled = true;

  setPostFX(on: boolean): void {
    this.postfxEnabled = on;
    if (on && !this.postfx && this.duelShips) this.applyDuelQuality();
    else this.postfx?.setEnabled(on && this.duelQualityTier === 'high');
  }
}

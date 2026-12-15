import * as THREE from 'three';
import { sampleWave, type WaveSet } from '../sim/waves.ts';
import { ARENA_RADIUS, type DuelState, type ShipState } from '../sim/duel.ts';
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

const tmpColorA = new THREE.Color();
const tmpColorB = new THREE.Color();
const tmpColorC = new THREE.Color();

function mixColor(out: THREE.Color, a: THREE.Color, b: THREE.Color, t: number): THREE.Color {
  return out.copy(a).lerp(b, t);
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

// Greybox tall ship: box hull with raised stern, three masts and flat sails. Replaced by the
// procedural lofted hull in the art pass (post day-5 gate).
function createDuelShipMesh(isPlayer: boolean): THREE.Group {
  const group = new THREE.Group();
  group.rotation.order = 'YXZ';

  const hullMat = new THREE.MeshStandardMaterial({
    color: isPlayer ? 0x1d4d5c : 0x5c2222,
    roughness: 0.78,
    metalness: 0.08,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: isPlayer ? 0x2f6b7a : 0x7a3030,
    roughness: 0.55,
    metalness: 0.2,
  });
  const mastMat = new THREE.MeshStandardMaterial({ color: 0x2a2119, roughness: 0.85 });
  const sailMat = new THREE.MeshStandardMaterial({
    color: isPlayer ? 0xc4d8de : 0xc9b8a4,
    roughness: 0.92,
    side: THREE.DoubleSide,
  });
  const darkMat = new THREE.MeshBasicMaterial({ color: isPlayer ? 0x0b1c22 : 0x220c0c });

  const hull = new THREE.Mesh(new THREE.BoxGeometry(8, 3.6, 30), hullMat);
  hull.position.y = 0.8;
  group.add(hull);

  const bow = new THREE.Mesh(new THREE.BoxGeometry(4.6, 2.6, 7), hullMat);
  bow.position.set(0, 0.55, 18);
  group.add(bow);

  const sternCastle = new THREE.Mesh(new THREE.BoxGeometry(7.2, 2.8, 8), trimMat);
  sternCastle.position.set(0, 3.8, -10);
  group.add(sternCastle);

  const forecastle = new THREE.Mesh(new THREE.BoxGeometry(5.4, 1.5, 4.5), trimMat);
  forecastle.position.set(0, 3.2, 11.5);
  group.add(forecastle);

  // Gunport stripe so broadsides read at a glance.
  for (const side of [1, -1]) {
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.7, 22), darkMat);
    stripe.position.set(side * 4.05, 1.4, 0);
    group.add(stripe);
  }

  const masts: [number, number, number, number][] = [
    [-8, 19, 11, 6.5],
    [1, 22.5, 12, 7.5],
    [9, 18, 9.5, 5.5],
  ];
  for (const [mz, height, sailW, sailH] of masts) {
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.34, height, 6), mastMat);
    mast.position.set(0, 2.5 + height / 2, mz);
    group.add(mast);

    const yard = new THREE.Mesh(new THREE.BoxGeometry(sailW + 1.2, 0.28, 0.28), mastMat);
    const topY = 2.5 + height * 0.78;
    yard.position.set(0, topY, mz);
    group.add(yard);

    const sail = new THREE.Mesh(new THREE.PlaneGeometry(sailW, sailH), sailMat);
    sail.position.set(0, topY - sailH / 2 - 0.35, mz + 0.25);
    group.add(sail);

    const flag = new THREE.Mesh(
      new THREE.PlaneGeometry(2.4, 1.3),
      new THREE.MeshBasicMaterial({ color: isPlayer ? 0x6fe3f2 : 0xff6a4a, side: THREE.DoubleSide }),
    );
    flag.position.set(0, 2.5 + height + 0.4, mz - 1.25);
    group.add(flag);
  }

  const bowsprit = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.22, 10, 6), mastMat);
  bowsprit.rotation.x = Math.PI / 2;
  bowsprit.position.set(0, 3.6, 22);
  group.add(bowsprit);

  const sternLight = new THREE.Mesh(
    new THREE.SphereGeometry(0.28, 8, 6),
    new THREE.MeshBasicMaterial({ color: 0xffe0a0 }),
  );
  sternLight.position.set(0, 5.4, -13.8);
  group.add(sternLight);

  return group;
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
  private duelShips: { player: THREE.Group; enemy: THREE.Group } | null = null;
  private shellPool: THREE.Mesh[] = [];
  private wakeAccumDuel = [0, 0];
  private tmpVec = new THREE.Vector3();
  private tmpVec2 = new THREE.Vector3();

  private camPos = new THREE.Vector3();
  private camTarget = new THREE.Vector3();
  private shake = 0;
  private sunDir = new THREE.Vector3(0.35, 0.55, -0.65).normalize();

  constructor(canvas: HTMLCanvasElement, waves: WaveSet) {
    this.waves = waves;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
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

  private onResize(): void {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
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
    this.shake = Math.min(1.4, this.shake + amount);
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
  ): void {
    mixColor(tmpColorA, PALETTE_CALM.top, PALETTE_STORM.top, storm);
    mixColor(tmpColorB, PALETTE_CALM.horizon, PALETTE_STORM.horizon, storm);
    mixColor(tmpColorC, PALETTE_CALM.fog, PALETTE_STORM.fog, storm);
    this.fog.color.copy(tmpColorC);
    mixColor(this.ocean.uniforms.uDeep.value, PALETTE_CALM.deep, PALETTE_STORM.deep, storm);
    mixColor(this.ocean.uniforms.uShallow.value, PALETTE_CALM.shallow, PALETTE_STORM.shallow, storm);
    this.ocean.uniforms.uSkyTop.value.copy(tmpColorA);
    this.ocean.uniforms.uSkyHorizon.value.copy(tmpColorB);
    this.ocean.uniforms.uFogColor.value.copy(tmpColorC);
    this.ocean.uniforms.uSunDir.value.copy(this.sunDir);
    this.ocean.uniforms.uSunColor.value.set(0xa9c4d8);
    this.ocean.uniforms.uTime.value = time;
    this.ocean.uniforms.uStorm.value = ampScale;
    this.ocean.uniforms.uCenter.value.set(cx, cz);
    this.ocean.uniforms.uFlash.value = flash;

    this.sky.uniforms.uTop.value.copy(tmpColorA);
    this.sky.uniforms.uHorizon.value.copy(tmpColorB);
    this.sky.uniforms.uFogColor.value.copy(tmpColorC);
    this.sky.uniforms.uTime.value = time;
    this.sky.uniforms.uStorm.value = storm;
    this.sky.uniforms.uFlash.value = flash;
    this.sky.mesh.position.copy(this.camera.position);

    this.hemi.intensity = 0.62 - 0.26 * storm + flash * 1.5;
    this.sun.intensity = 0.72 - 0.38 * storm + flash * 0.9;

    // Rain around the camera.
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

    // Splash particles.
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

  enableDuel(): void {
    this.boat.group.visible = false;
    this.ghost.group.visible = false;
    this.closeout.visible = false;
    for (const b of this.lowBuoys) b.visible = false;
    for (const r of this.highRings) r.visible = false;
    if (this.duelShips) return;

    const player = createDuelShipMesh(true);
    const enemy = createDuelShipMesh(false);
    this.scene.add(player);
    this.scene.add(enemy);
    this.duelShips = { player, enemy };

    const arena = new THREE.Group();
    const wall = new THREE.Mesh(
      new THREE.CylinderGeometry(ARENA_RADIUS, ARENA_RADIUS, 44, 96, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0x4f94a6,
        transparent: true,
        opacity: 0.07,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    wall.position.y = 14;
    arena.add(wall);
    const ringGeo = new THREE.RingGeometry(ARENA_RADIUS - 4, ARENA_RADIUS, 128);
    ringGeo.rotateX(-Math.PI / 2);
    const ring = new THREE.Mesh(
      ringGeo,
      new THREE.MeshBasicMaterial({
        color: 0x6fe3f2,
        transparent: true,
        opacity: 0.32,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    ring.position.y = 1.4;
    arena.add(ring);
    this.scene.add(arena);

    const shellGeo = new THREE.SphereGeometry(0.42, 6, 5);
    const shellMat = new THREE.MeshBasicMaterial({ color: 0xffd27a });
    for (let i = 0; i < 48; i++) {
      const shell = new THREE.Mesh(shellGeo, shellMat);
      shell.visible = false;
      shell.frustumCulled = false;
      this.scene.add(shell);
      this.shellPool.push(shell);
    }
  }

  resetCameraDuel(duel: DuelState): void {
    const p = duel.player;
    const fx = Math.sin(p.yaw);
    const fz = Math.cos(p.yaw);
    this.camPos.set(p.x - fx * 68, p.y + 21, p.z - fz * 68);
    this.camTarget.set(p.x + fx * 20, p.y + 4, p.z + fz * 20);
    this.shake = 0;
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

  updateDuel(dt: number, duel: DuelState, time: number, storm: number, ampScale: number, flash: number): void {
    const p = duel.player;
    const e = duel.enemy;
    const fx = Math.sin(p.yaw);
    const fz = Math.cos(p.yaw);

    const kPos = 1 - Math.exp(-4.5 * dt);
    const kTgt = 1 - Math.exp(-7 * dt);
    this.camPos.x += (p.x - fx * 68 - this.camPos.x) * kPos;
    this.camPos.y += (p.y + 21 - this.camPos.y) * kPos;
    this.camPos.z += (p.z - fz * 68 - this.camPos.z) * kPos;
    const minCamY = sampleWave(this.waves, this.camPos.x, this.camPos.z, time, ampScale).y + 3;
    if (this.camPos.y < minCamY) this.camPos.y = minCamY;

    const aheadX = p.x + fx * 20;
    const aheadY = p.y + 4;
    const aheadZ = p.z + fz * 20;
    const targetX = aheadX + (e.x - aheadX) * 0.3;
    const targetY = aheadY + (e.y + 4 - aheadY) * 0.3;
    const targetZ = aheadZ + (e.z - aheadZ) * 0.3;
    this.camTarget.x += (targetX - this.camTarget.x) * kTgt;
    this.camTarget.y += (targetY - this.camTarget.y) * kTgt;
    this.camTarget.z += (targetZ - this.camTarget.z) * kTgt;

    this.shake = Math.max(0, this.shake - dt * 2.4);
    const sh = this.shake * this.shake;
    this.camera.position.set(
      this.camPos.x + (Math.random() - 0.5) * sh * 0.8,
      this.camPos.y + (Math.random() - 0.5) * sh * 0.6,
      this.camPos.z + (Math.random() - 0.5) * sh * 0.8,
    );
    this.camera.fov += (58 - this.camera.fov) * kPos;
    this.camera.updateProjectionMatrix();
    this.camera.lookAt(
      this.camTarget.x + (Math.random() - 0.5) * sh * 0.3,
      this.camTarget.y + (Math.random() - 0.5) * sh * 0.2,
      this.camTarget.z + (Math.random() - 0.5) * sh * 0.3,
    );

    this.updateEnvironment(dt, time, storm, ampScale, flash, p.x, p.z);

    const place = (group: THREE.Group, s: ShipState): void => {
      const sink = s.sinkT;
      group.position.set(s.x, s.y - sink * sink * 18, s.z);
      group.rotation.y = s.yaw;
      group.rotation.x = -s.pitch + sink * 0.3;
      group.rotation.z = s.roll + sink * 1.1 * (s.side === 'player' ? 1 : -1);
      group.visible = sink < 0.98;
    };
    if (this.duelShips) {
      place(this.duelShips.player, p);
      place(this.duelShips.enemy, e);
    }

    for (let i = 0; i < this.shellPool.length; i++) {
      const mesh = this.shellPool[i];
      const shl = duel.shells[i];
      if (shl) {
        mesh.visible = true;
        mesh.position.set(shl.x, shl.y, shl.z);
      } else {
        mesh.visible = false;
      }
    }

    // Simple stern wakes for both ships.
    const ships = [p, e];
    for (let si = 0; si < 2; si++) {
      const s = ships[si];
      if (s.dead || s.speed < 2) {
        this.wakeAccumDuel[si] = 0;
        continue;
      }
      this.wakeAccumDuel[si] += (8 + s.speed * 0.8) * dt;
      const sxf = Math.sin(s.yaw);
      const szf = Math.cos(s.yaw);
      const rx = Math.cos(s.yaw);
      const rz = -Math.sin(s.yaw);
      while (this.wakeAccumDuel[si] >= 1) {
        this.wakeAccumDuel[si] -= 1;
        const i = this.wakeCursor;
        this.wakeCursor = (this.wakeCursor + 1) % this.wakeLife.length;
        const side = Math.random() < 0.5 ? -1 : 1;
        const lateral = side * (2.5 + Math.random() * 2.5);
        const o = i * 3;
        this.wakePositions[o] = s.x - sxf * 15 + rx * lateral;
        this.wakePositions[o + 1] = s.y - 0.2;
        this.wakePositions[o + 2] = s.z - szf * 15 + rz * lateral;
        this.wakeVel[o] = -sxf * (0.6 + Math.random()) + rx * side * 0.5;
        this.wakeVel[o + 1] = 0.2 + Math.random() * 0.5;
        this.wakeVel[o + 2] = -szf * (0.6 + Math.random()) + rz * side * 0.5;
        this.wakeLife[i] = 0.9 + Math.random() * 0.9;
      }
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
}

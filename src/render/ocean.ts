import * as THREE from 'three';
import { WAVE_COUNT, type WaveSet } from '../sim/waves.ts';
import { qualityLod, type DuelQualityTier } from '../sim/duelSettings.ts';

const vertexShader = /* glsl */ `
uniform float uTime;
uniform float uStorm;
uniform vec2 uCenter;
uniform vec4 uWaveA[${WAVE_COUNT}]; // dir.x, dir.z, amplitude, wavelength
uniform vec4 uWaveB[${WAVE_COUNT}]; // steepness Q, phase, -, -

varying vec3 vWorld;
varying vec3 vNormal;
varying float vFoam;
varying float vDist;

void main() {
  vec2 base = position.xz + uCenter;
  vec3 p = vec3(base.x, 0.0, base.y);
  vec3 du = vec3(1.0, 0.0, 0.0);
  vec3 dv = vec3(0.0, 0.0, 1.0);

  for (int i = 0; i < ${WAVE_COUNT}; i++) {
    vec2 d = normalize(uWaveA[i].xy);
    float amp = uWaveA[i].z * uStorm;
    float k = 6.28318530718 / uWaveA[i].w;
    float w = sqrt(9.81 * k);
    float phi = k * dot(d, base) - w * uTime + uWaveB[i].y;
    float c = cos(phi);
    float s = sin(phi);
    float Q = uWaveB[i].x;

    p.x += Q * amp * d.x * c;
    p.z += Q * amp * d.y * c;
    p.y += amp * s;

    float qak = Q * amp * k * s;
    float yak = amp * k * c;

    du += vec3(-qak * d.x * d.x, yak * d.x, -qak * d.x * d.y);
    dv += vec3(-qak * d.x * d.y, yak * d.y, -qak * d.y * d.y);
  }

  // Analytic Jacobian of the horizontal displacement; 1 - J peaks on compressed crests.
  float jac = du.x * dv.z - du.z * dv.x;
  vFoam = clamp(1.0 - jac, 0.0, 1.0);
  vNormal = normalize(cross(dv, du));
  vWorld = p;
  vDist = length(p - cameraPosition);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}
`;

const fragmentShader = /* glsl */ `
uniform vec3 uDeep;
uniform vec3 uShallow;
uniform vec3 uSkyTop;
uniform vec3 uSkyHorizon;
uniform vec3 uFogColor;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSSSColor;
uniform vec3 uFoamColor;
uniform vec3 uFlashDir;
uniform vec2 uWind;
uniform float uTime;
uniform float uStorm;
uniform float uFlash;
uniform float uChop;

varying vec3 vWorld;
varying vec3 vNormal;
varying float vFoam;
varying float vDist;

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

void main() {
  vec3 n = normalize(vNormal);
  float nearFade = exp(-vDist * 0.032);
  float n1 = noise(vWorld.xz * 0.16 + vec2(uTime * 0.05, 0.0));
  float n2 = noise(vWorld.xz * 0.42 + vec2(0.0, uTime * 0.09));
  float perturb = (0.28 + 0.16 * uStorm) * (0.35 + 0.65 * nearFade);
  n = normalize(n + vec3((n1 - 0.5) * perturb, 0.0, (n2 - 0.5) * perturb));

  vec3 viewDir = normalize(cameraPosition - vWorld);
  float ndv = clamp(dot(n, viewDir), 0.0, 1.0);
  float fresnel = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);

  vec3 refl = reflect(-viewDir, n);
  vec3 skyCol = mix(uSkyHorizon, uSkyTop, clamp(refl.y * 1.15, 0.0, 1.0));

  vec3 baseCol = mix(uDeep, uShallow, clamp(n.y * 0.5 + 0.15, 0.0, 1.0));

  // Foam calibrated to the wave set's compression range (uChop ~ sum Q*k*A).
  float normFoam = vFoam / max(uChop, 0.05);
  float crest = smoothstep(0.32, 0.92, normFoam);
  float patchN = noise(vWorld.xz * vec2(0.22, 0.09) + uWind * uTime * 0.05);
  float streak = noise(vWorld.xz * vec2(1.05, 0.3) + uWind * uTime * 0.18);
  float foam = smoothstep(0.34, 0.72, crest * (0.55 + 0.55 * streak) + patchN * 0.18 * uStorm);
  foam *= 0.45 + 0.55 * uStorm;

  // Backlit crest glow (fake subsurface) before foam takes over.
  float back = pow(clamp(-dot(viewDir, uSunDir), 0.0, 1.0), 3.0);
  float face = smoothstep(0.0, 0.55, 1.0 - n.y);
  vec3 col = baseCol;
  col += uSSSColor * back * face * (0.35 * crest + 0.65 * vFoam / max(uChop, 0.05)) * (0.8 + 1.2 * uFlash) * 0.55;

  vec3 colMixed = mix(col, skyCol, clamp(fresnel, 0.0, 1.0));
  col = colMixed;

  // Storm-widened specular + lightning glint.
  float gloss = mix(220.0, 72.0, uStorm);
  vec3 h = normalize(uSunDir + viewDir);
  float spec = pow(max(dot(n, h), 0.0), gloss) * (gloss + 2.0) * 0.04 * (1.0 - foam * 0.8);
  col += uSunColor * spec * (0.55 - 0.2 * uStorm);
  vec3 hf = normalize(uFlashDir + viewDir);
  col += vec3(0.65, 0.78, 1.0) * pow(max(dot(n, hf), 0.0), 96.0) * uFlash * 2.2;

  // Foam lighting.
  vec3 foamLit = uFoamColor * (0.45 + 0.55 * max(dot(n, uSunDir), 0.0)) * (0.72 + 0.45 * uStorm);
  foamLit += vec3(0.65, 0.76, 0.9) * uFlash * 0.55;
  col = mix(col, foamLit, foam * 0.9);

  // Rising spray haze under heavy weather.
  float haze = smoothstep(18.0, 140.0, vDist) * uStorm * 0.14;
  col = mix(col, uFogColor, haze);

  float fog = 1.0 - exp(-vDist * 0.0021);
  col = mix(col, uFogColor + vec3(0.55, 0.65, 0.78) * uFlash, fog);

  col += vec3(0.4, 0.5, 0.62) * uFlash * fresnel * 0.5;

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export interface OceanHandle {
  mesh: THREE.Mesh;
  uniforms: {
    uTime: { value: number };
    uStorm: { value: number };
    uCenter: { value: THREE.Vector2 };
    uWaveA: { value: THREE.Vector4[] };
    uWaveB: { value: THREE.Vector4[] };
    uDeep: { value: THREE.Color };
    uShallow: { value: THREE.Color };
    uSkyTop: { value: THREE.Color };
    uSkyHorizon: { value: THREE.Color };
    uFogColor: { value: THREE.Color };
    uSunDir: { value: THREE.Vector3 };
    uSunColor: { value: THREE.Color };
    uSSSColor: { value: THREE.Color };
    uFoamColor: { value: THREE.Color };
    uFlashDir: { value: THREE.Vector3 };
    uWind: { value: THREE.Vector2 };
    uFlash: { value: number };
    uChop: { value: number };
  };
  tier: DuelQualityTier;
  rings: number;
  sectors: number;
}

const REFERENCE_OCEAN_RINGS = 150;

function buildRadialGrid(rings: number, sectors: number): THREE.BufferGeometry {
  const positions = new Float32Array((rings + 1) * (sectors + 1) * 3);
  let ptr = 0;
  for (let i = 0; i <= rings; i++) {
    // Dense near the boat, coarse at the horizon; lower tiers keep the same radius.
    let r: number;
    if (rings === REFERENCE_OCEAN_RINGS) {
      r = 0.35 * i + 0.055 * i * i;
    } else {
      const x = i / rings;
      r = 0.35 * REFERENCE_OCEAN_RINGS * x + 0.055 * REFERENCE_OCEAN_RINGS * REFERENCE_OCEAN_RINGS * x * x;
    }
    for (let j = 0; j <= sectors; j++) {
      const a = (j / sectors) * Math.PI * 2;
      positions[ptr++] = Math.cos(a) * r;
      positions[ptr++] = 0;
      positions[ptr++] = Math.sin(a) * r;
    }
  }

  const indices = new Uint32Array(rings * sectors * 6);
  let ip = 0;
  const stride = sectors + 1;
  for (let i = 0; i < rings; i++) {
    for (let j = 0; j < sectors; j++) {
      const a = i * stride + j;
      const b = a + stride;
      indices[ip++] = a;
      indices[ip++] = b;
      indices[ip++] = a + 1;
      indices[ip++] = a + 1;
      indices[ip++] = b;
      indices[ip++] = b + 1;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 5000);
  return geo;
}

function normalizeOceanTier(tier: DuelQualityTier): DuelQualityTier {
  return tier === 'low' || tier === 'medium' ? tier : 'high';
}

export function createOcean(waves: WaveSet, tier: DuelQualityTier = 'high'): OceanHandle {
  const safeTier = normalizeOceanTier(tier);
  const lod = qualityLod(safeTier);
  const geometry = buildRadialGrid(lod.oceanRings, lod.oceanSectors);

  const waveA: THREE.Vector4[] = [];
  const waveB: THREE.Vector4[] = [];
  let chop = 0;
  for (let i = 0; i < WAVE_COUNT; i++) {
    waveA.push(new THREE.Vector4(waves.dx[i], waves.dz[i], waves.amp[i], waves.wl[i]));
    waveB.push(new THREE.Vector4(waves.q[i], waves.phase[i], 0, 0));
    chop += waves.q[i] * ((Math.PI * 2) / waves.wl[i]) * waves.amp[i];
  }

  const uniforms: OceanHandle['uniforms'] = {
    uTime: { value: 0 },
    uStorm: { value: 0.6 },
    uCenter: { value: new THREE.Vector2() },
    uWaveA: { value: waveA },
    uWaveB: { value: waveB },
    uDeep: { value: new THREE.Color(0x03090e) },
    uShallow: { value: new THREE.Color(0x0c2833) },
    uSkyTop: { value: new THREE.Color(0x0d1722) },
    uSkyHorizon: { value: new THREE.Color(0x31465a) },
    uFogColor: { value: new THREE.Color(0x223546) },
    uSunDir: { value: new THREE.Vector3(0.35, 0.55, -0.65).normalize() },
    uSunColor: { value: new THREE.Color(0xa9c4d8) },
    uSSSColor: { value: new THREE.Color(0x1b6f73) },
    uFoamColor: { value: new THREE.Color(0xb4c4c8) },
    uFlashDir: { value: new THREE.Vector3(0.35, 0.55, -0.65).normalize() },
    uWind: { value: new THREE.Vector2(waves.dx[0], waves.dz[0]) },
    uFlash: { value: 0 },
    uChop: { value: Math.max(0.05, chop) },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return {
    mesh,
    uniforms,
    tier: safeTier,
    rings: lod.oceanRings,
    sectors: lod.oceanSectors,
  };
}

export function setOceanLod(ocean: OceanHandle, tier: DuelQualityTier): void {
  const safeTier = normalizeOceanTier(tier);
  if (safeTier === ocean.tier) return;
  const lod = qualityLod(safeTier);
  const next = buildRadialGrid(lod.oceanRings, lod.oceanSectors);
  ocean.mesh.geometry.dispose();
  ocean.mesh.geometry = next;
  ocean.tier = safeTier;
  ocean.rings = lod.oceanRings;
  ocean.sectors = lod.oceanSectors;
}

export function disposeOcean(ocean: OceanHandle): void {
  ocean.mesh.geometry.dispose();
  (ocean.mesh.material as THREE.Material).dispose();
}

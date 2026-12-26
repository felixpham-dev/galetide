import * as THREE from 'three';
import { qualityLod, type DuelQualityTier } from '../sim/duelSettings.ts';

const vertexShader = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_Position.z = gl_Position.w; // pin to far plane
}
`;

function skyFragmentShader(cloudOctaves: number, scudOctaves: number): string {
  return /* glsl */ `
uniform vec3 uTop;
uniform vec3 uHorizon;
uniform vec3 uFogColor;
uniform vec3 uFlashColor;
uniform vec3 uMoonDir;
uniform vec3 uMoonColor;
uniform float uFlash;
uniform float uTime;
uniform float uStorm;
uniform float uMoonStrength;

varying vec3 vDir;

float hash(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.7);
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
  float a = 0.5;
  for (int i = 0; i < ${cloudOctaves}; i++) {
    v += noise(p) * a;
    p = p * 2.03 + vec2(17.3, 9.1);
    a *= 0.5;
  }
  return v;
}

float fbm3(vec2 p) {
  float v = 0.0;
  float a = 0.55;
  for (int i = 0; i < ${scudOctaves}; i++) {
    v += noise(p) * a;
    p = p * 2.07 + vec2(5.3, 11.7);
    a *= 0.5;
  }
  return v;
}

void main() {
  vec3 d = normalize(vDir);
  float h = smoothstep(-0.02, 0.6, d.y);
  vec3 col = mix(uHorizon, uTop, h);

  vec2 uv = d.xz / max(d.y + 0.16, 0.06) * 0.55 + vec2(uTime * 0.01, uTime * 0.004);
  float c = fbm(uv * 1.4 + vec2(0.0, uTime * 0.006));
  float cloudMask = smoothstep(0.34, 0.74, c) * smoothstep(-0.01, 0.22, d.y);
  vec3 cloudDark = vec3(0.035, 0.05, 0.065);
  vec3 cloudLight = vec3(0.13, 0.17, 0.21) * (1.0 - 0.35 * uStorm);
  vec3 cloudCol = mix(cloudDark, cloudLight, c);
  col = mix(col, cloudCol, cloudMask * 0.86);

  // Fast low scud layer (reads as torn storm clouds streaming past the moon).
  float sc = fbm3(uv * 2.5 + vec2(uTime * 0.022, -uTime * 0.006));
  float scudMask = smoothstep(0.42, 0.8, sc) * smoothstep(0.0, 0.24, d.y);
  vec3 scudCol = mix(vec3(0.022, 0.032, 0.045), vec3(0.09, 0.12, 0.155), sc) * (1.0 - 0.25 * uStorm);
  col = mix(col, scudCol, scudMask * 0.5);

  // Moon disc, halo and cheap angular shafts through the clouds.
  vec3 md = normalize(uMoonDir);
  float moonDot = max(dot(d, md), 0.0);
  float moonDisc = smoothstep(0.99955, 0.99982, moonDot) * (1.0 - cloudMask * 0.85) * (1.0 - scudMask * 0.7);
  float moonHalo = pow(moonDot, 180.0) * 0.65 + pow(moonDot, 14.0) * 0.11;
  float openSky = (1.0 - cloudMask * 0.75) * (1.0 - scudMask * 0.5);
  col += uMoonColor * uMoonStrength * (moonDisc * 2.4 + moonHalo * openSky);
  vec2 m2 = normalize(md.xz + 1e-4);
  vec2 d2 = normalize(d.xz + 1e-4);
  float shafts = pow(max(dot(d2, m2), 0.0), 9.0) * exp(-abs(d.y - 0.18) * 8.0) * openSky * smoothstep(-0.04, 0.08, d.y);
  col += uMoonColor * uMoonStrength * shafts * 0.16;

  // Rain curtains hanging below the cloud deck near the horizon.
  if (d.y < 0.18) {
    float az = atan(d.z, d.x);
    float sheet = noise(vec2(az * 5.0 + uTime * 0.05, d.y * 12.0 + uTime * 0.02));
    col *= 1.0 - 0.24 * uStorm * smoothstep(0.52, 0.86, sheet) * smoothstep(0.18, 0.0, d.y);
  }

  // Storm wall near the horizon.
  col = mix(col, uFogColor, smoothstep(0.08, -0.02, d.y) * 0.85);

  // Lightning lights the cloud deck from inside.
  col += uFlashColor * uFlash * (0.55 + cloudMask * 1.6 + scudMask * 0.8);

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;
}

export interface SkyHandle {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  uniforms: {
    uTop: { value: THREE.Color };
    uHorizon: { value: THREE.Color };
    uFogColor: { value: THREE.Color };
    uFlashColor: { value: THREE.Color };
    uMoonDir: { value: THREE.Vector3 };
    uMoonColor: { value: THREE.Color };
    uMoonStrength: { value: number };
    uFlash: { value: number };
    uTime: { value: number };
    uStorm: { value: number };
  };
  tier: DuelQualityTier;
  widthSegments: number;
  heightSegments: number;
  cloudOctaves: number;
  scudOctaves: number;
}

function makeSkyMaterial(
  uniforms: SkyHandle['uniforms'],
  cloudOctaves: number,
  scudOctaves: number,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader: skyFragmentShader(cloudOctaves, scudOctaves),
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });
}

function normalizeSkyTier(tier: DuelQualityTier): DuelQualityTier {
  return tier === 'low' || tier === 'medium' ? tier : 'high';
}

export function createSky(tier: DuelQualityTier = 'high'): SkyHandle {
  const uniforms: SkyHandle['uniforms'] = {
    uTop: { value: new THREE.Color(0x0d1722) },
    uHorizon: { value: new THREE.Color(0x31465a) },
    uFogColor: { value: new THREE.Color(0x223546) },
    uFlashColor: { value: new THREE.Color(0xdfeeff) },
    uMoonDir: { value: new THREE.Vector3(-0.28, 0.32, 0.9).normalize() },
    uMoonColor: { value: new THREE.Color(0xbfd9ff) },
    uMoonStrength: { value: 0.7 },
    uFlash: { value: 0 },
    uTime: { value: 0 },
    uStorm: { value: 0.6 },
  };
  const safeTier = normalizeSkyTier(tier);
  const lod = qualityLod(safeTier);
  const material = makeSkyMaterial(uniforms, lod.skyCloudOctaves, lod.skyScudOctaves);
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(3500, lod.skyWidthSegments, lod.skyHeightSegments),
    material,
  );
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;
  return {
    mesh,
    uniforms,
    tier: safeTier,
    widthSegments: lod.skyWidthSegments,
    heightSegments: lod.skyHeightSegments,
    cloudOctaves: lod.skyCloudOctaves,
    scudOctaves: lod.skyScudOctaves,
  };
}

export function setSkyLod(sky: SkyHandle, tier: DuelQualityTier): void {
  const safeTier = normalizeSkyTier(tier);
  if (safeTier === sky.tier) return;
  const lod = qualityLod(safeTier);
  if (lod.skyWidthSegments !== sky.widthSegments || lod.skyHeightSegments !== sky.heightSegments) {
    const next = new THREE.SphereGeometry(3500, lod.skyWidthSegments, lod.skyHeightSegments);
    sky.mesh.geometry.dispose();
    sky.mesh.geometry = next;
    sky.widthSegments = lod.skyWidthSegments;
    sky.heightSegments = lod.skyHeightSegments;
  }
  if (lod.skyCloudOctaves !== sky.cloudOctaves || lod.skyScudOctaves !== sky.scudOctaves) {
    const next = makeSkyMaterial(sky.uniforms, lod.skyCloudOctaves, lod.skyScudOctaves);
    const previous = sky.mesh.material;
    sky.mesh.material = next;
    previous.dispose();
    sky.cloudOctaves = lod.skyCloudOctaves;
    sky.scudOctaves = lod.skyScudOctaves;
  }
  sky.tier = safeTier;
}

export function disposeSky(sky: SkyHandle): void {
  sky.mesh.geometry.dispose();
  sky.mesh.material.dispose();
}

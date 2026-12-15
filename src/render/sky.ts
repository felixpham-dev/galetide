import * as THREE from 'three';

const vertexShader = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_Position.z = gl_Position.w; // pin to far plane
}
`;

const fragmentShader = /* glsl */ `
uniform vec3 uTop;
uniform vec3 uHorizon;
uniform vec3 uFogColor;
uniform vec3 uFlashColor;
uniform float uFlash;
uniform float uTime;
uniform float uStorm;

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
  for (int i = 0; i < 4; i++) {
    v += noise(p) * a;
    p = p * 2.03 + vec2(17.3, 9.1);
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

  // Storm wall near the horizon.
  col = mix(col, uFogColor, smoothstep(0.08, -0.02, d.y) * 0.85);

  // Lightning lights the cloud deck from inside.
  col += uFlashColor * uFlash * (0.55 + cloudMask * 1.6);

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export interface SkyHandle {
  mesh: THREE.Mesh;
  uniforms: {
    uTop: { value: THREE.Color };
    uHorizon: { value: THREE.Color };
    uFogColor: { value: THREE.Color };
    uFlashColor: { value: THREE.Color };
    uFlash: { value: number };
    uTime: { value: number };
    uStorm: { value: number };
  };
}

export function createSky(): SkyHandle {
  const uniforms: SkyHandle['uniforms'] = {
    uTop: { value: new THREE.Color(0x0d1722) },
    uHorizon: { value: new THREE.Color(0x31465a) },
    uFogColor: { value: new THREE.Color(0x223546) },
    uFlashColor: { value: new THREE.Color(0xdfeeff) },
    uFlash: { value: 0 },
    uTime: { value: 0 },
    uStorm: { value: 0.6 },
  };
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(3500, 32, 20), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;
  return { mesh, uniforms };
}

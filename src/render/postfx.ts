import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { VFX_CUE_CAPS, type VfxCues } from './vfxCues.ts';

const baseBloomStrength = 0.42;
const bloomSpikeGain = 0.55;

const WhiteoutShader = {
  uniforms: {
    tDiffuse: { value: null },
    uWhiteout: { value: 0 },
    uWhiteColor: { value: new THREE.Color(0.85, 0.93, 1.0) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uWhiteout;
    uniform vec3 uWhiteColor;
    varying vec2 vUv;
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      c.rgb += uWhiteColor * uWhiteout;
      gl_FragColor = c;
    }
  `,
};

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

// Lightweight HDR bloom + output pass. Only emissive/HDR particles and glass bloom because the
// threshold sits above 1.0 in linear space; storm ocean/sky stays below it.
export class PostFX {
  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private whiteoutPass: ShaderPass;
  private enabled = true;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    this.composer = new EffectComposer(renderer);
    this.composer.addPass(new RenderPass(scene, camera));
    const size = new THREE.Vector2(window.innerWidth, window.innerHeight);
    this.bloom = new UnrealBloomPass(size, baseBloomStrength, 0.55, 0.88);
    this.composer.addPass(this.bloom);
    this.whiteoutPass = new ShaderPass(WhiteoutShader);
    this.composer.addPass(this.whiteoutPass);
    this.composer.addPass(new OutputPass());
  }

  setCues(cues: VfxCues): void {
    const bloom = Number.isFinite(cues.bloomSpike) ? clamp(cues.bloomSpike, 0, VFX_CUE_CAPS.bloomSpike) : 0;
    const whiteout = Number.isFinite(cues.whiteout) ? clamp(cues.whiteout, 0, VFX_CUE_CAPS.whiteout) : 0;
    this.bloom.strength = baseBloomStrength + bloomSpikeGain * bloom;
    this.whiteoutPass.uniforms.uWhiteout.value = whiteout;
  }

  setSize(w: number, h: number, dpr: number): void {
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(w, h);
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
  }

  render(): void {
    if (!this.enabled) return;
    this.composer.render();
  }

  dispose(): void {
    this.composer.dispose();
    this.bloom.dispose();
    this.whiteoutPass.dispose();
  }
}

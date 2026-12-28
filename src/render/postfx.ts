import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { CopyShader } from 'three/addons/shaders/CopyShader.js';
import { VFX_CUE_CAPS, type VfxCues } from './vfxCues.ts';
import { SOFT_FX_LAYER } from './softDepth.ts';
import type { FxSystem } from './fx.ts';
import { floatColorBuffersSupported } from '../sim/postfxSupport.ts';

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

/** Renders scene without FX, copies linear color, then draws FxSystem with depth fade. */
class SoftScenePass extends Pass {
  readonly sceneRT: THREE.WebGLRenderTarget;
  width = 1;
  height = 1;
  private copyMat: THREE.ShaderMaterial;
  private fsQuad: FullScreenQuad;

  constructor(
    renderer: THREE.WebGLRenderer,
    private scene: THREE.Scene,
    private camera: THREE.PerspectiveCamera,
  ) {
    super();
    this.needsSwap = false;
    this.clear = false;
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    const w = Math.max(1, Math.floor(size.x));
    const h = Math.max(1, Math.floor(size.y));
    const depth = new THREE.DepthTexture(w, h);
    depth.minFilter = THREE.NearestFilter;
    depth.magFilter = THREE.NearestFilter;
    this.sceneRT = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
      depthTexture: depth,
    });
    this.sceneRT.texture.colorSpace = THREE.NoColorSpace;
    this.sceneRT.texture.generateMipmaps = false;
    this.sceneRT.texture.name = 'SoftScene.rt';
    this.width = w;
    this.height = h;
    this.copyMat = new THREE.ShaderMaterial({
      uniforms: { tDiffuse: { value: null }, opacity: { value: 1 } },
      vertexShader: CopyShader.vertexShader,
      fragmentShader: CopyShader.fragmentShader,
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
    });
    this.fsQuad = new FullScreenQuad(this.copyMat);
  }

  get depthTexture(): THREE.DepthTexture {
    return this.sceneRT.depthTexture as THREE.DepthTexture;
  }

  setSize(width: number, height: number): void {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.sceneRT.setSize(w, h);
  }

  render(
    renderer: THREE.WebGLRenderer,
    _writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
  ): void {
    const prevAutoClear = renderer.autoClear;
    const savedMask = this.camera.layers.mask;
    renderer.autoClear = false;
    try {
      renderer.setRenderTarget(this.sceneRT);
      renderer.clear(renderer.autoClearColor, renderer.autoClearDepth, renderer.autoClearStencil);
      this.camera.layers.set(0);
      renderer.render(this.scene, this.camera);

      renderer.setRenderTarget(readBuffer);
      this.copyMat.uniforms.tDiffuse.value = this.sceneRT.texture;
      this.fsQuad.render(renderer);

      this.camera.layers.set(SOFT_FX_LAYER);
      const prevBackground = this.scene.background;
      this.scene.background = null;
      try {
        renderer.render(this.scene, this.camera);
      } finally {
        this.scene.background = prevBackground;
      }
    } finally {
      this.camera.layers.mask = savedMask;
      renderer.autoClear = prevAutoClear;
    }
  }

  dispose(): void {
    this.sceneRT.depthTexture?.dispose();
    this.sceneRT.dispose();
    this.copyMat.dispose();
    this.fsQuad.dispose();
  }
}

/** HDR composer targets need float or half-float color-buffer support. */
export function postfxSupported(renderer: THREE.WebGLRenderer): boolean {
  return floatColorBuffersSupported((name) => renderer.extensions.has(name));
}

export interface SoftInfo {
  available: boolean;
  enabled: boolean;
  width: number;
  height: number;
}

export interface SoftDepthState {
  enabled: boolean;
  depth: THREE.DepthTexture | null;
  width: number;
  height: number;
  near: number;
  far: number;
}

// Lightweight HDR bloom + output pass. Only emissive/HDR particles and glass bloom because the
// threshold sits above 1.0 in linear space; storm ocean/sky stays below it.
export class PostFX {
  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private whiteoutPass: ShaderPass;
  private outputPass: OutputPass;
  private renderPass: RenderPass;
  private softPass: SoftScenePass | null = null;
  private softAvailable = false;
  private fx: FxSystem | null;
  private camera: THREE.PerspectiveCamera;
  private enabled = true;
  private disposed = false;
  private lastW = -1;
  private lastH = -1;
  private lastDpr = -1;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    fx: FxSystem | null = null,
  ) {
    this.camera = camera;
    this.fx = fx;
    this.composer = new EffectComposer(renderer);
    this.renderPass = new RenderPass(scene, camera);
    if (fx) {
      try {
        this.softPass = new SoftScenePass(renderer, scene, camera);
        this.softAvailable = true;
      } catch {
        this.softPass = null;
        this.softAvailable = false;
      }
    }
    this.composer.addPass(this.renderPass);
    if (this.softPass) this.composer.addPass(this.softPass);
    const size = new THREE.Vector2(window.innerWidth, window.innerHeight);
    this.bloom = new UnrealBloomPass(size, baseBloomStrength, 0.55, 0.88);
    this.composer.addPass(this.bloom);
    this.whiteoutPass = new ShaderPass(WhiteoutShader);
    this.composer.addPass(this.whiteoutPass);
    this.outputPass = new OutputPass();
    this.composer.addPass(this.outputPass);
    this.setEnabled(true);
  }

  setCues(cues: VfxCues): void {
    if (this.disposed) return;
    const bloom = Number.isFinite(cues.bloomSpike) ? clamp(cues.bloomSpike, 0, VFX_CUE_CAPS.bloomSpike) : 0;
    const whiteout = Number.isFinite(cues.whiteout) ? clamp(cues.whiteout, 0, VFX_CUE_CAPS.whiteout) : 0;
    this.bloom.strength = baseBloomStrength + bloomSpikeGain * bloom;
    this.whiteoutPass.uniforms.uWhiteout.value = whiteout;
  }

  setSize(w: number, h: number, dpr: number): void {
    if (this.disposed) return;
    const safeW = Math.max(1, Math.floor(Number.isFinite(w) ? w : 1));
    const safeH = Math.max(1, Math.floor(Number.isFinite(h) ? h : 1));
    const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
    const sizeChanged = safeW !== this.lastW || safeH !== this.lastH;
    const dprChanged = safeDpr !== this.lastDpr;
    if (!sizeChanged && !dprChanged) return;
    this.lastW = safeW;
    this.lastH = safeH;
    this.lastDpr = safeDpr;
    // shortcut: EffectComposer.setPixelRatio resizes too, so both changing at once still resizes twice; no combined API, revisit if resize hitch shows up.
    if (dprChanged) this.composer.setPixelRatio(safeDpr);
    if (sizeChanged) this.composer.setSize(safeW, safeH);
    this.syncSoft();
  }

  setEnabled(on: boolean): void {
    if (this.disposed) return;
    this.enabled = on;
    if (on && this.fx && this.softAvailable && this.softPass) {
      this.softPass.enabled = true;
      this.renderPass.enabled = false;
    } else {
      if (this.softPass) this.softPass.enabled = false;
      this.renderPass.enabled = on;
    }
    this.syncSoft();
  }

  private syncSoft(): void {
    if (!this.fx || this.disposed) return;
    if (this.enabled && this.softAvailable && this.softPass) {
      this.fx.setSoftDepth(
        true,
        this.softPass.depthTexture,
        this.softPass.width,
        this.softPass.height,
        this.camera.near,
        this.camera.far,
      );
    } else {
      this.fx.setSoftDepth(false, null, 1, 1, this.camera.near, this.camera.far);
    }
  }

  getSoftInfo(): SoftInfo {
    return {
      available: !this.disposed && this.softAvailable,
      enabled: !this.disposed && this.softAvailable && this.enabled,
      width: !this.disposed && this.softPass ? this.softPass.width : 0,
      height: !this.disposed && this.softPass ? this.softPass.height : 0,
    };
  }

  /** Depth state for manual-clipped FX such as the V7 volume plume; never serialized. */
  getSoftDepth(): SoftDepthState {
    const on = !this.disposed && this.enabled && this.softAvailable && this.softPass !== null;
    return {
      enabled: on,
      depth: on && this.softPass ? this.softPass.depthTexture : null,
      width: on && this.softPass ? this.softPass.width : 0,
      height: on && this.softPass ? this.softPass.height : 0,
      near: this.camera.near,
      far: this.camera.far,
    };
  }

  render(): void {
    if (this.disposed || !this.enabled) return;
    this.composer.render();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.enabled = false;
    this.fx?.setSoftDepth(false, null, 1, 1, this.camera.near, this.camera.far);
    this.composer.dispose();
    this.bloom.dispose();
    this.whiteoutPass.dispose();
    this.outputPass.dispose();
    this.softPass?.dispose();
    this.softPass = null;
  }
}

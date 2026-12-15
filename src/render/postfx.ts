import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

// Lightweight HDR bloom + output pass. Only emissive/HDR particles and glass bloom because the
// threshold sits above 1.0 in linear space; storm ocean/sky stays below it.
export class PostFX {
  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private enabled = true;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    this.composer = new EffectComposer(renderer);
    this.composer.addPass(new RenderPass(scene, camera));
    const size = new THREE.Vector2(window.innerWidth, window.innerHeight);
    this.bloom = new UnrealBloomPass(size, 0.42, 0.55, 0.88);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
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
  }
}

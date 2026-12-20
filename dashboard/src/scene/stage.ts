// Renderer, camera rig and post-processing (bloom + tone map + vignette).
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';

THREE.ColorManagement.enabled = false;

const FOV = 30;

export interface Rig { az: number; el: number; dist: number; target: THREE.Vector3; shift: number }

export class Stage {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(FOV, 16 / 9, 1, 4000);
  composer: EffectComposer;
  bloom: UnrealBloomPass;
  final: ShaderPass;
  rig: Rig = { az: 0.6, el: 0.66, dist: 430, target: new THREE.Vector3(0, 6, 0), shift: 0 };
  w = 1; h = 1;
  /** world units per CSS pixel at unit depth */
  pxWorld = 0.001;
  private v = new THREE.Vector3();

  constructor(canvas: HTMLCanvasElement, capture: boolean) {
    this.renderer = new THREE.WebGLRenderer({
      canvas, antialias: false, alpha: false, powerPreference: 'high-performance', preserveDrawingBuffer: capture,
    });
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.setClearColor(0x000000, 1);
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.7, 0.5, 0.0);
    this.composer.addPass(this.bloom);
    this.final = new ShaderPass({
      uniforms: { tDiffuse: { value: null }, uAspect: { value: 1.777 }, uAb: { value: 0.012 }, uDim: { value: 0 } },
      vertexShader: /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse; uniform float uAspect; uniform float uAb; uniform float uDim;
        varying vec2 vUv;
        void main() {
          vec2 c = vUv - 0.5;
          vec2 ca = vec2(c.x * uAspect, c.y);
          float r2 = dot(ca, ca);
          vec2 off = c * r2 * uAb;
          vec3 col = vec3(texture2D(tDiffuse, vUv + off).r, texture2D(tDiffuse, vUv).g, texture2D(tDiffuse, vUv - off).b);
          col = 1.0 - exp(-col * 1.3);
          vec3 bg = vec3(0.014, 0.017, 0.034) + vec3(0.022, 0.034, 0.085) * exp(-r2 * 3.2);
          col = bg + col * (1.0 - bg);
          col *= 1.0 - smoothstep(0.2, 1.25, r2) * 0.62;
          col *= 1.0 - uDim;
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    this.composer.addPass(this.final);
  }

  resize(w: number, h: number, dpr: number) {
    this.w = w; this.h = h;
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.final.uniforms.uAspect.value = w / h;
    this.pxWorld = (2 * Math.tan((FOV * Math.PI) / 360)) / h;
  }

  /** camera distance at which a disc of radius r fills `frac` of the viewport width */
  fitDist(r: number, frac: number) {
    const th = Math.tan((FOV * Math.PI) / 360) * this.camera.aspect;
    return (r * 1.16) / (th * frac);
  }

  applyRig() {
    const { az, el, dist, target, shift } = this.rig;
    const ce = Math.cos(el), se = Math.sin(el);
    // shift the look-at sideways (in camera space) so the disc can sit off-centre
    const rx = Math.cos(az), rz = -Math.sin(az);
    const tx = target.x + rx * shift, tz = target.z + rz * shift;
    this.camera.position.set(tx + Math.sin(az) * ce * dist, target.y + se * dist, tz + Math.cos(az) * ce * dist);
    this.camera.lookAt(tx, target.y, tz);
    this.camera.updateMatrixWorld(true);
  }

  render() { this.composer.render(); }

  /** world -> CSS pixels; returns false when behind the camera */
  project(p: THREE.Vector3, out: { x: number; y: number; s: number }) {
    const v = this.v.copy(p).applyMatrix4(this.camera.matrixWorldInverse);
    const depth = -v.z;
    v.applyMatrix4(this.camera.projectionMatrix);
    out.x = (v.x * 0.5 + 0.5) * this.w;
    out.y = (-v.y * 0.5 + 0.5) * this.h;
    out.s = 1 / (this.pxWorld * Math.max(depth, 1e-3)); // CSS px per world unit at that depth
    return depth > 1;
  }
}

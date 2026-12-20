// Four instanced, additive draw batches. Everything in the field is one of:
// a soft sprite, a fat line segment, a gauge ring, or a text glyph.
import * as THREE from 'three';

const QUAD = new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, 1, 1, 0, -1, 1, 0]);

function additive(mat: THREE.ShaderMaterial) {
  mat.blending = THREE.CustomBlending;
  mat.blendEquation = THREE.AddEquation;
  mat.blendSrc = THREE.OneFactor;
  mat.blendDst = THREE.OneFactor;
  mat.depthTest = false;
  mat.depthWrite = false;
  mat.transparent = true;
  return mat;
}

abstract class Batch {
  mesh: THREE.Mesh;
  geo = new THREE.InstancedBufferGeometry();
  n = 0;
  protected attrs: THREE.InstancedBufferAttribute[] = [];
  constructor(public cap: number, mat: THREE.ShaderMaterial) {
    this.geo.setAttribute('position', new THREE.BufferAttribute(QUAD, 3));
    this.mesh = new THREE.Mesh(this.geo, additive(mat));
    this.mesh.frustumCulled = false;
  }
  protected attr(name: string, size: number): Float32Array {
    const arr = new Float32Array(this.cap * size);
    const a = new THREE.InstancedBufferAttribute(arr, size);
    a.setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute(name, a);
    this.attrs.push(a);
    return arr;
  }
  begin() { this.n = 0; }
  end() {
    this.geo.instanceCount = this.n;
    for (const a of this.attrs) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, this.n * a.itemSize);
      a.needsUpdate = true;
    }
  }
}

export class SpriteBatch extends Batch {
  private pos: Float32Array; private col: Float32Array; private size: Float32Array;
  constructor(cap: number) {
    super(cap, new THREE.ShaderMaterial({
      vertexShader: /* glsl */ `
        attribute vec3 iPos; attribute vec4 iCol; attribute float iSize;
        varying vec2 vUv; varying vec4 vCol;
        void main() {
          vec4 mv = modelViewMatrix * vec4(iPos, 1.0);
          mv.xy += position.xy * iSize;
          gl_Position = projectionMatrix * mv;
          vUv = position.xy; vCol = iCol;
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 vUv; varying vec4 vCol;
        void main() {
          float d = length(vUv);
          float a = max(0.0, 1.0 - d);
          float g = a * a * 0.55 + pow(a, 7.0) * 1.6;
          gl_FragColor = vec4(vCol.rgb * vCol.a * g, 1.0);
        }`,
    }));
    this.pos = this.attr('iPos', 3); this.col = this.attr('iCol', 4); this.size = this.attr('iSize', 1);
  }
  add(x: number, y: number, z: number, size: number, r: number, g: number, b: number, a: number) {
    const i = this.n;
    if (i >= this.cap) return;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.col[i * 4] = r; this.col[i * 4 + 1] = g; this.col[i * 4 + 2] = b; this.col[i * 4 + 3] = a;
    this.size[i] = size;
    this.n++;
  }
}

export class SegmentBatch extends Batch {
  private a: Float32Array; private b: Float32Array; private ca: Float32Array; private cb: Float32Array; private w: Float32Array;
  uniforms = { uPx: { value: 0.001 } };
  constructor(cap: number) {
    const uniforms = { uPx: { value: 0.001 } };
    super(cap, new THREE.ShaderMaterial({
      uniforms,
      vertexShader: /* glsl */ `
        attribute vec3 iA; attribute vec3 iB; attribute vec4 iColA; attribute vec4 iColB; attribute float iW;
        uniform float uPx;
        varying float vV; varying vec4 vCol;
        void main() {
          vec4 a = modelViewMatrix * vec4(iA, 1.0);
          vec4 b = modelViewMatrix * vec4(iB, 1.0);
          vec2 dir = b.xy - a.xy;
          float l = length(dir);
          dir = l > 1e-5 ? dir / l : vec2(1.0, 0.0);
          vec2 nrm = vec2(-dir.y, dir.x);
          float u = position.x * 0.5 + 0.5;
          vec4 p = mix(a, b, u);
          float minW = uPx * -p.z * 1.6;       // never thinner than ~1.6 px
          float w = max(iW, minW);
          p.xy += nrm * position.y * w * 0.5;
          gl_Position = projectionMatrix * p;
          vV = position.y;
          vCol = mix(iColA, iColB, u);
          vCol.a *= min(1.0, iW / w + 0.25);
        }`,
      fragmentShader: /* glsl */ `
        varying float vV; varying vec4 vCol;
        void main() {
          float a = 1.0 - abs(vV);
          a = a * a * (3.0 - 2.0 * a);
          gl_FragColor = vec4(vCol.rgb * vCol.a * a, 1.0);
        }`,
    }));
    this.uniforms = uniforms;
    this.a = this.attr('iA', 3); this.b = this.attr('iB', 3);
    this.ca = this.attr('iColA', 4); this.cb = this.attr('iColB', 4); this.w = this.attr('iW', 1);
  }
  add(
    ax: number, ay: number, az: number, bx: number, by: number, bz: number, w: number,
    r: number, g: number, b: number, a0: number, a1: number,
  ) {
    const i = this.n;
    if (i >= this.cap) return;
    const i3 = i * 3, i4 = i * 4;
    this.a[i3] = ax; this.a[i3 + 1] = ay; this.a[i3 + 2] = az;
    this.b[i3] = bx; this.b[i3 + 1] = by; this.b[i3 + 2] = bz;
    this.ca[i4] = r; this.ca[i4 + 1] = g; this.ca[i4 + 2] = b; this.ca[i4 + 3] = a0;
    this.cb[i4] = r; this.cb[i4 + 1] = g; this.cb[i4 + 2] = b; this.cb[i4 + 3] = a1;
    this.w[i] = w;
    this.n++;
  }
}

/** Gauge ring: angle = probability (clockwise from 12 o'clock). */
export class RingBatch extends Batch {
  private pos: Float32Array; private rp: Float32Array; private col: Float32Array; private st: Float32Array;
  uniforms = { uTime: { value: 0 } };
  static readonly EXT = 1.75;
  constructor(cap: number) {
    const uniforms = { uTime: { value: 0 } };
    super(cap, new THREE.ShaderMaterial({
      uniforms,
      vertexShader: /* glsl */ `
        attribute vec3 iPos; attribute vec3 iRP; attribute vec3 iCol; attribute vec4 iState;
        varying vec2 vUv; varying vec3 vRP; varying vec3 vCol; varying vec4 vState;
        void main() {
          vec4 mv = modelViewMatrix * vec4(iPos, 1.0);
          mv.xy += position.xy * iRP.x * ${RingBatch.EXT.toFixed(2)};
          gl_Position = projectionMatrix * mv;
          vUv = position.xy * ${RingBatch.EXT.toFixed(2)}; vRP = iRP; vCol = iCol; vState = iState;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        varying vec2 vUv; varying vec3 vRP; varying vec3 vCol; varying vec4 vState;
        const vec3 INK = vec3(0.925, 0.92, 0.89);
        float band(float r, float r0, float w, float px) {
          float hw = max(w, 1.3 * px) * 0.5;
          return 1.0 - smoothstep(hw, hw + px, abs(r - r0));
        }
        void main() {
          float r = length(vUv);
          float f = atan(vUv.x, vUv.y) / 6.2831853;
          if (f < 0.0) f += 1.0;
          float px = fwidth(r) + 1e-4;
          float pm = vRP.y, ps = vRP.z;
          float appear = vState.x, actv = vState.y, flash = vState.z, lvl = vState.w;
          float sweep = step(f, appear);
          vec3 c = vec3(0.0);
          // base circle
          c += INK * band(r, 1.0, 0.03, px) * 0.2 * sweep;
          // market price: arc 0..pm and a tick at pm
          float ink = (0.38 + 0.62 * lvl);
          c += INK * band(r, 1.0, 0.085, px) * step(f, pm) * sweep * ink;
          float da = abs(f - pm); da = min(da, 1.0 - da);
          float tick = (1.0 - smoothstep(0.0, max(0.05, 1.3 * px), da * 6.2831853 * r)) * step(0.82, r) * step(r, 1.36);
          c += INK * tick * sweep * (0.6 + 0.4 * lvl);
          // swarm: tension arc between market and swarm, and a swarm tick
          if (ps >= 0.0) {
            float lo = min(pm, ps), hi = max(pm, ps);
            float inArc = step(lo, f) * step(f, hi);
            c += vCol * band(r, 0.72, 0.22, px) * inArc * 1.25;
            float ds = abs(f - ps); ds = min(ds, 1.0 - ds);
            float st = (1.0 - smoothstep(0.0, max(0.05, 1.3 * px), ds * 6.2831853 * r)) * step(0.5, r) * step(r, 1.04);
            c += vCol * st * 1.3;
            c += vCol * exp(-r * r * 9.0) * 0.55;
          }
          // activity: rotating dashes outside the gauge
          float dash = step(0.5, fract(f * 14.0 - uTime * 0.9));
          c += INK * band(r, 1.42, 0.05, px) * dash * actv * 0.75;
          c += INK * exp(-r * r * 30.0) * (0.25 + 0.5 * actv) * appear;
          // flash
          c *= 1.0 + flash * 2.5;
          c += mix(INK, vCol, step(0.0, ps)) * exp(-pow((r - 1.0) / 0.3, 2.0)) * flash * 0.8;
          gl_FragColor = vec4(c, 1.0);
        }`,
    }));
    this.uniforms = uniforms;
    this.pos = this.attr('iPos', 3); this.rp = this.attr('iRP', 3); this.col = this.attr('iCol', 3); this.st = this.attr('iState', 4);
  }
  add(
    x: number, y: number, z: number, radius: number, pm: number, ps: number,
    r: number, g: number, b: number, appear: number, active: number, flash: number, lvl: number,
  ) {
    const i = this.n;
    if (i >= this.cap) return;
    const i3 = i * 3, i4 = i * 4;
    this.pos[i3] = x; this.pos[i3 + 1] = y; this.pos[i3 + 2] = z;
    this.rp[i3] = radius; this.rp[i3 + 1] = pm; this.rp[i3 + 2] = ps;
    this.col[i3] = r; this.col[i3 + 1] = g; this.col[i3 + 2] = b;
    this.st[i4] = appear; this.st[i4 + 1] = active; this.st[i4 + 2] = flash; this.st[i4 + 3] = lvl;
    this.n++;
  }
}

const ATLAS_COLS = 16, ATLAS_ROWS = 6, CELL_W = 40, CELL_H = 56;

export class GlyphBatch extends Batch {
  private pos: Float32Array; private col: Float32Array; private su: Float32Array;
  constructor(cap: number, fontFamily: string) {
    const cv = document.createElement('canvas');
    cv.width = ATLAS_COLS * CELL_W; cv.height = ATLAS_ROWS * CELL_H;
    const g = cv.getContext('2d')!;
    g.fillStyle = '#000'; g.fillRect(0, 0, cv.width, cv.height);
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = `600 40px ${fontFamily}`;
    for (let c = 32; c < 128; c++) {
      const i = c - 32;
      g.fillText(String.fromCharCode(c), (i % ATLAS_COLS) * CELL_W + CELL_W / 2, Math.floor(i / ATLAS_COLS) * CELL_H + CELL_H / 2 + 2);
    }
    const tex = new THREE.CanvasTexture(cv);
    tex.minFilter = THREE.LinearFilter; tex.magFilter = THREE.LinearFilter; tex.generateMipmaps = false;
    tex.colorSpace = THREE.NoColorSpace;
    super(cap, new THREE.ShaderMaterial({
      uniforms: { uTex: { value: tex } },
      vertexShader: /* glsl */ `
        attribute vec3 iPos; attribute vec4 iCol; attribute vec3 iSU;
        varying vec2 vUv; varying vec4 vCol;
        void main() {
          vec4 mv = modelViewMatrix * vec4(iPos, 1.0);
          mv.xy += position.xy * vec2(iSU.x * ${(CELL_W / CELL_H).toFixed(4)}, iSU.x);
          gl_Position = projectionMatrix * mv;
          vec2 cell = vec2(iSU.y, iSU.z);
          vec2 q = position.xy * 0.5 + 0.5;
          vUv = (cell + vec2(q.x, 1.0 - q.y)) / vec2(${ATLAS_COLS}.0, ${ATLAS_ROWS}.0);
          vUv.y = 1.0 - vUv.y;
          vCol = iCol;
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uTex;
        varying vec2 vUv; varying vec4 vCol;
        void main() {
          float a = texture2D(uTex, vUv).r;
          gl_FragColor = vec4(vCol.rgb * vCol.a * a, 1.0);
        }`,
    }));
    this.pos = this.attr('iPos', 3); this.col = this.attr('iCol', 4); this.su = this.attr('iSU', 3);
  }
  add(x: number, y: number, z: number, size: number, ch: number, r: number, g: number, b: number, a: number) {
    const i = this.n;
    if (i >= this.cap || ch < 33 || ch > 126) return;
    const k = ch - 32;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.col[i * 4] = r; this.col[i * 4 + 1] = g; this.col[i * 4 + 2] = b; this.col[i * 4 + 3] = a;
    this.su[i * 3] = size; this.su[i * 3 + 1] = k % ATLAS_COLS; this.su[i * 3 + 2] = Math.floor(k / ATLAS_COLS);
    this.n++;
  }
}

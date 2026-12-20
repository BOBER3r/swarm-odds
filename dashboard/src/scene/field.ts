// The field: markets as gauge rings on a sunflower disc, agents as comets that orbit them,
// lock onto the ring at their estimate, argue with light packets, and leave a pillar of
// light whose height is the gap between the swarm and the market.
import * as THREE from 'three';
import { SpriteBatch, SegmentBatch, RingBatch, GlyphBatch } from './batches';
import { Store, MStatus, type Agent, type Market } from '../store';
import type { SwarmEvent } from '../protocol';
import { PERSONAS, COL, edgeRgb, kindRgb, type RGB } from '../palette';

const TAU = Math.PI * 2;
const GOLDEN = 2.399963229728653;
const RING_R = 3.3;
const TRAIL = 18;
export const CORE_Y = 7;

function hash(n: number) {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

interface MViz {
  x: number; z: number; appear: number; active: number; flash: number;
  pillar: number; pillarV: number; lvl: number;
}
interface AViz {
  mode: 0 | 1; t0: number; dur: number;
  x: number; y: number; z: number;
  az: number; inc: number; phase: number; speed: number;
  hist: Float32Array; hn: number; moving: number;
  hit: number; lastGlyph: number; lockFx: boolean; sx: number; sy: number; sz: number;
}
interface Packet { from: number; to: number; t0: number; dur: number; col: RGB; done: boolean }
interface Shock { x: number; y: number; z: number; t0: number; dur: number; r: number; col: RGB; a: number }
interface Spark { x: number; y: number; z: number; vx: number; vy: number; vz: number; t0: number; life: number; col: RGB; size: number }
interface Glyph { x: number; y: number; z: number; vx: number; vy: number; vz: number; t0: number; life: number; ch: number; col: RGB }
interface Tether { m: number; t0: number }
export interface Callout { m: number; t0: number; edge: number }

export class Field {
  sprites = new SpriteBatch(9000);
  segs = new SegmentBatch(26000);
  rings = new RingBatch(1024);
  glyphs: GlyphBatch;
  group = new THREE.Group();

  discR = 100;
  mv: MViz[] = [];
  av: AViz[] = [];
  packets: Packet[] = [];
  shocks: Shock[] = [];
  sparks: Spark[] = [];
  glyphList: Glyph[] = [];
  tethers: Tether[] = [];
  callouts: Callout[] = [];
  corePulse = 0;
  /** 0..1, dims everything that is not a pillar (finale) */
  finale = 0;
  /** 0..1 camera close-up amount: calms the core and glows that would flood the frame */
  zoom = 0;
  /** market idx to spotlight, or -1 */
  focus = -1;
  private epoch = -1;
  private rndI = 1;
  private camRight = new THREE.Vector3(1, 0, 0);
  private camUp = new THREE.Vector3(0, 1, 0);
  t = 0;
  private dust: Float32Array;

  constructor(private store: Store, monoFont: string) {
    this.glyphs = new GlyphBatch(1600, monoFont);
    this.group.add(this.segs.mesh, this.rings.mesh, this.sprites.mesh, this.glyphs.mesh);
    this.dust = new Float32Array(360 * 4);
    for (let i = 0; i < 360; i++) {
      const a = hash(i * 3.1) * TAU, r = 130 + hash(i * 7.7) * 330;
      this.dust[i * 4] = Math.cos(a) * r;
      this.dust[i * 4 + 1] = -60 + hash(i * 1.3) * 220;
      this.dust[i * 4 + 2] = Math.sin(a) * r;
      this.dust[i * 4 + 3] = hash(i * 9.9);
    }
    store.on((ev, s) => this.onEvent(ev, s));
  }

  private rnd() { return hash(this.rndI++ * 0.7391); }

  private layout(total: number) {
    this.discR = Math.min(190, Math.max(34, 10 * Math.sqrt(Math.max(1, total))));
  }
  marketXZ(i: number, total: number): [number, number] {
    // Scatter arrival order across the disc, so work (and the comets flying to it) covers the
    // whole field instead of growing outward from the centre.
    let slot = i;
    if (i < total && total > 2) {
      let k = Math.max(2, Math.round(total * 0.618));
      while (gcd(k, total) !== 1) k++;
      slot = (i * k + 3) % total;
    }
    const r = this.discR * Math.sqrt((slot + 3.5) / (Math.max(total, i + 1) + 3.5));
    const a = slot * GOLDEN;
    return [Math.cos(a) * r, Math.sin(a) * r];
  }

  private syncEntities() {
    const s = this.store;
    if (this.epoch !== s.epoch) {
      this.epoch = s.epoch;
      this.mv = []; this.av = []; this.packets = []; this.shocks = []; this.sparks = [];
      this.glyphList = []; this.tethers = []; this.callouts = []; this.finale = 0; this.focus = -1;
      this.rndI = 1;
    }
    const total = Math.max(s.totals.marketsTotal, s.run?.markets ?? 0, s.markets.length);
    this.layout(total);
    while (this.mv.length < s.markets.length) {
      const i = this.mv.length;
      const [x, z] = this.marketXZ(i, total);
      const inst = s.hydrating;
      this.mv.push({ x, z, appear: inst ? 1 : 0, active: 0, flash: inst ? 0 : 1, pillar: 0, pillarV: 0, lvl: 1 });
    }
    while (this.av.length < s.agents.length) {
      const a = s.agents[this.av.length];
      const v: AViz = {
        mode: a.instant ? 1 : 0, t0: this.t, dur: 0.5 + this.rnd() * 0.3,
        x: 0, y: CORE_Y, z: 0,
        az: this.rnd() * TAU, inc: 0.25 + this.rnd() * 0.9, phase: this.rnd() * TAU,
        speed: (4.2 + this.rnd() * 2.6) * (this.rnd() < 0.5 ? -1 : 1),
        hist: new Float32Array(TRAIL * 3), hn: 0, moving: 1, hit: 0, lastGlyph: 0, lockFx: a.instant,
        sx: (this.rnd() - 0.5) * 3, sy: CORE_Y + (this.rnd() - 0.5) * 3, sz: (this.rnd() - 0.5) * 3,
      };
      v.x = v.sx; v.y = v.sy; v.z = v.sz;
      this.av.push(v);
    }
  }

  private onEvent(ev: SwarmEvent, s: Store) {
    this.syncEntities();
    if (s.hydrating) return;
    const t = this.t;
    switch (ev.type) {
      case 'run_started':
        this.corePulse = 1.5;
        this.shocks.push({ x: 0, y: 0, z: 0, t0: t, dur: 1.4, r: this.discR * 1.25, col: COL.core, a: 0.5 });
        break;
      case 'news_fetched': {
        const m = s.market(ev.market_id); if (!m) break;
        const v = this.mv[m.idx];
        v.flash = Math.max(v.flash, 0.45);
        this.shocks.push({ x: v.x, y: 0, z: v.z, t0: t, dur: 0.5, r: 6.5, col: COL.ink, a: 0.28 });
        break;
      }
      case 'agent_spawned': {
        if ((ev.round || 1) > 1) break;
        const a = s.agent(ev.agent_id); if (!a) break;
        this.corePulse = Math.min(2, this.corePulse + 0.12);
        const m = s.markets[a.market];
        if (m.agents.length === 1) this.tethers.push({ m: m.idx, t0: t });
        break;
      }
      case 'agent_estimate': {
        const a = s.agent(ev.agent_id); if (!a) break;
        this.av[a.idx].lockFx = false;
        break;
      }
      case 'agent_message': {
        const from = s.agent(ev.from), to = s.agent(ev.to);
        if (!from || !to || this.packets.length > 400) break;
        this.packets.push({ from: from.idx, to: to.idx, t0: t, dur: 0.5, col: kindRgb(ev.kind), done: false });
        this.av[from.idx].hit = 0.7;
        break;
      }
      case 'market_consensus': {
        const m = s.market(ev.market_id); if (!m) break;
        const v = this.mv[m.idx];
        const col = edgeRgb(m.edge);
        const mag = Math.min(0.3, Math.abs(m.edge));
        v.flash = 1;
        this.shocks.push({ x: v.x, y: 0, z: v.z, t0: t, dur: 0.7 + mag * 2, r: 9 + mag * 90, col, a: 0.55 });
        const n = 4 + Math.round(mag * 70);
        for (let i = 0; i < n && this.sparks.length < 1400; i++) {
          const a = this.rnd() * TAU, sp = 4 + this.rnd() * 10;
          this.sparks.push({
            x: v.x, y: 0.5, z: v.z, vx: Math.cos(a) * sp, vy: 8 + this.rnd() * 26 * (0.3 + mag * 3), vz: Math.sin(a) * sp,
            t0: t, life: 0.5 + this.rnd() * 0.7, col, size: 0.7 + this.rnd() * 0.6,
          });
        }
        if (Math.abs(m.edge) > 0.03) {
          // at replay speed dozens land per second: keep only the biggest few on screen
          const live = this.callouts;
          if (live.length < 6) live.push({ m: m.idx, t0: t, edge: m.edge });
          else {
            let w = 0;
            for (let i = 1; i < live.length; i++) if (Math.abs(live[i].edge) < Math.abs(live[w].edge)) w = i;
            if (Math.abs(live[w].edge) < Math.abs(m.edge) && t - live[w].t0 > 0.25) live[w] = { m: m.idx, t0: t, edge: m.edge };
          }
        }
        break;
      }
      case 'run_finished':
        this.corePulse = 2;
        this.shocks.push({ x: 0, y: 0, z: 0, t0: t, dur: 1.6, r: this.discR * 1.4, col: COL.ink, a: 0.7 });
        this.shocks.push({ x: 0, y: 0, z: 0, t0: t + 0.15, dur: 1.8, r: this.discR * 1.4, col: COL.up, a: 0.35 });
        for (const v of this.mv) v.flash = Math.max(v.flash, 0.7);
        break;
    }
  }

  /** world position of an agent's desired place this frame */
  private desired(a: Agent, v: AViz, mvz: MViz, out: THREE.Vector3) {
    const t = this.t;
    // once a market is in round 2 everyone leaves the ring for the round table, including
    // agents whose own round-2 call has not started yet
    const waiting = a.round < 2 && this.store.markets[a.market].round >= 2;
    if (!a.thinking && a.p >= 0 && !waiting) {
      const ang = a.p * TAU;
      const s = Math.sin(ang) * RING_R, c = Math.cos(ang) * RING_R;
      out.set(
        mvz.x + this.camRight.x * s + this.camUp.x * c,
        this.camRight.y * s + this.camUp.y * c,
        mvz.z + this.camRight.z * s + this.camUp.z * c,
      );
      return;
    }
    if (a.round >= 2 || waiting) {
      // round 2: a round table. Agents sit evenly on a slowly turning circle and argue across it.
      const n = Math.max(1, this.store.markets[a.market].agents.length);
      const phi = (a.slot / n) * TAU + t * 0.8 + a.market;
      out.set(mvz.x + Math.cos(phi) * 8.2, 1.6 + Math.sin(t * 5 + v.phase) * 0.35, mvz.z + Math.sin(phi) * 8.2);
      return;
    }
    const R = 5.1 + (a.slot % 3) * 0.45;
    const phi = v.phase + v.speed * t;
    const inc = v.inc;
    const ca = Math.cos(v.az), sa = Math.sin(v.az), ci = Math.cos(inc), si = Math.sin(inc);
    const cp = Math.cos(phi) * R, sp = Math.sin(phi) * R;
    out.set(mvz.x + ca * cp - sa * ci * sp, Math.abs(si * sp) * 0.9 + 0.6, mvz.z + sa * cp + ca * ci * sp);
  }

  update(dt: number, t: number, camera: THREE.Camera, pxWorld: number) {
    this.t = t;
    this.syncEntities();
    const s = this.store;
    const { sprites, segs, rings, glyphs } = this;
    sprites.begin(); segs.begin(); rings.begin(); glyphs.begin();
    segs.uniforms.uPx.value = pxWorld;
    rings.uniforms.uTime.value = t;
    const e = camera.matrixWorld.elements;
    this.camRight.set(e[0], e[1], e[2]);
    this.camUp.set(e[4], e[5], e[6]);
    const dimAll = 1 - this.finale * 0.7;
    const coreDim = dimAll * (1 - this.zoom * 0.8);
    const R = this.discR;
    const tot = s.totals;

    // ---- floor: dial circles, spokes, progress arc ----
    const circle = (r: number, n: number, w: number, a: number, col: RGB, from = 0, to = 1, y = 0) => {
      const k0 = Math.floor(from * n), k1 = Math.ceil(to * n);
      for (let k = k0; k < k1; k++) {
        const a0 = (Math.max(k / n, from)) * TAU, a1 = (Math.min((k + 1) / n, to)) * TAU;
        segs.add(Math.cos(a0) * r, y, Math.sin(a0) * r, Math.cos(a1) * r, y, Math.sin(a1) * r, w, col[0], col[1], col[2], a, a);
      }
    };
    const INK = COL.ink;
    circle(R * 0.36, 64, 0.18, 0.05 * dimAll, INK);
    circle(R * 0.7, 96, 0.18, 0.05 * dimAll, INK);
    circle(R * 1.08, 128, 0.25, 0.1 * dimAll, INK);
    circle(R * 1.16, 128, 0.18, 0.05 * dimAll, INK);
    const rot = t * 0.02;
    for (let k = 0; k < 120; k++) {
      const a = (k / 120) * TAU - rot, big = k % 10 === 0;
      const r0 = R * 1.08, r1 = R * (big ? 1.16 : 1.11);
      const al = (big ? 0.22 : 0.1) * dimAll;
      segs.add(Math.cos(a) * r0, 0, Math.sin(a) * r0, Math.cos(a) * r1, 0, Math.sin(a) * r1, 0.2, INK[0], INK[1], INK[2], al, al);
    }
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * TAU + rot * 0.5;
      segs.add(Math.cos(a) * 13, 0, Math.sin(a) * 13, Math.cos(a) * R * 1.08, 0, Math.sin(a) * R * 1.08, 0.15, INK[0], INK[1], INK[2], 0.045 * dimAll, 0.02 * dimAll);
    }
    const prog = tot.marketsTotal > 0 ? Math.min(1, tot.marketsDone / tot.marketsTotal) : 0;
    if (prog > 0) circle(R * 1.12, 180, 1.1, 0.7, COL.up, 0, prog);

    // ---- dust ----
    for (let i = 0; i < 360; i++) {
      const tw = 0.5 + 0.5 * Math.sin(t * (0.4 + this.dust[i * 4 + 3]) + i);
      sprites.add(this.dust[i * 4], this.dust[i * 4 + 1], this.dust[i * 4 + 2], 0.9 + this.dust[i * 4 + 3] * 1.4, 0.6, 0.7, 1, (0.1 + 0.25 * tw) * dimAll);
    }

    // ---- core ----
    this.corePulse *= Math.exp(-dt * 2.2);
    const load = Math.min(1, tot.inFlight / 40);
    const breathe = 0.5 + 0.5 * Math.sin(t * 3.1);
    const cp = 0.55 + load * 0.5 + this.corePulse * 0.4 + breathe * 0.08;
    const C = COL.core;
    sprites.add(0, CORE_Y, 0, 24 + cp * 6, 0.35, 0.5, 1.0, 0.07 * cp * coreDim);
    sprites.add(0, CORE_Y, 0, 9 + cp * 2.5, C[0], C[1], C[2], 0.32 * cp * coreDim);
    sprites.add(0, CORE_Y, 0, 3.4 + cp * 0.8, 1, 1, 1, 0.9 * coreDim);
    for (let k = 0; k < 3; k++) {
      const rr = 8.5 + k * 3.2, n = 48;
      const tiltA = t * (0.5 + k * 0.23) * (k % 2 ? -1 : 1) + k * 2.1;
      const tx = Math.cos(tiltA) * 0.55, tz = Math.sin(tiltA) * 0.55;
      const spin = t * (1.4 - k * 0.35);
      const gap = 0.62 + 0.2 * load;
      for (let j = 0; j < n * gap; j++) {
        const a0 = (j / n) * TAU + spin, a1 = ((j + 1) / n) * TAU + spin;
        const x0 = Math.cos(a0) * rr, z0 = Math.sin(a0) * rr, x1 = Math.cos(a1) * rr, z1 = Math.sin(a1) * rr;
        const f = j / (n * gap);
        segs.add(x0, CORE_Y + x0 * tx + z0 * tz, z0, x1, CORE_Y + x1 * tx + z1 * tz, z1, 0.32, C[0], C[1], C[2], 0.5 * f * coreDim, 0.5 * f * coreDim);
      }
    }

    // ---- tethers (dispatch flash from core to a market) ----
    for (let i = this.tethers.length - 1; i >= 0; i--) {
      const th = this.tethers[i], u = (t - th.t0) / 0.9;
      if (u >= 1) { this.tethers.splice(i, 1); continue; }
      const v = this.mv[th.m]; if (!v) continue;
      const a = (1 - u) * 0.22;
      segs.add(0, CORE_Y, 0, v.x, 0, v.z, 0.5, C[0], C[1], C[2], a, a * 0.3);
    }

    // ---- markets: rings + pillars ----
    for (let i = 0; i < s.markets.length; i++) {
      const m = s.markets[i], v = this.mv[i];
      v.appear = Math.min(1, v.appear + dt / 0.55);
      v.flash *= Math.exp(-dt * 3.4);
      const act = m.status === MStatus.Active ? 1 : 0;
      v.active += (act - v.active) * (1 - Math.exp(-dt * 8));
      const done = m.status === MStatus.Done;
      const col = done ? edgeRgb(m.edge) : COL.ink;
      const mis = done && Math.abs(m.edge) > 0.03;
      const targetLvl = done ? (mis ? 1 : 0.45) : m.status === MStatus.Active ? 1 : 0.55;
      v.lvl += (targetLvl - v.lvl) * (1 - Math.exp(-dt * 5));
      const focusBoost = i === this.focus ? 0.14 * (1 - this.zoom) : 0;
      const dim = done && mis ? 1 - this.finale * 0.25 : dimAll;
      rings.add(v.x, 0, v.z, RING_R * (0.4 + 0.6 * easeOutBack(v.appear)), m.marketP, done ? m.swarmP : -1,
        col[0] * dim, col[1] * dim, col[2] * dim, v.appear, v.active, v.flash + focusBoost, v.lvl * dim);

      if (done) {
        const mag = Math.abs(m.edge);
        // saturating height, scaled to the disc so the skyline reads at 100 or 300 markets
        const target = mis ? 3 + R * 0.7 * (1 - Math.exp(-mag / 0.22)) : mag * 120;
        v.pillarV += (target - v.pillar) * 90 * dt;
        v.pillarV *= Math.exp(-dt * 9);
        v.pillar += v.pillarV * dt;
        const h = Math.max(0, v.pillar);
        if (h > 0.4) {
          const a = mis ? 1 : 0.35;
          const pulse = 0.85 + 0.15 * Math.sin(t * 2.3 + i);
          segs.add(v.x, 0, v.z, v.x, h, v.z, 3.2, col[0], col[1], col[2], 0.13 * a * pulse * (1 - this.zoom * 0.5), 0.03 * a);
          segs.add(v.x, 0, v.z, v.x, h, v.z, 0.75, col[0], col[1], col[2], 0.95 * a, 0.7 * a);
          sprites.add(v.x, h, v.z, mis ? 2.6 : 1.4, col[0], col[1], col[2], a * pulse);
          if (mis) sprites.add(v.x, 0.2, v.z, 7 + mag * 20, col[0], col[1], col[2], 0.2 * pulse * (1 - this.zoom * 0.85));
        }
      }
    }

    // ---- agents ----
    const tmp = _v;
    for (let i = 0; i < s.agents.length; i++) {
      const a = s.agents[i], v = this.av[i], mvz = this.mv[a.market], m = s.markets[a.market];
      const col = PERSONAS[a.persona].rgb;
      this.desired(a, v, mvz, tmp);
      const px = v.x, py = v.y, pz = v.z;
      if (v.mode === 0) {
        const u = Math.min(1, (t - v.t0) / v.dur);
        const eu = u * u * (3 - 2 * u);
        const mx = (v.sx + tmp.x) * 0.5, mz = (v.sz + tmp.z) * 0.5;
        const d = Math.hypot(tmp.x - v.sx, tmp.z - v.sz);
        const cy = CORE_Y + 10 + d * 0.32;
        const w0 = (1 - eu) * (1 - eu), w1 = 2 * eu * (1 - eu), w2 = eu * eu;
        // side sway so comets fan out instead of following one line
        const sway = Math.sin(v.phase) * d * 0.22;
        const nx = -(tmp.z - v.sz) / (d + 1e-3), nz = (tmp.x - v.sx) / (d + 1e-3);
        v.x = w0 * v.sx + w1 * (mx + nx * sway) + w2 * tmp.x;
        v.y = w0 * v.sy + w1 * cy + w2 * tmp.y;
        v.z = w0 * v.sz + w1 * (mz + nz * sway) + w2 * tmp.z;
        if (u >= 1) v.mode = 1;
      } else {
        const k = a.thinking ? (a.round >= 2 ? 9 : 16) : 11;
        const f = 1 - Math.exp(-dt * k);
        v.x += (tmp.x - v.x) * f; v.y += (tmp.y - v.y) * f; v.z += (tmp.z - v.z) * f;
        if (!a.thinking && a.p >= 0 && !v.lockFx) {
          const dx = tmp.x - v.x, dy = tmp.y - v.y, dz = tmp.z - v.z;
          if (dx * dx + dy * dy + dz * dz < 0.5) {
            v.lockFx = true; v.hit = 1;
            for (let q = 0; q < 3 && this.sparks.length < 1400; q++) {
              const an = this.rnd() * TAU;
              this.sparks.push({ x: v.x, y: v.y, z: v.z, vx: Math.cos(an) * 7, vy: 3 + this.rnd() * 6, vz: Math.sin(an) * 7, t0: t, life: 0.35, col, size: 0.55 });
            }
          }
        }
      }
      const sp = Math.hypot(v.x - px, v.y - py, v.z - pz) / Math.max(dt, 1e-4);
      v.moving += ((sp > 3 ? 1 : 0) - v.moving) * (1 - Math.exp(-dt * 10));
      v.hit *= Math.exp(-dt * 6);

      // trail history
      const h = v.hist;
      h.copyWithin(3, 0, (TRAIL - 1) * 3);
      h[0] = v.x; h[1] = v.y; h[2] = v.z;
      if (v.hn < TRAIL) v.hn++;
      const done = m.status === MStatus.Done;
      const dim = done ? dimAll * 0.75 : dimAll;
      if (v.moving > 0.04) {
        const base = v.moving * (v.mode === 0 ? 1.25 : 0.7) * dim;
        const w = (v.mode === 0 ? 0.95 : 0.55) * (1 - this.zoom * 0.35);
        for (let k = 0; k < v.hn - 1; k++) {
          const f0 = 1 - k / (TRAIL - 1), f1 = 1 - (k + 1) / (TRAIL - 1);
          segs.add(h[k * 3], h[k * 3 + 1], h[k * 3 + 2], h[k * 3 + 3], h[k * 3 + 4], h[k * 3 + 5], w * (0.35 + 0.65 * f0),
            col[0], col[1], col[2], base * f0 * f0, base * f1 * f1);
        }
      }
      // head
      const pulse = a.thinking ? 0.75 + 0.25 * Math.sin(t * 14 + v.phase * 7) : 1;
      const size = (v.mode === 0 ? 2.5 : a.thinking ? 2.0 : done ? 1.35 : 1.7) * (1 + v.hit * 0.9) * (1 - this.zoom * 0.3);
      const al = (done ? 0.72 : 1) * pulse * dim;
      const wmix = v.hit * 0.7;
      sprites.add(v.x, v.y, v.z, size, col[0] + (1 - col[0]) * wmix, col[1] + (1 - col[1]) * wmix, col[2] + (1 - col[2]) * wmix, al);
      if (a.thinking || v.mode === 0) sprites.add(v.x, v.y, v.z, v.mode === 0 ? 6 : 4.4, col[0], col[1], col[2], (v.mode === 0 ? 0.26 : 0.16) * dim * (1 - this.zoom * 0.5));

      // shed characters of what the agent is writing
      if (a.pending.length && v.mode === 1) {
        if (!a.thinking) a.pending = '';
        else if (t - v.lastGlyph > 0.045 && this.glyphList.length < 1500) {
          let ch = a.pending.charCodeAt(0);
          a.pending = a.pending.slice(1);
          if (ch === 32 && a.pending.length) { ch = a.pending.charCodeAt(0); a.pending = a.pending.slice(1); }
          if (ch > 32 && ch < 127) {
            v.lastGlyph = t;
            const ox = v.x - mvz.x, oz = v.z - mvz.z, ol = Math.hypot(ox, oz) + 1e-3;
            this.glyphList.push({
              x: v.x, y: v.y + 0.4, z: v.z,
              vx: (ox / ol) * 5.5 + (this.rnd() - 0.5) * 2, vy: 4 + this.rnd() * 4, vz: (oz / ol) * 5.5 + (this.rnd() - 0.5) * 2,
              t0: t, life: 0.85, ch, col,
            });
          }
        }
      }
    }

    // ---- message packets ----
    for (let i = this.packets.length - 1; i >= 0; i--) {
      const p = this.packets[i];
      const u = (t - p.t0) / p.dur;
      const A = this.av[p.from], B = this.av[p.to];
      if (!A || !B || u > 1.9) { this.packets.splice(i, 1); continue; }
      const c = p.col;
      const mx = (A.x + B.x) / 2, my = (A.y + B.y) / 2 + 2.4 + Math.hypot(B.x - A.x, B.z - A.z) * 0.22, mz = (A.z + B.z) / 2;
      const at = (q: number, o: THREE.Vector3) => {
        const w0 = (1 - q) * (1 - q), w1 = 2 * q * (1 - q), w2 = q * q;
        return o.set(w0 * A.x + w1 * mx + w2 * B.x, w0 * A.y + w1 * my + w2 * B.y, w0 * A.z + w1 * mz + w2 * B.z);
      };
      // faint whole arc, fading after arrival
      const lin = u < 1 ? 0.3 : 0.5 * Math.max(0, 1 - (u - 1) / 0.9);
      if (lin > 0.005) {
        at(0, _a);
        for (let k = 1; k <= 8; k++) {
          at(k / 8, _b);
          segs.add(_a.x, _a.y, _a.z, _b.x, _b.y, _b.z, 0.42, c[0], c[1], c[2], lin * dimAll, lin * dimAll);
          _a.copy(_b);
        }
      }
      if (u <= 1) {
        const eu = u * u * (3 - 2 * u);
        const tail = Math.max(0, eu - 0.4);
        at(tail, _a);
        for (let k = 1; k <= 8; k++) {
          const q = tail + ((eu - tail) * k) / 8;
          at(q, _b);
          const f0 = (k - 1) / 8, f1 = k / 8;
          segs.add(_a.x, _a.y, _a.z, _b.x, _b.y, _b.z, 1.15, c[0], c[1], c[2], f0 * f0 * dimAll, f1 * f1 * dimAll);
          _a.copy(_b);
        }
        sprites.add(_b.x, _b.y, _b.z, 3.2, c[0], c[1], c[2], dimAll);
        sprites.add(_b.x, _b.y, _b.z, 1.5, 1, 1, 1, dimAll);
      } else if (!p.done) {
        p.done = true;
        B.hit = 1;
        for (let q = 0; q < 5 && this.sparks.length < 1400; q++) {
          const an = this.rnd() * TAU;
          this.sparks.push({ x: B.x, y: B.y, z: B.z, vx: Math.cos(an) * 9, vy: 2 + this.rnd() * 8, vz: Math.sin(an) * 9, t0: t, life: 0.4, col: c, size: 0.7 });
        }
      }
    }

    // ---- shockwaves ----
    for (let i = this.shocks.length - 1; i >= 0; i--) {
      const sh = this.shocks[i], u = (t - sh.t0) / sh.dur;
      if (u < 0) continue;
      if (u >= 1) { this.shocks.splice(i, 1); continue; }
      const eu = 1 - Math.pow(1 - u, 3), r = sh.r * eu, al = sh.a * (1 - u) * (1 - u);
      const n = r > 40 ? 96 : 28;
      for (let k = 0; k < n; k++) {
        const a0 = (k / n) * TAU, a1 = ((k + 1) / n) * TAU;
        segs.add(sh.x + Math.cos(a0) * r, sh.y, sh.z + Math.sin(a0) * r, sh.x + Math.cos(a1) * r, sh.y, sh.z + Math.sin(a1) * r,
          0.35 + (1 - u) * 0.9, sh.col[0], sh.col[1], sh.col[2], al, al);
      }
    }

    // ---- sparks ----
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const p = this.sparks[i], u = (t - p.t0) / p.life;
      if (u >= 1) { this.sparks[i] = this.sparks[this.sparks.length - 1]; this.sparks.pop(); continue; }
      p.vy -= 22 * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      sprites.add(p.x, p.y, p.z, p.size * (1 - u * 0.5), p.col[0], p.col[1], p.col[2], (1 - u) * dimAll);
    }

    // ---- glyphs ----
    for (let i = this.glyphList.length - 1; i >= 0; i--) {
      const g = this.glyphList[i], u = (t - g.t0) / g.life;
      if (u >= 1) { this.glyphList[i] = this.glyphList[this.glyphList.length - 1]; this.glyphList.pop(); continue; }
      const drag = Math.exp(-dt * 2.2);
      g.vx *= drag; g.vz *= drag; g.vy *= drag;
      g.x += g.vx * dt; g.y += g.vy * dt; g.z += g.vz * dt;
      const al = (u < 0.15 ? u / 0.15 : 1 - (u - 0.15) / 0.85) * 0.95 * dimAll;
      glyphs.add(g.x, g.y, g.z, 0.62, g.ch, g.col[0], g.col[1], g.col[2], al);
    }

    for (let i = this.callouts.length - 1; i >= 0; i--) if (t - this.callouts[i].t0 > 1.6) this.callouts.splice(i, 1);

    sprites.end(); segs.end(); rings.end(); glyphs.end();
  }

  pillarTop(i: number, out: THREE.Vector3) {
    const v = this.mv[i];
    return out.set(v.x, Math.max(0, v.pillar), v.z);
  }
  agentPos(i: number, out: THREE.Vector3) {
    const v = this.av[i];
    return out.set(v.x, v.y, v.z);
  }
  marketPos(i: number, out: THREE.Vector3) {
    const v = this.mv[i];
    return out.set(v.x, 0, v.z);
  }
  counts() {
    return { sprites: this.sprites.n, segs: this.segs.n, rings: this.rings.n, glyphs: this.glyphs.n };
  }
}

const _v = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3();
function gcd(a: number, b: number): number { return b ? gcd(b, a % b) : a; }
function easeOutBack(x: number) {
  const c1 = 1.70158, c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
}
export { RING_R };
export type { Market };

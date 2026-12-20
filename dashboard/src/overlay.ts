// 2D canvas over the field: per-market price labels, the focus reticle and its leader line,
// edge callouts, and the leader lines of the final leaderboard.
import * as THREE from 'three';
import type { Stage } from './scene/stage';
import { Field, RING_R } from './scene/field';
import type { Hud } from './hud';
import { Store, MStatus } from './store';
import { CSS, edgeCss, PERSONAS } from './palette';
import { pct0, pts, clip } from './fmt';

export class Overlay {
  g: CanvasRenderingContext2D;
  private v = new THREE.Vector3();
  private p = { x: 0, y: 0, s: 1 };
  private q = { x: 0, y: 0, s: 1 };
  private dpr = 1; private rem = 16;
  /** 0..1 global opacity (director) */
  alpha = 1;
  zoom = 0;
  constructor(private cv: HTMLCanvasElement, private stage: Stage, private field: Field, private hud: Hud, private store: Store) {
    this.g = cv.getContext('2d')!;
  }
  resize(w: number, h: number, dpr: number) {
    this.dpr = dpr;
    this.cv.width = Math.round(w * dpr); this.cv.height = Math.round(h * dpr);
    this.rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  }
  draw(t: number) {
    const { g, stage, field, store: s, rem } = this;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, stage.w, stage.h);
    if (this.alpha <= 0.01) return;
    const fin = field.finale;
    const mono = `'Martian Mono', monospace`, disp = `'Big Shoulders Display', sans-serif`;
    g.textBaseline = 'middle';

    // ---- price labels under each ring ----
    g.textAlign = 'center';
    for (let i = 0; i < s.markets.length; i++) {
      const m = s.markets[i], mv = field.mv[i];
      if (!mv || mv.appear < 0.6) continue;
      if (!stage.project(field.marketPos(i, this.v), this.p)) continue;
      const rpx = RING_R * this.p.s;
      if (rpx < 7) continue;
      const done = m.status === MStatus.Done, mis = done && Math.abs(m.edge) > 0.03;
      const fs = Math.max(8, Math.min(15, rpx * 0.5));
      g.font = `${mis ? 700 : 500} ${fs}px ${mono}`;
      const y = this.p.y + rpx * 1.55 + fs * 0.6;
      if (done) {
        g.globalAlpha = this.alpha * (mis ? 0.95 : 0.4 * (1 - fin * 0.7));
        g.fillStyle = mis ? edgeCss(m.edge) : CSS.ink;
        g.fillText(`${pct0(m.marketP)}›${pct0(m.swarmP)}`, this.p.x, y);
      } else {
        g.globalAlpha = this.alpha * (m.status === MStatus.Active ? 0.9 : 0.42);
        g.fillStyle = CSS.ink;
        g.fillText(pct0(m.marketP), this.p.x, y);
      }
    }

    // ---- close-up: name the agents around the focused market ----
    const zf = s.markets[this.hud.focus];
    if (zf && this.zoom > 0.35) {
      const za = Math.min(1, (this.zoom - 0.35) / 0.3);
      g.font = `700 ${0.72 * rem}px ${mono}`;
      // tags sit radially outside each agent; alignment slides from right-aligned (left of the
      // ring) to left-aligned (right of it) so a tag never jumps as its agent orbits
      const tags: { ax: number; ay: number; x: number; y: number; w: number; text: string; css: string }[] = [];
      stage.project(field.marketPos(zf.idx, this.v), this.q);
      for (const ai of zf.agents) {
        const a = s.agents[ai], per = PERSONAS[a.persona];
        if (!stage.project(field.agentPos(ai, this.v), this.p)) continue;
        const dx = this.p.x - this.q.x, dy = this.p.y - this.q.y, dl = Math.hypot(dx, dy) + 1e-3;
        const text = per.short + (a.p >= 0 ? '  ' + pct0(a.p) + '%' : '');
        const w = g.measureText(text).width;
        const nx = dx / dl, ny = dy / dl, off = 1.5 * rem;
        const slide = Math.max(-1, Math.min(1, nx * 2.2));
        tags.push({ ax: this.p.x, ay: this.p.y, x: this.p.x + nx * off - w * (0.5 - 0.5 * slide), y: this.p.y + ny * off, w, text, css: per.css });
      }
      tags.sort((a, b) => a.y - b.y);
      const gapY = 1.1 * rem;
      for (let i = 1; i < tags.length; i++) for (let j = 0; j < i; j++) {
        const A = tags[j], B = tags[i];
        if (B.x < A.x + A.w + 6 && A.x < B.x + B.w + 6 && B.y - A.y < gapY) B.y = A.y + gapY;
      }
      g.textAlign = 'left';
      for (const tg of tags) {
        g.globalAlpha = this.alpha * za;
        g.fillStyle = tg.css;
        g.shadowColor = 'rgba(4,5,10,.95)'; g.shadowBlur = 6;
        g.fillText(tg.text, tg.x, tg.y);
        g.shadowBlur = 0;
      }
      g.textAlign = 'center';
    }

    // ---- callouts: edge popping off a market at consensus ----
    for (const c of field.callouts) {
      const age = t - c.t0, u = age / 1.6;
      if (!stage.project(field.marketPos(c.m, this.v), this.p)) continue;
      const rise = (1 - Math.pow(1 - u, 3)) * 3.2 * rem;
      const sc = 1 + Math.max(0, 0.25 - age) * 2.4;
      const mag = Math.min(1, Math.abs(c.edge) / 0.15);
      g.globalAlpha = this.alpha * Math.min(1, age * 12) * (1 - Math.pow(u, 3));
      g.font = `900 ${(1.25 + mag * 1.1) * rem * sc}px ${disp}`;
      g.fillStyle = edgeCss(c.edge);
      g.shadowColor = 'rgba(4,5,10,.9)'; g.shadowBlur = 8;
      g.fillText(pts(c.edge), this.p.x, this.p.y - RING_R * this.p.s * 1.6 - rise);
      g.shadowBlur = 0;
    }

    // ---- focus reticle + leader ----
    const fm = s.markets[this.hud.focus], anchor = this.hud.focusAnchor();
    if (fm && anchor.on && fin < 0.5 && stage.project(field.marketPos(fm.idx, this.v), this.p)) {
      const r = Math.max(14, RING_R * this.p.s * 2.5), x = this.p.x, y = this.p.y;
      g.globalAlpha = this.alpha * 0.9 * (1 - fin * 2);
      g.strokeStyle = CSS.ink; g.lineWidth = 1.5;
      const rot = t * 0.9;
      for (let k = 0; k < 4; k++) {
        const a = rot + (k * Math.PI) / 2;
        g.beginPath(); g.arc(x, y, r, a - 0.32, a + 0.32); g.stroke();
      }
      // leader: from the reticle edge, a short diagonal, then flat into the panel
      const ax = anchor.x, ay = anchor.y;
      const dirx = ax > x ? 1 : -1;
      const sx = x + dirx * r * Math.SQRT1_2, sy = y - r * Math.SQRT1_2;
      const kx = sx + dirx * Math.abs(ay - sy);
      g.globalAlpha = this.alpha * 0.55 * (1 - fin * 2);
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(sx, sy);
      if ((ax - kx) * dirx > 0) { g.lineTo(kx, ay); g.lineTo(ax, ay); } else g.lineTo(ax, ay);
      g.stroke();
      g.fillStyle = CSS.ink; g.fillRect(ax - 2.5, ay - 2.5, 5, 5);
    }

    // ---- finale: leader lines from leaderboard rows to their pillars ----
    if (fin > 0.02) {
      const rows = this.hud.finaleAnchors(t);
      const square = document.documentElement.classList.contains('square');
      rows.forEach((r, i) => {
        if (r.m < 0 || r.a <= 0) return;
        const m = s.markets[r.m];
        if (!stage.project(field.pillarTop(r.m, this.v), this.p)) return;
        const col = edgeCss(m.edge);
        const px = this.p.x, py = this.p.y - 6;
        g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 1;
        if (!square && r.x > px + rem) {
          // circuit-style: out of the row to the left, then straight up or down to the pillar
          g.globalAlpha = this.alpha * 0.42 * r.a;
          const k1 = Math.min(1, r.a * 1.6), k2 = Math.max(0, (r.a * 1.6 - 1) / 0.6);
          g.beginPath(); g.moveTo(r.x, r.y); g.lineTo(r.x + (px - r.x) * k1, r.y);
          if (k2 > 0) g.lineTo(px, r.y + (py - r.y) * k2);
          g.stroke();
        }
        g.globalAlpha = this.alpha * 0.9 * r.a;
        g.beginPath(); g.arc(px, py, 3.5, 0, Math.PI * 2); g.fill();
        g.font = `700 ${0.78 * rem}px ${mono}`; g.textAlign = 'center';
        g.globalAlpha = this.alpha * r.a;
        g.fillText(String(i + 1).padStart(2, '0'), px, py - 0.9 * rem);
      });
    }
    g.globalAlpha = 1;
    void clip;
  }
}

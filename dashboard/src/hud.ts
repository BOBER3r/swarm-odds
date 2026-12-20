// DOM heads-up display. Nothing here uses CSS transitions or animations: every moving
// value is driven from update(dt, t), so a frame-stepped capture is deterministic.
import { Store, MStatus, type Market, type Msg } from './store';
import { PERSONAS, CSS, edgeCss, kindCss } from './palette';
import { pct0, pts, int, compact, usdShort, dur, clip, modelShort, volShort, dateShort } from './fmt';
import type { RunFinished } from './protocol';

const $ = <T extends HTMLElement = HTMLElement>(root: ParentNode, sel: string) => root.querySelector(sel) as T;

function setText(el: HTMLElement, s: string) { if (el.textContent !== s) el.textContent = s; }
function esc(s: string) { return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!)); }

class Meter {
  g: CanvasRenderingContext2D; w = 1; h = 1; dpr = 1;
  constructor(public cv: HTMLCanvasElement) { this.g = cv.getContext('2d')!; }
  fit(dpr: number) {
    const r = this.cv.getBoundingClientRect();
    this.dpr = dpr; this.w = Math.max(1, r.width); this.h = Math.max(1, r.height);
    this.cv.width = Math.round(this.w * dpr); this.cv.height = Math.round(this.h * dpr);
  }
  begin() { const g = this.g; g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); g.clearRect(0, 0, this.w, this.h); return g; }
}

interface Chip { el: HTMLElement; t0: number; w: number }

export class Hud {
  root: HTMLElement;
  /** market idx shown in the focus panel */
  focus = -1;
  /** set by the director or a viewer selection to pin the focus panel */
  focusLock = -1;
  onSelect: ((idx: number) => void) | null = null;
  onClear: (() => void) | null = null;
  statusLabel = 'LIVE';
  statusColor = CSS.up;
  showFinale = true;
  /** video cut: every market with a gap scrolls past instead of a fixed top list */
  finaleScroll = false;
  private finBelt: HTMLElement | null = null;
  private focusSince = -99;
  private shown = { usd: 0, calls: 0, tps: 0, flight: 0, input: 0, cached: 0, output: 0 };
  private tpsHist = new Float32Array(72);
  private tpsAcc = 0;
  private el: Record<string, HTMLElement> = {};
  private mTps: Meter; private mFlight: Meter; private mGrid: Meter; private mGauge: Meter;
  private needle = new Float32Array(7).fill(-1);
  private gLo = 0; private gHi = 1; private gMed = -1;
  private chips: Chip[] = [];
  private feedOff = 0; private seenDone = new Set<number>();
  private epoch = -1;
  private finaleFor: RunFinished | null = null;
  private finRows: { el: HTMLElement; m: number; gap: HTMLElement }[] = [];
  private lanesFor = ''; private msgKey = ''; private legendKey = '';
  private expandedAgent = -1;
  private rem = 16;

  constructor(private store: Store, private interactive = false) {
    this.root = document.getElementById('hud')!;
    this.root.classList.toggle('interactive', interactive);
    this.root.innerHTML = `
      <div class="chrome" data-k="chrome">
      <div class="scrim l"></div><div class="scrim r"></div>
      <header class="top">
        <div class="brand"><i></i>SWARM<em>/</em>ODDS</div>
        <div class="meta" data-k="meta">WAITING FOR A RUN</div>
        <div class="legend" data-k="legend"></div>
        <div class="status"><i data-k="statusDot"></i><span data-k="status">CONNECTING</span></div>
      </header>
      <aside class="left">
        <section class="spend">
          <label>Total spend · USD</label>
          <div class="usd" data-k="usd">$0.000000</div>
          <div class="sub"><b data-k="calls">0</b> LLM calls · <b data-k="per">$0.0000</b> / market</div>
        </section>
        <div class="pair">
          <section><label>Output tok / sec</label><div class="mid" data-k="tps">0</div><canvas id="tpsG"></canvas></section>
          <section><label>Calls in flight</label><div class="mid" data-k="flight">0</div><canvas id="flightG"></canvas></section>
        </div>
        <section class="tokens">
          <label>Tokens · <span data-k="cachePct">0%</span> served from prompt cache</label>
          <div class="tok">
            <div><span class="lbl">Input</span><b data-k="tIn">0</b></div>
            <div><span class="lbl">Cached</span><b data-k="tCa">0</b></div>
            <div><span class="lbl">Output</span><b data-k="tOut">0</b></div>
          </div>
          <div class="cache"><i data-k="cacheBar"></i></div>
        </section>
        <section>
          <label style="margin-bottom:.6rem">Markets priced</label>
          <div class="mk">
            <canvas id="gridG"></canvas>
            <div class="tally">
              <div class="mid" style="margin:0 0 .3rem"><span data-k="done">0</span><small data-k="total">/ 0</small></div>
              <div><b class="up" data-k="nUp">0</b> YES underpriced</div>
              <div><b class="down" data-k="nDown">0</b> NO underpriced</div>
              <div><b class="fair" data-k="nFair">0</b> fair</div>
            </div>
          </div>
        </section>
      </aside>
      <aside class="right" data-k="right">
        <button class="auto" data-k="auto" type="button" aria-label="Return to automatic focus">← AUTO</button>
        <div class="f-head"><span class="tag" data-k="fCat">—</span><span data-k="fMeta"></span><span class="rnd" data-k="fRnd"></span></div>
        <div class="qcol"><div class="fq" data-k="fq">Waiting for markets…</div></div>
        <div class="gcol">
          <canvas id="gauge"></canvas>
          <div class="read">
            <div><label>Market</label><b data-k="fMk">—</b></div>
            <div><label>Swarm</label><b data-k="fSw">—</b></div>
            <div><label data-k="fVerdict">Edge</label><b data-k="fEdge">—</b></div>
          </div>
        </div>
        <div class="lanes" data-k="lanes"></div>
        <div class="msgs" data-k="msgs"></div>
      </aside>
      <footer class="feed"><div class="rowx" data-k="feed"></div></footer>
      <div class="finale" data-k="finale"></div>
      </div>
      <div class="shade" data-k="shade"></div>
      <div class="lower" data-k="lower"><span></span><q></q></div>
      <div class="caption" data-k="caption"></div>
      <div class="market-tip" data-k="tip"></div>`;
    this.root.querySelectorAll<HTMLElement>('[data-k]').forEach((e) => (this.el[e.dataset.k!] = e));
    this.mTps = new Meter($(this.root, '#tpsG') as HTMLCanvasElement);
    this.mFlight = new Meter($(this.root, '#flightG') as HTMLCanvasElement);
    this.mGrid = new Meter($(this.root, '#gridG') as HTMLCanvasElement);
    this.mGauge = new Meter($(this.root, '#gauge') as HTMLCanvasElement);
    if (!interactive) return;

    this.el.auto.addEventListener('click', () => this.onClear?.());
    this.mGrid.cv.addEventListener('click', (e) => {
      const r = this.mGrid.cv.getBoundingClientRect();
      const n = Math.max(store.totals.marketsTotal, store.markets.length, 1);
      const cols = Math.ceil(Math.sqrt(n)), cell = this.mGrid.w / cols;
      const x = (e.clientX - r.left) * this.mGrid.w / r.width;
      const y = (e.clientY - r.top) * this.mGrid.h / r.height;
      const idx = Math.floor(y / cell) * cols + Math.floor(x / cell);
      if (x >= 0 && y >= 0 && idx < store.markets.length) this.onSelect?.(idx);
    });
    this.mGrid.cv.addEventListener('pointermove', (e) => {
      const r = this.mGrid.cv.getBoundingClientRect();
      const n = Math.max(store.totals.marketsTotal, store.markets.length, 1);
      const cols = Math.ceil(Math.sqrt(n)), cell = this.mGrid.w / cols;
      const idx = Math.floor((e.clientY - r.top) / cell) * cols + Math.floor((e.clientX - r.left) / cell);
      this.mGrid.cv.style.cursor = idx >= 0 && idx < store.markets.length ? 'pointer' : '';
    });
    this.mGrid.cv.addEventListener('pointerleave', () => { this.mGrid.cv.style.cursor = ''; });
    this.el.feed.addEventListener('click', (e) => {
      const chip = (e.target as HTMLElement).closest<HTMLElement>('.chip');
      if (chip) this.onSelect?.(Number(chip.dataset.market));
    });
    this.el.finale.addEventListener('click', (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('.frow');
      const m = row?.dataset.market ? store.market(row.dataset.market) : undefined;
      if (m) this.onSelect?.(m.idx);
    });
    const toggleLane = (lane: HTMLElement) => {
      const ai = Number(lane.dataset.agent), expand = this.expandedAgent !== ai;
      this.onSelect?.(this.focus);
      this.expandedAgent = expand ? ai : -1;
      this.lanesFor = '';
    };
    this.el.lanes.addEventListener('click', (e) => {
      const lane = (e.target as HTMLElement).closest<HTMLElement>('.lane');
      if (lane) toggleLane(lane);
    });
    this.el.lanes.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const lane = (e.target as HTMLElement).closest<HTMLElement>('.lane');
      if (lane) { e.preventDefault(); toggleLane(lane); }
    });
  }

  pin(idx: number) {
    if (this.focusLock !== idx) { this.expandedAgent = -1; this.lanesFor = ''; }
    this.focusLock = idx;
  }
  unpin() {
    this.focusLock = -1; this.expandedAgent = -1; this.lanesFor = '';
    this.el.right.classList.remove('pinned', 'agent-open');
  }
  hover(idx: number, x: number, y: number) {
    const tip = this.el.tip, m = this.store.markets[idx];
    if (!this.interactive || !m) { tip.style.display = 'none'; return; }
    const done = m.status === MStatus.Done;
    const state = done ? `SWARM ${pct0(m.swarmP)}%` : m.status === MStatus.Active ? (m.round >= 2 ? 'ROUND 2' : 'ROUND 1') : 'QUEUED';
    let edge = done ? m.edge : NaN;
    if (!done) {
      const ps = m.agents.map((ai) => this.store.agents[ai].p).filter((p) => p >= 0).sort((a, b) => a - b);
      if (ps.length) edge = (ps.length % 2 ? ps[(ps.length - 1) / 2] : (ps[ps.length / 2 - 1] + ps[ps.length / 2]) / 2) - m.marketP;
    }
    const html = `<div class="tip-q">${esc(m.question)}</div><div class="tip-read"><span>MARKET ${pct0(m.marketP)}%</span><span>${state}</span><b style="color:${Number.isFinite(edge) ? edgeCss(edge) : 'var(--dim)'}">EDGE ${Number.isFinite(edge) ? pts(edge) + ' PTS' : '—'}</b></div>`;
    if (tip.dataset.h !== html) { tip.dataset.h = html; tip.innerHTML = html; }
    tip.style.display = 'block';
    const w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = Math.max(8, Math.min(x + 16, window.innerWidth - w - 8)) + 'px';
    tip.style.top = Math.max(8, Math.min(y + 18, window.innerHeight - h - 8)) + 'px';
  }

  resize(dpr: number) {
    this.rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    for (const m of [this.mTps, this.mFlight, this.mGrid, this.mGauge]) m.fit(dpr);
    for (const c of this.chips) c.w = c.el.offsetWidth;
  }

  private reset() {
    this.focus = -1; this.focusSince = -99; this.expandedAgent = -1;
    this.el.right.classList.remove('pinned', 'agent-open'); this.el.tip.style.display = 'none';
    this.shown = { usd: 0, calls: 0, tps: 0, flight: 0, input: 0, cached: 0, output: 0 };
    this.tpsHist.fill(0);
    this.chips = []; this.el.feed.innerHTML = ''; this.seenDone.clear(); this.feedOff = 0;
    this.finaleFor = null; this.finRows = []; this.el.finale.style.display = 'none'; this.el.finale.innerHTML = '';
    this.el.right.style.display = ''; this.el.right.style.opacity = '1';
    this.lanesFor = ''; this.msgKey = ''; this.gMed = -1; this.needle.fill(-1);
  }

  // ------------------------------------------------------------------ update
  update(dt: number, t: number) {
    const s = this.store, el = this.el;
    if (this.epoch !== s.epoch) { this.epoch = s.epoch; this.reset(); }
    const k = (r: number) => 1 - Math.exp(-dt * r);
    const tot = s.totals, sh = this.shown;

    // top bar
    if (s.run) {
      const r = s.run;
      setText(el.meta, `RUN ${r.run_id} · ${r.mode} · ${modelShort(r.models?.[0])} · ${r.agents_per_market} agents × ${r.rounds} rounds`);
      const key = s.run.run_id + ':' + r.agents_per_market;
      if (this.legendKey !== key) {
        this.legendKey = key;
        el.legend.innerHTML = PERSONAS.slice(0, Math.min(7, r.agents_per_market || 5))
          .map((p) => `<span><i style="background:${p.css}"></i>${p.short}</span>`).join('');
      }
    }
    setText(el.status, this.statusLabel);
    el.statusDot.style.background = this.statusColor;
    el.statusDot.style.opacity = String(0.55 + 0.45 * Math.sin(t * 6));

    // spend
    sh.usd += (tot.usd - sh.usd) * k(7);
    if (Math.abs(tot.usd - sh.usd) < 5e-8) sh.usd = tot.usd;
    sh.calls += (tot.calls - sh.calls) * k(10);
    const u = sh.usd.toFixed(6);
    const html = `$${u.slice(0, -3)}<small>${u.slice(-3)}</small>`;
    if (el.usd.dataset.v !== u) { el.usd.dataset.v = u; el.usd.innerHTML = html; }
    setText(el.calls, int(sh.calls));
    // cost per market from the cost per call, so it is steady from the first call on
    const run = this.store.run;
    const perCall = sh.calls >= 1 ? sh.usd / sh.calls : 0;
    const per = run && run.agents_per_market && run.rounds && !this.store.finished
      ? perCall * run.agents_per_market * run.rounds
      : sh.usd / Math.max(1, tot.marketsDone);
    setText(el.per, '$' + per.toFixed(5));

    // throughput
    sh.tps += (tot.tokPerSec - sh.tps) * k(6);
    sh.flight += (tot.inFlight - sh.flight) * k(9);
    setText(el.tps, int(sh.tps));
    setText(el.flight, String(Math.round(sh.flight)));
    this.tpsAcc += dt;
    while (this.tpsAcc > 0.05) {
      this.tpsAcc -= 0.05;
      this.tpsHist.copyWithin(0, 1);
      this.tpsHist[this.tpsHist.length - 1] = sh.tps;
    }
    this.drawTps(t);
    this.drawFlight(t);

    // tokens
    sh.input += (tot.input - sh.input) * k(8);
    sh.cached += (tot.cached - sh.cached) * k(8);
    sh.output += (tot.output - sh.output) * k(8);
    setText(el.tIn, compact(sh.input)); setText(el.tCa, compact(sh.cached)); setText(el.tOut, compact(sh.output));
    const cp = sh.input > 0 ? sh.cached / sh.input : 0;
    setText(el.cachePct, Math.round(cp * 100) + '%');
    el.cacheBar.style.width = (cp * 100).toFixed(1) + '%';

    // markets
    let nUp = 0, nDown = 0, nFair = 0;
    for (const m of s.markets) {
      if (m.status !== MStatus.Done) continue;
      if (m.edge > 0.03) nUp++; else if (m.edge < -0.03) nDown++; else nFair++;
      if (!this.seenDone.has(m.idx)) { this.seenDone.add(m.idx); if (!s.hydrating) this.addChip(m, t); }
    }
    setText(el.done, String(tot.marketsDone)); setText(el.total, '/ ' + tot.marketsTotal);
    setText(el.nUp, String(nUp)); setText(el.nDown, String(nDown)); setText(el.nFair, String(nFair));
    this.drawGrid(t);

    this.pickFocus(t);
    this.drawFocus(dt, t);
    this.updateFeed(dt, t);
    this.updateFinale(t);
  }

  // ------------------------------------------------------------------ meters
  private drawTps(t: number) {
    const m = this.mTps, g = m.begin(), n = this.tpsHist.length;
    let max = 400;
    for (let i = 0; i < n; i++) if (this.tpsHist[i] > max) max = this.tpsHist[i];
    max *= 1.12;
    const bw = m.w / n;
    for (let i = 0; i < n; i++) {
      const v = this.tpsHist[i] / max, h = Math.max(1, v * (m.h - 2));
      const a = 0.25 + 0.75 * (i / n);
      g.fillStyle = i === n - 1 ? CSS.ink : `rgba(200,255,46,${a.toFixed(3)})`;
      g.fillRect(i * bw, m.h - h, Math.max(1, bw - 1.5), h);
    }
    g.fillStyle = 'rgba(236,235,228,.14)'; g.fillRect(0, m.h - 1, m.w, 1);
    void t;
  }
  private drawFlight(t: number) {
    const m = this.mFlight, g = m.begin();
    const cols = 12, rows = 4, n = cols * rows;
    const cw = m.w / cols, ch = m.h / rows;
    const lit = this.shown.flight;
    for (let i = 0; i < n; i++) {
      const cx = i % cols, cy = rows - 1 - Math.floor(i / cols);
      const on = i < Math.round(lit);
      if (on) {
        const fl = 0.7 + 0.3 * Math.sin(t * 9 + i * 1.7);
        const pc = PERSONAS[i % 5].css;
        g.globalAlpha = fl; g.fillStyle = pc;
      } else { g.globalAlpha = 1; g.fillStyle = 'rgba(236,235,228,.09)'; }
      g.fillRect(cx * cw, cy * ch, cw - 2.5, ch - 2.5);
    }
    g.globalAlpha = 1;
  }
  private drawGrid(t: number) {
    const s = this.store, m = this.mGrid, g = m.begin();
    const n = Math.max(s.totals.marketsTotal, s.markets.length, 1);
    const cols = Math.ceil(Math.sqrt(n)), cell = m.w / cols, pad = Math.max(1.5, cell * 0.14);
    for (let i = 0; i < n; i++) {
      const x = (i % cols) * cell, y = Math.floor(i / cols) * cell;
      const mk = s.markets[i];
      if (!mk) { g.fillStyle = 'rgba(236,235,228,.06)'; }
      else if (mk.status === MStatus.Loaded) g.fillStyle = 'rgba(236,235,228,.16)';
      else if (mk.status === MStatus.Active) g.fillStyle = `rgba(236,235,228,${(0.55 + 0.4 * Math.sin(t * 10 + i)).toFixed(3)})`;
      else {
        const a = Math.min(1, 0.35 + Math.abs(mk.edge) * 6);
        g.globalAlpha = Math.abs(mk.edge) > 0.03 ? a : 0.5;
        g.fillStyle = edgeCss(mk.edge);
      }
      g.fillRect(x, y, cell - pad, cell - pad);
      g.globalAlpha = 1;
      if (i === this.focus) { g.strokeStyle = CSS.ink; g.lineWidth = 1.5; g.strokeRect(x - 1.5, y - 1.5, cell - pad + 3, cell - pad + 3); }
    }
  }

  // ------------------------------------------------------------------ focus
  private pickFocus(t: number) {
    const s = this.store;
    if (this.focusLock >= 0 && s.markets[this.focusLock]) {
      if (this.focus !== this.focusLock) { this.focus = this.focusLock; this.focusSince = t; this.gMed = -1; this.needle.fill(-1); this.expandedAgent = -1; }
      return;
    }
    const cur = s.markets[this.focus];
    const held = t - this.focusSince;
    const stale = !cur || (cur.status === MStatus.Done && t - cur.tDone > 1.1) || held > 9;
    if (cur && !stale) return;
    if (cur && held < 1.6) return;
    // prefer a market that just started, so the panel follows it through both rounds
    let best = -1, bestT = -1;
    for (const m of s.markets) {
      if (m.status !== MStatus.Active || m.idx === this.focus) continue;
      if (m.tActive > bestT) { bestT = m.tActive; best = m.idx; }
    }
    if (best < 0 && !cur) for (const m of s.markets) if (m.status !== MStatus.Done) { best = m.idx; break; }
    if (best >= 0) { this.focus = best; this.focusSince = t; this.gMed = -1; this.needle.fill(-1); this.gLo = 0; this.gHi = 1; this.expandedAgent = -1; }
  }

  private drawFocus(dt: number, t: number) {
    const s = this.store, el = this.el, m = s.markets[this.focus];
    if (!m) { this.drawGauge(null, dt, t); return; }
    el.right.classList.toggle('pinned', this.interactive && this.focusLock === m.idx);
    setText(el.fCat, m.category.toUpperCase());
    const bits = [];
    if (m.volume) bits.push('VOL ' + volShort(m.volume));
    if (m.endDate) bits.push('CLOSES ' + dateShort(m.endDate));
    if (m.headlines.length) bits.push(m.headlines.length + ' HEADLINES');
    setText(el.fMeta, bits.join(' · '));
    setText(el.fRnd, m.status === MStatus.Done ? 'CONSENSUS' : m.status === MStatus.Active ? (m.round >= 2 ? 'ROUND 2' : 'ROUND 1') : 'QUEUED');
    setText(el.fq, m.question);
    setHtml(el.fMk, `${pct0(m.marketP)}<small>%</small>`);
    const done = m.status === MStatus.Done;
    const live = done ? m.swarmP : this.gMed;
    setHtml(el.fSw, live >= 0 ? `${pct0(live)}<small>%</small>` : '—');
    el.fSw.style.color = done ? edgeCss(m.edge) : CSS.ink;
    if (done) {
      setHtml(el.fEdge, `${pts(m.edge)}<small>pts</small>`);
      el.fEdge.style.color = edgeCss(m.edge);
      setText(el.fVerdict, m.verdict.replace(/_/g, ' '));
      el.fVerdict.style.color = edgeCss(m.edge);
    } else {
      setHtml(el.fEdge, live >= 0 ? `${pts(live - m.marketP)}<small>pts</small>` : '—');
      el.fEdge.style.color = 'rgba(236,235,228,.5)';
      setText(el.fVerdict, 'Edge'); el.fVerdict.style.color = '';
    }

    // lanes
    const key = m.id + ':' + m.agents.length;
    if (this.lanesFor !== key) {
      this.lanesFor = key;
      el.lanes.innerHTML = m.agents.map((ai) => {
        const p = PERSONAS[s.agents[ai].persona];
        const open = ai === this.expandedAgent;
        return `<div class="lane${open ? ' open' : ''}" data-agent="${ai}"${this.interactive ? ` role="button" tabindex="0" aria-expanded="${open}"` : ''}><i style="background:${p.css}"></i><span class="who" style="color:${p.css}">${p.short}</span><span class="p"></span><div class="txt"></div><div class="agent-detail"></div></div>`;
      }).join('');
    }
    const lanes = el.lanes.children;
    el.right.classList.toggle('agent-open', this.interactive && m.agents.includes(this.expandedAgent));
    for (let i = 0; i < m.agents.length && i < lanes.length; i++) {
      const ai = m.agents[i], a = s.agents[ai], ln = lanes[i] as HTMLElement;
      const pEl = ln.children[2] as HTMLElement, tEl = ln.children[3] as HTMLElement;
      const p = a.p2 >= 0 ? `${a.p1 >= 0 ? pct0(a.p1) + ' → ' : ''}${pct0(a.p2)}%` : a.p1 >= 0 ? pct0(a.p1) + '%' : '··';
      setText(pEl, p);
      const open = ai === this.expandedAgent;
      const cls = `lane${a.thinking ? ' think' : ''}${open ? ' open' : ''}`;
      if (ln.className !== cls) ln.className = cls;
      if (this.interactive && ln.getAttribute('aria-expanded') !== String(open)) ln.setAttribute('aria-expanded', String(open));
      const caret = a.thinking ? (Math.floor(t * 8) % 2 ? '▌' : ' ') : '';
      const txt = a.thinking ? (a.text ? a.text.slice(-50) : clip(a.rationale, 49)) + caret : clip(a.rationale || a.text, 51);
      setText(tEl, txt);
      const detail = ln.children[4] as HTMLElement;
      if (!open) { if (detail.innerHTML) detail.innerHTML = ''; continue; }
      const peer = m.messages.filter((x) => x.from === ai || x.to === ai);
      const detailKey = [a.p1, a.p2, a.rationale, a.text, peer.length, peer[peer.length - 1]?.t ?? -1].join('|');
      if (detail.dataset.k === detailKey) continue;
      detail.dataset.k = detailKey;
      detail.innerHTML = `
        <div class="agent-rounds"><span>ROUND 1 <b>${a.p1 >= 0 ? pct0(a.p1) + '%' : '—'}</b></span><span>ROUND 2 <b>${a.p2 >= 0 ? pct0(a.p2) + '%' : '—'}</b></span></div>
        <div class="agent-rationale">${esc(a.rationale || a.text) || 'Waiting for estimate…'}</div>
        <div class="agent-msgs">${peer.length ? peer.map((x) => {
          const other = s.agents[x.from === ai ? x.to : x.from], p = PERSONAS[other.persona];
          return `<div class="msg"><div class="hd"><span style="color:${p.css}">${x.from === ai ? 'TO' : 'FROM'} ${p.short}</span><em style="color:${kindCss(x.kind)}">${esc(x.kind.toUpperCase())}</em></div><p>“${esc(x.text)}”</p></div>`;
        }).join('') : '<div class="agent-empty">NO PEER MESSAGES</div>'}</div>`;
    }

    // messages
    const mk = m.id + ':' + m.messages.length + ':' + (m.messages[m.messages.length - 1]?.t ?? 0);
    if (this.msgKey !== mk) {
      this.msgKey = mk;
      el.msgs.innerHTML = m.messages.slice(-3).reverse().map((x) => {
        const f = PERSONAS[s.agents[x.from].persona], to = PERSONAS[s.agents[x.to].persona];
        return `<div class="msg"><div class="hd"><span style="color:${f.css}">${f.short}</span> <span style="color:var(--dim)">▸</span> <span style="color:${to.css}">${to.short}</span><em style="color:${kindCss(x.kind)}">${esc(x.kind.toUpperCase())}</em></div><p>“${esc(x.text)}”</p></div>`;
      }).join('');
    }
    const ms = el.msgs.children;
    const recent = m.messages.slice(-3).reverse();
    for (let i = 0; i < ms.length; i++) {
      const age = t - recent[i].t;
      (ms[i] as HTMLElement).style.opacity = String(Math.min(1, 0.25 + age * 6) * (i === 0 ? 1 : i === 1 ? 0.7 : 0.45));
    }
    this.drawGauge(m, dt, t);
  }

  /** Probability axis: market tick, one needle per agent, the gap as a band. */
  private drawGauge(m: Market | null, dt: number, t: number) {
    const mt = this.mGauge, g = mt.begin(), s = this.store, rem = this.rem;
    const W = mt.w, H = mt.h, y = H * 0.56, padX = 0.4 * rem;
    g.font = `500 ${0.58 * rem}px 'Martian Mono', monospace`;
    g.textBaseline = 'middle';
    if (!m) { g.fillStyle = 'rgba(236,235,228,.14)'; g.fillRect(padX, y, W - padX * 2, 1); return; }
    // auto-zoom the axis around what matters
    let lo = m.marketP, hi = m.marketP;
    const ps: number[] = [];
    for (const ai of m.agents) { const a = s.agents[ai]; if (a.p >= 0) { ps.push(a.p); lo = Math.min(lo, a.p, a.p1 >= 0 ? a.p1 : a.p); hi = Math.max(hi, a.p, a.p1 >= 0 ? a.p1 : a.p); } }
    const span = Math.max(0.24, (hi - lo) * 1.5), mid = (lo + hi) / 2;
    let tLo = mid - span / 2, tHi = mid + span / 2;
    if (tLo < 0) { tHi -= tLo; tLo = 0; } if (tHi > 1) { tLo -= tHi - 1; tHi = 1; } tLo = Math.max(0, tLo);
    const kk = 1 - Math.exp(-dt * 5);
    this.gLo += (tLo - this.gLo) * kk; this.gHi += (tHi - this.gHi) * kk;
    const X = (p: number) => padX + ((p - this.gLo) / (this.gHi - this.gLo)) * (W - padX * 2);

    // axis + ticks
    g.fillStyle = 'rgba(236,235,228,.3)'; g.fillRect(padX, y, W - padX * 2, 1);
    g.textAlign = 'center';
    const step = this.gHi - this.gLo > 0.55 ? 0.1 : 0.05;
    for (let p = Math.ceil(this.gLo / step) * step; p <= this.gHi + 1e-6; p += step) {
      const x = X(p), major = Math.abs(p * 10 - Math.round(p * 10)) < 1e-6;
      g.fillStyle = 'rgba(236,235,228,.3)'; g.fillRect(x, y - (major ? 5 : 3), 1, major ? 10 : 6);
      if (major || step === 0.05) { g.fillStyle = 'rgba(236,235,228,.42)'; g.fillText(String(Math.round(p * 100)), x, H - 0.5 * rem); }
    }
    // median of what is in so far
    let med = -1;
    if (ps.length) { const q = ps.slice().sort((a, b) => a - b); med = q.length % 2 ? q[(q.length - 1) / 2] : (q[q.length / 2 - 1] + q[q.length / 2]) / 2; }
    const done = m.status === MStatus.Done;
    if (done) med = m.swarmP;
    if (med >= 0) this.gMed = this.gMed < 0 ? med : this.gMed + (med - this.gMed) * (1 - Math.exp(-dt * 9));
    // tension band
    const xm = X(m.marketP);
    if (this.gMed >= 0) {
      const xs = X(this.gMed), c = edgeCss(this.gMed - m.marketP);
      g.globalAlpha = done ? 0.42 : 0.16 + 0.05 * Math.sin(t * 9);
      g.fillStyle = c; g.fillRect(Math.min(xm, xs), y - 0.95 * rem, Math.abs(xs - xm), 1.9 * rem);
      g.globalAlpha = 1;
      // swarm marker
      g.fillStyle = done ? c : CSS.ink;
      g.beginPath(); g.moveTo(xs, y + 0.2 * rem); g.lineTo(xs + 0.45 * rem, y + 1.05 * rem); g.lineTo(xs - 0.45 * rem, y + 1.05 * rem); g.closePath(); g.fill();
      g.fillRect(xs - 1, y - 0.95 * rem, 2, 1.9 * rem);
    }
    // market tick
    g.fillStyle = CSS.ink; g.fillRect(xm - 1, y - 1.5 * rem, 2, 3 * rem);
    g.textAlign = xm > W * 0.8 ? 'right' : xm < W * 0.2 ? 'left' : 'center';
    g.fillStyle = 'rgba(236,235,228,.75)'; g.fillText('MARKET', xm, y + 2.05 * rem > H - 1.2 * rem ? y - 2 * rem : y + 2.05 * rem);
    // needles
    for (let i = 0; i < m.agents.length && i < 7; i++) {
      const a = s.agents[m.agents[i]], col = PERSONAS[a.persona].css;
      if (a.p1 >= 0 && a.p2 >= 0) { g.globalAlpha = 0.35; g.fillStyle = col; g.fillRect(X(a.p1) - 0.5, y - 1.7 * rem, 1, 0.8 * rem); g.globalAlpha = 1; }
      let target = a.p;
      if (target < 0) { this.needle[i] = -1; continue; }
      if (this.needle[i] < 0) this.needle[i] = m.marketP;
      this.needle[i] += (target - this.needle[i]) * (1 - Math.exp(-dt * 10));
      const jitter = a.thinking ? Math.sin(t * 23 + i * 2.1) * 0.004 : 0;
      const x = X(this.needle[i] + jitter), top = y - (2.9 - (i % 3) * 0.42) * rem;
      g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 2;
      g.beginPath(); g.moveTo(x, top); g.lineTo(x, y - 2); g.stroke();
      g.beginPath(); g.arc(x, top, 0.26 * rem, 0, Math.PI * 2); g.fill();
      g.beginPath(); g.moveTo(x - 0.22 * rem, y - 0.5 * rem); g.lineTo(x + 0.22 * rem, y - 0.5 * rem); g.lineTo(x, y - 1); g.closePath(); g.fill();
    }
  }

  // ------------------------------------------------------------------ feed
  private addChip(m: Market, t: number) {
    const el = document.createElement('div');
    el.className = 'chip';
    el.dataset.market = String(m.idx);
    el.style.color = edgeCss(m.edge);
    const arrow = m.edge > 0.03 ? '▲' : m.edge < -0.03 ? '▼' : '◆';
    el.innerHTML = `<b>${arrow} ${pts(m.edge)}</b><span>${esc(clip(m.question, 34))}</span><small>MARKET ${pct0(m.marketP)}% → SWARM ${pct0(m.swarmP)}%</small>`;
    this.el.feed.prepend(el);
    const w = el.offsetWidth;
    this.chips.unshift({ el, t0: t, w });
    this.feedOff -= w + 0.7 * this.rem;
    while (this.chips.length > 7) this.chips.pop()!.el.remove();
  }
  private updateFeed(dt: number, t: number) {
    this.feedOff *= Math.exp(-dt * 9);
    this.el.feed.style.transform = `translate3d(${this.feedOff.toFixed(2)}px,0,0)`;
    for (const c of this.chips) {
      const age = t - c.t0;
      const o = Math.min(1, age * 5);
      if (c.el.dataset.o !== '1' || o < 1) { c.el.style.opacity = String(o); c.el.dataset.o = o >= 1 ? '1' : '0'; }
    }
  }

  // ------------------------------------------------------------------ finale
  private updateFinale(t: number) {
    const s = this.store, el = this.el, f = s.finished;
    if (this.interactive && this.focusLock >= 0 && s.markets[this.focusLock]) {
      this.finaleFor = null; el.finale.style.display = 'none';
      el.right.style.display = ''; el.right.style.opacity = '1';
      return;
    }
    if (!f || !this.showFinale) { if (this.finaleFor) { this.finaleFor = null; el.finale.style.display = 'none'; el.right.style.display = ''; el.right.style.opacity = '1'; } return; }
    if (this.finaleFor !== f) {
      this.finaleFor = f;
      const vis = document.documentElement.classList.contains('square') ? 5 : 8;
      const all = this.finaleScroll
        ? s.markets.filter((m) => m.status === MStatus.Done && Math.abs(m.edge) > 0.03).map((m) => ({ market_id: m.id, question: m.question, market_p: m.marketP, swarm_p: m.swarmP, edge: m.edge }))
        : (f.mispriced || []).slice();
      const rows = all.sort((a, b) => Math.abs(b.edge) - Math.abs(a.edge)).slice(0, this.finaleScroll ? 60 : vis);
      const nM = s.markets.length || s.totals.marketsTotal;
      const tk = f.tokens ? f.tokens.input + f.tokens.output : 0;
      el.finale.innerHTML = `
        <div class="fin-kicker">RUN COMPLETE · ${dur(f.duration_ms).toUpperCase()}</div>
        <div class="fin-title">${int(nM)} markets priced<br>for <b>${usdShort(f.total_usd)}</b></div>
        <div class="fin-sub">${int(f.calls)} LLM calls<span>/</span>${compact(tk)} tokens<span>/</span>${int(s.agents.length)} agents<span>/</span>${s.run?.rounds ?? 2} rounds</div>
        <div class="fin-th"><span>${this.finaleScroll ? 'WHERE THE SWARM DISAGREES WITH THE MARKET' : 'BIGGEST GAPS · SWARM vs MARKET'}</span><span>${this.finaleScroll ? 'GAP' : 'EDGE'}</span></div>
        <div class="frows${this.finaleScroll ? ' scroll' : ''}" style="height:calc(${vis} * var(--frow))"><div class="fbelt">${rows.map((r, i) => {
          const c = edgeCss(r.edge), lo = Math.min(r.market_p, r.swarm_p), w = Math.abs(r.swarm_p - r.market_p);
          return `<div class="frow" data-market="${esc(r.market_id)}" style="color:${c}"><span class="rk">${this.finaleScroll ? '' : String(i + 1).padStart(2, '0')}</span><span class="q" style="color:var(--ink)">${esc(r.question)}</span>
            <span class="bar"><span class="ax"></span><span class="gap" style="left:${(lo * 100).toFixed(1)}%;width:${(w * 100).toFixed(1)}%"></span><span class="mk" style="left:${(r.market_p * 100).toFixed(1)}%"></span>
            <span class="lab" style="left:${(r.market_p * 100).toFixed(1)}%">${pct0(r.market_p)}</span><span class="lab" style="left:${(r.swarm_p * 100).toFixed(1)}%;color:${c}">${pct0(r.swarm_p)}</span></span>
            <span class="edge">${pts(r.edge)}<small>pts</small></span></div>`;
        }).join('')}</div></div>`;
      this.finBelt = el.finale.querySelector('.fbelt');
      el.finale.style.display = 'block';
      this.finRows = Array.from(el.finale.querySelectorAll<HTMLElement>('.frow')).map((e, i) => ({
        el: e, m: s.market(rows[i].market_id)?.idx ?? -1, gap: e.querySelector('.gap') as HTMLElement,
      }));
    }
    const age = t - s.tFinished;
    const out = Math.min(1, age / 0.35);
    el.right.style.opacity = String(1 - out);
    if (out >= 1) el.right.style.display = 'none';
    const head = Math.min(1, Math.max(0, (age - 0.3) / 0.5));
    const hk = el.finale.children;
    for (let i = 0; i < 3 && i < hk.length; i++) {
      const q = Math.min(1, Math.max(0, (age - 0.3 - i * 0.12) / 0.5)), e = 1 - Math.pow(1 - q, 3);
      (hk[i] as HTMLElement).style.opacity = String(e);
      (hk[i] as HTMLElement).style.transform = `translate3d(0,${((1 - e) * 1.2).toFixed(3)}rem,0)`;
    }
    if (hk[3]) (hk[3] as HTMLElement).style.opacity = String(head);
    this.finRows.forEach((r, i) => {
      const q = Math.min(1, Math.max(0, (age - 0.9 - Math.min(i, 8) * 0.11) / 0.45)), e = 1 - Math.pow(1 - q, 3);
      r.el.style.opacity = String(e);
      r.el.style.transform = `translate3d(${((1 - e) * 2.5).toFixed(3)}rem,0,0)`;
      r.gap.style.transform = `scaleX(${e.toFixed(3)})`;
    });
    if (this.finaleScroll && this.finBelt) {
      // ease into a steady 2.6 rows a second
      const u = Math.max(0, age - 1.7), rowsPast = 2.6 * (u < 0.6 ? (u * u) / 1.2 : u - 0.3);
      this.finBelt.style.transform = `translate3d(0,calc(${(-rowsPast).toFixed(4)} * var(--frow)),0)`;
    }
  }

  /** screen anchors of the leaderboard rows, for leader lines to the pillars */
  finaleAnchors(t: number): { m: number; x: number; y: number; a: number }[] {
    if (!this.finaleFor || this.finaleScroll) return [];
    const age = t - this.store.tFinished;
    return this.finRows.map((r, i) => {
      const b = r.el.getBoundingClientRect();
      return { m: r.m, x: b.left - 0.5 * this.rem, y: b.top + b.height / 2, a: Math.min(1, Math.max(0, (age - 1.0 - i * 0.11) / 0.5)) };
    });
  }
  /** where the focus leader line should end */
  focusAnchor() {
    const b = this.el.fq.getBoundingClientRect();
    const sq = document.documentElement.classList.contains('square');
    return sq ? { x: b.left + 2 * this.rem, y: b.top - 2.6 * this.rem, on: this.el.right.style.display !== 'none' }
      : { x: b.left - 0.9 * this.rem, y: b.top + 1.1 * this.rem, on: this.el.right.style.display !== 'none' };
  }

  // ------------------------------------------------------------------ director hooks
  caption(html: string | null, opacity = 1, scale = 1, yRem = 0) {
    const c = this.el.caption;
    if (html === null || opacity <= 0.001) { if (c.style.display !== 'none') c.style.display = 'none'; return; }
    if (c.dataset.h !== html) { c.dataset.h = html; c.innerHTML = html; }
    c.style.display = 'block';
    c.style.opacity = String(opacity);
    c.style.transform = `translate3d(0,calc(-50% + ${yRem}rem),0) scale(${scale.toFixed(4)})`;
  }
  /** lower third; `quote` is an optional agent message shown above it */
  lower(html: string | null, opacity = 1, yRem = 0, quote: Msg | null = null) {
    const c = this.el.lower;
    if (html === null || opacity <= 0.001) { if (c.style.display !== 'none') c.style.display = 'none'; return; }
    const sp = c.firstElementChild as HTMLElement;
    if (c.dataset.h !== html) { c.dataset.h = html; sp.innerHTML = html; }
    const q = c.lastElementChild as HTMLElement, qk = quote ? quote.text : '';
    if (c.dataset.q !== qk) {
      c.dataset.q = qk;
      if (quote) {
        const a = PERSONAS[this.store.agents[quote.from].persona], b = PERSONAS[this.store.agents[quote.to].persona];
        q.innerHTML = `<b style="color:${a.css}">${a.short}</b> to <b style="color:${b.css}">${b.short}</b> · ${esc(clip(quote.text, 96))}`;
      }
      q.style.display = quote ? 'block' : 'none';
    }
    c.style.display = 'block';
    c.style.opacity = String(opacity);
    c.style.transform = `translate3d(0,${yRem.toFixed(3)}rem,0)`;
  }
  shade(o: number) { this.el.shade.style.opacity = String(o); }
  /** fade the working HUD (not captions) */
  chrome(o: number) { this.el.chrome.style.opacity = String(o); }
}

function setHtml(el: HTMLElement, h: string) { if (el.dataset.h !== h) { el.dataset.h = h; el.innerHTML = h; } }

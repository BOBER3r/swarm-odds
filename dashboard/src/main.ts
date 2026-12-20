import '@fontsource/martian-mono/400';
import '@fontsource/martian-mono/500';
import '@fontsource/martian-mono/600';
import '@fontsource/martian-mono/700';
import '@fontsource/big-shoulders-display/700';
import '@fontsource/big-shoulders-display/800';
import '@fontsource/big-shoulders-display/900';
import './hud.css';
import * as THREE from 'three';
import { Store } from './store';
import { Stage } from './scene/stage';
import { Field } from './scene/field';
import { Hud } from './hud';
import { Overlay } from './overlay';
import { Player, parseJsonl, connectLive, type LiveStatus } from './sources';
import { generateMockRun } from './mock';
import { Director } from './director';
import { CSS } from './palette';
import type { SwarmEvent } from './protocol';

const q = new URLSearchParams(location.search);
const num = (k: string, d: number) => (q.has(k) && isFinite(+q.get(k)!) ? +q.get(k)! : d);
const CAPTURE = q.get('capture') === '1';
const DIRECTOR = q.get('director') === '1';
const INTERACTIVE = !CAPTURE && !DIRECTOR;
const FPS = num('fps', 60);

declare global {
  interface Window {
    __swarm: {
      ready: Promise<void>; duration: number; fps: number; frame: number;
      step: () => void; seek: (t: number) => void; stats: () => unknown;
    };
  }
}

async function boot() {
  const mono = `'Martian Mono'`;
  await Promise.all([
    ...[400, 500, 600, 700].map((w) => document.fonts.load(`${w} 16px ${mono}`)),
    ...[700, 800, 900].map((w) => document.fonts.load(`${w} 16px 'Big Shoulders Display'`)),
  ]).catch(() => undefined);

  const store = new Store();
  const glCanvas = document.getElementById('gl') as HTMLCanvasElement;
  const stage = new Stage(glCanvas, CAPTURE);
  const field = new Field(store, `${mono}, monospace`);
  stage.scene.add(field.group);
  const hud = new Hud(store, INTERACTIVE);
  const overlay = new Overlay(document.getElementById('overlay') as HTMLCanvasElement, stage, field, hud, store);

  let selected = -1, selectionEpoch = store.epoch;
  const pointer = { x: 0, y: 0, inside: false };
  const hitPos = new THREE.Vector3();
  const hitScreen = { x: 0, y: 0, s: 1 };
  const hitMarket = (x: number, y: number) => {
    let best = -1, bestD = Infinity;
    for (let i = 0; i < store.markets.length; i++) {
      const mv = field.mv[i];
      if (!mv || mv.appear < 0.6 || !stage.project(field.marketPos(i, hitPos), hitScreen)) continue;
      const d = Math.hypot(x - hitScreen.x, y - hitScreen.y);
      const radius = Math.max(12, Math.min(28, 4 * hitScreen.s));
      if (d <= radius && d < bestD) { best = i; bestD = d; }
    }
    return best;
  };
  const selectMarket = (idx: number) => {
    if (!INTERACTIVE || !store.markets[idx]) return;
    selected = idx;
    hud.pin(idx);
  };
  const clearSelection = () => {
    selected = -1;
    hud.unpin();
  };
  hud.onSelect = selectMarket;
  hud.onClear = clearSelection;
  if (INTERACTIVE) {
    glCanvas.addEventListener('pointermove', (e) => {
      pointer.x = e.clientX; pointer.y = e.clientY; pointer.inside = true;
    });
    glCanvas.addEventListener('pointerleave', () => { pointer.inside = false; });
    glCanvas.addEventListener('click', (e) => {
      pointer.x = e.clientX; pointer.y = e.clientY; pointer.inside = true;
      const idx = hitMarket(e.clientX, e.clientY);
      if (idx >= 0) selectMarket(idx); else clearSelection();
    });
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape') clearSelection(); });
  }

  let square = false;
  const resize = () => {
    const w = window.innerWidth, h = window.innerHeight;
    const forced = q.get('layout');
    square = forced ? forced === 'square' : w / h < 1.25;
    document.documentElement.classList.toggle('square', square);
    const dpr = CAPTURE ? 1 : Math.min(2, window.devicePixelRatio || 1);
    stage.resize(w, h, dpr);
    hud.resize(dpr);
    overlay.resize(w, h, dpr);
  };
  resize();
  window.addEventListener('resize', resize);

  // ---------------------------------------------------------------- source
  let player: Player | null = null;
  let director: Director | null = null;
  let events: SwarmEvent[] | null = null;
  const live: LiveStatus = { state: 'connecting' };
  let mockSeed = num('seed', 7);
  const mockRun = () => generateMockRun({ seed: mockSeed, markets: num('markets', 100), agents: num('agents', 5), concurrency: num('concurrency', 9) });
  const mode: 'mock' | 'replay' | 'live' = q.get('mock') === '1' ? 'mock' : q.get('replay') ? 'replay' : 'live';

  if (mode === 'mock') events = mockRun();
  else if (mode === 'replay') {
    const r = await fetch(q.get('replay')!, { cache: 'no-store' });
    events = parseJsonl(await r.text());
    if (!events.length) throw new Error('replay file has no events');
  }
  if (events) {
    player = new Player(events, num('speed', 1));
    if (DIRECTOR) director = new Director(events, player, hud, store);
  } else {
    const def = location.port === '7777' || (location.port !== '5173' && location.port !== '4173' && location.protocol.startsWith('http') && location.hostname !== '')
      ? location.origin : 'http://127.0.0.1:7777';
    connectLive(store, q.get('ws') || def, live);
  }

  // ---------------------------------------------------------------- frame
  let playerT0 = 0;
  let finaleK = 0, zoomK = 0, az = 0.55, hovering = false;
  const zoomTarget = new THREE.Vector3();
  let zoomIdx = -1;
  const tgt = new THREE.Vector3();

  const frame = (t: number, dt: number) => {
    store.now = t; field.t = t;
    if (player) {
      player.advance(t - playerT0, store);
      // free-running mock: start another run a while after the last one ends
      if (mode === 'mock' && !director && player.done && store.tFinished >= 0 && t - store.tFinished > 14) {
        mockSeed++; events = mockRun(); player = new Player(events, num('speed', 1)); playerT0 = t;
      }
    }
    if (selectionEpoch !== store.epoch) { selectionEpoch = store.epoch; clearSelection(); }
    if (selected >= 0 && !store.markets[selected]) clearSelection();
    let shot = { zoom: 0, focus: -1, finaleCard: 0 };
    if (director) shot = director.update(t);
    else {
      if (selected >= 0) shot = { zoom: 1, focus: selected, finaleCard: 0 };
      if (mode === 'live') {
        hud.statusLabel = live.state === 'live' ? (store.run && !store.finished ? 'LIVE' : store.finished ? 'RUN COMPLETE' : 'STANDBY') : live.state === 'connecting' ? 'CONNECTING' : 'OFFLINE · RETRYING';
        hud.statusColor = live.state === 'live' ? CSS.up : live.state === 'connecting' ? '#ffd23f' : CSS.down;
      } else {
        hud.statusLabel = mode === 'mock' ? 'MOCK DATA' : `REPLAY ×${player!.speed.toFixed(1)}`;
        hud.statusColor = '#ffd23f';
      }
    }

    // camera
    const k = (r: number) => 1 - Math.exp(-dt * r);
    finaleK += ((store.finished ? 1 : 0) - finaleK) * k(1.8);
    zoomK = director ? shot.zoom : zoomK + (shot.zoom - zoomK) * k(4.5);
    if (shot.focus >= 0 && field.mv[shot.focus]) { zoomIdx = shot.focus; }
    if (zoomIdx >= 0 && field.mv[zoomIdx]) field.marketPos(zoomIdx, zoomTarget);
    if (!hovering) az += dt * (0.055 - 0.03 * finaleK + 0.05 * zoomK);
    const R = field.discR;
    const fit = stage.fitDist(R, square ? 0.94 : 0.62);
    const rig = stage.rig;
    const baseY = 5 + finaleK * R * 0.12;
    tgt.set(0, baseY, 0).lerp(zoomTarget.clone().setY(2.5), zoomK);
    rig.target.copy(tgt);
    rig.dist = fit * (1 + finaleK * (square ? 0.5 : 0.32)) * (1 - zoomK) + (square ? 150 : 104) * zoomK;
    rig.el = 0.8 - 0.3 * finaleK - 0.14 * zoomK;
    rig.az = az;
    rig.shift = square ? 0 : R * 0.5 * finaleK * (1 - zoomK);
    if (square) rig.target.y -= R * (0.02 + 0.58 * finaleK) * (1 - zoomK);
    stage.applyRig();
    if (INTERACTIVE) {
      const hover = pointer.inside ? hitMarket(pointer.x, pointer.y) : -1;
      hovering = hover >= 0;
      glCanvas.style.cursor = hover >= 0 ? 'pointer' : '';
      hud.hover(hover, pointer.x, pointer.y);
    }

    field.focus = hud.focus;
    field.finale = finaleK;
    field.zoom = zoomK;
    overlay.zoom = zoomK;
    field.update(dt, t, stage.camera, stage.pxWorld);
    stage.final.uniforms.uDim.value = shot.finaleCard * 0.45;
    stage.render();
    hud.update(dt, t);
    overlay.alpha = 1 - shot.finaleCard;
    overlay.draw(t);
  };

  // ---------------------------------------------------------------- clock
  let simT = 0, frameN = 0;
  const cpu: number[] = [];
  if (CAPTURE) {
    const step = () => {
      const dt = 1 / FPS;
      simT = frameN * dt;
      const a = performance.now();
      frame(simT, dt);
      cpu.push(performance.now() - a);
      frameN++;
      window.__swarm.frame = frameN;
    };
    window.__swarm = {
      ready: Promise.resolve(), duration: director?.duration ?? (player ? player.durationMs / 1000 / num('speed', 1) + 6 : 30), fps: FPS, frame: 0, step,
      seek: (t: number) => { while (simT + 1 / FPS < t) step(); },
      stats: () => ({ ...field.counts(), cpuMsAvg: cpu.reduce((x, y) => x + y, 0) / Math.max(1, cpu.length), cpuMsMax: Math.max(0, ...cpu), frames: cpu.length }),
    };
    step();
  } else {
    let last = performance.now();
    let fpsAcc = 0, fpsN = 0, fpsShown = 0;
    const loop = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now; simT += dt;
      const a = performance.now();
      frame(simT, dt);
      cpu.push(performance.now() - a); if (cpu.length > 600) cpu.shift();
      fpsAcc += dt; fpsN++;
      if (fpsAcc > 0.5) { fpsShown = fpsN / fpsAcc; fpsAcc = 0; fpsN = 0; }
      requestAnimationFrame(loop);
    };
    window.__swarm = {
      ready: Promise.resolve(), duration: 0, fps: 0, frame: 0, step: () => undefined, seek: () => undefined,
      stats: () => ({ ...field.counts(), fps: fpsShown, cpuMsAvg: cpu.reduce((x, y) => x + y, 0) / Math.max(1, cpu.length), cpuMsMax: Math.max(0, ...cpu) }),
    };
    requestAnimationFrame(loop);
  }
}

const ready = boot();
ready.catch((e) => {
  console.error(e);
  const hudEl = document.getElementById('hud');
  if (hudEl) hudEl.insertAdjacentHTML('beforeend', `<div style="position:absolute;left:2rem;bottom:2rem;color:#ff3355;font:600 0.9rem monospace">${String(e)}</div>`);
});
(window as unknown as { __swarmReady: Promise<void> }).__swarmReady = ready;

// Where events come from: the live WebSocket (+ /api/state snapshot), or a timed event list
// (the built-in mock, or a recorded runs/<id>.jsonl) played against the scene clock.
import type { SwarmEvent, Snapshot } from './protocol';
import type { Store } from './store';

/** maps scene seconds -> run milliseconds (offset from the first event) */
export type Warp = (sceneT: number) => number;

export class Player {
  private i = 0;
  readonly t0: number;
  readonly durationMs: number;
  warp: Warp;
  /** instantaneous playback speed, for the HUD badge */
  speed = 1;
  private lastRun = 0; private lastScene = 0;
  constructor(public events: SwarmEvent[], speed = 1) {
    this.t0 = events.length ? events[0].ts : 0;
    this.durationMs = events.length ? events[events.length - 1].ts - this.t0 : 0;
    this.warp = (t) => t * 1000 * speed;
    this.speed = speed;
  }
  get done() { return this.i >= this.events.length; }
  advance(sceneT: number, store: Store) {
    const runMs = this.warp(sceneT);
    const dS = sceneT - this.lastScene;
    if (dS > 1e-6) {
      const inst = (runMs - this.lastRun) / 1000 / dS;
      this.speed += (inst - this.speed) * 0.2;
    }
    this.lastRun = runMs; this.lastScene = sceneT;
    const limit = this.t0 + runMs;
    const ev = this.events;
    while (this.i < ev.length && ev[this.i].ts <= limit) store.apply(ev[this.i++]);
  }
}

export function parseJsonl(text: string): SwarmEvent[] {
  const out: SwarmEvent[] = [];
  for (const line of text.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    try {
      const e = JSON.parse(s);
      if (e && typeof e.type === 'string') out.push(e);
    } catch { /* skip a torn line */ }
  }
  // Recorded runs are already ordered; a stable sort keeps same-ms events in file order.
  return out.map((e, i) => [e, i] as const).sort((a, b) => a[0].ts - b[0].ts || a[1] - b[1]).map((x) => x[0]);
}

export interface LiveStatus { state: 'connecting' | 'live' | 'offline' }

/** Live backend: snapshot first, then the event stream, with reconnect. */
export function connectLive(store: Store, base: string, status: LiveStatus) {
  const httpBase = base.replace(/\/$/, '');
  const wsUrl = httpBase.replace(/^http/, 'ws') + '/events';
  let queue: SwarmEvent[] | null = [];
  let closed = false;

  const snapshot = async () => {
    try {
      const r = await fetch(httpBase + '/api/state', { cache: 'no-store' });
      if (r.ok) store.hydrate((await r.json()) as Snapshot);
    } catch { /* backend not up yet */ }
    const q = queue ?? [];
    queue = null;
    for (const e of q) store.apply(e);
  };

  const open = () => {
    if (closed) return;
    status.state = 'connecting';
    const ws = new WebSocket(wsUrl);
    ws.onopen = () => { status.state = 'live'; queue = []; void snapshot(); };
    ws.onmessage = (m) => {
      let e: SwarmEvent;
      try { e = JSON.parse(m.data as string); } catch { return; }
      if (!e || typeof e.type !== 'string') return;
      if (queue) queue.push(e); else store.apply(e);
    };
    ws.onclose = () => { status.state = 'offline'; setTimeout(open, 1200); };
    ws.onerror = () => ws.close();
  };
  open();
  return () => { closed = true; };
}

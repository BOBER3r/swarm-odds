// Video director: turns a recorded (or mock) run into a 26 s cut.
// It only decides pacing, camera and captions. Every number on screen comes from the run's events.
import type { SwarmEvent } from './protocol';
import type { Player } from './sources';
import type { Hud } from './hud';
import type { Store } from './store';
import { int, usdShort, dur, pts } from './fmt';
import { CSS, edgeCss } from './palette';

const smooth = (a: number, b: number, x: number) => { const u = Math.min(1, Math.max(0, (x - a) / (b - a))); return u * u * (3 - 2 * u); };
const win = (x: number, a: number, b: number, fade = 0.3) => smooth(a, a + fade, x) * (1 - smooth(b - fade, b, x));

export interface Shot { zoom: number; focus: number; finaleCard: number }

export class Director {
  /** total video length in seconds */
  duration = 26;
  readonly vHookEnd = 1.7;
  readonly vSpawn = 0.6;
  vR2 = 4.2;
  vCons = 7.8;
  vEnd = 17.5;
  vCard = 22.6;
  focusId = '';
  focusEdge = 0;
  private nMarkets = 100; private nAgents = 500;
  private fin: Extract<SwarmEvent, { type: 'run_finished' }> | undefined;

  constructor(events: SwarmEvent[], private player: Player, private hud: Hud, private store: Store) {
    const t0 = events[0].ts;
    const first = events.find((e) => e.type === 'agent_spawned');
    const fin = events.find((e) => e.type === 'run_finished') as typeof this.fin;
    this.fin = fin;
    const run = events.find((e) => e.type === 'run_started') as Extract<SwarmEvent, { type: 'run_started' }> | undefined;
    const tEnd = (fin?.ts ?? events[events.length - 1].ts) - t0;
    const tSpawn0 = (first?.ts ?? t0) - t0;

    // The market the camera follows: one of the first to start, with the largest gap at consensus,
    // so the close-up ends on a tall pillar.
    const firstSpawn = new Map<string, number>();
    const cons = new Map<string, Extract<SwarmEvent, { type: 'market_consensus' }>>();
    const r2 = new Map<string, number>();
    const agentIds = new Set<string>();
    const marketIds = new Set<string>();
    for (const e of events) {
      if (e.type === 'market_loaded') marketIds.add(e.market_id);
      if (e.type === 'agent_spawned') { agentIds.add(e.agent_id); if (!firstSpawn.has(e.market_id)) firstSpawn.set(e.market_id, e.ts - t0); }
      if (e.type === 'market_consensus') cons.set(e.market_id, e);
      if ((e.type === 'agent_message' || ((e.type === 'agent_delta' || e.type === 'agent_spawned') && e.round >= 2)) && !r2.has(e.market_id)) r2.set(e.market_id, e.ts - t0);
    }
    this.nMarkets = marketIds.size || run?.markets || 100;
    this.nAgents = agentIds.size || this.nMarkets * (run?.agents_per_market ?? 5);
    let best = '', bestScore = -1;
    for (const [id, ts] of firstSpawn) {
      const c = cons.get(id);
      if (!c || ts > tSpawn0 + 900) continue;
      const life = c.ts - t0 - ts;
      // not so long that it eats the run, and preferably not so short that the close-up is slow motion
      const score = Math.abs(c.edge) - (life > (tEnd - tSpawn0) * 0.4 ? 1 : 0) - (life < (this.vCons - this.vSpawn) * 1000 ? 0.02 : 0);
      if (score > bestScore) { bestScore = score; best = id; }
    }
    this.focusId = best;
    hud.finaleScroll = true;
    const fc = cons.get(best);
    const tSpawnF = firstSpawn.get(best) ?? tSpawn0;
    const tConsF = fc ? fc.ts - t0 + 40 : tSpawn0 + (tEnd - tSpawn0) * 0.1;
    this.focusEdge = fc?.edge ?? 0;
    const tR2F = r2.get(best) ?? (tSpawnF + tConsF) / 2;

    // time warp: video seconds -> run ms
    const vA0 = this.vSpawn, vA1 = this.vCons, vB1 = this.vEnd;
    const speedA = (tConsF - tSpawnF) / (vA1 - vA0); // run ms per video s
    const rest = tEnd - tConsF;
    const a = Math.min(1, (speedA * (vB1 - vA1)) / Math.max(1, rest));
    this.vR2 = vA0 + (tR2F - tSpawnF) / speedA;
    player.warp = (v) => {
      if (v <= 0.08) return 0;
      if (v <= vA0) return (tSpawnF * (v - 0.08)) / (vA0 - 0.08);
      if (v <= vA1) return tSpawnF + (v - vA0) * speedA;
      if (v >= vB1) return tEnd + (v - vB1) * 1000;
      const u = (v - vA1) / (vB1 - vA1);
      return tConsF + rest * (a * u + (1 - a) * u * u * u);
    };
  }

  update(t: number): Shot {
    const hud = this.hud, s = this.store;
    const fm = s.market(this.focusId);
    hud.focusLock = fm && t < this.vCons + 1.3 ? fm.idx : -1;

    // speed badge: this is a replay, say so
    const sp = this.player.speed;
    hud.statusLabel = t < this.vEnd ? `REPLAY ×${sp >= 9.5 ? Math.round(sp) : sp.toFixed(1)}` : 'RUN COMPLETE';
    hud.statusColor = CSS.up;

    // chrome fades in under the hook, out for the end card
    const card = smooth(this.vCard, this.vCard + 0.6, t);
    hud.chrome(smooth(0.5, 1.5, t) * (1 - card * 0.86));
    hud.shade(card * 0.4);

    // hook
    const hookO = 1 - smooth(this.vHookEnd - 0.35, this.vHookEnd, t);
    if (t < this.vHookEnd) {
      const slam = 1 + Math.pow(Math.max(0, 1 - t / 0.28), 3) * 0.55;
      hud.caption(`<b>${int(this.nAgents)}</b> AI agents<br>${int(this.nMarkets)} live markets`, hookO, slam * (1 + t * 0.018), 0);
    } else if (t >= this.vCard) {
      const f = this.fin;
      const o = smooth(this.vCard + 0.15, this.vCard + 0.7, t);
      const sc = 1.06 - 0.06 * smooth(this.vCard, this.vCard + 1.2, t) + (t - this.vCard) * 0.006;
      const usd = f ? usdShort(f.total_usd) : usdShort(s.totals.usd);
      const sub = f ? `${int(f.calls)} agent calls · ${dur(f.duration_ms)} · swarm-odds` : 'swarm-odds';
      hud.caption(`${int(this.nMarkets)} markets priced<br>for <b>${usd}</b><small>${sub}</small>`, o, sc, 0);
    } else hud.caption(null);

    // lower thirds
    const r1 = win(t, 2.0, this.vR2 - 0.1);
    const r2 = win(t, this.vR2 + 0.05, this.vCons - 0.05);
    const c3 = win(t, this.vCons + 0.05, this.vCons + 2.3);
    const hy = win(t, this.vCons + 2.6, this.vCons + 5.6);
    const ec = edgeCss(this.focusEdge);
    if (r1 > 0.001) hud.lower('Round 1 · <b>every agent estimates alone</b>', r1, (1 - r1) * 0.8);
    else if (r2 > 0.001) hud.lower('Round 2 · <b>they challenge each other</b>', r2, (1 - r2) * 0.8, fm?.messages[fm.messages.length - 1] ?? null);
    else if (c3 > 0.001) hud.lower(`Median = swarm odds · <b style="color:${ec}">${pts(this.focusEdge)} pts</b> vs market`, c3, (1 - c3) * 0.8);
    else if (hy > 0.001) hud.lower(`Now all <b>${int(this.nMarkets)}</b> markets, in parallel`, hy, (1 - hy) * 0.8);
    else hud.lower(null);

    const zoom = smooth(1.2, 2.5, t) * (1 - smooth(this.vCons + 0.9, this.vCons + 2.3, t));
    return { zoom, focus: fm ? fm.idx : -1, finaleCard: card };
  }
}

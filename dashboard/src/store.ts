import type {
  SwarmEvent, RunStarted, RunFinished, MarketConsensus, Headline, Snapshot, CostTick,
} from './protocol';
import { personaIdx } from './palette';

export const enum MStatus { Loaded = 0, Active = 1, Done = 2 }

export interface Msg { from: number; to: number; kind: string; text: string; t: number }

export interface Market {
  idx: number; id: string; question: string; category: string;
  marketP: number; volume: number; liquidity: number; endDate?: string; image?: string;
  headlines: Headline[];
  status: MStatus; round: number;
  agents: number[];
  messages: Msg[];
  swarmP: number; edge: number; spread: number; verdict: string;
  tLoaded: number; tNews: number; tActive: number; tDone: number;
}

export interface Agent {
  idx: number; id: string; market: number; slot: number; persona: number;
  round: number; thinking: boolean;
  p: number; p1: number; p2: number;
  text: string; rationale: string;
  /** characters waiting to be shed as glyph particles by the scene */
  pending: string;
  tSpawn: number; tEstimate: number;
  instant: boolean;
}

export interface Totals {
  usd: number; calls: number; inFlight: number;
  input: number; cached: number; output: number;
  tokPerSec: number; marketsDone: number; marketsTotal: number;
}

export type Listener = (ev: SwarmEvent, store: Store) => void;

const TEXT_TAIL = 260;

export class Store {
  run: RunStarted | null = null;
  finished: RunFinished | null = null;
  tFinished = -1;
  tRunStart = 0;
  markets: Market[] = [];
  agents: Agent[] = [];
  private mById = new Map<string, number>();
  private aById = new Map<string, number>();
  totals: Totals = blankTotals();
  /** scene clock (seconds); set by the main loop before events are applied */
  now = 0;
  /** true while hydrating from a snapshot: listeners should skip one-shot effects */
  hydrating = false;
  epoch = 0;
  private listeners: Listener[] = [];

  on(l: Listener) { this.listeners.push(l); }

  market(id: string): Market | undefined {
    const i = this.mById.get(id);
    return i === undefined ? undefined : this.markets[i];
  }
  agent(id: string): Agent | undefined {
    const i = this.aById.get(id);
    return i === undefined ? undefined : this.agents[i];
  }

  reset() {
    this.run = null; this.finished = null; this.tFinished = -1;
    this.markets = []; this.agents = [];
    this.mById.clear(); this.aById.clear();
    this.totals = blankTotals();
    this.sawTick = false;
    this.epoch++;
  }

  apply(ev: SwarmEvent) {
    switch (ev.type) {
      case 'run_started': {
        this.reset();
        this.run = ev;
        this.tRunStart = this.now;
        this.totals.marketsTotal = ev.markets;
        break;
      }
      case 'market_loaded': {
        let m = this.market(ev.market_id);
        if (!m) {
          m = {
            idx: this.markets.length, id: ev.market_id, question: ev.question, category: ev.category || 'Other',
            marketP: clamp01(ev.market_p), volume: ev.volume_24h || 0, liquidity: ev.liquidity || 0,
            endDate: ev.end_date ?? undefined, image: ev.image ?? undefined,
            headlines: [], status: MStatus.Loaded, round: 1, agents: [], messages: [],
            swarmP: -1, edge: 0, spread: 0, verdict: '',
            tLoaded: this.now, tNews: -1, tActive: -1, tDone: -1,
          };
          this.mById.set(m.id, m.idx);
          this.markets.push(m);
          if (this.totals.marketsTotal < this.markets.length) this.totals.marketsTotal = this.markets.length;
        } else {
          m.question = ev.question; m.marketP = clamp01(ev.market_p);
        }
        break;
      }
      case 'news_fetched': {
        const m = this.market(ev.market_id);
        if (m) { m.headlines = ev.headlines || []; m.tNews = this.now; }
        break;
      }
      case 'agent_spawned': {
        const a = this.ensureAgent(ev.agent_id, ev.market_id, ev.persona);
        if (!a) break;
        a.round = ev.round || 1; a.thinking = true;
        if (a.round > 1) { a.text = ''; }
        this.touchRound(a);
        break;
      }
      case 'agent_delta': {
        const a = this.ensureAgent(ev.agent_id, ev.market_id);
        if (!a) break;
        if ((ev.round || 1) > a.round) { a.round = ev.round; a.text = ''; }
        a.thinking = true;
        a.text = (a.text + ev.text).slice(-TEXT_TAIL);
        a.pending = (a.pending + ev.text).slice(-48);
        this.touchRound(a);
        break;
      }
      case 'agent_estimate': {
        const a = this.ensureAgent(ev.agent_id, ev.market_id);
        if (!a) break;
        a.round = ev.round || a.round;
        a.thinking = false;
        a.p = clamp01(ev.p);
        if (a.round <= 1) a.p1 = a.p; else a.p2 = a.p;
        a.rationale = ev.rationale || '';
        a.tEstimate = this.now;
        // If no cost_tick stream is present, keep our own tally.
        if (ev.cost_usd && !this.sawTick) { this.totals.usd += ev.cost_usd; this.totals.calls++; }
        this.touchRound(a);
        break;
      }
      case 'agent_message': {
        const m = this.market(ev.market_id);
        const from = this.ensureAgent(ev.from, ev.market_id);
        const to = this.ensureAgent(ev.to, ev.market_id);
        if (!m || !from || !to) break;
        if (from.round < 2) { from.round = 2; from.text = ''; }
        from.thinking = true;
        this.touchRound(from);
        m.messages.push({ from: from.idx, to: to.idx, kind: ev.kind, text: ev.text, t: this.now });
        if (m.messages.length > 8) m.messages.shift();
        break;
      }
      case 'market_consensus': {
        const m = this.market(ev.market_id);
        if (!m) break;
        this.setConsensus(m, ev);
        if (!this.sawTick) this.totals.marketsDone++;
        break;
      }
      case 'cost_tick': {
        this.sawTick = true;
        this.setTotals(ev);
        break;
      }
      case 'run_finished': {
        this.finished = ev;
        this.tFinished = this.now;
        const t = this.totals;
        t.usd = ev.total_usd; t.calls = ev.calls; t.inFlight = 0; t.tokPerSec = 0;
        if (ev.tokens) { t.input = ev.tokens.input; t.cached = ev.tokens.cached; t.output = ev.tokens.output; }
        t.marketsDone = this.markets.filter((m) => m.status === MStatus.Done).length || t.marketsDone;
        for (const a of this.agents) a.thinking = false;
        break;
      }
    }
    for (const l of this.listeners) l(ev, this);
  }

  private sawTick = false;

  private setTotals(ev: CostTick) {
    const t = this.totals;
    t.usd = ev.total_usd; t.calls = ev.calls; t.inFlight = ev.calls_in_flight;
    if (ev.tokens) { t.input = ev.tokens.input; t.cached = ev.tokens.cached; t.output = ev.tokens.output; }
    t.tokPerSec = ev.tokens_per_sec;
    t.marketsDone = ev.markets_done;
    if (ev.markets_total) t.marketsTotal = ev.markets_total;
  }

  private setConsensus(m: Market, ev: MarketConsensus) {
    m.status = MStatus.Done; m.tDone = this.now;
    m.swarmP = clamp01(ev.swarm_p);
    if (typeof ev.market_p === 'number') m.marketP = clamp01(ev.market_p);
    m.edge = typeof ev.edge === 'number' ? ev.edge : m.swarmP - m.marketP;
    m.spread = ev.spread || 0;
    m.verdict = ev.verdict || (m.edge > 0.03 ? 'YES_UNDERPRICED' : m.edge < -0.03 ? 'NO_UNDERPRICED' : 'FAIR');
    for (const ai of m.agents) this.agents[ai].thinking = false;
  }

  private touchRound(a: Agent) {
    const m = this.markets[a.market];
    if (m.status === MStatus.Loaded) { m.status = MStatus.Active; m.tActive = this.now; }
    if (a.round > m.round) m.round = a.round;
  }

  private ensureAgent(id: string, marketId: string, persona?: string): Agent | undefined {
    let a = this.agent(id);
    if (a) {
      if (persona) a.persona = personaIdx(persona);
      return a;
    }
    const m = this.market(marketId);
    if (!m) return undefined;
    a = {
      idx: this.agents.length, id, market: m.idx, slot: m.agents.length,
      persona: persona ? personaIdx(persona) : m.agents.length % 7,
      round: 1, thinking: true, p: -1, p1: -1, p2: -1, text: '', rationale: '', pending: '',
      tSpawn: this.now, tEstimate: -1, instant: this.hydrating,
    };
    this.aById.set(id, a.idx);
    this.agents.push(a);
    m.agents.push(a.idx);
    return a;
  }

  /** Catch up from GET /api/state. */
  hydrate(s: Snapshot) {
    if (!s || !s.run) return;
    this.hydrating = true;
    try {
      this.apply(s.run);
      for (const m of s.markets || []) {
        this.apply({ ...m, type: 'market_loaded' });
        if (m.headlines) {
          this.apply({ type: 'news_fetched', ts: m.ts, run_id: m.run_id, market_id: m.market_id, source: 'snapshot', headlines: m.headlines });
        }
      }
      for (const a of s.agents || []) {
        if (!a.agent_id || !a.market_id) continue;
        const base = { ts: a.ts ?? 0, run_id: a.run_id ?? '', market_id: a.market_id, agent_id: a.agent_id, round: a.round ?? 1 };
        // Snapshot agents are agent_spawned merged with the latest agent_estimate.
        this.apply({ ...base, type: 'agent_spawned', persona: a.persona ?? '', model: a.model ?? '', round: 1 });
        if (typeof a.p === 'number') {
          this.apply({ ...base, type: 'agent_estimate', p: a.p, confidence: a.confidence ?? 0.5, rationale: a.rationale ?? '' });
        }
      }
      for (const m of s.markets || []) if (m.consensus) this.apply({ ...m.consensus, type: 'market_consensus' });
      if (s.cost) this.apply(s.cost);
      if (s.finished) this.apply(s.finished);
    } finally {
      this.hydrating = false;
    }
  }
}

function blankTotals(): Totals {
  return { usd: 0, calls: 0, inFlight: 0, input: 0, cached: 0, output: 0, tokPerSec: 0, marketsDone: 0, marketsTotal: 0 };
}
export const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

// Event protocol v1, exactly as in swarm/docs/EVENTS.md. Unknown fields are ignored.

export interface Base { type: string; ts: number; run_id: string }

export interface RunStarted extends Base {
  type: 'run_started';
  mode: 'scan' | 'mcp' | 'backtest' | 'replay' | string;
  markets: number; agents_per_market: number; rounds: number;
  models: string[];
  pricing: { input_per_m: number; cached_input_per_m: number; output_per_m: number };
}
export interface MarketLoaded extends Base {
  type: 'market_loaded';
  market_id: string; question: string; category: string;
  market_p: number; volume_24h: number; liquidity: number;
  end_date?: string | null; url?: string; image?: string | null;
}
export interface Headline { title: string; domain: string; url?: string; seen?: string }
export interface NewsFetched extends Base {
  type: 'news_fetched'; market_id: string; source: string; headlines: Headline[];
}
export interface AgentSpawned extends Base {
  type: 'agent_spawned'; market_id: string; agent_id: string; round: number;
  persona: string; model: string;
}
export interface AgentDelta extends Base {
  type: 'agent_delta'; market_id: string; agent_id: string; round: number; text: string;
}
export interface Usage { input: number; cached: number; output: number }
export interface AgentEstimate extends Base {
  type: 'agent_estimate'; market_id: string; agent_id: string; round: number;
  p: number; confidence: number; rationale: string;
  usage?: Usage; cost_usd?: number; latency_ms?: number;
}
export interface AgentMessage extends Base {
  type: 'agent_message'; market_id: string; from: string; to: string;
  kind: 'challenge' | 'question' | 'agree' | string; text: string;
}
export type Verdict = 'YES_UNDERPRICED' | 'NO_UNDERPRICED' | 'FAIR';
export interface MarketConsensus extends Base {
  type: 'market_consensus'; market_id: string;
  swarm_p: number; swarm_p_mean_logodds?: number; market_p: number;
  edge: number; spread: number; estimates: number[];
  verdict: Verdict | string; cost_usd?: number;
}
export interface CostTick extends Base {
  type: 'cost_tick';
  total_usd: number; calls: number; calls_in_flight: number;
  tokens: Usage; tokens_per_sec: number;
  markets_done: number; markets_total: number;
}
export interface MispricedRow {
  market_id: string; question: string; market_p: number; swarm_p: number; edge: number; spread: number;
}
export interface RunFinished extends Base {
  type: 'run_finished';
  duration_ms: number; total_usd: number; calls: number; tokens: Usage;
  mispriced: MispricedRow[];
}

export type SwarmEvent =
  | RunStarted | MarketLoaded | NewsFetched | AgentSpawned | AgentDelta
  | AgentEstimate | AgentMessage | MarketConsensus | CostTick | RunFinished;

/** Shape of GET /api/state (see crates/swarm-core/src/events.rs State::snapshot). */
export interface Snapshot {
  run: RunStarted | null;
  markets: (MarketLoaded & { headlines?: Headline[]; consensus?: MarketConsensus })[];
  agents: (Partial<AgentSpawned> & Partial<AgentEstimate>)[];
  cost: CostTick | null;
  finished?: RunFinished | null;
}

# swarm-odds live event protocol (v1)

The Rust backend (`swarm` binary) runs a local HTTP server, default `http://127.0.0.1:7777`.
It runs while `swarm mcp` (the MCP server), `swarm scan` or `swarm replay` is running.

| Endpoint | What |
|---|---|
| `GET /events` | WebSocket. One JSON object per text frame, in order. |
| `GET /api/state` | JSON snapshot: `{ "run": RunStarted \| null, "markets": [...], "agents": [...], "cost": CostTick }`, so a page opened mid-run can catch up. |
| `GET /` | Serves the built dashboard from `dashboard/dist`. |

Every event has `type`, `ts` (unix ms) and `run_id` (string). Probabilities are `0..1` and always mean P(YES).
Money is USD as a float. IDs are strings.

## Flow of one run

```
run_started
  market_loaded          × M  (markets arrive within the first ~2 s)
  news_fetched           × M
  for each market (markets are processed in parallel, ~10-30 at once):
    agent_spawned        × N  (round 1: independent estimates)
    agent_delta          ×many (throttled stream of what the agent is writing, ~every 150 ms per agent)
    agent_estimate       × N  (round 1)
    agent_message        × N  (round 2: each agent challenges or questions one peer, Delphi-style)
    agent_estimate       × N  (round 2: revised estimates, round = 2)
    market_consensus     × 1
  cost_tick              (every ~250 ms during the run, plus after every call)
run_finished
```

## Event types

```jsonc
// Start of a scan / backtest / an MCP estimate_probability call
{ "type": "run_started", "ts": 0, "run_id": "r_8f2c",
  "mode": "scan",                       // "scan" | "mcp" | "backtest" | "replay"
  "markets": 100, "agents_per_market": 5, "rounds": 2,
  "models": ["deepseek-v4.1-flash-1214-uncensored"],
  "pricing": { "input_per_m": 0.0938, "cached_input_per_m": 0.003, "output_per_m": 0.375 } }

{ "type": "market_loaded", "ts": 0, "run_id": "r_8f2c",
  "market_id": "516710",
  "question": "Will the Fed cut rates in January 2027?",
  "category": "Economy",                // best-effort tag, may be "Other"
  "market_p": 0.23,                     // current Polymarket YES price
  "volume_24h": 1834221.5, "liquidity": 402113.0,
  "end_date": "2027-01-28T00:00:00Z",
  "url": "https://polymarket.com/event/fed-decision-in-january",
  "image": "https://polymarket-upload.s3...png" }

{ "type": "news_fetched", "ts": 0, "run_id": "r_8f2c", "market_id": "516710",
  "source": "google_news",              // "google_news" (default) | "gdelt" | "damcrawler"
  "headlines": [ { "title": "...", "domain": "Reuters", "url": "...", "seen": "2026-12-19T10:00:00Z", "snippet": "optional, damcrawler only" } ] }

// An agent is a persona running on a model. agent_id is unique within the run.
{ "type": "agent_spawned", "ts": 0, "run_id": "r_8f2c", "market_id": "516710",
  "agent_id": "516710:a3", "round": 1,
  "persona": "contrarian",              // see persona list below
  "model": "deepseek-v4.1-flash-1214-uncensored" }

// Throttled text deltas, for "thinking" effects. Concatenate per agent_id+round.
{ "type": "agent_delta", "ts": 0, "run_id": "r_8f2c", "market_id": "516710",
  "agent_id": "516710:a3", "round": 1, "text": "Base rate for a January cut after a hold is " }

{ "type": "agent_estimate", "ts": 0, "run_id": "r_8f2c", "market_id": "516710",
  "agent_id": "516710:a3", "round": 1,
  "p": 0.31, "confidence": 0.6,         // confidence 0..1, self-reported
  "rationale": "Futures imply ~27%; two dovish speeches this week.",   // <= 200 chars
  "usage": { "input": 3120, "cached": 2944, "output": 142 },
  "cost_usd": 0.0000742, "latency_ms": 2310 }

// Round 2: agents talk to each other. `to` is another agent_id in the same market.
{ "type": "agent_message", "ts": 0, "run_id": "r_8f2c", "market_id": "516710",
  "from": "516710:a3", "to": "516710:a1",
  "kind": "challenge",                  // "challenge" | "question" | "agree"
  "text": "You ignore the December dot plot. Why 40%?" }

{ "type": "market_consensus", "ts": 0, "run_id": "r_8f2c", "market_id": "516710",
  "swarm_p": 0.29,                      // median of round-2 estimates
  "swarm_p_mean_logodds": 0.30,         // extremized log-odds mean (secondary)
  "blind_p": 0.27,                      // median of round-1 (blind, pre-price) estimates
  "market_p": 0.23,
  "edge": 0.06,                         // swarm_p - market_p
  "spread": 0.05,                       // IQR of agent estimates (low = agents agree)
  "estimates": [0.27, 0.29, 0.31, 0.29, 0.33],
  "verdict": "YES_UNDERPRICED",         // "YES_UNDERPRICED" | "NO_UNDERPRICED" | "FAIR"
  "cost_usd": 0.00061 }                 // total cost of this market

{ "type": "cost_tick", "ts": 0, "run_id": "r_8f2c",
  "total_usd": 0.0412, "calls": 734, "calls_in_flight": 23,
  "tokens": { "input": 2110000, "cached": 1830000, "output": 96000 },
  "tokens_per_sec": 1180,               // aggregate output tok/s over the last 2 s
  "markets_done": 61, "markets_total": 100 }

{ "type": "run_finished", "ts": 0, "run_id": "r_8f2c",
  "duration_ms": 184000, "total_usd": 0.071, "calls": 1000,
  "tokens": { "input": 3400000, "cached": 2900000, "output": 160000 },
  "mispriced": [ { "market_id": "516710", "question": "...", "market_p": 0.23, "swarm_p": 0.29, "edge": 0.06, "spread": 0.05 } ] }
```

### Personas (stable ids, use for color / icon)

| id | label | what it does |
|---|---|---|
| `base_rate` | Base-Rate Statistician | Starts from historical frequencies |
| `news_hound` | News Hound | Weighs the fetched headlines most |
| `contrarian` | Contrarian | Looks for reasons the crowd is wrong |
| `quant` | Market Quant | Reads price, volume, liquidity, time to close |
| `domain` | Domain Expert | Reasons from the topic's mechanics |
| `skeptic` | Resolution Lawyer | Reads the resolution rules for traps |
| `superforecaster` | Superforecaster | Fermi decomposition, careful calibration |

Agents per market defaults to 5 (the first 5 personas); up to 7.

### Notes for the dashboard

- Expect bursts: 100 markets × 5 agents × 2 rounds = 1,000 estimates in about 2-4 minutes, with 20-60 calls in flight.
- `swarm replay runs/<file>.jsonl --speed 2` re-emits a recorded real run on the same WebSocket, so the video can be recorded from a real run without spending money. Recorded runs are JSONL files of exactly these events.
- Unknown fields may be added later; ignore them.

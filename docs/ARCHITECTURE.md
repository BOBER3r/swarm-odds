# Architecture

Two crates in one Cargo workspace. `swarm-core` (package `swarm-odds-core`, imported as `swarm_core`) is the library: data sources, the LLM client, the swarm, scoring and the event bus. `swarm` (package `swarm-odds`, binary `swarm`) is the CLI, the MCP server and the dashboard server.

## Crate layout

```
crates/
  swarm-core/src/
    polymarket.rs   Gamma API (open + resolved markets), data API (price at a time), filters, topic tags
    news.rs         Google News RSS, GDELT, damcrawler; `before:` cutoff for backtests
    llm.rs          streaming client for any OpenAI-compatible /chat/completions; semaphore, retries, budget check
    persona.rs      the 7 forecaster personas and their letters (A-G)
    swarm.rs        prompts, round 1 (blind), round 2 (debate), output parsing, consensus per market
    aggregate.rs    median, IQR, extremized log-odds mean, verdict, Brier, log loss
    cost.rs         Pricing, Usage, CostMeter (running totals, budget, live tokens/s)
    events.rs       Event enum, EventBus (broadcast + JSONL recorder + snapshot for late joiners)
  swarm/src/
    main.rs         clap CLI, builds the App, dispatches subcommands, `report`
    run.rs          App: scan and backtest runs, per-run summary, backtest scoring
    server.rs       axum: WebSocket /events, GET /api/state, static dashboard
    mcp.rs          rmcp stdio server: get_markets, get_news, estimate_probability, scan_markets, get_cost
    replay.rs       re-emits a recorded JSONL run with its original timing
```

The dashboard (`dashboard/`, Vite + TypeScript) only reads the event stream. It has no other contact with the backend. The event format is in [EVENTS.md](EVENTS.md).

The built dashboard is compiled into the binary with `rust-embed`, from `crates/swarm/ui` (a copy of `dashboard/dist` made by `scripts/sync-ui.sh`, committed so it ships in the published crate; rerun the script after changing the dashboard), so release binaries and the Claude Code plugin serve the real UI with no files on disk. When a `dashboard/dist` folder exists on disk (a dev checkout, or `--dashboard-dir`), it is served instead, so dashboard changes show up without a Rust rebuild. Release binaries are built by `.github/workflows/release.yml`, which runs `scripts/sync-ui.sh` first.

## Data flow

```mermaid
flowchart TD
    CLI["swarm scan / backtest"] --> APP["run::App::execute"]
    MCP["MCP tool call"] --> APP
    MCP --> EST
    APP -->|"open_markets / resolved_markets + price_at"| PM["polymarket.rs"]
    APP -->|"buffer_unordered(market_concurrency)"| MKT["one market"]
    MKT --> NEWS["news.rs: headlines"]
    NEWS --> EST["Swarm::estimate"]
    EST --> LLM["LlmClient::chat_stream<br/>global semaphore, budget check, retries"]
    LLM --> METER["CostMeter"]
    EST --> AGG["aggregate.rs: median, IQR, verdict"]
    EST -. "Event" .-> BUS["EventBus"]
    APP -. "cost_tick every 250 ms" .-> BUS
    BUS --> WS["broadcast → WebSocket /events"]
    BUS --> SNAP["snapshot → GET /api/state"]
    BUS --> JSONL["runs/RUN_ID.jsonl"]
    APP --> SUM["runs/RUN_ID.summary.json"]
```

A scan:

1. `Polymarket::open_markets` pages Gamma by 24h volume (100 per page, up to 20 pages) and keeps markets that are binary Yes/No, not a sports game, not an "Up or Down" market, priced between 3% and 97%, with at least $5k liquidity, at least 24h to close, and at most 2 per event. It stops at the requested count.
2. `run_started` and one `market_loaded` per market go out right away, so the dashboard can lay out the grid.
3. Markets are processed with `buffer_unordered`. For each market: fetch headlines (a failed fetch gives an empty list and a warning), emit `news_fetched`, run `Swarm::estimate`.
4. `Swarm::estimate` runs round 1 and round 2 (below), computes the consensus and emits `market_consensus`.
5. At the end: a final `cost_tick`, `run_finished`, close the JSONL recorder, sort rows by |edge|, write the summary.

A backtest differs only in how markets are prepared. `resolved_markets` pulls closed markets with a clean 1/0 result whose `closedTime` falls in the window. For each one, `price_at` asks the data API for the YES price at `closedTime − lead_days` (8 lookups at a time), keeps markets priced between 3% and 97% at that point, sets the agents' "today" to the cutoff, and restricts news to before that date. `score` then computes Brier and log loss for the market price, the blind median, the debate median and the log-odds mean, plus a paper P&L of $1 per flagged market at the cutoff price.

MCP `estimate_probability` calls `Swarm::estimate` directly for one market. It emits the same events but is not recorded to JSONL. `scan_markets` goes through `App::scan` and is recorded like a CLI scan.

## The two rounds

Round 1 is blind. The agent sees the market context and its persona, but not the price or any peer. It returns:

```
REASONING: 2-4 short sentences.
JSON: {"p": ..., "confidence": ..., "rationale": "..."}
```

Round 2 adds the round-1 results (each agent's letter, persona, p and rationale) and the current price, volume and liquidity. The JSON gains `to` (a peer's letter), `kind` (`challenge` | `question` | `agree`) and `message`.

Parsing takes the object after the last `JSON:`. If it is malformed, it salvages a bare `"p": 0.42`. Probabilities are clamped to 0.01-0.99. A missing or invalid `to` (itself, or a letter out of range) falls back to the next agent. An unknown `kind` becomes `challenge`. An answer with no probability counts as a failed agent.

A market needs at least 2 round-1 answers, or it fails. The consensus uses round 2 if at least 2 agents answered it, otherwise round 1. `blind_p` is always the round-1 median.

## Concurrency model

There are three levels.

- **Calls in flight: one global semaphore.** `LlmClient` holds a `tokio::sync::Semaphore` sized by `--concurrency` (default 64). Every call takes a permit for its whole life, retries included. This is the only limit on load against the provider, whatever the number of markets.
- **Markets at once: `buffer_unordered`.** `--market-concurrency` defaults to `concurrency / agents`, 12 at the defaults. That is enough markets to keep the semaphore busy without starting far more markets than can be served. MCP `scan_markets` uses `max(64 / agents, 2)`.
- **Agents within a market: warm, then fan out.** In each round, the first agent runs alone. When it finishes, its prompt prefix is in the provider's cache, and the other agents of that round start together (`join_all`). Round 2 starts only after round 1 has finished, since it needs every round-1 answer.

The warm-up step costs one call's latency per round per market. Because many markets run at once, that latency largely overlaps with other markets' fan-outs. `SwarmConfig::warm_cache` turns it off.

Measured on the recorded runs: the 64 permits were never all in use. Calls in flight averaged 29 and peaked at 48 in the 100-market run (5 agents, 12 markets at a time), and averaged 30 and peaked at 54 in the 299-market run (7 agents, 9 markets at a time). The averages leave out the first and last 20 s of each run. Output held a median of about 3,000 tokens/s in the first run and 2,700 in the second.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/throughput-dark.svg">
  <img alt="Output tokens per second and LLM calls in flight during the 299-market run, sampled every 250 ms over 307 seconds. Peak 4,592 tokens per second and 54 calls in flight." src="assets/throughput-light.svg" width="860">
</picture>

The charts in `docs/assets/` are drawn from `runs/` by [`assets/charts/make_charts.py`](assets/charts/make_charts.py).

Token deltas stream to the bus at most every 150 ms per agent, so a 64-wide fan-out does not flood the WebSocket. The broadcast channel holds 8,192 events. A slow dashboard client that falls behind skips events (`Lagged`) and does not block the run.

## Budget guard

`CostMeter` keeps the running USD total for the process. `--budget-usd` (default $2, env `SWARM_BUDGET_USD`) sets the cap.

- The check runs in `chat_stream` after the semaphore permit is taken and before the request is sent. Once the total reaches the budget, every new call fails at once with `BudgetExceeded`. It is never retried.
- Calls already in flight finish and are counted. The overshoot is bounded by at most `concurrency` calls. At the 100-market run's average of about $0.0001 per call, 64 calls is well under a cent.
- The budget is per process. For `swarm mcp` it covers every tool call over the server's lifetime. `get_cost` reports the total and the cap.
- When the budget stops a run midway, the affected markets fail and the run still writes its summary with what finished.

## Retry policy

LLM calls (`llm.rs`):

- Up to 4 attempts. Waits of 0.5 s, 1 s and 2 s between them.
- Retried: HTTP 429, HTTP 5xx, and connection, timeout and stream-read errors.
- Not retried: other 4xx, `BudgetExceeded`, and any failure after text has started streaming. The last rule means a delta is never delivered to the dashboard twice.
- A request times out after 180 s.
- A stream that ends without a `usage` block is an error. Cost is never guessed.

Polymarket requests: up to 3 attempts on 429 or connection errors, with 0.5 s, 1 s, 2 s waits. Other HTTP errors are returned at once. Gamma rejects offsets past about 2,000 with a 422. After the first page, an error stops pagination and keeps what was fetched.

News: 15 s timeout (60 s for damcrawler), no retry. A failure means no headlines for that market, not a failed market.

## Prompt cache layout

Each agent call is two messages: a fixed system prompt and one user message. The user message puts everything the agents of a market share first, and the persona last:

```
system:  SYSTEM (identical for every call in every run)
user:    Today is 2026-12-20.                              ┐
         MARKET / CLOSES / RESOLUTION RULES (≤1,500 chars) │ market_context:
         RECENT HEADLINES (newest first, untrusted)        │ same for every agent
           - [date] title — domain: snippet                ┘ of this market
         [round 2 only]                                    ┐
         ROUND 1 RESULTS (all agents, p + rationale)       │ same for every agent
         CURRENT MARKET PRICE, volume, liquidity           ┘ in round 2
         ---
         You are Forecaster C, the Contrarian. Method: ...    differs per agent
         Round N instructions + output format
```

- Round 2's prefix starts with round 1's prefix, so round-2 calls can reuse what round 1 cached.
- The headline list is truncated (titles to 160 chars, snippets to 220) and the rules to 1,500 chars, so one long description cannot blow up every call.
- Every call for a market sends `prompt_cache_key = "<run_id>:<market_id>"`. Without it, calls with a shared prefix and different tails were spread over cache replicas and hit about half the time. With it, a direct test hit 7 of 7, and a smoke run went from 37% to 74% cached input.
- The warm-then-fan-out order (above) makes sure the prefix is cached before the other agents ask for it.

Cost per call is `uncached_input × input_price + cached × cached_price + output × output_price`, from the provider's own `usage`. Cached tokens are read from `prompt_tokens_details.cached_tokens` or `prompt_cache_hit_tokens`, whichever is larger. The summary's `usd_without_cache` prices the same tokens with zero cached.

The live tokens/s number (and `peak_output_tps` in the summary) is an estimate: it counts streamed bytes / 4 over a 2 s window. Billed token counts come only from `usage`.

## Recording and replay

`EventBus::publish_value` does three things with each event: folds it into the snapshot served at `/api/state`, appends it to the open JSONL file, and broadcasts it to WebSocket clients. Every event carries `type`, `ts` and `run_id`.

`swarm replay` reads a JSONL file and publishes the events again on a fresh bus. It sleeps the original gap between events divided by `--speed`, capped at `--max-gap-ms`, and rewrites `ts` to now. The dashboard cannot tell a replay from a live run, which is how the demo video is filmed without spending tokens.

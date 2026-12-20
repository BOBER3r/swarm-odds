# swarm-odds

A swarm of cheap LLM agents prices live Polymarket markets in parallel. MCP server plus CLI, in Rust.

[![CI](https://github.com/BOBER3r/swarm-odds/actions/workflows/ci.yml/badge.svg)](https://github.com/BOBER3r/swarm-odds/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Rust](https://img.shields.io/badge/rust-1.95-orange.svg)](rust-toolchain.toml)

[![swarm-odds dashboard: 500 agents pricing 100 live markets, then the run total of $0.096](docs/assets/hero.gif)](https://github.com/BOBER3r/swarm-odds/releases/tag/v0.1.0)

A replay of the recorded 100-market run on the local dashboard, sped up. The full videos (1920x1080 and 1080x1080) are attached to the [v0.1.0 release](https://github.com/BOBER3r/swarm-odds/releases/tag/v0.1.0).

| 100 live markets | 1,000 LLM calls | 69 seconds | $0.0956 |
|:---:|:---:|:---:|:---:|
| 5 agents × 2 rounds each | 68% of input tokens read from the prompt cache | 868 calls a minute | $0.00096 a market, from the provider's own token counts |

Each market gets five forecaster personas. First they estimate blind, without the price. Then they see the crowd price and each other's reasoning, write one message to a peer, and revise. The median is the swarm's probability. Every token is counted and every run is recorded, so you can replay it on the local dashboard without spending anything.

It is a research toy. In the one backtest we ran it tied the market and did not beat it. See [Honest limits](#honest-limits).

[Why this matters](#why-this-matters) · [Why it's needed](#why-its-needed) · [The technology](#the-technology) · [Results](#results) · [Honest limits](#honest-limits) · [Install](#install) · [Quick start](#quick-start) · [MCP setup](#use-as-an-mcp-server) · [CLI reference](#cli-reference)

## Why this matters

Averaging many independent guesses is an old trick. In 1907 Francis Galton reported that the median of 787 guesses at a country fair landed within 1% of an ox's weight ([Galton, 1907](https://doi.org/10.1038/075450a0)). Forecasting tournaments work the same way, and they need a lot of people: the human benchmark in one recent study was 925 forecasters over three months ([Schoenegger et al., 2024](https://doi.org/10.1126/sciadv.adp1528)).

That study also found that a crowd of twelve LLMs, simply aggregated, was statistically indistinguishable from the human crowd on 31 binary questions, while earlier work had single models trailing it. A retrieval-augmented LLM system has come close to the aggregate of competitive human forecasters ([Halawi et al., 2024](https://arxiv.org/abs/2402.18563)). The gap is still open: on ForecastBench, expert forecasters beat the best LLM tested ([Karger et al., 2024](https://arxiv.org/abs/2409.19839)).

The new part is the price of running an ensemble. These are the measured costs of the recorded runs:

| Unit | Calls | Cost |
|---|---:|---:|
| One agent call (about 934 input tokens, 638 of them cached, 176 output) | 1 | $0.0000956 |
| One market: 5 agents, blind round plus debate round | 10 | $0.00096 |
| 100 markets, 5 agents | 1,000 | $0.0956 |
| 299 markets, 7 agents | 4,200 | $0.4017 |

Two things make it that cheap. The model is priced at $0.0938 per million input tokens and $0.375 per million output tokens. And the agents on one market share most of their prompt, so 68% of the input was read from the provider's prompt cache at $0.003 per million, about 31 times less than uncached input.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/cost-split-dark.svg">
  <img alt="Cost split of the 100-market run: $0.0660 output, $0.0277 uncached input, $0.0019 cached input, $0.0956 in total. The same tokens without the cache would cost $0.1536." src="docs/assets/cost-split-light.svg" width="860">
</picture>

At a tenth of a cent per market, rerunning a forecasting method on a few hundred markets after every prompt change costs less than a dollar. The three recorded runs here (444 markets, 5,646 calls) cost $0.54 together.

## Why it's needed

- **Testing forecasting methods.** Personas, the number of rounds, the aggregation rule and the news source are all flags or small pieces of code. Change one, rerun on the same kind of markets, and compare the summaries.
- **Calibration studies.** `swarm backtest` prices markets that have already resolved, as they stood N days before resolution and with news cut off at that date, then scores the swarm and the market price with Brier score and log loss.
- **A second opinion on one market.** `estimate_probability` over MCP returns the swarm's number together with every agent's estimate, its one-line rationale, and the messages the agents wrote to each other. You can read why it disagrees with the price and judge the reasoning yourself.
- **Knowing what an experiment cost.** Cost comes from the provider's `usage` block on every call, a budget cap stops the process, and each run writes a summary with tokens, cache hit rate and dollars.

It is not a trading signal. The [results](#results) say why.

## The technology

### An async swarm with three levels of concurrency

The backend is two Rust crates on tokio. Load on the provider is bounded in one place, and the rest is arranged to keep that bound busy.

- **Calls in flight.** `LlmClient` holds one `tokio::sync::Semaphore` (`--concurrency`, default 64). Every call takes a permit for its whole life, retries included.
- **Markets at once.** Markets are processed with `buffer_unordered`. The default width is `concurrency / agents`, 12 markets with 5 agents.
- **Agents within a market.** In each round the first agent runs alone. When it finishes, the shared prompt prefix is in the provider's cache, and the other agents of that round start together with `join_all`.

Throughput comes from width, not from one fast stream. The provider advertises 812 tokens a second; we measured about 110 on a single stream, 13.5 s to the first token on a cold call, and about 1,000 tokens a second combined across 10 streams. With the swarm running, the 299-market run held a median of about 2,700 output tokens a second and peaked at 4,592.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/throughput-dark.svg">
  <img alt="Output tokens per second and LLM calls in flight during the 299-market run, sampled every 250 ms over 307 seconds. Peak 4,592 tokens per second and 54 calls in flight." src="docs/assets/throughput-light.svg" width="860">
</picture>

Calls in flight averaged 30 and peaked at 54, so the 64-permit semaphore was never the limit in this run. The limits were the width over markets (9 at a time with 7 agents) and the single warm-up call that opens each round of each market.

### Prompt layout for prefix caching

Provider-side prompt caches match on the prefix. Each call is a fixed system prompt and one user message, with everything the agents of a market share placed first and the persona last:

```
system:  SYSTEM (identical for every call in every run)
user:    Today is 2026-12-20.                              ┐
         MARKET / CLOSES / RESOLUTION RULES                │ same for every agent
         RECENT HEADLINES (newest first, untrusted)        ┘ of this market
         [round 2 only]                                    ┐
         ROUND 1 RESULTS (all agents, p + rationale)       │ same for every agent
         CURRENT MARKET PRICE, volume, liquidity           ┘ in round 2
         ---
         You are Forecaster C, the Contrarian. Method: ...    differs per agent
         Round N instructions + output format
```

Round 2's prefix starts with round 1's prefix, so round-2 calls reuse what round 1 cached.

### The `prompt_cache_key` routing finding

The layout alone was not enough. Calls that shared a prefix but had different tails were spread over cache replicas, and only about half of them hit. Sending `prompt_cache_key` (one key per market, `<run_id>:<market_id>`) pins a market's calls to the same cache. A direct test then hit 7 times out of 7, and the cached share of input in a smoke run went from 37% to 74%.

In the recorded runs, 68% to 72% of input tokens were cached. The 100-market run cost $0.0956 where the same tokens with no cache would have cost $0.1536, and the 299-market run cost $0.4017 where they would have cost $0.6672. Details are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#prompt-cache-layout).

### Two rounds, Delphi style

```mermaid
flowchart LR
    G["Polymarket Gamma API<br/>open markets"] --> F["filter<br/>binary, no sports, 3-97%,<br/>≥$5k liquidity, ≥24h"]
    F --> N["news per market<br/>Google News RSS / GDELT / damcrawler"]
    N --> R1A["Round 1, agent A alone<br/>(warms the prompt cache)"]
    R1A --> R1["Round 1, agents B-E<br/>blind: no price, no peers"]
    R1 --> R2A["Round 2, agent A alone"]
    R2A --> R2["Round 2, agents B-E<br/>see price + peers,<br/>message one peer, revise"]
    R2 --> AGG["median → swarm p<br/>IQR → spread<br/>edge = swarm − price"]
    AGG --> V{"|edge| ≥ 5pp<br/>and IQR ≤ 15pp?"}
    V -->|yes| M["flag: YES or NO underpriced"]
    V -->|no| FAIR["fair"]
    R1 -. events .-> BUS["event bus"]
    R2 -. events .-> BUS
    BUS --> WS["WebSocket :7777<br/>dashboard"]
    BUS --> J["runs/RUN_ID.jsonl<br/>swarm replay"]
```

The Delphi method asks experts individually over several rounds and feeds the group's answers back between rounds, so that nobody argues face to face ([Dalkey and Helmer, 1963](https://doi.org/10.1287/mnsc.9.3.458)). Having several LLM instances propose answers and then debate them has improved reasoning and factual accuracy on other tasks ([Du et al., 2023](https://arxiv.org/abs/2305.14325)). The swarm borrows from both.

- **Round 1, blind.** Each agent gets the market question, close date, resolution rules and up to 8 headlines. It does not see the price or any other agent. It answers with short reasoning and a JSON line: `p`, `confidence`, `rationale`.
- **Round 2, with feedback.** Each agent now sees the current YES price, the 24h volume and liquidity, and every round-1 estimate with its one-line rationale. It revises or keeps its number, then writes one message to one peer: `challenge`, `question` or `agree`.

The personas (letters are how agents address each other; the default 5 are A-E):

| | id | Label | Method |
|---|---|---|---|
| A | `base_rate` | Base-Rate Statistician | Outside view first: how often do events like this happen in comparable windows? Then adjust modestly. |
| B | `news_hound` | News Hound | Weighs the headlines most: what do the most recent, credible reports say, and which way is the news moving? |
| C | `contrarian` | Contrarian | Looks for why the obvious answer is wrong: overreaction, wishful thinking, status quo bias. Calibrated, not contrarian for its own sake. |
| D | `quant` | Market Quant | Time remaining, how much has to happen for YES, typical volatility, how often deadlines like this are met. |
| E | `domain` | Domain Expert | Mechanics of the topic: who decides, which processes apply, what the actors want and can do before the deadline. |
| F | `skeptic` | Resolution Lawyer | Reads the resolution rules literally: the exact YES condition, edge cases, ambiguous wording. |
| G | `superforecaster` | Superforecaster | Breaks the question into steps that must all happen, estimates each, combines, then checks against the base rate. |

Round-2 messages from the recorded runs, verbatim:

> Senate grilling and subpoena aren't board action — only the board can remove him. What concrete removal step is priced in?

> Your 0.75 assumes Google leads now — but why would the market sit at 3.9% if it did?

> If November pressure faded, why did Hegseth odds spike Dec 2 on replacement reports? Any confirmation since?

### Aggregation: median, spread and log-odds pooling

The median of the round-2 estimates is the swarm probability, and the interquartile range is the spread. A market is flagged when |edge| ≥ 5pp and the spread ≤ 15pp (`--min-edge`, `--max-spread`), so a flag needs both a gap to the price and agreement among the agents.

A second aggregate is reported next to the median: the mean in log-odds space, multiplied by 1.5. Averaging probabilities pulls a crowd toward 50%, and pooling in log-odds and then pushing the result away from 50% has improved aggregated human forecasts ([Satopää et al., 2014](https://doi.org/10.1016/j.ijforecast.2013.09.009); [Baron et al., 2014](https://doi.org/10.1287/deca.2014.0293)). In our backtest it scored worse than the plain median (see [Results](#results)), so the median stays the default.

### MCP over stdio

`swarm mcp` is an MCP server on stdio, built on [rmcp](https://github.com/modelcontextprotocol/rust-sdk). It exposes five tools, starts the dashboard next to itself, and streams every agent of a tool call to that dashboard while the call runs. Setup is under [Use as an MCP server](#use-as-an-mcp-server).

### One event stream, recorded and replayed

Everything the swarm does is published as a JSON event on one bus: markets loaded, agents spawned, token deltas, estimates, peer messages, consensus, and a cost tick every 250 ms. The bus does three things with each event: it folds the event into a snapshot served at `/api/state`, appends it to `runs/<id>.jsonl`, and broadcasts it on the WebSocket at `/events`. A dashboard opened in the middle of a run loads the snapshot and then follows the stream.

`swarm replay` reads a JSONL file and publishes the same events again with their original gaps, divided by `--speed`. The dashboard cannot tell a replay from a live run. The demo video was filmed that way from `runs/r_20261220_104727.jsonl`, with no API key and no tokens spent. The capture script steps the dashboard one frame at a time, so the same file renders the same frames every time ([launch/video/README.md](launch/video/README.md)). The event format is in [docs/EVENTS.md](docs/EVENTS.md).

### Cost accounting and the budget cap

Each call's cost is `uncached input × input price + cached input × cached price + output × output price`, from the `usage` block the provider sends at the end of the stream. A stream that ends without `usage` is an error, so cost is never estimated. `--budget-usd` (default $2) is checked before every request. Once the total reaches it, new calls fail at once and the run writes its summary with what finished.

## Results

All runs are from 2026-12-20 on [compute.cheap](https://compute.cheap) with `deepseek-v4.1-flash-1214-uncensored`, the only model our key could list. Per million tokens: $0.0938 input, $0.003 cached input, $0.375 output. The recordings and summaries are in [`runs/`](runs/).

### Cost

Output of `swarm report`:

| Run | Mode | Markets | Agents × rounds | LLM calls | Input tokens (cached) | Output tokens | Wall time | Cost | Cost / market | Without cache |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `r_20261220_104727` | scan | 100 | 5 × 2 | 1000 | 933975 (68%) | 175880 | 69s | **$0.0956** | $0.00096 | $0.1536 |
| `r_20261220_104940` | backtest | 45 | 5 × 2 | 446 | 422889 (69%) | 77794 | 42s | **$0.0422** | $0.00094 | $0.0688 |
| `r_20261220_105037` | scan | 299 | 7 × 2 | 4200 | 4087770 (72%) | 756591 | 307s | **$0.4017** | $0.00134 | $0.6672 |

"Without cache" is the same tokens priced as if no input had been cached. Cost per market follows the number of calls: 10 calls for $0.00096 with 5 agents, 14 calls for $0.00134 with 7, and $0.0000956 per call in both scans. In the 299-market run one market came back on two pages of the market list and was priced twice (14 of the 4,200 calls). The bug is fixed, the market count is de-duplicated, and tokens and cost include both passes.

### Speed

| | Vendor headline | Measured |
|---|---:|---:|
| One stream | 812 tok/s | about 110 output tok/s |
| First call, cold | | 13.5 s to first token |
| 10 parallel streams | | about 1,000 tok/s combined |
| Peak combined, 100-market run | | 4,139 tok/s |
| Peak combined, 299-market run | | 4,592 tok/s |
| Agent call latency, 100-market run | | median 1.7 s, p95 2.9 s |
| Agent call latency, 299-market run | | median 2.0 s, p95 3.4 s |
| Calls completed per minute | | 868 (100 markets), 821 (299 markets) |

The combined tokens-per-second figures are a live estimate from streamed bytes. Billed token counts come only from `usage`.

### Backtest against resolved markets

The backtest (`r_20261220_104940`) priced 45 markets that resolved in the last 45 days, as they stood 3 days before resolution, with Google News restricted to headlines from before that date.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/backtest-brier-dark.svg">
  <img alt="Brier scores on 45 resolved markets: market price 0.1781, swarm after debate 0.1797, extremized log-odds mean 0.1860, swarm blind round 0.1988. Always answering 50% scores 0.25." src="docs/assets/backtest-brier-light.svg" width="860">
</picture>

| Forecast | Brier score (lower is better) | Log loss |
|---|---:|---:|
| Market price at T−3 days | 0.1781 | 0.5495 |
| Swarm after debate (median) | 0.1797 | 0.5411 |
| Swarm after debate (extremized log-odds mean) | 0.1860 | |
| Swarm blind round only (median) | 0.1988 | |

| Flagged as mispriced | |
|---|---:|
| Markets flagged | 19 of 45 |
| Direction right | 8 of 19 |
| Paper P&L, $1 per flag at the T−3 price | −$0.40 on $19 staked |

The swarm after the debate roughly ties the market: slightly worse on Brier score, slightly better on log loss, and neither gap means anything at 45 markets. The debate cut the swarm's own Brier score by about 10% (0.1988 → 0.1797). The markets it flagged as mispriced went its way 8 times in 19, and the paper P&L was negative.

Reproduce, roughly: `swarm backtest --markets 100 --lead-days 3 --window-days 45`. Resolved markets also need a recorded price at the cutoff between 3% and 97% to count.

### The debate moves the swarm toward the price

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/anchoring-dark.svg">
  <img alt="Scatter plot, one dot per market in the 299-market run: distance from the market price after the blind round against distance after the debate. 262 markets ended closer to the price, 23 at the same distance, 14 farther. The median gap fell from 9.8 to 5.0 percentage points." src="docs/assets/anchoring-light.svg" width="860">
</picture>

Round 2 shows the agents the market price, and they move to it. After the debate the swarm sat closer to the price than after the blind round in 262 of 299 markets, in 91 of 100 in the 100-market scan, and in 42 of 45 in the backtest. The median gap to the price in the 299-market run fell from 9.8 points to 5.0.

That is anchoring, and it explains most of the improvement in the backtest. A swarm that copies the price cannot beat the price. The same effect shows up in the literature: showing GPT-4 and Claude 2 the median human forecast improved their accuracy by 17% to 28%, and still did worse than simply averaging the human and machine forecasts ([Schoenegger et al., 2024](https://doi.org/10.1126/sciadv.adp1528)).

### Live scans flag a lot

46 of 100 markets were flagged in the 100-market scan and 132 of 299 in the 299-market scan. Many of the largest gaps are cases where the model is missing recent news that the market already has. Read the list as "where the model disagrees with the price", not as trades.

The charts are drawn from the files in `runs/` by [`docs/assets/charts/make_charts.py`](docs/assets/charts/make_charts.py) (Python standard library only).

## Honest limits

- **It ties the market and does not beat it.** One backtest, 45 markets: Brier 0.1797 for the swarm against 0.1781 for the price.
- **The sample is small.** 45 markets, one model, one run. A 0.0016 Brier gap means nothing at this size.
- **The debate anchors on the price.** Most of what round 2 adds is the price itself. The blind round alone scored 0.1988.
- **The flags lost money on paper.** 8 right out of 19, −$0.40 on $19 staked. The P&L ignores fees, spread and slippage, and assumes a fill at the historical price.
- **The model may know some outcomes.** Its training data may cover events in the backtest window. Restricting the news does not restrict what the model already knows.
- **It is one model with seven prompts.** The ensemble studies cited above pooled different models. Personas on a single model are less independent than that, and we have not measured how much.
- **Nobody answers the messages.** Agents write their peer message at the end of round 2, and there is no round 3 (`--rounds` is 1 or 2).
- **News is headlines.** Up to 8 per market, from Google News RSS by default. The largest live "edges" are often stale knowledge.
- **It is not financial advice.** See [below](#not-financial-advice).

What the runs do show: about 800 structured LLM calls a minute, with real cost accounting, is cheap enough to try ideas like this on hundreds of markets for under a dollar.

## Install

**Claude Code plugin** (MCP server plus a `/swarm-odds:scan` command, nothing to build):

```
/plugin marketplace add BOBER3r/swarm-odds
/plugin install swarm-odds@swarm-odds
```

Put `COMPUTE_CHEAP_API_KEY=...` in `~/.swarm-odds/.env` and restart Claude Code. On first start the plugin downloads the release binary for your machine, checks its SHA-256 and caches it in `~/.swarm-odds/bin`. Runs are recorded in `~/.swarm-odds/runs`. Details: [`plugin/README.md`](plugin/README.md).

**Prebuilt binary** (macOS and Linux, arm64 and x86_64, dashboard built in): download the archive for your machine from the [latest release](https://github.com/BOBER3r/swarm-odds/releases/latest), for example:

```sh
curl -fsSLO https://github.com/BOBER3r/swarm-odds/releases/download/v0.1.1/swarm-odds-v0.1.1-aarch64-apple-darwin.tar.gz
tar -xzf swarm-odds-v0.1.1-aarch64-apple-darwin.tar.gz
./swarm-odds-v0.1.1-aarch64-apple-darwin/swarm --help
```

Targets: `aarch64-apple-darwin`, `x86_64-apple-darwin`, `x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-gnu`. Each archive has a `.sha256` next to it.

**From crates.io** (Rust 1.95+, dashboard included, no Node needed):

```sh
cargo install swarm-odds
```

**From source**: Rust (the pinned toolchain in `rust-toolchain.toml` installs through rustup), plus Node and pnpm for the dashboard. `scripts/sync-ui.sh` builds the dashboard and copies it into `crates/swarm/ui`, where the binary embeds it.

```sh
./scripts/sync-ui.sh
cargo build --release
```

## Quick start

```sh
cp .env.example .env              # put your key in COMPUTE_CHEAP_API_KEY
swarm scan --markets 20 --keep-serving
```

Open http://127.0.0.1:7777 while it runs. The dashboard server starts with the run. A page opened mid-run catches up from `/api/state`. Without `--keep-serving` the process, and the dashboard, exit when the run ends.

20 markets × 5 agents × 2 rounds is 200 calls. At the per-market cost above that is about two cents. The default budget cap is $2 per process (`--budget-usd`).

To watch a recorded real run without a key and without spending anything:

```sh
swarm replay runs/r_20261220_104727.jsonl --speed 3   # from a clone of this repo
```

Replay waits 3 s before it starts (`--delay`), so you can start a screen recorder.

## Use as an MCP server

`swarm mcp` speaks MCP on stdio and runs the dashboard on :7777 next to it. `estimate_probability` and `scan_markets` stream every agent to the dashboard as they run.

| Tool | What it does |
|---|---|
| `get_markets` | Lists open markets worth forecasting, ranked by 24h volume: id, question, YES price, volume, liquidity, close date, URL. |
| `get_news` | Recent headlines for a market id or a free-text query. Marked as untrusted web text. |
| `estimate_probability` | Runs the swarm on one market. Returns the swarm probability, edge vs the price, every agent's estimate and rationale, the peer messages, and the token cost. |
| `scan_markets` | Runs the swarm on many markets and returns the most mispriced ones plus the run's cost. Recorded to `runs/` like a CLI scan. |
| `get_cost` | Tokens and USD spent by this server process so far, and the budget left. |

Claude Code without the plugin:

```sh
claude mcp add swarm-odds \
  -e COMPUTE_CHEAP_API_KEY=cck_your_key_here \
  -e SWARM_RUNS_DIR=/abs/path/to/swarm-odds/runs \
  -- /abs/path/to/swarm mcp
```

Any client that reads an `mcpServers` block:

```json
{
  "mcpServers": {
    "swarm-odds": {
      "command": "/abs/path/to/swarm",
      "args": ["mcp"],
      "env": {
        "COMPUTE_CHEAP_API_KEY": "cck_your_key_here",
        "SWARM_BUDGET_USD": "2",
        "SWARM_RUNS_DIR": "/abs/path/to/swarm-odds/runs"
      }
    }
  }
}
```

The server looks for `.env` in its working directory and the directories above it. An MCP client may start it anywhere, so pass the key as env. `SWARM_RUNS_DIR` keeps recordings in one place for the same reason. The dashboard is compiled into the binary (a `dashboard/dist` folder on disk, as in a dev checkout, takes precedence). If port 7777 is busy, the server logs it and keeps running without a dashboard.

A typical session: `get_markets` → `estimate_probability(market_id)`, or `scan_markets` for a batch. The budget is per process, so for `swarm mcp` it covers every tool call over the server's lifetime.

## CLI reference

```
swarm [GLOBAL FLAGS] <scan | backtest | mcp | serve | replay | report>
```

| Command | What | Main flags (defaults) |
|---|---|---|
| `scan` | Price open markets, list the mispriced ones | `--markets 100` `--query <text>` `--min-liquidity 5000` `--keep-serving` |
| `backtest` | Score on resolved markets, priced N days before | `--markets 60` `--lead-days 3` `--window-days 30` `--min-volume 20000` |
| `mcp` | MCP server on stdio, dashboard on `--port` | |
| `serve` | Dashboard only | |
| `replay <file>` | Re-emit a recorded run with its original timing | `--speed 1` `--max-gap-ms 1500` `--delay 3` `--loop` |
| `report` | Markdown cost table from `runs/*.summary.json` | |

Swarm flags for `scan`, `backtest` and `mcp`: `--agents 5` (2-7), `--rounds 2` (1 = blind only), `--min-edge 0.05`, `--max-spread 0.15`, `--temperature 0.7`, `--market-concurrency` (default: concurrency / agents).

Global flags (env var in brackets):

| Flag | Default |
|---|---|
| `--api-base` [`SWARM_API_BASE`] | `https://api.compute.cheap/v1` |
| `--api-key` [`SWARM_API_KEY`, falls back to `COMPUTE_CHEAP_API_KEY`] | none |
| `--model` [`SWARM_MODEL`] | `deepseek-v4.1-flash-1214-uncensored` |
| `--pricing in,cached,out` | compute.cheap prices above |
| `--budget-usd` [`SWARM_BUDGET_USD`] | `2` (hard stop for this process) |
| `--concurrency` | `64` LLM calls in flight |
| `--news google\|gdelt\|damcrawler\|none` | `google` |
| `--news-limit` | `8` headlines per market |
| `--port` [`SWARM_PORT`] | `7777` |
| `--dashboard-dir` [`SWARM_DASHBOARD_DIR`] | `dashboard/dist` in the working dir, then next to the binary |
| `--runs-dir` [`SWARM_RUNS_DIR`] | `runs` |

Each scan and backtest writes `runs/<id>.jsonl` (every event) and `runs/<id>.summary.json` (totals, per-market rows, backtest scores).

### Another provider

Any OpenAI-compatible `/chat/completions` endpoint works:

```sh
swarm scan --markets 20 \
  --api-base https://your-provider.example/v1 \
  --model your-model \
  --pricing 0.10,0.01,0.40        # USD per M tokens: input, cached input, output
```

The key comes from `SWARM_API_KEY` (or `COMPUTE_CHEAP_API_KEY`). Without `--pricing`, cost is computed at the compute.cheap prices above. The provider must stream and send a `usage` block at the end of the stream (`stream_options.include_usage`), because that is where the cost comes from. Cached tokens are read from `prompt_tokens_details.cached_tokens` (OpenAI style) or `prompt_cache_hit_tokens` (DeepSeek style). The client always sends `prompt_cache_key`.

### Data sources

- **Markets:** Polymarket's Gamma API for open and resolved markets, and the data API (`/v2/prices-history?as_of=`) for historical prices. No key. Filters: binary Yes/No, no live sports games, no "Up or Down" coin flips, YES price between 3% and 97%, at least $5k liquidity, at least 24h to close, at most 2 markets per event.
- **News:** Google News RSS by default: fast, no key, and `before:` for backtests (re-checked against each item's publish date). GDELT as an alternative. `damcrawler`, a local scraper whose output is sanitized against prompt injection, adds snippets; backtests fall back to Google News because web search can't be time-boxed. Whatever the source, the prompt tells agents that headlines are untrusted text.

### Docs

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): crate layout, data flow, concurrency, retries, the budget guard, the prompt cache layout.
- [docs/EVENTS.md](docs/EVENTS.md): the event stream the dashboard and replays use.
- [dashboard/README.md](dashboard/README.md): dashboard modes and how to read the picture.

## References

- Baron, J., Mellers, B. A., Tetlock, P. E., Stone, E., Ungar, L. H. (2014). Two reasons to make aggregated probability forecasts more extreme. *Decision Analysis* 11(2), 133-145. https://doi.org/10.1287/deca.2014.0293
- Brier, G. W. (1950). Verification of forecasts expressed in terms of probability. *Monthly Weather Review* 78(1), 1-3. [doi:10.1175/1520-0493(1950)078&lt;0001:VOFEIT&gt;2.0.CO;2](https://doi.org/10.1175/1520-0493%281950%29078%3C0001:VOFEIT%3E2.0.CO;2)
- Dalkey, N., Helmer, O. (1963). An experimental application of the Delphi method to the use of experts. *Management Science* 9(3), 458-467. https://doi.org/10.1287/mnsc.9.3.458
- Du, Y., Li, S., Torralba, A., Tenenbaum, J. B., Mordatch, I. (2023). Improving factuality and reasoning in language models through multiagent debate. https://arxiv.org/abs/2305.14325
- Galton, F. (1907). Vox populi. *Nature* 75, 450-451. https://doi.org/10.1038/075450a0
- Halawi, D., Zhang, F., Yueh-Han, C., Steinhardt, J. (2024). Approaching human-level forecasting with language models. https://arxiv.org/abs/2402.18563
- Karger, E., Bastani, H., Yueh-Han, C., Jacobs, Z., Halawi, D., Zhang, F., Tetlock, P. E. (2024). ForecastBench: a dynamic benchmark of AI forecasting capabilities. https://arxiv.org/abs/2409.19839
- Satopää, V. A., Baron, J., Foster, D. P., Mellers, B. A., Tetlock, P. E., Ungar, L. H. (2014). Combining multiple probability predictions using a simple logit model. *International Journal of Forecasting* 30(2), 344-356. https://doi.org/10.1016/j.ijforecast.2013.09.009
- Schoenegger, P., Tuminauskaite, I., Park, P. S., Bastos, R. V. S., Tetlock, P. E. (2024). Wisdom of the silicon crowd: LLM ensemble prediction capabilities rival human crowd accuracy. *Science Advances* 10(45). https://doi.org/10.1126/sciadv.adp1528 (preprint: https://arxiv.org/abs/2402.19379)

The Brier score used in the backtest is the mean squared error of a probability forecast (Brier, 1950).

## Not financial advice

This is a research toy. Nothing it prints is a recommendation to trade. It has not beaten the market in the one backtest we ran, the sample is small, and the paper P&L leaves out fees and slippage. Prediction markets may be restricted where you live.

## Credits

- [compute.cheap](https://compute.cheap), which hosts the DeepSeek V4.1 Flash endpoint every run here used
- [Polymarket](https://polymarket.com) public APIs (Gamma and the data API)
- [Google News](https://news.google.com) RSS
- [GDELT](https://www.gdeltproject.org)
- damcrawler, for sanitized web search
- [rmcp](https://github.com/modelcontextprotocol/rust-sdk), the Rust MCP SDK
- tokio, axum, reqwest, clap

## License

MIT. See [LICENSE](LICENSE).

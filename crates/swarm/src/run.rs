//! Orchestrates whole runs: live scans and backtests. Each run is recorded to
//! `runs/<id>.jsonl` (replayable) and summarised in `runs/<id>.summary.json`.

use anyhow::{Context, Result};
use chrono::{DateTime, Duration, Utc};
use futures::stream::{self, StreamExt};
use serde::Serialize;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Instant;
use swarm_core::aggregate::{self, Verdict};
use swarm_core::cost::{CostSnapshot, Usage};
use swarm_core::events::{Event, EventBus, MispricedRow};
use swarm_core::llm::LlmClient;
use swarm_core::news::{query_from_question, News};
use swarm_core::polymarket::{Market, MarketFilter, Polymarket};
use swarm_core::swarm::{MarketInput, MarketResult, Swarm, SwarmConfig};

pub struct App {
    pub llm: Arc<LlmClient>,
    pub bus: Arc<EventBus>,
    pub pm: Arc<Polymarket>,
    pub news: Arc<News>,
    pub cfg: SwarmConfig,
    pub runs_dir: PathBuf,
    pub news_limit: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct MarketRow {
    pub market_id: String,
    pub question: String,
    pub url: String,
    pub category: String,
    pub market_p: f64,
    pub blind_p: f64,
    pub swarm_p: f64,
    pub swarm_p_mean_logodds: f64,
    pub edge: f64,
    pub spread: f64,
    pub verdict: Verdict,
    pub headlines: usize,
    pub cost_usd: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolved_yes: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RunSummary {
    pub run_id: String,
    pub mode: String,
    pub started_at: DateTime<Utc>,
    pub model: String,
    pub markets_requested: usize,
    pub markets_scanned: usize,
    pub markets_failed: usize,
    pub agents_per_market: usize,
    pub rounds: u8,
    pub calls: u64,
    pub failed_calls: u64,
    pub tokens: Usage,
    pub cache_hit_rate: f64,
    pub duration_ms: u64,
    pub total_usd: f64,
    pub usd_per_market: f64,
    /// What the same tokens would cost with zero cache hits.
    pub usd_without_cache: f64,
    pub peak_output_tps: f64,
    pub mispriced: Vec<MispricedRow>,
    pub markets: Vec<MarketRow>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backtest: Option<BacktestScore>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BacktestScore {
    pub lead_days: i64,
    pub n: usize,
    pub brier_swarm: f64,
    pub brier_swarm_logodds: f64,
    pub brier_blind: f64,
    pub brier_market: f64,
    pub logloss_swarm: f64,
    pub logloss_market: f64,
    pub flagged: usize,
    pub flagged_direction_correct: usize,
    /// Paper P&L of $1 on each flagged market at the cutoff price (no fees/slippage).
    pub flagged_paper_pnl_usd: f64,
}

fn new_run_id() -> String {
    Utc::now().format("r_%Y%m%d_%H%M%S").to_string()
}

struct Prepared {
    market: Market,
    market_p: f64,
    as_of: DateTime<Utc>,
    news_before: Option<chrono::NaiveDate>,
}

impl App {
    fn swarm(&self, cfg: SwarmConfig) -> Swarm {
        Swarm::new(self.llm.clone(), self.bus.clone(), cfg)
    }

    /// Live scan of open markets.
    pub async fn scan(
        &self,
        filter: MarketFilter,
        cfg: SwarmConfig,
        market_concurrency: usize,
    ) -> Result<RunSummary> {
        let markets = self
            .pm
            .open_markets(&filter)
            .await
            .context("fetching Polymarket markets")?;
        let now = Utc::now();
        let prepared = markets
            .into_iter()
            .map(|m| Prepared {
                market_p: m.yes_price,
                market: m,
                as_of: now,
                news_before: None,
            })
            .collect();
        self.execute(
            "scan",
            filter.limit,
            prepared,
            cfg,
            market_concurrency,
            None,
        )
        .await
    }

    /// Price markets as they stood `lead_days` before they resolved, with news
    /// from before that date only, and score against the real outcomes.
    pub async fn backtest(
        &self,
        n: usize,
        lead_days: i64,
        window_days: i64,
        min_volume: f64,
        cfg: SwarmConfig,
        market_concurrency: usize,
    ) -> Result<RunSummary> {
        let to = Utc::now() - Duration::days(1);
        let from = to - Duration::days(window_days);
        let pool = self
            .pm
            .resolved_markets(from, to, min_volume, n * 3)
            .await?;
        tracing::info!(candidates = pool.len(), "resolved markets in window");
        let pm = self.pm.clone();
        let mut prepared: Vec<Prepared> = stream::iter(pool)
            .map(|m| {
                let pm = pm.clone();
                async move {
                    let cutoff = m.closed_time? - Duration::days(lead_days);
                    let p = pm
                        .price_at(m.yes_token_id.as_deref()?, cutoff)
                        .await
                        .ok()??;
                    (0.03..=0.97).contains(&p).then(|| Prepared {
                        market: m,
                        market_p: p,
                        as_of: cutoff,
                        news_before: Some(cutoff.date_naive()),
                    })
                }
            })
            .buffer_unordered(8)
            .filter_map(|x| async { x })
            .collect()
            .await;
        prepared.truncate(n);
        tracing::info!(
            markets = prepared.len(),
            "backtest markets with a price at the cutoff"
        );
        self.execute(
            "backtest",
            n,
            prepared,
            cfg,
            market_concurrency,
            Some(lead_days),
        )
        .await
    }

    async fn execute(
        &self,
        mode: &str,
        requested: usize,
        prepared: Vec<Prepared>,
        cfg: SwarmConfig,
        market_concurrency: usize,
        lead_days: Option<i64>,
    ) -> Result<RunSummary> {
        let run_id = new_run_id();
        std::fs::create_dir_all(&self.runs_dir)?;
        self.bus
            .record_to(&self.runs_dir.join(format!("{run_id}.jsonl")))?;
        let started_at = Utc::now();
        let t0 = Instant::now();
        let before = self.llm.meter.snapshot();
        let swarm = Arc::new(self.swarm(cfg.clone()));
        let total = prepared.len();

        self.bus.emit(
            &run_id,
            Event::RunStarted {
                mode: mode.into(),
                markets: total,
                agents_per_market: cfg.agents,
                rounds: cfg.rounds,
                models: vec![self.llm.model.clone()],
                pricing: self.llm.meter.pricing(),
            },
        );
        for p in &prepared {
            swarm.announce_market(&run_id, &p.market, p.market_p);
        }

        // Cost ticker for the dashboard.
        let done = Arc::new(AtomicUsize::new(0));
        let peak_tps = Arc::new(std::sync::Mutex::new(0f64));
        let ticker = {
            let (bus, meter, done, run_id, peak) = (
                self.bus.clone(),
                self.llm.meter.clone(),
                done.clone(),
                run_id.clone(),
                peak_tps.clone(),
            );
            tokio::spawn(async move {
                let mut iv = tokio::time::interval(std::time::Duration::from_millis(250));
                loop {
                    iv.tick().await;
                    let s = diff(&meter.snapshot(), &before);
                    {
                        let mut p = peak.lock().unwrap();
                        *p = p.max(s.tokens_per_sec);
                    }
                    bus.emit(&run_id, cost_tick(&s, done.load(Ordering::Relaxed), total));
                }
            })
        };

        let news = self.news.clone();
        let news_limit = self.news_limit;
        let results: Vec<(Market, Option<MarketResult>, usize)> = stream::iter(prepared)
            .map(|p| {
                let (swarm, news, run_id, done) =
                    (swarm.clone(), news.clone(), run_id.clone(), done.clone());
                async move {
                    let q = query_from_question(&p.market.question);
                    let headlines = news
                        .headlines(&q, p.news_before, news_limit)
                        .await
                        .unwrap_or_else(|e| {
                            tracing::warn!(market = %p.market.id, error = %e, "news fetch failed");
                            vec![]
                        });
                    swarm.announce_news(&run_id, &p.market.id, news.source.as_str(), &headlines);
                    let n_head = headlines.len();
                    let input = MarketInput {
                        market: p.market.clone(),
                        headlines,
                        as_of: p.as_of,
                        market_p: p.market_p,
                    };
                    let r = match swarm.estimate(&run_id, &input).await {
                        Ok(r) => Some(r),
                        Err(e) => {
                            tracing::warn!(market = %p.market.id, error = %e, "market failed");
                            None
                        }
                    };
                    done.fetch_add(1, Ordering::Relaxed);
                    (p.market, r, n_head)
                }
            })
            .buffer_unordered(market_concurrency.max(1))
            .collect()
            .await;
        ticker.abort();

        let spent = diff(&self.llm.meter.snapshot(), &before);
        let mut rows: Vec<MarketRow> = results
            .iter()
            .filter_map(|(m, r, n_head)| {
                let c = &r.as_ref()?.consensus;
                Some(MarketRow {
                    market_id: m.id.clone(),
                    question: m.question.clone(),
                    url: m.url.clone(),
                    category: m.category.clone(),
                    market_p: c.market_p,
                    blind_p: c.blind_p,
                    swarm_p: c.swarm_p,
                    swarm_p_mean_logodds: c.swarm_p_mean_logodds,
                    edge: c.edge,
                    spread: c.spread,
                    verdict: c.verdict,
                    headlines: *n_head,
                    cost_usd: c.cost_usd,
                    resolved_yes: m.resolved_yes,
                })
            })
            .collect();
        rows.sort_by(|a, b| b.edge.abs().partial_cmp(&a.edge.abs()).unwrap());
        let mispriced: Vec<MispricedRow> = rows
            .iter()
            .filter(|r| r.verdict != Verdict::Fair)
            .map(|r| MispricedRow {
                market_id: r.market_id.clone(),
                question: r.question.clone(),
                url: r.url.clone(),
                market_p: r.market_p,
                swarm_p: r.swarm_p,
                edge: r.edge,
                spread: r.spread,
            })
            .collect();

        let duration_ms = t0.elapsed().as_millis() as u64;
        self.bus
            .emit(&run_id, cost_tick(&spent, results.len(), total));
        self.bus.emit(
            &run_id,
            Event::RunFinished {
                duration_ms,
                total_usd: spent.total_usd,
                calls: spent.calls,
                tokens: spent.tokens,
                mispriced: mispriced.clone(),
            },
        );
        self.bus.stop_recording();

        let pricing = self.llm.meter.pricing();
        let no_cache = Usage {
            cached: 0,
            ..spent.tokens
        };
        let scanned = rows.len();
        let summary = RunSummary {
            run_id: run_id.clone(),
            mode: mode.into(),
            started_at,
            model: self.llm.model.clone(),
            markets_requested: requested,
            markets_scanned: scanned,
            markets_failed: total - scanned,
            agents_per_market: cfg.agents,
            rounds: cfg.rounds,
            calls: spent.calls,
            failed_calls: spent.failed_calls,
            tokens: spent.tokens,
            cache_hit_rate: if spent.tokens.input > 0 {
                spent.tokens.cached as f64 / spent.tokens.input as f64
            } else {
                0.0
            },
            duration_ms,
            total_usd: spent.total_usd,
            usd_per_market: if scanned > 0 {
                spent.total_usd / scanned as f64
            } else {
                0.0
            },
            usd_without_cache: pricing.cost(&no_cache),
            peak_output_tps: *peak_tps.lock().unwrap(),
            backtest: lead_days.map(|d| score(&rows, d)),
            mispriced,
            markets: rows,
        };
        let path = self.runs_dir.join(format!("{run_id}.summary.json"));
        std::fs::write(&path, serde_json::to_string_pretty(&summary)?)?;
        Ok(summary)
    }
}

fn diff(now: &CostSnapshot, before: &CostSnapshot) -> CostSnapshot {
    CostSnapshot {
        total_usd: now.total_usd - before.total_usd,
        calls: now.calls - before.calls,
        calls_in_flight: now.calls_in_flight,
        failed_calls: now.failed_calls - before.failed_calls,
        tokens: Usage {
            input: now.tokens.input - before.tokens.input,
            cached: now.tokens.cached - before.tokens.cached,
            output: now.tokens.output - before.tokens.output,
        },
        tokens_per_sec: now.tokens_per_sec,
    }
}

fn cost_tick(s: &CostSnapshot, done: usize, total: usize) -> Event {
    Event::CostTick {
        total_usd: s.total_usd,
        calls: s.calls,
        calls_in_flight: s.calls_in_flight,
        tokens: s.tokens,
        tokens_per_sec: s.tokens_per_sec,
        markets_done: done,
        markets_total: total,
    }
}

fn score(rows: &[MarketRow], lead_days: i64) -> BacktestScore {
    let scored: Vec<(&MarketRow, bool)> = rows
        .iter()
        .filter_map(|r| Some((r, r.resolved_yes?)))
        .collect();
    let n = scored.len().max(1) as f64;
    let mean =
        |f: &dyn Fn(&MarketRow, bool) -> f64| scored.iter().map(|(r, y)| f(r, *y)).sum::<f64>() / n;
    let mut flagged = 0;
    let mut correct = 0;
    let mut pnl = 0.0;
    for (r, yes) in &scored {
        let q = r.market_p;
        match r.verdict {
            Verdict::YesUnderpriced => {
                flagged += 1;
                if *yes {
                    correct += 1;
                    pnl += 1.0 / q - 1.0;
                } else {
                    pnl -= 1.0;
                }
            }
            Verdict::NoUnderpriced => {
                flagged += 1;
                if !*yes {
                    correct += 1;
                    pnl += 1.0 / (1.0 - q) - 1.0;
                } else {
                    pnl -= 1.0;
                }
            }
            Verdict::Fair => {}
        }
    }
    BacktestScore {
        lead_days,
        n: scored.len(),
        brier_swarm: mean(&|r, y| aggregate::brier(r.swarm_p, y)),
        brier_swarm_logodds: mean(&|r, y| aggregate::brier(r.swarm_p_mean_logodds, y)),
        brier_blind: mean(&|r, y| aggregate::brier(r.blind_p, y)),
        brier_market: mean(&|r, y| aggregate::brier(r.market_p, y)),
        logloss_swarm: mean(&|r, y| aggregate::log_loss(r.swarm_p, y)),
        logloss_market: mean(&|r, y| aggregate::log_loss(r.market_p, y)),
        flagged,
        flagged_direction_correct: correct,
        flagged_paper_pnl_usd: pnl,
    }
}

/// Human-readable end-of-run report (stderr, so it never mixes with MCP stdout).
pub fn print_summary(s: &RunSummary) {
    eprintln!();
    eprintln!("━━ run {} ({}) ━━", s.run_id, s.mode);
    eprintln!(
        "{} markets × {} agents × {} rounds = {} LLM calls ({} failed) in {:.1}s",
        s.markets_scanned,
        s.agents_per_market,
        s.rounds,
        s.calls,
        s.failed_calls,
        s.duration_ms as f64 / 1000.0
    );
    eprintln!(
        "tokens: {} in ({} cached, {:.0}% hit) / {} out · peak {:.0} out tok/s",
        s.tokens.input,
        s.tokens.cached,
        s.cache_hit_rate * 100.0,
        s.tokens.output,
        s.peak_output_tps
    );
    eprintln!(
        "COST: ${:.4} total · ${:.5} per market · ${:.4} without prompt cache",
        s.total_usd, s.usd_per_market, s.usd_without_cache
    );
    if let Some(b) = &s.backtest {
        eprintln!(
            "BACKTEST (T-{}d, n={}): Brier swarm {:.4} · logodds {:.4} · blind {:.4} · market {:.4}",
            b.lead_days, b.n, b.brier_swarm, b.brier_swarm_logodds, b.brier_blind, b.brier_market
        );
        eprintln!(
            "  flagged {} · direction right {} · paper P&L ${:+.2} on ${} staked",
            b.flagged, b.flagged_direction_correct, b.flagged_paper_pnl_usd, b.flagged
        );
    }
    eprintln!("\nmost mispriced (swarm vs market):");
    for r in s.mispriced.iter().take(10) {
        eprintln!(
            "  {:>+6.1}pp  mkt {:>5.1}% → swarm {:>5.1}% (±{:.0})  {}",
            r.edge * 100.0,
            r.market_p * 100.0,
            r.swarm_p * 100.0,
            r.spread * 100.0,
            r.question
        );
    }
    if s.mispriced.is_empty() {
        eprintln!("  (none above the edge threshold)");
    }
}

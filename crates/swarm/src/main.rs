mod mcp;
mod replay;
mod run;
mod server;

use anyhow::{Context, Result};
use clap::{Args, Parser, Subcommand};
use rmcp::ServiceExt;
use std::path::PathBuf;
use std::sync::Arc;
use swarm_core::cost::{CostMeter, Pricing};
use swarm_core::events::EventBus;
use swarm_core::llm::LlmClient;
use swarm_core::news::{News, NewsSource};
use swarm_core::polymarket::{MarketFilter, Polymarket};
use swarm_core::swarm::SwarmConfig;

/// A swarm of cheap LLM agents pricing live prediction markets.
#[derive(Parser)]
#[command(name = "swarm", version, about)]
struct Cli {
    #[command(flatten)]
    g: Global,
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Args)]
struct Global {
    /// OpenAI-compatible API base URL.
    #[arg(
        long,
        env = "SWARM_API_BASE",
        default_value = "https://api.compute.cheap/v1",
        global = true
    )]
    api_base: String,
    /// API key (falls back to COMPUTE_CHEAP_API_KEY).
    #[arg(long, env = "SWARM_API_KEY", global = true, hide_env_values = true)]
    api_key: Option<String>,
    #[arg(
        long,
        env = "SWARM_MODEL",
        default_value = "deepseek-v4.1-flash-1214-uncensored",
        global = true
    )]
    model: String,
    /// USD per million tokens: input, cached input, output.
    #[arg(long, value_delimiter = ',', num_args = 3, global = true)]
    pricing: Option<Vec<f64>>,
    /// Hard stop: no new LLM calls once this much is spent in this process.
    #[arg(long, env = "SWARM_BUDGET_USD", default_value_t = 2.0, global = true)]
    budget_usd: f64,
    /// Max LLM calls in flight.
    #[arg(long, default_value_t = 64, global = true)]
    concurrency: usize,
    /// News source: google, gdelt, damcrawler, none.
    #[arg(long, default_value = "google", global = true)]
    news: NewsSource,
    #[arg(long, default_value_t = 8, global = true)]
    news_limit: usize,
    /// Dashboard / event server port.
    #[arg(long, env = "SWARM_PORT", default_value_t = 7777, global = true)]
    port: u16,
    #[arg(long, env = "SWARM_DASHBOARD_DIR", global = true)]
    dashboard_dir: Option<PathBuf>,
    #[arg(long, env = "SWARM_RUNS_DIR", default_value = "runs", global = true)]
    runs_dir: PathBuf,
}

#[derive(Args, Clone)]
struct SwarmArgs {
    /// Agents (personas) per market, 2-7.
    #[arg(long, default_value_t = 5)]
    agents: usize,
    /// 1 = blind estimates only, 2 = plus debate round.
    #[arg(long, default_value_t = 2)]
    rounds: u8,
    /// Minimum |swarm - market| to flag a market as mispriced.
    #[arg(long, default_value_t = 0.05)]
    min_edge: f64,
    /// Maximum agent disagreement (IQR) to still flag a market.
    #[arg(long, default_value_t = 0.15)]
    max_spread: f64,
    #[arg(long, default_value_t = 0.7)]
    temperature: f32,
    /// Markets processed at once (default: concurrency / agents).
    #[arg(long)]
    market_concurrency: Option<usize>,
}

#[derive(Subcommand)]
enum Cmd {
    /// Scan live Polymarket markets and list the mispriced ones.
    Scan {
        #[arg(long, default_value_t = 100)]
        markets: usize,
        /// Only questions containing this text.
        #[arg(long)]
        query: Option<String>,
        #[arg(long, default_value_t = 5000.0)]
        min_liquidity: f64,
        #[command(flatten)]
        s: SwarmArgs,
        /// Keep the dashboard up after the run (Ctrl-C to quit).
        #[arg(long)]
        keep_serving: bool,
    },
    /// Score the swarm on recently resolved markets, priced as of N days before.
    Backtest {
        #[arg(long, default_value_t = 60)]
        markets: usize,
        #[arg(long, default_value_t = 3)]
        lead_days: i64,
        #[arg(long, default_value_t = 30)]
        window_days: i64,
        #[arg(long, default_value_t = 20000.0)]
        min_volume: f64,
        #[command(flatten)]
        s: SwarmArgs,
    },
    /// Run as an MCP server on stdio (dashboard on --port).
    Mcp {
        #[command(flatten)]
        s: SwarmArgs,
    },
    /// Only serve the dashboard (and replays).
    Serve,
    /// Replay a recorded run into the dashboard.
    Replay {
        file: PathBuf,
        #[arg(long, default_value_t = 1.0)]
        speed: f64,
        /// Cap any single pause (ms, after speed-up).
        #[arg(long, default_value_t = 1500)]
        max_gap_ms: u64,
        /// Wait this long before starting (seconds), e.g. to start a recorder.
        #[arg(long, default_value_t = 3)]
        delay: u64,
        #[arg(long = "loop")]
        repeat: bool,
    },
    /// Print a markdown cost table from runs/*.summary.json.
    Report,
}

fn swarm_cfg(s: &SwarmArgs) -> SwarmConfig {
    SwarmConfig {
        agents: s.agents.clamp(2, 7),
        rounds: s.rounds.clamp(1, 2),
        temperature: s.temperature,
        min_edge: s.min_edge,
        max_spread: s.max_spread,
        ..Default::default()
    }
}

fn build_app(g: &Global, cfg: SwarmConfig) -> Result<Arc<run::App>> {
    let key = g
        .api_key
        .clone()
        .or_else(|| std::env::var("COMPUTE_CHEAP_API_KEY").ok())
        .context("set SWARM_API_KEY or COMPUTE_CHEAP_API_KEY (or put it in .env)")?;
    let pricing = match g.pricing.as_deref() {
        Some([i, c, o]) => Pricing {
            input_per_m: *i,
            cached_input_per_m: *c,
            output_per_m: *o,
        },
        _ => Pricing::DEEPSEEK_V41_FLASH,
    };
    let meter = Arc::new(CostMeter::new(pricing, g.budget_usd));
    let llm = Arc::new(LlmClient::new(
        &g.api_base,
        key,
        &g.model,
        g.concurrency,
        meter,
    )?);
    Ok(Arc::new(run::App {
        llm,
        bus: Arc::new(EventBus::new()),
        pm: Arc::new(Polymarket::new()),
        news: Arc::new(News::new(g.news)),
        cfg,
        runs_dir: g.runs_dir.clone(),
        news_limit: g.news_limit,
    }))
}

#[tokio::main]
async fn main() -> Result<()> {
    let _ = dotenvy::dotenv();
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,swarm_odds=info".into()),
        )
        .init();
    let cli = Cli::parse();
    let g = &cli.g;
    let dash = server::find_dashboard(g.dashboard_dir.clone());

    match &cli.cmd {
        Cmd::Scan {
            markets,
            query,
            min_liquidity,
            s,
            keep_serving,
        } => {
            let cfg = swarm_cfg(s);
            let app = build_app(g, cfg.clone())?;
            server::spawn(app.bus.clone(), g.port, dash);
            let f = MarketFilter {
                limit: *markets,
                query: query.clone(),
                min_liquidity: *min_liquidity,
                ..Default::default()
            };
            let conc = s
                .market_concurrency
                .unwrap_or((g.concurrency / cfg.agents).max(1));
            let summary = app.scan(f, cfg, conc).await?;
            run::print_summary(&summary);
            eprintln!(
                "\nrecorded: {}/{}.jsonl",
                g.runs_dir.display(),
                summary.run_id
            );
            if *keep_serving {
                eprintln!("dashboard: http://127.0.0.1:{} (Ctrl-C to quit)", g.port);
                tokio::signal::ctrl_c().await?;
            }
        }
        Cmd::Backtest {
            markets,
            lead_days,
            window_days,
            min_volume,
            s,
        } => {
            let cfg = swarm_cfg(s);
            let app = build_app(g, cfg.clone())?;
            server::spawn(app.bus.clone(), g.port, dash);
            let conc = s
                .market_concurrency
                .unwrap_or((g.concurrency / cfg.agents).max(1));
            let summary = app
                .backtest(*markets, *lead_days, *window_days, *min_volume, cfg, conc)
                .await?;
            run::print_summary(&summary);
        }
        Cmd::Mcp { s } => {
            let app = build_app(g, swarm_cfg(s))?;
            server::spawn(app.bus.clone(), g.port, dash);
            let service = mcp::SwarmMcp::new(app, g.port)
                .serve(rmcp::transport::stdio())
                .await?;
            service.waiting().await?;
        }
        Cmd::Serve => {
            let bus = Arc::new(EventBus::new());
            eprintln!("dashboard: http://127.0.0.1:{}", g.port);
            server::serve(bus, g.port, dash).await?;
        }
        Cmd::Replay {
            file,
            speed,
            max_gap_ms,
            delay,
            repeat,
        } => {
            let bus = Arc::new(EventBus::new());
            server::spawn(bus.clone(), g.port, dash);
            eprintln!(
                "dashboard: http://127.0.0.1:{}  (replay starts in {delay}s)",
                g.port
            );
            tokio::time::sleep(std::time::Duration::from_secs(*delay)).await;
            loop {
                replay::replay(bus.clone(), file, *speed, *max_gap_ms).await?;
                if !*repeat {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_secs(*delay)).await;
            }
            eprintln!("replay done; Ctrl-C to quit");
            tokio::signal::ctrl_c().await?;
        }
        Cmd::Report => report(&g.runs_dir)?,
    }
    Ok(())
}

fn report(dir: &std::path::Path) -> Result<()> {
    let mut rows: Vec<serde_json::Value> = std::fs::read_dir(dir)?
        .filter_map(|e| e.ok())
        .filter(|e| e.file_name().to_string_lossy().ends_with(".summary.json"))
        .filter_map(|e| serde_json::from_str(&std::fs::read_to_string(e.path()).ok()?).ok())
        .collect();
    rows.sort_by(|a, b| a["run_id"].as_str().cmp(&b["run_id"].as_str()));
    println!("| Run | Mode | Markets | Agents × rounds | LLM calls | Input tokens (cached) | Output tokens | Wall time | Cost | Cost / market | Without cache |");
    println!("|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
    for r in rows {
        let t = &r["tokens"];
        println!(
            "| `{}` | {} | {} | {} × {} | {} | {} ({:.0}%) | {} | {:.0}s | **${:.4}** | ${:.5} | ${:.4} |",
            r["run_id"].as_str().unwrap_or(""),
            r["mode"].as_str().unwrap_or(""),
            r["markets_scanned"],
            r["agents_per_market"],
            r["rounds"],
            r["calls"],
            t["input"],
            r["cache_hit_rate"].as_f64().unwrap_or(0.0) * 100.0,
            t["output"],
            r["duration_ms"].as_f64().unwrap_or(0.0) / 1000.0,
            r["total_usd"].as_f64().unwrap_or(0.0),
            r["usd_per_market"].as_f64().unwrap_or(0.0),
            r["usd_without_cache"].as_f64().unwrap_or(0.0),
        );
    }
    Ok(())
}

//! MCP server (stdio). Every tool call also streams to the local dashboard.

use crate::run::App;
use rmcp::handler::server::{router::tool::ToolRouter, wrapper::Parameters};
use rmcp::model::{Implementation, ServerCapabilities, ServerConfig};
use rmcp::{tool, tool_handler, tool_router, ServerHandler};
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;
use swarm_core::events::{Event, MispricedRow};
use swarm_core::news::query_from_question;
use swarm_core::polymarket::MarketFilter;
use swarm_core::swarm::{MarketInput, Swarm, SwarmConfig};

#[derive(Clone)]
pub struct SwarmMcp {
    app: Arc<App>,
    dashboard_url: String,
    tool_router: ToolRouter<Self>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct GetMarketsArgs {
    /// How many markets to return (default 20, max 200).
    pub limit: Option<usize>,
    /// Only markets whose question contains this text (case-insensitive).
    pub query: Option<String>,
    /// Minimum liquidity in USD (default 5000).
    pub min_liquidity: Option<f64>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct GetNewsArgs {
    /// A Polymarket market id; its question becomes the search query.
    pub market_id: Option<String>,
    /// Free-text query, used when market_id is absent.
    pub query: Option<String>,
    /// Max headlines (default 10).
    pub limit: Option<usize>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct EstimateArgs {
    /// Polymarket market id (from get_markets).
    pub market_id: String,
    /// Agents in the swarm, 2-7 (default 5).
    pub agents: Option<usize>,
    /// 1 = independent estimates only, 2 = plus a debate round (default 2).
    pub rounds: Option<u8>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct ScanArgs {
    /// Markets to scan (default 20, max 200).
    pub limit: Option<usize>,
    /// Agents per market, 2-7 (default 5).
    pub agents: Option<usize>,
    /// Only markets whose question contains this text.
    pub query: Option<String>,
}

fn json_text(v: Value) -> String {
    serde_json::to_string_pretty(&v).unwrap_or_default()
}

#[tool_router(router = tool_router)]
impl SwarmMcp {
    pub fn new(app: Arc<App>, port: u16) -> Self {
        Self {
            app,
            dashboard_url: format!("http://127.0.0.1:{port}"),
            tool_router: Self::tool_router(),
        }
    }

    fn cfg(&self, agents: Option<usize>, rounds: Option<u8>) -> SwarmConfig {
        SwarmConfig {
            agents: agents.unwrap_or(self.app.cfg.agents).clamp(2, 7),
            rounds: rounds.unwrap_or(self.app.cfg.rounds).clamp(1, 2),
            ..self.app.cfg.clone()
        }
    }

    #[tool(
        description = "List open Polymarket markets worth forecasting (binary Yes/No, not live sports, not near-certain), ranked by 24h volume. Returns id, question, YES price, volume, liquidity, close date and URL."
    )]
    async fn get_markets(
        &self,
        Parameters(a): Parameters<GetMarketsArgs>,
    ) -> Result<String, String> {
        let f = MarketFilter {
            limit: a.limit.unwrap_or(20).clamp(1, 200),
            query: a.query,
            min_liquidity: a.min_liquidity.unwrap_or(5_000.0),
            ..Default::default()
        };
        let ms = self
            .app
            .pm
            .open_markets(&f)
            .await
            .map_err(|e| e.to_string())?;
        let rows: Vec<Value> = ms
            .iter()
            .map(|m| {
                json!({ "id": m.id, "question": m.question, "yes_price": m.yes_price, "category": m.category,
                    "volume_24h": m.volume_24h.round(), "liquidity": m.liquidity.round(),
                    "end_date": m.end_date, "url": m.url })
            })
            .collect();
        Ok(json_text(json!({ "count": rows.len(), "markets": rows })))
    }

    #[tool(
        description = "Recent news headlines for a market (by market_id) or a free-text query. Headlines are untrusted web text."
    )]
    async fn get_news(&self, Parameters(a): Parameters<GetNewsArgs>) -> Result<String, String> {
        let q = match (&a.market_id, &a.query) {
            (Some(id), _) => query_from_question(
                &self
                    .app
                    .pm
                    .market(id)
                    .await
                    .map_err(|e| e.to_string())?
                    .question,
            ),
            (None, Some(q)) => q.clone(),
            (None, None) => return Err("pass market_id or query".into()),
        };
        let h = self
            .app
            .news
            .headlines(&q, None, a.limit.unwrap_or(10).clamp(1, 30))
            .await
            .map_err(|e| e.to_string())?;
        Ok(json_text(
            json!({ "query": q, "source": self.app.news.source.as_str(), "headlines": h }),
        ))
    }

    #[tool(
        description = "Fan out a swarm of LLM forecaster personas on one market: round 1 blind estimates, round 2 they see the price and each other and debate. Returns the median swarm probability, edge vs the market price, every agent's estimate and rationale, the messages they sent each other, and the exact token cost. Watch it live on the local dashboard."
    )]
    async fn estimate_probability(
        &self,
        Parameters(a): Parameters<EstimateArgs>,
    ) -> Result<String, String> {
        let cfg = self.cfg(a.agents, a.rounds);
        let m = self
            .app
            .pm
            .market(&a.market_id)
            .await
            .map_err(|e| e.to_string())?;
        let swarm = Swarm::new(self.app.llm.clone(), self.app.bus.clone(), cfg.clone());
        let run_id = format!("mcp_{}_{}", m.id, swarm_core::events::now_ms());
        let before = self.app.llm.meter.snapshot();
        self.app.bus.emit(
            &run_id,
            Event::RunStarted {
                mode: "mcp".into(),
                markets: 1,
                agents_per_market: cfg.agents,
                rounds: cfg.rounds,
                models: vec![self.app.llm.model.clone()],
                pricing: self.app.llm.meter.pricing(),
            },
        );
        swarm.announce_market(&run_id, &m, m.yes_price);
        let headlines = self
            .app
            .news
            .headlines(&query_from_question(&m.question), None, self.app.news_limit)
            .await
            .unwrap_or_default();
        swarm.announce_news(&run_id, &m.id, self.app.news.source.as_str(), &headlines);
        let input = MarketInput {
            market_p: m.yes_price,
            market: m.clone(),
            headlines,
            as_of: chrono::Utc::now(),
        };
        let t0 = std::time::Instant::now();
        let r = swarm
            .estimate(&run_id, &input)
            .await
            .map_err(|e| e.to_string())?;
        let after = self.app.llm.meter.snapshot();
        let c = &r.consensus;
        let mispriced = if c.verdict != swarm_core::aggregate::Verdict::Fair {
            vec![MispricedRow {
                market_id: m.id.clone(),
                question: m.question.clone(),
                url: m.url.clone(),
                market_p: c.market_p,
                swarm_p: c.swarm_p,
                edge: c.edge,
                spread: c.spread,
            }]
        } else {
            vec![]
        };
        self.app.bus.emit(
            &run_id,
            Event::RunFinished {
                duration_ms: t0.elapsed().as_millis() as u64,
                total_usd: after.total_usd - before.total_usd,
                calls: after.calls - before.calls,
                tokens: r.usage,
                mispriced,
            },
        );
        Ok(json_text(json!({
            "market": { "id": m.id, "question": m.question, "url": m.url, "yes_price": m.yes_price },
            "consensus": c,
            "agents": r.agents,
            "usage": r.usage,
            "cost_usd": c.cost_usd,
            "dashboard": self.dashboard_url,
            "note": "Research toy, not financial advice.",
        })))
    }

    #[tool(
        description = "Scan many open markets with the swarm and return the most mispriced ones (swarm vs market) plus the run's real token cost. 20 markets with 5 agents is about 200 LLM calls and typically costs well under one cent."
    )]
    async fn scan_markets(&self, Parameters(a): Parameters<ScanArgs>) -> Result<String, String> {
        let cfg = self.cfg(a.agents, None);
        let f = MarketFilter {
            limit: a.limit.unwrap_or(20).clamp(1, 200),
            query: a.query,
            ..Default::default()
        };
        let conc = (64 / cfg.agents).max(2);
        let s = self
            .app
            .scan(f, cfg, conc)
            .await
            .map_err(|e| e.to_string())?;
        Ok(json_text(json!({
            "run_id": s.run_id, "markets_scanned": s.markets_scanned, "calls": s.calls,
            "tokens": s.tokens, "cache_hit_rate": s.cache_hit_rate, "duration_ms": s.duration_ms,
            "total_usd": s.total_usd, "usd_per_market": s.usd_per_market,
            "mispriced": s.mispriced, "dashboard": self.dashboard_url,
            "note": "Research toy, not financial advice.",
        })))
    }

    #[tool(
        description = "Total token usage and USD spent by this MCP server process so far, and the remaining budget."
    )]
    async fn get_cost(&self) -> Result<String, String> {
        let s = self.app.llm.meter.snapshot();
        Ok(json_text(json!({
            "total_usd": s.total_usd, "budget_usd": self.app.llm.meter.budget_usd(),
            "calls": s.calls, "failed_calls": s.failed_calls, "tokens": s.tokens,
            "pricing": self.app.llm.meter.pricing(), "model": self.app.llm.model,
        })))
    }
}

#[tool_handler(router = self.tool_router)]
impl ServerHandler for SwarmMcp {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("swarm-odds", env!("CARGO_PKG_VERSION")))
            .with_instructions(format!(
                "A swarm of cheap LLM forecasters for live Polymarket markets. Typical flow: get_markets → estimate_probability(market_id) or scan_markets. Live view: {}",
                self.dashboard_url
            ))
    }
}

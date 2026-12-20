//! Live event stream (see `docs/EVENTS.md`): broadcast to the dashboard,
//! recorded to JSONL for replay, and folded into a snapshot for late joiners.

use crate::aggregate::Verdict;
use crate::cost::{Pricing, Usage};
use crate::news::Headline;
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::Path;
use std::sync::{Arc, Mutex};
use tokio::sync::broadcast;

#[derive(Debug, Clone, Serialize)]
pub struct MarketCard {
    pub market_id: String,
    pub question: String,
    pub category: String,
    pub market_p: f64,
    pub volume_24h: f64,
    pub liquidity: f64,
    pub end_date: Option<String>,
    pub url: String,
    pub image: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentEstimate {
    pub market_id: String,
    pub agent_id: String,
    pub round: u8,
    pub p: f64,
    pub confidence: f64,
    pub rationale: String,
    pub usage: Usage,
    pub cost_usd: f64,
    pub latency_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct Consensus {
    pub market_id: String,
    pub swarm_p: f64,
    pub swarm_p_mean_logodds: f64,
    pub blind_p: f64,
    pub market_p: f64,
    pub edge: f64,
    pub spread: f64,
    pub estimates: Vec<f64>,
    pub verdict: Verdict,
    pub cost_usd: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct MispricedRow {
    pub market_id: String,
    pub question: String,
    pub url: String,
    pub market_p: f64,
    pub swarm_p: f64,
    pub edge: f64,
    pub spread: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Event {
    RunStarted {
        mode: String,
        markets: usize,
        agents_per_market: usize,
        rounds: u8,
        models: Vec<String>,
        pricing: Pricing,
    },
    MarketLoaded(MarketCard),
    NewsFetched {
        market_id: String,
        source: String,
        headlines: Vec<Headline>,
    },
    AgentSpawned {
        market_id: String,
        agent_id: String,
        round: u8,
        persona: String,
        model: String,
    },
    AgentDelta {
        market_id: String,
        agent_id: String,
        round: u8,
        text: String,
    },
    AgentEstimate(AgentEstimate),
    AgentMessage {
        market_id: String,
        from: String,
        to: String,
        kind: String,
        text: String,
    },
    MarketConsensus(Consensus),
    CostTick {
        total_usd: f64,
        calls: u64,
        calls_in_flight: u64,
        tokens: Usage,
        tokens_per_sec: f64,
        markets_done: usize,
        markets_total: usize,
    },
    RunFinished {
        duration_ms: u64,
        total_usd: f64,
        calls: u64,
        tokens: Usage,
        mispriced: Vec<MispricedRow>,
    },
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// What a dashboard opened mid-run needs to draw the current picture.
#[derive(Default)]
struct State {
    run: Option<Value>,
    market_order: Vec<String>,
    markets: HashMap<String, Value>,
    agents: HashMap<String, Value>,
    agent_order: Vec<String>,
    cost: Option<Value>,
    finished: Option<Value>,
}

impl State {
    fn apply(&mut self, v: &Value) {
        let ty = v.get("type").and_then(Value::as_str).unwrap_or("");
        let str_field = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_owned);
        match ty {
            "run_started" => {
                *self = State::default();
                self.run = Some(v.clone());
            }
            "market_loaded" => {
                if let Some(id) = str_field("market_id") {
                    if !self.markets.contains_key(&id) {
                        self.market_order.push(id.clone());
                    }
                    self.markets.insert(id, v.clone());
                }
            }
            "news_fetched" | "market_consensus" => {
                if let Some(m) = str_field("market_id").and_then(|id| self.markets.get_mut(&id)) {
                    let key = if ty == "news_fetched" {
                        "headlines"
                    } else {
                        "consensus"
                    };
                    let val = if ty == "news_fetched" {
                        v["headlines"].clone()
                    } else {
                        v.clone()
                    };
                    m[key] = val;
                }
            }
            "agent_spawned" | "agent_estimate" => {
                if let Some(id) = str_field("agent_id") {
                    let entry = self.agents.entry(id.clone()).or_insert_with(|| {
                        self.agent_order.push(id.clone());
                        Value::Object(Map::new())
                    });
                    if let (Some(dst), Some(src)) = (entry.as_object_mut(), v.as_object()) {
                        for (k, val) in src {
                            dst.insert(k.clone(), val.clone());
                        }
                    }
                }
            }
            "cost_tick" => self.cost = Some(v.clone()),
            "run_finished" => self.finished = Some(v.clone()),
            _ => {}
        }
    }

    fn snapshot(&self) -> Value {
        json!({
            "run": self.run,
            "markets": self.market_order.iter().filter_map(|id| self.markets.get(id)).collect::<Vec<_>>(),
            "agents": self.agent_order.iter().filter_map(|id| self.agents.get(id)).collect::<Vec<_>>(),
            "cost": self.cost,
            "finished": self.finished,
        })
    }
}

pub struct EventBus {
    tx: broadcast::Sender<Arc<str>>,
    state: Mutex<State>,
    recorder: Mutex<Option<BufWriter<File>>>,
}

impl Default for EventBus {
    fn default() -> Self {
        Self::new()
    }
}

impl EventBus {
    pub fn new() -> Self {
        let (tx, _) = broadcast::channel(8192);
        Self {
            tx,
            state: Mutex::new(State::default()),
            recorder: Mutex::new(None),
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Arc<str>> {
        self.tx.subscribe()
    }

    pub fn snapshot(&self) -> Value {
        self.state.lock().unwrap().snapshot()
    }

    /// Start writing every event to a JSONL file (replaces any previous recorder).
    pub fn record_to(&self, path: &Path) -> std::io::Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        *self.recorder.lock().unwrap() = Some(BufWriter::new(File::create(path)?));
        Ok(())
    }

    pub fn stop_recording(&self) {
        if let Some(mut w) = self.recorder.lock().unwrap().take() {
            let _ = w.flush();
        }
    }

    pub fn emit(&self, run_id: &str, ev: Event) {
        let mut v = serde_json::to_value(&ev).expect("events serialize");
        if let Some(o) = v.as_object_mut() {
            o.insert("ts".into(), json!(now_ms()));
            o.insert("run_id".into(), json!(run_id));
        }
        self.publish_value(v);
    }

    /// Publish an already-formed event (used by replay).
    pub fn publish_value(&self, v: Value) {
        self.state.lock().unwrap().apply(&v);
        let line = v.to_string();
        if let Some(w) = self.recorder.lock().unwrap().as_mut() {
            let _ = writeln!(w, "{line}");
        }
        let _ = self.tx.send(line.into());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn events_serialize_with_type_tag() {
        let v = serde_json::to_value(Event::AgentMessage {
            market_id: "m".into(),
            from: "m:a1".into(),
            to: "m:a2".into(),
            kind: "challenge".into(),
            text: "why?".into(),
        })
        .unwrap();
        assert_eq!(v["type"], "agent_message");
        assert_eq!(v["from"], "m:a1");
    }

    #[test]
    fn snapshot_folds_events() {
        let bus = EventBus::new();
        bus.emit(
            "r",
            Event::RunStarted {
                mode: "scan".into(),
                markets: 1,
                agents_per_market: 1,
                rounds: 1,
                models: vec![],
                pricing: Pricing::DEEPSEEK_V41_FLASH,
            },
        );
        bus.emit(
            "r",
            Event::MarketLoaded(MarketCard {
                market_id: "1".into(),
                question: "q".into(),
                category: "Other".into(),
                market_p: 0.4,
                volume_24h: 0.0,
                liquidity: 0.0,
                end_date: None,
                url: String::new(),
                image: None,
            }),
        );
        bus.emit(
            "r",
            Event::AgentSpawned {
                market_id: "1".into(),
                agent_id: "1:a1".into(),
                round: 1,
                persona: "quant".into(),
                model: "x".into(),
            },
        );
        let s = bus.snapshot();
        assert_eq!(s["markets"][0]["question"], "q");
        assert_eq!(s["agents"][0]["persona"], "quant");
        assert_eq!(s["run"]["run_id"], "r");
    }
}

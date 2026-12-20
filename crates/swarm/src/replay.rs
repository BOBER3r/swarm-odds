//! Re-emits a recorded run with its original timing (scaled by `speed`), so
//! the dashboard can be filmed from a real run without spending tokens.

use anyhow::{Context, Result};
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use swarm_core::events::{now_ms, EventBus};

pub async fn replay(bus: Arc<EventBus>, file: &Path, speed: f64, max_gap_ms: u64) -> Result<()> {
    let text =
        std::fs::read_to_string(file).with_context(|| format!("reading {}", file.display()))?;
    let events: Vec<Value> = text
        .lines()
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect();
    anyhow::ensure!(!events.is_empty(), "no events in {}", file.display());
    let speed = speed.max(0.01);
    let mut prev_ts: Option<u64> = None;
    for mut ev in events {
        let ts = ev["ts"].as_u64().unwrap_or(0);
        if let Some(p) = prev_ts {
            let gap = ((ts.saturating_sub(p)) as f64 / speed) as u64;
            if gap > 0 {
                tokio::time::sleep(Duration::from_millis(gap.min(max_gap_ms))).await;
            }
        }
        prev_ts = Some(ts);
        ev["ts"] = json!(now_ms());
        bus.publish_value(ev);
    }
    Ok(())
}

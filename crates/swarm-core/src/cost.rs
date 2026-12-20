//! Token accounting and USD cost, measured from the provider's own `usage` numbers.

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// USD per million tokens.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct Pricing {
    pub input_per_m: f64,
    pub cached_input_per_m: f64,
    pub output_per_m: f64,
}

impl Pricing {
    /// compute.cheap list price for `deepseek-v4.1-flash-1214-uncensored` (checked 2026-12-20).
    pub const DEEPSEEK_V41_FLASH: Pricing = Pricing {
        input_per_m: 0.0938,
        cached_input_per_m: 0.003,
        output_per_m: 0.375,
    };

    pub fn cost(&self, u: &Usage) -> f64 {
        let uncached = u.input.saturating_sub(u.cached) as f64;
        (uncached * self.input_per_m
            + u.cached as f64 * self.cached_input_per_m
            + u.output as f64 * self.output_per_m)
            / 1e6
    }
}

/// Token counts for one call or a whole run. `input` includes `cached`.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct Usage {
    pub input: u64,
    pub cached: u64,
    pub output: u64,
}

impl std::ops::AddAssign for Usage {
    fn add_assign(&mut self, o: Self) {
        self.input += o.input;
        self.cached += o.cached;
        self.output += o.output;
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Default)]
pub struct CostSnapshot {
    pub total_usd: f64,
    pub calls: u64,
    pub calls_in_flight: u64,
    pub failed_calls: u64,
    pub tokens: Usage,
    /// Aggregate output tokens/s over the last [`TPS_WINDOW`].
    pub tokens_per_sec: f64,
}

const TPS_WINDOW: Duration = Duration::from_secs(2);

/// Thread-safe running total of every LLM call, with a hard USD budget.
pub struct CostMeter {
    pricing: Pricing,
    budget_usd: f64,
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    usage: Usage,
    usd: f64,
    calls: u64,
    failed: u64,
    in_flight: u64,
    recent: VecDeque<(Instant, u64)>,
}

impl CostMeter {
    pub fn new(pricing: Pricing, budget_usd: f64) -> Self {
        Self {
            pricing,
            budget_usd,
            inner: Mutex::new(Inner::default()),
        }
    }

    pub fn pricing(&self) -> Pricing {
        self.pricing
    }

    pub fn budget_usd(&self) -> f64 {
        self.budget_usd
    }

    pub fn over_budget(&self) -> bool {
        self.inner.lock().unwrap().usd >= self.budget_usd
    }

    pub fn call_started(&self) {
        self.inner.lock().unwrap().in_flight += 1;
    }

    /// Approximate streamed output tokens, for the live tokens/s meter only.
    pub fn record_stream_tokens(&self, n: u64) {
        if n == 0 {
            return;
        }
        let mut g = self.inner.lock().unwrap();
        g.recent.push_back((Instant::now(), n));
    }

    /// Records a finished call and returns its cost in USD.
    pub fn call_finished(&self, usage: Usage) -> f64 {
        let cost = self.pricing.cost(&usage);
        let mut g = self.inner.lock().unwrap();
        g.in_flight = g.in_flight.saturating_sub(1);
        g.calls += 1;
        g.usage += usage;
        g.usd += cost;
        cost
    }

    pub fn call_failed(&self) {
        let mut g = self.inner.lock().unwrap();
        g.in_flight = g.in_flight.saturating_sub(1);
        g.failed += 1;
    }

    pub fn snapshot(&self) -> CostSnapshot {
        let mut g = self.inner.lock().unwrap();
        let cutoff = Instant::now() - TPS_WINDOW;
        while g.recent.front().is_some_and(|(t, _)| *t < cutoff) {
            g.recent.pop_front();
        }
        let window: u64 = g.recent.iter().map(|(_, n)| n).sum();
        CostSnapshot {
            total_usd: g.usd,
            calls: g.calls,
            calls_in_flight: g.in_flight,
            failed_calls: g.failed,
            tokens: g.usage,
            tokens_per_sec: window as f64 / TPS_WINDOW.as_secs_f64(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cost_splits_cached_and_uncached_input() {
        let p = Pricing::DEEPSEEK_V41_FLASH;
        let u = Usage {
            input: 1_000_000,
            cached: 1_000_000,
            output: 0,
        };
        assert!((p.cost(&u) - 0.003).abs() < 1e-12);
        let u = Usage {
            input: 1_000_000,
            cached: 0,
            output: 1_000_000,
        };
        assert!((p.cost(&u) - (0.0938 + 0.375)).abs() < 1e-12);
    }

    #[test]
    fn meter_tracks_totals_and_budget() {
        let m = CostMeter::new(Pricing::DEEPSEEK_V41_FLASH, 0.0001);
        m.call_started();
        assert_eq!(m.snapshot().calls_in_flight, 1);
        m.call_finished(Usage {
            input: 2000,
            cached: 0,
            output: 200,
        });
        let s = m.snapshot();
        assert_eq!(s.calls, 1);
        assert_eq!(s.calls_in_flight, 0);
        assert!(s.total_usd > 0.0);
        assert!(m.over_budget());
    }
}

//! Turning many agent probabilities into one swarm probability.

use serde::{Deserialize, Serialize};

pub const P_MIN: f64 = 0.01;
pub const P_MAX: f64 = 0.99;

pub fn clamp_p(p: f64) -> f64 {
    if p.is_nan() {
        0.5
    } else {
        p.clamp(P_MIN, P_MAX)
    }
}

fn sorted(ps: &[f64]) -> Vec<f64> {
    let mut v: Vec<f64> = ps.iter().copied().filter(|p| p.is_finite()).collect();
    v.sort_by(|a, b| a.partial_cmp(b).unwrap());
    v
}

/// Linear-interpolated quantile of an already sorted slice.
fn quantile(sorted: &[f64], q: f64) -> f64 {
    match sorted.len() {
        0 => f64::NAN,
        1 => sorted[0],
        n => {
            let pos = q * (n - 1) as f64;
            let lo = pos.floor() as usize;
            let hi = pos.ceil() as usize;
            sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo as f64)
        }
    }
}

pub fn median(ps: &[f64]) -> f64 {
    quantile(&sorted(ps), 0.5)
}

/// Interquartile range: how much the agents disagree.
pub fn iqr(ps: &[f64]) -> f64 {
    let s = sorted(ps);
    quantile(&s, 0.75) - quantile(&s, 0.25)
}

/// Mean in log-odds space, multiplied by `extremize` (1.0 = plain log-odds mean).
/// Averaging forecasters pulls toward 0.5; extremizing (d > 1) undoes some of that.
pub fn logodds_mean(ps: &[f64], extremize: f64) -> f64 {
    let v: Vec<f64> = ps
        .iter()
        .copied()
        .filter(|p| p.is_finite())
        .map(clamp_p)
        .collect();
    if v.is_empty() {
        return f64::NAN;
    }
    let mean = v.iter().map(|p| (p / (1.0 - p)).ln()).sum::<f64>() / v.len() as f64;
    clamp_p(1.0 / (1.0 + (-mean * extremize).exp()))
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Verdict {
    YesUnderpriced,
    NoUnderpriced,
    Fair,
}

/// A market is mispriced when the swarm disagrees with the price by at least
/// `min_edge` and the agents agree with each other (spread at most `max_spread`).
pub fn verdict(edge: f64, spread: f64, min_edge: f64, max_spread: f64) -> Verdict {
    if spread > max_spread || edge.abs() < min_edge {
        Verdict::Fair
    } else if edge > 0.0 {
        Verdict::YesUnderpriced
    } else {
        Verdict::NoUnderpriced
    }
}

/// Brier score of a probability forecast against a 0/1 outcome (lower is better).
pub fn brier(p: f64, outcome_yes: bool) -> f64 {
    let o = if outcome_yes { 1.0 } else { 0.0 };
    (p - o).powi(2)
}

/// Log loss (lower is better), clamped so a 0/1 forecast can't blow up.
pub fn log_loss(p: f64, outcome_yes: bool) -> f64 {
    let p = clamp_p(p);
    if outcome_yes {
        -p.ln()
    } else {
        -(1.0 - p).ln()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn median_and_iqr() {
        assert_eq!(median(&[0.3, 0.1, 0.2]), 0.2);
        assert!((median(&[0.1, 0.2, 0.3, 0.4]) - 0.25).abs() < 1e-12);
        assert!((iqr(&[0.1, 0.2, 0.3, 0.4, 0.5]) - 0.2).abs() < 1e-12);
        assert!(median(&[]).is_nan());
    }

    #[test]
    fn logodds_mean_is_symmetric_and_extremizes() {
        assert!((logodds_mean(&[0.2, 0.8], 1.0) - 0.5).abs() < 1e-12);
        let plain = logodds_mean(&[0.7, 0.8], 1.0);
        let ext = logodds_mean(&[0.7, 0.8], 1.5);
        assert!(ext > plain && plain > 0.7);
    }

    #[test]
    fn verdict_needs_edge_and_agreement() {
        assert_eq!(verdict(0.10, 0.05, 0.05, 0.15), Verdict::YesUnderpriced);
        assert_eq!(verdict(-0.10, 0.05, 0.05, 0.15), Verdict::NoUnderpriced);
        assert_eq!(verdict(0.10, 0.30, 0.05, 0.15), Verdict::Fair);
        assert_eq!(verdict(0.02, 0.01, 0.05, 0.15), Verdict::Fair);
    }

    #[test]
    fn scoring_rules() {
        assert!((brier(0.8, true) - 0.04).abs() < 1e-12);
        assert!(log_loss(0.0, true).is_finite());
    }
}

//! Polymarket public data: Gamma (markets) and the data API (price history).
//! No key needed. Endpoints and quirks follow the Solex integration's client.

use anyhow::{Context, Result};
use chrono::{DateTime, Duration, Utc};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::time::Duration as StdDuration;

const GAMMA: &str = "https://gamma-api.polymarket.com";
const DATA_API: &str = "https://data-api.polymarket.com";
const PAGE: usize = 100;

#[derive(Debug, Clone, Serialize)]
pub struct Market {
    pub id: String,
    pub question: String,
    pub description: String,
    pub category: String,
    /// Current YES price (0..1).
    pub yes_price: f64,
    pub volume_24h: f64,
    pub volume: f64,
    pub liquidity: f64,
    pub end_date: Option<DateTime<Utc>>,
    pub closed_time: Option<DateTime<Utc>>,
    pub url: String,
    pub image: Option<String>,
    pub event_id: Option<String>,
    pub yes_token_id: Option<String>,
    /// For closed markets with a clean 1/0 result.
    pub resolved_yes: Option<bool>,
    #[serde(skip)]
    is_sports_game: bool,
    #[serde(skip)]
    is_binary_yes_no: bool,
}

#[derive(Debug, Clone)]
pub struct MarketFilter {
    pub limit: usize,
    pub min_liquidity: f64,
    /// Skip markets closing sooner than this.
    pub min_hours_to_close: i64,
    /// Skip near-certain markets: YES price outside [p_floor, 1 - p_floor].
    pub p_floor: f64,
    pub max_per_event: usize,
    /// Case-insensitive substring filter on the question.
    pub query: Option<String>,
}

impl Default for MarketFilter {
    fn default() -> Self {
        Self {
            limit: 100,
            min_liquidity: 5_000.0,
            min_hours_to_close: 24,
            p_floor: 0.03,
            max_per_event: 2,
            query: None,
        }
    }
}

pub struct Polymarket {
    http: reqwest::Client,
}

fn num(v: &Value, k: &str) -> f64 {
    match v.get(k) {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
        Some(Value::String(s)) => s.parse().unwrap_or(0.0),
        _ => 0.0,
    }
}

fn s(v: &Value, k: &str) -> Option<String> {
    v.get(k)
        .and_then(Value::as_str)
        .filter(|x| !x.is_empty())
        .map(str::to_owned)
}

/// Gamma stores arrays like `outcomes` as JSON-encoded strings.
fn str_array(v: &Value, k: &str) -> Vec<String> {
    match v.get(k) {
        Some(Value::String(raw)) => serde_json::from_str::<Vec<Value>>(raw)
            .unwrap_or_default()
            .into_iter()
            .map(|x| match x {
                Value::String(s) => s,
                other => other.to_string(),
            })
            .collect(),
        Some(Value::Array(a)) => a
            .iter()
            .map(|x| x.as_str().unwrap_or_default().to_owned())
            .collect(),
        _ => vec![],
    }
}

fn parse_time(raw: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(raw)
        .ok()
        .or_else(|| DateTime::parse_from_str(raw, "%Y-%m-%d %H:%M:%S%.f%#z").ok())
        .or_else(|| DateTime::parse_from_str(raw, "%Y-%m-%d %H:%M:%S%#z").ok())
        .map(|d| d.with_timezone(&Utc))
}

/// Best-effort topic tag for colour-coding; Gamma's own categories are sparse.
/// Matches whole words (or whole phrases), so "Hegseth" is not "eth".
pub fn categorize(question: &str) -> &'static str {
    let norm: String = question
        .to_lowercase()
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '&' {
                c
            } else {
                ' '
            }
        })
        .collect();
    let padded = format!(
        " {} ",
        norm.split_whitespace().collect::<Vec<_>>().join(" ")
    );
    let has = |words: &[&str]| words.iter().any(|w| padded.contains(&format!(" {w} ")));
    const RULES: &[(&str, &[&str])] = &[
        (
            "Crypto",
            &[
                "bitcoin",
                "btc",
                "ethereum",
                "eth",
                "solana",
                "sol",
                "crypto",
                "xrp",
                "doge",
                "dogecoin",
                "stablecoin",
                "coinbase",
                "binance",
                "microstrategy",
                "memecoin",
            ],
        ),
        (
            "Economy",
            &[
                "fed",
                "rate cut",
                "rate hike",
                "interest rates",
                "inflation",
                "cpi",
                "gdp",
                "recession",
                "tariff",
                "tariffs",
                "s&p",
                "nasdaq",
                "stock",
                "ipo",
                "unemployment",
                "treasury",
                "fomc",
            ],
        ),
        (
            "Politics",
            &[
                "election",
                "president",
                "trump",
                "senate",
                "congress",
                "prime minister",
                "parliament",
                "governor",
                "democrat",
                "democrats",
                "republican",
                "republicans",
                "vote",
                "minister",
                "cabinet",
                "impeach",
                "impeached",
                "administration",
                "mayor",
                "supreme court",
            ],
        ),
        (
            "World",
            &[
                "war",
                "ceasefire",
                "israel",
                "ukraine",
                "russia",
                "china",
                "iran",
                "nato",
                "strike",
                "invade",
                "invasion",
                "military",
                "gaza",
                "taiwan",
                "putin",
                "zelensky",
            ],
        ),
        (
            "Tech",
            &[
                "openai",
                "gpt",
                "ai",
                "google",
                "apple",
                "tesla",
                "nvidia",
                "spacex",
                "anthropic",
                "iphone",
                "meta",
                "starship",
                "chatgpt",
                "gemini",
                "grok",
            ],
        ),
        (
            "Sports",
            &[
                "nba",
                "nfl",
                "mlb",
                "nhl",
                "fifa",
                "uefa",
                "premier league",
                "champions league",
                "super bowl",
                "world cup",
                "ufc",
                "vs",
                "mvp",
                "rookie of the year",
                "championship",
                "playoffs",
            ],
        ),
        (
            "Culture",
            &[
                "movie",
                "album",
                "grammy",
                "grammys",
                "oscar",
                "oscars",
                "box office",
                "opening weekend",
                "spotify",
                "netflix",
                "taylor swift",
                "billboard",
                "youtube",
                "tiktok",
                "mrbeast",
                "avengers",
                "time person of the year",
            ],
        ),
    ];
    RULES
        .iter()
        .find(|(_, w)| has(w))
        .map(|(c, _)| *c)
        .unwrap_or("Other")
}

impl Market {
    pub fn from_gamma(v: &Value) -> Option<Market> {
        let id = match v.get("id")? {
            Value::String(s) => s.clone(),
            other => other.to_string(),
        };
        let question = s(v, "question")?;
        let outcomes = str_array(v, "outcomes");
        let prices: Vec<f64> = str_array(v, "outcomePrices")
            .iter()
            .filter_map(|p| p.parse().ok())
            .collect();
        let tokens = str_array(v, "clobTokenIds");
        let is_binary_yes_no = outcomes.len() == 2
            && outcomes[0].eq_ignore_ascii_case("yes")
            && outcomes[1].eq_ignore_ascii_case("no");
        let yes_price = prices.first().copied().unwrap_or(f64::NAN);
        let event = v.get("events").and_then(|e| e.get(0));
        let event_slug = event.and_then(|e| s(e, "slug"));
        let slug = event_slug.or_else(|| s(v, "slug")).unwrap_or_default();
        let closed = v.get("closed").and_then(Value::as_bool).unwrap_or(false);
        let resolved_yes = match (closed, prices.as_slice()) {
            (true, [y, n]) if *y >= 0.99 && *n <= 0.01 => Some(true),
            (true, [y, n]) if *y <= 0.01 && *n >= 0.99 => Some(false),
            _ => None,
        };
        Some(Market {
            category: categorize(&question).to_owned(),
            id,
            description: s(v, "description").unwrap_or_default(),
            yes_price,
            volume_24h: num(v, "volume24hr"),
            volume: num(v, "volumeNum").max(num(v, "volume")),
            liquidity: num(v, "liquidityNum").max(num(v, "liquidity")),
            end_date: s(v, "endDate").as_deref().and_then(parse_time),
            closed_time: s(v, "closedTime").as_deref().and_then(parse_time),
            url: format!("https://polymarket.com/event/{slug}"),
            image: s(v, "image").or_else(|| s(v, "icon")),
            event_id: event.and_then(|e| e.get("id")).map(|x| {
                x.as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(|| x.to_string())
            }),
            yes_token_id: tokens.first().cloned(),
            resolved_yes,
            is_sports_game: s(v, "sportsMarketType").is_some() || s(v, "gameStartTime").is_some(),
            is_binary_yes_no,
            question,
        })
    }

    /// Markets a forecaster can reason about: Yes/No, not a live sports game,
    /// not a 5-minute crypto "Up or Down" coin flip.
    pub fn is_forecastable(&self) -> bool {
        self.is_binary_yes_no
            && !self.is_sports_game
            && !self.question.contains("Up or Down")
            && self.yes_price.is_finite()
    }
}

impl Default for Polymarket {
    fn default() -> Self {
        Self::new()
    }
}

impl Polymarket {
    pub fn new() -> Self {
        let http = reqwest::Client::builder()
            .timeout(StdDuration::from_secs(20))
            .gzip(true)
            .user_agent("swarm-odds/0.1")
            .build()
            .expect("http client");
        Self { http }
    }

    async fn get_json(&self, url: &str) -> Result<Value> {
        let mut last = None;
        for attempt in 0..3u32 {
            match self.http.get(url).send().await {
                Ok(r) if r.status().as_u16() == 429 => {
                    last = Some(anyhow::anyhow!("rate limited"));
                }
                Ok(r) => {
                    let r = r.error_for_status().with_context(|| format!("GET {url}"))?;
                    return r.json().await.with_context(|| format!("decoding {url}"));
                }
                Err(e) => last = Some(e.into()),
            }
            tokio::time::sleep(StdDuration::from_millis(500 * 2u64.pow(attempt))).await;
        }
        Err(last.unwrap_or_else(|| anyhow::anyhow!("GET {url} failed")))
    }

    /// Open markets ranked by 24h volume, filtered to ones worth forecasting.
    pub async fn open_markets(&self, f: &MarketFilter) -> Result<Vec<Market>> {
        let now = Utc::now();
        let mut out = Vec::new();
        let mut per_event: HashMap<String, usize> = HashMap::new();
        // Rankings shift between page fetches, so a market can appear on two pages.
        let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
        let needle = f.query.as_ref().map(|q| q.to_lowercase());
        for page in 0..20 {
            let url = format!(
                "{GAMMA}/markets?active=true&closed=false&limit={PAGE}&offset={}&order=volume24hr&ascending=false",
                page * PAGE
            );
            let arr = match self.get_json(&url).await {
                Ok(a) => a,
                // Gamma caps offset paging (422 past ~2000); keep what we have.
                Err(e) if page > 0 => {
                    tracing::debug!(error = %e, page, "stopping pagination");
                    break;
                }
                Err(e) => return Err(e),
            };
            let Some(items) = arr.as_array() else { break };
            if items.is_empty() {
                break;
            }
            for m in items.iter().filter_map(Market::from_gamma) {
                let closes_ok = m
                    .end_date
                    .is_none_or(|d| d > now + Duration::hours(f.min_hours_to_close));
                let p_ok = m.yes_price >= f.p_floor && m.yes_price <= 1.0 - f.p_floor;
                let q_ok = needle
                    .as_ref()
                    .is_none_or(|n| m.question.to_lowercase().contains(n));
                if !(m.is_forecastable()
                    && closes_ok
                    && p_ok
                    && q_ok
                    && m.liquidity >= f.min_liquidity)
                {
                    continue;
                }
                if seen.contains(&m.id) {
                    continue;
                }
                let ev = m.event_id.clone().unwrap_or_else(|| m.id.clone());
                let c = per_event.entry(ev).or_default();
                if *c >= f.max_per_event {
                    continue;
                }
                *c += 1;
                seen.insert(m.id.clone());
                out.push(m);
                if out.len() >= f.limit {
                    return Ok(out);
                }
            }
            if items.len() < PAGE {
                break;
            }
        }
        Ok(out)
    }

    pub async fn market(&self, id: &str) -> Result<Market> {
        let v = self.get_json(&format!("{GAMMA}/markets/{id}")).await?;
        Market::from_gamma(&v).with_context(|| format!("market {id} not parseable"))
    }

    /// Markets that resolved cleanly (1/0) with `closed_time` in `[from, to]`.
    pub async fn resolved_markets(
        &self,
        from: DateTime<Utc>,
        to: DateTime<Utc>,
        min_volume: f64,
        limit: usize,
    ) -> Result<Vec<Market>> {
        let mut out = Vec::new();
        let mut per_event: HashMap<String, usize> = HashMap::new();
        // Rankings shift between page fetches, so a market can appear on two pages.
        let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
        // Gamma has no closedTime filter: page closed markets by end date around
        // the window and filter on closedTime ourselves.
        let end_min = (from - Duration::days(1)).format("%Y-%m-%dT%H:%M:%SZ");
        let end_max = (to + Duration::days(2)).format("%Y-%m-%dT%H:%M:%SZ");
        for page in 0..40 {
            let url = format!(
                "{GAMMA}/markets?closed=true&limit={PAGE}&offset={}&order=volumeNum&ascending=false&volume_num_min={min_volume}&end_date_min={end_min}&end_date_max={end_max}",
                page * PAGE
            );
            let arr = match self.get_json(&url).await {
                Ok(a) => a,
                // Gamma caps offset paging (422 past ~2000); keep what we have.
                Err(e) if page > 0 => {
                    tracing::debug!(error = %e, page, "stopping pagination");
                    break;
                }
                Err(e) => return Err(e),
            };
            let Some(items) = arr.as_array() else { break };
            if items.is_empty() {
                break;
            }
            for m in items.iter().filter_map(Market::from_gamma) {
                let in_window = m.closed_time.is_some_and(|t| t >= from && t <= to);
                if !(m.is_forecastable()
                    && in_window
                    && m.resolved_yes.is_some()
                    && m.yes_token_id.is_some())
                {
                    continue;
                }
                if seen.contains(&m.id) {
                    continue;
                }
                let ev = m.event_id.clone().unwrap_or_else(|| m.id.clone());
                let c = per_event.entry(ev).or_default();
                if *c >= 2 {
                    continue;
                }
                *c += 1;
                seen.insert(m.id.clone());
                out.push(m);
                if out.len() >= limit {
                    return Ok(out);
                }
            }
            if items.len() < PAGE {
                break;
            }
        }
        Ok(out)
    }

    /// YES price as of `at` (the data API keeps coarser buckets for older data,
    /// so ask for the point in time directly).
    pub async fn price_at(&self, token_id: &str, at: DateTime<Utc>) -> Result<Option<f64>> {
        let url = format!(
            "{DATA_API}/v2/prices-history?tokenId={token_id}&as_of={}&limit=1",
            at.timestamp()
        );
        let v = self.get_json(&url).await?;
        Ok(v.pointer("/data/0/price").and_then(Value::as_f64))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn gamma(outcomes: &str, prices: &str, extra: Value) -> Value {
        let mut v = json!({
            "id": "123", "question": "Will the Fed cut rates in January 2027?",
            "outcomes": outcomes, "outcomePrices": prices,
            "clobTokenIds": "[\"111\", \"222\"]", "volume24hr": 1500.5, "liquidityNum": "9000",
            "endDate": "2027-01-28T00:00:00Z", "closed": false,
            "events": [{"id": "9", "slug": "fed-decision-in-january"}]
        });
        for (k, x) in extra.as_object().unwrap() {
            v[k] = x.clone();
        }
        v
    }

    #[test]
    fn parses_gamma_market() {
        let m = Market::from_gamma(&gamma(
            "[\"Yes\", \"No\"]",
            "[\"0.23\", \"0.77\"]",
            json!({}),
        ))
        .unwrap();
        assert_eq!(m.yes_price, 0.23);
        assert_eq!(m.liquidity, 9000.0);
        assert_eq!(m.volume_24h, 1500.5);
        assert_eq!(
            m.url,
            "https://polymarket.com/event/fed-decision-in-january"
        );
        assert_eq!(m.yes_token_id.as_deref(), Some("111"));
        assert_eq!(m.category, "Economy");
        assert!(m.is_forecastable());
        assert_eq!(m.resolved_yes, None);
    }

    #[test]
    fn categorizes_by_whole_words() {
        assert_eq!(
            categorize("Will Pete Hegseth leave the Trump administration before 2027?"),
            "Politics"
        );
        assert_eq!(categorize("Will ETH hit $5k?"), "Crypto");
        assert_eq!(categorize("Will the Fed cut rates in January?"), "Economy");
        assert_eq!(
            categorize("Will Avengers: Doomsday have the best opening weekend?"),
            "Culture"
        );
    }

    #[test]
    fn rejects_sports_games_and_non_binary() {
        let m = Market::from_gamma(&gamma(
            "[\"Yes\", \"No\"]",
            "[\"0.5\", \"0.5\"]",
            json!({"sportsMarketType": "moneyline"}),
        ))
        .unwrap();
        assert!(!m.is_forecastable());
        let m = Market::from_gamma(&gamma(
            "[\"TYLOO\", \"BC\"]",
            "[\"0.5\", \"0.5\"]",
            json!({}),
        ))
        .unwrap();
        assert!(!m.is_forecastable());
    }

    #[test]
    fn reads_resolution() {
        let m = Market::from_gamma(&gamma(
            "[\"Yes\", \"No\"]",
            "[\"1\", \"0\"]",
            json!({"closed": true, "closedTime": "2026-12-10 02:54:42.125069+00"}),
        ))
        .unwrap();
        assert_eq!(m.resolved_yes, Some(true));
        assert!(m.closed_time.is_some());
    }
}

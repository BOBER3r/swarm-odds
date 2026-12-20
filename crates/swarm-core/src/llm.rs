//! Minimal streaming client for any OpenAI-compatible `/chat/completions` API.

use crate::cost::{CostMeter, Usage};
use anyhow::{anyhow, bail, Context, Result};
use futures::StreamExt;
use serde::Serialize;
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::Semaphore;

#[derive(Debug, Clone, Serialize)]
pub struct Message {
    pub role: &'static str,
    pub content: String,
}

impl Message {
    pub fn system(c: impl Into<String>) -> Self {
        Self {
            role: "system",
            content: c.into(),
        }
    }
    pub fn user(c: impl Into<String>) -> Self {
        Self {
            role: "user",
            content: c.into(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct ChatResponse {
    pub content: String,
    pub usage: Usage,
    pub cost_usd: f64,
    pub latency_ms: u64,
}

#[derive(Debug, thiserror::Error)]
#[error("budget of ${0:.2} reached; no new LLM calls")]
pub struct BudgetExceeded(pub f64);

pub struct LlmClient {
    http: reqwest::Client,
    base_url: String,
    api_key: String,
    pub model: String,
    sem: Arc<Semaphore>,
    pub meter: Arc<CostMeter>,
}

const MAX_ATTEMPTS: u32 = 4;

impl LlmClient {
    pub fn new(
        base_url: impl Into<String>,
        api_key: impl Into<String>,
        model: impl Into<String>,
        max_in_flight: usize,
        meter: Arc<CostMeter>,
    ) -> Result<Self> {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(180))
            .pool_max_idle_per_host(max_in_flight)
            .build()?;
        Ok(Self {
            http,
            base_url: base_url.into().trim_end_matches('/').to_owned(),
            api_key: api_key.into(),
            model: model.into(),
            sem: Arc::new(Semaphore::new(max_in_flight.max(1))),
            meter,
        })
    }

    /// Streams one completion. `on_delta` gets each text fragment as it arrives.
    /// Calls with the same `cache_key` are routed to the same prompt cache.
    /// Retries rate limits, 5xx and connection errors, but only before any text
    /// has streamed, so a delta is never delivered twice.
    pub async fn chat_stream(
        &self,
        messages: &[Message],
        max_tokens: u32,
        temperature: f32,
        cache_key: Option<&str>,
        on_delta: &mut (dyn FnMut(&str) + Send),
    ) -> Result<ChatResponse> {
        let _permit = self.sem.acquire().await?;
        if self.meter.over_budget() {
            return Err(BudgetExceeded(self.meter.budget_usd()).into());
        }
        let body = json!({
            "model": self.model,
            "messages": messages,
            "max_tokens": max_tokens,
            "temperature": temperature,
            "stream": true,
            "stream_options": { "include_usage": true },
        });
        let mut body = body;
        if let Some(k) = cache_key {
            // Routes calls sharing a prefix to the same cache (measured: 7/7 hits vs ~50% without).
            body["prompt_cache_key"] = json!(k);
        }

        self.meter.call_started();
        let started = Instant::now();
        let mut attempt = 0;
        loop {
            attempt += 1;
            let mut streamed_any = false;
            match self.try_stream(&body, on_delta, &mut streamed_any).await {
                Ok((content, usage)) => {
                    let cost_usd = self.meter.call_finished(usage);
                    return Ok(ChatResponse {
                        content,
                        usage,
                        cost_usd,
                        latency_ms: started.elapsed().as_millis() as u64,
                    });
                }
                Err(e) if !streamed_any && attempt < MAX_ATTEMPTS && is_retryable(&e) => {
                    let wait = Duration::from_millis(500 * 2u64.pow(attempt - 1));
                    tracing::warn!(attempt, ?wait, error = %e, "LLM call failed, retrying");
                    tokio::time::sleep(wait).await;
                }
                Err(e) => {
                    self.meter.call_failed();
                    return Err(e);
                }
            }
        }
    }

    async fn try_stream(
        &self,
        body: &Value,
        on_delta: &mut (dyn FnMut(&str) + Send),
        streamed_any: &mut bool,
    ) -> Result<(String, Usage)> {
        let resp = self
            .http
            .post(format!("{}/chat/completions", self.base_url))
            .bearer_auth(&self.api_key)
            .json(body)
            .send()
            .await
            .context("sending request")?;
        let status = resp.status();
        if !status.is_success() {
            let text = resp.text().await.unwrap_or_default();
            bail!(HttpError {
                status: status.as_u16(),
                body: text.chars().take(300).collect()
            });
        }

        let mut stream = resp.bytes_stream();
        let mut buf: Vec<u8> = Vec::new();
        let mut content = String::new();
        let mut usage: Option<Usage> = None;
        'outer: while let Some(chunk) = stream.next().await {
            buf.extend_from_slice(&chunk.context("reading stream")?);
            while let Some(nl) = buf.iter().position(|b| *b == b'\n') {
                let line: Vec<u8> = buf.drain(..=nl).collect();
                let line = String::from_utf8_lossy(&line);
                let Some(data) = line.trim().strip_prefix("data:") else {
                    continue;
                };
                let data = data.trim();
                if data == "[DONE]" {
                    break 'outer;
                }
                let Ok(v) = serde_json::from_str::<Value>(data) else {
                    continue;
                };
                if let Some(u) = v.get("usage").filter(|u| !u.is_null()) {
                    usage = Some(parse_usage(u));
                }
                if let Some(text) = v
                    .pointer("/choices/0/delta/content")
                    .and_then(Value::as_str)
                {
                    if !text.is_empty() {
                        *streamed_any = true;
                        content.push_str(text);
                        self.meter
                            .record_stream_tokens((text.len() as u64).div_ceil(4));
                        on_delta(text);
                    }
                }
            }
        }
        let usage = usage.ok_or_else(|| anyhow!("stream ended without usage"))?;
        Ok((content, usage))
    }
}

pub fn parse_usage(u: &Value) -> Usage {
    let n = |p: &str| u.pointer(p).and_then(Value::as_u64).unwrap_or(0);
    Usage {
        input: n("/prompt_tokens"),
        cached: n("/prompt_tokens_details/cached_tokens").max(n("/prompt_cache_hit_tokens")),
        output: n("/completion_tokens"),
    }
}

#[derive(Debug, thiserror::Error)]
#[error("HTTP {status}: {body}")]
pub struct HttpError {
    pub status: u16,
    pub body: String,
}

fn is_retryable(e: &anyhow::Error) -> bool {
    if let Some(h) = e.downcast_ref::<HttpError>() {
        return h.status == 429 || h.status >= 500;
    }
    // Connection, timeout and stream-read errors.
    e.downcast_ref::<BudgetExceeded>().is_none()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_openai_and_deepseek_usage() {
        let u = parse_usage(&json!({"prompt_tokens": 100, "completion_tokens": 7,
            "prompt_tokens_details": {"cached_tokens": 64}}));
        assert_eq!(
            u,
            Usage {
                input: 100,
                cached: 64,
                output: 7
            }
        );
        let u = parse_usage(
            &json!({"prompt_tokens": 10, "completion_tokens": 1, "prompt_cache_hit_tokens": 8}),
        );
        assert_eq!(u.cached, 8);
    }

    #[test]
    fn retry_policy() {
        assert!(is_retryable(&anyhow!(HttpError {
            status: 429,
            body: String::new()
        })));
        assert!(is_retryable(&anyhow!(HttpError {
            status: 502,
            body: String::new()
        })));
        assert!(!is_retryable(&anyhow!(HttpError {
            status: 400,
            body: String::new()
        })));
    }
}

//! Headlines for a market: Google News RSS by default (fast, no key),
//! GDELT, or damcrawler (snippets, sanitized against prompt injection).

use anyhow::{bail, Context, Result};
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use std::str::FromStr;
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Headline {
    pub title: String,
    pub domain: String,
    pub url: String,
    pub seen: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snippet: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NewsSource {
    GoogleNews,
    Gdelt,
    Damcrawler,
    None,
}

impl NewsSource {
    pub fn as_str(&self) -> &'static str {
        match self {
            NewsSource::GoogleNews => "google_news",
            NewsSource::Gdelt => "gdelt",
            NewsSource::Damcrawler => "damcrawler",
            NewsSource::None => "none",
        }
    }
}

impl FromStr for NewsSource {
    type Err = anyhow::Error;
    fn from_str(s: &str) -> Result<Self> {
        Ok(match s {
            "google" | "google_news" => Self::GoogleNews,
            "gdelt" => Self::Gdelt,
            "damcrawler" => Self::Damcrawler,
            "none" => Self::None,
            _ => bail!("unknown news source {s} (google, gdelt, damcrawler, none)"),
        })
    }
}

pub struct News {
    http: reqwest::Client,
    pub source: NewsSource,
}

/// "Will the Fed cut rates in January 2027?" -> "Fed cut rates in January 2027"
pub fn query_from_question(q: &str) -> String {
    let q = q.trim().trim_end_matches('?');
    let lowered = q.to_lowercase();
    let mut out = q;
    for prefix in [
        "will the ",
        "will ",
        "is the ",
        "is ",
        "does ",
        "do ",
        "can ",
        "has ",
        "have ",
        "are ",
    ] {
        if lowered.starts_with(prefix) {
            out = &q[prefix.len()..];
            break;
        }
    }
    out.split_whitespace()
        .filter(|w| {
            !matches!(
                w.to_lowercase().as_str(),
                "be" | "a" | "an" | "by" | "the" | "of"
            )
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn unescape(s: &str) -> String {
    let s = s.trim();
    let s = s
        .strip_prefix("<![CDATA[")
        .and_then(|x| x.strip_suffix("]]>"))
        .unwrap_or(s);
    s.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
}

fn tag<'a>(item: &'a str, name: &str) -> Option<&'a str> {
    let open = format!("<{name}");
    let start = item.find(&open)?;
    let body_start = start + item[start..].find('>')? + 1;
    let end = body_start + item[body_start..].find(&format!("</{name}>"))?;
    Some(&item[body_start..end])
}

/// Parses a Google News RSS document into headlines.
pub fn parse_google_rss(xml: &str, limit: usize) -> Vec<Headline> {
    xml.split("<item>")
        .skip(1)
        .filter_map(|item| {
            let raw_title = unescape(tag(item, "title")?);
            let source = tag(item, "source").map(unescape).unwrap_or_default();
            let title = raw_title
                .strip_suffix(&format!(" - {source}"))
                .map(str::to_owned)
                .unwrap_or(raw_title);
            let seen = tag(item, "pubDate")
                .and_then(|d| DateTime::parse_from_rfc2822(d.trim()).ok())
                .map(|d| d.with_timezone(&Utc).to_rfc3339());
            Some(Headline {
                title,
                domain: source,
                url: tag(item, "link").map(unescape).unwrap_or_default(),
                seen,
                snippet: None,
            })
        })
        .take(limit)
        .collect()
}

impl Default for News {
    fn default() -> Self {
        Self::new(NewsSource::GoogleNews)
    }
}

impl News {
    pub fn new(source: NewsSource) -> Self {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .user_agent("Mozilla/5.0 (compatible; swarm-odds/0.1)")
            .build()
            .expect("http client");
        Self { http, source }
    }

    /// Headlines for `query`, optionally only ones published before `before`
    /// (used by the backtest so agents can't read the outcome).
    pub async fn headlines(
        &self,
        query: &str,
        before: Option<NaiveDate>,
        limit: usize,
    ) -> Result<Vec<Headline>> {
        match self.source {
            NewsSource::None => Ok(vec![]),
            NewsSource::GoogleNews => self.google(query, before, limit).await,
            NewsSource::Gdelt => self.gdelt(query, before, limit).await,
            NewsSource::Damcrawler => {
                if before.is_some() {
                    // Web search can't be time-boxed reliably; fall back for backtests.
                    return self.google(query, before, limit).await;
                }
                damcrawler(query, limit).await
            }
        }
    }

    async fn google(
        &self,
        query: &str,
        before: Option<NaiveDate>,
        limit: usize,
    ) -> Result<Vec<Headline>> {
        let mut q = query.to_owned();
        if let Some(d) = before {
            q.push_str(&format!(" before:{}", d.format("%Y-%m-%d")));
        }
        let url = reqwest::Url::parse_with_params(
            "https://news.google.com/rss/search",
            &[
                ("q", q.as_str()),
                ("hl", "en-US"),
                ("gl", "US"),
                ("ceid", "US:en"),
            ],
        )?;
        let xml = self
            .http
            .get(url)
            .send()
            .await?
            .error_for_status()?
            .text()
            .await?;
        let mut items = parse_google_rss(&xml, 50);
        if let Some(d) = before {
            // `before:` is day-granular and loose; enforce it.
            let cutoff = d.and_hms_opt(0, 0, 0).unwrap().and_utc();
            items.retain(|h| {
                h.seen
                    .as_deref()
                    .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                    .is_some_and(|t| t.with_timezone(&Utc) < cutoff)
            });
        }
        items.sort_by(|a, b| b.seen.cmp(&a.seen));
        items.truncate(limit);
        Ok(items)
    }

    async fn gdelt(
        &self,
        query: &str,
        before: Option<NaiveDate>,
        limit: usize,
    ) -> Result<Vec<Headline>> {
        let mut params = vec![
            ("query".to_owned(), format!("{query} sourcelang:english")),
            ("mode".into(), "artlist".into()),
            ("format".into(), "json".into()),
            ("maxrecords".into(), limit.to_string()),
            ("sort".into(), "datedesc".into()),
        ];
        match before {
            Some(d) => {
                let end = d.and_hms_opt(0, 0, 0).unwrap();
                params.push(("enddatetime".into(), end.format("%Y%m%d%H%M%S").to_string()));
                params.push((
                    "startdatetime".into(),
                    (end - chrono::Duration::days(14))
                        .format("%Y%m%d%H%M%S")
                        .to_string(),
                ));
            }
            None => params.push(("timespan".into(), "7d".into())),
        }
        let url = reqwest::Url::parse_with_params(
            "https://api.gdeltproject.org/api/v2/doc/doc",
            &params,
        )?;
        let v: serde_json::Value = self
            .http
            .get(url)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        Ok(v["articles"]
            .as_array()
            .map(|a| {
                a.iter()
                    .map(|x| Headline {
                        title: x["title"].as_str().unwrap_or_default().to_owned(),
                        domain: x["domain"].as_str().unwrap_or_default().to_owned(),
                        url: x["url"].as_str().unwrap_or_default().to_owned(),
                        seen: x["seendate"].as_str().map(str::to_owned),
                        snippet: None,
                    })
                    .collect()
            })
            .unwrap_or_default())
    }
}

/// Runs the local `damcrawler` CLI. Its output is sanitized for prompt injection.
async fn damcrawler(query: &str, limit: usize) -> Result<Vec<Headline>> {
    let out = tokio::time::timeout(
        Duration::from_secs(60),
        tokio::process::Command::new("damcrawler")
            .args([
                "search",
                query,
                "--limit",
                &limit.to_string(),
                "--sources",
                "news",
                "--json",
            ])
            .stdin(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .output(),
    )
    .await
    .context("damcrawler timed out")?
    .context("running damcrawler (npm i -g damcrawler)")?;
    let text = String::from_utf8_lossy(&out.stdout);
    let json_start = text.find('{').context("no JSON from damcrawler")?;
    let v: serde_json::Value = serde_json::from_str(&text[json_start..])?;
    Ok(v["results"]
        .as_array()
        .map(|a| {
            a.iter()
                .map(|r| {
                    let url = r["url"].as_str().unwrap_or_default().to_owned();
                    let domain = reqwest::Url::parse(&url)
                        .ok()
                        .and_then(|u| {
                            u.host_str()
                                .map(|h| h.trim_start_matches("www.").to_owned())
                        })
                        .unwrap_or_default();
                    Headline {
                        title: unescape(r["title"].as_str().unwrap_or_default()),
                        domain,
                        url,
                        seen: None,
                        snippet: r["description"].as_str().map(unescape),
                    }
                })
                .collect()
        })
        .unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_queries() {
        assert_eq!(
            query_from_question("Will the Fed cut rates in January 2027?"),
            "Fed cut rates in January 2027"
        );
        assert_eq!(
            query_from_question("Will Bitcoin be above $150k by March 31?"),
            "Bitcoin above $150k March 31"
        );
    }

    #[test]
    fn parses_rss() {
        let xml = r#"<rss><channel><item><title>Fed holds rates &amp; signals cuts - Reuters</title>
            <link>https://news.google.com/x</link><pubDate>Wed, 16 Dec 2026 08:00:00 GMT</pubDate>
            <source url="https://reuters.com">Reuters</source></item>
            <item><title>Second</title><link>l</link></item></channel></rss>"#;
        let h = parse_google_rss(xml, 10);
        assert_eq!(h.len(), 2);
        assert_eq!(h[0].title, "Fed holds rates & signals cuts");
        assert_eq!(h[0].domain, "Reuters");
        assert_eq!(h[0].seen.as_deref(), Some("2026-12-16T08:00:00+00:00"));
    }
}

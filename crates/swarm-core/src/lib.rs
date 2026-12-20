//! swarm-core: a swarm of cheap LLM agents pricing prediction markets.
//!
//! - `polymarket`: live and resolved markets from Polymarket's public APIs
//! - `news`: headlines (Google News RSS, GDELT, damcrawler)
//! - `swarm`: personas, blind round, debate round, consensus
//! - `aggregate`: median, IQR, log-odds pooling, scoring rules
//! - `cost`: real token cost from provider usage numbers
//! - `events`: the live event stream for the dashboard

pub mod aggregate;
pub mod cost;
pub mod events;
pub mod llm;
pub mod news;
pub mod persona;
pub mod polymarket;
pub mod swarm;

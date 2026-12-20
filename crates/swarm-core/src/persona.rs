//! Forecaster personas. Diversity of method is what makes a swarm better than
//! one model asked N times.

#[derive(Debug, Clone, Copy)]
pub struct Persona {
    pub id: &'static str,
    pub label: &'static str,
    pub method: &'static str,
}

pub const PERSONAS: &[Persona] = &[
    Persona {
        id: "base_rate",
        label: "Base-Rate Statistician",
        method: "Start from the outside view: how often do events of this kind happen in comparable situations and time windows? Anchor on that base rate, then adjust modestly for specifics.",
    },
    Persona {
        id: "news_hound",
        label: "News Hound",
        method: "Weigh the headlines most. What do the most recent, most credible reports say, and which direction is the news flow moving?",
    },
    Persona {
        id: "contrarian",
        label: "Contrarian",
        method: "Look for the reasons the obvious answer is wrong: overreaction to headlines, wishful thinking, status quo bias, things the crowd is ignoring. Do not be contrarian for its own sake; be calibrated.",
    },
    Persona {
        id: "quant",
        label: "Market Quant",
        method: "Reason about time remaining, how much has to happen for YES, typical volatility of this kind of quantity, and how often deadlines like this are met.",
    },
    Persona {
        id: "domain",
        label: "Domain Expert",
        method: "Reason from the mechanics of the topic itself: who decides, what processes and constraints apply, what the key actors want and can actually do before the deadline.",
    },
    Persona {
        id: "skeptic",
        label: "Resolution Lawyer",
        method: "Read the resolution rules literally. Find the exact condition for YES, edge cases, ambiguous wording and technicalities that make YES harder or easier than it sounds.",
    },
    Persona {
        id: "superforecaster",
        label: "Superforecaster",
        method: "Decompose the question into steps that all must happen, estimate each, combine them, then sanity-check against the base rate. Avoid round numbers unless justified.",
    },
];

pub fn personas(n: usize) -> &'static [Persona] {
    &PERSONAS[..n.clamp(1, PERSONAS.len())]
}

/// Agent letters used inside prompts so agents can address each other.
pub fn letter(i: usize) -> char {
    (b'A' + i as u8) as char
}

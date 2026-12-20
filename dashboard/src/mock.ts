// Built-in mock run: emits events exactly as docs/EVENTS.md describes, at realistic burst rates.
// Deterministic for a given seed, so the same mock run can be captured frame by frame.
import type { SwarmEvent, Usage } from './protocol';

export interface MockOpts {
  seed?: number; markets?: number; agents?: number; concurrency?: number; baseTs?: number;
}

function mulberry32(a: number) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PERSONA_IDS = ['base_rate', 'news_hound', 'contrarian', 'quant', 'domain', 'skeptic', 'superforecaster'];
const MODEL = 'deepseek-v4.1-flash-1214-uncensored';
const PRICING = { input_per_m: 0.0938, cached_input_per_m: 0.003, output_per_m: 0.375 };

const QUESTIONS: [string, string][] = [
  ['Economy', 'Will the Fed cut rates in January 2027?'],
  ['Economy', 'Will US CPI for December come in above 3.0%?'],
  ['Economy', 'Will the ECB hold rates at its next meeting?'],
  ['Economy', 'Will US unemployment print 4.5% or higher in January?'],
  ['Economy', 'Will the 10-year Treasury yield close above 4.5% this month?'],
  ['Economy', 'Will the Bank of Japan hike before March?'],
  ['Economy', 'Will US Q4 GDP growth exceed 2.0%?'],
  ['Economy', 'Will gold close above $4,500 by January 31?'],
  ['Economy', 'Will Brent crude trade below $60 before February?'],
  ['Economy', 'Will the S&P 500 hit a new all-time high in January?'],
  ['Crypto', 'Will Bitcoin close above $150k on December 31?'],
  ['Crypto', 'Will Ethereum trade above $6,000 before February?'],
  ['Crypto', 'Will Solana flip BNB by market cap this quarter?'],
  ['Crypto', 'Will a spot XRP ETF see $1B inflows in its first month?'],
  ['Crypto', 'Will BTC dominance fall below 50% in January?'],
  ['Crypto', 'Will total stablecoin supply pass $400B by March?'],
  ['Crypto', 'Will ETH/BTC close above 0.05 this month?'],
  ['Crypto', 'Will Bitcoin dip below $100k before February?'],
  ['Crypto', 'Will a top-10 exchange halt withdrawals this quarter?'],
  ['Crypto', 'Will Dogecoin trade above $0.50 in January?'],
  ['Tech', 'Will a frontier lab release a new flagship model before February?'],
  ['Tech', 'Will Apple announce a foldable iPhone by June?'],
  ['Tech', 'Will Nvidia close above a $6T market cap this month?'],
  ['Tech', 'Will Starship reach orbit on its next flight?'],
  ['Tech', 'Will a humanoid robot ship to consumers before July?'],
  ['Tech', 'Will the top open-weights model beat 90% on SWE-bench Verified by March?'],
  ['Tech', 'Will Tesla launch unsupervised FSD in a new state in January?'],
  ['Tech', 'Will an AI-generated film gross $50M before June?'],
  ['Tech', 'Will a major cloud have a 6-hour outage this quarter?'],
  ['Tech', 'Will the EU fine a Big Tech firm over €1B in Q1?'],
  ['Politics', 'Will the US government shut down in January?'],
  ['Politics', 'Will the Senate pass the crypto market structure bill by March?'],
  ['Politics', 'Will the UK call a snap election before July?'],
  ['Politics', 'Will the French government survive its next confidence vote?'],
  ['Politics', 'Will Canada hold a federal election in the first half of 2027?'],
  ['Politics', 'Will the debt ceiling be raised before February 15?'],
  ['Politics', 'Will a new Fed chair be confirmed by March?'],
  ['Politics', 'Will Germany approve its 2027 budget in January?'],
  ['Politics', 'Will a US-China tariff deal be signed this quarter?'],
  ['Politics', 'Will turnout in the next state special election exceed 40%?'],
  ['World', 'Will a ceasefire hold through January 31?'],
  ['World', 'Will the WHO declare a new public health emergency by March?'],
  ['World', 'Will OPEC+ announce a production cut in January?'],
  ['World', 'Will the Suez Canal return to normal traffic this quarter?'],
  ['World', 'Will Argentina lift all capital controls by June?'],
  ['World', 'Will a magnitude 7.5+ earthquake occur in January?'],
  ['World', 'Will Turkey cut rates by 250 bps or more next meeting?'],
  ['World', 'Will the yuan trade below 7.0 per dollar this month?'],
  ['Sports', 'Will the Chiefs win the Super Bowl?'],
  ['Sports', 'Will Real Madrid win the Champions League?'],
  ['Sports', 'Will the Thunder finish with the best record in the NBA?'],
  ['Sports', 'Will Arsenal win the Premier League?'],
  ['Sports', 'Will a rookie win NBA MVP votes this season?'],
  ['Sports', 'Will the Australian Open men\'s final go to five sets?'],
  ['Sports', 'Will Verstappen win the opening Grand Prix?'],
  ['Sports', 'Will the Lakers make the playoffs?'],
  ['Sports', 'Will an NFL team finish the season 16-1 or better?'],
  ['Sports', 'Will Inter Miami win the MLS Cup?'],
  ['Science', 'Will 2026 be confirmed as the hottest year on record?'],
  ['Science', 'Will a room-temperature superconductor claim replicate by June?'],
  ['Science', 'Will Artemis III launch before October?'],
  ['Science', 'Will a new GLP-1 pill get FDA approval in Q1?'],
  ['Science', 'Will fusion net-gain be repeated at a second facility this year?'],
  ['Science', 'Will a CRISPR therapy for cholesterol enter phase 3 by March?'],
  ['Culture', 'Will the top film of January gross over $300M domestic?'],
  ['Culture', 'Will GTA VI be delayed again?'],
  ['Culture', 'Will a K-pop act headline Coachella?'],
  ['Culture', 'Will the Best Picture winner be a streaming release?'],
  ['Culture', 'Will a podcast top the Spotify charts for 10 straight weeks?'],
  ['Culture', 'Will a video game adaptation win a Golden Globe?'],
  ['Economy', 'Will US retail sales beat consensus in December?'],
  ['Economy', 'Will the dollar index close above 105 this month?'],
  ['Economy', 'Will China cut its loan prime rate in January?'],
  ['Economy', 'Will US housing starts top 1.4M annualised?'],
  ['Economy', 'Will the UK enter a technical recession by Q2?'],
  ['Crypto', 'Will a US state add Bitcoin to its treasury by March?'],
  ['Crypto', 'Will ETH staking yield drop below 2.5% in Q1?'],
  ['Crypto', 'Will a memecoin enter the top 5 by market cap?'],
  ['Crypto', 'Will Tether publish a full audit before June?'],
  ['Crypto', 'Will on-chain perps volume pass CEX spot in January?'],
  ['Tech', 'Will a 2nm phone chip ship in volume before April?'],
  ['Tech', 'Will a robotaxi service launch in a new country in Q1?'],
  ['Tech', 'Will an AI agent top the App Store charts for a week?'],
  ['Tech', 'Will a quantum computer factor a 64-bit number publicly?'],
  ['Tech', 'Will satellite-to-phone data launch on a major US carrier?'],
  ['Politics', 'Will a third party poll above 15% nationally by June?'],
  ['Politics', 'Will the EU approve the next sanctions package in January?'],
  ['Politics', 'Will Japan dissolve its lower house before April?'],
  ['Politics', 'Will a cabinet secretary resign in January?'],
  ['Politics', 'Will Congress pass a stopgap before the deadline?'],
  ['World', 'Will Panama Canal draft limits be lifted by March?'],
  ['World', 'Will India and the EU sign a trade deal in Q1?'],
  ['World', 'Will a category 5 cyclone make landfall in January?'],
  ['World', 'Will global air traffic set a daily record this month?'],
  ['Sports', 'Will a 16 seed win a game in March Madness?'],
  ['Sports', 'Will the Dodgers sign a 9-figure free agent in January?'],
  ['Sports', 'Will Alcaraz win the Australian Open?'],
  ['Sports', 'Will the Canucks make the playoffs?'],
  ['Science', 'Will a private lander touch down on the Moon in Q1?'],
  ['Culture', 'Will a single album hold #1 for 8 straight weeks?'],
];

const DOMAINS = ['reuters.com', 'bloomberg.com', 'ft.com', 'apnews.com', 'wsj.com', 'coindesk.com', 'theverge.com', 'espn.com', 'nature.com', 'politico.com', 'cnbc.com', 'axios.com'];

const THINK: Record<string, string[]> = {
  base_rate: [
    'Base rate for this class of event over the last 20 instances is roughly {a}%. ',
    'Reference class: similar setups resolved YES {a} of 100 times. ',
    'Adjusting the prior for time to close, {b} days left. ',
    'No strong reason to leave the historical frequency; nudging {c} pts. ',
    'Outside view first. Inside view only moves me a little. ',
  ],
  news_hound: [
    'Three headlines in the last 48h point the same way. ',
    'Wire copy from this morning shifts the picture: sources say talks advanced. ',
    'The most recent report is {b} hours old and not yet priced. ',
    'Coverage volume is up {a}% week over week. ',
    'Two outlets contradict each other; weighting the one with named sources. ',
  ],
  contrarian: [
    'The crowd is anchored on last month. Why would that persist? ',
    'Everyone cites the same headline. That is one data point, not five. ',
    'If the market is right, who is on the other side at {a}%? ',
    'Consensus looks lazy here. Fading it by {c} pts. ',
    'What would have to be true for the opposite outcome? Less than people think. ',
  ],
  quant: [
    'Order book is thin above {a}c; 24h volume ${b}k. ',
    'Price drifted {c} pts on low volume, which is weak evidence. ',
    'Implied odds vs related markets leave a gap of {c} pts. ',
    'Liquidity is deep enough that a mispricing this size is unusual. ',
    'Time decay matters: {b} days to close, theta favours NO. ',
  ],
  domain: [
    'Mechanically, this needs two steps to both happen before the deadline. ',
    'The process has a known timeline; step one usually takes {b} days. ',
    'Incentives of the key actor point one way. ',
    'People underestimate how slow this institution moves. ',
    'On the mechanics alone I get about {a}%. ',
  ],
  skeptic: [
    'Resolution text says "officially announced", not "reported". ',
    'Edge case: a delay past the deadline resolves NO. ',
    'The source of truth is a single website; check its past behaviour. ',
    'Ambiguity in the wording shaves {c} pts off YES. ',
  ],
  superforecaster: [
    'Decompose: P(A) {a}% times P(B given A) about 0.6. ',
    'Fermi check lands within {c} pts of the base rate. ',
    'Staying calibrated: no single headline moves me more than 5 pts. ',
  ],
};

const MSG: Record<string, string[]> = {
  challenge: [
    'You ignore the December dot plot. Why {p}%?',
    'Your base rate uses the wrong reference class.',
    'That headline is three weeks old. It is priced in.',
    '{p}% assumes both steps happen on time. They rarely do.',
    'You are anchoring on the market price, not the evidence.',
    'One source. Named? If not, discount it.',
    'Volume was thin when that move happened. Weak signal.',
  ],
  question: [
    'What would move you below {p}%?',
    'Which of the headlines carries your estimate?',
    'How many days does step one usually take?',
    'Does the resolution rule count a delayed announcement?',
    'What is your prior before the news?',
  ],
  agree: [
    'Agree on the mechanics. I land near {p}% too.',
    'Same read of the resolution text. Moving toward you.',
    'Your base rate matches mine within 2 pts.',
  ],
};

export function generateMockRun(opts: MockOpts = {}): SwarmEvent[] {
  const rnd = mulberry32(opts.seed ?? 7);
  const M = opts.markets ?? 100;
  const N = Math.min(7, opts.agents ?? 5);
  const C = opts.concurrency ?? 9;
  const t0 = opts.baseTs ?? 1797768000000;
  const run_id = 'r_' + Math.floor(rnd() * 0xffff).toString(16).padStart(4, '0');
  const gauss = () => {
    let u = 0, v = 0;
    while (u === 0) u = rnd();
    while (v === 0) v = rnd();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
  const clampP = (p: number) => Math.min(0.985, Math.max(0.015, p));
  const r2 = (x: number) => Math.round(x * 100) / 100;

  const out: SwarmEvent[] = [];
  const push = (ts: number, e: Record<string, unknown>) => out.push({ ts: Math.round(ts), run_id, ...e } as SwarmEvent);

  push(t0, { type: 'run_started', mode: 'scan', markets: M, agents_per_market: N, rounds: 2, models: [MODEL], pricing: PRICING });

  // markets
  const qs = QUESTIONS.slice();
  for (let i = qs.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [qs[i], qs[j]] = [qs[j], qs[i]]; }
  interface MM { id: string; p: number; target: number; q: string; cat: string }
  const markets: MM[] = [];
  for (let i = 0; i < M; i++) {
    const [cat, q0] = qs[i % qs.length];
    const q = i < qs.length ? q0 : q0.replace('?', ` (#${Math.floor(i / qs.length) + 1})?`);
    const p = clampP(rnd() < 0.3 ? rnd() * 0.15 + 0.03 : rnd() < 0.25 ? 0.82 + rnd() * 0.15 : 0.12 + rnd() * 0.7);
    const big = rnd() < 0.28;
    const target = clampP(p + gauss() * (big ? 0.12 : 0.02));
    const id = String(500000 + i * 997 + Math.floor(rnd() * 900));
    markets.push({ id, p: r2(p), target, q, cat });
    push(t0 + 150 + (i / M) * 1700 + rnd() * 60, {
      type: 'market_loaded', market_id: id, question: q, category: cat, market_p: r2(p),
      volume_24h: Math.round(Math.exp(9 + rnd() * 6) * 10) / 10, liquidity: Math.round(Math.exp(8 + rnd() * 5)),
      end_date: new Date(t0 + (3 + rnd() * 60) * 864e5).toISOString().slice(0, 10) + 'T00:00:00Z',
      url: 'https://polymarket.com/event/mock-' + id, image: null,
    });
    push(t0 + 700 + (i / M) * 2600 + rnd() * 500, {
      type: 'news_fetched', market_id: id, source: rnd() < 0.8 ? 'gdelt' : 'damcrawler',
      headlines: Array.from({ length: 2 + Math.floor(rnd() * 4) }, () => ({
        title: 'Mock headline for ' + q.slice(0, 40), domain: pick(DOMAINS), url: 'https://example.com/', seen: new Date(t0 - rnd() * 1728e5).toISOString(),
      })),
    });
  }

  // calls
  interface Call { start: number; end: number; usage: Usage; cost: number }
  const calls: Call[] = [];
  const marketEnd: number[] = [];
  const slots = new Array(C).fill(t0 + 3400);
  let lastEnd = 0;

  const fillText = (persona: string, p: number) =>
    pick(THINK[persona] ?? THINK.domain)
      .replace('{a}', String(Math.round(clampP(p + gauss() * 0.08) * 100)))
      .replace('{b}', String(2 + Math.floor(rnd() * 40)))
      .replace('{c}', String(1 + Math.floor(rnd() * 7)));

  const runCall = (mk: MM, ai: number, round: number, start: number, p: number, msg?: { to: number }) => {
    const persona = PERSONA_IDS[ai];
    const agent_id = `${mk.id}:a${ai + 1}`;
    const latency = 1700 + rnd() * 2600 + (rnd() < 0.08 ? 1800 : 0);
    const end = start + latency;
    if (round === 1) push(start, { type: 'agent_spawned', market_id: mk.id, agent_id, round: 1, persona, model: MODEL });
    // throttled deltas ~every 150 ms, chunks of a running sentence
    let buf = '';
    let msgAt = msg ? start + 500 + rnd() * 700 : -1;
    for (let t = start + 320 + rnd() * 200; t < end - 60; t += 140 + rnd() * 30) {
      if (buf.length < 14) buf += fillText(persona, p);
      const n = 10 + Math.floor(rnd() * 12);
      push(t, { type: 'agent_delta', market_id: mk.id, agent_id, round, text: buf.slice(0, n) });
      buf = buf.slice(n);
      if (msg && msgAt > 0 && t >= msgAt) {
        const r = rnd();
        const kind = r < 0.55 ? 'challenge' : r < 0.85 ? 'question' : 'agree';
        push(t + 20, {
          type: 'agent_message', market_id: mk.id, from: agent_id, to: `${mk.id}:a${msg.to + 1}`, kind,
          text: pick(MSG[kind]).replace('{p}', String(Math.round(p * 100))),
        });
        msgAt = -1;
      }
    }
    const input = 2900 + Math.floor(rnd() * 600) + (round === 2 ? 700 : 0);
    const cached = Math.floor(input * (0.86 + rnd() * 0.1));
    const output = 120 + Math.floor(rnd() * 170);
    const cost = ((input - cached) * PRICING.input_per_m + cached * PRICING.cached_input_per_m + output * PRICING.output_per_m) / 1e6;
    push(end, {
      type: 'agent_estimate', market_id: mk.id, agent_id, round, p: r2(p), confidence: r2(0.45 + rnd() * 0.45),
      rationale: fillText(persona, p).trim() + ' ' + fillText(persona, p).trim(),
      usage: { input, cached, output }, cost_usd: Math.round(cost * 1e8) / 1e8, latency_ms: Math.round(latency),
    });
    calls.push({ start, end, usage: { input, cached, output }, cost });
    return end;
  };

  for (let i = 0; i < M; i++) {
    const mk = markets[i];
    let s = 0;
    for (let k = 1; k < C; k++) if (slots[k] < slots[s]) s = k;
    const start = slots[s] + 120 + rnd() * 300;
    const p1: number[] = [];
    let r1End = 0;
    for (let a = 0; a < N; a++) {
      const bias = PERSONA_IDS[a] === 'contrarian' ? (mk.target - mk.p) * 0.6 + gauss() * 0.05 : 0;
      p1.push(clampP(mk.target + gauss() * 0.085 + bias));
      r1End = Math.max(r1End, runCall(mk, a, 1, start + a * 45 + rnd() * 120, p1[a]));
    }
    const r2Start = r1End + 90;
    const p2: number[] = [];
    let r2End = 0;
    for (let a = 0; a < N; a++) {
      p2.push(clampP(mk.target + (p1[a] - mk.target) * 0.3 + gauss() * 0.018));
      let to = Math.floor(rnd() * (N - 1));
      if (to >= a) to++;
      r2End = Math.max(r2End, runCall(mk, a, 2, r2Start + rnd() * 160, p2[a], { to }));
    }
    const ests = p2.map(r2);
    const sorted = ests.slice().sort((x, y) => x - y);
    const med = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
    const q = (f: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(f * (sorted.length - 1))))];
    const edge = r2(med - mk.p);
    const done = r2End + 40;
    push(done, {
      type: 'market_consensus', market_id: mk.id, swarm_p: r2(med), swarm_p_mean_logodds: r2(clampP(med + (med - 0.5) * 0.06)),
      market_p: mk.p, edge, spread: r2(q(0.75) - q(0.25)), estimates: ests,
      verdict: edge > 0.03 ? 'YES_UNDERPRICED' : edge < -0.03 ? 'NO_UNDERPRICED' : 'FAIR',
      cost_usd: 0,
    });
    marketEnd.push(done);
    slots[s] = done;
    lastEnd = Math.max(lastEnd, done);
  }

  // cost ticks: every ~250 ms plus after every call
  const tEnd = lastEnd + 300;
  const tickTimes: number[] = [];
  for (let t = t0 + 250; t < tEnd; t += 250) tickTimes.push(t);
  for (const c of calls) tickTimes.push(c.end + 1);
  tickTimes.sort((a, b) => a - b);
  const byEnd = calls.slice().sort((a, b) => a.end - b.end);
  const byStart = calls.slice().sort((a, b) => a.start - b.start);
  const mEnds = marketEnd.slice().sort((a, b) => a - b);
  let ie = 0, is = 0, im = 0, usd = 0;
  const tok = { input: 0, cached: 0, output: 0 };
  const recent: { t: number; out: number }[] = [];
  for (const t of tickTimes) {
    while (ie < byEnd.length && byEnd[ie].end <= t) {
      const c = byEnd[ie++];
      usd += c.cost; tok.input += c.usage.input; tok.cached += c.usage.cached; tok.output += c.usage.output;
      recent.push({ t: c.end, out: c.usage.output });
    }
    while (is < byStart.length && byStart[is].start <= t) is++;
    while (im < mEnds.length && mEnds[im] <= t) im++;
    while (recent.length && recent[0].t < t - 2000) recent.shift();
    const inFlight = is - ie;
    const tps = recent.length ? inFlight * (70 + 8 * Math.sin(t / 700)) + recent.reduce((s, r) => s + r.out, 0) * 0.02 : inFlight * 20;
    push(t, {
      type: 'cost_tick', total_usd: Math.round(usd * 1e7) / 1e7, calls: ie, calls_in_flight: inFlight,
      tokens: { ...tok }, tokens_per_sec: Math.round(tps), markets_done: im, markets_total: M,
    });
  }

  out.sort((a, b) => a.ts - b.ts);

  const cons = out.filter((e) => e.type === 'market_consensus') as Extract<SwarmEvent, { type: 'market_consensus' }>[];
  const qOf = new Map(markets.map((m) => [m.id, m.q]));
  const mispriced = cons
    .filter((c) => Math.abs(c.edge) > 0.03)
    .sort((a, b) => Math.abs(b.edge) - Math.abs(a.edge))
    .slice(0, 12)
    .map((c) => ({ market_id: c.market_id, question: qOf.get(c.market_id)!, market_p: c.market_p, swarm_p: c.swarm_p, edge: c.edge, spread: c.spread }));
  push(tEnd + 200, {
    type: 'run_finished', duration_ms: Math.round(tEnd + 200 - t0), total_usd: Math.round(usd * 1e6) / 1e6,
    calls: calls.length, tokens: { ...tok }, mispriced,
  });
  return out;
}

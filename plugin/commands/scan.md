---
description: Scan live Polymarket markets with the swarm and show where it disagrees with the price
argument-hint: "[number of markets] [topic]"
---

Use the swarm-odds MCP tools to scan live prediction markets.

1. Call `scan_markets` with `limit` set to the first number in "$ARGUMENTS" (default 20) and `query` set to any topic words in "$ARGUMENTS" (omit it if there are none).
2. Report: markets scanned, LLM calls, total cost in USD and cost per market, and the cache hit rate.
3. List the markets where the swarm disagrees most with the price: question, market price, swarm probability, gap in points, and the agents' spread. Say plainly that these are disagreements, not trading signals: in the project's backtest the swarm tied the market and did not beat it.
4. Mention that the run can be watched live on http://127.0.0.1:7777.

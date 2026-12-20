# swarm-odds Claude Code plugin

Installs the swarm-odds MCP server and a `/swarm-odds:scan` command.

```
/plugin marketplace add BOBER3r/swarm-odds
/plugin install swarm-odds@swarm-odds
```

Put your key in `~/.swarm-odds/.env` (`COMPUTE_CHEAP_API_KEY=...`), or set `SWARM_API_KEY` for another OpenAI-compatible provider. Then restart Claude Code.

On first start, `bin/swarm-odds-mcp` downloads the release binary for your machine (macOS or Linux, arm64 or x86_64), checks its SHA-256, and caches it in `~/.swarm-odds/bin`. Runs are recorded in `~/.swarm-odds/runs`. Set `SWARM_ODDS_BIN` to use a binary you built yourself. The live dashboard is on http://127.0.0.1:7777 while the server runs.

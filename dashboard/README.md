# swarm-odds dashboard

Live view of a swarm run. Built only against `docs/EVENTS.md`.

```bash
pnpm install
pnpm dev        # http://localhost:5173/?mock=1
pnpm build      # static files in dist/, served by the Rust server at http://127.0.0.1:7777/
```

## Modes (URL parameters)

| URL | what it does |
|---|---|
| `/` | live: snapshot from `GET /api/state`, then `ws://…/events`. Same origin when served from :7777, otherwise `http://127.0.0.1:7777`. Override with `?ws=http://host:port` |
| `/?mock=1` | built-in generator, no server needed. `&markets=100&agents=5&concurrency=9&seed=7&speed=1` |
| `/?replay=<url of a .jsonl>` | plays a recorded run in the page. `&speed=8` |
| `&director=1` | the 26 s video cut (camera script and captions) on top of mock or replay |
| `&capture=1&fps=60` | stops the clock; `window.__swarm.step()` advances one frame (used by `launch/video/capture.mjs`) |
| `&layout=square` or `wide` | force a layout; by default square below a 1.25 aspect ratio |

## Controls

- Hover a market ring to pause its orbit and show its question, prices or status, and edge; click it to pin the focus panel and zoom in.
- Click another ring, a cell in **Markets priced**, or a mispriced-market ticker row to switch markets.
- Click an agent row to pin its market and expand its full rationale, round 1 / round 2 probabilities, and peer messages; click again to collapse.
- Click **← AUTO**, press **Esc**, or click empty space in the scene to clear the pin and resume automatic focus and orbit.
- `director=1` and `capture=1` disable these controls for deterministic video rendering.

## Reading the picture

- A ring is a market; the bright arc is the market price, clockwise from 12 o'clock.
- A comet is an agent, coloured by persona. It flies out of the core when its call starts,
  circles the market while the model writes (the letters it sheds are the `agent_delta` text)
  and locks onto the ring at its estimate.
- In round 2 the agents sit around the market and send each other packets: red = challenge,
  yellow = question, green = agree.
- At consensus the ring gets a second tick (swarm) and a pillar of light. Height = size of the
  gap. Lime = swarm above market, red = swarm below, grey = within 3 points.
- The rim arc is run progress.

## Layout of `src/`

`protocol.ts` event types · `store.ts` state from events · `sources.ts` websocket, replay,
JSONL · `mock.ts` generator · `scene/` WebGL (three.js, instanced batches) · `hud.ts` +
`hud.css` readouts · `overlay.ts` labels drawn over the scene · `director.ts` video cut ·
`main.ts` wiring and camera.

No CSS transitions or timers drive motion: everything moves in `update(dt, t)`, so captures
are frame-exact.

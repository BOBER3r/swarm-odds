# swarm-odds launch video

A 26 s cut of the dashboard, rendered frame by frame from a recorded run. Every number on
screen (agents, markets, calls, tokens, cost, edges, the leaderboard) is read from the run's
events; nothing is typed in by hand.

## Render

```bash
cd ../../dashboard && pnpm install && pnpm build     # the capture serves dashboard/dist
cd ../launch/video && pnpm install                   # playwright 1.65 (uses Chromium build 1255)

node capture.mjs --run ../../runs/<id>.jsonl                                   # out/final-1920x1080.mp4
node capture.mjs --run ../../runs/<id>.jsonl --size 1080x1080                  # out/final-1080x1080.mp4
node capture.mjs --run ../../runs/<id>.jsonl --tag check --shots 0.5,5.4,8.3,15.5,20.5,24.5   # stills in out/shots
node capture.mjs --mock                                                        # draft from the built-in mock run
```

Needs `ffmpeg` on PATH. 1,560 frames at 1920x1080 take about two minutes on an M1 Max.
The capture is deterministic: the page runs with `?capture=1`, which stops its clock, and the
script steps it one frame at a time, so the same run file always gives the same video.

Options: `--size WxH` · `--fps N` (60) · `--crf N` (15) · `--from S --to S` · `--seed N` (mock)
· `--no-director` (plain dashboard, no camera script or captions) · `--tag NAME` (still prefix).

## Timeline (`dashboard/src/director.ts`)

| s | beat |
|---|---|
| 0 – 1.7 | hook: "N AI agents / N live markets" over the field lighting up |
| 1.2 – 7.8 | close-up on one market at about 2x real time: round 1, round 2, consensus |
| 7.8 – 10 | pillar of light = the gap between swarm and market; camera pulls back |
| 10 – 17.5 | the rest of the run, accelerating; the badge shows the replay speed |
| 17.5 – 22.6 | "N markets priced for $X"; every market where swarm and market differ by more than 3 points scrolls past, largest gap first |
| 22.6 – 26 | end card: "N markets priced for $X" with calls and run time under it |

The close-up market is picked from the run: one of the first to start, with the largest gap
among those long enough to play at real time or faster. During round 2 the newest
`agent_message` of that market is quoted above the caption. Captions are in `Director.update`.
The plain dashboard (no `director=1`) keeps a fixed top-8 list at `run_finished`; only the
video cut scrolls.

## Check the live dashboard

```bash
node livecheck.mjs http://127.0.0.1:7777/ 12 1920x1080 out/shots/live.png
```

Opens the page in headless Chromium for 12 s, prints frames per second for each second and
saves a screenshot. Use it while `swarm scan` or `swarm replay <file>` is running.

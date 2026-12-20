#!/usr/bin/env python3
"""Draw the README charts from the recorded runs in runs/.

    python3 docs/assets/charts/make_charts.py

Writes docs/assets/<name>-light.svg and <name>-dark.svg. Standard library only.
Every number drawn is read from runs/*.summary.json or runs/*.jsonl.
"""
import json
import statistics
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
RUNS = ROOT / "runs"
OUT = HERE.parent

SCAN_100 = "r_20261220_104727"
BACKTEST = "r_20261220_104940"
SCAN_299 = "r_20261220_105037"

W = 860
FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif"

# Colours: three categorical slots that pass a colour-blind separation check on both
# backgrounds, plus neutral inks. "surface" is GitHub's page colour in each theme.
THEMES = {
    "light": dict(surface="#ffffff", ink="#191919", ink2="#666666", grid="#e7e7e7", axis="#c2c2c2",
                  s1="#257de0", s2="#f47230", s3="#00b894", neutral="#9a9a9a"),
    "dark": dict(surface="#0d1117", ink="#efefef", ink2="#9c9c9c", grid="#262c36", axis="#474d57",
                 s1="#338ced", s2="#e76624", s3="#00a888", neutral="#7a7a7a"),
}


def summary(run):
    return json.loads((RUNS / f"{run}.summary.json").read_text())


def events(run):
    with open(RUNS / f"{run}.jsonl") as f:
        return [json.loads(line) for line in f if line.strip()]


def esc(s):
    return str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def tw(s, size=12):
    """Rough text width in px for the system sans."""
    return len(str(s)) * size * 0.56


class Svg:
    def __init__(self, h, t, title, subtitle, desc):
        self.h, self.t, self.parts = h, t, []
        self.parts.append(
            f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {h}" width="{W}" height="{h}" '
            f'font-family="{FONT}" role="img" aria-label="{esc(desc)}">'
            f"<title>{esc(title)}</title><desc>{esc(desc)}</desc>"
        )
        self.text(0, 20, title, size=16, weight=600)
        self.text(0, 40, subtitle, size=12.5, fill=t["ink2"])

    def add(self, s):
        self.parts.append(s)

    def text(self, x, y, s, size=12, fill=None, anchor="start", weight=400):
        self.add(
            f'<text x="{x:.1f}" y="{y:.1f}" font-size="{size}" fill="{fill or self.t["ink"]}" '
            f'text-anchor="{anchor}" font-weight="{weight}">{esc(s)}</text>'
        )

    def line(self, x1, y1, x2, y2, stroke, width=1, dash=None):
        d = f' stroke-dasharray="{dash}"' if dash else ""
        self.add(f'<line x1="{x1:.1f}" y1="{y1:.1f}" x2="{x2:.1f}" y2="{y2:.1f}" stroke="{stroke}" stroke-width="{width}"{d}/>')

    def hbar(self, x, y, w, h, fill, round_end=True):
        """Horizontal bar: square at the baseline, 4px rounded at the data end."""
        if w <= 0:
            return
        r = min(4, w / 2) if round_end else 0
        self.add(
            f'<path d="M{x:.1f},{y:.1f} h{w - r:.1f} a{r},{r} 0 0 1 {r},{r} v{h - 2 * r:.1f} '
            f'a{r},{r} 0 0 1 -{r},{r} h-{w - r:.1f} z" fill="{fill}"/>'
        )

    def swatch(self, x, y, fill, label, dot=False):
        if dot:
            self.add(f'<circle cx="{x + 5:.1f}" cy="{y - 4:.1f}" r="5" fill="{fill}"/>')
        else:
            self.add(f'<rect x="{x:.1f}" y="{y - 10:.1f}" width="10" height="10" rx="2" fill="{fill}"/>')
        self.text(x + 16, y, label, size=12, fill=self.t["ink2"])
        return x + 16 + tw(label) + 22

    def save(self, name, theme):
        self.add("</svg>")
        path = OUT / f"{name}-{theme}.svg"
        path.write_text("\n".join(self.parts) + "\n")
        return path


def money(v, digits=4):
    return f"${v:.{digits}f}"


# --------------------------------------------------------------------------- (a) cost split
def chart_cost(theme, t):
    s = summary(SCAN_100)
    price = next(e for e in events(SCAN_100) if e["type"] == "run_started")["pricing"]
    tok = s["tokens"]
    uncached = tok["input"] - tok["cached"]
    c_out = tok["output"] * price["output_per_m"] / 1e6
    c_unc = uncached * price["input_per_m"] / 1e6
    c_cac = tok["cached"] * price["cached_input_per_m"] / 1e6
    c_all_in = tok["input"] * price["input_per_m"] / 1e6
    assert abs(c_out + c_unc + c_cac - s["total_usd"]) < 1e-6
    assert abs(c_out + c_all_in - s["usd_without_cache"]) < 1e-6

    svg = Svg(
        232, t,
        f"Where {money(s['total_usd'])} went: {s['markets_scanned']} markets, {s['calls']:,} LLM calls",
        f"Run {SCAN_100}. Per million tokens: ${price['input_per_m']} input, "
        f"${price['cached_input_per_m']} cached input, ${price['output_per_m']} output.",
        f"Cost split of the 100-market run: output {money(c_out)}, uncached input {money(c_unc)}, "
        f"cached input {money(c_cac)}; without the cache the same tokens cost {money(s['usd_without_cache'])}.",
    )
    x = 0
    for fill, label in ((t["s1"], "Output tokens"), (t["s2"], "Uncached input"), (t["s3"], "Cached input")):
        x = svg.swatch(x, 68, fill, label)

    x0, pw, vmax = 170, 600, 0.16
    sx = lambda v: v / vmax * pw
    top, bh, gap = 92, 24, 26
    for i in range(5):
        v = vmax * i / 4
        svg.line(x0 + sx(v), top - 6, x0 + sx(v), top + 2 * bh + gap + 6, t["grid"])
        svg.text(x0 + sx(v), top + 2 * bh + gap + 24, f"${v:.2f}", size=11.5, fill=t["ink2"], anchor="middle")
    rows = [
        ("Billed", [(c_out, t["s1"]), (c_unc, t["s2"]), (c_cac, t["s3"])], s["total_usd"]),
        ("Same tokens, no cache", [(c_out, t["s1"]), (c_all_in, t["s2"])], s["usd_without_cache"]),
    ]
    for r, (label, segs, total) in enumerate(rows):
        y = top + r * (bh + gap)
        svg.text(x0 - 12, y + bh / 2 + 4, label, anchor="end")
        cx = x0
        for k, (v, fill) in enumerate(segs):
            w = sx(v)
            last = k == len(segs) - 1
            svg.hbar(cx, y, w - (0 if last else 2), bh, fill, round_end=last)
            lab = money(v)
            if w > tw(lab, 11.5) + 14:
                svg.text(cx + 8, y + bh / 2 + 4, lab, size=11.5, fill="#ffffff", weight=600)
            cx += w
        svg.text(cx + 8, y + bh / 2 + 4, money(total), weight=600)
    svg.line(x0, top - 6, x0, top + 2 * bh + gap + 6, t["axis"])
    svg.text(
        0, 222,
        f"Cached input: {tok['cached']:,} tokens, {tok['cached'] / tok['input']:.0%} of all input, "
        f"for {money(c_cac)}. Output is {c_out / s['total_usd']:.0%} of the bill.",
        size=12, fill=t["ink2"],
    )
    return svg.save("cost-split", theme)


# --------------------------------------------------------------------------- (b) throughput
def chart_throughput(theme, t):
    ev = events(SCAN_299)
    s = summary(SCAN_299)
    t0 = ev[0]["ts"]
    ticks = [e for e in ev if e["type"] == "cost_tick"]
    xs = [(e["ts"] - t0) / 1000 for e in ticks]
    dur = s["duration_ms"] / 1000
    svg = Svg(
        432, t,
        f"Throughput during the {s['markets_scanned']}-market run: {s['calls']:,} calls in {dur:.0f} s",
        f"Run {SCAN_299}, one sample every 250 ms (cost_tick events). "
        "Tokens per second is the live estimate from streamed bytes.",
        f"Output tokens per second and calls in flight over the {dur:.0f} second run.",
    )
    x0, pw = 56, 770
    xmax = 320
    sx = lambda v: x0 + v / xmax * pw

    def panel(top, h, ys, ymax, yticks, fill, label, fmt):
        svg.text(x0, top - 10, label, size=12, weight=600)
        sy = lambda v: top + h - v / ymax * h
        for v in yticks:
            svg.line(x0, sy(v), x0 + pw, sy(v), t["grid"] if v else t["axis"])
            svg.text(x0 - 8, sy(v) + 4, fmt(v), size=11.5, fill=t["ink2"], anchor="end")
        pts = " ".join(f"{sx(x):.1f},{sy(y):.1f}" for x, y in zip(xs, ys))
        svg.add(f'<polygon points="{sx(xs[0]):.1f},{sy(0):.1f} {pts} {sx(xs[-1]):.1f},{sy(0):.1f}" fill="{fill}" fill-opacity="0.1"/>')
        svg.add(f'<polyline points="{pts}" fill="none" stroke="{fill}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>')
        i = max(range(len(ys)), key=lambda k: ys[k])
        svg.add(f'<circle cx="{sx(xs[i]):.1f}" cy="{sy(ys[i]):.1f}" r="5" fill="{fill}" stroke="{t["surface"]}" stroke-width="2"/>')
        svg.text(sx(xs[i]) + 10, sy(ys[i]) + 1, f"peak {fmt(ys[i])}", size=12, weight=600)
        return sy

    panel(84, 130, [e["tokens_per_sec"] for e in ticks], 5000, [0, 1000, 2000, 3000, 4000, 5000],
          t["s1"], "Output tokens per second, all streams", lambda v: f"{v:,.0f}")
    sy = panel(268, 110, [e["calls_in_flight"] for e in ticks], 60, [0, 20, 40, 60],
               t["s2"], "LLM calls in flight", lambda v: f"{v:.0f}")
    for v in range(0, xmax + 1, 60):
        svg.line(sx(v), sy(0), sx(v), sy(0) + 5, t["axis"])
        svg.text(sx(v), sy(0) + 20, f"{v} s", size=11.5, fill=t["ink2"], anchor="middle")
    mid = [e for e in ticks if 20 <= (e["ts"] - t0) / 1000 <= dur - 20]
    svg.text(
        0, 424,
        f"Between 20 s and {dur - 20:.0f} s: median {statistics.median(e['tokens_per_sec'] for e in mid):,.0f} tokens/s, "
        f"{statistics.mean(e['calls_in_flight'] for e in mid):.0f} calls in flight on average.",
        size=12, fill=t["ink2"],
    )
    return svg.save("throughput", theme)


# --------------------------------------------------------------------------- (c) backtest
def chart_brier(theme, t):
    s = summary(BACKTEST)
    b = s["backtest"]
    svg = Svg(
        262, t,
        f"Backtest: {b['n']} resolved markets, forecast {b['lead_days']} days before resolution",
        f"Brier score, lower is better. Run {BACKTEST}.",
        f"Brier scores: market {b['brier_market']:.4f}, swarm after debate {b['brier_swarm']:.4f}, "
        f"log-odds mean {b['brier_swarm_logodds']:.4f}, blind round {b['brier_blind']:.4f}.",
    )
    x = svg.swatch(0, 68, t["s2"], "Market price")
    svg.swatch(x, 68, t["s1"], "Swarm")
    rows = [
        ("Market price", b["brier_market"], t["s2"]),
        ("Swarm after debate, median", b["brier_swarm"], t["s1"]),
        ("Swarm after debate, extremized log-odds mean", b["brier_swarm_logodds"], t["s1"]),
        ("Swarm blind round, median", b["brier_blind"], t["s1"]),
    ]
    x0, pw, vmax = 300, 470, 0.26
    sx = lambda v: v / vmax * pw
    top, bh, gap = 90, 20, 14
    bottom = top + len(rows) * (bh + gap) - gap
    for v in (0, 0.05, 0.10, 0.15, 0.20):
        svg.line(x0 + sx(v), top - 6, x0 + sx(v), bottom + 6, t["grid"] if v else t["axis"])
        svg.text(x0 + sx(v), bottom + 24, f"{v:.2f}", size=11.5, fill=t["ink2"], anchor="middle")
    for r, (label, v, fill) in enumerate(rows):
        y = top + r * (bh + gap)
        svg.text(x0 - 12, y + bh / 2 + 4, label, anchor="end")
        svg.hbar(x0, y, sx(v), bh, fill)
        svg.text(x0 + sx(v) + 8, y + bh / 2 + 4, f"{v:.4f}", weight=600)
    svg.line(x0 + sx(0.25), top - 10, x0 + sx(0.25), bottom + 6, t["ink2"], width=1.5, dash="6 4")
    svg.text(x0 + sx(0.25), top - 16, "always answering 50%: 0.25", size=11.5, fill=t["ink2"], anchor="end")
    return svg.save("backtest-brier", theme)


# --------------------------------------------------------------------------- (d) anchoring
def chart_anchoring(theme, t):
    s = summary(SCAN_299)
    rows = [(abs(m["blind_p"] - m["market_p"]) * 100, abs(m["swarm_p"] - m["market_p"]) * 100) for m in s["markets"]]
    closer = [r for r in rows if r[1] < r[0] - 1e-9]
    farther = [r for r in rows if r[1] > r[0] + 1e-9]
    same = [r for r in rows if abs(r[1] - r[0]) <= 1e-9]
    svg = Svg(
        470, t,
        "After the debate, the swarm sits closer to the market price",
        f"One dot per market in the {len(rows)}-market run ({SCAN_299}). "
        "Distance from the market price, in percentage points.",
        f"Scatter of distance from the market price before and after the debate: {len(closer)} of {len(rows)} "
        f"markets ended closer, {len(farther)} farther, {len(same)} at the same distance.",
    )
    x0, top, side, vmax = 56, 66, 360, 100
    sx = lambda v: x0 + v / vmax * side
    sy = lambda v: top + side - v / vmax * side
    for v in (0, 25, 50, 75, 100):
        svg.line(sx(v), top, sx(v), top + side, t["grid"] if v else t["axis"])
        svg.line(x0, sy(v), x0 + side, sy(v), t["grid"] if v else t["axis"])
        svg.text(sx(v), top + side + 18, f"{v}", size=11.5, fill=t["ink2"], anchor="middle")
        svg.text(x0 - 8, sy(v) + 4, f"{v}", size=11.5, fill=t["ink2"], anchor="end")
    svg.line(sx(0), sy(0), sx(100), sy(100), t["ink2"], width=1.5, dash="6 4")
    svg.add(
        f'<text x="{sx(80):.1f}" y="{sy(80) - 8:.1f}" font-size="11.5" fill="{t["ink2"]}" text-anchor="middle" '
        f'transform="rotate(-45 {sx(80):.1f} {sy(80) - 8:.1f})">no change</text>'
    )
    svg.text(x0 + side / 2, top + side + 38, "Blind round: gap to the market price", size=12, fill=t["ink2"], anchor="middle")
    svg.add(
        f'<text x="14" y="{top + side / 2:.1f}" font-size="12" fill="{t["ink2"]}" text-anchor="middle" '
        f'transform="rotate(-90 14 {top + side / 2:.1f})">After the debate: gap to the market price</text>'
    )
    for group, fill in ((closer, t["s1"]), (same, t["neutral"]), (farther, t["s2"])):
        for bx, fy in group:
            svg.add(f'<circle cx="{sx(bx):.1f}" cy="{sy(fy):.1f}" r="4" fill="{fill}" stroke="{t["surface"]}" stroke-width="1.5"/>')

    # the numbers, to the right of the plot
    rx, y = 470, 96
    for group, fill, label in (
        (closer, t["s1"], "ended closer to the market price"),
        (same, t["neutral"], "ended at the same distance"),
        (farther, t["s2"], "ended farther from it"),
    ):
        svg.add(f'<circle cx="{rx + 6}" cy="{y - 9}" r="6" fill="{fill}"/>')
        svg.text(rx + 22, y, f"{len(group)}", size=26, weight=600)
        svg.text(rx + 22 + tw(len(group), 26) + 12, y, label, size=13, fill=t["ink2"])
        y += 44
    y += 10
    mb = statistics.median(r[0] for r in rows)
    mf = statistics.median(r[1] for r in rows)
    svg.text(rx, y, "Median gap to the market price", size=13, weight=600)
    svg.text(rx, y + 22, f"{mb:.1f} points blind, {mf:.1f} points after the debate", size=13, fill=t["ink2"])
    y += 62
    svg.text(rx, y, "Same pattern in the other runs", size=13, weight=600)
    for run, label in ((SCAN_100, "100-market scan"), (BACKTEST, "45-market backtest")):
        ms = summary(run)["markets"]
        n = sum(1 for m in ms if abs(m["swarm_p"] - m["market_p"]) < abs(m["blind_p"] - m["market_p"]) - 1e-9)
        y += 22
        svg.text(rx, y, f"{label}: {n} of {len(ms)} closer", size=13, fill=t["ink2"])
    return svg.save("anchoring", theme)


if __name__ == "__main__":
    for theme, t in THEMES.items():
        for chart in (chart_cost, chart_throughput, chart_brier, chart_anchoring):
            p = chart(theme, t)
            print(f"{p.relative_to(ROOT)}  {p.stat().st_size / 1024:.1f} kB")

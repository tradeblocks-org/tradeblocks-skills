#!/usr/bin/env python3
"""Render the two pictures of a triage overview from overview.json as PNGs.

Optional helper for clients that cannot draw charts themselves.
Usage: python3 render_overview.py overview.json OUTDIR
Needs only matplotlib. Draws what triage-overview.mjs wrote and never computes a check.
"""
import json
import os
import sys

try:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.patches import FancyBboxPatch, Rectangle
except ImportError:
    sys.exit("matplotlib is not installed: pip install matplotlib (or show the overview's text alone)")

INK, MUTED, CARD = "#1f2328", "#59636e", "#f4f6f8"
STATE = {"pass": "#1e8449", "watch": "#b7950b", "cap": "#b7950b", "reject": "#c0392b", "none": "#7f8c8d", "na": "#7f8c8d", "info": "#2a6fdb"}
VERDICT = {"continue": "pass", "unclear": "cap", "reject": "reject"}
SERIES = ["#2a6fdb", "#d9822b"]


def _usd(v):
    return ("-" if round(v) < 0 else "") + f"${abs(v):,.0f}"


def _page(height):
    """A page 8 inches wide, in units of 1/100 inch from the top left."""
    fig = plt.figure(figsize=(8, height / 100), dpi=160)
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_xlim(0, 800)
    ax.set_ylim(height, 0)
    ax.axis("off")
    return fig, ax


def _line(fig, ax, x, y, s, size, room=744, **kw):
    """One line of text; a line wider than `room` gets smaller."""
    t = ax.text(x, y, s, fontsize=size, va="center", **{"color": INK, **kw})
    wide = t.get_window_extent(fig.canvas.get_renderer()).width / fig.dpi * 100
    t.set_fontsize(size * min(1, room / max(wide, 1)))


def checks(data, path):
    step, top, rows = 104, 96, data["checks"]
    notes = [f"* Not counted: the triage stopped at {data['stoppedAt']}."] if any(not c["counted"] for c in rows) else []
    notes += ["[ ] = 95 % interval. When it holds zero, the result may be chance.", f"{data['basis']} {data['notAdvice']}"]
    fig, ax = _page(top + step * len(rows) + 22 * len(notes) + 12)
    _line(fig, ax, 28, 34, data["name"], 21, weight="bold")
    _line(fig, ax, 28, 68, f"Verdict: {data['verdict']}", 15, weight="bold", color=STATE[VERDICT[data["verdict"]]])
    for i, c in enumerate(rows):
        y, colour = top + i * step, STATE[c["state"]]
        ax.add_patch(FancyBboxPatch((20, y), 760, step - 12, boxstyle="round,pad=0,rounding_size=8", fc=CARD, ec="none"))
        ax.add_patch(Rectangle((20, y + 10), 6, step - 32, color=colour, lw=0))
        _line(fig, ax, 42, y + 17, f"{c['id']}  {c['title']}", 13.5, 560, weight="bold")
        _line(fig, ax, 764, y + 17, c["label"] + ("" if c["counted"] else "*"), 12.5, 150, weight="bold", color=colour, ha="right")
        _line(fig, ax, 42, y + 38, c["question"], 10.5, 720, color=MUTED)
        _line(fig, ax, 42, y + 58, c["result"], 12.5, 720, weight="bold")
        _line(fig, ax, 42, y + 78, f"Limit: {c['limit']}" if c["limit"] else "Decides nothing" if c["state"] == "info" else "No limit applied", 10, 720, color=MUTED)
    for i, note in enumerate(notes):
        _line(fig, ax, 28, top + step * len(rows) + 12 + 22 * i, note, 9.5, color=MUTED)
    fig.savefig(path)
    plt.close(fig)


def years(data, path):
    years_, series = data["netPlPerYear"]["years"], data["netPlPerYear"]["series"]
    values = [v for s in series for v in s["netPl"]]
    lo, hi = min(0, *values), max(0, *values)
    left, right, bar, top = (180 if lo < 0 else 90), 690, 22, 132
    step, scale = len(series) * bar + 18, (right - left) / ((hi - lo) or 1)
    fig, ax = _page(top + step * len(years_) + 34)
    up = sum(v > 0 for v in series[0]["netPl"])
    _line(fig, ax, 28, 34, f"{data['name']}: {up} of {len(years_)} years up", 21, weight="bold")
    _line(fig, ax, 28, 66, "Net P&L per year, after costs, by closing day", 11.5, color=MUTED)
    for i, s in enumerate(series):
        _line(fig, ax, 28 + 110 * i, 98, s["name"], 13, weight="bold", color=SERIES[i])
    zero = left - lo * scale
    for k, year in enumerate(years_):
        _line(fig, ax, 28, top + k * step + len(series) * bar / 2, str(year), 13)
        for i, s in enumerate(series):
            v, y = s["netPl"][k], top + k * step + i * bar
            ax.add_patch(Rectangle((zero, y + 1), v * scale, bar - 2, color=SERIES[i], lw=0))
            _line(fig, ax, zero + v * scale + (-6 if v < 0 else 6), y + bar / 2, _usd(v), 10.5, ha="right" if v < 0 else "left", weight="bold")
    ax.plot([zero, zero], [top - 6, top + step * len(years_) - 10], color=INK, lw=1)
    _line(fig, ax, 28, top + step * len(years_) + 12, f"{data['basis']} {data['notAdvice']}", 9.5, color=MUTED)
    fig.savefig(path)
    plt.close(fig)


def main(source, outdir):
    with open(source, encoding="utf-8") as f:
        data = json.load(f)
    plt.rcParams["text.parse_math"] = False  # a line with two $ is no formula
    os.makedirs(outdir, exist_ok=True)
    done = [os.path.join(outdir, "overview-checks.png")]
    checks(data, done[0])
    if data["netPlPerYear"]:
        done.append(os.path.join(outdir, "overview-years.png"))
        years(data, done[1])
    print("\n".join(done))


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])

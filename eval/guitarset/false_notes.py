"""
Why the transcriber's false notes are false, on GuitarSet (after detect.py).

    uv run --project server/transcribe --with mir_eval python eval/guitarset/false_notes.py

Scores notes as the helper gives them and after the arranger's clean-up (too short, out of
range, notes heard twice joined, quiet overtones dropped), then puts each false note in the
first cause that fits it, and shows how precision and recall move with simple thresholds.
"""
import json
import math
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np

OUT = Path(__file__).resolve().parent / "data" / "out"
TOL = 0.05
STANDARD = [64, 59, 55, 50, 45, 40]
OPEN = set(STANDARD)
LOWEST, HIGHEST = 40, 64 + 20
MIN_NOTE_SECONDS = 0.04  # arrange.ts
REPEAT_GAP = 0.03
REPEAT_MODEL = dict(bias=-0.8843, logRise=1.3009, phaseMin=0.7648, phaseMean=1.925, logVelocityRatio=3.9651, threshold=0.2976)
OVERTONES = {12, 19, 24, 28, 31, 34, 36}
TOGETHER = 0.05


# --- the arranger's clean-up (arrange.ts, repeats.ts), before snapping to the grid -------

def join_repeats(notes):
    out, last = [], {}
    m = REPEAT_MODEL
    for n in sorted(notes, key=lambda n: n["start"]):
        prev = last.get(n["pitch"])
        if prev and n["start"] - prev["end"] < REPEAT_GAP and "rise" in n:
            f = [math.log(max(n["rise"], 1e-3)), n["phaseMin"], n["phaseMean"], math.log(max(n["velocity"], 1e-3) / max(prev["velocity"], 1e-3))]
            z = m["bias"] + m["logRise"] * f[0] + m["phaseMin"] * f[1] + m["phaseMean"] * f[2] + m["logVelocityRatio"] * f[3]
            if 1 / (1 + math.exp(-z)) < m["threshold"]:
                prev["end"] = max(prev["end"], n["end"])
                continue
        c = dict(n)
        out.append(c)
        last[n["pitch"]] = c
    return out


def drop_overtones(notes):
    keep = []
    for n in notes:
        together = [m for m in notes if m is not n and abs(m["start"] - n["start"]) < TOGETHER]
        if len(together) <= 2 and any(n["pitch"] - lo["pitch"] in OVERTONES and n["velocity"] < lo["velocity"] * 0.6 for lo in together):
            continue
        keep.append(n)
    return keep


def clean(notes):
    notes = [dict(n) for n in notes if n["end"] - n["start"] >= MIN_NOTE_SECONDS and LOWEST <= n["pitch"] <= HIGHEST]
    return drop_overtones(join_repeats(notes))


# --- matching (as mir_eval: pitch equal, start within 50 ms, one to one) -----------------

def match(truth, est):
    """Indices of est matched to some truth note (closest start first)."""
    pairs = sorted(
        (abs(e["start"] - t["start"]), i, j)
        for i, t in enumerate(truth)
        for j, e in enumerate(est)
        if e["pitch"] == t["pitch"] and abs(e["start"] - t["start"]) <= TOL
    )
    used_t, used_e = set(), set()
    for _, i, j in pairs:
        if i not in used_t and j not in used_e:
            used_t.add(i)
            used_e.add(j)
    return used_t, used_e


def cause(n, truth, matched_truth):
    s, p = n["start"], n["pitch"]
    sounding = lambda t: t["start"] - TOL <= s <= t["end"]
    # A real note's own start, just outside the window.
    if any(t["pitch"] == p and TOL < abs(t["start"] - s) <= 0.15 for t in truth):
        return "timing: real note, start 50-150 ms off"
    if any(t["pitch"] == p and t["start"] < s - TOL and t["end"] > s + REPEAT_GAP for t in truth):
        return "same pitch still ringing (heard twice)"
    if any(t["pitch"] == p and t["start"] < s and t["end"] >= s - 0.3 for t in truth):
        return "same pitch, just ended (tail heard again)"
    near = [t for t in truth if abs(t["start"] - s) <= TOL]
    if any(abs(t["pitch"] - p) in (1, 2) for t in near):
        return "wrong pitch: 1-2 semitones off a note struck then"
    if any(p - t["pitch"] in OVERTONES for t in near):
        return "overtone of a note struck then"
    if any(t["pitch"] - p in (12, 19, 24) for t in near):
        return "below a note struck then (octave/sub-harmonic)"
    if any(p - t["pitch"] in OVERTONES or p - t["pitch"] == 7 for t in truth if sounding(t)):
        return "overtone of a ringing note"
    if any(abs(t["pitch"] - p) in (1, 2) for t in truth if sounding(t)):
        return "wrong pitch: 1-2 semitones off a ringing note"
    if p in OPEN:
        return "open-string pitch, nothing played (sympathetic?)"
    if not any(sounding(t) for t in truth):
        return "in silence (nothing annotated sounding)"
    return "other"


def main() -> None:
    files = sorted((OUT / "det").glob("*.json"))
    tot = Counter()
    causes = {"raw": Counter(), "clean": Counter()}
    by_kind = defaultdict(Counter)
    feats = {"raw": [], "clean": []}  # (velocity, duration, together-count, true?)
    for f in files:
        det = json.loads(f.read_text())
        truth = json.loads((OUT / "gt" / f.name).read_text())["notes"]
        kind = "solo" if f.stem.endswith("solo") else "comp"
        for stage, est in (("raw", det["notes"]), ("clean", clean(det["notes"]))):
            mt, me = match(truth, est)
            tot[stage, "est"] += len(est)
            tot[stage, "hit"] += len(me)
            tot[stage, "ref"] += len(truth)
            by_kind[kind][stage, "est"] += len(est)
            by_kind[kind][stage, "hit"] += len(me)
            by_kind[kind][stage, "ref"] += len(truth)
            for j, n in enumerate(est):
                together = sum(1 for m in est if abs(m["start"] - n["start"]) < TOGETHER)
                feats[stage].append((n["velocity"], n["end"] - n["start"], together, j in me))
                if j not in me:
                    causes[stage][cause(n, truth, mt)] += 1

    print(f"{len(files)} tracks; notes matched by pitch and start (±50 ms), counted over all notes\n")
    for stage in ("raw", "clean"):
        p, r = tot[stage, "hit"] / tot[stage, "est"], tot[stage, "hit"] / tot[stage, "ref"]
        print(f"{stage:5}  precision {p:.3f}  recall {r:.3f}  F {2 * p * r / (p + r):.3f}  ({tot[stage, 'est']} notes, {tot[stage, 'est'] - tot[stage, 'hit']} false)")
        for kind in ("comp", "solo"):
            c = by_kind[kind]
            print(f"   {kind}  precision {c[stage, 'hit'] / c[stage, 'est']:.3f}  recall {c[stage, 'hit'] / c[stage, 'ref']:.3f}")
    for stage in ("raw", "clean"):
        n = sum(causes[stage].values())
        print(f"\nfalse notes by cause ({stage}, {n})")
        for k, v in causes[stage].most_common():
            print(f"  {v:6}  {v / n:5.1%}  {k}")

    v = np.array(feats["clean"], dtype=float)
    vel, dur, tog, ok = v[:, 0], v[:, 1], v[:, 2], v[:, 3].astype(bool)
    hits, ref = ok.sum(), tot["clean", "ref"]
    print("\nafter clean-up: dropping notes below a threshold (precision / recall)")
    for name, x, cuts in (("velocity", vel, [0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5]), ("duration s", dur, [0.06, 0.08, 0.1, 0.12, 0.15])):
        row = []
        for c in cuts:
            keep = x >= c
            row.append(f"{c}: {ok[keep].sum() / keep.sum():.3f}/{ok[keep].sum() / ref:.3f}")
        print(f"  {name:10} " + "  ".join(row))
    print("\nafter clean-up: share false by velocity")
    for lo, hi in ((0, .2), (.2, .3), (.3, .4), (.4, .5), (.5, .7), (.7, 1.01)):
        sel = (vel >= lo) & (vel < hi)
        print(f"  {lo:.1f}-{min(hi, 1):.1f}: {sel.sum():6} notes, {1 - ok[sel].mean():.1%} false")
    print("\nafter clean-up: share false by notes starting together")
    for k in (1, 2, 3, 4, 5, 6):
        sel = (tog == k) if k < 6 else (tog >= 6)
        print(f"  {k}{'+' if k == 6 else ' '}: {sel.sum():6} notes, {1 - ok[sel].mean():.1%} false")


if __name__ == "__main__":
    main()

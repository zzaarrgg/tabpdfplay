"""
Fit the model that tells real notes from false ones (shared/src/transcribe/likely.ts), on
GuitarSet (after detect.py), and write its trees to shared/src/transcribe/likelyModel.ts.

    uv run --project server/transcribe --with mir_eval --with scikit-learn==1.9.1 \
        python eval/guitarset/fit_notes.py [--write PATH] [--dump-features TRACK]

The notes are taken as the arranger has them when it asks the model (arrange.ts): long
enough, in range, notes heard twice joined. Each one's features (as noteFeatures in
likely.ts, kept the same by hand) and whether it matches a played note (pitch, start within
50 ms) train boosted trees. Scores are cross-validated by player: fitted on five, tested on
the sixth. Prints precision and recall at a range of thresholds, before and after the
overtone rule that follows in the arranger, then fits on everyone and writes the model.
"""
import argparse
import json
import math
from collections import defaultdict
from pathlib import Path

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier

import false_notes as fn

OUT = fn.OUT
STANDARD = fn.STANDARD
OVERTONES = fn.OVERTONES
TOGETHER = 0.05
NAMES = [
    "velocity", "logDuration", "loudnessShare", "together", "ringing", "overtoneOf", "octaveBelow",
    "aboveLowest", "logRise", "phaseMin", "phaseMean", "sinceSame", "logVelocityToSame",
    "semitoneOf", "nearby", "velocityToMedian",
]


def prepare(notes, tuning=STANDARD):
    """As arrange.ts before the model: long enough, in range, repeats joined."""
    lo, hi = min(tuning), max(tuning) + 20
    notes = [dict(n) for n in notes if n["end"] - n["start"] >= fn.MIN_NOTE_SECONDS and lo <= n["pitch"] <= hi]
    return fn.join_repeats(notes)


def features(notes, tuning=STANDARD):
    """As noteFeatures in likely.ts. notes: sorted by start."""
    lowest = min(tuning)
    med = float(np.median([n["velocity"] for n in notes])) if notes else 1.0
    rows = []
    last = {}
    for i, n in enumerate(notes):
        s, p, v = n["start"], n["pitch"], n["velocity"]
        together, ringing = [], []
        nearby = 0
        for j, m in enumerate(notes):
            if j == i:
                continue
            if abs(m["start"] - s) < TOGETHER:
                together.append(m)
            elif m["start"] < s - TOGETHER and m["end"] > s:
                ringing.append(m)
            if abs(m["start"] - s) <= 0.5:
                nearby += 1
        sounding = together + ringing
        loud = max([v] + [m["velocity"] for m in sounding])
        overtone_of = max([m["velocity"] for m in sounding if p - m["pitch"] in OVERTONES] + [0.0]) / max(v, 1e-3)
        octave_below = max([m["velocity"] for m in together if m["pitch"] - p in (12, 19, 24)] + [0.0]) / max(v, 1e-3)
        semitone_of = max([m["velocity"] for m in sounding if abs(m["pitch"] - p) in (1, 2)] + [0.0]) / max(v, 1e-3)
        prev = last.get(p)
        since = min(5.0, s - prev["end"]) if prev else 5.0
        to_same = math.log(max(v, 1e-3) / max(prev["velocity"], 1e-3)) if prev else 0.0
        rows.append([
            v,
            math.log(max(n["end"] - s, 1e-3)),
            v / max(loud, 1e-3),
            len(together),
            len(ringing),
            overtone_of,
            octave_below,
            p - lowest,
            math.log(max(n["rise"], 1e-3)),
            n["phaseMin"],
            n["phaseMean"],
            since,
            to_same,
            semitone_of,
            nearby,
            v / max(med, 1e-3),
        ])
        last[p] = n
    return rows


def load():
    data = []
    for f in sorted((OUT / "det").glob("*.json")):
        det = json.loads(f.read_text())
        truth = json.loads((OUT / "gt" / f.name).read_text())["notes"]
        notes = sorted(prepare(det["notes"]), key=lambda n: (n["start"], -n["pitch"]))
        _, me = fn.match(truth, notes)
        data.append((f.stem, f.stem[:2], truth, notes, np.array(features(notes), float), np.array([j in me for j in range(len(notes))])))
    return data


def score(data, probs, thr, overtones):
    hit = est = ref = 0
    for (_, _, truth, notes, _, _), pr in zip(data, probs):
        kept = [n for n, q in zip(notes, pr) if q >= thr]
        if overtones:
            kept = fn.drop_overtones(kept)
        _, me = fn.match(truth, kept)
        hit, est, ref = hit + len(me), est + len(kept), ref + len(truth)
    p, r = hit / max(est, 1), hit / ref
    return p, r, 2 * p * r / (p + r)


def model(**kw):
    return HistGradientBoostingClassifier(max_iter=kw.get("iters", 150), max_leaf_nodes=kw.get("leaves", 15), learning_rate=0.1, random_state=0)


def export(clf, path: Path, thr: float, report: str):
    trees = []
    for (pred,) in clf._predictors:
        nd = pred.nodes
        trees.append([
            [int(x) for x in nd["feature_idx"]],
            [float(x) for x in nd["num_threshold"]],
            [int(x) for x in nd["left"]],
            [int(x) for x in nd["right"]],
            [float(x) for x in nd["value"]],
            [int(x) for x in nd["is_leaf"]],
        ])
    base = float(np.ravel(clf._baseline_prediction)[0])
    body = ",\n".join("  " + json.dumps(t, separators=(",", ":")) for t in trees)
    path.write_text(
        "/**\n * Generated by eval/guitarset/fit_notes.py: don't edit. Boosted trees telling real notes\n"
        " * from false ones, fitted on GuitarSet. Each tree: feature, threshold, left, right, value,\n"
        " * isLeaf per node (node 0 the root); go left when feature <= threshold.\n"
        f" *\n{report} */\n"
        f"export const FEATURES = {json.dumps(NAMES)};\n"
        f"export const BASELINE = {base!r};\n"
        f"/** Keep notes whose chance of being real is at least this. */\n"
        f"export const THRESHOLD = {thr};\n"
        "export const TREES: [number[], number[], number[], number[], number[], number[]][] = [\n"
        f"{body},\n];\n"
    )


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--write", type=Path)
    ap.add_argument("--threshold", type=float, default=0.4)
    ap.add_argument("--iters", type=int, default=150)
    ap.add_argument("--leaves", type=int, default=15)
    ap.add_argument("--dump-features", help="print one track's features as JSON and stop")
    args = ap.parse_args()
    if args.dump_features:
        det = json.loads((OUT / "det" / f"{args.dump_features}.json").read_text())
        notes = sorted(prepare(det["notes"]), key=lambda n: (n["start"], -n["pitch"]))
        print(json.dumps(features(notes)))
        return

    data = load()
    X = np.concatenate([d[4] for d in data])
    y = np.concatenate([d[5] for d in data])
    who = np.concatenate([[d[1]] * len(d[3]) for d in data])
    held = np.zeros(len(y))
    for p in sorted(set(who)):
        te = who == p
        held[te] = model(iters=args.iters, leaves=args.leaves).fit(X[~te], y[~te]).predict_proba(X[te])[:, 1]
    probs, k = [], 0
    for d in data:
        probs.append(held[k : k + len(d[3])])
        k += len(d[3])

    lines = [f"{len(data)} tracks, {len(y)} notes; held-out players; {args.iters} trees of {args.leaves} leaves"]
    lines.append("             with overtone rule      without")
    for thr in [0.0, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.6]:
        a, b = score(data, probs, thr, True), score(data, probs, thr, False)
        lines.append(f"  {thr:.2f}   P {a[0]:.3f} R {a[1]:.3f} F {a[2]:.3f}   P {b[0]:.3f} R {b[1]:.3f} F {b[2]:.3f}")
    by_kind = defaultdict(list)
    for d, pr in zip(data, probs):
        by_kind["solo" if d[0].endswith("solo") else "comp"].append((d, pr))
    for kind, items in sorted(by_kind.items()):
        p, r, f = score([d for d, _ in items], [pr for _, pr in items], args.threshold, True)
        lines.append(f"  {kind} at {args.threshold}: P {p:.3f} R {r:.3f} F {f:.3f}")
    print("\n".join(lines))

    if args.write:
        clf = model(iters=args.iters, leaves=args.leaves).fit(X, y)
        report = "".join(f" * {l}\n" for l in lines)
        export(clf, args.write, args.threshold, report)
        sample = data[0]
        print(json.dumps({"track": sample[0], "proba": [round(float(x), 6) for x in clf.predict_proba(sample[4])[:, 1][:20]]}))
        print(f"wrote {args.write}")


if __name__ == "__main__":
    main()

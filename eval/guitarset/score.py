"""
Score the transcriber's notes on GuitarSet (after detect.py), and fit the model that
joins notes heard twice (shared/src/transcribe/repeats.ts).

    uv run --project server/transcribe --with mir_eval python eval/guitarset/score.py [--lose 0.02]

Prints note precision/recall/F by style, how many false notes are a ringing note heard
again, how well the attack clues tell those from real re-plucks (cross-validated by
player: trained on five, tested on the sixth), and the REPEAT_MODEL values to paste into
repeats.ts, with a threshold that wrongly joins about --lose of real re-plucks.
"""
import argparse
import json
import re
from collections import defaultdict
from pathlib import Path

import mir_eval
import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score

OUT = Path(__file__).resolve().parent / "data" / "out"
GAP = 0.03  # as REPEAT_GAP in repeats.ts
FEATURES = ["logRise", "phaseMin", "phaseMean", "logVelocityRatio"]


def hz(pitches):
    return 440 * 2 ** ((np.asarray(pitches, float) - 69) / 12)


def features(n, prev):  # as repeatFeatures in repeats.ts
    return [np.log(max(n["rise"], 1e-3)), n["phaseMin"], n["phaseMean"], np.log(max(n["velocity"], 1e-3) / max(prev["velocity"], 1e-3))]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--lose", type=float, default=0.02, help="share of real re-plucks it may join")
    args = ap.parse_args()

    groups = defaultdict(lambda: defaultdict(list))
    X, y, player = [], [], []
    false_notes = heard_twice = 0
    for f in sorted((OUT / "det").glob("*.json")):
        track = f.stem
        det, gt = json.loads(f.read_text()), json.loads((OUT / "gt" / f.name).read_text())
        m = re.match(r"(\d+)_(BN|Funk|Jazz|Rock|SS)\d.*_(comp|solo)$", track)
        who, style, kind = m.groups()
        ri = np.array([[n["start"], n["end"]] for n in gt["notes"]])
        rp = hz([n["pitch"] for n in gt["notes"]])
        ei = np.array([[n["start"], max(n["end"], n["start"] + 0.01)] for n in det["notes"]]).reshape(-1, 2)
        ep = hz([n["pitch"] for n in det["notes"]])
        p, r, f1, _ = mir_eval.transcription.precision_recall_f1_overlap(ri, rp, ei, ep, onset_tolerance=0.05, offset_ratio=None)
        for key in ("all", kind, style):
            groups[key]["p"].append(p)
            groups[key]["r"].append(r)
            groups[key]["f"].append(f1)

        matched = {j for _, j in mir_eval.transcription.match_notes(ri, rp, ei, ep, onset_tolerance=0.05, offset_ratio=None)}
        ringing = lambda n: any(g["pitch"] == n["pitch"] and g["start"] < n["start"] - 0.05 and g["end"] > n["start"] + GAP for g in gt["notes"])
        plucked = lambda n: any(g["pitch"] == n["pitch"] and abs(g["start"] - n["start"]) < 0.05 for g in gt["notes"])
        for j, n in enumerate(det["notes"]):
            if j not in matched:
                false_notes += 1
                heard_twice += ringing(n)
        last = {}
        for n in det["notes"]:
            prev = last.get(n["pitch"])
            if prev and n["start"] - prev["end"] < GAP:
                real, ring = plucked(n), ringing(n)
                if real != ring:
                    X.append(features(n, prev))
                    y.append(1 if real else 0)
                    player.append(who)
            last[n["pitch"]] = n

    print(f"{len(groups['all']['f'])} tracks; notes matched by pitch and start (50 ms)")
    print("             precision  recall  F")
    for key in ["all", "comp", "solo", "BN", "Funk", "Jazz", "Rock", "SS"]:
        g = groups[key]
        print(f"  {key:10} {np.mean(g['p']):.3f}      {np.mean(g['r']):.3f}   {np.mean(g['f']):.3f}")
    print(f"false notes {false_notes}, of which a ringing note heard again {heard_twice} ({heard_twice / max(1, false_notes):.0%})")

    X, y, player = np.array(X), np.array(y), np.array(player)
    print(f"repeats: {len(y)} ({y.sum()} real re-plucks, {len(y) - y.sum()} heard twice)")
    # Cross-validated by player.
    held = np.zeros(len(y))
    for who in sorted(set(player)):
        test = player == who
        model = LogisticRegression(max_iter=1000).fit(X[~test], y[~test])
        held[test] = model.predict_proba(X[test])[:, 1]
    real = np.sort(held[y == 1])
    print(f"  AUC {roc_auc_score(y, held):.3f} (held-out players)")
    for lose in sorted({0.01, 0.02, 0.05, args.lose}):
        thr = real[int(lose * len(real))]
        print(f"  joining {lose:.0%} of real re-plucks joins {np.mean(held[y == 0] < thr):.0%} of notes heard twice")
    model = LogisticRegression(max_iter=1000).fit(X, y)
    p = model.predict_proba(X)[:, 1]
    threshold = float(np.sort(p[y == 1])[int(args.lose * (y == 1).sum())])
    values = {"bias": round(float(model.intercept_[0]), 4)}
    values.update({k: round(float(w), 4) for k, w in zip(FEATURES, model.coef_[0])})
    values["threshold"] = round(threshold, 4)
    print("REPEAT_MODEL for repeats.ts:")
    print("  " + json.dumps(values))
    (OUT / "repeat-model.json").write_text(json.dumps(values, indent=2))


if __name__ == "__main__":
    main()

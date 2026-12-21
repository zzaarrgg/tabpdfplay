# /// script
# requires-python = ">=3.11"
# dependencies = ["pyguitarpro>=0.10"]
# ///
"""Pick short passages of GP songs for Ed to record slowly as audio test material.

    uv run scripts/pick-test-passages.py --dir "D:/Teaching Tabs/Source" "Texas Flood" "Pride and Joy" ...

For each song (matched by part of its file name) it chooses the guitar track with the most
lead techniques, then scores every run of whole bars that lasts 30-60 s when played at
the slow tempo: technique variety (bends, vibrato, hammer-ons/pull-offs, slides, double
stops, chords mixed with single notes, position shifts) counts for it, fast notes against
it. Writes every candidate to scripts/out/test-passages.json and prints the best two per song.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

import guitarpro as gp

OUT = Path(__file__).resolve().parent / "out"


def bar_seconds(header, tempo: float) -> float:
    ts = header.timeSignature
    quarters = ts.numerator * 4 / ts.denominator.value
    return quarters * 60 / tempo


def bar_stats(measure) -> dict:
    s = dict(notes=0, bends=0, vibrato=0, legato=0, slides=0, double=0, chords=0, single=0, frets=[], tempo=None)
    for voice in measure.voices:
        for beat in voice.beats:
            mix = beat.effect.mixTableChange
            if mix is not None and mix.tempo is not None and mix.tempo.value > 0:
                s["tempo"] = mix.tempo.value
            played = [n for n in beat.notes if n.type in (gp.NoteType.normal,)]
            if not played:
                continue
            s["notes"] += len(played)
            if len(played) == 1:
                s["single"] += 1
            elif len(played) == 2:
                s["double"] += 1
            else:
                s["chords"] += 1
            for n in played:
                e = n.effect
                s["bends"] += e.bend is not None
                s["vibrato"] += bool(e.vibrato)
                s["legato"] += bool(e.hammer)
                s["slides"] += bool(e.slides)
                if n.value > 0:
                    s["frets"].append(n.value)
    return s


def lead_score(track) -> float:
    total = dict(bends=0, vibrato=0, legato=0, slides=0, notes=0)
    for m in track.measures:
        b = bar_stats(m)
        for k in total:
            total[k] += b[k]
    named = 50 if re.search(r"lead|solo", track.name, re.I) else 0
    return named + total["bends"] * 3 + total["vibrato"] * 2 + total["legato"] + total["slides"] + total["notes"] * 0.01


def windows(song, track, slow: float, lo: float, hi: float) -> list[dict]:
    tempo = float(song.tempo)
    bars = []
    for m in track.measures:
        st = bar_stats(m)
        if st["tempo"]:
            tempo = float(st["tempo"])
        st["seconds"] = bar_seconds(m.header, tempo)
        st["tempo_here"] = tempo
        st["number"] = m.header.number
        st["marker"] = m.header.marker.title if m.header.marker else None
        bars.append(st)
    found = []
    for i in range(len(bars)):
        secs = 0.0
        for j in range(i, len(bars)):
            secs += bars[j]["seconds"] / slow
            if secs > hi:
                break
            if secs < lo:
                continue
            w = bars[i : j + 1]
            tot = {k: sum(b[k] for b in w) for k in ("notes", "bends", "vibrato", "legato", "slides", "double", "chords", "single")}
            if tot["notes"] == 0 or sum(1 for b in w if b["notes"] == 0) > len(w) // 3:
                continue
            frets = [f for b in w for f in b["frets"]]
            span = (min(frets), max(frets)) if frets else (0, 0)
            # Position shifts: bars whose mean fret moves by 3+ from the bar before.
            means = [sum(b["frets"]) / len(b["frets"]) for b in w if b["frets"]]
            shifts = sum(1 for a, b in zip(means, means[1:]) if abs(a - b) >= 3)
            nps = tot["notes"] / (secs * slow)  # notes per second at full speed
            kinds = sum(1 for k in ("bends", "vibrato", "legato", "slides", "double") if tot[k] >= 2)
            mixed = 1 if tot["chords"] >= 2 and tot["single"] >= 8 else 0
            score = (
                3 * (kinds + mixed)
                + min(tot["bends"], 12) * 0.5
                + min(tot["legato"], 12) * 0.3
                + min(tot["slides"], 8) * 0.3
                + min(tot["double"], 10) * 0.3
                + min(shifts, 4) * 0.5
                - max(0.0, nps * slow - 5) * 2  # faster than ~5 notes/s when slowed is hard
            )
            markers = [b["marker"] for b in w if b["marker"]]
            found.append(
                dict(
                    first=w[0]["number"], last=w[-1]["number"], seconds_slow=round(secs, 1), score=round(score, 2),
                    tempo=w[0]["tempo_here"], nps_full=round(nps, 1), frets=span, shifts=shifts, markers=markers, **tot,
                )
            )
    found.sort(key=lambda d: -d["score"])
    picked = []
    for f in found:
        if all(f["last"] < p["first"] or f["first"] > p["last"] for p in picked):
            picked.append(f)
        if len(picked) == 2:
            break
    return picked


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("songs", nargs="+", help="part of each song's file name")
    ap.add_argument("--dir", type=Path, required=True)
    ap.add_argument("--slow", type=float, default=0.7, help="recording speed as a fraction of full tempo")
    ap.add_argument("--min", type=float, default=30)
    ap.add_argument("--max", type=float, default=60)
    args = ap.parse_args()
    files = sorted(p for p in args.dir.iterdir() if p.suffix.lower() in (".gp3", ".gp4", ".gp5"))
    OUT.mkdir(exist_ok=True)
    report = []
    for name in args.songs:
        matches = [p for p in files if name.lower() in p.stem.lower()]
        if not matches:
            print(f"{name}: no GP file")
            continue
        path = matches[0]
        song = gp.parse(str(path))
        tracks = [t for t in song.tracks if not t.isPercussionTrack and len(t.strings) == 6]
        track = max(tracks, key=lead_score)
        best = windows(song, track, args.slow, args.min, args.max)
        tuning = [s.value for s in track.strings]
        report.append(dict(file=path.name, tempo=song.tempo, track=track.name, tuning=tuning, bars=len(track.measures), passages=best))
        print(f"{path.stem} | {song.tempo} bpm | track '{track.name}' | {len(track.measures)} bars")
        for b in best:
            print(
                f"   bars {b['first']}-{b['last']} ({b['seconds_slow']} s slow, {b['tempo']} bpm) frets {b['frets'][0]}-{b['frets'][1]}"
                f" nps {b['nps_full']} bends {b['bends']} vib {b['vibrato']} h/p {b['legato']} sl {b['slides']}"
                f" dbl {b['double']} chords {b['chords']} shifts {b['shifts']} {b['markers']}"
            )
    (OUT / "test-passages.json").write_text(json.dumps(report, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())

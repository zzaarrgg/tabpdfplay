"""
Run the app's transcriber (server/transcribe) on GuitarSet recordings, as the app does,
and save its output next to the annotations:

    data/out/det/<track>.json   the helper's detection (notes with attacks, beats)
    data/out/gt/<track>.json    annotated notes (pitch, start, end, string 1-6 from high
                                e, fret) and beats

    uv run --project server/transcribe --with jams python eval/guitarset/detect.py [--limit N] [--device cpu]

Tracks already done are skipped (delete data/out/det to redo them, e.g. after changing
the helper). About 4 s a track on a laptop CPU; 360 tracks.
"""
import argparse
import json
import sys
import time
from pathlib import Path

import jams

from tabpdfplay_transcribe.cli import transcribe

DATA = Path(__file__).resolve().parent / "data"
STANDARD = [64, 59, 55, 50, 45, 40]  # string 1 (high e) first; GuitarSet is in standard tuning


def ground_truth(path: Path) -> dict:
    j = jams.load(str(path))
    notes = []
    for a in j.search(namespace="note_midi"):
        string = 6 - int(a.annotation_metadata.data_source)  # data_source 0 = low E
        for o in a.data:
            pitch = int(round(o.value))
            notes.append({"start": o.time, "end": o.time + o.duration, "pitch": pitch, "string": string, "fret": pitch - STANDARD[string - 1]})
    beats = j.search(namespace="beat_position")[0].data
    return {
        "notes": sorted(notes, key=lambda n: (n["start"], -n["pitch"])),
        "beats": [o.time for o in beats],
        "timeSignature": [beats[0].value["num_beats"], beats[0].value["beat_units"]],
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int)
    ap.add_argument("--device", default="cpu")
    args = ap.parse_args()
    audio, ann, out = DATA / "audio", DATA / "annotation", DATA / "out"
    if not audio.is_dir():
        print("GuitarSet isn't downloaded: run eval/guitarset/download.py first", file=sys.stderr)
        return 1
    (out / "det").mkdir(parents=True, exist_ok=True)
    (out / "gt").mkdir(parents=True, exist_ok=True)
    files = sorted(audio.glob("*_mic.wav"))[: args.limit]
    t0 = time.monotonic()
    for i, wav in enumerate(files):
        track = wav.name.removesuffix("_mic.wav")
        if (out / "det" / f"{track}.json").exists():
            continue
        (out / "gt" / f"{track}.json").write_text(json.dumps(ground_truth(ann / f"{track}.jams")))
        det = transcribe(wav, None, args.device)
        (out / "det" / f"{track}.json").write_text(json.dumps(det))
        print(f"{i + 1}/{len(files)} {track}: {len(det['notes'])} notes, {time.monotonic() - t0:.0f}s", file=sys.stderr, flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())

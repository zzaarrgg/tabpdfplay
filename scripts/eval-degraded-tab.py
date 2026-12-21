# /// script
# requires-python = ">=3.11"
# dependencies = ["pymupdf>=1.24", "opencv-python-headless>=4.9", "numpy>=1.26", "pyguitarpro>=0.10", "pillow>=10"]
# ///
"""Score the app's image reader on cleaned magazine tab made worse: as it is, at low resolution, and
scan-like (the styles of degrade-golden.py), against each song's Guitar Pro file.

    uv run scripts/eval-degraded-tab.py dev|test|paranoid [--reader <read-tab-pages.ts of another version>] [--pages 3]

The songs are those held out by train-image-digits.py. Prints, for each style, how many beats have the
pitches of the Guitar Pro file, guitar lines only. At most --pages pages a song are read.
"""

import argparse
import importlib.util
import json
import random
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import pymupdf
from PIL import Image

HERE = Path(__file__).resolve().parent
TABS = Path("D:/Teaching Tabs/processed magazine scans")
GP = Path("D:/Teaching Tabs/Source")
SONGS = {
    "dev": {
        "Smashing Pumpkins - Cherub Rock (Guitar World 1993-12)": "The Smashing Pumpkins - Cherub Rock",
        "Metallica - Nothing Else Matters (Total Guitar 2005-08)": "Metallica - Nothing Else Matters",
        "Blink 182 - All The Small Things (Total Guitar 2006-04)": "blink-182 - All the Small Things",
        "Deep Purple - Smoke On The Water (Total Guitar 2006-10)": "Deep Purple - Smoke on the Water",
        "My Chemical Romance - Welcome To The Black Parade (Total Guitar 2007-09)": "My Chemical Romance - Welcome to the Black Parade",
        "Stevie Ray Vaughan - Couldn't Stand The Weather (Total Guitar 2007-04)": "Stevie Ray Vaughan & Double Trouble - Couldn't Stand the Weather",
    },
    "test": {
        "Blue Oyster Cult - Don't Fear The Reaper (Guitar World 1997-08)": "Blue Öyster Cult - (Don't Fear) The Reaper",
        "Cream - Crossroads (Total Guitar 2006-05)": "Cream - Crossroads",
        "The Offspring - Self Esteem (Guitar World 1997-06)": "The Offspring - Self Esteem",
        "Eric Clapton - Layla (Total Guitar 2003-Summer)": "Eric Clapton  - Layla",
        "John Lee Hooker - Boom Boom (Total Guitar 2004-11)": "John Lee Hooker - Boom Boom",
        "Santana - Oye Como Va (Total Guitar 2004-11)": "Santana - Oye Como Va",
        "Slayer - War Ensemble (Total Guitar 2005-01)": "Slayer - War Ensemble",
        "Weezer - Say It Ain't So (Total Guitar 2005-10)": "Weezer - Say It Ain't So",
        "David Bowie - Space Oddity (Total Guitar 2007-06)": "David Bowie - Space Oddity",
        "Red Hot Chili Peppers - Californication (Total Guitar 2007-07)": "Red Hot Chili Peppers - Californication",
        "Radiohead - Paranoid Android (Total Guitar Beginner's Special)": "Radiohead - Paranoid Android",
    },
    "paranoid": {"Black Sabbath - Paranoid (Circus 1992-07)": "Black Sabbath - Paranoid"},
}


def module(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), HERE / f"{name}.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


cmp, worse = module("compare-tab-to-gp"), module("degrade-golden")
STYLES = {"as it is": None, "low-res": worse.lowres, "scan-like": worse.scan}


def score(pages, side, tracks):
    """(beats with the pitches of the Guitar Pro file, beats read, tab lines) of the guitar lines."""
    bass = lambda pi, s: any(abs(t["lines"][0] - s["lines"][0]) < 25 and t["kind"] == "bass" for t in side[pi])
    lines = [(cmp.read_notes(s), s["boxes"][-1]["x1"] - s["boxes"][0]["x0"], s["spacing"]) for pi, ss in enumerate(pages) for s in ss if s["boxes"] and not bass(pi, s)]
    tuning = cmp.pick_tuning(lines, tracks, False)
    same = beats = 0
    for notes, width, spacing in lines:
        q = [b[0] for b in cmp.strikes(notes, tuning, width, spacing)]
        if q:
            _, path = min((cmp.align(q, [b[0] for b in t["beats"]]) for t in tracks if not t["bass"]), key=lambda f: f[0])
            same += sum(v == "same" for *_, v in path)
            beats += len(q)
    return np.array([same, beats, len(lines)])


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("set", choices=SONGS)
    ap.add_argument("--reader", type=Path, default=HERE / "read-tab-pages.ts")
    ap.add_argument("--pages", type=int, default=3)
    ap.add_argument("--json", type=Path, help="write the score of each song here")
    opts = ap.parse_args()
    files = {f.stem.lower(): f for f in GP.glob("*.gp*")}
    missing = [g for g in SONGS[opts.set].values() if g.lower() not in files]
    if missing:
        raise SystemExit(f"no Guitar Pro file for: {missing}")

    def song(item):
        name, gp = item
        info = json.loads((TABS / "review" / f"{name}.json").read_text())["pages"]
        doc = pymupdf.open(TABS / f"{name}.pdf")
        # Evenly spread pages that have guitar tab.
        at = {p["out_page"]: p["staves"] for p in info if p.get("out_page") and any(s["kind"] != "bass" for s in p["staves"])}
        chosen = sorted({sorted(at)[i] for i in np.linspace(0, len(at) - 1, min(opts.pages, len(at))).round().astype(int)})
        doc.select([p - 1 for p in chosen])
        side = [at[p] for p in chosen]
        tracks, out = cmp.gp_tracks(files[gp.lower()]), {}
        with tempfile.TemporaryDirectory() as tmp:
            plain = cmp.render(doc, [{"out_page": k + 1, "staves": s} for k, s in enumerate(side)], Path(tmp))
            jobs = []
            for k, (style, fn) in enumerate(STYLES.items()):
                rng = random.Random(7)
                images = plain
                if fn:
                    images = [Path(tmp) / f"{k}-{f.name}" for f in plain]
                    for f, g in zip(plain, images):
                        fn(Image.open(f).convert("RGB"), rng).save(g)
                done = Path(tmp) / f"{k}.json"
                jobs.append((style, done, subprocess.Popen(["npx", "tsx", str(opts.reader.resolve()), str(done), *map(str, images)], cwd=HERE.parent, shell=True)))
            for style, done, p in jobs:
                if p.wait():
                    raise SystemExit(f"the reader failed on {name}")
                out[style] = score(json.loads(done.read_text()), side, tracks)
        return name, out

    with ThreadPoolExecutor(3) as pool:
        results = dict(pool.map(song, SONGS[opts.set].items()))
    for style in STYLES:
        same, beats, lines = sum(r[style] for r in results.values())
        print(f"{style:10} {same:5} beats as in Guitar Pro, of {beats:5} read ({same / max(beats, 1):6.1%}), on {lines} tab lines")
    if opts.json:
        opts.json.write_text(json.dumps({n: {k: v.tolist() for k, v in r.items()} for n, r in results.items()}, indent=1))


if __name__ == "__main__":
    main()

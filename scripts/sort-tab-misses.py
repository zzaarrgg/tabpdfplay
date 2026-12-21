# /// script
# requires-python = ">=3.11"
# dependencies = ["pymupdf>=1.24", "opencv-python-headless>=4.9", "numpy>=1.26", "onnxruntime>=1.20"]
# ///
"""Sort the beats where a cleaned tab and the Guitar Pro file differ: misread, or really
another transcription?

    uv run scripts/sort-tab-misses.py <misses.json> <review json> <debug folder> [--digits <model>] [--out <sorted.json>]

misses.json comes from compare-tab-to-gp.py --misses, the other two from clean-tab-scans.py
(--debug), which keeps in the review json what the network of tab_digits.py read in the scan:
  misread     it is sure of other frets than the app's reader got from the cleaned page
  doubtful    it is not sure, or there is ink on the strings that nobody could read
  difference  both read the same frets, so the magazine prints something else than Guitar Pro
"""

import argparse
import json
from collections import Counter
from pathlib import Path

import cv2
import numpy as np

import tab_digits


def load(f):
    return cv2.imdecode(np.fromfile(str(f), np.uint8), cv2.IMREAD_GRAYSCALE)


def numbers(digits, sp):
    """Digits joined to frets: [(x, string, fret, sure)]; slides are left out."""
    out = []
    for d in sorted(digits, key=lambda d: (d["string"], d["x0"])):
        a, c, s, g, sure = d["x0"], d["x1"], d["string"], d["glyph"], d["sure"]
        if g == "/" and sure >= tab_digits.SURE:
            continue
        last = out[-1] if out else None
        if last and last["s"] == s and (a + c - last["x0"] - last["x1"]) / 2 < tab_digits.ONE * sp and last["f"] in ("1", "2") and g not in "x/":
            last.update(f=last["f"] + g, x1=c, sure=min(sure, last["sure"]))
        else:
            out.append({"x0": a, "x1": c, "s": s, "f": g, "sure": sure})
    return [((n["x0"] + n["x1"]) / 2, n["s"], n["f"], n["sure"]) for n in out]


def odd_ink(img, rows, x, sp):
    """Ink on the strings at x that is too big for a digit (merged digits, notation) and no
    parenthesis or stroke."""
    a, b = max(0, int(x - 0.45 * sp)), int(x + 0.45 * sp)
    n, _, st, _ = cv2.connectedComponentsWithStats((img[int(rows[0] - 0.4 * sp) : int(rows[-1] + 0.4 * sp), a:b] < 200).astype(np.uint8), connectivity=8)
    return any(h > 1.05 * sp and w > 0.5 * sp and area > 0.3 * w * h for _, _, w, h, area in st[1:n].tolist())


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("misses", type=Path)
    ap.add_argument("review", type=Path)
    ap.add_argument("debug", type=Path)
    ap.add_argument("--out", type=Path)
    opts = ap.parse_args()
    misses = json.loads(opts.misses.read_text())
    pages = [p for p in json.loads(opts.review.read_text())["pages"] if p.get("out_page")]
    cache = {}
    for m in misses:
        key = m["page"], m["line"]
        rows, sp = m["lines"], m["spacing"]
        if key not in cache:
            page = pages[m["page"] - 1]["page"]
            img = load(opts.debug / f"p{page:02d}.png")
            staff = min(pages[m["page"] - 1]["staves"], key=lambda s: abs(s["lines"][0] - rows[0]))
            cache[key] = img, numbers(staff["digits"], sp)
        img, frets = cache[key]
        here = [f for f in frets if abs(f[0] - m["x"]) < 0.55 * sp]
        got = {tuple(t.split(":")) for t in m["read"].split()}
        got = {(int(s), "x" if f == "None" else f) for s, f in got}
        scan = {(s, f) for _, s, f, _ in here}
        live = lambda k: {n for n in k if n[1] != "x"}
        m["scan"] = " ".join(f"{s}:{f}" for s, f in sorted(scan))
        m["sure"] = round(min([v for *_, v in here], default=0), 3)
        if not here or m["sure"] < tab_digits.SURE or odd_ink(img, rows, m["x"], sp):
            m["kind"] = "doubtful"
        else:
            m["kind"] = "difference" if live(got) == live(scan) else "misread"
    for what, pick in (("flagged", lambda m: m["flagged"]), ("on lines that fit no passage", lambda m: m["lost"]), ("same chord, other voicing (not flagged)", lambda m: m["verdict"] == "variation" and not m["lost"])):
        c = Counter(m["kind"] for m in misses if pick(m))
        print(f"{what}: {sum(c.values())} beats; " + ", ".join(f"{k} {c[k]}" for k in ("misread", "doubtful", "difference")))
    if opts.out:
        opts.out.write_text(json.dumps(misses))


if __name__ == "__main__":
    main()

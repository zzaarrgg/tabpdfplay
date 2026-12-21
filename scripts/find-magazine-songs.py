# /// script
# requires-python = ">=3.11"
# dependencies = ["pymupdf>=1.24", "opencv-python-headless>=4.9", "numpy>=1.26"]
# ///
"""Show which pages of a magazine scan hold tab, and which mention a song.

    uv run scripts/find-magazine-songs.py "<magazine.pdf>" "Song 2" "Blur" --work <folder>

Counts the tab staves on every page (with the cleaner's own stave finder) and reads the words
with the OCR built into Windows. Prints the stretches of tab pages and, for each phrase, the
pages it is on. <folder> keeps the page images, words and counts, so a second run is instant.
It only points at pages: look at them before cutting (scripts/cut-magazine-song.py).
"""

import argparse
import difflib
import importlib.util
import json
import re
import subprocess
from concurrent.futures import ProcessPoolExecutor
from itertools import repeat
from pathlib import Path

import cv2
import numpy as np
import pymupdf

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("cleaner", HERE / "clean-tab-scans.py")
cleaner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cleaner)


def scan(src, i, folder):
    cv2.setNumThreads(1)
    page = pymupdf.open(src)[i]
    dpi = 600 * 8.2 * 72 / page.rect.width if page.rect.width > 800 else 600  # odd page sizes
    pix = page.get_pixmap(dpi=int(dpi), colorspace=pymupdf.csGRAY)
    grey = np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.stride)[:, : pix.width]
    small = cv2.resize(grey, None, fx=0.4, fy=0.4, interpolation=cv2.INTER_AREA)
    cv2.imencode(".png", small)[1].tofile(str(folder / f"p{i + 1:03d}.png"))
    flat = cleaner.flatten_paper(grey)
    ink = (flat < cleaner.ink_level(flat)).astype(np.uint8)
    angle = cleaner.skew(ink)
    if abs(angle) > 0.05:
        flat = cleaner.rotate(flat, angle, 255)
        ink = (flat < cleaner.ink_level(flat)).astype(np.uint8)
    staves = cleaner.group_staves(cleaner.find_lines(cleaner.line_ink(flat, cleaner.ink_level(flat))))
    staves = cleaner.name_staves(staves)
    return [sum(s["kind"] == k for s in staves) for k in ("guitar", "bass", "notation")]


def stretches(pages):
    out = []
    for p in pages:
        if out and p - out[-1][1] <= 1:
            out[-1][1] = p
        else:
            out.append([p, p])
    return ", ".join(f"{a}-{b}" if a != b else str(a) for a, b in out)


def plain(text):
    return re.sub(r"[^a-z0-9 ]", "", text.lower()).strip()


def likeness(phrase, line):
    """Best match of the phrase against any stretch of the line of the same length."""
    phrase, line = plain(phrase), plain(line)
    if phrase in line:
        return 1.0
    words, n = line.split(), len(phrase.split())
    spans = [" ".join(words[k : k + n]) for k in range(max(1, len(words) - n + 1))]
    return max(difflib.SequenceMatcher(None, phrase, s).ratio() for s in spans)


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("pdf", type=Path)
    ap.add_argument("phrase", nargs="*")
    ap.add_argument("--work", type=Path, required=True)
    ap.add_argument("--jobs", type=int, default=9)
    opts = ap.parse_args()
    folder = opts.work / opts.pdf.stem
    folder.mkdir(parents=True, exist_ok=True)
    counts, words = folder / "staves.json", folder / "words.json"
    if not counts.exists():
        n = len(pymupdf.open(opts.pdf))
        with ProcessPoolExecutor(opts.jobs) as pool:
            counts.write_text(json.dumps(list(pool.map(scan, repeat(opts.pdf), range(n), repeat(folder)))))
    if not words.exists():
        subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(HERE / "windows-ocr.ps1"), str(folder.resolve()), str(words.resolve())], check=True)
    staves = json.loads(counts.read_text())
    text = json.loads(words.read_text(encoding="utf-8"))
    print(opts.pdf.name)
    tab = [i + 1 for i, (g, b, _) in enumerate(staves) if g + b]
    print("  tab on pages", stretches(tab))
    print("  staves (guitar+bass):", " ".join(f"{p}:{staves[p - 1][0]}+{staves[p - 1][1]}" for p in tab))
    for phrase in opts.phrase:
        hits = []
        for p in range(1, len(staves) + 1):
            lines = text.get(f"p{p:03d}.png") or []
            lines = [lines] if isinstance(lines, str) else lines
            best = max(((likeness(phrase, l), l) for l in lines if l.strip()), default=(0, ""))
            if best[0] >= 0.8:
                hits.append(f"{p}{'*' if p in tab else ''} ({best[1][:60]})")
        print(f"  {phrase!r}: " + ("; ".join(hits) or "not found"))


if __name__ == "__main__":
    main()

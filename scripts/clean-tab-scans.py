# /// script
# requires-python = ">=3.11"
# dependencies = ["pymupdf>=1.24", "opencv-python-headless>=4.9", "numpy>=1.26", "onnxruntime>=1.20"]
# ///
"""Retouch scanned magazine tab so machine readers can read it.

    uv run scripts/clean-tab-scans.py "D:/Teaching Tabs/magazine scans/Song.pdf"
    uv run scripts/clean-tab-scans.py <file.pdf ...> --out <folder> [--pages 1-3,7] [--debug <folder>]

Takes PDFs that hold one song each and writes one cleaned PDF of the same name. Originals
are only read. For every page it
  1. evens out the paper (yellowing, shadows, show-through) and straightens the page;
  2. finds the staves: 6 lines = guitar tab, 4 wide-spaced lines = bass tab, 5 = notation;
  3. reads the rhythm and rests from the notation above each tab staff (tab_rhythm.py), checks
     that every bar adds up, and falls back to the spacing of the frets without notation;
  4. removes notation, chord boxes, photos and solid graphics; keeps tab, lyrics and text;
  5. flattens each tab staff, lifts the frets off the string lines, and redraws strings and
     bar lines in light grey so only the frets are black;
     Frets that a small network reads for certain in the scan are set in clean type
     (tab_digits.py; --no-digits leaves them as printed);
  6. adds a small blank clef box left of each staff, so frets right at its start are read;
  7. crops to the content and scales every page to the same string spacing;
  8. draws the rhythm under each tab staff the way Guitar Pro does (--no-rhythm leaves it out);
  9. redraws slurs and the letters H and P as a small arc from each hammered or pulled-off fret
     to the next, and slides as a short stroke (tab_slurs.py);
 10. redraws bends as an arrow with its size, on one note instead of two (tab_bends.py);
 11. adds all that as a hidden text layer, for the app's PDF text reader (tab_text.py;
     --no-text leaves it out).

The page size is set so that the app, which draws PDFs at 2x, gets the pixels 1:1.
Doubtful pages are listed on screen and in <out>/review/<song>.json, with the reasons.
"""

import argparse
import json
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from itertools import repeat
from pathlib import Path

import cv2
import numpy as np
import pymupdf

import tab_bends
import tab_digits
import tab_rhythm
import tab_slurs
import tab_text

OUT = Path("D:/Teaching Tabs/processed magazine scans")
DPI = 600  # working resolution
APP_SCALE = 2  # web/src/ingest/loadFile.ts PDF_SCALE
SPACING = 32  # string spacing in the output, px
STRETCH = 1.2  # the most a page is widened: Guitar World's digits are narrow, the reader expects wider
DIGIT = 0.665  # width to height of a digit in the output; Total Guitar's are about right as printed
SLACK = 0.3  # how much thicker than the string line (in its thicknesses) a stroke must be to stay
FAINT = 30  # how much darker than the paper beside it a faint staff line must be
LINE_GREY = 212  # lighter than the reader's ink level (200), darker than its layout level (235)


def odd(n):
    return max(3, int(round(n)) | 1)


# --- 1. Paper -----------------------------------------------------------------------


def flatten_paper(grey):
    """Divide by the local paper brightness, then stretch so paper is 255 and ink is 0."""
    small = cv2.resize(grey, None, fx=0.125, fy=0.125, interpolation=cv2.INTER_AREA)
    paper = cv2.morphologyEx(small, cv2.MORPH_CLOSE, np.ones((15, 15), np.uint8))
    paper = cv2.medianBlur(paper, 31)
    paper = cv2.resize(paper, (grey.shape[1], grey.shape[0]), interpolation=cv2.INTER_LINEAR)
    flat = np.clip(grey.astype(np.float32) / np.maximum(paper, 60) * 255, 0, 255)
    lo = float(np.percentile(flat, 0.5))
    return np.clip((flat - lo) / max(1, 235 - lo) * 255, 0, 255).astype(np.uint8)


def ink_level(flat):
    level, _ = cv2.threshold(flat[::2, ::2], 0, 255, cv2.THRESH_OTSU)
    return float(np.clip(level, 110, 170))


def line_ink(flat, level):
    """Ink for finding staff lines: also lines printed or scanned too faintly for `level`,
    as long as they are darker than the paper just above and below them."""
    faint = cv2.morphologyEx(flat, cv2.MORPH_BLACKHAT, np.ones((15, 1), np.uint8)) > FAINT
    return ((flat < level) | faint).astype(np.uint8)


def long_lines(ink, length):
    return cv2.morphologyEx(ink, cv2.MORPH_OPEN, np.ones((1, length), np.uint8))


def rotate(img, angle, fill):
    h, w = img.shape
    m = cv2.getRotationMatrix2D((w / 2, h / 2), angle, 1)
    return cv2.warpAffine(img, m, (w, h), flags=cv2.INTER_CUBIC, borderValue=fill)


def skew(ink):
    """Page angle in degrees: the rotation that makes the long lines' row profile sharpest."""
    s = cv2.resize(long_lines(ink, 60) * 255, None, fx=0.25, fy=0.25, interpolation=cv2.INTER_AREA)

    def sharp(a):
        p = rotate(s, a, 0).sum(axis=1, dtype=np.float64)
        return float(((p[1:] - p[:-1]) ** 2).sum())

    best = max(np.arange(-4, 4.01, 0.25), key=sharp)
    return float(max(np.arange(best - 0.25, best + 0.251, 0.03), key=sharp))


# --- 2. Staves ----------------------------------------------------------------------


class Line:
    """One staff line: its extent and height y(x) as a smooth curve."""

    def __init__(self, x0, x1, fit, thick):
        self.x0, self.x1, self.fit, self.thick = x0, x1, fit, thick

    def y(self, x):
        return np.polyval(self.fit, (np.asarray(x, dtype=np.float64) - self.x0) / 1000)


def find_lines(ink):
    h, w = ink.shape
    runs = long_lines(ink, 45)
    joined = cv2.morphologyEx(runs, cv2.MORPH_CLOSE, np.ones((1, 161), np.uint8))
    n, labels, stats, _ = cv2.connectedComponentsWithStats(joined, connectivity=8)
    out = []
    for i in range(1, n):
        x, y, cw, ch, area = stats[i]
        if cw < 0.12 * w or area / cw > 16:
            continue
        box = (labels[y : y + ch, x : x + cw] == i) & (runs[y : y + ch, x : x + cw] > 0)
        count = box.sum(axis=0)
        cols = np.nonzero(count)[0]
        ys = (box * np.arange(ch)[:, None]).sum(axis=0)[cols] / count[cols] + y
        keep = np.ones(len(cols), bool)
        for _ in range(3):
            fit = np.polyfit(cols[keep] / 1000, ys[keep], 3 if cw > 1200 else 1)
            off = np.abs(np.polyval(fit, cols / 1000) - ys)
            keep = off < max(2, 2.5 * np.median(off))
        out.append(Line(x, x + cw, fit, float(np.median(count[cols]))))
    return join_lines(out)


def join_lines(lines, gap=240, off=5):
    """Put together the parts of a line that is broken, e.g. by frets close together."""
    lines = sorted(lines, key=lambda l: l.x0)
    i = 0
    while i < len(lines):
        a = lines[i]
        for b in lines[i + 1 :]:
            if not -20 < b.x0 - a.x1 < gap:
                continue
            # Run both on, straight, to the middle of the gap.
            mid, reach = (a.x1 + b.x0) / 2, 500
            xa, xb = np.linspace(max(a.x0, a.x1 - reach), a.x1, 9), np.linspace(b.x0, min(b.x1, b.x0 + reach), 9)
            meet = [np.polyval(np.polyfit(xs - mid, l.y(xs), 1), 0) for l, xs in ((a, xa), (b, xb))]
            if abs(meet[0] - meet[1]) > off:
                continue
            xs = np.concatenate([np.arange(l.x0, l.x1, 20) for l in (a, b)])
            ys = np.concatenate([l.y(np.arange(l.x0, l.x1, 20)) for l in (a, b)])
            parts = a.x1 - a.x0, b.x1 - b.x0
            fit = np.polyfit((xs - a.x0) / 1000, ys, 3 if b.x1 - a.x0 > 1200 else 1)
            lines[i] = Line(a.x0, b.x1, fit, float(np.average([a.thick, b.thick], weights=parts)))
            lines.remove(b)
            break
        else:
            i += 1
    return lines


def lost_staves(staves, lines, runs, tab):
    """Tab staves with one or more strings cut to pieces by frets: where a whole line and five
    more rows at the known string spacing all have some line on them."""
    width = np.median([s["ls"][0].x1 - s["ls"][0].x0 for s in staves if s["n"] == 6])
    good = [s for s in staves if s["n"] == 6 or (s["n"] == 5 and s["spacing"] < 0.82 * tab)]
    taken = [(s["ls"][0], s["ls"][-1]) for s in good]
    found = []
    for l in lines:
        if abs(l.x1 - l.x0 - width) > 0.05 * width:
            continue
        xs = np.arange(l.x0, l.x1, 4)
        ys, reach = l.y(xs), int(0.08 * tab)
        mid = len(xs) // 2
        if any(t.y(xs[mid]) - 5 < ys[mid] < b.y(xs[mid]) + 5 for t, b in taken):
            continue

        def cover(j):
            rows = np.round(ys + j * tab).astype(int)
            if rows.min() < reach or rows.max() >= len(runs) - reach:
                return 0
            return float(np.mean(np.any([runs[rows + d, xs] for d in range(-reach, reach + 1)], axis=0)))

        rows = {j: cover(j) for j in range(-6, 7)}
        for top in range(-5, 1):
            six = [rows[j] for j in range(top, top + 6)]
            if min(six) > 0.12 and sum(six) > 3.5 and max(rows[top - 1], rows[top + 6]) < 0.12:
                found.append((sum(six), l, top))
    out = []
    for _, l, top in sorted(found, key=lambda f: -f[0]):
        ls = [Line(l.x0, l.x1, np.append(l.fit[:-1], l.fit[-1] + j * tab), l.thick) for j in range(top, top + 6)]
        x = (l.x0 + l.x1) / 2
        if all(ls[0].y(x) > b.y(x) or ls[-1].y(x) < t.y(x) for t, b in taken):
            taken.append((ls[0], ls[-1]))
            out.append({"n": 6, "spacing": float(tab), "inferred": 0, "ls": ls})
    # What was made of their lines before goes.
    x = width / 2
    kept = [s for s in staves if not any(o["ls"][0].y(x) - 5 < l.y(x) < o["ls"][-1].y(x) + 5 for o in out for l in s["ls"])]
    return kept + out


def group_staves(lines, runs=None):
    """Chains of evenly spaced lines that overlap sideways."""
    lines = sorted(lines, key=lambda l: float(l.y((l.x0 + l.x1) / 2)))
    used, staves = set(), []

    def gap(a, b):
        x0, x1 = max(a.x0, b.x0), min(a.x1, b.x1)
        if x1 - x0 < 0.6 * min(a.x1 - a.x0, b.x1 - b.x0):
            return None
        return float(np.mean(b.y(np.linspace(x0, x1, 9)) - a.y(np.linspace(x0, x1, 9))))

    options = []
    for i, a in enumerate(lines):
        for j in range(i + 1, len(lines)):
            g = gap(a, lines[j])
            if g is None or g < 14:
                continue
            if g > 110:
                break
            chain, inferred, last = [i, j], 0, lines[j]
            spacing = g
            while len(chain) + inferred < 7:
                found = None
                for k in range(chain[-1] + 1, len(lines)):
                    e = gap(last, lines[k])
                    if e is None:
                        continue
                    if abs(e - spacing) < 0.14 * spacing:
                        found = (k, 0)
                        break
                    if abs(e - 2 * spacing) < 0.14 * spacing and len(chain) >= 3 and not inferred:
                        found = found or (k, 1)
                    if e > 2.2 * spacing:
                        break
                if not found:
                    break
                inferred += found[1]
                chain.append(found[0])
                last = lines[found[0]]
                span = gap(a, last)
                if span is None:
                    chain.pop()
                    break
                spacing = span / (len(chain) + inferred - 1)
            # A ledger line or beam can add a short extra line at either end: offer the
            # chain at every size, and let equal lengths decide.
            while len(chain) >= 4:
                size = len(chain) + inferred
                if size in (4, 5, 6):
                    starts = [lines[k].x0 for k in chain]
                    ends = [lines[k].x1 for k in chain]
                    if size == 6 and len(chain) == 6:
                        # A string crowded with frets is cut short; the outer ones show the
                        # staff's width, and that a ledger line or beam was not added.
                        most = sorted(range(6), key=lambda k: starts[k] - ends[k])[:5]
                        if 0 in most and 5 in most:
                            starts, ends = [starts[k] for k in most], [ends[k] for k in most]
                    ragged = (np.ptp(starts) + np.ptp(ends)) / max(1, max(ends) - min(starts))
                    # Full lines left out between its own: every other line of the notation.
                    width = np.median([lines[k].x1 - lines[k].x0 for k in chain])
                    passed = [k for k in range(chain[0], chain[-1]) if k not in chain and lines[k].x1 - lines[k].x0 > 0.9 * width]
                    if len(passed) < 2:
                        options.append((ragged > 0.1, -size, inferred, ragged, chain[:], spacing))
                chain.pop()
                if inferred and gap(a, lines[chain[-1]]) / (len(chain) - 1) < 1.1 * spacing:
                    inferred = 0
    for ragged, neg, inferred, _, chain, spacing in sorted(options, key=lambda o: o[:4]):
        if used & set(chain) or (ragged and -neg < 5):
            continue
        used |= set(chain)
        ls = [lines[k] for k in chain]
        staves.append({"n": -neg, "spacing": spacing, "inferred": inferred, "ls": ls})
    # A tab staff whose top or bottom string is in pieces, cut up by frets, has five lines so far.
    tab = [s["spacing"] for s in staves if s["n"] == 6 and not s["inferred"]]
    tab = np.median([x for x in tab if x >= 0.75 * max(tab)]) if tab else 0
    for s in staves:
        if s["n"] != 5 or s["inferred"] or abs(s["spacing"] - tab) > 0.1 * tab:
            continue
        found = []
        for edge, side in ((s["ls"][0], -1), (s["ls"][-1], 1)):
            parts = [(k, g * side) for k, l in enumerate(lines) if k not in used and (g := gap(edge, l)) is not None and abs(g * side - s["spacing"]) < 0.14 * s["spacing"]]
            wide = [lines[k].x1 - lines[k].x0 for k, _ in parts]
            if sum(wide) > 0.5 * (edge.x1 - edge.x0):
                fit = np.array(edge.fit, float)
                fit[-1] += side * np.average([g for _, g in parts], weights=wide)
                found.append((sum(wide), side, Line(edge.x0, edge.x1, fit, edge.thick), [k for k, _ in parts]))
        if found:
            _, side, line, parts = max(found, key=lambda f: f[0])
            used |= set(parts)
            s["n"], s["ls"] = 6, [line] + s["ls"] if side < 0 else s["ls"] + [line]
    if tab and runs is not None:
        staves = lost_staves(staves, lines, runs, tab)
    for s in staves:
        ls = s["ls"]
        # Frets close to an end cut strings short there: two that reach further are enough.
        s["x0"], s["x1"] = int(np.median([l.x0 for l in ls])), int(np.median([l.x1 for l in ls]))
        x0, x1 = sorted(l.x0 for l in ls)[1], sorted(l.x1 for l in ls)[-2]
        s["x0"] = int(x0) if s["x0"] - x0 > 2 * s["spacing"] else s["x0"]
        s["x1"] = int(x1) if x1 - s["x1"] > 2 * s["spacing"] else s["x1"]
        s["top"], s["bot"] = ls[0], ls[-1]
        mid = (s["x0"] + s["x1"]) / 2
        s["y0"], s["y1"] = float(ls[0].y(mid)), float(ls[-1].y(mid))
        s["thick"] = float(np.median([l.thick for l in ls]))
    return sorted(staves, key=lambda s: (s["y0"], s["x0"]))


def name_staves(staves):
    """Notation is drawn much tighter than tab; that tells a 4/5-line find apart."""
    five = [s["spacing"] for s in staves if s["n"] == 5]
    six = [s["spacing"] for s in staves if s["n"] == 6]
    six = [x for x in six if x >= 0.75 * max(six)]
    notation = float(np.median(five)) if five else 0
    tab = float(np.median(six)) if six else 0
    for s in staves:
        if s["n"] == 6 and s["spacing"] < 0.75 * max(x["spacing"] for x in staves if x["n"] == 6):
            s["kind"] = "notation"  # five lines and a ledger line or beam
            continue
        wide = (tab and s["spacing"] > 0.82 * tab) or (notation and s["spacing"] > 1.3 * notation)
        if not tab and not notation:
            wide = s["spacing"] > 45  # nothing to compare with: 1.9 mm is too wide for notation
        if s["n"] == 6:
            s["kind"] = "guitar"
        elif s["n"] == 4:
            alike = notation and abs(s["spacing"] - notation) < 0.12 * notation  # its fifth line was not found
            s["kind"] = "bass" if wide else "notation" if alike else "unknown"
        else:
            s["kind"] = "unknown" if tab and s["spacing"] > 0.82 * tab and tab > 1.2 * notation else "notation"
    return staves


# --- 3. What to keep around the staves ------------------------------------------------


def remove_graphics(ink, grey, staves, ns):
    """Ink mask without notation, chord boxes, photos and solid blocks. `ns` is the
    notation line spacing, which also sets the size text can have."""
    h, w = ink.shape
    tabs = [s for s in staves if s["kind"] in ("guitar", "bass")]
    notation = [s for s in staves if s["kind"] == "notation"]
    ink = ink.copy()
    # A solid bar with white lettering: turn it into black on white.
    titles = np.zeros((h, w), bool)
    dark = (cv2.GaussianBlur(grey, (5, 5), 0) < 0.55 * np.percentile(grey[::8, ::8], 80)).astype(np.uint8)
    solid = cv2.morphologyEx(dark, cv2.MORPH_OPEN, np.ones((odd(0.6 * ns), odd(1.5 * ns)), np.uint8))
    solid = cv2.morphologyEx(solid, cv2.MORPH_CLOSE, np.ones((odd(ns), odd(8 * ns)), np.uint8))
    n, _, stats, _ = cv2.connectedComponentsWithStats(solid)
    for x, y, cw, ch, area in stats[1:n]:
        if not (1.2 * ns < ch < 7 * ns and cw > 8 * ch and area > 0.8 * cw * ch):
            continue
        if any(y < s["y1"] and y + ch > s["y0"] for s in staves):
            continue
        m = int(0.4 * ns)
        box = grey[y : y + ch, x : x + cw]
        level, _ = cv2.threshold(box, 0, 255, cv2.THRESH_OTSU)
        lettering = (box > level).astype(np.uint8)
        # White that reaches the edge of the bar is paper, not lettering.
        k, lab, st, _ = cv2.connectedComponentsWithStats(lettering, connectivity=8)
        inside = (st[:, 0] > 1) & (st[:, 1] > 1) & (st[:, 0] + st[:, 2] < cw - 1) & (st[:, 1] + st[:, 3] < ch - 1) & (st[:, 3] > 0.35 * ns)
        inside[0] = False
        # Clear the bar and its ragged edge, but not text printed close to it.
        around = ink[max(0, y - m) : y + ch + m, max(0, x - m) : x + cw + m]
        _, parts = cv2.connectedComponents(around, connectivity=8)
        bar = parts[y - max(0, y - m) :, x - max(0, x - m) :][:ch, :cw]
        around[np.isin(parts, np.unique(bar))] = 0
        ink[y : y + ch, x : x + cw] = inside[lab]
        titles[y : y + ch, x : x + cw] = True

    # Systems are joined by a vertical line at their left end: cut it just above and below
    # each tab staff, so the notation it leads to comes away on its own.
    for t in tabs:
        a, b = max(0, int(t["x0"] - ns)), int(t["x0"] + 0.5 * ns)
        for edge in (t["y0"] - 0.8 * t["spacing"], t["y1"] + 0.8 * t["spacing"]):
            ink[int(edge) - 3 : int(edge) + 4, a:b] = 0

    n, labels, stats, _ = cv2.connectedComponentsWithStats(ink, connectivity=8)
    x, y, cw, ch, area = (stats[:, k].astype(np.float64) for k in range(5))
    cx, cy = x + cw / 2, y + ch / 2
    keep = np.ones(n, bool)
    keep[0] = False
    keep[area < 0.05 * ns * ns / 4] = False  # specks

    in_tab = np.zeros(n, bool)
    for s in tabs:
        sp = s["spacing"]
        in_tab |= (cx > s["x0"] - sp) & (cx < s["x1"] + sp) & (y + ch > s["y0"] - 0.6 * sp) & (y < s["y1"] + 0.6 * sp)
    letter = (ch > 0.55 * ns) & (ch < 2.3 * ns) & (cw < 2.2 * ch) & (cw < 3 * ns)
    # Lyric extenders and ending brackets: nearly all their ink is in one thin row.
    rule = np.zeros(n, bool)
    for i in np.nonzero((cw > 4 * ns) & (ch < 2 * ns) & (area < 0.35 * cw * ns))[0]:
        rows = (labels[int(y[i]) : int(y[i] + ch[i]), int(x[i]) : int(x[i] + cw[i])] == i).sum(axis=1)
        rule[i] = np.convolve(rows, np.ones(odd(0.3 * ns))).max() > 0.75 * area[i]
    title = titles[np.clip(cy, 0, h - 1).astype(int), np.clip(cx, 0, w - 1).astype(int)]
    big = (ch > 2.6 * ns) & ~rule & ~title
    # A frame drawn round a whole staff (a boxed fill).
    for s in tabs:
        frame = (y < s["y0"] - s["spacing"]) & (y + ch > s["y1"] + 0.6 * s["spacing"])
        frame &= (x < s["x0"] - 0.3 * s["spacing"]) & (x + cw > s["x1"] + 0.3 * s["spacing"])
        keep[frame] = False
        in_tab &= ~frame
    # What is left of the line that joined the staff to its notation.
    for s in tabs:
        stub = (np.abs(cx - s["x0"]) < 0.6 * ns) & (cw < 0.5 * ns) & (ch > 2 * cw)
        stub &= ((y + ch < s["y0"] + 2) & (y > s["y0"] - 1.2 * s["spacing"])) | ((y > s["y1"] - 2) & (y + ch < s["y1"] + 1.2 * s["spacing"]))
        keep[stub] = False
    # Chord boxes and photos: big ink away from the tab, with the marks right around it.
    for i in np.nonzero(big & ~in_tab)[0]:
        keep[i] = False
        if cw[i] < 12 * ns and ch[i] < 12 * ns:
            m = 1.2 * ns
            near = (x > x[i] - m) & (x + cw < x[i] + cw[i] + m) & (y > y[i] - m) & (y + ch < y[i] + ch[i] + m)
            keep[near & ~in_tab & (ch < 1.0 * ns)] = False

    # Letters with another letter beside them on the same baseline make a word.
    word = np.zeros(n, bool)
    idx = np.nonzero(letter)[0]
    for i in idx:
        d = np.maximum(x[idx] - (x[i] + cw[i]), x[i] - (x[idx] + cw[idx]))
        overlap = np.minimum(y[idx] + ch[idx], y[i] + ch[i]) - np.maximum(y[idx], y[i])
        level = overlap > 0.6 * np.minimum(ch[idx], ch[i])
        word[i] = bool(((d < 0.7 * ns) & level & (idx != i)).any())
    words = cv2.dilate((letter & keep & ~in_tab)[labels].astype(np.uint8), np.ones((odd(1.2 * ns), odd(1.2 * ns)), np.uint8))
    at = words[np.clip(cy, 0, h - 1).astype(int), np.clip(cx, 0, w - 1).astype(int)] > 0
    word |= at & (ch < 0.6 * ns) & (cw < 0.6 * ns)  # full stops, hyphens, dots on an i

    for s in notation:
        x0, x1, y0, y1 = s["x0"] - 2 * ns, s["x1"] + 2 * ns, s["y0"], s["y1"]
        across = (x < x1) & (x + cw > x0)
        # The staff itself and everything joined to it (notes, stems, beams, ledger lines).
        keep[across & (y < y1 + 0.5 * ns) & (y + ch > y0 - 0.5 * ns) & ~in_tab] = False
        # Loose pieces below it, down to the tab: ties, accidentals, vibrato.
        below = [t["y0"] - 2.3 * t["spacing"] for t in tabs if t["y0"] > y1 and t["x0"] < s["x1"] and t["x1"] > s["x0"]]
        limit = min([*below, y1 + 9 * ns])
        zone = across & (cy > y1) & (y + ch < limit) & ~in_tab
        keep[zone & ~word] = False
        # Loose pieces just above it: only text stays.
        zone = across & (cy < y0) & (cy > y0 - 5 * ns) & ~in_tab
        chord = letter & (ch > 1.15 * ns) & (cw < 1.1 * ch)
        keep[zone & ~word & ~rule & ~chord] = False
    # The same where the notation staff itself was not found: higher above a tab staff than
    # bends reach, only text stays.
    chord = letter & (ch > 1.15 * ns) & (cw < 1.1 * ch)
    for t in tabs:
        before = [o["y1"] + o["spacing"] for o in staves if o["y1"] < t["y0"] and o["x0"] < t["x1"] and o["x1"] > t["x0"]]
        zone = (cy > max([*before, t["y0"] - 20 * ns])) & (y + ch < t["y0"] - 3.6 * t["spacing"]) & (x < t["x1"]) & (x + cw > t["x0"])
        keep[zone & ~in_tab & ~word & ~rule & ~chord & ~title] = False
    # Ties under low notes hang like a smile between the notation and the tab.
    for i in np.nonzero(keep & ~in_tab & (cw > 0.6 * ns) & (ch < 1.6 * ns) & (cw > 2 * ch))[0]:
        if not any(0 < t["y0"] - cy[i] < 3 * t["spacing"] for t in tabs):
            continue
        rows, cols = np.nonzero(labels[int(y[i]) : int(y[i] + ch[i]), int(x[i]) : int(x[i] + cw[i])] == i)
        middle = np.abs(cols - cw[i] / 2) < cw[i] / 6
        if middle.any() and rows[middle].mean() - rows[np.abs(cols - cw[i] / 2) > cw[i] / 3].mean() > 0.12 * ns:
            keep[i] = False
    keep[(area < 0.15 * ns * ns) & ~word & ~in_tab] = False
    for s in staves:
        if s["kind"] == "unknown":
            keep[(cy > s["y0"] - 5) & (cy < s["y1"] + 5) & (cx > s["x0"] - 5) & (cx < s["x1"] + 5)] = True
    return ink, keep[labels].astype(np.uint8)


# --- 4. Tab staves ------------------------------------------------------------------


def straighten(img, s, y0, y1, width, fill):
    """Rows y0..y1 with the staff's outer strings made level (and evenly spaced)."""
    xs = np.arange(width, dtype=np.float64)
    cxs = np.clip(xs, s["x0"], s["x1"])
    top, bot = s["top"].y(cxs), s["bot"].y(cxs)
    rows = np.arange(y0, y1, dtype=np.float64)[:, None]
    t = (rows - s["y0"]) / (s["y1"] - s["y0"])
    inside = top + t * (bot - top)
    src = np.where(t < 0, top + (rows - s["y0"]), np.where(t > 1, bot + (rows - s["y1"]), inside))
    mx = np.broadcast_to(xs, src.shape).astype(np.float32)
    return cv2.remap(img, mx, src.astype(np.float32), cv2.INTER_LINEAR, borderValue=fill)


def even_width(ink, a, b, ys, thick):
    """Share of the rows between the strings where the ink at columns a..b is about as wide
    as it usually is there."""
    widths = []
    for y in range(len(ink)):
        if min(abs(y - yl) for yl in ys) <= thick + 1:
            continue
        row = np.flatnonzero(ink[y, a:b])
        if not len(row):
            widths.append(0)
            continue
        l = r = a + int(row[len(row) // 2])
        while l > 0 and ink[y, l - 1]:
            l -= 1
        while r + 1 < ink.shape[1] and ink[y, r + 1]:
            r += 1
        widths.append(r - l + 1)
    widths = np.array(widths)
    usual = np.median(widths)
    return float(((widths > 0) & (np.abs(widths - usual) <= max(3, 0.3 * usual))).mean()) if usual else 0.0


def lift_strings(ink, ys, x0, x1, thick, sp, slack):
    """Take the string lines out of the ink, leaving whatever crosses them. Returns the
    ink without strings and bar lines, and the bar lines as (x0, x1) column ranges."""
    ink = ink.copy()
    h, w = ink.shape
    top, bot = int(round(ys[0])), int(round(ys[-1]))
    # Bar lines: columns inked from the first string to the last.
    body = cv2.morphologyEx(ink[top : bot + 1], cv2.MORPH_CLOSE, np.ones((odd(0.12 * sp), 1), np.uint8))
    # (seen through a few columns, as some lean a little)
    full = (cv2.dilate(body, np.ones((1, odd(0.2 * sp)), np.uint8)).mean(axis=0) > 0.97) & (body.mean(axis=0) > 0.25)
    full[: max(0, x0 - 4)] = False
    full[x1 + 5 :] = False
    bars, x = [], 0
    while x < w:
        if full[x]:
            a = x
            while x < w and full[x]:
                x += 1
            bars.append((a, x))
        x += 1
    # A chord on all the strings can be inked from top to bottom too, but a bar line is as
    # wide between the strings as anywhere, while digits come and go.
    bars = [(a, b) for a, b in bars if min(abs(a - x0), abs(b - x1)) < 0.5 * sp or even_width(ink[top : bot + 1], a, b, [y - top for y in ys], thick) > 0.75]
    for a, b in bars:
        # The line at the left end runs on towards the notation.
        more = int(sp) if abs(a - x0) < 0.5 * sp else 4
        ink[max(0, top - more) : bot + more + 1, max(0, a - 3) : b + 3] = 0
    r = int(round(0.16 * sp))
    for yl in ys:
        c = int(round(yl))
        lo, hi = max(0, c - r), min(h, c + r + 1)
        band = ink[lo:hi]
        cols = range(max(0, x0 - 6), min(w, x1 + 7))
        # The run of ink through or right beside the line, column by column.
        runs = {}
        for x in cols:
            rows = np.nonzero(band[:, x])[0]
            for run in np.split(rows, np.nonzero(np.diff(rows) > 1)[0] + 1) if len(rows) else []:
                at_edge = run[0] == 0 or run[-1] == hi - lo - 1
                if not at_edge and abs(run.mean() + lo - yl) < 0.7 * thick + 2:
                    runs.setdefault(x, []).append(run)
        # The line's own thickness varies along the page: compare with what is nearby, so a
        # stroke of a 9 or 4 that lies along the line (a little thicker) is kept.
        length = np.full(w, np.nan)
        for x, rs in runs.items():
            length[x] = max(len(run) for run in rs)
        step = int(sp)
        local = {}
        for k in range(0, w, step):
            near = length[max(0, k - 2 * step) : k + 3 * step]
            near = near[~np.isnan(near)]
            local[k // step] = float(np.percentile(near, 40)) if len(near) > step else thick
        before = band.copy()
        for x, rs in runs.items():
            limit = local[x // step] + slack * thick
            for run in rs:
                if len(run) <= limit:
                    band[run, x] = 0
        # Close pinholes that leaves in such strokes.
        mended = cv2.morphologyEx(band, cv2.MORPH_CLOSE, np.ones((1, odd(0.1 * sp)), np.uint8))
        band |= mended & before
    return ink, sorted(bars + dashed_bars(ink, ys, sp))


def dashed_bars(ink, ys, sp):
    """Bar lines of music in free time, printed as a column of dashes; taken out of `ink`."""
    n, labels, stats, _ = cv2.connectedComponentsWithStats(ink, connectivity=8)
    dashes = [k for k in range(1, n) if stats[k][2] <= 0.28 * sp and 0.1 * sp < stats[k][3] < 0.75 * sp and ys[0] - 0.5 * sp < stats[k][1] < ys[-1]]
    middle = lambda k: stats[k][0] + stats[k][2] / 2
    bars, used = [], set()
    for k in sorted(dashes, key=lambda k: stats[k][1]):
        column = [d for d in dashes if d not in used and abs(middle(d) - middle(k)) < 0.12 * sp]
        tops = sorted(stats[d][1] for d in column)
        if len(column) < len(ys) - 1 or tops[0] > ys[0] + 0.4 * sp or tops[-1] < ys[-1] - 1.3 * sp or max(np.diff(tops)) > 1.2 * sp:
            continue
        used |= set(column)
        bars.append((int(min(stats[d][0] for d in column)), int(max(stats[d][0] + stats[d][2] for d in column))))
        ink[np.isin(labels, column)] = 0
    return bars


def drop_specks(ink, ys, sp):
    n, labels, stats, mid = cv2.connectedComponentsWithStats(ink, connectivity=8)
    keep = stats[:, 4] >= 0.015 * sp * sp
    # What is left of a string line where it was printed thick.
    for y in ys:
        keep &= ~((stats[:, 3] < 0.22 * sp) & (np.abs(mid[:, 1] - y) < 0.2 * sp))
    keep[0] = False
    return keep[labels].astype(np.uint8)


def digit_widths(ink, ys, sp):
    """Width to height of what looks like single digits on the strings."""
    n, _, stats, _ = cv2.connectedComponentsWithStats(ink, connectivity=8)
    return [
        w / h
        for _, y, w, h, _ in stats[1:n]
        if min(abs(y + h / 2 - yl) for yl in ys) < 0.15 * sp and 0.5 * sp < h < 0.98 * sp and 0.5 * h < w < h
    ]


def clef_letters(ink, scan, ys, x0, sp, model):
    """Columns taken by a printed TAB clef at the start of the staff, and by the name of each
    string right after it (for another tuning), or 0."""
    top, bot = int(ys[0] - 0.3 * sp), int(ys[-1] + 0.3 * sp)
    n, _, stats, _ = cv2.connectedComponentsWithStats(ink[top:bot, x0 : x0 + int(6 * sp)], connectivity=8)
    near = [s for s in stats[1:n] if s[3] > 0.45 * sp and s[0] < 1.1 * sp and s[0] + s[2] <= 2.2 * sp]
    # (a clef further in is only taken for one if it is tall)
    tall = near if len(near) >= 2 else [s for s in stats[1:n] if s[3] > 0.98 * sp and 0.5 * sp < s[2] < 1.5 * sp and s[0] < 2.5 * sp]
    if len(tall) < 2:
        return 0
    end = int(max(s[0] + s[2] for s in tall))
    names = [s for s in stats[1:n] if 0.5 * sp < s[3] < 0.98 * sp and s[0] >= end and s[0] + s[2] / 2 < end + 2.7 * sp]
    names = [s for s in names if s[0] < min(o[0] for o in names) + 0.4 * sp]
    on = {int(np.argmin([abs(top + s[1] + s[3] / 2 - y) for y in ys])) for s in names}
    if len(on) == len(ys) == len(names):
        # A chord on all strings looks the same, but the network is sure of its frets.
        boxes = [(x0 + s[0], top + s[1], x0 + s[0] + s[2], top + s[1] + s[3], 0) for s in names]
        read = tab_digits.read(tab_digits.look(scan, boxes, sp), model)
        if sum(g != "/" and sure >= tab_digits.SURE for g, sure in read) < len(ys) / 2:
            end = int(max(s[0] + s[2] for s in names))
            signs = [s for s in stats[1:n] if s[3] < 0.98 * sp and end - 0.2 * sp < s[0] < end + 0.5 * sp and s[2] < 0.55 * sp]  # C#
            end = int(max([end, *(s[0] + s[2] for s in signs)]))
    return end + 2


# --- The page -----------------------------------------------------------------------


def clean_page(grey, opts):
    reasons = []
    flat = flatten_paper(grey)
    level = ink_level(flat)
    ink = (flat < level).astype(np.uint8)
    # A page scanned sideways has its long lines running down.
    down = cv2.morphologyEx(ink, cv2.MORPH_OPEN, np.ones((200, 1), np.uint8)).sum()
    if down > 3 * max(1, long_lines(ink, 200).sum()):
        flat = cv2.rotate(flat, cv2.ROTATE_90_CLOCKWISE)
        grey = cv2.rotate(grey, cv2.ROTATE_90_CLOCKWISE)
        ink = (flat < level).astype(np.uint8)
        reasons.append("page was sideways; turned clockwise, check it is not upside down")
    angle = skew(ink)
    flat, grey = rotate(flat, angle, 255), rotate(grey, angle, 255)
    ink = (flat < level).astype(np.uint8)
    h, w = ink.shape

    lines = line_ink(flat, level)
    staves = name_staves(group_staves(find_lines(lines), long_lines(lines, 12)))
    tabs = [s for s in staves if s["kind"] in ("guitar", "bass")]
    info = {"angle": round(angle, 2), "notation": sum(s["kind"] == "notation" for s in staves), "staves": []}
    if not tabs:
        return None, None, {**info, "reasons": ["no tab staff found"]}
    for s in staves:
        if s["kind"] == "unknown":
            reasons.append(f"a {s['n']}-line staff at {s['y0'] / h:.0%} of the page could not be identified; left as it was")
    if info["notation"] and info["notation"] != len(tabs):
        reasons.append(f"{info['notation']} notation staves but {len(tabs)} tab staves found")

    ns = float(np.median([s["spacing"] for s in staves if s["kind"] == "notation"] or [0.58 * tabs[0]["spacing"]]))
    base, kept = remove_graphics(ink, grey, staves, ns)
    sp = float(np.median([s["spacing"] for s in tabs]))
    scale = opts.spacing / sp

    # Full-resolution output: text as cleaned, each tab staff redrawn in its own band.
    clef = int(round(2.6 * sp))
    W = w + clef
    page = np.zeros((h, W), np.uint8)
    page[:, clef:] = kept * base
    raw = np.full((h, W), 255, np.uint8)  # the scan itself, in the same place, to check against
    raw[:, clef:] = flat
    drawings, rhythms, digits = [], [], []
    for k, s in enumerate(tabs):
        ssp = s["spacing"]
        # Room above for bends; never into the staff before it.
        y0, y1 = int(s["y0"] - 3.2 * ssp), int(s["y1"] + 1.0 * ssp)
        y0 = max(0, y0, *(int(o["y1"] + 1.0 * ssp) for o in tabs if o["y1"] < s["y0"] and o["x0"] < s["x1"] and o["x1"] > s["x0"]))
        y1 = min(h, y1)
        band = straighten((kept * base) * 255, s, y0, y1, w, 0)
        band = (band > 127).astype(np.uint8)
        raw[y0:y1, clef:] = straighten(flat, s, y0, y1, w, 255)
        ys = [s["y0"] + j * (s["y1"] - s["y0"]) / (s["n"] - 1) - y0 for j in range(s["n"])]
        off = max(abs(float(np.mean(l.y(np.linspace(s["x0"], s["x1"], 9)) - s["top"].y(np.linspace(s["x0"], s["x1"], 9)))) / ssp % 1 - 0.5) for l in s["ls"])
        band, bars = lift_strings(band, ys, s["x0"], s["x1"], s["thick"], ssp, opts.slack)
        band = drop_specks(band, ys, ssp)
        digits += digit_widths(band, ys, ssp)
        cut = clef_letters(band, raw[y0:y1, clef:], ys, s["x0"], ssp, opts.digits or tab_digits.MODEL)
        if cut:
            band[int(max(0, ys[0] - 0.3 * ssp)) : int(ys[-1] + 0.3 * ssp), : s["x0"] + cut] = 0
        if not band.any():
            reasons.append(f"tab staff {k + 1} has no frets after cleaning; compare it with the original")
        ceiling = max([0, s["y0"] - 30 * ns, *(o["y1"] + 0.3 * o["spacing"] for o in tabs if o["y1"] < s["y0"] and o["x0"] < s["x1"] and o["x1"] > s["x0"])])
        found = tab_rhythm.level_staff(ink, s, ceiling, ns) if opts.rhythm else None
        rhythms.append(tab_rhythm.read_rhythm(found, band, ys, s, bars, ns)[0] if opts.rhythm else [])
        if opts.rhythm and found is None:
            reasons.append(f"tab staff {k + 1}: no notation found above it; rhythm guessed from the spacing")
        page[y0:y1, clef:][:, max(0, s["x0"] - int(ssp)) : s["x1"] + int(ssp)] = band[:, max(0, s["x0"] - int(ssp)) : s["x1"] + int(ssp)]
        drawings.append((s, [y + y0 for y in ys], bars))
        if s["inferred"]:
            reasons.append(f"tab staff {k + 1}: one string line was not found and was placed by spacing")
        if 0.5 - off > 0.12:
            reasons.append(f"tab staff {k + 1}: string lines are unevenly spaced")
        if max(s["x0"] - min(o["x0"] for o in tabs), max(o["x1"] for o in tabs) - s["x1"]) > 2 * ssp:
            reasons.append(f"tab staff {k + 1}: shorter than the widest one; part of it may not have been cleaned")
        if abs(ssp - sp) > 0.12 * sp:
            reasons.append(f"tab staff {k + 1}: different size from the others ({ssp / sp:.2f}x)")

    # Crop, with room round the content.
    ys_, xs_ = np.nonzero(page)
    m = int(0.8 * sp)
    left = max(0, min(int(xs_.min()), min(s["x0"] for s in tabs)) - m)
    right = min(W, max(int(xs_.max()), max(s["x1"] for s in tabs) + clef) + m)
    upper = max(0, int(ys_.min()) - m)
    lower = min(h, int(ys_.max()) + m)
    page, raw = page[upper:lower, left:right], raw[upper:lower, left:right]

    stretch = opts.stretch or (float(np.clip(DIGIT / np.median(digits), 0.95, STRETCH)) if len(digits) >= 15 else STRETCH)
    info["stretch"] = round(stretch, 3)
    across = scale * stretch
    size = (int(round(page.shape[1] * across)), int(round(page.shape[0] * scale)))
    small = cv2.resize(255 - page * 255, size, interpolation=cv2.INTER_AREA).astype(np.float32)
    small = np.clip((small - 128) * opts.contrast + 128 - opts.bolder, 0, 255)
    raw = cv2.resize(raw, size, interpolation=cv2.INTER_AREA)

    # Make room under each tab staff for its rhythm.
    cuts = []
    for s, ys, _ in drawings if opts.rhythm else []:
        # In the first blank row under the staff, so words there are not cut in two.
        a, b = (int(round((ys[-1] - upper + k * s["spacing"]) * scale)) for k in (0.5, 1.3))
        cuts.append(a + int((small[a:b] < 200).sum(axis=1).argmin()))
    cuts.sort()
    room = int(4.5 * opts.spacing)
    small = np.insert(small, np.repeat(np.array(cuts, int), room), 255, axis=0)
    raw = np.insert(raw, np.repeat(np.array(cuts, int), room), 255, axis=0)
    down = lambda y: y + room * sum(c < y for c in cuts)
    all_bars = [b for r in rhythms for b in r]
    length = opts.beats * tab_rhythm.WHOLE / 4 if opts.beats else tab_rhythm.bar_length(all_bars)
    full = sum(len(b["events"]) > 1 and sum(tab_rhythm.ticks(e) for e in b["events"]) == length for b in all_bars)

    out = np.full(small.shape, 255, np.uint8)
    for k, (s, ys, bars) in enumerate(drawings):
        X = lambda x: (x + clef - left) * across
        xa, xb = int(round(X(s["x0"]) - 2.5 * s["spacing"] * scale)), int(round(X(s["x1"])))
        rows = [down(int(round((y - upper) * scale))) for y in ys]
        for r in rows:
            out[r, max(0, xa) : xb + 1] = opts.line_grey
        edges = {int(round(X(s["x0"]))): 1, max(0, xa): 1}
        for a, b in bars:
            edges[int(round(X((a + b) / 2)))] = max(1, int(round((b - a) * across)))
        for x, t in edges.items():
            out[rows[0] : rows[-1] + 1, max(0, x - t // 2) : x - t // 2 + max(1, t)] = opts.line_grey
        for letter, pos in zip("TAB", (0.18, 0.5, 0.82)):
            fs = s["spacing"] * scale / 26 * 0.8
            (tw, th), _ = cv2.getTextSize(letter, cv2.FONT_HERSHEY_SIMPLEX, fs, 2)
            cv2.putText(out, letter, (int(xa + 1.2 * s["spacing"] * scale - tw / 2), int(rows[0] + pos * (rows[-1] - rows[0]) + th / 2)), cv2.FONT_HERSHEY_SIMPLEX, fs, 90, 2, cv2.LINE_AA)
        info["staves"].append({"kind": s["kind"], "lines": rows, "x0": xa, "x1": xb, "start": int(round(X(s["x0"]))), "bars": len(bars)})
    small = small.astype(np.uint8)
    slurs, bends, scan = [], [], raw.copy()  # bends are blanked in this one, so that they pass for no slide
    settled = [[tab_rhythm.finish(b, length) for b in r] for r in rhythms]
    for k, staff in enumerate(info["staves"] if opts.digits else []):
        got = tab_digits.redraw(small, raw, staff["lines"], staff["start"], staff["x1"], opts.spacing, opts.digits)
        staff["digits"] = got
        bends.append(tab_bends.take(small, scan, staff["lines"], staff["start"], staff["x1"], opts.spacing, got, settled[k], lambda x: (x + clef - left) * across))
        slurs.append(tab_slurs.take(small, scan, staff["lines"], staff["start"], staff["x1"], opts.spacing, got))
        doubtful = sum(g["sure"] < tab_digits.SURE for g in got)
        if doubtful:
            reasons.append(f"tab staff {info['staves'].index(staff) + 1}: {doubtful} frets or signs could not be read for certain and are left as printed")
    out = np.minimum(out, small).astype(np.uint8)
    before = out.copy()
    layer = []
    for k, (s, _, _) in enumerate(drawings if opts.rhythm else []):
        staff = info["staves"][k]
        X = lambda x: (x + clef - left) * across
        bars = settled[k]
        # The stretch between the clef and a repeat sign right after it is no bar.
        if bars[0]["how"] == "empty" and bars[0]["span"][1] - bars[0]["span"][0] < 9 * ns and len(bars) > 1:
            bars = bars[1:]
        tab_rhythm.draw(out, staff["lines"], s["spacing"] * scale, X, bars, length)
        staff["rhythm"] = tab_rhythm.describe(bars, X)
        if opts.digits and opts.text:
            layer.append(tab_text.collect(small, staff, bars, X, opts.spacing, staff["digits"], bends[k], slurs[k]))
        for how, text in (("corrected", "did not add up and was corrected"), ("spacing", "was guessed from the spacing"), ("unsettled", "does not add up"), ("empty", "could not be read, so a rest is drawn")):
            which = [str(n + 1) for n, b in enumerate(bars) if b["how"] == how]
            if which:
                reasons.append(f"tab staff {k + 1}, bar {', '.join(which)}: rhythm {text}")
    for staff, found in zip(info["staves"], bends):
        cramped = tab_bends.draw(out, staff["lines"], opts.spacing, found)
        staff["bends"] = [{"string": b["j"] + 1, "x0": b["note"]["x0"], "x1": b["note"]["x1"], "fret": b["note"]["fret"], "semitones": b["size"], "release": b["release"], "pre": b["pre"], "how": b["how"]} for b in found]
        if cramped:
            reasons.append(f"tab staff {info['staves'].index(staff) + 1}: no room to draw {len(cramped)} bends")
        guessed = sum(not b["sure"] for b in found)
        if guessed:
            reasons.append(f"tab staff {info['staves'].index(staff) + 1}: the size of {guessed} bends could not be read; drawn as full")
    for staff, (pairs, slides) in zip(info["staves"], slurs):
        cramped = tab_slurs.draw_slides(out, before, staff["lines"], opts.spacing, slides)
        tab_slurs.draw(out, before, staff["lines"], opts.spacing, pairs)
        staff["legato"] = [{"string": j + 1, "x0": a["x0"], "x1": b["x1"], "frets": f"{a['fret']}-{b['fret']}"} for j, a, b, _ in pairs]
        staff["slides"] = [{"kind": kind, "string": j + 1, "x0": (a or b)["x0"], "x1": (b or a)["x1"], "frets": f"{a['fret'] if a else ''}-{b['fret'] if b else ''}"} for kind, j, a, b, _ in slides]
        if cramped:
            reasons.append(f"tab staff {info['staves'].index(staff) + 1}: no room to draw {len(cramped)} slides")
    info["bar_ticks"], info["full_bars"] = float(length), full
    return out, raw, {**info, "reasons": reasons, "layer": layer}


def do_page(src, i, opts):
    cv2.setNumThreads(1)
    page = pymupdf.open(src)[i]
    # Some files give a page in pixels: one wider than any magazine is taken as 8.2 inches.
    wide = page.rect.width / (8.2 * 72) if page.rect.width > 800 else 1
    pix = page.get_pixmap(matrix=pymupdf.Matrix(DPI / 72 / wide, DPI / 72 / wide), colorspace=pymupdf.csGRAY)
    grey = np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.stride)[:, : pix.width]
    return clean_page(grey, opts)


def pages_of(spec, count):
    if not spec:
        return range(count)
    out = []
    for part in spec.split(","):
        a, _, b = part.partition("-")
        out += range(int(a) - 1, int(b or a))
    return [p for p in out if p < count]


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("pdf", nargs="+", type=Path)
    ap.add_argument("--out", type=Path, default=OUT)
    ap.add_argument("--pages", help="e.g. 1-3,7")
    ap.add_argument("--debug", type=Path, help="also write each cleaned page here as PNG, and the uncleaned scan in the same place (p<output page>-scan.png)")
    ap.add_argument("--no-rhythm", dest="rhythm", action="store_false")
    ap.add_argument("--digits", type=Path, default=tab_digits.MODEL, help="the network that reads the frets")
    ap.add_argument("--no-digits", dest="digits", action="store_const", const=None, help="leave the frets as printed, only retouched")
    ap.add_argument("--no-text", dest="text", action="store_false", help="leave out the hidden text layer")
    ap.add_argument("--spacing", type=float, default=SPACING)
    ap.add_argument("--contrast", type=float, default=2.0)
    ap.add_argument("--bolder", type=float, default=-125, help="below 0 thins the strokes, which opens up 5s and 9s")
    ap.add_argument("--stretch", type=float, help="widen the page by this; default: by the width of its digits")
    ap.add_argument("--slack", type=float, default=SLACK, help="higher (0.8) if 3s are read as 9s: string lines left inside the digits")
    ap.add_argument("--beats", type=float, help="quarter notes in a bar; default: what most bars of the song add up to")
    ap.add_argument("--line-grey", type=int, default=LINE_GREY)
    opts = ap.parse_args()
    for src in opts.pdf:
        target = opts.out / src.name
        if target.resolve() == src.resolve():
            raise SystemExit("The output folder is the input folder; originals are never overwritten.")
        doc, out, report = pymupdf.open(src), pymupdf.open(), []
        todo = list(pages_of(opts.pages, len(doc)))
        with ProcessPoolExecutor(min(6, len(todo) or 1)) as pool:
            done = list(pool.map(do_page, repeat(src), todo, repeat(opts)))
            votes = Counter()
            for *_, info in done:
                votes[info.get("bar_ticks")] += info.get("full_bars", 0)
            if opts.rhythm and not opts.beats and sum(votes.values()):
                # A page of hard rhythm can settle on a wrong bar length: hold it to the song's.
                length = votes.most_common(1)[0][0]
                again = [k for k, (*_, info) in enumerate(done) if info.get("bar_ticks") not in (None, length)]
                held = argparse.Namespace(**{**vars(opts), "beats": length * 4 / tab_rhythm.WHOLE})
                for k, page in zip(again, pool.map(do_page, repeat(src), [todo[k] for k in again], repeat(held))):
                    done[k] = page
        pngs = [None if img is None else cv2.imencode(".png", img)[1].tobytes() for img, *_ in done]
        layers = [info.pop("layer", []) for *_, info in done]
        words = iter(tab_text.read_words([p for p in pngs if p]) if any(layers) else [])
        for i, (img, raw, info), png, layer in zip(todo, done, pngs, layers):
            info = {"page": i + 1, **info}
            if img is not None:
                p = out.new_page(width=img.shape[1] / APP_SCALE, height=img.shape[0] / APP_SCALE)
                lost = Counter(tab_text.add(p, layer, next(words, []), png))
                if lost:
                    info["reasons"].append("not in the text layer: " + ", ".join(f"{n} x {what}" for what, n in lost.items()))
                info["out_page"] = len(out)
                if opts.debug:
                    opts.debug.mkdir(parents=True, exist_ok=True)
                    (opts.debug / f"p{i + 1:02d}.png").write_bytes(png)
                    cv2.imencode(".png", raw)[1].tofile(str(opts.debug / f"p{len(out):02d}-scan.png"))
            report.append(info)
            kinds = [s["kind"] for s in info["staves"]]
            print(f"page {i + 1}: {kinds.count('guitar')} guitar + {kinds.count('bass')} bass tab staves, turned {info['angle']:+.2f} deg" + "".join(f"\n   CHECK: {r}" for r in info["reasons"]), flush=True)
        (opts.out / "review").mkdir(parents=True, exist_ok=True)
        if len(out):
            out.save(target, deflate=True, garbage=3)
            print(f"-> {target}")
        (opts.out / "review" / f"{src.stem}.json").write_text(json.dumps({"source": str(src), "settings": {k: getattr(opts, k) for k in ("spacing", "contrast", "bolder", "stretch", "slack", "line_grey")}, "pages": report}, indent=1))


if __name__ == "__main__":
    main()

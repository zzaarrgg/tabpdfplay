# /// script
# requires-python = ">=3.11"
# dependencies = ["pymupdf>=1.24", "opencv-python-headless>=4.9", "numpy>=1.26", "pyguitarpro>=0.10"]
# ///
"""Read a cleaned tab PDF with the local tab reader and compare it with the song's Guitar
Pro file, by pitch (string and fret may differ).

    uv run scripts/compare-tab-to-gp.py "<cleaned.pdf>" "<song.gp5>" [--report <out.pdf>]

Each line of tab is matched to the stretch of any Guitar Pro track that fits it best,
because a magazine prints repeats once and moves between guitar parts. Then, beat by beat:
  same       the same pitches
  variation  the same chord voiced or coloured differently (A7 / A7sus, a note left out)
  DIFFERENT  another note, or a different chord (A7 / E7)
  extra      a beat that the Guitar Pro file does not have there
A different or extra beat is flagged unless the Guitar Pro beat next to it is the same or a
variation: then only the number of strums differs. Beats that only the Guitar Pro file has are
counted. A line where under half the beats fit any passage is flagged as a whole. The report
is the cleaned PDF with the flags boxed in red, and first pages that list them.

With --checked <file.json> (frets checked by eye: page, line, and for each note its string,
fret and place along the line) it also scores the reader against that file, and compares the
checked frets with the Guitar Pro file, so that a misread digit is not reported as a
difference.

Bass staves have 4 lines and the reader only knows 6, so two blank strings are drawn under
them in the copy given to the reader.
"""

import argparse
import json
import subprocess
import tempfile
from pathlib import Path

import cv2
import guitarpro
import numpy as np
import pymupdf

ROOT = Path(__file__).resolve().parent.parent
NAMES = "C C# D Eb E F F# G G# A Bb B".split()
GUITAR = [64, 59, 55, 50, 45, 40]
BASS = [43, 38, 33, 28, 23, 18]


def name(pitches):
    return "+".join(f"{NAMES[p % 12]}{p // 12 - 1}" for p in sorted(pitches)) or "-"


def root(pitches):
    """Pitch class of the root: the lower note of a fifth (the lowest such), else the bass."""
    ps = sorted(pitches)
    classes = {p % 12 for p in ps}
    for p in ps:
        if (p + 7) % 12 in classes:
            return p % 12
    return ps[0] % 12


def judge(a, b):
    """'same', 'variation' or 'different' for two sets of pitches."""
    if a == b:
        return "same"
    ca, cb = {p % 12 for p in a}, {p % 12 for p in b}
    if ca == cb:
        return "variation" if len(a) > 1 or len(b) > 1 else "different"
    small, large = sorted((ca, cb), key=len)
    if small < large and (root(a) == root(b) or min(a) % 12 == min(b) % 12):
        return "variation"  # the same chord or bass note with notes left out
    if len(min(a, b, key=len)) > 1 and (a < b or b < a):
        return "variation"  # the same notes, with or without an open string under them
    if len(ca) >= 3 and len(cb) >= 3 and root(a) == root(b) and len(ca & cb) >= 2:
        return "variation"
    return "different"


COST = {"same": 0.0, "variation": 0.35, "different": 1.0}


def gp_tracks(path):
    song = guitarpro.parse(str(path))
    out = []
    for t in song.tracks:
        tuning = [s.value for s in t.strings]
        beats = []
        for m in t.measures:
            for b in (b for v in m.voices for b in v.beats):
                # A tied note is not struck again, and the magazine does not print it.
                ps = {tuning[n.string - 1] + n.value + t.offset for n in b.notes if n.type != guitarpro.NoteType.tie and n.type != guitarpro.NoteType.dead}
                if ps:
                    beats.append((frozenset(ps), m.header.number))
        out.append({"name": t.name, "bass": len(tuning) < 6, "beats": beats})
    return out


def align(q, t):
    """Best fit of all of q inside t. Returns (cost, [(qi or None, ti or None, verdict)])."""
    n, m = len(q), len(t)
    cache = {}

    def verdict(a, b):
        k = (a, b)
        if k not in cache:
            cache[k] = judge(a, b)
        return cache[k]

    gap = 0.7
    d = np.zeros((n + 1, m + 1))
    d[:, 0] = np.arange(n + 1) * gap
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            d[i, j] = min(d[i - 1, j - 1] + COST[verdict(q[i - 1], t[j - 1])], d[i - 1, j] + gap, d[i, j - 1] + gap)
    j = int(np.argmin(d[n]))
    best, i, path = float(d[n, j]), n, []
    while i > 0:
        if j > 0 and d[i, j] == d[i - 1, j - 1] + COST[verdict(q[i - 1], t[j - 1])]:
            i, j = i - 1, j - 1
            path.append((i, j, verdict(q[i], t[j])))
        elif d[i, j] == d[i - 1, j] + gap:
            i -= 1
            path.append((i, None, "extra"))
        else:
            j -= 1
            path.append((None, j, "missing"))
    return best, path[::-1]


def render(doc, side, folder):
    """Pages as the app draws them (2x). Bass staves get two more blank strings."""
    files = []
    for k, page in enumerate(doc):
        pix = page.get_pixmap(matrix=pymupdf.Matrix(2, 2), colorspace=pymupdf.csGRAY)
        img = np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.stride)[:, : pix.width].copy()
        info = next((p for p in side if p.get("out_page") == k + 1), {"staves": []})
        for s in info["staves"]:
            if s["kind"] == "bass":
                y = s["lines"]
                sp = (y[-1] - y[0]) / 3
                low = int(y[-1] + 2 * sp)
                x0, x1 = max(0, s["x0"]), s["x1"]
                img[int(y[-1] + 0.55 * sp) : int(low + 0.6 * sp)] = 255
                for r in (int(y[-1] + sp), low):
                    img[r, x0 : x1 + 1] = 212
                bars = (img[y[0] : y[-1] + 1] < 235).mean(axis=0) > 0.97
                img[y[-1] : low + 1, bars] = 212
        f = folder / f"{k + 1:02d}.png"
        cv2.imencode(".png", img)[1].tofile(str(f))
        files.append(f)
    return files


def parse_beat(text):
    parts = text.split()
    notes = [p for p in parts[1:] if ":" in p]
    out = []
    for n in notes:
        s, f = n.split(":")
        digits = "".join(c for c in f if c.isdigit())
        if digits:  # x = dead
            out.append((int(s), int(digits), "t" in f))
    return float(parts[0]), out


def read_notes(sys):
    """[(place along the line 0-1, string, fret, held)] as read."""
    left, right = sys["boxes"][0]["x0"], sys["boxes"][-1]["x1"]
    out = []
    for box, beats in zip(sys["boxes"], sys["bars"]):
        for text in beats:
            pos, notes = parse_beat(text)
            x = box["x0"] + pos * (box["x1"] - box["x0"])
            out += [((x - left) / (right - left), s, f, tie) for s, f, tie in notes]
    return out


def score_reading(read, want):
    """(right, wrong fret, missed, not there) for one line."""
    left = [n for n in want if n[2] is not None]
    right = wrong = extra = 0
    for x, s, f, _ in sorted(read, key=lambda n: n[0]):
        near = [n for n in left if n[1] == s and abs(n[0] - x) < 0.0085]
        if not near:
            extra += 1
            continue
        n = min(near, key=lambda n: abs(n[0] - x))
        left.remove(n)
        right += n[2] == f
        wrong += n[2] != f
    return np.array([right, wrong, len(left), extra])


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("pdf", type=Path)
    ap.add_argument("gp", type=Path)
    ap.add_argument("--report", type=Path)
    ap.add_argument("--checked", type=Path)
    ap.add_argument("--keep", type=Path, help="keep the page images and the readings here")
    ap.add_argument("--verbose", action="store_true")
    opts = ap.parse_args()
    doc = pymupdf.open(opts.pdf)
    side_file = opts.pdf.parent / "review" / f"{opts.pdf.stem}.json"
    side = json.loads(side_file.read_text())["pages"] if side_file.exists() else []
    with tempfile.TemporaryDirectory() as tmp:
        if opts.keep:
            opts.keep.mkdir(parents=True, exist_ok=True)
            tmp = opts.keep.resolve()
        files = render(doc, side, Path(tmp))
        out = Path(tmp) / "read.json"
        subprocess.run(["npx", "tsx", "scripts/read-tab-pages.ts", str(out), *map(str, files)], cwd=ROOT, check=True, shell=True)
        pages = json.loads(out.read_text())

    checked = {}
    if opts.checked:
        for o in json.loads(opts.checked.read_text()):
            checked[o["page"], o["line"]] = [(n["x"], n["string"], None if n["fret"] == "x" else int(n["fret"]), n["held"]) for n in o["notes"]]
    has_checked = bool(checked)
    tally = np.zeros(4, int)
    tracks = gp_tracks(opts.gp)
    count = {}
    flags, rows, staves_found, low = [], [], 0, 0
    for pi, systems in enumerate(pages):
        staves = next((p["staves"] for p in side if p.get("out_page") == pi + 1), [])
        staves_found += len(systems)
        for si, sys in enumerate(systems):
            near = [s for s in staves if abs(s["lines"][0] - sys["lines"][0]) < 10]
            bass = bool(near and near[0]["kind"] == "bass")
            tuning = BASS if bass else GUITAR
            notes = read_notes(sys)
            if has_checked:
                want = checked.pop((pi + 1, si + 1), [])
                tally += score_reading(notes, want)
                notes = want
            left, right = sys["boxes"][0]["x0"], sys["boxes"][-1]["x1"]
            # Notes one above the other are one beat. (n) is a held note shown again: not
            # struck, so not compared; nor are dead notes.
            q, where = [], []
            group = []
            for n in [*sorted(notes), None]:
                if group and (n is None or (n[0] - group[0][0]) * (right - left) > 0.5 * sys["spacing"]):
                    ps = frozenset(tuning[s - 1] + f for _, s, f, held in group if f is not None and not held)
                    if ps:
                        q.append(ps)
                        where.append((left + group[0][0] * (right - left), " ".join(f"{s}:{f}" for _, s, f, _ in group)))
                    group = []
                group.append(n)
            low += sum(c < 0.7 for c in sys["confidence"])
            if not q:
                continue
            fits = [(*align(q, [b[0] for b in t["beats"]]), t) for t in tracks if t["bass"] == bass]
            cost, path, track = min(fits, key=lambda f: f[0])
            kind = "bass" if bass else "guitar"
            fit = sum(v in ("same", "variation") for *_, v in path) / len(q)
            here = {"page": pi, "sys": si, "lines": sys["lines"][: 4 if bass else 6], "track": track["name"]}
            if fit < 0.5:
                flags.append({**here, "x": left, "x1": right, "fit": fit})
            after = 0  # the Guitar Pro beat after the last one matched
            for k, (qi, ti, v) in enumerate(path):
                count[kind, v] = count.get((kind, v), 0) + 1
                if ti is not None:
                    after = ti + 1
                elif k == 0:
                    after = next((t for _, t, _ in path if t is not None), 0)
                if v not in ("different", "extra") or fit < 0.5:
                    continue
                at = ti if ti is not None else after
                beside = [b[0] for b in track["beats"][max(0, at - 1) : at + (2 if ti is not None else 1)]]
                if all(judge(q[qi], b) == "different" for b in beside):
                    gp = track["beats"][min(at, len(track["beats"]) - 1)]
                    flags.append({**here, "x": where[qi][0], "mag": q[qi], "gp": gp[0] if ti is not None else None, "bar": gp[1], "text": where[qi][1]})
            same = sum(v == "same" for *_, v in path)
            bars = [track["beats"][t][1] for _, t, _ in path if t is not None]
            line = f"page {pi + 1} line {si + 1}: {same}/{len(q)} beats the same, fits {track['name']} bars {min(bars)}-{max(bars)}" if bars else f"page {pi + 1} line {si + 1}: no match"
            rows.append(line)
            if opts.verbose:
                print(line)
                for qi, ti, v in path:
                    if v != "same":
                        print(f"     {v:9} mag {name(q[qi]) + '  [' + where[qi][1] + ']' if qi is not None else '-'}  gp {name(track['beats'][ti][0]) if ti is not None else '-'}")
                for l in sys["log"]:
                    print("     ?", l)

    print(f"tab lines found by the reader: {staves_found}; bars read with low confidence: {low}")
    if has_checked:
        tally[2] += sum(n[2] is not None for rest in checked.values() for n in rest)
        total = tally[:3].sum()
        print(f"reader against the checked frets: {tally[0]}/{total} right ({tally[0] / total:.1%}), {tally[1]} wrong, {tally[2]} missed, {tally[3]} not there")
    for kind in ("guitar", "bass"):
        c = {v: count.get((kind, v), 0) for v in ("same", "variation", "different", "extra", "missing")}
        total = c["same"] + c["variation"] + c["different"] + c["extra"]
        if total:
            print(f"{kind}: {total} beats read, {c['same'] / total:.1%} same pitch, {(c['same'] + c['variation']) / total:.1%} same or a variation of the chord; {c}")
    print(f"flagged: {sum('mag' in f for f in flags)} beats and {sum('fit' in f for f in flags)} whole lines")
    for f in flags:
        print("  page", f["page"] + 1, describe(f))
    if opts.report:
        write_report(opts, flags, rows)


def describe(f):
    if "fit" in f:
        return f"line {f['sys'] + 1}: no passage of the Guitar Pro file fits this line ({f['fit']:.0%} of beats do); check by ear"
    gp = name(f["gp"]) if f["gp"] else "has no such beat"
    return f"line {f['sys'] + 1}: tab {name(f['mag'])}, Guitar Pro {gp} ({f['track']}, bar {f['bar']})"


def write_report(opts, flags, rows):
    doc = pymupdf.open(opts.pdf)
    red = (0.85, 0.1, 0.1)
    for f in flags:
        page = doc[f["page"]]
        y0, y1 = f["lines"][0] / 2, f["lines"][-1] / 2
        x = f["x"] / 2
        x1 = f["x1"] / 2 if "fit" in f else x
        page.draw_rect(pymupdf.Rect(x - 11, y0 - 9, x1 + 11, y1 + 9), color=red, width=1.2, fill=red, fill_opacity=0.04 if "fit" in f else 0.12)
        text = "no match in GP" if "fit" in f else f"GP: {name(f['gp']) if f['gp'] else 'none'}"
        page.insert_text((x - 11, y1 + 17), text, fontsize=7, color=red)
    w, h = doc[0].rect.width, 850
    lines = [f"{opts.pdf.stem}: magazine tab compared with the Guitar Pro file", "",
             "Red boxes mark beats where the tab, as read, has another note or a fundamentally different chord,",
             "and whole lines that match no passage of the Guitar Pro file.",
             "Same pitch on another string, and voicings of the same chord, are not marked.", ""]
    last = None
    for f in flags:
        if f["page"] != last:
            lines += ["", f"Page {f['page'] + 1} of the cleaned PDF"]
            last = f["page"]
        text = "   " + describe(f)
        head, _, times = lines[-1].partition("   x")
        if head == text:
            lines[-1] = f"{head}   x{int(times or 1) + 1}"
        else:
            lines.append(text)
    per = 64
    for k in range(0, len(lines), per):
        page = doc.new_page(k // per, width=w, height=h)
        for i, l in enumerate(lines[k : k + per]):
            page.insert_text((40, 45 + i * 12.2), l, fontsize=14 if k + i == 0 else 9.5)
    opts.report.parent.mkdir(parents=True, exist_ok=True)
    doc.save(opts.report, deflate=True, garbage=3)
    print(f"-> {opts.report}")


if __name__ == "__main__":
    main()

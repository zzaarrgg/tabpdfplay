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
is the cleaned PDF with the flags boxed in red (rhythm: underlined in blue), and first pages
that list them.

Rhythm is scored on the time from one beat to the next, so that a tied or a shortened note
does not count as a difference. A Guitar Pro file may be written at half or double the note
values (a half-time feel); the ratio that fits best is found first.

Hammer-ons and pull-offs are scored note by note on the beats matched one to one: a note counts
if it goes into the next one without being picked. A held note counts as the note it holds.
Bends are scored the same way: on the right note, by the right amount, and let down again or not.

With --text the PDF's hidden text layer is read with the app's PDF text reader instead of the
page images. It has no bass, so compare it with an image reading made with --guitar.

With --checked <file.json> (frets checked by eye: page, line, and for each note its string,
fret and place along the line) it also scores the reader against that file, and compares the
checked frets with the Guitar Pro file, so that a misread digit is not reported as a
difference.

Bass staves have 4 lines and the reader only knows 6, so two blank strings are drawn under
them in the copy given to the reader.
"""

import argparse
import json
import re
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


# Slides by name in the Guitar Pro file: to the next fret, into the note, out of it.
SLIDES = {"shiftSlideTo": "s", "legatoSlideTo": "s", "intoFromBelow": "i", "intoFromAbove": "i", "outDownwards": "o", "outUpwards": "o"}
COST = {"same": 0.0, "variation": 0.35, "different": 1.0}


def gp_tracks(path):
    song = guitarpro.parse(str(path))
    out = []
    for t in song.tracks:
        tuning = [s.value for s in t.strings]
        beats, last = [], {}  # last: string -> the beat that struck it
        bent = {}  # string -> the bend of its last note: [pitch, how far in semitones, where it ends]
        for m in t.measures:
            for b in sorted((b for v in m.voices for b in v.beats), key=lambda b: b.start):
                # A tied note is not struck again, and the magazine does not print it.
                ps = {tuning[n.string - 1] + n.value + t.offset for n in b.notes if n.type != guitarpro.NoteType.tie and n.type != guitarpro.NoteType.dead}
                if ps:
                    beats.append((frozenset(ps), m.header.number, b.start / 960, set(), set(), []))
                for n in b.notes:
                    if n.type == guitarpro.NoteType.normal:
                        last[n.string] = beats[-1]
                        bent.pop(n.string, None)
                    if n.effect.hammer and n.string in last:
                        last[n.string][3].add(tuning[n.string - 1] + n.value + t.offset)
                    if n.effect.bend and n.string in last and n.type != guitarpro.NoteType.dead:
                        values = [p.value / 2 for p in n.effect.bend.points]  # held on over tied notes
                        if n.string not in bent:
                            bent[n.string] = [tuning[n.string - 1] + n.value + t.offset, 0, 0]
                            last[n.string][5].append(bent[n.string])
                        bent[n.string][1:] = max(values + [bent[n.string][1]]), values[-1]
                    if n.string in last:
                        last[n.string][4].update((tuning[n.string - 1] + n.value + t.offset, SLIDES[k.name]) for k in n.effect.slides if k.name in SLIDES)
        out.append({"name": t.name, "bass": len(tuning) < 6, "tuning": tuning, "beats": beats})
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
                a, size = int(y[-1] + 0.55 * sp), int(2.7 * sp)
                rhythm = img[a : a + size].copy() if s.get("rhythm") else None
                img[a : int(low + 0.6 * sp)] = 255
                if rhythm is not None:  # moved down to stay under the staff
                    b = a + int(2 * sp)
                    img[b : b + size] = rhythm[: len(img[b : b + size])]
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
        fret = re.match(r"\d+", f)
        if fret:  # x = dead
            out.append((int(s), int(fret[0]), "t" in f))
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


def read_marks(sys, flags):
    """[(place along the line 0-1, string, fret, flag)] of the notes read with one of these flags:
    h hammered or pulled off, s slid to the next fret, i slid into, o slid out of. For b, bent, it
    gives how far in semitones and whether it is let down again."""
    left, right = sys["boxes"][0]["x0"], sys["boxes"][-1]["x1"]
    out, struck = [], {}
    for box, beats in zip(sys["boxes"], sys["bars"]):
        for text in beats:
            x = box["x0"] + float(text.split()[0]) * (box["x1"] - box["x0"])
            for n in text.split()[1:]:
                s, _, f = n.partition(":")
                if not f or f[0] == "x":
                    continue
                fret = int(re.match(r"\d+", f)[0])
                if "t" not in f or struck.get(s, (0, None))[1] != fret:
                    struck[s] = x, fret
                out += [((struck[s][0] - left) / (right - left), int(s), fret, c) for c in flags if c in f]
                if "b" in flags and (bend := re.search(r"b([\d.]+)(r?)", f)):
                    out[-1] = (*out[-1][:3], (float(bend[1]), bool(bend[2])))
    return out


def read_onsets(sys):
    """Where each struck beat of a line falls in time, as read: [(place 0-1, quarter notes
    from the start of the line)], and for each bar its length in quarter notes."""
    left, right = sys["boxes"][0]["x0"], sys["boxes"][-1]["x1"]
    out, sums, t = [], [], 0.0
    for box, beats in zip(sys["boxes"], sys["bars"]):
        start = t
        for text in beats:
            where, dur = text.split()[:2]
            if dur.startswith("g"):
                continue  # a grace note takes no time
            dur, _, tuplet = dur.partition("t")
            n = float(dur.rstrip(".")) * (1.5 if tuplet in ("3", "6") else 1)
            x = box["x0"] + float(where) * (box["x1"] - box["x0"])
            out.append(((x - left) / (right - left), t))
            t += 4 / n * (2 - 0.5 ** dur.count("."))
        sums.append(t - start)
    return out, sums


def score_rhythm(path, times, beats):
    """[(gap read, gap in the Guitar Pro file, beat read, Guitar Pro bar)] for neighbouring
    beats matched one to one, in quarter notes."""
    out = []
    for (q0, t0, v0), (q1, t1, v1) in zip(path, path[1:]):
        if None in (q0, t0, q1, t1) or "different" in (v0, v1) or q1 != q0 + 1 or t1 != t0 + 1:
            continue
        if times[q0] is not None and times[q1] is not None:
            out.append((times[q1] - times[q0], beats[t1][2] - beats[t0][2], q0, beats[t0][1]))
    return out


def strikes(notes, tuning, width, spacing):
    """Beats struck: [(pitches, place 0-1, the notes)]. Notes one above the other are one
    beat. (n) is a held note shown again: not struck, so not compared; nor are dead notes."""
    out, group = [], []
    for n in [*sorted(notes), None]:
        if group and (n is None or (n[0] - group[0][0]) * width > 0.5 * spacing):
            ps = frozenset(tuning[s - 1] + f for _, s, f, held in group if f is not None and not held)
            if ps:
                out.append((ps, group[0][0], " ".join(f"{s}:{f}" for _, s, f, _ in group)))
            group = []
        group.append(n)
    return out


def pick_tuning(lines, tracks, bass):
    """Magazine tab of a detuned instrument gives its own frets: use the Guitar Pro file's
    tuning for the whole song if that fits clearly better than standard tuning."""
    standard = BASS if bass else GUITAR
    tracks = [t for t in tracks if t["bass"] == bass and t["beats"]]
    options = [standard]
    for t in tracks:
        own = (t["tuning"] + standard[len(t["tuning"]) :])[:6]
        if own not in options:
            options.append(own)
    if len(options) == 1 or not lines:
        return standard

    def cost(tuning):
        beats = [[b[0] for b in strikes(notes, tuning, width, spacing)] for notes, width, spacing in lines]
        return sum(min(align(q, [b[0] for b in t["beats"]])[0] for t in tracks) for q in beats if q)

    costs = [cost(o) for o in options]
    best = int(np.argmin(costs))
    return options[best] if costs[best] < 0.8 * costs[0] else standard


def score_reading(read, want):
    """(right, wrong fret, missed, not there) for one line."""
    left = [n for n in want if n[2] is not None]
    right = wrong = extra = 0
    for x, s, f, held in sorted(read, key=lambda n: n[0]):
        near = [n for n in left if n[1] == s and abs(n[0] - x) < 0.0085]
        if not near:
            extra += not held  # held notes are drawn again by the cleaner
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
    ap.add_argument("--misses", type=Path, help="write every beat that is not the same here, for sort-tab-misses.py")
    ap.add_argument("--verbose", action="store_true")
    ap.add_argument("--text", action="store_true", help="read the text layer, not the images")
    ap.add_argument("--guitar", action="store_true", help="leave out the bass lines")
    opts = ap.parse_args()
    doc = pymupdf.open(opts.pdf)
    side_file = opts.pdf.parent / "review" / f"{opts.pdf.stem}.json"
    side = json.loads(side_file.read_text())["pages"] if side_file.exists() else []
    with tempfile.TemporaryDirectory() as tmp:
        if opts.keep:
            opts.keep.mkdir(parents=True, exist_ok=True)
            tmp = opts.keep.resolve()
        out = Path(tmp) / "read.json"
        if opts.text:
            command = ["scripts/read-tab-text.mts", str(out), str(opts.pdf.resolve())]
        else:
            command = ["scripts/read-tab-pages.ts", str(out), *map(str, render(doc, side, Path(tmp)))]
        subprocess.run(["npx", "tsx", *command], cwd=ROOT, check=True, shell=True)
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
    misses = []
    gaps, bar_sums, drawn = [], [], np.zeros(2, int)  # rhythm
    legato = np.zeros(3, int)  # in both, only in the tab, only in the Guitar Pro file
    slides = {k: np.zeros(3, int) for k in "sio"}
    bends = np.zeros(5, int)  # right, wrong amount, only in the tab, only in the Guitar Pro file; of the right ones, let down or held as there
    places_of = []

    def is_bass(pi, sys):
        staves = next((p["staves"] for p in side if p.get("out_page") == pi + 1), [])
        return any(abs(s["lines"][0] - sys["lines"][0]) < 10 and s["kind"] == "bass" for s in staves)

    if opts.guitar:
        pages = [[sys for sys in systems if not is_bass(pi, sys)] for pi, systems in enumerate(pages)]
    tunings = {}
    for bass in (False, True):
        lines = [(read_notes(sys), sys["boxes"][-1]["x1"] - sys["boxes"][0]["x0"], sys["spacing"]) for pi, systems in enumerate(pages) for sys in systems if is_bass(pi, sys) == bass]
        tunings[bass] = pick_tuning(lines, tracks, bass)
        if tunings[bass] != (BASS if bass else GUITAR):
            print(f"{'bass' if bass else 'guitar'}: frets taken in the Guitar Pro file's tuning, {' '.join(name([p]) for p in tunings[bass][: 4 if bass else 6][::-1])} (low to high)")
    for pi, systems in enumerate(pages):
        staves = next((p["staves"] for p in side if p.get("out_page") == pi + 1), [])
        staves_found += len(systems)
        for si, sys in enumerate(systems):
            near = [s for s in staves if abs(s["lines"][0] - sys["lines"][0]) < 10]
            bass = bool(near and near[0]["kind"] == "bass")
            tuning = tunings[bass]
            notes = read_notes(sys)
            if has_checked:
                want = checked.pop((pi + 1, si + 1), [])
                tally += score_reading(notes, want)
                notes = want
            left, right = sys["boxes"][0]["x0"], sys["boxes"][-1]["x1"]
            struck = strikes(notes, tuning, right - left, sys["spacing"])
            q, where = [b[0] for b in struck], [(left + b[1] * (right - left), b[2]) for b in struck]
            low += sum(c < 0.7 for c in sys["confidence"])
            if not q:
                continue
            fits = [(*align(q, [b[0] for b in t["beats"]]), t) for t in tracks if t["bass"] == bass]
            cost, path, track = min(fits, key=lambda f: f[0])
            kind = "bass" if bass else "guitar"
            onsets, sums = read_onsets(sys)
            places = [(w[0] - left) / (right - left) for w in where]
            times = [min(onsets, key=lambda o: abs(o[0] - p))[1] if onsets and min(abs(o[0] - p) for o in onsets) < 0.0085 else None for p in places]
            line_gaps = score_rhythm(path, times, track["beats"])
            gaps += line_gaps
            places_of += [({"page": pi, "sys": si, "lines": sys["lines"][: 4 if bass else 6], "track": track["name"], "x": where[q0][0], "x1": where[q0 + 1][0], "bar": bar}) for *_, q0, bar in line_gaps]
            bar_sums += sums
            slurs = [(x, tuning[s - 1] + f) for x, s, f, _ in read_marks(sys, "h")]
            slid = [(x, tuning[s - 1] + f, k) for x, s, f, k in read_marks(sys, "sio")]
            bowed = [(x, tuning[s - 1] + f, b) for x, s, f, b in read_marks(sys, "b")]
            for qi, ti, v in path:
                if v not in ("same", "variation"):
                    continue
                ours = {p for x, p in slurs if abs(x - places[qi]) * (right - left) < 0.5 * sys["spacing"]}
                both = q[qi] & track["beats"][ti][0]
                ours, theirs = ours & both, track["beats"][ti][3] & both
                legato += len(ours & theirs), len(ours - theirs), len(theirs - ours)
                if opts.verbose and ours != theirs:
                    print(f"     legato: page {pi + 1} line {si + 1} x {where[qi][0]:.0f}: tab {name(ours)}, Guitar Pro {name(theirs)} (bar {track['beats'][ti][1]})")
                for mark, score in slides.items():
                    ours = {p for x, p, k in slid if k == mark and abs(x - places[qi]) * (right - left) < 0.5 * sys["spacing"]} & both
                    theirs = {p for p, k in track["beats"][ti][4] if k == mark} & both
                    score += len(ours & theirs), len(ours - theirs), len(theirs - ours)
                    if opts.verbose and ours != theirs:
                        print(f"     slide {mark}: page {pi + 1} line {si + 1} x {where[qi][0]:.0f}: tab {name(ours)}, Guitar Pro {name(theirs)} (bar {track['beats'][ti][1]})")
                ours = {p: b for x, p, b in bowed if abs(x - places[qi]) * (right - left) < 0.5 * sys["spacing"] and p in both}
                theirs = {p: (high, end < high) for p, high, end in track["beats"][ti][5] if high and p in both}
                alike = [p for p in ours if p in theirs and ours[p][0] == theirs[p][0]]
                bends += len(alike), len(ours.keys() & theirs) - len(alike), len(ours.keys() - theirs), len(theirs.keys() - ours), sum(ours[p] == theirs[p] for p in alike)
                if opts.verbose and ours != theirs:
                    print(f"     bend: page {pi + 1} line {si + 1} x {where[qi][0]:.0f}: tab {ours}, Guitar Pro {theirs} (bar {track['beats'][ti][1]})")
            for bar in (near[0].get("rhythm", []) if near else []):
                for b in bar["beats"]:
                    drawn[1] += 1
                    ok = any(abs(box["x0"] + float(t.split()[0]) * (box["x1"] - box["x0"]) - b["x"]) < 0.02 * (box["x1"] - box["x0"]) + 6 and t.split()[1] == ("g8" if b["kind"] == "grace" else f"{b['dur']}{'.' * b['dots']}{'t3' if b.get('triplet') else ''}") for box, beats in zip(sys["boxes"], sys["bars"]) for t in beats)
                    drawn[0] += ok
                    if opts.verbose and not ok:
                        print("     rhythm not read back:", pi + 1, si + 1, b)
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
                if v in ("variation", "different", "extra"):
                    gp = track["beats"][ti] if ti is not None else None
                    misses.append({"page": pi + 1, "line": si + 1, "x": where[qi][0], "verdict": v, "read": where[qi][1], "mag": name(q[qi]), "gp": name(gp[0]) if gp else None, "track": track["name"],
                                   "bar": (gp or track["beats"][min(after, len(track["beats"]) - 1)])[1], "flagged": False, "lost": fit < 0.5, "lines": here["lines"], "spacing": sys["spacing"]})
                if v not in ("different", "extra") or fit < 0.5:
                    continue
                at = ti if ti is not None else after
                beside = [b[0] for b in track["beats"][max(0, at - 1) : at + (2 if ti is not None else 1)]]
                if all(judge(q[qi], b) == "different" for b in beside):
                    gp = track["beats"][min(at, len(track["beats"]) - 1)]
                    flags.append({**here, "x": where[qi][0], "mag": q[qi], "gp": gp[0] if ti is not None else None, "bar": gp[1], "text": where[qi][1]})
                    misses[-1]["flagged"] = True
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
    rhythm = []
    if gaps:
        ratio = max((0.5, 1, 1.5, 2), key=lambda r: sum(abs(a - r * b) < 0.01 for a, b, *_ in gaps))
        off = [(g, p) for g, p in zip(gaps, places_of) if abs(g[0] - ratio * g[1]) >= 0.01]
        good = len(gaps) - len(off)
        print(f"rhythm against Guitar Pro: {good}/{len(gaps)} gaps between beats the same ({good / len(gaps):.1%}); its note values are {1 / ratio:g}x the printed ones")
        # One flag for a run of neighbouring differences.
        for (a, b, *_), p in off if good > len(gaps) / 2 else []:  # else the PDF has no rhythm
            f = {**p, "gaps": [(a, ratio * b)]}
            if rhythm and all(rhythm[-1][k] == f[k] for k in ("page", "sys")) and rhythm[-1]["x1"] == f["x"]:
                rhythm[-1]["gaps"] += f["gaps"]
                rhythm[-1]["x1"] = f["x1"]
            else:
                rhythm.append(f)
        print(f"rhythm flagged: {len(rhythm)} passages")
    if bar_sums:
        full = max(set(bar_sums), key=bar_sums.count)
        print(f"bars that add up as read: {sum(abs(s - full) < 0.01 for s in bar_sums)}/{len(bar_sums)} (to {full:g} quarter notes)")
    if legato.any():
        hit, more, less = legato
        print(f"legato against Guitar Pro: {hit}/{hit + less} of its hammer-ons and pull-offs read; {hit}/{hit + more} of those read are in it")
    for k, what in (("s", "to the next fret"), ("i", "into a note"), ("o", "out of a note")):
        hit, more, less = slides[k]
        if slides[k].any():
            print(f"slides {what} against Guitar Pro: {hit}/{hit + less} of its slides read; {hit}/{hit + more} of those read are in it")
    if bends.any():
        hit, off, more, less, down = bends
        print(f"bends against Guitar Pro: {hit}/{hit + off + less} of its bends read ({off} more with another amount); {hit + off}/{hit + off + more} of those read are in it; {down}/{hit} let down again or not as there")
    if drawn[1]:
        print(f"rhythm drawn on the page and read back the same: {drawn[0]}/{drawn[1]}")
    print(f"flagged: {sum('mag' in f for f in flags)} beats and {sum('fit' in f for f in flags)} whole lines")
    for f in flags:
        print("  page", f["page"] + 1, describe(f))
    if opts.misses:
        opts.misses.write_text(json.dumps(misses))
    if opts.report:
        write_report(opts, flags, rhythm)


def length(quarters):
    for n in (1, 2, 4, 8, 16):
        for dots, k in (("", 1), (" dotted", 1.5)):
            if abs(quarters - 4 / n * k) < 0.01:
                return f"1/{n}{dots}" if n > 1 else f"whole{dots}"
    return f"{quarters:.3g} quarters"


def describe(f):
    if "gaps" in f:
        a, b = ("+".join(length(g[k]) for g in f["gaps"][:4]) + ("+..." if len(f["gaps"]) > 4 else "") for k in (0, 1))
        return f"line {f['sys'] + 1}: rhythm {a}, Guitar Pro {b} ({f['track']}, bar {f['bar']})"
    if "fit" in f:
        return f"line {f['sys'] + 1}: no passage of the Guitar Pro file fits this line ({f['fit']:.0%} of beats do); check by ear"
    gp = name(f["gp"]) if f["gp"] else "has no such beat"
    return f"line {f['sys'] + 1}: tab {name(f['mag'])}, Guitar Pro {gp} ({f['track']}, bar {f['bar']})"


def write_report(opts, flags, rhythm):
    doc = pymupdf.open(opts.pdf)
    red, blue = (0.85, 0.1, 0.1), (0.1, 0.3, 0.85)
    drawn = bool(rhythm)  # stems under the staff: labels go below them
    for f in flags:
        page = doc[f["page"]]
        y0, y1 = f["lines"][0] / 2, f["lines"][-1] / 2
        x = f["x"] / 2
        x1 = f["x1"] / 2 if "fit" in f else x
        page.draw_rect(pymupdf.Rect(x - 11, y0 - 9, x1 + 11, y1 + 9), color=red, width=1.2, fill=red, fill_opacity=0.04 if "fit" in f else 0.12)
        text = "no match in GP" if "fit" in f else f"GP: {name(f['gp']) if f['gp'] else 'none'}"
        sp = (f["lines"][1] - f["lines"][0]) / 2
        page.insert_text((x - 11, y1 + (3.6 * sp if drawn else 17)), text, fontsize=7, color=red)
    for f in rhythm:
        sp = (f["lines"][1] - f["lines"][0]) / 2
        y, x, x1 = f["lines"][-1] / 2 + 3.3 * sp, f["x"] / 2, f["x1"] / 2
        doc[f["page"]].draw_line((x, y), (x1, y), color=blue, width=2)
    flags = sorted([*flags, *rhythm], key=lambda f: (f["page"], f["sys"], f["x"]))
    w, h = doc[0].rect.width, 850
    lines = [f"{opts.pdf.stem}: magazine tab compared with the Guitar Pro file", "",
             "Red boxes mark beats where the tab, as read, has another note or a fundamentally different chord,",
             "and whole lines that match no passage of the Guitar Pro file.",
             "Same pitch on another string, and voicings of the same chord, are not marked.",
             "Blue lines under the stems mark where the time between two beats differs. The Guitar Pro lengths",
             "are doubled or halved to the magazine's note values.", ""]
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

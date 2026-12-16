"""Find the hammer-ons and pull-offs of a scanned tab staff and draw each as a small arc between
its two frets, where the app's reader looks for it. Used by clean-tab-scans.py.

Magazines print them in two ways: a slur over (or, for low strings, under) all the notes of a
run, or a letter H or P over the string between two frets.
"""

from functools import lru_cache

import cv2
import numpy as np

import tab_digits


def numbers(digits, clean, rows, sp):
    """The frets of each string from left to right: [[{x0, x1, fret, held}]]."""
    out = [[] for _ in rows]
    middle = lambda d: (d["x0"] + d["x1"]) / 2
    for d in sorted(digits, key=lambda d: d["x0"]):
        if d["glyph"] == "/":
            continue
        row = out[d["string"] - 1]
        last = row[-1] if row else None
        if last and last["fret"] in ("1", "2") and d["glyph"] != "x" and middle(d) - middle(last) < tab_digits.ONE * sp:
            last["fret"] += d["glyph"]
            last["x1"] = d["x1"]
        else:
            row.append({"x0": d["x0"], "x1": d["x1"], "fret": d["glyph"]})
    for row, y in zip(out, rows):
        for n in row:
            half, far = int(0.4 * sp), int(0.5 * sp)
            # A bracket is inked all the way down somewhere beside the number.
            side = lambda a, b: (clean[y - half : y + half + 1, max(0, a) : max(0, b)] < 160).any(axis=1).mean() > 0.9
            n["held"] = bool(side(n["x0"] - far, n["x0"] - 1) and side(n["x1"] + 2, n["x1"] + far))
    return out


# --- Slurs ---------------------------------------------------------------------------


def curve(xs, ys):
    """A parabola through the points: (how far it bows, up being above 0; typical error;
    difference in height between its ends)."""
    mid, half = (xs[0] + xs[-1]) / 2, max(1, (xs[-1] - xs[0]) / 2)
    u = (xs - mid) / half
    fit = np.polyfit(u, ys, 2)
    return fit[0], float(np.sqrt(np.mean((np.polyval(fit, u) - ys) ** 2))), 2 * abs(fit[1])


def find_slurs(ink, strings, sp):
    """[{x0, x1, up, pieces: labels, line}] and the label image. A slur is in
    pieces where it crossed a string or a bar line, or ran along a string."""
    n, labels, stats, _ = cv2.connectedComponentsWithStats(ink, connectivity=8)
    pieces = []
    for i in range(1, n):
        x, y, w, h, _ = stats[i]
        if w < 0.1 * sp or h > max(1.1 * sp, min(2.2 * sp, 0.1 * w)):
            continue
        part = labels[y : y + h, x : x + w] == i
        high = h - part.argmax(axis=0) - part[::-1].argmax(axis=0)  # from top to bottom ink, per column
        if np.percentile(high, 80) > 0.35 * sp:
            continue
        ys = y + (part.argmax(axis=0) + h - 1 - part[::-1].argmax(axis=0)) / 2
        pieces.append((i, np.arange(x, x + w, dtype=float), ys))
    out, used = [], set()
    for i, xs, ys in sorted(pieces, key=lambda p: -len(p[1])):
        if i in used or len(xs) < 0.3 * sp:
            continue
        mine = [i]
        while True:
            for j, xs2, ys2 in pieces:
                gap = max(xs2[0] - xs[-1], xs[0] - xs2[-1])
                at = (ys[-1] + ys2[0]) / 2 if xs2[0] > xs[-1] else (ys[0] + ys2[-1]) / 2
                along = min(abs(at - v) for v in strings) < 0.1 * sp
                if j in used or j in mine or not 0 < gap < (1.3 if along else 0.5) * sp:
                    continue
                order = np.argsort(np.concatenate([xs, xs2]))
                both = np.concatenate([xs, xs2])[order], np.concatenate([ys, ys2])[order]
                bow, error, tilt = curve(*both)
                if error < 0.07 * sp + 0.08 * abs(bow) and abs(bow) > 0.07 * sp and tilt < max(0.4 * sp, curve(xs, ys)[2]):
                    xs, ys = both
                    mine.append(j)
                    break
            else:
                break
        bow, error, tilt = curve(xs, ys)
        if xs[-1] - xs[0] < 0.6 * sp or error > 0.07 * sp + 0.08 * abs(bow) or abs(bow) < 0.08 * sp or tilt > 0.4 * sp:
            continue
        used |= set(mine)
        out.append({"x0": xs[0], "x1": xs[-1], "up": bow > 0, "pieces": mine, "line": (xs, ys)})
    return out, labels


def faint_ends(slur, raw, strings, sp):
    """Where the slur starts and ends in the scan, and their height: [(x, y)]. Its thin ends are
    lost in the cleaning."""
    xs, ys = slur["line"]
    k = max(4, min(len(xs) // 3, int(0.5 * sp)))
    # The ends of a long one are fainter for longer.
    reach, dark = (2.2, 232) if len(xs) > 8 * sp else (1.2, 215)
    out = []
    for step, part in ((-1, slice(None, k)), (1, slice(-k, None))):
        x, end = xs[0] if step < 0 else xs[-1], xs[0] if step < 0 else xs[-1]
        slope, y = np.polyfit(xs[part] - x, ys[part], 1)
        height = y
        lost = 0
        for n in range(1, int(reach * sp)):
            c, at = int(x + step * n), y + slope * step * n
            if not 0 <= c < raw.shape[1] or lost > 3:
                break
            if min(abs(at - v) for v in strings) < 0.28 * sp:
                continue  # crossing a string tells nothing
            a = max(0, int(at) - 3)
            spot = raw[a : int(at) + 5, c]
            if len(spot) and spot.min() < dark:
                end, lost = c, 0
                y += 0.3 * (a + float(spot.argmin()) - at)
                height = y + slope * step * n
            else:
                lost += 1
        out.append((end, height))
    return out


# --- Letters -------------------------------------------------------------------------


@lru_cache
def alphabet():
    box = (24, 32)
    return [(c, cv2.resize(tab_digits.type_of(c, 64), box, interpolation=cv2.INTER_AREA).astype(np.float32)) for c in "ABCDEFGHIKLMNOPRSTUVXYZ0123456789"]


def find_letters(ink, raw, strings, sp):
    """[{x, y, box}] of each H or P that stands alone (not BU, PH or a word)."""
    n, _, stats, _ = cv2.connectedComponentsWithStats(cv2.morphologyEx(ink, cv2.MORPH_CLOSE, np.ones((5, 3), np.uint8)), connectivity=8)
    out = []
    for i in range(1, n):
        x, y, w, h, _ = stats[i]
        if not (0.5 * sp < h < 1.1 * sp and 0.35 * sp < w < 0.85 * sp):
            continue
        gap = np.maximum(stats[1:, 0] - (x + w), x - (stats[1:, 0] + stats[1:, 2]))
        level = np.minimum(stats[1:, 1] + stats[1:, 3], y + h) - np.maximum(stats[1:, 1], y) > 0.4 * h
        if ((gap < 0.4 * sp) & level & (stats[1:, 3] > 0.35 * sp) & (np.arange(1, n) != i)).any():
            continue
        # The letter can stand on a string, or with its foot just over it.
        score = {}
        for end in {y + h, *(int(s) + k for s in strings for k in (-2, 1) if y + 0.65 * h < s < y + h + 1)}:
            seen = cv2.resize(raw[y:end, x : x + w], (24, 32), interpolation=cv2.INTER_AREA).astype(np.float32)
            if seen.std() > 1:
                for c, t in alphabet():
                    score[c] = max(score.get(c, 0), float(np.corrcoef(seen.ravel(), t.ravel())[0, 1]))
        if not score:
            continue
        best = max(score, key=score.get)
        if best in "HP" and score[best] > 0.6:
            out.append({"x": x + w / 2, "y": y + h / 2, "box": (x, y, x + w, y + h)})
    return out


# --- Both ----------------------------------------------------------------------------


def slid(raw, a, b, y, sp):
    """Is there a slide's stroke between the numbers a and b? It slants, so it is further along
    above the string than below it, or the other way round; a bar line is not."""
    x0, x1 = a["x1"] + 3, b["x0"] - 2
    if a["held"]:
        x0 += int(0.45 * sp)
    near, far = int(0.12 * sp), int(0.32 * sp)
    sides = raw[y - far : y - near, x0 : max(x0, x1)], raw[y + near + 1 : y + far + 1, x0 : max(x0, x1)]
    cols = [np.nonzero((side < 130).any(axis=0))[0] for side in sides]
    return min(len(c) for c in cols) >= 2 and abs(cols[0].mean() - cols[1].mean()) > 0.1 * sp


def wipe(part, gone, labels):
    """Blank ink and its grey edge, but nothing that belongs to other ink."""
    edge = cv2.dilate(gone.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
    part[gone | edge & (labels == 0) & (part >= 160)] = 255


def take(clean, raw, rows, x0, x1, sp, digits):
    """Take the slurs and letters of one staff out of `clean`. Returns the hammer-ons and
    pull-offs: [(string index, number before, number after, slur is above)]."""
    top, bottom = max(0, int(rows[0] - 3.2 * sp)), int(rows[-1] + 1.1 * sp)
    frets = numbers(digits, clean, rows, sp)
    ink = (clean[top:bottom] < 160).astype(np.uint8)
    ink[:, : max(0, x0)] = 0
    ink[:, x1 + 1 :] = 0
    scan = raw[top:bottom].copy()
    for d in digits:
        if d["glyph"] != "/":
            y = rows[d["string"] - 1] - top
            ink[max(0, int(y - 0.42 * sp)) : int(y + 0.42 * sp), d["x0"] - 1 : d["x1"] + 2] = 0
            scan[max(0, int(y - 0.45 * sp)) : int(y + 0.45 * sp), d["x0"] - 3 : d["x1"] + 4] = 255
    middle = lambda n: (n["x0"] + n["x1"]) / 2
    slurs, labels = find_slurs(ink, [y - top for y in rows], sp)
    found = {}

    def pairs(j, a, b, up):
        """The hammer-ons from number a to number b of string j, and of chords with them."""
        out = []
        for m, n in zip(frets[j][a:b], frets[j][a + 1 : b + 1]):
            for k, row in enumerate(frets):
                same = [next((i for i, o in enumerate(row) if abs(middle(o) - middle(e)) < 0.5 * sp), None) for e in (m, n)]
                if None in same or same[1] != same[0] + 1:
                    continue
                c, d = row[same[0]], row[same[1]]
                if not d["held"] and c["fret"] != d["fret"] and "x" not in (c["fret"], d["fret"]) and not slid(raw, c, d, rows[k], sp):
                    out.append((k, c, d, up))
        return out

    for s in slurs:
        (left, y), (right, z) = faint_ends(s, scan, [y - top for y in rows], sp)
        ends = {}
        for j, row in enumerate(frets):
            away = (rows[j] - top - (y + z) / 2) * (1 if s["up"] else -1) / sp
            if not 0.35 < away < 1.75 or len(row) < 2:
                continue
            a = min(range(len(row)), key=lambda k: abs(middle(row[k]) - left))
            b = min(range(len(row)), key=lambda k: abs(middle(row[k]) - right))
            if a < b and max(abs(middle(row[a]) - left), abs(middle(row[b]) - right)) < 1.1 * sp:
                ends[away] = (j, a, b)
        if not ends:
            continue
        here = pairs(*ends[min(ends)], s["up"])
        if here:
            found.update({(p[0], p[1]["x0"]): p for p in here})
            wipe(clean[top:bottom], np.isin(labels, s["pieces"]), labels)
    for l in find_letters(ink, raw[top:bottom], [y - top for y in rows], sp):
        for j, row in enumerate(frets):
            if not 0.85 < (rows[j] - top - l["y"]) / sp < 1.85:
                continue
            b = next((k for k, n in enumerate(row) if middle(n) > l["x"]), 0)
            here = pairs(j, b - 1, b, True) if b and middle(row[b]) - l["x"] < 2.5 * sp else []
            if here:
                found.update({(p[0], p[1]["x0"]): p for p in here})
                a, y, c, d = l["box"]
                clean[top + y - 1 : top + d + 1, a - 1 : c + 1] = 255
    return list(found.values())


def draw(out, before, rows, sp, pairs):
    """Draw the arcs. `before` is the page before the rhythm was drawn: a held note drawn since
    then between the two frets is the one that is hammered from."""
    u = lambda v: int(round(v * sp))
    page = out.copy()
    # Arcs all along a string at one height would pass for a string themselves.
    crowded = {j for j in range(len(rows)) if sum(n["x0"] - m["x1"] for k, m, n, _ in pairs if k == j) > 0.25 * out.shape[1]}
    for i, (j, m, n, up) in enumerate(sorted(pairs, key=lambda p: (p[0], p[1]["x0"]))):
        y, side = rows[j], -1 if up else 1
        a, b = (m["x0"] + m["x1"]) // 2 + u(0.1), (n["x0"] + n["x1"]) // 2 - u(0.1)
        new = (page[y - u(0.3) : y + u(0.3), m["x1"] : n["x0"]] < 100) & (before[y - u(0.3) : y + u(0.3), m["x1"] : n["x0"]] >= 100)
        cols = np.nonzero(new.any(axis=0))[0]
        if len(cols):
            a = m["x1"] + int(cols[-1]) + u(0.12)
        elif m["held"]:
            a = m["x1"] + u(0.55)
        if j in crowded and b - a > 1.5 * sp:
            a, b = a + u(0.25), b - u(0.25)
        # It must not touch a fret, or neither is read: flatter between the frets of a chord.
        ink = cv2.dilate((out[y - 2 * u(1) : y + 2 * u(1)] < 150).astype(np.uint8), np.ones((3, 3), np.uint8))
        shapes = [(0, end, bow) for end in (0.47, 0.53, 0.6, 0.68) for bow in ((0.12, 0.2) if j in crowded and i % 2 else (0.3, 0.14) if j in crowded else (0.25, 0.14))] + [(0, 0.43, 0.08), (0, 0.48, 0.08)] + [(1, end, bow) for end in (0.47, 0.35, 0.2) for bow in (0.2, 0.12)]
        for inside, end, bow in shapes:
            c, d = (max(a, m["x1"] + 3), n["x0"] - 3) if inside else (a, b)
            t = np.linspace(-1, 1, 24)
            path = np.round(np.stack([np.linspace(c, d, 24), y + side * (end + bow * (1 - t**2)) * sp], axis=1)).astype(np.int32)
            trial = np.zeros_like(ink)
            cv2.polylines(trial, [path - [0, y - 2 * u(1)]], False, 1, 3)
            if d - c >= 0.62 * sp and not (trial & ink).any():
                cv2.polylines(out, [path], False, 0, 3)
                break

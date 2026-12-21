"""Find the hammer-ons, pull-offs and slides of a scanned tab staff and draw them where the app's
reader looks for them: a small arc, or a short stroke, between the two frets. Used by
clean-tab-scans.py.

Magazines print hammer-ons and pull-offs in two ways: a slur over (or, for low strings, under)
all the notes of a run, or a letter H or P over the string between two frets. A slide is a
slanted stroke on the string, with or without a slur over it, or a letter S. A stroke with a
fret at one end only slides into or out of that fret.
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
    """[{x, y, box, letter}] of each H, P or S that stands alone (not BU, PH or a word)."""
    n, _, stats, _ = cv2.connectedComponentsWithStats(cv2.morphologyEx(ink, cv2.MORPH_CLOSE, np.ones((5, 3), np.uint8)), connectivity=8)
    out = []
    for i in range(1, n):
        x, y, w, h, _ = stats[i]
        if not (0.5 * sp < h < 1.35 * sp and 0.35 * sp < w < 0.85 * sp):
            continue
        gap = np.maximum(stats[1:, 0] - (x + w), x - (stats[1:, 0] + stats[1:, 2]))
        level = np.minimum(stats[1:, 1] + stats[1:, 3], y + h) - np.maximum(stats[1:, 1], y) > 0.4 * h
        if ((gap < 0.4 * sp) & level & (stats[1:, 3] > 0.35 * sp) & (np.arange(1, n) != i)).any():
            continue
        # The letter can stand on a string, or with its foot just over it.
        score = {}
        trims = [(y, end) for end in {y + h, *(int(s) + k for s in strings for k in (-2, 1) if y + 0.65 * h < s < y + h + 1)}]
        if h > 0.97 * sp:  # a string touches its top or its foot, and bits of it are left
            trims += [(y + a, y + h - b) for a in (0, 3, 6) for b in (0, 3, 6)]
        for start, end in trims:
            seen = cv2.resize(raw[start:end, x : x + w], (24, 32), interpolation=cv2.INTER_AREA).astype(np.float32)
            if seen.std() > 1:
                for c, t in alphabet():
                    if c == "S" or start == y:
                        score[c] = max(score.get(c, 0), float(np.corrcoef(seen.ravel(), t.ravel())[0, 1]))
        if not score:
            continue
        best = max(score, key=score.get)
        if best in ("S" if h >= 1.1 * sp else "HPS") and score[best] > 0.6:
            out.append({"x": x + w / 2, "y": y + h / 2, "box": (x, y, x + w, y + h), "letter": best})
    return out


# --- Slides --------------------------------------------------------------------------


def strokes(raw, rows, j, x0, x1, sp):
    """The straight slanted strokes on string j between x0 and x1 in the scan:
    [(x at the left, y there, x at the right, y there)], y from the string, down being above 0."""
    far = int(0.75 * sp)
    y0 = int(rows[j]) - far
    if x1 - x0 < 0.15 * sp or y0 < 0:
        return []
    dark = raw[y0 : y0 + 2 * far + 1, x0:x1] < 150
    # Where the string really runs here, and how thick it is; nothing can be seen under it.
    line = dark.mean(axis=1)
    near = range(far - int(0.25 * sp), far + int(0.25 * sp) + 1)
    mid = max(near, key=lambda y: (line[max(0, y - 1) : y + 2].sum(), -abs(y - far)))
    hidden_row = np.zeros(len(dark), bool)
    hidden_row[mid - 3 : mid + 4] = True
    staff = raw[int(rows[0]) : int(rows[-1]) + 1, x0:x1] < 170
    hidden_col = cv2.dilate((staff.mean(axis=0) > 0.85).astype(np.uint8), np.ones((5, 1), np.uint8)).ravel() > 0
    dark[hidden_row] = False
    dark[:, hidden_col] = False
    rng, out = np.random.default_rng(0), []
    for _ in range(2):
        ys, xs = np.nonzero(dark)
        if len(xs) < 12:
            break
        pick = rng.integers(0, len(xs), (500, 2))
        best = None
        for a, b in pick:
            dx, dy = xs[b] - xs[a], ys[b] - ys[a]
            if abs(dx) < 4 or abs(dy) < 3 or not 0.08 < abs(dy / dx) < 3.2:
                continue
            m = dy / dx
            away = np.abs(ys - ys[a] - m * (xs - xs[a])) / np.hypot(1, m)
            on = away < 1.7
            if best is None or on.sum() > best[0]:
                best = on.sum(), m, ys[a] - m * xs[a]
        if best is None:
            break
        _, m, c = best
        # Follow it from end to end: the longest stretch without a hole.
        steps = int(np.hypot(1, m) * (x1 - x0)) + 1
        tx = np.linspace(0, x1 - x0 - 1, steps)
        ty = c + m * tx
        inside = (ty >= 1) & (ty <= len(dark) - 2)
        tx, ty = tx[inside], ty[inside]
        ix, iy = np.round(tx).astype(int), np.round(ty).astype(int)
        seen = dark[iy, ix] | dark[iy - 1, ix] | dark[iy + 1, ix]
        blind = hidden_row[iy] | hidden_col[ix]
        runs, start, hole = [], None, 0
        for k in range(len(tx)):
            if seen[k]:
                start, last, hole = (k if start is None else start), k, 0
            elif start is not None and not blind[k]:
                hole += 1
                if hole > 3:
                    runs.append((start, last))
                    start, hole = None, 0
        if start is not None:
            runs.append((start, last))
        a, b = max(runs, key=lambda r: seen[r[0] : r[1] + 1].sum(), default=(0, 0))
        wide, high = tx[b] - tx[a], abs(ty[b] - ty[a])
        away = np.abs(ys - c - m * xs) / np.hypot(1, m)
        box = (xs >= tx[a] - 3) & (xs <= tx[b] + 3)
        # In a chord the strokes of the next strings run beside it, one string spacing off.
        beside = np.abs(np.abs(ys - c - m * xs) - sp) / np.hypot(1, m) < 4
        other = (box & (away > 3.5) & ~beside).sum() / max(1, (box & (away <= 3.5)).sum())
        # The side of a triangle round a fret, or a bend's arrow, goes on past the next string.
        on = False
        for x, y, way in ((tx[a], ty[a], -1), (tx[b], ty[b], 1)):
            reach = np.arange(4, int(0.35 * sp)) * way / np.hypot(1, m)
            px, py = np.round(x0 + x + reach).astype(int), np.round(y0 + y + m * reach).astype(int)
            fits = (px > 0) & (px < raw.shape[1]) & (py > 1) & (py < len(raw) - 2) & (np.abs(py[:, None] - np.array(rows)).min(axis=1) > 3)
            px, py = px[fits], py[fits]
            on |= len(px) > 3 and (np.minimum(np.minimum(raw[py, px], raw[py - 1, px]), raw[py + 1, px]) < 150).mean() > 0.7
        ends = ty[a] - mid, ty[b] - mid
        # The halves of a bracket, or of a diamond round a fret, slant too, but it comes back.
        upper, lower = (xs[box & (away < 0.7 * sp) & ~beside & side] for side in (ys < mid - 0.15 * sp, ys > mid + 0.15 * sp))
        bowed = abs(m) > 0.7 and len(upper) > 3 and len(lower) > 3 and (lower.mean() - upper.mean()) * np.sign(m) < 0.3 * sp / abs(m)
        if (
            0.2 * sp < wide < 4.2 * sp
            and 0.28 * sp < high < 1.4 * sp
            and seen[a : b + 1].sum() * abs(m) / np.hypot(1, m) > 0.18 * sp
            and abs(sum(ends)) / 2 < 0.4 * sp
            and min(map(abs, ends)) < 0.68 * sp
            and other < 0.3
            and not bowed
            and not (on and max(map(abs, ends)) > 0.6 * sp)
        ):
            out.append((x0 + tx[a], ends[0], x0 + tx[b], ends[1]))
        dark[ys[box & (away <= 3.5)], xs[box & (away <= 3.5)]] = False
    return out


def past_bracket(raw, y, x, way, sp):
    """Where the round bracket beside a number ends, if one is there: the number ends at x, and
    the bracket is to its right (way 1) or left (-1). Else x."""
    a, b = sorted((x + way, x + way * int(0.85 * sp)))
    if a < 0 or b > raw.shape[1]:
        return x
    ink = (raw[:, a:b] < 150)[int(y - 0.5 * sp) : int(y + 0.5 * sp) + 1]
    ys, xs = np.nonzero(ink)
    ys = ys - 0.5 * sp
    top, bottom, mid = (xs[part] for part in (ys < -0.36 * sp, ys > 0.36 * sp, (np.abs(ys) > 0.13 * sp) & (np.abs(ys) < 0.28 * sp)))
    if min(len(top), len(bottom), len(mid)) < 3 or np.ptp(np.concatenate([top, bottom, mid])) > 0.4 * sp:
        return x
    if min((mid.mean() - end.mean()) * way for end in (top, bottom)) < 0.05 * sp:
        return x
    return a + (int(mid.max()) + 3 if way > 0 else int(mid.min()) - 3)


def find_slides(raw, rows, frets, x0, x1, sp):
    """[(kind, string index, number before, number after, strokes's box)]: kind s from one number
    to the next, o out of the one before, downwards, i into the one after, from below. None
    is left as printed: out upwards or in from above, which the app has no sign for, or the foot
    of a bend."""
    out = []
    for j, row in enumerate(frets):
        for a, b in zip([None, *row], [*row, None]):
            left = a["x1"] + 2 + (int(0.4 * sp) if a["held"] else 0) if a else x0 + 3
            right = b["x0"] - 1 - (int(0.4 * sp) if b["held"] else 0) if b else x1 - 2
            left, right = (left if a else max(left, int(right - 3 * sp))), (right if b else min(right, int(left + 6 * sp)))
            if a and not a["held"]:
                left = past_bracket(raw, rows[j], left, 1, sp)
            if b and not b["held"]:
                right = past_bracket(raw, rows[j], right, -1, sp)
            for p, u, q, v in strokes(raw, rows, j, left, right, sp):
                up = u > v
                before, after = (p - left) / sp if a else 99, (right - q) / sp if b else 99
                real = a and b and "x" not in (a["fret"], b["fret"]) and not b["held"] and a["fret"] != b["fret"]
                if real and before < 1.1 and after < 1.5 and (int(b["fret"]) > int(a["fret"])) == up:
                    kind = "s"
                elif after < min(before, 0.9):
                    kind = "i" if up and b["fret"] != "x" and not b["held"] else None
                elif a:
                    kind = None if up or a["fret"] == "x" else "o"
                else:
                    continue
                if kind != "s" and abs(u - v) > 2.2 * (q - p):
                    continue  # more likely a bit of a digit or a bracket
                out.append((kind, j, a, b, (int(p), int(min(u, v)), int(q), int(max(u, v)))))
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
    """Take the slurs, letters and slides of one staff out of `clean`. Returns the hammer-ons and
    pull-offs: [(string index, number before, number after, slur is above)], and the slides:
    [(kind, string index, number before, number after, where its stroke starts)], see find_slides."""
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
    found, slides = {}, {}
    for kind, j, a, b, (p, u, q, v) in find_slides(raw, rows, frets, x0, x1, sp):
        slides[kind or "?", j, (b if kind == "i" else a or b)["x0"]] = kind, j, a, b, p
        if kind:
            clean[max(0, int(rows[j]) + u - 4) : int(rows[j]) + v + 5, p - 2 : q + 3] = 255

    def pairs(j, a, b, up, slide=False):
        """The hammer-ons from number a to number b of string j, and of chords with them.
        Those with a slide's stroke, or all of them if `slide`, go to `slides`."""
        out = []
        for m, n in zip(frets[j][a:b], frets[j][a + 1 : b + 1]):
            for k, row in enumerate(frets):
                same = [next((i for i, o in enumerate(row) if abs(middle(o) - middle(e)) < 0.5 * sp), None) for e in (m, n)]
                if None in same or same[1] != same[0] + 1:
                    continue
                c, d = row[same[0]], row[same[1]]
                if d["held"] or c["fret"] == d["fret"] or "x" in (c["fret"], d["fret"]):
                    continue
                if slide or ("s", k, c["x0"]) in slides or slid(raw, c, d, rows[k], sp):
                    slides.setdefault(("s", k, c["x0"]), ("s", k, c, d, None))
                    out.append(None)
                else:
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
            found.update({(p[0], p[1]["x0"]): p for p in here if p})
            wipe(clean[top:bottom], np.isin(labels, s["pieces"]), labels)
    for l in find_letters(ink, raw[top:bottom], [y - top for y in rows], sp):
        for j, row in enumerate(frets):
            if not 0.85 < (rows[j] - top - l["y"]) / sp < 1.85:
                continue
            b = next((k for k, n in enumerate(row) if middle(n) > l["x"]), 0)
            reach = 5 if l["letter"] == "S" else 2.5
            here = pairs(j, b - 1, b, True, l["letter"] == "S") if b and middle(row[b]) - l["x"] < reach * sp else []
            if here:
                found.update({(p[0], p[1]["x0"]): p for p in here if p})
                a, y, c, d = l["box"]
                clean[top + y - 1 : top + d + 1, a - 1 : c + 1] = 255
    return list(found.values()), list(slides.values())


def drawn_since(page, before, y, x0, x1, sp):
    """The columns from x0 with ink on the string at y that came after `before`: a held note."""
    half = int(round(0.3 * sp))
    new = (page[y - half : y + half, x0:x1] < 100) & (before[y - half : y + half, x0:x1] >= 100)
    return x0 + np.nonzero(new.any(axis=0))[0]


def draw_slides(out, before, rows, sp, slides):
    """Draw each slide as a short stroke: "/" up, "\\" down. Returns those that found no room."""
    left_out = []
    for kind, j, m, n, start in slides:
        if not kind:
            continue
        y = rows[j]
        a = m["x1"] + (int(0.45 * sp) if m["held"] else 0) if m else None
        b = n["x0"] - (int(0.45 * sp) if n["held"] else 0) if n else None
        if kind != "i":
            # A held note drawn since then is the one that slides.
            cols = drawn_since(out, before, y, a, b - 2 if b else min(out.shape[1], int(a + 6 * sp)), sp)
            cols = cols[cols < b - 0.5 * sp] if b else cols
            if start is not None:  # (but not a rest after it, or one over a stroke right by its number)
                cols = cols[cols < start + sp] if start - a > 1.1 * sp else cols[:0]
            a = int(cols[-1]) if len(cols) else a
            # The reader measures from the number, not from its bracket.
            near = 0.6 * sp if len(cols) or m["held"] else 0.95 * sp
        up = kind == "i" or kind == "s" and int(n["fret"]) > int(m["fret"])
        page = cv2.dilate((out[y - int(sp) : y + int(sp)] < 225).astype(np.uint8), np.ones((3, 5), np.uint8))
        page[[k for k in range(len(page)) if abs(k - int(sp)) <= 3]] = cv2.dilate((out[y - 3 : y + 4] < 150).astype(np.uint8), np.ones((1, 5), np.uint8))
        inked = cv2.dilate((out[y - int(sp) : y + int(sp)] < 150).astype(np.uint8), np.ones((3, 3), np.uint8))  # a long one can cross a bar line
        shapes = []
        for wide, high in ((0.6, 0.6), (0.45, 0.6), (0.32, 0.6), (0.22, 0.55), (0.17, 0.45)):
            if kind == "s":
                c, d = a + 3, b - 3 - wide * sp
                c, d = max(c, b - (2.1 + wide) * sp), min(d, a + near)
                mid = (a + b - wide * sp) / 2
            elif kind == "o":
                c, d = a + 4, a + near
                mid = a + 0.3 * sp
            else:
                c, d = b - (0.7 + wide) * sp, b - 4 - wide * sp
                mid = b - (0.25 + wide) * sp
            if c <= d:
                shapes += [(x, x + wide * sp, high) for x in sorted(np.linspace(c, d, 9), key=lambda x: abs(x - mid))]
        if kind == "s" and b - a > 2.2 * sp:  # too far apart for a short one
            shapes += [(a + k * sp, b - 0.25 * sp, 0.7) for k in (0.25, 0.4, 0.55)]
        for c, d, high in shapes:
            ends = [(int(round(x)), int(round(y + s * high * sp / 2))) for x, s in ((c, 1 if up else -1), (d, -1 if up else 1))]
            long = d - c > 1.2 * sp
            trial = np.zeros_like(page)
            cv2.line(trial, *[(x, v - y + int(sp)) for x, v in ends], 1, 2)
            if not (trial & (inked if long else page)).any():
                cv2.line(out, *ends, 0, 2, cv2.LINE_AA)
                break
        else:
            left_out.append((kind, j, m, n, start))
    return left_out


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

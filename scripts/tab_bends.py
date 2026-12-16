"""Find the bends of a scanned tab staff and draw them where the app's reader looks for them: an
arrow from the fret up over the staff, with how far above it. Used by clean-tab-scans.py.

Magazines print bends in two ways:
  - an arrow curving up from the fret, with "full", "1/2", "1/4" ... above its head. A second arrow
    down from there is the release. Frets under a dashed line from the head are struck while bent.
  - the fret, then in brackets the fret it is bent to: 13 BU (15). BD (13) is the release, PB 13
    over a (15) a note bent before it is struck, and RP over a second (15) strikes it again.
Either way it becomes one note with a bend: the fret in brackets goes.
"""

from functools import lru_cache

import cv2
import numpy as np
import pymupdf

import tab_digits
import tab_slurs

LABELS = {"full": 2, "1/2": 1, "1/4": 0.5, "3/4": 1.5, "1 1/2": 3, "1 1/4": 2.5, "2": 4, "11/2": 3}  # semitones


@lru_cache
def set_in_type(text, height, font="helv"):
    """A word black on white, cut to its ink."""
    page = pymupdf.open().new_page(width=260, height=70)
    page.insert_text((10, 50), text, fontsize=40, fontname=font)
    pix = page.get_pixmap(dpi=72 * 4, colorspace=pymupdf.csGRAY)
    img = np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.stride)[:, : pix.width]
    ys, xs = np.nonzero(img < 128)
    img = img[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
    return cv2.resize(img, (max(3, round(height * img.shape[1] / img.shape[0])), height), interpolation=cv2.INTER_AREA)


def middle(n):
    return (n["x0"] + n["x1"]) / 2


def find_words(raw, word, sp, sure=0.62, sizes=(0.6, 0.66, 0.72, 0.78), font="hebo"):
    """[(score, x0, y0, x1, y1)] of a word in the scan; strings may run through it."""
    hits = []
    for high in sizes:
        t = set_in_type(word, int(round(high * sp)), font)
        for wide in (0.92, 1.05):
            form = cv2.resize(t, (int(round(t.shape[1] * wide)), t.shape[0]), interpolation=cv2.INTER_AREA)
            form = cv2.copyMakeBorder(form, 2, 2, 3, 3, cv2.BORDER_CONSTANT, value=255)
            if raw.shape[0] <= form.shape[0] or raw.shape[1] <= form.shape[1]:
                continue
            score = cv2.matchTemplate(raw, form, cv2.TM_CCOEFF_NORMED)
            top = (score == cv2.dilate(score, np.ones((9, 9), np.uint8))) & (score > sure)
            hits += [(float(score[y, x]), int(x), int(y), int(x + form.shape[1]), int(y + form.shape[0])) for y, x in zip(*np.nonzero(top))]
    out = []
    for s, *box in sorted(hits, reverse=True):
        if all(abs(box[0] - o[1]) > 0.6 * sp or abs(box[1] - o[2]) > 0.6 * sp for o in out):
            out.append((s, *box))
    return out


# --- Arrows --------------------------------------------------------------------------


def heads(ink, sp):
    """Arrow heads: [(x, y of the tip, y of the foot, +1 up or -1 down)]."""
    # A hollow head counts as a solid one.
    filled = ink.copy()
    n, _, st, _ = cv2.connectedComponentsWithStats((ink == 0).astype(np.uint8), connectivity=4)
    holes = cv2.connectedComponents((ink == 0).astype(np.uint8), connectivity=4)[1]
    small = [i for i in range(1, n) if st[i][4] < 0.1 * sp * sp]
    filled[np.isin(holes, small)] = 1
    out = []
    for size in (0.17, 0.22, 0.28):  # wider than the shaft, which may be thick or thin
        size = max(3, int(round(size * sp)))
        core = cv2.morphologyEx(filled, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (size, size)))
        n, lab, st, _ = cv2.connectedComponentsWithStats(core, connectivity=8)
        for i in range(1, n):
            x, y, w, h, area = st[i].tolist()
            if not (0.2 * sp < w < 2.2 * sp and 0.15 * sp < h < 0.75 * sp) or any(abs(x + w / 2 - o[0]) < 0.4 * sp and abs(y - min(o[1], o[2])) < 0.5 * sp for o in out):
                continue
            # From its first ink to its last: the ends of a slur are far apart.
            width = np.array([np.ptp(np.flatnonzero(row)) + 1 for row in lab[y : y + h, x : x + w] == i])
            k = max(1, h // 3)
            a, b = width[:k].mean(), width[-k:].mean()
            if max(a, b) < 1.3 * min(a, b):
                continue
            if b > a and w < 1.1 * sp:
                out.append((x + w / 2, y, y + h, 1))
            elif a > b and ink[max(0, y - int(0.25 * sp)) : max(0, y - 2), x + w // 4 : x + w - w // 4].any(axis=1).mean() > 0.5:
                out.append((x + w / 2, y + h, y, -1))
    return out


def shaft(ink, x, y, sp):
    """Follow an arrow down from the foot of its head: (x, y) where it starts, by its fret."""
    x, y, lost = int(round(x)), int(y), 0
    at = x, y
    for _ in range(int(7 * sp)):
        y += 1
        if y >= len(ink) or lost > 0.4 * sp:
            break
        a = max(0, x - 5)
        cols = np.flatnonzero(ink[y, a : x + 4])
        if not len(cols):
            lost += 1
            continue
        lost = 0
        x = a + int(cols[np.abs(cols - (x - a)).argmin()])
        # Near its start it runs almost level.
        while x > 0 and ink[max(0, y - 1) : y + 2, x - 1].any() and ink[y, max(0, x - 1)]:
            x -= 1
        at = x, y
    return at


def read_label(raw, x, y, sp):
    """(semitones, box) of what stands above the head of an arrow at (x, y), or (None, None)."""
    a, top = max(0, int(x - 1.5 * sp)), max(0, int(y - 1.35 * sp))
    spot = raw[top : max(top, int(y - 0.02 * sp)), a : int(x + 1.5 * sp)]
    if min(spot.shape) < 8:
        return None, None
    n, _, st, mid = cv2.connectedComponentsWithStats((spot < 150).astype(np.uint8), connectivity=8)
    parts = [st[i] for i in range(1, n) if 0.3 * sp < st[i][3] < 0.95 * sp and st[i][2] < 1.2 * sp and st[i][1] > 0]
    if not parts:
        return None, None
    # The word nearest to the middle.
    parts.sort(key=lambda s: s[0])
    words = [[parts[0]]]
    for p in parts[1:]:
        last = max(q[0] + q[2] for q in words[-1])
        words[-1].append(p) if p[0] - last < 0.35 * sp else words.append([p])
    word = min(words, key=lambda w: abs((w[0][0] + max(q[0] + q[2] for q in w)) / 2 - (x - a)))
    l, r = min(q[0] for q in word), max(q[0] + q[2] for q in word)
    t, b = min(q[1] for q in word), max(q[1] + q[3] for q in word)
    if abs((l + r) / 2 - (x - a)) > 0.8 * sp:
        return None, None
    seen = cv2.resize(spot[t:b, l:r], (48, 24), interpolation=cv2.INTER_AREA).astype(np.float32).ravel()
    score = {}
    for label in LABELS:
        form = set_in_type(label, 48)
        like = np.corrcoef(seen, cv2.resize(form, (48, 24), interpolation=cv2.INTER_AREA).astype(np.float32).ravel())[0, 1]
        score[label] = like - 0.5 * abs(np.log((r - l) / (b - t) / (form.shape[1] / form.shape[0])))
    best = max(score, key=score.get)
    return (LABELS[best] if score[best] > 0.35 else None), (a + l, top + t, a + r, top + b)


def dashes(raw, x, y, sp):
    """Where the dashed line that starts at an arrow's head ends, or x if there is none."""
    best = x
    for row in range(max(1, int(y - 0.3 * sp)), int(y + 0.4 * sp)):
        dark = (raw[row - 1 : row + 2] < 170).any(axis=0)
        end, k, runs = x, int(x + 0.25 * sp), 0
        while k < len(dark) and k - end < 0.75 * sp:
            if dark[k]:
                a = k
                while k < len(dark) and dark[k]:
                    k += 1
                if k - a > 0.6 * sp:
                    break
                end, runs = k, runs + 1
            k += 1
        if runs >= 3 and end > best:
            best = end
    return best


# --- All bends of a staff --------------------------------------------------------------


def clear(clean, raw, box, keep=()):
    """Blank a box in the page and the scan, but not the numbers in `keep`."""
    a, b, c, d = (max(0, int(round(v))) for v in box)
    for img in (clean, raw):
        was = img[b:d, a:c].copy()
        img[b:d, a:c] = 255
        for k in keep:
            l, t, r, u = (max(0, int(v)) for v in k)
            l, r, t, u = max(l, a), min(r, c), max(t, b), min(u, d)
            if l < r and t < u:
                img[t:u, l:r] = was[t - b : u - b, l - a : r - a]


def put_number(todo, digits, n, j, y, fret, x, sp, held):
    """Set `fret` at x on string j in place of number n, in `digits`. The caller draws what is put in
    `todo`, when all is blanked."""
    todo[id(n)] = fret, n, j, x, held
    digits[:] = [d for d in digits if not (d["string"] == j + 1 and d["glyph"] != "/" and n["x0"] <= middle(d) <= n["x1"])]
    imgs = [tab_digits.type_of(c, int(round(0.7 * sp))) for c in str(fret)]
    gap = max(2, int(round(0.1 * sp)))
    at = int(round(x - (sum(i.shape[1] for i in imgs) + gap * (len(imgs) - 1)) / 2))
    n["x0"], n["fret"], n["held"] = at, str(fret), held
    for c, img in zip(str(fret), imgs):
        digits.append({"x0": at, "x1": at + img.shape[1], "y": int(y), "string": j + 1, "glyph": c, "sure": 1.0, "held": held})
        n["x1"] = at + img.shape[1]
        at = n["x1"] + gap


def type_number(clean, n, y, sp):
    """Draw a number where put_number() set it."""
    at, gap = n["x0"], max(2, int(round(0.1 * sp)))
    for c in n["fret"]:
        img = tab_digits.type_of(c, int(round(0.7 * sp)))
        t = int(y - img.shape[0] // 2)
        spot = clean[t : t + img.shape[0], at : at + img.shape[1]]
        np.minimum(spot, img[: spot.shape[0], : spot.shape[1]], out=spot)
        at += img.shape[1] + gap
    if n["held"]:
        u = lambda v: int(round(v * sp))
        for side, edge in ((-1, n["x0"] - u(0.08)), (1, n["x1"] + u(0.08))):
            cv2.ellipse(clean, (edge - side * u(0.12), int(y)), (u(0.24), u(0.55)), 0, *((120, 240) if side < 0 else (-60, 60)), 0, 3)


def inked(clean, n, y, sp):
    """How much of the height of a number has ink to its left, and to its right."""
    far, half = int(0.7 * sp), int(0.45 * sp)
    side = lambda a, b: (clean[y - half : y + half + 1, max(0, a) : max(0, b)] < 160).any(axis=1).mean()
    return side(n["x0"] - far, n["x0"] - 1), side(n["x1"] + 2, n["x1"] + far)


def share_brackets(frets, clean, rows, sp):
    """Mark numbers of two strings in one tall pair of brackets as held; alone, neither looks it."""
    for _ in range(2):
        for j in range(len(rows) - 1):
            for a in frets[j]:
                for b in frets[j + 1]:
                    if "x" in (a["fret"], b["fret"]) or abs(middle(a) - middle(b)) > 0.4 * sp or a["held"] and b["held"]:
                        continue
                    if min(1 if a["held"] else min(inked(clean, a, rows[j], sp)), 1 if b["held"] else min(inked(clean, b, rows[j + 1], sp))) > 0.6:
                        a["held"] = b["held"] = True


def onto(bars, X, a, b, sp):
    """If number a is a grace note before b, as the notation has it, take it out of the rhythm: the
    bent note is struck where b is. Returns whether it was one."""
    near = lambda e, n: abs(X(e.get("at", e["x"])) - middle(n)) < 0.45 * sp
    for bar in bars:
        if any(near(e, a) for e in bar["events"] if e["kind"] == "note" and e.get("frets")):
            return False
        for g in bar["grace"]:
            if near(g, a):
                bar["grace"].remove(g)
                return True
    return middle(b) - middle(a) < 1.6 * sp


def take(clean, raw, rows, x0, x1, sp, digits, bars, X):
    """Take the bends of one staff out of `clean` and the scan. Numbers in brackets that are only
    what a note is bent to are taken out too, also of `digits` and of the rhythm in `bars`.
    Returns [{string index, note, semitones, release, pre, how}]."""
    top = max(0, int(rows[0] - 3.7 * sp))
    frets = tab_slurs.numbers(digits, clean, rows, sp)
    share_brackets(frets, clean, rows, sp)
    todo = {}
    boxes = lambda skip=(): [(n["x0"] - 3, rows[j] - 0.45 * sp, n["x1"] + 4, rows[j] + 0.45 * sp) for j, row in enumerate(frets) for n in row if not any(n is s for s in skip)]
    found = []

    # Arrows.
    ink = (clean[top : int(rows[-1] + 0.5 * sp)] < 160).astype(np.uint8)
    ink[:, : max(0, x0)] = 0
    ink[:, x1 + 1 :] = 0
    for a, b, c, d in boxes():
        ink[max(0, int(b) - top) : int(d) - top, int(a) : int(c)] = 0
    scan = raw.copy()
    tips = heads(ink, sp)
    # The head of a small arrow in the staff is lost in the strings, but not the 1/4 above it.
    quarters = [(a, b + top, c, d + top) for _, a, b, c, d in find_words(scan[top : int(rows[-1])], "1/4", sp, 0.6, (0.42, 0.48, 0.54, 0.6), "helv") if x0 < a and c < x1]
    tips = [t for t in tips if not any(q[0] - 2 < t[0] < q[2] + 2 and q[1] - 3 < t[1] + top < q[3] + 1 for q in quarters)]
    for a, b, c, d in quarters:
        if not any(way > 0 and abs(t - (a + c) / 2) < 0.6 * sp and abs(y + top - d) < 0.5 * sp for t, y, _, way in tips):
            tips.append(((a + c) / 2 + 0.05 * sp, d - top, d - top + int(0.3 * sp), 1))
    n, lab = cv2.connectedComponents(cv2.morphologyEx(ink, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8)), connectivity=8)

    def wipe(a, b, c, d, left, right):
        """Blank what is joined to the ink in a box, between two columns."""
        cols = np.arange(lab.shape[1])
        gone = np.isin(lab, list({int(v) for v in np.unique(lab[b:d, a:c])} - {0})) & (cols > left) & (cols < right)
        wide = cv2.dilate(gone.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
        for a, b, c, d in boxes():
            wide[max(0, int(b) - top) : int(d) - top, int(a) : int(c)] = False
        for img in (clean, raw):
            img[top : top + len(wide)][wide] = 255

    for x, tip, foot, way in sorted(tips):
        if way < 0:
            continue
        fx, fy = shaft(ink, x, foot, sp)
        fy, tip = fy + top, tip + top
        quarter = next((q for q in quarters if abs(x - (q[0] + q[2]) / 2) < 0.7 * sp and abs(tip - q[3]) < 0.5 * sp), None)
        if fy - tip < (0.5 if quarter else 0.75) * sp:
            continue
        near = [
            (abs(rows[j] - 0.2 * sp - fy) + 0.6 * abs(fx - n["x1"] - 0.2 * sp), j, n)
            for j, row in enumerate(frets)
            for n in row
            if n["fret"] != "x" and -0.5 * sp < rows[j] - fy < 2.4 * sp and n["x0"] - 0.1 * sp < fx and fx - n["x1"] < 1.3 * sp
        ]
        if not near:
            continue
        _, j, note = min(near, key=lambda n: n[0])
        size, label = (0.5, quarter) if quarter else read_label(scan, x, tip, sp)
        if size is None and label is None and tip > rows[0] - 0.5 * sp:
            continue  # no label, and in the staff: the arrow of a strum
        if size is None and note["held"]:
            continue  # letters or a vibrato sign over a fret in brackets
        if any(b["note"] is note for b in found):
            continue
        found.append({"j": j, "note": note, "size": size or 2, "sure": size is not None, "release": False, "pre": False, "how": "arrow", "x": x})
        # Frets struck under the dashed line are bent too.
        end = dashes(scan, x, tip, sp)
        for m in frets[j]:
            if m is not note and x < middle(m) < end + 0.3 * sp and not m["held"] and m["fret"] == note["fret"]:
                found.append({**found[-1], "note": m, "pre": True, "x": middle(m)})
        if label:
            clear(clean, raw, (label[0] - 2, label[1] - 2, label[2] + 3, label[3] + 3), boxes())
        if end > x:
            clear(clean, raw, (x, tip - 0.25 * sp, end + 4, tip + 0.5 * sp), boxes())
        # Not the slur that starts where it, or its release, ends.
        back = min((t for t, *_, w in tips if w < 0 and x < t < x + 5 * sp), default=x + 0.2 * sp)
        wipe(int(x) - 2, int(tip - top), int(x) + 3, int(foot) + 1, fx - 0.5 * sp, back + 0.3 * sp)
        if abs(fy - rows[j]) < 0.5 * sp:
            clear(clean, raw, (fx - 3, min(fy, rows[j]) - 0.15 * sp, x + 3, max(fy, rows[j]) + 0.15 * sp), boxes())
    for x, tip, foot, way in tips:
        if way > 0:
            continue
        before = [b for b in found if b["how"] == "arrow" and b["x"] < x - 0.35 * sp and x - b["x"] < 14 * sp]
        if before:
            last = max(before, key=lambda b: b["x"])
            if last["size"] == 0.5 and x - last["x"] < 0.8 * sp:
                continue  # a bit of its 4
            # Its tip is by the fret it comes back to, or just over the staff.
            if not any(last["x"] < m["x0"] and m["x1"] < x - 0.6 * sp and not m["held"] for m in frets[last["j"]]):
                last["release"] = True
                wipe(int(x) - 3, max(0, int(foot) - 4), int(x) + 4, int(foot) + 2, last["x"], x + 0.3 * sp)
                clear(clean, raw, (x - 0.35 * sp, top + min(tip, foot) - 0.2 * sp, x + 0.35 * sp, top + max(tip, foot) + 3), boxes())
                clear(clean, raw, (x - 1.1 * sp, top + foot - 2, x + 1.1 * sp, top + foot + 0.2 * sp), boxes())  # a flat one is wide

    # Two strings bent together have one size, above the arrow of one.
    for b in found:
        twin = next((o for o in found if o["sure"] and abs(o["x"] - b["x"]) < 0.8 * sp and abs(middle(o["note"]) - middle(b["note"])) < 0.5 * sp), None)
        if twin and not b["sure"]:
            b["size"], b["sure"] = twin["size"], True

    # The fret that is bent to, in brackets.
    held = [n for row in frets for n in row if n["held"]]
    words = {w: find_words(scan[top : int(rows[-1] + 1.5 * sp)], w, sp) for w in ("BU", "BD", "PB", "RP")} if held else {}
    beaten = lambda h: any(o[0] > h[0] and abs(o[1] - h[1]) < 0.6 * sp and abs(o[2] - h[2]) < 0.5 * sp for hits in words.values() for o in hits)
    words = {w: [(a, b + top, c, d + top) for h in hits if not beaten(h) for _, a, b, c, d in [h]] for w, hits in words.items()}
    for j, row in enumerate(frets):
        now, picked = None, 0  # the bend that is sounding; where the dashed line after RP ends
        for i, n in enumerate(row):
            between = lambda w, a, b: any(a < (o[0] + o[2]) / 2 < b and -3.7 * sp < (o[1] + o[3]) / 2 - rows[j] < 3 * sp for o in words.get(w, []))
            if now and n["fret"] == str(now["base"]):
                down = between("BD", middle(row[i - 1]) - 0.3 * sp, n["x1"])
                if down and not n["held"]:
                    n["held"] = min(inked(clean, n, rows[j], sp)) > 0.6  # faint brackets
                elif not down and i + 1 < len(row) and between("BU", middle(n) - 0.3 * sp, row[i + 1]["x1"]):
                    n["held"] = False  # struck anew: the brackets are those of the numbers beside it, or a triangle
            if n["fret"] == "x" or not n["held"]:
                now = None
                continue
            here = next((b for b in found if b["note"] is n), None)
            if here:
                now = None
                continue
            fret, last = int(n["fret"]), row[i - 1] if i else None
            over = lambda w, reach: [b for b in words.get(w, []) if abs((b[0] + b[2]) / 2 - middle(n)) < reach * sp and b[1] < rows[j]]
            # PB 13 over a (15)
            w = None
            # Of two above each other, the upper is for the upper string.
            for w in sorted(over("PB", 2.2), key=lambda w: (round(abs((w[0] + w[2]) / 2 - middle(n)) / sp), w[1])):
                base = number_after(scan, w, sp)
                if base is None or not 1 <= fret - base <= 5:
                    continue
                x = middle(n)
                blank(clean, raw, row, i, rows[j], sp)
                put_number(todo, digits, n, j, rows[j], base, x, sp, False)
                bend = {"j": j, "note": n, "size": fret - base, "sure": True, "release": False, "pre": True, "how": "brackets"}
                found.append(bend)
                now = {"base": base, "bend": bend}
                words["PB"].remove(w)
                clear(clean, raw, (w[0] - 2, w[1] - 2, w[2] + 1.7 * sp, w[3] + 2), boxes())
                break
            else:
                w = None
            if w:
                continue
            if now and fret == now["base"]:
                now["bend"]["release"] = True
                if last and n["x0"] - last["x1"] < sp:  # its brackets touch the next ones
                    x = middle(n)
                    blank(clean, raw, row, i, rows[j], sp)
                    put_number(todo, digits, n, j, rows[j], now["base"], x, sp, True)
                continue
            higher = now and any(middle(last) < (w[0] + w[2]) / 2 < middle(n) + 0.3 * sp and w[1] < rows[j] for w in words.get("BU", []))
            # Back at its own fret, and bent up once more.
            if higher and now["bend"]["release"] and last["fret"] == str(now["base"]) and 1 <= fret - now["base"] <= 5 and not any(b["note"] is last for b in found):
                now["bend"] = {"j": j, "note": last, "size": fret - now["base"], "sure": True, "release": False, "pre": False, "how": "brackets"}
                found.append(now["bend"])
            if higher and fret - now["base"] in (2, 3, 4, 5) and fret > now["base"] + now["bend"]["size"]:
                now["bend"]["size"] = fret - now["base"]
            if now and fret == now["base"] + now["bend"]["size"]:
                again = over("RP", 1.2)
                if again:
                    picked = max(dashes(scan, w[2], (w[1] + w[3]) / 2, sp) for w in again)
                again = bool(again) or middle(n) < picked
                x = middle(n)
                blank(clean, raw, row, i, rows[j], sp)
                put_number(todo, digits, n, j, rows[j], now["base"], x, sp, not again)
                if again:
                    now["bend"] = {**now["bend"], "note": n, "pre": True, "release": False}
                    found.append(now["bend"])
                continue
            # 13 BU (15)
            up = [w for w in words.get("BU", []) if last and last["x0"] - 0.6 * sp < (w[0] + w[2]) / 2 < n["x1"] + 0.6 * sp and abs((w[1] + w[3]) / 2 - rows[j]) < 3.7 * sp]
            # Without BU, a fret three or more higher is the work of the tremolo bar.
            if last and not now and not last["held"] and (up or fret - int(last["fret"] if last["fret"] != "x" else 0) < 3) and last["fret"] != "x" and 1 <= fret - int(last["fret"]) <= 5 and n["x0"] - last["x1"] < (8 if up else 1.4) * sp:
                base = int(last["fret"])
                bend = {"j": j, "note": last, "size": fret - base, "sure": True, "release": False, "pre": False, "how": "brackets"}
                found[:] = [b for b in found if b["note"] is not last]
                x = middle(n)
                blank(clean, raw, row, i, rows[j], sp)
                if onto(bars, X, last, n, sp):
                    blank(clean, raw, row, i - 1, rows[j], sp)
                    digits[:] = [d for d in digits if not (d["string"] == j + 1 and d["glyph"] != "/" and n["x0"] <= middle(d) <= n["x1"])]
                    put_number(todo, digits, last, j, rows[j], base, x, sp, False)
                    n["gone"] = True
                else:
                    put_number(todo, digits, n, j, rows[j], base, x, sp, True)
                found.append(bend)
                now = {"base": base, "bend": bend}
                continue
            now = None
        # BD at the end of a line: the fret it goes back to is on the next one.
        if now and not now["bend"]["release"] and any(0 < w[0] - row[-1]["x1"] < 3 * sp and -2 * sp < w[1] - rows[j] < 0 for w in words.get("BD", [])):
            now["bend"]["release"] = True
    # The letters, now that arrows say it.
    for w in words.get("BU", []) + words.get("BD", []):
        if any(b["how"] == "brackets" and abs((w[1] + w[3]) / 2 - rows[b["j"]]) < 2.6 * sp and -2.5 * sp < (w[0] + w[2]) / 2 - middle(b["note"]) < 12 * sp for b in found):
            clear(clean, raw, (w[0] - 1, w[1] - 2, w[2] + 2, w[3] + 3), boxes())
    # Half of a shared bracket is gone with its other number, so set that one anew too.
    for _, n, j, x, _ in list(todo.values()):
        for k in (j - 1, j + 1):
            for i, m in enumerate(frets[k] if 0 <= k < len(rows) else []):
                if m["held"] and m["fret"] != "x" and id(m) not in todo and abs(middle(m) - x) < 0.5 * sp:
                    at = middle(m)
                    blank(clean, raw, frets[k], i, rows[k], sp, 0.8)
                    put_number(todo, digits, m, k, rows[k], m["fret"], at, sp, True)
    # Nothing is left of the brackets between two that stand close.
    for j, row in enumerate(frets):
        for a, b in zip(row, row[1:]):
            if id(a) in todo and id(b) in todo and 2 < b["x0"] - a["x1"] < sp:
                clear(clean, raw, (a["x1"] + 1, rows[j] - 0.62 * sp, b["x0"] - 1, rows[j] + 0.65 * sp))
    back = lambda v: (v - X(0)) / (X(1) - X(0))
    for _, n, j, x, _ in todo.values():
        if n.get("gone"):
            continue
        type_number(clean, n, rows[j], sp)
        # The rhythm copies a held note from here.
        for f in (f for bar in bars for e in bar["events"] for f in e.get("frets") or []):
            if f["string"] == j and abs((X(f["x0"]) + X(f["x1"])) / 2 - x) < 0.5 * sp:
                f["x0"], f["x1"] = back(n["x0"]), back(n["x1"])
    return found


def blank(clean, raw, row, i, y, sp, far=0.55):
    """Blank a number with its brackets, up to the numbers beside it."""
    n = row[i]
    a = max([n["x0"] - far * sp] + [m["x1"] + 2 + (0.45 * sp if m["held"] else 0) for m in row[:i] if not m.get("gone")][-1:])
    b = min([n["x1"] + far * sp] + [m["x0"] - 2 - (0.45 * sp if m["held"] else 0) for m in row[i + 1 : i + 2]])
    clear(clean, raw, (min(a, n["x0"] - 2), y - 0.62 * sp, max(b, n["x1"] + 2), y + 0.65 * sp))


def number_after(raw, word, sp):
    """The number right after a word, as in PB 13."""
    a, b, c, d = word
    spot = raw[max(0, b - 3) : d + 4, c : int(c + 1.9 * sp)]
    n, _, st, _ = cv2.connectedComponentsWithStats((spot < 150).astype(np.uint8), connectivity=8)
    out, last = "", None
    for x, y, w, h, _ in sorted((tuple(s) for s in st[1:n]), key=lambda s: s[0]):
        if not 0.4 * sp < h < 0.95 * sp or w > 0.8 * sp:
            continue
        if last is not None and x - last > 0.35 * sp or last is None and x > 0.8 * sp:
            break
        seen = cv2.resize(spot[y : y + h, x : x + w], (24, 32), interpolation=cv2.INTER_AREA).astype(np.float32).ravel()
        if w < 0.36 * h:
            best = "1"
        else:
            like = {c: np.corrcoef(seen, cv2.resize(tab_digits.type_of(c, 64), (24, 32), interpolation=cv2.INTER_AREA).astype(np.float32).ravel())[0, 1] for c in "0123456789"}
            best = max(like, key=like.get)
            if like[best] < 0.5:
                break
        out, last = out + best, x + w
    return int(out) if out and int(out) < 25 else None


# --- Drawing ---------------------------------------------------------------------------


def draw(out, rows, sp, bends):
    """Draw each bend: an arrow from the fret to over the staff, its size above it, and down again
    for a release. Returns those that found no room."""
    u = lambda v: int(round(v * sp))
    left_out = []
    grey = (out[rows[0] : rows[-1] + 1] < 235).mean(axis=0) > 0.9
    bar_lines = cv2.dilate(grey.astype(np.uint8)[None], np.ones((1, 2 * u(0.25) + 1), np.uint8))[0] > 0
    for b in sorted(bends, key=lambda b: (b["note"]["x1"], -b["j"])):
        n, y = b["note"], rows[b["j"]]
        label = next(k for k in LABELS if LABELS[k] == b["size"]) if b["size"] in LABELS.values() else f"{b['size'] / 2:g}".replace(".5", " 1/2")
        text = set_in_type(label, u(0.6))
        best = None
        # Two strings bent together: the lower one's arrow stands to the right and needs no words.
        pair = [o for o in bends if o is not b and abs(middle(o["note"]) - middle(n)) < 0.6 * sp]
        lower, tips = any(o["j"] < b["j"] for o in pair), [o["at"] for o in pair if o["size"] == b["size"] and "at" in o]
        ceiling = max(0, rows[0] - u(3.6))
        ink = cv2.dilate((out[ceiling : rows[-1] + u(1)] < 150).astype(np.uint8), np.ones((5, 5), np.uint8))
        for clear_above in (False, True):  # at last, over a vibrato sign or the like
            for high in (1.3, 1.6, 1.9):
                for wide in (1.1, 0.95, 1.4, 0.75, 1.7, 0.6, None) if lower else (0.6, 0.75, 0.45, 0.9, 1.1, 0.35, 1.4, 1.7, 0.2, None):
                    x0 = n["x1"] + 4 + (u(0.4) if n["held"] else 0)
                    foot, tip = (x0, y - u(0.12)), (x0 + u(wide or 0), rows[0] - u(high))
                    if wide is None:  # straight up from the fret
                        if b["j"] == len(rows) - 1:
                            continue
                        foot, tip = (int(middle(n)), y - u(0.55)), (int(middle(n)) + u(0.15), tip[1])
                    if tip[0] + text.shape[1] // 2 + 4 >= out.shape[1] or bar_lines[tip[0]] or tip[1] - u(0.85) < 0:
                        continue
                    shared = any(abs(tip[0] - t) < 0.8 * sp for t in tips)
                    t = np.linspace(0, 1, 40)[:, None]
                    path = (1 - t) ** 2 * np.array(foot) + 2 * t * (1 - t) * np.array((tip[0] - u(0.06), foot[1] - u(0.1 if wide else 1))) + t**2 * np.array((tip[0], tip[1] + u(0.3)))
                    path = np.round(path).astype(np.int32)
                    sign = np.zeros_like(ink)
                    down = np.array([0, ceiling])
                    cv2.polylines(sign, [path - down], False, 1, 2)
                    cv2.fillPoly(sign, [np.array([tip, (tip[0] - u(0.2), tip[1] + u(0.4)), (tip[0] + u(0.2), tip[1] + u(0.4))], np.int32) - down], 1)
                    if b["release"]:
                        r = np.linspace(0, np.pi / 2, 16)
                        arc = np.stack([tip[0] + u(0.75) * np.sin(r), tip[1] + 2 + u(0.6) * (1 - np.cos(r))], axis=1)
                        cv2.polylines(sign, [np.round(arc).astype(np.int32) - down], False, 1, 2)
                        e = np.round(arc[-1]).astype(int)
                        cv2.fillPoly(sign, [np.array([(e[0], e[1] + u(0.25)), (e[0] - u(0.16), e[1]), (e[0] + u(0.16), e[1])], np.int32) - down], 1)
                    a, c = tip[0] - text.shape[1] // 2, tip[1] - u(0.18) - text.shape[0] - ceiling
                    if c < 0:
                        continue
                    if not shared:
                        sign[c : c + text.shape[0], a : a + text.shape[1]][text < 160] = 1
                    room = np.ones_like(sign)
                    room[: rows[0] - u(0.45) - ceiling] = 0
                    if not (sign & ink & (room if clear_above else 1)).any():
                        best = sign, a, c, clear_above, shared, tip[0]
                        break
                if best:
                    break
            if best:
                break
        if not best:
            left_out.append(b)
            continue
        sign, a, c, over, shared, b["at"] = best
        part = out[ceiling : ceiling + len(sign)]
        if over:
            around = cv2.dilate(sign, np.ones((9, 9), np.uint8)) > 0
            if not shared:
                around[max(0, c - u(0.2)) : c + text.shape[0] + u(0.1), max(0, a - u(0.5)) : a + text.shape[1] + u(0.5)] = True
            around[rows[0] - u(0.45) - ceiling :] = False
            part[around] = 255
        if shared:
            part[sign > 0] = 0
            continue
        shape = sign.copy()
        shape[c : c + text.shape[0], a : a + text.shape[1]] = 0
        part[shape > 0] = 0
        np.minimum(part[c : c + text.shape[0], a : a + text.shape[1]], text, out=part[c : c + text.shape[0], a : a + text.shape[1]])
    return left_out

"""Read the rhythm of a tab staff from the standard notation printed above it.

Used by clean-tab-scans.py, at its working resolution (600 dpi) and before it removes the
notation. All sizes are in notation line spacings (ns).
"""

import cv2
import numpy as np


def odd(n):
    return max(3, int(round(n)) | 1)


def runs_of(col):
    """[(start, end)] of the True runs in a 1-D array."""
    d = np.diff(np.concatenate([[0], col.astype(np.int8), [0]]))
    return list(zip(np.nonzero(d == 1)[0], np.nonzero(d == -1)[0]))


# --- The notation staff --------------------------------------------------------------


def level_staff(ink, tab, ceiling, ns):
    """The notation above `tab`, with its staff lines made level. Returns (image, top line,
    spacing) or None. Columns stay those of the page."""
    h, w = ink.shape
    x0, x1 = tab["x0"], tab["x1"]
    y0, y1 = int(max(0, ceiling)), int(tab["y0"] - 0.8 * tab["spacing"])
    if y1 - y0 < 6 * ns:
        return None
    xs = np.clip(np.arange(w, dtype=np.float64), x0, x1)
    curve = tab["top"].y(xs) - tab["y0"]
    rows = np.arange(y0, y1, dtype=np.float32)[:, None]
    mx = np.broadcast_to(np.arange(w, dtype=np.float32), (y1 - y0, w))
    band = cv2.remap(ink * 255, mx, (rows + curve.astype(np.float32)), cv2.INTER_LINEAR, borderValue=0)
    lines = cv2.morphologyEx(band, cv2.MORPH_OPEN, np.ones((1, odd(1.3 * ns)), np.uint8))

    def comb(profile, g):
        n = len(profile) - int(round(4 * g))
        each = np.stack([profile[int(round(j * g)) :][:n] for j in range(5)])
        return each.sum(axis=0) + 2 * each.min(axis=0)  # all five lines must be there

    soft = cv2.GaussianBlur(lines, (1, 5), 0).astype(np.float32) / 255
    profile = soft[:, x0:x1].mean(axis=1)
    best = max(((float(c.max()), int(c.argmax()), g) for g in np.arange(0.93, 1.071, 0.01) * ns for c in [comb(profile, g)]), key=lambda b: b[0])
    score, top, g = best
    if score < 1.4:
        return None
    # Follow the staff along the page.
    step, at, off = int(5 * ns), [], []
    for a in range(x0, x1 - step // 2, step):
        p = soft[:, a : a + step].mean(axis=1)
        lo, hi = max(0, int(top - 0.6 * g)), int(top + 0.6 * g) + 1
        c = comb(p, g)[lo:hi]
        if len(c) and c.max() > 1.2:
            at.append(a + step / 2)
            off.append(lo + int(c.argmax()) - top)
    if len(at) >= 4:
        fit = np.polyfit(np.array(at) / 1000, off, 3 if len(at) >= 8 else 1)
        curve2 = np.polyval(fit, np.clip(np.arange(w), at[0], at[-1]) / 1000)
    else:
        curve2 = np.zeros(w)
    img = cv2.remap(band, mx, (rows - y0 + curve2.astype(np.float32)), cv2.INTER_LINEAR, borderValue=0)
    return (img > 127).astype(np.uint8), float(top), float(g)


def without_lines(img, top, g):
    """Staff lines removed where nothing crosses them. Returns (image, line thickness)."""
    img = img.copy()
    h, w = img.shape
    found = []
    for j in range(5):
        yl = top + j * g
        lo, hi = max(0, int(yl - 0.4 * g)), min(h, int(yl + 0.4 * g) + 1)
        col = {}
        for x in range(w):
            for a, b in runs_of(img[lo:hi, x]):
                if a > 0 and b < hi - lo and abs((a + b - 1) / 2 + lo - yl) < 0.22 * g:
                    col.setdefault(x, []).append((a + lo, b + lo))
        found.append(col)
    sizes = [b - a for col in found for rs in col.values() for a, b in rs]
    thick = float(np.median(sizes)) if sizes else 0.12 * g
    for col in found:
        for x, rs in col.items():
            for a, b in rs:
                if b - a <= 1.7 * thick:
                    img[a:b, x] = 0
    return img, thick


# --- Notes and rests -----------------------------------------------------------------


def read_staff(img, top, g, x0, x1, bars):
    """Every note and rest, left to right: {x, kind, dur (1 2 4 8 ..), dots, score, ...}."""
    h, w = img.shape
    bottom = top + 4 * g
    bare, thick = without_lines(img, top, g)
    tall = cv2.morphologyEx(img, cv2.MORPH_OPEN, np.ones((odd(2.1 * g), 1), np.uint8))
    n, _, st, _ = cv2.connectedComponentsWithStats(tall, connectivity=8)
    stems = []
    for x, y, cw, ch, _ in st[1:n]:
        if cw > 0.4 * g or x < x0 + 2.5 * g or x > x1 + 2:
            continue
        mid = x + cw / 2
        spans = y < top + 0.5 * g and y + ch > bottom - 0.5 * g
        if spans and any(a - 0.45 * g < mid < b + 0.45 * g for a, b in bars):
            continue
        stems.append((int(x), int(x + cw), int(y), int(y + ch)))

    solid = cv2.morphologyEx(bare, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (odd(0.85 * g), odd(0.66 * g))))
    _, _, hs, hc = cv2.connectedComponentsWithStats(solid, connectivity=8)
    heads = [(int(x), int(x + cw), int(y), int(y + ch)) for x, y, cw, ch, _ in hs[1:] if cw < 2.6 * g and ch < 8 * g]
    # White enclosed by ink, small enough to be the inside of an open head.
    m, lab, ws, wc = cv2.connectedComponentsWithStats(1 - img, connectivity=4)
    holes = [(wc[i], ws[i]) for i in range(1, m) if 0.04 * g * g < ws[i][4] < 0.8 * g * g and ws[i][2] < 1.3 * g and ws[i][3] < 0.9 * g]

    events, used = [], []
    for a, b, y, z in stems:
        mine = [hd for hd in heads if hd[0] < b + 0.3 * g and hd[1] > a - 0.3 * g and hd[2] < z + 0.6 * g and hd[3] > y - 0.6 * g]
        open_ = False
        if not mine:
            for side, yy in ((-1, z), (1, y)):  # head left of the foot, or right of the top
                cx = (a if side < 0 else b) + side * 0.6 * g
                inside = [s[4] for c, s in holes if abs(c[0] - cx) < 0.55 * g and abs(c[1] - yy) < 0.75 * g]
                if sum(inside) > 0.09 * g * g:
                    open_ = True
                    mine.append((int(cx - 0.6 * g), int(cx + 0.6 * g), int(yy - 0.5 * g), int(yy + 0.5 * g)))
        if not mine:
            continue
        lo, hi = min(m[2] for m in mine), max(m[3] for m in mine)
        up = lo - y >= z - hi  # the stem's free end is at the top
        free = (lo - y) if up else (z - hi)
        tails = 0
        if not open_:
            reach = int(min(2.6 * g, max(0, free - 0.35 * g)))
            for side in (-1, 1):
                for off in (0.3, 0.45):
                    x = int(round(b + off * g if side > 0 else a - off * g))
                    if not 0 <= x < w or reach <= 0:
                        continue
                    ya, yb = (max(0, y - int(0.4 * g)), y + reach) if up else (z - reach, min(h, z + int(0.4 * g)))
                    tails = max(tails, sum(e - s > 0.22 * g for s, e in runs_of(bare[ya:yb, x])))
        events.append({"x": (min(m[0] for m in mine) + max(m[1] for m in mine)) / 2, "stem": (a + b) / 2, "kind": "note", "dur": 2 if open_ else 4 * 2 ** min(tails, 3), "dots": 0, "score": 0.9 if free > 1.2 * g else 0.6, "heads": mine, "up": up})
        used += mine

    n, lab, st, mid = cv2.connectedComponentsWithStats(bare, connectivity=8)
    for i in range(1, n):
        x, y, cw, ch, area = st[i]
        cx, cy = mid[i]
        if 0.2 * g < cw < 0.6 * g and 0.2 * g < ch < 0.6 * g and area > 0.6 * cw * ch:
            for e in events:
                if e["kind"] == "note" and any(0.1 * g < x - hd[1] < 1.3 * g and abs(cy - (hd[2] + hd[3]) / 2) < (hd[3] - hd[2]) / 2 + 0.35 * g for hd in e["heads"]):
                    e["dots"] = 1
            continue
        if x < x0 + 3 * g or any(a - 0.3 * g < cx < b + 0.3 * g for a, b in bars):
            continue
        if any(x < s[1] + 2 and x + cw > s[0] - 2 and y < s[3] and y + ch > s[2] for s in stems):
            continue
        if y < top - 0.8 * g or y + ch > bottom + 0.8 * g:
            continue
        crop = (lab[y : y + ch, x : x + cw] == i).astype(np.uint8)
        kind = rest_kind(crop, g, y - top)
        if kind:
            events.append({"x": float(x + cw / 2), "kind": "rest", "dur": kind[0], "dots": 0, "score": kind[1], "box": (int(x), int(y), int(cw), int(ch))})
        elif 1.2 * g < cw < 2.2 * g and 0.7 * g < ch < 1.3 * g and any(x < c[0] < x + cw and y < c[1] < y + ch for c, _ in holes):
            events.append({"x": float(x + cw / 2), "kind": "note", "dur": 1, "dots": 0, "score": 0.8, "heads": [(x, x + cw, y, y + ch)], "up": True})
    events.sort(key=lambda e: e["x"])
    return events, bare


def rest_kind(crop, g, y):
    """(duration, score) of a rest glyph, or None. `y` is its top below the top line."""
    ch, cw = crop.shape
    fill = crop.mean()
    if fill > 0.8 and 0.8 * g < cw < 1.7 * g and 0.3 * g < ch < 0.75 * g:
        # Whole hangs from the second line, half sits on the third.
        return (1, 0.9) if abs(y - g) < abs(y + ch - 2 * g) else (2, 0.9)
    return None

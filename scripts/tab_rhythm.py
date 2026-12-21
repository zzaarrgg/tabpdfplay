"""Read the rhythm of a tab staff from the standard notation printed above it.

Used by clean-tab-scans.py, at its working resolution (600 dpi) and before it removes the
notation. All sizes are in notation line spacings (ns).
"""

import cv2
import numpy as np

import tab_digits

# Shapes seen on a notation staff that have no stem: rests by duration, accidentals and
# brackets. 10 x 20 cells of ink density 0-9, with their (width, height) in line spacings.
SHAPES = {
    'sharp': ((1.06, 2.53), (
        "0000017400004601860000681186000058118610005934999623799999978999999986899988961068981185000168118500"
        "0158118621005812898601798899985899999998799999986569992285000168118500005811850000681064000047100000"
    )),
    'natural': ((0.77, 2.57), (
        "6830000000895000000089400000008940000000794000001079633468957998999996699999999669986557966984124797"
        "6983126896699668999669999999966999987897477432159700000003970000000398000000049800000004990000000286"
    )),
    4: ((0.92, 2.91), (
        "0772000000048820000000288300000005996410000599992000189999600289999992289999996079999995003999995000"
        "1799992000034899200000289940001799999610799999998289998335884999600000399984000012389500000002860000"
    )),
    8: ((1.14, 1.94), (
        "0122000037289940008979998003969999911893899995699149999999700478868940000110893000011089300001108820"
        "0000008400000003920000000580000000076000000029400000004920000000680000000067000000006700000000660000"
    )),
    16: ((1.44, 2.91), (
        "0004630028005998107700799935940049999991000155296000000019600000001810156200560089970292009998379100"
        "4999997000014349400000003940000000380000000055000000008300000003800000000560000000044000000004300000"
    )),
    ')': ((0.62, 2.49), (
        "8961000000599851000023899710000028996100000289950000006999620000489993000005999500000399980000039999"
        "0000039999000003999800000599960000389995000069998200028996100028997100148997200049995210005962000000"
    )),
    '(': ((0.64, 2.52), (
        "0000002696000015898400027997310017997000006998100027999600005999940000699940000089992000009999300000"
        "9999301221899931222279993112216999831200579994010001799610000028996100000389952100012799720000004893"
    )),
}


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
    y0, y1 = int(max(0, ceiling)), int(tab["y0"] - 0.45 * tab["spacing"])
    if y1 - y0 < 6 * ns:
        return None
    xs = np.clip(np.arange(w, dtype=np.float64), x0, x1)
    curve = tab["top"].y(xs) - tab["y0"]
    rows = np.arange(y0, y1, dtype=np.float32)[:, None]
    mx = np.broadcast_to(np.arange(w, dtype=np.float32), (y1 - y0, w))
    band = cv2.remap(ink * 255, mx, (rows + curve.astype(np.float32)), cv2.INTER_LINEAR, borderValue=0)
    lines = cv2.morphologyEx(band, cv2.MORPH_OPEN, np.ones((1, odd(1.3 * ns)), np.uint8))
    # A black title bar would do for all five lines.
    solid = cv2.morphologyEx(cv2.morphologyEx(band, cv2.MORPH_CLOSE, np.ones((odd(0.4 * ns),) * 2, np.uint8)), cv2.MORPH_OPEN, np.ones((odd(1.3 * ns), odd(1.3 * ns)), np.uint8))
    lines[solid > 127] = 0

    def comb(profile, g):
        n = len(profile) - int(round(4 * g))
        each = np.stack([profile[int(round(j * g)) :][:n] for j in range(5)])
        return each.sum(axis=0) + 2 * each.min(axis=0)  # all five lines must be there

    soft = cv2.GaussianBlur(lines, (1, 5), 0).astype(np.float32) / 255
    profile = soft[:, x0:x1].mean(axis=1)
    combs = [(g, comb(profile, g)) for g in np.arange(0.93, 1.071, 0.01) * ns]
    score = max(float(c.max()) for _, c in combs)
    if score < 1.4:
        return None
    # The lowest staff is the guitar's: one above it is for the voice or another part.
    low = max(int(np.nonzero(c >= max(1.4, 0.5 * score))[0].max(initial=0)) for _, c in combs)
    near = max(0, low - int(4.5 * ns))
    top, g = max(((float(c[near : low + 1].max(initial=0)), near + int(c[near : low + 1].argmax()) if len(c) > near else 0, g) for g, c in combs), key=lambda b: b[0])[1:]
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
    whole_stems = cv2.morphologyEx(img, cv2.MORPH_CLOSE, np.ones((3, 1), np.uint8))
    tall = cv2.morphologyEx(whole_stems, cv2.MORPH_OPEN, np.ones((odd(2.1 * g), 1), np.uint8))
    _, tlab, talls, _ = cv2.connectedComponentsWithStats(tall, connectivity=8)
    stems = []
    for i, (x, y, cw, ch, _) in enumerate(talls[1:], 1):
        if cw > 0.4 * g:
            # Stacked heads are tall too; the stem is where the ink runs longest.
            part = tlab[y : y + ch, x : x + cw] == i
            size = part.sum(axis=0)
            cols = np.nonzero(size > size.max() - 0.6 * g)[0]
            if np.ptp(cols) + 1 > 0.4 * g:
                continue
            rows = np.nonzero(part[:, cols].any(axis=1))[0]
            x, cw, y, ch = x + cols[0], np.ptp(cols) + 1, y + rows[0], np.ptp(rows) + 1
        if x < x0 + 3.2 * g or x > x1 + 2:
            continue
        mid = x + cw / 2
        spans = y < top + 0.5 * g and y + ch > bottom - 0.5 * g
        if spans and any(a - 0.45 * g < mid < b + 0.45 * g for a, b in bars):
            continue
        stems.append((int(x), int(x + cw), int(y), int(y + ch)))

    solid = cv2.morphologyEx(bare, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (odd(0.85 * g), odd(0.66 * g))))
    _, _, hs, hc = cv2.connectedComponentsWithStats(solid, connectivity=8)
    heads = [(int(x), int(x + cw), int(y), int(y + ch)) for x, y, cw, ch, _ in hs[1:] if 0.95 * g < cw < 2.6 * g and 0.8 * g < ch < 8 * g]
    # White enclosed by ink, small enough to be the inside of an open head.
    m, lab, ws, wc = cv2.connectedComponentsWithStats(1 - img, connectivity=4)
    holes = [(wc[i], ws[i]) for i in range(1, m) if 0.04 * g * g < ws[i][4] < 0.8 * g * g and ws[i][2] < 1.3 * g and ws[i][3] < 0.9 * g]

    def tails_of(a, b, y, z, up, free):
        """Beams and flags at the free end of a stem."""
        tails = 0
        reach = int(min(2.6 * g, max(0, free - 0.35 * g)))
        for side in (-1, 1):
            for off in (0.3, 0.45):
                x = int(round(b + off * g if side > 0 else a - off * g))
                if not 0 <= x < w or reach <= 0:
                    continue
                ya, yb = (max(0, y - int(0.4 * g)), y + reach) if up else (z - reach, min(h, z + int(0.4 * g)))
                joined = bare[ya:yb, (a + b) // 2 : x + 1] if side > 0 else bare[ya:yb, x : (a + b) // 2]
                count = 0
                for s, e in runs_of(bare[ya:yb, x]):
                    # A beam or flag reaches the stem; an accidental or another note does not.
                    near = joined[max(0, s - int(0.3 * g)) : e + int(0.3 * g)]
                    if e - s > 0.22 * g and (near.max(axis=0) > 0).all():
                        count += 1 + (e - s > 0.85 * g) + (e - s > 1.6 * g)  # beams run together
                tails = max(tails, count)
        return tails

    thick = cv2.morphologyEx(bare, cv2.MORPH_OPEN, np.ones((odd(0.3 * g),) * 2, np.uint8)).astype(int)
    events, maybe = [], []
    for a, b, y, z in stems:
        mine = [hd for hd in heads if hd[0] < b + 0.3 * g and hd[1] > a - 0.3 * g and hd[2] < z + 0.6 * g and hd[3] > y - 0.6 * g]
        open_ = False
        twin = any(o != (a, b, y, z) and abs(o[0] - a) < 0.75 * g and o[2] < z and o[3] > y for o in stems)
        if not mine and z - y > 2.8 * g and not twin:  # two strokes: a sharp or natural
            for side, yy in ((-1, z), (1, y)):  # head left of the foot, or right of the top
                cx = (a if side < 0 else b) + side * 0.6 * g
                inside = [s[4] for c, s in holes if abs(c[0] - cx) < 0.55 * g and abs(c[1] - yy) < 0.75 * g]
                if sum(inside) > 0.09 * g * g:
                    open_ = True
                    mine.append((int(cx - 0.6 * g), int(cx + 0.6 * g), int(yy - 0.5 * g), int(yy + 0.5 * g)))
        if not mine and z - y > 2.8 * g and not twin and y < bottom + 4 * g and z > top - 4 * g:
            # x heads are not found, but a beam shows it may be a note: only if the tab has one here.
            # The strokes of an x are thin, a beam is solid.
            l, r, k = max(0, int(a - g)), int(b + g), int(1.2 * g)
            up = thick[max(0, y - k // 3) : y + k, l:r].sum() > thick[max(0, z - k) : z + k // 3, l:r].sum()
            tails = tails_of(a, b, y, z, up, z - y - g)
            if tails:
                maybe.append({"x": (a + b) / 2, "stem": (a + b) / 2, "kind": "note", "dur": 4 * 2 ** min(tails, 3), "dots": 0, "score": 0.5, "maybe": True})
        # Words and pictures further away have shapes like notes too.
        if not mine or max(m[3] for m in mine) < top - 4.5 * g or min(m[2] for m in mine) > bottom + 6 * g:
            continue
        lo, hi = min(m[2] for m in mine), max(m[3] for m in mine)
        up = lo - y >= z - hi  # the stem's free end is at the top
        free = (lo - y) if up else (z - hi)
        tails = tails_of(a, b, y, z, up, free)
        open_ = open_ and not tails  # with a beam it is a muted chord: x heads enclose white too
        events.append({"x": (min(m[0] for m in mine) + max(m[1] for m in mine)) / 2, "stem": (a + b) / 2, "kind": "note", "dur": 2 if open_ else 4 * 2 ** min(tails, 3), "dots": 0, "score": 0.9 if free > 1.2 * g else 0.6, "heads": mine, "up": up, "tall": z - y, "box": (a, b, y, z)})

    # One event per stem position: accidentals and second voices make doubles.
    events.sort(key=lambda e: e["stem"])
    single = []
    for e in events:
        last = single[-1] if single else None
        if last and (abs(e["x"] - last["x"]) < 0.6 * g or set(e["heads"]) & set(last["heads"])):
            single[-1] = max(last, e, key=lambda v: (v["tall"], v["dur"]))
        else:
            single.append(e)
    events = single

    n, lab, st, mid = cv2.connectedComponentsWithStats(cv2.morphologyEx(bare, cv2.MORPH_CLOSE, np.ones((odd(0.2 * g), 1), np.uint8)), connectivity=8)
    _, whole, wst, _ = cv2.connectedComponentsWithStats(img, connectivity=8)
    for i in range(1, n):
        x, y, cw, ch, area = st[i]
        cx, cy = mid[i]
        if 0.2 * g < cw < 0.55 * g and 0.2 * g < ch < 0.55 * g and 0.75 < cw / ch < 1.3 and area > 0.7 * cw * ch:
            if wst[whole[int(cy), int(cx)], 2] > 0.8 * g:
                continue  # part of something cut up with the staff lines
            for e in events:
                if e["kind"] == "note" and any(0.1 * g < x - hd[1] < 1.3 * g and abs(cy - (hd[2] + hd[3]) / 2) < (hd[3] - hd[2]) / 2 + 0.35 * g for hd in e["heads"]):
                    e["dots"] = 1
            continue
        if x < x0 + 3.2 * g or any(a - 0.3 * g < cx < b + 0.3 * g for a, b in bars):
            continue
        if any(x < s[1] + 2 and x + cw > s[0] - 2 and y < s[3] and y + ch > s[2] for s in (e["box"] for e in single)):
            continue
        if y < top - 0.8 * g or y + ch > bottom + 0.8 * g:
            continue
        crop = (lab[y : y + ch, x : x + cw] == i).astype(np.uint8)
        kind = rest_kind(crop, g, y - top)
        if kind:
            events.append({"x": float(x + cw / 2), "kind": "rest", "dur": kind[0], "dots": 0, "score": kind[1], "box": (int(x), int(y), int(cw), int(ch))})
    # Whole notes: an open head with thick sides and no stem.
    posts = [(x, x + cw) for x, y, cw, ch, _ in talls[1:] if cw < 0.4 * g]
    for (cx, cy), s in holes:
        if cx < x0 + 3.2 * g or not top - 4 * g < cy < bottom + 4 * g or any(a - 1.1 * g < cx < b + 1.1 * g for a, b in [*posts, *bars]):
            continue
        row = runs_of(img[int(cy), : int(min(w, cx + 2 * g))])
        left = [r for r in row if r[1] <= cx and cx - r[1] < 0.8 * g]
        right = [r for r in row if r[0] > cx and r[0] - cx < 0.8 * g]
        line = min(abs(cy - top - j * g) for j in range(5)) < 0.2 * g
        if left and right and not line and 0.25 * g < left[-1][1] - left[-1][0] < 0.8 * g and 1.2 * g < right[0][1] - left[-1][0] < 2.2 * g:
            events.append({"x": float(cx), "kind": "note", "dur": 1, "dots": 0, "score": 0.8, "heads": [(left[-1][0], right[0][1], int(cy - g / 2), int(cy + g / 2))], "up": True, "tall": 0})
    events.sort(key=lambda e: e["x"])
    # One whole note can show as several holes (a staff line through it, a chord).
    events = [e for k, e in enumerate(events) if not (e["dur"] == 1 and e["kind"] == "note" and any(o["kind"] == "note" and abs(o["x"] - e["x"]) < 1.2 * g for o in events[:k]))]
    marks = triplet_marks(bare, lab, st, g, x0 + 3.2 * g, top - 7 * g, bottom + 5 * g)
    for k, (a, b, number) in enumerate(marks):
        if number:
            group = [e for e in events if a - 0.8 * g < e["x"] < b + 0.8 * g]
        else:  # no bracket: the three short notes it is in the middle of
            threes = [events[i : i + 3] for i in range(len(events) - 2) if all(e["dur"] >= 8 for e in events[i : i + 3])]
            group = min(threes, key=lambda v: abs(v[0]["x"] + v[2]["x"] - a - b), default=[])
            if group and abs(group[0]["x"] + group[2]["x"] - a - b) > 1.6 * g:
                group = []
        if 2 <= len(group) <= 6 and not any(e.get("triplet") for e in group):
            for e in group:
                e["triplet"] = (k, number or 3)
    maybe = [m for m in maybe if all(abs(m["x"] - e.get("stem", e["x"])) > 0.9 * g for e in events)]
    return sorted(events + maybe, key=lambda e: e["x"]), bare


# The slanted 3 that Guitar World prints at a beam, often with no bracket.
THREE = "00000111000000111110000000011100000000110000000011000000011100000001100000011100000011110000001111000000011100000000111000000011100000000110000000011000000011000000001100111001100011111100000111100000"


def triplet_marks(bare, lab, st, g, left, y0, y1):
    """Printed 3s and 6s: [(x0, x1, number)] with the ends of the bracket the number stands
    in, |-- 3 --|, or number 0 and the sides of the 3 itself if it has none."""
    boxes = [tuple(int(v) for v in p[:4]) for p in st[1:]]
    ink = [int(p[4]) for p in st[1:]]
    halves = [b for b, n in zip(boxes, ink) if 0.4 * g < b[2] < 10 * g and b[3] < 2.5 * g and n < 0.4 * g * b[2]]
    shape = np.array([int(c) for c in THREE], np.float32).reshape(20, 10)
    out = []
    for i, (x, y, w, h) in enumerate(boxes, 1):
        if not (0.6 * g < h < 1.8 * g and 0.3 * g < w < 1.4 * g and x > left and y0 < y + h / 2 < y1):
            continue
        near = [b for b in halves if b[1] < y + h and b[1] + b[3] > y]
        before = max((b for b in near if 0 < x - b[0] - b[2] < 1.3 * g), key=lambda b: b[0], default=None)
        after = min((b for b in near if 0 < b[0] - x - w < 1.3 * g), key=lambda b: b[0], default=None)
        crop = (lab[y : y + h, x : x + w] == i).astype(np.float32)
        slanted = np.corrcoef(cv2.resize(crop, (10, 20), interpolation=cv2.INTER_AREA).ravel(), shape.ravel())[0, 1] > 0.68
        if before and after and 0.4 < before[2] / after[2] < 2.5:
            glyph, sure = ("3", 1.0) if slanted else tab_digits.read(tab_digits.look((255 - bare * 255).astype(np.uint8), [(x, y, x + w, y + h, 0)], h / 0.7))[0]
            if glyph in "36" and sure > 0.6:
                out.append((before[0], after[0] + after[2], int(glyph)))
        elif slanted:
            out.append((x, x + w, 0))
    return out


def rest_kind(crop, g, y):
    """(duration, score) of a rest glyph, or None. `y` is its top below the top line."""
    ch, cw = crop.shape
    fill = crop.mean()
    if fill > 0.8 and 0.8 * g < cw < 1.7 * g and 0.3 * g < ch < 0.75 * g:
        # Whole hangs from the second line, half sits on the third.
        whole, half = abs(y - g), abs(y + ch - 2 * g)
        return None if min(whole, half) > 0.35 * g else (1, 0.9) if whole < half else (2, 0.9)
    best, score, second = None, 0.0, 0.0
    for name, ((sw, sh), cells) in SHAPES.items():
        if abs(cw / g - sw) > 0.35 or abs(ch / g - sh) > 0.5:
            continue
        a = cv2.resize(crop.astype(np.float32), (10, 20), interpolation=cv2.INTER_AREA)
        b = np.array([int(c) for c in cells], np.float32).reshape(20, 10)
        r = float(np.corrcoef(a.ravel(), b.ravel())[0, 1])
        if r > score:
            best, score, second = name, r, score
        else:
            second = max(second, r)
    return (best, score) if isinstance(best, int) and (score > 0.62 or score > 0.5 and score - second > 0.25) else None


# --- The tab below -------------------------------------------------------------------


def tab_beats(band, ys, sp, x0, x1):
    """Beats as printed on the tab: {x, frets: [{string, x0, x1, held}]}. `band` is the
    staff without its strings; digits are not read here, only found."""
    n, _, st, mid = cv2.connectedComponentsWithStats(band, connectivity=8)
    digits, brackets = [], []
    wide = [s[3] for s in st[1:n] if 0.3 * sp < s[2] < 0.75 * sp and 0.5 * sp < s[3] < 1.0 * sp]
    tall = 1.12 * float(np.median(wide)) if wide else 0.9 * sp  # brackets are taller than digits
    for i in range(1, n):
        x, y, w, h, area = st[i]
        if x < x0 + 0.5 * sp or x > x1 or not 0.5 * sp < h < 1.35 * sp:
            continue
        k = int(np.argmin([abs(y + h / 2 - v) for v in ys]))
        if abs(y + h / 2 - ys[k]) > 0.28 * sp:
            continue
        crop = band[y : y + h, x : x + w]
        bowed = w < 0.36 * sp and tab_digits.bracket(255 - 255 * (crop > 0).astype(np.uint8), (0, 0, w, h, 0))
        if bowed or h > tall and w < 0.36 * sp and crop[h // 3 : 2 * h // 3].sum(axis=1).max() < 0.2 * sp:
            brackets.append((k, x, x + w))
        elif 0.1 * sp < w < 1.2 * sp and area > 0.28 * w * h and h < 1.05 * sp:
            digits.append((k, int(x), int(x + w)))
    numbers = []
    for k, a, b in sorted(digits):
        last = numbers[-1] if numbers else None
        if last and last["string"] == k and (a - last["x1"] < 0.22 * sp or a - last["x1"] < 0.45 * sp and last["x1"] - last["x0"] < 0.6 * sp and (a + b - last["x0"] - last["x1"]) / 2 < tab_digits.ONE * sp):
            numbers[-1]["x1"] = b
        else:
            numbers.append({"string": k, "x0": a, "x1": b})
    beats = []
    for d in sorted(numbers, key=lambda d: d["x0"] + d["x1"]):
        d["held"] = any(k == d["string"] and (0 <= d["x0"] - b < 0.3 * sp or 0 <= a - d["x1"] < 0.3 * sp) for k, a, b in brackets)
        x = (d["x0"] + d["x1"]) / 2
        if beats and x - beats[-1]["x"] < 0.5 * sp:
            beats[-1]["frets"].append(d)
        else:
            beats.append({"x": x, "frets": [d]})
    return beats


# --- Bars ----------------------------------------------------------------------------

WHOLE = 192  # ticks
TICKS = {1: 192, 2: 96, 4: 48, 8: 24, 16: 12, 32: 6}


def ticks(e):
    t = TICKS[e["dur"]] * (1.5 if e["dots"] else 1)
    return t * 2 / 3 if e.get("triplet") else t


def choices(e):
    """Other readings of one event and how unlikely each is, for a bar that does not add up."""
    d, dots = e["dur"], e["dots"]
    sure = e["score"]
    out = [(d, dots, 0.0), (d, 1 - dots, (1.0 if dots else 1.5) * sure)]
    if d < 32:
        out.append((d * 2, dots, 1.2 * sure))
    if d > 1:
        out.append((d // 2, dots, 1.2 * sure))
    if d == 4:
        out.append((16, 0, 1.8 * sure))
    out = [c for c in out if not (c[0] in (1, 32) and c[1])]
    if e["kind"] == "note" and e["frets"] is None:
        out.append((None, 0, 1.6 * sure))  # nothing on the tab: perhaps not a note at all
    return out


def settle(events, length, end):
    """Make one bar add up to `length` ticks with the least change. Returns the cost: 0 if it
    was right as read, or None if nothing sensible works."""
    total = sum(ticks(e) for e in events)
    if abs(total - length) < 0.1:
        return 0.0
    best = None
    # Triplets: a group worth three equal notes that overshoots by exactly half again.
    for i in range(len(events)):
        for j in range(i + 2, min(len(events), i + 3) + 1):
            group = events[i:j]
            worth = sum(ticks(e) for e in group)
            if worth in (36, 72, 144) and abs(total - worth / 3 - length) < 0.1:
                cost = 2.0  # no bracket was seen
                if best is None or cost < best[0]:
                    best = (cost, ("triplet", i, j))
    # Otherwise change as little as possible.
    table = {0: (0.0, ())}
    # Of two equally likely changes, the one that suits the spacing on the page wins.
    share = np.diff([*(e["x"] for e in events), end]).clip(1) ** (1 / 0.6)
    share = share / share.sum() * length
    for e, room in zip(events, share):
        new = {}
        for t, (c, path) in table.items():
            for d, dots, extra in choices(e):
                v = t + (TICKS[d] if d else 0) * (1.5 if dots else 1) * (2 / 3 if e.get("triplet") else 1)
                v = int(round(v))
                if extra and v > t:
                    extra += 0.15 * abs(np.log2((v - t) / room))
                if v <= length and (v not in new or new[v][0] > c + extra):
                    new[v] = (c + extra, path + ((d, dots),))
        table = new
    if length in table and (best is None or table[length][0] < best[0]):
        best = (table[length][0], ("set", table[length][1]))
    if best is None or best[0] > 4:
        return None
    cost, how = best
    if how[0] == "triplet":
        for e in events[how[1] : how[2]]:
            e["triplet"] = (-1, 3)
    else:
        for e, (d, dots) in zip(events, how[1]):
            e["dur"], e["dots"] = d, dots
        events[:] = [e for e in events if e["dur"]]
    return cost


def from_spacing(xs, end, length):
    """Durations from the gaps between beats, for tab without notation: music is set with
    space growing roughly as duration to the power 0.6."""
    gaps = np.diff([*xs, end]).clip(1)
    want = gaps ** (1 / 0.6)
    want = want / want.sum() * length
    options = [(d, dots, TICKS[d] * (1.5 if dots else 1)) for d in (1, 2, 4, 8, 16) for dots in (0, 1) if not (d in (1, 16) and dots)]
    table = {0: (0.0, ())}
    for w in want:
        new = {}
        for t, (c, path) in table.items():
            for d, dots, v in options:
                cost = c + abs(np.log2(v / w)) + 0.3 * dots
                if t + v <= length and (t + v not in new or new[t + v][0] > cost):
                    new[t + v] = (cost, path + ((d, dots),))
        table = new
    return list(table[length][1]) if length in table else None


def bar_spans(bars, x0, x1, sp):
    """(start, end) of each bar: double bar lines count once, and slivers are dropped."""
    edges = [x0, *[(a + b) / 2 for a, b in bars], x1]
    merged = []
    for e in sorted(edges):
        if merged and e - merged[-1][-1] < 1.2 * sp:
            merged[-1].append(e)
        else:
            merged.append([e])
    return [(a[-1], b[0]) for a, b in zip(merged, merged[1:]) if b[0] - a[-1] > 2 * sp]


def join(events, beats, spans, sp, ns):
    """Give every note its frets. Returns a list per bar of events with `frets` (None for a
    rest) and `held` (a tie: nothing is struck)."""
    out, played = [], False
    for a, b in spans:
        mine = [dict(e) for e in events if a - 0.3 * ns < e["x"] < b + 0.3 * ns]
        tab = [dict(t) for t in beats if a - 0.2 * sp < t["x"] < b + 0.2 * sp]
        free = set(range(len(tab)))
        notes = [e for e in mine if e["kind"] == "note" and not e.get("maybe")]
        for e in mine:
            if e["kind"] == "note":
                e["frets"] = None
        pairs = sorted((abs(e["x"] - tab[k]["x"]), i, k) for i, e in enumerate(notes) for k in range(len(tab)))
        for gap, i, k in pairs:
            if gap < 0.75 * sp and k in free and notes[i]["frets"] is None:
                notes[i]["frets"] = tab[k]["frets"]
                notes[i]["at"] = tab[k]["x"]
                free.discard(k)
        for e in [e for e in mine if e.get("maybe")]:
            k = min(free, key=lambda k: abs(tab[k]["x"] - e["x"]), default=None)
            if k is not None and abs(tab[k]["x"] - e["x"]) < 0.5 * sp:
                e["frets"], e["at"] = tab[k]["frets"], tab[k]["x"]
                free.discard(k)
                notes.append(e)
            else:
                mine.remove(e)
        notes.sort(key=lambda e: e["x"])
        # A fret just before a note that has none: a bend from a grace note.
        grace = []
        for k in sorted(free):
            after = [e for e in notes if 0 < e["x"] - tab[k]["x"] < 2.2 * sp]
            if after and after[0]["frets"] is None:
                after[0]["frets"], after[0]["at"] = tab[k]["frets"], tab[k]["x"]
            else:
                grace.append({"x": tab[k]["x"], "frets": tab[k]["frets"], "grace": bool(after)})
        for e in notes:
            e["held"] = e["frets"] is None
        played = played or any(e["frets"] for e in notes) or bool(free)
        if not played:
            mine = [] if notes else mine  # a cue for another instrument
        out.append({"span": (a, b), "events": mine, "loose": [g for g in grace if not g["grace"]], "grace": [g for g in grace if g["grace"]]})
    return out


def read_rhythm(note_img, band, ys, tab, bars, ns):
    """All bars of one tab staff. `note_img` is what level_staff gave, or None."""
    sp = tab["spacing"]
    beats = tab_beats(band, ys, sp, tab["x0"], tab["x1"])
    spans = bar_spans(bars, tab["x0"], tab["x1"], sp)
    if note_img is None:
        return [{"span": s, "events": [], "loose": [b for b in beats if s[0] < b["x"] < s[1]], "grace": []} for s in spans], False
    img, top, g = note_img
    events, _ = read_staff(img, top, g, tab["x0"], tab["x1"], bars)
    return join(events, beats, spans, sp, g), True


def bar_length(all_bars):
    """The most common bar length, in ticks."""
    sums = [sum(ticks(e) for e in b["events"]) for b in all_bars if len(b["events"]) > 1]
    sums = [s for s in sums if s in (96, 120, 144, 168, 192, 216, 240, 288)]
    return max(set(sums), key=sums.count) if sums else WHOLE


def finish(bar, length):
    """Check one bar and mark how it was settled: read, corrected, spacing or unsettled."""
    ev = bar["events"]
    if bar["loose"] and not any(e["kind"] == "note" for e in ev) and ev:
        ev = bar["events"] = []
    if ev and not any(e.get("frets") for e in ev) and not any(e["kind"] == "note" for e in ev) and sum(ticks(e) for e in ev) != length:
        ev = bar["events"] = []  # nothing played and the rests make no sense: an empty bar
    if ev:
        cost = settle(ev, length, bar["span"][1])
        bar["how"] = "unsettled" if cost is None else "read" if cost == 0 else "corrected"
        if bar["loose"] and cost == 0:
            bar["grace"] += bar["loose"]  # the bar is full without them
            bar["loose"] = []
        elif bar["loose"]:
            bar["how"] = "unsettled"
        return bar
    if bar["loose"]:
        got = from_spacing([b["x"] for b in bar["loose"]], bar["span"][1], length)
        if got:
            bar["events"] = [{"x": b["x"], "at": b["x"], "kind": "note", "dur": d, "dots": dots, "frets": b["frets"], "held": False, "score": 0.4} for b, (d, dots) in zip(bar["loose"], got)]
            bar["loose"] = []
            bar["how"] = "spacing"
            return bar
        bar["how"] = "unsettled"
        return bar
    bar["events"] = [{"x": sum(bar["span"]) / 2, "kind": "rest", "dur": 1, "dots": 0, "score": 0.5}]
    bar["how"] = "empty"
    return bar


# --- Drawing it under the tab --------------------------------------------------------


def draw(out, rows, sp, X, bars, length):
    """Draw the rhythm as Guitar Pro does: stems and flags under the staff, rests on it.
    Held notes that the tab leaves blank get their frets again, in brackets."""
    staff = out.copy()
    floor = rows[-1]
    foot = int(floor + 3.05 * sp)
    last = None
    u = lambda v: int(round(v * sp))

    def stem(x, dur, dots):
        if dur == 1:
            return
        out[floor + u(1.4 if dur == 2 else 0.72) : foot + 1, x - 1 : x + 2] = 0
        for k in range(int(np.log2(dur)) - 2):
            y = foot - u(0.42 * k)
            out[y - 3 : y + 1, x : x + u(0.62)] = 0
        for k in range(dots):
            out[foot - u(0.3) : foot - u(0.3) + 7, x + u(0.82) : x + u(0.82) + 7] = 0

    def bracket(group, number):
        a, b = (int(round(X(e.get("at", e["x"])))) for e in (group[0], group[-1]))
        a, b = a - u(0.35), b + u(0.35)
        glyph = tab_digits.type_of(str(number), u(0.7))
        h, w = glyph.shape
        y, x = foot + u(0.45), (a + b - w) // 2
        np.minimum(out[y : y + h, x : x + w], glyph, out=out[y : y + h, x : x + w])
        mid = y + h // 2
        for c, d, end in ((a, x - u(0.25), a), (x + w + u(0.25), b, b - 2)):
            out[mid - 1 : mid + 2, c:d] = 0
            out[mid - u(0.25) : mid, end : end + 3] = 0

    for bar in bars:
        for mark in dict.fromkeys(e["triplet"] for e in bar["events"] if e.get("triplet")):
            bracket([e for e in bar["events"] if e.get("triplet") == mark], mark[1])
        for e in sorted([*bar["events"], *({**g, "kind": "grace"} for g in bar["grace"])], key=lambda e: e["x"]):
            if e["kind"] == "rest":
                last = None
                rest(out, int(round(X(e["x"]))), rows, sp, e["dur"])
                continue
            x = int(round(X(e.get("at", e["x"]))))
            if e["kind"] == "grace":
                # A short stem with a stroke through it.
                out[floor + u(0.72) : floor + u(1.9) + 1, x - 1 : x + 2] = 0
                cv2.line(out, (x - u(0.27), floor + u(1.65)), (x + u(0.27), floor + u(1.1)), 0, 3)
                continue
            if e["frets"]:
                last = e
            elif last:
                wide = max(X(f["x1"]) - X(f["x0"]) for f in last["frets"]) / 2 + u(0.2)
                if any((staff[rows[f["string"]] - u(0.3) : rows[f["string"]] + u(0.3), max(0, int(x - wide)) : int(x + wide)] < 128).any() for f in last["frets"]):
                    continue  # a fret is printed there, so this is no held note
                # Brackets on all the strings would stand in one column and pass for a bar line.
                bow = 0.24 if len(last["frets"]) < 6 else 0.36
                for f in last["frets"]:
                    a, b = int(X(f["x0"])) - 1, int(np.ceil(X(f["x1"]))) + 2
                    y, half = rows[f["string"]], u(0.45)
                    patch = staff[y - half : y + half + 1, a:b]
                    at = x - (b - a) // 2
                    place = out[y - half : y + half + 1, at : at + b - a]
                    if patch.shape != place.shape:
                        continue
                    np.minimum(place, np.where(patch < 200, patch, 255), out=place)
                    for side, edge in ((-1, at - u(0.1)), (1, at + b - a + u(0.1) - 1)):
                        cv2.ellipse(out, (edge - side * u(bow / 2), y), (u(bow), u(0.55)), 0, *((120, 240) if side < 0 else (-60, 60)), 0, 3)
            stem(x, e["dur"], e["dots"])


def rest(out, x, rows, sp, dur):
    u = lambda v: int(round(v * sp))
    mid = (rows[0] + rows[-1]) // 2
    if (out[rows[0] - u(0.4) : rows[-1] + u(0.4), x - u(0.3) : x + u(0.3) + 1] < 128).any():
        return  # never over a fret
    if dur in (1, 2):
        y = rows[1] if dur == 1 else rows[2] - u(0.36)
        out[y : y + u(0.36) + 1, x - u(0.44) : x + u(0.44)] = 0
    elif dur == 4:
        pts = [(-0.15, -1.05), (0.22, -0.45), (-0.2, 0.0), (0.25, 0.55), (-0.15, 0.5), (0.05, 1.05)]
        cv2.polylines(out, [np.array([(x + u(a), mid + u(b)) for a, b in pts])], False, 0, 5)
    else:
        h = 1.15 if dur == 8 else 1.35
        cv2.line(out, (x + u(0.28), mid - u(h / 2)), (x - u(0.02), mid + u(h / 2)), 0, 4)
        for k in range(int(np.log2(dur)) - 2):
            y = mid - u(h / 2) + u(0.16) + u(0.4) * k
            cv2.circle(out, (x - u(0.18 + 0.08 * k), y), u(0.12), 0, -1)
            cv2.line(out, (x - u(0.18), y + 2), (x + u(0.24 - 0.1 * k), y), 0, 3)


def describe(bars, X):
    """The rhythm of one staff for the review file, with places in output pixels."""
    out = []
    for b in bars:
        beats = []
        for e in sorted([*b["events"], *({**g, "kind": "grace"} for g in b["grace"])], key=lambda e: e["x"]):
            beat = {"x": int(round(X(e.get("at", e["x"])))), "kind": e["kind"]}
            if e["kind"] != "grace":
                beat |= {"dur": int(e["dur"]), "dots": int(e["dots"])}
                if e.get("triplet"):
                    beat["triplet"] = True
                if e.get("held"):
                    beat["held"] = True
            beats.append(beat)
        out.append({"x0": int(round(X(b["span"][0]))), "x1": int(round(X(b["span"][1]))), "how": b["how"], "beats": beats})
    return out

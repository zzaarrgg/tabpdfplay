"""Read the fret digits of a scanned tab staff with a small neural network, and set the ones
it is sure of in clean type. Used by clean-tab-scans.py; trained by train-tab-digits.py.

The network looks at the scan as it was, with its string lines, not at the retouched digits:
lifting a string line can open a 5 or turn a 6 or 8 into a 0, and the app's reader takes some
magazine 2s for 9s and 5s for 3s. A digit it is not sure of is left as printed and reported.
"""

from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np
import onnxruntime
import pymupdf

MODEL = Path(__file__).with_name("tab-digits.onnx")
CLASSES = "0123456789x/"  # "/" is a slide, an arc or anything else that is no fret
SURE = 0.8
ONE = 0.9  # two digits whose middles are closer than this, in string spacings, are one number
JOINED = 0.77  # a box wider than this, in string spacings, holds two digits
HALF = 20  # half the side of the square the network sees, at 32 px between strings


def find(clean, rows, x0, x1, sp):
    """Boxes (x0, y0, x1, y1, string index) of what may be a digit: ink on a string, with
    the pieces of a broken digit put together."""
    top, bot = int(rows[0] - sp), int(rows[-1] + sp)
    top = max(0, top)
    n, _, stats, _ = cv2.connectedComponentsWithStats((clean[top:bot] < 200).astype(np.uint8), connectivity=8)
    parts = [[] for _ in rows]
    blobs = []
    for x, y, w, h, area in stats[1:n].tolist():
        # Two digits that touch: cut where there is least ink.
        if 1.1 * sp < w < 1.8 * sp and 0.55 * sp < h < 0.95 * sp:
            ink = (clean[top + y : top + y + h, x : x + w] < 200).sum(axis=0)
            k = int(0.35 * w) + int(ink[int(0.35 * w) : int(0.65 * w)].argmin())
            if ink[k] < 0.4 * h:
                blobs += [(x, y, k, h, area / 2), (x + k, y, w - k, h, area / 2)]
                continue
        blobs.append((x, y, w, h, area))
    for x, y, w, h, area in blobs:
        a, b = y + top, y + top + h
        j = int(np.argmin([abs((a + b) / 2 - r) for r in rows]))
        if x < x0 or x + w > x1 or area < 6 or w > 1.1 * sp or a < rows[j] - 0.6 * sp or b > rows[j] + 0.6 * sp:
            continue
        parts[j].append([x, a, x + w, b])
    out, thin = [], []
    for j, ps in enumerate(parts):
        ps.sort(key=lambda p: p[0] - p[2])  # widest first
        done = []
        for p in ps:
            for q in done:
                both = min(p[2], q[2]) - max(p[0], q[0])
                high = max(p[3], q[3]) - min(p[1], q[1])
                if both > 0.6 * (p[2] - p[0]) and high < 0.95 * sp:
                    q[:] = [min(p[0], q[0]), min(p[1], q[1]), max(p[2], q[2]), max(p[3], q[3])]
                    break
            else:
                done.append(p)
        for a, b, c, d in done:
            if 0.5 * sp < d - b < 0.98 * sp and abs((b + d) / 2 - rows[j]) < 0.3 * sp:
                (out if 0.12 * sp < c - a else thin).append((a, b, c, d, j))
    # The 1 of a small 12 can be a hairline: it counts with another digit close after it.
    out += [t for t in thin if t[2] - t[0] > 0.06 * sp and any(o[4] == t[4] and 0 < o[0] - t[2] < 0.35 * sp and o[2] - o[0] > 0.25 * sp and abs(o[3] - t[3]) < 0.12 * sp and abs(o[1] - t[1]) < 0.12 * sp for o in out)]
    # What is higher than the digits here is none; brackets round a held note are kept.
    usual = np.median([d - b for _, b, _, d, _ in out]) if len(out) >= 5 else sp
    return sorted(o for o in out if o[3] - o[1] <= 1.12 * usual or bracket(clean, o))


def bracket(clean, box):
    """Is this ink bowed, as a bracket round a held note is? A 1 is straight below its flag."""
    a, b, c, d, _ = box
    ys, xs = np.nonzero(clean[b:d, a:c] < 200)
    h = d - b
    parts = [xs[ys < 0.2 * h], xs[(ys > 0.4 * h) & (ys < 0.6 * h)], xs[ys >= 0.8 * h]]
    if c - a > 0.5 * h or not all(len(p) for p in parts):
        return False
    top, mid, low = (float(p.mean()) for p in parts)
    return (mid - top) * (mid - low) > 0 and min(abs(mid - top), abs(mid - low)) > 0.05 * h


def look(raw, boxes, sp):
    """What the network sees of each box: the scan around its middle."""
    r = HALF * sp / 32
    pad = int(2 * r)
    big = cv2.copyMakeBorder(raw, pad, pad, pad, pad, cv2.BORDER_CONSTANT, value=255)
    out = np.zeros((len(boxes), 2 * HALF, 2 * HALF), np.uint8)
    for k, (a, b, c, d, _) in enumerate(boxes):
        x, y = int((a + c) / 2 + pad - r), int((b + d) / 2 + pad - r)
        out[k] = cv2.resize(big[y : y + int(2 * r), x : x + int(2 * r)], (2 * HALF, 2 * HALF), interpolation=cv2.INTER_AREA)
    return out


@lru_cache
def network(path):
    # (not cv2.dnn: OpenCV 5.1 crashes when the number of digits changes between calls)
    opts = onnxruntime.SessionOptions()
    opts.intra_op_num_threads = 1
    return onnxruntime.InferenceSession(str(path), opts, providers=["CPUExecutionProvider"])


def read(views, model=MODEL):
    """[(class, how sure 0-1)] for each view."""
    if not len(views):
        return []
    p = network(model).run(None, {"x": (1 - views.astype(np.float32) / 255)[:, None]})[0]
    p = np.exp(p - p.max(axis=1, keepdims=True))
    p /= p.sum(axis=1, keepdims=True)
    return [(CLASSES[k], float(v)) for k, v in zip(p.argmax(axis=1), p.max(axis=1))]


def cut_joined(clean, raw, boxes, sp, model=MODEL):
    """Boxes too wide for one digit, cut in two where there is least ink: string lines or
    small type can join the two digits of a 12. Only an x or a slide is that wide."""
    wide = [b for b in boxes if b[2] - b[0] > JOINED * sp]
    sign = {b for b, (g, sure) in zip(wide, read(look(raw, wide, sp), model)) if g in "x/" and sure >= SURE}
    out = []
    for box in boxes:
        a, b, c, d, j = box
        if c - a <= JOINED * sp or box in sign:
            out.append(box)
            continue
        ink, w = (clean[b:d, a:c] < 200).sum(axis=0), c - a
        k = a + int(0.35 * w) + int(ink[int(0.35 * w) : int(0.65 * w)].argmin())
        out += [(a, b, k, d, j), (k, b, c, d, j)]
    return sorted(out)


@lru_cache
def type_of(glyph, height):
    """A digit in Helvetica, black on white, cut to its ink."""
    page = pymupdf.open().new_page(width=60, height=60)
    page.insert_text((10, 50), glyph.upper(), fontsize=40, fontname="hebo")
    pix = page.get_pixmap(dpi=72 * 8, colorspace=pymupdf.csGRAY)
    img = np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.stride)[:, : pix.width]
    ys, xs = np.nonzero(img < 128)
    img = img[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
    return cv2.resize(img, (max(3, round(height * img.shape[1] / img.shape[0])), height), interpolation=cv2.INTER_AREA)


def redraw(clean, raw, rows, x0, x1, sp, model=MODEL):
    """Set the digits of one staff in type, in `clean`. Returns the digits read:
    [{x0, x1, y, string, glyph, sure}], with those left as printed too."""
    boxes = cut_joined(clean, raw, find(clean, rows, x0, x1, sp), sp, model)
    seen = [("/", 1.0) if bracket(clean, b) else s for b, s in zip(boxes, read(look(raw, boxes, sp), model))]
    out = [{"x0": a, "x1": c, "y": (b + d) // 2, "string": j + 1, "glyph": g, "sure": round(v, 3)} for (a, b, c, d, j), (g, v) in zip(boxes, seen)]
    # The two digits of a number are set together, as close as the reader expects them; or
    # neither is, if one of them is not certain.
    middle = lambda b: (b[0] + b[2]) / 2
    numbers = []
    for k in sorted(range(len(boxes)), key=lambda k: (boxes[k][4], boxes[k][0])):
        before = numbers[-1] if numbers else []
        if len(before) == 1 and boxes[before[0]][4] == boxes[k][4] and middle(boxes[k]) - middle(boxes[before[0]]) < ONE * sp and seen[before[0]][0] in "12" and (seen[k][0] not in "x/" or seen[k][1] < SURE):
            before.append(k)
        else:
            numbers.append([k])
    numbers = [ks for ks in numbers if all(seen[k][0] != "/" and seen[k][1] >= SURE for k in ks)]
    for ks in numbers:
        for k in ks:
            a, b, c, d, _ = boxes[k]
            clean[b:d, a:c] = 255
    # Total Guitar's brackets are no higher than its digits, and the reader takes them for a 1.
    for box in boxes:
        a, b, c, d, _ = box
        if bracket(clean, box) and d - b < 1.1 * sp:
            h = int(round(1.15 * sp))
            img, y = cv2.resize(clean[b:d, a:c], (c - a, h), interpolation=cv2.INTER_LINEAR), max(0, (b + d - h) // 2)
            spot = clean[y : y + h, a:c]
            np.minimum(spot, img[: len(spot)], out=spot)
    gap = max(2, int(round(0.1 * sp)))
    for ks in numbers:
        imgs = [type_of(seen[k][0], int(round(0.7 * sp))) for k in ks]
        x = int(round((boxes[ks[0]][0] + boxes[ks[-1]][2] - sum(i.shape[1] for i in imgs) - gap * (len(ks) - 1)) / 2))
        y = int(round((min(boxes[k][1] for k in ks) + max(boxes[k][3] for k in ks) - imgs[0].shape[0]) / 2))
        for img in imgs:
            spot = clean[y : y + img.shape[0], x : x + img.shape[1]]
            np.minimum(spot, img[: spot.shape[0], : spot.shape[1]], out=spot)
            x += img.shape[1] + gap
    return out


if __name__ == "__main__":
    raise SystemExit(__doc__)

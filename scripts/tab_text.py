"""The hidden text layer of a cleaned page, for the app's PDF text reader (shared/src/pdf).

That reader is made for TuxGuitar's PDFs: the frets are text, and the rhythm comes from a
notation staff drawn right above the tab staff. So this puts under the page image, where
nobody sees it, the string and bar lines, a small notation staff with one note or rest per
beat, and the strokes of hammer-ons, slides and bends; and over it, as invisible text, the
frets, the sizes of bends and the words on the page (Windows OCR).

Sizes are in page points and follow what readTab.ts tests for. Bass staves get their frets
only: with their lines, the reader would start a new track at each of them.
"""

import json
import re
import subprocess
import tempfile
from pathlib import Path

import pymupdf

import tab_bends
import tab_slurs

PX = 2  # output pixels in a point
SIZE = 10  # of frets; text of 12 or more is a title to the reader, which starts a new track
GAP = 3.5  # between the lines of the notation staff
MOST = 15.9  # string spacing; the reader takes staves under 16 only
WIDE = pymupdf.Font("helv")
BENDS = {0.5: "1/4", 1: "1/2", 1.5: "3/4", 2: "Full", 2.5: "1 1/4", 3: "1 1/2", 4: "2", 5: "2 1/2", 6: "3"}
REST = {4: (2.4, 1.86), 8: (2.4, 1.2), 16: (3.5, 1.86), 32: (3.5, 2.5), 64: (3.5, 3.2)}  # width, height in GAPs


def collect(clean, staff, bars, X, sp, digits, bends, slurs):
    """What was read of one staff, with places in output pixels."""
    rows = tab_slurs.numbers(digits, clean, staff["lines"], sp)
    tab_bends.share_brackets(rows, clean, staff["lines"], sp)
    put = {(d["string"] - 1, d["x0"]) for d in digits if d.get("held")}  # in brackets by tab_bends.py
    # Brackets printed a little lower than numbers() wants them: of the same fret again, as
    # a note in a triangle or between two slurs looks like this too.
    put |= {(j, n["x0"]) for j, row in enumerate(rows) for m, n in zip(row, row[1:]) if m["fret"] == n["fret"] and min(tab_bends.inked(clean, n, staff["lines"][j], sp)) > 0.75}
    frets = [{"x": (n["x0"] + n["x1"]) / 2, "id": (j, n["x0"]), "string": j, "fret": n["fret"], "held": n["held"] or (j, n["x0"]) in put} for j, row in enumerate(rows) for n in row]
    out = []
    for b in bars:
        beats = [{"x": X(e.get("at", e["x"])), "kind": e["kind"], "dur": int(e["dur"]), "dots": int(e["dots"]), "tuplet": e.get("triplet")} for e in b["events"]]
        beats += [{"x": X(g["x"]), "kind": "grace", "dur": 8, "dots": 0, "tuplet": None} for g in b["grace"]]
        out.append({"x0": X(b["span"][0]), "x1": X(b["span"][1]), "beats": sorted(beats, key=lambda e: e["x"])})
    pairs, slides = slurs
    at = lambda j, n: (j, n["x0"]) if n else None
    return {
        "bass": staff["kind"] == "bass", "lines": staff["lines"], "sp": sp, "frets": frets, "bars": out,
        "bends": [{"id": at(b["j"], b["note"]), "size": b["size"], "release": b["release"]} for b in bends],
        "legato": [at(j, a) for j, a, _, _ in pairs],
        "slides": [(kind, at(j, a), at(j, b)) for kind, j, a, b, _ in slides if kind],
    }


class Layer:
    """Shapes and text of one page. Shapes are white and go under the image."""

    def __init__(self, page):
        self.page, self.lines, self.fills, self.rings, self.texts = page, page.new_shape(), page.new_shape(), page.new_shape(), []

    def line(self, x0, y0, x1, y1):
        self.lines.draw_line((x0, y0), (x1, y1))

    def box(self, x0, y0, x1, y1):
        self.fills.draw_rect(pymupdf.Rect(x0, y0, x1, y1))

    def blob(self, x, y, w, h, hollow=False):
        (self.rings if hollow else self.fills).draw_oval(pymupdf.Rect(x - w / 2, y - h / 2, x + w / 2, y + h / 2))

    def text(self, x, y, text, size, width=None):
        """Text with its left edge and baseline at x, y, stretched to `width`."""
        self.texts.append((x, y, text, size, width))

    def shapes(self):
        white = (1, 1, 1)
        for shape, style in ((self.lines, {"color": white}), (self.rings, {"color": white}), (self.fills, {"color": None, "fill": white})):
            if shape.draw_cont:
                shape.finish(width=0.2, closePath=False, **style)
                shape.commit()

    def write(self):
        for x, y, text, size, width in sorted(self.texts, key=lambda t: (round(t[1] / 4), t[0])):
            own = WIDE.text_length(text, size)
            morph = (pymupdf.Point(x, y), pymupdf.Matrix(width / own, 1)) if width and own else None
            self.page.insert_text((x, y), text, fontsize=size, fontname="helv", render_mode=3, morph=morph)


def staff_layer(layer, s):
    """One tab staff. Returns the marks the reader has no way to take."""
    lost = []
    ys = [y / PX for y in s["lines"]]
    gap = min(MOST, (ys[-1] - ys[0]) / (len(ys) - 1))
    middle = (ys[0] + ys[-1]) / 2
    ys = [middle + (k - (len(ys) - 1) / 2) * gap for k in range(len(ys))]
    width = lambda t: WIDE.text_length(t, SIZE)
    for f in s["frets"]:
        f["at"] = f["x"] / PX
    by_id = {f["id"]: f for f in s["frets"]}

    if not s["bass"]:
        bars = s["bars"]
        x0, x1 = bars[0]["x0"] / PX, bars[-1]["x1"] / PX
        bottom = ys[0] - 8
        top = bottom - 4 * GAP
        for y in [*ys, *(top + k * GAP for k in range(5))]:
            layer.line(x0, y, x1, y)
        # The sliver between the two lines of a double bar is no bar.
        edges = [bars[0]["x0"], *(b["x1"] for b in bars if b["beats"] or b["x1"] - b["x0"] > 1.5 * s["sp"])]
        edges[-1] = bars[-1]["x1"]
        for x in {round(v / PX, 2) for v in edges}:
            layer.line(x, top, x, ys[-1])
        struck = False
        taken = set()
        for b in bars:
            notes = [e for e in b["beats"] if e["kind"] != "rest"]
            for e in notes:
                e["frets"] = []
            for f in s["frets"]:
                if f["id"] in taken or not notes:
                    continue
                e = min(notes, key=lambda e: abs(e["x"] - f["x"]))
                if abs(e["x"] - f["x"]) < 0.6 * s["sp"] and b["x0"] < f["x"] < b["x1"]:
                    e["frets"].append(f)
                    taken.add(f["id"])
            for e in b["beats"]:
                e["at"] = e["x"] / PX
                if e["kind"] == "rest":
                    struck = False
                elif e["frets"]:
                    e["at"] = sum(f["at"] for f in e["frets"]) / len(e["frets"])
                    for f in e["frets"]:
                        f["at"] = e["at"]
                        # A note without a fret is a tie to the reader; a number would strike it again.
                        f["gone"] = struck and f["held"]
                    if not all(f["gone"] for f in e["frets"]):  # the reader ties whole beats only
                        for f in e["frets"]:
                            f["gone"] = f["gone"] and "partly"
                    struck = True
                elif e["kind"] == "grace":
                    e["kind"] = None
                elif not struck:
                    e["kind"] = "rest"  # nothing there to hold
            b["beats"] = [e for e in b["beats"] if e["kind"]]
            lost += draw_bar(layer, b, top, bottom)

    for f in s["frets"]:
        if f.get("gone"):
            continue
        w, y = width(f["fret"]), ys[f["string"]] + 0.345 * SIZE
        f["x0"], f["x1"] = f["at"] - w / 2, f["at"] + w / 2
        layer.box(f["x0"], y - 0.69 * SIZE, f["x1"], y)  # as TuxGuitar does; it gives the reader the exact place
        layer.text(f["x0"], y, f["fret"].upper(), SIZE)
    if s["bass"]:
        return lost

    for key in s["legato"]:
        f = by_id.get(key)
        if not f or f.get("gone") == "partly":
            lost.append("hammer-on or pull-off from a held note in a chord")
            continue
        x, y = (f["at"] + 4 if f.get("gone") else f["x1"] + 4), ys[f["string"]] - 4
        layer.rings.draw_bezier((x, y), (x + 1, y - 2), (x + 2, y - 2), (x + 3, y))
    for kind, a, b in s["slides"]:
        a, b = by_id.get(a), by_id.get(b)
        if kind != "i" and not a or kind != "o" and not b:
            lost.append("slide")
            continue
        y = ys[(a or b)["string"]]
        left = a["x1"] if a and not a.get("gone") else a["at"] + 4 if a else None
        if kind == "s":
            right = b["x0"] if not b.get("gone") else b["at"] - 4
            edge = min(4, 0.2 * (right - left))
            c, d = left + edge, right - edge
            up = not (b["fret"].isdigit() and a["fret"].isdigit() and int(b["fret"]) < int(a["fret"]))
            if d - c > 60:  # only a rising one is "to the next fret" to the reader when it ends far from it
                d, up = c + 60, True
        elif kind == "i":
            c, d, up = b["x0"] - 8, b["x0"] - 3, True
        else:
            c, d, up = left + 2, left + 6, False
        layer.line(c, y + (3 if up else -3), d, y - (3 if up else -3))
    columns = {}
    for b in sorted(s["bends"], key=lambda b: b["id"]):
        f = by_id.get(b["id"])
        if not f or f.get("gone") == "partly" or b["size"] not in BENDS:
            lost.append("bend")
            continue
        k = columns[f["at"]] = columns.get(f["at"], -1) + 1
        if k > 1:
            lost.append("third bend of a chord")
            continue
        x = f["at"] + width("12" if len(f["fret"]) > 1 else "1") / 2 + 1 + 7 * k
        layer.line(x - 0.5, ys[0] - 4, x + 0.5, ys[f["string"]] + (0 if f["string"] else 0.5))
        for n in range(2 if b["release"] else 1):
            text = BENDS[b["size"]]
            layer.text(x - WIDE.text_length(text, 6) / 2, ys[0] - 5 - 8 * n - 20 * k, text, 6)
    return lost


def draw_bar(layer, bar, top, bottom):
    """The notation of one bar. Returns the rests that found no room."""
    lost, beats = [], bar["beats"]
    heads = [e["at"] + 1.9 for e in beats if e["kind"] != "rest"]  # the reader looks for the fret 1.9 left of it
    for e in beats:
        if e["kind"] == "rest":
            e["at"] = draw_rest(layer, e, bar, heads, top)
            if e["at"] is None:
                lost.append("rest")
            continue
        x, y, end = e["at"] + 1.9, bottom - 2, top - 2
        e["at"] = x
        if e["kind"] == "grace":  # a small head, its stem and the stroke through it
            layer.blob(x, y, 4.6, 3.2)
            layer.line(x, y, x, y - 8)
            layer.line(x - 2.5, y - 2.5, x + 2.5, y - 7.5)
            continue
        layer.blob(x, y, 6.2, 4.6, e["dur"] < 4)
        if e["dur"] > 1:
            layer.line(x, y, x, end)
        for k in range({8: 1, 16: 2, 32: 3, 64: 4}.get(e["dur"], 0)):
            layer.box(x, end + 2.2 * k, x + 3.2, end + 2.2 * k + 1)
        for k in range(e["dots"]):
            layer.blob(x + 5 + 2.2 * k, y, 1.4, 1.4)
    # Brackets over the triplets.
    run = []
    for e in [*(e for e in beats if e["kind"] != "grace"), {"tuplet": None, "at": 0}]:
        if run and (e["tuplet"] != run[0]["tuplet"]):
            places = [r["at"] for r in run if r["at"] is not None]
            if places:
                number, y = str(run[0]["tuplet"][1]), top - 12
                a, b = min(places) - 1, max(places) + 1
                a, b = (a, b) if b - a > 18 else ((a + b) / 2 - 9, (a + b) / 2 + 9)
                w = WIDE.text_length(number, 9)
                x = (a + b - w) / 2
                layer.line(a, y, x - 1, y)
                layer.line(x + w + 1, y, b, y)
                layer.text(x, y + 0.35 * 9, number, 9)
            run = []
        if e["tuplet"]:
            run.append(e)
    return lost


def draw_rest(layer, e, bar, heads, top):
    """A rest as near to its place as the reader takes it; returns where, or None."""
    w, h = REST.get(e["dur"], (4, 0.5))
    x = e["at"]
    low = max([bar["x0"] / PX + 8.5, *(v + 5 for v in heads if v < x)]) + w / 2
    high = min([bar["x1"] / PX - 1, *(v - 15.5 for v in heads if v >= x)]) - w / 2
    if low > high:
        return None
    x = min(max(x, low), high)
    if e["dur"] < 4:
        y = top + GAP if e["dur"] == 1 else top + 1.5 * GAP
        layer.box(x - w / 2, y, x + w / 2, y + h * GAP)
    else:
        layer.blob(x, top + 2 * GAP, w, h * GAP)
    for k in range(e["dots"]):
        layer.blob(x + w / 2 + 2 + 2.2 * k, top + 2 * GAP, 1.4, 1.4)
    return x


def read_words(pngs):
    """The words on each page: [[{text, x, y, w, h}]] in pixels, or none if this is not Windows."""
    with tempfile.TemporaryDirectory() as tmp:
        folder, out = Path(tmp) / "pages", Path(tmp) / "words.json"
        folder.mkdir()
        for k, png in enumerate(pngs):
            (folder / f"{k:03d}.png").write_bytes(png)
        try:
            subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(Path(__file__).with_name("windows-ocr.ps1")), str(folder), str(out), "-Words"], check=True)
        except (OSError, subprocess.CalledProcessError) as e:
            print(f"no words in the text layer: {e}")
            return [[] for _ in pngs]
        got = json.loads(out.read_text(encoding="utf-8"))
    return [got.get(f"{k:03d}.png") or [] for k in range(len(pngs))]


def words_layer(layer, words, staves):
    """The words outside the staves and their rhythm: lyrics, section names, bar numbers."""
    for w in words:
        text = w["text"].encode("latin-1", "ignore").decode("latin-1").strip()
        y = w["y"] + w["h"] / 2
        if not text or any(s["lines"][0] - 0.6 * s["sp"] < y < s["lines"][-1] + 4.5 * s["sp"] for s in staves):
            continue
        # The size of a bend, which is there already.
        if re.fullmatch(r"(\d+\s*)?(\d/\d)?|full|[½¼¾]", text, re.I) and not re.fullmatch(r"\d+", text):
            continue
        layer.text(w["x"] / PX, (w["y"] + w["h"]) / PX, text, min(11, max(9, w["h"] / PX)), w["w"] / PX)


def add(page, staves, words, image):
    """Write one page: the shapes, the image over them, and the invisible text."""
    layer = Layer(page)
    lost = [l for s in staves for l in staff_layer(layer, s)]
    words_layer(layer, words, staves)
    layer.shapes()
    page.insert_image(page.rect, stream=image)
    layer.write()
    return lost

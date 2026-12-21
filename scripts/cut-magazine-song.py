# /// script
# requires-python = ">=3.11"
# dependencies = ["pymupdf>=1.24"]
# ///
"""Copy one song's pages out of a magazine scan into a PDF of its own.

    uv run scripts/cut-magazine-song.py "<magazine.pdf>" 80-84,86,88 "<Band - Song (Magazine YYYY-MM).pdf>"

Pages are PDF pages, not printed page numbers. A page shared with another song takes the part
to keep, from top to bottom: 67:0.76-0.95. A scan of two facing pages can also take the part from
left to right: 3:0-1:0.5-1. The magazine is only read, the scans are copied
without recompressing, and an existing file is never overwritten.
"""

import argparse
from pathlib import Path

import pymupdf

ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
ap.add_argument("magazine", type=Path)
ap.add_argument("pages")
ap.add_argument("out", type=Path)
opts = ap.parse_args()
if opts.out.exists():
    raise SystemExit(f"{opts.out} already exists")
src, out = pymupdf.open(opts.magazine), pymupdf.open()
for part in opts.pages.split(","):
    pages, _, keep = part.partition(":")
    a, _, b = pages.partition("-")
    for p in range(int(a), int(b or a) + 1):
        out.insert_pdf(src, from_page=p - 1, to_page=p - 1)
        if keep:
            down, _, across = keep.partition(":")
            top, bottom = map(float, down.split("-"))
            left, right = map(float, (across or "0-1").split("-"))
            page = out[-1]
            r, box = page.rect, page.cropbox
            # Cropped as seen: some scans are stored turned.
            seen = pymupdf.Rect(left * r.width, top * r.height, right * r.width, bottom * r.height)
            page.set_cropbox((seen * page.derotation_matrix).normalize() + (box.x0, box.y0, box.x0, box.y0) & page.mediabox)
out.save(opts.out, garbage=4, deflate=True)
print(f"{opts.out.name}: {len(out)} pages, {opts.out.stat().st_size / 1e6:.1f} MB")

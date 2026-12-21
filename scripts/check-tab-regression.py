# /// script
# requires-python = ">=3.11"
# dependencies = ["pymupdf>=1.24", "opencv-python-headless>=4.9", "numpy>=1.26", "pyguitarpro>=0.10"]
# ///
"""Check that passages the app's reader once got wrong are still read right.

    uv run scripts/check-tab-regression.py [<folder of cleaned PDFs>] [--list]

tab-regression.json holds, for each passage, the cleaned PDF, page, line, place along the line
(0-1), the frets printed there (string:fret) and what was read before the fix.
"""

import argparse
import importlib.util
import json
import subprocess
import tempfile
from collections import defaultdict
from pathlib import Path

import pymupdf

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("compare", HERE / "compare-tab-to-gp.py")
cmp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cmp)


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("folder", type=Path, nargs="?", default=Path("D:/Teaching Tabs/processed magazine scans"))
    ap.add_argument("--list", action="store_true", help="print the passages that are still wrong")
    opts = ap.parse_args()
    songs = defaultdict(list)
    for p in json.loads((HERE / "tab-regression.json").read_text(encoding="utf8")):
        songs[p["pdf"]].append(p)
    good = total = 0
    for name, passages in songs.items():
        side = json.loads((opts.folder / "review" / f"{Path(name).stem}.json").read_text())["pages"]
        with tempfile.TemporaryDirectory() as tmp:
            files = cmp.render(pymupdf.open(opts.folder / name), side, Path(tmp))
            out = Path(tmp) / "read.json"
            subprocess.run(["npx", "tsx", "scripts/read-tab-pages.ts", str(out), *map(str, files)], cwd=cmp.ROOT, check=True, shell=True)
            pages = json.loads(out.read_text())
        ok = 0
        for p in passages:
            lines = pages[p["page"] - 1]
            got = set()
            if len(lines) >= p["line"]:
                sys = lines[p["line"] - 1]
                width = sys["boxes"][-1]["x1"] - sys["boxes"][0]["x0"]
                got = {f"{s}:{f}" for x, s, f, _ in cmp.read_notes(sys) if abs(x - p["at"]) * width < 0.7 * sys["spacing"]}
            right = got == set(p["frets"].split())
            ok += right
            if opts.list and not right:
                print(f"  {name} page {p['page']} line {p['line']} at {p['at']}: printed {p['frets']}, read {' '.join(sorted(got)) or 'nothing'}")
        good, total = good + ok, total + len(passages)
        print(f"{ok}/{len(passages)}  {name}")
    print(f"{good}/{total} passages read right")


if __name__ == "__main__":
    main()

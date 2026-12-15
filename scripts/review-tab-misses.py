# /// script
# requires-python = ">=3.11"
# dependencies = ["opencv-python-headless>=4.9", "numpy>=1.26"]
# ///
"""A page to label by hand a sample of the beats that sort-tab-misses.py has sorted.

    uv run scripts/review-tab-misses.py <list.json> <out.html>

list.json: [{"song", "sorted": <file from sort-tab-misses.py --out>, "scans": <debug folder of
clean-tab-scans.py>, "pick": {"difference": 2, "doubtful": 1, "misread": 2}, "note"}]. Each beat is shown as
scanned, with what was read and what the Guitar Pro file has. The answers stay in the
browser; "Copy answers" gives them as text.
"""

import argparse
import base64
import html
import json
import random
from pathlib import Path

import cv2
import numpy as np

PAGE = """<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Tab misses to label</title>
<style>body{font:16px system-ui;max-width:900px;margin:24px auto;padding:0 16px;color:#222;background:#fff}
article{border-top:1px solid #ccc;padding:16px 0}img{max-width:100%;display:block;margin:8px 0}h2{font-size:17px;margin:0}
label{display:inline-block;margin:4px 14px 4px 0}textarea{width:100%;height:90px}.g{color:#555}button{font:inherit;padding:6px 12px}</style>
<h1>Tab misses to label</h1>
<p>Each picture is the original scan. The question is always about the beat between the two red marks:
is what was <b>read</b> the same as what is printed?</p>
<p><b>Read wrong</b>: the print shows something else. <b>Really different</b>: it was read right, and the magazine
differs from Guitar Pro. Open "Script's answer" after choosing.</p>
ITEMS
<h2>When done</h2><p><button onclick="out()">Copy answers</button> <span id="n"></span></p><textarea id="t" readonly></textarea>
<script>
const K='tab-misses:'+location.pathname;let a={};try{a=JSON.parse(localStorage[K]||'{}')}catch(e){}
const show=()=>n.textContent=Object.keys(a).length+' of TOTAL answered';
for(const i of document.querySelectorAll('input')){i.checked=a[i.name]===i.value;i.onchange=()=>{a[i.name]=i.value;try{localStorage[K]=JSON.stringify(a)}catch(e){}show()}}
show();function out(){t.value=Object.keys(a).sort((x,y)=>x-y).map(k=>k+': '+a[k]).join('\\n');t.select();navigator.clipboard?.writeText(t.value)}
</script>"""


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("list", type=Path)
    ap.add_argument("out", type=Path)
    opts = ap.parse_args()
    rng, items = random.Random(1), []
    for src in json.loads(opts.list.read_text(encoding="utf8")):
        beats = [m for m in json.loads(Path(src["sorted"]).read_text()) if m["flagged"]]
        for kind, count in src["pick"].items():
            found = [m for m in beats if m["kind"] == kind]
            # One of each reading first, so that a repeated riff does not fill the sample.
            rng.shuffle(found)
            first = {(m["read"], m["scan"]): m for m in found}
            found = [*first.values(), *(m for m in found if m not in first.values())]
            items += [(src, m) for m in found[:count]]
    rng.shuffle(items)
    text = []
    for k, (src, m) in enumerate(items, 1):
        page = cv2.imdecode(np.fromfile(f"{src['scans']}/p{m['page']:02d}-scan.png", np.uint8), cv2.IMREAD_GRAYSCALE)
        rows, sp, x = m["lines"], m["spacing"], int(m["x"])
        x0, y0 = max(0, int(x - 11 * sp)), max(0, int(rows[0] - 2.2 * sp))
        crop = cv2.cvtColor(page[y0 : int(rows[-1] + 1.2 * sp), x0 : int(x + 11 * sp)], cv2.COLOR_GRAY2BGR)
        for y in (3, crop.shape[0] - 3):
            s = 1 if y == 3 else -1
            cv2.fillPoly(crop, [np.array([[x - x0 - 11, y], [x - x0 + 11, y], [x - x0, y + 20 * s]])], (40, 40, 220))
        jpg = base64.b64encode(cv2.imencode(".jpg", crop, [cv2.IMWRITE_JPEG_QUALITY, 80])[1]).decode()
        e = lambda s: html.escape(str(s))
        frets = lambda s: ", ".join(f"string {t.split(':')[0]} fret {t.split(':')[1].replace('None', 'x')}" for t in s.split()) or "nothing"
        kinds = {"misread": f"read wrong; the scan shows {frets(m['scan'])}", "doubtful": "not sure", "difference": "really different"}
        radios = "".join(f'<label><input type="radio" name="{k}" value="{v}"> {v}</label>' for v in ("Read wrong", "Really different", "Can't tell"))
        text.append(f"""<article><h2>{k}. {e(src['song'])}, page {m['page']}, line {m['line']}</h2><span class="g">{e(src['note'])}</span>
<img alt="scan" src="data:image/jpeg;base64,{jpg}"><div>Read: <b>{e(frets(m['read']))}</b> ({e(m['mag'])})<br>
Guitar Pro: {e(m['gp'] or 'no such beat')} ({e(m['track'])}, bar {m['bar']})</div>{radios}<details><summary>Script's answer</summary>{e(kinds[m['kind']])}</details></article>""")
    opts.out.write_text(PAGE.replace("ITEMS", "\n".join(text)).replace("TOTAL", str(len(items))), encoding="utf8")
    print(f"{len(items)} beats -> {opts.out}")


if __name__ == "__main__":
    main()

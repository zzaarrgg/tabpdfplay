# /// script
# requires-python = ">=3.11"
# dependencies = ["opencv-python-headless>=4.9", "numpy>=1.26"]
# ///
"""A page to label by hand a sample of the beats that sort-tab-misses.py has sorted.

    uv run scripts/review-tab-misses.py <list.json> <out.html>

list.json: [{"song", "sorted": <file from sort-tab-misses.py --out>, "scans": <debug folder of
clean-tab-scans.py>, "pick": {"difference": 2, "doubtful": 1, "misread": 2}, "note"}]. In place of "sorted" and
"pick", "beats" gives the beats themselves ("gp" may be missing). Each beat is shown as
scanned, with what was read and what the Guitar Pro file has, and boxes to type the right
frets in. The answers stay in the browser; "Copy answers" gives them as text. The beats are
saved next to the page (.json), numbered the same, to look the answers up in.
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
.row{display:flex;gap:24px;align-items:center;flex-wrap:wrap}.row img{margin:0}.f{display:grid;grid-template-columns:auto 3.2em;gap:3px 8px;align-items:center}.f input{font:inherit;width:3em;text-align:center}label{display:inline-block;margin:4px 14px 4px 0}textarea{width:100%;height:90px}.g{color:#555}button{font:inherit;padding:6px 12px}</style>
<h1>Tab misses to label</h1>
<p>Each picture is the original scan. The question is always about the beat between the two red marks:
is what was <b>read</b> the same as what is printed?</p>
<p>The boxes show what was read on each string, from the top line to the bottom one.<br>
<b>Right</b>: the boxes match the print. <b>Wrong</b>: correct the boxes (this picks "Wrong" for you). Empty = nothing
printed on that string, x = muted. Leave out brackets and circles: (14) is 14. In 16(18), only the number under the marks counts. <b>Can't tell</b>: not readable.</p>
<p>It does not matter whether the magazine itself is right, only what it prints.</p>
ITEMS
<h2>When done</h2><p><button onclick="out()">Copy answers</button> <span id="n"></span></p><textarea id="t" readonly></textarea>
<script>
const K='tab-misses:'+location.pathname;let a={};try{a=JSON.parse(localStorage[K]||'{}')}catch(e){}
const show=()=>n.textContent=Object.keys(a).length+' of TOTAL answered';
const boxes=k=>[...document.querySelectorAll('.f[data-k="'+k+'"] input')];
const frets=k=>boxes(k).map((b,s)=>b.value.trim()&&(s+1)+':'+b.value.trim().toLowerCase()).filter(Boolean).join(' ')||'nothing';
const save=()=>{try{localStorage[K]=JSON.stringify(a)}catch(e){}show()};
const pick=(k,v)=>{a[k]={v,f:boxes(k).map(b=>b.value)};document.querySelector('input[name="'+k+'"][value="'+v+'"]').checked=true;save()};
for(const k in a){boxes(k).forEach((b,s)=>b.value=a[k].f[s]);pick(k,a[k].v)}
for(const i of document.querySelectorAll('input[type=radio]'))i.onchange=()=>{if(i.value==='Right')boxes(i.name).forEach(b=>b.value=b.defaultValue);pick(i.name,i.value)};
for(const i of document.querySelectorAll('.f input'))i.oninput=()=>pick(i.closest('.f').dataset.k,'Wrong');
show();function out(){t.value=Object.keys(a).sort((x,y)=>x-y).map(k=>k+': '+a[k].v+(a[k].v==='Wrong'?' -> '+frets(k):'')).join('\\n');t.select();navigator.clipboard?.writeText(t.value)}
</script>"""


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("list", type=Path)
    ap.add_argument("out", type=Path)
    opts = ap.parse_args()
    rng, items = random.Random(1), []
    for src in json.loads(opts.list.read_text(encoding="utf8")):
        if "beats" in src:
            items += [(src, m) for m in src["beats"]]
            continue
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
        pic = lambda img: base64.b64encode(cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 80])[1]).decode()
        close = page[max(0, int(rows[0] - 0.8 * sp)) : int(rows[-1] + 0.8 * sp), max(0, int(x - 2 * sp)) : int(x + 2 * sp)]
        close = cv2.resize(close, None, fx=240 / close.shape[0], fy=240 / close.shape[0], interpolation=cv2.INTER_CUBIC)
        e = lambda s: html.escape(str(s))
        frets = lambda s: ", ".join(f"string {t.split(':')[0]} fret {t.split(':')[1].replace('None', 'x')}" for t in s.split()) or "nothing"
        kinds = {"misread": f"read wrong; the scan shows {frets(m['scan'])}", "doubtful": "not sure", "difference": "really different"}
        radios = "".join(f'<label><input type="radio" name="{k}" value="{v}"> {v}</label>' for v in ("Right", "Wrong", "Can't tell"))
        read = dict(n.replace("None", "x").split(":") for n in m["read"].split())
        boxes = "".join(f'<span>string {s}</span><input value="{e(read.get(str(s), ""))}" autocomplete="off">' for s in range(1, len(rows) + 1))
        gp = f"Guitar Pro: {e(m['gp'] or 'no such beat')} ({e(m['track'])}, bar {m['bar']})" if "gp" in m else "Agrees with Guitar Pro or was not compared"
        text.append(f"""<article><h2>{k}. {e(src['song'])}, page {m['page']}, line {m['line']}</h2><span class="g">{e(src['note'])}</span>
<img alt="scan" src="data:image/jpeg;base64,{pic(crop)}"><div class="row"><img alt="close-up" src="data:image/jpeg;base64,{pic(close)}"><div class="f" data-k="{k}">{boxes}</div>
<div>Read: <b>{e(frets(m['read']))}</b><br><span class="g">{gp}</span><br>{radios}</div></div><details><summary>Script's answer</summary>{e(kinds[m['kind']])}</details></article>""")
    opts.out.with_suffix(".json").write_text(json.dumps([{"n": k, "song": src["song"], "scans": str(src["scans"]), **m} for k, (src, m) in enumerate(items, 1)], indent=1), encoding="utf8")
    opts.out.write_text(PAGE.replace("ITEMS", "\n".join(text)).replace("TOTAL", str(len(items))), encoding="utf8")
    print(f"{len(items)} beats -> {opts.out}")


if __name__ == "__main__":
    main()

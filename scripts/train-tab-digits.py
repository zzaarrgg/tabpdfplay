# /// script
# requires-python = ">=3.11"
# dependencies = ["pymupdf>=1.24", "opencv-python-headless>=4.9", "numpy>=1.26", "onnxruntime>=1.20", "pyguitarpro>=0.10"]
# ///
"""Train the fret digit network of tab_digits.py on magazine pages, without hand labels: a
digit counts as known where the app's reader and the song's Guitar Pro file agree on it.

  1. Clean the songs with `clean-tab-scans.py --no-digits --debug <dbg>/<song>`, and read them with
     `compare-tab-to-gp.py --keep <read>/<song>`.
  2. uv run scripts/train-tab-digits.py collect <songs.json> <data.npz>
     songs.json: [{"name", "debug", "read", "side", "gp", "checked", "labels" (both optional)}]
     labels: [[page, line, string, x, digit]] read by eye; they go before what the reader and Guitar Pro say,
     count five times, and are never left out ("/" for a letter or another sign that is no fret)
  3. In WSL, with PyTorch:  python3 scripts/train-tab-digits.py train <data.npz> <model.onnx> [--without <song>]
     It first reports how well pages it did not see are read; --without leaves a whole song out.
"""

import argparse
import importlib.util
import json
import sys
from pathlib import Path

import numpy as np

CLASSES = "0123456789x/"


def collect(songs_file, target):
    import cv2

    import tab_digits

    spec = importlib.util.spec_from_file_location("compare", Path(__file__).with_name("compare-tab-to-gp.py"))
    cmp = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(cmp)
    load = lambda f: cv2.imdecode(np.fromfile(str(f), np.uint8), cv2.IMREAD_GRAYSCALE)
    views, labels, known, names, where, hand = [], [], [], [], [], []
    for song in json.loads(Path(songs_file).read_text(encoding="utf8")):
        pages = json.loads(Path(song["read"]).read_text())
        side = [p for p in json.loads(Path(song["side"]).read_text())["pages"] if p.get("out_page")]
        by_eye = {}
        for page, line, string, x, digit in song.get("labels", []):
            by_eye.setdefault((page, line, string - 1), []).append((x, CLASSES.index(digit)))
        checked = {}
        if song.get("checked"):
            for o in json.loads(Path(song["checked"]).read_text()):
                checked[o["page"], o["line"]] = [(n["x"], n["string"], n["fret"]) for n in o["notes"]]
        tracks = cmp.gp_tracks(song["gp"])
        staff = lambda pi, s: next((t for t in side[pi]["staves"] if abs(t["lines"][0] - s["lines"][0]) < 10), None)
        lines = [(pi, si, s, (staff(pi, s) or {"kind": "guitar"})["kind"] == "bass") for pi, ss in enumerate(pages) for si, s in enumerate(ss)]
        span = lambda s: (s["boxes"][0]["x0"], s["boxes"][-1]["x1"] - s["boxes"][0]["x0"])
        tuning = {b: cmp.pick_tuning([(cmp.read_notes(s), span(s)[1], s["spacing"]) for *_, s, bass in lines if bass == b], tracks, b) for b in (False, True)}
        for pi, si, s, bass in lines:
            page = side[pi]["page"]
            img, raw = load(Path(song["debug"]) / f"p{page:02d}.png"), load(Path(song["debug"]) / f"p{pi + 1:02d}-scan.png")
            x0, width = span(s)
            notes = cmp.read_notes(s)
            struck = cmp.strikes(notes, tuning[bass], width, s["spacing"])
            same = []
            if struck:
                _, path = min((cmp.align([b[0] for b in struck], [b[0] for b in t["beats"]]) for t in tracks if t["bass"] == bass), key=lambda f: f[0])
                same = [struck[i][1] for i, _, v in path if v == "same"]
            got = [(x, st, str(f), any(abs(x - p) * width < 0.5 * s["spacing"] for p in same)) for x, st, f, _ in notes]
            for box, beats in zip(s["boxes"], s["bars"]):
                for text in beats:
                    x = (box["x0"] + float(text.split()[0]) * (box["x1"] - box["x0"]) - x0) / width
                    got += [(x, int(n[0]), "x", True) for n in text.split()[2:] if ":x" in n]
            if (pi + 1, si + 1) in checked:
                got = [(*n, True) for n in checked[pi + 1, si + 1]]
            rows = s["lines"][: 4 if bass else 6]
            boxes = tab_digits.cut_joined(img, raw, tab_digits.find(img, rows, x0, x0 + width, s["spacing"]), s["spacing"])
            seen = tab_digits.look(raw, boxes, s["spacing"])
            label = [(-1, False)] * len(boxes)
            for x, string, fret, sure in got:
                near = [k for k, b in enumerate(boxes) if b[4] == string - 1 and abs((b[0] + b[2]) / 2 - x0 - x * width) < (0.32 * len(fret) + 0.1) * s["spacing"] + 0.006 * width / len(s["boxes"])]
                if len(near) == len(fret):
                    for k, c in zip(near, fret):
                        label[k] = CLASSES.index(c), sure
            for (a, b, c, d, j), v, (l, sure) in zip(boxes, seen, label):
                ink = img[b:d, a:c] < 200
                if (raw[b:d, a:c] < 150).sum() < 0.5 * ink.sum():
                    continue  # drawn by the cleaner: a held note or a rest
                ys, xs = np.nonzero(ink)
                if c - a > 0.4 * s["spacing"] and ink.mean() < 0.5 and abs(np.corrcoef(xs, ys)[0, 1]) > 0.85:
                    l, sure = CLASSES.index("/"), True
                if tab_digits.bracket(img, (a, b, c, d, j)):
                    l, sure = CLASSES.index("/"), True
                mine = [l2 for x, l2 in by_eye.get((pi + 1, si + 1, j), []) if abs(x - (a + c) / 2) < 0.12 * s["spacing"]]
                if mine:
                    l, sure = mine[0], True
                hand.append(bool(mine))
                views.append(v)
                labels.append(l)
                known.append(sure)
                names.append(song["name"])
                where.append((pi + 1, si + 1, j + 1, (a + c) // 2, (b + d) // 2))
        print(song["name"], names.count(song["name"]), "boxes,", sum(k for k, n in zip(known, names) if n == song["name"]), "known")
    np.savez_compressed(target, views=np.array(views), labels=np.array(labels), known=np.array(known), names=np.array(names), where=np.array(where), hand=np.array(hand))


def train(data, target, without):
    import torch
    from torch import nn
    from torch.nn import functional as F

    torch.manual_seed(0)
    rng = np.random.default_rng(0)
    dev = "cuda" if torch.cuda.is_available() else "cpu"
    z = np.load(data)
    X = torch.tensor(1 - z["views"] / 255.0, dtype=torch.float32)[:, None].to(dev)
    y, use = z["labels"], z["known"] & (z["labels"] >= 0) & (z["names"] != (without or ""))
    Y = torch.tensor(y).to(dev)

    def fit(rows, steps=2500):
        block = lambda a, b: [nn.Conv2d(a, b, 3, padding=1), nn.BatchNorm2d(b), nn.ReLU(), nn.MaxPool2d(2)]
        net = nn.Sequential(*block(1, 24), *block(24, 48), *block(48, 64), nn.Flatten(), nn.Dropout(0.3), nn.Linear(64 * 25, 64), nn.ReLU(), nn.Linear(64, len(CLASSES))).to(dev)
        weight = (1 + 4 * z["hand"][rows]) / np.sqrt(np.bincount(y[rows], minlength=len(CLASSES)) + 1)[y[rows]]
        opt = torch.optim.AdamW(net.parameters(), 1e-3, weight_decay=1e-3)
        for s in range(steps):
            opt.param_groups[0]["lr"] = 1e-3 * (1 - s / steps)
            i = rng.choice(rows, 256, p=weight / weight.sum())
            r = lambda k: k * torch.randn(256, device=dev)
            t = torch.stack([torch.stack([1 + r(0.12), r(0.06), r(0.07)], 1), torch.stack([r(0.0), 1 + r(0.08), r(0.07)], 1)], 1)
            x = F.grid_sample(X[i], F.affine_grid(t, X[i].shape, align_corners=False), align_corners=False)
            x = x * (0.8 + 0.4 * torch.rand(256, 1, 1, 1, device=dev)) + 0.05 * torch.randn_like(x)
            loss = F.cross_entropy(net(x), Y[i], label_smoothing=0.02)
            opt.zero_grad()
            loss.backward()
            opt.step()
        return net.eval()

    def judge(net, rows, what):
        with torch.no_grad():
            p = net(X[rows]).softmax(1).cpu().numpy()
        c, sure = p.argmax(1), p.max(1) > 0.8
        ok = c == y[rows]
        print(f"{what}: {ok.mean():.2%} of {len(rows)} right; sure of {sure.mean():.1%}, of which {ok[sure].mean():.2%} right", flush=True)

    # Reader and Guitar Pro can agree by chance on a wrong fret: leave out the few digits that
    # a network trained on the other pages is sure are something else.
    page, dropped = z["where"][:, 0], []
    for f in range(3):
        rows = np.flatnonzero(use & (page % 3 == f))
        net = fit(np.flatnonzero(use & (page % 3 != f)))
        if not without:
            judge(net, rows, f"pages not seen, part {f + 1}")
        with torch.no_grad():
            p = net(X[rows]).softmax(1).cpu().numpy()
        dropped += rows[(p.argmax(1) != y[rows]) & (p.max(1) > 0.6) & ~z["hand"][rows]].tolist()
    use[dropped] = False
    print(f"left out {len(dropped)} doubtful examples:", ", ".join(f"{z['names'][i]} {CLASSES[y[i]]}" for i in dropped[:20]))
    if without:
        net = fit(np.flatnonzero(use))
        judge(net, np.flatnonzero(z["known"] & (y >= 0) & (z["names"] == without)), f"{without}, not trained on")
    else:
        net = fit(np.flatnonzero(use))
    torch.onnx.export(net.cpu(), torch.zeros(1, 1, 40, 40), target, input_names=["x"], dynamic_axes={"x": {0: "n"}}, opset_version=13, dynamo=False)


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("what", choices=["collect", "train"])
    ap.add_argument("source")
    ap.add_argument("target")
    ap.add_argument("--without")
    opts = ap.parse_args()
    if opts.what == "collect":
        sys.path.insert(0, str(Path(__file__).parent))
        collect(opts.source, opts.target)
    else:
        train(opts.source, opts.target, opts.without)

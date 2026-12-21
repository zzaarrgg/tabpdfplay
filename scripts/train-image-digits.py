"""Train the small digit network of the app's image reader (shared/src/read/digitNet.ts) so that it
copes with low-resolution and scan-like images. Runs in WSL with PyTorch (numpy and Pillow only besides).

    python3 scripts/train-image-digits.py scripts/out/digits.npz            # train songs, scored on the dev songs
    python3 scripts/train-image-digits.py scripts/out/digits.npz --final    # train + dev songs, scored once on the
                                                                            # held-out songs; writes the weights

The digits come from train-tab-digits.py collect (labelled magazine scans), plus digits drawn in open
fonts, as screenshots have them. Both are made worse at random: fewer pixels, blur, noise, tinted
paper, JPEG. Songs are split by name below; the test songs and Paranoid are never trained on.
"""

import argparse
import base64
import io
import time
from multiprocessing import Pool
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
CLASSES = "0123456789x/"
# Drawn at random (seed 2026), 2 + 9 and 1 + 7 of the Guitar World + Total Guitar songs.
TEST = "cross n03 n13 n14 n17 n23 n26 n34 n35 n41 reaper".split()
DEV = "cherub n10 n25 n27 n32 n36 n38 srv".split()
PARANOID = "n01"  # Circus magazine: an extra held-out case
CHANNELS = (16, 32, 48)
FONTS = ["LiberationSans-Regular.ttf", "LiberationSans-Bold.ttf", "LiberationSans-Italic.ttf", "FoxitSerif.pfb", "FoxitSerifBold.pfb", "FoxitFixed.pfb", "FoxitFixedBold.pfb"]


def jpeg(im, q):
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=int(q))
    return Image.open(io.BytesIO(buf.getvalue())).convert("L")


def degrade(view, rng, spacing, blur, noise, paper, q, nearest=False):
    """A 40x40 view (32 px between strings) as if scanned or drawn with `spacing` px between strings."""
    a = np.pad(view, 8, mode="edge")  # so that the JPEG blocks fall anywhere
    dx, dy = rng.integers(0, 8, 2)
    n = max(8, round(56 * spacing / 32))
    im = Image.fromarray(a).resize((n, n), Image.BOX if rng.random() < 0.5 else Image.BILINEAR)
    g = np.asarray(im, np.float32) / 255
    g = np.pad(g, ((dy, 0), (dx, 0)), mode="edge")
    g = paper * (g + (1 - g) * np.clip(rng.normal(0, 3 * noise, g.shape), -0.3, 0.3)) + rng.normal(0, noise, g.shape)
    im = Image.fromarray((np.clip(g, 0, 1) * 255).astype(np.uint8))
    if blur:
        im = im.filter(ImageFilter.GaussianBlur(blur * spacing / 32))
    if q:
        im = jpeg(im, q)
    im = im.crop((dx, dy, dx + n, dy + n)).resize((56, 56), Image.NEAREST if nearest else Image.BILINEAR)
    return np.asarray(im)[8:48, 8:48]


def stretch(v):
    """Paper to 0 and ink to 1. Must match digitNet.ts."""
    s = np.sort(v.reshape(len(v), -1), axis=1).astype(np.float32)
    lo, hi = s[:, 32, None, None], s[:, 1440, None, None]
    return np.clip((hi - v) / np.maximum(hi - lo, 40), 0, 1.2)


# What a network is scored on: name -> degrade() settings
LEVELS = {
    "as scanned": None,
    "16 px": dict(spacing=16, blur=0, noise=0, paper=1, q=60),
    "12.5 px (91 ppi)": dict(spacing=12.5, blur=0, noise=0, paper=1, q=60),
    "9 px (66 ppi)": dict(spacing=9, blur=0, noise=0, paper=1, q=60),
    "scan-like": dict(spacing=25, blur=1.0, noise=0.04, paper=0.88, q=45),
    "scan-like, 12.5 px": dict(spacing=12.5, blur=1.0, noise=0.04, paper=0.88, q=45),
}


def worse(job):
    view, seed = job
    rng = np.random.default_rng(seed)
    if rng.random() < 0.15:
        return view
    return degrade(view, rng, spacing=32 * 2 ** -rng.uniform(0, 1.95), blur=rng.uniform(0, 2) if rng.random() < 0.5 else 0,
                   noise=rng.uniform(0, 0.06) if rng.random() < 0.5 else 0, paper=rng.uniform(0.7, 1), q=rng.uniform(30, 90) if rng.random() < 0.8 else 0, nearest=rng.random() < 0.3)


def level(job):
    view, seed, how = job
    return degrade(view, np.random.default_rng(seed), **how)


def draw(seed):
    """One digit, x or other sign drawn in an open font, on a string. Returns (view, class)."""
    rng = np.random.default_rng(seed)
    k = 3  # drawn larger, then shrunk
    size = 40 * k
    c = (size / 2 + rng.normal(0, 1.0 * k), size / 2 + rng.normal(0, 1.0 * k))
    im = Image.new("L", (size, size), 255)
    d = ImageDraw.Draw(im)
    grey = int(rng.choice([0, 60, 120, 190, 210]))
    thick = int(rng.integers(2, 6))
    strings = [c[1] + o * 32 * k + rng.normal(0, 0.5 * k) for o in (-1, 0, 1)]
    for y in strings:
        d.line((0, y, size, y), fill=grey, width=thick)
    font = ImageFont.truetype(str(ROOT / "node_modules/pdfjs-dist/standard_fonts" / rng.choice(FONTS)), int(rng.uniform(24, 34) * k))
    what = rng.choice(12, p=[0.085] * 10 + [0.05, 0.1])
    glyph = CLASSES[what]
    if glyph == "x":
        glyph = str(rng.choice(["x", "X"]))
    ink = int(rng.integers(0, 60))
    gap = rng.random() < 0.6  # the string is broken round the digit
    if glyph == "/":
        h, w = rng.uniform(5, 11) * k, rng.uniform(4, 12) * k
        kind = rng.integers(0, 4)
        if gap:
            d.rectangle((c[0] - w, c[1] - h, c[0] + w, c[1] + h), fill=255)
        if kind == 0:
            s = rng.choice([-1, 1])
            d.line((c[0] - w, c[1] + s * h, c[0] + w, c[1] - s * h), fill=ink, width=int(rng.integers(3, 8)))
        elif kind == 1:
            right = rng.random() < 0.5
            d.arc((c[0] - 5 * k, c[1] - 1.5 * h, c[0] + 5 * k, c[1] + 1.5 * h), -70 if right else 110, 70 if right else 250, fill=ink, width=int(rng.integers(3, 8)))
        elif kind == 2:
            s = rng.choice([0, 180])
            d.arc((c[0] - 24 * k, c[1] - 6 * k, c[0] + 24 * k, c[1] + 6 * k), s, s + 180, fill=ink, width=int(rng.integers(3, 8)))
        else:
            d.text(c, str(rng.choice(list("HPSTLMBRabdefr~"))), fill=ink, font=font, anchor="mm")
    else:
        wide = d.textlength(glyph, font=font)
        number = rng.random() < 0.35 and glyph not in "xX"
        left = number and rng.random() < 0.5
        text = (str(rng.choice(list("12"))) + glyph) if left else glyph + str(rng.integers(0, 10)) if number else glyph
        x = c[0] + (0 if not number else -wide / 2 if left else wide / 2)
        if rng.random() < 0.2:
            text = f"({text})"
        if gap:
            w = d.textlength(text, font=font) / 2 + k
            d.rectangle((x - w, c[1] - 9 * k, x + w, c[1] + 9 * k), fill=255)
        d.text((x, c[1]), text, fill=ink, font=font, anchor="mm")
        for y in (strings[0], strings[2]):
            if rng.random() < 0.3:
                d.rectangle((x - wide / 2, y - 9 * k, x + wide / 2, y + 9 * k), fill=255)
                d.text((x, y), str(rng.integers(0, 10)), fill=ink, font=font, anchor="mm")
    return np.asarray(im.resize((40, 40), Image.BOX)), what


def main():
    import torch
    from torch import nn
    from torch.nn import functional as F

    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("data")
    ap.add_argument("--final", action="store_true")
    ap.add_argument("--steps", type=int, default=5000)
    ap.add_argument("--variants", type=int, default=6, help="worse copies made of each digit")
    ap.add_argument("--drawn", type=int, default=24000, help="digits drawn in open fonts")
    ap.add_argument("--save", help="weights file (default with --final: shared/src/read/digitWeights.ts)")
    opts = ap.parse_args()
    began = time.time()
    torch.manual_seed(0)
    dev = "cuda" if torch.cuda.is_available() else "cpu"
    z = np.load(opts.data)
    views, y, names, page, hand = z["views"], z["labels"], z["names"], z["where"][:, 0], z["hand"]
    known = z["known"] & (y >= 0)
    held = [*TEST, PARANOID] + ([] if opts.final else DEV)
    use = known & ~np.isin(names, held)

    def network(channels):
        block = lambda a, b: [nn.Conv2d(a, b, 3, padding=1), nn.BatchNorm2d(b), nn.ReLU(), nn.MaxPool2d(2)]
        a, b, c = channels
        return nn.Sequential(*block(1, a), *block(a, b), *block(b, c), nn.Flatten(), nn.Dropout(0.3), nn.Linear(c * 25, 64), nn.ReLU(), nn.Linear(64, len(CLASSES))).to(dev)

    def fit(X, Y, extra, channels, steps, batch):
        """X float images; extra: how often each is drawn, on top of evening out the classes."""
        rng = np.random.default_rng(0)
        net = network(channels)
        w = extra / np.sqrt(np.bincount(Y, minlength=len(CLASSES)) + 1)[Y]
        order = torch.tensor(rng.choice(len(Y), steps * batch, p=w / w.sum())).to(dev)
        X, Y = torch.tensor(X, dtype=torch.float32)[:, None].to(dev), torch.tensor(Y).to(dev)
        opt = torch.optim.AdamW(net.parameters(), 1e-3, weight_decay=1e-3, fused=dev == "cuda")
        r = lambda k: k * torch.randn(batch, device=dev)
        for s in range(steps):
            opt.param_groups[0]["lr"] = 1e-3 * (1 - s / steps)
            i = order[s * batch : (s + 1) * batch]
            t = torch.stack([torch.stack([1 + r(0.12), r(0.06), r(0.07)], 1), torch.stack([r(0.0), 1 + r(0.08), r(0.07)], 1)], 1)
            x = F.grid_sample(X[i], F.affine_grid(t, X[i].shape, align_corners=False), align_corners=False)
            x = x * (0.8 + 0.4 * torch.rand(batch, 1, 1, 1, device=dev)) + 0.05 * torch.randn_like(x)
            loss = F.cross_entropy(net(x), Y[i], label_smoothing=0.02)
            opt.zero_grad()
            loss.backward()
            opt.step()
        return net.eval()

    def guess(net, x):
        with torch.no_grad():
            return torch.cat([net(p).softmax(1) for p in torch.tensor(x, dtype=torch.float32)[:, None].to(dev).split(4096)]).cpu().numpy()

    plain = lambda v: 1 - v / 255.0  # what the cleaner's network sees
    # As train-tab-digits.py: leave out labels that a network trained on the other pages is sure are wrong.
    doubt = np.zeros(len(y), bool)
    for f in range(3):
        rows = np.flatnonzero(use & (page % 3 == f))
        rest = np.flatnonzero(use & (page % 3 != f))
        p = guess(fit(plain(views[rest]), y[rest], 1 + 4.0 * hand[rest], (24, 48, 64), 1200, 256), plain(views[rows]))
        doubt[rows[(p.argmax(1) != y[rows]) & (p.max(1) > 0.6) & ~hand[rows]]] = True
    use &= ~doubt
    rows = np.flatnonzero(use)
    print(f"{len(rows)} digits from {len(set(names[rows]))} songs, {doubt.sum()} doubtful ones left out [{time.time() - began:.0f} s]", flush=True)

    before = fit(plain(views[rows]), y[rows], 1 + 4.0 * hand[rows], (24, 48, 64), 2500, 256)
    with Pool(8) as pool:
        drawn = pool.map(draw, range(opts.drawn), chunksize=200)
        dv, dy = np.array([v for v, _ in drawn]), np.array([c for _, c in drawn])
        base, by = np.concatenate([views[rows], dv]), np.concatenate([y[rows], dy])
        extra = np.concatenate([1 + 4.0 * hand[rows], np.full(len(dy), 0.6)])
        jobs = ((base[i], i * 100 + k) for k in range(opts.variants) for i in range(len(base)))
        many = np.array(list(pool.imap(worse, jobs, chunksize=500)))
        tests = {"dev songs": np.isin(names, DEV)} if not opts.final else {"held-out songs": np.isin(names, TEST), "Paranoid": names == PARANOID}
        worsened = {(t, l): np.array(pool.map(level, [(v, 10**6 + i, how) for i, v in enumerate(views[known & m])], chunksize=200)) if how else views[known & m]
                    for t, m in tests.items() for l, how in LEVELS.items()}
    print(f"{len(many)} images [{time.time() - began:.0f} s]", flush=True)
    after = fit(stretch(many), np.tile(by, opts.variants), np.tile(extra, opts.variants), CHANNELS, opts.steps, 512)
    print(f"trained [{time.time() - began:.0f} s]")
    for t, m in tests.items():
        want = y[known & m]
        print(f"{t}, {len(want)} digits: right before -> after | after: sure of, right when sure")
        for l in LEVELS:
            a, b = guess(before, plain(worsened[t, l])), guess(after, stretch(worsened[t, l]))
            ok, sure = b.argmax(1) == want, b.max(1) > 0.8
            print(f"  {l:20} {(a.argmax(1) == want).mean():6.1%} -> {ok.mean():6.1%} | {sure.mean():6.1%} {ok[sure].mean():6.1%}")
    target = opts.save or (ROOT / "shared/src/read/digitWeights.ts" if opts.final else None)
    if target:
        save(after, Path(target))


def save(net, target):
    """Batch norm folded into the convolutions, 8 bits a weight, base64."""
    import torch

    parts = []
    mods = list(net.cpu())
    for k, m in enumerate(mods):
        if isinstance(m, torch.nn.Conv2d):
            bn = mods[k + 1]
            f = bn.weight / (bn.running_var + bn.eps).sqrt()
            parts += [m.weight * f[:, None, None, None], (m.bias - bn.running_mean) * f + bn.bias]
        elif isinstance(m, torch.nn.Linear):
            parts += [m.weight, m.bias]
    out = ["// Generated by scripts/train-image-digits.py. Do not edit.", "// [scale, int8 weights in base64] of each convolution and dense layer, then its bias", "export const DIGIT_WEIGHTS: readonly (readonly [number, string])[] = ["]
    for p in parts:
        a = p.detach().numpy().ravel()
        s = float(np.abs(a).max()) / 127
        out.append(f"  [{s:.8g}, '{base64.b64encode(np.round(a / s).astype(np.int8).tobytes()).decode()}'],")
    target.write_text("\n".join([*out, "];", ""]), encoding="utf-8", newline="\n")
    print(f"{sum(p.numel() for p in parts)} weights -> {target}")


if __name__ == "__main__":
    main()

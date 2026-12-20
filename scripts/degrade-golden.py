"""Make low-res and scan-like copies of the golden strips, with matching golden files, so any
reader can be scored on poorer images than clean screenshots.

    uv run --with pillow --with numpy python scripts/degrade-golden.py

Writes samples/<style>/stripNN.png and samples/golden-<style>/<name>.json for each style below
(samples/ is gitignored). Score with:  npm run eval:parse -- --golden golden-<style>
"""

import json
import random
from io import BytesIO
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
SAMPLES = ROOT / "samples"


def lowres(im: Image.Image, rng: random.Random) -> Image.Image:
    """About 91 ppi, like a web tab printed from a browser: half size, JPEG, then back up."""
    w, h = im.size
    small = im.resize((w // 2, h // 2), Image.BILINEAR)
    small = jpeg(small, 60)
    return small.resize((w, h), Image.BILINEAR)


def scan(im: Image.Image, rng: random.Random) -> Image.Image:
    """Scanned page: tinted paper, slight blur, noise, uneven ink, low JPEG quality, 0.3 deg skew."""
    g = np.asarray(im.convert("L"), dtype=np.float32) / 255.0
    h, w = g.shape
    shade = 0.85 + 0.08 * np.linspace(0, 1, w)[None, :] + 0.03 * np.linspace(0, 1, h)[:, None]
    ink = g + (1 - g) * np.clip(np.random.default_rng(rng.randrange(1 << 30)).normal(0, 0.12, g.shape), -0.3, 0.3)
    paper = np.clip(ink * shade + np.random.default_rng(rng.randrange(1 << 30)).normal(0, 0.04, g.shape), 0, 1)
    rgb = np.stack([paper * 1.0, paper * 0.96, paper * 0.86], axis=-1)
    out = Image.fromarray((rgb * 255).astype(np.uint8), "RGB")
    out = out.filter(ImageFilter.GaussianBlur(0.8))
    out = out.rotate(0.3, resample=Image.BICUBIC, expand=False, fillcolor=(235, 228, 205))
    return jpeg(out, 45)


def jpeg(im: Image.Image, q: int) -> Image.Image:
    buf = BytesIO()
    im.convert("RGB").save(buf, "JPEG", quality=q)
    return Image.open(BytesIO(buf.getvalue())).convert("RGB")


STYLES = {"lowres": lowres, "scan": scan}

if __name__ == "__main__":
    for style, fn in STYLES.items():
        rng = random.Random(7)
        (SAMPLES / style).mkdir(exist_ok=True)
        (SAMPLES / f"golden-{style}").mkdir(exist_ok=True)
        for gfile in sorted((SAMPLES / "golden").glob("*.json")):
            g = json.loads(gfile.read_text())
            src = SAMPLES / g["image"]
            out = SAMPLES / style / src.name
            fn(Image.open(src).convert("RGB"), rng).save(out)
            g["image"] = f"{style}/{src.name}"
            (SAMPLES / f"golden-{style}" / gfile.name).write_text(json.dumps(g, indent=2))
        print(style, "done")

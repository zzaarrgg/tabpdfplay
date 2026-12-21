# Reading low-resolution and scan-like tab (2026-12-20)

Milestone 4 of `note-identification-plan.md`: the local image reader (`PARSER=local`) now has a digit
network trained on images made worse on purpose, and cleans pages that look like scans.

## What changed

- **Digits:** `shared/src/read/digitNet.ts` replaces the templates for frets. Trained by
  `scripts/train-image-digits.py` on 23,357 labelled digits of 40 magazine songs and 24,000 drawn in open
  fonts, each in 6 copies with random resolution, blur, grain, paper shade and JPEG.
- **Pages:** `findTab` (`cleanScan.ts`) cleans and straightens a page on which no tab is found, and looks again.
- **Reader rules:** ink in the staff is judged a little stricter, pieces of a digit cut by a string are joined,
  a note flag is no longer taken for a stem, and blurred palm mute dashes count.

## Breaking the Law (used for tuning; made worse by `scripts/degrade-golden.py`)

| | Frets before | after | Rhythm before | after | Marks before | after |
|---|---|---|---|---|---|---|
| Clean | 99% | 100% | 100% | 100% | 97% | 97% |
| Low-res, about 91 ppi | 66% | 98% | 78% | 97% | 70% | 96% |
| Scan-like | no tab found | 99% | - | 100% | - | 97% |

## Held out: 11 songs and Paranoid, run once after tuning

The songs were drawn at random (names in `scripts/eval-degraded-tab.py`). Tuning used 8 other songs.

**Single digits from the scans**, network of the old recipe trained on the same songs -> new network:

| | 11 songs (5,247 digits) | Paranoid (224) |
|---|---|---|
| As scanned | 100.0% -> 100.0% | 97.3% -> 97.3% |
| 91 ppi | 99.7% -> 100.0% | 94.2% -> 96.4% |
| Scan-like | 88.5% -> 100.0% | 71.0% -> 96.0% |
| Scan-like at 91 ppi | 64.9% -> 100.0% | 36.6% -> 94.2% |

These labels flatter both networks: a digit has a label where the earlier reader and Guitar Pro agreed on it, so
the hardest are missing. Paranoid's were mostly read by eye, and are the fairer test.

**Whole lines**, cleaned magazine pages (up to 3 a song), beats with the same pitches as the Guitar Pro file:

| | 11 songs before | after | Paranoid before | after |
|---|---|---|---|---|
| As it is | 1216 | 1207, 1216 with the fix below | 100 | 99 |
| Low-res | 0 (no tab found) | 1089 | 0 | 82 |
| Scan-like | 0 (no tab found) | 1201 | 0 | 92 |

- Clean pages lost 9 of 1216 beats (0.7%). The cause, found on the tuning songs: where a legato arc ends just above
  the 1 of a 10, the network reads a 7, and 7 and 0 became two notes. Now a digit touching the next one on its
  string is read as a 1 or 2 (if the network gives that at least 5%). Clean pages of 34 other magazine songs:
  4528 -> 4554 beats, no line worse; Breaking the Law and the held-out low-res (1089) and scan-like (1201)
  results unchanged; held-out clean pages back to 1216 (run once, 2026-12-21).
- Low-res still misses 5 of 85 tab lines.
- Many other beats differ because the magazine and the Guitar Pro file do.
- Cleaned pages have frets in clean type, and Paranoid's were set by the cleaner's network, which had seen
  Paranoid. So this measures poor copies of clean tab, not raw magazine pages: those still go through
  `scripts/clean-tab-scans.py`, whose own network is unchanged.
- Paranoid against its Guitar Pro file: four lines in a row fit bars 58-70 of the lead guitar; the first line does
  not fit (3 of 13 beats).

A line takes about 0.3 s instead of 0.1 s.

## Run again

    # WSL, about 5 minutes; digits.npz is "digit training data 2026-12-18.npz" in the review folder
    python3 scripts/train-image-digits.py scripts/out/digits.npz          # tuning songs
    python3 scripts/train-image-digits.py scripts/out/digits.npz --final  # writes digitWeights.ts
    # Windows
    uv run scripts/eval-degraded-tab.py dev --pages 2
    npm run eval:parse -- --golden golden-lowres      # with PARSER=local

# GuitarSet evaluation

Measures the transcriber against [GuitarSet](https://guitarset.weebly.com/) (Xi, Bittner,
Pauwels, Ye and Bello, ISMIR 2018; CC BY 4.0): 360 recordings of about 30 s, by six
players in five styles (bossa nova, funk, jazz, rock, singer-songwriter), each played as
accompaniment and as a solo, with every note's string and fret annotated (from a
hexaphonic pickup), the beats, and the time signature (all 4/4).

What it measures, and what was set from it:

| | Where | Script |
|---|---|---|
| Notes found (precision, recall, F) by style | helper (Basic Pitch) | `score.py` |
| Notes heard twice: how well attack clues tell them from re-plucks, and the model that joins them | `shared/src/transcribe/repeats.ts` (REPEAT_MODEL) | `score.py` |
| False notes left after clean-up, sorted by cause; precision against simple thresholds | arranger's clean-up | `false_notes.py` |
| Notes that probably weren't played: the model that leaves them out | `shared/src/transcribe/likely.ts` (likelyModel.ts) | `fit_notes.py` |
| Time signature chosen (simple or compound) | `metre.ts` | `guitarset.test.ts` |
| Beats written, against the annotated beats (F, ±70 ms; also at double/half speed) | `metre.ts`, `retrack.ts` | `guitarset.test.ts` |
| Strings and frets chosen for the true notes | `fretting.ts` (DEFAULT_COSTS) | `guitarset.test.ts` |

## Running it

From the repository root (data goes in `eval/guitarset/data/`, which git ignores):

```sh
# 1. Download the annotations and mono microphone audio (about 700 MB).
uv run --project server/transcribe python eval/guitarset/download.py

# 2. Run the app's transcriber on every track (about 4-10 s a track on a laptop CPU).
#    Re-run after changing the helper, having deleted eval/guitarset/data/out/det.
cd server/transcribe && uv run --with jams python ../../eval/guitarset/detect.py && cd ../..

# 3. Notes, and the repeat model (prints REPEAT_MODEL for repeats.ts).
uv run --project server/transcribe --with mir_eval python eval/guitarset/score.py

# 4. Why the remaining false notes are false.
uv run --project server/transcribe --with mir_eval python eval/guitarset/false_notes.py

# 5. The unlikely-notes model: scores with each player held out, then writes the trees.
#    Pinned scikit-learn: the export reads its fitted trees' internals.
uv run --project server/transcribe --with mir_eval --with scikit-learn==1.9.1 \
    python eval/guitarset/fit_notes.py --threshold 0.4 --write shared/src/transcribe/likelyModel.ts

# 6. Time signatures, beats, frets, joining repeats and leaving out unlikely notes, in the
#    arranger.
cd shared && GUITARSET=1 npx vitest run src/transcribe/guitarset.test.ts
```

After changing `features()` in `fit_notes.py`, change `noteFeatures` in `likely.ts` to
match, and the two feature rows in `likely.test.ts` (print them with
`fit_notes.py --dump-features 00_BN1-129-Eb_comp`).

Step 6 is skipped in the normal test run (it needs `GUITARSET` set and the data).

## Caveats

- GuitarSet is all 4/4: it shows how often compound time is chosen wrongly, not how
  well real 6/8 or 12/8 is found.
- It is jazz, funk, rock, bossa nova and pop accompaniment and improvisation on steel
  strings, recorded cleanly; not classical or fingerstyle solo pieces in free time.
- The unlikely-notes model is fitted on GuitarSet too, so `guitarset.test.ts` reports it on
  its own training data; `fit_notes.py` gives the held-out figures.
- The repeat model is fitted on GuitarSet itself; its figures are cross-validated by
  player (fitted on five, measured on the sixth).

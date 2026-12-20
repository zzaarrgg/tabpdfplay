# Local note identification: plan

Status: in progress. Written 2026-12-09 with Ed's answers (section 0); progress updated 2026-12-16.

## Progress (2026-12-20)

| # | Milestone | State |
|---|---|---|
| 0 | Measure first | Done for images: golden lines, `eval:parse` scores any backend, `scripts/degrade-golden.py` makes low-res and scan-like copies. Recording test sets not started |
| 1 | PDF text layer | Done: `eval:pdf` on 458 TuxGuitar PDFs, 99.7% notes, 97% rhythm (design.md) |
| 2 | Confidence + Send to Claude | Done: `PARSER=local` local reader (`shared/src/read/`, Breaking the Law: bars and rhythm 100%, frets 99%, marks 97%), amber low-confidence bars with Ask Claude / Accept, `VERIFY_PARSER` |
| 3 | Local VLM baseline | In progress: `PARSER=local-vlm` (Qwen3-VL via Ollama) added; scoring under way |
| 5 | Scan front end | Taken a different way, as a separate pre-processing script: `scripts/clean-tab-scans.py` deskews, finds staves, reads rhythm from the notation (triplets, grace notes), reads digits with a small network trained in WSL (ONNX), redraws hammer-ons, and hands the local reader a clean page. 11 magazine songs done; slides then bends next. See `docs/magazine-scan-cleaner.md` |
| 4 | Synthetic data generator | Done for digits: labelled magazine digits plus digits drawn in open fonts, made worse at random, train the image reader's own network. Pages that look like scans are cleaned in the app. See `docs/low-res-and-scans.md`. Whole tab pages drawn with alphaTab were not needed for this |
| 6-10 | | Not started |

## What "local" means here

Today TabPdfPlay identifies notes in two ways:

- **Images and PDFs** are read by Claude (`claude -p` or the API), one cropped line of tab at a time. This is the only part that needs the cloud, a login, and up to 40 s a line.
- **Recordings** are already local: a Python helper runs Basic Pitch (notes) and beat_this (beats), and TypeScript arranges bars and frets.

So this plan has two goals: (1) read tab images and PDFs with **no cloud call**, at about Claude's accuracy on this tab style, and (2) make the **local recording path** better, chiefly in note accuracy and playing techniques. Claude stays available as an optional backend and as a source of training labels.

## 0. Decisions from Ed (2026-12-09)

| Question | Answer | What it changes |
|---|---|---|
| Why local | Offline, no login, speed and cost, all of them | Local is the **default** reader. Claude becomes an opt-in helper, never required |
| Claude's role | Highlight bars that can't be read with high certainty; select one or more bars and send them to Claude | **Per-bar confidence and "Send to Claude"** are a core feature (milestone 2), not a nice-to-have |
| Hardware | Windows, AMD RX 7800 XT (16 GB) | Inference: ONNX Runtime with **DirectML**, and Ollama or llama.cpp (ROCm or Vulkan) for a vision model. Training: Ed already runs ROCm in WSL on this card, so **train in WSL with PyTorch ROCm** (a separate `train/` uv project using the ROCm wheel index), export to ONNX, and run in the app on Windows. AMD's native Windows PyTorch doesn't list the 7800 XT, so it isn't used |
| Tab sources | Everything: screenshots, scanned magazines, PDFs, other styles | Layout detection must cope with **skew, noise, uneven lines and mixed notation + tab**. A learned reader matters more; one-style pixel rules are not enough |
| Ground truth from GP files | Yes, used locally | Synthetic data generator (milestone 4) is approved |
| Hand-checked lines | Ed will check some during training | Golden set grows in rounds, with an in-app review tool to make checking quick |
| Recordings | Classical originally, now electric too; all legato techniques | Add an **electric test set** (distortion, amp tones) and bends, slides, hammer-ons, pull-offs, vibrato, palm mute |
| Licences | Personal for now | Non-commercial research weights and datasets are acceptable; still record each licence |

### Test material from Ed (2026-12-09)

Ed shared four files and has **hundreds of other .gp5 files**. Tried against today's layout finder (`detectLayout`) without changing any code:

| File | What it is | Text layer | Today's layout finder |
|---|---|---|---|
| Fafner's Gold, .gp5 + the **same song exported to PDF** from Guitar Pro (12 pages) | A matched pair: exact ground truth for a real PDF | **Yes.** Fret numbers and P.M. are text with positions; the notation staff's noteheads, accidentals and clefs are Bravura (SMuFL) glyphs; stems and beams are vector paths | Finds 5-9 lines per page with sensible bar counts |
| Back In Black, Ultimate Guitar "official" tab printed from Chrome (7 pages) | Songsterr-like tab, chords with x, bends, P.M., rhythm row | No. Each line is an embedded **low-resolution image (about 91 ppi)** | Finds 6-7 lines per page; some solo lines come out as 1 bar each, unchecked |
| SRV Techniques, Total Guitar 1997, scanned magazine (4 pages) | Standard notation + tab on a **tinted background**, slightly skewed, JPEG | No, scanned images | **Finds nothing on any page** |

| Fafner's Gold exported from **TuxGuitar** (from .gp5, .gp and .gpx; 28 pages each) | Notation staff above a tab staff; rhythm shown **only** on the notation staff (no rhythm row under the tab) | **Yes**, plain Times fonts: frets, bar numbers, P.M., section names and tempo as text. Noteheads, stems and beams are vector shapes, not text | Right on pages with one bar per line (e.g. page 8: 4 lines). On busier pages it **mistakes the notation staff for a tab line**: page 2 has 4 lines of 3 bars, but it reports 8 lines (1,3,1,3...) |

What this changes:
- **TuxGuitar PDFs give exact frets from text**, so batch exports are directly usable as labelled data. Rhythm has to come from the notation staff (vector noteheads, stems, beams) or from the matching .gp5. The line finder needs a fix to reject 5-line notation staves; that fix also helps magazine scans, which have notation above the tab too.
- **First batch (2026-12-09):** 73 TuxGuitar PDFs in `D:\Teaching Tabs\Output`, 1,151 pages, every one with a text layer. Their sources are in `D:\Teaching Tabs\Source`. Almost all are distorted or overdriven electric metal and rock (Amon Amarth 22, Rammstein 16, Gojira 7, Metallica 6, others); only 4 are clean guitar and none are classical or acoustic, so 10-20 classical/fingerstyle files are still needed for balance.
- **Matched sources:** all 73 PDFs have their .gp5 in `D:\Teaching Tabs\Source` (same names). All 73 parse cleanly with pyguitarpro: 9,530 bars and 110,563 notes in the exported first track, all 6-string, with no second voices or repeat marks. Tunings vary a lot: only 13 files are standard E; the rest are down-tuned or drop tunings (B, D, C, C#, drop D, drop C...), so the reader must take frets and tuning separately. Technique counts: palm mute 25,639, hammer-on/pull-off 4,457, ties 3,011, dead notes 2,118, slides 1,834, bends 661, harmonics 521, vibrato 165, very few trills, tremolo picking or ghost notes, and **no let ring**. So legato and muting are well covered, while bends and vibrato are thin and let ring has to come from other files (Songsterr screenshots, classical pieces).
- **Full set (2026-12-09, later):** **458 matched pairs**, 16,032 PDF pages, all with a text layer, all .gp5 files parse. Much broader than the first 73: blues (SRV, Muddy Waters, Allman Brothers, B.B. King), classic rock, funk, pop, punk, metal; still no classical. Most files hold several tracks, and **TuxGuitar prints every track** into the PDF (e.g. Lead, Rhythm, Bass), so 367 PDFs include a 4-string bass part. The reader must recognise and skip 4-line bass staves (or support them later); the labels say which track each page belongs to. Across 872 six-string tracks: 113,035 bars and 1.31 million notes, 627 tracks in standard tuning and 245 in others. Techniques: palm mute 136,548, ties 113,972, dead notes 39,591, hammer-on/pull-off 25,987, slides 18,115, **bends 14,415, vibrato 9,764**, harmonics 2,053, tremolo picking 1,681; still no let ring, second voices or repeat marks. That is enough labelled data to train the image reader without synthetic renders, though alphaTab renders still help with style variety.
- The .gpx export has tempo 120 where the .gp5 and .gp have 90, and different chords from bar 8, so the three files are not identical transcriptions. Use the .gp5 as the reference for this song.
- **Guitar Pro PDFs are the easiest win.** Frets come straight from the text, and rhythm can come from the notation glyphs and beam paths, so these need little or no model.
- **The .gp5 + PDF pair is the template for ground truth.** Exporting more of Ed's GP files to PDF (or rendering them with alphaTab) gives thousands of exactly labelled lines.
- **Ultimate Guitar prints are low resolution**, below the screenshots the reader was tuned on; upscaling and the rhythm row matter here.
- **Scans fail at the very first step**, confirming the scan front end (milestone 5) is required before any reading.
- These files are copyrighted; keep them and any derived training data local and out of git.

## 1. Current state and gaps

### Images and PDFs (`shared/src/layout.ts`, `server/src/parseService.ts`, `shared/src/snap.ts`)

| Step | How | Local? |
|---|---|---|
| Staff lines, bar lines, line boxes | pixel code, exact on all 14 samples | yes |
| Fret digits, rhythm, ties, slurs, bends, P.M., let ring, tuplets, time sig, tempo | Claude Opus vision, compact beat strings | **no** |
| Fix notes one string off | pixel check of digit ink (`snapStrings`) | yes |
| Checks | Zod schema, bar count, bar lengths, one retry | yes |
| Accuracy | 3 golden lines: rhythm 100%, pitch 100%, marks 97% | |

Gaps:
- Needs network and a Claude login; about $0.10 a line API-equivalent; 10 to 40 s a line.
- Only 3 golden lines, all from sample 1, so accuracy elsewhere is unknown.
- **PDFs are rasterised** (`web/src/ingest/loadFile.ts`, pdf.js at 2×). A PDF exported from Songsterr, Guitar Pro or MuseScore usually holds its fret numbers as *text* with exact positions, which the app throws away.
- Only Songsterr-style tab is supported. `layout.ts` expects clean, straight, evenly spaced lines, so scans of magazines (skewed, noisy, staff notation above the tab, varied fonts) will often fail before any reading starts.

Useful assets already in the repo:
- `server/.cache/parse/` holds **92 Claude answers**, keyed by the SHA-256 of the crop. Re-running layout detection on the samples regenerates the same crops, so these become (unchecked) labels for training and testing.
- alphaTab can render any Guitar Pro / MusicXML file as tab. That is a **synthetic data generator with perfect labels**: render, crop with `detectLayout`, and the score gives every digit, string, duration and mark.
- `snap.ts` already finds digit ink per string, which is the start of a local digit finder.

### Recordings (`server/transcribe`, `shared/src/transcribe/`)

| Step | Tool | GuitarSet result |
|---|---|---|
| Notes | Basic Pitch (ONNX) + attack model for notes heard twice | precision 68.1%, recall 82.7% |
| Beats, bars | beat_this + own re-tracker | beat F 0.98 steady, 0.62 unsteady |
| Strings and frets | Viterbi over fingerings (`fretting.ts`) | player's string for 69.5% of notes (64.6% held out) |
| Techniques | none | |

Gaps: Basic Pitch and GuitarSet are clean acoustic guitar, so distorted or effected electric guitar is untested and likely worse; one false note in three; strings right only about 2 in 3; no bends, slides, hammer-ons, vibrato or palm muting; GuitarSet is steel-string pop/jazz, not the classical/fingerstyle music Ed plays (the Forcione piece is the only fingerstyle check).

### Guitar Pro / MusicXML
Notes are given in the file, so no identification is needed. These files are, however, the best source of ground truth for both other paths (render to image, render to audio).

## 2. Candidate local tools

### 2a. Images: reading the tab inside each line

| Option | What it is | For | Against |
|---|---|---|---|
| **A. Classic CV + small digit classifier** | Find digit blobs per string (extend `snap.ts`), classify each with a tiny CNN (0-24, x, ghost) in ONNX; read rhythm from stems/beams under the staff with pixel rules; marks (h, p, /, ~, P.M., let ring) as small object classes | Fast (<0.2 s a line), deterministic, runs in Node via onnxruntime-node, no GPU | Rhythm (beam counting, tuplets, dots) and arcs (tie vs slur vs hammer-on) take real rule work; brittle outside one tab style. The design already rejected "full CV + OCR" as too fragile |
| **B. Object detector + rules** | YOLO-class or RT-DETR detector trained on synthetic alphaTab renders for digits, stems, beams, flags, dots, tuplet brackets, arcs, marks; then a rule assembler turns boxes into beats | Learns the fiddly glyphs; synthetic data is free and perfectly labelled; still fast on CPU | Needs a training pipeline; style shift from alphaTab rendering to Songsterr screenshots (fix with augmentation and some real labels); Ultralytics YOLO is AGPL, so prefer an Apache/MIT detector (RT-DETR, YOLOX, or a torchvision model) |
| **C. Local vision-language model** | Qwen3-VL (4B/8B, Apache-2.0) via Ollama or llama.cpp, same prompt and compact format as Claude, as a new `ParseBackend` | Smallest code change (one backend file); handles marks and rhythm "for free" in principle | Accuracy on dense rhythm likely well below Opus without fine-tuning; 8B needs about 8 GB VRAM or slow CPU; tens of seconds a line; non-deterministic |
| **D. Fine-tuned VLM or image-to-sequence model** | Fine-tune Qwen3-VL-2B/4B (LoRA) or a small encoder-decoder (Donut-style) to emit beat strings directly, on synthetic renders + Claude-labelled real crops | Best accuracy ceiling for one model; keeps the existing output format and validation/retry | Most ML effort; needs a GPU to train (rentable); inference still heavier than A/B |
| **E. PDF text layer** | Read `page.getTextContent()` from pdf.js: digits with exact x/y; snap to the detected strings; vector paths give stems and beams | Exact frets for exported PDFs at no cost; no model | Only for born-digital PDFs; rhythm still needs A/B/C/D; fonts vary by exporter |

**Scans need a front end.** Before any of A-E, scanned pages go through: deskew (Hough angle of long lines), adaptive binarisation, optional dewarp, then a **learned line finder** (a small segmentation or detection model for "tab staff" and "standard notation staff", trained on synthetic pages with scan-style augmentation) as a fallback when `layout.ts` finds nothing or finds lines unevenly spaced. Standard notation above the tab is detected and ignored (or later used to check rhythm).

**Running on the RX 7800 XT:** small ONNX models run through ONNX Runtime's DirectML provider (Python `onnxruntime-directml`, or `onnxruntime-node` with DirectML), falling back to the CPU. Qwen3-VL 8B fits in 16 GB through Ollama or llama.cpp (Vulkan works on any Radeon; ROCm where supported).

**Recommendation for images:** E first (cheap, exact where it applies), then B for digits and positions with rule-based rhythm, and C as a quick baseline to measure against. Keep D as the stretch option if B's rhythm rules stall. In every case reuse the existing validation, bar-length check, snapping and retry loop: a local reader can produce *candidates* (for example the top 2 digit classes), and the bar-length check picks the combination that adds up.

### 2b. Recordings: notes, strings, techniques

| Need | Options | Notes |
|---|---|---|
| Better notes | (1) keep Basic Pitch and tune thresholds per style; (2) a guitar-specific transcriber trained on GuitarSet + synthetic data (e.g. tab-aware CNN/transformer models from recent papers such as TART, 2025); (3) MT3-family models | Check each model's licence and whether weights are published before choosing; anything must beat 68%/83% on held-out GuitarSet players |
| Strings and frets | (1) keep Viterbi, add learned costs; (2) Fretting-Transformer (MIDI-to-tab encoder-decoder, 2025) as a re-scorer; (3) audio-informed string estimation (timbre per string) | The Viterbi is already decent; a learned model trained on Guitar Pro files Ed owns would match his music better than GuitarSet |
| Techniques | (1) pitch-contour rules on Basic Pitch's pitch bends / a dedicated f0 tracker (bends, vibrato, slides = continuous pitch change; hammer-on/pull-off = new pitch without a strong attack, which the attack model already measures); (2) a small classifier trained on labelled clips (TART's technique module, published technique datasets, or audio rendered from GP files with techniques) | Rules first: they reuse `rise`/`phase*` features already in the detection, and need no new dataset |

**Recommendation for recordings:** technique detection by rules first (it uses data the helper already measures), then a fingerstyle/classical test set, then try a learned string/fret re-scorer. Swap the note model only if a candidate clearly beats Basic Pitch on that test set.

## 3. Architecture

```
image/PDF page ─► layout.ts (exists) ─► per line:
                     ├─ PDF text layer reader (new, web)       ─┐
                     ├─ LocalTabReader (new, server or Python)  ├─► candidates ─► chooser (new): bar lengths,
                     └─ Claude backends (exist, optional)      ─┘                  schema, snap.ts ─► ParsedSystem
recording ─► helper (exists) + technique features (new) ─► arrange.ts + techniques.ts (new) ─► bars
```

- **New `ParseBackend` implementations** (`server/src/backends/`): `localVlm.ts` (Ollama/llama.cpp HTTP), `localReader.ts` (calls the ONNX model or a Python `tabpdfplay_read` helper like the transcribe one). `PARSER=local` picks it; `PARSER=auto` tries local and falls back to Claude for lines that fail checks. The cache key gains the backend name.
- **Keep the output contract.** Local readers emit the same compact beat strings (`shared/src/beat.ts`), so validation, snapping, the editor and exports need no changes.
- **Confidence per bar (Ed's requirement).** Every local reader returns a confidence per note and per bar (classifier probability, agreement between candidates, bar-length fit, snap distance). Bars below a threshold are outlined in amber in the page view, next to the existing red bar-length outline. The user can click or drag to select one or more bars (any bars, not only flagged ones) and choose **Send to Claude**. The server crops just those bars (with the line's string positions so `snap.ts` still works), asks the existing Claude backend, and replaces only those bars; the edit is stored like other bar edits so it survives re-reading. Claude's answers are cached and also saved as candidate training labels, which Ed can confirm in the review tool.
- **PDF text layer** lives in `web/src/ingest/loadFile.ts`: keep pdf.js text items with page coordinates alongside the bitmap, and send them with the crop.
- **Python stays the home for ML** (`server/transcribe` already uses uv, onnxruntime, torch). A second entry point (or the same package) serves the image model; Node only runs ONNX directly if the model is small (option A/B).
- **Techniques:** the helper adds per-note pitch contours (cents over time) to `Detection` (new optional fields, so old projects still load); a new `shared/src/transcribe/techniques.ts` turns them into the existing note flags (`h`, `s`, `b<n>`, `r`, vibrato, P.M.).
- **Licensing:** record each model's licence in THIRD_PARTY_NOTICES (already an open item for the Python helper). Avoid AGPL tools (Ultralytics YOLO, essentia.js).

## 4. Milestones

Effort assumes Claude Code doing most of the coding with Ed reviewing; "days" are working sessions.

| # | Milestone | Deliverable | Effort |
|---|---|---|---|
| 0 | **Measure first** | 20-30 golden lines across the 14 samples plus a few scans and PDFs (start from cached Claude answers, Ed corrects); `npm run eval:parse` scores any backend; recording test sets: Ed's GP files rendered to audio (clean and amp-simulated), one real classical and one real electric recording with known tab | 2-3 days, plus Ed's checking |
| 1 | **PDF text layer** | Exact frets and P.M. from text, rhythm from Bravura noteheads and vector beams where a notation staff exists; tested on the Fafner's Gold .gp5/PDF pair, then more exported pairs | 2-4 days |
| 2 | **Confidence + Send to Claude** | Confidence per bar in the parse result, amber outline, select bars, Send to Claude for just those bars, stored as bar edits, answers kept as labels. Works with the existing Claude reader first (Claude's own checks give the confidence), so it is useful straight away | 3-4 days |
| 3 | **Local VLM baseline** | `PARSER=local-vlm`: Qwen3-VL 8B via Ollama on the 7800 XT; scored on milestone 0's set | 1 day |
| 4 | **Synthetic data generator** | GP/MusicXML ─► alphaTab tab pages in several styles (fonts, spacing, with/without notation above), with screenshot and scan augmentation (skew, blur, noise, JPEG, paper texture, cursor colour) ─► crops + labels in beat-string form | 3-4 days |
| 5 | **Scan front end** | Deskew, binarise, learned line finder as fallback to `layout.ts`; tested on Ed's scanned magazines | 1 week |
| 6 | **Local tab reader v1** | Detector for digits, rhythm glyphs and marks + rule assembler; candidates + bar-length chooser; confidence feeds milestone 2; `PARSER=local` becomes the default | 2-3 weeks |
| 7 | **Techniques from recordings** | Pitch contours in the helper; rules for bends, releases, slides, vibrato, hammer-ons, pull-offs; palm mute from timbre; tested on GP-rendered audio, clean and amp-simulated | 1-2 weeks |
| 8 | **Electric guitar notes** | Measure Basic Pitch on EGDB (electric, DI and amp-rendered) and amp-simulated renders; if weak, try a newer guitar transcriber or fine-tune on that data | 1-2 weeks |
| 9 | **Better strings/frets** | Learned re-scorer trained on Ed's GP files (classical and electric fingerings differ) | 1 week, optional |
| 10 | **Stretch: fine-tuned reader** | LoRA-tuned small VLM (2B-4B, bf16 LoRA fits in 16 GB; 4-bit QLoRA support on ROCm is patchy) or image-to-sequence model, if milestone 6 stalls on scans or rhythm. Trained in WSL on the 7800 XT; rent a GPU only for an 8B model | 1-2 weeks |

Suggested order: 0, 1, 2 (each useful on its own), then 3 to see how far a local VLM gets, then 4, 5, 6. Recordings (7, 8) can run alongside.

## 5. Testing and accuracy

**Images**
- Per line: bars found, rhythm (duration per beat), pitch (string+fret per note), marks; same scorer as today, run on every backend.
- Sets: golden real lines (milestone 0), a held-out synthetic set, and the cached Claude answers as a weaker reference (agreement rate, flagged where Claude and local differ).
- Scored separately for screenshots, born-digital PDFs and scans, since they will differ a lot.
- Confidence is scored too: of the bars marked confident, how many are right (target ≥ 98%), and what share of bars gets flagged (target under 10% on screenshots). A good flag is what makes "Send to Claude" worth having.
- Targets for "local by default": pitch ≥ 99%, rhythm ≥ 97%, marks ≥ 90% on the golden set, and under 2 s a line on Ed's machine. Below that, local runs first and Claude is offered for flagged bars.
- Unit tests for the rule assembler on synthetic crops, like the arranger tests.

**Recordings**
- Keep the GuitarSet scripts (notes P/R/F, beats, frets), held out by player.
- Add EGDB (electric guitar, DI and amp-rendered) for notes on electric tones.
- Add the fingerstyle set: note F, string accuracy, and technique precision/recall against GP-rendered audio (techniques known exactly) and one real recording.
- Report every change as before/after numbers in design.md, as the project already does.

## 6. Open questions for Ed

Answered on 2026-12-09 (see section 0). Still open:

1. ~~Sample files~~ Answered: four files shared (see section 0); more scans welcome later, especially other magazines.
2. ~~GP files~~ Answered: hundreds of .gp5 files, including electric (distortion) material. Ed batch-exports with **TuxGuitar** (a different drawing style from Guitar Pro, which adds variety). Plan: one test export first to check its PDF has a text layer; then about 50 varied songs for building and testing the PDF reader; then all of them for training the image reader, split by song (about 80% train, 20% held out). PDFs keep the .gp5's file name so pairs stay matched. alphaTab renders add a third style.
3. ~~ROCm/PyTorch versions~~ Answered: WSL Ubuntu 24.04, ROCm 7.2.0, PyTorch 2.9.1+rocm7.2.1 (AMD build, installed in the system Python), GPU visible. The `train/` project reuses that install (a venv with `--system-site-packages`, torch not listed as a dependency) rather than downloading another PyTorch.

## Recommendation

Start with **milestone 0 (measurement), 1 (PDF text layer) and 2 (confidence and Send to Claude)**: about two weeks, no new ML, and each is useful on its own. Milestone 2 gives you the highlight-and-send workflow immediately with today's reader, and later local readers plug straight into it. Then run the **Qwen3-VL baseline** on your 7800 XT for a day. Since your sources include scanned magazines, the main build is likely the **synthetic-data reader with a scan front end** (milestones 4-6), using Claude only for the bars it flags. For recordings, start **technique detection with rules** and measure electric tones on EGDB alongside.

## References

- TART, technique-aware audio-to-tab transcription (2025): https://arxiv.org/abs/2510.02597
- Fretting-Transformer, MIDI to tablature (2025): https://arxiv.org/abs/2506.14223
- Qwen3-VL local setup (Ollama): https://registry.ollama.ai/library/qwen3-vl and https://unsloth.ai/docs/models/qwen3-vl-how-to-run-and-fine-tune
- Open OCR models overview (Hugging Face): https://huggingface.co/blog/ocr-open-models
- Guitar playing technique dataset (Data in Brief, 2024): https://pmc.ncbi.nlm.nih.gov/articles/PMC10698518/
- EGDB electric guitar dataset (Chen et al., 2022): https://arxiv.org/abs/2202.09907
- Electric guitar tone generalisation (2025): https://arxiv.org/abs/2504.07406
- AMD PyTorch on Windows 7.2 release notes (supported GPUs): https://www.amd.com/en/resources/support-articles/release-notes/RN-AMDGPU-WINDOWS-PYTORCH-7-2.html

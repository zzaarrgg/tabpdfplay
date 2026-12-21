# Notes and fingering from recordings: research and plan

Status: plan only, no code changed. Written 2026-12-21 with Ed's answers (section 0).
This expands milestones 7 (techniques) and 8 (electric guitar notes) of
`docs/note-identification-plan.md` and adds fingering for lead playing.

## 0. Decisions from Ed (2026-12-21)

| Question | Answer | What it changes |
|---|---|---|
| What recordings | Solo guitar: DI blues, rock or metal electric, or classical | Stem separation is optional, not a core step. Distortion and nylon both need test sets. A DI track is the best input and should be asked for when it exists |
| What playing | Lead and single-note lines, including double stops and Hendrix-style playing that mixes single notes and chords | Fingering is tuned for lines, with 2-3 note shapes allowed. Strummed rhythm parts stay on today's costs |
| Test audio | Can't promise the audio matches a GP file; can look for audio of a few named songs | Most measurement uses GP files rendered to audio (exact labels). A few real recordings check that renders aren't fooling us (song list in section 6) |
| Fingering goal | Most playable option, using 3-notes-per-string (3nps) and pentatonic boxes, and learning from the GP library how real music departs from the patterns | The cost model gains key, scale-shape and technique terms, and its weights are fitted on the 458 GP files |
| Hardware | Use the GPU; slow offline processing is fine | Training and heavy inference in WSL (ROCm 7.2, PyTorch 2.9.1), exported to ONNX for the app. Larger models and ensembles are acceptable |
| Licences | Personal use (2026-12-09 decision) | Non-commercial weights (CC BY-NC-SA) are acceptable; each is recorded |

## 1. Current state

```
file ─► ffmpeg (mono 22.05 kHz) ─► Basic Pitch (ONNX, 2022) ─► attack features (rise, phase)
                                └► beat_this (beats, bars)
      ─► TypeScript: repeats.ts (join notes heard twice) ─► likely.ts (drop unlikely notes)
      ─► grid/metre/arrange ─► fretting.ts (Viterbi over chord fingerings) ─► bars
```

`server/transcribe/tabpdfplay_transcribe/cli.py`, `shared/src/transcribe/`, measured by
`eval/guitarset/`. Figures (design.md, GuitarSet with players held out):

| Step | Result |
|---|---|
| Basic Pitch notes | precision 65.8%, recall 83.5% |
| + joining notes heard twice | 68.1% / 82.7% |
| + leaving out unlikely notes (boosted trees, 16 features) | 87.9% / 77.9%, F 0.826 (solo 0.898) |
| Strings and frets (`DEFAULT_COSTS`) | player's string for 64.6% of notes (69.5% on fitting data); 76.5% on a nylon fingerstyle piece |

What the review found:

1. **Everything is fitted on clean acoustic guitar.** GuitarSet is steel-string, mic'd and clean. Basic Pitch is a general model. The unlikely-notes model leans on loudness (its strongest feature), and distortion squashes loudness, so it will misjudge electric notes. None of it has been measured on DI or amp-distorted guitar.
2. **Bends, vibrato and slides break notes apart.** Basic Pitch is run with `multiple_pitch_bends=False` and its bends are thrown away (`_bends`). A bend comes out as two or three notes a semitone apart; the 1-2 semitone and overtone rules in `likely.ts` may then drop some of them. Lead playing is full of these.
3. **Fretting knows nothing about key, scale shapes or technique.** Costs are stretch, position, high frets, hand movement and string change (`fretting.ts`). There is no idea of "staying in a box", no rule that a hammer-on or slide stays on one string, and no evidence from the audio about which string was played. The 4-fret chord window fits chords; for lines, the useful unit is a phrase in one position.
4. **Device:** `cli.py` picks CoreML, CUDA or CPU. On Ed's PC Basic Pitch runs on the CPU (fine) and beat_this on the CPU. ROCm appears to PyTorch as `cuda` in WSL, so new PyTorch models run there with no special code.
5. Minor: `minimum_note_length=58 ms` and `onset_threshold=0.5` were set for GuitarSet; fast metal picking (16ths at 200 bpm = 75 ms) is close to that limit.

## 2. Identifying notes: the options

### 2a. Before the model: cleaning the audio

Ed's recordings are solo, so most of these are small, optional steps. Each one is kept only if it raises note F on the test sets (section 5). An important rule: the **attack features** (`rise`, `phase`) should always be measured on the unprocessed audio. Compression and denoising flatten exactly what they measure.

| Step | When it helps | Risk | Verdict |
|---|---|---|---|
| **Loudness normalisation** (to about -20 LUFS) | Every file: thresholds and the loudness features in `likely.ts` assume a level | None if only gain | Do it, cheap |
| **High-pass** at about 40 Hz and **hum notch** (50/60 Hz and harmonics, detected from the file) | Amp and pickup hum, desk rumble | A high-pass above 50 Hz cuts the low B (62 Hz) and drop A (55 Hz) of down-tuned metal; hum at 100-150 Hz sits on real notes (G2-D3) | Do it, with the cut-off below the tuning's lowest note and narrow notches only where hum is found |
| **Denoise** (spectral gating, or a speech/music denoiser such as DeepFilterNet) | Amp hiss on high-gain recordings, phone recordings | Removes quiet note tails and pick attack; denoisers trained on speech smear guitar | Try; expect a small gain only on hissy files |
| **Compression** | Evens out quiet notes so the model sees them (ghost notes, pull-offs) | Changes what loudness means; the trees then misjudge | Only for the model's input, as an experiment, with `likely.ts` refitted on the same chain |
| **EQ for the model** (e.g. tame 2-5 kHz fizz of high gain) | High-gain tones where fizz adds false high notes | Small; models fitted on several tones need it less | Try after fine-tuning, probably unnecessary then |
| **Stem separation** (AnyStemDeck) | A guitar solo over a backing track, YouTube lessons, a song where the guitar isn't isolated | Artefacts become false notes; bleed from bass gives low false notes | Optional step, off for solo recordings (see 2b) |

### 2b. Stem separation

AnyStemDeck (`D:\Git\Stem Separation\AnyStemDeck`) runs `htdemucs_6s` on the RX 7800 XT in WSL, and its config lets the checkpoint be swapped (`STEMDECK_DEMUCS_MODEL`). On MVSEP's guitar validation set, htdemucs 6-stem scores about 5.2 dB SDR on guitar while BS-RoFormer guitar models score about 7-9 dB [S1]. For transcription, 5 dB leaves audible bleed, so if separation is used, a RoFormer guitar model is the better choice.

For Ed's solo recordings separation is not needed. It becomes useful for "transcribe the solo from this song". The GP library gives a clean way to measure it: render a song's guitar track alone and the whole song (bass, drums, other guitars) from the same GP file, separate the mix, transcribe both, and compare against the GP notes. That shows exactly how many notes separation costs. Plan it as a later milestone (M9).

### 2c. The note model

| Model | What it is | Figures reported | Code / weights | Fit for Ed's audio |
|---|---|---|---|---|
| **Basic Pitch** (today) | Small general CNN, 2022 | GuitarSet (ours): P 65.8 / R 83.5 before clean-up | Apache-2.0 | Clean guitar fine; no electric training; no string |
| **guitab** (Morotti) | Harmonic CQT, CNN + time transformer, fret and onset heads per string, 6.2M params; outputs .gp5 | GuitarSet string+fret F1 0.838, pitch F1 0.861; GAPS pitch F1 0.830; EGDB clean DI string+fret 0.721 (pitch 0.849), through amps 0.652 (0.788) [S2] | Code MIT, weights CC BY-NC-SA 4.0 | Best open candidate today: gives **string and fret from the audio**, covers classical through GAPS. Heavy distortion untested |
| **TART** (2025-26) | Four stages: high-res CRNN audio to MIDI, technique classifier (9 classes incl. bend, slide, vibrato, hammer/pull, harmonic, palm mute), T5 string/fret model using audio tokens, MusicXML | Zero-shot note F (±50 ms): GuitarSet 87.4, EGDB 79.0; end-to-end tab F1 56.0 / 55.2; technique macro F1 95.9 on its own test split [S3] | Release not confirmed | Closest to what we want (techniques + tab). Check for code; the architecture is a template even without it |
| **High-res guitar transcription** (Riley et al.) | Kong's piano model fine-tuned on guitar | Onset F: GuitarSet zero-shot 87.3, supervised 89.7 [S4] | Weights not released | Shows the high-res piano architecture transfers well; trainable ourselves |
| **Tone-informed Transformer / EGDB-PG** | hFT-Transformer with a tone embedding; EGDB DI re-rendered through 256 amp presets | Note onset F1 84.0 low gain, 81.6 crunch, 78.9 high gain (from 54.6 at high gain without the method) [S5] | **Dataset public**; model unclear | The dataset is what matters: it is the training and test set for distortion |
| **YourMT3+ / MuScriptor** | General multi-instrument transformers | No guitar-specific figures found; MuScriptor onset F1 53.2 overall [S6] | MuScriptor CC BY-NC | Not guitar-specific; skip unless the guitar models fail |

Training data available, all usable for personal work:

- **GuitarSet** (have it): 3 h, clean acoustic, string+fret.
- **GAPS**: classical guitar, aligned scores [S7].
- **EGDB** and **EGDB-PG**: electric DI and amp renders, 240 tabs [S5][S8].
- **SynthTab**: about 13,000 h rendered from DadaGP tabs with 23 timbres; pre-training on it improved cross-dataset results [S9].
- **Ed's 458 GP files**: 872 six-string tracks, 1.31M notes with exact string, fret and technique (14,415 bends, 9,764 vibrato, 25,987 hammer/pull, 18,115 slides, 136,548 palm-muted notes). Rendered to audio and run through amp models, these are **the best electric training and test data we can get**, because they are Ed's genres (blues, classic rock, metal) and their labels include techniques. Renders: alphaTab's soundfont through fluidsynth (already used for the Forcione check), then amp models (Neural Amp Modeler captures, MIT; or Spotify's pedalboard, GPLv3, fine for scripts that are never shipped), with random gain, cab IRs, DI kept alongside.

**Recommendation:**
1. Keep Basic Pitch as the baseline and add **guitab as a second backend** behind the same JSON (it also brings per-note string probabilities, which feed fingering, section 3e).
2. **Fine-tune guitab** (or train a TART-style high-res CRNN if guitab's architecture limits us) on GuitarSet + GAPS + EGDB-PG + amp-rendered GP library, with SynthTab for pre-training if time allows. In WSL on ROCm, export to ONNX, run in the app with onnxruntime. Hold out by song and by player.
3. **Refit `likely.ts` and the repeat model** on the same mix of clean and distorted audio. They are cheap to refit and today's trees know only GuitarSet.
4. For DI recordings: transcribe the **DI**, and keep the amp version for playback. When Ed has both, this is the single biggest gain.

### 2d. Pitch contours, for techniques and for whole notes

Lead lines are mostly one note at a time, which makes an accurate f0 tracker usable:

- **f0 tracker** on segments where one note sounds (most of a lead line): torchcrepe (MIT) or PESTO (small, self-supervised; licence to check), at 10 ms hops, with cents resolution. For double stops and chords, follow each note's own harmonic in the CQT the helper already computes, or use Basic Pitch's per-note bends (`multiple_pitch_bends=True`).
- **Join fragments into one note** where the pitch moves continuously with no new attack: this fixes bends heard as two or three notes (finding 2 above) before `likely.ts` sees them.
- **Label** from the contour plus the attack features we already measure:
  - bend: starts at a fret pitch, rises 80-300 cents and holds; release: comes back down; pre-bend: starts high, falls
  - vibrato: periodic 4-8 Hz, 20-100 cents (bar vibrato goes below the note too)
  - slide: steps through semitones in under about 150 ms with no new attack
  - hammer-on / pull-off: new pitch, weak attack (`rise` low), no broadband click
  - palm mute: short decay and dull spectrum (timbre feature, needs a small classifier)
  - harmonic: pure upper partials, little fundamental
- Rules first, measured on GP renders, where every technique is labelled. Then a small per-note classifier (TART's is 160K params) trained on GP renders + EGDB-PG if rules stall. Techniques feed fingering (3d): they say which notes must share a string.

### 2e. DI, distorted and classical

| | Main problems | Plan |
|---|---|---|
| **DI electric** | Clean, but very even dynamics, long sustain, string noise | Close to GuitarSet; fine-tuning on EGDB DI + GP renders fixes most of it |
| **Amp-distorted** | Compression flattens loudness, intermodulation adds false low notes and difference tones under power chords and double stops, fizz adds false high notes, sustain blurs note ends | Train on amp renders; refit `likely.ts` with features that don't depend on loudness; give the model the tone (EGDB-PG shows this helps); prefer the DI when present |
| **Classical (nylon)** | Soft attacks, ringing open strings, many voices | GAPS for training and testing; Basic Pitch already did well on the nylon render (P 98.4 / R 95.6 after clean-up). Fingering for classical stays mostly on today's costs (open strings and low positions) |

## 3. Fingering: the most playable option

### 3a. What we know

- Playability as a shortest-path problem (Viterbi over candidate fingerings, transition costs) is the classic approach; its weakness is hand-written costs that don't match players [S10].
- Learned models now beat hand-written costs and commercial tools: Fretting-Transformer (T5, MIDI to tab, trained on DadaGP, GuitarToday and Leduc) beats A* and Guitar Pro's own choice; MIDI-to-Tab (masked LM) is preferred by guitarists over commercial tabs [S10][S11]. Both need rule-based clean-up for impossible pitches, and the first handled only standard tuning at first.
- TART's string/fret stage also listens to the audio, which matters: the same pitch sounds different on different strings (a fret 7 on the A string is darker than open E). guitab's string+fret F1 of 0.838 on GuitarSet is well above our 64.6% string accuracy (different metrics, but a large gap).

### 3b. Key and tonal centre

- Estimate per section (every 4-8 bars, smoothed) from the notes heard: duration- and loudness-weighted pitch-class profile matched against key profiles (Krumhansl-Schmuckler / Temperley), plus scale templates: major and minor pentatonic, blues, natural minor, major, Dorian, Mixolydian, harmonic minor.
- Blues and rock often use the minor pentatonic over a major key, so what fingering needs is the **tonic and the scale actually used by the line**, not the key signature. Choose the scale with the best fit at the lowest complexity.
- Tested on the GP library (GP5 key signatures are often missing, so check against the scale fit of the true notes) and on GuitarSet's annotated keys.

### 3c. Scale shapes as candidate "positions"

For the tonic, scale and tuning, precompute every position on the neck:
- the **5 pentatonic boxes** (2 notes per string), plus the common extensions (the "B.B. King box", the "Albert King box", the extension up a whole step on strings 1-2),
- the **7 three-notes-per-string shapes**,
- and the **CAGED chord shapes** of the section's chords, for Hendrix-style chord embellishment and double stops.

Each shape is a set of string/fret positions. A **hidden state** of the fingering model becomes (shape or free position, hand fret) and notes are emitted from it.

### 3d. The cost model (HMM / Viterbi, extends `fretting.ts`)

Transition and emission costs, per note or small chord:

| Term | Meaning |
|---|---|
| In shape | Note inside the current box or 3nps shape: cheap. Outside but reachable by a 1-fret stretch: small cost. Outside: larger |
| Shape change | Changing box costs; less if done by a slide, a legato move along one string, an open string, or after a rest |
| Technique constraints | Hammer-on, pull-off, slide, bend release and vibrato **stay on one string** (hard constraint); bends are fretted and usually on strings 1-3 (soft); a slide's notes share a string |
| Speed | Fast runs (16ths and faster) favour 3nps and fewer position shifts; slow phrases allow 2nps boxes and big shifts |
| Double stops | Two notes on adjacent strings, same fret or one fret apart (or the 4th/6th shapes): cheap. Hendrix-style: notes inside the current chord shape are cheap |
| Audio evidence | The note model's per-string probability (guitab or the fine-tuned model) as an emission cost |
| Existing terms | Stretch, height, frets above 12, hand movement, repeated pitch on a new string |

This stays in TypeScript, runs in milliseconds, and works for any tuning (shapes are built from the tuning).

### 3e. Learning from the GP library

The 458 files are the training data for the cost model:

1. **Mining script** (`scripts/mine-fingering.py`, WSL, output to `scripts/out/`): for each 6-string track, find lead-like passages (mostly single notes or 2-note shapes, density, high register), estimate tonic and scale per section, and record for every note: which box or 3nps shape it falls in, distance outside it, how shifts happen (slide, legato, open string, rest, jump), notes per string in runs, bend strings and frets, open-string use, double-stop shapes. This answers "how does real music depart from the patterns" with numbers (e.g. how often a blues solo leaves box 1, and by which moves).
2. **Fit the weights** of 3d by structured learning (Viterbi + perceptron or CRF-style updates) so the GP fingering is the cheapest path. Interpretable weights, same TypeScript runtime.
3. **Only if that plateaus: a learned re-scorer.** A small transformer trained on the library (1.31M notes is enough for a model of Fretting-Transformer's size) re-ranks the top 20-30 Viterbi paths. ONNX, in the helper. Today's Viterbi still guarantees every path is playable.

Caveats: GP files are other people's transcriptions, not the original player's hands; songs are split by a hash of the name (as in design.md) so tuning never sees the test songs; genre balance is skewed to metal, so weight blues and classic rock files up for lead.

### 3f. Measuring fingering

- **String accuracy** and **tab F1** against the GP fingering on held-out songs, on true notes (fingering alone) and on detected notes (end to end).
- **Playability**: mean hand movement per second, stretches above 4 frets, impossible positions (should be zero).
- GuitarSet (player held out) and the Forcione piece, so lead tuning doesn't make chords or classical worse.

## 4. Milestones

| # | Milestone | Deliverable | Effort |
|---|---|---|---|
| A0 | **Measure first** | `scripts/eval-audio.py`: scores any backend on GuitarSet, GAPS, EGDB, EGDB-PG and GP renders (note F at ±50 ms, onset+offset F, tab F1, technique P/R), chunked, summaries to `scripts/out/`. `scripts/render-gp.py`: GP track to DI and amp audio with exact labels (WSL, GPU-free) | 4-5 days |
| A1 | **Audio front end** | Normalise, high-pass and hum notch, optional denoise in the helper; attack features keep the raw audio; each step on only if A0 shows a gain | 2-3 days |
| A2 | **Second note backend** | guitab (ONNX) behind the same JSON, with per-note string probabilities; `TRANSCRIBE_MODEL=basic-pitch|guitab`; A0 comparison by style | 3-4 days |
| A3 | **Pitch contours and techniques** | f0 tracking, joining bend fragments, rules for bend, release, vibrato, slide, hammer/pull, harmonic, palm mute; written into the GP score | 1-1.5 weeks |
| A4 | **Fine-tuned guitar model** | Training in WSL on GuitarSet + GAPS + EGDB-PG + amp-rendered GP library (+ SynthTab pre-training); ONNX in the app; `likely.ts` and repeats refitted | 2-3 weeks |
| F1 | **Key and scale** | Per-section tonic and scale from notes; tested on GP library and GuitarSet | 2 days |
| F2 | **Library mining** | `scripts/mine-fingering.py` and a short report of how real solos use and leave the shapes | 2-3 days |
| F3 | **Lead-aware fretting** | Shape states, technique constraints, speed and double-stop terms, audio string evidence in `fretting.ts`; weights fitted on the library | 1-1.5 weeks |
| F4 | **Stretch: learned re-scorer** | Transformer re-ranking top Viterbi paths, if F3 plateaus | 1-2 weeks |
| A5 | **Stretch: separation** | AnyStemDeck with a RoFormer guitar model as an optional step; measured with full-mix GP renders | 3-4 days |
| A6 | **Slow recordings** | A "recorded at X% speed" choice when adding a recording (section 6a). The helper is unchanged; the arranger divides note and beat times by the speed so the tab is written at full tempo; playback uses the existing pitch-kept speed control so the slow take plays at full speed or as recorded | 1-2 days |

Order: A0 first (everything depends on it). Then F1, F2, F3 (cheap, independent of new models, and visible right away in the tabs) alongside A1 and A2. Then A3, then A4, which is the longest and benefits from everything before it. A6 is small and goes in before Ed's slow recordings are used. A5 and F4 only if needed.

## 5. Testing

- **Sets:** GuitarSet (clean acoustic, players held out); GAPS test split (classical); EGDB DI and EGDB-PG low gain / crunch / high gain; GP renders of held-out songs, DI and three amp tones; a few real recordings of GP songs (section 6), aligned by hand once.
- **Note metrics:** mir_eval note F (onset ±50 ms, pitch ±50 cents), with and without offsets, before and after `repeats.ts` and `likely.ts`; reported by style and tone.
- **Technique metrics:** precision and recall per technique against GP labels; bends also by amount (half, full).
- **Fingering metrics:** section 3f.
- **Rules:** tune on train songs and the dev split only; run the held-out split once per milestone; never tune on the real recordings.
- **Unit tests:** contour rules on synthetic f0 curves; shape generation for standard, drop and down tunings; technique constraints always respected; existing `arrange.test.ts` and `fretting` tests unchanged.

## 6. Audio that would help most

From Ed's GP library, so each has exact labels. Best is **a DI take of Ed playing a 30-60 s excerpt of each** (exactly matches the GP part, and gives DI and amp versions). Otherwise the isolated guitar from an official multitrack, or the original record for a solo where the guitar is loud.

### 6a. Recording slowly (Ed, 2026-12-21)

Ed can record passages slower than the original and the app brings them up to speed. Not by time-stretching the audio (that smears attacks and adds artefacts the note model would hear), but by **dividing the detected note and beat times by the speed** (milestone A6). Slow playing also gives cleaner note starts and less overlap. Limits: keep to 60% or faster (much slower and notes decay unnaturally long between attacks); play to a click at the stated tempo so the speed is exact; record DI where possible, WAV, one take per passage, named like `Texas Flood bars 63-102 70%.wav`.

### 6b. Passages to record

Chosen by `scripts/pick-test-passages.py` (2026-12-21) from each song's lead track: runs of whole bars that last 30-60 s at the slow tempo, scored for variety of techniques and position changes and against fast notes. Bar numbers are the GP file's; tempos are the GP tempo at the passage. The first passage of each song is the main one; the second is optional. Speed is 70%, or 60% for the three hardest songs.

| Song (GP track, time) | Speed | Passage (bars) | Click | Length | What it tests |
|---|---|---|---|---|---|
| SRV - Texas Flood (Lead, 3/4) | 70% | **63-102** (GP 182 bpm) | 127 bpm | 59 s | Slow blues phrasing: 12 bends, 18 vibrato, 14 hammer-ons/pull-offs, double stops |
| | 70% | 270-309 (GP 168) | 118 bpm | 59 s | 23 bends, slides, double stops and chords, 7 position shifts (frets 2-14) |
| Gary Moore - Still Got The Blues (Lead) | 70% | **21-30** (GP 82) | 57 bpm | 59 s | Easiest: slow melodic lead, bends, vibrato, slides |
| | 70% | 70-78 (GP 84) | 59 bpm | 54 s | 30 bends, 19 hammer-ons/pull-offs, 5 shifts up to fret 20 |
| Pink Floyd - Comfortably Numb (Lead, 4/4) | 70% | **36-46** (GP 63) | 44 bpm (or 88 in eighths) | 60 s | First solo: slides, bends, vibrato, 4 position shifts |
| | 70% | 83-93 (GP 63) | 44 bpm | 59 s | Outro solo: bends, vibrato, legato, double stops |
| Metallica - Nothing Else Matters (Lead, 6/4) | 70% | **3-19** (GP 143) | 100 bpm | 57 s | Clean intro: open-string arpeggios, hammer-ons, double stops |
| | 70% | 116-132 (GP 143) | 100 bpm | 60 s | Solo: bends, chords mixed with lead, 4 shifts |
| SRV - Pride and Joy (Lead, 4/4) | 60% | **60-77** (GP 125) | 75 bpm | 57 s | Hendrix-style mix: 44 double stops, 23 chords, bends, slides |
| | 60% | 41-58 (GP 129) | 77 bpm | 57 s | Chord-heavy rhythm with fills: 61 chords, slides |
| Iron Maiden - The Trooper (Combo, 4/4) | 60% | **86-109** (GP 162) | 97 bpm | 59 s | Distorted lead: 26 bends, 62 hammer-ons/pull-offs, 6 shifts up to fret 20 |
| | 60% | 116-139 (GP 164) | 98 bpm | 59 s | Fast legato (65), double stops and power chords |
| Joe Satriani - Satch Boogie (Combo, 4/4) | 60% | **12-43** (GP 217) | 130 bpm | 58 s | Legato (37), slides (18), bends, double stops |
| | 60% | 58-89 (GP 217) | 130 bpm | 59 s | Hardest: 10 position shifts, 36 double stops, frets 2-20 |

Suggested order, easiest first: Still Got The Blues 21-30, Comfortably Numb 36-46, Nothing Else Matters 3-19, Texas Flood 63-102, then the rest as far as is comfortable. Even three or four of these are useful. A passage can be shortened to 30 s (fewer bars) if a section is too hard; the bar range just needs to be in the file name.

No Hendrix or classical pieces are in the library. For Hendrix, a GP file of "Little Wing" or "The Wind Cries Mary" with a recording would be the ideal test. For classical, GAPS covers testing, and the Forcione recording stays as the real check.

## 7. Open questions for Ed

1. Do you have DI tracks for any of your own recordings, and would recording short DI excerpts of the songs above be practical?
2. Is a 1-2 minute wait per minute of audio acceptable for the fine-tuned model (offline, GPU)?
3. Should the app show the detected key and scale shape, and let you lock it (e.g. "A minor pentatonic, box 1") before fingering?

## Recommendation

Start with **A0 (measurement with GP renders)**, then **F1-F3 (key, library mining, lead-aware fretting)**: about three weeks, mostly no new models, and the tabs become more playable straight away. In parallel, **A2 (guitab as a second backend)** shows quickly how much a guitar-specific model gains over Basic Pitch, including on distortion. Then techniques (A3) and the fine-tuned electric model (A4).

## References

- [S1] MVSEP guitar model comparison: https://mvsep.com/algorithms/17
- [S2] guitab: https://github.com/DanieleMorotti/guitab, https://huggingface.co/danmor/guitab
- [S3] TART, technique-aware audio-to-tablature: https://arxiv.org/abs/2609.11904 (earlier version https://arxiv.org/abs/2510.02597)
- [S4] Riley et al., High Resolution Guitar Transcription via Domain Adaptation: https://arxiv.org/abs/2402.15258
- [S5] Towards Generalizability to Tone and Content Variations in Amplifier-Rendered Electric Guitar (EGDB-PG): https://arxiv.org/abs/2504.07406
- [S6] MuScriptor: https://huggingface.co/papers/2607.08168; YourMT3+: https://arxiv.org/abs/2407.04822
- [S7] GAPS classical guitar dataset: https://arxiv.org/abs/2408.08653
- [S8] EGDB: https://arxiv.org/abs/2202.09907
- [S9] SynthTab: https://arxiv.org/abs/2309.09085
- [S10] Fretting-Transformer: https://arxiv.org/abs/2506.14223
- [S11] MIDI-to-Tab, masked language modelling: https://arxiv.org/abs/2408.05024

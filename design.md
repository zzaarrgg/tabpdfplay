# TabPdfPlay — design

What we decided while building the app and why: the choices made, the alternatives we
rejected, and the known limits. How to install and use the app is in the
[readme](readme.md).

# Design decisions

## Overview

A React single-page app plays guitar tab from screenshots, PDFs and Guitar Pro / MusicXML
files. It runs on your own computer.

```
tabpdfplay/
  shared/   pure TypeScript used by both sides: score model, beat notation, rhythm checks,
            layout detection, upscaling, string snapping, reading PDFs' text layer,
            arranging transcribed notes into bars
  server/   Node + Fastify: POST /api/parse sends a cropped line of tab to Claude;
            POST /api/transcribe runs the Python helper in server/transcribe
  web/      Vite + React: loading, display, playback, cursor, editor, export, projects
  eval/     measuring transcription against GuitarSet (downloaded on demand)
  scripts/  build-time helpers: copying alphaTab's assets, generating licence notices
  samples/  example screenshots and golden/ hand-checked transcriptions (not published:
            they are of copyrighted tab; the tests that need them skip without them)
```

`npm run dev` starts both (web on 5173). `npm run build` then `npm start` serves the
production build (web on 4173). Either way the web app proxies `/api` to the server on
port 8787.

The pipeline for an image (or a PDF without readable text) is:

1. Load the image or PDF.
2. Detect the staff lines and bar lines.
3. Crop each line of tab and enlarge it 2×.
4. Claude reads the crop.
5. Validate the result and snap notes to the right strings.
6. Build the score, then play it with alphaTab, drawing the cursor on the original image.

## Reading the tab

### Claude reads the notes; code finds the layout
- **Decision:** a hybrid. Plain pixel code finds the staff lines, bar lines and the box
  around each line of tab (`shared/src/layout.ts`). Claude reads only what is inside one
  line at a time.
- **Why:** the layout of this Songsterr-style tab is clean and regular, so pixel detection
  is exact, free and repeatable. Reading digits, beams, tuplets, slurs and effects is where
  a vision model earns its cost. Exact bar positions also give the cursor and the
  bar-range export precise coordinates.
- **Rejected:**
  - Full computer vision plus OCR: too fragile with ties, tuplets and overlapping marks.
  - Sending the whole page to Claude: no exact positions, and larger and slower requests.

### Layout detection details
- A line of tab is **6 evenly spaced, thin, long horizontal lines**. Beams are rejected
  because they are thick.
- A dashed "let ring" line just above the staff can look like a seventh line. When two
  overlapping groups of six both qualify, the one with more even spacing wins.
- Digits are drawn on white boxes, which knock holes in the staff lines. So the
  line-coverage check is only a loose filter (≥ 50%), not a strict one.
- **Bar lines** are vertical runs covering ≥ 95% of the staff height. Double and final bar
  lines merge into one.
- **Coloured pixels are ignored.** One sample screenshot contains a red playback cursor
  that would otherwise count as a bar line.
- The box around each line grows until it meets a blank band about 2 string-spacings tall.
  That takes in the bar numbers, tempo, chord names, P.M. and let-ring marks above, and
  the rhythm row below.
- Tested against 14 sample screenshots, plus a 2× upscaled copy to stand in for PDFs.
- **Since then** the notes inside each line can also be read on this machine, with no
  Claude call (`PARSER=local`, below). Claude stays the default and the checker for
  doubtful bars.

### Which Claude: the CLI on the user's subscription by default
- **Decision:** the server runs `claude -p` (Claude Code in headless mode) by default, using
  the user's Claude subscription login. `PARSER=api` with `ANTHROPIC_API_KEY` switches to the
  Claude API instead. Both live behind one `ParseBackend` interface
  (`server/src/backends/`).
- **Why:** a Claude subscription doesn't include API credit, and this is a personal tool.
  The CLI gives the same model and structured output at no extra cost.
- **Trimmed CLI call.** We measured that the untrimmed CLI added about 30k tokens of
  Claude Code's own context to every call. These flags remove it:
  - `--system-prompt` replaces Claude Code's built-in instructions with ours.
  - `--tools ""`, `--strict-mcp-config`, `--setting-sources ""` and
    `--disable-slash-commands` load no tools, MCP servers, settings or skills.
  - `--no-session-persistence` leaves no saved session behind.
  - `--input-format stream-json` sends the image inline instead of through a file-read
    tool call.

  This cut the API-equivalent cost from about $0.32 to $0.10 per line and removed one
  round trip. `--bare` is avoided because it only accepts an API key.
- **One call per line of tab, 3 at a time** (`PARSE_CONCURRENCY`). CLI startup measured
  under 0.5 s; nearly all the time is the model generating output. Batching several images
  into one call wouldn't save time and would lose the parallelism. A long-lived
  stream-json session would grow its context, and so its cost, with every image.
- **Model:** Opus (`opus` for the CLI, `claude-opus-5-5` for the API). The API backend uses
  adaptive thinking at effort `high`, server-side refusal fallbacks, and a cached system
  prompt.

### Compact output format
- **Decision:** Claude returns JSON bars whose beats are short strings, not nested JSON
  (`shared/src/beat.ts`):

  ```
  "<x> <duration>[.][.][tN[:M]] [PM] [LR] (R | <string>:<fret|x>[t h s i o b<n> r]…)"
  e.g. "0.15 8 LR 1:12h 2:11 3:10 4:0"
  ```

  - **x** is the beat's position across the bar (0–1).
  - **Note flags:** `t` tie, `h` hammer-on/pull-off, `s` slide to next, `i`/`o` slide
    in/out, `b<n>` bend by n semitones, `r` release.
- **Why:** writing out the answer is the slow part, and verbose JSON (every note repeating
  nine fields) was most of the output. The compact form roughly halved the time and cost
  and is easy to check strictly.
- The model's x positions place the cursor on each note.

### The prompt (`server/src/prompt.ts`)
- It describes this tab dialect explicitly: which line is string 1, how beams, dots and
  tuplet brackets map to durations, ties against slurs, slides, and so on.
- **Lessons from tests that are now in the prompt:**
  - A **curved** arrow with a label ("full", "½") is a bend. A **straight** vertical arrow
    beside a chord is a strum direction and is ignored.
  - One arc over a run of notes means every note under it except the last is legato.
- `PROMPT_VERSION` is part of the cache key. Bump it when the prompt or format changes.

### Validation and one retry
- Every answer is checked against a Zod schema and the beat-string parser. The bar count
  must match layout detection. Each bar's note lengths must fill its time signature, where
  that is known within the line.
- If anything fails, the server makes **one** retry, telling Claude what was wrong and
  showing its previous answer. It keeps whichever answer has fewer problems.
- The browser re-checks bar lengths across lines once everything is assembled. It carries
  time signatures forward, defaulting to 4/4, and **outlines** bars that don't add up in
  red.

### Crops are enlarged 2×
- **Decision:** crops are enlarged by a whole-number factor with nearest-neighbour
  scaling, aiming for about 27 px between string lines. That means 2× for screenshots and
  1× for PDFs, which are already rendered at 2×. Width is capped at 2000 px
  (`shared/src/scale.ts`).
- **Why:** at screenshot size the beams are 1–2 px thick, and Claude miscounted them in
  dense groups. In one case it read 16ths as 32nds and then made matching errors so the
  bar still added up. At 2× the rhythm was 100% right on the golden lines, and calls were
  faster.
- **Rejected:** fitting to 1568 px with smooth scaling. It scored the same in the end, but
  needed more fixes and a retry, and was slower and dearer in our one run.

### Snapping notes to the string that's printed (`shared/src/snap.ts`)
- **Problem:** at 2×, Claude sometimes put a note one string off.
- **Decision:** after every parse, look for the fret number's dark pixels on the claimed
  string. If the digits are on the line directly above or below instead, and that string
  is free in the beat, move the note there.
- A **tie with no printed digit** follows the note it continues.
- Glyphs taller than a fret digit are ignored: time signatures, the T-A-B clef, arrow
  shafts. This came from one answer that measured x from the red cursor and landed on the
  clef.
- Snapping runs **after** the cache, so improvements also apply to answers cached earlier.
- **Result:** rhythm 100%, pitch 100%, playing marks 97% on the three golden lines. The
  remaining misses are ambiguous let-ring starts.

### Caching
- Answers are cached on disk in `server/.cache/parse/`, keyed by the SHA-256 of the
  crop's bytes, the bar count and `PROMPT_VERSION`. Opening the same image again costs
  nothing.

### Measuring accuracy
- `samples/golden/*.json` holds hand-checked lines in the compact format, each naming
  its screenshot in `samples/` and which line of it (`image`, `system`).
  `npm run eval:parse [--fresh] [name]` scores bars, rhythm, pitch and marks. The three
  golden lines and their screenshot aren't published (copyrighted tab).
- `scripts/degrade-golden.py` makes low-res and scan-like copies of the golden strips;
  `--golden golden-<style>` scores a reader on them.
- **Lessons:**
  - Hand transcriptions can be wrong too. Bar 4 turned out to be on the B string, which a
    4× zoom confirmed.
  - Bar 6's rhythm is recorded as uncertain in its golden file.

### PDFs with a text layer (`shared/src/pdf/`, `web/src/ingest/pdfText.ts`)
- PDFs exported from notation programs keep fret numbers as text with exact positions,
  and staves, bar lines, noteheads, stems and beams as vector paths. These are read with
  no Claude call: `extract.ts` pulls text, straight lines and shape boxes out of each
  pdf.js page; `readTab.ts` finds staves (a 5-line notation staff paired with the tab
  staff below), bar lines, fret numbers (TuxGuitar paints a white box behind each, which
  gives exact positions), and rhythm from the notation staff: heads (filled, outlined, or
  an x for dead notes), stems, beams counted per level at each stem, flags, dots, tuplet
  numbers with brackets, rest glyphs by size, time signature digits by outline
  fingerprint. Heads with no fret number under them are notes tied from the beat before.
  Marks: P.M. text per beat, hammer-on arcs, slide lines, bend amounts over arrows. A
  small head on a stem with a stroke through it is a grace note (the magazine scan cleaner
  draws these; TuxGuitar prints no fret for one, so nothing is read there).
- In the app, adding a PDF tries this first; if it finds 6-string tab with notes, the
  lines are marked read ("PDF text"), and a PDF that prints several tracks asks which
  one (bass staves are skipped). Otherwise the PDF goes the image route as before.
  Projects store the track as `pdfTrack`; PDFs in older projects keep the image route so
  their saved results still line up.
- Tuned on TuxGuitar exports only. Guitar Pro's own PDF export (Bravura glyphs) and
  others are untested.
- **Measuring:** `npm run eval:pdf -- --gp <folder of .gp5> --pdf <folder of PDFs>`
  scores each PDF against the .gp5 it was exported from (bars matched by number, beats
  aligned by notes; techniques as precision/recall). Songs are split by a hash of the name:
  about 1 in 5 is held out and was run twice, each time after tuning on the rest. `--offset/--limit`
  and `--json` with `--merge` run it in parts; `--confusion` lists rhythm mistakes.
- **Result (2026-12-09, hammer-ons and bends from tied notes added 2026-12-16; 458 TuxGuitar PDFs of a private collection of .gp5 files, 6-string tracks only):**

  | | Training (347 songs, 658 tracks) | Held out (95 songs, 182 tracks) |
  |---|---|---|
  | Bars found | 99.9% | 99.9% |
  | Notes right (string and fret) | 99.7% | 99.8% |
  | Beats with all notes right | 99.0% | 99.2% |
  | Rhythm right | 97.1% | 97.9% |
  | Bars entirely right | 84.1% | 86.4% |
  | Tempo marks / time signatures | 98.2% / 98.9% | 98.2% / 99.5% |
  | Dead notes (precision / recall) | 100 / 99.9% | 100 / 99.9% |
  | Ties | 99.6 / 97.3% | 99.7 / 97.6% |
  | Hammer-on / pull-off | 97.0 / 99.1% | 97.3 / 99.9% |
  | Slides | 94.3 / 77.9% | 94.0 / 84.0% |
  | Bends (amount right when found) | 93.8 / 80.2% (99.0%) | 96.6 / 84.3% (99.0%) |
  | Palm mute | 99.9 / 99.6% | 100 / 99.5% |

  16 of the 458 .gp5 files can't be opened by alphaTab (so not by the app either) and
  are left out. Let ring, vibrato and harmonics are not scored: the files have no let
  ring and the app's model has no vibrato or harmonics.
- **Known misses:** triplets drawn with no "3" (TuxGuitar leaves it off some unbeamed
  groups) are read as straight notes, the largest rhythm error; bend releases and slides
  that start on a tied note are often missed; a dead note with a slide is printed with
  its fret, not an x.

### The local reader (`PARSER=local`, `shared/src/read/`)
- **Decision:** a pixel reader with no login and no network, for Guitar Pro-style tab
  (frets on the strings, rhythm as stems under the staff). It returns the same compact
  format as Claude, so validation, snapping and the rest are shared.
- Frets are dark shapes centred on a string, read by a small neural network that runs in
  plain TypeScript (`digitNet.ts`, 96,000 weights in `digitWeights.ts`). It was trained on
  digits of scanned magazines and drawn ones, made worse at random, by
  `scripts/train-image-digits.py` (PyTorch in WSL). Other numbers are still matched
  against templates. Rhythm comes from the stems, flags and beams under the staff; tuplets from a
  3 or 6 in a bracket; grace notes from a short stem with a stroke through it; rests,
  ties, hammer-on arcs, slides, time signature, tempo and bar numbers are read too.
- Every reading has a score; the weakest in a bar is the bar's **confidence**. Bars under
  0.7 are outlined in amber with **Ask Claude** and **Accept** buttons, and a dropdown
  does all of them at once. Ask Claude re-reads only those bars, with `VERIFY_PARSER`
  (default `claude-cli`). The PARSER backend does the checking when it is a Claude one.
- **Scans:** a page on which no tab is found is cleaned and tried again (`findTab` in
  `cleanScan.ts`): paper evened out to white, page turned straight, string and bar lines
  drawn again in light grey. The app then shows the cleaned page.
- Result on Breaking the Law (provisional golden set), bars / rhythm / frets / marks: clean
  100 / 100 / 100 / 97%, low-res (91 ppi) 96 / 97 / 98 / 96%, scan-like 100 / 100 / 99 / 97%.
  This song was used for tuning. Held-out results: `docs/low-res-and-scans.md`.
- `PARSER=local-vlm` (experimental) asks a vision-language model through Ollama
  (`OLLAMA_URL`, `VLM_MODEL`, default Qwen3-VL 8B) instead; it is still being measured.

### Magazine scans (`scripts/clean-tab-scans.py`)
- Scanned magazines are too uneven for the local reader, so a separate script retouches
  them first: it straightens the page, reads rhythm from the notation staff (with
  triplets and grace notes), sets frets it is sure of in clean type with a small digit
  network, redraws hammer-ons and pull-offs as arcs, and draws Guitar Pro-style rhythm
  under the tab. The cleaned PDF is then added to the app as usual.
- How it works, its helper scripts and results on 11 songs: `docs/magazine-scan-cleaner.md`.

## Score model

- **One model is the single source of truth** for playback, the cursor, the editor and
  every export (`shared/src/model.ts`, `web/src/model/score.ts`): bars, then beats, then
  notes. Our strings count from the **top line**, so string 1 is high e.
- alphaTab counts strings from the **lowest** string, so it uses `7 − s`. Tunings in both
  list string 1 first.
- **Tuning** is part of the score: one MIDI note per string, standard by default. Presets:
  Standard, Drop D, half step down, whole step down, Drop C, Open G, Open D, DADGAD; or set
  each string's note. Reading notes is unaffected, because Claude reads fret numbers.

## Playback (alphaTab)

- **Decision:** alphaTab provides the synthesizer and the General MIDI soundfont, with a
  choice of guitar sound (nylon, steel, jazz, clean, muted, overdriven, distortion). It
  plays effects natively.
- **We build alphaTab's score objects directly** rather than writing alphaTex text, so
  the compiler checks every field against alphaTab's types (`web/src/playback/toAlphaTab.ts`).
- Lines that haven't been read play as **rests**, so later bars stay in time.
- alphaTab draws its own notation in a **hidden** element. The user sees their own image.
- **BPM** sets playback speed relative to the score's own tempo, so tempo changes inside a
  piece keep their proportions.
- **Techniques are verified through MIDI**, because nobody can listen in tests:
  hammer-ons are softer, slides glide, bends reach their pitch, let ring sustains, palm
  mute and dead notes are cut short, and ties don't re-strike.

## Cursor and seeking

- A pure timeline (`web/src/playback/timeline.ts`) maps ticks to bars and beats to page
  x positions. A test confirms its bar start times match alphaTab's.
- The cursor rests on each note as it sounds, then glides to the next.
- A `requestAnimationFrame` loop moves the SVG elements directly, without React
  re-rendering. It estimates the position between alphaTab's reports, capped at 300 ms.
- **Clicking a bar** seeks to the nearest note in it.
- **Auto-scroll** brings a line into view when playback reaches it, and after any seek.
  It respects reduced motion.

## Note editor

- **On the tab, no mode.** A click plays from there; a double-click chooses the note
  nearest (the beat by x, the string by the nearest line) and opens the side panel. (There
  was an "Edit notes" mode, where a click chose a beat instead: it hid editing behind a
  button and made clicking mean two things.) The second click of a double-click doesn't
  play from there again. Keys, taken before the player's (capture phase, so ← → step
  beats rather than bars while a note is chosen), cover the common corrections: frets
  (two digits within a second make 10-24, and are one undo step), dead notes, removing,
  the same pitch on the next string (`moveToString`), a 16th earlier or later
  (`nudgeNote`), a note value longer or shorter (`changeLength`), hearing the beat in the
  tab (H) or recording (R), and N to step through `editor/doubtful.ts`: bars that don't
  add up, and notes as shaded, quiet or doubtful. The panel keeps the rest: lengths,
  dots and tuplets; rest, P.M. and let ring; ties, hammer-ons/pull-offs, slides and
  bends; the bar's time signature and tempo; inserting and deleting beats; undoing a bar
  back to what was read.
  - `nudgeNote` works on the bar's onsets in 256ths of a whole note (a double-dotted 64th
    is whole in it): take the note out, put it in a beat starting at the new onset or
    split the beat it lands in, let the beat it left join the one before if nothing else
    is struck there, then write each gap as one note value if one fits, else the longest
    that fits and rests. Nudging back undoes it exactly, as the rest left by the first
    split is where the note lands. Bars with tuplets are refused rather than guessed at.
  - Right-click opens a menu of bar actions (`BarMenu`); dragging a bar line of a
    recording onto a note is the B key (a bar start exactly there), plus taking away the
    bar start the user gave at the old line, as one step. Merging two bars isn't offered:
    a recording's bars follow the time signature, so the arranger would count two again.
- **Undo and redo (`useTabDocument`).** Each step keeps the whole document from before a
  change. Documents are immutable and share their parts, so a step costs little. Every
  change to notes, deleted bars, titles, page breaks and bar starts records one. Two
  cases needed care:
  - Changes that redraw a recording or score file go through the queue, so for a moment
    the document has its new settings but its old drawing. A change made then joins the
    step before rather than saving that half-drawn document, and undo and redo wait
    for the queue (without showing as loading).
  - Notes being read from images when undoing are kept unless their lines moved, and
    recordings are drawn again if the note shading has changed since the step.
  - Adding files, the tuning, Time, All notes and Notes by start the history again: they
    re-count or re-fret recordings and drop edits, and undoing past them would take files
    out or bring back edits to bars that no longer exist. The bar starts' own history
    ("Undo taps") became this one.
- **Edits are stored per bar on top of** what was read, never overwriting it. That
  makes "undo all edits to this bar" simple, and re-reading never loses edits.
- **Bar IDs (`state/barEdits.ts`).** Edits are keyed by a lasting bar ID, not by line or
  document position, so they survive redrawing: "<source>:<bar>", the source's position
  in the document and the bar's index in its file as first read (images, PDFs, score
  files), or "<source>:t<start time>" for recordings, whose bars are re-counted. Only bars
  that differ from how they were read are kept. When a source is redrawn, its edited
  bars that are still there have their beats moved to match the new drawing
  (`moveBeats`); edits to deleted bars are kept for if the bar is restored. Re-counting
  or re-fretting a recording drops its edits, as its bars change. A line read with more
  bars than were found gives the extra bars IDs of their own.
- The edit operations are pure functions with tests (`web/src/editor/edits.ts`).
- **Drawing edits.** Recordings and score files are drawn again with each edit, so the black
  notation and PNG/PDF exports show it. (At first edits were only overlaid in blue on a
  picture of the original.) Images and PDFs keep the overlay.
  - Bars *as read* and *as drawn* are kept apart. `parse` always holds the bars as read, to
    undo and compare with; only their beat positions come from the drawing. A source's
    `Drawable` holds them and can write a score with edits in place of some (`scoreWith`).
    `drawScore` draws that, and `withEdits` puts it in the document in the same update as
    the edit, renumbering the lines after it.
  - Recordings' scores are ours, so the edited bars just go in. In a score file only the
    edited bars are replaced (`applyBarEdits`), first voice only, so the others keep
    everything our model leaves out, such as strum arrows and captions.
  - Cost per edit on the Forcione recording (263 bars, 13 pages), development build: about
    155 ms, from 120 ms when nothing was redrawn. Working out the bars again (about 440 ms)
    isn't needed for an edit. Pages that come out the same keep their canvas, and bars
    that look the same skip the overlay.
  - Considered: another tab component that supports editing. None found was mature and did
    the playback, Guitar Pro files and recording sync that alphaTab does here.

## Sources and projects

- A project is a **list of source files**, appended in order. **Add file…** numbers new
  pages, lines and bars on from the existing ones, so existing results and edits keep
  their positions. Time signatures and playback carry across files.
- **Open project…** replaces everything; **New project** clears everything but the tuning.
- **Read notes** only reads lines not yet read. **Read notes again** re-reads all of them.
- Document changes run through a queue, one at a time. A generation counter drops parse
  results that arrive for a document that has since been replaced.
- **Project file** (`.tabplay.json`, version 3) holds:
  - the source files themselves, base64-encoded;
  - each line's parse result;
  - the edits, by bar ID;
  - the tuning;
  - the chosen track and bar changes for each GP file;
  - the track read from each PDF's text layer (`pdfTrack`);
  - for recordings, what was heard, the time signature asked for, whether all notes are
    kept, and deleted stretches, titles and page breaks;
  - BPM and sound.

  Versions 1 and 2 still open; their edits (whole lines) become bar edits once the lines
  are loaded. Layout detection is deterministic, so saved results of images and PDFs line up
  with the lines when a project is reopened. Recordings and score files are drawn afresh with
  their notes, on perhaps more or fewer lines than when saved by an older version of the app
  (e.g. before unlikely notes were left out), so their saved results aren't used and are left
  out when matching the others (`matchResults`). Edits are restored by bar ID either way.

### Guitar Pro / MusicXML sources
- **Deleting bars, section titles, page breaks (`ingest/barChanges.ts`).** Kept per
  source as `barChanges`, by each bar's index in the file as read, so they never need
  renumbering. Every redraw re-reads the file and applies them to the fresh score.
  alphaTab has no way to remove a bar: titles, repeat signs and tempo are set on the
  model, then the score goes through alphaTab's JSON form with the deleted bars left out
  of every track (so tracks stay aligned) and back, which rebuilds the links between
  bars, beats and notes. The JSON links tied, slurred, slid and hammered notes by note
  ID; links to notes in deleted bars are dropped, and notes tied over from them are
  struck afresh. A title, repeat start or tempo change in a deleted stretch moves to the
  bar after it, a repeat end to the bar before (a whole repeat deleted leaves nothing).
  The file's own layout hints (`systemsLayout`, line breaks) count bars, so they are
  dropped or renumbered. A title of '' removes the file's own section there. Bars are
  numbered on from 1 after deletions. Checked on a real 87-bar file: deleting each bar,
  and 40 random stretches, kept every remaining bar's notes and drew without errors.
- **Decision ("option 1"):** alphaTab draws the chosen 6-string track as tab, with rhythm
  under the staff, onto page canvases at 2×. alphaTab's layout gives the exact string
  lines, bars and beat positions, so those pages behave exactly like screenshot pages:
  cursor, seek, editor and bar-range export all work unchanged.
- **Rejected:**
  - Rendering to an image and running it back through detection: roundabout.
  - Importing notes with no view: nothing to look at or export as an image.
- Notes come straight from the file. Those lines are marked as already read and **never
  sent to Claude**.
- The first file sets the project's tuning. A track dialog appears only when there is
  more than one 6-string track.
- **Known limits:**
  - Repeats play straight through, once.
  - Only the first voice is used.
  - The music font is set through an internal alphaTab field (`setMusicFontFamily`),
    which may need updating with future alphaTab versions.

## Audio and video sources

```
recording ─► server/transcribe (Python, run by the server)     ─► shared/src/transcribe (TypeScript)  ─► as a GP source
             ffmpeg → mono 22 kHz + mono AAC copy                  snap to the beat grid, note values,     draw, play, edit,
             Basic Pitch → notes (start, end, pitch, loudness)     rests, ties, triplets; strings and      export
             beat_this → beats and bar starts                      frets (Viterbi)
```

### The split: the helper hears, TypeScript writes the tab
- **Decision:** a Python helper (`server/transcribe`, run with `uv`) does only the
  machine-learning part: notes with times in seconds, and beat and bar-start times
  (`Detection` in `shared/src/transcribe/detection.ts`). Everything musical (bars, note
  lengths, frets) is pure TypeScript in `shared/src/transcribe/`, with tests.
- **Why:** the musical rules are where the tuning happens, and they're cheap to re-run:
  cached detections can be re-arranged after any change, and saved projects rebuild
  their bars without Python. The helper also runs on its own from the command line.
- **Rejected:** everything in the browser with Spotify's TensorFlow.js Basic Pitch. No
  Python to install, but it's built on an old TensorFlow.js, and there is no
  MIT-compatible JavaScript beat tracker of beat_this's quality (essentia.js is AGPL).

### The helper (`server/transcribe/tabpdfplay_transcribe/cli.py`)
- **ffmpeg** reads any audio or video file. One pass writes mono 22.05 kHz WAV for the
  models and a mono 64 kbit/s AAC copy that projects keep.
- **Basic Pitch** (Spotify, Apache-2.0) finds the notes. Its pip package pins an old
  TensorFlow that doesn't install on current Python, so the TensorFlow, CoreML-tools and
  TFLite dependencies are overridden away (`[tool.uv] override-dependencies`) and its
  bundled **ONNX** model runs with onnxruntime. basic_pitch always opens ONNX models on
  the CPU, so the helper reopens it with the Core ML provider on a Mac.
- **The guitar model** (`--detector guitar`, `guitar.py`) can find the notes instead: Kong
  et al.'s piano network retrained on guitar by Riley et al. (GAPS, 2024), in its "paper
  version". Network and decoding come from `piano-transcription-inference` 0.0.6; the
  weights are pinned by revision and SHA-256, and loaded with `weights_only` so nothing in
  the file can run.
  - **Why a choice, not the default:** on GuitarSet's progression 3 (120 tracks; note
    starts within 50 ms) it scores 88.9% precision, 89.7% recall, F 89.3, against 86.8 /
    78.0 / 82.2 for Basic Pitch with our filter. But it was probably trained on part of
    GuitarSet (it does better still on progressions 1 and 2), so a piece it can't have seen
    should decide. The weights' licence is also unsettled (MIT, but trained on
    non-commercial data).
  - **The level is set first** (`set_level`): the whole recording is turned up or down to
    average -30 dB (RMS), by at most +40 dB. The network takes level as it finds it, and
    misses notes in recordings much louder than its training ones. The Forcione recording
    averages -10 dB: it gave 1,961 notes as it was and 2,692 with the level set (96% of the
    clear plucks Basic Pitch hears, up from 83%). GuitarSet is quiet (about -20 to -40 dB),
    so it never showed this, and scores the same either way. Anything from about -21 to
    -39 dB gives much the same notes, so one change for the whole recording is enough: a
    passage 20 dB below the rest is still heard, though at 30 dB below a quarter is lost.
  - **No clean-up:** joining repeats and leaving out unlikely notes were fitted to Basic
    Pitch's mistakes. Refitted to this model they gain 0.1, so its notes have no attacks
    measured, which leaves both off. The overtone rule stays on; it changes nothing here.
  - **The beat is counted from Basic Pitch's notes** (`beatNotes`), whichever detector's
    notes are written. The metre rules were fitted to them: from the guitar model's notes the
    Forcione piece in 12/8 was counted at half speed (129 bars rather than 262), which the
    Time menu can't put right. It also lets both be compared in the same bars.
  - **Rejected:** combining both detectors (0.2 better, twice the work), and the same
    authors' default model (F 83.4) and `guitar-fl` (87.7).
- **beat_this** (CPJKU, MIT) finds beats and bar starts with PyTorch: MPS on a Mac, CUDA,
  or the CPU, falling back to the CPU if MPS fails. Its weights download on first use.
- Linux uses the **CPU-only PyTorch** index; the default Linux wheels pull in gigabytes
  of CUDA. Macs use the normal wheels, which include MPS.
- `resampy` (via basic-pitch) needs `pkg_resources`, so setuptools is pinned below 81.
- Settings: note frequencies 55–1500 Hz, onset 0.5, frame 0.3, shortest note 58 ms.

### The server
- `POST /api/transcribe` takes the raw file (`application/octet-stream`, any size,
  streamed to a temporary file) and returns the detection plus the AAC copy in base64.
- `?detector=guitar` asks for the guitar model. The app keeps the beats and beat notes it
  already has when switching, so the bars stay, and switching back to Basic Pitch uses the
  beat notes rather than hearing the compressed copy again (which gave other bars).
- Results are cached in `server/.cache/transcribe/` by the file's SHA-256 and detector. One
  transcription runs at a time. Helper errors (`error: …` on stderr) reach the user.

### Arranging (`shared/src/transcribe/`)
- **Re-tracking the beat (`retrack.ts`).** beat_this misses beats in free or quiet
  passages and switches for stretches to counting eighths. On a 7½-minute Forcione
  recording its beats ran from 49 to 136 BPM minute by minute, and 263 of 711 gaps were
  under 0.6 or over 1.75 times the typical one. So the app finds one beat itself: a
  dynamic-programming search over (beat time in 10 ms frames, previous beat length),
  scoring note starts (louder and lower count more) and, more weakly, the tracker's
  beats, with a cost for tempo changes (at most ~6% a beat) and for straying from the
  typical beat length (the tracker's median, moved into 60–200 BPM), which keeps one
  metrical level. 0.2 s for that recording; its tempo comes out about 100–103 in all but
  one minute. It is used only when the tracker's beats aren't steady (`metre.ts`): on
  steady music the tracker is very good (beat F 0.98 on GuitarSet's accompaniment).
  Settings (smoothness 100, level 4, tracker weight 2, fold from 0.3 s) were fitted on
  GuitarSet's 163 unsteady tracks: beat F 0.62 against the tracker's 0.59, 0.73 against
  0.67 at any counting level. (Tuned first on the Forcione recording alone, with weight
  0.4 and folding into 60–120 BPM, it scored 0.53, worse than the tracker.) Tested on a synthetic piece drifting
  100 → 80 → 110 BPM with every 7th beat missing and 20 beats counted in eighths: over
  95% of beats recovered within 40 ms. Pieces under 4 beats long keep the tracker's beats.
  - Rejected: patching the tracker's beats locally (fill long gaps, drop extra beats).
    It removed 41 and added 82 beats on that recording but the fit didn't improve
    (43.7%), because whole stretches were at the wrong level, not single beats.
  - Rejected: beat_this's own DBN smoothing, which needs madmom (unmaintained; doesn't
    install on current Python).
- **Metre (`metre.ts`).** Simple time (n/4) counts quarter-note beats of 24 ticks,
  each split in straight sixteenths or eighth-note triplets. Compound time (6/8, 9/8,
  12/8) counts dotted-quarter beats of 36 ticks, each split in eighths, or sixteenths
  where notes sit between them. The beat sequence is the tracker's when steady (90% of
  gaps within 15% of the median), else re-tracked. Whether the beat divides in 3 or 4 is
  judged with the same tolerance in seconds for both grids, corrected for chance. Then
  strong notes (loud, low) decide how the fast pulse groups: every 2 or 4 pulses (simple)
  or every 3 or 6 (compound, a beat of 3/4 or 3/2 the tracker's), compared on the
  coarsest pulse that fits the notes. Compound must gather notes twice as strongly, over
  at least 24 note starts. On GuitarSet (360 tracks, all 4/4) compound is chosen for 8
  (2.2%; 5 when first measured); syncopated playing often accents in threes, so a lower margin chose it for one
  track in ten. The Forcione recording comes out 4/4 (compound 0.77 of simple), so
  compound time is in practice the user's choice in the toolbar (Time), saved with the
  transcription; tempo marks stay in quarter notes.
  - Rejected: choosing by how well note starts fit each grid, with tolerance a fixed
    fraction of the beat (the first version). A compound beat is shorter, so its
    tolerance was narrower and its chance level lower, which favoured compound: it chose
    compound for 268 of GuitarSet's 360 tracks, and 12/8 for the Forcione recording.
  An earlier **Beat: Twice as long** option (`slowerBeat` in `arrange.ts`, no longer in
  the toolbar) kept every other re-tracked beat (the half landing on more, louder and
  lower notes) and allowed one more halving of each beat's split, to 32nds; hence 24
  ticks per quarter. On that recording it gave 134 bars of 12/8 at quarter = 103, near
  a hand transcription of the piece (117 bars played at 90).
- **Playing the recording (`recordingSync.ts`, `usePlayer.ts`).** arrange() reports the
  recording time of every beat of the bars it wrote; the score's bars from the
  recording's first bar map onto those beats, evenly within a beat. With the switch on Recording
  an audio element plays the project's mono copy, and every animation frame its time is
  turned into a tick for the cursor and transport; seeking turns a tick into a time.
  alphaTab's own backing-track mode was not used: it takes over the whole document
  (which can mix images, score files and recordings) and switching back to the synth
  needs a new player. Speed sets the audio's playbackRate (pitch kept). Loops use
  alphaTab's playback range for the synth and a check each frame for the recording.
- **Deleting bars, section titles, page breaks.** Stored in the saved transcription as
  times in the recording, not bar numbers: `cuts` ([start, end] stretches), `sections`
  (`{at, title}`) and `pageBreaks`, each `at` being the middle of the bar's first beat.
  So they stay with the music when Time re-counts the bars. transcriptionToScore
  drops bars whose middle lies in a cut (renumbering the rest, and untying notes held
  over from a deleted bar), then puts each title or break on the bar playing at its time
  (a title on a deleted bar moves to the next). Each bar's beat times are kept
  (`RecordingTiming.bars`), so deleted stretches are gaps: the player jumps over them
  (`playableTime`) and stops after the last bar. Titles become alphaTab sections (drawn
  above the tab, and in .gp exports; MusicXML gets bold words). A page break forces a
  line break in alphaTab and a new page in `planLayout`. These changes redraw the
  recording; note edits stay with their bars (bar IDs, above). Images can't do this yet.
- **Beat grid (`grid.ts`).** Beats per bar is the commonest gap between heard bar starts;
  the bar phase is the one most bar starts agree on. A pickup is filled out to a whole bar,
  and beats are extended at the heard spacing to cover all the notes. Positions are
  interpolated between heard beats, so rubato doesn't distort the notation. Chosen
  automatically, bars have 2–4 beats (longer ones come from unreliable bar starts).
- **Bars from the user's markers (`bars.ts`).** The user taps the first beat of bars, or sets
  one exactly while paused. Notes are snapped to the timeline of ticks before bar lines are
  placed, so moving the lines can't move a note. Lines go on sixteenth notes, never inside a
  triplet, and bars can be any length.
  - **A marker changes only the bar it is in and those after it, up to the next marker** (asked
    for, to work through a piece from left to right). Bars before the first marker are those
    written without any; from each marker, bars of the usual length run to the next one.
  - The bar left over before a marker keeps its true time signature, so playback and exports
    stay right, and is flagged in red (`BarPlace.usual`, `BarMark.problem`). So is any bar that
    differs because a line can't go inside a triplet.
  - A leftover shorter than a beat is joined to the bar before: the marker moves that bar line.
    Never past another marker.
  - Each run of 4 or more taps is first shifted as a whole (−150 to +300 ms) onto note starts,
    for reaction time and sound delay. Then a small Viterbi search picks the eighths meant.
    That depends on the whole run, so it is done once: `barTaps` holds only taps not yet
    drawn, and the next change moves them to `placedTaps` (`settleTaps`), where they stay.
  - Bar starts set while paused (`barStarts`) are exact: the note nearest the cursor, on any
    sixteenth. At first they were treated as taps, so they moved to an eighth: of 288 notes of
    the Forcione recording, none of the 125 on other sixteenths could start a bar. Inside a
    triplet (12 of them) no time signature fits, so the app says so and does nothing. One
    replaces a tap within a quarter of a bar; further off, both stay.
  - With Time on Auto, a run of 3 or more taps sets the bar length from there to the next
    marker already given (`barLengths`): the one that best explains its gaps, allowing for
    missed taps. A time signature asked for wins.
  - Edges of deleted stretches after the first marker are fixed bar lines, so nothing beside
    them is lost. Before it they aren't, as no bar there may change.
  - **Removed (2026-12-13):** placing the other bar lines by a search for where tapped phrases
    come back. On simulated performances it got 54–93% of repeated bars right where the metre
    changes, but one marker could move bars anywhere, with odd lengths in places the user
    hadn't reached. It is in the history before this change.
  - Taps made while playing are applied on pausing: working out the bars takes about
    half a second, and redrawing moves the music on the page and restarts the synth.
  - Rejected: re-tracking the beat from the taps, which would give more regular bars but
    change note lengths; the user asked for the timing to be kept.
  - **Corrected notes (`recut.ts`, `recutEdits` in `barEdits.ts`).** Recordings' ticks don't
    depend on bar lines, so edited bars are laid on the timeline and cut again at the new
    lines: notes held across are split and tied, tied ones joined. A bar that can't be cut (a
    line inside a tuplet the user wrote, or more beats than fit) loses its edit, with a notice.
    Changed lengths move the notes after them on the page but not in the recording, so an
    edited bar's notes are first matched to those transcribed (`anchors`). That gives both
    the time of the note a bar is started on (`heardAt`) and where the edited bar is cut.
- **Tempo marks:** the median tempo at bar 1; a new mark only where 4 bars agree within
  10% and differ from the current mark by 10% or more.
- **Snapping (`arrange.ts`).** 24 ticks per quarter, so 32nds (3) and triplet eighths
  (8) are both whole. Each beat is straight or triplet, whichever fits its notes much better.
  Notes starting on the same tick form a chord (at most 6, the loudest kept).
- **Rests:** a chord lasts until the next unless it sounds for under 60% of that time
  (measured in seconds, not ticks) and leaves at least one grid step. Notes ringing a
  beat or more past the next chord are marked let ring.
- **Note values:** spans are split at beat lines, then joined where one value covers them
  (quarter, dotted quarter, half, dotted half, whole) starting on a beat. Pieces after
  the first are ties.
- **Notes heard twice (`repeats.ts`).** Basic Pitch often starts a new note on a string
  still ringing when another string is struck: on GuitarSet, 32% of its false notes. The
  helper measures each note's attack: the loudness rise at its pitch, and how far the
  vibration's phase jumps across its start (followed for 50 ms before, extrapolated over
  50 ms after, on harmonics 1–3 through narrow band-pass filters). With the loudness
  against the note before, a logistic model (fitted by `eval/guitarset/score.py`; AUC
  0.89 with each player held out) gives the chance a repeat was really plucked; below
  0.30 it is joined to the note before. That joins a third of notes heard twice and 2%
  of real re-plucks: note precision 65.8% → 68.1%, recall 83.5% → 82.7%. Older
  transcriptions (no attacks) are left alone; the editor's Join tools remain for the rest.
- **Loudness and confidence on the tab.** Each fretted note of a recording keeps its
  detected `velocity`, its measured `level` and, where the model could judge it, its
  `chance` (`Note` in `model.ts`; chances are worked out even with All notes, so the notes
  that would be left out can be seen). alphaTab notes have nowhere to hold them, so
  `toAlphaTab` keeps them in a WeakMap by alphaTab note, and `scoreToNotes` reads them
  back; that's how they reach the parsed bars, edits and the player.
  - **Level, not the detectors' velocity.** The server measures every note's `level`
    (`measure_levels`): dB of its pitch and two harmonics (weighted 1, 0.6, 0.4) over the
    12-58 ms after it starts, on the CQT already made for attacks. The guitar model's
    velocities are 99 or 100 of 128 for every note (its velocity output was never
    trained on guitar loudness), and Basic Pitch's correlate only 0.40 with level on the
    Forcione recording. Velocities whose 5th-95th percentiles are under 0.02 apart are
    ignored (`loudnessScale`); older transcriptions without levels fall back to them.
  - **Shading** goes by level (else velocity) from the piece's 5th to its 95th
    percentile. Fret numbers are coloured with alphaTab's note styles: red by 1 - chance
    (fully red at 0.2), then lightened towards white by quietness, at most to 72% so
    they stay readable.
  - **Playback matches the recording.** `web/scripts/velocity.ts calibrate` renders notes
    through the app's own synth (alphaSynth offline, sonivox.sf2) and measures them the
    same way: the synth's level is the same curve of velocity for every pitch and sound
    (about 20 log10 of velocity, within 0.9 dB), plus a loudness per pitch and sound
    (low notes about 8 dB louder than high ones on the steel guitar). `synthLevels.ts`
    holds both. Each note gets the velocity that makes the synth play its pitch as loud
    as the recording, with the piece's loudest notes (98th percentile, against the
    synth's pitch) at 127, and none below 10. `velocity.ts compare` renders a project's
    tab and measures each note against the recording. Forcione recording, steel guitar:
    | | corr. with recording | error sd | note-to-note corr. | step sd (recording) |
    |---|---|---|---|---|
    | one velocity (before) | 0.27 | 5.2 dB | 0.24 | 2.5 (6.2) dB |
    | level onto p-ff, linearly | 0.74 | 3.6 dB | 0.74 | 3.6 dB |
    | matched (guitar model) | 0.93 | 1.9 dB | 0.92 | 5.7 dB |
    | matched (Basic Pitch) | 0.92 | 1.9 dB | 0.90 | 5.5 (5.6) dB |

    Nylon guitar: 0.92. Velocities are set in the MIDI alphaTab makes (`midiLoad`,
    `applyVelocities`), each note-on found by its start tick and pitch. Rejected:
    alphaTab's dynamics, 16 velocity apart, which sounded warbled (a third of successive
    beats jumped 32 or more, as notes heard nearly alike fell either side of a step);
    smoothing loudness over the passage, which would hide quiet false notes. The offline
    synth gives NaN samples at 22.05 kHz, so the scripts render at 44.1 kHz and resample.
  - The shading is a module setting (`noteShading`) that recordings' pages are redrawn
    with; it is part of each page's content key, so drawn pages are repainted.
- **Notes that probably weren't played (`likely.ts`).** After notes heard twice are
  joined, 30% of the notes left are still false on GuitarSet (`eval/guitarset/false_notes.py`
  sorts them by cause): one pluck found twice ~50 ms apart, or a real note found 50-150 ms
  off (18%); the same pitch still ringing (18%); an octave or twelfth below a struck note
  (13%); an open-string pitch nothing played (12%, strings ringing in sympathy); overtones
  of struck (11%) or ringing (6%) notes; 1-2 semitones off a real note (9%). Most are
  quiet: 79% of notes at loudness 0.3-0.4 are false, 8% above 0.7. Boosted trees
  (150 trees of 15 leaves, `likelyModel.ts`, fitted by `eval/guitarset/fit_notes.py` with
  scikit-learn and evaluated in TypeScript) give each note a chance of being real from
  16 features: its loudness, against the loudest note sounding and the recording's
  median; its length; how many notes start with it and are ringing; how much louder a note
  it could be an overtone of, an octave below, or 1-2 semitones from is; its height above
  the lowest string; its attack; the gap and loudness against the last note of its pitch;
  and how busy the half second around it is. Notes below 0.40 are left out. With each
  player held out of fitting: precision 70.7% → 87.9%, recall 82.3% → 77.9%, F 0.761 →
  0.826 (solo 0.898, accompaniment 0.797). The overtone rule (below) now adds little but
  stays. On a Guitar Pro transcription of the Forcione piece rendered to audio (nylon
  guitar, drop D, velocities varied): precision 92.3% → 98.4%, recall 98.8% → 95.6%. On the
  real recording it leaves out 31% of notes (GuitarSet: about 27%). The metre is judged
  from the notes before this step: without them compound time was chosen for 4 more
  GuitarSet tracks. Transcriptions without attacks are left alone; `keepUnlikely` turns
  it off.
  - Rejected: a logistic model on the same features (F 0.801), and a loudness threshold
    alone (0.4: F 0.791). An open-string feature added nothing on GuitarSet (standard
    tuning) and could misjudge open strings in other tunings, so it was dropped.
  - Rejected: loudness rise alone (AUC 0.80; at 2% of re-plucks lost it joined 4%), and
    Basic Pitch's onset confidence (AUC 0.56).
- **Clean-up:** notes outside the guitar's range in the tuning are dropped before
  grouping, so they leave no gaps. Quiet overtones (octave, octave and a fifth, …) are
  dropped only in groups of up to 3 notes; in fuller chords quiet octaves are usually real.
  Silent bars before the first note and after the last are left out.
- **Strings and frets (`fretting.ts`).** Every fingering of each chord within a 4-fret
  stretch (7 if nothing fits; leaving notes out as a last resort). Costs: stretch, height
  on the neck, frets above 12; moving the hand between chords (halved after a pause);
  playing a repeated pitch on a different string. A Viterbi search keeps the 30 cheapest
  candidates per chord. Strings count from high e, as everywhere in the app. Weights
  (`DEFAULT_COSTS`) fitted on GuitarSet's true notes: the player's string for 69.5% of
  notes (64.6% for players held out of fitting), from 65.9% (60.7%); on a hand-made
  fingerstyle transcription of the Forcione piece, 76.5% (from 76.3%). Fitting GuitarSet
  alone penalised open strings (72%) but fell to 65% on the fingerstyle piece.

### In the app (`web/src/ingest/mediaFile.ts`)
- The arranged bars become an alphaTab score and go through the Guitar Pro source path
  (`drawScore`), so drawing, cursor, seeking, editing, tunings and exports work
  unchanged. Their lines are marked as already read.
- Frets are chosen for the project's tuning. Changing the tuning re-frets recordings:
  the document is rebuilt source by source, recordings re-arranged from their saved
  detection, other sources' pages, notes and edits kept and renumbered. Edits to a
  recording are dropped (its bars can change), reading in progress is stopped, and quick
  successive changes coalesce into one rebuild for the latest tuning. The Tuning button
  shows before any file is added, and New keeps the tuning.
- **Projects** keep, per recording: the detection, the tuning it was fretted for, the
  Time and All notes choices, and the AAC copy in place of the original file (videos can be hundreds of MB). Reopening
  rebuilds identical bars without the server, so saved edits still line up.

### Testing
- Arranging is tested on synthetic detections: steady and drifting tempo, pickups, 3/4,
  triplets, rests, ties across bar lines, chords, out-of-range notes, overtones, and 25
  random pieces that must all produce whole bars with one note per string.
- Bars from taps: late, uneven and missed taps, odd bars, off-beat starts, triplets, deleted
  stretches, a phrase coming back, and 40 random pieces with random taps, which must give
  whole bars with every note where it was. Corrected notes are cut into new bars and back.
- The service is tested with a stand-in helper script (caching, errors, missing `uv`).
- The web side checks that arranged bars survive alphaTab, Guitar Pro export and
  re-import, and projects.
- Measured on GuitarSet (CC BY 4.0; `eval/guitarset`, 360 recordings with every note's
  string and fret): notes found, notes heard twice, unlikely notes, time signatures,
  beats and frets; figures in the sections above. It is all 4/4 steel-string
  accompaniment and solos, so fingerstyle was checked by rendering a Guitar Pro
  transcription of the Forcione piece to audio (fluidsynth, alphaTab's soundfont). The
  recording and transcriptions aren't published.

## Export

- **PNG of a bar range:** the chosen bars cut from the original pages, one row per line of
  tab, with a title on top. A row covering a whole line keeps its left edge (clef and
  time signature); a partial row starts at the bar line.
- **PDF of a bar range:** the same cut rows, laid out on A4 pages numbered "Page x of y",
  never splitting a line of tab; optionally starting a new page at the page breaks set.
  Each page is drawn to a canvas and stored as one losslessly compressed image by a small
  PDF writer (`web/src/export/pdf.ts`), so no PDF library is needed.
- **Guitar Pro:** alphaTab's GP7 exporter writes `.gp` (Guitar Pro 7/8, MuseScore 4,
  TuxGuitar). Old `.gp5` isn't available.
- **MusicXML 4.0:** our own writer (`web/src/export/musicXml.ts`) produces a TAB staff
  with the tuning, and string and fret on every note. It includes ties, hammer-ons and
  pull-offs, slides, bends, tuplet brackets, dead notes, tempo and time signatures. Its
  divisions are 3360 per quarter, so tuplets get whole-number durations.
  - MusicXML has no standard let-ring or palm-mute mark, so those don't survive a round
    trip.
- A range starts at the tempo and time signature in effect at its first bar.
- **Both formats are tested by re-importing them with alphaTab** and comparing every beat.
- **Sheet music:** the MusicXML writer can add a standard-notation staff (treble clef an
  octave down, as guitar is written) above the tab in the same part: each bar writes the
  notation notes (voice 1, staff 1), backs up, then the tab notes (voice 5, staff 2) with
  strings, frets and techniques. Printed notation comes from opening it in MuseScore, so
  the app needs no engraving code of its own.
  - alphaTab reads such a file as one track with the notation staff first and no
    strings on it, so importing now reads tab from the track's 6-string staff
    (`tabStaff`), not its first. Our own sheet-music exports therefore open again as tab.
- **MIDI:** alphaTab's MIDI generator in Standard MIDI File mode (no alphaTab SysEx), so
  the file sounds like the player: techniques, tempo changes, the chosen program.
  Tested by parsing the file: header, tempo, program, one note-on per struck note.

## Startup assets
- `scripts/assets.mjs` copies alphaTab's music font and soundfont into `web/public`
  before `dev` and `build`. alphaTab's Vite plugin also copies them, but after Vite has
  listed its public files, so on the first run after `npm install` Vite answered
  `/soundfont/sonivox.sf2` with the HTML page and the player failed with "Soundfont is
  not a valid Soundfont2 file" until a restart.
- `scripts/notices.mjs` leaves the committed notices unchanged and stops if any package
  isn't installed, instead of writing empty lists.

## Working practices

- **Tests are mostly pure functions** run under Node:
  - layout detection on sample screenshots (when present; see `samples/` above);
  - beat parsing and rhythm checks;
  - snapping;
  - conversion to alphaTab, checked through its MIDI output;
  - exports checked by re-import, using six bars of original example music
    (`web/src/testing/sampleBars.ts`);
  - GP layout checked with alphaTab's SVG engine;
  - the project format.

  The browser UI itself isn't tested automatically.
- **Licensing:** the app is MIT (`LICENSE`). `scripts/notices.mjs` generates
  `THIRD_PARTY_NOTICES.md` and `web/public/third-party-notices.json` (shown under
  **About**) by following production `dependencies` through `node_modules`, plus the font
  and soundfont bundled with alphaTab. The Python helper's main packages (installed by
  uv, not distributed) and the GuitarSet attribution are listed in the script by hand.
  It runs before `dev` and `build`. We used a script
  rather than a bundler licence plugin because Vite 8 bundles with rolldown.

## Ideas not done yet

- Magazine scans: slides, then bends; groups of 5 and 7; the 43 songs not yet cleaned.
- The local reader for other tab styles (Songsterr screenshots, Guitar Pro PDFs) and as
  the default reader.
- Recordings: detecting bends, slides, hammer-ons and palm muting; a finer control than
  All notes over how many doubtful notes to keep.
- Play repeats and alternate endings for GP sources (and for screenshots that show them),
  and voices after the first.
- Loop any chosen range of bars (Loop now repeats 1, 2, 4 or 8 bars from the cursor).
- Deleting bars, section titles and page breaks for images.
- Remove or reorder sources in a project.
- A `.nvmrc` / `engines` field to pin Node 24.
- More golden lines, from tab that can be published, to measure reading accuracy more
  widely.

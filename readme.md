# TabPdfPlay

Plays guitar tab from screenshots, PDFs and Guitar Pro / MusicXML files in your browser,
with a cursor on the tab. It can also write tab from audio or video recordings of solo
guitar. Design decisions, measurements and known limits are in [design.md](design.md).

## Features

- **Reads tab images.** Load PNG/JPG screenshots or PDFs of 6-string tab in the
  Songsterr style (six string lines with fret numbers, and the rhythm drawn as stems and
  beams under the staff). Claude reads the frets, rhythm, ties, slurs, slides, bends, let
  ring and palm mute, or, with `PARSER=local`, a reader on this machine with no login.
  Bars it is unsure of are flagged for you to accept or send to Claude.
- **Cleans scanned magazine tab** (`scripts/clean-tab-scans.py`, a separate tool) so the
  local reader can read it. See `docs/magazine-scan-cleaner.md`.
- **Reads PDFs exported from notation programs** (tested with TuxGuitar) straight from
  their text and drawing, with no Claude call: notes, rhythm, tempo, time signatures and
  most playing marks.
- **Transcribes recordings.** Add an audio or video file of solo guitar (`.mp3`, `.wav`,
  `.m4a`, `.flac`, `.mp4`, `.mov` and more) and its notes, rhythm, tempo, strings and frets
  are worked out and shown as tab, ready to play, correct and export.
- **Opens Guitar Pro and MusicXML files** (`.gp`, `.gp3`–`.gp5`, `.gpx`, `.musicxml`,
  `.xml`), drawn as tab. These don't need Claude.
- **Combines files** into one project, playing one after another.
- **Plays** with General MIDI guitar sounds, start/back/play-pause/forward/end controls,
  BPM control, and a cursor on the tab. Click any bar to play from there.
- **Custom tunings**, from presets or set string by string.
- **Editing on the tab**: double-click a note and type the fret, move it to another string
  or a 16th earlier or later from the keyboard, step through doubtful notes and bars with
  **N**, compare with the recording with **R**, drag bar lines, right-click a bar for more,
  and undo anything. Bars whose notes don't add up to the time signature are outlined in red;
  bars read with low confidence in amber, to have Claude check or to accept.
- **Exports** a range of bars as a titled PNG image or PDF, Guitar Pro (`.gp`), MusicXML
  (tab, or sheet music with notation above the tab) or MIDI.
- **Saves projects** to reopen later without reading the notes again.

## Prerequisites

- **Node.js 24 LTS** (22.12 or later also works; Node 25 works but `npm install` warns)
  with npm.
- **For reading images**, one of:
  - **Claude Code** installed and logged in with your Claude subscription (the default).
    Check with `claude -p "say ok"`. If `claude` isn't on your PATH, set `CLAUDE_BIN`
    (see Configuration).
  - **A Claude API key** from console.anthropic.com, set in `server/.env` (see
    Configuration). API usage is billed separately from a Claude subscription.
- **For transcribing recordings:** [uv](https://docs.astral.sh/uv/) and ffmpeg
  (`brew install uv ffmpeg` on a Mac). The first transcription installs the Python
  helper's packages (about 1 GB, mostly PyTorch) and downloads its models, so it takes a
  few minutes; later ones start straight away. On a Mac with Apple silicon it uses the GPU.
- A current desktop browser: Chrome, Edge, Firefox or Safari.

## How to build

```
npm install          # once, and after pulling changes
npm run build        # production build of the web app (web/dist)
```

Optional checks: `npm run typecheck` and `npm test`. Some tests need example tab
screenshots, which aren't published with the code (they are of copyrighted tab); without
them those tests are skipped.

### Measuring reading accuracy (optional)
- **Images:** `npm run eval:parse` scores Claude's reading against hand-checked lines.
  Put tab screenshots in `samples/`, and for each line you check, a JSON file in
  `samples/golden/` naming the screenshot (`image`), the line's position on it counting
  from 0 (`system`), and its bars in the compact beat format described in design.md
  ("Compact output format"). Each fresh run uses some Claude usage.
  `--golden golden-<style>` scores the low-res and scan-like copies that
  `scripts/degrade-golden.py` makes.
- **PDFs with a text layer:** `npm run eval:pdf -- --gp <folder> --pdf <folder>` scores
  PDFs against the Guitar Pro files they were exported from (see design.md).
- **Transcription:** `eval/guitarset` measures it against the GuitarSet recordings, which
  it downloads (see its README).

### Configuration (optional)

Copy `server/.env.example` to `server/.env` and change what you need:

| Setting | Default | Meaning |
|---|---|---|
| `PARSER` | `claude-cli` | `local` reads tab on this machine (no login; tuned on Guitar Pro-style tab, see `shared/src/read`); `claude-cli` uses your Claude Code login; `api` uses an API key |
| `VERIFY_PARSER` | `claude-cli` | With `PARSER=local` or `local-vlm`: which Claude backend (`claude-cli` or `api`) checks the bars you send to it |
| `OLLAMA_URL`, `VLM_MODEL` | `http://localhost:11434`, `qwen3-vl:8b-instruct` | Only for `PARSER=local-vlm` (experimental): a vision model run by Ollama |
| `ANTHROPIC_API_KEY` | | Needed only with `PARSER=api` |
| `PARSE_MODEL` | Opus | `opus`/`sonnet` for the CLI, or an API model id |
| `PARSE_EFFORT` | `high` | API only: `low` to `max` |
| `CLAUDE_BIN` | `claude` | Path to the Claude Code CLI |
| `PARSE_CONCURRENCY` | `3` | Lines read at once |
| `TRANSCRIBE_DEVICE` | `auto` | Where transcription runs: `auto` (Mac GPU, CUDA or CPU), `cpu`, `mps` or `cuda` |
| `GUITAR_MODEL` | downloaded | The guitar model's weights file, if you have downloaded it yourself |
| `TRANSCRIBE_CMD` | `uv run …` | Command to run the helper instead, e.g. a virtualenv's `tabpdfplay-transcribe` |
| `PORT` | `8787` | Server port |

## How to run

- **While developing:** `npm run dev`, then open http://localhost:5173. Code changes
  reload automatically.
- **Production build:** `npm run build`, then `npm start`, then open
  http://localhost:4173.

Both start the server (port 8787) and the web app. Stop them with Ctrl+C.

## User guide

### Adding files
- Start with **New project** or **Open project…** (on the left of the toolbar). **Add
  file…** appears once a project is open. Click it, or drop files onto the page; you can
  add several at once. Each file's bars follow on after those already loaded.
- **Guitar Pro / MusicXML:** if a file has more than one 6-string guitar track, you're
  asked which to use. The first file added sets the project's tuning.
- **PDFs** exported from a notation program, with the fret numbers as text, are read
  straight away: their lines show as read ("PDF text") and play at once, with no Claude
  call. If the PDF prints several tracks you're asked which one (bass staves are
  skipped). Other PDFs, such as scans, are read like images.
- **New project** clears the project but keeps the tuning. **Open project…** opens a saved project and replaces what's
  open.

### Transcribing recordings
- Add an audio or video file like any other. Transcribing takes from a few seconds to a
  minute or two, depending on its length and your computer. The result appears as tab
  and plays straight away; there is nothing to read.
- It works best on **solo guitar**, recorded clearly. Expect to correct some notes with the
  editor: fast passages, ringing chords and string noise can produce extra or missing
  notes, and the rhythm follows the beats heard, so loose timing can come out as odd note
  lengths.
- **Notes by** (shown once a recording is added) chooses what finds the notes. The
  **Guitar model** is the default; a recording added beside others is heard by the same
  detector as those, so a project made with **Basic Pitch** stays with it. The Guitar
  model is trained on guitar recordings and found
  more of the notes, with fewer wrong ones, on our test recordings, above all in chords. It
  takes longer (about half a minute per minute of recording without a GPU) and may do less
  well on electric guitar. Switching finds the notes again from the recording kept in the
  project: the bars you tapped, deleted bars, titles and page breaks stay, but corrections
  to notes are dropped, so save the project first. Switching back to Basic Pitch is instant.
  The model (about 100 MB) is downloaded from Hugging Face the first time.
- Strings and frets are chosen for the **project's tuning**, aiming for the easiest
  fingering. Changing the tuning re-frets recordings already added; edits to their bars
  are dropped, as the bars can change. You can also set the tuning before adding any
  file, and **New project** keeps it.
- The **Time** menu (shown once a recording is added) sets how recordings are counted:
  **Auto** chooses from how the notes fall and shows what it chose, e.g. Auto (12/8);
  or pick 2/4, 3/4, 4/4, 6/8, 9/8 or 12/8. Music can be written more than one way, so
  try another if the bars look wrong. The recording is rebuilt straight away and edits
  to it are dropped. Tempo is written in quarter notes, as in Guitar Pro: 12/8 at a
  dotted quarter of 133 is marked 200.
- **Tapping the bars.** If the bar lines are in the wrong places, play the recording (or its
  tab) and press **B**, or click **Bar starts here**, on the first beat of each bar. Each tap
  shows in green; when you pause, the bars are redrawn. Only the bar lines, and note lengths
  split or joined at them, change: every note keeps its timing, string and fret, and your
  corrections to notes are kept.
  - A marker changes only the bar it is in and the bars after it, up to your next marker. Bars
    before it, and from the next marker on, stay as they are. So work from left to right: listen
    on, and mark a bar wherever it goes wrong.
  - Bars follow on from each marker at the length set under Time (on Auto, the length you
    tapped, after three or more taps in a row). A bar left shorter or longer before the next
    marker is **outlined in red** for you to check. If less than a beat would be left, the bar
    line moves to your marker instead, making the bar before it longer.
  - Taps made while playing needn't be exact: they go to the nearest eighth note. Tapping a
    passage again replaces the taps there. Lowering the BPM makes fast passages easier.
  - While paused, **B** starts a bar exactly on the note under the cursor (click or
    double-click a note first), or takes that bar start away again if it was yours. Use it where a tap went to
    the wrong note. The one place a bar can't start is inside a triplet. Green marks under the tab show the bars you tapped.
  - **Undo taps** (or ⌘Z / Ctrl+Z) goes back a step; **Clear taps** goes back to the bars as
    transcribed. Taps are saved in the project, and kept when you change Time. You can also
    drag a bar line onto a note, or right-click a note and choose **Insert bar line**.
  - Bars can come out with odd lengths, such as 7/8, where the beat found doesn't follow the
    playing closely, as the notes' timing isn't changed to fit.
- **Notes probably not played** are left out: quiet notes heard alongside louder ones
  (overtones, an octave below, a string ringing in sympathy), ringing notes heard again,
  and notes found twice. This removes over half the wrong notes and about one real note
  in twenty. Tick **All notes** (next to Time) to keep them, for example to check a
  passage by ear with the switch on Recording; like Time, it rebuilds the recording and
  drops edits to it. Recordings transcribed before note attacks were measured keep all
  their notes. The Guitar model needs no such clean-up, so there the tick box is hidden.
- **Show velocity** shades each fret number of a recording by how loud it was heard: quiet
  notes light grey, loud ones black. It goes by the piece's own range, so a few very quiet
  or loud notes don't flatten the rest. **Show confidence** (Basic Pitch only) colours
  notes that were probably not played red and sure ones black; with **All notes** ticked
  you see the doubtful notes that would otherwise be left out. Ticked together, doubtful
  quiet notes are pale red. Notes you add yourself stay black.
- **Playback with velocity** plays each note of a recording's tab as loud as it was heard,
  allowing for how loud the chosen guitar sound plays each pitch, so the tab's dynamics
  follow the recording's, quiet stray notes included.
  - Both go by each note's loudness as measured in the recording when it was transcribed.
    Recordings transcribed before this was measured use the note detector's own idea of
    loudness, which is rough with Basic Pitch and missing with the Guitar model (there,
    nothing is shaded and every note plays alike). To measure it, add the recording file
    itself again (a project keeps what was heard, so opening it doesn't transcribe again);
    the server redoes its saved transcription once. Edits to the old one don't carry over.
  - To check how closely playback follows a recording, see `web/scripts/velocity.ts`.
- The **Tab / Recording** switch in the player chooses what you hear: the tab played, or
  the recording itself, with the cursor following it bar by bar. Press **T** to switch;
  while playing, it carries on from the same place in the other. Clicking a bar, the
  arrow keys and the BPM control work in both: lowering the BPM slows the recording down
  without changing its pitch.
- **Loop** (1, 2, 4 or 8 bars) plays the bars from the cursor over and over, in either
  mode, so you can switch between the recording and the tab on the same bars. Click
  another bar to play the same number of bars over and over from the start of that one.
- **Notes heard twice.** When another string is struck while a note rings, the note is
  sometimes heard again and written as struck twice. About a third of these are joined
  automatically, from how the note starts in the audio (recordings transcribed before
  this was added are re-transcribed once, when added again). For the rest, in the note editor, **Join** (next to
  a note) ties it to the same pitch in the beat before, moving it to that note's string if
  needed. **Repeated notes** does the same for one pitch, or any, over this bar, the next
  2, 4 or 8 bars, or to the end. Only notes repeating the beat straight before are joined;
  a note struck again after a gap or a rest is left alone. Check by ear with Loop and
  the switch on Recording, as some repeats are real.
- **Deleting bars, section titles and page breaks**: see [Editing notes](#editing-notes).
  For a recording, playing it skips the part deleted bars played, so it stays in step
  with the bars that remain, and these changes stay with the same moment of the
  recording when you change Time. Edits to a recording's notes are dropped when you
  change Time, All notes or the tuning.
- Saved projects keep the notes heard and a small mono copy of the audio (under 1 MB a
  minute), not the original file, so reopening is instant and videos don't bloat the
  project.
- The same helper runs on its own from a terminal:
  `uv run --project server/transcribe tabpdfplay-transcribe song.mp3` prints the notes
  and beats as JSON (`--detector guitar` for the guitar model).

### Reading notes from images
- Click **Read notes**. Each line of tab takes about 10–40 seconds, and 3 lines are read
  at once. Lines already read are kept, so later the button says **Read N new lines**.
  **Read notes again** re-reads everything; unchanged lines come back instantly from the
  cache.
- **Show notes** draws what was read over the image: frets in blue just above their
  string, note lengths in purple under the staff. On recordings and Guitar Pro / MusicXML
  files this repeats the tab itself, so you can turn it off there.
- Bars **outlined in red** don't add up to their time signature; hover for details.
  Check them, and fix them with the editor. Reading is good but not perfect.
- **Show layout** shows the detected lines and numbered bars, which helps if a line or
  bar was missed.
- With `PARSER=local`, bars read with low confidence are **outlined in amber**. Click
  **Ask Claude** above one to have Claude re-read just that bar, or **Accept** to keep it.
  The "low-confidence bars" dropdown in the toolbar does the same for all of them.
- **Magazine scans:** run `uv run scripts/clean-tab-scans.py "<song>.pdf" --out <folder>`
  first and add the cleaned PDF. Pages it was unsure of are listed in
  `<folder>/review/<song>.json`.
- If a line fails, hover the red "failed" message for the reason. "OAuth session expired"
  or a login error means: run `claude` in a terminal, type `/login`, then click **Read
  notes** again.

### Playing
- The controls are ⏮ start, ⏪ back a bar, ⏯ play/pause, ⏩ forward a bar, ⏭ end.
  Keyboard: **Space**, **← →**, **Home/End**; for recordings also **T** (tab or recording) and
  **B** (a bar starts here).
- **Click a bar** on the tab to play from its nearest note. The page scrolls to follow
  playback. (Double-click a note to edit it: see [Editing notes](#editing-notes).)
- **BPM:** type a value and press Enter, or use ▲▼ or the arrow keys. Hold Shift to step
  by 5. It starts at the tempo printed on the tab, or 120.
- **Sound** chooses the guitar: nylon, steel, jazz, clean, muted, overdriven or distortion.
- Bars that haven't been read yet play as silence.

### Tuning
Click **Tuning** to choose a preset or set each string's open note (string 1 is the top
line of the tab). For images and Guitar Pro / MusicXML files the tuning changes the sound
and the exports, not how notes are read. Recordings are re-fretted for the new tuning.

| Preset | Notes (low to high) | Relative to standard |
|---|---|---|
| Standard | E A D G B E | none |
| Drop D | D A D G B E | only the low string lowered, E → D |
| Half step down (E♭) | E♭ A♭ D♭ G♭ B♭ E♭ | every string lowered a semitone |
| Whole step down (D) | D G C F A D | every string lowered a tone |
| Drop C | C G C F A D | whole step down, then the low string lowered another tone |
| Open G | D G D G B D | strummed open it plays a G chord |
| Open D | D A D F♯ A D | strummed open it plays a D chord |
| DADGAD | D A D G A D | Drop D, with the B and top E also lowered a tone |

### Editing notes
- **Double-click a note** on the tab to choose it: a box marks it, and a panel opens beside
  the tab. (A single click still plays from there.) Then, from the keyboard:

  | Key | Does |
  |---|---|
  | **0**–**9** | sets the fret; two digits quickly make 10–24 |
  | **x** | a dead note |
  | **Delete** | removes the note |
  | **← →** | the beat before or after (into the next bar at the end) |
  | **↑ ↓** | the string above or below, to type a note there |
  | **Alt+↑ ↓** | the same note on the string above or below: the fret is worked out |
  | **Alt+← →** | the note a 16th earlier or later (see below) |
  | **+ −** | the beat a note value longer or shorter (eighth ↔ quarter…) |
  | **H** | hear the beat as the tab plays it |
  | **R** | hear the beat in the recording, to compare |
  | **N**, **Shift+N** | the next or last place to check (see below) |
  | **Esc** | done |

  In an empty bar, typing a fret adds a beat for it. If a key can't do what it says (say the
  string already has a note there), the panel says why.
- **Undo and redo**: **⌘Z / Ctrl+Z** and **⇧⌘Z / Ctrl+Shift+Z** (or **Ctrl+Y**), or **↶ ↷** in the
  toolbar. They cover every change to notes, deleted bars, section titles, page breaks and
  bar lines. Adding files, and changing the tuning, Time, All notes or Notes by, start the
  history again: they can't be undone.
- **Moving a note in time** (Alt+← →) goes to the next 16th. Where it lands inside a beat,
  that beat is split; the beat it left, if nothing else is struck there, joins the one
  before. Lengths no single note value has are written as a note value and a rest. It
  stays within its bar, and not in bars with triplets.
- **N** steps through what's worth checking, in order: bars outlined in red (their beats
  don't add up), and with **Show velocity** ticked, notes heard quietly (the lightest grey),
  and with **Show confidence**, notes probably not played (reddish). The panel says which.
- **The panel** has the rest: length, dots, tuplet, rest, grace note, P.M. and let ring for the
  beat;
  a fret box per string with tie, hammer-on/pull-off, velocity, slide and bend; time signature and
  tempo for the bar; **♪ Hear beat**, **♪ Recording**, **+ Beat after**, **Delete beat**, and
  **Undo all edits to this bar**. ◀ ▶ move between beats.
- **Velocity** (Vel, 1–127) is how hard a note is played. In grey is the velocity it was heard
  at, which **Playback with velocity** plays. A number you type is always played, whether or
  not that's ticked, and with **Show velocity** the note is shaded by it; **N** no longer stops
  at it as quiet. Clear the box to go back to how it was heard.
- Edits apply straight away, and are kept when notes are read again. Recordings and Guitar
  Pro / MusicXML files are redrawn with them, so the tab always shows your version; bars may
  shift along as you change note lengths. Bars you've edited are tinted faintly. Images and
  PDFs can't be redrawn: there your edits show in blue and purple over the picture while a
  note is chosen.
- **Bars**: **right-click a bar** for what can be done to it: hear it in the recording, start
  a bar at the note clicked (**Insert bar line**, recordings), remove a bar line you set, a
  section title, a new line or a new page from it, delete it, undo your edits to it, or restore deleted bars. **Shift-click**
  bars to select several (from the one chosen): **Delete** deletes them, **R** plays them in
  the recording, and right-clicking one of them acts on all.
  - Deleting, titles, and new lines and pages are for recordings and Guitar Pro / MusicXML files,
    not yet images. Deleted bars close up and are numbered on from 1. All of these are kept
    in saved projects, and your note edits stay with their bars. In a Guitar Pro file, a
    note tied over from a deleted bar is struck afresh, and a title, tempo change or repeat
    sign in deleted bars moves to the bar beside them.
  - Section titles show above the bar and are written to Guitar Pro and MusicXML exports;
    titles already in a Guitar Pro file show there and can be changed or cleared.
- **Bar lines of a recording can be dragged**: point at one (it turns green), and drag it
  onto the note the bar should start with. It's the same as starting a bar there with **B**
  (see Tapping the bars, under [Transcribing recordings](#transcribing-recordings)): the bars
  after it follow on, up to your next marker. Dragging a bar line you set moves it; dragging
  one the transcriber placed puts your bar start where you drop it, and the bars around it
  are counted again from there. Two bars can't be merged into one, as a recording's bars
  follow the time signature: remove a bar line you set (right-click) instead.

### Exporting
Click **Export…**, enter a title, choose the first and last bar (as numbered on the
tab), then pick a format:
- **Image (.png):** those bars cut from the tab, with the title on top. Edits show in
  recordings and Guitar Pro / MusicXML files, but not in images and PDFs you added.
- **PDF (.pdf):** the same, on A4 pages numbered "Page x of y". Lines of tab are never
  split across pages; tick **PDF: respect page breaks** to start a new page at the page
  breaks you've set.
- **Guitar Pro (.gp):** opens in Guitar Pro 7/8, MuseScore 4 and TuxGuitar.
- **MusicXML (tab):** opens in most notation apps. MusicXML has no standard let-ring or
  palm-mute mark, so these are written as text that other apps may ignore.
- **MusicXML (notation + tab):** sheet music, with standard notation above the tab. Open
  it in MuseScore (free) to print it or save it as a PDF.
- **MIDI (.mid):** the notes as played, with the tempo and the chosen guitar sound, for
  any music app or DAW.

Bars not yet read export as rests.

### Saving projects
**Save project…** saves a `.tabplay.json` file. It holds your files, the notes read,
your edits, the tuning, BPM and sound. Open it with **Open project…**.

In Chrome and Edge, with the app opened at `localhost` (or https), it opens a save dialog, so you can choose the folder and file name. The
next save starts in the same folder. Other browsers ask for the file name, then download
it, to the downloads folder or wherever the browser asks.

### Limits
- 6-string guitar only. Images must be Songsterr-style tab (see Features), or magazine
  scans cleaned first. Reading PDFs
  from their text has been tuned on TuxGuitar exports only; others may fall back to being
  read as images.
- Recordings: one guitar; bars of 2, 3 or 4 beats, or 6/8, 9/8 and 12/8, usually chosen with
  Time (Auto rarely picks them). Playing techniques (bends, slides, hammer-ons, palm
  muting) aren't detected yet.
- Guitar Pro / MusicXML: repeats play straight through once, only the first voice is
  used. A notice says when this applies.

## License

TabPdfPlay is released under the MIT License: see [LICENSE](LICENSE).

It uses open-source components under their own licences, including alphaTab (MPL-2.0),
Basic Pitch (Apache-2.0), beat_this (MIT), PyTorch (BSD-3-Clause), ONNX Runtime (MIT),
piano_transcription_inference (MIT), the guitar model's weights (published as MIT; trained on
the GAPS recordings, which are CC BY-NC-SA 4.0; downloaded, not included here),
pdf.js (Apache-2.0), React (MIT), the Bravura music font (SIL OFL 1.1) and the Sonivox
soundfont (Apache-2.0). The transcription models were fitted on the GuitarSet dataset
(Xi et al., ISMIR 2018, CC BY 4.0). The full list, with licence texts, is in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and in the app under **About**. The list
is generated from the installed packages by `npm run notices`, which also runs
automatically before `npm run dev` and `npm run build`.

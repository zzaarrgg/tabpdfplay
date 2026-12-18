# Magazine scan cleaner

`scripts/clean-tab-scans.py` retouches scanned magazine tab so the app's local reader
(`PARSER=local`) can read it. It is a separate tool, not part of the app: the cleaned PDF
is added to the app like any other PDF. Run with uv (Python 3.11+):

    uv run scripts/clean-tab-scans.py "<Band - Song (Magazine YYYY-MM).pdf>" [--out <folder>] [--pages 1-3,7] [--debug <folder>]

Output goes to `D:/Teaching Tabs/processed magazine scans` unless `--out` is given.
Doubtful pages are printed and listed with reasons in `<out>/review/<song>.json`.
`--no-digits` and `--no-rhythm` turn off the digit network and the drawn rhythm.

## What it does to each page

1. Evens out the paper (yellowing, shadows, show-through) and straightens the page.
2. Finds the staves: 6 lines is guitar tab, 4 wide-spaced lines is bass tab, 5 is notation.
   A crowded top string, or a line cut short at one end, is still found.
3. Reads the rhythm and rests from the notation above each tab staff (`tab_rhythm.py`).
   The staff nearest the tab is used, not a vocal staff. The whole song picks the bar
   length, and every bar is checked to add up; without notation it falls back to the
   spacing of the frets.
   - **Triplets:** printed 3s and 6s, with or without a bracket, become a bracket under
     the tab, which the reader reads.
   - **Grace notes:** drawn as a short stem with a stroke through it. They take no time
     from the bar, so bars with a bend grace note now add up.
4. Removes notation, chord boxes, photos and solid graphics; keeps tab, lyrics and text.
5. Flattens each tab staff, lifts the frets off the string lines and redraws the lines in
   light grey. A small network (`tab_digits.py`, `tab-digits.onnx`) reads each digit in
   the untouched scan and sets the ones it is sure of in clean type; the rest stay as
   printed and are reported as CHECK.
6. Adds a blank clef box left of each staff, crops, and scales every page to the same
   string spacing (sized so the app's 2x PDF drawing gets the pixels 1:1).
7. Draws the rhythm under each staff the way Guitar Pro does.
8. **Hammer-ons and pull-offs** (`tab_slurs.py`): a slur over a run, or a letter H or P
   between two frets, is redrawn as a small arc from each fret to the next.
9. **Slides** (`tab_slurs.py`): a slanted stroke on a string (with or without a slur), or a
   letter S between two frets, is redrawn as a short "/" or "\" between them, or as one long
   stroke if they are far apart. A stroke with a fret at one end only becomes a slide in from
   below or out downwards. The app has no slides out upwards or in from above, so those are
   left as printed.
10. **Bends** (`tab_bends.py`): an arrow with its size above it, or a fret with the fret it is
   bent to in brackets (13 BU (15), BD, PB, RP), becomes one note with an arrow up over the
   staff, its size, and a small arrow down for a release. Held bends are tied notes. The app
   has no pre-bends, so those become ordinary bends.

## Text layer

`tab_text.py` adds what was read as a hidden layer, so the app opens a cleaned PDF with its PDF text
reader (`shared/src/pdf`) and not from the image. `--no-text` leaves it out. The page looks the same.

- That reader expects a TuxGuitar PDF, so under the page image there are string and bar lines, a small
  notation staff (heads, stems, beams, rests, triplet brackets) and strokes for hammer-ons, slides and
  bends. Over it, as invisible text, are the frets, bend sizes and the page's words (Windows OCR).
- A grace note is a small head on a short stem with a slanted stroke through it, the sign the reader looks for.
- Over the 11 songs it reads as well as the image route or better: frets 87.9% (image 87.8%), rhythm 76.9%
  (76.8%), bars that add up 1184/1267 (1109/1276), hammer-ons 353/459 (354/458), guitar lines only. Score it
  with `compare-tab-to-gp.py --text`, against the image with `--guitar`.
- Limits of the reader: a grace note that is only held (whammy bar passages) is left out, a chord where only some
  notes are held loses those (CHECK lists the bends and hammer-ons lost with them), and there are no
  confidence flags. Bass staves get frets as text but no lines, as each would start a new track.

## Helper scripts

| Script | Use |
|---|---|
| `find-magazine-songs.py` | Which pages of a magazine hold tab, and which mention a song (Windows OCR) |
| `cut-magazine-song.py` | Copy one song's pages (or part of a page: `67:0.76-0.95` top-bottom, `3:0-1:0.5-1` also left-right) into its own PDF |
| `compare-tab-to-gp.py` | Read a cleaned PDF with the local reader and score it against the song's Guitar Pro file: pitches, rhythm gaps, hammer-ons, slides, bends; writes a PDF report with flags boxed |
| `sort-tab-misses.py` | Sort flagged beats into misread, doubtful, or a real difference in transcription |
| `review-tab-misses.py` | An HTML page for labelling a sample of those beats by hand |
| `train-tab-digits.py` | Train the digit network (collect on Windows, train in WSL with PyTorch ROCm, export ONNX) from digits where the reader and Guitar Pro agree |
| `check-tab-regression.py` | Check passages once misread (`tab-regression.json`) are still read right |

## Results on 11 songs (2026-12-16)

Six Guitar World and five Total Guitar songs, scored against Guitar Pro files.

- **Frets:** 80-94% of beats have the same pitches as Guitar Pro or a variation of the
  chord. Most of the rest are real differences between the two transcriptions (another
  number of strums, a beat Guitar Pro lacks), not misreads: Claude checked 128 random
  ones against the scan and found 2 misreads (since fixed). Cherub Rock against frets checked
  by eye: 99.7%.
- **Digit fix (2026-12-15):** before the network, 2s were read as 9s, 5s as 3s, two-digit
  frets split, and lifting string lines broke 5s, 6s and 8s. Ed's 32 labels confirmed
  the sorting in 27 of 27 firm cases and found four more bugs, since fixed.
- **Rhythm:** bars that add up went from 1018 to 1141 of 1525 with triplets, and to 1316
  with grace notes (1321 with slides, whose signs no longer get in the way, and 1344 with bends). Gaps between beats matching Guitar Pro: 70% to 77%.
- **Hammer-ons and pull-offs:** 347 of the 452 in the Guitar Pro files are now read (none
  before). Many slurs in the magazines aren't in the Guitar Pro files and vice versa.
- **Slides:** 149 of the 188 slides to the next fret in the Guitar Pro files are now read (81
  before). Most of the rest aren't printed in the magazine. Claude compared all 423
  slides found with the scans: about 11 are false. Slides out of a note: 12 of 63 (11 before);
  most of those aren't printed either.
- **Bends:** 291 of the 367 in the Guitar Pro files are now read (none before), 235 of them
  with the same size; the files often differ from the print. Claude compared all 471 bends
  found with the scans: about 2 are false and 8 have the wrong size.
- **Regression set:** 75 of 77 passages read right. One now expects the bent fret (12) rather
  than the bracketed one it is bent to (14).

## Results on the other 41 songs (2026-12-16)

146 pages, mostly Total Guitar, many of them a riff or the main parts only. Two more songs
in the list (Icky Thump, Space Oddity in the Beginner's Special) have no tab printed.

- **Frets:** 80% of beats have the same pitches as Guitar Pro or a variation of the chord; 86%
  without Bohemian Rhapsody, which is printed as a solo guitar version.
- **Rhythm:** 1601 of 1808 bars add up (89%).
- **To check:** 53 pages where notes may be wrong, 63 more where only a rhythm or bend is in doubt.
- Strings cut to pieces by frets, pages with bass tab only, and files that give the page in
  pixels were handled wrongly at first; a check of where the staves are on all 345 pages showed
  that the first fix changes only the four tab lines it was meant for.

## Second labelling round (2026-12-18)

Ed labelled 41 beats of the 41 new songs. Most misreads were two digits seen as one: a string line
through a 12 or 14 (Paranoid in Circus), or small type. The digit finder now cuts boxes too wide for
one digit, and string names printed after the clef are removed. The network was retrained on all 52
songs plus 396 digits read by eye (`scripts/tab-digit-labels.json`). On Ed's digits, with a network
trained without them, it went from 84.6% to 96.9% right; unsure digits over the 52 songs went from 195 to 20; and
Paranoid from 48% to 86% of beats matching Guitar Pro. Regression set unchanged at 75/77.

## Still wrong

- The rhythm of 12/8 songs (Boom Boom): four quarter notes to a bar are assumed.
- Trills, pick scrapes, harmonics and whammy bar parts (Satch Boogie) get a wrong rhythm or none.

- Groups of 5 and 7, and 4:3 or 2:3 groups, are drawn as plain notes.
- Bends: a release part of the way, or a bend in two steps, is simplified; 1 1/2 in small
  type is read as full; one arrow from several strings often bends only the top one; a bend
  that starts on the line before is missed.
- About 35 slides up out of a note are read as slides to the next note on that string, however
  far off; a few down into a note are not read. The app has no sign for either.
- A round bracket close to its fret (Comfortably Numb), or a triangle or diamond round a fret,
  is now and then taken for a slide. A letter S at the end of a line, or on a bar line, can be missed.
- A note can hold one slide: one that is slid into and out of keeps only the second.
- Some muted chords with only x heads are missed; pages bent at the edge leave string
  lines in the last bar.

Before-copies of each change are kept in `processed magazine scans/review/before <change> <date>`.

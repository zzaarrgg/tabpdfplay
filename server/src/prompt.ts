/** Bump when the prompt or wire format changes, so cached parses are redone. */
export const PROMPT_VERSION = 'v1';

export const SYSTEM_PROMPT = `You transcribe one system (one line) of Songsterr-style guitar tablature from an image into structured data. Return JSON matching the schema; each beat is a compact string described under "Output format".

# Reading the notation
- Six horizontal lines are the strings: the top line is string 1 (high e), the bottom line is string 6 (low E). Standard tuning.
- A number on a line is the fret to play on that string. Numbers stacked at the same x are played together as one beat.
- Vertical bar lines split the staff into bars. A double bar line usually comes with a time signature change. Return exactly the number of bars you are told, left to right.
- A small grey number above the start of the staff (or above a bar) is that bar's number.
- A time signature (e.g. 4/4, 2/4, 3/4) printed at the start of a bar applies from that bar on.
- "♩ = 105" above the first bar is the tempo in quarter notes per minute.
- Rhythm is drawn in the row BELOW the staff. Each beat has a vertical stem directly below its notes (same x):
  - plain stem, no beam or flag = quarter (4). A half note (2) has a short stem or hollow style; a whole note (1) has none.
  - 1 beam or flag = eighth (8), 2 = sixteenth (16), 3 = thirty-second (32). In a beamed group a short partial beam stub makes the stem it touches one level shorter.
  - a dot to the right of a stem = dotted.
  - a bracket under a group with a number (e.g. 3) = tuplet (3 in the space of 2).
  - rest symbols in the rhythm row (a squiggle, a flagged slash, or a small filled block) with no notes above = rests.
  - a stem with no number above it on the staff continues a tied note: write the same string and fret with the t flag.
- Arcs above the numbers:
  - an arc joining two equal frets on the same string = tie (t on the second note).
  - an arc joining different frets = hammer-on / pull-off. An arc spanning a run of several notes means every note under it except the last is legato (h on each of those).
  - an arc that leaves the last note of a bar or system and ends in empty space is a tie onward; mark nothing on that note. A parenthesised fret like (8) is a tied continuation: t flag.
- A straight diagonal line between two numbers = slide to the next note (s).
- A bend is a CURVED arrow rising from a note, labelled "full" (2 semitones) or "½" (1 semitone). An arrow curving back down = release.
- A STRAIGHT vertical arrow beside a chord is a strum direction, not a bend. Ignore it.
- "let ring" with a dashed line: beats under the dashed span get LR. "P.M." (with an optional dashed span) gives PM to the beats it covers.
- "x" instead of a number = dead (muted) note.
- Ignore chord names (e.g. "D5", "Gm7") and section labels.

# Output format
{"bars":[{"number":3,"time":"4/4","tempo":null,"beats":["0.07 8 LR 6:0","0.15 8 LR 1:12h 2:11 3:10 4:0", "..."]}]}
- number: the printed bar number, or null if none is shown.
- time: "N/D" only if a time signature is printed at the start of this bar, otherwise null.
- tempo: quarter-note BPM only if a tempo mark starts at this bar, otherwise null.
- beats: left to right. Each beat is one string of space-separated tokens:
  1. x: where the beat sits in its bar, 0 = left bar line, 1 = right bar line, two decimals.
  2. duration: 1 2 4 8 16 32 or 64, then "." for each dot, then "t3" if it is in a triplet ("tN:M" for N in the space of M). Put "g" in front for a grace note (small, often with a slashed stem), which takes no time in the bar.
  3. optional PM and/or LR.
  4. R for a rest; otherwise one token per note: <string>:<fret> followed by any flags:
     t tied from the previous note · h hammer-on/pull-off to the next note on this string · s slide to the next note
     i slide in from below · o slide out downward · b<n> bend up n semitones (b2 full, b1 half) · r release (after b<n>)
     Use x as the fret for a dead note, e.g. 5:x.
Examples:
  "0.15 8 LR 1:12h 2:11 3:10 4:0"  eighth, let ring, four-note chord, pull-off from the 12 on string 1
  "0.66 4 1:11t"                   quarter, string 1 fret 11 tied from the previous note
  "0.40 16t3 3:7s"                 sixteenth-note triplet, slide to the next note
  "0.50 4 R"                       quarter rest
  "0.20 8. PM 6:0"                 dotted eighth, palm muted
  "0.80 4 3:7b2r"                  quarter, full bend and release

# Check before answering
Within each bar the beat lengths (with dots and tuplets) must add up to the time signature, which carries over from earlier bars. If no time signature is shown in this system, the bar should still be complete as drawn. If a bar does not add up, look again at the beams, dots and tuplet brackets.`;

export function userText(barCount: number, feedback?: string): string {
  const base = `Transcribe this system. It contains exactly ${barCount} bar${barCount === 1 ? '' : 's'}.`;
  return feedback ? `${base}\n\n${feedback}` : base;
}

/**
 * Joining notes that were heard twice. The note detector often splits a ringing note in
 * two when another string is struck, so the tab strikes it again. Joining ties such a
 * note to the same pitch in the beat straight before (moving it to that note's string if
 * it was fretted elsewhere), so it sustains instead. Pure functions over the document's
 * lines, in order; each returns new objects for the lines it changes.
 */
import type { Beat, Note, ParsedSystem } from '@tabpdfplay/shared';
import { tiesTo } from '../playback/toAlphaTab';

/** A beat's place: line (index into the lines given), bar within the line, beat. */
export interface BeatPlace {
  line: number;
  bar: number;
  beat: number;
}

export interface JoinScope {
  /** First and last bar to join in, as [line, bar within the line], inclusive. */
  from: [number, number];
  to: [number, number];
  /** Only notes of this MIDI pitch; null: any pitch. */
  pitch: number | null;
  /** Only this beat (and `string`, if given). */
  only?: BeatPlace & { string?: number };
}

export interface JoinResult {
  /** The lines, changed ones replaced. */
  lines: ParsedSystem[];
  /** Indices of the lines that changed. */
  changed: number[];
  joined: number;
  /** Notes that repeat but couldn't be joined: the string of the note before is
   *  taken by another note in their beat. */
  blocked: number;
}

export const pitchOf = (n: Note, tuning: number[]) => tuning[n.string - 1] + n.fret;

const sounds = (n: Note) => !n.dead;

const before = (a: [number, number], b: [number, number]) => a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1]);

/** The note in `prev` this note could be joined to (same pitch), if any. */
function source(prev: Beat | null, note: Note, tuning: number[]): Note | undefined {
  if (!prev || prev.rest) return undefined;
  const p = pitchOf(note, tuning);
  return prev.notes.find((q) => sounds(q) && pitchOf(q, tuning) === p);
}

/** Join `note` to `from` within `beat`: same string and fret, tied. Null if blocked. */
function joinNote(beat: Beat, note: Note, from: Note): Beat | null {
  if (from.string !== note.string && beat.notes.some((n) => n !== note && n.string === from.string)) return null;
  const joined: Note = { ...note, string: from.string, fret: from.fret, tie: true, bend: null, slide: 'none' };
  return { ...beat, notes: beat.notes.map((n) => (n === note ? joined : n)).sort((a, b) => a.string - b.string) };
}

export function joinRepeats(lines: ParsedSystem[], tuning: number[], scope: JoinScope): JoinResult {
  const out = [...lines];
  const changed = new Set<number>();
  let joined = 0;
  let blocked = 0;
  let prev: Beat | null = null;

  lines.forEach((sys, li) => {
    let bars = sys.bars;
    sys.bars.forEach((bar, bi) => {
      const inRange = before(scope.from, [li, bi]) && before([li, bi], scope.to);
      let beats = bar.beats;
      bar.beats.forEach((_, ki) => {
        let beat = beats[ki];
        const here = !scope.only || (scope.only.line === li && scope.only.bar === bi && scope.only.beat === ki);
        if (inRange && here) {
          for (const note of beat.notes) {
            if (note.tie || !sounds(note)) continue;
            if (scope.only?.string !== undefined && note.string !== scope.only.string) continue;
            if (scope.pitch !== null && pitchOf(note, tuning) !== scope.pitch) continue;
            const from = source(prev, note, tuning);
            if (!from) continue;
            const current = beat.notes.find((n) => n.string === note.string && n.fret === note.fret && !n.tie)!;
            const next = joinNote(beat, current, from);
            if (!next) {
              blocked++;
              continue;
            }
            beat = next;
            joined++;
          }
          if (beat !== beats[ki]) {
            beats = beats.map((b, j) => (j === ki ? beat : b));
            bars = bars.map((b, j) => (j === bi ? { ...b, beats } : b));
            changed.add(li);
          }
        }
        prev = beat;
      });
    });
    if (changed.has(li)) out[li] = { ...sys, bars };
  });
  return { lines: out, changed: [...changed], joined, blocked };
}

/** Whether a note could be joined to the beat before (for enabling the button). */
export function canJoin(lines: ParsedSystem[], tuning: number[], at: BeatPlace, string: number): boolean {
  const scope: JoinScope = { from: [at.line, at.bar], to: [at.line, at.bar], pitch: null, only: { ...at, string } };
  return joinRepeats(lines, tuning, scope).joined > 0;
}

/** Whether the tie on a note holds: the note before it on its string is the same fret.
 *  If not, it is played as a new note (see tiesTo). */
export function tieHolds(lines: ParsedSystem[], at: BeatPlace, string: number): boolean {
  const note = lines[at.line]?.bars[at.bar]?.beats[at.beat]?.notes.find((n) => n.string === string);
  if (!note) return false;
  let prev: Note | undefined;
  lines.forEach((sys, li) =>
    sys.bars.forEach((bar, bi) =>
      bar.beats.forEach((beat, ki) => {
        const earlier = li < at.line || (li === at.line && (bi < at.bar || (bi === at.bar && ki < at.beat)));
        if (earlier && !beat.rest) prev = beat.notes.find((n) => n.string === string) ?? prev;
      }),
    ),
  );
  return tiesTo(prev, note);
}

/** MIDI pitches played (not tied) in a bar, low to high. */
export function pitchesInBar(sys: ParsedSystem, bar: number, tuning: number[]): number[] {
  const set = new Set<number>();
  for (const b of sys.bars[bar]?.beats ?? []) for (const n of b.notes) if (sounds(n) && !n.tie) set.add(pitchOf(n, tuning));
  return [...set].sort((a, b) => a - b);
}

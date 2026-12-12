/**
 * Pure edit operations on a parsed system (one line of tab). Each returns a new object,
 * leaving the input untouched, so React state updates and "revert" stay simple.
 */
import type { Bar, Beat, Duration, Note, ParsedSystem, Slide } from '@tabpdfplay/shared';

/** A system with no notes read yet, so an unparsed line can still be edited. */
export function emptySystem(barCount: number): ParsedSystem {
  return {
    bars: Array.from({ length: barCount }, () => ({ number: null, timeSignature: null, tempo: null, beats: [] })),
  };
}

export function updateBar(sys: ParsedSystem, bar: number, fn: (b: Bar) => Bar): ParsedSystem {
  return { bars: sys.bars.map((b, i) => (i === bar ? fn(b) : b)) };
}

export function updateBeat(sys: ParsedSystem, bar: number, beat: number, fn: (b: Beat) => Beat): ParsedSystem {
  return updateBar(sys, bar, (b) => ({ ...b, beats: b.beats.map((bt, j) => (j === beat ? fn(bt) : bt)) }));
}

/** Beats must be either a rest or have notes; keep that true after any change. */
function normalise(beat: Beat): Beat {
  if (beat.notes.length) return { ...beat, rest: false };
  return { ...beat, rest: true, grace: false };
}

/**
 * Set the note on `string` from what the user typed: "" removes it, "x" makes a dead note,
 * a number sets the fret. Anything else is ignored (returns the beat unchanged).
 */
export function setFret(beat: Beat, string: number, input: string): Beat {
  const text = input.trim().toLowerCase();
  const others = beat.notes.filter((n) => n.string !== string);
  if (text === '') return normalise({ ...beat, notes: others });

  let fret: number;
  let dead = false;
  if (text === 'x') {
    fret = 0;
    dead = true;
  } else if (/^\d{1,2}$/.test(text) && Number(text) <= 30) {
    fret = Number(text);
  } else {
    return beat;
  }
  const existing = beat.notes.find((n) => n.string === string);
  const note: Note = existing
    ? { ...existing, fret, dead }
    : { string, fret, dead, tie: false, legato: false, slide: 'none', bend: null };
  const notes = [...others, note].sort((a, b) => a.string - b.string);
  return normalise({ ...beat, notes });
}

export function updateNote(beat: Beat, string: number, patch: Partial<Omit<Note, 'string'>>): Beat {
  return { ...beat, notes: beat.notes.map((n) => (n.string === string ? { ...n, ...patch } : n)) };
}

export function setRest(beat: Beat, rest: boolean): Beat {
  // Making a beat a rest clears its notes; un-resting an empty beat is a no-op.
  return rest ? { ...beat, rest: true, grace: false, notes: [] } : beat;
}

export function setRhythm(
  beat: Beat,
  patch: Partial<Pick<Beat, 'dots' | 'tuplet'>> & { duration?: Duration },
): Beat {
  return { ...beat, ...patch };
}

/** Insert a quarter-length rest after `beat` (or at the start of an empty bar), placed
 *  halfway to the next beat so it can be clicked on the image. */
export function insertBeatAfter(sys: ParsedSystem, bar: number, beat: number | null): { system: ParsedSystem; index: number } {
  const b = sys.bars[bar];
  const at = beat === null ? 0 : beat + 1;
  const prev = beat === null ? null : b.beats[beat];
  const next = b.beats[at];
  const x0 = prev?.x ?? 0;
  const x1 = next?.x ?? 1;
  const inserted: Beat = {
    x: Math.round(((x0 + x1) / 2) * 100) / 100,
    duration: prev?.duration ?? 4,
    dots: 0,
    tuplet: prev?.tuplet ?? null,
    rest: true,
    palmMute: false,
    letRing: false,
    notes: [],
  };
  const beats = [...b.beats.slice(0, at), inserted, ...b.beats.slice(at)];
  return { system: updateBar(sys, bar, (bb) => ({ ...bb, beats })), index: at };
}

export function deleteBeat(sys: ParsedSystem, bar: number, beat: number): ParsedSystem {
  return updateBar(sys, bar, (b) => ({ ...b, beats: b.beats.filter((_, j) => j !== beat) }));
}

/** Index of the beat nearest fraction `x` across the bar, or null if it has none. */
export function nearestBeat(bar: Bar | null, x: number): number | null {
  if (!bar || !bar.beats.length) return null;
  let best = 0;
  bar.beats.forEach((b, i) => {
    if (Math.abs(b.x - x) < Math.abs(bar.beats[best].x - x)) best = i;
  });
  return best;
}

export const SLIDES: { value: Slide; label: string }[] = [
  { value: 'none', label: '—' },
  { value: 'toNext', label: 'to next' },
  { value: 'inBelow', label: 'in ↗' },
  { value: 'outDown', label: 'out ↘' },
];

/** Bend menu options, as "semitones/release" keys. */
export const BENDS: { key: string; label: string; bend: Note['bend'] }[] = [
  { key: '', label: '—', bend: null },
  { key: '1', label: '½', bend: { semitones: 1, release: false } },
  { key: '2', label: 'full', bend: { semitones: 2, release: false } },
  { key: '1r', label: '½ + release', bend: { semitones: 1, release: true } },
  { key: '2r', label: 'full + release', bend: { semitones: 2, release: true } },
];

export function bendKey(bend: Note['bend']): string {
  return bend ? `${bend.semitones}${bend.release ? 'r' : ''}` : '';
}

/** An edited bar on a rebuilt line: its number from the new bar, its time signature and tempo
 *  too unless the user changed them, and its beats moved across as the unedited beats moved
 *  from `original` to `fresh`. */
export function moveBeats(edit: Bar, original: Bar, fresh: Bar): Bar {
  const from = [0, ...original.beats.map((b) => b.x), 1];
  const to = [0, ...fresh.beats.map((b) => b.x), 1];
  const same = from.length === to.length;
  const move = (x: number) => {
    if (!same) return x;
    let i = 0;
    while (i + 2 < from.length && from[i + 1] <= x) i++;
    const span = from[i + 1] - from[i];
    return span > 0 ? to[i] + ((x - from[i]) / span) * (to[i + 1] - to[i]) : to[i];
  };
  return {
    ...edit,
    number: fresh.number,
    timeSignature: edit.timeSignature?.join() === original.timeSignature?.join() ? fresh.timeSignature : edit.timeSignature,
    tempo: edit.tempo === original.tempo ? fresh.tempo : edit.tempo,
    beats: edit.beats.map((b) => ({ ...b, x: move(b.x) })),
  };
}

/**
 * Pure edit operations on a parsed system (one line of tab). Each returns a new object,
 * leaving the input untouched, so React state updates and "revert" stay simple.
 */
import { DURATIONS, beatLength, type Bar, type Beat, type Duration, type Note, type ParsedSystem, type Slide } from '@tabpdfplay/shared';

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

/** Set how hard the note on `string` is played (MIDI velocity, 1-127) from what was typed;
 *  empty goes back to how it was heard. Anything else leaves the beat as it is. */
export function setVelocity(beat: Beat, string: number, input: string): Beat {
  const text = input.trim();
  if (text !== '' && !(/^\d{1,3}$/.test(text) && Number(text) >= 1 && Number(text) <= 127)) return beat;
  return {
    ...beat,
    notes: beat.notes.map((n) => {
      if (n.string !== string) return n;
      const { playVelocity: _, ...rest } = n;
      return text === '' ? rest : { ...rest, playVelocity: Number(text) };
    }),
  };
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

/** The beat one step longer (`dir` 1: half → whole) or shorter (-1), keeping its dots and
 *  tuplet; unchanged at the longest and shortest. */
export function changeLength(beat: Beat, dir: 1 | -1): Beat {
  const i = DURATIONS.indexOf(beat.duration) - dir;
  return i < 0 || i >= DURATIONS.length ? beat : { ...beat, duration: DURATIONS[i] };
}

/**
 * Move the note on string `from` to string `to`, keeping its pitch: the fret changes by the
 * strings' tuning. Returns why not if it can't: that string has a note already, or the
 * fret would be off the neck.
 */
export function moveToString(beat: Beat, from: number, to: number, tuning: number[], frets = 24): Beat | string {
  const note = beat.notes.find((n) => n.string === from);
  if (!note) return 'No note on that string';
  if (to < 1 || to > tuning.length) return 'No string there';
  if (beat.notes.some((n) => n.string === to)) return 'That string already has a note here';
  const fret = note.dead ? 0 : note.fret + tuning[from - 1] - tuning[to - 1];
  if (fret < 0 || fret > frets) return `That pitch isn't on the ${to === 1 ? 'top' : 'next'} string`;
  const notes = [...beat.notes.filter((n) => n !== note), { ...note, string: to, fret }].sort((a, b) => a.string - b.string);
  return { ...beat, notes };
}

/** Lengths in 256ths of a whole note: the shortest beat, a dotted... 64th, is whole in it. */
const UNIT = 256;
/** How far a note is nudged: a 16th. */
const NUDGE = UNIT / 16;
/** Every length one beat can have (no tuplet), longest first. */
const SINGLE = DURATIONS.flatMap((d) => [0, 1, 2].map((dots) => ({ duration: d, dots, len: (UNIT / d) * (2 - 1 / 2 ** dots) }))).sort(
  (a, b) => b.len - a.len,
);

/** A length as beats: one if it can be, else the longest that fits, then the rest. */
function express(len: number): { duration: Duration; dots: number; len: number }[] | null {
  const out: { duration: Duration; dots: number; len: number }[] = [];
  while (len > 0) {
    const fit = SINGLE.find((s) => s.len <= len);
    if (!fit) return null;
    out.push(fit);
    len -= fit.len;
  }
  return out;
}

/**
 * Move the note on `string` in beat `beat` a 16th earlier (`dir` -1) or later (1), to the
 * next 16th if it isn't on one. It joins a beat starting there, or the beat it lands in is
 * split; the beat it left, if it has no notes now, joins the beat before. Beats keep their
 * notes' lengths as the time to the next beat, written as rests where one beat can't be that
 * long. Returns the bar and the moved note's beat, or why it can't move.
 */
export function nudgeNote(bar: Bar, beat: number, string: number, dir: -1 | 1): { bar: Bar; beat: number } | string {
  const note = bar.beats[beat]?.notes.find((n) => n.string === string);
  if (!note) return 'No note there';
  if (bar.beats.some((b) => b.tuplet)) return "Notes can't be nudged in a bar with triplets or other tuplets";
  let t = 0;
  const events = bar.beats.map((b) => {
    const e = { onset: t, beat: b, notes: b.notes, moved: false };
    t += Math.round(beatLength(b) * UNIT);
    return e;
  });
  const end = t;
  const from = events[beat].onset;
  const to = dir > 0 ? Math.floor(from / NUDGE) * NUDGE + NUDGE : Math.ceil(from / NUDGE) * NUDGE - NUDGE;
  if (to < 0 || to >= end) return "Notes can't be nudged across the bar line";

  events[beat] = { ...events[beat], notes: events[beat].notes.filter((n) => n !== note) };
  const at = events.findIndex((e) => e.onset === to);
  if (at >= 0) {
    if (events[at].notes.some((n) => n.string === string)) return 'That string already has a note there';
    events[at] = { ...events[at], notes: [...events[at].notes, note].sort((a, b) => a.string - b.string), moved: true };
  } else {
    const within = events.findLastIndex((e) => e.onset < to);
    const host = events[within].beat;
    events.splice(within + 1, 0, {
      onset: to,
      beat: { ...host, rest: false, notes: [], tuplet: null },
      notes: [note],
      moved: true,
    });
  }
  // The beat left behind joins the one before, unless it was a rest anyway or starts the bar.
  const left = events.findIndex((e) => e.beat === bar.beats[beat]);
  if (left > 0 && !events[left].notes.length) events.splice(left, 1);

  // Positions across the bar for new beats: between the beats either side, by time.
  const known = bar.beats.map((b, i) => ({ onset: Math.round(bar.beats.slice(0, i).reduce((s, x) => s + beatLength(x) * UNIT, 0)), x: b.x }));
  const xAt = (onset: number) => {
    const same = known.find((k) => k.onset === onset);
    if (same) return same.x;
    const before = known.findLast((k) => k.onset < onset) ?? { onset: 0, x: 0 };
    const after = known.find((k) => k.onset > onset) ?? { onset: end, x: 1 };
    return Math.round((before.x + ((onset - before.onset) / (after.onset - before.onset)) * (after.x - before.x)) * 100) / 100;
  };

  const beats: Beat[] = [];
  let moved = -1;
  for (const [i, e] of events.entries()) {
    const len = (events[i + 1]?.onset ?? end) - e.onset;
    const pieces = express(len);
    if (!pieces) return "This bar's rhythm can't be written with the note moved";
    if (e.moved) moved = beats.length;
    let onset = e.onset;
    pieces.forEach(({ duration, dots, len: l }, k) => {
      const notes = k ? [] : e.notes;
      beats.push({ ...e.beat, duration, dots, x: xAt(onset), notes, rest: !notes.length });
      onset += l;
    });
  }
  return { bar: { ...bar, beats }, beat: moved };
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

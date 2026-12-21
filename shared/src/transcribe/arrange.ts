/**
 * Turn what was heard (detection.ts) into bars of tab: snap notes to the beat grid,
 * choose note lengths, rests, triplets and ties, then choose strings and frets.
 *
 * Positions are counted in ticks, 24 per quarter note, so 32nds (3 ticks) and
 * eighth-note triplets (8 ticks) land on whole numbers.
 *
 * The metre is simple (n/4: quarter-note beats of 24 ticks, each straight sixteenths or
 * a triplet beat, whichever fits its notes better) or compound (6/8, 9/8, 12/8:
 * dotted-quarter beats of 36 ticks, in eighths, or finer where needed). It is chosen
 * by how well the notes fit each way of counting, or set by the user, who can also ask
 * for beats twice as long (the same music counted more slowly, in shorter note values).
 */
import type { Bar, Beat, Duration, Note } from '../model.ts';
import type { Detection, DetectedNote } from './detection.ts';
import { beatPosition, buildGrid, tempoMarks, timeAtBeat, type BeatGrid } from './grid.ts';
import { placeBars, SIXTEENTH, type BarLength } from './bars.ts';
import { fretChords, type Position } from './fretting.ts';
import { findMetre } from './metre.ts';
import { dropUnlikely, noteChances } from './likely.ts';
import { joinRepeats } from './repeats.ts';

const QUARTER = 24; // ticks per quarter note
const EIGHTH = QUARTER / 2;
const MIN_NOTE_SECONDS = 0.04;
const MAX_NOTES = 6;

export interface ArrangeOptions {
  /** MIDI note per string, string 1 (high e) first. */
  tuning: number[];
  /** Time signature to write, e.g. [12, 8] or [4, 4]; chosen from the notes if absent.
   *  n/4 is simple time; 6/8, 9/8 and 12/8 are compound. */
  timeSignature?: [number, number];
  /** Count beats twice as long as the level found (every other beat). */
  slowerBeat?: boolean;
  /** Keep notes heard twice (see repeats.ts) instead of joining them to the note before. */
  keepRepeats?: boolean;
  /** Keep notes that probably weren't played (see likely.ts) instead of leaving them out. */
  keepUnlikely?: boolean;
  /** Use the beat tracker's beats as they are, instead of re-tracking (retrack.ts). */
  trackerBeats?: boolean;
  maxFret?: number;
  /** First beats of bars tapped by the user: runs of times in seconds, each tapped in one
   *  go. Bar lines go there, and follow on regularly up to the next one (bars.ts); the notes
   *  keep their timing. Absent: bars follow the bar starts heard. */
  barTaps?: number[][];
  /** Earlier taps and the bar lengths they gave, as an Arrangement gave them. */
  placedTaps?: number[];
  barLengths?: BarLength[];
  /** Bar starts the user set exactly, with the cursor on a note, in seconds. */
  barStarts?: number[];
  /** Stretches whose bars were deleted, in seconds. After the first of the user's bar starts,
   *  bars end and start at their edges, so nothing next to them is lost or comes back. */
  cuts?: [number, number][];
}

/** Beats per bar, and whether each beat is a dotted quarter (compound) or a quarter. */
export interface Metre {
  beatsPerBar: number;
  compound: boolean;
}

export function timeSignatureOf(m: Metre): [number, number] {
  return m.compound ? [m.beatsPerBar * 3, 8] : [m.beatsPerBar, 4];
}

/** The metre of a time signature the arranger can write, or null. */
export function metreOf(ts: [number, number]): Metre | null {
  const [n, d] = ts;
  if (d === 4 && n >= 1 && n <= 7) return { beatsPerBar: n, compound: false };
  if (d === 8 && n % 3 === 0 && n >= 6 && n <= 12) return { beatsPerBar: n / 3, compound: true };
  return null;
}

/** Time signatures offered for recordings. */
export const TIME_SIGNATURES: [number, number][] = [[2, 4], [3, 4], [4, 4], [6, 8], [9, 8], [12, 8]];

/** Where a written bar falls in the recording and on the timeline. */
export interface BarPlace {
  /** Seconds at evenly spaced points through the bar (its beats, or eighths or
   *  sixteenths if it isn't made of whole beats as found), then where it ends. */
  times: number[];
  /** Start and end in ticks. A recording's ticks don't depend on its bar lines. */
  start: number;
  end: number;
  /** The user tapped this bar's first beat. */
  tapped: boolean;
  /** The usual time signature here, if this bar was left another length between the user's
   *  bar starts. */
  usual?: [number, number];
}

export interface Arrangement {
  bars: Bar[];
  places: BarPlace[];
  /** The usual time signature written, and whether it was chosen from the notes. */
  timeSignature: [number, number];
  autoTimeSignature: boolean;
  /** Quarter notes per beat: 1, or 1.5 in compound time. */
  beatQuarters: number;
  /** Time in seconds where bar 0 starts in the recording. */
  startTime: number;
  /** The taps as placed on the timeline, and the usual bar lengths they gave (see bars.ts):
   *  to be given back as `placedTaps` and `barLengths`, so that they stay put. */
  placedTaps: number[];
  barLengths: BarLength[];
  /** Information for the user, e.g. notes left out. */
  warnings: string[];
}

/** A chord: notes that start on the same tick. */
/** A note heard, with its chance of having been played if the model could judge it. */
type Heard = DetectedNote & { chance?: number };

interface Event {
  tick: number;
  notes: Heard[];
  /** Tick where the longest note ends. */
  endTick: number;
  /** Seconds: first note's start, and the longest note's end. */
  start: number;
  end: number;
}

/** The time signature of a bar `ticks` long: quarters if whole, else eighths or sixteenths. */
export function barSignature(ticks: number, compound: boolean): [number, number] {
  if (!compound && ticks % QUARTER === 0) return [ticks / QUARTER, 4];
  return ticks % EIGHTH === 0 ? [ticks / EIGHTH, 8] : [ticks / SIXTEENTH, 16];
}

/** A stretch of the timeline: a chord (or its tied continuation) or a rest. */
interface Span {
  from: number;
  to: number;
  event: number | null; // index into events; null = rest
  letRing: boolean;
}

// ---------------------------------------------------------------------------
// Cleaning up

const TOGETHER = 0.05; // seconds: notes starting this close are struck together

/** Overtones of a plucked string, in semitones above the note: octave, octave and a
 *  fifth, two octaves, and so on. */
const OVERTONES = new Set([12, 19, 24, 28, 31, 34, 36]);

/**
 * Drop the commonest false notes: a string's overtones, heard as quieter notes struck at
 * the same moment, well above it. Only small groups (up to 3 notes) are touched: in
 * fuller chords, octaves are usually real and quieter inner notes are normal.
 */
export function dropOvertones(notes: DetectedNote[]): DetectedNote[] {
  const drop = new Set<DetectedNote>();
  notes.forEach((n) => {
    const together = notes.filter((m) => m !== n && Math.abs(m.start - n.start) < TOGETHER);
    if (together.length > 2) return;
    if (together.some((low) => OVERTONES.has(n.pitch - low.pitch) && n.velocity < low.velocity * 0.6)) drop.add(n);
  });
  return notes.filter((n) => !drop.has(n));
}

// ---------------------------------------------------------------------------
// Snapping to the grid

export type Split = 3 | 4 | 6 | 8 | 12;

/**
 * Choose each beat's split from the notes in it. Simple time: straight sixteenths (4),
 * or eighth-note triplets (3) when notes sit on the thirds and fit them much better.
 * Compound time: eighths (3), or sixteenths (6) when notes sit between the eighths and
 * fit them much better. With slower beats, the same notes are a level finer (32nds:
 * 8 in simple time, 12 in compound), so one more halving is allowed.
 */
function subdivisions(positions: number[], beatCount: number, compound: boolean, slower: boolean): Split[] {
  const byBeat: number[][] = Array.from({ length: beatCount }, () => []);
  for (const p of positions) {
    // A note slightly early belongs to the next beat.
    const k = Math.floor(p + 1 / 8);
    if (k >= 0 && k < beatCount) byBeat[k].push(p - k);
  }
  const err = (fracs: number[], g: number) => fracs.reduce((s, f) => s + (f * g - Math.round(f * g)) ** 2 / (g * g), 0);
  // Halve the split while notes sit between its points and fit the finer one much better.
  const refine = (fracs: number[], from: Split, levels: number): Split => {
    let g: Split = from;
    for (let i = 0; i < levels; i++) {
      const finer = (g * 2) as Split;
      const between = fracs.some((f) => Math.round(f * finer) % 2 === 1);
      if (!(between && err(fracs, finer) < err(fracs, g) * 0.5)) break;
      g = finer;
    }
    return g;
  };
  const levels = slower ? 2 : 1;
  return byBeat.map((fracs): Split => {
    if (compound) return refine(fracs, 3, levels);
    if (!fracs.length) return 4;
    const offTriplet = fracs.some((f) => {
      const r = Math.round(f * 3);
      return r === 1 || r === 2;
    });
    if (offTriplet && err(fracs, 3) < err(fracs, 4) * 0.5) return 3;
    return slower ? refine(fracs, 4, 1) : 4;
  });
}

/** The grid: ticks per beat and each beat's split. */
export interface Grid {
  beat: number;
  split: Split[];
}

/** The smallest step in the beat containing `tick`. */
function step(tick: number, g: Grid): number {
  const k = Math.max(0, Math.min(g.split.length - 1, Math.floor(tick / g.beat)));
  return g.beat / (g.split[k] ?? 4);
}

/** Snap a position in beats to a tick, using that beat's split. */
function snap(p: number, g: Grid): number {
  const k = Math.floor(p + 1 / 8);
  const split = g.split[Math.max(0, Math.min(g.split.length - 1, k))] ?? 4;
  const steps = Math.round((p - k) * split);
  return k * g.beat + (steps * g.beat) / split;
}

// ---------------------------------------------------------------------------
// Note lengths

type Value = { duration: Duration; dots: number; triplet: boolean };

const STRAIGHT: Record<number, Value> = {
  3: { duration: 32, dots: 0, triplet: false },
  6: { duration: 16, dots: 0, triplet: false },
  9: { duration: 16, dots: 1, triplet: false },
  12: { duration: 8, dots: 0, triplet: false },
  18: { duration: 8, dots: 1, triplet: false },
  24: { duration: 4, dots: 0, triplet: false },
  36: { duration: 4, dots: 1, triplet: false },
  48: { duration: 2, dots: 0, triplet: false },
  72: { duration: 2, dots: 1, triplet: false },
  96: { duration: 1, dots: 0, triplet: false },
  144: { duration: 1, dots: 1, triplet: false },
};
const TRIPLET: Record<number, Value> = {
  8: { duration: 8, dots: 0, triplet: true },
  16: { duration: 4, dots: 0, triplet: true },
  24: { duration: 4, dots: 0, triplet: false },
};

/**
 * Split [from, to) within one bar into note values. Pieces never cross a beat of the bar
 * unless they start on one and are a whole number of beats long (or a dotted quarter in a
 * straight beat), which keeps the beats readable. A bar can start between the beats found
 * (bars.ts); triplets then stay whole, across the bar's own beats.
 */
export function noteValues(from: number, to: number, barStart: number, g: Grid, compound: boolean): { at: number; len: number; value: Value }[] {
  const triplet = (k: number) => !compound && g.split[k] === 3;
  // First split at every beat line.
  const pieces: { at: number; len: number; triplet: boolean }[] = [];
  let t = from;
  while (t < to) {
    const found = Math.floor(t / g.beat);
    const nextFound = (found + 1) * g.beat;
    const line = barStart + (Math.floor((t - barStart) / g.beat) + 1) * g.beat;
    const end = Math.min(to, triplet(found) ? nextFound : triplet(found + 1) ? Math.min(line, nextFound) : line);
    pieces.push({ at: t, len: end - t, triplet: triplet(found) });
    t = end;
  }
  // Then join straight pieces back together where one note value covers them.
  const joined: typeof pieces = [];
  for (const p of pieces) {
    const prev = joined[joined.length - 1];
    if (
      prev &&
      !prev.triplet &&
      !p.triplet &&
      (prev.at - barStart) % g.beat === 0 &&
      STRAIGHT[prev.len + p.len] &&
      (prev.len % g.beat === 0 || prev.len + p.len === 36)
    ) {
      prev.len += p.len;
    } else joined.push({ ...p });
  }
  // Finally break anything left that has no single value into ones that do.
  const out: { at: number; len: number; value: Value }[] = [];
  for (const p of joined) {
    const table = p.triplet ? TRIPLET : STRAIGHT;
    let at = p.at;
    let left = p.len;
    while (left > 0) {
      const fit = Object.keys(table)
        .map(Number)
        .filter((n) => n <= left)
        .sort((a, b) => b - a)[0];
      if (!fit) break; // can't happen with ticks on the grid
      out.push({ at, len: fit, value: table[fit] });
      at += fit;
      left -= fit;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------

/** Build bars of tab from what was heard. */
export function arrange(detection: Detection, opts: ArrangeOptions): Arrangement {
  const warnings: string[] = [];
  // Notes the guitar can't play in this tuning go first, so they leave no gaps.
  const lowest = Math.min(...opts.tuning);
  const highest = Math.max(...opts.tuning) + (opts.maxFret ?? 20);
  const playable = detection.notes.filter((n) => n.end - n.start >= MIN_NOTE_SECONDS);
  const canPlay = (n: DetectedNote) => n.pitch >= lowest && n.pitch <= highest;
  const inRange = playable.filter(canPlay);
  if (inRange.length < playable.length) {
    warnings.push(`${playable.length - inRange.length} notes outside the guitar's range in this tuning were left out.`);
  }
  const repeats = opts.keepRepeats ? { notes: inRange, joined: 0 } : joinRepeats(inRange);
  if (repeats.joined) warnings.push(`${repeats.joined} notes heard twice while ringing were joined to the note before.`);
  // Worked out even when all notes are kept, so the doubtful ones can be shown.
  const chances = noteChances(repeats.notes, opts.tuning);
  const likely = opts.keepUnlikely ? { notes: repeats.notes, dropped: 0 } : dropUnlikely(repeats.notes, opts.tuning, undefined, chances);
  if (likely.dropped) warnings.push(`${likely.dropped} notes that were probably not played were left out.`);
  const notes: Heard[] = dropOvertones(likely.notes)
    .sort((a, b) => a.start - b.start || b.pitch - a.pitch)
    .map((x) => (chances?.has(x) ? { ...x, chance: chances.get(x) } : x));
  // The metre is judged from the notes before leaving out unlikely ones: those mostly
  // sit near real note starts, and without them compound time was chosen for 4 more of
  // GuitarSet's 360 tracks (all 4/4).
  const beatNotes = detection.beatNotes?.filter((n) => n.end - n.start >= MIN_NOTE_SECONDS && canPlay(n));
  const heard = beatNotes?.length
    ? dropOvertones(joinRepeats(beatNotes).notes)
    : opts.keepUnlikely
      ? notes
      : dropOvertones(repeats.notes);
  const empty: Arrangement = { bars: [], timeSignature: [4, 4], autoTimeSignature: true, places: [], beatQuarters: 1, startTime: 0, placedTaps: [], barLengths: [], warnings };
  if (!notes.length) return { ...empty, warnings: [...warnings, 'No notes were heard in this recording.'] };

  const from = notes[0].start;
  const to = Math.max(...notes.map((n) => n.end));

  // The metre and the beat. The tracker misses beats and switches counting level in
  // freely played music, so re-track one smoothly changing beat from its beats and the
  // note starts, at the level that fits the chosen (or best-fitting) way of counting.
  const wanted = opts.timeSignature ? metreOf(opts.timeSignature) : null;
  if (opts.timeSignature && !wanted) warnings.push(`${opts.timeSignature.join('/')} isn't supported for recordings; the time signature was chosen from the notes.`);
  const counted = findMetre({ ...detection, notes: heard }, { compound: wanted?.compound, beats: opts.trackerBeats ? detection.beats : undefined });
  const slower = !!opts.slowerBeat;
  const beats = slower ? everyOtherBeat(counted.beats, notes) : counted.beats;
  let grid: BeatGrid = buildGrid(beats, detection.downbeats, from, to, wanted?.beatsPerBar);
  // Bars of 5 or more beats come from unreliable bar starts; written so, they're asked for.
  if (!wanted && grid.beatsPerBar > 4) grid = buildGrid(beats, detection.downbeats, from, to, 4);
  const beatCount = grid.times.length - 1;
  const n = grid.beatsPerBar;
  const compound = counted.compound;
  const metre: Metre = { beatsPerBar: n, compound };
  let timeSignature = timeSignatureOf(metre);
  const beatQuarters = compound ? 1.5 : 1;
  const BEAT = QUARTER * beatQuarters;
  const barTicks = n * BEAT;

  // Snap starts; group notes starting on the same tick into chords.
  const positions = notes.map((x) => beatPosition(grid, x.start));
  const subdiv: Grid = { beat: BEAT, split: subdivisions(positions, beatCount, compound, slower) };
  const byTick = new Map<number, Heard[]>();
  notes.forEach((x, i) => {
    const tick = snap(positions[i], subdiv);
    const list = byTick.get(tick) ?? [];
    const same = list.find((y) => y.pitch === x.pitch);
    if (same) {
      // One note heard twice: as loud and as likely as the stronger of them.
      same.end = Math.max(same.end, x.end);
      same.velocity = Math.max(same.velocity, x.velocity);
      if (x.level !== undefined) same.level = Math.max(same.level ?? -Infinity, x.level);
      if (x.chance !== undefined) same.chance = Math.max(same.chance ?? 0, x.chance);
    } else list.push({ ...x });
    byTick.set(tick, list);
  });
  let tooMany = 0;
  const events: Event[] = [...byTick.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([tick, list]) => {
      const kept = [...list].sort((a, b) => b.velocity - a.velocity).slice(0, MAX_NOTES);
      tooMany += list.length - kept.length;
      kept.sort((a, b) => b.pitch - a.pitch);
      const endTick = Math.max(tick + step(tick, subdiv), ...kept.map((x) => snap(beatPosition(grid, x.end), subdiv)));
      return { tick, notes: kept, endTick, start: Math.min(...kept.map((x) => x.start)), end: Math.max(...kept.map((x) => x.end)) };
    });
  if (tooMany) warnings.push(`${tooMany} quiet notes were left out of chords with more than 6 notes.`);

  // Bar lines, in ticks: every barTicks, or where the user's taps say.
  let lines = Array.from({ length: grid.barCount + 1 }, (_, j) => j * barTicks);
  let tapped = new Set<number>();
  let odd = new Map<number, number>();
  let placedTaps: number[] = [];
  let barLengths: BarLength[] = [];
  if (opts.barTaps?.some((run) => run.length) || opts.placedTaps?.length || opts.barStarts?.length) {
    const placed = placeBars({
      taps: opts.barTaps ?? [],
      placedTaps: opts.placedTaps,
      lengths: opts.barLengths,
      starts: opts.barStarts,
      cuts: opts.cuts,
      events: events.map((e) => ({
        tick: e.tick,
        time: e.start,
        weight: e.notes.reduce((w, x) => w + x.velocity * (x.pitch < 52 ? 1.5 : 1), 0),
      })),
      from: events[0].tick,
      to: Math.max(events[events.length - 1].endTick, events[events.length - 1].tick + BEAT),
      beat: BEAT,
      bar: barTicks,
      fixed: !!wanted,
      tickAt: (t) => beatPosition(grid, t) * BEAT,
      timeAt: (tick) => timeAtBeat(grid, tick / BEAT),
      allowed: (tick) => compound || tick % BEAT === 0 || subdiv.split[Math.floor(tick / BEAT)] !== 3,
    });
    lines = placed.lines;
    tapped = placed.tapped;
    odd = placed.odd;
    placedTaps = placed.taps;
    barLengths = placed.lengths;
    timeSignature = barSignature(placed.bar, compound);
  }
  const barCount = lines.length - 1;

  // Lay events and rests along the timeline. Each chord lasts until the next one, unless
  // it clearly stops early: it sounds for under 60% of the time to the next chord and
  // leaves at least one step free (then a rest fills the gap). Notes that keep sounding
  // well past the next chord are marked let ring.
  const endTick = lines[barCount];
  const spans: Span[] = [];
  if (events[0].tick > lines[0]) spans.push({ from: lines[0], to: events[0].tick, event: null, letRing: false });
  events.forEach((e, i) => {
    const nextEvent = events[i + 1];
    // The last chord runs on to the next beat line if it nearly reaches it.
    const beatLine = Math.ceil(e.endTick / BEAT) * BEAT;
    const next = nextEvent?.tick ?? Math.min(endTick, beatLine - e.endTick <= QUARTER / 2 ? beatLine : e.endTick);
    const sounding = nextEvent ? (e.end - e.start) / Math.max(1e-6, nextEvent.start - e.start) : 1;
    const rest = nextEvent !== undefined && next - e.endTick >= step(e.endTick, subdiv) && sounding < 0.6;
    const stop = rest ? e.endTick : next;
    spans.push({ from: e.tick, to: stop, event: i, letRing: e.endTick - next >= QUARTER / 2 });
    if (rest) spans.push({ from: stop, to: next, event: null, letRing: false });
  });
  const last = spans[spans.length - 1].to;
  if (last < endTick) spans.push({ from: last, to: endTick, event: null, letRing: false });

  // Strings and frets for every chord.
  const fretted = fretChords(
    events.map((e) => ({ pitches: e.notes.map((x) => x.pitch), time: e.notes[0].start })),
    { tuning: opts.tuning, maxFret: opts.maxFret },
  );
  if (fretted.dropped) warnings.push(`${fretted.dropped} notes couldn't be given a string of their own and were left out.`);

  // Cut spans into bars and note values.
  // Tempo marks are in quarter notes per minute (a dotted-quarter beat is 1.5 quarters).
  const timeAt = (tick: number) => timeAtBeat(grid, tick / BEAT);
  const tempos = tempoMarks(lines.slice(1).map((end, j) => (60 * (end - lines[j])) / QUARTER / (timeAt(end) - timeAt(lines[j]))));
  const signatures = lines.slice(1).map((end, j) => barSignature(end - lines[j], compound));
  const bars: Bar[] = signatures.map((ts, j) => ({
    number: j + 1,
    timeSignature: j === 0 || ts.join() !== signatures[j - 1].join() ? ts : null,
    tempo: tempos[j] ?? null,
    beats: [],
  }));
  let j = 0;
  for (const s of spans) {
    let t = s.from;
    let first = true;
    while (t < s.to) {
      while (lines[j + 1] <= t) j++;
      const barStart = lines[j];
      const end = Math.min(s.to, lines[j + 1]);
      for (const piece of noteValues(t, end, barStart, subdiv, compound)) {
        bars[j].beats.push(makeBeat(piece, s, first, events, fretted.fingerings, barStart, lines[j + 1] - barStart));
        first = false;
      }
      t = end;
    }
  }

  // Leave out silent bars before the first note and after the last.
  const sounding = (b: Bar) => b.beats.some((x) => !x.rest);
  const firstBar = bars.findIndex(sounding);
  if (firstBar < 0) return { ...empty, warnings: [...warnings, 'No playable notes were found.'] };
  let lastBar = bars.length - 1;
  while (lastBar > firstBar && !sounding(bars[lastBar])) lastBar--;
  const kept = bars.slice(firstBar, lastBar + 1).map((b, i) => ({ ...b, number: i + 1 }));
  kept[0].timeSignature = signatures[firstBar];
  const places = kept.map((_, i): BarPlace => {
    const start = lines[firstBar + i];
    const end = lines[firstBar + i + 1];
    // Points on the beats found, so playing the recording follows them.
    const every = [BEAT, EIGHTH, SIXTEENTH].find((e) => start % e === 0 && end % e === 0)!;
    const times = Array.from({ length: (end - start) / every + 1 }, (_, k) => timeAt(start + k * every));
    const usual = odd.get(start);
    return { times, start, end, tapped: tapped.has(start), ...(usual && { usual: barSignature(usual, compound) }) };
  });
  kept[0].tempo ??= bars.slice(0, firstBar + 1).reverse().find((b) => b.tempo)?.tempo ?? null;

  return {
    bars: kept,
    timeSignature,
    autoTimeSignature: !wanted,
    places,
    beatQuarters,
    startTime: places[0].times[0],
    placedTaps,
    barLengths,
    warnings,
  };
}

/** Every other beat, starting with whichever half lands on more (and louder, lower) notes. */
function everyOtherBeat(beats: number[], notes: DetectedNote[]): number[] {
  const halves = [0, 1].map((k) => beats.filter((_, i) => i % 2 === k));
  const weight = (half: number[]) => {
    let w = 0;
    let i = 0;
    for (const n of notes) {
      while (i + 1 < half.length && half[i + 1] <= n.start) i++;
      const d = Math.min(Math.abs(n.start - half[i]), i + 1 < half.length ? Math.abs(half[i + 1] - n.start) : Infinity);
      if (d < 0.04) w += n.velocity * (n.pitch < 52 ? 1.5 : 1);
    }
    return w;
  };
  return weight(halves[1]) > weight(halves[0]) ? halves[1] : halves[0];
}


/** Enough precision to see by, without bloating saved projects. */
const round3 = (v: number) => Math.round(v * 1000) / 1000;

function makeBeat(
  piece: { at: number; len: number; value: Value },
  span: Span,
  first: boolean,
  events: Event[],
  fingerings: { positions: (Position | null)[] }[],
  barStart: number,
  barTicks: number,
): Beat {
  const beat: Beat = {
    x: (piece.at - barStart + piece.len / 2) / barTicks,
    duration: piece.value.duration,
    dots: piece.value.dots,
    tuplet: piece.value.triplet ? { n: 3, inSpaceOf: 2 } : null,
    rest: span.event === null,
    palmMute: false,
    letRing: span.letRing,
    notes: [],
  };
  if (span.event === null) return beat;
  // Positions are in the order of the event's notes.
  const heard = events[span.event].notes;
  const positions = fingerings[span.event].positions;
  beat.notes = positions
    .flatMap((p, k): Note[] => {
      if (!p) return [];
      const { velocity, level, chance } = heard[k];
      return [{
        string: p.string,
        fret: p.fret,
        dead: false,
        tie: !first,
        legato: false,
        slide: 'none',
        bend: null,
        velocity: round3(velocity),
        ...(level !== undefined && { level }),
        ...(chance !== undefined && { chance: round3(chance) }),
      }];
    })
    .sort((a, b) => a.string - b.string);
  if (!beat.notes.length) beat.rest = true;
  return beat;
}

/**
 * Moving the bar lines of written tab, keeping its notes: for bars the user has corrected,
 * which can't simply be arranged again from what was heard (arrange.ts) when the user taps
 * new bar starts.
 */
import type { Bar, Beat, Note } from '../model.ts';
import { beatLength } from '../rhythm.ts';
import { noteValues } from './arrange.ts';

const WHOLE = 96; // ticks
const EPS = 1e-6;

/** A bar and its place on the recording's timeline, in ticks (24 per quarter). */
export interface PlacedBar {
  bar: Bar;
  start: number;
  end: number;
  /** If the user corrected the bar: as transcribed, which is what `start` and `end` fit. */
  read?: Bar;
}

/** A moment in a bar as transcribed and the same one as corrected, in ticks from its start. */
interface Anchor {
  read: number;
  edit: number;
}

/** When each beat starts, in ticks from the start of the bar. */
function starts(bar: Bar): number[] {
  let t = 0;
  return bar.beats.map((b) => (t += beatLength(b) * WHOLE) - beatLength(b) * WHOLE);
}

/**
 * Which beats of a corrected bar are which of those transcribed. Once a length has been
 * changed the notes after it are written at other times than they are heard, so a moment in
 * the recording has to be found by its notes. Matches beats in order, by the notes they
 * share, preferring ones that moved least.
 */
function anchors(read: Bar, edit: Bar): Anchor[] {
  const a = starts(read);
  const b = starts(edit);
  const gain = (i: number, j: number) => {
    const x = read.beats[i].notes;
    const y = edit.beats[j].notes;
    if (!x.length || !y.length) return 0;
    const both = x.filter((n) => y.some((m) => m.string === n.string && m.fret === n.fret && m.dead === n.dead && m.tie === n.tie)).length;
    const moved = Math.abs(a[i] - b[j]);
    // A note corrected where it stands is still the same beat.
    const like = both ? (2 * both) / (x.length + y.length) : moved < EPS ? 0.4 : 0;
    return like ? Math.max(0, like - moved / (2 * WHOLE)) : 0;
  };
  const n = read.beats.length;
  const m = edit.beats.length;
  const best = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const g = gain(i, j);
      best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], g ? g + best[i + 1][j + 1] : 0);
    }
  }
  const out: Anchor[] = [];
  for (let i = 0, j = 0; i < n && j < m; ) {
    const g = gain(i, j);
    if (g && best[i][j] === g + best[i + 1][j + 1]) out.push({ read: a[i++], edit: b[j++] });
    else if (best[i][j] === best[i + 1][j]) i++;
    else j++;
  }
  return out;
}

/** The last anchor at or before a moment, or the start of the bar. */
function anchorAt(list: Anchor[], side: keyof Anchor, t: number, slack = EPS): Anchor {
  let last: Anchor = { read: 0, edit: 0 };
  for (const x of list) if (x[side] <= t + slack) last = x;
  return last;
}

/** Where beat `index` of a corrected bar is in the bar as transcribed: ticks from its start. */
export function heardAt(read: Bar, edit: Bar, index: number): number {
  const t = starts(edit)[index] ?? 0;
  const a = anchorAt(anchors(read, edit), 'edit', t);
  return a.read + (t - a.edit);
}

/** A beat, or beats tied into one, on the timeline. */
interface Item {
  from: number;
  to: number;
  beat: Beat;
  /** Made of several beats, or filling a gap, so its length isn't `beat`'s. */
  joined: boolean;
}

const sameNotes = (a: Note[], b: Note[]) =>
  a.length === b.length && a.every((n) => b.some((m) => m.string === n.string && m.fret === n.fret && m.dead === n.dead));

/** Whether `b`, straight after `a`, only carries it on. */
function carriesOn(a: Beat, b: Beat): boolean {
  if (a.tuplet || b.tuplet || a.palmMute !== b.palmMute) return false;
  if (a.rest || b.rest) return a.rest && b.rest;
  return b.notes.every((n) => n.tie && !n.bend) && sameNotes(a.notes, b.notes);
}

/**
 * A corrected bar's beats where they belong between the new bar lines at `start` and `end`,
 * if those cut it: its own rhythm, but with the notes at a new bar line on that line. A note
 * reaching over what room there is gets shorter; null if one would start beyond it.
 */
function placeCorrected({ bar, start: s, end: e, read }: PlacedBar, start: number, end: number): { from: number; to: number; beat: Beat; cut: boolean }[] | null {
  const list = anchors(read!, bar);
  const edited = (t: number) => {
    // New bar lines are on sixteenths, which a note can be half of one away from.
    const a = anchorAt(list, 'read', t, 3);
    return Math.abs(a.read - t) <= 3 ? a.edit : a.edit + (t - a.read);
  };
  const from = start > s ? edited(start - s) : 0;
  const to = end < e ? edited(end - s) : Infinity;
  const lo = Math.max(s, start);
  const hi = Math.min(e, end);
  const out: { from: number; to: number; beat: Beat; cut: boolean }[] = [];
  const at = starts(bar);
  for (const [i, beat] of bar.beats.entries()) {
    const a = at[i];
    const b = a + beatLength(beat) * WHOLE;
    if (b <= from + EPS || a >= to - EPS) continue;
    const x = lo + a - from;
    const y = lo + b - from;
    if (x >= hi - EPS) {
      if (beat.rest || beat.notes.every((n) => n.tie)) continue;
      return null;
    }
    // Held over a new bar line, it goes on there; over an old one, it has to end.
    const over = y > hi + EPS && b <= to + EPS;
    out.push({ from: x, to: over ? hi : y, beat, cut: over });
  }
  return out;
}

/** The bars' beats in order, tied ones joined; null if a bar holds more than fits in it. */
function timeline(bars: PlacedBar[], cutStart: number, cutEnd: number): Item[] | null {
  const items: Item[] = [];
  const add = (from: number, to: number, beat: Beat, joined = false) => {
    const last = items[items.length - 1];
    if (last && Math.abs(last.to - from) < EPS && carriesOn(last.beat, beat)) {
      // Hammer-ons and slides leave from the end of the joined note.
      const notes = last.beat.notes.map((n) => {
        const m = beat.notes.find((x) => x.string === n.string)!;
        return { ...n, legato: m.legato, slide: m.slide === 'none' ? n.slide : m.slide };
      });
      last.beat = { ...last.beat, letRing: last.beat.letRing || beat.letRing, notes };
      last.to = to;
      last.joined = true;
    } else items.push({ from, to, beat, joined });
  };
  for (const placed of bars) {
    const { bar, start, end } = placed;
    if (placed.read) {
      const beats = placeCorrected(placed, cutStart, cutEnd);
      if (!beats) return null;
      for (const b of beats) add(b.from, b.to, b.beat, b.cut);
      const last = beats.length ? beats[beats.length - 1].to : Math.max(start, cutStart);
      const until = Math.min(end, cutEnd);
      if (last < until - EPS) add(last, until, restBeat(), true);
      continue;
    }
    let t = start;
    for (const beat of bar.beats) {
      const to = t + beatLength(beat) * WHOLE;
      if (to > end + EPS) return null;
      add(t, to, beat);
      t = to;
    }
    if (t < end - EPS) add(t, end, restBeat(), true);
  }
  return items;
}

function restBeat(): Beat {
  return { x: 0, duration: 4, dots: 0, tuplet: null, rest: true, palmMute: false, letRing: false, notes: [] };
}

/**
 * The beats between `start` and `end` (ticks) of some bars that follow one another, as one
 * bar: notes held across its edges are split and tied, and notes that were split at a bar
 * line now inside it are joined. `beat` is the ticks per beat (36 in compound time). Beats
 * are placed evenly by time across the bar. A corrected bar (`read`) is cut at the notes
 * heard at the new bar lines, wherever its rhythm now has them. Returns null if it can't be written: a bar
 * line inside a tuplet, or bars holding more than fits in them.
 */
export function recutBar(bars: PlacedBar[], start: number, end: number, beat: number): Beat[] | null {
  const items = timeline(bars.filter((b) => b.end > start && b.start < end), start, end);
  if (!items) return null;
  const out: Beat[] = [];
  const push = (at: number, len: number, b: Beat) => out.push({ ...b, x: (at - start + len / 2) / (end - start) });
  let t = start;
  const rest = (to: number) => {
    for (const v of noteValues(t, to, start, { beat, split: [] }, beat !== 24)) push(v.at, v.len, { ...restBeat(), duration: v.value.duration, dots: v.value.dots });
    t = to;
  };
  for (const it of items) {
    const from = Math.max(it.from, start);
    const to = Math.min(it.to, end);
    if (to - from < EPS) continue;
    if (from > t + EPS) rest(from);
    const whole = from === it.from && to === it.to;
    if (whole && !it.joined) push(from, to - from, it.beat);
    else {
      if (it.beat.tuplet) return null;
      const values = noteValues(from, to, start, { beat, split: [] }, beat !== 24);
      if (Math.abs(values.reduce((s, v) => s + v.len, 0) - (to - from)) > EPS) return null;
      values.forEach((v, k) => {
        const opens = k === 0 && from === it.from;
        const closes = k === values.length - 1 && to === it.to;
        const notes = it.beat.notes.map((n): Note => ({
          ...n,
          tie: opens ? n.tie : true,
          bend: opens ? n.bend : null,
          legato: closes && n.legato,
          slide: (n.slide === 'inBelow' ? opens : closes) ? n.slide : 'none',
        }));
        push(v.at, v.len, { ...it.beat, duration: v.value.duration, dots: v.value.dots, notes });
      });
    }
    t = to;
  }
  if (t < end - EPS) rest(end);
  return out;
}

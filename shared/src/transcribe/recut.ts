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

/** The bars' beats in order, tied ones joined; null if a bar holds more than fits in it. */
function timeline(bars: PlacedBar[]): Item[] | null {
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
  for (const { bar, start, end } of bars) {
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
 * are placed evenly by time across the bar. Returns null if it can't be written: a bar
 * line inside a tuplet, or bars holding more than fits in them.
 */
export function recutBar(bars: PlacedBar[], start: number, end: number, beat: number): Beat[] | null {
  const items = timeline(bars.filter((b) => b.end > start && b.start < end));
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

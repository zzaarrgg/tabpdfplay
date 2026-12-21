/**
 * Where each bar and beat sits in time (MIDI ticks) and on the page, so the playback
 * position can be drawn on the user's image and clicks on the image can seek.
 *
 * Tick maths follows alphaTab: a quarter note is 960 ticks, each bar lasts exactly its
 * time signature, and beats play one after another from the start of their bar.
 */
import { beatLength } from '@tabpdfplay/shared';
import type { Score } from '../model/score';

export const TICKS_PER_WHOLE = 3840;

export interface TimelineBeat {
  tick: number;
  /** 0 = bar's left line, 1 = right line. */
  x: number;
}

export interface TimelineBar {
  index: number;
  page: number;
  system: number;
  x0: number;
  x1: number;
  start: number;
  end: number;
  /** Quarter-note BPM in effect in this bar (before any speed change). */
  tempo: number;
  beats: TimelineBeat[];
}

export interface Timeline {
  bars: TimelineBar[];
  endTick: number;
}

export function buildTimeline(score: Score): Timeline {
  let tick = 0;
  let tempo = score.tempo;
  const bars = score.bars.map((sb, i): TimelineBar => {
    if (i > 0 && sb.bar?.tempo) tempo = sb.bar.tempo;
    const start = tick;
    const end = start + Math.round((TICKS_PER_WHOLE * sb.timeSignature[0]) / sb.timeSignature[1]);
    tick = end;

    let t = start;
    const beats: TimelineBeat[] = [];
    for (const b of sb.bar?.beats ?? []) {
      if (t >= end) break; // an over-full bar: the extra beats overlap the next bar
      beats.push({ tick: Math.round(t), x: b.x });
      t += beatLength(b) * TICKS_PER_WHOLE;
    }
    return { index: sb.index, page: sb.page, system: sb.system, x0: sb.x0, x1: sb.x1, start, end, tempo, beats };
  });
  return { bars, endTick: tick };
}

export function barIndexAt(t: Timeline, tick: number): number {
  const bars = t.bars;
  let lo = 0;
  let hi = bars.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (bars[mid].start <= tick) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export interface CursorPosition {
  bar: TimelineBar;
  /** Page-pixel x of the cursor. */
  x: number;
}

/** Cursor position at `tick`: sits on each note as it sounds and glides to the next one. */
export function cursorAt(t: Timeline, tick: number): CursorPosition | null {
  if (!t.bars.length) return null;
  const bar = t.bars[barIndexAt(t, Math.max(0, tick))];
  const pts: TimelineBeat[] = bar.beats.length
    ? [...bar.beats, { tick: bar.end, x: 1 }]
    : [{ tick: bar.start, x: 0 }, { tick: bar.end, x: 1 }];

  let frac = pts[0].x;
  if (tick >= pts[pts.length - 1].tick) frac = 1;
  else {
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      if (tick >= a.tick && tick < b.tick) {
        frac = a.x + ((b.x - a.x) * (tick - a.tick)) / (b.tick - a.tick);
        break;
      }
    }
  }
  return { bar, x: bar.x0 + frac * (bar.x1 - bar.x0) };
}

/** Tick to seek to when the user clicks at fraction `x` across a bar: the nearest note,
 *  or the start of the bar if it has none. */
export function tickAtClick(t: Timeline, barIndex: number, x: number): number {
  const bar = t.bars[barIndex];
  if (!bar) return 0;
  if (!bar.beats.length) return bar.start;
  let best = bar.beats[0];
  for (const b of bar.beats) if (Math.abs(b.x - x) < Math.abs(best.x - x)) best = b;
  return best.tick;
}

const SIXTEENTH = TICKS_PER_WHOLE / 16;

/**
 * The note (or rest) nearest `tick`, for starting a bar there: its tick, its bar and
 * position in it, and
 * whether a bar can start on it, which it can't inside a triplet (no time signature fits).
 */
export function barStartNear(t: Timeline, tick: number): { tick: number; bar: TimelineBar; beat: number; allowed: boolean } | null {
  const here = barIndexAt(t, tick);
  const bars = t.bars.slice(here, here + 2); // the next bar's start may be nearest
  let best: { tick: number; bar: TimelineBar; beat: number } | null = null;
  for (const bar of bars) {
    for (const [beat, b] of (bar.beats.length ? bar.beats : [{ tick: bar.start }]).entries()) {
      if (!best || Math.abs(b.tick - tick) < Math.abs(best.tick - tick)) best = { tick: b.tick, bar, beat };
    }
  }
  if (!best) return null;
  const off = (best.tick - best.bar.start) % SIXTEENTH;
  return { ...best, allowed: Math.min(off, SIXTEENTH - off) <= 2 };
}

/** Ticks per millisecond at `tick`, for estimating the position between player updates. */
export function ticksPerMs(t: Timeline, tick: number, speed: number): number {
  const bar = t.bars[barIndexAt(t, tick)];
  return ((TICKS_PER_WHOLE / 4) * (bar?.tempo ?? 120) * speed) / 60000;
}

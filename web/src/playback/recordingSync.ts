/**
 * Mapping between the played score's ticks and times in a recording, for playing the
 * recording in step with its tab. The arranger reports where each beat of its bars falls
 * in the recording; within a beat, time is spread evenly. The recording's bars are the
 * score's bars from `firstBar` on (other sources may come before or after it).
 *
 * Bars can be deleted, leaving gaps in the recording that no bar covers: playing skips
 * them (playableTime), so the recording stays in step with the bars that remain.
 */
import { barAtTick } from './toAlphaTab';

export interface SyncMap {
  /** Score bar index of the recording's first bar. */
  firstBar: number;
  /** For each of the recording's bars: the time of each beat, then the time it ends. */
  bars: number[][];
  /** Start and end tick of every score bar. */
  starts: number[];
  ends: number[];
}

/** Index of the recording's last bar in the score. */
function lastBar(m: SyncMap): number {
  return Math.min(m.starts.length - 1, m.firstBar + m.bars.length - 1);
}

/** Time at fraction `frac` (0-1) through a bar's beats. */
export function timeIn(beats: number[], frac: number): number {
  const pos = Math.min(1, Math.max(0, frac)) * (beats.length - 1);
  const k = Math.min(beats.length - 2, Math.floor(pos));
  return beats[k] + (pos - k) * (beats[k + 1] - beats[k]);
}

/** Seconds into the recording for a score tick (clamped to the recording's bars). */
export function tickToTime(m: SyncMap, tick: number): number {
  const last = lastBar(m);
  if (last < m.firstBar) return 0;
  const bar = barAtTick(m.starts, tick);
  if (bar < m.firstBar) return m.bars[0][0];
  if (bar > last) return m.bars[last - m.firstBar].at(-1)!;
  const len = m.ends[bar] - m.starts[bar];
  return timeIn(m.bars[bar - m.firstBar], len > 0 ? (tick - m.starts[bar]) / len : 0);
}

/** Score tick for a time in the recording (clamped to the recording's bars; a time in a
 *  deleted stretch maps to the start of the bar after it). */
export function timeToTick(m: SyncMap, t: number): number {
  const last = lastBar(m);
  if (last < m.firstBar) return m.starts[m.firstBar] ?? 0;
  const j = m.bars.findIndex((b) => t < b[b.length - 1]);
  if (j < 0 || m.firstBar + j > last) return m.ends[last];
  const beats = m.bars[j];
  const bar = m.firstBar + j;
  if (t <= beats[0]) return m.starts[bar];
  let k = 0;
  while (k + 2 < beats.length && beats[k + 1] <= t) k++;
  const frac = (k + (t - beats[k]) / (beats[k + 1] - beats[k])) / (beats.length - 1);
  return m.starts[bar] + frac * (m.ends[bar] - m.starts[bar]);
}

/** Where the recording should be playing at time `t`: `t` itself within a bar; the start of
 *  the next bar inside a deleted stretch (or before the first bar); null after the last. */
export function playableTime(m: SyncMap, t: number): number | null {
  const last = lastBar(m);
  const j = m.bars.findIndex((b) => t < b[b.length - 1]);
  if (j < 0 || m.firstBar + j > last) return null;
  return Math.max(t, m.bars[j][0]);
}

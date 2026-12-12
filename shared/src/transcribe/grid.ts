/**
 * The beat grid: from the beats and bar starts heard in a recording, work out the time
 * signature, where each bar starts, and how to turn a time in seconds into a position
 * in beats. Real playing speeds up and slows down, so positions follow the heard beats
 * rather than a fixed tempo; the notation stays right even when the tempo drifts.
 */

export interface BeatGrid {
  /** Beats per bar (the time signature is beatsPerBar/4). */
  beatsPerBar: number;
  /** Beat times in seconds, ascending, covering whole bars: bar j runs from
   *  times[j * beatsPerBar] to times[(j + 1) * beatsPerBar]. */
  times: number[];
  /** Number of bars. */
  barCount: number;
}

const DEFAULT_BEAT = 0.5; // 120 BPM, when too few beats were heard

/** Most common value; ties go to the larger (4 over 2, say). */
function mode(values: number[]): number | undefined {
  const counts = new Map<number, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best: number | undefined;
  for (const [v, c] of counts) {
    const bc = best === undefined ? -1 : counts.get(best)!;
    if (c > bc || (c === bc && v > best!)) best = v;
  }
  return best;
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  return s.length ? s[s.length >> 1] : NaN;
}

/** Index of the beat nearest `t`. */
function nearest(times: number[], t: number): number {
  let best = 0;
  for (let i = 1; i < times.length; i++) if (Math.abs(times[i] - t) < Math.abs(times[best] - t)) best = i;
  return best;
}

/**
 * Build whole bars from the heard beats. `from` and `to` are the span that must be
 * covered (the first note's start and last note's end); beats are extended at the
 * same spacing past either end of what was heard.
 */
export function buildGrid(beats: number[], downbeats: number[], from: number, to: number, forceBeatsPerBar?: number): BeatGrid {
  let times = [...new Set(beats)].filter(Number.isFinite).sort((a, b) => a - b);
  if (times.length < 2) times = [Math.min(from, times[0] ?? from), Math.min(from, times[0] ?? from) + DEFAULT_BEAT];

  // Beats per bar: the usual number of beats between bar starts, if at least half the
  // gaps agree on 2-7 beats; otherwise the bar starts heard are unreliable, so 4.
  const downIdx = [...new Set(downbeats.map((d) => nearest(times, d)))].sort((a, b) => a - b);
  const gaps = downIdx.slice(1).map((d, i) => d - downIdx[i]);
  const usual = mode(gaps);
  const agreed = usual !== undefined && usual >= 2 && usual <= 7 && gaps.filter((g) => g === usual).length * 2 >= gaps.length;
  const beatsPerBar = forceBeatsPerBar ?? (agreed ? usual : 4);

  // Which beat (mod beatsPerBar) starts a bar: the one most bar starts agree on.
  const phase = mode(downIdx.map((d) => d % beatsPerBar)) ?? 0;

  // Make index 0 a bar start: the `phase` beats before the first bar start become a
  // pickup bar, filled out with beats at the first heard spacing.
  const first = times[1] - times[0];
  const pad = (beatsPerBar - phase) % beatsPerBar;
  times = [...Array.from({ length: pad }, (_, i) => times[0] - first * (pad - i)), ...times];
  // Whole bars before that, if notes start before the first beat.
  while (times[0] > from + 1e-9) {
    times = [...Array.from({ length: beatsPerBar }, (_, i) => times[0] - first * (beatsPerBar - i)), ...times];
  }

  // Extend forwards to cover `to` and finish the last bar.
  const last = times[times.length - 1] - times[times.length - 2];
  while (times[times.length - 1] < to - 1e-9 || (times.length - 1) % beatsPerBar !== 0) {
    times.push(times[times.length - 1] + last);
  }
  return { beatsPerBar, times, barCount: (times.length - 1) / beatsPerBar };
}

/** Position of time `t` in beats from the start of the grid (fractional). */
export function beatPosition(grid: BeatGrid, t: number): number {
  const { times } = grid;
  if (t <= times[0]) return (t - times[0]) / (times[1] - times[0]);
  const n = times.length - 1;
  if (t >= times[n]) return n + (t - times[n]) / (times[n] - times[n - 1]);
  let lo = 0;
  let hi = n;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) lo = mid;
    else hi = mid;
  }
  return lo + (t - times[lo]) / (times[lo + 1] - times[lo]);
}

/** Time in seconds of position `pos` in beats: the reverse of beatPosition. */
export function timeAtBeat(grid: BeatGrid, pos: number): number {
  const { times } = grid;
  const k = Math.max(0, Math.min(times.length - 2, Math.floor(pos)));
  return pos === k ? times[k] : times[k] + (pos - k) * (times[k + 1] - times[k]);
}

/**
 * Tempo marks to print: the overall tempo at bar 0, then a new mark only where the
 * playing settles at a clearly different speed (the next 4 bars agree within 10% and
 * differ from the current mark by 10% or more), so ordinary rubato doesn't put a mark
 * on every bar.
 */
export function tempoMarks(tempos: number[]): (number | null)[] {
  if (!tempos.length) return [];
  const marks: (number | null)[] = tempos.map(() => null);
  let current = Math.round(median(tempos.slice(0, 8)));
  marks[0] = current;
  for (let j = 4; j < tempos.length; j++) {
    const window = tempos.slice(j, j + 4);
    if (window.length < 4) break;
    const m = median(window);
    const steady = (Math.max(...window) - Math.min(...window)) / m < 0.1;
    if (steady && Math.abs(m - current) / current >= 0.1) {
      current = Math.round(m);
      marks[j] = current;
      j += 3;
    }
  }
  return marks;
}

/**
 * Re-tracking the beat. Beat trackers struggle with freely played solo guitar: they miss
 * beats in quiet or free passages, and switch for a while to counting eighths or
 * sixteenths. This finds one beat sequence for the whole piece whose tempo changes
 * smoothly, using the tracker's beats and the note starts as evidence.
 *
 * It's a dynamic-programming search (in the spirit of Ellis 2007, "Beat tracking by
 * dynamic programming", extended to a changing tempo). Time is in frames of 10 ms. The
 * state is (time of this beat, length of the beat before it); a beat scores the evidence
 * at its time, minus a cost for changing tempo from the previous beat and a cost for
 * straying from the piece's typical beat length, which keeps it at one metrical level.
 */

const FPS = 100;

export interface RetrackOptions {
  /** Cost of changing tempo between consecutive beats, per (log ratio)². */
  smoothness?: number;
  /** Cost of a beat length away from the typical one, per (log ratio)². */
  levelPrior?: number;
  /** Weight of the tracker's beats as evidence, relative to a loud note start. */
  trackerWeight?: number;
  /** Beat length in seconds to prefer, instead of one taken from the tracker's beats
   *  (e.g. a dotted quarter for compound time). */
  beatLength?: number;
}

export interface RetrackInput {
  duration: number;
  notes: { start: number; pitch: number; velocity: number }[];
  /** The beat tracker's beats, in seconds. */
  beats: number[];
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  return s.length ? s[s.length >> 1] : NaN;
}

/**
 * The typical beat length in seconds: the median of the tracker's gaps, moved by octaves
 * into 0.3-1.0 s (60-200 BPM) so the search starts at a usual counting level. (Folding
 * into 60-120 BPM halved fast pieces: worse on GuitarSet, which runs up to about 200.)
 */
export function typicalBeat(beats: number[]): number {
  const gaps = beats.slice(1).map((t, i) => t - beats[i]).filter((g) => g > 0.05);
  let t = gaps.length ? median(gaps) : 0.6;
  while (t < 0.3) t *= 2;
  while (t > 1.0) t /= 2;
  return t;
}

/** Evidence of a beat at each frame: note starts (louder and lower count more) and the
 *  tracker's beats, each spread over ±30 ms; then shifted so an average frame scores 0,
 *  so extra beats in empty places cost rather than gain. */
function evidence(input: RetrackInput, frames: number, trackerWeight: number): Float32Array {
  const e = new Float32Array(frames);
  const spread = [0.33, 0.67, 0.9, 1, 0.9, 0.67, 0.33]; // ±3 frames
  const add = (t: number, w: number) => {
    const c = Math.round(t * FPS);
    for (let k = -3; k <= 3; k++) {
      const f = c + k;
      if (f >= 0 && f < frames) e[f] += w * spread[k + 3];
    }
  };
  for (const n of input.notes) add(n.start, n.velocity * (n.pitch < 52 ? 1.5 : 1));
  for (const b of input.beats) add(b, trackerWeight);

  // Scale so a strong beat scores about 1, then centre on the mean.
  const sorted = Array.from(e).filter((x) => x > 0).sort((a, b) => a - b);
  const scale = sorted.length ? sorted[Math.floor(sorted.length * 0.9)] : 1;
  let mean = 0;
  for (let f = 0; f < frames; f++) {
    e[f] = Math.min(e[f] / scale, 2);
    mean += e[f];
  }
  mean /= frames;
  for (let f = 0; f < frames; f++) e[f] -= mean;
  return e;
}

/** One smoothly changing beat sequence covering the notes. Returns beat times in seconds. */
export function retrackBeats(input: RetrackInput, opts: RetrackOptions = {}): number[] {
  const smoothness = opts.smoothness ?? 100;
  const levelPrior = opts.levelPrior ?? 4;
  // Fitted on GuitarSet's unsteady tracks (eval/guitarset): beat F 0.62 against the
  // tracker's 0.59, and 0.73 against 0.67 at any counting level.
  const trackerWeight = opts.trackerWeight ?? 2;

  const starts = input.notes.map((n) => n.start);
  if (starts.length < 2) return input.beats;
  const first = Math.min(...starts);
  const last = Math.max(...starts);

  const t0 = opts.beatLength ?? typicalBeat(input.beats);
  // Too little music to find a tempo in: keep the tracker's beats.
  if (last - first < 4 * t0) return input.beats;
  const minP = Math.max(5, Math.round(t0 * 0.6 * FPS));
  const maxP = Math.round(t0 * 1.7 * FPS);
  const periods = maxP - minP + 1;
  const frames = Math.ceil((Math.max(input.duration, last) + t0 * 2) * FPS);
  const e = evidence(input, frames, trackerWeight);

  const prior = new Float32Array(periods);
  for (let p = 0; p < periods; p++) prior[p] = levelPrior * Math.log((minP + p) / (t0 * FPS)) ** 2;
  // Allowed tempo change per beat: about 6% (at least one frame).
  const step = (p: number) => Math.max(1, Math.round((minP + p) * 0.06));

  // score[f * periods + p]: best score of a sequence whose last beat is at frame f and
  // whose last gap was minP + p frames. from[]: the previous gap's index (-1 = start).
  const score = new Float32Array(frames * periods).fill(-Infinity);
  const from = new Int16Array(frames * periods).fill(-1);
  const firstFrame = Math.round(first * FPS);
  const startBy = firstFrame + maxP; // a sequence must start near the first note

  for (let f = 0; f < frames; f++) {
    for (let p = 0; p < periods; p++) {
      const gap = minP + p;
      const prev = f - gap;
      let best = f <= startBy && f >= Math.max(0, firstFrame - maxP) ? 0 : -Infinity; // start here
      let arg = -1;
      if (prev >= 0) {
        const d = step(p);
        for (let q = Math.max(0, p - d); q <= Math.min(periods - 1, p + d); q++) {
          const s = score[prev * periods + q];
          if (s === -Infinity) continue;
          const change = Math.log(gap / (minP + q));
          const v = s - smoothness * change * change;
          if (v > best) {
            best = v;
            arg = q;
          }
        }
      }
      if (best === -Infinity) continue;
      score[f * periods + p] = best + e[f] - prior[p];
      from[f * periods + p] = arg;
    }
  }

  // End: the best sequence whose last beat falls just after the last note start.
  const lastFrame = Math.round(last * FPS);
  let bestF = -1;
  let bestP = -1;
  let bestS = -Infinity;
  for (let f = lastFrame; f < Math.min(frames, lastFrame + maxP); f++) {
    for (let p = 0; p < periods; p++) {
      const s = score[f * periods + p];
      if (s > bestS) {
        bestS = s;
        bestF = f;
        bestP = p;
      }
    }
  }
  if (bestF < 0) return input.beats;

  // Walk back. from = -1 marks the sequence's first beat (it has no beat before it).
  const out: number[] = [];
  let f = bestF;
  let p = bestP;
  for (;;) {
    out.push(f / FPS);
    const q = from[f * periods + p];
    if (q < 0) break;
    f -= minP + p;
    p = q;
  }
  return out.reverse();
}

/**
 * How well note starts fit a beat grid split into `split` equal parts: the share within
 * 1/36 of a beat of a grid point, divided by the share random timing would give. 1 is no
 * better than chance; higher is a better fit. Beats are interpolated linearly.
 */
export function gridFit(onsets: number[], beats: number[], split: number): number {
  if (beats.length < 2 || !onsets.length) return 0;
  let near = 0;
  let counted = 0;
  let i = 0;
  for (const t of onsets) {
    if (t < beats[0] || t >= beats[beats.length - 1]) continue;
    while (beats[i + 1] <= t) i++;
    const f = (t - beats[i]) / (beats[i + 1] - beats[i]);
    counted++;
    if (Math.abs(f * split - Math.round(f * split)) / split < 1 / 36) near++;
  }
  return counted ? near / counted / ((2 / 36) * split) : 0;
}

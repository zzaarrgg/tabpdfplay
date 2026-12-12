/**
 * Finding the beat and whether it is simple (divides in 2 or 4) or compound (in 3).
 *
 * 1. A beat sequence at the tracker's level: the tracker's own beats when they are steady
 *    (it is very good on steady music), otherwise one re-tracked from the notes and its
 *    beats (retrack.ts), for freely played music where it misses beats and switches level.
 * 2. Does the beat divide in 3 or in 4? Note starts are matched to each grid with the
 *    same tolerance in seconds, and the share is corrected for chance, so neither wins
 *    just by having a finer or coarser grid.
 * 3. How do the fast pulses group into beats? Strong notes (loud, low) recur every 2 or 4
 *    pulses in simple time and every 3 in compound time. Comparing how strongly the notes
 *    gather on every 3rd pulse with every 2nd/4th, on the same pulse (the coarsest that
 *    fits the notes: a finer one looks "grouped" just because its in-between points are
 *    empty), decides; compound must win by far (GuitarSet's syncopated 4/4 often accents
 *    in threes), over enough notes to judge. So compound time is rarely chosen by
 *    itself: it is mostly for the user to ask for (the Time menu).
 *    A compound beat may be 3/4 of the tracker's (its fast pulse grouped in 3) or 3/2
 *    (its eighths grouped in 3).
 *
 * Evaluated on GuitarSet (eval/guitarset): all 360 tracks are 4/4.
 */
import { retrackBeats, type RetrackInput } from './retrack.ts';

export interface MetreNote {
  start: number;
  pitch: number;
  velocity: number;
}

export interface FoundMetre {
  /** Beat times in seconds. */
  beats: number[];
  compound: boolean;
  /** How the beat sequence was found, and the evidence, for reports and tests. */
  source: 'tracker' | 'retracked' | 'given';
  evidence: { kappa2: number; kappa3: number; kappa4: number; simple: number; compound: number };
}

export interface MetreOptions {
  /** Force simple (false) or compound (true) time. */
  compound?: boolean;
  /** Use these beats as the beat sequence (e.g. the tracker's, unchanged). */
  beats?: number[];
  /** Compound must gather strong notes this much more than simple. */
  compoundMargin?: number;
  /** Steady: this share of the tracker's gaps within STEADY_SPREAD of their median. */
  steadyShare?: number;
}

const STEADY_SPREAD = 0.15;
/** Fewer note starts than this can't show compound time: it stays simple. */
const MIN_ONSETS = 24;

function median(v: number[]): number {
  const s = [...v].sort((a, b) => a - b);
  return s.length ? s[s.length >> 1] : NaN;
}

/** Whether the tracker kept one steady beat: most gaps near the median. */
export function isSteady(beats: number[], share = 0.9): boolean {
  const gaps = beats.slice(1).map((t, i) => t - beats[i]);
  if (gaps.length < 8) return false;
  const m = median(gaps);
  return gaps.filter((g) => Math.abs(g / m - 1) <= STEADY_SPREAD).length >= share * gaps.length;
}

/** Note starts (one per chord) with their weight: louder and lower count more. */
function onsets(notes: MetreNote[]): { t: number; w: number }[] {
  const out: { t: number; w: number }[] = [];
  for (const n of [...notes].sort((a, b) => a.start - b.start)) {
    const w = n.velocity * (n.pitch < 52 ? 2 : 1);
    const last = out[out.length - 1];
    if (last && n.start - last.t < 0.03) last.w += w;
    else out.push({ t: n.start, w });
  }
  return out;
}

/** Points dividing each beat in `d`, from beat times. */
function subdivide(beats: number[], d: number): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < beats.length; i++) for (let k = 0; k < d; k++) out.push(beats[i] + ((beats[i + 1] - beats[i]) * k) / d);
  if (beats.length) out.push(beats[beats.length - 1]);
  return out;
}

/** Index of the grid point nearest t, if within tol seconds. */
function nearest(grid: number[], t: number, tol: number): number {
  let lo = 0;
  let hi = grid.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (grid[mid] <= t) lo = mid;
    else hi = mid;
  }
  const i = Math.abs(grid[lo] - t) <= Math.abs(grid[hi] - t) ? lo : hi;
  return Math.abs(grid[i] - t) <= tol ? i : -1;
}

/** Chance-corrected share of note starts on the grid dividing each beat in d. */
function kappa(beats: number[], starts: number[], d: number, tol: number): number {
  const grid = subdivide(beats, d);
  const inside = starts.filter((t) => t >= beats[0] && t <= beats[beats.length - 1]);
  if (!inside.length) return 0;
  const hit = inside.filter((t) => nearest(grid, t, tol) >= 0).length / inside.length;
  const beat = (beats[beats.length - 1] - beats[0]) / (beats.length - 1);
  const chance = Math.min(1, (2 * tol * d) / beat);
  return chance >= 1 ? 0 : (hit - chance) / (1 - chance);
}

/**
 * How strongly notes gather on every g-th pulse: for the best starting pulse, the mean
 * weight on those pulses over the mean weight on all pulses (1 = no grouping). Returns
 * the ratio and the starting pulse.
 */
function grouping(pulses: number[], ons: { t: number; w: number }[], g: number): { ratio: number; phase: number } {
  const step = (pulses[pulses.length - 1] - pulses[0]) / Math.max(1, pulses.length - 1);
  const acc = new Float64Array(pulses.length);
  for (const o of ons) {
    const i = nearest(pulses, o.t, step / 4);
    if (i >= 0) acc[i] += o.w;
  }
  const mean = acc.reduce((a, b) => a + b, 0) / pulses.length;
  if (!(mean > 0)) return { ratio: 1, phase: 0 };
  let best = { ratio: 0, phase: 0 };
  for (let ph = 0; ph < g; ph++) {
    let s = 0;
    let n = 0;
    for (let i = ph; i < pulses.length; i += g) {
      s += acc[i];
      n++;
    }
    const ratio = s / n / mean;
    if (ratio > best.ratio) best = { ratio, phase: ph };
  }
  return best;
}

export function findMetre(input: RetrackInput, opts: MetreOptions = {}): FoundMetre {
  // On GuitarSet (all 4/4) syncopated playing often gathers notes every 3 pulses too: one
  // track in ten reaches 1.6. Above 2, only 1-2% do.
  const margin = opts.compoundMargin ?? 2;
  let source: FoundMetre['source'] = 'given';
  let base = opts.beats;
  if (!base) {
    if (isSteady(input.beats, opts.steadyShare)) {
      base = input.beats;
      source = 'tracker';
    } else {
      base = retrackBeats(input);
      source = 'retracked';
    }
  }
  const evidence = { kappa2: 0, kappa3: 0, kappa4: 0, simple: 1, compound: 1 };
  if (base.length < 4) return { beats: base, compound: opts.compound ?? false, source, evidence };

  const ons = onsets(input.notes as MetreNote[]);
  const starts = ons.map((o) => o.t);
  const beat = median(base.slice(1).map((t, i) => t - base![i]));
  const tol = beat / 30;
  evidence.kappa2 = kappa(base, starts, 2, tol);
  evidence.kappa3 = kappa(base, starts, 3, tol);
  evidence.kappa4 = kappa(base, starts, 4, tol);

  // Candidate beat sequences, from pulses grouped into beats.
  const candidates: { compound: boolean; ratio: number; beats: number[] }[] = [];
  const fromPulses = (pulses: number[], g: number, compound: boolean) => {
    const { ratio, phase } = grouping(pulses, ons, g);
    candidates.push({ compound, ratio, beats: pulses.filter((_, i) => i >= phase && (i - phase) % g === 0) });
  };
  if (evidence.kappa3 > evidence.kappa4 * 1.1 && evidence.kappa3 > 0) {
    // The beat itself divides in 3: compound at this level; simple would group its
    // thirds in 2 or 4, which doesn't fit.
    fromPulses(subdivide(base, 3), 3, true);
    candidates.push({ compound: false, ratio: grouping(subdivide(base, 1), ons, 1).ratio, beats: base });
  } else if (evidence.kappa2 >= evidence.kappa4 * 0.9) {
    // The notes move in eighths of the tracker's beat: group those in 2 or 3 (a beat of
    // 3/2 the tracker's).
    const eighths = subdivide(base, 2);
    fromPulses(eighths, 2, false);
    fromPulses(eighths, 4, false);
    fromPulses(eighths, 3, true);
  } else {
    // In sixteenths: group those in 4 or 8, or in 3 or 6 (a beat of 3/4 or 3/2 the
    // tracker's: dotted quarters in eighths or in sixteenths).
    const sixteenths = subdivide(base, 4);
    fromPulses(sixteenths, 4, false);
    fromPulses(sixteenths, 8, false);
    fromPulses(sixteenths, 3, true);
    fromPulses(sixteenths, 6, true);
  }
  // Within a kind, prefer the shorter beat unless a longer one gathers clearly more
  // (a beat of twice the length always gathers at least as much).
  const best = (compound: boolean) =>
    candidates
      .filter((c) => c.compound === compound)
      .reduce<(typeof candidates)[number] | undefined>((b, c) => (!b || c.ratio > b.ratio * 1.15 ? c : b), undefined);
  const simple = best(false);
  const compound = best(true);
  evidence.simple = simple?.ratio ?? 0;
  evidence.compound = compound?.ratio ?? 0;
  const enough = ons.length >= MIN_ONSETS;
  const useCompound = opts.compound ?? (enough && !!compound && (!simple || compound.ratio > simple.ratio * margin));
  if (useCompound && compound) return { beats: compound.beats, compound: true, source, evidence };
  // Simple time keeps the base beat (the tracker's level).
  return { beats: base, compound: false, source, evidence };
}

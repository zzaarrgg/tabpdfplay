/**
 * Notes that probably weren't played. Over a quarter of the note detector's notes are false
 * (on GuitarSet): a ringing note heard again, a note found twice ~50 ms apart, overtones,
 * notes an octave below a struck one, strings ringing in sympathy. Boosted trees
 * (likelyModel.ts, fitted on GuitarSet by eval/guitarset/fit_notes.py) give each note a
 * chance of being real from its loudness against the notes sounding with it, its length,
 * its attack and its pitch relations to those notes; notes below THRESHOLD are left out.
 * With each GuitarSet player held out of fitting in turn: precision 70.7% → 87.9%,
 * recall 82.3% → 77.9% (F 0.761 → 0.826).
 *
 * noteFeatures must stay the same as features() in eval/guitarset/fit_notes.py.
 */
import type { DetectedNote } from './detection.ts';
import { BASELINE, THRESHOLD, TREES } from './likelyModel.ts';

const TOGETHER = 0.05; // seconds: notes starting this close are struck together
const OVERTONES = new Set([12, 19, 24, 28, 31, 34, 36]);
const BELOW = new Set([12, 19, 24]);

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** The model's inputs for each note. notes: sorted by start; all must have attacks. */
export function noteFeatures(notes: DetectedNote[], tuning: number[]): number[][] {
  const lowest = Math.min(...tuning);
  const med = notes.length ? median(notes.map((n) => n.velocity)) : 1;
  const last = new Map<number, DetectedNote>();
  return notes.map((n, i) => {
    const s = n.start;
    const p = n.pitch;
    const v = n.velocity;
    const together: DetectedNote[] = [];
    const ringing: DetectedNote[] = [];
    let nearby = 0;
    notes.forEach((m, j) => {
      if (j === i) return;
      if (Math.abs(m.start - s) < TOGETHER) together.push(m);
      else if (m.start < s - TOGETHER && m.end > s) ringing.push(m);
      if (Math.abs(m.start - s) <= 0.5) nearby++;
    });
    const sounding = [...together, ...ringing];
    const loud = Math.max(v, ...sounding.map((m) => m.velocity));
    const most = (list: DetectedNote[], fits: (m: DetectedNote) => boolean) =>
      Math.max(0, ...list.filter(fits).map((m) => m.velocity)) / Math.max(v, 1e-3);
    const prev = last.get(p);
    last.set(p, n);
    return [
      v,
      Math.log(Math.max(n.end - s, 1e-3)),
      v / Math.max(loud, 1e-3),
      together.length,
      ringing.length,
      most(sounding, (m) => OVERTONES.has(p - m.pitch)),
      most(together, (m) => BELOW.has(m.pitch - p)),
      p - lowest,
      Math.log(Math.max(n.rise ?? 0, 1e-3)),
      n.phaseMin ?? 0,
      n.phaseMean ?? 0,
      prev ? Math.min(5, s - prev.end) : 5,
      prev ? Math.log(Math.max(v, 1e-3) / Math.max(prev.velocity, 1e-3)) : 0,
      most(sounding, (m) => [1, 2].includes(Math.abs(m.pitch - p))),
      nearby,
      v / Math.max(med, 1e-3),
    ];
  });
}

/** Chance that a note with these features was really played. */
export function realChance(features: number[]): number {
  let z = BASELINE;
  for (const [feature, threshold, left, right, value, isLeaf] of TREES) {
    let k = 0;
    while (!isLeaf[k]) k = features[feature[k]] <= threshold[k] ? left[k] : right[k];
    z += value[k];
  }
  return 1 / (1 + Math.exp(-z));
}

/**
 * Each note's chance of having been played, or null for transcriptions made before attacks
 * were measured (and the guitar detector's), which the model can't judge.
 */
export function noteChances(notes: DetectedNote[], tuning: number[]): Map<DetectedNote, number> | null {
  if (!notes.length || notes.some((n) => n.rise === undefined || n.phaseMin === undefined || n.phaseMean === undefined)) return null;
  const sorted = [...notes].sort((a, b) => a.start - b.start || b.pitch - a.pitch);
  const features = noteFeatures(sorted, tuning);
  return new Map(sorted.map((n, i) => [n, realChance(features[i])]));
}

/**
 * Leave out notes that probably weren't played. Transcriptions made before attacks were
 * measured are left alone. `chances`: from noteChances, if already worked out.
 */
export function dropUnlikely(
  notes: DetectedNote[],
  tuning: number[],
  threshold = THRESHOLD,
  chances = noteChances(notes, tuning),
): { notes: DetectedNote[]; dropped: number } {
  if (!chances) return { notes, dropped: 0 };
  const kept = [...chances].filter(([, c]) => c >= threshold).map(([n]) => n);
  return { notes: kept, dropped: chances.size - kept.length };
}

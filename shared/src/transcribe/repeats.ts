/**
 * Notes heard twice. The note detector often starts a new note on a string that is still
 * ringing when another string is struck: on GuitarSet a third of its false notes are
 * such repeats. The helper measures each note's attack (server/transcribe: rise,
 * phaseMin, phaseMean); a logistic model over those and the loudness against the note
 * before gives the chance a repeat was really plucked. Repeats below the threshold are
 * joined to the note before.
 *
 * Model and threshold are fitted on GuitarSet by eval/guitarset/score.py, which prints
 * the values below; the threshold keeps wrongly joined real re-plucks to about 2%.
 */
import type { DetectedNote } from './detection.ts';

/** A same-pitch note starting this soon after the previous one ends is a repeat. */
export const REPEAT_GAP = 0.03;

/** Fitted on GuitarSet: AUC 0.89 with each player held out in turn; at this threshold
 *  it joins 33% of notes heard twice while wrongly joining 2% of real re-plucks. */
export const REPEAT_MODEL = {
  bias: -0.8843,
  logRise: 1.3009,
  phaseMin: 0.7648,
  phaseMean: 1.925,
  logVelocityRatio: 3.9651,
  /** Join when the chance of a real pluck is below this. */
  threshold: 0.2976,
};

/** The model's inputs for a repeat, or null if the note's attack wasn't measured. */
export function repeatFeatures(note: DetectedNote, prev: DetectedNote): number[] | null {
  if (note.rise === undefined || note.phaseMin === undefined || note.phaseMean === undefined) return null;
  return [
    Math.log(Math.max(note.rise, 1e-3)),
    note.phaseMin,
    note.phaseMean,
    Math.log(Math.max(note.velocity, 1e-3) / Math.max(prev.velocity, 1e-3)),
  ];
}

/** Chance that a repeat was really plucked again. */
export function pluckChance(features: number[], m = REPEAT_MODEL): number {
  const z = m.bias + m.logRise * features[0] + m.phaseMin * features[1] + m.phaseMean * features[2] + m.logVelocityRatio * features[3];
  return 1 / (1 + Math.exp(-z));
}

/** Join notes heard twice to the note before. Notes without measured attacks are kept. */
export function joinRepeats(notes: DetectedNote[], m = REPEAT_MODEL): { notes: DetectedNote[]; joined: number } {
  const out: DetectedNote[] = [];
  const last = new Map<number, DetectedNote>();
  let joined = 0;
  for (const n of [...notes].sort((a, b) => a.start - b.start)) {
    const prev = last.get(n.pitch);
    if (prev && n.start - prev.end < REPEAT_GAP) {
      const f = repeatFeatures(n, prev);
      if (f && pluckChance(f, m) < m.threshold) {
        prev.end = Math.max(prev.end, n.end);
        joined++;
        continue;
      }
    }
    const copy = { ...n };
    out.push(copy);
    last.set(n.pitch, copy);
  }
  return { notes: out, joined };
}

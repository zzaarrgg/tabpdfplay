import { describe, expect, it } from 'vitest';
import type { DetectedNote } from './detection.ts';
import { dropUnlikely, noteChances, noteFeatures, realChance } from './likely.ts';
import { FEATURES, TREES } from './likelyModel.ts';

const STANDARD = [64, 59, 55, 50, 45, 40];

describe('notes that probably were not played', () => {
  it('gives the chances the fitting script gives', () => {
    // Features of two notes of GuitarSet 00_BN1-129-Eb_comp, and the chances
    // eval/guitarset/fit_notes.py printed for them.
    const real = [0.504, -0.8722738464573808, 0.865979381443299, 2, 0, 0, 0, 25, 1.5931052578132028, 1.571, 1.571, 5, 0, 0, 3, 0.8564146134239592];
    const octaveBelow = [0.526, -1.8170772772123458, 0.6649810366624526, 2, 2, 0, 1.5038022813688212, 15, 1.375738847180374, 1.571, 1.571, 5, 0, 0, 5, 0.8937977909940527];
    expect(real).toHaveLength(FEATURES.length);
    expect(realChance(real)).toBeCloseTo(0.958714, 5);
    expect(realChance(octaveBelow)).toBeCloseTo(0.026258, 5);
  });

  it('uses only the features it knows', () => {
    const used = new Set(TREES.flatMap(([feature, , , , , isLeaf]) => feature.filter((_, k) => !isLeaf[k])));
    expect(Math.max(...used)).toBeLessThan(FEATURES.length);
  });

  it('describes each note by the notes sounding with it', () => {
    const notes: DetectedNote[] = [
      { start: 1, end: 2, pitch: 45, velocity: 0.8, rise: 5, phaseMin: 1, phaseMean: 1.5 },
      { start: 1.01, end: 1.5, pitch: 57, velocity: 0.4, rise: 1, phaseMin: 0.2, phaseMean: 0.5 },
      { start: 1.3, end: 1.6, pitch: 46, velocity: 0.5, rise: 2, phaseMin: 0.5, phaseMean: 1 },
    ];
    const [low, octave, semitone] = noteFeatures(notes, STANDARD);
    const at = (row: number[], name: string) => row[FEATURES.indexOf(name)];
    expect(at(low, 'together')).toBe(1);
    expect(at(octave, 'overtoneOf')).toBeCloseTo(2);
    expect(at(octave, 'loudnessShare')).toBeCloseTo(0.5);
    expect(at(semitone, 'ringing')).toBe(2);
    expect(at(semitone, 'semitoneOf')).toBeCloseTo(1.6);
    expect(at(low, 'aboveLowest')).toBe(5);
  });

  it('leaves transcriptions without measured attacks alone', () => {
    const notes: DetectedNote[] = [
      { start: 1, end: 2, pitch: 45, velocity: 0.8 },
      { start: 1.01, end: 1.05, pitch: 33, velocity: 0.05 },
    ];
    expect(dropUnlikely(notes, STANDARD)).toEqual({ notes, dropped: 0 });
    expect(noteChances(notes, STANDARD)).toBeNull();
  });

  it('leaves out the notes whose chance is under the threshold', () => {
    const notes: DetectedNote[] = [
      { start: 1, end: 2, pitch: 45, velocity: 0.8, rise: 5, phaseMin: 1, phaseMean: 1.5 },
      { start: 1.01, end: 1.5, pitch: 57, velocity: 0.4, rise: 1, phaseMin: 0.2, phaseMean: 0.5 },
      { start: 1.3, end: 1.6, pitch: 46, velocity: 0.5, rise: 2, phaseMin: 0.5, phaseMean: 1 },
    ];
    const chances = noteChances(notes, STANDARD)!;
    expect([...chances.keys()]).toEqual(notes);
    for (const threshold of [0, 0.3, 0.5, 0.9, 1.01]) {
      const kept = notes.filter((n) => chances.get(n)! >= threshold);
      expect(dropUnlikely(notes, STANDARD, threshold)).toEqual({ notes: kept, dropped: notes.length - kept.length });
    }
  });
});

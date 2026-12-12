import { describe, expect, it } from 'vitest';
import { joinRepeats, pluckChance, repeatFeatures } from './repeats.ts';
import type { DetectedNote } from './detection.ts';

const n = (start: number, end: number, pitch: number, velocity: number, attack?: { rise: number; phaseMin: number; phaseMean: number }): DetectedNote => ({
  start, end, pitch, velocity, ...attack,
});
const pluck = { rise: 2.5, phaseMin: 0.9, phaseMean: 1.4 };
const ringing = { rise: 0.95, phaseMin: 0.05, phaseMean: 0.3 };

describe('notes heard twice', () => {
  it('joins a ringing note heard again to the note before', () => {
    const { notes, joined } = joinRepeats([n(0, 0.5, 45, 0.8, pluck), n(0.5, 1.4, 45, 0.6, ringing), n(0.5, 0.8, 64, 0.7, pluck)]);
    expect(joined).toBe(1);
    expect(notes.filter((x) => x.pitch === 45)).toEqual([expect.objectContaining({ start: 0, end: 1.4 })]);
  });

  it('keeps real re-plucks, notes after a gap, and notes without measured attacks', () => {
    expect(joinRepeats([n(0, 0.2, 64, 0.7, pluck), n(0.2, 0.4, 64, 0.7, pluck)]).joined).toBe(0);
    expect(joinRepeats([n(0, 0.2, 64, 0.7, pluck), n(0.4, 0.6, 64, 0.5, ringing)]).joined).toBe(0);
    expect(joinRepeats([n(0, 0.2, 64, 0.7), n(0.2, 0.4, 64, 0.5)]).joined).toBe(0);
  });

  it('rates a fresh attack as a likely pluck and a smooth one as unlikely', () => {
    const prev = n(0, 0.5, 45, 0.8);
    expect(pluckChance(repeatFeatures(n(0.5, 1, 45, 0.8, pluck), prev)!)).toBeGreaterThan(0.8);
    expect(pluckChance(repeatFeatures(n(0.5, 1, 45, 0.6, ringing), prev)!)).toBeLessThan(0.2);
  });
});

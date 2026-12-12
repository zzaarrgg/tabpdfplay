import { describe, expect, it } from 'vitest';
import { describeTuning, isValidTuning, noteName, noteRange, presetName, STANDARD_TUNING, TUNING_PRESETS } from './tuning';

describe('tuning helpers', () => {
  it('names notes', () => {
    expect(noteName(64)).toBe('E4');
    expect(noteName(40)).toBe('E2');
    expect(noteName(38)).toBe('D2');
    expect(noteName(63)).toBe('E♭4');
  });

  it('describes tunings low to high and recognises presets', () => {
    expect(describeTuning(STANDARD_TUNING)).toBe('E A D G B E');
    const dropD = TUNING_PRESETS.find((p) => p.name === 'Drop D')!.tuning;
    expect(describeTuning(dropD)).toBe('D A D G B E');
    expect(presetName(dropD)).toBe('Drop D');
    expect(presetName([64, 59, 55, 50, 45, 41])).toBeNull();
  });

  it('offers each string a range around its standard note', () => {
    expect(noteRange(6)).toContain(36); // C2 for Drop C
    expect(noteRange(6)).toContain(40);
    expect(noteRange(1)).toContain(64);
    for (const p of TUNING_PRESETS) p.tuning.forEach((n, i) => expect(noteRange(i + 1)).toContain(n));
  });

  it('validates tunings', () => {
    expect(isValidTuning(STANDARD_TUNING)).toBe(true);
    expect(isValidTuning([64, 59])).toBe(false);
    expect(isValidTuning('EADGBE')).toBe(false);
  });
});

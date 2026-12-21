import { describe, expect, it } from 'vitest';
import { parseBeat } from '@tabpdfplay/shared';
import type { ScoreBar } from '../model/score';
import { marksToCheck, stepMark } from './doubtful';

const bar = (index: number, beats: string[], heard: Record<string, { chance?: number; level?: number }> = {}, problem: string | null = null): ScoreBar => ({
  index,
  system: 0,
  page: 0,
  x0: 0,
  x1: 1,
  timeSignature: [4, 4],
  problem,
  bar: {
    number: null,
    timeSignature: null,
    tempo: null,
    beats: beats.map((s, j) => {
      const b = parseBeat(s);
      return { ...b, notes: b.notes.map((n) => ({ ...n, ...heard[`${j}:${n.string}`] })) };
    }),
  },
});

describe('marksToCheck', () => {
  const levels = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, j) => [`${j}:1`, { level: -10 }]));
  const bars = [
    bar(0, ['0.1 4 1:0 2:1', '0.3 4 1:0', '0.5 4 1:0', '0.7 4 1:0'], { ...levels(4), '0:2': { chance: 0.3, level: -40 } }),
    bar(1, ['0.1 4 1:0', '0.3 4 1:0t', '0.5 2 1:0'], { ...levels(3), '1:1': { chance: 0.1 } }, 'beats add up to 1/2'),
  ];

  it('marks only what the tab shows', () => {
    expect(marksToCheck([bars], { loudness: false, confidence: false }).map((m) => [m.bar, m.beat, m.string])).toEqual([[1, null, null]]);
    // Tied notes aren't struck, so aren't marked.
    expect(marksToCheck([bars], { loudness: false, confidence: true }).map((m) => [m.bar, m.beat, m.string])).toEqual([
      [0, 0, 2],
      [1, null, null],
    ]);
    const quiet = marksToCheck([bars], { loudness: true, confidence: false });
    expect(quiet.map((m) => [m.bar, m.beat, m.string, m.why])).toEqual([
      [0, 0, 2, 'heard quietly'],
      [1, null, null, 'beats add up to 1/2'],
    ]);
  });

  it('steps round', () => {
    const marks = marksToCheck([bars], { loudness: false, confidence: true });
    expect(stepMark(marks, null, 1)).toBe(marks[0]);
    expect(stepMark(marks, { bar: 0, beat: 0, string: 2 }, 1)).toBe(marks[1]);
    expect(stepMark(marks, { bar: 1, beat: 2, string: 1 }, 1)).toBe(marks[0]);
    expect(stepMark(marks, { bar: 0, beat: 1, string: null }, -1)).toBe(marks[0]);
    expect(stepMark(marks, { bar: 0, beat: 0, string: 2 }, -1)).toBe(marks[1]);
    expect(stepMark([], null, 1)).toBeNull();
  });
});

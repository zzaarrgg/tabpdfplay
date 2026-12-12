import { describe, expect, it } from 'vitest';
import { fromWire, type ParseResponse } from '@tabpdfplay/shared';
import type { SystemRef } from '../ingest/analyse';
import { assembleScore } from './score';

const system = (index: number, firstBar: number, barCount: number): SystemRef => ({
  index,
  page: 0,
  firstBar,
  lines: [0, 10, 20, 30, 40, 50],
  spacing: 10,
  staffLeft: 0,
  staffRight: 100 * barCount,
  bbox: { x: 0, y: 0, w: 100 * barCount, h: 80 },
  bars: Array.from({ length: barCount }, (_, i) => ({ x0: i * 100, x1: (i + 1) * 100 })),
});

const response = (bars: { number: number | null; time: string | null; tempo: number | null; beats: string[] }[]): ParseResponse => ({
  system: fromWire({ bars }).system,
  problems: [],
  fixes: [],
  cached: false,
  backend: 'test',
  elapsedMs: 0,
});

describe('assembleScore', () => {
  it('carries the time signature and tempo across systems', () => {
    const score = assembleScore(
      [system(0, 0, 1), system(1, 1, 2)],
      [
        response([{ number: 1, time: '3/4', tempo: 105, beats: ['0.5 2. 1:0'] }]),
        response([
          { number: 2, time: null, tempo: null, beats: ['0.5 2. 1:0'] },
          { number: 3, time: null, tempo: null, beats: ['0.5 2 1:0'] },
        ]),
      ],
    );
    expect(score.tempo).toBe(105);
    expect(score.bars.map((b) => b.index)).toEqual([0, 1, 2]);
    expect(score.bars.map((b) => b.timeSignature)).toEqual([[3, 4], [3, 4], [3, 4]]);
    expect(score.bars.map((b) => b.problem)).toEqual([
      null,
      null,
      'beats add up to 1/2 but the time signature is 3/4',
    ]);
  });

  it('defaults to 4/4 and 120 BPM, and leaves unparsed systems empty', () => {
    const score = assembleScore([system(0, 0, 1), system(1, 1, 1)], [
      undefined,
      response([{ number: null, time: null, tempo: null, beats: ['0.5 1 1:0'] }]),
    ]);
    expect(score.tempo).toBe(120);
    expect(score.bars[0].bar).toBeNull();
    expect(score.bars[1]).toMatchObject({ timeSignature: [4, 4], problem: null });
  });

  it('flags every bar of a line whose bar count was misread', () => {
    const score = assembleScore([system(0, 0, 2)], [
      response([{ number: 1, time: '4/4', tempo: null, beats: ['0.5 1 1:0'] }]),
    ]);
    expect(score.bars.every((b) => b.problem === 'this line has 2 bars but 1 were read')).toBe(true);
  });
});

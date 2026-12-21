import { describe, expect, it } from 'vitest';
import { parseBeat, type Bar } from '@tabpdfplay/shared';
import type { SystemRef } from '../ingest/analyse';
import { applyEdits, barIdAt, barsById, carryEdits, editsFromLines, parseBarId, recordEdits, recutEdits, type DrawnBar } from './barEdits';

const bar = (number: number, fret: number, x = 0.5): Bar => ({ number, timeSignature: null, tempo: null, beats: [parseBeat(`${x} 4 1:${fret}`)] });
const line = (index: number, ids: string[]): SystemRef =>
  ({ index, page: 0, firstBar: 0, lines: [], spacing: 10, staffLeft: 0, staffRight: 1, bbox: { x: 0, y: 0, w: 1, h: 1 }, bars: ids.map(() => ({ x0: 0, x1: 1 })), barIds: ids }) as SystemRef;

describe('edits kept per bar', () => {
  const sys = line(0, ['0:0', '0:1']);
  const read = { bars: [bar(1, 0), bar(2, 0)] };

  it('keeps only bars that differ from how they were read', () => {
    let edits = recordEdits(sys, read, { bars: [bar(1, 0), bar(2, 3)] }, {});
    expect(Object.keys(edits)).toEqual(['0:1']);
    expect(applyEdits(sys, read, edits)?.bars[1]).toEqual(bar(2, 3));
    edits = recordEdits(sys, read, read, edits);
    expect(edits).toEqual({});
    expect(applyEdits(sys, read, edits)).toBeNull();
  });

  it('drops an edit changed back by hand, though drawing it moved its beats', () => {
    const edits = recordEdits(sys, read, { bars: [bar(1, 0), bar(2, 3, 0.4)] }, {});
    expect(recordEdits(sys, read, { bars: [bar(1, 0), bar(2, 0, 0.4)] }, edits)).toEqual({});
  });

  it('gives extra IDs to bars beyond those found on the line', () => {
    expect(barIdAt(sys, 1)).toBe('0:1');
    expect(barIdAt(sys, 2)).toBe('0:0+2');
    expect(parseBarId('3:17')).toEqual({ source: 3, bar: 17 });
    expect(parseBarId('3:t1.250')).toBeNull();
  });

  it('turns whole edited lines from older projects into bar edits', () => {
    const systems = [sys, line(1, ['0:2'])];
    const edits = editsFromLines(systems, (k) => (k === 0 ? read : { bars: [bar(3, 0)] }), { 1: { bars: [bar(3, 7)] } });
    expect(edits).toEqual({ '0:2': bar(3, 7) });
  });

  it('carries edits to a redrawn source, moving beats with the drawing', () => {
    const edits = { '0:1': bar(2, 3, 0.5), '0:4': bar(5, 1), '1:0': bar(1, 9) };
    const before = barsById([sys], () => read);
    // Redrawn with bar 0:1 now second of a wider line: its beat sits at 0.25.
    const after = barsById([line(0, ['0:0', '0:1'])], () => ({ bars: [bar(1, 0), bar(9, 0, 0.25)] }));
    const { edits: out, dropped } = carryEdits(edits, 0, before, after, false);
    expect(dropped).toBe(0);
    expect(out['0:1'].number).toBe(9);
    expect(out['0:1'].beats[0].x).toBeCloseTo(0.25);
    // A deleted bar's edit is kept for if it comes back; other sources are untouched.
    expect(out['0:4']).toEqual(edits['0:4']);
    expect(out['1:0']).toEqual(edits['1:0']);
    const re = carryEdits(edits, 0, before, after, true);
    expect(re.dropped).toBe(2);
    expect(Object.keys(re.edits)).toEqual(['1:0']);
  });
});

describe('edits when bar lines move', () => {
  const drawn = (id: string, start: number, beats: string[]): DrawnBar => ({
    id,
    start,
    end: start + 96,
    bar: { number: null, timeSignature: null, tempo: null, beats: beats.map((b) => parseBeat(b)) },
  });
  const quarters = (frets: number[]) => frets.map((f, i) => `${i / 4} 4 1:${f}`);
  const before = [drawn('0:t0', 0, quarters([1, 2, 3, 4])), drawn('0:t2', 96, quarters([5, 6, 7, 8])), drawn('0:t4', 192, quarters([9, 10, 11, 12]))];
  // The bar lines a beat later, up to the last bar.
  const after = [
    { ...drawn('0:t0', 0, quarters([1])), end: 24 },
    drawn('0:t0.5', 24, quarters([2, 3, 4, 5])),
    { ...drawn('0:t2.5', 120, quarters([6, 7, 8])), end: 192 },
    drawn('0:t4', 192, quarters([9, 10, 11, 12])),
  ];
  const frets = (b: Bar) => b.beats.map((x) => x.notes[0]?.fret);

  it('writes corrected notes into the bars they now fall in', () => {
    const edits = { '0:t2': drawn('', 0, quarters([15, 6, 17, 8])).bar, '0:t4': drawn('', 0, quarters([9, 10, 11, 20])).bar, '1:3': bar(1, 9) };
    const r = recutEdits(edits, 0, before, after, 24);
    expect(r.dropped).toBe(0);
    expect(Object.keys(r.edits).sort()).toEqual(['0:t0.5', '0:t2.5', '0:t4', '1:3']);
    expect(frets(r.edits['0:t0.5'])).toEqual([2, 3, 4, 15]);
    expect(frets(r.edits['0:t2.5'])).toEqual([6, 17, 8]);
    expect(frets(r.edits['0:t4'])).toEqual([9, 10, 11, 20]);
    expect(r.edits['0:t0.5'].beats.map((b) => b.x)).toEqual([0, 0.25, 0.5, 0.75]);
    // And back again when the taps are undone.
    const back = recutEdits(r.edits, 0, after, before, 24);
    expect(frets(back.edits['0:t2'])).toEqual([15, 6, 17, 8]);
    expect(Object.keys(back.edits).sort()).toEqual(['0:t2', '0:t4', '1:3']);
  });

  it('says when a corrected bar could not be divided', () => {
    const triplet = drawn('', 0, ['0 8t3 1:1', '0.1 8t3 1:2', '0.2 8t3 1:3', '0.25 2. 1:4']).bar;
    const shifted = [{ ...before[0], id: 'a', end: 12 }, { ...before[1], id: 'b', start: 12, end: 96 }];
    const r = recutEdits({ '0:t0': triplet }, 0, before, shifted, 24);
    expect(r).toEqual({ edits: {}, dropped: 1 });
  });
});

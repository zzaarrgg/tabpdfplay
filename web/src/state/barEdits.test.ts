import { describe, expect, it } from 'vitest';
import { parseBeat, type Bar } from '@tabpdfplay/shared';
import type { SystemRef } from '../ingest/analyse';
import { applyEdits, barIdAt, barsById, carryEdits, editsFromLines, parseBarId, recordEdits } from './barEdits';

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

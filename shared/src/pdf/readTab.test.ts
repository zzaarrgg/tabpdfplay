import { describe, expect, it } from 'vitest';
import { formatBeat } from '../beat.ts';
import type { PdfPagePrimitives, PdfSegment, PdfShape, PdfText } from './extract.ts';
import { findStaves, readTabPdf } from './readTab.ts';

/**
 * A page drawn like a TuxGuitar export: a notation staff (5 lines, 7 pt apart) above a
 * tab staff (6 lines, 8 pt apart), one bar from x=20 to x=220.
 */
function page(): { p: PdfPagePrimitives; head: (x: number, y: number) => void; stem: (x: number, y0: number, y1: number) => void; beam: (x0: number, x1: number, y: number) => void; fret: (x: number, string: number, s: string) => void } {
  const segments: PdfSegment[] = [];
  const shapes: PdfShape[] = [];
  const texts: PdfText[] = [];
  const line = (x0: number, y0: number, x1: number, y1: number) => segments.push({ x0, y0, x1, y1, width: 0 });
  for (let i = 0; i < 5; i++) line(20, 100 + i * 7, 220, 100 + i * 7);
  for (let i = 0; i < 6; i++) line(20, 160 + i * 8, 220, 160 + i * 8);
  for (const x of [20, 220]) {
    line(x, 100, x, 128);
    line(x, 160, x, 200);
  }
  texts.push({ str: '1', x: 21, y: 98, w: 4, size: 8, font: 'f2' });
  const rect = (x0: number, y0: number, x1: number, y1: number, fill = true): PdfShape => ({
    fill,
    curved: false,
    x0,
    y0,
    x1,
    y1,
    points: [x0, y0, x1, y0, x1, y1, x0, y1, x0, y0],
    segs: 4,
  });
  return {
    p: { width: 300, height: 300, texts, segments, shapes },
    head: (x, y) => shapes.push({ fill: true, curved: true, x0: x, y0: y - 3.15, x1: x + 8.4, y1: y + 3.15, points: [], segs: 4 }),
    stem: (x, y0, y1) => shapes.push(rect(x, y0, x + 1, y1)),
    beam: (x0, x1, y) => shapes.push(rect(x0, y, x1, y + 4)),
    fret: (x, string, s) => {
      const y = 160 + (string - 1) * 8 + 3.1;
      const w = 4.5 * s.length;
      shapes.push(rect(x, y - 6.2, x + w, y));
      texts.push({ str: s, x, y, w, size: 9, font: 'f1' });
    },
  };
}

describe('findStaves', () => {
  it('finds a notation staff and a tab staff', () => {
    const { p } = page();
    const staves = findStaves(p.segments);
    expect(staves.map((s) => s.lines.length)).toEqual([5, 6]);
    expect(staves[1].gap).toBeCloseTo(8);
  });
});

describe('readTabPdf', () => {
  it('reads frets, strings, rhythm and palm mute', () => {
    const d = page();
    // Two beamed 16ths and an eighth (one beam), then a quarter with no beam.
    const notes: [number, number, string, number][] = [
      [40, 3, '5', 2],
      [70, 3, '7', 2],
      [100, 2, '10', 1],
      [150, 1, '12', 0],
    ];
    for (const [x, string, fret, beams] of notes) {
      // Head centre = number centre + 1.9 (as TuxGuitar draws them).
      const cx = x + (4.5 * fret.length) / 2 + 1.9;
      d.head(cx - 4.2, 110);
      d.stem(cx + 3.7, 85, 110);
      for (let k = 0; k < beams; k++) d.beam(cx + 1.2, cx + 7.2, 85 + k * 6);
      d.fret(x, string, fret);
    }
    d.p.texts.push({ str: 'P.M', x: 37, y: 150, w: 13.6, size: 8, font: 'f2' });
    const [track] = readTabPdf([d.p]);
    expect(track.strings).toBe(6);
    const bar = track.systems[0].system.bars[0];
    expect(bar.number).toBe(1);
    expect(bar.beats.map((b) => formatBeat(b).replace(/^\S+ /, ''))).toEqual(['16 PM 3:5', '16 3:7', '8 2:10', '4 1:12']);
  });

  it('turns a head with no number into a note tied from the beat before', () => {
    const d = page();
    for (const x of [40, 120]) {
      d.head(x + 2.25 + 1.9 - 4.2, 110);
      d.stem(x + 2.25 + 1.9 + 3.7, 85, 110);
    }
    d.fret(40, 4, '3');
    const beats = readTabPdf([d.p])[0].systems[0].system.bars[0].beats;
    expect(beats.map((b) => formatBeat(b).replace(/^\S+ /, ''))).toEqual(['4 4:3', '4 4:3t']);
  });

  /** A small head on a short stem, with or without the stroke that makes it a grace note. */
  const small = (d: ReturnType<typeof page>, cx: number, stroke = true) => {
    d.p.shapes.push({ fill: true, curved: true, x0: cx - 2.3, y0: 108.4, x1: cx + 2.3, y1: 111.6, points: [], segs: 4 });
    d.p.segments.push({ x0: cx, y0: 110, x1: cx, y1: 98, width: 0 });
    if (stroke) d.p.segments.push({ x0: cx - 2.5, y0: 106.5, x1: cx + 2.5, y1: 101.5, width: 0 });
  };
  const read = (d: ReturnType<typeof page>) => readTabPdf([d.p])[0].systems[0].system.bars[0].beats.map((b) => formatBeat(b).replace(/^\S+ /, ''));
  const quarter = (d: ReturnType<typeof page>, x: number) => {
    d.head(x + 2.25 + 1.9 - 4.2, 110);
    d.stem(x + 2.25 + 1.9 + 3.7, 85, 110);
  };

  it('reads a small struck-through note with a number as a grace note', () => {
    const d = page();
    small(d, 40 + 2.25 + 1.9);
    d.fret(40, 3, '7');
    quarter(d, 60);
    d.fret(60, 3, '9');
    expect(read(d)).toEqual(['g8 3:7', '4 3:9']);
  });

  it('leaves out a grace note with no number, and small notes without the stroke', () => {
    const d = page();
    quarter(d, 40);
    d.fret(40, 3, '7');
    small(d, 90);
    small(d, 110, false);
    quarter(d, 140);
    d.fret(140, 3, '9');
    const beats = read(d);
    expect(beats).toHaveLength(3); // the one without a stroke passes for a rest, as before
    expect(beats.filter((b) => b.startsWith('g'))).toEqual([]);
    expect(beats[0]).toBe('4 3:7');
    expect(beats.at(-1)).toBe('4 3:9');
  });

  it('reads a hammer-on and a bend that start from a tied note', () => {
    const d = page();
    for (const x of [40, 80, 120, 160]) quarter(d, x);
    d.fret(40, 3, '7');
    d.fret(120, 3, '9');
    // An arc just above string 3 (y = 176) after the first tied note, an arrow up from the second.
    d.p.shapes.push({ fill: false, curved: true, x0: 87, y0: 171, x1: 90, y1: 173, points: [], segs: 1 });
    d.p.segments.push({ x0: 168, y0: 156, x1: 169, y1: 176, width: 0 });
    d.p.texts.push({ str: 'Full', x: 163, y: 154, w: 11, size: 6, font: 'f2' });
    expect(read(d)).toEqual(['4 3:7', '4 3:7th', '4 3:9', '4 3:9tb2']);
  });
});

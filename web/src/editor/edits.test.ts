import { describe, expect, it } from 'vitest';
import { formatBeat, fromWire, parseBeat } from '@tabpdfplay/shared';
import {
  deleteBeat,
  emptySystem,
  insertBeatAfter,
  moveBeats,
  nearestBeat,
  setFret,
  setRest,
  setRhythm,
  updateBeat,
  updateNote,
} from './edits';

const fmt = (s: string, ...edits: ((b: ReturnType<typeof parseBeat>) => ReturnType<typeof parseBeat>)[]) =>
  formatBeat(edits.reduce((b, f) => f(b), parseBeat(s)));

describe('setFret', () => {
  it('changes, adds and removes notes', () => {
    expect(fmt('0.5 8 1:12 2:11', (b) => setFret(b, 1, '13'))).toBe('0.5 8 1:13 2:11');
    expect(fmt('0.5 8 1:12', (b) => setFret(b, 3, '10'))).toBe('0.5 8 1:12 3:10');
    expect(fmt('0.5 8 1:12 2:11', (b) => setFret(b, 2, ''))).toBe('0.5 8 1:12');
  });

  it('keeps a note\'s marks when only the fret changes', () => {
    expect(fmt('0.5 8 1:12h', (b) => setFret(b, 1, '14'))).toBe('0.5 8 1:14h');
  });

  it('supports dead notes and ignores nonsense', () => {
    expect(fmt('0.5 8 1:12', (b) => setFret(b, 6, 'X'))).toBe('0.5 8 1:12 6:x');
    expect(fmt('0.5 8 1:12', (b) => setFret(b, 1, 'abc'))).toBe('0.5 8 1:12');
    expect(fmt('0.5 8 1:12', (b) => setFret(b, 1, '99'))).toBe('0.5 8 1:12');
  });

  it('turns a rest into a note and an emptied beat into a rest', () => {
    expect(fmt('0.5 4 R', (b) => setFret(b, 6, '0'))).toBe('0.5 4 6:0');
    expect(fmt('0.5 4 6:0', (b) => setFret(b, 6, ''))).toBe('0.5 4 R');
  });
});

describe('beat changes', () => {
  it('sets rhythm, marks and rests', () => {
    expect(fmt('0.5 8 1:12', (b) => setRhythm(b, { duration: 16, dots: 1 }))).toBe('0.5 16. 1:12');
    expect(fmt('0.5 8 1:12', (b) => setRhythm(b, { tuplet: { n: 3, inSpaceOf: 2 } }))).toBe('0.5 8t3 1:12');
    expect(fmt('0.5 8 1:12', (b) => updateNote(b, 1, { tie: true, bend: { semitones: 2, release: true } }))).toBe('0.5 8 1:12tb2r');
    expect(fmt('0.5 8 PM 1:12 2:11', (b) => setRest(b, true))).toBe('0.5 8 PM R');
  });
});

describe('system edits', () => {
  const sys = fromWire({ bars: [{ number: 3, time: '4/4', tempo: null, beats: ['0.1 4 1:0', '0.5 4 1:2', '0.8 2 1:3'] }] }).system;

  it('updates one beat without touching the original', () => {
    const out = updateBeat(sys, 0, 1, (b) => setFret(b, 1, '7'));
    expect(out.bars[0].beats.map(formatBeat)).toEqual(['0.1 4 1:0', '0.5 4 1:7', '0.8 2 1:3']);
    expect(formatBeat(sys.bars[0].beats[1])).toBe('0.5 4 1:2');
  });

  it('inserts a rest halfway to the next beat, and deletes beats', () => {
    const { system, index } = insertBeatAfter(sys, 0, 0);
    expect(index).toBe(1);
    expect(system.bars[0].beats.map(formatBeat)).toEqual(['0.1 4 1:0', '0.3 4 R', '0.5 4 1:2', '0.8 2 1:3']);
    expect(deleteBeat(system, 0, 1).bars[0].beats.map(formatBeat)).toEqual(sys.bars[0].beats.map(formatBeat));
  });

  it('can start an empty bar', () => {
    const { system, index } = insertBeatAfter(emptySystem(2), 1, null);
    expect(index).toBe(0);
    expect(system.bars[1].beats.map(formatBeat)).toEqual(['0.5 4 R']);
    expect(system.bars[0].beats).toEqual([]);
  });

  it('finds the beat nearest a click', () => {
    expect(nearestBeat(sys.bars[0], 0.0)).toBe(0);
    expect(nearestBeat(sys.bars[0], 0.6)).toBe(1);
    expect(nearestBeat(sys.bars[0], 1.0)).toBe(2);
    expect(nearestBeat(emptySystem(1).bars[0], 0.5)).toBeNull();
  });
});

describe('moving edits onto a redrawn bar', () => {
  const beatAt = (x: number) => parseBeat(`${x} 4 1:0`);
  const bar = (number: number, xs: number[]) => ({ number, timeSignature: null, tempo: null, beats: xs.map(beatAt) });

  it('moves beats as the unedited ones moved, and takes the new bar number', () => {
    const original = bar(7, [0.2, 0.6]);
    const fresh = bar(3, [0.1, 0.5]);
    // The user added a beat between the two.
    const edit = bar(7, [0.2, 0.4, 0.6]);
    const moved = moveBeats(edit, original, fresh);
    expect(moved.number).toBe(3);
    expect(moved.beats.map((b) => b.x)).toEqual([0.1, expect.closeTo(0.3), 0.5]);
  });

  it('keeps a time signature and tempo the user changed, and otherwise takes the new ones', () => {
    const as = (ts: [number, number] | null, tempo: number | null) => ({ ...bar(1, [0.2]), timeSignature: ts, tempo });
    expect(moveBeats(as([12, 8], 90), as([13, 8], null), as([13, 8], null))).toMatchObject({ timeSignature: [12, 8], tempo: 90 });
    expect(moveBeats(as([13, 8], null), as([13, 8], null), as([12, 8], 100))).toMatchObject({ timeSignature: [12, 8], tempo: 100 });
    expect(moveBeats(as(null, null), as([13, 8], null), as([13, 8], null)).timeSignature).toBeNull();
  });

  it('leaves positions alone if the bars no longer match', () => {
    const moved = moveBeats(bar(1, [0.2, 0.4]), bar(1, [0.2]), bar(1, [0.1, 0.5]));
    expect(moved.beats.map((b) => b.x)).toEqual([0.2, 0.4]);
  });
});

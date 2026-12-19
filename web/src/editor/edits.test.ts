import { describe, expect, it } from 'vitest';
import { formatBeat, fromWire, parseBeat } from '@tabpdfplay/shared';
import {
  changeLength,
  deleteBeat,
  emptySystem,
  insertBeatAfter,
  moveBeats,
  moveToString,
  nearestBeat,
  nudgeNote,
  setFret,
  setRest,
  setRhythm,
  setVelocity,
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

describe('setVelocity', () => {
  it('sets a velocity, clears it, and ignores nonsense', () => {
    const beat = parseBeat('0.5 8 1:3 2:5');
    const set = setVelocity(beat, 1, '64');
    expect(set.notes[0].playVelocity).toBe(64);
    expect(set.notes[1].playVelocity).toBeUndefined();
    expect('playVelocity' in setVelocity(set, 1, '').notes[0]).toBe(false);
    expect(setVelocity(set, 1, '0')).toBe(set);
    expect(setVelocity(set, 1, '128')).toBe(set);
    expect(setVelocity(set, 1, 'loud')).toBe(set);
  });
});

describe('changeLength', () => {
  it('steps between note values, keeping dots', () => {
    expect(fmt('0.5 8. 1:3', (b) => changeLength(b, 1))).toBe('0.5 4. 1:3');
    expect(fmt('0.5 8 1:3', (b) => changeLength(b, -1))).toBe('0.5 16 1:3');
    expect(fmt('0.5 1 1:3', (b) => changeLength(b, 1))).toBe('0.5 1 1:3');
    expect(fmt('0.5 64 1:3', (b) => changeLength(b, -1))).toBe('0.5 64 1:3');
  });
});

describe('moveToString', () => {
  const tuning = [64, 59, 55, 50, 45, 40];
  const move = (s: string, from: number, to: number) => {
    const r = moveToString(parseBeat(s), from, to, tuning);
    return typeof r === 'string' ? r : formatBeat(r);
  };
  it('keeps the pitch', () => {
    expect(move('0.5 8 1:5', 1, 2)).toBe('0.5 8 2:10');
    expect(move('0.5 8 3:4', 3, 2)).toBe('0.5 8 2:0');
    expect(move('0.5 8 2:3t', 2, 3)).toBe('0.5 8 3:7t');
  });
  it("won't move onto a note or off the neck", () => {
    expect(move('0.5 8 1:5 2:3', 1, 2)).toMatch(/already/);
    expect(move('0.5 8 2:0', 2, 1)).toMatch(/isn't on/);
    expect(move('0.5 8 1:0', 1, 0)).toMatch(/No string/);
  });
});

describe('nudgeNote', () => {
  const bar = (...beats: string[]) => ({ number: null, timeSignature: null, tempo: null, beats: beats.map(parseBeat) });
  const nudge = (b: ReturnType<typeof bar>, beat: number, string: number, dir: -1 | 1) => {
    const r = nudgeNote(b, beat, string, dir);
    return typeof r === 'string' ? r : { beats: r.bar.beats.map(formatBeat), beat: r.beat };
  };
  it('splits the beat it lands in, and the beat left joins the one before', () => {
    // Quarters 1:0, 2:1, 3:2, 4:3; move 2:1 a 16th later. 1:0 then lasts 5/16: no one
    // beat is that long, so a quarter and a 16th rest.
    const r = nudge(bar('0.1 4 1:0', '0.3 4 2:1', '0.5 4 3:2', '0.7 4 4:3'), 1, 2, 1);
    expect(r).toEqual({ beats: ['0.1 4 1:0', '0.3 16 R', '0.35 8. 2:1', '0.5 4 3:2', '0.7 4 4:3'], beat: 2 });
    // And back: it joins the rest, and the bar is as it was.
    const back = nudge(bar('0.1 4 1:0', '0.3 16 R', '0.35 8. 2:1', '0.5 4 3:2', '0.7 4 4:3'), 2, 2, -1);
    expect(back).toEqual({ beats: ['0.1 4 1:0', '0.3 4 2:1', '0.5 4 3:2', '0.7 4 4:3'], beat: 1 });
  });
  it('joins a beat starting where it lands', () => {
    const r = nudge(bar('0.1 8 1:0', '0.2 16 2:1', '0.3 16 3:2', '0.5 2 R'), 1, 2, 1);
    expect(r).toEqual({ beats: ['0.1 8. 1:0', '0.3 16 2:1 3:2', '0.5 2 R'], beat: 1 });
  });
  it('splits a chord, and leaves a rest where the bar started', () => {
    const r = nudge(bar('0.1 4 1:0 2:1', '0.6 2. 3:2'), 0, 2, 1);
    expect(typeof r === 'string' ? r : r.beats).toEqual(['0.1 16 1:0', '0.23 8. 2:1', '0.6 2. 3:2']);
    const s = nudge(bar('0.1 4 1:0', '0.6 2. 3:2'), 0, 1, 1);
    expect(typeof s === 'string' ? s : s.beats).toEqual(['0.1 16 R', '0.23 8. 1:0', '0.6 2. 3:2']);
    // 5/16 after the note: a quarter, then a 16th rest.
    const t = nudge(bar('0.1 4 1:0', '0.4 4 2:3', '0.7 2 3:2'), 1, 2, -1);
    expect(typeof t === 'string' ? t : t.beats).toEqual(['0.1 8. 1:0', '0.33 4 2:3', '0.63 16 R', '0.7 2 3:2']);
  });
  it('stays in the bar, and out of tuplets', () => {
    expect(nudge(bar('0.1 4 1:0', '0.5 2. 2:1'), 0, 1, -1)).toMatch(/bar line/);
    expect(typeof nudge(bar('0.1 4 1:0', '0.5 2. 2:1'), 1, 2, 1)).toBe('object');
    expect(nudge(bar('0.1 2. 1:0', '0.6 8. 2:1', '0.9 16 3:2'), 2, 3, 1)).toMatch(/bar line/);
    expect(nudge(bar('0.1 8t3 1:0', '0.2 8t3 1:0', '0.3 8t3 1:0', '0.5 2. 2:1'), 0, 1, 1)).toMatch(/tuplets/);
  });
});

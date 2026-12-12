import { describe, expect, it } from 'vitest';
import { formatBeat, type Beat, type Note, type ParsedSystem } from '@tabpdfplay/shared';
import { canJoin, joinRepeats, pitchesInBar, tieHolds } from './joinRepeats';

const DROP_D = [64, 59, 55, 50, 45, 38];

const n = (string: number, fret: number, tie = false): Note => ({ string, fret, dead: false, tie, legato: false, slide: 'none', bend: null });
const beat = (...notes: Note[]): Beat => ({ x: 0, duration: 8, dots: 0, tuplet: null, rest: !notes.length, palmMute: false, letRing: false, notes: [...notes].sort((a, b) => a.string - b.string) });
const line = (...bars: Beat[][]): ParsedSystem => ({ bars: bars.map((beats) => ({ number: null, timeSignature: null, tempo: null, beats })) });
const text = (sys: ParsedSystem) => sys.bars.map((b) => b.beats.map((x) => formatBeat(x).replace(/^\S+ /, '')).join(' | '));
const whole = { from: [0, 0] as [number, number], to: [9, 9] as [number, number], pitch: null };

describe('joining repeated notes', () => {
  it('ties a bass note struck again as the melody moves', () => {
    // Open D (6:0) rings under a melody, but was heard again with each melody note.
    const lines = [line([beat(n(6, 0), n(1, 0)), beat(n(6, 0), n(1, 2)), beat(n(6, 0), n(1, 3))])];
    const r = joinRepeats(lines, DROP_D, whole);
    expect(r.joined).toBe(2);
    expect(text(r.lines[0])).toEqual(['8 1:0 6:0 | 8 1:2 6:0t | 8 1:3 6:0t']);
    expect(r.changed).toEqual([0]);
  });

  it('moves the note to the string it was ringing on', () => {
    // D3 on the 4th string open, then fretted as 5:5: the same pitch.
    const lines = [line([beat(n(4, 0)), beat(n(5, 5), n(1, 0))])];
    expect(text(joinRepeats(lines, DROP_D, whole).lines[0])).toEqual(['8 4:0 | 8 1:0 4:0t']);
  });

  it('leaves notes struck again after a gap or a rest', () => {
    const lines = [line([beat(n(6, 0)), beat(n(1, 0)), beat(n(6, 0)), beat(), beat(n(6, 0))])];
    expect(joinRepeats(lines, DROP_D, whole).joined).toBe(0);
  });

  it('joins across bars and lines, only in the range and pitch asked for', () => {
    const lines = [line([beat(n(6, 0)), beat(n(6, 0))], [beat(n(6, 0), n(2, 3))]), line([beat(n(6, 0), n(2, 3))])];
    const bar2 = joinRepeats(lines, DROP_D, { from: [0, 1], to: [1, 0], pitch: 38 });
    expect(bar2.joined).toBe(2);
    expect(text(bar2.lines[0])).toEqual(['8 6:0 | 8 6:0', '8 2:3 6:0t']);
    expect(text(bar2.lines[1])).toEqual(['8 2:3 6:0t']);
    expect(bar2.changed).toEqual([0, 1]);
    expect(lines[0].bars[1].beats[0].notes[1].tie).toBe(false); // input untouched
  });

  it("doesn't move a note onto a string another note in its beat is using", () => {
    const lines = [line([beat(n(4, 0)), beat(n(5, 5), n(4, 2))])];
    const r = joinRepeats(lines, DROP_D, whole);
    expect(r).toMatchObject({ joined: 0, blocked: 1 });
  });

  it('joins a single note, and says which can be joined', () => {
    const lines = [line([beat(n(6, 0), n(1, 0)), beat(n(6, 0), n(1, 0))])];
    const at = { line: 0, bar: 0, beat: 1 };
    expect(canJoin(lines, DROP_D, at, 6)).toBe(true);
    expect(canJoin(lines, DROP_D, { ...at, beat: 0 }, 6)).toBe(false);
    const r = joinRepeats(lines, DROP_D, { from: [0, 0], to: [0, 0], pitch: null, only: { ...at, string: 1 } });
    expect(text(r.lines[0])).toEqual(['8 1:0 6:0 | 8 1:0t 6:0']);
  });

  it("says whether a note's tie holds", () => {
    const lines = [line([beat(n(3, 19)), beat(n(3, 2, true), n(2, 3))], [beat(n(1, 0)), beat(n(3, 2, true))])];
    expect(tieHolds(lines, { line: 0, bar: 0, beat: 1 }, 3)).toBe(false); // 3:19 before it
    expect(tieHolds(lines, { line: 0, bar: 1, beat: 1 }, 3)).toBe(true); // across a bar and other strings
    expect(tieHolds(lines, { line: 0, bar: 0, beat: 1 }, 2)).toBe(false); // not tied
  });

  it('lists the pitches struck in a bar', () => {
    expect(pitchesInBar(line([beat(n(6, 0), n(1, 0)), beat(n(6, 0, true), n(4, 0))]), 0, DROP_D)).toEqual([38, 50, 64]);
  });
});

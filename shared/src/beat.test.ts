import { describe, expect, it } from 'vitest';
import { BeatSyntaxError, formatBeat, parseBeat } from './beat.ts';
import { checkBarLengths, fraction } from './rhythm.ts';
import { fromWire } from './wire.ts';

describe('parseBeat', () => {
  it('parses a chord with let ring and a pull-off', () => {
    const b = parseBeat('0.15 8 LR 1:12h 2:11 3:10 4:0');
    expect(b).toMatchObject({ x: 0.15, duration: 8, dots: 0, tuplet: null, letRing: true, rest: false });
    expect(b.notes.map((n) => `${n.string}:${n.fret}`)).toEqual(['1:12', '2:11', '3:10', '4:0']);
    expect(b.notes[0].legato).toBe(true);
    expect(b.notes[1].legato).toBe(false);
  });

  it('parses dots, tuplets, ties, rests, palm mute', () => {
    expect(parseBeat('0.35 8. 1:11')).toMatchObject({ duration: 8, dots: 1 });
    expect(parseBeat('0.4 16t3 3:7s').tuplet).toEqual({ n: 3, inSpaceOf: 2 });
    expect(parseBeat('0.4 8t5:4 3:7').tuplet).toEqual({ n: 5, inSpaceOf: 4 });
    expect(parseBeat('0.66 4 1:11t').notes[0].tie).toBe(true);
    expect(parseBeat('0.5 4 R')).toMatchObject({ rest: true, notes: [] });
    expect(parseBeat('0.2 8 PM 6:0').palmMute).toBe(true);
  });

  it('parses bends, releases, slides and dead notes', () => {
    expect(parseBeat('0.5 4 3:7b2').notes[0].bend).toEqual({ semitones: 2, release: false });
    expect(parseBeat('0.5 4 3:7b1r').notes[0].bend).toEqual({ semitones: 1, release: true });
    expect(parseBeat('0.5 4 3:7b0.5').notes[0].bend).toEqual({ semitones: 0.5, release: false });
    expect(parseBeat('0.5 4 5:7i').notes[0].slide).toBe('inBelow');
    expect(parseBeat('0.5 4 5:7o').notes[0].slide).toBe('outDown');
    expect(parseBeat('0.5 8 5:x 6:x').notes.every((n) => n.dead)).toBe(true);
  });

  it('rejects malformed beats with a useful message', () => {
    for (const bad of ['0.5 4', '0.5 3 1:2', '0.5 4 7:2', '0.5 4 1:2q', '0.5 4 R 1:2', '0.5 4 1:2 1:3', 'a 4 1:2', '0.5 4 1:2r', '0.5 g8 R']) {
      expect(() => parseBeat(bad), bad).toThrow(BeatSyntaxError);
    }
  });

  it('round-trips through formatBeat', () => {
    for (const s of ['0.15 8 LR 1:12h 2:11 3:10 4:0', '0.66 4 1:11t', '0.4 16t3 3:7s', '0.5 4 R', '0.2 8. PM 6:0', '0.5 4 3:7b1r', '0.5 8t5:2 5:x', '0.14 g8 3:12s']) {
      expect(formatBeat(parseBeat(s))).toBe(s);
    }
  });
});

describe('bar lengths', () => {
  it('gives a grace note no time', () => {
    const { system } = fromWire({ bars: [{ number: 1, time: '2/4', tempo: null, beats: ['0.1 4 1:0', '0.4 g8 3:5', '0.5 4 3:7'] }] });
    expect(checkBarLengths(system.bars, null).size).toBe(0);
  });

  const wire = {
    bars: [
      { number: 3, time: '4/4', tempo: null, beats: ['0.1 4 1:0', '0.3 4 1:0', '0.5 4 1:0', '0.7 4 1:0'] },
      { number: 4, time: null, tempo: null, beats: ['0.1 4 1:0', '0.3 4 1:0', '0.5 2 1:0'] },
      { number: 5, time: '2/4', tempo: null, beats: ['0.2 16 1:13', '0.4 8. 1:11', '0.7 4 1:11t'] },
      { number: 6, time: '3/4', tempo: null, beats: ['0.2 8t3 1:1', '0.3 8t3 1:1', '0.4 8t3 1:1', '0.6 2 R'] },
    ],
  };

  it('accepts bars that fill their time signature, carrying it forward', () => {
    const { system, errors } = fromWire(wire);
    expect(errors).toEqual([]);
    expect(checkBarLengths(system.bars, null).size).toBe(0);
  });

  it('reports bars that do not add up', () => {
    const { system } = fromWire({ bars: [{ ...wire.bars[0], beats: wire.bars[0].beats.slice(1) }] });
    expect([...checkBarLengths(system.bars, null).values()]).toEqual([
      'bar 3: beats add up to 3/4 but the time signature is 4/4',
    ]);
  });

  it('skips bars before the first known time signature', () => {
    const { system } = fromWire({ bars: [{ ...wire.bars[1], beats: ['0.1 4 1:0'] }] });
    expect(checkBarLengths(system.bars, null).size).toBe(0);
    expect(checkBarLengths(system.bars, [4, 4]).size).toBe(1);
  });

  it('formats fractions', () => {
    expect(fraction(0.875)).toBe('7/8');
    expect(fraction(1)).toBe('1/1');
    expect(fraction(1 / 3)).toBe('1/3');
  });
});

describe('fromWire', () => {
  it('collects syntax errors and keeps the good beats', () => {
    const { system, errors } = fromWire({
      bars: [{ number: 7, time: '4 / 4', tempo: 105, beats: ['0.1 4 1:0', '0.3 4 9:9', '0.5 2 1:0'] }],
    });
    expect(system.bars[0].timeSignature).toEqual([4, 4]);
    expect(system.bars[0].tempo).toBe(105);
    expect(system.bars[0].beats).toHaveLength(2);
    expect(errors).toEqual(['bar 7: "0.3 4 9:9": bad note "9:9"']);
  });
});

import { describe, expect, it } from 'vitest';
import { arrange, dropOvertones } from './arrange.ts';
import { buildGrid, beatPosition, tempoMarks } from './grid.ts';
import { fretChords } from './fretting.ts';
import { formatBeat } from '../beat.ts';
import { checkBarLengths } from '../rhythm.ts';
import type { Detection, DetectedNote } from './detection.ts';
import type { Bar } from '../model.ts';

const STANDARD = [64, 59, 55, 50, 45, 40];

/** Beats every `beat` seconds for `bars` bars of `n`, with an optional per-beat wobble. */
function beats(bars: number, n = 4, beat = 0.5, wobble = (_i: number) => 0, offset = 0) {
  const times = Array.from({ length: bars * n + 1 }, (_, i) => offset + i * beat + wobble(i));
  return { beats: times, downbeats: times.filter((_, i) => i % n === 0) };
}

function note(start: number, end: number, pitch: number, velocity = 0.8): DetectedNote {
  return { start, end, pitch, velocity };
}

function detection(notes: DetectedNote[], grid = beats(4)): Detection {
  return { version: 1, duration: 10, notes, ...grid };
}

const text = (bars: Bar[]) => bars.map((b) => b.beats.map(formatBeat).join(' | '));

/** Every bar must add up to its time signature. */
function expectWholeBars(bars: Bar[]) {
  expect([...checkBarLengths(bars, null).values()]).toEqual([]);
}

describe('buildGrid', () => {
  it('uses the heard bar length and starts on a bar line', () => {
    const g = buildGrid(beats(3, 3).beats, beats(3, 3).downbeats, 0, 4);
    expect(g.beatsPerBar).toBe(3);
    expect(g.times[0]).toBe(0);
    expect((g.times.length - 1) % 3).toBe(0);
  });

  it('uses 4 beats a bar when the bar starts heard disagree', () => {
    // From the helper on a recording with no accents: bar starts all over the place.
    const b = Array.from({ length: 16 }, (_, i) => 0.5 + i * 0.6);
    const down = [0, 3, 4, 6, 7, 8, 9, 11, 12, 13].map((i) => b[i]);
    expect(buildGrid(b, down, 0.5, 9.5).beatsPerBar).toBe(4);
  });

  it('fills out a pickup bar before the first bar line', () => {
    // Bar lines on beats 1, 5, 9…: beat 0 is a one-beat pickup.
    const b = Array.from({ length: 13 }, (_, i) => i * 0.5);
    const g = buildGrid(b, [0.5, 2.5, 4.5], 0, 5);
    expect(g.beatsPerBar).toBe(4);
    // Three beats added before so the pickup becomes the end of a whole bar.
    expect(g.times[3]).toBeCloseTo(0);
    expect(g.times[4]).toBeCloseTo(0.5);
  });

  it('follows the heard beats when the tempo drifts', () => {
    const b = [0, 0.5, 1.1, 1.8, 2.6];
    const g = buildGrid(b, [0], 0, 2.6);
    expect(beatPosition(g, 1.1)).toBeCloseTo(2);
    expect(beatPosition(g, 1.45)).toBeCloseTo(2.5);
  });

  it('marks tempo once, and again only when it settles somewhere clearly different', () => {
    const marks = tempoMarks([120, 118, 122, 119, 121, 120, 90, 91, 89, 90, 90]);
    expect(marks[0]).toBe(120);
    expect(marks.filter((m) => m !== null)).toEqual([120, 90]);
  });
});

describe('fretChords', () => {
  it('plays an open E major chord in first position', () => {
    const { fingerings } = fretChords([{ pitches: [64, 59, 56, 52, 47, 40], time: 0 }], { tuning: STANDARD });
    expect(fingerings[0].positions.map((p) => `${p!.string}:${p!.fret}`)).toEqual(['1:0', '2:0', '3:1', '4:2', '5:2', '6:0']);
  });

  it('moves smoothly through a high melody, without big jumps', () => {
    // A major scale from A4 upwards, and back down.
    const scale = [69, 71, 73, 74, 76, 74, 73, 71, 69].map((p, i) => ({ pitches: [p], time: i * 0.25 }));
    const { fingerings } = fretChords(scale, { tuning: STANDARD });
    const frets = fingerings.map((f) => f.positions[0]!.fret);
    frets.slice(1).forEach((f, i) => expect(Math.abs(f - frets[i])).toBeLessThanOrEqual(3));
    expect(frets).not.toContain(0);
  });

  it('leaves out notes below the lowest string', () => {
    const { fingerings, dropped } = fretChords([{ pitches: [45, 30], time: 0 }], { tuning: STANDARD });
    expect(dropped).toBe(1);
    expect(fingerings[0].positions[1]).toBeNull();
  });

  it('uses a lowered string in drop D', () => {
    const dropD = [64, 59, 55, 50, 45, 38];
    const { fingerings } = fretChords([{ pitches: [38], time: 0 }], { tuning: dropD });
    expect(fingerings[0].positions[0]).toEqual({ string: 6, fret: 0 });
  });
});

describe('arrange', () => {
  it('writes quarter notes on the beat as quarters', () => {
    const notes = [0, 0.5, 1, 1.5].map((t, i) => note(t, t + 0.45, [40, 42, 44, 45][i]));
    const { bars, warnings } = arrange(detection(notes), { tuning: STANDARD });
    expect(warnings).toEqual([]);
    expect(bars).toHaveLength(1);
    expect(bars[0].timeSignature).toEqual([4, 4]);
    expect(bars[0].tempo).toBe(120);
    expect(bars[0].beats.map((b) => `${b.duration}${b.rest ? 'R' : ''}`)).toEqual(['4', '4', '4', '4']);
    expect(bars[0].beats[0].notes).toEqual([expect.objectContaining({ string: 6, fret: 0 })]);
    expectWholeBars(bars);
  });

  it('snaps slightly early and late notes and keeps the bars whole', () => {
    const times = [0.02, 0.24, 0.51, 0.77, 0.98, 1.27, 1.49, 1.76];
    const notes = times.map((t) => note(t, t + 0.2, 57));
    const { bars } = arrange(detection(notes), { tuning: STANDARD });
    expect(bars[0].beats.every((b) => b.duration === 8 && !b.rest)).toBe(true);
    expect(bars[0].beats).toHaveLength(8);
    expectWholeBars(bars);
  });

  it('writes eighth-note triplets', () => {
    const t = [0, 0.5 / 3, 1 / 3, 0.5];
    const notes = t.map((s) => note(s, s + 0.15, 60));
    const { bars } = arrange(detection(notes), { tuning: STANDARD });
    const first = bars[0].beats.slice(0, 3);
    expect(first.every((b) => b.duration === 8 && b.tuplet?.n === 3)).toBe(true);
    expectWholeBars(bars);
  });

  it('adds rests where the playing stops', () => {
    // Beat 1 short, then silence until beat 3.
    const notes = [note(0, 0.2, 52), note(1, 1.95, 52)];
    const { bars } = arrange(detection(notes), { tuning: STANDARD });
    expect(text(bars)[0]).toMatch(/R/);
    expectWholeBars(bars);
  });

  it('ties a note held across a bar line', () => {
    const notes = [note(1.5, 2.95, 55)];
    const { bars } = arrange(detection(notes), { tuning: STANDARD });
    expect(bars).toHaveLength(2);
    const tied = bars[1].beats[0];
    expect(tied.rest).toBe(false);
    expect(tied.notes[0].tie).toBe(true);
    expectWholeBars(bars);
  });

  it('groups notes struck together into one chord', () => {
    const chord = [40, 47, 52, 56, 59, 64].map((p, i) => note(0.01 * i, 1.9, p));
    const { bars } = arrange(detection(chord), { tuning: STANDARD });
    expect(bars[0].beats[0].notes).toHaveLength(6);
    expectWholeBars(bars);
  });

  it('keeps notation steady when the playing speeds up and slows down', () => {
    const grid = beats(2, 4, 0.5, (i) => [0, 0.03, -0.02, 0.05, 0.1, 0.12, 0.15, 0.1, 0.06][i] ?? 0);
    const notes = grid.beats.slice(0, 8).map((t) => note(t + 0.01, t + 0.4, 62));
    const { bars } = arrange(detection(notes, grid), { tuning: STANDARD });
    expect(bars).toHaveLength(2);
    expect(bars.flatMap((b) => b.beats).every((b) => b.duration === 4 && !b.rest)).toBe(true);
  });

  it('counts the beat from beatNotes, whichever notes are written', () => {
    // Fast notes in threes, of which the notes written are every other first one: alone,
    // those would be counted in 12/8 at half the speed.
    const fast = Array.from({ length: 192 }, (_, i) => note(i * 0.125, i * 0.125 + 0.1, 52 + (i % 3), i % 3 ? 0.3 : 0.9));
    const written = fast.filter((_, i) => i % 6 === 0);
    const times = (d: Detection) => arrange(d, { tuning: STANDARD, timeSignature: [12, 8] }).places.map((p) => p.times);
    const guitar: Detection = { ...detection(written, beats(12)), detector: 'guitar', beatNotes: fast };
    const bar = (t: number[][]) => t[1][0] - t[0][0];
    expect(bar(times(detection(fast, beats(12))))).toBeCloseTo(1.5);
    expect(bar(times(guitar))).toBeCloseTo(1.5);
    expect(bar(times({ ...guitar, beatNotes: undefined }))).toBeCloseTo(3);
    expect(arrange(guitar, { tuning: STANDARD }).bars.flatMap((b) => b.beats).filter((b) => b.notes.length)).toHaveLength(written.length);
  });

  it("leaves out notes the guitar can't play, without leaving a gap", () => {
    const notes = [note(0, 0.95, 52), note(0.2, 0.3, 90), note(1, 1.95, 30)];
    const { bars, warnings } = arrange(detection(notes), { tuning: STANDARD });
    expect(warnings).toEqual(["2 notes outside the guitar's range in this tuning were left out."]);
    expect(text(bars)[0].split(' | ')[0]).toMatch(/^\S+ 2 /);
  });

  it('leaves out silent bars before the first note', () => {
    const notes = [note(4.01, 4.4, 52)];
    const { bars, startTime } = arrange(detection(notes, beats(4)), { tuning: STANDARD });
    expect(bars).toHaveLength(1);
    expect(bars[0].number).toBe(1);
    expect(startTime).toBeCloseTo(4);
    expect(bars[0].tempo).toBe(120);
  });

  it('works in 3/4', () => {
    const notes = [0, 0.5, 1, 1.5, 2, 2.5].map((t) => note(t, t + 0.45, 59));
    const { bars } = arrange(detection(notes, beats(2, 3)), { tuning: STANDARD });
    expect(bars[0].timeSignature).toEqual([3, 4]);
    expect(bars).toHaveLength(2);
    expectWholeBars(bars);
  });

  it('keeps every bar whole on random input', () => {
    let seed = 7;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let run = 0; run < 25; run++) {
      const notes = Array.from({ length: 40 }, () => {
        const s = rand() * 15;
        return note(s, s + 0.05 + rand() * 2, 40 + Math.floor(rand() * 40), rand());
      });
      const grid = beats(10, 2 + Math.floor(rand() * 4), 0.4 + rand() * 0.3, () => (rand() - 0.5) * 0.06);
      const { bars } = arrange(detection(notes, grid), { tuning: STANDARD });
      expectWholeBars(bars);
      for (const b of bars) for (const beat of b.beats) {
        const strings = beat.notes.map((n) => n.string);
        expect(new Set(strings).size).toBe(strings.length);
      }
    }
  });
});

describe('arrange in compound time', () => {
  /** A 12/8 piece: dotted-quarter beats of 0.45 s, each three eighths with a low note
   *  on the beat, like an arpeggio. The tracker heard beats at two-thirds of that. */
  function compoundPiece(bars = 6) {
    const beat = 0.45;
    const notes: DetectedNote[] = [];
    for (let b = 0; b < bars * 4; b++) {
      for (let k = 0; k < 3; k++) {
        const t = 0.2 + b * beat + (k * beat) / 3;
        notes.push(note(t, t + beat / 3 - 0.02, k === 0 ? 45 : [57, 60, 64][(b + k) % 3], k === 0 ? 0.9 : 0.6));
      }
    }
    const tracker = Array.from({ length: Math.round((bars * 4 * beat) / 0.3) + 2 }, (_, i) => 0.2 + i * 0.3);
    return { version: 1 as const, duration: bars * 4 * beat + 1, notes, beats: tracker, downbeats: [] };
  }

  it('writes 12/8 in eighths when asked', () => {
    // (Chosen automatically only for strongly accented threes: see metre.test.ts.)
    const r = arrange(compoundPiece(), { tuning: STANDARD, timeSignature: [12, 8] });
    expect(r.timeSignature).toEqual([12, 8]);
    expect(r.autoTimeSignature).toBe(false);
    expect(r.beatQuarters).toBe(1.5);
    expect(r.bars[0].timeSignature).toEqual([12, 8]);
    const values = r.bars.flatMap((b) => b.beats).filter((b) => !b.rest).map((b) => `${b.duration}${'.'.repeat(b.dots)}`);
    expect(values.filter((v) => v === '8').length / values.length).toBeGreaterThan(0.9);
    // Tempo is in quarter notes, as Guitar Pro counts it: a dotted quarter of 0.45 s is
    // 133 dotted quarters, or 200 quarters, a minute.
    expect(r.bars[0].tempo).toBeGreaterThan(190);
    expect(r.bars[0].tempo).toBeLessThan(210);
    expectWholeBars(r.bars);
  });

  it('writes the time signature asked for', () => {
    const six = arrange(compoundPiece(), { tuning: STANDARD, timeSignature: [6, 8] });
    expect(six.timeSignature).toEqual([6, 8]);
    expect(six.autoTimeSignature).toBe(false);
    expectWholeBars(six.bars);
    const four = arrange(compoundPiece(), { tuning: STANDARD, timeSignature: [4, 4] });
    expect(four.timeSignature).toEqual([4, 4]);
    expectWholeBars(four.bars);
  });

  it('reports where each beat falls', () => {
    const r = arrange(compoundPiece(), { tuning: STANDARD, timeSignature: [12, 8] });
    expect(r.places).toHaveLength(r.bars.length);
    expect(r.places.every((p) => p.times.length === 5)).toBe(true);
    expect(r.places[0].times[0]).toBeCloseTo(r.startTime);
    expect(r.places[0].times[1] - r.places[0].times[0]).toBeCloseTo(0.45, 1);
  });

  it('keeps every bar whole on random input in 6/8 and 9/8', () => {
    let seed = 11;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let run = 0; run < 20; run++) {
      const notes = Array.from({ length: 40 }, () => {
        const s = rand() * 15;
        return note(s, s + 0.05 + rand() * 2, 40 + Math.floor(rand() * 40), rand());
      });
      const grid = beats(10, 4, 0.4 + rand() * 0.3, () => (rand() - 0.5) * 0.06);
      const { bars } = arrange(detection(notes, grid), { tuning: STANDARD, timeSignature: run % 2 ? [6, 8] : [9, 8], slowerBeat: run % 4 < 2 });
      expectWholeBars(bars);
    }
  });

  it('counts beats twice as long when asked, in shorter note values', () => {
    const normal = arrange(compoundPiece(8), { tuning: STANDARD, timeSignature: [12, 8] });
    const slow = arrange(compoundPiece(8), { tuning: STANDARD, timeSignature: [12, 8], slowerBeat: true });
    expect(slow.timeSignature).toEqual([12, 8]);
    expect(Math.abs(slow.bars.length - normal.bars.length / 2)).toBeLessThanOrEqual(1);
    const values = slow.bars.flatMap((b) => b.beats).filter((b) => !b.rest).map((b) => b.duration);
    expect(values.filter((v) => v === 16).length / values.length).toBeGreaterThan(0.9);
    expect(slow.bars[0].tempo).toBeGreaterThan(95);
    expect(slow.bars[0].tempo).toBeLessThan(105);
    // The beat starts on the low notes.
    expect(slow.bars[0].beats[0].notes.map((n) => n.string)).toContain(5);
    expectWholeBars(slow.bars);
  });

  it('writes 32nds with slower beats where the playing is fast', () => {
    // Sixteenths at 0.45 s a dotted quarter, counted twice as slowly.
    const notes = Array.from({ length: 96 }, (_, i) => note(0.2 + i * 0.075, 0.2 + i * 0.075 + 0.06, 60 + (i % 5), i % 6 ? 0.6 : 0.9));
    const det = { version: 1 as const, duration: 9, notes, beats: Array.from({ length: 30 }, (_, i) => 0.2 + i * 0.3), downbeats: [] };
    const { bars } = arrange(det, { tuning: STANDARD, timeSignature: [6, 8], slowerBeat: true });
    const values = bars.flatMap((b) => b.beats).filter((b) => !b.rest).map((b) => b.duration);
    expect(values.filter((v) => v === 32).length / values.length).toBeGreaterThan(0.8);
    expectWholeBars(bars);
  });

  it("warns about a time signature it can't write", () => {
    const r = arrange(compoundPiece(), { tuning: STANDARD, timeSignature: [5, 8] });
    expect(r.warnings.join(' ')).toMatch(/5\/8 isn't supported/);
  });
});

describe('dropOvertones', () => {
  it('drops quiet overtones heard with a single note', () => {
    const kept = dropOvertones([note(0.5, 1, 45, 0.81), note(0.5, 0.9, 57, 0.42), note(0.54, 0.9, 79, 0.32)]);
    expect(kept.map((n) => n.pitch)).toEqual([45]);
  });

  it('drops a quiet octave heard with a single note', () => {
    const kept = dropOvertones([note(0.5, 1, 45, 0.81), note(0.5, 0.9, 57, 0.42)]);
    expect(kept.map((n) => n.pitch)).toEqual([45]);
  });

  it('keeps octaves inside chords, and loud octaves', () => {
    // Fuller chords keep quiet octaves; power chords have octaves about as loud as the root.
    const chord = [note(0, 2, 40, 0.85), note(0, 2, 47, 0.7), note(0, 2, 52, 0.4), note(0, 2, 64, 0.28)];
    expect(dropOvertones(chord)).toHaveLength(4);
    const power = [note(0, 2, 40, 0.85), note(0, 2, 47, 0.8), note(0, 2, 52, 0.7)];
    expect(dropOvertones(power)).toHaveLength(3);
    expect(dropOvertones([note(0, 1, 45, 0.8), note(0, 1, 57, 0.7)])).toHaveLength(2);
  });
});

describe('what was heard of each note', () => {
  it('keeps how loud each note was, by string', () => {
    const notes = [note(0, 0.4, 64, 0.9), note(0, 0.4, 40, 0.3), note(0.5, 0.9, 59, 0.6), note(1, 1.4, 55, 0.5), note(1.5, 1.9, 50, 0.7)];
    const { bars } = arrange(detection(notes), { tuning: STANDARD });
    const heard = bars.flatMap((b) => b.beats.flatMap((x) => x.notes.map((n) => [n.string, n.fret, n.velocity])));
    expect(heard).toEqual([
      [1, 0, 0.9],
      [6, 0, 0.3],
      [2, 0, 0.6],
      [3, 0, 0.5],
      [4, 0, 0.7],
    ]);
    // Levels measured in the recording go with them; notes heard twice keep the louder.
    const leveled = [{ ...note(0, 0.4, 64, 0.8), level: 12.5 }, { ...note(0.005, 0.3, 64, 0.8), level: 14 }, { ...note(0.5, 0.9, 59, 0.6), level: 9 }];
    const withLevels = arrange(detection(leveled), { tuning: STANDARD }).bars.flatMap((b) => b.beats.flatMap((x) => x.notes.map((n) => n.level)));
    expect(withLevels).toEqual([14, 9]);
    // Notes without measured attacks have no chance.
    expect(bars.flatMap((b) => b.beats.flatMap((x) => x.notes)).every((n) => n.chance === undefined)).toBe(true);
  });

  it('gives each note its chance of having been played, also when all are kept', () => {
    const attack = { rise: 5, phaseMin: 1, phaseMean: 1.5 };
    const notes: DetectedNote[] = [0, 0.5, 1, 1.5].flatMap((t) => [
      { ...note(t, t + 0.45, 45, 0.8), ...attack },
      { ...note(t + 0.01, t + 0.2, 57, 0.2), rise: 0.5, phaseMin: 0.1, phaseMean: 0.2 },
    ]);
    const chances = (keepUnlikely: boolean) =>
      arrange(detection(notes), { tuning: STANDARD, keepUnlikely }).bars.flatMap((b) => b.beats.flatMap((x) => x.notes.map((n) => n.chance)));
    const all = chances(true);
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((c) => c !== undefined && c >= 0 && c <= 1)).toBe(true);
    // Those left out by default were the doubtful ones.
    const kept = chances(false);
    expect(kept.every((c) => c! >= 0.4)).toBe(true);
    expect(Math.min(...all.map((c) => c!))).toBeLessThanOrEqual(Math.min(...kept.map((c) => c!)));
  });
});

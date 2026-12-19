import * as alphaTab from '@coderline/alphatab';
import { describe, expect, it } from 'vitest';
import { fromWire, type WireSystem } from '@tabpdfplay/shared';
import type { Score, ScoreBar } from '../model/score';
import type { Note } from '@tabpdfplay/shared';
import { scoreToNotes } from '../ingest/scoreFile';
import { applyVelocities, barAtTick, barStartTicks, heardOf, loudnessScale, shadeOf, synthLoudest, toAlphaTab, velocityBelowLoudest, type BuildOptions } from './toAlphaTab';

const { midi } = alphaTab;
const QUARTER = 960;

/** Build our Score from compact wire bars (null = an unparsed bar). */
function score(bars: (WireSystem['bars'][number] | null)[], tempo = 120): Score {
  let ts: [number, number] = [4, 4];
  const parsed = fromWire({ bars: bars.filter((b) => b !== null) }).system.bars;
  let k = 0;
  const out: ScoreBar[] = bars.map((b, index) => {
    const bar = b ? parsed[k++] : null;
    ts = bar?.timeSignature ?? ts;
    return { index, system: 0, page: 0, x0: 0, x1: 100, bar, timeSignature: ts, problem: null };
  });
  return { tempo, bars: out };
}

interface Ev {
  tick: number;
  type: string;
  key?: number;
  value?: number;
}

function events(s: Score, program?: number): Ev[] {
  const settings = new alphaTab.Settings();
  const at = toAlphaTab(s, { program, settings });
  const file = new midi.MidiFile();
  new midi.MidiFileGenerator(at, settings, new midi.AlphaSynthMidiFileHandler(file)).generate();
  return file.events.flatMap((e): Ev[] => {
    if (e instanceof midi.NoteOnEvent) return [{ tick: e.tick, type: 'on', key: e.noteKey }];
    if (e instanceof midi.TempoChangeEvent) return [{ tick: e.tick, type: 'tempo', value: e.beatsPerMinute }];
    if (e instanceof midi.ProgramChangeEvent) return [{ tick: e.tick, type: 'program', value: e.program }];
    return [];
  });
}

const notesOn = (evs: Ev[]) => evs.filter((e) => e.type === 'on').map((e) => [e.tick, e.key]);

describe('toAlphaTab', () => {
  it('maps strings and frets to the right pitches (top line = high e)', () => {
    // From the readme: fret 5 on the top line is A (MIDI 69).
    const evs = events(score([{ number: 1, time: '4/4', tempo: null, beats: ['0.1 4 1:5', '0.3 4 6:0', '0.5 4 2:1', '0.7 4 3:2 4:2'] }]));
    expect(notesOn(evs)).toEqual([
      [0, 69],
      [QUARTER, 40],
      [QUARTER * 2, 60],
      [QUARTER * 3, 57],
      [QUARTER * 3, 52],
    ]);
  });

  it('plays in a custom tuning', () => {
    // Open D (D A D F# A D): open bottom string is D2 (38), fret 5 on the top string is G4 (67).
    const s = { ...score([{ number: 1, time: '4/4', tempo: null, beats: ['0.1 2 6:0', '0.6 2 1:5'] }]), tuning: [62, 57, 54, 50, 45, 38] };
    expect(notesOn(events(s))).toEqual([
      [0, 38],
      [QUARTER * 2, 67],
    ]);
    expect(toAlphaTab(s).tracks[0].staves[0].stringTuning.tunings).toEqual([62, 57, 54, 50, 45, 38]);
  });

  it('times dots, tuplets and 32nds', () => {
    const evs = events(
      score([
        { number: 1, time: '2/4', tempo: null, beats: ['0.1 16 1:13', '0.3 8. 1:11', '0.6 8t3 1:0', '0.7 8t3 1:0', '0.8 8t3 1:0'] },
        { number: 2, time: null, tempo: null, beats: ['0.1 32 1:1', '0.2 32 1:2', '0.3 16 1:3', '0.5 4. 1:4'] },
      ]),
    );
    expect(notesOn(evs).map(([t]) => t)).toEqual([
      0, 240, 960, 1280, 1600,
      1920, 2040, 2160, 2400,
    ]);
  });

  it('does not re-strike tied notes', () => {
    const evs = events(score([{ number: 1, time: '2/4', tempo: null, beats: ['0.2 16 2:13', '0.4 8. 2:11', '0.7 4 2:11t'] }]));
    expect(notesOn(evs)).toEqual([
      [0, 72],
      [240, 70],
    ]);
  });

  it('lets a tied note ring on while other strings play', () => {
    const evs = events(score([{ number: 1, time: '4/4', tempo: null, beats: ['0.1 4 3:2 1:0', '0.3 4 1:1', '0.5 4 3:2t 1:3', '0.7 4 3:2t 1:5'] }]));
    expect(notesOn(evs)).toEqual([
      [0, 64],
      [0, 57],
      [QUARTER, 65],
      [QUARTER * 2, 67],
      [QUARTER * 3, 69],
    ]);
  });

  it('plays a tied note whose note before on the string is another fret', () => {
    // The 3:2 tie has nothing to continue (3:19 is another pitch), so it is struck, and the
    // ties after it continue it: before, all of the A's went silent and the D rang instead.
    const evs = events(score([
      { number: 1, time: '4/4', tempo: null, beats: ['0.1 2 3:19', '0.6 2 4:0'] },
      { number: 2, time: null, tempo: null, beats: ['0.1 2 2:3 3:2t', '0.6 4 3:2t', '0.8 4 3:2t'] },
    ]));
    expect(notesOn(evs)).toEqual([
      [0, 74],
      [QUARTER * 2, 50],
      [QUARTER * 4, 62],
      [QUARTER * 4, 57],
    ]);
  });

  it('fills unparsed bars with rests so later bars keep their timing', () => {
    const s = score([
      { number: 1, time: '3/4', tempo: null, beats: ['0.5 2. 1:0'] },
      null,
      { number: 3, time: null, tempo: null, beats: ['0.5 2. 1:0'] },
    ]);
    expect(notesOn(events(s))).toEqual([
      [0, 64],
      [QUARTER * 6, 64],
    ]);
    const at = toAlphaTab(s);
    expect(barStartTicks(at)).toEqual([0, QUARTER * 3, QUARTER * 6]);
  });

  it('sets the instrument, starting tempo and tempo changes', () => {
    const evs = events(
      score(
        [
          { number: 1, time: '4/4', tempo: null, beats: ['0.5 1 1:0'] },
          { number: 2, time: null, tempo: 140, beats: ['0.5 1 1:0'] },
        ],
        105,
      ),
      29,
    );
    expect(evs.filter((e) => e.type === 'tempo')).toEqual([
      { tick: 0, type: 'tempo', value: 105 },
      { tick: QUARTER * 4, type: 'tempo', value: 140 },
    ]);
    expect(evs.filter((e) => e.type === 'program').every((e) => e.value === 29)).toBe(true);
  });

  it('sets effects on the alphaTab notes', () => {
    const at = toAlphaTab(
      score([{ number: 1, time: '4/4', tempo: null, beats: ['0.1 4 LR 1:12h', '0.3 4 PM 1:10s', '0.5 4 1:12 3:7b2r', '0.7 4 5:x'] }]),
    );
    const beats = at.tracks[0].staves[0].bars[0].voices[0].beats;
    const [a, b, c, d] = beats.map((bt) => bt.notes);
    expect(a[0]).toMatchObject({ string: 6, isLetRing: true, isHammerPullOrigin: true });
    // A slide needs a following note on the same string (the 12 in beat 3).
    expect(b[0]).toMatchObject({ isPalmMute: true, slideOutType: alphaTab.model.SlideOutType.Shift });
    const bent = c.find((n) => n.string === 4)!;
    expect(bent.bendType).toBe(alphaTab.model.BendType.BendRelease);
    expect(bent.maxBendPoint?.value).toBe(4);
    expect(d[0].isDead).toBe(true);
  });
});

describe('barAtTick', () => {
  it('finds the bar containing a tick', () => {
    const starts = [0, 1920, 3840, 5760];
    expect([0, 100, 1920, 3839, 3840, 9999].map((t) => barAtTick(starts, t))).toEqual([0, 0, 1, 1, 2, 3]);
  });
});

describe('what was heard of notes of recordings', () => {
  /** One bar of four quarter notes on the top string, each heard as given. */
  function heardScore(heard: Pick<Note, 'velocity' | 'level' | 'chance' | 'playVelocity'>[]): Score {
    const beats = heard.map((h, k) => ({
      x: (k + 0.5) / heard.length,
      duration: 4 as const,
      dots: 0,
      tuplet: null,
      rest: false,
      palmMute: false,
      letRing: false,
      notes: [{ string: 1, fret: k, dead: false, tie: false, legato: false, slide: 'none' as const, bend: null, ...h }],
    }));
    const bar = { number: 1, timeSignature: [4, 4] as [number, number], tempo: null, beats };
    return { tempo: 120, bars: [{ index: 0, system: 0, page: 0, x0: 0, x1: 100, bar, timeSignature: [4, 4], problem: null }] };
  }
  const notesOf = (at: alphaTab.model.Score) => at.tracks[0].staves[0].bars[0].voices[0].beats.flatMap((b) => b.notes);
  const fretColour = (n: alphaTab.model.Note) => n.style?.colors.get(alphaTab.model.NoteSubElement.GuitarTabFretNumber)?.rgba;

  function velocities(s: Score, opts: BuildOptions): number[] {
    const settings = new alphaTab.Settings();
    const at = toAlphaTab(s, { ...opts, settings });
    const file = new midi.MidiFile();
    new midi.MidiFileGenerator(at, settings, new midi.AlphaSynthMidiFileHandler(file)).generate();
    // As the player does before playing it.
    applyVelocities(at, file);
    return file.events.flatMap((e) => (e instanceof midi.NoteOnEvent ? [e.noteVelocity] : []));
  }

  it('scales loudness against the piece, so a stray note does not squash the rest', () => {
    const v = [0.001, ...Array.from({ length: 98 }, (_, i) => 0.3 + i * 0.002), 1];
    const scale = loudnessScale(v, 0.02)!;
    expect(scale(0.001)).toBe(0);
    expect(scale(1)).toBe(1);
    expect(scale(0.4)).toBeGreaterThan(0.4);
    expect(scale(0.4)).toBeLessThan(0.6);
    // Hardly differing: the guitar model's velocities (99 and 100 of 128) say nothing.
    expect(loudnessScale([0.773, 0.781, 0.781, 0.781], 0.02)).toBeNull();
    expect(loudnessScale([], 0.02)).toBeNull();
  });

  it('ignores velocities that hardly differ, in playback and on the page', () => {
    const s = heardScore([{ velocity: 0.773 }, { velocity: 0.781 }, { velocity: 0.781 }, { velocity: 0.781 }]);
    expect(new Set(velocities(s, { velocity: true })).size).toBe(1);
    expect(notesOf(toAlphaTab(s, { shade: { loudness: true, confidence: false } })).map(fretColour)).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('plays each note as loud as it was measured in the recording, allowing for the synth', () => {
    // Top string, frets 0-3: pitches 64-67.
    const levels = [10, 16, 22, 22];
    const s = heardScore(levels.map((level) => ({ velocity: 0.781, level })));
    const played = velocities(s, { velocity: true, program: 25 });
    expect(played[0]).toBeLessThan(played[1]);
    expect(played[1]).toBeLessThan(played[2]);
    // The loudest notes play at 127, allowing for how loud the synth plays each pitch.
    expect(Math.max(...played)).toBe(127);
    const louder = synthLoudest(25, 66) > synthLoudest(25, 67) ? 2 : 3;
    expect(played[louder]).toBeLessThanOrEqual(played[5 - louder]);
    // 12 dB quieter than the loudest plays about a quarter as loud (velocity is amplitude).
    const relative = (k: number) => levels[k] - synthLoudest(25, 64 + k);
    const top = Math.max(...levels.map((_, k) => relative(k)));
    expect(played[0]).toBe(velocityBelowLoudest(relative(0) - top));
  });

  it('plays and shades a velocity the user set, with or without Playback with velocity', () => {
    const levels = [10, 16, 22, 22];
    const s = heardScore(levels.map((level, k) => ({ velocity: 0.781, level, ...(k === 3 && { playVelocity: 20 }) })));
    const off = velocities(s, { program: 25 });
    expect(off[3]).toBe(20);
    expect(new Set(off.slice(0, 3)).size).toBe(1); // the others as alphaTab plays them
    const on = velocities(s, { velocity: true, program: 25 });
    expect(on[3]).toBe(20);
    expect(on.slice(0, 3)).toEqual(velocities(heardScore(levels.map((level) => ({ velocity: 0.781, level }))), { velocity: true, program: 25 }).slice(0, 3));
    // Hearing one beat goes by alphaTab's dynamics: the nearest step.
    const at = toAlphaTab(s, { program: 25 });
    expect(notesOf(at)[3].dynamics).toBe(0);
    // Shaded as the quietest.
    const greys = notesOf(toAlphaTab(s, { shade: { loudness: true, confidence: false } })).map((n) => fretColour(n));
    expect(greys[3]).toBe(fretColour(notesOf(toAlphaTab(heardScore([{ level: 0 }, { level: 30 }]), { shade: { loudness: true, confidence: false } }))[0]));
  });

  it('turns dB below the loudest into a velocity, and back', () => {
    expect(velocityBelowLoudest(0)).toBe(127);
    expect(velocityBelowLoudest(3)).toBe(127);
    expect(velocityBelowLoudest(-6.11)).toBe(63);
    expect(velocityBelowLoudest(-19.03)).toBe(15);
    expect(velocityBelowLoudest(-60)).toBe(10);
    for (let db = -18; db < 0; db += 1.5) expect(velocityBelowLoudest(db)).toBeLessThanOrEqual(velocityBelowLoudest(db + 1.5));
  });

  it('shades by the measured level when there is one', () => {
    const s = heardScore([{ velocity: 0.781, level: 5 }, { velocity: 0.781, level: 20 }, { velocity: 0.781, level: 12 }]);
    const greys = notesOf(toAlphaTab(s, { shade: { loudness: true, confidence: false } })).map((n) => n.style!.colors.get(alphaTab.model.NoteSubElement.GuitarTabFretNumber)!.r);
    expect(greys[0]).toBeGreaterThan(greys[2]);
    expect(greys[2]).toBeGreaterThan(greys[1]);
  });

  it('shades quiet notes light, doubtful ones red, and leaves the rest black', () => {
    expect(shadeOf(undefined, undefined)).toEqual([0, 0, 0]);
    expect(shadeOf(1, 1)).toEqual([0, 0, 0]);
    const [r, g, b] = shadeOf(0, undefined);
    expect(r).toBe(g);
    expect(g).toBe(b);
    expect(r).toBeGreaterThan(150);
    expect(r).toBeLessThan(200); // still readable on white
    expect(shadeOf(undefined, 0)).toEqual([200, 0, 0]);
    expect(shadeOf(undefined, 0.6)[0]).toBeGreaterThan(0);
    expect(shadeOf(undefined, 0.6)[0]).toBeLessThan(200);
  });

  it('plays each note as loud as it was heard, only when asked', () => {
    const s = heardScore([{ velocity: 0.2 }, { velocity: 0.5 }, { velocity: 0.8 }, {}]);
    const asked = velocities(s, { velocity: true });
    expect(asked[0]).toBeLessThan(asked[1]);
    expect(asked[1]).toBeLessThan(asked[2]);
    // A note not heard (added by hand) plays as usual.
    expect(asked[3]).toBe(velocities(s, {})[3]);
    expect(new Set(velocities(s, {})).size).toBe(1);
  });

  it('plays notes heard nearly alike nearly alike, not a whole dynamic apart', () => {
    const v = [0.2, 0.5, 0.51, 0.8, 0.5, 0.6];
    const played = velocities(heardScore(v.map((velocity) => ({ velocity }))), { velocity: true });
    expect(played).toHaveLength(v.length);
    expect(Math.abs(played[2] - played[1])).toBeLessThanOrEqual(3);
    expect(played[0]).toBe(47);
    expect(played[3]).toBe(111);
    expect(played[4]).toBe(played[1]);
  });

  it('strikes a tied note once, at the velocity it was first heard', () => {
    const s = heardScore([{ velocity: 0.2 }, { velocity: 0.8 }, { velocity: 0.5 }]);
    const beats = s.bars[0].bar!.beats;
    // The second beat holds the first note on.
    beats[1].notes = [{ ...beats[0].notes[0], tie: true, velocity: 0.8 }];
    // Only notes struck count towards the piece's range: 0.2 and 0.5.
    expect(velocities(s, { velocity: true })).toEqual([47, 111]);
  });

  it('colours fret numbers only when asked', () => {
    const s = heardScore([{ velocity: 0.2, chance: 0.99 }, { velocity: 0.8, chance: 0.3 }, {}]);
    expect(notesOf(toAlphaTab(s)).map(fretColour)).toEqual([undefined, undefined, undefined]);
    const loud = notesOf(toAlphaTab(s, { shade: { loudness: true, confidence: false } }));
    expect(fretColour(loud[0])).not.toBe(fretColour(loud[1]));
    expect(fretColour(loud[2])).toBeUndefined();
    const sure = notesOf(toAlphaTab(s, { shade: { loudness: false, confidence: true } })).map((n) => n.style?.colors.get(alphaTab.model.NoteSubElement.GuitarTabFretNumber));
    expect(sure[0]!.r).toBeLessThan(sure[1]!.r);
    expect(sure[1]!.g).toBe(0);
  });

  it('reads back what was heard of each note', () => {
    const s = heardScore([{ velocity: 0.25, chance: 0.75 }, {}]);
    const at = toAlphaTab(s);
    expect(heardOf(notesOf(at)[0])).toEqual({ velocity: 0.25, chance: 0.75 });
    const read = scoreToNotes(at, 0).bars[0].beats.map((b) => b.notes[0]);
    expect(read[0]).toMatchObject({ velocity: 0.25, chance: 0.75 });
    expect(read[1].velocity).toBeUndefined();
  });
});

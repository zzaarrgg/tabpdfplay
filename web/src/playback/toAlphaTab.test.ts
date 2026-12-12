import * as alphaTab from '@coderline/alphatab';
import { describe, expect, it } from 'vitest';
import { fromWire, type WireSystem } from '@tabpdfplay/shared';
import type { Score, ScoreBar } from '../model/score';
import { barAtTick, barStartTicks, toAlphaTab } from './toAlphaTab';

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

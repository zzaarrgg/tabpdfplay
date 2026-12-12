/**
 * Checks that playing techniques actually change what is heard, by rendering one bar
 * through alphaTab's MIDI generator (the same data its synthesizer plays).
 */
import * as alphaTab from '@coderline/alphatab';
import { describe, expect, it } from 'vitest';
import { fromWire } from '@tabpdfplay/shared';
import type { Score } from '../model/score';
import { toAlphaTab } from './toAlphaTab';

const { midi } = alphaTab;
const QUARTER = 960;
/** alphaTab's 32-bit per-note pitch bend: centre value and one semitone. */
const CENTRE = 2 ** 31;
const SEMITONE = 2 ** 27;

interface Played {
  tick: number;
  key: number;
  velocity: number;
  length: number;
}

function render(beats: string[]) {
  const bar = fromWire({ bars: [{ number: 1, time: '4/4', tempo: null, beats }] }).system.bars[0];
  const score: Score = {
    tempo: 120,
    bars: [{ index: 0, system: 0, page: 0, x0: 0, x1: 100, bar, timeSignature: [4, 4], problem: null }],
  };
  const settings = new alphaTab.Settings();
  const file = new midi.MidiFile();
  new midi.MidiFileGenerator(toAlphaTab(score, { settings }), settings, new midi.AlphaSynthMidiFileHandler(file)).generate();

  const notes: Played[] = [];
  const open = new Map<string, Played>();
  const bends: { tick: number; semitones: number }[] = [];
  for (const e of file.events) {
    if (e instanceof midi.NoteOnEvent) {
      const n = { tick: e.tick, key: e.noteKey, velocity: e.noteVelocity, length: 0 };
      notes.push(n);
      open.set(`${e.channel}:${e.noteKey}`, n);
    } else if (e instanceof midi.NoteOffEvent) {
      const n = open.get(`${e.channel}:${e.noteKey}`);
      if (n) n.length = e.tick - n.tick;
    } else if (e instanceof midi.NoteBendEvent) {
      bends.push({ tick: e.tick, semitones: (e.value - CENTRE) / SEMITONE });
    }
  }
  const maxBend = Math.max(0, ...bends.map((b) => b.semitones));
  const lastBend = bends.at(-1)?.semitones ?? 0;
  return { notes, bends, maxBend, lastBend };
}

describe('playing techniques', () => {
  it('plain notes: full length, full velocity, no bend', () => {
    const { notes, maxBend } = render(['0.1 4 3:7', '0.3 4 3:9', '0.5 2 R']);
    expect(notes.map((n) => [n.tick, n.key, n.length])).toEqual([[0, 62, QUARTER], [QUARTER, 64, QUARTER]]);
    expect(notes[0].velocity).toBe(notes[1].velocity);
    expect(maxBend).toBe(0);
  });

  it('hammer-on / pull-off: the second note is not picked as hard', () => {
    const { notes } = render(['0.1 4 3:7h', '0.3 4 3:9', '0.5 2 R']);
    expect(notes[1].velocity).toBeLessThan(notes[0].velocity);
  });

  it('slide: the pitch glides towards the next fret before it sounds', () => {
    const { notes, bends } = render(['0.1 4 3:7s', '0.3 4 3:9', '0.5 2 R']);
    const during = bends.filter((b) => b.tick > 0 && b.tick <= QUARTER);
    expect(Math.max(...during.map((b) => b.semitones))).toBeCloseTo(2);
    expect(notes[1].tick).toBe(QUARTER);
  });

  it('bend: rises a whole tone (full) or a semitone (half) and holds', () => {
    expect(render(['0.1 4 3:7b2', '0.3 4 R', '0.5 2 R'])).toMatchObject({ maxBend: 2, lastBend: 2 });
    expect(render(['0.1 4 3:7b1', '0.3 4 R', '0.5 2 R'])).toMatchObject({ maxBend: 1, lastBend: 1 });
  });

  it('bend and release: rises then comes back down', () => {
    expect(render(['0.1 4 3:7b2r', '0.3 4 R', '0.5 2 R'])).toMatchObject({ maxBend: 2, lastBend: 0 });
  });

  it('let ring: notes keep sounding under the next one', () => {
    const { notes } = render(['0.1 4 LR 3:7', '0.3 4 LR 2:8', '0.5 2 R']);
    expect(notes[0].length).toBeGreaterThan(QUARTER);
  });

  it('palm mute and dead notes are cut short', () => {
    const pm = render(['0.1 4 PM 6:0', '0.3 4 6:0', '0.5 2 R']).notes;
    expect(pm[0].length).toBeLessThan(QUARTER / 4);
    expect(pm[1].length).toBe(QUARTER);
    expect(render(['0.1 4 6:x', '0.3 4 R', '0.5 2 R']).notes[0].length).toBeLessThan(QUARTER / 4);
  });

  it('ties hold one note instead of striking again', () => {
    const { notes } = render(['0.1 4 3:7', '0.3 4 3:7t', '0.5 2 R']);
    expect(notes).toHaveLength(1);
    expect(notes[0].length).toBe(QUARTER * 2);
  });
});

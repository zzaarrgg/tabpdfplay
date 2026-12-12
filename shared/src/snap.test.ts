import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { detectLayout } from './layout.ts';
import { formatBeat } from './beat.ts';
import { snapStrings } from './snap.ts';
import { upscale } from './scale.ts';
import { fromWire, WireSystem } from './wire.ts';
import type { ParsedSystem } from './model.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** The example screenshots and their hand-checked transcriptions (samples/golden/) are of
 *  copyrighted tab, so they aren't published with the code. These tests run when they are
 *  there, and are skipped otherwise. */
const haveSamples = fs.existsSync(path.join(root, 'samples/golden/s1-line1.json'));

function loadGolden(name: string) {
  const g = JSON.parse(fs.readFileSync(path.join(root, 'samples/golden', `${name}.json`), 'utf8'));
  const png = PNG.sync.read(fs.readFileSync(path.join(root, 'samples', g.image)));
  const layout = detectLayout(png)[g.system];
  const { system } = fromWire(WireSystem.parse({ bars: g.bars }));
  return { png, layout, system };
}

const beats = (s: ParsedSystem) => s.bars.map((b) => b.beats.map(formatBeat));

/** Move every note matching `pick` by `by` strings, like Claude's mistakes. */
function shift(s: ParsedSystem, by: number, pick: (bar: number, beat: number) => boolean): ParsedSystem {
  return {
    bars: s.bars.map((bar, bi) => ({
      ...bar,
      beats: bar.beats.map((beat, j) =>
        pick(bi, j) ? { ...beat, notes: beat.notes.map((n) => ({ ...n, string: n.string + by })) } : beat,
      ),
    })),
  };
}

describe.skipIf(!haveSamples)('snapStrings', () => {
  for (const name of ['s1-line1', 's1-line2', 's1-line3']) {
    it(`changes nothing in the correct transcription of ${name}`, () => {
      const { png, layout, system } = loadGolden(name);
      const out = snapStrings(system, png, layout);
      expect(out.fixes).toEqual([]);
      expect(beats(out.system)).toEqual(beats(system));
    });
  }

  it('fixes bar 4 read one string too high, including the tie with no printed digit', () => {
    // The 1x parses put bar 4 (13, 11, 11 tied) on string 1; it is printed on string 2.
    const { png, layout, system } = loadGolden('s1-line2');
    const wrong = shift(system, -1, (bar) => bar === 1);
    const out = snapStrings(wrong, png, layout);
    expect(beats(out.system)).toEqual(beats(system));
    expect(out.fixes).toEqual([
      'bar 2, beat 1: fret 13 moved from string 1 to 2',
      'bar 2, beat 2: fret 11 moved from string 1 to 2',
      'bar 2, beat 3: fret 11 moved from string 1 to 2 to follow the note it is tied to',
    ]);
  });

  it('fixes the 10s in the 32nd runs that Claude put on string 2', () => {
    const { png, layout, system } = loadGolden('s1-line3');
    const runTens = [5, 7, 9, 15, 17, 19];
    const wrong = shift(system, 1, (bar, beat) => bar === 0 && runTens.includes(beat));
    const out = snapStrings(wrong, png, layout);
    expect(beats(out.system)).toEqual(beats(system));
    expect(out.fixes).toHaveLength(6);
  });

  it('leaves a tie alone when nothing shows which string it belongs on', () => {
    const { png, layout, system } = loadGolden('s1-line2');
    // Move the tied 11 *and* the note it continues: no digit and no earlier 11 elsewhere,
    // so there is no evidence to act on.
    const wrong = shift(system, 2, (bar, beat) => bar === 1 && beat >= 1);
    const out = snapStrings(wrong, png, layout);
    expect(out.fixes.some((f) => f.includes('beat 3'))).toBe(false);
  });

  it('does not mistake the time signature for a fret number when x is off', () => {
    // A real answer measured bar 1 from the red playback cursor, putting the first beat at
    // x=0.01 - right on top of the 4/4 time signature, which spans strings 2-5.
    const { png, layout, system } = loadGolden('s1-line1');
    const offset = {
      bars: system.bars.map((bar, i) => (i === 0 ? { ...bar, beats: [{ ...bar.beats[0], x: 0.01 }, ...bar.beats.slice(1)] } : bar)),
    };
    for (const img of [png, upscale(png, 2)]) {
      const l = img === png ? layout : detectLayout(img)[0];
      expect(snapStrings(offset, img, l).fixes).toEqual([]);
    }
  });

  it('works the same on a 2x upscaled image', () => {
    const { png, system } = loadGolden('s1-line3');
    const big = upscale(png, 2);
    const layout = detectLayout(big)[2];
    const runTens = [5, 7, 9, 15, 17, 19];
    const wrong = shift(system, 1, (bar, beat) => bar === 0 && runTens.includes(beat));
    expect(snapStrings(system, big, layout).fixes).toEqual([]);
    expect(beats(snapStrings(wrong, big, layout).system)).toEqual(beats(system));
  });

  it('does nothing when the bar count does not match the layout', () => {
    const { png, layout, system } = loadGolden('s1-line2');
    const out = snapStrings({ bars: system.bars.slice(0, 1) }, png, layout);
    expect(out.fixes).toEqual([]);
  });
});

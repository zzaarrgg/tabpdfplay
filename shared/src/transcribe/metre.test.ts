import { describe, expect, it } from 'vitest';
import { findMetre, isSteady } from './metre.ts';

const note = (start: number, pitch: number, velocity: number) => ({ start, end: start + 0.1, pitch, velocity });

/** Beats every `beat` seconds from 0.2 s. */
const steady = (n: number, beat: number) => Array.from({ length: n }, (_, i) => 0.2 + i * beat);

describe('findMetre', () => {
  it('keeps steady tracker beats as they are', () => {
    const beats = steady(40, 0.5);
    const notes = beats.flatMap((t) => [note(t, 45, 0.9), note(t + 0.25, 64, 0.5)]);
    const m = findMetre({ duration: 21, notes, beats });
    expect(m.source).toBe('tracker');
    expect(m.compound).toBe(false);
    expect(m.beats).toEqual(beats);
  });

  it('re-tracks when the tracker wanders between counting levels', () => {
    const beats = [...steady(20, 0.5), ...steady(20, 0.25).map((t) => t + 9.75)];
    expect(isSteady(beats)).toBe(false);
    const notes = steady(40, 0.5).flatMap((t) => [note(t, 45, 0.9), note(t + 0.25, 64, 0.5)]);
    expect(findMetre({ duration: 21, notes, beats }).source).toBe('retracked');
  });

  it('stays in simple time for syncopated sixteenths (3+3+2) in 4/4', () => {
    const beats = steady(33, 0.5);
    // Accents on sixteenths 0, 3, 6 of each 8: a common funk and pop pattern.
    const notes = steady(32, 0.5).flatMap((t, b) =>
      Array.from({ length: 4 }, (_, k) => {
        const i = (b % 2) * 4 + k;
        return note(t + k * 0.125, [0, 3, 6].includes(i) ? 45 : 64, [0, 3, 6].includes(i) ? 0.9 : 0.4);
      }),
    );
    expect(findMetre({ duration: 17, notes, beats }).compound).toBe(false);
  });

  it('hears a clear dotted-quarter pulse as compound', () => {
    // 12/8: a strong bass note on every third eighth, the tracker beating quarter-ish.
    const notes = Array.from({ length: 96 }, (_, i) => note(0.2 + i * 0.15, i % 3 ? 64 : 40, i % 3 ? 0.35 : 1));
    const m = findMetre({ duration: 15, notes, beats: steady(48, 0.3) });
    expect(m.compound).toBe(true);
    const gaps = m.beats.slice(1).map((t, i) => t - m.beats[i]);
    expect(gaps.every((g) => Math.abs(g - 0.45) < 0.01)).toBe(true);
  });

  it('gives compound beats when asked, and simple ones when asked', () => {
    const beats = steady(33, 0.5);
    const notes = beats.flatMap((t) => [note(t, 45, 0.9), note(t + 0.25, 64, 0.5)]);
    expect(findMetre({ duration: 17, notes, beats }, { compound: true }).compound).toBe(true);
    const thirds = Array.from({ length: 96 }, (_, i) => note(0.2 + i * 0.15, i % 3 ? 64 : 40, i % 3 ? 0.35 : 1));
    expect(findMetre({ duration: 15, notes: thirds, beats: steady(48, 0.3) }, { compound: false }).compound).toBe(false);
  });
});

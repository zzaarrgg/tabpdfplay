import { describe, expect, it } from 'vitest';
import { retrackBeats, typicalBeat } from './retrack.ts';

/** True beats with the tempo drifting 100 -> 80 -> 110 BPM, and sixteenth-note playing
 *  on them: a loud bass note on each beat, quieter notes between, some left out. */
function piece(beatCount = 80) {
  const truth: number[] = [0.5];
  for (let i = 1; i < beatCount; i++) {
    const x = i / beatCount;
    const bpm = x < 0.5 ? 100 - 40 * x : 80 + 60 * (x - 0.5);
    truth.push(truth[i - 1] + 60 / bpm);
  }
  let seed = 3;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const notes: { start: number; pitch: number; velocity: number }[] = [];
  truth.slice(0, -1).forEach((t, i) => {
    const len = truth[i + 1] - t;
    notes.push({ start: t + (rand() - 0.5) * 0.02, pitch: 45, velocity: 0.8 });
    for (const k of [1, 2, 3]) if (rand() > 0.2) notes.push({ start: t + (len * k) / 4 + (rand() - 0.5) * 0.02, pitch: 64, velocity: 0.45 });
  });
  return { truth, notes, duration: truth[truth.length - 1] + 1 };
}

/** Share of true beats with a found beat within 40 ms. */
function hits(found: number[], truth: number[]) {
  return truth.filter((t) => found.some((f) => Math.abs(f - t) < 0.04)).length / truth.length;
}

describe('retrackBeats', () => {
  it('starts from the usual counting level, 60-120 BPM', () => {
    expect(typicalBeat([0, 0.25, 0.5, 0.75, 1])).toBeCloseTo(0.5);
    expect(typicalBeat([0, 1.5, 3, 4.5])).toBeCloseTo(0.75);
  });

  it('recovers the beat when the tracker misses beats and counts eighths for a while', () => {
    const { truth, notes, duration } = piece();
    // The tracker: every 7th beat missing, and beats 30-50 counted in eighths.
    const tracker: number[] = [];
    truth.forEach((t, i) => {
      if (i % 7 === 3) return;
      tracker.push(t);
      if (i >= 30 && i < 50) tracker.push((t + truth[i + 1]) / 2);
    });
    expect(hits(tracker, truth)).toBeLessThan(0.9);
    const found = retrackBeats({ duration, notes, beats: tracker });
    expect(hits(found, truth)).toBeGreaterThan(0.95);
    expect(Math.abs(found.length - truth.length)).toBeLessThanOrEqual(2);
  });

  it('follows a tempo change from the notes alone', () => {
    const { truth, notes, duration } = piece();
    const found = retrackBeats({ duration, notes, beats: truth.filter((_, i) => i < 10) });
    expect(hits(found, truth)).toBeGreaterThan(0.9);
  });

  it('keeps steady beats steady', () => {
    const truth = Array.from({ length: 40 }, (_, i) => 1 + i * 0.6);
    const notes = truth.map((t) => ({ start: t, pitch: 45, velocity: 0.8 }));
    const found = retrackBeats({ duration: 26, notes, beats: truth });
    expect(hits(found, truth)).toBe(1);
  });
});

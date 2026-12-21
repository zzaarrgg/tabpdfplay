import { describe, expect, it } from 'vitest';
import { arrange, type Arrangement } from './arrange.ts';
import { heardAt, recutBar, type PlacedBar } from './recut.ts';
import { beatLength, checkBarLengths } from '../rhythm.ts';
import { formatBeat, parseBeat } from '../beat.ts';
import type { Detection } from './detection.ts';
import type { Bar } from '../model.ts';

const TUNING = [64, 59, 55, 50, 45, 40];
const BEAT = 0.5;

/** Eighth notes, one per pitch (0 = none), with the beats heard and bar starts 4 beats apart. */
function eighths(pitches: number[], downbeatEvery = 4): Detection {
  const at = (i: number) => 1 + (i * BEAT) / 2;
  const beats = Array.from({ length: Math.ceil(pitches.length / 2) + 1 }, (_, i) => 1 + i * BEAT);
  return {
    version: 1,
    duration: at(pitches.length) + 1,
    notes: pitches.flatMap((pitch, i) => (pitch ? [{ start: at(i), end: at(i + 1), pitch, velocity: 0.7 }] : [])),
    beats,
    downbeats: beats.filter((_, i) => i % downbeatEvery === 0),
  };
}

/** Seconds of eighth note i. */
const t = (i: number) => 1 + (i * BEAT) / 2;

/** Every note struck: when (ticks), and where on the neck. */
function struck(a: Arrangement): string[] {
  return a.bars.flatMap((b, j) => {
    let tick = a.places[j].start;
    return b.beats.flatMap((x) => {
      const here = x.notes.filter((n) => !n.tie).map((n) => `${Math.round(tick)} ${n.string}:${n.fret}`);
      tick += beatLength(x) * 96;
      return here;
    });
  });
}
const starts = (a: Arrangement) => a.places.map((p) => p.times[0]);
const lengths = (a: Arrangement) => a.places.map((p) => (p.end - p.start) / 12);
const whole = (bars: Bar[]) => expect([...checkBarLengths(bars, null).values()]).toEqual([]);

/** Notes at random, so no phrase repeats. */
function scale(n: number): number[] {
  let seed = 77;
  return Array.from({ length: n }, () => 52 + ((seed = (seed * 16807) % 2147483647) % 24));
}

describe('bars from taps', () => {
  it('moves the bar lines to the taps and keeps every note where it was', () => {
    const d = eighths(scale(64));
    const before = arrange(d, { tuning: TUNING });
    // Really starts on the third beat.
    const after = arrange(d, { tuning: TUNING, barTaps: [[4, 12, 20].map(t)] });
    expect(struck(after)).toEqual(struck(before));
    whole(after.bars);
    for (const i of [4, 12, 20, 28, 36, 44, 52]) expect(starts(after).some((s) => Math.abs(s - t(i)) < 1e-6)).toBe(true);
    expect(after.places.filter((p) => p.tapped).map((p) => p.times[0])).toEqual([4, 12, 20].map((i) => expect.closeTo(t(i))));
    expect(after.timeSignature).toEqual([4, 4]);
  });

  it('takes the bar length from the taps, for the bars after them', () => {
    const d = eighths(scale(72));
    const r = arrange(d, { tuning: TUNING, barTaps: [[24, 30, 36, 42].map(t)] });
    expect(r.timeSignature).toEqual([3, 4]);
    expect(lengths(r)).toEqual([8, 8, 8, ...Array(8).fill(6)]);
    expect(r.places.some((p) => p.usual)).toBe(false);
    // Unless a time signature was asked for: then only the tapped bars differ.
    const asked = arrange(d, { tuning: TUNING, timeSignature: [4, 4], barTaps: [[24, 30, 36, 42].map(t)] });
    expect(asked.timeSignature).toEqual([4, 4]);
    expect(lengths(asked).slice(0, 9)).toEqual([8, 8, 8, 6, 6, 6, 8, 8, 8]);
    expect(asked.places.slice(0, 7).map((p) => p.usual)).toEqual([undefined, undefined, undefined, [4, 4], [4, 4], [4, 4], undefined]);
    whole(asked.bars);
  });

  it('writes tapped bars of any length, on the off-beat if need be', () => {
    const d = eighths(scale(64));
    const before = arrange(d, { tuning: TUNING });
    const r = arrange(d, { tuning: TUNING, barTaps: [[8, 16, 21, 29, 37].map(t)] });
    for (const i of [8, 16, 21, 29, 37]) expect(starts(r).some((s) => Math.abs(s - t(i)) < 1e-6)).toBe(true);
    expect(r.bars.filter((b) => b.timeSignature?.join('/') === '5/8')).toHaveLength(1);
    expect(struck(r)).toEqual(struck(before));
    whole(r.bars);
  });

  it('allows for uneven tapping, late throughout, and a missed tap', () => {
    const d = eighths(scale(96));
    const off = [0.02, -0.03, 0.01, 0.03, -0.02, 0];
    const r = arrange(d, { tuning: TUNING, barTaps: [[4, 12, 20, 36, 44, 52].map((i, k) => t(i) + 0.09 + off[k])] });
    for (const i of [4, 12, 20, 28, 36, 44, 52]) expect(starts(r).some((s) => Math.abs(s - t(i)) < 1e-6)).toBe(true);
    // The bar the first tap is in ends there.
    expect(lengths(r)).toEqual([4, ...Array(11).fill(8), 8].slice(0, r.places.length));
    expect(r.places.map((p) => !!p.usual).lastIndexOf(true)).toBe(0);
  });

  it('changes only the bar a marker is in and those after it, up to the next marker', () => {
    const d = eighths(scale(96));
    const opts = { tuning: TUNING, timeSignature: [4, 4] as [number, number] };
    const lines = (a: Arrangement) => a.places.map((p) => p.start / 12);
    const one = arrange(d, { ...opts, barStarts: [t(43)] });
    expect(lines(one)).toEqual([0, 8, 16, 24, 32, 40, 43, 51, 59, 67, 75, 83, 91]);
    expect(one.places.flatMap((p) => (p.usual ? [p.start / 12] : []))).toEqual([40]);
    // One before it: the bars from 43 on stay.
    const two = arrange(d, { ...opts, barStarts: [t(21), t(43)] });
    expect(lines(two)).toEqual([0, 8, 16, 21, 29, 37, 43, 51, 59, 67, 75, 83, 91]);
    expect(two.places.flatMap((p) => (p.usual ? [p.start / 12] : []))).toEqual([16, 37]);
    expect(two.places[2].usual).toEqual([4, 4]);
    whole(two.bars);
  });

  it('moves a bar line to a marker less than a beat after it, rather than leave a sliver', () => {
    const d = eighths(scale(48));
    const r = arrange(d, { tuning: TUNING, timeSignature: [4, 4], barStarts: [t(17)] });
    expect(r.places.map((p) => p.start / 12)).toEqual([0, 8, 17, 25, 33, 41]);
    expect(r.places.map((p) => !!p.usual)).toEqual([false, true, false, false, false, false]);
    // But never the user's own.
    const own = arrange(d, { tuning: TUNING, timeSignature: [4, 4], barStarts: [t(16), t(17)] });
    expect(own.places.map((p) => p.start / 12)).toEqual([0, 8, 16, 17, 25, 33, 41]);
  });

  it('leaves bars outside a marker\'s reach alone, wherever it goes', () => {
    let seed = 11;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let k = 0; k < 60; k++) {
      const d = eighths(scale(120).map((p) => (rnd() < 0.2 ? 0 : p)));
      const ts = ([undefined, [3, 4], [12, 8]] as const)[k % 3] as [number, number] | undefined;
      const opts = { tuning: TUNING, timeSignature: ts, cuts: k % 4 ? undefined : ([[t(50), t(61)]] as [number, number][]) };
      const barStarts = Array.from({ length: k % 5 }, () => t(Math.floor(rnd() * 120)));
      const before = arrange(d, { ...opts, barTaps: k % 2 ? [[70, 76, 82, 88].map((i) => t(i) + rnd() * 0.08)] : undefined, barStarts });
      const set = { placedTaps: before.placedTaps, barLengths: before.barLengths };
      const at = t(Math.floor(rnd() * 120));
      const run = k % 2 === 0 && k % 3 === 0;
      const mine = run ? [0, 6, 12, 18].map((i) => at + (i * BEAT) / 2) : [at];
      const after = arrange(d, { ...opts, ...set, barStarts: run ? barStarts : [...barStarts, at], barTaps: run ? [mine] : undefined });
      const old = before.places;
      const marked = after.places.filter((p) => p.tapped && !old.some((o) => o.start === p.start && o.tapped));
      if (!marked.length) continue;
      const into = old.findLastIndex((p) => p.start <= marked[0].start);
      const next = old.find((p) => p.tapped && p.start > marked[marked.length - 1].start)?.start ?? Infinity;
      const starts = after.places.map((p) => p.start);
      // Lines before the bar it is in stay, and so does everything from the next marker on.
      expect(starts.filter((s) => s < old[into].start)).toEqual(old.slice(0, into).map((p) => p.start));
      expect(starts.filter((s) => s >= next)).toEqual(old.map((p) => p.start).filter((s) => s >= next));
      whole(after.bars);
    }
  });

  it('starts a bar exactly where one was set, on sixteenths too, and fills in from there', () => {
    const d = eighths(scale(64));
    // A note a sixteenth after eighth 20.
    const at = t(20) + BEAT / 4;
    d.notes.push({ start: at, end: at + BEAT / 4, pitch: 80, velocity: 0.7 });
    d.notes.sort((a, b) => a.start - b.start);
    const before = arrange(d, { tuning: TUNING });
    const r = arrange(d, { tuning: TUNING, barStarts: [at] });
    expect(r.places.filter((p) => p.tapped).map((p) => p.times[0])).toEqual([expect.closeTo(at)]);
    expect(struck(r)).toEqual(struck(before));
    whole(r.bars);
    // With a tapped phrase either side, only the bars next to it are odd.
    const both = arrange(d, { tuning: TUNING, barStarts: [at], barTaps: [[0, 8, 16].map(t), [32, 40, 48].map(t)] });
    expect(starts(both).some((s) => Math.abs(s - at) < 1e-6)).toBe(true);
    for (const i of [0, 8, 16, 32, 40, 48]) expect(starts(both).some((s) => Math.abs(s - t(i)) < 1e-6)).toBe(true);
    expect(both.bars.some((b) => b.timeSignature?.[1] === 16)).toBe(true);
    expect(struck(both)).toEqual(struck(before));
    whole(both.bars);
  });

  it('never divides a triplet', () => {
    const d = eighths(scale(32));
    // Beat 5 (eighths 8-9) becomes a triplet.
    d.notes = d.notes.filter((n) => n.start < t(8) - 0.01 || n.start > t(10) - 0.01);
    for (let k = 0; k < 3; k++) d.notes.push({ start: t(8) + (k * BEAT) / 3, end: t(8) + ((k + 1) * BEAT) / 3, pitch: 60 + k, velocity: 0.7 });
    const before = arrange(d, { tuning: TUNING });
    for (const i of [7, 9, 11]) {
      const r = arrange(d, { tuning: TUNING, barTaps: [[t(i)]] });
      expect(struck(r)).toEqual(struck(before));
      whole(r.bars);
    }
  });

  it('keeps what is beside a deleted stretch, whatever the bars', () => {
    const d = eighths(scale(80));
    const r = arrange(d, { tuning: TUNING, cuts: [[t(24), t(40)]], barTaps: [[45, 53, 61].map(t)] });
    for (const i of [24, 40, 45, 53, 61]) expect(starts(r).some((s) => Math.abs(s - t(i)) < 1e-6)).toBe(true);
    whole(r.bars);
  });

  it('always writes whole bars with the same notes, wherever the taps are', () => {
    let seed = 5;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let k = 0; k < 40; k++) {
      const d = eighths(scale(60).map((p) => (rnd() < 0.2 ? 0 : p)));
      for (const n of d.notes) n.start += (rnd() - 0.5) * 0.15;
      const ts = ([undefined, [3, 4], [6, 8], [12, 8]] as const)[k % 4] as [number, number] | undefined;
      const barTaps = Array.from({ length: 1 + (k % 3) }, (_, r) => Array.from({ length: 1 + Math.floor(rnd() * 5) }, (_, i) => r * 5 + rnd() + i * 0.9));
      const before = arrange(d, { tuning: TUNING, timeSignature: ts });
      const barStarts = k % 2 ? [2 + rnd() * 10, 2 + rnd() * 10] : undefined;
      const after = arrange(d, { tuning: TUNING, timeSignature: ts, barTaps, barStarts });
      expect(struck(after)).toEqual(struck(before));
      whole(after.bars);
      after.places.slice(1).forEach((p, j) => expect(p.start).toBe(after.places[j].end));
    }
  });
});

describe('recutBar', () => {
  const bar = (beats: string[], start: number): PlacedBar => ({ bar: { number: null, timeSignature: null, tempo: null, beats: beats.map((b) => parseBeat(`0 ${b}`)) }, start, end: start + 96 });
  const text = (beats: ReturnType<typeof recutBar>) => beats?.map((b) => formatBeat({ ...b, x: 0 }));
  const want = (beats: string[]) => beats.map((b) => formatBeat(parseBeat(`0 ${b}`)));

  it('splits notes held over the new bar line, and joins ones split at the old', () => {
    const bars = [bar(['2 1:3', '2 2:1'], 0), bar(['4 2:1t', '4 1:0', '2 1:1'], 96)];
    expect(text(recutBar(bars, 24, 120, 24))).toEqual(want(['4 1:3t', '2. 2:1']));
    expect(text(recutBar(bars, 72, 168, 24))).toEqual(want(['2 2:1t', '4 1:0', '4 1:1']));
  });

  it('gives null for a bar line inside a triplet, or an over-full bar', () => {
    const triplet = [bar(['8t3 1:1', '8t3 1:2', '8t3 1:3', '2. 1:0'], 0)];
    expect(recutBar(triplet, 12, 96, 24)).toBeNull();
    expect(recutBar([bar(['1 1:1', '4 1:2'], 0)], 0, 48, 24)).toBeNull();
  });

  it('fills a short bar with a rest', () => {
    expect(text(recutBar([bar(['2 1:1'], 0)], 0, 96, 24))).toEqual(want(['2 1:1', '2 R']));
  });

  it('cuts a corrected bar at the note heard at the new bar line, wherever it is now written', () => {
    const read = bar(['4 1:1', '4 1:2', '4 1:3', '4 1:4'], 0);
    const next = bar(['1 2:5'], 96);
    const corrected = (beats: string[]): PlacedBar => ({ ...read, bar: bar(beats, 0).bar, read: read.bar });
    // A note deleted: the last is written a beat early, but heard where it was.
    const short = corrected(['4 1:1', '4 1:3', '4 1:4']);
    expect(heardAt(read.bar, short.bar, 2)).toBe(72);
    expect(text(recutBar([short, next], 0, 72, 24))).toEqual(want(['4 1:1', '4 1:3', '4 R']));
    expect(text(recutBar([short, next], 72, 168, 24))).toEqual(want(['4 1:4', '2. 2:5']));
    // One added: the last is past the end of the bar.
    const long = corrected(['4 1:1', '4 R', '4 1:2', '4 1:3', '4 1:4']);
    expect(heardAt(read.bar, long.bar, 4)).toBe(72);
    expect(text(recutBar([long, next], 72, 168, 24))).toEqual(want(['4 1:4', '2. 2:5']));
    // A fret corrected where it stands is the same beat.
    expect(heardAt(read.bar, corrected(['4 1:1', '4 1:2', '4 1:3', '4 1:9']).bar, 3)).toBe(72);
  });
});

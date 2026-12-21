import { describe, expect, it } from 'vitest';
import { fromWire, type WireSystem } from '@tabpdfplay/shared';
import type { Score, ScoreBar } from '../model/score';
import { barStartNear, buildTimeline, cursorAt, tickAtClick, ticksPerMs } from './timeline';
import { barStartTicks, toAlphaTab } from './toAlphaTab';

/** Bars 100px wide laid side by side; null = unparsed. */
function score(bars: (WireSystem['bars'][number] | null)[], tempo = 120): Score {
  let ts: [number, number] = [4, 4];
  const parsed = fromWire({ bars: bars.filter((b) => b !== null) }).system.bars;
  let k = 0;
  const out: ScoreBar[] = bars.map((b, index) => {
    const bar = b ? parsed[k++] : null;
    ts = bar?.timeSignature ?? ts;
    return { index, system: 0, page: 0, x0: index * 100, x1: (index + 1) * 100, bar, timeSignature: ts, problem: null };
  });
  return { tempo, bars: out };
}

const sample = score(
  [
    { number: 1, time: '4/4', tempo: null, beats: ['0.1 4 1:0', '0.3 4 1:0', '0.5 2 1:0'] },
    null,
    { number: 3, time: '2/4', tempo: 60, beats: ['0.2 8 1:0', '0.4 8 1:0', '0.7 4 1:0'] },
  ],
  120,
);

describe('buildTimeline', () => {
  it('places bars and beats in ticks', () => {
    const t = buildTimeline(sample);
    expect(t.bars.map((b) => [b.start, b.end])).toEqual([[0, 3840], [3840, 7680], [7680, 9600]]);
    expect(t.bars[0].beats.map((b) => b.tick)).toEqual([0, 960, 1920]);
    expect(t.bars[2].beats.map((b) => b.tick)).toEqual([7680, 8160, 8640]);
    expect(t.bars.map((b) => b.tempo)).toEqual([120, 120, 60]);
    expect(t.endTick).toBe(9600);
  });

  it('agrees with alphaTab on where bars start', () => {
    expect(buildTimeline(sample).bars.map((b) => b.start)).toEqual(barStartTicks(toAlphaTab(sample)));
  });
});

describe('cursorAt', () => {
  const t = buildTimeline(sample);
  it('sits on each note as it starts and glides between them', () => {
    expect(cursorAt(t, 0)!.x).toBeCloseTo(10);
    expect(cursorAt(t, 480)!.x).toBeCloseTo(20); // halfway from 0.1 to 0.3
    expect(cursorAt(t, 960)!.x).toBeCloseTo(30);
    expect(cursorAt(t, 1920)!.x).toBeCloseTo(50);
    expect(cursorAt(t, 2880)!.x).toBeCloseTo(75); // last note glides to the bar line
  });

  it('sweeps across an unparsed bar', () => {
    expect(cursorAt(t, 3840)).toMatchObject({ bar: { index: 1 }, x: 100 });
    expect(cursorAt(t, 5760)!.x).toBeCloseTo(150);
  });

  it('handles positions past the end', () => {
    expect(cursorAt(t, 99999)).toMatchObject({ bar: { index: 2 }, x: 300 });
  });
});

describe('tickAtClick', () => {
  const t = buildTimeline(sample);
  it('seeks to the note nearest the click', () => {
    expect(tickAtClick(t, 0, 0.05)).toBe(0);
    expect(tickAtClick(t, 0, 0.35)).toBe(960);
    expect(tickAtClick(t, 2, 0.65)).toBe(8640);
  });
  it('seeks to the bar start when the bar has no notes', () => {
    expect(tickAtClick(t, 1, 0.9)).toBe(3840);
  });
});

describe('ticksPerMs', () => {
  it('follows the tempo of the current bar and the speed', () => {
    const t = buildTimeline(sample);
    expect(ticksPerMs(t, 0, 1)).toBeCloseTo((960 * 120) / 60000);
    expect(ticksPerMs(t, 8000, 1)).toBeCloseTo((960 * 60) / 60000);
    expect(ticksPerMs(t, 0, 0.5)).toBeCloseTo((960 * 60) / 60000);
  });
});

describe('barStartNear', () => {
  const t = buildTimeline(
    score([{ number: 1, time: '4/4', tempo: null, beats: ['0.1 16 1:0', '0.2 8. 1:1', '0.3 8t3 1:2', '0.4 8t3 1:3', '0.5 8t3 1:4', '0.7 2 1:5'] }, { number: 2, time: null, tempo: null, beats: ['0.1 1 1:0'] }]),
  );
  it('finds the note under the cursor, or nearest it, sixteenths included', () => {
    expect(barStartNear(t, 240)).toMatchObject({ tick: 240, allowed: true });
    expect(barStartNear(t, 300)).toMatchObject({ tick: 240, allowed: true });
    expect(barStartNear(t, 3700)).toMatchObject({ tick: 3840, bar: { index: 1 }, allowed: true });
  });
  it('says when that is inside a triplet', () => {
    expect(barStartNear(t, 960)).toMatchObject({ tick: 960, allowed: true });
    expect(barStartNear(t, 1280)).toMatchObject({ tick: 1280, allowed: false });
    expect(barStartNear(t, 1600)).toMatchObject({ tick: 1600, allowed: false });
  });
});

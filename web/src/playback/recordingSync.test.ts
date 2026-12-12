import { describe, expect, it } from 'vitest';
import { playableTime, tickToTime, timeToTick, type SyncMap } from './recordingSync';

// An image source's two bars of 4/4 (3840 ticks each), then a recording's two bars of
// 12/8 (4 dotted-quarter beats, 5760 ticks), whose beats slow down.
const map: SyncMap = {
  firstBar: 2,
  bars: [
    [10, 10.5, 11, 11.5, 12],
    [12, 12.6, 13.2, 13.8, 14.4],
  ],
  starts: [0, 3840, 7680, 13440],
  ends: [3840, 7680, 13440, 19200],
};

// The same recording with a bar deleted between them (12 s to 14 s).
const cut: SyncMap = {
  ...map,
  bars: [
    [10, 10.5, 11, 11.5, 12],
    [14, 14.6, 15.2, 15.8, 16.4],
  ],
};

describe('recording sync', () => {
  it('puts bar lines and beats where the recording has them', () => {
    expect(tickToTime(map, 7680)).toBeCloseTo(10);
    expect(tickToTime(map, 7680 + 1440)).toBeCloseTo(10.5);
    expect(tickToTime(map, 13440)).toBeCloseTo(12);
    expect(tickToTime(map, 13440 + 1440 * 1.5)).toBeCloseTo(12.9);
    expect(tickToTime(map, 19200)).toBeCloseTo(14.4);
  });

  it('round-trips', () => {
    for (const m of [map, cut]) {
      for (const tick of [7680, 8000, 12000, 13440, 15000, 19000]) expect(timeToTick(m, tickToTime(m, tick))).toBeCloseTo(tick);
    }
  });

  it("clamps to the recording's bars", () => {
    expect(tickToTime(map, 100)).toBe(10);
    expect(timeToTick(map, 3)).toBe(7680);
    expect(timeToTick(map, 99)).toBe(19200);
  });

  it('skips the stretch of a deleted bar', () => {
    // The second bar now starts at 14 s.
    expect(tickToTime(cut, 13440)).toBeCloseTo(14);
    expect(timeToTick(cut, 13)).toBe(13440);
    expect(playableTime(cut, 11)).toBe(11);
    expect(playableTime(cut, 12.5)).toBe(14);
    expect(playableTime(cut, 5)).toBe(10);
    expect(playableTime(cut, 16.5)).toBeNull();
  });
});

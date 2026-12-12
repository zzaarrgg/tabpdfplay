import { describe, expect, it } from 'vitest';
import { parseScale, upscale } from './scale.ts';

describe('parseScale', () => {
  it('doubles screenshot-sized staves', () => {
    expect(parseScale(13.5, 908)).toBe(2);
  });

  it('leaves PDF pages rendered at 2x alone', () => {
    expect(parseScale(27, 1816)).toBe(1);
  });

  it('triples very small staves but never shrinks', () => {
    expect(parseScale(9, 600)).toBe(3);
    expect(parseScale(40, 900)).toBe(1);
  });

  it('keeps the scaled width under the limit', () => {
    expect(parseScale(13.5, 1200)).toBe(1);
    expect(parseScale(9, 800)).toBe(2);
  });
});

describe('upscale', () => {
  it('repeats each pixel factor x factor times', () => {
    const src = { width: 2, height: 1, data: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]) };
    const out = upscale(src, 2);
    expect(out.width).toBe(4);
    expect(out.height).toBe(2);
    const px = (x: number, y: number) => [...out.data.subarray((y * 4 + x) * 4, (y * 4 + x) * 4 + 4)];
    expect(px(0, 0)).toEqual([1, 2, 3, 4]);
    expect(px(1, 1)).toEqual([1, 2, 3, 4]);
    expect(px(2, 0)).toEqual([5, 6, 7, 8]);
    expect(px(3, 1)).toEqual([5, 6, 7, 8]);
  });
});

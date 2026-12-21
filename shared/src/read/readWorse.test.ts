import { describe, expect, it } from 'vitest';
import { detectLayout, type Pixels } from '../layout.ts';
import { findTab } from './cleanScan.ts';
import { GLYPH_TEMPLATES } from './glyphTemplates.ts';
import { readTabImage } from './readTabImage.ts';

const W = 900;
const H = 300;
const SP = 25;
const TOP = 80;
const FRETS = [[0, 3, 5], [7, 8, 9], [2, 4, 6]]; // on strings 1-3, 2-4 ... of each bar

/** A line of tab with three bars, drawn with the reader's own digit shapes. */
function tab(): Float32Array {
  const g = new Float32Array(W * H).fill(255);
  for (let s = 0; s < 6; s++) for (let x = 20; x <= 880; x++) g[(TOP + s * SP) * W + x] = 150;
  for (const x of [20, 95, 370, 620, 880]) for (let y = TOP; y <= TOP + 5 * SP; y++) g[y * W + x] = g[y * W + x + 1] = 0;
  FRETS.forEach((bar, b) =>
    bar.forEach((fret, k) => {
      const bits = GLYPH_TEMPLATES.find((t) => t[0] === String(fret))![2];
      for (let j = 0; j < 18; j++)
        for (let i = 0; i < 18; i++) {
          const ink = Number(bits[Math.floor((j * 16) / 18) * 16 + Math.floor((i * 16) / 18)]) / 9;
          g[(TOP + (b + k) * SP - 9 + j) * W + 180 + b * 250 + k * 60 - 9 + i] = 255 * (1 - ink);
        }
    }),
  );
  return g;
}

function image(at: (x: number, y: number) => number): Pixels {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = at(x, y);
      data[i + 3] = 255;
    }
  return { width: W, height: H, data };
}

const read = (page: Pixels) => {
  const { img, systems } = findTab(page);
  expect(systems).toHaveLength(1);
  return readTabImage(img, systems[0]).bars.map((b) => b.beats.map((t) => t.split(' ').at(-1)));
};
const want = FRETS.map((bar, b) => bar.map((fret, k) => `${b + k + 1}:${fret}`));

describe('poor images', () => {
  const g = tab();

  it('leaves a clean page as it is', () => {
    const page = image((x, y) => g[y * W + x]);
    expect(findTab(page).img).toBe(page);
    expect(read(page)).toEqual(want);
  });

  it('reads tab at half the resolution', () => {
    const half = (x: number, y: number) => (g[y * W + x] + g[y * W + x + 1] + g[(y + 1) * W + x] + g[(y + 1) * W + x + 1]) / 4;
    expect(read(image((x, y) => half(x & ~1, y & ~1)))).toEqual(want);
  });

  it('cleans and straightens a tinted, grainy, crooked scan', () => {
    let seed = 1;
    const grain = () => ((seed = (seed * 48271) % 2147483647) / 2147483647 - 0.5) * 16;
    const page = image((x, y) => {
      const from = Math.round(y - 0.01 * (x - W / 2));
      return (from >= 0 && from < H ? g[from * W + x] : 255) * (0.75 + (0.1 * x) / W) + grain();
    });
    expect(detectLayout(page)).toHaveLength(0);
    expect(read(page)).toEqual(want);
  });
});

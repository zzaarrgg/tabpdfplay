import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { detectLayout } from './layout.ts';

const samples = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../samples');
/** The example screenshots are of copyrighted tab, so they aren't published with the code.
 *  These tests run when they are in samples/, and are skipped otherwise. */
const haveSamples = fs.existsSync(path.join(samples, 'Screenshot 2021-02-07 at 16.08.18.png'));
const load = (time: string) =>
  PNG.sync.read(fs.readFileSync(path.join(samples, `Screenshot 2021-02-07 at ${time}.png`)));

/** Bars per fully visible system, checked by eye against each screenshot. */
const expected: Record<string, number[]> = {
  '16.08.18': [2, 2, 2, 3, 2, 1],
  '16.08.34': [2, 1, 2, 3, 3, 2, 2],
  '16.10.39': [1, 2, 2, 2, 2, 2, 2],
  '16.11.38': [2, 2, 2, 2, 2, 2, 2],
  '16.11.59': [2, 3, 2, 3, 2, 2, 2],
  '16.12.21': [3, 2, 1, 2, 2, 2, 2],
  '16.12.39': [2, 1, 2, 2, 2, 2, 3],
  '16.12.59': [3, 3, 3, 3, 3, 2, 3],
  '16.13.19': [2, 2, 2, 1, 2, 2, 2],
  '16.13.36': [2, 1, 2, 2, 2, 4, 2],
  '16.13.58': [2, 2, 2, 1, 1, 1, 2],
  '16.14.10': [2, 2, 2, 2, 1, 1, 2],
  '16.14.39': [3, 1, 1, 1, 1, 2],
  '16.14.54': [2, 1, 3],
};

describe.skipIf(!haveSamples)('detectLayout', () => {
  for (const [time, bars] of Object.entries(expected)) {
    it(`finds systems and bars in ${time}`, () => {
      const systems = detectLayout(load(time));
      expect(systems.map((s) => s.bars.length)).toEqual(bars);
    });
  }

  it('ignores a dashed "let ring" line just above the staff', () => {
    const last = detectLayout(load('16.08.18')).at(-1)!;
    // Real top string line is at y≈1042; the dashed line is at y≈1027.
    expect(last.lines[0]).toBeGreaterThan(1035);
    expect(last.staffRight).toBeGreaterThan(880);
  });

  it('ignores the red playback cursor baked into the screenshot', () => {
    const first = detectLayout(load('16.08.18'))[0];
    // The red cursor at x≈148 must not split bar 1.
    expect(first.bars[0].x1 - first.bars[0].x0).toBeGreaterThan(500);
  });

  it('boxes include the rhythm row and do not overlap', () => {
    const systems = detectLayout(load('16.08.18'));
    for (const s of systems) {
      const bottom = s.bbox.y + s.bbox.h;
      expect(bottom).toBeGreaterThan(s.lines[5] + s.spacing * 2.5);
      expect(s.bbox.y).toBeLessThan(s.lines[0]);
    }
    for (let i = 1; i < systems.length; i++) {
      expect(systems[i].bbox.y).toBeGreaterThanOrEqual(systems[i - 1].bbox.y + systems[i - 1].bbox.h);
    }
  });

  it('scales with resolution (PDFs are rendered at 2x)', () => {
    const src = load('16.14.54');
    const w = src.width * 2;
    const h = src.height * 2;
    const data = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const s = ((y >> 1) * src.width + (x >> 1)) * 4;
        data.set(src.data.subarray(s, s + 4), (y * w + x) * 4);
      }
    const systems = detectLayout({ width: w, height: h, data });
    expect(systems.map((s) => s.bars.length)).toEqual([2, 1, 3]);
  });
});

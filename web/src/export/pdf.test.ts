import { describe, expect, it } from 'vitest';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { SystemRef } from '../ingest/analyse';
import { buildPdf } from './pdf';
import { A4_ASPECT, pagedLayout } from './section';

const sys = (index: number, page: number, firstBar: number, y: number, h = 150): SystemRef => ({
  index,
  page,
  firstBar,
  lines: [y + 40, y + 53, y + 67, y + 80, y + 94, y + 107],
  spacing: 13.5,
  staffLeft: 80,
  staffRight: 890,
  bbox: { x: 0, y, w: 908, h },
  bars: [{ x0: 80, x1: 500 }, { x0: 500, x1: 889 }],
});

describe('pagedLayout', () => {
  // Ten lines of two bars each.
  const systems = Array.from({ length: 10 }, (_, i) => sys(i, 0, i * 2, i * 160));

  it('makes A4 pages and fills them, below the title on the first', () => {
    const l = pagedLayout(systems, [], 0, 19, true);
    expect(l.height / l.width).toBeCloseTo(A4_ASPECT, 2);
    expect(l.pages.flat()).toHaveLength(10);
    expect(l.pages.length).toBeGreaterThan(1);
    expect(l.pages[0][0].y).toBeGreaterThan(l.titleY);
    for (const rows of l.pages) {
      for (const r of rows) expect(r.y + r.src.h).toBeLessThan(l.footerY - l.footerSize);
      for (let i = 1; i < rows.length; i++) expect(rows[i].y).toBeGreaterThan(rows[i - 1].y + rows[i - 1].src.h);
    }
  });

  it('starts a new page at each page break given', () => {
    const marks: { pageBreak?: boolean }[] = [];
    marks[2] = { pageBreak: true }; // line 2
    marks[5] = { pageBreak: true }; // mid-line 3: the line is split at the bar
    marks[0] = { pageBreak: true }; // the first bar: no empty page before it
    const l = pagedLayout(systems, marks, 0, 7, false);
    expect(l.pages.map((rows) => rows.map((r) => [r.src.y, r.src.x]))).toEqual([
      [[0, 0]],
      [[160, 0], [320, 0]],
      [[320, 496], [480, 0]],
    ]);
  });
});

describe('buildPdf', () => {
  it('writes a PDF that opens, with one page per image and the title', async () => {
    const img = (w: number, h: number) => ({ width: w, height: h, rgb: new Uint8Array(w * h * 3).fill(255) });
    const bytes = await buildPdf([img(20, 28), img(20, 28), img(20, 28)], { title: 'Étude – Intro', pageSize: [595.28, 841.89] });
    const pdf = await getDocument({ data: bytes, verbosity: 0 }).promise;
    expect(pdf.numPages).toBe(3);
    const page = await pdf.getPage(2);
    expect(page.view.map(Math.round)).toEqual([0, 0, 595, 842]);
    const { info } = (await pdf.getMetadata()) as { info: { Title?: string } };
    expect(info.Title).toBe('Étude – Intro');
  });
});

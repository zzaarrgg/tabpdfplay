/**
 * Run the app's PDF text reader on a PDF and write what it reads in the form of
 * read-tab-pages.ts, with places in pixels as the app draws the pages (2x).
 * Used by scripts/compare-tab-to-gp.py --text.
 *
 *   npx tsx scripts/read-tab-text.mts <out.json> <file.pdf>
 */
import fs from 'node:fs';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { extractPrimitives, formatBeat, readTabPdf, type PdfPageLike } from '@tabpdfplay/shared';

const [out, file] = process.argv.slice(2);
const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file)), verbosity: 0 }).promise;
const pages = [];
for (let i = 1; i <= doc.numPages; i++) pages.push(await extractPrimitives((await doc.getPage(i)) as unknown as PdfPageLike));
const tracks = readTabPdf(pages);
if (tracks.length !== 1) console.error(`${tracks.length} tracks found`);
const px = (b: { x0: number; x1: number }) => ({ x0: b.x0 * 2, x1: b.x1 * 2 });
const result = pages.map((_, page) =>
  tracks
    .flatMap((t) => t.systems)
    .filter((s) => s.page === page)
    .map((s) => ({
      lines: s.lines.map((y) => y * 2),
      spacing: s.spacing * 2,
      boxes: s.bars.map(px),
      bars: s.system.bars.map((b) => b.beats.map(formatBeat)),
      confidence: [],
      log: s.problems,
    })),
);
fs.writeFileSync(out, JSON.stringify(result));

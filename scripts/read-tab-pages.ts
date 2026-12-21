/**
 * Run the local tab reader on page images and write what it reads, with positions, as JSON.
 * Used by scripts/compare-tab-to-gp.py.
 *
 *   npx tsx scripts/read-tab-pages.ts <out.json> <page.png ...>
 */
import fs from 'node:fs';
import { PNG } from 'pngjs';
import { findTab, readTabImage } from '@tabpdfplay/shared';

const [out, ...files] = process.argv.slice(2);
const pages = files.map((file) => {
  const { img, systems } = findTab(PNG.sync.read(fs.readFileSync(file)));
  return systems.map((sys) => {
    const { bars, confidence, log } = readTabImage(img, sys);
    return { lines: sys.lines, spacing: sys.spacing, boxes: sys.bars, bars: bars.map((b) => b.beats), confidence, log };
  });
});
fs.writeFileSync(out, JSON.stringify(pages));

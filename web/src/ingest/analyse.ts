import type { Page } from './loadFile';
import { findTab, type Rect, type StaffSystem } from '@tabpdfplay/shared';

/** A detected system, tagged with where it lives in the document. */
export interface SystemRef extends StaffSystem {
  page: number;
  /** Index of this system across the whole document. */
  index: number;
  /** Document-wide index of this system's first bar. */
  firstBar: number;
  /** Drawn from a Guitar Pro/MusicXML file: its notes are known and never sent to Claude. */
  fromScore?: boolean;
  /** Lasting ID of each bar, which edits are kept under (state/barEdits.ts). */
  barIds?: string[];
}

/** Detect the lines of tab on `pages`. When adding to an existing document, `start` gives
 *  the index of the next line and bar so numbering carries on, and the source's position
 *  in the document (for bar IDs). */
export function analysePages(pages: Page[], start = { system: 0, bar: 0, source: 0 }): SystemRef[] {
  const out: SystemRef[] = [];
  let bar = start.bar;
  for (const page of pages) {
    const { canvas } = page;
    const ctx = canvas.getContext('2d')!;
    const drawn = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const { img, systems } = findTab(drawn);
    // A scan that had to be cleaned first: its lines are where they are on the clean copy.
    if (img !== drawn) ctx.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
    for (const s of systems) {
      const barIds = s.bars.map((_, i) => `${start.source}:${bar - start.bar + i}`);
      out.push({ ...s, page: page.index, index: start.system + out.length, firstBar: bar, barIds });
      bar += s.bars.length;
    }
  }
  return out;
}

/** Crop a region of a page to a PNG blob (used to send systems for parsing), optionally
 *  enlarged by a whole-number factor with nearest-neighbour scaling (see parseScale). */
export function cropToBlob(page: Page, r: Rect, scale = 1): Promise<Blob> {
  const c = document.createElement('canvas');
  c.width = r.w * scale;
  c.height = r.h * scale;
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(page.canvas, r.x, r.y, r.w, r.h, 0, 0, c.width, c.height);
  return new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('Crop failed'))), 'image/png'),
  );
}

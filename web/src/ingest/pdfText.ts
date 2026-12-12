/**
 * PDFs exported from notation programs (TuxGuitar, Guitar Pro, MuseScore...) keep their
 * fret numbers as text and their staves, stems and beams as vector paths. Reading those
 * (shared/src/pdf) gives the notes with no Claude call. Pages with no usable text layer
 * fall back to the normal image route.
 */
import * as pdfjs from 'pdfjs-dist';
import { extractPrimitives, readTabPdf, type ParsedSystem, type PdfPageLike, type PdfTabTrack } from '@tabpdfplay/shared';
import { PDF_SCALE, type Page } from './loadFile';
import type { SystemRef } from './analyse';
import type { TrackInfo } from './scoreFile';

/** Read the tab drawn in a PDF, track by track (a PDF can print several tracks). */
export async function readPdfTracks(file: File): Promise<PdfTabTrack[]> {
  const task = pdfjs.getDocument({ data: await file.arrayBuffer() });
  try {
    const doc = await task.promise;
    const pages = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      pages.push(await extractPrimitives(page as unknown as PdfPageLike));
    }
    return readTabPdf(pages);
  } finally {
    await task.destroy();
  }
}

const noteCount = (t: PdfTabTrack) => t.systems.reduce((n, s) => n + s.system.bars.reduce((m, b) => m + b.beats.length, 0), 0);

/** Tracks this app can play: 6-string tab with notes read from the text layer. */
export function pdfTrackList(tracks: PdfTabTrack[]): TrackInfo[] {
  return tracks.map((t, index) => ({
    index,
    name: t.name ?? `Track ${index + 1}`,
    strings: t.strings,
    playable: t.strings === 6 && noteCount(t) > 0,
  }));
}

/** Pages (0-based, in the PDF) that a track is printed on. */
export function trackPages(track: PdfTabTrack): number[] {
  return [...new Set(track.systems.map((s) => s.page))].sort((a, b) => a - b);
}

/**
 * Lines and notes of one track, in page pixels of the pages `loadFile` drew (PDF points
 * times PDF_SCALE). `pageIndex` maps a PDF page to its index in the document.
 */
export function pdfTrackSystems(
  track: PdfTabTrack,
  pageIndex: (pdfPage: number) => number,
  start: { system: number; bar: number; source: number },
): { systems: SystemRef[]; parsed: ParsedSystem[]; problems: string[][] } {
  const K = PDF_SCALE;
  let bar = start.bar;
  const systems = track.systems.map((s, i): SystemRef => {
    const barIds = s.bars.map((_, j) => `${start.source}:${bar - start.bar + j}`);
    const ref: SystemRef = {
      lines: s.lines.map((y) => y * K),
      spacing: s.spacing * K,
      staffLeft: s.staffLeft * K,
      staffRight: s.staffRight * K,
      bbox: { x: s.bbox.x * K, y: s.bbox.y * K, w: s.bbox.w * K, h: s.bbox.h * K },
      bars: s.bars.map((b) => ({ x0: b.x0 * K, x1: b.x1 * K })),
      page: pageIndex(s.page),
      index: start.system + i,
      firstBar: bar,
      barIds,
    };
    bar += s.bars.length;
    return ref;
  });
  return { systems, parsed: track.systems.map((s) => s.system), problems: track.systems.map((s) => s.problems) };
}

export type { Page };

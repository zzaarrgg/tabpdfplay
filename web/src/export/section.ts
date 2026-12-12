/** Picking a range of bars, for exporting part of a piece. */
import type { Rect } from '@tabpdfplay/shared';
import type { SystemRef } from '../ingest/analyse';
import type { Score } from '../model/score';
import { buildTimeline } from '../playback/timeline';

/** Bars `from`..`to` (inclusive, 0-based) as a score of their own, starting at the tempo
 *  and time signature in effect at `from`. */
export function sliceScore(score: Score, from: number, to: number): Score {
  const lo = Math.max(0, Math.min(from, to));
  const hi = Math.min(score.bars.length - 1, Math.max(from, to));
  const tempo = buildTimeline(score).bars[lo]?.tempo ?? score.tempo;
  return {
    ...score,
    tempo,
    bars: score.bars.slice(lo, hi + 1).map((b, i) => ({ ...b, index: i })),
  };
}

export interface SectionRow {
  page: number;
  /** Area of the page to copy. */
  src: Rect;
  /** Where it goes in the output image. */
  x: number;
  y: number;
}

export interface SectionLayout {
  width: number;
  height: number;
  /** Baseline of the title text, and its font size in px. */
  titleY: number;
  titleSize: number;
  rows: SectionRow[];
}

/**
 * Lay out bars `from`..`to` as one row per line of tab, stacked under a title. A row that
 * starts at the beginning of its line keeps the line's left edge (clef and time signature);
 * one that starts mid-line begins at the bar line.
 */
export function sectionLayout(systems: SystemRef[], from: number, to: number): SectionLayout {
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  const spacing = systems[0]?.spacing ?? 13.5;
  const margin = Math.round(spacing * 2);
  const titleSize = Math.round(spacing * 1.8);
  const gap = Math.round(spacing * 0.8);

  const rows: SectionRow[] = [];
  let y = margin + titleSize + gap;
  let width = 0;
  for (const s of systems) {
    const first = Math.max(lo, s.firstBar);
    const last = Math.min(hi, s.firstBar + s.bars.length - 1);
    if (first > last) continue;
    const pad = Math.round(s.spacing * 0.3);
    const x0 = first === s.firstBar ? s.bbox.x : Math.max(0, s.bars[first - s.firstBar].x0 - pad);
    const x1 = Math.min(s.bbox.x + s.bbox.w, s.bars[last - s.firstBar].x1 + pad);
    const src = { x: x0, y: s.bbox.y, w: x1 - x0, h: s.bbox.h };
    rows.push({ page: s.page, src, x: margin, y });
    y += src.h + gap;
    width = Math.max(width, src.w);
  }
  return {
    width: width + margin * 2,
    height: y - gap + margin,
    titleY: margin + titleSize,
    titleSize,
    rows,
  };
}

/** A4 portrait: height over width. */
export const A4_ASPECT = 297 / 210;

export interface PagedLayout {
  /** Size of every page, in source pixels (A4 proportions). */
  width: number;
  height: number;
  /** Title (first page only): baseline and font size. */
  titleY: number;
  titleSize: number;
  /** "Page x of y" footer: baseline and font size. */
  footerY: number;
  footerSize: number;
  /** Rows on each page, positioned within that page. */
  pages: SectionRow[][];
}

/**
 * Lay out bars `from`..`to` on A4 pages, one row per line of tab as in sectionLayout, at
 * the same scale throughout. A new page starts whenever the next line doesn't fit (lines
 * are never split across pages), and at each bar with a page break in `marks` (by bar index).
 */
export function pagedLayout(
  systems: SystemRef[],
  marks: readonly { pageBreak?: boolean }[],
  from: number,
  to: number,
  hasTitle: boolean,
): PagedLayout {
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  const spacing = systems[0]?.spacing ?? 13.5;
  const margin = Math.round(spacing * 3);
  const titleSize = Math.round(spacing * 1.8);
  const footerSize = Math.round(spacing * 1.1);
  const gap = Math.round(spacing * 0.8);

  // The bars split into groups, each starting a new page.
  const groups: [number, number][] = [];
  for (let i = lo; i <= hi; i++) {
    if (i === lo || marks[i]?.pageBreak) groups.push([i, i]);
    else groups[groups.length - 1][1] = i;
  }
  const rowsOf = groups.map(([a, b]) => sectionLayout(systems, a, b).rows);
  const widest = Math.max(0, ...rowsOf.flat().map((r) => r.src.w));
  const width = widest + margin * 2;
  const height = Math.round(width * A4_ASPECT);
  const bottom = height - margin - footerSize;

  const pages: SectionRow[][] = [[]];
  let y = margin + (hasTitle ? titleSize + gap * 2 : 0);
  const newPage = () => {
    pages.push([]);
    y = margin;
  };
  rowsOf.forEach((rows, g) => {
    if (g > 0 && pages[pages.length - 1].length) newPage();
    for (const row of rows) {
      if (y + row.src.h > bottom && pages[pages.length - 1].length) newPage();
      pages[pages.length - 1].push({ ...row, x: margin, y });
      y += row.src.h + gap;
    }
  });

  return {
    width,
    height,
    titleY: margin + titleSize,
    titleSize,
    footerY: height - Math.round(margin / 2),
    footerSize,
    pages,
  };
}

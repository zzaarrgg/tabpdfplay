/**
 * Layout detection for Songsterr-style tab images.
 *
 * Finds each staff system (6 evenly spaced horizontal lines), the bar lines inside it,
 * and a bounding box that includes the annotations above (bar number, P.M., let ring,
 * tempo) and the rhythm row below. Pure function over RGBA pixels so it runs in both
 * the browser (canvas ImageData) and Node tests (pngjs).
 */

export interface Pixels {
  width: number;
  height: number;
  /** RGBA, 4 bytes per pixel, row-major. */
  data: Uint8Array | Uint8ClampedArray;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface BarBox {
  /** Left and right pixel x of the bar (between bar lines). */
  x0: number;
  x1: number;
}

export interface StaffSystem {
  /** y of each of the 6 string lines, top (high e) to bottom (low E). */
  lines: number[];
  /** Average distance between string lines in px. */
  spacing: number;
  staffLeft: number;
  staffRight: number;
  /** Whole system including annotations and rhythm row. */
  bbox: Rect;
  bars: BarBox[];
}

/** Luminance below this counts as ink. Staff lines are light grey (~190-210). */
const INK = 235;
const STRINGS = 6;

export function detectLayout(img: Pixels): StaffSystem[] {
  const { width: w, height: h } = img;
  const ink = inkMask(img);

  const lineRuns = findLineRuns(ink, w, h);
  const staves = groupStaves(lineRuns);

  const systems: StaffSystem[] = [];
  for (const lines of staves) {
    const spacing = (lines[STRINGS - 1] - lines[0]) / (STRINGS - 1);
    const [staffLeft, staffRight] = staffExtent(ink, w, lines);
    if (staffRight - staffLeft < spacing * 8) continue;
    const barXs = findBarLines(ink, w, lines, staffLeft, staffRight, spacing);
    systems.push({
      lines,
      spacing,
      staffLeft,
      staffRight,
      bbox: { x: 0, y: 0, w, h: 0 }, // filled below once neighbours are known
      bars: barsFromLines(barXs, staffLeft, staffRight, spacing),
    });
  }

  assignVerticalExtents(systems, ink, w, h);
  return systems;
}

// ---------------------------------------------------------------------------

/** 1 where the pixel is ink, 0 where it is (near) white. Strongly coloured pixels
 *  (e.g. a red playback cursor baked into a screenshot) are treated as background. */
function inkMask(img: Pixels): Uint8Array {
  const { width: w, height: h, data } = img;
  const mask = new Uint8Array(w * h);
  for (let i = 0, p = 0; p < w * h; p++, i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const lum = (r + g + b) / 3;
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    mask[p] = lum < INK && chroma < 80 ? 1 : 0;
  }
  return mask;
}

interface Run {
  /** Centre y. */
  y: number;
  thickness: number;
  coverage: number;
}

/** Rows that are mostly ink across the page, merged into thin runs (candidate staff lines). */
function findLineRuns(ink: Uint8Array, w: number, h: number): Run[] {
  const cov = new Float64Array(h);
  let maxCov = 0;
  for (let y = 0; y < h; y++) {
    let n = 0;
    const row = y * w;
    for (let x = 0; x < w; x++) n += ink[row + x];
    cov[y] = n / w;
    if (cov[y] > maxCov) maxCov = cov[y];
  }
  const threshold = Math.max(0.25, maxCov * 0.5);

  const runs: Run[] = [];
  let y = 0;
  while (y < h) {
    if (cov[y] < threshold) {
      y++;
      continue;
    }
    const start = y;
    let peak = 0;
    while (y < h && cov[y] >= threshold) peak = Math.max(peak, cov[y++]);
    runs.push({ y: (start + y - 1) / 2, thickness: y - start, coverage: peak });
  }
  return runs;
}

/** Find groups of 6 consecutive, evenly spaced, thin runs. */
function groupStaves(runs: Run[]): number[][] {
  const staves: number[][] = [];
  let i = 0;
  while (i + STRINGS <= runs.length) {
    const score = staffScore(runs.slice(i, i + STRINGS));
    if (score === null) {
      i++;
      continue;
    }
    // A long annotation line just above the staff (e.g. a dashed "let ring") can form a
    // plausible window one run early; prefer the next window if it fits better.
    const next = i + 1 + STRINGS <= runs.length ? staffScore(runs.slice(i + 1, i + 1 + STRINGS)) : null;
    if (next !== null && next < score) i++;
    staves.push(runs.slice(i, i + STRINGS).map((r) => r.y));
    i += STRINGS;
  }
  return staves;
}

/** null if the runs can't be a staff, otherwise a badness score (lower is better). */
function staffScore(group: Run[]): number | null {
  const gaps = group.slice(1).map((r, k) => r.y - group[k].y);
  const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  if (mean < 4) return null;
  if (gaps.some((g) => Math.abs(g - mean) > mean * 0.2)) return null;
  // Staff lines are thin relative to their spacing; beams are thick.
  if (group.some((r) => r.thickness > Math.max(3, mean * 0.25))) return null;
  // Staff lines all span the same width. Digits are drawn on white boxes that knock
  // holes in a line (a crowded line can drop to ~75%), so this is only a loose filter
  // against sparse rows; the spacing tie-break in groupStaves rejects dashed lines.
  const maxCov = Math.max(...group.map((r) => r.coverage));
  if (group.some((r) => r.coverage < maxCov * 0.5)) return null;
  const variance = gaps.reduce((a, g) => a + (g - mean) ** 2, 0) / gaps.length;
  return variance / (mean * mean);
}

/** Leftmost/rightmost x where the top and bottom string lines are both inked. */
function staffExtent(ink: Uint8Array, w: number, lines: number[]): [number, number] {
  const rows = [lines[0], lines[STRINGS - 1]].map(Math.round);
  // Allow the line to be up to 1px off the computed centre (anti-aliasing).
  const on = (x: number) =>
    rows.every((y) => ink[y * w + x] || ink[(y - 1) * w + x] || ink[(y + 1) * w + x]);

  // Longest contiguous inked span, tolerating small gaps (digits sitting on the line).
  let best: [number, number] = [0, 0];
  let start = -1;
  let gap = 0;
  const maxGap = 40;
  for (let x = 0; x <= w; x++) {
    if (x < w && on(x)) {
      if (start < 0) start = x;
      gap = 0;
    } else if (start >= 0) {
      gap++;
      if (gap > maxGap || x === w) {
        const end = x - gap;
        if (end - start > best[1] - best[0]) best = [start, end];
        start = -1;
        gap = 0;
      }
    }
  }
  return best;
}

/** x positions of vertical lines spanning the full staff height. Adjacent columns are
 *  merged, and close pairs (double / final bar lines) collapse to one boundary. */
function findBarLines(
  ink: Uint8Array,
  w: number,
  lines: number[],
  left: number,
  right: number,
  spacing: number,
): number[] {
  const top = Math.round(lines[0]);
  const bottom = Math.round(lines[STRINGS - 1]);
  const span = bottom - top + 1;

  const cols: number[] = [];
  for (let x = Math.max(0, left - 2); x <= Math.min(w - 1, right + 2); x++) {
    let n = 0;
    for (let y = top; y <= bottom; y++) n += ink[y * w + x];
    if (n >= span * 0.95) cols.push(x);
  }

  // Merge adjacent columns into line groups, then merge groups closer than ~0.8 spacing
  // (double bar, thick final bar) into a single boundary.
  const merged: number[][] = [];
  for (const x of cols) {
    const last = merged[merged.length - 1];
    if (last && x - last[last.length - 1] <= spacing * 0.8) last.push(x);
    else merged.push([x]);
  }
  return merged.map((g) => (g[0] + g[g.length - 1]) / 2);
}

function barsFromLines(barXs: number[], left: number, right: number, spacing: number): BarBox[] {
  const edges = [...barXs];
  const near = (a: number, b: number) => Math.abs(a - b) <= spacing;
  if (!edges.some((x) => near(x, left))) edges.unshift(left);
  if (!edges.some((x) => near(x, right))) edges.push(right);
  edges.sort((a, b) => a - b);

  const bars: BarBox[] = [];
  for (let i = 0; i + 1 < edges.length; i++) {
    const x0 = edges[i];
    const x1 = edges[i + 1];
    if (x1 - x0 >= spacing * 2) bars.push({ x0: Math.round(x0), x1: Math.round(x1) });
  }
  // Guitar Pro style: a bar line closes the "TAB" clef at the start of the line. That box is
  // too narrow to hold a bar (about 2.5 spacings), so it is not one.
  if (bars.length > 1 && near(bars[0].x0, left) && bars[0].x1 - bars[0].x0 < spacing * 3.2) bars.shift();
  return bars;
}

/** Grow each system's box up and down until a blank band of ~2 line spacings,
 *  without overlapping its neighbours. */
function assignVerticalExtents(systems: StaffSystem[], ink: Uint8Array, w: number, h: number) {
  const blank = (y: number) => {
    const row = y * w;
    for (let x = 0; x < w; x++) if (ink[row + x]) return false;
    return true;
  };

  for (let i = 0; i < systems.length; i++) {
    const s = systems[i];
    const minY = i > 0 ? Math.ceil(systems[i - 1].lines[STRINGS - 1]) + 1 : 0;
    const maxY = i + 1 < systems.length ? Math.floor(systems[i + 1].lines[0]) - 1 : h - 1;
    const needBlank = Math.round(s.spacing * 2);

    let top = Math.floor(s.lines[0]);
    for (let y = top - 1, run = 0; y >= minY; y--) {
      if (blank(y)) {
        if (++run >= needBlank) break;
      } else {
        run = 0;
        top = y;
      }
    }

    let bottom = Math.ceil(s.lines[STRINGS - 1]);
    for (let y = bottom + 1, run = 0; y <= maxY; y++) {
      if (blank(y)) {
        if (++run >= needBlank) break;
      } else {
        run = 0;
        bottom = y;
      }
    }

    const pad = Math.round(s.spacing * 0.3);
    const y0 = Math.max(minY, top - pad);
    const y1 = Math.min(maxY, bottom + pad);
    s.bbox = { x: 0, y: y0, w, h: y1 - y0 + 1 };
  }

  // Neighbours may both claim the gap between them; split any overlap down the middle.
  for (let i = 1; i < systems.length; i++) {
    const a = systems[i - 1].bbox;
    const b = systems[i].bbox;
    const aEnd = a.y + a.h;
    if (aEnd > b.y) {
      const mid = Math.round((aEnd + b.y) / 2);
      a.h = mid - a.y;
      const bEnd = b.y + b.h;
      b.y = mid;
      b.h = bEnd - mid;
    }
  }
}

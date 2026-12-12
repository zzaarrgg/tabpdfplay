/**
 * Pull the drawing primitives out of one PDF page: text with positions, straight stroked
 * lines and the bounding boxes of other shapes. Works with any pdf.js page (browser build
 * or the Node "legacy" build), so it has no runtime import of pdf.js. Coordinates are page
 * points with y growing downward (like an image), at scale 1.
 */

export interface PdfText {
  str: string;
  /** Left edge and baseline. */
  x: number;
  y: number;
  w: number;
  size: number;
  font: string;
}

/** A straight stroked line. */
export interface PdfSegment {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  width: number;
}

/** Any other painted path: filled shapes (noteheads, beams), curves (ties, slurs). */
export interface PdfShape {
  fill: boolean;
  /** Has curve segments (ellipses, arcs) rather than only straight edges. */
  curved: boolean;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Corner points of a straight-edged filled shape (beams are 4-point polygons). */
  points: number[];
  /** Number of path segments: a rough fingerprint of a glyph's outline. */
  segs: number;
}

export interface PdfPagePrimitives {
  width: number;
  height: number;
  texts: PdfText[];
  segments: PdfSegment[];
  shapes: PdfShape[];
}

/** The parts of pdf.js's PDFPageProxy this module uses. */
export interface PdfPageLike {
  getViewport(o: { scale: number }): { width: number; height: number; transform: number[] };
  getTextContent(): Promise<{ items: unknown[] }>;
  getOperatorList(): Promise<{ fnArray: number[]; argsArray: unknown[] }>;
}

/** pdf.js OPS codes used here (stable across pdf.js 4-6). */
const OP = {
  save: 10,
  restore: 11,
  transform: 12,
  setLineWidth: 2,
  constructPath: 91,
  paintFormXObjectBegin: 74,
  paintFormXObjectEnd: 75,
  stroke: 20,
  closeStroke: 21,
  fill: 22,
  eoFill: 23,
  fillStroke: 24,
  eoFillStroke: 25,
  closeFillStroke: 26,
  closeEOFillStroke: 27,
} as const;

type M = [number, number, number, number, number, number];
const mul = (m: M, n: M): M => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
const apply = (m: M, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

interface TextItemLike {
  str: string;
  transform: number[];
  width: number;
  fontName: string;
}

export async function extractPrimitives(page: PdfPageLike): Promise<PdfPagePrimitives> {
  const vp = page.getViewport({ scale: 1 });
  const view = vp.transform as M;

  const texts: PdfText[] = [];
  const tc = await page.getTextContent();
  for (const raw of tc.items) {
    const it = raw as TextItemLike;
    if (typeof it.str !== 'string' || !it.str.trim() || !it.transform) continue;
    const t = it.transform;
    const [x, y] = apply(view, t[4], t[5]);
    const size = Math.hypot(t[2], t[3]);
    texts.push({ str: it.str, x, y, w: it.width * Math.abs(view[0] || 1), size, font: it.fontName });
  }

  const segments: PdfSegment[] = [];
  const shapes: PdfShape[] = [];
  const ol = await page.getOperatorList();
  let ctm: M = view;
  let lw = 1;
  const stack: { ctm: M; lw: number }[] = [];
  for (let i = 0; i < ol.fnArray.length; i++) {
    const fn = ol.fnArray[i];
    const args = ol.argsArray[i] as unknown[];
    if (fn === OP.save) stack.push({ ctm, lw });
    else if (fn === OP.restore) ({ ctm, lw } = stack.pop() ?? { ctm, lw });
    else if (fn === OP.transform) ctm = mul(ctm, args as M);
    else if (fn === OP.setLineWidth) lw = args[0] as number;
    else if (fn === OP.paintFormXObjectBegin) {
      stack.push({ ctm, lw });
      const matrix = args[0] as M | null;
      if (matrix) ctm = mul(ctm, matrix);
    } else if (fn === OP.paintFormXObjectEnd) ({ ctm, lw } = stack.pop() ?? { ctm, lw });
    else if (fn === OP.constructPath) {
      const paint = args[0] as number;
      const data = (args[1] as ArrayLike<number>[] | null)?.[0];
      if (!data) continue;
      const fill = paint !== OP.stroke && paint !== OP.closeStroke;
      addPath(data, ctm, fill, lw * Math.hypot(ctm[0], ctm[1]), segments, shapes);
    }
  }
  // Some exporters paint the same thing twice (e.g. once per voice): keep one copy.
  const key = (...v: number[]) => v.map((n) => Math.round(n * 4)).join(',');
  const seen = new Set<string>();
  const once = (k: string) => !seen.has(k) && !!seen.add(k);
  return {
    width: vp.width,
    height: vp.height,
    texts: texts.filter((t) => once(`t${t.str}|${key(t.x, t.y)}`)),
    segments: segments.filter((s) => once(`l${key(s.x0, s.y0, s.x1, s.y1)}`)),
    shapes: shapes.filter((s) => once(`s${s.fill ? 1 : 0}${key(s.x0, s.y0, s.x1, s.y1)}`)),
  };
}

function addPath(
  data: ArrayLike<number>,
  ctm: M,
  fill: boolean,
  width: number,
  segments: PdfSegment[],
  shapes: PdfShape[],
): void {
  // Split into subpaths; a stroked subpath of straight lines becomes segments.
  let pts: number[] = [];
  let curved = false;
  let n = 0;
  const flush = () => {
    if (pts.length >= 4) {
      if (pts.length === 4 || (!fill && !curved)) {
        for (let k = 0; k + 3 < pts.length; k += 2)
          segments.push({ x0: pts[k], y0: pts[k + 1], x1: pts[k + 2], y1: pts[k + 3], width });
      } else {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (let k = 0; k < pts.length; k += 2) {
          x0 = Math.min(x0, pts[k]); x1 = Math.max(x1, pts[k]);
          y0 = Math.min(y0, pts[k + 1]); y1 = Math.max(y1, pts[k + 1]);
        }
        shapes.push({ fill, curved, x0, y0, x1, y1, points: curved ? [] : pts, segs: n });
      }
    }
    pts = [];
    curved = false;
    n = 0;
  };
  for (let i = 0; i < data.length; ) {
    const op = data[i++];
    if (op === 0) {
      flush();
      pts.push(...apply(ctm, data[i], data[i + 1]));
      i += 2;
    } else if (op === 1) {
      n++;
      pts.push(...apply(ctm, data[i], data[i + 1]));
      i += 2;
    } else if (op === 2) {
      n++;
      curved = true;
      pts.push(...apply(ctm, data[i], data[i + 1]), ...apply(ctm, data[i + 2], data[i + 3]), ...apply(ctm, data[i + 4], data[i + 5]));
      i += 6;
    } else if (op === 3) {
      n++;
      curved = true;
      pts.push(...apply(ctm, data[i], data[i + 1]), ...apply(ctm, data[i + 2], data[i + 3]));
      i += 4;
    } else if (op === 4) {
      if (!fill && pts.length >= 2) pts.push(pts[0], pts[1]);
    } else break;
  }
  flush();
}

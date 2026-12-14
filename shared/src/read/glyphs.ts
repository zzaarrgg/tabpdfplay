/**
 * Pixel helpers for the local tab reader: an ink mask, connected components, and a
 * template classifier for printed digits, parentheses and X (templates rendered from open
 * fonts by scripts/make-glyph-templates.py).
 */
import type { Pixels } from '../layout.ts';
import { GLYPH_TEMPLATES } from './glyphTemplates.ts';

/** Luminance below this is ink. Staff lines in tab are light grey (~190-230) and stay out. */
export const DARK = 200;

export interface Component {
  id: number;
  x0: number;
  y0: number;
  x1: number; // inclusive
  y1: number; // inclusive
  area: number;
}

export const cw = (c: Component) => c.x1 - c.x0 + 1;
export const ch = (c: Component) => c.y1 - c.y0 + 1;
export const cx = (c: Component) => (c.x0 + c.x1) / 2;
export const cy = (c: Component) => (c.y0 + c.y1) / 2;

export function luminance(img: Pixels): Uint8Array {
  const { width, height, data } = img;
  const lum = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const a = data[i * 4 + 3] / 255;
    const l = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    lum[i] = Math.round(l * a + 255 * (1 - a));
  }
  return lum;
}

/** 8-connected components of `mask` (1 = ink). Returns the label image and components. */
export function components(mask: Uint8Array, w: number, h: number): { labels: Int32Array; comps: Component[] } {
  const labels = new Int32Array(w * h);
  const comps: Component[] = [];
  const stack: number[] = [];
  for (let start = 0; start < w * h; start++) {
    if (!mask[start] || labels[start]) continue;
    const id = comps.length + 1;
    const c: Component = { id, x0: w, y0: h, x1: -1, y1: -1, area: 0 };
    labels[start] = id;
    stack.push(start);
    while (stack.length) {
      const p = stack.pop()!;
      const x = p % w;
      const y = (p - x) / w;
      c.area++;
      if (x < c.x0) c.x0 = x;
      if (x > c.x1) c.x1 = x;
      if (y < c.y0) c.y0 = y;
      if (y > c.y1) c.y1 = y;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const q = yy * w + xx;
          if (mask[q] && !labels[q]) {
            labels[q] = id;
            stack.push(q);
          }
        }
      }
    }
    comps.push(c);
  }
  return { labels, comps };
}

const N = 16;

/** Fit the box into N×N keeping its aspect, centred, bilinear-sampled (matches the
 *  template script). `cov(x, y)` gives ink coverage 0-1 inside the box. */
export function normalise(w: number, h: number, cov: (x: number, y: number) => number): Float32Array {
  const out = new Float32Array(N * N);
  const s = N / Math.max(w, h);
  const ox = (N - w * s) / 2;
  const oy = (N - h * s) / 2;
  const at = (x: number, y: number) => (x >= 0 && y >= 0 && x < w && y < h ? cov(x, y) : 0);
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const sx = (i + 0.5 - ox) / s - 0.5;
      const sy = (j + 0.5 - oy) / s - 0.5;
      if (sx < -0.5 || sy < -0.5 || sx > w - 0.5 || sy > h - 0.5) continue;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const fx = sx - x0;
      const fy = sy - y0;
      out[j * N + i] =
        (1 - fy) * ((1 - fx) * at(x0, y0) + fx * at(x0 + 1, y0)) + fy * ((1 - fx) * at(x0, y0 + 1) + fx * at(x0 + 1, y0 + 1));
    }
  }
  return out;
}

export interface Template {
  glyph: string;
  aspect: number;
  vec: Float32Array; // zero-mean, unit-norm
}

function centre(v: Float32Array): Float32Array {
  let mean = 0;
  for (const x of v) mean += x;
  mean /= v.length;
  let norm = 0;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) {
    out[i] = v[i] - mean;
    norm += out[i] * out[i];
  }
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < v.length; i++) out[i] /= norm;
  return out;
}

const TEMPLATES: Template[] = GLYPH_TEMPLATES.map(([glyph, aspect, bits]) => ({
  glyph,
  aspect,
  vec: centre(Float32Array.from(bits, (c) => Number(c) / 9)),
}));

export interface GlyphGuess {
  glyph: string;
  /** Correlation with the best template, minus an aspect-ratio penalty (≤ 1). */
  score: number;
  /** Lead over the best template of a different glyph. */
  margin: number;
}

/** Classify the ink of one component (only its own pixels) as a digit or parenthesis. */
export function classify(
  c: Component,
  labels: Int32Array,
  lum: Uint8Array,
  width: number,
  allowed: string = '0123456789()X',
  extra: Template[] = [],
): GlyphGuess {
  const w = cw(c);
  const h = ch(c);
  const vec = glyphVector(c, labels, lum, width);
  const aspect = w / h;
  const nHoles = holes(c, labels, width);
  const best = new Map<string, number>();
  for (const t of [...TEMPLATES, ...extra]) {
    if (!allowed.includes(t.glyph)) continue;
    let dot = 0;
    for (let i = 0; i < vec.length; i++) dot += vec[i] * t.vec[i];
    // Enclosed loops tell apart glyphs that correlate alike (5 and 6, 3 and 8).
    const want = HOLES[t.glyph];
    const holePenalty = want === undefined ? 0 : 0.25 * Math.abs(Math.min(nHoles, 2) - want);
    const score = dot - 0.3 * Math.abs(Math.log(aspect / t.aspect)) - holePenalty;
    if (score > (best.get(t.glyph) ?? -Infinity)) best.set(t.glyph, score);
  }
  // A digit narrower than this can only be a 1, whose flag varies a lot between fonts.
  if (aspect < 0.5 && allowed.includes('1') && h > 6) {
    const one = Math.max(best.get('1') ?? 0, 0.8);
    best.set('1', one);
    for (const [g, v] of best) if (g !== '1' && g !== '(' && g !== ')') best.set(g, Math.min(v, one - 0.3));
  }
  const ranked = [...best.entries()].sort((a, b) => b[1] - a[1]);
  const [glyph, score] = ranked[0] ?? ['?', -1];
  return { glyph, score, margin: score - (ranked[1]?.[1] ?? -1) };
}

/** Enclosed loops per glyph (4 is open in some fonts, so it is not checked). */
const HOLES: Record<string, number> = { '0': 1, '1': 0, '2': 0, '3': 0, '5': 0, '6': 1, '7': 0, '8': 2, '9': 1, X: 0, '(': 0, ')': 0 };

/** Number of background regions inside the component that do not reach its box edge. */
export function holes(c: Component, labels: Int32Array, width: number): number {
  const w = cw(c) + 2;
  const h = ch(c) + 2;
  const bg = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const ix = c.x0 + x - 1;
      const iy = c.y0 + y - 1;
      const inside = x > 0 && y > 0 && x < w - 1 && y < h - 1;
      bg[y * w + x] = inside && labels[iy * width + ix] === c.id ? 0 : 1;
    }
  const { comps } = components(bg, w, h);
  return comps.filter((k) => k.x0 > 0 && k.y0 > 0 && k.x1 < w - 1 && k.y1 < h - 1 && k.area >= 2).length;
}

export function glyphVector(c: Component, labels: Int32Array, lum: Uint8Array, width: number): Float32Array {
  return centre(
    normalise(cw(c), ch(c), (x, y) => {
      const p = (c.y0 + y) * width + c.x0 + x;
      return labels[p] === c.id ? 1 - lum[p] / 255 : 0;
    }),
  );
}

/** One template per glyph from the image's own confident readings (their mean). */
export function pageTemplates(
  found: { glyph: string; c: Component }[],
  labels: Int32Array,
  lum: Uint8Array,
  width: number,
): Template[] {
  const by = new Map<string, { sum: Float32Array; aspect: number; n: number }>();
  for (const { glyph, c } of found) {
    const v = glyphVector(c, labels, lum, width);
    const e = by.get(glyph) ?? { sum: new Float32Array(v.length), aspect: 0, n: 0 };
    for (let i = 0; i < v.length; i++) e.sum[i] += v[i];
    e.aspect += cw(c) / ch(c);
    e.n++;
    by.set(glyph, e);
  }
  return [...by.entries()]
    .filter(([, e]) => e.n >= 3)
    .map(([glyph, e]) => ({ glyph, aspect: e.aspect / e.n, vec: centre(e.sum) }));
}

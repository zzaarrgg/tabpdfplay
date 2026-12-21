/**
 * Makes a scanned or photographed page look like a clean one, so detectLayout and the tab reader
 * can work on it: evens out the paper to white and turns the page straight.
 */
import { detectLayout, type Pixels, type StaffSystem } from '../layout.ts';
import { luminance } from './glyphs.ts';

const BLOCK = 48; // px; paper is taken to be even over this distance
const PAPER = 0.86; // this share of the paper's lightness and up becomes white
const STAFF = 212; // grey of the lines drawn again
const INK = 0.2; // and this and down black
const MAX_TURN = 3; // degrees

/** The lines of tab on a page, and the image to read them from: the page itself, or a cleaned
 *  copy of the same size if it has no lines of tab as it is, but does once cleaned. */
export function findTab(img: Pixels): { img: Pixels; systems: StaffSystem[] } {
  const systems = detectLayout(img);
  if (systems.length) return { img, systems };
  const { width: w, height: h } = img;
  const even = evenPaper(luminance(img), w, h);
  const straight = turn(even, w, h, skew(even, w, h));
  const clean = stretched(straight, w, h);
  let found = detectLayout(clean);
  if (!found.length) {
    // Light grey strings: take everything darker than the grain of the paper for ink.
    const faint = 255 * (1 - grain(straight));
    found = detectLayout(stretched(straight.map((v) => (v < faint ? 0 : 255)), w, h));
  }
  if (found.length) {
    for (const s of found) drawStaff(clean, s);
    // The lines as drawn are what later steps will find.
    const again = detectLayout(clean);
    if (again.length) return { img: clean, systems: again };
  }
  return { img, systems };
}

/** Strings and bar lines in an even light grey, as the reader likes them, under what is printed on them. */
function drawStaff(img: Pixels, s: StaffSystem) {
  const dot = (x: number, y: number) => {
    const i = (y * img.width + x) * 4;
    if (img.data[i] > STAFF) img.data[i] = img.data[i + 1] = img.data[i + 2] = STAFF;
  };
  const ys = s.lines.map(Math.round);
  for (const y of ys) for (let x = s.staffLeft; x <= s.staffRight; x++) dot(x, y);
  for (const x of new Set(s.bars.flatMap((b) => [b.x0, b.x1]))) for (let y = ys[0]; y <= ys[5]; y++) dot(x, y);
}

/** As an image, with the contrast stretched so that paper is white. */
function stretched(lum: Uint8Array, w: number, h: number): Pixels {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = Math.round((255 * (lum[i] / 255 - INK)) / (PAPER - INK));
    data[i * 4 + 3] = 255;
  }
  return { width: w, height: h, data };
}

/** Divide by the lightness of the paper around each pixel: paper becomes 255. */
function evenPaper(lum: Uint8Array, w: number, h: number): Uint8Array {
  const nx = Math.ceil(w / BLOCK);
  const ny = Math.ceil(h / BLOCK);
  const paper = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const count = new Uint32Array(256);
      let n = 0;
      for (let y = j * BLOCK; y < Math.min(h, (j + 1) * BLOCK); y++)
        for (let x = i * BLOCK; x < Math.min(w, (i + 1) * BLOCK); x++, n++) count[lum[y * w + x]]++;
      let v = 255;
      for (let seen = count[255]; seen < 0.3 * n; seen += count[--v]);
      paper[j * nx + i] = Math.max(v, 60);
    }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const gy = Math.min(ny - 1, Math.max(0, (y + 0.5) / BLOCK - 0.5));
    const j = Math.min(Math.floor(gy), Math.max(0, ny - 2));
    const fy = gy - j;
    const below = Math.min(ny - 1, j + 1);
    for (let x = 0; x < w; x++) {
      const gx = Math.min(nx - 1, Math.max(0, (x + 0.5) / BLOCK - 0.5));
      const i = Math.min(Math.floor(gx), Math.max(0, nx - 2));
      const fx = gx - i;
      const right = Math.min(nx - 1, i + 1);
      const p = (1 - fy) * ((1 - fx) * paper[j * nx + i] + fx * paper[j * nx + right]) + fy * ((1 - fx) * paper[below * nx + i] + fx * paper[below * nx + right]);
      out[y * w + x] = Math.round(255 * Math.min(1, lum[y * w + x] / p));
    }
  }
  return out;
}

/** How far below white the paper itself reaches, 0-1: little on a screenshot, more on a scan. */
function grain(lum: Uint8Array): number {
  const count = new Uint32Array(256);
  for (const v of lum) count[v]++;
  let v = 0;
  for (let seen = count[0]; seen < 0.3 * lum.length; seen += count[++v]);
  return Math.min(0.08, Math.max(0.02, 3 * (1 - v / 255)));
}

/** Slope of the page's long lines: the one at which rows of pixels differ most in ink. */
function skew(lum: Uint8Array, w: number, h: number): number {
  const xs: number[] = [];
  const ys: number[] = [];
  const step = Math.max(1, Math.round(w / 600));
  const ink = 255 * (1 - grain(lum));
  for (let x = 0; x < w; x += step) for (let y = 0; y < h; y++) if (lum[y * w + x] < ink) xs.push(x - w / 2), ys.push(y);
  const contrast = (slope: number) => {
    const rows = new Float64Array(h);
    for (let i = 0; i < xs.length; i++) {
      const y = Math.round(ys[i] - slope * xs[i]);
      if (y >= 0 && y < h) rows[y]++;
    }
    let sum = 0;
    for (let y = 1; y < h; y++) sum += (rows[y] - rows[y - 1]) ** 2;
    return sum;
  };
  let best = 0;
  let reach = Math.tan((MAX_TURN * Math.PI) / 180);
  for (let fine = 1 / w; reach > fine / 2; reach /= 8) {
    // Wide steps can miss the peak, which is as narrow as a string is thin: look at enough of them.
    const n = reach > 0.01 ? Math.ceil(reach / (1.5 * fine)) : 10;
    const tries = Array.from({ length: 2 * n + 1 }, (_, k) => best + ((k - n) / n) * reach);
    best = tries.map((s) => [contrast(s), s]).reduce((a, b) => (b[0] > a[0] ? b : a))[1];
  }
  return best;
}

function turn(lum: Uint8Array, w: number, h: number, slope: number): Uint8Array {
  if (Math.abs(slope) * w < 1) return lum;
  const a = Math.atan(slope);
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const at = (x: number, y: number) => (x >= 0 && y >= 0 && x < w && y < h ? lum[y * w + x] : 255);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const dx = x - w / 2;
      const dy = y - h / 2;
      const sx = w / 2 + cos * dx - sin * dy;
      const sy = h / 2 + sin * dx + cos * dy;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const fx = sx - x0;
      const fy = sy - y0;
      out[y * w + x] = Math.round((1 - fy) * ((1 - fx) * at(x0, y0) + fx * at(x0 + 1, y0)) + fy * ((1 - fx) * at(x0, y0 + 1) + fx * at(x0 + 1, y0 + 1)));
    }
  return out;
}

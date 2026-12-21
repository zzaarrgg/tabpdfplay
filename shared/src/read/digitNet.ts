/**
 * A small convolutional network that reads one fret digit from the pixels around it. Trained by
 * scripts/train-image-digits.py on scanned magazine tab and drawn digits, made worse at random, so
 * it also reads low-resolution and scanned images, where the template classifier fails.
 */
import { DIGIT_WEIGHTS } from './digitWeights.ts';

/** '/' is a slide, an arc, a letter or anything else that is no fret. */
export const DIGIT_CLASSES = '0123456789x/';

const SIDE = 40; // the network sees SIDE x SIDE pixels
const SPACING = 32; // at this many pixels between strings

export interface DigitGuess {
  glyph: string;
  /** 0-1 */
  sure: number;
  /** Probability of each class. */
  p: number[];
}

const weights = DIGIT_WEIGHTS.map(([scale, text]) => {
  const bytes = atob(text);
  return Float32Array.from({ length: bytes.length }, (_, i) => ((bytes.charCodeAt(i) << 24) >> 24) * scale);
});

/** Read the glyph centred on (x, y) in a luminance image with `sp` pixels between strings. */
export function readDigit(lum: Uint8Array, w: number, h: number, x: number, y: number, sp: number): DigitGuess {
  let v = stretch(digitView(lum, w, h, x, y, sp));
  let side = SIDE;
  let depth = 1;
  let k = 0;
  for (; weights[k].length !== DENSE_IN * DENSE_OUT; k += 2) {
    const out = weights[k + 1].length;
    v = pool(conv(v, side, depth, weights[k], weights[k + 1]), side, out);
    side >>= 1;
    depth = out;
  }
  v = dense(v, weights[k], weights[k + 1]).map((a) => Math.max(0, a));
  v = dense(v, weights[k + 2], weights[k + 3]);
  const top = Math.max(...v);
  const e = Array.from(v, (a) => Math.exp(a - top));
  const sum = e.reduce((a, b) => a + b);
  const p = e.map((a) => a / sum);
  const best = p.indexOf(Math.max(...p));
  return { glyph: DIGIT_CLASSES[best], sure: p[best], p };
}

const DENSE_OUT = weights[weights.length - 3].length;
const DENSE_IN = weights[weights.length - 4].length / DENSE_OUT;

/** The square around (x, y), scaled to SPACING px between strings; white beyond the image. */
function digitView(lum: Uint8Array, w: number, h: number, x: number, y: number, sp: number): Float32Array {
  const out = new Float32Array(SIDE * SIDE);
  const step = sp / SPACING;
  const n = Math.max(1, Math.round(step)); // samples a side for each pixel, when shrinking
  const at = (px: number, py: number) => (px >= 0 && py >= 0 && px < w && py < h ? lum[py * w + px] : 255);
  for (let j = 0; j < SIDE; j++)
    for (let i = 0; i < SIDE; i++) {
      let sum = 0;
      for (let b = 0; b < n; b++)
        for (let a = 0; a < n; a++) {
          const sx = x + (i - SIDE / 2 + (a + 0.5) / n) * step;
          const sy = y + (j - SIDE / 2 + (b + 0.5) / n) * step;
          const x0 = Math.floor(sx);
          const y0 = Math.floor(sy);
          const fx = sx - x0;
          const fy = sy - y0;
          sum += (1 - fy) * ((1 - fx) * at(x0, y0) + fx * at(x0 + 1, y0)) + fy * ((1 - fx) * at(x0, y0 + 1) + fx * at(x0 + 1, y0 + 1));
        }
      out[j * SIDE + i] = sum / (n * n);
    }
  return out;
}

/** Paper to 0 and ink to 1, whatever their shades. Must match stretch() in the training script. */
function stretch(v: Float32Array): Float32Array {
  const s = Float32Array.from(v).sort();
  const lo = s[32];
  const hi = s[1440];
  return v.map((a) => Math.min(1.2, Math.max(0, (hi - a) / Math.max(hi - lo, 40))));
}

/** 3x3 convolution with a border of zeros, then ReLU. Planes one after the other. */
function conv(v: Float32Array, side: number, depth: number, w: Float32Array, bias: Float32Array): Float32Array {
  const out = new Float32Array(bias.length * side * side);
  for (let o = 0; o < bias.length; o++) {
    const plane = out.subarray(o * side * side, (o + 1) * side * side).fill(bias[o]);
    for (let d = 0; d < depth; d++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const k = w[(o * depth + d) * 9 + (dy + 1) * 3 + dx + 1];
          const x0 = Math.max(0, -dx);
          const x1 = Math.min(side, side - dx);
          for (let y = Math.max(0, -dy); y < Math.min(side, side - dy); y++) {
            const row = y * side;
            const from = (d * side + y + dy) * side + dx;
            for (let x = x0; x < x1; x++) plane[row + x] += k * v[from + x];
          }
        }
    for (let i = 0; i < plane.length; i++) if (plane[i] < 0) plane[i] = 0;
  }
  return out;
}

function pool(v: Float32Array, side: number, depth: number): Float32Array {
  const half = side >> 1;
  const out = new Float32Array(depth * half * half);
  for (let d = 0; d < depth; d++)
    for (let y = 0; y < half; y++)
      for (let x = 0; x < half; x++) {
        const p = (d * side + 2 * y) * side + 2 * x;
        out[(d * half + y) * half + x] = Math.max(v[p], v[p + 1], v[p + side], v[p + side + 1]);
      }
  return out;
}

function dense(v: Float32Array, w: Float32Array, bias: Float32Array): Float32Array {
  return bias.map((b, o) => {
    let sum = b;
    for (let i = 0; i < v.length; i++) sum += w[o * v.length + i] * v[i];
    return sum;
  });
}

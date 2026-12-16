import type { Bar, Beat } from './model.ts';

/** Length of a beat in whole notes (a quarter is 0.25). A grace note takes no time. */
export function beatLength(b: Pick<Beat, 'duration' | 'dots' | 'tuplet' | 'grace'>): number {
  if (b.grace) return 0;
  let len = 1 / b.duration;
  len *= 2 - 1 / 2 ** b.dots; // . = 1.5x, .. = 1.75x
  if (b.tuplet) len *= b.tuplet.inSpaceOf / b.tuplet.n;
  return len;
}

export function barLength(bar: Bar): number {
  return bar.beats.reduce((sum, b) => sum + beatLength(b), 0);
}

const EPS = 1e-6;

/** Human-readable fraction for messages, e.g. 0.875 -> "7/8". */
export function fraction(x: number): string {
  for (const den of [1, 2, 4, 8, 16, 32, 64, 3, 6, 12, 24, 48, 96]) {
    const num = x * den;
    if (Math.abs(num - Math.round(num)) < EPS) return `${Math.round(num)}/${den}`;
  }
  return x.toFixed(3);
}

/**
 * Check that each bar's rhythm fills its time signature. `initial` is the time signature
 * in effect before the first bar (null = unknown, so bars before the first printed time
 * signature are skipped). Returns one message per bad bar, keyed by bar index.
 */
export function checkBarLengths(
  bars: Bar[],
  initial: [number, number] | null,
): Map<number, string> {
  const problems = new Map<number, string>();
  let ts = initial;
  bars.forEach((bar, i) => {
    ts = bar.timeSignature ?? ts;
    if (!ts) return;
    const expected = ts[0] / ts[1];
    const actual = barLength(bar);
    if (Math.abs(actual - expected) > EPS) {
      problems.set(
        i,
        `bar ${bar.number ?? i + 1}: beats add up to ${fraction(actual)} but the time signature is ${ts[0]}/${ts[1]}`,
      );
    }
  });
  return problems;
}

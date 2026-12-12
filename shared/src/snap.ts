/**
 * Correct notes that Claude put on the wrong string, using the image itself.
 *
 * Fret numbers are black digits sitting on light-grey string lines, so for each string we
 * can find where digits are printed along it. A parsed note with no digit on its own string
 * at its beat's x position, but a digit on the string directly above or below, is moved
 * there. A tied note with no printed digit (drawn only as a stem) is instead moved to the
 * string of the note it continues: the same fret in the previous beat.
 */
import type { Pixels, StaffSystem } from './layout.ts';
import type { Note, ParsedSystem } from './model.ts';

interface Cluster {
  a: number;
  b: number;
}

export function snapStrings(
  parsed: ParsedSystem,
  img: Pixels,
  layout: StaffSystem,
): { system: ParsedSystem; fixes: string[] } {
  const fixes: string[] = [];
  if (parsed.bars.length !== layout.bars.length) return { system: parsed, fixes };

  const digits = layout.lines.map((y) => digitClusters(img, layout, y));
  let prevNotes: Note[] = [];

  const bars = parsed.bars.map((bar, bi) => {
    const { x0, x1 } = layout.bars[bi];
    const xs = bar.beats.map((b) => x0 + b.x * (x1 - x0));

    const beats = bar.beats.map((beat, j) => {
      // How far a digit may be from the beat's estimated x: half the gap to the nearest
      // neighbouring beat, within sensible bounds relative to the string spacing.
      const gaps = [xs[j] - xs[j - 1], xs[j + 1] - xs[j]].filter((g) => g > 0);
      const gap = gaps.length ? Math.min(...gaps) : layout.spacing * 3;
      const tol = Math.min(layout.spacing * 0.9, Math.max(layout.spacing * 0.3, gap * 0.45));
      const printedOn = (s: number) =>
        s >= 1 && s <= 6 && digits[s - 1].some((c) => Math.max(0, c.a - xs[j], xs[j] - c.b) <= tol);

      const where = `bar ${bar.number ?? bi + 1}, beat ${j + 1}`;
      const used = new Set(beat.notes.filter((n) => printedOn(n.string)).map((n) => n.string));
      const move = (n: Note, to: number, why: string): Note => {
        used.add(to);
        fixes.push(`${where}: fret ${n.dead ? 'x' : n.fret} moved from string ${n.string} to ${to}${why}`);
        return { ...n, string: to };
      };

      const notes = beat.notes.map((n) => {
        if (used.has(n.string)) return n;
        // A digit printed on the neighbouring string instead.
        const options = [n.string - 1, n.string + 1].filter((s) => printedOn(s) && !used.has(s));
        if (options.length === 1) return move(n, options[0], '');
        // A tie with no digit anywhere nearby: follow the note it continues.
        if (n.tie && options.length === 0) {
          const from = prevNotes.find((p) => p.fret === n.fret && !p.dead);
          if (from && from.string !== n.string && !used.has(from.string) && !prevNotes.some((p) => p.string === n.string && p.fret === n.fret)) {
            return move(n, from.string, ' to follow the note it is tied to');
          }
        }
        return n;
      });
      notes.sort((p, q) => p.string - q.string);
      prevNotes = notes;
      return { ...beat, notes };
    });
    return { ...bar, beats };
  });

  return { system: { bars }, fixes };
}

/** Horizontal extents of printed digits along one string line. */
function digitClusters(img: Pixels, layout: StaffSystem, lineY: number): Cluster[] {
  const { width, data } = img;
  const sp = layout.spacing;
  const y0 = Math.max(0, Math.round(lineY - sp * 0.42));
  const y1 = Math.min(img.height - 1, Math.round(lineY + sp * 0.42));
  const minInk = Math.max(2, Math.round(sp * 0.2));
  const maxGap = Math.max(2, Math.round(sp * 0.3));
  const edge = sp * 0.3; // ignore bar lines, which can be dark
  const reach = Math.max(2, Math.round(sp * 0.2));

  // Digits are near-black; staff lines are light grey and coloured marks are skipped.
  const dark = (x: number, y: number) => {
    if (y < 0 || y >= img.height) return false;
    const i = (y * width + x) * 4;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    return (r + g + b) / 3 < 140 && Math.max(r, g, b) - Math.min(r, g, b) < 80;
  };
  const nearBarLine = (x: number) => layout.bars.some((b) => Math.abs(x - b.x0) < edge || Math.abs(x - b.x1) < edge);

  const inked: boolean[] = [];
  // Fret digits fit inside the band. A column whose ink carries on beyond it belongs to
  // something taller: an arrow shaft, a time signature, the TAB clef.
  const outside: boolean[] = [];
  for (let x = 0; x < width; x++) {
    if (x < layout.staffLeft || x > layout.staffRight || nearBarLine(x)) {
      inked.push(false);
      outside.push(false);
      continue;
    }
    let n = 0;
    for (let y = y0; y <= y1; y++) if (dark(x, y)) n++;
    inked.push(n >= minInk);
    let beyond = false;
    for (let d = 1; d <= reach; d++) beyond ||= dark(x, y0 - d) || dark(x, y1 + d);
    outside.push(beyond);
  }

  const clusters: Cluster[] = [];
  for (let x = 0; x < width; x++) {
    if (!inked[x]) continue;
    const last = clusters[clusters.length - 1];
    if (last && x - last.b <= maxGap + 1) last.b = x;
    else clusters.push({ a: x, b: x });
  }
  // Keep glyphs that mostly stay inside the band. A few columns may touch something just
  // outside it, such as the end of a tie arc above a digit.
  return clusters.filter((c) => {
    let n = 0;
    for (let x = c.a; x <= c.b; x++) if (outside[x]) n++;
    return n / (c.b - c.a + 1) <= 0.5;
  });
}

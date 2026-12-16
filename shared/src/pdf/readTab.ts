/**
 * Reads tab straight from a born-digital PDF's drawing: fret numbers are text with exact
 * positions, staff lines, bar lines, stems and beams are vector paths. No model and no
 * Claude call. Tuned on TuxGuitar exports (a notation staff above each tab staff, rhythm
 * only on the notation staff); any PDF with fret numbers as text and drawn staff lines
 * gets at least the frets.
 *
 * All coordinates are page points, y down (see extract.ts).
 */
import type { Bar, Beat, Duration, Note, ParsedSystem } from '../model.ts';
import type { PdfPagePrimitives, PdfSegment, PdfShape, PdfText } from './extract.ts';

export interface PdfStaff {
  lines: number[];
  gap: number;
  x0: number;
  x1: number;
}

export interface PdfTabSystem {
  /** Index of the page in the input. */
  page: number;
  /** String lines of the tab staff, top first. */
  lines: number[];
  spacing: number;
  staffLeft: number;
  staffRight: number;
  /** Notation staff above the tab, if any. */
  notation: PdfStaff | null;
  /** Box around notation + tab staff. */
  bbox: { x: number; y: number; w: number; h: number };
  bars: { x0: number; x1: number }[];
  /** Time signature glyphs found at the start of each bar. */
  timeSignatures: (TimeSigRead | null)[];
  system: ParsedSystem;
  /** Problems found while reading, e.g. a column whose rhythm could not be read. */
  problems: string[];
}

export interface PdfTabTrack {
  /** Track name printed under the title, e.g. "Lead", if found. */
  name: string | null;
  /** Number of tab strings (4 for bass). */
  strings: number;
  systems: PdfTabSystem[];
}

const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;

// ---------------------------------------------------------------------------
// Staves and bar lines

interface HLine {
  y: number;
  x0: number;
  x1: number;
}

function horizontalLines(segs: PdfSegment[]): HLine[] {
  const raw = segs
    .filter((s) => Math.abs(s.y0 - s.y1) < 0.3 && Math.abs(s.x1 - s.x0) > 4)
    .map((s) => ({ y: (s.y0 + s.y1) / 2, x0: Math.min(s.x0, s.x1), x1: Math.max(s.x0, s.x1) }))
    .sort((a, b) => a.y - b.y || a.x0 - b.x0);
  // Merge collinear pieces (lines are drawn bar by bar).
  const out: HLine[] = [];
  for (const l of raw) {
    const m = out.find((o) => near(o.y, l.y, 0.3) && l.x0 <= o.x1 + 2 && l.x1 >= o.x0 - 2);
    if (m) {
      m.x0 = Math.min(m.x0, l.x0);
      m.x1 = Math.max(m.x1, l.x1);
    } else out.push({ ...l });
  }
  return out.filter((l) => l.x1 - l.x0 > 60);
}

export function findStaves(segs: PdfSegment[]): PdfStaff[] {
  const lines = horizontalLines(segs);
  const groups = new Map<string, HLine[]>();
  for (const l of lines) {
    const key = `${Math.round(l.x0)}:${Math.round(l.x1)}`;
    groups.set(key, [...(groups.get(key) ?? []), l]);
  }
  const staves: PdfStaff[] = [];
  for (const g of groups.values()) {
    g.sort((a, b) => a.y - b.y);
    let run: HLine[] = [];
    const close = () => {
      if (run.length >= 4) {
        const gap = (run.at(-1)!.y - run[0].y) / (run.length - 1);
        staves.push({ lines: run.map((l) => l.y), gap, x0: run[0].x0, x1: run[0].x1 });
      }
      run = [];
    };
    for (const l of g) {
      if (run.length === 0) run = [l];
      else {
        const gap = l.y - run.at(-1)!.y;
        const prevGap = run.length >= 2 ? run.at(-1)!.y - run.at(-2)!.y : gap;
        if (gap > 3 && gap < 16 && near(gap, prevGap, 0.4)) run.push(l);
        else {
          close();
          run = [l];
        }
      }
    }
    close();
  }
  // Runs of ledger lines above or below a staff look like short staves: drop them.
  const kept = staves.filter(
    (st) =>
      !staves.some(
        (o) =>
          o !== st &&
          o.x1 - o.x0 > st.x1 - st.x0 + 10 &&
          o.x0 <= st.x0 + 1 &&
          o.x1 >= st.x1 - 1 &&
          Math.max(o.lines[0] - st.lines.at(-1)!, st.lines[0] - o.lines.at(-1)!) < o.gap * 8,
      ),
  );
  return kept.sort((a, b) => a.lines[0] - b.lines[0] || a.x0 - b.x0);
}

function verticalLines(segs: PdfSegment[]): { x: number; y0: number; y1: number }[] {
  return segs
    .filter((s) => Math.abs(s.x0 - s.x1) < 0.3 && Math.abs(s.y1 - s.y0) > 3)
    .map((s) => ({ x: (s.x0 + s.x1) / 2, y0: Math.min(s.y0, s.y1), y1: Math.max(s.y0, s.y1) }));
}

// ---------------------------------------------------------------------------
// Fret numbers

interface TabNote {
  x: number; // centre
  x0: number;
  x1: number;
  string: number;
  fret: number;
  dead: boolean;
}

const TOKEN_RE = /^(\d{1,2}|[Xx]|\(\d{1,2}\))$/;

/** Split text runs into single fret numbers with positions. */
function tabTokens(texts: PdfText[], shapes: PdfShape[]): { str: string; x0: number; x1: number; y: number; size: number }[] {
  const out: { str: string; x0: number; x1: number; y: number; size: number }[] = [];
  for (const t of texts) {
    const parts = [...t.str.matchAll(/\S+/g)];
    if (!parts.length || !parts.every((p) => TOKEN_RE.test(p[0]))) continue;
    // TuxGuitar paints a white box behind each number: use those for exact positions.
    const boxes = shapes
      .filter(
        (s) =>
          s.fill &&
          !s.curved &&
          near(s.y1, t.y, 0.6) &&
          near(s.y1 - s.y0, t.size * 0.69, 1) &&
          s.x0 >= t.x - 1 &&
          s.x1 <= t.x + t.w + 1,
      )
      .sort((a, b) => a.x0 - b.x0);
    const cw = t.w / Math.max(1, t.str.length);
    parts.forEach((p, k) => {
      let x0 = t.x + (p.index ?? 0) * cw;
      let x1 = x0 + p[0].length * cw;
      if (boxes.length === parts.length) {
        x0 = boxes[k].x0;
        x1 = boxes[k].x1;
      }
      out.push({ str: p[0], x0, x1, y: t.y, size: t.size });
    });
  }
  return out;
}

function readTabNotes(staff: PdfStaff, texts: PdfText[], shapes: PdfShape[]): TabNote[] {
  const band = texts.filter(
    (t) => t.y > staff.lines[0] - staff.gap && t.y < staff.lines.at(-1)! + staff.gap * 1.5 && t.x > staff.x0 - 2 && t.x < staff.x1,
  );
  const notes: TabNote[] = [];
  for (const tok of tabTokens(band, shapes)) {
    const mid = tok.y - tok.size * 0.345;
    const s = staff.lines.findIndex((y) => near(y, mid, staff.gap * 0.3));
    if (s < 0) continue;
    const dead = /^[Xx]$/.test(tok.str);
    const fret = dead ? 0 : Number(tok.str.replace(/[()]/g, ''));
    notes.push({ x: (tok.x0 + tok.x1) / 2, x0: tok.x0, x1: tok.x1, string: s + 1, fret, dead });
  }
  return notes.sort((a, b) => a.x - b.x || a.string - b.string);
}

// ---------------------------------------------------------------------------
// Rhythm from the notation staff

interface Head {
  x0: number;
  x1: number;
  y: number;
  hollow: boolean;
}
interface Stem {
  x: number;
  y0: number;
  y1: number;
}
interface Column {
  x: number;
  heads: Head[];
  stem: Stem | null;
  /** Rest glyph, if this column is a rest. */
  rest: PdfShape | null;
  duration: Duration | null;
  dots: number;
  tuplet: { n: number; inSpaceOf: number } | null;
  /** A small head whose stem has a stroke through it. */
  grace?: boolean;
}

const isHead = (s: PdfShape) => s.curved && s.x1 - s.x0 >= 6 && s.x1 - s.x0 <= 11 && s.y1 - s.y0 >= 4 && s.y1 - s.y0 <= 8;
/** Head of a grace note, about 3/4 the size of the others. */
const isSmallHead = (s: PdfShape) => s.fill && s.curved && s.x1 - s.x0 >= 3.5 && s.x1 - s.x0 < 6 && s.y1 - s.y0 >= 2.5 && s.y1 - s.y0 < 4;
const isStemShape = (s: PdfShape, gap: number) => s.fill && !s.curved && s.x1 - s.x0 <= 1.3 && s.y1 - s.y0 >= gap * 1.5;
const isBeam = (s: PdfShape) => s.fill && !s.curved && s.points.length >= 8 && s.x1 - s.x0 > 2.5;

/** y range covered by a straight-edged polygon at x, or null. */
function sliceAt(s: PdfShape, x: number): [number, number] | null {
  const p = s.points;
  let lo = Infinity;
  let hi = -Infinity;
  for (let k = 0; k + 3 < p.length; k += 2) {
    const [ax, ay, bx, by] = [p[k], p[k + 1], p[k + 2], p[k + 3]];
    if (x < Math.min(ax, bx) - 0.6 || x > Math.max(ax, bx) + 0.6) continue;
    const y = Math.abs(bx - ax) < 1e-6 ? null : ay + ((Math.min(Math.max(x, Math.min(ax, bx)), Math.max(ax, bx)) - ax) * (by - ay)) / (bx - ax);
    for (const v of y === null ? [ay, by] : [y]) {
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
  }
  return lo <= hi ? [lo, hi] : null;
}

const TUPLET_SPACE: Record<number, number> = { 3: 2, 5: 4, 6: 4, 7: 4, 9: 8, 10: 8, 11: 8, 12: 8, 13: 8 };

function readColumns(
  n: PdfStaff,
  x0: number,
  x1: number,
  shapes: PdfShape[],
  segs: PdfSegment[],
  texts: PdfText[],
  tempoHeads: Set<PdfShape>,
  /** Top line of the tab staff below: the notation zone ends above it. */
  tabTop: number,
  /** First bar of a line: it starts with a clef. */
  firstBar: boolean,
): { cols: Column[]; timeSignature: TimeSigRead | null } {
  let timeSignature: TimeSigRead | null = null;
  const top = n.lines[0];
  const bottom = n.lines.at(-1)!;
  const zoneTop = top - n.gap * 7;
  const zoneBottom = Math.min(bottom + n.gap * 7, tabTop - n.gap * 0.5);
  const inZone = (s: { x0: number; x1: number; y0: number; y1: number }) =>
    s.x0 >= x0 - 0.5 && s.x1 <= x1 + 2 && s.y0 >= zoneTop && s.y1 <= zoneBottom;
  const local = shapes.filter(inZone);

  // Heads (an outline with a hole inside is a hollow head).
  const curvedFills = local.filter((s) => s.fill && s.curved);
  const inner = new Set(
    curvedFills.filter((s) =>
      curvedFills.some((o) => o !== s && o.x0 <= s.x0 + 0.2 && o.x1 >= s.x1 - 0.2 && o.y0 <= s.y0 + 0.2 && o.y1 >= s.y1 - 0.2 && isHead(o)),
    ),
  );
  const heads: Head[] = local
    .filter((s) => isHead(s) && !inner.has(s) && !tempoHeads.has(s))
    .map((s) => ({
      x0: s.x0,
      x1: s.x1,
      y: (s.y0 + s.y1) / 2,
      // Half and whole notes: an outline, or a filled ring.
      hollow: !s.fill || [...inner].some((i) => i.x0 >= s.x0 && i.x1 <= s.x1 && i.y0 >= s.y0 && i.y1 <= s.y1),
    }));

  // Dead notes have an x for a head: two short crossing lines.
  const diag = segs.filter((l) => {
    const dx = Math.abs(l.x1 - l.x0);
    const dy = Math.abs(l.y1 - l.y0);
    return dx > 3 && dx < 9 && near(dx, dy, 1.5) && Math.min(l.x0, l.x1) >= x0 && Math.max(l.x0, l.x1) <= x1 && Math.min(l.y0, l.y1) >= zoneTop && Math.max(l.y0, l.y1) <= zoneBottom;
  });
  for (let i = 0; i < diag.length; i++) {
    const a = diag[i];
    const b = diag.find((o, j) => j > i && near(Math.min(o.x0, o.x1), Math.min(a.x0, a.x1), 0.5) && near(Math.min(o.y0, o.y1), Math.min(a.y0, a.y1), 0.5) && Math.sign((o.x1 - o.x0) * (o.y1 - o.y0)) !== Math.sign((a.x1 - a.x0) * (a.y1 - a.y0)));
    if (b) heads.push({ x0: Math.min(a.x0, a.x1), x1: Math.max(a.x0, a.x1), y: (a.y0 + a.y1) / 2, hollow: false });
  }

  const stems: Stem[] = [
    ...local.filter((s) => isStemShape(s, n.gap)).map((s) => ({ x: (s.x0 + s.x1) / 2, y0: s.y0, y1: s.y1 })),
    ...segs
      .filter((s) => Math.abs(s.x0 - s.x1) < 0.3 && Math.abs(s.y1 - s.y0) >= n.gap * 1.5)
      .map((s) => ({ x: s.x0, y0: Math.min(s.y0, s.y1), y1: Math.max(s.y0, s.y1) }))
      .filter((s) => s.x > x0 + 1 && s.x < x1 - 1 && s.y0 >= zoneTop && s.y1 <= zoneBottom && !(near(s.y0, top, 0.5) && near(s.y1, bottom, 0.5))),
  ];
  // Some exporters paint the same shape twice: count each beam once.
  const beams = dedupe(local.filter(isBeam));

  // Grace notes: a small head on a stem with a slanted stroke through it.
  const graces: Column[] = [];
  for (const s of local.filter(isSmallHead)) {
    const y = (s.y0 + s.y1) / 2;
    const k = stems.findIndex((st) => st.x >= s.x0 - 1.2 && st.x <= s.x1 + 1.2 && (near(st.y0, y, 2) || near(st.y1, y, 2)));
    if (k < 0) continue;
    const st = stems[k];
    const struck = diag.some((l) => Math.min(l.x0, l.x1) < st.x - 1 && Math.max(l.x0, l.x1) > st.x + 1 && (l.y0 + l.y1) / 2 > st.y0 && (l.y0 + l.y1) / 2 < st.y1);
    if (!struck) continue;
    stems.splice(k, 1);
    graces.push({ x: st.x, heads: [{ x0: s.x0, x1: s.x1, y, hollow: false }], stem: st, rest: null, duration: 8, dots: 0, tuplet: null, grace: true });
  }

  // Group heads by stem.
  const cols: Column[] = [];
  const used = new Set<Head>();
  for (const st of stems) {
    const hs = heads.filter((h) => !used.has(h) && st.x >= h.x0 - 1.2 && st.x <= h.x1 + 1.2 && h.y >= st.y0 - 4.5 && h.y <= st.y1 + 4.5);
    if (!hs.length) continue;
    hs.forEach((h) => used.add(h));
    cols.push({ x: st.x, heads: hs, stem: st, rest: null, duration: null, dots: 0, tuplet: null });
  }
  for (const h of heads) {
    if (used.has(h)) continue;
    const c = cols.find((c) => !c.stem && near((h.x0 + h.x1) / 2, c.x, 3));
    if (c) c.heads.push(h);
    else cols.push({ x: (h.x0 + h.x1) / 2, heads: [h], stem: null, rest: null, duration: null, dots: 0, tuplet: null });
  }
  // A head whose own stem is shared with a neighbour (chords with seconds) may have made two
  // columns at nearly the same x: merge them.
  cols.sort((a, b) => a.x - b.x);
  for (let i = cols.length - 1; i > 0; i--) {
    if (near(cols[i].x, cols[i - 1].x, 1.5)) {
      cols[i - 1].heads.push(...cols[i].heads);
      cols[i - 1].stem ??= cols[i].stem;
      cols.splice(i, 1);
    }
  }

  // Durations from beams and flags.
  for (const c of cols) {
    const hollow = c.heads.some((h) => h.hollow);
    if (!c.stem) {
      c.duration = hollow ? 1 : 4;
      continue;
    }
    if (hollow) {
      c.duration = 2;
      continue;
    }
    const st = c.stem;
    const headMid = c.heads.reduce((s, h) => s + h.y, 0) / c.heads.length;
    const down = st.y1 - headMid > headMid - st.y0;
    const end = down ? st.y1 : st.y0;
    const reach = n.gap * 4;
    // Beams may be drawn in pieces between stems, so count distinct levels at this stem.
    const levels: number[] = [];
    for (const b of beams) {
      const sl = sliceAt(b, st.x);
      if (!sl) continue;
      const mid = (sl[0] + sl[1]) / 2;
      if (down ? mid <= end + 1 && mid >= end - reach : mid >= end - 1 && mid <= end + reach) {
        if (!levels.some((l) => near(l, mid, 1.5))) levels.push(mid);
      }
    }
    const beamCount = levels.length;
    let flags = 0;
    if (!beamCount) {
      flags = local.filter(
        (s) =>
          s.fill &&
          s.curved &&
          !isHead(s) &&
          s.x0 >= st.x - 1 &&
          s.x0 <= st.x + 1.5 &&
          (down ? s.y1 >= end - 2 && s.y1 <= end + 3 : s.y0 >= end - 3 && s.y0 <= end + 2),
      ).length;
      // Some fonts draw all flags as one glyph: count by its height instead.
      const flag = local.find((s) => s.fill && s.curved && !isHead(s) && s.x0 >= st.x - 1 && s.x0 <= st.x + 1.5 && (down ? s.y1 >= end - 2 && s.y1 <= end + 3 : s.y0 >= end - 3 && s.y0 <= end + 2));
      if (flag && flags === 1) {
        const h = flag.y1 - flag.y0;
        flags = h > n.gap * 4.2 ? 4 : h > n.gap * 3.4 ? 3 : h > n.gap * 2.6 ? 2 : 1;
      }
    }
    const k = beamCount + flags;
    c.duration = Math.min(64, 4 * 2 ** k) as Duration;
  }

  // Dots: small round shapes right of the heads.
  const dots = local.filter((s) => s.fill && s.curved && s.x1 - s.x0 < 3 && s.y1 - s.y0 < 3 && s.y0 > top - n.gap * 6);
  for (const c of cols) {
    const right = Math.max(...c.heads.map((h) => h.x1));
    const ys = c.heads.map((h) => h.y);
    const mine = dots.filter((d) => d.x0 > right && d.x0 < right + 7 && ys.some((y) => near((d.y0 + d.y1) / 2, y, n.gap)));
    const xs = [...new Set(mine.map((d) => Math.round(d.x0)))].sort((a, b) => a - b);
    c.dots = Math.min(2, xs.length);
  }
  cols.push(...graces);

  // Rests: remaining glyphs inside the staff away from any column.
  const claimed = (s: PdfShape) =>
    cols.some((c) => s.x1 > Math.min(...c.heads.map((h) => h.x0)) - 12 && s.x0 < Math.max(...c.heads.map((h) => h.x1)) + 1.5) ||
    // A beam touches a stem; a whole or half rest is a similar small block that doesn't.
    (beams.includes(s) && stems.some((st) => st.x >= s.x0 - 1 && st.x <= s.x1 + 1)) ||
    dots.includes(s);
  const restShapes = local.filter((s) => s.fill && s.y0 >= top - n.gap * 1.5 && s.y1 <= bottom + n.gap * 1.5 && s.x0 > x0 + 1 && !claimed(s));
  const glyphs = mergeGlyphs(restShapes);
  // Time signatures: digits stacked, numerator in the upper half of the staff and
  // denominator in the lower half.
  const half = (bottom - top) / 2;
  const digitGlyph = (g: PdfShape) => g.y1 - g.y0 > half * 0.75 && g.y1 - g.y0 < half * 1.25;
  const upper = glyphs.filter((g) => digitGlyph(g) && near(g.y0, top, 1.5)).sort((a, b) => a.x0 - b.x0);
  const lower = glyphs.filter((g) => digitGlyph(g) && near(g.y1, bottom, 1.5)).sort((a, b) => a.x0 - b.x0);
  const timeSig = new Set<PdfShape>();
  if (upper.length && lower.length && upper[0].x0 < lower.at(-1)!.x1 && lower[0].x0 < upper.at(-1)!.x1) {
    upper.forEach((g) => timeSig.add(g));
    lower.forEach((g) => timeSig.add(g));
    const read = (gs: typeof glyphs) => {
      const ds = gs.map((g) => {
        const d = DIGIT_GLYPHS[glyphKey(g.parts)];
        if (d !== 6 && d !== 9) return d;
        // 6 and 9 are the same outline turned over: the loop is low in a 6.
        const loop = g.members.reduce((a, b) => (b.segs < a.segs ? b : a));
        return (loop.y0 + loop.y1) / 2 > (g.y0 + g.y1) / 2 ? 6 : 9;
      });
      return ds.every((d) => d !== undefined) ? Number(ds.join('')) : null;
    };
    const num = read(upper);
    const den = read(lower);
    timeSignature = { num, den, keys: [upper.map((g) => glyphKey(g.parts)), lower.map((g) => glyphKey(g.parts))] };
  }
  for (const r of glyphs) {
    const w = r.x1 - r.x0;
    const h = r.y1 - r.y0;
    // Clefs fill most of the staff height and come first on a line.
    if (h > (bottom - top) * 0.9 || timeSig.has(r) || (firstBar && r.x0 < x0 + 8)) continue;
    let duration: Duration;
    // Sizes in staff spaces, measured on TuxGuitar exports: whole and half rests are
    // blocks hanging from / sitting on a line; quarter 0.7 x 1.9, eighth 0.7 x 1.2,
    // 16th 0.9 x 1.9, 32nd 1.0 x 2.5, 64th 1.1 x 3.2.
    const hg = h / n.gap;
    const wg = w / n.gap;
    if (!r.curved && hg < 0.8) duration = near(r.y0, n.lines[1], 0.8) ? 1 : 2;
    else if (hg <= 1.5) duration = 8;
    else if (hg <= 2.2) duration = wg < 0.8 ? 4 : 16;
    else if (hg <= 2.8) duration = 32;
    else duration = 64;
    const restDots = dots.filter((d) => d.x0 > r.x1 && d.x0 < r.x1 + 6).length;
    cols.push({ x: (r.x0 + r.x1) / 2, heads: [], stem: null, rest: r, duration, dots: Math.min(2, restDots), tuplet: null });
  }
  cols.sort((a, b) => a.x - b.x);

  // Tuplets: a number with a bracket over a group.
  for (const t of texts) {
    if (!/^\d{1,2}$/.test(t.str.trim()) || t.x < x0 || t.x > x1) continue;
    // Above the staff, or just below it (never down at the tab staff).
    if (!((t.y < top - 2 && t.y > zoneTop) || (t.y > bottom + n.gap && t.y < Math.min(bottom + n.gap * 4.5, tabTop - n.gap)))) continue;
    const num = Number(t.str.trim());
    if (!TUPLET_SPACE[num]) continue;
    const yb = t.y - t.size * 0.35;
    const hs = segs.filter((s) => Math.abs(s.y0 - s.y1) < 0.3 && near(s.y0, yb, 2.5));
    const left = hs.filter((s) => near(Math.max(s.x0, s.x1), t.x - 1, 2)).map((s) => Math.min(s.x0, s.x1));
    const right = hs.filter((s) => near(Math.min(s.x0, s.x1), t.x + t.w + 1, 2)).map((s) => Math.max(s.x0, s.x1));
    if (!left.length && !right.length) continue;
    const a = left.length ? Math.min(...left) : t.x - 8;
    const b = right.length ? Math.max(...right) : t.x + t.w + 8;
    for (const c of cols) if (!c.grace && c.x >= a - 1 && c.x <= b + 1) c.tuplet = { n: num, inSpaceOf: TUPLET_SPACE[num] };
  }
  return { cols, timeSignature };
}

/** A time signature found at the start of a bar; digits are null where a glyph is unknown. */
export interface TimeSigRead {
  num: number | null;
  den: number | null;
  /** Outline fingerprints of the digit glyphs (for building DIGIT_GLYPHS). */
  keys: [string[], string[]];
}

const glyphKey = (parts: number[]) => [...parts].sort((a, b) => a - b).join('+');

/** Time signature digits by outline fingerprint (glyphKey), learned from TuxGuitar exports. */
const DIGIT_GLYPHS: Record<string, number> = {
  '29': 1,
  '43': 2,
  '46': 3,
  '45': 4,
  '35': 5,
  '9+23': 6,
  '42': 7,
  '6+6+14': 8,
};

function dedupe(shapes: PdfShape[]): PdfShape[] {
  const seen = new Set<string>();
  return shapes.filter((s) => {
    const k = [s.x0, s.y0, s.x1, s.y1].map((v) => Math.round(v * 4)).join(',');
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Merge overlapping shapes into glyph boxes. */
type Glyph = PdfShape & { parts: number[]; members: PdfShape[] };
function mergeGlyphs(shapes: PdfShape[]): Glyph[] {
  const out: Glyph[] = [];
  for (const s of [...shapes].sort((a, b) => a.x0 - b.x0)) {
    const m = out.find((o) => s.x0 <= o.x1 + 0.5 && s.x1 >= o.x0 - 0.5 && s.y0 <= o.y1 + 1 && s.y1 >= o.y0 - 1);
    if (m) {
      m.x0 = Math.min(m.x0, s.x0);
      m.x1 = Math.max(m.x1, s.x1);
      m.y0 = Math.min(m.y0, s.y0);
      m.y1 = Math.max(m.y1, s.y1);
      m.curved ||= s.curved;
      m.parts.push(s.segs);
      m.members.push(s);
    } else out.push({ ...s, points: [], parts: [s.segs], members: [s] });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Whole pages

export function readTabPdf(pages: PdfPagePrimitives[]): PdfTabTrack[] {
  const tracks: PdfTabTrack[] = [];
  let lastBarNumber = 0;
  // Notes sounding at the end of the last bar read, for ties into the next bar.
  const carry = { notes: [] as Note[] };
  pages.forEach((pg, pageIndex) => {
    const staves = findStaves(pg.segments);
    const verts = verticalLines(pg.segments);
    const title = pg.texts.find((t) => t.size >= 12);
    const nameText = pg.texts.find((t) => /^\(.+\)$/.test(t.str.trim()));
    const tempoHeads = new Set(
      pg.shapes.filter((s) => isHead(s) && pg.texts.some((t) => t.str.trim().startsWith('=') && near(t.x, s.x1 + 3, 6) && near(t.y, s.y1, 4))),
    );

    // Pair each notation staff with the tab staff right below it.
    const used = new Set<PdfStaff>();
    for (let i = 0; i < staves.length; i++) {
      const st = staves[i];
      if (used.has(st)) continue;
      const below = staves.find(
        (o, j) => j > i && !used.has(o) && near(o.x0, st.x0, 1) && near(o.x1, st.x1, 1) && o.lines[0] > st.lines.at(-1)! && o.lines[0] - st.lines.at(-1)! < 200,
      );
      let notation: PdfStaff | null = null;
      let tab = st;
      if (st.lines.length === 5 && below && below.gap > st.gap * 1.03) {
        notation = st;
        tab = below;
      }
      used.add(st);
      used.add(tab);

      const sys = readSystem(pageIndex, pg, notation, tab, verts, tempoHeads, carry);
      // Each track starts on a new page under the song title.
      const firstOnPage = !tracks.at(-1)?.systems.some((s) => s.page === pageIndex);
      const restart = sys.system.bars[0]?.number === 1 && lastBarNumber > 1;
      const newTrack = !tracks.length || (title && firstOnPage) || restart || tracks.at(-1)!.strings !== tab.lines.length;
      if (newTrack) {
        tracks.push({ name: nameText ? nameText.str.trim().slice(1, -1) : null, strings: tab.lines.length, systems: [] });
        lastBarNumber = (sys.system.bars[0]?.number ?? 1) - 1;
      }
      // Bars are numbered in order; printed numbers only start the count.
      for (const b of sys.system.bars) b.number = ++lastBarNumber;
      tracks.at(-1)!.systems.push(sys);
    }
  });
  return tracks;
}

function readSystem(
  pageIndex: number,
  pg: PdfPagePrimitives,
  notation: PdfStaff | null,
  tab: PdfStaff,
  verts: { x: number; y0: number; y1: number }[],
  tempoHeads: Set<PdfShape>,
  carry: { notes: Note[] },
): PdfTabSystem {
  const top = tab.lines[0];
  const bottom = tab.lines.at(-1)!;
  const problems: string[] = [];
  const xs = verts
    .filter((v) => v.x >= tab.x0 - 1 && v.x <= tab.x1 + 1 && v.y0 <= top + 0.5 && v.y1 >= bottom - 0.5)
    .map((v) => v.x)
    .concat([tab.x0, tab.x1])
    .sort((a, b) => a - b);
  const barXs: number[] = [];
  for (const x of xs) if (!barXs.length || x - barXs.at(-1)! > 3) barXs.push(x);
  const bars = barXs.slice(0, -1).map((x, i) => ({ x0: x, x1: barXs[i + 1] })).filter((b) => b.x1 - b.x0 > 8);

  const sysTop = notation ? notation.lines[0] - notation.gap * 7 : top - tab.gap * 4;
  const notes = readTabNotes(tab, pg.texts, pg.shapes);
  const marks = readMarks(tab, pg, notes);

  const timeSigs: (TimeSigRead | null)[] = [];
  const outBars: Bar[] = bars.map((b) => {
    const label = pg.texts.find(
      (t) => /^\d+$/.test(t.str.trim()) && t.x >= b.x0 - 1 && t.x <= b.x0 + 6 && t.y < (notation?.lines[0] ?? top) + 1 && t.y > (notation?.lines[0] ?? top) - 6,
    );
    const tempoText = pg.texts.find((t) => /^=\s*\d+/.test(t.str.trim()) && t.x - 12 >= b.x0 - 2 && t.x - 12 < b.x1 && t.y < (notation?.lines[0] ?? top) && t.y > sysTop - 10);
    const barNotes = notes.filter((nt) => nt.x > b.x0 && nt.x < b.x1);
    const read = notation
      ? readColumns(notation, b.x0, b.x1, pg.shapes, pg.segments, pg.texts, tempoHeads, top, b === bars[0])
      : { cols: [], timeSignature: null };
    const cols = read.cols;
    const ts = read.timeSignature;
    timeSigs.push(ts);
    const beats = buildBeats(b, cols, barNotes, marks, problems, carry);
    return {
      number: label ? Number(label.str.trim()) : null,
      timeSignature: ts && ts.num && ts.den ? [ts.num, ts.den] : null,
      tempo: tempoText ? Number(/\d+/.exec(tempoText.str)![0]) : null,
      beats,
    };
  });
  // Fill in missing bar numbers from neighbours.
  outBars.forEach((b, i) => {
    if (b.number === null && i > 0 && outBars[i - 1].number !== null) b.number = outBars[i - 1].number! + 1;
  });

  const y0 = notation ? notation.lines[0] - notation.gap * 3 : top - tab.gap * 3;
  return {
    page: pageIndex,
    lines: tab.lines,
    spacing: tab.gap,
    staffLeft: tab.x0,
    staffRight: tab.x1,
    notation,
    bbox: { x: tab.x0, y: y0, w: tab.x1 - tab.x0, h: bottom + tab.gap * 2 - y0 },
    bars,
    timeSignatures: timeSigs,
    system: { bars: outBars },
    problems,
  };
}

// ---------------------------------------------------------------------------
// Marks on the tab staff

interface Marks {
  /** Note keys (x:string) with hammer-on/pull-off to the next note. */
  legato: Set<TabNote>;
  slide: Map<TabNote, Note['slide']>;
  /** Slide lines that start where no number is printed (from a tied note). */
  orphanSlides: { x: number; string: number; to: TabNote | null; down: boolean }[];
  bend: Map<TabNote, { semitones: number; release: boolean }>;
  /** Hammer-on arcs and bends that start where no number is printed (from a tied note). */
  orphanLegato: { x: number; string: number }[];
  orphanBends: { x: number; string: number; semitones: number; release: boolean }[];
  palmMuteX: number[];
  letRingX: number[];
}

function readMarks(tab: PdfStaff, pg: PdfPagePrimitives, notes: TabNote[]): Marks {
  const top = tab.lines[0];
  const bottom = tab.lines.at(-1)!;
  const g = tab.gap;
  const marks: Marks = { legato: new Set(), slide: new Map(), orphanSlides: [], bend: new Map(), orphanLegato: [], orphanBends: [], palmMuteX: [], letRingX: [] };
  const inX = (x: number) => x >= tab.x0 && x <= tab.x1;
  const onString = (s: number) => notes.filter((n) => n.string === s);

  // Hammer-on / pull-off arcs: small curves just above a string, between two numbers.
  for (const s of pg.shapes) {
    if (!s.curved || !inX(s.x0) || s.y0 < top - g || s.y1 > bottom + 1) continue;
    if (s.y1 - s.y0 > g * 0.9 || s.x1 - s.x0 < 2) continue;
    const str = tab.lines.findIndex((y) => s.y1 <= y + 1 && s.y1 >= y - g * 0.8);
    if (str < 0) continue;
    const from = onString(str + 1)
      .filter((n) => n.x1 <= s.x0 + 2.5)
      .at(-1);
    if (from && s.x0 - from.x1 < 8) marks.legato.add(from);
    else marks.orphanLegato.push({ x: s.x0, string: str + 1 });
  }

  // Slides: short diagonal lines between numbers on one string.
  for (const l of pg.segments) {
    const dx = Math.abs(l.x1 - l.x0);
    const dy = Math.abs(l.y1 - l.y0);
    if (dy < 1.5 || dy > g * 1.2 || dx < 2 || dx > 60) continue;
    const xl = Math.min(l.x0, l.x1);
    const xr = Math.max(l.x0, l.x1);
    const ym = (l.y0 + l.y1) / 2;
    if (!inX(xl) || ym < top - 2 || ym > bottom + 2) continue;
    const str = tab.lines.findIndex((y) => near(y, ym, g * 0.5));
    if (str < 0) continue;
    const ns = onString(str + 1);
    const from = ns.filter((n) => n.x1 <= xl + 2).at(-1);
    const to = ns.find((n) => n.x0 >= xr - 2);
    const leftY = l.x0 < l.x1 ? l.y0 : l.y1;
    const rightY = l.x0 < l.x1 ? l.y1 : l.y0;
    const rising = rightY < leftY;
    const fromNear = from && xl - from.x1 < 6;
    const toNear = to && to.x0 - xr < 6;
    if (fromNear && toNear && (to.fret === from.fret || (to.fret > from.fret) === rising)) marks.slide.set(from, 'toNext');
    else if (fromNear) marks.slide.set(from, rightY > leftY ? 'outDown' : 'toNext');
    else marks.orphanSlides.push({ x: xl, string: str + 1, to: toNear ? to : null, down: !rising });
  }

  // Bends: an amount ("1/2", "1", "Full", "1 1/2") above the staff over an arrow.
  for (const t of pg.texts) {
    const str = t.str.trim();
    const m = /^(?:(\d+)\s*)?(?:(\d)\/(\d)|½|¼)?$|^Full$/i.exec(str);
    if (!m || !str || !inX(t.x) || t.y > top || t.y < top - g * 6) continue;
    if (/^\d+$/.test(str) && t.size > 8.5) continue;
    let steps = 0;
    if (/^full$/i.test(str)) steps = 1;
    else {
      steps = m[1] ? Number(m[1]) : 0;
      if (m[2]) steps += Number(m[2]) / Number(m[3]);
      if (str.includes('½')) steps += 0.5;
      if (str.includes('¼')) steps += 0.25;
    }
    if (!steps) continue;
    const cx = t.x + t.w / 2;
    // The arrow rises from just right of the bent note.
    const cands = notes.filter((n) => n.x1 <= cx + 2 && cx - n.x1 < 14);
    if (!cands.length) {
      const prev = marks.orphanBends.find((o) => near(o.x, cx, 1.5));
      const from = Math.max(-Infinity, ...pg.segments.filter((l) => near(l.x0, cx, 4) && Math.max(l.y0, l.y1) <= bottom + 1 && Math.min(l.y0, l.y1) < top).map((l) => Math.max(l.y0, l.y1)));
      const string = tab.lines.findIndex((y) => near(y, from, g * 0.5)) + 1;
      if (prev) prev.release = true;
      else if (string) marks.orphanBends.push({ x: cx, string, semitones: steps * 2, release: false });
      continue;
    }
    const lastX = cands.at(-1)!.x;
    const col = cands.filter((n) => near(n.x, lastX, 1.5));
    // Pick the note the arrow starts from: a vertical or curved stroke near its right edge.
    const arrowBottom = Math.max(
      -Infinity,
      ...pg.segments.filter((l) => near(l.x0, cx, 4) && Math.max(l.y0, l.y1) <= bottom + 1 && Math.min(l.y0, l.y1) < top).map((l) => Math.max(l.y0, l.y1)),
      ...pg.shapes.filter((s) => s.x0 >= col[0].x1 - 2 && s.x0 <= cx + 2 && s.y1 <= bottom + 1 && s.y0 < top + g * 5).map((s) => s.y1),
    );
    const note = col.reduce((best, n) => (Math.abs(tab.lines[n.string - 1] - arrowBottom) < Math.abs(tab.lines[best.string - 1] - arrowBottom) ? n : best), col[0]);
    const prev = marks.bend.get(note);
    if (prev) prev.release = true;
    else marks.bend.set(note, { semitones: steps * 2, release: false });
  }

  // A bend's arrow starts with a small curve that looks like a hammer-on arc.
  for (const n of marks.bend.keys()) marks.legato.delete(n);

  // P.M. and let ring are printed under each beat between the staves.
  for (const t of pg.texts) {
    const str = t.str.trim().toLowerCase();
    if (!inX(t.x) || t.y > top || t.y < top - g * 6) continue;
    if (/^p\.?\s*m\.?$/.test(str)) marks.palmMuteX.push(t.x + t.w / 2);
    if (/^(let ring|l\.?r\.?)$/.test(str)) marks.letRingX.push(t.x + t.w / 2);
  }
  return marks;
}

// ---------------------------------------------------------------------------
// Beats

function buildBeats(
  bar: { x0: number; x1: number },
  cols: Column[],
  notes: TabNote[],
  marks: Marks,
  problems: string[],
  carry: { notes: Note[] },
): Beat[] {
  // Tab numbers sit about 2 pt left of their noteheads' centres.
  const groups = new Map<Column | number, TabNote[]>();
  const free: TabNote[] = [];
  for (const nt of notes) {
    let best: Column | null = null;
    let bestD = 5.5;
    for (const c of cols) {
      if (!c.heads.length) continue;
      const hx = c.heads.reduce((s, h) => s + (h.x0 + h.x1) / 2, 0) / c.heads.length;
      const d = Math.abs(hx - 1.9 - nt.x);
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    if (best) groups.set(best, [...(groups.get(best) ?? []), nt]);
    else free.push(nt);
  }
  // Numbers with no notation column: group them by x.
  for (const nt of free) {
    const key = [...groups.keys()].find((k) => typeof k === 'number' && near(k, nt.x, 2));
    if (key !== undefined) groups.get(key)!.push(nt);
    else groups.set(nt.x, [nt]);
  }

  type Slot = { x: number; col: Column | null; notes: TabNote[] };
  const slots: Slot[] = [
    ...cols.map((c) => ({ x: c.heads.length ? c.heads.reduce((s, h) => s + (h.x0 + h.x1) / 2, 0) / c.heads.length - 1.9 : c.x, col: c, notes: groups.get(c) ?? [] })),
    ...[...groups.entries()].filter(([k]) => typeof k === 'number').map(([k, v]) => ({ x: k as number, col: null, notes: v })),
  ].sort((a, b) => a.x - b.x);

  const beats: Beat[] = [];
  let prevNotes: Note[] = carry.notes;
  for (const s of slots) {
    const c = s.col;
    // A grace note with no number is not on the tab, or only held: it matters if it is pulled off or bent.
    if (c?.grace && !s.notes.length && ![...marks.orphanLegato, ...marks.orphanBends].some((o) => o.x > s.x && o.x - s.x < 9)) continue;
    let duration: Duration = c?.duration ?? 4;
    if (!c || c.duration === null) problems.push(`no rhythm for a beat near x=${Math.round(s.x)}`);
    if (!c) duration = 8;
    const byString = new Map<number, TabNote>();
    for (const nt of s.notes) if (!byString.has(nt.string)) byString.set(nt.string, nt);
    let notesOut: Note[] = [...byString.values()].map((nt) => ({
      string: nt.string,
      fret: nt.fret,
      dead: nt.dead,
      tie: false,
      legato: marks.legato.has(nt),
      slide: marks.slide.get(nt) ?? (marks.orphanSlides.some((o) => o.to === nt) ? 'inBelow' : 'none'),
      bend: marks.bend.get(nt) ? { ...marks.bend.get(nt)! } : null,
    }));
    // Heads with no numbers under them are notes tied over from the previous beat.
    if (c && c.heads.length && !notesOut.length && prevNotes.length) {
      // A held bend stays bent.
      notesOut = prevNotes.map((n) => ({ ...n, tie: true, legato: false, slide: 'none', bend: n.bend && !n.bend.release ? { ...n.bend } : null }));
      // A slide line starting where the tied note would be printed belongs to it.
      for (const n of notesOut) {
        const o = marks.orphanSlides.find((o) => o.string === n.string && o.x > s.x && o.x - s.x < 9);
        if (!o) continue;
        n.slide = o.to ? 'toNext' : o.down ? 'outDown' : 'toNext';
        marks.orphanSlides.splice(marks.orphanSlides.indexOf(o), 1);
      }
      for (const n of notesOut) {
        if (marks.orphanLegato.some((o) => o.string === n.string && o.x > s.x && o.x - s.x < 9)) n.legato = true;
        const o = marks.orphanBends.find((o) => o.string === n.string && o.x > s.x && o.x - s.x < 12);
        if (o) n.bend = { semitones: o.semitones, release: o.release };
      }
    }
    const rest = !notesOut.length;
    if (rest && c && c.heads.length) problems.push(`notes with no fret numbers near x=${Math.round(s.x)}`);
    const xc = s.x + 2;
    beats.push({
      x: Math.min(1, Math.max(0, (s.x - bar.x0) / (bar.x1 - bar.x0))),
      duration,
      dots: c?.dots ?? 0,
      tuplet: c?.tuplet ?? null,
      ...(c?.grace ? { grace: true } : {}),
      rest,
      palmMute: !rest && marks.palmMuteX.some((x) => near(x, xc, 5)),
      letRing: !rest && marks.letRingX.some((x) => near(x, xc, 5)),
      notes: notesOut.sort((a, b) => a.string - b.string),
    });
    if (!rest) prevNotes = notesOut;
  }
  carry.notes = prevNotes;
  return beats;
}

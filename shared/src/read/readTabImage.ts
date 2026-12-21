/**
 * Local tab reader (no model, no network): reads one detected staff system from its
 * pixels and returns bars in the same wire format Claude returns (see wire.ts, beat.ts).
 *
 * Tuned on Guitar Pro-style tab (frets on the strings, rhythm as stems under the staff):
 *  - frets: dark connected components centred on a string, classified against digit
 *    templates; neighbouring digits join into one number
 *  - ties: a parenthesis right before a number; legato: an arc between two numbers on a
 *    string with no parenthesis, or over the bar line; slides: a short diagonal stroke after a number
 *  - bends: an arrow from a number up over the staff, with "full", "1/2" ... above its head; a
 *    second arrow down from there is the release
 *  - rhythm: under the staff, no stem = whole, a short stem = half, a full stem = quarter,
 *    and each flag or beam halves it; a dot to the right of the stem's foot adds a dot
 *  - grace notes: a short stem with a stroke through it, as the scan cleaner draws them
 *  - tuplets: a 3 or 6 in the gap of a bracket under the stems
 *  - rests: filled bars (whole/half) and taller glyphs (quarter/eighth) inside the staff
 *  - time signature (big stacked digits by the clef), tempo ("= 165" above), bar numbers
 *
 * Every reading carries a score; `confidence` gives the weakest one per bar so the app can
 * flag bars to check or send to Claude.
 */
import type { Pixels, StaffSystem } from '../layout.ts';
import type { WireSystem } from '../wire.ts';
import { DIGIT_CLASSES, readDigit } from './digitNet.ts';
import { DARK, ch, classify, components, cw, cx, cy, luminance, type Component } from './glyphs.ts';

/** Bars read with less confidence than this are flagged for checking. */
export const LOW_CONFIDENCE = 0.7;
/** How sure the digit network must at least be that a digit touching the next is its 1 or 2. */
const LEAD_FLOOR = 0.05;

export interface LocalRead {
  bars: WireSystem['bars'];
  /** 0-1 per bar: the weakest digit or rhythm reading in it. */
  confidence: number[];
  /** Readable notes on what was uncertain. */
  log: string[];
}

interface NoteMark {
  string: number; // 1-6
  fret: number;
  dead: boolean;
  x: number;
  x0: number;
  x1: number;
  tie: boolean;
  legato: boolean;
  slide: '' | 's' | 'i' | 'o';
  bend: string; // as in beat text: b2, b1r
  score: number;
}

interface RestMark {
  c: Component;
  x: number;
  duration: number;
  score: number;
}

export function readTabImage(img: Pixels, layout: StaffSystem): LocalRead {
  const { width: w, height: h } = img;
  const sp = layout.spacing;
  const lines = layout.lines;
  const top = lines[0];
  const bottom = lines[5];
  const log: string[] = [];

  const lum = luminance(img);
  const mask = new Uint8Array(w * h);
  // In the staff a little stricter: blur joins a fret to the brackets and arcs beside it.
  for (let i = 0; i < w * h; i++) mask[i] = lum[i] < (i < Math.round(bottom + 0.1 * sp) * w ? DARK - 10 : DARK) ? 1 : 0;

  // Erase bar lines inside the staff so arcs crossing them stay separate glyphs.
  const barXs = [...new Set(layout.bars.flatMap((b) => [b.x0, b.x1]))];
  for (const bx of barXs) {
    for (let x = Math.max(0, bx - 4); x <= Math.min(w - 1, bx + 4); x++) {
      let run = 0;
      for (let y = Math.round(top); y <= Math.round(bottom); y++) run += mask[y * w + x];
      if (run < (bottom - top) * 0.9) continue;
      for (let y = Math.round(top - 2); y <= Math.round(bottom + 2); y++) if (y >= 0 && y < h) mask[y * w + x] = 0;
    }
  }

  // String lines are sometimes drawn dark enough to count as ink (video captures, some
  // renders). Right on a line, only near-black pixels count: printed glyphs are black,
  // lines are grey.
  const LINE_INK = 110;
  for (const ly of lines) {
    for (let y = Math.round(ly) - 2; y <= Math.round(ly) + 2; y++) {
      if (y < 0 || y >= h) continue;
      for (let x = 0; x < w; x++) if (lum[y * w + x] >= LINE_INK) mask[y * w + x] = 0;
    }
    // Where the line itself is near-black, keep only ink that continues above or below it
    // (a glyph crossing the line), so strokes touching the line don't join along it.
    const yc = Math.round(ly);
    const inkAt = (x: number, y: number) => x >= 0 && x < w && y >= 0 && y < h && lum[y * w + x] < DARK;
    const longRun = Math.round(0.6 * sp);
    for (let y = yc - 1; y <= yc + 1; y++) {
      if (y < 0 || y >= h) continue;
      for (let x = 0; x < w; ) {
        if (!mask[y * w + x]) {
          x++;
          continue;
        }
        const x0 = x;
        while (x < w && mask[y * w + x]) x++;
        if (x - x0 < longRun) continue; // a glyph's own stroke, not the line
        for (let k = x0; k < x; k++) {
          let held = false;
          for (let dx = -1; dx <= 1 && !held; dx++) held = inkAt(k + dx, yc - 3) || inkAt(k + dx, yc + 3);
          if (!held) mask[y * w + k] = 0;
        }
      }
    }
  }

  const { labels, comps } = components(mask, w, h);
  const stringAt = (y: number) => {
    let best = 0;
    for (let s = 1; s < 6; s++) if (Math.abs(lines[s] - y) < Math.abs(lines[best] - y)) best = s;
    return best;
  };

  // Taking out a string can cut a blurred digit in two, above and below it: join such pieces.
  for (const a of comps) {
    const s = stringAt(cy(a));
    if (ch(a) < 3 || ch(a) > 0.5 * sp || cw(a) > 0.8 * sp || a.y1 > lines[s] + 1 || a.y1 < lines[s] - 4) continue;
    const b = comps.find(
      (c) => c.y0 > a.y1 && c.y0 - a.y1 <= 6 && c.y0 >= lines[s] - 1 && ch(c) >= 3 && cw(c) < 0.8 * sp && c.y1 - a.y0 < 0.85 * sp
        && Math.min(a.x1, c.x1) - Math.max(a.x0, c.x0) > 0.6 * Math.min(cw(a), cw(c)),
    );
    if (!b) continue;
    for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) if (labels[y * w + x] === b.id) labels[y * w + x] = a.id;
    Object.assign(a, { x0: Math.min(a.x0, b.x0), x1: Math.max(a.x1, b.x1), y1: b.y1, area: a.area + b.area });
    comps.splice(comps.indexOf(b), 1);
  }

  // --- Glyphs inside the staff -------------------------------------------------------
  type Digit = { c: Component; s: number; d: number | 'x'; score: number; p: number[] };
  const digits: Digit[] = [];
  const parens: Component[] = [];
  const arcs: Component[] = [];
  const slashes: { c: Component; dir: '/' | '\\' }[] = [];
  const rests: RestMark[] = [];
  const candidates: { c: Component; s: number }[] = [];
  const unknownXs: number[] = [];
  const firstBarEnd = layout.bars[0]?.x1 ?? 0;
  // The clef and time signature sit before the first bar, or inside it when no bar line
  // closes the clef.
  const firstBarStart = layout.bars[0]?.x0 ?? layout.staffLeft;
  const clefEnd = firstBarStart > layout.staffLeft + sp ? firstBarStart : layout.staffLeft + 4 * sp;

  for (const c of comps) {
    if (c.y1 < top - 0.7 * sp || c.y0 > bottom + 0.7 * sp) continue;
    if (c.y1 > bottom + 0.9 * sp || c.y0 < top - 0.9 * sp) continue; // stems, annotations
    const gw = cw(c);
    const gh = ch(c);
    if (gh <= 3 || (gw <= 2 && gh <= 2)) continue; // specks and darker bits of staff line
    if (cx(c) < clefEnd) continue; // TAB clef and time signature, read separately
    const s = stringAt(cy(c));
    const onString = Math.abs(cy(c) - lines[s]) < 0.3 * sp;

    // A short arc is thin; a short solid block is a rest.
    if (gh < 0.9 * sp && gw > 2.5 * gh && (gw > 0.9 * sp || (gw > 0.55 * sp && c.area < 0.6 * gw * gh))) {
      arcs.push(c);
    } else if (gh >= 0.98 * sp && gw < 0.4 * sp) {
      parens.push(c);
    } else if (gh >= 0.4 * sp && gh < 0.95 * sp && gw < 0.95 * sp && onString) {
      const dir = diagonal(c, labels, w);
      const g = dir ? null : classify(c, labels, lum, w, '0123456789X');
      const rest = g && g.score <= 0.45 ? restGlyph(c, sp, lines) : null;
      if (dir) slashes.push({ c, dir });
      else if (g && g.score > 0.45) candidates.push({ c, s });
      else if (rest) rests.push(rest);
      else {
        unknownXs.push(cx(c));
        log.push(`unknown glyph ${gw}x${gh} at x=${Math.round(cx(c))} string ${s + 1} (best ${g?.glyph} ${g?.score.toFixed(2)})`);
      }
    } else if (gw >= 0.25 * sp && gw < 0.8 * sp && gh >= 0.25 * sp && gh < 0.8 * sp && diagonal(c, labels, w)) {
      slashes.push({ c, dir: diagonal(c, labels, w)! });
    } else {
      const rest = restGlyph(c, sp, lines);
      if (rest) rests.push(rest);
    }
  }

  // Words printed on the strings (BU, BD) pass for short rests, but a rest stands alone and
  // in the middle of the staff.
  const middle = (top + bottom) / 2;
  const word = rests.filter(
    (r) => r.duration >= 4 && (Math.abs(cy(r.c) - middle) > 1.25 * sp || rests.some((o) => o !== r && o.duration >= 4 && Math.abs(o.x - r.x) < 1.3 * sp)),
  );
  for (const r of word) rests.splice(rests.indexOf(r), 1);

  for (const { c, s } of candidates) {
    const g = readDigit(lum, w, h, cx(c), cy(c), sp);
    // It is a digit by its shape: what the network takes for another sign is only less sure.
    const best = g.glyph === '/' ? g.p.indexOf(Math.max(...g.p.slice(0, 11))) : DIGIT_CLASSES.indexOf(g.glyph);
    digits.push({ c, s, d: best === 10 ? 'x' : best, score: g.p[best], p: [...g.p] });
  }

  // Digits on one string that touch (within a small gap) form one number.
  digits.sort((a, b) => a.s - b.s || a.c.x0 - b.c.x0);
  const notes: NoteMark[] = [];
  let last: Digit | null = null; // the digit of the last note, while it is a single one
  for (const d of digits) {
    const prev = notes[notes.length - 1];
    const touches = prev && prev.string === d.s + 1 && d.c.x0 - prev.x1 < 0.3 * sp && !prev.dead && d.d !== 'x';
    // A digit touching the next one is the 1 or 2 of a two-digit fret, even if a mark beside it
    // (such as the end of a legato arc over a 1) made it look like another digit.
    if (touches && prev.fret >= 3 && last && typeof d.d === 'number') {
      const lead = 20 + d.d <= 24 && last.p[2] > last.p[1] ? 2 : 1;
      if (last.p[lead] >= LEAD_FLOOR) {
        prev.fret = lead;
        prev.score = Math.min(prev.score, last.p[lead]);
      }
    }
    const merge = touches && prev.fret < 3;
    last = merge ? null : d;
    if (merge) {
      prev.fret = prev.fret * 10 + (d.d as number);
      prev.x1 = d.c.x1;
      prev.x = (prev.x0 + prev.x1) / 2;
      prev.score = Math.min(prev.score, d.score);
    } else {
      notes.push({ string: d.s + 1, fret: d.d === 'x' ? 0 : d.d, dead: d.d === 'x', x: cx(d.c), x0: d.c.x0, x1: d.c.x1, tie: false, legato: false, slide: '', bend: '', score: d.score });
    }
  }

  // Ties: an opening parenthesis just left of the number, covering its string line (and
  // not the closing parenthesis of a number just before it).
  for (const n of notes) {
    const y = lines[n.string - 1];
    const covers = (p: Component) => p.y0 <= y && p.y1 >= y;
    // A closing parenthesis right after the number also marks it (the opening one is often
    // joined to the tie's arc).
    const closed = parens.some((p) => covers(p) && p.x0 > n.x1 && p.x0 - n.x1 < 0.3 * sp);
    n.tie = closed || parens.some(
      (p) =>
        p.x1 < n.x0 &&
        n.x0 - p.x1 < 0.45 * sp &&
        p.y0 <= y &&
        p.y1 >= y &&
        !notes.some((m) => m.string === n.string && m.x1 < p.x0 && p.x0 - m.x1 < 0.3 * sp),
    );
  }
  // Legato: an arc whose ends sit next to two notes on the same string, the right one untied.
  const heightAt = (a: Component, x0: number, x1: number) => {
    let sum = 0;
    let n = 0;
    for (let y = a.y0; y <= a.y1; y++)
      for (let x = x0; x <= x1; x++)
        if (labels[y * w + x] === a.id) {
          sum += y;
          n++;
        }
    return n ? sum / n : cy(a);
  };
  const spans = arcs.map((a) => ({ x0: a.x0, x1: a.x1, y0: heightAt(a, a.x0, a.x0 + 1), y1: heightAt(a, a.x1 - 1, a.x1), parts: [a] }));
  // An arc that crosses a bar line was cut in two there.
  for (const bx of barXs)
    for (const a of spans.filter((p) => p.x1 < bx && bx - p.x1 < 0.4 * sp)) {
      const b = spans.find((p) => p.x0 > bx && p.x0 - bx < 0.4 * sp && Math.abs(p.y0 - a.y1) < 0.2 * sp);
      if (!b) continue;
      spans.splice(spans.indexOf(b), 1);
      Object.assign(a, { x1: b.x1, y1: b.y1, parts: [...a.parts, ...b.parts] });
    }
  // A long slide that slants across its string was cut in two there.
  const slant = (p: { x0: number; x1: number; y0: number; y1: number }) => (p.y1 - p.y0) / (p.x1 - p.x0);
  for (const a of [...spans]) {
    const b = spans.find((p) => p.x0 > a.x1 && p.x0 - a.x1 < 1.6 * sp && slant(a) * slant(p) > 0 && Math.abs(a.y1 + slant(a) * (p.x0 - a.x1) - p.y0) < 0.12 * sp);
    if (!b || !spans.includes(a) || !lines.some((ly) => (ly - a.y1) * (ly - b.y0) < 0)) continue;
    if ([a, b].some((p) => p.parts.length > 1 || Math.abs((p.y0 + p.y1) / 2 - heightAt(p.parts[0], Math.round((p.x0 + p.x1) / 2) - 1, Math.round((p.x0 + p.x1) / 2) + 1)) > 0.05 * sp)) continue;
    const straight = { x0: a.x0, x1: b.x1, y0: a.y0, y1: b.y1, parts: [] as Component[] };
    spans.splice(spans.indexOf(b), 1);
    spans.splice(spans.indexOf(a), 1, straight);
  }
  for (const a of spans) {
    // One that stops at a bar line goes on in another line of tab, or is the tail of a tie.
    if (barXs.some((bx) => Math.abs(bx - a.x0) < 0.4 * sp || Math.abs(bx - a.x1) < 0.4 * sp)) continue;
    const mid = Math.round((a.x0 + a.x1) / 2);
    const part = a.parts.reduce<Component | null>((p, q) => (p && Math.abs(cx(q) - mid) >= Math.abs(cx(p) - mid) ? p : q), null);
    const at = part ? Math.max(part.x0 + 1, Math.min(part.x1 - 1, mid)) : mid;
    // The arc's ends sit by the notes it joins, wherever it bows.
    const endY = a.y0;
    const bow = part ? (a.y0 + a.y1) / 2 - heightAt(part, at - 1, at + 1) : 0; // up is positive
    if (Math.abs(bow) < 0.05 * sp) {
      // A long straight stroke: a slide, if it slants from one number to the next.
      const k = stringAt((a.y0 + a.y1) / 2) + 1;
      const from = notes.find((n) => n.string === k && Math.abs(a.x0 - n.x1) < 1.0 * sp);
      const to = notes.find((n) => n.string === k && n !== from && Math.abs(n.x0 - a.x1) < 1.0 * sp);
      if (Math.abs(a.y1 - a.y0) > 0.2 * sp && from && to && !to.tie) from.slide = 's';
      continue;
    }
    const s = stringAt(endY);
    // An arc above its notes can end nearer to the string above them, and the other way round.
    const side = Math.sign(bow);
    const past = (endY - lines[s]) * side > 0.35 * sp;
    for (const k of past ? [s + side, s] : [s]) {
      const left = notes.find((n) => n.string === k + 1 && Math.abs(n.x1 - a.x0) < 0.8 * sp);
      const right = notes.find((n) => n.string === k + 1 && n !== left && Math.abs(n.x0 - a.x1) < 1.0 * sp);
      if (left && right && !right.tie) {
        left.legato = true;
        break;
      }
    }
  }
  // Slides: a diagonal stroke right after a number. "/" slides up into the next note;
  // "\\" slides into a next note close by, otherwise it slides out downwards. A "/" just
  // before a number slides in from below.
  for (const sl of slashes) {
    const s = stringAt(cy(sl.c)) + 1;
    const before = notes.find((n) => n.string === s && sl.c.x0 - n.x1 >= -2 && sl.c.x0 - n.x1 < 1.2 * sp);
    if (before) {
      const close = notes.some((n) => n.string === s && n.x0 > sl.c.x1 && n.x0 - sl.c.x1 < 2.5 * sp);
      before.slide = sl.dir === '/' || close ? 's' : 'o';
      continue;
    }
    const next = notes.find((n) => n.string === s && n.x0 - sl.c.x1 >= -2 && n.x0 - sl.c.x1 < 0.8 * sp);
    if (next && sl.dir === '/' && !next.tie) next.slide = 'i';
  }

  // Bends: an arrow whose foot is right after a number and whose head is over the staff.
  for (const c of comps) {
    if (c.y0 > top - 0.9 * sp || c.y1 < top - 0.45 * sp || cw(c) > 2.8 * sp || cw(c) < 0.25 * sp) continue;
    const row = (y: number) => {
      const xs: number[] = [];
      for (let x = c.x0; x <= c.x1; x++) if (labels[y * w + x] === c.id) xs.push(x);
      return xs;
    };
    const tip = row(c.y0)[0];
    const straight = row(c.y1)[0]; // or it stands right on the number
    // A wide head on a thin line.
    if (row(Math.min(c.y1, Math.round(c.y0 + 0.33 * sp))).filter((x) => Math.abs(x - tip) < 0.35 * sp).length < 0.22 * sp) continue;
    const note = notes.find((n) => !n.dead && c.x0 - n.x1 >= 0 && c.x0 - n.x1 < 0.7 * sp && Math.abs(c.y1 - lines[n.string - 1]) < 0.35 * sp)
      ?? notes.find((n) => !n.dead && straight >= n.x0 && straight <= n.x1 && lines[n.string - 1] - c.y1 > 0.35 * sp && lines[n.string - 1] - c.y1 < 0.8 * sp);
    if (!note) continue;
    const semitones = bendSize(tip, c.y0);
    if (!semitones) log.push(`bend without a size at x=${Math.round(tip)}: taken for a full one`);
    note.bend = `b${semitones || 2}${c.x1 - tip > 0.5 * sp ? 'r' : ''}`;
  }

  // --- Beats -------------------------------------------------------------------------
  type Ev = { x: number; note?: NoteMark; rest?: RestMark };
  const events: Ev[] = [
    ...notes.map((n) => ({ x: n.x, note: n })),
    ...rests.map((r) => ({ x: r.x, rest: r })),
  ].sort((a, b) => a.x - b.x);
  const beats: { x: number; notes: NoteMark[]; rest?: RestMark }[] = [];
  for (const e of events) {
    const last = beats[beats.length - 1];
    if (last && e.x - last.x < 0.5 * sp && !(e.rest || last.rest)) {
      if (e.note) last.notes.push(e.note);
    } else beats.push({ x: e.x, notes: e.note ? [e.note] : [], rest: e.rest });
  }

  // Rests must stand clear of bar lines (double bar lines leave glyph-like pieces).
  for (let i = beats.length - 1; i >= 0; i--)
    if (beats[i].rest && barXs.some((bx) => Math.abs(beats[i].x - bx) < 0.6 * sp)) beats.splice(i, 1);

  // --- Rhythm under the staff ------------------------------------------------------
  const zoneTop = Math.round(bottom + 0.15 * sp);
  const zoneBottom = Math.min(h - 1, Math.round(bottom + 4 * sp));
  const dark = (x: number, y: number) => x >= 0 && x < w && y >= 0 && y < h && lum[y * w + x] < DARK;

  const rhythm = (bx: number): { duration: number; dots: number; score: number; grace?: boolean } => {
    // Longest vertical run of ink in the zone near the beat's x.
    let best: { x: number; top: number; bot: number } | null = null;
    for (let x = Math.round(bx - 0.4 * sp); x <= Math.round(bx + 0.4 * sp); x++) {
      let y = zoneTop;
      while (y <= zoneBottom) {
        if (!dark(x, y)) {
          y++;
          continue;
        }
        const y0 = y;
        while (y <= zoneBottom && dark(x, y)) y++;
        const len = y - y0;
        if (len >= 0.6 * sp && (!best || len > best.bot - best.top || (len === best.bot - best.top && Math.abs(x - bx) < Math.abs(best.x - bx))))
          best = { x, top: y0, bot: y - 1 };
      }
    }
    if (!best) return { duration: 1, dots: 0, score: 0.9 };
    const stem = best;
    if (stem.top - bottom < 1.1 * sp && stem.bot - bottom < 2.4 * sp && struck(stem)) return { duration: 8, dots: 0, score: 0.9, grace: true };
    const dots = dotsRightOf(stem.x, stem.bot);
    if (stem.top - bottom > 1.1 * sp) return { duration: 2, dots, score: 0.9 };
    // Tails (flags or beams): ink runs crossing a column beside the stem, near its foot.
    let tails = 0;
    for (const side of [1, -1]) {
      for (const off of [0.35, 0.5]) {
        const x = Math.round(stem.x + side * off * sp);
        let runs = 0;
        let inRun = false;
        for (let y = Math.round(stem.bot - 1.6 * sp); y <= stem.bot + 1; y++) {
          const isInk = dark(x, y) && labels[y * w + x] !== 0 && connected(stem.x, stem.bot, x, y);
          if (isInk && !inRun) runs++;
          inRun = isInk;
        }
        tails = Math.max(tails, runs);
      }
    }
    return { duration: 4 * 2 ** Math.min(tails, 4), dots, score: tails > 2 ? 0.6 : 0.95 };
  };

  // A stroke "/" through the stem: ink on its left, low, and on its right, high.
  function struck(stem: { x: number; top: number; bot: number }) {
    const at = (x: number) => {
      const ys: number[] = [];
      for (let y = stem.top; y <= stem.bot; y++) if (dark(x, y) && connected(stem.x, stem.bot, x, y)) ys.push(y);
      return ys.length && ys.length < 0.4 * sp ? ys.reduce((a, b) => a + b) / ys.length : null;
    };
    const left = at(Math.round(stem.x - 0.18 * sp));
    const right = at(Math.round(stem.x + 0.18 * sp));
    return left !== null && right !== null && left - right > 0.2 * sp;
  }

  // Two ink pixels in the rhythm zone belong to the same glyph (same component label).
  function connected(x0: number, y0: number, x1: number, y1: number) {
    const a = labels[y0 * w + x0];
    return a !== 0 && a === labels[y1 * w + x1];
  }

  function dotsRightOf(sx: number, sy: number): number {
    const stemLabel = labels[sy * w + sx];
    let dots = 0;
    for (const c of comps) {
      if (c.id === stemLabel) continue;
      if (cw(c) > 0.35 * sp || ch(c) > 0.35 * sp || cw(c) < 2) continue;
      if (c.x0 < sx + 0.15 * sp || c.x0 > sx + 1.1 * sp) continue;
      if (cy(c) < sy - 0.7 * sp || cy(c) > sy + 0.3 * sp) continue;
      dots++;
    }
    return Math.min(dots, 2);
  }

  // A stem with no fret above it continues the chord before it (Guitar Pro hides the
  // digits of some tied notes and prints only the stem and flag).
  for (const x of orphanStems()) {
    const i = beats.findIndex((b) => b.x > x);
    const prev = beats[(i < 0 ? beats.length : i) - 1];
    if (!prev || prev.rest || !prev.notes.length) continue;
    if (barXs.some((bx) => bx > prev.x && bx < x)) continue;
    const notes = prev.notes.map((n) => ({ ...n, x, tie: true, legato: false, slide: '' as const, bend: '', score: 0.6 }));
    beats.splice(i < 0 ? beats.length : i, 0, { x, notes });
    log.push(`stem with no fret at x=${Math.round(x)}: read as a tied repeat of the chord before`);
  }

  // Tuplets: a number in the gap of a bracket below the stems.
  const tuplets = tupletSpans();
  const tupletAt = (x: number) => {
    const t = tuplets.find((t) => x >= t.x0 && x <= t.x1);
    return t ? `t${t.n}` : '';
  };

  // Palm mute: "P.M." with a dashed line above the staff covers the beats under it.
  const pmSpans = palmMuteSpans();

  // --- Bars --------------------------------------------------------------------------
  const timeSig = readTimeSignature();
  const tempo = readTempo();
  const bars: WireSystem['bars'] = [];
  const confidence: number[] = [];
  layout.bars.forEach((bar, bi) => {
    const span = bar.x1 - bar.x0;
    const inBar = beats.filter((b) => b.x >= bar.x0 && b.x < bar.x1);
    // Ink on a string that could not be read makes the whole bar doubtful.
    let conf = unknownXs.some((x) => x >= bar.x0 && x < bar.x1) ? 0.5 : 1;
    const strs = inBar.map((b) => {
      const pos = ((b.x - bar.x0) / span).toFixed(2);
      if (b.rest) {
        conf = Math.min(conf, b.rest.score);
        return `${pos} ${b.rest.duration}${tupletAt(b.x)} R`;
      }
      const r = rhythm(b.x);
      conf = Math.min(conf, r.score, ...b.notes.map((n) => n.score));
      const ns = b.notes
        .sort((p, q) => p.string - q.string)
        .map((n) => `${n.string}:${n.dead ? 'x' : n.fret}${n.tie ? 't' : ''}${n.legato && !n.slide ? 'h' : ''}${n.slide}${n.bend}`);
      const pm = pmSpans.some(([a, z]) => b.x >= a && b.x <= z) ? ' PM' : '';
      const length = r.grace ? `g${r.duration}` : `${r.duration}${'.'.repeat(r.dots)}${tupletAt(b.x)}`;
      return `${pos} ${length}${pm} ${ns.join(' ')}`;
    });
    bars.push({
      number: barNumber(bar.x0),
      time: bi === 0 && timeSig ? timeSig : null,
      tempo: tempo && tempo.x < bar.x1 && (bi === 0 || tempo.x >= bar.x0) ? tempo.bpm : null,
      beats: strs,
    });
    confidence.push(Number(conf.toFixed(2)));
  });
  if (tempo) for (let i = 1; i < bars.length; i++) if (bars[i - 1].tempo) bars[i].tempo = null;

  return { bars, confidence, log };

  // --- Helpers that need the image ------------------------------------------------
  function orphanStems(): number[] {
    const xs: number[] = [];
    for (let x = layout.staffLeft; x < layout.staffRight; x++) {
      let y0 = zoneTop;
      while (y0 < zoneTop + 0.6 * sp && !dark(x, y0)) y0++; // must start near the staff
      let y = y0;
      while (y <= zoneBottom && dark(x, y)) y++;
      if (y - y0 < 1.2 * sp) continue; // and be long
      // (the flag of a stem reaches further to its right)
      if (beats.some((b) => b.x - x < 0.6 * sp && x - b.x < 0.95 * sp)) continue;
      if (barXs.some((bx) => Math.abs(bx - x) < 0.3 * sp)) continue;
      if (xs.length && x - xs[xs.length - 1] < 0.3 * sp) continue;
      xs.push(x);
    }
    return xs;
  }

  /** Semitones from the words above a bend's arrow: full, 1/2, 1 1/2 ...; 0 if there are none. */
  function bendSize(x: number, y: number): number {
    const word = comps.filter((c) => c.y1 < y && c.y0 > y - 1.2 * sp && Math.abs(cx(c) - x) < 1.2 * sp && ch(c) > 0.3 * sp && ch(c) < sp).sort((a, b) => a.x0 - b.x0);
    if (!word.length) return 0;
    const slash = word.findIndex((c) => diagonal(c, labels, w) === '/');
    const digit = (c?: Component) => (c ? Number(classify(c, labels, lum, w, '1234').glyph) : 0);
    if (slash < 0) return word.length > 1 ? 2 : 2 * digit(word[0]);
    const part = digit(word[slash - 1]) / (digit(word[slash + 1]) || 2);
    return 2 * ((slash > 1 ? digit(word[slash - 2]) : 0) + part);
  }

  function tupletSpans(): { n: number; x0: number; x1: number }[] {
    const below = comps.filter((c) => c.y0 > bottom + 1.8 * sp && c.y1 < bottom + 5.5 * sp);
    const halves = below.filter((c) => cw(c) > 0.3 * sp && ch(c) < 0.7 * sp && cw(c) > ch(c));
    const spans: { n: number; x0: number; x1: number }[] = [];
    for (const c of below) {
      if (ch(c) < 0.45 * sp || ch(c) > 1.1 * sp || cw(c) < 0.2 * sp || cw(c) > 0.9 * sp) continue;
      const level = halves.filter((b) => b !== c && b.y1 > c.y0 && b.y0 < c.y1);
      const left = level.find((b) => b.x1 < c.x0 && c.x0 - b.x1 < 0.6 * sp);
      const right = level.find((b) => b.x0 > c.x1 && b.x0 - c.x1 < 0.6 * sp);
      if (!left || !right) continue;
      const g = classify(c, labels, lum, w, '0123456789');
      if (g.score < 0.5 || (g.glyph !== '3' && g.glyph !== '6')) continue;
      spans.push({ n: Number(g.glyph), x0: left.x0 - 0.2 * sp, x1: right.x1 + 0.2 * sp });
    }
    return spans;
  }

  function palmMuteSpans(): [number, number][] {
    const dashes = comps
      .filter((c) => c.y1 < top - 0.3 * sp && c.y0 > top - 3 * sp && ch(c) <= Math.max(3, 0.3 * sp) && cw(c) > ch(c))
      .filter((c) => cw(c) >= 0.15 * sp && cw(c) <= 0.7 * sp)
      .sort((a, b) => a.x0 - b.x0);
    const spans: [number, number][] = [];
    const used = new Set<number>();
    for (const d of dashes) {
      if (used.has(d.id)) continue;
      const run = [d];
      for (const e of dashes) {
        const last = run[run.length - 1];
        if (e.x0 > last.x1 && e.x0 - last.x1 < 0.8 * sp && Math.abs(cy(e) - cy(d)) <= 3) run.push(e);
      }
      if (run.length < 3) continue;
      for (const r of run) used.add(r.id);
      let x0 = run[0].x0;
      const x1 = run[run.length - 1].x1;
      // The "P.M." label just before the dashes starts the span.
      const label = comps.filter((c) => c.x1 <= x0 && x0 - c.x1 < 3 * sp && Math.abs(cy(c) - cy(d)) < 0.7 * sp && ch(c) > 0.2 * sp);
      if (label.length) x0 = Math.min(...label.map((c) => c.x0));
      spans.push([x0 - 0.3 * sp, x1 + 0.4 * sp]);
    }
    return spans;
  }

  // --- Text around the staff --------------------------------------------------------
  function readTimeSignature(): string | null {
    const near = comps.filter(
      // Right of the clef's T-A-B letters, which would otherwise pass for stacked digits.
      (c) => c.x0 >= layout.staffLeft + 1.5 * sp && cx(c) < Math.min(clefEnd + sp, firstBarEnd) && cw(c) > 0.5 * sp,
    );
    // The two digits often touch: split a glyph as tall as both at its middle.
    const parts = near.flatMap((c) => {
      if (ch(c) < 2.2 * sp || ch(c) > 4.2 * sp) return [c];
      const mid = Math.round(cy(c));
      return [
        { ...c, y1: mid },
        { ...c, y0: mid + 1 },
      ].map((p) => shrink(p));
    });
    const big = parts
      .filter((c) => ch(c) > 1.0 * sp && ch(c) < 2.4 * sp && c.y0 >= top - 0.5 * sp && c.y1 <= bottom + 0.5 * sp)
      .map((c) => ({ c, g: classify(c, labels, lum, w, '0123456789') }))
      .filter((x) => x.g.score > 0.6)
      .sort((a, b) => a.c.y0 - b.c.y0);
    // Two digits stacked one above the other (the clef's letters stand apart from them).
    let pair: [typeof big[0], typeof big[0]] | null = null;
    for (const a of big)
      for (const b of big)
        if (b.c.y0 > a.c.y1 - 2 && Math.abs(cx(a.c) - cx(b.c)) < 0.5 * sp)
          if (!pair || a.g.score + b.g.score > pair[0].g.score + pair[1].g.score) pair = [a, b];
    return pair ? `${pair[0].g.glyph}/${pair[1].g.glyph}` : null;
  }

  /** Tighten a box to the ink of its component inside it. */
  function shrink(c: Component): Component {
    let x0 = c.x1, x1 = c.x0, y0 = c.y1, y1 = c.y0;
    for (let y = c.y0; y <= c.y1; y++)
      for (let x = c.x0; x <= c.x1; x++)
        if (labels[y * w + x] === c.id) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
    return { ...c, x0, x1, y0, y1 };
  }

  function readTempo(): { bpm: number; x: number } | null {
    // Only this system's own band: on a full page the line above has its own text.
    const band = (c: Component) => c.y1 < top - 0.8 * sp && c.y0 >= Math.max(layout.bbox.y, top - 6 * sp);
    const above = comps.filter((c) => band(c) && ch(c) > 0.6 * sp && ch(c) < 1.6 * sp);
    for (const eq of comps.filter((c) => band(c) && cw(c) > 0.4 * sp && ch(c) < 0.25 * sp)) {
      // "=" is two short bars; take the upper one and read digits to its right.
      const ds = above
        .filter((c) => c.x0 > eq.x1 && c.x0 - eq.x1 < 4 * sp && Math.abs(cy(c) - cy(eq)) < 0.7 * sp)
        .sort((a, b) => a.x0 - b.x0);
      let bpm = '';
      let lastX = eq.x1;
      for (const c of ds) {
        if (c.x0 - lastX > 0.6 * sp) break;
        const g = classify(c, labels, lum, w, '0123456789');
        if (g.score < 0.5) break;
        bpm += g.glyph;
        lastX = c.x1;
      }
      if (bpm.length >= 2) return { bpm: Number(bpm), x: eq.x0 };
    }
    return null;
  }

  function barNumber(x0: number): number | null {
    const ds = comps
      .filter((c) => c.y1 < top - 0.15 * sp && c.y0 > top - 1.5 * sp && ch(c) > 0.35 * sp && ch(c) < 0.9 * sp)
      .filter((c) => cx(c) >= x0 - 1.2 * sp && cx(c) < x0 + 1.2 * sp) // centred on the bar line
      .sort((a, b) => a.x0 - b.x0);
    let s = '';
    let lastX = -1;
    for (const c of ds) {
      if (lastX >= 0 && c.x0 - lastX > 0.4 * sp) break;
      const g = classify(c, labels, lum, w, '0123456789');
      if (g.score < 0.5) break;
      s += g.glyph;
      lastX = c.x1;
    }
    return s ? Number(s) : null;
  }
}

/** "/" or "\" if the component is a thin diagonal stroke. */
function diagonal(c: Component, labels: Int32Array, w: number): '/' | '\\' | null {
  const gw = cw(c);
  const gh = ch(c);
  if (gw < 4 || gh < 4) return null;
  let fill = 0;
  let up = 0; // ink along the "/" diagonal
  let down = 0; // ink along the "\" diagonal
  for (let y = c.y0; y <= c.y1; y++) {
    for (let x = c.x0; x <= c.x1; x++) {
      if (labels[y * w + x] !== c.id) continue;
      fill++;
      const u = (x - c.x0) / gw;
      const v = (y - c.y0) / gh;
      if (Math.abs(u - (1 - v)) < 0.25) up++;
      if (Math.abs(u - v) < 0.25) down++;
    }
  }
  if (fill > gw * gh * 0.5) return null;
  if (up > fill * 0.7 && up > down * 1.3) return '/';
  if (down > fill * 0.7 && down > up * 1.3) return '\\';
  return null;
}

/** Rest glyphs inside the staff. */
function restGlyph(c: Component, sp: number, lines: number[]): RestMark | null {
  const gw = cw(c);
  const gh = ch(c);
  if (gw < 0.25 * sp) return null; // bar lines, stems
  const fillRatio = c.area / (gw * gh);
  // Whole rest hangs from the second line; half rest sits on the third.
  if (fillRatio > 0.8 && gw > 0.5 * sp && gw < 1.1 * sp && gh > 0.15 * sp && gh < 0.6 * sp) {
    const hangs = Math.abs(c.y0 - lines[1]) < Math.abs(c.y1 - lines[2]);
    return { c, x: cx(c), duration: hangs ? 1 : 2, score: 0.85 };
  }
  if (gh > 1.4 * sp && gh < 3 * sp && gw < 1.0 * sp) return { c, x: cx(c), duration: 4, score: 0.75 };
  if (gh > 0.8 * sp && gh <= 1.4 * sp && gw < 0.9 * sp) return { c, x: cx(c), duration: 8, score: 0.75 };
  return null;
}

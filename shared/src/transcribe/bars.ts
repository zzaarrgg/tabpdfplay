/**
 * Bar lines from the user's taps. The user taps the first beat of bars while listening,
 * for the phrases they understand; this works out the bar lines of the whole recording.
 *
 * Only bar lines move: every note keeps its place on the timeline of ticks (arrange.ts),
 * so bars can have any length in sixteenth notes and can start between the beats found.
 *
 * 1. Each tap is put on an eighth-note position near it. Bar starts set while paused, with
 *    the cursor on a note, are exact: they go on that note, sixteenths included. A run of taps that is early or late
 *    throughout (reaction, or sound arriving late through wireless headphones) is shifted as
 *    a whole first, so that it falls on note starts.
 * 2. The usual bar length is taken from the taps (unless a time signature was asked for).
 * 3. The rest is filled in by a dynamic-programming search over all sixteenth positions: bars of
 *    the usual length cost nothing, others cost more the further off they are, and bar lines
 *    gain where the music is like the start of a tapped bar (the phrase comes back), and a
 *    little on loud or low notes and on bar starts the beat tracker heard.
 */

/** Bar lines are placed on sixteenth notes: positions below count these. */
export const SIXTEENTH = 6; // ticks
/** Positions in an eighth note: taps made while playing are only this exact. */
const EIGHTH = 2;

/** A chord on the timeline. */
export interface BarEvent {
  tick: number;
  /** Seconds into the recording. */
  time: number;
  pitches: number[];
  /** How strongly it was struck: loudness summed over its notes, low ones counting more. */
  weight: number;
}

export interface PlaceBarsInput {
  /** Runs of taps, in seconds: each run was tapped in one go. */
  taps: number[][];
  /** Bar starts set exactly, in seconds. */
  starts?: number[];
  /** Stretches left out (deleted bars), in seconds: bars end and start at their edges. */
  cuts?: [number, number][];
  events: BarEvent[];
  /** Bar starts the beat tracker heard, in seconds. */
  downbeats: number[];
  /** Ticks to cover: the first note's start and the last one's end. */
  from: number;
  to: number;
  /** Ticks per beat (a quarter, or a dotted quarter in compound time). */
  beat: number;
  /** Usual bar length in ticks, when the taps don't say; `fixed`: the user asked for it. */
  bar: number;
  fixed: boolean;
  /** Seconds to ticks and back. */
  tickAt(time: number): number;
  timeAt(tick: number): number;
  /** Whether a bar may start at a tick (not inside a triplet). */
  allowed(tick: number): boolean;
}

export interface PlacedBars {
  /** Bar lines in ticks, ascending, covering from..to. */
  lines: number[];
  /** The lines the user tapped. */
  tapped: Set<number>;
  /** The usual bar length in ticks. */
  bar: number;
}

/** Tapped lines closer than this many usual bars are one bar; further apart, taps were
 *  missed (or the phrases between weren't tapped) and bars are filled in. */
const ONE_BAR = 1.7;
/** How exactly people tap, in seconds. */
const TAP_SPREAD = 0.06;
/** Taps needed in a run to tell whether it is early or late throughout. */
const MIN_FOR_SHIFT = 4;

const COST = {
  /** A bar that isn't the usual length, and for each beat it is off by. */
  irregular: 1.2,
  perBeat: 0.5,
  /** A bar that isn't a whole number of beats. */
  halfBeat: 0.5,
  /** Nor of eighths: only next to a bar start set there. */
  sixteenth: 1.5,
};
const GAIN = { phrase: 3, accent: 0.5, downbeat: 0.3 };
/** Being like the middle of a tapped bar speaks less strongly against a bar line than being
 *  like the start of one speaks for it. */
const AGAINST = 0.4;

export function placeBars(input: PlaceBarsInput): PlacedBars {
  const { events, beat } = input;
  const at = (tick: number) => Math.round(tick / SIXTEENTH);
  const ok = (i: number) => input.allowed(i * SIXTEENTH);
  const accents = accentsByPosition(events);

  // Taps and the edges of deleted stretches are certain bar lines.
  const runs = input.taps.map((run) => snapRun(run, input, accents)).filter((r) => r.length);
  const exact = (input.starts ?? []).map((t) => at(input.tickAt(t))).filter(ok);
  const played = runs.flat().filter((i) => !exact.some((e) => Math.abs(e - i) <= EIGHTH));
  const tapped = [...new Set([...played, ...exact])].sort((a, b) => a - b);
  const edges = (input.cuts ?? []).map(([a, b]): [number, number] => [nearestOk(input.tickAt(a), ok), nearestOk(input.tickAt(b), ok)]);
  const inCut = (i: number) => edges.some(([a, b]) => i > a && i < b);
  const taps = tapped.filter((i) => !inCut(i));
  const edgeSet = new Set(edges.flat().filter((i) => !inCut(i)));
  const certain = [...new Set([...taps, ...edgeSet])].sort((a, b) => a - b);

  const usual = input.fixed ? input.bar : usualBar(tapped, beat, input.bar);
  const bar = usual / SIXTEENTH;
  const perBeat = beat / SIXTEENTH;
  const maxBar = Math.max(2 * bar, 4 * perBeat);

  const first = Math.floor(input.from / SIXTEENTH);
  const last = Math.ceil(input.to / SIXTEENTH);
  const lo = Math.min(first, certain[0] ?? first) - maxBar;
  const hi = Math.max(last, certain.at(-1) ?? last) + maxBar;
  const size = hi - lo + 1;

  // What speaks for a bar line at each position.
  const gain = new Float64Array(size);
  for (let i = lo; i <= hi; i++) gain[i - lo] = GAIN.accent * (accents.get(i) ?? 0);
  for (const d of input.downbeats) {
    const i = at(input.tickAt(d));
    if (i >= lo && i <= hi) gain[i - lo] += GAIN.downbeat;
  }
  for (const [i, g] of phraseEvidence(events, taps, bar, certain)) if (i >= lo && i <= hi) gain[i - lo] += GAIN.phrase * g;

  // Between certain lines less than ONE_BAR apart there is nothing to fill in, nor inside a
  // deleted stretch.
  const closed = new Uint8Array(size);
  const whole = new Map<number, number>(); // end -> start of such a stretch
  const close = (a: number, b: number) => {
    for (let i = a + 1; i < b; i++) closed[i - lo] = 1;
    whole.set(b, a);
  };
  for (let k = 1; k < certain.length; k++) if (certain[k] - certain[k - 1] < ONE_BAR * bar) close(certain[k - 1], certain[k]);
  for (const [a, b] of edges) if (b > a && certain.includes(a) && certain.includes(b)) close(a, b);

  const lengthCost = (from: number, to: number) => {
    const len = to - from;
    if (len === bar) return 0;
    // A short bar beside a deleted stretch is what was left of one.
    if (len < bar && (edgeSet.has(from) || edgeSet.has(to))) return 0;
    return COST.irregular + (COST.perBeat * Math.abs(len - bar)) / perBeat + (len % perBeat ? COST.halfBeat : 0) + (len % EIGHTH ? COST.sixteenth : 0);
  };

  const isCertain = new Set(certain);
  const score = new Float64Array(size).fill(-Infinity);
  // The line before each, as an index from lo; -1 for the first line.
  const back = new Int32Array(size).fill(-1);
  const startBy = Math.min(first, certain[0] ?? first);
  const endFrom = Math.max(last, certain.at(-1) ?? last);
  let lastCertain = -Infinity;
  for (let i = lo; i <= hi; i++) {
    const k = i - lo;
    if (!closed[k] && (ok(i) || isCertain.has(i))) {
      if (i <= startBy) score[k] = 0;
      const only = whole.get(i);
      if (only !== undefined) {
        score[k] = score[only - lo];
        back[k] = only - lo;
      } else {
        // Never past a certain line.
        for (let p = Math.max(lo, i - maxBar, lastCertain); p <= i - 2 * EIGHTH; p++) {
          const s = score[p - lo];
          if (s === -Infinity) continue;
          const v = s - lengthCost(p, i);
          if (v > score[k]) {
            score[k] = v;
            back[k] = p - lo;
          }
        }
        // Too little room for a bar before a certain line: join it to the bar before.
        if (score[k] === -Infinity && isCertain.has(i) && lastCertain > -Infinity) {
          score[k] = score[lastCertain - lo];
          back[k] = lastCertain - lo;
        }
      }
      score[k] += gain[k];
    }
    if (isCertain.has(i)) lastCertain = i;
  }

  let end = endFrom;
  for (let i = endFrom; i <= hi; i++) {
    // Ending bars beyond the music mustn't gain from being many: compare one line each.
    if (score[i - lo] - gain[i - lo] > score[end - lo] - gain[end - lo]) end = i;
  }
  const lines: number[] = [];
  for (let k = end - lo; k !== -1; k = back[k]) lines.push((k + lo) * SIXTEENTH);
  lines.reverse();
  return { lines, tapped: new Set(taps.map((i) => i * SIXTEENTH)), bar: usual };
}

function nearestOk(tick: number, ok: (i: number) => boolean): number {
  const i = Math.round(tick / SIXTEENTH);
  if (ok(i)) return i;
  return Math.abs(tick / SIXTEENTH - (i - 1)) < Math.abs(tick / SIXTEENTH - (i + 1)) ? i - 1 : i + 1;
}

/** How strongly notes are struck at each position, from -1 (nothing) to 1, against the piece. */
function accentsByPosition(events: BarEvent[]): Map<number, number> {
  const sorted = events.map((e) => e.weight).sort((a, b) => a - b);
  const strong = sorted[Math.floor(sorted.length * 0.9)] || 1;
  const out = new Map<number, number>();
  for (const e of events) {
    if (e.tick % SIXTEENTH) continue;
    out.set(e.tick / SIXTEENTH, Math.min(1, e.weight / strong));
  }
  return out;
}

/** The whole run shifted so its taps fall on note starts, if it is long enough to tell. */
function shiftOf(run: number[], events: BarEvent[]): number {
  if (run.length < MIN_FOR_SHIFT) return 0;
  const strong = Math.max(...events.map((e) => e.weight), 1e-6);
  let best = 0;
  let bestScore = -Infinity;
  for (let ms = -150; ms <= 300; ms += 10) {
    const d = ms / 1000;
    let s = -run.length * 0.15 * (d / 0.1) ** 2;
    for (const t of run) {
      let hit = 0;
      for (const e of events) {
        const off = e.time - (t - d);
        if (Math.abs(off) < 0.12) hit = Math.max(hit, (0.5 + (0.5 * e.weight) / strong) * Math.exp(-((off / 0.035) ** 2) / 2));
      }
      s += hit;
    }
    if (s > bestScore) {
      bestScore = s;
      best = d;
    }
  }
  return best;
}

/** The positions, on eighth notes, meant by a run of taps. */
function snapRun(run: number[], input: PlaceBarsInput, accents: Map<number, number>): number[] {
  const times = [...run].sort((a, b) => a - b);
  const shift = shiftOf(times, input.events);
  const perBeat = input.beat / SIXTEENTH;
  type State = { i: number; score: number; back: State | null };
  let states: State[] = [];
  for (const time of times) {
    const t = time - shift;
    const pos = input.tickAt(t) / SIXTEENTH;
    // Tapping accuracy in positions, here.
    const spread = Math.max(0.3, (input.tickAt(t + TAP_SPREAD) - input.tickAt(t - TAP_SPREAD)) / 2 / SIXTEENTH);
    const next: State[] = [];
    for (let i = (Math.floor(pos / EIGHTH) - 1) * EIGHTH; i <= (Math.ceil(pos / EIGHTH) + 1) * EIGHTH; i += EIGHTH) {
      if (!input.allowed(i * SIXTEENTH)) continue;
      const own = -(((pos - i) / spread) ** 2) / 2 + 0.7 * (accents.get(i) ?? 0) - (i % perBeat ? 0.3 : 0);
      let best: State | null = null;
      let score = -Infinity;
      for (const s of states) {
        if (s.i >= i) continue;
        const v = s.score - ((i - s.i) % perBeat ? 0.6 : 0);
        if (v > score) {
          score = v;
          best = s;
        }
      }
      if (states.length && !best) continue;
      next.push({ i, score: own + (best ? score : 0), back: best });
    }
    // A tap with nowhere to go (a double tap) is left out.
    if (next.length) states = next;
  }
  if (!states.length) return [];
  const out: number[] = [];
  for (let s: State | null = states.reduce((a, b) => (b.score > a.score ? b : a)); s; s = s.back) out.push(s.i);
  return out.reverse();
}

/** The bar length (ticks, whole beats) that best explains the gaps between tapped lines. */
function usualBar(tapped: number[], beat: number, fallback: number): number {
  const compound = beat % 24 !== 0;
  // Further apart than two of the longest bars says nothing.
  const gaps = tapped.slice(1).map((i, k) => (i - tapped[k]) * SIXTEENTH).filter((g) => g <= 2 * (compound ? 4 : 7) * beat);
  if (gaps.length < 2) return fallback;
  let best = fallback;
  let bestCost = Infinity;
  for (let n = compound ? 2 : 1; n <= (compound ? 4 : 7); n++) {
    const len = n * beat;
    // A gap of two bars is a missed tap.
    const cost = gaps.reduce((s, g) => s + Math.min(1.5, Math.abs(g - len) / beat, 0.5 + Math.abs(g - 2 * len) / beat), 0);
    if (cost < bestCost - 1e-9 || (Math.abs(cost - bestCost) < 1e-9 && Math.abs(len - fallback) < Math.abs(best - fallback))) {
      best = len;
      bestCost = cost;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Tapped phrases that come back

/** Chords compared before and after a possible bar line. */
const AFTER = 10;
const BEFORE = 4;
/** How alike two places must be (0-1) to count as the same phrase. */
const ALIKE = 0.5;

/** How alike two chords are: shared pitches, 0-1. */
function alike(a: number[], b: number[]): number {
  let both = 0;
  for (const p of a) if (b.includes(p)) both++;
  return (2 * both) / (a.length + b.length);
}

/** How alike the music is going on from chords a and b (dir 1) or leading up to them (-1),
 *  over n chords: an alignment that allows for notes missed or heard extra. 0-1. */
function alikeAlong(events: BarEvent[], a: number, b: number, dir: 1 | -1, n: number): number {
  const width = n + 2;
  let prev = new Float64Array(width + 1);
  for (let j = 1; j <= width; j++) prev[j] = -0.25 * j;
  let best = 0;
  for (let i = 1; i <= n; i++) {
    const row = new Float64Array(width + 1);
    row[0] = -0.25 * i;
    const x = events[a + dir * i];
    if (!x) break;
    best = row[0];
    for (let j = 1; j <= width; j++) {
      const y = events[b + dir * j];
      const s = y ? alike(x.pitches, y.pitches) : 0;
      row[j] = Math.max(prev[j - 1] + (s > 0 ? s : -0.3), prev[j] - 0.25, row[j - 1] - 0.25);
      if (row[j] > best) best = row[j];
    }
    prev = row;
  }
  return Math.max(0, best) / n;
}

/**
 * Where tapped phrases come back. Every chord outside the tapped bars is compared, with the
 * chords around it, to every chord inside them. If it is most like one on a tapped bar line,
 * that speaks for a bar line there; if it is more like one elsewhere in a bar, against.
 * Returns evidence from -1 to 1 by position.
 */
function phraseEvidence(events: BarEvent[], taps: number[], bar: number, certain: number[]): Map<number, number> {
  const out = new Map<number, number>();
  if (!taps.length) return out;
  // Chords within tapped bars, and whether each is on a bar line.
  const onLine = new Set(taps);
  const bars = certain.slice(1).flatMap((b, k): [number, number][] => {
    const a = certain[k];
    return onLine.has(a) && b - a < ONE_BAR * bar ? [[a * SIXTEENTH, b * SIXTEENTH]] : [];
  });
  const known: { e: number; line: boolean }[] = [];
  const isKnown = new Uint8Array(events.length);
  events.forEach((ev, e) => {
    const line = onLine.has(ev.tick / SIXTEENTH);
    if (!line && !bars.some(([a, b]) => ev.tick >= a && ev.tick < b)) return;
    known.push({ e, line });
    isKnown[e] = 1;
  });
  events.forEach((ev, e) => {
    if (isKnown[e]) return;
    let line = 0;
    let other = 0;
    for (const k of known) {
      const here = alike(events[k.e].pitches, ev.pitches);
      if (here < 0.4) continue;
      const s = (2 * here + AFTER * alikeAlong(events, k.e, e, 1, AFTER) + BEFORE * alikeAlong(events, k.e, e, -1, BEFORE)) / (2 + AFTER + BEFORE);
      if (k.line) line = Math.max(line, s);
      else other = Math.max(other, s);
    }
    const s = Math.max(line, other);
    if (s < ALIKE) return;
    const i = Math.round(ev.tick / SIXTEENTH);
    const v = (line >= other ? 1 : -AGAINST) * Math.min(1, (s - ALIKE) / 0.3 + 0.3) * Math.min(1, 0.3 + Math.abs(line - other) / 0.15);
    const old = out.get(i);
    if (old === undefined || Math.abs(v) > Math.abs(old)) out.set(i, v);
  });
  return out;
}

/**
 * Bar lines from the user's markers. The user says where bars start: by tapping the first
 * beat of bars while listening, or exactly on a note while paused. This works out the bar
 * lines of the whole recording.
 *
 * Only bar lines move: every note keeps its place on the timeline of ticks (arrange.ts),
 * so bars can have any length in sixteenth notes and can start between the beats found.
 *
 * A marker changes only the bar it is put in and those after it, up to the next marker:
 * - Before the first marker the bars are those written without any.
 * - From each marker, bars of the usual length follow one another to the next. The last one
 *   has whatever length is left, and is given as `odd` for the user to check. A bar that
 *   would be shorter than a beat is joined to the one before: the marker moved its bar line.
 *
 * Taps are only so exact, so each is put on an eighth-note position near it. A run that is
 * early or late throughout (reaction, or sound arriving late through wireless headphones) is
 * shifted as a whole first, so that it falls on note starts. As that depends on the whole
 * run, it is done once: `taps` and `lengths` in the answer are to be given back as
 * `placedTaps` and `lengths` next time, so that later changes can't move them.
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
  /** How strongly it was struck: loudness summed over its notes, low ones counting more. */
  weight: number;
}

/** From the marker at `at` (seconds) on, bars are usually `ticks` long. */
export interface BarLength {
  at: number;
  ticks: number;
}

export interface PlaceBarsInput {
  /** Runs of taps as made, in seconds: each run was tapped in one go. */
  taps: number[][];
  /** Earlier taps, as placed then, in seconds. */
  placedTaps?: number[];
  /** Bar starts set exactly, in seconds. */
  starts?: number[];
  /** Usual bar lengths taken from earlier taps; not used if `fixed`. */
  lengths?: BarLength[];
  /** Stretches left out (deleted bars), in seconds: bars end and start at their edges. */
  cuts?: [number, number][];
  events: BarEvent[];
  /** Ticks to cover: the first note's start and the last one's end. */
  from: number;
  to: number;
  /** Ticks per beat (a quarter, or a dotted quarter in compound time). */
  beat: number;
  /** Usual bar length in ticks, unless taps say otherwise; `fixed`: the user asked for it. */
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
  /** The lines the user marked. */
  tapped: Set<number>;
  /** Bars (by the tick they start at) that aren't the usual length there, and that length. */
  odd: Map<number, number>;
  /** The usual bar length in ticks after the last marker. */
  bar: number;
  /** All taps as now placed, and the usual lengths, with any that these taps gave. */
  taps: number[];
  lengths: BarLength[];
}

/** How exactly people tap, in seconds. */
const TAP_SPREAD = 0.06;
/** Taps needed in a run to tell whether it is early or late throughout. */
const MIN_FOR_SHIFT = 4;

export function placeBars(input: PlaceBarsInput): PlacedBars {
  const { events, beat } = input;
  const at = (time: number) => Math.round(input.tickAt(time) / SIXTEENTH);
  const ok = (i: number) => input.allowed(i * SIXTEENTH);
  const ascending = (list: number[]) => [...new Set(list)].sort((a, b) => a - b);
  const accents = accentsByPosition(events);

  const exact = (input.starts ?? []).map(at).filter(ok);
  const runs = input.taps
    .map((run) => snapRun(run, input, accents).filter((i) => !exact.some((e) => Math.abs(e - i) <= EIGHTH)))
    .filter((r) => r.length);
  const taps = ascending([...(input.placedTaps ?? []).map(at).filter(ok), ...runs.flat()]);

  const edges = (input.cuts ?? []).map(([a, b]): [number, number] => [nearestOk(at(a), ok), nearestOk(at(b), ok)]);
  const inCut = (i: number) => edges.some(([a, b]) => i > a && i < b);
  const markers = ascending([...taps, ...exact]).filter((i) => !inCut(i));

  const given = input.fixed ? [] : (input.lengths ?? []).filter((l) => l.ticks > 0 && l.ticks % beat === 0);
  const lengths = new Lengths(input.bar, given.map((l) => [at(l.at), l.ticks]));
  if (!input.fixed) {
    const fresh = new Set(runs.flat());
    for (const run of runs) {
      if (run.length < 3) continue;
      // The bars after a marker that was there before this run stay as they are.
      const next = markers.find((i) => i > run[0] && !fresh.has(i));
      lengths.set(run[0], next, usualBar(run, beat, lengths.at(run[0])));
    }
  }

  // Deleted stretches have bar lines at their edges, so that nothing beside them is lost;
  // but not before the first marker, where no bar may change.
  const start = markers[0] ?? Infinity;
  const deleted = new Map(edges.filter(([a, b]) => b > a && a >= start));
  const certain = ascending([...markers, ...[...deleted].flat().filter((i) => !inCut(i))]);

  const first = Math.floor(input.from / SIXTEENTH);
  const last = Math.ceil(input.to / SIXTEENTH);
  const lines: number[] = [];
  const odd = new Map<number, number>();
  /** Bars from `from` up to the certain line `to`, or without one until the music ends. */
  const fill = (from: number, to: number | undefined, ticks: number) => {
    const bar = ticks / SIXTEENTH;
    const own = [from];
    const until = to ?? last;
    // A line that would be inside a triplet moves, but not those after it.
    for (let i = from + bar; i < until; i += bar) {
      const line = nearestOk(i, ok);
      if (line < until) own.push(line);
    }
    if (to !== undefined && own.length > 1 && to - own[own.length - 1] < beat / SIXTEENTH) own.pop();
    own.push(to ?? nearestOk(from + Math.ceil((last - from) / bar) * bar, ok));
    for (let k = 1; k < own.length; k++) if (own[k] - own[k - 1] !== bar) odd.set(own[k - 1] * SIXTEENTH, ticks);
    lines.push(...own.slice(0, -1));
    return own[own.length - 1];
  };

  const usual = input.bar / SIXTEENTH;
  const opening = Math.floor(first / usual) * usual;
  let end = opening < start ? fill(opening, certain[0], input.bar) : start;
  certain.forEach((i, k) => {
    const next = certain[k + 1];
    end = next ?? i;
    // A deleted stretch is one bar, which is then left out.
    if (next !== undefined && deleted.get(i) === next) lines.push(i);
    else if (next !== undefined || i < last) end = fill(i, next, lengths.at(i));
  });
  lines.push(end);

  const seconds = (i: number) => input.timeAt(i * SIXTEENTH);
  return {
    lines: lines.map((i) => i * SIXTEENTH),
    tapped: new Set(markers.map((i) => i * SIXTEENTH)),
    odd,
    bar: lengths.at(markers[markers.length - 1] ?? first),
    taps: taps.map(seconds),
    lengths: input.fixed ? (input.lengths ?? []) : lengths.list().map(([i, ticks]) => ({ at: seconds(i), ticks })),
  };
}

/** The usual bar length (ticks) from some positions on. */
class Lengths {
  private changes: [number, number][];
  private readonly usual: number;

  constructor(usual: number, changes: [number, number][]) {
    this.usual = usual;
    this.changes = [...changes].sort((a, b) => a[0] - b[0]);
  }

  at(i: number): number {
    return this.changes.filter(([from]) => from <= i).pop()?.[1] ?? this.usual;
  }

  /** Bars are `ticks` long from `from` until `to` (or the end), and from there as before. */
  set(from: number, to: number | undefined, ticks: number): void {
    const before = this.changes.filter(([i]) => i < from);
    const after = to === undefined ? [] : [[to, this.at(to)] as [number, number], ...this.changes.filter(([i]) => i > to)];
    this.changes = [...before, [from, ticks], ...after];
  }

  /** The changes, without any that change nothing. */
  list(): [number, number][] {
    return this.changes.filter(([, ticks], k) => ticks !== (k ? this.changes[k - 1][1] : this.usual));
  }
}

/** The nearest position to `i` where a bar may start (a triplet is a beat long). */
function nearestOk(i: number, ok: (i: number) => boolean): number {
  for (let d = 0; d <= 4; d++) {
    if (ok(i - d)) return i - d;
    if (ok(i + d)) return i + d;
  }
  return i;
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

/**
 * The user's edits, kept per bar under a lasting bar ID rather than per line, so they
 * survive bars being deleted, lines re-flowing and pages breaking differently.
 *
 * A bar's ID is "<source>:<bar>": the source's position in the document, then the bar's
 * index in that file as first read (images, PDFs, Guitar Pro / MusicXML) or "t" and the
 * time it starts in the recording (audio / video, whose bars are re-counted).
 */
import { beatLength, recutBar, type Bar, type ParsedSystem, type PlacedBar } from '@tabpdfplay/shared';
import type { SystemRef } from '../ingest/analyse';
import { moveBeats } from '../editor/edits';

export type BarEdits = Record<string, Bar>;

export function barId(source: number, bar: number | string): string {
  return `${source}:${bar}`;
}

/** The source and in-file bar of an ID, if it is a numbered (non-recording) bar. */
export function parseBarId(id: string | undefined): { source: number; bar: number } | null {
  const m = id?.match(/^(\d+):(\d+)$/);
  return m ? { source: Number(m[1]), bar: Number(m[2]) } : null;
}

export function sourceOfBarId(id: string): number {
  return Number(id.slice(0, id.indexOf(':')));
}

/** ID of bar `i` of a line (lines read with more bars than were found get extra IDs). */
export function barIdAt(sys: SystemRef, i: number): string {
  return sys.barIds?.[i] ?? `${sys.barIds?.[0] ?? `line${sys.index}`}+${i}`;
}

/** Whether two bars are written the same, wherever their beats are drawn. */
const same = (a: Bar | undefined, b: Bar | undefined) => {
  const text = (bar: Bar | undefined) => JSON.stringify(bar && { ...bar, beats: bar.beats.map((x) => ({ ...x, x: 0 })) });
  return text(a) === text(b);
};

/** A line as read with the user's edits on top, or null if none of its bars is edited. */
export function applyEdits(sys: SystemRef, read: ParsedSystem, edits: BarEdits): ParsedSystem | null {
  let changed = false;
  const bars = read.bars.map((bar, i) => {
    const e = edits[barIdAt(sys, i)];
    if (!e) return bar;
    changed = true;
    return e;
  });
  return changed ? { bars } : null;
}

/** `edits` after the user changed a line from `read` (as read) to `next`: bars that now
 *  differ from how they were read are kept, others dropped. */
export function recordEdits(sys: SystemRef, read: ParsedSystem, next: ParsedSystem, edits: BarEdits): BarEdits {
  const out = { ...edits };
  next.bars.forEach((bar, i) => {
    const id = barIdAt(sys, i);
    if (same(bar, read.bars[i])) delete out[id];
    else out[id] = bar;
  });
  return out;
}

/** Edits from projects saved before they were kept per bar (whole edited lines). */
export function editsFromLines(systems: SystemRef[], read: (index: number) => ParsedSystem, lines: Record<number, ParsedSystem>): BarEdits {
  let out: BarEdits = {};
  for (const [key, line] of Object.entries(lines)) {
    const sys = systems[Number(key)];
    if (sys && line?.bars) out = recordEdits(sys, read(sys.index), line, out);
  }
  return out;
}

/** Each bar of some lines as read, by ID. */
export function barsById(systems: SystemRef[], read: (sys: SystemRef, k: number) => ParsedSystem | undefined): Map<string, Bar> {
  const out = new Map<string, Bar>();
  systems.forEach((sys, k) => read(sys, k)?.bars.forEach((bar, i) => out.set(barIdAt(sys, i), bar)));
  return out;
}

/**
 * Edits after a source was redrawn. Its edited bars that are still there have their beats
 * moved to match the new drawing; ones deleted are kept as they were, for if the bar is
 * restored. With `drop`, the source's edits are dropped (its bars were re-counted or
 * re-fretted). Returns the new edits and how many were dropped.
 */
export function carryEdits(
  edits: BarEdits,
  source: number,
  before: Map<string, Bar>,
  after: Map<string, Bar>,
  drop: boolean,
): { edits: BarEdits; dropped: number } {
  const out: BarEdits = {};
  let dropped = 0;
  for (const [id, bar] of Object.entries(edits)) {
    if (sourceOfBarId(id) !== source) out[id] = bar;
    else if (drop) dropped++;
    else {
      const was = before.get(id);
      const now = after.get(id);
      out[id] = was && now ? moveBeats(bar, was, now) : bar;
    }
  }
  return { edits: out, dropped };
}

/** A recording's bars as drawn, with their IDs and places on its timeline (ticks). */
export type DrawnBar = PlacedBar & { id: string };

/**
 * Edits after a recording's bar lines moved. Bars still where they were keep their edits as
 * carryEdits does; where an edited bar was divided up differently, its edited notes are
 * written into the new bars. Bars that can't be (a bar line now inside a tuplet, or more
 * beats than fit the bar) lose their edits: `dropped` counts them. `beat`: ticks per beat.
 */
export function recutEdits(
  edits: BarEdits,
  source: number,
  before: DrawnBar[],
  after: DrawnBar[],
  beat: number,
): { edits: BarEdits; dropped: number } {
  const known = new Set(before.map((b) => b.id));
  const out: BarEdits = {};
  for (const [id, bar] of Object.entries(edits)) {
    // Other sources' edits, and those of deleted bars (for if they are restored).
    if (sourceOfBarId(id) !== source || !known.has(id)) out[id] = bar;
  }
  const edited = before.map((b) => (edits[b.id] ? { ...b, bar: edits[b.id], read: b.bar } : b));
  const lost = new Set<string>();
  for (const now of after) {
    const was = before.findIndex((b) => b.start === now.start && b.end === now.end);
    if (was >= 0) {
      if (edits[before[was].id]) out[now.id] = moveBeats(edited[was].bar, before[was].bar, now.bar);
      continue;
    }
    const touched = before.filter((b) => edits[b.id] && b.end > now.start && b.start < now.end);
    if (!touched.length) continue;
    const beats = recutBar(edited, now.start, now.end, beat);
    if (!beats) {
      for (const b of touched) lost.add(b.id);
      continue;
    }
    // Nothing to keep if the edits were all in the part of the bars now elsewhere.
    if (JSON.stringify(beats) === JSON.stringify(recutBar(before, now.start, now.end, beat))) continue;
    out[now.id] = { ...now.bar, beats: beats.map((b, i) => ({ ...b, x: xAt(now.bar, startOf(beats, i)) })) };
  }
  return { edits: out, dropped: lost.size };
}

/** When beat i starts, in whole notes from the start of the bar. */
const startOf = (beats: Bar['beats'], i: number) => beats.slice(0, i).reduce((t, b) => t + beatLength(b), 0);

/** Where a time (whole notes into the bar) falls across a bar as drawn. */
function xAt(drawn: Bar, time: number): number {
  let t = 0;
  for (const [i, b] of drawn.beats.entries()) {
    const len = beatLength(b);
    if (time < t + len - 1e-6) return b.x + (Math.max(0, time - t) / len) * ((drawn.beats[i + 1]?.x ?? 1) - b.x);
    t += len;
  }
  return 1;
}

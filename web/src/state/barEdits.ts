/**
 * The user's edits, kept per bar under a lasting bar ID rather than per line, so they
 * survive bars being deleted, lines re-flowing and pages breaking differently.
 *
 * A bar's ID is "<source>:<bar>": the source's position in the document, then the bar's
 * index in that file as first read (images, PDFs, Guitar Pro / MusicXML) or "t" and the
 * time it starts in the recording (audio / video, whose bars are re-counted).
 */
import type { Bar, ParsedSystem } from '@tabpdfplay/shared';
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

const same = (a: Bar | undefined, b: Bar | undefined) => JSON.stringify(a) === JSON.stringify(b);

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

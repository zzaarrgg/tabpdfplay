import { barLength, fraction, type Bar, type ParseResponse } from '@tabpdfplay/shared';
import type { SystemRef } from '../ingest/analyse';
import type { Tuning } from './tuning';

/** One bar of the document: where it is on the page plus its parsed content. */
export interface ScoreBar {
  /** Document-wide bar index (0-based). */
  index: number;
  /** Lasting ID (state/barEdits.ts). */
  id?: string;
  system: number;
  page: number;
  x0: number;
  x1: number;
  /** Parsed content, or null if this system hasn't been parsed (or failed). */
  bar: Bar | null;
  /** Time signature in effect for this bar (carried over from earlier bars). */
  timeSignature: [number, number];
  /** Why this bar needs checking, if it does. */
  problem: string | null;
  /** How sure the reader was (0-1), when it says. */
  confidence?: number;
  /** Read with low confidence and not yet accepted or checked; 'checking' while Claude reads it. */
  review?: 'low' | 'checking';
  /** Section title starting at this bar (recordings and score files). */
  section?: string;
  /** This bar starts a new page (recordings and score files). */
  pageBreak?: boolean;
  /** This bar starts a new line, set by the user (recordings and score files). */
  lineBreak?: boolean;
  /** The user tapped this bar's first beat (recordings). */
  tapped?: boolean;
}

export interface Score {
  /** Starting tempo in quarter-note BPM (from the image, or 120). */
  tempo: number;
  bars: ScoreBar[];
  /** String tuning, string 1 (top line) first; standard if absent. */
  tuning?: Tuning;
}

const DEFAULT_TIME: [number, number] = [4, 4];
const DEFAULT_TEMPO = 120;

/** The time signature in effect in each bar: each one given carries on to the bars after it. */
export function carryTimes(bars: (Bar | null)[]): [number, number][] {
  let ts = DEFAULT_TIME;
  return bars.map((b) => (ts = b?.timeSignature ?? ts));
}

/** Join per-system parse results into one document-wide list of bars, carrying the time
 *  signature across systems and flagging bars whose rhythm doesn't fill it. */
export function assembleScore(systems: SystemRef[], results: (ParseResponse | undefined)[]): Score {
  const bars: ScoreBar[] = [];
  let ts = DEFAULT_TIME;
  let tempo: number | null = null;

  for (const s of systems) {
    const parsed = results[s.index]?.system.bars ?? null;
    const countMismatch = parsed && parsed.length !== s.bars.length;

    s.bars.forEach((box, i) => {
      const bar = parsed?.[i] ?? null;
      ts = bar?.timeSignature ?? ts;
      tempo ??= bar?.tempo ?? null;

      let problem: string | null = null;
      if (countMismatch) {
        problem = `this line has ${s.bars.length} bars but ${parsed.length} were read`;
      } else if (bar) {
        const len = barLength(bar);
        const want = ts[0] / ts[1];
        if (Math.abs(len - want) > 1e-6) {
          problem = `beats add up to ${fraction(len)} but the time signature is ${ts[0]}/${ts[1]}`;
        }
      }

      bars.push({
        index: s.firstBar + i,
        id: s.barIds?.[i],
        system: s.index,
        page: s.page,
        x0: box.x0,
        x1: box.x1,
        bar,
        timeSignature: ts,
        problem,
      });
    });
  }

  return { tempo: tempo ?? DEFAULT_TEMPO, bars };
}

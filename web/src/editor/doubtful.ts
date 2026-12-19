/**
 * Places to check in a transcription, in order, for stepping through them (N): bars whose
 * beats don't add up, and notes shaded as doubtful (Show confidence) or quiet (Show
 * velocity) — what the tab shows as worth a look.
 */
import type { ScoreBar } from '../model/score';
import { loudnessOf, type NoteShading } from '../playback/toAlphaTab';

/** A bar (beat null) or a note to check. */
export interface Mark {
  bar: number;
  beat: number | null;
  string: number | null;
  why: string;
}

/** Notes less likely than this to have been played count as doubtful (they show reddish). */
export const DOUBTFUL_CHANCE = 0.5;
/** Notes quieter than this, against the piece (0-1), count as quiet (they show light grey). */
export const QUIET = 0.15;

/**
 * The marks in `groups` of bars (each the bars of one file, whose notes' loudness is judged
 * against each other), in document order.
 */
export function marksToCheck(groups: ScoreBar[][], shown: NoteShading): Mark[] {
  const marks: Mark[] = [];
  for (const bars of groups) {
    const notes = bars.flatMap((b) => b.bar?.beats.flatMap((bt) => bt.notes.filter((n) => !n.tie)) ?? []);
    const loud = shown.loudness ? loudnessOf(notes) : () => undefined;
    for (const b of bars) {
      if (b.problem) marks.push({ bar: b.index, beat: null, string: null, why: b.problem });
      b.bar?.beats.forEach((beat, j) => {
        for (const n of beat.notes) {
          if (n.tie) continue;
          const l = loud(n);
          if (shown.confidence && n.chance !== undefined && n.chance < DOUBTFUL_CHANCE) {
            marks.push({ bar: b.index, beat: j, string: n.string, why: `probably not played (${Math.round(n.chance * 100)}% likely)` });
          } else if (l !== undefined && l < QUIET && n.playVelocity === undefined) {
            marks.push({ bar: b.index, beat: j, string: n.string, why: 'heard quietly' });
          }
        }
      });
    }
  }
  return marks.sort((a, b) => a.bar - b.bar || (a.beat ?? -1) - (b.beat ?? -1) || (a.string ?? 0) - (b.string ?? 0));
}

/** The mark after (`dir` 1) or before (-1) a place, going round at the ends. */
export function stepMark(marks: Mark[], at: { bar: number; beat: number | null; string?: number | null } | null, dir: 1 | -1): Mark | null {
  if (!marks.length) return null;
  if (!at) return dir > 0 ? marks[0] : marks[marks.length - 1];
  const cmp = (m: Mark) => m.bar - at.bar || (m.beat ?? -1) - (at.beat ?? -1) || (m.string ?? 0) - (at.string ?? 0);
  const next = dir > 0 ? marks.find((m) => cmp(m) > 0) : marks.findLast((m) => cmp(m) < 0);
  return next ?? (dir > 0 ? marks[0] : marks[marks.length - 1]);
}

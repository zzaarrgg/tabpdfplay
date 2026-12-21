/**
 * Deleting bars, section titles and page breaks for Guitar Pro / MusicXML files.
 *
 * Changes are kept by each bar's index in the file as read (never renumbered), so they
 * stay put however many are added or taken away. They are applied to a fresh copy of the
 * file's score each time it is drawn: titles and repeat signs are set on the alphaTab
 * model, then the score goes through alphaTab's JSON form with the deleted bars left
 * out of every track, and back, which rebuilds the links between bars, beats and ties.
 * (alphaTab has no way to remove a bar in place.)
 */
import * as alphaTab from '@coderline/alphatab';
import type { Bar, Note } from '@tabpdfplay/shared';
import { carryTimes } from '../model/score';
import { fillVoice } from '../playback/toAlphaTab';

const { model } = alphaTab;

export interface BarChanges {
  /** Bars (index in the file) deleted. */
  deleted?: number[];
  /** Section titles set by the user, by bar; '' removes the file's own title there. */
  sections?: Record<number, string>;
  /** Bars (index in the file) that start a new page. */
  pageBreaks?: number[];
  /** Bars (index in the file) that start a new line. */
  lineBreaks?: number[];
}

export interface ChangedScore {
  score: alphaTab.model.Score;
  /** Index in the file of each bar kept, in order. */
  kept: number[];
  /** Bars (index in `score`) that start a new page. */
  pageBreaks: Set<number>;
  /** Bars (index in `score`) the user started a new line with. */
  lineBreaks: Set<number>;
}

/** The text shown for a bar's section, if it starts one. */
export function sectionText(mb: alphaTab.model.MasterBar): string | undefined {
  const s = mb.section;
  if (!s) return undefined;
  return s.text.trim() || s.marker.trim() || undefined;
}

export function hasBarChanges(c: BarChanges | undefined): boolean {
  return !!c && (!!c.deleted?.length || !!c.pageBreaks?.length || !!c.lineBreaks?.length || Object.keys(c.sections ?? {}).length > 0);
}

/**
 * Apply `changes` to `score` (which is changed: pass a freshly read copy). Notes held over
 * from a deleted bar are struck afresh; a title, repeat start or tempo change in a deleted
 * stretch moves to the bar after it, and a repeat end to the bar before it.
 */
export function applyBarChanges(score: alphaTab.model.Score, changes: BarChanges = {}, settings = new alphaTab.Settings()): ChangedScore {
  const count = score.masterBars.length;
  const valid = (i: number) => Number.isInteger(i) && i >= 0 && i < count;

  for (const [key, title] of Object.entries(changes.sections ?? {})) {
    const mb = score.masterBars[Number(key)];
    if (!mb) continue;
    if (!title.trim()) mb.section = null;
    else {
      const marker = mb.section?.marker ?? '';
      mb.section = new model.Section();
      mb.section.marker = marker;
      mb.section.text = title.trim();
    }
  }

  const deleted = new Set((changes.deleted ?? []).filter(valid));
  if (deleted.size >= count) throw new Error('Every bar of this file has been deleted.');
  const kept = score.masterBars.map((_, i) => i).filter((i) => !deleted.has(i));

  // Each stretch of deleted bars hands on what the music after it still needs.
  for (let a = 0; a < count; a++) {
    if (!deleted.has(a)) continue;
    let b = a;
    while (deleted.has(b + 1)) b++;
    carryAcross(score, a, b);
    a = b;
  }

  const newIndex = new Map(kept.map((orig, k) => [orig, k]));
  const remap = (xs: Iterable<number>) => [...xs].flatMap((i) => (newIndex.has(i) ? [newIndex.get(i)!] : []));
  const pageBreaks = new Set(remap((changes.pageBreaks ?? []).filter(valid)).filter((k) => k > 0));
  const userLines = new Set(remap((changes.lineBreaks ?? []).filter(valid)).filter((k) => k > 0));
  const lineBreaks = score.tracks.map((t) => new Set([...remap(t.lineBreaks ?? []), ...pageBreaks, ...userLines]));

  let out = score;
  if (deleted.size) {
    const json = alphaTab.model.JsonConverter.scoreToJsObject(score)!;
    const keep = <T,>(xs: T[]) => kept.map((i) => xs[i]);
    json.set('masterbars', keep(json.get('masterbars') as unknown[]));
    // The file's own layout hints count bars; they no longer fit.
    json.delete('systemslayout');
    for (const track of json.get('tracks') as Map<string, unknown>[]) {
      track.delete('linebreaks');
      track.delete('systemslayout');
      for (const staff of track.get('staves') as Map<string, unknown>[]) staff.set('bars', keep(staff.get('bars') as unknown[]));
    }
    unlinkMissingNotes(json);
    out = alphaTab.model.JsonConverter.jsObjectToScore(json, settings);
  }
  out.tracks.forEach((t, i) => {
    t.lineBreaks = lineBreaks[i].size ? lineBreaks[i] : undefined;
  });
  return { score: out, kept, pageBreaks, lineBreaks: userLines };
}

/**
 * Write the user's edited bars into `score` (which is changed: pass a fresh copy), so it can
 * be drawn with them. `staffOf` finds the staff the tab is read from, `read` is its bars as
 * read and `edits` the edited ones (by index; others undefined). Bars not edited keep all the
 * file has, also what our own bars leave out, except ties from notes that are gone.
 */
export function applyBarEdits(
  score: alphaTab.model.Score,
  staffOf: (score: alphaTab.model.Score) => alphaTab.model.Staff,
  read: Bar[],
  edits: (Bar | undefined)[],
  settings = new alphaTab.Settings(),
): alphaTab.model.Score {
  if (!edits.some(Boolean)) return score;
  const bars = read.map((b, i) => edits[i] ?? b);
  const before = carryTimes(read);
  const now = carryTimes(bars);
  const staff = staffOf(score);
  score.masterBars.forEach((mb, i) => {
    if (now[i].join() !== before[i].join()) {
      [mb.timeSignatureNumerator, mb.timeSignatureDenominator] = now[i];
      mb.timeSignatureCommon = false;
    }
    const { tempo } = bars[i];
    if (tempo !== read[i].tempo) {
      mb.tempoAutomations = tempo ? [model.Automation.buildTempoAutomation(false, 0, tempo, 2)] : [];
    }
  });

  const lastOnString = new Map<number, Note>();
  bars.forEach((bar, i) => {
    const voice = staff.bars[i].voices[0];
    if (edits[i]) {
      voice.beats = [];
      fillVoice(voice, bar, now[i], lastOnString);
      return;
    }
    const tied = edits[i - 1] ? new Map(lastOnString) : null;
    for (const b of bar.beats) for (const n of b.notes) lastOnString.set(n.string, n);
    if (!tied) return;
    // Notes held over from the edited bar, if what they were held from has changed: struck.
    const seen = new Set<number>();
    for (const beat of voice.beats) {
      for (const n of beat.notes) {
        const string = 7 - n.string;
        const from = tied.get(string);
        if (n.isTieDestination && !seen.has(string) && (!from || from.dead || from.fret !== n.fret)) n.isTieDestination = false;
        seen.add(string);
      }
    }
  });

  const json = alphaTab.model.JsonConverter.scoreToJsObject(score)!;
  unlinkMissingNotes(json);
  const out = alphaTab.model.JsonConverter.jsObjectToScore(json, settings);
  out.tracks.forEach((t, i) => (t.lineBreaks = score.tracks[i].lineBreaks));
  return out;
}

/** Keys by which a note in alphaTab's JSON points at another (ties, slurs, slides, hammer-ons). */
const NOTE_LINKS = [
  'tiedestinationnoteid',
  'tieoriginnoteid',
  'slurdestinationnoteid',
  'sluroriginnoteid',
  'hammerpulloriginnoteid',
  'hammerpulldestinationnoteid',
  'slidetargetnoteid',
  'slideoriginnoteid',
];

/** Drop links to notes that are no longer in the score (they were in deleted bars). */
function unlinkMissingNotes(json: Map<string, unknown>): void {
  type Obj = Map<string, unknown>;
  const list = (o: Obj, key: string) => (o.get(key) as Obj[] | undefined) ?? [];
  const notes: Obj[] = [];
  for (const track of list(json, 'tracks'))
    for (const staff of list(track, 'staves'))
      for (const bar of list(staff, 'bars'))
        for (const voice of list(bar, 'voices')) for (const beat of list(voice, 'beats')) notes.push(...list(beat, 'notes'));
  const ids = new Set(notes.map((n) => n.get('id')));
  for (const n of notes) for (const key of NOTE_LINKS) if (n.has(key) && !ids.has(n.get(key))) n.delete(key);
}

/** Bars a..b are deleted: move what matters onto the bars either side. */
function carryAcross(score: alphaTab.model.Score, a: number, b: number): void {
  const before = score.masterBars[a - 1];
  const after = score.masterBars[b + 1];
  const gone = score.masterBars.slice(a, b + 1);

  let openRepeat = false;
  let closesEarlier = 0;
  for (const mb of gone) {
    if (mb.isRepeatStart) openRepeat = true;
    if (mb.repeatCount > 0) {
      if (openRepeat) openRepeat = false;
      else closesEarlier = Math.max(closesEarlier, mb.repeatCount);
    }
  }
  if (before && closesEarlier && !before.repeatCount) before.repeatCount = closesEarlier;
  if (!after) return;
  if (openRepeat) after.isRepeatStart = true;

  const titled = [...gone].reverse().find((mb) => mb.section);
  if (titled && !after.section) after.section = titled.section;

  const tempo = [...gone].reverse().flatMap((mb) => [...mb.tempoAutomations].reverse())[0];
  if (tempo && !after.tempoAutomations.length) {
    after.tempoAutomations.push(model.Automation.buildTempoAutomation(false, 0, tempo.value, 2));
  }

  // Notes tied over from the deleted bars are struck afresh.
  for (const track of score.tracks) {
    for (const staff of track.staves) {
      for (const voice of staff.bars[b + 1]?.voices ?? []) {
        for (const beat of voice.beats) {
          const tied = beat.notes.filter((n) => n.isTieDestination);
          if (!tied.length) break;
          for (const n of tied) n.isTieDestination = false;
          if (tied.length < beat.notes.length) break;
        }
      }
    }
  }
}

/**
 * Audio and video files as a source. The server's Python helper hears the notes and
 * beats (POST /api/transcribe); here they become bars and frets (shared arrange()), then
 * an alphaTab score. From there they are drawn and played exactly like a Guitar Pro file
 * (scoreFile.ts), so the cursor, editor, tunings and exports all work unchanged.
 *
 * Projects keep the detection and the tuning it was fretted for, plus a small mono AAC
 * copy of the audio in place of the original file (videos can be very large). Reopening
 * a project rebuilds exactly the same bars without the server.
 */
import * as alphaTab from '@coderline/alphatab';
import { arrange, type Bar, type BarLength, type BarPlace, type Beat, type Detection, type Detector, type TranscribeResponse, DEFAULT_DETECTOR } from '@tabpdfplay/shared';
import { carryTimes, type Score, type ScoreBar } from '../model/score';
import { noteShading, toAlphaTab } from '../playback/toAlphaTab';
import type { Tuning } from '../model/tuning';
import { base64ToBytes } from '../state/project';

export const AUDIO_EXTENSIONS = ['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg', '.oga', '.opus', '.aif', '.aiff', '.wma'];
export const VIDEO_EXTENSIONS = ['.mp4', '.m4v', '.mov', '.mkv', '.webm', '.avi', '.wmv', '.mpg', '.mpeg', '.3gp'];
export const MEDIA_EXTENSIONS = [...AUDIO_EXTENSIONS, ...VIDEO_EXTENSIONS];

export function isMediaFile(file: { name: string; type?: string }): boolean {
  const lower = file.name.toLowerCase();
  return /^(audio|video)\//.test(file.type ?? '') || MEDIA_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/** What a project keeps to rebuild an audio source's bars exactly. */
export interface SavedTranscription {
  detection: Detection;
  /** The tuning the notes were fretted for. */
  tuning: Tuning;
  /** The time signature asked for; absent: chosen from the notes. */
  timeSignature?: [number, number];
  /** Keep notes that were probably not played (shared likely.ts), instead of leaving them out. */
  keepAllNotes?: boolean;
  /** Stretches of the recording (seconds, [start, end]) whose bars were deleted. Times
   *  rather than bar numbers, so they stay put when the bars are counted differently. */
  cuts?: [number, number][];
  /** Section titles, each on the bar playing at time `at`. */
  sections?: { at: number; title: string }[];
  /** A new page starts with the bar playing at each of these times. */
  pageBreaks?: number[];
  /** A new line starts with the bar playing at each of these times. */
  lineBreaks?: number[];
  /** First beats of bars, tapped by the user (shared bars.ts): runs of times in seconds,
   *  each tapped in one go. Once drawn they are moved to `placedTaps` (settleTaps), as
   *  where they go depends on the whole run. */
  barTaps?: number[][];
  /** Earlier taps, where they were placed, in seconds. */
  placedTaps?: number[];
  /** Usual bar lengths those taps gave: `ticks` long from the bar start at `at` on. */
  barLengths?: BarLength[];
  /** Bar starts set exactly, in seconds: while paused, with the cursor on a note. */
  barStarts?: number[];
}

/** The bar starts given by the user. */
export type BarHints = Pick<SavedTranscription, 'barTaps' | 'placedTaps' | 'barLengths' | 'barStarts'>;

/** Where the beats of a recording's bars fall in it (from arrange()), for playing the
 *  recording in step with the tab. `bars[j]` holds bar j's beat times (or other evenly
 *  spaced points) plus the time it ends; deleted bars leave gaps between one bar's end and
 *  the next one's start. */
export interface RecordingTiming {
  bars: number[][];
  /** Each bar's start and end in arrange()'s ticks, which stay the same when bar lines move. */
  ticks: [number, number][];
  /** Ticks per beat. */
  beat: number;
  /** Every tap as placed, and the usual bar lengths taken from them. */
  placed: Required<Pick<BarHints, 'placedTaps' | 'barLengths'>>;
}

/** Section title, page and line break for each bar of a recording, and whether its start was tapped. */
export interface BarMark {
  section?: string;
  pageBreak?: boolean;
  lineBreak?: boolean;
  tapped?: boolean;
  /** Why this bar needs checking: it was left another length between the user's bar starts. */
  problem?: string;
}

/** Taps this close to the ends of a newer run are replaced by it, as a share of the bar there. */
const RUN_REACH = 0.45;
/** And this close to a bar start set exactly. Less, as a bar start further from a tap is
 *  meant as another one, and the bars after the tap must stay as they are. */
const START_REACH = 0.25;

/** A share of the bar (seconds) at `t`. */
function reach(t: number, bars: number[][], share: number): number {
  const b = bars[barAtTime(bars, t) ?? bars.length - 1];
  return b ? share * (b[b.length - 1] - b[0]) : 0;
}

/** Bar starts with the taps where they were drawn, so that changing some can't move others. */
export function settleTaps(hints: BarHints, placed: RecordingTiming['placed']): BarHints {
  return hints.barTaps?.length ? { barStarts: hints.barStarts, ...placed } : hints;
}

/** Runs of taps without those from `from` to `to`. Runs are split there, so that the taps
 *  either side aren't taken to be tapped one after the other. */
function without(runs: number[][] | undefined, from: number, to: number): number[][] {
  return (runs ?? []).flatMap((r) => (r.some((t) => t >= from && t <= to) ? [r.filter((t) => t < from), r.filter((t) => t > to)] : [r])).filter((r) => r.length);
}

/**
 * Add a run of taps. Earlier bar starts over the same stretch are replaced, so tapping a
 * phrase again corrects it; `bars` are the bars as now drawn (RecordingTiming.bars).
 */
export function addTaps(hints: BarHints, run: number[], bars: number[][]): BarHints {
  if (!run.length) return hints;
  const taps = [...run].sort((a, b) => a - b);
  const from = taps[0] - reach(taps[0], bars, RUN_REACH);
  const to = taps[taps.length - 1] + reach(taps[taps.length - 1], bars, RUN_REACH);
  return {
    ...hints,
    ...(hints.placedTaps && { placedTaps: hints.placedTaps.filter((t) => t < from || t > to) }),
    barTaps: [...without(hints.barTaps, from, to), taps].sort((a, b) => a[0] - b[0]),
    barStarts: (hints.barStarts ?? []).filter((t) => t < from || t > to),
  };
}

/** Two times given for the same bar start, in seconds. */
const SAME = 0.01;

/** Start a bar exactly at `time`, instead of at any tap near it. Others set exactly stay. */
export function addBarStart(hints: BarHints, time: number, bars: number[][]): BarHints {
  const r = reach(time, bars, START_REACH);
  return {
    ...hints,
    ...(hints.placedTaps && { placedTaps: hints.placedTaps.filter((t) => Math.abs(t - time) > r) }),
    barTaps: without(hints.barTaps, time - r, time + r),
    barStarts: [...(hints.barStarts ?? []).filter((t) => Math.abs(t - time) > SAME), time].sort((a, b) => a - b),
  };
}

/** The bar starts without the one (tapped or set) that put a bar line at `time`. */
export function removeBarStart(hints: BarHints, time: number, bars: number[][]): BarHints {
  const { barTaps = [], placedTaps = [], barStarts = [] } = hints;
  const apart = (t: number) => Math.abs(t - time) > SAME;
  if (!barStarts.every(apart)) return { ...hints, barTaps, barStarts: barStarts.filter(apart) };
  if (!placedTaps.every(apart)) return { ...hints, placedTaps: placedTaps.filter(apart) };
  const all = barTaps.flat();
  if (!all.length) return hints;
  const nearest = all.reduce((a, b) => (Math.abs(b - time) < Math.abs(a - time) ? b : a));
  return Math.abs(nearest - time) > reach(time, bars, RUN_REACH) ? hints : { ...hints, barTaps: without(barTaps, nearest, nearest), barStarts };
}

/** The moment that stands for a bar: the middle of its first beat. */
export function barAnchor(beats: number[]): number {
  return (beats[0] + beats[1]) / 2;
}

/** The bar (index into `bars`) playing at time `t`; within a deleted stretch, the bar after
 *  it; null after the last bar. */
export function barAtTime(bars: number[][], t: number): number | null {
  const i = bars.findIndex((b) => t < b[b.length - 1]);
  return i < 0 ? null : i;
}

/** Add [start, end] to a list of cuts, merging any it overlaps or touches. */
export function addCut(cuts: [number, number][] | undefined, cut: [number, number]): [number, number][] {
  const all = [...(cuts ?? []), cut].sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const [a, b] of all) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + 1e-3) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** Send a file to the server to be transcribed, its notes found by `detector`. */
export async function transcribeFile(file: File, detector: Detector = DEFAULT_DETECTOR, signal?: AbortSignal): Promise<{ detection: Detection; audio: File }> {
  let res: Response;
  try {
    res = await fetch(`/api/transcribe?detector=${detector}`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name) },
      body: file,
      signal,
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new Error('The server could not be reached. Is it running (npm run dev)?');
  }
  const body = (await res.json().catch(() => ({}))) as Partial<TranscribeResponse> & { error?: string };
  if (!res.ok || !body.detection || !body.audio) throw new Error(body.error ?? `Transcribing failed (HTTP ${res.status}).`);
  const name = `${file.name.replace(/\.[^.]+$/, '')}.m4a`;
  const audio = new File([base64ToBytes(body.audio)], name, { type: 'audio/mp4' });
  return { detection: body.detection, audio };
}

/** Bars, frets and an alphaTab score from what was heard, and the time signature written.
 *  Bars in deleted stretches are left out (the rest are numbered on from 1), and section
 *  titles and page breaks are put on the bars they belong to. */
export function transcriptionToScore(
  t: SavedTranscription,
  title: string,
): {
  score: alphaTab.model.Score;
  /** The score with edited bars (by index) in place of those transcribed. */
  scoreWith(edits: (Bar | undefined)[]): alphaTab.model.Score;
  warnings: string[];
  timeSignature: [number, number];
  timing: RecordingTiming;
  marks: BarMark[];
} {
  const arranged = arrange(t.detection, {
    tuning: t.tuning,
    timeSignature: t.timeSignature,
    keepUnlikely: t.keepAllNotes,
    barTaps: t.barTaps,
    placedTaps: t.placedTaps,
    barLengths: t.barLengths,
    barStarts: t.barStarts,
    cuts: t.cuts,
  });
  const { warnings, timeSignature, places } = arranged;
  if (!arranged.bars.length) throw new Error(warnings.join(' ') || 'No notes were heard in this recording.');

  const cuts = t.cuts ?? [];
  const inCut = (time: number) => cuts.some(([a, b]) => time >= a && time <= b);
  let ts: [number, number] = timeSignature;
  let afterCut = false;
  const kept: { bar: Bar; place: BarPlace; timeSignature: [number, number] }[] = [];
  arranged.bars.forEach((bar, j) => {
    ts = bar.timeSignature ?? ts;
    const { times } = places[j];
    const mid = (times[0] + times[times.length - 1]) / 2;
    if (inCut(mid)) {
      afterCut = true;
      return;
    }
    let beats = bar.beats;
    // Notes held over from a deleted bar start here instead.
    if (afterCut && kept.length) beats = untieLeading(beats);
    afterCut = false;
    kept.push({ bar: { ...bar, beats, number: kept.length + 1 }, place: places[j], timeSignature: ts });
  });
  if (!kept.length) throw new Error('Every bar of this recording has been deleted.');
  const first = kept[0].bar;
  // Bars either side of a deleted stretch may differ in length.
  kept.forEach((k, i) => {
    const changed = i === 0 || k.timeSignature.join() !== kept[i - 1].timeSignature.join();
    k.bar.timeSignature = changed ? k.timeSignature : null;
  });
  first.tempo ??= arranged.bars.find((b) => b.tempo)?.tempo ?? null;

  const timing: RecordingTiming = {
    bars: kept.map((k) => k.place.times),
    ticks: kept.map((k) => [k.place.start, k.place.end]),
    beat: 24 * arranged.beatQuarters,
    placed: { placedTaps: arranged.placedTaps, barLengths: arranged.barLengths },
  };
  const marks: BarMark[] = kept.map(({ place, timeSignature: is }) => ({
    ...(place.tapped && { tapped: true }),
    ...(place.usual && { problem: `this bar is ${is.join('/')} where the bars are ${place.usual.join('/')}; check where it and the next bar start` }),
  }));
  for (const s of t.sections ?? []) {
    const i = barAtTime(timing.bars, s.at);
    if (i !== null && s.title.trim()) marks[i].section = s.title.trim();
  }
  for (const at of t.pageBreaks ?? []) {
    const i = barAtTime(timing.bars, at);
    if (i) marks[i].pageBreak = true; // never before the first bar
  }
  for (const at of t.lineBreaks ?? []) {
    const i = barAtTime(timing.bars, at);
    if (i) marks[i].lineBreak = true;
  }

  const scoreBars: ScoreBar[] = kept.map((k, index) => ({
    index,
    system: 0,
    page: 0,
    x0: 0,
    x1: 0,
    bar: k.bar,
    timeSignature: k.timeSignature,
    problem: null,
    ...marks[index],
  }));
  const scoreWith = (edits: (Bar | undefined)[]) => {
    const bars = scoreBars.map((b, i) => edits[i] ?? b.bar);
    const times = carryTimes(bars);
    const ours: Score = {
      tempo: bars[0]?.tempo ?? first.tempo ?? 120,
      bars: scoreBars.map((b, i) => ({ ...b, bar: bars[i], timeSignature: times[i] })),
      tuning: t.tuning,
    };
    return toAlphaTab(ours, { title, shade: noteShading });
  };
  return { score: scoreWith([]), scoreWith, warnings, timeSignature, timing, marks };
}

/** A bar's opening beats with ties into them removed (the notes they continued are gone). */
function untieLeading(beats: Beat[]): Beat[] {
  let tying = true;
  return beats.map((b) => {
    if (!tying || b.rest || !b.notes.some((nt) => nt.tie)) {
      tying = false;
      return b;
    }
    return { ...b, notes: b.notes.map((nt) => ({ ...nt, tie: false })) };
  });
}

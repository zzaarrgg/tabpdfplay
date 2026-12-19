/**
 * The open document: the source files added so far (images, PDFs, Guitar Pro / MusicXML,
 * recordings), their pages and detected lines, what Claude read for each line, the user's
 * edits on top, and the tuning. Everything else (score, playback, exports) is derived
 * from this.
 *
 * Files are appended: each new file's pages, lines and bars are numbered on from the
 * ones already loaded. Edits are kept per bar under a lasting ID (barEdits.ts), so they
 * stay with their bar when recordings and score files are redrawn (bars deleted, section
 * titles, page breaks).
 *
 * Recordings and score files are drawn with the user's edits, again after each edit
 * (withEdits). `parse` always has their bars as read, without edits, to undo and compare.
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import type * as alphaTab from '@coderline/alphatab';
import { heardAt, LOW_CONFIDENCE, type Bar, type Detection, type Detector, type ParseResponse, type ParsedSystem } from '@tabpdfplay/shared';
import { isPdfFile, loadFile, type Page } from '../ingest/loadFile';
import { pdfTrackList, pdfTrackSystems, readPdfTracks, trackPages } from '../ingest/pdfText';
import { analysePages, type SystemRef } from '../ingest/analyse';
import { parseSystems, readLine as requestLine, type ParseState } from '../parse/parseClient';
import { assembleScore } from '../model/score';
import { timeIn } from '../playback/recordingSync';
import { STANDARD_TUNING, type Tuning } from '../model/tuning';
import { emptySystem } from '../editor/edits';
import { decodeProject, encodeProject, isProjectFileName, matchResults, type ProjectState, type Reviewed } from './project';
import { drawScore, isScoreFile, listTracks, loadMusicFont, readScoreFile, scoreToNotes, tabStaff, type Drawable, type Drawing, type TrackInfo } from '../ingest/scoreFile';
import { applyBarChanges, applyBarEdits, sectionText, type BarChanges } from '../ingest/barChanges';
import {
  addCut,
  addBarStart,
  addTaps,
  barAnchor,
  barAtTime,
  isMediaFile,
  removeBarStart,
  transcribeFile,
  transcriptionToScore,
  settleTaps,
  type BarHints,
  type BarMark,
  type RecordingTiming,
  type SavedTranscription,
} from '../ingest/mediaFile';
import { musicFont } from '../playback/usePlayer';
import { noteShading, type NoteShading } from '../playback/toAlphaTab';
import { describeTuning } from '../model/tuning';
import { applyEdits, barId, barIdAt, barsById, carryEdits, editsFromLines, parseBarId, recordEdits, recutEdits, type BarEdits, type DrawnBar } from './barEdits';

export interface Source {
  file: File;
  /** Index of this file's first page, and how many pages it has. */
  firstPage: number;
  pageCount: number;
  /** For Guitar Pro / MusicXML files: the track drawn and played. */
  track?: number;
  /** For PDFs read from their text layer: the track used (a PDF can print several). */
  pdfTrack?: number;
  /** For Guitar Pro / MusicXML files: bars deleted, section titles and page breaks. */
  barChanges?: BarChanges;
  /** For audio/video: what was heard. `file` is then a mono AAC copy of the recording. */
  transcription?: SavedTranscription;
  /** For audio/video: the time signature written (asked for, or chosen from the notes). */
  timeSignature?: [number, number];
  /** For audio/video: where its bars' beats fall in the recording. */
  timing?: RecordingTiming;
  /** For recordings and score files: section title and page break of each bar drawn. */
  marks?: BarMark[];
  /** For recordings and score files: what its pages are drawn from, again after each edit. */
  drawable?: Drawable;
}

/** Asks the user which track of a score file to use; null cancels adding the file. */
export type ChooseTrack = (fileName: string, tracks: TrackInfo[]) => Promise<number | null>;

interface Loaded {
  pages: Page[];
  systems: SystemRef[];
  /** Notes for each line, when known from the file (score files). */
  parsed?: ParsedSystem[];
  tuning?: Tuning;
  track?: number;
  pdfTrack?: number;
  /** Problems found reading each line from a PDF's text layer. */
  problems?: string[][];
  /** Audio/video: what was heard, and the file to keep (a mono AAC copy). */
  transcription?: SavedTranscription;
  timeSignature?: [number, number];
  timing?: RecordingTiming;
  marks?: BarMark[];
  drawable?: Drawable;
  /** Recordings and score files: the edited bars, placed as drawn. */
  edits?: BarEdits;
  file?: File;
  warnings: string[];
}

interface DocData {
  sources: Source[];
  pages: Page[];
  systems: SystemRef[];
  parse: ParseState[];
  edits: BarEdits;
  /** Low-confidence bars the user accepted or had Claude check, by lasting ID. */
  reviewed?: Reviewed;
  /** Bars Claude is checking now, by lasting ID. */
  checking?: string[];
  tuning: Tuning;
  /** Bumped when the document is replaced, so late parse results for the old one are dropped. */
  generation: number;
}

/** The document before a change, and the note shading it was drawn with. */
interface Snapshot {
  data: DocData;
  shading: string;
}

/** A change that can be undone: the document before it. */
interface HistoryStep {
  before: Snapshot;
  what: 'notes' | 'bars' | 'bar lines';
  /** Changes to the same thing straight after each other are one step. */
  key?: string;
  /** For bar lines: the recording. */
  file?: File;
  /** When it was last added to (performance.now()). */
  at: number;
}
const HISTORY_STEPS = 200;
const SAME_STEP_MS = 1500;

const EMPTY: DocData = { sources: [], pages: [], systems: [], parse: [], edits: {}, tuning: STANDARD_TUNING, generation: 0 };

type PlayerSettings = Pick<ProjectState, 'bpm' | 'program'>;

/** Where a file's pages, lines and bars start: numbering carries on from these. */
interface Start {
  /** The file's position among the document's sources (for bar IDs). */
  source: number;
  page: number;
  system: number;
  bar: number;
}

/**
 * Load one file as pages numbered on from `start`. Images/PDFs are scanned for lines of
 * tab; Guitar Pro / MusicXML files and recordings are drawn as tab with their notes
 * already known, with their bar changes applied. Returns null if the user cancels
 * choosing a track.
 */
async function loadSource(
  file: File,
  start: Start,
  chooseTrack: ChooseTrack | undefined,
  saved: {
    track?: number;
    pdfTrack?: number;
    /** Opening a saved project: a PDF saved with no pdfTrack was read as images then. */
    fromProject?: boolean;
    transcription?: SavedTranscription;
    /** What finds the notes in a new recording. */
    detector?: Detector;
    barChanges?: BarChanges;
    tuning: Tuning;
    onProgress?: (msg: string) => void;
    /** The user's edits to draw, given the bars as read. */
    editsFor?: (from: Drawable, timing?: RecordingTiming) => BarEdits;
  },
): Promise<Loaded | null> {
  if (isMediaFile(file) && !isScoreFile(file.name)) {
    // A saved project already has what was heard; otherwise ask the server.
    let transcription = saved.transcription;
    let keep = file;
    if (!transcription) {
      saved.onProgress?.(`Transcribing ${file.name}… (this can take a minute or two)`);
      const heard = await transcribeFile(file, saved.detector);
      transcription = { detection: heard.detection, tuning: saved.tuning };
      keep = heard.audio;
    }
    const title = file.name.replace(/\.[^.]+$/, '');
    const { score, scoreWith, warnings, timeSignature, timing, marks } = transcriptionToScore(transcription, title);
    const pageBreaks = new Set(marks.flatMap((m, i) => (m.pageBreak ? [i] : [])));
    // A recording's bars are known by when they start, as re-counting renumbers them.
    const ids = timing.bars.map((b) => barId(start.source, `t${b[0].toFixed(3)}`));
    const read = scoreToNotes(score, 0);
    const drawable: Drawable = { read: read.bars, ids, track: 0, pageBreaks, tuning: read.tuning, scoreWith };
    await loadMusicFont(musicFont.family);
    return {
      ...drawScore(drawable, saved.editsFor?.(drawable, timing) ?? {}, start, musicFont.family),
      drawable,
      transcription,
      timeSignature,
      timing,
      marks,
      file: keep,
      warnings: [...warnings, ...read.warnings].map((w) => `${file.name}: ${w}`),
    };
  }

  if (!isScoreFile(file.name)) {
    if (isPdfFile(file) && !(saved.fromProject && saved.pdfTrack === undefined)) {
      const fromText = await loadPdfText(file, start, chooseTrack, saved.pdfTrack);
      if (fromText !== undefined) return fromText;
    }
    const pages = (await loadFile(file)).map((p, i) => ({ ...p, index: start.page + i }));
    const systems = analysePages(pages, { system: start.system, bar: start.bar, source: start.source });
    return { pages, systems, warnings: systems.length ? [] : [`No tab staves found in ${file.name}.`] };
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const original = readScoreFile(bytes);
  const tracks = listTracks(original);
  const playable = tracks.filter((t) => t.playable);
  if (!playable.length) throw new Error(`${file.name} has no 6-string guitar track.`);
  const savedTrack = saved.track;
  let track = savedTrack !== undefined && tracks[savedTrack]?.playable ? savedTrack : undefined;
  if (track === undefined) {
    if (playable.length === 1 || !chooseTrack) track = playable[0].index;
    else {
      const picked = await chooseTrack(file.name, tracks);
      if (picked === null) return null;
      track = picked;
    }
  }
  const { score, kept, pageBreaks, lineBreaks } = applyBarChanges(original, saved.barChanges);
  const read = scoreToNotes(score, track);
  const staffOf = (s: alphaTab.model.Score) => tabStaff(s.tracks[track]);
  const drawable: Drawable = {
    read: read.bars,
    ids: kept.map((k) => barId(start.source, k)),
    track,
    pageBreaks,
    tuning: read.tuning,
    // Changing a score is for good, so each time starts from the file.
    scoreWith: (edits) =>
      edits.some(Boolean) ? applyBarEdits(applyBarChanges(readScoreFile(bytes), saved.barChanges).score, staffOf, read.bars, edits) : score,
  };
  await loadMusicFont(musicFont.family);
  const marks = score.masterBars.map((mb, k): BarMark => {
    const section = sectionText(mb);
    return { ...(section && { section }), ...(pageBreaks.has(k) && { pageBreak: true }), ...(lineBreaks.has(k) && { lineBreak: true }) };
  });
  return {
    ...drawScore(drawable, saved.editsFor?.(drawable) ?? {}, start, musicFont.family),
    drawable,
    tuning: read.tuning,
    track,
    marks,
    warnings: read.warnings.map((w) => `${file.name}: ${w}`),
  };
}

/**
 * A PDF whose fret numbers are text: read its notes from the drawing, for one track.
 * Returns undefined when the PDF has no readable tab (then it is read as images), or null
 * if the user cancels choosing a track.
 */
async function loadPdfText(file: File, start: Start, chooseTrack: ChooseTrack | undefined, savedTrack?: number): Promise<Loaded | null | undefined> {
  const tracks = await readPdfTracks(file).catch(() => []);
  const list = pdfTrackList(tracks);
  const playable = list.filter((t) => t.playable);
  if (!playable.length) return undefined;
  let track = savedTrack !== undefined && list[savedTrack]?.playable ? savedTrack : undefined;
  if (track === undefined) {
    if (playable.length === 1 || !chooseTrack) track = playable[0].index;
    else {
      const picked = await chooseTrack(file.name, list);
      if (picked === null) return null;
      track = picked;
    }
  }
  const pdfPages = trackPages(tracks[track]);
  const pages = (await loadFile(file, pdfPages)).map((p, i) => ({ ...p, index: start.page + i }));
  const { systems, parsed, problems } = pdfTrackSystems(tracks[track], (p) => start.page + pdfPages.indexOf(p), start);
  const skipped = list.filter((t) => !t.playable).map((t) => t.name);
  return {
    pages,
    systems,
    parsed,
    problems,
    pdfTrack: track,
    warnings: [
      `${file.name}: notes read from the PDF's text, not by Claude.`,
      ...(skipped.length ? [`${file.name}: skipped ${skipped.join(', ')} (not 6-string tab).`] : []),
    ],
  };
}

/** Parse states for newly loaded lines: known notes count as already read. */
function initialStates(loaded: Loaded): ParseState[] {
  const backend = loaded.transcription ? 'transcribed' : loaded.pdfTrack !== undefined ? 'PDF text' : 'score file';
  return loaded.systems.map((_, i): ParseState => {
    const system = loaded.parsed?.[i];
    return system
      ? {
          status: 'done',
          result: { system, problems: loaded.problems?.[i] ?? [], fixes: [], cached: false, backend, elapsedMs: 0 },
        }
      : { status: 'pending' };
  });
}

/** A recording's bars, with their places on its timeline. */
function drawnBars(bars: Map<string, Bar>, timing: RecordingTiming): DrawnBar[] {
  return [...bars].flatMap(([id, bar], i) => {
    const at = timing.ticks[i];
    return at ? [{ id, bar, start: at[0], end: at[1] }] : [];
  });
}

const sameTuning = (a: Tuning, b: Tuning) => a.every((n, i) => n === b[i]);

const barTotal = (systems: SystemRef[]) => systems.reduce((n, s) => n + s.bars.length, 0);

const linesOf = (d: Pick<DocData, 'systems'>, src: Source) =>
  d.systems.filter((sys) => sys.page >= src.firstPage && sys.page < src.firstPage + src.pageCount);

/** The line, its bar index within it and the lasting ID of document bar `index`. */
function locateBar(d: DocData, index: number): { sys: SystemRef; i: number; id: string } | null {
  const sys = d.systems.find((s) => index >= s.firstBar && index < s.firstBar + s.bars.length);
  if (!sys) return null;
  const i = index - sys.firstBar;
  return { sys, i, id: barIdAt(sys, i) };
}

/** What was read for a line (before edits), or an empty line. */
function readLine(d: Pick<DocData, 'parse' | 'systems'>, index: number): ParsedSystem {
  const p = d.parse[index];
  return p?.status === 'done' ? p.result.system : emptySystem(d.systems[index]?.bars.length ?? 0);
}

/**
 * The document with the pages and lines of source `si` replaced, and those of the sources
 * after it renumbered to follow on.
 */
function replaceLines(d: DocData, si: number, now: { pages: Page[]; systems: SystemRef[]; parse: ParseState[] }): DocData {
  const src = d.sources[si];
  const endPage = src.firstPage + src.pageCount;
  const before = d.systems.filter((s) => s.page < src.firstPage);
  const after = d.systems.filter((s) => s.page >= endPage);
  const own = linesOf(d, src);
  const pageShift = now.pages.length - src.pageCount;
  const lineShift = now.systems.length - own.length;
  const barShift = barTotal(now.systems) - barTotal(own);
  const still = !pageShift && !lineShift && !barShift;
  return {
    ...d,
    pages: [...d.pages.slice(0, src.firstPage), ...now.pages, ...d.pages.slice(endPage).map((p) => (still ? p : { ...p, index: p.index + pageShift }))],
    systems: [
      ...before,
      ...now.systems,
      ...after.map((s) => (still ? s : { ...s, page: s.page + pageShift, index: s.index + lineShift, firstBar: s.firstBar + barShift })),
    ],
    parse: [...before.map((s) => d.parse[s.index]), ...now.parse, ...after.map((s) => d.parse[s.index])],
    sources: d.sources.map((s, i) =>
      i === si ? { ...s, pageCount: now.pages.length } : i > si ? { ...s, firstPage: s.firstPage + pageShift } : s,
    ),
  };
}

/** The document with `edits`, and the recordings and score files whose bars they change (or
 *  all of them, or those `all` picks) drawn again with them. */
function withEdits(d: DocData, edits: BarEdits, all: boolean | ((src: Source) => boolean) = false): DocData {
  let next: DocData = { ...d, edits };
  d.sources.forEach((src, si) => {
    const from = src.drawable;
    const redraw = typeof all === 'function' ? all(src) : all;
    if (!from || (!redraw && from.ids.every((id) => edits[id] === d.edits[id]))) return;
    const was = next.sources[si];
    const own = linesOf(next, was);
    const start = { page: was.firstPage, system: own[0]?.index ?? 0, bar: own[0]?.firstBar ?? 0 };
    const before = next.pages.slice(was.firstPage, was.firstPage + was.pageCount);
    let r: Drawing;
    try {
      r = drawScore(from, edits, start, musicFont.family, before);
    } catch (e) {
      // Never lose an edit because it couldn't be drawn.
      console.error('Drawing the edited tab failed', e);
      return;
    }
    // Same kind of result as before, with the beats placed as now drawn.
    const shell = own.map((s) => next.parse[s.index]).find((p) => p?.status === 'done');
    const parse = r.parsed.map((system): ParseState => (shell?.status === 'done' ? { ...shell, result: { ...shell.result, system } } : { status: 'pending' }));
    next = replaceLines(next, si, { ...r, parse });
    next.edits = { ...next.edits, ...r.edits };
  });
  return next;
}

/** A source drawn from what's known (recording or score file) can have bars changed. */
const isDrawn = (src: Source) => !!src.transcription || src.track !== undefined;

export function useTabDocument(opts: { chooseTrack?: ChooseTrack } = {}) {
  const [data, setData] = useState<DocData>(EMPTY);
  const [error, setError] = useState<string>();
  /** Information about the last files added that isn't an error (e.g. repeats not played). */
  const [notice, setNotice] = useState<string>();
  /** What a long-running load is doing, e.g. transcribing a recording. */
  const [progress, setProgress] = useState<string>();
  const chooseRef = useRef(opts.chooseTrack);
  chooseRef.current = opts.chooseTrack;
  const [loading, setLoading] = useState(0);
  const ref = useRef(data);
  const abortRef = useRef<AbortController | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  /** Apply a change to the latest document state (also outside React's render cycle). */
  const update = useCallback((fn: (d: DocData) => DocData) => {
    ref.current = fn(ref.current);
    setData(ref.current);
  }, []);

  /** Run document-changing operations one at a time, so appended indices stay consistent. */
  const enqueue = useCallback(<T,>(op: () => Promise<T>): Promise<T> => {
    const run = queue.current.then(async () => {
      setLoading((n) => n + 1);
      try {
        return await op();
      } finally {
        setLoading((n) => n - 1);
      }
    });
    queue.current = run.catch(() => undefined);
    return run;
  }, []);

  /** Run after the queued operations (redraws), without showing it as loading. */
  const afterQueue = useCallback((fn: () => void) => {
    const run = queue.current.then(fn);
    queue.current = run.catch(() => undefined);
  }, []);

  // Undo and redo. Each step keeps the whole document from before a change: its parts are
  // shared with the document after it, so this is cheap. A change made while a redraw is
  // still being made joins the step before (the document then is half drawn), and so do
  // quick changes to the same thing (typing "12"). Adding files, the tuning, the counting
  // and the detector can't be undone: they start the history again.
  const history = useRef<{ past: HistoryStep[]; future: HistoryStep[] }>({ past: [], future: [] });
  const [steps, setSteps] = useState({ undo: 0, redo: 0, last: undefined as HistoryStep | undefined });
  const showSteps = () => setSteps({ undo: history.current.past.length, redo: history.current.future.length, last: history.current.past.at(-1) });
  /** Redraws asked for and not finished. */
  const redrawing = useRef(0);
  const snapshot = (): Snapshot => ({ data: ref.current, shading: JSON.stringify(noteShading) });
  const remember = useCallback((what: HistoryStep['what'], opts: { key?: string; file?: File } = {}) => {
    const h = history.current;
    const last = h.past.at(-1);
    const now = performance.now();
    h.future = [];
    if (redrawing.current > 0 || (opts.key && last?.key === opts.key && now - last.at < SAME_STEP_MS)) {
      if (last) last.at = now;
    } else {
      h.past.push({ before: snapshot(), what, at: now, ...opts });
      if (h.past.length > HISTORY_STEPS) h.past.shift();
    }
    showSteps();
  }, []);
  const forget = useCallback(() => {
    history.current = { past: [], future: [] };
    showSteps();
  }, []);
  /** Undo (from past to future) or redo (the other way): go back to a step's document. */
  const step = useCallback(
    (redo: boolean) =>
      afterQueue(() => {
        const h = history.current;
        const [from, to] = redo ? [h.future, h.past] : [h.past, h.future];
        const s = from.pop();
        if (!s) return;
        to.push({ ...s, before: snapshot(), at: 0 });
        const cur = ref.current;
        const d = s.before.data;
        // Notes being read for images stay, unless their lines moved.
        const moved = d.systems.length !== cur.systems.length || d.systems.some((sys, i) => sys !== cur.systems[i] && !sys.fromScore);
        const reading = cur.parse.some((ps) => ps.status === 'parsing');
        if (moved && reading) abortRef.current?.abort();
        let next: DocData = {
          ...d,
          generation: moved && reading ? cur.generation + 1 : cur.generation,
          parse: d.parse.map((ps, i) => (d.systems[i] === cur.systems[i] && cur.parse[i] ? cur.parse[i] : ps.status === 'parsing' ? { status: 'pending' } : ps)),
        };
        // Drawn with other shading than now: draw the recordings again.
        if (s.before.shading !== JSON.stringify(noteShading)) next = withEdits(next, next.edits, (src) => !!src.transcription);
        update(() => next);
        showSteps();
      }),
    [afterQueue, update],
  );
  const undo = useCallback(() => step(false), [step]);
  const redo = useCallback(() => step(true), [step]);

  /** Append files to the document. */
  const addFiles = useCallback(
    (files: File[]) =>
      enqueue(async () => {
        setError(undefined);
        setNotice(undefined);
        const problems: string[] = [];
        const notes: string[] = [];
        for (const file of files) {
          try {
            const d = ref.current;
            const start = { source: d.sources.length, page: d.pages.length, system: d.systems.length, bar: barTotal(d.systems) };
            // New recordings are heard as those already here are (saved without a detector:
            // Basic Pitch); the first by DEFAULT_DETECTOR.
            const heard = d.sources.find((src) => src.transcription)?.transcription?.detection;
            const detector = heard && (heard.detector ?? 'basic-pitch');
            const loaded = await loadSource(file, start, chooseRef.current, { tuning: d.tuning, detector, onProgress: setProgress }).finally(() =>
              setProgress(undefined),
            );
            if (!loaded) continue;
            notes.push(...loaded.warnings.filter((w) => !w.startsWith('No tab staves')));
            problems.push(...loaded.warnings.filter((w) => w.startsWith('No tab staves')));
            // The first file sets the tuning; later ones keep the project's and say so.
            let tuning = d.tuning;
            if (loaded.tuning && !sameTuning(loaded.tuning, d.tuning)) {
              if (d.sources.length === 0) tuning = loaded.tuning;
              else notes.push(`${file.name} is in ${describeTuning(loaded.tuning)}; the project stays in ${describeTuning(d.tuning)} (change it under Tuning).`);
            }
            update((cur) => ({
              ...cur,
              tuning,
              sources: [
                ...cur.sources,
                {
                  file: loaded.file ?? file,
                  firstPage: cur.pages.length,
                  pageCount: loaded.pages.length,
                  track: loaded.track,
                  pdfTrack: loaded.pdfTrack,
                  transcription: loaded.transcription,
                  timeSignature: loaded.timeSignature,
                  timing: loaded.timing,
                  marks: loaded.marks,
                  drawable: loaded.drawable,
                },
              ],
              pages: [...cur.pages, ...loaded.pages],
              systems: [...cur.systems, ...loaded.systems],
              parse: [...cur.parse, ...initialStates(loaded)],
            }));
          } catch (e) {
            problems.push(`${file.name}: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        forget();
        if (problems.length) setError(problems.join(' '));
        if (notes.length) setNotice(notes.join(' '));
      }),
    [enqueue, update, forget],
  );

  /** Replace the document with a saved project. Returns its saved player settings. */
  const openProject = useCallback(
    (file: File) =>
      enqueue(async (): Promise<PlayerSettings | undefined> => {
        setError(undefined);
        setNotice(undefined);
        try {
          const project = decodeProject(await file.text());
          abortRef.current?.abort();
          // Fresh arrays: they are filled in below (spreading EMPTY would share its arrays).
          const next: DocData = {
            sources: [],
            pages: [],
            systems: [],
            parse: [],
            edits: {},
            tuning: project.tuning ?? STANDARD_TUNING,
            generation: ref.current.generation + 1,
          };
          const fresh: ParseState[] = [];
          const placed: BarEdits = {};
          for (const [i, f] of project.files.entries()) {
            const start = { source: i, page: next.pages.length, system: next.systems.length, bar: barTotal(next.systems) };
            const barChanges = project.barChanges?.[i];
            const loaded = await loadSource(f, start, chooseRef.current, {
              track: project.tracks?.[i],
              pdfTrack: project.pdfTracks?.[i],
              fromProject: true,
              transcription: project.transcriptions?.[i],
              barChanges,
              tuning: next.tuning,
              onProgress: setProgress,
              editsFor: () => project.edits,
            }).finally(() => setProgress(undefined));
            if (!loaded) throw new Error('Opening the project was cancelled.');
            next.sources.push({
              file: loaded.file ?? f,
              firstPage: next.pages.length,
              pageCount: loaded.pages.length,
              track: loaded.track,
              pdfTrack: loaded.pdfTrack,
              barChanges,
              transcription: loaded.transcription,
              timeSignature: loaded.timeSignature,
              timing: loaded.timing,
              marks: loaded.marks,
              drawable: loaded.drawable,
            });
            Object.assign(placed, loaded.edits);
            next.pages.push(...loaded.pages);
            next.systems.push(...loaded.systems);
            fresh.push(...initialStates(loaded));
          }
          const drawn = next.systems.map((s) => !!s.fromScore);
          const from = project.results.length ? matchResults(drawn, project.results) : undefined;
          if (project.results.length && !from) {
            setError(`The project has ${project.results.length} lines but ${next.systems.length} were found; notes read from images were not restored.`);
          }
          const saved = (i: number) => project.results[from?.[i] ?? -1] ?? undefined;
          // Recordings and score files are drawn with their notes: those match the drawing,
          // where saved ones may be from an older version of the app.
          next.parse = next.systems.map((_, i) => {
            const r = drawn[i] ? undefined : saved(i);
            return r ? { status: 'done', result: r } : fresh[i];
          });
          // Edits are kept by bar, so they don't depend on lines matching. Older projects kept
          // whole edited lines, which are compared with what was read then.
          next.edits = { ...project.edits, ...placed };
          next.reviewed = project.reviewed;
          if (project.lineEdits) {
            const lines: Record<number, ParsedSystem> = {};
            next.systems.forEach((_, i) => {
              const line = project.lineEdits![project.results.length ? (from?.[i] ?? -1) : i];
              if (line) lines[i] = line;
            });
            next.edits = editsFromLines(next.systems, (k) => saved(k)?.system ?? readLine(next, k), lines);
            const lost = Object.keys(project.lineEdits).length - Object.keys(lines).length;
            if (lost) setNotice(`Edits to ${lost} line${lost === 1 ? '' : 's'} could not be restored, as the lines changed.`);
          }
          update(() => (project.lineEdits ? withEdits(next, next.edits, true) : next));
          forget();
          return { bpm: project.bpm, program: project.program };
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
          return undefined;
        }
      }),
    [enqueue, update, forget],
  );

  /** Add files, or open a project if the file is one. */
  const open = useCallback(
    async (files: File[]): Promise<PlayerSettings | undefined> => {
      const projects = files.filter((f) => isProjectFileName(f.name));
      if (projects.length) {
        if (files.length > 1) setError('Open a project on its own, not together with images.');
        else return openProject(projects[0]);
        return undefined;
      }
      await addFiles(files);
      return undefined;
    },
    [addFiles, openProject],
  );

  /** Start a new, empty project, keeping the tuning (so it can be set before adding
   *  a recording, whose frets are chosen for it). */
  const clear = useCallback(
    () =>
      enqueue(async () => {
        abortRef.current?.abort();
        setError(undefined);
        setNotice(undefined);
        update((d) => ({ ...EMPTY, tuning: d.tuning, generation: d.generation + 1 }));
        forget();
      }),
    [enqueue, update, forget],
  );

  /** Read notes for lines not read yet (or every line, if `all`). */
  const readNotes = useCallback(
    async (all = false) => {
      const d = ref.current;
      // Lines drawn from score files already have their notes; never send them to Claude.
      const todo = d.systems.filter((s) => !s.fromScore && (all || d.parse[s.index]?.status !== 'done'));
      if (!todo.length) return;
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const gen = d.generation;
      await parseSystems(
        d.pages,
        todo,
        (i, state) =>
          update((cur) => {
            if (cur.generation !== gen) return cur;
            // Redrawing a recording may have renumbered the lines since: go by the first bar's ID.
            const id = d.systems[i].barIds?.[0];
            const at = id === undefined ? i : cur.systems.findIndex((s) => s.barIds?.[0] === id);
            return { ...cur, parse: cur.parse.map((p, j) => (j === at ? state : p)) };
          }),
        ctrl.signal,
      );
    },
    [update],
  );

  /** What Claude read for a line (before edits), or an empty line. */
  const parsedSystem = useCallback((index: number): ParsedSystem => readLine(data, index), [data]);

  /** A line as read with the user's edits on top. */
  const editedSystem = useCallback(
    (index: number): ParsedSystem => {
      const sys = data.systems[index];
      const read = readLine(data, index);
      return (sys && applyEdits(sys, read, data.edits)) ?? read;
    },
    [data],
  );

  /** Change lines; bars that then differ from how they were read are kept as edits. Lines of
   *  recordings and score files are drawn again, which can move bars to other lines, so
   *  changes to several lines have to be made together. */
  const editLines = useCallback(
    (changes: [index: number, fn: (sys: ParsedSystem) => ParsedSystem][], key?: string) => {
      if (!changes.length) return;
      remember('notes', { key });
      update((d) => {
        let edits = d.edits;
        for (const [index, fn] of changes) {
          const sys = d.systems[index];
          if (!sys) continue;
          const read = readLine(d, index);
          edits = recordEdits(sys, read, fn(applyEdits(sys, read, edits) ?? read), edits);
        }
        return withEdits(d, edits);
      });
    },
    [update, remember],
  );
  /** Change a line; changes with the same `key` straight after each other undo together. */
  const edit = useCallback(
    (index: number, fn: (sys: ParsedSystem) => ParsedSystem, key?: string) => editLines([[index, fn]], key),
    [editLines],
  );

  /** Undo edits to one bar of a line. */
  const revertBar = useCallback(
    (index: number, localBar: number) => {
      const d = ref.current;
      const sys = d.systems[index];
      const id = sys && barIdAt(sys, localBar);
      if (!id || !d.edits[id]) return;
      remember('notes');
      const { [id]: _, ...edits } = d.edits;
      update((cur) => withEdits(cur, edits));
    },
    [update, remember],
  );

  /**
   * Redraw recordings and score files after a change to how they're written: the tuning
   * recordings are fretted for, their counting, deleted bars, section titles or page
   * breaks. Other sources keep their pages and notes, renumbered after any source whose
   * line count changed. Edits stay with their bars (moved to match the new drawing),
   * except for sources in `dropEdits`, whose bars were re-counted or re-fretted. Several
   * quick changes redraw once, with the latest settings.
   */
  const pending = useRef({ files: new Set<File>(), drop: new Set<File>(), queued: false });
  const rebuild = useCallback(
    (files: File[], dropEdits = false) => {
      const p = pending.current;
      for (const f of files) {
        p.files.add(f);
        if (dropEdits) p.drop.add(f);
      }
      if (p.queued) return;
      p.queued = true;
      redrawing.current++;
      void enqueue(async () => {
       try {
        const { files: which, drop } = pending.current;
        pending.current = { files: new Set(), drop: new Set(), queued: false };
        const d = ref.current;
        if (!d.sources.some((src) => which.has(src.file))) return;
        setError(undefined);
        // Reading in progress would land on renumbered lines: stop it.
        const wasReading = d.parse.some((ps) => ps.status === 'parsing');
        abortRef.current?.abort();

        const next: DocData = { sources: [], pages: [], systems: [], parse: [], edits: d.edits, reviewed: d.reviewed, tuning: d.tuning, generation: d.generation + 1 };
        const notes: string[] = [];
        let droppedEdits = 0;
        try {
          for (const [si, src] of d.sources.entries()) {
            const start = { source: si, page: next.pages.length, system: next.systems.length, bar: barTotal(next.systems) };
            const old = linesOf(d, src);
            if (which.has(src.file) && isDrawn(src)) {
              setProgress(`Redrawing ${src.file.name}…`);
              const transcription = src.transcription && { ...src.transcription, tuning: d.tuning };
              const was = barsById(old, (sys) => readLine(d, sys.index));
              // Edits go with their bars before those are drawn.
              const editsFor = (from: Drawable, timing?: RecordingTiming) => {
                const now = new Map(from.ids.map((id, k) => [id, from.read[k]]));
                const carried =
                  src.timing && timing && !drop.has(src.file)
                    ? recutEdits(next.edits, si, drawnBars(was, src.timing), drawnBars(now, timing), timing.beat)
                    : carryEdits(next.edits, si, was, now, drop.has(src.file));
                next.edits = carried.edits;
                droppedEdits += carried.dropped;
                return carried.edits;
              };
              const loaded = await loadSource(src.file, start, undefined, { track: src.track, transcription, barChanges: src.barChanges, tuning: d.tuning, editsFor });
              if (!loaded) continue;
              next.edits = { ...next.edits, ...loaded.edits };
              const parse = initialStates(loaded);
              notes.push(...loaded.warnings);
              next.sources.push({
                ...src,
                transcription,
                timeSignature: loaded.timeSignature,
                timing: loaded.timing,
                marks: loaded.marks,
                drawable: loaded.drawable,
                firstPage: start.page,
                pageCount: loaded.pages.length,
              });
              next.pages.push(...loaded.pages);
              next.systems.push(...loaded.systems);
              next.parse.push(...parse);
            } else {
              const pageShift = start.page - src.firstPage;
              const pages = d.pages.slice(src.firstPage, src.firstPage + src.pageCount).map((pg) => ({ ...pg, index: pg.index + pageShift }));
              const sysShift = start.system - (old[0]?.index ?? start.system);
              const barShift = start.bar - (old[0]?.firstBar ?? start.bar);
              next.sources.push({ ...src, firstPage: start.page });
              next.pages.push(...pages);
              for (const sys of old) {
                next.systems.push({ ...sys, page: sys.page + pageShift, index: sys.index + sysShift, firstBar: sys.firstBar + barShift });
                const ps = d.parse[sys.index] ?? { status: 'pending' };
                next.parse.push(ps.status === 'parsing' ? { status: 'pending' } : ps);
              }
            }
          }
        } catch (e) {
          setError(`Redrawing failed: ${e instanceof Error ? e.message : String(e)}`);
          return;
        } finally {
          setProgress(undefined);
        }
        if (droppedEdits) notes.push(`Edits to ${droppedEdits} bar${droppedEdits === 1 ? '' : 's'} of recordings were dropped, as the bars changed.`);
        if (wasReading) notes.push('Reading notes was stopped; click Read notes to carry on.');
        setNotice(notes.length ? notes.join(' ') : undefined);
        update((cur) => {
          // Keep edits made while this ran.
          const edits = { ...next.edits };
          const late = cur.edits !== d.edits;
          for (const id of new Set([...Object.keys(cur.edits), ...Object.keys(d.edits)])) {
            if (cur.edits[id] === d.edits[id]) continue;
            if (cur.edits[id]) edits[id] = cur.edits[id];
            else delete edits[id];
          }
          const now: DocData = {
            ...next,
            reviewed: cur.reviewed,
            tuning: cur.tuning,
            // Keep anything about a source changed while this ran (that queued another redraw).
            sources: next.sources.map((src) => {
              const asked = cur.sources.find((c) => c.file === src.file);
              if (!asked) return src;
              const transcription = src.transcription && asked.transcription && { ...asked.transcription, tuning: src.transcription.tuning };
              return { ...src, transcription, barChanges: asked.barChanges };
            }),
          };
          return late ? withEdits(now, edits) : now;
        });
       } finally {
        redrawing.current--;
       }
      });
    },
    [enqueue, update],
  );

  const recordingFiles = () => ref.current.sources.filter((src) => src.transcription).map((src) => src.file);

  const setTuning = useCallback(
    (tuning: Tuning) => {
      update((d) => ({ ...d, tuning }));
      forget();
      const files = recordingFiles();
      if (files.length) rebuild(files, true);
    },
    [update, rebuild, forget],
  );

  /** How recordings are written: the time signature (undefined: chosen from the notes),
   *  and whether notes that were probably not played are kept. */
  const setRecordingCounting = useCallback(
    (counting: Partial<Pick<SavedTranscription, 'timeSignature' | 'keepAllNotes'>>) => {
      update((d) => ({
        ...d,
        sources: d.sources.map((src) => (src.transcription ? { ...src, transcription: { ...src.transcription, ...counting } } : src)),
      }));
      forget();
      rebuild(recordingFiles(), true);
    },
    [update, rebuild, forget],
  );

  /** Shade recordings' fret numbers by how loud they were heard and how likely they were
   *  played, and draw them again. */
  const setNoteShading = useCallback(
    (shading: Partial<NoteShading>) => {
      Object.assign(noteShading, shading);
      update((d) => withEdits(d, d.edits, (src) => !!src.transcription));
    },
    [update],
  );

  /** What each detector heard in each recording, so switching again is instant. */
  const heardBy = useRef(new WeakMap<File, Partial<Record<Detector, Detection>>>());

  /**
   * Find every recording's notes again with another detector. The beat and bars stay
   * as they were counted, and so do tapped bars, deleted stretches and titles, which are kept as times.
   * Edits are dropped, as they correct the other detector's notes.
   */
  const setDetector = useCallback(
    (detector: Detector) =>
      enqueue(async () => {
        setError(undefined);
        const changed = new Map<File, Detection>();
        try {
          for (const src of ref.current.sources) {
            const was = src.transcription?.detection;
            if (!was || (was.detector ?? 'basic-pitch') === detector) continue;
            const known = heardBy.current.get(src.file) ?? {};
            known[was.detector ?? 'basic-pitch'] = was;
            heardBy.current.set(src.file, known);
            if (detector === 'basic-pitch' && was.beatNotes) {
              // Its notes were kept to count the beat from. Hearing the saved copy of the
              // audio again would give slightly different ones, and so perhaps other bars.
              const { beatNotes, device: _, ...rest } = was;
              known[detector] = { ...rest, notes: beatNotes, detector };
            } else if (!known[detector]) {
              setProgress(`Finding the notes in ${src.file.name} again… (this can take a few minutes, longer the first time)`);
              const { detection } = await transcribeFile(src.file, detector);
              // The beat goes on being counted from the same notes (Basic Pitch's).
              const beatNotes = detector === 'basic-pitch' ? undefined : (was.beatNotes ?? was.notes);
              known[detector] = { ...was, notes: detection.notes, beatNotes, device: detection.device, detector };
            }
            changed.set(src.file, known[detector]);
          }
        } catch (e) {
          setError(`The notes could not be found again: ${e instanceof Error ? e.message : String(e)}`);
          return;
        } finally {
          setProgress(undefined);
        }
        if (!changed.size) return;
        update((d) => ({
          ...d,
          sources: d.sources.map((src) => {
            const detection = changed.get(src.file);
            return detection && src.transcription ? { ...src, transcription: { ...src.transcription, detection } } : src;
          }),
        }));
        forget();
        rebuild([...changed.keys()], true);
      }),
    [enqueue, update, rebuild, forget],
  );

  /** Change one source (its transcription or bar changes) and redraw it. */
  const changeSource = useCallback(
    (file: File, fn: (src: Source) => Source) => {
      update((d) => ({ ...d, sources: d.sources.map((src) => (src.file === file ? fn(src) : src)) }));
      rebuild([file]);
    },
    [update, rebuild],
  );

  /**
   * The source a document bar belongs to: its position among the sources, the bar's
   * index among the source's bars as drawn, how many there are, and (score files and
   * images) its index in the file.
   */
  const barSource = useCallback((bar: number): { source: Source; position: number; index: number; count: number; inFile?: number } | null => {
    const d = ref.current;
    for (const [position, source] of d.sources.entries()) {
      const own = linesOf(d, source);
      if (!own.length) continue;
      const index = bar - own[0].firstBar;
      const count = barTotal(own);
      if (index < 0 || index >= count) continue;
      const sys = own.find((s) => bar >= s.firstBar && bar < s.firstBar + s.bars.length)!;
      const inFile = parseBarId(barIdAt(sys, bar - sys.firstBar))?.bar;
      return { source, position, index, count, inFile };
    }
    return null;
  }, []);

  /** In-file indices of document bars `from`..`to` of a score file. */
  const inFileBars = (from: number, to: number) => {
    const out: number[] = [];
    for (let b = from; b <= to; b++) {
      const at = barSource(b);
      if (at?.inFile !== undefined) out.push(at.inFile);
    }
    return out;
  };

  /**
   * Delete document bars `from`..`to`, all of one recording or score file. The bars after
   * close up; for a recording, playing it skips the stretch they played. Returns why not,
   * if they can't be deleted.
   */
  const deleteBars = useCallback(
    (from: number, to: number): string | null => {
      const lo = Math.min(from, to);
      const hi = Math.max(from, to);
      const a = barSource(lo);
      const b = barSource(hi);
      if (!a || !b || a.source !== b.source) return 'Only bars of one file can be deleted at a time.';
      if (!isDrawn(a.source)) return "Bars of images and PDFs can't be deleted yet.";
      if (a.index === 0 && b.index === a.count - 1) return "A file's last bars can't all be deleted.";
      remember('bars');
      const src = a.source;
      if (src.transcription) {
        const bars = src.timing!.bars;
        const cut: [number, number] = [bars[a.index][0], bars[b.index].at(-1)!];
        changeSource(src.file, (s) => ({ ...s, transcription: { ...s.transcription!, cuts: addCut(s.transcription!.cuts, cut) } }));
      } else {
        const gone = inFileBars(lo, hi);
        changeSource(src.file, (s) => ({
          ...s,
          barChanges: { ...s.barChanges, deleted: [...new Set([...(s.barChanges?.deleted ?? []), ...gone])].sort((x, y) => x - y) },
        }));
      }
      return null;
    },
    [barSource, changeSource, remember],
  );

  /** Bring back every deleted bar. */
  const restoreBars = useCallback(() => {
    if (ref.current.sources.some((src) => src.transcription?.cuts?.length || src.barChanges?.deleted?.length)) remember('bars');
    for (const src of ref.current.sources) {
      if (src.transcription?.cuts?.length) {
        changeSource(src.file, (s) => {
          const { cuts: _, ...t } = s.transcription!;
          return { ...s, transcription: t };
        });
      }
      if (src.barChanges?.deleted?.length) {
        changeSource(src.file, (s) => {
          const { deleted: _, ...c } = s.barChanges!;
          return { ...s, barChanges: c };
        });
      }
    }
  }, [changeSource, remember]);

  const putHints = useCallback(
    (file: File, { barTaps, placedTaps, barLengths, barStarts }: BarHints) =>
      changeSource(file, (s) => ({
        ...s,
        transcription: {
          ...s.transcription!,
          barTaps: barTaps?.length ? barTaps : undefined,
          placedTaps: placedTaps?.length ? placedTaps : undefined,
          barLengths: barLengths?.length ? barLengths : undefined,
          barStarts: barStarts?.length ? barStarts : undefined,
        },
      })),
    [changeSource],
  );

  /** Change the bar starts given for the recording `file`, keeping the ones before for undoing. */
  const changeHints = useCallback(
    (file: File, fn: (hints: BarHints, bars: number[][]) => BarHints) => {
      const src = ref.current.sources.find((s) => s.file === file);
      if (!src?.transcription || !src.timing) return;
      const { barTaps, placedTaps, barLengths, barStarts } = src.transcription;
      const old = settleTaps({ barTaps, placedTaps, barLengths, barStarts }, src.timing.placed);
      const next = fn(old, src.timing.bars);
      const text = (h: BarHints) => JSON.stringify([h.barTaps ?? [], h.placedTaps ?? [], h.barStarts ?? []]);
      if (text(next) === text(old)) return;
      remember('bar lines', { file });
      putHints(file, next);
    },
    [putHints, remember],
  );

  /** Put bar lines where the user tapped (runs of seconds into the recording, each tapped in
   *  one go); the bars after them follow on, up to the next bar start given before. */
  const tapBars = useCallback(
    (file: File, runs: number[][]) => changeHints(file, (hints, bars) => runs.reduce((h, run) => addTaps(h, run, bars), hints)),
    [changeHints],
  );

  /** Start a bar exactly at `time`. */
  const startBar = useCallback((file: File, time: number) => changeHints(file, (hints, bars) => addBarStart(hints, time, bars)), [changeHints]);

  /** Move a bar line: take away the bar start the user gave at `from`, if any, and start a
   *  bar exactly at `to`, as one step. */
  const moveBarStart = useCallback(
    (file: File, from: number | null, to: number) =>
      changeHints(file, (hints, bars) => addBarStart(from === null ? hints : removeBarStart(hints, from, bars), to, bars)),
    [changeHints],
  );

  /**
   * When beat `beat` of a recording's bar was heard, in seconds, if the user has edited that
   * bar (otherwise null: its notes are where they are written). Edited lengths move the notes
   * after them on the page, but not in the recording.
   */
  const heardTime = useCallback((file: File, id: string | undefined, beat: number): number | null => {
    const d = ref.current;
    const src = d.sources.find((s) => s.file === file);
    const edit = id === undefined ? undefined : d.edits[id];
    if (!src?.timing || !edit) return null;
    const bars = [...barsById(linesOf(d, src), (sys) => readLine(d, sys.index))];
    const i = bars.findIndex(([x]) => x === id);
    const ticks = src.timing.ticks[i];
    const times = src.timing.bars[i];
    if (!ticks || !times) return null;
    return timeIn(times, heardAt(bars[i][1], edit, beat) / (ticks[1] - ticks[0]));
  }, []);

  /** Take away the tap, or bar start set, that put a bar line at `time`. */
  const untapBar = useCallback((file: File, time: number) => changeHints(file, (hints, bars) => removeBarStart(hints, time, bars)), [changeHints]);

  /** Back to the bars as first transcribed. */
  const clearTaps = useCallback((file: File) => changeHints(file, () => ({})), [changeHints]);

  /** Whether the last change, to undo, was to the bar starts of the recording `file`. */
  const canUndoTaps = useCallback((file: File) => steps.last?.what === 'bar lines' && steps.last.file === file, [steps]);

  /** Set (or with an empty title, remove) the section title starting at a bar. */
  const setSection = useCallback(
    (bar: number, title: string) => {
      const at = barSource(bar);
      if (!at || !isDrawn(at.source)) return;
      remember('bars');
      const src = at.source;
      if (src.transcription) {
        const bars = src.timing!.bars;
        changeSource(src.file, (s) => {
          const t = s.transcription!;
          const sections = (t.sections ?? []).filter((x) => barAtTime(bars, x.at) !== at.index);
          if (title.trim()) sections.push({ at: barAnchor(bars[at.index]), title: title.trim() });
          return { ...s, transcription: { ...t, sections: sections.sort((x, y) => x.at - y.at) } };
        });
      } else if (at.inFile !== undefined) {
        const i = at.inFile;
        changeSource(src.file, (s) => ({ ...s, barChanges: { ...s.barChanges, sections: { ...s.barChanges?.sections, [i]: title.trim() } } }));
      }
    },
    [barSource, changeSource, remember],
  );

  /** Start (or stop starting) a new page, or a new line, at a bar. */
  const setBreak = useCallback(
    (bar: number, kind: 'pageBreaks' | 'lineBreaks', on: boolean) => {
      const at = barSource(bar);
      if (!at || at.index === 0 || !isDrawn(at.source)) return;
      remember('bars');
      const src = at.source;
      if (src.transcription) {
        const bars = src.timing!.bars;
        changeSource(src.file, (s) => {
          const t = s.transcription!;
          const breaks = (t[kind] ?? []).filter((x) => barAtTime(bars, x) !== at.index);
          if (on) breaks.push(barAnchor(bars[at.index]));
          return { ...s, transcription: { ...t, [kind]: breaks.sort((x, y) => x - y) } };
        });
      } else if (at.inFile !== undefined) {
        const i = at.inFile;
        changeSource(src.file, (s) => {
          const breaks = (s.barChanges?.[kind] ?? []).filter((x) => x !== i);
          if (on) breaks.push(i);
          return { ...s, barChanges: { ...s.barChanges, [kind]: breaks.sort((x, y) => x - y) } };
        });
      }
    },
    [barSource, changeSource, remember],
  );
  const setPageBreak = useCallback((bar: number, on: boolean) => setBreak(bar, 'pageBreaks', on), [setBreak]);
  const setLineBreak = useCallback((bar: number, on: boolean) => setBreak(bar, 'lineBreaks', on), [setBreak]);

  /** Parse results with edits applied: what playback and export use. */
  const results = useMemo(
    () =>
      data.systems.map((s, i): ParseResponse | undefined => {
        const p = data.parse[i];
        const base = p?.status === 'done' ? p.result : undefined;
        const edited = applyEdits(s, readLine(data, i), data.edits);
        if (!edited) return base;
        const shell = base ?? { problems: [], fixes: [], cached: false, backend: 'edited', elapsedMs: 0 };
        return { ...shell, system: edited };
      }),
    [data],
  );

  const score = useMemo(() => {
    const assembled = assembleScore(data.systems, results);
    // Section titles and page breaks of recordings and score files, for the panel and exports.
    for (const src of data.sources) {
      if (!src.marks) continue;
      const first = linesOf(data, src)[0]?.firstBar;
      if (first === undefined) continue;
      src.marks.forEach((m, j) => {
        const b = assembled.bars[first + j];
        if (b && (m.section || m.pageBreak || m.lineBreak || m.tapped || m.problem)) assembled.bars[first + j] = { ...b, ...m, problem: b.problem ?? m.problem ?? null };
      });
    }
    // Bars the reader was unsure of, until the user accepts them, edits them or has Claude check them.
    const checking = new Set(data.checking ?? []);
    for (const s of data.systems) {
      const p = data.parse[s.index];
      const conf = p?.status === 'done' ? p.result.confidence : undefined;
      if (!conf) continue;
      s.bars.forEach((_, i) => {
        const b = assembled.bars[s.firstBar + i];
        if (!b || conf[i] === undefined) return;
        const id = barIdAt(s, i);
        const open = conf[i] < LOW_CONFIDENCE && !data.edits[id] && !data.reviewed?.[id];
        assembled.bars[s.firstBar + i] = {
          ...b,
          confidence: conf[i],
          review: checking.has(id) ? 'checking' : open ? 'low' : undefined,
        };
      });
    }
    return { ...assembled, tuning: data.tuning };
  }, [data, results]);

  /** Accept low-confidence bars as read (by document bar index). */
  const acceptBars = useCallback(
    (indices: number[]) =>
      update((d) => {
        const reviewed = { ...d.reviewed };
        for (const i of indices) {
          const at = locateBar(d, i);
          if (at) reviewed[at.id] = 'accepted';
        }
        return { ...d, reviewed };
      }),
    [update],
  );

  /** Have Claude read the lines holding these bars, and take its reading for just these bars.
   *  Claude is asked once per line; the bars around the chosen ones give it context. */
  const checkBars = useCallback(
    async (indices: number[]) => {
      const d = ref.current;
      const byLine = new Map<number, { i: number; id: string }[]>();
      for (const idx of indices) {
        const at = locateBar(d, idx);
        if (!at || d.checking?.includes(at.id)) continue;
        byLine.set(at.sys.index, [...(byLine.get(at.sys.index) ?? []), { i: at.i, id: at.id }]);
      }
      if (!byLine.size) return;
      const ids = [...byLine.values()].flat().map((b) => b.id);
      const gen = d.generation;
      update((cur) => ({ ...cur, checking: [...(cur.checking ?? []), ...ids] }));
      const failed: string[] = [];
      await Promise.all(
        [...byLine.entries()].map(async ([line, bars]) => {
          const sys = d.systems[line];
          try {
            const res = await requestLine(d.pages, sys, '/api/verify');
            if (res.system.bars.length !== sys.bars.length) {
              throw new Error(`Claude read ${res.system.bars.length} bars where there are ${sys.bars.length}`);
            }
            update((cur) => {
              if (cur.generation !== gen) return cur;
              const edits = { ...cur.edits };
              const reviewed = { ...cur.reviewed };
              for (const b of bars) {
                edits[b.id] = res.system.bars[b.i];
                reviewed[b.id] = 'claude';
              }
              return { ...cur, edits, reviewed };
            });
          } catch (e) {
            failed.push(`line ${line + 1}: ${e instanceof Error ? e.message : String(e)}`);
          } finally {
            const done = new Set(bars.map((b) => b.id));
            update((cur) => ({ ...cur, checking: (cur.checking ?? []).filter((id) => !done.has(id)) }));
          }
        }),
      );
      if (failed.length) setNotice(`Claude couldn't check ${failed.join('; ')}`);
    },
    [update],
  );

  /** Bars with edits (that are in the document). */
  const editedBars = useMemo(() => score.bars.filter((b) => b.id && data.edits[b.id]).length, [score, data.edits]);

  const saveProject = useCallback(async (extra: PlayerSettings) => {
    const d = ref.current;
    if (!d.sources.length) throw new Error('Nothing to save');
    return encodeProject({
      files: d.sources.map((s) => s.file),
      tracks: d.sources.map((s) => s.track),
      pdfTracks: d.sources.map((s) => s.pdfTrack),
      transcriptions: d.sources.map((s) => s.transcription),
      barChanges: d.sources.map((s) => s.barChanges),
      results: d.parse.map((p) => (p.status === 'done' ? p.result : null)),
      edits: d.edits,
      reviewed: d.reviewed,
      tuning: d.tuning,
      ...extra,
    });
  }, []);

  return {
    sources: data.sources,
    pages: data.pages,
    systems: data.systems,
    parse: data.parse,
    edits: data.edits,
    editedBars,
    tuning: data.tuning,
    error,
    notice,
    progress,
    loading: loading > 0,
    score,
    open,
    clear,
    readNotes,
    edit,
    editLines,
    revertBar,
    acceptBars,
    checkBars,
    parsedSystem,
    editedSystem,
    setTuning,
    setRecordingCounting,
    setNoteShading,
    setDetector,
    barSource,
    deleteBars,
    restoreBars,
    setSection,
    setPageBreak,
    setLineBreak,
    tapBars,
    startBar,
    heardTime,
    untapBar,
    moveBarStart,
    clearTaps,
    canUndoTaps,
    undo,
    redo,
    canUndo: steps.undo > 0,
    canRedo: steps.redo > 0,
    saveProject,
  };
}

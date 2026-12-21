/**
 * Project files (.tabplay.json): the original images/PDFs plus everything read and edited,
 * so work can be saved and reopened without parsing again.
 *
 * Version 3 keeps edits per bar (by lasting bar ID) and each score file's bar changes.
 * Version 2 (several files, edits per line) and version 1 (a single file, standard
 * tuning) still open; their line edits are turned into bar edits once loaded.
 */
import { Detection, type ParseResponse, type ParsedSystem } from '@tabpdfplay/shared';
import { isValidTuning, type Tuning } from '../model/tuning';
import type { SavedTranscription } from '../ingest/mediaFile';
import type { BarChanges } from '../ingest/barChanges';
import type { BarEdits } from './barEdits';

export const PROJECT_EXTENSION = '.tabplay.json';

interface StoredFile {
  name: string;
  type: string;
  data: string;
  /** For Guitar Pro / MusicXML files: the track shown. */
  track?: number;
  /** For PDFs read from their text layer: the track used. Absent for PDFs read as images. */
  pdfTrack?: number;
  /** For audio/video: what was heard, so the bars can be rebuilt without the server.
   *  The file itself is then a mono AAC copy of the recording. */
  transcription?: SavedTranscription;
  /** For Guitar Pro / MusicXML files: bars deleted, section titles, page breaks. */
  barChanges?: BarChanges;
}

interface ProjectFileV1 {
  app: 'tabpdfplay';
  version: 1;
  file: StoredFile;
  results: (ParseResponse | null)[];
  edits: Record<string, ParsedSystem>;
  bpm?: number;
  program?: number;
}

export interface ProjectFileV2 {
  app: 'tabpdfplay';
  version: 2;
  /** Source images/PDFs in the order they were added. */
  files: StoredFile[];
  /** Parse result per line (system index across all files), null where not read. */
  results: (ParseResponse | null)[];
  /** User edits: the full edited line, keyed by system index. */
  edits: Record<string, ParsedSystem>;
  tuning?: Tuning;
  bpm?: number;
  program?: number;
}

/** How a low-confidence bar was settled. */
export type Reviewed = Record<string, 'accepted' | 'claude'>;

export interface ProjectFileV3 extends Omit<ProjectFileV2, 'version' | 'edits'> {
  version: 3;
  /** User edits: each edited bar, keyed by its lasting ID. */
  edits: BarEdits;
  /** Low-confidence bars the user accepted or had Claude check, by lasting ID. */
  reviewed?: Reviewed;
}

export interface ProjectState {
  files: File[];
  /** Track chosen for each score file (undefined for images). */
  tracks?: (number | undefined)[];
  /** Track read from each PDF's text layer (undefined for PDFs read as images). */
  pdfTracks?: (number | undefined)[];
  /** What was heard in each audio/video file (undefined for others). */
  transcriptions?: (SavedTranscription | undefined)[];
  /** Bar changes for each score file (undefined for others). */
  barChanges?: (BarChanges | undefined)[];
  results: (ParseResponse | null)[];
  edits: BarEdits;
  reviewed?: Reviewed;
  /** From older projects: whole edited lines, by line index (turned into `edits` once the
   *  lines are known). */
  lineEdits?: Record<number, ParsedSystem>;
  tuning?: Tuning;
  bpm?: number;
  program?: number;
}

export function isProjectFileName(name: string): boolean {
  return name.toLowerCase().endsWith('.json');
}

export async function encodeProject(state: ProjectState): Promise<string> {
  const files = await Promise.all(
    state.files.map(async (f, i) => ({
      name: f.name,
      type: f.type,
      data: bytesToBase64(new Uint8Array(await f.arrayBuffer())),
      ...(state.tracks?.[i] !== undefined && { track: state.tracks[i] }),
      ...(state.pdfTracks?.[i] !== undefined && { pdfTrack: state.pdfTracks[i] }),
      ...(state.transcriptions?.[i] && { transcription: state.transcriptions[i] }),
      ...(state.barChanges?.[i] && { barChanges: state.barChanges[i] }),
    })),
  );
  const body: ProjectFileV3 = {
    app: 'tabpdfplay',
    version: 3,
    files,
    results: state.results,
    edits: state.edits,
    ...(state.reviewed && Object.keys(state.reviewed).length > 0 && { reviewed: state.reviewed }),
    tuning: state.tuning,
    bpm: state.bpm,
    program: state.program,
  };
  return JSON.stringify(body);
}

export function decodeProject(json: string): ProjectState {
  let body: ProjectFileV1 | ProjectFileV2 | ProjectFileV3;
  try {
    body = JSON.parse(json);
  } catch {
    throw new Error('This file is not a TabPdfPlay project (not valid JSON).');
  }
  if (body?.app !== 'tabpdfplay') throw new Error('This file is not a TabPdfPlay project.');

  let stored: StoredFile[];
  if (body.version === 1 && body.file?.data) stored = [body.file];
  else if ((body.version === 2 || body.version === 3) && Array.isArray(body.files) && body.files.every((f) => f?.data)) stored = body.files;
  else throw new Error('This TabPdfPlay project is from a newer or unknown version.');

  return {
    files: stored.map((f) => new File([base64ToBytes(f.data)], f.name, { type: f.type })),
    tracks: stored.map((f) => (Number.isInteger(f.track) ? f.track : undefined)),
    pdfTracks: stored.map((f) => (Number.isInteger(f.pdfTrack) ? f.pdfTrack : undefined)),
    transcriptions: stored.map((f) => (isSavedTranscription(f.transcription) ? withValidMarks(f.transcription) : undefined)),
    barChanges: stored.map((f) => validBarChanges(f.barChanges)),
    results: Array.isArray(body.results) ? body.results : [],
    ...(body.version === 3
      ? {
          edits: Object.fromEntries(Object.entries(body.edits ?? {}).filter(([, v]) => Array.isArray(v?.beats))),
          reviewed: Object.fromEntries(Object.entries(body.reviewed ?? {}).filter(([, v]) => v === 'accepted' || v === 'claude')),
        }
      : { edits: {}, lineEdits: Object.fromEntries(Object.entries(body.edits ?? {}).map(([k, v]) => [Number(k), v])) }),
    tuning: body.version !== 1 && isValidTuning(body.tuning) ? body.tuning : undefined,
    bpm: body.bpm,
    program: body.program,
  };
}

/** What made the saved results of lines drawn from what's known (recordings, score files). */
const DRAWN = new Set(['transcribed', 'score file']);

/**
 * Which saved result belongs to each line of a reopened project: its index in `results`, or
 * null. Layout detection is deterministic, so lines found in images and PDFs are in the same
 * order as when saved. Lines drawn from a recording or score file (`drawn`) may not be: a
 * newer version of the app can draw them differently. They are drawn with their notes, so
 * they don't need their saved results, only to be left out when matching the others.
 * Returns undefined if the other lines can't be matched either.
 */
export function matchResults(drawn: boolean[], results: (ParseResponse | null)[]): (number | null)[] | undefined {
  if (results.length === drawn.length) return results.map((_, i) => i);
  const read = results.flatMap((r, i) => (r && DRAWN.has(r.backend) ? [] : [i]));
  if (read.length !== drawn.filter((d) => !d).length) return undefined;
  let k = 0;
  return drawn.map((d) => (d ? null : read[k++]));
}

function isSavedTranscription(x: unknown): x is SavedTranscription {
  const t = x as SavedTranscription | undefined;
  const ts = t?.timeSignature;
  const tsOk = ts === undefined || (Array.isArray(ts) && ts.length === 2 && ts.every((n) => Number.isInteger(n) && n > 0));
  return !!t && tsOk && isValidTuning(t.tuning) && Detection.safeParse(t.detection).success;
}

const isTime = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** A transcription without any deleted stretches, titles, page breaks or taps that don't make
 *  sense (they're dropped rather than losing the whole recording). */
function withValidMarks(t: SavedTranscription): SavedTranscription {
  // slowerBeat: an option (beats twice as long) no longer offered; such recordings are counted afresh.
  const { cuts, sections, pageBreaks, lineBreaks, keepAllNotes, barTaps, placedTaps, barLengths, barStarts, slowerBeat: _, ...rest } = t as SavedTranscription & { slowerBeat?: unknown };
  const out: SavedTranscription = rest;
  if (keepAllNotes === true) out.keepAllNotes = true;
  const okCuts = Array.isArray(cuts) ? cuts.filter((c) => Array.isArray(c) && c.length === 2 && isTime(c[0]) && isTime(c[1]) && c[0] <= c[1]) : [];
  const okSections = Array.isArray(sections) ? sections.filter((s) => isTime(s?.at) && typeof s.title === 'string') : [];
  const okBreaks = Array.isArray(pageBreaks) ? pageBreaks.filter(isTime) : [];
  if (okCuts.length) out.cuts = okCuts;
  if (okSections.length) out.sections = okSections;
  if (okBreaks.length) out.pageBreaks = okBreaks;
  const okLines = Array.isArray(lineBreaks) ? lineBreaks.filter(isTime) : [];
  if (okLines.length) out.lineBreaks = okLines;
  const okTaps = Array.isArray(barTaps) ? barTaps.filter((r) => Array.isArray(r) && r.length && r.every(isTime)) : [];
  if (okTaps.length) out.barTaps = okTaps;
  const okPlaced = Array.isArray(placedTaps) ? placedTaps.filter(isTime) : [];
  if (okPlaced.length) out.placedTaps = okPlaced;
  const okLengths = Array.isArray(barLengths) ? barLengths.filter((l) => isTime(l?.at) && isTime(l.ticks)) : [];
  if (okLengths.length) out.barLengths = okLengths;
  const okStarts = Array.isArray(barStarts) ? barStarts.filter(isTime) : [];
  if (okStarts.length) out.barStarts = okStarts;
  return out;
}

const isBar = (x: unknown): x is number => Number.isInteger(x) && (x as number) >= 0;

/** A score file's bar changes, without anything that doesn't make sense. */
function validBarChanges(c: BarChanges | undefined): BarChanges | undefined {
  if (!c || typeof c !== 'object') return undefined;
  const out: BarChanges = {};
  const deleted = Array.isArray(c.deleted) ? c.deleted.filter(isBar) : [];
  const breaks = Array.isArray(c.pageBreaks) ? c.pageBreaks.filter(isBar) : [];
  const sections = Object.entries(c.sections ?? {}).filter(([k, v]) => isBar(Number(k)) && typeof v === 'string');
  if (deleted.length) out.deleted = deleted;
  if (breaks.length) out.pageBreaks = breaks;
  const lines = Array.isArray(c.lineBreaks) ? c.lineBreaks.filter(isBar) : [];
  if (lines.length) out.lineBreaks = lines;
  if (sections.length) out.sections = Object.fromEntries(sections);
  return Object.keys(out).length ? out : undefined;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Offer `data` to the user as a download. */
export function download(data: BlobPart, name: string, type: string): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Where a project was last saved (Chrome and Edge only), so the next save starts there. */
export type SaveHandle = { name: string };

interface SavePickerWindow {
  showSaveFilePicker?(options: {
    suggestedName?: string;
    startIn?: unknown;
    types?: { description: string; accept: Record<string, string[]> }[];
  }): Promise<SaveHandle & { createWritable(): Promise<{ write(data: BlobPart): Promise<void>; close(): Promise<void> }> }>;
}

/** The project's file name for `name`, with the project extension. */
export function projectFileName(name: string): string {
  const base = fileNameFor(name.replace(/\.tabplay\.json$|\.json$/i, ''), 'tab');
  return `${base}${PROJECT_EXTENSION}`;
}

/**
 * Save a project, letting the user choose the folder and file name. Browsers with a save
 * dialog (Chrome, Edge, on https or localhost) show it, starting where the project was last
 * saved; others ask for the name and download it (to the downloads folder, or wherever the
 * browser asks). The dialog is shown first and `data` made afterwards: the browser only
 * allows the dialog straight after the click, and making the project can take a while.
 * Returns where it went, or null if the user cancelled.
 */
export async function saveProjectFile(
  data: () => Promise<BlobPart>,
  name: string,
  last?: SaveHandle,
): Promise<{ name: string; handle?: SaveHandle } | null> {
  const picker = (window as unknown as SavePickerWindow).showSaveFilePicker;
  if (picker) {
    try {
      const handle = await picker.call(window, {
        suggestedName: projectFileName(name),
        startIn: last ?? 'documents',
        types: [{ description: 'TabPdfPlay project', accept: { 'application/json': [PROJECT_EXTENSION] } }],
      });
      const body = await data();
      const out = await handle.createWritable();
      await out.write(new Blob([body], { type: 'application/json' }));
      await out.close();
      return { name: handle.name, handle };
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return null;
      throw e;
    }
  }
  const why = window.isSecureContext
    ? 'This browser has no save dialog, so the project is downloaded.'
    : 'The save dialog only works when the app is opened at localhost or https, so the project is downloaded.';
  const typed = window.prompt(`${why}\n\nSave project as`, projectFileName(name));
  if (typed === null) return null;
  const file = projectFileName(typed);
  download(await data(), file, 'application/json');
  return { name: file };
}

/** A project's name from its file name. */
export function projectNameOf(fileName: string): string {
  return fileName.replace(/\.tabplay\.json$|\.json$/i, '');
}

/** A safe file name from a user-entered title. */
export function fileNameFor(title: string, fallback = 'tab'): string {
  const clean = title.trim().replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, ' ');
  return clean || fallback;
}

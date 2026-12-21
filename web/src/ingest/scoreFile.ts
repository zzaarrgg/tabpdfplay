/**
 * Guitar Pro (and MusicXML) files as a source. alphaTab reads the file and draws the
 * chosen track as tab; the drawing becomes ordinary pages, and alphaTab's layout tells us
 * exactly where every line, bar and beat is. The notes come straight from the file, so
 * these lines never need reading by Claude.
 */
import * as alphaTab from '@coderline/alphatab';
import { DURATIONS, type Bar, type Beat, type Duration, type Note, type ParsedSystem, type Slide } from '@tabpdfplay/shared';
import type { SystemRef } from './analyse';
import type { Page } from './loadFile';
import { heardOf, noteShading } from '../playback/toAlphaTab';

const { model } = alphaTab;

export const SCORE_EXTENSIONS = ['.gp', '.gp3', '.gp4', '.gp5', '.gpx', '.musicxml', '.xml'];

export function isScoreFile(name: string): boolean {
  const lower = name.toLowerCase();
  return SCORE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function readScoreFile(bytes: Uint8Array): alphaTab.model.Score {
  try {
    return alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, new alphaTab.Settings());
  } catch {
    throw new Error('This file could not be read as Guitar Pro or MusicXML.');
  }
}

export interface TrackInfo {
  index: number;
  name: string;
  strings: number;
  /** Only 6-string tracks fit this app's tab model. */
  playable: boolean;
}

/**
 * The staff to read a track's tab from. A track can have several staves: MusicXML with
 * notation and tab staves (as our own sheet-music export writes) puts notation first,
 * with no strings. Prefer a 6-string staff, then any stringed one.
 */
export function tabStaff(track: alphaTab.model.Track): alphaTab.model.Staff {
  const strings = (s: alphaTab.model.Staff) => (s.isPercussion ? 0 : s.stringTuning.tunings.length);
  return track.staves.find((s) => strings(s) === 6) ?? track.staves.find((s) => strings(s) > 0) ?? track.staves[0];
}

export function listTracks(score: alphaTab.model.Score): TrackInfo[] {
  return score.tracks.map((t) => {
    const staff = tabStaff(t);
    const strings = staff?.isPercussion ? 0 : (staff?.stringTuning.tunings.length ?? 0);
    return { index: t.index, name: t.name || `Track ${t.index + 1}`, strings, playable: strings === 6 };
  });
}

// ---------------------------------------------------------------------------
// Notes

export interface ScoreNotes {
  /** Our bars, one per master bar. */
  bars: Bar[];
  /** Tuning, string 1 (top line) first. */
  tuning: number[];
  /** Things that won't play exactly as written. */
  warnings: string[];
}

/**
 * Convert one track to our model. `beatX` gives each beat's position across its bar
 * (0-1) from the layout, when known.
 */
export function scoreToNotes(
  score: alphaTab.model.Score,
  trackIndex: number,
  beatX?: (beat: alphaTab.model.Beat) => number | undefined,
): ScoreNotes {
  const staff = tabStaff(score.tracks[trackIndex]);
  const warnings = new Set<string>();
  let prevTs = '';

  const bars = staff.bars.map((bar, i): Bar => {
    const mb = score.masterBars[i];
    const ts = `${mb.timeSignatureNumerator}/${mb.timeSignatureDenominator}`;
    const timeSignature: [number, number] | null = ts !== prevTs ? [mb.timeSignatureNumerator, mb.timeSignatureDenominator] : null;
    prevTs = ts;
    if (mb.isRepeatStart || mb.repeatCount > 0 || mb.alternateEndings) warnings.add('Repeats are played straight through, once.');
    if (bar.voices.slice(1).some((v) => v.beats.some((b) => !b.isEmpty))) warnings.add('Only the first voice of each bar is used.');

    const beats = bar.voices[0].beats.filter((b) => !b.isEmpty);

    return {
      number: i + 1,
      timeSignature,
      tempo: mb.tempoAutomations[0]?.value ?? null,
      beats: beats.map((b, j) => toBeat(b, beatX?.(b) ?? (j + 0.5) / beats.length, warnings)),
    };
  });

  return { bars, tuning: [...staff.stringTuning.tunings], warnings: [...warnings] };
}

function toBeat(b: alphaTab.model.Beat, x: number, warnings: Set<string>): Beat {
  let duration = b.duration as number;
  if (!DURATIONS.includes(duration as Duration)) {
    warnings.add('Notes shorter than a 64th or longer than a whole note are approximated.');
    duration = duration > 64 ? 64 : 1;
  }
  const notes = b.notes.filter((n) => n.string >= 1 && n.string <= 6).map(toNote);
  return {
    x: Math.min(1, Math.max(0, x)),
    duration: duration as Duration,
    dots: Math.min(2, b.dots),
    tuplet: b.tupletNumerator > 1 ? { n: b.tupletNumerator, inSpaceOf: b.tupletDenominator } : null,
    ...(b.graceType !== model.GraceType.None && notes.length ? { grace: true } : {}),
    rest: notes.length === 0,
    palmMute: b.isPalmMute || b.notes.some((n) => n.isPalmMute),
    letRing: b.isLetRing || b.notes.some((n) => n.isLetRing),
    notes,
  };
}

function toNote(n: alphaTab.model.Note): Note {
  let slide: Slide = 'none';
  if (n.slideOutType === model.SlideOutType.Shift || n.slideOutType === model.SlideOutType.Legato) slide = 'toNext';
  else if (n.slideOutType === model.SlideOutType.OutDown) slide = 'outDown';
  else if (n.slideInType === model.SlideInType.IntoFromBelow) slide = 'inBelow';

  let bend: Note['bend'] = null;
  if (n.hasBend && n.maxBendPoint && n.maxBendPoint.value > 0) {
    const semitones = Math.round(n.maxBendPoint.value) / 2; // quarter tones -> semitones
    const last = n.bendPoints?.at(-1)?.value ?? 0;
    bend = { semitones, release: n.bendType === model.BendType.BendRelease || last < n.maxBendPoint.value };
  }

  return {
    string: 7 - n.string, // alphaTab counts from the lowest string
    fret: Math.max(0, n.fret),
    dead: n.isDead,
    tie: n.isTieDestination,
    legato: n.isHammerPullOrigin,
    slide,
    bend,
    // Notes of recordings, made by toAlphaTab.
    ...heardOf(n),
  };
}

// ---------------------------------------------------------------------------
// Rendering and layout

/** Canvas pixels per alphaTab layout unit: pages are drawn at 2x for sharp exports. */
export const PIXEL_SCALE = 2;
/** Layout width in alphaTab units, and the most a page should hold before starting another. */
export const LAYOUT_WIDTH = 1000;
export const MAX_PAGE_HEIGHT = 1400;

export function renderSettings(engine: 'html5' | 'svg', musicFont?: string): alphaTab.Settings {
  const settings = new alphaTab.Settings();
  settings.core.engine = engine;
  settings.core.enableLazyLoading = false;
  settings.display.staveProfile = alphaTab.StaveProfile.Tab;
  settings.display.layoutMode = alphaTab.LayoutMode.Page;
  settings.notation.rhythmMode = alphaTab.TabRhythmMode.ShowWithBars;
  if (musicFont) setMusicFontFamily(settings, musicFont);
  return settings;
}

/**
 * alphaTab draws music symbols in the web font its UI registered for the page (family
 * "alphaTab"). A standalone renderer has to be told that family. alphaTab keeps it in an
 * internal field (its own UI sets it the same way); there is no public setting for it, so
 * this may need updating with future alphaTab versions.
 */
type WithMusicFont = { smuflFontFamilyName?: string };
export function setMusicFontFamily(settings: alphaTab.Settings, family: string): void {
  (settings.display.resources as unknown as WithMusicFont).smuflFontFamilyName = family;
}
export function getMusicFontFamily(settings: alphaTab.Settings): string | undefined {
  return (settings.display.resources as unknown as WithMusicFont).smuflFontFamilyName;
}

/** One rendered chunk of the drawing (alphaTab draws one per line of tab, plus headers). */
export interface Partial {
  y: number;
  height: number;
  /** Master bars drawn in this chunk, or -1 for the title/header area. */
  firstBar: number;
  lastBar: number;
}

export interface PagePlan {
  /** Partials (indices into the input) drawn on this page. */
  partials: number[];
  /** Top of the page in layout units, and its height. */
  y: number;
  height: number;
}

export interface ScoreLayout {
  width: number;
  pages: PagePlan[];
  /** Geometry of each line of tab in page pixels (index, firstBar etc. filled in later). */
  systems: Omit<SystemRef, 'index' | 'firstBar' | 'page'>[];
  /** Page (0-based within this file) of each line. */
  systemPage: number[];
  /** First master bar of each line. */
  systemFirstBar: number[];
}

/**
 * Split the drawing into pages (never splitting a line of tab) and work out each line's
 * string positions, bars and bounding box in page pixels. A line starting with one of the
 * `pageBreaks` bars starts a new page.
 */
export function planLayout(
  bounds: alphaTab.rendering.BoundsLookup,
  partials: Partial[],
  width: number,
  maxPageHeight = MAX_PAGE_HEIGHT,
  pageBreaks: ReadonlySet<number> = new Set(),
): ScoreLayout {
  const order = partials.map((_, i) => i).sort((a, b) => partials[a].y - partials[b].y);
  const pages: PagePlan[] = [];
  for (const i of order) {
    const p = partials[i];
    const page = pages.at(-1);
    if (page && !pageBreaks.has(p.firstBar) && p.y + p.height - page.y <= maxPageHeight) {
      page.partials.push(i);
      page.height = p.y + p.height - page.y;
    } else {
      pages.push({ partials: [i], y: page ? p.y : 0, height: p.y + p.height - (page ? p.y : 0) });
    }
  }
  const pageOfPartial = new Map<number, number>();
  pages.forEach((pg, k) => pg.partials.forEach((i) => pageOfPartial.set(i, k)));

  const K = PIXEL_SCALE;
  const systems: ScoreLayout['systems'] = [];
  const systemPage: number[] = [];
  const systemFirstBar: number[] = [];

  for (const s of bounds.staffSystems) {
    if (!s.bars.length) continue;
    const firstBar = s.bars[0].index;
    const pi = partials.findIndex((p) => p.firstBar <= firstBar && firstBar <= p.lastBar);
    const partial = partials[pi] ?? { y: s.realBounds.y, height: s.realBounds.h, firstBar, lastBar: firstBar };
    const pageIndex = pageOfPartial.get(pi) ?? pages.length - 1;
    const top = pages[pageIndex]?.y ?? 0;

    // The tab staff's bar bounds span exactly the six string lines.
    const staff = s.bars[0].bars[0].realBounds;
    const gap = staff.h / 5;
    systems.push({
      lines: Array.from({ length: 6 }, (_, k) => (staff.y + k * gap - top) * K),
      spacing: gap * K,
      staffLeft: s.realBounds.x * K,
      staffRight: (s.realBounds.x + s.realBounds.w) * K,
      bbox: { x: 0, y: (partial.y - top) * K, w: width * K, h: partial.height * K },
      bars: s.bars.map((mb) => ({ x0: mb.realBounds.x * K, x1: (mb.realBounds.x + mb.realBounds.w) * K })),
    });
    systemPage.push(pageIndex);
    systemFirstBar.push(firstBar);
  }
  return { width, pages, systems, systemPage, systemFirstBar };
}

/** Each beat's position across its bar (0-1), from the layout. */
export function beatPositions(bounds: alphaTab.rendering.BoundsLookup): (beat: alphaTab.model.Beat) => number | undefined {
  return (beat) => {
    const bb = bounds.findBeat(beat);
    const mb = bb?.barBounds.masterBarBounds.realBounds;
    if (!bb || !mb || mb.w <= 0) return undefined;
    return (bb.onNotesX - mb.x) / mb.w;
  };
}

/** What a recording or score file is drawn from: its bars as read, and how to write them
 *  (with the user's edits in place of some) as a score. Drawing again after an edit needs
 *  only this, not reading the file or working out the bars again. */
export interface Drawable {
  /** Bars as read, without edits. Beat positions are only known once drawn. */
  read: Bar[];
  /** Lasting ID of each bar (state/barEdits.ts). */
  ids: string[];
  track: number;
  /** Bars that start a new page. */
  pageBreaks: ReadonlySet<number>;
  tuning: number[];
  /** A score to draw, with `edits` (by bar index) instead of the bars read. */
  scoreWith(edits: (Bar | undefined)[]): alphaTab.model.Score;
}

export interface Drawing {
  pages: Page[];
  systems: SystemRef[];
  /** Each line's bars as read, placed where they are drawn. */
  parsed: ParsedSystem[];
  /** The edited bars, by ID, placed where they are drawn. */
  edits: Record<string, Bar>;
}

/** The music font has to be loaded before drawing. */
export async function loadMusicFont(musicFont: string): Promise<void> {
  await document.fonts.load(`32px "${musicFont}"`).catch(() => undefined);
}

/** `bar` with its beats where `drawn`'s are, if it has as many. */
export function placeBeats(bar: Bar, drawn: Bar | undefined): Bar {
  if (!drawn || drawn.beats.length !== bar.beats.length) return bar;
  return { ...bar, beats: bar.beats.map((b, i) => ({ ...b, x: drawn.beats[i].x })) };
}

/**
 * Draw a recording or score file as tab into page canvases (browser only), with the user's
 * `edits` (by bar ID), and build the pages and lines for it. Numbering continues from
 * `start`. Lines starting with one of the `pageBreaks` bars start a new page (alphaTab must
 * also break the line there). Pages that come out the same as one of `before` keep its
 * canvas, so that an edit repaints only what it changes.
 */
export function drawScore(
  from: Drawable,
  edits: Record<string, Bar>,
  start: { page: number; system: number; bar: number },
  musicFont: string,
  before: Page[] = [],
): Drawing {
  const edited = from.ids.map((id): Bar | undefined => edits[id]);
  const score = from.scoreWith(edited);

  const settings = renderSettings('html5', musicFont);
  const renderer = new alphaTab.rendering.ScoreRenderer(settings);
  renderer.width = LAYOUT_WIDTH;
  const partials: Partial[] = [];
  const canvases: unknown[] = [];
  renderer.partialRenderFinished.on((e) => {
    partials.push({ y: e.y, height: e.height, firstBar: e.firstMasterBarIndex, lastBar: e.lastMasterBarIndex });
    canvases.push(e.renderResult);
  });
  let failure: Error | null = null;
  renderer.error.on((e) => (failure = e));
  renderer.renderScore(score, [from.track]);
  if (failure) throw failure;
  const bounds = renderer.boundsLookup;
  if (!bounds) throw new Error('The score could not be laid out.');

  const layout = planLayout(bounds, partials, LAYOUT_WIDTH, MAX_PAGE_HEIGHT, from.pageBreaks);
  const K = PIXEL_SCALE;
  const drawn = scoreToNotes(score, from.track, beatPositions(bounds)).bars;
  const same = new Map(before.map((p) => [p.content, p.canvas]));
  const pages: Page[] = layout.pages.map((plan, k) => {
    const content = pageContent(layout, k, drawn, edited);
    const kept = same.get(content);
    if (kept) return { index: start.page + k, canvas: kept, content };
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(LAYOUT_WIDTH * K);
    canvas.height = Math.ceil(plan.height * K);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (const i of plan.partials) {
      const src = canvases[i];
      const p = partials[i];
      if (src instanceof HTMLCanvasElement) ctx.drawImage(src, 0, (p.y - plan.y) * K, LAYOUT_WIDTH * K, p.height * K);
    }
    return { index: start.page + k, canvas, content };
  });

  let bar = start.bar;
  const systems: SystemRef[] = layout.systems.map((geom, i) => {
    const barIds = geom.bars.map((_, j) => from.ids[layout.systemFirstBar[i] + j]);
    const sys: SystemRef = { ...geom, page: start.page + layout.systemPage[i], index: start.system + i, firstBar: bar, fromScore: true, barIds };
    bar += geom.bars.length;
    return sys;
  });
  const parsed: ParsedSystem[] = layout.systems.map((geom, i) => ({
    bars: geom.bars.map((_, j) => {
      const k = layout.systemFirstBar[i] + j;
      return placeBeats(from.read[k], drawn[k]);
    }),
  }));
  const placed: Record<string, Bar> = {};
  edited.forEach((bar, k) => {
    if (bar) placed[from.ids[k]] = placeBeats(bar, drawn[k]);
  });

  renderer.destroy();
  return { pages, systems, parsed, edits: placed };
}

/** Everything that decides what page `k` looks like: where its lines and bars are, and the
 *  notes in them and in the bars either side (ties and slides reach across). */
function pageContent(layout: ScoreLayout, k: number, drawn: Bar[], edited: (Bar | undefined)[]): string {
  const lines = layout.systems.flatMap((s, i) => (layout.systemPage[i] === k ? [{ ...s, first: layout.systemFirstBar[i] }] : []));
  const first = Math.max(0, (lines[0]?.first ?? 0) - 1);
  const last = lines.length ? lines[lines.length - 1].first + lines[lines.length - 1].bars.length : 0;
  return JSON.stringify([layout.pages[k].height, lines, drawn.slice(first, last + 1), edited.slice(first, last + 1).map((b) => !!b), noteShading]);
}

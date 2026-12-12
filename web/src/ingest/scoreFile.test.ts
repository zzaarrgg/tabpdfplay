import * as alphaTab from '@coderline/alphatab';
import { describe, expect, it } from 'vitest';
import { formatBeat, fromWire, WireSystem } from '@tabpdfplay/shared';
import type { Score, ScoreBar } from '../model/score';
import { SAMPLE_BARS } from '../testing/sampleBars';
import { toGuitarPro } from '../export/guitarPro';
import { toMusicXml } from '../export/musicXml';
import { toAlphaTab } from '../playback/toAlphaTab';
import {
  beatPositions,
  isScoreFile,
  LAYOUT_WIDTH,
  MAX_PAGE_HEIGHT,
  listTracks,
  PIXEL_SCALE,
  planLayout,
  readScoreFile,
  renderSettings,
  scoreToNotes,
  type Partial,
} from './scoreFile';

/** The six example bars (testing/sampleBars.ts). */
function sampleScore(tuning?: number[]): Score {
  const bars = SAMPLE_BARS;
  const parsed = fromWire(WireSystem.parse({ bars })).system.bars;
  let ts: [number, number] = [4, 4];
  const out: ScoreBar[] = parsed.map((bar, index) => {
    ts = bar.timeSignature ?? ts;
    return { index, system: 0, page: 0, x0: 0, x1: 100, bar, timeSignature: ts, problem: null };
  });
  return { tempo: 105, bars: out, tuning };
}

/** Beats without their x position, which depends on layout. */
const rhythmAndNotes = (bars: { beats: Parameters<typeof formatBeat>[0][] }[]) =>
  bars.map((b) => b.beats.map((bt) => formatBeat(bt).replace(/^\S+ /, '')));

describe('reading Guitar Pro and MusicXML', () => {
  it('recognises score files by extension', () => {
    expect(['a.gp', 'b.GP5', 'c.gpx', 'd.gp3', 'e.musicxml', 'f.xml'].every(isScoreFile)).toBe(true);
    expect(['a.png', 'b.pdf', 'c.tabplay.json'].some(isScoreFile)).toBe(false);
  });

  it('reads back exactly the notes, rhythm, time signatures and tempo of a .gp file', () => {
    const sample = sampleScore();
    const score = readScoreFile(toGuitarPro(sample));
    const notes = scoreToNotes(score, 0);
    expect(rhythmAndNotes(notes.bars)).toEqual(rhythmAndNotes(sample.bars.map((b) => b.bar!)));
    expect(notes.bars.map((b) => b.timeSignature?.join('/') ?? null)).toEqual(['4/4', '2/4', '4/4', '2/4', '4/4', null]);
    expect(notes.bars[0].tempo).toBe(105);
    expect(notes.bars.map((b) => b.number)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(notes.tuning).toEqual([64, 59, 55, 50, 45, 40]);
    expect(notes.warnings).toEqual([]);
  });

  it('keeps a custom tuning and reads MusicXML too', () => {
    const sample = sampleScore([62, 57, 55, 50, 45, 38]);
    const xml = readScoreFile(new TextEncoder().encode(toMusicXml(sample)));
    const notes = scoreToNotes(xml, 0);
    expect(notes.tuning).toEqual([62, 57, 55, 50, 45, 38]);
    // MusicXML has no standard let ring / palm mute marks, so those don't survive it.
    const withoutMarks = (rows: string[][]) => rows.map((r) => r.map((s) => s.replace(/ (LR|PM)\b/g, '')));
    expect(rhythmAndNotes(notes.bars)).toEqual(withoutMarks(rhythmAndNotes(sample.bars.map((b) => b.bar!))));
  });

  it('lists tracks and marks the ones that fit 6-string tab', () => {
    const score = readScoreFile(toGuitarPro(sampleScore()));
    expect(listTracks(score)).toEqual([{ index: 0, name: 'Guitar', strings: 6, playable: true }]);
  });

  it('rejects files it cannot read', () => {
    expect(() => readScoreFile(new TextEncoder().encode('not a score'))).toThrow(/could not be read/);
  });
});

/** Render with alphaTab's SVG engine (works without a browser) and collect partials. */
function render(score: alphaTab.model.Score) {
  const renderer = new alphaTab.rendering.ScoreRenderer(renderSettings('svg'));
  renderer.width = LAYOUT_WIDTH;
  const partials: Partial[] = [];
  renderer.partialRenderFinished.on((e) =>
    partials.push({ y: e.y, height: e.height, firstBar: e.firstMasterBarIndex, lastBar: e.lastMasterBarIndex }),
  );
  renderer.renderScore(score, [0]);
  return { bounds: renderer.boundsLookup!, partials };
}

describe('laying out a rendered score', () => {
  const score = readScoreFile(toGuitarPro(sampleScore()));
  const { bounds, partials } = render(score);

  it('finds every bar once, with six evenly spaced string lines per line of tab', () => {
    const layout = planLayout(bounds, partials, LAYOUT_WIDTH);
    expect(layout.systems.reduce((n, s) => n + s.bars.length, 0)).toBe(6);
    expect(layout.systemFirstBar[0]).toBe(0);
    for (const s of layout.systems) {
      const gaps = s.lines.slice(1).map((y, k) => y - s.lines[k]);
      gaps.forEach((g) => expect(g).toBeCloseTo(s.spacing));
      expect(s.spacing).toBeGreaterThan(10 * PIXEL_SCALE);
      // The line of tab sits inside its box, and bars run left to right inside the staff.
      expect(s.lines[0]).toBeGreaterThan(s.bbox.y);
      expect(s.lines[5]).toBeLessThan(s.bbox.y + s.bbox.h);
      s.bars.forEach((b, k) => {
        expect(b.x1).toBeGreaterThan(b.x0);
        if (k > 0) expect(b.x0).toBeCloseTo(s.bars[k - 1].x1);
      });
    }
  });

  it('starts a new page rather than splitting a line of tab', () => {
    const layout = planLayout(bounds, partials, LAYOUT_WIDTH, 300);
    expect(layout.pages.length).toBeGreaterThan(1);
    for (const page of layout.pages) {
      // Every page fits its partials exactly, end to end.
      // (the first page also keeps the top margin above the title, so it starts at 0).
      const ps = page.partials.map((i) => partials[i]);
      expect(page === layout.pages[0] ? 0 : Math.min(...ps.map((p) => p.y))).toBeCloseTo(page.y);
      expect(Math.max(...ps.map((p) => p.y + p.height)) - page.y).toBeCloseTo(page.height);
    }
    // Pages only go forwards, and each line lies within its page.
    layout.systemPage.forEach((p, i) => {
      if (i > 0) expect(p).toBeGreaterThanOrEqual(layout.systemPage[i - 1]);
      expect(layout.systems[i].bbox.y).toBeGreaterThanOrEqual(0);
      expect(layout.systems[i].bbox.y + layout.systems[i].bbox.h).toBeLessThanOrEqual(layout.pages[p].height * PIXEL_SCALE + 1e-6);
    });
  });

  it('starts a line and a page at a page break, with the section title above it', () => {
    const ours = sampleScore();
    ours.bars[3] = { ...ours.bars[3], pageBreak: true, section: 'Second part' };
    const at = toAlphaTab(ours);
    expect(at.masterBars[3].section?.text).toBe('Second part');
    const r = render(at);
    const layout = planLayout(r.bounds, r.partials, LAYOUT_WIDTH, MAX_PAGE_HEIGHT, new Set([3]));
    const line = layout.systemFirstBar.indexOf(3);
    expect(line).toBeGreaterThan(0);
    expect(layout.systemPage[line]).toBe(layout.systemPage[line - 1] + 1);
    // Without the break, everything fits on one page.
    expect(planLayout(bounds, partials, LAYOUT_WIDTH).pages).toHaveLength(1);
  });

  it('places beats left to right across their bars', () => {
    const notes = scoreToNotes(score, 0, beatPositions(bounds));
    for (const bar of notes.bars) {
      const xs = bar.beats.map((b) => b.x);
      xs.forEach((x, k) => {
        expect(x).toBeGreaterThan(0);
        expect(x).toBeLessThan(1);
        if (k > 0) expect(x).toBeGreaterThan(xs[k - 1]);
      });
    }
  });
});

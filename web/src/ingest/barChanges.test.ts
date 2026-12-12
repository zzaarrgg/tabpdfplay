import * as alphaTab from '@coderline/alphatab';
import { describe, expect, it } from 'vitest';
import { parseBeat, type Bar } from '@tabpdfplay/shared';
import type { Score, ScoreBar } from '../model/score';
import { toGuitarPro } from '../export/guitarPro';
import { applyBarChanges, hasBarChanges, sectionText } from './barChanges';
import { readScoreFile, scoreToNotes } from './scoreFile';

/** Five bars of a whole note on the top string, fret = bar number; bar 3's note is tied
 *  from bar 2, bar 2 starts section "B" and changes the tempo to 90. Read back as a file. */
function file(): alphaTab.model.Score {
  const bars: ScoreBar[] = [1, 2, 3, 4, 5].map((n, index) => {
    const fret = n === 3 ? 2 : n;
    const beat = parseBeat(`0.5 1 1:${fret}`);
    if (n === 3) beat.notes = beat.notes.map((note) => ({ ...note, tie: true }));
    const bar: Bar = { number: n, timeSignature: n === 1 ? [4, 4] : null, tempo: n === 2 ? 90 : null, beats: [beat] };
    return { index, system: 0, page: 0, x0: 0, x1: 1, bar, timeSignature: [4, 4], problem: null, ...(n === 2 && { section: 'B' }) };
  });
  const ours: Score = { tempo: 120, bars };
  return readScoreFile(toGuitarPro(ours, { title: 'Test' }));
}

const frets = (score: alphaTab.model.Score) => scoreToNotes(score, 0).bars.map((b) => b.beats[0].notes[0].fret);

describe('bar changes to score files', () => {
  it('leaves a file alone without changes', () => {
    const { score, kept, pageBreaks } = applyBarChanges(file());
    expect(kept).toEqual([0, 1, 2, 3, 4]);
    expect(frets(score)).toEqual([1, 2, 2, 4, 5]);
    expect(pageBreaks.size).toBe(0);
    expect(hasBarChanges({})).toBe(false);
    expect(hasBarChanges({ deleted: [1] })).toBe(true);
  });

  it('deletes bars, striking afresh a note tied over from them', () => {
    const { score, kept } = applyBarChanges(file(), { deleted: [1] });
    expect(kept).toEqual([0, 2, 3, 4]);
    expect(frets(score)).toEqual([1, 2, 4, 5]);
    expect(scoreToNotes(score, 0).bars.map((b) => b.number)).toEqual([1, 2, 3, 4]);
    expect(score.masterBars[1].previousMasterBar).toBe(score.masterBars[0]);
    expect(scoreToNotes(score, 0).bars[1].beats[0].notes[0].tie).toBe(false);
    // Without the deletion the note stays tied.
    expect(scoreToNotes(file(), 0).bars[2].beats[0].notes[0].tie).toBe(true);
  });

  it('moves a title and tempo change from deleted bars to the bar after', () => {
    const { score } = applyBarChanges(file(), { deleted: [1] });
    expect(sectionText(score.masterBars[1])).toBe('B');
    expect(score.masterBars[1].tempoAutomations[0]?.value).toBe(90);
  });

  it('sets, changes and removes section titles', () => {
    const { score } = applyBarChanges(file(), { sections: { 0: 'Intro', 1: '' } });
    expect(score.masterBars.map(sectionText)).toEqual(['Intro', undefined, undefined, undefined, undefined]);
  });

  it('starts pages where asked, counted after deletions', () => {
    const { score, pageBreaks } = applyBarChanges(file(), { deleted: [1], pageBreaks: [0, 3] });
    // Bar 0 already starts the first page.
    expect([...pageBreaks]).toEqual([2]);
    expect([...(score.tracks[0].lineBreaks ?? [])]).toEqual([2]);
  });

  it('keeps repeat signs balanced', () => {
    const repeated = () => {
      const s = file();
      s.masterBars[1].isRepeatStart = true;
      s.masterBars[2].repeatCount = 2;
      return s;
    };
    const one = applyBarChanges(repeated(), { deleted: [1] }).score;
    expect(one.masterBars[1].isRepeatStart).toBe(true);
    expect(one.masterBars[1].repeatCount).toBe(2);
    const end = applyBarChanges(repeated(), { deleted: [2] }).score;
    expect(end.masterBars[1].repeatCount).toBe(2);
    const both = applyBarChanges(repeated(), { deleted: [1, 2] }).score;
    expect(both.masterBars.some((mb) => mb.isRepeatStart || mb.repeatCount)).toBe(false);
  });

  it('refuses to delete every bar', () => {
    expect(() => applyBarChanges(file(), { deleted: [0, 1, 2, 3, 4] })).toThrow(/Every bar/);
  });
});

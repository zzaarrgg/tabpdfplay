import * as alphaTab from '@coderline/alphatab';
import { describe, expect, it } from 'vitest';
import { parseBeat, type Bar } from '@tabpdfplay/shared';
import type { Score, ScoreBar } from '../model/score';
import { toGuitarPro } from '../export/guitarPro';
import { applyBarChanges, applyBarEdits, hasBarChanges, sectionText } from './barChanges';
import { readScoreFile, scoreToNotes, tabStaff } from './scoreFile';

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
    const { score, pageBreaks, lineBreaks } = applyBarChanges(file(), { deleted: [1], pageBreaks: [0, 3], lineBreaks: [0, 2] });
    expect([...lineBreaks]).toEqual([1]);
    // Bar 0 already starts the first page.
    expect([...pageBreaks]).toEqual([2]);
    expect([...(score.tracks[0].lineBreaks ?? [])].sort()).toEqual([1, 2]);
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

describe('writing edited bars into score files', () => {
  const staffOf = (s: alphaTab.model.Score) => tabStaff(s.tracks[0]);
  const read = scoreToNotes(file(), 0).bars;
  const written = (edits: (Bar | undefined)[], score = file(), from = read) => scoreToNotes(applyBarEdits(score, staffOf, from, edits), 0).bars;
  const plain = (bars: Bar[]) => bars.map((b) => ({ ...b, beats: b.beats.map((x) => ({ ...x, x: 0 })) }));
  const at = (i: number, bar: Partial<Bar>): (Bar | undefined)[] => read.map((b, k) => (k === i ? { ...b, ...bar } : undefined));

  it('changes the edited bar only', () => {
    expect(written(read.map(() => undefined))).toEqual(read);
    const bar = { ...read[3], beats: ['0.2 4. 2:7', '0.5 8 3:x', '0.8 2 R'].map(parseBeat) };
    const now = written(at(3, bar));
    expect(plain(now)).toEqual(plain(read.map((b, i) => (i === 3 ? bar : b))));
    expect(read).toEqual(scoreToNotes(file(), 0).bars);
  });

  it('carries a time signature on until the next one, and changes or removes a tempo', () => {
    const score = applyBarEdits(file(), staffOf, read, at(2, { timeSignature: [12, 8], tempo: 100 }));
    expect(score.masterBars.map((mb) => `${mb.timeSignatureNumerator}/${mb.timeSignatureDenominator}`)).toEqual(['4/4', '4/4', '12/8', '12/8', '12/8']);
    expect(scoreToNotes(score, 0).bars.map((b) => b.tempo)).toEqual([120, 90, 100, null, null]);
    expect(written(at(1, { tempo: null })).map((b) => b.tempo)).toEqual([120, null, null, null, null]);
    expect(written(at(0, { tempo: 70 }))[0].tempo).toBe(70);
  });

  it('strikes a note held over from an edited bar, if that is now another note', () => {
    const third = (bars: Bar[]) => bars[2].beats[0].notes[0];
    expect(third(written(at(1, { beats: [parseBeat('0.5 1 1:9')] })))).toMatchObject({ fret: 2, tie: false });
    expect(third(written(at(1, { beats: [parseBeat('0.5 1 R')] })))).toMatchObject({ fret: 2, tie: false });
    // The same note in another rhythm is still held over.
    expect(third(written(at(1, { beats: [parseBeat('0.2 2 2:5'), parseBeat('0.6 2 1:2')] })))).toMatchObject({ fret: 2, tie: true });
  });

  it('copes with bars too short, too long or empty, as halfway through an edit', () => {
    for (const beats of [['0.5 8 1:3'], ['0.2 1 1:3', '0.4 1 1:4'], []]) {
      const now = written(at(3, { beats: beats.map(parseBeat) }));
      expect(now).toHaveLength(5);
      expect(now[4].beats[0].notes[0].fret).toBe(5);
      if (beats.length) expect(now[3].beats).toHaveLength(beats.length);
    }
  });

  it('works with deleted bars, and keeps titles and page breaks', () => {
    const changed = applyBarChanges(file(), { deleted: [0], pageBreaks: [3] });
    const bars = scoreToNotes(changed.score, 0).bars;
    const score = applyBarEdits(changed.score, staffOf, bars, bars.map((b, i) => (i === 3 ? { ...b, beats: [parseBeat('0.5 1 1:8')] } : undefined)));
    expect(frets(score)).toEqual([2, 2, 4, 8]);
    expect(sectionText(score.masterBars[0])).toBe('B');
    expect([...(score.tracks[0].lineBreaks ?? [])]).toEqual([2]);
  });

  it('keeps other voices and repeats', () => {
    const score = file();
    score.masterBars[3].isRepeatStart = true;
    score.masterBars[4].repeatCount = 2;
    for (const bar of staffOf(score).bars) {
      const beat = new alphaTab.model.Beat();
      beat.duration = 1;
      const note = new alphaTab.model.Note();
      note.string = 1;
      note.fret = 11;
      beat.addNote(note);
      const second = new alphaTab.model.Voice();
      second.addBeat(beat);
      bar.addVoice(second);
    }
    score.finish(new alphaTab.Settings());
    const out = applyBarEdits(score, staffOf, read, at(3, { beats: [parseBeat('0.5 1 1:9')] }));
    expect(out.masterBars[3].isRepeatStart).toBe(true);
    expect(out.masterBars[4].repeatCount).toBe(2);
    expect(staffOf(out).bars.map((b) => b.voices[1].beats[0].notes[0].fret)).toEqual([11, 11, 11, 11, 11]);
    expect(frets(out)[3]).toBe(9);
  });
});

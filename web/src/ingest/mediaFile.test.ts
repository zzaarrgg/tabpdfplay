import * as alphaTab from '@coderline/alphatab';
import { describe, expect, it } from 'vitest';
import { arrange, formatBeat, parseBeat, type Detection } from '@tabpdfplay/shared';
import { addBarStart, addTaps, removeBarStart, settleTaps, addCut, barAnchor, isMediaFile, transcriptionToScore, type SavedTranscription } from './mediaFile';
import { readScoreFile, scoreToNotes } from './scoreFile';
import { decodeProject, encodeProject } from '../state/project';
import { STANDARD_TUNING } from '../model/tuning';

/** Two bars at 100 BPM: an A minor arpeggio, then eighths and a held chord. */
function detection(): Detection {
  const beat = 0.6;
  const beats = Array.from({ length: 9 }, (_, i) => 0.5 + i * beat);
  const at = (b: number) => 0.5 + b * beat;
  const notes = [
    ...[45, 52, 57, 60].map((pitch, i) => ({ start: at(i), end: at(i) + 0.55, pitch, velocity: 0.8 })),
    ...[69, 71, 72, 74].map((pitch, i) => ({ start: at(4 + i / 2), end: at(4 + i / 2) + 0.28, pitch, velocity: 0.8 })),
    ...[40, 47, 52, 56, 59, 64].map((pitch) => ({ start: at(6), end: at(8) - 0.02, pitch, velocity: 0.7 })),
  ];
  return { version: 1, duration: 6, notes, beats, downbeats: beats.filter((_, i) => i % 4 === 0) };
}

const transcription: SavedTranscription = { detection: detection(), tuning: STANDARD_TUNING };

/** Beats without their x position, which depends on layout. */
const rhythmAndNotes = (bars: { beats: Parameters<typeof formatBeat>[0][] }[]) =>
  bars.map((b) => b.beats.map((bt) => formatBeat(bt).replace(/^\S+ /, '')));

describe('audio and video sources', () => {
  it('recognises audio and video files by type or extension', () => {
    expect(['a.mp3', 'b.WAV', 'c.m4a', 'd.mp4', 'e.MOV', 'f.webm'].every((name) => isMediaFile({ name }))).toBe(true);
    expect(isMediaFile({ name: 'recording', type: 'audio/x-caf' })).toBe(true);
    expect(['a.png', 'b.pdf', 'c.gp', 'd.musicxml', 'e.tabplay.json'].some((name) => isMediaFile({ name }))).toBe(false);
  });

  it('passes the arranged bars through alphaTab unchanged', () => {
    const { score } = transcriptionToScore(transcription, 'Test');
    const expected = arrange(transcription.detection, { tuning: STANDARD_TUNING }).bars;
    const back = scoreToNotes(score, 0);
    expect(back.warnings).toEqual([]);
    expect(rhythmAndNotes(back.bars)).toEqual(rhythmAndNotes(expected));
    expect(back.bars[0].tempo).toBe(100);
    expect(score.title).toBe('Test');
  });

  it('frets the arpeggio low on the neck and the chord as an open E', () => {
    const { score } = transcriptionToScore(transcription, 'Test');
    const [bar1, bar2] = rhythmAndNotes(scoreToNotes(score, 0).bars);
    // The C may be on the B string (fret 1) or the G string (fret 5), ready for the melody.
    expect(bar1.slice(0, 3)).toEqual(['4 5:0', '4 4:2', '4 3:2']);
    expect(['4 2:1', '4 3:5']).toContain(bar1[3]);
    expect(bar2.at(-1)).toMatch(/^2 .*1:0 2:0 3:1 4:2 5:2 6:0$/);
  });

  it('writes edited bars in place of those transcribed, as often as asked', () => {
    const { score, scoreWith } = transcriptionToScore(transcription, 'Test');
    const read = scoreToNotes(score, 0).bars;
    const edited = { ...read[0], timeSignature: [3, 4] as [number, number], tempo: 80, beats: ['0.2 4 5:0', '0.5 2 4:7'].map(parseBeat) };
    const now = scoreToNotes(scoreWith([edited]), 0).bars;
    expect(rhythmAndNotes(now)).toEqual([['4 5:0', '2 4:7'], rhythmAndNotes(read)[1]]);
    expect([now[0].timeSignature, now[0].tempo]).toEqual([[3, 4], 80]);
    // Like any time signature, it carries on to the bars after.
    expect(scoreWith([edited]).masterBars[1].timeSignatureNumerator).toBe(3);
    // Those transcribed are still there to go back to.
    expect(scoreToNotes(scoreWith([]), 0).bars).toEqual(read);
  });

  it('exports to Guitar Pro and reads back the same notes', () => {
    const { score } = transcriptionToScore(transcription, 'Test');
    const settings = new alphaTab.Settings();
    const gp = new alphaTab.exporter.Gp7Exporter().export(score, settings);
    const back = scoreToNotes(readScoreFile(gp), 0);
    expect(rhythmAndNotes(back.bars)).toEqual(rhythmAndNotes(scoreToNotes(score, 0).bars));
  });

  it('says why when nothing playable was heard', () => {
    const silent: SavedTranscription = { detection: { ...detection(), notes: [] }, tuning: STANDARD_TUNING };
    expect(() => transcriptionToScore(silent, 'x')).toThrow(/No notes/);
  });

  it('saves the transcription in projects and reads it back', async () => {
    const audio = new File([new Uint8Array([1, 2, 3])], 'take.m4a', { type: 'audio/mp4' });
    const json = await encodeProject({ files: [audio], transcriptions: [transcription], results: [], edits: {} });
    const project = decodeProject(json);
    expect(project.files[0].name).toBe('take.m4a');
    expect(project.files[0].type).toBe('audio/mp4');
    expect(project.transcriptions?.[0]).toEqual(transcription);
  });

  it('writes the time signature asked for, and keeps it in projects', async () => {
    const asked: SavedTranscription = { ...transcription, timeSignature: [6, 8] };
    const { score, timeSignature } = transcriptionToScore(asked, 'Test');
    expect(timeSignature).toEqual([6, 8]);
    expect(scoreToNotes(score, 0).bars[0].timeSignature).toEqual([6, 8]);
    const plain = transcriptionToScore(transcription, 'Test');
    expect(plain.timeSignature).toEqual([4, 4]);
    // Where every beat falls, for playing the recording in step: 2 bars of 4, from 0.5 s.
    expect(plain.timing.bars).toHaveLength(2);
    expect(plain.timing.bars.every((b) => b.length === 5)).toBe(true);
    expect(plain.timing.bars[0][0]).toBeCloseTo(0.5, 1);
    expect(plain.timing.bars[1][0]).toBe(plain.timing.bars[0][4]);
    const audio = new File([new Uint8Array([1, 2, 3])], 'take.m4a', { type: 'audio/mp4' });
    const back = decodeProject(await encodeProject({ files: [audio], transcriptions: [asked], results: [], edits: {} }));
    expect(back.transcriptions?.[0]?.timeSignature).toEqual([6, 8]);
  });

  it('leaves out notes that were probably not played unless all notes are asked for, and keeps that in projects', async () => {
    // Attacks measured, as the helper gives them now, plus a quiet, short note an octave
    // below the arpeggio's E with a weak attack: the kind of false note the model drops.
    const d = detection();
    const e = d.notes[1];
    const notes = [
      ...d.notes.map((n) => ({ ...n, rise: 20, phaseMin: 1.5, phaseMean: 1.5 })),
      { start: e.start + 0.01, end: e.start + 0.1, pitch: e.pitch - 12, velocity: 0.3, rise: 0.5, phaseMin: 0.05, phaseMean: 0.1 },
    ];
    const heard: SavedTranscription = { detection: { ...d, notes }, tuning: STANDARD_TUNING };
    expect(transcriptionToScore(heard, 'x').warnings.join(' ')).toMatch(/notes? that were probably not played were left out/);
    const all: SavedTranscription = { ...heard, keepAllNotes: true };
    expect(transcriptionToScore(all, 'x').warnings.join(' ')).not.toMatch(/probably not played/);
    const audio = new File([new Uint8Array([1, 2, 3])], 'take.m4a', { type: 'audio/mp4' });
    const odd = { ...heard, keepAllNotes: 'yes' as unknown as boolean };
    const back = decodeProject(await encodeProject({ files: [audio, audio], transcriptions: [all, odd], results: [], edits: {} }));
    expect(back.transcriptions?.[0]?.keepAllNotes).toBe(true);
    expect(back.transcriptions?.[1]?.keepAllNotes).toBeUndefined();
  });

  it("leaves the guitar detector's notes as heard, and keeps which detector it was in projects", async () => {
    const heard: SavedTranscription = {
      ...transcription,
      detection: { ...transcription.detection, detector: 'guitar', notes: transcription.detection.notes.map(({ start, end, pitch, velocity }) => ({ start, end, pitch, velocity })) },
    };
    expect(transcriptionToScore(heard, 'x').warnings).toEqual([]);
    const file = new File([new Uint8Array([1])], 'song.m4a');
    const json = await encodeProject({ files: [file], transcriptions: [heard], results: [], edits: {} });
    expect(decodeProject(json).transcriptions?.[0]).toEqual(heard);
  });

  it('ignores a damaged transcription in a project rather than failing', async () => {
    const audio = new File([new Uint8Array([1])], 'take.m4a', { type: 'audio/mp4' });
    const body = JSON.parse(await encodeProject({ files: [audio], transcriptions: [transcription], results: [], edits: {} }));
    body.files[0].transcription.detection.notes = 'oops';
    expect(decodeProject(JSON.stringify(body)).transcriptions?.[0]).toBeUndefined();
  });

  describe('deleting bars, section titles and page breaks', () => {
    /** Three bars: the two above, then a bar of E held over from the second bar's chord. */
    function threeBars(): SavedTranscription {
      const d = detection();
      const beat = 0.6;
      const at = (b: number) => 0.5 + b * beat;
      const beats = Array.from({ length: 13 }, (_, i) => 0.5 + i * beat);
      const notes = [
        ...d.notes.filter((n) => n.pitch !== 64),
        { start: at(6), end: at(9) + 0.25, pitch: 64, velocity: 0.7 },
        ...[67, 69, 71].map((pitch, i) => ({ start: at(9 + i), end: at(9 + i) + 0.55, pitch, velocity: 0.8 })),
      ];
      return { detection: { ...d, duration: 9, notes, beats, downbeats: beats.filter((_, i) => i % 4 === 0) }, tuning: STANDARD_TUNING };
    }

    it('leaves out deleted bars, keeping where the rest are in the recording', () => {
      const t = threeBars();
      const all = transcriptionToScore(t, 'x');
      expect(all.timing.bars).toHaveLength(3);
      const [b1, b2, b3] = all.timing.bars;
      const cut = transcriptionToScore({ ...t, cuts: [[b2[0], b2[4]]] }, 'x');
      expect(cut.timing.bars).toEqual([b1, b3]);
      const bars = scoreToNotes(cut.score, 0).bars;
      expect(bars.map((b) => b.number)).toEqual([1, 2]);
      // The E held over from the deleted bar is struck afresh, not tied to nothing.
      expect(bars[1].beats[0].notes.every((n) => !n.tie)).toBe(true);
      expect(scoreToNotes(all.score, 0).bars[2].beats[0].notes.some((n) => n.tie)).toBe(true);
    });

    it('refuses to delete every bar', () => {
      const t = threeBars();
      expect(() => transcriptionToScore({ ...t, cuts: [[0, 99]] }, 'x')).toThrow(/deleted/);
    });

    it('merges cuts that touch', () => {
      expect(addCut([[1, 2]], [2, 3])).toEqual([[1, 3]]);
      expect(addCut([[5, 6]], [1, 2])).toEqual([
        [1, 2],
        [5, 6],
      ]);
    });

    it('puts section titles and page breaks on the bars playing at their times', () => {
      const t = threeBars();
      const { timing } = transcriptionToScore(t, 'x');
      const marked = transcriptionToScore(
        { ...t, sections: [{ at: barAnchor(timing.bars[0]), title: 'Intro' }, { at: barAnchor(timing.bars[2]), title: 'B' }], pageBreaks: [barAnchor(timing.bars[2])], lineBreaks: [barAnchor(timing.bars[1])] },
        'x',
      );
      expect(marked.marks).toEqual([{ section: 'Intro' }, { lineBreak: true }, { section: 'B', pageBreak: true }]);
      const mbs = marked.score.masterBars;
      expect(mbs[0].section?.text).toBe('Intro');
      expect(mbs[2].section?.text).toBe('B');
      expect([...(marked.score.tracks[0].lineBreaks ?? [])]).toEqual([1, 2]);
      // Titles on a deleted bar move to the bar after it.
      const cut = transcriptionToScore({ ...t, cuts: [[timing.bars[1][0], timing.bars[1][4]]], sections: [{ at: barAnchor(timing.bars[1]), title: 'A' }] }, 'x');
      expect(cut.marks).toEqual([{}, { section: 'A' }]);
    });

    it('puts bar lines where the user tapped, keeping deleted stretches and their edges', async () => {
      const t = threeBars();
      const plain = transcriptionToScore(t, 'x');
      const beatOf = (b: number) => 0.5 + b * 0.6;
      // Really 3 beats a bar.
      const tapped: SavedTranscription = { ...t, barTaps: [[0, 3, 6, 9].map(beatOf)] };
      const r = transcriptionToScore(tapped, 'x');
      expect(r.timeSignature).toEqual([3, 4]);
      expect(r.timing.bars.map((b) => b[0])).toEqual([0, 3, 6, 9].map((b) => expect.closeTo(beatOf(b), 2)));
      expect(r.marks.every((m) => m.tapped)).toBe(true);
      const strikes = (s: typeof r) => scoreToNotes(s.score, 0).bars.flatMap((b) => b.beats.flatMap((x) => x.notes.filter((n) => !n.tie).map((n) => `${n.string}:${n.fret}`)));
      expect(strikes(r)).toEqual(strikes(plain));
      // The second of the original bars deleted: what is left either side stays.
      const cut = transcriptionToScore({ ...tapped, cuts: [[beatOf(4), beatOf(8)]] }, 'x');
      expect(cut.timing.bars.map((b) => [b[0], b.at(-1)])).toEqual(
        [[0, 3], [3, 4], [8, 9], [9, 12]].map(([a, b]) => [expect.closeTo(beatOf(a), 2), expect.closeTo(beatOf(b), 2)]),
      );
      const audio = new File([new Uint8Array([1])], 'take.m4a', { type: 'audio/mp4' });
      const save = async (barTaps: unknown) =>
        decodeProject(await encodeProject({ files: [audio], transcriptions: [{ ...t, barTaps: barTaps as number[][] }], results: [], edits: {} })).transcriptions?.[0]?.barTaps;
      expect(await save([[1, 2], [5]])).toEqual([[1, 2], [5]]);
      expect(await save([[1, 'x'], [], [3]])).toEqual([[3]]);
    });

    it('replaces taps tapped again, and takes single ones away', () => {
      const bars = Array.from({ length: 10 }, (_, j) => [0, 1, 2, 3, 4].map((k) => j * 2 + k / 2));
      const hints = addTaps({}, [2, 4, 6, 8, 10], bars);
      expect(hints).toEqual({ barTaps: [[2, 4, 6, 8, 10]], barStarts: [] });
      // Tapped again from 4.5 to 6.5: the old taps there go, those either side stay.
      expect(addTaps(hints, [4.5, 6.5], bars).barTaps).toEqual([[2], [4.5, 6.5], [8, 10]]);
      expect(addTaps(hints, [14], bars).barTaps).toEqual([[2, 4, 6, 8, 10], [14]]);
      expect(removeBarStart(hints, 6.1, bars).barTaps).toEqual([[2, 4], [8, 10]]);
      expect(removeBarStart(hints, 15, bars)).toEqual(hints);
      expect(removeBarStart({ barTaps: [[3]] }, 3, bars).barTaps).toEqual([]);
    });

    it('keeps bar starts set exactly beside each other, replacing only taps near them', () => {
      const bars = Array.from({ length: 10 }, (_, j) => [0, 1, 2, 3, 4].map((k) => j * 2 + k / 2));
      const one = addBarStart({ barTaps: [[2, 4, 6, 8]] }, 6.5, bars);
      expect(one).toEqual({ barTaps: [[2, 4], [8]], barStarts: [6.5] });
      const two = addBarStart(one, 6.75, bars);
      expect(two.barStarts).toEqual([6.5, 6.75]);
      expect(addBarStart(two, 6.5, bars)).toEqual(two);
      expect(removeBarStart(two, 6.5, bars)).toEqual({ ...two, barStarts: [6.75] });
      // Tapping the passage again takes over from both.
      expect(addTaps(two, [5, 7, 9], bars)).toEqual({ barTaps: [[2, 4], [5, 7, 9]], barStarts: [] });
    });

    it('keeps taps where they were drawn when others are changed', () => {
      const t = threeBars();
      const beatOf = (b: number) => 0.5 + b * 0.6;
      const late = [0, 4, 5, 8].map((b) => beatOf(b) + 0.11);
      const first = transcriptionToScore({ ...t, timeSignature: [4, 4], barTaps: [late] }, 'x');
      expect(first.timing.placed.placedTaps).toEqual([0, 4, 5, 8].map((b) => expect.closeTo(beatOf(b), 2)));
      // One set right: too few taps are left to tell that they were late, but they stay.
      const settled = settleTaps({ barTaps: [late] }, first.timing.placed);
      expect(settled.barTaps).toBeUndefined();
      const hints = removeBarStart(settled, first.timing.placed.placedTaps[2], first.timing.bars);
      expect(hints.placedTaps).toHaveLength(3);
      const r = transcriptionToScore({ ...t, timeSignature: [4, 4], ...hints }, 'x');
      expect(r.timing.bars.map((b) => b[0])).toEqual([0, 4, 8].map((b) => expect.closeTo(beatOf(b), 2)));
    });

    it('replaces a tap beside a bar start set exactly, but not one further off', () => {
      const bars = Array.from({ length: 10 }, (_, j) => [0, 1, 2, 3, 4].map((k) => j * 2 + k / 2));
      const placed = { placedTaps: [4, 6, 8], barLengths: [] };
      expect(addBarStart(placed, 6.25, bars)).toMatchObject({ placedTaps: [4, 8], barStarts: [6.25] });
      expect(addBarStart(placed, 5.25, bars)).toMatchObject({ placedTaps: [4, 6, 8], barStarts: [5.25] });
      expect(addTaps(placed, [6.5, 8.5], bars)).toMatchObject({ placedTaps: [4], barTaps: [[6.5, 8.5]] });
    });

    it('flags bars left another length between bar starts', () => {
      const t = threeBars();
      const r = transcriptionToScore({ ...t, timeSignature: [4, 4], barStarts: [0.5 + 6 * 0.6] }, 'x');
      expect(r.marks.map((m) => m.problem?.split(';')[0])).toEqual([undefined, 'this bar is 2/4 where the bars are 4/4', undefined, undefined]);
    });

    it('saves bar starts set exactly', async () => {
      const audio = new File([new Uint8Array([1])], 'take.m4a', { type: 'audio/mp4' });
      const save = async (barStarts: unknown) =>
        decodeProject(await encodeProject({ files: [audio], transcriptions: [{ ...threeBars(), barStarts: barStarts as number[] }], results: [], edits: {} })).transcriptions?.[0]?.barStarts;
      expect(await save([1.5, 4])).toEqual([1.5, 4]);
      expect(await save(['x'])).toBeUndefined();
    });

    it('keeps them in projects', async () => {
      const t: SavedTranscription = { ...threeBars(), placedTaps: [0.5, 2.9], barLengths: [{ at: 0.5, ticks: 72 }], cuts: [[1, 2]], sections: [{ at: 0.6, title: 'Intro' }], pageBreaks: [3] };
      const audio = new File([new Uint8Array([1])], 'take.m4a', { type: 'audio/mp4' });
      const back = decodeProject(await encodeProject({ files: [audio], transcriptions: [t], results: [], edits: {} }));
      expect(back.transcriptions?.[0]).toEqual(t);
      const body = JSON.parse(await encodeProject({ files: [audio], transcriptions: [t], results: [], edits: {} }));
      body.files[0].transcription.cuts = [[2, 1], 'x'];
      expect(decodeProject(JSON.stringify(body)).transcriptions?.[0]?.cuts).toBeUndefined();
    });
  });
});

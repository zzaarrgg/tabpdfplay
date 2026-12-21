import { describe, expect, it } from 'vitest';
import { fromWire, type ParseResponse } from '@tabpdfplay/shared';
import { bytesToBase64, decodeProject, encodeProject, fileNameFor, isProjectFileName, matchResults } from './project';

const result: ParseResponse = {
  system: fromWire({ bars: [{ number: 1, time: '4/4', tempo: 105, beats: ['0.5 1 6:0'] }] }).system,
  problems: [],
  fixes: [],
  cached: false,
  backend: 'claude-cli',
  elapsedMs: 1,
};

describe('project files', () => {
  it('round-trips several source files, results, bar edits, bar changes, tuning and player settings', async () => {
    const a = new Uint8Array([137, 80, 78, 71, 0, 255, 1, 2]);
    const b = new Uint8Array([37, 80, 68, 70, 9]);
    const edited = fromWire({ bars: [{ number: 1, time: '4/4', tempo: 105, beats: ['0.5 1 6:3'] }] }).system;
    const json = await encodeProject({
      files: [new File([a], 'page1.png', { type: 'image/png' }), new File([b], 'page2.pdf', { type: 'application/pdf' })],
      tracks: [undefined, 3],
      results: [result, null, result],
      barChanges: [undefined, { deleted: [4, 5], sections: { 0: 'Intro', 7: '' }, pageBreaks: [6], lineBreaks: [3] }],
      edits: { '1:7': edited.bars[0] },
      tuning: [64, 59, 55, 50, 45, 38],
      bpm: 90,
      program: 29,
    });
    const back = decodeProject(json);
    expect(back.files.map((f) => [f.name, f.type])).toEqual([['page1.png', 'image/png'], ['page2.pdf', 'application/pdf']]);
    expect(new Uint8Array(await back.files[0].arrayBuffer())).toEqual(a);
    expect(new Uint8Array(await back.files[1].arrayBuffer())).toEqual(b);
    expect(back.tracks).toEqual([undefined, 3]);
    expect(back.results).toEqual([result, null, result]);
    expect(back.edits).toEqual({ '1:7': edited.bars[0] });
    expect(back.lineEdits).toBeUndefined();
    expect(back.barChanges).toEqual([undefined, { deleted: [4, 5], sections: { 0: 'Intro', 7: '' }, pageBreaks: [6], lineBreaks: [3] }]);
    expect(back).toMatchObject({ tuning: [64, 59, 55, 50, 45, 38], bpm: 90, program: 29 });
  });

  it('still opens version 1 projects (one file, standard tuning)', () => {
    const v1 = JSON.stringify({
      app: 'tabpdfplay',
      version: 1,
      file: { name: 'song.png', type: 'image/png', data: bytesToBase64(new Uint8Array([1, 2, 3])) },
      results: [result],
      edits: {},
      bpm: 100,
    });
    const back = decodeProject(v1);
    expect(back.files.map((f) => f.name)).toEqual(['song.png']);
    expect(back.results).toEqual([result]);
    expect(back.tuning).toBeUndefined();
    expect(back.bpm).toBe(100);
  });

  it('reads the line edits of version 2 projects, to be turned into bar edits', () => {
    const edited = fromWire({ bars: [{ number: 1, time: '4/4', tempo: 105, beats: ['0.5 1 6:3'] }] }).system;
    const v2 = JSON.stringify({
      app: 'tabpdfplay',
      version: 2,
      files: [{ name: 'a.png', type: 'image/png', data: 'AA==' }],
      results: [result],
      edits: { 0: edited },
    });
    const back = decodeProject(v2);
    expect(back.edits).toEqual({});
    expect(back.lineEdits).toEqual({ 0: edited });
  });

  it('matches saved results to lines when a recording or score file is now drawn on fewer or more lines', () => {
    const heard = { ...result, backend: 'transcribed' };
    const score = { ...result, backend: 'score file' };
    // The same number of lines: one for one.
    expect(matchResults([true, false], [heard, result])).toEqual([0, 1]);
    // Only a recording, now a line shorter: nothing is needed from the saved lines.
    expect(matchResults([true, true], [heard, heard, heard])).toEqual([null, null]);
    // Image lines (one not read yet) around them keep their own results.
    expect(matchResults([false, true, false, true, true, false], [result, heard, heard, null, score, result])).toEqual([0, 1, 2, 3, 4, 5]);
    expect(matchResults([false, true, false, true, false], [result, heard, heard, null, score, result])).toEqual([0, null, 3, null, 5]);
    // Different image lines: no telling which is which.
    expect(matchResults([false, false, true], [result, heard])).toBeUndefined();
  });

  it('rejects files that are not projects, and ignores a bad tuning', () => {
    expect(() => decodeProject('not json')).toThrow(/not a TabPdfPlay project/);
    expect(() => decodeProject('{"hello":1}')).toThrow(/not a TabPdfPlay project/);
    expect(() => decodeProject('{"app":"tabpdfplay","version":9}')).toThrow(/newer or unknown version/);
    const bad = JSON.stringify({ app: 'tabpdfplay', version: 2, files: [{ name: 'a.png', type: 'image/png', data: 'AA==' }], results: [], edits: {}, tuning: [1, 2] });
    expect(decodeProject(bad).tuning).toBeUndefined();
  });

  it('recognises project file names and cleans titles for file names', () => {
    expect(isProjectFileName('Song.tabplay.json')).toBe(true);
    expect(isProjectFileName('song.png')).toBe(false);
    expect(fileNameFor('  Riff: bars 3/4  ')).toBe('Riff bars 34');
    expect(fileNameFor('   ')).toBe('tab');
  });
});

import * as alphaTab from '@coderline/alphatab';
import { describe, expect, it } from 'vitest';
import { fromWire, WireSystem, type Beat } from '@tabpdfplay/shared';
import type { SystemRef } from '../ingest/analyse';
import type { Score, ScoreBar } from '../model/score';
import { SAMPLE_BARS } from '../testing/sampleBars';
import { toGuitarPro } from './guitarPro';
import { toMusicXml } from './musicXml';
import { toMidi } from './midi';
import { listTracks, scoreToNotes, tabStaff } from '../ingest/scoreFile';
import { sectionLayout, sliceScore } from './section';

/** The six example bars (testing/sampleBars.ts). */
function sampleScore(): Score {
  const bars = SAMPLE_BARS;
  const parsed = fromWire(WireSystem.parse({ bars })).system.bars;
  let ts: [number, number] = [4, 4];
  const out: ScoreBar[] = parsed.map((bar, index) => {
    ts = bar.timeSignature ?? ts;
    return { index, system: 0, page: 0, x0: 0, x1: 100, bar, timeSignature: ts, problem: null };
  });
  return { tempo: 105, bars: out };
}

/** Comparable summary of every beat: rhythm plus notes as alphaTab string:fret. */
function ours(score: Score): string[][] {
  return score.bars.map((sb) =>
    (sb.bar?.beats ?? []).map((b) => {
      const rhythm = `${b.duration}${'.'.repeat(b.dots)}${b.tuplet ? `t${b.tuplet.n}` : ''}`;
      const notes = b.rest ? 'R' : b.notes.map((n) => `${7 - n.string}:${n.fret}`).sort().join(' ');
      return `${rhythm} ${notes}`;
    }),
  );
}

function theirs(at: alphaTab.model.Score): string[][] {
  return at.tracks[0].staves[0].bars.map((bar) =>
    bar.voices[0].beats
      .filter((b) => !b.isEmpty)
      .map((b) => {
        const rhythm = `${b.duration}${'.'.repeat(b.dots)}${b.tupletNumerator > 1 ? `t${b.tupletNumerator}` : ''}`;
        const notes = b.notes.length ? b.notes.map((n) => `${n.string}:${n.fret}`).sort().join(' ') : 'R';
        return `${rhythm} ${notes}`;
      }),
  );
}

const load = (data: Uint8Array) => alphaTab.importer.ScoreLoader.loadScoreFromBytes(data, new alphaTab.Settings());

describe('grace notes', () => {
  const beats = ['0.05 g8 3:5', '0.1 4 3:7', '0.3 g8 2:5h', '0.4 8t3 2:8', '0.5 8t3 2:5', '0.6 8t3 3:7', '0.8 2 3:5'];
  const bars = fromWire({ bars: [1, 2].map((number) => ({ number, time: number === 1 ? '4/4' : null, tempo: null, beats })) }).system.bars;
  const score: Score = {
    tempo: 120,
    bars: bars.map((bar, index) => ({ index, system: 0, page: 0, x0: 0, x1: 100, bar, timeSignature: [4, 4] as [number, number], problem: null })),
  };

  it('keep their place and length through Guitar Pro and MusicXML', () => {
    for (const data of [toGuitarPro(score), new TextEncoder().encode(toMusicXml(score))]) {
      const back = scoreToNotes(load(data), 0);
      expect(back.warnings).toEqual([]);
      expect(back.bars.map((b) => b.beats.map((x) => `${x.grace ? 'g' : ''}${x.duration} ${x.notes.map((n) => `${n.string}:${n.fret}`)}`))).toEqual(
        bars.map((b) => b.beats.map((x) => `${x.grace ? 'g' : ''}${x.duration} ${x.notes.map((n) => `${n.string}:${n.fret}`)}`)),
      );
    }
  });

  it('take no time from the bar', () => {
    const at = load(toGuitarPro(score));
    const starts = at.tracks[0].staves[0].bars[1].voices[0].beats.filter((b) => b.graceType === alphaTab.model.GraceType.None).map((b) => Math.round(b.playbackStart));
    expect(starts).toEqual([0, 960, 1280, 1600, 1920]);
    expect(at.masterBars.map((m) => m.start)).toEqual([0, 3840]);
  });
});

describe('Guitar Pro export', () => {
  it('re-imports with the same notes, rhythm, tempo and time signatures', () => {
    const score = sampleScore();
    const at = load(toGuitarPro(score, { title: 'Sample 1', program: 29 }));
    expect(at.title).toBe('Sample 1');
    expect(theirs(at)).toEqual(ours(score));
    expect(at.masterBars.map((m) => `${m.timeSignatureNumerator}/${m.timeSignatureDenominator}`)).toEqual(['4/4', '2/4', '4/4', '2/4', '4/4', '4/4']);
    expect(at.masterBars[0].tempoAutomations[0]?.value).toBe(105);
    expect(at.tracks[0].playbackInfo.program).toBe(29);
  });

  it('keeps a custom tuning', () => {
    const at = load(toGuitarPro({ ...sampleScore(), tuning: [62, 57, 55, 50, 45, 38] })); // DADGAD
    expect(at.tracks[0].staves[0].stringTuning.tunings).toEqual([62, 57, 55, 50, 45, 38]);
  });

  it('keeps techniques', () => {
    const at = load(toGuitarPro(sampleScore()));
    const notes = at.tracks[0].staves[0].bars.flatMap((b) => b.voices[0].beats.flatMap((bt) => bt.notes));
    expect(notes.some((n) => n.isHammerPullOrigin)).toBe(true);
    expect(notes.some((n) => n.isTieDestination)).toBe(true);
    expect(notes.some((n) => n.isLetRing)).toBe(true);
    expect(notes.some((n) => n.isPalmMute)).toBe(true);
  });

  it('keeps every hammer-on and pull-off on its own note, also over a bar line and in a chord', () => {
    const bars = fromWire({
      bars: [
        { number: 1, time: '4/4', tempo: null, beats: ['0.1 4 3:5h', '0.3 4 3:7h', '0.5 4 3:5', '0.7 4 2:8h'] },
        { number: 2, time: null, tempo: null, beats: ['0.1 4 2:5', '0.3 4 2:7h 3:7h', '0.5 2 2:5 3:5'] },
      ],
    }).system.bars;
    const score: Score = {
      tempo: 120,
      bars: bars.map((bar, index) => ({ index, system: 0, page: 0, x0: 0, x1: 100, bar, timeSignature: [4, 4] as [number, number], problem: null })),
    };
    const legato = (bs: { beats: Beat[] }[]) => bs.map((b) => b.beats.map((x) => x.notes.filter((n) => n.legato).map((n) => n.string).sort()));
    expect(legato(bars)).toEqual([[[3], [3], [], [2]], [[], [2, 3], []]]);
    expect(legato(scoreToNotes(load(toGuitarPro(score)), 0).bars)).toEqual(legato(bars));
  });

  it('keeps slides on their own notes in .gp and MusicXML, also over a bar line, in a chord and from a held note', () => {
    const bars = fromWire({
      bars: [
        { number: 1, time: '4/4', tempo: null, beats: ['0.1 4 3:5s', '0.3 4 3:7o', '0.5 4 2:8i', '0.7 4 4:9s 5:7s'] },
        { number: 2, time: null, tempo: null, beats: ['0.1 4 4:11 5:9', '0.3 4 3:7', '0.5 4 3:7ts', '0.7 4 3:5'] },
      ],
    }).system.bars;
    const score: Score = {
      tempo: 120,
      bars: bars.map((bar, index) => ({ index, system: 0, page: 0, x0: 0, x1: 100, bar, timeSignature: [4, 4] as [number, number], problem: null })),
    };
    const slides = (bs: { beats: Beat[] }[]) => bs.map((b) => b.beats.map((x) => x.notes.filter((n) => n.slide !== 'none').map((n) => `${n.string}${n.slide}`).sort()));
    expect(slides(bars)).toEqual([[['3toNext'], ['3outDown'], ['2inBelow'], ['4toNext', '5toNext']], [[], [], ['3toNext'], []]]);
    expect(slides(scoreToNotes(load(toGuitarPro(score)), 0).bars)).toEqual(slides(bars));

    const xml = toMusicXml(score, { title: 'Slides' });
    expect(xml.match(/<slide type="start"/g)).toHaveLength(4);
    expect(xml.match(/<slide type="stop"/g)).toHaveLength(4);
    expect(xml).toContain('slide in from below');
    expect(xml).toContain('slide out down');
  });

  it('keeps bends by size and release in .gp and MusicXML, also held on, over a bar line and in a chord', () => {
    const bars = fromWire({
      bars: [
        { number: 1, time: '4/4', tempo: null, beats: ['0.1 4 3:7b2', '0.3 4 3:7t', '0.5 4 2:8b1r', '0.7 4 1:12b3 2:12b0.5'] },
        { number: 2, time: null, tempo: null, beats: ['0.1 4 2:10b2r', '0.3 4 2:10t', '0.5 4 2:8', '0.7 4 5:3b0.5'] },
      ],
    }).system.bars;
    const score: Score = {
      tempo: 120,
      bars: bars.map((bar, index) => ({ index, system: 0, page: 0, x0: 0, x1: 100, bar, timeSignature: [4, 4] as [number, number], problem: null })),
    };
    const bends = (bs: { beats: Beat[] }[]) => bs.map((b) => b.beats.map((x) => x.notes.filter((n) => n.bend && !n.tie).map((n) => `${n.string}b${n.bend!.semitones}${n.bend!.release ? 'r' : ''}`).sort()));
    expect(bends(bars)).toEqual([[['3b2'], [], ['2b1r'], ['1b3', '2b0.5']], [['2b2r'], [], [], ['5b0.5']]]);
    expect(bends(scoreToNotes(load(toGuitarPro(score)), 0).bars)).toEqual(bends(bars));

    const xml = toMusicXml(score, { title: 'Bends' });
    for (const size of ['2', '1', '3', '0.5']) expect(xml).toContain(`<bend-alter>${size}</bend-alter>`);
    expect(xml.match(/<release\/>/g)).toHaveLength(2);
  });
});

describe('MusicXML export', () => {
  it('is a tab part with tuning, tempo and a measure per bar', () => {
    const xml = toMusicXml(sampleScore(), { title: 'A & B' });
    expect(xml).toContain('<work-title>A &amp; B</work-title>');
    expect(xml).toContain('<sign>TAB</sign>');
    expect(xml.match(/<staff-tuning /g)).toHaveLength(6);
    expect(xml.match(/<measure /g)).toHaveLength(6);
    expect(xml).toContain('<per-minute>105</per-minute>');
    expect(xml).toContain('<hammer-on type="start" number="1">H</hammer-on>');
    expect(xml).toContain('<pull-off type="start" number="1">P</pull-off>');
    expect(xml).toContain('<tied type="start"/>');
  });

  it('re-imports with the same notes and rhythm', () => {
    const score = sampleScore();
    const at = load(new TextEncoder().encode(toMusicXml(score)));
    expect(theirs(at)).toEqual(ours(score));
  });

  it('writes a custom tuning and spells pitches in it', () => {
    const score = { ...sampleScore(), tuning: [64, 59, 55, 50, 45, 38] }; // Drop D
    const xml = toMusicXml(score);
    expect(xml).toContain('<staff-tuning line="1"><tuning-step>D</tuning-step><tuning-octave>2</tuning-octave></staff-tuning>');
    // Bar 1 opens on the bottom string, fret 0: D2 in Drop D.
    expect(xml).toMatch(/<pitch><step>D<\/step><octave>2<\/octave><\/pitch>.*<string>6<\/string><fret>0<\/fret>/);
    const at = load(new TextEncoder().encode(xml));
    expect(at.tracks[0].staves[0].stringTuning.tunings).toEqual([64, 59, 55, 50, 45, 38]);
  });

  it('writes an empty bar as a whole-bar rest', () => {
    const score = sampleScore();
    score.bars[1] = { ...score.bars[1], bar: null };
    const xml = toMusicXml(score);
    expect(xml).toContain(`<rest measure="yes"/><duration>${2 * 3360}</duration>`);
  });
});

describe('sheet music (MusicXML with notation and tab)', () => {
  const score = sampleScore();
  const xml = toMusicXml(score, { title: 'Sheet', notation: true });
  const at = load(new TextEncoder().encode(xml));

  it('has a notation staff (treble clef, octave down) above the tab staff', () => {
    expect(xml).toContain('<staves>2</staves>');
    expect(xml).toContain('<clef number="1"><sign>G</sign><line>2</line><clef-octave-change>-1</clef-octave-change></clef>');
    expect(xml).toContain('<clef number="2"><sign>TAB</sign>');
    expect(at.tracks[0].staves).toHaveLength(2);
  });

  it('writes every bar on both staves, with the same rhythm', () => {
    const [notation, tab] = at.tracks[0].staves;
    const rhythm = (st: alphaTab.model.Staff) =>
      st.bars.map((b) => b.voices[0].beats.filter((x) => !x.isEmpty).map((x) => `${x.duration}${'.'.repeat(x.dots)}${x.notes.length}`));
    expect(rhythm(notation)).toEqual(rhythm(tab));
  });

  it('re-imports into the app from the tab staff, with the same notes', () => {
    expect(listTracks(at)[0].playable).toBe(true);
    expect(tabStaff(at.tracks[0])).toBe(at.tracks[0].staves[1]);
    const tabOnly = load(new TextEncoder().encode(toMusicXml(score)));
    const strip = (bars: { beats: { duration: number; notes: { string: number; fret: number }[] }[] }[]) =>
      bars.map((b) => b.beats.map((x) => `${x.duration} ${x.notes.map((n) => `${n.string}:${n.fret}`).join(' ')}`));
    expect(strip(scoreToNotes(at, 0).bars)).toEqual(strip(scoreToNotes(tabOnly, 0).bars));
  });
});

describe('MIDI export', () => {
  const score = sampleScore();
  const bytes = toMidi(score, { program: 24 });
  const text = String.fromCharCode(...bytes);

  it('is a standard MIDI file with the tempo and instrument', () => {
    expect(text.slice(0, 4)).toBe('MThd');
    expect(text).toContain('MTrk');
    // Tempo meta event: FF 51 03, microseconds per quarter (60e6 / 105).
    const at = text.indexOf('\xff\x51\x03');
    expect(at).toBeGreaterThan(0);
    const us = (bytes[at + 3] << 16) | (bytes[at + 4] << 8) | bytes[at + 5];
    expect(Math.abs(us - 60e6 / 105)).toBeLessThan(1);
    // Program change to nylon guitar (24) on some channel.
    expect([...bytes].some((b, i) => (b & 0xf0) === 0xc0 && bytes[i + 1] === 24)).toBe(true);
  });

  it('strikes every note once (ties and rests make no sound)', () => {
    const struck = score.bars.flatMap((b) => b.bar?.beats ?? []).filter((b) => !b.rest).flatMap((b) => b.notes).filter((n) => !n.tie && !n.dead).length;
    // Count note-ons with velocity > 0, following running status.
    let ons = 0;
    let pos = 14;
    while (pos < bytes.length) {
      const len = (bytes[pos + 4] << 24) | (bytes[pos + 5] << 16) | (bytes[pos + 6] << 8) | bytes[pos + 7];
      let i = pos + 8;
      const end = i + len;
      let status = 0;
      while (i < end) {
        while (bytes[i] & 0x80) i++; // delta time
        i++;
        if (bytes[i] & 0x80) status = bytes[i++];
        if (status === 0xff) {
          i++;
          let l = 0;
          while (bytes[i] & 0x80) l = (l << 7) | (bytes[i++] & 0x7f);
          l = (l << 7) | bytes[i++];
          i += l;
        } else if (status === 0xf0 || status === 0xf7) {
          let l = 0;
          while (bytes[i] & 0x80) l = (l << 7) | (bytes[i++] & 0x7f);
          l = (l << 7) | bytes[i++];
          i += l;
        } else {
          const kind = status & 0xf0;
          const n = kind === 0xc0 || kind === 0xd0 ? 1 : 2;
          if (kind === 0x90 && bytes[i + 1] > 0) ons++;
          i += n;
        }
      }
      pos = end;
    }
    expect(ons).toBeGreaterThanOrEqual(struck);
    expect(ons).toBeLessThanOrEqual(struck + score.bars.flatMap((b) => b.bar?.beats ?? []).flatMap((b) => b.notes).filter((n) => n.dead).length);
  });
});

describe('sliceScore', () => {
  it('keeps the time signature and tempo in effect at the start', () => {
    const score = sampleScore();
    score.bars[2] = { ...score.bars[2], bar: { ...score.bars[2].bar!, tempo: 90 } };
    const part = sliceScore(score, 3, 4);
    expect(part.bars.map((b) => b.index)).toEqual([0, 1]);
    expect(part.bars[0].timeSignature).toEqual([2, 4]);
    expect(part.tempo).toBe(90);
    expect(sliceScore(score, 4, 1).bars).toHaveLength(4);
  });
});

describe('sectionLayout', () => {
  const sys = (index: number, page: number, firstBar: number, y: number): SystemRef => ({
    index,
    page,
    firstBar,
    lines: [y + 40, y + 53, y + 67, y + 80, y + 94, y + 107],
    spacing: 13.5,
    staffLeft: 80,
    staffRight: 890,
    bbox: { x: 0, y, w: 908, h: 150 },
    bars: [{ x0: 80, x1: 500 }, { x0: 500, x1: 889 }],
  });
  const systems = [sys(0, 0, 0, 100), sys(1, 0, 2, 300), sys(2, 1, 4, 50)];

  it('takes whole lines from their left edge and partial lines from the bar line', () => {
    const l = sectionLayout(systems, 1, 4);
    expect(l.rows.map((r) => [r.page, r.src.x, r.src.x + r.src.w, r.src.y])).toEqual([
      [0, 496, 893, 100], // bar 2 only: from its bar line
      [0, 0, 893, 300], // bars 3-4: the whole line
      [1, 0, 504, 50], // bar 5: from the line's start to the end of the bar
    ]);
  });

  it('stacks rows under the title without overlap', () => {
    const l = sectionLayout(systems, 0, 5);
    expect(l.rows[0].y).toBeGreaterThan(l.titleY);
    for (let i = 1; i < l.rows.length; i++) expect(l.rows[i].y).toBeGreaterThan(l.rows[i - 1].y + l.rows[i - 1].src.h);
    expect(l.height).toBeGreaterThan(l.rows.at(-1)!.y + l.rows.at(-1)!.src.h);
    // Widest row (a whole line ends just past its last bar line) plus margins.
    expect(l.width).toBe(893 + 2 * l.rows[0].x);
  });
});

/// <reference types="node" />
/**
 * Scores the PDF text-layer reader (shared/src/pdf) against Guitar Pro files: each PDF was
 * exported from the .gp5 of the same name, so the .gp5 gives the right answer for every
 * bar. Bass and other non-6-string tracks are skipped. Songs are split by name: about 1 in
 * 5 is held out as the test set and never used for tuning.
 *
 *   npm run eval:pdf -- --gp "D:\Teaching Tabs\Source" --pdf "D:\Teaching Tabs\Output"
 *   ... --split test|train|all   (default all, reported separately)
 *   ... --limit 20 --offset 100 --filter Metallica --verbose --confusion --json part1.json
 *   npm run eval:pdf -- --merge part1.json part2.json   # report on runs done in parts
 *
 * Nothing is sent anywhere; the files are only read.
 */
import fs from 'node:fs';
import path from 'node:path';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { extractPrimitives, readTabPdf, formatBeat, type Bar, type Beat, type Note, type PdfPageLike } from '@tabpdfplay/shared';
import { listTracks, readScoreFile, scoreToNotes } from '../src/ingest/scoreFile.ts';

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const merging = args.includes('--merge');
const gpDir = opt('gp') ?? process.env.EVAL_GP_DIR ?? '';
const pdfDir = opt('pdf') ?? process.env.EVAL_PDF_DIR ?? '';
if (!merging && (!gpDir || !pdfDir)) throw new Error('Give --gp <folder of .gp5 files> and --pdf <folder of matching PDFs>');
const offset = Number(opt('offset') ?? 0);
const split = opt('split') ?? 'all';
const limit = Number(opt('limit') ?? Infinity);
const filter = opt('filter');
const verbose = args.includes('--verbose');
const jsonOut = opt('json');

/** Stable split by song name: about 1 in 5 is held out for testing. */
export function isTestSong(name: string): boolean {
  let h = 2166136261;
  for (const ch of name.normalize('NFC')) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619) >>> 0;
  return h % 5 === 0;
}

// ---------------------------------------------------------------------------

const TECHNIQUES = ['dead', 'tie', 'legato', 'slide', 'bend', 'palmMute', 'letRing'] as const;
type Technique = (typeof TECHNIQUES)[number];

interface Tally {
  songs: number;
  tracks: number;
  tracksMissing: number;
  bars: number;
  barsFound: number;
  barsExact: number;
  beats: number;
  beatsRead: number;
  beatsPitch: number;
  beatsRhythm: number;
  notes: number;
  notesRead: number;
  notesRight: number;
  tempo: [number, number];
  /** Time signatures: right / printed in the .gp5, and read where none changes. */
  timeSig: [number, number, number];
  tech: Record<Technique, { tp: number; fp: number; fn: number }>;
  bendAmount: [number, number];
  ms: number;
}

const newTally = (): Tally => ({
  songs: 0,
  tracks: 0,
  tracksMissing: 0,
  bars: 0,
  barsFound: 0,
  barsExact: 0,
  beats: 0,
  beatsRead: 0,
  beatsPitch: 0,
  beatsRhythm: 0,
  notes: 0,
  notesRead: 0,
  notesRight: 0,
  tempo: [0, 0],
  timeSig: [0, 0, 0],
  tech: Object.fromEntries(TECHNIQUES.map((t) => [t, { tp: 0, fp: 0, fn: 0 }])) as Tally['tech'],
  bendAmount: [0, 0],
  ms: 0,
});

function add(a: Tally, b: Tally): void {
  for (const k of Object.keys(a) as (keyof Tally)[]) {
    if (typeof a[k] === 'number') (a[k] as number) += b[k] as number;
  }
  a.tempo[0] += b.tempo[0];
  a.tempo[1] += b.tempo[1];
  for (let i = 0; i < 3; i++) a.timeSig[i] += b.timeSig?.[i] ?? 0;
  a.bendAmount[0] += b.bendAmount[0];
  a.bendAmount[1] += b.bendAmount[1];
  for (const t of TECHNIQUES) for (const k of ['tp', 'fp', 'fn'] as const) a.tech[t][k] += b.tech[t][k];
}

/** Rhythm mistakes, "wanted -> read", for --confusion. */
const confusion = new Map<string, number>();

const pitchKey = (b: Beat) => (b.rest ? 'R' : b.notes.map((n) => `${n.string}:${n.dead ? 'x' : n.fret}`).join(' '));
const rhythmKey = (b: Beat) => `${b.duration}${'.'.repeat(b.dots)}${b.tuplet ? `t${b.tuplet.n}:${b.tuplet.inSpaceOf}` : ''}${b.rest ? 'R' : ''}`;
const flagsKey = (b: Beat) => formatBeat(b).replace(/^\S+ /, '');

/** Pair up beats with the fewest edits (match = same notes). */
function alignBeats(want: Beat[], got: Beat[]): [Beat | null, Beat | null][] {
  const n = want.length;
  const m = got.length;
  const d = Array.from({ length: n + 1 }, (_, i) => Array.from({ length: m + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= n; i++)
    for (let j = 1; j <= m; j++) {
      const sub = pitchKey(want[i - 1]) === pitchKey(got[j - 1]) ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j - 1] + sub, d[i - 1][j] + 1, d[i][j - 1] + 1);
    }
  const out: [Beat | null, Beat | null][] = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && d[i][j] === d[i - 1][j - 1] + (pitchKey(want[i - 1]) === pitchKey(got[j - 1]) ? 0 : 1)) {
      out.push([want[--i], got[--j]]);
    } else if (i > 0 && d[i][j] === d[i - 1][j] + 1) out.push([want[--i], null]);
    else out.push([null, got[--j]]);
  }
  return out.reverse();
}

function noteHas(n: Note | undefined, t: Technique): boolean {
  if (!n) return false;
  if (t === 'dead') return n.dead;
  if (t === 'tie') return n.tie;
  if (t === 'legato') return n.legato;
  if (t === 'slide') return n.slide !== 'none';
  if (t === 'bend') return !!n.bend;
  return false;
}

function scoreBars(want: Bar[], got: Bar[], tally: Tally, log: (s: string) => void): void {
  const byNumber = new Map(got.filter((b) => b.number !== null).map((b) => [b.number!, b]));
  for (const w of want) {
    tally.bars++;
    tally.beats += w.beats.length;
    tally.notes += w.beats.reduce((s, b) => s + b.notes.length, 0);
    for (const b of w.beats) {
      for (const n of b.notes) for (const t of TECHNIQUES) if (noteHas(n, t)) tally.tech[t].fn++;
      if (b.palmMute && !b.rest) tally.tech.palmMute.fn++;
      if (b.letRing && !b.rest) tally.tech.letRing.fn++;
    }
    if (w.tempo !== null) tally.tempo[1]++;
    const g = byNumber.get(w.number!);
    if (!g) continue;
    // Undo the false negatives counted above for what turns out to be found.
    for (const b of w.beats) {
      for (const n of b.notes) for (const t of TECHNIQUES) if (noteHas(n, t)) tally.tech[t].fn--;
      if (b.palmMute && !b.rest) tally.tech.palmMute.fn--;
      if (b.letRing && !b.rest) tally.tech.letRing.fn--;
    }
    tally.barsFound++;
    if (w.tempo !== null && g.tempo === w.tempo) tally.tempo[0]++;
    if (w.timeSignature) {
      tally.timeSig[1]++;
      if (g.timeSignature && g.timeSignature.join('/') === w.timeSignature.join('/')) tally.timeSig[0]++;
    } else if (g.timeSignature) tally.timeSig[2]++;
    tally.beatsRead += g.beats.length;
    tally.notesRead += g.beats.reduce((s, b) => s + b.notes.length, 0);
    let exact = w.beats.length === g.beats.length;
    for (const [wb, gb] of alignBeats(w.beats, g.beats)) {
      if (!wb || !gb) {
        exact = false;
        if (wb) {
          for (const n of wb.notes) for (const t of TECHNIQUES) if (noteHas(n, t)) tally.tech[t].fn++;
          if (wb.palmMute && !wb.rest) tally.tech.palmMute.fn++;
          if (wb.letRing && !wb.rest) tally.tech.letRing.fn++;
        }
        if (gb) {
          for (const n of gb.notes) for (const t of TECHNIQUES) if (noteHas(n, t)) tally.tech[t].fp++;
          if (gb.palmMute) tally.tech.palmMute.fp++;
          if (gb.letRing) tally.tech.letRing.fp++;
        }
        if (verbose) log(`    bar ${w.number}: ${wb ? `missing ${flagsKey(wb)}` : `extra ${flagsKey(gb!)}`}`);
        continue;
      }
      const pitchOk = pitchKey(wb) === pitchKey(gb);
      const rhythmOk = rhythmKey(wb) === rhythmKey(gb);
      tally.beatsPitch += pitchOk ? 1 : 0;
      tally.beatsRhythm += rhythmOk ? 1 : 0;
      if (!rhythmOk) {
        const k = `${rhythmKey(wb)} -> ${rhythmKey(gb)}`;
        confusion.set(k, (confusion.get(k) ?? 0) + 1);
      }
      const gs = new Map(gb.notes.map((n) => [n.string, n]));
      const ws = new Map(wb.notes.map((n) => [n.string, n]));
      for (const n of wb.notes) {
        const o = gs.get(n.string);
        // A dead note's fret isn't printed (just an x), so only the x counts.
        if (o && o.dead === n.dead && (n.dead || o.fret === n.fret)) tally.notesRight++;
      }
      for (const t of TECHNIQUES) {
        for (const s of new Set([...gs.keys(), ...ws.keys()])) {
          const a = noteHas(ws.get(s), t);
          const b = noteHas(gs.get(s), t);
          if (a && b) tally.tech[t].tp++;
          else if (a) tally.tech[t].fn++;
          else if (b) tally.tech[t].fp++;
          if (t === 'bend' && a && b) {
            tally.bendAmount[1]++;
            if (ws.get(s)!.bend!.semitones === gs.get(s)!.bend!.semitones) tally.bendAmount[0]++;
          }
        }
      }
      for (const [t, a, b] of [
        ['palmMute', wb.palmMute && !wb.rest, gb.palmMute],
        ['letRing', wb.letRing && !wb.rest, gb.letRing],
      ] as const) {
        if (a && b) tally.tech[t].tp++;
        else if (a) tally.tech[t].fn++;
        else if (b) tally.tech[t].fp++;
      }
      const flagsOk = flagsKey(wb) === flagsKey(gb);
      if (!pitchOk || !rhythmOk || !flagsOk) {
        exact = false;
        if (verbose) log(`    bar ${w.number}: want ${flagsKey(wb)} · got ${flagsKey(gb)}`);
      }
    }
    if (exact) tally.barsExact++;
  }
}

// ---------------------------------------------------------------------------

const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : 'n/a');

function report(label: string, t: Tally): string {
  const lines = [
    `${label}: ${t.songs} songs, ${t.tracks} guitar tracks (${t.tracksMissing} not found in the PDF), ${(t.ms / 1000).toFixed(0)} s`,
    `  bars found     ${pct(t.barsFound, t.bars)} (${t.barsFound}/${t.bars}); bars fully right ${pct(t.barsExact, t.bars)}`,
    `  beats          read ${t.beatsRead} of ${t.beats}; notes right (pitch) ${pct(t.beatsPitch, t.beats)} of beats`,
    `  notes          ${pct(t.notesRight, t.notes)} right (${t.notesRight}/${t.notes}); ${t.notesRead} read`,
    `  rhythm         ${pct(t.beatsRhythm, t.beats)} of beats right`,
    `  tempo marks    ${pct(t.tempo[0], t.tempo[1])} (${t.tempo[0]}/${t.tempo[1]})`,
    `  time sigs      ${pct(t.timeSig[0], t.timeSig[1])} (${t.timeSig[0]}/${t.timeSig[1]}), ${t.timeSig[2]} read where none changes`,
    `  technique      precision  recall   (count in .gp5)`,
  ];
  for (const k of TECHNIQUES) {
    const { tp, fp, fn } = t.tech[k];
    lines.push(`  ${k.padEnd(14)} ${pct(tp, tp + fp).padStart(9)}  ${pct(tp, tp + fn).padStart(7)}   (${tp + fn})`);
  }
  lines.push(`  bend amount    ${pct(t.bendAmount[0], t.bendAmount[1])} of found bends`);
  return lines.join('\n');
}

const names = (merging ? [] : fs.readdirSync(pdfDir))
  .filter((f) => f.toLowerCase().endsWith('.pdf') && (!filter || f.includes(filter)))
  .map((f) => f.slice(0, -4))
  .filter((n) => fs.existsSync(path.join(gpDir, `${n}.gp5`)))
  .filter((n) => split === 'all' || (split === 'test') === isTestSong(n))
  .sort()
  .slice(offset, offset + limit);

const totals = { train: newTally(), test: newTally() };
const perSong: Record<string, { split: string; bars: number; barsExact: number; notes: number; notesRight: number; beats: number; beatsRhythm: number }> = {};

for (const name of names) {
  const t0 = Date.now();
  const tally = newTally();
  tally.songs = 1;
  const log = (s: string) => console.log(s);
  try {
    const score = readScoreFile(new Uint8Array(fs.readFileSync(path.join(gpDir, `${name}.gp5`))));
    const task = pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(path.join(pdfDir, `${name}.pdf`))), verbosity: 0 });
    const doc = await task.promise;
    const pages = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      pages.push(await extractPrimitives(page as unknown as PdfPageLike));
      page.cleanup();
    }
    await task.destroy();
    const pdfTracks = readTabPdf(pages);
    const scoreTracks = listTracks(score);
    for (const st of scoreTracks) {
      if (!st.playable) continue;
      tally.tracks++;
      // Match by printed name first, then by position.
      const pt =
        pdfTracks.find((p) => p.name !== null && p.name === st.name && pdfTracks.filter((q) => q.name === st.name).length === 1) ??
        (pdfTracks.length === scoreTracks.length ? pdfTracks[st.index] : undefined);
      const want = scoreToNotes(score, st.index).bars;
      if (!pt || pt.strings !== 6) {
        tally.tracksMissing++;
        scoreBars(want, [], tally, log);
        continue;
      }
      if (verbose) log(`  track ${st.name}`);
      scoreBars(
        want,
        pt.systems.flatMap((s) => s.system.bars),
        tally,
        log,
      );
    }
  } catch (e) {
    console.log(`${name}: failed: ${(e as Error).message}`);
    continue;
  }
  tally.ms = Date.now() - t0;
  const which = isTestSong(name) ? 'test' : 'train';
  add(totals[which], tally);
  perSong[name] = { split: which, bars: tally.bars, barsExact: tally.barsExact, notes: tally.notes, notesRight: tally.notesRight, beats: tally.beats, beatsRhythm: tally.beatsRhythm };
  console.log(
    `${which === 'test' ? 'T' : ' '} ${name}: notes ${pct(tally.notesRight, tally.notes)}, rhythm ${pct(tally.beatsRhythm, tally.beats)}, bars right ${pct(tally.barsExact, tally.bars)} (${tally.tracks} tracks, ${tally.ms} ms)`,
  );
}

if (merging) {
  for (const f of args.slice(args.indexOf('--merge') + 1).filter((a) => !a.startsWith('--'))) {
    const part = JSON.parse(fs.readFileSync(f, 'utf8')) as { totals: typeof totals; perSong: typeof perSong; confusion?: [string, number][] };
    add(totals.train, part.totals.train);
    add(totals.test, part.totals.test);
    Object.assign(perSong, part.perSong);
    for (const [k, v] of part.confusion ?? []) confusion.set(k, (confusion.get(k) ?? 0) + v);
  }
}

console.log('');
if (totals.train.songs) console.log(report('Training songs (used for tuning)', totals.train));
if (totals.test.songs) console.log(`\n${report('Held-out test songs', totals.test)}`);
if (args.includes('--confusion')) {
  console.log('\nMost common rhythm mistakes (wanted -> read):');
  for (const [k, v] of [...confusion].sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(`  ${String(v).padStart(6)}  ${k}`);
}
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify({ totals, perSong, confusion: [...confusion] }, null, 1));

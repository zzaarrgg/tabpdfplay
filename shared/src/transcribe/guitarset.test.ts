/**
 * The arranger on GuitarSet (eval/guitarset): time signatures, beats, frets, and joining
 * notes heard twice. Opt-in, as it takes a minute or two: runs when GUITARSET is set and
 * the detections exist (eval/guitarset/detect.py). Prints a report and writes it to
 * eval/guitarset/data/out/report-arrange.txt (or $GUITARSET_OUT).
 *
 *     GUITARSET=1 npx vitest run src/transcribe/guitarset.test.ts   (in shared/)
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { arrange, dropOvertones } from './arrange.ts';
import { fretChords } from './fretting.ts';
import { dropUnlikely } from './likely.ts';
import { joinRepeats } from './repeats.ts';
import type { Detection, DetectedNote } from './detection.ts';

const OUT = process.env.GUITARSET_OUT ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../eval/guitarset/data/out');
const STANDARD = [64, 59, 55, 50, 45, 40];
const available = !!process.env.GUITARSET && fs.existsSync(path.join(OUT, 'det')) && fs.readdirSync(path.join(OUT, 'det')).length > 0;

interface Truth {
  notes: { start: number; end: number; pitch: number; string: number; fret: number }[];
  beats: number[];
  timeSignature: [number, number];
}

/** Beat F-measure (±70 ms), the usual beat-tracking score. */
export function beatF(ref: number[], est: number[], tol = 0.07): number {
  if (!ref.length || !est.length) return 0;
  let i = 0;
  let hits = 0;
  const sorted = [...est].sort((a, b) => a - b);
  for (const r of ref) {
    while (i < sorted.length && sorted[i] < r - tol) i++;
    if (i < sorted.length && Math.abs(sorted[i] - r) <= tol) {
      hits++;
      i++;
    }
  }
  const p = hits / est.length;
  const rc = hits / ref.length;
  return p + rc ? (2 * p * rc) / (p + rc) : 0;
}

/** Beat F allowing double or half the annotated speed, or the off-beat. */
export function anyLevelF(ref: number[], est: number[]): number {
  const double = ref.flatMap((t, i) => (i + 1 < ref.length ? [t, (t + ref[i + 1]) / 2] : [t]));
  const halves = [0, 1].map((k) => ref.filter((_, i) => i % 2 === k));
  const off = ref.slice(1).map((t, i) => (t + ref[i]) / 2);
  return Math.max(...[ref, double, ...halves, off].map((r) => beatF(r, est)));
}

/** Notes matched by pitch and start (±50 ms), one to one. */
function noteMatches(truth: { start: number; pitch: number }[], est: { start: number; pitch: number }[]): number {
  const used = new Set<number>();
  let hits = 0;
  for (const t of truth) {
    let best = -1;
    est.forEach((e, i) => {
      if (!used.has(i) && e.pitch === t.pitch && Math.abs(e.start - t.start) <= 0.05 && (best < 0 || Math.abs(e.start - t.start) < Math.abs(est[best].start - t.start))) best = i;
    });
    if (best >= 0) {
      used.add(best);
      hits++;
    }
  }
  return hits;
}

const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / Math.max(1, v.length);
const pct = (x: number) => `${(100 * x).toFixed(1)}%`;

describe.skipIf(!available)('GuitarSet', () => {
  it('report', () => {
    const tracks = fs.readdirSync(path.join(OUT, 'det')).map((f) => f.replace(/\.json$/, '')).sort();
    const stats: Record<string, number[]> = {};
    const add = (k: string, v: number) => (stats[k] ??= []).push(v);
    const signatures: Record<string, number> = {};
    let strings = 0, stringsRight = 0, chords = 0, chordsRight = 0;
    let truthNotes = 0, detNotes = 0, detHits = 0, joinedNotes = 0, joinedHits = 0, keptNotes = 0, keptHits = 0;
    for (const id of tracks) {
      const det: Detection = JSON.parse(fs.readFileSync(path.join(OUT, 'det', `${id}.json`), 'utf8'));
      const truth: Truth = JSON.parse(fs.readFileSync(path.join(OUT, 'gt', `${id}.json`), 'utf8'));
      const kind = id.endsWith('_solo') ? 'solo' : 'comp';

      // Time signature and beats, as the app writes them.
      const r = arrange(det, { tuning: STANDARD });
      const ts = r.timeSignature.join('/');
      signatures[ts] = (signatures[ts] ?? 0) + 1;
      add(`compound ${kind}`, r.beatQuarters > 1 ? 1 : 0);
      add(`beats tracker ${kind}`, beatF(truth.beats, det.beats));
      add(`beats tracker any level ${kind}`, anyLevelF(truth.beats, det.beats));
      const written = [...r.places.flatMap((p) => p.times.slice(0, -1)), ...(r.places.at(-1)?.times.slice(-1) ?? [])];
      add(`beats written ${kind}`, beatF(truth.beats, written));
      add(`beats written any level ${kind}`, anyLevelF(truth.beats, written));

      // Frets for the true notes (so detection errors don't count): notes struck together
      // form a chord.
      const groups: { start: number; notes: Truth['notes'] }[] = [];
      for (const n of truth.notes) {
        const g = groups[groups.length - 1];
        if (g && n.start - g.start < 0.03) g.notes.push(n);
        else groups.push({ start: n.start, notes: [n] });
      }
      const { fingerings } = fretChords(groups.map((g) => ({ pitches: g.notes.map((n) => n.pitch), time: g.start })), { tuning: STANDARD });
      groups.forEach((g, i) => {
        let all = true;
        g.notes.forEach((n, j) => {
          strings++;
          if (fingerings[i].positions[j]?.string === n.string) stringsRight++;
          else all = false;
        });
        chords++;
        if (all) chordsRight++;
      });

      // Notes heard twice: precision before and after joining them.
      const notes: DetectedNote[] = det.notes;
      const joined = joinRepeats(notes).notes;
      truthNotes += truth.notes.length;
      detNotes += notes.length;
      detHits += noteMatches(truth.notes, notes);
      joinedNotes += joined.length;
      joinedHits += noteMatches(truth.notes, joined);
      // Then notes that probably weren't played, and quiet overtones, as arrange() does.
      const kept = dropOvertones(dropUnlikely(joined, STANDARD).notes);
      keptNotes += kept.length;
      keptHits += noteMatches(truth.notes, kept);
    }
    const lines = [
      `GuitarSet: ${tracks.length} tracks (all annotated 4/4)`,
      `time signatures written: ${JSON.stringify(signatures)}`,
      ...['comp', 'solo'].map((k) => `compound chosen, ${k}: ${pct(mean(stats[`compound ${k}`] ?? []))}`),
      ...Object.keys(stats)
        .filter((k) => k.startsWith('beats'))
        .sort()
        .map((k) => `${k.padEnd(32)} F ${mean(stats[k]).toFixed(3)}`),
      `frets for the true notes: string right for ${pct(stringsRight / strings)} of ${strings} notes; whole chord right for ${pct(chordsRight / chords)} of ${chords}`,
      `notes: precision ${pct(detHits / detNotes)}, recall ${pct(detHits / truthNotes)}; ` +
        `after joining repeats: precision ${pct(joinedHits / joinedNotes)}, recall ${pct(joinedHits / truthNotes)} (${detNotes - joinedNotes} joined)`,
      `after leaving out unlikely notes and overtones: precision ${pct(keptHits / keptNotes)}, recall ${pct(keptHits / truthNotes)} ` +
        `(fitted on these tracks: see eval/guitarset/fit_notes.py for players held out)`,
    ];
    fs.writeFileSync(path.join(OUT, 'report-arrange.txt'), lines.join('\n') + '\n');
    process.stderr.write(lines.join('\n') + '\n');
    expect(tracks.length).toBeGreaterThan(0);
  }, 900_000);
});

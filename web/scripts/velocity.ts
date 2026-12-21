/// <reference types="node" />
/**
 * Plays notes of recordings as loud as they were heard. Both commands render with the app's
 * own synthesizer (alphaSynth and public/soundfont/sonivox.sf2, offline) and measure each note
 * as the server measures recordings (eval/velocity/measure.py: dB of its pitch and two
 * harmonics 12-58 ms after it starts).
 *
 *   npm -w web run eval:velocity -- calibrate
 *     How loud the synth plays each velocity, pitch and guitar sound: writes
 *     src/playback/synthLevels.ts. Re-run after changing the soundfont.
 *
 *   npm -w web run eval:velocity -- compare ../my-song.tabplay.json [--program 25] [--keep dir]
 *     Plays a saved project's recording as tab at one velocity and as loud as it was heard,
 *     and reports how closely the notes' levels follow the recording's.
 *
 * Needs ffmpeg, and the server's Python environment (uv run --project server/transcribe);
 * set VELOCITY_PYTHON to use another Python with librosa and that package on its path.
 * Run from the repository root or web/.
 */
import * as alphaTab from '@coderline/alphatab';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { transcriptionToScore, type SavedTranscription } from '../src/ingest/mediaFile.ts';
import { scoreToNotes } from '../src/ingest/scoreFile.ts';
import type { Score, ScoreBar } from '../src/model/score.ts';
import { DEFAULT_PROGRAM, GUITAR_PROGRAMS, applyVelocities, heardOf, toAlphaTab } from '../src/playback/toAlphaTab.ts';

const root = fs.existsSync('web') ? '.' : '..';
const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const work = opt('keep') ?? fs.mkdtempSync(path.join(os.tmpdir(), 'tabpdfplay-velocity-'));
fs.mkdirSync(work, { recursive: true });

// ---------------------------------------------------------------------------
// Rendering and measuring

const RATE = 44100; // alphaSynth gives NaN samples at 22.05 kHz
const soundFont = new Uint8Array(fs.readFileSync(path.join(root, 'web/public/soundfont/sonivox.sf2')));

/** MIDI for an alphaTab score, as the player makes it (with applyVelocities). */
function midiOf(at: alphaTab.model.Score, settings: alphaTab.Settings, velocityOf?: (key: number) => number): alphaTab.midi.MidiFile {
  const file = new alphaTab.midi.MidiFile();
  new alphaTab.midi.MidiFileGenerator(at, settings, new alphaTab.midi.AlphaSynthMidiFileHandler(file)).generate();
  applyVelocities(at, file);
  if (velocityOf) for (const e of file.events) if (e instanceof alphaTab.midi.NoteOnEvent) e.noteVelocity = velocityOf(e.noteKey);
  return file;
}

interface Struck {
  start: number;
  pitch: number;
  tick: number;
}

/** Render MIDI to a mono WAV at `wav`; each note-on's time in seconds. */
function render(file: alphaTab.midi.MidiFile, wav: string): Struck[] {
  const on = () => undefined;
  const ev = { on, off: on };
  const output = { sampleRate: RATE, ready: ev, sampleRequest: ev, samplesPlayed: ev, open: on, play: on, pause: on, destroy: on, resetSamples: on, addSamples: on, activate: on };
  const opts = new alphaTab.synth.AudioExportOptions();
  opts.sampleRate = RATE;
  opts.soundFonts = [soundFont];
  opts.useSyncPoints = false;
  const exporter = new alphaTab.synth.AlphaSynth(output as never, 500).exportAudio(opts, file, [], new Map());
  const parts: Float32Array[] = [];
  for (let chunk = exporter.render(10000); chunk; chunk = exporter.render(10000)) parts.push(chunk.samples);
  const mono = new Int16Array(parts.reduce((n, p) => n + p.length / 2, 0));
  let k = 0;
  for (const p of parts) for (let j = 0; j < p.length; j += 2) mono[k++] = Math.max(-32768, Math.min(32767, Math.round(((p[j] + p[j + 1]) / 2) * 32767)));
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + mono.byteLength, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(mono.byteLength, 40);
  fs.writeFileSync(wav, Buffer.concat([header, Buffer.from(mono.buffer)]));

  const tempos = file.events.filter((e): e is alphaTab.midi.TempoChangeEvent => e instanceof alphaTab.midi.TempoChangeEvent).sort((a, b) => a.tick - b.tick);
  const timeAt = (tick: number) => {
    let t = 0;
    let from = 0;
    let bpm = 120;
    for (const e of tempos) {
      if (e.tick > tick) break;
      t += ((e.tick - from) / 960) * (60 / bpm);
      from = e.tick;
      bpm = e.beatsPerMinute;
    }
    return t + ((tick - from) / 960) * (60 / bpm);
  };
  return file.events.flatMap((e) => (e instanceof alphaTab.midi.NoteOnEvent ? [{ start: timeAt(e.tick), pitch: e.noteKey, tick: e.tick }] : []));
}

/** Each note's level (dB) in `audio`. */
function levels(audio: string, notes: { start: number; pitch: number }[], name: string): number[] {
  const notesFile = path.join(work, `${name}-notes.json`);
  const out = path.join(work, `${name}-levels.json`);
  fs.writeFileSync(notesFile, JSON.stringify(notes));
  const python = process.env.VELOCITY_PYTHON ? [process.env.VELOCITY_PYTHON] : ['uv', 'run', '--project', path.join(root, 'server/transcribe'), 'python'];
  execFileSync(python[0], [...python.slice(1), path.join(root, 'eval/velocity/measure.py'), audio, notesFile, out], { stdio: 'inherit' });
  return JSON.parse(fs.readFileSync(out, 'utf8')) as number[];
}

// ---------------------------------------------------------------------------
// calibrate

/** Half notes of the given pitches, 1 s apart (one string each; frets as needed). */
function halfNotes(pitches: number[]): Score {
  const tuning = [64, 59, 55, 50, 45, 36];
  const beatOf = (p: number, rest = false) => {
    const at = tuning.map((open, i) => ({ string: i + 1, fret: p - open })).filter((x) => x.fret >= 0).sort((a, b) => a.fret - b.fret)[0];
    return {
      x: 0.5,
      duration: 2 as const,
      dots: 0,
      tuplet: null,
      rest,
      palmMute: false,
      letRing: false,
      notes: rest ? [] : [{ string: at.string, fret: at.fret, dead: false, tie: false, legato: false, slide: 'none' as const, bend: null }],
    };
  };
  const bars: ScoreBar[] = [];
  for (let i = 0; i < pitches.length; i += 2) {
    const beats = [beatOf(pitches[i]), i + 1 < pitches.length ? beatOf(pitches[i + 1]) : beatOf(pitches[i], true)];
    bars.push({ index: bars.length, system: 0, page: 0, x0: 0, x1: 1, timeSignature: [4, 4], problem: null, bar: { number: bars.length + 1, timeSignature: bars.length ? null : [4, 4], tempo: null, beats } });
  }
  return { tempo: 120, bars, tuning };
}

/** Level of each note of `pitches` played at `velocities` with `program`. */
function playedLevels(program: number, pitches: number[], velocities: number[], name: string): number[] {
  const settings = new alphaTab.Settings();
  let i = 0;
  const file = midiOf(toAlphaTab(halfNotes(pitches), { program, settings }), settings, () => velocities[i++]);
  const wav = path.join(work, `${name}.wav`);
  return levels(wav, render(file, wav), name);
}

function calibrate(): void {
  const LADDER = Array.from({ length: 15 }, (_, k) => 15 + 8 * k); // 15 … 127
  const FIRST = 36;
  const LAST = 90;
  const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
  // 1. The shape: dB below velocity 127 at each velocity, over pitches and sounds.
  const ladderPitches = Array.from({ length: 24 }, (_, k) => 38 + 2 * k);
  const below: number[][] = LADDER.map(() => []);
  for (const { program } of GUITAR_PROGRAMS) {
    const pitches = ladderPitches.flatMap((p) => LADDER.map(() => p));
    const l = playedLevels(program, pitches, ladderPitches.flatMap(() => LADDER), `ladder-${program}`);
    ladderPitches.forEach((_, j) => {
      const row = l.slice(j * LADDER.length, (j + 1) * LADDER.length);
      row.forEach((x, k) => below[k].push(x - row[row.length - 1]));
    });
  }
  const curve = LADDER.map((v, k) => [v, Math.round(mean(below[k]) * 100) / 100] as const);
  const relAt = new Map(curve);
  // 2. How loud each pitch is at 127, from three velocities each.
  const VELS = [63, 95, 127];
  const loudest: Record<number, number[]> = {};
  for (const { program } of GUITAR_PROGRAMS) {
    const pitches = Array.from({ length: LAST - FIRST + 1 }, (_, k) => FIRST + k);
    const l = playedLevels(program, pitches.flatMap((p) => VELS.map(() => p)), pitches.flatMap(() => VELS), `pitches-${program}`);
    loudest[program] = pitches.map((_, j) => Math.round(mean(VELS.map((v, k) => l[j * VELS.length + k] - relAt.get(v)!)) * 10) / 10);
  }
  const rows = Object.entries(loudest).map(([program, row]) => `  ${program}: [${row.join(', ')}],`);
  const out = path.join(root, 'web/src/playback/synthLevels.ts');
  fs.writeFileSync(
    out,
    `/**
 * How loud alphaTab's synthesizer (sonivox.sf2) plays each guitar sound, measured the way
 * notes of recordings are (server/transcribe measure_levels: dB of a note's pitch and two
 * harmonics 12-58 ms after it starts), so playback can play a note as loud as it was heard.
 * Generated by web/scripts/velocity.ts calibrate; don't edit by hand.
 */

/** dB below velocity 127, by MIDI velocity: the same for every sound and pitch (within 1 dB). */
export const SYNTH_CURVE: readonly (readonly [velocity: number, db: number])[] = [${curve.map(([v, d]) => `[${v}, ${d}]`).join(', ')}];

/** First pitch (MIDI) of each row of SYNTH_LOUDEST. */
export const FIRST_PITCH = ${FIRST};

/** dB of a note at velocity 127, by General MIDI program, from FIRST_PITCH up a semitone at a time. */
export const SYNTH_LOUDEST: Readonly<Record<number, readonly number[]>> = {
${rows.join('\n')}
};
`,
  );
  const spread = below.map((v) => Math.sqrt(mean(v.map((x) => x * x)) - mean(v) ** 2));
  console.log(`Wrote ${out}. Curve spread over pitches and sounds: at most ${Math.max(...spread).toFixed(1)} dB.`);
}

// ---------------------------------------------------------------------------
// compare

const corr = (a: number[], b: number[]) => {
  const ma = a.reduce((s, x) => s + x, 0) / a.length;
  const mb = b.reduce((s, x) => s + x, 0) / b.length;
  let ab = 0;
  let aa = 0;
  let bb = 0;
  a.forEach((x, i) => {
    ab += (x - ma) * (b[i] - mb);
    aa += (x - ma) ** 2;
    bb += (b[i] - mb) ** 2;
  });
  return ab / Math.sqrt(aa * bb);
};
const sd = (v: number[]) => {
  const m = v.reduce((s, x) => s + x, 0) / v.length;
  return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / v.length);
};
const steps = (v: number[]) => v.slice(1).map((x, i) => x - v[i]);

function compare(project: string): void {
  const program = Number(opt('program') ?? DEFAULT_PROGRAM);
  const saved = JSON.parse(fs.readFileSync(project, 'utf8')) as { files: { name: string; data?: string; transcription?: SavedTranscription }[] };
  const file = saved.files.find((f) => f.transcription && f.data);
  if (!file) throw new Error(`${project} has no recording with its audio.`);
  const t = file.transcription!;
  const audio = path.join(work, `recording${path.extname(file.name) || '.m4a'}`);
  fs.writeFileSync(audio, Buffer.from(file.data!, 'base64'));
  // Levels measured afresh, so projects transcribed before they were are compared too.
  const heard = t.detection.notes;
  const measured = levels(audio, heard, 'recording');
  heard.forEach((n, i) => (n.level = measured[i]));

  // The tab as drawn, read back as the app reads it, then played as the player does.
  const { score: drawn } = transcriptionToScore(t, file.name);
  const read = scoreToNotes(drawn, 0).bars;
  const ours: Score = {
    tempo: read[0]?.tempo ?? 120,
    tuning: t.tuning,
    bars: read.map((bar, index): ScoreBar => {
      const mb = drawn.masterBars[index];
      return { index, system: 0, page: 0, x0: 0, x1: 1, bar, timeSignature: [mb.timeSignatureNumerator, mb.timeSignatureDenominator], problem: null };
    }),
  };
  // The recording's level of each note struck, by where it starts and its pitch.
  const settings = new alphaTab.Settings();
  const at = toAlphaTab(ours, { program, velocity: true, settings });
  const recorded = new Map<string, number>();
  for (const bar of at.tracks[0].staves[0].bars)
    for (const beat of bar.voices[0].beats)
      for (const note of beat.notes) {
        const { level } = heardOf(note);
        if (note.isTieDestination || level === undefined) continue;
        const k = `${beat.absolutePlaybackStart}:${note.realValue}`;
        recorded.set(k, Math.max(recorded.get(k) ?? -Infinity, level));
      }

  console.log(`${file.name}, ${GUITAR_PROGRAMS.find((p) => p.program === program)?.name ?? `program ${program}`}: each note struck, rendered against the recording`);
  console.log('playback              notes  corr  error sd  note-to-note corr  step sd (recording)');
  for (const [name, f] of [
    ['one velocity', midiOf(at, settings, () => 95)],
    ['as heard (the app)', midiOf(at, settings)],
  ] as const) {
    const wav = path.join(work, `${name.replace(/\W+/g, '-')}.wav`);
    const struck = render(f, wav);
    const played = levels(wav, struck, name.replace(/\W+/g, '-'));
    const pairs = struck.flatMap((s, i) => {
      const o = recorded.get(`${s.tick}:${s.pitch}`);
      return o === undefined || played[i] < -100 ? [] : [[played[i], o] as const];
    });
    const r = pairs.map((p) => p[0]);
    const o = pairs.map((p) => p[1]);
    const err = sd(r.map((x, i) => x - o[i]));
    console.log(
      `${name.padEnd(20)} ${String(pairs.length).padStart(6)} ${corr(r, o).toFixed(3).padStart(5)} ${err.toFixed(2).padStart(6)} dB ${corr(steps(r), steps(o)).toFixed(3).padStart(18)} ${sd(steps(r)).toFixed(2).padStart(8)} (${sd(steps(o)).toFixed(2)})`,
    );
  }
}

const command = args[0];
if (command === 'calibrate') calibrate();
else if (command === 'compare' && args[1]) compare(args[1]);
else throw new Error('Usage: velocity.ts calibrate | compare <project.tabplay.json> [--program 25] [--keep dir]');
if (!opt('keep')) fs.rmSync(work, { recursive: true, force: true });

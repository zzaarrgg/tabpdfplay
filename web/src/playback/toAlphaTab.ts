/**
 * Builds an alphaTab score from our parsed score, for playback (and later .gp export).
 *
 * Mapping notes:
 * - Our strings count from the top line (1 = high e); alphaTab's count from the lowest
 *   string (1 = low E), so alphaTab string = 7 - ours.
 * - alphaTab master bar i is our score bar i, and beats keep their order within a bar,
 *   so playback positions map straight back onto the image.
 * - Bars that haven't been parsed are filled with rests so timing stays aligned.
 * - A tie only holds when the note before on its string is the same fret (tiesTo). alphaTab
 *   would otherwise tie it to whatever note came before on the string, a different pitch
 *   that then sounds instead, so the tied note and everything tied after it go silent.
 * - Notes of recordings carry how loud they were heard (the detector's velocity and the level
 *   measured in dB) and how likely they were played.
 *   alphaTab notes have nowhere to keep them, so `heard` holds them, for scoreToNotes to
 *   read back. They can shade the fret numbers and set how loud each note plays.
 */
import * as alphaTab from '@coderline/alphatab';
import type { Bar as OurBar, Note as OurNote } from '@tabpdfplay/shared';
import type { Score as OurScore } from '../model/score';
import { STANDARD_TUNING } from '../model/tuning';
import { FIRST_PITCH, SYNTH_CURVE, SYNTH_LOUDEST } from './synthLevels';

const { model } = alphaTab;

/** General MIDI guitar programs offered in the player. */
export const GUITAR_PROGRAMS = [
  { program: 24, name: 'Nylon guitar' },
  { program: 25, name: 'Steel guitar' },
  { program: 26, name: 'Jazz guitar' },
  { program: 27, name: 'Clean electric' },
  { program: 28, name: 'Muted electric' },
  { program: 29, name: 'Overdriven' },
  { program: 30, name: 'Distortion' },
] as const;

export const DEFAULT_PROGRAM = 25;

export interface BuildOptions {
  program?: number;
  settings?: alphaTab.Settings;
  title?: string;
  /** Play each note as loud as it was heard, against the rest of the piece. */
  velocity?: boolean;
  /** Shade fret numbers: grey by loudness, red by doubt. */
  shade?: NoteShading;
}

export interface NoteShading {
  /** Quiet notes light grey, loud ones black. */
  loudness: boolean;
  /** Notes probably not played red, sure ones black. */
  confidence: boolean;
}

/** How recordings are drawn now (header tickboxes); a change redraws them. */
export const noteShading: NoteShading = { loudness: false, confidence: false };

/** Loudness and chance of the notes made from ours, by alphaTab note. */
type Heard = Pick<OurNote, 'velocity' | 'level' | 'chance' | 'playVelocity'>;
const heard = new WeakMap<alphaTab.model.Note, Heard>();

/** What was heard of an alphaTab note made by toAlphaTab. */
export function heardOf(note: alphaTab.model.Note): Heard {
  return heard.get(note) ?? {};
}

const quantile = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))];

/** Loudness 0-1 against the piece: its 5th percentile is 0 and its 95th 1, so a few very
 *  quiet or loud notes don't squash the rest together. Null if they hardly differ (less
 *  than `least` between those percentiles), as then they tell nothing: the guitar model's
 *  velocities are all 99 or 100 of 128. */
export function loudnessScale(values: number[], least: number): ((v: number) => number) | null {
  const s = [...values].sort((a, b) => a - b);
  if (!s.length) return null;
  const lo = quantile(s, 0.05);
  const hi = quantile(s, 0.95);
  if (hi - lo < least) return null;
  return (v) => Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
}

/** Least spread of detector velocities (0-1), of levels (dB) and of MIDI velocities that
 *  says anything. */
const LEAST_VELOCITY = 0.02;
const LEAST_LEVEL = 1;
const LEAST_PLAYED = 2;

/**
 * The MIDI velocity each struck note of some bars (one file's) is played at with "Playback
 * with velocity", from how it was heard; or the one the user set. Notes heard nothing of
 * (images, score files) have none.
 */
export function notesVelocities(bars: (OurBar | null)[], tuning: number[], program: number): Map<OurNote, number> {
  const notes = bars.flatMap((b) => b?.beats.flatMap((beat) => beat.notes.filter((n) => !n.tie && !n.dead)) ?? []);
  const of = playVelocities(
    notes.map((n) => ({ heard: n, pitch: tuning[n.string - 1] + n.fret })),
    program,
  );
  const out = new Map<OurNote, number>();
  for (const n of notes) {
    const v = n.playVelocity ?? of({ heard: n, pitch: tuning[n.string - 1] + n.fret });
    if (v !== undefined) out.set(n, v);
  }
  return out;
}

/** Loudness 0-1 against the piece, from the levels measured if there are any, else from
 *  the detector's velocities; undefined for notes it can't say. */
export function loudnessOf(heard: Heard[]): (h: Heard) => number | undefined {
  const byLevel = loudnessScale(heard.flatMap((h) => h.level ?? []), LEAST_LEVEL);
  if (byLevel) return (h) => (h.level === undefined ? undefined : byLevel(h.level));
  const byVelocity = loudnessScale(heard.flatMap((h) => h.velocity ?? []), LEAST_VELOCITY);
  return (h) => (h.velocity === undefined || !byVelocity ? undefined : byVelocity(h.velocity));
}

/** The lightest grey, for the quietest notes: lighter is hard to read on white. */
const LIGHTEST = 0.72;
/** Chances at or below this are fully red. */
const SUREST_RED = 0.2;

/** A fret number's colour, as [r, g, b] 0-255: red as the note is doubtful (`chance`),
 *  then lightened as it is quiet (`loud`, 0-1 against the piece). Undefined: black. */
export function shadeOf(loud: number | undefined, chance: number | undefined): [number, number, number] {
  const red = chance === undefined ? 0 : Math.min(1, Math.max(0, (1 - chance) / (1 - SUREST_RED)));
  const base = [200 * red, 0, 0];
  const light = loud === undefined ? 0 : LIGHTEST * (1 - loud);
  return base.map((c) => Math.round(c + (255 - c) * light)) as [number, number, number];
}

/** Without measured levels: MIDI velocities for the quietest and loudest notes of the piece
 *  (alphaTab's piano and fortissimo). */
const QUIETEST = 47;
const LOUDEST = 111;

/** MIDI velocity for a note without a measured level, 0-1 against the piece. Every value in
 *  between is used: alphaTab's dynamics are 16 apart, and notes heard nearly alike jumped
 *  a whole step. */
export function midiVelocity(loud: number): number {
  return Math.round(QUIETEST + loud * (LOUDEST - QUIETEST));
}

/** The softest velocity used: quieter is barely heard. */
const SOFTEST = 10;

/** dB of `pitch` at velocity 127 with General MIDI `program` (synthLevels.ts). */
export function synthLoudest(program: number, pitch: number): number {
  const row = SYNTH_LOUDEST[program] ?? SYNTH_LOUDEST[DEFAULT_PROGRAM];
  return row[Math.min(row.length - 1, Math.max(0, Math.round(pitch) - FIRST_PITCH))];
}

/** The velocity that plays `db` below velocity 127 (inverting SYNTH_CURVE; below its
 *  softest point the synth's level follows 20 log10 of the velocity). */
export function velocityBelowLoudest(db: number): number {
  const c = SYNTH_CURVE;
  if (db >= 0) return 127;
  let v: number;
  if (db <= c[0][1]) v = c[0][0] * 10 ** ((db - c[0][1]) / 20);
  else {
    const j = c.findIndex(([, d]) => d >= db);
    const [v0, d0] = c[j - 1];
    const [v1, d1] = c[j];
    v = v0 + ((db - d0) / (d1 - d0)) * (v1 - v0);
  }
  return Math.max(SOFTEST, Math.round(v));
}

/** How much louder than the synth's 127 the recording's loudest notes are, in dB: the
 *  98th percentile, so a few stray loud notes don't make the rest quiet. */
const LOUDEST_SHARE = 0.98;

/**
 * MIDI velocity for each note heard (by `pitch`), played with `program`. With measured
 * levels: the velocity that makes the synth play it as loud as the recording, with the
 * recording's loudest notes at 127; on the Forcione recording, levels in the rendered tab
 * then follow the recording's (correlation 0.93, from 0.27 at one velocity). Otherwise
 * from the detector's velocities, if they vary. Undefined: leave the note as it is.
 */
export function playVelocities(notes: { heard: Heard; pitch: number }[], program: number): (n: { heard: Heard; pitch: number }) => number | undefined {
  const leveled = notes.filter((n) => n.heard.level !== undefined);
  if (leveled.length) {
    const over = leveled.map((n) => n.heard.level! - synthLoudest(program, n.pitch)).sort((a, b) => a - b);
    const shift = quantile(over, LOUDEST_SHARE);
    return (n) => (n.heard.level === undefined ? undefined : velocityBelowLoudest(n.heard.level - synthLoudest(program, n.pitch) - shift));
  }
  const loud = loudnessOf(notes.map((n) => n.heard));
  return (n) => {
    const l = loud(n.heard);
    return l === undefined ? undefined : midiVelocity(l);
  };
}
/** MIDI velocity of each note of a score made with `velocity`, by where it is struck. */
const velocities = new WeakMap<alphaTab.model.Score, Map<string, number>>();
const struck = (tick: number, key: number) => `${tick}:${key}`;

/**
 * Give each note-on of MIDI made from `at` the velocity it was heard at (alphaTab's player
 * calls back with its MIDI before playing it: AlphaTabApi.midiLoad). Notes are found by
 * where they start and their pitch: our scores have no repeats or grace notes, so a note
 * starts at its beat's tick. Returns how many were set.
 */
export function applyVelocities(at: alphaTab.model.Score, file: alphaTab.midi.MidiFile): number {
  const wanted = velocities.get(at);
  if (!wanted) return 0;
  let set = 0;
  for (const e of file.events) {
    if (!(e instanceof alphaTab.midi.NoteOnEvent)) continue;
    const v = wanted.get(struck(e.tick, e.noteKey));
    if (v === undefined) continue;
    e.noteVelocity = v;
    set++;
  }
  return set;
}

export function toAlphaTab(score: OurScore, opts: BuildOptions = {}): alphaTab.model.Score {
  const settings = opts.settings ?? new alphaTab.Settings();
  const at = new model.Score();
  at.title = opts.title?.trim() || 'TabPdfPlay';

  const track = new model.Track();
  track.name = 'Guitar';
  track.playbackInfo.program = opts.program ?? DEFAULT_PROGRAM;
  track.playbackInfo.primaryChannel = 0;
  track.playbackInfo.secondaryChannel = 1; // alphaTab uses a second channel for bends
  const staff = new model.Staff();
  staff.showTablature = true;
  staff.showStandardNotation = false;
  // Ours and alphaTab's tunings both list the top string (string 1) first.
  const tuning = score.tuning ?? STANDARD_TUNING;
  const standard = tuning.every((n, i) => n === STANDARD_TUNING[i]);
  staff.stringTuning = new model.Tuning(standard ? 'Standard' : 'Custom', [...tuning], standard);
  track.addStaff(staff);
  at.addTrack(track);

  // The last note on each string (1-6), for checking ties.
  let lastOnString = new Map<number, OurNote>();

  score.bars.forEach((sb, i) => {
    const mb = new model.MasterBar();
    [mb.timeSignatureNumerator, mb.timeSignatureDenominator] = sb.timeSignature;
    const tempo = i === 0 ? score.tempo : sb.bar?.tempo;
    if (tempo) mb.tempoAutomations.push(model.Automation.buildTempoAutomation(false, 0, tempo, 2));
    if (sb.section) {
      mb.section = new model.Section();
      mb.section.text = sb.section;
    }
    // A new page starts on a new line.
    if ((sb.pageBreak || sb.lineBreak) && i > 0) track.addLineBreaks(i);
    at.addMasterBar(mb);

    const bar = new model.Bar();
    staff.addBar(bar);
    const voice = new model.Voice();
    bar.addVoice(voice);

    if (!sb.bar?.beats.length) lastOnString = new Map();
    fillVoice(voice, sb.bar, sb.timeSignature, lastOnString);
  });

  at.finish(settings);
  // After finish, which places the beats (and copies each beat's dynamics to its notes).
  const set = score.bars.some((sb) => sb.bar?.beats.some((b) => b.notes.some((n) => n.playVelocity !== undefined)));
  if (set || opts.velocity || opts.shade?.loudness || opts.shade?.confidence) applyHeard(at, opts);
  return at;
}

/** Note each note's playing loudness (see applyVelocities), and set its fret number colour,
 *  from what was heard. */
function applyHeard(at: alphaTab.model.Score, opts: BuildOptions): void {
  const notes = at.tracks[0].staves[0].bars.flatMap((b) => b.voices[0].beats.flatMap((beat) => beat.notes));
  const heard = notes.map((note) => ({ note, heard: heardOf(note), pitch: note.realValue }));
  const loudness = loudnessOf(heard.map((h) => h.heard));
  const velocityOf = playVelocities(heard.filter((h) => !h.note.isTieDestination), opts.program ?? DEFAULT_PROGRAM);
  // Velocities the user set are played whether or not the others are, and shaded against
  // the velocities the rest would be played at.
  const set = heard.filter((h) => h.heard.playVelocity !== undefined);
  const bySet = set.length ? loudnessScale(heard.flatMap((h) => h.heard.playVelocity ?? velocityOf(h) ?? []), LEAST_PLAYED) : null;
  const play = new Map<string, number>();
  if (opts.velocity || set.length) velocities.set(at, play);
  for (const h of heard) {
    const { note } = h;
    const own = h.heard.playVelocity;
    // A tied note isn't struck again. Two notes struck at once on one pitch: the louder.
    const v = note.isTieDestination ? undefined : (own ?? (opts.velocity ? velocityOf(h) : undefined));
    if (v !== undefined) {
      const key = struck(note.beat.absolutePlaybackStart, note.realValue);
      play.set(key, Math.max(play.get(key) ?? 0, v));
    }
    // Playing one beat (or note) goes by alphaTab's dynamics, steps of 16 from 15.
    if (own !== undefined) note.dynamics = Math.min(7, Math.max(0, Math.round((own - 15) / 16))) as alphaTab.model.DynamicValue;
    const loud = own !== undefined ? (bySet?.(own) ?? 1) : loudness(h.heard);
    const shown = { loud: opts.shade?.loudness ? loud : undefined, chance: opts.shade?.confidence ? h.heard.chance : undefined };
    if (shown.loud === undefined && shown.chance === undefined) continue;
    const [r, g, b] = shadeOf(shown.loud, shown.chance);
    note.style ??= new model.NoteStyle();
    note.style.colors.set(model.NoteSubElement.GuitarTabFretNumber, new model.Color(r, g, b, 255));
  }
}

/** Write our bar's beats into an empty voice (a bar not parsed: one rest per beat of the
 *  time signature). `lastOnString` is the last note before it on each string, and is
 *  brought up to the end of the bar. */
export function fillVoice(voice: alphaTab.model.Voice, bar: OurBar | null, timeSignature: [number, number], lastOnString: Map<number, OurNote>): void {
  if (!bar?.beats.length) {
    for (let k = 0; k < timeSignature[0]; k++) {
      const rest = new model.Beat();
      rest.duration = timeSignature[1] as alphaTab.model.Duration;
      voice.addBeat(rest);
    }
    return;
  }
  for (const b of bar.beats) {
    const beat = new model.Beat();
    beat.duration = b.duration as alphaTab.model.Duration;
    beat.dots = b.dots;
    if (b.grace) beat.graceType = model.GraceType.BeforeBeat;
    if (b.tuplet) {
      beat.tupletNumerator = b.tuplet.n;
      beat.tupletDenominator = b.tuplet.inSpaceOf;
    }
    if (!b.rest) {
      for (const n of b.notes) beat.addNote(toNote(n, tiesTo(lastOnString.get(n.string), n), b.letRing, b.palmMute));
      for (const n of b.notes) lastOnString.set(n.string, n);
    }
    voice.addBeat(beat);
  }
}

/** Whether `note` really continues `prev`, the note before it on the same string: it is
 *  marked tied and is the same fret. Otherwise it is struck. */
export function tiesTo(prev: OurNote | undefined, note: OurNote): boolean {
  return note.tie && !!prev && !prev.dead && !note.dead && prev.fret === note.fret;
}

function toNote(n: OurNote, tie: boolean, letRing: boolean, palmMute: boolean): alphaTab.model.Note {
  const note = new model.Note();
  note.string = 7 - n.string;
  note.fret = n.fret;
  note.isDead = n.dead;
  note.isTieDestination = tie;
  note.isHammerPullOrigin = n.legato;
  note.isLetRing = letRing;
  note.isPalmMute = palmMute;
  const known: Heard = {
    ...(n.velocity !== undefined && { velocity: n.velocity }),
    ...(n.level !== undefined && { level: n.level }),
    ...(n.chance !== undefined && { chance: n.chance }),
    ...(n.playVelocity !== undefined && { playVelocity: n.playVelocity }),
  };
  if (Object.keys(known).length) heard.set(note, known);

  if (n.slide === 'toNext') note.slideOutType = n.legato ? model.SlideOutType.Legato : model.SlideOutType.Shift;
  else if (n.slide === 'outDown') note.slideOutType = model.SlideOutType.OutDown;
  else if (n.slide === 'inBelow') note.slideInType = model.SlideInType.IntoFromBelow;

  if (n.bend) {
    // Bend values are in quarter tones; offsets run 0-60 across the note.
    const v = Math.round(n.bend.semitones * 2);
    const points = n.bend.release
      ? [[0, 0], [15, v], [40, v], [60, 0]]
      : [[0, 0], [15, v], [60, v]];
    note.bendType = n.bend.release ? model.BendType.BendRelease : model.BendType.Bend;
    for (const [offset, value] of points) note.addBendPoint(new model.BendPoint(offset, value));
  }
  return note;
}

/** Start tick of each master bar (bar index -> tick), for seeking and position display. */
export function barStartTicks(at: alphaTab.model.Score): number[] {
  return at.masterBars.map((mb) => mb.start);
}

/** Index of the bar containing `tick`. */
export function barAtTick(starts: number[], tick: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= tick) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

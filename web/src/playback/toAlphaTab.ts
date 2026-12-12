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
 */
import * as alphaTab from '@coderline/alphatab';
import type { Bar as OurBar, Note as OurNote } from '@tabpdfplay/shared';
import type { Score as OurScore } from '../model/score';
import { STANDARD_TUNING } from '../model/tuning';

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
    if (sb.pageBreak && i > 0) track.addLineBreaks(i);
    at.addMasterBar(mb);

    const bar = new model.Bar();
    staff.addBar(bar);
    const voice = new model.Voice();
    bar.addVoice(voice);

    if (!sb.bar?.beats.length) lastOnString = new Map();
    fillVoice(voice, sb.bar, sb.timeSignature, lastOnString);
  });

  at.finish(settings);
  return at;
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

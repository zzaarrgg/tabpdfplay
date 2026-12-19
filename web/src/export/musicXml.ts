/**
 * MusicXML 4.0 export: one part on a 6-line TAB staff in the score's tuning. Every note
 * carries its pitch plus <string>/<fret>, so it opens as tab in MuseScore, Guitar Pro,
 * TuxGuitar and others.
 *
 * With `notation`, the part has two staves: standard notation on top (treble clef an
 * octave down, as guitar is written), then the tab. Each bar writes the notation staff's
 * notes, backs up to the bar's start, then writes the tab staff's.
 */
import { beatLength, type Beat, type Duration, type Note } from '@tabpdfplay/shared';
import type { Score } from '../model/score';
import { DEFAULT_PROGRAM, tiesTo } from '../playback/toAlphaTab';
import { STANDARD_TUNING, type Tuning } from '../model/tuning';

/** Divisions per quarter note: divisible by 3, 5 and 7 so tuplets get whole numbers. */
const DIVISIONS = 3360;
const TYPE: Record<Duration, string> = { 1: 'whole', 2: 'half', 4: 'quarter', 8: 'eighth', 16: '16th', 32: '32nd', 64: '64th' };
const STEPS: [string, number][] = [
  ['C', 0], ['C', 1], ['D', 0], ['D', 1], ['E', 0], ['F', 0], ['F', 1], ['G', 0], ['G', 1], ['A', 0], ['A', 1], ['B', 0],
];

export interface MusicXmlOptions {
  title?: string;
  program?: number;
  /** Add a standard-notation staff above the tab (sheet music). */
  notation?: boolean;
}

/** Which staff a note is written on: the only one, or one of notation + tab. */
type Staff = 'tab' | 'notation-staff' | 'tab-staff';

/** One note's place in the piece, for linking ties, slurs and slides across beats. */
interface Placed {
  bar: number;
  beat: number;
  note: Note;
}

export function toMusicXml(score: Score, opts: MusicXmlOptions = {}): string {
  const title = opts.title?.trim() || 'TabPdfPlay';
  const program = (opts.program ?? DEFAULT_PROGRAM) + 1; // MusicXML programs are 1-based

  const tuning = score.tuning ?? STANDARD_TUNING;
  const notation = opts.notation ?? false;
  const links = linkNotes(score);
  const out: string[] = [];
  out.push(
    '<?xml version="1.0" encoding="UTF-8" standalone="no"?>',
    '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">',
    '<score-partwise version="4.0">',
    `  <work><work-title>${esc(title)}</work-title></work>`,
    '  <identification><encoding><software>TabPdfPlay</software></encoding></identification>',
    '  <part-list>',
    '    <score-part id="P1">',
    '      <part-name>Guitar</part-name>',
    '      <score-instrument id="P1-I1"><instrument-name>Guitar</instrument-name></score-instrument>',
    `      <midi-instrument id="P1-I1"><midi-channel>1</midi-channel><midi-program>${program}</midi-program></midi-instrument>`,
    '    </score-part>',
    '  </part-list>',
    '  <part id="P1">',
  );

  let prevTs = '';
  score.bars.forEach((sb, i) => {
    out.push(`    <measure number="${i + 1}">`);
    if (sb.pageBreak && i > 0) out.push('      <print new-page="yes"/>');
    else if (sb.lineBreak && i > 0) out.push('      <print new-system="yes"/>');
    const ts = sb.timeSignature.join('/');
    if (i === 0 || ts !== prevTs) out.push(attributes(sb.timeSignature, i === 0, tuning, notation));
    if (sb.section) {
      out.push(
        `      <direction placement="above"><direction-type><words font-weight="bold">${esc(sb.section)}</words></direction-type>${notation ? '<staff>1</staff>' : ''}</direction>`,
      );
    }
    prevTs = ts;

    const tempo = i === 0 ? score.tempo : sb.bar?.tempo;
    if (tempo) {
      out.push(
        `      <direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${tempo}</per-minute></metronome></direction-type>${notation ? '<staff>1</staff>' : ''}<sound tempo="${tempo}"/></direction>`,
      );
    }

    const beats = sb.bar?.beats ?? [];
    const staves: Staff[] = notation ? ['notation-staff', 'tab-staff'] : ['tab'];
    staves.forEach((staff, k) => {
      if (beats.length === 0) {
        const len = Math.round((4 * DIVISIONS * sb.timeSignature[0]) / sb.timeSignature[1]);
        if (k > 0) out.push(`      <backup><duration>${len}</duration></backup>`);
        out.push(`      <note><rest measure="yes"/><duration>${len}</duration>${voiceAndStaff(staff)}</note>`);
      } else {
        if (k > 0) {
          const len = beats.reduce((n, b) => n + Math.round(beatLength(b) * 4 * DIVISIONS), 0);
          out.push(`      <backup><duration>${len}</duration></backup>`);
        }
        const tuplets = tupletMarks(beats);
        beats.forEach((beat, j) => out.push(...beatXml(beat, i, j, tuplets[j], links, tuning, staff)));
      }
    });
    out.push('    </measure>');
  });

  out.push('  </part>', '</score-partwise>', '');
  return out.join('\n');
}

/** <voice> and, with two staves, <staff>: notation is voice 1 on staff 1, tab voice 5 on
 *  staff 2 (the usual numbering, so apps keep them apart). */
function voiceAndStaff(staff: Staff): string {
  if (staff === 'notation-staff') return '<voice>1</voice><staff>1</staff>';
  if (staff === 'tab-staff') return '<voice>5</voice><staff>2</staff>';
  return '<voice>1</voice>';
}

function attributes(ts: [number, number], first: boolean, tuning: Tuning, notation: boolean): string {
  const parts = ['      <attributes>'];
  if (first) parts.push(`        <divisions>${DIVISIONS}</divisions>`, '        <key><fifths>0</fifths></key>');
  parts.push(`        <time><beats>${ts[0]}</beats><beat-type>${ts[1]}</beat-type></time>`);
  if (first && notation) {
    parts.push(
      '        <staves>2</staves>',
      '        <clef number="1"><sign>G</sign><line>2</line><clef-octave-change>-1</clef-octave-change></clef>',
    );
  }
  if (first) {
    parts.push(
      notation ? '        <clef number="2"><sign>TAB</sign><line>5</line></clef>' : '        <clef><sign>TAB</sign><line>5</line></clef>',
      notation ? '        <staff-details number="2">' : '        <staff-details>',
      '          <staff-lines>6</staff-lines>',
    );
    // staff-tuning line 1 is the bottom line (low E).
    for (let line = 1; line <= 6; line++) {
      const [step, alter, octave] = pitch(tuning[6 - line]);
      parts.push(
        `          <staff-tuning line="${line}"><tuning-step>${step}</tuning-step>${alter ? `<tuning-alter>${alter}</tuning-alter>` : ''}<tuning-octave>${octave}</tuning-octave></staff-tuning>`,
      );
    }
    parts.push('        </staff-details>');
  }
  parts.push('      </attributes>');
  return parts.join('\n');
}

function beatXml(
  beat: Beat,
  bar: number,
  j: number,
  tuplet: 'start' | 'stop' | 'both' | null,
  links: Links,
  tuning: Tuning,
  staff: Staff = 'tab',
): string[] {
  const duration = Math.round(beatLength(beat) * 4 * DIVISIONS);
  const onTab = staff !== 'notation-staff';
  const staffTag = staff === 'tab' ? '' : `<staff>${staff === 'notation-staff' ? 1 : 2}</staff>`;
  const rhythm = [
    beat.grace ? '' : `<duration>${duration}</duration>`,
    staff === 'tab-staff' ? '<voice>5</voice>' : '<voice>1</voice>',
    `<type>${TYPE[beat.duration]}</type>`,
    ...Array.from({ length: beat.dots }, () => '<dot/>'),
    beat.tuplet
      ? `<time-modification><actual-notes>${beat.tuplet.n}</actual-notes><normal-notes>${beat.tuplet.inSpaceOf}</normal-notes></time-modification>`
      : '',
  ];
  const tupletTags =
    tuplet === 'start' ? ['<tuplet type="start" bracket="yes"/>'] :
    tuplet === 'stop' ? ['<tuplet type="stop"/>'] :
    tuplet === 'both' ? ['<tuplet type="start" bracket="yes"/>', '<tuplet type="stop"/>'] : [];

  if (beat.rest || beat.notes.length === 0) {
    const notations = tupletTags.length ? `<notations>${tupletTags.join('')}</notations>` : '';
    return [`      <note><rest/>${rhythm.join('')}${staffTag}${notations}</note>`];
  }

  return beat.notes.map((n, k) => {
    const [step, alter, octave] = pitch(tuning[n.string - 1] + n.fret);
    const key = `${bar}:${j}:${n.string}`;
    const link = links.get(key) ?? {};
    const ties = [link.tieStop ? '<tie type="stop"/>' : '', link.tieStart ? '<tie type="start"/>' : ''].join('');
    const tied = [link.tieStop ? '<tied type="stop"/>' : '', link.tieStart ? '<tied type="start"/>' : ''].join('');
    const slides = [link.slideStop ? '<slide type="stop" number="1"/>' : '', n.slide === 'toNext' && link.slideTo ? '<slide type="start" number="1"/>' : ''].join('');
    const technical = [
      link.legatoStop ? `<${link.legatoStop} type="stop" number="1"/>` : '',
      n.legato && link.legatoStart ? `<${link.legatoStart} type="start" number="1">${link.legatoStart === 'hammer-on' ? 'H' : 'P'}</${link.legatoStart}>` : '',
      n.bend ? `<bend><bend-alter>${n.bend.semitones}</bend-alter>${n.bend.release ? '<release/>' : ''}</bend>` : '',
      n.slide === 'inBelow' ? '<other-technical>slide in from below</other-technical>' : '',
      n.slide === 'outDown' ? '<other-technical>slide out down</other-technical>' : '',
      k === 0 && beat.palmMute ? '<other-technical>P.M.</other-technical>' : '',
      k === 0 && beat.letRing ? '<other-technical>let ring</other-technical>' : '',
      `<string>${n.string}</string>`,
      `<fret>${n.fret}</fret>`,
    ].join('');
    // The notation staff shows the music (ties, tuplets, slides); the tab staff also
    // carries string, fret and playing techniques.
    const notations = onTab
      ? `<notations>${tied}${slides}${k === 0 ? tupletTags.join('') : ''}<technical>${technical}</technical></notations>`
      : `<notations>${tied}${slides}${k === 0 ? tupletTags.join('') : ''}</notations>`;
    return (
      '      <note>' +
      (beat.grace ? '<grace slash="yes"/>' : '') +
      (k > 0 ? '<chord/>' : '') +
      `<pitch><step>${step}</step>${alter ? `<alter>${alter}</alter>` : ''}<octave>${octave}</octave></pitch>` +
      rhythm[0] + ties + rhythm.slice(1).join('') +
      (n.dead ? '<notehead>x</notehead>' : '') +
      staffTag +
      notations +
      '</note>'
    );
  });
}

/** MIDI note -> [step, alter, octave], spelled with sharps. */
function pitch(midi: number): [string, number, number] {
  const [step, alter] = STEPS[midi % 12];
  return [step, alter, Math.floor(midi / 12) - 1];
}

interface Link {
  tieStart?: boolean;
  tieStop?: boolean;
  legatoStart?: 'hammer-on' | 'pull-off';
  legatoStop?: 'hammer-on' | 'pull-off';
  slideTo?: boolean;
  slideStop?: boolean;
}
type Links = Map<string, Link>;

/** Work out which notes start/stop ties, hammer-ons/pull-offs and slides: each pairs a
 *  note with the next note on the same string, possibly in a later bar. */
function linkNotes(score: Score): Links {
  const links: Links = new Map();
  const get = (k: string) => links.get(k) ?? (links.set(k, {}), links.get(k)!);
  const lastOnString = new Map<number, Placed>();

  score.bars.forEach((sb, bar) => {
    (sb.bar?.beats ?? []).forEach((beat, j) => {
      if (beat.rest) return;
      for (const note of beat.notes) {
        const prev = lastOnString.get(note.string);
        const key = `${bar}:${j}:${note.string}`;
        if (prev) {
          const prevKey = `${prev.bar}:${prev.beat}:${note.string}`;
          const tied = tiesTo(prev.note, note);
          if (tied) {
            get(prevKey).tieStart = true;
            get(key).tieStop = true;
          }
          if (prev.note.legato && !tied) {
            const kind = note.fret >= prev.note.fret ? 'hammer-on' : 'pull-off';
            get(prevKey).legatoStart = kind;
            get(key).legatoStop = kind;
          }
          if (prev.note.slide === 'toNext') {
            get(prevKey).slideTo = true;
            get(key).slideStop = true;
          }
        }
        lastOnString.set(note.string, { bar, beat: j, note });
      }
    });
  });
  return links;
}

/** Where tuplet brackets start and stop within a bar. A group closes once it has filled
 *  `inSpaceOf` units of its first beat's written length (e.g. a triplet of eighths fills
 *  two eighths), or when the tuplet changes or ends. */
function tupletMarks(beats: Beat[]): ('start' | 'stop' | 'both' | null)[] {
  const marks: ('start' | 'stop' | 'both' | null)[] = beats.map(() => null);
  let open = -1;
  let filled = 0;
  let target = 0;
  const close = (end: number) => {
    marks[end] = end === open ? 'both' : 'stop';
    open = -1;
  };
  beats.forEach((b, i) => {
    if (b.grace) return;
    if (open >= 0 && (!b.tuplet || b.tuplet.n !== beats[open].tuplet!.n)) close(i - 1);
    if (!b.tuplet) return;
    if (open < 0) {
      open = i;
      filled = 0;
      target = b.tuplet.inSpaceOf / b.duration;
      marks[i] = 'start';
    }
    filled += beatLength(b);
    if (filled >= target - 1e-9) close(i);
  });
  if (open >= 0) close(beats.length - 1);
  return marks;
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

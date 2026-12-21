/**
 * Compact beat notation used on the wire between Claude and the server.
 * Writing each beat as a short string instead of nested JSON cuts the model's output
 * (and so its latency) several times over.
 *
 *   "<x> [g]<duration>[.][.][tN[:M]] [PM] [LR] (R | <string>:<fret|x>[flags] …)"
 *
 * g: a grace note, which takes no time in the bar.
 * Note flags: t tie from previous · h hammer-on/pull-off to next · s slide to next ·
 *             i slide in from below · o slide out downward · b<n> bend n semitones · r release
 *
 * e.g. "0.15 8 LR 1:12h 2:11 3:10 4:0", "0.66 4 1:11t", "0.4 16t3 3:7s", "0.5 4 R"
 */
import { DURATIONS, type Beat, type Duration, type Note } from './model.ts';

export class BeatSyntaxError extends Error {}

const DURATION_RE = /^(g?)(\d+)(\.{0,2})(?:t(\d+)(?::(\d+))?)?$/;
const NOTE_RE = /^([1-6]):(\d{1,2}|x)([a-z0-9.]*)$/;

/** Default "in the space of" for an N-tuplet: the largest power of two below N. */
function defaultInSpaceOf(n: number): number {
  let p = 1;
  while (p * 2 < n) p *= 2;
  return n === 2 ? 3 : p;
}

export function parseBeat(src: string): Beat {
  const tokens = src.trim().split(/\s+/);
  const fail = (msg: string): never => {
    throw new BeatSyntaxError(`"${src}": ${msg}`);
  };
  if (tokens.length < 3) fail('expected "<x> <duration> <notes or R>"');

  const x = Number(tokens[0]);
  if (!Number.isFinite(x) || x < -0.05 || x > 1.05) fail(`bad x position "${tokens[0]}"`);

  const d = DURATION_RE.exec(tokens[1]) ?? fail(`bad duration "${tokens[1]}"`);
  const duration = Number(d[2]) as Duration;
  if (!DURATIONS.includes(duration)) fail(`bad duration "${tokens[1]}"`);
  const n = d[4] ? Number(d[4]) : 0;
  const tuplet = n ? { n, inSpaceOf: d[5] ? Number(d[5]) : defaultInSpaceOf(n) } : null;

  const beat: Beat = {
    x: Math.min(1, Math.max(0, x)),
    duration,
    dots: d[3].length,
    tuplet,
    ...(d[1] ? { grace: true } : {}),
    rest: false,
    palmMute: false,
    letRing: false,
    notes: [],
  };

  for (const tok of tokens.slice(2)) {
    if (tok === 'R') beat.rest = true;
    else if (tok === 'PM') beat.palmMute = true;
    else if (tok === 'LR') beat.letRing = true;
    else beat.notes.push(parseNote(tok, fail));
  }

  if (beat.rest && beat.grace) fail('a rest cannot be a grace note');
  if (beat.rest && beat.notes.length) fail('a rest cannot have notes');
  if (!beat.rest && !beat.notes.length) fail('no notes (use R for a rest)');
  const strings = beat.notes.map((nt) => nt.string);
  if (new Set(strings).size !== strings.length) fail('two notes on the same string');
  beat.notes.sort((a, b) => a.string - b.string);
  return beat;
}

function parseNote(tok: string, fail: (msg: string) => never): Note {
  const m = NOTE_RE.exec(tok) ?? fail(`bad note "${tok}"`);
  const note: Note = {
    string: Number(m[1]),
    fret: m[2] === 'x' ? 0 : Number(m[2]),
    dead: m[2] === 'x',
    tie: false,
    legato: false,
    slide: 'none',
    bend: null,
  };
  const flags = m[3];
  for (let i = 0; i < flags.length; i++) {
    const c = flags[i];
    if (c === 't') note.tie = true;
    else if (c === 'h') note.legato = true;
    else if (c === 's') note.slide = 'toNext';
    else if (c === 'i') note.slide = 'inBelow';
    else if (c === 'o') note.slide = 'outDown';
    else if (c === 'r') {
      if (!note.bend) fail(`release without bend in "${tok}"`);
      note.bend!.release = true;
    } else if (c === 'b') {
      const num = /^\d+(?:\.\d+)?/.exec(flags.slice(i + 1)) ?? fail(`bend needs an amount in "${tok}"`);
      note.bend = { semitones: Number(num[0]), release: false };
      i += num[0].length;
    } else fail(`unknown flag "${c}" in "${tok}"`);
  }
  return note;
}

export function formatBeat(b: Beat): string {
  let dur = `${b.grace ? 'g' : ''}${b.duration}${'.'.repeat(b.dots)}`;
  if (b.tuplet) {
    dur += `t${b.tuplet.n}`;
    if (b.tuplet.inSpaceOf !== defaultInSpaceOf(b.tuplet.n)) dur += `:${b.tuplet.inSpaceOf}`;
  }
  const parts = [String(Math.round(b.x * 100) / 100), dur];
  if (b.palmMute) parts.push('PM');
  if (b.letRing) parts.push('LR');
  if (b.rest) parts.push('R');
  for (const n of b.notes) {
    let s = `${n.string}:${n.dead ? 'x' : n.fret}`;
    if (n.tie) s += 't';
    if (n.legato) s += 'h';
    if (n.slide === 'toNext') s += 's';
    if (n.slide === 'inBelow') s += 'i';
    if (n.slide === 'outDown') s += 'o';
    if (n.bend) s += `b${n.bend.semitones}${n.bend.release ? 'r' : ''}`;
    parts.push(s);
  }
  return parts.join(' ');
}

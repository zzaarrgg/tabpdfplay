/** Parsed tab content for one system (line of tab). This is the app's source of truth
 *  for playback, the note editor and the exporters. */

export type Duration = 1 | 2 | 4 | 8 | 16 | 32 | 64;
export const DURATIONS: readonly Duration[] = [1, 2, 4, 8, 16, 32, 64];

export type Slide = 'none' | 'toNext' | 'inBelow' | 'outDown';

export interface Note {
  /** 1 = high e (top line) … 6 = low E (bottom line). */
  string: number;
  fret: number;
  dead: boolean;
  /** Continues the previous note on this string (no new attack). */
  tie: boolean;
  /** Hammer-on / pull-off into the next note on this string. */
  legato: boolean;
  slide: Slide;
  bend: { semitones: number; release: boolean } | null;
  /** How loud it was heard, 0-1, as the note detector judged it (notes of recordings only). */
  velocity?: number;
  /** How loud its start was heard in the recording, in dB (see DetectedNote.level). */
  level?: number;
  /** Chance it was really played, 0-1, from the note filter (likely.ts; notes of recordings
   *  whose attacks were measured only). */
  chance?: number;
  /** How hard to play it, as a MIDI velocity 1-127, set by the user: played at that, and
   *  shaded by it, in place of how it was heard. */
  playVelocity?: number;
}

export interface Beat {
  /** Position within the bar: 0 = left bar line, 1 = right bar line. */
  x: number;
  duration: Duration;
  dots: number;
  /** e.g. triplet = { n: 3, inSpaceOf: 2 }. */
  tuplet: { n: number; inSpaceOf: number } | null;
  /** A grace note, played just before the next beat: it takes no time in the bar. */
  grace?: boolean;
  rest: boolean;
  palmMute: boolean;
  letRing: boolean;
  notes: Note[];
}

export interface Bar {
  /** Bar number printed in the image, if any. */
  number: number | null;
  /** Time signature printed at the start of this bar, if any. */
  timeSignature: [number, number] | null;
  /** Quarter-note BPM if a tempo mark starts at this bar. */
  tempo: number | null;
  beats: Beat[];
}

export interface ParsedSystem {
  bars: Bar[];
}

/** Response of POST /api/parse. */
export interface ParseResponse {
  system: ParsedSystem;
  /** Problems that survived validation (e.g. a bar whose rhythm doesn't add up). */
  problems: string[];
  /** Notes moved to the string their digits are printed on (see snapStrings). */
  fixes: string[];
  /** 0-1 per bar, from readers that can tell how sure they are (the local reader). */
  confidence?: number[];
  cached: boolean;
  backend: string;
  elapsedMs: number;
}

/** Body of POST /api/parse. */
export interface ParseRequest {
  /** Base64 PNG of the cropped system. */
  image: string;
  /** Number of bars found by layout detection. */
  barCount: number;
}

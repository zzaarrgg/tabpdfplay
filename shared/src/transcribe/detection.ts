/**
 * What the Python helper (server/transcribe) hears in a recording: notes with times in
 * seconds, and the beats and bar starts. Turning this into bars, note lengths and frets
 * happens in arrange.ts, in plain TypeScript, so it can be tested and re-run cheaply.
 */
import { z } from 'zod';

export const DetectedNote = z.object({
  /** Seconds from the start of the recording. */
  start: z.number(),
  end: z.number(),
  /** MIDI note number. */
  pitch: z.number().int().min(0).max(127),
  /** Loudness, 0-1. */
  velocity: z.number().min(0).max(1),
  /** The attack (server/transcribe measure_attacks; absent in older transcriptions, and
   *  from the guitar detector, whose notes need no clean-up):
   *  how much louder the pitch gets at the start, and how far its vibration's phase
   *  jumps there (radians; least and mean over harmonics 1-3). See repeats.ts. */
  rise: z.number().nonnegative().optional(),
  phaseMin: z.number().nonnegative().optional(),
  phaseMean: z.number().nonnegative().optional(),
});
export type DetectedNote = z.infer<typeof DetectedNote>;

/** What finds the notes: Basic Pitch, or a model trained on guitar recordings. */
export const Detector = z.enum(['basic-pitch', 'guitar']);
export type Detector = z.infer<typeof Detector>;

export const Detection = z.object({
  version: z.literal(1),
  /** Length of the recording in seconds. */
  duration: z.number().nonnegative(),
  notes: z.array(DetectedNote),
  /** Beat times in seconds, ascending. */
  beats: z.array(z.number()),
  /** Times of the first beat of each bar (a subset of beats). */
  downbeats: z.array(z.number()),
  /** Where the models ran, e.g. "cpu" or "mps"; for information only. */
  device: z.string().optional(),
  /** What found the notes (absent: Basic Pitch). */
  detector: Detector.optional(),
  /** With another detector: Basic Pitch's notes, which the beat is still counted from.
   *  The rules for that were fitted to them, and the bars stay the same whichever
   *  detector's notes are written in them. */
  beatNotes: z.array(DetectedNote).optional(),
});
export type Detection = z.infer<typeof Detection>;

/** Response of POST /api/transcribe. */
export interface TranscribeResponse {
  detection: Detection;
  /** The recording as mono AAC (.m4a), base64: kept in projects instead of the original. */
  audio: string;
  cached: boolean;
  elapsedMs: number;
}

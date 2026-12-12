/** Standard MIDI file (.mid) export, via alphaTab's MIDI generator: the same notes,
 *  techniques and tempo the player uses. */
import * as alphaTab from '@coderline/alphatab';
import type { Score } from '../model/score';
import { toAlphaTab } from '../playback/toAlphaTab';

export function toMidi(score: Score, opts: { title?: string; program?: number } = {}): Uint8Array<ArrayBuffer> {
  const settings = new alphaTab.Settings();
  const at = toAlphaTab(score, { program: opts.program, settings, title: opts.title });
  const midi = new alphaTab.midi.MidiFile();
  midi.format = alphaTab.midi.MidiFileFormat.MultiTrack;
  // smf1Mode: plain Standard MIDI File events only (no alphaTab-specific SysEx).
  const handler = new alphaTab.midi.AlphaSynthMidiFileHandler(midi, true);
  new alphaTab.midi.MidiFileGenerator(at, settings, handler).generate();
  return new Uint8Array(midi.toBinary());
}

/** Guitar Pro 7+ (.gp) export, via alphaTab's own exporter. */
import * as alphaTab from '@coderline/alphatab';
import type { Score } from '../model/score';
import { toAlphaTab } from '../playback/toAlphaTab';

export function toGuitarPro(score: Score, opts: { title?: string; program?: number } = {}): Uint8Array<ArrayBuffer> {
  const settings = new alphaTab.Settings();
  const at = toAlphaTab(score, { program: opts.program, settings, title: opts.title });
  // Copy into a plain ArrayBuffer-backed array so it can go straight into a Blob.
  return new Uint8Array(new alphaTab.exporter.Gp7Exporter().export(at, settings));
}

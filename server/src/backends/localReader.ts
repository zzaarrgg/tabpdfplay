/**
 * Reads the cropped system on this machine with the pixel-based tab reader
 * (shared/src/read): no network, no login, a few milliseconds a line.
 */
import { PNG } from 'pngjs';
import { detectLayout, readTabImage } from '@tabpdfplay/shared';
import type { BackendResult, ParseBackend } from './types.ts';

export class LocalReaderBackend implements ParseBackend {
  readonly name = 'local';
  /** Same input gives the same answer, so a retry would not help. */
  readonly deterministic = true;

  async run(png: Buffer, _userText: string, barCount?: number): Promise<BackendResult> {
    const img = PNG.sync.read(png);
    const systems = detectLayout(img);
    const sys = systems.find((s) => s.bars.length === barCount) ?? systems[0];
    if (!sys) throw new Error('local reader: no tab staff found in the crop');
    const { bars, confidence } = readTabImage(img, sys);
    return { output: { bars }, confidence };
  }
}

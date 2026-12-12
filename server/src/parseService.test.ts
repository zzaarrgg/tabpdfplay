import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { detectLayout } from '@tabpdfplay/shared';
import { ParseService } from './parseService.ts';
import type { BackendResult, ParseBackend } from './backends/types.ts';

const good = {
  bars: [
    { number: 3, time: '4/4', tempo: null, beats: ['0.1 2 1:0', '0.6 2 1:2'] },
    { number: 4, time: null, tempo: null, beats: ['0.1 1 R'] },
  ],
};
const short = {
  bars: [{ ...good.bars[0], beats: ['0.1 2 1:0'] }, good.bars[1]],
};

class FakeBackend implements ParseBackend {
  readonly name = 'fake';
  calls: string[] = [];
  inFlight = 0;
  maxInFlight = 0;
  constructor(private readonly answers: unknown[]) {}
  async run(_png: Buffer, userText: string): Promise<BackendResult> {
    this.calls.push(userText);
    this.inFlight++;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    await new Promise((r) => setTimeout(r, 10));
    this.inFlight--;
    return { output: this.answers[Math.min(this.calls.length - 1, this.answers.length - 1)] };
  }
}

let cacheDir: string;
beforeEach(() => {
  cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'parse-cache-'));
});
afterEach(() => fs.rmSync(cacheDir, { recursive: true, force: true }));

const png = (s: string) => Buffer.from(s);
const service = (backend: ParseBackend, concurrency = 3) => new ParseService({ backend, cacheDir, concurrency });

describe('ParseService', () => {
  it('returns a clean parse in one call and caches it', async () => {
    const backend = new FakeBackend([good]);
    const svc = service(backend);
    const first = await svc.parse(png('a'), 2);
    expect(first).toMatchObject({ cached: false, problems: [], backend: 'fake' });
    expect(first.system.bars[0].timeSignature).toEqual([4, 4]);
    expect(backend.calls).toEqual(['Transcribe this system. It contains exactly 2 bars.']);

    const second = await svc.parse(png('a'), 2);
    expect(second.cached).toBe(true);
    expect(second.system).toEqual(first.system);
    expect(backend.calls).toHaveLength(1);
  });

  it('retries once with feedback when a bar does not add up', async () => {
    const backend = new FakeBackend([short, good]);
    const result = await service(backend).parse(png('b'), 2);
    expect(result.problems).toEqual([]);
    expect(backend.calls).toHaveLength(2);
    expect(backend.calls[1]).toContain('bar 3: beats add up to 1/2 but the time signature is 4/4');
    expect(backend.calls[1]).toContain('Previous answer:');
  });

  it('flags a wrong bar count and keeps the better of two answers', async () => {
    const oneBar = { bars: [good.bars[0]] };
    const backend = new FakeBackend([oneBar, { bars: [short.bars[0]] }]);
    const result = await service(backend).parse(png('c'), 2);
    expect(backend.calls).toHaveLength(2);
    // Both answers have the wrong bar count; the second also has a short bar, so keep the first.
    expect(result.problems).toEqual(['expected exactly 2 bars but got 1']);
    expect(result.system.bars[0].beats).toHaveLength(2);
  });

  it('reports beat syntax errors', async () => {
    const bad = { bars: [{ ...good.bars[0], beats: ['0.1 2 1:0', '0.6 2 9:2'] }, good.bars[1]] };
    const result = await service(new FakeBackend([bad])).parse(png('d'), 2);
    expect(result.problems.some((p) => p.includes('bad note "9:2"'))).toBe(true);
  });

  it('rejects output that does not match the schema', async () => {
    await expect(service(new FakeBackend([{ nope: 1 }])).parse(png('e'), 2)).rejects.toThrow(/schema/);
  });

  // Needs an example screenshot and its transcription, which aren't published with the code.
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const haveSamples = fs.existsSync(path.join(root, 'samples/golden/s1-line2.json'));
  it.skipIf(!haveSamples)('moves notes onto the string their digits are printed on, fresh and cached', async () => {
    const page = PNG.sync.read(fs.readFileSync(path.join(root, 'samples/Screenshot 2021-02-07 at 16.08.18.png')));
    const sys = detectLayout(page)[1];
    const crop = new PNG({ width: sys.bbox.w, height: sys.bbox.h });
    PNG.bitblt(page, crop, sys.bbox.x, sys.bbox.y, sys.bbox.w, sys.bbox.h, 0, 0);
    const golden = JSON.parse(fs.readFileSync(path.join(root, 'samples/golden/s1-line2.json'), 'utf8'));
    // Bar 4 is printed on string 2; answer with it on string 1, as the 1x parses did.
    const wrong = {
      bars: [golden.bars[0], { ...golden.bars[1], beats: ['0.19 16 1:13', '0.35 8. 1:11', '0.66 4 1:11t'] }],
    };

    const svc = service(new FakeBackend([wrong]));
    const bytes = PNG.sync.write(crop);
    for (const expectCached of [false, true]) {
      const res = await svc.parse(bytes, 2);
      expect(res.cached).toBe(expectCached);
      expect(res.fixes).toHaveLength(3);
      expect(res.system.bars[1].beats.map((b) => b.notes[0].string)).toEqual([2, 2, 2]);
    }
  });

  it('limits how many parses run at once', async () => {
    const backend = new FakeBackend([good]);
    const svc = service(backend, 2);
    await Promise.all(['1', '2', '3', '4', '5'].map((s) => svc.parse(png(s), 2)));
    expect(backend.calls).toHaveLength(5);
    expect(backend.maxInFlight).toBe(2);
  });
});

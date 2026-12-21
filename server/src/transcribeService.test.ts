import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TranscribeError, TranscribeService } from './transcribeService.ts';

/** A stand-in for the Python helper: same arguments, canned output. */
const FAKE = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const input = args[0];
const out = (flag) => args[args.indexOf(flag) + 1];
const count = Number(fs.existsSync(process.env.FAKE_COUNT) ? fs.readFileSync(process.env.FAKE_COUNT, 'utf8') : 0);
fs.writeFileSync(process.env.FAKE_COUNT, String(count + 1));
if (fs.readFileSync(input, 'utf8').includes('silence')) {
  console.error('[transcribe] audio: 0.1s');
  console.error('error: The recording is too short.');
  process.exit(2);
}
console.error('[transcribe] notes: 1 found on cpu');
fs.writeFileSync(out('--audio-out'), 'AAC');
fs.writeFileSync(out('--json-out'), JSON.stringify({
  version: 1, duration: 2, notes: [{ start: 0, end: 0.5, pitch: 52, velocity: 0.8, level: 12.5, rise: 5, phaseMin: 1.2, phaseMean: 1.4 }],
  beats: [0, 0.5, 1, 1.5, 2], downbeats: [0, 2], device: 'cpu', detector: out('--detector'),
}));
`;

let dir: string;
let service: TranscribeService;
const logs: string[] = [];

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'transcribe-test-'));
  const fake = path.join(dir, 'fake.cjs');
  await fs.writeFile(fake, FAKE, { mode: 0o755 });
  process.env.FAKE_COUNT = path.join(dir, 'count');
  service = new TranscribeService({
    projectDir: dir,
    cacheDir: path.join(dir, 'cache'),
    command: fake,
    log: (m) => logs.push(m),
  });
});

afterAll(() => fs.rm(dir, { recursive: true, force: true }));

const runs = async () => Number(await fs.readFile(process.env.FAKE_COUNT!, 'utf8').catch(() => '0'));

describe('TranscribeService', () => {
  it('returns the detection and the audio, then serves repeats from the cache', async () => {
    const input = path.join(dir, 'song.mp3');
    await fs.writeFile(input, 'some audio');
    const first = await service.transcribe(input);
    expect(first.cached).toBe(false);
    expect(first.detection.notes).toHaveLength(1);
    expect(Buffer.from(first.audio, 'base64').toString()).toBe('AAC');
    expect(logs.some((l) => l.includes('notes: 1 found'))).toBe(true);

    const again = await service.transcribe(input);
    expect(again.cached).toBe(true);
    expect(await runs()).toBe(1);
  });

  it('redoes a cached detection from before note attacks were measured, once', async () => {
    const input = path.join(dir, 'old.mp3');
    await fs.writeFile(input, 'older audio');
    await service.transcribe(input);
    const cache = path.join(dir, 'cache');
    for (const f of (await fs.readdir(cache)).filter((f) => f.endsWith('.json'))) {
      const body = JSON.parse(await fs.readFile(path.join(cache, f), 'utf8'));
      body.notes = body.notes.map((n: Record<string, number>) => ({ start: n.start, end: n.end, pitch: n.pitch, velocity: n.velocity }));
      await fs.writeFile(path.join(cache, f), JSON.stringify(body));
    }
    const before = await runs();
    const redone = await service.transcribe(input);
    expect(redone.cached).toBe(false);
    expect(redone.detection.notes[0].phaseMean).toBe(1.4);
    expect(await runs()).toBe(before + 1);
    expect((await service.transcribe(input)).cached).toBe(true);
  });

  it('redoes a cached detection from before note levels were measured, once, for either detector', async () => {
    for (const detector of ['basic-pitch', 'guitar'] as const) {
      const input = path.join(dir, `unleveled-${detector}.mp3`);
      await fs.writeFile(input, `audio heard by ${detector}`);
      await service.transcribe(input, detector);
      const cache = path.join(dir, 'cache');
      for (const f of (await fs.readdir(cache)).filter((f) => f.endsWith('.json'))) {
        const body = JSON.parse(await fs.readFile(path.join(cache, f), 'utf8'));
        body.notes = body.notes.map(({ level: _, ...n }: Record<string, number>) => n);
        await fs.writeFile(path.join(cache, f), JSON.stringify(body));
      }
      const before = await runs();
      const redone = await service.transcribe(input, detector);
      expect(redone.cached).toBe(false);
      expect(redone.detection.notes[0].level).toBe(12.5);
      expect(await runs()).toBe(before + 1);
      expect((await service.transcribe(input, detector)).cached).toBe(true);
    }
  });

  it('keeps what each detector heard apart', async () => {
    const input = path.join(dir, 'both.mp3');
    await fs.writeFile(input, 'heard twice');
    const before = await runs();
    expect((await service.transcribe(input)).detection.detector).toBe('basic-pitch');
    const guitar = await service.transcribe(input, 'guitar');
    expect([guitar.cached, guitar.detection.detector]).toEqual([false, 'guitar']);
    expect((await service.transcribe(input, 'guitar')).cached).toBe(true);
    expect((await service.transcribe(input)).detection.detector).toBe('basic-pitch');
    expect(await runs()).toBe(before + 2);
  });

  it("reports the helper's error and caches nothing", async () => {
    const input = path.join(dir, 'quiet.wav');
    await fs.writeFile(input, 'silence');
    await expect(service.transcribe(input)).rejects.toThrow(new TranscribeError('The recording is too short.'));
    const left = await fs.readdir(path.join(dir, 'cache'));
    expect(left.filter((f) => f.endsWith('.tmp') || f.includes('.tmp.'))).toEqual([]);
  });

  it('explains a missing command', async () => {
    const broken = new TranscribeService({ projectDir: dir, cacheDir: path.join(dir, 'cache2'), command: path.join(dir, 'nope') });
    const input = path.join(dir, 'other.mp3');
    await fs.writeFile(input, 'different audio');
    await expect(broken.transcribe(input)).rejects.toThrow(/was not found/);
  });
});

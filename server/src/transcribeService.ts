/**
 * Transcribes audio and video files by running the Python helper in server/transcribe
 * (see its cli.py). The helper hears the notes and beats; the browser turns those into
 * bars and frets (shared/src/transcribe), so changes there never need a re-run.
 *
 * Results are cached by the SHA-256 of the uploaded file: each detector's JSON plus the
 * mono AAC copy of the audio that projects keep.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Detection, type Detector, type TranscribeResponse } from '@tabpdfplay/shared';

export interface TranscribeServiceOptions {
  /** Folder of the Python project (server/transcribe). */
  projectDir: string;
  cacheDir: string;
  /** Command to run instead of `uv run`, e.g. a venv's tabpdfplay-transcribe. */
  command?: string;
  /** auto | cpu | mps | cuda */
  device?: string;
  timeoutMs?: number;
  log?: (msg: string) => void;
}

export class TranscribeError extends Error {}

export class TranscribeService {
  /** One transcription at a time: each already uses every core (or the GPU). */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly opts: TranscribeServiceOptions) {}

  /** Transcribe the file at `file` (removed by the caller). */
  async transcribe(file: string, detector: Detector = 'basic-pitch'): Promise<TranscribeResponse> {
    const started = Date.now();
    const key = await sha256(file);
    const jsonFile = path.join(this.opts.cacheDir, detector === 'basic-pitch' ? `${key}.json` : `${key}.${detector}.json`);
    const audioFile = path.join(this.opts.cacheDir, `${key}.m4a`);

    let cached = true;
    if (!(await exists(audioFile)) || !(await isCurrent(jsonFile, detector))) {
      cached = false;
      const run = this.queue.then(() => this.run(file, jsonFile, audioFile, detector));
      this.queue = run.catch(() => undefined);
      await run;
    }

    const detection = Detection.safeParse(JSON.parse(await fs.readFile(jsonFile, 'utf8')));
    if (!detection.success) throw new TranscribeError(`The transcriber's answer was not understood: ${detection.error.message}`);
    const audio = (await fs.readFile(audioFile)).toString('base64');
    return { detection: detection.data, audio, cached, elapsedMs: Date.now() - started };
  }

  private async run(input: string, jsonFile: string, audioFile: string, detector: Detector): Promise<void> {
    await fs.mkdir(this.opts.cacheDir, { recursive: true });
    // Write to temporary names, so a failed run never leaves a half-written cache entry.
    const tmpJson = `${jsonFile}.${process.pid}.tmp`;
    const tmpAudio = `${audioFile}.${process.pid}.tmp.m4a`;
    const helperArgs = [input, '--json-out', tmpJson, '--audio-out', tmpAudio, '--device', this.opts.device ?? 'auto', '--detector', detector];
    const [bin, args] = this.opts.command
      ? [this.opts.command, helperArgs]
      : ['uv', ['run', '--quiet', '--project', this.opts.projectDir, 'tabpdfplay-transcribe', ...helperArgs]];

    this.opts.log?.(`transcribing ${path.basename(input)}`);
    try {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(bin, args, { cwd: os.tmpdir(), stdio: ['ignore', 'ignore', 'pipe'] });
        let stderr = '';
        child.stderr.on('data', (d: Buffer) => {
          const text = d.toString();
          stderr += text;
          for (const line of text.split('\n')) if (line.startsWith('[transcribe]')) this.opts.log?.(line);
        });
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          reject(new TranscribeError('Transcribing took too long and was stopped.'));
        }, this.opts.timeoutMs ?? 30 * 60_000);
        child.on('error', (e: NodeJS.ErrnoException) => {
          clearTimeout(timer);
          reject(
            new TranscribeError(
              e.code === 'ENOENT'
                ? `"${bin}" was not found. Install uv (macOS: brew install uv) or set TRANSCRIBE_CMD in server/.env.`
                : e.message,
            ),
          );
        });
        child.on('close', (code) => {
          clearTimeout(timer);
          if (code === 0) return resolve();
          const error = stderr.split('\n').reverse().find((l) => l.startsWith('error: '));
          reject(new TranscribeError(error ? error.slice(7) : `The transcriber failed (exit ${code}): ${lastLines(stderr)}`));
        });
      });
      await fs.rename(tmpAudio, audioFile);
      await fs.rename(tmpJson, jsonFile);
    } finally {
      await fs.rm(tmpJson, { force: true });
      await fs.rm(tmpAudio, { force: true });
    }
  }
}

function lastLines(text: string, n = 3): string {
  return text.trim().split('\n').slice(-n).join(' / ');
}

/**
 * Whether a cached detection exists and has everything the app now uses: entries from
 * before note attacks (Basic Pitch; the guitar detector has none) or note levels were
 * measured are redone once.
 */
async function isCurrent(jsonFile: string, detector: Detector): Promise<boolean> {
  try {
    const body = JSON.parse(await fs.readFile(jsonFile, 'utf8')) as { notes?: { phaseMean?: number; level?: number }[] };
    return (
      Array.isArray(body.notes) &&
      body.notes.every((n) => typeof n.level === 'number' && (detector === 'guitar' || typeof n.phaseMean === 'number'))
    );
  } catch {
    return false;
  }
}

async function exists(file: string): Promise<boolean> {
  return fs.stat(file).then(
    () => true,
    () => false,
  );
}

function sha256(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('data', (d) => hash.update(d))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject);
  });
}

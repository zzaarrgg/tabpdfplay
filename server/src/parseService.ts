import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { PNG } from 'pngjs';
import {
  checkBarLengths,
  detectLayout,
  fromWire,
  snapStrings,
  WireSystem,
  type ParseResponse,
  type ParsedSystem,
} from '@tabpdfplay/shared';
import { PROMPT_VERSION, userText } from './prompt.ts';
import type { ParseBackend } from './backends/types.ts';

export interface ParseServiceOptions {
  backend: ParseBackend;
  cacheDir: string;
  concurrency: number;
  log?: (msg: string) => void;
}

interface Attempt {
  system: ParsedSystem;
  problems: string[];
  raw: unknown;
  confidence?: number[];
}

export class ParseService {
  private active = 0;
  private readonly queue: (() => void)[] = [];

  constructor(private readonly opts: ParseServiceOptions) {}

  async parse(png: Buffer, barCount: number): Promise<ParseResponse> {
    const started = Date.now();
    const key = createHash('sha256')
      .update(png)
      .update(`|${barCount}|${PROMPT_VERSION}`)
      .update(this.opts.backend.cacheTag ? `|${this.opts.backend.cacheTag}` : '')
      .digest('hex');
    const cacheFile = path.join(this.opts.cacheDir, `${key}.json`);

    // The cache holds Claude's answer as given; string snapping runs on every read, so
    // improvements to it also apply to answers cached earlier.
    type Cached = Pick<ParseResponse, 'system' | 'problems' | 'backend' | 'confidence'>;
    // A local reader is fast and changes as it improves, so its answers are not cached.
    const useCache = !this.opts.backend.deterministic;
    let cached = true;
    let answer = useCache ? await readJson<Cached>(cacheFile) : undefined;
    if (!answer) {
      cached = false;
      const result = await this.limit(() => this.parseWithRetry(png, barCount));
      answer = { system: result.system, problems: result.problems, backend: this.opts.backend.name, confidence: result.confidence };
      if (useCache) {
        await fs.mkdir(this.opts.cacheDir, { recursive: true });
        await fs.writeFile(cacheFile, JSON.stringify(answer));
      }
    }

    const { system, fixes } = this.snap(answer.system, png, barCount);
    for (const f of fixes) this.opts.log?.(`snapped: ${f}`);
    return { ...answer, system, fixes, cached, elapsedMs: Date.now() - started };
  }

  /** Move notes onto the string their digits are printed on, using the crop's pixels. */
  private snap(system: ParsedSystem, png: Buffer, barCount: number): { system: ParsedSystem; fixes: string[] } {
    let img: PNG;
    try {
      img = PNG.sync.read(png);
    } catch {
      return { system, fixes: [] };
    }
    const layout = detectLayout(img).find((s) => s.bars.length === barCount);
    return layout ? snapStrings(system, img, layout) : { system, fixes: [] };
  }

  /** One attempt, plus one retry with feedback if the answer has fixable problems. */
  private async parseWithRetry(png: Buffer, barCount: number): Promise<Attempt> {
    const first = await this.attempt(png, barCount);
    if (first.problems.length === 0 || this.opts.backend.deterministic) return first;

    this.opts.log?.(`retrying after: ${first.problems.join('; ')}`);
    const feedback =
      `Your previous answer had these problems:\n${first.problems.map((p) => `- ${p}`).join('\n')}\n\n` +
      `Previous answer:\n${JSON.stringify(first.raw)}\n\n` +
      `Look at the image again and return a corrected transcription of the whole system.`;
    try {
      const second = await this.attempt(png, barCount, feedback);
      return second.problems.length <= first.problems.length ? second : first;
    } catch (e) {
      this.opts.log?.(`retry failed: ${e instanceof Error ? e.message : e}`);
      return first;
    }
  }

  private async attempt(png: Buffer, barCount: number, feedback?: string): Promise<Attempt> {
    const t = Date.now();
    const { output, costUsd, confidence } = await this.opts.backend.run(png, userText(barCount, feedback), barCount);
    this.opts.log?.(
      `${this.opts.backend.name}: ${((Date.now() - t) / 1000).toFixed(1)}s` +
        (costUsd !== undefined ? `, $${costUsd.toFixed(3)} API-equivalent` : ''),
    );

    const wire = WireSystem.safeParse(output);
    if (!wire.success) {
      throw new Error(`Claude's answer did not match the schema: ${wire.error.message.slice(0, 300)}`);
    }
    const { system, errors } = fromWire(wire.data);
    const problems = [...errors];
    if (system.bars.length !== barCount) {
      problems.push(`expected exactly ${barCount} bars but got ${system.bars.length}`);
    }
    // Only bars whose time signature is known within this system can be checked here;
    // the browser re-checks across systems once every system is parsed.
    problems.push(...checkBarLengths(system.bars, null).values());
    return { system, problems, raw: wire.data, confidence };
  }

  /** Run fn when fewer than `concurrency` parses are in flight. */
  private async limit<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.opts.concurrency) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.queue.shift()?.();
    }
  }
}

async function readJson<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

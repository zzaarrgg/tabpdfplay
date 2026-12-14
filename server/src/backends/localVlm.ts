/**
 * Reads the cropped system with a vision-language model served by Ollama on this machine
 * (default Qwen3-VL 8B): same prompt and output format as the Claude backends, no network
 * beyond localhost. Start Ollama first (see server/.env.example).
 */
import { WIRE_JSON_SCHEMA } from '@tabpdfplay/shared';
import { SYSTEM_PROMPT } from '../prompt.ts';
import type { BackendResult, ParseBackend } from './types.ts';

export interface LocalVlmOptions {
  /** Ollama base URL, default http://localhost:11434 */
  url?: string;
  /** Ollama model tag, default qwen3-vl:8b-instruct */
  model?: string;
  /** Let a thinking model reason before answering (slower). */
  think?: boolean;
}

export class LocalVlmBackend implements ParseBackend {
  readonly name = 'local-vlm';
  readonly cacheTag: string;
  private readonly url: string;
  private readonly model: string;
  private readonly think: boolean;

  constructor(opts: LocalVlmOptions = {}) {
    this.url = (opts.url ?? 'http://localhost:11434').replace(/\/$/, '');
    this.model = opts.model ?? 'qwen3-vl:8b-instruct';
    this.think = opts.think ?? false;
    this.cacheTag = `ollama:${this.model}${this.think ? ':think' : ''}`;
  }

  async run(png: Buffer, userText: string): Promise<BackendResult> {
    let res: Response;
    try {
      res = await fetch(`${this.url}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: this.model,
          // Streamed so a slow (thinking) answer doesn't hit fetch's 5-minute header timeout.
          stream: true,
          think: this.think,
          format: WIRE_JSON_SCHEMA,
          keep_alive: '30m',
          options: { temperature: 0, num_ctx: 32768, num_predict: this.think ? 24576 : 8192 },
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: userText, images: [png.toString('base64')] },
          ],
        }),
      });
    } catch (e) {
      throw new Error(`local-vlm: can't reach Ollama at ${this.url} (is it running?): ${(e as Error).message}`);
    }
    if (!res.ok) throw new Error(`local-vlm: Ollama ${res.status}: ${(await res.text()).slice(0, 300)}`);
    let text = '';
    let doneReason: string | undefined;
    for (const line of (await res.text()).split('\n')) {
      if (!line.trim()) continue;
      const chunk = JSON.parse(line) as { message?: { content?: string }; done_reason?: string; error?: string };
      if (chunk.error) throw new Error(`local-vlm: Ollama: ${chunk.error}`);
      text += chunk.message?.content ?? '';
      doneReason = chunk.done_reason ?? doneReason;
    }
    if (doneReason === 'length') throw new Error('local-vlm: the model ran out of output tokens');
    try {
      return { output: JSON.parse(text) };
    } catch {
      throw new Error(`local-vlm: model returned invalid JSON: ${text.slice(0, 200)}`);
    }
  }
}

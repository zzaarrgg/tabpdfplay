/** Parses via the Claude API with an API key (ANTHROPIC_API_KEY). */
import Anthropic from '@anthropic-ai/sdk';
import { WIRE_JSON_SCHEMA } from '@tabpdfplay/shared';
import { SYSTEM_PROMPT } from '../prompt.ts';
import type { BackendResult, ParseBackend } from './types.ts';

type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface AnthropicApiOptions {
  model?: string;
  effort?: Effort;
}

export class AnthropicApiBackend implements ParseBackend {
  readonly name = 'api';
  private readonly client = new Anthropic();
  private readonly model: string;
  private readonly effort: Effort;

  constructor(opts: AnthropicApiOptions = {}) {
    this.model = opts.model ?? 'claude-opus-5-5';
    this.effort = opts.effort ?? 'high';
  }

  async run(png: Buffer, userText: string): Promise<BackendResult> {
    const stream = this.client.beta.messages.stream({
      model: this.model,
      max_tokens: 32000,
      // Re-run on a fallback model if the request is declined by a safety classifier.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      thinking: { type: 'adaptive' },
      output_config: {
        effort: this.effort,
        format: { type: 'json_schema', schema: WIRE_JSON_SCHEMA },
      },
      // The system prompt is identical on every call, so cache it.
      system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') } },
            { type: 'text', text: userText },
          ],
        },
      ],
    });
    const message = await stream.finalMessage();

    if (message.stop_reason === 'refusal') {
      throw new Error(`Claude declined to transcribe this image (${message.stop_details?.category ?? 'no category'})`);
    }
    if (message.stop_reason === 'max_tokens') {
      throw new Error('Claude ran out of output tokens before finishing the transcription');
    }
    const text = message.content.find((b) => b.type === 'text');
    if (!text || text.type !== 'text') throw new Error('Claude returned no text');
    return { output: JSON.parse(text.text) };
  }
}

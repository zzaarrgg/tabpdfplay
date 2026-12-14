import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AnthropicApiBackend } from './backends/anthropicApi.ts';
import { ClaudeCliBackend } from './backends/claudeCli.ts';
import { LocalReaderBackend } from './backends/localReader.ts';
import { LocalVlmBackend } from './backends/localVlm.ts';
import type { ParseBackend } from './backends/types.ts';
import { ParseService } from './parseService.ts';
import { TranscribeService } from './transcribeService.ts';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Build the parse service from environment variables (see server/.env.example). */
export function createParseService(log?: (msg: string) => void, kind = process.env.PARSER ?? 'claude-cli'): ParseService {
  let backend: ParseBackend;
  if (kind === 'api') {
    if (!process.env.ANTHROPIC_API_KEY) throw new Error('PARSER=api needs ANTHROPIC_API_KEY in server/.env');
    backend = new AnthropicApiBackend({
      model: process.env.PARSE_MODEL || undefined,
      effort: (process.env.PARSE_EFFORT || undefined) as 'high' | undefined,
    });
  } else if (kind === 'claude-cli') {
    backend = new ClaudeCliBackend({
      bin: process.env.CLAUDE_BIN || undefined,
      model: process.env.PARSE_MODEL || undefined,
    });
  } else if (kind === 'local') {
    backend = new LocalReaderBackend();
  } else if (kind === 'local-vlm') {
    backend = new LocalVlmBackend({
      url: process.env.OLLAMA_URL || undefined,
      model: process.env.VLM_MODEL || undefined,
      think: process.env.VLM_THINK === '1',
    });
  } else {
    throw new Error(`Unknown PARSER "${kind}" (use local, local-vlm, claude-cli or api)`);
  }

  return new ParseService({
    backend,
    cacheDir: process.env.PARSE_CACHE_DIR || path.join(serverRoot, '.cache', 'parse'),
    concurrency: Number(process.env.PARSE_CONCURRENCY ?? 3),
    log,
  });
}

/** The service that checks chosen bars with Claude when the user asks: the PARSER backend
 *  if that is a Claude one, else VERIFY_PARSER (default claude-cli). */
export function createVerifyService(log?: (msg: string) => void): ParseService {
  const main = process.env.PARSER ?? 'claude-cli';
  return createParseService(log, main === 'local' || main === 'local-vlm' ? (process.env.VERIFY_PARSER ?? 'claude-cli') : main);
}

/** Build the audio/video transcription service (see server/transcribe). */
export function createTranscribeService(log?: (msg: string) => void): TranscribeService {
  return new TranscribeService({
    projectDir: path.join(serverRoot, 'transcribe'),
    cacheDir: process.env.TRANSCRIBE_CACHE_DIR || path.join(serverRoot, '.cache', 'transcribe'),
    command: process.env.TRANSCRIBE_CMD || undefined,
    device: process.env.TRANSCRIBE_DEVICE || undefined,
    log,
  });
}

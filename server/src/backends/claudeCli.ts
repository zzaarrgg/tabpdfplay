/**
 * Parses via the Claude Code CLI (`claude -p`), using the logged-in user's Claude
 * subscription instead of an API key. Flags strip Claude Code's own system prompt,
 * tools, settings, MCP servers and skills so each call carries only our prompt.
 */
import { spawn } from 'node:child_process';
import os from 'node:os';
import { WIRE_JSON_SCHEMA } from '@tabpdfplay/shared';
import { SYSTEM_PROMPT } from '../prompt.ts';
import type { BackendResult, ParseBackend } from './types.ts';

export interface ClaudeCliOptions {
  bin?: string;
  model?: string;
  timeoutMs?: number;
}

export class ClaudeCliBackend implements ParseBackend {
  readonly name = 'claude-cli';
  private readonly bin: string;
  private readonly model: string;
  private readonly timeoutMs: number;

  constructor(opts: ClaudeCliOptions = {}) {
    this.bin = opts.bin ?? 'claude';
    this.model = opts.model ?? 'opus';
    this.timeoutMs = opts.timeoutMs ?? 240_000;
  }

  run(png: Buffer, userText: string): Promise<BackendResult> {
    const args = [
      '-p',
      '--model', this.model,
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--verbose',
      '--json-schema', JSON.stringify(WIRE_JSON_SCHEMA),
      '--system-prompt', SYSTEM_PROMPT,
      '--tools', '',
      '--strict-mcp-config',
      '--setting-sources', '',
      '--disable-slash-commands',
      '--no-session-persistence',
    ];
    const message = {
      type: 'user',
      message: {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') } },
          { type: 'text', text: userText },
        ],
      },
    };

    return new Promise((resolve, reject) => {
      // Run outside the project so no project settings or CLAUDE.md are picked up.
      const child = spawn(this.bin, args, { cwd: os.tmpdir(), stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        child.kill('SIGTERM');
        reject(new Error(`claude CLI timed out after ${this.timeoutMs / 1000}s`));
      }, this.timeoutMs);

      child.stdout.setEncoding('utf8').on('data', (d) => (stdout += d));
      child.stderr.setEncoding('utf8').on('data', (d) => (stderr += d));
      child.on('error', (err) => {
        clearTimeout(timer);
        const hint = (err as NodeJS.ErrnoException).code === 'ENOENT'
          ? ` — is Claude Code installed and "${this.bin}" on the PATH? (set CLAUDE_BIN to override)`
          : '';
        reject(new Error(`Could not start claude CLI: ${err.message}${hint}`));
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        try {
          resolve(readResult(stdout));
        } catch (e) {
          const detail = stderr.trim() || (e instanceof Error ? e.message : String(e));
          reject(new Error(`claude CLI failed (exit ${code}): ${detail.slice(0, 500)}`));
        }
      });

      child.stdin.end(JSON.stringify(message) + '\n');
    });
  }
}

interface ResultEvent {
  type: 'result';
  subtype: string;
  is_error: boolean;
  result?: string;
  structured_output?: unknown;
  total_cost_usd?: number;
}

/** Find the final `result` event in the stream-json output. */
export function readResult(stdout: string): BackendResult {
  const events = stdout
    .split('\n')
    .filter((l) => l.trim().startsWith('{'))
    .map((l) => JSON.parse(l) as { type: string });
  const result = events.reverse().find((e): e is ResultEvent => e.type === 'result');
  if (!result) throw new Error('no result event in CLI output');
  if (result.is_error || result.subtype !== 'success') {
    // The CLI can report subtype "success" with is_error set, so lead with its message.
    const detail = result.result?.trim() || result.subtype;
    const hint = /authenticat|oauth|log ?in|credential/i.test(detail)
      ? ' — run `claude` in a terminal and use /login, then try again'
      : '';
    throw new Error(`${detail}${hint}`);
  }
  const output = result.structured_output ?? (result.result ? JSON.parse(result.result) : undefined);
  if (output === undefined) throw new Error('CLI returned no structured output');
  return { output, costUsd: result.total_cost_usd };
}

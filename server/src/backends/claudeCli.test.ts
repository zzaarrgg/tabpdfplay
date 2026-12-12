import { describe, expect, it } from 'vitest';
import { readResult } from './claudeCli.ts';

const line = (o: object) => JSON.stringify(o);

describe('readResult', () => {
  it('returns the structured output of a successful run', () => {
    const out = [line({ type: 'system', subtype: 'init' }), line({ type: 'result', subtype: 'success', is_error: false, structured_output: { bars: [] }, total_cost_usd: 0.04 })].join('\n');
    expect(readResult(out)).toEqual({ output: { bars: [] }, costUsd: 0.04 });
  });

  it('explains an expired login instead of saying "success"', () => {
    const out = line({ type: 'result', subtype: 'success', is_error: true, result: 'Failed to authenticate: OAuth session expired and could not be refreshed' });
    expect(() => readResult(out)).toThrow(
      'Failed to authenticate: OAuth session expired and could not be refreshed — run `claude` in a terminal and use /login, then try again',
    );
  });

  it('reports other failures as given', () => {
    const out = line({ type: 'result', subtype: 'error_max_turns', is_error: true });
    expect(() => readResult(out)).toThrow(/^error_max_turns$/);
  });
});

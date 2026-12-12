/** The JSON Claude returns: bars with compact beat strings (see beat.ts). */
import { z } from 'zod';
import { parseBeat, BeatSyntaxError } from './beat.ts';
import type { ParsedSystem } from './model.ts';

export const WireSystem = z.object({
  bars: z.array(
    z.object({
      number: z.number().int().nullable(),
      time: z.string().nullable(),
      tempo: z.number().nullable(),
      beats: z.array(z.string()),
    }),
  ),
});
export type WireSystem = z.infer<typeof WireSystem>;

const nullable = (schema: object) => ({ anyOf: [schema, { type: 'null' }] });

/** JSON Schema passed to Claude (CLI --json-schema / API output_config.format). */
export const WIRE_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['bars'],
  properties: {
    bars: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['number', 'time', 'tempo', 'beats'],
        properties: {
          number: nullable({ type: 'integer' }),
          time: nullable({ type: 'string' }),
          tempo: nullable({ type: 'number' }),
          beats: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
} as const;

/** Convert wire JSON to the model. Syntax errors are collected rather than thrown so a
 *  retry can tell Claude exactly what to fix; bad beats are dropped from the result. */
export function fromWire(wire: WireSystem): { system: ParsedSystem; errors: string[] } {
  const errors: string[] = [];
  const bars = wire.bars.map((b, i) => {
    let timeSignature: [number, number] | null = null;
    if (b.time) {
      const m = /^(\d+)\s*\/\s*(\d+)$/.exec(b.time);
      if (m) timeSignature = [Number(m[1]), Number(m[2])];
      else errors.push(`bar ${b.number ?? i + 1}: bad time signature "${b.time}"`);
    }
    const beats = b.beats.flatMap((s) => {
      try {
        return [parseBeat(s)];
      } catch (e) {
        if (!(e instanceof BeatSyntaxError)) throw e;
        errors.push(`bar ${b.number ?? i + 1}: ${e.message}`);
        return [];
      }
    });
    return { number: b.number, timeSignature, tempo: b.tempo, beats };
  });
  return { system: { bars }, errors };
}

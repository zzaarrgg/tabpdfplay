import type { WireSystem } from '@tabpdfplay/shared';

export interface BackendResult {
  /** Raw JSON from the model, not yet validated. */
  output: unknown;
  /** API-equivalent cost reported by the backend, if known. */
  costUsd?: number;
  /** 0-1 per bar, from readers that can tell how sure they are. */
  confidence?: number[];
}

export interface ParseBackend {
  readonly name: string;
  /** True when the same image always gives the same answer, so retrying is pointless. */
  readonly deterministic?: boolean;
  /** Added to the cache key so answers from different readers don't mix (Claude backends leave it out). */
  readonly cacheTag?: string;
  /** Send one cropped system image (PNG) and return the model's JSON. */
  run(png: Buffer, userText: string, barCount?: number): Promise<BackendResult>;
}

export type { WireSystem };

import type { WireSystem } from '@tabpdfplay/shared';

export interface BackendResult {
  /** Raw JSON from the model, not yet validated. */
  output: unknown;
  /** API-equivalent cost reported by the backend, if known. */
  costUsd?: number;
}

export interface ParseBackend {
  readonly name: string;
  /** Send one cropped system image (PNG) and return the model's JSON. */
  run(png: Buffer, userText: string): Promise<BackendResult>;
}

export type { WireSystem };

import { parseScale, type ParseRequest, type ParseResponse } from '@tabpdfplay/shared';
import { cropToBlob, type SystemRef } from '../ingest/analyse';
import type { Page } from '../ingest/loadFile';

export type ParseState =
  | { status: 'pending' }
  | { status: 'parsing' }
  | { status: 'done'; result: ParseResponse }
  | { status: 'error'; error: string };

/**
 * Send every system to the server for parsing. Requests go out together; the server
 * limits how many run at once and answers repeats from its cache.
 */
export async function parseSystems(
  pages: Page[],
  systems: SystemRef[],
  onUpdate: (index: number, state: ParseState) => void,
  signal?: AbortSignal,
): Promise<void> {
  await Promise.all(
    systems.map(async (s) => {
      onUpdate(s.index, { status: 'parsing' });
      try {
        onUpdate(s.index, { status: 'done', result: await readLine(pages, s, '/api/parse', signal) });
      } catch (e) {
        if (signal?.aborted) return;
        onUpdate(s.index, { status: 'error', error: e instanceof Error ? e.message : String(e) });
      }
    }),
  );
}

/** Send one line's crop to the server: `/api/parse` (the configured reader) or
 *  `/api/verify` (Claude, for bars the user chose to check). */
export async function readLine(
  pages: Page[],
  s: SystemRef,
  endpoint: '/api/parse' | '/api/verify',
  signal?: AbortSignal,
): Promise<ParseResponse> {
  const page = pages.find((p) => p.index === s.page)!;
  const scale = parseScale(s.spacing, s.bbox.w);
  const image = await blobToBase64(await cropToBlob(page, s.bbox, scale));
  const body: ParseRequest = { image, barCount: s.bars.length };
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  const json = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json as ParseResponse;
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

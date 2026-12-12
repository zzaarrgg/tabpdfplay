import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import { z } from 'zod';
import { Detector } from '@tabpdfplay/shared';
import { createParseService, createTranscribeService, createVerifyService } from './config.ts';
import { TranscribeError } from './transcribeService.ts';

const app = Fastify({ logger: true, bodyLimit: 20 * 1024 * 1024 });
await app.register(cors, { origin: true });

const parser = createParseService((msg) => app.log.info(msg));
const verifier = createVerifyService((msg) => app.log.info(`verify: ${msg}`));
const transcriber = createTranscribeService((msg) => app.log.info(msg));

// Audio and video arrive as the raw file body, which can be large: stream it to disk.
app.addContentTypeParser('application/octet-stream', (_req, payload, done) => done(null, payload));

app.get('/api/health', async () => ({
  ok: true,
  parser: process.env.PARSER ?? 'claude-cli',
}));

const ParseBody = z.object({
  image: z.string().min(1),
  barCount: z.number().int().min(1).max(64),
});

app.post('/api/parse', async (req, reply) => {
  const body = ParseBody.safeParse(req.body);
  if (!body.success) return reply.code(400).send({ error: body.error.message });
  try {
    return await parser.parse(Buffer.from(body.data.image, 'base64'), body.data.barCount);
  } catch (e) {
    req.log.error(e);
    return reply.code(502).send({ error: e instanceof Error ? e.message : String(e) });
  }
});

// Bars the user chose to check: Claude reads the whole line (the bars around them help it),
// and the browser keeps only the chosen bars. Claude's answers stay in the parse cache,
// keyed by the crop, for use as training labels.
app.post('/api/verify', async (req, reply) => {
  const body = ParseBody.safeParse(req.body);
  if (!body.success) return reply.code(400).send({ error: body.error.message });
  try {
    return await verifier.parse(Buffer.from(body.data.image, 'base64'), body.data.barCount);
  } catch (e) {
    req.log.error(e);
    return reply.code(502).send({ error: e instanceof Error ? e.message : String(e) });
  }
});

app.post('/api/transcribe', async (req, reply) => {
  const query = z.object({ detector: Detector.optional() }).safeParse(req.query);
  if (!query.success) return reply.code(400).send({ error: query.error.message });
  const name = decodeURIComponent(String(req.headers['x-file-name'] ?? 'upload'));
  const tmp = path.join(os.tmpdir(), `tabpdfplay-${randomUUID()}${path.extname(name).slice(0, 10)}`);
  try {
    await pipeline(req.body as NodeJS.ReadableStream, createWriteStream(tmp));
    req.log.info(`transcribe ${name} (${query.data.detector ?? 'basic-pitch'})`);
    return await transcriber.transcribe(tmp, query.data.detector);
  } catch (e) {
    req.log.error(e);
    const code = e instanceof TranscribeError ? 422 : 502;
    return reply.code(code).send({ error: e instanceof Error ? e.message : String(e) });
  } finally {
    await fs.rm(tmp, { force: true });
  }
});

const port = Number(process.env.PORT ?? 8787);
await app.listen({ port, host: '0.0.0.0' });

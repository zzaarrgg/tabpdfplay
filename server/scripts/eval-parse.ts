/**
 * Scores the configured parse backend against hand-checked transcriptions in
 * samples/golden/*.json. Each run calls Claude once or twice per golden file (unless
 * cached), which uses Claude subscription usage or API credit. The samples aren't published
 * with the code; see the readme for the file format.
 *
 *   npm run eval:parse                 # all golden files, reusing cached parses
 *   npm run eval:parse -- --fresh      # ignore the cache
 *   npm run eval:parse -- s1-line2     # only golden files whose name contains this
 *   npm run eval:parse -- --golden golden-scan   # another folder under samples/ (scripts/degrade-golden.py)
 */
import 'dotenv/config';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import {
  findTab,
  formatBeat,
  fromWire,
  parseScale,
  upscale,
  WireSystem,
  type Bar,
  type Beat,
} from '@tabpdfplay/shared';
import { createParseService } from '../src/config.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const fresh = args.includes('--fresh');
const goldenArg = args.indexOf('--golden');
const goldenDir = path.join(root, 'samples', goldenArg >= 0 ? args[goldenArg + 1] : 'golden');
const filter = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--golden');
if (fresh) process.env.PARSE_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-cache-'));

interface Golden {
  image: string;
  system: number;
  bars: WireSystem['bars'];
}

const service = createParseService((m) => console.log(`  · ${m}`));

interface Score {
  bars: [number, number];
  rhythm: [number, number];
  pitch: [number, number];
  flags: [number, number];
}

if (!fs.existsSync(goldenDir)) {
  console.error(
    'No samples/golden/ folder. Add tab screenshots to samples/ and hand-checked transcriptions of their lines to\n' +
      'samples/golden/ (see the readme: "Measuring reading accuracy"), then run this again.',
  );
  process.exit(1);
}

const files = fs
  .readdirSync(goldenDir)
  .filter((f) => f.endsWith('.json') && (!filter || f.includes(filter)))
  .sort();
if (files.length === 0) throw new Error(`No golden files match "${filter}"`);

const total: Score = { bars: [0, 0], rhythm: [0, 0], pitch: [0, 0], flags: [0, 0] };
const times: number[] = [];

for (const file of files) {
  const golden = JSON.parse(fs.readFileSync(path.join(goldenDir, file), 'utf8')) as Golden;
  const expected = fromWire(WireSystem.parse({ bars: golden.bars }));
  if (expected.errors.length) throw new Error(`${file}: ${expected.errors.join('; ')}`);

  let png: PNG = PNG.sync.read(fs.readFileSync(path.join(root, 'samples', golden.image)));
  // As the app does with a page that looks like a scan.
  const { img, systems } = findTab(png);
  if (img !== png) png = Object.assign(new PNG({ width: img.width, height: img.height }), { data: Buffer.from(img.data) });
  // When the layout finder sees nothing (e.g. scans), fall back to the whole image, which for the
  // degraded golden strips is one line: this scores the reader as if a scan front end had found it.
  const found = systems[golden.system];
  if (!found) console.log(`\n${file}: no tab staff found by the layout finder, sending the whole image`);
  const sys = found ?? {
    bbox: { x: 0, y: 0, w: png.width, h: png.height },
    spacing: Number(process.env.EVAL_SPACING ?? 25),
    bars: expected.system.bars,
  };
  const crop = new PNG({ width: sys.bbox.w, height: sys.bbox.h });
  PNG.bitblt(png, crop, sys.bbox.x, sys.bbox.y, sys.bbox.w, sys.bbox.h, 0, 0);
  // Same enlargement the browser applies before sending a crop.
  const scale = parseScale(sys.spacing, sys.bbox.w);
  const pixels = upscale(crop, scale);
  const scaled = Object.assign(new PNG({ width: pixels.width, height: pixels.height }), { data: Buffer.from(pixels.data) });

  console.log(`\n${file} (${scaled.width}x${scaled.height}, ${scale}x)`);
  let res;
  try {
    res = await service.parse(PNG.sync.write(scaled), sys.bars.length);
  } catch (e) {
    console.log(`  ✗ failed: ${(e as Error).message}`);
    const s = compare(expected.system.bars, []);
    for (const k of Object.keys(total) as (keyof Score)[]) total[k][1] += s[k][1];
    continue;
  }
  console.log(`  ${res.cached ? 'cached' : `${(res.elapsedMs / 1000).toFixed(1)}s`} via ${res.backend}`);
  if (!res.cached) times.push(res.elapsedMs);
  for (const p of res.problems) console.log(`  ! ${p}`);

  const s = compare(expected.system.bars, res.system.bars);
  for (const k of Object.keys(total) as (keyof Score)[]) {
    total[k][0] += s[k][0];
    total[k][1] += s[k][1];
  }
  console.log(`  ${summary(s)}`);
}

console.log(`\nTOTAL  ${summary(total)}`);
if (times.length) {
  const sorted = [...times].sort((a, b) => a - b);
  const sec = (ms: number) => `${(ms / 1000).toFixed(2)}s`;
  console.log(`SPEED  ${sec(times.reduce((a, b) => a + b, 0) / times.length)} a line on average, median ${sec(sorted[sorted.length >> 1])}, slowest ${sec(sorted[sorted.length - 1])} (${times.length} uncached lines)`);
}

// ---------------------------------------------------------------------------

function compare(want: Bar[], got: Bar[]): Score {
  const s: Score = { bars: [0, want.length], rhythm: [0, 0], pitch: [0, 0], flags: [0, 0] };
  want.forEach((w, i) => {
    const g = got[i];
    const tag = `bar ${w.number ?? i + 1}`;
    if (!g) return console.log(`  ✗ ${tag}: missing`);
    const barOk =
      w.beats.length === g.beats.length &&
      JSON.stringify(w.timeSignature) === JSON.stringify(g.timeSignature) &&
      w.tempo === g.tempo;
    if (barOk) s.bars[0]++;
    if (JSON.stringify(w.timeSignature) !== JSON.stringify(g.timeSignature))
      console.log(`  ✗ ${tag}: time ${w.timeSignature?.join('/') ?? '-'} vs ${g.timeSignature?.join('/') ?? '-'}`);
    if (w.tempo !== g.tempo) console.log(`  ✗ ${tag}: tempo ${w.tempo} vs ${g.tempo}`);

    // Pair beats in order. If counts differ, unmatched beats count as wrong.
    const n = Math.max(w.beats.length, g.beats.length);
    for (let j = 0; j < n; j++) {
      const wb = w.beats[j];
      const gb = g.beats[j];
      s.rhythm[1]++;
      s.pitch[1]++;
      if (!wb || !gb) {
        console.log(`  ✗ ${tag} beat ${j + 1}: expected ${wb ? formatBeat(wb) : '(none)'} · got ${gb ? formatBeat(gb) : '(none)'}`);
        continue;
      }
      const rhythmOk = rhythmKey(wb) === rhythmKey(gb);
      const pitchOk = pitchKey(wb) === pitchKey(gb);
      const wf = flagKeys(wb);
      const gf = flagKeys(gb);
      const flagsWrong = [...new Set([...wf, ...gf])].filter((f) => wf.includes(f) !== gf.includes(f)).length;
      s.rhythm[0] += rhythmOk ? 1 : 0;
      s.pitch[0] += pitchOk ? 1 : 0;
      s.flags[1] += Math.max(wf.length, 1);
      s.flags[0] += Math.max(wf.length, 1) - Math.min(flagsWrong, Math.max(wf.length, 1));
      if (!rhythmOk || !pitchOk || flagsWrong) {
        console.log(`  ✗ ${tag} beat ${j + 1}: expected ${formatBeat(wb).replace(/^\S+ /, '')} · got ${formatBeat(gb).replace(/^\S+ /, '')}`);
      }
    }
  });
  return s;
}

function rhythmKey(b: Beat): string {
  return `${b.duration}${'.'.repeat(b.dots)}${b.tuplet ? `t${b.tuplet.n}:${b.tuplet.inSpaceOf}` : ''}${b.rest ? 'R' : ''}`;
}

function pitchKey(b: Beat): string {
  return b.notes.map((n) => `${n.string}:${n.dead ? 'x' : n.fret}`).join(' ');
}

/** Every expression mark on a beat as a string, e.g. "LR", "1:tie", "3:bend". */
function flagKeys(b: Beat): string[] {
  const f: string[] = [];
  if (b.palmMute) f.push('PM');
  if (b.letRing) f.push('LR');
  for (const n of b.notes) {
    if (n.tie) f.push(`${n.string}:tie`);
    if (n.legato) f.push(`${n.string}:legato`);
    if (n.slide !== 'none') f.push(`${n.string}:slide-${n.slide}`);
    if (n.bend) f.push(`${n.string}:bend`);
  }
  return f;
}

function summary(s: Score): string {
  const pct = ([a, b]: [number, number]) => (b ? `${Math.round((100 * a) / b)}% (${a}/${b})` : 'n/a');
  return `bars ${pct(s.bars)} · rhythm ${pct(s.rhythm)} · pitch ${pct(s.pitch)} · marks ${pct(s.flags)}`;
}

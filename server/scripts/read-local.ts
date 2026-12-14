/**
 * Run the local tab reader on every PNG in a folder (or one file) and print what it reads,
 * one line per bar, for checking by eye or drafting golden files.
 *
 *   npx tsx scripts/read-local.ts <folder|file.png> [--json <out-folder>]
 */
import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { detectLayout, readTabImage } from '@tabpdfplay/shared';

const target = process.argv[2];
const jsonOut = process.argv.includes('--json') ? process.argv[process.argv.indexOf('--json') + 1] : null;
const files = fs.statSync(target).isDirectory()
  ? fs.readdirSync(target).filter((f) => f.endsWith('.png')).sort().map((f) => path.join(target, f))
  : [target];

for (const file of files) {
  const png = PNG.sync.read(fs.readFileSync(file));
  const systems = detectLayout(png);
  systems.forEach((sys, si) => {
    const t = performance.now();
    const res = readTabImage(png, sys);
    console.log(`\n${path.basename(file)} system ${si}: ${res.bars.length} bars, ${(performance.now() - t).toFixed(0)} ms`);
    res.bars.forEach((b, i) => {
      const head = [b.number ?? '-', b.time, b.tempo && `q=${b.tempo}`].filter(Boolean).join(' ');
      console.log(`  [${head}] conf ${res.confidence[i]}  ${b.beats.join(' | ')}`);
    });
    for (const l of res.log) console.log(`  ? ${l}`);
    if (jsonOut) {
      fs.mkdirSync(jsonOut, { recursive: true });
      const name = `${path.basename(file, '.png')}-s${si}.json`;
      fs.writeFileSync(path.join(jsonOut, name), JSON.stringify({ image: path.basename(file), system: si, bars: res.bars }, null, 2));
    }
  });
}

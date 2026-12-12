#!/usr/bin/env node
/**
 * Copies alphaTab's music font and soundfont into web/public (served at /font and
 * /soundfont) before Vite starts.
 *
 * alphaTab's Vite plugin copies them too, but only after Vite has listed the public
 * files at startup. On the first run after `npm install` Vite then doesn't know about
 * them and answers /soundfont/sonivox.sf2 with the app's HTML page, and the player fails
 * with "Soundfont is not a valid Soundfont2 file". Copying them first avoids that.
 * Runs before `npm run dev` and `npm run build`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'node_modules', '@coderline', 'alphatab', 'dist');

if (!fs.existsSync(dist)) {
  console.error('assets: alphaTab is not installed; run npm install first');
  process.exit(1);
}

let copied = 0;
for (const dir of ['font', 'soundfont']) {
  const from = path.join(dist, dir);
  const to = path.join(root, 'web', 'public', dir);
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from)) {
    const src = path.join(from, name);
    const dest = path.join(to, name);
    if (!fs.statSync(src).isFile()) continue;
    if (fs.existsSync(dest) && fs.statSync(dest).size === fs.statSync(src).size) continue;
    fs.copyFileSync(src, dest);
    copied++;
  }
}
if (copied) console.log(`assets: copied ${copied} alphaTab font/soundfont files into web/public`);

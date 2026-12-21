#!/usr/bin/env node
/**
 * Generates third-party notices from the installed packages:
 *   THIRD_PARTY_NOTICES.md              (repository)
 *   web/public/third-party-notices.json (shown in the app's About dialog)
 *
 * Covers the production dependencies of the browser app (web + shared) and of the server,
 * found by following `dependencies` through node_modules, plus assets bundled with
 * alphaTab that are served to the browser (music font, soundfont). Dev tools are not
 * distributed and are not listed. Also lists, by hand (PYTHON and DATA below), the main
 * packages of the Python transcription helper, which uv installs (they are not in this
 * repository), and the dataset the transcription models were fitted on. Runs before
 * `npm run dev` and `npm run build`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const workspaceNames = new Set(['tabpdfplay', '@tabpdfplay/shared', 'web', 'server']);

/** Directory of package `name` as Node would resolve it from `fromDir`. */
function findPackage(name, fromDir) {
  for (let dir = fromDir; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', name);
    if (fs.existsSync(path.join(candidate, 'package.json'))) return fs.realpathSync(candidate);
    if (dir === path.dirname(dir)) return null;
  }
}

let missing = 0;

/** All packages reachable through `dependencies` from the given workspace dirs. */
function collect(startDirs) {
  const found = new Map(); // name@version -> info
  const visit = (pkgDir, deps) => {
    for (const name of Object.keys(deps ?? {}).sort()) {
      const dir = findPackage(name, pkgDir);
      if (!dir) {
        console.warn(`notices: ${name} (needed by ${path.relative(root, pkgDir) || 'root'}) is not installed`);
        missing++;
        continue;
      }
      const pkg = readJson(path.join(dir, 'package.json'));
      if (workspaceNames.has(pkg.name)) {
        visit(dir, pkg.dependencies);
        continue;
      }
      const key = `${pkg.name}@${pkg.version}`;
      if (found.has(key)) continue;
      found.set(key, describe(pkg, dir));
      visit(dir, pkg.dependencies);
    }
  };
  for (const dir of startDirs) visit(dir, readJson(path.join(dir, 'package.json')).dependencies);
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function repoUrl(pkg) {
  const r = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
  if (!r) return pkg.homepage ?? null;
  return r
    .replace(/^git\+/, '')
    .replace(/^(git|ssh):\/\/(git@)?/, 'https://')
    .replace(/^git@github\.com:/, 'https://github.com/')
    .replace(/^github:/, 'https://github.com/')
    .replace(/^([\w.-]+\/[\w.-]+)$/, 'https://github.com/$1') // "owner/repo" shorthand
    .replace(/\.git$/, '');
}

function licenseText(dir) {
  const files = fs.readdirSync(dir).filter((f) => /^(licen[sc]e|copying|notice)(\.(md|txt))?$/i.test(f)).sort();
  return files.map((f) => fs.readFileSync(path.join(dir, f), 'utf8').trim()).join('\n\n') || null;
}

const MIT_TEXT = `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

function describe(pkg, dir) {
  const license = typeof pkg.license === 'string' ? pkg.license : pkg.license?.type ?? 'UNKNOWN';
  let text = licenseText(dir);
  // A few MIT packages ship no licence file; use the standard text with the package's author.
  if (!text && license === 'MIT') {
    const author = typeof pkg.author === 'string' ? pkg.author : pkg.author?.name;
    text = `(No licence file in the package; standard MIT text, author from package.json.)\n\nCopyright (c) ${author ?? `the ${pkg.name} authors`}\n\n${MIT_TEXT}`;
  }
  return { name: pkg.name, version: pkg.version, license, url: repoUrl(pkg), text };
}

// --- Assets served to the browser that aren't npm packages of their own --------------

function assets() {
  const at = findPackage('@coderline/alphatab', path.join(root, 'web'));
  if (!at) return [];
  const read = (rel) => fs.readFileSync(path.join(at, 'dist', rel), 'utf8').trim();
  return [
    {
      name: 'Bravura music font (bundled with alphaTab)',
      version: '',
      license: 'OFL-1.1',
      url: 'https://github.com/steinbergmedia/bravura',
      text: read('font/Bravura-OFL.txt'),
    },
    {
      name: 'Sonivox General MIDI soundfont (bundled with alphaTab)',
      version: '',
      license: 'Apache-2.0',
      url: 'https://github.com/CoderLine/alphaTab',
      text: read('soundfont/LICENSE'),
    },
  ];
}

// --- Listed by hand: not npm packages ------------------------------------------------

/** Main packages of server/transcribe (pyproject.toml), installed by uv on first use. */
const PYTHON = [
  ['Basic Pitch', 'Apache-2.0', 'https://github.com/spotify/basic-pitch', 'note detection; its model is included in the package'],
  ['beat_this', 'MIT', 'https://github.com/CPJKU/beat_this', 'beat tracking; downloads its model checkpoint from its authors on first use'],
  ['PyTorch / torchaudio', 'BSD-3-Clause / BSD-2-Clause', 'https://github.com/pytorch/pytorch', 'runs beat_this'],
  ['ONNX Runtime', 'MIT', 'https://github.com/microsoft/onnxruntime', "runs Basic Pitch's model"],
  ['piano_transcription_inference', 'MIT', 'https://github.com/qiuqiangkong/piano_transcription_inference', "network and decoding for the guitar model"],
  ['Guitar model weights (Riley et al., GAPS 2024)', 'MIT; trained on GAPS, CC BY-NC-SA 4.0', 'https://huggingface.co/xavriley/midi-transcription-models', 'the optional guitar note detector; downloaded on first use, not included here'],
  ['librosa', 'ISC', 'https://github.com/librosa/librosa', 'audio analysis'],
  ['NumPy', 'BSD-3-Clause', 'https://github.com/numpy/numpy', ''],
  ['SciPy', 'BSD-3-Clause', 'https://github.com/scipy/scipy', 'filters for measuring note attacks'],
  ['soundfile', 'BSD-3-Clause', 'https://github.com/bastibe/python-soundfile', ''],
];

/** Data the transcription models were fitted on. */
const DATA = [
  [
    'GuitarSet',
    'CC BY 4.0',
    'https://guitarset.weebly.com/',
    'Q. Xi, R. M. Bittner, J. Pauwels, X. Ye and J. P. Bello, "GuitarSet: A Dataset for Guitar Transcription", ISMIR 2018. ' +
      'The unlikely-notes model (shared/src/transcribe/likelyModel.ts), the repeat model (repeats.ts), the fretting weights ' +
      '(fretting.ts) and the beat re-tracking settings (retrack.ts) were fitted on its annotations. No GuitarSet audio or ' +
      'annotations are included; eval/guitarset downloads them.',
  ],
];

const table = (heading, intro, rows, head) => [
  `## ${heading}`,
  '',
  intro,
  '',
  `| ${head.join(' | ')} |`,
  `|${head.map(() => '---').join('|')}|`,
  ...rows.map((r) => `| ${r.join(' | ')} |`),
  '',
];

// --- Output ---------------------------------------------------------------------------

const browser = [...collect([path.join(root, 'web')]), ...assets()];
const server = collect([path.join(root, 'server')]).filter(
  (s) => !browser.some((b) => b.name === s.name && b.version === s.version),
);

const title = (e) => `${e.name}${e.version ? ` ${e.version}` : ''}`;
const section = (heading, intro, entries) => [
  `## ${heading}`,
  '',
  intro,
  '',
  '| Component | Licence | Source |',
  '|---|---|---|',
  ...entries.map((e) => `| ${title(e)} | ${e.license} | ${e.url ?? ''} |`),
  '',
  ...entries.flatMap((e) => [
    `### ${title(e)}`,
    '',
    `Licence: ${e.license}${e.url ? ` · Source: ${e.url}` : ''}`,
    '',
    e.text ? ['```', e.text, '```'].join('\n') : '_No licence file is included in this package; see its source for terms._',
    '',
  ]),
];

const md = [
  '# Third-party notices',
  '',
  'TabPdfPlay is licensed under the MIT License (see [LICENSE](LICENSE)). It uses the',
  'open-source components below, under their own licences.',
  '',
  '_Generated by `scripts/notices.mjs` from the installed packages; do not edit by hand._',
  '',
  ...section(
    'In the web app',
    'Included in the app that runs in the browser. alphaTab is used unmodified; its source code is available at https://github.com/CoderLine/alphaTab (MPL-2.0).',
    browser,
  ),
  ...section('In the server', 'Used by the local server that sends tab images to Claude.', server),
  ...table(
    'In the transcription helper',
    'The Python helper in `server/transcribe` (used for audio and video) is installed by uv from `pyproject.toml` and `uv.lock`; ' +
      'none of these packages is included in this repository. Its main packages, under their own licences (the lock file lists the rest):',
    PYTHON.map(([name, license, url, what]) => [name, license, url, what]),
    ['Component', 'Licence', 'Source', 'Used for'],
  ),
  ...table('Data', 'Data the transcription models were fitted on.', DATA, ['Dataset', 'Licence', 'Source', 'Attribution and use']),
].join('\n');

// With packages missing the lists would be incomplete; keep the existing notices.
if (missing) {
  console.error(`notices: ${missing} packages are not installed; run npm install first. Notices left unchanged.`);
  process.exit(1);
}

fs.writeFileSync(path.join(root, 'THIRD_PARTY_NOTICES.md'), md.trimEnd() + '\n');
fs.mkdirSync(path.join(root, 'web', 'public'), { recursive: true });
fs.writeFileSync(path.join(root, 'web', 'public', 'third-party-notices.json'), JSON.stringify({ browser, server }));
console.log(`notices: ${browser.length} browser and ${server.length} server components`);

/**
 * worker-bundle.mjs — builds legends/worker/dist/wave-worker.bundle.js and checks that it is current.
 *
 * The bundle is a single-file build of wave-worker.js and everything it imports, for pasting into
 * the Cloudflare dashboard's Worker editor. Workers Builds and `wrangler deploy` bundle
 * wave-worker.js themselves and never read it. It is never edited by hand: the same sources, the
 * same esbuild version and the options below always give the same bytes.
 *
 *   node legends/tools/worker-bundle.mjs           rebuild it (`npm run build:worker`)
 *   node legends/tools/worker-bundle.mjs --check   exit 1 if it is out of date (`npm run check`)
 *
 * The header records the source files and a SHA-256 of their contents, so --check needs only Node:
 * it fails when a recorded source changed or when the Worker now imports a file the bundle lacks.
 * When esbuild is available it also rebuilds in memory and compares the two byte for byte.
 * esbuild is found in ./node_modules, TOOLS_DIR/node_modules or NODE_PATH (the repository installs
 * no dependencies for it); the version that built the bundle is recorded in its header.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ENTRY = 'wave-worker.js';
const OUT = path.join(ROOT, 'legends/worker/dist/wave-worker.bundle.js');
const OPTIONS = { bundle: true, format: 'esm', platform: 'neutral', logLevel: 'warning' };

function loadEsbuild() {
  const req = createRequire(path.join(ROOT, 'package.json'));
  // Plain resolution covers ./node_modules and NODE_PATH; `paths` adds TOOLS_DIR.
  for (const opts of [undefined, { paths: [ROOT, process.env.TOOLS_DIR].filter(Boolean) }]) {
    try { return req(req.resolve('esbuild', opts)); } catch {}
  }
  return null;
}

/** Local files the Worker imports (static and literal dynamic imports), entry first. */
function importGraph(entry) {
  const seen = new Set(), order = [];
  const walk = rel => {
    if (seen.has(rel)) return;
    seen.add(rel); order.push(rel);
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const re = /(?:^|\n)\s*(?:import|export)\s+(?:[^'"`;]*?\sfrom\s+)?['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;
    for (const m of src.matchAll(re)) {
      const spec = m[1] || m[2];
      if (!spec.startsWith('.')) continue;
      walk(path.relative(ROOT, path.resolve(path.dirname(path.join(ROOT, rel)), spec)).split(path.sep).join('/'));
    }
  };
  walk(entry);
  return order;
}

const hashOf = files => {
  const h = crypto.createHash('sha256');
  for (const f of files) h.update(f + '\0').update(fs.readFileSync(path.join(ROOT, f))).update('\0');
  return h.digest('hex');
};

const header = (files, version, hash) => [
  `// GENERATED single-file build of ${files.join(' + ')}.`,
  '// For pasting into the Cloudflare dashboard editor. Do not edit by hand: rebuild with `npm run build:worker`.',
  `// esbuild ${version} · sources sha256 ${hash}`,
  '',
  '',
].join('\n');

async function build(esbuild) {
  const res = await esbuild.build({ ...OPTIONS, entryPoints: [ENTRY], absWorkingDir: ROOT, write: false, metafile: true, outfile: 'bundle.js' });
  // esbuild lists the inputs in the order it read them; keep the entry first, as in the bundle.
  const files = Object.keys(res.metafile.inputs);
  files.sort((a, b) => (a === ENTRY ? -1 : b === ENTRY ? 1 : 0));
  return header(files, esbuild.version, hashOf(files)) + res.outputFiles[0].text;
}

function parseHeader(text) {
  const files = text.match(/^\/\/ GENERATED single-file build of (.+)\.\n/)?.[1]?.split(' + ');
  const meta = text.match(/^\/\/ esbuild (\S+) · sources sha256 ([0-9a-f]{64})$/m);
  return files && meta ? { files, version: meta[1], hash: meta[2] } : null;
}

const esbuild = loadEsbuild();
if (process.argv.includes('--check')) {
  const current = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  const h = parseHeader(current);
  const problems = [];
  if (!h) problems.push('its header has no source list and hash (built before this tool): rebuild it');
  else {
    const missing = h.files.filter(f => !fs.existsSync(path.join(ROOT, f)));
    if (missing.length) problems.push(`recorded sources no longer exist: ${missing.join(', ')}`);
    else if (hashOf(h.files) !== h.hash) problems.push('a source file changed after the bundle was built');
    const added = importGraph(ENTRY).filter(f => !h.files.includes(f));
    if (added.length) problems.push(`the Worker now imports files the bundle lacks: ${added.join(', ')}`);
  }
  let exact = 'esbuild not found: byte-for-byte rebuild skipped';
  if (!problems.length && esbuild) {
    if (esbuild.version !== h.version) exact = `esbuild ${esbuild.version} differs from the ${h.version} that built it: byte-for-byte rebuild skipped`;
    else if ((await build(esbuild)) !== current) problems.push(`a fresh build with esbuild ${esbuild.version} differs from the file`);
    else exact = `a fresh build with esbuild ${esbuild.version} is identical`;
  }
  if (problems.length) {
    console.error(`legends/worker/dist/wave-worker.bundle.js is out of date:\n  - ${problems.join('\n  - ')}\nRebuild with: npm run build:worker`);
    process.exit(1);
  }
  console.log(`legends/worker/dist/wave-worker.bundle.js is up to date (${h.files.length} sources; ${exact})`);
} else {
  if (!esbuild) {
    console.error('esbuild not found. Install it next to the repository (npm i --no-save esbuild) or set TOOLS_DIR to a folder whose node_modules has it.');
    process.exit(2);
  }
  const text = await build(esbuild);
  const before = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : null;
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, text);
  console.log(`legends/worker/dist/wave-worker.bundle.js ${before === text ? 'unchanged' : 'written'} (esbuild ${esbuild.version}, ${(text.length / 1024).toFixed(0)} KiB)`);
}

/**
 * version.mjs — one version for the app and its service worker.
 *
 * snw-config.js's SHADOW_WAVE_VERSION is the version. sw.js can't import it (a classic service
 * worker can't load an ES module), so sw.js carries a copy: CACHE_VERSION = 'snw-v' + version.
 * Changing CACHE_VERSION is what makes installed devices drop their old caches, so every release
 * that changes a file outside legends/ (those are served cache-first) needs a new version.
 *
 *   node legends/tools/version.mjs                  print both values
 *   node legends/tools/version.mjs --set 2026.12.24-name   write the version into both files
 *   node legends/tools/version.mjs --check          exit 1 unless they match (`npm run check` runs it)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CONFIG = path.join(ROOT, 'snw-config.js'), SW = path.join(ROOT, 'sw.js');
const APP_RE = /export const SHADOW_WAVE_VERSION = '([^']*)';/;
const SW_RE = /const CACHE_VERSION = '([^']*)';/;
const FORMAT = /^\d{4}\.\d{2}\.\d{2}-[a-z0-9][a-z0-9-]{0,40}$/;

const read = () => {
  const config = fs.readFileSync(CONFIG, 'utf8'), sw = fs.readFileSync(SW, 'utf8');
  const app = config.match(APP_RE)?.[1], cache = sw.match(SW_RE)?.[1];
  if (app == null) throw new Error('snw-config.js: SHADOW_WAVE_VERSION not found');
  if (cache == null) throw new Error('sw.js: CACHE_VERSION not found');
  return { config, sw, app, cache };
};

const args = process.argv.slice(2);
const { config, sw, app, cache } = read();
if (args[0] === '--set') {
  const v = args[1] || '';
  if (!FORMAT.test(v)) { console.error(`version must look like 2026.12.24-short-name (got "${v}")`); process.exit(2); }
  fs.writeFileSync(CONFIG, config.replace(APP_RE, `export const SHADOW_WAVE_VERSION = '${v}';`));
  fs.writeFileSync(SW, sw.replace(SW_RE, `const CACHE_VERSION = 'snw-v${v}';`));
  console.log(`version ${v}: snw-config.js SHADOW_WAVE_VERSION, sw.js CACHE_VERSION snw-v${v}`);
} else if (args[0] === '--check') {
  if (cache !== `snw-v${app}`) {
    console.error(`version mismatch: snw-config.js SHADOW_WAVE_VERSION '${app}' but sw.js CACHE_VERSION '${cache}' (expected 'snw-v${app}').`);
    console.error('Fix with: node legends/tools/version.mjs --set <version>');
    process.exit(1);
  }
  if (!FORMAT.test(app)) { console.error(`version '${app}' does not look like 2026.12.24-short-name`); process.exit(1); }
  console.log(`version ${app} (sw.js ${cache}): in step`);
} else {
  console.log(`snw-config.js SHADOW_WAVE_VERSION: ${app}\nsw.js CACHE_VERSION:             ${cache}\n${cache === `snw-v${app}` ? 'in step' : 'MISMATCH'}`);
}

/**
 * syntax-check.mjs — static checks that need nothing but Node (`npm run check` runs them):
 *   - every tracked .js / .mjs / .cjs file and every inline <script> in the .html pages parses
 *     (ES modules as modules, everything else as classic scripts; nothing is executed)
 *   - every relative import in an ES module points at a file that exists
 *   - every .json file parses (.jsonc and the Realtime Database rules may contain comments)
 *   - every file sw.js pre-caches and every icon manifest.json lists exists
 * Run with: node --no-warnings --experimental-vm-modules legends/tests/syntax-check.mjs
 * (`node --check` is not enough: it accepts syntax errors in ES modules that end in .js here.)
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
let fails = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fails++; };

let files;
try { files = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' }).trim().split('\n'); }
catch {
  files = [];
  const walk = d => { for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) {
    const rel = d ? `${d}/${e.name}` : e.name;
    if (['node_modules', '.git', 'output', '_archive'].includes(e.name)) continue;
    e.isDirectory() ? walk(rel) : files.push(rel);
  } };
  walk('');
}
files = files.filter(f => f && fs.existsSync(path.join(ROOT, f)));
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

const isModuleSource = src => /(?:^|\n)\s*(?:import\s*[\w{*'"]|export\s+(?:const|let|var|function|class|async|default|\{|\*))/.test(src);
function parse(src, asModule, label) {
  try {
    if (asModule) new vm.SourceTextModule(src, { identifier: label });
    else new vm.Script(src, { filename: label });
    return null;
  } catch (e) { return e.message; }
}

/** Relative and root-absolute static imports, and literal dynamic imports, of one ES module. */
function importsOf(src) {
  const out = [];
  const re = /(?:^|\n)\s*(?:import|export)\s+(?:[^'"`;]*?\sfrom\s+)?['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const m of src.matchAll(re)) { const s = m[1] || m[2]; if (/^(\.{1,2}\/|\/)/.test(s)) out.push(s); }
  return out;
}

// ── JavaScript files ─────────────────────────────────────────────────────────
const syntaxErrors = [], badImports = [];
let jsCount = 0, inlineCount = 0;
for (const f of files.filter(f => /\.(js|mjs|cjs)$/.test(f))) {
  const src = read(f);
  const asModule = f.endsWith('.mjs') || (f.endsWith('.js') && isModuleSource(src));
  // CommonJS files run inside a function: top-level return is allowed there.
  const err = parse(f.endsWith('.cjs') ? `(function(){${src}\n})` : src.replace(/^#!.*/, ''), asModule, f);
  jsCount++;
  if (err) syntaxErrors.push(`${f}: ${err}`);
  if (asModule) for (const s of importsOf(src)) {
    const target = s.startsWith('/') ? path.join(ROOT, s) : path.resolve(path.dirname(path.join(ROOT, f)), s);
    if (!fs.existsSync(target.split(/[?#]/)[0])) badImports.push(`${f}: import '${s}' does not exist`);
  }
}

// ── Inline scripts in HTML pages ─────────────────────────────────────────────
for (const f of files.filter(f => f.endsWith('.html'))) {
  const html = read(f);
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = m[1], body = m[2];
    if (/\bsrc\s*=/.test(attrs) || !body.trim()) continue;
    const type = (attrs.match(/\btype\s*=\s*["']?([^"'\s>]+)/i)?.[1] || '').toLowerCase();
    if (type && !['module', 'text/javascript', 'application/javascript'].includes(type)) continue;
    const line = html.slice(0, m.index).split('\n').length;
    inlineCount++;
    const err = parse(body, type === 'module', `${f}:${line}`);
    if (err) syntaxErrors.push(`${f} (inline script at line ${line}): ${err}`);
    if (type === 'module') for (const s of importsOf(body)) {
      const target = s.startsWith('/') ? path.join(ROOT, s) : path.resolve(path.dirname(path.join(ROOT, f)), s);
      if (!fs.existsSync(target.split(/[?#]/)[0])) badImports.push(`${f}:${line}: import '${s}' does not exist`);
    }
  }
}
ok(!syntaxErrors.length, `JavaScript parses: ${jsCount} files and ${inlineCount} inline scripts${syntaxErrors.length ? '\n    ' + syntaxErrors.join('\n    ') : ''}`);
ok(!badImports.length, `relative imports resolve${badImports.length ? '\n    ' + badImports.join('\n    ') : ''}`);

// ── JSON ─────────────────────────────────────────────────────────────────────
/** Removes // and /* *\/ comments outside strings (for .jsonc and the RTDB rules file). */
function stripComments(s) {
  let out = '', i = 0, str = false;
  while (i < s.length) {
    const c = s[i], n = s[i + 1];
    if (str) { out += c; if (c === '\\') { out += n ?? ''; i += 2; continue; } if (c === '"') str = false; i++; continue; }
    if (c === '"') { str = true; out += c; i++; continue; }
    if (c === '/' && n === '/') { while (i < s.length && s[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') { i += 2; while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i++; i += 2; continue; }
    out += c; i++;
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}
const jsonErrors = [];
const jsonFiles = files.filter(f => /\.(json|jsonc)$/.test(f));
for (const f of jsonFiles) {
  try { const s = read(f); JSON.parse(f.endsWith('.jsonc') || f === 'database-wave.rules.json' ? stripComments(s) : s); }
  catch (e) { jsonErrors.push(`${f}: ${e.message}`); }
}
ok(!jsonErrors.length, `JSON parses: ${jsonFiles.length} files${jsonErrors.length ? '\n    ' + jsonErrors.join('\n    ') : ''}`);

// ── Files the service worker and the manifest name ───────────────────────────
const sw = read('sw.js');
const listed = name => [...(sw.match(new RegExp(`const ${name} = \\[([\\s\\S]*?)\\];`))?.[1] || '').matchAll(/'([^']+)'/g)].map(m => m[1]);
const precache = [...listed('SHELL_FILES'), ...listed('LEGENDS_FILES')];
const missing = precache.filter(f => !fs.existsSync(path.join(ROOT, f)));
ok(precache.length > 0 && !missing.length, `sw.js pre-caches ${precache.length} files that all exist${missing.length ? ': missing ' + missing.join(', ') : ''}`);
const manifest = JSON.parse(read('manifest.json'));
const icons = (manifest.icons || []).map(i => i.src.split('?')[0].replace(/^\//, ''));
const missingIcons = icons.filter(f => !fs.existsSync(path.join(ROOT, f)));
ok(icons.length > 0 && !missingIcons.length, `manifest.json lists ${icons.length} icons that all exist${missingIcons.length ? ': missing ' + missingIcons.join(', ') : ''}`);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);

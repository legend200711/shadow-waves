/**
 * run.mjs — runs the LEGENDS test suites and reports each one as PASSED, FAILED or BLOCKED.
 *
 *   node legends/tests/run.mjs [group...] [--start] [--only=name,name] [--list]
 *
 * Groups (default: quick):
 *   static   syntax, imports, JSON, version, pre-cache and Worker bundle checks (Node only)
 *   unit     suites with no servers: verify-id-token, net-quality, web-push and cloud-video-keys (Node), webm-engine, sw-update and legacy-xss (Chromium)
 *   rules    Firestore and Realtime Database rules, against the Firebase emulators
 *   api      the Worker's API, against the emulators and the local Worker
 *   e2e      the app in Chromium, against the emulators, the local Worker and a static server
 *   worker   the bundled Worker under workerd, with production token checks
 *   quick = static unit · integration = rules api worker · all = every group
 *
 * --start  starts the servers the chosen suites need when they aren't already running (the Firebase
 *          emulators from firebase.test.json, legends/tests/worker-dev.mjs on :8787, a static server
 *          on :5173) and stops what it started at the end. Without it, a suite whose servers are
 *          down is BLOCKED.
 * --only   runs just the named suites (file names, with or without the extension).
 * --list   shows every suite, its group and what it needs, and runs nothing.
 *
 * A suite whose tools are missing (Playwright with Chromium, the firebase@12.18.0 npm package,
 * esbuild, workerd, ffmpeg, dbus-daemon and python3-dbus for real notifications, Java and the
 * Firebase CLI for the emulators) is BLOCKED: it is never counted as passed. Tools are looked up in
 * ./node_modules, TOOLS_DIR/node_modules and NODE_PATH; the repository installs no test
 * dependencies itself. Everything runs locally: the emulators and the local Worker, never production.
 *
 * Logs: legends/tests/output/logs/<suite>.log. Exit code: 0 all passed, 1 a suite failed,
 * 2 nothing failed but a suite was blocked.
 */
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TESTS = path.join(ROOT, 'legends/tests');
const LOGS = path.join(TESTS, 'output/logs');
const NODE = process.execPath;
const TOOLS_DIR = process.env.TOOLS_DIR || '';
const SUITE_TIMEOUT = Number(process.env.SUITE_TIMEOUT_MS || 20 * 60 * 1000);

// ── Arguments ────────────────────────────────────────────────────────────────
const GROUPS = ['static', 'unit', 'rules', 'api', 'e2e', 'worker'];
const ALIAS = { quick: ['static', 'unit'], integration: ['rules', 'api', 'worker'], all: GROUPS };
const argv = process.argv.slice(2);
const flag = f => argv.includes(f);
const only = (argv.find(a => a.startsWith('--only='))?.slice(7) || '').split(',').filter(Boolean).map(s => s.replace(/\.(c|m)?js$/, ''));
let wanted = argv.filter(a => !a.startsWith('--'));
if (!wanted.length) wanted = only.length ? ['all'] : ['quick'];
const unknown = wanted.filter(g => !GROUPS.includes(g) && !ALIAS[g]);
if (unknown.length) { console.error(`unknown group: ${unknown.join(', ')} (groups: ${GROUPS.join(', ')}, quick, integration, all)`); process.exit(2); }
const groups = [...new Set(wanted.flatMap(g => ALIAS[g] || [g]))];

// ── Suites ───────────────────────────────────────────────────────────────────
// Files in legends/tests that are not suites: shared helpers, dev scripts, this runner.
const HELPERS = new Set(['harness.cjs', 'fake-realtime.cjs', 'stage-check.cjs', 'live-mods-kit.cjs', 'push-kit.cjs', 'push-browser.cjs', 'smoke-auth.cjs', 'worker-dev.mjs', 'r2-memory.mjs', 'run.mjs', 'syntax-check.mjs']);
const UNIT = new Set(['verify-id-token.cjs', 'net-quality.cjs', 'cloud-video-keys.cjs', 'web-push.cjs', 'webm-engine.cjs', 'sw-update.cjs', 'legacy-xss.cjs']);
const groupOf = f => UNIT.has(f) ? 'unit' : f === 'worker-prod-auth.cjs' ? 'worker' : f.startsWith('api-') ? 'api'
  : f.startsWith('e2e-') ? 'e2e' : f.endsWith('-rules.cjs') ? 'rules' : null;
const SERVERS_FOR = { unit: [], rules: ['emulators'], api: ['emulators', 'worker'], e2e: ['emulators', 'worker', 'static'], worker: ['emulators'] };

const suites = [
  { name: 'syntax-check', group: 'static', cmd: [NODE, '--no-warnings', '--experimental-vm-modules', 'legends/tests/syntax-check.mjs'], tools: [], servers: [] },
  { name: 'version', group: 'static', cmd: [NODE, 'legends/tools/version.mjs', '--check'], tools: [], servers: [] },
  { name: 'preload', group: 'static', cmd: [NODE, 'legends/tools/preload.mjs', '--check'], tools: [], servers: [] },
  { name: 'worker-bundle', group: 'static', cmd: [NODE, 'legends/tools/worker-bundle.mjs', '--check'], tools: [], servers: [] },
];
const unclassified = [];
for (const f of fs.readdirSync(TESTS).filter(f => /\.(cjs|mjs)$/.test(f) && !HELPERS.has(f)).sort()) {
  const group = groupOf(f);
  if (!group) { unclassified.push(f); continue; }
  const src = fs.readFileSync(path.join(TESTS, f), 'utf8');
  const tools = new Set();
  if (/require\(['"](playwright|\.\/harness\.cjs|\.\/stage-check\.cjs|\.\/live-mods-kit\.cjs)['"]\)/.test(src)) tools.add('playwright');
  if (/ffmpeg|ffprobe|stage-check\.cjs|live-mods-kit\.cjs/.test(src)) tools.add('ffmpeg');
  if (/push-browser\.cjs/.test(src)) tools.add('notification-centre');
  if (group === 'rules' || group === 'e2e') tools.add('firebase-sdk');
  if (group === 'worker') { tools.add('esbuild'); tools.add('workerd'); }
  suites.push({ name: f.replace(/\.(c|m)?js$/, ''), file: f, group, cmd: [NODE, `legends/tests/${f}`], tools: [...tools], servers: SERVERS_FOR[group] });
}

// ── Tools ────────────────────────────────────────────────────────────────────
const req = createRequire(path.join(ROOT, 'package.json'));
const resolvable = name => {
  for (const opts of [undefined, { paths: [ROOT, TOOLS_DIR].filter(Boolean) }]) { try { return req.resolve(name, opts); } catch {} }
  return null;
};
const runs = (cmd, args) => { try { return spawnSync(cmd, args, { stdio: 'ignore', timeout: 20000 }).status === 0; } catch { return false; } };
const firebaseDir = process.env.FIREBASE_DIR || (TOOLS_DIR && path.join(TOOLS_DIR, 'node_modules/firebase')) || path.join(ROOT, 'node_modules/firebase');
const binIn = name => [path.join(ROOT, 'node_modules/.bin', name), TOOLS_DIR && path.join(TOOLS_DIR, 'node_modules/.bin', name)].filter(Boolean).find(p => fs.existsSync(p))
  || (runs(name, ['--version']) ? name : null);

const TOOL_CHECKS = {
  playwright: () => {
    const p = resolvable('playwright');
    if (!p) return 'Playwright not found (npm i playwright, or put it in TOOLS_DIR or NODE_PATH)';
    try { const exe = req(p).chromium.executablePath(); if (!fs.existsSync(exe)) return `Chromium for Playwright not installed (${exe})`; } catch (e) { return `Playwright unusable: ${e.message}`; }
    return null;
  },
  'firebase-sdk': () => {
    try { const v = JSON.parse(fs.readFileSync(path.join(firebaseDir, 'package.json'), 'utf8')).version; return v === '12.18.0' ? null : `firebase npm package is ${v}, the app uses 12.18.0`; }
    catch { return 'firebase@12.18.0 npm package not found (set FIREBASE_DIR, or TOOLS_DIR with node_modules/firebase)'; }
  },
  esbuild: () => (fs.existsSync(path.join(ROOT, 'node_modules/esbuild')) || (TOOLS_DIR && fs.existsSync(path.join(TOOLS_DIR, 'node_modules/esbuild'))) ? null : 'esbuild not found in ./node_modules or TOOLS_DIR'),
  workerd: () => (process.env.WORKERD || (TOOLS_DIR && fs.existsSync(path.join(TOOLS_DIR, 'node_modules/workerd'))) ? null : 'workerd not found (npm i workerd in TOOLS_DIR, or set WORKERD)'),
  'notification-centre': () => (!runs('dbus-daemon', ['--version']) ? 'dbus-daemon not on PATH (legends/tests/push-browser.cjs shows notifications through it)'
    : ['python3', '/usr/bin/python3', 'python3.13', 'python3.12', 'python3.11'].some(p => runs(p, ['-c', 'import dbus.service; from gi.repository import GLib'])) ? null : 'no python3 with dbus and gi (Debian and Ubuntu: python3-dbus, python3-gi)'),
  ffmpeg: () => (runs('ffmpeg', ['-version']) && runs('ffprobe', ['-version']) ? null : 'ffmpeg / ffprobe not on PATH'),
};
const toolProblem = {};
const toolCheck = t => (t in toolProblem ? toolProblem[t] : (toolProblem[t] = TOOL_CHECKS[t]()));

// ── Servers ──────────────────────────────────────────────────────────────────
const SERVERS = {
  emulators: { ports: [9099, 8080, 9000, 9199], label: 'Firebase emulators (auth 9099, firestore 8080, database 9000, storage 9199)', wait: 150000 },
  worker: { ports: [8787], label: 'local Worker (legends/tests/worker-dev.mjs, :8787)', wait: 60000 },
  static: { ports: [5173], label: 'static server (:5173)', wait: 20000 },
};
const portOpen = port => new Promise(res => {
  const s = net.connect({ port, host: '127.0.0.1' });
  s.once('connect', () => { s.destroy(); res(true); });
  s.once('error', () => res(false));
  s.setTimeout(1500, () => { s.destroy(); res(false); });
});
const up = async name => (await Promise.all(SERVERS[name].ports.map(portOpen))).every(Boolean);
const started = [];
function startCommand(name) {
  if (name === 'emulators') {
    const fb = binIn('firebase');
    if (!fb) return { problem: 'Firebase CLI not found (npm i -g firebase-tools, or put firebase-tools in TOOLS_DIR)' };
    if (!runs('java', ['-version'])) return { problem: 'Java not found (the Firebase emulators need it)' };
    return { cmd: fb, args: ['emulators:start', '--project', 'shadow-nexus-wave', '--config', 'firebase.test.json'] };
  }
  if (name === 'worker') {
    const p = toolCheck('esbuild');
    return p ? { problem: `${p} (legends/tests/worker-dev.mjs needs it)` } : { cmd: NODE, args: ['legends/tests/worker-dev.mjs'] };
  }
  if (name === 'static') {
    const py = ['python3', 'python'].find(p => runs(p, ['--version']));
    return py ? { cmd: py, args: ['-m', 'http.server', '5173', '--bind', '127.0.0.1'] } : { problem: 'python3 not found (used for the static server on :5173)' };
  }
}
async function ensureServer(name) {
  if (await up(name)) return null;
  if (!flag('--start')) return `${SERVERS[name].label} not running (start it, or pass --start)`;
  const c = startCommand(name);
  if (c.problem) return c.problem;
  fs.mkdirSync(LOGS, { recursive: true });
  const log = fs.openSync(path.join(LOGS, `server-${name}.log`), 'w');
  const env = { ...process.env, PATH: [TOOLS_DIR && path.join(TOOLS_DIR, 'node_modules/.bin'), process.env.PATH].filter(Boolean).join(path.delimiter) };
  const child = spawn(c.cmd, c.args, { cwd: ROOT, env, detached: true, stdio: ['ignore', log, log] });
  started.push({ name, child });
  console.log(`starting ${SERVERS[name].label} …`);
  const t0 = Date.now();
  while (Date.now() - t0 < SERVERS[name].wait) {
    if (await up(name)) { console.log(`  up after ${((Date.now() - t0) / 1000).toFixed(0)} s`); return null; }
    if (child.exitCode !== null) break;
    await new Promise(r => setTimeout(r, 1000));
  }
  return `${SERVERS[name].label} did not start (see legends/tests/output/logs/server-${name}.log)`;
}
function stopServers() {
  for (const { child } of started.splice(0)) {
    try { process.kill(-child.pid, 'SIGTERM'); } catch {}
    setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, 5000).unref();
  }
}
process.on('SIGINT', () => { stopServers(); process.exit(130); });
process.on('SIGTERM', () => { stopServers(); process.exit(143); });

// ── List ─────────────────────────────────────────────────────────────────────
if (flag('--list')) {
  for (const g of GROUPS) {
    console.log(`\n${g}`);
    for (const s of suites.filter(s => s.group === g)) console.log(`  ${s.name.padEnd(26)} ${[...s.tools, ...s.servers].join(', ') || 'Node only'}`);
  }
  if (unclassified.length) console.log(`\nnot in any group: ${unclassified.join(', ')}`);
  process.exit(0);
}

// ── Run ──────────────────────────────────────────────────────────────────────
const fmt = ms => ms < 60000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60000)}m${String(Math.round(ms % 60000 / 1000)).padStart(2, '0')}s`;
function runSuite(s) {
  return new Promise(resolve => {
    fs.mkdirSync(LOGS, { recursive: true });
    const logFile = path.join(LOGS, `${s.name}.log`);
    const out = fs.createWriteStream(logFile);
    const nodePath = [process.env.NODE_PATH, TOOLS_DIR && path.join(TOOLS_DIR, 'node_modules')].filter(Boolean).join(path.delimiter);
    const env = { ...process.env, NODE_PATH: nodePath };
    if (TOOLS_DIR) env.TOOLS_DIR = TOOLS_DIR;
    if (!env.FIREBASE_DIR && fs.existsSync(firebaseDir)) env.FIREBASE_DIR = firebaseDir;
    const t0 = Date.now();
    const child = spawn(s.cmd[0], s.cmd.slice(1), { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    const take = d => { text += d; out.write(d); };
    child.stdout.on('data', take); child.stderr.on('data', take);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, SUITE_TIMEOUT);
    child.on('close', code => {
      clearTimeout(timer); out.end();
      // Suites print "PASS …" / "FAIL …" lines; webm-engine prints "  ✓ …" / "  ✗ …".
      const pass = (text.match(/^(PASS\b|\s*✓ )/gm) || []).length, fail = (text.match(/^(FAIL\b|\s*✗ )/gm) || []).length;
      const status = code === 0 && fail === 0 && !timedOut ? 'PASSED' : 'FAILED';
      const why = timedOut ? `timed out after ${fmt(SUITE_TIMEOUT)}` : code !== 0 ? `exit ${code}` : '';
      resolve({ status, pass, fail, ms: Date.now() - t0, why, tail: text.trim().split('\n').slice(-12).join('\n'), log: path.relative(ROOT, logFile) });
    });
  });
}

const chosen = suites.filter(s => groups.includes(s.group) && (!only.length || only.includes(s.name)));
if (!chosen.length) { console.error('no suite matches'); process.exit(2); }
console.log(`groups: ${groups.join(', ')}${only.length ? ` · only: ${only.join(', ')}` : ''} · ${chosen.length} suites\n`);
const results = [];
const serverProblem = {};
for (const s of chosen) {
  const blockers = s.tools.map(toolCheck).filter(Boolean);
  if (!blockers.length) for (const srv of s.servers) {
    if (!(srv in serverProblem)) serverProblem[srv] = await ensureServer(srv);
    if (serverProblem[srv]) blockers.push(serverProblem[srv]);
  }
  if (blockers.length) {
    results.push({ ...s, status: 'BLOCKED', why: [...new Set(blockers)].join('; ') });
    console.log(`BLOCKED  ${s.name.padEnd(26)} ${[...new Set(blockers)].join('; ')}`);
    continue;
  }
  // A server can stop in the middle of a run (e.g. the emulators): don't blame the next suite on it.
  const down = [];
  for (const srv of s.servers) if (!(await up(srv))) down.push(SERVERS[srv].label);
  if (down.length) { results.push({ ...s, status: 'BLOCKED', why: `stopped responding: ${down.join(', ')}` }); console.log(`BLOCKED  ${s.name.padEnd(26)} stopped responding: ${down.join(', ')}`); continue; }
  const r = await runSuite(s);
  results.push({ ...s, ...r });
  console.log(`${r.status.padEnd(8)} ${s.name.padEnd(26)} ${String(r.pass).padStart(4)} passed ${r.fail ? `${r.fail} failed ` : ''}${fmt(r.ms).padStart(7)}${r.why ? `  (${r.why})` : ''}`);
  if (r.status === 'FAILED') console.log(r.tail.replace(/^/gm, '           | ') + `\n           full log: ${r.log}`);
}
stopServers();

const count = st => results.filter(r => r.status === st);
const checks = results.reduce((n, r) => n + (r.pass || 0), 0);
console.log(`\n${'─'.repeat(72)}`);
console.log(`PASSED  ${count('PASSED').length}   (${checks} checks)`);
console.log(`FAILED  ${count('FAILED').length}${count('FAILED').length ? '   ' + count('FAILED').map(r => r.name).join(', ') : ''}`);
console.log(`BLOCKED ${count('BLOCKED').length}${count('BLOCKED').length ? '   ' + count('BLOCKED').map(r => r.name).join(', ') : ''}`);
const notRun = GROUPS.filter(g => !groups.includes(g));
if (notRun.length) console.log(`NOT RUN groups: ${notRun.join(', ')}`);
if (unclassified.length) console.log(`not in any group (not run): ${unclassified.join(', ')}`);
fs.mkdirSync(LOGS, { recursive: true });
fs.writeFileSync(path.join(TESTS, 'output/last-run.json'), JSON.stringify({ at: new Date().toISOString(), groups, results: results.map(({ name, group, status, pass, fail, ms, why }) => ({ name, group, status, pass, fail, ms, why })) }, null, 2));
process.exit(count('FAILED').length ? 1 : count('BLOCKED').length ? 2 : 0);

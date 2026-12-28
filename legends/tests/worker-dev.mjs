/**
 * worker-dev.mjs — run wave-worker.js locally under Node for emulator testing.
 *   node legends/tests/worker-dev.mjs   (port 8787)
 * Uses the Firestore emulator (LEGENDS_EMULATOR=1) and an in-memory R2 bucket (r2-memory.mjs).
 * Replay/clip uploads use MEDIA_PART_SIZE-byte parts (default 256 KiB, so a short test live
 * spans many parts); the bucket enforces that size as R2 enforces its 5 MiB minimum.
 * GET /__test/r2 lists the bucket (objects and unfinished uploads), for tests.
 * POST /__test/fresh-isolate loads the Worker again, as a new isolate: nothing kept in memory
 * (rate-limit counters, key caches) carries over from the last test suite. resetEmulators() calls it.
 * It also takes the two Cloudflare video keys away again; POST /__test/realtime?on=1 adds them.
 * ?pause=100: a message to a phone waits this long to see whether it is read (500 ms otherwise).
 * GET /__test/after waits until everything the Worker does after its answers (waitUntil) is finished,
 * then returns what it logged about notifications and how many requests it made for each call, all
 * told: on Cloudflare's free plan a Worker may make 50.
 * Testing only — never used in production.
 */
import http from 'node:http';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createMemoryBucket } from './r2-memory.mjs';

// esbuild comes from TOOLS_DIR (the test tooling folder) when it isn't installed in the repo.
const { build } = await import(process.env.TOOLS_DIR ? pathToFileURL(path.join(process.env.TOOLS_DIR, 'node_modules/esbuild/lib/main.js')).href : 'esbuild');
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lgw-')), 'worker.mjs');
await build({ entryPoints: [path.join(repo, 'wave-worker.js')], bundle: true, format: 'esm', platform: 'neutral', outfile: out, logLevel: 'warning' });
let worker = (await import(pathToFileURL(out).href)).default, isolates = 1;

const MEDIA_PART_SIZE = Number(process.env.MEDIA_PART_SIZE || 256 * 1024);
const BUCKET = createMemoryBucket({ minPartSize: MEDIA_PART_SIZE });

const env = {
  BUCKET,
  MEDIA_PART_SIZE: String(MEDIA_PART_SIZE),
  LEGENDS_EMULATOR: '1',
  GIFTING_OPEN_FOR_TESTS: process.env.GIFTING_CLOSED ? '' : '1',
  FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080',
  LIVEKIT_API_KEY: process.env.LIVEKIT_API_KEY || 'devkey',
  LIVEKIT_API_SECRET: process.env.LIVEKIT_API_SECRET || 'secret',
  LIVEKIT_URL: process.env.LIVEKIT_URL || 'ws://127.0.0.1:7880',
  PUSH_PAUSE_MS: '500',
};
const counting = new AsyncLocalStorage(), realFetch = globalThis.fetch, realLog = console.log;
globalThis.fetch = (...a) => { const c = counting.getStore(); if (c) c.n++; return realFetch(...a); };
let after = new Set(), calls = [], pushLog = [];
console.log = (...a) => { if (a[0] === '[push]') pushLog.push(a.slice(1).join(' ')); else realLog(...a); };
const port = Number(process.env.PORT || 8787);
http.createServer(async (req, res) => {
  if (req.url.startsWith('/__test/fresh-isolate') && req.method === 'POST') {
    env.REALTIME_APP_ID = env.REALTIME_APP_SECRET = '';
    env.PUSH_PAUSE_MS = new URLSearchParams(req.url.split('?')[1]).get('pause') || '500';
    worker = (await import(`${pathToFileURL(out).href}?isolate=${++isolates}`)).default;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, isolate: isolates }));
  }
  if (req.url.startsWith('/__test/realtime') && req.method === 'POST') { // live video through Cloudflare: add or remove its two keys (fake-realtime.cjs)
    const on = req.url.endsWith('on=1');
    Object.assign(env, { REALTIME_APP_ID: on ? 'test-app' : '', REALTIME_APP_SECRET: on ? 'test-app-secret' : '', REALTIME_API_BASE: 'http://127.0.0.1:8790/v1' });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ on }));
  }
  if (req.url === '/__test/timer' && req.method === 'POST') { // what wrangler.jsonc "triggers" does every five minutes
    const made = { n: 0 };
    await counting.run(made, () => worker.scheduled({ cron: '*/5 * * * *' }, env, { waitUntil() {} }));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ requests: made.n }));
  }
  if (req.url === '/__test/r2') {
    const objects = [...BUCKET.objects].map(([key, o]) => ({ key, size: o.bytes.length, type: o.httpMetadata.contentType || '', meta: o.customMetadata }));
    const uploads = [...BUCKET.uploads].map(([id, u]) => ({ id, key: u.key, parts: [...u.parts.keys()] }));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ objects, uploads }));
  }
  if (req.url === '/__test/after') {
    while (after.size) await Promise.allSettled([...after]);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ log: pushLog, requests: calls.map(c => ({ path: c.path, n: c.n })) }));
    pushLog = []; calls = [];
    return;
  }
  const chunks = []; for await (const c of req) chunks.push(c);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const request = new Request(`http://127.0.0.1:${port}${req.url}`, {
    method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body,
  });
  try {
    const made = { path: req.url, n: 0 };
    if (calls.push(made) > 2000) calls.shift();
    const waitUntil = p => { after.add(p); p.finally(() => after.delete(p)); };
    const r = await counting.run(made, () => worker.fetch(request, env, { waitUntil }));
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  } catch (e) { console.error(e); res.writeHead(500); res.end(String(e)); }
}).listen(port, '127.0.0.1', () => console.log(`[worker-dev] http://127.0.0.1:${port}`));

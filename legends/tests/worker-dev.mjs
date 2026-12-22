/**
 * worker-dev.mjs — run wave-worker.js locally under Node for emulator testing.
 *   node legends/tests/worker-dev.mjs   (port 8787)
 * Uses the Firestore emulator (LEGENDS_EMULATOR=1) and an in-memory R2 bucket (r2-memory.mjs).
 * Replay/clip uploads use MEDIA_PART_SIZE-byte parts (default 256 KiB, so a short test live
 * spans many parts); the bucket enforces that size as R2 enforces its 5 MiB minimum.
 * GET /__test/r2 lists the bucket (objects and unfinished uploads), for tests.
 * POST /__test/fresh-isolate loads the Worker again, as a new isolate: nothing kept in memory
 * (rate-limit counters, key caches) carries over from the last test suite. resetEmulators() calls it.
 * Testing only — never used in production.
 */
import http from 'node:http';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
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
  FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080',
  LIVEKIT_API_KEY: process.env.LIVEKIT_API_KEY || 'devkey',
  LIVEKIT_API_SECRET: process.env.LIVEKIT_API_SECRET || 'secret',
  LIVEKIT_URL: process.env.LIVEKIT_URL || 'ws://127.0.0.1:7880',
};
const port = Number(process.env.PORT || 8787);
http.createServer(async (req, res) => {
  if (req.url === '/__test/fresh-isolate' && req.method === 'POST') {
    worker = (await import(`${pathToFileURL(out).href}?isolate=${++isolates}`)).default;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, isolate: isolates }));
  }
  if (req.url === '/__test/r2') {
    const objects = [...BUCKET.objects].map(([key, o]) => ({ key, size: o.bytes.length, type: o.httpMetadata.contentType || '', meta: o.customMetadata }));
    const uploads = [...BUCKET.uploads].map(([id, u]) => ({ id, key: u.key, parts: [...u.parts.keys()] }));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ objects, uploads }));
  }
  const chunks = []; for await (const c of req) chunks.push(c);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const request = new Request(`http://127.0.0.1:${port}${req.url}`, {
    method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body,
  });
  try {
    const r = await worker.fetch(request, env, { waitUntil() {} });
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  } catch (e) { console.error(e); res.writeHead(500); res.end(String(e)); }
}).listen(port, '127.0.0.1', () => console.log(`[worker-dev] http://127.0.0.1:${port}`));

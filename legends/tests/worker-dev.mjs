/**
 * worker-dev.mjs — run wave-worker.js locally under Node for emulator testing.
 *   node legends/tests/worker-dev.mjs   (port 8787)
 * Uses the Firestore emulator (LEGENDS_EMULATOR=1) and a local `livekit-server --dev`.
 * Testing only — never used in production.
 */
import http from 'node:http';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';

// esbuild comes from TOOLS_DIR (the test tooling folder) when it isn't installed in the repo.
const { build } = await import(process.env.TOOLS_DIR ? pathToFileURL(path.join(process.env.TOOLS_DIR, 'node_modules/esbuild/lib/main.js')).href : 'esbuild');
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lgw-')), 'worker.mjs');
await build({ entryPoints: [path.join(repo, 'wave-worker.js')], bundle: true, format: 'esm', platform: 'neutral', outfile: out, logLevel: 'warning' });
const worker = (await import(pathToFileURL(out).href)).default;

// In-memory stand-in for the R2 binding (put/get/delete only — what the Legends paths use).
const objects = new Map();
const BUCKET = {
  async put(key, value, opts = {}) {
    const buf = value instanceof ArrayBuffer ? Buffer.from(value) : Buffer.from(await new Response(value).arrayBuffer());
    objects.set(key, { buf, httpMetadata: opts.httpMetadata || {}, customMetadata: opts.customMetadata || {} });
    return { key, size: buf.length };
  },
  async get(key) {
    const o = objects.get(key); if (!o) return null;
    return { body: new Blob([o.buf]).stream(), size: o.buf.length, httpMetadata: o.httpMetadata, customMetadata: o.customMetadata, httpEtag: `"${o.buf.length}"` };
  },
  async delete(key) { objects.delete(key); },
};

const env = {
  BUCKET,
  LEGENDS_EMULATOR: '1',
  FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080',
  LIVEKIT_API_KEY: process.env.LIVEKIT_API_KEY || 'devkey',
  LIVEKIT_API_SECRET: process.env.LIVEKIT_API_SECRET || 'secret',
  LIVEKIT_URL: process.env.LIVEKIT_URL || 'ws://127.0.0.1:7880',
};
const port = Number(process.env.PORT || 8787);
http.createServer(async (req, res) => {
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

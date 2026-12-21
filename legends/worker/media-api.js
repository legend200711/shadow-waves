/**
 * media-api.js — live replays and clips: R2 uploads, signed playback links, protected serving.
 * Mounted through legends-api.js (which hands in its helpers), so this module imports nothing.
 *
 *   POST /legends/media/start    { idToken, kind: 'replay'|'clip', id, mime } → { key, uploadId, partSize }
 *   POST /legends/media/part?key=…&uploadId=…&part=N  (Authorization: Bearer <idToken>, body = the part bytes)
 *                                → { partNumber, etag }
 *   POST /legends/media/complete { idToken, key, uploadId, parts: [{ partNumber, etag }] } → { ok, size }
 *   POST /legends/media/abort    { idToken, key, uploadId } → { ok }
 *   POST /legends/media/url      { idToken, id } → { url, exp }    signed link to the video of videos/{id}
 *   POST /legends/media/delete   { idToken, id } → { ok }          deletes the video file and videos/{id}
 *
 * Files: legends/replays/{uid}/{videoId}.webm|mp4 and legends/clips/{uid}/{videoId}.webm|mp4.
 * wave-worker.js serves them (with byte ranges, for seeking) only when checkMediaAccess() allows it:
 *   • the link carries a valid signature (?exp=&sig=) from /legends/media/url, which reads
 *     videos/{id} with the caller's own ID token, so the Firestore rules decide who gets one
 *     (the creator, moderators, the host of a clip, anyone for a published public video); or
 *   • videos/{id} is published and public right now (read without credentials, as any visitor
 *     would; an answer is remembered for a few seconds, so a burst of range requests costs one read).
 * Making a replay private, or deleting it, therefore closes it to everyone else: plain links stop
 * within seconds, and signed links (only ever given to people the rules let watch it) stop at their
 * expiry, at most 2 hours later; the app then asks for a new one, which the rules refuse.
 *
 * Upload parts: every part but the last must be exactly `partSize` bytes (R2 needs equal parts,
 * at least 5 MiB). Signing key: MEDIA_URL_SECRET if set, otherwise one derived from
 * WAVE_SA_PRIVATE_KEY (already set for gifts). Without either, private videos can't be watched
 * (the link endpoint answers 503 signing_unavailable) and public ones still play.
 */

const KIND_FOLDER = { replay: 'replays', clip: 'clips' };
const MEDIA_TYPES = { 'video/webm': 'webm', 'video/mp4': 'mp4' };
const PART_SIZE = 8 * 1024 * 1024;
const MAX_PART = 16 * 1024 * 1024;
const LINK_TTL = 2 * 3600;
const PUBLIC_YES_MS = 5000, PUBLIC_NO_MS = 3000; // how long a public check is remembered
const ID_RE = /^[A-Za-z0-9_-]{1,160}$/;
/** legends/{replays|clips}/{uid}/{videoId}.{ext} */
const MEDIA_KEY_RE = /^legends\/(replays|clips)\/([A-Za-z0-9_-]{1,128})\/([A-Za-z0-9_-]{1,160})\.(webm|mp4)$/;

/** True for keys whose serving goes through checkMediaAccess. */
export const isProtectedMediaKey = key => key.startsWith('legends/replays/') || key.startsWith('legends/clips/');
export const parseMediaKey = key => {
  const m = MEDIA_KEY_RE.exec(key);
  return m ? { folder: m[1], uid: m[2], id: m[3], ext: m[4] } : null;
};
const partSizeOf = (env, h) => (h.isEmu(env) && Number(env.MEDIA_PART_SIZE) > 0 ? Number(env.MEDIA_PART_SIZE) : PART_SIZE);

/* ═══════════════ Signed links ═══════════════ */
let signing = null; // { source, key }
async function signingKey(env, h) {
  const source = h.isEmu(env) ? 'emulator-only-test-secret'
    : env.MEDIA_URL_SECRET ? `secret:${env.MEDIA_URL_SECRET}`
    : env.WAVE_SA_PRIVATE_KEY ? `derived:${env.WAVE_SA_PRIVATE_KEY}` : null;
  if (!source) return null;
  if (signing?.source === source) return signing.key;
  const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`legends-media-link-v1\n${source}`));
  const key = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  signing = { source, key };
  return key;
}
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), ch => ch.charCodeAt(0));
const linkInput = (key, exp) => new TextEncoder().encode(`${key}\n${exp}`);

async function signLink(env, h, key, exp) {
  const k = await signingKey(env, h);
  return k ? b64u(await crypto.subtle.sign('HMAC', k, linkInput(key, exp))) : null;
}
async function linkValid(env, h, key, exp, sig) {
  if (!sig || !/^[A-Za-z0-9_-]{20,100}$/.test(sig) || !(exp > Date.now() / 1000) || exp > Date.now() / 1000 + LINK_TTL + 60) return false;
  const k = await signingKey(env, h);
  if (!k) return false;
  try { return await crypto.subtle.verify('HMAC', k, fromB64u(sig), linkInput(key, exp)); } catch { return false; }
}

/* ═══════════════ Public check ═══════════════ */
const publicCache = new Map(); // key → { ok, until }
async function isPublicNow(env, c, h, key) {
  const p = parseMediaKey(key);
  if (!p) return false;
  const hit = publicCache.get(key);
  if (hit && hit.until > Date.now()) return hit.ok;
  let ok = false;
  try {
    // No credentials: the Firestore rules let anyone read a published, public video.
    const r = await fetch(`${h.apiBase(env)}${h.dbRoot(env, c)}/videos/${p.id}`);
    if (r.ok) {
      const d = h.decFields((await r.json()).fields);
      ok = d.status === 'published' && d.visibility === 'public' && d.creatorId === p.uid && d.r2Key === key;
    }
  } catch (e) { console.warn('[legends/media] public check', e.message); }
  if (publicCache.size > 2000) publicCache.clear();
  publicCache.set(key, { ok, until: Date.now() + (ok ? PUBLIC_YES_MS : PUBLIC_NO_MS) });
  return ok;
}

/**
 * Serving check for legends/replays/… and legends/clips/… (called by wave-worker.js's GET route).
 * Returns null when the file may be served, or the refusal to send.
 */
export async function checkMediaAccess(request, env, key, c, h) {
  if (!parseMediaKey(key)) return h.json(c, 404, { error: 'not_found' });
  const q = new URL(request.url).searchParams;
  if (await linkValid(env, h, key, Number(q.get('exp')), q.get('sig'))) return null;
  if (await isPublicNow(env, c, h, key)) return null;
  return h.json(c, 403, { error: 'private', message: 'This video is private.' });
}

/* ═══════════════ Endpoints ═══════════════ */
const r2Error = (c, h, e) => h.json(c, 400, { error: 'upload_failed', message: String(e?.message || e).slice(0, 200) });

async function ownKey(env, c, h, key, idToken) {
  const claims = await h.verify(env, c, idToken);
  if (!claims) return { err: h.json(c, 401, { error: 'unauthorized' }) };
  const p = typeof key === 'string' ? parseMediaKey(key) : null;
  if (!p || p.uid !== claims.sub) return { err: h.json(c, 403, { error: 'forbidden', message: 'You can only upload your own videos.' }) };
  return { claims, p };
}
const validUploadId = id => typeof id === 'string' && id.length > 0 && id.length <= 1024 && !/[\s\u0000-\u001f]/.test(id);

async function start(request, env, c, h) {
  const b = await request.json().catch(() => ({}));
  const claims = await h.verify(env, c, b.idToken);
  if (!claims) return h.json(c, 401, { error: 'unauthorized' });
  const folder = KIND_FOLDER[b.kind];
  const type = String(b.mime || '').split(';')[0].trim().toLowerCase();
  if (!folder || !ID_RE.test(b.id || '') || !MEDIA_TYPES[type]) return h.json(c, 400, { error: 'bad_request' });
  const key = `legends/${folder}/${claims.sub}/${b.id}.${MEDIA_TYPES[type]}`;
  try {
    const up = await env.BUCKET.createMultipartUpload(key, {
      httpMetadata: { contentType: type },
      customMetadata: { uploaderUid: claims.sub, app: 'legends', kind: b.kind },
    });
    return h.json(c, 200, { key, uploadId: up.uploadId, partSize: partSizeOf(env, h) });
  } catch (e) { return r2Error(c, h, e); }
}

async function part(request, env, c, h) {
  const q = new URL(request.url).searchParams;
  const token = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const { err } = await ownKey(env, c, h, q.get('key'), token);
  if (err) return err;
  const n = Number(q.get('part')), uploadId = q.get('uploadId');
  if (!Number.isInteger(n) || n < 1 || n > 10000 || !validUploadId(uploadId)) return h.json(c, 400, { error: 'bad_request' });
  if (Number(request.headers.get('Content-Length') || 0) > MAX_PART) return h.json(c, 413, { error: 'too_large' });
  const body = await request.arrayBuffer();
  if (!body.byteLength || body.byteLength > MAX_PART) return h.json(c, body.byteLength ? 413 : 400, { error: body.byteLength ? 'too_large' : 'empty_part' });
  try {
    const r = await env.BUCKET.resumeMultipartUpload(q.get('key'), uploadId).uploadPart(n, body);
    return h.json(c, 200, { partNumber: r.partNumber, etag: r.etag });
  } catch (e) { return r2Error(c, h, e); }
}

async function complete(request, env, c, h) {
  const b = await request.json().catch(() => ({}));
  const { err } = await ownKey(env, c, h, b.key, b.idToken);
  if (err) return err;
  const parts = Array.isArray(b.parts) ? b.parts : [];
  const okParts = parts.length >= 1 && parts.length <= 10000 && parts.every(p => p && Number.isInteger(p.partNumber) && p.partNumber >= 1 && p.partNumber <= 10000 && typeof p.etag === 'string' && p.etag.length <= 200);
  if (!validUploadId(b.uploadId) || !okParts) return h.json(c, 400, { error: 'bad_request' });
  try {
    const obj = await env.BUCKET.resumeMultipartUpload(b.key, b.uploadId)
      .complete(parts.map(p => ({ partNumber: p.partNumber, etag: p.etag })).sort((x, y) => x.partNumber - y.partNumber));
    return h.json(c, 200, { ok: true, key: b.key, size: obj?.size ?? null });
  } catch (e) { return r2Error(c, h, e); }
}

async function abort(request, env, c, h) {
  const b = await request.json().catch(() => ({}));
  const { err } = await ownKey(env, c, h, b.key, b.idToken);
  if (err) return err;
  if (!validUploadId(b.uploadId)) return h.json(c, 400, { error: 'bad_request' });
  try { await env.BUCKET.resumeMultipartUpload(b.key, b.uploadId).abort(); } catch (e) { console.warn('[legends/media] abort', e.message); }
  return h.json(c, 200, { ok: true });
}

/** videos/{id} read with the caller's token: null when missing, 'denied' when the rules refuse. */
async function readVideo(env, c, h, id, idToken) {
  try { return await h.getAsUser(env, c, `videos/${id}`, idToken); }
  catch (e) { if (e.status === 403) return 'denied'; throw e; }
}

async function link(request, env, c, h) {
  const b = await request.json().catch(() => ({}));
  if (!await h.verify(env, c, b.idToken)) return h.json(c, 401, { error: 'unauthorized' });
  if (!ID_RE.test(b.id || '')) return h.json(c, 400, { error: 'bad_request' });
  const v = await readVideo(env, c, h, b.id, b.idToken);
  if (v === 'denied') return h.json(c, 403, { error: 'private', message: 'This video is private.' });
  const p = v && typeof v.r2Key === 'string' ? parseMediaKey(v.r2Key) : null;
  if (!p || p.id !== b.id || p.uid !== v.creatorId) return h.json(c, 404, { error: 'not_found' });
  const exp = Math.floor(Date.now() / 1000) + LINK_TTL;
  const sig = await signLink(env, h, v.r2Key, exp);
  if (!sig) return h.json(c, 503, { error: 'signing_unavailable', message: 'Private videos need MEDIA_URL_SECRET or WAVE_SA_PRIVATE_KEY on the Worker.' });
  return h.json(c, 200, { url: `${new URL(request.url).origin}/${v.r2Key}?exp=${exp}&sig=${sig}`, exp });
}

async function remove(request, env, c, h) {
  const b = await request.json().catch(() => ({}));
  const claims = await h.verify(env, c, b.idToken);
  if (!claims) return h.json(c, 401, { error: 'unauthorized' });
  if (!ID_RE.test(b.id || '')) return h.json(c, 400, { error: 'bad_request' });
  const v = await readVideo(env, c, h, b.id, b.idToken);
  if (v === 'denied') return h.json(c, 403, { error: 'forbidden' });
  if (!v) return h.json(c, 404, { error: 'not_found' });
  const uid = claims.sub;
  const mayDelete = v.creatorId === uid || (v.kind === 'clip' && v.clip?.hostId === uid);
  if (!mayDelete) return h.json(c, 403, { error: 'forbidden', message: 'Only the creator (or, for a clip, the host of the live) can delete this.' });
  const p = typeof v.r2Key === 'string' ? parseMediaKey(v.r2Key) : null;
  if (p && p.uid === v.creatorId && p.id === b.id) {
    if (v.replay?.upload?.id) {
      try { await env.BUCKET.resumeMultipartUpload(v.r2Key, v.replay.upload.id).abort(); } catch { /* finished or gone */ }
    }
    await env.BUCKET.delete(v.r2Key);
    publicCache.delete(v.r2Key);
  }
  // The document, with the caller's own token: the rules decide again.
  try { await h.fs(env, c, 'DELETE', `${h.dbRoot(env, c)}/videos/${b.id}`, null, b.idToken); }
  catch (e) { return h.json(c, e.status === 403 ? 403 : 502, { error: 'delete_failed', message: 'The video file was removed but its post could not be deleted.' }); }
  return h.json(c, 200, { ok: true });
}

const ROUTES = { start, part, complete, abort, url: link, delete: remove };

/** /legends/media/* (POST). h = helpers from legends-api.js. Returns null for other paths. */
export async function handleMedia(request, env, c, h) {
  const m = /^\/legends\/media\/([a-z]+)$/.exec(new URL(request.url).pathname);
  if (!m) return null;
  const route = ROUTES[m[1]];
  if (!route) return h.json(c, 404, { error: 'not_found' });
  if (!env.BUCKET) return h.json(c, 503, { error: 'not_configured', message: 'R2 bucket binding BUCKET is missing on the Worker.' });
  return route(request, env, c, h);
}

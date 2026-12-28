/**
 * rtc-api.js — live video through Cloudflare Realtime (SFU). Mounted by legends-api.js.
 *
 *   POST /legends/rtc/send   { idToken, host, sdp, tracks: [{ kind, mid }] } → { session, sdp }        a phone on stage sends its camera
 *   POST /legends/rtc/watch  { idToken, host, from, lite }                   → { session, key, sdp }   a phone asks for that camera
 *   POST /legends/rtc/answer { idToken, session, key, sdp }                  → { ok }                  …and completes the connection
 *   POST /legends/rtc/drop   { idToken, host, uids }                         → { closed }              the host's phone: these were removed
 *
 * The App Secret never leaves the Worker, so nothing can be sent or watched without passing here:
 *   • send: only the host of a running live, or a co-host seated in it, and only while the switch allows it
 *     (siteSettings/liveVideo: off | test (named hosts) | on). Anything else: the phone goes on phone to phone.
 *   • watch: only the camera of the host or a seated co-host; not for somebody blocked from the live; and only
 *     the first CLOUD_MAX_VIEWERS (saver mode: SAVER_MAX_VIEWERS) viewers by join time (legendsMesh presence): Cloudflare bills what it sends.
 *   • drop: the connections of somebody who was removed are cut at Cloudflare, whatever their own app does.
 *     rtcWatch/{host}_{uid} (server only, no rule opens it) remembers which ones they have.
 * Billing (Dec 2026): $0.05 per GB sent to viewers after 1,000 GB a month, shared with TURN. Sending in is free.
 * API: https://developers.cloudflare.com/realtime/sfu/api/
 */
import { isBlocked } from '../shared/live-mod.js';
import { CLOUD_MAX_VIEWERS, SAVER_MAX_VIEWERS, cloudMode, sendsCloud, queuePlace } from '../shared/live-video.js';

const API = 'https://rtc.live.cloudflare.com/v1';
const UID = /^[A-Za-z0-9_-]{1,128}$/, SESSION = /^[A-Za-z0-9_-]{8,128}$/, MID = /^[A-Za-z0-9]{1,8}$/;
const MAX_SDP = 60000, KEEP = 24;
const TRACK = { audio: 'mic', video: 'camera' };

/** The app "Legends" in the owner's Cloudflare account. Not a secret: it does nothing without REALTIME_APP_SECRET. */
const APP_ID = 'eae2493531afe2703e7efe19ce25e4fd';
/** A REALTIME_APP_ID on the Worker goes first, when it looks like one. */
export function realtimeApp(env) {
  const own = String(env.REALTIME_APP_ID || '').trim();
  return emulated(env) && own ? own : /^[0-9a-f]{32}$/i.test(own) ? own : APP_ID;
}
const secretOf = env => String(env.REALTIME_APP_SECRET || '').trim();
export const cloudVideoReady = env => !!secretOf(env);

/** For the health page: opens an empty connection at Cloudflare (free, it sends nothing) to see that the secret works. */
export async function cloudVideoCheck(env) {
  if (!cloudVideoReady(env)) return 'REALTIME_APP_SECRET not found';
  try { await newSession(env); return 'secret works'; }
  catch (e) {
    if (e.cloudflare === 404) throw new Error(`Cloudflare doesn't find the app ${realtimeApp(env).slice(0, 8)}… with this secret (404)`);
    throw new Error([401, 403].includes(e.cloudflare) ? `Cloudflare doesn't accept the secret (${e.cloudflare})` : `Cloudflare's video service didn't answer${e.cloudflare ? ` (${e.cloudflare})` : ''}`);
  }
}

const refuse = (status, code) => Object.assign(new Error(code), { refusal: status });

/* Per-isolate brake on one account asking over and over (a phone needs a few calls per camera). */
const calls = new Map();
function brake(uid) {
  const t = Date.now(), b = calls.get(uid);
  if (!b || t - b.start > 60000) { if (calls.size > 5000) calls.clear(); calls.set(uid, { start: t, n: 1 }); return; }
  if (++b.n > 90) throw refuse(429, 'rate_limited');
}

export async function handleRtc(request, env, c, H) {
  const op = new URL(request.url).pathname.slice('/legends/rtc/'.length);
  const body = await request.json().catch(() => ({}));
  const claims = await H.verify(env, c, body.idToken);
  if (!claims) return H.json(c, 401, { error: 'unauthorized' });
  const uid = claims.sub;
  try {
    if (!cloudVideoReady(env)) throw refuse(409, 'off');
    brake(uid);
    if (op === 'answer') return H.json(c, 200, await answer(env, uid, body));
    const host = String(body.host || '');
    if (!UID.test(host)) throw refuse(400, 'bad_request');
    const [room, cfg] = await Promise.all(['liveRooms/' + host, 'siteSettings/liveVideo'].map(p => H.getAsUser(env, c, p, body.idToken)));
    if (op === 'drop') return H.json(c, 200, await drop(env, c, H, { uid, host, room, uids: body.uids }));
    const mode = cloudMode(cfg, host, room?.startedAt), saver = mode === 'saver';
    if (mode === 'off') throw refuse(409, 'off');
    if (room?.status !== 'live') throw refuse(409, 'not_live');
    const onStage = u => u === host || !!room.seats?.[u];
    if (op === 'send') return H.json(c, 200, { ...await send(env, { uid, onStage, body }), saver });
    if (op === 'watch') return H.json(c, 200, await watch(env, c, H, { uid, host, room, onStage, body, most: saver ? SAVER_MAX_VIEWERS : CLOUD_MAX_VIEWERS }));
    return H.json(c, 404, { error: 'not_found' });
  } catch (e) {
    if (e.refusal) return H.json(c, e.refusal, { error: e.message });
    throw e;
  }
}

/* ── The relay (Cloudflare TURN), for phones that can't connect directly ── */
/** The TURN key "Legends TURN" in the owner's Cloudflare account. Not a secret: it does nothing without TURN_KEY_API_TOKEN. */
const TURN_ID = 'cc29e74da3c70a0769f01aef0fca6eab';
const turnToken = env => String(env.TURN_KEY_API_TOKEN || '').trim();
export const relayReady = env => !!turnToken(env);
/** Relay addresses with a login that lasts a day (iceServers), or an error with .cloudflare = Cloudflare's status. */
export async function relayServers(env, ttl = 86400) {
  const own = String(env.TURN_KEY_ID || '').trim();
  const base = `${API}/turn/keys/${/^[0-9a-f]{32}$/i.test(own) ? own : TURN_ID}/credentials`;
  const ask = path => fetch(`${base}/${path}`, {
    method: 'POST', headers: { Authorization: `Bearer ${turnToken(env)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ttl }), signal: AbortSignal.timeout(10000),
  });
  let r = await ask('generate-ice-servers');
  if (r.status === 404) r = await ask('generate'); // older API shape
  const d = await r.json().catch(() => ({}));
  const list = [].concat(d.iceServers || []);
  if (!r.ok || !list.length) throw Object.assign(new Error(`TURN credentials ${r.status}`), { cloudflare: r.status });
  return list;
}
/** For the health page: asks for a login that lasts a minute (free) to see that the token works. */
export async function relayCheck(env) {
  if (!relayReady(env)) return 'TURN_KEY_API_TOKEN not found (STUN only)';
  try { await relayServers(env, 60); return 'token works'; }
  catch (e) {
    throw new Error([401, 403, 404].includes(e.cloudflare) ? `Cloudflare doesn't accept the token (${e.cloudflare})` : `Cloudflare's relay didn't answer${e.cloudflare ? ` (${e.cloudflare})` : ''}`);
  }
}

/* ── Cloudflare's API ── */
const emulated = env => env.LEGENDS_EMULATOR === '1' && !!env.FIRESTORE_EMULATOR_HOST;
async function call(env, method, path, body) {
  const base = emulated(env) && env.REALTIME_API_BASE ? env.REALTIME_API_BASE : API;
  const r = await fetch(`${base}/apps/${encodeURIComponent(realtimeApp(env))}${path}`, {
    method, headers: { Authorization: `Bearer ${secretOf(env)}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10000),
  });
  const d = await r.json().catch(() => ({}));
  const bad = d.errorCode || (d.tracks || []).map(t => t.errorCode).find(Boolean);
  const waiting = bad === 'not_found_track_error' || bad === 'empty_track_error';
  if (!r.ok || bad) {
    console.warn('[rtc]', method, path.replace(/[A-Za-z0-9_-]{20,}/g, '…'), r.status, bad || '');
    // The camera isn't there (yet): the phone asks again. Everything else is Cloudflare's side.
    throw Object.assign(refuse(waiting ? 409 : 502, waiting ? 'not_ready' : 'video_service'), { cloudflare: r.status });
  }
  return d;
}
async function newSession(env) {
  const { sessionId } = await call(env, 'POST', '/sessions/new');
  if (!SESSION.test(sessionId || '')) throw refuse(502, 'video_service');
  return sessionId;
}
const sdpOf = v => { if (typeof v !== 'string' || !v.startsWith('v=0') || v.length > MAX_SDP) throw refuse(400, 'bad_request'); return v; };

/** Only who opened a connection may complete it: the key is made from both, with the App Secret. */
async function keyFor(env, session, uid) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secretOf(env)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(`legends-watch|${session}|${uid}`));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}
function same(a, b) {
  if (typeof a !== 'string' || a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < b.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

async function send(env, { uid, onStage, body }) {
  if (!onStage(uid)) throw refuse(403, 'not_on_stage');
  const sdp = sdpOf(body.sdp), tracks = Array.isArray(body.tracks) ? body.tracks : [];
  if (!tracks.length || tracks.length > 2 || new Set(tracks.map(t => t?.kind)).size !== tracks.length || !tracks.every(t => TRACK[t?.kind] && MID.test(String(t.mid)))) throw refuse(400, 'bad_request');
  const session = await newSession(env);
  const d = await call(env, 'POST', `/sessions/${session}/tracks/new`, {
    sessionDescription: { type: 'offer', sdp },
    tracks: tracks.map(t => ({ location: 'local', mid: String(t.mid), trackName: TRACK[t.kind] })),
  });
  return { session, sdp: d.sessionDescription?.sdp || '' };
}

/** Who is in the live's video room, as the caller may read it (database-wave.rules.json). */
async function presence(env, host, idToken) {
  const emu = emulated(env);
  const base = emu ? `http://${env.FIREBASE_DATABASE_EMULATOR_HOST || '127.0.0.1:9000'}` : (env.FIREBASE_DATABASE_URL || 'https://shadow-nexus-wave-default-rtdb.firebaseio.com');
  const qs = new URLSearchParams({ auth: idToken });
  if (emu) qs.set('ns', env.FIREBASE_DATABASE_NS || 'shadow-nexus-wave-default-rtdb');
  const r = await fetch(`${base}/legendsMesh/${host}/peers.json?${qs}`, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw refuse(502, 'presence_unavailable');
  return new Map(Object.entries(await r.json() || {}));
}

async function watch(env, c, H, { uid, host, room, onStage, body, most }) {
  const from = String(body.from || '');
  if (!UID.test(from) || from === uid) throw refuse(400, 'bad_request');
  if (!onStage(from)) throw refuse(403, 'not_on_stage');
  if (isBlocked(room, uid)) throw refuse(403, 'blocked');
  // Opened while the checks run (free, and nothing goes through it before they pass): the picture comes sooner.
  const opening = newSession(env); opening.catch(() => {});
  const peers = await presence(env, host, body.idToken);
  const src = peers.get(from);
  if (!peers.has(uid) || !src?.publish || !sendsCloud(src) || !SESSION.test(src.cf.s)) throw refuse(409, 'not_ready');
  if (!onStage(uid)) {
    // In the order everyone's phone uses. A viewer who says they can't watch this way isn't in it.
    const place = queuePlace(new Map(peers).set(uid, { ...peers.get(uid), w: 1 }), uid, from, u => onStage(u) && peers.get(u)?.publish === true, u => isBlocked(room, u));
    if (place >= most) throw refuse(409, 'full');
  }
  const session = await opening;
  const layer = { preferredRid: body.lite === true ? 'b' : 'a', priorityOrdering: 'asciibetical', ridNotAvailable: 'asciibetical' };
  const kinds = ['audio', 'video'].filter(k => src.cf[k[0]] === true);
  if (!kinds.length) throw refuse(409, 'not_ready');
  const d = await call(env, 'POST', `/sessions/${session}/tracks/new`, {
    tracks: kinds.map(k => ({ location: 'remote', sessionId: src.cf.s, trackName: TRACK[k], ...(k === 'video' ? { simulcast: layer } : {}) })),
  });
  // Written before the phone can complete the connection, so a removal always finds it.
  if (!onStage(uid)) await remember(env, c, H, host, uid, `${session}:${(d.tracks || []).map(t => t.mid).filter(m => MID.test(String(m))).join(',')}`);
  return { session, key: await keyFor(env, session, uid), sdp: d.sessionDescription?.sdp || '' };
}

async function answer(env, uid, body) {
  const session = String(body.session || '');
  if (!SESSION.test(session) || !same(body.key, await keyFor(env, session, uid))) throw refuse(403, 'not_yours');
  await call(env, 'PUT', `/sessions/${session}/renegotiate`, { sessionDescription: { type: 'answer', sdp: sdpOf(body.sdp) } });
  return { ok: true };
}

/* ── Who watches through which connections (server only) ── */
const docName = (env, c, H, host, uid) => `${H.dbRoot(env, c)}/rtcWatch/${host}_${uid}`;
async function remember(env, c, H, host, uid, entry) {
  await H.fs(env, c, 'POST', `${H.dbRoot(env, c)}:commit`, { writes: [{
    update: { name: docName(env, c, H, host, uid), fields: H.encFields({ host, uid }) }, updateMask: { fieldPaths: ['host', 'uid'] },
    updateTransforms: [{ fieldPath: 'open', appendMissingElements: { values: [H.enc(entry)] } }, { fieldPath: 'at', setToServerValue: 'REQUEST_TIME' }],
  }] }, await H.serviceToken(env));
}
async function drop(env, c, H, { uid, host, room, uids }) {
  if (uid !== host) throw refuse(403, 'host_only');
  const out = [...new Set(Array.isArray(uids) ? uids.map(String) : [])].filter(u => UID.test(u) && room?.removed?.[u]).slice(0, 5);
  const token = await H.serviceToken(env);
  let closed = 0;
  for (const u of out) {
    let open = [];
    try { open = H.decFields((await H.fs(env, c, 'GET', docName(env, c, H, host, u), null, token)).fields).open || []; } catch (e) { if (e.status !== 404) throw e; }
    if (!open.length) continue;
    await Promise.all(open.slice(-KEEP).map(async line => {
      const [session, mids] = String(line).split(':');
      if (!SESSION.test(session) || !mids) return;
      // A connection that is already gone answers with an error: nothing left to cut.
      try { await call(env, 'PUT', `/sessions/${session}/tracks/close`, { tracks: mids.split(',').map(mid => ({ mid })), force: true }); closed++; } catch (e) { if (!e.refusal) throw e; }
    }));
    await H.fs(env, c, 'DELETE', docName(env, c, H, host, u), null, token);
  }
  return { closed };
}

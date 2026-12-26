/**
 * legends-api.js — server endpoints for LEGENDS, mounted by wave-worker.js.
 *
 *   POST /livekit-token        { idToken, roomName, canPublish }   → { token, url }
 *   POST /legends/gift         { idToken, giftId, recipientUid, context, clientTxId } → { ok, txId, balance }
 *   POST /legends/earnings     { idToken } → my earnings: personal gifts, guest boxes, commissions (revenue-api.js)
 *   POST /legends/live/moderate{ idToken, action: 'mute'|'remove', targetUid } → { ok }
 *   POST /legends/live/mod/*   the live's moderators: team, actions, private channel, shutdown (live-mod-api.js)
 *   POST /legends/upload       multipart { file, folder, idToken } → { url, key }   (images → R2)
 *   POST /legends/ice          { idToken } → { iceServers, turn }  (STUN, + Cloudflare TURN if configured)
 *   POST /legends/rtc/*        live video through Cloudflare Realtime, switched off by default (rtc-api.js)
 *   POST /legends/media/*      live replays and clips: uploads, signed links, delete (media-api.js)
 *   POST /legends/push/*       notifications on phones and computers: devices, choices, sending (push-api.js)
 *
 * Security model
 *   • Every call needs a Firebase ID token (verified with Google's public keys).
 *   • LiveKit identity is always the verified uid. Publishing is only granted to the
 *     host of `legends_{uid}` or to a guest seated in liveRooms/{host}.seats (read
 *     through Firestore REST *as the caller*, so security rules still apply).
 *   • Gifts run as one Firestore transaction with the Wave service account:
 *     price re-read from the catalog, wallet debited, the coins shared between the recipient,
 *     the host of a guest box and LEGENDS (shared/revenue.js, revenue-api.js), immutable
 *     transaction recorded, post/room counters updated. Idempotent per
 *     (sender, clientTxId). A gift never changes a battle's score: battle points come
 *     only from viewers' taps (written by the app, bounded by the security rules).
 *   • TEST coins: an account with an admin-granted testEntitlements/{uid} record
 *     (unlimitedGiftCoins: true, username: its current username) sends TEST gifts:
 *     no wallet debit, no creator earnings, no giftTransactions / giftCoinsReceived.
 *     The gift still shows in the live (animation, chat line, notification, live
 *     stats) and is recorded in testGiftTransactions/{uid}/gifts, labelled TEST.
 *     Nobody can grant it from the app: the record is written in the Firebase console.
 *
 * Required Worker secrets: LIVEKIT_API_KEY, LIVEKIT_API_SECRET (+ LIVEKIT_URL var),
 * WAVE_SA_CLIENT_EMAIL, WAVE_SA_PRIVATE_KEY (gifts). R2 binding BUCKET (uploads).
 * Optional: TURN_KEY_ID, TURN_KEY_API_TOKEN (Cloudflare TURN relay for live video); REALTIME_APP_SECRET
 * (live video through Cloudflare; its App ID is in rtc-api.js, REALTIME_APP_ID replaces it). See LEGENDS_PLAN.md.
 *
 * Local testing only: LEGENDS_EMULATOR="1" + FIRESTORE_EMULATOR_HOST makes the module
 * talk to the Firestore emulator and accept the Auth emulator's unsigned tokens.
 * Never set LEGENDS_EMULATOR on a deployed Worker.
 */
import { GIFTS, GIFTING_OPEN } from '../shared/gift-catalog.js';
import { giftWrites } from './revenue-api.js';
import { handleMedia, checkMediaAccess as mediaAccess, isProtectedMediaKey } from './media-api.js';
import { handleAdmin, handleMemberEndpoints } from './admin-api.js';
import { handleLiveMod } from './live-mod-api.js';
import { handleRtc, cloudVideoReady } from './rtc-api.js';
import { handlePush, pushNotices, pushBroadcast } from './push-api.js';
import { restrictionOf } from '../shared/admin-roles.js';
import { isBlocked } from '../shared/live-mod.js';

const json = (c, status, body) => new Response(JSON.stringify(body), {
  status, headers: { ...c.cors, ...c.sec, 'Content-Type': 'application/json' },
});
const isEmu = env => env.LEGENDS_EMULATOR === '1' && !!env.FIRESTORE_EMULATOR_HOST;
const UID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const DOC_ID_RE = /^[A-Za-z0-9_-]{1,160}$/;
const USERNAME_RE = /^[a-z0-9_.]{3,24}$/; // same as usernames/{name} in the rules

/* ═══════════════ Auth ═══════════════ */
function decodePart(p) {
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(p.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((p.length + 3) % 4)), ch => ch.charCodeAt(0))));
}
async function verify(env, c, idToken) {
  if (typeof idToken !== 'string' || idToken.length > 4096) return null;
  if (isEmu(env)) {
    // Auth emulator tokens are unsigned (alg "none"). Only accepted in emulator mode.
    try {
      const [, p] = idToken.split('.');
      const claims = decodePart(p);
      if (claims.aud !== c.projectId || !claims.sub) return null;
      if (claims.firebase?.sign_in_provider === 'anonymous') return null;
      if (claims.exp && claims.exp < Date.now() / 1000) return null;
      return claims;
    } catch { return null; }
  }
  return c.verifyIdToken(idToken, c.projectId);
}

/* ═══════════════ Firestore REST ═══════════════ */
const dbRoot = (env, c) => `projects/${c.projectId}/databases/(default)/documents`;
const apiBase = (env) => isEmu(env) ? `http://${env.FIRESTORE_EMULATOR_HOST}/v1/` : 'https://firestore.googleapis.com/v1/';

const DATASTORE_SCOPE = 'https://www.googleapis.com/auth/datastore';
const saTokens = new Map(); // scope → { token, exp }
const serviceToken = env => serviceTokenFor(env, DATASTORE_SCOPE);
/** An OAuth access token for the Worker's service account, for the given scope(s). */
async function serviceTokenFor(env, scope) {
  if (isEmu(env)) return 'owner';
  const saToken = saTokens.get(scope);
  if (saToken && saToken.exp > Date.now() + 60000) return saToken.token;
  const email = env.WAVE_SA_CLIENT_EMAIL, pem = env.WAVE_SA_PRIVATE_KEY;
  if (!email || !pem) throw Object.assign(new Error('not_configured'), { status: 500 });
  const now = Math.floor(Date.now() / 1000);
  const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const enc = o => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const input = `${enc({ alg: 'RS256', typ: 'JWT' })}.${enc({
    iss: email, sub: email, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
    scope,
  })}`;
  const der = Uint8Array.from(atob(pem.replace(/\\n/g, '\n').replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\s+/g, '')), ch => ch.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der.buffer, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(input));
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${input}.${b64url(sig)}`,
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) throw Object.assign(new Error('service_auth_failed'), { status: 500 });
  saTokens.set(scope, { token: d.access_token, exp: Date.now() + (d.expires_in || 3600) * 1000 });
  return d.access_token;
}

function enc(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(enc) } };
  return { mapValue: { fields: encFields(v) } };
}
const encFields = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, enc(v)]));
function dec(v) {
  if (!v) return null;
  if ('nullValue' in v) return null;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('stringValue' in v) return v.stringValue;
  if ('timestampValue' in v) return Date.parse(v.timestampValue);
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(dec);
  if ('mapValue' in v) return decFields(v.mapValue.fields || {});
  if ('referenceValue' in v) return v.referenceValue;
  return null;
}
const decFields = f => Object.fromEntries(Object.entries(f || {}).map(([k, v]) => [k, dec(v)]));

async function fs(env, c, method, path, body, bearer) {
  const r = await fetch(`${apiBase(env)}${path}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error?.status || `firestore_${r.status}`), { status: r.status, fsStatus: d.error?.status, detail: d.error?.message });
  return d;
}
/** Read one document with the caller's own ID token, so security rules apply. */
async function getAsUser(env, c, path, idToken) {
  try {
    const d = await fs(env, c, 'GET', `${dbRoot(env, c)}/${path}`, null, idToken);
    return decFields(d.fields);
  } catch (e) { if (e.status === 404) return null; throw e; }
}

/** Write builders for :commit */
function setDoc(env, c, path, data, { merge = false, mustNotExist = false, inc = {}, serverTime = [] } = {}) {
  const w = { update: { name: `${dbRoot(env, c)}/${path}`, fields: encFields(data) } };
  if (merge) w.updateMask = { fieldPaths: Object.keys(data) };
  if (mustNotExist) w.currentDocument = { exists: false };
  const t = [
    ...Object.entries(inc).map(([f, n]) => ({ fieldPath: f, increment: enc(n) })),
    ...serverTime.map(f => ({ fieldPath: f, setToServerValue: 'REQUEST_TIME' })),
  ];
  if (t.length) w.updateTransforms = t;
  return w;
}
const autoId = () => crypto.randomUUID().replace(/-/g, '').slice(0, 20);

/* ═══════════════ LiveKit ═══════════════ */
const lkHttp = env => (env.LIVEKIT_URL || '').replace('wss://', 'https://').replace('ws://', 'http://');

export async function handleLiveKitToken(request, env, c) {
  if (request.method !== 'POST') return json(c, 405, { error: 'method_not_allowed' });
  const lkMissing = ['LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'LIVEKIT_URL'].filter(k => !env[k]);
  if (lkMissing.length) return json(c, 500, { error: 'LiveKit credentials not configured', missing: lkMissing }); // names only
  const body = await request.json().catch(() => null);
  if (!body) return json(c, 400, { error: 'invalid_json' });
  const claims = await verify(env, c, body.idToken);
  if (!claims) return json(c, 401, { error: 'unauthenticated' });
  const uid = claims.sub;
  const m = /^legends_([A-Za-z0-9_-]{1,128})$/.exec(body.roomName || '');
  if (!m) return json(c, 400, { error: 'invalid_room' });
  const hostUid = m[1];
  let canPublish = false;
  if (body.canPublish) {
    if (hostUid === uid) canPublish = true;
    else {
      const room = await getAsUser(env, c, `liveRooms/${hostUid}`, body.idToken).catch(() => null);
      canPublish = !!(room && room.status === 'live' && room.seats && room.seats[uid]);
    }
    if (!canPublish) return json(c, 403, { error: 'not_on_stage' });
  }
  const now = Math.floor(Date.now() / 1000);
  const token = await c.signLiveKitJwt(env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET, {
    iss: env.LIVEKIT_API_KEY, sub: uid, iat: now, nbf: now, exp: now + 6 * 3600,
    name: (claims.name || '').slice(0, 60) || uid,
    video: { room: body.roomName, roomJoin: true, canSubscribe: true, canPublish, canPublishData: canPublish },
  });
  return json(c, 200, { token, url: env.LIVEKIT_URL, identity: uid, canPublish });
}

async function lkAdmin(env, c, room, method, payload) {
  const now = Math.floor(Date.now() / 1000);
  const jwt = await c.signLiveKitJwt(env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET, {
    iss: env.LIVEKIT_API_KEY, sub: 'legends-server', iat: now, nbf: now, exp: now + 60,
    video: { room, roomAdmin: true },
  });
  const r = await fetch(`${lkHttp(env)}/twirp/livekit.RoomService/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` }, body: JSON.stringify(payload),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.msg || `livekit_${r.status}`), { status: r.status, code: d.code });
  return d;
}

async function handleModerate(request, env, c) {
  const lkMissing = ['LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'LIVEKIT_URL'].filter(k => !env[k]);
  if (lkMissing.length) return json(c, 500, { error: 'not_configured', missing: lkMissing }); // names only, never values
  const body = await request.json().catch(() => null);
  if (!body) return json(c, 400, { error: 'invalid_json' });
  const claims = await verify(env, c, body.idToken);
  if (!claims) return json(c, 401, { error: 'unauthenticated' });
  const { action, targetUid } = body;
  if (!UID_RE.test(targetUid || '') || targetUid === claims.sub) return json(c, 400, { error: 'invalid_target' });
  // The caller can only moderate their own room.
  const room = `legends_${claims.sub}`;
  try {
    if (action === 'remove') {
      await lkAdmin(env, c, room, 'RemoveParticipant', { room, identity: targetUid });
    } else if (action === 'mute') {
      const p = await lkAdmin(env, c, room, 'GetParticipant', { room, identity: targetUid });
      const audio = (p.tracks || []).filter(t => t.type === 'AUDIO' || t.type === 0 || t.source === 'MICROPHONE');
      for (const t of audio) await lkAdmin(env, c, room, 'MutePublishedTrack', { room, identity: targetUid, track_sid: t.sid, muted: true });
    } else return json(c, 400, { error: 'invalid_action' });
  } catch (e) {
    if (e.code === 'not_found' || e.status === 404) return json(c, 404, { error: 'not_in_room' });
    return json(c, 502, { error: 'livekit_error', message: e.message });
  }
  return json(c, 200, { ok: true });
}

/* ═══════════════ Gifts ═══════════════ */
/**
 * TEST coins are on only for an account with an admin-granted testEntitlements/{uid} record
 * (unlimitedGiftCoins: true) whose username is still the one the record names: on the profile
 * and in usernames/{name}, read in the same transaction. A renamed account stops being a test
 * account until the record is updated. platformSettings/gifts.testCoinsEnabled: false turns
 * TEST coins off for everyone.
 */
async function testCoinsActive(env, c, root, transaction, bearer, uid, D) {
  const ent = D.ent;
  if (!ent || ent.unlimitedGiftCoins !== true || D.settings?.testCoinsEnabled === false) return false;
  const name = String(ent.username || '').trim().replace(/^@/, '').toLowerCase();
  const profileName = String(D.sender?.usernameLower || D.sender?.username || '').toLowerCase();
  if (!USERNAME_RE.test(name) || name !== profileName) return false;
  const got = await fs(env, c, 'POST', `${root}:batchGet`, { documents: [`${root}/usernames/${name}`], transaction }, bearer);
  const owner = got.find(x => x.found)?.found;
  return !!owner && decFields(owner.fields).uid === uid;
}

async function handleGift(request, env, c) {
  const body = await request.json().catch(() => null);
  if (!body) return json(c, 400, { error: 'invalid_json' });
  const claims = await verify(env, c, body.idToken);
  if (!claims) return json(c, 401, { error: 'unauthenticated' });
  const uid = claims.sub;
  const { giftId, recipientUid, context = {}, clientTxId } = body;
  // mode 'test' = the app shows unlimited TEST coins: never fall back to spending real coins.
  const wantTest = body.mode === 'test';
  // A built-in gift (shared/gift-catalog.js), or a custom one added in the Admin Control Center
  // (giftCatalog/{id} with custom: true), read below in the transaction.
  const builtIn = GIFTS.find(g => g.id === giftId);
  if (!builtIn && !/^[a-z0-9_]{3,40}$/.test(giftId || '')) return json(c, 400, { error: 'unknown_gift' });
  if (!UID_RE.test(recipientUid || '')) return json(c, 400, { error: 'invalid_recipient' });
  if (recipientUid === uid) return json(c, 400, { error: 'self_gift' });
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(clientTxId || '')) return json(c, 400, { error: 'invalid_tx' });
  if (!['post', 'live', 'battle', 'profile'].includes(context.type) || !DOC_ID_RE.test(context.id || '')) return json(c, 400, { error: 'invalid_context' });
  if (context.type === 'battle' && !DOC_ID_RE.test(context.battleId || '')) return json(c, 400, { error: 'invalid_context' });
  if (!isEmu(env) && (!env.WAVE_SA_CLIENT_EMAIL || !env.WAVE_SA_PRIVATE_KEY)) return json(c, 500, { error: 'not_configured' });

  let bearer;
  try { bearer = await serviceToken(env); } catch (e) { return json(c, 500, { error: e.message }); }
  const root = dbRoot(env, c);
  const txId = `lg_${uid}_${clientTxId}`;
  const testTxId = `test_${uid}_${clientTxId}`;
  const paths = {
    tx: `giftTransactions/${txId}`, cat: `giftCatalog/${giftId}`, wallet: `wallets/${uid}`,
    sender: `users/${uid}`, recipient: `users/${recipientUid}`,
    blockA: `waveBlocks/${recipientUid}_${uid}`, blockB: `waveBlocks/${uid}_${recipientUid}`,
    settings: 'platformSettings/gifts',
    earnR: `creatorEarnings/${recipientUid}`,
    ent: `testEntitlements/${uid}`, testTx: `testGiftTransactions/${uid}/gifts/${testTxId}`,
  };
  if (context.type === 'post') paths.post = `videos/${context.id}`;
  if (context.type === 'live' || context.type === 'battle') paths.room = `liveRooms/${context.id}`;
  // The live's host: earns 20% of a gift to a guest's box.
  if (paths.room && recipientUid !== context.id) paths.earnH = `creatorEarnings/${context.id}`;
  if (context.type === 'battle') paths.battle = `battles/${context.battleId}`;
  // A battle gift to the other side's host counts in that host's live stats.
  if (context.type === 'battle' && recipientUid !== context.id) paths.recipientRoom = `liveRooms/${recipientUid}`;

  let retryOf = null; // the attempt that collided: Firestore gives its successor priority
  for (let attempt = 0; attempt < 8; attempt++) {
    if (attempt) await new Promise(r => setTimeout(r, Math.min(1500, 60 * 2 ** attempt) * Math.random())); // many gifts at once: don't collide again
    const { transaction } = await fs(env, c, 'POST', `${root}:beginTransaction`, retryOf ? { options: { readWrite: { retryTransaction: retryOf } } } : {}, bearer);
    retryOf = transaction;
    const got = await fs(env, c, 'POST', `${root}:batchGet`, { documents: Object.values(paths).map(p => `${root}/${p}`), transaction }, bearer);
    const byName = new Map(got.filter(x => x.found).map(x => [x.found.name, decFields(x.found.fields)]));
    const D = Object.fromEntries(Object.entries(paths).map(([k, p]) => [k, byName.get(`${root}/${p}`) || null]));
    const rollback = () => fs(env, c, 'POST', `${root}:rollback`, { transaction }, bearer).catch(() => {});
    const fail = async (status, error, extra = {}) => { await rollback(); return json(c, status, { error, ...extra }); };

    if (D.tx) { await rollback(); return json(c, 200, { ok: true, duplicate: true, txId, balance: D.wallet?.shadowCoins ?? null }); }
    if (D.testTx) { await rollback(); return json(c, 200, { ok: true, duplicate: true, txId: testTxId, test: true, balance: null }); }
    if (D.settings && D.settings.enabled === false) return fail(403, 'gifting_disabled');
    const custom = !builtIn && D.cat?.custom === true && !D.cat.deleted && typeof D.cat.coins === 'number' && D.cat.coins >= 1;
    if (!builtIn && !custom) return fail(400, 'unknown_gift');
    if (D.cat && (D.cat.enabled === false || D.cat.deleted === true)) return fail(400, 'gift_disabled');
    const catName = typeof D.cat?.name === 'string' && D.cat.name.trim() ? D.cat.name.trim().slice(0, 40) : null;
    const base = builtIn ? { ...builtIn, name: catName || builtIn.name } : { id: giftId, name: catName || giftId, coins: Math.floor(D.cat.coins), tier: D.cat.tier || 1 };
    // A suspended or banned Legend can't send gifts (the Admin Control Center sets users/{uid}.moderation).
    if (restrictionOf(D.sender).blocked) return fail(403, 'account_restricted');
    const price = typeof D.cat?.coins === 'number' && D.cat.coins > 0 ? Math.max(1, Math.floor(D.cat.coins)) : base.coins;
    if (!D.recipient) return fail(404, 'recipient_not_found');
    if (D.blockA || D.blockB) return fail(403, 'blocked');
    if (isBlocked(D.room, uid)) return fail(403, 'blocked'); // from this live, by its host or their moderators (live-mod-api.js)
    const test = await testCoinsActive(env, c, root, transaction, bearer, uid, D);
    if (wantTest && !test) return fail(403, 'test_coins_unavailable');
    // Not open yet: only TEST gifts, which move no coins. The local tests open it (GIFTING_OPEN_FOR_TESTS).
    if (!test && !GIFTING_OPEN && env.GIFTING_OPEN_FOR_TESTS !== '1') return fail(403, 'gifting_disabled');
    const balance = typeof D.wallet?.shadowCoins === 'number' ? D.wallet.shadowCoins : 0;
    if (!test && balance < price) return fail(402, 'insufficient_coins', { balance, price });

    let side = null;
    if (context.type === 'profile' && context.id !== recipientUid) return fail(400, 'bad_context');
    if (context.type === 'post' && (!D.post || D.post.creatorId !== recipientUid)) return fail(400, 'bad_context');
    if (context.type === 'live') {
      // Read the room as the app does (normalizeRoom): status falls back to isLive, hostId to the room id.
      const r = D.room;
      const on = r && (r.status ? r.status === 'live' : r.isLive === true);
      if (!r) return fail(400, 'bad_context', { reason: 'live_not_found' });
      if (!on) return fail(400, 'bad_context', { reason: 'live_not_on' });
      if (!((r.hostId || context.id) === recipientUid || r.seats?.[recipientUid])) return fail(400, 'bad_context', { reason: 'recipient_not_in_live' });
    }
    // A stage battle (kind 'stage'): the people on one live's stage battle each other. The
    // recipient must be battling in it; the gift is recorded with their team as its side.
    const stage = context.type === 'battle' && D.battle?.kind === 'stage';
    if (context.type === 'battle') {
      const b = D.battle, now = Date.now();
      if (!b || b.status !== 'active' || now < b.startsAt || now > b.endsAt + 2000) return fail(409, 'battle_not_running');
      if (stage) {
        const r = D.room, on = r && (r.status ? r.status === 'live' : r.isLive === true);
        if (context.id !== b.room || !on) return fail(400, 'bad_context', { reason: 'live_not_on' });
        if (!b.teamOf?.[recipientUid]) return fail(400, 'bad_context', { reason: 'recipient_not_in_battle' });
        side = String(b.teamOf[recipientUid]);
      } else {
        if (recipientUid !== b.a && recipientUid !== b.b) return fail(400, 'bad_context');
        if (!D.room || (context.id !== b.a && context.id !== b.b)) return fail(400, 'bad_context');
        side = recipientUid === b.a ? 'A' : 'B';
      }
    }

    const senderName = D.sender?.displayName || 'A Legend', senderAvatar = D.sender?.avatar || '';
    const senderUsername = String(D.sender?.username || D.sender?.usernameLower || '');
    const recipientName = D.recipient.displayName || 'Legend';
    const isLive = context.type === 'live' || context.type === 'battle';
    const writes = [];
    let newBalance = null;
    if (test) {
      // TEST gift: free for the sender and worth nothing to the recipient. Its one record is the
      // sender's TEST ledger: no wallet, creatorEarnings, giftTransactions or giftCoinsReceived write.
      writes.push(setDoc(env, c, paths.testTx, {
        label: 'TEST', test: true, status: 'TEST_COMPLETED', currency: 'TEST_COINS', txId: testTxId,
        senderId: uid, senderName, senderUsername,
        recipientId: recipientUid, recipientName, recipientUsername: String(D.recipient.username || D.recipient.usernameLower || ''),
        giftId, giftName: base.name, giftTier: base.tier || null, coinValue: price,
        contentType: context.type, contentId: context.id,
        liveId: isLive ? context.id : null, liveStartedAt: isLive && D.room?.startedAt ? new Date(D.room.startedAt) : null,
        battleId: context.battleId || null, side,
        note: 'TEST gift: no coins were spent and the recipient received no coins or earnings.',
      }, { mustNotExist: true, serverTime: ['createdAt'] }));
    } else {
      // Which box the gift went to decides the split, from the live as read in this transaction: the
      // host's own (also each host of a duel, whose box is their own live), a guest's, or none (post, profile).
      const duel = context.type === 'battle' && !stage;
      const roomId = duel ? recipientUid : context.id, room = duel && recipientUid !== context.id ? D.recipientRoom : D.room;
      const hostUid = duel ? recipientUid : isLive ? room.hostId || context.id : null;
      const box = !isLive ? 'direct' : recipientUid === hostUid ? 'host' : 'guest';
      let earnH = D.earnH;
      if (box === 'guest' && hostUid !== context.id) { // an older room kept under another id
        const path = `${root}/creatorEarnings/${hostUid}`;
        const x = (await fs(env, c, 'POST', `${root}:batchGet`, { documents: [path], transaction }, bearer)).find(y => y.found);
        earnH = x ? decFields(x.found.fields) : null;
      }
      const share = giftWrites((path, data, opts) => setDoc(env, c, path, data, opts), {
        txId, box, price, uid, senderName, recipientUid, recipientName, hostUid, hostName: box === 'host' ? recipientName : room?.hostName || '',
        roomId, liveTitle: room?.title || '', liveStartedAt: room?.startedAt || null, slot: room?.seats?.[recipientUid]?.slot,
        giftId, giftName: base.name, battleId: context.battleId || null,
      }, D.earnR, earnH);
      newBalance = balance - price;
      writes.push(
        setDoc(env, c, paths.wallet, { uid, shadowCoins: newBalance }, { merge: true, inc: { totalSpent: price }, serverTime: ['lastGiftAt'] }),
        ...share.writes,
        setDoc(env, c, paths.tx, {
          txId, senderId: uid, senderName, senderAvatar, recipientId: recipientUid, creatorId: recipientUid, recipientName,
          giftId, giftName: base.name, coinAmount: price, ...share.tx,
          contentType: context.type, contentId: context.id, postId: context.type === 'post' ? context.id : null,
          battleId: context.battleId || null, side, isLive,
          source: 'legends', status: 'completed',
        }, { mustNotExist: true, serverTime: ['createdAt'] }),
        setDoc(env, c, paths.recipient, {}, { merge: true, inc: { giftCoinsReceived: price } }),
      );
      if (context.type === 'post') writes.push(setDoc(env, c, paths.post, {}, { merge: true, inc: { giftCoins: price } }));
    }
    // A TEST gift carries no coin amount (testValue is only its catalog value), so nothing reads it as coins.
    const amount = test ? { test: true, testValue: price } : { coins: price };
    writes.push(setDoc(env, c, `notifications/${recipientUid}/items/${autoId()}`, {
      type: 'gift', fromUid: uid, fromName: senderName, fromAvatar: senderAvatar, fromUsername: senderUsername, read: false,
      giftId, giftName: base.name, ...amount,
      ...(context.type === 'post' ? { postId: context.id } : context.type === 'profile' ? {} : { hostUid: context.id }),
      ...(context.battleId ? { battleId: context.battleId } : {}),
    }, { serverTime: ['ts'] }));
    const chatLine = { type: 'gift', userId: uid, name: senderName, username: senderUsername, avatar: senderAvatar, giftId, giftName: base.name, ...amount,
      toUid: recipientUid, toName: recipientName, text: `sent ${base.name}${test ? ' (TEST)' : ''}`, ...(side ? { side } : {}) };
    if (context.type === 'live') writes.push(setDoc(env, c, `liveRooms/${context.id}/liveMessages/${autoId()}`, chatLine, { serverTime: ['createdAt'] }));
    // Battles are scored by viewers' taps only: a gift (paid or TEST) is never written to a
    // battle's points or scores. It still shows, is paid and is recorded like any gift.
    if (stage) {
      // Stage battle: the gift line shows in this live.
      writes.push(setDoc(env, c, `liveRooms/${context.id}/liveMessages/${autoId()}`, chatLine, { serverTime: ['createdAt'] }));
    } else if (context.type === 'battle') {
      // Duel: both battling rooms see the gift line.
      for (const host of [D.battle.a, D.battle.b]) writes.push(setDoc(env, c, `liveRooms/${host}/liveMessages/${autoId()}`, chatLine, { serverTime: ['createdAt'] }));
    }
    // Live gift statistics: gifts received by this live (in a duel, by the recipient's room; in a
    // stage battle everyone is on this live's stage).
    const statRoom = context.type === 'live' || stage || recipientUid === context.id ? paths.room : D.recipientRoom ? paths.recipientRoom : null;
    if (isLive && statRoom) writes.push(setDoc(env, c, statRoom, {}, { merge: true, inc: { giftCount: 1 } }));
    try {
      await fs(env, c, 'POST', `${root}:commit`, { writes, transaction }, bearer);
      // Their phone hears about a gift on a post or their Legend File. In a live it is on screen already.
      if (!isLive) pushNotices(env, c, ADMIN_HELPERS, request, [{ to: recipientUid, type: 'gift', by: D.sender, n: { fromUid: uid, giftName: base.name, ...amount, ...(context.type === 'post' ? { postId: context.id } : {}) } }]);
      return json(c, 200, { ok: true, txId: test ? testTxId : txId, test, balance: newBalance, coins: price, side });
    } catch (e) {
      if (e.fsStatus === 'ABORTED' || e.status === 409) continue; // contention → retry
      if (e.fsStatus === 'ALREADY_EXISTS') return json(c, 200, { ok: true, duplicate: true, txId: test ? testTxId : txId, test, ...(test ? { balance: null } : {}) });
      console.error('[legends/gift] commit failed', e.message, e.detail);
      return json(c, 500, { error: 'gift_failed', reason: String(e.fsStatus || e.status || 'commit_failed') });
    }
  }
  return json(c, 503, { error: 'busy', message: 'Too many gifts at once — try again.' });
}

/* ═══════════════ Image upload → R2 ═══════════════ */
const UPLOAD_FOLDERS = new Set(['posts', 'avatars', 'covers', 'thumbnails', 'dm']);
const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

async function handleUpload(request, env, c) {
  if (!env.BUCKET) return json(c, 503, { error: 'not_configured', message: 'R2 bucket binding BUCKET is missing on the Worker.' });
  if (!(request.headers.get('Content-Type') || '').toLowerCase().startsWith('multipart/form-data')) return json(c, 400, { error: 'expected_multipart' });
  const len = Number(request.headers.get('Content-Length') || 0);
  if (len > MAX_IMAGE_BYTES + 64 * 1024) return json(c, 413, { error: 'too_large', message: 'Images must be under 10 MB.' });
  let form;
  try { form = await request.formData(); } catch { return json(c, 400, { error: 'bad_form' }); }
  const claims = await verify(env, c, form.get('idToken'));
  if (!claims) return json(c, 401, { error: 'unauthorized' });
  const folder = String(form.get('folder') || '');
  if (!UPLOAD_FOLDERS.has(folder)) return json(c, 400, { error: 'bad_folder' });
  const refused = await uploadRefusal(env, c, claims.sub, form.get('idToken'));
  if (refused) return json(c, 403, { error: refused, message: refused === 'uploads_disabled' ? 'Uploads are paused by the LEGENDS team right now.' : 'Your account is restricted, so you can\'t upload right now.' });
  const file = form.get('file');
  if (!file || typeof file === 'string') return json(c, 400, { error: 'no_file' });
  const type = (file.type || '').split(';')[0].trim().toLowerCase();
  const ext = IMAGE_TYPES[type];
  if (!ext) return json(c, 415, { error: 'unsupported_type', message: 'Only JPEG, PNG, WebP or GIF images.' });
  if (file.size > MAX_IMAGE_BYTES) return json(c, 413, { error: 'too_large', message: 'Images must be under 10 MB.' });
  const key = `legends/${folder}/${claims.sub}/${Date.now()}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}.${ext}`;
  await env.BUCKET.put(key, await file.arrayBuffer(), {
    httpMetadata: { contentType: type, cacheControl: 'public, max-age=31536000, immutable' },
    customMetadata: { uploaderUid: claims.sub, app: 'legends', folder },
  });
  return json(c, 200, { url: `${new URL(request.url).origin}/${key}`, key });
}

/**
 * 'account_restricted' for a suspended or banned Legend, 'uploads_disabled' when the Admin Control
 * Center turned uploads off (siteSettings/features.uploads), else null. Both documents are public
 * reads, so the caller's own token reads them. If Firestore can't be reached the upload goes ahead:
 * the post itself is still checked by the rules.
 */
async function uploadRefusal(env, c, uid, idToken) {
  try {
    const [u, features] = await Promise.all([getAsUser(env, c, `users/${uid}`, idToken), getAsUser(env, c, 'siteSettings/features', idToken)]);
    if (restrictionOf(u).blocked) return 'account_restricted';
    if (features?.uploads === false) return 'uploads_disabled';
  } catch (e) { console.warn('[legends/upload] restriction check skipped', e.message); }
  return null;
}

/* ═══════════════ ICE servers for phone-to-phone live video ═══════════════ */
const STUN_SERVERS = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
async function handleIce(request, env, c) {
  const body = await request.json().catch(() => ({}));
  if (!await verify(env, c, body.idToken)) return json(c, 401, { error: 'unauthorized' });
  const cloud = cloudVideoReady(env); // whether to ask rtc-api.js at all; the switch is checked there
  if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) return json(c, 200, { iceServers: STUN_SERVERS, turn: false, cloud });
  const base = `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(env.TURN_KEY_ID)}/credentials`;
  const opts = { method: 'POST', headers: { Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ ttl: 86400 }) };
  try {
    let r = await fetch(`${base}/generate-ice-servers`, opts);
    if (r.status === 404) r = await fetch(`${base}/generate`, opts); // older API shape
    const d = await r.json().catch(() => ({}));
    const list = Array.isArray(d.iceServers) ? d.iceServers : d.iceServers ? [d.iceServers] : [];
    if (!r.ok || !list.length) throw new Error(`TURN credentials ${r.status}`);
    return json(c, 200, { iceServers: [...STUN_SERVERS, ...list], turn: true, cloud });
  } catch (e) {
    console.warn('[legends] turn', e.message);
    return json(c, 200, { iceServers: STUN_SERVERS, turn: false, cloud });
  }
}

/* ═══════════════ Replays & clips (media-api.js) ═══════════════ */
const MEDIA_HELPERS = { json, verify, getAsUser, fs, dbRoot, apiBase, decFields, isEmu };
/* ═══════════════ Admin Control Center (admin-api.js) ═══════════════ */
const ADMIN_HELPERS = { json, verify, getAsUser, fs, dbRoot, apiBase, enc, encFields, decFields, isEmu, serviceToken, serviceTokenFor, pushNotices, pushBroadcast };
const MEMBER_PATHS = new Set(['/legends/ping', '/legends/account/status', '/legends/appeal', '/legends/announcement/seen', '/legends/earnings']);
export { isProtectedMediaKey };
/** For wave-worker.js's GET route: null when legends/replays|clips/… may be served, else the refusal. */
export const checkMediaAccess = (request, env, key, c) => mediaAccess(request, env, key, c, MEDIA_HELPERS);

/**
 * Router for /legends/* paths. Returns null when the path is not ours.
 * c = { cors, sec, projectId, verifyIdToken(idToken, projectId), signLiveKitJwt(key, secret, payload), defer(promise) }
 */
export async function handleLegends(request, env, c) {
  const path = new URL(request.url).pathname;
  if (!path.startsWith('/legends/')) return null;
  // GET/DELETE /legends/<folder>/… is an uploaded file: the Worker's R2 file routes
  // serve it, or delete it for its signed-in owner.
  if (['GET', 'HEAD', 'DELETE'].includes(request.method)) return null;
  if (request.method !== 'POST') return json(c, 405, { error: 'method_not_allowed' });
  try {
    if (path === '/legends/gift') return await handleGift(request, env, c);
    if (path === '/legends/live/moderate') return await handleModerate(request, env, c);
    if (path.startsWith('/legends/live/mod/')) return await handleLiveMod(request, env, c, ADMIN_HELPERS);
    if (path === '/legends/upload') return await handleUpload(request, env, c);
    if (path === '/legends/ice') return await handleIce(request, env, c);
    if (path.startsWith('/legends/rtc/')) return await handleRtc(request, env, c, ADMIN_HELPERS);
    if (path.startsWith('/legends/media/')) return await handleMedia(request, env, c, MEDIA_HELPERS);
    if (path.startsWith('/legends/push/')) return await handlePush(request, env, c, ADMIN_HELPERS);
    if (path.startsWith('/legends/admin/')) return await handleAdmin(request, env, c, ADMIN_HELPERS);
    if (MEMBER_PATHS.has(path)) return await handleMemberEndpoints(request, env, c, ADMIN_HELPERS);
  } catch (e) {
    console.error('[legends]', path, e.message, e.detail || '');
    return json(c, e.status === 500 ? 500 : 502, { error: 'server_error', message: e.message });
  }
  return json(c, 404, { error: 'not_found' });
}

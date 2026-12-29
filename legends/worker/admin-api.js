/**
 * admin-api.js — LEGENDS Admin Control Center, server side. Mounted by legends-api.js:
 *
 *   POST /legends/admin/<op>          { idToken, session, ...args }  (gift files: multipart)
 *   POST /legends/ping                { idToken, live? }   any signed-in Legend: daily activity, own admin role, announcements
 *   POST /legends/account/status      { idToken }          a restricted Legend's own restriction and appeal
 *   POST /legends/appeal              { idToken, message } a restricted Legend appeals
 *   POST /legends/announcement/seen   { idToken, id }      an announcement was shown (its delivery count)
 *
 * Security model, for every /legends/admin/* request, in this order:
 *   1. The Firebase ID token is verified, as on every Legends endpoint.
 *   2. The role. The OWNER is pinned below (OWNER_UID): only the verified UID of that one account
 *      is owner, whatever the database says. Every other role is read from adminRoles/{uid} with
 *      the service account; no app user can read or write that collection, an owner record there
 *      counts for nothing, and only the owner assigns roles (here). Nobody can change their own
 *      role, and no operation acts on the owner's account.
 *   3. An admin session: a random token whose SHA-256 is adminSessions/{hash}, with idle and
 *      absolute timeouts, revocable. With 2FA on, it is only issued with the authenticator code.
 *   4. The operation's permission (shared/admin-roles.js), from the role as it is now.
 *   5. Rate limits: per isolate for every request, and in the operation's own transaction for changes.
 *   6. Destructive operations need a typed confirmation (`confirm`), checked here.
 *   7. Every change and its adminAudit record are written in one Firestore commit.
 * Battles are scored by viewers' taps only: no operation here writes battle points or scores.
 */
import { GIFTS } from '../shared/gift-catalog.js';
import { VIDEO_MODES, MAX_TEST_HOSTS, CLOUD_MAX_VIEWERS } from '../shared/live-video.js';
import { oldSiteCopy } from '../shared/accounts.js';
import { revenueOps, myEarnings } from './revenue-api.js';
import { cloudVideoReady, cloudVideoCheck, relayCheck } from './rtc-api.js';
import { opDataGet, opDataLimit } from './cloud-usage.js';
import { opAccessGet, opAccessSave, opAccessPerson, earlyPlace } from './live-access.js';
import {
  ROLES, ASSIGNABLE_ROLES, ROLE_PERMISSIONS, RANK, permissionsFor, isGrantable, WALLET_LIMITS, restrictionOf,
} from '../shared/admin-roles.js';

export const ADMIN_API_VERSION = '1.0.0';
const DAY = 86400000;
const utcDay = (t = Date.now()) => Math.floor(t / DAY);
const monthOf = (t = Date.now()) => new Date(t).toISOString().slice(0, 7);
const MAX_JSON = 64 * 1024;
const UID = /^[A-Za-z0-9_-]{1,128}$/;
const ID = /^[A-Za-z0-9_-]{1,160}$/;
const GIFT_ID = /^[a-z0-9_]{3,40}$/;
const TEAM = { uid: 'legends-team', name: 'LEGENDS' };
/**
 * The permanent OWNER of LEGENDS: the Firebase Auth UID of the @nthntjrn account. A request is
 * the owner's only when its ID token, verified against Google's signing keys, is for this UID;
 * a username, display name or email never decides it. The role lives here, in the Worker, not
 * in the database, so no adminRoles record can make another account owner or take the role
 * away, and changing the owner takes a code change and a deploy. A UID is an identifier, not
 * a credential: it is already public in usernames/{name}, and grants nothing without a
 * Google-signed token for it. firestore-wave.rules pins the same UID (legendsOwnerUid()).
 */
export const OWNER_UID = 'roEBXk6T5UYYo3P97Qy48Hg1LEC3';
const OWNER_REC = Object.freeze({ role: 'owner', permanent: true });
/** The role record that counts for `uid`: the pinned owner is always owner, and nobody else can be. */
function roleOf(uid, rec) {
  if (uid === OWNER_UID) return OWNER_REC;
  return rec && ROLES[rec.role] && rec.role !== 'owner' ? rec : null;
}
/** Every account with an admin role, the owner first. */
async function adminRecords(db) {
  const recs = (await db.query({ from: 'adminRoles', limit: 300 })).filter(r => r._id !== OWNER_UID && roleOf(r._id, r));
  return [{ ...OWNER_REC, _id: OWNER_UID }, ...recs];
}
const RTDB_SCOPES = 'https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email';
const AUTH_SCOPES = 'https://www.googleapis.com/auth/identitytoolkit';
const SECURITY_DEFAULTS = { require2fa: false, idleMinutes: 30, maxHours: 12 };

const fail = (status, code, extra = {}) => Object.assign(new Error(code), { status, code, extra });
const str = (v, n) => String(v ?? '').trim().slice(0, n);
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const sha256 = async s => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
const randToken = n => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(n)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const autoId = () => crypto.randomUUID().replace(/-/g, '').slice(0, 20);
const byDesc = f => (a, b) => num(b[f]) - num(a[f]);
const chunk = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const safeEq = (a, b) => { a = String(a); b = String(b); if (a.length !== b.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i); return x === 0; };
const liveOn = r => !!r && (r.status ? r.status === 'live' : r.isLive === true);
/** Plain, size-bounded copy for audit records. */
function small(v) {
  if (v == null) return null;
  try { const s = JSON.stringify(v); return s.length <= 4000 ? JSON.parse(s) : { truncated: true, preview: s.slice(0, 600) }; } catch { return null; }
}
/** Run tasks with at most `n` in flight. */
async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}

/* ═══════════════ Per-isolate rate limits ═══════════════ */
const LIMITS = { read: [240, 60e3], write: [60, 60e3], sensitive: [30, 600e3], auth: [12, 600e3], ping: [6, 60e3], appeal: [5, 3600e3],
  push: [90, 60e3], pushPair: [12, 60e3], pushSet: [40, 60e3], pushTest: [6, 60e3], pushLive: [120, 60e3] }; // phone notifications (push-api.js)
const REAUTH_SECONDS = 12 * 3600; // without 2FA, an admin session needs a sign-in this recent
const buckets = new Map();
function memRate(key, cls) {
  const [max, win] = LIMITS[cls]; const t = Date.now(); const k = `${key}|${cls}`;
  let b = buckets.get(k);
  if (!b || t - b.start > win) { b = { start: t, n: 0 }; buckets.set(k, b); }
  if (++b.n > max) throw fail(429, 'rate_limited', { retryAfter: Math.ceil((b.start + win - t) / 1000) });
  if (buckets.size > 5000) for (const [kk, v] of buckets) if (t - v.start > 3600e3) buckets.delete(kk);
}

/* ═══════════════ Firestore, Realtime Database and Auth access ═══════════════ */
function makeDb(env, c, H, bearer) {
  const root = H.dbRoot(env, c);
  const name = p => `${root}/${p}`;
  const fromDoc = d => ({ ...H.decFields(d.fields || {}), _id: d.name.split('/').pop(), _path: d.name.slice(root.length + 1) });
  const call = (method, path, body) => H.fs(env, c, method, path, body, bearer);
  async function getMany(paths, transaction) {
    const map = new Map(paths.map(p => [p, null]));
    for (const part of chunk([...new Set(paths)], 100)) {
      if (!part.length) continue;
      const got = await call('POST', `${root}:batchGet`, { documents: part.map(name), ...(transaction ? { transaction } : {}) });
      for (const x of got) if (x.found) map.set(x.found.name.slice(root.length + 1), fromDoc(x.found));
    }
    return map;
  }
  const db = {
    root, name,
    notices: [], // what notice() wrote: once the request has succeeded, their phones hear about it (push-api.js)
    async get(path) {
      try { return fromDoc(await call('GET', `${root}/${path}`)); } catch (e) { if (e.status === 404) return null; throw e; }
    },
    getMany,
    async list(paths) { const m = await getMany(paths); return paths.map(p => m.get(p)).filter(Boolean); },
    /** q: { from, parent?, where?, orderBy?: [[field, 'DESCENDING'|'ASCENDING']], limit?, startAfter? } */
    async query(q) {
      const parent = q.parent ? `${root}/${q.parent}` : root;
      const sq = { from: [{ collectionId: q.from }] };
      if (q.where) sq.where = q.where;
      if (q.orderBy) sq.orderBy = q.orderBy.map(([f, d]) => ({ field: { fieldPath: f }, direction: d || 'ASCENDING' }));
      if (q.limit) sq.limit = q.limit;
      if (q.startAfter) sq.startAt = { values: q.startAfter.map(v => (v && v.ref ? { referenceValue: name(v.ref) } : H.enc(v))), before: false };
      const res = await call('POST', `${parent}:runQuery`, { structuredQuery: sq });
      return res.filter(r => r.document).map(r => fromDoc(r.document));
    },
    /** Aggregations over one collection: aggs { alias: ['count'] | ['sum', field] }. One sum at a time: two fields in one
        query need an index of their own, and so does a sum with a condition on another field. */
    async agg(from, where, aggs, parent, transaction) {
      if (Object.values(aggs).filter(([kind]) => kind === 'sum').length > 1) throw new Error('one sum per query');
      const sq = { from: [{ collectionId: from }] };
      if (where) sq.where = where;
      const res = await call('POST', `${parent ? `${root}/${parent}` : root}:runAggregationQuery`, { ...(transaction ? { transaction } : {}), structuredAggregationQuery: {
        structuredQuery: sq,
        aggregations: Object.entries(aggs).map(([alias, [kind, field]]) => (kind === 'sum' ? { alias, sum: { field: { fieldPath: field } } } : { alias, count: {} })),
      } });
      const f = res.find(r => r.result)?.result?.aggregateFields || {};
      return Object.fromEntries(Object.keys(aggs).map(k => [k, f[k] ? Number(f[k].integerValue ?? f[k].doubleValue ?? 0) : 0]));
    },
    count: (from, where, parent) => db.agg(from, where, { n: ['count'] }, parent).then(r => r.n),
    /** fn(transaction) with everything it reads as of one moment. */
    async snapshot(fn) {
      const { transaction } = await call('POST', `${root}:beginTransaction`, { options: { readOnly: {} } });
      try { return await fn(transaction); } finally { await call('POST', `${root}:rollback`, { transaction }).catch(() => {}); }
    },
    async commit(writes) {
      for (const part of chunk(writes, 450)) if (part.length) await call('POST', `${root}:commit`, { writes: part });
    },
    /**
     * Adds 1 to a number and returns the new number, in one step: right however many do it at the same
     * moment, and nobody has to wait. drop: fields to remove along the way.
     */
    async count1(path, field, { mustExist = false, drop = [] } = {}) {
      const w = { update: { name: name(path), fields: {} }, updateMask: { fieldPaths: drop }, updateTransforms: [{ fieldPath: field, increment: H.enc(1) }], ...(mustExist ? { currentDocument: { exists: true } } : {}) };
      const r = await call('POST', `${root}:commit`, { writes: [w] });
      return Number(r.writeResults[0].transformResults[0].integerValue);
    },
    /** fn(D) → { writes, result }; D(path) is the document as read in the transaction (or null). */
    async tx(paths, fn) {
      const before = db.notices.length;
      for (let attempt = 0; attempt < 5; attempt++) {
        db.notices.length = before; // a second try writes its notices again
        const { transaction } = await call('POST', `${root}:beginTransaction`, {});
        const rollback = () => call('POST', `${root}:rollback`, { transaction }).catch(() => {});
        let out;
        try {
          const m = paths.length ? await getMany(paths, transaction) : new Map();
          out = await fn(p => m.get(p) ?? null);
        } catch (e) { await rollback(); throw e; }
        if (!out.writes.length) { await rollback(); return out.result; }
        try { await call('POST', `${root}:commit`, { writes: out.writes, transaction }); return out.result; }
        catch (e) {
          if (e.fsStatus === 'ABORTED') continue;
          if (e.fsStatus === 'FAILED_PRECONDITION' || e.fsStatus === 'ALREADY_EXISTS' || e.fsStatus === 'NOT_FOUND') throw fail(409, 'conflict', { detail: e.fsStatus });
          throw e;
        }
      }
      throw fail(503, 'busy');
    },
  };
  /** Write builders. mask: explicit field paths (nested 'a.b'); merge: the top-level keys of data. */
  db.set = (path, data = {}, { merge = false, mask = null, mustNotExist = false, mustExist = false, inc = {}, serverTime = [] } = {}) => {
    const w = { update: { name: name(path), fields: H.encFields(data) } };
    if (mask) w.updateMask = { fieldPaths: mask };
    else if (merge) w.updateMask = { fieldPaths: Object.keys(data) };
    if (mustNotExist) w.currentDocument = { exists: false };
    else if (mustExist) w.currentDocument = { exists: true };
    const t = [...Object.entries(inc).map(([f, n]) => ({ fieldPath: f, increment: H.enc(n) })), ...serverTime.map(f => ({ fieldPath: f, setToServerValue: 'REQUEST_TIME' }))];
    if (t.length) w.updateTransforms = t;
    return w;
  };
  db.del = path => ({ delete: name(path) });
  return db;
}
const F = (H) => ({
  op: (f, op, v) => ({ fieldFilter: { field: { fieldPath: f }, op, value: H.enc(v) } }),
  eq(f, v) { return this.op(f, 'EQUAL', v); },
  gte(f, v) { return this.op(f, 'GREATER_THAN_OR_EQUAL', v); },
  gt(f, v) { return this.op(f, 'GREATER_THAN', v); },
  lt(f, v) { return this.op(f, 'LESS_THAN', v); },
  in(f, arr) { return { fieldFilter: { field: { fieldPath: f }, op: 'IN', value: { arrayValue: { values: arr.map(x => H.enc(x)) } } } }; },
  and: (...fs) => ({ compositeFilter: { op: 'AND', filters: fs.filter(Boolean) } }),
});

function services(env, c, H) {
  const emu = H.isEmu(env);
  async function rtdb(path, { shallow = false } = {}) {
    const base = emu ? `http://${env.FIREBASE_DATABASE_EMULATOR_HOST || '127.0.0.1:9000'}` : (env.FIREBASE_DATABASE_URL || 'https://shadow-nexus-wave-default-rtdb.firebaseio.com');
    const qs = new URLSearchParams();
    if (shallow) qs.set('shallow', 'true');
    if (emu) qs.set('ns', env.FIREBASE_DATABASE_NS || 'shadow-nexus-wave-default-rtdb');
    const token = emu ? 'owner' : await H.serviceTokenFor(env, RTDB_SCOPES);
    const r = await fetch(`${base}/${path}.json?${qs}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) throw fail(502, 'rtdb_unavailable', { status: r.status });
    return r.json();
  }
  async function authAdmin(op, body) {
    const base = emu ? `http://${env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099'}/identitytoolkit.googleapis.com/v1` : 'https://identitytoolkit.googleapis.com/v1';
    const token = emu ? 'owner' : await H.serviceTokenFor(env, AUTH_SCOPES);
    const r = await fetch(`${base}/projects/${c.projectId}/accounts:${op}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw fail(r.status === 403 || r.status === 401 ? 403 : 502, 'auth_admin_unavailable', { reason: d.error?.message || `HTTP ${r.status}` });
    return d;
  }
  /** One page of the accounts (1,000), with when each signed up. */
  async function authList(next = '') {
    const base = emu ? `http://${env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099'}/identitytoolkit.googleapis.com/v1` : 'https://identitytoolkit.googleapis.com/v1';
    const token = emu ? 'owner' : await H.serviceTokenFor(env, AUTH_SCOPES);
    const r = await fetch(`${base}/projects/${c.projectId}/accounts:batchGet?${new URLSearchParams({ maxResults: '1000', ...(next ? { nextPageToken: next } : {}) })}`, { headers: { Authorization: `Bearer ${token}` } });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw fail(502, 'auth_admin_unavailable', { reason: d.error?.message || `HTTP ${r.status}` });
    return d;
  }
  return { rtdb, authAdmin, authList };
}

/* ═══════════════ TOTP (RFC 6238) two-factor sign-in ═══════════════ */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b32enc = bytes => { let bits = 0, val = 0, out = ''; for (const b of bytes) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } } if (bits) out += B32[(val << (5 - bits)) & 31]; return out; };
const b32dec = s => { const clean = String(s).toUpperCase().replace(/[^A-Z2-7]/g, ''); let bits = 0, val = 0; const out = []; for (const ch of clean) { val = (val << 5) | B32.indexOf(ch); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } } return new Uint8Array(out); };
async function hotp(secretB32, counter) {
  const key = await crypto.subtle.importKey('raw', b32dec(secretB32), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const msg = new ArrayBuffer(8); const v = new DataView(msg);
  v.setUint32(0, Math.floor(counter / 2 ** 32)); v.setUint32(4, counter >>> 0);
  const h = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg));
  const o = h[h.length - 1] & 15;
  return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0');
}
/** The time step a 6-digit code is valid for (±1 step), newer than lastStep (no replay), else null. */
async function totpStep(secret, code, lastStep = -1, t = Date.now()) {
  if (!/^\d{6}$/.test(code)) return null;
  const step = Math.floor(t / 30000);
  for (const s of [step - 1, step, step + 1]) if (s > lastStep && safeEq(await hotp(secret, s), code)) return s;
  return null;
}
export const _totpForTests = { hotp, b32enc, b32dec, totpStep };
const recoveryCode = () => { const s = b32enc(crypto.getRandomValues(new Uint8Array(7))).toLowerCase().slice(0, 10); return `${s.slice(0, 5)}-${s.slice(5)}`; };
const normRecovery = s => String(s || '').toLowerCase().replace(/[^a-z2-7]/g, '');

/* ═══════════════ Context, sessions, audit ═══════════════ */
async function securityConfig(db) {
  const d = await db.get('adminConfig/security');
  return {
    require2fa: d?.require2fa === true,
    idleMinutes: Math.min(Math.max(num(d?.idleMinutes) || SECURITY_DEFAULTS.idleMinutes, 5), 240),
    maxHours: Math.min(Math.max(num(d?.maxHours) || SECURITY_DEFAULTS.maxHours, 1), 24),
  };
}
const adminInfo = A => ({ uid: A.uid, role: A.role, label: ROLES[A.role].label, permissions: A.perms, name: A.name, username: A.username });

function audit(db, A, action, { targetType = null, targetId = null, targetUid = null, reason = null, before = null, after = null, details = null, ok = true } = {}) {
  return db.set(`adminAudit/${autoId()}`, {
    action, ok, actorUid: A.uid, actorRole: A.role || null, actorName: A.name || '', actorUsername: A.username || '',
    targetType, targetId, targetUid, reason: reason ? str(reason, 500) : null,
    before: small(before), after: small(after), details: small(details),
    session: A.sessionTag || null, ua: A.ua || '', atMs: Date.now(),
  }, { serverTime: ['at'] });
}
/** In-transaction rate limit for changes: adminRate/{uid} must be among the transaction's reads. */
function rateWrite(db, A, D, cls) {
  const [max, win] = LIMITS[cls]; const t = Date.now();
  const cur = D(`adminRate/${A.uid}`)?.[cls];
  const fresh = !cur || t - num(cur.start) > win;
  const n = fresh ? 1 : num(cur.n) + 1;
  if (n > max) throw fail(429, 'rate_limited', { retryAfter: Math.ceil((num(cur.start) + win - t) / 1000) });
  return db.set(`adminRate/${A.uid}`, { [cls]: { start: fresh ? t : num(cur.start), n } }, { mask: [cls] });
}
const deniedLog = new Map();
async function logDenied(db, A, op, why) {
  const k = `${A.uid}|${op}|${why}`; const t = Date.now();
  if (t - (deniedLog.get(k) || 0) < 600e3) return;
  deniedLog.set(k, t);
  if (deniedLog.size > 2000) deniedLog.clear();
  await db.commit([audit(db, A, 'access_denied', { details: { op, why }, ok: false })]).catch(() => {});
}
/** A notification in the Legend's own inbox, from the LEGENDS team. Their phone gets it too (phone: false = not from here). */
function notice(db, uid, { title, body = '', kind = 'admin', link = null, extra = {}, id = null, phone = true }) {
  if (phone) db.notices.push({ to: uid, type: kind, n: { title: str(title, 120), text: str(body, 600), link } });
  return db.set(`notifications/${uid}/items/${id || `adm_${autoId()}`}`, {
    type: kind, fromUid: TEAM.uid, fromName: TEAM.name, fromAvatar: '', read: false,
    title: str(title, 120), text: str(body, 600), link, ...extra,
  }, { serverTime: ['ts'] });
}

async function authenticate(env, c, H, db, request, body, op, spec) {
  const claims = await H.verify(env, c, body.idToken);
  if (!claims) throw fail(401, 'unauthenticated');
  const uid = claims.sub;
  memRate(uid, op === 'session' ? 'auth' : 'read');
  const m = await db.getMany([`adminRoles/${uid}`, `users/${uid}`]);
  const rec = roleOf(uid, m.get(`adminRoles/${uid}`)), user = m.get(`users/${uid}`);
  const A = { uid, claims, name: user?.displayName || claims.name || 'Admin', username: user?.username || user?.usernameLower || '', ua: str(request.headers.get('User-Agent'), 140) };
  if (!rec) { await logDenied(db, A, op, 'not_admin'); throw fail(403, 'not_admin'); }
  A.role = rec.role; A.perms = permissionsFor(rec); A.rec = rec;
  if (spec.session !== false) {
    const token = String(body.session || '');
    if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) throw fail(401, 'session_required');
    const hash = await sha256(token);
    const s = await db.get(`adminSessions/${hash}`);
    const t = Date.now();
    if (!s || s.uid !== uid || s.revoked || t > num(s.expiresAt) || t > num(s.idleExpiresAt)) throw fail(401, 'session_expired');
    if (s.limited === 'enroll' && !spec.limitedOk) throw fail(403, 'mfa_enrollment_required');
    A.session = s; A.sessionId = hash; A.sessionTag = hash.slice(0, 10);
    if (t - num(s.lastSeenAt) > 60e3) {
      await db.commit([db.set(`adminSessions/${hash}`, { lastSeenAt: t, idleExpiresAt: Math.min(num(s.expiresAt), t + (num(s.idleMs) || 30 * 60e3)) }, { merge: true })]).catch(() => {});
    }
  }
  if (spec.perm && !A.perms.includes(spec.perm)) { await logDenied(db, A, op, `missing ${spec.perm}`); throw fail(403, 'forbidden', { perm: spec.perm }); }
  return A;
}

/* ═══════════════ Shared checks ═══════════════ */
const needUid = v => { if (!UID.test(String(v || ''))) throw fail(400, 'bad_request', { field: 'uid' }); return String(v); };
const needId = (v, field = 'id') => { if (!ID.test(String(v || ''))) throw fail(400, 'bad_request', { field }); return String(v); };
function needReason(v, min = 5) {
  const r = str(v, 500);
  if (r.length < min) throw fail(400, 'reason_required');
  return r;
}
const handleOf = u => String(u?.username || u?.usernameLower || u?._id || '').toLowerCase();
/** Typed confirmation for operations on an account: the account's @name (or its uid when it has none). */
function confirmUser(body, u) {
  const want = handleOf(u);
  const got = String(body.confirm ?? '').trim().replace(/^@/, '').toLowerCase();
  if (!want || got !== want) throw fail(400, 'confirmation_required', { expected: want });
}
function confirmWord(body, word) {
  if (String(body.confirm ?? '').trim().toUpperCase() !== word) throw fail(400, 'confirmation_required', { expected: word });
}
/** Who may act on whom: no other admin acts on the owner's account, and only a more senior role on another admin. */
function guardTarget(A, uid, raw) {
  if (uid === OWNER_UID) { if (A.uid === OWNER_UID) return; throw fail(403, 'target_is_owner'); }
  const rec = roleOf(uid, raw);
  if (rec && A.role !== 'owner' && RANK[A.role] <= RANK[rec.role]) throw fail(403, 'target_outranks_you');
}
const notSelf = (A, uid) => { if (uid === A.uid) throw fail(400, 'cannot_target_yourself'); };
function publicUser(u) {
  if (!u) return null;
  return {
    uid: u._id, displayName: u.displayName || '', username: u.username || u.usernameLower || '', avatar: u.avatar || '',
    bio: u.bio ? String(u.bio).slice(0, 300) : '', createdAt: u.createdAt || null, lastActiveAt: u.lastActiveAt || null,
    followerCount: num(u.followerCount), followingCount: num(u.followingCount), postCount: num(u.postCount),
    giftCoinsReceived: num(u.giftCoinsReceived), isLive: !!u.isLive, isPrivate: !!u.isPrivate,
    moderation: u.moderation || null, restriction: restrictionOf(u), legacyRole: u.role || null,
  };
}
async function namesFor(db, uids) {
  const list = await db.list([...new Set(uids.filter(x => x && UID.test(x)))].map(u => `users/${u}`));
  return Object.fromEntries(list.map(u => [u._id, { name: u.displayName || '', username: u.username || u.usernameLower || '', avatar: u.avatar || '' }]));
}
/** Ending a live, as the host's own app does (services/live.js endRoom), plus who ended it and why. */
function endLiveWrites(db, room, host, why, battle, { userWrite = true } = {}) {
  if (!liveOn(room)) return [];
  const w = [
    db.set(`liveRooms/${host}`, { status: 'ended', isLive: false, seats: {}, battleId: null, battleKind: null, link: null, recording: null, endedBy: 'admin', endedReason: why }, { merge: true, serverTime: ['endedAt'] }),
    ...(userWrite ? [db.set(`users/${host}`, { isLive: false }, { merge: true })] : []),
    db.set(`liveRooms/${host}/liveMessages/${autoId()}`, { type: 'system', userId: TEAM.uid, name: TEAM.name, text: 'This live was ended by the LEGENDS team.' }, { serverTime: ['createdAt'] }),
  ];
  // A running battle ends without a winner (scores stay as the taps left them).
  if (battle && battle.status === 'active') w.push(db.set(`battles/${battle._id}`, { status: 'cancelled', cancelledBy: 'admin' }, { merge: true, serverTime: ['endedAt'] }));
  return w;
}
const reportDone = (db, A, reportId, outcome, caseId = null) => db.set(`reports/${reportId}`, {
  status: 'resolved', outcome, caseId, resolvedBy: A.uid, resolvedByName: A.name,
}, { merge: true, serverTime: ['resolvedAt'] });

/* ═══════════════ Sessions and 2FA ═══════════════ */
async function opMe({ A, db }) {
  const [sec, cfg] = await Promise.all([db.get(`adminSecurity/${A.uid}`), securityConfig(db)]);
  return { admin: adminInfo(A), mfa: { enrolled: !!sec?.totpEnabled, required: cfg.require2fa } };
}
/** Checks an authenticator or recovery code inside a transaction (no replay, lockout after 5 misses). */
async function secondFactor(db, A, code) {
  const clean = String(code || '').replace(/\s+/g, '');
  return db.tx([`adminSecurity/${A.uid}`], async D => {
    const sec = D(`adminSecurity/${A.uid}`) || {};
    const t = Date.now();
    if (num(sec.lockedUntil) > t) throw fail(429, 'mfa_locked', { retryAfter: Math.ceil((sec.lockedUntil - t) / 1000) });
    let ok = false; const patch = {};
    const step = sec.totpSecret ? await totpStep(sec.totpSecret, clean, num(sec.totpLastStep) || -1, t) : null;
    if (step != null) { ok = true; patch.totpLastStep = step; }
    else if (clean.length >= 10) {
      const h = await sha256(normRecovery(clean));
      const list = Array.isArray(sec.recoveryHashes) ? sec.recoveryHashes : [];
      if (list.includes(h)) { ok = true; patch.recoveryHashes = list.filter(x => x !== h); patch.recoveryUsedAt = t; }
    }
    if (ok) {
      patch.failures = 0; patch.lockedUntil = 0;
      return { writes: [db.set(`adminSecurity/${A.uid}`, patch, { merge: true })], result: { usedRecovery: !!patch.recoveryHashes, recoveryLeft: patch.recoveryHashes?.length } };
    }
    const fresh = t - num(sec.failStart) > 15 * 60e3;
    const failures = (fresh ? 0 : num(sec.failures)) + 1;
    const lock = failures >= 5 ? t + 15 * 60e3 : 0;
    // A wrong code is recorded (this commit), then refused (below).
    return { writes: [db.set(`adminSecurity/${A.uid}`, { failures, failStart: fresh ? t : num(sec.failStart), lockedUntil: lock }, { merge: true }),
      audit(db, A, 'mfa_failed', { details: { failures, locked: !!lock }, ok: false })], result: { failed: true, locked: !!lock } };
  }).then(r => { if (r.failed) throw fail(r.locked ? 429 : 401, r.locked ? 'mfa_locked' : 'mfa_invalid'); return r; });
}
async function opSessionStart({ A, db, body, f }) {
  const [sec, cfg] = await Promise.all([db.get(`adminSecurity/${A.uid}`), securityConfig(db)]);
  const enrolled = !!sec?.totpEnabled;
  let verified = false, recovery = null;
  // Without 2FA, the password (or Google) sign-in itself must be recent: the app asks for it again.
  const signedInAt = Number(A.claims.auth_time) || 0;
  if (!enrolled && Date.now() / 1000 - signedInAt > REAUTH_SECONDS) throw fail(401, 'reauth_required');
  if (enrolled) {
    if (!String(body.code || '').trim()) throw fail(401, 'mfa_required');
    recovery = await secondFactor(db, A, body.code);
    verified = true;
  }
  const limited = !enrolled && cfg.require2fa ? 'enroll' : null;
  const token = randToken(32), hash = await sha256(token), t = Date.now();
  const idleMs = cfg.idleMinutes * 60e3, maxMs = cfg.maxHours * 3600e3;
  // Tidy this admin's expired sessions while we're here.
  const old = await db.query({ from: 'adminSessions', where: f.eq('uid', A.uid), limit: 50 }).catch(() => []);
  const stale = old.filter(s => s.revoked || t > num(s.expiresAt) || t > num(s.idleExpiresAt));
  A.sessionTag = hash.slice(0, 10);
  await db.commit([
    db.set(`adminSessions/${hash}`, { uid: A.uid, role: A.role, name: A.name, createdAt: t, lastSeenAt: t, idleExpiresAt: t + idleMs, expiresAt: t + maxMs, idleMs, mfa: verified, limited, ua: A.ua, revoked: false }, { mustNotExist: true }),
    ...stale.slice(0, 40).map(s => db.del(`adminSessions/${s._id}`)),
    audit(db, A, 'session_start', { details: { mfa: verified, limited, recovery: recovery?.usedRecovery || false } }),
  ]);
  return { session: token, expiresAt: t + maxMs, idleMs, limited, admin: adminInfo(A), mfa: { enrolled, required: cfg.require2fa, verified, recoveryLeft: recovery?.recoveryLeft } };
}
async function opSessionEnd({ A, db }) {
  await db.commit([db.set(`adminSessions/${A.sessionId}`, { revoked: true, revokedAt: Date.now(), revokedBy: A.uid }, { merge: true }), audit(db, A, 'session_end')]);
  return { ok: true };
}
async function opSessions({ A, db, f }) {
  const all = A.perms.includes('security.manage');
  const rows = await db.query({ from: 'adminSessions', ...(all ? { orderBy: [['lastSeenAt', 'DESCENDING']], limit: 200 } : { where: f.eq('uid', A.uid), limit: 100 }) });
  const t = Date.now();
  return { sessions: rows.filter(s => !s.revoked && t < num(s.expiresAt) && t < num(s.idleExpiresAt)).sort(byDesc('lastSeenAt')).map(s => ({
    id: s._id, uid: s.uid, name: s.name || '', role: s.role, createdAt: s.createdAt, lastSeenAt: s.lastSeenAt, expiresAt: Math.min(num(s.expiresAt), num(s.idleExpiresAt)),
    mfa: !!s.mfa, limited: s.limited || null, ua: s.ua || '', current: s._id === A.sessionId,
  })) };
}
async function opSessionRevoke({ A, db, body }) {
  const id = String(body.id || '');
  if (!/^[0-9a-f]{64}$/.test(id)) throw fail(400, 'bad_request', { field: 'id' });
  const s = await db.get(`adminSessions/${id}`);
  if (!s) throw fail(404, 'not_found');
  if (s.uid !== A.uid && !A.perms.includes('security.manage')) throw fail(403, 'forbidden', { perm: 'security.manage' });
  if (s.uid === OWNER_UID && A.uid !== OWNER_UID) throw fail(403, 'target_is_owner');
  await db.commit([db.set(`adminSessions/${id}`, { revoked: true, revokedAt: Date.now(), revokedBy: A.uid }, { merge: true }),
    audit(db, A, 'session_revoke', { targetType: 'session', targetId: id.slice(0, 10), targetUid: s.uid })]);
  return { ok: true };
}
async function op2faSetup({ A, db }) {
  const sec = await db.get(`adminSecurity/${A.uid}`);
  if (sec?.totpEnabled) throw fail(409, 'already_enabled');
  const secret = b32enc(crypto.getRandomValues(new Uint8Array(20)));
  await db.commit([db.set(`adminSecurity/${A.uid}`, { pendingSecret: secret, pendingAt: Date.now() }, { merge: true })]);
  const label = encodeURIComponent(`LEGENDS:${A.username || A.uid}`);
  return { secret, uri: `otpauth://totp/${label}?secret=${secret}&issuer=LEGENDS&algorithm=SHA1&digits=6&period=30` };
}
async function op2faEnable({ A, db, body }) {
  const codes = Array.from({ length: 8 }, recoveryCode);
  const hashes = await Promise.all(codes.map(x => sha256(normRecovery(x))));
  await db.tx([`adminSecurity/${A.uid}`], async D => {
    const sec = D(`adminSecurity/${A.uid}`) || {};
    if (sec.totpEnabled) throw fail(409, 'already_enabled');
    if (!sec.pendingSecret || Date.now() - num(sec.pendingAt) > 20 * 60e3) throw fail(409, 'setup_expired');
    const step = await totpStep(sec.pendingSecret, String(body.code || '').replace(/\s+/g, ''));
    if (step == null) throw fail(401, 'mfa_invalid');
    return { writes: [
      db.set(`adminSecurity/${A.uid}`, { totpSecret: sec.pendingSecret, totpEnabled: true, totpLastStep: step, pendingSecret: null, pendingAt: 0, recoveryHashes: hashes, enabledAt: Date.now(), failures: 0, lockedUntil: 0 }, { merge: true }),
      db.set(`adminSessions/${A.sessionId}`, { mfa: true, limited: null }, { merge: true }),
      audit(db, A, '2fa_enabled'),
    ], result: null };
  });
  return { ok: true, recoveryCodes: codes };
}
async function op2faRecovery({ A, db, body }) {
  await secondFactor(db, A, body.code);
  const codes = Array.from({ length: 8 }, recoveryCode);
  const hashes = await Promise.all(codes.map(x => sha256(normRecovery(x))));
  await db.commit([db.set(`adminSecurity/${A.uid}`, { recoveryHashes: hashes }, { merge: true }), audit(db, A, '2fa_recovery_codes')]);
  return { ok: true, recoveryCodes: codes };
}
async function op2faDisable({ A, db, body }) {
  const cfg = await securityConfig(db);
  if (cfg.require2fa) throw fail(409, 'required_by_policy');
  await secondFactor(db, A, body.code);
  await db.commit([db.set(`adminSecurity/${A.uid}`, { totpEnabled: false, totpSecret: null, recoveryHashes: [], totpLastStep: 0 }, { merge: true }), audit(db, A, '2fa_disabled')]);
  return { ok: true };
}
async function op2faReset({ A, db, body, f }) {
  const uid = needUid(body.uid);
  const m = await db.getMany([`users/${uid}`, `adminRoles/${uid}`]);
  const u = m.get(`users/${uid}`), rec = roleOf(uid, m.get(`adminRoles/${uid}`));
  if (!u || !rec) throw fail(404, 'not_found');
  if (uid !== A.uid) guardTarget(A, uid, rec);
  confirmUser(body, u);
  const sessions = await db.query({ from: 'adminSessions', where: f.eq('uid', uid), limit: 100 });
  await db.commit([
    db.set(`adminSecurity/${uid}`, { totpEnabled: false, totpSecret: null, pendingSecret: null, recoveryHashes: [], totpLastStep: 0, failures: 0, lockedUntil: 0 }, { merge: true }),
    ...sessions.map(s => db.set(`adminSessions/${s._id}`, { revoked: true, revokedAt: Date.now(), revokedBy: A.uid }, { merge: true })),
    audit(db, A, '2fa_reset', { targetType: 'admin', targetId: uid, targetUid: uid, reason: str(body.reason, 300) }),
  ]);
  return { ok: true, revokedSessions: sessions.length };
}

/* ═══════════════ Dashboard and platform health ═══════════════ */
let presenceCache = null; // { at, value }
/** Who is online now: RTDB presence/{uid}.online (the Legends app and Shadow Waves both write it). */
async function presenceCounts(svc) {
  if (presenceCache && Date.now() - presenceCache.at < 20e3) return presenceCache.value;
  const all = await svc.rtdb('presence');
  let online = 0, legends = 0, total = 0;
  for (const v of Object.values(all || {})) { total++; if (v && v.online === true) { online++; if (v.app === 'legends') legends++; } }
  presenceCache = { at: Date.now(), value: { online, legends, total } };
  return presenceCache.value;
}
async function liveRoomsNow(db, f) {
  const rows = await db.query({ from: 'liveRooms', where: f.eq('status', 'live'), limit: 300 });
  const t = Date.now();
  // Same as the app (services/live.js isStale): a host who stopped sending heartbeats for 3 minutes is gone.
  return rows.map(r => ({ ...r, stale: !!r.heartbeatAt && t - num(r.heartbeatAt) > 180e3 }));
}
async function safe(p) { try { return await p; } catch (e) { return { error: e.code || e.fsStatus || e.message || 'error' }; } }
async function opDashboard({ db, f, svc }) {
  const t = Date.now(), today = utcDay(t);
  const since = ms => new Date(t - ms);
  const [registered, newToday, active7, active30, dayDoc, presence, rooms, battles, coins, earnings, gifts24, gifts7, reports, appeals, pendingAdj] = await Promise.all([
    safe(db.count('users')),
    safe(db.count('users', f.gte('createdAt', new Date(today * DAY)))),
    safe(db.count('users', f.gte('lastActiveAt', since(7 * DAY)))),
    safe(db.count('users', f.gte('lastActiveAt', since(30 * DAY)))),
    safe(db.get(`activityDays/${today}`)),
    safe(presenceCounts(svc)),
    safe(liveRoomsNow(db, f)),
    safe(db.count('battles', f.eq('status', 'active'))),
    safe(db.agg('wallets', null, { n: ['count'], coins: ['sum', 'shadowCoins'] })),
    safe(Promise.all(['availableCoins', 'lifetimeCoins'].map(k => db.agg('creatorEarnings', null, { v: ['sum', k] }))).then(([a, l]) => ({ available: a.v, lifetime: l.v }))),
    safe(giftWindow(db, f.gte('createdAt', since(DAY)))),
    safe(giftWindow(db, f.gte('createdAt', since(7 * DAY)))),
    safe(db.count('reports', f.in('status', ['open', 'pending', 'reviewing']))),
    safe(db.count('appeals', f.eq('status', 'open'))),
    safe(db.count('walletAdjustments', f.eq('status', 'pending'))),
  ]);
  const live = Array.isArray(rooms) ? rooms.filter(r => !r.stale) : null;
  const viewers = live ? await pool(live.slice(0, 60), 10, r => svc.rtdb(`livePresence/${r._id}`, { shallow: true }).then(v => Object.keys(v || {}).length).catch(() => 0)) : null;
  return {
    generatedAt: t,
    users: { registered, newToday, activeToday: dayDoc?.error ? dayDoc : num(dayDoc?.count), active7d: active7, active30d: active30, online: presence?.error ? presence : presence.online, onlineInLegends: presence?.error ? null : presence.legends },
    live: live ? { active: live.length, cohosts: live.reduce((s, r) => s + Object.keys(r.seats || {}).length, 0), viewers: viewers.reduce((a, b) => a + b, 0), battling: live.filter(r => r.battleId).length } : rooms,
    battles: { active: battles },
    coins: coins?.error ? coins : { circulation: coins.coins, wallets: coins.n, creatorAvailable: earnings?.error ? null : earnings.available, creatorLifetime: earnings?.error ? null : earnings.lifetime },
    gifts: { last24h: gifts24, last7d: gifts7 },
    moderation: { pendingReports: reports, openAppeals: appeals, pendingAdjustments: pendingAdj },
  };
}
async function giftWindow(db, where) {
  const count = await db.count('giftTransactions', where);
  if (!count) return { count, coins: 0 };
  // Needs the giftTransactions (createdAt, coinAmount) index (firestore-wave.indexes.json); without it, the count alone.
  return { count, coins: await db.agg('giftTransactions', where, { v: ['sum', 'coinAmount'] }).then(x => x.v, () => null) };
}
async function opHealth({ db, env, svc, A, H }) {
  const timed = async (name, fn) => { const t = Date.now(); try { const detail = await fn(); return { name, ok: true, ms: Date.now() - t, detail: detail ?? null }; } catch (e) { return { name, ok: false, ms: Date.now() - t, detail: e.extra?.reason || e.code || e.message }; } };
  const checks = await Promise.all([
    timed('firestore', () => db.get('siteSettings/features').then(() => 'reachable')),
    timed('realtime_database', () => svc.rtdb('presence', { shallow: true }).then(() => 'reachable')),
    timed('auth_admin', () => svc.authAdmin('lookup', { localId: [A.uid] }).then(() => 'sign-in blocking available')),
    timed('r2_storage', async () => { if (!env.BUCKET) throw new Error('BUCKET binding missing'); return 'bound'; }),
    timed('service_account', async () => { if (!H.isEmu(env) && (!env.WAVE_SA_CLIENT_EMAIL || !env.WAVE_SA_PRIVATE_KEY)) throw new Error('secrets missing'); return 'configured'; }),
    timed('turn_relay', () => relayCheck(env)),
    timed('cloud_video', async () => { const s = await db.get('siteSettings/liveVideo'); return `${VIDEO_MODES.includes(s?.mode) ? s.mode : 'off'} (${await cloudVideoCheck(env)})`; }),
    timed('gifting', () => db.get('platformSettings/gifts').then(s => (s?.enabled === false ? 'turned off' : 'on'))),
    timed('maintenance', () => db.get('siteSettings/features').then(s => (s?.maintenance ? 'ON' : 'off'))),
  ]);
  return { checks, version: ADMIN_API_VERSION, at: Date.now() };
}

/* ═══════════════ Users ═══════════════ */
async function opUsersSearch({ db, body, f, svc }) {
  const q = str(body.q, 80), filter = str(body.filter, 20) || 'all';
  let rows = [];
  if (filter === 'suspended' || filter === 'banned') rows = await db.query({ from: 'users', where: f.eq('moderation.status', filter), limit: 200 });
  else if (filter === 'live_restricted') rows = await db.query({ from: 'users', where: f.gt('moderation.liveUntil', new Date()), limit: 200 });
  else if (filter === 'admins') rows = await db.list((await adminRecords(db)).map(r => `users/${r._id}`));
  else if (!q) rows = await db.query({ from: 'users', orderBy: [['createdAt', 'DESCENDING']], limit: 120 });
  if (q) {
    const lower = q.replace(/^@/, '').toLowerCase();
    if (filter !== 'all') rows = rows.filter(u => `${u.displayNameLower || ''} ${u.usernameLower || ''} ${u._id}`.toLowerCase().includes(lower));
    else {
      const prefix = field => db.query({ from: 'users', where: f.and(f.gte(field, lower), f.lt(field, `${lower}\uf8ff`)), orderBy: [[field, 'ASCENDING']], limit: 25 });
      const tasks = [prefix('usernameLower'), prefix('displayNameLower')];
      if (/^[A-Za-z0-9_-]{20,128}$/.test(q)) tasks.push(db.get(`users/${q}`).then(u => (u ? [u] : [])));
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(q)) {
        tasks.push(svc.authAdmin('lookup', { email: [q] }).then(d => (d.users?.[0]?.localId ? db.get(`users/${d.users[0].localId}`).then(u => (u ? [u] : [])) : [])));
      }
      const seen = new Set();
      rows = (await Promise.all(tasks.map(t => t.catch(() => [])))).flat().filter(u => !seen.has(u._id) && seen.add(u._id));
    }
  }
  // The older site's unused copies stay out of the way; a restriction, the account id or the email still finds one.
  if (filter === 'all') rows = rows.filter(u => !oldSiteCopy(u) || (q && (u._id === q || q.includes('@', 1))));
  if (filter === 'all' && !q) rows = rows.slice(0, 40);
  const roles = await db.getMany(rows.map(u => `adminRoles/${u._id}`));
  return { users: rows.slice(0, 100).map(u => ({ ...publicUser(u), adminRole: roleOf(u._id, roles.get(`adminRoles/${u._id}`))?.role || null })) };
}
async function opUsersGet({ A, db, body, f, svc }) {
  const uid = needUid(body.uid);
  const m = await db.getMany([`users/${uid}`, `users/${uid}/private/account`, `wallets/${uid}`, `creatorEarnings/${uid}`, `adminRoles/${uid}`, `testEntitlements/${uid}`, `adminSecurity/${uid}`]);
  const u = m.get(`users/${uid}`);
  if (!u) throw fail(404, 'user_not_found');
  const [auth, reportsAgainst, reportsFiled, cases, appeals] = await Promise.all([
    svc.authAdmin('lookup', { localId: [uid] }).then(d => d.users?.[0] || null).catch(e => ({ error: e.extra?.reason || e.code })),
    safe(db.count('reports', f.eq('targetUid', uid))),
    safe(db.count('reports', f.eq('reporterUid', uid))),
    db.query({ from: 'moderationCases', where: f.eq('uid', uid), limit: 100 }).then(r => r.sort(byDesc('at'))).catch(() => []),
    db.query({ from: 'appeals', where: f.eq('uid', uid), limit: 20 }).then(r => r.sort(byDesc('createdAt'))).catch(() => []),
  ]);
  const rec = roleOf(uid, m.get(`adminRoles/${uid}`));
  const w = m.get(`wallets/${uid}`), e = m.get(`creatorEarnings/${uid}`);
  return {
    user: publicUser(u),
    email: m.get(`users/${uid}/private/account`)?.email || auth?.email || null,
    auth: auth && !auth.error ? {
      email: auth.email || null, emailVerified: !!auth.emailVerified, disabled: !!auth.disabled,
      createdAt: Number(auth.createdAt) || null, lastLoginAt: Number(auth.lastLoginAt) || null, lastRefreshAt: auth.lastRefreshAt ? Date.parse(auth.lastRefreshAt) : null,
      providers: (auth.providerUserInfo || []).map(p => p.providerId),
    } : { unavailable: true, reason: auth?.error || 'not found' },
    wallet: A.perms.includes('wallets.view') ? { coins: num(w?.shadowCoins), totalSpent: num(w?.totalSpent), earningsAvailable: num(e?.availableCoins), earningsLifetime: num(e?.lifetimeCoins), testCoins: m.get(`testEntitlements/${uid}`)?.unlimitedGiftCoins === true } : null,
    adminRole: rec ? { role: rec.role, label: ROLES[rec.role].label, permissions: permissionsFor(rec), twoFactor: !!m.get(`adminSecurity/${uid}`)?.totpEnabled, permanent: !!rec.permanent } : null,
    reportsAgainst, reportsFiled, cases, appeals,
  };
}
async function opUsersHistory({ A, db, body, f }) {
  const uid = needUid(body.uid);
  const q = (from, field, lim = 100) => db.query({ from, where: f.eq(field, uid), limit: lim }).catch(() => []);
  const [u, cases, audits, adjust, against, filed, appeals] = await Promise.all([
    db.get(`users/${uid}`), q('moderationCases', 'uid'), q('adminAudit', 'targetUid', 200), q('walletAdjustments', 'uid'),
    q('reports', 'targetUid'), q('reports', 'reporterUid'), q('appeals', 'uid'),
  ]);
  if (!u) throw fail(404, 'user_not_found');
  const ev = [];
  if (u.createdAt) ev.push({ at: u.createdAt, kind: 'account', title: 'Account created' });
  for (const x of cases) ev.push({ at: x.at, kind: 'case', title: `${x.type.replace(/_/g, ' ')}`, detail: x.reason, by: x.byName, until: x.until || null, id: x._id });
  for (const x of audits) ev.push({ at: x.at || x.atMs, kind: 'admin', title: x.action.replace(/_/g, ' '), detail: x.reason || '', by: x.actorName, role: x.actorRole });
  if (A.perms.includes('wallets.view')) for (const x of adjust) ev.push({ at: x.createdAt, kind: 'wallet', title: `${x.type} ${x.amount > 0 ? '+' : ''}${x.amount} coins (${x.status})`, detail: x.reason, by: x.byName });
  for (const x of against) ev.push({ at: x.createdAt, kind: 'report', title: `Reported (${x.type}): ${x.reason}`, detail: x.details || '', status: x.status });
  for (const x of filed) ev.push({ at: x.createdAt, kind: 'report_filed', title: `Filed a report (${x.type}): ${x.reason}`, status: x.status });
  for (const x of appeals) ev.push({ at: x.createdAt, kind: 'appeal', title: `Appeal (${x.status})`, detail: x.message, response: x.response || '' });
  // Audit records mirror the cases; keep both (the audit says who did what, the case what the user was told).
  return { history: ev.filter(e => e.at).sort(byDesc('at')).slice(0, 400) };
}
/** Suspend, ban and live restrictions share this: users/{uid}.moderation, a case, a notice, an audit record. */
async function restrict(ctx, kind) {
  const { A, db, body } = ctx;
  const uid = needUid(body.uid); notSelf(A, uid);
  const reason = needReason(body.reason);
  const message = str(body.message, 500);
  const days = body.days == null || body.days === '' ? null : Math.floor(Number(body.days));
  if (days != null && !(days >= 1 && days <= 3650)) throw fail(400, 'bad_request', { field: 'days' });
  if (kind === 'live' && days == null) throw fail(400, 'bad_request', { field: 'days' });
  const reportId = body.reportId && ID.test(body.reportId) ? body.reportId : null;
  const pre = await db.get(`liveRooms/${uid}`);
  const battlePath = pre?.battleId && ID.test(pre.battleId) ? `battles/${pre.battleId}` : null;
  const endNow = kind !== 'live' || body.endLive !== false;
  const caseId = autoId();
  const until = days ? new Date(Date.now() + days * DAY) : null;
  const out = await ctx.db.tx([`users/${uid}`, `adminRoles/${uid}`, `liveRooms/${uid}`, `adminRate/${A.uid}`, ...(battlePath ? [battlePath] : [])], async D => {
    const u = D(`users/${uid}`);
    if (!u) throw fail(404, 'user_not_found');
    confirmUser(body, u);
    guardTarget(A, uid, D(`adminRoles/${uid}`));
    const room = D(`liveRooms/${uid}`);
    if ((room?.battleId || null) !== (pre?.battleId || null)) throw Object.assign(fail(409, 'conflict'), { fsStatus: 'ABORTED' });
    const writes = [rateWrite(db, A, D, 'sensitive')];
    const mod = kind === 'live'
      ? [{ moderation: { liveUntil: until, liveCaseId: caseId } }, ['moderation.liveUntil', 'moderation.liveCaseId']]
      : [{ moderation: { status: kind === 'ban' ? 'banned' : 'suspended', until: kind === 'ban' ? null : until, since: new Date(), caseId, signInBlocked: false } },
        ['moderation.status', 'moderation.until', 'moderation.since', 'moderation.caseId', 'moderation.signInBlocked']];
    const ending = endNow && liveOn(room);
    if (ending) { mod[0].isLive = false; mod[1].push('isLive'); }
    writes.push(db.set(`users/${uid}`, mod[0], { mask: mod[1] }));
    const type = kind === 'ban' ? 'ban' : kind === 'live' ? 'live_restriction' : 'suspension';
    writes.push(db.set(`moderationCases/${caseId}`, { uid, type, status: 'active', reason, message, days, until, reportId, by: A.uid, byRole: A.role, byName: A.name, name: u.displayName || '', username: handleOf(u) }, { serverTime: ['at'] }));
    const titles = { ban: 'Your account has been banned', suspend: days ? `Your account is suspended for ${days} day${days === 1 ? '' : 's'}` : 'Your account is suspended', live: `You can't go live for ${days} day${days === 1 ? '' : 's'}` };
    writes.push(notice(db, uid, { title: titles[kind], body: message || 'Open LEGENDS to see why and to appeal.', kind: 'admin_action', extra: { caseId } }));
    if (ending) writes.push(...endLiveWrites(db, room, uid, type, battlePath ? D(battlePath) : null, { userWrite: false }));
    if (reportId) writes.push(reportDone(db, A, reportId, type, caseId));
    writes.push(audit(db, A, `user_${kind === 'live' ? 'live_restrict' : kind}`, { targetType: 'user', targetId: uid, targetUid: uid, reason, before: { moderation: u.moderation || null }, details: { days, caseId, endedLive: endNow && liveOn(room) } }));
    return { writes, result: { ok: true, caseId, until: until ? until.getTime() : null, endedLive: endNow && liveOn(room) } };
  });
  if (kind === 'ban' && body.blockSignIn) {
    // Also turn off sign-in (Firebase Auth) and revoke existing sessions. Needs Firebase Auth admin
    // rights on the Worker's service account; without them the ban still applies through the rules.
    try {
      await ctx.svc.authAdmin('update', { localId: uid, disableUser: true, validSince: String(Math.floor(Date.now() / 1000)) });
      await db.commit([db.set(`users/${uid}`, { moderation: { signInBlocked: true } }, { mask: ['moderation.signInBlocked'] }), db.set(`moderationCases/${caseId}`, { signInBlocked: true }, { merge: true })]);
      out.signInBlocked = true;
    } catch (e) { out.signInBlocked = false; out.signInError = e.extra?.reason || e.code; }
  }
  return out;
}
async function lift(ctx, kind) {
  const { A, db, body } = ctx;
  const uid = needUid(body.uid);
  const reason = needReason(body.reason, 3);
  const caseId = autoId();
  let wasBlocked = false;
  const res = await db.tx([`users/${uid}`, `adminRoles/${uid}`, `adminRate/${A.uid}`], async D => {
    const u = D(`users/${uid}`);
    if (!u) throw fail(404, 'user_not_found');
    guardTarget(A, uid, D(`adminRoles/${uid}`));
    const r = restrictionOf(u);
    if (kind === 'unban' && u.moderation?.status !== 'banned') throw fail(409, 'not_banned');
    if (kind === 'restore' && u.moderation?.status !== 'suspended') throw fail(409, 'not_suspended');
    if (kind === 'live' && !r.live) throw fail(409, 'not_live_restricted');
    wasBlocked = kind === 'unban' && u.moderation?.signInBlocked === true;
    const writes = [rateWrite(db, A, D, 'sensitive')];
    writes.push(kind === 'live'
      ? db.set(`users/${uid}`, { moderation: { liveUntil: null, liveCaseId: null } }, { mask: ['moderation.liveUntil', 'moderation.liveCaseId'] })
      : db.set(`users/${uid}`, { moderation: { status: 'active', until: null, caseId: null, signInBlocked: false, liftedAt: new Date() } }, { mask: ['moderation.status', 'moderation.until', 'moderation.caseId', 'moderation.signInBlocked', 'moderation.liftedAt'] }));
    const type = kind === 'unban' ? 'unban' : kind === 'live' ? 'live_restriction_lifted' : 'restore';
    const prevCase = kind === 'live' ? u.moderation?.liveCaseId : u.moderation?.caseId;
    if (prevCase && ID.test(prevCase)) writes.push(db.set(`moderationCases/${prevCase}`, { status: 'lifted', liftedBy: A.uid, liftedCaseId: caseId }, { merge: true, serverTime: ['liftedAt'] }));
    writes.push(db.set(`moderationCases/${caseId}`, { uid, type, status: 'closed', reason, by: A.uid, byRole: A.role, byName: A.name, name: u.displayName || '', username: handleOf(u), previousCaseId: prevCase || null }, { serverTime: ['at'] }));
    writes.push(notice(db, uid, { title: kind === 'live' ? 'You can go live again' : 'Your account is active again', body: str(body.message, 500) || '', kind: 'admin_action', extra: { caseId } }));
    writes.push(audit(db, A, `user_${type}`, { targetType: 'user', targetId: uid, targetUid: uid, reason, before: { moderation: u.moderation || null } }));
    return { writes, result: { ok: true, caseId } };
  });
  if (wasBlocked) {
    try { await ctx.svc.authAdmin('update', { localId: uid, disableUser: false }); res.signInRestored = true; }
    catch (e) { res.signInRestored = false; res.signInError = e.extra?.reason || e.code; }
  }
  return res;
}
async function opWarn({ A, db, body }) {
  const uid = needUid(body.uid); notSelf(A, uid);
  const reason = needReason(body.reason);
  const message = str(body.message, 500) || reason;
  const caseId = autoId();
  const reportId = body.reportId && ID.test(body.reportId) ? body.reportId : null;
  return db.tx([`users/${uid}`, `adminRoles/${uid}`, `adminRate/${A.uid}`], async D => {
    const u = D(`users/${uid}`);
    if (!u) throw fail(404, 'user_not_found');
    guardTarget(A, uid, D(`adminRoles/${uid}`));
    return { writes: [
      rateWrite(db, A, D, 'write'),
      db.set(`users/${uid}`, {}, { mask: [], inc: { 'moderation.warnings': 1 } }),
      db.set(`moderationCases/${caseId}`, { uid, type: 'warning', status: 'closed', reason, message, reportId, by: A.uid, byRole: A.role, byName: A.name, name: u.displayName || '', username: handleOf(u) }, { serverTime: ['at'] }),
      notice(db, uid, { title: 'A warning from the LEGENDS team', body: message, kind: 'admin_warning', extra: { caseId } }),
      ...(reportId ? [reportDone(db, A, reportId, 'warning', caseId)] : []),
      audit(db, A, 'user_warn', { targetType: 'user', targetId: uid, targetUid: uid, reason, details: { caseId } }),
    ], result: { ok: true, caseId, warnings: num(u.moderation?.warnings) + 1 } };
  });
}

/* ═══════════════ Roles (owner only) ═══════════════ */
async function opRolesList({ db }) {
  const recs = await adminRecords(db);
  const ids = recs.map(r => r._id);
  const [names, secs] = await Promise.all([namesFor(db, ids), db.getMany(ids.map(u => `adminSecurity/${u}`))]);
  return {
    roles: recs.map(r => ({ uid: r._id, role: r.role, label: ROLES[r.role]?.label || r.role, permissions: permissionsFor(r), custom: Array.isArray(r.permissions), permanent: !!r.permanent, grantedBy: r.permanent ? 'Permanent owner' : (r.grantedByName || r.grantedBy || 'Firebase console'), updatedAt: r.updatedAt || null, twoFactor: !!secs.get(`adminSecurity/${r._id}`)?.totpEnabled, ...(names[r._id] || {}) })),
    defaults: ROLE_PERMISSIONS,
  };
}
async function opRolesSet({ A, db, body }) {
  const uid = needUid(body.uid);
  if (uid === A.uid) throw fail(400, 'cannot_change_own_role');
  if (uid === OWNER_UID) throw fail(403, 'owner_role_permanent');
  const role = String(body.role || '');
  if (!ASSIGNABLE_ROLES.includes(role)) throw fail(400, 'bad_role');
  const permissions = role === 'super_admin' && Array.isArray(body.permissions) ? [...new Set(body.permissions.map(String))].filter(isGrantable) : null;
  return db.tx([`users/${uid}`, `adminRoles/${uid}`, `adminRate/${A.uid}`], async D => {
    const u = D(`users/${uid}`);
    if (!u) throw fail(404, 'user_not_found');
    confirmUser(body, u);
    // An owner record for anyone else counts for nothing (roleOf), so it is simply replaced.
    const cur = roleOf(uid, D(`adminRoles/${uid}`));
    if (restrictionOf(u).blocked) throw fail(409, 'account_restricted');
    const rec = { role, permissions, grantedBy: A.uid, grantedByName: A.name, name: u.displayName || '', username: handleOf(u) };
    return { writes: [
      rateWrite(db, A, D, 'sensitive'),
      db.set(`adminRoles/${uid}`, rec, { merge: true, serverTime: cur ? ['updatedAt'] : ['updatedAt', 'grantedAt'] }),
      notice(db, uid, { title: `You now have ${ROLES[role].label} access`, body: 'Open Settings → Admin Control Center. Turn on two-factor sign-in when you first open it.', kind: 'admin_role' }),
      audit(db, A, cur ? 'role_change' : 'role_grant', { targetType: 'admin', targetId: uid, targetUid: uid, before: cur ? { role: cur.role, permissions: cur.permissions || null } : null, after: { role, permissions }, reason: str(body.reason, 300) }),
    ], result: { ok: true, role, permissions: permissionsFor(rec) } };
  });
}
async function opRolesRemove({ A, db, body, f }) {
  const uid = needUid(body.uid);
  if (uid === A.uid) throw fail(400, 'cannot_change_own_role');
  if (uid === OWNER_UID) throw fail(403, 'owner_role_permanent');
  const sessions = await db.query({ from: 'adminSessions', where: f.eq('uid', uid), limit: 100 });
  return db.tx([`users/${uid}`, `adminRoles/${uid}`, `adminRate/${A.uid}`], async D => {
    const cur = D(`adminRoles/${uid}`);
    if (!cur) throw fail(404, 'not_admin');
    confirmUser(body, D(`users/${uid}`) || { _id: uid });
    return { writes: [
      rateWrite(db, A, D, 'sensitive'),
      db.del(`adminRoles/${uid}`),
      ...sessions.map(s => db.set(`adminSessions/${s._id}`, { revoked: true, revokedAt: Date.now(), revokedBy: A.uid }, { merge: true })),
      audit(db, A, 'role_remove', { targetType: 'admin', targetId: uid, targetUid: uid, before: { role: cur.role, permissions: cur.permissions || null }, reason: str(body.reason, 300) }),
    ], result: { ok: true, revokedSessions: sessions.length } };
  });
}

/* ═══════════════ Coins and wallets ═══════════════ */
const txRow = x => ({
  id: x._id, at: x.createdAt || null, senderId: x.senderId, senderName: x.senderName || '', recipientId: x.recipientId, recipientName: x.recipientName || '',
  giftId: x.giftId, giftName: x.giftName, coins: num(x.coinAmount), creatorCoins: num(x.creatorCoins), platformCoins: num(x.platformCoins), hostCoins: num(x.hostCoins), box: x.box || null,
  context: x.contentType, contextId: x.contentId, battleId: x.battleId || null, side: x.side || null, status: x.status || 'completed',
});
const adjRow = x => ({ id: x._id, uid: x.uid, name: x.name || '', username: x.username || '', type: x.type, amount: num(x.amount), before: x.before ?? null, after: x.after ?? null, reason: x.reason, userMessage: x.userMessage || '', status: x.status, by: x.by, byName: x.byName || '', byRole: x.byRole || '', at: x.createdAt || null, decidedBy: x.decidedByName || null, decidedAt: x.decidedAt || null, decisionNote: x.decisionNote || '' });
async function opWalletGet({ db, body, f }) {
  const uid = needUid(body.uid);
  const m = await db.getMany([`users/${uid}`, `wallets/${uid}`, `creatorEarnings/${uid}`, `testEntitlements/${uid}`]);
  if (!m.get(`users/${uid}`)) throw fail(404, 'user_not_found');
  const q = (from, field, lim = 300) => db.query({ from, where: f.eq(field, uid), limit: lim }).catch(() => []);
  const [sent, received, purchases, adjustments, testGifts] = await Promise.all([
    q('giftTransactions', 'senderId'), q('giftTransactions', 'recipientId'), q('coinPurchases', 'uid', 100), q('walletAdjustments', 'uid', 200),
    db.count('gifts', null, `testGiftTransactions/${uid}`).catch(() => 0),
  ]);
  const w = m.get(`wallets/${uid}`), e = m.get(`creatorEarnings/${uid}`);
  return {
    user: publicUser(m.get(`users/${uid}`)),
    wallet: { coins: num(w?.shadowCoins), totalSpent: num(w?.totalSpent), totalPromo: num(w?.totalPromo), totalCorrections: num(w?.totalCorrections), lastGiftAt: w?.lastGiftAt || null, exists: !!w },
    earnings: { available: num(e?.availableCoins), pending: num(e?.pendingCoins), lifetime: num(e?.lifetimeCoins) },
    testCoins: m.get(`testEntitlements/${uid}`)?.unlimitedGiftCoins === true, testGifts,
    sent: sent.sort(byDesc('createdAt')).slice(0, 100).map(txRow), received: received.sort(byDesc('createdAt')).slice(0, 100).map(txRow),
    totals: { sentCoins: sent.reduce((s, x) => s + num(x.coinAmount), 0), receivedCoins: received.reduce((s, x) => s + num(x.coinAmount), 0), sentCount: sent.length, receivedCount: received.length },
    purchases: purchases.sort(byDesc('createdAt')).slice(0, 50).map(p => ({ id: p._id, at: p.createdAt || p.timestamp || null, coins: num(p.coins ?? p.coinAmount ?? p.shadowCoins), usd: p.usdAmount ?? p.amount ?? null, status: p.status || '' })),
    adjustments: adjustments.sort(byDesc('createdAt')).map(adjRow),
  };
}
async function opTransactions({ db, body }) {
  const kind = ['gifts', 'adjustments', 'purchases'].includes(body.kind) ? body.kind : 'gifts';
  const limit = Math.min(Math.max(Math.floor(Number(body.limit) || 60), 1), 200);
  const from = { gifts: 'giftTransactions', adjustments: 'walletAdjustments', purchases: 'coinPurchases' }[kind];
  const rows = await db.query({ from, orderBy: [['createdAt', 'DESCENDING']], limit });
  return { kind, rows: kind === 'gifts' ? rows.map(txRow) : kind === 'adjustments' ? rows.map(adjRow) : rows.map(p => ({ id: p._id, uid: p.uid, at: p.createdAt || null, coins: num(p.coins ?? p.coinAmount ?? p.shadowCoins), usd: p.usdAmount ?? p.amount ?? null, status: p.status || '' })) };
}
/** Applies one adjustment inside a transaction (shared by adjust and approve). */
function applyAdjustment(db, A, D, adj, adjId, { approval = null } = {}) {
  const wallet = D(`wallets/${adj.uid}`);
  const before = num(wallet?.shadowCoins), after = before + adj.amount;
  if (after < 0) throw fail(409, 'insufficient_balance', { balance: before });
  const writes = [
    db.set(`wallets/${adj.uid}`, { uid: adj.uid, shadowCoins: after }, { merge: true, serverTime: ['updatedAt'], inc: adj.type === 'promo' ? { totalPromo: adj.amount } : { totalCorrections: adj.amount } }),
    db.set(`walletAdjustments/${adjId}`, { ...adj, status: 'applied', before, after, ...(approval || {}) }, approval ? { merge: true, serverTime: ['decidedAt'] } : { serverTime: ['createdAt'] }),
  ];
  const coins = Math.abs(adj.amount).toLocaleString('en-US');
  writes.push(notice(db, adj.uid, adj.type === 'promo'
    ? { title: `You received ${coins} Shadow Coins`, body: adj.userMessage || 'A gift from the LEGENDS team.', kind: 'admin_coins', extra: { coins: adj.amount } }
    : { title: `Your coin balance was corrected (${adj.amount > 0 ? '+' : '−'}${coins})`, body: adj.userMessage || 'Contact support if you have questions.', kind: 'admin_coins', extra: { coins: adj.amount } }));
  return { writes, before, after };
}
async function opWalletAdjust({ A, db, body }) {
  const uid = needUid(body.uid);
  const type = body.type === 'promo' ? 'promo' : body.type === 'correction' ? 'correction' : null;
  if (!type) throw fail(400, 'bad_request', { field: 'type' });
  if (!A.perms.includes(type === 'promo' ? 'wallets.promo' : 'wallets.correct')) throw fail(403, 'forbidden', { perm: type === 'promo' ? 'wallets.promo' : 'wallets.correct' });
  const amount = Number(body.amount);
  if (!Number.isInteger(amount) || amount === 0 || Math.abs(amount) > WALLET_LIMITS.maxPerOp || (type === 'promo' && amount < 0)) throw fail(400, 'bad_amount');
  const reason = needReason(body.reason);
  if (String(body.confirm ?? '').trim().replace(/[+,\s]/g, '') !== String(amount)) throw fail(400, 'confirmation_required', { expected: String(amount) });
  const owner = A.role === 'owner';
  const day = utcDay();
  const id = autoId();
  return db.tx([`users/${uid}`, `wallets/${uid}`, `adminRate/${A.uid}`, `adminLimits/${A.uid}_${day}`], async D => {
    const u = D(`users/${uid}`);
    if (!u) throw fail(404, 'user_not_found');
    const lim = D(`adminLimits/${A.uid}_${day}`);
    const overOp = type === 'promo' ? amount > WALLET_LIMITS.promoPerOp : Math.abs(amount) > WALLET_LIMITS.correctionPerOp;
    const overDay = type === 'promo' && num(lim?.promo) + amount > WALLET_LIMITS.promoPerDay;
    const adj = { uid, type, amount, reason, userMessage: str(body.userMessage, 300), by: A.uid, byName: A.name, byRole: A.role, name: u.displayName || '', username: handleOf(u) };
    const writes = [rateWrite(db, A, D, 'sensitive')];
    if (!owner && (overOp || overDay)) {
      // Above this admin's limit: it waits for the owner's approval; nothing changes yet.
      writes.push(db.set(`walletAdjustments/${id}`, { ...adj, status: 'pending', limit: overOp ? 'per_operation' : 'per_day' }, { serverTime: ['createdAt'] }));
      writes.push(audit(db, A, 'wallet_adjust_requested', { targetType: 'wallet', targetId: uid, targetUid: uid, reason, details: { id, type, amount, limit: overOp ? 'per_operation' : 'per_day' } }));
      return { writes, result: { ok: true, pending: true, id } };
    }
    const r = applyAdjustment(db, A, D, adj, id);
    writes.push(...r.writes);
    if (type === 'promo') writes.push(db.set(`adminLimits/${A.uid}_${day}`, { uid: A.uid, day }, { merge: true, inc: { promo: amount } }));
    writes.push(audit(db, A, `wallet_${type}`, { targetType: 'wallet', targetId: uid, targetUid: uid, reason, before: { coins: r.before }, after: { coins: r.after }, details: { id, amount } }));
    return { writes, result: { ok: true, pending: false, id, before: r.before, after: r.after } };
  });
}
async function opWalletPending({ db, f }) {
  const rows = await db.query({ from: 'walletAdjustments', where: f.eq('status', 'pending'), limit: 200 });
  return { rows: rows.sort(byDesc('createdAt')).map(adjRow) };
}
async function opWalletDecide({ A, db, body }) {
  const id = needId(body.id);
  const approve = body.approve === true;
  const note = str(body.note, 300);
  const pre = await db.get(`walletAdjustments/${id}`);
  if (!pre) throw fail(404, 'not_found');
  return db.tx([`walletAdjustments/${id}`, `wallets/${pre.uid}`, `adminRate/${A.uid}`], async D => {
    const adj = D(`walletAdjustments/${id}`);
    if (!adj || adj.status !== 'pending') throw fail(409, 'not_pending');
    if (adj.by === A.uid) throw fail(403, 'cannot_approve_own_request');
    const decided = { decidedBy: A.uid, decidedByName: A.name, decisionNote: note };
    const writes = [rateWrite(db, A, D, 'sensitive')];
    let result = { ok: true, approved: approve };
    if (approve) {
      const clean = { uid: adj.uid, type: adj.type, amount: num(adj.amount), reason: adj.reason, userMessage: adj.userMessage || '', by: adj.by, byName: adj.byName, byRole: adj.byRole, name: adj.name || '', username: adj.username || '' };
      const r = applyAdjustment(db, A, D, clean, id, { approval: decided });
      writes.push(...r.writes);
      result = { ...result, before: r.before, after: r.after };
    } else writes.push(db.set(`walletAdjustments/${id}`, { status: 'rejected', ...decided }, { merge: true, serverTime: ['decidedAt'] }));
    writes.push(notice(db, adj.by, { title: `Coin adjustment ${approve ? 'approved' : 'rejected'}`, body: `${adj.type} of ${adj.amount} coins for @${adj.username || adj.uid}${note ? `: ${note}` : ''}`, kind: 'admin_info' }));
    writes.push(audit(db, A, approve ? 'wallet_adjust_approved' : 'wallet_adjust_rejected', { targetType: 'wallet', targetId: adj.uid, targetUid: adj.uid, reason: note || null, details: { id, type: adj.type, amount: adj.amount, requestedBy: adj.byName } }));
    return { writes, result };
  });
}

/* ═══════════════ Gifts ═══════════════ */
const GIFT_FIELDS = ['name', 'coins', 'enabled', 'category', 'tier', 'order', 'image', 'animation', 'description'];
async function opGiftsList({ db, f }) {
  const [docs, cats] = await Promise.all([db.query({ from: 'giftCatalog', limit: 300 }), db.get('siteSettings/giftCategories')]);
  const byId = new Map(docs.map(d => [d._id, d]));
  const builtIn = GIFTS.map((g, i) => { const o = byId.get(g.id) || {}; return { ...g, builtIn: true, name: o.name || g.name, coins: typeof o.coins === 'number' && o.coins > 0 ? o.coins : g.coins, defaultCoins: g.coins, enabled: o.enabled !== false, category: o.category || '', order: typeof o.order === 'number' ? o.order : i, image: o.image || '', animation: o.animation || '', description: o.description || '' }; });
  const custom = docs.filter(d => d.custom === true && !GIFTS.some(g => g.id === d._id) && !d.deleted).map(d => ({ id: d._id, builtIn: false, name: d.name, coins: num(d.coins), enabled: d.enabled !== false, category: d.category || '', tier: num(d.tier) || 1, order: typeof d.order === 'number' ? d.order : 100, image: d.image || '', animation: d.animation || '', description: d.description || '', createdAt: d.createdAt || null }));
  const gifts = [...builtIn, ...custom].sort((a, b) => a.order - b.order);
  const sent = await pool(gifts, 8, g => db.count('giftTransactions', f.eq('giftId', g.id)).catch(() => null));
  gifts.forEach((g, i) => { g.sent = sent[i]; });
  return { gifts, categories: Array.isArray(cats?.list) ? cats.list : [] };
}
const assetOk = (v, kind) => !v || (typeof v === 'string' && v.length <= 600 && /^https:\/\/[^\s"'<>]+$|^http:\/\/127\.0\.0\.1:\d+\/[^\s"'<>]+$/.test(v) && (kind !== 'any'));
async function opGiftSave({ A, db, body, env, H }) {
  const isNew = !body.id;
  const name = str(body.name, 40);
  if (name.length < 2) throw fail(400, 'bad_request', { field: 'name' });
  const coins = Math.floor(Number(body.coins));
  if (!(coins >= 1 && coins <= 100000)) throw fail(400, 'bad_request', { field: 'coins' });
  const id = isNew ? (str(body.newId, 40).toLowerCase() || name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40)) : String(body.id);
  if (!GIFT_ID.test(id)) throw fail(400, 'bad_request', { field: 'id' });
  const builtIn = GIFTS.find(g => g.id === id);
  const image = str(body.image, 600), animation = str(body.animation, 600);
  for (const [k, v] of [['image', image], ['animation', animation]]) if (v && !assetOk(v)) throw fail(400, 'bad_request', { field: k });
  if (!builtIn && !image) throw fail(400, 'image_required');
  const category = str(body.category, 30).toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const tier = Math.min(Math.max(Math.floor(Number(body.tier) || 1), 1), 3);
  const order = Number.isFinite(Number(body.order)) ? Math.floor(Number(body.order)) : (builtIn ? GIFTS.indexOf(builtIn) : 100);
  const data = { name, coins, enabled: body.enabled !== false, category, order, image, animation, description: str(body.description, 120) };
  return db.tx([`giftCatalog/${id}`, `adminRate/${A.uid}`], async D => {
    const cur = D(`giftCatalog/${id}`);
    if (isNew && (builtIn || (cur && !cur.deleted))) throw fail(409, 'gift_exists');
    if (!isNew && !builtIn && (!cur || !cur.custom || cur.deleted)) throw fail(404, 'not_found');
    const doc = builtIn ? data : { ...data, tier, custom: true, deleted: false };
    return { writes: [
      rateWrite(db, A, D, 'write'),
      db.set(`giftCatalog/${id}`, { ...doc, updatedBy: A.uid }, { merge: true, serverTime: isNew ? ['createdAt', 'updatedAt'] : ['updatedAt'] }),
      audit(db, A, isNew ? 'gift_create' : 'gift_update', { targetType: 'gift', targetId: id, before: cur ? Object.fromEntries(GIFT_FIELDS.map(k => [k, cur[k] ?? null])) : builtIn ? { coins: builtIn.coins, name: builtIn.name } : null, after: data }),
    ], result: { ok: true, id } };
  });
}
async function opGiftDelete({ A, db, body }) {
  const id = String(body.id || '');
  if (!GIFT_ID.test(id)) throw fail(400, 'bad_request', { field: 'id' });
  if (GIFTS.some(g => g.id === id)) throw fail(409, 'built_in_gift'); // built-in gifts can be turned off, not deleted
  confirmWord(body, id.toUpperCase());
  return db.tx([`giftCatalog/${id}`, `adminRate/${A.uid}`], async D => {
    const cur = D(`giftCatalog/${id}`);
    if (!cur || !cur.custom || cur.deleted) throw fail(404, 'not_found');
    // Kept as deleted (past transactions name it); it can no longer be sent or shown.
    return { writes: [rateWrite(db, A, D, 'sensitive'), db.set(`giftCatalog/${id}`, { deleted: true, enabled: false, deletedBy: A.uid }, { merge: true, serverTime: ['deletedAt'] }),
      audit(db, A, 'gift_delete', { targetType: 'gift', targetId: id, before: { name: cur.name, coins: cur.coins } })], result: { ok: true } };
  });
}
async function opGiftCategories({ A, db, body }) {
  const list = (Array.isArray(body.categories) ? body.categories : []).slice(0, 12).map((x, i) => ({
    id: str(x.id || x.name, 30).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, ''), name: str(x.name, 24), order: i,
  })).filter(x => x.id && x.name);
  if (new Set(list.map(x => x.id)).size !== list.length) throw fail(400, 'duplicate_category');
  const before = await db.get('siteSettings/giftCategories');
  await db.commit([db.set('siteSettings/giftCategories', { list, updatedBy: A.uid }, { merge: true, serverTime: ['updatedAt'] }),
    audit(db, A, 'gift_categories', { targetType: 'settings', targetId: 'giftCategories', before: before?.list || [], after: list })]);
  return { ok: true, categories: list };
}
const ASSET_TYPES = {
  image: { 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/jpeg': 'jpg' },
  animation: { 'video/webm': 'webm', 'video/mp4': 'mp4', 'image/gif': 'gif', 'image/webp': 'webp', 'image/png': 'png' },
};
async function opGiftUpload({ A, db, env, form, request }) {
  if (!env.BUCKET) throw fail(503, 'not_configured');
  const kind = form.get('kind') === 'animation' ? 'animation' : 'image';
  const file = form.get('file');
  if (!file || typeof file === 'string') throw fail(400, 'no_file');
  const type = String(file.type || '').split(';')[0].trim().toLowerCase();
  const ext = ASSET_TYPES[kind][type];
  if (!ext) throw fail(415, 'unsupported_type', { allowed: Object.keys(ASSET_TYPES[kind]) });
  if (file.size > (kind === 'image' ? 2 : 8) * 1024 * 1024) throw fail(413, 'too_large');
  const key = `legends/gifts/assets/${Date.now()}_${autoId().slice(0, 12)}.${ext}`;
  await env.BUCKET.put(key, await file.arrayBuffer(), { httpMetadata: { contentType: type, cacheControl: 'public, max-age=31536000, immutable' }, customMetadata: { uploaderUid: A.uid, app: 'legends', folder: 'gifts' } });
  await db.commit([audit(db, A, 'gift_asset_upload', { targetType: 'gift_asset', targetId: key, details: { kind, type, size: file.size } })]);
  return { url: `${new URL(request.url).origin}/${key}`, key, kind, type };
}

/* ═══════════════ Livestreams and battles ═══════════════ */
function roomRow(r, names, viewers) {
  const seats = Object.keys(r.seats || {});
  return {
    host: r._id, hostName: r.hostName || names[r._id]?.name || '', hostUsername: names[r._id]?.username || '', title: r.title || '', category: r.category || '',
    startedAt: r.startedAt || null, heartbeatAt: r.heartbeatAt || null, stale: !!r.stale, viewers: viewers ?? null, viewerCounter: num(r.viewers),
    cohosts: seats.map(u => ({ uid: u, name: r.seats[u]?.name || names[u]?.name || '', username: names[u]?.username || '' })),
    battleId: r.battleId || null, battleKind: r.battleKind || null, giftCount: num(r.giftCount), flames: num(r.flames),
    link: r.link?.with || r.link?.uid || (typeof r.link === 'string' ? r.link : null), recording: r.recording?.state || null, layout: r.layout || null,
  };
}
async function opLiveList({ db, f, svc }) {
  const rooms = await liveRoomsNow(db, f);
  const [names, viewers, openReports] = await Promise.all([
    namesFor(db, rooms.flatMap(r => [r._id, ...Object.keys(r.seats || {})])),
    pool(rooms, 10, r => svc.rtdb(`livePresence/${r._id}`, { shallow: true }).then(v => Object.keys(v || {}).length).catch(() => null)),
    db.query({ from: 'reports', where: f.eq('type', 'live'), limit: 300 }).catch(() => []),
  ]);
  const open = r => ['open', 'pending', 'reviewing'].includes(r.status);
  return { lives: rooms.map((r, i) => ({ ...roomRow(r, names, viewers[i]), reports: openReports.filter(x => open(x) && String(x.targetId || '').split('/')[0] === r._id).length })).sort((a, b) => num(b.viewers) - num(a.viewers)) };
}
/** How well the phones in the running lives keep up (RTDB liveHealth, services/phone-health.js), the worst first. */
async function opLiveHealth({ db, f, svc }) {
  const rooms = (await liveRoomsNow(db, f)).filter(r => !r.stale).slice(0, 60), t = Date.now(), order = ['bad', 'busy', 'ok'];
  const all = await pool(rooms, 10, r => svc.rtdb(`liveHealth/${r._id}`).catch(() => null));
  const found = rooms.flatMap((r, i) => Object.entries(all[i] || {}).filter(([, v]) => v && order.includes(v.s) && t - num(v.at) < 150e3).map(([uid, v]) => ({ uid, r, v })));
  found.sort((a, b) => order.indexOf(a.v.s) - order.indexOf(b.v.s) || (b.v.role !== 'viewer') - (a.v.role !== 'viewer'));
  const top = found.slice(0, 300), names = await namesFor(db, [...new Set(top.flatMap(x => [x.uid, x.r._id]))]);
  const nm = u => names[u] || {};
  return { lives: rooms.length, phones: top.map(({ uid, r, v }) => ({
    uid, name: nm(uid).name || '', username: nm(uid).username || '', host: r._id, hostName: r.hostName || nm(r._id).name || '',
    s: v.s, role: uid === r._id ? 'host' : r.seats?.[uid] ? 'guest' : 'viewer', cams: num(v.cams), out: num(v.out), light: v.light === true,
    chg: typeof v.chg === 'boolean' ? v.chg : null, stageMs: v.role === 'viewer' ? null : num(v.stage) + Math.max(0, t - num(v.at)),
  })) };
}
async function opLiveGet({ db, body, f, svc }) {
  const host = needUid(body.host);
  const r = await db.get(`liveRooms/${host}`);
  if (!r) throw fail(404, 'not_found');
  const [battle, chat, reports, viewers, names] = await Promise.all([
    r.battleId && ID.test(r.battleId) ? db.get(`battles/${r.battleId}`) : null,
    db.query({ parent: `liveRooms/${host}`, from: 'liveMessages', orderBy: [['createdAt', 'DESCENDING']], limit: 60 }).catch(() => []),
    db.query({ from: 'reports', where: f.eq('targetUid', host), limit: 100 }).catch(() => []),
    svc.rtdb(`livePresence/${host}`).catch(() => null),
    namesFor(db, [host, ...Object.keys(r.seats || {})]),
  ]);
  const watching = Object.entries(viewers || {}).map(([uid, v]) => ({ uid, name: v?.name || '', at: v?.at || null }));
  return {
    live: { ...roomRow({ ...r, stale: !!r.heartbeatAt && Date.now() - num(r.heartbeatAt) > 180e3 }, names, watching.length), status: r.status || (r.isLive ? 'live' : 'ended'), endedBy: r.endedBy || null, mutedUids: r.mutedUids || [] },
    viewers: watching.slice(0, 200),
    battle: battle ? battleRow(battle, {}) : null,
    chat: chat.map(m => ({ id: m._id, type: m.type || 'chat', userId: m.userId, name: m.name || '', text: m.text || '', at: m.createdAt || null, giftName: m.giftName || null })),
    reports: reports.filter(x => x.type === 'live').sort(byDesc('createdAt')).map(reportRow),
  };
}
async function opLiveEnd({ A, db, body }) {
  const host = needUid(body.host);
  const reason = needReason(body.reason);
  const pre = await db.get(`liveRooms/${host}`);
  if (!liveOn(pre)) throw fail(409, 'not_live');
  const battlePath = pre.battleId && ID.test(pre.battleId) ? `battles/${pre.battleId}` : null;
  const caseId = autoId();
  return db.tx([`liveRooms/${host}`, `users/${host}`, `adminRoles/${host}`, `adminRate/${A.uid}`, ...(battlePath ? [battlePath] : [])], async D => {
    const room = D(`liveRooms/${host}`), u = D(`users/${host}`);
    if (!liveOn(room)) throw fail(409, 'not_live');
    if ((room.battleId || null) !== (pre.battleId || null)) throw Object.assign(fail(409, 'conflict'), { fsStatus: 'ABORTED' });
    confirmUser(body, u || { _id: host });
    guardTarget(A, host, D(`adminRoles/${host}`));
    return { writes: [
      rateWrite(db, A, D, 'sensitive'),
      ...endLiveWrites(db, room, host, 'ended_by_admin', battlePath ? D(battlePath) : null),
      db.set(`moderationCases/${caseId}`, { uid: host, type: 'live_ended', status: 'closed', reason, message: str(body.message, 500), by: A.uid, byRole: A.role, byName: A.name, name: u?.displayName || '', username: handleOf(u || { _id: host }), liveTitle: room.title || '' }, { serverTime: ['at'] }),
      notice(db, host, { title: 'Your live was ended by the LEGENDS team', body: str(body.message, 500) || 'It broke the community rules. You can go live again.', kind: 'admin_action', extra: { caseId } }),
      ...(body.reportId && ID.test(body.reportId) ? [reportDone(db, A, body.reportId, 'live_ended', caseId)] : []),
      audit(db, A, 'live_end', { targetType: 'live', targetId: host, targetUid: host, reason, details: { title: room.title || '', cohosts: Object.keys(room.seats || {}).length, battleId: room.battleId || null, caseId } }),
    ], result: { ok: true, caseId } };
  });
}
/** Three or four lives (kind 'hosts') read like a stage battle where everyone is their own team. */
const asStage = b => (b.kind !== 'hosts' ? b : { ...b, kind: 'stage', format: `${(b.participants || []).length} hosts`, points: b.scores || {},
  teamOf: Object.fromEntries((b.participants || []).map((u, i) => [u, `t${i}`])), scores: Object.fromEntries((b.participants || []).map((u, i) => [`t${i}`, b.scores?.[u] || 0])),
  winner: (b.participants || []).includes(b.winner) ? `t${b.participants.indexOf(b.winner)}` : b.winner });
function battleRow(raw, names) {
  const b = asStage(raw);
  const nm = u => names[u]?.name || b.names?.[u] || '';
  const stage = b.kind === 'stage';
  const people = stage ? (b.participants || []) : [b.a, b.b].filter(Boolean);
  const teams = {};
  if (stage) for (const u of people) { const t = String(b.teamOf?.[u] ?? ''); (teams[t] ||= []).push({ uid: u, name: nm(u), taps: num(b.points?.[u]) }); }
  return {
    id: b._id, kind: stage ? 'stage' : 'duel', status: b.status, format: b.format || (stage ? '' : '1v1'), room: b.room || null,
    startsAt: b.startsAt || null, endsAt: b.endsAt || null, durationSec: num(b.durationSec), createdAt: b.createdAt || null, round: num(b.round) || 1,
    participants: people.map(u => ({ uid: u, name: nm(u), username: names[u]?.username || '', team: stage ? String(b.teamOf?.[u] ?? '') : u === b.a ? 'A' : 'B', taps: stage ? num(b.points?.[u]) : null })),
    teams: stage ? Object.entries(teams).map(([t, members]) => ({ team: t, members, taps: num(b.scores?.[`t${t}`] ?? b.scores?.[t]) })) : [{ team: 'A', taps: num(b.scoreA), members: [{ uid: b.a, name: nm(b.a) }] }, { team: 'B', taps: num(b.scoreB), members: [{ uid: b.b, name: nm(b.b) }] }],
    scores: stage ? b.scores || {} : { A: num(b.scoreA), B: num(b.scoreB) }, winner: b.winner ?? null, cancelledBy: b.cancelledBy || null,
  };
}
async function opBattlesList({ db, body, f }) {
  const active = body.status !== 'recent';
  const rows = active ? await db.query({ from: 'battles', where: f.eq('status', 'active'), limit: 100 }) : await db.query({ from: 'battles', orderBy: [['createdAt', 'DESCENDING']], limit: Math.min(Math.max(Math.floor(Number(body.limit) || 60), 1), 200) });
  const names = await namesFor(db, rows.flatMap(b => (b.kind === 'duel' || !b.kind ? [b.a, b.b] : b.participants || [])));
  return { battles: rows.sort(byDesc('createdAt')).map(b => battleRow(b, names)), scoring: 'taps_only' };
}
async function opBattleGet({ db, body, f }) {
  const id = needId(body.id);
  const b = await db.get(`battles/${id}`);
  if (!b) throw fail(404, 'not_found');
  const [names, gifts] = await Promise.all([
    namesFor(db, b.kind === 'duel' || !b.kind ? [b.a, b.b] : b.participants || []),
    db.query({ from: 'giftTransactions', where: f.eq('battleId', id), limit: 300 }).catch(() => []),
  ]);
  return { battle: battleRow(b, names), gifts: { count: gifts.length, coins: gifts.reduce((s, g) => s + num(g.coinAmount), 0), rows: gifts.sort(byDesc('createdAt')).slice(0, 50).map(txRow), note: 'Gifts never count toward battle scores. Scores are viewers\' taps only.' } };
}

/**
 * Clears the battle history (owner only, no undo): every finished battle and every Legend's battle records. Not the
 * lives, posts, followers, gifts, coins or earnings, and a gift's record keeps the id of its battle.
 * preview: only counts. Otherwise one step of at most RESET_STEP battles and records; the app calls again until done.
 */
const RESET_STEP = 200;
const pathId = x => typeof x === 'string' && ID.test(x);
async function opBattlesReset({ A, db, body, f }) {
  if (A.role !== 'owner') throw fail(403, 'forbidden');
  const t = Date.now();
  // On now: a battle whose time isn't up (or whose last taps are still being counted), or a live with a battle or its
  // invitations on screen. Battles and lives left behind by a crash don't count.
  const running = b => b.status === 'active' && num(b.endsAt) > t - 60e3;
  const [active, lives] = await Promise.all([
    db.query({ from: 'battles', where: f.eq('status', 'active'), limit: 300 }),
    db.query({ from: 'liveRooms', where: f.eq('status', 'live'), limit: 300 }),
  ]);
  const on = active.filter(running).length || lives.filter(r => (r.battleId || r.battleLobby) && num(r.heartbeatAt) > t - 180e3).length;
  if (body.preview === true) {
    const [battles, records] = await Promise.all([db.count('battles'), db.count('battleStats')]);
    return { battles, records, running: on };
  }
  confirmWord(body, 'CLEAR');
  memRate(A.uid, 'write');
  if (on) throw fail(409, 'battle_running');
  const [battles, records] = await Promise.all([db.query({ from: 'battles', limit: RESET_STEP }), db.query({ from: 'battleStats', limit: RESET_STEP })]);
  // An invitation sent a moment ago may be about to start.
  const gone = battles.filter(b => !(b.status === 'invited' && num(b.createdAt) > t - 600e3));
  const people = [...new Set([...records.map(r => r._id), ...gone.flatMap(b => [b.a, b.b, ...(Array.isArray(b.participants) ? b.participants : [])])])].filter(pathId);
  // The records first: if a step stops half way, the battles that name the people are still there for the next one.
  await db.commit(people.flatMap(u => [db.del(`battleStats/${u}/modes/guests`), db.del(`battleStats/${u}`)]));
  await db.commit([...gone.map(b => db.del(b._path)), ...(gone.length || records.length ? [audit(db, A, 'battles_reset', { targetType: 'battles', details: { battles: gone.length, records: records.length } })] : [])]);
  return { ok: true, battles: gone.length, records: records.length, done: !(gone.length && battles.length === RESET_STEP) && records.length < RESET_STEP };
}

/* ═══════════════ Moderation: reports, content, cases, appeals ═══════════════ */
const OPEN = ['open', 'pending', 'reviewing'];
/** An app problem: what the person's phone said about itself (written by the app, so only short text is passed on). */
const aboutOf = a => (a && typeof a === 'object' ? Object.fromEntries(['phone', 'version', 'app', 'where', 'net'].map(k => [k, str(a[k], 120)])) : null);
function reportRow(r) {
  return { ...(r.type === 'problem' ? { about: aboutOf(r.about) } : {}), id: r._id, type: r.type || 'unknown', targetId: r.targetId || null, targetUid: r.targetUid || null, reason: r.reason || '', details: r.details || '', reporterUid: r.reporterUid || null, status: OPEN.includes(r.status) ? 'open' : r.status || 'open', rawStatus: r.status || null, createdAt: r.createdAt || null, outcome: r.outcome || null, resolvedByName: r.resolvedByName || null, resolvedAt: r.resolvedAt || null, note: r.note || '', app: r.app || 'wave' };
}
async function opReportsList({ db, body, f }) {
  const status = ['open', 'resolved', 'dismissed', 'all'].includes(body.status) ? body.status : 'open';
  const type = str(body.type, 20);
  const rows = status === 'open' ? await db.query({ from: 'reports', where: f.in('status', OPEN), limit: 400 })
    : status === 'all' ? await db.query({ from: 'reports', orderBy: [['createdAt', 'DESCENDING']], limit: 300 })
    : await db.query({ from: 'reports', where: f.eq('status', status), limit: 300 });
  const list = rows.filter(r => !type || r.type === type || (type === 'post' && r.type === 'clip')).sort(byDesc('createdAt')).slice(0, 300);
  const names = await namesFor(db, list.flatMap(r => [r.reporterUid, r.targetUid]));
  const counts = {};
  for (const r of rows) counts[r.type || 'unknown'] = (counts[r.type || 'unknown'] || 0) + 1;
  return { reports: list.map(r => ({ ...reportRow(r), reporter: names[r.reporterUid] || null, target: names[r.targetUid] || null })), counts };
}
/** What a report points at, read for the moderator (only what's needed to decide). */
async function reportTarget(db, r) {
  const [a, b] = String(r.targetId || '').split('/');
  try {
    if ((r.type === 'post' || r.type === 'clip') && ID.test(a || '')) {
      const p = await db.get(`videos/${a}`);
      return p && { kind: 'post', id: a, caption: p.caption || p.title || '', mediaType: p.mediaType || 'video', thumbnailUrl: p.thumbnailUrl || '', videoUrl: p.videoUrl || '', photoUrls: p.photoUrls || [], status: p.status || 'published', creatorId: p.creatorId, flames: num(p.flames), comments: num(p.comments) };
    }
    if (r.type === 'comment' && ID.test(a || '') && ID.test(b || '')) {
      const cm = await db.get(`videos/${a}/comments/${b}`);
      return cm ? { kind: 'comment', postId: a, id: b, text: cm.text || '', authorId: cm.authorId } : { kind: 'comment', postId: a, id: b, missing: true };
    }
    if (r.type === 'live' && UID.test(a || '')) {
      if (b && ID.test(b)) { const m = await db.get(`liveRooms/${a}/liveMessages/${b}`); return m ? { kind: 'live_message', host: a, id: b, text: m.text || '', userId: m.userId } : { kind: 'live_message', host: a, id: b, missing: true }; }
      const room = await db.get(`liveRooms/${a}`);
      return room && { kind: 'live', host: a, title: room.title || '', status: room.status || (room.isLive ? 'live' : 'ended') };
    }
    if (r.type === 'user' && UID.test(a || '')) return { kind: 'user', user: publicUser(await db.get(`users/${a}`)) };
    if (r.type === 'message' && ID.test(a || '') && UID.test(r.targetUid || '')) {
      // Only the reported person's own recent messages in that conversation, not the reporter's.
      const msgs = await db.query({ parent: `waveDMs/${a}`, from: 'msgs', orderBy: [['createdAt', 'DESCENDING']], limit: 60 });
      return { kind: 'messages', conversation: a, messages: msgs.filter(m => m.senderUid === r.targetUid && !m.deleted).slice(0, 20).map(m => ({ id: m._id, text: m.text || '', at: m.createdAt || null, media: !!(m.mediaUrl || m.imageUrl) })) };
    }
    if (r.type === 'replay' && ID.test(a || '')) {
      const rp = await db.get(`liveReplays/${a}`) || await db.get(`replays/${a}`);
      return rp && { kind: 'replay', id: a, title: rp.title || '', status: rp.status || '', creatorId: rp.creatorId || rp.hostUid || null };
    }
  } catch (e) { return { kind: r.type, error: e.code || e.message }; }
  return null;
}
async function opReportGet({ db, body, f }) {
  const id = needId(body.id);
  const r = await db.get(`reports/${id}`);
  if (!r) throw fail(404, 'not_found');
  const [target, related, names, targetUser] = await Promise.all([
    reportTarget(db, r),
    r.targetId ? db.query({ from: 'reports', where: f.eq('targetId', r.targetId), limit: 50 }).catch(() => []) : [],
    namesFor(db, [r.reporterUid, r.targetUid]),
    r.targetUid && UID.test(r.targetUid) ? db.get(`users/${r.targetUid}`) : null,
  ]);
  return { report: { ...reportRow(r), reporter: names[r.reporterUid] || null }, target, targetUser: publicUser(targetUser), related: related.filter(x => x._id !== id).sort(byDesc('createdAt')).map(reportRow) };
}
async function opReportResolve({ A, db, body }) {
  const id = needId(body.id);
  const outcome = body.outcome === 'dismissed' ? 'dismissed' : 'resolved';
  const note = str(body.note, 500);
  return db.tx([`reports/${id}`, `adminRate/${A.uid}`], async D => {
    const r = D(`reports/${id}`);
    if (!r) throw fail(404, 'not_found');
    const writes = [rateWrite(db, A, D, 'write'),
      db.set(`reports/${id}`, { status: outcome, outcome: str(body.action, 40) || outcome, note, resolvedBy: A.uid, resolvedByName: A.name }, { merge: true, serverTime: ['resolvedAt'] }),
      audit(db, A, `report_${outcome}`, { targetType: 'report', targetId: id, targetUid: r.targetUid || null, reason: note || null, before: { status: r.status }, details: { type: r.type } })];
    if (body.notifyReporter && r.reporterUid && UID.test(r.reporterUid)) writes.push(notice(db, r.reporterUid, r.type === 'problem'
      ? { title: 'The problem you reported', body: outcome === 'resolved' ? 'Thanks for telling us. It\'s fixed: close LEGENDS fully and open it again.' : 'Thanks for telling us. We looked into it.', kind: 'admin_info' }
      : { title: 'Update on your report', body: outcome === 'resolved' ? 'Thanks for reporting. We reviewed it and took action.' : 'Thanks for reporting. We reviewed it and found it doesn\'t break the community rules.', kind: 'admin_info' }));
    return { writes, result: { ok: true, status: outcome } };
  });
}
async function opContentRemove({ A, db, body }) {
  const type = String(body.type || '');
  const reason = needReason(body.reason);
  confirmWord(body, 'REMOVE');
  const reportId = body.reportId && ID.test(body.reportId) ? body.reportId : null;
  const [a, b] = String(body.targetId || '').split('/');
  let paths, act;
  if (type === 'post' || type === 'clip') {
    needId(a, 'targetId'); paths = [`videos/${a}`];
    act = D => { const p = D(`videos/${a}`); if (!p) throw fail(404, 'not_found'); return { author: p.creatorId, before: { status: p.status || 'published', caption: p.caption || '' }, writes: [db.set(`videos/${a}`, { status: 'removed', removedBy: A.uid, removedReason: reason, previousStatus: p.status || 'published' }, { merge: true, serverTime: ['removedAt'] })] }; };
  } else if (type === 'comment') {
    needId(a, 'targetId'); needId(b, 'targetId'); paths = [`videos/${a}`, `videos/${a}/comments/${b}`];
    act = D => { const cm = D(`videos/${a}/comments/${b}`); if (!cm) throw fail(404, 'not_found'); return { author: cm.authorId, before: { text: cm.text || '' }, writes: [db.del(`videos/${a}/comments/${b}`), ...(D(`videos/${a}`) ? [db.set(`videos/${a}`, {}, { mask: [], inc: { comments: -1 } })] : [])] }; };
  } else if (type === 'live_message') {
    needUid(a); needId(b, 'targetId'); paths = [`liveRooms/${a}/liveMessages/${b}`];
    act = D => { const m = D(`liveRooms/${a}/liveMessages/${b}`); if (!m) throw fail(404, 'not_found'); return { author: m.userId, before: { text: m.text || '' }, writes: [db.del(`liveRooms/${a}/liveMessages/${b}`)] }; };
  } else if (type === 'message') {
    needId(a, 'targetId'); needId(b, 'targetId'); paths = [`waveDMs/${a}/msgs/${b}`];
    act = D => { const m = D(`waveDMs/${a}/msgs/${b}`); if (!m) throw fail(404, 'not_found'); return { author: m.senderUid, before: { text: m.text || '' }, writes: [db.set(`waveDMs/${a}/msgs/${b}`, { deleted: true, text: '', mediaUrl: null, removedBy: 'admin' }, { merge: true })] }; };
  } else throw fail(400, 'bad_request', { field: 'type' });
  const caseId = autoId();
  return db.tx([...paths, `adminRate/${A.uid}`], async D => {
    const r = act(D);
    if (r.author === OWNER_UID && A.uid !== OWNER_UID) throw fail(403, 'target_is_owner');
    const writes = [rateWrite(db, A, D, 'sensitive'), ...r.writes];
    if (r.author && UID.test(r.author)) {
      writes.push(db.set(`moderationCases/${caseId}`, { uid: r.author, type: 'content_removed', status: 'closed', reason, contentType: type, contentId: String(body.targetId), reportId, by: A.uid, byRole: A.role, byName: A.name }, { serverTime: ['at'] }));
      writes.push(notice(db, r.author, { title: `Your ${type === 'live_message' ? 'live chat message' : type} was removed`, body: str(body.message, 500) || 'It broke the community rules.', kind: 'admin_action', extra: { caseId } }));
    }
    if (reportId) writes.push(reportDone(db, A, reportId, 'content_removed', caseId));
    writes.push(audit(db, A, 'content_remove', { targetType: type, targetId: String(body.targetId), targetUid: r.author || null, reason, before: r.before, details: { caseId, reportId } }));
    return { writes, result: { ok: true, caseId } };
  });
}
async function opCasesList({ db, body, f }) {
  if (body.view === 'active') {
    const [susp, bans, live] = await Promise.all([
      db.query({ from: 'users', where: f.eq('moderation.status', 'suspended'), limit: 200 }),
      db.query({ from: 'users', where: f.eq('moderation.status', 'banned'), limit: 200 }),
      db.query({ from: 'users', where: f.gt('moderation.liveUntil', new Date()), limit: 200 }),
    ]);
    return { active: [...susp, ...bans, ...live].map(publicUser).filter(u => u.restriction.account || u.restriction.live) };
  }
  const type = str(body.type, 30);
  const rows = type ? await db.query({ from: 'moderationCases', where: f.eq('type', type), limit: 200 }) : await db.query({ from: 'moderationCases', orderBy: [['at', 'DESCENDING']], limit: 150 });
  return { cases: rows.sort(byDesc('at')).map(x => ({ id: x._id, uid: x.uid, name: x.name || '', username: x.username || '', type: x.type, status: x.status, reason: x.reason, message: x.message || '', until: x.until || null, by: x.byName || '', byRole: x.byRole || '', at: x.at || null, reportId: x.reportId || null, signInBlocked: !!x.signInBlocked })) };
}
async function opAppealsList({ db, body, f }) {
  const status = ['open', 'approved', 'denied'].includes(body.status) ? body.status : 'open';
  const rows = await db.query({ from: 'appeals', where: f.eq('status', status), limit: 200 });
  return { appeals: rows.sort(byDesc('createdAt')).map(a => ({ id: a._id, uid: a.uid, name: a.name || '', username: a.username || '', type: a.type, caseId: a.caseId || null, message: a.message, status: a.status, createdAt: a.createdAt || null, response: a.response || '', decidedByName: a.decidedByName || null, decidedAt: a.decidedAt || null, caseReason: a.caseReason || '' })) };
}
async function opAppealDecide({ A, db, body }) {
  const id = needId(body.id);
  const approve = body.approve === true;
  const response = str(body.response, 500);
  if (!approve && response.length < 3) throw fail(400, 'response_required');
  const pre = await db.get(`appeals/${id}`);
  if (!pre) throw fail(404, 'not_found');
  const uid = pre.uid;
  const caseId = autoId();
  return db.tx([`appeals/${id}`, `users/${uid}`, `adminRoles/${uid}`, `adminRate/${A.uid}`], async D => {
    const ap = D(`appeals/${id}`), u = D(`users/${uid}`);
    if (!ap || ap.status !== 'open') throw fail(409, 'not_open');
    if (!u) throw fail(404, 'user_not_found');
    guardTarget(A, uid, D(`adminRoles/${uid}`));
    const writes = [rateWrite(db, A, D, 'sensitive'),
      db.set(`appeals/${id}`, { status: approve ? 'approved' : 'denied', response, decidedBy: A.uid, decidedByName: A.name }, { merge: true, serverTime: ['decidedAt'] })];
    if (approve) {
      if (ap.type === 'live') writes.push(db.set(`users/${uid}`, { moderation: { liveUntil: null, liveCaseId: null } }, { mask: ['moderation.liveUntil', 'moderation.liveCaseId'] }));
      else writes.push(db.set(`users/${uid}`, { moderation: { status: 'active', until: null, caseId: null, liftedAt: new Date() } }, { mask: ['moderation.status', 'moderation.until', 'moderation.caseId', 'moderation.liftedAt'] }));
      if (ap.caseId && ID.test(ap.caseId)) writes.push(db.set(`moderationCases/${ap.caseId}`, { status: 'lifted', liftedBy: A.uid, liftedCaseId: caseId, appealId: id }, { merge: true, serverTime: ['liftedAt'] }));
      writes.push(db.set(`moderationCases/${caseId}`, { uid, type: 'appeal_approved', status: 'closed', reason: response || 'Appeal approved', appealId: id, previousCaseId: ap.caseId || null, by: A.uid, byRole: A.role, byName: A.name, name: u.displayName || '', username: handleOf(u) }, { serverTime: ['at'] }));
    }
    writes.push(notice(db, uid, { title: approve ? 'Your appeal was approved' : 'Your appeal was reviewed', body: response || (approve ? 'Your account restriction has been lifted.' : 'The restriction stays in place.'), kind: 'admin_action', extra: { appealId: id } }));
    writes.push(audit(db, A, approve ? 'appeal_approved' : 'appeal_denied', { targetType: 'appeal', targetId: id, targetUid: uid, reason: response || null, details: { type: ap.type, caseId: ap.caseId || null } }));
    // An approved appeal for a ban that also blocked sign-in turns sign-in back on (below).
    return { writes, result: { ok: true, approved: approve, signInWasBlocked: approve && u.moderation?.signInBlocked === true } };
  });
}

/** An approved appeal against a ban that also turned off sign-in turns sign-in back on. */
async function opAppealDecideAndRestore(ctx) {
  const r = await opAppealDecide(ctx);
  if (!r.signInWasBlocked) return r;
  const ap = await ctx.db.get(`appeals/${ctx.body.id}`);
  try {
    await ctx.svc.authAdmin('update', { localId: ap.uid, disableUser: false });
    await ctx.db.commit([ctx.db.set(`users/${ap.uid}`, { moderation: { signInBlocked: false } }, { mask: ['moderation.signInBlocked'] })]);
    r.signInRestored = true;
  } catch (e) { r.signInRestored = false; r.signInError = e.extra?.reason || e.code; }
  return r;
}

/* ═══════════════ Notifications and announcements ═══════════════ */
const LEVELS = ['info', 'success', 'warning', 'critical'];
const linkOk = l => !l || /^#\/[A-Za-z0-9/_?=&.-]{0,200}$/.test(l) || /^https:\/\/[^\s"'<>]{1,300}$/.test(l);
const annRow = a => ({ id: a._id, title: a.title, body: a.body || '', level: a.level || 'info', link: a.link || null, active: a.active !== false, startsAt: a.startsAt || null, endsAt: a.endsAt || null, createdAt: a.createdAt || null, updatedAt: a.updatedAt || null, byName: a.byName || '', seenCount: num(a.seenCount) });
const annLive = (a, t = Date.now()) => a.active !== false && (!a.startsAt || num(a.startsAt) <= t) && (!a.endsAt || num(a.endsAt) > t);
async function opAnnList({ db }) {
  const rows = await db.query({ from: 'announcements', orderBy: [['createdAt', 'DESCENDING']], limit: 100 });
  return { announcements: rows.map(a => ({ ...annRow(a), live: annLive(a) })) };
}
async function opAnnSave({ A, db, body }) {
  const id = body.id ? needId(body.id) : autoId();
  const title = str(body.title, 80), text = str(body.body, 600), level = LEVELS.includes(body.level) ? body.level : 'info';
  if (title.length < 3) throw fail(400, 'bad_request', { field: 'title' });
  const link = str(body.link, 300) || null;
  if (!linkOk(link)) throw fail(400, 'bad_request', { field: 'link' });
  const ms = v => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : Date.parse(v) || null);
  const data = { title, body: text, level, link, active: body.active !== false, startsAt: ms(body.startsAt), endsAt: ms(body.endsAt), audience: 'all', by: A.uid, byName: A.name };
  const cur = body.id ? await db.get(`announcements/${id}`) : null;
  if (body.id && !cur) throw fail(404, 'not_found');
  await db.commit([db.set(`announcements/${id}`, data, { merge: true, serverTime: cur ? ['updatedAt'] : ['createdAt', 'updatedAt'] }),
    audit(db, A, cur ? 'announcement_update' : 'announcement_create', { targetType: 'announcement', targetId: id, before: cur ? annRow(cur) : null, after: data })]);
  annCache = null;
  return { ok: true, id };
}
async function opAnnDelete({ A, db, body }) {
  const id = needId(body.id);
  confirmWord(body, 'DELETE');
  const cur = await db.get(`announcements/${id}`);
  if (!cur) throw fail(404, 'not_found');
  await db.commit([db.del(`announcements/${id}`), audit(db, A, 'announcement_delete', { targetType: 'announcement', targetId: id, before: annRow(cur) })]);
  annCache = null;
  return { ok: true };
}
async function opNotifySend({ A, db, body }) {
  const audience = body.audience === 'all' ? 'all' : 'users';
  if (audience === 'all' && !A.perms.includes('notify.announce')) throw fail(403, 'forbidden', { perm: 'notify.announce' });
  const title = str(body.title, 100), text = str(body.body, 600), link = str(body.link, 300) || null;
  if (title.length < 3) throw fail(400, 'bad_request', { field: 'title' });
  if (!linkOk(link)) throw fail(400, 'bad_request', { field: 'link' });
  memRate(A.uid, 'sensitive');
  let targets = [], notFound = [], capped = false;
  if (audience === 'users') {
    const items = [...new Set((Array.isArray(body.to) ? body.to : String(body.to || '').split(/[\s,]+/)).map(x => String(x).trim()).filter(Boolean))].slice(0, 500);
    if (!items.length) throw fail(400, 'no_recipients');
    const names = items.filter(x => !/^[A-Za-z0-9_-]{20,128}$/.test(x)).map(x => x.replace(/^@/, '').toLowerCase());
    const unames = await db.getMany(names.filter(n => /^[a-z0-9_.]{3,24}$/.test(n)).map(n => `usernames/${n}`));
    for (const x of items) {
      if (/^[A-Za-z0-9_-]{20,128}$/.test(x)) targets.push(x);
      else { const n = x.replace(/^@/, '').toLowerCase(); const hit = unames.get(`usernames/${n}`); if (hit?.uid) targets.push(hit.uid); else notFound.push(x); }
    }
    const exist = await db.getMany([...new Set(targets)].map(u => `users/${u}`));
    targets = [...new Set(targets)].filter(u => { const ok = !!exist.get(`users/${u}`); if (!ok) notFound.push(u); return ok; });
  } else {
    confirmWord(body, 'SEND');
    let after = null;
    for (let page = 0; page < 34; page++) { // up to ~10,000 Legends per send
      const rows = await db.query({ from: 'users', orderBy: [['__name__', 'ASCENDING']], limit: 300, ...(after ? { startAfter: [{ ref: `users/${after}` }] } : {}) });
      targets.push(...rows.map(r => r._id));
      if (rows.length < 300) break;
      after = rows[rows.length - 1]._id;
      if (page === 33) capped = true;
    }
  }
  if (!targets.length) throw fail(400, 'no_recipients', { notFound });
  const bid = autoId();
  let delivered = 0; const failed = [];
  for (const part of chunk(targets, 400)) {
    try { await db.commit(part.map(u => notice(db, u, { id: `adm_${bid}`, title, body: text, link, kind: 'admin', extra: { broadcastId: bid }, phone: false }))); delivered += part.length; }
    catch (e) { failed.push(...part); }
  }
  await db.commit([db.set(`adminBroadcasts/${bid}`, { title, body: text, link, audience, targetCount: targets.length, delivered, failedCount: failed.length, notFound: notFound.slice(0, 100), capped, targets: targets.slice(0, 1000), by: A.uid, byName: A.name }, { serverTime: ['createdAt'] }),
    audit(db, A, 'notify_send', { targetType: 'broadcast', targetId: bid, details: { audience, targets: targets.length, delivered, failed: failed.length, notFound: notFound.length, title } })]);
  return { ok: true, id: bid, targets: targets.length, delivered, failed: failed.length, notFound, capped };
}
/** The phones of everyone a notification went to: a page per call, the admin's app calls until `done` (push-api.js). */
const opNotifyPush = ({ A, body, env, c, H, request }) => H.pushBroadcast(env, c, H, request, needId(body.id), { everyone: A.perms.includes('notify.announce') });
async function opNotifyList({ db }) {
  const rows = await db.query({ from: 'adminBroadcasts', orderBy: [['createdAt', 'DESCENDING']], limit: 60 });
  return { broadcasts: rows.map(b => ({ id: b._id, title: b.title, body: b.body || '', link: b.link || null, audience: b.audience, targets: num(b.targetCount), delivered: num(b.delivered), failed: num(b.failedCount), notFound: b.notFound || [], capped: !!b.capped, byName: b.byName || '', createdAt: b.createdAt || null })) };
}
async function opNotifyStatus({ db, body }) {
  const id = needId(body.id);
  const b = await db.get(`adminBroadcasts/${id}`);
  if (!b) throw fail(404, 'not_found');
  const targets = (b.targets || []).slice(0, 1000);
  const items = await db.getMany(targets.map(u => `notifications/${u}/items/adm_${id}`));
  let present = 0, read = 0;
  for (const v of items.values()) if (v) { present++; if (v.read) read++; }
  return { id, targets: num(b.targetCount), delivered: num(b.delivered), checked: targets.length, stillInInbox: present, read, removedByUser: Math.max(0, num(b.delivered) - present - (num(b.targetCount) - targets.length)) };
}

/* ═══════════════ Analytics ═══════════════ */
const STATS_V = 1;
async function dayMetrics(db, f, day) {
  const from = new Date(day * DAY), to = new Date((day + 1) * DAY);
  const range = field => f.and(f.gte(field, from), f.lt(field, to));
  const c = (col, field = 'createdAt') => db.count(col, range(field)).catch(() => null);
  const [newUsers, posts, follows, flames, battles, act, gifts] = await Promise.all([
    c('users'), c('videos'), c('follows'), c('flames'), c('battles'), db.get(`activityDays/${day}`).catch(() => null),
    giftWindow(db, range('createdAt')).catch(() => ({ count: null, coins: null })),
  ]);
  return { day, newUsers, posts, follows, flames, battles, active: num(act?.count), lives: num(act?.lives), gifts: gifts?.count ?? null, giftCoins: gifts?.coins ?? null };
}
async function opAnalytics({ db, body, f }) {
  const days = [7, 30, 90].includes(Number(body.days)) ? Number(body.days) : 30;
  const t = Date.now(), today = utcDay(t);
  const list = Array.from({ length: days }, (_, i) => today - days + 1 + i);
  const cache = await db.getMany(list.map(d => `adminStats/day_${d}`));
  const toCache = [];
  const series = await pool(list, 6, async d => {
    const hit = cache.get(`adminStats/day_${d}`);
    if (hit && hit.v === STATS_V) return hit;
    const m = await dayMetrics(db, f, d);
    // A finished day (more than an hour ago) doesn't change any more: keep it.
    if (t > (d + 1) * DAY + 3600e3 && Object.values(m).every(v => v !== null)) toCache.push(db.set(`adminStats/day_${d}`, { ...m, v: STATS_V, computedAt: t }));
    return m;
  });
  if (toCache.length) await db.commit(toCache).catch(() => {});
  const months = Array.from({ length: 6 }, (_, i) => { const dt = new Date(Date.UTC(new Date(t).getUTCFullYear(), new Date(t).getUTCMonth() - 5 + i, 1)); return dt.toISOString().slice(0, 7); });
  const [mDocs, totalUsers, mau, liveNow] = await Promise.all([
    db.getMany(months.map(m => `activityMonths/${m}`)), db.count('users').catch(() => null),
    db.count('users', f.gte('lastActiveAt', new Date(t - 30 * DAY))).catch(() => null), db.count('liveRooms', f.eq('status', 'live')).catch(() => null),
  ]);
  const clean = series.map(({ day, newUsers, posts, follows, flames, battles, active, lives, gifts, giftCoins }) => ({ day, date: new Date(day * DAY).toISOString().slice(0, 10), newUsers, posts, follows, flames, battles, active, lives, gifts, giftCoins }));
  const sum = k => clean.reduce((s, x) => s + num(x[k]), 0);
  // Daily activity is counted from the first check-in day: the days before it would only drag the average down.
  const first = clean.findIndex(x => num(x.active) > 0), avgDays = first < 0 ? 0 : clean.length - first;
  return {
    days, series: clean, totalUsers, mau, liveNow,
    monthly: months.map(m => ({ month: m, active: num(mDocs.get(`activityMonths/${m}`)?.count), lives: num(mDocs.get(`activityMonths/${m}`)?.lives) })),
    totals: { newUsers: sum('newUsers'), posts: sum('posts'), follows: sum('follows'), flames: sum('flames'), battles: sum('battles'), gifts: sum('gifts'), giftCoins: sum('giftCoins'), lives: sum('lives'), avgDailyActive: avgDays ? Math.round((sum('active') / avgDays) * 10) / 10 : 0, avgDays },
    notes: { activity: 'Daily and monthly activity are counted from the app\'s daily check-in, from when the Admin Control Center was deployed.' },
  };
}

/* ═══════════════ Settings ═══════════════ */
const BATTLE_LENGTHS = [60, 180, 300];
const FEATURE_KEYS = { live: true, battles: true, gifts: true, dailyFlame: true, uploads: true, registrations: true, maintenance: false };
const liveVideoOf = s => ({ mode: VIDEO_MODES.includes(s?.mode) ? s.mode : 'off', names: Array.isArray(s?.names) ? s.names : [] });
async function opSettingsGet({ A, db, env }) {
  const m = await db.getMany(['siteSettings/liveVideo', 'siteSettings/features', 'siteSettings/app', 'platformSettings/gifts', 'siteSettings/dailyFlame', 'adminConfig/security']);
  const feat = m.get('siteSettings/features') || {};
  const features = Object.fromEntries(Object.entries(FEATURE_KEYS).map(([k, d]) => [k, typeof feat[k] === 'boolean' ? feat[k] : d]));
  features.gifts = m.get('platformSettings/gifts')?.enabled !== false;
  features.dailyFlame = m.get('siteSettings/dailyFlame')?.enabled !== false;
  const app = m.get('siteSettings/app') || {};
  return {
    features, maintenanceMessage: feat.maintenanceMessage || '',
    app: { defaultBattleSeconds: BATTLE_LENGTHS.includes(num(app.defaultBattleSeconds)) ? num(app.defaultBattleSeconds) : 180, testCoinsEnabled: m.get('platformSettings/gifts')?.testCoinsEnabled !== false },
    liveVideo: { ...liveVideoOf(m.get('siteSettings/liveVideo')), ready: cloudVideoReady(env), limit: CLOUD_MAX_VIEWERS },
    security: A.perms.includes('security.manage') ? await securityConfig(db) : null,
    updatedAt: feat.updatedAt || null,
  };
}
async function opSettingsSave({ A, db, body }) {
  confirmWord(body, 'SAVE');
  const section = String(body.section || '');
  const v = body.values || {};
  const writes = [];
  let before = null, after = null;
  if (section === 'features') {
    const cur = await db.getMany(['siteSettings/features', 'platformSettings/gifts', 'siteSettings/dailyFlame']);
    const feat = cur.get('siteSettings/features') || {};
    after = {};
    for (const k of Object.keys(FEATURE_KEYS)) if (typeof v[k] === 'boolean') after[k] = v[k];
    if ('maintenanceMessage' in v) after.maintenanceMessage = str(v.maintenanceMessage, 300);
    before = { ...Object.fromEntries(Object.keys(FEATURE_KEYS).map(k => [k, feat[k] ?? FEATURE_KEYS[k]])), gifts: cur.get('platformSettings/gifts')?.enabled !== false, dailyFlame: cur.get('siteSettings/dailyFlame')?.enabled !== false, maintenanceMessage: feat.maintenanceMessage || '' };
    const { gifts, dailyFlame, ...rest } = after;
    writes.push(db.set('siteSettings/features', { ...rest, updatedBy: A.uid }, { merge: true, serverTime: ['updatedAt'] }));
    // These two already had their switches, read by the gift endpoint and by the Daily Flame rules.
    if (typeof gifts === 'boolean') writes.push(db.set('platformSettings/gifts', { enabled: gifts }, { merge: true }));
    if (typeof dailyFlame === 'boolean') writes.push(db.set('siteSettings/dailyFlame', { enabled: dailyFlame }, { merge: true }));
  } else if (section === 'app') {
    const cur = await db.getMany(['siteSettings/app', 'platformSettings/gifts']);
    const app = cur.get('siteSettings/app') || {};
    before = { defaultBattleSeconds: app.defaultBattleSeconds ?? 180, testCoinsEnabled: cur.get('platformSettings/gifts')?.testCoinsEnabled !== false };
    after = {};
    // The battle setup offers 1, 3 and 5 minutes; this picks which one it starts on.
    if (v.defaultBattleSeconds != null) { const s = Math.floor(Number(v.defaultBattleSeconds)); if (!BATTLE_LENGTHS.includes(s)) throw fail(400, 'bad_request', { field: 'defaultBattleSeconds' }); after.defaultBattleSeconds = s; }
    const { testCoinsEnabled } = v;
    writes.push(db.set('siteSettings/app', { ...after, updatedBy: A.uid }, { merge: true, serverTime: ['updatedAt'] }));
    if (typeof testCoinsEnabled === 'boolean') { after.testCoinsEnabled = testCoinsEnabled; writes.push(db.set('platformSettings/gifts', { testCoinsEnabled }, { merge: true })); }
  } else if (section === 'liveVideo') {
    // Live video through Cloudflare (rtc-api.js): for nobody, for the lives of the named Legends, or for every live.
    if (!VIDEO_MODES.includes(v.mode)) throw fail(400, 'bad_request', { field: 'mode' });
    const names = [...new Set((Array.isArray(v.names) ? v.names : []).map(n => String(n).trim().replace(/^@/, '').toLowerCase()).filter(Boolean))];
    if (names.length > MAX_TEST_HOSTS || !names.every(n => /^[a-z0-9_.]{3,24}$/.test(n))) throw fail(400, 'bad_request', { field: 'names' });
    const found = names.length ? await db.getMany(names.map(n => `usernames/${n}`)) : new Map();
    const hosts = names.map(n => found.get(`usernames/${n}`)?.uid || null), missing = names.filter((n, i) => !hosts[i]);
    if (missing.length) throw fail(404, 'user_not_found', { names: missing });
    if (v.mode === 'test' && !hosts.length) throw fail(400, 'bad_request', { field: 'names' });
    before = liveVideoOf(await db.get('siteSettings/liveVideo'));
    after = { mode: v.mode, names };
    writes.push(db.set('siteSettings/liveVideo', { ...after, hosts, updatedBy: A.uid }, { merge: true, serverTime: ['updatedAt'] }));
  } else if (section === 'security') {
    if (!A.perms.includes('security.manage')) throw fail(403, 'forbidden', { perm: 'security.manage' });
    before = await securityConfig(db);
    after = {};
    if (typeof v.require2fa === 'boolean') after.require2fa = v.require2fa;
    if (v.idleMinutes != null) { const s = Math.floor(Number(v.idleMinutes)); if (!(s >= 5 && s <= 240)) throw fail(400, 'bad_request', { field: 'idleMinutes' }); after.idleMinutes = s; }
    if (v.maxHours != null) { const s = Math.floor(Number(v.maxHours)); if (!(s >= 1 && s <= 24)) throw fail(400, 'bad_request', { field: 'maxHours' }); after.maxHours = s; }
    if (after.require2fa && A.role === 'owner') {
      const sec = await db.get(`adminSecurity/${A.uid}`);
      if (!sec?.totpEnabled) throw fail(409, 'enable_your_2fa_first');
    }
    writes.push(db.set('adminConfig/security', { ...after, updatedBy: A.uid }, { merge: true, serverTime: ['updatedAt'] }));
  } else throw fail(400, 'bad_request', { field: 'section' });
  writes.push(audit(db, A, `settings_${section}`, { targetType: 'settings', targetId: section, before, after }));
  await db.commit(writes);
  return { ok: true };
}

/* ═══════════════ Audit log ═══════════════ */
async function opAuditList({ db, body, f }) {
  const limit = Math.min(Math.max(Math.floor(Number(body.limit) || 100), 1), 300);
  const actor = body.actor && UID.test(body.actor) ? body.actor : null, target = body.target && UID.test(body.target) ? body.target : null;
  let rows;
  if (actor) rows = await db.query({ from: 'adminAudit', where: f.eq('actorUid', actor), limit: 500 });
  else if (target) rows = await db.query({ from: 'adminAudit', where: f.eq('targetUid', target), limit: 500 });
  else rows = await db.query({ from: 'adminAudit', ...(body.before ? { where: f.lt('atMs', Number(body.before)) } : {}), orderBy: [['atMs', 'DESCENDING']], limit });
  const action = str(body.action, 40);
  return { entries: rows.filter(r => !action || r.action.startsWith(action)).sort(byDesc('atMs')).slice(0, limit).map(r => ({
    id: r._id, at: r.atMs || r.at, action: r.action, ok: r.ok !== false, actorUid: r.actorUid, actorName: r.actorName, actorRole: r.actorRole,
    targetType: r.targetType, targetId: r.targetId, targetUid: r.targetUid, reason: r.reason || null, before: r.before || null, after: r.after || null, details: r.details || null, session: r.session || null,
  })) };
}

/* ═══════════════ Router ═══════════════ */
const OPS = {
  me:                       { fn: opMe, session: false },
  session:                  { fn: opSessionStart, session: false },
  'session/end':            { fn: opSessionEnd, limitedOk: true },
  sessions:                 { fn: opSessions },
  'sessions/revoke':        { fn: opSessionRevoke },
  '2fa/setup':              { fn: op2faSetup, limitedOk: true },
  '2fa/enable':             { fn: op2faEnable, limitedOk: true },
  '2fa/disable':            { fn: op2faDisable },
  '2fa/recovery':           { fn: op2faRecovery },
  '2fa/reset':              { fn: op2faReset, perm: 'security.manage' },
  dashboard:                { fn: opDashboard, perm: 'dashboard.view' },
  health:                   { fn: opHealth, perm: 'dashboard.view' },
  'users/search':           { fn: opUsersSearch, perm: 'users.view' },
  'users/get':              { fn: opUsersGet, perm: 'users.view' },
  'users/history':          { fn: opUsersHistory, perm: 'users.history' },
  'users/warn':             { fn: opWarn, perm: 'users.warn' },
  'users/suspend':          { fn: c => restrict(c, 'suspend'), perm: 'users.suspend' },
  'users/restore':          { fn: c => lift(c, 'restore'), perm: 'users.suspend' },
  'users/ban':              { fn: c => restrict(c, 'ban'), perm: 'users.ban' },
  'users/unban':            { fn: c => lift(c, 'unban'), perm: 'users.ban' },
  'roles/list':             { fn: opRolesList, perm: 'roles.manage' },
  'roles/set':              { fn: opRolesSet, perm: 'roles.manage' },
  'roles/remove':           { fn: opRolesRemove, perm: 'roles.manage' },
  'wallets/get':            { fn: opWalletGet, perm: 'wallets.view' },
  'wallets/transactions':   { fn: opTransactions, perm: 'wallets.view' },
  'wallets/adjust':         { fn: opWalletAdjust, perm: 'wallets.view' }, // + wallets.promo / wallets.correct, checked inside
  'wallets/pending':        { fn: opWalletPending, perm: 'wallets.view' },
  'wallets/decide':         { fn: opWalletDecide, perm: 'wallets.approve' },
  // Creator revenue sharing: totals, per-live breakdowns, refunds and chargebacks (revenue-api.js)
  ...revenueOps({ fail, needId, needReason, confirmWord, rateWrite, audit, notice, WALLET_LIMITS }),
  'gifts/list':             { fn: opGiftsList, perm: 'gifts.manage' },
  'gifts/save':             { fn: opGiftSave, perm: 'gifts.manage' },
  'gifts/delete':           { fn: opGiftDelete, perm: 'gifts.manage' },
  'gifts/categories':       { fn: opGiftCategories, perm: 'gifts.manage' },
  'gifts/upload':           { fn: opGiftUpload, perm: 'gifts.manage', multipart: true },
  'live/list':              { fn: opLiveList, perm: 'live.view' },
  'live/get':               { fn: opLiveGet, perm: 'live.view' },
  'live/health':            { fn: opLiveHealth, perm: 'live.view' },
  'live/end':               { fn: opLiveEnd, perm: 'live.manage' },
  'live/restrict':          { fn: c => restrict(c, 'live'), perm: 'live.manage' },
  'live/unrestrict':        { fn: c => lift(c, 'live'), perm: 'live.manage' },
  'battles/list':           { fn: opBattlesList, perm: 'battles.view' },
  'battles/get':            { fn: opBattleGet, perm: 'battles.view' },
  'battles/reset':          { fn: opBattlesReset, perm: 'battles.view' }, // the owner only, checked inside
  'reports/list':           { fn: opReportsList, perm: 'moderation.view' },
  'reports/get':            { fn: opReportGet, perm: 'moderation.view' },
  'reports/resolve':        { fn: opReportResolve, perm: 'moderation.act' },
  'content/remove':         { fn: opContentRemove, perm: 'moderation.act' },
  'cases/list':             { fn: opCasesList, perm: 'moderation.view' },
  'appeals/list':           { fn: opAppealsList, perm: 'appeals.manage' },
  'appeals/decide':         { fn: opAppealDecideAndRestore, perm: 'appeals.manage' },
  'announcements/list':     { fn: opAnnList, perm: 'notify.announce' },
  'announcements/save':     { fn: opAnnSave, perm: 'notify.announce' },
  'announcements/delete':   { fn: opAnnDelete, perm: 'notify.announce' },
  'notify/send':            { fn: opNotifySend, perm: 'notify.targeted' },
  'notify/push':            { fn: opNotifyPush, perm: 'notify.targeted' },
  'notify/list':            { fn: opNotifyList, perm: 'notify.targeted' },
  'notify/status':          { fn: opNotifyStatus, perm: 'notify.targeted' },
  analytics:                { fn: opAnalytics, perm: 'analytics.view' },
  'data/get':               { fn: opDataGet, perm: 'settings.manage' },
  'data/limit':             { fn: opDataLimit, perm: 'settings.manage' },
  // Who may go live (live-access.js)
  'liveaccess/get':         { fn: x => opAccessGet(x, OWNER_UID), perm: 'settings.manage' },
  'liveaccess/save':        { fn: x => opAccessSave(x, OWNER_UID), perm: 'settings.manage' },
  'liveaccess/person':      { fn: x => opAccessPerson(x, OWNER_UID), perm: 'settings.manage' },
  'settings/get':           { fn: opSettingsGet, perm: 'settings.manage' },
  'settings/save':          { fn: opSettingsSave, perm: 'settings.manage' },
  'audit/list':             { fn: opAuditList, perm: 'audit.view' },
};
// An owner can open roles and security without the matching grantable permission (they hold all).
export const ADMIN_OPS = Object.fromEntries(Object.entries(OPS).map(([k, v]) => [k, { perm: v.perm || null, session: v.session !== false }]));

export async function handleAdmin(request, env, c, H) {
  const path = new URL(request.url).pathname;
  const op = path.slice('/legends/admin/'.length);
  const spec = OPS[op];
  if (!spec) return H.json(c, 404, { error: 'not_found' });
  let bearer;
  try { bearer = await H.serviceToken(env); } catch (e) { return H.json(c, 500, { error: 'not_configured' }); }
  const db = makeDb(env, c, H, bearer);
  const f = F(H);
  const svc = services(env, c, H);
  try {
    let body = {}, form = null;
    if (spec.multipart) {
      if (!(request.headers.get('Content-Type') || '').toLowerCase().startsWith('multipart/form-data')) throw fail(400, 'expected_multipart');
      if (Number(request.headers.get('Content-Length') || 0) > 9 * 1024 * 1024) throw fail(413, 'too_large');
      form = await request.formData().catch(() => { throw fail(400, 'bad_form'); });
      body = { idToken: form.get('idToken'), session: form.get('session') };
    } else {
      const text = await request.text();
      if (text.length > MAX_JSON) throw fail(413, 'too_large');
      try { body = JSON.parse(text || '{}'); } catch { throw fail(400, 'invalid_json'); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail(400, 'invalid_json');
    }
    const A = await authenticate(env, c, H, db, request, body, op, spec);
    const out = await spec.fn({ A, db, f, svc, body, form, env, c, H, request });
    H.pushNotices(env, c, H, request, db.notices);
    return H.json(c, 200, out);
  } catch (e) {
    if (e.code && e.status) return H.json(c, e.status, { error: e.code, ...e.extra });
    console.error('[legends/admin]', op, e.message, e.detail || '');
    return H.json(c, 500, { error: 'server_error', message: e.fsStatus || e.message });
  }
}

/* ═══════════════ Endpoints for every signed-in Legend ═══════════════ */
let annCache = null; // { at, rows }
async function activeAnnouncements(db, f) {
  if (annCache && Date.now() - annCache.at < 60e3) return annCache.rows;
  const rows = await db.query({ from: 'announcements', where: f.eq('active', true), limit: 30 }).catch(() => []);
  annCache = { at: Date.now(), rows: rows.filter(a => annLive(a)).sort(byDesc('createdAt')).slice(0, 5).map(a => ({ id: a._id, title: a.title, body: a.body || '', level: a.level || 'info', link: a.link || null })) };
  return annCache.rows;
}
/** Counts a Legend once a day (and once a month) in the activity statistics. */
async function recordActivity(db, uid, u) {
  const t = Date.now(), day = utcDay(t), month = monthOf(t);
  if (u && num(u.lastActiveDay) === day) return false;
  const once = async (marker, counter, extra = {}) => {
    try { await db.commit([db.set(marker, { uid, at: new Date(t) }, { mustNotExist: true }), db.set(counter, extra, { merge: true, inc: { count: 1 } })]); return true; }
    catch (e) { if (e.fsStatus === 'ALREADY_EXISTS' || e.status === 409) return false; throw e; }
  };
  await once(`activityDays/${day}/users/${uid}`, `activityDays/${day}`, { day });
  await once(`activityMonths/${month}/users/${uid}`, `activityMonths/${month}`, { month });
  if (u) await db.commit([db.set(`users/${uid}`, { lastActiveDay: day }, { merge: true, serverTime: ['lastActiveAt'] })]);
  return true;
}
async function handlePing(request, env, c, H, db, f) {
  const body = await request.json().catch(() => ({}));
  const claims = await H.verify(env, c, body.idToken);
  if (!claims) return H.json(c, 401, { error: 'unauthenticated' });
  const uid = claims.sub;
  memRate(uid, 'ping');
  const m = await db.getMany([`users/${uid}`, `adminRoles/${uid}`, 'siteSettings/liveAccess']);
  const u = m.get(`users/${uid}`), rec = roleOf(uid, m.get(`adminRoles/${uid}`));
  const [counted, announcements] = await Promise.all([recordActivity(db, uid, u).catch(() => false), activeAnnouncements(db, f)]);
  await earlyPlace(db, uid, u, m.get('siteSettings/liveAccess')).catch(e => console.warn('[live-access] place', e.message));
  // The host's app reports a live it just started: counted once per live, only if the room says so.
  if (body.live && u) {
    const room = await db.get(`liveRooms/${uid}`).catch(() => null);
    const started = num(room?.startedAt);
    if (liveOn(room) && started && Date.now() - started < 15 * 60e3) {
      const day = utcDay(), month = monthOf();
      try { await db.commit([db.set(`liveSessions/${uid}_${started}`, { host: uid, startedAt: new Date(started), title: str(room.title, 120), category: room.category || '' }, { mustNotExist: true }),
        db.set(`activityDays/${day}`, { day }, { merge: true, inc: { lives: 1 } }), db.set(`activityMonths/${month}`, { month }, { merge: true, inc: { lives: 1 } })]); } catch {}
    }
  }
  return H.json(c, 200, {
    ok: true, counted, announcements,
    admin: rec ? { role: rec.role, label: ROLES[rec.role].label, permissions: permissionsFor(rec) } : null,
  });
}
async function handleAccountStatus(request, env, c, H, db, f) {
  const body = await request.json().catch(() => ({}));
  const claims = await H.verify(env, c, body.idToken);
  if (!claims) return H.json(c, 401, { error: 'unauthenticated' });
  const uid = claims.sub;
  memRate(uid, 'ping');
  const u = await db.get(`users/${uid}`);
  const r = restrictionOf(u);
  const ids = [u?.moderation?.caseId, u?.moderation?.liveCaseId].filter(x => x && ID.test(x));
  const cases = await db.getMany(ids.map(x => `moderationCases/${x}`));
  const caseOf = id => { const x = id && cases.get(`moderationCases/${id}`); return x ? { id, type: x.type, reason: x.reason, message: x.message || '', at: x.at || null } : null; };
  const appeals = await db.query({ from: 'appeals', where: f.eq('uid', uid), limit: 20 }).catch(() => []);
  const latest = appeals.sort(byDesc('createdAt'))[0] || null;
  return H.json(c, 200, {
    account: r.account ? { ...r.account, case: caseOf(u.moderation.caseId) } : null,
    live: r.live ? { ...r.live, case: caseOf(u.moderation.liveCaseId) } : null,
    appeal: latest ? { id: latest._id, status: latest.status, type: latest.type, response: latest.response || '', createdAt: latest.createdAt || null, caseId: latest.caseId || null } : null,
  });
}
async function handleAppeal(request, env, c, H, db) {
  const body = await request.json().catch(() => ({}));
  const claims = await H.verify(env, c, body.idToken);
  if (!claims) return H.json(c, 401, { error: 'unauthenticated' });
  const uid = claims.sub;
  memRate(uid, 'appeal');
  const message = str(body.message, 1000);
  if (message.length < 10) return H.json(c, 400, { error: 'message_too_short' });
  const u = await db.get(`users/${uid}`);
  const r = restrictionOf(u);
  const type = body.type === 'live' ? 'live' : 'account';
  const caseId = type === 'live' ? u?.moderation?.liveCaseId : u?.moderation?.caseId;
  if ((type === 'live' ? !r.live : !r.account) || !caseId || !ID.test(caseId)) return H.json(c, 409, { error: 'nothing_to_appeal' });
  const cs = await db.get(`moderationCases/${caseId}`);
  try {
    await db.commit([db.set(`appeals/${uid}_${caseId}`, {
      uid, caseId, type: type === 'live' ? 'live' : r.account.status === 'banned' ? 'ban' : 'suspension', message, status: 'open',
      name: u.displayName || '', username: handleOf(u), caseReason: cs?.reason || '',
    }, { mustNotExist: true, serverTime: ['createdAt'] })]);
  } catch (e) {
    if (e.fsStatus === 'ALREADY_EXISTS' || e.status === 409) return H.json(c, 409, { error: 'already_appealed' });
    throw e;
  }
  return H.json(c, 200, { ok: true, id: `${uid}_${caseId}` });
}
async function handleSeen(request, env, c, H, db) {
  const body = await request.json().catch(() => ({}));
  const claims = await H.verify(env, c, body.idToken);
  if (!claims) return H.json(c, 401, { error: 'unauthenticated' });
  memRate(claims.sub, 'ping');
  const id = String(body.id || '');
  if (!ID.test(id)) return H.json(c, 400, { error: 'bad_request' });
  const a = await db.get(`announcements/${id}`);
  if (!a) return H.json(c, 404, { error: 'not_found' });
  try { await db.commit([db.set(`announcements/${id}/seen/${claims.sub}`, { at: new Date() }, { mustNotExist: true }), db.set(`announcements/${id}`, {}, { mask: [], inc: { seenCount: 1 } })]); }
  catch (e) { if (!(e.fsStatus === 'ALREADY_EXISTS' || e.status === 409)) throw e; }
  return H.json(c, 200, { ok: true });
}
/** /legends/ping, /legends/account/status, /legends/appeal, /legends/announcement/seen (null when not one of them). */
/** My creator and guest earnings (revenue-api.js). */
async function handleEarnings(request, env, c, H, db, f) {
  const body = await request.json().catch(() => null) || {};
  const claims = await H.verify(env, c, body.idToken);
  if (!claims) return H.json(c, 401, { error: 'unauthenticated' });
  memRate(claims.sub, 'read');
  return H.json(c, 200, await myEarnings({ db, f, uid: claims.sub, body, fail }));
}
export async function handleMemberEndpoints(request, env, c, H) {
  const path = new URL(request.url).pathname;
  const fn = { '/legends/ping': handlePing, '/legends/account/status': handleAccountStatus, '/legends/appeal': handleAppeal, '/legends/announcement/seen': handleSeen, '/legends/earnings': handleEarnings }[path];
  if (!fn) return null;
  let bearer;
  try { bearer = await H.serviceToken(env); } catch { return H.json(c, 500, { error: 'not_configured' }); }
  try { return await fn(request, env, c, H, makeDb(env, c, H, bearer), F(H)); }
  catch (e) {
    if (e.code && e.status) return H.json(c, e.status, { error: e.code, ...e.extra });
    console.error('[legends/member]', path, e.message);
    return H.json(c, 500, { error: 'server_error' });
  }
}

/* The database, limits and notices are also what the live moderators' endpoints (live-mod-api.js) and phone notifications (push-api.js) use. */
export { makeDb, F as filters, services, fail, str, num, autoId, memRate, liveOn, needUid, notice, liveRoomsNow, namesFor, pool, audit };

/**
 * api-admin.cjs — the Admin Control Center backend (Worker /legends/admin/*, /legends/ping,
 * /legends/appeal, /legends/account/status) and the security rules it relies on, against the
 * emulators (no browser). Owner access, roles and permissions, unauthorized access, sessions,
 * 2FA, users, wallets, gifts, livestreams, battles, moderation, notifications, analytics,
 * settings, audit log and rate limits. The owner is the permanent one: the account signs in with
 * the UID pinned in the Worker and the rules, and has no adminRoles record.
 */
const crypto = require('crypto');
const { adminSet, adminGet, adminList, adminDelete, resetEmulators } = require('./harness.cjs');
// The permanent owner: the Firebase Auth UID of the @nthntjrn account (admin-api.js OWNER_UID).
const OWNER_UID = 'roEBXk6T5UYYo3P97Qy48Hg1LEC3';
const W = 'http://127.0.0.1:8787';
const AUTH = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1';
const FS = 'http://127.0.0.1:8080/v1/projects/shadow-nexus-wave/databases/(default)/documents';
let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (c) passes++; else fails++; };
const j = x => JSON.stringify(x).slice(0, 300);

async function signUp(email) {
  const r = await fetch(`${AUTH}/accounts:signUp?key=fake`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'Legend123!', returnSecureToken: true }) });
  const d = await r.json(); return { uid: d.localId, idToken: d.idToken, email };
}
/** An account with a chosen UID (the Auth emulator's admin API), signed in. */
async function signUpAs(uid, email) {
  const r = await fetch(`${AUTH}/projects/shadow-nexus-wave/accounts`, { method: 'POST', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ localId: uid, email, password: 'Legend123!' }) });
  if (!r.ok) throw new Error(`could not create ${uid}: ${r.status}`);
  const s = await signIn(email);
  return { uid: s.body.localId, idToken: s.body.idToken, email };
}
async function signIn(email) {
  const r = await fetch(`${AUTH}/accounts:signInWithPassword?key=fake`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'Legend123!', returnSecureToken: true }) });
  return { status: r.status, body: await r.json() };
}
const post = (p, b) => fetch(W + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173' }, body: JSON.stringify(b) }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));
/** One admin's calls: adm.call(op, args) with its ID token and current admin session. */
function admin(user) {
  const a = { user, session: null };
  a.call = (op, args = {}) => post(`/legends/admin/${op}`, { idToken: user.idToken, session: a.session, ...args });
  a.start = async (args = {}) => { const r = await post('/legends/admin/session', { idToken: user.idToken, ...args }); if (r.status === 200) a.session = r.body.session; return r; };
  return a;
}
// Firestore REST as an app user (security rules apply).
const fsReq = (token, method, path, body) => fetch(`${FS}/${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(r => r.status);
function toFs(v) {
  if (v === null) return { nullValue: null };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toFs) } };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toFs(x)])) } };
}
const fields = o => toFs(o).mapValue.fields;
const userCreate = (t, col, id, data) => fsReq(t, 'POST', `${col}?documentId=${encodeURIComponent(id)}`, { fields: fields(data) });
const userSet = (t, path, data) => fsReq(t, 'PATCH', path, { fields: fields(data) });
const userUpdate = (t, path, data) => fsReq(t, 'PATCH', `${path}?${Object.keys(data).map(k => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&')}&currentDocument.exists=true`, { fields: fields(data) });
const userGet = (t, path) => fsReq(t, 'GET', path);
const userDelete = (t, path) => fsReq(t, 'DELETE', path);
// TOTP (RFC 6238), as an authenticator app computes it.
function b32dec(s) { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, val = 0; const out = []; for (const ch of s.replace(/=+$/, '')) { val = (val << 5) | A.indexOf(ch); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(out); }
function totp(secret, step = Math.floor(Date.now() / 30000)) {
  const msg = Buffer.alloc(8); msg.writeUInt32BE(Math.floor(step / 2 ** 32), 0); msg.writeUInt32BE(step >>> 0, 4);
  const h = crypto.createHmac('sha1', b32dec(secret)).update(msg).digest(); const o = h[h.length - 1] & 15;
  return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0');
}
const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
const b64u = o => Buffer.from(JSON.stringify(o)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
/** An emulator-style (unsigned) ID token whose sign-in is `ageSec` old. */
const oldToken = (uid, ageSec) => { const now = Math.floor(Date.now() / 1000); return `${b64u({ alg: 'none', typ: 'JWT' })}.${b64u({ aud: 'shadow-nexus-wave', iss: 'https://securetoken.google.com/shadow-nexus-wave', sub: uid, user_id: uid, auth_time: now - ageSec, iat: now - 60, exp: now + 3000, firebase: { sign_in_provider: 'password' } })}.`; };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const auditOf = async (action, targetUid) => (await adminList('adminAudit')).filter(x => x.action === action && (!targetUid || x.targetUid === targetUid));

(async () => {
  await resetEmulators();
  const names = ['owner', 'supa', 'moddy', 'fin', 'supp', 'ratey', 'ash', 'bex', 'cy', 'dee', 'legacymod'];
  const U = {};
  for (const n of names) U[n] = n === 'owner' ? await signUpAs(OWNER_UID, 'owner@test.dev') : await signUp(`${n}@test.dev`);
  for (const n of names) await adminSet(`users/${U[n].uid}`, { uid: U[n].uid, displayName: n[0].toUpperCase() + n.slice(1), displayNameLower: n, username: n, usernameLower: n, avatar: '', role: n === 'legacymod' ? 'moderator' : 'member', followerCount: 0, giftCoinsReceived: 0, createdAt: new Date() });
  for (const n of names) await adminSet(`usernames/${n}`, { uid: U[n].uid });
  const O = admin(U.owner), SA = admin(U.supa), MO = admin(U.moddy), FI = admin(U.fin), SU = admin(U.supp), RL = admin(U.ratey), ASH = admin(U.ash);

  // ── Unauthorized access ────────────────────────────────────────────────
  let r = await post('/legends/admin/me', {});
  ok(r.status === 401 && r.body.error === 'unauthenticated', `no ID token → 401 (${r.status})`);
  r = await post('/legends/admin/me', { idToken: 'garbage' });
  ok(r.status === 401, 'bad ID token → 401');
  r = await ASH.call('me');
  ok(r.status === 403 && r.body.error === 'not_admin', `regular Legend → 403 not_admin (${r.status} ${j(r.body)})`);
  r = await ASH.call('dashboard');
  ok(r.status === 403 && r.body.error === 'not_admin', 'regular Legend → dashboard refused');
  r = await ASH.call('users/ban', { uid: U.bex.uid, reason: 'nope nope', confirm: 'bex' });
  ok(r.status === 403 && r.body.error === 'not_admin', 'regular Legend → ban refused');
  r = await ASH.start();
  ok(r.status === 403, 'regular Legend → no admin session');
  r = await post('/legends/admin/nope', { idToken: U.owner.idToken });
  ok(r.status === 404, 'unknown admin operation → 404');
  r = await fetch(`${W}/legends/admin/me`, { method: 'GET' });
  ok(r.status !== 200, 'GET on an admin route is not served');
  ok((await userCreate(U.ash.idToken, 'adminRoles', U.ash.uid, { role: 'owner' })) === 403, 'rules: nobody can make themselves an admin (adminRoles create)');
  ok((await userGet(U.ash.idToken, `adminRoles/${U.owner.uid}`)) === 403, 'rules: adminRoles is not readable by app users');
  ok((await userGet(U.owner.idToken, `adminRoles/${U.owner.uid}`)) === 403, 'rules: not even the owner reads adminRoles from the app');
  ok((await userGet(U.owner.idToken, 'adminAudit/x')) === 403, 'rules: adminAudit is not readable from the app');
  ok((await userCreate(U.ash.idToken, 'adminAudit', 'forged', { action: 'x' })) === 403, 'rules: audit records cannot be forged from the app');
  ok((await userUpdate(U.legacymod.idToken, `users/${U.legacymod.uid}`, { role: 'founder' })) === 403, 'rules: a legacy moderator cannot make themselves founder');
  ok((await userUpdate(U.legacymod.idToken, `users/${U.ash.uid}`, { displayName: 'pwned' })) === 403, 'rules: a legacy moderator cannot edit other profiles');
  ok((await userUpdate(U.ash.idToken, `users/${U.ash.uid}`, { bio: 'hello' })) === 200, 'rules: a Legend still edits their own profile');
  const denied = await auditOf('access_denied');
  ok(denied.some(x => x.actorUid === U.ash.uid), 'refused attempts are written to the audit log');

  // ── Owner access, sessions ─────────────────────────────────────────────
  r = await O.call('me');
  ok(r.status === 200 && r.body.admin.role === 'owner' && r.body.admin.permissions.includes('roles.manage'), `owner → me (${j(r.body)})`);
  r = await O.call('dashboard');
  ok(r.status === 401 && r.body.error === 'session_required', 'admin operations need an admin session');
  r = await post('/legends/admin/dashboard', { idToken: U.owner.idToken, session: 'x'.repeat(43) });
  ok(r.status === 401 && r.body.error === 'session_expired', 'unknown session → 401');
  r = await post('/legends/admin/session', { idToken: oldToken(U.owner.uid, 13 * 3600) });
  ok(r.status === 401 && r.body.error === 'reauth_required', 'a sign-in older than 12 hours must sign in again (no 2FA)');
  r = await O.start();
  ok(r.status === 200 && r.body.session && r.body.admin.role === 'owner' && !r.body.limited, `owner session (${j(r.body)})`);
  const ownerS0 = O.session;
  r = await post('/legends/admin/dashboard', { idToken: U.ash.idToken, session: ownerS0 });
  ok(r.status === 403, "someone else's session token is useless");
  r = await O.call('dashboard');
  ok(r.status === 200 && r.body.users.registered === names.length && typeof r.body.users.online === 'number', `dashboard (${j(r.body.users)})`);
  ok(r.body.live && r.body.live.active === 0 && r.body.battles.active === 0 && r.body.coins.circulation === 0, `dashboard live/battles/coins (${j([r.body.live, r.body.battles, r.body.coins])})`);
  ok(r.body.moderation.pendingReports === 0 && r.body.gifts.last24h.count === 0, 'dashboard moderation and gifts');
  r = await O.call('health');
  const chk = Object.fromEntries((r.body.checks || []).map(x => [x.name, x]));
  ok(r.status === 200 && chk.firestore?.ok && chk.realtime_database?.ok && chk.auth_admin?.ok && chk.r2_storage?.ok, `platform health (${j(r.body.checks?.map(x => [x.name, x.ok]))})`);

  // ── Two-factor sign-in ─────────────────────────────────────────────────
  r = await O.call('2fa/setup');
  ok(r.status === 200 && /^[A-Z2-7]{32}$/.test(r.body.secret) && r.body.uri.startsWith('otpauth://totp/LEGENDS'), '2FA setup gives a secret and an authenticator link');
  const secret = r.body.secret;
  r = await O.call('2fa/enable', { code: '000000' });
  ok(r.status === 401 && r.body.error === 'mfa_invalid', 'a wrong code does not turn on 2FA');
  const step0 = Math.floor(Date.now() / 30000);
  r = await O.call('2fa/enable', { code: totp(secret, step0) });
  ok(r.status === 200 && r.body.recoveryCodes?.length === 8, '2FA on, with 8 recovery codes');
  const recovery = r.body.recoveryCodes;
  ok((await adminGet(`adminSecurity/${U.owner.uid}`)).totpEnabled === true, '2FA secret kept server-side only');
  ok((await userGet(U.owner.idToken, `adminSecurity/${U.owner.uid}`)) === 403, 'rules: the 2FA secret is not readable from the app');
  r = await post('/legends/admin/session', { idToken: U.owner.idToken });
  ok(r.status === 401 && r.body.error === 'mfa_required', 'with 2FA on, a session needs the code');
  r = await post('/legends/admin/session', { idToken: U.owner.idToken, code: totp(secret, step0) });
  ok(r.status === 401 && r.body.error === 'mfa_invalid', 'a code cannot be used twice');
  r = await O.start({ code: totp(secret, step0 + 1) });
  ok(r.status === 200 && r.body.mfa.verified === true, `session with the authenticator code (${r.status} ${j(r.body)})`);
  const ownerS1 = O.session;
  r = await post('/legends/admin/session', { idToken: U.owner.idToken, code: recovery[0] });
  ok(r.status === 200 && r.body.mfa.recoveryLeft === 7, 'a recovery code works once');
  const ownerS2 = r.body.session;
  r = await post('/legends/admin/session', { idToken: U.owner.idToken, code: recovery[0] });
  ok(r.status === 401, 'a used recovery code is refused');
  O.session = ownerS1;

  // ── Roles: only the owner assigns them ─────────────────────────────────
  r = await O.call('roles/set', { uid: U.supa.uid, role: 'super_admin', confirm: 'wrong' });
  ok(r.status === 400 && r.body.error === 'confirmation_required', 'role change needs the typed @name');
  r = await O.call('roles/set', { uid: U.owner.uid, role: 'moderator', confirm: 'owner' });
  ok(r.status === 400 && r.body.error === 'cannot_change_own_role', 'nobody changes their own role');
  r = await O.call('roles/set', { uid: U.ash.uid, role: 'owner', confirm: 'ash' });
  ok(r.status === 400 && r.body.error === 'bad_role', 'the owner role cannot be granted here');
  for (const [n, role] of [['supa', 'super_admin'], ['moddy', 'moderator'], ['fin', 'finance_admin'], ['supp', 'support_admin'], ['ratey', 'finance_admin']]) {
    r = await O.call('roles/set', { uid: U[n].uid, role, confirm: `@${n}` });
    ok(r.status === 200 && r.body.role === role, `owner grants ${role} to @${n}`);
  }
  r = await O.call('roles/set', { uid: U.ash.uid, role: 'super_admin', permissions: ['dashboard.view', 'users.view', 'roles.manage', 'bogus'], confirm: 'ash' });
  ok(r.status === 200 && r.body.permissions.join() === 'dashboard.view,users.view', `custom super admin: owner-only and unknown permissions dropped (${j(r.body)})`);
  ok((await auditOf('role_grant')).length === 6, 'each grant is in the audit log');
  for (const a of [SA, MO, FI, SU, RL, ASH]) { r = await a.start(); ok(r.status === 200, `@${a.user.email.split('@')[0]} admin session`); }
  r = await SA.call('roles/set', { uid: U.bex.uid, role: 'moderator', confirm: 'bex' });
  ok(r.status === 403 && r.body.perm === 'roles.manage', 'a super admin cannot assign roles');
  r = await SA.call('roles/set', { uid: U.supa.uid, role: 'moderator', confirm: 'supa' });
  ok(r.status === 403, 'a super admin cannot change their own role');
  r = await MO.call('roles/list');
  ok(r.status === 403, 'a moderator cannot see the roles list');
  r = await O.call('roles/list');
  ok(r.status === 200 && r.body.roles.length === 7 && r.body.roles.some(x => x.uid === U.owner.uid && x.role === 'owner' && x.twoFactor), 'owner sees every admin and their 2FA');
  r = await O.call('roles/remove', { uid: U.owner.uid, confirm: 'owner' });
  ok(r.status === 400, 'the owner cannot remove themselves');
  r = await MO.call('wallets/adjust', { uid: U.ash.uid, type: 'promo', amount: 5, reason: 'gift for you', confirm: '5' });
  ok(r.status === 403 && r.body.perm === 'wallets.view', 'a moderator cannot touch wallets');
  r = await FI.call('users/ban', { uid: U.bex.uid, reason: 'nope nope', confirm: 'bex' });
  ok(r.status === 403 && r.body.perm === 'users.ban', 'a finance admin cannot ban');
  r = await SU.call('users/suspend', { uid: U.bex.uid, reason: 'nope nope', confirm: 'bex', days: 1 });
  ok(r.status === 403 && r.body.perm === 'users.suspend', 'a support admin cannot suspend');
  r = await ASH.call('users/search', { q: 'be' });
  ok(r.status === 200 && r.body.users.some(u => u.uid === U.bex.uid), 'custom super admin can do what was granted (search)');
  r = await ASH.call('users/history', { uid: U.bex.uid });
  ok(r.status === 403 && r.body.perm === 'users.history', "custom super admin can't do what wasn't granted");
  r = await O.call('roles/remove', { uid: U.ash.uid, confirm: 'ash' });
  ok(r.status === 200 && r.body.revokedSessions >= 1, 'owner removes a role (its sessions end)');
  r = await ASH.call('users/search', { q: 'be' });
  ok(r.status === 403 && r.body.error === 'not_admin', 'a removed admin is locked out at once');

  // ── The permanent owner ────────────────────────────────────────────────
  // One account is owner: the UID pinned in the Worker (and the rules). No adminRoles record makes
  // anyone else owner or demotes it, and no other admin can act on that account.
  const src = f => require('fs').readFileSync(require('path').join(__dirname, f), 'utf8');
  ok(U.owner.uid === OWNER_UID, `the owner signs in as the pinned Firebase Auth UID (${U.owner.uid})`);
  ok(src('../worker/admin-api.js').includes(`export const OWNER_UID = '${OWNER_UID}';`) && src('../../firestore-wave.rules').includes(`return '${OWNER_UID}';`), 'the Worker and the rules pin the same UID');
  ok((await adminGet(`adminRoles/${OWNER_UID}`)) === null, 'the owner has no adminRoles record: the role comes from the Worker alone');
  const RR = await import(require('url').pathToFileURL(require('path').join(__dirname, '../shared/admin-roles.js')).href);
  const everything = [...RR.PERMISSIONS, ...RR.OWNER_ONLY].map(p => p.id);
  r = await O.call('me');
  ok(r.status === 200 && r.body.admin.role === 'owner' && everything.every(p => r.body.admin.permissions.includes(p)), `the owner has every permission (${r.body.admin?.permissions?.length}/${everything.length})`);
  // An owner record for another account (say, typed into the Firebase console) grants nothing.
  await adminSet(`adminRoles/${U.dee.uid}`, { role: 'owner' });
  const DEE = admin(U.dee);
  r = await DEE.call('me');
  ok(r.status === 403 && r.body.error === 'not_admin', `an owner record for another account grants nothing (${r.status} ${r.body.error})`);
  r = await DEE.start();
  ok(r.status === 403, '… and no admin session');
  r = await O.call('roles/list');
  ok(r.status === 200 && r.body.roles[0]?.uid === OWNER_UID && r.body.roles[0].permanent && r.body.roles[0].grantedBy === 'Permanent owner'
    && r.body.roles.filter(x => x.role === 'owner').length === 1 && !r.body.roles.some(x => x.uid === U.dee.uid), 'the roles list shows one owner: the permanent one');
  r = await O.call('roles/remove', { uid: U.dee.uid, confirm: 'dee' });
  ok(r.status === 200 && (await adminGet(`adminRoles/${U.dee.uid}`)) === null, 'the owner can clear such a record');
  // A record under the owner's own UID can't demote them.
  await adminSet(`adminRoles/${OWNER_UID}`, { role: 'support_admin' });
  r = await O.call('me');
  ok(r.status === 200 && r.body.admin.role === 'owner' && r.body.admin.permissions.includes('roles.manage'), "a record under the owner's UID cannot demote the owner");
  await adminDelete(`adminRoles/${OWNER_UID}`);
  // Owner-only permissions planted in a super admin's record are dropped, so nobody else can manage roles.
  await adminSet(`adminRoles/${U.cy.uid}`, { role: 'super_admin', permissions: ['users.view', 'roles.manage', 'security.manage', 'wallets.approve'] });
  const CY = admin(U.cy);
  r = await CY.start();
  ok(r.status === 200 && r.body.admin.permissions.join() === 'users.view', `owner-only permissions in a record are ignored (${j(r.body.admin?.permissions)})`);
  r = await CY.call('roles/set', { uid: OWNER_UID, role: 'support_admin', confirm: 'owner' });
  ok(r.status === 403 && r.body.perm === 'roles.manage', "so no one else can change the owner's role");
  await CY.call('session/end');
  await adminDelete(`adminRoles/${U.cy.uid}`);
  // No other admin acts on the owner's account.
  const atOwner = { uid: OWNER_UID, confirm: 'owner', reason: 'testing the owner' };
  for (const [who, a] of [['super admin', SA], ['moderator', MO]]) {
    r = await a.call('users/warn', atOwner);
    ok(r.status === 403 && r.body.error === 'target_is_owner', `a ${who} cannot warn the owner (${r.status} ${r.body.error})`);
    r = await a.call('users/suspend', { ...atOwner, days: 1 });
    ok(r.status === 403 && r.body.error === 'target_is_owner', `a ${who} cannot suspend the owner`);
    r = await a.call('users/ban', { ...atOwner, blockSignIn: true });
    ok(r.status === 403 && r.body.error === 'target_is_owner', `a ${who} cannot ban the owner or block their sign-in`);
    r = await a.call('live/restrict', { ...atOwner, days: 1 });
    ok(r.status === 403 && r.body.error === 'target_is_owner', `a ${who} cannot stop the owner going live`);
  }
  r = await SU.call('users/warn', atOwner);
  ok(r.status === 403, 'nor a support admin');
  ok(!(await adminGet(`users/${OWNER_UID}`)).moderation && (await adminList(`notifications/${OWNER_UID}/items`)).every(n => n.type !== 'admin_warning'), "the owner's account has no restriction, warning or notice");
  const ownerAuth = await fetch(`${AUTH}/projects/shadow-nexus-wave/accounts:lookup`, { method: 'POST', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ localId: [OWNER_UID] }) }).then(x => x.json());
  ok(ownerAuth.users?.[0] && !ownerAuth.users[0].disabled && (await signIn('owner@test.dev')).status === 200, 'and the owner can still sign in');
  await adminSet(`liveRooms/${OWNER_UID}`, { hostId: OWNER_UID, status: 'live', isLive: true, engine: 'livekit', title: 'Owner live', seats: {}, startedAt: Date.now(), heartbeatAt: Date.now() });
  r = await SA.call('live/end', { host: OWNER_UID, reason: 'testing the owner', confirm: 'owner' });
  ok(r.status === 403 && r.body.error === 'target_is_owner' && (await adminGet(`liveRooms/${OWNER_UID}`)).status === 'live', "no other admin can end the owner's live");
  await adminDelete(`liveRooms/${OWNER_UID}`);
  await adminSet('videos/ownerpost', { creatorId: OWNER_UID, mediaType: 'text', caption: 'from the owner', status: 'published', visibility: 'public', comments: 1 });
  await adminSet('videos/ownerpost/comments/oc1', { authorId: OWNER_UID, text: 'owner comment' });
  const oconv = [OWNER_UID, U.bex.uid].sort().join('_');
  await adminSet(`waveDMs/${oconv}`, { participants: [OWNER_UID, U.bex.uid].sort() });
  await adminSet(`waveDMs/${oconv}/msgs/om1`, { senderUid: OWNER_UID, receiverUid: U.bex.uid, text: 'hello' });
  for (const [type, targetId] of [['post', 'ownerpost'], ['comment', 'ownerpost/oc1'], ['message', `${oconv}/om1`]]) {
    r = await MO.call('content/remove', { type, targetId, reason: 'testing the owner', confirm: 'REMOVE' });
    ok(r.status === 403 && r.body.error === 'target_is_owner', `a moderator cannot remove the owner's ${type} (${r.status} ${r.body.error})`);
  }
  ok((await adminGet('videos/ownerpost')).status === 'published' && !!(await adminGet('videos/ownerpost/comments/oc1')) && !(await adminGet(`waveDMs/${oconv}/msgs/om1`)).deleted, "the owner's post, comment and message are untouched");
  for (const p of ['videos/ownerpost/comments/oc1', 'videos/ownerpost', `waveDMs/${oconv}/msgs/om1`, `waveDMs/${oconv}`]) await adminDelete(p);
  r = await SA.call('sessions/revoke', { id: sha256(O.session) });
  ok(r.status === 403, `no other admin can sign the owner out (${r.status} ${r.body.error})`);
  r = await SA.call('2fa/reset', { uid: OWNER_UID, confirm: 'owner' });
  ok(r.status === 403, "or reset the owner's two-factor sign-in");
  r = await SA.call('roles/remove', { uid: OWNER_UID, confirm: 'owner' });
  ok(r.status === 403, "or remove the owner's role");
  r = await SA.call('users/delete', { uid: OWNER_UID, confirm: 'owner' });
  ok(r.status === 404, 'and there is no operation that deletes accounts');
  r = await O.call('dashboard');
  ok(r.status === 200, "the owner's admin session still works");

  // ── Users ──────────────────────────────────────────────────────────────
  r = await SU.call('users/search', { q: '@CY' });
  ok(r.status === 200 && r.body.users[0]?.uid === U.cy.uid, 'search by @name');
  r = await SU.call('users/search', { q: 'dee@test.dev' });
  ok(r.status === 200 && r.body.users[0]?.uid === U.dee.uid, 'search by email (Firebase Auth)');
  r = await SU.call('users/search', { q: U.bex.uid });
  ok(r.status === 200 && r.body.users[0]?.uid === U.bex.uid, 'search by uid');
  const copy = 'snx_social_AbCdEfGhIjKlMnOpQrSt', copyDoc = { uid: copy, username: 'bex', displayName: 'Bex', displayNameLower: 'bex', linkedToShadowNexusSocial: true, createdAt: new Date() };
  await adminSet(`users/${copy}`, copyDoc);
  const has = async p => (await SU.call('users/search', p)).body.users.some(u => u.uid === copy);
  ok(!(await has({})) && !(await has({ q: 'bex' })) && !(await has({ q: '@bex' })), "the older site's unused copy of a profile isn't listed or found by name");
  ok(await has({ q: copy }), 'its account id still finds it');
  await adminSet(`users/${copy}`, { ...copyDoc, moderation: { status: 'suspended' } });
  ok(await has({ filter: 'suspended' }), 'and a restricted one is still listed as restricted');
  await adminSet(`users/${copy}`, { ...copyDoc, lastActiveAt: new Date() });
  ok(await has({}) && await has({ q: 'bex' }), 'once it uses LEGENDS it is listed like everyone else');
  await adminDelete(`users/${copy}`);
  r = await SU.call('users/search', { filter: 'admins' });
  ok(r.status === 200 && r.body.users.length === 6 && r.body.users.every(u => u.adminRole), 'list admins');
  r = await SU.call('users/get', { uid: U.bex.uid });
  ok(r.status === 200 && r.body.auth.email === 'bex@test.dev' && r.body.user.username === 'bex' && r.body.wallet && r.body.wallet.coins === 0, `account information (${j(r.body.auth)})`);
  r = await MO.call('users/get', { uid: U.bex.uid });
  ok(r.status === 200 && r.body.wallet === null, 'a moderator sees the account but not its wallet');
  r = await SU.call('users/warn', { uid: U.cy.uid, reason: 'Spam in chat', message: 'Please stop spamming.' });
  ok(r.status === 200 && r.body.warnings === 1, 'warning recorded');
  ok((await adminGet(`users/${U.cy.uid}`)).moderation?.warnings === 1, 'warning count on the profile');
  ok((await adminList(`notifications/${U.cy.uid}/items`)).some(n => n.type === 'admin_warning' && n.text === 'Please stop spamming.'), 'warned Legend notified');

  // Suspend
  r = await MO.call('users/suspend', { uid: U.bex.uid, days: 3, reason: 'Harassment', confirm: 'nope' });
  ok(r.status === 400 && r.body.error === 'confirmation_required', 'suspension needs the typed @name');
  r = await MO.call('users/suspend', { uid: U.bex.uid, days: 3, confirm: 'bex' });
  ok(r.status === 400 && r.body.error === 'reason_required', 'suspension needs a reason');
  r = await MO.call('users/suspend', { uid: U.bex.uid, days: 3, reason: 'Harassment in comments', message: 'Three days off.', confirm: '@bex' });
  ok(r.status === 200 && r.body.caseId, `suspended for 3 days (${j(r.body)})`);
  let bex = await adminGet(`users/${U.bex.uid}`);
  ok(bex.moderation.status === 'suspended' && Math.abs(Date.parse(bex.moderation.until) - Date.now() - 3 * 86400e3) < 120e3, 'profile shows the suspension and its end');
  ok((await adminGet(`moderationCases/${r.body.caseId}`)).reason === 'Harassment in comments', 'the reason is kept in a private case record');
  ok((await userGet(U.bex.idToken, `moderationCases/${r.body.caseId}`)) === 403, 'rules: case records are private');
  ok((await auditOf('user_suspend', U.bex.uid)).length === 1, 'suspension in the audit log');
  r = await MO.call('users/suspend', { uid: U.supa.uid, days: 1, reason: 'testing ranks', confirm: 'supa' });
  ok(r.status === 403 && r.body.error === 'target_outranks_you', 'a moderator cannot suspend a super admin');
  r = await SA.call('users/ban', { uid: U.owner.uid, reason: 'testing ranks', confirm: 'owner' });
  ok(r.status === 403 && r.body.error === 'target_is_owner', 'nobody restricts the owner');
  r = await MO.call('users/suspend', { uid: U.moddy.uid, days: 1, reason: 'testing self', confirm: 'moddy' });
  ok(r.status === 400 && r.body.error === 'cannot_target_yourself', 'nobody restricts themselves');

  // What a suspended Legend can't do (rules and Worker).
  const bt = U.bex.idToken;
  ok((await userCreate(bt, 'videos', 'bexpost', { creatorId: U.bex.uid, mediaType: 'text', caption: 'x', status: 'published', visibility: 'public' })) === 403, 'rules: suspended → cannot post');
  await adminSet('videos/ashpost', { creatorId: U.ash.uid, mediaType: 'text', caption: 'hi', status: 'published', visibility: 'public', comments: 0 });
  ok((await userCreate(bt, 'videos/ashpost/comments', 'c1', { authorId: U.bex.uid, text: 'mean' })) === 403, 'rules: suspended → cannot comment');
  ok((await userCreate(bt, 'follows', `${U.bex.uid}_${U.ash.uid}`, { follower: U.bex.uid, followee: U.ash.uid })) === 403, 'rules: suspended → cannot follow');
  const conv = [U.bex.uid, U.ash.uid].sort().join('_');
  await adminSet(`waveDMs/${conv}`, { participants: [U.bex.uid, U.ash.uid].sort() });
  ok((await userCreate(bt, `waveDMs/${conv}/msgs`, 'm1', { senderUid: U.bex.uid, receiverUid: U.ash.uid, text: 'hey' })) === 403, 'rules: suspended → cannot message');
  await adminSet(`liveRooms/${U.ash.uid}`, { hostId: U.ash.uid, status: 'live', isLive: true, engine: 'livekit', title: 'Ash live', seats: {}, startedAt: Date.now(), heartbeatAt: Date.now() });
  ok((await userCreate(bt, `liveRooms/${U.ash.uid}/liveMessages`, 'l1', { userId: U.bex.uid, type: 'chat', text: 'hey' })) === 403, 'rules: suspended → cannot chat in a live');
  ok((await userSet(bt, `liveRooms/${U.bex.uid}`, { hostId: U.bex.uid, status: 'live', isLive: true, engine: 'livekit' })) === 403, 'rules: suspended → cannot go live');
  const cohostAsk = uid => ({ uid, status: 'pending', kind: 'request' });
  ok((await userCreate(bt, `liveRooms/${U.ash.uid}/invites`, U.bex.uid, cohostAsk(U.bex.uid))) === 403, 'rules: suspended → cannot ask to co-host');
  ok((await userCreate(U.dee.idToken, `liveRooms/${U.ash.uid}/invites`, U.dee.uid, cohostAsk(U.dee.uid))) === 200, 'rules: others still ask to co-host');
  const duel = (a, b) => ({ a, b, participants: [a, b], status: 'invited', scoreA: 0, scoreB: 0, durationSec: 60 });
  ok((await userCreate(bt, 'battles', 'duel-bex', duel(U.bex.uid, U.ash.uid))) === 403, 'rules: suspended → cannot start a battle');
  ok((await userCreate(U.dee.idToken, 'battles', 'duel-dee', duel(U.dee.uid, U.ash.uid))) === 200, 'rules: others still start battles');
  const flameDay = Math.floor(Date.now() / 86400e3) * 86400e3;
  ok((await userCreate(bt, 'flames', `${U.bex.uid}_ashpost`, { uid: U.bex.uid, postId: 'ashpost', creatorId: U.ash.uid, day: flameDay })) === 403, 'rules: suspended → cannot send flames');
  ok((await userCreate(U.dee.idToken, 'flames', `${U.dee.uid}_ashpost`, { uid: U.dee.uid, postId: 'ashpost', creatorId: U.ash.uid, day: flameDay })) === 200, 'rules: others still send flames');
  ok((await userUpdate(bt, `users/${U.bex.uid}`, { moderation: { status: 'active' } })) === 403, 'rules: a Legend cannot lift their own suspension');
  ok((await userDelete(bt, `users/${U.bex.uid}`)) === 403, 'rules: a suspended Legend cannot delete the profile to start over');
  ok((await userCreate(U.dee.idToken, `liveRooms/${U.ash.uid}/liveMessages`, 'l2', { userId: U.dee.uid, type: 'chat', text: 'hey' })) === 200, 'rules: others still chat');
  ok((await userCreate(U.dee.idToken, 'follows', `${U.dee.uid}_${U.ash.uid}`, { follower: U.dee.uid, followee: U.ash.uid })) === 200, 'rules: others still follow');
  await adminSet(`wallets/${U.bex.uid}`, { uid: U.bex.uid, shadowCoins: 100 });
  r = await post('/legends/gift', { idToken: bt, giftId: 'black_cat', recipientUid: U.ash.uid, context: { type: 'profile', id: U.ash.uid }, clientTxId: 'susp-tx-0001' });
  ok(r.status === 403 && r.body.error === 'account_restricted', 'Worker: suspended → cannot send gifts');
  const fd = new FormData(); fd.append('idToken', bt); fd.append('folder', 'posts'); fd.append('file', new Blob([PNG], { type: 'image/png' }), 'x.png');
  r = await fetch(`${W}/legends/upload`, { method: 'POST', headers: { Origin: 'http://127.0.0.1:5173' }, body: fd }).then(async x => ({ status: x.status, body: await x.json() }));
  ok(r.status === 403 && r.body.error === 'account_restricted', 'Worker: suspended → cannot upload');
  r = await post('/legends/account/status', { idToken: bt });
  ok(r.status === 200 && r.body.account?.status === 'suspended' && r.body.account.case?.reason === 'Harassment in comments', `restricted Legend sees why (${j(r.body)})`);
  r = await post('/legends/appeal', { idToken: bt, message: 'short' });
  ok(r.status === 400, 'an appeal needs a real message');
  r = await post('/legends/appeal', { idToken: bt, message: 'I am sorry, it was a misunderstanding.' });
  ok(r.status === 200 && r.body.id, 'appeal sent');
  const appealId = r.body.id;
  r = await post('/legends/appeal', { idToken: bt, message: 'Please, again, another appeal.' });
  ok(r.status === 409 && r.body.error === 'already_appealed', 'one appeal per decision');
  r = await post('/legends/appeal', { idToken: U.cy.idToken, message: 'I am not even restricted, hello.' });
  ok(r.status === 409 && r.body.error === 'nothing_to_appeal', 'only restricted Legends appeal');
  r = await SU.call('appeals/list');
  ok(r.status === 200 && r.body.appeals.some(a => a.id === appealId && a.caseReason === 'Harassment in comments'), 'support sees the appeal');
  r = await MO.call('appeals/decide', { id: appealId, approve: false });
  ok(r.status === 400 && r.body.error === 'response_required', 'a denial needs an answer');
  r = await MO.call('appeals/decide', { id: appealId, approve: true, response: 'Accepted, welcome back.' });
  ok(r.status === 200 && r.body.approved, 'appeal approved');
  bex = await adminGet(`users/${U.bex.uid}`);
  ok(bex.moderation.status === 'active', 'approved appeal lifts the suspension');
  ok((await userCreate(bt, 'videos', 'bexpost', { creatorId: U.bex.uid, mediaType: 'text', caption: 'back', status: 'published', visibility: 'public' })) === 200, 'rules: restored Legend posts again');
  r = await MO.call('appeals/decide', { id: appealId, approve: true, response: 'again' });
  ok(r.status === 409, 'an appeal is decided once');

  // Ban with sign-in blocked, then unban.
  r = await MO.call('users/ban', { uid: U.cy.uid, reason: 'Scam links', confirm: 'cy', blockSignIn: true });
  ok(r.status === 200 && r.body.signInBlocked === true, `banned with sign-in turned off (${j(r.body)})`);
  r = await signIn('cy@test.dev');
  ok(r.status === 400 && /USER_DISABLED/.test(r.body.error?.message || ''), `banned Legend cannot sign in (${j(r.body.error)})`);
  ok((await adminGet(`users/${U.cy.uid}`)).moderation.status === 'banned', 'profile shows the ban');
  r = await MO.call('users/restore', { uid: U.cy.uid, reason: 'wrong op' });
  ok(r.status === 409 && r.body.error === 'not_suspended', 'restore is for suspensions, unban for bans');
  r = await MO.call('users/unban', { uid: U.cy.uid, reason: 'Reviewed again' });
  ok(r.status === 200 && r.body.signInRestored === true, 'unbanned, sign-in on again');
  r = await signIn('cy@test.dev');
  ok(r.status === 200 && r.body.idToken, 'unbanned Legend signs in');
  U.cy.idToken = r.body.idToken;
  r = await MO.call('users/history', { uid: U.cy.uid });
  const kinds = (r.body.history || []).map(e => e.kind);
  ok(r.status === 200 && kinds.includes('case') && kinds.includes('admin') && kinds.includes('account'), `account history (${j(kinds)})`);
  r = await SU.call('users/suspend', { uid: U.dee.uid, days: 1, reason: 'x', confirm: 'dee' });
  ok(r.status === 403, 'support admin still cannot suspend');

  // ── Coins and wallets ──────────────────────────────────────────────────
  r = await FI.call('wallets/adjust', { uid: U.ash.uid, type: 'promo', amount: 500, reason: 'Launch week promo', confirm: '499' });
  ok(r.status === 400 && r.body.error === 'confirmation_required', 'adjustment needs the amount typed again');
  r = await FI.call('wallets/adjust', { uid: U.ash.uid, type: 'promo', amount: 500, confirm: '500' });
  ok(r.status === 400 && r.body.error === 'reason_required', 'adjustment needs a reason');
  r = await FI.call('wallets/adjust', { uid: U.ash.uid, type: 'promo', amount: -5, reason: 'negative promo', confirm: '-5' });
  ok(r.status === 400 && r.body.error === 'bad_amount', 'promotional coins are positive');
  r = await FI.call('wallets/adjust', { uid: U.ash.uid, type: 'promo', amount: 500, reason: 'Launch week promo', userMessage: 'Enjoy!', confirm: '500' });
  ok(r.status === 200 && !r.body.pending && r.body.before === 0 && r.body.after === 500, `promo coins issued (${j(r.body)})`);
  ok((await adminGet(`wallets/${U.ash.uid}`)).shadowCoins === 500, 'wallet balance updated');
  const adj = await adminGet(`walletAdjustments/${r.body.id}`);
  ok(adj.status === 'applied' && adj.reason === 'Launch week promo' && adj.before === 0 && adj.after === 500 && adj.by === U.fin.uid, 'adjustment record with reason, before and after');
  ok((await auditOf('wallet_promo', U.ash.uid)).length === 1, 'promo in the audit log');
  ok((await adminList(`notifications/${U.ash.uid}/items`)).some(n => n.type === 'admin_coins' && n.coins === 500), 'Legend told about the coins');
  r = await FI.call('wallets/adjust', { uid: U.ash.uid, type: 'promo', amount: 20000, reason: 'Big creator deal', confirm: '20,000' });
  ok(r.status === 200 && r.body.pending === true, 'over the limit → waits for the owner');
  const pendingId = r.body.id;
  ok((await adminGet(`wallets/${U.ash.uid}`)).shadowCoins === 500, 'nothing changes while pending');
  r = await FI.call('wallets/decide', { id: pendingId, approve: true });
  ok(r.status === 403 && r.body.perm === 'wallets.approve', 'only the owner approves');
  r = await O.call('wallets/pending');
  ok(r.status === 200 && r.body.rows.some(x => x.id === pendingId), 'owner sees pending adjustments');
  r = await O.call('wallets/decide', { id: pendingId, approve: true, note: 'Approved per contract' });
  ok(r.status === 200 && r.body.after === 20500, 'owner approves → applied');
  r = await O.call('wallets/decide', { id: pendingId, approve: true });
  ok(r.status === 409, 'applied once only');
  r = await FI.call('wallets/adjust', { uid: U.ash.uid, type: 'correction', amount: -100, reason: 'Duplicate promo', confirm: '-100' });
  ok(r.status === 200 && r.body.after === 20400, 'correction applied');
  r = await O.call('wallets/adjust', { uid: U.ash.uid, type: 'correction', amount: -999999, reason: 'Too much', confirm: '-999999' });
  ok(r.status === 409 && r.body.error === 'insufficient_balance', 'no negative balances');
  r = await post('/legends/gift', { idToken: U.ash.idToken, giftId: 'black_cat', recipientUid: U.dee.uid, context: { type: 'profile', id: U.dee.uid }, clientTxId: 'promo-tx-0001' });
  ok(r.status === 200, 'promo coins can be gifted');
  r = await FI.call('wallets/get', { uid: U.ash.uid });
  ok(r.status === 200 && r.body.wallet.coins === 20400 - 10 && r.body.sent.length === 1 && r.body.adjustments.length === 3, `wallet view (${j(r.body.wallet)})`);
  r = await FI.call('wallets/transactions', { kind: 'adjustments' });
  ok(r.status === 200 && r.body.rows.length === 3, 'adjustment history');
  r = await FI.call('wallets/transactions', { kind: 'gifts' });
  ok(r.status === 200 && r.body.rows[0]?.giftId === 'black_cat', 'gift transactions');

  // ── Gifts ──────────────────────────────────────────────────────────────
  r = await O.call('gifts/list');
  ok(r.status === 200 && r.body.gifts.length === 6 && r.body.gifts.every(g => g.builtIn), 'gift catalog');
  r = await MO.call('gifts/save', { id: 'black_cat', name: 'Black Cat', coins: 1 });
  ok(r.status === 403, 'a moderator cannot edit gifts');
  r = await FI.call('gifts/save', { id: 'black_cat', name: 'Lucky Cat', coins: 15, enabled: true });
  ok(r.status === 200, 'price and name of a built-in gift changed');
  const up = new FormData(); up.append('idToken', U.fin.idToken); up.append('session', FI.session); up.append('kind', 'image'); up.append('file', new Blob([PNG], { type: 'image/png' }), 'crown.png');
  r = await fetch(`${W}/legends/admin/gifts/upload`, { method: 'POST', headers: { Origin: 'http://127.0.0.1:5173' }, body: up }).then(async x => ({ status: x.status, body: await x.json() }));
  ok(r.status === 200 && /\/legends\/gifts\/assets\/.+\.png$/.test(r.body.url), `gift image uploaded (${j(r.body)})`);
  const img = r.body.url;
  const bad = new FormData(); bad.append('idToken', U.fin.idToken); bad.append('session', FI.session); bad.append('kind', 'image'); bad.append('file', new Blob(['<svg/>'], { type: 'image/svg+xml' }), 'x.svg');
  r = await fetch(`${W}/legends/admin/gifts/upload`, { method: 'POST', headers: { Origin: 'http://127.0.0.1:5173' }, body: bad }).then(x => x.status);
  ok(r === 415, 'SVG and other types refused');
  r = await FI.call('gifts/save', { name: 'Neon Crown', coins: 25, category: 'royal' });
  ok(r.status === 400 && r.body.error === 'image_required', 'a new gift needs an image');
  r = await FI.call('gifts/save', { name: 'Neon Crown', coins: 25, category: 'royal', image: img, enabled: true });
  ok(r.status === 200 && r.body.id === 'neon_crown', 'custom gift added');
  r = await FI.call('gifts/save', { name: 'Neon Crown', coins: 25, image: img });
  ok(r.status === 409, 'gift ids are unique');
  r = await FI.call('gifts/categories', { categories: [{ name: 'Royal' }, { name: 'Classic' }] });
  ok(r.status === 200 && r.body.categories.map(c => c.id).join() === 'royal,classic', 'gift categories saved');
  r = await post('/legends/gift', { idToken: U.ash.idToken, giftId: 'neon_crown', recipientUid: U.dee.uid, context: { type: 'profile', id: U.dee.uid }, clientTxId: 'crown-tx-0001' });
  ok(r.status === 200 && r.body.coins === 25, `custom gift can be sent (${j(r.body)})`);
  ok((await adminGet(`giftTransactions/lg_${U.ash.uid}_crown-tx-0001`)).giftName === 'Neon Crown', 'recorded with its name');
  r = await post('/legends/gift', { idToken: U.ash.idToken, giftId: 'black_cat', recipientUid: U.dee.uid, context: { type: 'profile', id: U.dee.uid }, clientTxId: 'cat-tx-0002' });
  ok(r.status === 200 && r.body.coins === 15 && (await adminGet(`giftTransactions/lg_${U.ash.uid}_cat-tx-0002`)).giftName === 'Lucky Cat', 'new price and name used');
  r = await FI.call('gifts/save', { id: 'neon_crown', name: 'Neon Crown', coins: 25, image: img, enabled: false });
  r = await post('/legends/gift', { idToken: U.ash.idToken, giftId: 'neon_crown', recipientUid: U.dee.uid, context: { type: 'profile', id: U.dee.uid }, clientTxId: 'crown-tx-0002' });
  ok(r.status === 400 && r.body.error === 'gift_disabled', 'a disabled gift cannot be sent');
  r = await FI.call('gifts/delete', { id: 'black_cat', confirm: 'BLACK_CAT' });
  ok(r.status === 409 && r.body.error === 'built_in_gift', 'built-in gifts are turned off, not deleted');
  r = await FI.call('gifts/delete', { id: 'neon_crown', confirm: 'NEON_CROWN' });
  ok(r.status === 200, 'custom gift deleted');
  r = await post('/legends/gift', { idToken: U.ash.idToken, giftId: 'neon_crown', recipientUid: U.dee.uid, context: { type: 'profile', id: U.dee.uid }, clientTxId: 'crown-tx-0003' });
  ok(r.status === 400, 'a deleted gift cannot be sent');
  r = await post('/legends/gift', { idToken: U.ash.idToken, giftId: 'made_up_gift', recipientUid: U.dee.uid, context: { type: 'profile', id: U.dee.uid }, clientTxId: 'crown-tx-0004' });
  ok(r.status === 400 && r.body.error === 'unknown_gift', 'unknown gifts still refused');
  ok((await userSet(U.fin.idToken, 'giftCatalog/hack', { custom: true, name: 'Hack', coins: 1 })) === 403, 'rules: gifts are only edited through the Worker');

  // ── Livestreams and battles ────────────────────────────────────────────
  const now = Date.now();
  await adminSet(`liveRooms/${U.dee.uid}`, { hostId: U.dee.uid, hostName: 'Dee', status: 'live', isLive: true, engine: 'livekit', title: 'Dee battles', startedAt: now, heartbeatAt: now, battleId: 'b1', battleKind: 'stage',
    seats: { [U.bex.uid]: { name: 'Bex', slot: 1 } } });
  await adminSet(`users/${U.dee.uid}`, { ...(await adminGet(`users/${U.dee.uid}`)), isLive: true, createdAt: new Date() });
  await adminSet('battles/b1', { kind: 'stage', room: U.dee.uid, a: U.dee.uid, participants: [U.dee.uid, U.bex.uid], teamOf: { [U.dee.uid]: 't0', [U.bex.uid]: 't1' }, points: { [U.dee.uid]: 12, [U.bex.uid]: 7 },
    scores: { t0: 12, t1: 7 }, teams: 2, format: '1v1', status: 'active', winner: null, durationSec: 180, startsAt: now - 10000, endsAt: now + 170000, createdAt: new Date() });
  r = await MO.call('live/list');
  const dl = (r.body.lives || []).find(x => x.host === U.dee.uid);
  ok(r.status === 200 && dl && dl.cohosts.length === 1 && dl.cohosts[0].uid === U.bex.uid && dl.battleId === 'b1', `active livestreams with co-hosts (${j(r.body.lives)})`);
  r = await MO.call('battles/list');
  const b1 = (r.body.battles || []).find(b => b.id === 'b1');
  ok(r.status === 200 && r.body.scoring === 'taps_only' && b1 && b1.teams.length === 2 && b1.participants.find(p => p.uid === U.dee.uid).taps === 12, `active battles with teams and taps (${j(b1)})`);
  r = await MO.call('battles/get', { id: 'b1' });
  ok(r.status === 200 && /never count/.test(r.body.gifts.note), 'battle view says gifts never score');
  r = await O.call('dashboard');
  ok(r.body.live.active === 2 && r.body.live.cohosts === 1 && r.body.battles.active === 1, `dashboard counts lives, co-hosts and battles (${j([r.body.live, r.body.battles])})`);
  r = await MO.call('live/end', { host: U.dee.uid, reason: 'Unsafe content', confirm: 'nope' });
  ok(r.status === 400 && r.body.error === 'confirmation_required', 'ending a live needs the typed @name');
  r = await SU.call('live/end', { host: U.dee.uid, reason: 'Unsafe content', confirm: 'dee' });
  ok(r.status === 403, 'support admin cannot end lives');
  r = await MO.call('live/end', { host: U.dee.uid, reason: 'Unsafe content', confirm: 'dee', message: 'Ended for unsafe content.' });
  ok(r.status === 200, 'moderator ends the broadcast');
  const room = await adminGet(`liveRooms/${U.dee.uid}`);
  ok(room.status === 'ended' && room.isLive === false && room.endedBy === 'admin' && Object.keys(room.seats || {}).length === 0, 'room ended (co-hosts off the stage)');
  ok((await adminGet(`users/${U.dee.uid}`)).isLive === false, 'profile no longer live');
  const b1after = await adminGet('battles/b1');
  ok(b1after.status === 'cancelled' && b1after.scores.t0 === 12 && b1after.scores.t1 === 7 && b1after.points[U.dee.uid] === 12, 'battle cancelled; its tap scores untouched');
  ok((await adminList(`liveRooms/${U.dee.uid}/liveMessages`)).some(m => m.type === 'system' && /LEGENDS team/.test(m.text)), 'viewers see why it ended');
  r = await MO.call('live/restrict', { uid: U.dee.uid, days: 2, reason: 'Repeat unsafe lives', confirm: 'dee' });
  ok(r.status === 200, 'live restriction');
  ok((await userSet(U.dee.idToken, `liveRooms/${U.dee.uid}`, { hostId: U.dee.uid, status: 'live', isLive: true, engine: 'livekit' })) === 403, 'rules: restricted → cannot go live again');
  ok((await userCreate(U.dee.idToken, 'videos', 'deepost', { creatorId: U.dee.uid, mediaType: 'text', caption: 'x', status: 'published', visibility: 'public' })) === 200, 'rules: a live restriction leaves posting alone');
  r = await post('/legends/account/status', { idToken: U.dee.idToken });
  ok(r.status === 200 && !r.body.account && r.body.live?.until, 'Legend sees the live restriction');
  r = await MO.call('live/unrestrict', { uid: U.dee.uid, reason: 'Appeal by email' });
  ok(r.status === 200, 'live restriction lifted');
  ok((await userSet(U.dee.idToken, `liveRooms/${U.dee.uid}`, { hostId: U.dee.uid, status: 'live', isLive: true, engine: 'livekit', startedAt: Date.now() })) === 200, 'rules: can go live again');
  ok((await userUpdate(U.dee.idToken, `liveRooms/${U.dee.uid}`, { heartbeatAt: Date.now() })) === 200, 'rules: host heartbeats unaffected');

  // ── Moderation center ──────────────────────────────────────────────────
  ok((await userCreate(U.dee.idToken, 'reports', 'rep1', { type: 'post', targetId: 'bexpost', targetUid: U.bex.uid, reason: 'Spam', details: 'Bot post', reporterUid: U.dee.uid, status: 'open', app: 'legends' })) === 200, 'a Legend reports a post');
  await adminSet('videos/ashpost/comments/c9', { authorId: U.bex.uid, text: 'rude words', authorName: 'Bex' });
  await adminSet('videos/ashpost', { ...(await adminGet('videos/ashpost')), comments: 1 });
  ok((await userCreate(U.dee.idToken, 'reports', 'rep2', { type: 'comment', targetId: 'ashpost/c9', targetUid: U.bex.uid, reason: 'Harassment', reporterUid: U.dee.uid, status: 'open', app: 'legends' })) === 200, 'a Legend reports a comment');
  ok((await userCreate(U.ash.idToken, 'reports', 'rep3', { type: 'user', targetId: U.cy.uid, targetUid: U.cy.uid, reason: 'Impersonation', reporterUid: U.ash.uid, status: 'open', app: 'legends' })) === 200, 'a Legend reports an account');
  ok((await userCreate(U.ash.idToken, 'reports', 'rep4', { type: 'live', targetId: U.dee.uid, targetUid: U.dee.uid, reason: 'Violence', reporterUid: U.ash.uid, status: 'open', app: 'legends' })) === 200, 'a Legend reports a live');
  r = await MO.call('reports/list');
  ok(r.status === 200 && r.body.reports.length === 4 && r.body.counts.post === 1 && r.body.counts.comment === 1, `report queue (${j(r.body.counts)})`);
  r = await MO.call('reports/get', { id: 'rep1' });
  ok(r.status === 200 && r.body.target?.kind === 'post' && r.body.target.caption === 'back', 'report shows the reported post');
  r = await MO.call('reports/get', { id: 'rep2' });
  ok(r.status === 200 && r.body.target?.text === 'rude words', 'report shows the reported comment');
  r = await O.call('dashboard');
  ok(r.body.moderation.pendingReports === 4, 'dashboard pending reports');
  r = await MO.call('content/remove', { type: 'post', targetId: 'bexpost', reason: 'Spam post', reportId: 'rep1' });
  ok(r.status === 400 && r.body.error === 'confirmation_required', 'removal needs REMOVE typed');
  r = await MO.call('content/remove', { type: 'post', targetId: 'bexpost', reason: 'Spam post', reportId: 'rep1', confirm: 'REMOVE' });
  ok(r.status === 200, 'post removed');
  ok((await adminGet('videos/bexpost')).status === 'removed' && (await adminGet('reports/rep1')).status === 'resolved', 'post hidden; report resolved');
  ok((await userUpdate(bt, 'videos/bexpost', { status: 'published' })) === 403, 'rules: the author cannot republish a removed post');
  ok((await userGet(U.dee.idToken, 'videos/bexpost')) === 403, 'rules: others cannot read a removed post');
  r = await MO.call('content/remove', { type: 'comment', targetId: 'ashpost/c9', reason: 'Harassment', reportId: 'rep2', confirm: 'REMOVE' });
  ok(r.status === 200 && !(await adminGet('videos/ashpost/comments/c9')) && (await adminGet('videos/ashpost')).comments === 0, 'comment removed and counted down');
  r = await MO.call('reports/resolve', { id: 'rep3', outcome: 'dismissed', note: 'Not impersonation', notifyReporter: true });
  ok(r.status === 200 && (await adminGet('reports/rep3')).status === 'dismissed', 'report dismissed');
  r = await SU.call('reports/resolve', { id: 'rep4', outcome: 'resolved' });
  ok(r.status === 403 && r.body.perm === 'moderation.act', 'support can read reports but not act on them');
  r = await MO.call('cases/list');
  ok(r.status === 200 && r.body.cases.length >= 6, `moderation cases (${r.body.cases?.length})`);
  r = await MO.call('cases/list', { view: 'active' });
  ok(r.status === 200 && Array.isArray(r.body.active), 'active restrictions');

  // ── Notification center ────────────────────────────────────────────────
  r = await SU.call('notify/send', { audience: 'users', to: ['@ash', U.dee.uid, 'nobody_here'], title: 'Account update', body: 'Your issue is fixed.' });
  ok(r.status === 200 && r.body.delivered === 2 && r.body.notFound.includes('nobody_here'), `targeted notification (${j(r.body)})`);
  const bid = r.body.id;
  ok((await adminGet(`notifications/${U.ash.uid}/items/adm_${bid}`))?.title === 'Account update', 'delivered to the inbox');
  r = await SU.call('notify/send', { audience: 'all', title: 'Hello all', body: 'x', confirm: 'SEND' });
  ok(r.status === 403 && r.body.perm === 'notify.announce', 'support cannot message everyone');
  r = await O.call('notify/send', { audience: 'all', title: 'Hello Legends', body: 'New season starts today.' });
  ok(r.status === 400 && r.body.error === 'confirmation_required', 'platform-wide send needs SEND typed');
  r = await O.call('notify/send', { audience: 'all', title: 'Hello Legends', body: 'New season starts today.', confirm: 'SEND' });
  ok(r.status === 200 && r.body.delivered === names.length, `platform-wide notification (${j(r.body)})`);
  await userUpdate(U.ash.idToken, `notifications/${U.ash.uid}/items/adm_${bid}`, { read: true });
  r = await SU.call('notify/status', { id: bid });
  ok(r.status === 200 && r.body.read === 1 && r.body.stillInInbox === 2, `delivery status (${j(r.body)})`);
  r = await SU.call('notify/list');
  ok(r.status === 200 && r.body.broadcasts.length === 2, 'sent notifications listed');
  r = await O.call('announcements/save', { title: 'Maintenance tonight', body: 'Short break at 2am.', level: 'warning' });
  ok(r.status === 200 && r.body.id, 'announcement created');
  const annId = r.body.id;
  r = await O.call('announcements/save', { title: 'Bad link', link: 'javascript:alert(1)' });
  ok(r.status === 400, 'announcement links are checked');
  r = await post('/legends/ping', { idToken: U.dee.idToken });
  ok(r.status === 200 && r.body.announcements.some(a => a.id === annId && a.level === 'warning') && r.body.admin === null, 'Legends get the announcement (and no admin info)');
  r = await post('/legends/announcement/seen', { idToken: U.dee.idToken, id: annId });
  await post('/legends/announcement/seen', { idToken: U.dee.idToken, id: annId });
  ok((await adminGet(`announcements/${annId}`)).seenCount === 1, 'seen counted once per Legend');
  r = await O.call('announcements/delete', { id: annId, confirm: 'DELETE' });
  ok(r.status === 200 && !(await adminGet(`announcements/${annId}`)), 'announcement deleted');

  // ── Analytics (daily activity from the app's check-in) ─────────────────
  for (const n of ['ash', 'bex', 'owner']) { r = await post('/legends/ping', { idToken: U[n].idToken }); ok(r.status === 200 && r.body.counted === true, `@${n} counted as active today`); }
  r = await post('/legends/ping', { idToken: U.ash.idToken });
  ok(r.status === 200 && r.body.counted === false, 'counted once a day');
  r = await post('/legends/ping', { idToken: U.owner.idToken });
  ok(r.body.admin?.role === 'owner', "the owner's app learns it may show the Admin button");
  const today = Math.floor(Date.now() / 86400000);
  ok((await adminGet(`activityDays/${today}`)).count === 4, 'daily active count');
  r = await O.call('analytics', { days: 7 });
  const last = r.body.series?.[6];
  ok(r.status === 200 && r.body.series.length === 7 && last.active === 4 && last.newUsers === names.length && last.gifts === 3 && last.giftCoins === 10 + 25 + 15, `analytics series (${j(last)})`);
  ok(r.body.monthly.length === 6 && r.body.monthly[5].active === 4 && r.body.mau === 4, `monthly activity (${j({ month: r.body.monthly[5], mau: r.body.mau })})`);
  r = await MO.call('analytics');
  ok(r.status === 403, 'a moderator has no analytics');

  // ── Platform settings ──────────────────────────────────────────────────
  r = await SA.call('settings/save', { section: 'features', values: { battles: false } });
  ok(r.status === 400 && r.body.error === 'confirmation_required', 'settings need SAVE typed');
  r = await SA.call('settings/save', { section: 'features', values: { live: false, registrations: false, battles: false, uploads: false }, confirm: 'SAVE' });
  ok(r.status === 200, 'features turned off');
  ok((await userCreate(U.dee.idToken, 'battles', 'duel-off', duel(U.dee.uid, U.ash.uid))) === 403, 'rules: battles off → no new battles');
  const textPost = uid => ({ creatorId: uid, mediaType: 'text', caption: 'x', status: 'published', visibility: 'public' });
  ok((await userCreate(U.dee.idToken, 'videos', 'dee-off', textPost(U.dee.uid))) === 403, 'rules: posting off → no new posts');
  const fdOff = new FormData(); fdOff.append('idToken', U.dee.idToken); fdOff.append('folder', 'posts'); fdOff.append('file', new Blob([PNG], { type: 'image/png' }), 'x.png');
  r = await fetch(`${W}/legends/upload`, { method: 'POST', headers: { Origin: 'http://127.0.0.1:5173' }, body: fdOff }).then(async x => ({ status: x.status, body: await x.json() }));
  ok(r.status === 403 && r.body.error === 'uploads_disabled', `Worker: uploads off → refused (${j(r.body)})`);
  ok((await userSet(U.ash.idToken, `liveRooms/${U.ash.uid}`, { hostId: U.ash.uid, status: 'live', isLive: true, engine: 'livekit', startedAt: Date.now() })) === 200, 'rules: a live that is on stays on (no transition)');
  ok((await userSet(U.bex.idToken, `liveRooms/${U.bex.uid}`, { hostId: U.bex.uid, status: 'live', isLive: true, engine: 'livekit' })) === 403, 'rules: live off → nobody goes live');
  const newbie = await signUp('newbie@test.dev');
  ok((await userCreate(newbie.idToken, 'usernames', 'newbie', { uid: newbie.uid })) === 403, 'rules: registrations off → no new Legend names');
  ok((await userCreate(U.dee.idToken, 'usernames', 'dee2', { uid: U.dee.uid })) === 200, 'rules: existing Legends can still rename');
  r = await SA.call('settings/save', { section: 'features', values: { live: true, registrations: true, battles: true, uploads: true, gifts: false }, confirm: 'SAVE' });
  ok((await userCreate(U.dee.idToken, 'battles', 'duel-on', duel(U.dee.uid, U.ash.uid))) === 200, 'rules: battles on again');
  ok((await userCreate(U.dee.idToken, 'videos', 'dee-on', textPost(U.dee.uid))) === 200, 'rules: posting on again');
  ok(r.status === 200 && (await adminGet('platformSettings/gifts')).enabled === false, 'gifting switch');
  r = await post('/legends/gift', { idToken: U.ash.idToken, giftId: 'black_cat', recipientUid: U.dee.uid, context: { type: 'profile', id: U.dee.uid }, clientTxId: 'off-tx-0001' });
  ok(r.status === 403 && r.body.error === 'gifting_disabled', 'gifts off → refused');
  await SA.call('settings/save', { section: 'features', values: { gifts: true }, confirm: 'SAVE' });
  ok((await userCreate(newbie.idToken, 'usernames', 'newbie', { uid: newbie.uid })) === 200, 'rules: registrations on again');
  r = await SA.call('settings/save', { section: 'security', values: { require2fa: true }, confirm: 'SAVE' });
  ok(r.status === 403 && r.body.perm === 'security.manage', 'only the owner changes security policy');
  r = await MO.call('settings/get');
  ok(r.status === 403, 'a moderator cannot open settings');
  r = await SA.call('settings/get');
  ok(r.status === 200 && r.body.features.live === true && r.body.security === null, 'super admin sees settings, not security');
  ok(j(r.body.liveVideo) === j({ mode: 'off', names: [], ready: false, limit: 50 }), `live video through Cloudflare is off until somebody switches it on (${j(r.body.liveVideo)})`);
  const video = values => SA.call('settings/save', { section: 'liveVideo', values, confirm: 'SAVE' });
  ok((await video({ mode: 'yes' })).status === 400 && (await video({ mode: 'test', names: [] })).status === 400 && (await video({ mode: 'test', names: ['a1a', 'b1b', 'c1c', 'd1d', 'e1e', 'f1f'] })).status === 400, 'it takes off, test (with 1 to 5 names) or on');
  r = await video({ mode: 'test', names: ['@Dee', 'nobody.here'] });
  ok(r.status === 404 && r.body.names?.join() === 'nobody.here' && !(await adminGet('siteSettings/liveVideo')), `an unknown username is named, and nothing is saved (${j(r.body)})`);
  r = await video({ mode: 'test', names: ['@Dee'] });
  const lv = await adminGet('siteSettings/liveVideo');
  ok(r.status === 200 && lv.mode === 'test' && lv.hosts.join() === U.dee.uid && lv.names.join() === 'dee', `tried on one Legend's lives (${j(lv)})`);
  ok((await MO.call('settings/save', { section: 'liveVideo', values: { mode: 'on' }, confirm: 'SAVE' })).status === 403, 'a moderator can\'t switch it on');
  // The month's data and its limit
  r = await SA.call('data/get');
  ok(r.status === 200 && r.body.gb === 0 && r.body.limitGB === 0 && r.body.capped === false && r.body.hosts.length === 0 && r.body.freeGB === 1000 && r.body.usdPerGB === 0.05, `nothing counted yet, no limit (${j(r.body)})`);
  ok((await MO.call('data/get')).status === 403 && (await MO.call('data/limit', { limitGB: 5, confirm: 'SAVE' })).status === 403, 'a moderator sees no costs and sets no limit');
  const limit = (limitGB, confirm = 'SAVE', stopGB) => SA.call('data/limit', { limitGB, stopGB, confirm }), marks = async () => { const c = await adminGet('siteSettings/liveVideo'); return [c.capped, c.stopped].map(x => x?.month === mon).join(); };
  ok((await limit(5, '')).body.error === 'confirmation_required' && (await limit(-1)).status === 400 && (await limit(1.5)).status === 400 && (await limit('x')).status === 400 && (await limit(100001)).status === 400, 'a limit is a whole number of GB, typed SAVE');
  const mon = new Date().toISOString().slice(0, 7), prev = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
  await adminSet(`cloudUsage/${mon}`, { gb: 1200, hosts: { [U.dee.uid]: { gb: 900, sec: 7200 }, [U.ash.uid]: { gb: 300, sec: 60 } }, now: { lives: 1, gbHour: 3 }, at: Date.now() });
  await adminSet(`cloudUsage/${prev}`, { gb: 40, hosts: {}, at: 1 });
  r = await SA.call('data/get');
  ok(r.body.gb === 1200 && Math.abs(r.body.cost - 10) < 1e-6 && r.body.hosts.map(x => x.uid).join() === `${U.dee.uid},${U.ash.uid}` && r.body.hosts[0].username && r.body.last.gb === 40 && r.body.last.cost === 0, `by host, the first 1,000 GB free (${j(r.body)})`);
  ok((await limit(1500)).status === 200 && !(await adminGet('siteSettings/liveVideo')).capped, 'a limit above what is used changes nothing yet');
  ok((await limit(1100)).status === 200 && (await adminGet('siteSettings/liveVideo')).capped?.month === mon && (await SA.call('data/get')).body.capped === true, 'one below it is reached at once');
  ok((await video({ mode: 'test', names: ['@Dee'] })).status === 200 && (await adminGet('siteSettings/liveVideo')).limitGB === 1100 && (await adminGet('siteSettings/liveVideo')).capped, 'saving the switch keeps the limit');
  ok(await marks() === 'true,true' && (await SA.call('data/get')).body.stopGB === 1100, 'with no second limit chosen: phone to phone once Cloudflare charges');
  ok((await limit(1100, 'SAVE', 1000)).body.error === 'stop_below_limit' && (await limit(1100, 'SAVE', -1)).body.field === 'stopGB' && await marks() === 'true,true', 'the second limit isn\'t below the first');
  ok((await limit(1100, 'SAVE', 1300)).status === 200 && await marks() === 'true,false' && (await SA.call('data/get')).body.stopped === false, 'a higher second limit: saver mode');
  ok((await limit(1100, 'SAVE', 0)).status === 200 && await marks() === 'true,false', 'or none at all');
  ok((await limit(0, 'SAVE', 1150)).status === 200 && await marks() === 'false,true', 'or only the second');
  ok((await limit(0, 'SAVE', 0)).status === 200 && !(await adminGet('siteSettings/liveVideo')).capped && !(await adminGet('siteSettings/liveVideo')).stopped && (await adminGet('siteSettings/liveVideo')).mode === 'test', 'no limit: lives may again');
  ok((await adminList('adminAudit')).filter(x => x.action === 'settings_dataLimit').length === 6, 'each change is in the audit log');
  ok((await userGet(U.dee.idToken, `cloudUsage/${mon}`)) === 403 && (await userSet(U.dee.idToken, `cloudUsage/${mon}`, { gb: 0 })) === 403, 'no app reads or changes the count');
  await video({ mode: 'off', names: [] });

  // Owner requires 2FA: an admin without it gets an enrolment-only session.
  r = await O.call('settings/save', { section: 'security', values: { require2fa: true, idleMinutes: 20 }, confirm: 'SAVE' });
  ok(r.status === 200, 'owner requires 2FA for all admins');
  MO.session = null;
  r = await MO.start();
  ok(r.status === 200 && r.body.limited === 'enroll', 'moderator without 2FA → enrolment-only session');
  r = await MO.call('reports/list');
  ok(r.status === 403 && r.body.error === 'mfa_enrollment_required', 'nothing else until 2FA is on');
  r = await MO.call('2fa/setup');
  const msec = r.body.secret;
  r = await MO.call('2fa/enable', { code: totp(msec) });
  ok(r.status === 200, 'moderator turns on 2FA');
  r = await MO.call('reports/list');
  ok(r.status === 200, 'the same session now works');
  r = await MO.call('2fa/disable', { code: totp(msec, Math.floor(Date.now() / 30000) + 1) });
  ok(r.status === 409 && r.body.error === 'required_by_policy', '2FA cannot be turned off while required');
  await O.call('settings/save', { section: 'security', values: { require2fa: false }, confirm: 'SAVE' });

  // Lockout after repeated wrong codes; the owner resets it.
  r = await SU.call('2fa/setup'); const ssec = r.body.secret;
  r = await SU.call('2fa/enable', { code: totp(ssec) });
  ok(r.status === 200, 'support admin turns on 2FA');
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await post('/legends/admin/session', { idToken: U.supp.idToken, code: '111111' })).status);
  ok(codes.slice(0, 4).every(s => s === 401) && codes[4] === 429, `5 wrong codes → locked (${codes})`);
  r = await post('/legends/admin/session', { idToken: U.supp.idToken, code: totp(ssec, Math.floor(Date.now() / 30000) + 1) });
  ok(r.status === 429 && r.body.error === 'mfa_locked', 'even the right code waits out the lock');
  r = await O.call('2fa/reset', { uid: U.supp.uid, confirm: 'supp', reason: 'Locked out' });
  ok(r.status === 200, 'owner resets their 2FA');
  r = await SU.call('users/search', { q: 'a' });
  ok(r.status === 401, "the reset ended the admin's sessions");
  r = await SU.start();
  ok(r.status === 200, 'they sign in again and can re-enrol');

  // ── Sessions: list, revoke, idle expiry, sign out ──────────────────────
  r = await O.call('sessions');
  ok(r.status === 200 && r.body.sessions.some(s => s.current) && r.body.sessions.length >= 6, `owner sees active admin sessions (${r.body.sessions?.length})`);
  r = await O.call('sessions/revoke', { id: sha256(ownerS2) });
  ok(r.status === 200, 'owner revokes a session');
  r = await post('/legends/admin/me', { idToken: U.owner.idToken, session: ownerS2 }).then(() => post('/legends/admin/dashboard', { idToken: U.owner.idToken, session: ownerS2 }));
  ok(r.status === 401, 'a revoked session is refused');
  const s0doc = await adminGet(`adminSessions/${sha256(ownerS0)}`);
  await adminSet(`adminSessions/${sha256(ownerS0)}`, { ...s0doc, idleExpiresAt: Date.now() - 1000 });
  r = await post('/legends/admin/dashboard', { idToken: U.owner.idToken, session: ownerS0 });
  ok(r.status === 401 && r.body.error === 'session_expired', 'an idle session expires');
  r = await FI.call('session/end');
  ok(r.status === 200, 'sign out of the admin center');
  r = await FI.call('dashboard');
  ok(r.status === 401, 'that session is over');

  // ── Rate limits ────────────────────────────────────────────────────────
  const statuses = [];
  for (let i = 0; i < 31; i++) statuses.push((await RL.call('wallets/adjust', { uid: U.dee.uid, type: 'promo', amount: 1, reason: `Rate test ${i}`, confirm: '1' })).status);
  ok(statuses.slice(0, 30).every(s => s === 200) && statuses[30] === 429, `sensitive operations are rate limited (${statuses.slice(28)})`);
  ok((await adminGet(`wallets/${U.dee.uid}`)).shadowCoins === 30, 'the refused one changed nothing');

  // ── Audit log ──────────────────────────────────────────────────────────
  r = await O.call('audit/list', { limit: 300 });
  const acts = new Set((r.body.entries || []).map(e => e.action));
  for (const a of ['role_grant', 'role_remove', 'user_suspend', 'user_ban', 'user_unban', 'appeal_approved', 'wallet_promo', 'wallet_correction', 'wallet_adjust_requested', 'wallet_adjust_approved', 'gift_update', 'gift_create', 'gift_delete', 'live_end', 'user_live_restrict', 'content_remove', 'report_dismissed', 'notify_send', 'announcement_create', 'settings_features', 'settings_security', '2fa_enabled', '2fa_reset', 'session_start', 'session_revoke', 'access_denied', 'mfa_failed']) ok(acts.has(a), `audit: ${a}`);
  const one = (r.body.entries || []).find(e => e.action === 'wallet_promo' && e.actorUid === U.fin.uid);
  ok(one && one.actorUid === U.fin.uid && one.actorRole === 'finance_admin' && one.reason === 'Launch week promo' && one.before.coins === 0 && one.after.coins === 500 && one.at, `an audit entry: who, role, reason, before, after, when (${j(one)})`);
  r = await O.call('audit/list', { target: U.bex.uid });
  ok(r.status === 200 && r.body.entries.every(e => e.targetUid === U.bex.uid) && r.body.entries.length >= 3, 'audit by account');
  r = await MO.call('audit/list');
  ok(r.status === 403, 'a moderator cannot read the audit log');
  r = await FI.start(); r = await FI.call('audit/list', { actor: U.fin.uid });
  ok(r.status === 200 && r.body.entries.every(e => e.actorUid === U.fin.uid), 'finance admin reads the audit log by admin');


  // ── The old founder and moderator roles and the owner's account (security rules) ──
  const F = await signUp('founder@test.dev');
  await adminSet(`users/${F.uid}`, { uid: F.uid, displayName: 'Founder', displayNameLower: 'founder', username: 'founder', usernameLower: 'founder', avatar: '', role: 'founder', followerCount: 0, followingCount: 0 });
  const ft = F.idToken, ot = U.owner.idToken, lm = U.legacymod.idToken;
  ok((await userUpdate(ft, `users/${OWNER_UID}`, { displayName: 'Not the owner' })) === 403, "rules: a founder cannot edit the owner's profile");
  ok((await userUpdate(ft, `users/${OWNER_UID}`, { role: 'suspended' })) === 403, "rules: … or change the owner's old-style role");
  ok((await userDelete(ft, `users/${OWNER_UID}`)) === 403, "rules: … or delete the owner's profile");
  ok((await userUpdate(ft, `users/${U.bex.uid}`, { bio: 'edited by the founder' })) === 200, 'rules: a founder still edits other profiles');
  ok((await userUpdate(ot, `users/${OWNER_UID}`, { bio: 'my bio' })) === 200 && (await adminGet(`users/${OWNER_UID}`)).displayName === 'Owner', 'rules: the owner still edits their own profile, and nobody else did');
  await adminSet(`notifications/${OWNER_UID}/items/n1`, { type: 'test', text: 'for the owner' });
  await adminSet(`notifications/${U.bex.uid}/items/n1`, { type: 'test', text: 'for bex' });
  await adminSet(`users/${OWNER_UID}/items/n1`, { type: 'test' });
  await adminSet(`users/${U.bex.uid}/items/n1`, { type: 'test' });
  ok((await userGet(ft, `notifications/${OWNER_UID}/items/n1`)) === 403 && (await userGet(ft, `notifications/${OWNER_UID}`)) === 403, "rules: a founder cannot read the owner's notifications");
  ok((await userDelete(ft, `notifications/${OWNER_UID}/items/n1`)) === 403 && (await userDelete(ft, `users/${OWNER_UID}/items/n1`)) === 403, '… or delete them');
  ok((await userGet(ft, `notifications/${U.bex.uid}/items/n1`)) === 200 && (await userDelete(ft, `users/${U.bex.uid}/items/n1`)) === 200, "rules: a founder still reads and clears others' notifications");
  ok((await userGet(ot, `notifications/${OWNER_UID}/items/n1`)) === 200, 'rules: the owner reads their own notifications');
  const oc = [OWNER_UID, U.ash.uid].sort().join('_'), xc = [U.ash.uid, U.cy.uid].sort().join('_');
  await adminSet(`waveDMs/${oc}`, { participants: [OWNER_UID, U.ash.uid].sort() });
  await adminSet(`waveDMs/${oc}/msgs/m1`, { senderUid: U.ash.uid, receiverUid: OWNER_UID, text: 'hi owner' });
  await adminSet(`waveDMs/${xc}`, { participants: [U.ash.uid, U.cy.uid].sort() });
  await adminSet(`waveDMs/${xc}/msgs/m1`, { senderUid: U.ash.uid, receiverUid: U.cy.uid, text: 'hi cy' });
  ok((await userGet(ft, `waveDMs/${oc}`)) === 403 && (await userGet(ft, `waveDMs/${oc}/msgs/m1`)) === 403, "rules: a founder cannot read the owner's messages");
  ok((await userDelete(ft, `waveDMs/${oc}/msgs/m1`)) === 403 && (await userDelete(ft, `waveDMs/${oc}`)) === 403, '… or delete them');
  ok((await userUpdate(lm, `waveDMs/${oc}`, { flagged: true })) === 403 && (await userUpdate(lm, `waveDMs/${oc}/msgs/m1`, { text: '' })) === 403, '… and an old-style moderator cannot change them');
  ok((await userGet(ft, `waveDMs/${xc}/msgs/m1`)) === 200 && (await userUpdate(lm, `waveDMs/${xc}`, { flagged: true })) === 200, "rules: the old roles still reach others' messages");
  ok((await userGet(ot, `waveDMs/${oc}/msgs/m1`)) === 200, 'rules: the owner reads their own messages');
  await adminSet('videos/fownerpost', { creatorId: OWNER_UID, mediaType: 'text', caption: 'owner post', status: 'published', visibility: 'public', comments: 1 });
  await adminSet('videos/fownerpost/comments/c1', { authorId: OWNER_UID, text: 'owner comment' });
  await adminSet('videos/fbexpost', { creatorId: U.bex.uid, mediaType: 'text', caption: 'bex post', status: 'published', visibility: 'public', comments: 1 });
  await adminSet('videos/fbexpost/comments/c1', { authorId: U.bex.uid, text: 'bex comment' });
  ok((await userDelete(ft, 'videos/fownerpost')) === 403 && (await userUpdate(lm, 'videos/fownerpost', { caption: 'changed' })) === 403, "rules: the old roles cannot delete or change the owner's posts");
  ok((await userDelete(lm, 'videos/fownerpost/comments/c1')) === 403, "rules: … or remove the owner's comments");
  ok((await userUpdate(lm, 'videos/fbexpost', { caption: 'changed' })) === 200 && (await userDelete(lm, 'videos/fbexpost/comments/c1')) === 200 && (await userDelete(ft, 'videos/fbexpost')) === 200, "rules: … but still moderate everyone else's");
  const liveDoc = (host, title) => ({ hostId: host, status: 'live', isLive: true, engine: 'livekit', title, seats: {}, startedAt: Date.now(), heartbeatAt: Date.now() });
  await adminSet(`liveRooms/${OWNER_UID}`, liveDoc(OWNER_UID, 'Owner live'));
  await adminSet(`liveRooms/${U.cy.uid}`, liveDoc(U.cy.uid, 'Cy live'));
  await adminSet(`liveRooms/${U.cy.uid}/liveMessages/om`, { userId: OWNER_UID, type: 'chat', text: 'owner chat' });
  await adminSet(`liveRooms/${U.cy.uid}/liveMessages/bm`, { userId: U.bex.uid, type: 'chat', text: 'bex chat' });
  await adminSet(`liveUsers/${OWNER_UID}`, { uid: OWNER_UID });
  await adminSet(`liveUsers/${U.cy.uid}`, { uid: U.cy.uid });
  await adminSet('battles/fb1', { a: OWNER_UID, b: U.ash.uid, participants: [OWNER_UID, U.ash.uid], status: 'live' });
  await adminSet('battles/fb2', { a: U.ash.uid, b: U.cy.uid, participants: [U.ash.uid, U.cy.uid], status: 'live' });
  ok((await userDelete(ft, `liveRooms/${OWNER_UID}`)) === 403 && (await userDelete(ft, `liveUsers/${OWNER_UID}`)) === 403, "rules: a founder cannot end the owner's live");
  ok((await userDelete(ft, `liveRooms/${U.cy.uid}/liveMessages/om`)) === 403, "rules: … or delete the owner's live chat");
  ok((await userDelete(ft, 'battles/fb1')) === 403, 'rules: … or delete a battle the owner is in');
  ok((await userDelete(ft, `liveRooms/${U.cy.uid}/liveMessages/bm`)) === 200 && (await userDelete(ft, 'battles/fb2')) === 200
    && (await userDelete(ft, `liveUsers/${U.cy.uid}`)) === 200 && (await userDelete(ft, `liveRooms/${U.cy.uid}`)) === 200, 'rules: … but still does all that to others');
  await adminSet(`waveBlocks/${OWNER_UID}_${U.bex.uid}`, { blockerId: OWNER_UID, blockedId: U.bex.uid });
  await adminSet(`waveBlocks/${U.ash.uid}_${U.bex.uid}`, { blockerId: U.ash.uid, blockedId: U.bex.uid });
  await adminSet(`paypalAccounts/${OWNER_UID}`, { email: 'owner-pay@test.dev' });
  await adminSet(`paypalAccounts/${U.ash.uid}`, { email: 'ash-pay@test.dev' });
  ok((await userDelete(ft, `waveBlocks/${OWNER_UID}_${U.bex.uid}`)) === 403, "rules: a founder cannot undo the owner's blocks");
  ok((await userGet(ft, `paypalAccounts/${OWNER_UID}`)) === 403 && (await userDelete(ft, `paypalAccounts/${OWNER_UID}`)) === 403, "rules: … or read or delete the owner's PayPal details");
  ok((await userDelete(ft, `waveBlocks/${U.ash.uid}_${U.bex.uid}`)) === 200 && (await userGet(ft, `paypalAccounts/${U.ash.uid}`)) === 200, 'rules: … but still can for others');
  ok((await userGet(ot, `paypalAccounts/${OWNER_UID}`)) === 200, 'rules: the owner reads their own PayPal details');
  ok((await userSet(ft, 'founderStats/ownerTest', { ok: true })) === 200, 'rules: the founder role keeps its platform-wide tools');
  // The app's check-in (here, after the activity counts are checked): an owner record shows no Admin button.
  await adminSet(`adminRoles/${U.cy.uid}`, { role: 'owner' });
  r = await post('/legends/ping', { idToken: U.cy.idToken });
  ok(r.status === 200 && r.body.admin === null, "an owner record for another account shows no Admin button in that account's app");
  await adminDelete(`adminRoles/${U.cy.uid}`);

  // ── Clearing the battle history (the owner, before launch) ─────────────
  for (const b of await adminList('battles')) await adminDelete(`battles/${b._id || b.id}`);
  for (const l of await adminList('liveRooms')) await adminDelete(`liveRooms/${l._id || l.id || l.hostId}`);
  const T = Date.now(), old = { status: 'ended', startsAt: T - 400e3, endsAt: T - 200e3, createdAt: new Date(T - 500e3) }, rec = { wins: 3, losses: 1, draws: 0, total: 4, streak: 2, best: 2 };
  const pair = [U.bex.uid, U.dee.uid], duelDoc = { kind: 'duel', a: pair[0], b: pair[1], participants: pair };
  const seedMany = Array.from({ length: 230 }, (_, i) => adminSet(`battles/many${i}`, { ...duelDoc, ...old }));
  await Promise.all([...seedMany, adminSet('battles/stuck', { ...duelDoc, ...old, status: 'active' }), adminSet('battles/fresh', { ...duelDoc, status: 'invited', createdAt: new Date() }),
    adminSet(`battleStats/${pair[0]}`, rec), adminSet(`battleStats/${pair[0]}/modes/guests`, rec), adminSet(`battleStats/${pair[1]}/modes/guests`, rec),
    adminSet('giftTransactions/keepme', { senderId: pair[0], recipientId: pair[1], battleId: 'many0', coinAmount: 10, status: 'completed' }), adminSet('videos/keepme', { creatorId: pair[0], status: 'published' })]);
  const profile = j(await adminGet(`users/${pair[0]}`)), wallet = j(await adminGet(`wallets/${pair[0]}`));
  for (const [n, who] of [['super admin', SA], ['moderator', MO]]) {
    const a1 = await who.call('battles/reset', { preview: true }), a2 = await who.call('battles/reset', { confirm: 'CLEAR' });
    ok(a1.status === 403 && a2.status === 403, `a ${n} can't clear the battle history, or see the button's figures (${a1.status}, ${a2.status})`);
  }
  r = await O.call('battles/reset', { preview: true });
  ok(r.status === 200 && r.body.battles === 232 && r.body.records === 1 && r.body.running === 0 && (await adminList('battles')).length > 0, `the owner sees how much there is, and nothing is deleted yet (${j(r.body)})`);
  r = await O.call('battles/reset', { confirm: 'yes' });
  ok(r.status === 400 && r.body.error === 'confirmation_required', 'it needs the typed word');
  await adminSet('battles/now', { ...duelDoc, status: 'active', startsAt: T, endsAt: T + 600e3, createdAt: new Date() });
  r = await O.call('battles/reset', { confirm: 'CLEAR' });
  ok(r.status === 409 && r.body.error === 'battle_running' && !!(await adminGet('battles/many0')), 'refused while a battle is on');
  await adminDelete('battles/now');
  await adminSet(`liveRooms/${pair[0]}`, { hostId: pair[0], status: 'live', battleLobby: 'fresh', heartbeatAt: Date.now() });
  r = await O.call('battles/reset', { confirm: 'CLEAR' });
  ok(r.status === 409, 'refused while a live has battle invitations out');
  await adminSet(`liveRooms/${pair[0]}`, { hostId: pair[0], status: 'live', battleId: 'stuck', heartbeatAt: Date.now() - 3600e3 });
  let steps = 0; do { r = await O.call('battles/reset', { confirm: 'clear' }); steps++; } while (r.status === 200 && !r.body.done && steps < 10);
  const left = await Promise.all(['battles/many0', 'battles/many229', 'battles/stuck', `battleStats/${pair[0]}`, `battleStats/${pair[0]}/modes/guests`, `battleStats/${pair[1]}/modes/guests`].map(adminGet));
  ok(r.status === 200 && steps === 2 && left.every(x => !x), `every finished battle and every record is gone, in ${steps} steps (${j(r.body)})`);
  ok(!!(await adminGet('battles/fresh')), 'an invitation sent a moment ago stays');
  ok(!!(await adminGet('giftTransactions/keepme')) && !!(await adminGet('videos/keepme')) && !!(await adminGet(`liveRooms/${pair[0]}`)) && j(await adminGet(`users/${pair[0]}`)) === profile && j(await adminGet(`wallets/${pair[0]}`)) === wallet, 'gift records, posts, lives, profiles and coins are untouched');
  r = await O.call('audit/list', { action: 'battles_reset' });
  ok(r.body.entries?.length === 2 && r.body.entries.reduce((s, e) => s + e.details.battles, 0) === 231, `it is in the audit log (${j(r.body.entries?.map(e => e.details))})`);
  r = await O.call('battles/reset', { confirm: 'CLEAR' });
  ok(r.status === 200 && r.body.done && !r.body.battles && (await O.call('audit/list', { action: 'battles_reset' })).body.entries.length === 2, 'clearing an empty history does nothing');

  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error('FAIL crashed', e); process.exit(1); });

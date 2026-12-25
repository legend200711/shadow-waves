/**
 * worker-prod-auth.cjs — the Worker as deployed: production mode (no LEGENDS_EMULATOR), inside
 * Cloudflare's own runtime (workerd), with RS256-signed Firebase ID tokens.
 *
 * The emulator suites accept the Auth emulator's unsigned tokens, so they never run the real
 * ID-token check. Here a local stand-in for Google serves a JWK set (keys made fresh each run),
 * the Worker's Firestore REST calls go to the Firestore emulator, and tokens are signed the way
 * Firebase signs them. It checks that:
 *   - a correctly signed token gets through: TEST gift, paid gift, ICE servers, photo uploads, deletes;
 *   - forged, tampered, expired, wrong-project, wrong-issuer, unknown-key, unsigned and anonymous
 *     tokens are refused with 401, and nothing is written for them;
 *   - Google's key set is fetched once and cached, and junk key ids can't force refetches;
 *   - key rotation: a new key is picked up and a retired key stops working;
 *   - if Google is briefly unreachable, keys already trusted keep working;
 *   - phone notifications go out as deployed: the push services' real addresses (answered by the
 *     stand-in here), signed and encrypted by Cloudflare's own crypto, and to no other address.
 *
 * Needs the Firestore emulator (8080), workerd (`npm i workerd` in TOOLS_DIR) and esbuild.
 * BUNDLE=<file> tests a built bundle (e.g. legends/worker/dist/wave-worker.bundle.js) instead of
 * building wave-worker.js. Takes about two minutes: the rotation checks wait out the key cache.
 */
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { generateKeyPairSync, sign: rsaSign, randomUUID } = require('crypto');
const { adminSet, adminGet, adminList, resetEmulators } = require('./harness.cjs');
const { subscription, receive, appleShows } = require('./push-kit.cjs');

const P = 'shadow-nexus-wave';
const REPO = path.resolve(__dirname, '../..');
const TOOLS = process.env.TOOLS_DIR || '';
let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (c) passes++; else fails++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const b64u = b => Buffer.from(b).toString('base64url');

function makeKey(kid) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return { kid, privateKey, jwk: { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' } };
}
/** A Firebase-style ID token. claims/header override the defaults; undefined removes a claim. */
function token(key, claims = {}, header = {}) {
  const now = Math.floor(Date.now() / 1000);
  const h = { alg: 'RS256', kid: key.kid, typ: 'JWT', ...header };
  const p = { iss: `https://securetoken.google.com/${P}`, aud: P, auth_time: now - 120, iat: now - 60, exp: now + 3600, firebase: { sign_in_provider: 'password', identities: {} }, ...claims };
  for (const k of Object.keys(p)) if (p[k] === undefined) delete p[k];
  const input = `${b64u(JSON.stringify(h))}.${b64u(JSON.stringify(p))}`;
  return `${input}.${b64u(rsaSign('sha256', Buffer.from(input), key.privateKey))}`;
}
const userClaims = (uid, name) => ({ sub: uid, user_id: uid, name, email: `${uid.toLowerCase()}@example.test`, email_verified: false });
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });

/* ── Stand-in for Google (keys, OAuth token endpoint) and Firestore (proxied to the emulator) ── */
const GOOGLE_MOCK = `
import init from './init.json';
let jwks = init.jwks, maxAge = init.maxAge, down = false;
const state = { jwks: 0, x509: 0, token: 0, badAssertion: 0, firestore: 0, push: [], other: [] };
const PUSH = ['fcm.googleapis.com', 'web.push.apple.com', 'updates.push.services.mozilla.com', 'wns2-par02p.notify.windows.com'];
const fromB64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    if (u.pathname === '/__test/state') return Response.json(state);
    if (u.pathname === '/__test/set') {
      const b = await req.json();
      if (b.jwks) jwks = b.jwks;
      if ('maxAge' in b) maxAge = b.maxAge;
      if ('down' in b) down = b.down;
      return Response.json({ ok: true });
    }
    if (u.hostname === 'www.googleapis.com' && u.pathname === '/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com') {
      state.jwks++;
      if (down) return new Response('unavailable', { status: 503 });
      return Response.json(jwks, { headers: { 'cache-control': 'public, max-age=' + maxAge + ', must-revalidate, no-transform' } });
    }
    if (u.hostname === 'www.googleapis.com' && u.pathname === '/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com') {
      state.x509++;
      return Response.json(init.x509, { headers: { 'cache-control': 'public, max-age=' + maxAge } });
    }
    if (u.hostname === 'oauth2.googleapis.com' && u.pathname === '/token') {
      state.token++;
      // The Worker's service-account assertion must be a valid RS256 JWT for this endpoint.
      const form = new URLSearchParams(await req.text());
      const [h, p, s] = (form.get('assertion') || '').split('.');
      let good = false;
      try {
        const claims = JSON.parse(new TextDecoder().decode(fromB64u(p)));
        const key = await crypto.subtle.importKey('jwk', init.saPublic, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
        good = form.get('grant_type') === 'urn:ietf:params:oauth:grant-type:jwt-bearer'
          && claims.aud === 'https://oauth2.googleapis.com/token' && claims.iss === init.saEmail
          && String(claims.scope).includes('datastore')
          && await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, fromB64u(s), new TextEncoder().encode(h + '.' + p));
      } catch {}
      if (!good) { state.badAssertion++; return Response.json({ error: 'invalid_grant' }, { status: 400 }); }
      return Response.json({ access_token: 'owner', expires_in: 3600, token_type: 'Bearer' });
    }
    if (u.hostname === 'firestore.googleapis.com') {
      state.firestore++;
      if (req.headers.get('authorization') !== 'Bearer owner') return new Response('bad bearer', { status: 401 });
      return env.EMU.fetch('http://127.0.0.1:8080' + u.pathname + u.search, {
        method: req.method, headers: { 'content-type': 'application/json', authorization: 'Bearer owner' },
        body: ['GET', 'HEAD'].includes(req.method) ? undefined : await req.arrayBuffer(),
      });
    }
    if (PUSH.includes(u.hostname)) {
      const bytes = new Uint8Array(await req.arrayBuffer());
      state.push.push({ url: req.url, method: req.method, headers: Object.fromEntries(req.headers), body: btoa(String.fromCharCode(...bytes)) });
      return new Response(null, { status: u.pathname.includes('/gone/') ? 410 : 201 });
    }
    state.other.push(u.hostname + u.pathname);
    return new Response('not reachable in this test', { status: 502 });
  },
};`;

/* The deployed Worker has an R2 bucket bound as BUCKET; workerd has no R2 here, so a wrapper
 * hands the real bundle an in-memory bucket (r2-memory.mjs, with R2's 5 MiB part minimum).
 * Nothing else about the bundle changes. */
const WRAPPER = `
import worker from './worker.js';
import { createMemoryBucket } from './r2-memory.mjs';
const BUCKET = createMemoryBucket();
export default { fetch: (req, env, ctx) => worker.fetch(req, { ...env, BUCKET, GIFTING_OPEN_FOR_TESTS: new URL(req.url).searchParams.has('giftingClosed') ? undefined : '1' }, ctx) };`;

async function buildBundle(out) {
  if (process.env.BUNDLE) { fs.copyFileSync(path.resolve(process.env.BUNDLE), out); return `bundle ${process.env.BUNDLE}`; }
  const { build } = require(TOOLS ? path.join(TOOLS, 'node_modules/esbuild') : 'esbuild');
  await build({ entryPoints: [path.join(REPO, 'wave-worker.js')], bundle: true, format: 'esm', platform: 'neutral', outfile: out, logLevel: 'warning' });
  return 'wave-worker.js (built now)';
}
function workerdBin() {
  const cands = [process.env.WORKERD, TOOLS && path.join(TOOLS, 'node_modules/.bin/workerd'), path.join(REPO, 'node_modules/.bin/workerd')].filter(Boolean);
  return cands.find(f => fs.existsSync(f));
}
/** An X.509 certificate for a key, for bundles that still read Google's certificate list. */
function certFor(key, dir) {
  try {
    const k = path.join(dir, `${key.kid}.pem`), c = path.join(dir, `${key.kid}.crt`);
    fs.writeFileSync(k, key.privateKey.export({ type: 'pkcs8', format: 'pem' }));
    execFileSync('openssl', ['req', '-new', '-x509', '-key', k, '-subj', '/CN=securetoken.system.gserviceaccount.com', '-days', '1', '-out', c], { stdio: 'ignore' });
    return fs.readFileSync(c, 'utf8');
  } catch { return null; }
}

(async () => {
  const bin = workerdBin();
  if (!bin) { console.log('FAIL workerd not found: npm i workerd in TOOLS_DIR (or set WORKERD)'); process.exit(1); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wprod-'));
  const what = await buildBundle(path.join(dir, 'worker.js'));
  const A = makeKey('kid-a'), B = makeKey('kid-b'), C = makeKey('kid-c'), EVIL = makeKey('kid-a');
  const sa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const saEmail = `worker-test@${P}.iam.gserviceaccount.com`;
  const x509 = {}; const cert = certFor(A, dir); if (cert) x509[A.kid] = cert;
  fs.writeFileSync(path.join(dir, 'init.json'), JSON.stringify({ jwks: { keys: [A.jwk] }, maxAge: 60, x509, saEmail, saPublic: sa.publicKey.export({ format: 'jwk' }) }));
  fs.writeFileSync(path.join(dir, 'sa.pem'), sa.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  fs.writeFileSync(path.join(dir, 'google.mjs'), GOOGLE_MOCK);
  fs.writeFileSync(path.join(dir, 'wrapper.mjs'), WRAPPER);
  fs.copyFileSync(path.join(__dirname, 'r2-memory.mjs'), path.join(dir, 'r2-memory.mjs'));
  const [mainPort, ctlPort] = [await freePort(), await freePort()];
  fs.writeFileSync(path.join(dir, 'config.capnp'), `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "main", worker = .mainWorker),
    (name = "google", worker = .googleWorker),
    (name = "emu", external = (address = "127.0.0.1:8080", http = ())),
  ],
  sockets = [
    (name = "main", address = "127.0.0.1:${mainPort}", http = (), service = "main"),
    (name = "control", address = "127.0.0.1:${ctlPort}", http = (), service = "google"),
  ],
);
const mainWorker :Workerd.Worker = (
  modules = [ (name = "wrapper.mjs", esModule = embed "wrapper.mjs"), (name = "worker.js", esModule = embed "worker.js"), (name = "r2-memory.mjs", esModule = embed "r2-memory.mjs") ],
  compatibilityDate = "2024-01-01",
  bindings = [
    (name = "WAVE_SA_CLIENT_EMAIL", text = "${saEmail}"),
    (name = "WAVE_SA_PRIVATE_KEY", text = embed "sa.pem"),
  ],
  globalOutbound = "google",
);
const googleWorker :Workerd.Worker = (
  modules = [ (name = "google.mjs", esModule = embed "google.mjs"), (name = "init.json", json = embed "init.json") ],
  compatibilityDate = "2024-01-01",
  bindings = [ (name = "EMU", service = "emu") ],
);
`);
  const logFile = path.join(dir, 'workerd.log');
  const wd = spawn(bin, ['serve', path.join(dir, 'config.capnp'), '--verbose'], { stdio: ['ignore', fs.openSync(logFile, 'a'), fs.openSync(logFile, 'a')] });
  const stop = () => { try { wd.kill(); } catch {} };
  process.on('exit', stop);

  const W = `http://127.0.0.1:${mainPort}`, CTL = `http://127.0.0.1:${ctlPort}`;
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { await sleep(250); up = await fetch(`${W}/upload-health`).then(r => r.ok, () => false); }
  ok(up, `the Worker runs in workerd ${execFileSync(bin, ['--version']).toString().split('\n')[0].replace('workerd ', '')}, production mode (${what})`);
  if (!up) { console.log(fs.readFileSync(logFile, 'utf8').slice(-3000)); process.exit(1); }
  const state = () => fetch(`${CTL}/__test/state`).then(r => r.json());
  const setMock = b => fetch(`${CTL}/__test/set`, { method: 'POST', body: JSON.stringify(b) });

  /* ── Data, as in production: accounts, a live, a TEST grant, a funded wallet ── */
  await resetEmulators();
  const uid = n => `${n}${randomUUID().replace(/-/g, '')}`.slice(0, 28);
  const T = uid('T'), H = uid('H'), V = uid('V');
  for (const [u, displayName, username] of [[T, 'Zoë Tëster', 'tester_one'], [H, 'Hana Host', 'hosty'], [V, 'Vic Viewer', 'vic']]) {
    await adminSet(`users/${u}`, { uid: u, displayName, username, usernameLower: username, avatar: '', role: 'member', followerCount: 0, giftCoinsReceived: 0 });
    await adminSet(`usernames/${username}`, { uid: u });
  }
  await adminSet(`wallets/${V}`, { uid: V, shadowCoins: 500 });
  await adminSet(`liveRooms/${H}`, { hostId: H, hostName: 'Hana Host', status: 'live', engine: 'p2p', viewers: 1, flames: 0, seats: {}, startedAt: new Date(Date.now() - 60000) });
  await adminSet(`testEntitlements/${T}`, { unlimitedGiftCoins: true, username: 'tester_one' });

  const json = (p, body, headers = {}) => fetch(W + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173', ...headers }, body: JSON.stringify(body) })
    .then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  const gift = (idToken, extra = {}) => json('/legends/gift', { idToken, giftId: 'black_cat', recipientUid: H, context: { type: 'live', id: H }, clientTxId: `wp-${randomUUID()}`, ...extra });
  const tT = token(A, userClaims(T, 'Zoë Tëster ✨')), tV = token(A, userClaims(V, 'Vic Viewer'));
  const t0 = Date.now();

  /* ── 1. Correctly signed tokens get through ── */
  const g1 = await gift(tT, { mode: 'test' });
  ok(g1.status === 200 && g1.body.ok && g1.body.test === true && g1.body.balance === null, `a signed token sends a TEST gift (${g1.status} ${JSON.stringify(g1.body)})`);
  const ledger = await adminList(`testGiftTransactions/${T}/gifts`);
  ok(ledger.length === 1 && ledger[0].label === 'TEST' && ledger[0].recipientId === H, 'the TEST gift is recorded in the tester\'s TEST ledger');
  const shut = await json('/legends/gift?giftingClosed=1', { idToken: tV, giftId: 'black_cat', recipientUid: H, context: { type: 'live', id: H }, clientTxId: `wp-${randomUUID()}` });
  ok(shut.status === 403 && shut.body.error === 'gifting_disabled' && (await adminGet(`wallets/${V}`))?.shadowCoins === 500, `before gifting opens the Worker refuses a paid gift and takes no coins (${shut.status} ${JSON.stringify(shut.body)})`);
  const testShut = await json('/legends/gift?giftingClosed=1', { idToken: tT, giftId: 'black_cat', recipientUid: H, context: { type: 'live', id: H }, clientTxId: `wp-${randomUUID()}`, mode: 'test' });
  ok(testShut.status === 200 && testShut.body.test === true, 'a TEST gift still works before gifting opens');
  const g2 = await gift(tV);
  ok(g2.status === 200 && g2.body.ok && g2.body.test === false && g2.body.balance === 490, `a signed token sends a paid gift (${g2.status} ${JSON.stringify(g2.body)})`);
  ok((await adminGet(`wallets/${V}`))?.shadowCoins === 490 && !!(await adminGet(`creatorEarnings/${H}`)), 'the paid gift moved 10 real coins and credited the creator');
  const ice = await json('/legends/ice', { idToken: tT });
  ok(ice.status === 200 && Array.isArray(ice.body.iceServers) && ice.body.iceServers.length > 0, 'a signed token gets ICE servers for live calls');

  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const upload = (p, idToken, field = {}) => {
    const fd = new FormData();
    fd.append('file', new Blob([png], { type: 'image/png' }), 'pixel.png');
    if (idToken !== undefined) fd.append('idToken', idToken);
    for (const [k, v] of Object.entries(field)) fd.append(k, v);
    return fetch(W + p, { method: 'POST', headers: { Origin: 'http://127.0.0.1:5173' }, body: fd }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  };
  const up1 = await upload('/legends/upload', tT, { folder: 'posts' });
  ok(up1.status === 200 && up1.body.key?.startsWith(`legends/posts/${T}/`), `a signed token uploads a photo through /legends/upload (${up1.status})`);
  const up2 = await upload('/', tT);
  const genericKey = up2.body.key || (up2.body.url ? new URL(up2.body.url).pathname.slice(1) : '');
  ok(up2.status === 200 && genericKey.includes(T), `a signed token uploads through the generic upload route (${up2.status} ${JSON.stringify(up2.body).slice(0, 120)})`);
  const del = k => tok => fetch(`${W}/${k}`, { method: 'DELETE', headers: { Origin: 'http://127.0.0.1:5173', ...(tok ? { Authorization: `Bearer ${tok}` } : {}) } }).then(r => r.status);
  ok(await del(genericKey)(token(EVIL, userClaims(T, 'x'))) === 401, 'a forged token cannot delete the file');
  ok(await del(genericKey)(tV) === 403, 'another signed-in account cannot delete it (403)');
  ok(await del(genericKey)(tT) === 200, 'its owner deletes it with a signed token');

  /* ── 2. Bad tokens are refused ── */
  const now = Math.floor(Date.now() / 1000);
  const [h0, , s0] = tT.split('.');
  const bad = {
    'a token signed with the wrong key': token(EVIL, userClaims(T, 'x')),
    'a tampered token (another uid, original signature)': `${h0}.${b64u(JSON.stringify({ ...JSON.parse(Buffer.from(tT.split('.')[1], 'base64url')), sub: V, user_id: V }))}.${s0}`,
    'an expired token': token(A, { ...userClaims(T, 'x'), iat: now - 7200, exp: now - 5 }),
    'a token with no expiry': token(A, { ...userClaims(T, 'x'), exp: undefined }),
    'a token issued in the future': token(A, { ...userClaims(T, 'x'), iat: now + 3600, exp: now + 7200 }),
    'a token for another Firebase project': token(A, { ...userClaims(T, 'x'), aud: 'another-project' }),
    'a token from another issuer': token(A, { ...userClaims(T, 'x'), iss: 'https://securetoken.google.com/another-project' }),
    'a Google account token (not Firebase)': token(A, { ...userClaims(T, 'x'), iss: 'https://accounts.google.com' }),
    'a token naming an unknown key': token(C, userClaims(T, 'x')),
    'an unsigned token (alg none)': `${b64u(JSON.stringify({ alg: 'none', typ: 'JWT' }))}.${tT.split('.')[1]}.`,
    'an HS256 token': token(A, userClaims(T, 'x'), { alg: 'HS256' }),
    'an anonymous sign-in token': token(A, { ...userClaims(T, 'x'), firebase: { sign_in_provider: 'anonymous', identities: {} } }),
    'a token with no uid': token(A, { ...userClaims(T, 'x'), sub: '' }),
    'garbage': 'not-a-token',
    'an empty token': '',
  };
  for (const [label, tok] of Object.entries(bad)) {
    const r = await gift(tok, { mode: 'test' });
    ok(r.status === 401 && r.body.error === 'unauthenticated', `gift: ${label} → 401 (${r.status})`);
  }
  ok((await adminList(`testGiftTransactions/${T}/gifts`)).length === 2 && (await adminGet(`wallets/${V}`))?.shadowCoins === 490, 'nothing was written for the refused tokens');
  ok((await json('/legends/ice', { idToken: bad['a token signed with the wrong key'] })).status === 401, 'ICE refuses a forged token');
  ok((await upload('/legends/upload', bad['an expired token'], { folder: 'posts' })).status === 401, '/legends/upload refuses an expired token');
  ok((await upload('/', bad['a token for another Firebase project'])).status === 401, 'the generic upload refuses a wrong-project token');

  /* ── 3. Key caching ── */
  let st = await state();
  ok(st.jwks === 1, `Google's key set was fetched once for all of the above (${st.jwks})`);
  ok(st.x509 === 0, 'the certificate list (unusable by Web Crypto) is not used');
  ok(st.token === 1 && st.badAssertion === 0, `the service-account sign-in worked and was cached (token calls ${st.token}, bad ${st.badAssertion})`);
  ok(st.other.length === 0, `no other outside hosts were called (${st.other.join(', ') || 'none'})`);

  /* ── Phone notifications, as deployed ── */
  const push = (idToken, op, body = {}) => json(`/legends/push/${op}`, { idToken, ...body });
  const tH = token(A, userClaims(H, 'Hana Host'));
  const asked = await push(tH, 'status'), key = asked.body.key;
  ok(asked.status === 200 && Buffer.from(key || '', 'base64url').length === 65, `Cloudflare's crypto makes the server's key pair (${asked.status})`);
  ok((await push(bad['a token signed with the wrong key'], 'status')).status === 401 && (await push(bad['an unsigned token (alg none)'], 'send', { to: H, id: 'x' })).status === 401, 'notifications refuse forged tokens');
  const inside = await Promise.all(['http://127.0.0.1:8080/x', 'http://localhost/x', 'https://127.0.0.1/x', 'https://example.com/x'].map(e => push(tH, 'device', { sub: subscription(e).sub, name: 'x' })));
  ok(inside.every(r => r.status === 400 && r.body.error === 'bad_endpoint'), `the test services' addresses, and any that isn't a push service, are refused (${inside.map(r => r.status)})`);
  const phones = ['https://fcm.googleapis.com/fcm/send/abc:APA91', 'https://web.push.apple.com/QGt', 'https://updates.push.services.mozilla.com/wpush/v2/gAA', 'https://wns2-par02p.notify.windows.com/w/?token=BQY%3d', 'https://fcm.googleapis.com/gone/1'].map(subscription);
  const joined = []; for (const p of phones) joined.push((await push(tH, 'device', { sub: p.sub, name: 'x' })).status);
  ok(joined.every(s => s === 200), `devices of Google, Apple, Mozilla and Microsoft are accepted (${joined})`);
  const msgId = randomUUID(), conv = `waveDMs/${[V, H].sort().join('_')}`, noticeId = randomUUID();
  await adminSet(conv, { participants: [V, H], unread: { [H]: 1 } });
  await adminSet(`${conv}/msgs/${msgId}`, { senderUid: V, receiverUid: H, text: 'Zażółć gęślą jaźń 🔥', read: false, createdAt: new Date() });
  await adminSet(`notifications/${H}/items/${noticeId}`, { type: 'message', fromUid: V, msgId, read: false, ts: new Date() });
  await adminSet(`liveRooms/${H}`, { hostId: H, hostName: 'Hana Host', status: 'live', engine: 'p2p', viewers: 1, flames: 0, seats: {}, startedAt: new Date(Date.now() - 60000) });
  ok((await push(tV, 'send', { to: H, id: noticeId })).status === 200, 'a message is announced, and answered at once');
  for (let i = 0; i < 40 && (await state()).push.length < 5; i++) await sleep(250);
  const out = (await state()).push, opened = phones.map(p => {
    const r = out.filter(x => x.url === p.sub.endpoint);
    return r.length === 1 && r[0].method === 'POST' ? receive({ headers: r[0].headers, body: Buffer.from(r[0].body, 'base64'), origin: new URL(p.sub.endpoint).origin, ecdh: p.ecdh, auth: p.auth, key }) : { why: `${r.length} requests` };
  });
  const texts = opened.map(r => r.raw && JSON.parse(r.raw));
  ok(opened.every(r => r.status === 201) && texts.every(t => (t.notification || t).title === 'Vic Viewer' && (t.notification || t).body === 'Zażółć gęślą jaźń 🔥' && t.path === `/messages/${V}`), `each gets one message with a valid signature for its own service, and can open it: "${texts[0]?.title}" / "${texts[0]?.body}" (${opened.map(r => r.why || 'ok')})`);
  const apple = appleShows(opened[1].raw || '');
  ok(apple.title === 'Vic Viewer' && apple.navigate === `https://waveshadownexussocial.online/?utm_source=pwa#/push?to=${encodeURIComponent(`/messages/${V}`)}&n=${noticeId}` && texts[1].show === 1 && !texts[0]?.show && !texts[0]?.web_push,
    `the Apple device can show it by itself, and a tap opens the conversation on the site (${apple.why || 'ok'})`);
  let mine = []; for (let i = 0; i < 20; i++) { mine = (await push(tH, 'status')).body.devices; if (mine.length === 4) break; await sleep(150); }
  ok(mine.length === 4, `the browser that has turned notifications off is forgotten (${mine.length} of 5 left)`);
  const kept = (await adminGet('serverKeys/webPush')).statements;
  ok(Object.keys(kept).length === 4, `the four signed statements are kept for the other copies of the Worker (${Object.keys(kept).length})`);
  st = await state();
  ok(st.other.length === 0 && st.badAssertion === 0, `nothing else was called (${st.other.join(', ') || 'none'})`);

  /* ── 4. Key rotation: Google retires kid-a and signs with kid-b ── */
  await setMock({ jwks: { keys: [B.jwk] }, maxAge: 60 });
  const wait1 = t0 + 62000 - Date.now();
  if (wait1 > 0) { console.log(`   … waiting ${Math.ceil(wait1 / 1000)} s for the key cache to expire`); await sleep(wait1); }
  const tB = token(B, userClaims(T, 'Zoë'));
  const g3 = await gift(tB, { mode: 'test' });
  st = await state();
  ok(g3.status === 200 && g3.body.test === true && st.jwks === 2, `after the cache expires a token signed with the new key works (${g3.status}, key fetches ${st.jwks})`);
  const t1 = Date.now();
  const g4 = await gift(token(A, userClaims(T, 'x')), { mode: 'test' });
  ok(g4.status === 401, `a token signed with the retired key is refused (${g4.status})`);
  const g5 = await gift(token(C, userClaims(T, 'x')), { mode: 'test' });
  st = await state();
  ok(g5.status === 401 && st.jwks === 2, `unknown key ids don't trigger refetches within a minute (key fetches ${st.jwks})`);

  /* ── 5. Google briefly unreachable ── */
  await setMock({ down: true });
  const wait2 = t1 + 62000 - Date.now();
  if (wait2 > 0) { console.log(`   … waiting ${Math.ceil(wait2 / 1000)} s for the key cache to expire again`); await sleep(wait2); }
  const g6 = await gift(tB, { mode: 'test' });
  st = await state();
  ok(g6.status === 200 && st.jwks === 3, `while Google's key endpoint fails, the trusted key keeps working (${g6.status}, key fetches ${st.jwks})`);
  ok((await gift(token(C, userClaims(T, 'x')), { mode: 'test' })).status === 401, 'and a key it never saw is still refused');
  await setMock({ down: false });
  const g7 = await gift(tB, { mode: 'test' });
  ok(g7.status === 200, 'once Google answers again, gifts keep working');
  ok((await adminList(`testGiftTransactions/${T}/gifts`)).length === 5, 'the TEST ledger holds exactly the 5 accepted TEST gifts');

  const log = fs.readFileSync(logFile, 'utf8');
  ok(!/Uncaught|TypeError|ReferenceError/.test(log), 'workerd logged no uncaught errors');
  if (fails) console.log('--- workerd log (tail) ---\n' + log.slice(-2500));
  stop();
  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

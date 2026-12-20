/**
 * e2e-r2-upload.cjs — image uploads through the Worker to R2 (/legends/upload).
 * API checks (auth, folder, type, size) + a real photo post from the browser with ?r2,
 * served back by the Worker. Uses worker-dev.mjs's in-memory R2 stand-in.
 */
const H = require('./harness.cjs');
const path = require('path');
const fs = require('fs');
const W = 'http://127.0.0.1:8787';
const FIX = path.join(__dirname, 'fixtures');
const AUTH = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1';
let fails = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 8000, step = 250) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(step); } return null; }

async function signUp(email) {
  const r = await fetch(`${AUTH}/accounts:signUp?key=fake`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'Legend123!', returnSecureToken: true }) });
  const d = await r.json(); return { uid: d.localId, idToken: d.idToken };
}
async function upload({ idToken, folder = 'posts', bytes, type = 'image/jpeg' }) {
  const f = new FormData();
  if (folder != null) f.append('folder', folder);
  if (idToken != null) f.append('idToken', idToken);
  f.append('file', new Blob([bytes], { type }), 'x');
  const r = await fetch(`${W}/legends/upload`, { method: 'POST', body: f, headers: { Origin: 'http://127.0.0.1:5173' } });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

(async () => {
  await H.resetEmulators();
  const jpg = fs.readFileSync(path.join(FIX, 'photo.jpg'));
  const u = await signUp('r2@test.dev');

  let r = await upload({ idToken: null, bytes: jpg });
  ok(r.status === 401, `no token → 401 (${r.status})`);
  r = await upload({ idToken: 'garbage', bytes: jpg });
  ok(r.status === 401, 'bad token → 401');
  r = await upload({ idToken: u.idToken, folder: '../etc', bytes: jpg });
  ok(r.status === 400 && r.body.error === 'bad_folder', 'unknown folder rejected');
  r = await upload({ idToken: u.idToken, bytes: Buffer.from('<svg/>'), type: 'image/svg+xml' });
  ok(r.status === 415, 'SVG rejected (415)');
  r = await upload({ idToken: u.idToken, bytes: Buffer.from('MZ'), type: 'application/x-msdownload' });
  ok(r.status === 415, 'non-image rejected (415)');
  r = await upload({ idToken: u.idToken, bytes: Buffer.alloc(11 * 1024 * 1024), type: 'image/jpeg' });
  ok(r.status === 413, `over 10 MB rejected (413, got ${r.status})`);
  r = await upload({ idToken: u.idToken, bytes: jpg });
  ok(r.status === 200 && r.body.key?.startsWith(`legends/posts/${u.uid}/`) && r.body.key.endsWith('.jpg'), `upload stored under the caller's uid (${r.body.key})`);
  const got = await fetch(r.body.url);
  const buf = Buffer.from(await got.arrayBuffer());
  ok(got.status === 200 && got.headers.get('content-type') === 'image/jpeg' && buf.equals(jpg), 'Worker serves the uploaded bytes back');

  // ── Classic Wave routes: generic POST / and DELETE /{key} now need a signed-in owner ──
  const v = await signUp('victim@test.dev');
  const gen = async (fields) => { const f = new FormData(); for (const [k, x] of Object.entries(fields)) f.append(k, x); f.append('file', new Blob([jpg], { type: 'image/jpeg' }), 'p.jpg'); const r = await fetch(W, { method: 'POST', body: f }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
  let g = await gen({ uid: v.uid });
  ok(g.status === 401, `generic upload without token → 401 (${g.status})`);
  g = await gen({ uid: v.uid, idToken: u.idToken });
  ok(g.status === 401, 'generic upload pretending to be another uid → 401');
  g = await gen({ uid: u.uid, idToken: u.idToken });
  ok(g.status === 200 && g.body.key.startsWith(`${u.uid}/`), 'generic upload with own token → 200, stored under own uid');
  const vKey = (await gen({ idToken: v.idToken })).body.key;
  const del = (key, tok) => fetch(`${W}/${key}`, { method: 'DELETE', headers: tok ? { Authorization: `Bearer ${tok}` } : {} }).then(r => r.status);
  ok(await del(vKey) === 401, 'delete without token → 401');
  ok(await del(vKey, u.idToken) === 403, "delete someone else's file → 403");
  ok((await fetch(`${W}/${vKey}`)).status === 200, "victim's file still there");
  ok(await del(vKey, v.idToken) === 200 && (await fetch(`${W}/${vKey}`)).status === 404, 'owner can delete own file');
  ok(await del(`profiles/${u.uid}/music/none.mp3`, u.idToken) === 200, 'owner can delete own profiles/{uid}/ music');
  ok(await del(r.body.key, u.idToken) === 200, 'owner can delete own legends/ upload');

  // ── Browser: photo post with R2 uploads switched on ──
  const browser = await H.launch();
  const A = await H.newUser(browser, { name: 'r2' });
  await A.page.goto(`${H.APP_URL}?emulator=1&r2=1&worker=${encodeURIComponent(W)}#/home`);
  await H.register(A.page, { name: 'Rae Two', username: 'raetwo', email: 'rae@test.dev' });
  const uid = await H.uidOf(A.page);
  ok(!!uid, 'registered');
  await H.go(A.page, '/create/photo');
  await A.page.setInputFiles('#mediaInput', path.join(FIX, 'photo.jpg'));
  await A.page.fill('#postCaption', 'Stored on Cloudflare');
  await A.page.click('[data-publish]');
  await A.page.waitForFunction(() => location.hash.startsWith('#/post/'), null, { timeout: 20000 }).catch(() => {});
  const post = await until(async () => (await H.adminList('videos')).find(p => p.mediaType === 'photo'), 20000);
  const url = post?.photoUrls?.[0] || '';
  ok(url.startsWith(`${W}/legends/posts/${uid}/`), `photo URL points at the Worker/R2 (${url})`);
  const errText = await A.page.locator('.error-text').allTextContents();
  ok(!errText.some(t => /storage/i.test(t)), 'no Firebase Storage error shown');
  const loaded = await until(() => A.page.evaluate(u => [...document.images].some(i => i.src === u && i.naturalWidth > 0), url), 10000);
  ok(loaded, 'photo renders on the post page');

  // Avatar upload (edit profile) also goes to R2
  const av = await A.page.evaluate(async () => {
    const { uploadImage } = await import('/legends/js/services/uploads.js');
    const c = document.createElement('canvas'); c.width = c.height = 64; c.getContext('2d').fillRect(0, 0, 64, 64);
    const blob = await new Promise(r => c.toBlob(r, 'image/png'));
    return (await uploadImage('avatars', new File([blob], 'a.png', { type: 'image/png' }))).url;
  });
  ok(av.startsWith(`${W}/legends/avatars/${uid}/`), 'avatar upload goes to R2');

  await browser.close();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

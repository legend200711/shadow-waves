/**
 * Test harness for LEGENDS E2E tests.
 *  - Serves the app from APP_URL (static server on the repo root).
 *  - Maps https://www.gstatic.com/firebasejs/12.18.0/* to the identical files of the
 *    `firebase@12.18.0` npm package (the sandbox has no CDN access).
 *  - Runs the app in emulator mode (?emulator=1&worker=…).
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5173/';
const WORKER = process.env.WORKER_URL || 'http://127.0.0.1:8787';
const FIREBASE_DIR = process.env.FIREBASE_DIR || path.join(process.env.TOOLS_DIR || '', 'node_modules/firebase');

async function launch({ headless = true } = {}) {
  return chromium.launch({
    headless,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
  });
}

async function newUser(browser, { viewport = { width: 390, height: 844 }, name = 'u', giftingOpen = true } = {}) {
  return prepare(await browser.newContext({ viewport, permissions: ['camera', 'microphone', 'clipboard-read', 'clipboard-write'] }), name, { giftingOpen });
}
/** Serves the Firebase SDK to a browser context and opens its first page. */
async function prepare(ctx, name, { giftingOpen = true } = {}) {
  // Gifting is closed until it opens (shared/gift-catalog.js): the suites open it, so gifts stay tested.
  if (giftingOpen) await ctx.addInitScript(() => { try { localStorage.setItem('legends.test.giftingOpen', '1'); } catch {} });
  await ctx.route('https://www.gstatic.com/firebasejs/12.18.0/**', route => {
    const file = path.join(FIREBASE_DIR, path.basename(new URL(route.request().url()).pathname));
    if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: 'missing ' + file });
    route.fulfill({ status: 200, contentType: 'application/javascript', body: fs.readFileSync(file) });
  });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', e => { page.errors.push(e.message); console.log(`[${name} pageerror]`, e.message); });
  page.on('console', m => { if (m.type() === 'error') { page.errors.push(m.text()); if (process.env.VERBOSE) console.log(`[${name} console]`, m.text()); } });
  return { ctx, page };
}

const appUrl = (hash = '/home') => `${APP_URL}?emulator=1&worker=${encodeURIComponent(WORKER)}#${hash}`;

/**
 * Register through the real UI.
 *
 * On a busy computer the Firestore EMULATOR sometimes confirms "no such profile" for a time after the
 * profile was written. The app's database client then ignores the news about it (it looks older than what
 * it was told), and the page stays on "Claim your Legend name". The real server never confirms a time
 * before it has sent everything up to it. So at most twice per suite, and only when the profile really is
 * in the database, the app is opened again; the line below says so. A third time counts as a failure.
 */
let lostProfiles = 0;
async function register(page, { name, username, email, password = 'Legend123!' }) {
  await page.goto(appUrl('/auth/register'));
  await page.fill('#regName', name);
  await page.fill('#regUsername', username);
  await page.fill('#regEmail', email);
  await page.fill('#regPassword', password);
  await page.check('#regTerms');
  await page.click('button[type=submit]');
  await page.waitForFunction(() => location.hash.startsWith('#/home'), null, { timeout: 20000 }).catch(async e => {
    const uid = await uidOf(page), there = uid && (await adminGet(`users/${uid}`))?.usernameLower === username;
    if (!there || ++lostProfiles > 2) throw e;
    console.log(`   (the Firestore emulator didn't pass on ${name}'s new profile: opening the app again)`);
    await page.evaluate(() => history.replaceState(null, '', '#/home')); await page.reload();
    // Asked again and again with evaluate(): waitForFunction() takes the promise of an async condition for a yes.
    const back = () => page.evaluate(async u => { const { user, profile } = (await import('/legends/js/core/store.js')).store.get(); return user?.uid === u && !!profile && location.hash.startsWith('#/home'); }, uid).catch(() => false);
    for (const t = Date.now(); !(await back()); await new Promise(r => setTimeout(r, 200))) if (Date.now() - t > 20000) throw e;
  });
}
async function login(page, { email, password = 'Legend123!' }) {
  await page.goto(appUrl('/auth/login'));
  await page.fill('#loginEmail', email);
  await page.fill('#loginPassword', password);
  await page.click('button[type=submit]');
  await page.waitForFunction(() => location.hash.startsWith('#/home'), null, { timeout: 20000 });
}
/**
 * Sign up through the real app as a Firebase Auth account with a chosen UID: the Auth emulator
 * creates the account with that UID, then the app's own sign-in and onboarding make the profile.
 */
async function registerWithUid(page, uid, { name, username, email, password = 'Legend123!' }) {
  const r = await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/projects/shadow-nexus-wave/accounts', {
    method: 'POST', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ localId: uid, email, password }),
  });
  if (!r.ok) throw new Error(`could not create the account ${uid}: ${r.status} ${await r.text()}`);
  await page.goto(appUrl('/auth/login'));
  await page.fill('#loginEmail', email);
  await page.fill('#loginPassword', password);
  await page.click('button[type=submit]');
  await page.waitForFunction(() => location.hash.startsWith('#/onboarding'), null, { timeout: 20000 });
  await page.fill('#obName', name);
  await page.fill('#obUsername', username);
  await page.waitForTimeout(700); // the Legend name check
  await page.click('button[type=submit]');
  await page.waitForFunction(() => location.hash.startsWith('#/home'), null, { timeout: 20000 });
}
async function go(page, hash) {
  await page.evaluate(h => { location.hash = h; }, hash);
  await page.waitForTimeout(400);
}

/** Admin REST helpers against the emulators (bypass rules with "Bearer owner"). */
const FS = 'http://127.0.0.1:8080/v1/projects/shadow-nexus-wave/databases/(default)/documents';
function toFs(v) {
  if (v === null) return { nullValue: null };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toFs) } };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toFs(x)])) } };
}
function fromFs(f) {
  if (!f) return undefined;
  if ('stringValue' in f) return f.stringValue;
  if ('integerValue' in f) return Number(f.integerValue);
  if ('doubleValue' in f) return f.doubleValue;
  if ('booleanValue' in f) return f.booleanValue;
  if ('nullValue' in f) return null;
  if ('timestampValue' in f) return f.timestampValue;
  if ('arrayValue' in f) return (f.arrayValue.values || []).map(fromFs);
  if ('mapValue' in f) return Object.fromEntries(Object.entries(f.mapValue.fields || {}).map(([k, x]) => [k, fromFs(x)]));
}
async function adminSet(docPath, data) {
  const r = await fetch(`${FS}/${docPath}`, { method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: toFs(data).mapValue.fields }) });
  if (!r.ok) throw new Error(await r.text());
}
/** Writes these fields and leaves the rest of the document as it is. */
async function adminPatch(docPath, data) {
  const mask = Object.keys(data).map(k => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
  // A document held by a transaction answers 409 ABORTED: try again, as every Firestore client does.
  let r;
  for (let i = 0; i < 4; i++) {
    r = await fetch(`${FS}/${docPath}?${mask}`, { method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: toFs(data).mapValue.fields }) });
    if (r.status !== 409) break;
  }
  if (!r.ok) throw new Error(await r.text());
}
async function adminGet(docPath) {
  const r = await fetch(`${FS}/${docPath}`, { headers: { Authorization: 'Bearer owner' } });
  if (!r.ok) return null;
  const j = await r.json();
  return fromFs({ mapValue: { fields: j.fields || {} } });
}
async function adminList(colPath) {
  const r = await fetch(`${FS}/${colPath}?pageSize=300`, { headers: { Authorization: 'Bearer owner' } });
  const j = await r.json();
  return (j.documents || []).map(d => ({ id: d.name.split('/').pop(), ...fromFs({ mapValue: { fields: d.fields || {} } }) }));
}
async function adminDelete(docPath) {
  await fetch(`${FS}/${docPath}`, { method: 'DELETE', headers: { Authorization: 'Bearer owner' } });
}
async function resetEmulators() {
  await fetch('http://127.0.0.1:8080/emulator/v1/projects/shadow-nexus-wave/databases/(default)/documents', { method: 'DELETE' });
  await fetch('http://127.0.0.1:9099/emulator/v1/projects/shadow-nexus-wave/accounts', { method: 'DELETE' });
  // A new Worker isolate too, so in-memory rate limits don't carry over between suites (the owner's
  // UID is the same in every suite). Older local Workers don't have this; that's fine.
  await fetch(`${WORKER}/__test/fresh-isolate`, { method: 'POST' }).catch(() => {});
}
async function uidOf(page) { return page.evaluate(async () => (await import('/legends/js/core/store.js')).store.get().user?.uid); }

module.exports = { launch, newUser, prepare, appUrl, register, registerWithUid, login, go, adminSet, adminPatch, adminGet, adminList, adminDelete, resetEmulators, uidOf, APP_URL };

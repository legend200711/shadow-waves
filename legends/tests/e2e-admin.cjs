/**
 * e2e-admin.cjs — the Admin Control Center inside LEGENDS, in real browsers against the emulators
 * and the local Worker. Every operation goes through the real screens and the real Worker:
 *
 *   - A regular Legend never sees admin navigation: no Admin button, no settings row, #/admin says
 *     "not available", the Worker answers 403, and the security rules refuse a self-made admin role.
 *   - The owner enters the Control Center and sees real dashboard figures.
 *   - Gifts: a built-in gift's price changes, a custom gift with an uploaded picture is added, and
 *     both show in a viewer's gift panel; the custom gift is sent in a live and plays with its picture.
 *   - Livestreams: the owner sees the live with its viewer and ends the broadcast.
 *   - Coins: promotional coins with a reason, recorded in the wallet's history.
 *   - Moderation: a suspension sends the Legend to the restricted screen (posting refused by the
 *     rules), the Legend appeals, the owner approves, and the Legend is back.
 *   - Roles: the owner makes a moderator, who sees only moderation tools and is refused (403)
 *     wallets and roles, including their own.
 *   - Settings: going live paused and restored, maintenance mode for everyone but admins.
 *   - Announcements and a targeted notification reach a Legend.
 *   - The audit log has every action; two-factor sign-in turns on and is then required.
 *   - Phone, tablet and desktop layouts: the drawer menu, and no sideways scrolling.
 */
const H = require('./harness.cjs');
// The permanent owner: the Firebase Auth UID of the @nthntjrn account (admin-api.js OWNER_UID).
const OWNER_UID = 'roEBXk6T5UYYo3P97Qy48Hg1LEC3';
const crypto = require('crypto');
const path = require('path');
const OUT = path.join(__dirname, 'output');
const WORKER = process.env.WORKER_URL || 'http://127.0.0.1:8787';
const PHOTO = path.join(__dirname, 'fixtures', 'photo.jpg');
let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (c) passes++; else fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 10000, step = 250) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(step); } return null; }
const shot = (page, name, opts = {}) => page.screenshot({ path: `${OUT}/${name}.png`, ...opts }).catch(() => {});

// TOTP (RFC 6238), as an authenticator app computes it.
function b32dec(s) { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, val = 0; const out = []; for (const ch of s.replace(/=+$/, '')) { val = (val << 5) | A.indexOf(ch); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(out); }
function totp(secret, step = Math.floor(Date.now() / 30000)) {
  const msg = Buffer.alloc(8); msg.writeUInt32BE(Math.floor(step / 2 ** 32), 0); msg.writeUInt32BE(step >>> 0, 4);
  const h = crypto.createHmac('sha1', b32dec(secret)).update(msg).digest(); const o = h[h.length - 1] & 15;
  return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0');
}

/** A Worker admin call from the page, as the signed-in Legend (with their admin session if any). */
const api = (page, op, body = {}) => page.evaluate(async ([op, body, worker]) => {
  const { auth } = await import('/legends/js/core/firebase.js');
  const s = JSON.parse(sessionStorage.getItem('legends.adminSession') || 'null');
  const r = await fetch(`${worker}/legends/admin/${op}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, idToken: await auth.currentUser.getIdToken(), session: s?.token }) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}, [op, body, WORKER]);
/** A Firestore write from the page through the app's own SDK (the security rules decide). */
const sdkWrite = (page, kind, docPath, data) => page.evaluate(async ([kind, docPath, data]) => {
  const { db } = await import('/legends/js/core/firebase.js');
  const F = await import('/legends/js/core/fb.js');
  const parts = docPath.split('/');
  try {
    if (kind === 'add') await F.addDoc(F.collection(db, ...parts), data);
    else if (kind === 'update') await F.updateDoc(F.doc(db, ...parts), data);
    else await F.setDoc(F.doc(db, ...parts), data);
    return 'ok';
  } catch (e) { return e.code || e.message; }
}, [kind, docPath, data]);

/** Open the Control Center (signing in to it when asked) at a section. */
async function enter(page, section = 'overview', { code } = {}) {
  await H.go(page, `/admin/${section}`);
  await page.waitForSelector('[data-admin-enter], [data-admin-section], [data-admin-denied]', { timeout: 20000 });
  if (await page.$('[data-admin-enter]')) {
    if (code) { const c = await page.$('[data-admin-gate] .adm-code'); if (c && await c.isVisible()) await c.fill(code()); }
    await page.click('[data-admin-enter]');
    if (code) {
      // The code field appears once the Worker says a code is needed.
      const need = await until(async () => (await page.$('[data-admin-section]')) ? 'in' : (await page.$('[data-admin-gate] .adm-code:visible')) && (await page.textContent('[data-signin-error]')) ? 'code' : null, 15000);
      if (need === 'code') { await page.fill('[data-admin-gate] .adm-code', code()); await page.click('[data-admin-enter]'); }
    }
  }
  await page.waitForSelector(`[data-admin-section="${section}"]`, { timeout: 20000 });
  await page.waitForFunction(() => !document.querySelector('[data-admin-section] .adm-loading'), null, { timeout: 15000 }).catch(() => {});
}
/** Fill the open Control Center dialog. values: { field: value }; files are paths. */
async function fill(page, values = {}, confirm) {
  await page.waitForSelector('.scrim.open .sheet-admin [data-submit]', { timeout: 10000 });
  for (const [k, v] of Object.entries(values)) {
    const sel = `.scrim.open .sheet-admin #adm-f-${k}`;
    const kind = await page.$eval(sel, e => `${e.tagName}:${e.type || ''}`);
    if (kind.startsWith('SELECT')) await page.selectOption(sel, String(v));
    else if (kind === 'INPUT:checkbox') await page.$eval(sel, (e, v) => { e.checked = v; e.dispatchEvent(new Event('change', { bubbles: true })); }, !!v);
    else if (kind === 'INPUT:file') await page.setInputFiles(sel, v);
    else await page.fill(sel, String(v));
  }
  if (confirm != null) await page.fill('.scrim.open .sheet-admin #adm-f-confirm', String(confirm));
}
/** Submit it: { closed, err } (an error stays in the dialog). */
async function submit(page) {
  await page.click('.scrim.open .sheet-admin [data-submit]');
  const r = await until(async () => {
    if (!(await page.$('.scrim.open .sheet-admin [data-submit]'))) return { closed: true, err: '' };
    const err = (await page.textContent('.scrim.open .sheet-admin [data-form-error]').catch(() => '')).trim();
    const busy = await page.$eval('.scrim.open .sheet-admin [data-submit]', b => b.textContent === 'Working…').catch(() => false);
    return err && !busy ? { closed: false, err } : null;
  }, 20000);
  if (!r) return { closed: false, err: 'timed out' };
  if (r.closed) await wait(350);
  return r;
}
const closeSheet = async page => { await page.keyboard.press('Escape'); await wait(350); };
/** The user row in a Control Center table, then its detail. */
async function openRow(page, uid) {
  await page.waitForSelector(`tr[data-row="${uid}"]`, { timeout: 10000 });
  await page.click(`tr[data-row="${uid}"]`);
}
const noSideScroll = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

(async () => {
  await H.resetEmulators();
  const browser = await H.launch();
  const phone = { width: 390, height: 844 };
  const owner = await H.newUser(browser, { name: 'owner', viewport: { width: 1366, height: 900 } });
  const tom = await H.newUser(browser, { name: 'tom', viewport: phone });
  const rae = await H.newUser(browser, { name: 'rae', viewport: phone });
  const mia = await H.newUser(browser, { name: 'mia', viewport: phone });
  // The owner signs up through the app as the account with the UID pinned in the Worker (the real owner's).
  await H.registerWithUid(owner.page, OWNER_UID, { name: 'Olive Owner', username: 'olive', email: 'olive@test.dev' });
  await H.register(tom.page, { name: 'Tom Target', username: 'tom', email: 'tom@test.dev' });
  await H.register(rae.page, { name: 'Rae Regular', username: 'rae', email: 'rae@test.dev' });
  await H.register(mia.page, { name: 'Mia Mod', username: 'mia', email: 'mia@test.dev' });
  for (const x of [owner, tom, rae, mia]) x.uid = await H.uidOf(x.page);
  ok(owner.uid && tom.uid && rae.uid && mia.uid, 'registered an owner and three Legends');
  ok(owner.uid === OWNER_UID && !(await H.adminGet(`adminRoles/${owner.uid}`)), `the owner is the pinned UID, with no adminRoles record (${owner.uid})`);
  // An owner record typed into adminRoles makes no one owner: Rae gets one and still sees nothing.
  await H.adminSet(`adminRoles/${rae.uid}`, { role: 'owner' });
  await rae.page.reload();
  await H.adminSet(`wallets/${rae.uid}`, { uid: rae.uid, shadowCoins: 500 });

  // ── A regular Legend sees no admin navigation, and the server refuses them ──
  await H.go(rae.page, '/live-feed');
  await wait(2500); // the check-in has answered
  ok(!(await rae.page.$('[data-admin-button]')), 'a regular Legend has no Admin button');
  await H.go(rae.page, '/settings');
  await rae.page.waitForSelector('.set-group', { timeout: 10000 });
  ok(!(await rae.page.$('[data-admin-settings]')), 'nor an Admin Control Center row in Settings');
  await H.go(rae.page, '/admin');
  await rae.page.waitForSelector('[data-admin-denied], [data-admin-section], [data-admin-enter]', { timeout: 15000 });
  ok(!!(await rae.page.$('[data-admin-denied]')) && !(await rae.page.$('.adm-side, [data-admin-nav]')), '#/admin says "not available", with no admin navigation');
  ok((await rae.page.textContent('[data-admin-denied]')).includes('isn\'t available'), 'and gives nothing away');
  await shot(rae.page, '70-admin-denied');
  let r = await api(rae.page, 'me');
  ok(r.status === 403 && r.body.error === 'not_admin', `the Worker refuses a regular Legend (${r.status} ${r.body.error})`);
  r = await api(rae.page, 'dashboard');
  ok(r.status === 403, 'every admin operation is refused (dashboard 403)');
  r = await api(rae.page, 'users/suspend', { uid: tom.uid, days: 1, reason: 'not an admin', confirm: 'tom' });
  ok(r.status === 403, 'a regular Legend can\'t suspend anyone (403)');
  ok((await sdkWrite(rae.page, 'set', `adminRoles/${rae.uid}`, { role: 'owner' })) === 'permission-denied', 'the rules refuse a self-made admin role');
  ok((await sdkWrite(rae.page, 'set', 'siteSettings/features', { live: false })) === 'permission-denied', 'and platform settings written from the app');
  ok((await sdkWrite(rae.page, 'update', `users/${rae.uid}`, { 'moderation.status': 'active' })) === 'permission-denied', 'and a Legend changing their own moderation record');
  await H.adminDelete(`adminRoles/${rae.uid}`);

  // ── The owner enters the Control Center ──
  await owner.page.reload();
  await H.go(owner.page, '/live-feed');
  ok(!!(await until(() => owner.page.$('[data-admin-button]'), 10000)), 'the owner has an Admin button');
  await shot(owner.page, '71-admin-button', { clip: { x: 0, y: 0, width: 1366, height: 80 } });
  await owner.page.click('[data-admin-button]');
  await owner.page.waitForSelector('[data-admin-enter]', { timeout: 15000 });
  await shot(owner.page, '72-admin-signin');
  await owner.page.click('[data-admin-enter]');
  await owner.page.waitForSelector('[data-admin-section="overview"] [data-stat="registered"]', { timeout: 20000 });
  const stat = id => owner.page.$eval(`[data-stat="${id}"] .adm-stat-value`, e => e.textContent.trim()).catch(() => null);
  ok((await stat('registered')) === '4', `the dashboard counts the registered Legends (${await stat('registered')})`);
  ok(Number(await stat('online')) >= 1, `and who is online (${await stat('online')})`);
  await owner.page.waitForSelector('[data-health]', { timeout: 15000 }).catch(() => {});
  const health = await owner.page.$$eval('[data-health]', l => l.map(x => `${x.dataset.health}:${x.dataset.ok}`));
  ok(health.length >= 5 && health.filter(x => x.endsWith(':1')).length >= 5, `platform health is checked from the server (${health.join(', ')})`);
  await shot(owner.page, '73-dashboard-desktop', { fullPage: true });

  // ── Gifts: a new price, and a custom gift with an uploaded picture ──
  await enter(owner.page, 'gifts');
  await owner.page.click('[data-action="gift-edit-black_cat"]');
  await fill(owner.page, { coins: 12 });
  ok((await submit(owner.page)).closed, 'the owner changes the Black Cat\'s price to 12');
  await owner.page.click('[data-action="gift-add"]');
  await fill(owner.page, { name: 'Neon Star', coins: 15, tier: 2, image: PHOTO });
  const added = await submit(owner.page);
  ok(added.closed, `and adds a custom gift with an uploaded picture${added.err ? ` (${added.err})` : ''}`);
  const starId = await until(() => owner.page.evaluate(() => [...document.querySelectorAll('tr[data-row]')].find(t => t.textContent.includes('Neon Star'))?.dataset.row), 10000);
  ok(!!starId, `the custom gift is listed (${starId})`);
  const star = starId ? await H.adminGet(`giftCatalog/${starId}`) : null;
  ok(star?.custom === true && star.coins === 15 && /^http:\/\/127\.0\.0\.1:8787\/legends\/gifts\/assets\//.test(star.image || ''), 'it is saved with its price and picture link');
  const pic = star?.image ? await fetch(star.image) : null;
  ok(pic?.status === 200 && /image\/jpeg/.test(pic.headers.get('content-type') || ''), 'and the picture is served');
  await shot(owner.page, '74-gifts', { fullPage: true });

  // ── A live: the viewer's gift panel, the custom gift, the owner ending the broadcast ──
  await H.go(tom.page, '/go-live');
  await tom.page.fill('#liveTitle', 'Admin test live');
  await tom.page.click('[data-start-live]');
  await tom.page.waitForFunction(uid => location.hash === `#/live/${uid}`, tom.uid, { timeout: 20000 });
  await tom.page.evaluate(() => {
    window.__gfx = [];
    new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => {
      if (n.nodeType === 1 && n.dataset.giftFx) window.__gfx.push({ gift: n.dataset.giftFx, img: !!n.querySelector('img.gift-art') });
    }))).observe(document.body, { childList: true });
  });
  await H.go(rae.page, `/live/${tom.uid}`);
  await rae.page.waitForSelector('[data-live-gift]', { timeout: 15000 });
  await rae.page.click('[data-live-gift]');
  await rae.page.waitForSelector(`.gift-item[data-gift="${starId}"]`, { timeout: 10000 }).catch(() => {});
  const cat = await rae.page.$eval('.gift-item[data-gift="black_cat"] .g-cost', e => e.textContent.trim()).catch(() => null);
  ok(cat === '12', `the viewer's gift panel shows the new price (${cat})`);
  ok(!!(await rae.page.$(`.gift-item[data-gift="${starId}"] img.gift-img`)), 'and the custom gift with its picture');
  await shot(rae.page, '75-gift-panel-custom');
  await rae.page.click(`.gift-item[data-gift="${starId}"]`);
  await rae.page.click('[data-send-gift]');
  ok(!!(await until(async () => !(await rae.page.$('[data-send-gift]')), 10000)), 'the viewer sends the custom gift');
  const fx = await until(async () => (await tom.page.evaluate(() => window.__gfx)).find(f => f.gift === starId), 10000);
  ok(fx?.img, 'the host sees it play with its picture');
  ok(!!(await until(async () => (await H.adminGet(`wallets/${rae.uid}`))?.shadowCoins === 485, 8000)), 'it cost the viewer its 15 coins (the Worker read the custom price)');

  await enter(owner.page, 'live');
  await openRow(owner.page, tom.uid);
  await owner.page.waitForSelector('[data-live]', { timeout: 10000 });
  ok((await owner.page.textContent('[data-live]')).includes('Admin test live'), 'the owner sees the live in Livestreams');
  ok(!!(await until(async () => (await owner.page.textContent('[data-admin-section="live"]')).includes('Rae Regular'), 8000)), 'with its viewer');
  await shot(owner.page, '76-live-detail', { fullPage: true });
  await owner.page.click('[data-action="end-live"]');
  await fill(owner.page, { reason: 'End-to-end test of ending a live' });
  ok(await owner.page.$eval('.scrim.open .sheet-admin [data-submit]', b => b.disabled), 'ending a broadcast waits for the host\'s @name');
  await fill(owner.page, {}, '@tom');
  ok((await submit(owner.page)).closed, 'the owner ends the broadcast');
  ok(!!(await until(() => tom.page.$('[data-ended-by-admin]'), 10000)), 'the host sees the live was ended by the LEGENDS team');
  // The host is offered their replay, as after any live: closing keeps it private.
  if (await until(() => tom.page.$('.scrim.open'), 4000)) await closeSheet(tom.page);
  ok(!!(await until(() => rae.page.$('.room-ended'), 10000)), 'and so does the viewer');
  const room = await H.adminGet(`liveRooms/${tom.uid}`);
  ok(room?.status === 'ended' && room.endedBy === 'admin', 'the room is ended on the server');

  // ── Coins: promotional coins with a reason ──
  await enter(owner.page, 'wallets');
  await owner.page.fill('[data-search]', 'tom');
  await openRow(owner.page, tom.uid);
  await owner.page.waitForSelector('[data-wallet]', { timeout: 10000 });
  await owner.page.click('[data-action="promo"]');
  await fill(owner.page, { type: 'promo', amount: 500, reason: 'Welcome bonus for the test' });
  ok(await owner.page.$eval('.scrim.open .sheet-admin [data-submit]', b => b.disabled), 'coins wait for the amount typed again');
  await fill(owner.page, {}, '500');
  ok((await submit(owner.page)).closed, 'the owner gives 500 promotional coins');
  ok(!!(await until(async () => (await H.adminGet(`wallets/${tom.uid}`))?.shadowCoins === 500, 8000)), 'the Legend\'s wallet has them');
  ok(!!(await until(async () => (await owner.page.textContent('[data-wallet-balance]')).replace(/\D/g, '') === '500', 8000)), 'the wallet page shows the new balance');
  ok(!!(await until(async () => (await owner.page.textContent('[data-admin-section="wallets"]')).includes('Welcome bonus for the test'), 8000)), 'and the adjustment with its reason');
  await shot(owner.page, '77-wallet', { fullPage: true });

  // ── Moderation: suspend, the restricted screen, an appeal, approved ──
  await H.go(tom.page, '/live-feed');
  await enter(owner.page, 'users');
  await owner.page.fill('[data-search="users"]', 'tom');
  await openRow(owner.page, tom.uid);
  await owner.page.waitForSelector('[data-action="suspend"]', { timeout: 10000 });
  await owner.page.click('[data-action="suspend"]');
  await fill(owner.page, { days: 1, reason: 'Spam in comments (test)', message: 'Please read the community rules.' }, 'tom');
  ok((await submit(owner.page)).closed, 'the owner suspends the Legend for a day');
  ok(!!(await until(async () => (await owner.page.textContent('[data-user]')).includes('Suspended'), 8000)), 'the account shows as suspended');
  ok(!!(await until(() => tom.page.$('[data-restricted="account"]'), 12000)), 'the Legend is taken to the restricted screen at once');
  await tom.page.waitForSelector('[data-appeal-send], [data-appeal-status]', { timeout: 10000 });
  const why = await tom.page.textContent('[data-restricted]');
  ok(why.includes('Spam in comments (test)') && why.includes('Please read the community rules.') && /Until/.test(why), 'it shows the reason, the message and the end');
  await shot(tom.page, '78-restricted');
  ok((await sdkWrite(tom.page, 'add', 'videos', { creatorId: tom.uid, mediaType: 'text', caption: 'test', status: 'published', visibility: 'public' })) === 'permission-denied', 'the rules refuse their posts while suspended');
  await H.go(tom.page, '/home');
  ok(!!(await until(() => tom.page.$('[data-restricted]'), 5000)), 'and the app keeps them on the restricted screen');
  await tom.page.fill('[data-restricted] textarea', 'I am sorry, it was a test account mistake.');
  await tom.page.click('[data-appeal-send]');
  ok(!!(await until(() => tom.page.$('[data-appeal-status="open"]'), 8000)), 'the Legend appeals');
  await enter(owner.page, 'moderation');
  await owner.page.click('[data-tab="appeals"]');
  const appealId = `${tom.uid}_${(await H.adminGet(`users/${tom.uid}`)).moderation.caseId}`;
  await owner.page.waitForSelector(`[data-action="appeal-approve-${appealId}"]`, { timeout: 10000 });
  await shot(owner.page, '79-appeals', { fullPage: true });
  await owner.page.click(`[data-action="appeal-approve-${appealId}"]`);
  await fill(owner.page, { response: 'Approved. Welcome back.' });
  ok((await submit(owner.page)).closed, 'the owner approves the appeal');
  ok(!!(await until(async () => (await tom.page.evaluate(() => location.hash)).startsWith('#/home'), 12000)), 'the Legend is taken back home');
  ok((await sdkWrite(tom.page, 'add', 'videos', { creatorId: tom.uid, mediaType: 'text', caption: 'back again', title: 'back again', status: 'published', visibility: 'public', tags: [], mentions: [] })) !== 'permission-denied', 'and can post again');

  // ── Roles: the owner makes a moderator ──
  await enter(owner.page, 'users');
  await owner.page.fill('[data-search="users"]', 'mia');
  await openRow(owner.page, mia.uid);
  await owner.page.click('[data-action="role"]');
  await fill(owner.page, { role: 'moderator', reason: 'New moderator' }, '@mia');
  ok((await submit(owner.page)).closed, 'the owner makes Mia a moderator');
  ok((await H.adminGet(`adminRoles/${mia.uid}`))?.role === 'moderator', 'the role is saved server-side');
  await mia.page.reload();
  await H.go(mia.page, '/live-feed');
  ok(!!(await until(() => mia.page.$('[data-admin-button]'), 10000)), 'the moderator gets an Admin button');
  await enter(mia.page, 'overview');
  const nav = await mia.page.$$eval('[data-admin-nav]', b => b.map(x => x.dataset.adminNav));
  ok(nav.includes('moderation') && nav.includes('users') && !nav.includes('wallets') && !nav.includes('settings') && !nav.includes('gifts') && !nav.includes('audit'), `the moderator sees only moderation tools (${nav.join(', ')})`);
  r = await api(mia.page, 'wallets/adjust', { uid: tom.uid, type: 'promo', amount: 100, reason: 'not allowed', confirm: '100' });
  ok(r.status === 403, `the Worker refuses the moderator wallets (${r.status} ${r.body.error})`);
  r = await api(mia.page, 'roles/set', { uid: mia.uid, role: 'owner', confirm: 'mia' });
  ok(r.status === 403 || r.status === 400, `and a role change, even their own (${r.status} ${r.body.error})`);
  r = await api(mia.page, 'roles/set', { uid: rae.uid, role: 'moderator', confirm: 'rae' });
  ok(r.status === 403, 'only the owner assigns roles');
  r = await api(mia.page, 'users/warn', { uid: rae.uid, reason: 'Moderator warning test', message: 'Please be kind.' });
  ok(r.status === 200, 'the moderator can warn a Legend');
  // The owner's account, seen by the moderator: no actions, and the Worker refuses them anyway.
  await enter(mia.page, 'users');
  await mia.page.fill('[data-search="users"]', 'olive');
  await openRow(mia.page, owner.uid);
  await mia.page.waitForSelector('[data-owner-protected]', { timeout: 10000 });
  ok(!(await mia.page.$('.adm-hero-user [data-action="warn"], .adm-hero-user [data-action="suspend"], .adm-hero-user [data-action="ban"], .adm-hero-user [data-action="live-restrict"]')), "the owner's account shows the moderator no warn, suspend, ban or live buttons");
  ok((await mia.page.textContent('[data-owner-protected]')).includes('permanent owner'), 'and says it is the permanent owner account');
  await shot(mia.page, '79-owner-protected');
  r = await api(mia.page, 'users/suspend', { uid: owner.uid, days: 1, reason: 'testing the owner', confirm: 'olive' });
  ok(r.status === 403 && r.body.error === 'target_is_owner', `the Worker refuses to suspend the owner (${r.status} ${r.body.error})`);
  r = await api(mia.page, 'users/ban', { uid: owner.uid, reason: 'testing the owner', confirm: 'olive' });
  ok(r.status === 403 && r.body.error === 'target_is_owner', 'or ban them');
  ok(!(await H.adminGet(`users/${owner.uid}`)).moderation, "and the owner's account is untouched");
  await enter(owner.page, 'settings');
  await owner.page.click('[data-tab="roles"]');
  await owner.page.waitForSelector(`#roles tr[data-row="${owner.uid}"], [data-panel="roles"] tr[data-row="${owner.uid}"], tr[data-row="${owner.uid}"]`, { timeout: 10000 });
  ok((await owner.page.textContent(`tr[data-row="${owner.uid}"]`)).includes('Permanent owner'), 'the admins list shows the owner as the permanent owner');
  ok((await owner.page.textContent(`tr[data-row="${mia.uid}"]`)).includes('Moderator'), 'next to the moderator the owner appointed');
  await owner.page.click('[data-tab="features"]'); // back to the first tab, where the next section starts
  await mia.page.setViewportSize({ width: 390, height: 844 });
  await mia.page.click('[data-admin-menu]');
  ok(await until(() => mia.page.$eval('.adm', e => e.classList.contains('nav-open')), 3000), 'on a phone the menu opens as a drawer');
  await wait(450); // the slide-in
  const drawer = await mia.page.$eval('.adm-side', e => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right)]; });
  ok(drawer[0] === 0 && drawer[1] > 200, `the drawer is fully on screen (${drawer})`);
  await shot(mia.page, '80-moderator-drawer');
  await mia.page.click('[data-admin-nav="moderation"]');
  await mia.page.waitForSelector('[data-admin-section="moderation"]', { timeout: 10000 });
  ok(!(await mia.page.$eval('.adm', e => e.classList.contains('nav-open'))), 'and closes when a section is picked');

  // ── Settings: going live paused, maintenance mode ──
  const setFeature = async (name, on) => {
    await enter(owner.page, 'settings');
    await owner.page.$eval(`[data-feature="${name}"]`, (e, on) => { e.checked = on; e.dispatchEvent(new Event('change', { bubbles: true })); }, on);
    await owner.page.click('[data-action="save-features"]');
    await fill(owner.page, {}, 'SAVE');
    return (await submit(owner.page)).closed;
  };
  // Live video through Cloudflare: off, then tried on one Legend's lives, then off again
  const was = owner.page.viewportSize(); await owner.page.setViewportSize({ width: 390, height: 844 });
  const videoTab = async () => { await enter(owner.page, 'settings'); await owner.page.click('[data-tab="app"]'); await owner.page.waitForSelector('[data-setting="videoMode"]', { timeout: 10000 }); };
  const saveVideo = async () => { await owner.page.click('[data-action="save-video"]'); await fill(owner.page, {}, 'SAVE'); return (await submit(owner.page)).closed; };
  const videoDoc = () => H.adminGet('siteSettings/liveVideo');
  await videoTab();
  ok((await owner.page.inputValue('[data-setting="videoMode"]')) === 'off' && !(await owner.page.isVisible('[data-setting="videoHosts"]')) && !!(await owner.page.$('[data-video-keys="missing"]')), 'live video through Cloudflare is off, and says that its keys are missing');
  await owner.page.selectOption('[data-setting="videoMode"]', 'test');
  const raeName = (await H.adminGet(`users/${rae.uid}`)).username;
  await owner.page.fill('[data-setting="videoHosts"]', `@${raeName}`);
  await owner.page.locator('[data-setting="videoHosts"]').scrollIntoViewIfNeeded(); await shot(owner.page, '85-live-video');
  ok(await saveVideo() && (await videoDoc())?.mode === 'test' && (await videoDoc()).hosts.join() === rae.uid, 'the owner tries it on one Legend\'s lives');
  await videoTab();
  ok((await owner.page.inputValue('[data-setting="videoHosts"]')) === `@${raeName}` && await owner.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'it shows there next time, and fits a phone');
  await owner.page.selectOption('[data-setting="videoMode"]', 'off');
  ok(await saveVideo() && (await videoDoc()).mode === 'off', 'and switches it off again');
  await owner.page.setViewportSize(was);
  await owner.page.click('[data-tab="features"]');
  ok(await setFeature('live', false), 'the owner pauses going live');
  await H.go(rae.page, '/go-live');
  await rae.page.waitForSelector('[data-start-live]', { timeout: 10000 });
  await wait(800);
  await rae.page.click('[data-start-live]');
  ok(!!(await until(async () => (await rae.page.$$eval('.toast', t => t.map(x => x.textContent).join(' '))).includes('paused by the LEGENDS team'), 6000)), 'a Legend is told going live is paused');
  ok((await sdkWrite(rae.page, 'set', `liveRooms/${rae.uid}`, { hostId: rae.uid, status: 'live', isLive: true, engine: 'livekit', title: 'x' })) === 'permission-denied', 'and the rules refuse the live');
  ok(await setFeature('live', true), 'the owner turns going live back on');
  ok(await setFeature('maintenance', true), 'the owner turns on maintenance mode');
  ok(!!(await until(() => rae.page.$('[data-maintenance]'), 10000)), 'Legends see the maintenance screen');
  await shot(rae.page, '81-maintenance');
  await H.go(owner.page, '/live-feed');
  await wait(600);
  ok(!(await owner.page.$('[data-maintenance]')), 'admins keep using the app');
  ok(await setFeature('maintenance', false), 'maintenance mode off');
  ok(!!(await until(async () => !(await rae.page.$('[data-maintenance]')) && (await rae.page.evaluate(() => location.hash)).startsWith('#/home'), 10000)), 'Legends are back');

  // ── An announcement and a targeted notification ──
  await enter(owner.page, 'notifications');
  await owner.page.click('[data-action="ann-new"]');
  await fill(owner.page, { title: 'Welcome to the new LEGENDS', body: 'The Control Center is live.', level: 'success', link: '#/live-feed' });
  ok((await submit(owner.page)).closed, 'the owner posts an announcement');
  await rae.page.reload();
  await H.go(rae.page, '/live-feed');
  ok(!!(await until(() => rae.page.$('[data-announcements] .ann-success'), 10000)), 'a Legend sees the announcement banner');
  ok((await rae.page.textContent('[data-announcements]')).includes('Welcome to the new LEGENDS'), 'with its title');
  await shot(rae.page, '82-announcement');
  await rae.page.click('[data-announcements] .ann-x');
  await rae.page.reload();
  await H.go(rae.page, '/live-feed');
  await wait(2500);
  ok(!(await rae.page.$('[data-announcements] [data-announcement]')), 'a dismissed announcement stays dismissed');
  await owner.page.click('[data-tab="send"]').catch(() => {});
  await owner.page.click('[data-action="notify-open"]');
  await fill(owner.page, { audience: 'users', to: '@rae', title: 'Your account review', body: 'Thanks for reporting.' });
  ok((await submit(owner.page)).closed, 'the owner sends Rae a notification');
  await H.go(rae.page, '/notifications');
  ok(!!(await until(async () => (await rae.page.textContent('.view')).includes('Your account review'), 10000)), 'it reaches her notifications from LEGENDS');
  ok(!!(await rae.page.$('.n-type.team')), 'marked as a LEGENDS team notice');
  ok((await rae.page.textContent('.view')).includes('Moderator warning test') || (await rae.page.textContent('.view')).includes('Please be kind.'), 'with the moderator\'s warning');

  // ── The audit log ──
  await enter(owner.page, 'audit');
  await wait(800);
  const auditText = await owner.page.textContent('[data-admin-section="audit"]');
  const audits = (await H.adminList('adminAudit')).map(a => a.action);
  const want = ['gift_update', 'gift_create', 'gift_asset_upload', 'live_end', 'wallet_promo', 'user_suspend', 'appeal_approved', 'role_grant', 'settings_features', 'announcement_create', 'notify_send', 'user_warn', 'session_start'];
  const missing = want.filter(a => !audits.includes(a));
  ok(!missing.length, `every action is in the audit log${missing.length ? ` (missing: ${missing.join(', ')})` : ''}`);
  ok(/suspend/i.test(auditText) && /coin|wallet/i.test(auditText), 'and on the audit screen');
  await shot(owner.page, '83-audit', { fullPage: true });

  // ── Two-factor sign-in ──
  await enter(owner.page, 'security');
  await owner.page.click('[data-action="2fa-setup"]');
  await owner.page.waitForSelector('[data-totp-secret]', { timeout: 10000 });
  const secret = await owner.page.$eval('[data-totp-secret]', e => e.dataset.totpSecret);
  const step0 = Math.floor(Date.now() / 30000);
  await owner.page.fill('[data-admin-enrol] .adm-code', totp(secret, step0));
  await owner.page.click('[data-enrol-verify]');
  ok(!!(await until(() => owner.page.$('[data-recovery-codes] code'), 10000)), 'the owner turns on two-factor sign-in and gets recovery codes');
  ok((await H.adminGet(`adminSecurity/${owner.uid}`))?.totpEnabled === true, 'it is on server-side');
  await owner.page.click('[data-admin-enrol] .btn-primary');
  await wait(500);
  await closeSheet(owner.page);
  await owner.page.click('[data-admin-signout]');
  await owner.page.waitForFunction(() => !sessionStorage.getItem('legends.adminSession'), null, { timeout: 10000 }).catch(() => {});
  await H.go(owner.page, '/admin/overview');
  await owner.page.waitForSelector('[data-admin-enter]', { timeout: 15000 });
  await owner.page.click('[data-admin-enter]');
  ok(!!(await until(async () => (await owner.page.textContent('[data-signin-error]')).length > 0, 8000)), 'signing in again asks for a code');
  ok(!(await owner.page.$('[data-admin-section]')), 'and nothing opens without it');
  await owner.page.fill('[data-admin-gate] .adm-code', totp(secret, step0 + 1));
  await owner.page.click('[data-admin-enter]');
  ok(!!(await until(() => owner.page.$('[data-admin-section="overview"]'), 15000)), 'with the authenticator code the owner is in');

  // ── Clear the battle history (the owner, before launch) ──
  for (const b of await H.adminList('battles')) await H.adminDelete(`battles/${b._id || b.id}`);
  for (const l of await H.adminList('liveRooms')) await H.adminPatch(`liveRooms/${l._id || l.id || l.hostId}`, { battleId: null, battleLobby: null });
  await H.adminSet('battles/old1', { kind: 'duel', a: OWNER_UID, b: 'rival', participants: [OWNER_UID, 'rival'], aName: 'Owner', bName: 'Rival', scoreA: 0, scoreB: 58, winner: 'rival', status: 'ended', durationSec: 60, startsAt: Date.now() - 400e3, endsAt: Date.now() - 300e3, createdAt: new Date() });
  await H.adminSet(`battleStats/${OWNER_UID}`, { wins: 0, losses: 1, draws: 0, total: 1, streak: 0, best: 0 });
  await H.go(owner.page, '/legend'); await owner.page.click('[data-tab="battles"]').catch(() => owner.page.click('text=Battles'));
  ok(!!(await until(() => owner.page.$('[data-battle="old1"]'), 10000)), 'before: the Legend File lists the battle');
  await H.go(owner.page, '/admin/battles');
  ok(!!(await until(() => owner.page.$('[data-reset-count="1-1"]'), 10000)), 'Battles: the owner sees what clearing would delete');
  await owner.page.click('[data-reset-battles]'); await owner.page.waitForSelector('#adm-f-confirm');
  ok(await owner.page.$eval('[data-submit]', b => b.disabled), 'the button stays off until CLEAR is typed');
  await wait(500); await shot(owner.page, '84-battles-reset');
  await owner.page.fill('#adm-f-confirm', 'CLEAR'); await owner.page.click('[data-submit]');
  ok(!!(await until(() => owner.page.$('[data-reset-count="0-0"]'), 10000)) && await owner.page.$eval('[data-reset-battles]', b => b.disabled), 'the history is cleared and there is nothing left to clear');
  await H.go(owner.page, '/legend'); await owner.page.click('[data-tab="battles"]').catch(() => owner.page.click('text=Battles'));
  ok(!!(await until(() => owner.page.evaluate(() => /No battles yet/.test(document.body.innerText)), 10000)) && !(await owner.page.$('[data-battle]')), 'after: the Legend File starts fresh');

  // ── Layouts: phone, tablet, desktop ──
  const sizes = [['phone', 390, 844], ['tablet', 820, 1180], ['desktop', 1366, 900]];
  let wide = true;
  for (const [label, w, hgt] of sizes) {
    await owner.page.setViewportSize({ width: w, height: hgt });
    for (const s of ['overview', 'users', 'wallets', 'revenue', 'gifts', 'live', 'battles', 'moderation', 'notifications', 'analytics', 'settings', 'audit', 'security']) {
      await H.go(owner.page, `/admin/${s}`);
      await owner.page.waitForSelector(`[data-admin-section="${s}"]`, { timeout: 15000 });
      await owner.page.waitForFunction(() => !document.querySelector('[data-admin-section] .adm-loading'), null, { timeout: 15000 }).catch(() => {});
      await wait(250);
      if (!(await noSideScroll(owner.page))) { wide = false; console.log(`   sideways scroll: ${label} ${s}`); }
      if (await owner.page.$('[data-admin-error]')) { wide = false; console.log(`   error: ${label} ${s}: ${await owner.page.textContent('[data-admin-error]')}`); }
    }
    const side = await owner.page.$eval('.adm-side', e => getComputedStyle(e).position);
    console.log(`   ${label}: side nav ${side}`);
    await H.go(owner.page, '/admin/overview');
    await owner.page.waitForSelector('[data-admin-section="overview"] [data-stat="registered"]', { timeout: 15000 });
    await shot(owner.page, `84-overview-${label}`, { fullPage: true });
  }
  ok(wide, 'every section fits phones, tablets and desktops (no sideways scrolling, no errors)');
  const pageErrors = [owner, tom, rae, mia].flatMap(x => x.page.errors.filter(e => !/Failed to load resource|403|401|net::ERR|WebSocket|livekit|ICE|webrtc/i.test(e)));
  ok(!pageErrors.length, `no script errors in the four browsers${pageErrors.length ? `: ${pageErrors.slice(0, 3).join(' | ')}` : ''}`);

  await browser.close();
  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

/**
 * e2e-classic-live.cjs — classic lives in real browsers: live.html and live-room.html, unchanged,
 * against the real rules (database-wave.rules.json, firestore-wave.rules) in the emulators.
 *
 * The classic pages have no emulator mode, so each browser gets the Firebase SDK through a thin
 * test-only wrapper that connects it to the emulators and reports every Realtime Database call the
 * rules refuse. Cameras are Chromium's fake devices; the video really goes from browser to browser.
 *
 *  1. live.html: the host goes live, viewers get the video, likes, layouts, a guest box
 *     (ask, accept, the guest's video for everyone, camera and mic, remove, decline, leave), the end
 *  2. another user who tries to interfere with the live changes nothing
 *  3. live-room.html: host, viewer, chat, a viewer whose phone dies, the end
 *  4. the host's browser disappears: the live is marked ended for the viewers
 *  5. nothing the pages do was refused by the rules
 * live.html has the code for asking for a box but no button for it (#btnRequestBox), so the test
 * adds that button to its own copy of the page.
 * Run: TOOLS_DIR=… node legends/tests/e2e-classic-live.cjs   (emulators and the static server must be running)
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { launch, newUser, adminSet, adminGet, resetEmulators, APP_URL } = require('./harness.cjs');

const ROOT = path.resolve(__dirname, '../..');
const FIREBASE_DIR = process.env.FIREBASE_DIR || path.join(process.env.TOOLS_DIR || '', 'node_modules/firebase');
const CDN = 'https://www.gstatic.com/firebasejs/12.18.0';
const CONFIG = vm.runInNewContext(`(${fs.readFileSync(path.join(ROOT, 'live.js'), 'utf8').match(/const _CFG\s*=\s*(\{[\s\S]*?\});/)[1]})`);
const RTDB = 'http://127.0.0.1:9000', NS = new URL(CONFIG.databaseURL).hostname.split('.')[0];

let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (c) passes++; else fails++; return !!c; };
const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const t0 = Date.now(); for (;;) { try { const v = await fn(); if (v) return v; } catch {} if (Date.now() - t0 > ms) return null; await wait(150); } };
/** The live database as the server holds it (rules bypassed). */
const db = p => fetch(`${RTDB}/${p}.json?ns=${NS}`, { headers: { Authorization: 'Bearer owner' } }).then(r => r.json());

// ── The SDK, connected to the emulators ─────────────────────────────────────
const wrap = (file, fn, connect, more = '') => `
import * as real from '${CDN}/${file}-real.js';
export * from '${CDN}/${file}-real.js';
const done = new WeakSet();
export function ${fn}(...a) { const x = real.${fn}(...a); if (!done.has(x)) { done.add(x); real.${connect}; } return x; }
${more}`;
const SDK = {
  'firebase-auth': wrap('firebase-auth', 'getAuth', `connectAuthEmulator(x, 'http://127.0.0.1:9099', { disableWarnings: true })`),
  'firebase-firestore': wrap('firebase-firestore', 'getFirestore', `connectFirestoreEmulator(x, '127.0.0.1', 8080)`),
  'firebase-database': wrap('firebase-database', 'getDatabase', `connectDatabaseEmulator(x, '127.0.0.1', 9000)`, `
const at = q => { try { return decodeURIComponent(new URL(q.toString()).pathname); } catch { return '?'; } };
const note = (op, q) => e => { if (/permission/i.test((e && (e.code + ' ' + e.message)) || '')) console.warn('[refused] ' + op + ' ' + at(q)); };
const watch = (op, q, p) => { p.then(() => {}, note(op, q)); return p; };
export const get = q => watch('get', q, real.get(q));
export const set = (r, v) => watch('set', r, real.set(r, v));
export const update = (r, v) => watch('update', r, real.update(r, v));
export const remove = r => watch('remove', r, real.remove(r));
export const push = (r, ...v) => { const t = real.push(r, ...v); if (v.length) t.then(() => {}, note('push', r)); return t; };
export const onValue = (q, cb, cancel, opts) => {
  if (cancel && typeof cancel === 'object') { opts = cancel; cancel = undefined; }
  const refused = e => { note('onValue', q)(e); if (cancel) cancel(e); };
  return opts ? real.onValue(q, cb, refused, opts) : real.onValue(q, cb, refused);
};
export const onDisconnect = r => { const d = real.onDisconnect(r); return Object.fromEntries(['cancel', 'remove', 'set', 'update'].map(k => [k, (...a) => watch('onDisconnect.' + k, r, d[k](...a))])); };
`),
};

/** Runs in the page before its own scripts: the button live.js looks for (_viewerRequestBox). */
const addBoxButton = () => new MutationObserver((_, seen) => {
  const bar = document.querySelector('.live-viewer-actions');
  if (!bar || document.getElementById('btnRequestBox')) return;
  seen.disconnect();
  bar.insertAdjacentHTML('beforeend', '<button id="btnRequestBox"><span id="btnRequestBoxLabel">Request a Box</span></button>');
}).observe(document, { childList: true, subtree: true });

/**
 * A person in their own browser, signed in under the app name the classic live pages read (Firebase's
 * default one). The site's sign-in pages keep the session under 'shadow-nexus-wave', which these pages
 * don't look at: live.html sends someone who signed in there to index.html.
 */
async function person(browser, name) {
  const u = await newUser(browser, { name });
  const refused = [];
  u.ctx.on('console', m => { const t = m.text(); if (t.startsWith('[refused]')) refused.push(t.slice(10)); if (process.env.VERBOSE && /permission|denied|refused/i.test(t)) console.log(`   [${name}] ${t.slice(0, 220)}`); });
  u.page.on('dialog', d => d.accept());
  await u.ctx.route(url => !/^(127\.0\.0\.1|localhost|www\.gstatic\.com)$/.test(url.hostname), r => r.abort());
  for (const [file, body] of Object.entries(SDK)) {
    await u.ctx.route(`${CDN}/${file}.js`, r => r.fulfill({ status: 200, contentType: 'application/javascript', body }));
    await u.ctx.route(`${CDN}/${file}-real.js`, r => r.fulfill({ status: 200, contentType: 'application/javascript', body: fs.readFileSync(path.join(FIREBASE_DIR, `${file}.js`)) }));
  }
  await u.ctx.addInitScript(addBoxButton);
  await u.page.goto(`${APP_URL}manifest.json`); // any small file of the site: the session is kept per address
  const uid = await u.page.evaluate(async ({ cdn, config, email }) => {
    const { initializeApp } = await import(`${cdn}/firebase-app.js`);
    const { getAuth, createUserWithEmailAndPassword } = await import(`${cdn}/firebase-auth.js`);
    return (await createUserWithEmailAndPassword(getAuth(initializeApp(config)), email, 'Legend123!')).user.uid;
  }, { cdn: CDN, config: CONFIG, email: `${name.toLowerCase()}@test.dev` });
  await adminSet(`users/${uid}`, { uid, displayName: name, displayNameLower: name.toLowerCase(), username: name.toLowerCase(), avatar: '', bio: '', role: 'member', followers: [], following: [], followerCount: 0, followingCount: 0, isLive: false, liveRoomId: null });
  return { ...u, name, uid, refused };
}
/**
 * Their phone dies: the tab is killed on the spot, so none of the page's own clean-up runs and it is
 * up to the server. (On a normal exit the page starts cleaning up by itself and gets only as far as
 * the browser lets it, which is a matter of luck.) The pages ask the server to do so right after they
 * sign a viewer in; the wait gives them that moment.
 */
async function vanish(p) {
  await wait(1000);
  const cdp = await p.ctx.newCDPSession(p.page), dead = new Promise(r => p.page.once('crash', r));
  cdp.send('Page.crash').catch(() => {});
  await dead;
  p.page = await p.ctx.newPage();
}

// ── What a person sees ──────────────────────────────────────────────────────
/** A <video> that is really running: it has a picture and new frames keep arriving. Asked again and
 *  again with evaluate(): waitForFunction() takes the promise of an async condition for a yes. */
const playing = async (p, sel, ms = 20000) => {
  for (const t = Date.now(); Date.now() - t < ms; await wait(300)) {
    if (await p.page.evaluate(async s => {
      const v = document.querySelector(s);
      if (!v || !v.videoWidth || v.paused) return false;
      const n = () => v.getVideoPlaybackQuality().totalVideoFrames, a = n();
      await new Promise(r => setTimeout(r, 500));
      return n() > a + 2;
    }, sel).catch(() => false)) return true;
  }
  return false;
};
const shows = (p, sel, text, ms = 15000) => p.page.waitForFunction(({ s, t }) => {
  const e = document.querySelector(s); return !!e && (t === undefined || e.textContent.includes(t));
}, { s: sel, t: text }, { timeout: ms }).then(() => true, () => false);
const text = (p, sel) => p.page.evaluate(s => document.querySelector(s)?.textContent.trim().replace(/\s+/g, ' ') ?? null, sel).catch(() => null);
const gone = (p, sel, ms = 15000) => p.page.waitForFunction(s => !document.querySelector(s), sel, { timeout: ms }).then(() => true, () => false);
const visible = (p, sel, ms = 15000) => p.page.locator(sel).first().waitFor({ state: 'visible', timeout: ms }).then(() => true, () => false);
const hidden = (p, sel, ms = 15000) => p.page.locator(sel).first().waitFor({ state: 'hidden', timeout: ms }).then(() => true, () => false);
// A tap on the element itself: the live's bars slide in and out, which has nothing to do with these tests.
const tap = (p, sel) => p.page.locator(sel).first().evaluate(e => e.click());

async function goLive(host, title) {
  await host.page.goto(`${APP_URL}live.html`);
  await host.page.waitForFunction(() => { const b = document.getElementById('btnGoLive'), v = document.getElementById('setupPreview'); return b && !b.disabled && v && v.videoWidth > 0; }, null, { timeout: 20000 });
  await host.page.fill('#setupTitleInput', title);
  await tap(host, '#btnGoLive');
  // The page stores the room id with the host's profile once everything is up.
  const room = await until(async () => { const id = (await adminGet(`users/${host.uid}`))?.liveRoomId; return id && id !== host.lastRoom && (await db(`liveRooms/${id}`))?.status === 'live' ? id : null; }, 20000);
  host.lastRoom = room;
  return room;
}

(async () => {
  await resetEmulators();
  const browser = await launch();
  const [host, guest, viewer, late] = await Promise.all(['Hana', 'Gus', 'Vera', 'Lena'].map(n => person(browser, n)));

  console.log('\n── 1. live.html ──');
  const room = await goLive(host, 'Classic night');
  ok(room?.startsWith(`${host.uid}_`), 'the host goes live; the room id starts with the host\'s uid');
  if (!room) throw new Error('the host could not go live');
  ok(await shows(host, '#liveStage') && await playing(host, '#liveVideo'), 'the host sees themselves live');

  // One viewer comes from a live card (?room=<host uid>), the other from a shared link (#watch=<room id>).
  await Promise.all([guest.page.goto(`${APP_URL}live.html?room=${host.uid}`), viewer.page.goto(`${APP_URL}live.html#watch=${encodeURIComponent(room)}`)]);
  const [g1, v1] = await Promise.all([playing(guest, '#liveVideo'), playing(viewer, '#liveVideo')]);
  ok(g1, 'a viewer from a live card gets the host\'s video');
  ok(v1, 'a viewer from a shared link gets the host\'s video');
  ok((await Promise.all([host, guest, viewer].map(p => shows(p, '#liveViewerCount', '👁 2')))).every(Boolean), 'the host and both viewers see 2 viewers');

  await Promise.all([tap(guest, '#btnLike'), tap(viewer, '#btnLike')]);
  const likes = await until(() => db(`liveRooms/${room}/likes`), 5000);
  ok(likes >= 1 && likes <= 2 && await shows(host, '#liveLikeCount', `❤️ ${await db(`liveRooms/${room}/likes`)}`), `two likes at the same moment arrive at the host (${likes})`);
  await tap(host, '.layout-option-btn[data-layout="grid"]'); await tap(host, '.layout-size-btn[data-size="md"]');
  ok((await Promise.all([guest, viewer].map(p => visible(p, '#guestGrid', 1).then(() => shows(p, '#guestGrid[data-layout="grid"].box-md'))))).every(Boolean), 'the host\'s layout reaches the viewers');

  // A guest box.
  const cell = `[data-uid="${guest.uid}"]`;
  await tap(guest, '#btnRequestBox');
  ok(await shows(host, `.guest-request-card${cell}`, 'Gus'), 'a viewer asks for a box: the host sees the request');
  await tap(host, `.guest-request-card${cell} .guest-req-accept`);
  const [hv, vv, gv] = await Promise.all([playing(host, `.guest-cell${cell} video`), playing(viewer, `.vgc-cell${cell} video`), playing(guest, `.vgc-cell${cell} video`)]);
  ok(hv, 'accepted: the host sees the guest\'s video');
  ok(vv, 'the other viewer sees the guest\'s video too');
  ok(gv && await visible(guest, '#btnLeaveBox'), 'the guest sees themselves in the box, with the guest controls');
  ok(await playing(viewer, '.vgc-cell.host-cell video'), 'the viewer still sees the host in their box');
  ok((await until(async () => { const r = await db(`guestRequests/${room}/${guest.uid}/status`); return r === 'accepted' && r; }, 4000)) === 'accepted', 'the request is marked accepted');

  await tap(guest, '#btnGuestCam');
  ok(await shows(host, `.guest-cell${cell} .vgc-cam-off--visible`) && await shows(viewer, `.vgc-cell${cell} .vgc-cam-off--visible`), 'the guest\'s camera off shows at the host and the viewer');
  await tap(guest, '#btnGuestCam'); await tap(guest, '#btnGuestMic');
  ok(await gone(viewer, `.vgc-cell${cell} .vgc-cam-off--visible`) && await shows(viewer, `.vgc-cell${cell} .vgc-icon-mic`, '🔇'), 'camera back on, mic off: the viewer sees both');
  await tap(host, '#btnToggleCam');
  ok(await shows(viewer, '.vgc-cell.host-cell .vgc-cam-off--visible'), 'the host\'s camera off shows at the viewer');
  await tap(host, '#btnToggleCam');
  ok(await gone(viewer, '.vgc-cell.host-cell .vgc-cam-off--visible'), 'and back on');

  // Someone who comes later, and is suddenly gone.
  await late.page.goto(`${APP_URL}live.html?room=${host.uid}`);
  const [l1, l2] = await Promise.all([playing(late, '#liveVideo'), playing(late, `.vgc-cell${cell} video`)]);
  ok(l1 && l2, 'a viewer who comes later gets the host\'s and the guest\'s video');
  ok(await shows(host, '#liveViewerCount', '👁 3'), 'the host sees 3 viewers');
  await vanish(late);
  ok(await shows(host, '#liveViewerCount', '👁 2'), `their phone dies: 2 viewers again (${await text(host, '#liveViewerCount')})`);

  // Remove, decline, ask again, leave.
  await tap(host, `.guest-cell${cell} .guest-cell-remove`); await tap(host, '.snx-confirm-ok');
  ok(await visible(guest, '#btnRequestBox') && await hidden(guest, '#btnLeaveBox'), 'the host removes the guest: the guest is a viewer again');
  ok(await gone(host, `.guest-cell${cell}`) && await gone(viewer, `.vgc-cell${cell}`), 'and their box is gone everywhere');
  ok(await playing(guest, '#liveVideo'), 'they still get the host\'s video');
  await wait(3200); // the host clears the guest's call 3 s after removing them
  await tap(viewer, '#btnRequestBox');
  const vcard = `.guest-request-card[data-uid="${viewer.uid}"]`;
  ok(await shows(host, vcard, 'Vera'), 'the other viewer asks for a box');
  await wait(700); // a person reads the card first; the request reaches the host twice, over two databases
  await tap(host, `${vcard} .guest-req-decline`);
  ok(await shows(viewer, '#liveToast', 'Request declined'), 'declined: the viewer is told');
  ok(await until(async () => (await db(`guestRequests/${room}/${viewer.uid}/status`)) === 'declined', 4000), 'the request is marked declined');
  await tap(guest, '#btnRequestBox');
  ok(await shows(host, `.guest-request-card${cell}`, 'Gus'), 'the first one asks again');
  await wait(600);
  ok(await host.page.locator(vcard).count() === 0, 'the declined request does not come back');
  await tap(host, `.guest-request-card${cell} .guest-req-accept`);
  ok((await Promise.all([playing(host, `.guest-cell${cell} video`), playing(viewer, `.vgc-cell${cell} video`)])).every(Boolean), 'accepted again: everyone sees their video');
  ok(await until(async () => (await db(`guestRequests/${room}/${viewer.uid}`)) === null, 8000), 'the declined request is cleared');

  console.log('\n── 2. Someone tries to interfere ──');
  // From a page of the site that shows no live, with a real session: a page that does show the live
  // reacts to its own attempts before the server refuses them.
  await late.page.goto(`${APP_URL}manifest.json`);
  const tries = await late.page.evaluate(async ({ cdn, config, room, guest, viewer }) => {
    const { initializeApp } = await import(`${cdn}/firebase-app.js`), A = await import(`${cdn}/firebase-auth.js`), D = await import(`${cdn}/firebase-database.js`);
    const app = initializeApp(config), auth = A.getAuth(app), db = D.getDatabase(app);
    await auth.authStateReady();
    const me = auth.currentUser.uid, at = p => D.ref(db, p), out = {};
    const attempt = async (name, p) => { out[name] = await p.then(() => 'done', e => (/permission/i.test(`${e.code} ${e.message}`) ? 'refused' : String(e))); };
    await attempt('change the layout', D.update(at(`liveRooms/${room}`), { guestLayout: 'float' }));
    await attempt('make up likes', D.set(at(`liveRooms/${room}/likes`), 5000));
    await attempt('make up viewers', D.set(at(`liveRooms/${room}/viewers`), 5000));
    await attempt('get into a box uninvited', D.set(at(`liveGuests/${room}/${me}`), { uid: me, name: 'Me', camOn: true, micOn: true, joinedAt: 1, hb: 1 }));
    await attempt('throw the guest out', D.set(at(`guestSignaling/${room}/${guest}/removedByHost`), true));
    await attempt('take the guest\'s box away', D.remove(at(`liveGuests/${room}/${guest}`)));
    await attempt('hang up on a viewer', D.remove(at(`liveConnections/${room}/viewers/${viewer}`)));
    await attempt('end the live', D.update(at(`liveRooms/${room}`), { status: 'ended', isLive: false }));
    await attempt('delete the room', D.remove(at(`liveRooms/${room}`)));
    return out;
  }, { cdn: CDN, config: CONFIG, room, guest: guest.uid, viewer: viewer.uid });
  late.refused.length = 0; // those were meant to be refused
  for (const [what, r] of Object.entries(tries)) ok(r === 'refused', `another user cannot ${what}${r === 'refused' ? '' : ` (${r})`}`);
  await wait(1500);
  const overlays = await Promise.all([guest, viewer].map(p => p.page.locator('#liveEndedOverlay.visible').count()));
  ok(overlays.every(n => n === 0) && (await db(`liveRooms/${room}/status`)) === 'live', 'the live goes on');
  ok((await Promise.all([playing(viewer, '#liveVideo'), playing(viewer, `.vgc-cell${cell} video`), playing(host, `.guest-cell${cell} video`)])).every(Boolean), 'with everyone\'s video still running');

  // The guest leaves by themselves, then the host ends the live.
  await tap(guest, '#btnLeaveBox'); await tap(guest, '.snx-confirm-ok');
  ok(await visible(guest, '#btnRequestBox') && await hidden(guest, '#btnLeaveBox'), 'the guest leaves the box: they are a viewer again');
  ok(await gone(viewer, `.vgc-cell${cell}`), 'the box is gone for the viewer');
  const t0 = Date.now(), left = await gone(host, `.guest-cell${cell}`, 40000); // the host's page waits until the call itself has dropped
  ok(left, `and for the host (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  await wait(3200);
  await tap(host, '#btnEndLive');
  ok((await Promise.all([guest, viewer].map(p => shows(p, '#liveEndedOverlay.visible', 'ended')))).every(Boolean), 'the host ends the live: both viewers are told');
  const paths = ['liveConnections', 'guestSignaling', 'guestRequests', 'liveGuests', 'guestViewerSignaling'];
  const empty = await until(async () => { const v = await Promise.all(paths.map(k => db(`${k}/${room}`))); return v.every(x => x === null); }, 8000);
  ok(empty, 'the live\'s calls, requests and boxes are cleared');
  ok((await db(`liveRooms/${room}/status`)) === 'ended', 'the room is marked ended');

  console.log('\n── 3. live-room.html ──');
  await host.page.goto(`${APP_URL}live-room.html?host=1`);
  ok(await visible(host, '#lrRoom', 20000) && await playing(host, '#lrVid1'), 'the host opens their room and sees themselves');
  await viewer.page.goto(`${APP_URL}live-room.html?room=${host.uid}`);
  ok(await playing(viewer, '#lrVid1'), 'a viewer gets the host\'s video');
  ok(await shows(host, '#lrViewerCount', '1'), 'the host sees 1 viewer');
  await viewer.page.evaluate(() => { document.getElementById('lrChatInput').value = 'Hello from the crowd'; document.getElementById('lrChatSend').click(); });
  ok(await shows(host, '#lrChatMsgs', 'Hello from the crowd'), 'the viewer\'s chat message reaches the host');
  await vanish(viewer);
  ok(await shows(host, '#lrViewerCount', '0'), `the viewer's phone dies: 0 viewers (${await text(host, '#lrViewerCount')})`);
  await guest.page.goto(`${APP_URL}live-room.html?room=${host.uid}`);
  ok(await playing(guest, '#lrVid1'), 'another viewer gets the video');
  await tap(host, '#lrBtnEnd');
  // The page has two screens that say so: the ended screen, and the message for a live that is over.
  ok(await guest.page.waitForFunction(() => ['lrEnded', 'lrError'].some(id => { const e = document.getElementById(id); return e && getComputedStyle(e).display !== 'none' && /stream ended/i.test(e.innerText); }), null, { timeout: 15000 }).then(() => true, () => false), 'the host ends: the viewer is told');
  await vanish(guest); // while they are there, their page may sign in once more to wait for the host
  ok(await until(async () => (await db(`liveConnections/${host.uid}`)) === null && (await db(`livePresence/${host.uid}`)) === null, 8000), 'once they are gone too, nothing is left of the room\'s calls and presence');

  console.log('\n── 4. The host\'s browser disappears ──');
  const room2 = await goLive(host, 'Second night');
  ok(room2 && room2 !== room, 'the host goes live again (their previous live is cleaned up first)');
  await viewer.page.goto(`${APP_URL}live.html?room=${host.uid}`);
  ok(await playing(viewer, '#liveVideo'), 'a viewer watches');
  await host.ctx.close();
  ok(await shows(viewer, '#liveEndedOverlay.visible', 'ended', 25000), 'the host\'s browser is gone: the viewer sees that the live ended');
  const r2 = await until(async () => { const r = await db(`liveRooms/${room2}`); return r?.status === 'ended' && r; }, 5000);
  ok(r2 && r2.isLive === false && (await db(`liveGuests/${room2}`)) === null, 'the server marked it ended and cleared the boxes');

  console.log('\n── 5. The rules never stood in the way ──');
  for (const p of [host, guest, viewer, late]) ok(p.refused.length === 0, `${p.name}: nothing their page did was refused${p.refused.length ? ` — ${[...new Set(p.refused)].join(' · ').slice(0, 400)}` : ''}`);

  await browser.close();
  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); console.log(`FAIL stopped early: ${e.message}`); process.exit(1); });

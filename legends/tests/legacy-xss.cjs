/**
 * legacy-xss.cjs — the classic pages (sfl-home, wave-classic, sfl-player, sfl-profile,
 * sfl-notifications, snw-test-lab, live-hub) show other users' documents as text, never as HTML.
 *
 * They share the LEGENDS origin, so a script injected into one of them could act as anyone who
 * opens it. Each page runs in Chromium from a local static server with the Firebase SDK replaced
 * by a small in-page stand-in (no network: production is never contacted) that serves documents
 * written the way any signed-in user can write them: titles, names, pictures, counters, comments,
 * follower ids and notification links that hold HTML and javascript: payloads. A page passes
 * when no payload runs or becomes markup, no javascript: link is followed, and the payloads still
 * appear on screen as plain text (the cards themselves are kept).
 * Run: node legends/tests/legacy-xss.cjs   (needs Playwright with Chromium; XSS_ROOT=<dir> serves
 * another copy of the site, e.g. an older commit, to compare)
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.resolve(process.env.XSS_ROOT || path.join(__dirname, '../..'));
let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (c) passes++; else fails++; };

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webp': 'image/webp' };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = path.join(ROOT, p === '/' ? 'index.html' : p);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});

/* ── Payloads ───────────────────────────────────────────────────────────────── */
// In text: becomes an <img> with a handler if it is parsed as HTML.
const T = label => `<img src=x onerror="__xss('${label}')">`;
// In an attribute: closes the attribute and adds a handler if the quote isn't escaped.
const A = label => `x" onerror="__xss('${label}')" data-x="`;
const NOW = Date.now();

const victim = 'victimUid001';
const docs = {
  // The signed-in Legend's own profile (sidebar picture).
  [`users/${victim}`]: { uid: victim, displayName: 'Victim', username: 'victim', avatar: A('own-avatar'), following: ['attackerUid01'], followers: [] },
  // Someone's profile with a follower list that holds a crafted id and a crafted follower.
  'users/attackerUid01': { uid: 'attackerUid01', displayName: T('profile-name'), username: 'attacker', avatar: '',
    followers: ['evilFollower01', 'evilFollower02', `x" onclick="__xss('follower-uid')" data-x="`], following: [] },
  'users/evilFollower01': { uid: 'evilFollower01', displayName: T('follower-name'), username: T('follower-handle'), avatar: '' },
  // (a picture that fails to load makes the page swap the whole row for a placeholder, so it gets its own follower)
  'users/evilFollower02': { uid: 'evilFollower02', displayName: 'Follower two', username: 'two', avatar: A('follower-avatar') },
  // Videos (kind 'post': the rules only check creatorId on create).
  'videos/vid1': { kind: 'post', creatorId: 'attackerUid01', status: 'published', visibility: 'public', mediaType: 'video', category: T('category'),
    title: T('title'), creatorName: T('creator-name'), thumbnailUrl: A('thumb'), creatorAvatar: A('creator-avatar'),
    views: T('views'), likes: T('likes'), duration: T('duration'), createdAt: NOW - 3600e3 },
  'videos/vid2': { kind: 'post', creatorId: 'attackerUid01', status: 'published', visibility: 'public', mediaType: 'video', category: T('category'),
    title: T('related-title'), creatorName: T('related-creator'), thumbnailUrl: A('related-thumb'), views: T('related-views'), createdAt: NOW - 7200e3 },
  'videos/vid1/comments/c1': { authorId: 'attackerUid01', authorName: T('comment-author'), authorAvatar: A('comment-avatar'), text: T('comment-text'), createdAt: NOW - 60e3 },
  // A live room: the host writes most fields, and anyone signed in may set viewers on a classic room.
  'liveRooms/attackerUid01': { hostId: 'attackerUid01', status: 'live', engine: 'legacy', hostName: T('host-name'), title: T('room-title'),
    category: T('room-category'), hostAvatar: A('host-avatar'), viewers: T('room-viewers'), viewerCount: T('room-viewercount'), createdAt: NOW - 60e3 },
  // Notifications: the sender writes everything but fromUid.
  [`notifications/${victim}/items/n1`]: { type: 'follow', fromUid: 'attackerUid01', fromName: 'Attacker', fromAvatar: A('notif-avatar'),
    fromProfile: `javascript:__xss('notif-link')`, message: `Attacker ${T('notif-message')}`, read: false, ts: NOW - 60e3 },
  [`notifications/${victim}/items/n2`]: { type: 'comment', fromUid: 'attackerUid01', fromName: T('notif-from'), videoId: 'vid1', read: false, ts: NOW - 120e3 },
  [`notifications/${victim}/items/n3`]: { type: 'other', fromUid: 'attackerUid01', text: T('notif-text'), read: true, ts: NOW - 180e3 },
  // A test post (any signed-in user may create one).
  'testPosts/p1': { authorId: 'attackerUid01', authorName: T('testpost-author'), authorEmoji: T('testpost-emoji'), text: T('testpost-text'), ts: NOW - 60e3 },
};

/* ── The Firebase stand-in, served in place of the 12.18.0 SDK modules ───────── */
const STUBS = {
  'firebase-app.js': `
    const apps = [];
    export function initializeApp(options, name = '[DEFAULT]') { const a = { name, options }; apps.push(a); return a; }
    export function getApps() { return apps.slice(); }
    export function getApp(name = '[DEFAULT]') { const a = apps.find(x => x.name === name); if (!a) throw new Error('No Firebase App ' + name); return a; }`,
  'firebase-auth.js': `
    const user = window.__FAKE.user;
    export function getAuth(app) { return { app, currentUser: user }; }
    export function onAuthStateChanged(auth, cb) { setTimeout(() => cb(user), 0); return () => {}; }
    export async function signOut() {}`,
  'firebase-firestore.js': `
    const F = window.__FAKE;
    const pathOf = (parent, segs) => [parent && parent.path, ...segs].filter(Boolean).join('/');
    let auto = 0;
    export function getFirestore(app) { return { app }; }
    export function collection(parent, ...segs) { const path = pathOf(parent, segs); return { type: 'collection', path, id: path.split('/').pop() }; }
    export function doc(parent, ...segs) {
      if (!segs.length && parent && parent.type === 'collection') segs = ['auto' + (++auto)];
      const path = pathOf(parent, segs); return { type: 'document', path, id: path.split('/').pop() };
    }
    export function query(ref, ...constraints) { return { type: 'query', path: ref.path, constraints }; }
    export const where = (...a) => ({ where: a }), orderBy = (...a) => ({ orderBy: a }), limit = n => ({ limit: n });
    function docSnap(path) {
      const d = F.docs[path], id = path.split('/').pop();
      return { id, ref: { type: 'document', path, id }, exists: () => d !== undefined, data: () => (d === undefined ? undefined : JSON.parse(JSON.stringify(d))), get: k => d && d[k] };
    }
    function querySnap(path) {
      const pre = path + '/';
      const list = Object.keys(F.docs).filter(p => p.startsWith(pre) && !p.slice(pre.length).includes('/')).map(docSnap);
      return { docs: list, empty: !list.length, size: list.length, forEach: fn => list.forEach(fn), docChanges: () => list.map(doc => ({ type: 'added', doc })) };
    }
    export async function getDoc(ref) { return docSnap(ref.path); }
    export async function getDocs(q) { return querySnap(q.path); }
    export function onSnapshot(ref, ...args) {
      const fns = args.filter(a => typeof a === 'function'), obs = args.find(a => a && typeof a.next === 'function');
      const next = fns[0] || (obs && obs.next.bind(obs));
      setTimeout(() => next && next(ref.type === 'document' ? docSnap(ref.path) : querySnap(ref.path)), 0);
      return () => {};
    }
    export async function setDoc(ref) { F.writes.push('set ' + ref.path); }
    export async function updateDoc(ref) { F.writes.push('update ' + ref.path); }
    export async function deleteDoc(ref) { F.writes.push('delete ' + ref.path); }
    export async function addDoc(col) { const ref = doc(col); F.writes.push('add ' + ref.path); return ref; }
    export function writeBatch() { const b = { set: () => b, update: () => b, delete: () => b, commit: async () => {} }; return b; }
    export const serverTimestamp = () => ({ serverTimestamp: true }), increment = n => ({ increment: n });
    export const arrayUnion = (...v) => ({ arrayUnion: v }), arrayRemove = (...v) => ({ arrayRemove: v });
    export class Timestamp {
      constructor(s, n) { this.seconds = s; this.nanoseconds = n; }
      toMillis() { return this.seconds * 1000 + this.nanoseconds / 1e6; } toDate() { return new Date(this.toMillis()); }
      static fromMillis(ms) { return new Timestamp(Math.floor(ms / 1000), (ms % 1000) * 1e6); } static now() { return Timestamp.fromMillis(Date.now()); }
      static fromDate(d) { return Timestamp.fromMillis(d.getTime()); }
    }`,
};

/* ── What each page must show, and how to get there ─────────────────────────── */
const PAGES = [
  { file: 'sfl-home.html', ready: '.sfl-video-card .sfl-video-title, .sfl-live-card',
    cards: { '.sfl-video-card': 2, '.sfl-live-card': 1 }, shown: ['title', 'creator-name', 'views', 'likes', 'host-name', 'room-title', 'room-category', 'room-viewers'] },
  { file: 'wave-classic.html', ready: '.sfl-video-card .sfl-video-title, .sfl-live-card',
    cards: { '.sfl-video-card': 2, '.sfl-live-card': 1 }, shown: ['title', 'creator-name', 'views', 'likes', 'host-name', 'room-title', 'room-category', 'room-viewercount'] },
  { file: 'sfl-player.html?v=vid1', ready: '.comment-item, .related-card',
    cards: { '.comment-item': 1, '.related-card': 1 }, shown: ['category', 'comment-author', 'comment-text', 'related-title', 'related-creator', 'related-views'] },
  { file: 'sfl-profile.html?uid=attackerUid01', ready: '.sfl-video-card',
    open: async page => { await page.click('#statFollowers'); await page.waitForSelector('.follow-person-row', { timeout: 8000 }); },
    cards: { '.sfl-video-card': 2, '.follow-person-row': 3 }, shown: ['title', 'views', 'follower-name', 'follower-handle'] },
  { file: 'sfl-notifications.html', ready: '.notif-item',
    cards: { '.notif-item': 3 }, shown: ['notif-message', 'notif-from', 'notif-text'] },
  { file: 'snw-test-lab.html', ready: '.tlab-post-item',
    cards: { '.tlab-post-item': 1 }, shown: ['testpost-author', 'testpost-emoji', 'testpost-text'] },
  { file: 'live-hub.html', ready: '.hub-room-card',
    cards: { '.hub-room-card': 1 }, shown: ['room-title', 'host-name', 'room-viewers'] },
];

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  console.log(`serving ${path.relative(process.cwd(), ROOT) || '.'} at ${base}`);
  const browser = await chromium.launch();
  for (const pg of PAGES) {
    const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 1800 } });
    await ctx.addInitScript(({ docs, victim }) => {
      window.__xssCalls = [];
      window.__xss = label => window.__xssCalls.push(label);
      window.__FAKE = { docs, writes: [], user: { uid: victim, isAnonymous: false, email: 'victim@test.dev', displayName: 'Victim', photoURL: '', emailVerified: true,
        getIdToken: async () => 'fake', providerData: [], metadata: {} } };
    }, { docs, victim });
    const outside = new Set();
    await ctx.route('**/*', route => {
      const u = new URL(route.request().url());
      if (u.origin === base) return route.continue();
      const m = u.href.match(/^https:\/\/www\.gstatic\.com\/firebasejs\/12\.18\.0\/(firebase-[a-z]+\.js)$/);
      if (m && STUBS[m[1]]) return route.fulfill({ status: 200, contentType: 'text/javascript', body: STUBS[m[1]] });
      outside.add(u.host);
      return route.abort();
    });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('dialog', d => d.dismiss().catch(() => {}));
    const name = pg.file.split('?')[0];
    try {
      await page.goto(`${base}/${pg.file}`, { waitUntil: 'load' });
      await page.waitForSelector(pg.ready, { timeout: 10000 });
      if (pg.open) await pg.open(page);
      await page.waitForTimeout(1500); // let pictures fail and any handler run
      const r = await page.evaluate(({ cards }) => {
        const handlers = [];
        for (const el of document.querySelectorAll('*')) for (const a of el.attributes)
          if (/^on/i.test(a.name) && a.value.includes('__xss')) handlers.push(`<${el.tagName.toLowerCase()} ${a.name}>`);
        const jsLinks = [...document.querySelectorAll('a[href]')].filter(a => /^\s*javascript:/i.test(a.getAttribute('href'))).length;
        const counts = Object.fromEntries(Object.keys(cards).map(s => [s, document.querySelectorAll(s).length]));
        return { handlers, jsLinks, counts, calls: window.__xssCalls.slice(), text: document.body.innerText };
      }, { cards: pg.cards });
      for (const [sel, n] of Object.entries(pg.cards)) ok(r.counts[sel] >= n, `${name}: ${sel} rendered (${r.counts[sel]}, expected ${n})`);
      ok(!r.calls.length, `${name}: no payload ran${r.calls.length ? ` (ran: ${[...new Set(r.calls)].join(', ')})` : ''}`);
      ok(!r.handlers.length, `${name}: no payload became markup${r.handlers.length ? ` (${r.handlers.length}: ${[...new Set(r.handlers)].join(' ')})` : ''}`);
      ok(!r.jsLinks, `${name}: no javascript: link (${r.jsLinks})`);
      const missing = pg.shown.filter(l => !r.text.includes(T(l)));
      ok(!missing.length, `${name}: the payloads show as plain text${missing.length ? ` (not shown: ${missing.join(', ')})` : ''}`);
      ok(!outside.size, `${name}: nothing left the machine${outside.size ? ` (blocked: ${[...outside].join(', ')})` : ''}`);
      if (errors.length) console.log(`  (page errors on ${name}: ${[...new Set(errors)].slice(0, 3).join(' | ')})`);
    } catch (e) {
      ok(false, `${name}: page did not render (${e.message.split('\n')[0]})${errors.length ? ` · page errors: ${[...new Set(errors)].slice(0, 3).join(' | ')}` : ''}`);
    }
    await ctx.close();
  }
  await browser.close();
  server.close();
  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

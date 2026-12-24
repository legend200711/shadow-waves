/**
 * legacy-xss.cjs — the classic pages (sfl-home, wave-classic, sfl-player, sfl-profile, sfl-search,
 * sfl-notifications, snw-test-lab, live-hub, founder-panel) show other users' documents as text,
 * never as HTML or code, and the login and splash pages follow ?next= only to a page of this site.
 *
 * They share the LEGENDS origin, so a script injected into one of them could act as anyone who
 * opens it. Each page runs in Chromium from a local static server with the Firebase SDK replaced
 * by a small in-page stand-in (no network: production is never contacted) that serves documents
 * written the way any signed-in user can write them: titles, names, pictures, counters, comments,
 * document ids and links that hold HTML, script and javascript: payloads. A page passes when no
 * payload runs or becomes markup, no javascript: link is offered, and the payloads still appear on
 * screen as plain text (the cards themselves are kept). On the founder panel every button that
 * carries a name, title or id is pressed too: it must act on exactly that document.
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
// In a quoted string inside an inline handler: ends the string, and the rest runs as code.
const J = label => `x');__xss('${label}');('`;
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

// Search: a Legend's own follower counter (the rules read text there as 0, so its owner can store it).
const SEARCH = { ...docs, 'users/attackerUid01': { ...docs['users/attackerUid01'], followerCount: T('follower-count') } };
// The founder panel, opened by the founder. Anyone signed in may create the reports, posts, videos and
// classic live rooms it lists, and picks their ids.
const FOUNDER = { ...docs,
  [`users/${victim}`]: { ...docs[`users/${victim}`], role: 'founder' },
  'users/evilName01': { displayName: J('user-name'), username: T('user-handle'), createdAt: NOW - 1e6 },
  'users/plainName01': { displayName: `D'Angelo "Dee"`, username: 'dangelo', createdAt: NOW - 2e6 },
  'users/suspended01': { displayName: `O'Neil`, username: 'oneil', role: 'suspended', createdAt: NOW - 3e6 },
  [`reports/${J('report-id')}`]: { type: T('report-type'), reason: T('report-reason'), status: 'pending', reporterUid: 'attackerUid01', createdAt: NOW - 60e3 },
  'reports/r2': { type: 'post', reason: 'Second report', status: T('report-status'), reporterUid: 'attackerUid01', createdAt: NOW - 90e3 },
  [`videos/${J('video-id')}`]: { creatorId: 'attackerUid01', title: J('video-title'), status: T('video-status'), views: T('video-views'),
    videoUrl: `javascript:__xss('video-link')`, createdAt: NOW - 60e3 },
  'videos/plainVideo01': { creatorId: 'attackerUid01', title: `Don't stop`, status: 'published', views: 1234, videoUrl: 'https://cdn.test/v.mp4', createdAt: NOW - 60e3 },
  [`posts/${J('post-id')}`]: { uid: 'attackerUid01', text: T('post-text'), authorName: 'Attacker', likes: T('post-likes'), createdAt: NOW - 60e3 },
  [`liveRooms/${J('room-id')}`]: { hostId: 'attackerUid01', hostName: J('room-host'), title: T('panel-room'), isLive: true, viewers: T('panel-viewers') },
  'announcements/a1': { title: `Don't miss it`, body: T('announcement'), type: 'info', authorName: 'Founder', createdAt: NOW - 60e3 },
  'auditLog/l1': { action: T('audit-action'), details: { note: 'x' }, performedByName: T('audit-by'), timestamp: NOW - 60e3 },
};

/* ── The Firebase stand-in, served in place of the SDK modules (12.18.0, or 10.12.0 on the founder panel) ── */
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
    export async function signOut() {}
    export class GoogleAuthProvider {}
    const refuse = async () => { throw new Error('not in this test'); };
    export { refuse as signInWithEmailAndPassword, refuse as createUserWithEmailAndPassword, refuse as sendPasswordResetEmail,
      refuse as signInWithPopup, refuse as signInWithCustomToken, refuse as updateProfile };`,
  'firebase-database.js': `
    export const getDatabase = app => ({ app }), ref = (db, path) => ({ path });
    export async function get() { return { exists: () => false, val: () => null }; }
    export function onValue(ref, cb) { setTimeout(() => cb({ exists: () => true, val: () => true }), 0); return () => {}; }`,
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
    // (the rules refuse announcements to app users: they belong to the Admin Control Center)
    export async function getCountFromServer(q) {
      if (q.path === 'announcements') throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
      return { data: () => ({ count: querySnap(q.path).size }) };
    }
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

/* ── The founder panel: open every tab, then press every button that carries data ── */
async function openPanel(page, name) {
  await page.waitForSelector('#fpPanel .fp-nav-item', { timeout: 10000 });
  let text = '';
  const tab = async (id, body, row) => {
    await page.click(`.fp-nav-item[data-page="${id}"]`);
    await page.waitForSelector(`#${body} ${row}`, { timeout: 8000 });
    text += ' ' + await page.$eval('#' + body, b => b.textContent);
  };
  // Presses the button in the row that shows `row`; says what the dialog asks and, after OK, what was written.
  const press = async (body, row, label) => {
    const found = await page.evaluate(([body, row, label]) => {
      window.__FAKE.writes.length = 0;
      const r = [...document.getElementById(body).querySelectorAll('tr, .fp-announce-item')].find(x => x.textContent.includes(row));
      const b = r && [...r.querySelectorAll('button')].find(x => x.textContent.trim().endsWith(label));
      if (b) b.click();
      return !!b;
    }, [body, row, label]);
    return page.evaluate(async found => {
      const $ = id => document.getElementById(id), confirm = $('confirmModal').classList.contains('open');
      const out = { found, asks: confirm ? `${$('confirmTitle').textContent} ${$('confirmBody').textContent}` : $('roleModal').classList.contains('open') ? `role of ${$('roleTargetName').textContent}` : '' };
      if (confirm) $('confirmOkBtn').click();
      $('roleModal').classList.remove('open');
      await new Promise(r => setTimeout(r, 150));
      return { ...out, writes: window.__FAKE.writes.filter(w => !w.startsWith('add auditLog/')) };
    }, found);
  };
  const does = async (body, row, label, asks, write) => {
    const r = await press(body, row, label);
    const good = r.found && r.asks.includes(asks) && (write ? r.writes.length === 1 && r.writes[0] === write : !r.writes.length);
    ok(good, `${name}: ${label} on ${JSON.stringify(row)} acts on that row${good ? '' : ` (${JSON.stringify(r)})`}`);
  };
  const dash = await page.waitForFunction(() => document.querySelector('#dashTopCreators .fp-creator-row') && ['statTotalUsers', 'statTotalVideos', 'statAnnouncements'].map(id => document.getElementById(id).textContent).join(' '),
    null, { timeout: 5000 }).then(x => x.jsonValue(), () => null);
  ok(dash === '7 4 —', `${name}: the dashboard loads although announcements are refused (${dash || 'it does not load'})`);
  await tab('audit', 'auditLogBody', '.fp-audit-row');
  await tab('users', 'usersTableBody', 'button');
  await does('usersTableBody', `D'Angelo "Dee"`, 'Role', `role of D'Angelo "Dee"`);
  await does('usersTableBody', `D'Angelo "Dee"`, 'Suspend', `Suspend D'Angelo "Dee"?`, 'update users/plainName01');
  await does('usersTableBody', `O'Neil`, 'Restore', `Restore O'Neil?`, 'update users/suspended01');
  await does('usersTableBody', J('user-name'), 'Role', `role of ${J('user-name')}`);
  await does('usersTableBody', J('user-name'), 'Suspend', `Suspend ${J('user-name')}?`, 'update users/evilName01');
  await tab('creators', 'creatorsBody', '.fp-creator-row');
  await tab('reports', 'reportsTableBody', 'button');
  await does('reportsTableBody', T('report-reason'), 'Review', '', `update reports/${J('report-id')}`);
  await does('reportsTableBody', T('report-reason'), 'Dismiss', '', `update reports/${J('report-id')}`);
  await does('reportsTableBody', T('report-reason'), 'Delete', 'Delete Report?', `delete reports/${J('report-id')}`);
  await tab('videos', 'videosTableBody', 'button');
  await does('videosTableBody', `Don't stop`, 'Remove', `Delete "Don't stop"?`, 'delete videos/plainVideo01');
  await does('videosTableBody', J('video-title'), 'Remove', `Delete "${J('video-title')}"?`, `delete videos/${J('video-id')}`);
  const links = await page.$$eval('#videosTableBody a', as => as.map(a => a.getAttribute('href')));
  ok(links.includes('https://cdn.test/v.mp4'), `${name}: a video's own link is kept`);
  await tab('posts', 'postsTableBody', 'button');
  await does('postsTableBody', T('post-text'), 'Remove', 'Remove Post?', `delete posts/${J('post-id')}`);
  await tab('livestreams', 'liveTableBody', 'button');
  await does('liveTableBody', J('room-host'), 'End Stream', `End ${J('room-host')}'s Stream?`, `update liveRooms/${J('room-id')}`);
  await does('liveTableBody', J('room-host'), 'Delete', `Delete ${J('room-host')}'s Room?`, `delete liveRooms/${J('room-id')}`);
  await tab('announcements', 'announceList', 'button');
  await does('announceList', `Don't miss it`, 'Delete', `Delete "Don't miss it"?`, 'delete announcements/a1');
  return text;
}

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
  { file: 'sfl-search.html', docs: SEARCH, ready: '.sfl-live-card',
    cards: { '.sfl-live-card': 1, '.creator-pill': 3, '.sfl-video-card': 2 },
    shown: ['host-name', 'room-title', 'room-category', 'room-viewercount', 'profile-name', 'follower-count', 'title', 'creator-name', 'views'] },
  { file: 'sfl-search.html?q=x', label: 'sfl-search.html, results', docs: SEARCH, ready: '.srch-person-card',
    cards: { '.srch-person-card': 2, '.search-section-head': 3 }, shown: ['profile-name', 'follower-count', 'room-viewercount', 'title', 'views'] },
  { file: `sfl-search.html?q=${encodeURIComponent(T('query'))}`, label: 'sfl-search.html, no results', docs: {}, ready: '.search-no-results',
    cards: { '.search-no-results': 1 }, shown: ['query'] },
  { file: 'sfl-notifications.html', ready: '.notif-item',
    cards: { '.notif-item': 3 }, shown: ['notif-message', 'notif-from', 'notif-text'] },
  { file: 'snw-test-lab.html', ready: '.tlab-post-item',
    cards: { '.tlab-post-item': 1 }, shown: ['testpost-author', 'testpost-emoji', 'testpost-text'] },
  { file: 'live-hub.html', ready: '.hub-room-card',
    cards: { '.hub-room-card': 1 }, shown: ['room-title', 'host-name', 'room-viewers'] },
  // (it asks the Worker for its health when it opens; the request is blocked here)
  { file: 'founder-panel.html', docs: FOUNDER, ready: '#fpPanel .fp-nav-item', open: openPanel, asks: ['shadow-nexus-wave.nthntjrn.workers.dev'],
    cards: { '#usersTableBody tr': 7, '#reportsTableBody tr': 2, '#videosTableBody tr': 4, '#postsTableBody tr': 1, '#liveTableBody tr': 2, '.fp-announce-item': 1 },
    shown: ['audit-action', 'audit-by', 'user-handle', 'report-type', 'report-reason', 'report-status', 'video-status', 'video-views', 'post-text', 'post-likes', 'panel-room', 'panel-viewers', 'announcement'] },
];

/* ── ?next= on the pages that forward: a page of this site is followed, anything else goes home ── */
const FORWARDS = ['sfl-login.html?next=', 'sfl-splash.html?force=1&next='];
const NEXT = [
  ['a page of this site', 'sfl-notifications.html?from=next', 'sfl-notifications.html'],
  ['a javascript: address', `javascript:__xss('next')`, 'sfl-home.html'],
  ['another site', 'https://evil.example/x', 'sfl-home.html'],
  ['another site without https:', '//evil.example/x', 'sfl-home.html'],
  ['another site with a backslash', '/\\evil.example/x', 'sfl-home.html'],
  ['nothing', '', 'sfl-home.html'],
];

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  console.log(`serving ${path.relative(process.cwd(), ROOT) || '.'} at ${base}`);
  const browser = await chromium.launch();
  /** A page signed in as the victim, with these documents behind it. ran: payloads that ran, on any page it opened. */
  async function open(docs) {
    const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 1800 } });
    await ctx.addInitScript(({ docs, victim }) => {
      window.__xss = label => { console.log(`__xss ran: ${label}`); };
      window.__FAKE = { docs, writes: [], user: { uid: victim, isAnonymous: false, email: 'victim@test.dev', displayName: 'Victim', photoURL: '', emailVerified: true,
        getIdToken: async () => 'fake', providerData: [], metadata: {} } };
    }, { docs, victim });
    const outside = new Set();
    await ctx.route('**/*', route => {
      const u = new URL(route.request().url());
      if (u.origin === base) return route.continue();
      const m = u.href.match(/^https:\/\/www\.gstatic\.com\/firebasejs\/[\d.]+\/(firebase-[a-z]+\.js)$/);
      if (m && STUBS[m[1]]) return route.fulfill({ status: 200, contentType: 'text/javascript', body: STUBS[m[1]] });
      outside.add(u.host);
      return route.abort();
    });
    const page = await ctx.newPage();
    const errors = [], ran = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { const x = /^__xss ran: (.*)/.exec(m.text()); if (x) ran.push(x[1]); });
    page.on('dialog', d => d.dismiss().catch(() => {}));
    return { ctx, page, outside, errors, ran };
  }
  for (const pg of PAGES) {
    const { ctx, page, outside, errors, ran } = await open(pg.docs || docs);
    const name = pg.label || pg.file.split('?')[0];
    try {
      await page.goto(`${base}/${pg.file}`, { waitUntil: 'load' });
      await page.waitForSelector(pg.ready, { timeout: 10000 });
      const seen = (pg.open && await pg.open(page, name)) || '';
      await page.waitForTimeout(1500); // let pictures fail and any handler run
      const r = await page.evaluate(({ cards }) => {
        const handlers = [];
        for (const el of document.querySelectorAll('*')) for (const a of el.attributes)
          if (/^on/i.test(a.name) && /^\s*__xss\(/.test(a.value)) handlers.push(`<${el.tagName.toLowerCase()} ${a.name}>`);
        const jsLinks = [...document.querySelectorAll('a[href]')].filter(a => /^\s*javascript:/i.test(a.getAttribute('href'))).length;
        const counts = Object.fromEntries(Object.keys(cards).map(s => [s, document.querySelectorAll(s).length]));
        return { handlers, jsLinks, counts, text: document.body.innerText };
      }, { cards: pg.cards });
      for (const [sel, n] of Object.entries(pg.cards)) ok(r.counts[sel] >= n, `${name}: ${sel} rendered (${r.counts[sel]}, expected ${n})`);
      ok(!ran.length, `${name}: no payload ran${ran.length ? ` (ran: ${[...new Set(ran)].join(', ')})` : ''}`);
      ok(!r.handlers.length, `${name}: no payload became markup${r.handlers.length ? ` (${r.handlers.length}: ${[...new Set(r.handlers)].join(' ')})` : ''}`);
      ok(!r.jsLinks, `${name}: no javascript: link (${r.jsLinks})`);
      const missing = pg.shown.filter(l => !(r.text + seen).includes(T(l)));
      for (const h of pg.asks || []) outside.delete(h);
      ok(!missing.length, `${name}: the payloads show as plain text${missing.length ? ` (not shown: ${missing.join(', ')})` : ''}`);
      ok(!outside.size, `${name}: nothing left the machine${outside.size ? ` (blocked: ${[...outside].join(', ')})` : ''}`);
      if (errors.length) console.log(`  (page errors on ${name}: ${[...new Set(errors)].slice(0, 3).join(' | ')})`);
    } catch (e) {
      ok(false, `${name}: page did not render (${e.message.split('\n')[0]})${errors.length ? ` · page errors: ${[...new Set(errors)].slice(0, 3).join(' | ')}` : ''}`);
    }
    await ctx.close();
  }
  for (const f of FORWARDS) for (const [what, next, goes] of NEXT) {
    const { ctx, page, outside, ran } = await open(docs);
    const from = f.split('?')[0];
    await page.goto(`${base}/${f}${encodeURIComponent(next)}`, { waitUntil: 'load' }).catch(() => {});
    await page.waitForURL(u => !u.pathname.endsWith('/' + from), { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(300);
    const at = page.url().startsWith(base) ? new URL(page.url()).pathname.slice(1) : page.url();
    ok(at === goes && !ran.length && !outside.size, `${from}: ?next= with ${what} opens ${goes}`
      + (at === goes ? '' : ` (it is at ${at})`) + (ran.length ? ` (ran: ${ran.join(', ')})` : '') + (outside.size ? ` (went to ${[...outside].join(', ')})` : ''));
    await ctx.close();
  }
  await browser.close();
  server.close();
  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

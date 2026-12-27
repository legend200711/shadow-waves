/**
 * e2e-index-fallback.cjs — the app against a database that lacks the composite indexes LEGENDS
 * added (a project where firestore-wave.indexes.json was never redeployed after LEGENDS).
 *
 * The Firestore emulator never enforces composite indexes, so this test hands the app a thin
 * wrapper around the real Firestore SDK. It refuses — with the same failed-precondition error
 * production gives — every query whose composite index is not in WAVE_ERA_INDEXES (the indexes
 * the project had before LEGENDS). Everything else goes to the real SDK and the emulator, security
 * rules included. Checks that every index-dependent view still returns the right data in the
 * right order, that the Messages screen no longer shows "Couldn't load messages", and that no
 * other query in the app depends on a missing index.
 */
const fs = require('fs');
const path = require('path');
const { launch, newUser, register, go, adminSet, resetEmulators, uidOf } = require('./harness.cjs');

const FIREBASE_DIR = process.env.FIREBASE_DIR || path.join(process.env.TOOLS_DIR || '', 'node_modules/firebase');
const AUTH = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1';
let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (c) passes++; else fails++; };

// Composite indexes from firestore-wave.indexes.json as it was before LEGENDS ("field[]" = array-contains).
const WAVE_ERA_INDEXES = [
  'liveRooms:status,createdAt', 'liveRooms:isLive,createdAt', 'liveRooms:status,viewers', 'videos:creatorId,createdAt',
  'videos:status,visibility,createdAt', 'videos:status,visibility,views', 'videos:creatorId,status,visibility,createdAt',
  'videos:status,category,visibility,views', 'videos:status,visibility,titleLower', 'videos:status,visibility,title',
  'videos:status,visibility,tags,views', 'videos:likedBy,createdAt', 'mediaFiles:ownerUid,uploadedAt',
  'mediaFiles:ownerUid,mediaKind,uploadedAt', 'comments:authorUid,createdAt', 'reports:type,createdAt',
  'profileMusic:ownerUid,uploadedAt', 'profileMusic:ownerId,uploadedAt', 'profileMusic:userId,uploadedAt',
  'profilePlaylists:ownerUid,createdAt', 'notifications:read,ts',
];

/* Served as firebase-firestore.js: the real SDK, except that queries needing a composite index
 * that isn't deployed fail the way Firestore fails them. */
const SHIM = `
import * as real from 'https://www.gstatic.com/firebasejs/12.18.0/firebase-firestore-real.js';
export * from 'https://www.gstatic.com/firebasejs/12.18.0/firebase-firestore-real.js';
const DEPLOYED = ${JSON.stringify(WAVE_ERA_INDEXES)};
const refusals = (globalThis.__indexRefusals = globalThis.__indexRefusals || []);
const EQ = new Set(['==', 'in', 'array-contains', 'array-contains-any']);
function missingIndex(q) {
  const iq = q && q._query;
  if (!iq || !iq.path) return null;
  const coll = iq.collectionGroup || iq.path.lastSegment();
  const filters = iq.filters.flatMap(f => f.filters || [f]).map(f => ({ path: f.field.canonicalString(), op: f.op }));
  const sort = [...new Set([...filters.filter(f => !EQ.has(f.op)).map(f => f.path), ...iq.explicitOrderBy.map(o => o.field.canonicalString())])];
  if (!sort.length) return null;                     // equality filters only: Firestore merges single-field indexes
  const eq = [...new Set(filters.filter(f => EQ.has(f.op)).map(f => f.path))].filter(p => !sort.includes(p));
  if (!eq.length && sort.length === 1) return null; // a single field: automatic index
  const arrays = new Set(filters.filter(f => f.op.startsWith('array-contains')).map(f => f.path));
  const want = [...eq, ...sort].map(p => arrays.has(p) ? p + '[]' : p);
  const served = DEPLOYED.some(ix => { const [c, list] = ix.split(':'); const have = list.split(','); return c === coll && have.length === want.length && want.every(w => have.includes(w)); });
  return served ? null : coll + ':' + want.join(',');
}
function refuse(key) {
  refusals.push(key);
  const msg = 'The query requires an index. You can create it here: https://console.firebase.google.com/v1/r/project/shadow-nexus-wave/firestore/indexes?create_composite=TEST-' + encodeURIComponent(key);
  return real.FirestoreError ? new real.FirestoreError('failed-precondition', msg) : Object.assign(new Error(msg), { code: 'failed-precondition' });
}
export function getDocs(q) { const k = missingIndex(q); return k ? Promise.reject(refuse(k)) : real.getDocs(q); }
export function getCountFromServer(q) { const k = missingIndex(q); return k ? Promise.reject(refuse(k)) : real.getCountFromServer(q); }
export function onSnapshot(target, ...args) {
  const k = missingIndex(target);
  if (!k) return real.onSnapshot(target, ...args);
  const err = refuse(k);
  const rest = args[0] && typeof args[0] === 'object' && !('next' in args[0] || 'error' in args[0]) ? args.slice(1) : args; // skip options
  const onError = typeof rest[0] === 'function' ? rest[1] : rest[0] && rest[0].error;
  setTimeout(() => onError && onError(err), 0);
  return () => {};
}`;

async function withoutLegendsIndexes(ctx) {
  await ctx.route('https://www.gstatic.com/firebasejs/12.18.0/firebase-firestore.js', r => r.fulfill({ status: 200, contentType: 'application/javascript', body: SHIM }));
  await ctx.route('https://www.gstatic.com/firebasejs/12.18.0/firebase-firestore-real.js', r => r.fulfill({ status: 200, contentType: 'application/javascript', body: fs.readFileSync(path.join(FIREBASE_DIR, 'firebase-firestore.js')) }));
}
async function signUp(email) {
  const r = await fetch(`${AUTH}/accounts:signUp?key=fake`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'Legend123!', returnSecureToken: true }) });
  return (await r.json()).localId;
}

module.exports = { withoutLegendsIndexes };
if (require.main === module) (async () => {
  await resetEmulators();
  const rules = fs.readFileSync(path.join(__dirname, '../../firestore-wave.rules'), 'utf8');
  await fetch('http://127.0.0.1:8080/emulator/v1/projects/shadow-nexus-wave:securityRules', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content: rules }] } }) });

  const browser = await launch();
  const { ctx, page } = await newUser(browser, { name: 'ana' });
  await withoutLegendsIndexes(ctx);
  const warnings = [];
  page.on('console', m => { if (m.type() === 'warning') warnings.push(m.text()); });
  await register(page, { name: 'Ana Index', username: 'ana_idx', email: 'ana@test.dev' });
  const A = await uidOf(page);
  const B = await signUp('bo@test.dev'), C = await signUp('cy@test.dev');
  for (const [u, name, username] of [[B, 'Bo Before', 'bo_b'], [C, 'Cy Current', 'cy_c']]) {
    await adminSet(`users/${u}`, { uid: u, displayName: name, displayNameLower: name.toLowerCase(), username, usernameLower: username, avatar: '', role: 'member', followerCount: 0 });
    await adminSet(`usernames/${username}`, { uid: u });
  }
  ok(!!A && !!B && !!C, 'three Legends signed up; the app runs on a database without the LEGENDS indexes');
  ok(await page.evaluate(() => Array.isArray(globalThis.__indexRefusals)), 'the app is using the index-checking Firestore wrapper');

  /* ── Data ── */
  const ago = min => new Date(Date.now() - min * 60000);
  const pair = (x, y) => [x, y].sort().join('_');
  await adminSet(`waveDMs/${pair(A, B)}`, { participants: [A, B].sort(), lastMsg: 'older chat', lastSender: B, createdAt: ago(90), updatedAt: ago(60), unread: { [A]: 1, [B]: 0 }, hiddenFor: [] });
  await adminSet(`waveDMs/${pair(A, C)}`, { participants: [A, C].sort(), lastMsg: 'newest chat', lastSender: C, createdAt: ago(30), updatedAt: ago(2), unread: { [A]: 0, [C]: 0 }, hiddenFor: [] });
  await adminSet(`waveDMs/${pair(B, C)}`, { participants: [B, C].sort(), lastMsg: 'not Ana\'s', lastSender: B, createdAt: ago(5), updatedAt: ago(1), unread: {}, hiddenFor: [] });
  for (const [f, t, m] of [[B, A, 50], [C, A, 10], [A, B, 40], [A, C, 15]]) await adminSet(`follows/${f}_${t}`, { follower: f, followee: t, createdAt: ago(m) });
  await adminSet('giftTransactions/gt1', { senderId: B, recipientId: A, giftId: 'wolf', giftName: 'Wolf', coins: 100, createdAt: ago(80) });
  await adminSet('giftTransactions/gt2', { senderId: C, recipientId: A, giftId: 'black_cat', giftName: 'Black Cat', coins: 10, createdAt: ago(8) });
  await adminSet('giftTransactions/gt3', { senderId: A, recipientId: B, giftId: 'blue_flame', giftName: 'Blue Flame', coins: 50, createdAt: ago(4) });
  const now = Date.now();
  await adminSet('battles/b1', { a: A, b: B, participants: [A, B], status: 'ended', startsAt: now - 4000e3, endsAt: now - 3600e3, scoreA: 10, scoreB: 5, winner: A });
  await adminSet('battles/b2', { a: C, b: A, participants: [C, A], status: 'ended', startsAt: now - 900e3, endsAt: now - 600e3, scoreA: 3, scoreB: 3, winner: 'draw' });
  await adminSet('battles/b3', { a: A, b: B, participants: [A, B], status: 'active', startsAt: now - 60e3, endsAt: now + 240e3, scoreA: 0, scoreB: 0 });
  const post = (id, d) => adminSet(`videos/${id}`, { creatorId: B, mediaType: 'text', caption: id, status: 'published', visibility: 'public', views: 0, likes: 0, ...d });
  for (const [id, ago] of [['home_old', 2], ['home_new', 1]]) await post(id, { mediaType: 'video', videoUrl: '/legends/tests/fixtures/clip.webm', createdAt: new Date(Date.now() - ago * 60000) });
  await post('music_old', { topic: 'music', createdAt: ago(300) });
  await post('music_new', { topic: 'music', createdAt: ago(20) });
  await post('music_private', { topic: 'music', createdAt: ago(10), visibility: 'followers' });
  await post('tag_low', { tags: ['legendary'], views: 50, createdAt: ago(200) });
  await post('tag_high', { tags: ['legendary'], views: 500, createdAt: ago(250) });
  const today = await page.evaluate(async () => (await import('/legends/js/core/format.js')).utcDayMillis());
  for (const [i, back] of [[1, 0], [2, 1], [3, 3], [4, 10]]) await adminSet(`flames/f${i}`, { creatorId: A, viewerId: B, postId: 'p', day: today - back * 86400000, at: ago(back * 1440) });
  await adminSet(`liveRooms/${B}`, { hostId: B, hostName: 'Bo Before', status: 'live', engine: 'livekit', viewers: 5, flames: 0, seats: {}, startedAt: ago(3), heartbeatAt: Date.now() });
  await adminSet(`liveRooms/${C}`, { hostId: C, hostName: 'Cy Current', status: 'live', engine: 'livekit', viewers: 9, flames: 0, seats: {}, startedAt: ago(2), heartbeatAt: Date.now() });

  /* ── The Messages screen (the reported failure) ── */
  await go(page, '#/messages');
  await page.waitForSelector('[data-conv], .empty', { timeout: 15000 });
  await page.waitForTimeout(600);
  const convs = await page.$$eval('[data-conv]', els => els.map(e => e.getAttribute('data-conv')));
  const shown = await page.textContent('.page');
  ok(!/Couldn't load messages/.test(shown), 'Messages no longer shows "Couldn\'t load messages"');
  ok(convs.length === 2 && convs[0] === C && convs[1] === B, `Messages lists Ana's two conversations, newest first (${convs.length})`);

  /* ── Each index-dependent service ── */
  const r = await page.evaluate(async ({ A, B, C }) => {
    const m = p => import(`/legends/js/services/${p}.js`);
    const [msg, gifts, social, battles, posts, flames, live] = await Promise.all(['messages', 'gifts', 'social', 'battles', 'posts', 'flames', 'live'].map(m));
    const once = watch => new Promise(res => { let off = null; off = watch(v => { res(v); setTimeout(() => off && off(), 0); }); });
    const out = {};
    out.convs = (await once(cb => msg.watchConversations(A, cb))).map(c => c.otherUid);
    out.recv = (await gifts.giftHistory(A, 'received')).map(g => g.id);
    out.sent = (await gifts.giftHistory(A, 'sent')).map(g => g.id);
    out.followers = (await social.listFollowers(A)).users.map(u => u.uid || u.id);
    out.following = (await social.listFollowing(A)).users.map(u => u.uid || u.id);
    const bh = await battles.battleHistory(A);
    out.battles = bh.list.map(b => b.id); out.record = bh.record;
    out.topic = (await posts.feedPage('foryou', null, 'music')).posts.map(p => p.id);
    out.tag = (await posts.searchPosts('#legendary')).map(p => p.id);
    out.stats = await flames.creatorFlameStats(A);
    out.live = (await once(cb => live.watchLiveRooms(cb))).map(x => x.hostId);
    out.feed = (await posts.feedPage('foryou')).posts.map(p => p.id); out.global = (await posts.globalPage()).posts.length;
    return out;
  }, { A, B, C });
  ok(JSON.stringify(r.convs) === JSON.stringify([C, B]), 'conversations: both, newest first, none of other people\'s');
  ok(JSON.stringify(r.recv) === JSON.stringify(['gt2', 'gt1']), `gift history received: newest first (${r.recv})`);
  ok(JSON.stringify(r.sent) === JSON.stringify(['gt3']), `gift history sent (${r.sent})`);
  ok(JSON.stringify(r.followers) === JSON.stringify([C, B]), `followers: newest follow first (${r.followers.map(u => u === B ? 'Bo' : u === C ? 'Cy' : u)})`);
  ok(JSON.stringify(r.following) === JSON.stringify([C, B]), `following: newest follow first (${r.following.map(u => u === B ? 'Bo' : u === C ? 'Cy' : u)})`);
  ok(JSON.stringify(r.battles) === JSON.stringify(['b2', 'b1']) && r.record.wins === 1 && r.record.draws === 1 && r.record.losses === 0, `battle history: ended battles only, newest first, record 1-0-1 (${r.battles})`);
  ok(JSON.stringify(r.topic) === JSON.stringify(['music_new', 'music_old']), `topic feed: public posts only, newest first (${r.topic})`);
  ok(JSON.stringify(r.tag) === JSON.stringify(['tag_high', 'tag_low']), `#tag search: most viewed first (${r.tag})`);
  ok(r.stats.week === 3 && r.stats.all === 4 && r.stats.today === 1, `weekly flames counted without the index (week ${r.stats.week}, all ${r.stats.all})`);
  ok(JSON.stringify(r.live) === JSON.stringify([C, B]), 'live feed: most viewers first');
  ok(JSON.stringify(r.feed) === JSON.stringify(['home_new', 'home_old']) && r.global >= 4, `Home and the Global Feed (their index predates LEGENDS) are unaffected (${r.feed}; ${r.global})`);

  /* ── Which queries were refused ── */
  const refused = [...new Set(await page.evaluate(() => globalThis.__indexRefusals))].sort();
  const expected = ['battles:participants[],status,endsAt', 'flames:creatorId,day', 'follows:followee,createdAt', 'follows:follower,createdAt',
    'giftTransactions:recipientId,createdAt', 'giftTransactions:senderId,createdAt', 'videos:status,visibility,tags[],views',
    'videos:topic,status,visibility,createdAt', 'waveDMs:participants[],updatedAt'];
  ok(JSON.stringify(refused) === JSON.stringify(expected), `exactly the LEGENDS-era indexed queries were refused, and each fell back (${refused.join(' | ')})`);
  const hint = warnings.find(w => w.includes('Messages: database index missing') && w.includes('console.firebase.google.com'));
  ok(!!hint, 'the console names the missing index and gives its create link');

  /* ── The rest of the app on this database ── */
  page.errors.length = 0;
  for (const hash of ['#/home', '#/search', '#/live-feed', `#/legend/${A}`, `#/legend/${A}/legends`, '#/insights', '#/notifications', '#/messages']) {
    await go(page, hash);
    await page.waitForTimeout(1200);
  }
  const more = [...new Set(await page.evaluate(() => globalThis.__indexRefusals))].filter(k => !expected.includes(k));
  ok(more.length === 0, `no other screen depends on a missing index (${more.join(', ') || 'none'})`);
  const errs = page.errors.filter(e => !/favicon|ERR_|Failed to load resource/.test(e));
  ok(errs.length === 0, `no errors while browsing every screen (${errs.slice(0, 3).join(' | ')})`);

  await browser.close();
  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

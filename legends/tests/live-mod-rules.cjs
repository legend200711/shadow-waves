/**
 * live-mod-rules.cjs — LIVE MODERATORS against the real Firestore rules, without a browser
 * (LEGENDS_LIVE_MODERATORS.md). Through the Firebase SDK, as separate signed-in Legends (the host, a
 * saved moderator, one for this live only, one without the watch list, viewers, a stranger, and
 * someone who isn't signed in), with the same reads and writes the app makes:
 *   nobody writes the team, the permissions, the history or the private messages, the host included;
 *   who reads what; temporary moderators see only their own live; a removed one sees nothing;
 *   mutes that end by themselves, blocks, and that moderators have no shortcut around the server.
 * The server's own checks are in api-live-mods.cjs.
 * Run: TOOLS_DIR=… node legends/tests/live-mod-rules.cjs   (emulators must be running)
 */
const path = require('path');
const H = require('./harness.cjs');
const NM = path.join(process.env.TOOLS_DIR || '', 'node_modules');
const { initializeApp } = require(`${NM}/firebase/app`);
const { getAuth, connectAuthEmulator, createUserWithEmailAndPassword } = require(`${NM}/firebase/auth`);
const F = require(`${NM}/firebase/firestore`);
F.setLogLevel('silent'); // the denials below are expected

let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (c) passes++; else fails++; };
const section = t => console.log(`\n── ${t}`);
const CONFIG = { apiKey: 'demo-key', projectId: 'shadow-nexus-wave', authDomain: 'shadow-nexus-wave.firebaseapp.com', appId: '1:1:web:1' };
const wait = ms => new Promise(r => setTimeout(r, ms));
const outcome = p => p.then(() => 'ok', e => (e.code === 'permission-denied' ? 'denied' : `${e.code || 'error'}: ${e.message}`));
let appN = 0;
async function user(name, { signedIn = true } = {}) {
  const app = initializeApp(CONFIG, `lm${++appN}`);
  const db = F.getFirestore(app); F.connectFirestoreEmulator(db, '127.0.0.1', 8080);
  if (!signedIn) return { db, uid: 'nobody', name };
  const auth = getAuth(app); connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  const cred = await createUserWithEmailAndPassword(auth, `${name.toLowerCase()}@rules.dev`, 'Legend123!');
  await H.adminSet(`users/${cred.user.uid}`, { displayName: name, username: name.toLowerCase(), usernameLower: name.toLowerCase() });
  return { db, uid: cred.user.uid, name };
}
const read = (u, p) => outcome(F.getDoc(F.doc(u.db, p)));
/** A list, as the app watches it (newest first). */
const list = (u, p, ...q) => outcome(F.getDocs(F.query(F.collection(u.db, p), ...(q.length ? q : [F.orderBy('atMs', 'desc'), F.limit(100)]))));
const all = async (expected, tries) => { const got = await Promise.all(tries.map(t => t[1]())); return { good: got.every(g => g === expected), text: tries.map((t, i) => (got[i] === expected ? '' : `${t[0]}: ${got[i]}`)).filter(Boolean).join('; ') }; };
async function expect(expected, message, tries) { const r = await all(expected, tries); ok(r.good, r.good ? message : `${message} — ${r.text}`); }

(async () => {
  await H.resetEmulators();
  const { PERM_KEYS } = await import('../shared/live-mod.js');
  const [host, saved, temp, plain, viewer, other, stranger, out] = await Promise.all([
    ...['Nova', 'Milo', 'Lena', 'Tess', 'Kai', 'Zoe', 'Rex'].map(n => user(n)), user('Nobody', { signedIn: false })]);
  const startedAt = new Date(Date.now() - 60000), LIVE = startedAt.getTime(), OLD = LIVE - 86400000;
  const perms = (...on) => Object.fromEntries(PERM_KEYS.map(k => [k, on.includes(k)]));
  const T = `liveTeams/${host.uid}`, L = `${T}/lives/${LIVE}`, R = `liveRooms/${host.uid}`;
  const roomData = (more = {}) => ({
    hostId: host.uid, hostName: 'Nova', title: 'Night talk', engine: 'livekit', status: 'live', isLive: true, viewers: 3, flames: 5,
    seats: {}, mutedUids: [], mutes: {}, removed: {}, pinned: null, mods: { [saved.uid]: 'lead', [temp.uid]: 'mod', [plain.uid]: 'mod' }, battleId: null, startedAt, createdAt: startedAt, ...more,
  });
  const mod = (u, more) => ({ uid: u.uid, name: u.name, username: u.name.toLowerCase(), role: 'mod', perms: perms(), emergency: false, saved: false, live: LIVE, channel: true, addedAt: 1, ...more });
  await Promise.all([
    H.adminSet(R, roomData()),
    H.adminSet(T, { host: host.uid, uids: [saved.uid, temp.uid, plain.uid], emergency: [saved.uid], channel: true }),
    H.adminSet(`${T}/mods/${saved.uid}`, mod(saved, { role: 'lead', perms: perms(...PERM_KEYS), saved: true, live: null, emergency: true })),
    H.adminSet(`${T}/mods/${temp.uid}`, mod(temp, { perms: perms('monitor', 'requests') })),
    H.adminSet(`${T}/mods/${plain.uid}`, mod(plain, { perms: perms('warn') })),
    H.adminSet(`${T}/log/entry0001`, { action: 'warn', atMs: 1, by: { uid: saved.uid }, target: { uid: viewer.uid } }),
    H.adminSet(`${T}/log/entry0001/kept/chat`, { messages: [] }),
    H.adminSet(`${T}/inbox/note00001`, { text: 'private', atMs: 1, mod: { uid: temp.uid } }),
    H.adminSet(`${T}/mods/${temp.uid}/chat/note00001`, { text: 'private', atMs: 1 }),
    ...[LIVE, OLD].flatMap(k => ['chat/c1', `viewers/${viewer.uid}`, `alerts/${viewer.uid}`, `notices/${viewer.uid}`].map(p => H.adminSet(`${T}/lives/${k}/${p}`, { text: 'x', kind: 'warn', atMs: 1 }))),
    H.adminSet(`${R}/invites/${other.uid}`, { uid: other.uid, name: 'Zoe', kind: 'request', status: 'pending', createdAt: startedAt }),
    H.adminSet(`${R}/liveMessages/msg1`, { type: 'chat', userId: viewer.uid, name: 'Kai', text: 'hello', createdAt: startedAt }),
  ]);

  section('Nobody writes the team\'s data from an app, the host included');
  const PATHS = [T, `${T}/mods/${temp.uid}`, `${T}/mods/${temp.uid}/chat/note00001`, `${T}/inbox/note00001`, `${T}/log/entry0001`, `${T}/log/entry0001/kept/chat`, `${L}`, `${L}/chat/c1`, `${L}/viewers/${viewer.uid}`, `${L}/alerts/${viewer.uid}`, `${L}/notices/${viewer.uid}`];
  for (const [u, label] of [[host, 'the host'], [saved, 'a moderator with every permission'], [temp, 'a moderator, their own record included'], [viewer, 'a viewer']]) {
    await expect('denied', `${label} can't change, create or delete any of it`, PATHS.flatMap(p => [
      [`change ${p}`, () => outcome(F.updateDoc(F.doc(u.db, p), { emergency: true, perms: perms(...PERM_KEYS) }))],
      [`create in ${p}`, () => outcome(F.setDoc(F.doc(u.db, `${p}x`), { uid: u.uid, saved: true, emergency: true, perms: perms(...PERM_KEYS) }))],
      [`delete ${p}`, () => outcome(F.deleteDoc(F.doc(u.db, p)))],
    ]));
  }
  await expect('denied', 'nobody makes themselves a moderator', [[viewer, 'a viewer'], [stranger, 'a stranger'], [host, 'the host, for someone else']].map(([u, l]) => [l, () => outcome(F.setDoc(F.doc(u.db, `${T}/mods/${viewer.uid}`), mod(viewer, { perms: perms(...PERM_KEYS), emergency: true, saved: true })))]));

  section('Who reads what');
  await expect('ok', 'the host reads the team, every record, the history, the inbox, the team chat, the watch list and the alerts', [
    ['team', () => read(host, T)], ['records', () => list(host, `${T}/mods`, F.limit(50))], ['history', () => list(host, `${T}/log`)], ['inbox', () => list(host, `${T}/inbox`)],
    ['chat', () => list(host, `${L}/chat`)], ['watch list', () => list(host, `${L}/viewers`)], ['alerts', () => list(host, `${L}/alerts`)], ['requests', () => list(host, `${R}/invites`, F.where('status', 'in', ['pending', 'accepted']), F.limit(50))]]);
  await expect('denied', 'not even the host reads what a clean-up kept for undo, or what one viewer was told', [['kept', () => read(host, `${T}/log/entry0001/kept/chat`)], ['notice', () => read(host, `${L}/notices/${viewer.uid}`)]]);
  await expect('ok', 'a moderator reads their own record, their private thread and the team chat', [temp, saved].flatMap(u => [['record', () => read(u, `${T}/mods/${u.uid}`)], ['thread', () => list(u, `${T}/mods/${u.uid}/chat`)], ['chat', () => list(u, `${L}/chat`)]]));
  await expect('ok', 'with the watch list allowed: the watch list and the alerts', [temp, saved].flatMap(u => [['viewers', () => list(u, `${L}/viewers`)], ['alerts', () => list(u, `${L}/alerts`)]]));
  await expect('denied', 'without it: neither', [['viewers', () => list(plain, `${L}/viewers`)], ['alerts', () => list(plain, `${L}/alerts`)], ['one of them', () => read(plain, `${L}/viewers/${viewer.uid}`)]]);
  await expect('ok', 'with "see requests" or "answer requests": the requests to join the stage', [temp, saved].map(u => [u.name, () => list(u, `${R}/invites`, F.where('status', 'in', ['pending', 'accepted']), F.limit(50))]));
  await expect('denied', 'without either: no', [['Tess', () => list(plain, `${R}/invites`, F.where('status', 'in', ['pending', 'accepted']), F.limit(50))]]);
  await expect('denied', 'a moderator never reads the team list, other moderators\' records or threads, the history or the host\'s inbox', [saved, temp].flatMap(u => [
    ['team', () => read(u, T)], ['records', () => list(u, `${T}/mods`, F.limit(50))], ['another record', () => read(u, `${T}/mods/${plain.uid}`)], ['another thread', () => list(u, `${T}/mods/${plain.uid}/chat`)], ['history', () => list(u, `${T}/log`)], ['one entry', () => read(u, `${T}/log/entry0001`)], ['inbox', () => list(u, `${T}/inbox`)]]));
  await expect('denied', 'viewers, strangers and people who aren\'t signed in read none of it', [viewer, stranger, out].flatMap(u => [
    ['team', () => read(u, T)], ['records', () => list(u, `${T}/mods`, F.limit(50))], ['a record', () => read(u, `${T}/mods/${temp.uid}`)], ['history', () => list(u, `${T}/log`)], ['inbox', () => list(u, `${T}/inbox`)], ['thread', () => list(u, `${T}/mods/${temp.uid}/chat`)],
    ['chat', () => list(u, `${L}/chat`)], ['watch list', () => list(u, `${L}/viewers`)], ['alerts', () => list(u, `${L}/alerts`)], ['requests', () => list(u, `${R}/invites`, F.limit(50))]]));
  await expect('ok', 'a viewer can ask whether they are a moderator (they aren\'t), and reads what they were told', [['own record', () => read(viewer, `${T}/mods/${viewer.uid}`)], ['own notice', () => read(viewer, `${L}/notices/${viewer.uid}`)]]);
  await expect('denied', 'and nobody else reads it', [saved, other, stranger, out].map(u => [u.name, () => read(u, `${L}/notices/${viewer.uid}`)]));
  await expect('denied', 'a moderator for this live only sees nothing of earlier lives', [['chat', () => list(temp, `${T}/lives/${OLD}/chat`)], ['watch list', () => list(temp, `${T}/lives/${OLD}/viewers`)], ['alerts', () => list(temp, `${T}/lives/${OLD}/alerts`)]]);
  await expect('ok', 'a saved one does', [['chat', () => list(saved, `${T}/lives/${OLD}/chat`)], ['watch list', () => list(saved, `${T}/lives/${OLD}/viewers`)]]);

  section('Moderators have no shortcut around the server');
  await expect('denied', 'they can\'t change the live, its team, its seats, its mutes or its pin themselves', [
    ['end it', () => outcome(F.updateDoc(F.doc(saved.db, R), { status: 'ended', isLive: false }))],
    ['a badge', () => outcome(F.updateDoc(F.doc(saved.db, R), { [`mods.${viewer.uid}`]: 'lead' }))],
    ['a seat', () => outcome(F.updateDoc(F.doc(saved.db, R), { [`seats.${other.uid}`]: { slot: 1, name: 'Zoe' } }))],
    ['a mute', () => outcome(F.updateDoc(F.doc(saved.db, R), { mutedUids: F.arrayUnion(viewer.uid) }))],
    ['a timed mute', () => outcome(F.updateDoc(F.doc(saved.db, R), { [`mutes.${viewer.uid}`]: Date.now() + 60000 }))],
    ['a block', () => outcome(F.updateDoc(F.doc(saved.db, R), { [`removed.${viewer.uid}`]: { at: 1, block: true } }))],
    ['the pin', () => outcome(F.updateDoc(F.doc(saved.db, R), { pinned: { id: 'msg1', text: 'x' } }))],
    ['someone\'s message', () => outcome(F.deleteDoc(F.doc(saved.db, `${R}/liveMessages/msg1`)))],
    ['a request', () => outcome(F.updateDoc(F.doc(saved.db, `${R}/invites/${other.uid}`), { status: 'accepted', respondedAt: F.serverTimestamp() }))],
    ['deleting a request', () => outcome(F.deleteDoc(F.doc(saved.db, `${R}/invites/${other.uid}`)))]]);
  await H.adminSet(R, roomData({ mutedUids: [viewer.uid], mutes: { [viewer.uid]: Date.now() + 600000 }, removed: { [viewer.uid]: { at: 1, block: false } } }));
  const lift = data => () => outcome(F.updateDoc(F.doc(viewer.db, R), data));
  await expect('denied', 'and a viewer can\'t lift their own mute or removal', [
    ['mutes', lift({ mutes: {} })], ['mutedUids', lift({ mutedUids: [] })], ['removed', lift({ removed: {} })], ['one entry', lift({ [`mutes.${viewer.uid}`]: F.deleteField() })], ['together with a flame', lift({ flames: F.increment(1), mutes: {} })]]);
  await H.adminSet(R, roomData());

  section('Mutes, blocks and the public chat');
  const say = (u, more = {}) => outcome(F.addDoc(F.collection(u.db, `${R}/liveMessages`), { type: 'chat', userId: u.uid, name: u.name, avatar: '', text: 'hi', createdAt: F.serverTimestamp(), ...more }));
  const flame = u => outcome(F.updateDoc(F.doc(u.db, R), { flames: F.increment(3) }));
  const request = async u => { await F.deleteDoc(F.doc(u.db, `${R}/invites/${u.uid}`)).catch(() => {}); return outcome(F.setDoc(F.doc(u.db, `${R}/invites/${u.uid}`), { uid: u.uid, name: u.name, avatar: '', kind: 'request', status: 'pending', createdAt: F.serverTimestamp() })); };
  ok(await say(viewer) === 'ok' && await flame(viewer) === 'ok' && await request(viewer) === 'ok', 'before: Kai can chat, send flames and ask to join the stage');
  await H.adminSet(R, roomData({ mutedUids: [viewer.uid] }));
  ok(await say(viewer) === 'denied' && await say(viewer, { type: 'system', text: 'Kai left' }) === 'denied' && await say(other) === 'ok', 'muted for the whole live: no message of any kind; others still can');
  const until = Date.now() + 3000;
  await H.adminSet(R, roomData({ mutes: { [viewer.uid]: until } }));
  const during = [await say(viewer), await say(other), await flame(viewer), await request(viewer)];
  ok(during.join() === 'denied,ok,ok,ok', 'muted for a while: no chat, everything else goes on');
  await wait(until - Date.now() + 700);
  ok(await say(viewer) === 'ok', 'the mute ends by itself at its time, with nobody lifting it');
  await H.adminSet(R, roomData({ removed: { [viewer.uid]: { at: Date.now(), block: false } } }));
  ok(await say(viewer) === 'ok' && await request(viewer) === 'ok', 'removed but not blocked: back in the live, they can take part again');
  await H.adminSet(R, roomData({ removed: { [viewer.uid]: { at: Date.now(), block: true } } }));
  const blocked = [await say(viewer), await flame(viewer), await request(viewer), await say(viewer, { type: 'join', text: 'joined' })];
  ok(blocked.join() === 'denied,denied,denied,denied', 'blocked from the live: no chat, no flames, no request to join the stage');
  ok(await say(other) === 'ok' && await flame(other) === 'ok' && await request(other) === 'ok', 'nobody else is affected');
  const noFields = roomData(); for (const k of ['mutes', 'removed', 'pinned', 'mods']) delete noFields[k];
  await H.adminSet(R, noFields);
  ok(await say(viewer) === 'ok' && await flame(viewer) === 'ok' && await request(viewer) === 'ok', 'a live started by an app from before moderators works as it always did');

  section('The host\'s app goes on working');
  const mine = more => ({ ...roomData(), startedAt: F.serverTimestamp(), createdAt: F.serverTimestamp(), ...more });
  await expect('ok', 'starting a live (with and without the new fields), seats, mutes, a message, an invitation, ending it', [['start', async () => {
    const steps = [
      () => F.setDoc(F.doc(host.db, R), mine()),
      () => { const m = mine(); for (const k of ['mutes', 'removed', 'pinned', 'mods']) delete m[k]; return F.setDoc(F.doc(host.db, R), m); },
      () => F.updateDoc(F.doc(host.db, R), { [`seats.${other.uid}`]: { slot: 1, name: 'Zoe', forceMuted: false, forceCamOff: false } }),
      () => F.updateDoc(F.doc(host.db, R), { mutedUids: F.arrayUnion(viewer.uid) }),
      () => F.updateDoc(F.doc(host.db, R), { mutedUids: F.arrayRemove(viewer.uid) }),
      () => F.updateDoc(F.doc(host.db, R), { mods: { [saved.uid]: 'lead' } }),
      () => F.deleteDoc(F.doc(host.db, `${R}/liveMessages/msg1`)),
      () => F.setDoc(F.doc(host.db, `${R}/invites/${stranger.uid}`), { uid: stranger.uid, name: 'Rex', kind: 'invite', status: 'pending', createdAt: F.serverTimestamp() }),
      () => F.updateDoc(F.doc(host.db, R), { status: 'ended', isLive: false, seats: {}, endedAt: F.serverTimestamp() }),
    ];
    for (const [i, s] of steps.entries()) { const r = await outcome(s()); if (r !== 'ok') return `step ${i + 1}: ${r}`; }
    return 'ok';
  }]]);
  await H.adminSet(R, roomData({ seats: { [other.uid]: { slot: 1, name: 'Zoe' } } }));
  ok(await outcome(F.updateDoc(F.doc(other.db, R), { [`seats.${other.uid}`]: F.deleteField() })) === 'ok', 'a guest still leaves the stage by themselves');

  section('Boxes on stage');
  const seatsN = n => Object.fromEntries(Array.from({ length: n }, (_, i) => [`guest${i + 1}`, { slot: i + 1, name: `G${i + 1}` }]));
  const room = (n, more = {}) => H.adminSet(R, roomData({ seats: seatsN(n), ...more })), to = (n, more = {}) => outcome(F.updateDoc(F.doc(host.db, R), { seats: seatsN(n), ...more }));
  const video = d => (d ? H.adminSet('siteSettings/liveVideo', d) : H.adminDelete('siteSettings/liveVideo'));
  await video(null); await room(4);
  ok(await to(5) === 'ok' && await to(6) === 'denied' && await to(6, { stageMax: 9 }) === 'denied', 'Cloudflare never switched on: 5 guests, whatever the room says');
  await video({ mode: 'test', hosts: [stranger.uid] }); ok(await to(6) === 'denied', 'tried on somebody else: 5 guests');
  await video({ mode: 'off', hosts: [host.uid] }); ok(await to(6) === 'denied', 'switched off: 5 guests');
  await video({ mode: 'test', hosts: [host.uid] }); ok(await to(6) === 'ok' && await to(8) === 'ok' && await to(9) === 'denied', 'tried on this host: 8 guests, not 9');
  await video({ mode: 'on' }); await room(5); ok(await to(8) === 'ok', 'on for everybody: 8 guests');
  await video({ mode: 'off' });
  ok(await outcome(F.updateDoc(F.doc(host.db, R), { title: 'Still going' })) === 'ok' && await to(7) === 'ok' && await to(8) === 'denied', 'switched off with 8 on stage: the live goes on, people can leave, nobody new past 5');
  await video(null);

  section('A removed moderator');
  await Promise.all([H.adminDelete(`${T}/mods/${temp.uid}`), H.adminDelete(`${T}/mods/${saved.uid}`)]);
  await expect('denied', 'reads nothing of the team any more: no chat, no watch list, no alerts, no private thread, no requests', [temp, saved].flatMap(u => [
    ['chat', () => list(u, `${L}/chat`)], ['watch list', () => list(u, `${L}/viewers`)], ['alerts', () => list(u, `${L}/alerts`)], ['thread', () => list(u, `${T}/mods/${u.uid}/chat`)], ['requests', () => list(u, `${R}/invites`, F.where('status', 'in', ['pending', 'accepted']), F.limit(50))]]));

  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error('FAIL suite stopped:', e); process.exit(1); });

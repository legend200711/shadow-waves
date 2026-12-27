/**
 * presence-rules.cjs — live viewer presence (Realtime Database livePresence/) against the real
 * rules in database-wave.rules.json, without a browser.
 *
 * Rooms are keyed by the host's uid. LEGENDS writes livePresence/{hostUid}/{viewerUid}
 * (legends/js/services/live.js joinPresence) and counts the entries as the room's viewers; the
 * admin dashboard counts them too. The classic live-room.html keeps livePresence/{hostUid}/host
 * (the host's keep-alive) and livePresence/{hostUid}/viewers/{viewerUid}, and the host clears the
 * room when the live ends. Each Legend may write only their own entry; nobody but the host may
 * write, clear or fill the room as a whole.
 * Run: TOOLS_DIR=… node legends/tests/presence-rules.cjs   (emulators must be running)
 */
const path = require('path');
const NM = path.join(process.env.TOOLS_DIR || '', 'node_modules');
const { initializeApp } = require(`${NM}/firebase/app`);
const { getAuth, connectAuthEmulator, createUserWithEmailAndPassword } = require(`${NM}/firebase/auth`);
const D = require(`${NM}/firebase/database`);

let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (c) passes++; else fails++; };
const CONFIG = { apiKey: 'demo-key', projectId: 'shadow-nexus-wave', authDomain: 'shadow-nexus-wave.firebaseapp.com',
  databaseURL: 'https://shadow-nexus-wave-default-rtdb.firebaseio.com', appId: '1:1:web:1' };
const outcome = p => p.then(() => 'ok', e => (/permission/i.test(`${e.code} ${e.message}`) ? 'denied' : `${e.code || 'error'}: ${e.message}`));
const RUN = Date.now().toString(36);
let appN = 0;
const apps = [];

async function user(name) {
  const app = initializeApp(CONFIG, `pr${++appN}`);
  const auth = getAuth(app); connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  const db = D.getDatabase(app); D.connectDatabaseEmulator(db, '127.0.0.1', 9000);
  const cred = await createUserWithEmailAndPassword(auth, `${name.toLowerCase()}${RUN}@test.dev`, 'Legend123!');
  apps.push(db);
  return { db, uid: cred.user.uid, name };
}
function anonymousReader() {
  const app = initializeApp(CONFIG, `pr${++appN}`);
  const db = D.getDatabase(app); D.connectDatabaseEmulator(db, '127.0.0.1', 9000);
  apps.push(db);
  return { db };
}
const at = (u, p) => D.ref(u.db, p);
const entry = u => ({ name: u.name, avatar: '', at: D.serverTimestamp() });

(async () => {
  const host = await user('Host'), viewer = await user('Viewer'), other = await user('Other'), intruder = await user('Intruder');
  const room = `livePresence/${host.uid}`;

  // LEGENDS: each viewer writes, keeps and removes only their own entry.
  ok(await outcome(D.set(at(viewer, `${room}/${viewer.uid}`), entry(viewer))) === 'ok', 'a viewer joins: writes their own entry');
  ok(await outcome(D.onDisconnect(at(viewer, `${room}/${viewer.uid}`)).remove()) === 'ok', 'a viewer arms the removal of their own entry on disconnect');
  ok(await outcome(D.set(at(other, `${room}/${other.uid}`), entry(other))) === 'ok', 'a second viewer joins');
  const seen = await D.get(at(host, room)).then(s => Object.keys(s.val() || {}).sort(), () => null);
  ok(JSON.stringify(seen) === JSON.stringify([viewer.uid, other.uid].sort()), 'the host reads both viewers (the viewer count)');
  ok(await outcome(D.get(at(viewer, room))) === 'ok', 'a viewer reads the room');
  ok(await outcome(D.get(at(anonymousReader(), room))) === 'denied', 'signed out: cannot read the room');

  // Another Legend cannot touch anyone else's entry or the room as a whole.
  ok(await outcome(D.set(at(intruder, `${room}/${viewer.uid}`), { name: 'Fake', avatar: '', at: 1 })) === 'denied', 'another Legend cannot overwrite a viewer\'s entry');
  ok(await outcome(D.remove(at(intruder, `${room}/${viewer.uid}`))) === 'denied', 'another Legend cannot remove a viewer\'s entry');
  ok(await outcome(D.remove(at(intruder, room))) === 'denied', 'another Legend cannot clear the room (wipe its viewer count)');
  ok(await outcome(D.set(at(intruder, room), { a: 1, b: 1, c: 1 })) === 'denied', 'another Legend cannot replace the room with made-up viewers');
  ok(await outcome(D.update(at(intruder, room), { fake1: { name: 'x' }, fake2: { name: 'y' } })) === 'denied', 'another Legend cannot add made-up viewers');
  ok(await outcome(D.set(at(intruder, `${room}/${intruder.uid}`), entry(intruder))) === 'ok', 'that Legend can still join as themselves');
  const after = await D.get(at(host, room)).then(s => Object.keys(s.val() || {}).length, () => -1);
  ok(after === 3, `the room holds exactly its 3 real viewers (${after})`);

  // A viewer leaves.
  ok(await outcome(D.remove(at(other, `${room}/${other.uid}`))) === 'ok', 'a viewer leaves: removes their own entry');
  ok(await outcome(D.remove(at(intruder, `${room}/${intruder.uid}`))) === 'ok', 'the other Legend leaves too');

  // The classic live-room.html: the host's keep-alive and viewers/{uid}.
  ok(await outcome(D.set(at(host, `${room}/host`), { at: D.serverTimestamp() })) === 'ok', 'live-room.html: the host writes their keep-alive');
  ok(await outcome(D.set(at(intruder, `${room}/host`), { at: 1 })) === 'denied', 'live-room.html: nobody else can write the host\'s keep-alive');
  ok(await outcome(D.set(at(viewer, `${room}/viewers/${viewer.uid}`), { at: D.serverTimestamp() })) === 'ok', 'live-room.html: a viewer writes viewers/{own uid}');
  ok(await outcome(D.set(at(intruder, `${room}/viewers/${viewer.uid}`), { at: 1 })) === 'denied', 'live-room.html: nobody can write another viewer\'s viewers/ entry');
  ok(await outcome(D.remove(at(intruder, `${room}/viewers`))) === 'denied', 'live-room.html: nobody else can clear viewers/');

  // The host ends the live: clears the room.
  ok(await outcome(D.remove(at(host, room))) === 'ok', 'the host clears the room when the live ends');
  ok(await D.get(at(host, room)).then(s => !s.exists(), () => false), 'the room is empty afterwards');

  // Other paths keep their rules.
  ok(await outcome(D.set(at(viewer, `presence/${viewer.uid}`), { online: true })) === 'ok', 'presence/{uid}: a Legend still writes their own');
  ok(await outcome(D.set(at(intruder, `presence/${viewer.uid}`), { online: false })) === 'denied', 'presence/{uid}: still nobody else\'s');

  // liveHealth: how well a phone keeps up (services/phone-health.js), private to that person and the host.
  const hr = `liveHealth/${host.uid}`, he = (more = {}) => ({ s: 'ok', role: 'viewer', cams: 1, out: 0, light: false, chg: true, stage: 0, at: D.serverTimestamp(), ...more });
  ok(await outcome(D.set(at(viewer, `${hr}/${viewer.uid}`), he())) === 'ok', 'phone health: a phone reports its own');
  ok(await outcome(D.get(at(host, hr))) === 'ok' && await outcome(D.get(at(viewer, `${hr}/${viewer.uid}`))) === 'ok', 'phone health: the host reads it, and so does that person');
  ok(await outcome(D.get(at(other, hr))) === 'denied' && await outcome(D.get(at(other, `${hr}/${viewer.uid}`))) === 'denied', 'phone health: other viewers can\'t');
  ok(await outcome(D.set(at(intruder, `${hr}/${viewer.uid}`), he({ s: 'bad' }))) === 'denied' && await outcome(D.set(at(host, `${hr}/${viewer.uid}`), he())) === 'denied', 'phone health: nobody writes somebody else\'s, the host neither');
  for (const [bad, why] of [[{ s: 'hot' }, 'an unknown state'], [{ role: 'boss' }, 'an unknown role'], [{ note: 'x' }, 'anything extra'], [{ cams: 'x'.repeat(5000) }, 'text for a number'], [{ at: 5 }, 'a made-up time']])
    ok(await outcome(D.set(at(viewer, `${hr}/${viewer.uid}`), he(bad))) === 'denied', `phone health: ${why} is refused`);
  ok(await outcome(D.remove(at(viewer, `${hr}/${viewer.uid}`))) === 'ok', 'phone health: a phone removes its own');

  for (const db of apps) D.goOffline(db);
  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

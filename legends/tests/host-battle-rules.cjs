/**
 * host-battle-rules.cjs — battles of three or four lives (kind 'hosts', legends/js/services/host-battle.js) against
 * the real Firestore rules, without a browser: who can challenge, answer, start, tap, leave, take somebody out and
 * finish, with every host's record in the same write. And the 1 vs 1 rules can't be used on them.
 * Run: TOOLS_DIR=… node legends/tests/host-battle-rules.cjs   (emulators must be running)
 */
const path = require('path');
const H = require('./harness.cjs');
const NM = path.join(process.env.TOOLS_DIR || '', 'node_modules');
const { initializeApp } = require(`${NM}/firebase/app`);
const { getAuth, connectAuthEmulator, createUserWithEmailAndPassword } = require(`${NM}/firebase/auth`);
const F = require(`${NM}/firebase/firestore`);
F.setLogLevel('silent'); // the denials below are expected
let fails = 0, passes = 0, appN = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (c) passes++; else fails++; };
const RUN = Date.now().toString(36);
const outcome = p => p.then(() => 'ok', e => (e.code === 'permission-denied' ? 'denied' : `${e.code || 'error'}: ${e.message}`));
const yes = async (p, m) => { const r = await outcome(p); ok(r === 'ok', `${m}${r === 'ok' ? '' : ` (${r})`}`); };
const no = async (p, m) => { const r = await outcome(p); ok(r === 'denied', `refused: ${m}${r === 'denied' ? '' : ` (${r})`}`); };

async function user(name) {
  const app = initializeApp({ apiKey: 'demo-key', projectId: 'shadow-nexus-wave', authDomain: 'shadow-nexus-wave.firebaseapp.com', appId: '1:1:web:1' }, `hb${++appN}`);
  const auth = getAuth(app); connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  const db = F.getFirestore(app); F.connectFirestoreEmulator(db, '127.0.0.1', 8080);
  return { db, uid: (await createUserWithEmailAndPassword(auth, `${name.toLowerCase()}${RUN}@test.dev`, 'Legend123!')).user.uid, name };
}
const ref = (u, id) => F.doc(u.db, 'battles', id);
const get = async (u, id) => (await F.getDoc(ref(u, id))).data();
const live = (u, more = {}) => H.adminSet(`liveRooms/${u.uid}`, { hostId: u.uid, hostName: u.name, status: 'live', engine: 'livekit', seats: {}, heartbeatAt: Date.now(), awayAt: 0, ...more });
const num = v => (typeof v === 'number' ? v : 0);
function nextRecord(o = {}, uid, b) {
  const won = b.winner === uid, draw = b.winner === 'draw', inOrder = b.endsAt > num(o.lastAt);
  const streak = !inOrder ? num(o.streak) : won ? num(o.streak) + 1 : draw ? num(o.streak) : 0;
  return { wins: num(o.wins) + (won ? 1 : 0), losses: num(o.losses) + (won || draw ? 0 : 1), draws: num(o.draws) + (draw ? 1 : 0), total: num(o.total) + 1,
    streak, best: Math.max(num(o.best), streak), lastBattle: b.id, lastAt: inOrder ? b.endsAt : num(o.lastAt), updatedAt: F.serverTimestamp() };
}
const doc = (h, others, extra = {}) => ({ kind: 'hosts', a: h.uid, participants: [h, ...others].map(x => x.uid), invited: others.map(x => x.uid), accepted: [], declined: [], removed: [],
  names: {}, avatars: {}, status: 'invited', durationSec: 30, scores: {}, winner: null, round: 1, prev: null, createdAt: F.serverTimestamp(), ...extra });
const challenge = (h, others, extra) => { const r = F.doc(F.collection(h.db, 'battles')); return { id: r.id, p: F.setDoc(r, doc(h, others, extra)) }; };
const answer = (u, id, y, who = u.uid) => F.updateDoc(ref(u, id), y ? { accepted: F.arrayUnion(who), declined: F.arrayRemove(who) } : { declined: F.arrayUnion(who), accepted: F.arrayRemove(who) });
const start = (h, id, who, { ago = 0, ...more } = {}) => { const s = Date.now() - ago; return F.updateDoc(ref(h, id), { status: 'active', participants: who.map(x => x.uid), scores: Object.fromEntries(who.map(x => [x.uid, 0])), startsAt: s, endsAt: s + 30000, ...more }); };
const tap = (v, id, x, n, more = {}) => F.updateDoc(ref(v, id), { [`scores.${x.uid}`]: F.increment(n), tap: x.uid, ...more });
const out = (u, id, x) => F.updateDoc(ref(u, id), { removed: F.arrayUnion(x.uid), out: x.uid, [`scores.${x.uid}`]: F.deleteField() });
const finish = (u, id, tamper = () => {}) => F.runTransaction(u.db, async tx => {
  const b = (await tx.get(ref(u, id))).data(), who = b.participants.filter(x => !b.removed.includes(x)), top = Math.max(...who.map(x => b.scores[x])), tops = who.filter(x => b.scores[x] === top);
  const recs = await Promise.all(who.map(x => tx.get(F.doc(u.db, 'battleStats', x)))), c = { winner: tops.length === 1 ? tops[0] : 'draw', records: {} };
  who.forEach((x, i) => { c.records[x] = nextRecord(recs[i].data(), x, { id, winner: c.winner === 'draw' && !tops.includes(x) ? null : c.winner, endsAt: b.endsAt }); });
  tamper(c);
  tx.update(ref(u, id), { status: 'ended', winner: c.winner, endedAt: F.serverTimestamp() });
  for (const [x, r] of Object.entries(c.records)) tx.set(F.doc(u.db, 'battleStats', x), r);
});
const rec = async u => { const r = await H.adminGet(`battleStats/${u.uid}`); return r ? `${r.wins}-${r.losses}-${r.draws}` : 'none'; };
/** A battle ready to finish: started 26 s ago, 30 s long. */
async function running(h, others, ago = 26000) {
  const c = challenge(h, others); await c.p;
  for (const o of others) await answer(o, c.id, true);
  await start(h, c.id, [h, ...others], { ago }); return c.id;
}
const overIn = async (u, id) => new Promise(r => get(u, id).then(b => setTimeout(r, Math.max(0, b.endsAt - Date.now()) + 300)));

(async () => {
  await H.resetEmulators();
  const [a, b, c, d, v, x] = [await user('Ann'), await user('Ben'), await user('Cat'), await user('Dan'), await user('Vic'), await user('Xed')];
  await Promise.all([a, b, c, d].map(u => live(u)));

  let q = challenge(a, [b, c, d]); await yes(q.p, 'a live host challenges three others'); const id = q.id;
  await no(challenge(v, [b, c]).p, 'a challenge from someone who isn\'t live');
  await no(challenge(a, [b, b]).p, 'the same host twice');
  await no(challenge(a, [a, b]).p, 'challenging yourself');
  await no(challenge(a, [b, c, d, x]).p, 'five hosts');
  await no(challenge(a, [b, c], { accepted: [b.uid] }).p, 'answering for them');
  await no(challenge(a, [b, c], { status: 'active' }).p, 'starting without asking');
  await no(challenge(a, [b, c], { durationSec: 5 }).p, 'a 5-second battle');
  await no(challenge(a, [b, c], { a: b.uid }).p, 'in someone else\'s name');

  await yes(answer(b, id, true), 'a challenged host accepts');
  await no(answer(a, id, true, c.uid), 'the challenger accepting for them');
  await no(answer(v, id, true), 'an answer from someone not challenged');
  await no(start(a, id, [a, b, c]), 'starting with a host who didn\'t accept');
  await no(start(b, id, [a, b]), 'somebody else starting it');
  await no(start(a, id, [a]), 'starting alone');
  await no(start(a, id, [a, b], { scores: { [a.uid]: 50, [b.uid]: 0 } }), 'starting with points');
  await no(start(a, id, [a, b], { endsAt: Date.now() + 9e5 }), 'a different length');
  await no(F.updateDoc(ref(b, id), { status: 'cancelled' }), 'a challenged host cancelling the challenge');
  await yes(answer(c, id, true), 'another accepts'); await yes(answer(d, id, true), 'and the third');
  await yes(answer(d, id, false), 'who changes their mind'); await yes(answer(d, id, true), 'and again');
  await yes(start(a, id, [a, b, c, d], { ago: 26000 }), 'it starts with all four');
  await no(answer(d, id, false), 'answering once it runs');

  await yes(tap(v, id, b, 25), 'a viewer taps for a host'); await yes(tap(v, id, a, 10), 'and for another'); await yes(tap(x, id, c, 25), 'another viewer too');
  await no(tap(v, id, b, 26), 'more than 25 in a write'); await no(tap(v, id, b, -5), 'taking points away'); await no(tap(v, id, b, 1.5), 'half a point');
  await no(tap(v, id, x, 5), 'tapping for someone not in it');
  await no(tap(v, id, b, 5, { [`scores.${a.uid}`]: 0 }), 'changing two scores at once');
  await no(tap(v, id, b, 5, { winner: b.uid }), 'naming the winner with a tap');
  await no(F.updateDoc(ref(b, id), { status: 'cancelled' }), 'one of four ending it for everybody');
  await no(F.updateDoc(ref(v, id), { scoreA: F.increment(5) }), 'the 1 vs 1 way of scoring');
  await no(out(b, id, c), 'taking out a host whose live is on');
  await no(out(v, id, d), 'a viewer taking somebody out');
  await yes(out(d, id, d), 'a host leaves'); await no(tap(v, id, d, 5), 'tapping for them now'); await no(out(d, id, c), 'and them taking part afterwards');
  await no(finish(d, id), 'and finishing it');
  await overIn(a, id);
  await no(finish(a, id, z => { z.winner = a.uid; }), 'the wrong winner');
  await no(finish(b, id, z => { delete z.records[a.uid]; }), 'leaving out somebody\'s loss');
  await no(finish(a, id, z => { z.records[a.uid].wins = 9; }), 'a made-up record');
  await no(finish(v, id), 'a viewer finishing it');
  await yes(finish(b, id), 'any host still in it finishes it');
  ok((await get(a, id)).winner === 'draw' && await rec(b) === '0-0-1' && await rec(c) === '0-0-1' && await rec(a) === '0-1-0' && await rec(d) === 'none', `a shared top is a draw for them, a loss for the rest, nothing for who left (${await rec(b)}, ${await rec(c)}, ${await rec(a)}, ${await rec(d)})`);
  await no(finish(c, id), 'finishing it twice');
  await no(F.setDoc(F.doc(a.db, 'battleStats', a.uid), nextRecord({ losses: 1, total: 1 }, a.uid, { id, winner: a.uid, endsAt: Date.now() })), 'a record changed on its own');

  const two = await running(a, [b, c, d]); await tap(v, two, d, 3); await tap(v, two, a, 2); await overIn(a, two);
  await yes(finish(a, two), 'four finish'); ok((await get(a, two)).winner === d.uid && await rec(d) === '1-0-0' && await rec(a) === '0-2-0', 'the most taps wins');

  const three = await running(a, [b, c], 0);
  await H.adminPatch(`liveRooms/${a.uid}`, { status: 'ended' });
  await yes(out(b, three, a), 'the challenger\'s live is over: another host takes them out');
  await no(out(b, three, c), 'taking out the last but one'); await yes(F.updateDoc(ref(c, three), { status: 'cancelled' }), 'with two left, one of them ends it');
  await live(a); await live(c, { awayAt: Date.now() - 50000 });
  const four = await running(a, [b, c], 0); await yes(out(b, four, c), 'a phone that has been away too long is taken out');
  await yes(F.updateDoc(ref(a, four), { status: 'cancelled' }), 'the challenger ends it');

  const duel = F.doc(F.collection(a.db, 'battles'));
  await yes(F.setDoc(duel, { kind: 'duel', a: a.uid, b: b.uid, participants: [a.uid, b.uid], status: 'invited', durationSec: 60, scoreA: 0, scoreB: 0, winner: null }), '1 vs 1 as before: the challenge');
  const s = Date.now(); await yes(F.updateDoc(ref(b, duel.id), { status: 'active', acceptedAt: F.serverTimestamp(), startsAt: s, endsAt: s + 60000 }), 'accepted');
  await yes(F.updateDoc(ref(v, duel.id), { scoreA: F.increment(5) }), 'and tapped');
  console.log(`\n${passes} passed, ${fails} failed`); process.exit(fails ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(1); });

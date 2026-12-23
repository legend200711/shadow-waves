/**
 * guest-battle-rules.cjs — HOST VS GUESTS battles against the real Firestore rules, without a
 * browser (LEGENDS_GUEST_BATTLES.md). Through the Firebase SDK, as separate signed-in Legends
 * (a host, five guests on the host's stage, a viewer who isn't on stage), with the same writes
 * the app makes (legends/js/services/guest-battle.js, battle-session.js finalizeStageBattle):
 *   invitations (who can be invited, at most 5, nobody answers for anyone else), the start (only
 *   guests who accepted and are on stage, the host only if they battle), taps, taking someone
 *   out, the finish with every remaining competitor's record in the same write (exactly the
 *   result: win, draw at a shared top, loss; nothing for a host who only hosts or for someone
 *   taken out), a competitor finishing when the host's phone doesn't, streaks over several
 *   battles, cancelling, and the plain stage battles and their rules unchanged.
 * Battles start 26 s in the past with a 30 s length, so each finishes within seconds while the
 * rules see an ordinary battle.
 * Run: TOOLS_DIR=… node legends/tests/guest-battle-rules.cjs   (emulators must be running)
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
const CONFIG = { apiKey: 'demo-key', projectId: 'shadow-nexus-wave', authDomain: 'shadow-nexus-wave.firebaseapp.com', appId: '1:1:web:1' };
const wait = ms => new Promise(r => setTimeout(r, ms));
const outcome = p => p.then(() => 'ok', e => (e.code === 'permission-denied' ? 'denied' : `${e.code || 'error'}: ${e.message}`));
const RUN = Date.now().toString(36);
let appN = 0;

async function user(name) {
  const app = initializeApp(CONFIG, `gb${++appN}`);
  const auth = getAuth(app); connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  const db = F.getFirestore(app); F.connectFirestoreEmulator(db, '127.0.0.1', 8080);
  const cred = await createUserWithEmailAndPassword(auth, `${name.toLowerCase()}${RUN}@test.dev`, 'Legend123!');
  return { app, db, uid: cred.user.uid, name };
}
const battle = (u, id) => F.doc(u.db, 'battles', id);
const room = (u, host) => F.doc(u.db, 'liveRooms', host);
const recRef = (u, uid) => F.doc(u.db, 'battleStats', uid, 'modes', 'guests');
const TEAMS = ['t0', 't1', 't2', 't3', 't4', 't5'];

/* The app's own steps, written out (legends/js/services/battles.js, battle-session.js). */
function winnerOf(scores = {}) {
  const e = Object.entries(scores);
  if (!e.length) return 'draw';
  const top = Math.max(...e.map(([, v]) => v || 0));
  const lead = e.filter(([, v]) => (v || 0) === top);
  return lead.length === 1 ? lead[0][0] : 'draw';
}
const num = v => (typeof v === 'number' ? v : 0);
function nextRecord(o = {}, uid, b) {
  const won = b.winner === uid, draw = b.winner === 'draw', lost = !won && !draw;
  const inOrder = b.endsAt > num(o.lastAt);
  const streak = !inOrder ? num(o.streak) : won ? num(o.streak) + 1 : lost ? 0 : num(o.streak);
  return { wins: num(o.wins) + (won ? 1 : 0), losses: num(o.losses) + (lost ? 1 : 0), draws: num(o.draws) + (draw ? 1 : 0), total: num(o.total) + 1,
    streak, best: Math.max(num(o.best), streak), lastBattle: b.id, lastAt: inOrder ? b.endsAt : num(o.lastAt), updatedAt: F.serverTimestamp() };
}

/* Invitations, as createLobby does (with the room's pointer in the same write). */
async function lobby(h, invited, { hostPlays = false, durationSec = 30, extra = {}, names = true } = {}) {
  const ref = F.doc(F.collection(h.db, 'battles'));
  const data = { kind: 'stage', mode: 'guests', format: 'ffa', room: h.uid, a: h.uid, status: 'invited',
    invited, accepted: [], declined: [], hostPlays, durationSec,
    names: names ? Object.fromEntries([h.uid, ...invited].map(u => [u, 'Legend'])) : {}, avatars: {}, round: 1,
    createdAt: F.serverTimestamp(), updatedAt: F.serverTimestamp(), ...extra };
  const batch = F.writeBatch(h.db);
  batch.set(ref, data);
  batch.update(room(h, h.uid), { battleLobby: ref.id });
  const r = await outcome(batch.commit());
  return { r, id: ref.id };
}
const answer = (g, id, yes) => outcome(F.updateDoc(battle(g, id), yes
  ? { accepted: F.arrayUnion(g.uid), declined: F.arrayRemove(g.uid) }
  : { declined: F.arrayUnion(g.uid), accepted: F.arrayRemove(g.uid) }));
const get = async (u, id) => (await F.getDoc(battle(u, id))).data();

/* The start, as startGuestBattle does: everyone alone, t0… in order, at zero. */
async function start(h, id, participants, { ago = 26000, tamper = null } = {}) {
  const b = await get(h, id);
  const teamOf = Object.fromEntries(participants.map((u, i) => [u, TEAMS[i]]));
  const startsAt = Date.now() - ago;
  const ch = { status: 'active', participants, teamOf, teams: participants.length,
    points: Object.fromEntries(participants.map(u => [u, 0])), scores: Object.fromEntries(participants.map(u => [teamOf[u], 0])),
    startsAt, endsAt: startsAt + b.durationSec * 1000, winner: null, startedAt: F.serverTimestamp() };
  tamper?.(ch);
  const batch = F.writeBatch(h.db);
  batch.update(battle(h, id), ch);
  batch.update(room(h, h.uid), { battleId: id, battleKind: 'stage', battleLobby: null });
  return outcome(batch.commit());
}
/* A viewer's taps on one competitor (stageFlame's write). */
async function tap(v, id, uid, n) {
  const b = await get(v, id);
  return outcome(F.updateDoc(battle(v, id), { [`points.${uid}`]: F.increment(n), [`scores.${b.teamOf[uid]}`]: F.increment(n), tap: uid }));
}
const takeOut = async (h, id, uid) => {
  const b = await get(h, id);
  return outcome(F.updateDoc(battle(h, id), { removed: F.arrayUnion(uid), [`scores.${b.teamOf[uid]}`]: F.deleteField(), out: uid }));
};
/* The finish, as finalizeStageBattle does; tamper(ctx) changes what is written. */
function finish(u, id, tamper = null) {
  return outcome(F.runTransaction(u.db, async tx => {
    const s = await tx.get(battle(u, id));
    const b = s.data();
    if (b.status !== 'active') return;
    const out = new Set(b.removed || []);
    const who = b.participants.filter(x => !out.has(x));
    const recs = await Promise.all(who.map(x => tx.get(recRef(u, x))));
    const winner = winnerOf(b.scores);
    const top = Math.max(0, ...who.map(x => b.scores[b.teamOf[x]] || 0));
    const ctx = { b, winner, records: {}, skip: new Set() };
    who.forEach((x, i) => {
      const mine = b.scores[b.teamOf[x]] || 0;
      const result = winner === b.teamOf[x] ? x : winner === 'draw' && mine === top ? 'draw' : null;
      ctx.records[x] = nextRecord(recs[i].exists() ? recs[i].data() : {}, x, { id, winner: result, endsAt: b.endsAt });
    });
    tamper?.(ctx);
    for (const [x, r] of Object.entries(ctx.records)) if (!ctx.skip.has(x)) tx.set(recRef(u, x), r);
    tx.update(battle(u, id), { status: 'ended', winner: ctx.winner, endedAt: F.serverTimestamp() });
  }));
}
const rec = async uid => (await H.adminGet(`battleStats/${uid}/modes/guests`)) || null;
const short = r => (r ? `${r.wins}W ${r.losses}L ${r.draws}D, streak ${r.streak}, best ${r.best}` : 'none');
const untilEnd = async (u, id, plus = 0) => { const b = await get(u, id); const t = b.endsAt + plus - Date.now(); if (t > 0) await wait(t + 300); };

(async () => {
  const host = await user('Host'), viewer = await user('Viewer');
  const G = [];
  for (let i = 1; i <= 5; i++) G.push(await user(`Guest${i}`));
  const [g1, g2, g3, g4, g5] = G;
  // The host's live with four guests on stage (guest 5 is in the live but not on stage yet).
  const seats = Object.fromEntries(G.slice(0, 4).map((g, i) => [g.uid, { name: g.name, avatar: '', slot: i + 1, joinedAt: Date.now() }]));
  await H.adminSet(`liveRooms/${host.uid}`, { hostId: host.uid, hostName: 'Host', status: 'live', engine: 'livekit', seats });

  /* ── Invitations ── */
  let L = await lobby(host, [g1.uid, g2.uid, g3.uid]);
  ok(L.r === 'ok', `the host invites three guests on their stage (${L.r})`);
  const id1 = L.id;
  ok((await H.adminGet(`liveRooms/${host.uid}`)).battleLobby === id1, 'the live points at the invitations (battleLobby), in the same write');
  ok((await lobby(host, [g1.uid, g5.uid])).r === 'denied', 'refused: inviting someone who isn\'t on stage');
  ok((await lobby(host, [g1.uid, host.uid])).r === 'denied', 'refused: the host inviting themself');
  ok((await lobby(host, [g1.uid, g1.uid])).r === 'denied', 'refused: the same guest twice');
  ok((await lobby(host, [])).r === 'denied', 'refused: no guest');
  ok((await lobby(host, [g1.uid], { extra: { accepted: [g1.uid] } })).r === 'denied', 'refused: invitations that start out accepted');
  ok((await lobby(host, [g1.uid], { extra: { status: 'active' } })).r === 'denied', 'refused: a guest battle that skips the invitations (status active)');
  ok((await lobby(host, [g1.uid], { extra: { participants: [host.uid, g1.uid] } })).r === 'denied', 'refused: invitations with competitors already set');
  ok((await lobby(host, [g1.uid], { durationSec: 5 })).r === 'denied', 'refused: a 5-second battle');
  ok((await lobby(g1, [g2.uid])).r === 'denied', 'refused: a guest sending invitations for a live that isn\'t theirs');
  // Six people invited: add a fifth guest to the stage first, then try a sixth uid.
  const plain = F.doc(F.collection(host.db, 'battles'));
  ok(await outcome(F.setDoc(plain, { kind: 'stage', mode: 'guests', room: host.uid, a: host.uid, participants: [host.uid, g1.uid], format: 'ffa',
    teamOf: { [host.uid]: 't0', [g1.uid]: 't1' }, teams: 2, names: {}, avatars: {}, status: 'active', durationSec: 60, startsAt: Date.now() + 5000, endsAt: Date.now() + 65000, round: 1,
    points: { [host.uid]: 0, [g1.uid]: 0 }, scores: { t0: 0, t1: 0 }, winner: null })) === 'denied', 'refused: a guest battle created as a plain stage battle (no invitations)');
  const team = F.doc(F.collection(host.db, 'battles'));
  ok(await outcome(F.setDoc(team, { kind: 'stage', room: host.uid, a: host.uid, participants: [g1.uid, g2.uid], format: '1v1',
    teamOf: { [g1.uid]: 't0', [g2.uid]: 't1' }, teams: 2, names: {}, avatars: {}, status: 'active', durationSec: 60, startsAt: Date.now() + 5000, endsAt: Date.now() + 65000, round: 1,
    points: { [g1.uid]: 0, [g2.uid]: 0 }, scores: { t0: 0, t1: 0 }, winner: null })) === 'ok', 'a plain stage battle (1 vs 1) still starts as before');
  ok(await outcome(F.updateDoc(team, { status: 'cancelled', endedAt: F.serverTimestamp() })) === 'ok', '… and the host can still end it early');

  /* ── Answers ── */
  ok(await answer(g1, id1, true) === 'ok', 'guest 1 accepts');
  ok(await answer(g2, id1, false) === 'ok', 'guest 2 declines');
  ok(await answer(viewer, id1, true) === 'denied', 'refused: someone who wasn\'t invited accepting');
  ok(await outcome(F.updateDoc(battle(g3, id1), { accepted: F.arrayUnion(g3.uid, g2.uid) })) === 'denied', 'refused: a guest accepting for another guest too');
  ok(await outcome(F.updateDoc(battle(g3, id1), { accepted: F.arrayUnion(g3.uid), hostPlays: true })) === 'denied', 'refused: a guest changing the settings with their answer');
  ok(await outcome(F.updateDoc(battle(g3, id1), { accepted: F.arrayUnion(g3.uid), declined: F.arrayUnion(g3.uid) })) === 'denied', 'refused: accepting and declining at once');
  ok(await outcome(F.updateDoc(battle(host, id1), { accepted: F.arrayUnion(g3.uid) })) === 'denied', 'refused: the host answering for a guest');
  ok(await answer(g2, id1, true) === 'ok' && await answer(g2, id1, false) === 'ok', 'guest 2 changes their mind and back (decline stays possible until the start)');
  let b = await get(host, id1);
  ok(b.accepted.join() === g1.uid && b.declined.join() === g2.uid && b.status === 'invited', 'the invitation shows: guest 1 accepted, guest 2 declined, guest 3 waiting');

  /* ── The host changes the invitations ── */
  ok(await outcome(F.updateDoc(battle(host, id1), { invited: F.arrayRemove(g2.uid), accepted: F.arrayRemove(g2.uid), declined: F.arrayRemove(g2.uid), updatedAt: F.serverTimestamp() })) === 'ok', 'the host withdraws the guest who declined (they stay on stage)');
  ok(await outcome(F.updateDoc(battle(host, id1), { invited: F.arrayUnion(g4.uid), declined: F.arrayRemove(g4.uid), [`names.${g4.uid}`]: 'Guest4', updatedAt: F.serverTimestamp() })) === 'ok', 'the host invites guest 4 in their place');
  ok(await outcome(F.updateDoc(battle(host, id1), { invited: F.arrayUnion(g5.uid), updatedAt: F.serverTimestamp() })) === 'denied', 'refused: inviting someone who isn\'t on stage');
  ok(await outcome(F.updateDoc(battle(host, id1), { hostPlays: true, durationSec: 180, updatedAt: F.serverTimestamp() })) === 'ok'
    && await outcome(F.updateDoc(battle(host, id1), { hostPlays: false, durationSec: 30, updatedAt: F.serverTimestamp() })) === 'ok', 'the host switches to battling and back, and changes the length');
  ok(await outcome(F.updateDoc(battle(host, id1), { status: 'active' })) === 'denied', 'refused: a start that sets nothing up');
  await H.adminSet(`liveRooms/${host.uid}`, { hostId: host.uid, hostName: 'Host', status: 'live', engine: 'livekit', battleLobby: id1,
    seats: { ...seats, [g5.uid]: { name: 'Guest5', avatar: '', slot: 5, joinedAt: Date.now() } } });
  ok(await outcome(F.updateDoc(battle(host, id1), { invited: F.arrayUnion(g5.uid, g2.uid), updatedAt: F.serverTimestamp() })) === 'ok', 'with guest 5 on stage, the host has five guests invited');
  ok(await outcome(F.updateDoc(battle(host, id1), { invited: F.arrayUnion(viewer.uid), updatedAt: F.serverTimestamp() })) === 'denied', 'refused: a sixth guest');

  /* ── The start ── */
  ok(await answer(g4, id1, true) === 'ok', 'guest 4 accepts (guests 2, 3 and 5 haven\'t answered)');
  ok(await start(host, id1, [g1.uid, g3.uid]) === 'denied', 'refused: starting with a guest who hasn\'t accepted');
  ok(await start(host, id1, [host.uid, g1.uid, g4.uid]) === 'denied', 'refused: the host in it when they chose only to host');
  ok(await start(g1, id1, [g1.uid, g4.uid]) === 'denied', 'refused: a guest starting it');
  ok(await start(host, id1, [g1.uid, g4.uid], { tamper: ch => { ch.points[g1.uid] = 10; } }) === 'denied', 'refused: starting with points already given');
  ok(await start(host, id1, [g1.uid, g4.uid], { tamper: ch => { ch.teamOf[g4.uid] = 't0'; ch.scores = { t0: 0 }; ch.teams = 1; } }) === 'denied', 'refused: two competitors on one team');
  ok(await start(host, id1, [g1.uid, g4.uid]) === 'ok', 'the host (only hosting) starts with the two guests who accepted');
  const r1 = await H.adminGet(`liveRooms/${host.uid}`);
  ok(r1.battleId === id1 && !r1.battleLobby && r1.status === 'live' && Object.keys(r1.seats).length === 5, 'the live shows the battle; the live and all five seats are untouched');
  ok(await answer(g3, id1, true) === 'denied', 'refused: accepting once it has started');
  ok(await outcome(F.updateDoc(battle(host, id1), { invited: F.arrayUnion(viewer.uid) })) === 'denied', 'refused: changing the invitations once it has started');

  /* ── During the battle ── */
  ok(await tap(viewer, id1, g1.uid, 3) === 'ok' && await tap(viewer, id1, g4.uid, 1) === 'ok', 'a viewer taps: guest 1 three times, guest 4 once');
  ok(await tap(viewer, id1, g2.uid, 1).catch(() => 'denied') !== 'ok', 'refused: taps for someone not in it');
  ok(await finish(host, id1, c => { c.skip = new Set(Object.keys(c.records)); }) === 'denied', 'refused: the host finishing without the records');
  ok(await finish(host, id1, c => { c.skip.add(g4.uid); }) === 'denied', 'refused: finishing with one competitor\'s record left out');
  ok(await finish(host, id1, c => { c.winner = 't1'; c.records[g4.uid] = nextRecord({}, g4.uid, { id: id1, winner: g4.uid, endsAt: c.b.endsAt }); c.records[g1.uid] = nextRecord({}, g1.uid, { id: id1, winner: null, endsAt: c.b.endsAt }); }) === 'denied', 'refused: the wrong winner (with records to match)');
  ok(await finish(host, id1, c => { c.records[g4.uid] = nextRecord({}, g4.uid, { id: id1, winner: 'draw', endsAt: c.b.endsAt }); }) === 'denied', 'refused: a draw in the loser\'s record');
  ok(await finish(host, id1, c => { c.records[g1.uid].wins = 2; }) === 'denied', 'refused: an extra win');
  ok(await finish(host, id1, c => { c.records[host.uid] = nextRecord({}, host.uid, { id: id1, winner: null, endsAt: c.b.endsAt }); }) === 'denied', 'refused: a record for the host who only hosts');
  ok(await outcome(F.setDoc(recRef(g1, g1.uid), nextRecord({}, g1.uid, { id: id1, winner: g1.uid, endsAt: (await get(g1, id1)).endsAt }))) === 'denied', 'refused: a record written on its own');
  ok(await finish(g1, id1) === 'denied', 'refused: a competitor finishing before the last taps are in, while the host can');
  await untilEnd(host, id1, -1800);
  ok(await finish(host, id1) === 'ok', 'the host finishes it with both records in the same write');
  b = await get(host, id1);
  ok(b.status === 'ended' && b.winner === b.teamOf[g1.uid], 'guest 1 wins on taps (3 to 1)');
  let R1 = await rec(g1.uid), R4 = await rec(g4.uid);
  ok(R1 && R1.wins === 1 && R1.losses === 0 && R1.streak === 1 && R1.best === 1 && R1.total === 1, `guest 1: a win, streak 1 (${short(R1)})`);
  ok(R4 && R4.wins === 0 && R4.losses === 1 && R4.streak === 0 && R4.total === 1, `guest 4: a loss (${short(R4)})`);
  ok(!(await rec(host.uid)), 'the host, who only hosted, has no Host vs Guests record');
  ok(!(await H.adminGet(`battleStats/${host.uid}`)) && !(await H.adminGet(`battleStats/${g1.uid}`)), 'nobody\'s Host vs Host record was touched');
  ok(await finish(host, id1) === 'ok' && (await rec(g1.uid)).total === 1, 'finishing again changes nothing (counted once)');
  ok(await outcome(F.setDoc(recRef(g1, g1.uid), nextRecord(R1, g1.uid, { id: id1, winner: g1.uid, endsAt: b.endsAt + 1 }))) === 'denied', 'refused: counting the same battle again later');
  ok(await outcome(F.deleteDoc(recRef(g4, g4.uid))) === 'denied', 'refused: deleting a record');
  ok(await outcome(F.updateDoc(room(host, host.uid), { battleId: null, battleKind: null })) === 'ok', 'the host takes the results off the live (Just hang out)');

  /* ── The host battles too, with five guests; one is taken out; a competitor finishes ── */
  L = await lobby(host, G.map(g => g.uid), { hostPlays: true });
  ok(L.r === 'ok', 'the host invites all five guests and battles too');
  const id2 = L.id;
  for (const g of G) ok(await answer(g, id2, true) === 'ok', `${g.name} accepts`);
  ok(await start(host, id2, [g1.uid, g2.uid, g3.uid, g4.uid, g5.uid]) === 'denied', 'refused: leaving the host out when they chose to battle');
  ok(await start(host, id2, [host.uid, ...G.map(g => g.uid)], { ago: 24000 }) === 'ok', 'six competitors start: the host and five guests');
  ok(await tap(viewer, id2, host.uid, 4) === 'ok' && await tap(viewer, id2, g2.uid, 4) === 'ok' && await tap(viewer, id2, g3.uid, 9) === 'ok' && await tap(viewer, id2, g5.uid, 1) === 'ok', 'taps: guest 3 nine, the host four, guest 2 four, guest 5 one');
  ok(await takeOut(g1, id2, g2.uid) === 'denied', 'refused: a guest taking someone out');
  ok(await outcome(F.updateDoc(battle(host, id2), { removed: F.arrayUnion(g3.uid), out: g3.uid })) === 'denied', 'refused: taking someone out but leaving their score in');
  ok(await takeOut(host, id2, g3.uid) === 'ok', 'the host takes guest 3 (the leader) out');
  ok(await tap(viewer, id2, g3.uid, 1) !== 'ok', 'refused: taps for someone taken out');
  b = await get(host, id2);
  ok(b.removed.join() === g3.uid && !(b.teamOf[g3.uid] in b.scores) && b.points[g3.uid] === 9 && b.status === 'active', 'guest 3 is out: their score left the scores (their taps stay on show), the battle carries on');
  ok(await finish(host, id2, c => { c.records[g3.uid] = nextRecord({}, g3.uid, { id: id2, winner: null, endsAt: c.b.endsAt }); }) === 'denied', 'refused: a record for someone taken out');
  await untilEnd(host, id2, 2300);
  ok(await finish(g3, id2) === 'denied', 'refused: finishing by someone taken out');
  ok(await takeOut(host, id2, g5.uid) === 'denied', 'refused: taking someone out after the time is up');
  ok(await finish(g2, id2) === 'ok', 'a competitor\'s phone finishes it (the host\'s didn\'t), with every record');
  b = await get(host, id2);
  ok(b.winner === 'draw', 'the host and guest 2 share the top (4 each): a draw');
  const [Rh, R2, R3] = [await rec(host.uid), await rec(g2.uid), await rec(g3.uid)];
  let R5 = await rec(g5.uid);
  R1 = await rec(g1.uid); R4 = await rec(g4.uid);
  ok(Rh && Rh.draws === 1 && Rh.total === 1 && Rh.streak === 0, `the host, who battled: a draw in their own record (${short(Rh)})`);
  ok(R2 && R2.draws === 1 && R2.losses === 0, `guest 2: a draw (${short(R2)})`);
  ok(R5 && R5.losses === 1 && R5.draws === 0, `guest 5: a loss (${short(R5)})`);
  ok(R1.wins === 1 && R1.losses === 1 && R1.streak === 0 && R1.best === 1 && R1.total === 2, `guest 1 (no taps): a loss; streak back to 0, best kept at 1 (${short(R1)})`);
  ok(R4.losses === 2 && R4.total === 2, `guest 4: a second loss (${short(R4)})`);
  ok(!R3, 'guest 3, taken out, has no result');

  /* ── Streaks: guest 4 wins, draws, wins; then loses ── */
  const quick = async (players, taps, label) => {
    const l = await lobby(host, players.filter(u => u !== host.uid), { hostPlays: players.includes(host.uid) });
    for (const u of players) if (u !== host.uid) await answer(G.find(g => g.uid === u), l.id, true);
    const s = await start(host, l.id, players);
    for (const [u, n] of taps) await tap(viewer, l.id, u, n);
    await untilEnd(host, l.id, -1800);
    const f = await finish(host, l.id);
    ok(l.r === 'ok' && s === 'ok' && f === 'ok', `${label}: invitations, start and finish`);
    return l.id;
  };
  await quick([g4.uid, g5.uid], [[g4.uid, 2]], 'guest 4 beats guest 5');
  R4 = await rec(g4.uid);
  ok(R4.wins === 1 && R4.streak === 1 && R4.best === 1, `guest 4: a win, streak 1 (${short(R4)})`);
  await quick([g4.uid, g5.uid], [[g4.uid, 2], [g5.uid, 2]], 'guest 4 and guest 5 tie');
  R4 = await rec(g4.uid);
  ok(R4.draws === 1 && R4.streak === 1, `guest 4: a draw leaves the streak at 1 (${short(R4)})`);
  await quick([g4.uid, g1.uid, g2.uid], [[g4.uid, 3], [g1.uid, 1]], 'guest 4 beats guests 1 and 2');
  R4 = await rec(g4.uid);
  ok(R4.wins === 2 && R4.streak === 2 && R4.best === 2, `guest 4: two wins in a row, best 2 (${short(R4)})`);
  await quick([g4.uid, g5.uid], [[g5.uid, 1]], 'guest 5 beats guest 4');
  R4 = await rec(g4.uid); R5 = await rec(g5.uid);
  ok(R4.streak === 0 && R4.best === 2 && R4.losses === 3 && R4.total === 6, `guest 4: a loss puts the streak back to 0, best stays 2 (${short(R4)})`);
  ok(R5.wins === 1 && R5.streak === 1, `guest 5: a win, streak 1 (${short(R5)})`);

  /* ── Cancelling ── */
  L = await lobby(host, [g1.uid, g2.uid]);
  ok(await outcome(F.updateDoc(battle(g1, L.id), { status: 'cancelled', endedAt: F.serverTimestamp() })) === 'denied', 'refused: a guest withdrawing the invitations');
  const cb = F.writeBatch(host.db);
  cb.update(battle(host, L.id), { status: 'cancelled', endedAt: F.serverTimestamp() });
  cb.update(room(host, host.uid), { battleLobby: null });
  ok(await outcome(cb.commit()) === 'ok', 'the host withdraws the invitations (and the live\'s pointer) in one write');
  ok(await answer(g1, L.id, true) === 'denied', 'refused: accepting withdrawn invitations');
  L = await lobby(host, [g1.uid, g2.uid]);
  await answer(g1, L.id, true); await answer(g2, L.id, true);
  const before2 = await rec(g2.uid);
  await start(host, L.id, [g1.uid, g2.uid], { ago: -5000 }); // a 5-second countdown, as the app's
  ok(await tap(viewer, L.id, g1.uid, 2) === 'denied', 'refused: taps during the countdown, as in every battle');
  ok(await outcome(F.updateDoc(battle(host, L.id), { status: 'cancelled', endedAt: F.serverTimestamp() })) === 'ok', 'the host ends a running battle early (no winner)');
  ok(await finish(host, L.id) === 'ok' && (await get(host, L.id)).status === 'cancelled' && (await rec(g2.uid)).total === before2.total, 'an ended-early battle counts in nobody\'s record');
  ok((await H.adminGet(`liveRooms/${host.uid}`)).status === 'live', 'the live is still live after everything');

  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

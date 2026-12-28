/**
 * host-battle.js — a battle between two to four LIVES, everyone for themselves (battles/{id}, kind 'hosts').
 * Two lives alone battle as before (kind 'duel', services/battles.js); this is for three or four.
 *
 *   invited   one host challenges two or three others; each accepts or declines on their own phone
 *   active    the challenger's phone starts it, with everybody who accepted (it can go on with two)
 *   ended     time is up: the most taps wins; every host's Host vs Host record counts it in the same write
 *   cancelled ended early, or too few hosts were left
 *
 * Every host keeps their own live and viewers: a battle only adds a pointer (battleId, battleKind 'hosts') to
 * each live, written by its own host's phone. A host who leaves, or whose live ends, is out (`removed`) and the
 * others play on while two are left. Only taps score: scores = { hostUid: taps }.
 */
import { db } from '../core/firebase.js';
import { doc, collection, setDoc, getDoc, updateDoc, serverTimestamp, runTransaction, increment, arrayUnion, arrayRemove, deleteField } from '../core/fb.js';
import { COL, APP } from '../core/config.js';
import { store } from '../core/store.js';
import { requireFeature } from './platform.js';
import { serverNow, startClock } from '../core/clock.js';
import { notify } from './notifications.js';
import { battleRef, recordRef, nextRecord, battleRunning, roomLive, unlinkRoom, PREP_SECONDS } from './battles.js';

const roomRef = uid => doc(db, COL.liveRooms, uid);
export const KIND = 'hosts';
export const MAX_HOSTS = 4;
/** Invitations nobody answered are over after this long. */
export const INVITE_MS = 10 * 60000;
export const COLORS = ['#2f8cff', '#ff5a8a', '#ffb02e', '#2fd08a'];

const no = m => Object.assign(new Error('busy'), { userMessage: m });
const ms = t => (t && typeof t.toMillis === 'function' ? t.toMillis() : typeof t === 'number' ? t : null);
export const isHostBattle = b => !!b && b.kind === KIND;
/** Still in it: battling, and neither left nor gone. */
export const stillIn = b => (b?.participants || []).filter(u => !(b.removed || []).includes(u));
export const answerOf = (b, uid) => (b.accepted.includes(uid) ? 'accepted' : b.declined.includes(uid) ? 'declined' : b.invited.includes(uid) ? 'pending' : null);
export const isOpen = b => isHostBattle(b) && b.status === 'invited' && (ms(b.createdAt) === null || serverNow() - ms(b.createdAt) < INVITE_MS);

/** Everyone still in it, the most taps first: [{ uid, name, avatar, color, score, place }] (a shared score shares the place). */
export function standings(b) {
  const all = stillIn(b).map(uid => ({ uid, name: b.names?.[uid] || 'Legend', avatar: b.avatars?.[uid] || '', color: COLORS[b.participants.indexOf(uid)] || COLORS[0], score: b.scores?.[uid] || 0 }));
  return all.map(x => ({ ...x, place: 1 + all.filter(y => y.score > x.score).length })).sort((x, y) => x.place - y.place);
}
export function winnerOf(b) {
  const top = standings(b).filter(x => x.place === 1);
  return top.length === 1 ? top[0].uid : 'draw';
}

/** Challenges two or three other lives. rooms: [{ hostId, hostName, hostAvatar }]. Returns the battle's id. */
export async function inviteHosts(rooms, durationSec = APP.battleSeconds, { round = 1, prev = null, atLeast = 2 } = {}) {
  requireFeature('battles');
  startClock();
  const { user, profile } = store.get(), me = user.uid;
  if (rooms.length < atLeast || rooms.length > MAX_HOSTS - 1) throw no('Pick 2 or 3 other hosts.');
  const [mine, ...theirs] = (await Promise.all([me, ...rooms.map(r => r.hostId)].map(u => getDoc(roomRef(u))))).map(s => (s.exists() ? s.data() : null));
  const ids = rooms.map(r => r.hostId), nameOf = i => theirs[i]?.hostName || rooms[i].hostName || 'This Legend';
  if (mine?.link?.uid && !ids.includes(mine.link.uid)) throw no('End your current live co-host first, or add them to the battle.');
  if (await battleRunning(mine?.battleId)) throw no('Finish the battle on your live first.');
  for (const [i, r] of theirs.entries()) {
    if (!roomLive(r)) throw no(`${nameOf(i)} is no longer live.`);
    if (r.link?.uid && r.link.uid !== me && !ids.includes(r.link.uid)) throw no(`${nameOf(i)} is co-hosting with another live.`);
    if (await battleRunning(r.battleId)) throw no(`${nameOf(i)} is already in a battle.`);
  }
  const ref = doc(collection(db, COL.battles));
  try {
    await setDoc(ref, {
      kind: KIND, a: me, participants: [me, ...ids], invited: ids, accepted: [], declined: [], removed: [],
      names: Object.fromEntries([[me, String(profile.displayName || 'Legend').slice(0, 60)], ...ids.map((u, i) => [u, nameOf(i).slice(0, 60)])]),
      avatars: Object.fromEntries([[me, profile.avatar || ''], ...ids.map((u, i) => [u, theirs[i].hostAvatar || rooms[i].hostAvatar || ''])]),
      status: 'invited', durationSec, scores: {}, winner: null, round, prev, createdAt: serverTimestamp(),
    });
  } catch (e) {
    if (e?.code === 'permission-denied') throw Object.assign(e, { userMessage: 'Battles with 3 or 4 hosts aren\'t switched on yet.' });
    throw e;
  }
  ids.forEach(u => notify(u, 'battle_invite', { battleId: ref.id, hostUid: me }));
  return ref.id;
}

/** My answer to a challenge. Yes: the battle starts when the challenger's phone sees everyone's answer. */
export async function answerHosts(b, yes) {
  const me = store.get().user.uid;
  if (yes) {
    const m = (await getDoc(roomRef(me))).data() || {};
    if (m.link?.uid && !b.participants.includes(m.link.uid)) throw no('End your current live co-host first.');
    if (await battleRunning(m.battleId)) throw no('Finish the battle on your live first.');
  }
  await updateDoc(battleRef(b.id), yes ? { accepted: arrayUnion(me), declined: arrayRemove(me) } : { declined: arrayUnion(me), accepted: arrayRemove(me) });
}

/** The challenger's phone starts it with everyone who accepted and can still battle. */
export async function startHostBattle(id) {
  startClock();
  const me = store.get().user.uid;
  await runTransaction(db, async tx => {
    const s = await tx.get(battleRef(id));
    if (!s.exists() || s.data().status !== 'invited') return;
    const b = s.data(), who = [me, ...b.invited.filter(u => b.accepted.includes(u))], ready = [];
    for (const u of who) {
      const r = (await tx.get(roomRef(u))).data();
      const other = r?.battleId && r.battleId !== id ? (await tx.get(battleRef(r.battleId))).data() : null;
      const busy = other?.status === 'active' && serverNow() < (other.endsAt || 0) + 60000;
      if (roomLive(r) && !busy) ready.push(u);
      else if (u === me) throw no('Finish the battle on your live first.');
    }
    if (ready.length < 2) throw no('Nobody who accepted can battle now.');
    const startsAt = Math.round(serverNow()) + PREP_SECONDS * 1000;
    tx.update(battleRef(id), { status: 'active', participants: ready, scores: Object.fromEntries(ready.map(u => [u, 0])), startsAt, endsAt: startsAt + b.durationSec * 1000 });
    tx.update(roomRef(me), { battleId: id, battleKind: KIND });
  });
}
/** This host's own live shows the battle they are in. */
export const joinRoom = id => updateDoc(roomRef(store.get().user.uid), { battleId: id, battleKind: KIND });
export const cancelHosts = id => updateDoc(battleRef(id), { status: 'cancelled' });

/** A host is out: they left, or their live ended. With only two in it the battle is over, without a winner. */
export async function takeOut(id, uid) {
  await runTransaction(db, async tx => {
    const b = (await tx.get(battleRef(id))).data(), left = stillIn(b);
    if (b?.status !== 'active' || !left.includes(uid)) return;
    if (left.length <= 2) tx.update(battleRef(id), { status: 'cancelled' });
    else tx.update(battleRef(id), { removed: arrayUnion(uid), out: uid, [`scores.${uid}`]: deleteField() });
  });
}
export async function leaveHosts(id) { await takeOut(id, store.get().user.uid); await unlinkRoom(); }

/** Taps for one host: 1 point each, sent together every 0.9 s, at most 25 a write (the rules' limit). */
const pend = new Map(); let bid = null, timer = null;
export function hostFlame(id, uid) {
  if (bid !== id) { pend.clear(); bid = id; }
  pend.set(uid, (pend.get(uid) || 0) + 1);
  timer ||= setTimeout(flush, 900);
}
function flush() {
  timer = null;
  for (const [uid, n] of pend) {
    const k = Math.min(25, n);
    n > k ? pend.set(uid, n - k) : pend.delete(uid);
    updateDoc(battleRef(bid), { [`scores.${uid}`]: increment(k), tap: uid }).catch(e => console.warn('[host battle] taps', e.code));
  }
  if (pend.size) timer = setTimeout(flush, 900);
}

/** Time is up and the last taps are in: the winner, and everyone's record, in one write. A second try finds it ended. */
export const finishHosts = id => runTransaction(db, async tx => {
  const s = await tx.get(battleRef(id)), b = s.data();
  if (b?.status !== 'active') return;
  const list = standings(b), winner = winnerOf(b);
  const recs = await Promise.all(list.map(x => tx.get(recordRef(x.uid))));
  tx.update(battleRef(id), { status: 'ended', winner, endedAt: serverTimestamp() });
  // A shared top is a draw for those who share it and a loss for the others.
  list.forEach((x, i) => tx.set(recordRef(x.uid), nextRecord(recs[i].exists() ? recs[i].data() : null, x.uid, { id, winner: winner === 'draw' && x.place > 1 ? null : winner, endsAt: b.endsAt })));
});

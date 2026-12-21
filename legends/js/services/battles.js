/**
 * battles.js — Live Battles between two live hosts.
 *   battles/{id}: a, b (host uids), participants[a,b], names/avatars,
 *                 status invited → active → ended (or declined / cancelled); countdown/live phases derive from startsAt/endsAt
 *                 startsAt / endsAt (ms epoch), durationSec, scoreA, scoreB, winner
 * Score sources: flame taps from viewers (1 pt each, rules-bounded) + gift coin value
 * (written by the backend gift endpoint).
 */
import { db } from '../core/firebase.js';
import {
  doc, getDoc, addDoc, updateDoc, collection, query, where, orderBy, limit, onSnapshot,
  serverTimestamp, increment, getDocs, runTransaction,
} from '../core/fb.js';
import { COL, APP } from '../core/config.js';
import { store } from '../core/store.js';
import { notify } from './notifications.js';
import { getDocsIndexed, desc } from '../core/index-fallback.js';

export const battleRef = id => doc(db, COL.battles, id);

export async function challenge(opponentRoom, durationSec = APP.battleSeconds) {
  const { user, profile } = store.get();
  const opp = await getDoc(doc(db, COL.liveRooms, opponentRoom.hostId));
  if (!opp.exists() || opp.data().status !== 'live') throw Object.assign(new Error('offline'), { userMessage: `${opponentRoom.hostName} is no longer live.` });
  if (opp.data().battleId) throw Object.assign(new Error('busy'), { userMessage: `${opponentRoom.hostName} is already in a battle.` });
  // A live co-hosting with another live only battles that live.
  const ol = opp.data().link?.uid;
  if (ol && ol !== user.uid) throw Object.assign(new Error('busy'), { userMessage: `${opponentRoom.hostName} is co-hosting with another live.` });
  const ref = await addDoc(collection(db, COL.battles), {
    a: user.uid, b: opponentRoom.hostId, participants: [user.uid, opponentRoom.hostId],
    aName: profile.displayName, aAvatar: profile.avatar || '',
    bName: opponentRoom.hostName, bAvatar: opponentRoom.hostAvatar || '',
    status: 'invited', durationSec, scoreA: 0, scoreB: 0, winner: null,
    createdAt: serverTimestamp(),
  });
  notify(opponentRoom.hostId, 'battle_invite', { battleId: ref.id, hostUid: user.uid });
  return ref.id;
}

/** Opponent accepts: countdown starts for both rooms. */
export async function acceptBattle(id) {
  const now = Date.now();
  await runTransaction(db, async tx => {
    const s = await tx.get(battleRef(id));
    if (!s.exists() || s.data().status !== 'invited') throw Object.assign(new Error('gone'), { userMessage: 'This battle invite is no longer available.' });
    const startsAt = now + APP.battleCountdown * 1000;
    tx.update(battleRef(id), { status: 'active', acceptedAt: serverTimestamp(), startsAt, endsAt: startsAt + s.data().durationSec * 1000 });
    tx.update(doc(db, COL.liveRooms, store.get().user.uid), { battleId: id, battleKind: 'duel' });
  });
}
export const declineBattle = id => updateDoc(battleRef(id), { status: 'declined' });
export const cancelBattle = id => updateDoc(battleRef(id), { status: 'cancelled' });
/** Challenger links the battle to their own room once accepted. */
export const linkRoom = id => updateDoc(doc(db, COL.liveRooms, store.get().user.uid), { battleId: id, battleKind: 'duel' });
export const unlinkRoom = () => updateDoc(doc(db, COL.liveRooms, store.get().user.uid), { battleId: null, battleKind: null }).catch(() => {});

export function watchBattle(id, cb) {
  return onSnapshot(battleRef(id), s => cb(s.exists() ? { id: s.id, ...s.data() } : null), e => { console.warn('[battle]', e.code); cb(null); });
}
/** Incoming/outgoing invites for a host. */
export function watchBattleInvites(uid, cb) {
  return onSnapshot(query(collection(db, COL.battles), where('participants', 'array-contains', uid), where('status', 'in', ['invited', 'active']), limit(10)),
    s => cb(s.docs.map(d => ({ id: d.id, ...d.data() }))), e => { console.warn('[battle] invites', e.code); cb([]); });
}

/** Phase derived from timestamps so all clients agree without a server tick. */
export function phaseOf(b, now = Date.now()) {
  if (!b) return 'none';
  if (['invited', 'declined', 'cancelled', 'ended'].includes(b.status)) return b.status;
  if (now < b.startsAt) return 'countdown';
  if (now < b.endsAt) return 'live';
  return 'finishing';
}

/** Viewers' flame taps add battle points for a side (batched; rules cap each write at 25). */
const pend = { A: 0, B: 0 }; let t = null, bid = null;
export function battleFlame(id, side) {
  bid = id; pend[side]++;
  if (!t) t = setTimeout(() => {
    const patch = {};
    if (pend.A) patch.scoreA = increment(Math.min(25, pend.A));
    if (pend.B) patch.scoreB = increment(Math.min(25, pend.B));
    pend.A = pend.B = 0; t = null;
    if (Object.keys(patch).length) updateDoc(battleRef(bid), patch).catch(e => console.warn('[battle] points', e.code));
  }, 900);
}

/** Either host finalises once time is up. Idempotent. */
export async function finalizeBattle(id) {
  await runTransaction(db, async tx => {
    const s = await tx.get(battleRef(id));
    if (!s.exists()) return;
    const b = s.data();
    if (b.status === 'ended' || b.status === 'cancelled') return;
    const winner = b.scoreA === b.scoreB ? 'draw' : (b.scoreA > b.scoreB ? b.a : b.b);
    tx.update(battleRef(id), { status: 'ended', winner, endedAt: serverTimestamp() });
  });
}

export async function battleHistory(uid, max = 30) {
  const mine = [collection(db, COL.battles), where('participants', 'array-contains', uid)];
  // Needs the battles (participants, status, endsAt) index; without it, read this Legend's battles and filter here.
  const { docs } = await getDocsIndexed('Battle history',
    query(...mine, where('status', '==', 'ended'), orderBy('endsAt', 'desc'), limit(max)), query(...mine, limit(300)), desc('endsAt', { missingFirst: false }));
  const list = docs.filter(d => d.get('status') === 'ended').slice(0, max).map(d => withResult({ id: d.id, ...d.data() }, uid));
  const record = list.reduce((r, b) => { if (b.result === 'DRAW') r.draws++; else if (b.result === 'WIN') r.wins++; else r.losses++; return r; }, { wins: 0, losses: 0, draws: 0 });
  return { list, record };
}
/** One battle from this Legend's side: result, their score, the best other score and who it was against. */
function withResult(b, uid) {
  if (b.kind === 'stage') {
    const mine = b.teamOf?.[uid], scores = b.scores || {};
    const others = Object.entries(scores).filter(([k]) => k !== mine);
    const best = others.sort((x, y) => y[1] - x[1])[0];
    const rivals = (b.participants || []).filter(u => u !== uid && b.teamOf?.[u] !== mine);
    const label = b.format === 'ffa' ? `Free-for-all · ${(b.participants || []).length}` : `${b.format.replace('v', ' vs ')}`;
    return { ...b, result: b.winner === 'draw' ? 'DRAW' : b.winner === mine ? 'WIN' : 'LOSS', mine: scores[mine] || 0, theirs: best ? best[1] : 0,
      opp: { uid: rivals[0] || b.room, name: `${label} · ${rivals.map(u => b.names?.[u] || 'Legend').join(', ')}`, avatar: b.avatars?.[rivals[0]] || '', avatarName: b.names?.[rivals[0]] || 'Legend' } };
  }
  const isA = b.a === uid;
  return { ...b, result: b.winner === 'draw' ? 'DRAW' : b.winner === uid ? 'WIN' : 'LOSS', mine: isA ? b.scoreA : b.scoreB, theirs: isA ? b.scoreB : b.scoreA,
    opp: isA ? { name: `vs ${b.bName}`, avatar: b.bAvatar, uid: b.b } : { name: `vs ${b.aName}`, avatar: b.aAvatar, uid: b.a } };
}

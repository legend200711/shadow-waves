/**
 * guest-battle.js — HOST VS GUESTS battles (LEGENDS_GUEST_BATTLES.md). The host of a live
 * invites up to five of the guests on their stage; the guests who accept battle each other,
 * everyone on their own, and the host battles too or only hosts.
 *
 * A guest battle is a stage battle (services/battle-session.js) with mode 'guests' and format
 * 'ffa' that starts as an invitation. It is one document from the first invitation to the
 * results, separate from the live:
 *
 *   battles/{id}   kind 'stage', mode 'guests', format 'ffa', room = a = the host
 *     status         'invited' → 'active' → 'ended', or 'cancelled' (invitations withdrawn, or ended early)
 *     invited        the guests invited (≤ 5 uids, each on the host's stage when invited)
 *     accepted, declined   the invited guests who said yes / no (the others haven't answered yet)
 *     hostPlays      the host battles too (true) or only hosts (false)
 *     durationSec    60, 180 or 300 (1, 3 or 5 minutes)
 *     names, avatars { uid: … } for the host and the guests
 *     round, prev    rematch counter, and the battle a Battle again follows
 *   from the start, as every stage battle: participants, teamOf (one team each), teams, points,
 *   scores, startsAt, endsAt, winner; and
 *     removed        competitors taken out during the battle (they get no result)
 *
 * The live room points at it: battleLobby while the invitations are out (the invited guests'
 * phones show their invitation from it), then battleId once it has started, as every battle.
 * The live, its seats and everyone's connection are never touched here: a guest who declines,
 * or isn't picked, simply stays on stage.
 *
 * Records: battleStats/{uid}/modes/guests, the same fields and steps as the Host vs Host record
 * (services/battles.js), written for every competitor still in the battle in the same
 * transaction that ends it (battle-session.js finalizeStageBattle). A host who only hosts gets
 * none.
 */
import { db } from '../core/firebase.js';
import { doc, collection, onSnapshot, serverTimestamp, writeBatch, updateDoc, arrayUnion, arrayRemove, deleteField, getDocs, query, where, orderBy, limit, Timestamp } from '../core/fb.js';
import { COL, APP } from '../core/config.js';
import { requireFeature } from './platform.js';
import { serverNow, startClock } from '../core/clock.js';
import { TEAM_KEYS } from './battle-session.js';
import { TAP_WINDOW_MS } from './battles.js';

export const MODE = 'guests';
export const MAX_GUESTS = 5;
export const LENGTHS = [60, 180, 300];
export const isGuestBattle = b => !!b && b.kind === 'stage' && b.mode === MODE;

const battleRef = id => doc(db, COL.battles, id);
const roomRef = uid => doc(db, COL.liveRooms, uid);
const clip = (v, n) => String(v || '').slice(0, n);
const nope = m => Object.assign(new Error('guest battle'), { userMessage: m });
const ms = t => (t && typeof t.toMillis === 'function' ? t.toMillis() : typeof t === 'number' ? t : 0);

/** Follow a guest battle (invitations included). cb(battle | null). */
export function watchGuestBattle(id, cb) {
  return onSnapshot(battleRef(id), s => cb(s.exists() ? { id: s.id, ...s.data() } : null),
    e => { console.warn('[guest battle]', e.code); cb(null); });
}

/** An invited guest's answer: 'accepted' | 'declined' | 'pending' (null if not invited). */
export function answerOf(b, uid) {
  if (!b?.invited?.includes(uid)) return null;
  return b.accepted?.includes(uid) ? 'accepted' : b.declined?.includes(uid) ? 'declined' : 'pending';
}

/**
 * Who would battle if the host started now, in stage order (host first, then by seat): the
 * host if they battle, and the guests who accepted and are still on stage. people: the
 * people on stage now [{ uid, name, avatar }], host first.
 */
export function competitorsOf(b, people) {
  const yes = new Set(b?.accepted || []);
  return people.filter(p => (p.uid === b?.room ? !!b.hostPlays : yes.has(p.uid)));
}

/** Why the host can't start yet, or null. */
export function startError(b, people) {
  if (!b || b.status !== 'invited') return 'These invitations are no longer open.';
  const n = competitorsOf(b, people).length;
  if (n >= 2) return null;
  const waiting = (b.invited || []).filter(u => answerOf(b, u) === 'pending').length;
  const need = 2 - n;
  return waiting ? `Waiting for ${need === 1 ? 'one more guest' : 'two guests'} to accept.`
    : b.hostPlays ? 'Invite another guest: a battle needs two people.' : 'Invite more guests, or battle too: a battle needs two people.';
}

/**
 * Host: send the invitations. guests: [{ uid, name, avatar }] on stage (1–5). Links the room to
 * them (battleLobby) in the same write. closeBattle: also take the finished battle off the live
 * (Battle again from its results).
 */
export async function createLobby({ hostUid, host = {}, guests, hostPlays, durationSec = 180, round = 1, prev = null, closeBattle = false }) {
  requireFeature('battles');
  const list = guests.filter((g, i) => g.uid !== hostUid && guests.findIndex(x => x.uid === g.uid) === i);
  if (!list.length) throw nope('Pick at least one guest to invite.');
  if (list.length > MAX_GUESTS) throw nope(`You can invite up to ${MAX_GUESTS} guests.`);
  const sec = Math.round(Number(durationSec) || 0);
  if (sec < 30 || sec > 600) throw nope('Choose 1, 3 or 5 minutes.');
  const people = [{ uid: hostUid, name: host.name, avatar: host.avatar }, ...list];
  const ref = doc(collection(db, COL.battles));
  const batch = writeBatch(db);
  batch.set(ref, {
    kind: 'stage', mode: MODE, format: 'ffa', room: hostUid, a: hostUid, status: 'invited',
    invited: list.map(g => g.uid), accepted: [], declined: [], hostPlays: !!hostPlays, durationSec: sec,
    names: Object.fromEntries(people.map(p => [p.uid, clip(p.name, 60) || 'Legend'])),
    avatars: Object.fromEntries(people.map(p => [p.uid, clip(p.avatar, 600)])),
    round, ...(prev ? { prev } : {}), createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  });
  batch.update(roomRef(hostUid), closeBattle ? { battleLobby: ref.id, battleId: null, battleKind: null } : { battleLobby: ref.id });
  await batch.commit();
  return ref.id;
}

/** Host: invite one more guest (on stage), or invite again a guest who declined. */
export function inviteGuest(b, g) {
  const invited = b.invited || [];
  if (!invited.includes(g.uid) && invited.length >= MAX_GUESTS) return Promise.reject(nope(`You can invite up to ${MAX_GUESTS} guests. Remove one first.`));
  return updateDoc(battleRef(b.id), {
    invited: arrayUnion(g.uid), declined: arrayRemove(g.uid),
    [`names.${g.uid}`]: clip(g.name, 60) || 'Legend', [`avatars.${g.uid}`]: clip(g.avatar, 600), updatedAt: serverTimestamp(),
  });
}
/** Host: withdraw a guest's invitation (they stay on stage). */
export const uninviteGuest = (b, uid) => updateDoc(battleRef(b.id), {
  invited: arrayRemove(uid), accepted: arrayRemove(uid), declined: arrayRemove(uid), updatedAt: serverTimestamp(),
});
/** Host: battle too or only host; the length. */
export function setLobbyOptions(b, { hostPlays, durationSec } = {}) {
  const ch = { updatedAt: serverTimestamp() };
  if (typeof hostPlays === 'boolean') ch.hostPlays = hostPlays;
  if (durationSec) ch.durationSec = Math.round(durationSec);
  return updateDoc(battleRef(b.id), ch);
}
/** A guest answers their own invitation (they can change their mind until it starts). */
export const answerInvite = (b, uid, yes) => updateDoc(battleRef(b.id), yes
  ? { accepted: arrayUnion(uid), declined: arrayRemove(uid) }
  : { declined: arrayUnion(uid), accepted: arrayRemove(uid) });

/** Host: withdraw all the invitations. Everyone stays on stage. */
export function cancelLobby(b) {
  const batch = writeBatch(db);
  batch.update(battleRef(b.id), { status: 'cancelled', endedAt: serverTimestamp() });
  batch.update(roomRef(b.room), { battleLobby: null });
  return batch.commit();
}
/** Host: take a lobby that is no longer open off the live (its pointer only). */
export const clearLobby = hostUid => updateDoc(roomRef(hostUid), { battleLobby: null });

/**
 * Host: start with the guests who accepted and are still on stage (and the host if they
 * battle). Everyone battles alone: t0, t1, … in stage order. The room shows it at once
 * (battleId), in the same write.
 */
export async function startGuestBattle(b, people) {
  requireFeature('battles');
  const why = startError(b, people);
  if (why) throw nope(why);
  const participants = competitorsOf(b, people).map(p => p.uid);
  const teamOf = Object.fromEntries(participants.map((u, i) => [u, TEAM_KEYS[i]]));
  startClock();
  // Server time (core/clock.js): every phone counts down from the same instant.
  const startsAt = Math.round(serverNow()) + APP.battleCountdown * 1000;
  const batch = writeBatch(db);
  batch.update(battleRef(b.id), {
    status: 'active', participants, teamOf, teams: participants.length,
    points: Object.fromEntries(participants.map(u => [u, 0])),
    scores: Object.fromEntries(participants.map(u => [teamOf[u], 0])),
    startsAt, endsAt: startsAt + b.durationSec * 1000, winner: null, startedAt: serverTimestamp(),
  });
  batch.update(roomRef(b.room), { battleId: b.id, battleKind: 'stage', battleLobby: null });
  await batch.commit();
  return b.id;
}

/** Competitors still in the battle (not taken out), in their order. */
export const stillIn = b => (b?.participants || []).filter(u => !(b.removed || []).includes(u));

/**
 * Host: take a competitor out of the battle (no result for them; they stay on stage). Their
 * score leaves the scores, so they can't win, and the rules refuse taps for them.
 */
export function removeCompetitor(b, uid) {
  const t = b.teamOf?.[uid];
  if (!t || (b.removed || []).includes(uid)) return Promise.resolve();
  return updateDoc(battleRef(b.id), { removed: arrayUnion(uid), [`scores.${t}`]: deleteField(), out: uid });
}

/**
 * Host, from the results: invite the same guests again with the same settings (those still on
 * stage and not taken out). Each one answers again; the host starts when they have.
 */
export function battleAgain(b, people) {
  const here = new Map(people.map(p => [p.uid, p]));
  const guests = stillIn(b).filter(u => u !== b.room && here.has(u)).map(u => here.get(u));
  if (!guests.length) return Promise.reject(nope('None of this battle\'s guests are on stage now. Start a new battle.'));
  const host = here.get(b.room) || { name: b.names?.[b.room], avatar: b.avatars?.[b.room] };
  return createLobby({ hostUid: b.room, host, guests, hostPlays: !!b.hostPlays, durationSec: b.durationSec, round: (b.round || 1) + 1, prev: b.id, closeBattle: true });
}

/* ── Gifts received: from the gift lines the Worker writes in the live's chat ── */

/** Whether a gift chat line counts for this battle: to a competitor, while it ran. */
export function giftCounts(b, m) {
  if (m?.type !== 'gift' || !b?.teamOf?.[m.toUid]) return false;
  const t = ms(m.createdAt);
  return t >= b.startsAt && t <= b.endsAt + TAP_WINDOW_MS;
}
/** The gift lines of this battle so far (for a phone that opens it after it started). */
export async function battleGiftLines(b) {
  const col = collection(db, COL.liveRooms, b.room, 'liveMessages');
  const s = await getDocs(query(col, where('createdAt', '>=', Timestamp.fromMillis(b.startsAt)), orderBy('createdAt'), limit(500)));
  return s.docs.map(d => ({ id: d.id, ...d.data() })).filter(m => giftCounts(b, m));
}

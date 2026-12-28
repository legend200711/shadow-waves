/**
 * battles.js — HOST VS HOST battles: a duel between two independent livestreams.
 *
 * A BATTLE IS NOT A LIVESTREAM. It is a temporary competition between two hosts who each stay
 * in their OWN live. It is its own document and owns no connection: starting, ending or
 * restarting it never changes either live's status, camera, viewers or co-hosts. Accepting a
 * battle also links the two lives (co-hosting, ui/live-link.js), so when it ends each host can
 * battle again, keep hanging out, or end co-hosting; both lives carry on whatever they pick.
 *
 *   battles/{id}   (duels; stage battles between the people on one stage: battle-session.js)
 *     kind 'duel', a (challenger), b (challenged), participants [a, b], aName/aAvatar, bName/bAvatar
 *     aLive, bLive      when each host's live started (ms): which two livestreams it joined
 *     status            'invited' → 'active' → 'ended'   (or 'declined' / 'cancelled')
 *     durationSec       1, 3 or 5 minutes (the rules allow 30 s – 10 min)
 *     startsAt, endsAt  server time (ms), set on accepting: preparation until startsAt
 *     scoreA, scoreB    viewers' taps;  winner: a's or b's uid, or 'draw'
 *     series, round, prev   every round between the same two hosts shares `series` (the first
 *                       round's id); round counts up; prev is the round before
 *
 * In the spec's words (specStatus): pending = invited · preparing = active before startsAt ·
 * active · completed = ended · rematch_pending = ended with the next round invited ·
 * cancelled = cancelled or declined.
 *
 * Time is the server's (core/clock.js), so both hosts and every viewer see the same preparation
 * countdown, timer and end, whatever their phone's clock says; the rules check the times against
 * request.time. One battle at a time: an invite to someone already invited is not repeated, two
 * hosts inviting each other at the same moment end up in one battle (crossedInvites), and a live
 * in a running battle can't start or accept another.
 *
 * Scoring: viewers' taps only. Each tap on a side's Flame button is 1 point for that side
 * (sent in batches, at most 25 a write, checked by the rules). Gifts never change a score:
 * they are still sent, paid, shown and recorded, but the gift endpoint doesn't touch battles.
 * The winner is the side with more taps.
 *
 *   battleStats/{uid}   each Legend's Host vs Host record (the corner counters on a battle, the
 *                       Legend File's figures): wins, losses, draws, total, streak (the current
 *                       run of wins), best (the longest run ever), lastBattle, lastAt, updatedAt
 * Both hosts' records change in the same transaction that finishes the battle (finalizeBattle),
 * and the rules accept nothing else: the battle can only go from active to ended once, so it
 * counts exactly once, however many phones try to finish it, and with the winner the rules
 * checked against the scores. A win adds a win and one to the streak; a loss adds a loss and
 * puts the streak back to 0 (best never goes down); a draw adds a draw and leaves the streak as
 * it was. A battle finished late, after a later one was counted, still counts, but the streak
 * (which follows the battles in order) stays as it is.
 */
import { db } from '../core/firebase.js';
import {
  doc, getDoc, setDoc, updateDoc, collection, query, where, orderBy, limit, onSnapshot,
  serverTimestamp, increment, getDocs, runTransaction,
} from '../core/fb.js';
import { COL, APP } from '../core/config.js';
import { store } from '../core/store.js';
import { notify } from './notifications.js';
import { getDocsIndexed, desc } from '../core/index-fallback.js';
import { requireFeature } from './platform.js';
import { serverNow, startClock } from '../core/clock.js';

export { serverNow, startClock };
export const battleRef = id => doc(db, COL.battles, id);
export const recordRef = uid => doc(db, COL.battleStats, uid);
/** A Legend's Host vs Host record, as stored (battleStats/{uid}); one that doesn't exist yet is all zeros. */
export const EMPTY_RECORD = Object.freeze({ wins: 0, losses: 0, draws: 0, total: 0, streak: 0, best: 0, lastAt: 0 });
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
export function normRecord(d) {
  const r = { ...EMPTY_RECORD };
  for (const k of Object.keys(EMPTY_RECORD)) r[k] = num(d?.[k]);
  return r;
}
/**
 * The record after one more battle (b: { id, winner, endsAt }), exactly as the rules check it:
 * win → wins + 1, streak + 1, best = the larger of best and streak; loss → losses + 1, streak 0;
 * draw → draws + 1, streak unchanged. A battle ending before the latest one counted leaves both
 * streaks as they are.
 */
export function nextRecord(old, uid, b) {
  const o = normRecord(old);
  const won = b.winner === uid, draw = b.winner === 'draw', lost = !won && !draw;
  const inOrder = num(b.endsAt) > o.lastAt;
  const streak = !inOrder ? o.streak : won ? o.streak + 1 : lost ? 0 : o.streak;
  return {
    wins: o.wins + (won ? 1 : 0), losses: o.losses + (lost ? 1 : 0), draws: o.draws + (draw ? 1 : 0), total: o.total + 1,
    streak, best: Math.max(o.best, streak), lastBattle: b.id, lastAt: inOrder ? num(b.endsAt) : o.lastAt, updatedAt: serverTimestamp(),
  };
}
/** A Legend's record, live (the corner counters on a battle). */
export function watchRecord(uid, cb) {
  return onSnapshot(recordRef(uid), s => cb(normRecord(s.exists() ? s.data() : null)), e => { console.warn('[battle] record', e.code); cb(null); });
}
export const getRecord = uid => getDoc(recordRef(uid)).then(s => normRecord(s.exists() ? s.data() : null));
/**
 * A Legend's record in another battle mode: battleStats/{uid}/modes/{mode} ('guests': Host vs
 * Guests, services/guest-battle.js). The same fields and the same steps (nextRecord), kept
 * apart so the Host vs Host figures keep their meaning.
 */
export const modeRecordRef = (uid, mode) => doc(db, COL.battleStats, uid, 'modes', mode);
export function watchModeRecord(uid, mode, cb) {
  // lastBattle too: the results show a record once their battle is in it.
  return onSnapshot(modeRecordRef(uid, mode), s => cb({ ...normRecord(s.exists() ? s.data() : null), lastBattle: (s.exists() && s.data().lastBattle) || null }),
    e => { console.warn('[battle] record', e.code); cb(null); });
}
export const getModeRecord = (uid, mode) => getDoc(modeRecordRef(uid, mode)).then(s => normRecord(s.exists() ? s.data() : null));
const roomRef = uid => doc(db, COL.liveRooms, uid);

/** Host vs host battle lengths (seconds): 1, 3 or 5 minutes. */
export const DUEL_LENGTHS = [60, 180, 300];
/** Preparation before a host vs host battle starts: both hosts on screen, the length, a countdown. */
export const PREP_SECONDS = 10;

const busy = m => Object.assign(new Error('busy'), { userMessage: m });
const ms = t => (t && typeof t.toMillis === 'function' ? t.toMillis() : typeof t === 'number' ? t : null);
/** Between two lives (not on one stage, and not the three- or four-host one: services/host-battle.js). */
export const isDuel = b => !!b && (b.kind || 'duel') === 'duel';
/** A battle still running (or about to start): a live in one can't start or accept another.
    An 'active' battle long past its end that nobody finalised doesn't count. */
const running = d => !!d && d.status === 'active' && serverNow() < (d.endsAt || 0) + TAP_WINDOW_MS + 60000;
export async function battleRunning(id) {
  if (!id) return false;
  const s = await getDoc(battleRef(id)).catch(() => null);
  return !!s?.exists() && running(s.data());
}
export const roomLive = d => !!d && d.status === 'live' && !(d.awayAt > 0 && serverNow() - d.awayAt > 45000);
/** Invites (pending duels) between me and another host, either way. */
async function openInvitesWith(me, them) {
  // Same query (and index) as watchBattleInvites.
  const s = await getDocs(query(collection(db, COL.battles), where('participants', 'array-contains', me), where('status', 'in', ['invited', 'active']), limit(10)));
  return s.docs.map(d => ({ id: d.id, ...d.data() })).filter(b => b.status === 'invited' && isDuel(b) && (b.participants || []).includes(them));
}

/**
 * Invite another live's host to a battle (durationSec: 60, 180 or 300). opts { series, round,
 * prev } make it the next round of a series (Battle again). Returns { id, outcome }:
 *   'sent'     a new invite
 *   'already'  this host already has an invite out to them (not repeated)
 *   'accepted' they had invited me: that counts as a yes and the battle starts
 */
export async function invite(opponentRoom, durationSec = APP.battleSeconds, { series = null, round = 1, prev = null } = {}) {
  requireFeature('battles');
  startClock();
  const { user, profile } = store.get();
  const me = user.uid, them = opponentRoom.hostId, name = opponentRoom.hostName || 'This Legend';
  const [opp, mine] = await Promise.all([getDoc(roomRef(them)), getDoc(roomRef(me))]);
  if (!opp.exists() || !roomLive(opp.data())) throw Object.assign(new Error('offline'), { userMessage: `${name} is no longer live.` });
  const o = opp.data(), m = mine.data() || {};
  // A live co-hosting with another live only battles that live.
  if (o.link?.uid && o.link.uid !== me) throw busy(`${name} is co-hosting with another live.`);
  if (m.link?.uid && m.link.uid !== them) throw busy('End your current live co-host first.');
  if (await battleRunning(o.battleId)) throw busy(`${name} is already in a battle.`);
  if (await battleRunning(m.battleId)) throw busy('Finish the battle on your live first.');
  const open = await openInvitesWith(me, them);
  const sent = open.find(b => b.a === me);
  if (sent) return { id: sent.id, outcome: 'already' };
  const theirs = open.find(b => b.a === them);
  if (theirs) { await acceptBattle(theirs.id); return { id: theirs.id, outcome: 'accepted' }; }
  const ref = doc(collection(db, COL.battles));
  await setDoc(ref, {
    kind: 'duel', a: me, b: them, participants: [me, them],
    aName: profile.displayName, aAvatar: profile.avatar || '',
    bName: o.hostName || name, bAvatar: o.hostAvatar || opponentRoom.hostAvatar || '',
    aLive: ms(m.startedAt), bLive: ms(o.startedAt),
    status: 'invited', durationSec, scoreA: 0, scoreB: 0, winner: null,
    series: series || ref.id, round, prev: prev || null,
    createdAt: serverTimestamp(),
  });
  // A first invite may reach a host who isn't looking; a rematch is answered on screen.
  if (round === 1) notify(them, 'battle_invite', { battleId: ref.id, hostUid: me });
  return { id: ref.id, outcome: 'sent' };
}
/** A battle's stored status (null if it's gone): what became of an invite that left the list. */
export const battleStatus = id => getDoc(battleRef(id)).then(s => (s.exists() ? s.data().status : null));
/** invite() that returns the battle's id (the earlier API, used by tests and older screens). */
export const challenge = (opponentRoom, durationSec = APP.battleSeconds, opts) => invite(opponentRoom, durationSec, opts).then(r => r.id);

/**
 * The invited host accepts: preparation starts for both lives (server time), the battle shows
 * on this live, and this live links to the challenger's (co-hosting) if it isn't already. The
 * challenger's live does the same on its side when it sees the battle start (linkRoom).
 */
export async function acceptBattle(id) {
  startClock();
  const me = store.get().user.uid;
  await runTransaction(db, async tx => {
    const s = await tx.get(battleRef(id));
    if (!s.exists() || s.data().status !== 'invited') throw Object.assign(new Error('gone'), { userMessage: 'This battle invite is no longer available.' });
    const b = s.data();
    const mine = await tx.get(roomRef(me)), theirs = await tx.get(roomRef(b.a));
    if (!theirs.exists() || !roomLive(theirs.data())) throw Object.assign(new Error('offline'), { userMessage: `${b.aName || 'They'} is no longer live.` });
    const m = mine.data() || {}, t = theirs.data();
    if (m.link?.uid && m.link.uid !== b.a) throw busy('End your current live co-host first.');
    if (t.link?.uid && t.link.uid !== me) throw busy(`${b.aName || 'They'} is co-hosting with another live.`);
    // Neither live may be in another running battle (the results of an earlier round are fine).
    for (const other of new Set([m.battleId, t.battleId].filter(x => x && x !== id))) {
      if (running((await tx.get(battleRef(other))).data())) throw busy('One of the lives is already in a battle.');
    }
    const startsAt = Math.round(serverNow()) + (b.kind === 'duel' ? PREP_SECONDS : APP.battleCountdown) * 1000;
    tx.update(battleRef(id), { status: 'active', acceptedAt: serverTimestamp(), startsAt, endsAt: startsAt + b.durationSec * 1000 });
    const patch = { battleId: id, battleKind: 'duel' };
    if (!m.link?.uid) patch.link = { uid: b.a, name: b.aName || 'Legend', avatar: b.aAvatar || '', since: Date.now() };
    tx.update(roomRef(me), patch);
  });
}
export const declineBattle = id => updateDoc(battleRef(id), { status: 'declined' });
export const cancelBattle = id => updateDoc(battleRef(id), { status: 'cancelled' });
/**
 * The challenger shows the accepted battle on their own live and, if partner is given, links
 * their live to the opponent's (co-hosting), so both lives point at each other.
 */
export const linkRoom = (id, partner = null) => updateDoc(roomRef(store.get().user.uid), {
  battleId: id, battleKind: 'duel',
  ...(partner ? { link: { uid: partner.uid, name: partner.name || 'Legend', avatar: partner.avatar || '', since: Date.now() } } : {}),
});
/** The battle comes off this live's screen (results closed: keep hanging out). The live and its co-hosting link stay. */
export const unlinkRoom = () => updateDoc(roomRef(store.get().user.uid), { battleId: null, battleKind: null }).catch(() => {});
/** End co-hosting after a battle: the battle and the link come off this live; the live itself carries on. */
export const endCohosting = () => updateDoc(roomRef(store.get().user.uid), { battleId: null, battleKind: null, link: null });

/** Battle again: the next round between the same two hosts, in the same series. If the other host already asked, that's a yes. */
export async function rematch(b, durationSec) {
  const me = store.get().user.uid, them = b.a === me ? b.b : b.a;
  return invite({ hostId: them, hostName: them === b.a ? b.aName : b.bName, hostAvatar: them === b.a ? b.aAvatar : b.bAvatar },
    durationSec || b.durationSec, { series: b.series || b.id, round: (b.round || 1) + 1, prev: b.id });
}
/** Withdraws this host's pending invites to them and declines theirs (keep hanging out / end co-hosting / not now). */
export async function clearInvitesWith(them) {
  const me = store.get().user.uid;
  const open = await openInvitesWith(me, them).catch(() => []);
  await Promise.all(open.map(b => (b.a === me ? cancelBattle(b.id) : declineBattle(b.id)).catch(() => {})));
}
/**
 * Two hosts who invited each other at the same moment: the invite with the smaller id stands,
 * so both phones agree without talking. Returns { accept, cancel } for this phone, or null.
 */
export function crossedInvites(list, me) {
  const pending = list.filter(b => b.status === 'invited' && isDuel(b));
  for (const mine of pending.filter(b => b.a === me)) {
    const theirs = pending.find(b => b.a === mine.b && b.b === me);
    if (theirs && theirs.id < mine.id) return { accept: theirs, cancel: mine };
  }
  return null;
}

export function watchBattle(id, cb) {
  return onSnapshot(battleRef(id), s => cb(s.exists() ? { id: s.id, ...s.data() } : null), e => { console.warn('[battle]', e.code); cb(null); });
}
/** Incoming/outgoing invites for a host. */
export function watchBattleInvites(uid, cb) {
  return onSnapshot(query(collection(db, COL.battles), where('participants', 'array-contains', uid), where('status', 'in', ['invited', 'active']), limit(10)),
    s => cb(s.docs.map(d => ({ id: d.id, ...d.data() }))), e => { console.warn('[battle] invites', e.code); cb([]); });
}

/** Every finished round of a battle's series, in order (the battle itself included). */
export async function seriesRounds(b) {
  const series = b.series || b.id;
  let list = [];
  try {
    const s = await getDocs(query(collection(db, COL.battles), where('series', '==', series), limit(60)));
    list = s.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (e) { console.warn('[battle] series', e.code || e); }
  if (b.status === 'ended' && !list.some(x => x.id === b.id)) list.push(b);
  return list.filter(x => x.status === 'ended').sort((x, y) => (x.round || 1) - (y.round || 1) || (x.endsAt || 0) - (y.endsAt || 0));
}
/** A series in numbers: wins per host, draws, and the current run of consecutive wins (a draw neither adds to it nor ends it). */
export function seriesSummary(rounds) {
  const wins = {}; let draws = 0, streak = { uid: null, n: 0 };
  for (const r of rounds) {
    if (!r.winner || r.winner === 'draw') { draws++; continue; }
    wins[r.winner] = (wins[r.winner] || 0) + 1;
    streak = streak.uid === r.winner ? { uid: r.winner, n: streak.n + 1 } : { uid: r.winner, n: 1 };
  }
  return { wins, draws, streak, rounds: rounds.length };
}
/** The spec's status names for a battle (see the top of this file). next: its next round's pending invite, if any. */
export function specStatus(b, { now = serverNow(), next = null } = {}) {
  if (!b) return 'none';
  if (b.status === 'invited') return 'pending';
  if (b.status === 'declined' || b.status === 'cancelled') return 'cancelled';
  if (b.status === 'ended') return next ? 'rematch_pending' : 'completed';
  return now < b.startsAt ? 'preparing' : 'active';
}

/** Phase derived from the battle's times and the server's clock, so all phones agree without a server tick. */
export function phaseOf(b, now = serverNow()) {
  if (!b) return 'none';
  if (['invited', 'declined', 'cancelled', 'ended'].includes(b.status)) return b.status;
  if (now < b.startsAt) return 'countdown';
  if (now < b.endsAt) return 'live';
  return 'finishing';
}

/**
 * How long after a battle's end its last taps may still arrive: taps are sent every 0.9 s and
 * the rules accept them until 2 s after the end. The winner is decided once this has passed,
 * so a tap made in the last second still counts.
 */
export const TAP_WINDOW_MS = 2500;

/** Viewers' flame taps: 1 point per tap for a side (batched; the rules cap each write at 25). */
const pend = { A: 0, B: 0 }; let t = null, bid = null;
export function battleFlame(id, side) {
  if (bid !== id) { pend.A = pend.B = 0; bid = id; }
  pend[side]++;
  if (!t) t = setTimeout(flushDuelTaps, 900);
}
function flushDuelTaps() {
  t = null;
  // At most 25 a write (the rules' limit); taps beyond that go in the next write, so none is lost.
  const a = Math.min(25, pend.A), b = Math.min(25, pend.B);
  pend.A -= a; pend.B -= b;
  const patch = {};
  if (a) patch.scoreA = increment(a);
  if (b) patch.scoreB = increment(b);
  if (Object.keys(patch).length) updateDoc(battleRef(bid), patch).catch(e => console.warn('[battle] points', e.code));
  if ((pend.A || pend.B) && !t) t = setTimeout(flushDuelTaps, 900);
}

/**
 * Either host finalises once time is up (and the last taps are in). The winner: more taps.
 * The battle ends and both hosts' records count it in one transaction (see battleStats above),
 * so a second try, from either phone, at any time, finds it ended and changes nothing.
 */
export async function finalizeBattle(id) {
  const run = withRecords => runTransaction(db, async tx => {
    const s = await tx.get(battleRef(id));
    if (!s.exists()) return;
    const b = s.data();
    // Ended (by the other phone), cancelled or not started; stage battles finish in battle-session.js.
    if (b.status !== 'active' || !isDuel(b)) return;
    const winner = b.scoreA === b.scoreB ? 'draw' : (b.scoreA > b.scoreB ? b.a : b.b);
    const recs = withRecords ? await Promise.all([b.a, b.b].map(u => tx.get(recordRef(u)))) : null;
    tx.update(battleRef(id), { status: 'ended', winner, endedAt: serverTimestamp() });
    if (recs) [b.a, b.b].forEach((u, i) => tx.set(recordRef(u), nextRecord(recs[i].exists() ? recs[i].data() : null, u, { id, winner, endsAt: b.endsAt })));
  });
  try { await run(true); }
  catch (e) {
    if (e?.code !== 'permission-denied') throw e;
    // Security rules from before battle records refuse them: the battle still finishes. (The
    // rules that have them refuse a duel finished without them, so this can't skip a record.)
    console.warn('[battle] battle records refused: finishing without them (security rules from before battleStats?)');
    await run(false);
  }
}

/** How many of a Legend's latest finished battles the list and the most battled opponents come from. */
export const HISTORY_MAX = 100;
/**
 * A Legend's battles: the latest `max` for the list, their record (wins, losses and draws of all
 * kinds in the latest HISTORY_MAX) and statistics from them (opponents, stage battles), and
 * `hvh`: their Host vs Host record as stored (battleStats/{uid}: kept exactly, for all time).
 */
export async function battleHistory(uid, max = 30) {
  const mine = [collection(db, COL.battles), where('participants', 'array-contains', uid)];
  // Needs the battles (participants, status, endsAt) index; without it, read this Legend's battles and filter here.
  const [{ docs }, hvh] = await Promise.all([
    getDocsIndexed('Battle history', query(...mine, where('status', '==', 'ended'), orderBy('endsAt', 'desc'), limit(HISTORY_MAX)), query(...mine, limit(HISTORY_MAX)), desc('endsAt', { missingFirst: false })),
    getRecord(uid).catch(e => { console.warn('[battle] record', e.code || e); return null; }),
  ]);
  const all = docs.filter(d => d.get('status') === 'ended').map(d => withResult({ id: d.id, ...d.data() }, uid));
  const stats = battleStats(all);
  return { list: all.slice(0, max), record: { wins: stats.wins, losses: stats.losses, draws: stats.draws }, stats, hvh };
}
/**
 * Statistics from battles (newest first, as battleHistory gives them): total, wins, losses,
 * draws, win rate (wins out of all battles, %), the longest and the current run of wins (a draw
 * neither adds to a run nor ends it), the most battled opponents (host vs host) with the record
 * against each, and the same figures for stage battles alone.
 */
export function battleStats(list) {
  const s = { total: list.length, wins: 0, losses: 0, draws: 0, winPct: 0, longestStreak: 0, currentStreak: 0, opponents: [], capped: list.length >= HISTORY_MAX, duels: 0 };
  let run = 0;
  // A Host vs Guests competitor the host took out has no result for that battle.
  const counted = list.filter(b => b.result !== 'OUT');
  s.total = counted.length;
  for (const b of [...counted].reverse()) {
    if (b.result === 'WIN') { s.wins++; run++; s.longestStreak = Math.max(s.longestStreak, run); }
    else if (b.result === 'DRAW') s.draws++;
    else { run = 0; s.losses++; }
  }
  for (const b of counted) { if (b.result === 'DRAW') continue; if (b.result !== 'WIN') break; s.currentStreak++; }
  // Host vs Guests battles have their own stored record (battleStats/{uid}/modes/guests).
  const stage = counted.filter(b => b.kind === 'stage' && b.mode !== 'guests');
  s.duels = list.filter(b => b.kind !== 'stage' && b.result !== 'OUT').length;
  s.stage = stage.reduce((r, b) => { r[b.result === 'WIN' ? 'wins' : b.result === 'DRAW' ? 'draws' : 'losses']++; return r; }, { total: stage.length, wins: 0, losses: 0, draws: 0 });
  s.winPct = s.total ? Math.round((s.wins / s.total) * 100) : 0;
  const opp = new Map();
  for (const b of list) {
    if (!isDuel(b) || !b.opp?.uid) continue;
    const r = opp.get(b.opp.uid) || { uid: b.opp.uid, name: b.opp.name.replace(/^vs /, ''), avatar: b.opp.avatar || '', battles: 0, wins: 0, losses: 0, draws: 0 };
    r.battles++; r[b.result === 'WIN' ? 'wins' : b.result === 'DRAW' ? 'draws' : 'losses']++;
    opp.set(b.opp.uid, r);
  }
  s.opponents = [...opp.values()].sort((x, y) => y.battles - x.battles || y.wins - x.wins).slice(0, 5);
  return s;
}
/** One battle from this Legend's side: result, their score, the best other score and who it was against. */
function withResult(b, uid) {
  if (b.kind === 'stage') {
    const mine = b.teamOf?.[uid], scores = b.scores || {};
    const others = Object.entries(scores).filter(([k]) => k !== mine);
    const best = others.sort((x, y) => y[1] - x[1])[0];
    const rivals = (b.participants || []).filter(u => u !== uid && b.teamOf?.[u] !== mine);
    // Host vs Guests (as the rules record it): a draw is a draw for the top scorers only; someone
    // taken out of the battle has no result.
    const guests = b.mode === 'guests', top = Math.max(0, ...Object.values(scores));
    const label = guests ? `Host vs Guests · ${(b.participants || []).length}` : b.format === 'ffa' ? `Free-for-all · ${(b.participants || []).length}` : `${b.format.replace('v', ' vs ')}`;
    const result = guests && (b.removed || []).includes(uid) ? 'OUT'
      : b.winner === 'draw' ? (guests && (scores[mine] || 0) < top ? 'LOSS' : 'DRAW') : b.winner === mine ? 'WIN' : 'LOSS';
    return { ...b, result, mine: scores[mine] || 0, theirs: best ? best[1] : 0,
      opp: { uid: rivals[0] || b.room, name: `${label} · ${rivals.map(u => b.names?.[u] || 'Legend').join(', ')}`, avatar: b.avatars?.[rivals[0]] || '', avatarName: b.names?.[rivals[0]] || 'Legend' } };
  }
  if (b.kind === 'hosts') {
    const scores = b.scores || {}, mine = scores[uid] || 0, top = Math.max(0, ...Object.values(scores)), rivals = b.participants.filter(u => u !== uid);
    return { ...b, mine, theirs: Math.max(0, ...rivals.map(u => scores[u] || 0)),
      result: (b.removed || []).includes(uid) ? 'OUT' : b.winner === uid ? 'WIN' : b.winner === 'draw' && mine === top ? 'DRAW' : 'LOSS',
      opp: { uid: rivals[0], name: `Host vs Host · ${b.participants.length} · ${rivals.map(u => b.names?.[u] || 'Legend').join(', ')}`, avatar: b.avatars?.[rivals[0]] || '', avatarName: b.names?.[rivals[0]] || 'Legend' } };
  }
  const isA = b.a === uid;
  return { ...b, result: b.winner === 'draw' ? 'DRAW' : b.winner === uid ? 'WIN' : 'LOSS', mine: isA ? b.scoreA : b.scoreB, theirs: isA ? b.scoreB : b.scoreA,
    opp: isA ? { name: `vs ${b.bName}`, avatar: b.bAvatar, uid: b.b } : { name: `vs ${b.aName}`, avatar: b.aAvatar, uid: b.a } };
}

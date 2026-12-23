/**
 * battle-session.js — STAGE BATTLES: battles between the people already on one live's stage
 * (the host and up to 5 co-hosts), and the session manager that runs them.
 *
 * A battle is its own document. It never owns, opens or closes a camera / microphone
 * connection: those belong to the live (room seats + media.js LiveStage). The only thing a
 * battle changes on the live is the room's pointer to the battle being shown
 * (liveRooms/{host}.battleId + battleKind). So a battle can start, finish, be cancelled or be
 * restarted while everyone stays connected, and a rematch needs no new invites.
 *
 *   battles/{id}   kind 'stage'
 *     room, a        the host (owner of the live and of the battle)
 *     participants   uids battling (2–6), all on the host's stage when it started
 *     format         '1v1' | '2v2' | '3v3' | 'ffa'
 *     teamOf         { uid: 't0'…'t5' }   (free-for-all: one team per person)
 *     teams          number of teams;  names / avatars { uid: … }
 *     status         'active' → 'ended' | 'cancelled'   (countdown / live phases come from startsAt / endsAt)
 *     startsAt, endsAt (ms), durationSec, round (rematch counter)
 *     points         { uid: n }  each person's battle points: the viewers' taps on them
 *     scores         { t0: n, … } each team's points (always the sum of its members' taps)
 *     winner         't0'…'t5' | 'draw', written when the host finalises
 *     mode           'guests' for a Host vs Guests battle (services/guest-battle.js): it starts as
 *                    invitations (status 'invited'), competitors can be taken out (removed), and
 *                    it ends with every competitor's record (battleStats/{uid}/modes/guests)
 *
 * Points: viewers' taps only. A tap on a battling person's Flame button is 1 point for that
 * person and their team (batched, at most 25 a write, checked by the rules), so teammates' taps
 * add up. Gifts never change points or scores: they are still sent, paid, shown and recorded,
 * but the gift endpoint doesn't touch battles. The winner is the team with the most taps.
 */
import { db } from '../core/firebase.js';
import { doc, addDoc, updateDoc, collection, onSnapshot, serverTimestamp, increment, runTransaction } from '../core/fb.js';
import { COL, APP } from '../core/config.js';
import { phaseOf, TAP_WINDOW_MS, modeRecordRef, nextRecord } from './battles.js';
import { requireFeature } from './platform.js';
import { serverNow, startClock } from '../core/clock.js';

export { phaseOf };
export const TEAM_KEYS = ['t0', 't1', 't2', 't3', 't4', 't5'];

export const FORMATS = {
  '1v1': { label: '1 vs 1', teams: 2, per: 1 },
  '2v2': { label: '2 vs 2', teams: 2, per: 2 },
  '3v3': { label: '3 vs 3', teams: 2, per: 3 },
  ffa:   { label: 'Free-for-all', min: 3, max: 6 },
};
export const TEAM_NAMES = ['Blue', 'Violet', 'Gold', 'Green', 'Red', 'Cyan'];
export const TEAM_COLORS = ['#2f8cff', '#9a55ff', '#f6b73c', '#2fd47a', '#ff4f6d', '#2fd4d4'];

const battleRef = id => doc(db, COL.battles, id);
const roomRef = hostUid => doc(db, COL.liveRooms, hostUid);

/**
 * Default line-up for a format from the people on stage (host first, then by seat).
 * Team formats alternate people between the two teams; free-for-all takes everyone (max 6).
 * Returns teamOf { uid: 'tN' } (people left out are not in it).
 */
export function defaultTeams(format, people) {
  const f = FORMATS[format]; if (!f) return {};
  const out = {};
  if (format === 'ffa') { people.slice(0, f.max).forEach((p, i) => { out[p.uid] = TEAM_KEYS[i]; }); return out; }
  people.slice(0, f.teams * f.per).forEach((p, i) => { out[p.uid] = TEAM_KEYS[i % f.teams]; });
  return out;
}

/** Why this line-up can't start, or null if it can. */
export function setupError(format, teamOf, onStage) {
  const f = FORMATS[format];
  if (!f) return 'Choose a battle format.';
  const uids = Object.keys(teamOf);
  if (uids.some(u => !onStage.has(u))) return 'Everyone in the battle must be on stage.';
  if (format === 'ffa') {
    if (uids.length < f.min) return `A free-for-all needs at least ${f.min} people on stage.`;
    if (uids.length > f.max) return `A free-for-all can have up to ${f.max} people.`;
    if (new Set(Object.values(teamOf)).size !== uids.length) return 'In a free-for-all everyone battles alone.';
    return null;
  }
  const need = f.teams * f.per;
  if (onStage.size < need) return `${f.label} needs ${need} people on stage (${onStage.size} now).`;
  for (const t of TEAM_KEYS.slice(0, f.teams)) {
    const n = uids.filter(u => teamOf[u] === t).length;
    if (n !== f.per) return `Each team needs ${f.per} ${f.per === 1 ? 'person' : 'people'} (Team ${TEAM_NAMES[TEAM_KEYS.indexOf(t)]} has ${n}).`;
  }
  if (uids.length !== need) return `${f.label} is ${need} people.`;
  return null;
}

/**
 * Host starts a battle on their stage. people: [{ uid, name, avatar }] on stage now.
 * Links it to the room (battleId) in a second write; the live itself is untouched.
 */
export async function startStageBattle({ hostUid, format, teamOf, people, durationSec = APP.battleSeconds, round = 1 }) {
  requireFeature('battles');
  const onStage = new Set(people.map(p => p.uid));
  const err = setupError(format, teamOf, onStage);
  if (err) throw Object.assign(new Error('setup'), { userMessage: err });
  const participants = people.map(p => p.uid).filter(u => teamOf[u]);
  const teamKeys = [...new Set(participants.map(u => teamOf[u]))].sort();
  const pick = k => Object.fromEntries(people.filter(p => teamOf[p.uid]).map(p => [p.uid, String(p[k] || '').slice(0, k === 'name' ? 60 : 600)]));
  startClock();
  // Server time (core/clock.js): every phone counts down from the same instant.
  const startsAt = Math.round(serverNow()) + APP.battleCountdown * 1000;
  const ref = await addDoc(collection(db, COL.battles), {
    kind: 'stage', room: hostUid, a: hostUid, participants, format,
    teamOf: Object.fromEntries(participants.map(u => [u, teamOf[u]])), teams: teamKeys.length,
    names: pick('name'), avatars: pick('avatar'),
    status: 'active', durationSec, startsAt, endsAt: startsAt + durationSec * 1000, round,
    points: Object.fromEntries(participants.map(u => [u, 0])), scores: Object.fromEntries(teamKeys.map(t => [t, 0])),
    winner: null, createdAt: serverTimestamp(),
  });
  await updateDoc(roomRef(hostUid), { battleId: ref.id, battleKind: 'stage' });
  return ref.id;
}
/** Same line-up again (people who have left the stage are dropped). */
export function rematch(b, people) {
  const here = new Set(people.map(p => p.uid));
  const teamOf = Object.fromEntries(Object.entries(b.teamOf || {}).filter(([u]) => here.has(u)));
  return startStageBattle({ hostUid: b.room, format: b.format, teamOf, people, durationSec: b.durationSec, round: (b.round || 1) + 1 });
}
/** Host ends the battle early: no winner. The live goes on. */
export const cancelStageBattle = id => updateDoc(battleRef(id), { status: 'cancelled', endedAt: serverTimestamp() });
/** Host takes the battle off the stage (results closed). */
export const closeStageBattle = hostUid => updateDoc(roomRef(hostUid), { battleId: null, battleKind: null });

/** Winner from the scores (team tap totals): the team with the most taps, or 'draw' when the top is shared. */
export function winnerOf(scores = {}) {
  const e = Object.entries(scores);
  if (!e.length) return 'draw';
  const top = Math.max(...e.map(([, v]) => v || 0));
  const lead = e.filter(([, v]) => (v || 0) === top);
  return lead.length === 1 ? lead[0][0] : 'draw';
}
/**
 * Host finalises once time is up and the last taps are in (see TAP_WINDOW_MS). Idempotent.
 * A Host vs Guests battle also counts in the record of every competitor still in it, in the
 * same transaction (the rules require it): the top scorer wins, competitors sharing the top
 * score draw, everyone else loses. A host who only hosts, and anyone taken out, gets nothing.
 */
export async function finalizeStageBattle(id) {
  await runTransaction(db, async tx => {
    const s = await tx.get(battleRef(id));
    if (!s.exists()) return;
    const b = s.data();
    if (b.status !== 'active') return;
    const winner = winnerOf(b.scores);
    if (b.mode === 'guests') {
      const out = new Set(b.removed || []);
      const who = (b.participants || []).filter(u => !out.has(u) && b.teamOf?.[u]);
      const recs = await Promise.all(who.map(u => tx.get(modeRecordRef(u, 'guests'))));
      const top = Math.max(0, ...who.map(u => b.scores?.[b.teamOf[u]] || 0));
      who.forEach((u, i) => {
        const mine = b.scores?.[b.teamOf[u]] || 0;
        const result = winner === b.teamOf[u] ? u : winner === 'draw' && mine === top ? 'draw' : null;
        tx.set(modeRecordRef(u, 'guests'), nextRecord(recs[i].exists() ? recs[i].data() : null, u, { id, winner: result, endsAt: b.endsAt }));
      });
    }
    tx.update(battleRef(id), { status: 'ended', winner, endedAt: serverTimestamp() });
  });
}

/** Teams with their members and scores, in team order (t0, t1, …), plus the ranking. */
export function standings(b) {
  if (!b) return { teams: [], ranked: [], ffa: false };
  const ffa = b.format === 'ffa';
  const keys = Object.keys(b.scores || {}).sort();
  const teams = keys.map(k => {
    const i = TEAM_KEYS.indexOf(k);
    const members = (b.participants || []).filter(u => b.teamOf?.[u] === k);
    return {
      key: k, color: TEAM_COLORS[i], score: b.scores[k] || 0, members,
      label: ffa ? (b.names?.[members[0]] || 'Legend') : `Team ${TEAM_NAMES[i]}`,
    };
  });
  const ranked = [...teams].sort((x, y) => y.score - x.score);
  return { teams, ranked, ffa };
}

/* ── Viewers' flame taps: 1 point per tap, batched per person (one person per write, ≤ 25) ── */
const taps = new Map(); let tapTimer = null, tapBattle = null;
export function stageFlame(battleId, uid) {
  if (tapBattle !== battleId) { taps.clear(); tapBattle = battleId; }
  taps.set(uid, (taps.get(uid) || 0) + 1);
  if (!tapTimer) tapTimer = setTimeout(flushTaps, 900);
}
async function flushTaps() {
  tapTimer = null;
  const id = tapBattle, team = flushTaps.teamOf || {};
  const batch = [...taps]; taps.clear();
  for (const [uid, n] of batch) {
    const t = team[uid]; if (!t) continue;
    // At most 25 a write (the rules' limit); taps beyond that go in the next write, so none is lost.
    const k = Math.min(25, n);
    if (n > k && tapBattle === id) taps.set(uid, (taps.get(uid) || 0) + n - k);
    // The person's points and their team's score grow by the same number of taps.
    await updateDoc(battleRef(id), { [`points.${uid}`]: increment(k), [`scores.${t}`]: increment(k), tap: uid })
      .catch(e => console.warn('[stage battle] points', e.code || e));
  }
  if (taps.size && !tapTimer) tapTimer = setTimeout(flushTaps, 900);
}

/**
 * BattleSession — runs one stage battle on this phone: follows the battle document, derives
 * the phase every 250 ms (all phones agree from startsAt / endsAt and the server's clock) and, on the host's phone,
 * finalises it when time is up. The results then stay until the host picks Battle again or
 * Just hang out; a cancelled battle comes off the stage at once.
 * It never touches the live connection.
 *
 *   new BattleSession({ battleId, isHost, me, onChange(state) })
 *   state: { battle, phase: 'countdown'|'live'|'finishing'|'ended'|'cancelled'|'none', left (s), countdown (s), standings }
 */
export class BattleSession {
  constructor({ battleId, isHost, me = null, onChange }) {
    this.id = battleId; this.isHost = isHost; this.me = me; this.onChange = onChange || (() => {});
    this.battle = null; this.phase = 'none'; this.destroyed = false; this.finalizing = false;
    startClock();
    this.unsub = onSnapshot(battleRef(battleId), s => {
      if (this.destroyed) return;
      this.battle = s.exists() ? { id: s.id, ...s.data() } : null;
      if (this.battle) flushTaps.teamOf = this.battle.teamOf;
      this.tick(true);
    }, e => { console.warn('[stage battle]', e.code); this.battle = null; this.tick(true); });
    this.timer = setInterval(() => this.tick(false), 250);
  }
  get active() { return !!this.battle && ['countdown', 'live', 'finishing', 'ended'].includes(this.phase); }
  state() {
    const b = this.battle, now = serverNow();
    return {
      battle: b, phase: this.phase,
      left: b ? Math.max(0, Math.ceil((b.endsAt - now) / 1000)) : 0,
      countdown: b ? Math.max(1, Math.ceil((b.startsAt - now) / 1000)) : 0,
      standings: standings(b),
    };
  }
  tick(changed) {
    if (this.destroyed) return;
    const prev = this.phase, b = this.battle, now = serverNow();
    this.phase = b ? phaseOf(b, now) : 'none';
    // The host decides the winner once the last taps are in (sent every 0.9 s, accepted until 2 s after the end).
    // A Host vs Guests battle keeps records, so a competitor's phone does it a little later if
    // the host's hasn't (the host's phone may be gone); the transaction counts it once.
    const due = this.isHost ? b?.endsAt + TAP_WINDOW_MS
      : b?.mode === 'guests' && b.participants?.includes(this.me) && !(b.removed || []).includes(this.me) ? b.endsAt + TAP_WINDOW_MS + 4000 : Infinity;
    if (this.phase === 'finishing' && !this.finalizing && now >= due) {
      this.finalizing = true;
      finalizeStageBattle(this.id).catch(e => console.warn('[stage battle] finalize', e.code || e))
        .finally(() => setTimeout(() => { this.finalizing = false; }, 3000));
    }
    if (this.phase === 'cancelled' && this.isHost && !this.closing) { this.closing = true; closeStageBattle(b.room).catch(() => { this.closing = false; }); }
    if (changed || prev !== this.phase || this.phase === 'countdown' || this.phase === 'live') this.onChange(this.state());
  }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true; this.unsub?.(); clearInterval(this.timer);
  }
}

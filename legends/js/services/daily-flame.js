/**
 * daily-flame.js — THE DAILY FLAME (creator-specific viewer loyalty, 60 levels).
 * The Daily Flame's numbers live in shared/daily-flame.js; Firestore rules re-check every one of them.
 *
 *  dailyFlameCommunities/{creatorId}/members/{viewerId}              a viewer's progression with one creator
 *  dailyFlameCommunities/{creatorId}/members/{viewerId}/claims/{day} one per UTC day: participation + XP history
 *  dailyFlameCommunities/{creatorId}/members/{viewerId}/rewards/{id} unlocked rewards
 *  dailyFlameCommunities/{creatorId}/levelUps/{viewerId}_{level}     level history (creator's recent level-ups)
 *  siteSettings/dailyFlame                                           optional overrides (founder)
 *
 * Sending is one Firestore transaction (member + claim + level-up + rewards + live chat line).
 * Two taps, two tabs or a modified app can't send twice in a day: the transaction re-reads the
 * member doc, and the rules refuse a second claim for the same UTC day.
 * Every query here is on a single field, so no composite index needs deploying.
 */
import { db, rtdb } from '../core/firebase.js';
import {
  doc, getDoc, getDocs, collection, query, where, orderBy, limit, onSnapshot, runTransaction,
  serverTimestamp, getCountFromServer, writeBatch, dbRef, onValue,
} from '../core/fb.js';
import { COL } from '../core/config.js';
import { store } from '../core/store.js';
import * as DF from '../../shared/daily-flame.js';
// Namespace import on purpose: a tab opened before an update may still hold an older
// notifications.js; a missing function is then skipped instead of breaking the live room.
import * as N from './notifications.js';

// Collection names kept here too, for the same reason (an older config.js has no Daily Flame names).
const C = COL.dfCommunities || 'dailyFlameCommunities';
const SETTINGS = COL.siteSettings || 'siteSettings';
export const memberRef = (creatorId, viewerId) => doc(db, C, creatorId, 'members', viewerId);
const membersCol = creatorId => collection(db, C, creatorId, 'members');
const claimsCol = (creatorId, viewerId) => collection(db, C, creatorId, 'members', viewerId, 'claims');
const rewardsCol = (creatorId, viewerId) => collection(db, C, creatorId, 'members', viewerId, 'rewards');
const levelUpsCol = creatorId => collection(db, C, creatorId, 'levelUps');

/* ── Server clock: the Daily Flame resets at 00:00 UTC by the server's clock ── */
let offset = 0, clockOn = false;
function startClock() {
  if (clockOn) return; clockOn = true;
  try { onValue(dbRef(rtdb, '.info/serverTimeOffset'), s => { offset = Number(s.val()) || 0; }); } catch { /* offline: device clock */ }
}
export const serverNow = () => { startClock(); return Date.now() + offset; };
export const today = () => DF.dayOf(serverNow());
export const msUntilReset = () => DF.nextResetAt(serverNow()) - serverNow();

/* ── Config: siteSettings/dailyFlame over the shared defaults ── */
let cfg = DF.normalizeConfig(null), cfgAt = 0, cfgLoading = null;
export const config = () => cfg;
export function loadConfig(force = false) {
  if (!force && cfgAt && Date.now() - cfgAt < 10 * 60000) return Promise.resolve(cfg);
  cfgLoading ||= getDoc(doc(db, SETTINGS, 'dailyFlame'))
    .then(s => { cfg = DF.normalizeConfig(s.exists() ? s.data() : null); cfgAt = Date.now(); return cfg; })
    .catch(e => { console.warn('[daily-flame] config', e.code || e.message); return cfg; })
    .finally(() => { cfgLoading = null; });
  return cfgLoading;
}

/** Live view of my progression with a creator (null until my first Daily Flame). */
export function watchMember(creatorId, viewerId, cb) {
  return onSnapshot(memberRef(creatorId, viewerId),
    s => cb(s.exists() ? { id: s.id, ...s.data() } : null),
    e => { console.warn('[daily-flame] member', e.code); cb(null, e); });
}

/** Shown when the server refuses even to read my own Daily Flame (rules not published yet). */
export const NOT_CONFIGURED = 'The Daily Flame isn\'t switched on for this server yet: the latest Firestore rules (firestore-wave.rules) need to be published.';
const fail = (code, userMessage) => Object.assign(new Error(userMessage), { code, userMessage });

/**
 * Send today's free Daily Flame to a creator who is live.
 * creator = { uid, name, avatar }; announce = post the line in the live chat (off when muted there).
 * Resolves with the summary from shared planClaim(): award, streak, level, leveledUp, newRewards…
 */
export async function sendDailyFlame(creator, { announce = true } = {}) {
  const { user, profile } = store.get();
  const creatorId = creator.uid;
  if (!user || user.isAnonymous) throw fail('df/auth', 'Sign in to send your Daily Flame.');
  if (user.uid === creatorId) throw fail('df/self', 'Your Daily Flame is for the creators you watch.');
  let c = await loadConfig();
  if (!c.enabled) throw fail('df/disabled', 'The Daily Flame is paused right now.');
  const viewer = { uid: user.uid, name: profile?.displayName || user.displayName || 'Legend', username: profile?.username || '', avatar: profile?.avatar || '' };
  // Reward records I already have (only missing ones are written). If this can't be read,
  // no reward records are written this time; they are backfilled later.
  let have;
  try { have = new Set((await getDocs(rewardsCol(creatorId, user.uid))).docs.map(d => d.id)); }
  catch { have = new Set(c.rewards.map(r => r.id)); }

  const attempt = withLine => runTransaction(db, async tx => {
    const snap = await tx.get(memberRef(creatorId, user.uid));
    const prev = snap.exists() ? snap.data() : null;
    const day = today();
    const now = serverTimestamp();
    const plan = DF.planClaim(prev, { day, cfg: c, creatorId, viewer, now, have });
    tx.set(memberRef(creatorId, user.uid), plan.member);
    tx.set(doc(claimsCol(creatorId, user.uid), String(day)), plan.claim);
    if (plan.levelUp) tx.set(doc(levelUpsCol(creatorId), plan.levelUpId), plan.levelUp);
    for (const id of plan.rewards) tx.set(doc(rewardsCol(creatorId, user.uid), id), { rewardId: id, at: now });
    if (withLine) tx.set(doc(collection(db, COL.liveRooms, creatorId, 'liveMessages')), plan.announce);
    return plan.summary;
  });

  let summary;
  try {
    summary = await attempt(announce);
  } catch (e) {
    if (e.code === 'df/already-sent') throw fail('df/already-sent', 'You already sent today\'s Daily Flame to this creator. A new one is ready at 00:00 UTC.');
    if (e.code !== 'permission-denied') throw e;
    // Refused by the server: retry once with fresh settings and a fresh clock, without the chat
    // line (muted in this chat), then explain what is wrong.
    c = await loadConfig(true);
    try { summary = await attempt(false); }
    catch (e2) { throw await explain(e2, creatorId, user.uid); }
  }

  // Level-up notifications (best effort): my own record, and the creator at milestones.
  if (summary.leveledUp) {
    const tier = DF.tierFor(summary.level).name;
    N.notifySelf?.('df_level', { creatorId, creatorName: creator.name || 'a creator', creatorAvatar: creator.avatar || '', level: summary.level, tier });
    if (DF.isMilestone(summary.level)) N.notify(creatorId, 'df_milestone', { level: summary.level, tier });
  }
  return summary;
}

async function explain(e, creatorId, uid) {
  if (e.code === 'df/already-sent') return fail('df/already-sent', 'You already sent today\'s Daily Flame to this creator.');
  if (e.code !== 'permission-denied') return e;
  let rulesMissing = false;
  const [room, mine] = await Promise.all([
    getDoc(doc(db, COL.liveRooms, creatorId)).catch(() => null),
    getDoc(memberRef(creatorId, uid)).catch(x => { rulesMissing = x.code === 'permission-denied'; return null; }),
  ]);
  if (rulesMissing) return fail('df/not-configured', NOT_CONFIGURED);
  if (mine?.exists() && mine.data().lastDay >= today()) return fail('df/already-sent', 'You already sent today\'s Daily Flame to this creator.');
  if (!room?.exists() || room.data().status !== 'live') return fail('df/not-live', 'Daily Flames can be sent while the creator is live.');
  return fail('df/refused', 'Your Daily Flame couldn\'t be sent. Check your connection and try again.');
}

/* ── History (mine, or my community's for the creator) ── */
export async function claimHistory(creatorId, viewerId, max = 30) {
  const s = await getDocs(query(claimsCol(creatorId, viewerId), orderBy('day', 'desc'), limit(max)));
  return s.docs.map(d => ({ id: d.id, ...d.data() }));
}
export async function levelHistory(creatorId, viewerId) {
  const s = await getDocs(query(levelUpsCol(creatorId), where('viewerId', '==', viewerId), limit(DF.MAX_LEVEL)));
  return s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => b.level - a.level);
}
/** Unlocked reward records → Map(rewardId → unlock time). */
export async function rewardRecords(creatorId, viewerId) {
  const s = await getDocs(rewardsCol(creatorId, viewerId));
  return new Map(s.docs.map(d => [d.id, d.data().at || null]));
}
/** Write unlock records that are missing (e.g. rewards added to the catalog later). */
export async function backfillRewards(creatorId, member, have) {
  const uid = store.get().user?.uid;
  if (!member || member.viewerId !== uid) return 0;
  const missing = DF.unlockedRewards(member.level, member.bestStreak, cfg).filter(r => !have.has(r.id));
  for (let i = 0; i < missing.length; i += 8) {
    const b = writeBatch(db);
    missing.slice(i, i + 8).forEach(r => b.set(doc(rewardsCol(creatorId, uid), r.id), { rewardId: r.id, at: serverTimestamp() }));
    await b.commit();
  }
  return missing.length;
}

/* ── Creator management: my Daily Flame community ── */
const count = q => getCountFromServer(q).then(s => s.data().count);
export async function communityStats(creatorId) {
  const [members, sentToday] = await Promise.all([count(membersCol(creatorId)), todayCount(creatorId)]);
  return { members, today: sentToday };
}
/** Daily Flames received today (the host's live badge). */
export const todayCount = creatorId => count(query(membersCol(creatorId), where('lastDay', '==', today())));
/** sort: 'recent' (participation activity) · 'level' (highest level) · 'streak' (viewer streaks) */
export async function communityMembers(creatorId, sort = 'recent', max = 50) {
  const field = sort === 'level' ? 'xp' : sort === 'streak' ? 'streak' : 'lastAt';
  const s = await getDocs(query(membersCol(creatorId), orderBy(field, 'desc'), limit(sort === 'streak' ? max * 2 : max)));
  let list = s.docs.map(d => ({ id: d.id, ...d.data() }));
  if (sort === 'streak') { // stored streaks of viewers who skipped a day are no longer active
    const t = today();
    list = list.map(m => ({ ...m, active: DF.activeStreak(m, t) })).sort((a, b) => b.active - a.active || b.bestStreak - a.bestStreak).slice(0, max);
  }
  return list;
}
export async function recentLevelUps(creatorId, max = 30) {
  const s = await getDocs(query(levelUpsCol(creatorId), orderBy('at', 'desc'), limit(max)));
  return s.docs.map(d => ({ id: d.id, ...d.data() }));
}

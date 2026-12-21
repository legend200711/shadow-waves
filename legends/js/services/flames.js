/**
 * flames.js — the Daily Flame of Shadows.
 *
 *  • Flame        flames/{uid}_{postId}         toggle; one per Legend per post
 *  • Daily Flame  dailyFlames/{uid}_{utcDayMs}  one per Legend per UTC day, worth 10,
 *                                               enforced by Firestore rules via request.time.date()
 * Post counters `flames` / `dailyFlames` may only move in step with these docs (rules).
 */
import { db } from '../core/firebase.js';
import {
  doc, getDoc, writeBatch, increment, serverTimestamp, collection, query, where,
  getCountFromServer, getDocs, limit, orderBy,
} from '../core/fb.js';
import { COL } from '../core/config.js';
import { myUid, store } from '../core/store.js';
import { utcDayMillis } from '../core/format.js';
import { notify } from './notifications.js';
import { countIndexed } from '../core/index-fallback.js';

const mine = new Map(); // postId -> boolean (cache of my flames)

export async function hasFlamed(postId) {
  const uid = myUid(); if (!uid) return false;
  if (mine.has(postId)) return mine.get(postId);
  const s = await getDoc(doc(db, COL.flames, `${uid}_${postId}`)).catch(() => null);
  const v = !!s?.exists(); mine.set(postId, v); return v;
}

/** Ignite or extinguish. Returns the new state (true = lit). */
export async function toggleFlame(post) {
  const uid = myUid(); if (!uid) throw Object.assign(new Error('auth'), { userMessage: 'Sign in to ignite flames.' });
  const lit = await hasFlamed(post.id);
  const ref = doc(db, COL.flames, `${uid}_${post.id}`);
  const b = writeBatch(db);
  if (lit) {
    b.delete(ref);
    b.update(doc(db, COL.posts, post.id), { flames: increment(-1) });
  } else {
    b.set(ref, { uid, postId: post.id, creatorId: post.creatorId, day: utcDayMillis(), createdAt: serverTimestamp() });
    b.update(doc(db, COL.posts, post.id), { flames: increment(1) });
  }
  mine.set(post.id, !lit);
  try { await b.commit(); }
  catch (e) { mine.set(post.id, lit); throw e; }
  if (!lit) notify(post.creatorId, 'flame', { postId: post.id, thumb: post.thumbnailUrl || '' });
  return !lit;
}

/** Today's Daily Flame of Shadows status for me: null if unspent, else { postId }. */
export async function myDailyFlame() {
  const uid = myUid(); if (!uid) return null;
  const s = await getDoc(doc(db, COL.dailyFlames, `${uid}_${utcDayMillis()}`)).catch(() => null);
  return s?.exists() ? s.data() : null;
}
/** Milliseconds until the Daily Flame recharges (next UTC midnight). */
export const msUntilRecharge = () => utcDayMillis() + 86400000 - Date.now();

export async function bestowDailyFlame(post) {
  const uid = myUid(); if (!uid) throw Object.assign(new Error('auth'), { userMessage: 'Sign in to bestow your Daily Flame.' });
  if (post.creatorId === uid) throw Object.assign(new Error('self'), { userMessage: 'Your Daily Flame is for another Legend.' });
  const day = utcDayMillis();
  const b = writeBatch(db);
  b.set(doc(db, COL.dailyFlames, `${uid}_${day}`), { uid, postId: post.id, creatorId: post.creatorId, day, createdAt: serverTimestamp() });
  b.update(doc(db, COL.posts, post.id), { dailyFlames: increment(1) });
  try { await b.commit(); }
  catch (e) {
    if (e.code === 'permission-denied' && await myDailyFlame()) {
      throw Object.assign(e, { userMessage: 'You already bestowed today\'s Daily Flame. It recharges at midnight UTC.' });
    }
    throw e;
  }
  notify(post.creatorId, 'daily_flame', { postId: post.id, thumb: post.thumbnailUrl || '' });
}

/** Creator engagement statistics, computed with server-side aggregation. */
export async function creatorFlameStats(creatorId) {
  const today = utcDayMillis(), week = today - 6 * 86400000;
  const fl = collection(db, COL.flames), df = collection(db, COL.dailyFlames);
  const count = q => getCountFromServer(q).then(s => s.data().count).catch(e => { console.warn('[stats]', e.code); return 0; });
  const [all, td, wk, dAll, dToday] = await Promise.all([
    count(query(fl, where('creatorId', '==', creatorId))),
    count(query(fl, where('creatorId', '==', creatorId), where('day', '==', today))),
    // The 7-day range needs the flames (creatorId, day) index; without it, add up the 7 single days.
    countIndexed('Weekly flames', query(fl, where('creatorId', '==', creatorId), where('day', '>=', week)),
      Array.from({ length: 7 }, (_, i) => query(fl, where('creatorId', '==', creatorId), where('day', '==', today - i * 86400000))))
      .catch(e => { console.warn('[stats]', e.code); return 0; }),
    count(query(df, where('creatorId', '==', creatorId))),
    count(query(df, where('creatorId', '==', creatorId), where('day', '==', today))),
  ]);
  return { all, today: td, week: wk, daily: dAll, dailyToday: dToday, power: all + dAll * 10 };
}

/** Per-day flame counts for the last 7 days (for the insights chart). */
export async function flameHistory(creatorId) {
  const today = utcDayMillis();
  const days = Array.from({ length: 7 }, (_, i) => today - (6 - i) * 86400000);
  const fl = collection(db, COL.flames);
  const counts = await Promise.all(days.map(d =>
    getCountFromServer(query(fl, where('creatorId', '==', creatorId), where('day', '==', d))).then(s => s.data().count).catch(() => 0)));
  return days.map((d, i) => ({ day: d, count: counts[i] }));
}

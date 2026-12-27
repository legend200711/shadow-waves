/**
 * notifications.js — notifications/{uid}/items
 * types: flame, daily_flame, follow, message, comment, mention, live_invite,
 *        battle_invite, gift, cohost_request, live,
 *        df_level (my own Daily Flame level-up), df_milestone (a viewer hit a milestone in my community)
 */
import { auth, db } from '../core/firebase.js';
import {
  addDoc, collection, serverTimestamp, query, orderBy, limit, onSnapshot, where,
  updateDoc, doc, writeBatch, getDocs, deleteDoc,
} from '../core/fb.js';
import { COL, PUSH, WORKER_URL } from '../core/config.js';
import { store } from '../core/store.js';

/**
 * Team notices (admin_*: warnings, account decisions, coins) are written by the Worker as this sender
 * (TEAM in legends/worker/admin-api.js), and they may carry a link. The Firestore rules let nobody else
 * send as TEAM_UID, so a team notice from any other sender is a fake: it is neither shown nor counted.
 */
const TEAM_UID = 'legends-team';
const genuine = n => !/^admin/.test(n.type) || n.fromUid === TEAM_UID;

export async function notify(toUid, type, payload = {}) {
  const { user, profile } = store.get();
  if (!user || !toUid || toUid === user.uid) return;
  try {
    const ref = await addDoc(collection(db, COL.notifications, toUid, 'items'), {
      type, fromUid: user.uid,
      fromName: profile?.displayName || user.displayName || 'A Legend',
      fromAvatar: profile?.avatar || '',
      read: false, ts: serverTimestamp(), ...payload,
    });
    if (!LIST_ONLY.has(type)) ring(toUid, ref.id);
  } catch (e) { console.warn('[notify] failed', type, e.code || e.message); }
}
/** Never sent to a phone (../../shared/push-kinds.js): its host has the live open, and shows it there. */
const LIST_ONLY = new Set(['cohost_request']);
/**
 * Asks the Worker to tell their phones and computers too, for when LEGENDS isn't open there
 * (legends/worker/push-api.js: it checks that the notice is true, and what they want to hear about).
 * Nothing waits for it, and the notice is in their list whatever comes of it.
 */
async function ring(to, id) {
  if (!PUSH) return;
  try {
    const body = JSON.stringify({ idToken: await auth.currentUser.getIdToken(), to, id });
    // keepalive: it still goes out when the page is closed right after
    await fetch(`${WORKER_URL}/legends/push/send`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true, body });
  } catch { /* they see it when they open LEGENDS */ }
}

/** A notification to myself, e.g. my own Daily Flame level-up (kept in my notification history). */
/** Tells the people named with @ in a post. */
export async function notifyMentions(postId, mentions, text) {
  if (!mentions?.length) return;
  const { getUserByUsername } = await import('./users.js');
  for (const m of mentions) { const u = await getUserByUsername(m).catch(() => null); if (u) notify(u.uid, 'mention', { postId, text: text.slice(0, 120) }); }
}
export async function notifySelf(type, payload = {}) {
  const { user, profile } = store.get();
  if (!user) return;
  try {
    await addDoc(collection(db, COL.notifications, user.uid, 'items'), {
      type, fromUid: user.uid, fromName: profile?.displayName || 'You', fromAvatar: profile?.avatar || '',
      read: false, ts: serverTimestamp(), ...payload,
    });
  } catch (e) { console.warn('[notify] self failed', type, e.code || e.message); }
}

export function watchNotifications(uid, cb, max = 60) {
  return onSnapshot(query(collection(db, COL.notifications, uid, 'items'), orderBy('ts', 'desc'), limit(max)),
    s => cb(s.docs.map(d => ({ id: d.id, ...d.data() })).filter(genuine)),
    e => { console.error('[notifications]', e); cb([], e); });
}
export function watchUnreadCount(uid, cb) {
  return onSnapshot(query(collection(db, COL.notifications, uid, 'items'), where('read', '==', false), limit(100)),
    s => cb(s.docs.filter(d => genuine(d.data())).length), () => cb(0));
}
/** The newest notice, now and whenever one arrives (ui/notice-banner.js). */
export function watchNewest(uid, cb) {
  return onSnapshot(query(collection(db, COL.notifications, uid, 'items'), orderBy('ts', 'desc'), limit(1)),
    s => { const d = s.docs[0]; const n = d ? { id: d.id, ...d.data() } : null; cb(n && genuine(n) ? n : null); }, () => {});
}
/** While a conversation is open and on screen, the notices about its messages are read. Returns a stop function. */
export function keepMessageNoticesRead(uid, fromUid) {
  let unread = [];
  const read = () => {
    if (document.visibilityState !== 'visible' || !unread.length) return;
    const b = writeBatch(db); unread.forEach(d => b.update(d.ref, { read: true })); unread = [];
    b.commit().catch(() => {});
  };
  const stop = onSnapshot(query(collection(db, COL.notifications, uid, 'items'), where('type', '==', 'message'), where('fromUid', '==', fromUid), where('read', '==', false), limit(50)),
    s => { unread = s.docs; read(); }, () => {});
  document.addEventListener('visibilitychange', read);
  return () => { stop(); document.removeEventListener('visibilitychange', read); };
}
export const markRead = (uid, id) => updateDoc(doc(db, COL.notifications, uid, 'items', id), { read: true });
export async function markAllRead(uid) {
  const s = await getDocs(query(collection(db, COL.notifications, uid, 'items'), where('read', '==', false), limit(400)));
  const b = writeBatch(db); s.docs.forEach(d => b.update(d.ref, { read: true })); await b.commit();
}
export const deleteNotification = (uid, id) => deleteDoc(doc(db, COL.notifications, uid, 'items', id));
export async function clearAll(uid) {
  const s = await getDocs(query(collection(db, COL.notifications, uid, 'items'), limit(400)));
  const b = writeBatch(db); s.docs.forEach(d => b.delete(d.ref)); await b.commit();
}

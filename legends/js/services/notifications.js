/**
 * notifications.js — notifications/{uid}/items
 * types: flame, daily_flame, follow, message, comment, mention, live_invite,
 *        battle_invite, gift, cohost_request, live,
 *        df_level (my own Daily Flame level-up), df_milestone (a viewer hit a milestone in my community)
 */
import { db } from '../core/firebase.js';
import {
  addDoc, collection, serverTimestamp, query, orderBy, limit, onSnapshot, where,
  updateDoc, doc, writeBatch, getDocs, deleteDoc,
} from '../core/fb.js';
import { COL } from '../core/config.js';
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
    await addDoc(collection(db, COL.notifications, toUid, 'items'), {
      type, fromUid: user.uid,
      fromName: profile?.displayName || user.displayName || 'A Legend',
      fromAvatar: profile?.avatar || '',
      read: false, ts: serverTimestamp(), ...payload,
    });
  } catch (e) { console.warn('[notify] failed', type, e.code || e.message); }
}

/** A notification to myself, e.g. my own Daily Flame level-up (kept in my notification history). */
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

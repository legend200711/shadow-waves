/**
 * messages.js — private conversations (existing waveDMs collection).
 *   waveDMs/{a_b}        participants[2], lastMsg, lastSender, updatedAt, unread{uid:n}, hiddenFor[]
 *   waveDMs/{a_b}/msgs   senderUid, receiverUid, text, mediaUrl, mediaType, createdAt, read, readAt
 * Rules guarantee only the two participants can read or write a conversation.
 */
import { db } from '../core/firebase.js';
import {
  doc, getDoc, setDoc, collection, query, where, orderBy, limit, onSnapshot, writeBatch,
  serverTimestamp, increment, updateDoc, arrayUnion, getDocs,
} from '../core/fb.js';
import { COL } from '../core/config.js';
import { store } from '../core/store.js';
import { notify } from './notifications.js';
import { getUser } from './users.js';
import { watchIndexed, desc } from '../core/index-fallback.js';

export const convIdFor = (a, b) => [a, b].sort().join('_');

export function watchConversations(uid, cb) {
  const mine = [collection(db, COL.dms), where('participants', 'array-contains', uid)];
  // Newest first needs the waveDMs (participants, updatedAt) index; without it, sort on the device.
  return watchIndexed('Messages', query(...mine, orderBy('updatedAt', 'desc'), limit(100)), query(...mine, limit(300)), desc('updatedAt'),
    async docs => {
      const convs = docs.slice(0, 100).map(d => ({ id: d.id, ...d.data() }))
        .filter(c => !(c.hiddenFor || []).includes(uid));
      const withUsers = await Promise.all(convs.map(async c => {
        const other = c.participants.find(p => p !== uid) || uid;
        return { ...c, otherUid: other, other: await getUser(other).catch(() => null), unreadCount: c.unread?.[uid] || 0 };
      }));
      cb(withUsers.filter(c => !store.get().blocked.has(c.otherUid)));
    },
    e => { console.error('[dms]', e); cb([], e); });
}
export function watchUnreadMessages(uid, cb) {
  return onSnapshot(query(collection(db, COL.dms), where('participants', 'array-contains', uid), limit(200)),
    s => cb(s.docs.reduce((n, d) => n + (((d.data().hiddenFor || []).includes(uid)) ? 0 : (d.data().unread?.[uid] || 0)), 0)),
    () => cb(0));
}

export async function ensureConversation(otherUid) {
  const me = store.get().user.uid;
  const id = convIdFor(me, otherUid);
  const ref = doc(db, COL.dms, id);
  const s = await getDoc(ref).catch(() => null);
  if (!s?.exists()) {
    await setDoc(ref, { participants: [me, otherUid].sort(), createdAt: serverTimestamp(), updatedAt: serverTimestamp(), lastMsg: '', unread: { [me]: 0, [otherUid]: 0 }, hiddenFor: [] });
  }
  return id;
}

export function watchMessages(convId, cb, max = 200) {
  return onSnapshot(query(collection(db, COL.dms, convId, 'msgs'), orderBy('createdAt', 'desc'), limit(max)),
    s => cb(s.docs.map(d => ({ id: d.id, ...d.data(), pending: d.metadata.hasPendingWrites })).reverse()),
    e => { console.error('[msgs]', e); cb([], e); });
}

export async function sendMessage(convId, otherUid, { text = '', mediaUrl = '', mediaType = '' }) {
  const { user, profile } = store.get();
  const t = text.trim().slice(0, 2000);
  if (!t && !mediaUrl) return;
  const b = writeBatch(db);
  const msgRef = doc(collection(db, COL.dms, convId, 'msgs'));
  b.set(msgRef, { senderUid: user.uid, receiverUid: otherUid, text: t, mediaUrl, mediaType, createdAt: serverTimestamp(), read: false, deleted: false });
  b.update(doc(db, COL.dms, convId), {
    lastMsg: t || (mediaType === 'video' ? '🎬 Video' : '🖼 Photo'),
    lastSender: user.uid, updatedAt: serverTimestamp(),
    [`unread.${otherUid}`]: increment(1), hiddenFor: [],
  });
  await b.commit();
  notify(otherUid, 'message', { convId, msgId: msgRef.id, text: (t || 'Sent you media').slice(0, 100) });
}

/** Mark everything the other person sent me as read. */
export async function markConversationRead(convId, msgs) {
  const me = store.get().user.uid;
  const unread = msgs.filter(m => m.receiverUid === me && !m.read && !m.pending);
  const b = writeBatch(db);
  unread.slice(0, 400).forEach(m => b.update(doc(db, COL.dms, convId, 'msgs', m.id), { read: true, readAt: serverTimestamp() }));
  b.update(doc(db, COL.dms, convId), { [`unread.${me}`]: 0 });
  await b.commit().catch(e => console.warn('[dms] mark read', e.code));
}

export async function unsendMessage(convId, msgId) {
  await updateDoc(doc(db, COL.dms, convId, 'msgs', msgId), { deleted: true, text: '', mediaUrl: '' });
}
export const hideConversation = convId =>
  updateDoc(doc(db, COL.dms, convId), { hiddenFor: arrayUnion(store.get().user.uid), [`unread.${store.get().user.uid}`]: 0 });

/** Can I message this person? Mirrors the Firestore rule so the UI can explain. */
export async function canMessage(other) {
  const { blocked } = store.get();
  if (blocked.has(other.uid)) return { ok: false, why: 'You blocked this Legend. Unblock them to message.' };
  const policy = other.dmPolicy || 'everyone';
  if (policy === 'nobody') return { ok: false, why: `${other.displayName} isn't accepting messages.` };
  if (policy === 'legends') {
    const s = await getDoc(doc(db, COL.follows, `${other.uid}_${store.get().user.uid}`)).catch(() => null);
    if (!s?.exists()) return { ok: false, why: `${other.displayName} only accepts messages from Legends they follow.` };
  }
  return { ok: true };
}

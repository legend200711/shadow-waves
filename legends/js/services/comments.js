import { db } from '../core/firebase.js';
import {
  collection, query, orderBy, limit, onSnapshot, writeBatch, doc, increment, serverTimestamp, deleteDoc, updateDoc,
} from '../core/fb.js';
import { COL } from '../core/config.js';
import { store } from '../core/store.js';
import { parseTags } from '../core/format.js';
import { notify } from './notifications.js';
import { getUserByUsername } from './users.js';

export function watchComments(postId, cb, max = 100) {
  return onSnapshot(query(collection(db, COL.posts, postId, 'comments'), orderBy('createdAt', 'desc'), limit(max)),
    s => cb(s.docs.map(d => ({ id: d.id, ...d.data() })).filter(c => !store.get().blocked.has(c.authorId))),
    e => { console.error('[comments]', e); cb([], e); });
}

export async function addComment(post, text, replyTo = null) {
  const { user, profile } = store.get();
  if (!user || !profile) throw Object.assign(new Error('auth'), { userMessage: 'Sign in to comment.' });
  const t = text.trim().slice(0, 500);
  if (!t) return;
  const { mentions } = parseTags(t);
  const ref = doc(collection(db, COL.posts, post.id, 'comments'));
  const b = writeBatch(db);
  b.set(ref, {
    authorId: user.uid, authorName: profile.displayName, authorUsername: profile.username || '',
    authorAvatar: profile.avatar || '', text: t, mentions,
    replyTo: replyTo ? { id: replyTo.id, username: replyTo.authorUsername || '' } : null,
    createdAt: serverTimestamp(),
  });
  b.update(doc(db, COL.posts, post.id), { comments: increment(1) });
  await b.commit();
  notify(post.creatorId, 'comment', { postId: post.id, commentId: ref.id, text: t.slice(0, 120), thumb: post.thumbnailUrl || '' });
  for (const m of mentions) {
    const u = await getUserByUsername(m).catch(() => null);
    if (u && u.uid !== post.creatorId) notify(u.uid, 'mention', { postId: post.id, commentId: ref.id, text: t.slice(0, 120) });
  }
}

export async function deleteComment(post, commentId) {
  const b = writeBatch(db);
  b.delete(doc(db, COL.posts, post.id, 'comments', commentId));
  b.update(doc(db, COL.posts, post.id), { comments: increment(-1) });
  await b.commit();
}

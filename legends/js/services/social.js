/**
 * social.js — the Legends graph.
 *   follows/{follower}_{followee}   one doc per follow edge
 *   waveBlocks/{blocker}_{blocked}  blocks (existing collection)
 * "Legends" = your followers + following. Mutual follows are "Bonded Legends" (friends).
 */
import { db } from '../core/firebase.js';
import {
  doc, getDoc, writeBatch, increment, serverTimestamp, collection, query, where, orderBy,
  limit, getDocs, onSnapshot, startAfter,
} from '../core/fb.js';
import { COL } from '../core/config.js';
import { store, myUid } from '../core/store.js';
import { notify } from './notifications.js';
import { getUser } from './users.js';
import { getDocsIndexed, desc } from '../core/index-fallback.js';

const edgeId = (a, b) => `${a}_${b}`;

export async function follow(targetUid) {
  const me = myUid(); if (!me || me === targetUid) return;
  if (store.get().following.has(targetUid)) return;
  const b = writeBatch(db);
  b.set(doc(db, COL.follows, edgeId(me, targetUid)), { follower: me, followee: targetUid, createdAt: serverTimestamp() });
  b.update(doc(db, COL.users, targetUid), { followerCount: increment(1) });
  b.update(doc(db, COL.users, me), { followingCount: increment(1) });
  await b.commit();
  const f = new Set(store.get().following); f.add(targetUid); store.set({ following: f });
  notify(targetUid, 'follow', {});
}
export async function unfollow(targetUid) {
  const me = myUid(); if (!me) return;
  const ref = doc(db, COL.follows, edgeId(me, targetUid));
  if (!(await getDoc(ref)).exists()) return;
  const b = writeBatch(db);
  b.delete(ref);
  b.update(doc(db, COL.users, targetUid), { followerCount: increment(-1) });
  b.update(doc(db, COL.users, me), { followingCount: increment(-1) });
  await b.commit();
  const f = new Set(store.get().following); f.delete(targetUid); store.set({ following: f });
}
/** Remove someone who follows me. */
export async function removeFollower(followerUid) {
  const me = myUid(); if (!me) return;
  const ref = doc(db, COL.follows, edgeId(followerUid, me));
  if (!(await getDoc(ref)).exists()) return;
  const b = writeBatch(db);
  b.delete(ref);
  b.update(doc(db, COL.users, me), { followerCount: increment(-1) });
  b.update(doc(db, COL.users, followerUid), { followingCount: increment(-1) });
  await b.commit();
}
export async function isFollowedBy(otherUid) {
  const me = myUid(); if (!me) return false;
  return (await getDoc(doc(db, COL.follows, edgeId(otherUid, me)))).exists();
}

/** Keep store.following / store.blocked in sync for the signed-in user. */
export function watchMyGraph(uid) {
  const u1 = onSnapshot(query(collection(db, COL.follows), where('follower', '==', uid), limit(2000)),
    s => store.set({ following: new Set(s.docs.map(d => d.data().followee)) }),
    e => console.warn('[graph] following', e.code));
  const u2 = onSnapshot(query(collection(db, COL.blocks), where('blockerId', '==', uid), limit(1000)),
    s => store.set({ blocked: new Set(s.docs.map(d => d.data().blockedId)) }),
    e => console.warn('[graph] blocks', e.code));
  return () => { u1(); u2(); };
}

async function listEdges(field, uid, otherField, cursor, max = 30) {
  const edges = [collection(db, COL.follows), where(field, '==', uid)];
  const page = cursor ? [startAfter(cursor), limit(max)] : [limit(max)];
  // Newest first needs the follows (field, createdAt) index; without it, each page is sorted on the device.
  const { docs, last } = await getDocsIndexed(`Connections (${field})`,
    query(...edges, orderBy('createdAt', 'desc'), ...page), query(...edges, ...page), desc('createdAt'));
  const users = (await Promise.all(docs.map(d => getUser(d.data()[otherField])))).filter(Boolean);
  return { users, cursor: last, done: docs.length < max };
}
export const listFollowers = (uid, cursor) => listEdges('followee', uid, 'follower', cursor);
export const listFollowing = (uid, cursor) => listEdges('follower', uid, 'followee', cursor);

/** Bonded Legends = mutual follows. */
export async function listBonded(uid) {
  const [a, b] = await Promise.all([
    getDocs(query(collection(db, COL.follows), where('follower', '==', uid), limit(500))),
    getDocs(query(collection(db, COL.follows), where('followee', '==', uid), limit(500))),
  ]);
  const followers = new Set(b.docs.map(d => d.data().follower));
  const mutual = a.docs.map(d => d.data().followee).filter(x => followers.has(x));
  return (await Promise.all(mutual.slice(0, 100).map(x => getUser(x)))).filter(Boolean);
}

export async function block(targetUid) {
  const me = myUid(); if (!me || me === targetUid) return;
  // Blocking also severs the follow graph in both directions.
  if (store.get().following.has(targetUid)) await unfollow(targetUid).catch(() => {});
  await removeFollower(targetUid).catch(() => {});
  const b = writeBatch(db);
  b.set(doc(db, COL.blocks, edgeId(me, targetUid)), { blockerId: me, blockedId: targetUid, createdAt: serverTimestamp() });
  await b.commit();
  const s = new Set(store.get().blocked); s.add(targetUid); store.set({ blocked: s });
}
export async function unblock(targetUid) {
  const me = myUid(); if (!me) return;
  const b = writeBatch(db); b.delete(doc(db, COL.blocks, edgeId(me, targetUid))); await b.commit();
  const s = new Set(store.get().blocked); s.delete(targetUid); store.set({ blocked: s });
}
export async function listBlocked(uid) {
  const s = await getDocs(query(collection(db, COL.blocks), where('blockerId', '==', uid), limit(200)));
  return (await Promise.all(s.docs.map(d => getUser(d.data().blockedId)))).filter(Boolean);
}
/** Has `otherUid` blocked me? (Rules let the blocked party read the edge.) */
export async function hasBlockedMe(otherUid) {
  const me = myUid(); if (!me) return false;
  try { return (await getDoc(doc(db, COL.blocks, edgeId(otherUid, me)))).exists(); }
  catch (e) { return e.code === 'permission-denied'; }
}

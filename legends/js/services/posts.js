/**
 * posts.js — posts are stored in the existing `videos` collection so classic
 * Wave uploads appear in Legends.  mediaType: 'video' | 'photo' | 'text'.
 * place: 'global' = made for the Global Feed (words, or words with pictures; every text post): not on Home.
 * kind: 'post' (default), 'replay' (a saved live) or 'clip' (cut from a replay) — see replays.js.
 */
import { db } from '../core/firebase.js';
import {
  doc, getDoc, addDoc, updateDoc, deleteDoc, collection, query, where, orderBy, limit,
  startAfter, getDocs, serverTimestamp, increment, writeBatch,
} from '../core/fb.js';
import { COL, APP } from '../core/config.js';
import { store } from '../core/store.js';
import { parseTags } from '../core/format.js';
import { getDocsIndexed, desc } from '../core/index-fallback.js';
import { requireFeature } from './platform.js';
import { restrictionOf } from '../../shared/admin-roles.js';

export function normalizePost(id, d = {}) {
  const mediaType = d.mediaType || (d.videoUrl || d.r2Key || d.cloudflareVideoId ? 'video' : (d.photoUrls?.length ? 'photo' : 'text'));
  return {
    id, mediaType,
    videoUrl: d.videoUrl || '',
    photoUrls: d.photoUrls || (mediaType === 'photo' && d.thumbnailUrl ? [d.thumbnailUrl] : []),
    thumbnailUrl: d.thumbnailUrl || d.photoUrls?.[0] || '',
    caption: d.caption ?? d.description ?? d.title ?? '',
    title: d.title || '',
    creatorId: d.creatorId,
    creatorName: d.creatorName || d.creatorDisplayName || 'Legend',
    creatorUsername: d.creatorUsername || '',
    creatorAvatar: d.creatorAvatar || '',
    flames: Math.max(0, d.flames ?? d.likes ?? 0),
    dailyFlames: Math.max(0, d.dailyFlames || 0),
    comments: Math.max(0, d.comments || 0),
    shares: Math.max(0, d.shares || 0),
    views: Math.max(0, d.views || 0),
    giftCoins: Math.max(0, d.giftCoins || 0),
    tags: d.tags || [],
    topic: d.topic || d.category || '',
    visibility: d.visibility || 'public',
    allowComments: d.allowComments !== false,
    status: d.status || 'published',
    removedReason: d.status === 'removed' ? String(d.removedReason || '') : '',
    width: d.width || 0, height: d.height || 0,
    duration: d.duration || 0,
    createdAt: d.createdAt || null,
    // Live replays and clips (replays.js)
    place: d.place === 'global' || mediaType === 'text' ? 'global' : '',
    kind: d.kind === 'replay' || d.kind === 'clip' ? d.kind : 'post',
    moment: d.moment || '',
    r2Key: d.r2Key || '',
    size: d.size || 0,
    mimeType: d.mimeType || '',
    replay: d.kind === 'replay' ? {
      clipPolicy: d.replay?.clipPolicy || 'off',
      liveStartedAt: d.replay?.liveStartedAt || null, liveEndedAt: d.replay?.liveEndedAt || null,
      cohosts: d.replay?.cohosts || [], uploading: !!d.replay?.upload,
    } : null,
    clip: d.kind === 'clip' ? {
      replayId: d.clip?.replayId || '', hostId: d.clip?.hostId || '', hostName: d.clip?.hostName || 'Legend',
      hostUsername: d.clip?.hostUsername || '', hostAvatar: d.clip?.hostAvatar || '',
      start: d.clip?.start || 0, end: d.clip?.end || 0, highlight: !!d.clip?.highlight,
    } : null,
    reviewedAt: d.reviewedAt || null,
  };
}
/** Total "flame power" shown on posts: a Daily Flame is worth 10. */
export const flamePower = p => p.flames + p.dailyFlames * APP.dailyFlameValue;

const READY = new Set(['published', 'ready', undefined, null, '']);
const visible = p => READY.has(p.status) && !store.get().blocked.has(p.creatorId) && (p.mediaType !== 'video' || p.videoUrl);

/**
 * Feed pages. mode: 'foryou' (newest public) | 'trending' (most viewed) | 'legends' (people I follow)
 */
export async function feedPage(mode, cursor = null, topic = null) {
  const base = collection(db, COL.posts);
  const filters = [where('status', '==', 'published'), where('visibility', '==', 'public')];
  if (mode === 'legends') {
    const ids = [...store.get().following].slice(0, 30);
    if (!ids.length) return { posts: [], cursor: null, done: true, empty: 'no-following' };
    filters.unshift(where('creatorId', 'in', ids));
  }
  if (topic) filters.unshift(where('topic', '==', topic));
  const sort = mode === 'trending' ? 'views' : 'createdAt';
  const page = cursor ? [startAfter(cursor), limit(APP.feedPageSize)] : [limit(APP.feedPageSize)];
  // Each ordering needs its videos index; without it, a page is sorted on the device.
  const { docs, last, fromCache } = await getDocsIndexed(`Feed (${mode}${topic ? ', topic' : ''})`,
    query(base, ...filters, orderBy(sort, 'desc'), ...page), query(base, ...filters, ...page), desc(sort, { missingFirst: sort !== 'views' }));
  // Offline the device answers from what it already has: those posts show; none means "not
  // loaded yet", not "no posts", and a short page isn't the end of the feed.
  if (fromCache && !docs.length) throw Object.assign(new Error('The feed needs a connection.'), { code: 'unavailable', offline: true });
  return {
    // Full live replays live in Live Feed → Replays and on Legend Files; clips show here like any video.
    // What was made for the Global Feed stays there (a topic, in Search, shows both).
    posts: docs.map(d => normalizePost(d.id, d.data())).filter(p => visible(p) && p.kind !== 'replay' && (topic || p.place !== 'global')),
    cursor: last,
    done: !fromCache && docs.length < APP.feedPageSize,
  };
}

/**
 * Global Feed, newest first. Read in the same order as Home (an index the database already has) and
 * sorted out here, so it needs no index of its own: at most 5 reads of 20 posts for one page.
 */
export async function globalPage(cursor = null) {
  const size = 20, posts = [];
  const filters = [where('status', '==', 'published'), where('visibility', '==', 'public')];
  for (let i = 0; i < 5; i++) {
    const page = cursor ? [startAfter(cursor), limit(size)] : [limit(size)];
    const { docs, last, fromCache } = await getDocsIndexed('Global Feed',
      query(collection(db, COL.posts), ...filters, orderBy('createdAt', 'desc'), ...page), query(collection(db, COL.posts), ...filters, ...page), desc('createdAt'));
    if (fromCache && !docs.length) {
      if (posts.length) break;
      throw Object.assign(new Error('The feed needs a connection.'), { code: 'unavailable', offline: true });
    }
    posts.push(...docs.map(d => normalizePost(d.id, d.data())).filter(p => p.place === 'global' && visible(p)));
    cursor = last || cursor;
    if (!fromCache && docs.length < size) return { posts, cursor, done: true };
    if (posts.length >= 8) break;
  }
  return { posts, cursor, done: false };
}

export async function getPost(id) {
  const s = await getDoc(doc(db, COL.posts, id));
  return s.exists() ? normalizePost(s.id, s.data()) : null;
}

/** Posts on a Legend File. Owners see everything; others see public (+followers-only if following). */
export async function userPosts(uid, { mediaType = null, cursor = null, max = 24 } = {}) {
  const mine = store.get().user?.uid === uid;
  const build = withFollowers => {
    const parts = [where('creatorId', '==', uid)];
    if (!mine) {
      parts.push(where('status', '==', 'published'));
      parts.push(withFollowers ? where('visibility', 'in', ['public', 'followers']) : where('visibility', '==', 'public'));
    }
    parts.push(orderBy('createdAt', 'desc'), limit(max));
    if (cursor) parts.push(startAfter(cursor));
    return query(collection(db, COL.posts), ...parts);
  };
  const withFollowers = !mine && store.get().following.has(uid);
  let snap;
  try { snap = await getDocs(build(withFollowers)); }
  catch (e) {
    // A follow that was just tapped may not be committed yet; show public posts meanwhile.
    if (!withFollowers || e.code !== 'permission-denied') throw e;
    snap = await getDocs(build(false));
  }
  let posts = snap.docs.map(d => normalizePost(d.id, d.data()));
  if (mediaType) posts = posts.filter(p => p.mediaType === mediaType);
  return { posts, cursor: snap.docs.at(-1) || null, done: snap.docs.length < max };
}

export async function createPost({ mediaType, caption = '', visibility = 'public', topic = '', allowComments = true, media = {}, place = '' }) {
  const { user, profile } = store.get();
  if (!user || !profile) throw new Error('Sign in first.');
  if (restrictionOf(profile).blocked) throw Object.assign(new Error('restricted'), { userMessage: 'Your account is restricted, so you can\'t post right now.' });
  requireFeature('uploads');
  const text = caption.trim().slice(0, 2200);
  if (mediaType === 'text' && text.length < 2) throw Object.assign(new Error('empty'), { userMessage: 'Write something to share.' });
  const { tags, mentions } = parseTags(text);
  const data = {
    mediaType,
    caption: text,
    description: text,                          // legacy field read by classic pages
    title: text.split('\n')[0].slice(0, 80) || (mediaType === 'photo' ? 'Photo' : 'Video'),
    titleLower: text.split('\n')[0].slice(0, 80).toLowerCase(),
    tags, mentions, topic, category: topic,
    visibility, allowComments,
    videoUrl: media.videoUrl || '',
    r2Key: media.r2Key || null,
    storagePath: media.storagePath || null,
    photoUrls: media.photoUrls || [],
    thumbnailUrl: media.thumbnailUrl || media.photoUrls?.[0] || '',
    duration: media.duration || null,
    width: media.width || null, height: media.height || null,
    creatorId: user.uid,
    creatorName: profile.displayName,
    creatorUsername: profile.username || '',
    creatorAvatar: profile.avatar || '',
    views: 0, likes: 0, flames: 0, dailyFlames: 0, comments: 0, shares: 0, giftCoins: 0,
    status: 'published',
    app: 'legends',
    ...(place === 'global' || mediaType === 'text' ? { place: 'global' } : {}),
    createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  };
  const ref = await addDoc(collection(db, COL.posts), data);
  await updateDoc(doc(db, COL.users, user.uid), { postCount: increment(1) }).catch(() => {});
  return { id: ref.id, mentions };
}

export async function updatePost(id, patch) {
  const allowed = {};
  if ('caption' in patch) {
    const text = patch.caption.trim().slice(0, 2200);
    Object.assign(allowed, { caption: text, description: text, ...parseTags(text) });
  }
  if ('visibility' in patch) allowed.visibility = patch.visibility;
  if ('allowComments' in patch) allowed.allowComments = !!patch.allowComments;
  allowed.updatedAt = serverTimestamp();
  await updateDoc(doc(db, COL.posts, id), allowed);
}

export async function deletePost(post) {
  const uid = store.get().user?.uid;
  // Replays and clips: the Worker removes the video file and the post (a clip's creator, or the
  // host of the live it was cut from). They never counted towards postCount.
  if (post.kind === 'replay' || post.kind === 'clip') {
    if (!uid || (post.creatorId !== uid && post.clip?.hostId !== uid)) throw new Error('You can only delete your own videos.');
    const { deleteMedia } = await import('./replays.js');
    return deleteMedia(post);
  }
  if (!uid || post.creatorId !== uid) throw new Error('You can only delete your own posts.');
  await deleteDoc(doc(db, COL.posts, post.id));
  await updateDoc(doc(db, COL.users, uid), { postCount: increment(-1) }).catch(() => {});
}

const viewed = new Set();
export function recordView(id) {
  if (viewed.has(id) || !store.get().user) return;
  viewed.add(id);
  updateDoc(doc(db, COL.posts, id), { views: increment(1) }).catch(() => {});
}
export function recordShare(id) {
  if (!store.get().user) return;
  updateDoc(doc(db, COL.posts, id), { shares: increment(1) }).catch(() => {});
}

/** Discovery search over posts by #tag or caption prefix. */
export async function searchPosts(term, max = 24) {
  const t = term.trim().toLowerCase().replace(/^#/, '');
  if (!t) return [];
  const base = collection(db, COL.posts);
  const tagged = [base, where('status', '==', 'published'), where('visibility', '==', 'public'), where('tags', 'array-contains', t)];
  const [byTag, byTitle] = await Promise.all([
    getDocsIndexed('Tag search', query(...tagged, orderBy('views', 'desc'), limit(max)), query(...tagged, limit(max * 4)), desc('views', { missingFirst: false }))
      .then(r => ({ docs: r.docs.slice(0, max) })).catch(e => { console.warn(e); return { docs: [] }; }),
    getDocs(query(base, where('status', '==', 'published'), where('visibility', '==', 'public'), where('titleLower', '>=', t), where('titleLower', '<=', t + '\uf8ff'), limit(max))).catch(e => { console.warn(e); return { docs: [] }; }),
  ]);
  const map = new Map();
  [...byTag.docs, ...byTitle.docs].forEach(d => map.set(d.id, normalizePost(d.id, d.data())));
  return [...map.values()].filter(visible);
}

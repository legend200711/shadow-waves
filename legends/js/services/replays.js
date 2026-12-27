/**
 * replays.js — live replays and the clips cut from them.
 *
 * Both are documents in the existing `videos` collection (so Flames, comments, shares, gifts,
 * reports and the reel player work on them as on any video post):
 *   kind 'replay'  status recording → processing → published (or failed); visibility public |
 *                  followers | private; replay: { clipPolicy 'off'|'approval'|'open', liveStartedAt,
 *                  liveEndedAt, cohosts[], upload (only while uploading) }
 *   kind 'clip'    status published | pending (waiting for the host) | rejected; moment
 *                  funny|gaming|unexpected|music|community; clip: { replayId, hostId, hostName,
 *                  hostUsername, hostAvatar, start, end (seconds in the replay), highlight }
 * Files: legends/replays/{uid}/{id}.webm and legends/clips/{uid}/{id}.webm in R2, uploaded and
 * served by the Worker (/legends/media/*), which only serves them to people allowed to watch.
 * Replays and clips don't count towards a Legend File's post count.
 */
import { db, auth } from '../core/firebase.js';
import {
  doc, getDoc, setDoc, updateDoc, collection, query, where, orderBy, limit, startAfter, getDocs, serverTimestamp,
} from '../core/fb.js';
import { COL, WORKER_URL } from '../core/config.js';
import { store } from '../core/store.js';
import { parseTags } from '../core/format.js';
import { getDocsIndexed, desc } from '../core/index-fallback.js';
import { normalizePost } from './posts.js';
import { notify } from './notifications.js';

export const CLIP_POLICIES = [
  ['off', 'Off', 'Only you can clip your replays'],
  ['approval', 'With my approval', 'Viewers send clips; you approve each one'],
  ['open', 'Anyone', 'Viewers\' clips are published right away'],
];
export const MOMENTS = [
  ['funny', 'Funny moments', 'laugh'],
  ['gaming', 'Gaming highlights', 'battle'],
  ['unexpected', 'Unexpected moments', 'sparkle'],
  ['music', 'Music performances', 'music'],
  ['community', 'Community moments', 'users'],
];
export const momentLabel = m => MOMENTS.find(x => x[0] === m)?.[1] || 'Moments';
export const CLIP_MAX_S = 60, HIGHLIGHT_MAX_S = 600, CLIP_MIN_S = 2;
export const DEFAULT_SETTINGS = { record: true, visibility: 'public', viewerClips: 'off' };
export const replaySettings = (profile = store.get().profile) => ({ ...DEFAULT_SETTINGS, ...(profile?.replaySettings || {}) });
/** Record this Legend's lives? Only once they turned it on (recordChosen): it keeps the phone busy for the whole live. */
export const recordsLives = (s = replaySettings()) => s.record !== false && s.recordChosen === true;

/* ═══════════════ Worker: uploads, links, delete ═══════════════ */

const delay = ms => new Promise(r => setTimeout(r, ms));
class MediaError extends Error {}
/** Retries network failures and server errors (not refusals) with backoff. */
export async function retrying(fn, { tries = 6, base = 800, signal } = {}) {
  for (let i = 0; ; i++) {
    try { return await fn(); }
    catch (e) {
      if (signal?.aborted) throw e;
      const retry = !(e instanceof MediaError) || e.status >= 500 || e.status === 429 || e.status === 408;
      if (!retry || i >= tries - 1) throw e;
      await delay(base * 2 ** i + Math.random() * 300);
    }
  }
}
async function mediaApi(path, body = {}) {
  const idToken = await auth.currentUser.getIdToken();
  let r;
  try {
    r = await fetch(`${WORKER_URL}/legends/media/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken, ...body }) });
  } catch { throw new Error('Could not reach the video server. Check your connection.'); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = r.status === 404 && !d.error ? 'The video server is out of date: redeploy the Worker.' : d.message || d.error || `Video server error (${r.status})`;
    throw Object.assign(new MediaError(msg), { status: r.status, code: d.error });
  }
  return d;
}
export const startUpload = (kind, id, mime) => mediaApi('start', { kind, id, mime });
export const completeUpload = (key, uploadId, parts) => mediaApi('complete', { key, uploadId, parts });
export const abortUpload = (key, uploadId) => mediaApi('abort', { key, uploadId }).catch(() => {});

/** Upload one part (bytes: Uint8Array/Blob). Returns its etag. */
export async function uploadPart(key, uploadId, n, bytes, { signal } = {}) {
  return retrying(async () => {
    const idToken = await auth.currentUser.getIdToken();
    let r;
    try {
      r = await fetch(`${WORKER_URL}/legends/media/part?${new URLSearchParams({ key, uploadId, part: String(n) })}`, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream', Authorization: `Bearer ${idToken}` }, body: bytes, signal,
      });
    } catch (e) { if (signal?.aborted) throw e; throw new Error('Upload interrupted (network).'); }
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.etag) throw Object.assign(new MediaError(d.message || d.error || `Upload failed (${r.status})`), { status: r.status, code: d.error });
    return d.etag;
  }, { signal });
}

/** Upload a whole file (a clip) in equal parts. Returns { key, size }. */
export async function uploadMediaFile(kind, id, blob, { onProgress, signal } = {}) {
  const { key, uploadId, partSize } = await retrying(() => startUpload(kind, id, blob.type || 'video/webm'));
  try {
    const parts = [];
    for (let n = 1, at = 0; at < blob.size; n++, at += partSize) {
      const etag = await uploadPart(key, uploadId, n, blob.slice(at, Math.min(blob.size, at + partSize)), { signal });
      parts.push({ partNumber: n, etag });
      onProgress?.(Math.min(1, (at + partSize) / blob.size));
    }
    const done = await retrying(() => completeUpload(key, uploadId, parts));
    return { key, size: done.size ?? blob.size };
  } catch (e) { abortUpload(key, uploadId); throw e; }
}

/** A URL that plays this replay/clip for me: its plain URL when public, else a signed link. */
const links = new Map(); // id → { url, until }
export async function playableUrl(video, { fresh = false } = {}) {
  if (video.status === 'published' && video.visibility === 'public' && video.videoUrl) return video.videoUrl;
  const hit = !fresh && links.get(video.id);
  if (hit && hit.until > Date.now()) return hit.url;
  const d = await mediaApi('url', { id: video.id });
  links.set(video.id, { url: d.url, until: d.exp * 1000 - 10 * 60 * 1000 });
  return d.url;
}

/** Deletes a replay or clip: the file and the post (the creator, or the host for a clip). */
export async function deleteMedia(video) {
  await mediaApi('delete', { id: video.id });
  links.delete(video.id);
}

/* ═══════════════ Documents ═══════════════ */

const ref = id => doc(db, COL.posts, id);
export const newVideoId = () => doc(collection(db, COL.posts)).id;
export const mediaUrl = key => `${WORKER_URL}/${key}`;

/** Replays and clips use the posts normalizer (which knows kind, replay and clip). */
export const normalizeMedia = normalizePost;
export async function getMedia(id) {
  const s = await getDoc(ref(id));
  return s.exists() ? normalizeMedia(s.id, s.data()) : null;
}

/** The creator changes a replay's title, visibility or clip permission. */
export async function updateReplay(id, { title, visibility, clipPolicy } = {}) {
  const patch = { updatedAt: serverTimestamp() };
  if (title != null) {
    const t = title.trim().slice(0, 120) || 'Live replay';
    Object.assign(patch, { title: t, titleLower: t.toLowerCase(), caption: t, description: t, ...parseTags(t) });
  }
  if (visibility) patch.visibility = visibility;
  if (clipPolicy) patch['replay.clipPolicy'] = clipPolicy;
  await updateDoc(ref(id), patch);
}

export async function saveReplaySettings(settings) {
  const uid = store.get().user.uid;
  const next = { ...replaySettings(), ...settings };
  await updateDoc(doc(db, COL.users, uid), { replaySettings: next });
  const prof = store.get().profile;
  if (prof) store.set({ profile: { ...prof, replaySettings: next } });
  return next;
}

/* ═══════════════ Lists ═══════════════ */

const PAGE = 12;
const notBlocked = p => !store.get().blocked.has(p.creatorId) && !(p.clip && store.get().blocked.has(p.clip.hostId));
async function page(name, filters, sort, cursor, max = PAGE) {
  const base = collection(db, COL.posts);
  const tail = cursor ? [startAfter(cursor), limit(max)] : [limit(max)];
  const { docs, last } = await getDocsIndexed(name, query(base, ...filters, orderBy(sort, 'desc'), ...tail), query(base, ...filters, ...tail), desc(sort, { missingFirst: sort !== 'views' }));
  return { items: docs.map(d => normalizeMedia(d.id, d.data())).filter(notBlocked), cursor: last, done: docs.length < max };
}
const publicOf = kind => [where('kind', '==', kind), where('status', '==', 'published'), where('visibility', '==', 'public')];

/** Moments (clips) discovery: moment = one of MOMENTS or null; sort 'new' | 'popular'. */
export const momentsPage = ({ moment = null, sort = 'new', cursor = null, max } = {}) =>
  page(`Moments${moment ? ` (${moment})` : ''}${sort === 'popular' ? ' popular' : ''}`,
    [...publicOf('clip'), ...(moment ? [where('moment', '==', moment)] : [])], sort === 'popular' ? 'views' : 'createdAt', cursor, max);
/** Public replays, newest (or most watched) first. */
export const replaysPage = ({ sort = 'new', cursor = null, max } = {}) =>
  page(`Replays${sort === 'popular' ? ' popular' : ''}`, publicOf('replay'), sort === 'popular' ? 'views' : 'createdAt', cursor, max);
/** Published public clips of one replay. */
export const clipsOfReplay = (replayId, { cursor = null, max = 24 } = {}) =>
  page('Clips of a replay', [where('kind', '==', 'clip'), where('clip.replayId', '==', replayId), where('status', '==', 'published'), where('visibility', '==', 'public')], 'createdAt', cursor, max);
/** Clips waiting for my approval (I'm the host of their live). */
export const clipRequests = ({ cursor = null, max = 30 } = {}) =>
  page('Clip requests', [where('kind', '==', 'clip'), where('clip.hostId', '==', store.get().user.uid), where('status', '==', 'pending')], 'createdAt', cursor, max);
/** Every clip of my lives, whatever its status. */
export const clipsOfMyLives = ({ cursor = null, max = 30 } = {}) =>
  page('Clips of my lives', [where('kind', '==', 'clip'), where('clip.hostId', '==', store.get().user.uid)], 'createdAt', cursor, max);

/** Replays on a Legend File: the owner sees all of theirs; others the ones they may watch. */
export async function userReplays(uid, { cursor = null, max = PAGE } = {}) {
  const me = store.get().user?.uid;
  if (uid === me) return page('My replays', [where('creatorId', '==', uid), where('kind', '==', 'replay')], 'createdAt', cursor, max);
  const following = store.get().following.has(uid);
  const vis = following ? where('visibility', 'in', ['public', 'followers']) : where('visibility', '==', 'public');
  try { return await page('Replays on a Legend File', [where('creatorId', '==', uid), where('kind', '==', 'replay'), where('status', '==', 'published'), vis], 'createdAt', cursor, max); }
  catch (e) {
    if (!following || e.code !== 'permission-denied') throw e;
    return page('Replays on a Legend File', [where('creatorId', '==', uid), where('kind', '==', 'replay'), where('status', '==', 'published'), where('visibility', '==', 'public')], 'createdAt', cursor, max);
  }
}
/** My own clips (any status). */
export const myClips = ({ cursor = null, max = 30 } = {}) =>
  page('My clips', [where('creatorId', '==', store.get().user.uid), where('kind', '==', 'clip')], 'createdAt', cursor, max);

/* ═══════════════ Clips ═══════════════ */

/** What I may do with this replay: { can, status ('published'|'pending'), reason }. */
export function clipPermission(replay) {
  const me = store.get().user?.uid;
  if (!replay || replay.kind !== 'replay') return { can: false, reason: 'Not a replay.' };
  if (replay.creatorId === me) return { can: true, status: 'published', own: true };
  if (replay.status !== 'published' || replay.visibility !== 'public') return { can: false, reason: 'Only public replays can be clipped by viewers.' };
  if (store.get().blocked.has(replay.creatorId)) return { can: false, reason: 'You blocked this Legend.' };
  const p = replay.replay?.clipPolicy || 'off';
  if (p === 'open') return { can: true, status: 'published' };
  if (p === 'approval') return { can: true, status: 'pending' };
  return { can: false, reason: `${replay.creatorName} doesn't allow clips of this replay.` };
}

/**
 * Publishes a cut clip: upload, then its post. clip = result of cutClip/reencodeClip
 * ({ blob, startMs, endMs, durationMs, width, height }).
 */
export async function publishClip(replay, clip, { caption = '', moment = 'funny', visibility = 'public', thumb = null, onProgress, signal } = {}) {
  const { user, profile } = store.get();
  const perm = clipPermission(replay);
  if (!perm.can) throw new Error(perm.reason);
  const id = newVideoId();
  const blob = clip.blob;
  const { key, size } = await uploadMediaFile('clip', id, blob, { onProgress: f => onProgress?.(0.9 * f), signal });
  let thumbnailUrl = '';
  if (thumb) {
    try { const { uploadImage } = await import('./uploads.js'); thumbnailUrl = (await uploadImage('thumbnails', thumb, { maxDim: 720 })).url; }
    catch (e) { console.warn('[clips] cover', e.message); }
  }
  thumbnailUrl ||= replay.thumbnailUrl || '';
  const text = (caption || '').trim().slice(0, 300);
  const title = text.split('\n')[0].slice(0, 80) || `Clip from ${replay.creatorName}'s live`;
  const highlight = clip.durationMs > CLIP_MAX_S * 1000 + 500;
  const data = {
    kind: 'clip', mediaType: 'video', moment,
    caption: text, description: text, title, titleLower: title.toLowerCase(), ...parseTags(text),
    topic: replay.topic || '', category: replay.topic || '',
    status: perm.status, visibility: perm.own ? visibility : 'public', allowComments: true,
    videoUrl: mediaUrl(key), r2Key: key, mimeType: blob.type || 'video/webm', size,
    thumbnailUrl, duration: Math.round(clip.durationMs) / 1000, width: clip.width || null, height: clip.height || null,
    creatorId: user.uid, creatorName: profile.displayName, creatorUsername: profile.username || '', creatorAvatar: profile.avatar || '',
    clip: {
      replayId: replay.id, hostId: replay.creatorId, hostName: replay.creatorName, hostUsername: replay.creatorUsername || '',
      hostAvatar: replay.creatorAvatar || '', start: Math.round(clip.startMs) / 1000, end: Math.round(clip.endMs) / 1000, highlight, by: user.uid,
    },
    views: 0, likes: 0, flames: 0, dailyFlames: 0, comments: 0, shares: 0, giftCoins: 0,
    app: 'legends', createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  };
  try { await setDoc(ref(id), data); }
  catch (e) {
    // The host may have changed the clip permission meanwhile: don't leave the file behind.
    const idToken = await auth.currentUser.getIdToken();
    fetch(`${WORKER_URL}/${key}`, { method: 'DELETE', headers: { Authorization: `Bearer ${idToken}` } }).catch(() => {});
    if (e.code === 'permission-denied') throw new Error('This replay can\'t be clipped any more (its creator changed the setting).');
    throw e;
  }
  onProgress?.(1);
  if (!perm.own) notify(replay.creatorId, perm.status === 'pending' ? 'clip_request' : 'clip_new', { postId: id, replayId: replay.id, fromUsername: profile.username || '' });
  return { id, status: perm.status };
}

/** The host approves or rejects a clip of their live (or takes a published one down). */
export async function reviewClip(clip, approve) {
  await updateDoc(ref(clip.id), { status: approve ? 'published' : 'rejected', reviewedAt: serverTimestamp() });
  notify(clip.creatorId, approve ? 'clip_approved' : 'clip_rejected', { postId: clip.id, replayId: clip.clip?.replayId || '', fromUsername: store.get().profile?.username || '' });
}

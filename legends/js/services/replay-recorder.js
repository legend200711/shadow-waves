/**
 * replay-recorder.js — records a live on the host's phone and turns it into a replay.
 *
 *   start   creates the replay's post (status 'recording', private) and an R2 upload, then
 *           records the stage (media/stage-recorder.js). Every chunk is indexed (media/webm.js)
 *           and kept in IndexedDB (media/idb.js) until it has been uploaded.
 *   during  equal-sized parts go up as soon as their bytes are final, so little is left to send
 *           when the live ends. Part 1 (which gets the rebuilt header) waits for the end.
 *   stop    the end of the recording: the rebuilt header (real duration, seek index) and the
 *           remaining parts are uploaded and the upload completed. The host's choice from the
 *           end-of-live sheet (title, who can watch, viewer clips, or discard) is applied when
 *           both are done; without a choice the replay is kept private.
 *   crash   if the app is closed or crashes mid-live, the next start of the app finishes the
 *           replay from what is in IndexedDB (privately) and says so.
 *
 * A browser that can't record WebM records MP4 (older Safari): it's stored as recorded, with no
 * rebuilt header, so it plays but seeks less well, and clips are cut by re-encoding.
 */
import { db } from '../core/firebase.js';
import { doc, setDoc, updateDoc, getDoc, serverTimestamp, deleteField, Timestamp } from '../core/fb.js';
import { COL } from '../core/config.js';
import { store } from '../core/store.js';
import { WebmIndexer, buildReplayHead, closingPatch, applyPatches, partRawRange, RESERVE, WebmError } from '../media/webm.js';
import { StageRecorder, recordingSupported, pickMimeType } from '../media/stage-recorder.js';
import * as IDB from '../media/idb.js';
import {
  startUpload, uploadPart, completeUpload, abortUpload, retrying, deleteMedia, newVideoId, mediaUrl, replaySettings,
} from './replays.js';

export { recordingSupported };
export const MAX_RECORDING_MS = 6 * 3600 * 1000;
const listeners = new Set();
const emit = () => listeners.forEach(fn => { try { fn(); } catch {} });
/** Called whenever a recording or a replay being saved changes state. */
export function onReplayState(fn) { listeners.add(fn); return () => listeners.delete(fn); }

let current = null;                   // the session being recorded on this page
const finishing = new Map();          // id → Promise of finish()
const saving = new Map();             // id → session being saved (for progress in the UI)
export const activeSession = () => current;
/** Replays being saved on this page right now (sessions: state, progress, error). */
export const savingSessions = () => [...saving.values()];

const ms = t => (t?.toMillis ? t.toMillis() : typeof t === 'number' ? t : null);

/* ═══════════════ A recording session ═══════════════ */
class ReplaySession {
  constructor(rec) {
    this.rec = rec;                   // the IndexedDB record (persisted on every change that matters)
    this.id = rec.id;
    this.webm = !rec.raw;             // false → raw mode: the file is the recording as is
    this.chunks = [];                 // chunk records in order (blob dropped once uploaded)
    this.patches = [];
    this.cues = [];
    this.queue = Promise.resolve();
    this.state = rec.state;           // recording | paused | stopped | uploading | done | failed | discarded
    this.progress = 0;                // finishing: share uploaded (0–1)
    this.error = null;
    this.cohosts = new Map((rec.cohosts || []).map(c => [c.uid, c]));
  }
  get partSize() { return this.rec.partSize; }
  /** Recording bytes that part k holds (raw mode: the same bytes as the file). */
  rawRange(k) {
    if (!this.webm) return [(k - 1) * this.partSize, k * this.partSize];
    return partRawRange(k, this.partSize, RESERVE);
  }
  get last() { return this.chunks.at(-1) || null; }
  get bytes() { return this.last?.end || 0; }
  get closedEnd() { return this.webm ? (this.last?.closedEnd || 0) : this.bytes; }

  /* ── Recording ── */
  push(blob) {
    this.queue = this.queue.then(() => this.take(blob)).catch(e => this.fail(e));
    return this.queue;
  }
  async take(blob) {
    if (this.broken) return; // the recording can't be read past an earlier error: it ends there
    const start = this.bytes, end = start + blob.size;
    let info = { cues: [], patches: [], safeEnd: end, closedEnd: end, open: null, lastTime: -1 };
    if (this.webm) {
      try {
        const r = this.ix.push(new Uint8Array(await blob.arrayBuffer()));
        info = { cues: r.cues, patches: r.patches, safeEnd: r.safeEnd, closedEnd: r.closedEnd, open: r.open, lastTime: r.lastTime };
        if (r.header && !this.rec.header) { this.rec.header = r.header; await IDB.recs.put(this.rec); }
      } catch (e) {
        if (!(e instanceof WebmError) || this.chunks.length) { this.broken = true; throw Object.assign(e, { stop: true }); }
        // Not a recording we can index: keep it as recorded (raw mode) from the start.
        console.warn('[replay] stored without a rebuilt header:', e.message);
        this.webm = false; this.rec.raw = true; this.rec.nextPart = 1; await IDB.recs.put(this.rec);
      }
    }
    const c = { rec: this.id, seq: this.chunks.length + 1, start, end, blob, ...info };
    this.chunks.push(c);
    this.patches.push(...info.patches);
    this.cues.push(...info.cues);
    try { await IDB.chunks.put(c); }
    catch (e) {
      this.chunks.pop(); this.broken = true;
      throw Object.assign(new Error('Recording stopped: your phone is out of storage space.'), { stop: true, cause: e });
    }
    this.pump();
  }
  /** Uploads every part whose bytes are final (in order, one at a time). */
  async pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (!this.finishing && this.rec.uploadId) {
        const k = this.rec.nextPart, [, b] = this.rawRange(k);
        if (this.closedEnd < b || (this.webm && !this.rec.header)) break;
        const etag = await uploadPart(this.rec.key, this.rec.uploadId, k, await this.read(...this.rawRange(k)));
        this.rec.etags[k] = etag; this.rec.nextPart = k + 1;
        await IDB.recs.put(this.rec);
        await this.dropUploaded();
      }
      this.uploadError = null;
    } catch (e) {
      // Offline or the server is busy: keep recording, try again in a little while.
      console.warn('[replay] part upload', e.message);
      this.uploadError = e;
      clearTimeout(this.retryT);
      this.retryT = setTimeout(() => this.pump(), 15000);
    } finally { this.pumping = false; }
  }
  /** Recording bytes [a, b) with every known cluster size written in. */
  async read(a, b) {
    const pieces = [];
    for (const c of this.chunks) {
      if (c.end <= a || c.start >= b) continue;
      if (!c.blob) throw new Error('A part of the recording is missing from this phone.');
      pieces.push(c.blob.slice(Math.max(a, c.start) - c.start, Math.min(b, c.end) - c.start));
    }
    const bytes = new Uint8Array(await new Blob(pieces).arrayBuffer());
    if (bytes.length !== b - a) throw new Error('A part of the recording is missing from this phone.');
    return this.webm ? applyPatches(bytes, a, this.patches) : bytes;
  }
  /** Frees chunks that were uploaded (part 1's bytes are kept: its header is rebuilt at the end). */
  async dropUploaded() {
    const upTo = this.rawRange(this.rec.nextPart)[0];
    const keepBelow = this.webm ? this.partSize - RESERVE : 0;
    const done = this.chunks.filter(c => c.blob && c.end <= upTo && c.start >= keepBelow);
    if (!done.length) return;
    done.forEach(c => { c.blob = null; });
    await IDB.chunks.putMany(done);
  }
  fail(e) {
    console.error('[replay] recording', e);
    this.error = e;
    // What was recorded until then is saved; the live goes on.
    if (e.stop && this.recorder && this.recorder.state !== 'stopped') stopRecording(this).catch(() => {});
    this.onError?.(e);
    emit();
  }

  noteCohosts(seats) {
    let changed = false;
    for (const [uid, s] of Object.entries(seats || {})) {
      if (this.cohosts.has(uid)) continue;
      this.cohosts.set(uid, { uid, name: s.name || 'Legend', avatar: s.avatar || '' });
      changed = true;
    }
    if (changed) { this.rec.cohosts = [...this.cohosts.values()].slice(0, 20); IDB.recs.put(this.rec).catch(() => {}); }
  }
  pause() { this.recorder?.pause(); this.state = 'paused'; emit(); }
  resume() { this.recorder?.resume(); this.state = 'recording'; emit(); }
  get elapsed() { return this.recorder ? this.recorder.elapsed : this.rec.elapsed || 0; }

  async stopRecording() {
    if (!this.recorder || this.recorder.state === 'stopped') return;
    clearTimeout(this.limitT); clearTimeout(this.thumbT);
    await this.recorder.stop();
    await this.queue;
    this.rec.elapsed = this.recorder.elapsed;
    this.rec.state = 'stopped'; this.state = 'stopped';
    this.rec.liveEndedAt = Date.now();
    await IDB.recs.put(this.rec);
    if (current === this) current = null;
    updateDoc(doc(db, COL.posts, this.id), { status: 'processing', 'replay.liveEndedAt': serverTimestamp(), updatedAt: serverTimestamp() }).catch(() => {});
    emit();
  }

  /* ── The end: upload the rest and publish (or keep private, or discard) ── */
  async finish() {
    if (this.finishing) return this.finishing;
    this.finishing = (async () => {
      this.state = 'uploading'; this.rec.state = 'uploading'; emit();
      await IDB.recs.put(this.rec);
      clearTimeout(this.retryT);
      while (this.pumping) await new Promise(r => setTimeout(r, 100));
      if (this.rec.choice?.discard) return this.discardNow();
      const plan = this.plan();
      const P = this.partSize;
      const n = Math.max(1, Math.ceil(plan.total / P));
      const early = this.webm ? this.rec.nextPart : 1; // parts [2, early) (webm) went up during the live
      for (let k = 1; k <= n; k++) {
        if (this.rec.choice?.discard) return this.discardNow();
        const uploadedEarly = this.webm ? (k >= 2 && k < early) : k < this.rec.nextPart;
        if (!(uploadedEarly && this.rec.etags[k]) && !this.rec.final?.[k]) {
          const bytes = await plan.read((k - 1) * P, Math.min(plan.total, k * P));
          const etag = await uploadPart(this.rec.key, this.rec.uploadId, k, bytes);
          this.rec.etags[k] = etag;
          (this.rec.final ||= {})[k] = true;
          await IDB.recs.put(this.rec);
        }
        this.progress = k / n; emit();
      }
      const parts = Array.from({ length: n }, (_, i) => ({ partNumber: i + 1, etag: this.rec.etags[i + 1] }));
      await retrying(() => completeUpload(this.rec.key, this.rec.uploadId, parts));
      this.rec.uploaded = { total: plan.total, durationMs: plan.durationMs };
      this.rec.state = 'uploaded';
      await IDB.recs.put(this.rec);
      await this.publish();
    })();
    try { await this.finishing; }
    catch (e) {
      this.error = e; this.state = 'failed';
      this.finishing = null;
      emit();
      throw e;
    }
    return this.finishing;
  }
  /** The stored file: { total, durationMs, read(a, b) → Uint8Array of stored bytes [a, b) }. */
  plan() {
    const last = this.last;
    if (!last) throw new Error('Nothing was recorded.');
    if (!this.webm) {
      const total = last.end;
      return { total, durationMs: this.rec.elapsed || 0, read: (a, b) => this.read(a, b) };
    }
    const header = this.rec.header;
    if (!header) throw new Error('Nothing was recorded.');
    const rawEnd = last.safeEnd;
    if (!this.closing) { this.closing = closingPatch(last.open, rawEnd); if (this.closing) this.patches.push(this.closing); }
    const lastTime = this.chunks.reduce((m, c) => Math.max(m, c.lastTime ?? -1), -1);
    const { head, tail, total, durationMs } = buildReplayHead(header, { rawEnd, cues: this.cues, lastTime, reserve: RESERVE });
    const F = header.firstCluster, R = RESERVE;
    const read = async (a, b) => {
      const out = new Uint8Array(b - a);
      const put = async (s0, s1, get) => { const x = Math.max(a, s0), y = Math.min(b, s1); if (x < y) out.set(await get(x - s0, y - s0), x - a); };
      await put(0, F + R, async (x, y) => head.subarray(x, y));
      await put(F + R, rawEnd + R, (x, y) => this.read(F + x, F + y));
      await put(rawEnd + R, total, async (x, y) => tail.subarray(x, y));
      return out;
    };
    return { total, durationMs, read };
  }
  /** Applies the host's choice (or keeps the replay private) once the file is complete. */
  async publish() {
    if (this.rec.choice?.discard) return this.discardNow();
    const ch = this.rec.choice || {};
    this.rec.choiceApplied = this.rec.choice || null;
    let thumbnailUrl = this.rec.thumbnailUrl || '';
    if (!thumbnailUrl && this.rec.thumb) {
      try {
        const { uploadImage } = await import('./uploads.js');
        thumbnailUrl = (await uploadImage('thumbnails', this.rec.thumb, { maxDim: 720 })).url;
        this.rec.thumbnailUrl = thumbnailUrl; await IDB.recs.put(this.rec);
      } catch (e) { console.warn('[replay] cover', e.message); }
    }
    const t = (ch.title || this.rec.title || 'Live replay').trim().slice(0, 120);
    const patch = {
      status: 'published', visibility: ch.visibility || 'private',
      title: t, titleLower: t.toLowerCase(), caption: t, description: t,
      duration: Math.round(this.rec.uploaded.durationMs) / 1000, size: this.rec.uploaded.total,
      width: this.rec.width || null, height: this.rec.height || null, mimeType: this.rec.mime.split(';')[0],
      'replay.clipPolicy': ch.clipPolicy || this.rec.clipPolicy || 'off',
      'replay.cohosts': this.rec.cohosts || [],
      'replay.upload': deleteField(),
      updatedAt: serverTimestamp(),
    };
    if (thumbnailUrl) patch.thumbnailUrl = thumbnailUrl;
    if (this.rec.liveEndedAt) patch['replay.liveEndedAt'] = Timestamp.fromMillis(this.rec.liveEndedAt);
    try { await retrying(() => updateDoc(doc(db, COL.posts, this.id), patch), { tries: 4 }); }
    catch (e) {
      if (e.code !== 'not-found') throw e;
      // The replay was deleted (from another device) while it was being saved: drop the file too.
      const { auth } = await import('../core/firebase.js');
      const idToken = await auth.currentUser.getIdToken();
      await fetch(mediaUrl(this.rec.key), { method: 'DELETE', headers: { Authorization: `Bearer ${idToken}` } }).catch(() => {});
      this.state = 'discarded';
      await this.cleanup();
      emit();
      return;
    }
    this.rec.state = 'done'; this.state = 'done'; this.progress = 1;
    this.visibility = patch.visibility;
    // A choice made while this was being published (the sheet is often answered meanwhile).
    const late = this.rec.choice && this.rec.choice !== this.rec.choiceApplied ? this.rec.choice : null;
    if (late && late !== ch) {
      try {
        if (late.discard) { await deleteMedia({ id: this.id }); this.state = 'discarded'; }
        else { const { updateReplay } = await import('./replays.js'); await retrying(() => updateReplay(this.id, late), { tries: 4 }); this.visibility = late.visibility || this.visibility; }
      } catch (e) { console.warn('[replay] applying the choice', e.message); }
    }
    await this.cleanup();
    emit();
  }
  /** Records the host's choice; applied now if the file is already complete. */
  async choose(choice) {
    this.rec.choice = { ...choice };
    if (this.rec.state === 'done') {
      // Already saved: change it, or delete it.
      if (choice.discard) return deleteMedia({ id: this.id }).then(() => { this.state = 'discarded'; emit(); });
      const { updateReplay } = await import('./replays.js');
      await updateReplay(this.id, choice);
      this.visibility = choice.visibility;
      emit();
      return;
    }
    await IDB.recs.put(this.rec).catch(() => {});
    if (choice.discard && !this.finishing) return this.discardNow();
  }
  async discardNow() {
    this.state = 'discarded';
    await abortUpload(this.rec.key, this.rec.uploadId);
    await deleteMedia({ id: this.id }).catch(e => console.warn('[replay] discard', e.message));
    await this.cleanup();
    emit();
  }
  async cleanup() {
    await IDB.chunks.delAll(this.id).catch(() => {});
    await IDB.recs.del(this.id).catch(() => {});
    this.chunks = [];
    finishing.delete(this.id);
    setTimeout(() => { if (saving.get(this.id) === this) { saving.delete(this.id); emit(); } }, 8000);
  }
}

/* ═══════════════ Public API ═══════════════ */

/**
 * Starts recording a live. root = the room element; getAudioTracks() = tracks to mix;
 * room = the live room (title, category, startedAt). Resolves to the session.
 */
export async function startRecording({ root, getAudioTracks, room, onError }) {
  if (current) return current;
  if (!recordingSupported()) throw new Error('This browser can\'t record lives.');
  const { user, profile } = store.get();
  const settings = replaySettings(profile);
  const mime = pickMimeType();
  const ext = mime.startsWith('video/mp4') ? 'mp4' : 'webm';
  const id = newVideoId();
  const key = `legends/replays/${user.uid}/${id}.${ext}`;
  const up = await retrying(() => startUpload('replay', id, mime), { tries: 3 });
  if (up.key !== key) throw new Error('The video server answered with an unexpected file name.');
  const title = (room.title || `${profile.displayName}'s live`).slice(0, 120);
  try {
    await setDoc(doc(db, COL.posts, id), {
      kind: 'replay', mediaType: 'video', status: 'recording', visibility: 'private',
      r2Key: key, videoUrl: mediaUrl(key), mimeType: mime.split(';')[0],
      title, titleLower: title.toLowerCase(), caption: title, description: title, tags: [], mentions: [],
      topic: room.category || '', category: room.category || '', allowComments: true,
      creatorId: user.uid, creatorName: profile.displayName, creatorUsername: profile.username || '', creatorAvatar: profile.avatar || '',
      replay: { clipPolicy: settings.viewerClips, liveStartedAt: room.startedAt || serverTimestamp(), cohosts: [], upload: { id: up.uploadId } },
      duration: 0, views: 0, likes: 0, flames: 0, dailyFlames: 0, comments: 0, shares: 0, giftCoins: 0,
      app: 'legends', createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
    });
  } catch (e) { abortUpload(key, up.uploadId); throw e; }
  const rec = {
    id, uid: user.uid, key, uploadId: up.uploadId, partSize: up.partSize, mime, raw: ext !== 'webm',
    state: 'recording', createdAt: Date.now(), title, category: room.category || '', clipPolicy: settings.viewerClips,
    liveStartedAt: ms(room.startedAt) || Date.now(), header: null, etags: {}, nextPart: ext === 'webm' ? 2 : 1,
    choice: null, thumb: null, cohosts: [], elapsed: 0,
  };
  await IDB.recs.put(rec);
  const s = new ReplaySession(rec);
  s.ix = new WebmIndexer();
  s.onError = onError;
  s.recorder = new StageRecorder({
    root, getAudioTracks, label: profile.username ? `@${profile.username}` : '',
    onChunk: b => s.push(b),
    onError: e => s.fail(Object.assign(e, { stop: true })),
  });
  try { s.recorder.start(); }
  catch (e) { await s.discardNow(); throw e; }
  rec.width = s.recorder.width; rec.height = s.recorder.height; rec.mime = s.recorder.mimeType || mime;
  await IDB.recs.put(rec);
  s.state = 'recording';
  current = s;
  // A cover picture a few seconds in, once co-hosts' video has had time to appear.
  s.thumbT = setTimeout(async () => { const b = await s.recorder.snapshot(); if (b) { rec.thumb = b; IDB.recs.put(rec).catch(() => {}); } }, 4000);
  // Recordings stop after 6 hours (the live goes on).
  s.limitT = setTimeout(() => { s.stopRecording().then(() => finishSession(s)).catch(() => {}); onError?.(new Error('Recording stopped after 6 hours; the live goes on.')); }, MAX_RECORDING_MS);
  emit();
  return s;
}

/** Stops recording (the live may go on) and starts saving in the background. */
export async function stopRecording(session = current) {
  if (!session) return null;
  await session.stopRecording();
  finishSession(session);
  return session;
}
function finishSession(s) {
  saving.set(s.id, s);
  if (!finishing.has(s.id)) finishing.set(s.id, s.finish().catch(e => { console.warn('[replay] saving failed', e.message); }));
  return finishing.get(s.id);
}
/** Tries again to save a replay whose saving failed (e.g. it was offline). */
export const retrySaving = s => { finishing.delete(s.id); s.error = null; return finishSession(s); };

/**
 * Finishes replays left unfinished by a crash or a closed tab (this user's only). Each one is
 * saved privately; onSaved(n) reports how many were saved.
 */
export async function recoverReplays({ onSaved, onFailed } = {}) {
  const uid = store.get().user?.uid;
  if (!uid || !globalThis.indexedDB) return;
  let list;
  try { list = (await IDB.recs.all()).filter(r => r.uid === uid && r.id !== current?.id && !finishing.has(r.id)); }
  catch { return; }
  let saved = 0;
  for (const rec of list) {
    const s = new ReplaySession(rec);
    saving.set(rec.id, s);
    const job = (async () => {
      const snap = await getDoc(doc(db, COL.posts, rec.id)).catch(() => null);
      if (snap && !snap.exists()) { // deleted elsewhere meanwhile
        await abortUpload(rec.key, rec.uploadId);
        return s.cleanup();
      }
      s.chunks = (await IDB.chunks.of(rec.id)).sort((a, b) => a.seq - b.seq);
      s.chunks.forEach(c => { s.patches.push(...(c.patches || [])); s.cues.push(...(c.cues || [])); });
      if (!s.chunks.length || (!rec.raw && !rec.header)) {
        await updateDoc(doc(db, COL.posts, rec.id), { status: 'failed', updatedAt: serverTimestamp() }).catch(() => {});
        await abortUpload(rec.key, rec.uploadId);
        await s.cleanup();
        onFailed?.(rec);
        return;
      }
      if (rec.state === 'done') return s.cleanup();
      if (rec.state === 'uploaded') await s.publish();
      else await s.finish();
      saved++;
    })().catch(async e => {
      console.warn('[replay] recovery', e.message);
      if (e.code === 10024 || /multipart upload does not exist/i.test(e.message || '')) {
        // The unfinished upload expired (R2 drops them after a week): nothing left to save.
        await updateDoc(doc(db, COL.posts, rec.id), { status: 'failed', updatedAt: serverTimestamp() }).catch(() => {});
        await s.cleanup();
        onFailed?.(rec);
      }
    });
    finishing.set(rec.id, job);
    await job;
    finishing.delete(rec.id);
  }
  if (saved) onSaved?.(saved);
}


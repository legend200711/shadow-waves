/**
 * clipper.js — cuts a clip out of a stored replay, in the browser.
 *
 * WebM replays (the normal case) are cut without re-encoding (webm.js cutClip): only the bytes
 * of the chosen stretch are downloaded, with HTTP range requests, and copied into a new file
 * that starts on the key frame at or before the chosen start (at most ~2 s earlier). It takes
 * seconds and keeps the original quality.
 * Anything else (an MP4 replay from an older iPhone, or a file without a usable index) is
 * re-encoded instead: played once, hidden, from start to end, and recorded (takes as long as
 * the clip).
 */
import { readReplayIndex, cutClip, keyframeTimes, WebmError } from './webm.js';
import { pickMimeType } from './stage-recorder.js';

/** Reads byte ranges of a URL (the Worker serves ranges for replays). */
export async function rangeSource(url) {
  const head = await fetch(url, { headers: { Range: 'bytes=0-0' } });
  if (head.status === 403) throw new Error('You don\'t have access to this replay.');
  if (!head.ok) throw new Error(`The replay could not be read (${head.status}).`);
  const total = Number((head.headers.get('Content-Range') || '').split('/')[1]) || Number(head.headers.get('Content-Length')) || 0;
  await head.body?.cancel?.().catch(() => {});
  if (!total) throw new Error('The video server did not say how big the replay is.');
  return {
    size: total,
    async read(a, b) {
      if (b <= a) return new Uint8Array(0);
      for (let attempt = 0; ; attempt++) {
        try {
          const r = await fetch(url, { headers: { Range: `bytes=${a}-${b - 1}` } });
          if (r.status !== 206 && r.status !== 200) throw new Error(`Reading the replay failed (${r.status}).`);
          const buf = new Uint8Array(await r.arrayBuffer());
          return r.status === 200 ? buf.subarray(a, b) : buf;
        } catch (e) {
          if (attempt >= 3) throw e;
          await new Promise(res => setTimeout(res, 700 * (attempt + 1)));
        }
      }
    },
  };
}

const indexes = new Map(); // url → Promise<index>
/** The replay's key frame index (cached per URL): { index, keyframes (ms), durationMs } or null. */
export async function loadIndex(url, mimeType = '') {
  if (mimeType && !/webm/i.test(mimeType)) return null;
  const key = url.split('?')[0];
  if (!indexes.has(key)) indexes.set(key, (async () => {
    const src = await rangeSource(url);
    const index = await readReplayIndex(src, { maxScan: 64 * 1024 * 1024 });
    return { index, src, keyframes: keyframeTimes(index), durationMs: index.durationMs };
  })().catch(e => { indexes.delete(key); throw e; }));
  const r = await indexes.get(key);
  return { ...r, src: await rangeSource(url) }; // fresh source: signed links change
}

/**
 * Cut [startMs, endMs] from the replay at url. Returns { blob, startMs, endMs, durationMs,
 * width, height, copied (true: no re-encode) }.
 */
export async function makeClip(url, { startMs, endMs, mimeType = 'video/webm', onProgress, signal } = {}) {
  if (/webm/i.test(mimeType)) {
    try {
      const { index, src } = await loadIndex(url, mimeType);
      const c = await cutClip(src, index, { startMs, endMs, onProgress });
      return { blob: new Blob(c.parts, { type: 'video/webm' }), startMs: c.startMs, endMs: c.endMs, durationMs: c.durationMs, width: c.width, height: c.height, copied: true };
    } catch (e) {
      if (!(e instanceof WebmError)) throw e;
      console.warn('[clips] copying failed, re-encoding:', e.message);
    }
  }
  return reencode(url, { startMs, endMs, onProgress, signal });
}

/** Plays [startMs, endMs] once, hidden, and records it. */
export function reencode(url, { startMs, endMs, onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    const mime = pickMimeType();
    if (!mime) return reject(new Error('This browser can\'t make clips.'));
    const v = document.createElement('video');
    v.crossOrigin = 'anonymous'; v.playsInline = true; v.preload = 'auto'; v.src = url;
    v.style.cssText = 'position:fixed;width:2px;height:2px;opacity:0;pointer-events:none;left:0;top:0';
    document.body.appendChild(v);
    let ac = null, rec = null, raf = 0, done = false;
    const chunks = [];
    const cleanup = () => { cancelAnimationFrame(raf); v.pause(); v.removeAttribute('src'); v.load(); v.remove(); ac?.close().catch(() => {}); };
    const fail = e => { if (done) return; done = true; try { rec?.state !== 'inactive' && rec?.stop(); } catch {} cleanup(); reject(e); };
    signal?.addEventListener('abort', () => fail(Object.assign(new Error('Cancelled'), { cancelled: true })));
    v.onerror = () => fail(new Error('The replay could not be played for cutting.'));
    v.onloadedmetadata = () => { v.currentTime = startMs / 1000; };
    v.onseeked = () => {
      if (rec) return;
      const canvas = Object.assign(document.createElement('canvas'), { width: v.videoWidth || 540, height: v.videoHeight || 960 });
      const g = canvas.getContext('2d', { alpha: false });
      ac = new AudioContext();
      const dest = ac.createMediaStreamDestination();
      try { ac.createMediaElementSource(v).connect(dest); } catch { /* no audio */ }
      const stream = new MediaStream([...canvas.captureStream(30).getVideoTracks(), ...dest.stream.getAudioTracks()]);
      rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 1_200_000, audioBitsPerSecond: 64_000 });
      rec.ondataavailable = e => e.data.size && chunks.push(e.data);
      rec.onstop = () => {
        if (done) return; done = true;
        const durationMs = (v.currentTime * 1000) - startMs;
        cleanup();
        resolve({ blob: new Blob(chunks, { type: mime.split(';')[0] }), startMs, endMs: startMs + durationMs, durationMs, width: canvas.width, height: canvas.height, copied: false });
      };
      const draw = () => {
        g.drawImage(v, 0, 0, canvas.width, canvas.height);
        onProgress?.(Math.min(1, (v.currentTime * 1000 - startMs) / (endMs - startMs)));
        if (v.currentTime * 1000 >= endMs || v.ended) { try { rec.stop(); } catch {} return; }
        raf = requestAnimationFrame(draw);
      };
      rec.start(1000);
      ac.resume().catch(() => {});
      v.play().then(() => { raf = requestAnimationFrame(draw); }, () => fail(new Error('Playing the replay for cutting was blocked. Tap again.')));
    };
  });
}

/** A still from a video blob/URL at time t (seconds), as a JPEG blob, or null. */
export function frameAt(src, t = 0.5) {
  return new Promise(resolve => {
    const v = document.createElement('video');
    const url = src instanceof Blob ? URL.createObjectURL(src) : src;
    v.muted = true; v.playsInline = true; v.preload = 'auto'; v.crossOrigin = 'anonymous'; v.src = url;
    const end = b => { if (src instanceof Blob) URL.revokeObjectURL(url); v.removeAttribute('src'); v.load(); resolve(b); };
    const timer = setTimeout(() => end(null), 8000);
    v.onloadedmetadata = () => { v.currentTime = Math.min(t, Math.max(0, (v.duration || 1) - 0.1)); };
    v.onseeked = () => {
      try {
        const c = Object.assign(document.createElement('canvas'), { width: v.videoWidth, height: v.videoHeight });
        c.getContext('2d').drawImage(v, 0, 0);
        c.toBlob(b => { clearTimeout(timer); end(b); }, 'image/jpeg', 0.82);
      } catch { clearTimeout(timer); end(null); }
    };
    v.onerror = () => { clearTimeout(timer); end(null); };
  });
}

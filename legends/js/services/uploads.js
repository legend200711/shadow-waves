/**
 * uploads.js — media pipeline.
 *   Images → resized/compressed in the browser (max 1600px JPEG) → Cloudflare R2
 *            via the Worker's authenticated /legends/upload endpoint.
 *   Video  → the existing Worker R2 multipart pipeline (/mpu/*), DMs included.
 *   Emulator runs (without ?r2) use the Firebase Storage emulator instead.
 * All uploads report progress via onProgress(0..1) and can be cancelled via AbortSignal.
 */
import { auth } from '../core/firebase.js';
import { loadStorage } from '../core/storage.js';
import { APP, R2_UPLOADS, WORKER_URL } from '../core/config.js';

export function checkFile(file, kind) {
  if (!file) return 'Choose a file first.';
  if (kind === 'image') {
    if (!file.type.startsWith('image/')) return 'That file isn\'t an image.';
    if (file.size > 25 * 1024 * 1024) return 'Images must be under 25 MB.';
  }
  if (kind === 'video') {
    if (!file.type.startsWith('video/')) return 'That file isn\'t a video.';
    if (file.size > APP.maxVideoBytes) return 'Videos must be under 2 GB.';
  }
  return null;
}

/** Resize an image file in the browser. Returns a Blob (image/jpeg). */
export async function compressImage(file, maxDim = 1600, quality = 0.86) {
  if (file.type === 'image/gif') return file; // keep animation
  const bmp = await createImageBitmap(file).catch(() => null);
  if (!bmp) return file;
  const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale), hgt = Math.round(bmp.height * scale);
  const c = document.createElement('canvas'); c.width = w; c.height = hgt;
  c.getContext('2d').drawImage(bmp, 0, 0, w, hgt);
  bmp.close?.();
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', quality));
  return blob && blob.size < file.size ? blob : file;
}

/** Grab a poster frame + duration + dimensions from a local video file. */
export function probeVideo(file) {
  return new Promise(resolve => {
    const url = URL.createObjectURL(file);
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = url;
    const done = (thumb = null) => {
      const sec = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : file.recordedSec || 0; // some browsers can't tell a recording's length
      resolve({ thumb, duration: Math.round(sec), width: v.videoWidth, height: v.videoHeight });
      URL.revokeObjectURL(url);
    };
    v.onloadedmetadata = () => { v.currentTime = Math.min(1, (v.duration || 2) / 3); };
    v.onseeked = () => {
      try {
        const scale = Math.min(1, 720 / Math.max(v.videoWidth, v.videoHeight));
        const c = document.createElement('canvas');
        c.width = Math.round(v.videoWidth * scale); c.height = Math.round(v.videoHeight * scale);
        c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
        c.toBlob(b => done(b), 'image/jpeg', 0.82);
      } catch { done(); }
    };
    v.onerror = () => done();
    setTimeout(() => done(), 15000);
  });
}

async function storageUpload(path, blob, { onProgress, signal, contentType } = {}) {
  const { storage, storageRef, uploadBytesResumable, getDownloadURL } = await loadStorage();
  if (signal?.aborted) throw Object.assign(new Error('Upload cancelled'), { cancelled: true }); // cancelled while the SDK loaded
  return new Promise((resolve, reject) => {
    const task = uploadBytesResumable(storageRef(storage, path), blob, { contentType: contentType || blob.type || 'application/octet-stream', cacheControl: 'public,max-age=31536000' });
    signal?.addEventListener('abort', () => task.cancel());
    task.on('state_changed',
      s => onProgress?.(s.totalBytes ? s.bytesTransferred / s.totalBytes : 0),
      e => reject(e.code === 'storage/canceled' ? Object.assign(new Error('Upload cancelled'), { cancelled: true }) : e),
      async () => resolve({ url: await getDownloadURL(task.snapshot.ref), path }));
  });
}

const rand = () => Math.random().toString(36).slice(2, 10);
const ext = (f, d) => (f.name?.split('.').pop() || d).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5) || d;

/** folder ∈ posts | avatars | covers | thumbnails | dm */
export async function uploadImage(folder, file, opts = {}) {
  const uid = auth.currentUser?.uid; if (!uid) throw new Error('Sign in first.');
  const blob = await compressImage(file, opts.maxDim || 1600, opts.quality);
  const path = folder === 'dm'
    ? `dmMedia/${uid}/${opts.convId}/${Date.now()}_${rand()}.jpg`
    : `${folder}/${uid}/${Date.now()}_${rand()}.${blob === file ? ext(file, 'jpg') : 'jpg'}`;
  if (R2_UPLOADS) return workerImageUpload(folder, blob, opts);
  return storageUpload(path, blob, { ...opts, contentType: blob.type || 'image/jpeg' });
}

async function workerImageUpload(folder, blob, { onProgress, signal } = {}) {
  const idToken = await auth.currentUser.getIdToken();
  const form = new FormData();
  form.append('folder', folder);
  form.append('idToken', idToken);
  form.append('file', blob, `image.${(blob.type || 'image/jpeg').split('/')[1] || 'jpg'}`);
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${WORKER_URL}/legends/upload`);
    xhr.upload.onprogress = e => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onload = () => {
      let body = {}; try { body = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status === 200 && body.url) return resolve({ url: body.url, r2Key: body.key });
      reject(new Error(body.message || (xhr.status === 404 ? 'Upload server is out of date — redeploy the Worker.' : `Upload failed (${xhr.status || 'network error'}).`)));
    };
    xhr.onerror = () => reject(new Error('Upload failed — could not reach the upload server.'));
    xhr.onabort = () => reject(Object.assign(new Error('Upload cancelled'), { cancelled: true }));
    if (signal?.aborted) return xhr.onabort(); // cancelled while the picture was being prepared
    signal?.addEventListener('abort', () => xhr.abort());
    xhr.send(form);
  });
}
/**
 * The photos of a post → { photoUrls, thumbnailUrl }. onStep(i, n, part) before and during photo i; (n, n) for the preview.
 * The preview is a small copy of the first photo for grids and Data saver (the photos themselves stay
 * full size). Optional: without it the first photo is used.
 */
export async function uploadPhotos(files, { signal, onStep = () => {} } = {}) {
  const photoUrls = [], n = files.length;
  for (let i = 0; i < n; i++) {
    onStep(i, n, 0);
    photoUrls.push((await uploadImage('posts', files[i], { signal, onProgress: p => onStep(i, n, p) })).url);
  }
  if (files[0].type === 'image/gif') return { photoUrls };
  onStep(n, n, 0);
  const small = await uploadImage('thumbnails', files[0], { maxDim: 640, quality: 0.8, signal }).catch(e => {
    if (e?.cancelled) throw e;
    console.warn('[upload] preview', e?.message || e);
    return null;
  });
  return { photoUrls, thumbnailUrl: small?.url || undefined };
}

/** Upload a video. Returns { url, r2Key? , path? } */
export async function uploadVideo(file, { onProgress, signal, folder = 'videos', convId } = {}) {
  const user = auth.currentUser; if (!user) throw new Error('Sign in first.');
  if (!R2_UPLOADS) {
    const path = folder === 'dm'
      ? `dmMedia/${user.uid}/${convId}/${Date.now()}_${rand()}.${ext(file, 'mp4')}`
      : `videos/${user.uid}/${Date.now()}_${rand()}.${ext(file, 'mp4')}`;
    return storageUpload(path, file, { onProgress, signal, contentType: file.type });
  }
  return uploadVideoR2(file, user, { onProgress, signal });
}

/** Production path — same contract as sfl-upload.html → wave-worker.js /mpu/*. */
async function uploadVideoR2(file, user, { onProgress, signal }) {
  const idToken = await user.getIdToken();
  const post = async (path, body) => {
    const r = await fetch(`${WORKER_URL}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(d.error || `Upload server error (${r.status})`), { status: r.status, data: d });
    return d;
  };
  const { r2UploadId, key } = await post('/mpu/create', { uid: user.uid, fileName: file.name, fileType: file.type || 'video/mp4', fileSize: file.size, idToken });
  const size = APP.r2PartSize, total = Math.ceil(file.size / size), parts = [];
  let sent = 0, presign = true;
  try {
    for (let i = 0; i < total; i++) {
      const partNumber = i + 1, slice = file.slice(i * size, Math.min((i + 1) * size, file.size));
      let res;
      for (let attempt = 1; attempt <= 4; attempt++) {
        if (signal?.aborted) throw Object.assign(new Error('Upload cancelled'), { cancelled: true });
        try {
          let url = null;
          if (presign) {
            const r = await fetch(`${WORKER_URL}/mpu/presign`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, r2UploadId, partNumber }), signal });
            if (r.ok) url = (await r.json()).presignedUrl; else presign = false;
          }
          res = await xhrPut(url || `${WORKER_URL}/mpu/part?${new URLSearchParams({ key, r2UploadId, partNumber: String(partNumber) })}`,
            url ? 'PUT' : 'POST', slice, signal, l => onProgress?.(Math.min(0.99, (sent + l) / file.size)));
          // If the bucket's CORS hides ETag from presigned PUTs, switch to the Worker proxy.
          if (url && !res.etag) { presign = false; throw new Error('ETag not exposed by R2 CORS'); }
          res = url ? { partNumber, etag: res.etag } : { partNumber: res.json.partNumber, etag: res.json.etag };
          break;
        } catch (e) {
          if (e.cancelled || attempt === 4) throw e;
          await new Promise(r => setTimeout(r, attempt * 2000));
        }
      }
      parts.push(res); sent += slice.size;
    }
    const { url } = await post('/mpu/complete', { key, r2UploadId, parts });
    onProgress?.(1);
    return { url, r2Key: key };
  } catch (e) {
    fetch(`${WORKER_URL}/mpu/abort`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, r2UploadId }) }).catch(() => {});
    throw e;
  }
}
function xhrPut(url, method, body, signal, onLoaded) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.upload.onprogress = e => e.lengthComputable && onLoaded(e.loaded);
    x.onload = () => {
      if (x.status < 200 || x.status >= 300) return reject(new Error(`Part upload failed (HTTP ${x.status})`));
      let json = null; try { json = JSON.parse(x.responseText); } catch {}
      resolve({ etag: (x.getResponseHeader('ETag') || '').replace(/"/g, ''), json });
    };
    x.onerror = () => reject(new Error('Network error during upload'));
    x.onabort = () => reject(Object.assign(new Error('Upload cancelled'), { cancelled: true }));
    signal?.addEventListener('abort', () => x.abort());
    x.open(method, url);
    if (method === 'POST') x.setRequestHeader('Content-Type', 'application/octet-stream');
    x.send(body);
  });
}

/**
 * recording.js — turns the camera into a video file for a post (ui/video-recorder.js).
 *
 * MP4 (H.264 + AAC) where the browser can record it, because every phone plays it; else WebM, which
 * browsers write without a length: it is rebuilt with its length and a seek index (webm.js).
 */
const TYPES = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4'];
const failed = new Set(); // kinds this device said it could record, and then couldn't
const pickType = () => (globalThis.MediaRecorder ? TYPES.find(t => { try { return !failed.has(t) && MediaRecorder.isTypeSupported(t); } catch { return false; } }) || '' : '');
export const canRecordVideo = () => !!(navigator.mediaDevices?.getUserMedia && pickType());

async function withLength(blob, type) {
  if (type !== 'video/webm') return blob;
  try {
    const W = await import('./webm.js');
    const bytes = new Uint8Array(await blob.arrayBuffer()), ix = new W.WebmIndexer();
    const r = ix.push(bytes), patches = [...r.patches], rawEnd = r.safeEnd;
    const close = W.closingPatch(r.open, rawEnd); if (close) patches.push(close);
    const { head, tail } = W.buildReplayHead(ix.header, { rawEnd, cues: r.cues, lastTime: r.lastTime });
    const first = ix.header.firstCluster;
    return new Blob([head, W.applyPatches(bytes.slice(first, rawEnd), first, patches), tail], { type });
  } catch (e) { console.warn('[record] kept as recorded', e?.message || e); return blob; }
}

/**
 * Records a camera stream. onDone({ file, seconds }) (file null: stopped before the first frame) comes once, after stop() or when the camera is taken
 * away (a phone call); onFail(error) when nothing usable was recorded. cancel(): neither.
 * The file carries `recordedSec`, for browsers that can't tell its length (services/uploads.js probeVideo).
 */
export function recordStream(stream, { onDone, onFail }) {
  const mimeType = pickType(), type = mimeType.split(';')[0], chunks = [];
  if (!mimeType) throw new Error('This browser can\'t record video');
  const rec = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 2_500_000, audioBitsPerSecond: 128_000 });
  let from = 0, to = 0, over = false;
  const elapsed = () => (from ? ((to || performance.now()) - from) / 1000 : 0);
  const fail = e => { if (over) return; over = true; failed.add(mimeType); onFail(e); };
  rec.onstart = () => { from = performance.now(); };
  rec.ondataavailable = e => { if (e.data?.size) chunks.push(e.data); };
  rec.onerror = e => { fail(e.error || new Error('Recording failed')); if (rec.state !== 'inactive') rec.stop(); };
  rec.onstop = async () => {
    if (over) return;
    to ||= performance.now();
    const seconds = elapsed();
    if (!chunks.length) { // stopped before the first frame: too short, not a kind of file that doesn't work
      if (seconds >= 1) return fail(new Error('Nothing was recorded'));
      over = true; return onDone({ seconds, file: null });
    }
    const blob = await withLength(new Blob(chunks, { type }), type);
    if (over) return; // closed meanwhile
    over = true;
    onDone({ seconds, file: Object.assign(new File([blob], `recording.${type === 'video/mp4' ? 'mp4' : 'webm'}`, { type }), { recordedSec: seconds }) });
  };
  rec.start(1000);
  return {
    elapsed,
    stop() { if (rec.state !== 'inactive') { to = performance.now(); rec.stop(); } },
    cancel() { over = true; if (rec.state !== 'inactive') rec.stop(); },
  };
}

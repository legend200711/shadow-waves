/**
 * recorder.js — records the studio's output (processed video + the untouched microphone) into a
 * video file for the Legends feed, on the device.
 *
 * WebM (VP9/VP8 + Opus) where the browser can record it, MP4 (H.264 + AAC) on Safari.
 * The result carries its real duration (MediaRecorder WebM files have none in their header),
 * ready to hand to the feed's existing upload flow.
 */

const TYPES = [
  'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm',
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4',
];
export const pickRecordingType = () => (globalThis.MediaRecorder ? TYPES.find(t => { try { return MediaRecorder.isTypeSupported(t); } catch { return false; } }) || '' : '');

export const MAX_RECORDING_MS = 10 * 60 * 1000; // a feed video, not a live: 10 minutes

/**
 * Browsers record WebM with no duration and no seek index. This rebuilds the file with both
 * (with Legends' replay WebM tools, legends/js/media/webm.js), so the feed player shows its length
 * and can seek. MP4 and anything that can't be rebuilt are returned as they are.
 */
export async function finalizeRecording(blob, type) {
  if (!/webm/.test(type)) return blob;
  try {
    const W = await import('../../../js/media/webm.js');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const ix = new W.WebmIndexer();
    const r = ix.push(bytes);
    const patches = [...r.patches];
    const rawEnd = r.safeEnd;
    const close = W.closingPatch(r.open, rawEnd); if (close) patches.push(close);
    const { head, tail } = W.buildReplayHead(ix.header, { rawEnd, cues: r.cues, lastTime: r.lastTime, app: 'LEGENDS Studio' });
    const F = ix.header.firstCluster;
    const body = W.applyPatches(bytes.slice(F, rawEnd), F, patches);
    return new Blob([head, body, tail], { type });
  } catch (e) {
    console.warn('[studio] recording kept as recorded (no seek index)', e);
    return blob;
  }
}

export class StudioRecorder {
  /** stream: the studio output. opts: { maxMs, videoBitsPerSecond, onTick(ms), onLimit() } */
  constructor(stream, { maxMs = MAX_RECORDING_MS, videoBitsPerSecond = 3_000_000, onTick, onLimit } = {}) {
    this.type = pickRecordingType();
    if (!this.type) throw new Error('This browser can\'t record video.');
    this.stream = stream; this.maxMs = maxMs; this.onTick = onTick; this.onLimit = onLimit;
    this.rec = new MediaRecorder(stream, { mimeType: this.type, videoBitsPerSecond, audioBitsPerSecond: 128_000 });
    this.chunks = [];
    this.rec.ondataavailable = e => { if (e.data?.size) this.chunks.push(e.data); };
    this.elapsed = 0; this.startedAt = 0; this.timer = null;
  }
  get state() { return this.rec.state; } // inactive | recording | paused
  get ms() { return this.elapsed + (this.rec.state === 'recording' ? performance.now() - this.startedAt : 0); }

  start() {
    this.rec.start(1000);
    this.startedAt = performance.now();
    this.timer = setInterval(() => {
      const ms = this.ms; this.onTick?.(ms);
      if (ms >= this.maxMs) { this.onLimit?.(); }
    }, 250);
  }
  pause() { if (this.rec.state !== 'recording') return; this.rec.pause(); this.elapsed += performance.now() - this.startedAt; }
  resume() { if (this.rec.state !== 'paused') return; this.rec.resume(); this.startedAt = performance.now(); }

  /** Stops and resolves to { file, blob, url, durationMs, type }. */
  stop() {
    clearInterval(this.timer);
    const durationMs = Math.round(this.ms);
    return new Promise((resolve, reject) => {
      if (this.rec.state === 'inactive') return reject(new Error('Not recording'));
      this.rec.onstop = async () => {
        const base = this.type.split(';')[0];
        const blob = await finalizeRecording(new Blob(this.chunks, { type: base }), base);
        const ext = base.includes('mp4') ? 'mp4' : 'webm';
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const file = new File([blob], `legends-studio-${stamp}.${ext}`, { type: base });
        resolve({ file, blob, url: URL.createObjectURL(blob), durationMs, type: base });
      };
      this.rec.onerror = e => reject(e.error || new Error('Recording failed'));
      this.rec.stop();
    });
  }
  cancel() { clearInterval(this.timer); try { if (this.rec.state !== 'inactive') this.rec.stop(); } catch {} this.chunks = []; }
}

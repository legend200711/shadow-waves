/**
 * stage-recorder.js — records what a live looks and sounds like, on the host's phone.
 *
 * LEGENDS lives are phone-to-phone (WebRTC mesh): there is no media server that could record
 * them. The host's phone already receives every co-host's video and audio, so it records the
 * live itself:
 *   • video: a canvas redraws the visible stage — every <video> in the room at its place on
 *     screen and cropped as it is there (1–6 co-host cameras, battles included), the elements
 *     marked data-rec (names, battle scores and timer), and a LEGENDS mark. The host's own
 *     camera is drawn unmirrored, as viewers see it. Chat, buttons and sheets are not recorded.
 *   • audio: the host's microphone and every co-host who can be heard, mixed with Web Audio.
 *   • MediaRecorder encodes it (WebM VP8/Opus, or MP4 where WebM can't be recorded) in
 *     2-second chunks with a key frame about every 2 seconds, so clips can start close to
 *     where they are cut.
 *
 * DOM hooks: data-rec="bg" (draw the element's background only, under the videos),
 * data-rec="box" (its background only, over the videos: a badge whose children draw their own
 * text), data-rec (background + text), data-rec-fill="<css colour>" (fill colour for elements
 * painted with gradients). A data-rec element holding an <img> (an avatar) is drawn with a CORS
 * copy of that picture, or without it when the picture can't be loaded that way: a canvas that
 * drew a cross-origin picture could no longer be recorded.
 */

const TYPES = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4'];
export const pickMimeType = () => (globalThis.MediaRecorder ? TYPES.find(t => MediaRecorder.isTypeSupported(t)) || '' : '');
export const recordingSupported = () => !!(globalThis.MediaRecorder && HTMLCanvasElement.prototype.captureStream && pickMimeType());

const FPS = 24;
const VIDEO_BPS = 1_000_000, AUDIO_BPS = 64_000;
const SLICE_MS = 2000, KEYFRAME_MS = 2000;

/* Timer that keeps ticking in a background tab (main-thread timers are throttled there). */
function ticker(ms, fn) {
  let w = null, t = null;
  try {
    const src = `let i=null;onmessage=e=>{clearInterval(i);if(e.data>0)i=setInterval(()=>postMessage(0),e.data)}`;
    w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    w.onmessage = fn;
    w.postMessage(ms);
  } catch { t = setInterval(fn, ms); }
  return () => { if (w) { w.postMessage(0); w.terminate(); } clearInterval(t); };
}

/** Draws `root`'s visible stage into a canvas. */
class Compositor {
  constructor(root, { width, height, label }) {
    this.root = root; this.label = label || '';
    this.canvas = Object.assign(document.createElement('canvas'), { width, height });
    this.ctx = this.canvas.getContext('2d', { alpha: false }); // opaque: smaller files, SimpleBlocks
    this.items = []; this.levels = [];
    this.layoutAt = 0;
    this.pics = new Map(); // src → Image (CORS copy) | null (can't be drawn)
  }
  /** A drawable copy of a picture, or null while it loads / when it can't be drawn safely. */
  pic(src) {
    if (!src || !/^(https?:|blob:|data:)/.test(src)) return null;
    if (this.pics.has(src)) { const im = this.pics.get(src); return im && im.complete && im.naturalWidth ? im : null; }
    if (this.pics.size > 64) return null;
    const im = new Image();
    im.crossOrigin = 'anonymous'; im.decoding = 'async';
    im.onerror = () => this.pics.set(src, null);
    im.src = src;
    this.pics.set(src, im);
    return null;
  }
  /** Where things are on screen (read 4 times a second; drawing uses the last answer). */
  layout() {
    const R = this.root.getBoundingClientRect();
    if (!R.width || !R.height) { this.items = []; this.levels = []; return; }
    const W = this.canvas.width, H = this.canvas.height;
    // Contain: the whole room is recorded (letterboxed if the screen turned since the start).
    const s = Math.min(W / R.width, H / R.height), ox = (W - R.width * s) / 2, oy = (H - R.height * s) / 2;
    const map = r => ({ x: ox + (r.left - R.left) * s, y: oy + (r.top - R.top) * s, w: r.width * s, h: r.height * s });
    const shown = (el, r) => r.width > 1 && r.height > 1 && r.right > R.left && r.left < R.right && r.bottom > R.top && r.top < R.bottom
      && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
    // Stacking: a camera box over another (a duel's corner box, the host's small box in Host vs
    // Guests' Host in the middle) is drawn after it, with all that is on it: its z-index (a box's
    // inline z-index, or data-rec-z), else 0, in page order within one level.
    const zOf = el => { const z = el.dataset.recZ ?? el.closest('.tile-live')?.style.zIndex; return Number.parseInt(z, 10) || 0; };
    const bg = [], videos = [], boxes = [];
    for (const el of this.root.querySelectorAll('[data-rec]')) {
      const r = el.getBoundingClientRect();
      if (!shown(el, r)) continue;
      const cs = getComputedStyle(el);
      const item = {
        z: zOf(el), rect: map(r), fill: el.dataset.recFill || cs.backgroundColor, radius: parseFloat(cs.borderTopLeftRadius) * s || 0,
        text: el.dataset.rec === 'bg' || el.dataset.rec === 'box' ? '' : (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60),
        color: cs.color, font: `${cs.fontWeight} ${Math.max(9, parseFloat(cs.fontSize) * s)}px ${cs.fontFamily}`,
        align: cs.justifyContent === 'flex-end' || cs.textAlign === 'right' ? 'right' : cs.textAlign === 'center' || cs.justifyContent === 'center' ? 'center' : 'left',
        padL: parseFloat(cs.paddingLeft) * s || 0, padR: parseFloat(cs.paddingRight) * s || 0,
      };
      const img = el.querySelector(':scope > img');
      if (img) { item.src = img.currentSrc || img.src; item.text = ''; }
      (el.dataset.rec === 'bg' ? bg : boxes).push(item);
    }
    for (const v of this.root.querySelectorAll('video, canvas.tl-blur')) {
      // A picture shown whole has a blurred copy of itself behind it (a canvas of a few pixels,
      // already blurred and darkened, stretched over its camera box): drawn in the box's place.
      const blur = v.classList.contains('tl-blur');
      const r = (blur ? v.parentElement : v).getBoundingClientRect();
      if (!shown(v, r)) continue;
      const cs = getComputedStyle(v), pos = cs.objectPosition.split(/\s+/).map(x => (/%$/.test(x) ? parseFloat(x) / 100 : 0.5));
      videos.push({ z: zOf(v), el: v, rect: map(r), contain: !blur && cs.objectFit === 'contain', blur, px: blur ? 0.5 : pos[0] ?? 0.5, py: blur ? 0.5 : pos[1] ?? 0.5 });
    }
    this.items = { bg, videos, boxes };
    // Drawn one stacking level at a time, lowest first: its backgrounds, pictures, then labels.
    const zs = [...new Set([...bg, ...videos, ...boxes].map(i => i.z))].sort((a, b) => a - b);
    this.levels = zs.map(z => ({ bg: bg.filter(i => i.z === z), videos: videos.filter(i => i.z === z), boxes: boxes.filter(i => i.z === z) }));
    this.layoutAt = performance.now();
  }
  draw() {
    const g = this.ctx, W = this.canvas.width, H = this.canvas.height;
    if (performance.now() - this.layoutAt > 250) this.layout();
    g.fillStyle = '#03060d'; g.fillRect(0, 0, W, H);
    for (const { bg, videos, boxes } of this.levels || []) {
      for (const b of bg) this.box(b);
      for (const { el, rect, contain, blur, px, py } of videos) {
        const vw = blur ? el.width : el.videoWidth, vh = blur ? el.height : el.videoHeight;
        if ((!blur && el.readyState < 2) || !vw || !vh) continue;
        const vr = vw / vh, tr = rect.w / rect.h;
        if (contain) {
          // object-fit: contain (a camera far from its box's shape is shown whole)
          let w = rect.w, hh = rect.h;
          if (vr > tr) hh = w / vr; else w = hh * vr;
          try { g.drawImage(el, rect.x + (rect.w - w) / 2, rect.y + (rect.h - hh) / 2, w, hh); } catch { /* frame not ready */ }
          continue;
        }
        // object-fit: cover, cropped where the box shows it (object-position: the host's framing)
        let sw = vw, sh = vh, sx = 0, sy = 0;
        if (vr > tr) { sw = sh * tr; sx = (vw - sw) * px; } else { sh = sw / tr; sy = (vh - sh) * py; }
        if (blur) {
          // The backdrop: its few pixels stretched over the box (smoothing keeps it soft), scaled
          // up a little as on screen. No canvas filter: it is already blurred and darkened.
          g.save(); g.beginPath(); g.rect(rect.x, rect.y, rect.w, rect.h); g.clip();
          try { g.drawImage(el, sx, sy, sw, sh, rect.x - rect.w * 0.075, rect.y - rect.h * 0.075, rect.w * 1.15, rect.h * 1.15); } catch { /* not drawn yet */ }
          g.restore();
          continue;
        }
        try { g.drawImage(el, sx, sy, sw, sh, rect.x, rect.y, rect.w, rect.h); } catch { /* frame not ready */ }
      }
      for (const b of boxes) this.box(b);
    }
    // LEGENDS mark, top left.
    g.save();
    g.font = `900 ${Math.round(H / 48)}px system-ui, sans-serif`;
    g.textBaseline = 'top';
    g.fillStyle = 'rgba(0,0,0,.35)';
    const mark = this.label ? `LEGENDS · ${this.label}` : 'LEGENDS';
    const mw = g.measureText(mark).width;
    g.fillRect(12, 12, mw + 16, H / 48 + 10);
    g.fillStyle = 'rgba(255,255,255,.9)';
    g.fillText(mark, 20, 17);
    g.restore();
  }
  box(b) {
    const g = this.ctx, { x, y, w, h } = b.rect;
    const path = () => { g.beginPath(); if (g.roundRect) g.roundRect(x, y, w, h, Math.min(b.radius, h / 2, w / 2)); else g.rect(x, y, w, h); };
    if (b.fill && !/rgba\(0, 0, 0, 0\)|transparent/.test(b.fill)) {
      g.fillStyle = b.fill;
      path();
      g.fill();
    }
    const im = b.src ? this.pic(b.src) : null;
    if (im) {
      g.save(); path(); g.clip();
      const ir = im.naturalWidth / im.naturalHeight, tr = w / h;
      let sw = im.naturalWidth, sh = im.naturalHeight, sx = 0, sy = 0;
      if (ir > tr) { sw = sh * tr; sx = (im.naturalWidth - sw) / 2; } else { sh = sw / tr; sy = (im.naturalHeight - sh) / 2; }
      try { g.drawImage(im, sx, sy, sw, sh, x, y, w, h); } catch { /* not decodable */ }
      g.restore();
    }
    if (b.text) {
      g.save();
      g.beginPath(); g.rect(x, y, w, h); g.clip();
      g.font = b.font; g.fillStyle = b.color || '#fff'; g.textBaseline = 'middle'; g.textAlign = b.align;
      const tx = b.align === 'right' ? x + w - b.padR : b.align === 'center' ? x + w / 2 : x + b.padL;
      g.fillText(b.text, tx, y + h / 2);
      g.restore();
    }
  }
}

/** Mixes audio tracks into one (tracks can come and go while recording). */
class Mixer {
  constructor() {
    this.ac = new AudioContext();
    this.dest = this.ac.createMediaStreamDestination();
    this.sources = new Map(); // MediaStreamTrack → source node
    // A silent constant source keeps the audio track running when nobody is heard.
    const silent = this.ac.createConstantSource(); const gain = this.ac.createGain(); gain.gain.value = 0;
    silent.connect(gain).connect(this.dest); silent.start();
  }
  get track() { return this.dest.stream.getAudioTracks()[0]; }
  sync(tracks) {
    const want = new Set(tracks.filter(t => t && t.readyState === 'live'));
    for (const t of want) {
      if (this.sources.has(t)) continue;
      try { const s = this.ac.createMediaStreamSource(new MediaStream([t])); s.connect(this.dest); this.sources.set(t, s); }
      catch (e) { console.warn('[recorder] audio source', e.message); }
    }
    for (const [t, s] of this.sources) if (!want.has(t)) { try { s.disconnect(); } catch {} this.sources.delete(t); }
    if (this.ac.state === 'suspended') this.ac.resume().catch(() => {});
  }
  close() { for (const s of this.sources.values()) { try { s.disconnect(); } catch {} } this.sources.clear(); this.ac.close().catch(() => {}); }
}

/**
 * StageRecorder — one recording of a live room.
 *   root            the room element (what is on screen is what gets recorded)
 *   getAudioTracks  () → MediaStreamTrack[] to mix (host mic + co-hosts who can be heard)
 *   onChunk(blob)   each encoded chunk, in order
 *   label           shown next to the LEGENDS mark (e.g. "@username")
 */
export class StageRecorder {
  constructor({ root, getAudioTracks, onChunk, onError, label = '' }) {
    this.root = root; this.getAudioTracks = getAudioTracks; this.onChunk = onChunk; this.onError = onError;
    this.label = label;
    this.state = 'idle';
    this.mimeType = pickMimeType();
    this.startedAt = 0; this.pausedMs = 0; this.pausedAt = 0;
  }
  get width() { return this.comp?.canvas.width || 0; }
  get height() { return this.comp?.canvas.height || 0; }
  /** Recorded time so far, without pauses (ms). */
  get elapsed() {
    if (!this.startedAt) return 0;
    return (this.pausedAt || Date.now()) - this.startedAt - this.pausedMs;
  }
  start() {
    if (!recordingSupported()) throw new Error('This browser can\'t record lives.');
    // The canvas takes the room's shape: short side 540 px, long side up to 1280 px.
    const R = this.root.getBoundingClientRect();
    const portrait = !R.width || R.height >= R.width;
    const ratio = R.width && R.height ? Math.max(R.width, R.height) / Math.min(R.width, R.height) : 16 / 9;
    const long = Math.min(1280, Math.max(720, Math.round(540 * ratio / 2) * 2));
    this.comp = new Compositor(this.root, { width: portrait ? 540 : long, height: portrait ? long : 540, label: this.label });
    this.comp.layout(); this.comp.draw();
    this.mixer = new Mixer();
    this.mixer.sync(this.getAudioTracks());
    this.audioPoll = setInterval(() => this.mixer.sync(this.getAudioTracks()), 1000);
    // Every frame is drawn on the phone's main thread, between the live's own work (taps, gifts,
    // chat). A frame that took long to draw (a slow phone, six cameras) is followed by at least as
    // long for the live before the next one, and ticks that queued up meanwhile are dropped: there
    // the replay gets fewer frames a second, and the live stays quick. Fast phones draw every tick.
    let drawnAt = 0, took = 0;
    this.stopTick = ticker(1000 / FPS, () => {
      if (this.state !== 'recording') return;
      const t = performance.now();
      if (t - drawnAt < took) return;
      this.comp.draw();
      drawnAt = performance.now(); took = drawnAt - t;
    });
    const video = this.comp.canvas.captureStream(FPS).getVideoTracks()[0];
    this.stream = new MediaStream([video, this.mixer.track]);
    const opts = { mimeType: this.mimeType, videoBitsPerSecond: VIDEO_BPS, audioBitsPerSecond: AUDIO_BPS, videoKeyFrameIntervalDuration: KEYFRAME_MS };
    let rec;
    try { rec = new MediaRecorder(this.stream, opts); }
    catch { delete opts.videoKeyFrameIntervalDuration; rec = new MediaRecorder(this.stream, opts); }
    this.rec = rec;
    this.mimeType = rec.mimeType || this.mimeType;
    rec.ondataavailable = e => { if (e.data && e.data.size) this.onChunk(e.data); };
    rec.onerror = e => { this.onError?.(e.error || new Error('Recording failed')); };
    rec.start(SLICE_MS);
    this.state = 'recording';
    this.startedAt = Date.now();
  }
  pause() {
    if (this.state !== 'recording') return;
    this.rec.pause(); this.state = 'paused'; this.pausedAt = Date.now();
  }
  resume() {
    if (this.state !== 'paused') return;
    this.pausedMs += Date.now() - this.pausedAt; this.pausedAt = 0;
    this.rec.resume(); this.state = 'recording';
  }
  /** Stops and resolves once the last chunk has been handed to onChunk. */
  stop() {
    if (this.state === 'idle' || this.state === 'stopped') return Promise.resolve();
    if (this.pausedAt) { this.pausedMs += Date.now() - this.pausedAt; this.pausedAt = 0; }
    const done = new Promise(resolve => { this.rec.addEventListener('stop', () => setTimeout(resolve, 0), { once: true }); });
    try { this.rec.stop(); } catch { /* already stopped */ }
    this.state = 'stopped';
    return done.finally(() => this.release());
  }
  /** A still of the stage right now (JPEG), for the replay's cover. */
  snapshot() {
    return new Promise(resolve => { try { this.comp.draw(); this.comp.canvas.toBlob(b => resolve(b), 'image/jpeg', 0.82); } catch { resolve(null); } });
  }
  release() {
    clearInterval(this.audioPoll); this.stopTick?.();
    this.stream?.getTracks().forEach(t => t.stop());
    this.mixer?.close();
  }
}

/**
 * green-screen.js — the Green Screen engine: camera MediaStream in, processed MediaStream out.
 *
 *   const engine = new GreenScreenEngine();
 *   await engine.setSource(cameraStream);      // camera + microphone from getUserMedia
 *   engine.output                              // MediaStream: processed video + the SAME mic track
 *   engine.set({ mode: 'green', intensity: .5 });
 *   engine.setBackground(bg);
 *
 * The output's video track stays the same for the whole session, whatever is switched (effect
 * on/off, mode, background, even flipping the camera with replaceVideoTrack), so a WebRTC
 * sender or a MediaRecorder using it never has to be renegotiated or restarted. With the effect
 * off, frames pass through unchanged. Everything runs on the device; nothing is sent anywhere.
 *
 * Events (EventTarget): 'status' (renderer, AI or clean-plate state changed), 'stats' (about
 * once a second: fps, ms), 'fallback' (detail: { from, to, reason }), 'trackchange'
 * (detail: { oldTrack, newTrack } — only if the GPU is lost and the CPU renderer takes over).
 */
import { GLRenderer } from './gl-renderer.js';
import { CPURenderer } from './cpu-renderer.js';
import { AISegmenter, AI_SOURCES } from './segmenter.js';
import { keyInfo, hexToRgb, KEY_PRESETS } from './keying.js';

export const MODES = ['off', 'green', 'blue', 'custom', 'ai', 'plate'];

export const DEFAULTS = Object.freeze({
  enabled: true,
  mode: 'off',            // off | green | blue | custom (chroma key) | ai (no green screen) | plate (clean plate)
  keyColor: '#00b140',    // custom key colour
  intensity: 0.5,         // key intensity / mask strength / sensitivity (0–1)
  softness: 0.3,          // edge softness (0–1)
  smoothing: 0.35,        // edge smoothing: matte blur (0–1)
  separation: 0.1,        // foreground separation: shrink (+) / grow (−) the matte (−0.5–1)
  spill: 0.6,             // spill removal (0–1), chroma modes only
  blur: 0.6,              // background blur strength (0–1)
  bgColor: '#050b18',
  layout: 'full',         // full | pip
  pipCorner: 'br',        // tl | tr | bl | br
  pipSize: 0.38,          // inset width as a share of the frame (0.2–0.6)
  matte: false,           // show the matte (black = removed, white = kept)
});

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

/** A timer that keeps running in a background tab (a live must not freeze when the host switches apps). */
function ticker(ms, fn) {
  let w = null, t = null;
  try {
    const src = 'let i=null;onmessage=e=>{clearInterval(i);if(e.data>0)i=setInterval(()=>postMessage(0),e.data)}';
    const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    w = new Worker(url); URL.revokeObjectURL(url);
    w.onmessage = fn; w.postMessage(ms);
  } catch { t = setInterval(fn, ms); }
  return () => { if (w) { w.postMessage(0); w.terminate(); } clearInterval(t); };
}

export class GreenScreenEngine extends EventTarget {
  /**
   * opts: { fps = 30, maxSide = 1280, forceCpu = false, aiSources, privacyHold = false }
   * privacyHold: while a background replacement can't run yet (AI still loading, clean plate not
   * captured), send a fully blurred frame instead of the real room. Used for lives.
   */
  constructor({ fps = 30, maxSide = 1280, forceCpu = false, aiSources = AI_SOURCES, privacyHold = false } = {}) {
    super();
    this.fps = fps; this.maxSide = maxSide; this.aiSources = aiSources; this.privacyHold = privacyHold;
    this.settings = { ...DEFAULTS };
    this.bg = { kind: 'none' };
    this.video = Object.assign(document.createElement('video'), { muted: true, playsInline: true, autoplay: true });
    this.video.setAttribute('playsinline', ''); this.video.setAttribute('aria-hidden', 'true');
    // Some mobile browsers only decode frames of a video that is in the page.
    Object.assign(this.video.style, { position: 'fixed', left: '-10px', top: '-10px', width: '2px', height: '2px', opacity: '0', pointerEvents: 'none' });
    document.body.appendChild(this.video);
    this.output = new MediaStream();
    this.source = null;
    this.seg = null; this.segMask = null; this.aiState = 'idle'; this.aiError = null; this.aiStatus = '';
    this.plateReady = false;
    this.frames = 0; this.lastStats = performance.now(); this.renderMs = 0;
    this.lastSeg = 0;
    this.makeRenderer(forceCpu);
    this.stopTicker = ticker(Math.round(1000 / fps), () => this.tick());
  }

  /* ── Renderer ── */
  makeRenderer(forceCpu) {
    const canvas = document.createElement('canvas');
    canvas.width = 640; canvas.height = 360;
    let r = null;
    if (!forceCpu) {
      try { r = new GLRenderer(canvas); r.onLost = () => this.toCpu('The GPU was reset'); } catch (e) { console.warn('[studio] WebGL renderer unavailable, using CPU', e); }
    }
    const c = r ? canvas : document.createElement('canvas');
    if (!r) r = new CPURenderer(c);
    const oldTrack = this.outTrack || null;
    this.renderer = r; this.canvas = c;
    this.outTrack = c.captureStream ? c.captureStream(this.fps).getVideoTracks()[0] : null;
    if (oldTrack) { this.output.removeTrack(oldTrack); oldTrack.stop(); }
    if (this.outTrack) this.output.addTrack(this.outTrack);
    this.plateReady = false;
    if (oldTrack) this.dispatchEvent(new CustomEvent('trackchange', { detail: { oldTrack, newTrack: this.outTrack } }));
    this.status();
  }
  toCpu(reason) {
    if (this.renderer?.kind === 'cpu') return;
    console.warn('[studio] switching to the CPU renderer:', reason);
    try { this.renderer.destroy(); } catch {}
    this.makeRenderer(true);
    this.dispatchEvent(new CustomEvent('fallback', { detail: { from: 'gpu', to: 'cpu', reason } }));
  }
  get rendererKind() { return this.renderer.kind; }

  /* ── Source ── */
  /** Uses this camera (+ microphone) stream. Its audio tracks are passed to the output untouched. */
  async setSource(stream) {
    this.source = stream;
    for (const t of this.output.getAudioTracks()) this.output.removeTrack(t);
    for (const t of stream.getAudioTracks()) this.output.addTrack(t);
    const v = stream.getVideoTracks()[0];
    if (v) await this.replaceVideoTrack(v);
    return this.output;
  }
  /** Swaps the camera (e.g. front ↔ back) without changing the output track. */
  async replaceVideoTrack(track) {
    this.plateReady = false;
    this.video.srcObject = new MediaStream([track]);
    await this.video.play().catch(() => {});
    if (!this.video.videoWidth) await new Promise(res => { this.video.onloadedmetadata = res; setTimeout(res, 3000); });
    this.status();
  }
  get inputTrack() { return this.video.srcObject?.getVideoTracks()[0] || null; }

  /* ── Settings ── */
  set(patch) {
    const prevMode = this.settings.mode;
    Object.assign(this.settings, patch);
    const s = this.settings;
    s.intensity = clamp(+s.intensity, 0, 1); s.softness = clamp(+s.softness, 0, 1); s.smoothing = clamp(+s.smoothing, 0, 1);
    s.separation = clamp(+s.separation, -0.5, 1); s.spill = clamp(+s.spill, 0, 1); s.blur = clamp(+s.blur, 0, 1);
    s.pipSize = clamp(+s.pipSize, 0.2, 0.6);
    if (!MODES.includes(s.mode)) s.mode = 'off';
    if (s.mode === 'ai' && s.enabled) this.ensureAI();
    if (s.mode !== prevMode) this.status();
    return s;
  }
  setBackground(bg) { this.bg = bg || { kind: 'none' }; }

  /* ── AI segmentation (with automatic fallback) ── */
  ensureAI() {
    if (this.seg || this.aiState === 'loading' || this.aiState === 'failed') return this.aiLoading;
    this.aiState = 'loading'; this.status();
    this.aiLoading = AISegmenter.create({ sources: this.aiSources, onStatus: t => { this.aiStatus = t; this.status(); } })
      .then(seg => {
        if (this.destroyed) return seg.close();
        this.seg = seg; this.aiState = 'ready'; this.aiStatus = `AI ready (${seg.delegate})`; this.status();
      })
      .catch(e => {
        console.warn('[studio] AI segmentation unavailable', e);
        this.aiState = 'failed'; this.aiError = e; this.aiStatus = 'AI unavailable';
        if (this.settings.mode === 'ai') {
          this.settings.mode = 'plate';
          this.dispatchEvent(new CustomEvent('fallback', { detail: { from: 'ai', to: 'plate', reason: e?.message || String(e) } }));
        }
        this.status();
      });
    return this.aiLoading;
  }
  /** Keeps the current frame as the empty background for clean-plate mode. */
  capturePlate() {
    if (!this.video.videoWidth) return false;
    this.renderer.setSize(...this.outSize());
    this.renderer.capturePlate(this.video);
    this.plateReady = true; this.status();
    return true;
  }

  /* ── Frame loop ── */
  outSize() {
    const vw = this.video.videoWidth || 640, vh = this.video.videoHeight || 360;
    const k = Math.min(1, this.maxSide / Math.max(vw, vh));
    return [Math.max(2, Math.round(vw * k / 2) * 2), Math.max(2, Math.round(vh * k / 2) * 2)];
  }
  /** What the renderer needs for this frame. */
  frameState(now) {
    const s = this.settings, on = s.enabled;
    const chroma = on && ['green', 'blue', 'custom'].includes(s.mode);
    let mode = 0;
    if (chroma) mode = 1;
    else if (on && s.mode === 'ai' && this.seg && this.segMask) mode = 2;
    else if (on && s.mode === 'plate' && this.plateReady) mode = 3;
    if (this.privacyHold && mode === 0 && on && (s.mode === 'ai' || s.mode === 'plate')) {
      return {
        video: this.video, mode: 0, keyed: false, hold: true, key: this._key || keyInfo([0, 0.69, 0.25]), a: 0, b: 0.1,
        feather: 0, temporal: 0, sepLo: 0, sepHi: 1, spill: 0, seg: null, bg: { type: 'blur', blur: 1 },
        layout: { pip: false, x: 0, y: 0, w: 1, h: 1 }, matte: false,
      };
    }
    const keyHex = s.mode === 'green' ? KEY_PRESETS.green : s.mode === 'blue' ? KEY_PRESETS.blue : s.keyColor;
    if (keyHex !== this._keyHex) { this._keyHex = keyHex; this._key = keyInfo(hexToRgb(keyHex) || [0, 0.69, 0.25]); }
    let a = 0, b = 0.1;
    if (mode === 1) { a = 0.15 + s.intensity * 0.85; b = 0.03 + s.softness * 0.5; }
    else if (mode === 2) { a = 0.25 + s.intensity * 0.5; b = 0.02 + s.softness * 0.3; }
    else if (mode === 3) { a = 0.02 + (1 - s.intensity) * 0.3; b = Math.max(s.softness, 0.01) * 0.5; }
    const sep = on ? s.separation : 0;
    const pip = on && s.layout === 'pip';
    const size = s.pipSize, m = 0.03;
    const right = s.pipCorner.includes('r'), bottom = s.pipCorner.includes('b');
    const bg = this.bgState(on, now);
    return {
      video: this.video, mode, keyed: mode > 0, key: this._key, a, b,
      feather: mode > 0 ? s.smoothing : 0,
      temporal: mode === 2 ? 0.35 : mode === 3 ? 0.5 : 0,
      sepLo: Math.max(0, sep * 0.5), sepHi: Math.min(1, 1 + sep * 0.5),
      spill: mode === 1 ? s.spill : 0,
      seg: this.segMask, bg,
      layout: { pip, x: right ? 1 - size - m : m, y: bottom ? 1 - size - m : m, w: size, h: size },
      matte: on && s.matte,
    };
  }
  bgState(on, now) {
    const bg = this.bg, s = this.settings;
    if (!on || !bg || bg.kind === 'none') return { type: 'camera' };
    if (bg.kind === 'blur') return { type: 'blur', blur: s.blur };
    if (bg.kind === 'color') return { type: 'color', color: hexToRgb(s.bgColor) || [0, 0, 0] };
    if (bg.kind === 'animated') bg.draw(now);
    const w = bg.kind === 'video' ? bg.source.videoWidth : bg.w, h = bg.kind === 'video' ? bg.source.videoHeight : bg.h;
    if (!w || !h) return { type: 'camera' };
    return { type: 'texture', source: bg.source, key: bg.id, dynamic: !!bg.dynamic, w, h };
  }

  tick() {
    if (this.destroyed || this.busy) return;
    const v = this.video;
    if (!v.videoWidth || v.readyState < 2) return;
    const now = performance.now();
    // timer messages queued while the page was busy (e.g. loading the AI model) arrive in a burst: skip the extras
    if (now - (this.lastTick || 0) < 600 / this.fps) return;
    this.lastTick = now;
    this.busy = true;
    try {
      this.renderer.setSize(...this.outSize());
      const s = this.settings;
      if (s.enabled && s.mode === 'ai' && this.seg) {
        const every = this.seg.ms > 25 ? 1000 / 15 : 1000 / 30; // slower devices: segment at 15 fps
        if (now - this.lastSeg >= every - 2) {
          this.lastSeg = now;
          try { this.segMask = this.seg.segment(v) || this.segMask; } catch (e) { console.warn('[studio] segmentation', e); }
        }
      }
      const st = this.frameState(now);
      if (this._grab) { st.grab = this._grab; this._grab = null; }
      this.renderer.render(st);
      this.renderMs = this.renderMs * 0.9 + (performance.now() - now) * 0.1;
      this.frames++;
    } catch (e) {
      console.error('[studio] render', e);
      if (this.renderer.kind === 'gpu') this.toCpu(e.message);
    } finally { this.busy = false; }
    if (now - this.lastStats >= 1000) {
      const fps = Math.round(this.frames * 1000 / (now - this.lastStats));
      this.frames = 0; this.lastStats = now;
      this.stats = { fps, ms: +this.renderMs.toFixed(1), renderer: this.renderer.kind, aiMs: this.seg ? +this.seg.ms.toFixed(1) : null, width: this.canvas.width, height: this.canvas.height };
      this.dispatchEvent(new CustomEvent('stats', { detail: this.stats }));
    }
  }
  /** True while privacy hold is blurring the whole frame. */
  get holding() { const s = this.settings; return this.privacyHold && s.enabled && ((s.mode === 'ai' && !(this.seg && this.segMask)) || (s.mode === 'plate' && !this.plateReady)); }
  /** Clean plate is selected but the empty background has not been captured yet. */
  get needsPlate() { return this.settings.enabled && this.settings.mode === 'plate' && !this.plateReady; }
  /** The next rendered frame as ImageData. */
  grab() { return new Promise(res => { this._grab = res; }); }

  status() { this.dispatchEvent(new CustomEvent('status', { detail: this.getStatus() })); }
  getStatus() {
    return {
      renderer: this.renderer?.kind, mode: this.settings.mode, enabled: this.settings.enabled,
      ai: this.aiState, aiStatus: this.aiStatus, aiError: this.aiError?.message || null,
      plateReady: this.plateReady, hasOutput: !!this.outTrack,
    };
  }

  /** Stops processing. The source stream (camera + mic) is NOT stopped: it belongs to the caller. */
  destroy() {
    this.destroyed = true;
    this.stopTicker?.();
    this.outTrack?.stop();
    try { this.renderer.destroy(); } catch {}
    this.seg?.close();
    this.video.srcObject = null; this.video.remove();
  }
}

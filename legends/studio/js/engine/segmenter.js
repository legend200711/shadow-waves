/**
 * segmenter.js — "virtual background without a green screen": on-device person segmentation.
 *
 * Uses Google MediaPipe's selfie segmenter (Apache-2.0), which runs entirely on the device in
 * WebAssembly + WebGL: no frame ever leaves the phone. It is NOT bundled or installed: the
 * library (~0.2 MB + a 13 MB WASM runtime, cached by the browser) and the model (0.25 MB) are
 * downloaded the first time someone switches to AI mode, and only then. Nothing loads for
 * people who use a physical green screen or leave the effect off.
 *
 * To serve it from the Legends origin instead of a CDN (as legends/vendor/ does for hls.js),
 * copy the package's vision_bundle.mjs + wasm/ and the model next to each other and set
 * AI_SOURCES before the studio starts (see README).
 *
 * If it can't load (offline, very old browser, blocked CDN, no WASM) or is too slow, the studio
 * falls back to the clean-plate method (see keying.js) and says so.
 */

export const AI_VERSION = '0.10.35';
export const AI_SOURCES = {
  bundle: `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${AI_VERSION}/vision_bundle.mjs`,
  wasm: `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${AI_VERSION}/wasm`,
  model: 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite',
};

export const aiSupported = () => typeof WebAssembly === 'object' && typeof WebAssembly.instantiate === 'function';

const LOAD_TIMEOUT_MS = 45000;
const INPUT_MAX = 320; // the model looks at 256×256; a small input keeps the mask read-back cheap

const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${what} timed out`)), ms))]);

export class AISegmenter {
  /** Loads the library and model. Rejects if AI segmentation can't run on this device. */
  static async create({ sources = AI_SOURCES, onStatus } = {}) {
    if (!aiSupported()) throw new Error('This browser has no WebAssembly');
    onStatus?.('Downloading AI model…');
    const vision = await withTimeout(import(/* @vite-ignore */ sources.bundle), LOAD_TIMEOUT_MS, 'AI library download');
    const files = await withTimeout(vision.FilesetResolver.forVisionTasks(sources.wasm), LOAD_TIMEOUT_MS, 'AI runtime download');
    const canvas = document.createElement('canvas');
    let seg = null, lastErr = null;
    for (const delegate of ['GPU', 'CPU']) {
      try {
        onStatus?.(delegate === 'GPU' ? 'Starting AI on the GPU…' : 'Starting AI on the CPU…');
        seg = await withTimeout(vision.ImageSegmenter.createFromOptions(files, {
          baseOptions: { modelAssetPath: sources.model, delegate },
          runningMode: 'VIDEO', outputConfidenceMasks: true, outputCategoryMask: false,
          ...(delegate === 'GPU' ? { canvas } : {}),
        }), LOAD_TIMEOUT_MS, 'AI model');
        return new AISegmenter(seg, delegate);
      } catch (e) { lastErr = e; console.warn(`[studio] AI ${delegate} delegate`, e); }
    }
    throw lastErr || new Error('AI segmentation unavailable');
  }

  constructor(seg, delegate) {
    this.seg = seg; this.delegate = delegate;
    this.input = document.createElement('canvas');
    this.ictx = this.input.getContext('2d');
    this.version = 0; this.lastTs = 0;
    this.ms = 0; // last segmentation time
  }

  /** Segments one frame. Returns { data: Uint8Array (0–255 person confidence), width, height, version }. */
  segment(video) {
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return null;
    const k = Math.min(1, INPUT_MAX / Math.max(vw, vh));
    const w = Math.max(16, Math.round(vw * k)), h = Math.max(16, Math.round(vh * k));
    if (this.input.width !== w || this.input.height !== h) { this.input.width = w; this.input.height = h; }
    this.ictx.drawImage(video, 0, 0, w, h);
    const t0 = performance.now();
    const ts = Math.max(this.lastTs + 1, Math.round(t0)); // timestamps must increase
    this.lastTs = ts;
    const res = this.seg.segmentForVideo(this.input, ts);
    try {
      const m = res?.confidenceMasks?.[0];
      if (!m) return null;
      const f = m.getAsFloat32Array();
      const data = new Uint8Array(f.length);
      for (let i = 0; i < f.length; i++) data[i] = f[i] * 255;
      this.ms = performance.now() - t0;
      return { data, width: m.width, height: m.height, version: ++this.version };
    } finally { res?.close?.(); }
  }

  close() { try { this.seg?.close(); } catch {} this.seg = null; }
}

/**
 * cpu-renderer.js — the fallback path when WebGL is unavailable or its context is lost.
 *
 * Same steps as gl-renderer.js, done per pixel in JavaScript with the functions of keying.js.
 * It works at a reduced resolution (MAX_SIDE) so a phone can keep up.
 */
import { keyDistance, chromaAlpha, plateDistance, smoothstep, despill, clamp01 } from './keying.js';

export const CPU_MAX_SIDE = 480;

function boxBlur(src, w, h, r, tmp) {
  if (r < 1) return src;
  const out = tmp;
  // horizontal
  for (let y = 0; y < h; y++) {
    let acc = 0; const row = y * w;
    for (let x = -r; x <= r; x++) acc += src[row + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      out[row + x] = acc / (2 * r + 1);
      acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  // vertical (back into src)
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += out[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      src[y * w + x] = acc / (2 * r + 1);
      acc += out[Math.min(h - 1, y + r + 1) * w + x] - out[Math.max(0, y - r) * w + x];
    }
  }
  return src;
}

export class CPURenderer {
  constructor(canvas) {
    this.kind = 'cpu';
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!this.ctx) throw new Error('Canvas 2D unavailable');
    this.work = document.createElement('canvas');
    this.wctx = this.work.getContext('2d', { willReadFrequently: true });
    this.bgc = document.createElement('canvas');
    this.bctx = this.bgc.getContext('2d', { willReadFrequently: true });
    this.w = 0; this.h = 0;
    this.plate = null; this.bgCache = null;
  }
  setSize(w, h) {
    const k = Math.min(1, CPU_MAX_SIDE / Math.max(w, h));
    w = Math.max(2, Math.round(w * k)); h = Math.max(2, Math.round(h * k));
    if (w === this.w && h === this.h) return;
    this.w = w; this.h = h;
    for (const c of [this.canvas, this.work, this.bgc]) { c.width = w; c.height = h; }
    this.mask = new Float32Array(w * h).fill(1);
    this.prev = new Float32Array(w * h).fill(1);
    this.tmp = new Float32Array(w * h);
    this.out = this.ctx.createImageData(w, h);
    this.plate = null; this.bgCache = null;
  }
  frame(video) {
    this.wctx.drawImage(video, 0, 0, this.w, this.h);
    return this.wctx.getImageData(0, 0, this.w, this.h).data;
  }
  capturePlate(video) { this.plate = this.frame(video).slice(); }

  background(s, cam) {
    const { w, h } = this, bg = s.bg;
    if (bg.type === 'texture') {
      const key = `${bg.key}|${w}x${h}`;
      if (!bg.dynamic && this.bgCache?.key === key) return this.bgCache.data;
      const ab = bg.w / bg.h, ao = w / h;
      let sw = bg.w, sh = bg.h, sx = 0, sy = 0;
      if (ab > ao) { sw = bg.h * ao; sx = (bg.w - sw) / 2; } else { sh = bg.w / ao; sy = (bg.h - sh) / 2; }
      try { this.bctx.drawImage(bg.source, sx, sy, sw, sh, 0, 0, w, h); } catch {}
      const data = this.bctx.getImageData(0, 0, w, h).data;
      this.bgCache = { key, data };
      return data;
    }
    if (bg.type === 'blur') {
      const px = Math.round(2 + bg.blur * 14);
      if ('filter' in this.bctx) {
        this.bctx.filter = `blur(${px}px)`;
        this.bctx.drawImage(this.work, 0, 0);
        this.bctx.filter = 'none';
      } else { // no canvas filters (older Safari): shrink and stretch back
        const k = 1 / (2 + bg.blur * 10);
        this.bctx.imageSmoothingEnabled = true;
        this.bctx.drawImage(this.work, 0, 0, Math.max(1, w * k), Math.max(1, h * k));
        this.bctx.drawImage(this.bgc, 0, 0, Math.max(1, w * k), Math.max(1, h * k), 0, 0, w, h);
      }
      return this.bctx.getImageData(0, 0, w, h).data;
    }
    if (bg.type === 'color') {
      const c = bg.color.map(v => Math.round(v * 255));
      const key = `c${c}|${w}x${h}`;
      if (this.bgCache?.key !== key) {
        const data = new Uint8ClampedArray(w * h * 4);
        for (let i = 0; i < data.length; i += 4) { data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255; }
        this.bgCache = { key, data };
      }
      return this.bgCache.data;
    }
    return cam;
  }

  render(s) {
    const { w, h } = this;
    const cam = this.frame(s.video);
    const n = w * h;
    let mask = this.mask;
    if (s.keyed) {
      const seg = s.seg;
      for (let i = 0, p = 0; i < n; i++, p += 4) {
        const r = cam[p] / 255, g = cam[p + 1] / 255, b = cam[p + 2] / 255;
        let a = 1;
        if (s.mode === 1) a = chromaAlpha(keyDistance(r, g, b, s.key), s.a, s.b);
        else if (s.mode === 2) {
          if (seg) {
            const x = i % w, y = (i / w) | 0;
            const c = seg.data[Math.min(seg.height - 1, (y * seg.height / h) | 0) * seg.width + Math.min(seg.width - 1, (x * seg.width / w) | 0)] / 255;
            a = smoothstep(s.a - s.b, s.a + s.b, c);
          }
        } else if (s.mode === 3 && this.plate) {
          a = smoothstep(s.a, s.a + s.b, plateDistance(r, g, b, this.plate[p] / 255, this.plate[p + 1] / 255, this.plate[p + 2] / 255));
        }
        mask[i] = s.temporal > 0 ? a * (1 - s.temporal) + this.prev[i] * s.temporal : a;
      }
      this.prev.set(mask);
      if (s.feather > 0) boxBlur(mask, w, h, Math.round(s.feather * 3), this.tmp);
    }
    const bgd = this.background(s, cam);
    const out = this.out.data, L = s.layout;
    const lo = s.sepLo, span = Math.max(s.sepHi - s.sepLo, 1e-3);
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        const p = i * 4;
        let fx = x, fy = y, inside = 1;
        if (L.pip) {
          const u = (x / w - L.x) / L.w, v = (y / h - L.y) / L.h;
          if (u < 0 || u > 1 || v < 0 || v > 1) inside = 0;
          fx = Math.min(w - 1, Math.max(0, (u * w) | 0)); fy = Math.min(h - 1, Math.max(0, (v * h) | 0));
        }
        const fi = fy * w + fx, fp = fi * 4;
        let m = s.keyed ? clamp01((mask[fi] - lo) / span) : 1;
        m *= s.hold ? 0 : inside;
        if (s.matte) { const g = m * 255; out[p] = out[p + 1] = out[p + 2] = g; out[p + 3] = 255; continue; }
        let r = cam[fp] / 255, g = cam[fp + 1] / 255, b = cam[fp + 2] / 255;
        if (s.spill > 0 && m > 0) [r, g, b] = despill(r, g, b, s.key, s.spill);
        out[p] = bgd[p] * (1 - m) + r * 255 * m;
        out[p + 1] = bgd[p + 1] * (1 - m) + g * 255 * m;
        out[p + 2] = bgd[p + 2] * (1 - m) + b * 255 * m;
        out[p + 3] = 255;
      }
    }
    this.ctx.putImageData(this.out, 0, 0);
    if (s.grab) s.grab(new ImageData(new Uint8ClampedArray(out), w, h));
  }
  destroy() {}
}

/**
 * backgrounds.js — the built-in background library, animated backgrounds and uploads.
 *
 * Every built-in background is painted in code on a square canvas (no image files to download,
 * nothing to license), centre-weighted so it crops well to portrait or landscape video.
 * Animated backgrounds are redrawn each frame on a small canvas.
 *
 * A background: { id, name, kind: 'image'|'animated'|'video'|'blur'|'color'|'none', source?, w?, h?,
 *                 draw?(t), thumb (data URL), dynamic }
 */

const TAU = Math.PI * 2;
const STATIC_SIZE = 1024, ANIM_SIZE = 512, THUMB = 96;

function canvas(w, h = w) { return Object.assign(document.createElement('canvas'), { width: w, height: h }); }
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

function gridFloor(c, w, h, { horizon = 0.56, color = 'rgba(79,180,255,', offset = 0, glow = '#2e7dff' } = {}) {
  const hy = h * horizon;
  c.save();
  c.beginPath(); c.rect(0, hy, w, h - hy); c.clip();
  c.lineWidth = Math.max(1, w / 512);
  for (let i = -24; i <= 24; i++) {
    c.strokeStyle = color + (0.55 - Math.abs(i) / 60) + ')';
    c.beginPath(); c.moveTo(w / 2 + i * w * 0.012, hy); c.lineTo(w / 2 + i * w * 0.16, h); c.stroke();
  }
  for (let j = 0; j < 18; j++) {
    const z = ((j + offset) % 18) / 18, y = hy + (h - hy) * z * z;
    c.strokeStyle = color + (0.15 + z * 0.6) + ')';
    c.beginPath(); c.moveTo(0, y); c.lineTo(w, y); c.stroke();
  }
  c.restore();
  const g = c.createLinearGradient(0, hy - h * 0.04, 0, hy + h * 0.06);
  g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(0.5, glow); g.addColorStop(1, 'rgba(0,0,0,0)');
  c.globalAlpha = 0.55; c.fillStyle = g; c.fillRect(0, hy - h * 0.04, w, h * 0.1); c.globalAlpha = 1;
}

function hexPattern(c, w, h, size, stroke) {
  const dx = size * Math.sqrt(3), dy = size * 1.5;
  c.strokeStyle = stroke; c.lineWidth = 1.2;
  for (let row = -1, y = 0; y < h + size; row++, y = row * dy) {
    for (let x = (row % 2) * dx / 2 - dx; x < w + dx; x += dx) {
      c.beginPath();
      for (let k = 0; k < 6; k++) { const a = TAU * k / 6 + Math.PI / 6; c.lineTo(x + size * Math.cos(a), y + size * Math.sin(a)); }
      c.closePath(); c.stroke();
    }
  }
}

/* ── Static library ─────────────────────────────────────────────────────── */
const STATIC = [
  { id: 'midnight-stage', name: 'Midnight Stage', paint(c, s) {
    const g = c.createRadialGradient(s / 2, s * 0.32, s * 0.02, s / 2, s * 0.4, s * 0.75);
    g.addColorStop(0, '#1d4fa8'); g.addColorStop(0.35, '#0b1f4a'); g.addColorStop(1, '#02040a');
    c.fillStyle = g; c.fillRect(0, 0, s, s);
    for (const x of [0.18, 0.5, 0.82]) { // spotlights
      const b = c.createLinearGradient(s * x, 0, s * x, s * 0.9);
      b.addColorStop(0, 'rgba(127,227,255,.32)'); b.addColorStop(1, 'rgba(127,227,255,0)');
      c.fillStyle = b; c.beginPath(); c.moveTo(s * x - s * 0.02, 0); c.lineTo(s * x + s * 0.02, 0); c.lineTo(s * x + s * 0.16, s * 0.9); c.lineTo(s * x - s * 0.16, s * 0.9); c.fill();
    }
    gridFloor(c, s, s, { horizon: 0.72, color: 'rgba(79,180,255,' });
  } },
  { id: 'electric-grid', name: 'Electric Grid', paint(c, s) {
    const g = c.createLinearGradient(0, 0, 0, s);
    g.addColorStop(0, '#02040a'); g.addColorStop(0.55, '#071a3d'); g.addColorStop(1, '#02040a');
    c.fillStyle = g; c.fillRect(0, 0, s, s);
    gridFloor(c, s, s, { horizon: 0.55 });
    const sun = c.createRadialGradient(s / 2, s * 0.55, 0, s / 2, s * 0.55, s * 0.3);
    sun.addColorStop(0, 'rgba(79,180,255,.5)'); sun.addColorStop(1, 'rgba(79,180,255,0)');
    c.fillStyle = sun; c.fillRect(0, 0, s, s);
  } },
  { id: 'neon-horizon', name: 'Neon Horizon', paint(c, s) {
    const g = c.createLinearGradient(0, 0, 0, s);
    g.addColorStop(0, '#010309'); g.addColorStop(0.5, '#062a2a'); g.addColorStop(1, '#010309');
    c.fillStyle = g; c.fillRect(0, 0, s, s);
    c.save(); c.beginPath(); c.arc(s / 2, s * 0.56, s * 0.22, Math.PI, 0); c.clip();
    const sun = c.createLinearGradient(0, s * 0.34, 0, s * 0.56);
    sun.addColorStop(0, '#39ff88'); sun.addColorStop(1, '#1b7cff');
    c.fillStyle = sun; c.fillRect(0, 0, s, s);
    c.fillStyle = '#010309';
    for (let i = 0; i < 7; i++) c.fillRect(0, s * (0.43 + i * 0.019), s, s * (0.002 + i * 0.0016));
    c.restore();
    gridFloor(c, s, s, { horizon: 0.56, color: 'rgba(57,255,136,', glow: '#39ff88' });
  } },
  { id: 'glass-studio', name: 'Glass Studio', paint(c, s) {
    c.fillStyle = '#040915'; c.fillRect(0, 0, s, s);
    const r = rng(7);
    for (let i = 0; i < 46; i++) { // bokeh
      const x = r() * s, y = r() * s * 0.85, rad = s * (0.02 + r() * 0.07);
      const g = c.createRadialGradient(x, y, 0, x, y, rad);
      const col = r() < 0.7 ? '79,180,255' : '57,255,136';
      g.addColorStop(0, `rgba(${col},${0.12 + r() * 0.25})`); g.addColorStop(1, `rgba(${col},0)`);
      c.fillStyle = g; c.beginPath(); c.arc(x, y, rad, 0, TAU); c.fill();
    }
    for (let i = 0; i < 5; i++) { // glass panels
      const x = s * (0.06 + i * 0.19);
      c.fillStyle = 'rgba(120,170,255,.06)'; c.fillRect(x, s * 0.12, s * 0.16, s * 0.62);
      c.strokeStyle = 'rgba(120,190,255,.22)'; c.lineWidth = 2; c.strokeRect(x, s * 0.12, s * 0.16, s * 0.62);
    }
    const f = c.createLinearGradient(0, s * 0.74, 0, s);
    f.addColorStop(0, '#0a1630'); f.addColorStop(1, '#02040a');
    c.fillStyle = f; c.fillRect(0, s * 0.74, s, s * 0.26);
  } },
  { id: 'carbon-hex', name: 'Carbon Hex', paint(c, s) {
    const g = c.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s * 0.7);
    g.addColorStop(0, '#0d1a33'); g.addColorStop(1, '#010206');
    c.fillStyle = g; c.fillRect(0, 0, s, s);
    hexPattern(c, s, s, s / 26, 'rgba(79,180,255,.10)');
    const glow = c.createRadialGradient(s / 2, s * 0.4, 0, s / 2, s * 0.4, s * 0.45);
    glow.addColorStop(0, 'rgba(46,125,255,.25)'); glow.addColorStop(1, 'rgba(46,125,255,0)');
    c.fillStyle = glow; c.fillRect(0, 0, s, s);
  } },
  { id: 'aurora-night', name: 'Aurora Night', paint(c, s) { paintAurora(c, s, s, 0); } },
  { id: 'deep-space', name: 'Deep Space', paint(c, s) {
    c.fillStyle = '#01020a'; c.fillRect(0, 0, s, s);
    const neb = c.createRadialGradient(s * 0.65, s * 0.35, 0, s * 0.65, s * 0.35, s * 0.5);
    neb.addColorStop(0, 'rgba(46,125,255,.35)'); neb.addColorStop(0.5, 'rgba(57,255,136,.08)'); neb.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = neb; c.fillRect(0, 0, s, s);
    const r = rng(42);
    for (let i = 0; i < 700; i++) { c.fillStyle = `rgba(220,235,255,${r() * 0.9})`; c.fillRect(r() * s, r() * s, r() < 0.95 ? 1.2 : 2.4, r() < 0.95 ? 1.2 : 2.4); }
  } },
  { id: 'studio-gradient', name: 'Clean Studio', paint(c, s) {
    const g = c.createRadialGradient(s / 2, s * 0.42, 0, s / 2, s * 0.42, s * 0.72);
    g.addColorStop(0, '#3a4d72'); g.addColorStop(0.6, '#162340'); g.addColorStop(1, '#070c18');
    c.fillStyle = g; c.fillRect(0, 0, s, s);
  } },
];

function paintAurora(c, w, h, t) {
  c.fillStyle = '#01030a'; c.fillRect(0, 0, w, h);
  c.globalCompositeOperation = 'lighter';
  const bands = [['57,255,136', 0.33, 0.9], ['79,180,255', 0.45, 1.3], ['46,125,255', 0.58, 0.7]];
  for (const [col, y0, sp] of bands) {
    for (let k = 0; k < 3; k++) {
      c.beginPath();
      for (let x = 0; x <= w; x += w / 48) {
        const y = h * y0 + Math.sin(x / w * TAU * (1 + k * 0.5) + t * sp + k) * h * 0.06 + Math.sin(x / w * 9 + t * 0.7) * h * 0.015;
        x === 0 ? c.moveTo(x, y) : c.lineTo(x, y);
      }
      c.lineTo(w, h); c.lineTo(0, h); c.closePath();
      const g = c.createLinearGradient(0, h * (y0 - 0.15), 0, h * (y0 + 0.3));
      g.addColorStop(0, `rgba(${col},0)`); g.addColorStop(0.3, `rgba(${col},.18)`); g.addColorStop(1, `rgba(${col},0)`);
      c.fillStyle = g; c.fill();
    }
  }
  c.globalCompositeOperation = 'source-over';
}

/* ── Animated ───────────────────────────────────────────────────────────── */
const ANIMATED = [
  { id: 'hyper-grid', name: 'Hyper Grid', draw(c, s, t) {
    const g = c.createLinearGradient(0, 0, 0, s);
    g.addColorStop(0, '#02040a'); g.addColorStop(0.55, '#081c42'); g.addColorStop(1, '#02040a');
    c.fillStyle = g; c.fillRect(0, 0, s, s);
    gridFloor(c, s, s, { horizon: 0.55, offset: (t * 3) % 18 });
  } },
  { id: 'aurora-flow', name: 'Aurora Flow', draw(c, s, t) { paintAurora(c, s, s, t); } },
  { id: 'warp-stars', name: 'Warp Stars', init() {
    const r = rng(3); this.stars = Array.from({ length: 220 }, () => ({ x: r() * 2 - 1, y: r() * 2 - 1, z: r() }));
  }, draw(c, s, t, dt) {
    c.fillStyle = 'rgba(1,3,10,.5)'; c.fillRect(0, 0, s, s);
    for (const p of this.stars) {
      const z0 = p.z; p.z -= dt * 0.25; if (p.z <= 0.02) { p.z = 1; continue; }
      const x0 = s / 2 + p.x / z0 * s * 0.25, y0 = s / 2 + p.y / z0 * s * 0.25;
      const x1 = s / 2 + p.x / p.z * s * 0.25, y1 = s / 2 + p.y / p.z * s * 0.25;
      c.strokeStyle = p.x > 0.6 ? `rgba(57,255,136,${1 - p.z})` : `rgba(140,200,255,${1 - p.z})`;
      c.lineWidth = (1 - p.z) * 2.2; c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.stroke();
    }
  } },
  { id: 'pulse-rings', name: 'Pulse Rings', draw(c, s, t) {
    const g = c.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s * 0.7);
    g.addColorStop(0, '#0a1b3d'); g.addColorStop(1, '#010207');
    c.fillStyle = g; c.fillRect(0, 0, s, s);
    for (let i = 0; i < 7; i++) {
      const p = ((t * 0.25 + i / 7) % 1);
      c.strokeStyle = i % 3 === 0 ? `rgba(57,255,136,${(1 - p) * 0.6})` : `rgba(79,180,255,${(1 - p) * 0.7})`;
      c.lineWidth = 2 + (1 - p) * 4;
      c.beginPath();
      for (let k = 0; k <= 6; k++) { const a = TAU * k / 6 + Math.PI / 6; c.lineTo(s / 2 + Math.cos(a) * p * s * 0.75, s / 2 + Math.sin(a) * p * s * 0.75); }
      c.stroke();
    }
  } },
  { id: 'particle-drift', name: 'Particle Drift', init() {
    const r = rng(11); this.parts = Array.from({ length: 90 }, () => ({ x: r(), y: r(), v: 0.02 + r() * 0.05, r: 1 + r() * 3, g: r() < 0.3 }));
  }, draw(c, s, t, dt) {
    const g = c.createLinearGradient(0, 0, s, s);
    g.addColorStop(0, '#030816'); g.addColorStop(1, '#0a1a38');
    c.fillStyle = g; c.fillRect(0, 0, s, s);
    for (const p of this.parts) {
      p.y -= p.v * dt; if (p.y < -0.02) p.y = 1.02;
      const x = (p.x + Math.sin(t * 0.5 + p.y * 6) * 0.01) * s;
      const rg = c.createRadialGradient(x, p.y * s, 0, x, p.y * s, p.r * 4);
      rg.addColorStop(0, p.g ? 'rgba(57,255,136,.9)' : 'rgba(127,227,255,.9)'); rg.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = rg; c.beginPath(); c.arc(x, p.y * s, p.r * 4, 0, TAU); c.fill();
    }
  } },
];

function thumbOf(src, w, h) {
  const c = canvas(THUMB, THUMB), x = c.getContext('2d');
  const k = Math.max(THUMB / w, THUMB / h);
  x.drawImage(src, (THUMB - w * k) / 2, (THUMB - h * k) / 2, w * k, h * k);
  return c.toDataURL('image/jpeg', 0.8);
}

function buildStatic(b) {
  const c = canvas(STATIC_SIZE);
  b.paint(c.getContext('2d'), STATIC_SIZE);
  return { id: b.id, name: b.name, kind: 'image', source: c, w: STATIC_SIZE, h: STATIC_SIZE, thumb: thumbOf(c, STATIC_SIZE, STATIC_SIZE), dynamic: false };
}
function buildAnimated(a) {
  const c = canvas(ANIM_SIZE), x = c.getContext('2d');
  const state = Object.create(a); state.init?.();
  let t0 = null, last = 0;
  const draw = now => {
    if (t0 == null) t0 = now;
    const t = (now - t0) / 1000, dt = Math.min(0.1, Math.max(0, t - last)); last = t;
    state.draw(x, ANIM_SIZE, t, dt);
  };
  draw(performance.now() + 1600); // a representative frame for the thumbnail
  return { id: a.id, name: a.name, kind: 'animated', source: c, w: ANIM_SIZE, h: ANIM_SIZE, draw, thumb: thumbOf(c, ANIM_SIZE, ANIM_SIZE), dynamic: true };
}

/** Builds the built-in library (each picture is painted once). */
export function builtInBackgrounds() { return STATIC.map(buildStatic); }
export function animatedBackgrounds() { return ANIMATED.map(buildAnimated); }

/** One background by id, building only that one. 'blur' / 'color' / 'none' are the special kinds. */
export function backgroundById(id) {
  if (id === 'blur') return { kind: 'blur' };
  if (id === 'color') return { kind: 'color' };
  const st = STATIC.find(b => b.id === id); if (st) return buildStatic(st);
  const an = ANIMATED.find(b => b.id === id); if (an) return buildAnimated(an);
  return { kind: 'none' };
}

/** Display name of a saved background id. */
export function backgroundName(id) {
  if (id === 'blur') return 'Blur'; if (id === 'color') return 'Colour'; if (!id || id === 'none') return 'Original';
  if (id === SAVED_UPLOAD_ID) { try { return JSON.parse(localStorage.getItem(SAVED_KEY)).name || 'My background'; } catch { return 'My background'; } }
  return (STATIC.find(b => b.id === id) || ANIMATED.find(b => b.id === id))?.name || 'Background';
}

export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 200 * 1024 * 1024;

/** A background from a file the user picked (picture, GIF or video). Stays on this device. */
export async function backgroundFromFile(file) {
  if (!file) throw new Error('No file');
  const isVideo = /^video\//.test(file.type), isImage = /^image\//.test(file.type);
  if (!isVideo && !isImage) throw new Error('Pick a picture or a video.');
  if (isImage && file.size > MAX_IMAGE_BYTES) throw new Error('Pictures can be up to 25 MB.');
  if (isVideo && file.size > MAX_VIDEO_BYTES) throw new Error('Background videos can be up to 200 MB.');
  const url = URL.createObjectURL(file);
  const id = 'upload-' + Math.random().toString(36).slice(2, 9);
  const name = file.name.replace(/\.[^.]+$/, '').slice(0, 28) || 'My background';
  if (isImage) {
    const img = new Image();
    img.decoding = 'async'; img.src = url;
    try { await img.decode(); } catch { URL.revokeObjectURL(url); throw new Error('That picture could not be opened.'); }
    const animated = /gif$/i.test(file.type);
    return { id, name, kind: 'image', source: img, w: img.naturalWidth, h: img.naturalHeight, thumb: thumbOf(img, img.naturalWidth, img.naturalHeight), dynamic: animated, url, upload: true };
  }
  const v = document.createElement('video');
  Object.assign(v, { muted: true, loop: true, playsInline: true, autoplay: true, preload: 'auto', src: url });
  v.setAttribute('playsinline', '');
  await new Promise((res, rej) => {
    v.onloadeddata = res; v.onerror = () => rej(new Error('That video could not be played in this browser.'));
    setTimeout(() => rej(new Error('That video took too long to open.')), 15000);
  }).catch(e => { URL.revokeObjectURL(url); throw e; });
  await v.play().catch(() => {});
  return { id, name, kind: 'video', source: v, w: v.videoWidth, h: v.videoHeight, thumb: thumbOf(v, v.videoWidth, v.videoHeight), dynamic: true, url, upload: true };
}

/* ── An uploaded picture kept on this device so lives can use it (localStorage, ≤ ~400 KB) ── */
const SAVED_KEY = 'legends.studio.upload';
export const SAVED_UPLOAD_ID = 'saved-upload';

/** Keeps a picture background on this device (downscaled JPEG). Returns false if it can't be kept. */
export function saveUploadedPicture(bg) {
  try {
    if (bg.kind !== 'image') return false;
    const max = 1280, k = Math.min(1, max / Math.max(bg.w, bg.h));
    const c = canvas(Math.round(bg.w * k), Math.round(bg.h * k));
    c.getContext('2d').drawImage(bg.source, 0, 0, c.width, c.height);
    let url = c.toDataURL('image/jpeg', 0.82);
    if (url.length > 1_500_000) url = c.toDataURL('image/jpeg', 0.6);
    localStorage.setItem(SAVED_KEY, JSON.stringify({ name: bg.name, url }));
    return true;
  } catch { return false; }
}
export function forgetSavedUpload() { try { localStorage.removeItem(SAVED_KEY); } catch {} }
/** The picture kept by saveUploadedPicture, as a background, or null. */
export async function loadSavedUpload() {
  try {
    const d = JSON.parse(localStorage.getItem(SAVED_KEY) || 'null');
    if (!d?.url) return null;
    const img = new Image(); img.src = d.url; await img.decode();
    return { id: SAVED_UPLOAD_ID, name: d.name || 'My background', kind: 'image', source: img, w: img.naturalWidth, h: img.naturalHeight, thumb: thumbOf(img, img.naturalWidth, img.naturalHeight), dynamic: false };
  } catch { return null; }
}

export function releaseBackground(bg) {
  if (!bg?.upload) return;
  if (bg.kind === 'video') { bg.source.pause(); bg.source.removeAttribute('src'); bg.source.load(); }
  URL.revokeObjectURL(bg.url);
}

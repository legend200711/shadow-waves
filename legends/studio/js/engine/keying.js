/**
 * keying.js — the colour maths of the Green Screen Studio, as plain functions.
 *
 * The WebGL renderer (gl-renderer.js) runs the same formulas in its shaders; the Canvas 2D
 * fallback (cpu-renderer.js) and the unit tests (tests/keying.test.mjs) call these directly.
 * Colours are 0–1 floats.
 *
 * Chroma key
 *   Pixels are compared in the CbCr plane (colour without brightness), so shadows and uneven
 *   light on the screen key out together. The distance to the key colour is divided by the key
 *   colour's own saturation: 0 = exactly the key colour, 1 = as far from it as a neutral grey.
 *   That makes one "intensity" scale work for green, blue or any custom colour.
 *
 * Spill removal
 *   Light bouncing off the screen tints hair and edges. Only the part of a pixel's colour that
 *   points towards the key colour is removed (skin, which points away from green, is untouched),
 *   and brightness is kept.
 */

export const clamp01 = x => (x < 0 ? 0 : x > 1 ? 1 : x);
export const smoothstep = (a, b, x) => { const t = clamp01((x - a) / (b - a || 1e-6)); return t * t * (3 - 2 * t); };

/** BT.601 full-range Y, Cb, Cr (Cb/Cr centred on 0, range ±0.5). */
export function toYCbCr(r, g, b) {
  return [
    0.299 * r + 0.587 * g + 0.114 * b,
    -0.168736 * r - 0.331264 * g + 0.5 * b,
    0.5 * r - 0.418688 * g - 0.081312 * b,
  ];
}
export function fromYCbCr(y, cb, cr) {
  return [y + 1.402 * cr, y - 0.344136 * cb - 0.714136 * cr, y + 1.772 * cb];
}

/** Everything the per-pixel functions need about a key colour, computed once. */
export function keyInfo([r, g, b]) {
  const [, cb, cr] = toYCbCr(r, g, b);
  const mag = Math.hypot(cb, cr);
  const m = Math.max(mag, 0.08); // a nearly grey key colour would make the scale explode
  return { cb, cr, mag: m, dir: mag > 1e-4 ? [cb / mag, cr / mag] : [0, 0] };
}

/** Normalised chroma distance of one pixel to the key (0 = key colour, ~1 = neutral grey). */
export function keyDistance(r, g, b, key) {
  const [, cb, cr] = toYCbCr(r, g, b);
  return Math.hypot(cb - key.cb, cr - key.cr) / key.mag;
}

/**
 * Opacity of a pixel against the key: 0 = background (removed), 1 = foreground.
 * intensity: how far from the key colour still counts as background (slider "Key intensity").
 * softness:  width of the transition band (slider "Edge softness").
 */
export function chromaAlpha(dist, intensity, softness) {
  const t = clamp01((dist - intensity) / Math.max(softness, 1e-3));
  return Math.pow(t, 1.5);
}

/** Removes the key-coloured cast from a pixel. amount 0–1. Returns [r, g, b]. */
export function despill(r, g, b, key, amount) {
  if (amount <= 0) return [r, g, b];
  const [y, cb, cr] = toYCbCr(r, g, b);
  const along = cb * key.dir[0] + cr * key.dir[1];
  if (along <= 0) return [r, g, b];
  const k = along * amount;
  const out = fromYCbCr(y, cb - key.dir[0] * k, cr - key.dir[1] * k);
  return [clamp01(out[0]), clamp01(out[1]), clamp01(out[2])];
}

/**
 * Clean-plate difference (the fallback when AI segmentation is unavailable): how different a
 * pixel is from the same pixel of the empty background, colour weighted over brightness so the
 * soft shadow a person casts on the wall is not taken for the person.
 */
export function plateDistance(r, g, b, pr, pg, pb) {
  const [y, cb, cr] = toYCbCr(r, g, b);
  const [py, pcb, pcr] = toYCbCr(pr, pg, pb);
  return Math.hypot((cb - pcb) * 3.2, (cr - pcr) * 3.2, (y - py) * 1.1);
}
/** Opacity from a clean-plate distance. sensitivity 0–1 (higher = more counts as person). */
export function plateAlpha(dist, sensitivity, softness) {
  const lo = 0.02 + (1 - sensitivity) * 0.3;
  return smoothstep(lo, lo + Math.max(softness, 0.01) * 0.5, dist);
}

/** AI confidence (0–1) → opacity. threshold 0–1, softness 0–1. */
export function aiAlpha(conf, threshold, softness) {
  const w = 0.02 + softness * 0.3;
  return smoothstep(threshold - w, threshold + w, conf);
}

/**
 * "Foreground separation": shrinks (positive) or grows (negative) the matte after it has been
 * smoothed, so a halo of background around the person can be cut away, or thin edges kept.
 * amount −1 … 1.
 */
export function separate(alpha, amount) {
  const lo = Math.max(0, amount * 0.5), hi = Math.min(1, 1 + amount * 0.5);
  return clamp01((alpha - lo) / Math.max(hi - lo, 1e-3));
}

/** Average colour of a border band of an RGBA frame: the likely screen colour ("Auto"). */
export function guessKeyColor(data, width, height) {
  const band = Math.max(2, Math.round(Math.min(width, height) * 0.06));
  const buckets = new Map();
  const add = (i) => {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const [, cb, cr] = toYCbCr(r / 255, g / 255, b / 255);
    if (Math.hypot(cb, cr) < 0.08) return; // grey, black or white: not a screen colour
    const k = `${Math.round(cb * 12)},${Math.round(cr * 12)}`;
    const e = buckets.get(k) || { n: 0, r: 0, g: 0, b: 0 };
    e.n++; e.r += r; e.g += g; e.b += b; buckets.set(k, e);
  };
  for (let y = 0; y < height; y += 2) for (let x = 0; x < width; x += 2) {
    if (x >= band && x < width - band && y >= band && y < height - band) continue;
    add((y * width + x) * 4);
  }
  let best = null;
  for (const e of buckets.values()) if (!best || e.n > best.n) best = e;
  if (!best) return null;
  return [best.r / best.n / 255, best.g / best.n / 255, best.b / best.n / 255];
}

export const hexToRgb = hex => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
};
export const rgbToHex = ([r, g, b]) => '#' + [r, g, b].map(v => Math.round(clamp01(v) * 255).toString(16).padStart(2, '0')).join('');

/** Standard screen colours. */
export const KEY_PRESETS = {
  green: '#00b140',  // chroma-key green
  blue: '#0047bb',   // chroma-key blue
};

/**
 * adaptive.js — fits LEGENDS to this device and this connection.
 *
 * What the browser reports (every signal is optional: browsers differ, and nothing here reads
 * the user-agent string):
 *   device   screen and viewport size, devicePixelRatio, touch, CPU cores (hardwareConcurrency),
 *            memory (deviceMemory: Chrome, Edge and Android only), prefers-reduced-motion,
 *            prefers-reduced-data
 *   network  online/offline, and the Network Information API where it exists (Chrome, Edge and
 *            Android: effectiveType, downlink, rtt, saveData, type) with its change events.
 *            These are the browser's own estimates, not measurements of this app's traffic.
 * Where the Network Information API is missing (Safari, Firefox) the connection counts as
 * "unknown" and LEGENDS stays on Balanced unless the Legend picks a mode.
 *
 * Performance modes (Settings → Performance & data):
 *   high      High performance: capable device on a fast connection. More of the feed is
 *             prepared ahead of time.
 *   balanced  Balanced: the default.
 *   saver     Data saver: Save-Data on, or a slow connection. Less is downloaded ahead,
 *             feed photos use their smaller copy where one exists, live video asks for the
 *             lower quality, decorative animations stop.
 * Automatic unless the Legend picks one; the choice is kept on this device only.
 *
 * Older phones: `light` is on by itself on a phone with little memory, or one that couldn't keep up with a live
 * in the last days (services/media.js watchStrain; browsers that say nothing about the phone, like Safari, are
 * found that way). It sends and asks for lighter live video, and nothing decorative moves or blurs. Choosing
 * High performance turns it off.
 *
 * The page carries the result for CSS: <html data-perf="balanced" data-net="good" data-motion="full"
 * data-light="0">.
 */
const KEY = 'legends.perfMode', BUSY_KEY = 'legends.busyPhone', BUSY_DAYS = 3;
export const CHOICES = ['auto', 'high', 'balanced', 'saver'];
export const MODE_LABELS = { auto: 'Automatic', high: 'High performance', balanced: 'Balanced', saver: 'Data saver' };
export const QUALITY_LABELS = { excellent: 'Excellent', good: 'Good', weak: 'Weak', offline: 'Offline', unknown: 'Not reported' };

/** What each mode changes. Feed: how many posts around the one on screen get their cover and
 *  photo loaded (posterAhead) and how the next videos are fetched. */
const POLICY = {
  high: { posterAhead: 3, preloadNext: 'auto', preloadPrev: 'auto', hlsBuffer: 30, smallPhotos: false, liveLowQuality: false },
  balanced: { posterAhead: 2, preloadNext: 'auto', preloadPrev: 'auto', hlsBuffer: 20, smallPhotos: false, liveLowQuality: false },
  saver: { posterAhead: 1, preloadNext: 'metadata', preloadPrev: 'none', hlsBuffer: 8, smallPhotos: true, liveLowQuality: true },
};

const conn = () => (typeof navigator !== 'undefined' && (navigator.connection || navigator.mozConnection || navigator.webkitConnection)) || null;
const mq = q => { try { return typeof matchMedia === 'function' ? matchMedia(q) : null; } catch { return null; } };
const MQ = { motion: mq('(prefers-reduced-motion: reduce)'), data: mq('(prefers-reduced-data: reduce)'), coarse: mq('(pointer: coarse)'), fine: mq('(hover: hover) and (pointer: fine)') };

function readChoice() {
  try { const v = localStorage.getItem(KEY); return CHOICES.includes(v) ? v : 'auto'; } catch { return 'auto'; }
}

export function readDevice() {
  const cores = Number(navigator.hardwareConcurrency) || null;
  const memory = Number(navigator.deviceMemory) || null; // GB; the browser rounds it and caps it at 8
  const touch = (navigator.maxTouchPoints || 0) > 0 || !!MQ.coarse?.matches;
  const sw = screen?.width || innerWidth, sh = screen?.height || innerHeight;
  const short = Math.min(sw, sh);
  // Informational only (Settings): layouts follow CSS breakpoints, not this.
  const form = MQ.fine?.matches && !MQ.coarse?.matches ? 'computer' : touch && short < 600 ? 'phone' : touch ? 'tablet' : 'computer';
  // Low-end only on the browser's own memory figure: core counts alone aren't trusted (some
  // browsers report a fixed or rounded number).
  const lowEnd = memory != null && (memory <= 2 || (memory <= 4 && cores != null && cores <= 4));
  const capable = !lowEnd && (memory == null || memory >= 4) && (cores == null || cores >= 4);
  return {
    cores, memory, touch, form, lowEnd, capable,
    dpr: Math.round((devicePixelRatio || 1) * 100) / 100,
    viewport: { w: innerWidth, h: innerHeight }, screen: { w: sw, h: sh },
    reducedMotion: !!MQ.motion?.matches, reducedData: !!MQ.data?.matches,
  };
}

/** This phone fell behind in a live within the last days. */
const wasBusy = () => { try { const t = Number(localStorage.getItem(BUSY_KEY)); return t > 0 && Math.abs(Date.now() - t) < BUSY_DAYS * 864e5; } catch { return false; } };

export function readNetwork() {
  const c = conn();
  const online = navigator.onLine !== false;
  if (!c) return { supported: false, online, type: null, effectiveType: null, downlink: null, rtt: null, saveData: false };
  return {
    supported: true, online, type: c.type || null, effectiveType: c.effectiveType || null,
    downlink: Number.isFinite(c.downlink) ? c.downlink : null, // Mbps (rounded, capped at 10 by Chrome)
    rtt: Number.isFinite(c.rtt) ? c.rtt : null,                // ms (rounded)
    saveData: !!c.saveData,
  };
}

/** excellent | good | weak | offline | unknown. Chrome's effectiveType "3g" already means a round
 *  trip of 270 ms or more, or under 0.7 Mbps: slow for video, so it counts as weak here, as does
 *  "4g" under 1 Mbps or with round trips of 600 ms or more. */
export function qualityOf(n) {
  if (!n.online) return 'offline';
  if (!n.supported || !n.effectiveType) return 'unknown';
  if (n.effectiveType !== '4g') return 'weak';
  if ((n.rtt != null && n.rtt >= 600) || (n.downlink != null && n.downlink > 0 && n.downlink < 1)) return 'weak';
  if ((n.downlink == null || n.downlink >= 5) && (n.rtt == null || n.rtt <= 100)) return 'excellent';
  return 'good';
}

/** The mode Automatic picks from what the browser reports. */
export function autoMode(device, net, quality = qualityOf(net)) {
  if (net.saveData || device.reducedData || quality === 'weak') return 'saver';
  if (quality === 'excellent' && device.capable) return 'high';
  return 'balanced';
}

const subs = new Set();
let state = null, pendingTimer = null;

function compute() {
  const device = readDevice(), net = readNetwork(), quality = qualityOf(net), choice = readChoice();
  // Offline says nothing about how fast the connection will be: keep the mode it had.
  const auto = quality === 'offline' && state ? state.auto : autoMode(device, net, quality);
  const mode = choice === 'auto' ? auto : choice;
  const light = choice !== 'high' && (device.lowEnd || wasBusy());
  const motion = mode === 'saver' || device.reducedMotion || light ? 'low' : 'full';
  return { choice, auto, mode, light, label: MODE_LABELS[mode], quality, motion, device, net, policy: POLICY[mode] };
}

function apply(next) {
  const prev = state;
  state = next;
  const el = document.documentElement;
  if (el) { el.dataset.perf = next.mode; el.dataset.net = next.quality; el.dataset.motion = next.motion; el.dataset.light = next.light ? '1' : '0'; }
  if (prev && prev.mode === next.mode && prev.quality === next.quality && prev.motion === next.motion && prev.light === next.light && prev.choice === next.choice) return;
  subs.forEach(fn => { try { fn(next, prev); } catch (e) { console.error('[adaptive]', e); } });
}

/** Re-read everything. Automatic mode changes wait a few seconds, so a short dip in the
 *  connection doesn't flip the feed back and forth; going offline and explicit choices apply at once. */
function refresh({ now = false } = {}) {
  const next = compute();
  const modeChange = state && next.mode !== state.mode && next.choice === 'auto' && state.choice === 'auto';
  clearTimeout(pendingTimer); pendingTimer = null;
  if (!modeChange || now) return apply(next);
  // The connection quality shows right away; the mode (and what follows from it) once the change has lasted.
  const motion = state.mode === 'saver' || next.device.reducedMotion || next.light ? 'low' : 'full';
  apply({ ...next, mode: state.mode, label: state.label, policy: state.policy, motion });
  pendingTimer = setTimeout(() => apply(compute()), 5000);
}

export const adaptive = {
  get() { if (!state) apply(compute()); return state; },
  subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
  /** 'auto' | 'high' | 'balanced' | 'saver' (kept on this device). */
  setChoice(choice) {
    if (!CHOICES.includes(choice)) return;
    try { choice === 'auto' ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, choice); } catch {}
    refresh({ now: true });
  },
  refresh,
};
export const policy = () => adaptive.get().policy;
/** An older or busy phone: less to do (see the top). */
export const isLight = () => adaptive.get().light;
/** This phone couldn't keep up with a live: light for the next days. */
export function phoneIsBusy() {
  try { localStorage.setItem(BUSY_KEY, String(Date.now())); } catch { /* this live only */ }
  adaptive.refresh({ now: true });
}
export const isSaver = () => adaptive.get().mode === 'saver';

/* Start once, at import. */
let started = false;
export function startAdaptive() {
  if (started) return adaptive.get();
  started = true;
  apply(compute());
  const c = conn();
  c?.addEventListener?.('change', () => refresh());
  addEventListener('online', () => refresh({ now: true }));
  addEventListener('offline', () => refresh({ now: true }));
  for (const m of [MQ.motion, MQ.data]) m?.addEventListener?.('change', () => refresh({ now: true }));
  // Another tab changed the mode.
  addEventListener('storage', e => { if (e.key === KEY || e.key === BUSY_KEY) refresh({ now: true }); });
  return state;
}
startAdaptive();

/**
 * push-open.js — a tapped notification opens the page it is about. Part of the start-up, so it is small;
 * turning notifications on and off is in services/push.js.
 *
 * LEGENDS hears of a tap in one of these ways:
 *   #/push?to=/messages/…&n=…   iPhones, iPads and Macs open this address by themselves. When LEGENDS was
 *                               running it isn't loaded again: only the part after the # changes.
 *   PUSH_OPEN                   a message from sw.js, when LEGENDS was running.
 *   the note                    sw.js also writes the tap down on Apple devices, because some bring LEGENDS
 *                               to the front without saying which page. Read at the start and on coming back.
 * A tap never takes anyone out of their own live or off a stage: a line says where to find it.
 */
import { navigate, resolve } from './router.js';
import { store } from './store.js';
import { markRead } from '../services/notifications.js';
import { toast } from '../ui/toast.js';

const NOTES = 'snw-push', NOTE = '/__push/open'; // as in sw.js
const page = p => (typeof p === 'string' && /^\/[\w-]/.test(p) && p.length < 300 ? p : '/notifications');
const here = () => location.hash.slice(1) || '/home';
/** 'host' or 'guest' while I'm in a live with my camera, else null. */
export const onStage = () => document.querySelector('.room[data-my-role="host"], .room[data-my-role="guest"]')?.dataset.myRole || null;

/** '#/push?to=…&n=…' → { path, id }; null for every other address. */
function tapIn(hash) {
  const m = /^#\/push(?:\?(.*))?$/.exec(hash);
  if (!m) return null;
  const q = new URLSearchParams(m[1] || '');
  return { path: page(q.get('to')), id: q.get('n') || '' };
}
/** Opening it reads it (as soon as I'm signed in). */
function read(id) {
  if (!/^[\w-]{1,160}$/.test(id || '')) return;
  const go = ({ user }) => (user ? (markRead(user.uid, id).catch(() => {}), true) : false);
  if (go(store.get())) return;
  const off = store.subscribe(s => { if (go(s)) off(); });
}

let lastTap = 0, routing = false;
/** Where a tap leads from the page `from`: a path, or null when there is nothing (more) to do. */
function follow({ path, id, at = 0 }, from) {
  if (at && at === lastTap) return null; // the message and the note tell of the same tap
  lastTap = at || lastTap;
  const to = page(path), role = to === from ? null : onStage();
  if (role) {
    toast(role === 'host' ? 'Opening that would end your live. You\'ll find it under the bell.' : 'Opening that would take you off the stage. You\'ll find it under the bell.', { ms: 6000 });
    return null;
  }
  read(id);
  return to === from ? null : to;
}
const closeSheets = () => import('../ui/sheet.js').then(m => m.closeAllSheets()).catch(() => {});

async function readNote() {
  try {
    if (!('caches' in window) || !(await caches.has(NOTES))) return;
    const notes = await caches.open(NOTES), r = await notes.match(NOTE);
    if (!r) return;
    const tap = await r.json();
    await notes.delete(NOTE);
    if (!(Math.abs(Date.now() - tap.at) < 60e3)) return;
    const to = follow(tap, here());
    if (!to) return;
    if (routing) { closeSheets(); navigate(to); } else history.replaceState(null, '', `#${to}`);
  } catch { /* nothing was tapped, as far as we know */ }
}

/** Call before startRouter(): the router must not see #/push. */
export function watchTaps() {
  window.addEventListener('hashchange', e => {
    const tap = tapIn(location.hash);
    if (!tap) return;
    e.stopImmediatePropagation();
    const before = new URL(e.oldURL).hash.slice(1) || '/home', to = follow(tap, before);
    history.replaceState(null, '', `#${to || before}`);
    if (to) { closeSheets(); resolve(); }
  });
  navigator.serviceWorker?.addEventListener('message', e => {
    if (e.data?.type !== 'PUSH_OPEN') return;
    const to = follow(e.data, here());
    if ('caches' in window) caches.delete(NOTES).catch(() => {});
    if (to) { closeSheets(); navigate(to); }
  });
  navigator.serviceWorker?.startMessages?.();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') readNote(); });
  readNote();
}
/** Call right before startRouter(): LEGENDS was opened by a tap, so that page comes first. */
export function firstPage() {
  const tap = tapIn(location.hash);
  if (tap) { read(tap.id); history.replaceState(null, '', `#${tap.path}`); }
  routing = true;
}

/* ── What this browser remembers (services/push.js writes it) ── */
export const PUSH_KEY = 'legends.push';
export const pushMemory = () => { try { return JSON.parse(localStorage.getItem(PUSH_KEY)) || {}; } catch { return {}; } };
/** Does this browser get the notifications of the Legend signed in here? */
export const pushOnHere = () => {
  const { here: h } = pushMemory(), uid = store.get().user?.uid;
  return !!uid && h?.uid === uid && 'Notification' in window && Notification.permission === 'granted';
};
/** The number on the installed app's icon: unread notices, where notifications are on. */
export function iconNumber(n) {
  if (!('setAppBadge' in navigator)) return;
  (n && pushOnHere() ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
}

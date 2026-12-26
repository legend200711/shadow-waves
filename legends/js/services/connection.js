/**
 * connection.js — is LEGENDS connected right now?
 *   online    the browser's own flag (navigator.onLine and its online/offline events)
 *   realtime  the Realtime Database connection (.info/connected) while signed in: the same
 *             connection presence and live-video signaling use. null while not watched.
 * status(): 'online' | 'reconnecting' | 'offline'. "reconnecting" only after that connection
 * has been up once, so signing in never shows it.
 */
import { rtdb } from '../core/firebase.js';
import { dbRef, onValue } from '../core/fb.js';
import { startClock } from '../core/clock.js';

const state = { online: navigator.onLine !== false, realtime: null, ever: false, changedAt: Date.now() };
const subs = new Set();
let unwatch = null;

export function status() {
  if (!state.online) return 'offline';
  if (state.realtime === false && state.ever) return 'reconnecting';
  return 'online';
}
function emit() {
  state.changedAt = Date.now();
  const s = status();
  subs.forEach(fn => { try { fn(s, state); } catch (e) { console.error('[connection]', e); } });
}

/** Watch the realtime connection while a Legend is signed in (app.js turns it on and off). */
export function watchRealtime(on) {
  if (on && !unwatch) {
    startClock(); // the same connection tells how far this phone's clock is off
    unwatch = onValue(dbRef(rtdb, '.info/connected'), s => {
      const up = s.val() === true;
      if (up) state.ever = true;
      if (state.realtime !== up) { state.realtime = up; emit(); }
    }, () => {});
  } else if (!on && unwatch) {
    unwatch(); unwatch = null;
    state.realtime = null; state.ever = false; emit();
  }
}

addEventListener('online', () => { state.online = true; emit(); });
addEventListener('offline', () => { state.online = false; emit(); });

export const connection = {
  get: () => ({ status: status(), ...state }),
  subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
};

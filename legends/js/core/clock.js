/**
 * clock.js — server time, for everything two phones must agree on (a battle's preparation
 * countdown, its timer, when it ends).
 *
 * A phone's own clock can be minutes off. The Realtime Database tells every connected client
 * how far its clock is from the server's (/.info/serverTimeOffset, sent when it connects, no
 * reads or writes). serverNow() is this phone's clock corrected by that offset, so both hosts
 * and every viewer count down from the same instant. Until the offset is known (the first
 * second or two, or no Realtime Database connection) it is the phone's own clock.
 *
 * The security rules check battle times against the server's own clock (request.time), so a
 * wrong phone clock can't stretch or shorten a battle either way.
 */
import { rtdb } from './firebase.js';
import { dbRef, onValue } from './fb.js';

let offset = 0, known = false, started = 0;
const waiting = new Set();
const GIVE_UP_MS = 8000; // no word from the server for this long: the phone's own clock has to do

/** Starts following the server's clock (once; cheap, it rides the existing connection). */
export function startClock() {
  if (started) return;
  started = performance.now() || 1;
  try {
    onValue(dbRef(rtdb, '.info/serverTimeOffset'), s => {
      const v = s.val();
      if (typeof v === 'number' && Number.isFinite(v)) {
        offset = v; known = true;
        for (const fn of [...waiting]) { waiting.delete(fn); try { fn(); } catch (e) { console.error('[clock]', e); } }
      }
    });
  } catch (e) { console.warn('[clock]', e?.message || e); }
}
/** The server's time now (ms), as well as this phone can tell. */
export const serverNow = () => Date.now() + offset;
/** How far this phone's clock is from the server's (ms; positive: the phone is behind). */
export const clockOffset = () => offset;
/** Whether the server's clock has been heard from yet. */
export const clockKnown = () => known;
/** Whether serverNow() can be relied on to say that something is over: heard from the server, or given up on it. */
export function clockSettled() {
  startClock();
  return known || performance.now() - started > GIVE_UP_MS;
}
/** Calls fn once, when the server's clock is heard from (never, if it already was). Returns a cancel. */
export function onClock(fn) {
  startClock();
  if (!known) waiting.add(fn);
  return () => waiting.delete(fn);
}

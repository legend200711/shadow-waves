/**
 * phone-health.js — how well each phone in a live keeps up with the video (never a temperature: no browser tells).
 * RTDB liveHealth/{hostUid}/{uid}, written by that phone while it is in the live and removed when it leaves:
 *   { s: 'ok' | 'busy' | 'bad', role, cams: cameras shown, out: copies of my video sent, light, chg?: charging, stage: ms on stage, at }
 * Only that person, the live's host and the Worker (Admin → Phone health) can read it. It is written when something
 * changes and once a minute, so that reporting is no work itself. services/media.js watchStrain measures.
 */
import { rtdb } from '../core/firebase.js';
import { dbRef, dbSet, onValue, onDisconnect, dbRemove, dbTimestamp } from '../core/fb.js';

const LOOK = 5000, BEAT = 60000, WARN_AGAIN = 5 * 60000;

/**
 * read() → { s, role, cams, out, light } or null (no video yet). warn({ charging }): this phone is struggling
 * (at most every five minutes). Returns stop().
 */
export function reportHealth(hostUid, me, { read, warn }) {
  const ref = dbRef(rtdb, `liveHealth/${hostUid}/${me}`);
  let battery = null, key = '', sentAt = 0, since = 0, role = '', warned = 0, over = false, closed = false;
  navigator.getBattery?.().then(b => { battery = b; }).catch(() => {});
  onDisconnect(ref).remove().catch(() => {});
  const t = setInterval(() => {
    const r = read();
    if (!r) return;
    if (r.role !== role) { role = r.role; since = Date.now(); }
    if (r.s === 'bad' && Date.now() - warned > WARN_AGAIN) { warned = Date.now(); warn({ charging: battery ? battery.charging : null }); }
    const next = { ...r, ...(battery ? { chg: battery.charging } : {}) }, k = JSON.stringify(next);
    if (closed || (k === key && Date.now() - sentAt < BEAT)) return;
    key = k; sentAt = Date.now();
    dbSet(ref, { ...next, stage: role === 'viewer' ? 0 : Date.now() - since, at: dbTimestamp() }).then(() => { if (over) dbRemove(ref).catch(() => {}); }, e => {
      if (/permission/i.test(`${e.code} ${e.message}`)) closed = true; // the rules aren't published yet: the warning here still works
      console.warn('[health]', e.code || e.message);
    });
  }, LOOK);
  return () => { over = true; clearInterval(t); onDisconnect(ref).cancel().catch(() => {}); if (sentAt && !closed) dbRemove(ref).catch(() => {}); };
}
/** The host: cb({ uid: entry }) of everybody in my live. */
export const watchHealth = (hostUid, cb) => onValue(dbRef(rtdb, `liveHealth/${hostUid}`), s => cb(s.val() || {}), () => cb({}));

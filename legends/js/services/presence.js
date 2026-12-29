/**
 * presence.js — who is online, the daily check-in, and platform announcements.
 *
 *   RTDB presence/{uid} = { online, lastSeen while online, app: 'legends' }  (the existing presence path and
 *   rules: each Legend writes only their own node; it turns offline on disconnect)
 *   POST /legends/ping once per app start (and every 30 minutes): the Worker counts the Legend as
 *   active today, and answers with their admin role (or null) and the active announcements.
 */
import { rtdb, auth } from '../core/firebase.js';
import { dbRef, dbSet, onValue, onDisconnect, dbTimestamp } from '../core/fb.js';
import { WORKER_URL } from '../core/config.js';
import { store } from '../core/store.js';

let current = null; // { uid, stop, ref }
export function startPresence(uid) {
  if (current?.uid === uid) return;
  stopPresence();
  if (!uid) return;
  const ref = dbRef(rtdb, `presence/${uid}`);
  let connected = false, armed = false, said = null, there = null;
  // Settings → "Show when I'm online" (users/{uid}.hideOnline). Nothing is said before the choice is known.
  const wanted = () => { const p = store.get().profile; return p?.uid === uid ? p.hideOnline !== true : null; };
  const failed = e => console.warn('[presence]', e.code || e.message);
  const say = () => {
    const on = wanted();
    if (!connected || !armed || on == null || on === said) return;
    said = on;
    // Hidden: not when I was here last either.
    dbSet(ref, on ? { online: true, lastSeen: dbTimestamp(), app: 'legends' } : { online: false, app: 'legends' }).catch(failed);
  };
  const offs = [
    onValue(dbRef(rtdb, '.info/connected'), s => {
      connected = s.val() === true; armed = false; said = null;
      if (!connected) return;
      onDisconnect(ref).set({ online: false, app: 'legends' }).then(() => { armed = true; say(); }).catch(failed);
    }),
    // Closed on another device of mine: this one is still here.
    onValue(dbRef(rtdb, `presence/${uid}/online`), s => { const v = s.val(); if (there === true && v !== true && said === true) { said = null; say(); } there = v; }, failed),
    store.subscribe(say),
  ];
  current = { uid, stop: () => offs.forEach(f => f()), ref };
}
/** Before signing out (the write needs the sign-in). */
export async function stopPresence() {
  if (!current) return;
  const { stop, ref } = current;
  current = null;
  stop();
  await dbSet(ref, { online: false, app: 'legends' }).catch(() => {});
}

let pingTimer = null, lastPing = 0;
/** live: the host just went live (counted once per live in the statistics). */
export async function ping({ live = false } = {}) {
  const user = auth.currentUser;
  if (!user || user.isAnonymous) return null;
  lastPing = Date.now();
  try {
    const r = await fetch(`${WORKER_URL}/legends/ping`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: await user.getIdToken(), ...(live ? { live: true } : {}) }),
    });
    if (!r.ok) return null;
    const d = await r.json();
    if (auth.currentUser?.uid !== user.uid) return null;
    store.set({ admin: d.admin || null, adminKnown: true, announcements: Array.isArray(d.announcements) ? d.announcements : [] });
    return d;
  } catch { return null; }
}
// Back in the foreground after a while: check in again (a new admin role or announcement shows up).
const onVisible = () => { if (document.visibilityState === 'visible' && Date.now() - lastPing > 5 * 60e3) ping(); };
export function startCheckIns() {
  clearInterval(pingTimer);
  ping();
  pingTimer = setInterval(() => { if (document.visibilityState === 'visible') ping(); }, 30 * 60e3);
  document.addEventListener('visibilitychange', onVisible);
}
export function stopCheckIns() {
  clearInterval(pingTimer); pingTimer = null;
  document.removeEventListener('visibilitychange', onVisible);
  store.set({ admin: null, adminKnown: false, announcements: [] });
}

/** An announcement was shown to this Legend (counted once per Legend). */
export async function markAnnouncementSeen(id) {
  const user = auth.currentUser; if (!user) return;
  fetch(`${WORKER_URL}/legends/announcement/seen`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ idToken: await user.getIdToken(), id }),
  }).catch(() => {});
}

/** A restricted Legend's own restriction, its reason and their appeal. */
export async function accountStatus() {
  const user = auth.currentUser; if (!user) return null;
  const r = await fetch(`${WORKER_URL}/legends/account/status`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken: await user.getIdToken() }),
  });
  if (!r.ok) throw Object.assign(new Error(`status_${r.status}`), { userMessage: 'Couldn\'t load your account status. Try again.' });
  return r.json();
}
export async function sendAppeal(message, type = 'account') {
  const user = auth.currentUser; if (!user) return null;
  const r = await fetch(`${WORKER_URL}/legends/appeal`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken: await user.getIdToken(), message, type }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    const m = { message_too_short: 'Write a bit more (at least 10 characters).', already_appealed: 'You already appealed this decision.', nothing_to_appeal: 'There is nothing to appeal.', rate_limited: 'Too many appeals. Try again later.' };
    throw Object.assign(new Error(d.error || 'appeal_failed'), { userMessage: m[d.error] || 'Your appeal couldn\'t be sent. Try again.' });
  }
  return d;
}

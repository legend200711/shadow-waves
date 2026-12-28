/**
 * live-access.js — may I go live? (legends/shared/live-access.js). The security rules decide; this explains it first.
 * It follows the setting, and while it is on my own liveAccess/{uid} (a first member, or always allowed).
 */
import { db } from '../core/firebase.js';
import { doc, onSnapshot } from '../core/fb.js';
import { COL } from '../core/config.js';
import { store, myUid } from '../core/store.js';
import { serverNow } from '../core/clock.js';
import { liveAccessOf } from '../../shared/live-access.js';

let cfg = null, mine = null, of = null, stopMine = null, started = false; // mine: { early, allow }, null while it isn't known
const subs = new Set(), emit = () => subs.forEach(fn => fn());
function follow() {
  const uid = cfg?.enabled ? myUid() : null;
  if (uid === of) return;
  stopMine?.(); stopMine = null; mine = null; of = uid;
  if (uid) stopMine = onSnapshot(doc(db, 'liveAccess', uid), s => { mine = s.data() || {}; emit(); }, () => { mine = null; emit(); });
}
export function startLiveAccess() {
  if (started) return; started = true;
  onSnapshot(doc(db, COL.siteSettings, 'liveAccess'), s => { cfg = liveAccessOf(s.data()); follow(); emit(); }, () => {});
  store.subscribe(follow);
}
export const onLiveAccess = fn => { subs.add(fn); return () => subs.delete(fn); };
/** null: no such rule, or not known yet. Else { ok, begun, startAt, need, have, keeps: 'admin' | 'early' | 'allow' | null, places }. */
export function liveAccess() {
  if (!cfg?.enabled || !mine) return null;
  const { admin, profile } = store.get(), have = Math.max(0, Number(profile?.followerCount) || 0), need = cfg.followers, begun = cfg.startAt <= serverNow();
  const keeps = admin ? 'admin' : mine.allow ? 'allow' : mine.early ? 'early' : null;
  return { ok: !begun || !!keeps || have >= need, begun, startAt: cfg.startAt, need, have, keeps, places: cfg.earlyCount < cfg.early };
}
const day = ms => new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
/** One line for the Go Live screen, or ''. */
export function liveAccessText(a = liveAccess()) {
  if (!a || a.keeps === 'admin') return '';
  if (a.keeps === 'early') return 'You\'re an early member. You keep live access.';
  if (a.keeps === 'allow') return 'You always have live access.';
  if (a.have >= a.need) return '';
  return a.begun ? `You need ${a.need.toLocaleString()} followers to go live. You have ${a.have.toLocaleString()}, so ${(a.need - a.have).toLocaleString()} to go.`
    : `Starting ${day(a.startAt)}, you'll need ${a.need.toLocaleString()} followers to go live. You have ${a.have.toLocaleString()}.`;
}

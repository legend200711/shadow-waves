/**
 * live-access.js — who may go live: siteSettings/liveAccess, set in the Admin Control Center (Settings → Going live).
 *   { enabled, followers, startAt, early, earlyCount }
 * Off: everybody may. On, from startAt: a Legend with that many followers, one of the first `early` members, somebody
 * always allowed, or an admin. The lists are liveAccess/{uid} { early, allow, skip }, written by the Worker only.
 * The security rules decide (liveAccessOk in firestore-wave.rules); the app explains it first.
 */
export const LIVE_ACCESS = { followers: 50, early: 200, maxFollowers: 1000000, maxEarly: 1000 };
const whole = (v, or, max) => (Number.isInteger(v) && v >= 0 && v <= max ? v : or);
export const liveAccessOf = s => ({
  enabled: s?.enabled === true, followers: whole(s?.followers, LIVE_ACCESS.followers, LIVE_ACCESS.maxFollowers),
  startAt: typeof s?.startAt?.toMillis === 'function' ? s.startAt.toMillis() : Number(s?.startAt) || 0,
  early: whole(s?.early, LIVE_ACCESS.early, LIVE_ACCESS.maxEarly), earlyCount: whole(s?.earlyCount, 0, LIVE_ACCESS.maxEarly * 2),
});

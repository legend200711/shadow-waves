/**
 * cloud-usage.js — how much live video Cloudflare sent this month, about, and the owner's monthly limit.
 *
 * Every five minutes (wrangler.jsonc "triggers", wave-worker.js scheduled) the Worker looks at the running lives and
 * at who gets whose camera through Cloudflare (RTDB legendsMesh), and adds what that takes, at most, for the time since
 * it last looked. No phone reports anything, so nobody can make it say something else.
 *   cloudUsage/{YYYY-MM}  { gb, hosts: { uid: { gb, sec } }, now: { lives, gbHour }, at }   server only: no rule opens it
 *   siteSettings/liveVideo.limitGB   the limit (0 or missing: none)
 *   siteSettings/liveVideo.capped    { month, at } once it is reached (shared/live-video.js cloudAllowed)
 * It is an estimate, on the high side; relayed calls (TURN) aren't in it. The bill is Cloudflare's own count.
 */
import { makeDb, services, filters, fail, liveRoomsNow, namesFor, pool, audit, num } from './admin-api.js';
import { cloudVideoReady } from './rtc-api.js';
import { cloudBitrate, sendsCloud, monthOf } from '../shared/live-video.js';

export const FREE_GB = 1000, USD_PER_GB = 0.05; // Cloudflare Realtime, Dec 2026
const EVERY = 5 * 60e3, LONGEST = 10 * 60e3, AGAIN = 60e3;
const ROOMS = 35; // looked at each time: on Cloudflare's free plan a Worker may make 50 requests at once
const CFG = 'siteSettings/liveVideo', usageDoc = month => `cloudUsage/${month}`;
export const MAX_LIMIT_GB = 100000;

/** What to write about the limit now: [] when it stands as it should. */
function capWrites(db, cfg, gb, month, now, limit = num(cfg?.limitGB)) {
  const reached = limit > 0 && gb >= limit, is = cfg?.capped?.month === month;
  if (reached && !is) return [db.set(CFG, { capped: { month, at: now } }, { merge: true })];
  if (!reached && cfg?.capped) return [db.set(CFG, { capped: null }, { merge: true })];
  return [];
}

/** The timer's work. now: for tests. */
export async function countUsage(env, c, H, now = Date.now()) {
  if (!cloudVideoReady(env)) return null;
  const db = makeDb(env, c, H, await H.serviceToken(env)), svc = services(env, c, H), month = monthOf(now);
  const rooms = (await liveRoomsNow(db, filters(H))).filter(r => !r.stale).sort((a, b) => num(b.viewers) - num(a.viewers));
  const looked = (await pool(rooms.slice(0, ROOMS), 6, async r => {
    const peers = new Map(Object.entries(await svc.rtdb(`legendsMesh/${r._id}/peers`).catch(() => null) || {}));
    return { host: r._id, on: [...peers.values()].some(sendsCloud), bits: cloudBitrate(peers, u => u === r._id || !!r.seats?.[u]) };
  }));
  // More lives than one look can take: the smaller ones count like the average of the others.
  const mean = looked.reduce((n, x) => n + x.bits, 0) / (looked.length || 1);
  const lives = [...looked, ...rooms.slice(ROOMS).map(r => ({ host: r._id, on: true, bits: mean }))].filter(x => x.on);
  return db.tx([usageDoc(month), CFG], D => {
    const was = D(usageDoc(month)), cfg = D(CFG);
    const since = was?.at ? now - num(was.at) : EVERY;
    if (since < AGAIN) return { writes: [], result: was }; // the timer rang twice
    const sec = Math.min(since, LONGEST) / 1000, hosts = { ...(was?.hosts || {}) };
    let gb = num(was?.gb);
    for (const x of lives) {
      const add = x.bits * sec / 8e9, h = hosts[x.host];
      hosts[x.host] = { gb: num(h?.gb) + add, sec: num(h?.sec) + sec }; gb += add;
    }
    const next = { gb, hosts, now: { lives: lives.length, gbHour: lives.reduce((n, x) => n + x.bits, 0) * 3600 / 8e9 }, at: now };
    return { writes: [db.set(usageDoc(month), next), ...capWrites(db, cfg, gb, month, now)], result: next };
  });
}

/* ── Admin → Data & costs ── */
const cost = gb => Math.max(0, gb - FREE_GB) * USD_PER_GB;
export async function opDataGet({ db, env }) {
  const t = Date.now(), d = new Date(t), month = monthOf(t), before = monthOf(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
  const m = await db.getMany([usageDoc(month), usageDoc(before), CFG]), u = m.get(usageDoc(month)), cfg = m.get(CFG), last = m.get(usageDoc(before));
  const hosts = Object.entries(u?.hosts || {}).map(([uid, h]) => ({ uid, gb: num(h.gb), sec: num(h.sec) })).sort((a, b) => b.gb - a.gb).slice(0, 100);
  const names = await namesFor(db, hosts.map(h => h.uid)), gb = num(u?.gb);
  return {
    month, gb, cost: cost(gb), freeGB: FREE_GB, usdPerGB: USD_PER_GB, limitGB: num(cfg?.limitGB), capped: cfg?.capped?.month === month,
    on: cloudVideoReady(env) && ['on', 'test'].includes(cfg?.mode), at: u?.at || null, now: u && t - num(u.at) < 2 * LONGEST ? u.now : null,
    last: last ? { month: before, gb: num(last.gb), cost: cost(num(last.gb)) } : null,
    hosts: hosts.map(h => ({ ...h, name: names[h.uid]?.name || '', username: names[h.uid]?.username || '', avatar: names[h.uid]?.avatar || '' })),
  };
}
export async function opDataLimit({ A, db, body }) {
  if (String(body.confirm || '').trim().toUpperCase() !== 'SAVE') throw fail(400, 'confirmation_required', { expected: 'SAVE' });
  const limitGB = Number(body.limitGB);
  if (!Number.isInteger(limitGB) || limitGB < 0 || limitGB > MAX_LIMIT_GB) throw fail(400, 'bad_request', { field: 'limitGB' });
  const now = Date.now(), month = monthOf(now);
  return db.tx([usageDoc(month), CFG], D => {
    const cfg = D(CFG), cap = capWrites(db, cfg, num(D(usageDoc(month))?.gb), month, now, limitGB);
    return { writes: [db.set(CFG, { limitGB, updatedBy: A.uid }, { merge: true, serverTime: ['updatedAt'] }), ...cap,
      audit(db, A, 'settings_dataLimit', { targetType: 'settings', targetId: 'dataLimit', before: { limitGB: num(cfg?.limitGB) }, after: { limitGB } })], result: { ok: true } };
  });
}

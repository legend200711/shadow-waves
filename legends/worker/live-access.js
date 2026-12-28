/**
 * live-access.js — the Worker's side of who may go live (legends/shared/live-access.js): the settings, the list of the
 * first members, and the people the admins always allow.
 *
 * The first members are the accounts that signed up first, by Firebase Auth's own sign-up time (a profile's createdAt is
 * written by the app). While the rule is off the list is only shown; switching it on writes it down. If there are fewer
 * members than places, the next ones to join get what is left (earlyPlace, from the app's check-in).
 */
import { fail, audit, num, needUid } from './admin-api.js';
import { liveAccessOf, LIVE_ACCESS } from '../shared/live-access.js';
import { oldSiteCopy } from '../shared/accounts.js';

const CFG = 'siteSettings/liveAccess', DOCS = 'liveAccess', MAX_PAGES = 15, MAX_READS = 20; // on Cloudflare's free plan a Worker may make 50 requests at once
const person = (u, joined) => ({ uid: u._id, displayName: u.displayName || '', username: u.username || u.usernameLower || '', avatar: u.avatar || '', followers: num(u.followerCount), joined: joined || null });
const member = u => !!u && !!(u.usernameLower || u.username) && !oldSiteCopy(u);

/** Every account, first sign-up first: [{ uid, at }]. Without access to Firebase Auth, by the date in the profile. */
async function signUps(db, svc) {
  try {
    const all = []; let next = '';
    for (let i = 0; i < MAX_PAGES; i++) {
      const d = await svc.authList(next);
      for (const u of d.users || []) all.push({ uid: u.localId, at: Number(u.createdAt) || 0 });
      next = d.nextPageToken || ''; if (!next || !d.users?.length) break;
    }
    return all.sort((a, b) => a.at - b.at || (a.uid < b.uid ? -1 : 1));
  } catch (e) {
    console.warn('[live-access] sign-up times', e.extra?.reason || e.message);
    return (await db.query({ from: 'users', orderBy: [['createdAt', 'ASCENDING']], limit: LIVE_ACCESS.maxEarly + 500 })).map(u => ({ uid: u._id, at: num(u.createdAt) }));
  }
}
/** The first members as they would be with these settings: who has a place stays, and free places go to whoever joined next. */
async function plan(db, svc, cfg, ownerUid) {
  const [docs, joined] = await Promise.all([db.query({ from: DOCS, limit: 5000 }), signUps(db, svc)]);
  const at = new Map(joined.map(j => [j.uid, j.at])), rec = new Map(docs.map(d => [d._id, d]));
  const users = new Map(), read = async uids => { for (const u of await db.list(uids.filter(x => !users.has(x)).map(x => `users/${x}`))) users.set(u._id, u); };
  const had = docs.filter(d => d.early).map(d => d._id);
  await read(docs.map(d => d._id));
  const order = (a, b) => (at.get(a) ?? Infinity) - (at.get(b) ?? Infinity) || 0;
  const early = had.filter(x => member(users.get(x))).sort(order).slice(0, cfg.early);
  const waiting = joined.map(j => j.uid).filter(x => x !== ownerUid && !rec.get(x)?.early && !rec.get(x)?.skip);
  for (let i = 0; early.length < cfg.early && i < waiting.length && i < MAX_READS * 100; i += 100) {
    const some = waiting.slice(i, i + 100); await read(some);
    for (const x of some) if (early.length < cfg.early && member(users.get(x))) early.push(x);
  }
  early.sort(order);
  const show = list => list.filter(x => users.get(x)).map(x => person(users.get(x), at.get(x)));
  return { early, had, rec, view: { list: show(early), removed: show(docs.filter(d => d.skip).map(d => d._id)), allowed: show(docs.filter(d => d.allow).map(d => d._id)) } };
}
/** Writes the list down (only while the rule is on). */
function listWrites(db, p) {
  const now = new Set(p.early), had = new Set(p.had);
  return [...p.early.filter(x => !had.has(x)).map(x => db.set(`${DOCS}/${x}`, { early: true, at: new Date() }, { merge: true })),
    ...p.had.filter(x => !now.has(x)).map(x => db.set(`${DOCS}/${x}`, { early: false }, { merge: true })),
    db.set(CFG, { earlyCount: p.early.length }, { merge: true })];
}
const answer = (cfg, p) => ({ ...cfg, earlyCount: p.early.length, ...p.view });

export async function opAccessGet({ db, svc }, ownerUid) {
  const cfg = liveAccessOf(await db.get(CFG));
  return answer(cfg, await plan(db, svc, cfg, ownerUid));
}
export async function opAccessSave({ A, db, svc, body }, ownerUid) {
  if (String(body.confirm ?? '').trim().toUpperCase() !== 'SAVE') throw fail(400, 'confirmation_required', { expected: 'SAVE' });
  const v = body.values || {}, before = liveAccessOf(await db.get(CFG));
  const number = (k, max) => { const n = Number(v[k]); if (v[k] === null || v[k] === '' || !Number.isInteger(n) || n < 0 || n > max) throw fail(400, 'bad_request', { field: k }); return n; };
  if (typeof v.enabled !== 'boolean') throw fail(400, 'bad_request', { field: 'enabled' });
  const followers = number('followers', LIVE_ACCESS.maxFollowers), early = number('early', LIVE_ACCESS.maxEarly), startAt = number('startAt', 4102444800000);
  // On without a date would lock people out the same second: a date is needed (today is one).
  if (v.enabled && !startAt) throw fail(400, 'bad_request', { field: 'startAt' });
  if (v.enabled && !followers) throw fail(400, 'bad_request', { field: 'followers' });
  const cfg = { enabled: v.enabled, followers, early, startAt }, p = await plan(db, svc, cfg, ownerUid);
  const set = db.set(CFG, { ...cfg, startAt: startAt ? new Date(startAt) : null, updatedBy: A.uid }, { merge: true, serverTime: ['updatedAt'] });
  const { earlyCount, ...was } = before;
  const list = cfg.enabled ? listWrites(db, p) : [];
  // The list first, the switch last: nobody on it is refused in between.
  await db.commit([...list, set, audit(db, A, 'settings_liveAccess', { targetType: 'settings', targetId: 'liveAccess', before: was, after: cfg })]);
  return answer(cfg, p);
}
/** One person: 'allow' | 'unallow' (always), 'skip' | 'unskip' (not one of the first members). */
export async function opAccessPerson({ A, db, svc, body }, ownerUid) {
  const what = { allow: { allow: true }, unallow: { allow: false }, skip: { early: false, skip: true }, unskip: { skip: false } }[body.what];
  if (!what) throw fail(400, 'bad_request', { field: 'what' });
  let uid = body.uid;
  if (!uid) {
    const name = String(body.username || '').trim().replace(/^@/, '').toLowerCase();
    if (!/^[a-z0-9_.]{3,24}$/.test(name)) throw fail(400, 'bad_request', { field: 'username' });
    uid = (await db.get(`usernames/${name}`))?.uid;
    if (!uid) throw fail(404, 'user_not_found');
  }
  needUid(uid);
  if (!(await db.get(`users/${uid}`))) throw fail(404, 'user_not_found');
  await db.commit([db.set(`${DOCS}/${uid}`, what, { merge: true }), audit(db, A, `live_access_${body.what}`, { targetType: 'user', targetId: uid, targetUid: uid })]);
  const cfg = liveAccessOf(await db.get(CFG)), p = await plan(db, svc, cfg, ownerUid);
  if (cfg.enabled) await db.commit(listWrites(db, p));
  return answer(cfg, p);
}
/** Somebody who joined while places are left gets one (called from the app's check-in). */
export async function earlyPlace(db, uid, u, raw) {
  const cfg = liveAccessOf(raw);
  if (!cfg.enabled || cfg.earlyCount >= cfg.early || !member(u)) return false;
  const mine = `${DOCS}/${uid}`;
  return db.tx([CFG, mine], async D => {
    const now = liveAccessOf(D(CFG)), me = D(mine);
    if (!now.enabled || now.earlyCount >= now.early || me?.early || me?.skip) return { writes: [], result: false };
    return { writes: [db.set(mine, { early: true, at: new Date() }, { merge: true }), db.set(CFG, { earlyCount: now.earlyCount + 1 }, { merge: true })], result: true };
  });
}

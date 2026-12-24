/**
 * push-api.js — notifications on phones and computers, also while LEGENDS is closed.
 *
 *   POST /legends/push/status         { idToken, endpoint? }        the key browsers subscribe with, my choices, my devices
 *   POST /legends/push/device         { idToken, sub, name, old?, app?, renew? }  this browser gets my notifications;
 *                                     renew: only if it still did (else gone: it was removed from another device)
 *   POST /legends/push/device/remove  { idToken, endpoint | id }    it doesn't any more
 *   POST /legends/push/prefs          { idToken, off?, preview?, tell? }  kinds I don't want; whether messages show
 *                                     their text; whether my followers hear when I go live
 *   POST /legends/push/test           { idToken, endpoint }         one notification to this device, now
 *   POST /legends/push/send           { idToken, to, id }           I just caused the notice notifications/{to}/items/{id}
 *   POST /legends/push/live           { idToken }                   I just went live: tells my followers, one page per call
 *
 * It is the browsers' own standard (web-push.js): the Worker encrypts each message and hands it to the
 * push service of the browser's maker. No outside notification company, no package, nothing to pay.
 *
 * What a sender's app says is never enough to make somebody's phone ring
 *   • `send` names a notice. It must come from the caller and be a few minutes old at most, and what it is
 *     about must exist: the message, the follow, the flame, the comment, the invitation, the clip.
 *   • The words are written here, from the sender's real profile and the real message or comment, never
 *     from the notice (its writer picks what stands in it).
 *   • One notice rings once. Only so many of a kind ring in a while (push-kinds.js), and only so many from
 *     one person to another. Made-up notices use up nothing of either.
 *   • Nothing goes out from a blocked or suspended account, for a kind that is switched off, to somebody
 *     who is live themselves, or for a message that was read within the first seconds.
 *   • The sender only ever hears "ok": not whether the other person has notifications on.
 * What the Worker does itself (gifts, moderator roles, notices of the LEGENDS team) goes out from there:
 * pushNotices(), and pushBroadcast() for a notification to many.
 *
 * Firestore, written and read only here (the rules name none of these, so no app can open them):
 *   serverKeys/webPush        the server's key pair, made at first use, and its signed statements
 *   pushDevices/{hash of e}   one browser: uid (whose notifications it gets), e, k, a (its address and keys),
 *                             vk (the server key it subscribed with), name, at, seen, b (it shows a number on its icon)
 *   pushPrefs/{uid}           off[] (kinds), preview, tell, rate{ kind_window: how many rang }
 *   pushLives/{host}          which live was announced last, and how far
 */
import { makeDb, filters, fail, str, num, memRate, liveOn, needUid } from './admin-api.js';
import { restrictionOf } from '../shared/admin-roles.js';
import { pushType, pushText, pushPath, pushTag, KIND_IDS, PUSH_KINDS } from '../shared/push-kinds.js';
import { isMilestone, tierFor } from '../shared/daily-flame.js';
import { pushTarget, pushKeys, newServerKey, importServerKey, signStatement, sendMessage, topicOf, toB64u } from './web-push.js';

const SITE = 'https://waveshadownexussocial.online'; // who sends, for the push services
const APP = `${SITE}/?utm_source=pwa`;               // LEGENDS as the installed app opens it (manifest.json start_url)
const KEY_DOC = 'serverKeys/webPush';
const MAX_JSON = 8 * 1024;
const MAX_DEVICES = 10;         // per Legend; a new one replaces the one unused for longest
const FRESH = 10 * 60e3;        // what a notice is about happened at most this long ago
const PAUSE = 2500;             // a message read within this time needs no notification
// A page of "X is live" (and of a notification to many): on Cloudflare's free plan a call may take 10 ms of
// computing and make 50 requests. Measured in its runtime: 0.2 ms per message, 3 ms for a full page.
const FOLLOWERS = 60;           // followers looked at per call …
const SENDS = 12;               // … and messages sent
const LIVE_START = 15 * 60e3;   // telling the followers begins at most this long after the live did
const LIVE_QUIET = 10 * 60e3;   // going live again within this time (a restart) doesn't ring again
const DOC_ID = /^[A-Za-z0-9_-]{1,160}$/;
const te = new TextEncoder();
const chunk = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const deviceId = async endpoint => toB64u(await crypto.subtle.digest('SHA-256', te.encode(endpoint)));
const devicePath = id => `pushDevices/${id}`;

/* ═══════════════ The server's key ═══════════════ */
let server = null; // this isolate's copy
async function serverKey({ db }) {
  if (server) return server;
  let doc = await db.get(KEY_DOC);
  if (!doc) {
    const made = await newServerKey();
    try { await db.commit([db.set(KEY_DOC, { ...made, statements: {} }, { mustNotExist: true, serverTime: ['createdAt'] })]); doc = made; }
    catch (e) { doc = await db.get(KEY_DOC); if (!doc) throw e; } // another request made it a moment earlier: that one counts
  }
  server = { publicKey: doc.publicKey, mark: doc.publicKey.slice(-12), key: await importServerKey(doc), statements: new Map() };
  for (const st of Object.values(doc.statements || {})) if (st?.origin && st.t) server.statements.set(st.origin, { exp: num(st.exp), t: st.t });
  return server;
}
/**
 * The signed statement for one push service, good for half a day. It is kept with the key, so every copy
 * of the Worker uses the same one: Apple asks senders not to make a new one more than once an hour.
 */
async function statement(ctx, origin) {
  const s = await serverKey(ctx), now = Math.floor(Date.now() / 1000);
  let st = s.statements.get(origin);
  if (!st || st.exp - now < 3600) {
    const exp = now + 12 * 3600, slot = `s_${new URL(origin).host.replace(/[^A-Za-z0-9]/g, '_')}`;
    st = { exp, t: signStatement(s.key, { origin, exp, sub: SITE }) }; // the promise: messages sent at the same moment share it
    s.statements.set(origin, st);
    ctx.defer(st.t.then(t => ctx.db.commit([ctx.db.set(KEY_DOC, { statements: { [slot]: { origin, exp, t } } }, { mask: [`statements.${slot}`], mustExist: true })])));
  }
  return st.t;
}

/* ═══════════════ Devices and sending ═══════════════ */
/** uid → the devices that get their notifications. */
async function devicesOf({ db, f }, uids) {
  const rows = (await Promise.all(chunk(uids, 30).map(part =>
    db.query({ from: 'pushDevices', where: part.length === 1 ? f.eq('uid', part[0]) : f.in('uid', part), limit: 300 })))).flat();
  const map = new Map();
  for (const d of rows) map.set(d.uid, [...(map.get(d.uid) || []), d]);
  return map;
}
/**
 * iPhones and iPads (from iOS 18.4) and Macs show a message in this form by themselves and open `navigate`
 * when it is tapped, also when LEGENDS isn't running: WebKit's "declarative" web push. Older ones give it
 * to sw.js like any other browser; they must show every message (`show`), or Apple turns notifications off.
 * The number for the icon only goes to apps on a Home Screen: Safari 18 on a Mac crashes on it.
 */
const forApple = ({ title, body, tag, badge, icon, ...rest }, d) => ({
  web_push: 8030, notification: { title, body, tag, navigate: `${APP}#/push?to=${encodeURIComponent(rest.path)}${rest.id ? `&n=${rest.id}` : ''}`, data: { path: rest.path } },
  ...(d.b && badge !== undefined ? { app_badge: badge } : {}), ...rest, show: 1,
});
/** Sends one notification to these devices, and forgets the ones that have turned notifications off. */
async function deliver(ctx, devices, msg, how) {
  if (!devices.length) return [];
  const s = await serverKey(ctx), topic = await topicOf(msg.tag);
  const results = await Promise.all(devices.map(async d => {
    const target = pushTarget(d.e, { local: ctx.emu });
    if (!target || d.vk !== s.mark) return { id: d._id, ok: false, gone: true, status: 0 }; // subscribed with a key the server no longer has
    const r = await sendMessage({ target, k: d.k, a: d.a, text: JSON.stringify(target.apple ? forApple(msg, d) : msg),
      statement: await statement(ctx, target.origin), publicKey: s.publicKey, ttl: how.ttl, urgency: how.urgency, topic });
    if (!r.ok && !r.gone) console.warn('[push]', target.host, r.status, r.why);
    return { id: d._id, ok: r.ok, gone: r.gone, status: r.status };
  }));
  const gone = results.filter(r => r.gone);
  if (gone.length) await ctx.db.commit(gone.map(r => ctx.db.del(devicePath(r.id)))).catch(e => console.warn('[push] forget', e.message));
  return results;
}
/** Pictures only from where LEGENDS keeps them: a phone must not load something from a stranger's server. */
const PICTURES = /^https:\/\/([a-z0-9-]+\.googleusercontent\.com|firebasestorage\.googleapis\.com|[a-z0-9-]+\.shadownexus\.social)\//;
const picture = (ctx, v) => (typeof v === 'string' && v.length <= 600 && (v.startsWith(`${ctx.origin}/`) || PICTURES.test(v)) ? v : '');
/** A display name that sounds like the team is shown with its @name, so nobody can pass for LEGENDS on a phone. */
const who = u => {
  const name = str(u?.displayName || u?.username || u?.usernameLower || 'A Legend', 60), handle = str(u?.username || u?.usernameLower, 40);
  return handle && /\b(legends|official|support|admin|moderator|team|staff)\b/i.test(name) ? `${name} (@${handle})` : name;
};
/** What the phone gets (sw.js shows it). n: see pushText(); its id: opening the notification marks that notice read. */
const message = (ctx, type, n, to, { icon = '', badge = null } = {}) => ({
  v: 1, type, ...(DOC_ID.test(n.id || '') ? { id: n.id } : {}), ...pushText(type, n), path: pushPath(type, n, to), tag: pushTag(type, n), at: Date.now(),
  ...(pushType(type)?.ring ? { ring: 1 } : {}), ...(picture(ctx, icon) ? { icon } : {}), ...(badge === null ? {} : { badge }),
});
const isOff = (prefs, kind) => Array.isArray(prefs?.off) && prefs.off.includes(kind);
/** Somebody who is live isn't disturbed: LEGENDS is open in front of them and shows them everything. */
const hosting = (room, now) => liveOn(room) && !(num(room.awayAt) > 0) && Math.abs(now - num(room.heartbeatAt)) < 120e3;
/** May one more of this kind ring? Counts it (push-kinds.js `most` and `per`). */
async function mayRing({ db }, to, kind, prefs) {
  const { most, per } = PUSH_KINDS.find(k => k.id === kind);
  if (!most) return true;
  const slot = `${kind}_${Math.floor(Date.now() / 1000 / per)}`, past = Object.keys(prefs?.rate || {}).filter(k => k.startsWith(`${kind}_`) && k !== slot);
  return await db.count1(`pushPrefs/${to}`, `rate.${slot}`, { drop: past.map(k => `rate.${k}`) }) <= most;
}
const unreadOf = ({ db, f }, to) => db.count('items', f.eq('read', false), `notifications/${to}`).catch(() => null);

/* ═══════════════ A notice one Legend caused for another ═══════════════ */
const need = v => { if (typeof v !== 'string' || !DOC_ID.test(v)) throw fail(400, 'bad_notice'); return v; };
/**
 * Notice type → what must be true. (n, from, to, now) → { paths, facts(D) }: facts returns what the text is
 * made of, or null when it didn't happen (just now, by `from`, for `to`).
 */
const CHECKS = {
  message: (n, from, to) => {
    const conv = `waveDMs/${[from, to].sort().join('_')}`, msg = `${conv}/msgs/${need(n.msgId)}`;
    return { paths: [conv, msg], facts: (D, fresh) => {
      const m = D(msg);
      return m && m.senderUid === from && m.receiverUid === to && fresh(m.createdAt) && !m.deleted && !m.read
        && { text: m.text || (m.mediaType === 'video' ? '🎬 Video' : '🖼 Photo'), count: num(D(conv)?.unread?.[to]) };
    } };
  },
  follow: (n, from, to) => ({ paths: [`follows/${from}_${to}`], facts: (D, fresh) => fresh(D(`follows/${from}_${to}`)?.createdAt) && {} }),
  flame: (n, from, to) => {
    const post = `videos/${need(n.postId)}`, flame = `flames/${from}_${n.postId}`;
    return { paths: [post, flame], facts: (D, fresh) => D(post)?.creatorId === to && fresh(D(flame)?.createdAt) && { total: num(D(post).flames) } };
  },
  daily_flame: (n, from, to, now) => {
    const post = need(n.postId), day = Math.floor(now / 864e5) * 864e5, days = [day, day - 864e5].map(d => `dailyFlames/${from}_${d}`); // just before or after midnight
    return { paths: days, facts: (D, fresh) => days.some(d => D(d)?.postId === post && D(d).creatorId === to && fresh(D(d).createdAt)) && {} };
  },
  comment: (n, from, to) => {
    const post = `videos/${need(n.postId)}`, c = `${post}/comments/${need(n.commentId)}`;
    return { paths: [post, c], facts: (D, fresh) => D(post)?.creatorId === to && D(c)?.authorId === from && fresh(D(c).createdAt) && { text: D(c).text } };
  },
  mention: (n, from, to) => {
    const post = `videos/${need(n.postId)}`, c = n.commentId ? `${post}/comments/${need(n.commentId)}` : null;
    return { paths: [post, ...(c ? [c] : [])], facts: (D, fresh) => {
      const p = D(post), by = c ? D(c) : p, me = String(D(`users/${to}`)?.usernameLower || D(`users/${to}`)?.username || '').toLowerCase();
      if (!p || !by || (c ? by.authorId : by.creatorId) !== from || !fresh(by.createdAt) || !me || !(by.mentions || []).includes(me)) return null;
      if (p.creatorId !== to && p.visibility === 'private') return null; // they couldn't open it
      return { text: c ? by.text : by.caption, ...(p.creatorId !== to && p.visibility === 'followers' ? { mustFollow: p.creatorId } : {}) };
    } };
  },
  live_invite: (n, from, to) => {
    const room = `liveRooms/${from}`, inv = `${room}/invites/${to}`;
    return { paths: [room, inv], facts: (D, fresh) => liveOn(D(room)) && D(inv)?.kind === 'invite' && D(inv).status === 'pending' && fresh(D(inv).createdAt) && { title: D(room).title, hostUid: from } };
  },
  battle_invite: (n, from, to) => {
    const b = `battles/${need(n.battleId)}`;
    return { paths: [b], facts: (D, fresh) => D(b)?.a === from && D(b).b === to && D(b).status === 'invited' && fresh(D(b).createdAt) && {} };
  },
  df_milestone: (n, from, to) => {
    const level = num(n.level), up = `dailyFlameCommunities/${to}/levelUps/${from}_${level}`;
    return { paths: [up], facts: (D, fresh) => isMilestone(level) && fresh(D(up)?.at) && { level, tier: tierFor(level).name } };
  },
  ...Object.fromEntries([['clip_request', 'pending'], ['clip_new', 'published']].map(([type, status]) => [type, (n, from, to) => {
    const v = `videos/${need(n.postId)}`;
    return { paths: [v], facts: (D, fresh) => D(v)?.kind === 'clip' && D(v).creatorId === from && D(v).clip?.hostId === to && D(v).status === status && fresh(D(v).createdAt) && {} };
  }])),
  ...Object.fromEntries([['clip_approved', 'published'], ['clip_rejected', 'rejected']].map(([type, status]) => [type, (n, from, to) => {
    const v = `videos/${need(n.postId)}`;
    return { paths: [v], facts: (D, fresh) => D(v)?.kind === 'clip' && D(v).creatorId === to && D(v).clip?.hostId === from && D(v).status === status && fresh(D(v).reviewedAt) && {} };
  }])),
};
export const CHECKED_TYPES = Object.keys(CHECKS);

/** Runs after the answer: resolves with what became of it (for the log and the tests). */
async function fromLegend(ctx, to, id) {
  const { db, uid: from } = ctx, item = `notifications/${to}/items/${id}`, prefsPath = `pushPrefs/${to}`;
  const devices = (await devicesOf(ctx, [to])).get(to) || [];
  if (!devices.length) return 'no device';
  const n = await db.get(item), how = n && Object.hasOwn(CHECKS, n.type) ? pushType(n.type) : null;
  if (!how) return 'nothing to send';
  if (n.fromUid !== from) return 'not theirs';
  if (n.pushed) return 'told already';
  if (Math.abs(ctx.now - num(n.ts)) > FRESH) return 'too old';
  let check; try { check = CHECKS[n.type](n, from, to, ctx.now); } catch { return 'bad notice'; }
  // Is the conversation open in front of them, on any of their devices? Then the message is read in a moment.
  if (n.type === 'message') await new Promise(r => setTimeout(r, ctx.pause));
  const m = await db.getMany([prefsPath, `users/${from}`, `users/${to}`, `waveBlocks/${to}_${from}`, `liveRooms/${to}`, ...check.paths]);
  const D = p => m.get(p) ?? null, prefs = D(prefsPath), now = Date.now(), fresh = t => typeof t === 'number' && Math.abs(now - t) < FRESH;
  const facts = check.facts(D, fresh);
  if (!facts) return 'not true';
  if (D(`waveBlocks/${to}_${from}`) || restrictionOf(D(`users/${from}`)).blocked || restrictionOf(D(`users/${to}`)).blocked) return 'refused';
  if (isOff(prefs, how.kind)) return 'switched off';
  if (hosting(D(`liveRooms/${to}`), now)) return 'live now';
  if (facts.mustFollow && !await db.get(`follows/${to}_${facts.mustFollow}`)) return 'can\'t open it';
  try { memRate(`push:${from}:${to}`, 'pushPair'); } catch { return 'too many from them'; }
  // One notice rings once, whoever asks and however often: only the first to count it goes on.
  if (await db.count1(item, 'pushed', { mustExist: true }) !== 1) return 'told already';
  if (!await mayRing(ctx, to, how.kind, prefs)) return 'too many';
  if (n.type === 'message' && prefs?.preview === false) facts.text = '';
  const me = D(`users/${from}`), ids = { id, fromUid: from, postId: n.postId, commentId: n.commentId };
  const sent = await deliver(ctx, devices, message(ctx, n.type, { ...ids, name: who(me), ...facts }, to, { icon: me?.avatar, badge: await unreadOf(ctx, to) }), how);
  return `sent ${sent.filter(r => r.ok).length}`;
}
async function opSend(ctx) {
  const to = needUid(ctx.body.to), id = String(ctx.body.id || '');
  if (to === ctx.uid || !DOC_ID.test(id)) throw fail(400, 'bad_request');
  ctx.defer(fromLegend(ctx, to, id).then(r => ctx.log(`${id}: ${r}`)));
  return {};
}

/* ═══════════════ Notices the Worker wrote itself ═══════════════ */
/**
 * Gifts, moderator roles, and notices of the LEGENDS team: the Worker made them, so there is nothing to
 * check. items: [{ to, type, n, by }]: n as in pushText(), `by` the profile of the Legend who did it (none:
 * the team). Call it after they are written; it never holds up the answer.
 */
export function pushNotices(env, c, H, request, items) {
  const list = items.filter(x => pushType(x.type)).slice(0, 20);
  if (!list.length || !c.defer) return;
  c.defer((async () => {
    const ctx = await context(env, c, H, request);
    for (const { to, type, n, by } of list) {
      const how = pushType(type), devices = (await devicesOf(ctx, [to])).get(to) || [];
      if (!devices.length) continue;
      const [m, badge] = await Promise.all([ctx.db.getMany([`pushPrefs/${to}`, `users/${to}`, `liveRooms/${to}`]), unreadOf(ctx, to)]);
      const prefs = m.get(`pushPrefs/${to}`);
      if (isOff(prefs, how.kind) || hosting(m.get(`liveRooms/${to}`), Date.now()) || (how.kind !== 'team' && restrictionOf(m.get(`users/${to}`)).blocked)) continue;
      if (!await mayRing(ctx, to, how.kind, prefs)) continue;
      const sent = await deliver(ctx, devices, message(ctx, type, { ...n, ...(by ? { name: who(by) } : {}) }, to, { icon: by?.avatar, badge }), how);
      ctx.log(`${type}: sent ${sent.filter(r => r.ok).length}`);
    }
  })());
}

/* ═══════════════ Many at once, a page per call ═══════════════ */
/** As many from the front of `people` as this call may still send to: [how many people, their devices]. */
function fit(people, wants) {
  const send = [];
  for (let i = 0; i < people.length; i++) {
    const d = wants(people[i]);
    if (send.length && send.length + d.length > SENDS) return [i, send];
    send.push(...d);
  }
  return [people.length, send];
}
/**
 * "X is live", to everyone who follows X. A Worker may only do so much per request, so the host's app
 * calls again until `done`. Where it is, is kept here and moves on before anything is sent: a reload, a
 * second tab or a lost answer never rings a phone twice. Every follower also gets it in their list in
 * LEGENDS (one entry per host, renewed with each live).
 */
async function opLive(ctx) {
  const { db, f, uid, now } = ctx, state = `pushLives/${uid}`;
  const m = await db.getMany([`liveRooms/${uid}`, `users/${uid}`, state, `pushPrefs/${uid}`]);
  const room = m.get(`liveRooms/${uid}`), me = m.get(`users/${uid}`), was = m.get(state);
  if (!liveOn(room) || !num(room?.startedAt)) throw fail(409, 'not_live');
  if (restrictionOf(me).blocked) throw fail(403, 'account_restricted');
  if (m.get(`pushPrefs/${uid}`)?.tell === false) return { done: true }; // the host doesn't want it
  const live = room.startedAt, same = was?.live === live;
  if (same && was.done) return { done: true };
  if (!same && now - live > LIVE_START) return { done: true };
  if (!same && was && now - num(was.at) < LIVE_QUIET) {
    await db.commit([db.set(state, { live, at: was.at, after: null, done: true })]);
    return { done: true };
  }
  const after = same ? was.after || null : null;
  const page = await db.query({ from: 'follows', where: f.eq('followee', uid), orderBy: [['__name__', 'ASCENDING']], limit: FOLLOWERS, ...(after ? { startAfter: [{ ref: `follows/${after}` }] } : {}) });
  const people = page.map(e => String(e.follower || ''));
  const [devices, mine, theirs] = !people.length ? [new Map(), [], []] : await Promise.all([
    devicesOf(ctx, [...new Set(people.filter(Boolean))]),
    db.query({ from: 'waveBlocks', where: f.eq('blockerId', uid), limit: 1000 }), db.query({ from: 'waveBlocks', where: f.eq('blockedId', uid), limit: 1000 })]);
  const prefs = devices.size ? await db.getMany([...devices.keys()].map(u => `pushPrefs/${u}`)) : new Map();
  const apart = new Set([...mine.map(b => b.blockedId), ...theirs.map(b => b.blockerId), uid, '']);
  const [n, send] = fit(people, u => (apart.has(u) || isOff(prefs.get(`pushPrefs/${u}`), 'live') ? [] : devices.get(u) || []));
  const done = n === people.length && page.length < FOLLOWERS;
  const mineNow = await db.tx([state], D => {
    const s = D(state), moved = [s, was].map(x => (x ? [x.live, x.at, x.after || null, !!x.done].join() : '')); // since it was read above
    return moved[0] !== moved[1] ? { writes: [], result: false } : { writes: [db.set(state, { live, at: same ? num(was.at) : now, after: n ? page[n - 1]._id : after, done })], result: true };
  });
  if (!mineNow) return { done: false }; // another tab of the same host took this page: the next call goes on after it
  const title = str(room.title, 100), name = str(me?.displayName || room.hostName || 'A Legend', 60);
  const inLists = people.slice(0, n).filter(u => !apart.has(u) && /^[A-Za-z0-9_-]{1,128}$/.test(u));
  await db.commit(inLists.map(u => db.set(`notifications/${u}/items/live_${uid}`, {
    type: 'live', fromUid: uid, fromName: name, fromAvatar: str(me?.avatar, 1000), fromUsername: str(me?.username || me?.usernameLower, 40), hostUid: uid, title, read: false,
  }, { serverTime: ['ts'] })));
  const sent = await deliver(ctx, send, message(ctx, 'live', { id: `live_${uid}`, fromUid: uid, name: who(me || { displayName: name }), title }, '', { icon: me?.avatar }), pushType('live'));
  ctx.log(`live: ${inLists.length} told, sent ${sent.filter(r => r.ok).length}`);
  return { done };
}
/**
 * A notification from the Admin Control Center (adminBroadcasts/{id}, written by notify/send) to the
 * phones of everyone it went to. One page per call, like opLive: the admin's app calls until `done`.
 */
export async function pushBroadcast(env, c, H, request, id, { everyone }) {
  const ctx = await context(env, c, H, request), { db } = ctx, path = `adminBroadcasts/${id}`;
  const b = await db.get(path);
  if (!b) throw fail(404, 'not_found');
  if (b.audience === 'all' && !everyone) throw fail(403, 'forbidden', { perm: 'notify.announce' });
  const at = b.push?.at ?? (b.audience === 'all' ? '' : 0);
  if (b.push?.done) return { done: true };
  if (ctx.now - num(b.createdAt) > 3600e3) return { done: true };
  let send, next, done;
  if (b.audience === 'all') { // everyone: device by device
    const rows = await db.query({ from: 'pushDevices', orderBy: [['__name__', 'ASCENDING']], limit: SENDS, ...(at ? { startAfter: [{ ref: devicePath(at) }] } : {}) });
    const prefs = rows.length ? await db.getMany(rows.map(d => `pushPrefs/${d.uid}`)) : new Map();
    send = rows.filter(d => !isOff(prefs.get(`pushPrefs/${d.uid}`), 'team')); next = rows.at(-1)?._id || at; done = rows.length < SENDS;
  } else {
    const people = (b.targets || []).slice(at, at + 30);
    const devices = people.length ? await devicesOf(ctx, people) : new Map();
    const prefs = devices.size ? await db.getMany([...devices.keys()].map(u => `pushPrefs/${u}`)) : new Map();
    const [n, list] = fit(people, u => (isOff(prefs.get(`pushPrefs/${u}`), 'team') ? [] : devices.get(u) || []));
    send = list; next = at + n; done = next >= (b.targets || []).length;
  }
  const ok = await db.tx([path], D => (D(path) && (D(path).push?.at ?? (b.audience === 'all' ? '' : 0)) === at && !D(path).push?.done
    ? { writes: [db.set(path, { push: { at: next, done } }, { merge: true, mustExist: true })], result: true } : { writes: [], result: false }));
  if (!ok) return { done: false };
  const sent = await deliver(ctx, send, message(ctx, 'admin', { id: `adm_${id}`, title: b.title, text: b.body, link: b.link }, ''), pushType('admin'));
  ctx.log(`broadcast: sent ${sent.filter(r => r.ok).length}`);
  return { done };
}

/* ═══════════════ My devices and choices ═══════════════ */
const choices = prefs => ({ off: (prefs?.off || []).filter(k => KIND_IDS.includes(k)), preview: prefs?.preview !== false, tell: prefs?.tell !== false });
async function opStatus(ctx) {
  const { db, uid, body } = ctx, here = body.endpoint ? await deviceId(String(body.endpoint)) : null;
  const [s, prefs, devices] = await Promise.all([serverKey(ctx), db.get(`pushPrefs/${uid}`), devicesOf(ctx, [uid])]);
  const list = (devices.get(uid) || []).sort((a, b) => num(b.seen) - num(a.seen));
  return { key: s.publicKey, ...choices(prefs), devices: list.map(d => ({ id: d._id, name: d.name, at: num(d.at), seen: num(d.seen), here: d._id === here })) };
}
async function opDevice(ctx) {
  const { db, uid, now, body } = ctx, sub = body.sub || {};
  const target = pushTarget(sub.endpoint, { local: ctx.emu });
  if (!target) throw fail(400, 'bad_endpoint');
  const keys = await pushKeys(sub.keys?.p256dh, sub.keys?.auth);
  if (!keys) throw fail(400, 'bad_keys');
  const s = await serverKey(ctx), id = await deviceId(sub.endpoint), old = body.old ? await deviceId(String(body.old)) : null;
  const mine = (await devicesOf(ctx, [uid])).get(uid) || [], known = mine.find(d => d._id === id);
  if (body.renew === true && !known) return { gone: true, key: s.publicKey };
  // One browser, one Legend: signing in as somebody else here takes it over (its address is the document's name).
  const others = mine.filter(d => d._id !== id && d._id !== old).sort((a, b) => num(b.seen) - num(a.seen));
  await db.commit([
    db.set(devicePath(id), { uid, e: sub.endpoint, ...keys, vk: s.mark, name: str(body.name, 40) || 'This device', at: num(known?.at) || now, seen: now, ...(body.app === true ? { b: true } : {}) }),
    ...[...mine.filter(d => d._id === old && d._id !== id), ...others.slice(MAX_DEVICES - 1)].map(d => db.del(devicePath(d._id))),
  ]);
  return { id, key: s.publicKey, ...choices(await db.get(`pushPrefs/${uid}`)) };
}
async function opRemove(ctx) {
  const { db, uid, body } = ctx, id = body.endpoint ? await deviceId(String(body.endpoint)) : String(body.id || '');
  if (!/^[A-Za-z0-9_-]{43}$/.test(id)) throw fail(400, 'bad_request');
  const d = await db.get(devicePath(id));
  if (d && d.uid === uid) await db.commit([db.del(devicePath(id))]);
  return {};
}
async function opPrefs(ctx) {
  const { db, uid, body } = ctx, patch = {};
  if (body.off !== undefined) {
    if (!Array.isArray(body.off) || body.off.length > PUSH_KINDS.length || !body.off.every(k => KIND_IDS.includes(k))) throw fail(400, 'bad_request', { field: 'off' });
    patch.off = [...new Set(body.off)];
  }
  for (const k of ['preview', 'tell']) if (body[k] !== undefined) { if (typeof body[k] !== 'boolean') throw fail(400, 'bad_request', { field: k }); patch[k] = body[k]; }
  if (!Object.keys(patch).length) throw fail(400, 'bad_request');
  await db.commit([db.set(`pushPrefs/${uid}`, patch, { merge: true })]);
  return choices(await db.get(`pushPrefs/${uid}`));
}
async function opTest(ctx) {
  const d = await ctx.db.get(devicePath(await deviceId(String(ctx.body.endpoint || ''))));
  if (!d || d.uid !== ctx.uid) return { result: 'gone' };
  const msg = { v: 1, type: 'test', title: 'Notifications are on', body: 'LEGENDS tells you here about messages, lives and more.', path: '/settings', tag: 'test', at: Date.now(), ring: 1, show: 1 };
  const [r] = await deliver(ctx, [d], msg, { ttl: 60, urgency: 'high' });
  return { result: r.ok ? 'sent' : r.gone ? 'gone' : 'failed', status: r.status };
}

/* ═══════════════ Router ═══════════════ */
/** What every part above works with. */
async function context(env, c, H, request, more = {}) {
  const db = makeDb(env, c, H, await H.serviceToken(env)), emu = H.isEmu(env);
  return {
    db, f: filters(H), emu, now: Date.now(), origin: new URL(request.url).origin, defer: c.defer,
    pause: emu && env.PUSH_PAUSE_MS ? Number(env.PUSH_PAUSE_MS) : PAUSE, log: emu ? s => console.log('[push]', s) : () => {}, ...more,
  };
}
const OPS = {
  status: [opStatus, 'read'], device: [opDevice, 'pushSet'], 'device/remove': [opRemove, 'pushSet'], prefs: [opPrefs, 'pushSet'], test: [opTest, 'pushTest'],
  send: [opSend, 'push'], live: [opLive, 'pushLive'],
};
export async function handlePush(request, env, c, H) {
  const op = new URL(request.url).pathname.slice('/legends/push/'.length);
  if (!Object.hasOwn(OPS, op)) return H.json(c, 404, { error: 'not_found' });
  try {
    const text = await request.text();
    if (text.length > MAX_JSON) throw fail(413, 'too_large');
    let body;
    try { body = JSON.parse(text || '{}'); } catch { throw fail(400, 'invalid_json'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail(400, 'invalid_json');
    const claims = await H.verify(env, c, body.idToken);
    if (!claims) throw fail(401, 'unauthenticated');
    const [fn, limit] = OPS[op];
    memRate(`push:${claims.sub}`, limit);
    let ctx;
    try { ctx = await context(env, c, H, request, { uid: claims.sub, body }); } catch { throw fail(500, 'not_configured'); }
    return H.json(c, 200, { ok: true, ...(await fn(ctx)) });
  } catch (e) {
    if (e.code && e.status) return H.json(c, e.status, { error: e.code, ...e.extra });
    console.error('[legends/push]', op, e.message, e.detail || '');
    return H.json(c, 500, { error: 'server_error' });
  }
}

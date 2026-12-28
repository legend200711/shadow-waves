/**
 * live-mod-api.js — the moderators of a LEGENDS live, server side. Mounted by legends-api.js:
 *
 *   POST /legends/live/mod/<op>   { idToken, host, live, id, ...args }
 *
 *   host only:  team/add, team/update, team/remove, team/emergency, team/channel, reverse
 *   moderators: delete, warn, mute, unmute, remove, allow, clear, links, pin, unpin, approve, decline,
 *               unseat, viewers, report, say, alert     (the host can do these too)
 *               team/remove on themselves (stepping down)
 *   shutdown:   ends the host's live; only the (at most two) moderators the host trusted with it
 *
 * `live` is the broadcast the app is showing (its start time, ms): an action never lands in another one.
 * `id` is chosen by the app for one tap and becomes the history entry's id: a repeated request does
 * nothing twice.
 *
 * Security model
 *   • Every call needs a Firebase ID token. The caller's moderator record, the live and the person
 *     acted on are read in the same Firestore transaction that writes the change, so a permission the
 *     host just took away is already gone, and two moderators acting at once can't undo each other.
 *   • Only the host (the uid the live belongs to) changes the team. Nobody acts on the host, only the
 *     host decides about a moderator, and only the host lifts a mute or block the host gave.
 *   • The emergency shutdown is not one of the ordinary permissions: it is `emergency` on the
 *     moderator's record, set only by the host, for two people at most. It ends the live and nothing
 *     else: no account, message, coin or setting of the host is read or changed here.
 *   • Each change and its history entry are one commit.
 *   • No action here touches a battle, a guest's seat or the live's state unless that is the action:
 *     someone on stage can't be removed as a viewer, and taking a guest out of a running battle needs
 *     `battleOk`.
 *
 * Firestore (the app writes none of it; who reads what is in firestore-wave.rules)
 *   liveRooms/{host}                     mods{uid: role}, mutes{uid: until}, mutedUids[], removed{uid: {at, block}}, pinned
 *   liveTeams/{host}                     { uids[], emergency[≤2], channel }                     the host
 *   liveTeams/{host}/mods/{uid}          role, perms{}, emergency, saved | live, channel        the host and that moderator
 *   liveTeams/{host}/mods/{uid}/chat     private messages with the host                         that moderator
 *   liveTeams/{host}/inbox               the same private messages, all moderators              the host
 *   liveTeams/{host}/log                 the history                                            the host
 *   liveTeams/{host}/log/{id}/kept/chat  what a clean-up removed, to put it back                nobody
 *   liveTeams/{host}/lives/{live}/chat           the team chat and what the team did            the host and the moderators
 *   liveTeams/{host}/lives/{live}/viewers/{uid}  warnings, mutes, removals                      the host, moderators with the watch list
 *   liveTeams/{host}/lives/{live}/alerts/{uid}   the same person causing problems again         the host, moderators with the watch list
 *   liveTeams/{host}/lives/{live}/notices/{uid}  what that viewer is told (never who did it)    that viewer
 */
import { makeDb, services, fail, str, num, autoId, memRate, liveOn, needUid, notice } from './admin-api.js';
import { restrictionOf } from '../shared/admin-roles.js';
import { STAGE, cloudAllowed, stageMax } from '../shared/live-video.js';
import {
  permsOf, grantedPerms, MOD_ROLES, MAX_EMERGENCY, MAX_MODS, WARNINGS, MUTE_MINUTES, muteLabel, REST_OF_LIVE,
  REPEAT_AT, JUST_HANDLED_MS, MAX_REASON, MAX_TEAM_TEXT, liveKeyOf, modActive, mutedUntil, isBlocked, hasLink,
} from '../shared/live-mod.js';

const MAX_JSON = 16 * 1024;
const ACTION_ID = /^[A-Za-z0-9_-]{8,40}$/;
const DOC_ID = /^[A-Za-z0-9_-]{1,160}$/;
/** A map entry's field path: uids can start with a digit, so the key is always quoted. */
const at = (field, uid) => `${field}.\`${uid}\``;
const reasonOf = body => str(body.reason, MAX_REASON);
const nameOf = u => str(u?.displayName || u?.username || u?.usernameLower || 'A Legend', 60);
const handleOf = u => str(u?.username || u?.usernameLower || '', 40);
const picOf = v => { const s = String(v || ''); return s.length <= 1000 ? s : ''; };

const roomPath = host => `liveRooms/${host}`;
const teamPath = host => `liveTeams/${host}`;
const modPath = (host, uid) => `liveTeams/${host}/mods/${uid}`;
const logPath = (host, id) => `liveTeams/${host}/log/${id}`;
const msgPath = (host, id) => `liveRooms/${host}/liveMessages/${id}`;
const askPath = (host, uid) => `liveRooms/${host}/invites/${uid}`;
const livePath = (host, live, rest) => `liveTeams/${host}/lives/${live}/${rest}`;

/* ═══════════════ Who is asking, and may they? ═══════════════ */
/** D reads a document of the transaction. Throws the refusal, or returns the caller and the live. */
function check(D, uid, body, { perm = null, hostOnly = false, emergency = false, needsLive = true }) {
  const host = body.host, isHost = uid === host;
  if (hostOnly && !isHost) throw fail(403, 'host_only');
  const u = D(`users/${uid}`);
  if (restrictionOf(u).blocked) throw fail(403, 'account_restricted');
  const room = D(roomPath(host));
  const live = liveOn(room) && room.engine === 'livekit' ? liveKeyOf(room) : null;
  if (needsLive && (!live || live !== body.live)) throw fail(409, 'not_live');
  const rec = isHost ? null : D(modPath(host, uid));
  if (!isHost && (!modActive(rec, live) || D(`waveBlocks/${host}_${uid}`))) throw fail(403, 'not_a_moderator');
  if (emergency && rec?.emergency !== true) throw fail(403, 'emergency_only');
  if (perm && !isHost && rec.perms?.[perm] !== true) throw fail(403, 'forbidden', { perm });
  return { host, uid, isHost, rec, room, live, me: { uid, name: nameOf(u), username: handleOf(u), role: isHost ? 'host' : rec.role }, avatar: picOf(u?.avatar) };
}
/**
 * One action: the checks, then fn(ctx) → { writes, result }, all in one transaction.
 * spec.pre(ctx) runs first (after the same checks) when the action needs to know more documents.
 * spec.message: a chat message, which has no history entry; its own document stops a repeat.
 */
async function act({ db, uid, body }, spec, fn) {
  const host = needUid(body.host);
  if (!ACTION_ID.test(String(body.id || ''))) throw fail(400, 'bad_request', { field: 'id' });
  const id = String(body.id), log = logPath(host, id), again = { ok: true, duplicate: true };
  const base = [roomPath(host), `users/${uid}`, log, ...(uid === host ? [] : [modPath(host, uid), `waveBlocks/${host}_${uid}`])];
  /** The same tap, sent again because its answer got lost: it is done already. */
  const isDone = entry => { if (entry && entry.by?.uid !== uid) throw fail(409, 'conflict'); return !!entry; };
  for (let attempt = 0; ; attempt++) {
    db.notices.length = 0;
    try {
      let pre = null;
      if (spec.pre) {
        const m = await db.getMany(base);
        if (isDone(m.get(log))) return again;
        pre = await spec.pre({ ...check(p => m.get(p) ?? null, uid, body, spec), db });
      }
      const paths = new Set([...base, ...(spec.paths || []), ...(pre?.paths || [])]);
      return await db.tx([...paths], async read => {
        // A document nobody asked for reads as missing, and "missing" often means "allowed": never do that silently.
        const D = p => { if (!paths.has(p)) throw new Error(`not in the transaction: ${p}`); return read(p); };
        if (isDone(D(log))) return { writes: [], result: again };
        const ctx = { ...check(D, uid, body, spec), D, db, pre, id, now: Date.now(), again: body.again === true };
        const out = await fn(ctx);
        return { writes: out.writes.flat().filter(Boolean), result: { ok: true, ...(out.result || {}) } };
      });
    } catch (e) {
      const twice = e.extra?.detail === 'ALREADY_EXISTS';
      if (twice && spec.message) return again;
      if ((e.retry || twice) && attempt < 3) continue; // something changed since `pre`: look again
      if (e.code === 'busy' && attempt < 3) { await new Promise(r => setTimeout(r, 60 + Math.random() * 240)); continue; } // many at the same moment
      throw e;
    }
  }
}
const changedMeanwhile = () => Object.assign(fail(409, 'conflict'), { retry: true });

/* ═══════════════ The person acted on ═══════════════ */
const statePath = (host, live, t) => livePath(host, live, `viewers/${t}`);
const personPaths = (body, t) => {
  if (!Number.isSafeInteger(body.live) || body.live <= 0) throw fail(409, 'not_live');
  return [`users/${t}`, modPath(body.host, t), statePath(body.host, body.live, t)];
};
/** Who they are and what already happened to them in this live. The host and the moderators can't be targets. */
function target(ctx, t) {
  const { D, host, live, uid } = ctx;
  if (t === host) throw fail(403, 'target_is_host');
  if (t === uid) throw fail(400, 'cannot_target_yourself');
  if (modActive(D(modPath(host, t)), live)) throw fail(403, 'target_is_moderator');
  const u = D(`users/${t}`);
  if (!u) throw fail(404, 'user_not_found');
  const s = D(statePath(host, live, t));
  return {
    who: { uid: t, name: nameOf(u), username: handleOf(u) }, avatar: picOf(u.avatar),
    st: { warnings: num(s?.warnings), problems: num(s?.problems), deleted: num(s?.deleted), mute: s?.mute || null, block: s?.block || null, last: s?.last || null },
  };
}
/** Another moderator dealt with this person a moment ago: ask before doing more. */
function notJustHandled(ctx, T) {
  const l = T.st.last;
  if (l && l.by?.uid !== ctx.uid && ctx.now - num(l.at) < JUST_HANDLED_MS && !ctx.again) {
    throw fail(409, 'just_handled', { action: l.action, by: str(l.by?.name, 60), detail: l.detail || null });
  }
}
/** Their record for the watch list. problem: ±1 towards "again and again". action null leaves the latest one as it is. */
function saveState(ctx, T, action, patch = {}, { problem = 0, reason = '', detail = null } = {}) {
  const problems = Math.max(0, T.st.problems + problem);
  const st = { ...T.st, ...patch, problems, ...(action ? { last: { action, by: { uid: ctx.uid, name: ctx.me.name }, at: ctx.now, reason, detail } } : {}) };
  const alert = livePath(ctx.host, ctx.live, `alerts/${T.who.uid}`);
  return [
    ctx.db.set(statePath(ctx.host, ctx.live, T.who.uid), { ...T.who, avatar: T.avatar, ...st, atMs: ctx.now }),
    // The third problem from one person in a live, and every one after it, alerts the host and the moderators.
    problem > 0 && problems >= REPEAT_AT && ctx.db.set(alert, { who: T.who, avatar: T.avatar, problems, warnings: st.warnings, last: action, by: st.last.by, reason, atMs: ctx.now }),
    problem < 0 && problems < REPEAT_AT && T.st.problems >= REPEAT_AT && ctx.db.del(alert),
  ];
}
/** What the person sees on their own screen. It never says which moderator it was. */
const tell = (ctx, T, kind, more = {}) => ctx.db.set(livePath(ctx.host, ctx.live, `notices/${T.who.uid}`), { id: ctx.id, kind, reason: '', level: 0, until: 0, ...more, atMs: ctx.now });

/* ═══════════════ History, team chat ═══════════════ */
const history = (ctx, action, { who = null, reason = '', detail = {}, reversible = false } = {}) => ctx.db.set(logPath(ctx.host, ctx.id), {
  action, live: ctx.live, by: ctx.me, target: who, reason, detail, reversible, reversed: null, atMs: ctx.now,
}, { mustNotExist: true, serverTime: ['at'] });
/** An earlier entry was taken back: by the host's Undo, or by lifting the mute or block it stands for. */
const markReversed = (ctx, id) => ctx.db.set(logPath(ctx.host, id), { reversed: { by: ctx.me, atMs: ctx.now } }, { merge: true, mustExist: true });
/** A line in the private team chat. kind: event | emergency | text */
const teamLine = (ctx, kind, text, more = {}, id = autoId()) => ctx.live && ctx.db.set(livePath(ctx.host, ctx.live, `chat/${id}`), {
  kind, text: str(text, 700), from: { ...ctx.me, avatar: ctx.avatar }, who: null, ...more, atMs: ctx.now,
}, { mustNotExist: true });
const because = reason => (reason ? ` (${reason})` : '');
/** One write to the room: fields to set, and map entries to set or remove. */
const roomWrite = (ctx, data, mask) => ctx.db.set(roomPath(ctx.host), data, { mask, mustExist: true });
/** A line everybody in the live sees. It names the live's host as the sender, never the moderator. */
const publicLine = (ctx, text) => ctx.db.set(msgPath(ctx.host, autoId()), { type: 'system', userId: ctx.host, text }, { serverTime: ['createdAt'] });
/** A message that is gone, or whose author is, can't stay pinned. */
const unpinIf = (ctx, gone) => ctx.room.pinned && gone(ctx.room.pinned) && roomWrite(ctx, { pinned: null }, ['pinned']);

/* ═══════════════ The team ═══════════════ */
const needRole = v => { if (!Object.hasOwn(MOD_ROLES, String(v))) throw fail(400, 'bad_request', { field: 'role' }); return v; };
/** The host's moderator records, to be read again inside the transaction. */
async function teamNow({ db, host }) {
  const doc = await db.get(teamPath(host));
  const ids = (await db.query({ from: 'mods', parent: teamPath(host), limit: 200 })).map(m => m._id);
  return { ids, gone: (doc?.uids || []).filter(u => !ids.includes(u)), paths: [teamPath(host), ...ids.map(u => modPath(host, u))] };
}
/** → the records that count now, and what is left of earlier lives' temporary moderators. */
function teamIn(ctx) {
  const { D, host, live, pre } = ctx;
  // Someone joined the team between that list and this transaction: list them again.
  if ((D(teamPath(host))?.uids || []).some(u => !pre.ids.includes(u) && !pre.gone.includes(u))) throw changedMeanwhile();
  const recs = pre.ids.map(u => D(modPath(host, u))).filter(Boolean);
  return { active: recs.filter(m => modActive(m, live)), old: recs.filter(m => !modActive(m, live)) };
}
const saveTeam = (ctx, active, more = {}) => ctx.db.set(teamPath(ctx.host), {
  uids: active.map(m => m._id), emergency: active.filter(m => m.emergency === true).map(m => m._id), atMs: ctx.now, ...more,
}, { merge: true });
const whoIs = rec => ({ uid: rec._id, name: str(rec.name, 60), username: str(rec.username, 40) });

async function opTeamAdd(c) {
  const { body } = c, t = needUid(body.uid), host = needUid(body.host);
  const role = needRole(body.role ?? 'mod'), perms = permsOf(body.perms), saved = body.saved === true;
  return act(c, {
    hostOnly: true, needsLive: !saved, pre: teamNow,
    paths: [`users/${t}`, modPath(host, t), `waveBlocks/${host}_${t}`, `waveBlocks/${t}_${host}`],
  }, ctx => {
    const { D, db, live, room } = ctx, u = D(`users/${t}`);
    if (t === host) throw fail(403, 'target_is_host');
    if (!u) throw fail(404, 'user_not_found');
    if (restrictionOf(u).blocked) throw fail(409, 'target_restricted');
    if (D(`waveBlocks/${host}_${t}`) || D(`waveBlocks/${t}_${host}`)) throw fail(409, 'account_blocked');
    if (live && isBlocked(room, t)) throw fail(409, 'target_blocked');
    const { active, old } = teamIn(ctx);
    if (active.some(m => m._id === t)) throw fail(409, 'already_moderator');
    if (active.length >= MAX_MODS) throw fail(409, 'team_full', { max: MAX_MODS });
    const who = { uid: t, name: nameOf(u), username: handleOf(u) };
    db.notices.push({ to: t, type: 'live_mod', by: { displayName: ctx.me.name, username: ctx.me.username, avatar: ctx.avatar }, n: { fromUid: host, hostUid: host, lead: role === 'lead', saved } });
    const data = { mods: { [t]: role } }, mask = [at('mods', t)];
    if (live && mutedUntil(room, t, ctx.now)) { // trusted now, so not muted any more
      data.mutedUids = (room.mutedUids || []).filter(x => x !== t); mask.push('mutedUids', at('mutes', t));
    }
    return { writes: [
      old.filter(m => m._id !== t).map(m => db.del(modPath(host, m._id))),
      db.set(modPath(host, t), { ...who, avatar: picOf(u.avatar), role, perms, emergency: false, saved, live: saved ? null : live, channel: D(teamPath(host))?.channel !== false, addedAt: ctx.now }),
      saveTeam(ctx, [...active, { _id: t }]),
      live && roomWrite(ctx, data, mask),
      history(ctx, 'mod_add', { who, detail: { role, saved, gave: grantedPerms(perms).map(p => p.key) } }),
      teamLine(ctx, 'event', `${who.name} joined the team as ${MOD_ROLES[role].label.toLowerCase()}.`, { who }),
      db.set(`notifications/${t}/items/${autoId()}`, { type: 'live_mod', fromUid: host, fromName: ctx.me.name, fromAvatar: ctx.avatar, read: false, hostUid: host, lead: role === 'lead', saved }, { serverTime: ['ts'] }),
    ] };
  });
}
async function opTeamUpdate(c) {
  const { body } = c, t = needUid(body.uid), path = modPath(needUid(body.host), t);
  return act(c, { hostOnly: true, needsLive: false, paths: [path] }, ctx => {
    const { live } = ctx, rec = ctx.D(path);
    if (!modActive(rec, live)) throw fail(409, 'not_a_moderator_now');
    const role = body.role === undefined ? rec.role : needRole(body.role), before = permsOf(rec.perms);
    const perms = body.perms === undefined ? before : permsOf(body.perms), wasSaved = rec.saved === true;
    const saved = body.saved === undefined ? wasSaved : body.saved === true;
    if (!saved && !live) throw fail(409, 'not_live'); // "for this live only" needs a live
    const gave = Object.keys(perms).filter(k => perms[k] && !before[k]), took = Object.keys(perms).filter(k => !perms[k] && before[k]);
    if (role === rec.role && saved === wasSaved && !gave.length && !took.length) return { writes: [], result: { unchanged: true } };
    return { writes: [
      ctx.db.set(path, { role, perms, saved, live: saved ? null : live }, { merge: true, mustExist: true }),
      live && roomWrite(ctx, { mods: { [t]: role } }, [at('mods', t)]),
      history(ctx, 'mod_update', { who: whoIs(rec), detail: { gave, took, ...(role === rec.role ? {} : { role }), ...(saved === wasSaved ? {} : { saved }) } }),
    ] };
  });
}
/** The host removes a moderator, or a moderator steps down. Their record is gone: so is every permission. */
async function opTeamRemove(c) {
  const t = needUid(c.body.uid), path = modPath(needUid(c.body.host), t), self = t === c.uid;
  return act(c, { hostOnly: !self, needsLive: false, paths: [path], pre: teamNow }, ctx => {
    const rec = ctx.D(path);
    if (!rec) throw fail(409, 'not_a_moderator_now');
    const who = whoIs(rec);
    return { writes: [
      ctx.db.del(path),
      saveTeam(ctx, teamIn(ctx).active.filter(m => m._id !== t)),
      ctx.room && roomWrite(ctx, {}, [at('mods', t)]),
      history(ctx, self ? 'mod_leave' : 'mod_remove', { who }),
      teamLine(ctx, 'event', self ? `${who.name} stepped down as a moderator.` : `${who.name} is no longer a moderator.`, { who }),
    ] };
  });
}
/** Trust a moderator with ending the live, or take it back. Two at most, counted in this transaction. */
async function opTeamEmergency(c) {
  const t = needUid(c.body.uid), on = c.body.on === true, path = modPath(needUid(c.body.host), t);
  return act(c, { hostOnly: true, needsLive: false, paths: [path], pre: teamNow }, ctx => {
    const rec = ctx.D(path), { active } = teamIn(ctx);
    if (!modActive(rec, ctx.live)) throw fail(409, 'not_a_moderator_now');
    if ((rec.emergency === true) === on) return { writes: [], result: { unchanged: true } };
    if (on && active.filter(m => m.emergency === true).length >= MAX_EMERGENCY) throw fail(409, 'emergency_full', { max: MAX_EMERGENCY });
    return { writes: [
      ctx.db.set(path, { emergency: on }, { merge: true, mustExist: true }),
      saveTeam(ctx, active.map(m => (m._id === t ? { ...m, emergency: on } : m))),
      history(ctx, on ? 'emergency_on' : 'emergency_off', { who: whoIs(rec) }),
    ] };
  });
}
/** The team chat is optional: the host switches it on or off for the moderators. */
async function opTeamChannel(c) {
  const on = c.body.on === true;
  return act(c, { hostOnly: true, needsLive: false, pre: teamNow }, ctx => {
    const { active } = teamIn(ctx);
    if ((ctx.D(teamPath(ctx.host))?.channel !== false) === on) return { writes: [], result: { channel: on, unchanged: true } };
    return { writes: [
      saveTeam(ctx, active, { channel: on }),
      active.map(m => ctx.db.set(modPath(ctx.host, m._id), { channel: on }, { merge: true, mustExist: true })),
      history(ctx, on ? 'channel_on' : 'channel_off'),
    ], result: { channel: on } };
  });
}

/* ═══════════════ Viewers: warn, mute, remove ═══════════════ */
/** An action on one person: their documents are part of the transaction. */
function onPerson(c, spec, fn) {
  const { body } = c, t = needUid(body.uid); needUid(body.host);
  return act(c, { ...spec, paths: [...personPaths(body, t), ...(spec.more?.(body.host, t) || [])] }, ctx => fn(ctx, target(ctx, t), t));
}
const opWarn = c => onPerson(c, { perm: 'warn' }, (ctx, T) => {
  notJustHandled(ctx, T);
  if (T.st.warnings >= WARNINGS.length) throw fail(409, 'final_given', { warnings: T.st.warnings });
  const level = T.st.warnings + 1, reason = reasonOf(c.body);
  return { writes: [
    saveState(ctx, T, 'warn', { warnings: level }, { problem: 1, reason, detail: { level } }),
    tell(ctx, T, 'warn', { level, reason }),
    history(ctx, 'warn', { who: T.who, reason, detail: { level }, reversible: true }),
    teamLine(ctx, 'event', `${ctx.me.name} gave ${T.who.name} a ${WARNINGS[level - 1].toLowerCase()}${because(reason)}.`, { who: T.who }),
  ], result: { level } };
});
const opMute = c => onPerson(c, { perm: 'mute' }, (ctx, T, t) => {
  const { minutes } = c.body;
  if (!MUTE_MINUTES.includes(minutes)) throw fail(400, 'bad_request', { field: 'minutes' });
  notJustHandled(ctx, T);
  const until = minutes ? ctx.now + minutes * 60000 : REST_OF_LIVE, already = mutedUntil(ctx.room, t, ctx.now);
  // A shorter mute never replaces a longer one by accident: lift the mute first.
  if (already >= until) throw fail(409, 'already_muted', { until: already });
  const reason = reasonOf(c.body), detail = { minutes, until };
  return { writes: [
    saveState(ctx, T, 'mute', { mute: { log: ctx.id, until, host: ctx.isHost } }, { problem: 1, reason, detail }),
    tell(ctx, T, 'mute', { until, reason }),
    // mutedUids is how a mute for the whole live has always been stored; a timed one carries its end.
    minutes ? roomWrite(ctx, { mutes: { [t]: until } }, [at('mutes', t)])
      : roomWrite(ctx, { mutedUids: [...new Set([...(ctx.room.mutedUids || []), t])] }, ['mutedUids', at('mutes', t)]),
    history(ctx, 'mute', { who: T.who, reason, detail, reversible: true }),
    teamLine(ctx, 'event', `${ctx.me.name} muted ${T.who.name}: ${muteLabel(minutes).toLowerCase()}${because(reason)}.`, { who: T.who }),
  ], result: { until } };
});
const unmuteWrite = (ctx, t) => roomWrite(ctx, { mutedUids: (ctx.room.mutedUids || []).filter(x => x !== t) }, ['mutedUids', at('mutes', t)]);
const opUnmute = c => onPerson(c, { perm: 'mute' }, (ctx, T, t) => {
  if (!mutedUntil(ctx.room, t, ctx.now)) throw fail(409, 'not_muted');
  // A mute without a record was given by the host: before moderators existed, the host's app wrote it directly.
  if (!ctx.isHost && T.st.mute?.host !== false) throw fail(403, 'set_by_host');
  return { writes: [
    saveState(ctx, T, 'unmute', { mute: null }), tell(ctx, T, 'unmute'), unmuteWrite(ctx, t),
    T.st.mute && markReversed(ctx, T.st.mute.log),
    history(ctx, 'unmute', { who: T.who }),
    teamLine(ctx, 'event', `${ctx.me.name} unmuted ${T.who.name}.`, { who: T.who }),
  ] };
});
/** Out of the live; with block they can't come back to this one. Someone on stage is a guest, not a viewer. */
const opRemove = c => onPerson(c, { perm: c.body.block === true ? 'block' : 'remove', more: (host, t) => [askPath(host, t)] }, (ctx, T, t) => {
  const block = c.body.block === true, reason = reasonOf(c.body);
  if (ctx.room.seats?.[t]) throw fail(409, 'on_stage');
  if (isBlocked(ctx.room, t)) throw fail(409, 'already_blocked');
  notJustHandled(ctx, T);
  return { writes: [
    saveState(ctx, T, block ? 'block' : 'remove', block ? { block: { log: ctx.id, host: ctx.isHost } } : {}, { problem: 1, reason }),
    tell(ctx, T, block ? 'block' : 'remove', { reason }),
    roomWrite(ctx, { removed: { [t]: { at: ctx.now, block } } }, [at('removed', t)]),
    unpinIf(ctx, p => p.uid === t),
    ctx.D(askPath(ctx.host, t)) && ctx.db.del(askPath(ctx.host, t)), // their request to join the stage
    history(ctx, block ? 'block' : 'remove', { who: T.who, reason, reversible: block }),
    teamLine(ctx, 'event', `${ctx.me.name} removed ${T.who.name} from the live${block ? ' and blocked them' : ''}${because(reason)}.`, { who: T.who }),
  ] };
});
const allowWrite = (ctx, t) => roomWrite(ctx, {}, [at('removed', t)]);
const opAllow = c => onPerson(c, { perm: 'block' }, (ctx, T, t) => {
  if (!isBlocked(ctx.room, t)) throw fail(409, 'not_blocked');
  if (!ctx.isHost && T.st.block?.host !== false) throw fail(403, 'set_by_host');
  return { writes: [
    saveState(ctx, T, 'allow', { block: null }), tell(ctx, T, 'allow'), allowWrite(ctx, t),
    T.st.block && markReversed(ctx, T.st.block.log),
    history(ctx, 'allow', { who: T.who }),
    teamLine(ctx, 'event', `${ctx.me.name} let ${T.who.name} back in.`, { who: T.who }),
  ] };
});

/* ═══════════════ Chat messages ═══════════════ */
const needMsg = v => { if (!DOC_ID.test(String(v || ''))) throw fail(400, 'bad_request', { field: 'message' }); return String(v); };
const isChat = m => m.type === 'chat' && !!m.userId;
/** A removed message as it was, to put it back: the same author, text and place in the chat. */
const keep = (m, id) => ({ id, uid: m.userId, name: str(m.name, 80), avatar: picOf(m.avatar), text: str(m.text, 300), at: num(m.createdAt), ...(m.dfLevel ? { dfLevel: m.dfLevel } : {}) });
const putBack = (ctx, k) => ctx.db.set(msgPath(ctx.host, k.id), {
  type: 'chat', userId: k.uid, name: k.name, avatar: k.avatar, text: k.text, createdAt: new Date(k.at || ctx.now), ...(k.dfLevel ? { dfLevel: k.dfLevel } : {}),
}, { mustNotExist: true });

async function opDelete(c) {
  const { body } = c, host = needUid(body.host), mid = needMsg(body.message);
  return act(c, { perm: 'deleteMessages', paths: [msgPath(host, mid)], pre: async ({ db }) => {
    const author = (await db.get(msgPath(host, mid)))?.userId || null;
    return { author, paths: author ? personPaths(body, author) : [] };
  } }, ctx => {
    const m = ctx.D(msgPath(host, mid));
    if (!m) throw fail(409, 'message_gone');
    if (!isChat(m)) throw fail(400, 'not_a_message');
    const a = m.userId;
    if (a !== ctx.pre.author) throw changedMeanwhile();
    const isMod = modActive(ctx.D(modPath(host, a)), ctx.live), own = a === ctx.uid;
    // Moderators don't remove what the host or another moderator wrote.
    if (!ctx.isHost && !own && (a === host || isMod)) throw fail(403, a === host ? 'target_is_host' : 'target_is_moderator');
    const u = ctx.D(`users/${a}`), T = u && a !== host && !own && !isMod ? target(ctx, a) : null;
    return { writes: [
      ctx.db.del(msgPath(host, mid)), unpinIf(ctx, p => p.id === mid),
      T && saveState(ctx, T, null, { deleted: T.st.deleted + 1 }),
      history(ctx, 'delete', { who: { uid: a, name: u ? nameOf(u) : str(m.name, 60), username: handleOf(u) }, reason: reasonOf(body), reversible: true, detail: { message: keep(m, mid) } }),
    ] };
  });
}
/** Everything one person wrote in this live, or every message with a link: up to the latest 300 messages. */
function sweep(c, { action, pick, paths = [], subject = () => null }) {
  return act(c, { perm: 'cleanup', paths, pre: async ({ db, host, uid, live, isHost }) => {
    const [chat, mods] = await Promise.all([
      db.query({ from: 'liveMessages', parent: roomPath(host), orderBy: [['createdAt', 'DESCENDING']], limit: 300 }),
      isHost ? [] : db.query({ from: 'mods', parent: teamPath(host), limit: 200 }),
    ]);
    const theirs = new Set(isHost ? [] : [host, ...mods.filter(m => modActive(m, live)).map(m => m._id)].filter(u => u !== uid));
    // The chat outlives a broadcast: messages of earlier lives are left alone.
    return { gone: chat.filter(m => isChat(m) && num(m.createdAt) >= live - 5000 && pick(m) && !theirs.has(m.userId)) };
  } }, ctx => {
    const { gone } = ctx.pre, T = subject(ctx), reason = reasonOf(c.body), count = gone.length;
    if (!count) return { writes: [], result: { count: 0 } };
    const ids = new Set(gone.map(m => m._id)), n = `${count} message${count === 1 ? '' : 's'}`;
    return { writes: [
      gone.map(m => ctx.db.del(msgPath(ctx.host, m._id))), unpinIf(ctx, p => ids.has(p.id)),
      T && saveState(ctx, T, null, { deleted: T.st.deleted + count }),
      ctx.db.set(`${logPath(ctx.host, ctx.id)}/kept/chat`, { messages: gone.map(m => keep(m, m._id)) }),
      history(ctx, action, { who: T?.who || null, reason, reversible: true, detail: { count, texts: gone.slice(0, 10).map(m => `${str(m.name, 40)}: ${str(m.text, 160)}`) } }),
      teamLine(ctx, 'event', T ? `${ctx.me.name} removed ${n} from ${T.who.name}${because(reason)}.` : `${ctx.me.name} removed ${n} with links.`, T ? { who: T.who } : {}),
    ], result: { count } };
  });
}
const opClear = c => {
  const t = needUid(c.body.uid); needUid(c.body.host);
  return sweep(c, { action: 'clear', pick: m => m.userId === t, paths: personPaths(c.body, t), subject: ctx => target(ctx, t) });
};
const opLinks = c => sweep(c, { action: 'links', pick: m => hasLink(m.text) });

async function opPin(c) {
  const host = needUid(c.body.host), mid = needMsg(c.body.message);
  return act(c, { perm: 'pin', paths: [msgPath(host, mid)] }, ctx => {
    const m = ctx.D(msgPath(host, mid));
    if (!m) throw fail(409, 'message_gone');
    if (!isChat(m)) throw fail(400, 'not_a_message');
    if (ctx.room.pinned?.id === mid) return { writes: [], result: { unchanged: true } };
    const pinned = { id: mid, uid: m.userId, name: str(m.name, 80), text: str(m.text, 300), at: ctx.now };
    return { writes: [
      roomWrite(ctx, { pinned }, ['pinned']),
      history(ctx, 'pin', { who: { uid: m.userId, name: pinned.name, username: '' }, detail: { message: { id: mid, text: pinned.text } }, reversible: true }),
    ] };
  });
}
const opUnpin = c => act(c, { perm: 'pin' }, ctx => {
  const p = ctx.room.pinned;
  if (!p) throw fail(409, 'not_pinned');
  return { writes: [
    roomWrite(ctx, { pinned: null }, ['pinned']),
    history(ctx, 'unpin', { who: { uid: str(p.uid, 128), name: str(p.name, 80), username: '' }, detail: { message: { id: str(p.id, 160), text: str(p.text, 300) } } }),
  ] };
});

/* ═══════════════ Guests ═══════════════ */
const askOf = (host, t) => [askPath(host, t)];
const openRequest = (ctx, t) => { const r = ctx.D(askPath(ctx.host, t)); if (!r || r.kind !== 'request' || r.status !== 'pending') throw fail(409, 'request_gone'); };
/** Seat someone who asked to join, exactly as the host's own Accept does (services/live.js seatGuest). */
const VIDEO_CFG = 'siteSettings/liveVideo';
const opApprove = c => onPerson(c, { perm: 'approve', more: (host, t) => [...askOf(host, t), VIDEO_CFG] }, (ctx, T, t) => {
  openRequest(ctx, t);
  if (isBlocked(ctx.room, t)) throw fail(409, 'target_blocked');
  if (ctx.room.battleId && ctx.room.battleKind === 'hosts') throw fail(409, 'hosts_battle'); // only the hosts are on screen
  const seats = Object.entries(ctx.room.seats || {}).filter(([, s]) => Number.isInteger(s?.slot));
  if (seats.some(([u]) => u === t)) throw fail(409, 'on_stage');
  const guests = (cloudAllowed(ctx.D(VIDEO_CFG), ctx.host, ctx.room.startedAt) ? stageMax(ctx.room) : STAGE) - 1;
  if (seats.length >= guests) throw fail(409, 'stage_full');
  const slot = Array.from({ length: guests }, (_, i) => i + 1).find(i => !seats.some(([, s]) => s.slot === i));
  return { writes: [
    roomWrite(ctx, { seats: { [t]: { name: T.who.name, avatar: T.avatar, slot, joinedAt: ctx.now, forceMuted: false, forceCamOff: false } } }, [at('seats', t)]),
    ctx.db.del(askPath(ctx.host, t)),
    publicLine(ctx, `${T.who.name} joined the stage`),
    history(ctx, 'approve', { who: T.who }),
    teamLine(ctx, 'event', `${ctx.me.name} let ${T.who.name} on stage.`, { who: T.who }),
  ], result: { slot } };
});
const opDecline = c => onPerson(c, { perm: 'approve', more: askOf }, (ctx, T, t) => {
  openRequest(ctx, t);
  return { writes: [
    ctx.db.set(askPath(ctx.host, t), { status: 'declined' }, { merge: true, mustExist: true, serverTime: ['respondedAt'] }),
    history(ctx, 'decline', { who: T.who }),
    teamLine(ctx, 'event', `${ctx.me.name} declined ${T.who.name}'s request to join the stage.`, { who: T.who }),
  ] };
});
/** Take a guest off the stage. Out of a running battle only when the moderator said so knowingly. */
const opUnseat = c => {
  const { body } = c, t = needUid(body.uid); needUid(body.host);
  return act(c, { perm: 'unseat', paths: personPaths(body, t), pre: async ({ room }) => {
    const battleId = DOC_ID.test(room.battleId || '') ? room.battleId : null;
    return { battleId, paths: battleId ? [`battles/${battleId}`] : [] };
  } }, ctx => {
    const { battleId } = ctx.pre;
    if ((ctx.room.battleId || null) !== battleId) throw changedMeanwhile();
    const T = target(ctx, t), reason = reasonOf(body), b = battleId ? ctx.D(`battles/${battleId}`) : null;
    if (!ctx.room.seats?.[t]) throw fail(409, 'not_on_stage');
    const fighting = b?.kind === 'stage' && b.status === 'active' && (b.participants || []).includes(t) && !(b.removed || []).includes(t);
    if (fighting && body.battleOk !== true) throw fail(409, 'in_battle');
    return { writes: [
      saveState(ctx, T, 'unseat', {}, { problem: 1, reason }),
      tell(ctx, T, 'unseat', { reason }),
      roomWrite(ctx, {}, [at('seats', t)]),
      publicLine(ctx, `${T.who.name} was removed from the stage`),
      history(ctx, 'unseat', { who: T.who, reason, detail: fighting ? { battle: battleId } : {} }),
      teamLine(ctx, 'event', `${ctx.me.name} took ${T.who.name} off the stage${because(reason)}.`, { who: T.who }),
    ] };
  });
};
/** Who is watching (the live's presence list), for moderators the host lets see it. */
async function opViewers({ db, svc, uid, body }) {
  const host = needUid(body.host);
  const m = await db.getMany([roomPath(host), `users/${uid}`, modPath(host, uid), `waveBlocks/${host}_${uid}`]);
  const { room } = check(p => m.get(p) ?? null, uid, body, { perm: 'viewers' });
  const list = Object.entries((await svc.rtdb(`livePresence/${host}`)) || {}).filter(([u, v]) => v && typeof v === 'object' && !isBlocked(room, u));
  return { ok: true, total: list.length, viewers: list.slice(0, 300).map(([u, v]) => ({ uid: u, name: str(v.name || 'Legend', 60), avatar: picOf(v.avatar) })) };
}

/* ═══════════════ The private channel ═══════════════ */
const needText = v => { const t = str(v, MAX_TEAM_TEXT); if (!t) throw fail(400, 'text_required'); return t; };
/** A message only the host and one moderator see: once in the host's inbox, once in that moderator's thread. */
function privateLine(ctx, mod, kind, text, who = null) {
  const doc = { kind, text, live: ctx.live, mod: { uid: mod.uid, name: mod.name }, from: { ...ctx.me, avatar: ctx.avatar }, who, atMs: ctx.now };
  return [`${teamPath(ctx.host)}/inbox/${ctx.id}`, `${modPath(ctx.host, mod.uid)}/chat/${ctx.id}`].map(p => ctx.db.set(p, doc, { mustNotExist: true }));
}
/** to: 'team', the host's uid (from a moderator allowed to report) or a moderator's uid (from the host). */
const opSay = c => {
  const { body } = c, host = needUid(body.host), to = body.to ?? 'team', text = needText(body.text);
  const other = to === 'team' || to === host ? null : needUid(to);
  return act(c, { message: true, perm: to === host ? 'report' : null, paths: other ? [modPath(host, other)] : [] }, ctx => {
    if (to === 'team') {
      if (!ctx.isHost && ctx.rec.channel === false) throw fail(403, 'channel_off');
      return { writes: [teamLine(ctx, 'text', text, {}, ctx.id)] };
    }
    if (to === host) {
      if (ctx.isHost) throw fail(400, 'cannot_target_yourself');
      return { writes: privateLine(ctx, ctx.me, 'text', text) };
    }
    if (!ctx.isHost) throw fail(403, 'host_only');
    const rec = ctx.D(modPath(host, other));
    if (!modActive(rec, ctx.live)) throw fail(409, 'not_a_moderator_now');
    return { writes: privateLine(ctx, whoIs(rec), 'text', text) };
  });
};
/** A problem, told to the host alone; it can be about someone in the live. */
const opReport = c => {
  const text = needText(c.body.text), t = c.body.uid ? needUid(c.body.uid) : null;
  return act(c, { message: true, perm: 'report', paths: t ? [`users/${t}`] : [] }, ctx => {
    if (ctx.isHost) throw fail(400, 'cannot_target_yourself');
    const u = t ? ctx.D(`users/${t}`) : null;
    return { writes: privateLine(ctx, ctx.me, 'report', text, u ? { uid: t, name: nameOf(u), username: handleOf(u) } : null) };
  });
};
/** An emergency message: the host and every moderator see it at once, also with the team chat switched off. */
const opAlert = c => { const text = needText(c.body.text); return act(c, { message: true }, ctx => ({ writes: [teamLine(ctx, 'emergency', text, {}, ctx.id)] })); };

/* ═══════════════ Taking something back (host) ═══════════════ */
const messagesBack = (ctx, T, log, kept) => (kept?.messages?.length ? kept.messages.map(k => putBack(ctx, k)) : null);
/** run → its writes, or null when there is nothing left to take back (the mute ran out, they are back in, …). */
const REVERSE = {
  warn: { label: 'warning', run: (ctx, T) => [saveState(ctx, T, 'warn_back', { warnings: Math.max(0, T.st.warnings - 1) }, { problem: -1 }), tell(ctx, T, 'warn_back')] },
  mute: { label: 'mute', run: (ctx, T, log) => (T.st.mute?.log === log._id && mutedUntil(ctx.room, T.who.uid, ctx.now)
    ? [saveState(ctx, T, 'unmute', { mute: null }, { problem: -1 }), tell(ctx, T, 'unmute'), unmuteWrite(ctx, T.who.uid)] : null) },
  block: { label: 'block', run: (ctx, T, log) => (T.st.block?.log === log._id && isBlocked(ctx.room, T.who.uid)
    ? [saveState(ctx, T, 'allow', { block: null }, { problem: -1 }), tell(ctx, T, 'allow'), allowWrite(ctx, T.who.uid)] : null) },
  delete: { label: 'deleted message', person: false, run: (ctx, T, log) => (log.detail?.message?.id ? [putBack(ctx, log.detail.message)] : null) },
  clear: { label: 'removed messages', person: false, kept: true, run: messagesBack },
  links: { label: 'removed links', person: false, kept: true, run: messagesBack },
  pin: { label: 'pinned message', person: false, run: (ctx, T, log) => (ctx.room.pinned && ctx.room.pinned.id === log.detail?.message?.id ? [roomWrite(ctx, { pinned: null }, ['pinned'])] : null) },
};
async function opReverse(c) {
  const { body } = c, host = needUid(body.host), logId = String(body.log || '');
  if (!ACTION_ID.test(logId)) throw fail(400, 'bad_request', { field: 'log' });
  const path = logPath(host, logId);
  return act(c, { hostOnly: true, paths: [path], pre: async ({ db }) => {
    const l = await db.get(path), how = REVERSE[l?.action];
    return { paths: !how ? [] : how.kept ? [`${path}/kept/chat`] : how.person === false ? [] : personPaths(body, needUid(l.target?.uid)) };
  } }, ctx => {
    const log = ctx.D(path), how = REVERSE[log?.action];
    if (!log) throw fail(404, 'not_found');
    if (log.reversed) throw fail(409, 'already_reversed');
    if (!log.reversible || !how) throw fail(409, 'not_reversible');
    if (log.live !== ctx.live) throw fail(409, 'other_live'); // it ended with that live
    const writes = how.run(ctx, how.person === false ? null : target(ctx, log.target.uid), log, how.kept ? ctx.D(`${path}/kept/chat`) : null);
    if (!writes) throw fail(409, 'already_over');
    return { writes: [
      ...writes.flat(), markReversed(ctx, logId), how.kept && ctx.db.del(`${path}/kept/chat`),
      history(ctx, 'reverse', { who: log.target || null, detail: { log: logId, action: log.action, by: log.by?.name || '' } }),
      teamLine(ctx, 'event', `${ctx.me.name} took back ${log.target?.name ? `${log.target.name}'s` : 'the'} ${how.label}.`, { who: log.target || null }),
    ] };
  });
}

/* ═══════════════ Emergency shutdown ═══════════════ */
/**
 * One of the (at most two) trusted moderators ends the host's live. The room ends exactly as when the
 * host ends it (services/live.js endRoom), so every phone disconnects, the host's phone finishes the
 * recording, and a linked live simply goes on by itself. A battle that is still running or not started
 * stops without a winner; finished battles, gifts, coins and statistics are separate documents that
 * nothing here touches. The host can go live again whenever they want.
 */
async function opShutdown(c) {
  const reason = reasonOf(c.body);
  if (c.body.confirm !== true) throw fail(400, 'confirmation_required');
  if (reason.length < 3) throw fail(400, 'reason_required');
  const battlesOf = room => [room.battleId, room.battleLobby].filter(b => DOC_ID.test(b || ''));
  return act(c, { emergency: true, pre: async ({ room, host }) => ({ battles: battlesOf(room), paths: [teamPath(host), `users/${host}`, ...battlesOf(room).map(b => `battles/${b}`)] }) }, ctx => {
    const { D, db, host, room, me, pre } = ctx;
    if (!D(teamPath(host))?.emergency?.includes(ctx.uid)) throw fail(403, 'emergency_only');
    if (battlesOf(room).join() !== pre.battles.join()) throw changedMeanwhile();
    const stop = pre.battles.map(b => D(`battles/${b}`)).filter(b => b && (b.status === 'active' || b.status === 'invited'));
    const owner = D(`users/${host}`), who = { uid: host, name: nameOf(owner), username: handleOf(owner) };
    return { writes: [
      db.set(roomPath(host), {
        status: 'ended', isLive: false, seats: {}, battleId: null, battleKind: null, battleLobby: null, link: null, recording: null, pinned: null,
        endedBy: 'moderator', endedLog: ctx.id,
      }, { merge: true, mustExist: true, serverTime: ['endedAt'] }),
      db.set(`users/${host}`, { isLive: false }, { merge: true, mustExist: true }),
      stop.map(b => db.set(`battles/${b._id}`, { status: 'cancelled', cancelledBy: 'moderator' }, { merge: true, mustExist: true, serverTime: ['endedAt'] })),
      publicLine(ctx, 'The moderation team ended this live.'),
      history(ctx, 'shutdown', { who, reason, detail: {
        title: str(room.title, 80), guests: Object.keys(room.seats || {}).length, viewers: num(room.viewers),
        battles: stop.length, recording: !!room.recording, startedAt: ctx.live,
      } }),
      teamLine(ctx, 'emergency', `${me.name} ended the live: ${reason}`),
      notice(db, host, { title: `Your moderator ${me.name}${me.username ? ` (@${me.username})` : ''} ended your live`, body: `Reason: ${reason}. You can go live again.`, kind: 'admin_action', extra: { hostUid: host, log: ctx.id } }),
    ], result: { ended: true } };
  });
}

/* ═══════════════ Router ═══════════════ */
const OPS = {
  'team/add': opTeamAdd, 'team/update': opTeamUpdate, 'team/remove': opTeamRemove, 'team/emergency': opTeamEmergency, 'team/channel': opTeamChannel,
  delete: opDelete, warn: opWarn, mute: opMute, unmute: opUnmute, remove: opRemove, allow: opAllow, clear: opClear, links: opLinks, pin: opPin, unpin: opUnpin,
  approve: opApprove, decline: opDecline, unseat: opUnseat, viewers: opViewers, report: opReport, say: opSay, alert: opAlert,
  reverse: opReverse, shutdown: opShutdown,
};
export const LIVE_MOD_OPS = Object.keys(OPS);
/**
 * What counts against which allowance. The emergency shutdown, the emergency alert and the host's team
 * changes have their own, so a busy minute of deleting messages never stands in the way of ending the
 * live, calling for help, or taking a permission back.
 */
const allowanceOf = op => (op === 'viewers' ? ['mod', 'read'] : op === 'shutdown' || op === 'alert' ? [`mod-${op}`, 'write'] : op.startsWith('team/') ? ['mod-team', 'write'] : ['mod', 'write']);

export async function handleLiveMod(request, env, c, H) {
  const op = new URL(request.url).pathname.slice('/legends/live/mod/'.length);
  if (!Object.hasOwn(OPS, op)) return H.json(c, 404, { error: 'not_found' });
  try {
    const text = await request.text();
    if (text.length > MAX_JSON) throw fail(413, 'too_large');
    let body;
    try { body = JSON.parse(text || '{}'); } catch { throw fail(400, 'invalid_json'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail(400, 'invalid_json');
    const claims = await H.verify(env, c, body.idToken);
    if (!claims) throw fail(401, 'unauthenticated');
    const [counter, limit] = allowanceOf(op);
    memRate(`${counter}:${claims.sub}`, limit);
    let bearer;
    try { bearer = await H.serviceToken(env); } catch { throw fail(500, 'not_configured'); }
    const db = makeDb(env, c, H, bearer), out = await OPS[op]({ db, svc: services(env, c, H), uid: claims.sub, body });
    H.pushNotices(env, c, H, request, db.notices); // to the phone of a new moderator, or of a host whose live was ended
    return H.json(c, 200, out);
  } catch (e) {
    if (e.code && e.status) return H.json(c, e.status, { error: e.code, ...e.extra });
    console.error('[legends/live/mod]', op, e.message, e.detail || '');
    return H.json(c, 500, { error: 'server_error' });
  }
}

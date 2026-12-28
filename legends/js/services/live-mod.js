/**
 * live-mod.js — the moderators of a live, as the app sees them.
 *
 * Every change goes through the Worker (legends/worker/live-mod-api.js). It checks who is asking and
 * what the host allowed them, at the moment it happens: what this app shows or hides is only
 * convenience, never the security check. The team's private data is read straight from Firestore;
 * firestore-wave.rules decides who may (its collections are listed in the Worker module).
 */
import { auth, db } from '../core/firebase.js';
import { doc, collection, query, where, orderBy, limit, onSnapshot, getDoc, getDocs } from '../core/fb.js';
import { WORKER_URL } from '../core/config.js';
import { clock } from '../core/format.js';
import { MOD_ROLES, MOD_PERMS, WARNINGS, REST_OF_LIVE, muteLabel, liveKeyOf } from '../../shared/live-mod.js';

/* ═══════════════ Asking the server ═══════════════ */
const TEXT = {
  network: 'No connection to LEGENDS. Check your internet and try again.',
  unavailable: 'The moderation server can\'t be reached right now. Try again in a moment.',
  unauthenticated: 'Your sign-in has expired. Sign in again.',
  host_only: 'Only the host can do this.',
  account_restricted: 'Your account is restricted, so you can\'t moderate.',
  not_a_moderator: 'You aren\'t a moderator of this live any more.',
  emergency_only: 'The host hasn\'t given you the emergency shutdown.',
  target_is_host: 'Nobody can do this to the host.',
  target_is_moderator: 'They\'re a moderator. Only the host decides about moderators.',
  set_by_host: 'The host did this, so only the host can take it back.',
  channel_off: 'The host turned the team chat off.',
  user_not_found: 'That account doesn\'t exist any more.',
  not_live: 'This live is over.',
  conflict: 'Something changed at the same moment. Try again.',
  final_given: 'They already got the final warning. You can mute or remove them.',
  not_muted: 'They aren\'t muted any more.',
  on_stage: 'They\'re on stage. Take them off the stage first.',
  already_blocked: 'They\'re already blocked from this live.',
  not_blocked: 'They aren\'t blocked any more.',
  message_gone: 'That message is already gone.',
  not_pinned: 'No message is pinned any more.',
  request_gone: 'That request was already answered or cancelled.',
  target_blocked: 'They\'re blocked from this live. Let them back in first.',
  stage_full: 'Every position on stage is filled.',
  hosts_battle: 'Guests can come up after the hosts\' battle.',
  not_on_stage: 'They already left the stage.',
  already_moderator: 'They\'re already a moderator.',
  account_blocked: 'One of you blocked the other, so they can\'t be your moderator.',
  target_restricted: 'Their account is restricted right now, so they can\'t moderate.',
  not_a_moderator_now: 'They aren\'t a moderator any more.',
  emergency_full: 'Two moderators already have it. Take it back from one of them first.',
  already_reversed: 'This was already taken back.',
  not_reversible: 'This can\'t be taken back.',
  other_live: 'That was in an earlier live, so there is nothing left to take back.',
  already_over: 'There is nothing left to take back: it ended already.',
  cannot_target_yourself: 'You can\'t do this to yourself.',
  not_a_message: 'Only chat messages can be chosen.',
  text_required: 'Write a message first.',
  reason_required: 'Give a reason (at least a few words).',
  confirmation_required: 'Confirm it first.',
  busy: 'Many things are happening at once. Try again.',
  rtdb_unavailable: 'The list of viewers can\'t be loaded right now.',
};
const PERM_LABEL = Object.fromEntries(MOD_PERMS.map(p => [p.key, p.label]));
/** When a mute ends, in words: "until 9:05 PM", "for the rest of the live". */
export const untilText = until => (until >= REST_OF_LIVE ? 'for the rest of the live' : `until ${clock(until)}`);
/** What another moderator just did to someone: "muted them for 5 minutes". */
function justDid({ action, detail }) {
  if (action === 'warn') return `gave them the ${(WARNINGS[(detail?.level || 1) - 1] || 'first warning').toLowerCase()}`;
  if (action === 'mute') return detail?.minutes ? `muted them for ${muteLabel(detail.minutes)}` : 'muted them for the rest of the live';
  return { remove: 'removed them from the live', block: 'blocked them from this live', unseat: 'took them off the stage', unmute: 'unmuted them', allow: 'let them back in', warn_back: 'took back a warning' }[action] || 'did something about this person';
}
export function modErrorText(e) {
  const x = e?.extra || {};
  switch (e?.code) {
    case 'forbidden': return `The host hasn't allowed you to do this${PERM_LABEL[x.perm] ? ` (${PERM_LABEL[x.perm].toLowerCase()})` : ''}.`;
    case 'already_muted': return `They're already muted ${untilText(x.until || 0)}. To change it, unmute them first.`;
    case 'just_handled': return `${x.by || 'Another moderator'} just ${justDid(x)}.`;
    case 'team_full': return `You can have up to ${x.max || 20} moderators.`;
    case 'rate_limited': return `Too many actions in a short time. Try again in ${x.retryAfter || 60} seconds.`;
    case 'in_battle': return 'They\'re competing in the battle right now. Taking them off the stage takes them out of it, without a result.';
    default: return TEXT[e?.code] || TEXT.unavailable;
  }
}
const problem = (code, extra = {}) => { const e = Object.assign(new Error(code), { code, extra }); e.userMessage = modErrorText(e); return e; };
/** The Worker didn't answer, or it is an older one without moderators: nothing was decided. */
export const unreachable = e => ['network', 'unavailable', 'not_found', 'not_configured', 'server_error'].includes(e?.code);

const tapId = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID() : `t${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`);
const pause = ms => new Promise(r => setTimeout(r, ms));
/**
 * One action. Each tap gets its own id, which becomes the id of its history entry: when an answer gets
 * lost on a weak connection the same request is sent again, and the server does nothing twice.
 * → the Worker's answer plus that id. Throws { code, extra, userMessage }.
 */
export async function modCall(op, host, room, args = {}) {
  const user = auth.currentUser;
  if (!user) throw problem('unauthenticated');
  const id = tapId();
  let fresh = false;
  for (let attempt = 0; ; attempt++) {
    const again = attempt < 2;
    let res = null;
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 15000);
    try {
      res = await fetch(`${WORKER_URL}/legends/live/mod/${op}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: stop.signal,
        body: JSON.stringify({ idToken: await user.getIdToken(fresh), host, live: liveKeyOf(room) || undefined, id, ...args }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) return { ...data, id };
      if (res.status === 401 && !fresh) { fresh = true; continue; } // once more with a newly issued sign-in
      if (again && (data.error === 'busy' || (res.status >= 502 && data.error !== 'rtdb_unavailable'))) { await pause(400); continue; }
      const { error, ...extra } = data;
      throw problem(error || 'unavailable', extra);
    } catch (e) {
      if (e.code && e.extra) throw e;
      if (!again) throw problem('network');
      await pause(700 * (attempt + 1));
    } finally { clearTimeout(timer); }
  }
}

/* ═══════════════ The team's data (Firestore) ═══════════════ */
const team = (host, ...rest) => ['liveTeams', host, ...rest];
const inLive = (host, live, ...rest) => team(host, 'lives', String(live), ...rest);
/* Firestore ends a listener it refuses, for good. This one is started again, soon at first and then once
 * a minute: rules published a few minutes ago, or a permission given back, count without opening the live
 * again. refused(error) runs at every refusal. */
const AGAIN_MS = [4000, 8000, 15000, 30000, 60000];
function follow(ref, give, refused) {
  let off = null, timer = 0, tries = 0;
  const start = () => {
    off = onSnapshot(ref, s => { tries = 0; give(s); }, e => {
      timer = setTimeout(start, AGAIN_MS[Math.min(tries++, AGAIN_MS.length - 1)]);
      refused(e);
    });
  };
  start();
  return () => { clearTimeout(timer); off(); };
}
/** Newest first. cb(list, null), or cb([], error) when the rules don't let this person read it (any more). */
function latest(path, max, cb) {
  return follow(query(collection(db, ...path), orderBy('atMs', 'desc'), limit(max)),
    s => cb(s.docs.map(d => ({ id: d.id, ...d.data() })), null), e => cb([], e));
}
const one = (path, cb) => follow(doc(db, ...path), s => cb(s.exists() ? { id: s.id, ...s.data() } : null, null), e => cb(null, e));

/** Host: the team's settings ({ channel }), every moderator record, the history, the private inbox. */
export const watchTeam = (host, cb) => one(team(host), cb);
export const watchMods = (host, cb) => follow(query(collection(db, ...team(host, 'mods')), limit(100)),
  s => cb(s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0)), null), e => cb([], e));
export const watchLog = (host, cb, max = 50) => latest(team(host, 'log'), max, cb);
export const watchInbox = (host, cb) => latest(team(host, 'inbox'), 80, cb);
/** A moderator: their own record (null: not a moderator) and their private messages with the host. */
export const watchMyRecord = (host, uid, cb) => one(team(host, 'mods', uid), cb);
export const watchThread = (host, uid, cb) => latest(team(host, 'mods', uid, 'chat'), 60, cb);
/** The host and the moderators: the team chat of this live. */
export const watchTeamChat = (host, live, cb) => latest(inLive(host, live, 'chat'), 80, cb);
/** The host and moderators with the watch list: who was warned, muted or removed, and repeated problems. */
export const watchWatchList = (host, live, cb) => latest(inLive(host, live, 'viewers'), 100, cb);
export const watchPerson = (host, live, uid, cb) => one(inLive(host, live, 'viewers', uid), cb);
export const watchAlerts = (host, live, cb) => latest(inLive(host, live, 'alerts'), 20, cb);
/** A viewer: what the moderators told them. */
export const watchNotice = (host, live, uid, cb) => one(inLive(host, live, 'notices', uid), cb);
/** Host: one history entry (who ended my live, and why). */
export const logEntry = async (host, id) => { const s = await getDoc(doc(db, ...team(host, 'log', id))); return s.exists() ? { id: s.id, ...s.data() } : null; };

const savedOnes = async host => (await getDocs(query(collection(db, ...team(host, 'mods')), where('saved', '==', true), limit(100)))).docs.map(d => ({ id: d.id, ...d.data() }));
/** The host's saved moderators as the live's badges, { uid: 'mod' | 'lead' }. Never holds up going live. */
export async function savedBadges(host, ms = 2500) {
  try {
    const list = await Promise.race([savedOnes(host), pause(ms).then(() => null)]);
    return Object.fromEntries((list || []).map(m => [m.id, m.role === 'lead' ? 'lead' : 'mod']));
  } catch { return {}; } // the live starts without badges; the host's screen adds them (ui/live-mod.js)
}

/* ═══════════════ The history in words ═══════════════ */
const plural = (n, one1, many = `${one1}s`) => `${n} ${n === 1 ? one1 : many}`;
const labels = keys => (keys || []).map(k => PERM_LABEL[k]).filter(Boolean).join(', ');
const roleName = r => (MOD_ROLES[r]?.label || 'Moderator').toLowerCase();
const TOOK_BACK = { warn: 'a warning', mute: 'a mute', block: 'a block', delete: 'a deleted message', clear: 'removed messages', links: 'removed links', pin: 'a pinned message' };
/** One entry → { title, lines[], icon, kind: 'viewer' | 'message' | 'stage' | 'team' | 'end' } */
export function logText(e) {
  const d = e.detail || {}, who = e.target?.name || 'someone';
  const quote = d.message?.text ? [`“${d.message.text}”`] : [];
  switch (e.action) {
    case 'warn': return { kind: 'viewer', icon: 'flag', title: WARNINGS[(d.level || 1) - 1] || 'Warning', lines: [] };
    case 'mute': return { kind: 'viewer', icon: 'micOff', title: `Muted · ${muteLabel(d.minutes || 0).toLowerCase()}`, lines: [] };
    case 'unmute': return { kind: 'viewer', icon: 'mic', title: 'Unmuted', lines: [] };
    case 'remove': return { kind: 'viewer', icon: 'logout', title: 'Removed from the live', lines: [] };
    case 'block': return { kind: 'viewer', icon: 'block', title: 'Removed and blocked from the live', lines: [] };
    case 'allow': return { kind: 'viewer', icon: 'check', title: 'Let back in', lines: [] };
    case 'delete': return { kind: 'message', icon: 'trash', title: 'Deleted a message', lines: quote };
    case 'clear': return { kind: 'message', icon: 'broom', title: `Removed ${plural(d.count || 0, 'message')}`, lines: d.texts || [] };
    case 'links': return { kind: 'message', icon: 'link', title: `Removed ${plural(d.count || 0, 'message')} with links`, lines: d.texts || [] };
    case 'pin': return { kind: 'message', icon: 'pin', title: 'Pinned a message', lines: quote };
    case 'unpin': return { kind: 'message', icon: 'pin', title: 'Unpinned a message', lines: quote };
    case 'approve': return { kind: 'stage', icon: 'check', title: 'Let on stage', lines: [] };
    case 'decline': return { kind: 'stage', icon: 'close', title: 'Declined a request to join the stage', lines: [] };
    case 'unseat': return { kind: 'stage', icon: 'logout', title: `Taken off the stage${d.battle ? ', and out of the battle' : ''}`, lines: [] };
    case 'mod_add': return { kind: 'team', icon: 'shield', title: `Made ${roleName(d.role)}${d.saved ? ' for every live' : ' for this live'}`, lines: [d.gave?.length ? `Allowed: ${labels(d.gave)}` : 'No permissions yet'] };
    case 'mod_update': return { kind: 'team', icon: 'edit', title: 'Changed what they may do', lines: [
      d.role && `Now ${roleName(d.role)}`, d.saved !== undefined && (d.saved ? 'Saved for every live' : 'For this live only'), d.gave?.length && `Allowed: ${labels(d.gave)}`, d.took?.length && `No longer: ${labels(d.took)}`].filter(Boolean) };
    case 'mod_remove': return { kind: 'team', icon: 'close', title: 'No longer a moderator', lines: [] };
    case 'mod_leave': return { kind: 'team', icon: 'logout', title: 'Stepped down as a moderator', lines: [] };
    case 'emergency_on': return { kind: 'team', icon: 'alert', title: 'Can now end your live in an emergency', lines: [] };
    case 'emergency_off': return { kind: 'team', icon: 'alert', title: 'Can no longer end your live', lines: [] };
    case 'channel_on': return { kind: 'team', icon: 'message', title: 'Turned the team chat on', lines: [] };
    case 'channel_off': return { kind: 'team', icon: 'message', title: 'Turned the team chat off', lines: [] };
    case 'reverse': return { kind: 'viewer', icon: 'undo', title: `Took back ${TOOK_BACK[d.action] || 'an action'}`, lines: d.by ? [`It was done by ${d.by}`] : [] };
    case 'shutdown': return { kind: 'end', icon: 'alert', title: 'Ended the livestream', lines: [
      d.title && `“${d.title}”`, `${plural(d.guests || 0, 'guest')} and ${plural(d.viewers || 0, 'viewer')} disconnected`, d.battles ? 'A battle was stopped without a winner' : '', d.recording ? 'A replay was being recorded' : ''].filter(Boolean) };
    default: return { kind: 'viewer', icon: 'shield', title: `${e.action || 'Action'} (${who})`, lines: [] };
  }
}

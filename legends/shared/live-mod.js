/**
 * live-mod.js — the moderators of a LEGENDS live: what the app and the Worker agree on.
 *
 * The host picks moderators and decides, permission by permission, what each of them may do.
 * legends/worker/live-mod-api.js enforces all of it; the app only uses these lists to draw its screens.
 */

/** Everything a moderator can be allowed to do. The emergency shutdown is NOT one of these: see MAX_EMERGENCY. */
export const MOD_PERMS = [
  { key: 'deleteMessages', group: 'chat', label: 'Delete messages', hint: 'Remove single chat messages' },
  { key: 'warn', group: 'chat', label: 'Warn viewers', hint: 'First, second and final warning' },
  { key: 'mute', group: 'chat', label: 'Mute viewers', hint: 'From 1 minute up to the rest of the live' },
  { key: 'remove', group: 'chat', label: 'Remove viewers', hint: 'Take someone out of the live (they can come back)' },
  { key: 'block', group: 'chat', label: 'Block viewers', hint: 'Remove someone who can\'t come back to this live' },
  { key: 'pin', group: 'chat', label: 'Pin messages', hint: 'Keep one important message above the chat' },
  { key: 'cleanup', group: 'chat', label: 'Clear spam and links', hint: 'Remove all of one person\'s messages, or every link' },
  { key: 'report', group: 'chat', label: 'Report to you', hint: 'Send you private messages about problems' },
  { key: 'viewers', group: 'viewers', label: 'See who\'s watching', hint: 'The list of people in the live' },
  { key: 'monitor', group: 'viewers', label: 'Watch list', hint: 'Who was warned, muted or removed, and alerts about repeats' },
  { key: 'requests', group: 'viewers', label: 'See guest requests', hint: 'Who asked to join the stage' },
  { key: 'approve', group: 'viewers', label: 'Answer guest requests', hint: 'Approve or decline them for you' },
  { key: 'unseat', group: 'viewers', label: 'Remove guests', hint: 'Take a disruptive guest off the stage' },
];
export const PERM_KEYS = MOD_PERMS.map(p => p.key);
export const PERM_GROUPS = [['chat', 'Chat moderation'], ['viewers', 'Viewers and guests']];

export const MOD_ROLES = { mod: { label: 'Moderator', short: 'MOD' }, lead: { label: 'Lead moderator', short: 'LEAD' } };
/** What the host's form starts with. Nothing is granted until the host confirms it. */
export const START_PERMS = {
  mod: ['deleteMessages', 'warn', 'mute', 'report', 'viewers', 'monitor'],
  lead: PERM_KEYS.slice(),
};
/** Any input → { every permission: true | false }. Unknown keys are dropped. */
export function permsOf(v) {
  const on = Array.isArray(v) ? k => v.includes(k) : k => v?.[k] === true;
  return Object.fromEntries(PERM_KEYS.map(k => [k, on(k)]));
}
export const grantedPerms = perms => MOD_PERMS.filter(p => perms?.[p.key] === true);

/** At most this many moderators can hold the emergency shutdown at the same time. */
export const MAX_EMERGENCY = 2;
export const MAX_MODS = 20;

export const WARNINGS = ['First warning', 'Second warning', 'Final warning'];
/** Mute lengths in minutes; 0 = the rest of the live. */
export const MUTE_MINUTES = [1, 5, 10, 30, 0];
export const muteLabel = m => (m === 0 ? 'Rest of the live' : m === 1 ? '1 minute' : `${m} minutes`);
/** "Until the live ends", as a time: a new live starts with an empty list, so it never outlives this one. */
export const REST_OF_LIVE = 4102444800000;
/** A third problem from the same person in one live alerts the host and the moderators. */
export const REPEAT_AT = 3;
/** Two moderators acting on the same person within this time: the second one is asked first. */
export const JUST_HANDLED_MS = 10000;
export const REASONS = ['Spam', 'Unwanted links', 'Insults or harassment', 'Hate speech', 'Sexual content', 'Disrupting the live'];
export const MAX_REASON = 300;
export const MAX_TEAM_TEXT = 500;

/** Which broadcast this is (its start time, ms). Everything about one live is tied to it. */
export const liveKeyOf = room => {
  const t = room?.startedAt;
  return typeof t === 'number' ? t : t?.toMillis ? t.toMillis() : null;
};
/** A moderator record counts in every live of the host (saved), or only in the live it was made for. */
export const modActive = (rec, liveKey) => !!rec && (rec.saved === true || (!!liveKey && rec.live === liveKey));

/** Until when someone is muted in this live's chat (ms; 0 = not muted). */
export function mutedUntil(room, uid, now = Date.now()) {
  if (room?.mutedUids?.includes(uid)) return REST_OF_LIVE;
  const t = Number(room?.mutes?.[uid]) || 0;
  return t > now ? t : 0;
}
/** Blocked for the rest of this live. */
export const isBlocked = (room, uid) => room?.removed?.[uid]?.block === true;

/** Does a chat message carry a link? (web addresses, with or without http) */
const LINK = /(?:https?:\/\/|www\.)\S+|(?:^|[^\w@.-])[a-z0-9][a-z0-9-]{0,62}\.(?:com|net|org|info|biz|io|co|gg|tv|me|app|dev|xyz|link|live|online|shop|site|store|club|top|vip|ru|cn|uk|de|fr|nl|be|us|ca|br|in|ly|to|cc|ws)(?:[/:?#]\S*)?(?![\w-])/i;
export const hasLink = text => LINK.test(String(text || ''));

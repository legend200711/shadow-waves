/**
 * push-kinds.js — notifications on phones and computers: the kinds a Legend can switch on and off,
 * and what each one says and opens.
 *
 * Imported by the Worker (worker/push-api.js), which checks and sends them, and by the app: the
 * switches in Settings (ui/push-ui.js) and the small banner while LEGENDS is open.
 */
const MIN = 60, HOUR = 60 * MIN, DAY = 24 * HOUR; // seconds

/**
 * The switches, in the order Settings shows them. All are on until someone turns one off.
 * most, per: at most this many ring within `per` seconds. A post that catches fire must not make a
 * phone ring a thousand times; the list in LEGENDS has them all.
 */
export const PUSH_KINDS = [
  { id: 'messages', label: 'Messages',              icon: 'message',  desc: 'Someone sends you a private message', most: 60, per: 10 * MIN },
  { id: 'live',     label: 'Lives',                 icon: 'live',     desc: 'Someone you follow goes live' },
  { id: 'invites',  label: 'Invitations',           icon: 'battle',   desc: 'Someone invites you on stage, challenges you to a battle or makes you a moderator', most: 8, per: 10 * MIN },
  { id: 'comments', label: 'Comments and mentions', icon: 'comment',  desc: 'Someone comments on your post or mentions you', most: 15, per: 10 * MIN },
  { id: 'legends',  label: 'New Legends',           icon: 'userPlus', desc: 'Someone starts following you', most: 10, per: 30 * MIN },
  { id: 'flames',   label: 'Flames',                icon: 'flame',    desc: 'Flames and Daily Flames on your posts', most: 6, per: 30 * MIN },
  { id: 'gifts',    label: 'Gifts',                 icon: 'gift',     desc: 'Someone sends you a gift', most: 10, per: 15 * MIN },
  { id: 'clips',    label: 'Clips',                 icon: 'scissors', desc: 'Someone clips your live, or answers about your clip', most: 6, per: 30 * MIN },
  { id: 'team',     label: 'LEGENDS team',          icon: 'shield',   desc: 'News, and decisions about your account' },
];
export const KIND_IDS = PUSH_KINDS.map(k => k.id);

/**
 * Notice type (services/notifications.js) → its kind, and how it is delivered:
 *   ttl      how long the push service keeps it for a phone that is off (seconds)
 *   urgency  'high' wakes a sleeping phone; 'low' may wait until it is used
 *   ring     a newer one about the same thing makes a sound again (else it quietly replaces the last)
 * A type that isn't here only shows inside LEGENDS: cohost_request (its host is on their live
 * screen) and df_level (my own tap).
 */
export const PUSH_TYPES = {
  message:       { kind: 'messages', ttl: DAY,      urgency: 'high',   ring: true },
  live:          { kind: 'live',     ttl: 45 * MIN, urgency: 'high',   ring: true },
  live_invite:   { kind: 'invites',  ttl: 10 * MIN, urgency: 'high',   ring: true },
  battle_invite: { kind: 'invites',  ttl: 10 * MIN, urgency: 'high',   ring: true },
  live_mod:      { kind: 'invites',  ttl: DAY,      urgency: 'normal', ring: true },
  comment:       { kind: 'comments', ttl: DAY,      urgency: 'normal', ring: true },
  mention:       { kind: 'comments', ttl: DAY,      urgency: 'normal', ring: true },
  follow:        { kind: 'legends',  ttl: 2 * DAY,  urgency: 'normal', ring: true },
  flame:         { kind: 'flames',   ttl: DAY,      urgency: 'normal' },
  daily_flame:   { kind: 'flames',   ttl: DAY,      urgency: 'normal' },
  df_milestone:  { kind: 'flames',   ttl: DAY,      urgency: 'normal' },
  gift:          { kind: 'gifts',    ttl: 2 * DAY,  urgency: 'normal', ring: true },
  clip_request:  { kind: 'clips',    ttl: 2 * DAY,  urgency: 'normal', ring: true },
  clip_new:      { kind: 'clips',    ttl: 2 * DAY,  urgency: 'normal', ring: true },
  clip_approved: { kind: 'clips',    ttl: 2 * DAY,  urgency: 'normal', ring: true },
  clip_rejected: { kind: 'clips',    ttl: 2 * DAY,  urgency: 'normal', ring: true },
};
const TEAM = { kind: 'team', ttl: 3 * DAY, urgency: 'normal', ring: true };
/** How a notice type is delivered, or null when it only shows inside LEGENDS. */
export const pushType = type => (Object.hasOwn(PUSH_TYPES, type) ? PUSH_TYPES[type] : /^admin(_[a-z]+)?$/.test(type || '') ? TEAM : null);

/** One line of at most n characters; never cut through the middle of an emoji. */
const line = (v, n) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…` : s; };

/**
 * What it says: { title, body }. n = the notice's fields, plus `name` (who did it), and where the
 * Worker knows them `count` (unread messages in that conversation) and `total` (flames on the post).
 */
export function pushText(type, n = {}) {
  const name = line(n.name, 60) || 'A Legend', text = line(n.text, 180);
  switch (type) {
    case 'message':       return { title: n.count > 1 ? `${name} (${n.count})` : name, body: text || 'Sent you a message.' };
    case 'live':          { const t = line(n.title, 100); return { title: `${name} is live`, body: t && t !== `${name} is live` ? t : 'Tap to watch.' }; }
    case 'live_invite':   return { title: `${name} invites you on stage`, body: line(n.title, 100) || 'Tap to join their live.' };
    case 'battle_invite': return { title: `${name} challenges you to a battle`, body: 'Open your live to answer.' };
    case 'live_mod':      return { title: name, body: `Made you a ${n.lead ? 'lead moderator' : 'moderator'} of their ${n.saved ? 'lives' : 'live'}.` };
    case 'comment':       return { title: `${name} commented`, body: text || 'Tap to read it.' };
    case 'mention':       return { title: `${name} mentioned you`, body: text || 'Tap to see where.' };
    case 'follow':        return { title: name, body: 'Became one of your Legends.' };
    case 'flame':         return { title: name, body: `Ignited a Flame of Shadows on your post${n.total > 1 ? ` · ${n.total} flames` : '.'}` };
    case 'daily_flame':   return { title: name, body: 'Bestowed their Daily Flame of Shadows on your post ✦' };
    case 'df_milestone':  return { title: name, body: `Reached Daily Flame Level ${Number(n.level) || 1}${n.tier ? ` (${line(n.tier, 40)})` : ''} in your community.` };
    case 'gift':          return { title: name, body: `Sent you ${line(n.giftName, 40) || 'a gift'}${n.test ? ' · TEST gift (no coins)' : n.coins ? ` (${n.coins} coins)` : ''}` };
    case 'clip_request':  return { title: name, body: 'Clipped a moment from your live. Approve it to publish it.' };
    case 'clip_new':      return { title: name, body: 'Clipped a moment from your live.' };
    case 'clip_approved': return { title: name, body: 'Approved your clip. It\'s live in Moments.' };
    case 'clip_rejected': return { title: name, body: 'Didn\'t approve your clip.' };
    default:              return { title: line(n.title, 100) || 'LEGENDS', body: text };
  }
}

/** The page it opens (a route of the app), for the notice n that `to` got from n.fromUid. */
export function pushPath(type, n = {}, to = '') {
  const from = n.fromUid || '', post = n.postId ? `/post/${n.postId}` : '/notifications';
  switch (type) {
    case 'message':       return `/messages/${from}`;
    case 'live':          return `/live/${from}`;
    case 'live_invite':   return `/live/${n.hostUid || from}`;
    case 'battle_invite': return `/live/${to}`;
    case 'live_mod':      return `/live/${n.hostUid || from}`;
    case 'comment': case 'mention': case 'flame': case 'daily_flame': case 'clip_new': case 'clip_approved': return post;
    case 'follow':        return `/legend/${from}`;
    case 'df_milestone':  return '/insights?tab=dailyflame';
    case 'gift':          return n.postId ? post : n.test ? `/legend/${from}` : '/insights?tab=gifts';
    case 'clip_request':  return '/replays?tab=requests';
    case 'clip_rejected': return '/replays?tab=mine';
    // From the team: a link to a page of LEGENDS opens it; an outside link is opened from the list.
    default: return typeof n.link === 'string' && /^#\/[^\s]*$/.test(n.link) ? n.link.slice(1) : type === 'admin_coins' ? '/insights?tab=gifts' : type === 'admin_role' ? '/admin' : '/notifications';
  }
}

/** Notifications with the same tag replace each other: one per conversation, per live, per post on fire. */
export function pushTag(type, n = {}) {
  const from = n.fromUid || '';
  switch (type) {
    case 'message': return `dm:${from}`;
    case 'live': return `live:${from}`;
    case 'live_invite': case 'battle_invite': case 'live_mod': case 'follow': return `${type}:${from}`;
    case 'flame': case 'daily_flame': return `flame:${n.postId || ''}`;
    default: return `${type}:${n.commentId || n.postId || n.id || from}`;
  }
}

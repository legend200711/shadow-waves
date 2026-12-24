/** NOTIFICATIONS — the notification center. */
import { h, raw, safeUrl, mount } from '../core/dom.js';
import { icon } from '../ui/icons.js';
import { navigate } from '../core/router.js';
import { store } from '../core/store.js';
import { watchNotifications, markRead, markAllRead, deleteNotification, clearAll } from '../services/notifications.js';
import { pageHeader, avatar, empty, loader, followButton } from '../ui/components.js';
import { actionSheet, confirmSheet } from '../ui/sheet.js';
import { timeAgo } from '../core/format.js';
import { giftById } from '../services/gifts.js';
import { errMsg, toast } from '../ui/toast.js';
import { pushCard } from '../ui/push-ui.js';

const TYPES = {
  flame:          { ico: 'flame', cls: 'flame', text: n => 'ignited a Flame of Shadows on your post', go: n => `/post/${n.postId}`, cat: 'flames' },
  daily_flame:    { ico: 'flame', cls: 'flame', text: n => 'bestowed their Daily Flame of Shadows on your post ✦', go: n => `/post/${n.postId}`, cat: 'flames' },
  follow:         { ico: 'userPlus', cls: '', text: () => 'became one of your Legends', go: n => `/legend/${n.fromUid}`, cat: 'legends' },
  message:        { ico: 'message', cls: '', text: n => `sent you a message: “${n.text || ''}”`, go: n => `/messages/${n.fromUid}`, cat: 'messages' },
  comment:        { ico: 'comment', cls: '', text: n => `commented: “${n.text || ''}”`, go: n => `/post/${n.postId}`, cat: 'comments' },
  mention:        { ico: 'comment', cls: '', text: n => `mentioned you: “${n.text || ''}”`, go: n => `/post/${n.postId}`, cat: 'comments' },
  live_invite:    { ico: 'live', cls: 'live', text: n => `invited you on stage in “${n.title || 'their live'}”`, go: n => `/live/${n.hostUid}`, cat: 'live' },
  cohost_request: { ico: 'users', cls: 'live', text: () => 'asked to join your live stage', go: n => `/live/${n.hostUid}`, cat: 'live' },
  battle_invite:  { ico: 'battle', cls: 'battle', text: () => 'challenged you to a Live Battle', go: () => `/live/${store.get().user.uid}`, cat: 'live' },
  // A TEST gift is free and moves no coins, so it is not in the gift history: it opens the live or the sender.
  gift:           { ico: 'gift', cls: 'gift',
    text: n => n.test ? `sent you ${giftById(n.giftId)?.name || 'a gift'} · TEST gift (no coins)` : `sent you ${giftById(n.giftId)?.name || 'a gift'} (${n.coins || ''} coins)`,
    go: n => n.postId ? `/post/${n.postId}` : n.test ? (n.hostUid ? `/live/${n.hostUid}` : `/legend/${n.fromUid}`) : '/insights?tab=gifts', cat: 'gifts' },
  // A Legend made me a moderator of their live (written by the Worker, legends/worker/live-mod-api.js).
  live_mod:       { ico: 'shield', cls: 'live', text: n => `made you a ${n.lead ? 'lead moderator' : 'moderator'} ${n.saved ? 'of their lives' : 'of their live'}`, go: n => `/live/${n.hostUid || n.fromUid}`, cat: 'live' },
  live:           { ico: 'live', cls: 'live', text: n => n.title ? `went live: “${n.title}”` : 'went live', go: n => `/live/${n.fromUid}`, cat: 'live' },
  // THE DAILY FLAME: my own level-up with a creator (shown under the creator), and milestones in my community.
  df_level:       { ico: 'flame', cls: 'flame', who: n => ({ name: n.creatorName, avatar: n.creatorAvatar }), text: n => `· you reached Daily Flame Level ${n.level} (${n.tier || 'Daily Flame'})`, go: n => `/legend/${n.creatorId}`, cat: 'live' },
  df_milestone:   { ico: 'flame', cls: 'flame', text: n => `reached Daily Flame Level ${n.level} (${n.tier || 'Daily Flame'}) in your community`, go: () => '/insights?tab=dailyflame', cat: 'live' },
  // Live replays & clips
  clip_request:   { ico: 'scissors', cls: 'live', text: () => 'clipped a moment from your live — approve it to publish', go: () => '/replays?tab=requests', cat: 'clips' },
  clip_new:       { ico: 'scissors', cls: 'live', text: () => 'clipped a moment from your live', go: n => `/post/${n.postId}`, cat: 'clips' },
  clip_approved:  { ico: 'scissors', cls: 'live', text: () => 'approved your clip — it\'s live in Moments', go: n => `/post/${n.postId}`, cat: 'clips' },
  clip_rejected:  { ico: 'scissors', cls: '', text: () => 'didn\'t approve your clip', go: () => '/replays?tab=mine', cat: 'clips' },
  // From the LEGENDS team (Admin Control Center): warnings, account decisions, coins, roles, updates.
  admin:          TEAM('bell'),
  admin_info:     TEAM('bell'),
  admin_warning:  TEAM('flag'),
  admin_action:   TEAM('shield'),
  admin_coins:    { ...TEAM('coin'), go: n => teamLink(n) || '/insights?tab=gifts' },
  admin_role:     { ...TEAM('crown'), go: n => teamLink(n) || '/admin' },
};
function TEAM(ico) { return { ico, cls: 'team', text: n => `· ${n.title || 'Update'}${n.text ? `: ${n.text}` : ''}`, go: n => teamLink(n), cat: 'team' }; }
/** A team notice may link to a LEGENDS page (#/…) or an https page (opened in a new tab). */
function teamLink(n) {
  const l = typeof n.link === 'string' ? n.link : '';
  if (l.startsWith('#/')) return l.slice(1);
  if (l.startsWith('https://')) { window.open(l, '_blank', 'noopener,noreferrer'); return null; }
  return null;
}
const FILTERS = [['all', 'All'], ['flames', 'Flames'], ['legends', 'Legends'], ['comments', 'Comments'], ['messages', 'Messages'], ['live', 'Live & Battles'], ['clips', 'Clips'], ['gifts', 'Gifts'], ['team', 'LEGENDS']];

export function render(root) {
  const uid = store.get().user.uid;
  let filter = 'all', items = [];
  const chips = h('div.chips', { style: { margin: '4px 0 10px' } });
  const list = h('div', loader()), phone = h('div');
  const stopCard = pushCard(phone); // while this phone or computer doesn't get them
  root.append(h('div.page',
    pageHeader('Notifications', { back: true, actions: [h('button.icon-btn.solid', { 'aria-label': 'Manage notifications', 'data-notif-menu': '1', onclick: menu }, raw(icon('more', 20)))] }),
    phone, chips, list));
  const unsub = watchNotifications(uid, (n, err) => {
    if (err) return mount(list, empty({ icon: 'shield', title: 'Couldn\'t load notifications', text: errMsg(err) }));
    items = n; paint();
  });
  function paint() {
    mount(chips, ...FILTERS.map(([f, l]) => {
      const unread = items.filter(i => !i.read && (f === 'all' || TYPES[i.type]?.cat === f)).length;
      return h(`button.chip${filter === f ? '.active' : ''}`, { 'data-filter': f, onclick: () => { filter = f; paint(); } }, l, unread ? h('span.pill.pill-blue', unread) : null);
    }));
    const shown = items.filter(i => TYPES[i.type] && (filter === 'all' || TYPES[i.type].cat === filter) && !store.get().blocked.has(i.fromUid));
    if (!shown.length) return mount(list, empty({ icon: 'bell', title: 'You\'re all caught up', text: 'Flames, new Legends, comments, gifts, clips and invites will show up here.' }));
    mount(list, ...shown.map(n => {
      const T = TYPES[n.type];
      const who = T.who ? T.who(n) : { name: n.fromName, avatar: n.fromAvatar };
      return h(`div.notif${n.read ? '' : '.unread'}`, { 'data-notif': n.type, onclick: () => { if (!n.read) markRead(uid, n.id).catch(() => {}); const to = T.go(n); if (to) navigate(to); } },
        h('div.n-ico', avatar({ displayName: who.name, avatar: who.avatar }, 'md'), h(`span.n-type.${T.cls}`, raw(icon(T.ico, 12)))),
        h('div.n-body', h('b', who.name || 'A Legend'), ' ', T.text(n), h('div.n-time', timeAgo(n.ts))),
        n.type === 'follow' ? followButton(n.fromUid, { size: 'xs' }) : n.thumb ? h('img.n-thumb', { src: safeUrl(n.thumb), alt: '' }) : null,
        h('button.icon-btn', { 'aria-label': 'Remove notification', style: { width: '30px', height: '30px' }, onclick: e => { e.stopPropagation(); deleteNotification(uid, n.id).catch(() => {}); } }, raw(icon('close', 14))));
    }));
  }
  function menu() {
    actionSheet('Notifications', [
      { label: 'Notification settings', icon: 'settings', onClick: () => navigate('/settings?show=notifications') },
      { label: 'Mark all as read', icon: 'check', onClick: () => markAllRead(uid).then(() => toast('All caught up.')).catch(e => toast(errMsg(e), { type: 'error' })) },
      { label: 'Clear all notifications', icon: 'trash', danger: true, onClick: async () => { if (await confirmSheet({ title: 'Clear all?', message: 'This permanently removes every notification.', confirm: 'Clear', danger: true })) clearAll(uid).catch(e => toast(errMsg(e), { type: 'error' })); } },
    ]);
  }
  return () => { unsub(); stopCard(); };
}

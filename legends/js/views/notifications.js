/** NOTIFICATIONS — the notification center. */
import { h, raw, safeUrl } from '../core/dom.js';
import { icon } from '../ui/icons.js';
import { navigate } from '../core/router.js';
import { store } from '../core/store.js';
import { watchNotifications, markRead, markAllRead, deleteNotification, clearAll } from '../services/notifications.js';
import { pageHeader, avatar, empty, loader, followButton } from '../ui/components.js';
import { actionSheet, confirmSheet } from '../ui/sheet.js';
import { timeAgo } from '../core/format.js';
import { giftById } from '../services/gifts.js';
import { errMsg, toast } from '../ui/toast.js';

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
  gift:           { ico: 'gift', cls: 'gift', text: n => `sent you ${giftById(n.giftId)?.name || 'a gift'} (${n.coins || ''} coins)`, go: n => n.postId ? `/post/${n.postId}` : '/insights?tab=gifts', cat: 'gifts' },
  live:           { ico: 'live', cls: 'live', text: () => 'is live now', go: n => `/live/${n.fromUid}`, cat: 'live' },
};
const FILTERS = [['all', 'All'], ['flames', 'Flames'], ['legends', 'Legends'], ['comments', 'Comments'], ['messages', 'Messages'], ['live', 'Live & Battles'], ['gifts', 'Gifts']];

export function render(root) {
  const uid = store.get().user.uid;
  let filter = 'all', items = [];
  const chips = h('div.chips', { style: { margin: '4px 0 10px' } });
  const list = h('div', loader());
  root.append(h('div.page',
    pageHeader('Notifications', { back: true, actions: [h('button.icon-btn.solid', { 'aria-label': 'Manage notifications', 'data-notif-menu': '1', onclick: menu }, raw(icon('more', 20)))] }),
    chips, list));
  const unsub = watchNotifications(uid, (n, err) => {
    if (err) return list.replaceChildren(empty({ icon: 'shield', title: 'Couldn\'t load notifications', text: errMsg(err) }));
    items = n; paint();
  });
  function paint() {
    chips.replaceChildren(...FILTERS.map(([f, l]) => {
      const unread = items.filter(i => !i.read && (f === 'all' || TYPES[i.type]?.cat === f)).length;
      return h(`button.chip${filter === f ? '.active' : ''}`, { 'data-filter': f, onclick: () => { filter = f; paint(); } }, l, unread ? h('span.pill.pill-blue', unread) : null);
    }));
    const shown = items.filter(i => TYPES[i.type] && (filter === 'all' || TYPES[i.type].cat === filter) && !store.get().blocked.has(i.fromUid));
    if (!shown.length) return list.replaceChildren(empty({ icon: 'bell', title: 'You\'re all caught up', text: 'Flames, new Legends, comments, gifts and invites will show up here.' }));
    list.replaceChildren(...shown.map(n => {
      const T = TYPES[n.type];
      return h(`div.notif${n.read ? '' : '.unread'}`, { 'data-notif': n.type, onclick: () => { if (!n.read) markRead(uid, n.id).catch(() => {}); navigate(T.go(n)); } },
        h('div.n-ico', avatar({ displayName: n.fromName, avatar: n.fromAvatar }, 'md'), h(`span.n-type.${T.cls}`, raw(icon(T.ico, 12)))),
        h('div.n-body', h('b', n.fromName || 'A Legend'), ' ', T.text(n), h('div.n-time', timeAgo(n.ts))),
        n.type === 'follow' ? followButton(n.fromUid, { size: 'xs' }) : n.thumb ? h('img.n-thumb', { src: safeUrl(n.thumb), alt: '' }) : null,
        h('button.icon-btn', { 'aria-label': 'Remove notification', style: { width: '30px', height: '30px' }, onclick: e => { e.stopPropagation(); deleteNotification(uid, n.id).catch(() => {}); } }, raw(icon('close', 14))));
    }));
  }
  function menu() {
    actionSheet('Notifications', [
      { label: 'Mark all as read', icon: 'check', onClick: () => markAllRead(uid).then(() => toast('All caught up.')).catch(e => toast(errMsg(e), { type: 'error' })) },
      { label: 'Clear all notifications', icon: 'trash', danger: true, onClick: async () => { if (await confirmSheet({ title: 'Clear all?', message: 'This permanently removes every notification.', confirm: 'Clear', danger: true })) clearAll(uid).catch(e => toast(errMsg(e), { type: 'error' })); } },
    ]);
  }
  return () => unsub();
}

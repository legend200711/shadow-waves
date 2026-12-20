/** MESSAGES — conversation list. */
import { h, raw } from '../core/dom.js';
import { icon } from '../ui/icons.js';
import { navigate } from '../core/router.js';
import { store } from '../core/store.js';
import { watchConversations, hideConversation } from '../services/messages.js';
import { searchUsers } from '../services/users.js';
import { pageHeader, avatar, empty, loader, userRow } from '../ui/components.js';
import { openSheet, actionSheet, confirmSheet } from '../ui/sheet.js';
import { timeAgo } from '../core/format.js';
import { errMsg, toast } from '../ui/toast.js';

export function render(root) {
  const me = store.get().user.uid;
  const list = h('div.list', loader());
  root.append(h('div.page', pageHeader('Messages', { back: true, actions: [h('button.icon-btn.solid', { 'aria-label': 'New message', 'data-new-message': '1', onclick: newMessage }, raw(icon('edit', 20)))] }), list));
  const unsub = watchConversations(me, (convs, err) => {
    if (err) return list.replaceChildren(empty({ icon: 'shield', title: 'Couldn\'t load messages', text: errMsg(err) }));
    if (!convs.length) return list.replaceChildren(empty({ icon: 'message', title: 'No conversations yet', text: 'Start a private conversation with any Legend.', action: h('button.btn.btn-primary', { onclick: newMessage }, 'New message') }));
    list.replaceChildren(...convs.map(c => {
      let press;
      const el = h(`div.conv${c.unreadCount ? '.unread' : ''}`, { 'data-conv': c.otherUid, onclick: () => navigate(`/messages/${c.otherUid}`),
        oncontextmenu: e => { e.preventDefault(); manage(c); } },
        avatar(c.other || {}, 'md', { live: c.other?.isLive }),
        h('div.meta', h('div.row.between', h('b.truncate', c.other?.displayName || 'Legend'), h('span.tiny.muted', timeAgo(c.updatedAt))),
          h('div.last.truncate', c.lastSender === me ? `You: ${c.lastMsg}` : c.lastMsg || 'Say hello 👋')),
        c.unreadCount ? h('span.unread-dot', String(c.unreadCount)) : null);
      el.addEventListener('pointerdown', () => { press = setTimeout(() => manage(c), 600); });
      ['pointerup', 'pointerleave'].forEach(ev => el.addEventListener(ev, () => clearTimeout(press)));
      return el;
    }));
  });
  function manage(c) {
    actionSheet(c.other?.displayName || 'Conversation', [
      { label: 'Open conversation', icon: 'message', onClick: () => navigate(`/messages/${c.otherUid}`) },
      { label: 'View Legend File', icon: 'legend', onClick: () => navigate(`/legend/${c.otherUid}`) },
      { label: 'Delete conversation', icon: 'trash', danger: true, onClick: async () => {
        if (await confirmSheet({ title: 'Delete conversation?', message: 'It will be removed from your inbox. If they message you again, it will reappear.', confirm: 'Delete', danger: true })) {
          await hideConversation(c.id).catch(e => toast(errMsg(e), { type: 'error' }));
        }
      } },
    ]);
  }
  function newMessage() {
    const inp = h('input.input', { placeholder: 'Search Legends…', id: 'dmSearch' });
    const res = h('div.list');
    openSheet({ title: 'New message', cls: 'sheet-tall', content: [inp, res] });
    let t; inp.addEventListener('input', () => { clearTimeout(t); t = setTimeout(async () => {
      const users = (await searchUsers(inp.value).catch(() => [])).filter(u => u.uid !== me);
      res.replaceChildren(...users.map(u => userRow(u, { action: null, onClick: () => { document.querySelector('.scrim')?.click(); navigate(`/messages/${u.uid}`); } })));
    }, 250); });
    setTimeout(() => inp.focus(), 200);
  }
  return () => unsub();
}

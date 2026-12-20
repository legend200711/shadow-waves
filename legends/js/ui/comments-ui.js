import { h, raw } from '../core/dom.js';
import { icon } from './icons.js';
import { openSheet } from './sheet.js';
import { avatar, empty, loader } from './components.js';
import { watchComments, addComment, deleteComment } from '../services/comments.js';
import { store } from '../core/store.js';
import { timeAgo } from '../core/format.js';
import { toast, errMsg } from './toast.js';
import { navigate } from '../core/router.js';
import { reportSheet } from './post-actions.js';

export function openComments(post, onCount) {
  const list = h('div.comment-list', loader());
  const input = h('input.input', { placeholder: post.allowComments ? 'Add a comment…' : 'Comments are turned off', maxlength: 500, disabled: !post.allowComments, 'aria-label': 'Comment' });
  let replyTo = null;
  const replyBar = h('div.small.muted.hidden');
  const send = h('button.icon-btn.solid', { 'aria-label': 'Send comment', disabled: !post.allowComments }, raw(icon('send', 20)));
  let unsub = null;
  const s = openSheet({ title: `${post.comments} comments`, cls: 'sheet-tall', onClose: () => unsub?.(), content: [h('div.grow', { style: { overflowY: 'auto' } }, list), replyBar, h('form.composer', { onsubmit: submit }, avatar(store.get().profile, 'sm'), h('div.grow', input), send)] });
  s.body.style.display = 'flex'; s.body.style.flexDirection = 'column'; s.body.style.height = '100%';
  const title = s.panel.querySelector('.sheet-title');
  async function submit(e) {
    e?.preventDefault();
    const t = input.value; if (!t.trim()) return;
    input.value = ''; send.disabled = true;
    try { await addComment(post, t, replyTo); post.comments++; onCount?.(post.comments); replyTo = null; replyBar.classList.add('hidden'); }
    catch (x) { toast(errMsg(x), { type: 'error' }); input.value = t; }
    send.disabled = false;
  }
  send.addEventListener('click', submit);
  const me = store.get().user?.uid;
  unsub = watchComments(post.id, items => {
    title.textContent = `${items.length} comment${items.length === 1 ? '' : 's'}`;
    if (!items.length) { list.replaceChildren(empty({ icon: 'comment', title: 'No comments yet', text: post.allowComments ? 'Start the conversation.' : '' })); return; }
    list.replaceChildren(...items.map(c => h('div.comment', { 'data-comment': c.id },
      h('div', { style: { cursor: 'pointer' }, onclick: () => { s.close(); navigate(`/legend/${c.authorId}`); } }, avatar({ displayName: c.authorName, avatar: c.authorAvatar }, 'sm')),
      h('div.c-body',
        h('div.c-name', c.authorName, ' ', h('span.muted.tiny', timeAgo(c.createdAt))),
        h('div.c-text', c.replyTo?.username ? h('span', { style: { color: 'var(--cyan)' } }, `@${c.replyTo.username} `) : null, c.text),
        h('div.c-actions',
          post.allowComments ? h('button.link-btn.tiny', { onclick: () => { replyTo = c; replyBar.textContent = `Replying to ${c.authorName}`; replyBar.classList.remove('hidden'); input.focus(); } }, 'Reply') : null,
          (c.authorId === me || post.creatorId === me) ? h('button.link-btn.tiny', { style: { color: 'var(--danger)' }, onclick: async () => {
            try { await deleteComment(post, c.id); post.comments = Math.max(0, post.comments - 1); onCount?.(post.comments); } catch (x) { toast(errMsg(x), { type: 'error' }); }
          } }, 'Delete') : null,
          c.authorId !== me ? h('button.link-btn.tiny', { style: { color: 'var(--muted)' }, onclick: () => reportSheet({ type: 'comment', targetId: `${post.id}/${c.id}`, targetUid: c.authorId, title: 'Report comment' }) }, 'Report') : null)))));
  });
  setTimeout(() => input.focus(), 300);
}

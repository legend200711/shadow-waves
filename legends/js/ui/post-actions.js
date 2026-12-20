/** post-actions.js — share, report, delete, block from a post's menu. */
import { h, raw } from '../core/dom.js';
import { actionSheet, confirmSheet, openSheet } from './sheet.js';
import { toast, errMsg } from './toast.js';
import { store } from '../core/store.js';
import { deletePost, recordShare, updatePost } from '../services/posts.js';
import { REPORT_REASONS, submitReport } from '../services/reports.js';
import { block } from '../services/social.js';
import { navigate } from '../core/router.js';

export const postLink = p => `${location.origin}${location.pathname}#/post/${p.id}`;

export async function sharePost(post) {
  const url = postLink(post);
  try {
    if (navigator.share) await navigator.share({ title: `${post.creatorName} on LEGENDS`, text: post.caption?.slice(0, 100) || '', url });
    else { await navigator.clipboard.writeText(url); toast('Link copied.', { type: 'success' }); }
    recordShare(post.id); post.shares++;
  } catch (e) { if (e.name !== 'AbortError') { await navigator.clipboard?.writeText(url).catch(() => {}); toast('Link copied.'); } }
}

export function reportSheet({ type, targetId, targetUid, title = 'Report' }) {
  let reason = null;
  const details = h('textarea.textarea', { placeholder: 'Anything else we should know? (optional)', maxlength: 1000 });
  const list = h('div.col.gap-sm');
  const send = h('button.btn.btn-danger.btn-block', { disabled: true, 'data-report-send': '1' }, 'Submit report');
  const paint = () => {
    list.replaceChildren(...REPORT_REASONS.map(r => h(`button.chip${reason === r ? '.active' : ''}`, { style: { justifyContent: 'flex-start', height: '40px' }, onclick: () => { reason = r; send.disabled = false; paint(); } }, r)));
  };
  paint();
  const s = openSheet({ title, content: [h('p.muted.small', 'Reports are confidential. Our moderators review every report.'), list, h('div', { style: { height: '10px' } }), details, h('div', { style: { height: '10px' } }), send] });
  send.addEventListener('click', async () => {
    send.disabled = true;
    try { await submitReport({ type, targetId, targetUid, reason, details: details.value }); toast('Thanks — your report was sent.', { type: 'success' }); s.close(); }
    catch (e) { toast(errMsg(e), { type: 'error' }); send.disabled = false; }
  });
}

export function editPostSheet(post, onSaved) {
  const cap = h('textarea.textarea', { maxlength: 2200 }); cap.value = post.caption;
  let vis = post.visibility;
  const seg = h('div.seg');
  const paint = () => seg.replaceChildren(...[['public', 'Everyone'], ['followers', 'Legends only']].map(([v, l]) => h(`button${vis === v ? '.active' : ''}`, { onclick: () => { vis = v; paint(); } }, l)));
  paint();
  const s = openSheet({ title: 'Edit post', content: [h('label.field', h('span', 'Caption'), cap), h('div.field', h('span', 'Who can see this'), seg),
    h('button.btn.btn-primary.btn-block', { onclick: async () => {
      try { await updatePost(post.id, { caption: cap.value, visibility: vis }); post.caption = cap.value.trim(); post.visibility = vis; onSaved?.(); s.close(); toast('Post updated.'); }
      catch (e) { toast(errMsg(e), { type: 'error' }); }
    } }, 'Save')] });
}

export function postMenu(post, { onDeleted, onEdited } = {}) {
  const mine = store.get().user?.uid === post.creatorId;
  actionSheet('Post options', [
    { label: 'Copy link', icon: 'link', onClick: async () => { await navigator.clipboard.writeText(postLink(post)).catch(() => {}); toast('Link copied.'); } },
    { label: `View ${post.creatorName}'s Legend File`, icon: 'legend', onClick: () => navigate(`/legend/${post.creatorId}`) },
    mine && { label: 'Edit post', icon: 'edit', onClick: () => editPostSheet(post, onEdited) },
    mine && { label: 'Delete post', icon: 'trash', danger: true, onClick: async () => {
      if (await confirmSheet({ title: 'Delete this post?', message: 'This permanently removes the post, its flames and comments from your Legend File.', confirm: 'Delete', danger: true })) {
        try { await deletePost(post); toast('Post deleted.'); onDeleted?.(); } catch (e) { toast(errMsg(e), { type: 'error' }); }
      }
    } },
    !mine && { label: 'Report post', icon: 'flag', danger: true, onClick: () => reportSheet({ type: 'post', targetId: post.id, targetUid: post.creatorId, title: 'Report post' }) },
    !mine && { label: `Block ${post.creatorName}`, icon: 'block', danger: true, onClick: async () => {
      if (await confirmSheet({ title: `Block ${post.creatorName}?`, message: 'They won\'t be able to message you or see your activity, and their posts will be hidden from you. They won\'t be notified.', confirm: 'Block', danger: true })) {
        try { await block(post.creatorId); toast(`${post.creatorName} blocked.`); onDeleted?.(); } catch (e) { toast(errMsg(e), { type: 'error' }); }
      }
    } },
  ]);
}

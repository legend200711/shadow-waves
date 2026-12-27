/** Single post (shared links open here). */
import { h, mount } from '../core/dom.js';
import { getPost, isGlobal } from '../services/posts.js';
import { createReel } from '../ui/reel.js';
import { postCard } from '../ui/post-card.js';
import { empty, loader, pageHeader } from '../ui/components.js';
import { navigate } from '../core/router.js';

export async function render(root, { params }) {
  root.append(loader());
  let post = null;
  try { post = await getPost(params.id); } catch (e) { console.warn(e); }
  if (post?.kind === 'replay') { navigate(`/replay/${post.id}`, { replace: true }); return; }
  mount(root);
  if (!post) {
    root.append(h('div.page', pageHeader('Post', { back: true }), empty({ icon: 'video', title: 'Post unavailable', text: 'It may have been deleted, or it\'s only visible to the creator\'s Legends.', action: h('button.btn', { onclick: () => navigate('/home') }, 'Go home') })));
    return;
  }
  // Removed by the LEGENDS team (moderation): only the creator can still open it, to see why.
  if (post.status === 'removed') {
    root.append(h('div.page', pageHeader('Post', { back: true }), empty({ icon: 'shield', title: 'Removed by LEGENDS', text: post.removedReason ? `This post was removed for breaking the community rules: ${post.removedReason}` : 'This post was removed for breaking the community rules. Only you can see this page.', action: h('button.btn', { onclick: () => navigate('/home') }, 'Go home') })));
    return;
  }
  if (isGlobal(post)) { root.append(h('div.page.gf', pageHeader('Post', { back: true }), postCard(post, { full: true, onDeleted: () => navigate('/global') }))); return; }
  const reel = createReel(post, { onDeleted: () => navigate('/home') });
  root.append(h('div.feed', { style: { height: 'calc(100dvh - var(--top-h) - var(--nav-h) - var(--safe-b))' } }, reel));
  requestAnimationFrame(() => reel.controller.activate());
  return () => reel.controller.release();
}

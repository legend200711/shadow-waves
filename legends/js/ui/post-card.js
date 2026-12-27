/**
 * post-card.js — one post of the Global Feed: who, when, their words, their pictures, and flames,
 * comments, share. The full-screen version for videos and Home's pictures is reel.js.
 */
import { h, raw, mount, safeUrl } from '../core/dom.js';
import { icon } from './icons.js';
import { avatar, followButton } from './components.js';
import { flameButton } from './flame.js';
import { fmtNum, timeAgo } from '../core/format.js';
import { navigate } from '../core/router.js';
import { store } from '../core/store.js';
import { giftingOpen } from '../core/android-app.js';
import { openComments } from './comments-ui.js';
import { openGiftPanel } from './gifts-ui.js';
import { postMenu, sharePost } from './post-actions.js';
import { policy } from '../core/adaptive.js';

const LONG = 420; // letters; longer posts start folded (not on their own page)

/** Text with #tags and @names that can be tapped. */
export function richText(text) {
  return (text || '').split(/(#[\p{L}\p{N}_]{2,30}|@[a-z0-9_.]{3,24})/giu).filter(Boolean).map(p => {
    if (p[0] === '#' && p.length > 1) return h('span.tag', { role: 'link', tabindex: 0, onclick: e => { e.stopPropagation(); navigate(`/search?q=${encodeURIComponent(p)}`); } }, p);
    if (p[0] === '@' && p.length > 3) return h('span.tag', { role: 'link', tabindex: 0, onclick: async e => {
      e.stopPropagation();
      const { getUserByUsername } = await import('../services/users.js');
      const u = await getUserByUsername(p.slice(1)).catch(() => null); if (u) navigate(`/legend/${u.uid}`);
    } }, p);
    return document.createTextNode(p);
  });
}

function photos(post) {
  const urls = post.photoUrls;
  if (!urls.length) return null;
  const small = policy().smallPhotos && post.thumbnailUrl; // Data saver
  const strip = h('div.pc-strip', urls.map((u, i) => h('img', { src: safeUrl(i === 0 && small ? small : u), alt: `Photo ${i + 1} by ${post.creatorName}`, loading: 'lazy', decoding: 'async' })));
  if (urls.length < 2) return h('div.pc-photos.one', strip);
  const at = h('span.pc-at', `1/${urls.length}`);
  strip.addEventListener('scroll', () => { at.textContent = `${Math.round(strip.scrollLeft / strip.clientWidth) + 1}/${urls.length}`; }, { passive: true });
  return h('div.pc-photos', strip, at);
}

export function postCard(post, { full = false, onDeleted } = {}) {
  const me = store.get().user?.uid;
  const toLegend = () => navigate(`/legend/${post.creatorId}`);
  const words = h('div.pc-text'), when = h('span');
  const paint = () => {
    words.classList.toggle('hidden', !post.caption);
    const long = !full && (post.caption.length > LONG || post.caption.split('\n').length > 9);
    words.classList.toggle('folded', long);
    mount(words, h('div.pc-words', richText(post.caption)),
      long ? h('button.link-btn.small', { onclick: e => { words.classList.remove('folded'); e.currentTarget.remove(); } }, 'Read more') : null);
    mount(when, ` · ${timeAgo(post.createdAt) || 'now'}`, post.visibility === 'followers' ? ' · Legends only' : '');
  };
  paint();
  const comments = h('span', fmtNum(post.comments)), shares = h('span', post.shares ? fmtNum(post.shares) : 'Share');
  const card = h('article.card.post-card', { 'data-card': post.id, 'aria-label': `Post by ${post.creatorName}` },
    h('header.pc-head',
      h('button.pc-who', { onclick: toLegend, 'aria-label': `${post.creatorName}'s Legend File` },
        avatar({ displayName: post.creatorName, avatar: post.creatorAvatar }, 'md'),
        h('span.meta', h('b.truncate', post.creatorName), h('span.small.muted.truncate', post.creatorUsername ? `@${post.creatorUsername}` : '', when))),
      post.creatorId !== me && !store.get().following.has(post.creatorId) ? followButton(post.creatorId, { size: 'xs' }) : null,
      h('button.icon-btn', { 'aria-label': 'More options', 'data-more': post.id, onclick: () => postMenu(post, { onEdited: paint, onDeleted: () => { card.remove(); onDeleted?.(post); } }) }, raw(icon('more', 20)))),
    words, photos(post),
    h('footer.pc-actions',
      flameButton(post),
      h('button.rail-btn', { 'aria-label': 'Comments', 'data-comments': post.id, onclick: () => openComments(post, n => { comments.textContent = fmtNum(n); }) }, h('span.rail-ico', raw(icon('comment', 20))), comments),
      post.creatorId !== me && giftingOpen() ? h('button.rail-btn', { 'aria-label': 'Send gift', 'data-gift-post': post.id, onclick: () => openGiftPanel({ uid: post.creatorId, name: post.creatorName }, { type: 'post', id: post.id }) }, h('span.rail-ico', raw(icon('gift', 20))), post.giftCoins ? fmtNum(post.giftCoins) : 'Gift') : null,
      h('button.rail-btn', { 'aria-label': 'Share', onclick: async () => { await sharePost(post); if (post.shares) shares.textContent = fmtNum(post.shares); } }, h('span.rail-ico', raw(icon('share', 19))), shares)));
  return card;
}

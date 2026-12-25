/** components.js — shared building blocks. */
import { h, raw, safeUrl, mount } from '../core/dom.js';
import { icon } from './icons.js';
import { initials, fmtNum } from '../core/format.js';
import { store } from '../core/store.js';
import { navigate } from '../core/router.js';
import { toast, errMsg } from './toast.js';
import { giftingOpen } from '../core/android-app.js';

export function avatar(user, size = 'md', { ring = false, live = false } = {}) {
  const name = user?.displayName || user?.name || user?.hostName || '';
  const src = safeUrl(user?.avatar || user?.hostAvatar || '');
  const av = h(`div.av.av-${size}`, src ? h('img', { src, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onerror: e => e.target.replaceWith(document.createTextNode(initials(name))) }) : initials(name));
  return ring || live ? h(`div.av-ring${live ? '.live' : ''}`, av) : av;
}

export function loader() { return h('div.loader', h('div.spinner', { role: 'progressbar', 'aria-label': 'Loading' })); }

export function empty({ icon: ic = 'sparkle', title, text, action }) {
  return h('div.empty', h('div.empty-ico', raw(icon(ic, 30))), h('h3', title), text ? h('p', text) : null, action || null);
}
/** Until gifting opens: what is shown about gifts and percentages is a preview of the plan. */
export const giftingSoon = () => giftingOpen() ? null : h('div.notice.info.gifting-soon', { role: 'note', 'data-gifting-soon': '1' }, h('div',
  h('b', 'Gifting coming soon'),
  h('div.small', 'The gifts and percentages here are a preview, so you know what to look forward to over the next couple of months to a year. They may change before gifting opens.')));
export function renderError(e) {
  return h('div.page', empty({ icon: 'shield', title: 'Something went wrong', text: errMsg(e),
    action: h('button.btn', { onclick: () => location.reload() }, 'Reload') }));
}
export function pageHeader(title, { back = false, actions = [] } = {}) {
  return h('div.row.gap.section-head', { style: { marginTop: '4px' } },
    back ? h('button.icon-btn', { 'aria-label': 'Back', onclick: () => history.length > 1 ? history.back() : navigate('/home') }, raw(icon('back', 22))) : null,
    h('h1.grow', { style: { fontSize: '22px', fontWeight: 900 } }, title), ...actions);
}

/* Live-synced elements stop listening to the store once they leave the page. One observer
   watches the page for all of them (it used to be one per button, each woken by every change
   anywhere on the page); it disconnects when none are left. */
const synced = new Set();
let syncedMo = null;
function untilRemoved(el, off) {
  synced.add({ el, off, seen: false, at: performance.now() });
  if (syncedMo) return;
  syncedMo = new MutationObserver(() => {
    const now = performance.now();
    for (const t of synced) {
      if (t.el.isConnected) { t.seen = true; continue; }
      if (t.seen || now - t.at > 1000) { synced.delete(t); try { t.off(); } catch {} } // left the page, or never joined it
    }
    if (!synced.size) { syncedMo.disconnect(); syncedMo = null; }
  });
  syncedMo.observe(document.body, { childList: true, subtree: true });
}

/** Live-synced follow button. */
export function followButton(uid, { size = 'sm', onChange } = {}) {
  const btn = h(`button.btn.btn-${size}`, { 'data-follow': uid });
  let busy = false, shown = null;
  const paint = () => {
    const f = store.get().following.has(uid);
    if (f === shown) return; // the store changes often; this button only when its follow does
    shown = f;
    btn.className = `btn btn-${size} ${f ? 'following' : 'btn-primary'}`;
    mount(btn, raw(icon(f ? 'userCheck' : 'userPlus', 16)), f ? 'Legend' : 'Follow');
    btn.setAttribute('aria-pressed', String(f));
  };
  btn.addEventListener('click', async e => {
    e.stopPropagation();
    if (busy) return; busy = true;
    const { follow, unfollow } = await import('../services/social.js');
    try {
      if (store.get().following.has(uid)) await unfollow(uid); else await follow(uid);
      onChange?.(store.get().following.has(uid));
    } catch (err) { toast(errMsg(err), { type: 'error' }); }
    busy = false; paint();
  });
  const unsub = store.subscribe(paint);
  paint();
  untilRemoved(btn, unsub);
  if (store.get().user?.uid === uid) btn.style.display = 'none';
  return btn;
}

export function userRow(u, { action, sub, onClick } = {}) {
  return h('div.list-item', { onclick: onClick || (() => navigate(`/legend/${u.uid}`)) },
    avatar(u, 'md', { live: u.isLive }),
    h('div.meta', h('div.name.truncate', u.displayName, u.isPrivate ? raw(icon('lock', 13)) : null),
      h('div.sub.truncate', sub ?? (u.username ? `@${u.username}` : ''), u.followerCount ? ` · ${fmtNum(u.followerCount)} Legends` : '')),
    action === undefined ? followButton(u.uid) : action);
}

/** Grid tile used on Legend Files and search. */
export function postTile(p, onClick) {
  const media = p.mediaType === 'text'
    ? h('div.tile-text', h('span.clamp2', p.caption))
    : h('img', { src: safeUrl(p.thumbnailUrl || p.photoUrls[0]), alt: p.caption?.slice(0, 60) || 'Post', loading: 'lazy' });
  return h('div.tile', { onclick: onClick || (() => navigate(`/post/${p.id}`)), role: 'link', tabindex: 0, 'data-post': p.id },
    media,
    p.mediaType !== 'text' ? h('span.tile-type', raw(icon(p.mediaType === 'video' ? 'play' : 'image', 16))) : null,
    p.status === 'removed' ? h('span.tile-removed', { 'data-removed': '1' }, raw(icon('shield', 14)), 'Removed by LEGENDS') : null,
    h('div.tile-meta', raw(icon('flame', 14)), fmtNum(p.flames + p.dailyFlames * 10)));
}

export function infiniteScroll(sentinel, load) {
  const io = new IntersectionObserver(es => es.some(e => e.isIntersecting) && load(), { rootMargin: '600px' });
  io.observe(sentinel);
  return () => io.disconnect();
}

export function toggle(checked, onchange, label) {
  const input = h('input', { type: 'checkbox', checked, 'aria-label': label, onchange: e => onchange(e.target.checked) });
  return h('label.switch', input, h('span'));
}

/**
 * reel.js — one full-screen post in the vertical feed (video / photo carousel / text).
 * Nothing heavy loads until the feed asks for it: covers and photos when the post is near the
 * screen (prime), video data when it's next (preload) or on screen (activate). How far ahead
 * depends on the performance mode (core/adaptive.js).
 */
import { giftingOpen } from '../core/android-app.js';
import { h, raw, safeUrl } from '../core/dom.js';
import { icon } from './icons.js';
import { avatar } from './components.js';
import { flameButton, bigFlameAt } from './flame.js';
import { fmtNum, timeAgo } from '../core/format.js';
import { navigate } from '../core/router.js';
import { store } from '../core/store.js';
import { openComments } from './comments-ui.js';
import { openGiftPanel } from './gifts-ui.js';
import { postMenu, sharePost } from './post-actions.js';
import { recordView } from '../services/posts.js';
import { clipCredit } from './clip-credit.js';
import { policy } from '../core/adaptive.js';

let Hls = null;
const sound = { muted: true };
export const feedSound = sound;

function captionNode(text) {
  const el = h('div.reel-caption.collapsed');
  const parts = (text || '').split(/(#[\p{L}\p{N}_]{2,30}|@[a-z0-9_.]{3,24})/giu);
  parts.forEach(p => {
    if (/^#/.test(p)) el.appendChild(h('span.tag', { onclick: e => { e.stopPropagation(); navigate(`/search?q=${encodeURIComponent(p)}`); } }, p));
    else if (/^@/.test(p)) el.appendChild(h('span.tag', { onclick: async e => {
      e.stopPropagation();
      const { getUserByUsername } = await import('../services/users.js');
      const u = await getUserByUsername(p.slice(1)); if (u) navigate(`/legend/${u.uid}`);
    } }, p));
    else if (p) el.appendChild(document.createTextNode(p));
  });
  el.addEventListener('click', e => { e.stopPropagation(); el.classList.toggle('collapsed'); });
  return el;
}

export function createReel(post, { onDeleted } = {}) {
  const stage = h('div.reel-stage');
  const reel = h('section.reel', { 'data-post': post.id, 'aria-label': `Post by ${post.creatorName}` }, stage);
  let video = null, progress = null, pausedEl = null, srcAttached = false, primed = false;
  // Applied by prime(): the cover, the blurred backdrop and the photos load only near the screen.
  let blurEl = null, blurUrl = '', photoImgs = [];

  if (post.mediaType === 'video') {
    if (post.thumbnailUrl) { blurUrl = safeUrl(post.thumbnailUrl); blurEl = h('div.reel-blur'); stage.appendChild(blurEl); }
    const portrait = !post.width || post.height >= post.width;
    video = h(`video.reel-media${portrait ? '' : '.contain'}`, { playsInline: true, loop: true, muted: true, preload: 'none', 'aria-label': 'Video' });
    video.setAttribute('playsinline', ''); video.setAttribute('webkit-playsinline', '');
    progress = h('i');
    pausedEl = h('div.reel-paused.hidden', h('span', raw(icon('play', 34))));
    stage.append(video, pausedEl, h('div.reel-progress', progress));
    video.addEventListener('timeupdate', () => {
      if (video.duration) progress.style.width = (video.currentTime / video.duration * 100) + '%';
      if (video.currentTime > 2) recordView(post.id);
    });
    video.addEventListener('error', () => {
      if (!video.querySelector('.reel-err')) stage.appendChild(h('div.reel-paused', h('div.notice.error', 'This video can\'t be played right now.')));
    });
  } else if (post.mediaType === 'photo') {
    const urls = post.photoUrls.length ? post.photoUrls : [post.thumbnailUrl];
    // Photo posts made since thumbnails were added have a smaller copy of the first photo: enough
    // for the blurred backdrop, and what Data saver shows.
    const small = post.thumbnailUrl && post.thumbnailUrl !== urls[0] ? post.thumbnailUrl : '';
    blurUrl = safeUrl(small || urls[0]); blurEl = h('div.reel-blur'); stage.appendChild(blurEl);
    photoImgs = urls.map((u, i) => h('img', { alt: `Photo ${i + 1} by ${post.creatorName}`, decoding: 'async', ...(i ? { loading: 'lazy' } : {}),
      'data-src': safeUrl(u), 'data-small': i === 0 && small ? safeUrl(small) : '' }));
    const strip = h('div.reel-photos', photoImgs);
    stage.appendChild(strip);
    if (urls.length > 1) {
      const dots = h('div.reel-dots', urls.map((_, i) => h(`i${i === 0 ? '.on' : ''}`)));
      strip.addEventListener('scroll', () => {
        const i = Math.round(strip.scrollLeft / strip.clientWidth);
        [...dots.children].forEach((d, j) => d.classList.toggle('on', i === j));
      }, { passive: true });
      stage.appendChild(dots);
    }
    setTimeout(() => recordView(post.id), 2500);
  } else {
    stage.appendChild(h('div.reel-text', h('p', post.caption)));
  }
  stage.appendChild(h('div.reel-shade'));

  /* ── Tap / double-tap ── */
  const tap = h('div.reel-tap');
  if (post.mediaType === 'photo') tap.style.pointerEvents = 'none';
  let lastTap = 0, tapTimer = null;
  const flame = flameButton(post);
  const onTap = e => {
    const now = Date.now();
    if (now - lastTap < 280) {
      clearTimeout(tapTimer);
      const r = stage.getBoundingClientRect();
      bigFlameAt(stage, e.clientX - r.left, e.clientY - r.top);
      flame.ignite(true);
    } else {
      tapTimer = setTimeout(() => togglePlay(), 280);
    }
    lastTap = now;
  };
  tap.addEventListener('click', onTap);
  if (post.mediaType === 'photo') stage.querySelector('.reel-photos').addEventListener('dblclick', e => {
    const r = stage.getBoundingClientRect(); bigFlameAt(stage, e.clientX - r.left, e.clientY - r.top); flame.ignite(true);
  });
  stage.appendChild(tap);

  /* ── Info ── */
  const isLiveCreator = false;
  stage.appendChild(h('div.reel-info',
    h('div.reel-creator', { onclick: () => navigate(`/legend/${post.creatorId}`) }, `@${post.creatorUsername || post.creatorName}`,
      post.dailyFlames ? h('span.daily-flame-chip', raw(icon('flame', 12)), `${post.dailyFlames} Daily`) : null),
    clipCredit(post),
    post.mediaType !== 'text' ? captionNode(post.caption) : null,
    h('div.reel-meta', h('span', timeAgo(post.createdAt)), post.views ? h('span', `${fmtNum(post.views)} views`) : null,
      post.visibility === 'followers' ? h('span.row.gap-sm', raw(icon('lock', 12)), 'Legends only') : null, post.topic ? h('span', post.topic) : null)));

  /* ── Action rail ── */
  const me = store.get().user?.uid;
  const followDot = h(`button.rail-follow${store.get().following.has(post.creatorId) ? '.done' : ''}`, { 'aria-label': 'Follow creator',
    onclick: async e => {
      e.stopPropagation();
      const { follow, unfollow } = await import('../services/social.js');
      const f = store.get().following.has(post.creatorId);
      try { f ? await unfollow(post.creatorId) : await follow(post.creatorId); } catch {}
      paintFollow();
    } });
  const paintFollow = () => {
    const f = store.get().following.has(post.creatorId);
    followDot.classList.toggle('done', f);
    followDot.innerHTML = icon(f ? 'check' : 'plus', 12);
  };
  paintFollow();
  const commentCount = h('span', fmtNum(post.comments));
  const railAv = avatar({ displayName: post.creatorName, avatar: post.creatorAvatar }, 'md', { ring: true, live: isLiveCreator });
  const avImg = railAv.querySelector('img');
  if (avImg) { avImg.dataset.src = avImg.getAttribute('src'); avImg.removeAttribute('src'); } // loads with prime()
  stage.appendChild(h('div.reel-rail',
    h('div.rail-av', { onclick: () => navigate(`/legend/${post.creatorId}`) },
      railAv,
      post.creatorId !== me ? followDot : null),
    flame,
    h('button.rail-btn', { 'aria-label': 'Comments', 'data-comments': post.id, onclick: e => { e.stopPropagation(); openComments(post, n => { commentCount.textContent = fmtNum(n); }); } },
      h('span.rail-ico', raw(icon('comment', 26))), commentCount),
    post.creatorId !== me && giftingOpen() ? h('button.rail-btn', { 'aria-label': 'Send gift', 'data-gift-post': post.id, onclick: e => { e.stopPropagation(); openGiftPanel({ uid: post.creatorId, name: post.creatorName }, { type: 'post', id: post.id }); } },
      h('span.rail-ico', raw(icon('gift', 26))), post.giftCoins ? fmtNum(post.giftCoins) : 'Gift') : null,
    h('button.rail-btn', { 'aria-label': 'Share', onclick: e => { e.stopPropagation(); sharePost(post); } },
      h('span.rail-ico', raw(icon('share', 24))), post.shares ? fmtNum(post.shares) : 'Share'),
    h('button.rail-btn', { 'aria-label': 'More options', 'data-more': post.id, onclick: e => { e.stopPropagation(); postMenu(post, { onDeleted: () => { reel.remove(); onDeleted?.(post); } }); } },
      h('span.rail-ico', raw(icon('more', 24))))));

  if (video) {
    const muteBtn = h('button.icon-btn.solid.mute-btn', { 'aria-label': 'Toggle sound', onclick: e => { e.stopPropagation(); sound.muted = !sound.muted; applySound(); } });
    const applySound = () => {
      document.querySelectorAll('.reel video').forEach(v => { v.muted = sound.muted; });
      document.querySelectorAll('.mute-btn').forEach(b => { b.innerHTML = icon(sound.muted ? 'volumeOff' : 'volume', 20); });
    };
    muteBtn.innerHTML = icon(sound.muted ? 'volumeOff' : 'volume', 20);
    stage.appendChild(muteBtn);
  }

  async function attachSrc() {
    if (!video || srcAttached || !post.videoUrl) return;
    srcAttached = true;
    let src = safeUrl(post.videoUrl);
    // Clips and replays that aren't public play through a short-lived signed link.
    if (post.kind !== 'post' && !(post.status === 'published' && post.visibility === 'public')) {
      try { const { playableUrl } = await import('../services/replays.js'); src = safeUrl(await playableUrl(post)); }
      catch (e) { console.warn('[reel] signed link', e.message); }
      if (!srcAttached) return; // released meanwhile
    }
    const isHls = /\.m3u8|cloudflarestream\.com/.test(src);
    if (isHls && !video.canPlayType('application/vnd.apple.mpegurl')) {
      Hls = Hls || (await import('../../vendor/hls.light.min.mjs')).default;
      if (Hls.isSupported()) {
        const pol = policy();
        const hls = new Hls({ maxBufferLength: pol.hlsBuffer, capLevelToPlayerSize: pol.posterAhead < 3 });
        hls.loadSource(src); hls.attachMedia(video); video._hls = hls;
      }
    } else {
      video.src = src;
    }
  }
  function detachSrc() {
    if (!video || !srcAttached) return;
    video.pause(); video._hls?.destroy(); video._hls = null;
    video.removeAttribute('src'); video.load(); srcAttached = false;
  }
  function togglePlay() {
    if (!video) return;
    if (sound.muted) { sound.muted = false; video.muted = false; stage.querySelector('.mute-btn').innerHTML = icon('volume', 20); }
    if (video.paused) { video.play().catch(() => {}); pausedEl.classList.add('hidden'); }
    else { video.pause(); pausedEl.classList.remove('hidden'); }
  }

  /** Load what the post shows before it plays: cover, backdrop, photos. Once. */
  function prime({ urgent = false } = {}) {
    if (primed) return;
    primed = true;
    if (blurEl && blurUrl) blurEl.style.backgroundImage = `url("${blurUrl}")`;
    if (video && post.thumbnailUrl) video.poster = safeUrl(post.thumbnailUrl);
    const smallPhotos = policy().smallPhotos;
    photoImgs.forEach((img, i) => {
      if (i === 0 && urgent) img.fetchPriority = 'high';
      img.src = (smallPhotos && img.dataset.small) || img.dataset.src;
    });
    if (avImg?.dataset.src) avImg.src = avImg.dataset.src;
  }
  /** Resolves when what the post shows first has loaded (first photo, or the video's first
   *  frame), or failed: the feed waits for it before preparing the next posts. */
  let loadedP = null;
  function loaded() {
    return loadedP ||= new Promise(resolve => {
      const el = video || photoImgs[0];
      if (!el) return resolve();
      if (video ? video.readyState >= 2 : el.complete && el.naturalWidth) return resolve();
      el.addEventListener(video ? 'loadeddata' : 'load', resolve, { once: true });
      el.addEventListener('error', resolve, { once: true });
    });
  }

  reel.controller = {
    post,
    prime,
    loaded,
    async activate() {
      prime({ urgent: true });
      if (!video) return;
      await attachSrc();
      video.muted = sound.muted;
      pausedEl.classList.add('hidden');
      video.play().catch(() => { video.muted = true; video.play().catch(() => pausedEl.classList.remove('hidden')); });
    },
    deactivate() { if (video) { video.pause(); } },
    /** The post next to the one on screen: 'auto' (buffer some video), 'metadata' (just its
     *  header) or 'none' (cover only). */
    preload(level = 'auto') {
      prime();
      if (!video || level === 'none') return;
      attachSrc(); video.preload = level;
    },
    release() { detachSrc(); },
    refreshFollow: paintFollow,
  };
  return reel;
}

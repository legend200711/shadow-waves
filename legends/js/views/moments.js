/**
 * MOMENTS — clips from lives in the full-screen reel player (the Home feed's player), by moment:
 * Funny moments, Gaming highlights, Unexpected moments, Music performances, Community moments,
 * or the most-watched livestream clips. Flames, Daily Flames, comments, gifts, sharing and the
 * creator's Legend File work as on any post; every clip links back to its full replay.
 */
import { h, raw, mount } from '../core/dom.js';
import { icon } from '../ui/icons.js';
import { createReel } from '../ui/reel.js';
import { policy } from '../core/adaptive.js';
import { momentsPage, getMedia, MOMENTS } from '../services/replays.js';
import { empty, loader } from '../ui/components.js';
import { navigate } from '../core/router.js';
import { errMsg } from '../ui/toast.js';

const SHORT = { funny: 'Funny', gaming: 'Gaming', unexpected: 'Unexpected', music: 'Music', community: 'Community' };
const TABS = [['', 'All'], ['popular', 'Popular'], ...MOMENTS.map(([m]) => [m, SHORT[m] || m])];

export async function render(root, { query }) {
  let m = TABS.some(t => t[0] === query.get('m')) ? query.get('m') : '';
  let first = query.get('first');
  const feed = h('div.feed', { 'aria-label': 'Moments' });
  const tabs = h('div.feed-tabs.scroll', { role: 'tablist' });
  root.append(h('div.feed-wrap', tabs,
    h('button.icon-btn.solid.feed-back', { 'aria-label': 'Back to Live Feed', onclick: () => navigate('/live-feed?tab=moments') }, raw(icon('back', 20))),
    feed));

  let cursor = null, done = false, loading = false, reels = [], active = -1, gen = 0;
  const seen = new Set();

  const paintTabs = () => mount(tabs, ...TABS.map(([k, l]) =>
    h(`button${k === m ? '.active' : ''}`, { role: 'tab', 'aria-selected': String(k === m), 'data-moment-tab': k || 'all', onclick: () => {
      m = k; first = null; history.replaceState(null, '', `#/moments${k ? `?m=${k}` : ''}`); reset();
    } }, l)));

  const io = new IntersectionObserver(entries => {
    for (const e of entries) if (e.isIntersecting && e.intersectionRatio > 0.6) setActive(reels.indexOf(e.target));
  }, { root: feed, threshold: [0.6] });
  // As on Home: covers load only around the clip on screen; the next clip buffers ahead.
  function primeAround(i) {
    const ahead = policy().posterAhead;
    reels.forEach((r, j) => { if (Math.abs(j - i) <= ahead) r.controller?.prime?.(); });
  }
  function setActive(i) {
    if (i < 0 || i === active) return;
    active = i;
    reels.forEach((r, j) => { if (j !== i) r.controller?.deactivate(); });
    const cur = reels[i]?.controller;
    cur?.activate();
    Promise.race([cur?.loaded?.(), new Promise(r => setTimeout(r, 5000))]).then(() => {
      if (active !== i) return;
      const pol = policy();
      primeAround(i);
      reels.forEach((r, j) => {
        const c = r.controller; if (!c || j === i) return;
        if (j === i + 1) c.preload(pol.preloadNext);
        else if (j === i - 1) c.preload(pol.preloadPrev);
        else if (Math.abs(j - i) > 3) c.release();
      });
    });
    if (i >= reels.length - 3) loadMore();
  }
  function add(p) {
    if (seen.has(p.id)) return;
    seen.add(p.id);
    const r = createReel(p, { onDeleted: () => { reels = reels.filter(x => x !== r); } });
    reels.push(r); feed.appendChild(r); io.observe(r);
    if (active < 0) reels[0]?.controller?.prime?.({ urgent: true }); else primeAround(active);
  }

  async function loadMore() {
    if (loading || done) return;
    loading = true;
    const myGen = gen;
    const spinner = h('section.reel', loader());
    if (!reels.length) feed.appendChild(spinner);
    try {
      // A clip opened from a card plays first.
      if (first && !reels.length) {
        const c = await getMedia(first).catch(() => null);
        if (myGen !== gen) return;
        if (c && c.kind === 'clip' && c.status === 'published') add(c);
      }
      const page = await momentsPage({ moment: m && m !== 'popular' ? m : null, sort: m === 'popular' ? 'popular' : 'new', cursor, max: 8 });
      if (myGen !== gen) return;
      spinner.remove();
      cursor = page.cursor; done = page.done;
      page.items.forEach(add);
      if (!reels.length) {
        if (!done) { loading = false; return loadMore(); }
        feed.appendChild(h('section.reel', h('div.page', { style: { alignSelf: 'center' } },
          empty({ icon: 'scissors', title: 'No moments here yet', text: 'When Legends clip the best bits of their lives, they show up here.', action: h('button.btn', { onclick: () => navigate('/live-feed?tab=replays') }, 'Browse replays') }))));
      } else if (done) {
        feed.appendChild(h('section.reel', h('div.page', { style: { alignSelf: 'center', textAlign: 'center' } },
          empty({ icon: 'sparkle', title: 'That\'s every moment for now', text: 'Watch a full replay and clip a moment of your own.', action: h('button.btn', { onclick: () => navigate('/live-feed?tab=replays') }, 'Browse replays') }))));
      }
    } catch (e) {
      console.error('[moments]', e);
      spinner.remove();
      if (!reels.length) feed.appendChild(h('section.reel', h('div.page', { style: { alignSelf: 'center' } }, empty({ icon: 'shield', title: 'Couldn\'t load moments', text: errMsg(e), action: h('button.btn', { onclick: reset }, 'Try again') }))));
    } finally { if (myGen === gen) loading = false; }
  }

  function reset() {
    gen++; paintTabs();
    reels.forEach(r => { io.unobserve(r); r.controller?.release(); });
    reels = []; seen.clear(); cursor = null; done = false; loading = false; active = -1;
    mount(feed); feed.scrollTop = 0;
    loadMore();
  }

  const onKey = e => {
    if (e.target.closest('input, textarea') || document.querySelector('.scrim')) return;
    if (e.key === 'ArrowDown' || e.key === 'j') { e.preventDefault(); reels[active + 1]?.scrollIntoView({ behavior: 'smooth' }); }
    if (e.key === 'ArrowUp' || e.key === 'k') { e.preventDefault(); reels[active - 1]?.scrollIntoView({ behavior: 'smooth' }); }
  };
  document.addEventListener('keydown', onKey);
  const onVis = () => { if (document.hidden) reels[active]?.controller.deactivate(); else reels[active]?.controller.activate(); };
  document.addEventListener('visibilitychange', onVis);

  reset();
  return () => {
    io.disconnect();
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('visibilitychange', onVis);
    reels.forEach(r => r.controller?.release());
  };
}

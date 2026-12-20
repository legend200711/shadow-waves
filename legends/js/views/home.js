/** HOME — the everyday vertical video feed. */
import { h, raw } from '../core/dom.js';
import { icon } from '../ui/icons.js';
import { createReel } from '../ui/reel.js';
import { feedPage } from '../services/posts.js';
import { empty, loader, userRow } from '../ui/components.js';
import { navigate } from '../core/router.js';
import { store } from '../core/store.js';
import { errMsg } from '../ui/toast.js';
import { suggestedLegends } from '../services/users.js';

let lastMode = 'foryou';

export async function render(root, { query }) {
  let mode = query.get('feed') || lastMode;
  const feed = h('div.feed', { 'aria-label': 'Video feed' });
  const tabs = h('div.feed-tabs', { role: 'tablist' });
  root.append(h('div.feed-wrap', tabs, feed));

  let cursor = null, done = false, loading = false, reels = [], active = -1, gen = 0;

  const paintTabs = () => tabs.replaceChildren(...[['legends', 'Legends'], ['foryou', 'For You'], ['trending', 'Trending']].map(([m, l]) =>
    h(`button${m === mode ? '.active' : ''}`, { role: 'tab', 'aria-selected': String(m === mode), 'data-feed': m, onclick: () => { mode = m; lastMode = m; reset(); } }, l))); // tapping the active tab refreshes

  const io = new IntersectionObserver(entries => {
    for (const e of entries) {
      if (e.isIntersecting && e.intersectionRatio > 0.6) setActive(reels.indexOf(e.target));
    }
  }, { root: feed, threshold: [0.6] });

  function setActive(i) {
    if (i < 0 || i === active) return;
    active = i;
    reels.forEach((r, j) => {
      const c = r.controller; if (!c) return;
      if (j === i) c.activate();
      else { c.deactivate(); if (Math.abs(j - i) === 1) c.preload(); else if (Math.abs(j - i) > 3) c.release(); }
    });
    if (i >= reels.length - 3) loadMore();
  }

  async function loadMore() {
    if (loading || done) return;
    loading = true;
    const myGen = gen;
    const spinner = h('section.reel', loader());
    if (!reels.length) feed.appendChild(spinner);
    try {
      const page = await feedPage(mode, cursor);
      if (myGen !== gen) return;
      spinner.remove();
      cursor = page.cursor; done = page.done;
      if (!reels.length && !page.posts.length) {
        if (!done) { loading = false; return loadMore(); }
        return renderEmpty(page.empty);
      }
      for (const p of page.posts) {
        const r = createReel(p, { onDeleted: () => { reels = reels.filter(x => x !== r); } });
        reels.push(r); feed.appendChild(r); io.observe(r);
      }
      if (!page.posts.length && !done) { loading = false; return loadMore(); }
      if (done && reels.length) feed.appendChild(endCard());
    } catch (e) {
      console.error('[home] feed', e);
      spinner.remove();
      if (!reels.length) feed.appendChild(h('section.reel', h('div.page', { style: { alignSelf: 'center' } }, empty({ icon: 'shield', title: 'Couldn\'t load the feed', text: errMsg(e), action: h('button.btn', { onclick: reset }, 'Try again') }))));
    } finally { if (myGen === gen) loading = false; }
  }

  function endCard() {
    return h('section.reel', h('div.page', { style: { alignSelf: 'center', textAlign: 'center' } },
      empty({ icon: 'sparkle', title: 'You\'re all caught up', text: 'Discover more Legends or share something of your own.',
        action: h('div.row.gap.center', h('button.btn', { onclick: () => navigate('/search') }, 'Discover'), h('button.btn.btn-primary', { onclick: () => navigate('/create') }, 'Create')) })));
  }

  async function renderEmpty(kind) {
    const box = h('div.page', { style: { alignSelf: 'center', width: '100%' } });
    const sec = h('section.reel', { style: { overflowY: 'auto' } }, box);
    feed.appendChild(sec);
    if (kind === 'no-following' || mode === 'legends') {
      box.append(empty({ icon: 'users', title: 'Your Legends feed is waiting', text: 'Follow creators and their posts will appear here.' }));
      const list = h('div.list.card', loader());
      box.append(h('div.label', { style: { margin: '10px 0' } }, 'Suggested Legends'), list);
      try {
        const sugg = await suggestedLegends(store.get().user.uid, store.get().following, 8);
        list.replaceChildren(...(sugg.length ? sugg.map(u => userRow(u)) : [h('p.muted.small', 'No suggestions yet — invite your friends to LEGENDS.')]));
      } catch (e) { list.replaceChildren(h('p.muted.small', errMsg(e))); }
    } else {
      box.append(empty({ icon: 'video', title: 'No posts yet', text: 'Be the first Legend to share a video or photo.',
        action: h('button.btn.btn-primary', { onclick: () => navigate('/create') }, raw(icon('create', 18)), 'Create a post') }));
    }
  }

  function reset() {
    gen++; paintTabs();
    reels.forEach(r => { io.unobserve(r); r.controller?.release(); });
    reels = []; cursor = null; done = false; loading = false; active = -1;
    feed.replaceChildren(); feed.scrollTop = 0;
    loadMore();
  }

  // keyboard navigation (desktop)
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

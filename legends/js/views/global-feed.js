/** GLOBAL FEED — what everybody has to say: words and pictures, made with Create. Videos are on Home. */
import { h, raw, mount } from '../core/dom.js';
import { icon } from '../ui/icons.js';
import { empty, loader, infiniteScroll } from '../ui/components.js';
import { postCard } from '../ui/post-card.js';
import { errMsg } from '../ui/toast.js';
import { globalPage } from '../services/posts.js';

export function render(root) {
  const list = h('div.gf-list'), foot = h('div'), sentinel = h('div', { style: { height: '1px' } });
  let cursor = null, done = false, busy = false, failed = false, gen = 0, left = false;
  const shown = new Set();

  async function more() {
    if (busy || done || failed) return;
    busy = true; const my = gen;
    mount(foot, loader());
    try {
      const page = await globalPage(cursor);
      if (my !== gen) return;
      cursor = page.cursor; done = page.done;
      for (const p of page.posts) add(p);
      paintFoot();
    } catch (e) {
      if (my !== gen) return;
      console.error('[global] feed', e);
      failed = true;
      mount(foot, empty({ icon: 'shield', title: 'Couldn\'t load the Global Feed', text: e.offline ? 'Can\'t reach LEGENDS right now. Try again in a moment.' : errMsg(e), action: h('button.btn', { onclick: retry }, 'Try again') }));
    }
    busy = false;
    // Still room on the screen: the observer only speaks when the end comes into view.
    if (!done && !failed && !left && sentinel.getBoundingClientRect().top < innerHeight + 600) more();
  }
  function add(p) {
    if (shown.has(p.id)) return;
    shown.add(p.id);
    list.append(postCard(p, { onDeleted: () => { shown.delete(p.id); paintFoot(); } }));
  }
  function paintFoot() {
    if (!done) return mount(foot);
    mount(foot, shown.size ? h('p.muted.small.gf-end', 'You\'re all caught up.')
      : empty({ icon: 'globe', title: 'Nothing here yet', text: 'Be the first: tap Create, then Photos or Shadow Note.' }));
  }
  function retry() { failed = false; more(); }
  function refresh() {
    gen++; busy = false; failed = false; done = false; cursor = null; shown.clear(); mount(list); more();
  }

  root.append(h('div.page.gf',
    h('div.section-head', h('h1.display', { style: { fontSize: '20px' } }, 'Global Feed'),
      h('button.icon-btn', { 'aria-label': 'Refresh', 'data-gf-refresh': '1', onclick: refresh }, raw(icon('flip', 20)))),
    list, foot, sentinel));
  const stop = infiniteScroll(sentinel, more);
  const onOnline = () => { if (failed) retry(); };
  window.addEventListener('online', onOnline);
  more();
  return () => { left = true; gen++; stop(); window.removeEventListener('online', onOnline); };
}

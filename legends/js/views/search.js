/** SEARCH & DISCOVERY — Legends, posts, live streams, topics. */
import { h, raw } from '../core/dom.js';
import { icon } from '../ui/icons.js';
import { navigate } from '../core/router.js';
import { store } from '../core/store.js';
import { searchUsers, suggestedLegends } from '../services/users.js';
import { searchPosts, feedPage } from '../services/posts.js';
import { watchLiveRooms, roomHref } from '../services/live.js';
import { userRow, postTile, empty, loader, avatar } from '../ui/components.js';
import { TOPICS } from '../core/config.js';
import { fmtNum } from '../core/format.js';
import { errMsg } from '../ui/toast.js';

export function render(root, { query }) {
  const input = h('input.input', { type: 'search', id: 'searchInput', placeholder: 'Search Legends, #tags, posts, lives…', value: query.get('q') || '', autocomplete: 'off', 'aria-label': 'Search' });
  let scope = query.get('scope') || 'all';
  const scopes = h('div.chips', { style: { margin: '12px 0' } });
  const results = h('div');
  root.append(h('div.page', h('form.searchbar', { onsubmit: e => { e.preventDefault(); run(); } }, raw(icon('search', 20)), input), scopes, results));
  let rooms = [];
  const unsubLive = watchLiveRooms(r => { rooms = r; if (scope === 'live' || !input.value.trim()) run(); });

  const paintScopes = () => scopes.replaceChildren(...[['all', 'All'], ['legends', 'Legends'], ['posts', 'Posts'], ['live', 'Live']].map(([s, l]) =>
    h(`button.chip${scope === s ? '.active' : ''}`, { 'data-scope': s, onclick: () => { scope = s; run(); } }, l)));

  let t, gen = 0;
  input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(run, 300); });

  async function run() {
    paintScopes();
    const q = input.value.trim();
    history.replaceState(null, '', `#/search${q ? `?q=${encodeURIComponent(q)}&scope=${scope}` : ''}`);
    const my = ++gen;
    if (!q) return discover(my);
    results.replaceChildren(loader());
    try {
      const wantUsers = scope === 'all' || scope === 'legends', wantPosts = scope === 'all' || scope === 'posts', wantLive = scope === 'all' || scope === 'live';
      const [users, posts] = await Promise.all([wantUsers && !q.startsWith('#') ? searchUsers(q) : [], wantPosts ? searchPosts(q) : []]);
      if (my !== gen) return;
      const ql = q.toLowerCase().replace(/^[#@]/, '');
      const live = wantLive ? rooms.filter(r => `${r.title} ${r.hostName} ${r.hostUsername} ${r.category}`.toLowerCase().includes(ql)) : [];
      const blocks = [];
      if (users.length) blocks.push(h('div.section', h('div.label', 'Legends')), h('div.list', users.filter(u => !store.get().blocked.has(u.uid)).map(u => userRow(u))));
      if (live.length) blocks.push(h('div.section', h('div.label', 'Live now')), liveList(live));
      if (posts.length) blocks.push(h('div.section', h('div.label', 'Posts')), h('div.grid3', posts.map(p => postTile(p))));
      results.replaceChildren(...(blocks.length ? blocks : [empty({ icon: 'search', title: `No results for “${q}”`, text: 'Try a different name, #tag or keyword.' })]));
    } catch (e) { results.replaceChildren(empty({ icon: 'shield', title: 'Search failed', text: errMsg(e) })); }
  }

  function liveList(list) {
    return h('div.list', list.map(r => h('div.list-item', { onclick: () => r.engine === 'livekit' ? navigate(`/live/${r.hostId}`) : (location.href = roomHref(r)) },
      avatar({ displayName: r.hostName, avatar: r.hostAvatar }, 'md', { live: true }),
      h('div.meta', h('div.name', r.title), h('div.sub', `${r.hostName} · ${r.category} · ${fmtNum(r.viewers)} watching`)),
      h('span.pill.pill-live', 'LIVE'))));
  }

  async function discover(my) {
    const topicGrid = h('div.topic-grid', TOPICS.map(tp => h('button.topic', { 'data-topic': tp, onclick: () => showTopic(tp) }, `#${tp}`)));
    const sugg = h('div.list', loader());
    const trending = h('div.grid3', loader());
    results.replaceChildren(
      rooms.length ? h('div', h('div.section-head', h('div.label', 'Live now'), h('button.link-btn.small', { onclick: () => navigate('/live-feed') }, 'Live Feed →')), liveList(rooms.slice(0, 4))) : null,
      h('div.section', h('div.label', 'Explore topics')), topicGrid,
      h('div.section', h('div.label', 'Suggested Legends')), sugg,
      h('div.section', h('div.label', 'Trending posts')), trending);
    suggestedLegends(store.get().user.uid, store.get().following, 6)
      .then(u => my === gen && sugg.replaceChildren(...(u.length ? u.map(x => userRow(x)) : [h('p.muted.small', 'You\'re following everyone we know. Impressive.')])))
      .catch(e => sugg.replaceChildren(h('p.muted.small', errMsg(e))));
    feedPage('trending').then(r => my === gen && trending.replaceChildren(...(r.posts.length ? r.posts.map(p => postTile(p)) : [h('p.muted.small', 'Nothing trending yet.')])))
      .catch(e => trending.replaceChildren(h('p.muted.small', errMsg(e))));
  }

  async function showTopic(tp) {
    const my = ++gen;
    results.replaceChildren(h('div.section-head', h('h2', `#${tp}`), h('button.link-btn.small', { onclick: () => run() }, 'Back')), loader());
    try {
      const r = await feedPage('foryou', null, tp);
      if (my !== gen) return;
      results.lastChild.replaceWith(r.posts.length ? h('div.grid3', r.posts.map(p => postTile(p))) : empty({ icon: 'sparkle', title: `No #${tp} posts yet`, text: 'Be the first — pick this topic when you create a post.' }));
    } catch (e) { results.lastChild.replaceWith(empty({ icon: 'shield', title: 'Couldn\'t load topic', text: errMsg(e) })); }
  }

  run();
  if (!input.value) setTimeout(() => input.focus(), 100);
  return () => unsubLive();
}

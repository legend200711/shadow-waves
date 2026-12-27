/**
 * LIVE FEED — discover live streams and battles (Live), clips from lives by moment (Moments) and
 * saved live replays (Replays).
 */
import { h, raw, safeUrl, mount } from '../core/dom.js';
import { icon } from '../ui/icons.js';
import { navigate } from '../core/router.js';
import { store } from '../core/store.js';
import { watchLiveRooms, roomHref } from '../services/live.js';
import { avatar, empty, loader } from '../ui/components.js';
import { LIVE_CATEGORIES } from '../core/config.js';
import { fmtNum } from '../core/format.js';
import { errMsg } from '../ui/toast.js';
import { momentsPage, replaysPage, MOMENTS } from '../services/replays.js';
import { replayCard, clipCard } from '../ui/replay-ui.js';
import { infiniteScroll } from '../ui/components.js';

const TABS = [['live', 'Live', 'live'], ['moments', 'Moments', 'scissors'], ['replays', 'Replays', 'replay']];

export function render(root, { query } = {}) {
  // Someone here is about to open a live: what its video needs is fetched now.
  import('../services/media.js').then(m => m.warmUp()).catch(() => {});
  let tab = TABS.some(t => t[0] === query?.get('tab')) ? query.get('tab') : 'live';
  let cat = 'All', rooms = null, err = null;
  const chips = h('div.chips', { style: { margin: '6px 0 14px' } });
  const body = h('div', loader());
  const tabsEl = h('div.seg.lf-tabs', { role: 'tablist' });
  const liveBox = h('div', chips, body);
  const otherBox = h('div', { style: { marginTop: '12px' } });
  root.append(h('div.page', { style: { maxWidth: '1200px' } },
    h('div.live-hero',
      h('div.row.between.wrap.gap',
        h('div', h('span.pill.pill-live', 'LIVE'), h('h1.display', { style: { marginTop: '10px' } }, 'Live Feed'),
          h('p.muted', { style: { margin: '6px 0 0' } }, 'Streams, six-person stages and battles happening right now — and the best moments from lives.')),
        h('button.btn.btn-live', { 'data-go-live': '1', onclick: () => navigate('/go-live') }, raw(icon('live', 18)), 'Go Live'))),
    tabsEl, liveBox, otherBox));
  const unsub = watchLiveRooms((r, e) => { rooms = r; err = e; paint(); paintTabs(); });
  let stopScroll = null, tabGen = 0;

  function paintTabs() {
    mount(tabsEl, ...TABS.map(([t, l, ic]) => h(`button${t === tab ? '.active' : ''}`, { role: 'tab', 'aria-selected': String(t === tab), 'data-lf-tab': t,
      onclick: () => { if (t === tab) return; tab = t; history.replaceState(null, '', `#/live-feed${t === 'live' ? '' : `?tab=${t}`}`); showTab(); } },
      raw(icon(ic, 14)), l, t === 'live' && rooms?.length ? ` · ${rooms.length}` : '')));
  }
  function showTab() {
    paintTabs();
    stopScroll?.(); stopScroll = null;
    const gen = ++tabGen;
    liveBox.hidden = tab !== 'live';
    otherBox.hidden = tab === 'live';
    if (tab === 'moments') loadMoments(gen);
    else if (tab === 'replays') loadReplays(gen, 'new');
  }

  /* ── Moments: clips from lives, by moment ── */
  async function loadMoments(gen) {
    const SECTIONS = [['popular', 'Popular livestream clips', 'flame'], ...MOMENTS.map(([m, l, ic]) => [m, l, ic])];
    const rows = SECTIONS.map(([k, l, ic]) => {
      const row = h('div.media-row', loader());
      const sec = h('div.moment-sec', { 'data-moment-sec': k },
        h('div.section-head', h('div.label.row.gap-sm', raw(icon(ic, 14)), l),
          h('button.link-btn', { 'data-see-all': k, onclick: () => navigate(`/moments?m=${k}`) }, 'See all')), row);
      return { k, sec, row };
    });
    mount(otherBox, ...rows.map(x => x.sec));
    const results = await Promise.all(rows.map(async ({ k, sec, row }) => {
      try {
        const { items } = await momentsPage({ moment: k === 'popular' ? null : k, sort: k === 'popular' ? 'popular' : 'new', max: 10 });
        if (gen !== tabGen) return 0;
        if (!items.length) { sec.remove(); return 0; }
        mount(row, ...items.map(c => clipCard(c, { onClick: () => navigate(`/moments?m=${k}&first=${c.id}`) })));
        return items.length;
      } catch (e) {
        if (gen === tabGen) mount(row, h('p.small.muted', errMsg(e)));
        return 1;
      }
    }));
    if (gen === tabGen && !results.some(Boolean)) {
      mount(otherBox, empty({ icon: 'scissors', title: 'No moments yet', text: 'Funny moments, gaming highlights and more — clipped from lives — will show up here.',
        action: h('button.btn', { onclick: () => { tab = 'replays'; showTab(); } }, 'Browse replays') }));
    }
  }

  /* ── Replays: saved lives ── */
  async function loadReplays(gen, sort) {
    const sortChips = h('div.chips', { style: { marginBottom: '12px' } },
      [['new', 'Newest'], ['popular', 'Most watched']].map(([v, l]) => h(`button.chip${v === sort ? '.active' : ''}`, { 'data-replay-sort': v, onclick: () => loadReplays(++tabGen, v) }, l)));
    const grid = h('div.live-grid'), sentinel = h('div', { style: { height: '1px' } });
    const status = h('div', loader());
    mount(otherBox, sortChips, grid, status, sentinel);
    stopScroll?.(); stopScroll = null;
    let cursor = null, done = false, busy = false, shown = 0;
    const more = async () => {
      if (busy || done || gen !== tabGen) return;
      busy = true;
      try {
        const r = await replaysPage({ sort, cursor });
        if (gen !== tabGen) return;
        cursor = r.cursor; done = r.done;
        r.items.forEach(x => grid.appendChild(replayCard(x)));
        shown += r.items.length;
        mount(status);
        if (!shown && done) mount(status, empty({ icon: 'replay', title: 'No replays yet', text: 'When Legends save their lives, the replays show up here.', action: h('button.btn.btn-live', { onclick: () => navigate('/go-live') }, 'Go Live') }));
      } catch (e) { mount(status, empty({ icon: 'shield', title: 'Couldn\'t load replays', text: errMsg(e) })); done = true; }
      busy = false;
    };
    await more();
    if (gen === tabGen && !done) stopScroll = infiniteScroll(sentinel, more);
  }

  function card(r) {
    const seats = Object.values(r.seats || {});
    const open = () => r.engine === 'livekit' ? navigate(`/live/${r.hostId}`) : (location.href = roomHref(r));
    return h('div.live-card', { role: 'link', tabindex: 0, 'data-room': r.hostId, onclick: open, onkeydown: e => e.key === 'Enter' && open() },
      r.thumbnail || r.hostAvatar ? h('img.lc-bg', { src: safeUrl(r.thumbnail || r.hostAvatar), alt: '', loading: 'lazy' }) : h('div.lc-av', avatar({ displayName: r.hostName }, 'xl')),
      h('div.lc-shade'),
      h('div.lc-top', h('div.row.gap-sm', h('span.pill.pill-live', 'LIVE'), r.battleId ? h('span.pill.pill-battle', raw(icon('battle', 12)), 'BATTLE') : null),
        h('span.pill.pill-dark', raw(icon('eye', 12)), fmtNum(r.viewers))),
      seats.length ? h('div.lc-seats', seats.slice(0, 4).map(s => avatar({ displayName: s.name, avatar: s.avatar }, 'xs')), h('span.pill.pill-dark', { style: { marginLeft: '4px' } }, `${seats.length + 1}/6`)) : null,
      h('div.lc-bottom', h('div.lc-title.clamp2', r.title),
        h('div.lc-host', avatar({ displayName: r.hostName, avatar: r.hostAvatar }, 'xs'), h('span.truncate', r.hostName), h('span.muted', `· ${r.category}`))));
  }

  function paint() {
    const counts = {};
    (rooms || []).forEach(r => { counts[r.category] = (counts[r.category] || 0) + 1; });
    const battles = (rooms || []).filter(r => r.battleId).length;
    mount(chips, ...['All', ...(battles ? ['Battles'] : []), 'Following', ...LIVE_CATEGORIES.filter(c => counts[c] && c !== 'Battles')].map(c =>
      h(`button.chip${cat === c ? '.active' : ''}`, { 'data-cat': c, onclick: () => { cat = c; paint(); } }, c, c === 'Battles' ? ` · ${battles}` : counts[c] ? ` · ${counts[c]}` : '')));
    if (err) return mount(body, empty({ icon: 'shield', title: 'Couldn\'t load live streams', text: errMsg(err) }));
    if (!rooms) return;
    const following = store.get().following;
    let list = rooms;
    if (cat === 'Battles') list = rooms.filter(r => r.battleId);
    else if (cat === 'Following') list = rooms.filter(r => following.has(r.hostId));
    else if (cat !== 'All') list = rooms.filter(r => r.category === cat);
    if (!list.length) return mount(body, empty({ icon: 'live', title: cat === 'Following' ? 'None of your Legends are live' : 'No one is live here yet', text: 'Start a stream and be the first.', action: h('button.btn.btn-live', { onclick: () => navigate('/go-live') }, 'Go Live') }));
    const recommended = cat === 'All' ? [...list].sort((a, b) => (following.has(b.hostId) - following.has(a.hostId)) || (b.viewers - a.viewers)) : list;
    const battleRooms = recommended.filter(r => r.battleId);
    mount(body, 
      cat === 'All' && battleRooms.length ? h('div', h('div.section-head', h('div.label', 'Battles live now')), h('div.live-grid', battleRooms.map(card)), h('div', { style: { height: '18px' } })) : null,
      cat === 'All' ? h('div.section-head', h('div.label', 'Recommended for you')) : null,
      h('div.live-grid', (cat === 'All' ? recommended.filter(r => !r.battleId) : recommended).map(card)));
  }
  showTab();
  return () => { unsub(); stopScroll?.(); };
}

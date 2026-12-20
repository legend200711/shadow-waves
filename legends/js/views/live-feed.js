/** LIVE FEED — discover live streams and battles. */
import { h, raw, safeUrl } from '../core/dom.js';
import { icon } from '../ui/icons.js';
import { navigate } from '../core/router.js';
import { store } from '../core/store.js';
import { watchLiveRooms, roomHref } from '../services/live.js';
import { avatar, empty, loader } from '../ui/components.js';
import { LIVE_CATEGORIES } from '../core/config.js';
import { fmtNum } from '../core/format.js';
import { errMsg } from '../ui/toast.js';

export function render(root) {
  let cat = 'All', rooms = null, err = null;
  const chips = h('div.chips', { style: { margin: '6px 0 14px' } });
  const body = h('div', loader());
  root.append(h('div.page', { style: { maxWidth: '1200px' } },
    h('div.live-hero',
      h('div.row.between.wrap.gap',
        h('div', h('span.pill.pill-live', 'LIVE'), h('h1.display', { style: { marginTop: '10px' } }, 'Live Feed'),
          h('p.muted', { style: { margin: '6px 0 0' } }, 'Streams, six-person stages and battles happening right now.')),
        h('button.btn.btn-live', { 'data-go-live': '1', onclick: () => navigate('/go-live') }, raw(icon('live', 18)), 'Go Live'))),
    chips, body));
  const unsub = watchLiveRooms((r, e) => { rooms = r; err = e; paint(); });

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
    chips.replaceChildren(...['All', ...(battles ? ['Battles'] : []), 'Following', ...LIVE_CATEGORIES.filter(c => counts[c] && c !== 'Battles')].map(c =>
      h(`button.chip${cat === c ? '.active' : ''}`, { 'data-cat': c, onclick: () => { cat = c; paint(); } }, c, c === 'Battles' ? ` · ${battles}` : counts[c] ? ` · ${counts[c]}` : '')));
    if (err) return body.replaceChildren(empty({ icon: 'shield', title: 'Couldn\'t load live streams', text: errMsg(err) }));
    if (!rooms) return;
    const following = store.get().following;
    let list = rooms;
    if (cat === 'Battles') list = rooms.filter(r => r.battleId);
    else if (cat === 'Following') list = rooms.filter(r => following.has(r.hostId));
    else if (cat !== 'All') list = rooms.filter(r => r.category === cat);
    if (!list.length) return body.replaceChildren(empty({ icon: 'live', title: cat === 'Following' ? 'None of your Legends are live' : 'No one is live here yet', text: 'Start a stream and be the first.', action: h('button.btn.btn-live', { onclick: () => navigate('/go-live') }, 'Go Live') }));
    const recommended = cat === 'All' ? [...list].sort((a, b) => (following.has(b.hostId) - following.has(a.hostId)) || (b.viewers - a.viewers)) : list;
    const battleRooms = recommended.filter(r => r.battleId);
    body.replaceChildren(
      cat === 'All' && battleRooms.length ? h('div', h('div.section-head', h('div.label', 'Battles live now')), h('div.live-grid', battleRooms.map(card)), h('div', { style: { height: '18px' } })) : null,
      cat === 'All' ? h('div.section-head', h('div.label', 'Recommended for you')) : null,
      h('div.live-grid', (cat === 'All' ? recommended.filter(r => !r.battleId) : recommended).map(card)));
  }
  return () => unsub();
}

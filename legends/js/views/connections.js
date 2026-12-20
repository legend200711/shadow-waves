/** Legends lists: followers, following, and Bonded Legends (mutual). */
import { h } from '../core/dom.js';
import { navigate } from '../core/router.js';
import { store } from '../core/store.js';
import { listFollowers, listFollowing, listBonded, removeFollower } from '../services/social.js';
import { getUser } from '../services/users.js';
import { pageHeader, userRow, empty, loader, infiniteScroll } from '../ui/components.js';
import { errMsg, toast } from '../ui/toast.js';

export async function render(root, { params, query }) {
  const uid = params.uid, mine = uid === store.get().user.uid;
  let tab = query.get('tab') || 'followers';
  const user = await getUser(uid);
  const tabs = h('div.tabs');
  const list = h('div.list');
  root.append(h('div.page', pageHeader(user ? `${user.displayName}'s Legends` : 'Legends', { back: true }), tabs, list));
  let stop = null, gen = 0;
  const paintTabs = () => tabs.replaceChildren(...[['followers', 'Legends'], ['following', 'Following'], ['bonded', 'Bonded']].map(([t, l]) =>
    h(`button.tab${t === tab ? '.active' : ''}`, { 'data-tab': t, onclick: () => { tab = t; history.replaceState(null, '', `#/legend/${uid}/legends?tab=${t}`); load(); } }, l)));
  async function load() {
    paintTabs(); stop?.(); const my = ++gen;
    list.replaceChildren(loader());
    if (user?.isPrivate && !mine && !store.get().following.has(uid)) return list.replaceChildren(empty({ icon: 'lock', title: 'Private Legend File', text: 'Follow to see their Legends.' }));
    try {
      if (tab === 'bonded') {
        const users = await listBonded(uid);
        if (my !== gen) return;
        list.replaceChildren(...(users.length ? users.map(u => userRow(u, { sub: 'Bonded Legend · you follow each other' })) : [empty({ icon: 'users', title: 'No Bonded Legends yet', text: 'When two Legends follow each other, they become Bonded.' })]));
        return;
      }
      let cursor = null, done = false, busy = false;
      const sentinel = h('div', { style: { height: '1px' } });
      list.replaceChildren(sentinel);
      const more = async () => {
        if (busy || done) return; busy = true;
        const r = await (tab === 'followers' ? listFollowers(uid, cursor) : listFollowing(uid, cursor));
        if (my !== gen) return;
        cursor = r.cursor; done = r.done;
        r.users.forEach(u => list.insertBefore(userRow(u, mine && tab === 'followers' ? { action: h('div.row.gap-sm', h('button.btn.btn-xs', { onclick: async e => {
          e.stopPropagation();
          try { await removeFollower(u.uid); e.target.closest('.list-item').remove(); toast('Removed.'); } catch (x) { toast(errMsg(x), { type: 'error' }); }
        } }, 'Remove')) } : {}), sentinel));
        if (done && list.children.length === 1) list.replaceChildren(empty({ icon: 'users', title: tab === 'followers' ? 'No Legends yet' : 'Not following anyone yet', action: mine ? h('button.btn', { onclick: () => navigate('/search') }, 'Find Legends') : null }));
        busy = false;
      };
      await more();
      stop = infiniteScroll(sentinel, more);
    } catch (e) { list.replaceChildren(empty({ icon: 'shield', title: 'Couldn\'t load', text: errMsg(e) })); }
  }
  load();
  return () => stop?.();
}

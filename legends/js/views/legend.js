/** LEGEND — a member's Legend File (profile). */
import { giftingOpen } from '../core/android-app.js';
import { h, raw, safeUrl, mount } from '../core/dom.js';
import { icon } from '../ui/icons.js';
import { store } from '../core/store.js';
import { navigate } from '../core/router.js';
import { watchUser } from '../services/users.js';
import { userPosts } from '../services/posts.js';
import { creatorFlameStats } from '../services/flames.js';
import { isFollowedBy, block, unblock, removeFollower } from '../services/social.js';
import * as Battles from '../services/battles.js';
import { avatar, followButton, empty, loader, postTile, infiniteScroll } from '../ui/components.js';
import { actionSheet, confirmSheet } from '../ui/sheet.js';
import { reportSheet } from '../ui/post-actions.js';
import { openGiftPanel } from '../ui/gifts-ui.js';
import { fmtNum, timeAgo } from '../core/format.js';
import { toast, errMsg } from '../ui/toast.js';
import { userReplays } from '../services/replays.js';
import { replayCard } from '../ui/replay-ui.js';

export async function render(root, { params, query }) {
  const me = store.get().user.uid;
  const uid = params.uid || me;
  if (!params.uid) history.replaceState(null, '', `#/legend/${me}`);
  const mine = uid === me;
  root.append(loader());

  let user = null, followsMe = false, tab = query.get('tab') || 'videos', stats = null;
  const container = h('div');
  const unsub = watchUser(uid, u => { const first = !user; user = u; if (first) { mount(root, container); } paint(); });
  if (!mine) isFollowedBy(uid).then(v => { followsMe = v; paint(); });
  creatorFlameStats(uid).then(s => { stats = s; paintStats(); }).catch(() => {});

  const statsEl = h('div.lf-stats');
  const tabsEl = h('div.tabs', { role: 'tablist' });
  const content = h('div', { style: { marginTop: '12px' } });

  function paintStats() {
    if (!user) return;
    const stat = (n, l, onclick, key) => h('button.lf-stat', { onclick, 'data-stat': key }, h('b', fmtNum(n)), h('span', l));
    mount(statsEl, 
      stat(user.followerCount, 'Legends', () => navigate(`/legend/${uid}/legends?tab=followers`), 'followers'),
      stat(user.followingCount, 'Following', () => navigate(`/legend/${uid}/legends?tab=following`), 'following'),
      stat(user.postCount, 'Posts', () => content.scrollIntoView({ behavior: 'smooth' }), 'posts'),
      stat(stats ? stats.power : 0, 'Flames', () => mine ? navigate('/insights') : toast(`${fmtNum(stats?.all || 0)} flames · ${fmtNum(stats?.daily || 0)} Daily Flames`), 'flames'));
  }

  function canSeeContent() { return mine || !user.isPrivate || store.get().following.has(uid); }

  function paint() {
    if (!user) {
      mount(container, h('div.page', empty({ icon: 'legend', title: 'Legend not found', text: 'This Legend File doesn\'t exist or was removed.', action: h('button.btn', { onclick: () => navigate('/home') }, 'Go home') })));
      return;
    }
    const blocked = store.get().blocked.has(uid);
    const cover = h('div.lf-cover', user.cover ? h('img', { src: safeUrl(user.cover), alt: '' }) : h('div.grid-lines'));
    const av = avatar(user, 'xl', { ring: true, live: user.isLive });
    if (user.isLive) { av.style.cursor = 'pointer'; av.addEventListener('click', () => navigate(`/live/${uid}`)); }

    const actions = mine
      ? [h('button.btn', { onclick: () => navigate('/edit-profile'), 'data-edit-profile': '1' }, raw(icon('edit', 16)), 'Edit Legend File'),
         h('button.btn', { onclick: () => navigate('/insights') }, raw(icon('chart', 16)), 'Insights'),
         h('button.icon-btn.solid', { 'aria-label': 'Settings', onclick: () => navigate('/settings') }, raw(icon('settings', 20)))]
      : blocked
        ? [h('button.btn.btn-danger', { onclick: async () => { await unblock(uid); toast('Unblocked.'); paint(); } }, 'Unblock')]
        : [followButton(uid, { size: 'md', onChange: () => { paintStats(); loadTab(); } }),
           h('button.btn', { 'data-message': uid, onclick: () => navigate(`/messages/${uid}`) }, raw(icon('message', 16)), 'Message'),
           giftingOpen() && h('button.icon-btn.solid', { 'aria-label': 'Send gift', onclick: () => openGiftPanel({ uid, name: user.displayName }, { type: 'profile', id: uid }) }, raw(icon('gift', 20))),
           h('button.icon-btn.solid', { 'aria-label': 'More', 'data-profile-more': '1', onclick: moreMenu }, raw(icon('more', 20)))];

    mount(container, h(`div.lf.accent-${user.accent}`,
      cover,
      h('div.lf-inner',
        h('div.lf-head', av,
          h('div.grow', { style: { paddingBottom: '6px', minWidth: 0 } },
            h('div.lf-name.truncate', user.displayName, user.isPrivate ? h('span', { style: { marginLeft: '6px', color: 'var(--muted)' } }, raw(icon('lock', 16))) : null),
            h('div.lf-user', `@${user.username}`, followsMe ? h('span.pill.pill-blue', { style: { marginLeft: '8px' } }, store.get().following.has(uid) ? 'Bonded Legend' : 'Follows you') : null))),
        user.isLive ? h('button.btn.btn-live.btn-block', { style: { marginTop: '12px' }, onclick: () => navigate(`/live/${uid}`) }, raw(icon('live', 18)), 'LIVE NOW — Join') : null,
        user.bio ? h('p.lf-bio', user.bio) : null,
        h('div.lf-links',
          user.location ? h('span.row.gap-sm', raw(icon('globe', 14)), user.location) : null,
          user.website ? h('a.row.gap-sm', { href: safeUrl(user.website), target: '_blank', rel: 'noopener noreferrer nofollow' }, raw(icon('link', 14)), user.website.replace(/^https?:\/\//, '')) : null,
          user.createdAt ? h('span', `Legend since ${new Date(user.createdAt.toDate?.() || user.createdAt).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })}`) : null),
        statsEl,
        h('div.lf-actions', actions),
        tabsEl, content)));
    paintStats(); paintTabs(); loadTab();
  }

  function paintTabs() {
    mount(tabsEl, ...[['videos', 'Videos'], ['photos', 'Photos'], ['notes', 'Notes'], ['replays', 'Replays'], ['battles', 'Battles']].map(([t, l]) =>
      h(`button.tab${t === tab ? '.active' : ''}`, { role: 'tab', 'data-tab': t, onclick: () => { tab = t; history.replaceState(null, '', `#/legend/${uid}?tab=${t}`); paintTabs(); loadTab(); } }, l)));
  }

  let stopScroll = null, loadGen = 0;
  async function loadTab() {
    stopScroll?.(); stopScroll = null;
    const myGen = ++loadGen;
    if (store.get().blocked.has(uid)) return mount(content, empty({ icon: 'block', title: 'You blocked this Legend', text: 'Unblock to see their posts.' }));
    if (!canSeeContent()) return mount(content, empty({ icon: 'lock', title: 'This Legend File is private', text: `Follow ${user.displayName} to see their posts.` }));
    mount(content, loader());
    if (tab === 'battles') return loadBattles(myGen);
    if (tab === 'replays') return loadReplays(myGen);
    const type = { videos: 'video', photos: 'photo', notes: 'text' }[tab];
    const grid = h('div.grid3'), sentinel = h('div', { style: { height: '1px' } });
    let cursor = null, done = false, busy = false, shown = 0;
    const more = async () => {
      if (busy || done) return; busy = true;
      try {
        const r = await userPosts(uid, { cursor, max: 30 });
        if (myGen !== loadGen) return;
        cursor = r.cursor; done = r.done;
        // Live replays have their own tab; clips waiting for approval (or not approved) aren't shown.
        const items = r.posts.filter(p => p.mediaType === type && p.kind !== 'replay' && (p.kind !== 'clip' || p.status === 'published'));
        items.forEach(p => grid.appendChild(postTile(p))); shown += items.length;
        if (!shown && done) mount(content, empty({ icon: type === 'video' ? 'video' : type === 'photo' ? 'image' : 'edit', title: mine ? `Share your first ${type === 'text' ? 'note' : type}` : `No ${tab} yet`, action: mine ? h('button.btn.btn-primary', { onclick: () => navigate(`/create/${type}`) }, 'Create') : null }));
        else if (shown < 9 && !done) { busy = false; return more(); }
      } catch (e) { console.error(e); mount(content, empty({ icon: 'shield', title: 'Couldn\'t load posts', text: errMsg(e) })); }
      busy = false;
    };
    await more();
    if (myGen !== loadGen) return;
    if (shown) { mount(content, grid, sentinel); stopScroll = infiniteScroll(sentinel, more); }
  }

  async function loadReplays(myGen) {
    const grid = h('div.live-grid'), sentinel = h('div', { style: { height: '1px' } });
    let cursor = null, done = false, busy = false, shown = 0;
    const head = mine ? h('div.row.between', { style: { marginBottom: '10px' } }, h('span.small.muted', 'Only you see replays that are private or still saving.'),
      h('button.btn.btn-xs', { 'data-manage-replays': '1', onclick: () => navigate('/replays') }, raw(icon('film', 14)), 'Replays & clips')) : null;
    const more = async () => {
      if (busy || done) return; busy = true;
      try {
        const r = await userReplays(uid, { cursor });
        if (myGen !== loadGen) return;
        cursor = r.cursor; done = r.done;
        r.items.forEach(x => grid.appendChild(replayCard(x))); shown += r.items.length;
        if (!shown && done) mount(content, head, empty({ icon: 'replay', title: mine ? 'No replays yet' : 'No replays yet', text: mine ? 'Go live with "Record a replay" on, and your live is saved here when it ends.' : `${user.displayName}'s saved lives will show up here.`, action: mine ? h('button.btn.btn-live', { onclick: () => navigate('/go-live') }, 'Go Live') : null }));
      } catch (e) { console.error(e); mount(content, empty({ icon: 'shield', title: 'Couldn\'t load replays', text: errMsg(e) })); done = true; }
      busy = false;
    };
    await more();
    if (myGen !== loadGen) return;
    if (shown) { mount(content, head, grid, sentinel); if (!done) stopScroll = infiniteScroll(sentinel, more); }
  }

  /* Battles: the Host vs Host record (stored per Legend, battleStats: wins, losses, draws, best and
     current win streak), the most battled opponents and the latest battles with their length,
     final score and date (from the stored battles, services/battles.js), and stage battles' record. */
  async function loadBattles(myGen) {
    try {
      const [{ list, record, stats: st, hvh }, hvg] = await Promise.all([Battles.battleHistory(uid),
        Battles.getModeRecord(uid, 'guests').catch(e => { console.warn('[battle] guests record', e.code || e); return null; })]);
      if (myGen !== loadGen) return;
      const stats = st || { total: list.length, ...record, winPct: list.length ? Math.round((record.wins / list.length) * 100) : 0, longestStreak: 0, currentStreak: 0, opponents: [] };
      // The figures: the Legend's Host vs Host record as stored (battleStats: every battle counted
      // once, kept for good); older app versions without it fall back to the latest battles.
      const rec = hvh || { total: stats.total, wins: stats.wins, losses: stats.losses, draws: stats.draws, best: stats.longestStreak, streak: stats.currentStreak };
      const winPct = rec.total ? Math.round((rec.wins / rec.total) * 100) : 0;
      const rows = list.map(b => {
        const { opp, mine: mineScore, theirs, result: res } = b;
        const len = b.durationSec ? `${Math.max(1, Math.round(b.durationSec / 60))} min` : '';
        const round = (b.round || 1) > 1 ? ` · round ${b.round}` : '';
        return h('div.list-item', { onclick: () => navigate(`/legend/${opp.uid}`), 'data-battle': b.id, 'data-result': res }, avatar({ displayName: opp.avatarName || opp.name.replace(/^vs /, ''), avatar: opp.avatar }, 'sm'),
          h('div.meta', h('div.name.truncate', opp.name), h('div.sub', `${fmtNum(mineScore)} – ${fmtNum(theirs)} taps${len ? ` · ${len}` : ''}${round} · ${timeAgo(b.endedAt || b.endsAt)}`)),
          h(`span.pill${res === 'WIN' ? '.pill-blue' : '.pill-dark'}`, res));
      });
      const card = (k, v, label) => h('div.stat-card', { 'data-stat': k }, h('b', v), h('span', label));
      const gcard = (k, v, label) => h('div.stat-card', { 'data-gstat': k }, h('b', v), h('span', label));
      const opps = (stats.opponents || []).map(o => h('div.list-item', { onclick: () => navigate(`/legend/${o.uid}`), 'data-opponent': o.uid }, avatar({ displayName: o.name, avatar: o.avatar }, 'sm'),
        h('div.meta', h('div.name.truncate', o.name), h('div.sub', `${o.battles} ${o.battles === 1 ? 'battle' : 'battles'} · ${o.wins}–${o.losses}${o.draws ? `–${o.draws}` : ''}`))));
      mount(content,
        h('div.section', h('div.label', 'Host vs Host')),
        h('div.stat-cards.battle-stats', { style: { marginBottom: '12px' }, 'data-battle-stats': '1' },
          card('total', fmtNum(rec.total), 'Battles'),
          card('wins', fmtNum(rec.wins), 'Wins'),
          card('losses', fmtNum(rec.losses), 'Losses'),
          card('draws', fmtNum(rec.draws), 'Draws'),
          card('winPct', `${winPct}%`, 'Win rate'),
          card('bestStreak', fmtNum(rec.best), 'Best win streak'),
          card('currentStreak', fmtNum(rec.streak), 'Current win streak')),
        // Duels finished before the records began (or by an app without them) are listed below but not counted.
        hvh && stats.duels > hvh.total ? h('p.tiny.muted', { style: { margin: '-4px 0 10px' }, 'data-record-note': '1' }, 'Host vs Host battles from before the record began are listed below but not counted here.') : null,
        // Host vs Guests: battles on a live's stage, everyone on their own (stored: battleStats/{uid}/modes/guests).
        // Counted only when this Legend battled: a host who only hosted gets nothing.
        hvg?.total ? [h('div.section', h('div.label', 'Host vs Guests')),
          h('div.stat-cards.battle-stats', { style: { marginBottom: '12px' }, 'data-guest-stats': '1' },
            gcard('total', fmtNum(hvg.total), 'Battles'),
            gcard('wins', fmtNum(hvg.wins), 'Wins'),
            gcard('losses', fmtNum(hvg.losses), 'Losses'),
            gcard('draws', fmtNum(hvg.draws), 'Draws'),
            gcard('winPct', `${Math.round((hvg.wins / hvg.total) * 100)}%`, 'Win rate'),
            gcard('bestStreak', fmtNum(hvg.best), 'Best win streak'),
            gcard('currentStreak', fmtNum(hvg.streak), 'Current win streak'))] : null,
        opps.length ? [h('div.section', h('div.label', 'Most battled')), h('div.list', { 'data-opponents': '1', style: { marginBottom: '12px' } }, opps)] : null,
        rows.length ? [h('div.section', h('div.label', 'Recent battles')), h('div.list', rows)] : empty({ icon: 'battle', title: 'No battles yet', text: mine ? 'Go live and challenge another live Legend.' : '' }),
        // Stage battles (the people on one live's stage) have their own record, from the latest battles.
        stats.stage?.total ? h('p.tiny.muted', { style: { marginTop: '10px' }, 'data-stage-record': `${stats.stage.wins}-${stats.stage.losses}-${stats.stage.draws}` },
          `Stage battles${stats.capped ? ' (latest)' : ''}: ${fmtNum(stats.stage.wins)} ${stats.stage.wins === 1 ? 'win' : 'wins'} · ${fmtNum(stats.stage.losses)} ${stats.stage.losses === 1 ? 'loss' : 'losses'} · ${fmtNum(stats.stage.draws)} ${stats.stage.draws === 1 ? 'draw' : 'draws'}`) : null);
    } catch (e) { mount(content, empty({ icon: 'shield', title: 'Couldn\'t load battles', text: errMsg(e) })); }
  }

  function moreMenu() {
    actionSheet(user.displayName, [
      { label: 'Share Legend File', icon: 'share', onClick: async () => { const url = `${location.origin}${location.pathname}#/legend/${uid}`; try { await (navigator.share ? navigator.share({ title: user.displayName, url }) : navigator.clipboard.writeText(url)); if (!navigator.share) toast('Link copied.'); } catch {} } },
      followsMe && { label: 'Remove from my Legends', icon: 'users', onClick: async () => {
        if (await confirmSheet({ title: 'Remove follower?', message: `${user.displayName} will no longer follow you. They won't be notified.`, confirm: 'Remove' })) {
          try { await removeFollower(uid); followsMe = false; toast('Removed.'); paint(); } catch (e) { toast(errMsg(e), { type: 'error' }); }
        }
      } },
      { label: 'Report', icon: 'flag', danger: true, onClick: () => reportSheet({ type: 'user', targetId: uid, targetUid: uid, title: `Report ${user.displayName}` }) },
      { label: 'Block', icon: 'block', danger: true, onClick: async () => {
        if (await confirmSheet({ title: `Block ${user.displayName}?`, message: 'They won\'t be able to follow or message you, and you won\'t see their content.', confirm: 'Block', danger: true })) {
          try { await block(uid); toast(`${user.displayName} blocked.`); paint(); } catch (e) { toast(errMsg(e), { type: 'error' }); }
        }
      } },
    ]);
  }

  return () => { unsub(); stopScroll?.(); };
}

/** Dashboard: live platform figures from the Worker (no cached or sample numbers). */
import { h, raw, mount } from '../../core/dom.js';
import { icon } from '../../ui/icons.js';
import { admin } from '../../services/admin.js';
import { panel, statCard, loading, errorBlock, n, metric, ago, words, actionBtn } from '../../ui/admin/kit.js';

const HEALTH_LABEL = {
  firestore: 'Database (Firestore)', realtime_database: 'Realtime database (presence)', auth_admin: 'Account admin (sign-in blocking, email lookup)',
  r2_storage: 'File storage (R2)', service_account: 'Server credentials', turn_relay: 'Live relay (TURN)', cloud_video: 'Live video through Cloudflare', gifting: 'Gifting', maintenance: 'Maintenance mode',
};

export async function render(el, { can, go }) {
  const stats = h('div.adm-stack');
  const health = h('div');
  const refreshed = h('span.adm-sub');
  el.append(
    h('div.adm-toolbar', refreshed, h('div.grow'), actionBtn('Refresh', () => loadAll(), { ic: 'replay', id: 'refresh' })),
    stats,
    panel({ title: 'Platform health', sub: 'Each service checked now, from the server.', id: 'health' }, health));
  let timer = null;
  async function loadAll() {
    if (!stats.childElementCount) mount(stats, loading('Loading the dashboard…'));
    else stats.classList.add('adm-refetch');
    try {
      const d = await admin('dashboard');
      stats.classList.remove('adm-refetch');
      paint(d);
      refreshed.textContent = `Updated ${new Date(d.generatedAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' })}`;
    } catch (e) { stats.classList.remove('adm-refetch'); mount(stats, errorBlock(e, loadAll)); }
    if (can('dashboard.view')) admin('health').then(paintHealth).catch(e => mount(health, errorBlock(e)));
  }
  function paint(d) {
    const u = d.users || {}, l = d.live || {}, c = d.coins || {}, g = d.gifts || {}, m = d.moderation || {};
    const liveErr = l.error ? l : null;
    mount(stats,
      panel({ title: 'Legends', id: 'users' }, h('div.adm-stats',
        statCard({ label: 'Registered', value: u.registered, ic: 'users', id: 'registered', sub: metric(u.newToday) != null ? `+${n(u.newToday)} today` : null, onClick: can('users.view') ? () => go('users') : null }),
        statCard({ label: 'Online now', value: u.online, ic: 'dot', tone: 'green', id: 'online', sub: u.onlineInLegends != null ? `${n(u.onlineInLegends)} in LEGENDS` : 'From live presence' }),
        statCard({ label: 'Active today', value: u.activeToday, ic: 'sparkle', id: 'active-today', sub: 'Opened the app today' }),
        statCard({ label: 'Active · 7 days', value: u.active7d, ic: 'chart', id: 'active-7d', sub: metric(u.active30d) != null ? `${n(u.active30d)} in 30 days` : null }))),
      panel({ title: 'Live now', id: 'live' }, h('div.adm-stats',
        statCard({ label: 'Livestreams', value: liveErr || l.active, ic: 'live', tone: 'live', id: 'lives', onClick: can('live.view') ? () => go('live') : null }),
        statCard({ label: 'Co-hosts on stage', value: liveErr || l.cohosts, ic: 'users', id: 'cohosts' }),
        statCard({ label: 'Viewers watching', value: liveErr || l.viewers, ic: 'eye', id: 'viewers' }),
        statCard({ label: 'Battles running', value: d.battles?.active, ic: 'battle', tone: 'violet', id: 'battles', sub: 'Scored by taps only', onClick: can('battles.view') ? () => go('battles') : null }))),
      panel({ title: 'Coins & gifts', id: 'coins' }, h('div.adm-stats',
        statCard({ label: 'Coins in wallets', value: c.error ? c : c.circulation, ic: 'coin', tone: 'gold', id: 'circulation', sub: c.wallets != null ? `${n(c.wallets)} wallets` : null, onClick: can('wallets.view') ? () => go('wallets') : null }),
        statCard({ label: 'Creator earnings (available)', value: c.creatorAvailable, ic: 'coin', tone: 'gold', id: 'earnings', sub: c.creatorLifetime != null ? `${n(c.creatorLifetime)} lifetime` : null }),
        statCard({ label: 'Gifts · 24 hours', value: g.last24h?.error ? g.last24h : g.last24h?.count, ic: 'gift', id: 'gifts-24h', sub: g.last24h?.coins != null ? `${n(g.last24h.coins)} coins` : null }),
        statCard({ label: 'Gifts · 7 days', value: g.last7d?.error ? g.last7d : g.last7d?.count, ic: 'gift', id: 'gifts-7d', sub: g.last7d?.coins != null ? `${n(g.last7d.coins)} coins` : null }))),
      panel({ title: 'Needs attention', id: 'attention' }, h('div.adm-stats',
        statCard({ label: 'Pending reports', value: m.pendingReports, ic: 'flag', tone: metric(m.pendingReports) ? 'red' : 'blue', id: 'reports', onClick: can('moderation.view') ? () => go('moderation') : null }),
        statCard({ label: 'Open appeals', value: m.openAppeals, ic: 'comment', id: 'appeals', onClick: can('appeals.manage') ? () => go('moderation', { tab: 'appeals' }) : null }),
        statCard({ label: 'Coin requests to approve', value: m.pendingAdjustments, ic: 'coin', id: 'pending-coins', onClick: can('wallets.view') ? () => go('wallets', { tab: 'pending' }) : null }))));
  }
  function paintHealth(r) {
    mount(health, h('ul.adm-health', ...r.checks.map(c => h('li', { 'data-health': c.name, 'data-ok': c.ok ? '1' : '0' },
      h(`span.adm-status.${c.ok ? 'good' : 'critical'}`, raw(icon(c.ok ? 'check' : 'close', 14)), c.ok ? 'OK' : 'Problem'),
      h('span.grow', h('b', HEALTH_LABEL[c.name] || words(c.name)), h('small.muted', ` ${c.detail || ''}`)),
      h('span.tiny.muted', `${n(c.ms)} ms`)))),
      h('p.tiny.muted', `Admin API ${r.version} · checked ${ago(r.at)}`));
  }
  loadAll();
  timer = setInterval(() => { if (document.visibilityState === 'visible') loadAll(); }, 60e3);
  return () => clearInterval(timer);
}

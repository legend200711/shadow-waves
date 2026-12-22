/** User management: search, account information, restrictions, roles and history. */
import { h, raw, mount } from '../../core/dom.js';
import { icon } from '../../ui/icons.js';
import { admin } from '../../services/admin.js';
import { panel, table, badge, userChip, kv, load, n, dateTime, dateOnly, ago, words, tabs, searchInput, actionBtn, copyBtn, emptyBlock } from '../../ui/admin/kit.js';
import * as act from '../../ui/admin/actions.js';

export function statusBadges(u) {
  const r = u.restriction || {};
  const out = [];
  if (r.account?.status === 'banned') out.push(badge('Banned', 'red'));
  else if (r.account?.status === 'suspended') out.push(badge(r.account.until ? `Suspended until ${dateOnly(r.account.until)}` : 'Suspended', 'orange'));
  if (r.live) out.push(badge(`No live until ${dateOnly(r.live.until)}`, 'orange'));
  if (u.adminRole) out.push(badge(words(u.adminRole.role || u.adminRole), 'gold'));
  if (u.isLive) out.push(badge('Live now', 'live'));
  if (!out.length) out.push(badge('Active', 'green'));
  return h('span.adm-badges', ...out);
}

export async function render(el, sctx) {
  const uid = sctx.query.get('uid');
  if (uid) return detail(el, uid, sctx);
  return list(el, sctx);
}

function list(el, { query, go }) {
  let q = query.get('q') || '', filter = query.get('filter') || '';
  const results = h('div');
  const FILTERS = [['', 'All'], ['suspended', 'Suspended'], ['banned', 'Banned'], ['live_restricted', 'Live restricted'], ['admins', 'Admins']];
  const chips = h('div');
  const paintChips = () => mount(chips, tabs(FILTERS, filter, f => { filter = f; paintChips(); run(); }));
  const run = () => load(results, () => admin('users/search', { q, filter }), d => table({
    rows: d.users, rowId: u => u.uid, onRow: u => go('users', { uid: u.uid }),
    empty: q ? 'No Legend matches that search.' : filter ? 'Nobody here.' : 'Search by @name, display name, email or account id.',
    columns: [
      { label: 'Legend', cell: u => userChip(u) },
      { label: 'Status', cell: u => statusBadges(u) },
      { label: 'Joined', cell: u => dateOnly(u.createdAt) },
      { label: 'Last active', cell: u => ago(u.lastActiveAt) },
      { label: 'Followers', cell: u => n(u.followerCount), cls: 'num' },
    ],
  }));
  paintChips();
  el.append(panel({ title: 'Find a Legend', sub: 'Search by @name, display name, email address or account id.', id: 'user-search' },
    searchInput({ placeholder: '@name, name, email or id', value: q, id: 'users', onSearch: v => { q = v; run(); } }), chips, results));
  run();
}

async function detail(el, uid, sctx) {
  const { can, go, me } = sctx;
  const body = h('div.adm-stack');
  el.append(h('div.adm-toolbar', h('button.btn.btn-sm.btn-ghost', { onclick: () => go('users') }, raw(icon('back', 14)), 'All users')), body);
  const reload = () => load(body, () => admin('users/get', { uid }), d => paint(d));
  const after = r => { if (r) reload(); };
  function paint(d) {
    const u = d.user, r = u.restriction || {};
    const isAdmin = !!d.adminRole;
    const ownerAcct = d.adminRole?.role === 'owner';
    const guarded = ownerAcct && uid !== me.admin.uid; // the owner's account, seen by another admin: the Worker refuses these
    const acc = r.account?.status;
    const actions = [
      !guarded && can('users.warn') ? actionBtn('Warn', () => act.warnUser(u).then(after), { ic: 'flag', id: 'warn' }) : null,
      !guarded && can('users.suspend') && acc !== 'banned' ? (acc === 'suspended'
        ? actionBtn('Restore', () => act.liftRestriction(u, 'restore').then(after), { ic: 'check', id: 'restore' })
        : actionBtn('Suspend', () => act.suspendUser(u).then(after), { ic: 'lock', tone: 'danger', id: 'suspend' })) : null,
      !guarded && can('users.ban') ? (acc === 'banned'
        ? actionBtn('Unban', () => act.liftRestriction(u, 'unban').then(after), { ic: 'check', id: 'unban' })
        : actionBtn('Ban', () => act.banUser(u).then(after), { ic: 'block', tone: 'danger', id: 'ban' })) : null,
      !guarded && can('live.manage') ? (r.live
        ? actionBtn('Allow live', () => act.liftRestriction(u, 'live').then(after), { ic: 'live', id: 'live-allow' })
        : actionBtn('Restrict live', () => act.restrictLive(u).then(after), { ic: 'live', tone: 'danger', id: 'live-restrict' })) : null,
      d.wallet && (can('wallets.promo') || can('wallets.correct')) ? actionBtn('Coins', () => act.adjustCoins(u, me.admin).then(after), { ic: 'coin', id: 'coins' }) : null,
      can('roles.manage') && !ownerAcct && uid !== me.admin.uid ? actionBtn(isAdmin ? 'Change role' : 'Make admin', () => act.setRole(u, d.adminRole).then(after), { ic: 'crown', id: 'role' }) : null,
      can('roles.manage') && isAdmin && !ownerAcct ? actionBtn('Remove admin', () => act.removeRole(u).then(after), { ic: 'close', tone: 'danger', id: 'role-remove' }) : null,
      can('security.manage') && isAdmin && d.adminRole.twoFactor && uid !== me.admin.uid ? actionBtn('Reset 2FA', () => act.reset2fa(u).then(after), { ic: 'lock', id: 'reset-2fa' }) : null,
    ].filter(Boolean);
    const a = d.auth || {};
    const nodes = [
      h('section.adm-panel.adm-hero-user', { 'data-user': u.uid },
        h('div.adm-hero-row', userChip(u, { sub: u.username ? `@${u.username}` : 'No Legend name yet' }), statusBadges({ ...u, adminRole: d.adminRole })),
        u.bio ? h('p.small.muted', u.bio) : null,
        h('div.adm-idline', h('code', u.uid), copyBtn(u.uid, 'Copy id'), h('a.btn.btn-xs.btn-ghost', { href: `#/legend/${u.uid}`, target: '_blank', rel: 'noopener' }, 'Open profile')),
        actions.length ? h('div.adm-actions.wrap', ...actions) : null,
        guarded ? h('p.tiny.muted', { 'data-owner-protected': '1' }, 'This is the permanent owner account. No other admin can warn, suspend, ban or restrict it, end its live, remove its posts or change its role.')
          : (actions.length ? null : h('p.tiny.muted', 'Your role can view this account but not change it.'))),
      h('div.adm-grid2',
        panel({ title: 'Account', id: 'account' }, kv([
          ['Email', d.email || a.email || '—'],
          a.unavailable ? ['Sign-in info', `Not available (${a.reason})`] : ['Email verified', a.emailVerified ? 'Yes' : 'No'],
          a.providers ? ['Sign-in methods', a.providers.map(p => ({ password: 'Email & password', 'google.com': 'Google' }[p] || p)).join(', ') || '—'] : null,
          ['Joined', dateTime(u.createdAt)],
          a.lastLoginAt ? ['Last sign-in', dateTime(a.lastLoginAt)] : null,
          ['Last active in the app', u.lastActiveAt ? dateTime(u.lastActiveAt) : '—'],
          a.disabled != null ? ['Sign-in', a.disabled ? h('b.error-text', 'Blocked') : 'Allowed'] : null,
          ['Private account', u.isPrivate ? 'Yes' : 'No'],
        ])),
        panel({ title: 'Activity', id: 'activity' }, kv([
          ['Followers', n(u.followerCount)], ['Following', n(u.followingCount)], ['Posts', n(u.postCount)],
          ['Gift coins received', n(u.giftCoinsReceived)],
          ['Reports against', typeof d.reportsAgainst === 'number' ? n(d.reportsAgainst) : '—'],
          ['Reports filed', typeof d.reportsFiled === 'number' ? n(d.reportsFiled) : '—'],
          ['Warnings', n(u.moderation?.warnings || 0)],
        ]))),
      d.wallet ? panel({ title: 'Wallet', id: 'wallet', actions: [h('button.btn.btn-sm', { onclick: () => go('wallets', { uid }) }, 'Open wallet')] }, kv([
        ['Shadow Coins', n(d.wallet.coins)], ['Spent on gifts', n(d.wallet.totalSpent)],
        ['Creator earnings available', n(d.wallet.earningsAvailable)], ['Creator earnings lifetime', n(d.wallet.earningsLifetime)],
        ['TEST coins', d.wallet.testCoins ? 'Unlimited (testing)' : 'No'],
      ])) : null,
      d.adminRole ? panel({ title: 'Admin access', id: 'admin-role' }, kv([
        ['Role', d.adminRole.permanent ? `${d.adminRole.label} (permanent)` : d.adminRole.label], ['Two-factor sign-in', d.adminRole.twoFactor ? 'On' : 'Off'],
        ['Permissions', h('div.adm-perms', ...d.adminRole.permissions.map(p => h('code', p)))],
      ])) : null,
      panel({ title: 'Moderation cases', id: 'cases' }, d.cases?.length ? table({ rows: d.cases, columns: [
        { label: 'When', cell: x => dateTime(x.at) },
        { label: 'Action', cell: x => badge(words(x.type), /ban|suspen|restrict|removal/.test(x.type) ? 'orange' : 'blue') },
        { label: 'Reason', cell: x => x.reason },
        { label: 'By', cell: x => x.byName || x.by || '—' },
        { label: 'Until', cell: x => (x.until ? dateOnly(x.until) : '—') },
      ] }) : emptyBlock('No moderation history.', 'shield')),
      d.appeals?.length ? panel({ title: 'Appeals', id: 'appeals' }, table({ rows: d.appeals, columns: [
        { label: 'When', cell: x => dateTime(x.createdAt) }, { label: 'Status', cell: x => badge(x.status, x.status === 'open' ? 'blue' : x.status === 'approved' ? 'green' : 'red') },
        { label: 'Message', cell: x => x.message }, { label: 'Answer', cell: x => x.response || '—' },
      ] })) : null,
      can('users.history') ? historyPanel(uid) : null,
    ];
    return nodes.filter(Boolean);
  }
  reload();
}

function historyPanel(uid) {
  const box = h('div');
  const p = panel({ title: 'Account history', sub: 'Everything recorded about this account, newest first.', id: 'history' }, box);
  load(box, () => admin('users/history', { uid }), d => (d.history.length ? h('ol.adm-timeline', ...d.history.map(e => h('li', { 'data-kind': e.kind },
    h('span.adm-tl-dot'),
    h('div', h('div.adm-tl-head', h('b', cap(e.title)), h('span.tiny.muted', dateTime(e.at))),
      e.detail ? h('p.small', e.detail) : null,
      e.response ? h('p.small.muted', `Answer: ${e.response}`) : null,
      e.by ? h('p.tiny.muted', `By ${e.by}${e.role ? ` (${words(e.role)})` : ''}`) : null,
      e.status ? h('p.tiny.muted', `Status: ${e.status}`) : null)))) : emptyBlock('Nothing recorded yet.')));
  return p;
}
const cap = s => (s ? s[0].toUpperCase() + s.slice(1) : s);

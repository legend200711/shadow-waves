/** Livestream management: active lives, hosts, co-hosts, viewers, reports, ending and restrictions. */
import { h, raw, mount } from '../../core/dom.js';
import { icon } from '../../ui/icons.js';
import { admin } from '../../services/admin.js';
import { panel, table, badge, userChip, kv, load, n, dateTime, ago, words, actionBtn, emptyBlock } from '../../ui/admin/kit.js';
import * as act from '../../ui/admin/actions.js';
import { battleCard } from './battles.js';

export async function render(el, sctx) {
  const host = sctx.query.get('host');
  if (host) return room(el, host, sctx);
  return list(el, sctx);
}

function list(el, { go, can }) {
  const box = h('div');
  const run = () => load(box, () => admin('live/list'), d => table({
    rows: d.lives, rowId: r => r.host, onRow: r => go('live', { host: r.host }), empty: 'Nobody is live right now.',
    columns: [
      { label: 'Host', cell: r => userChip({ uid: r.host, displayName: r.hostName, username: r.hostUsername }, { sub: r.title }) },
      { label: 'Viewers', cell: r => (r.viewers == null ? n(r.viewerCounter) : n(r.viewers)), cls: 'num' },
      { label: 'Co-hosts', cell: r => (r.cohosts.length ? r.cohosts.map(c => c.name || c.uid).join(', ') : '—') },
      { label: 'Battle', cell: r => (r.battleId ? badge('In a battle', 'violet') : '—') },
      { label: 'Started', cell: r => ago(r.startedAt) },
      { label: 'Reports', cell: r => (r.reports ? badge(String(r.reports), 'red') : '—') },
      { label: '', cell: r => (r.stale ? badge('No heartbeat', 'orange') : badge('Live', 'live')) },
    ],
  }));
  el.append(panel({ title: 'Live now', sub: 'Viewer counts come from live presence, not from the counter the host\'s app writes.', id: 'lives',
    actions: [actionBtn('Refresh', run, { ic: 'replay', id: 'refresh' })] }, box));
  run();
  const timer = setInterval(() => { if (document.visibilityState === 'visible' && box.isConnected) run(); }, 30e3);
  return () => clearInterval(timer);
}

function room(el, host, { go, can }) {
  const body = h('div.adm-stack');
  el.append(h('div.adm-toolbar', h('button.btn.btn-sm.btn-ghost', { onclick: () => go('live') }, raw(icon('back', 14)), 'All lives')), body);
  const reload = () => load(body, () => admin('live/get', { host }), d => {
    const l = d.live, on = l.status === 'live';
    const hostUser = { uid: l.host, username: l.hostUsername, displayName: l.hostName };
    return [
      h('section.adm-panel.adm-hero-user', { 'data-live': host },
        h('div.adm-hero-row', userChip(hostUser, { sub: l.title || 'Live' }), on ? badge(l.stale ? 'No heartbeat' : 'Live', l.stale ? 'orange' : 'live') : badge(`Ended${l.endedBy === 'admin' ? ' by an admin' : ''}`, 'blue')),
        h('div.adm-actions.wrap',
          on && can('live.manage') ? actionBtn('End broadcast', () => act.endLive(l).then(r => r && reload()), { ic: 'close', tone: 'danger', id: 'end-live' }) : null,
          can('live.manage') ? actionBtn('Restrict going live', () => act.restrictLive(hostUser).then(r => r && reload()), { ic: 'lock', id: 'live-restrict' }) : null,
          h('a.btn.btn-sm.btn-ghost', { href: `#/live/${host}`, target: '_blank', rel: 'noopener' }, raw(icon('eye', 14)), 'Watch'),
          h('button.btn.btn-sm.btn-ghost', { onclick: () => go('users', { uid: host }) }, 'Host account'))),
      h('div.adm-grid2',
        panel({ title: 'Broadcast' }, kv([
          ['Category', l.category || '—'], ['Started', dateTime(l.startedAt)], ['Last heartbeat', ago(l.heartbeatAt)],
          ['Viewers (presence)', n(l.viewers)], ['Viewer counter', n(l.viewerCounter)], ['Gifts', n(l.giftCount)], ['Flames', n(l.flames)],
          ['Layout', l.layout || 'auto'], ['Recording', l.recording ? words(l.recording) : 'No'], ['Co-hosting with a live', l.link || '—'],
        ])),
        panel({ title: `Co-hosts (${l.cohosts.length})` }, l.cohosts.length ? table({ rows: l.cohosts, columns: [
          { label: 'Co-host', cell: c => userChip({ uid: c.uid, displayName: c.name, username: c.username }) },
          { label: '', cell: c => h('button.btn.btn-xs.btn-ghost', { onclick: () => go('users', { uid: c.uid }) }, 'Account') },
        ] }) : emptyBlock('No co-hosts on stage.', 'users'))),
      d.battle ? panel({ title: 'Battle on this live' }, battleCard(d.battle)) : null,
      panel({ title: `Reports (${d.reports.length})`, id: 'live-reports' }, d.reports.length ? table({ rows: d.reports, columns: [
        { label: 'When', cell: r => dateTime(r.createdAt) }, { label: 'Reason', cell: r => r.reason }, { label: 'Details', cell: r => r.details || '—' },
        { label: 'Status', cell: r => badge(r.status, r.status === 'open' ? 'red' : 'green') },
        { label: '', cell: r => h('button.btn.btn-xs', { onclick: () => go('moderation', { report: r.id }) }, 'Review') },
      ] }) : emptyBlock('No reports on this live.', 'flag')),
      panel({ title: `Watching (${d.viewers.length})` }, d.viewers.length ? h('div.adm-chips', ...d.viewers.slice(0, 120).map(v => h('button.chip', { onclick: () => go('users', { uid: v.uid }) }, v.name || v.uid.slice(0, 8)))) : emptyBlock('No viewers right now.', 'eye')),
      panel({ title: 'Recent chat' }, d.chat.length ? h('ul.adm-chat', ...d.chat.map(m => h('li', { 'data-type': m.type },
        h('span.tiny.muted', ago(m.at)), h('b', m.name || (m.type === 'system' ? 'LEGENDS' : '')), h('span', m.type === 'gift' ? `sent ${m.giftName || 'a gift'}` : m.text)))) : emptyBlock('No chat yet.', 'comment')),
    ].filter(Boolean);
  });
  reload();
}

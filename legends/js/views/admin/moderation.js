/** Moderation center: reports (users, posts, comments, lives, messages), cases, restrictions and appeals. */
import { h, raw, mount, safeUrl } from '../../core/dom.js';
import { icon } from '../../ui/icons.js';
import { admin } from '../../services/admin.js';
import { panel, table, badge, userChip, kv, load, dateTime, dateOnly, words, tabs, actionBtn, formSheet, typedConfirm, emptyBlock } from '../../ui/admin/kit.js';
import * as act from '../../ui/admin/actions.js';
import { statusBadges } from './users.js';

const TYPE_LABEL = { user: 'Account', post: 'Post', clip: 'Clip', comment: 'Comment', live: 'Livestream', message: 'Message', replay: 'Replay', account_deletion: 'Delete account', problem: 'App problem' };

export async function render(el, sctx) {
  const report = sctx.query.get('report');
  if (report) return reportDetail(el, report, sctx);
  const { can, query } = sctx;
  const TABS = [
    can('moderation.view') ? ['reports', 'Reports'] : null,
    can('moderation.view') ? ['active', 'Restricted now'] : null,
    can('moderation.view') ? ['cases', 'Case history'] : null,
    can('appeals.manage') ? ['appeals', 'Appeals'] : null,
  ].filter(Boolean);
  let tab = TABS.some(t => t[0] === query.get('tab')) ? query.get('tab') : TABS[0][0];
  const head = h('div'), box = h('div');
  const paint = () => {
    mount(head, tabs(TABS, tab, t => { tab = t; paint(); }));
    mount(box, tab === 'reports' ? reports(sctx) : tab === 'active' ? restricted(sctx) : tab === 'cases' ? cases(sctx) : appeals(sctx));
  };
  el.append(head, box);
  paint();
}

function reports({ go, query }) {
  let status = 'open', type = query.get('type') || '';
  const filters = h('div.adm-filter-row'), box = h('div');
  const run = () => load(box, () => admin('reports/list', { status, type }), d => {
    mount(filters,
      tabs([['open', 'Open'], ['resolved', 'Resolved'], ['dismissed', 'Dismissed'], ['all', 'All']], status, s => { status = s; run(); }),
      tabs([['', 'Every type'], ...Object.entries(TYPE_LABEL).filter(([k]) => k !== 'clip').map(([k, l]) => [k, l, status === 'open' ? d.counts?.[k] || 0 : 0])], type, t => { type = t; run(); }));
    return table({ rows: d.reports, rowId: r => r.id, onRow: r => go('moderation', { report: r.id }), empty: status === 'open' ? 'No open reports. All clear.' : 'No reports here.', columns: [
      { label: 'When', cell: r => dateTime(r.createdAt) },
      { label: 'Type', cell: r => badge(TYPE_LABEL[r.type] || r.type, 'blue') },
      { label: 'Reported', cell: r => (r.target ? userChip({ ...r.target, uid: r.targetUid }) : r.targetUid || '—') },
      { label: 'Reason', cell: r => r.reason },
      { label: 'By', cell: r => r.reporter?.name || '—' },
      { label: 'Status', cell: r => badge(r.status, r.status === 'open' ? 'red' : r.status === 'resolved' ? 'green' : 'blue') },
    ] });
  });
  mount(filters, '');
  run();
  return panel({ title: 'Reports', sub: 'Reports from the app, newest first. Open one to review it and act.', id: 'reports' }, filters, box);
}

function targetView(t) {
  if (!t) return emptyBlock('The reported item no longer exists.', 'flag');
  if (t.error) return h('p.error-text', `Couldn't load it (${t.error}).`);
  if (t.missing) return emptyBlock('It was already removed.', 'trash');
  if (t.kind === 'post') {
    const img = safeUrl(t.thumbnailUrl || t.photoUrls?.[0] || '');
    return h('div.adm-target', img ? h('img.adm-thumb', { src: img, alt: '', loading: 'lazy' }) : null,
      h('div', h('p', t.caption || h('span.muted', 'No caption')), h('p.tiny.muted', `${words(t.mediaType)} · ${t.status} · `, h('a', { href: `#/post/${t.id}`, target: '_blank', rel: 'noopener' }, 'Open post'))));
  }
  if (t.kind === 'comment' || t.kind === 'live_message') return h('blockquote.adm-quote', t.text || h('span.muted', '(empty)'));
  if (t.kind === 'messages') return t.messages.length ? h('ul.adm-chat', ...t.messages.map(m => h('li', h('span.tiny.muted', dateTime(m.at)), h('span', m.text || (m.media ? '(media)' : ''))))) : emptyBlock('No messages from this person in that conversation.');
  if (t.kind === 'live') return h('div.adm-target', h('div', h('b', t.title || 'Live'), h('p.tiny.muted', `${t.status} · `, h('a', { href: `#/admin/live?host=${t.host}` }, 'Open in Livestreams'))));
  if (t.kind === 'user') return t.user ? h('div.adm-target', userChip(t.user), statusBadges(t.user)) : emptyBlock('The account no longer exists.');
  if (t.kind === 'replay') return h('div.adm-target', h('b', t.title || 'Replay'), h('span.tiny.muted', ` ${t.status}`));
  return h('p.muted', 'No preview for this type.');
}
const removable = t => t && !t.missing && !t.error && ({ post: 'post', comment: 'comment', live_message: 'live_message' }[t.kind] || null);

function reportDetail(el, id, { go, can }) {
  const body = h('div.adm-stack');
  el.append(h('div.adm-toolbar', h('button.btn.btn-sm.btn-ghost', { onclick: () => go('moderation') }, raw(icon('back', 14)), 'Reports')), body);
  const reload = () => load(body, () => admin('reports/get', { id }), d => {
    const r = d.report, t = d.target, u = d.targetUser;
    const kind = removable(t);
    const after = x => { if (x) reload(); };
    const open = r.status === 'open', deletion = r.type === 'account_deletion', problem = r.type === 'problem', a = r.about || {};
    return [
      panel({ title: problem ? 'App problem' : deletion ? 'Account deletion request' : `${TYPE_LABEL[r.type] || r.type} report`, id: 'report', actions: [badge(r.status, open ? 'red' : 'green')] }, kv([
        [problem ? 'About' : 'Reason', r.reason], [problem ? 'What happened' : 'Details', r.details || '—'], ['Reported', dateTime(r.createdAt)],
        ['Reported by', r.reporter ? `${r.reporter.name} (@${r.reporter.username})` : r.reporterUid || '—'],
        !open ? ['Outcome', `${r.outcome || r.status}${r.resolvedByName ? ` · ${r.resolvedByName}` : ''}${r.resolvedAt ? ` · ${dateTime(r.resolvedAt)}` : ''}`] : null,
        r.note ? ['Note', r.note] : null,
      ])),
      problem ? panel({ title: 'Their phone', id: 'report-phone' }, kv([['Phone', a.phone || '—'], ['Opened as', a.app || '—'], ['App version', a.version || '—'], ['Internet', a.net || '—'], ['Where', a.where || '—']]))
        : deletion ? panel({ title: 'What to do', id: 'report-deletion' }, h('p', `Delete this person's account and data within 30 days of ${dateOnly(r.createdAt)}, then mark this as resolved. The steps are in LEGENDS_ANDROID.md, "Deleting an account".`),
        r.reporterUid !== r.targetUid ? h('p.error-text', 'Careful: somebody else sent this request, not the account\'s owner. Don\'t delete anything.') : null, h('p.tiny.muted', `Account ID: ${r.targetUid}`))
        : panel({ title: 'Reported content', id: 'report-target' }, targetView(t)),
      u ? panel({ title: deletion ? 'Account' : 'Reported account', id: 'report-user' }, h('div.adm-hero-row', userChip(u), statusBadges(u)),
        h('div.adm-actions.wrap',
          can('users.warn') && !deletion ? actionBtn('Warn', () => act.warnUser(u, { reportId: id }).then(after), { ic: 'flag', id: 'warn' }) : null,
          can('users.suspend') && !deletion ? actionBtn('Suspend', () => act.suspendUser(u, { reportId: id }).then(after), { ic: 'lock', tone: 'danger', id: 'suspend' }) : null,
          can('users.ban') && !deletion ? actionBtn('Ban', () => act.banUser(u, { reportId: id }).then(after), { ic: 'block', tone: 'danger', id: 'ban' }) : null,
          can('live.manage') && r.type === 'live' ? actionBtn('Restrict live', () => act.restrictLive(u, { reportId: id }).then(after), { ic: 'live', id: 'live-restrict' }) : null,
          h('button.btn.btn-sm.btn-ghost', { onclick: () => go('users', { uid: u.uid }) }, 'Open account'))) : null,
      can('moderation.act') ? panel({ title: 'Decision', id: 'report-decision' }, h('div.adm-actions.wrap',
        kind ? actionBtn(`Remove ${words(kind)}`, () => removeContent(kind, r, id).then(after), { ic: 'trash', tone: 'danger', id: 'remove-content' }) : null,
        open ? actionBtn(problem ? 'Mark fixed' : 'Mark resolved', () => resolve(id, 'resolved', r.type).then(after), { ic: 'check', tone: 'primary', id: 'resolve' }) : null,
        open ? actionBtn('Dismiss', () => resolve(id, 'dismissed', r.type).then(after), { id: 'dismiss' }) : null)) : null,
      d.related.length ? panel({ title: 'Other reports about this account' }, table({ rows: d.related, onRow: x => go('moderation', { report: x.id }), columns: [
        { label: 'When', cell: x => dateTime(x.createdAt) }, { label: 'Type', cell: x => TYPE_LABEL[x.type] || x.type }, { label: 'Reason', cell: x => x.reason }, { label: 'Status', cell: x => x.status },
      ] })) : null,
    ].filter(Boolean);
  });
  reload();
}
/** An account that was deleted gets no notice: it would be stored under its old ID. */
function resolve(id, outcome, type) {
  const deletion = type === 'account_deletion', problem = type === 'problem';
  return formSheet({
    title: outcome === 'resolved' ? (problem ? 'Mark fixed' : 'Mark resolved') : deletion ? 'Dismiss request' : 'Dismiss report', submit: outcome === 'resolved' ? 'Resolve' : 'Dismiss', tone: 'primary',
    fields: [{ name: 'note', label: 'Note (kept in the audit log)', type: 'textarea' }, ...(deletion ? [] : [{ name: 'notifyReporter', label: problem ? (outcome === 'resolved' ? 'Tell them it\'s fixed' : 'Tell them we looked into it') : 'Let the reporter know it was reviewed', type: 'checkbox', value: true }])],
    onSubmit: v => admin('reports/resolve', { id, outcome, note: v.note, notifyReporter: !deletion && v.notifyReporter }),
  });
}
function removeContent(kind, r, reportId) {
  const targetId = r.targetId;
  return formSheet({
    title: `Remove this ${words(kind)}`, submit: 'Remove', tone: 'danger', confirm: { expect: 'REMOVE' },
    intro: kind === 'post' ? 'The post is hidden from everyone (the creator sees "Removed by LEGENDS"). It is kept, so it can be checked later.' : 'The message is deleted. The author is told why.',
    fields: [{ name: 'reason', label: 'Reason (shown to the author, kept in the audit log)', type: 'textarea', required: true }],
    onSubmit: v => admin('content/remove', { type: kind, targetId, reason: v.reason, reportId, confirm: v.confirm }),
  });
}

function restricted({ go }) {
  const box = h('div');
  load(box, () => admin('cases/list', { view: 'active' }), d => table({ rows: d.active, onRow: u => go('users', { uid: u.uid }), rowId: u => u.uid, empty: 'Nobody is restricted right now.', columns: [
    { label: 'Legend', cell: u => userChip(u) }, { label: 'Restriction', cell: u => statusBadges(u) },
    { label: 'Since', cell: u => dateOnly(u.moderation?.since) },
  ] }));
  return panel({ title: 'Restricted now', sub: 'Suspended, banned and live-restricted accounts.', id: 'restricted' }, box);
}
function cases({ go }) {
  const box = h('div');
  load(box, () => admin('cases/list', {}), d => table({ rows: d.cases, onRow: x => go('users', { uid: x.uid }), empty: 'No cases yet.', columns: [
    { label: 'When', cell: x => dateTime(x.at) }, { label: 'Legend', cell: x => x.name || x.username || x.uid },
    { label: 'Action', cell: x => badge(words(x.type), /ban|suspen|restrict|removal/.test(x.type) ? 'orange' : 'blue') },
    { label: 'Reason', cell: x => x.reason }, { label: 'By', cell: x => `${x.by}${x.byRole ? ` (${words(x.byRole)})` : ''}` },
    { label: 'Until', cell: x => (x.until ? dateOnly(x.until) : '—') },
  ] }));
  return panel({ title: 'Case history', sub: 'Warnings, suspensions, bans, live restrictions and removals.', id: 'cases' }, box);
}
function appeals({ go }) {
  let status = 'open';
  const head = h('div'), box = h('div');
  const run = () => {
    mount(head, tabs([['open', 'Open'], ['approved', 'Approved'], ['denied', 'Denied']], status, s => { status = s; run(); }));
    load(box, () => admin('appeals/list', { status }), d => table({ rows: d.appeals, rowId: a => a.id, empty: status === 'open' ? 'No open appeals.' : 'None.', columns: [
      { label: 'When', cell: a => dateTime(a.createdAt) },
      { label: 'Legend', cell: a => h('a', { href: `#/admin/users?uid=${a.uid}` }, a.name || a.username || a.uid) },
      { label: 'Appeal of', cell: a => `${words(a.type)}${a.caseReason ? `: ${a.caseReason}` : ''}` },
      { label: 'Message', cell: a => a.message },
      { label: status === 'open' ? '' : 'Answer', cell: a => (status === 'open' ? h('div.adm-actions',
        actionBtn('Approve', () => decide(a, true).then(x => x && run()), { tone: 'primary', id: `appeal-approve-${a.id}` }),
        actionBtn('Deny', () => decide(a, false).then(x => x && run()), { tone: 'danger', id: `appeal-deny-${a.id}` })) : `${a.response || '—'}${a.decidedByName ? ` (${a.decidedByName})` : ''}`) },
    ] }));
  };
  run();
  return panel({ title: 'Appeals', sub: 'Approving lifts the restriction it appeals. The Legend gets your answer.', id: 'appeals' }, head, box);
}
function decide(a, approve) {
  return formSheet({
    title: `${approve ? 'Approve' : 'Deny'} the appeal of ${a.name || a.username || 'this Legend'}`, submit: approve ? 'Approve and lift' : 'Deny', tone: approve ? 'primary' : 'danger',
    intro: h('blockquote.adm-quote', a.message),
    fields: [{ name: 'response', label: 'Answer to the Legend', type: 'textarea', required: true }],
    onSubmit: v => admin('appeals/decide', { id: a.id, approve, response: v.response }),
  });
}

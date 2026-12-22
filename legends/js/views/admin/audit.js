/** Audit log: every administrative action, who did it, their role, the reason, before and after. */
import { h, mount } from '../../core/dom.js';
import { admin } from '../../services/admin.js';
import { panel, table, badge, load, dateTime, words, actionBtn, infoSheet, kv } from '../../ui/admin/kit.js';

const json = v => (v == null ? '—' : h('pre.adm-json', JSON.stringify(v, null, 2)));

export async function render(el, { query }) {
  let action = query.get('action') || '';
  const target = query.get('target') || '';
  const actor = query.get('actor') || '';
  const filter = h('div.adm-filter-row'), box = h('div');
  const input = h('input.input.adm-search', { placeholder: 'Filter by action, e.g. wallet_ or user_ban', value: action, 'data-search': 'audit',
    onkeydown: e => { if (e.key === 'Enter') { action = input.value.trim(); run(); } } });
  mount(filter, input, actionBtn('Filter', () => { action = input.value.trim(); return run(); }, { id: 'audit-filter' }));
  let entries = [];
  const run = (more = false) => load(box, () => admin('audit/list', { action, target: target || undefined, actor: actor || undefined, limit: 100, before: more && entries.length ? entries[entries.length - 1].at : undefined }), d => {
    entries = more ? [...entries, ...d.entries] : d.entries;
    return [table({ rows: entries, rowId: e => e.id, empty: 'No entries.', onRow: e => infoSheet(words(e.action), kv([
      ['When', dateTime(e.at)], ['Action', e.action], ['Result', e.ok ? 'Done' : 'Refused'],
      ['By', `${e.actorName || e.actorUid}${e.actorRole ? ` (${words(e.actorRole)})` : ''}`],
      ['Target', `${e.targetType || '—'} ${e.targetId || ''}`], ['Reason', e.reason || '—'],
      ['Before', json(e.before)], ['After', json(e.after)], ['Details', json(e.details)], ['Session', e.session || '—'],
    ])), columns: [
      { label: 'When', cell: e => dateTime(e.at) },
      { label: 'Action', cell: e => h('span', badge(words(e.action), e.ok ? (/ban|suspend|remove|end|denied|reset|revoke|failed/.test(e.action) ? 'orange' : 'blue') : 'red')) },
      { label: 'By', cell: e => `${e.actorName || '—'}${e.actorRole ? ` · ${words(e.actorRole)}` : ''}` },
      { label: 'Target', cell: e => (e.targetUid ? h('a', { href: `#/admin/users?uid=${e.targetUid}`, onclick: ev => ev.stopPropagation() }, e.targetType || 'account') : `${e.targetType || '—'}${e.targetId ? ` · ${String(e.targetId).slice(0, 24)}` : ''}`) },
      { label: 'Reason', cell: e => e.reason || '—' },
    ] }),
    d.entries.length === 100 && !target && !actor ? h('div.adm-actions', actionBtn('Older entries', () => run(true), { id: 'audit-more' })) : null];
  });
  el.append(panel({ title: 'Audit log', sub: 'Kept by the server; admins can\'t edit or delete it. Open an entry for its before and after.', id: 'audit' }, filter, box));
  run();
}

/** Notification center: platform announcements, targeted and platform-wide notifications, delivery status. */
import { h, mount } from '../../core/dom.js';
import { admin } from '../../services/admin.js';
import { panel, table, badge, load, n, dateTime, tabs, actionBtn, formSheet, typedConfirm, kv, infoSheet } from '../../ui/admin/kit.js';
import { toast } from '../../ui/toast.js';

const LEVELS = [['info', 'Information'], ['success', 'Good news'], ['warning', 'Warning'], ['critical', 'Critical']];
const toLocalInput = ms => (ms ? new Date(ms - new Date(ms).getTimezoneOffset() * 60e3).toISOString().slice(0, 16) : '');
const fromLocalInput = s => (s ? new Date(s).getTime() : null);

export async function render(el, { can, query }) {
  const TABS = [can('notify.announce') ? ['announcements', 'Announcements'] : null, can('notify.targeted') ? ['send', 'Send a notification'] : null, can('notify.targeted') ? ['sent', 'Sent'] : null].filter(Boolean);
  let tab = TABS.some(t => t[0] === query.get('tab')) ? query.get('tab') : TABS[0][0];
  const head = h('div'), box = h('div');
  const paint = () => { mount(head, tabs(TABS, tab, t => { tab = t; paint(); })); mount(box, tab === 'announcements' ? announcements() : tab === 'send' ? send(can, () => { tab = 'sent'; paint(); }) : sent()); };
  el.append(head, box);
  paint();
}

function announcements() {
  const box = h('div');
  const run = () => load(box, () => admin('announcements/list'), d => table({ rows: d.announcements, rowId: a => a.id, empty: 'No announcements yet.', columns: [
    { label: 'Announcement', cell: a => h('div', h('b', a.title), a.body ? h('p.small.muted.clamp2', a.body) : null) },
    { label: 'Level', cell: a => badge(LEVELS.find(l => l[0] === a.level)?.[1] || a.level, { info: 'blue', success: 'green', warning: 'orange', critical: 'red' }[a.level]) },
    { label: 'Showing', cell: a => (a.live ? badge('Showing now', 'green') : a.active ? badge('Scheduled', 'blue') : badge('Off', 'red')) },
    { label: 'Window', cell: a => `${a.startsAt ? dateTime(a.startsAt) : 'Now'} → ${a.endsAt ? dateTime(a.endsAt) : 'no end'}` },
    { label: 'Seen by', cell: a => n(a.seenCount), cls: 'num' },
    { label: '', cell: a => h('div.adm-actions',
      actionBtn('Edit', () => edit(a).then(x => x && run()), { id: `ann-edit-${a.id}` }),
      actionBtn('Delete', () => typedConfirm({ title: `Delete "${a.title}"`, expect: 'DELETE', submit: 'Delete', message: 'It stops showing at once.', onSubmit: v => admin('announcements/delete', { id: a.id, confirm: v.confirm }) }).then(x => x && run()), { tone: 'danger', id: `ann-delete-${a.id}` })) },
  ] }));
  run();
  return panel({ title: 'Announcements', sub: 'A banner at the top of LEGENDS for everyone, while it is on and inside its time window.', id: 'announcements',
    actions: [actionBtn('New announcement', () => edit(null).then(x => x && run()), { tone: 'primary', ic: 'plus', id: 'ann-new' })] }, box);
}
function edit(a) {
  return formSheet({
    title: a ? 'Edit announcement' : 'New announcement', submit: a ? 'Save' : 'Publish', tone: 'primary',
    fields: [
      { name: 'title', label: 'Title', value: a?.title || '', required: true, max: 80 },
      { name: 'body', label: 'Text (optional)', type: 'textarea', value: a?.body || '', max: 500 },
      { name: 'level', label: 'Level', type: 'select', options: LEVELS, value: a?.level || 'info' },
      { name: 'link', label: 'Link (optional): a LEGENDS page like #/live-feed, or an https:// address', value: a?.link || '', max: 300 },
      { name: 'startsAt', label: 'Starts (optional)', type: 'datetime-local', value: toLocalInput(a?.startsAt) },
      { name: 'endsAt', label: 'Ends (optional)', type: 'datetime-local', value: toLocalInput(a?.endsAt) },
      { name: 'active', label: 'On', type: 'checkbox', value: a ? a.active : true },
    ],
    onSubmit: async v => {
      const r = await admin('announcements/save', { id: a?.id, title: v.title, body: v.body, level: v.level, link: v.link || null, active: v.active, startsAt: fromLocalInput(v.startsAt), endsAt: fromLocalInput(v.endsAt) });
      toast(a ? 'Announcement saved.' : 'Announcement published.', { type: 'success' });
      return r;
    },
  });
}

/** It is in everybody's list now; their phones and computers are told a page at a time, here in the background. */
async function ringPhones(id) {
  for (let calls = 0, misses = 0; id && calls < 1000 && misses < 5; calls++) {
    try { if ((await admin('notify/push', { id })).done) return; misses = 0; }
    catch (e) { if (e.status === 403 || e.status === 404) return; misses++; await new Promise(r => setTimeout(r, 5000)); }
    await new Promise(r => setTimeout(r, 300));
  }
}

function send(can, onSent) {
  const everyone = can('notify.announce');
  const box = h('div');
  const open = () => formSheet({
    title: 'Send a notification', submit: 'Send', tone: 'primary',
    intro: 'It arrives in each Legend\'s notifications, from LEGENDS.',
    fields: [
      everyone ? { name: 'audience', label: 'Send to', type: 'select', options: [['users', 'Chosen Legends'], ['all', 'Everyone on LEGENDS']], value: 'users' } : null,
      { name: 'to', label: 'Legends (@names or account ids, separated by spaces or commas)', type: 'textarea', rows: 2, show: v => v.audience !== 'all', max: 4000 },
      { name: 'title', label: 'Title', required: true, max: 80 },
      { name: 'body', label: 'Text (optional)', type: 'textarea', max: 500 },
      { name: 'link', label: 'Link (optional): #/page or https:// address', max: 300 },
      everyone ? { name: 'confirmAll', label: 'For everyone, type SEND to confirm', show: v => v.audience === 'all' } : null,
    ].filter(Boolean),
    onSubmit: async v => {
      const all = v.audience === 'all';
      const to = all ? [] : String(v.to || '').split(/[\s,]+/).map(s => s.trim()).filter(Boolean);
      if (!all && !to.length) throw Object.assign(new Error('to'), { userMessage: 'Add at least one Legend.' });
      const r = await admin('notify/send', { audience: all ? 'all' : 'users', to, title: v.title, body: v.body, link: v.link || null, confirm: all ? v.confirmAll : undefined });
      toast(`Delivered to ${n(r.delivered)} of ${n(r.targets)}.${r.notFound?.length ? ` Not found: ${r.notFound.join(', ')}` : ''}`, { type: r.failed ? 'error' : 'success', ms: 7000 });
      ringPhones(r.id);
      return r;
    },
  }).then(r => r && onSent());
  mount(box, h('p.muted.small', everyone ? 'Send to chosen Legends, or to everyone on LEGENDS (that needs the announcement permission and SEND typed).' : 'Send to chosen Legends by @name or account id.'),
    actionBtn('Write a notification', open, { tone: 'primary', small: false, ic: 'bell', id: 'notify-open' }));
  return panel({ title: 'Send a notification', id: 'notify-send' }, box);
}

function sent() {
  const box = h('div');
  load(box, () => admin('notify/list'), d => table({ rows: d.broadcasts, rowId: b => b.id, empty: 'Nothing sent yet.', columns: [
    { label: 'When', cell: b => dateTime(b.createdAt) },
    { label: 'Notification', cell: b => h('div', h('b', b.title), b.body ? h('p.small.muted.clamp2', b.body) : null) },
    { label: 'To', cell: b => (b.audience === 'all' ? 'Everyone' : `${n(b.targets)} chosen`) },
    { label: 'Delivered', cell: b => `${n(b.delivered)} / ${n(b.targets)}${b.failed ? ` · ${n(b.failed)} failed` : ''}${b.capped ? ' · capped' : ''}` },
    { label: 'By', cell: b => b.byName || '—' },
    { label: '', cell: b => actionBtn('Delivery status', async () => {
      const s = await admin('notify/status', { id: b.id });
      infoSheet('Delivery status', kv([
        ['Sent to', n(s.targets)], ['Delivered', n(s.delivered)], ['Checked', n(s.checked)],
        ['Still in inboxes', n(s.stillInInbox)], ['Read', n(s.read)], ['Removed by the Legend', n(s.removedByUser)],
      ]), b.notFound?.length ? h('p.small.muted', `Not found when sending: ${b.notFound.join(', ')}`) : null);
    }, { id: `status-${b.id}` }) },
  ] }));
  return panel({ title: 'Sent notifications', sub: 'With delivery status.', id: 'notify-sent' }, box);
}

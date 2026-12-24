/** Creator revenue: LEGENDS commission, guest boxes, live-by-live breakdowns, transactions, refunds and chargebacks. */
import { h, mount } from '../../core/dom.js';
import { admin } from '../../services/admin.js';
import { panel, table, badge, statCard, load, n, dateTime, tabs, actionBtn, formSheet, infoSheet } from '../../ui/admin/kit.js';
import { coinsText as c, SPLIT_TEXT } from '../../../shared/revenue.js';

const BOX = { host: ['Host box', 'gold'], guest: ['Guest box', 'blue'], direct: ['Post / File', 'blue'], before: ['Before sharing', 'blue'] };
const num = f => ({ cell: f, cls: 'num' });
const who = (uid, name) => (uid ? h('a', { href: `#/admin/wallets?uid=${uid}`, onclick: e => e.stopPropagation() }, name || uid) : '—');

export async function render(el, { query, can, go }) {
  let tab = query.get('tab') || 'lives';
  const live = query.get('live');
  if (live) return liveView(el, live, can, go);
  const totals = h('div'), head = h('div'), box = h('div');
  el.append(totals, head, box);
  const loadTotals = () => load(totals, () => admin('revenue/overview'), d => [
    h('div.adm-stats',
      statCard({ id: 'host-gross', label: 'Host personal gifts', value: c(d.host.gross), sub: `Hosts earned ${c(d.host.earned)}`, ic: 'gift' }),
      statCard({ id: 'platform', label: 'LEGENDS commission', value: c(d.host.platform), sub: '20% of host personal gifts', ic: 'coin', tone: 'gold' }),
      statCard({ id: 'guest-gross', label: 'Guest box gifts', value: c(d.guest.gross), sub: `Guests earned ${c(d.guest.earned)}`, ic: 'users' }),
      statCard({ id: 'host-commission', label: 'Host guest-box commissions', value: c(d.guest.hostCommission), sub: '20% of guest box gifts', ic: 'live' }),
      statCard({ id: 'guest-platform', label: 'LEGENDS from guest boxes', value: c(d.guest.platform), sub: 'Always 0', ic: 'shield' }),
      statCard({ id: 'direct', label: 'LEGENDS from posts and Legend Files', value: c(d.direct.platform), sub: `10% of ${c(d.direct.gross)}`, ic: 'coin' }),
      statCard({ id: 'reversed', label: 'Refunded or charged back', value: c(d.reversals.gross), sub: `${n(d.reversals.count)} gifts, no longer in these totals`, ic: 'history' })),
    h('p.adm-sub', { 'data-balanced': String(d.balanced) }, d.balanced ? badge('Balanced', 'green') : badge('Doesn\'t add up', 'red'), ` All amounts are Shadow Coins, since revenue sharing started. Host box: ${SPLIT_TEXT.host}. Guest box: ${SPLIT_TEXT.guest}.`)]);
  const paint = () => {
    mount(head, tabs([['lives', 'Livestreams'], ['transactions', 'Transactions']], tab, t => { tab = t; paint(); }));
    const res = h('div');
    mount(box, panel({ title: tab === 'lives' ? 'Livestreams' : 'Transactions', sub: tab === 'lives' ? 'The 100 lives with the latest gifts. Open one for its guests and gifts.' : 'The latest 200 gifts, newest first.' }, res));
    if (tab === 'lives') load(res, () => admin('revenue/lives'), d => table({ rows: d.rows, empty: 'No gifts in lives yet.', rowId: r => r.key, onRow: r => go('revenue', { live: r.key }), columns: [
      { label: 'Started', cell: r => dateTime(r.startedAt) }, { label: 'Live', cell: r => r.title || '—' }, { label: 'Host', cell: r => who(r.hostId, r.hostName) }, { label: 'Gifts', ...num(r => n(r.gifts)) },
      { label: 'Host gifts', ...num(r => c(r.personalGross)) }, { label: 'LEGENDS', ...num(r => c(r.personalPlatform)) }, { label: 'Guest gifts', ...num(r => c(r.guestGross)) }, { label: 'Guests earned', ...num(r => c(r.guestEarned)) }, { label: 'Host share', ...num(r => c(r.hostCommission)) },
    ] }));
    else load(res, () => admin('revenue/transactions', { limit: 200 }), d => txTable(d.rows, can, () => { loadTotals(); paint(); }));
  };
  loadTotals(); paint();
}

function liveView(el, key, can, go) {
  const box = h('div.adm-stack');
  el.append(h('div.adm-toolbar', h('button.btn.btn-sm.btn-ghost', { onclick: () => go('revenue') }, 'Back to revenue')), box);
  const run = () => load(box, () => admin('revenue/live', { key }), ({ live: x, guests, rows }) => [
    h('div.adm-stats', statCard({ label: 'Host personal gifts', value: c(x.personalGross), sub: `Host earned ${c(x.personalEarned)}` }), statCard({ label: 'LEGENDS commission', value: c(x.personalPlatform), tone: 'gold', ic: 'coin' }),
      statCard({ label: 'Guest box gifts', value: c(x.guestGross), sub: `Guests earned ${c(x.guestEarned)}`, ic: 'users' }), statCard({ label: 'Host guest-box commission', value: c(x.hostCommission), ic: 'live' })),
    panel({ title: 'Guests', sub: `${x.title || 'Live'} · ${x.hostName || x.hostId} · ${dateTime(x.startedAt)}`, id: 'revenue-guests' }, table({ rows: guests, empty: 'No gifts to guests.', rowId: g => g.uid, columns: [
      { label: 'Guest', cell: g => who(g.uid, g.name) }, { label: 'Gifts', ...num(g => n(g.gifts)) }, { label: 'Value', ...num(g => c(g.gross)) }, { label: 'Guest', ...num(g => c(g.earned)) }, { label: 'Host', ...num(g => c(g.hostCommission)) }, { label: 'LEGENDS', ...num(() => '0') }] })),
    panel({ title: 'Gifts' }, txTable(rows, can, run)),
  ]);
  run();
}

function txTable(rows, can, reload) {
  return table({ rows, empty: 'No gifts yet.', rowId: r => r.id, onRow: details, columns: [
    { label: 'When', cell: r => dateTime(r.at) }, { label: 'Gift', cell: r => r.giftName }, { label: 'From', cell: r => who(r.senderId, r.senderName) }, { label: 'To', cell: r => who(r.recipientId, r.recipientName) },
    { label: 'Box', cell: r => badge(...(BOX[r.box] || BOX.before)) }, { label: 'Value', ...num(r => c(r.gross)) }, { label: 'Recipient', ...num(r => c(r.recipient)) }, { label: 'Host', ...num(r => c(r.host)) }, { label: 'LEGENDS', ...num(r => c(r.platform)) },
    { label: 'Status', cell: r => badge(r.status, r.status === 'completed' ? 'green' : 'red') },
    can('wallets.correct') ? { label: '', cell: r => (r.status === 'completed' ? actionBtn('Reverse', () => reverse(r).then(x => x && reload()), { tone: 'danger', id: `reverse-${r.id}` }) : null) } : null,
  ].filter(Boolean) });
}
const details = r => infoSheet('Gift transaction', table({ rows: [['Transaction', r.id], ['Sender', r.senderId], ['Recipient', r.recipientId], ['Host', r.hostId], ['Box', r.boxId], ['Live', r.liveKey], ['Battle', r.battleId], ['Status', r.status], ['Reversed', r.reversedAt ? `${dateTime(r.reversedAt)}: ${r.reversedReason}` : null]].filter(x => x[1]),
  columns: [{ label: 'Field', cell: x => x[0] }, { label: 'Value', cell: x => h('span', { style: { wordBreak: 'break-all' } }, x[1]) }] }));
const reverse = r => formSheet({
  title: `Reverse ${r.giftName} (${c(r.gross)} coins)`, submit: 'Reverse this gift', tone: 'danger',
  intro: `Takes back every share exactly as it was paid: ${c(r.recipient)} from ${r.recipientName || 'the recipient'}${r.host ? `, ${c(r.host)} from the host` : ''}${r.platform ? `, ${c(r.platform)} from LEGENDS` : ''}. The original record stays. This can't be undone, and a balance can go below zero if the coins were already cashed out.`,
  fields: [{ name: 'kind', label: 'What happened', type: 'select', value: 'refund', options: [['refund', 'Refund: return the coins to the sender'], ['chargeback', 'Chargeback: the payment was taken back, return nothing']] },
    { name: 'reason', label: 'Reason (kept in the audit log)', type: 'textarea', required: true }],
  confirm: { expect: 'REVERSE', label: 'Type REVERSE to confirm' },
  onSubmit: v => admin('revenue/reverse', { id: r.id, ...v }),
});

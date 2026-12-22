/** Coins and wallets: balances, transactions, promotional coins, corrections and approvals. */
import { h, raw, mount } from '../../core/dom.js';
import { icon } from '../../ui/icons.js';
import { admin } from '../../services/admin.js';
import { panel, table, badge, userChip, kv, load, n, dateTime, tabs, searchInput, actionBtn, formSheet, emptyBlock } from '../../ui/admin/kit.js';
import * as act from '../../ui/admin/actions.js';

const statusTone = s => ({ applied: 'green', pending: 'blue', approved: 'green', rejected: 'red' }[s] || 'blue');
const signed = v => `${v > 0 ? '+' : ''}${n(v)}`;

export async function render(el, sctx) {
  const uid = sctx.query.get('uid');
  if (uid) return wallet(el, uid, sctx);
  return overview(el, sctx);
}

function overview(el, { query, go, can, me }) {
  let tab = query.get('tab') || 'find';
  const TABS = [['find', 'Find a wallet'], ['gifts', 'Gift transactions'], ['adjustments', 'Adjustments'], ['purchases', 'Coin purchases'], ['pending', 'Waiting for approval']];
  const head = h('div'), box = h('div');
  const paint = () => {
    mount(head, tabs(TABS, tab, t => { tab = t; paint(); }));
    if (tab === 'find') {
      const res = h('div');
      mount(box, panel({ title: 'Find a wallet', sub: 'Search by @name, name, email or account id.' },
        searchInput({ placeholder: '@name, email or id', id: 'wallets', onSearch: q => load(res, () => admin('users/search', { q }), d => table({
          rows: d.users, onRow: u => go('wallets', { uid: u.uid }), rowId: u => u.uid, empty: 'No Legend matches that search.',
          columns: [{ label: 'Legend', cell: u => userChip(u) }, { label: 'Gift coins received', cell: u => n(u.giftCoinsReceived), cls: 'num' }],
        })) }), res));
    } else if (tab === 'pending') {
      mount(box, panel({ title: 'Waiting for approval', sub: 'Adjustments above an admin\'s limit wait here until the owner approves or rejects them.' }, pendingList(can, me)));
    } else {
      const res = h('div');
      mount(box, panel({ title: TABS.find(x => x[0] === tab)[1], sub: 'Newest first.' }, res));
      load(res, () => admin('wallets/transactions', { kind: tab, limit: 100 }), d => txTable(tab, d.rows, go));
    }
  };
  el.append(head, box);
  paint();
}

function txTable(kind, rows, go) {
  if (kind === 'gifts') return table({ rows, empty: 'No gifts yet.', rowId: r => r.id, columns: [
    { label: 'When', cell: r => dateTime(r.at) },
    { label: 'Gift', cell: r => r.giftName || r.giftId },
    { label: 'From', cell: r => h('a', { href: `#/admin/wallets?uid=${r.senderId}` }, r.senderName || r.senderId) },
    { label: 'To', cell: r => h('a', { href: `#/admin/wallets?uid=${r.recipientId}` }, r.recipientName || r.recipientId) },
    { label: 'Coins', cell: r => n(r.coins), cls: 'num' },
    { label: 'Creator', cell: r => n(r.creatorCoins), cls: 'num' },
    { label: 'Where', cell: r => `${r.context || ''}${r.battleId ? ' · battle' : ''}` },
  ] });
  if (kind === 'adjustments') return adjTable(rows, go);
  return table({ rows, empty: 'No purchases recorded.', columns: [
    { label: 'When', cell: r => dateTime(r.at) },
    { label: 'Legend', cell: r => h('a', { href: `#/admin/wallets?uid=${r.uid}` }, r.uid || '—') },
    { label: 'Coins', cell: r => n(r.coins), cls: 'num' }, { label: 'USD', cell: r => (r.usd == null ? '—' : `$${r.usd}`) }, { label: 'Status', cell: r => r.status || '—' },
  ] });
}
function adjTable(rows, go, { decide } = {}) {
  return table({ rows, empty: 'No adjustments yet.', rowId: r => r.id, columns: [
    { label: 'When', cell: r => dateTime(r.at) },
    { label: 'Legend', cell: r => (go ? h('a', { href: `#/admin/wallets?uid=${r.uid}` }, r.name || r.username || r.uid) : r.name || r.uid) },
    { label: 'Type', cell: r => (r.type === 'promo' ? 'Promotional' : 'Correction') },
    { label: 'Coins', cell: r => signed(r.amount), cls: 'num' },
    { label: 'Balance', cell: r => (r.before == null ? '—' : `${n(r.before)} → ${n(r.after)}`) },
    { label: 'Reason', cell: r => r.reason },
    { label: 'By', cell: r => `${r.byName || r.by || ''}${r.byRole ? ` (${r.byRole.replace(/_/g, ' ')})` : ''}` },
    { label: 'Status', cell: r => h('span', badge(r.status, statusTone(r.status)), r.decidedBy ? h('small.muted', ` by ${r.decidedBy}`) : null) },
    decide ? { label: '', cell: r => decide(r) } : null,
  ].filter(Boolean) });
}
function pendingList(can, me) {
  const box = h('div');
  const run = () => load(box, () => admin('wallets/pending'), d => adjTable(d.rows, true, { decide: can('wallets.approve') ? r => (r.by === me.admin.uid ? h('small.muted', 'Your request') : h('div.adm-actions',
    actionBtn('Approve', () => decideAdj(r, true).then(x => x && run()), { tone: 'primary', id: `approve-${r.id}` }),
    actionBtn('Reject', () => decideAdj(r, false).then(x => x && run()), { tone: 'danger', id: `reject-${r.id}` }))) : null }));
  run();
  return box;
}
function decideAdj(r, approve) {
  return formSheet({
    title: `${approve ? 'Approve' : 'Reject'} ${signed(r.amount)} coins for ${r.name || r.uid}`, submit: approve ? 'Approve and apply' : 'Reject', tone: approve ? 'primary' : 'danger',
    intro: `Requested by ${r.byName || r.by}: "${r.reason}".`,
    fields: [{ name: 'note', label: 'Note (kept in the audit log)', type: 'textarea' }],
    onSubmit: v => admin('wallets/decide', { id: r.id, approve, note: v.note }),
  });
}

function wallet(el, uid, { go, can, me }) {
  const body = h('div.adm-stack');
  el.append(h('div.adm-toolbar', h('button.btn.btn-sm.btn-ghost', { onclick: () => go('wallets') }, raw(icon('back', 14)), 'Wallets')), body);
  const reload = () => load(body, () => admin('wallets/get', { uid }), d => {
    const u = d.user;
    const canAdjust = can('wallets.promo') || can('wallets.correct');
    return [
      h('section.adm-panel.adm-hero-user', { 'data-wallet': uid },
        h('div.adm-hero-row', userChip(u), h('div.adm-balance', h('span.label', 'Shadow Coins'), h('b', { 'data-wallet-balance': String(d.wallet.coins) }, n(d.wallet.coins)))),
        h('div.adm-actions.wrap',
          canAdjust && can('wallets.promo') ? actionBtn('Add promotional coins', () => act.adjustCoins(u, me.admin, 'promo').then(r => r && reload()), { ic: 'plus', tone: 'gold', id: 'promo' }) : null,
          canAdjust && can('wallets.correct') ? actionBtn('Correct balance', () => act.adjustCoins(u, me.admin, 'correction').then(r => r && reload()), { ic: 'edit', id: 'correct' }) : null,
          h('button.btn.btn-sm.btn-ghost', { onclick: () => go('users', { uid }) }, 'Open account'))),
      h('div.adm-grid2',
        panel({ title: 'Wallet' }, kv([
          ['Balance', n(d.wallet.coins)], ['Spent on gifts', n(d.wallet.totalSpent)],
          ['Promotional coins (all time)', n(d.wallet.totalPromo)], ['Corrections (net, all time)', signed(d.wallet.totalCorrections)],
          ['Last gift', d.wallet.lastGiftAt ? dateTime(d.wallet.lastGiftAt) : '—'],
          ['TEST coins', d.testCoins ? `Unlimited (testing) · ${n(d.testGifts)} TEST gifts` : 'No'],
        ])),
        panel({ title: 'Creator earnings' }, kv([
          ['Available', n(d.earnings.available)], ['Pending', n(d.earnings.pending)], ['Lifetime', n(d.earnings.lifetime)],
          ['Gifts sent', `${n(d.totals.sentCount)} · ${n(d.totals.sentCoins)} coins`], ['Gifts received', `${n(d.totals.receivedCount)} · ${n(d.totals.receivedCoins)} coins`],
        ]))),
      panel({ title: 'Adjustment history', sub: 'Every promotional coin and correction, with who did it and why.', id: 'adjustments' }, d.adjustments.length ? adjTable(d.adjustments) : emptyBlock('No adjustments.')),
      panel({ title: 'Gifts sent', id: 'sent' }, txTable('gifts', d.sent, go)),
      panel({ title: 'Gifts received', id: 'received' }, txTable('gifts', d.received, go)),
      d.purchases.length ? panel({ title: 'Coin purchases', id: 'purchases' }, txTable('purchases', d.purchases.map(p => ({ ...p, uid })), go)) : null,
    ].filter(Boolean);
  });
  reload();
}

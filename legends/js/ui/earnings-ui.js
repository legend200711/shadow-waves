/** earnings-ui.js — the creator and guest earnings dashboard (Insights → Earnings), and the revenue split explained. */
import { h, mount } from '../core/dom.js';
import { openSheet } from './sheet.js';
import { toast, errMsg } from './toast.js';
import { empty, giftingSoon, loader } from './components.js';
import { toDate, timeAgo } from '../core/format.js';
import * as E from '../services/earnings.js';
import { coinsText as c } from '../../shared/revenue.js';

/** The split, as shown before going live, on the dashboard and in the sheet. */
export function splitCard() {
  const row = (title, parts, note) => h('div.split-row', h('b', title),
    h('div.split-bar', { 'aria-hidden': 'true' }, parts.filter(p => p[1]).map(p => h(`i.${p[2]}`, { style: { flex: String(p[1]) } }))),
    h('div.small', parts.map(p => `${p[1]}% ${p[0]}`).join(' / ')), h('div.tiny.muted', note));
  return h('div.split-card', { 'data-split-card': '1' },
    row('Host personal gifts', [['Host', 80, 'me'], ['LEGENDS', 20, 'app']], 'Gifts sent to the host\'s own box, however many guests are on stage.'),
    row('Guest box gifts', [['Guest', 80, 'guest'], ['Host', 20, 'me'], ['LEGENDS', 0, 'app']], 'Gifts sent to a guest\'s box. LEGENDS takes nothing.'),
    h('p.tiny.muted', 'The same in every battle, layout and co-hosted live: winning or losing never changes it. Gifts on posts and Legend Files: 90% creator / 10% LEGENDS.'),
    h('p.tiny.muted', 'Percentages apply to the gift\'s full value in Shadow Coins. No processing fees or taxes are taken out of a gift. If a gift is refunded or charged back, everyone\'s share of it is taken back. Shadow Coins are virtual coins, not money.'));
}
export const openSplitSheet = () => openSheet({ title: 'How gifts are shared', content: [giftingSoon(), splitCard()] });

const KIND = {
  personal: l => ['Personal gift', `from ${l.senderName || 'a Legend'}`],
  guest: l => ['Gift to your guest box', `from ${l.senderName || 'a Legend'}`],
  commission: l => [`Hosting share · ${l.recipientName || 'guest'}'s box`, `gift from ${l.senderName || 'a Legend'}`],
  direct: l => ['Gift on your post or Legend File', `from ${l.senderName || 'a Legend'}`],
  reversal: l => [l.status === 'chargeback' ? 'Gift charged back' : 'Gift refunded', `gift from ${l.senderName || 'a Legend'}`],
};
/** What was taken from the gift's full value, spelled out. */
const parts = l => {
  const x = Math.sign(l.gross) || 1, v = n => c(n * x);
  return l.box === 'guest' ? `${v(l.gross)} coins: ${v(l.gross - l.hostCommission)} guest · ${v(l.hostCommission)} host · 0 LEGENDS`
    : l.box === 'before' ? `${v(l.gross)} coins` : `${v(l.gross)} coins: ${v(l.gross - l.platform)} you · ${v(l.platform)} LEGENDS`;
};
function lineEl(l) {
  const [title, who] = (KIND[l.kind] || KIND.direct)(l);
  return h('div.tx-row', { 'data-earn-line': l.kind }, h('div.grow', h('div', { style: { fontWeight: 700 } }, title),
    h('div.small.muted', `${l.giftName} ${who}${l.battle ? ' · battle' : ''} · ${timeAgo(l.at)}`), h('div.tiny.muted', parts(l))),
  h(`span.coin${l.earned < 0 ? '.neg' : ''}`, `${l.earned < 0 ? '−' : '+'}${c(Math.abs(l.earned))}`));
}
const kv = (label, value, { id, strong = false, minus = false } = {}) => h(`div.earn-kv${strong ? '.strong' : ''}`, h('span', label), h('b', { 'data-earn': id || null }, `${minus && value ? '−' : ''}${c(value)}`));

/** Draws the dashboard into el and keeps it up to date. Returns a function that stops it. */
export function renderEarnings(el, uid) {
  let stopped = false, timer = null, older = [], more = false, first = null, seq = 0;
  mount(el, loader());
  const top = h('div'), lives = h('div'), hist = h('div');
  const paintHist = () => {
    const seen = new Set(first.lines.map(l => l.id)), all = [...first.lines, ...older.filter(l => !seen.has(l.id))];
    mount(hist, h('div.section', h('div.label', 'Transaction history')), all.length ? h('div', all.map(lineEl)) : h('p.muted.small', 'No gifts yet.'),
      more ? h('button.btn.btn-sm.btn-block', { 'data-earn-more': '1', onclick: async e => {
        e.target.disabled = true;
        try { const d = await E.olderLines(all.at(-1).id); older = [...older, ...d.lines]; more = d.more; if (!stopped) paintHist(); } catch (x) { toast(errMsg(x), { type: 'error' }); e.target.disabled = false; }
      } }, 'Show older') : null);
  };
  function paint(d) {
    const t = d.totals, total = t.personalEarned + t.boxCommission + t.guestEarned + t.directEarned;
    mount(top, giftingSoon(),
      h('div.stat-cards', h('div.stat-card', h('b', { 'data-earn': 'total' }, c(total)), h('span', 'Coins earned')), h('div.stat-card', h('b', { 'data-earn': 'available' }, c(d.balance.available * 100)), h('span', 'Available balance (whole coins)'))),
      h('div.card.earn-card', { 'data-earn-host': '1' }, h('div.label', 'As a host'),
        kv('Personal gifts received', t.personalGross, { id: 'personalGross' }), kv('LEGENDS commission (20%)', t.personalPlatform, { id: 'personalPlatform', minus: true }),
        kv('Your personal gift earnings (80%)', t.personalEarned, { id: 'personalEarned' }),
        kv('Your share of guest boxes (20%)', t.boxCommission, { id: 'boxCommission' }),
        kv('Total livestream earnings', t.personalEarned + t.boxCommission, { id: 'hostTotal', strong: true })),
      h('div.card.earn-card', { 'data-earn-guest': '1' }, h('div.label', 'As a guest'),
        kv('Gifts received in guest boxes', t.guestGross, { id: 'guestGross' }), kv('Hosting commission paid (20%)', t.guestHostPaid, { id: 'guestHostPaid', minus: true }), kv('LEGENDS commission', 0, { id: 'guestPlatform' }),
        kv('Your guest earnings (80%)', t.guestEarned, { id: 'guestEarned', strong: true })),
      t.directGross ? h('div.card.earn-card', h('div.label', 'Posts and Legend File'), kv('Gifts received', t.directGross), kv('LEGENDS commission (10%)', t.directPlatform, { minus: true }), kv('Your earnings (90%)', t.directEarned, { strong: true })) : null,
      t.reversed ? h('p.small.muted', { 'data-earn-reversed': '1' }, `Refunds and chargebacks took back ${c(t.reversed)} coins of your earnings. The totals above no longer include those gifts.`) : null,
      d.balance.lifetime * 100 - total >= 100 ? h('p.tiny.muted', 'Your balance also includes gifts from before revenue sharing. Find them under Gifts.') : null);
    mount(lives, h('div.section', h('div.label', 'My lives')), d.lives.length ? h('div', d.lives.map(l => h('button.tx-row.earn-live', { 'data-earn-live': l.key, onclick: () => openLive(l) },
      h('div.grow', h('div.truncate', { style: { fontWeight: 700 } }, l.title || 'Live'), h('div.small.muted', `${toDate(l.startedAt)?.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) || ''} · ${l.gifts} ${l.gifts === 1 ? 'gift' : 'gifts'}`),
        h('div.tiny.muted', `Personal ${c(l.personalEarned)} · Guest boxes ${c(l.hostCommission)}`)), h('span.coin', `+${c(l.personalEarned + l.hostCommission)}`)))) : h('p.muted.small', 'No gifts in your lives yet.'));
    paintHist();
  }
  async function load() {
    const my = ++seq;
    try {
      const d = await E.myEarnings();
      if (stopped || my !== seq) return;
      const start = !first; first = d; if (!older.length) more = d.more;
      if (start) mount(el, top, lives, hist, h('div.section', h('div.label', 'How gifts are shared')), splitCard());
      paint(d);
    } catch (e) { if (!stopped && !first) mount(el, empty({ icon: 'shield', title: 'Couldn\'t load earnings', text: errMsg(e), action: h('button.btn', { onclick: load }, 'Try again') }), splitCard()); }
  }
  // The balance document changes with every gift: load the details again, at most every second or so.
  let got = false;
  const unsub = E.watchEarnings(uid, () => { if (!got) { got = true; return; } clearTimeout(timer); timer = setTimeout(load, 700); });
  load();
  return () => { stopped = true; clearTimeout(timer); unsub?.(); };
}
function openLive(l) {
  const body = h('div', loader());
  openSheet({ title: l.title || 'Live', cls: 'sheet-tall', content: body });
  E.liveBreakdown(l.key).then(({ live: x, guests }) => mount(body,
    h('div.card.earn-card', kv('Personal gifts received', x.personalGross), kv('LEGENDS commission (20%)', x.personalPlatform, { minus: true }), kv('Personal gift earnings (80%)', x.personalEarned), kv('Share of guest boxes (20%)', x.hostCommission), kv('Your total', x.personalEarned + x.hostCommission, { strong: true })),
    h('div.section', h('div.label', 'Guest boxes')), guests.length ? guests.map(g => h('div.card.earn-card', { 'data-earn-guest-row': g.uid }, h('b', g.name || 'Guest'), kv('Gifts received', g.gross), kv('Guest earned (80%)', g.earned), kv('Your share (20%)', g.hostCommission), kv('LEGENDS', 0))) : h('p.muted.small', 'No gifts to guests in this live.')))
    .catch(e => mount(body, h('p.error-text', errMsg(e))));
}

/** gifts-ui.js — gift panel, original neon gift art, and gift animations. */
import { h, raw } from '../core/dom.js';
import { icon } from './icons.js';
import { openSheet } from './sheet.js';
import { toast, errMsg } from './toast.js';
import { getCatalog, loadCatalog, watchWallet, sendGift, giftById, startCoinPurchase } from '../services/gifts.js';
import { store } from '../core/store.js';
import { fmtNum } from '../core/format.js';

/* Original line-art for each gift glyph (neon stroke style). */
const ART = {
  cat: '<path d="M18 50c0-14 8-22 14-22s14 8 14 22c0 6-6 10-14 10s-14-4-14-10z"/><path d="m20 32-2-14 9 8M44 32l2-14-9 8"/><circle cx="26.5" cy="42" r="2.2" fill="currentColor"/><circle cx="37.5" cy="42" r="2.2" fill="currentColor"/><path d="M30 48l2 2 2-2M14 44h8M14 48h8M42 44h8M42 48h8"/>',
  bolt: '<path d="M36 6 16 36h14l-4 22 22-32H34z"/><path d="M10 20l6 4M54 40l-6-2M50 14l-5 5" opacity=".6"/>',
  flame: '<path d="M32 58c-11 0-18-7-18-17 0-9 6-14 10-20 1 5 3 7 6 9-1-9 3-17 10-21-1 9 3 14 7 19 3 4 5 8 5 14 0 9-8 16-20 16z"/><path d="M32 58c-5 0-8-3-8-8 0-4 3-7 5-10 1 2 2 4 4 4 1-3 2-6 5-8 0 3 2 6 3 8 1 2 2 4 2 6 0 5-5 8-11 8z"/>',
  wolf: '<path d="M14 18l8 12 10-4 10 4 8-12-2 18c3 4 4 8 4 12L42 58H22L12 48c0-4 1-8 4-12z"/><path d="M24 40l5 2M40 40l-5 2M28 50l4 3 4-3"/><path d="M32 30v8"/>',
  scythe: '<path d="M20 58 42 10"/><path d="M38 18c8-8 20-8 22 0-8-3-15-1-20 6"/><circle cx="22" cy="24" r="8"/><path d="M18 24h1M25 24h1M20 29h4"/><path d="M14 36c2 8 8 12 16 12" opacity=".6"/>',
  crown: '<path d="M10 24l10 10 12-20 12 20 10-10-4 26H14z"/><path d="M14 54h36"/><circle cx="32" cy="38" r="4"/><circle cx="10" cy="24" r="2.5" fill="currentColor"/><circle cx="54" cy="24" r="2.5" fill="currentColor"/><circle cx="32" cy="14" r="2.5" fill="currentColor"/>',
};
const TIER_COLOR = { 1: ['#7fe3ff', '#2e7dff'], 2: ['#b9a8ff', '#4fb4ff'], 3: ['#ffe29a', '#ff9f3d'] };
export function giftArt(gift, cls = 'gift-art') {
  const [c1, c2] = TIER_COLOR[gift.tier] || TIER_COLOR[1];
  const id = `g-${gift.id}-${Math.random().toString(36).slice(2, 6)}`;
  return raw(`<svg class="${cls}" viewBox="0 0 64 64" fill="none" stroke="url(#${id})" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs>
    <g style="color:${c1}">${ART[gift.glyph] || ART.flame}</g></svg>`);
}

export function playGiftFx(giftOrId, senderName = '') {
  const g = typeof giftOrId === 'string' ? giftById(giftOrId) : giftOrId;
  if (!g) return;
  const fx = h(`div.gift-fx.tier${g.tier}`, g.tier >= 2 ? h('div.gfx-ring') : null,
    h('div.gfx-core', giftArt(g), h('div.gfx-label', senderName ? `${senderName} sent ${g.name}` : g.name)));
  document.body.appendChild(fx);
  setTimeout(() => fx.remove(), 2700);
}

/**
 * Open the gift panel.
 * target: { uid, name }  context: { type, id, battleId?, side? }
 */
export async function openGiftPanel(target, context, { onSent } = {}) {
  const me = store.get().user;
  if (!me) return toast('Sign in to send gifts.');
  if (target.uid === me.uid) return toast('You can\'t gift yourself.');
  let balance = null, selected = null, sending = false;
  const balEl = h('span.coin', raw(icon('coin', 16)), '…');
  const grid = h('div.gift-grid');
  const sendBtn = h('button.btn.btn-gold.btn-block', { disabled: true, 'data-send-gift': '1' }, 'Select a gift');
  const status = h('div.error-text');
  let unsub = null, catalog = getCatalog();
  const s = openSheet({ title: `Gift ${target.name}`, onClose: () => unsub?.(), content: [
    h('div.wallet-row', h('div', h('div.label', 'Shadow Coins'), balEl),
      h('button.btn.btn-sm', { onclick: () => buyCoinsSheet() }, raw(icon('plus', 14)), 'Get coins')),
    grid, h('div', { style: { height: '14px' } }), status, sendBtn,
    h('p.tiny.muted', { style: { textAlign: 'center', marginTop: '10px' } }, context.type === 'battle' ? 'Gifts add their coin value to this side\'s battle score.' : '90% of every gift goes to the creator.'),
  ] });
  unsub = watchWallet(me.uid, b => { balance = b; balEl.replaceChildren(raw(icon('coin', 16)), b == null ? '—' : fmtNum(b)); paint(); });

  loadCatalog().then(c => { catalog = c; paint(); }).catch(() => {});
  function paint() {
    grid.replaceChildren(...catalog.map(g => h(`button.gift-item${selected?.id === g.id ? '.selected' : ''}${balance != null && balance < g.coins ? '.unaffordable' : ''}`,
      { 'data-gift': g.id, onclick: () => { selected = g; paint(); } },
      giftArt(g), h('span.g-name', g.name), h('span.coin.g-cost', raw(icon('coin', 12)), g.coins))));
    sendBtn.disabled = !selected || sending;
    sendBtn.textContent = sending ? 'Sending…' : selected ? `Send ${selected.name} · ${selected.coins}` : 'Select a gift';
  }
  paint();
  sendBtn.addEventListener('click', async () => {
    if (!selected) return;
    if (balance != null && balance < selected.coins) { status.textContent = 'Not enough Shadow Coins — get more to send this gift.'; return; }
    sending = true; status.textContent = ''; paint();
    try {
      await sendGift(selected.id, target.uid, context);
      playGiftFx(selected, store.get().profile?.displayName);
      onSent?.(selected);
      s.close();
    } catch (e) { status.textContent = errMsg(e); }
    sending = false; paint();
  });
}

export function buyCoinsSheet() {
  const packs = [1, 5, 10, 25, 50];
  let amt = 5;
  const list = h('div.chips.wrap');
  const paint = () => list.replaceChildren(...packs.map(p => h(`button.chip${p === amt ? '.active' : ''}`, { onclick: () => { amt = p; paint(); } }, `$${p} · ${p * 100} coins`)));
  paint();
  const note = h('div.error-text');
  openSheet({ title: 'Get Shadow Coins', content: [
    h('p.muted.small', '100 Shadow Coins = $1.00. Payments are processed by PayPal and coins are credited only after the payment is verified on the server.'),
    list, h('div', { style: { height: '14px' } }), note,
    h('button.btn.btn-gold.btn-block', { onclick: async e => {
      e.target.disabled = true; e.target.textContent = 'Opening PayPal…';
      try { await startCoinPurchase(amt); } catch (err) { note.textContent = errMsg(err); e.target.disabled = false; e.target.textContent = 'Pay with PayPal'; }
    } }, 'Pay with PayPal'),
  ] });
}

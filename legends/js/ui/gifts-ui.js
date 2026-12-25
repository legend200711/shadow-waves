/** gifts-ui.js — gift panel, original neon gift art, and gift animations. */
import { canBuyCoins, giftingOpen } from '../core/android-app.js';
import { h, raw, mount } from '../core/dom.js';
import { icon } from './icons.js';
import { openSheet } from './sheet.js';
import { toast, errMsg } from './toast.js';
import { giftingSoon } from './components.js';
import { getCatalog, loadCatalog, watchWallet, sendGift, giftById, startCoinPurchase, getGiftCategories } from '../services/gifts.js';
import * as G from '../services/gifts.js';
import { store } from '../core/store.js';
import { fmtNum } from '../core/format.js';
import { boxOf } from '../../shared/revenue.js';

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
  // A picture uploaded in the Admin Control Center replaces the built-in drawing.
  if (gift.image) return h(`img.${cls.trim().split(/\s+/).join('.')}.gift-img`, { src: gift.image, alt: '', loading: 'lazy', decoding: 'async', draggable: 'false' });
  const [c1, c2] = TIER_COLOR[gift.tier] || TIER_COLOR[1];
  const id = `g-${gift.id}-${Math.random().toString(36).slice(2, 6)}`;
  return raw(`<svg class="${cls}" viewBox="0 0 64 64" fill="none" stroke="url(#${id})" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs>
    <g style="color:${c1}">${ART[gift.glyph] || ART.flame}</g></svg>`);
}

/** username shows under the name as @username; test adds a TEST tag (a free gift that moved no coins). */
export function playGiftFx(giftOrId, senderName = '', { username = '', test = false } = {}, retried = false) {
  const g = typeof giftOrId === 'string' ? giftById(giftOrId) : giftOrId;
  // A gift added in the Admin Control Center: load the catalog once, then play it.
  if (!g) { if (!retried && typeof giftOrId === 'string') loadCatalog().then(() => playGiftFx(giftOrId, senderName, { username, test }, true)).catch(() => {}); return; }
  // An uploaded animation plays in place of the picture: a short video (muted), or an animated image.
  const motion = !g.animation ? null : /\.(webm|mp4)(\?|$)/i.test(g.animation)
    ? h('video.gift-art.gift-motion', { src: g.animation, autoplay: true, muted: true, playsinline: '', 'aria-hidden': 'true', disablepictureinpicture: '' })
    : h('img.gift-art.gift-motion', { src: g.animation, alt: '', 'aria-hidden': 'true' });
  const fx = h(`div.gift-fx.tier${g.tier}`, { 'data-gift-fx': g.id }, g.tier >= 2 ? h('div.gfx-ring') : null,
    h('div.gfx-core', motion || giftArt(g), h('div.gfx-label', senderName ? `${senderName} sent ${g.name}` : g.name),
      username || test ? h('div.gfx-sub', username ? `@${username}` : null, test ? h('span.test-pill', 'TEST') : null) : null));
  document.body.appendChild(fx);
  setTimeout(() => fx.remove(), 2700);
}

/**
 * Open the gift panel.
 * target: { uid, name }  context: { type, id, battleId?, side? }
 * people() → [{ uid, name, host? }], contextFor(uid): in a live with guests, whose box the gift goes to.
 */
export async function openGiftPanel(target, context, { onSent, people = null, contextFor = null } = {}) {
  const me = store.get().user;
  if (!me) return toast('Sign in to send gifts.');
  if (target.uid === me.uid) return toast('You can\'t gift yourself.');
  // testCoins: this account has admin-granted unlimited TEST coins (free gifts that move no coins).
  let balance = null, selected = null, sending = false, testCoins = false;
  let testKnown = typeof G.watchTestCoins !== 'function'; // wait for the grant check before showing a balance
  const balLabel = h('div.label', 'Shadow Coins');
  const balEl = h('span.coin', { 'data-balance': '1' }, raw(icon('coin', 16)), '…');
  const getCoins = !canBuyCoins() ? null : h('button.btn.btn-sm', { 'data-get-coins': '1', onclick: () => buyCoinsSheet() }, raw(icon('plus', 14)), 'Get coins');
  const testNote = h('p.tiny.test-note.hidden', { 'data-test-note': '1' },
    'TEST coins are unlimited and free, for testing gifts. They are not real coins: the creator receives no coins or earnings from TEST gifts.');
  const grid = h('div.gift-grid');
  // Categories from the Admin Control Center: chips above the grid, only when gifts use them.
  const catRow = h('div.gift-cats.hidden', { role: 'tablist', 'aria-label': 'Gift categories' });
  let cat = '';
  const sendBtn = h('button.btn.btn-gold.btn-block', { disabled: true, 'data-send-gift': '1' }, 'Select a gift');
  const status = h('div.error-text');
  const foot = h('p.tiny.muted', { style: { textAlign: 'center', marginTop: '10px' } });
  const toRow = h('div.gift-to.hidden', { role: 'radiogroup', 'aria-label': 'Who gets this gift' });
  let retry = null; // a gift that may have arrived although no answer came back: { key, id }
  let unsub = null, unsubTest = null, catalog = getCatalog();
  const s = openSheet({ title: `Gift ${target.name}`, onClose: () => { unsub?.(); unsubTest?.(); }, content: [
    giftingSoon(), h('div.wallet-row', h('div', balLabel, balEl), getCoins),
    toRow, testNote, catRow, grid, h('div', { style: { height: '14px' } }), status, sendBtn, foot,
  ] });
  unsub = watchWallet(me.uid, b => { balance = b; paint(); });
  unsubTest = G.watchTestCoins?.(me.uid, on => { testCoins = on; testKnown = true; paint(); }) || null;

  loadCatalog().then(c => { catalog = c; paint(); }).catch(() => {});
  function paintTo() {
    const list = people?.() || [];
    toRow.classList.toggle('hidden', list.length < 2);
    if (list.length > 1) mount(toRow, h('span.label', 'To'), list.map(p => h(`button.chip${p.uid === target.uid ? '.active' : ''}`, { type: 'button', role: 'radio', 'aria-checked': String(p.uid === target.uid), 'data-gift-to': p.uid, disabled: sending,
      onclick: () => { target = p; status.textContent = ''; const t = s.panel.querySelector('.sheet-title'); if (t) t.textContent = `Gift ${p.name}`; paint(); } }, p.name, p.host ? h('small', ' Host') : null)));
  }
  /** Where the coins go, for this recipient. */
  function shares() {
    const box = boxOf(context, target.uid);
    return box === 'host' ? `80% goes to ${target.name || 'the host'} and 20% to LEGENDS.` : box === 'guest' ? `80% goes to ${target.name || 'the guest'} and 20% to the host. LEGENDS takes nothing.` : '90% of this gift goes to the creator and 10% to LEGENDS.';
  }
  function paint() {
    if (contextFor) context = contextFor(target.uid);
    paintTo();
    if (!testKnown) {
      mount(balEl, raw(icon('coin', 16)), '…');
    } else if (testCoins) {
      mount(balLabel, 'TEST coins ', h('span.test-pill', 'TEST'));
      mount(balEl, raw(icon('coin', 16)), h('span', { 'aria-label': 'unlimited' }, '∞'));
    } else {
      mount(balLabel, 'Shadow Coins');
      mount(balEl, raw(icon('coin', 16)), balance == null ? '—' : fmtNum(balance));
    }
    balEl.dataset.test = testCoins ? '1' : '';
    getCoins?.classList.toggle('hidden', testCoins);
    testNote.classList.toggle('hidden', !testCoins);
    // Battles are scored by viewers' taps only: say so on a battle gift, so nobody pays for points.
    foot.textContent = testCoins
      ? (context.type === 'battle' ? 'TEST gift: it shows in the live like any gift. It doesn\'t change the battle score (only taps do). The creator receives no coins.' : 'TEST gift: it shows in the live like any gift. The creator receives no coins.')
      : (context.type === 'battle' ? `${shares()} Gifts don\'t change the battle score: only taps do.` : shares());
    const short = g => giftingOpen() && testKnown && !testCoins && balance != null && balance < g.coins;
    const cats = getGiftCategories().filter(c => catalog.some(g => g.category === c.id));
    if (cat && !cats.some(c => c.id === cat)) cat = '';
    catRow.classList.toggle('hidden', !cats.length);
    mount(catRow, ...(cats.length ? [['', 'All'], ...cats.map(c => [c.id, c.name])] : []).map(([id, name]) =>
      h(`button.chip${cat === id ? '.active' : ''}`, { role: 'tab', 'aria-selected': String(cat === id), 'data-gift-cat': id || 'all', onclick: () => { cat = id; paint(); } }, name)));
    mount(grid, ...catalog.filter(g => !cat || g.category === cat).map(g => h(`button.gift-item${selected?.id === g.id ? '.selected' : ''}${short(g) ? '.unaffordable' : ''}`,
      { 'data-gift': g.id, onclick: () => { selected = g; paint(); } },
      giftArt(g), h('span.g-name', g.name), h('span.coin.g-cost', raw(icon('coin', 12)), g.coins))));
    const closed = !giftingOpen() && !testCoins; // TEST gifts move no coins, so they can be tried before gifting opens
    sendBtn.disabled = closed || !selected || sending || !testKnown;
    sendBtn.textContent = closed ? 'Gifting coming soon' : sending ? 'Sending…' : selected ? `Send ${selected.name} · ${testCoins ? 'TEST' : selected.coins}` : 'Select a gift';
  }
  paint();
  sendBtn.addEventListener('click', async () => {
    if (!selected || !testKnown || (!giftingOpen() && !testCoins)) return;
    if (!testCoins && balance != null && balance < selected.coins) { status.textContent = canBuyCoins() ? 'Not enough Shadow Coins — get more to send this gift.' : 'Not enough Shadow Coins for this gift.'; return; }
    if (contextFor) context = contextFor(target.uid);
    const key = `${selected.id}|${target.uid}|${testCoins}`;
    const txId = retry?.key === key ? retry.id : crypto.randomUUID();
    sending = true; status.textContent = ''; paint();
    try {
      const res = await sendGift(selected.id, target.uid, context, { test: testCoins, clientTxId: txId });
      retry = null;
      const p = store.get().profile;
      playGiftFx(selected, p?.displayName, { username: p?.username, test: !!res?.test });
      onSent?.(selected, res);
      s.close();
    } catch (e) {
      // No clear answer: sending the same gift again uses the same id, so it can't be charged twice.
      retry = e.uncertain ? { key, id: txId } : null;
      status.textContent = errMsg(e);
    }
    sending = false; paint();
  });
}

export function buyCoinsSheet() {
  if (!canBuyCoins()) return;
  const packs = [1, 5, 10, 25, 50];
  let amt = 5;
  const list = h('div.chips.wrap');
  const paint = () => mount(list, ...packs.map(p => h(`button.chip${p === amt ? '.active' : ''}`, { onclick: () => { amt = p; paint(); } }, `$${p} · ${p * 100} coins`)));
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

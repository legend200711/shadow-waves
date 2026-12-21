/** Creator Insights — Daily Flame of Shadows stats, gift history, and THE DAILY FLAME community (live loyalty levels). */
import { h, raw, mount } from '../core/dom.js';
import { icon } from '../ui/icons.js';
import { store } from '../core/store.js';
import { creatorFlameStats, flameHistory, myDailyFlame, msUntilRecharge } from '../services/flames.js';
import { giftHistory, watchWallet, giftById } from '../services/gifts.js';
import { pageHeader, loader, empty, avatar } from '../ui/components.js';
import { giftArt, buyCoinsSheet } from '../ui/gifts-ui.js';
import { fmtNum, timeAgo } from '../core/format.js';
import { errMsg } from '../ui/toast.js';
import { renderCommunity } from '../ui/daily-flame-ui.js';

export async function render(root, { query }) {
  const uid = store.get().user.uid;
  let tab = query.get('tab') || 'flames';
  const tabs = h('div.tabs'); const body = h('div', { style: { marginTop: '14px' } });
  root.append(h('div.page', pageHeader('Insights', { back: true }), tabs, body));
  let unsubWallet = null, stopCommunity = null;
  const paintTabs = () => mount(tabs, ...[['flames', 'Flames'], ['gifts', 'Gifts'], ['dailyflame', 'Daily Flame']].map(([t, l]) => h(`button.tab${t === tab ? '.active' : ''}`, { 'data-tab': t, onclick: () => { tab = t; load(); } }, l)));
  async function load() {
    paintTabs(); unsubWallet?.(); stopCommunity?.(); stopCommunity = null; mount(body, loader());
    try { tab === 'flames' ? await flames() : tab === 'gifts' ? await gifts() : (stopCommunity = renderCommunity(body, uid)); }
    catch (e) { mount(body, empty({ icon: 'shield', title: 'Couldn\'t load insights', text: errMsg(e) })); }
  }
  async function flames() {
    const [s, hist, daily] = await Promise.all([creatorFlameStats(uid), flameHistory(uid), myDailyFlame()]);
    const max = Math.max(1, ...hist.map(x => x.count));
    const hh = Math.floor(msUntilRecharge() / 3600000);
    mount(body, 
      h(`div.daily-card${daily ? '.spent' : ''}`, h('div.df-ico', raw(icon('flame', 28))),
        h('div', h('b', daily ? 'Your Daily Flame is spent' : 'Your Daily Flame is ready'),
          h('div.muted.small', daily ? `It recharges in about ${hh}h. Long-press a flame on any post to bestow it.` : 'Long-press the flame on any post to bestow your Daily Flame of Shadows (worth 10).'))),
      h('div', { style: { height: '14px' } }),
      h('div.stat-cards',
        h('div.stat-card', { 'data-stat': 'power' }, h('b.grad-text', fmtNum(s.power)), h('span', 'Flame power (all time)')),
        h('div.stat-card', { 'data-stat': 'today' }, h('b', fmtNum(s.today)), h('span', 'Flames today')),
        h('div.stat-card', h('b', fmtNum(s.week)), h('span', 'Flames · 7 days')),
        h('div.stat-card', { 'data-stat': 'daily' }, h('b', fmtNum(s.daily)), h('span', `Daily Flames received (${s.dailyToday} today)`))),
      h('div.card', { style: { marginTop: '14px' } }, h('div.label', 'Flames received · last 7 days (UTC)'),
        h('div.bars', hist.map(x => h('div.bar', h('em', String(x.count)), h('i', { style: { height: `${(x.count / max) * 100}%` } }),
          h('span', new Date(x.day).toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' })))))));
  }
  async function gifts() {
    const bal = h('span.coin', '…');
    unsubWallet = watchWallet(uid, b => mount(bal, raw(icon('coin', 18)), b == null ? '—' : fmtNum(b)));
    const [recv, sent] = await Promise.all([giftHistory(uid, 'received').catch(e => { console.warn(e); return []; }), giftHistory(uid, 'sent').catch(() => [])]);
    const total = recv.reduce((n, t) => n + (t.creatorCoins || 0), 0);
    const row = (t, dir) => {
      const g = giftById(t.giftId) || { name: t.giftName || 'Gift', tier: 1, glyph: 'flame' };
      return h('div.tx-row', giftArt(g, 'gift-art'), h('div.grow', h('div', { style: { fontWeight: 700 } }, `${g.name}`),
        h('div.small.muted', dir === 'in' ? `from ${t.senderName || 'a Legend'}` : `to ${t.recipientName || 'a Legend'}`, ` · ${t.contentType || ''} · ${timeAgo(t.createdAt)}`)),
        h('span.coin', dir === 'in' ? `+${t.creatorCoins ?? t.coinAmount}` : `−${t.coinAmount}`));
    };
    mount(body, 
      h('div.wallet-row', h('div', h('div.label', 'Wallet balance'), bal), h('button.btn.btn-sm.btn-gold', { onclick: buyCoinsSheet }, 'Get coins')),
      h('div.stat-cards', h('div.stat-card', h('b', fmtNum(total)), h('span', 'Coins earned from gifts')), h('div.stat-card', h('b', String(recv.length)), h('span', 'Gifts received')), h('div.stat-card', h('b', String(sent.length)), h('span', 'Gifts sent'))),
      h('div.section', h('div.label', 'Received')), recv.length ? h('div', recv.map(t => row(t, 'in'))) : h('p.muted.small', 'No gifts received yet.'),
      h('div.section', h('div.label', 'Sent')), sent.length ? h('div', sent.map(t => row(t, 'out'))) : h('p.muted.small', 'No gifts sent yet.'));
  }
  load();
  return () => { unsubWallet?.(); stopCommunity?.(); };
}

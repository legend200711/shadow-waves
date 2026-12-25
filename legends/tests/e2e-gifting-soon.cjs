/**
 * e2e-gifting-soon.cjs — before gifting opens (shared/gift-catalog.js GIFTING_OPEN): gifts and percentages
 * are shown as a preview, nothing can be sent or bought, and nobody's coins change.
 */
const H = require('./harness.cjs');
const path = require('path'), fs = require('fs');
const OUT = path.join(__dirname, 'output');
let fails = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  await H.resetEmulators();
  const browser = await H.launch(), viewport = { width: 390, height: 844 };
  const a = await H.newUser(browser, { name: 'ann', viewport, giftingOpen: false }), b = await H.newUser(browser, { name: 'ben', viewport, giftingOpen: false });
  await H.register(a.page, { name: 'Ann Fan', username: 'annfan', email: 'ann@test.dev' });
  await H.register(b.page, { name: 'Ben Host', username: 'benhost', email: 'ben@test.dev' });
  for (const x of [a, b]) x.uid = await H.uidOf(x.page);
  await H.adminSet(`wallets/${a.uid}`, { uid: a.uid, shadowCoins: 500 });
  await H.adminSet(`wallets/${b.uid}`, { uid: b.uid, shadowCoins: 0 });
  const calls = [];
  a.page.on('request', r => { if (/\/legends\/gift|\/paypal/.test(r.url())) calls.push(r.url()); });
  const soon = (p, inside = 'body') => p.evaluate(s => /Gifting coming soon/.test(document.querySelector(s)?.querySelector('[data-gifting-soon]')?.innerText || ''), inside);

  await a.page.evaluate(async t => { (await import('/legends/js/ui/gifts-ui.js')).openGiftPanel(t, { type: 'profile', id: t.uid }); }, { uid: b.uid, name: 'Ben Host' });
  await a.page.waitForSelector('.gift-item'); await wait(700);
  await a.page.click('[data-gift="wolf"]');
  const s = await a.page.evaluate(() => { const e = document.querySelector('[data-send-gift]'), p = e.closest('.sheet'); return { off: e.disabled, label: e.textContent, coins: p.querySelector('[data-balance]').innerText.trim(), buy: !!p.querySelector('[data-get-coins]'), gifts: p.querySelectorAll('.gift-item').length }; });
  ok(await soon(a.page, '.sheet'), 'the gift panel says gifting is coming soon');
  ok(s.gifts >= 6 && s.coins === '500', `the gifts and the coins somebody has are still shown (${s.gifts} gifts, ${s.coins} coins)`);
  ok(s.off && s.label === 'Gifting coming soon' && !s.buy, 'a gift can\'t be sent and no coins are on sale');
  await a.page.evaluate(() => document.querySelector('[data-send-gift]').click()); await wait(500);
  await a.page.screenshot({ path: `${OUT}/gifting-soon-panel.png` });
  await a.page.evaluate(async () => { (await import('/legends/js/ui/gifts-ui.js')).buyCoinsSheet(); }); await wait(400);
  ok(!/Pay with PayPal/.test(await a.page.evaluate(() => document.body.innerText)), 'the PayPal sheet can\'t be opened');
  const refused = await a.page.evaluate(async () => { try { await (await import('/legends/js/services/gifts.js')).startCoinPurchase(1); return ''; } catch (e) { return e.message; } });
  ok(refused === 'gifting_closed' && !calls.length, `no gift or payment request was made (${refused}, ${calls.length} requests)`);
  ok((await H.adminGet(`wallets/${a.uid}`)).shadowCoins === 500, 'nobody\'s coins changed');

  for (const tab of ['gifts', 'earnings']) {
    await a.page.reload(); await H.go(a.page, `/insights?tab=${tab}`); await a.page.waitForSelector(tab === 'gifts' ? '.wallet-row' : '[data-earn="total"]', { timeout: 15000 });
    ok(await soon(a.page) && !(await a.page.$('[data-get-coins]')), `Insights, ${tab}: coming soon, and no coins on sale`);
  }
  await H.go(b.page, '/go-live'); await b.page.waitForSelector('[data-split-info]'); await wait(700);
  const row = await b.page.textContent('[data-split-info]');
  ok(/80% you \/ 20% LEGENDS/.test(row) && /Gifting coming soon/.test(row), 'Go Live: the split is still shown, with "coming soon"');
  await b.page.click('[data-split-info]'); await b.page.waitForSelector('.sheet [data-split-card]'); await wait(500);
  ok(await soon(b.page, '.sheet'), 'How gifts are shared: coming soon');
  await b.page.screenshot({ path: `${OUT}/gifting-soon-split.png` });
  await b.page.goto(new URL('/terms.html', b.page.url()).href);
  ok(/Gifting coming soon/.test(await b.page.innerText('body')), 'the terms say so too');
  ok(!a.page.errors.length && !b.page.errors.length, `no page errors (${[...a.page.errors, ...b.page.errors].join(' | ').slice(0, 200)})`);
  await browser.close();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

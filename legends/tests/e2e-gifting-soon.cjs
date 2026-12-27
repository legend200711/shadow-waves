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

  // The gift button: on no screen while gifting is closed, and back on every one of them when it opens.
  const c = await H.newUser(browser, { name: 'cat', viewport });
  await H.register(c.page, { name: 'Cat Rival', username: 'catrival', email: 'cat@test.dev' }); c.uid = await H.uidOf(c.page);
  const now = Date.now(), room = x => ({ hostId: x.uid, hostName: 'Host', title: 'Night live', status: 'live', isLive: true, engine: 'livekit', seats: {}, startedAt: new Date(now), heartbeatAt: now + 600e3 });
  const run = { status: 'active', winner: null, durationSec: 600, startsAt: now - 5000, endsAt: now + 600e3, createdAt: new Date() };
  const post = { creatorId: b.uid, creatorName: 'Ben Host', mediaType: 'text', caption: 'Hello Legends', status: 'published', visibility: 'public', createdAt: new Date() };
  const host = 'livehost', stage = 'stagehost', duel = 'duelhost', rival = 'duelrival';
  await Promise.all([
    H.adminSet('videos/p1', { ...post, mediaType: 'video', videoUrl: '/legends/tests/fixtures/clip.webm' }), H.adminSet('videos/n1', { ...post, place: 'global' }), H.adminSet('videos/r1', { ...post, kind: 'replay', mediaType: 'video', videoUrl: '/legends/tests/fixtures/clip.webm', replay: { clipPolicy: 'off' } }),
    H.adminSet(`liveRooms/${host}`, room({ uid: host })),
    H.adminSet(`liveRooms/${stage}`, { ...room({ uid: stage }), battleId: 'st', battleKind: 'stage', seats: { [b.uid]: { name: 'Ben', slot: 1 } } }),
    H.adminSet('battles/st', { kind: 'stage', room: stage, a: stage, participants: [stage, b.uid], teamOf: { [stage]: 't0', [b.uid]: 't1' }, points: { [stage]: 0, [b.uid]: 0 }, scores: { t0: 0, t1: 0 }, teams: 2, format: '1v1', ...run }),
    H.adminSet(`liveRooms/${duel}`, { ...room({ uid: duel }), battleId: 'du' }), H.adminSet(`liveRooms/${rival}`, { ...room({ uid: rival }), battleId: 'du' }),
    H.adminSet('battles/du', { kind: 'duel', a: duel, b: rival, participants: [duel, rival], aName: 'Duel', bName: 'Rival', scoreA: 0, scoreB: 0, series: 'du', round: 1, ...run }),
  ]);
  const SCREENS = [['videos on Home', '/home', '.rail-btn[data-comments]'], ['a post', '/post/p1', '.rail-btn[data-comments]'], ['the Global Feed', '/global', '.post-card [data-comments]'], ['a Shadow Note', '/post/n1', '.post-card [data-comments]'], ['a replay', '/replay/r1', '.rail-btn[data-comments]'], ['a profile', `/legend/${b.uid}`, '[data-profile-more]'],
    ['a live', `/live/${host}`, '[data-live-flame]'], ['a co-host or guest battle', `/live/${stage}`, '[data-stage-flame]'], ['a Host vs Host battle', `/live/${duel}`, '[data-battle-flame]']];
  for (const [name, route, ready] of SCREENS) {
    const count = async p => {
      await H.go(p, route);
      try { await p.waitForSelector(ready, { state: 'attached', timeout: 12000 }); } catch { return -1; }
      return p.evaluate(() => document.querySelectorAll('[data-gift-post],[data-live-gift],[data-battle-gift],[data-stage-gift],[aria-label^="Send gift"],[aria-label^="Send a gift"]').length);
    };
    const [off, on] = await Promise.all([count(a.page), count(c.page)]);
    ok(off === 0 && on > 0, `${name}: no gift button while gifting is closed, and it is back when gifting opens (${off} / ${on})`);
    if (route === '/post/p1' || route === `/live/${host}`) await a.page.screenshot({ path: `${OUT}/gifting-off-${route.split('/')[1]}.png` });
  }
  await b.page.goto(new URL('/terms.html', b.page.url()).href);
  ok(/Gifting coming soon/.test(await b.page.innerText('body')), 'the terms say so too');
  ok(!a.page.errors.length && !b.page.errors.length, `no page errors (${[...a.page.errors, ...b.page.errors].join(' | ').slice(0, 200)})`);
  await browser.close();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

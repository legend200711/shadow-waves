/**
 * e2e-test-coins.cjs — TEST coins in real browsers against the emulators.
 * A host goes live. A tester with an admin-granted TEST coins entitlement sees ∞ TEST coins in
 * the gift panel and sends every gift, twice: the host sees each gift's animation with the
 * tester's @username and a TEST tag, a TEST chat line naming the gift, and the live's gift count
 * going up. Nothing real moves: the tester's wallet and the host's earnings stay as they were.
 * A normal viewer's paid gift still works as before. The tester's Insights list the TEST gifts
 * apart from real gifts, and the host's notifications mark them TEST (no coins).
 */
const H = require('./harness.cjs');
const path = require('path');
const OUT = path.join(__dirname, 'output');
let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (c) passes++; else fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 10000, step = 250) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(step); } return null; }
/** Screenshot once gift animations (2.7 s) have finished. */
async function shot(page, name) {
  await until(async () => !(await page.$('.gift-fx')), 6000);
  await page.screenshot({ path: `${OUT}/${name}.png` }).catch(() => {});
}
/** Record gift animations as they appear (each lasts ~2.7 s). */
const recordFx = page => page.evaluate(() => {
  window.__gfx = [];
  new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => {
    if (n.nodeType === 1 && n.dataset.giftFx) window.__gfx.push({ gift: n.dataset.giftFx, text: n.innerText.replace(/\s+/g, ' ') });
  }))).observe(document.body, { childList: true });
});
const fxLog = page => page.evaluate(() => window.__gfx);

(async () => {
  const { GIFTS } = await import('../shared/gift-catalog.js');
  await H.resetEmulators();
  const browser = await H.launch();
  const phone = { width: 400, height: 800 };
  const host = await H.newUser(browser, { name: 'host', viewport: phone });
  const tester = await H.newUser(browser, { name: 'tester', viewport: phone });
  const viewer = await H.newUser(browser, { name: 'viewer', viewport: phone });
  await H.register(host.page, { name: 'Hana Host', username: 'hostyhana', email: 'hana@test.dev' });
  await H.register(tester.page, { name: 'Tess Tester', username: 'tester_one', email: 'tess@test.dev' });
  await H.register(viewer.page, { name: 'Vic Viewer', username: 'vicviewer', email: 'vic@test.dev' });
  for (const x of [host, tester, viewer]) x.uid = await H.uidOf(x.page);
  ok(host.uid && tester.uid && viewer.uid, 'registered a host, a tester and a viewer');
  // Failed requests, so the expected refusal (TEST coins switched off) can be told from real errors.
  for (const x of [host, tester, viewer]) { x.bad = []; x.page.on('response', r => { if (r.status() >= 400) x.bad.push(`${r.status()} ${new URL(r.url()).pathname}`); }); }

  // Real balances before (the tester has a few real coins that must stay untouched).
  await H.adminSet(`wallets/${tester.uid}`, { uid: tester.uid, shadowCoins: 30 });
  await H.adminSet(`wallets/${viewer.uid}`, { uid: viewer.uid, shadowCoins: 500 });
  // The admin grant: in production it is created in the Firebase console, never from the app.
  await H.adminSet(`testEntitlements/${tester.uid}`, { unlimitedGiftCoins: true, username: 'tester_one' });

  // ── Host goes live ──
  await H.go(host.page, '/go-live');
  await host.page.fill('#liveTitle', 'Gift test night');
  await host.page.click('[data-start-live]');
  await host.page.waitForFunction(uid => location.hash === `#/live/${uid}`, host.uid, { timeout: 20000 });
  ok(await until(() => host.page.$('[data-gift-count]')), 'the live shows a gift count');
  await recordFx(host.page);

  // ── The tester's gift panel ──
  await H.go(tester.page, `/live/${host.uid}`);
  await tester.page.waitForSelector('[data-live-gift]', { timeout: 15000 });
  await recordFx(tester.page);
  const openPanel = async page => {
    await page.click('[data-live-gift]');
    await page.waitForSelector('.gift-item', { timeout: 8000 });
  };
  await openPanel(tester.page);
  ok(await until(() => tester.page.$('[data-balance][data-test="1"]'), 8000), 'the gift panel switches to TEST coins');
  const panel = await tester.page.evaluate(() => {
    const sheet = document.querySelector('[data-send-gift]').closest('.sheet') || document.body;
    const vis = el => !!el && !el.classList.contains('hidden') && el.offsetParent !== null;
    const getCoins = [...sheet.querySelectorAll('button')].find(b => b.textContent.includes('Get coins'));
    return {
      balance: sheet.querySelector('[data-balance]').textContent.trim(),
      label: sheet.querySelector('.wallet-row .label').textContent.replace(/\s+/g, ' ').trim(),
      note: vis(sheet.querySelector('[data-test-note]')) ? sheet.querySelector('[data-test-note]').textContent : '',
      getCoins: vis(getCoins),
      items: sheet.querySelectorAll('.gift-item').length,
      unaffordable: sheet.querySelectorAll('.gift-item.unaffordable').length,
    };
  });
  ok(panel.balance === '∞' && panel.label === 'TEST coins TEST', `the panel shows unlimited TEST coins (${panel.label}: ${panel.balance})`);
  ok(/not real coins/.test(panel.note) && /receives no coins/.test(panel.note), 'the panel says TEST coins are not real and the creator receives no coins');
  ok(!panel.getCoins, 'no "Get coins" (no purchase needed)');
  ok(panel.items === GIFTS.length && panel.unaffordable === 0, `all ${GIFTS.length} gifts can be picked (none greyed out, though the real balance is 30)`);
  await tester.page.click('[data-gift="stay_legendary"]');
  ok((await tester.page.textContent('[data-send-gift]')) === 'Send STAY LEGENDARY · TEST', 'the send button reads "Send STAY LEGENDARY · TEST"');
  await wait(400);
  await shot(tester.page, '60-test-coins-panel');

  // ── Every gift, twice ──
  const rounds = 2;
  let sentOk = true;
  for (let r = 0; r < rounds; r++) {
    for (const g of GIFTS) {
      if (!(await tester.page.$('[data-send-gift]'))) await openPanel(tester.page);
      await until(() => tester.page.$('[data-balance][data-test="1"]'), 8000);
      await tester.page.click(`[data-gift="${g.id}"]`);
      await tester.page.click('[data-send-gift]');
      const closed = await until(async () => !(await tester.page.$('[data-send-gift]')), 10000);
      if (!closed) { sentOk = false; console.log('   not sent:', g.id, await tester.page.textContent('.error-text').catch(() => '')); await tester.page.keyboard.press('Escape'); }
      await wait(150);
    }
  }
  const total = GIFTS.length * rounds;
  ok(sentOk, `the tester sent all ${GIFTS.length} gifts ${rounds} times`);
  const myFx = await fxLog(tester.page);
  ok(myFx.length === total && myFx.every(f => f.text.includes('@tester_one') && f.text.includes('TEST')), `the tester sees the animation of each gift sent (${myFx.length})`);

  // ── The host sees each gift ──
  const lines = await until(async () => {
    const l = await host.page.$$eval('.chat-line.gift.test', els => els.map(e => e.innerText.replace(/\s+/g, ' ')));
    return l.length >= total ? l : null;
  }, 15000);
  ok(!!lines && lines.length === total, `the host sees a TEST chat line for each gift (${lines?.length})`);
  ok(!!lines && GIFTS.every(g => lines.some(t => t.includes('Tess Tester') && t.includes('@tester_one') && t.includes(`sent ${g.name}`) && t.includes('TEST'))),
    'each line shows the sender, their @username, the gift name and TEST');
  const hostFx = await until(async () => { const f = await fxLog(host.page); return f.length >= total ? f : null; }, 10000);
  ok(!!hostFx && hostFx.length === total && GIFTS.every(g => hostFx.some(f => f.gift === g.id && f.text.includes(`Tess Tester sent ${g.name}`) && f.text.includes('@tester_one') && f.text.includes('TEST'))),
    `gift animations play in the live with the sender's name, @username, the gift and TEST (${hostFx?.length})`);
  ok(await until(async () => (await host.page.textContent('[data-gift-count]')).trim() === String(total)), `the live's gift count shows ${total} for the host`);
  ok(await until(async () => (await tester.page.textContent('[data-gift-count]')).trim() === String(total)), '…and for viewers');
  await host.page.evaluate(() => { const c = document.querySelector('.room-chat'); c.scrollTop = c.scrollHeight; });
  await shot(host.page, '61-test-gifts-host-live');

  // ── Nothing real moved ──
  ok((await H.adminGet(`wallets/${tester.uid}`)).shadowCoins === 30, 'the tester\'s real wallet is still 30 coins');
  ok(await H.adminGet(`creatorEarnings/${host.uid}`) === null, 'the host has no earnings from TEST gifts');
  ok(((await H.adminGet(`users/${host.uid}`)).giftCoinsReceived || 0) === 0, 'the host\'s received coins stay 0');
  ok((await H.adminList('giftTransactions')).length === 0, 'no real gift transactions');
  ok((await H.adminList(`testGiftTransactions/${tester.uid}/gifts`)).length === total, `the TEST ledger has ${total} records`);

  // ── TEST coins switched off by the platform: the panel says so and charges nothing ──
  await H.adminSet('platformSettings/gifts', { testCoinsEnabled: false });
  await openPanel(tester.page);
  await until(() => tester.page.$('[data-balance][data-test="1"]'), 8000);
  await tester.page.click('[data-gift="wolf"]');
  await tester.page.click('[data-send-gift]');
  const offMsg = await until(async () => { const t = await tester.page.textContent('.sheet .error-text').catch(() => ''); return t || null; }, 8000);
  ok(/TEST coins aren't available/.test(offMsg || '') && /Nothing was sent or charged/.test(offMsg || ''), `switched off: "${offMsg}"`);
  ok((await H.adminGet(`wallets/${tester.uid}`)).shadowCoins === 30, '…and the real wallet is not touched');
  await H.adminDelete('platformSettings/gifts');
  await tester.page.keyboard.press('Escape');
  await until(async () => !(await tester.page.$('[data-send-gift]')), 5000);

  // ── A normal viewer's paid gift is unchanged ──
  await H.go(viewer.page, `/live/${host.uid}`);
  await viewer.page.waitForSelector('[data-live-gift]', { timeout: 15000 });
  await openPanel(viewer.page);
  const vbal = await until(async () => { const t = (await viewer.page.textContent('[data-balance]')).trim(); return t === '500' ? t : null; }, 8000);
  ok(vbal === '500', 'a normal viewer sees their real Shadow Coins (500)');
  ok(await viewer.page.evaluate(() => {
    const sheet = document.querySelector('[data-send-gift]').closest('.sheet') || document.body;
    const getCoins = [...sheet.querySelectorAll('button')].find(b => b.textContent.includes('Get coins'));
    return !!getCoins && !getCoins.classList.contains('hidden') && sheet.querySelector('[data-test-note]').classList.contains('hidden') && sheet.querySelector('.wallet-row .label').textContent === 'Shadow Coins';
  }), '…with "Get coins" and no TEST labels');
  await viewer.page.click('[data-gift="wolf"]');
  ok((await viewer.page.textContent('[data-send-gift]')) === 'Send Wolf · 100', 'their send button shows the coin price');
  await viewer.page.click('[data-send-gift]');
  ok(await until(async () => (await H.adminGet(`wallets/${viewer.uid}`)).shadowCoins === 400), 'the paid gift costs them 100 coins');
  ok(await until(async () => (await H.adminGet(`creatorEarnings/${host.uid}`))?.lifetimeCoins === 80), 'the host earns 80 coins from the paid gift');
  const paidLine = await until(() => host.page.evaluate(() => {
    const l = [...document.querySelectorAll('.chat-line.gift')].find(e => e.innerText.includes('Vic Viewer'));
    return l ? { text: l.innerText.replace(/\s+/g, ' '), test: l.classList.contains('test') || !!l.querySelector('.test-pill') } : null;
  }));
  ok(!!paidLine && paidLine.text.includes('@vicviewer') && paidLine.text.includes('sent Wolf') && paidLine.text.includes('100') && !paidLine.test, `the paid gift line shows its coins and no TEST tag (${paidLine?.text})`);
  ok(await until(async () => (await host.page.textContent('[data-gift-count]')).trim() === String(total + 1)), 'paid gifts count in the live too');
  ok((await H.adminGet(`wallets/${tester.uid}`)).shadowCoins === 30, 'the tester\'s wallet is still 30');

  // ── The tester's TEST history (Insights → Gifts) ──
  await H.go(tester.page, '/insights?tab=gifts');
  const rows = await until(async () => { const n = await tester.page.$$('[data-test-tx]'); return n.length >= total ? n : null; }, 12000);
  ok(!!rows && rows.length === total, `Insights lists the ${total} TEST gifts`);
  const hist = await tester.page.evaluate(() => ({
    section: document.querySelector('[data-test-gifts]').innerText.replace(/\s+/g, ' '),
    first: document.querySelector('[data-test-tx]').innerText.replace(/\s+/g, ' '),
    sentEmpty: document.body.innerText.includes('No gifts sent yet.'),
    wallet: document.querySelector('.wallet-row .coin').textContent.trim(),
  }));
  ok(/TEST gifts/.test(hist.section) && /unlimited TEST coins/.test(hist.section) && /not real coins/.test(hist.section) && /received no coins/.test(hist.section), 'the TEST history is labelled TEST and says these are not real coins');
  ok(hist.first.includes('TEST') && hist.first.includes('to Hana Host (@hostyhana)') && hist.first.includes(`Live ID ${host.uid}`) && /\d+ TEST/.test(hist.first) && hist.first.includes('TEST · sent'),
    `each TEST record shows the gift, recipient, value, live ID, date and status (${hist.first})`);
  ok(hist.sentEmpty, 'real "Sent" gifts stay empty: TEST gifts are not mixed with real records');
  ok(hist.wallet === '30', `the real wallet balance shown is still 30 (${hist.wallet})`);
  await tester.page.evaluate(() => document.querySelector('[data-test-gifts] .section').scrollIntoView({ block: 'center' }));
  await wait(300);
  await shot(tester.page, '62-test-gifts-insights');

  // ── The host's notifications ──
  await H.go(host.page, '/notifications'); // leaving the room screen ends the live
  const notes = await until(async () => {
    const n = await host.page.$$eval('[data-notif="gift"]', els => els.map(e => e.innerText.replace(/\s+/g, ' ')));
    return n.length >= total + 1 ? n : null;
  }, 12000);
  ok(!!notes && notes.filter(t => t.includes('TEST gift (no coins)') && t.includes('Tess Tester')).length === total, `the host got a notification for each TEST gift, marked "TEST gift (no coins)" (${notes?.length})`);
  ok(!!notes && notes.some(t => t.includes('Vic Viewer') && t.includes('(100 coins)') && !t.includes('TEST')), 'the paid gift notification still shows its coins');
  await shot(host.page, '63-test-gifts-notifications');

  // The one refused request is the gift sent while TEST coins were switched off.
  const bad = [host, tester, viewer].flatMap(x => x.bad);
  ok(bad.length === 1 && bad[0] === '403 /legends/gift', `the only failed request is the refused gift (${bad.join(', ')})`);
  const errs = [host, tester, viewer].flatMap(x => x.page.errors)
    .filter(e => !/LiveKit|livekit|ws:\/\/|WebSocket|ERR_CONNECTION_REFUSED|net::/.test(e))
    .filter(e => !(bad.length === 1 && /status of 403/.test(e)));
  ok(errs.length === 0, `no other page errors${errs.length ? `: ${errs.slice(0, 3).join(' | ')}` : ''}`);

  await browser.close();
  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

/**
 * e2e-revenue.cjs — creator revenue sharing in real browsers against the emulators: the split is
 * explained before going live, a viewer chooses the host's box or a guest's, a gift whose answer is
 * lost is paid once, the host's and the guest's dashboards follow in real time, and an administrator
 * sees the totals and refunds a gift.
 */
const H = require('./harness.cjs');
const path = require('path');
const OUT = path.join(__dirname, 'output');
const OWNER_UID = 'roEBXk6T5UYYo3P97Qy48Hg1LEC3';
let fails = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 12000, step = 250) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(step); } return null; }
const shot = async (p, name) => { await wait(400); await p.screenshot({ path: `${OUT}/${name}.png` }).catch(() => {}); };
const val = (p, id) => p.$eval(`[data-earn="${id}"]`, el => el.textContent).catch(() => null);
const vals = async (p, ids) => Object.fromEntries(await Promise.all(ids.map(async i => [i, await val(p, i)])));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

(async () => {
  require('fs').mkdirSync(OUT, { recursive: true });
  await H.resetEmulators();
  const browser = await H.launch(), phone = { width: 390, height: 844 };
  const [host, guest, viewer] = await Promise.all(['host', 'guest', 'viewer'].map(name => H.newUser(browser, { name, viewport: phone })));
  await H.register(host.page, { name: 'Hana Host', username: 'hanahost', email: 'hana@test.dev' });
  await H.register(guest.page, { name: 'Gus Guest', username: 'gusguest', email: 'gus@test.dev' });
  await H.register(viewer.page, { name: 'Vic Viewer', username: 'vicviewer', email: 'vic@test.dev' });
  for (const x of [host, guest, viewer]) x.uid = await H.uidOf(x.page);
  await H.adminSet(`wallets/${viewer.uid}`, { uid: viewer.uid, shadowCoins: 1000 });

  // Before earning: the split.
  await H.go(host.page, '/go-live');
  await host.page.waitForSelector('[data-split-info]');
  const row = await host.page.textContent('[data-split-info]');
  ok(/80% you \/ 20% LEGENDS/.test(row) && /80% guest \/ 20% you \/ 0% LEGENDS/.test(row), 'Go Live shows both splits before the live starts');
  await wait(700); await shot(host.page, 'revenue-golive');
  await host.page.click('[data-split-info]'); await host.page.waitForSelector('.sheet [data-split-card]');
  ok(/Gifting coming soon/.test(row) && !!(await host.page.$('.sheet [data-gifting-soon]')), 'Go Live and the split sheet say gifting is coming soon');
  await host.page.screenshot({ path: path.join(__dirname, 'output/gifting-soon-split.png') });
  await shot(host.page, 'revenue-split'); await host.page.click('.sheet-x'); await wait(400);
  await host.page.click('[data-start-live]');
  await host.page.waitForFunction(u => location.hash === `#/live/${u}`, host.uid, { timeout: 20000 });
  const seat = { [guest.uid]: { name: 'Gus Guest', avatar: '', slot: 1, joinedAt: Date.now(), forceMuted: false, forceCamOff: false } };

  // Alone, the panel has no choice to make.
  const V = viewer.page;
  const fxGone = () => until(async () => !(await V.$('.gift-fx')), 8000);
  await H.go(V, `/live/${host.uid}`); await V.waitForSelector('[data-live-gift]', { timeout: 15000 });
  await V.click('[data-live-gift]'); await V.waitForSelector('.gift-item');
  const panelText = () => V.evaluate(() => document.querySelector('[data-send-gift]').closest('.sheet').innerText);
  ok(!(await V.$('[data-gift-to]')) && /80% goes to Hana Host and 20% to LEGENDS/.test(await panelText()), 'solo live: the gift goes to the host, 80 / 20');
  await V.click('[data-gift="wolf"]'); await V.click('[data-send-gift]');
  const E = uid => H.adminGet(`creatorEarnings/${uid}`);
  ok(await until(async () => (await E(host.uid))?.availableCoins === 80), 'the host earns 80 of 100');
  await until(async () => !(await V.$('[data-send-gift]')));

  // A guest joins: the viewer picks the guest's box. The first answer gets lost on the way back.
  await H.adminPatch(`liveRooms/${host.uid}`, { seats: seat }); // the seat the host gives after accepting
  const ids = [];
  await V.route('**/legends/gift', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    ids.push(JSON.parse(route.request().postData()).clientTxId);
    if (ids.length > 1) return route.continue();
    await route.fetch(); await route.abort('connectionreset'); // paid on the server, but the phone never hears
  });
  await fxGone();
  await V.click('[data-live-gift]');
  ok(await until(() => V.$(`[data-gift-to="${guest.uid}"]`)), 'with a guest on stage the panel asks whose gift it is');
  await V.click(`[data-gift-to="${guest.uid}"]`); await V.click('[data-gift="wolf"]');
  const said = await panelText();
  ok(/80% goes to Gus Guest and 20% to the host\. LEGENDS takes nothing/.test(said) && /Gift Gus Guest/i.test(said), 'guest box: 80% guest, 20% host, LEGENDS nothing');
  await shot(V, 'revenue-gift-panel');
  await V.click('[data-send-gift]');
  ok(await until(async () => !(await V.$('[data-send-gift]'))), 'the app retries by itself and finishes');
  await V.unroute('**/legends/gift');
  const left = (await H.adminGet(`wallets/${viewer.uid}`)).shadowCoins;
  ok(ids.length === 2 && ids[0] === ids[1] && left === 800, `the retry used the same id: charged once (${left} left)`);
  ok((await E(guest.uid))?.availableCoins === 80 && (await E(host.uid)).availableCoins === 100, 'guest 80, host 80 + 20');

  // Dashboards.
  const G = guest.page;
  await H.go(G, '/insights?tab=earnings'); await G.waitForSelector('[data-earn="guestEarned"]', { timeout: 15000 });
  let d = await vals(G, ['guestGross', 'guestHostPaid', 'guestPlatform', 'guestEarned', 'personalGross', 'total']);
  ok(same(d, { guestGross: '100', guestHostPaid: '−20', guestPlatform: '0', guestEarned: '80', personalGross: '0', total: '80' }), `guest dashboard (${JSON.stringify(d)})`);
  // In real time: a gift arrives while the dashboard is open.
  await fxGone();
  await V.click('[data-live-gift]'); await V.waitForSelector(`[data-gift-to="${guest.uid}"]`); await V.click(`[data-gift-to="${guest.uid}"]`);
  await V.click('[data-gift="blue_flame"]'); await V.click('[data-send-gift]');
  ok(await until(async () => await val(G, 'guestEarned') === '120'), 'a new gift shows on the open dashboard by itself (120)');
  await shot(G, 'revenue-guest');
  // The host's dashboard on a second device; the live goes on.
  const second = await H.newUser(browser, { name: 'host2', viewport: phone }), hp = second.page;
  await H.login(hp, { email: 'hana@test.dev' }); await H.go(hp, '/insights?tab=earnings'); await hp.waitForSelector('[data-earn="hostTotal"]', { timeout: 15000 });
  d = await vals(hp, ['personalGross', 'personalPlatform', 'personalEarned', 'boxCommission', 'hostTotal']);
  ok(same(d, { personalGross: '100', personalPlatform: '−20', personalEarned: '80', boxCommission: '30', hostTotal: '110' }), `host dashboard: personal gifts and guest boxes apart (${JSON.stringify(d)})`);
  ok((await hp.$$('[data-earn-line="commission"]')).length === 2 && (await hp.$$('[data-earn-line="personal"]')).length === 1, 'the history tells personal gifts from hosting shares');
  await shot(hp, 'revenue-host');
  await hp.click('[data-earn-live]'); ok(await until(() => hp.$(`[data-earn-guest-row="${guest.uid}"]`)), 'a live opens with each guest\'s own numbers');
  await shot(hp, 'revenue-live');

  // The administrator.
  const own = await H.newUser(browser, { name: 'owner', viewport: { width: 1280, height: 860 } }), O = own.page;
  await H.registerWithUid(O, OWNER_UID, { name: 'Owen Owner', username: 'owenowner', email: 'owen@test.dev' });
  await H.go(O, '/admin/revenue'); await O.waitForSelector('[data-admin-enter]', { timeout: 20000 }); await O.click('[data-admin-enter]');
  await O.waitForSelector('[data-stat="platform"]', { timeout: 20000 });
  const stat = id => O.textContent(`[data-stat="${id}"] .adm-stat-value`);
  const seen = [await stat('host-gross'), await stat('platform'), await stat('guest-gross'), await stat('host-commission'), await stat('guest-platform')];
  ok(same(seen, ['100', '20', '150', '30', '0']) && !!(await O.$('[data-balanced="true"]')), `admin totals: host 100, LEGENDS 20, guest 150, host commission 30, LEGENDS from guests 0, balanced (${seen})`);
  ok(await until(() => O.$('.adm-table tbody tr')), 'admin: the live is listed'); await shot(O, 'revenue-admin');
  await O.click('.adm-table tbody tr td:nth-child(2)'); ok(await until(() => O.$(`[data-panel="revenue-guests"] [data-row="${guest.uid}"]`)), 'admin: live breakdown by guest');
  const tx = (await H.adminList('giftTransactions')).find(t => t.box === 'guest' && t.coinAmount === 100);
  await O.click(`[data-action="reverse-${tx.id}"]`); await O.waitForSelector('#adm-f-reason'); await shot(O, 'revenue-reverse');
  await O.fill('#adm-f-reason', 'Sent to the wrong person'); await O.fill('#adm-f-confirm', 'REVERSE'); await O.click('[data-submit]');
  ok(await until(async () => await val(G, 'guestEarned') === '40'), 'a refund reaches the guest\'s open dashboard (120 → 40)');
  ok((await H.adminGet(`wallets/${viewer.uid}`)).shadowCoins === 850 && !!(await G.$('[data-earn-line="reversal"]')) && !!(await G.$('[data-earn-reversed]')), 'the viewer has the 100 coins back; the guest sees the reversal in the history');
  for (const [w, x] of Object.entries({ host, guest, viewer, own })) {
    const e = (x.errors || []).filter(m => !/ERR_CONNECTION_RESET|Failed to load resource|livekit/i.test(String(m)));
    ok(!e.length, `no errors for ${w} ${e.slice(0, 2).join(' | ')}`);
  }
  await browser.close();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

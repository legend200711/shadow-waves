/**
 * e2e-update-recovery.cjs — a new version is deployed while a LEGENDS tab is open.
 * The tab already holds the old modules; a screen it opens later comes from the new version
 * and may import something the old modules don't have. The router must recover (reload once)
 * instead of leaving the previous screen frozen, e.g. "Starting…" after Go Live.
 */
const H = require('./harness.cjs');
let fails = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 15000) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(250); } return null; }
// What a screen from a newer deploy looks like to a tab still holding older modules.
const NEWER_SCREEN = "import { addedInANewerVersion } from '../services/notifications.js';\nexport function render() { addedInANewerVersion(); }\n";

(async () => {
  await H.resetEmulators();
  const browser = await H.launch();
  const host = await H.newUser(browser, { name: 'host' });
  await H.register(host.page, { name: 'Nova Prime', username: 'novaprime', email: 'nova@test.dev' });
  const uid = await H.uidOf(host.page);

  // 1. The live screen is "deployed" after the tab opened: the first copy doesn't fit the tab.
  let served = 0;
  await host.page.route('**/legends/js/views/live-room.js*', route => (++served === 1
    ? route.fulfill({ status: 200, contentType: 'application/javascript', body: NEWER_SCREEN })
    : route.continue()));
  await H.go(host.page, '/go-live');
  await host.page.fill('#liveTitle', 'Update test');
  await host.page.click('[data-start-live]');
  ok(await until(() => host.page.$('.room [data-end-live]'), 25000), 'Go Live after an update: the live opens (the app reloads once instead of freezing on "Starting…")');
  ok(served >= 2, `the live screen was loaded again after the reload (${served} loads)`);
  ok(await host.page.evaluate(() => !!sessionStorage.getItem('legends.updateReloadAt')), 'the reload is recorded, so it can only happen once a minute');
  ok((await H.adminGet(`liveRooms/${uid}`))?.status === 'live', 'the room is live');
  await host.page.unroute('**/legends/js/views/live-room.js*');
  await host.page.click('[data-end-live]');
  await host.page.click('[data-confirm]');
  await host.page.waitForFunction(() => location.hash.startsWith('#/legend'), null, { timeout: 10000 });
  // Lives are recorded by default now: answer the "save your replay" sheet that opens after ending.
  if (await until(() => host.page.$('[data-replay-save]'), 8000)) {
    await host.page.click('[data-replay-save]');
    await until(async () => !(await host.page.$('.scrim.open')), 8000);
  }

  // 2. If a screen still can't load right after that reload, say so instead of reloading again.
  await host.page.route('**/legends/js/views/insights.js*', route => route.fulfill({ status: 200, contentType: 'application/javascript', body: NEWER_SCREEN }));
  await H.go(host.page, '/insights');
  const box = await until(() => host.page.$('[data-route-error]'), 10000);
  ok(!!box, 'a screen that keeps failing shows a message instead of a frozen page');
  ok(box && (await box.textContent()).includes('Reload'), 'the message offers a Reload button');
  await host.page.unroute('**/legends/js/views/insights.js*');
  await host.page.click('[data-route-error] button');
  ok(await until(() => host.page.evaluate(() => document.querySelector('.tabs')?.textContent.includes('Daily Flame'))), 'Reload opens the screen once it loads again');

  // 3. Other screens keep working without reloads.
  await H.go(host.page, '/home');
  await H.go(host.page, '/notifications');
  ok(await until(() => host.page.evaluate(() => location.hash === '#/notifications' && !document.querySelector('[data-route-error]'))), 'normal navigation is unaffected');

  const errs = host.page.errors.filter(e => !/favicon|ERR_|net::|Failed to load resource|WebSocket|webrtc|ICE|addedInANewerVersion|view failed to load/i.test(e));
  ok(errs.length === 0, `no other page errors (${errs.slice(0, 3).join(' | ')})`);
  await browser.close();
  console.log(`\n${fails ? 'FAILED' : 'ALL PASSED'} (${fails} failures)`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

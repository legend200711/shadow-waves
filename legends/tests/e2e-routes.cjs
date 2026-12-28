/**
 * e2e-routes.cjs — every remaining screen renders without errors, plus settings,
 * privacy, DM policy, blocking, connections, insights, password reset and logout/login.
 */
const H = require('./harness.cjs');
const path = require('path');
const OUT = path.join(__dirname, 'output');
let fails = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 8000, step = 250) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(step); } return null; }
const text = p => p.evaluate(() => document.querySelector('#view').innerText);

(async () => {
  await H.resetEmulators();
  const browser = await H.launch();
  const A = await H.newUser(browser, { name: 'ash' });
  const B = await H.newUser(browser, { name: 'bex' });
  await H.register(A.page, { name: 'Ash Nova', username: 'ashnova', email: 'ash@test.dev' });
  await H.register(B.page, { name: 'Bex Vale', username: 'bexvale', email: 'bex@test.dev' });
  const aUid = await H.uidOf(A.page), bUid = await H.uidOf(B.page);

  // Connections: B follows A, A follows back → bonded Legends
  await H.go(B.page, `/legend/${aUid}`); await B.page.click('[data-follow]');
  await until(() => H.adminGet(`follows/${bUid}_${aUid}`));
  await H.go(A.page, `/legend/${bUid}`); await A.page.click('[data-follow]');
  await until(() => H.adminGet(`follows/${aUid}_${bUid}`));
  await H.go(A.page, `/legend/${aUid}/legends`);
  for (const t of ['followers', 'following', 'bonded']) {
    const tab = await A.page.$(`[data-tab="${t}"]`);
    if (tab) { await tab.click(); await wait(700); }
    ok((await text(A.page)).includes('Bex Vale'), `connections tab "${t}" lists Bex`);
  }
  await A.page.screenshot({ path: `${OUT}/30-connections.png` });

  // Insights
  await H.go(A.page, '/insights');
  ok(await until(async () => /flame/i.test(await text(A.page))), 'insights renders');
  await A.page.screenshot({ path: `${OUT}/31-insights.png` });
  await H.go(A.page, '/insights?tab=gifts'); await wait(800);
  ok(!(await text(A.page)).includes('Something went wrong'), 'insights gifts tab renders');

  // Settings: DM policy "nobody" refuses B's messages (rules), private account
  await H.go(A.page, '/settings');
  await A.page.waitForSelector('select');
  ok((await text(A.page)).includes('ash@test.dev'), 'settings shows own email');
  ok(!(await text(A.page)).includes('activity status'), 'no unimplemented settings rows');
  await A.page.selectOption('select', 'nobody');
  ok(await until(async () => (await H.adminGet(`users/${aUid}`)).dmPolicy === 'nobody'), 'dmPolicy saved');
  await A.page.screenshot({ path: `${OUT}/32-settings.png` });
  const blockedDm = await B.page.evaluate(async uid => {
    const M = await import('/legends/js/services/messages.js');
    try { const id = await M.ensureConversation(uid); await M.sendMessage(id, uid, { text: 'hi' }); return 'SENT'; } catch (e) { return e.code || e.message; }
  }, aUid);
  ok(blockedDm !== 'SENT', `DM refused when recipient allows nobody (${blockedDm})`);
  await A.page.selectOption('select', 'everyone');
  await until(async () => (await H.adminGet(`users/${aUid}`)).dmPolicy === 'everyone');

  // Private account: posts default to followers
  await A.page.locator('[aria-label="Private account"]').locator('xpath=..').click();
  ok(await until(async () => (await H.adminGet(`users/${aUid}`)).isPrivate === true), 'private toggle saved');
  await H.go(A.page, '/create/text');
  await A.page.fill('#postCaption', 'Only for my Legends');
  await A.page.click('[data-publish]');
  const priv = await until(async () => (await H.adminList('videos')).find(p => p.caption === 'Only for my Legends'));
  ok(priv && priv.visibility === 'followers', 'private account posts default to followers');

  // Block / unblock from a Legend File
  await H.go(A.page, `/legend/${bUid}`);
  await A.page.click('[data-profile-more]');
  await A.page.click('.action-item >> text=/^Block/');
  const conf = await until(() => A.page.$('[data-confirm]'), 3000);
  if (conf) await conf.click();
  ok(await until(() => H.adminGet(`waveBlocks/${aUid}_${bUid}`)), 'block saved');
  ok(await until(async () => !(await H.adminGet(`follows/${bUid}_${aUid}`))), 'blocking removes their follow');
  // follow() does nothing while B's app still lists the follow that the block just removed.
  await until(() => B.page.evaluate(async uid => !(await import('/legends/js/core/store.js')).store.get().following.has(uid), aUid));
  const bFollow = await B.page.evaluate(async uid => { try { await (await import('/legends/js/services/social.js')).follow(uid); return 'FOLLOWED'; } catch (e) { return e.code || e.message; } }, aUid);
  ok(bFollow !== 'FOLLOWED' && !(await H.adminGet(`follows/${bUid}_${aUid}`)), `blocked user cannot re-follow (${bFollow})`);
  await H.go(A.page, '/settings');
  await A.page.click('.set-row >> text=Blocked Legends');
  await A.page.waitForSelector('.sheet .list-item');
  await A.page.click('.sheet .list-item button');
  ok(await until(async () => !(await H.adminGet(`waveBlocks/${aUid}_${bUid}`))), 'unblock from settings');
  await A.page.keyboard.press('Escape');

  // Search by tag
  await H.go(A.page, '/search?q=%23legends'); await wait(1200);
  await A.page.screenshot({ path: `${OUT}/33-search-tag.png` });
  ok(!(await text(A.page)).includes('Something went wrong'), 'tag search renders');

  // Live feed (empty) + notification filters
  await H.go(A.page, '/live-feed'); await wait(800);
  ok(/live/i.test(await text(A.page)), 'live feed renders');
  await A.page.screenshot({ path: `${OUT}/34-live-feed-empty.png` });
  await H.go(A.page, '/notifications'); await A.page.waitForSelector('[data-filter]');
  for (const f of ['legends', 'all']) { await A.page.click(`[data-filter="${f}"]`); await wait(200); }
  ok((await A.page.$$('[data-notif]')).length >= 1, 'notification filters');

  // Logout → reset screen → wrong password → login
  await H.go(A.page, '/settings');
  await A.page.click('.set-row >> text=Sign out');
  await A.page.click('[data-confirm]');
  ok(await until(() => A.page.evaluate(() => location.hash.startsWith('#/auth'))), 'logout returns to auth');
  await A.page.screenshot({ path: `${OUT}/35-auth.png` });
  await H.go(A.page, '/auth/reset'); await wait(500);
  ok(/reset/i.test(await A.page.evaluate(() => document.body.innerText)), 'reset screen renders');
  await A.page.goto(H.appUrl('/auth/login'));
  await A.page.fill('#loginEmail', 'ash@test.dev'); await A.page.fill('#loginPassword', 'wrong-pass1');
  await A.page.click('button[type=submit]');
  ok(await until(() => A.page.evaluate(() => /incorrect/i.test(document.body.innerText))), 'wrong password message');
  await H.login(A.page, { email: 'ash@test.dev' });
  ok(await A.page.evaluate(() => location.hash.startsWith('#/home')), 'login works');
  // Guarded route while signed out
  const C = await H.newUser(browser, { name: 'anon' });
  await C.page.goto(H.appUrl('/messages'));
  ok(await until(() => C.page.evaluate(() => location.hash.startsWith('#/auth'))), 'signed-out user redirected to auth');

  const errs = [A, B, C].flatMap(u => u.page.errors).filter(e => !/favicon|Failed to load resource/.test(e));
  ok(errs.length === 0, `no page errors (${errs.length})`);
  if (errs.length) console.log([...new Set(errs)].slice(0, 12).join('\n---\n'));
  await browser.close();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

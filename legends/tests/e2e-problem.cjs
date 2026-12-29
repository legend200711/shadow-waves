/**
 * e2e-problem.cjs — "Report a problem" (ui/problem-sheet.js): Settings and a live's More menu, what is sent, and the
 * Control Center: it is listed, opened, marked fixed, and the person is told.
 *
 *   node legends/tests/e2e-problem.cjs   (emulators + static server + worker-dev running)
 */
const { kit, H, wait, until } = require('./live-mods-kit.cjs');
const fs = require('fs'), path = require('path');
(async () => {
  const K = await kit(), { ok, section } = K;
  const ana = await K.mk('Ana Tester', 'anatester', { width: 360, height: 640 });
  const reports = async () => (await H.adminList('reports')).map(r => r.data || r).filter(r => r.type === 'problem');
  const info = u => u.page.innerText('[data-problem-info]'), version = fs.readFileSync(path.join(__dirname, '../../snw-config.js'), 'utf8').match(/VERSION = '([^']+)'/)[1];
  const chip = (u, t) => u.page.locator('.sheet .chip', { hasText: t }).click();

  section('1. from Settings');
  await H.go(ana.page, '/settings'); await ana.page.click('[data-report-problem] .set-row'); await ana.page.waitForSelector('[data-problem-send]');
  ok(await ana.page.isDisabled('[data-problem-send]'), 'nothing to send yet');
  await ana.page.fill('#problemText', '    '); await chip(ana, 'Sound'); ok(await ana.page.isDisabled('[data-problem-send]'), 'nor with blanks');
  await ana.page.fill('#problemText', 'No sound when I <b>join</b> a live');
  ok(await until(async () => (await info(ana)).includes(version)) && /Chrome \d+/.test(await info(ana)) && /Settings/.test(await info(ana)), `it shows what goes with it (${await info(ana)})`);
  ok(await ana.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'it fits a small phone'); await wait(400); await K.shot(ana, 'problem-sheet');
  await ana.ctx.setOffline(true); await ana.page.click('[data-problem-send]'); ok(await until(async () => /offline/.test(await ana.page.innerText('.sheet .error-text'))), 'offline: it says so, and the words stay');
  await ana.ctx.setOffline(false); await until(() => ana.page.evaluate(() => navigator.onLine));
  await ana.page.evaluate(() => { const b = document.querySelector('[data-problem-send]'); b.click(); b.click(); });
  ok(await until(async () => (await reports()).length === 1, 10000), 'sent'); await wait(1200);
  const r = (await reports())[0];
  ok((await reports()).length === 1 && r.reporterUid === ana.uid && r.reason === 'Sound' && r.status === 'open' && !r.targetUid, 'once, however often it is tapped, against nobody');
  ok(r.about.version === version && /Chrome/.test(r.about.phone) && r.about.app === 'Website' && r.about.where === 'Settings' && Object.keys(r.about).length === 5, `with the phone and the version (${JSON.stringify(r.about)})`);
  ok(!(await ana.page.$('[data-problem-send]')), 'the form closes');

  section('2. from a live');
  await K.startLive(ana, 'Test live'); await ana.page.click('button[aria-label="More"]');
  await ana.page.locator('.action-item', { hasText: 'Report a problem' }).click(); await ana.page.waitForSelector('[data-problem-send]');
  await chip(ana, 'Going live'); await ana.page.fill('#problemText', 'My camera was black'); await ana.page.click('[data-problem-send]');
  ok(await until(async () => (await reports()).some(x => x.about.where === 'Hosting a live'), 10000), 'the host reports one; where it was is known');
  ok(await K.inLive?.(ana) !== false && (await K.roomDoc(ana)).status === 'live', 'and the live goes on');
  await ana.page.click('[data-end-live]'); await K.yes(ana); await wait(1500); await K.closeSheets(ana);

  section('3. the Control Center');
  const own = await H.newUser(K.browser, { name: 'owner', viewport: { width: 390, height: 844 } });
  await H.registerWithUid(own.page, 'roEBXk6T5UYYo3P97Qy48Hg1LEC3', { name: 'Olga Owner', username: 'olgaowner', email: 'olga@test.dev' });
  await H.go(own.page, '/admin/moderation?type=problem'); await own.page.getByText('Enter the Control Center').click();
  const row = await until(() => own.page.$('[data-row]:has-text("Sound"), tr:has-text("Sound")'), 20000); ok(row, 'both are listed under "App problem"');
  await row.click(); ok(await until(async () => /Their phone/i.test(await own.page.innerText('body')), 8000), 'one opens'); await wait(500);
  const t = await own.page.innerText('body');
  ok(t.includes('No sound when I <b>join</b> a live') && t.includes(version) && /Ana Tester/.test(t) && !/Reported content|Warn\b/.test(t), 'the words as they were typed, who, the phone, the version; no moderation tools');
  await own.page.screenshot({ path: `${__dirname}/output/problem-admin.png`, fullPage: true });
  await own.page.getByText('Mark fixed').click(); await own.page.waitForSelector('.sheet textarea'); await own.page.locator('.sheet button', { hasText: 'Resolve' }).last().click();
  ok(await until(async () => (await reports()).some(x => x.reason === 'Sound' && x.status === 'resolved'), 10000), 'marked fixed');
  const told = await until(async () => (await H.adminList(`notifications/${ana.uid}/items`)).map(x => x.data || x).find(x => /problem you reported/.test(x.title || ''))); ok(told && /fixed/.test(told.text), `and the person is told ("${told?.text}")`);
  await K.finish('Report a problem');
})().catch(e => { console.error('CRASH', e); process.exit(1); });

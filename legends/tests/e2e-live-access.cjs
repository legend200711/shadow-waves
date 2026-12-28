/**
 * e2e-live-access.cjs — who may go live, on the screens: the owner sets it up in the Admin Control Center on a phone,
 * and Legends see on Go Live what it takes, before and after it begins. (The server and the rules: api-live-access.cjs.)
 */
const H = require('./harness.cjs');
const path = require('path');
const OUT = path.join(__dirname, 'output'), OWNER_UID = 'roEBXk6T5UYYo3P97Qy48Hg1LEC3';
let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (c) passes++; else fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 10000) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(200); } return null; }

(async () => {
  await H.resetEmulators();
  const browser = await H.launch(), viewport = { width: 390, height: 844 };
  const [owner, tom, rae] = await Promise.all(['owner', 'tom', 'rae'].map(name => H.newUser(browser, { name, viewport })));
  await H.registerWithUid(owner.page, OWNER_UID, { name: 'Olive Owner', username: 'olive', email: 'olive@access.dev' });
  await H.register(tom.page, { name: 'Tom First', username: 'tom', email: 'tom@access.dev' });
  await H.register(rae.page, { name: 'Rae Later', username: 'rae', email: 'rae@access.dev' });
  for (const x of [tom, rae]) x.uid = await H.uidOf(x.page);
  const p = owner.page, cfg = () => H.adminGet('siteSettings/liveAccess');
  const open = async () => {
    await H.go(p, '/admin/settings'); await p.waitForSelector('[data-admin-enter], [data-tab="access"]', { timeout: 20000 });
    if (await p.$('[data-admin-enter]')) { await p.click('[data-admin-enter]'); await p.waitForSelector('[data-tab="access"]', { timeout: 20000 }); }
    await p.click('[data-tab="access"]'); await p.waitForSelector('[data-access="followers"]', { timeout: 15000 });
  };
  const sure = async word => { await p.waitForSelector('.scrim.open #adm-f-confirm'); await p.fill('.scrim.open #adm-f-confirm', word); await p.click('.scrim.open [data-submit]'); return until(async () => !(await p.$('.scrim.open')), 15000); };
  const flip = on => p.$eval('[data-access="enabled"]', (e, on) => { e.checked = on; }, on);
  const day = n => { const d = new Date(Date.now() + n * 86400e3), z = x => String(x).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`; };
  const row = x => p.$(`tr[data-row="early-${x.uid}"]`);
  const line = x => x.page.textContent('[data-live-access]'), goLive = async x => { await H.go(x.page, '/home'); await H.go(x.page, '/go-live'); await x.page.waitForSelector('[data-start-live]'); await wait(1500); };

  await open();
  ok(/everyone can go live/.test(await p.textContent('[data-access-state]')) && !(await p.$eval('[data-access="enabled"]', e => e.checked)) && await p.inputValue('[data-access="followers"]') === '50' && await p.inputValue('[data-access="early"]') === '200', 'off to begin with, 50 followers and 200 members filled in');
  ok(!(await p.$('[data-access-rules]')), 'the rules are there, so no note about them');
  ok(await row(tom) && await row(rae), 'the members it would be are shown');
  await p.screenshot({ path: `${OUT}/live-access.png`, fullPage: true });
  ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'it fits a phone');
  await goLive(rae); ok(!(await line(rae)), 'off: nothing on the Go Live screen');
  await p.click(`[data-action="access-skip-${rae.uid}"]`); ok(await until(async () => !(await row(rae)) && await p.$(`tr[data-row="removed-${rae.uid}"]`)), 'one is taken off the list');

  await flip(true); await p.fill('[data-access="followers"]', '25'); await p.fill('[data-access="startAt"]', day(10)); await p.click('[data-action="save-access"]');
  ok(await sure('SAVE') && (await cfg()).enabled === true && (await cfg()).followers === 25, 'the owner switches it on, from a later day');
  ok(await until(async () => /Starts/.test(await p.textContent('[data-access-state]'))), 'and sees when it starts');
  ok(await until(async () => /Starting .*you'll need 25 followers to go live\. You have 0/.test(await line(rae))), `Go Live says what is coming (${await line(rae)})`);
  await goLive(tom); ok(await until(async () => /early member/.test(await line(tom))), 'an early member reads that they keep it');
  await rae.page.screenshot({ path: `${OUT}/live-access-soon.png` });

  await open(); await p.fill('[data-access="startAt"]', day(0)); await p.click('[data-action="save-access"]'); await sure('SAVE');
  ok(await until(async () => /You need 25 followers to go live\. You have 0, so 25 to go/.test(await line(rae))), 'begun: how many are missing');
  await rae.page.click('[data-start-live]');
  ok(await until(async () => (await rae.page.$$eval('.toast', t => t.map(x => x.textContent).join(' '))).includes('You need 25 followers'), 8000) && !(await H.adminGet(`liveRooms/${rae.uid}`)), 'Go Live is refused, and says why');
  await H.adminPatch(`users/${rae.uid}`, { followerCount: 25 }); ok(await until(async () => !(await line(rae))), '25 followers: the line goes');
  await H.adminPatch(`users/${rae.uid}`, { followerCount: 0 }); await until(() => line(rae));
  await p.fill('[data-access="name"]', '@rae'); await p.click('[data-action="access-allow"]');
  ok(await until(async () => /always have live access/.test(await line(rae))), 'the owner always allows them: they see it at once');
  await rae.page.click('[data-start-live]'); ok(await until(async () => (await H.adminGet(`liveRooms/${rae.uid}`))?.status === 'live', 20000), 'and go live');
  await tom.page.click('[data-start-live]'); ok(await until(async () => (await H.adminGet(`liveRooms/${tom.uid}`))?.status === 'live', 20000), 'so does the early member');
  await open(); await flip(false); await p.click('[data-action="save-access"]'); ok(await sure('SAVE') && (await cfg()).enabled === false, 'and the owner switches it off');
  console.log(`\nLive access screens: ${passes} passed, ${fails} failed`); await browser.close(); process.exit(fails ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(1); });

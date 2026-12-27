/**
 * e2e-phone-health.cjs — a phone that can't keep up in a live is told, its host is told, and an admin sees it
 * (services/phone-health.js, views/admin/phones.js, Worker live/health).
 */
const { kit, H, wait, until } = require('./live-mods-kit.cjs');
const OWNER_UID = 'roEBXk6T5UYYo3P97Qy48Hg1LEC3'; // admin-api.js OWNER_UID
const NS = 'ns=shadow-nexus-wave-default-rtdb', OUT = `${__dirname}/output`;

(async () => {
  const K = await kit(), { ok, section } = K;
  const boss = await H.newUser(K.browser, { name: 'Boss', viewport: { width: 412, height: 915 } });
  await H.registerWithUid(boss.page, OWNER_UID, { name: 'Boss', username: 'nthntjrn', email: 'boss@test.dev' });
  const [ana, gia, vic] = await Promise.all([['Ana Host', 'anahost'], ['Gia Guest', 'giaguest'], ['Vic View', 'vicview']].map(a => K.mk(...a)));
  await gia.ctx.addInitScript(() => {
    Navigator.prototype.getBattery = async () => ({ charging: true });
    const real = RTCPeerConnection.prototype.getStats;
    RTCPeerConnection.prototype.getStats = async function (...a) { const r = await real.apply(this, a); return window.__slow ? new Map([...r, ['o', { id: 'o', type: 'outbound-rtp', kind: 'video', qualityLimitationReason: 'cpu' }]]) : r; };
  });
  await vic.ctx.addInitScript(() => { delete Navigator.prototype.getBattery; }); // like an iPhone
  await Promise.all([gia, vic].map(async x => { await H.go(x.page, '/home'); await x.page.reload(); await wait(800); }));
  const all = () => fetch(`http://127.0.0.1:9000/liveHealth/${ana.uid}.json?${NS}`, { headers: { Authorization: 'Bearer owner' } }).then(r => r.json()).then(v => v || {});

  section('1. everybody reports');
  await K.startLive(ana, 'Health'); await K.join(ana, gia, vic);
  await H.adminPatch(`liveRooms/${ana.uid}`, { seats: { [gia.uid]: { name: gia.name, avatar: '', slot: 1, joinedAt: Date.now(), forceMuted: false, forceCamOff: false } } });
  const e = await until(async () => { const v = await all(); return v[gia.uid]?.role === 'guest' && v[gia.uid].out >= 1 && v[vic.uid]?.cams === 2 && v[ana.uid]?.role === 'host' && v; }, 60000);
  ok(!!e, `host, guest and viewer (${JSON.stringify(await all())})`);
  ok(e?.[gia.uid].chg === true && e[gia.uid].s === 'ok' && !('chg' in e[vic.uid]), 'charging where the phone says so, and left out where it doesn\'t');

  section('2. the admin\'s page');
  await H.go(boss.page, '/admin/phones'); await boss.page.click('[data-admin-enter]', { timeout: 20000 });
  const row = u => boss.page.evaluate(u => document.querySelector(`tr[data-row="${u}"]`)?.innerText.replace(/\s+/g, ' ') || '', u);
  ok(await until(async () => /Fine/.test(await row(gia.uid)) && /Guest/.test(await row(gia.uid)) && /Watching/.test(await row(vic.uid)) && /Not shared/.test(await row(vic.uid)), 20000), `shows who, the role, the state and charging (${await row(gia.uid)})`);
  ok(await boss.page.evaluate(() => /share their temperature/.test(document.querySelector('[data-panel="phones"]').textContent)), 'and says that it isn\'t the temperature');

  section('3. the guest\'s phone falls behind');
  await gia.page.evaluate(() => { window.__slow = true; });
  ok(await until(async () => (await all())[gia.uid]?.s === 'busy', 20000), 'first: working hard');
  ok(!(await K.toasts(gia)).some(t => /working hard/.test(t)), 'nobody is bothered with a short moment');
  ok(await K.told(gia, 'Your phone is working hard. Unplug it, or take a break from the stage.', 40000), 'half a minute: the guest is told, and to unplug');
  ok((await until(async () => { const g = (await all())[gia.uid]; return g?.s === 'bad' && g.light && g; }, 10000)), 'struggling, with lighter video on');
  await gia.page.screenshot({ path: `${OUT}/health-guest.png` });
  ok(await K.told(ana, 'Gia Guest\'s phone is working hard.', 10000), 'the host is told who');
  await wait(500); ok(!(await K.toasts(vic)).some(t => /working hard/.test(t)), 'the viewers aren\'t');
  await boss.page.click('[data-panel="phones"] .adm-actions button');
  ok(await until(async () => /Struggling/.test(await row(gia.uid)) && await boss.page.evaluate(u => document.querySelector('tr[data-row]')?.dataset.row === u, gia.uid), 15000), 'the admin sees it, at the top');
  await boss.page.screenshot({ path: `${OUT}/health-admin.png`, fullPage: true });
  ok(await boss.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scrolling on a phone');

  section('4. a break');
  const left = await gia.page.evaluate(() => { const b = [...document.querySelectorAll('.toast-action')].find(b => b.textContent === 'Leave stage'); b?.click(); return !!b; });
  ok(left && await until(async () => !(await K.roomDoc(ana)).seats?.[gia.uid], 10000), 'one tap on the message leaves the stage');
  ok(await until(async () => (await all())[gia.uid]?.role === 'viewer', 20000), 'and the report says watching');
  await H.go(gia.page, '/home');
  ok(await until(async () => !(await all())[gia.uid], 10000), 'leaving the live removes the report');
  await vic.page.close();
  ok(await until(async () => !(await all())[vic.uid], 15000), 'so does closing the app');
  K.people.splice(K.people.indexOf(vic), 1);
  await K.finish('Phone health');
})().catch(e => { console.error('CRASH', e); process.exit(1); });

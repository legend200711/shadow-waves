/**
 * e2e-cloud-data.cjs — the month's Cloudflare data and its limit (worker/cloud-usage.js, views/admin/data.js):
 * the timer counts what a real live sends, the owner sees it and sets two limits. The running live
 * goes on as it was; the next one is in saver mode after the first limit and phone to phone after the second, and
 * raising them brings Cloudflare back.
 */
const { kit, H, wait, until } = require('./live-mods-kit.cjs');
const { fakeRealtime, keys } = require('./fake-realtime.cjs');
const WORKER = process.env.WORKER_URL || 'http://127.0.0.1:8787', OUT = `${__dirname}/output`;
const OWNER_UID = 'roEBXk6T5UYYo3P97Qy48Hg1LEC3'; // admin-api.js OWNER_UID

(async () => {
  const K = await kit(), { ok, section } = K;
  await fakeRealtime(K.browser, `${H.APP_URL}offline.html`);
  const boss = await H.newUser(K.browser, { name: 'Boss', viewport: { width: 412, height: 915 } });
  await H.registerWithUid(boss.page, OWNER_UID, { name: 'Boss', username: 'nthntjrn', email: 'boss@test.dev' });
  const [ana, vic] = await Promise.all([['Ana Live', 'analive'], ['Vic View', 'vicview']].map(a => K.mk(...a)));
  const month = new Date().toISOString().slice(0, 7), doc = () => H.adminGet(`cloudUsage/${month}`), cfg = () => H.adminGet('siteSettings/liveVideo');
  const timer = () => fetch(`${WORKER}/__test/timer`, { method: 'POST' }).then(r => r.json());
  const way = () => vic.page.evaluate(u => { const c = (window.__legendsStages || []).filter(x => x.active).at(-1)?.conns.get(u); return c ? `${c.cloud ? 'cloud' : 'phone'}:${c.pc.connectionState}` : null; }, ana.uid);
  const sees = how => until(async () => (await way()) === `${how}:connected` && (await K.playing(vic)).includes(ana.uid), 25000);
  const end = async () => { await ana.page.click('[data-end-live]'); await K.yes(ana); await ana.page.waitForFunction(u => location.hash === `#/legend/${u}`, ana.uid, { timeout: 15000 }); await H.go(vic.page, '/home'); };
  const stat = id => boss.page.evaluate(i => document.querySelector(`[data-stat="${i}"]`)?.innerText.replace(/\s+/g, ' ') || '', id);
  const refresh = () => boss.page.click('[data-panel="data"] [data-action="refresh"]');
  const setLimit = async (n, stop = 0) => {
    await boss.page.click('[data-panel="data"] button[data-action="data-limit"]');
    await boss.page.fill('.sheet-admin [name="limitGB"]', String(n)); await boss.page.fill('.sheet-admin [name="stopGB"]', String(stop)); await boss.page.fill('#adm-f-confirm', 'SAVE');
    await boss.page.click('.sheet-admin [data-submit]'); await boss.page.waitForSelector('#adm-f-confirm', { state: 'detached', timeout: 10000 });
  };

  section('1. counting');
  await timer(); ok(!(await doc()), 'without the Cloudflare keys nothing is counted');
  await keys(WORKER, true); await H.adminSet('siteSettings/liveVideo', { mode: 'on', hosts: [], names: [] });
  await Promise.all([ana, vic].map(async x => { await x.page.reload(); await wait(600); }));
  await K.startLive(ana, 'First'); await K.join(ana, vic);
  ok(await sees('cloud'), 'a live through Cloudflare, one viewer');
  const asked = (await timer()).requests, one = await doc(), five = 640e3 * 1.1 * 300 / 8e9;
  ok(Math.abs(one?.gb - five) < 1e-6 && Math.abs(one.hosts[ana.uid].gb - five) < 1e-6 && one.hosts[ana.uid].sec === 300 && one.now.lives === 1, `one camera to one viewer for five minutes (${JSON.stringify(one)})`);
  ok(asked <= 15, `with few requests: a free Worker may make 50 (${asked})`);
  await timer(); ok((await doc()).gb === one.gb, 'the timer ringing twice counts once');
  await H.adminPatch(`cloudUsage/${month}`, { at: Date.now() - 300e3 }); await timer();
  ok(Math.abs((await doc()).gb - 2 * five) < five * 0.05, 'five minutes later: as much again');
  await H.adminPatch(`cloudUsage/${month}`, { at: Date.now() - 6 * 3600e3 }); await timer();
  ok(Math.abs((await doc()).gb - 4 * five) < five * 0.1, 'after a long gap it doesn\'t guess more than ten minutes');

  section('2. the owner\'s page');
  await H.go(boss.page, '/admin/data'); await boss.page.click('[data-admin-enter]', { timeout: 20000 });
  ok(await until(async () => /under 0.1 GB|0\.\d GB/.test(await stat('data-used')) && /\$0\.00/.test(await stat('data-cost')) && /None/.test(await stat('data-limit')) && /1 live/.test(await stat('data-now')), 15000), `used, cost, limit and now (${await stat('data-used')} | ${await stat('data-cost')} | ${await stat('data-now')})`);
  ok(await boss.page.evaluate(u => /Ana Live/.test(document.querySelector(`[data-panel="data"] tr[data-row="${u}"]`)?.innerText), ana.uid), 'and the host');
  await setLimit(2);
  ok((await cfg()).limitGB === 2 && !(await cfg()).capped && await until(async () => /2 GB/.test(await stat('data-limit')), 8000), 'a limit is set; not reached yet');
  await H.adminPatch(`cloudUsage/${month}`, { gb: 1.7 }); await refresh();
  ok(await until(() => boss.page.$('[data-data-state="near"]'), 8000), 'close to it: the page says so');

  section('3. the first limit: saver mode');
  // (the stand-in answers simulcast with one size: the full one)
  const box = () => ana.page.evaluate(() => { const s = window.__legendsStages.filter(x => x.active).at(-1); return s?.sending ? s.sending.pc.getSenders().find(x => x.track?.kind === 'video').getParameters().encodings[0].maxBitrate + '' : null; });
  const max = async () => (await K.roomDoc(ana)).stageMax || 6;
  ok(await box() === '600000' && await until(async () => await max() === 9, 8000), 'before: the full picture and nine boxes');
  await H.adminPatch(`cloudUsage/${month}`, { gb: 1.9999, at: Date.now() - 300e3 }); await timer();
  ok((await cfg()).capped?.month === month && !(await cfg()).stopped && (await cfg()).mode === 'on', 'the timer notices');
  await refresh(); ok(await until(() => boss.page.$('[data-data-state="reached"]'), 8000), 'and the page says so');
  await until(async () => !(await K.toasts(boss)).length, 8000); await boss.page.screenshot({ path: `${OUT}/data-admin.png`, fullPage: true });
  ok(await boss.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scrolling on a phone');
  await wait(1500); ok(await sees('cloud') && await box() === '600000' && await max() === 9, 'the running live goes on as it was');
  await vic.page.reload(); await vic.page.waitForSelector('#liveChatInput'); ok(await sees('cloud'), 'also for somebody who joins it now');
  await end();
  await K.startLive(ana, 'Second'); await K.join(ana, vic);
  ok(await sees('cloud') && await until(async () => await box() === '150000', 8000), `the next live still goes through Cloudflare, with a light picture (${await box()})`);
  ok(await until(async () => await max() === 6, 8000) && (await ana.page.evaluate(() => window.__legendsStages.filter(x => x.active).at(-1).load().out)) === 1, 'six boxes, and the host\'s phone still sends once');
  const rt = v => fetch(`http://127.0.0.1:9000/legendsMesh/${ana.uid}/peers.json?ns=shadow-nexus-wave-default-rtdb`, { method: 'PATCH', headers: { Authorization: 'Bearer owner' }, body: JSON.stringify(v) });
  const crowd = v => rt(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`extra${i}`, v && { session: 'x', publish: false, ts: 1000 + i, w: 1 }])));
  const ask = (x, op, b) => x.page.evaluate(async ([w, o, b]) => {
    const { auth } = await import('/legends/js/core/firebase.js');
    const r = await fetch(`${w}/legends/rtc/${o}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...b, idToken: await auth.currentUser.getIdToken() }) });
    return `${r.status} ${(await r.json()).error}`;
  }, [WORKER, op, b]);
  await crowd(true);
  ok(await until(() => vic.page.evaluate(() => /limited to 12 viewers/.test(document.body.innerText)), 12000), 'the 13th viewer is told that the live is full');
  const past = await ask(vic, 'watch', { host: ana.uid, from: ana.uid });
  ok(past === '409 full', `and refused by the server (${past})`);
  await crowd(null); ok(await sees('cloud'), 'a place comes free');
  const g = (await doc()).gb; await H.adminPatch(`cloudUsage/${month}`, { at: Date.now() - 300e3 }); await timer();
  const used = (await doc()).gb - g; ok(Math.abs(used - five * 190 / 640) < five * 0.05, `it uses less than a third (${(used / five).toFixed(2)})`);

  section('4. the second limit: phone to phone');
  await setLimit(2, 3);
  await H.adminPatch(`cloudUsage/${month}`, { gb: 3, at: Date.now() - 300e3 }); await timer();
  ok((await cfg()).stopped?.month === month, 'the timer notices');
  await refresh(); ok(await until(() => boss.page.$('[data-data-state="stopped"]'), 8000), 'and the page says so');
  await wait(1500); ok(await sees('cloud') && await box() === '150000', 'the running live stays in saver mode');
  await end();
  await K.startLive(ana, 'Third'); await K.join(ana, vic);
  ok(await sees('phone'), 'the next one is phone to phone, with picture');
  const asks = await ask(ana, 'send', { host: ana.uid, sdp: 'v=0\r\n', tracks: [{ kind: 'video', mid: '0' }] });
  ok(asks === '409 off', `a changed app that asks anyway is refused by the server (${asks})`);
  const before = (await doc()).gb; await H.adminPatch(`cloudUsage/${month}`, { at: Date.now() - 300e3 }); await timer();
  ok((await doc()).gb === before && (await doc()).now.lives === 0, 'and phone to phone costs nothing');

  section('5. higher limits');
  await setLimit(3, 500);
  ok(await sees('cloud') && await until(async () => await box() === '150000', 8000), 'the second one raised: the live moves to Cloudflare by itself, in saver mode');
  await setLimit(400, 500);
  ok(!(await cfg()).capped && !(await cfg()).stopped && (await cfg()).limitGB === 400, 'both raised');
  ok(await until(async () => await box() === '600000' && await max() === 9, 10000) && await sees('cloud'), 'the full picture and nine boxes are back, without a break');
  await end();
  await K.finish('Cloudflare data');
})().catch(e => { console.error('CRASH', e); process.exit(1); });

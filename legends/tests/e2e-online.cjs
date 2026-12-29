/**
 * e2e-online.cjs — "Online now" at the top of Messages (services/online.js) and Settings → "Show when I'm online".
 *   1. only friends (both follow) who are in the app are listed; it comes and goes by itself; nobody: no row
 *   2. a tap opens the conversation, or the live of somebody who is live
 *   3. switched off: gone for everybody, also after a restart, and nothing is left to read; on again: back
 *   4. two devices: closing one doesn't make the other one offline
 *   5. a blocked Legend is not listed; the row fits a small phone
 *
 *   node legends/tests/e2e-online.cjs   (emulators + static server + worker-dev running)
 */
const { kit, H, wait, until } = require('./live-mods-kit.cjs');
(async () => {
  const K = await kit(), { ok, section } = K;
  const ana = await K.mk('Ana Nova', 'ananova', { width: 360, height: 700 }), bo = await K.mk('Bo Friend', 'bofriend'), cy = await K.mk('Cy Fan', 'cyfan'), di = await K.mk('Di Idol', 'diidol');
  const social = (u, what, uid) => u.page.evaluate(async ([w, x]) => { const m = await import('/legends/js/services/social.js'); await m[w](x); }, [what, uid]);
  const list = u => u.page.evaluate(() => { const r = document.querySelector('[data-online]'); return !r || r.hidden ? [] : [...r.querySelectorAll('[data-online-uid]')].map(b => b.dataset.onlineUid); });
  const shows = (u, uids, ms = 10000) => until(async () => JSON.stringify((await list(u)).sort()) === JSON.stringify([...uids].sort()), ms);
  const node = uid => ana.page.evaluate(async x => { const [{ rtdb }, F] = await Promise.all([import('/legends/js/core/firebase.js'), import('/legends/js/core/fb.js')]); return new Promise(r => F.onValue(F.dbRef(rtdb, `presence/${x}`), s => r(s.val()), { onlyOnce: true })); }, uid);

  section('1. friends who are here');
  await H.go(ana.page, '/messages'); await wait(1500);
  ok(await ana.page.evaluate(() => document.querySelector('[data-online]').getBoundingClientRect().height === 0), 'no friends yet: no row, no empty space');
  await social(ana, 'follow', bo.uid); await social(bo, 'follow', ana.uid);
  await social(cy, 'follow', ana.uid); await social(ana, 'follow', di.uid);
  await H.go(ana.page, '/home'); await H.go(ana.page, '/messages');
  ok(await shows(ana, [bo.uid]), 'the one who follows back is listed');
  await wait(1500); ok(await shows(ana, [bo.uid]), 'not somebody who only follows me, nor somebody only I follow');
  ok(/Online now · 1/.test(await ana.page.innerText('[data-online]')), 'with how many');
  await K.shot(ana, 'online-now');
  await H.go(cy.page, '/messages'); await wait(2000); ok(!(await list(cy)).length, 'and who only follows me doesn\'t see me');
  await bo.page.goto(`${H.APP_URL}offline.html`); ok(await shows(ana, []), 'they close the app: gone by itself');
  ok(!(await node(bo.uid)).lastSeen, 'and when they were here last isn\'t kept there');
  await bo.page.goto(H.APP_URL); ok(await shows(ana, [bo.uid], 20000), 'back: listed again');

  section('2. a tap');
  await ana.page.click(`[data-online-uid="${bo.uid}"]`); ok(await until(() => ana.page.evaluate(u => location.hash === `#/messages/${u}`, bo.uid)), 'opens the conversation');
  await H.go(ana.page, '/home'); await H.go(ana.page, '/messages'); await shows(ana, [bo.uid]);
  await K.startLive(bo, 'Bo is on');
  ok(await until(() => ana.page.evaluate(() => /LIVE/.test(document.querySelector('[data-online]')?.innerText || '')), 10000), 'somebody who goes live is marked by itself');
  await ana.page.click(`[data-online-uid="${bo.uid}"]`); ok(await until(() => ana.page.evaluate(u => location.hash === `#/live/${u}`, bo.uid)), 'and the tap opens their live');
  await H.go(ana.page, '/home'); await bo.page.click('[data-end-live]'); await K.yes(bo); await wait(1500); await K.closeSheets(bo);

  section('3. Show when I\'m online');
  await H.go(ana.page, '/messages'); await shows(ana, [bo.uid]);
  await H.go(bo.page, '/settings'); await bo.page.waitForSelector('[data-show-online] input', { state: 'attached' });
  ok(await bo.page.isChecked('[data-show-online] input'), 'on to begin with');
  await bo.page.click('[data-show-online] .switch'); ok(await shows(ana, []), 'off: gone at once');
  const n = await node(bo.uid); ok(n && n.online === false && !n.lastSeen, `nothing to read there (${JSON.stringify(n)})`);
  let ever = false; const watch = setInterval(async () => { if ((await node(bo.uid).catch(() => null))?.online) ever = true; }, 150);
  await bo.page.reload(); await wait(6000); clearInterval(watch);
  ok(!ever && !(await list(ana)).length, 'the app started again: still hidden, not even for a moment');
  await H.go(bo.page, '/settings'); await bo.page.waitForSelector('[data-show-online] input', { state: 'attached' });
  ok(!await bo.page.isChecked('[data-show-online] input'), 'the choice is kept');
  await bo.page.click('[data-show-online] .switch'); ok(await shows(ana, [bo.uid]), 'on again: listed');

  section('4. two devices');
  const second = await bo.ctx.newPage(); await second.goto(H.APP_URL); await wait(5000); await second.close();
  await wait(2500); ok(await shows(ana, [bo.uid]), 'one closed, the other still open: online');

  section('5. blocked, and small phones');
  ok(await ana.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('[data-online]').getBoundingClientRect().height < 110), 'one slim row, nothing sideways');
  await social(ana, 'block', bo.uid); ok(await shows(ana, []), 'blocked: gone');
  await H.go(bo.page, '/messages'); await wait(2000); ok(!(await list(bo)).length, 'and they don\'t see me either');
  await K.finish('Online now');
})().catch(e => { console.error('CRASH', e); process.exit(1); });

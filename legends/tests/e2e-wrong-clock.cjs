/**
 * e2e-wrong-clock.cjs — lives on phones whose own clock is wrong (core/clock.js, services/live.js isStale),
 * against the emulators + local Worker.
 *
 *   1. a host with the right time: phones 7 minutes ahead and 7 minutes behind find the live in the Live Feed,
 *      open it and see the picture, and it stays open
 *   2. a host whose clock is wrong: the live checks in with the server's time, and nobody is told that it ended
 *   3. a live whose host really is gone has ended for all of them, and leaves the Live Feed
 *   4. a viewer of a host's earlier live opens their next one: it isn't taken for the one that ended
 *
 *   node legends/tests/e2e-wrong-clock.cjs   (emulators + static server + worker-dev running)
 */
const { kit, H, wait, until } = require('./live-mods-kit.cjs');
const MIN = 60e3;

const shift = by => {
  const Real = Date;
  window.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(Real.now() + by); } static now() { return Real.now() + by; } };
};

(async () => {
  const K = await kit(), { ok, section } = K;
  const ana = await K.mk('Ana Right', 'anaright'), fast = await K.mk('Fay Fast', 'fayfast'), slow = await K.mk('Sol Slow', 'solslow');
  for (const [x, by] of [[fast, 7 * MIN], [slow, -7 * MIN]]) { await x.ctx.addInitScript(shift, by); await H.go(x.page, '/home'); await x.page.reload(); await x.page.waitForSelector('.feed-tabs'); }
  const off = x => x.page.evaluate(() => Date.now()).then(t => Math.round((t - Date.now()) / MIN));
  ok(await off(fast) === 7 && await off(slow) === -7, `the phones' clocks are wrong (${await off(fast)} and ${await off(slow)} minutes)`);
  const inFeed = async (x, host) => { await H.go(x.page, '/live-feed'); return until(() => x.page.evaluate(n => [...document.querySelectorAll('.page')].some(p => p.textContent.includes(n)), host.liveTitle), 8000); };
  const ended = x => K.has(x, '.room-ended');
  const sees = (x, host) => until(async () => (await K.playing(x)).includes(host.uid), 20000);

  section('1. the host\'s clock is right');
  ana.liveTitle = 'Right on time'; await K.startLive(ana, ana.liveTitle);
  for (const [x, how] of [[fast, 'ahead'], [slow, 'behind']]) {
    ok(await inFeed(x, ana), `a phone 7 minutes ${how} has the live in the Live Feed`);
    await H.go(x.page, `/live/${ana.uid}`); await x.page.waitForSelector('#liveChatInput');
    ok(await sees(x, ana) && !(await ended(x)), 'and sees the picture');
  }
  await wait(11000);
  ok(!(await ended(fast)) && !(await ended(slow)), 'the live stays open on both');
  // Opened by its address, as from a link: nothing is known about the server's clock yet.
  await fast.page.reload(); await fast.page.waitForSelector('#liveChatInput');
  ok(await sees(fast, ana) && !(await ended(fast)), 'also when the page is opened straight from a link');
  await ana.page.click('[data-end-live]'); await K.yes(ana);
  ok(await until(async () => await ended(fast) && await ended(slow), 15000), 'the host ends it: ended on both');

  section('2. the host\'s clock is wrong');
  slow.liveTitle = 'Slow clock'; await H.go(slow.page, '/home'); await K.startLive(slow, slow.liveTitle);
  const beat = async () => Math.abs(Number((await K.roomDoc(slow)).heartbeatAt) - Date.now());
  ok(await until(async () => await beat() < 20e3, 6000), `it checks in with the server's time (${Math.round(await beat() / 1000)} s off)`);
  for (const x of [ana, fast]) {
    ok(await inFeed(x, slow), `${x.name}: in the Live Feed`);
    await H.go(x.page, `/live/${slow.uid}`); await x.page.waitForSelector('#liveChatInput');
    ok(await sees(x, slow) && !(await ended(x)), 'and the picture is there');
  }

  section('3. a host who is really gone');
  await slow.page.close();
  await H.adminPatch(`liveRooms/${slow.uid}`, { status: 'live', isLive: true, awayAt: 0, heartbeatAt: Date.now() - 4 * MIN });
  ok(await until(async () => await ended(ana) && await ended(fast), 12000), 'the live has ended for everybody');
  for (const x of [ana, fast]) {
    await H.go(x.page, '/live-feed'); await wait(1500);
    ok(!(await x.page.evaluate(n => document.body.textContent.includes(n), slow.liveTitle)), `${x.name}: it isn't in the Live Feed`);
  }

  section('4. the next live of the same host');
  await H.go(fast.page, '/home'); await K.startLive(ana, 'Second live');
  await H.go(fast.page, `/live/${ana.uid}`);
  ok(await sees(fast, ana) && !(await ended(fast)), 'they see the second one: the phone doesn\'t take it for the first');

  await ana.page.click('[data-end-live]'); await K.yes(ana); await ana.page.waitForFunction(u => location.hash === `#/legend/${u}`, ana.uid);
  await K.finish('Wrong clocks');
})().catch(e => { console.error('CRASH', e); process.exit(1); });

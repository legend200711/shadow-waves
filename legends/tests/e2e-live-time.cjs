/**
 * e2e-live-time.cjs — how long the live has been running, next to LIVE: for the host only
 * (views/live-room.js paintLiveTime), against the emulators + local Worker.
 *
 *   node legends/tests/e2e-live-time.cjs   (emulators + static server + worker-dev running)
 */
const { kit, H, wait, until } = require('./live-mods-kit.cjs');
const OUT = `${__dirname}/output`;

(async () => {
  const K = await kit(), { ok, section } = K;
  const ana = await K.mk('Ana Longer Name', 'analive'), vic = await K.mk('Vic Viewer', 'vicview');
  const time = x => x.page.evaluate(() => document.querySelector('[data-live-time]')?.textContent ?? null);
  const secs = t => (t || '').split(':').reduce((n, v) => n * 60 + Number(v), 0);
  const ago = ms => H.adminPatch(`liveRooms/${ana.uid}`, { startedAt: new Date(Date.now() - ms) });

  section('1. the host sees it, nobody else');
  await K.startLive(ana, 'How long'); await K.join(ana, vic);
  ok(await until(async () => /^0:\d\d$/.test(await time(ana)), 8000), `the host: ${await time(ana)}`);
  const a = secs(await time(ana)); await wait(3000); const b = secs(await time(ana));
  ok(b - a >= 2 && b - a <= 4, `it counts (${a} s → ${b} s in 3 s)`);
  ok(await time(vic) === null && await vic.page.evaluate(() => document.querySelector('.room-top .pill-live').textContent) === 'LIVE', 'a viewer sees LIVE without a time');

  section('2. a long live');
  await ago(59 * 60e3 + 57e3);
  ok(await until(async () => /^1:00:0\d$/.test(await time(ana)), 9000), `past the hour: ${await time(ana)}`);
  await ana.page.reload();
  ok(await until(async () => /^1:00:\d\d$/.test(await time(ana)), 15000), `the host reloads: it carries on (${await time(ana)})`);
  await H.adminPatch(`liveRooms/${ana.uid}`, { flames: 12888, startedAt: new Date(Date.now() - 11 * 3600e3) });
  await until(async () => /^11:00:/.test(await time(ana)), 8000);
  for (const width of [320, 360, 390, 430]) {
    await ana.page.setViewportSize({ width, height: 780 }); await wait(250);
    const r = await ana.page.evaluate(() => {
      const seen = [...document.querySelectorAll('.room-top .pill, .room-top .host-chip, .room-top [data-leave]')].map(e => e.getBoundingClientRect()).filter(q => q.width).sort((p, q) => p.left - q.left);
      return { inside: seen.every(q => q.left >= 0 && q.right <= innerWidth), apart: seen.every((q, i) => !i || q.top >= seen[i - 1].bottom || q.left >= seen[i - 1].right - 1), time: document.querySelector('[data-live-time]').getBoundingClientRect().width > 20 };
    });
    ok(r.inside && r.apart && r.time, `${width} wide: everything at the top fits (${JSON.stringify(r)})`);
    if (width === 360) await ana.page.screenshot({ path: `${OUT}/live-time.png` });
  }
  await ana.page.setViewportSize({ width: 390, height: 844 });

  section('3. the end');
  await ana.page.click('[data-end-live]'); await K.yes(ana);
  await ana.page.waitForFunction(u => location.hash === `#/legend/${u}`, ana.uid, { timeout: 15000 });
  await K.startLive(ana, 'Next one');
  ok(await until(async () => /^0:\d\d$/.test(await time(ana)), 8000), `the next live starts from zero (${await time(ana)})`);
  await K.finish('Time on live');
})().catch(e => { console.error('CRASH', e); process.exit(1); });

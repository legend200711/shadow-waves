/**
 * e2e-quick-join.cjs — how soon a viewer sees the picture after opening a live, on a slow connection
 * (300 ms there and back to the servers), phone to phone and through Cloudflare (fake-realtime.cjs).
 *   What the video needs is fetched once, on the Live Feed, before the live is opened;
 *   the picture comes within a generous limit (the times are printed); a direct link works too.
 */
const { kit, H, wait } = require('./live-mods-kit.cjs');
const { fakeRealtime, keys } = require('./fake-realtime.cjs');
const WORKER = process.env.WORKER_URL || 'http://127.0.0.1:8787', RTT = 300, LIMIT = 4000;

(async () => {
  const K = await kit(), { ok, section } = K;
  const cf = await fakeRealtime(K.browser, `${H.APP_URL}offline.html`);
  const ana = await K.mk('Ana Live', 'analive'), vic = await K.mk('Vic View', 'vicview');
  let asked = 0, slow = false;
  await vic.ctx.route(/:(8787|8080)\//, async r => {
    if (r.request().method() === 'POST' && r.request().url().endsWith('/legends/ice')) asked++;
    if (slow) await wait(RTT);
    await r.continue().catch(() => {});
  });
  await vic.ctx.routeWebSocket(/:9000/, ws => {
    const s = ws.connectToServer();
    ws.onMessage(m => { setTimeout(() => s.send(m), RTT / 2); });
    s.onMessage(m => { setTimeout(() => ws.send(m), RTT / 2); });
  });
  const picture = to => vic.page.evaluate(hash => new Promise(res => {
    const t0 = performance.now(); if (hash) location.hash = hash;
    const look = () => {
      const t = performance.now() - t0;
      if ([...document.querySelectorAll('.stage video')].some(v => v.videoWidth > 2 && v.currentTime > 0)) return res(Math.round(t));
      if (t > 15000) return res(-1);
      requestAnimationFrame(look);
    };
    look();
  }), to);

  for (const mode of ['phone to phone', 'through Cloudflare']) {
    const cloud = mode !== 'phone to phone';
    section(mode);
    await keys(WORKER, cloud); await H.adminSet('siteSettings/liveVideo', { mode: cloud ? 'on' : 'off', hosts: [], names: [] });
    await H.go(ana.page, '/home'); await ana.page.reload(); await wait(800);
    ok(!!await K.startLive(ana, mode), 'the live is on');
    await wait(3000); slow = true;
    await vic.page.goto(`${H.APP_URL}offline.html`); asked = 0;
    await vic.page.goto(`${H.APP_URL}#/live-feed`);
    for (let i = 0; i < 40 && !asked; i++) await wait(100);
    await wait(2500);
    ok(asked === 1, `the Live Feed already fetched what the video needs (${asked})`);
    const t = await picture(`#/live/${ana.uid}`);
    ok(t > 0 && t < LIMIT, `opened from the Live Feed: the picture is there after ${t} ms`);
    ok(asked === 1, `nothing was fetched a second time (${asked})`);
    const way = await vic.page.evaluate(u => !!(window.__legendsStages || []).filter(x => x.active).at(-1)?.conns.get(u)?.cloud, ana.uid);
    ok(way === cloud, `it really came ${mode}`);
    await vic.page.goto(`${H.APP_URL}offline.html`); asked = 0;
    await vic.page.goto(`${H.APP_URL}#/live/${ana.uid}`);
    const d = await picture();
    ok(d > 0 && asked === 1, `a direct link to the live works too (${d} ms, ${asked} fetch)`);
    slow = false; await H.go(vic.page, '/home');
    await ana.page.click('[data-end-live]'); await K.yes(ana); await wait(1000);
  }
  await keys(WORKER, false); await cf.close();
  await K.finish('Quick join');
})().catch(e => { console.error('CRASH', e); process.exit(1); });

/**
 * e2e-home-bar.cjs — the Home tabs (Legends / For You / Trending) cover nothing: not the logo, the top bar's
 * buttons, the sound button, the posts' own buttons or an announcement, from small phones to computers.
 */
const H = require('./harness.cjs');
const path = require('path'), fs = require('fs');
const OUT = path.join(__dirname, 'output');
let fails = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  await H.resetEmulators();
  const browser = await H.launch();
  const a = await H.newUser(browser, { name: 'ann', viewport: { width: 390, height: 844 } });
  await H.register(a.page, { name: 'Ann Fan', username: 'annfan', email: 'ann@test.dev' });
  await H.adminSet('videos/v1', { creatorId: 'ben', creatorName: 'Ben', creatorUsername: 'ben', mediaType: 'video', videoUrl: '/legends/tests/fixtures/clip.webm', caption: 'Night', status: 'published', visibility: 'public', createdAt: new Date() });
  await H.go(a.page, '/search'); await H.go(a.page, '/home');
  await a.page.waitForSelector('.mute-btn', { timeout: 15000 });
  const check = () => a.page.evaluate(() => {
    const seen = e => { const r = e.getBoundingClientRect(); return r.width && r.height && getComputedStyle(e).visibility !== 'hidden' ? r : null; };
    const tabs = document.querySelector('.feed-tabs'), t = tabs.getBoundingClientRect(), hit = [];
    for (const s of ['.topbar .logo', '.topbar button', '.mute-btn', '.rail-btn', '.ann']) for (const e of document.querySelectorAll(s)) {
      const r = seen(e); if (r && r.left < t.right - 0.5 && r.right > t.left + 0.5 && r.top < t.bottom - 0.5 && r.bottom > t.top + 0.5) hit.push(e.getAttribute('aria-label') || s);
    }
    const lines = [...tabs.children].map(b => { const g = document.createRange(); g.selectNodeContents(b); return new Set([...g.getClientRects()].map(x => Math.round(x.top))).size; });
    const reach = [...tabs.children, ...document.querySelectorAll('.topbar button')].filter(e => seen(e)).every(b => { const r = b.getBoundingClientRect(), x = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return b === x || b.contains(x); });
    return { hit, oneLine: lines.every(n => n === 1), inside: t.left >= 0 && t.right <= innerWidth, reach };
  });
  const admin = on => a.page.evaluate(async on => (await import('/legends/js/core/store.js')).store.set({ admin: on ? { role: 'owner', perms: [] } : null, adminKnown: true, announcements: on ? [{ id: 'n1', title: 'Hello Legends', message: 'A short announcement.', type: 'info' }] : [] }), on);
  for (const [width, height] of [[320, 568], [360, 640], [390, 844], [412, 915], [600, 960], [768, 1024], [1280, 800]]) {
    await a.page.setViewportSize({ width, height });
    for (const full of [false, true]) {
      await admin(full); await wait(350);
      if (full) {
        const [btn, ann] = await a.page.evaluate(() => ['[data-admin-button]', '.ann'].map(q => !!document.querySelector(q)?.getBoundingClientRect().width));
        ok(ann && btn === (width >= 820), `${width} px: the announcement shows, and the Admin button where Home has room for it (from 820 px)`);
      }
      const r = await check();
      ok(!r.hit.length && r.oneLine && r.inside && r.reach, `${width} px${full ? ', for an admin, with an announcement' : ''}: the tabs cover nothing and every button can be tapped (${JSON.stringify(r)})`);
      if (width === 360 || width === 768) await a.page.screenshot({ path: `${OUT}/home-bar-${width}${full ? '-full' : ''}.png` });
    }
  }
  await admin(false); await a.page.setViewportSize({ width: 390, height: 844 });
  await a.page.click('.feed-tabs [data-feed="trending"]');
  ok(await a.page.evaluate(() => document.querySelector('[data-feed="trending"]').getAttribute('aria-selected') === 'true'), 'the tabs still switch the feed');
  const errs = a.page.errors.filter(e => !/Failed to load resource.*(404|403)/.test(e)); // as in e2e-social
  ok(!errs.length, `no page errors (${errs.join(' | ').slice(0, 200)})`);
  await browser.close();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

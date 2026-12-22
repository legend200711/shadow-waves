/**
 * e2e-perf.cjs — performance modes, connection handling and loading behaviour, against the
 * emulators + local Worker.
 *
 *   1. index.html's module preloading and sw.js's pre-cache match the code (tools/preload.mjs)
 *   2. start-up: the page says which mode it is in (<html data-perf data-net data-motion>);
 *      the replay recorder and the Firebase Storage SDK don't load with the first screen
 *   3. Automatic mode follows what the browser reports: fast + capable → High performance,
 *      Save-Data → Data saver (after the 5 s settle time), slow → Data saver and a short
 *      "Weak connection" notice, no Network Information API → Balanced ("Not reported")
 *   4. Home feed: covers and photos load only around the post on screen (2 ahead in Balanced,
 *      1 in Data saver), the next video buffers ahead (only its metadata in Data saver)
 *   5. Settings → Performance & data: a chosen mode sticks across reloads; Data saver stops
 *      decorative animations; back to Automatic
 *   6. connection pill: offline (stays), back online (goes); offline, posts already loaded still
 *      show and a feed with nothing loaded says it's offline, then loads by itself once back
 *      online; opening the app signed in while the database is unreachable waits ("Connecting
 *      to LEGENDS…") instead of asking to claim a Legend name again
 *   7. live: a co-host, the host and a viewer each lose their realtime connection for a few
 *      seconds: the co-host keeps the seat, everyone joins again by themselves and the video
 *      comes back; "Reconnecting…" shows meanwhile. A Data saver viewer gets lighter video
 *      (half size, 250 kbps, 15 fps), audio is sent first, Automatic again restores full quality
 *   8. no sideways overflow on the main screens from 320 to 2560 px wide
 *
 *   node legends/tests/e2e-perf.cjs   (emulators + static server + worker-dev running)
 */
const H = require('./harness.cjs');
const path = require('path');
const { execFileSync } = require('child_process');
const OUT = path.join(__dirname, 'output');
require('fs').mkdirSync(OUT, { recursive: true });
let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); c ? passes++ : fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 10000, step = 250) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(step); } return null; }
const SDK = 'https://www.gstatic.com/firebasejs/12.18.0/firebase-database.js';
const MEDIA = `${H.APP_URL}legends/tests/fixtures/`;

/** A Network Information API the test controls (window.__setConn), or none at all (null). */
const fakeNet = (ctx, conn, device = { cores: 8, memory: 8 }) => ctx.addInitScript(([conn, device]) => {
  Object.defineProperty(Navigator.prototype, 'hardwareConcurrency', { get: () => device.cores, configurable: true });
  Object.defineProperty(Navigator.prototype, 'deviceMemory', { get: () => device.memory, configurable: true });
  if (conn === null) { Object.defineProperty(Navigator.prototype, 'connection', { get: () => undefined, configurable: true }); return; }
  const fake = Object.assign(new EventTarget(), conn);
  Object.defineProperty(Navigator.prototype, 'connection', { get: () => fake, configurable: true });
  window.__setConn = p => { Object.assign(fake, p); fake.dispatchEvent(new Event('change')); };
}, [conn, device]);
const perfOf = page => page.evaluate(() => ({ ...document.documentElement.dataset }));
const pill = page => page.evaluate(() => { const e = document.querySelector('[data-net-status]'); return e && !e.classList.contains('hidden') ? e.textContent : ''; });

/** Per reel in feed order: cover/photo requested yet, video source attached, video preload. */
const reelState = page => page.evaluate(() => [...document.querySelectorAll('.reel[data-post]')].map(r => {
  const v = r.querySelector('video');
  const photo = r.querySelector('.reel-stage img[data-src]');
  return {
    id: r.dataset.post, kind: v ? 'video' : 'photo',
    primed: v ? !!v.getAttribute('poster') : !!photo?.getAttribute('src'),
    src: v ? !!(v.getAttribute('src') || v.srcObject || v.querySelector('source')) : null, preload: v ? v.preload : null,
  };
}));
const primedIdx = s => s.map((r, i) => (r.primed ? i : -1)).filter(i => i >= 0);
async function scrollToReel(page, i) {
  await page.evaluate(i => document.querySelectorAll('.reel[data-post]')[i]?.scrollIntoView(), i);
  await page.waitForTimeout(1200);
}

/* Live helpers (as in the other live suites). */
const playing = page => page.evaluate(() => [...document.querySelectorAll('.stage .tile-live')].filter(t => { const v = t.querySelector('video:not(.tl-blur)'); return v && v.readyState >= 2 && v.videoWidth > 0; }).map(t => t.dataset.seat));
const stageOf = (page, host) => page.evaluate(h => {
  const s = (window.__legendsStages || []).filter(x => x.active && x.host === h); const m = s[s.length - 1];
  return m ? { session: m.session, rejoins: m.rejoins || 0, publishing: m.publishing, peers: [...m.peers.keys()], up: [...m.conns.values()].filter(c => c.pc.connectionState === 'connected').length } : null;
}, host);
const rtdb = (page, on) => page.evaluate(async ([sdk, on]) => {
  const D = await import(sdk); const { rtdb } = await import('/legends/js/core/firebase.js');
  on ? D.goOnline(rtdb) : D.goOffline(rtdb);
}, [SDK, on]);
/** The video and audio senders' settings on the host's connection to one phone. */
const senders = (page, host, to) => page.evaluate(async ([h, to]) => {
  const s = (window.__legendsStages || []).filter(x => x.active && x.host === h); const m = s[s.length - 1];
  const c = m?.conns.get(to); if (!c) return null;
  const out = {};
  for (const sd of c.pc.getSenders()) { if (!sd.track) continue; const e = sd.getParameters().encodings?.[0] || {}; out[sd.track.kind] = { scale: e.scaleResolutionDownBy, bitrate: e.maxBitrate, fps: e.maxFramerate, priority: e.priority }; }
  return out;
}, [host, to]);

(async () => {
  await H.resetEmulators();
  const browser = await H.launch();

  /* ── 1. Generated lists ── */
  let check = '';
  try { check = execFileSync('node', [path.join(__dirname, '../tools/preload.mjs'), '--check'], { encoding: 'utf8' }); } catch (e) { check = `FAILED ${e.stdout || ''}${e.stderr || ''}`; }
  ok(/up to date/.test(check) && !/FAILED/.test(check), `index.html module preloading and sw.js pre-cache match the code (${check.trim()})`);

  /* Fixtures: 4 creators, 12 public posts (photo / video alternating), media from the static server. */
  for (let c = 0; c < 5; c++) { // creator4 has no posts
    await H.adminSet(`users/creator${c}`, { uid: `creator${c}`, displayName: `Creator ${c}`, username: `creator${c}`, usernameLower: `creator${c}`, avatar: `${MEDIA}photo.jpg?av=${c}`, bio: 'Fixture', followerCount: 10 + c, followingCount: 3, postCount: 3, createdAt: new Date(Date.now() - 864e5) });
  }
  for (let i = 0; i < 12; i++) {
    const c = i % 4, photo = i % 2 === 0;
    await H.adminSet(`videos/perf${String(i).padStart(2, '0')}`, {
      creatorId: `creator${c}`, creatorName: `Creator ${c}`, creatorUsername: `creator${c}`, creatorAvatar: `${MEDIA}photo.jpg?av=${c}`,
      caption: `Fixture post ${i}`, status: 'published', visibility: 'public', kind: 'post', allowComments: true,
      flames: 0, comments: 0, shares: 0, views: 0, createdAt: new Date(Date.now() - i * 60000), topic: 'Music',
      ...(photo ? { mediaType: 'photo', photoUrls: [`${MEDIA}photo.jpg?p=${i}`], thumbnailUrl: `${MEDIA}photo.jpg?p=${i}`, width: 800, height: 1000 }
        : { mediaType: 'video', videoUrl: `${MEDIA}clip.webm?v=${i}`, thumbnailUrl: `${MEDIA}photo.jpg?cover=${i}`, width: 720, height: 1280, duration: 6 }),
    });
  }

  /* ── 2. Start-up, signed out ── */
  {
    const { ctx, page } = await H.newUser(browser, { name: 'out' });
    const urls = []; page.on('request', r => urls.push(r.url()));
    await page.goto(H.appUrl('/auth/login'));
    await page.waitForSelector('#loginEmail', { timeout: 20000 });
    const d = await perfOf(page);
    ok(['high', 'balanced', 'saver'].includes(d.perf) && d.net && ['full', 'low'].includes(d.motion), `the page says its mode: data-perf=${d.perf} data-net=${d.net} data-motion=${d.motion}`);
    ok(await page.$('link[rel=modulepreload][href="legends/js/app.js"]') && await page.$('link[rel=modulepreload][href="legends/js/views/auth.js"]'), 'start-up modules and the sign-in screen are preloaded (signed-out device)');
    const heavy = urls.filter(u => /replay-recorder|webm\.js|stage-recorder|firebase-storage/.test(u)).map(u => u.split('/').pop());
    ok(!heavy.length, `the sign-in screen loads no replay recorder or Storage SDK (${heavy.join(', ') || 'none'})`);
    await ctx.close();
  }

  /* ── 3. Automatic mode from the reported connection ── */
  {
    const { ctx, page } = await H.newUser(browser, { name: 'auto' });
    await fakeNet(ctx, { effectiveType: '4g', downlink: 10, rtt: 50, saveData: false, type: 'wifi' });
    await page.goto(H.appUrl('/auth/login'));
    await page.waitForSelector('#loginEmail', { timeout: 20000 });
    let d = await perfOf(page);
    ok(d.perf === 'high' && d.net === 'excellent' && d.motion === 'full', `fast connection, capable device → High performance (${d.perf}/${d.net})`);
    await page.evaluate(() => window.__setConn({ saveData: true }));
    await wait(1000);
    d = await perfOf(page);
    ok(d.perf === 'high', `a change doesn't flip the mode at once (after 1 s: ${d.perf})`);
    ok(await until(async () => (await perfOf(page)).perf === 'saver', 8000), 'Save-Data on → Data saver once it has lasted 5 s');
    ok((await perfOf(page)).motion === 'low', 'Data saver: decorative motion off (data-motion=low)');
    await page.evaluate(() => window.__setConn({ saveData: false, effectiveType: '4g', downlink: 10, rtt: 50 }));
    ok(await until(async () => (await perfOf(page)).perf === 'high', 8000), 'Save-Data off again → back to High performance');
    await page.evaluate(() => window.__setConn({ effectiveType: '3g', downlink: 0.6, rtt: 450 }));
    ok(await until(async () => (await pill(page)).startsWith('Weak connection'), 3000), `a weak connection shows a short notice (${await pill(page)})`);
    ok(await until(async () => (await perfOf(page)).perf === 'saver', 8000) && (await perfOf(page)).net === 'weak', 'slow connection → Data saver (net=weak)');
    ok(await until(async () => !(await pill(page)), 8000), 'the weak-connection notice goes away by itself');
    await ctx.close();

    const n = await H.newUser(browser, { name: 'noapi' });
    await fakeNet(n.ctx, null);
    await n.page.goto(H.appUrl('/auth/login'));
    await n.page.waitForSelector('#loginEmail', { timeout: 20000 });
    d = await perfOf(n.page);
    ok(d.perf === 'balanced' && d.net === 'unknown', `no Network Information API (Safari, Firefox) → Balanced, connection unknown (${d.perf}/${d.net})`);
    await n.ctx.close();
  }

  /* ── 4–6. Feed, Settings, connection pill (one signed-in phone; connection not reported → Balanced) ── */
  const A = await H.newUser(browser, { name: 'feed' });
  await fakeNet(A.ctx, null);
  const photoReqs = new Set(), videoReqs = new Set();
  A.page.on('request', r => { const u = r.url(); if (u.includes('photo.jpg?p=') || u.includes('photo.jpg?cover=')) photoReqs.add(u.split('?')[1]); if (u.includes('clip.webm?v=')) videoReqs.add(u.split('?')[1]); });
  await H.register(A.page, { name: 'Feed Tester', username: 'feedtester', email: 'feedtester@test.dev' });
  {
    const page = A.page;
    await page.waitForSelector('.reel[data-post]', { timeout: 20000 });
    ok(await until(async () => primedIdx(await reelState(page)).length === 3, 10000), 'Balanced: the post on screen and the next 2 get their cover or photo');
    let s = await reelState(page);
    ok(JSON.stringify(primedIdx(s)) === '[0,1,2]' && s.length >= 6, `…and nothing further down the feed (${JSON.stringify(primedIdx(s))} of ${s.length} posts)`);
    ok(photoReqs.size === 3, `only those 3 images were downloaded (${[...photoReqs].join(' ')})`);
    const next = s[1];
    ok(next.kind !== 'video' || (next.src && next.preload === 'auto'), `the next video buffers ahead (${next.kind} src=${next.src} preload=${next.preload})`);
    ok(s.slice(3).every(r => r.kind !== 'video' || !r.src), 'videos further down have no source yet');
    await scrollToReel(page, 1);
    ok(await until(async () => JSON.stringify(primedIdx(await reelState(page))) === '[0,1,2,3]', 8000), 'scrolling one post down prepares one more');
    await page.screenshot({ path: `${OUT}/perf-feed.png` });

    // Settings → Data saver
    await H.go(page, '/settings');
    await page.waitForSelector('[data-perf-settings]', { timeout: 10000 });
    const rows = await page.locator('[data-perf-settings]').innerText();
    ok(/Performance mode/.test(rows) && /Now Balanced/.test(rows) && /doesn't report connection speed/.test(rows), `Settings shows the mode in effect and the connection (${rows.split('\n').slice(0, 4).join(' / ')})`);
    await page.locator('[data-perf-settings]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${OUT}/perf-settings.png` });
    await page.selectOption('[data-perf-mode]', 'saver');
    ok(await until(async () => (await perfOf(page)).perf === 'saver'), 'choosing Data saver applies at once');
    const anim = await page.evaluate(() => { const e = document.createElement('div'); e.className = 'av-ring live'; document.body.appendChild(e); const a = getComputedStyle(e).animationName; e.remove(); return a; });
    ok(anim === 'none', `Data saver: decorative animations stop (live ring: ${anim})`);
    await page.reload();
    await page.waitForSelector('[data-perf-settings]', { timeout: 20000 });
    ok((await perfOf(page)).perf === 'saver' && await page.$eval('[data-perf-mode]', e => e.value) === 'saver', 'the choice is kept after a reload');
    await H.go(page, '/home');
    await page.waitForSelector('.reel[data-post]', { timeout: 20000 });
    ok(await until(async () => JSON.stringify(primedIdx(await reelState(page))) === '[0,1]', 10000), `Data saver: only the post on screen and the next one (${JSON.stringify(primedIdx(await reelState(page)))})`);
    s = await reelState(page);
    ok(s[1].kind !== 'video' || (s[1].src && s[1].preload === 'metadata'), `Data saver: the next video loads only its metadata (preload=${s[1].preload})`);
    await H.go(page, '/settings');
    await page.waitForSelector('[data-perf-mode]');
    await page.selectOption('[data-perf-mode]', 'auto');
    ok(await until(async () => (await perfOf(page)).perf === 'balanced' && (await perfOf(page)).motion === 'full'), 'back to Automatic (Balanced here), animations back');

    // Connection pill; the feed offline and back online
    await H.go(page, '/legend/creator4');
    await page.click('[data-follow="creator4"]');
    ok(await until(() => page.evaluate(async () => (await import('/legends/js/core/store.js')).store.get().following.has('creator4'))), 'follows a Legend who has no posts yet');
    await H.go(page, '/home?feed=foryou');
    await page.waitForSelector('.reel[data-post]', { timeout: 20000 });
    ok(!(await pill(page)), 'nothing is shown while the connection is fine');
    await A.ctx.setOffline(true);
    ok(await until(async () => (await pill(page)).startsWith('You\'re offline'), 3000), `offline: the pill says so (${await pill(page)})`);
    await H.go(page, '/search');
    await H.go(page, '/home?feed=foryou');
    ok(await until(() => page.$('.reel[data-post]'), 10000), 'offline: posts already loaded still show');
    await H.go(page, '/home?feed=legends');
    ok(await until(() => page.evaluate(() => /Couldn't load the feed/.test(document.body.innerText) && /You're offline\. The feed loads again/.test(document.body.innerText)), 20000),
      'offline: a feed with nothing loaded yet says it\'s offline (not "no posts")');
    await wait(3000);
    ok((await pill(page)).startsWith('You\'re offline'), 'the offline pill stays while offline');
    await A.ctx.setOffline(false);
    ok(await until(async () => (await pill(page)) === 'Back online', 5000), 'back online: "Back online"');
    ok(await until(() => page.evaluate(() => !/Couldn't load the feed/.test(document.body.innerText) && !!document.querySelector('.feed .reel')), 30000), 'the feed loads by itself once back online');
    ok(await until(async () => !(await pill(page)), 6000), '…and the pill goes away');
    ok(await page.evaluate(() => document.querySelectorAll('[data-net-status]').length === 1), 'one connection pill on the page');

    // Opening the app while the database can't be reached (the app's files still load).
    await H.go(page, '/home?feed=foryou');
    let blocked = true;
    const firestore = u => /127\.0\.0\.1:8080\//.test(u.toString());
    await A.ctx.route(firestore, r => (blocked ? r.abort('internetdisconnected') : r.continue()));
    await page.reload();
    ok(await until(() => page.evaluate(() => /Connecting to LEGENDS/.test(document.body.innerText)), 20000), 'signed in, database unreachable at start: "Connecting to LEGENDS…"');
    await wait(4000);
    ok(await page.evaluate(() => !location.hash.startsWith('#/onboarding') && !/Claim your Legend name/.test(document.body.innerText)), `…not "Claim your Legend name" (at ${await page.evaluate(() => location.hash)})`);
    blocked = false;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    ok(await until(() => page.$('.reel[data-post]'), 30000), 'the feed opens once the database is reachable');
    await A.ctx.unroute(firestore);
  }
  await A.ctx.close();

  /* ── 7. Live: dropped realtime connections recover by themselves ── */
  {
    const vp = { width: 400, height: 760 };
    const P = [];
    for (const [n, u] of [['Perf Host', 'perfhost'], ['Perf Guest', 'perfguest'], ['Perf Viewer', 'perfviewer']]) {
      const x = await H.newUser(browser, { name: u, viewport: vp });
      await fakeNet(x.ctx, null);
      await H.register(x.page, { name: n, username: u, email: `${u}@test.dev` });
      x.uid = await H.uidOf(x.page); P.push(x);
    }
    const [host, guest, viewer] = P;
    await H.go(host.page, '/go-live');
    await host.page.fill('#liveTitle', 'Connection test');
    await host.page.click('[data-start-live]');
    await host.page.waitForFunction(uid => location.hash === `#/live/${uid}`, host.uid, { timeout: 20000 });
    for (const x of [guest, viewer]) await H.go(x.page, `/live/${host.uid}`);
    await wait(1500);
    await guest.page.click('[data-request-seat]');
    await host.page.click('[data-invite]');
    await host.page.waitForSelector(`[data-accept-request="${guest.uid}"]`, { timeout: 10000 });
    await host.page.click(`[data-accept-request="${guest.uid}"]`);
    await host.page.keyboard.press('Escape');
    const seated = async () => Object.keys((await H.adminGet(`liveRooms/${host.uid}`))?.seats || {}).includes(guest.uid);
    ok(await until(seated, 20000), 'a co-host is on stage');
    ok(await until(async () => (await playing(viewer.page)).length === 2, 60000), 'the viewer sees both cameras');

    for (const [who, x] of [['the co-host', guest], ['the host', host], ['the viewer', viewer]]) {
      const before = await stageOf(x.page, host.uid);
      await rtdb(x.page, false);
      ok(await until(async () => (await pill(x.page)) === 'Reconnecting…', 6000), `${who} loses the realtime connection: "Reconnecting…" after a few seconds`);
      await rtdb(x.page, true);
      ok(await until(async () => (await stageOf(x.page, host.uid))?.rejoins > (before?.rejoins || 0), 15000), `${who} joins the live again by itself (new session)`);
      ok(await until(async () => (await playing(viewer.page)).length === 2 && (await playing(host.page)).length === 2 && (await playing(guest.page)).length === 2, 45000),
        `${who}'s connection is back: everyone sees both cameras again (viewer ${(await playing(viewer.page)).length}, host ${(await playing(host.page)).length}, co-host ${(await playing(guest.page)).length})`);
      ok(await seated(), `the co-host still has the seat after ${who === 'the co-host' ? 'their' : `${who}'s`} drop`);
      ok(await until(async () => !(await pill(x.page)), 6000), `${who}: the pill goes away once connected`);
    }

    // Data saver viewer: lighter video from both publishers; audio first; Automatic restores it.
    await viewer.page.evaluate(async () => (await import('/legends/js/core/adaptive.js')).adaptive.setChoice('saver'));
    const light = x => x?.video && x.video.scale === 2 && x.video.bitrate === 250000 && x.video.fps === 15;
    ok(await until(async () => light(await senders(host.page, host.uid, viewer.uid)) && light(await senders(guest.page, host.uid, viewer.uid)), 15000),
      `a Data saver viewer gets lighter video from the host and the co-host (${JSON.stringify((await senders(host.page, host.uid, viewer.uid))?.video)})`);
    const toGuest = await senders(host.page, host.uid, guest.uid);
    ok(toGuest?.video?.scale === 1 && toGuest.video.bitrate === 600000 && toGuest.video.fps === 30, `the co-host still gets full quality (${JSON.stringify(toGuest?.video)})`);
    ok(toGuest?.audio?.priority === 'high', `audio is sent at high priority (${toGuest?.audio?.priority})`);
    ok((await playing(viewer.page)).length === 2, 'the Data saver viewer still sees both cameras');
    await viewer.page.evaluate(async () => (await import('/legends/js/core/adaptive.js')).adaptive.setChoice('auto'));
    ok(await until(async () => (await senders(host.page, host.uid, viewer.uid))?.video?.bitrate === 600000, 15000), 'back on Automatic: full quality again');
    await viewer.page.screenshot({ path: `${OUT}/perf-live.png` });
    for (const x of P) await x.ctx.close();
  }

  /* ── 8. No sideways overflow, 320–2560 px ── */
  {
    const R = await H.newUser(browser, { name: 'resp' });
    await H.register(R.page, { name: 'Wide Narrow', username: 'widenarrow', email: 'widenarrow@test.dev' });
    const me = await H.uidOf(R.page);
    const routes = ['/home', '/search', '/live-feed', '/create', '/go-live', '/legend/creator0', `/legend/${me}`, '/settings', '/messages', '/notifications', '/post/perf00', '/moments'];
    const problems = [];
    for (const w of [320, 360, 390, 430, 768, 820, 1024, 1280, 1440, 1920, 2560]) {
      await R.page.setViewportSize({ width: w, height: w < 600 ? 780 : w < 1100 ? 1024 : 900 });
      for (const r of routes) {
        await H.go(R.page, r);
        await R.page.waitForTimeout(r === '/home' || r === '/moments' ? 1200 : 700);
        const p = await R.page.evaluate(() => {
          const vw = document.documentElement.clientWidth;
          if (document.scrollingElement.scrollWidth > vw + 1) return `page is ${document.scrollingElement.scrollWidth}px wide`;
          for (const el of document.querySelectorAll('body *')) {
            const b = el.getBoundingClientRect();
            if (!b.width || !b.height || (b.right <= vw + 1 && b.left >= -1)) continue;
            const s = getComputedStyle(el);
            if (s.visibility === 'hidden' || s.display === 'none' || s.opacity === '0' || (s.position === 'fixed' && (b.left >= vw || b.right <= 0))) continue;
            let a = el.parentElement, cut = false;
            while (a && a !== document.body) { const as = getComputedStyle(a); if (as.overflowX !== 'visible') { const ab = a.getBoundingClientRect(); if (ab.right <= vw + 1 && ab.left >= -1) { cut = true; break; } } a = a.parentElement; }
            if (!cut) return `${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} sticks out (${Math.round(b.left)}→${Math.round(b.right)})`;
          }
          return null;
        });
        if (p) problems.push(`${w}px ${r}: ${p}`);
      }
    }
    ok(!problems.length, `no sideways overflow on ${routes.length} screens at 11 widths, 320–2560 px (${problems.slice(0, 4).join('; ') || 'ok'})`);
    await R.ctx.close();
  }

  console.log(`\n${passes} passed, ${fails} failed`);
  await browser.close();
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

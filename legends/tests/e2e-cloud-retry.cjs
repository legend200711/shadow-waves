/**
 * e2e-cloud-retry.cjs — a live that isn't on Cloudflare keeps trying (services/media.js cloudLater), so nobody
 * stays on "Connecting…" or at 12 viewers for the whole live. One viewer's network lets no phone through.
 *   1. switched on while the live runs   2. Cloudflare misses as the host goes live   3. a phone that gave up tries again
 *   4. a guest on stage behind such a network   5. what works is left alone; switched off: nobody asks
 */
const { kit, H, wait, until } = require('./live-mods-kit.cjs');
const { fakeRealtime, keys } = require('./fake-realtime.cjs');
const WORKER = process.env.WORKER_URL || 'http://127.0.0.1:8787';

(async () => {
  const K = await kit(), { ok, section } = K;
  const cf = await fakeRealtime(K.browser, `${H.APP_URL}offline.html`);
  await keys(WORKER, true);
  const [ana, vic, sam] = await Promise.all([['Ana Host', 'anahost'], ['Vic View', 'vicview'], ['Sam Blocked', 'samblocked']].map(a => K.mk(...a)));
  await sam.ctx.addInitScript(() => { // no address of another phone gets in, none of its own gets out
    RTCPeerConnection.prototype.addIceCandidate = async () => {};
    Object.defineProperty(RTCPeerConnection.prototype, 'onicecandidate', { set() {}, get() { return null; } });
  });
  const sw = (mode, hosts = []) => H.adminSet('siteSettings/liveVideo', { mode, hosts, names: [] });
  const fresh = () => Promise.all(K.people.map(async x => { await H.go(x.page, '/home'); await x.page.reload(); await wait(600); }));
  const st = x => x.page.evaluate(() => { const s = (window.__legendsStages || []).filter(s => s.active).at(-1); return s && { sending: s.sending?.id || null, limit: s.limit, tries: s._laterN || 0, conns: Object.fromEntries([...s.conns].map(([u, c]) => [u, `${c.cloud ? 'cloud' : 'phone'}:${c.pc.connectionState}`])) }; });
  const sees = (x, from, way, ms = 40000) => until(async () => (await K.playing(x)).includes(from.uid) && (await st(x)).conns[from.uid] === `${way}:connected`, ms);
  const end = async () => { await ana.page.click('[data-end-live]'); await K.yes(ana); await wait(1000); };
  /** How long a picture is away, once `go` is done: watched every 50 ms on the viewer's phone. */
  const gap = async (x, from, go) => {
    await x.page.evaluate(u => { window.__gap = 0; let last = 0, since = performance.now(); clearInterval(window.__gapT); window.__gapT = setInterval(() => { const v = document.querySelector(`.stage [data-seat="${u}"] > video:not(.tl-blur)`), t = performance.now(); if (v && v.readyState >= 2 && v.currentTime !== last) { last = v.currentTime; since = t; } window.__gap = Math.max(window.__gap, t - since); }, 50); }, from.uid);
    await go(); return x.page.evaluate(() => { clearInterval(window.__gapT); return Math.round(window.__gap); });
  };

  section('1. switched on while the live runs');
  await sw('off'); await fresh(); await K.startLive(ana, 'Before'); await K.join(ana, vic, sam);
  ok(await sees(vic, ana, 'phone') && (await st(vic)).limit === 12, 'Cloudflare off: phone to phone, 12 viewers');
  await wait(6000); ok(!(await K.playing(sam)).length, 'Sam\'s network blocks that: stuck on Connecting…');
  let t = Date.now();
  const away = await gap(vic, ana, async () => {
    await sw('on');
    ok(await sees(sam, ana, 'cloud'), `the owner switches it on: Sam sees Ana, nobody restarted anything (${((Date.now() - t) / 1000).toFixed(1)} s)`);
    ok(await sees(vic, ana, 'cloud'), 'Vic follows');
  });
  ok(away < 5000, `whose picture was away for ${(away / 1000).toFixed(1)} s`);
  ok(await until(async () => (await K.roomDoc(ana)).stageMax === 9 && (await st(vic)).limit === 50, 10000), 'and the live has 50 viewers and nine boxes now');
  await end();

  section('2. Cloudflare misses as the host goes live');
  await fresh(); cf.mode.down = true; await K.startLive(ana, 'A miss'); await K.join(ana, vic, sam);
  ok(await sees(vic, ana, 'phone') && !(await st(ana)).sending, 'phone to phone for now');
  cf.mode.down = false; t = Date.now();
  ok(await sees(sam, ana, 'cloud', 60000) && await sees(vic, ana, 'cloud'), `it answers again: everybody goes over (${((Date.now() - t) / 1000).toFixed(1)} s)`);

  section('3. a phone that gave up');
  await sam.page.evaluate(() => { const s = window.__legendsStages.filter(x => x.active).at(-1); s.cloudOk = false; s.pushPresence(); s.reconcile(); });
  ok(await until(async () => /^phone/.test((await st(sam)).conns[ana.uid] || ''), 5000), 'Sam\'s phone went back to phone to phone, which can\'t work there');
  ok(await sees(sam, ana, 'cloud', 60000), 'it tries Cloudflare again by itself, and has the picture');

  section('4. a guest behind such a network');
  await H.adminPatch(`liveRooms/${ana.uid}`, { seats: { [sam.uid]: { name: 'Sam Blocked', avatar: '', slot: 1, joinedAt: 1, forceMuted: false, forceCamOff: false } } });
  ok(await sees(ana, sam, 'cloud', 60000) && await sees(vic, sam, 'cloud') && await sees(sam, ana, 'cloud'), 'Sam comes on stage: the host, the guest and the viewer see each other');
  await H.adminPatch(`liveRooms/${ana.uid}`, { seats: {} }); await wait(500); await end();

  section('5. left alone');
  await sw('off'); await fresh(); await K.startLive(ana, 'Off'); await K.join(ana, vic);
  await sees(vic, ana, 'phone'); await wait(3000); const n = cf.log.length;
  const asked = []; for (const x of [ana, vic]) x.page.on('request', r => { if (/legends\/rtc/.test(r.url())) asked.push(r.url()); });
  await wait(15000);
  ok(!asked.length && cf.log.length === n && await sees(vic, ana, 'phone', 3000), 'switched off: nobody asks Cloudflare, and the picture stays');
  await end(); await keys(WORKER, false); await cf.close();
  for (const x of K.people) x.page.errors = x.page.errors.filter(e => !/40[39]|502/.test(e)); // the misses made above
  await K.finish('Keeps trying Cloudflare');
})().catch(async e => { console.error('CRASH', e); await keys(WORKER, false).catch(() => {}); process.exit(1); });

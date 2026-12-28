/**
 * e2e-cool.cjs — a live keeps phones cool: nothing blurs the moving video, many cameras send fewer pictures each,
 * and a phone that can't keep up gets (viewer) or sends (host) less, by itself (services/media.js watchStrain).
 */
const { kit, H, wait, until } = require('./live-mods-kit.cjs');
const { fakeRealtime, keys } = require('./fake-realtime.cjs');
const WORKER = process.env.WORKER_URL || 'http://127.0.0.1:8787';

(async () => {
  const K = await kit(), { ok, section } = K;
  const cf = await fakeRealtime(K.browser, `${H.APP_URL}offline.html`); await keys(WORKER, true);
  await H.adminSet('siteSettings/liveVideo', { mode: 'on', hosts: [], names: [] });
  const [ana, vic, sam, gia] = await Promise.all([['Ana Host', 'anahost'], ['Vic Slow', 'vicslow'], ['Sam View', 'samview'], ['Gia Guest', 'giaguest']].map(a => K.mk(...a)));
  // What a phone's browser says when it falls behind.
  for (const x of [ana, vic]) await x.ctx.addInitScript(() => {
    const real = RTCPeerConnection.prototype.getStats; let n = 0;
    RTCPeerConnection.prototype.getStats = async function (...a) {
      const r = await real.apply(this, a); if (!window.__slow) return r;
      n++; const m = new Map(r); m.set('i', { id: 'i', type: 'inbound-rtp', kind: 'video', framesReceived: n * 200, framesDropped: n * 90 });
      if (window.__slow === 'send') { m.delete('i'); m.set('o', { id: 'o', type: 'outbound-rtp', kind: 'video', qualityLimitationReason: 'cpu' }); }
      return m;
    };
  });
  await Promise.all([ana, vic].map(async x => { await H.go(x.page, '/home'); await x.page.reload(); await wait(800); })); // … from the page's first moment
  const st = x => x.page.evaluate(() => { const s = window.__legendsStages.filter(s => s.active).at(-1); return { strained: !!s.strained, lq: !!s.presence().lq, fps: s.sizes()[0].maxFramerate, sent: s.sending?.pc.getSenders().find(q => q.track?.kind === 'video')?.getParameters().encodings[0].maxFramerate, conns: [...s.conns.values()].map(c => `${c.cloud ? 'cloud' : 'phone'}:${c.pc.connectionState}`) }; });

  section('1. on the screen');
  await K.startLive(ana, 'Cool'); await K.join(ana, vic, sam, gia); await K.say(sam, ana, 'hello there');
  await until(async () => (await K.playing(vic)).length === 1, 40000);
  for (const x of [ana, vic]) {
    const blurs = await x.page.evaluate(() => [...document.querySelectorAll('.room, .room *')].filter(e => { const s = getComputedStyle(e); return s.backdropFilter && s.backdropFilter !== 'none'; }).map(e => e.className).slice(0, 5));
    ok(!blurs.length, `${x.name}: nothing blurs the video behind it ${blurs}`);
  }
  for (const x of [ana, vic]) {
    const loops = await until(async () => { const l = await x.page.evaluate(() => document.getAnimations().filter(a => a.effect.getTiming().iterations === Infinity).map(a => `${a.animationName} ${a.effect.target.className?.baseVal ?? a.effect.target.className}`)); return !l.length && 'none'; }, 5000);
    ok(loops === 'none', `${x.name}: nothing on the screen moves for the whole live${loops ? '' : ` (${await x.page.evaluate(() => document.getAnimations().map(a => a.animationName).join())})`}`);
  }
  ok(await vic.page.evaluate(() => !!document.querySelector('.room .df-btn .df-flame')), 'the Daily Flame button is still there');
  await vic.page.screenshot({ path: `${__dirname}/output/cool-room.png` });

  section('2. many cameras');
  ok((await st(ana)).fps === 30, 'one camera: 30 pictures a second');
  const quiet = i => ({ name: `Quiet ${i}`, avatar: '', slot: i, joinedAt: i, forceMuted: false, forceCamOff: false });
  await H.adminPatch(`liveRooms/${ana.uid}`, { seats: { [gia.uid]: quiet(1), q2: quiet(2), q3: quiet(3) } });
  const peers = Object.fromEntries([2, 3].map(i => [`q${i}`, { session: 'x', publish: true, cam: false, mic: false, ts: i }]));
  await fetch(`http://127.0.0.1:9000/legendsMesh/${ana.uid}/peers.json?ns=shadow-nexus-wave-default-rtdb`, { method: 'PATCH', headers: { Authorization: 'Bearer owner' }, body: JSON.stringify(peers) });
  ok(await until(async () => (await st(ana)).sent === 20 && (await st(gia)).sent === 20, 30000), 'four cameras: 20 a second from each');
  await fetch(`http://127.0.0.1:9000/legendsMesh/${ana.uid}/peers.json?ns=shadow-nexus-wave-default-rtdb`, { method: 'PATCH', headers: { Authorization: 'Bearer owner' }, body: JSON.stringify({ q2: null, q3: null }) });
  await H.adminPatch(`liveRooms/${ana.uid}`, { seats: {} });
  ok(await until(async () => (await st(ana)).sent === 30, 20000), 'back to one: 30 again');

  section('3. a phone that can\'t keep up');
  await Promise.all([ana.page.evaluate(() => { window.__slow = 'send'; }), vic.page.evaluate(() => { window.__slow = 'watch'; })]);
  await wait(12000); ok(!(await st(vic)).strained && !(await st(ana)).strained, 'a short moment changes nothing');
  ok(await until(async () => { const s = await st(vic); return s.strained && s.lq; }, 35000), 'half a minute: the viewer\'s phone asks for lighter video');
  ok(await until(async () => (await K.playing(vic)).includes(ana.uid) && (await st(vic)).conns.join() === 'cloud:connected', 20000), 'and has the picture');
  ok(await until(async () => (await st(ana)).sent === 15, 15000), 'the host\'s phone sends 15 a second instead of 30');
  ok(!(await st(sam)).strained && (await K.playing(sam)).includes(ana.uid), 'nobody else is touched');

  section('4. viewers who can\'t use Cloudflare');
  // (Vic's phone is watching through Cloudflare; the two in front of Sam are older apps)
  const base = `http://127.0.0.1:9000/legendsMesh/${ana.uid}/peers.json?ns=shadow-nexus-wave-default-rtdb`, patch = o => fetch(base, { method: 'PATCH', headers: { Authorization: 'Bearer owner' }, body: JSON.stringify(o) });
  const noCloud = x => x.page.evaluate(() => { const s = window.__legendsStages.filter(s => s.active).at(-1); s._laterN = 1; s.cloudOk = false; s.pushPresence(); s.reconcile(); });
  const copies = () => ana.page.evaluate(() => { const s = window.__legendsStages.filter(s => s.active).at(-1); return [...s.conns.values()].map(c => c.pc.getSenders().find(q => q.track?.kind === 'video')?.getParameters().encodings[0]?.maxFramerate); });
  await ana.page.evaluate(() => { window.__slow = null; const s = window.__legendsStages.filter(s => s.active).at(-1); s.easy = () => false; s.tuneSenders(); });
  await noCloud(sam);
  ok(await until(async () => (await copies()).join() === '15', 8000), `the host's phone makes one viewer a copy, a small one (${await copies()})`);
  ok(await until(async () => (await st(sam)).conns.join() === 'cloud:connected', 40000), 'who is back on Cloudflare soon');
  await patch(Object.fromEntries([1, 2, 3, 4].map(i => [`old${i}`, { session: 'x', publish: false, ts: i }])));
  ok(await until(async () => (await copies()).length === 2, 8000), 'four older apps in front: the host\'s phone makes two copies, not four');
  await noCloud(sam); await wait(1500);
  ok(!(await st(sam)).conns.length && (await copies()).length === 2 && await sam.page.evaluate(() => /Trying again/.test(document.querySelector('.stage').innerText)), 'the next one waits, and is told so');
  ok(await until(async () => (await st(sam)).conns.join() === 'cloud:connected' && (await K.playing(sam)).includes(ana.uid), 40000), 'and gets the picture through Cloudflare by itself');
  await patch(Object.fromEntries([1, 2, 3, 4].map(i => [`old${i}`, null])));

  await keys(WORKER, false); await cf.close();
  await K.finish('Cooler lives');
})().catch(async e => { console.error('CRASH', e); await keys(WORKER, false).catch(() => {}); process.exit(1); });

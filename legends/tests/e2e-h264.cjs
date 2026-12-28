/**
 * e2e-h264.cjs — phones that make H.264 with a chip send that to Cloudflare (services/video-type.js); others are left
 * alone, a phone whose H.264 stops goes back to VP8, and who can't show H.264 gets the video phone to phone.
 * The chip is pretended (this browser has none); the H.264 is real. Cloudflare is a stand-in (fake-realtime.cjs).
 */
const { kit, H, wait, until } = require('./live-mods-kit.cjs');
const { fakeRealtime, keys } = require('./fake-realtime.cjs');
const WORKER = process.env.WORKER_URL || 'http://127.0.0.1:8787';

(async () => {
  const K = await kit(), { ok, section } = K;
  const cf = await fakeRealtime(K.browser, `${H.APP_URL}offline.html`); await keys(WORKER, true);
  await H.adminSet('siteSettings/liveVideo', { mode: 'on', hosts: [], names: [] });
  const [ana, vic, old, gia] = await Promise.all([['Ana Host', 'anahost'], ['Vic View', 'vicview'], ['Ola Old', 'olaold'], ['Gia Guest', 'giaguest']].map(a => K.mk(...a)));
  const chip = x => x.ctx.addInitScript(() => {
    navigator.mediaCapabilities.encodingInfo = async c => ({ supported: true, smooth: true, powerEfficient: /264/.test(c.video.contentType) || !!window.__vp8Chip });
  });
  await chip(ana);
  await old.ctx.addInitScript(() => { // a browser that has never heard of H.264
    const real = RTCPeerConnection.prototype.setRemoteDescription;
    RTCPeerConnection.prototype.setRemoteDescription = function (d) { return real.call(this, { type: d.type, sdp: d.sdp.replace(/ H264\/90000/g, ' H999/90000') }); };
  });
  const reload = x => H.go(x.page, '/home').then(() => x.page.reload()).then(() => wait(800));
  await Promise.all([ana, old].map(reload));
  const sends = x => x.page.evaluate(async () => {
    const s = window.__legendsStages.filter(s => s.active).at(-1); if (!s?.sending) return null;
    const st = await s.sending.pc.getStats(); let type = null, sizes = 0;
    st.forEach(r => { if (r.type === 'outbound-rtp' && r.kind === 'video' && r.framesEncoded) { sizes++; type = st.get(r.codecId)?.mimeType; } });
    return { id: s.sending.id, type, sizes };
  });
  const gets = (x, uid) => x.page.evaluate(async u => {
    const c = window.__legendsStages.filter(s => s.active).at(-1)?.conns.get(u); if (!c) return null;
    const st = await c.pc.getStats(); let type = null, shown = 0;
    st.forEach(r => { if (r.type === 'inbound-rtp' && r.kind === 'video') { shown = r.framesDecoded || 0; type = st.get(r.codecId)?.mimeType; } });
    return { cloud: !!c.cloud, type, shown };
  }, uid);
  const comes = async (x, uid, cloud = true) => until(async () => { const a = await gets(x, uid); if (!a || a.cloud !== cloud) return false; await wait(700); const b = await gets(x, uid); return b?.cloud === cloud && b.shown > a.shown && (await K.playing(x)).includes(uid); }, 40000);
  const sendsType = (x, t) => until(async () => { const s = await sends(x); return s?.type === t && s; }, 20000);

  section('1. a phone with an H.264 chip');
  await K.startLive(ana, 'Chip'); await K.join(ana, vic, old, gia);
  const first = await sendsType(ana, 'video/H264');
  ok(!!first, `the host's phone sends H.264 (${JSON.stringify(await sends(ana))})`);
  ok(await comes(vic, ana.uid) && (await gets(vic, ana.uid)).type === 'video/H264', `a viewer sees it through Cloudflare (${JSON.stringify(await gets(vic, ana.uid))})`);
  const offer = cf.log.find(x => x.path === 'tracks/new' && x.body.tracks[0].location === 'local').body.sessionDescription.sdp;
  ok(/a=simulcast:send a;b/.test(offer) && /VP8\/90000/.test(offer), 'still in two sizes, and VP8 stays on the list');
  ok(await comes(gia, ana.uid), 'a second viewer too');

  section('2. a co-host without the chip');
  await H.adminPatch(`liveRooms/${ana.uid}`, { seats: { [gia.uid]: { name: 'Gia Guest', avatar: '', slot: 1 } } });
  ok(!!(await sendsType(gia, 'video/VP8')), 'their phone sends VP8, as before');
  ok(await comes(ana, gia.uid) && await comes(gia, ana.uid) && await comes(vic, gia.uid) && await comes(vic, ana.uid), 'and everybody sees everybody');

  section('3. H.264 that stops');
  await ana.page.click('[data-cam]'); await wait(10000);
  ok((await sends(ana)).id === first.id, 'the camera turned off is not a reason to start over');
  await ana.page.click('[data-cam]'); ok(await comes(vic, ana.uid), 'back on: the picture comes');
  await ana.page.evaluate(async () => {
    const s = window.__legendsStages.filter(s => s.active).at(-1).sending.pc.getSenders().find(s => s.track?.kind === 'video');
    const p = s.getParameters(); p.encodings.forEach(e => { e.active = false; }); await s.setParameters(p);
  });
  const again = await until(async () => { const s = await sends(ana); return s && s.id !== first.id && s.type === 'video/VP8' && s; }, 30000);
  ok(!!again, `no more pictures: the phone goes back to VP8 by itself (${JSON.stringify(await sends(ana))})`);
  ok(await comes(vic, ana.uid) && await comes(gia, ana.uid), 'and the viewer and the co-host see it');
  await wait(10000); ok((await sends(ana)).id === again.id, 'and it stays there');

  section('4. a viewer who can\'t show H.264');
  await ana.page.click('[data-end-live]'); await K.yes(ana); await ana.page.waitForFunction(u => location.hash === `#/legend/${u}`, ana.uid, { timeout: 15000 });
  await Promise.all([vic, old, gia].map(x => H.go(x.page, '/home')));
  await reload(ana); await K.startLive(ana, 'Old viewer'); ok(!!(await sendsType(ana, 'video/H264')), 'a new live: H.264 again');
  await K.join(ana, old, vic);
  ok(await comes(old, ana.uid, false), `gets the picture phone to phone (${JSON.stringify(await gets(old, ana.uid))})`);
  ok(await comes(vic, ana.uid) && (await gets(vic, ana.uid)).type === 'video/H264', 'the others stay on Cloudflare, with H.264');
  await ana.page.click('[data-end-live]'); await K.yes(ana); await ana.page.waitForFunction(u => location.hash === `#/legend/${u}`, ana.uid, { timeout: 15000 });

  section('5. a phone with a chip for both');
  await ana.ctx.addInitScript(() => { window.__vp8Chip = true; }); await reload(ana);
  await K.startLive(ana, 'Both'); ok(!!(await sendsType(ana, 'video/VP8')), 'nothing to gain: VP8, as before');

  await keys(WORKER, false); await cf.close();
  await K.finish('H.264');
})().catch(async e => { console.error('CRASH', e); await keys(WORKER, false).catch(() => {}); process.exit(1); });

/**
 * e2e-net.cjs — a phone on stage with weak internet sends lighter video by itself and keeps its sound, and goes back
 * when the internet is good again (services/media.js watchNet, net-quality.js). The numbers of the browser are made up.
 */
const { kit, H, wait, until } = require('./live-mods-kit.cjs');
const { fakeRealtime, keys } = require('./fake-realtime.cjs');
const WORKER = process.env.WORKER_URL || 'http://127.0.0.1:8787';

(async () => {
  const K = await kit(), { ok, section } = K;
  const [ana, vic] = await Promise.all([['Ana Host', 'anahost'], ['Vic View', 'vicview']].map(a => K.mk(...a)));
  await ana.ctx.addInitScript(() => {
    const real = RTCPeerConnection.prototype.getStats; let n = 0;
    RTCPeerConnection.prototype.getStats = async function (...a) {
      const r = await real.apply(this, a); if (!window.__net) return r;
      n++; const { loss = 0, rtt = 0.05, room = 3e6, held = false } = window.__net;
      return new Map([['o', { id: 'o', ssrc: 7, type: 'outbound-rtp', kind: 'video', packetsSent: n * 1000, framesEncoded: n * 100, qualityLimitationReason: held ? 'bandwidth' : 'none' }],
        ['r', { id: 'r', ssrc: 7, type: 'remote-inbound-rtp', packetsLost: Math.round(n * 1000 * loss) }],
        ['c', { id: 'c', type: 'candidate-pair', nominated: true, state: 'succeeded', currentRoundTripTime: rtt, availableOutgoingBitrate: room }]]);
    };
    window.__net = {};
    const link = new EventTarget(); Object.assign(link, { type: 'wifi', effectiveType: '4g', downlink: 10, rtt: 50, saveData: false });
    Object.defineProperty(navigator, 'connection', { get: () => link });
  });
  await H.go(ana.page, '/home'); await ana.page.reload(); await wait(800);
  const st = () => ana.page.evaluate(() => {
    const s = window.__legendsStages.filter(s => s.active).at(-1), pcs = s.sending ? [s.sending.pc] : [...s.conns.values()].map(c => c.pc);
    const of = k => pcs.flatMap(p => p.getSenders()).filter(x => x.track?.kind === k).map(x => x.getParameters().encodings);
    const row = e => [e.maxBitrate, e.maxFramerate, e.scaleResolutionDownBy];
    // The stand-in for Cloudflare takes one size only: the first is read from the sender, the second is what it would be told.
    return { net: s.net, cloud: !!s.sending, video: [...(of('video')[0] || []).map(row), ...(s.sending && of('video')[0]?.length === 1 ? [row(s.sizes()[1])] : [])], sound: of('audio')[0]?.[0].maxBitrate, dot: document.querySelector(`[data-seat="${s.me}"] [data-net]`)?.dataset.net };
  });
  const net = v => ana.page.evaluate(x => { window.__net = x; }, v);
  const becomes = async (want, ms) => { const x = await until(async () => { const s = await st(); return JSON.stringify([s.net, s.video, s.sound]) === JSON.stringify(want) ? s : null; }, ms); if (!x) console.log('  now', JSON.stringify(await st())); return x; };

  section('1. phone to phone');
  await H.adminSet('siteSettings/liveVideo', { mode: 'off', hosts: [], names: [] });
  await K.startLive(ana, 'Net'); await K.join(ana, vic); await until(async () => (await K.playing(vic)).includes(ana.uid), 40000);
  ok(await becomes(['good', [[600000, 30, 1]], 40000], 15000), 'good internet: everything as before');
  await net({ held: true, room: 120000, rtt: 0.4 });
  const b = await becomes(['bad', [[120000, 12, 2]], 24000], 25000);
  ok(b && !b.cloud, '3G: the smallest picture, and the voice keeps its share');
  ok(b?.dot === 'poor', `their own box says weak connection (${b?.dot})`);
  ok(await ana.page.locator('.toast', { hasText: 'Your internet is slow' }).count() === 1, 'they are told, once');
  await ana.page.screenshot({ path: `${__dirname}/output/net-bad.png` });
  ok((await K.playing(vic)).includes(ana.uid), 'the viewer still has the picture');
  await net({}); ok(await becomes(['good', [[600000, 30, 1]], 40000], 60000), 'good again: back to the full picture by itself');
  await ana.page.click('[data-end-live]'); await K.yes(ana); await ana.page.waitForFunction(u => location.hash === `#/legend/${u}`, ana.uid, { timeout: 15000 }); await H.go(vic.page, '/home');

  section('2. through Cloudflare');
  const cf = await fakeRealtime(K.browser, `${H.APP_URL}offline.html`); await keys(WORKER, true);
  await H.adminSet('siteSettings/liveVideo', { mode: 'on', hosts: [], names: [] });
  await ana.page.reload(); await vic.page.reload(); await wait(800);
  await K.startLive(ana, 'Net 2'); await K.join(ana, vic); await until(async () => (await K.playing(vic)).includes(ana.uid), 40000);
  const g = await becomes(['good', [[600000, 30, 1], [150000, 15, 2]], 40000], 15000); ok(g?.cloud, 'good internet: both sizes as before');
  await net({ held: true, room: 400000 }); ok(await becomes(['weak', [[250000, 20, 1], [120000, 15, 2]], 40000], 25000), 'a weak 4G: both sizes lighter, the voice untouched');
  await net({ loss: 0.25 }); ok(await becomes(['bad', [[120000, 12, 2], [70000, 12, 4]], 24000], 25000), 'lost packets: lighter still');
  ok((await K.playing(vic)).includes(ana.uid), 'the viewer still has the picture');
  // Wi-Fi → mobile data while the connection is broken: made again at once, not after the usual wait.
  const calls = await ana.page.evaluate(async () => {
    const s = window.__legendsStages.filter(s => s.active).at(-1); let n = 0; const a = s.restartCloud; s.restartCloud = function () { n++; return a.call(this); };
    navigator.connection.type = 'cellular'; navigator.connection.dispatchEvent(new Event('change')); navigator.connection.dispatchEvent(new Event('change'));
    await new Promise(r => setTimeout(r, 4200)); return n;
  });
  ok(calls === 2 && (await K.playing(vic)).includes(ana.uid), `Wi-Fi to mobile data: looked at twice, and what works is left alone (${calls})`);
  await keys(WORKER, false); await cf.close();
  await K.finish('Weak internet');
})().catch(async e => { console.error('CRASH', e); await keys(WORKER, false).catch(() => {}); process.exit(1); });

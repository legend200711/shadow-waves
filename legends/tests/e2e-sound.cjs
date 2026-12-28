/**
 * e2e-sound.cjs — ⋯ → Sound: voice or music for the microphone of whoever is on stage (services/sound.js), through
 * Cloudflare (stand-in: fake-realtime.cjs) and phone to phone.
 */
const { kit, H, wait, until } = require('./live-mods-kit.cjs');
const { fakeRealtime, keys } = require('./fake-realtime.cjs');
const WORKER = process.env.WORKER_URL || 'http://127.0.0.1:8787';

(async () => {
  const K = await kit(), { ok, section } = K;
  const [ana, vic, gia] = await Promise.all([['Ana Host', 'anahost'], ['Vic View', 'vicview'], ['Gia Guest', 'giaguest']].map(a => K.mk(...a)));
  const mic = x => x.page.evaluate(() => {
    const s = window.__legendsStages.filter(s => s.active).at(-1), t = s.local.audio, g = t.getSettings();
    const senders = [...[...s.conns.values()].flatMap(c => c.pc.getSenders()), ...(s.sending?.pc.getSenders() || [])].filter(x => x.track?.kind === 'audio');
    return { id: t.id, live: t.readyState, on: t.enabled, echo: g.echoCancellation, noise: g.noiseSuppression, level: g.autoGainControl, sends: senders.length, all: senders.every(x => x.track === t), rate: senders.map(x => x.getParameters().encodings[0].maxBitrate), tracks: s.local.stream.getAudioTracks().length };
  });
  const hears = async (x, uid) => { const n = () => x.page.evaluate(async u => { const c = window.__legendsStages.filter(s => s.active).at(-1)?.conns.get(u); let b = 0; if (c) (await c.pc.getStats()).forEach(r => { if (r.type === 'inbound-rtp' && r.kind === 'audio') b += r.bytesReceived; }); return b; }, uid); return until(async () => { const a = await n(); await wait(800); return a > 0 && (await n()) > a; }, 25000); };
  const open = async x => { await x.page.click('button[aria-label="More"]'); await x.page.locator('.action-item', { hasText: 'Sound' }).click(); await x.page.waitForSelector('[data-sound="music"]'); };
  const choose = async (x, m) => { await open(x); await x.page.click(`[data-sound="${m}"]`); await x.page.waitForSelector(`[data-sound="${m}"][aria-checked="true"]:not([disabled])`); };
  const end = async () => { await ana.page.click('[data-end-live]'); await K.yes(ana); await ana.page.waitForFunction(u => location.hash === `#/legend/${u}`, ana.uid, { timeout: 15000 }); await H.go(vic.page, '/home'); };

  section('1. phone to phone');
  await K.startLive(ana, 'Sound'); await K.join(ana, vic); ok(await hears(vic, ana.uid), 'a viewer hears the host');
  const a = await mic(ana);
  ok(a.echo && a.noise && a.level, `voice to begin with: echo and background noise are taken out (${JSON.stringify(a)})`);
  await vic.page.click('button[aria-label="More"]'); ok(!(await vic.page.locator('.action-item', { hasText: 'Sound' }).count()), 'a viewer has no microphone to choose for'); await K.closeSheets(vic);
  await choose(ana, 'music'); await ana.page.screenshot({ path: `${__dirname}/output/sound-sheet.png` });
  const b = await mic(ana);
  ok(b.echo && !b.noise && !b.level, `music: the noise filter and the levelling are off, echo removal stays (${JSON.stringify(b)})`);
  ok(b.live === 'live' && b.id !== a.id && b.tracks === 1 && b.sends > 0 && b.all, 'the new microphone took the old one\'s place, once');
  ok(await until(async () => (await mic(ana)).rate.every(r => r === 96000), 5000), 'with room for music');
  ok(await hears(vic, ana.uid), 'the viewer still hears the host');
  await K.closeSheets(ana);
  await ana.page.evaluate(() => window.__legendsStages.filter(s => s.active).at(-1).setMic(false)); await choose(ana, 'voice');
  const c = await mic(ana); ok(c.noise && !c.on, 'changing it with the microphone off doesn\'t switch it on');
  await K.closeSheets(ana); await ana.page.evaluate(() => window.__legendsStages.filter(s => s.active).at(-1).setMic(true));
  await ana.page.evaluate(() => { const m = navigator.mediaDevices, real = m.getUserMedia.bind(m); window.__real = real; m.getUserMedia = c => (c.audio.noiseSuppression === false ? Promise.reject(new Error('busy')) : real(c)); });
  await open(ana); await ana.page.click('[data-sound="music"]'); await ana.page.waitForSelector('[data-sound="voice"][aria-checked="true"]:not([disabled])');
  const d = await mic(ana); ok(d.live === 'live' && d.on && d.noise && d.all && await hears(vic, ana.uid), 'a phone that can\'t: voice goes on, and is heard');
  await ana.page.evaluate(() => { navigator.mediaDevices.getUserMedia = window.__real; });
  await ana.page.click('[data-sound="music"]'); await ana.page.waitForSelector('[data-sound="music"][aria-checked="true"]:not([disabled])'); await K.closeSheets(ana);
  await end();

  section('2. through Cloudflare');
  const cf = await fakeRealtime(K.browser, `${H.APP_URL}offline.html`); await keys(WORKER, true); await H.adminSet('siteSettings/liveVideo', { mode: 'on', hosts: [], names: [] });
  await Promise.all([ana, vic, gia].map(async x => { await H.go(x.page, '/home'); await x.page.reload(); await wait(800); }));
  await K.startLive(ana, 'Again'); await K.join(ana, vic, gia); ok(await hears(vic, ana.uid), 'heard through Cloudflare');
  const e = await mic(ana); ok(!e.noise && e.echo && e.rate.every(r => r === 96000), 'the choice is kept for the next live');
  await choose(ana, 'voice'); const f = await mic(ana);
  ok(f.noise && f.all && f.sends === 1 && f.id !== e.id && await hears(vic, ana.uid), `changed there too, and still heard (${JSON.stringify(f)})`);
  await K.closeSheets(ana);
  await H.adminPatch(`liveRooms/${ana.uid}`, { seats: { [gia.uid]: { name: 'Gia Guest', avatar: '', slot: 1 } } });
  ok(await hears(ana, gia.uid), 'a co-host is heard'); await choose(gia, 'music');
  ok(!(await mic(gia)).noise && (await mic(ana)).noise && await hears(ana, gia.uid), 'and chooses for their own phone only');

  section('3. nobody twice');
  ok((await ana.page.$$eval('body > audio', l => l.map(a => a.srcObject?.getAudioTracks()[0]?.id))).every((id, i, l) => id && l.indexOf(id) === i), 'each voice plays once');
  await keys(WORKER, false); await cf.close();
  await K.finish('Sound');
})().catch(async e => { console.error('CRASH', e); await keys(WORKER, false).catch(() => {}); process.exit(1); });

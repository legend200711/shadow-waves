/**
 * e2e-nine-boxes.cjs — nine boxes on stage while the live goes through Cloudflare (shared/live-video.js CLOUD_STAGE),
 * with a stand-in for Cloudflare (fake-realtime.cjs), the emulators and the local Worker.
 *
 *   1. a host whose lives go phone to phone still has six boxes
 *   2. through Cloudflare: guests 6 to 8 get on stage the three usual ways, a ninth guest doesn't
 *   3. a viewer sees and hears all the real cameras, and nobody sends to anybody but Cloudflare
 *   4. every layout with 7, 8 and 9 people, on phones, a phone lying down, a tablet and a computer
 *   5. a battle on a full stage: six battle, three sit small below
 *   6. Cloudflare is switched off, or the rules aren't published yet: nobody is thrown off, nobody new comes
 */
const { kit, H, wait, until } = require('./live-mods-kit.cjs');
const { fakeRealtime, keys } = require('./fake-realtime.cjs');
const { frames, edgesOk } = require('./stage-check.cjs');
const WORKER = process.env.WORKER_URL || 'http://127.0.0.1:8787';
const LAYOUTS = ['auto', 'side', 'grid2', 'grid3', 'host', 'grid', 'spotlight'];
const SCREENS = [[320, 568], [360, 740], [390, 844], [430, 932], [844, 390], [820, 1180], [1366, 768]];

(async () => {
  const K = await kit(), { ok, section } = K;
  await fakeRealtime(K.browser, `${H.APP_URL}offline.html`);
  // Five real phones; the other places are taken by people whose camera is off.
  const [ana, gus, zoe, kai, vic] = await Promise.all([['Ana Live', 'analive'], ['Gus Guest', 'gusguest'], ['Zoe Guest', 'zoeguest'], ['Kai Guest', 'kaiguest'], ['Vic View', 'vicview']].map(a => K.mk(...a)));
  const sw = (mode, hosts = []) => H.adminSet('siteSettings/liveVideo', { mode, hosts, names: [] });
  const room = () => K.roomDoc(ana), seats = async () => (await room()).seats || {}, count = async () => Object.keys(await seats()).length;
  const fill = (n, from = 1) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`quiet${from + i}`, { name: `Quiet ${from + i}`, avatar: '', slot: from + i, joinedAt: 1000 + i, forceMuted: false, forceCamOff: false }]));
  const set = s => H.adminPatch(`liveRooms/${ana.uid}`, { seats: s });
  const st = x => x.page.evaluate(() => { const s = (window.__legendsStages || []).filter(x => x.active).at(-1); return s && { sending: !!s.sending, conns: Object.fromEntries([...s.conns].map(([u, c]) => [u, `${c.cloud ? 'cloud' : 'phone'}:${c.pc.connectionState}`])) }; });
  const boxes = x => x.page.evaluate(() => [...document.querySelectorAll('.stage .tile-live')].map(t => t.dataset.seat));
  const sees = (x, uids, ms = 30000) => until(async () => { const s = await st(x), p = await K.playing(x); return uids.every(u => p.includes(u) && (u === x.uid || s.conns[u] === 'cloud:connected')); }, ms);
  const sheet = async () => { await K.closeSheets(ana); await ana.page.click('[data-invite]'); await ana.page.waitForSelector('.sheet-tall .notice.info'); return K.text(ana, '.sheet-tall'); };
  const requestAndAccept = async x => { await x.page.click('[data-request-seat]'); await sheet(); await ana.page.click(`[data-accept-request="${x.uid}"]`, { timeout: 15000 }); const on = await until(async () => (await seats())[x.uid], 9000); await K.closeSheets(ana); return on; };

  section('1. phone to phone');
  await keys(WORKER, true); await sw('test', [gus.uid]);
  await K.startLive(ana, 'Six boxes'); await K.join(ana, gus, vic);
  await set(fill(5));
  ok(await until(async () => (await boxes(vic)).length === 6), 'six people on stage');
  ok(/6 of 6 positions filled/.test(await sheet()) && (await room()).stageMax !== 9, 'and that is full, for a host who isn\'t trying Cloudflare');
  await K.closeSheets(ana);
  ok(await until(() => gus.page.isDisabled('[data-request-seat]'), 6000), 'a viewer can\'t ask for a seventh box');
  await ana.page.click('[data-end-live]'); await K.yes(ana); await ana.page.waitForFunction(u => location.hash === `#/legend/${u}`, ana.uid, { timeout: 15000 });

  section('2. through Cloudflare');
  await sw('test', [ana.uid]);
  await K.startLive(ana, 'Nine boxes');
  ok(await until(async () => (await st(ana)).sending && (await room()).stageMax === 9, 20000), 'the host\'s camera goes through Cloudflare: the live has nine boxes');
  await K.join(ana, gus, zoe, kai, vic);
  await set(fill(5));
  await until(async () => (await boxes(ana)).length === 6);
  ok(/up to 9/.test(await sheet()) && /6 of 9 positions filled/.test(await sheet()), 'the host reads 6 of 9'); await K.closeSheets(ana);
  const g = await requestAndAccept(gus);
  ok(g?.slot === 6, `a seventh person asks and is let on stage (place ${g?.slot})`);
  await sheet(); await ana.page.click(`[data-invite-user="${zoe.uid}"]`); await K.closeSheets(ana); await zoe.page.click('[data-accept]');
  ok(await until(async () => (await seats())[zoe.uid]?.slot === 7), 'an eighth is invited and accepts');
  await K.addMod(ana, vic, { all: true }); await K.closeSheets(ana);
  await kai.page.click('[data-request-seat]'); await until(async () => (await H.adminGet(`liveRooms/${ana.uid}/invites/${kai.uid}`))?.status === 'pending');
  const r = await K.server(vic, ana, 'approve', { uid: kai.uid });
  ok(r.ok && (await seats())[kai.uid]?.slot === 8, `a moderator lets the ninth in (${r.status} ${r.error || ''})`);
  ok(await count() === 8 && await until(() => vic.page.isDisabled('[data-request-seat]'), 6000), 'nine on stage: full');
  const past = await K.direct(ana, 'await fb.updateDoc(fb.doc(db, "liveRooms", args.h), { "seats.tenth": { name: "Ten", slot: 9 } })', { h: ana.uid });
  ok(past === 'permission-denied', `a changed app can't add a tenth (${past})`);

  section('3. picture and sound');
  const real = [ana.uid, gus.uid, zoe.uid, kai.uid];
  ok(await sees(vic, real), 'the viewer sees all four cameras through Cloudflare');
  ok((await Promise.all([ana, gus, zoe, kai].map(x => sees(x, real)))).every(Boolean), 'everybody with a camera sees the others through Cloudflare');
  ok((await boxes(vic)).length === 9 && (await boxes(gus)).length === 9, 'nine boxes on a viewer\'s and a guest\'s screen');
  const sent = await kai.page.evaluate(() => { const s = window.__legendsStages.filter(x => x.active).at(-1); s.tuneSenders(); return s.sending.pc.getSenders().find(x => x.track?.kind === 'video').getParameters().encodings.map(e => e.maxBitrate); });
  console.log(`   sizes sent with four cameras: ${sent}`);

  section('4. layouts');
  const shape = async (x, w, h) => { await x.page.setViewportSize({ width: w, height: h }); await wait(120); const f = await frames(x.page); return { f, bad: [...f.problems.filter(p => !/^Quiet no video/.test(p)), ...edgesOk(f)], min: f.tiles.map(t => Math.round(Math.min(t.r.width, t.r.height))).sort((a, b) => a - b)[0] }; };
  const everyone = { ...fill(5), ...Object.fromEntries([[gus, 6], [zoe, 7], [kai, 8]].map(([x, slot]) => [x.uid, { name: x.name, avatar: '', slot, joinedAt: 2000 + slot, forceMuted: false, forceCamOff: false }])) };
  for (const n of [7, 8, 9]) {
    await set(Object.fromEntries(Object.entries(everyone).slice(9 - n)));
    await until(async () => (await boxes(vic)).length === n); await sees(vic, real);
    for (const key of LAYOUTS) {
      await H.adminPatch(`liveRooms/${ana.uid}`, { layout: key }); await until(() => vic.page.evaluate(k => document.querySelector('.stage')?.dataset.layout === k, key));
      const wrong = [], small = [];
      for (const [w, h] of SCREENS) {
        const s = await shape(vic, w, h);
        if (s.f.n !== n) wrong.push(`${w}×${h}: ${s.f.n} boxes`);
        if (s.bad.length) wrong.push(`${w}×${h}: ${s.bad.slice(0, 3).join('; ')}`);
        if (s.min < 40) wrong.push(`${w}×${h}: a box of only ${s.min} px`);
        small.push(`${w}×${h} [${s.f.perRow}] ${s.min}`);
        if (n === 9 && (w === 390 || w === 1366 || w === 844)) await vic.page.screenshot({ path: `${__dirname}/output/nine-${key}-${w}.png` });
      }
      if (n === 9 && key === 'auto') ok(small.every(x => /\[3,3,3\]/.test(x) || /^(320×568|844×390) /.test(x)), 'nine people, Auto: three by three, except where that makes people much smaller (a very small phone, a phone lying down)');
      ok(!wrong.length, `${n} people, ${key}: everyone in view on ${SCREENS.length} screens${wrong.length ? ` — ${wrong.join(' | ')}` : ''}`);
      console.log(`   smallest side: ${small.join(', ')}`);
    }
  }
  await H.adminPatch(`liveRooms/${ana.uid}`, { layout: 'auto' });
  const hostView = await shape(ana, 390, 844); await ana.page.screenshot({ path: `${__dirname}/output/nine-host.png` });
  ok(hostView.f.n === 9 && !hostView.bad.length, `the host's own screen, with the buttons and the layout picker: all nine in view${hostView.bad.length ? ` — ${hostView.bad.slice(0, 4).join('; ')}` : ''}`);
  await vic.page.setViewportSize({ width: 412, height: 915 });

  section('5. a battle on a full stage');
  const b = await K.direct(ana, `const SB = await import('/legends/js/services/battle-session.js'); const r = args.people;
    await SB.startStageBattle({ hostUid: args.h, format: 'ffa', teamOf: SB.defaultTeams('ffa', r), people: r, durationSec: 60 });`,
    { h: ana.uid, people: [{ uid: ana.uid, name: 'Ana Live', avatar: '' }, ...Object.entries(await seats()).sort(([, x], [, y]) => x.slot - y.slot).map(([uid, s]) => ({ uid, name: s.name, avatar: '' }))] });
  ok(b === 'ok' && await until(() => vic.page.evaluate(() => document.querySelectorAll('.stage .tile-live.sb-bench').length === 3 && document.querySelectorAll('.stage .tile-live').length === 9), 12000), `a free-for-all: six battle, three sit small below (${b})`);
  for (const [w, h] of [[360, 740], [844, 390]]) { const s = await shape(vic, w, h); ok(!s.bad.length, `… all in view on ${w}×${h}${s.bad.length ? ` — ${s.bad.slice(0, 4).join('; ')}` : ''}`); }
  await vic.page.screenshot({ path: `${__dirname}/output/nine-battle.png` });
  await vic.page.setViewportSize({ width: 412, height: 915 });
  await H.adminPatch(`liveRooms/${ana.uid}`, { battleId: null, battleKind: null });

  section('6. switched off during the live');
  await sw('off');
  const edit = await K.direct(ana, 'await fb.updateDoc(fb.doc(db, "liveRooms", args.h), { title: "Still nine" })', { h: ana.uid });
  ok(edit === 'ok' && await count() === 8, 'nobody is thrown off, and the host\'s app goes on working');
  await gus.page.click('[data-leave-stage]');
  ok(await until(async () => !(await seats())[gus.uid]), 'a guest leaves');
  await wait(800); await K.forget(ana);
  if (await until(() => gus.page.isEnabled('[data-request-seat]'), 6000)) await requestAndAccept(gus);
  ok(!(await seats())[gus.uid] && await K.told(ana, 'publish the new Firebase rules'), 'nobody new comes past six when the database refuses, and the host is told why');
  await K.finish('Nine boxes');
})().catch(e => { console.error('CRASH', e); process.exit(1); });

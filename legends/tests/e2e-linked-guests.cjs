/**
 * e2e-linked-guests.cjs — Host vs Host with guests: both lives show the guests of both hosts
 * (shared/live-video.js guestsShown, ui/live-link.js, ui/battle-ui.js).
 *   0. who is shown (the rule by itself)
 *   1. a battle between two lives, phone to phone: everyone sees and hears both guests, each under their own host
 *   2. only their own host manages a guest; muted or camera off holds in both lives
 *   3. a third guest isn't shown on the other live; every battle layout on four screens
 *   4. a guest leaves and another comes, the hosts' connection stays; co-hosting after the battle; unlinking
 *   5. both hosts through Cloudflare (a stand-in): four guests each, ten cameras
 */
const { kit, H, link, wait, until } = require('./live-mods-kit.cjs');
const { fakeRealtime, keys } = require('./fake-realtime.cjs');
const { frames, edgesOk } = require('./stage-check.cjs');
const WORKER = process.env.WORKER_URL || 'http://127.0.0.1:8787';
const BATTLE = ['split', 'stack', 'leader', 'pip-me', 'pip-them', 'faceoff', 'cinema'];

(async () => {
  const V = await import('../shared/live-video.js');
  const K = await kit(), { ok, section } = K;

  section('0. the rule');
  const seatsOf = (n, p) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${p}${i + 1}`, { slot: i + 1, name: `${p}${i + 1}` }]));
  const R = (id, n, max = 6) => ({ hostId: id, seats: seatsOf(n, id), stageMax: max }), who = (a, b) => V.guestsShown(a, b).map(g => g.uid).join();
  ok(who(R('b', 5), R('a', 0)) === 'b1,b2' && who(R('b', 5, 9), R('a', 0)) === 'b1,b2' && who(R('b', 5), R('a', 0, 9)) === 'b1,b2', 'two, unless both are on Cloudflare');
  ok(who(R('b', 6, 9), R('a', 4, 9)) === 'b1,b2,b3,b4', 'four when both are');
  ok(V.guestsShown(R('b', 8, 9), R('a', 6, 9)).length === 2 && V.guestsShown(R('b', 8, 9), R('a', 8, 9)).length === 0, 'never more than ten cameras: this live\'s own people first');
  ok(!V.guestsShown(null, R('a', 1)).length && who({ ...R('b', 0), seats: { a: { slot: 1 }, a1: { slot: 2 }, x: { slot: 3, name: 'X' } } }, R('a', 1)) === 'x', 'nobody twice');

  const [ana, ben, gia, bob, vic, val] = await Promise.all([['Ana Host', 'anahost'], ['Ben Host', 'benhost'], ['Gia Guest', 'giaguest'], ['Bob Guest', 'bobguest'], ['Vic View', 'vicview'], ['Val View', 'valview']].map(a => K.mk(...a)));
  const all = [ana, ben, gia, bob, vic, val], aSide = [ana, gia, vic], bSide = [ben, bob, val];
  const seat = (x, slot, more = {}) => ({ [x.uid]: { name: x.name, avatar: '', slot, joinedAt: 1000 + slot, forceMuted: false, forceCamOff: false, ...more } });
  const quiet = (p, from, to) => Object.fromEntries(Array.from({ length: to - from + 1 }, (_, i) => [`${p}quiet${from + i}`, { name: `Quiet ${from + i}`, avatar: '', slot: from + i, joinedAt: 2000 + i, forceMuted: false, forceCamOff: false }]));
  const set = (host, seats) => H.adminPatch(`liveRooms/${host.uid}`, { seats });
  const boxes = x => x.page.evaluate(() => [...document.querySelectorAll('.stage .tile-live')].map(t => t.dataset.seat));
  const sees = (x, people, ms = 60000) => until(async () => { const p = await K.playing(x); return people.every(y => p.includes(y.uid)); }, ms);
  /** Voices really playing on this phone, by the person's box: tracks heard, without its own. */
  const hears = x => x.page.evaluate(() => [...document.querySelectorAll('audio')].filter(a => a.srcObject?.getAudioTracks().some(t => t.readyState === 'live') && !a.paused).length);
  const everyoneSees = async people => (await Promise.all(all.map(async x => (await sees(x, people)) ? '' : `${x.name} plays ${(await K.playing(x)).length}`))).filter(Boolean).join(', ');
  async function battle() {
    const id = await K.direct(ana, `const Bt = await import('/legends/js/services/battles.js'); const r = await fb.getDoc(fb.doc(db, 'liveRooms', args.b)); await Bt.challenge(L.normalizeRoom(r.id, r.data()), 300);`, { b: ben.uid });
    if (id !== 'ok') console.log('   challenge:', id);
    await ben.page.click('[data-accept-battle]:not([disabled])', { timeout: 15000 });
    const on = await until(async () => { const [a, b] = await Promise.all([K.roomDoc(ana), K.roomDoc(ben)]); return a.battleId && a.battleId === b.battleId && a.battleId; }, 15000);
    await until(async () => (await Promise.all(all.map(x => x.page.evaluate(() => !!document.querySelector('.stage.dueling') && !document.querySelector('[data-prep-count]'))))).every(Boolean), 30000);
    return on;
  }
  /** Each guest under the right half, in their side's colour. */
  const sided = (f, own) => { const mid = (Math.min(...f.tiles.map(t => t.r.left)) + Math.max(...f.tiles.map(t => t.r.right))) / 2;
    return f.tiles.filter(t => t.bench).every(t => { const c = (t.r.left + t.r.right) / 2, left = own.includes(t.uid); return (left ? c < mid + 1 : c > mid - 1) && t.info.teamColor.toLowerCase() === (left ? '#3aa0ff' : '#b06bff'); }); };
  // (Face-off and Cinema keep their shape on a small screen: margins at the sides are theirs.)
  const shape = async (x, w, h, margins = false) => { await x.page.setViewportSize({ width: w, height: h }); await wait(150); const f = await frames(x.page); return { f, bad: [...f.problems.filter(p => !/^Quiet no video/.test(p)), ...edgesOk(f)].filter(p => !(margins && /^stage .* wide$/.test(p))), min: Math.round(Math.min(...f.tiles.map(t => Math.min(t.r.width, t.r.height)))) }; };
  async function layouts(label, x, own, n) {
    for (const key of BATTLE) {
      await H.adminPatch(`liveRooms/${ana.uid}`, { battleLayout: key }); await until(() => x.page.evaluate(k => document.querySelector('.stage')?.dataset.battleLayout === k, key));
      const wrong = [], sizes = [];
      for (const [w, h] of [[320, 568], [390, 844], [844, 390], [1366, 768]]) {
        const s = await shape(x, w, h, ['faceoff', 'cinema'].includes(key)), main = s.f.tiles.filter(t => !t.bench), big = Math.min(...main.map(t => t.r.width * t.r.height)), small = Math.max(0, ...s.f.tiles.filter(t => t.bench).map(t => t.r.width * t.r.height));
        if (s.f.n !== n) wrong.push(`${w}: ${s.f.n} boxes`);
        if (s.bad.length) wrong.push(`${w}: ${s.bad.slice(0, 3).join('; ')}`);
        if (!sided(s.f, own)) wrong.push(`${w}: a guest on the wrong side`);
        if (s.min < 36) wrong.push(`${w}: a box of ${s.min} px`);
        const cut = await x.page.evaluate(() => [...document.querySelectorAll('.stage .tile-live .tl-ph .av')].filter(v => { const r = v.getBoundingClientRect(), t = v.closest('.tile-live').getBoundingClientRect(); return r.left < t.left - 1 || r.right > t.right + 1; }).length);
        if (cut) wrong.push(`${w}: ${cut} photos cut off`);
        if (key === 'split' && small >= big) wrong.push(`${w}: a guest as big as a host`);
        sizes.push(`${w} hosts ${main.map(t => `${Math.round(t.r.width)}×${Math.round(t.r.height)}`).join('+')} guests ${s.f.tiles.filter(t => t.bench).map(t => `${Math.round(t.r.width)}×${Math.round(t.r.height)}`)[0]}`);
        if (key === 'split') await x.page.screenshot({ path: `${__dirname}/output/linked-${n}-${w}.png` });
      }
      ok(!wrong.length, `${label}, ${key}: everyone in view, each guest under their own host${wrong.length ? ` — ${wrong.join(' | ')}` : ''}`);
      if (key === 'split') console.log(`   ${sizes.join(', ')}`);
    }
    await H.adminPatch(`liveRooms/${ana.uid}`, { battleLayout: 'split' }); await x.page.setViewportSize({ width: 412, height: 915 });
  }

  section('1. a battle, phone to phone');
  await Promise.all([K.startLive(ana, 'Ana live'), K.startLive(ben, 'Ben live')]);
  await Promise.all([K.join(ana, gia, vic), K.join(ben, bob, val)]);
  await Promise.all([set(ana, seat(gia, 1)), set(ben, seat(bob, 1))]);
  ok(await sees(vic, [ana, gia]) && await sees(val, [ben, bob]) && (await boxes(vic)).length === 2, 'two lives, each with a guest; nothing shared yet');
  ok(await battle(), 'Ana challenges Ben, Ben accepts');
  const miss = await everyoneSees([ana, ben, gia, bob]);
  ok(!miss, `both hosts, both guests and both viewers see all four cameras ${miss}`);
  const heard = await until(async () => { const n = await Promise.all(all.map(hears)); return n.join() === '3,3,3,3,4,4' && n; }, 15000) || await Promise.all(all.map(hears));
  ok(heard.join() === '3,3,3,3,4,4', `and hear everyone else (${heard})`);
  for (const [x, own, left] of [[vic, [gia.uid], ana], [val, [bob.uid], ben], [ben, [bob.uid], ben]]) { const f = await frames(x.page); ok(sided(f, own) && f.tiles[0].uid === left.uid && f.n === 4, `${x.name}: ${left.name} and their guest on the left, the others on the right`); }
  const kept = await link(ana.page, ben.uid, ben.uid);

  section('2. whose guest');
  ok(await K.has(ana, `[data-manage="${gia.uid}"]`) && !await K.has(ana, `[data-manage="${bob.uid}"]`) && !await K.has(ben, `[data-manage="${gia.uid}"]`), 'each host has buttons for their own guest only');
  ok(await K.direct(ben, 'await fb.updateDoc(fb.doc(db, "liveRooms", args.h), { [`seats.${args.g}.forceMuted`]: true })', { h: ana.uid, g: gia.uid }) === 'permission-denied', 'and the database refuses the other host');
  await set(ana, seat(gia, 1, { forceMuted: true, forceCamOff: true }));
  const state = (x, uid) => x.page.evaluate(u => { const t = document.querySelector(`.stage [data-seat="${u}"]`); return `${t?.querySelector('.tl-mic')?.dataset.micState} ${t?.querySelector('.tl-cam')?.dataset.camState} ${!!t?.querySelector(':scope > video')}`; }, uid);
  ok(await until(async () => await state(val, gia.uid) === 'muted blocked false' && await hears(val) === 3), `Ana mutes Gia and turns the camera off: also on Ben's live (${await state(val, gia.uid)}, ${await hears(val)} heard)`);
  await set(ana, seat(gia, 1)); await wait(500);
  await gia.page.evaluate(async () => { const s = window.__legendsStages.filter(x => x.active && x.publishing).at(-1); await s.setMic(true); await s.setCam(true); });
  ok(await sees(val, [gia]), 'allowed again: back on both');
  ok(!await K.has(vic, `[data-seat="${bob.uid}"] [data-battle-flame]`), 'guests have no tap button: only the hosts score');

  section('3. more guests, and the layouts');
  await layouts('one guest each', vic, [gia.uid], 4);
  await Promise.all([set(ana, { ...seat(gia, 1), ...quiet('a', 2, 4) }), set(ben, { ...seat(bob, 1), ...quiet('b', 2, 4) })]);
  ok(await until(async () => { const v = await boxes(val); return v.length === 8 && v.includes('aquiet2') && !v.includes('aquiet3') && v.includes('bquiet4'); }), 'four guests each without Cloudflare: Ben\'s live shows all of Ben\'s and the first two of Ana\'s');
  await Promise.all([set(ana, { ...seat(gia, 1), ...quiet('a', 2, 2) }), set(ben, { ...seat(bob, 1), ...quiet('b', 2, 2) })]);
  await until(async () => (await boxes(vic)).length === 6); await layouts('two guests each', vic, [gia.uid, 'aquiet2'], 6);

  section('4. leaving, and after the battle');
  await Promise.all([set(ana, seat(gia, 1)), set(ben, seat(bob, 1))]);
  await until(() => bob.page.$('[data-leave-stage]')); await bob.page.click('[data-leave-stage]');
  ok(await until(async () => !(await boxes(vic)).includes(bob.uid) && !(await boxes(ana)).includes(bob.uid)), 'Bob leaves the stage during the battle: gone on both lives');
  ok(await sees(bob, [ana, ben, gia]) && (await K.roomDoc(ana)).battleId, 'and keeps watching; the battle goes on');
  await set(ben, seat(bob, 1)); ok(await sees(vic, [bob]) && await sees(ana, [bob]), 'Bob comes back: seen on both again');
  const now = await link(ana.page, ben.uid, ben.uid);
  ok(kept?.id && now?.id === kept.id && now.state === 'connected', 'the two hosts never reconnected');
  await ana.page.click('[data-battle-end]'); await ana.page.click('[data-confirm]'); await until(async () => !(await K.roomDoc(ana)).battleId, 15000);
  ok(await until(async () => (await boxes(vic)).length === 4 && !await K.has(vic, '.stage.dueling'), 15000) && !(await everyoneSees([ana, ben, gia, bob])), 'after the battle they co-host: all four still on both lives');
  const f = await frames(vic.page); ok(!f.problems.length && !edgesOk(f).length, `four boxes, nothing covered ${f.problems.join('; ')}`);
  await ana.page.click(`[data-link-end="${ben.uid}"]`); await ana.page.click('[data-confirm]');
  ok(await until(async () => (await boxes(vic)).join() === [ana.uid, gia.uid].join() && (await boxes(val)).join() === [ben.uid, bob.uid].join(), 15000), 'co-hosting ends: each live has its own people again');
  for (const x of [ana, ben]) { await x.page.click('[data-end-live]'); await K.yes(x); await x.page.waitForFunction(u => location.hash === `#/legend/${u}`, x.uid, { timeout: 15000 }); }

  section('5. both through Cloudflare');
  await fakeRealtime(K.browser, `${H.APP_URL}offline.html`);
  await keys(WORKER, true); await H.adminSet('siteSettings/liveVideo', { mode: 'test', hosts: [ana.uid, ben.uid], names: [] });
  await Promise.all(all.map(async x => { await H.go(x.page, '/home'); await x.page.reload(); await wait(600); })); // forget what the Worker said about the keys
  await Promise.all([K.startLive(ana, 'Ana cloud'), K.startLive(ben, 'Ben cloud')]);
  ok(await until(async () => (await K.roomDoc(ana)).stageMax === 9 && (await K.roomDoc(ben)).stageMax === 9, 20000), 'both hosts send through Cloudflare');
  await Promise.all([K.join(ana, gia, vic), K.join(ben, bob, val)]);
  await Promise.all([set(ana, { ...quiet('a', 1, 3), ...seat(gia, 4) }), set(ben, { ...quiet('b', 1, 3), ...seat(bob, 4) })]);
  await sees(vic, [ana, gia]); await sees(val, [ben, bob]);
  ok(await battle(), 'a battle');
  const miss2 = await everyoneSees([ana, ben, gia, bob]);
  ok(!miss2 && (await Promise.all(all.map(boxes))).every(b => b.length === 10), `four guests each: ten boxes on every phone, every camera playing ${miss2}`);
  const ways = await val.page.evaluate(u => (window.__legendsStages || []).filter(s => s.active).flatMap(s => [...s.conns]).filter(([id]) => u.includes(id)).map(([, c]) => (c.cloud ? 'cloud' : 'phone')), [ana.uid, gia.uid]);
  ok(ways.length === 2 && ways.every(w => w === 'cloud'), `Ana and Gia reach Ben's viewer through Cloudflare (${ways})`);
  const rate = await gia.page.evaluate(() => { const s = window.__legendsStages.filter(x => x.active && x.publishing).at(-1); return s.sizes()[0]; });
  ok(rate.maxBitrate === 180000 && rate.scaleResolutionDownBy === 2, `a guest in a little box sends a little picture (${JSON.stringify(rate)})`);
  await layouts('four guests each', vic, [gia.uid, 'aquiet1', 'aquiet2', 'aquiet3'], 10);
  const hv = await shape(ana, 390, 844); await ana.page.screenshot({ path: `${__dirname}/output/linked-host.png` });
  ok(!hv.bad.length && hv.f.n === 10, `the host's own phone: all ten in view ${hv.bad.slice(0, 4).join('; ')}`);
  await K.finish('Guests of both lives');
})().catch(e => { console.error('CRASH', e); process.exit(1); });

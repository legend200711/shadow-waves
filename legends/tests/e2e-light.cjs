/**
 * e2e-light.cjs — less work for every phone, and older phones adapt by themselves (core/adaptive.js light).
 *   1. a storm of flames: the counter moves, nothing else on the screen is built again; a real change still shows
 *   2. a chat message adds one line   3. an older phone   4. a phone that fell behind lately   5. nothing blurs over the feed
 */
const { kit, H, wait, until } = require('./live-mods-kit.cjs');

(async () => {
  const K = await kit(), { ok, section } = K;
  const [ana, vic, old, busy] = await Promise.all([['Ana Host', 'anahost'], ['Vic View', 'vicview'], ['Olga Old', 'olgaold'], ['Bea Busy', 'beabusy']].map(a => K.mk(...a)));
  await old.ctx.addInitScript(() => { for (const [k, v] of [['hardwareConcurrency', 4], ['deviceMemory', 2]]) Object.defineProperty(Navigator.prototype, k, { get: () => v, configurable: true }); });
  const mem = 8; for (const x of [ana, vic, busy]) await x.ctx.addInitScript(m => { for (const [k, v] of [['hardwareConcurrency', 8], ['deviceMemory', m]]) Object.defineProperty(Navigator.prototype, k, { get: () => v, configurable: true }); }, mem);
  await busy.page.evaluate(() => localStorage.setItem('legends.busyPhone', String(Date.now() - 864e5)));
  await Promise.all(K.people.map(async x => { await H.go(x.page, '/home'); await x.page.reload(); await wait(800); }));
  const root = x => x.page.evaluate(() => ({ ...document.documentElement.dataset }));
  const st = x => x.page.evaluate(() => { const s = window.__legendsStages.filter(s => s.active).at(-1); return { lq: !!s.presence().lq, fps: s.sizes()[0].maxFramerate }; });
  const flames = n => H.adminPatch(`liveRooms/${ana.uid}`, { flames: n });
  await K.startLive(ana, 'Light'); await K.join(ana, vic, old, busy);
  await until(async () => (await Promise.all([vic, old, busy].map(K.playing))).every(p => p.length === 1), 40000);

  section('1. a storm of flames');
  await wait(3000);
  for (const x of [ana, vic]) await x.page.evaluate(() => { window.__built = 0; const look = new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1 && (n.matches('.tile-live, .round-btn, .room-bar *') || n.querySelector?.('.tile-live'))) window.__built++; }); look.observe(document.querySelector('.room'), { childList: true, subtree: true }); });
  for (let i = 1; i <= 20; i++) { await flames(i * 5); await wait(60); }
  ok(await until(async () => (await Promise.all([ana, vic].map(x => x.page.evaluate(() => /100/.test(document.querySelector('.room-top').textContent))))).every(Boolean)), 'every phone counts 100 flames');
  const built = await Promise.all([ana, vic].map(x => x.page.evaluate(() => window.__built)));
  ok(built.every(n => n <= 25), `twenty updates didn't build the cameras and buttons again each time (${built} pieces)`);
  await H.adminPatch(`liveRooms/${ana.uid}`, { seats: { q1: { name: 'Quiet', avatar: '', slot: 1, joinedAt: 1, forceMuted: false, forceCamOff: false } } });
  ok(await until(async () => (await vic.page.evaluate(() => document.querySelectorAll('.stage .tile-live').length)) === 2), 'somebody comes on stage: there at once');
  await H.adminPatch(`liveRooms/${ana.uid}`, { seats: {} });
  ok(await until(async () => (await vic.page.evaluate(() => document.querySelectorAll('.stage .tile-live').length)) === 1), 'and gone at once');

  section('2. the chat');
  await K.say(vic, ana, 'first'); await K.say(busy, ana, 'second');
  const line = t => vic.page.evaluate(t => { const l = [...document.querySelectorAll('.chat-line')]; const e = l.find(x => x.textContent.includes(t)); return { kept: !!e?.__mine, order: l.map(x => x.textContent).filter(x => /first|second|third/.test(x)).map(x => x.match(/first|second|third/)[0]).join() }; }, t);
  await until(async () => (await line('second')).order === 'first,second');
  await vic.page.evaluate(() => document.querySelectorAll('.chat-line').forEach(e => { e.__mine = 1; }));
  await K.say(busy, ana, 'third');
  ok(await until(async () => { const a = await line('first'), c = await line('third'); return a.order === 'first,second,third' && a.kept && !c.kept; }), 'a new message adds its line; the others stay as they are');
  const m = (await K.messages(ana)).find(x => x.text === 'second'); await H.adminDelete(`liveRooms/${ana.uid}/liveMessages/${m.id}`);
  ok(await until(async () => { const a = await line('first'); return a.order === 'first,third' && a.kept; }), 'a removed message goes, alone');

  section('3. an older phone');
  const o = await root(old);
  ok(o.light === '1' && o.motion === 'low' && (await root(vic)).light === '0', 'it is recognised, a newer one is left alone');
  ok((await st(old)).lq && (await st(old)).fps === 15 && !(await st(vic)).lq, 'it asks for lighter video by itself, and would send less on stage');
  ok(await old.page.evaluate(() => ![...document.querySelectorAll('body *')].some(e => getComputedStyle(e).backdropFilter !== 'none') && !document.getAnimations().some(a => a.effect.getTiming().iterations === Infinity)), 'nothing blurs and nothing keeps moving');
  ok((await K.playing(old)).includes(ana.uid), 'and it has the picture');

  section('4. a phone that fell behind yesterday');
  ok((await root(busy)).light === '1' && (await st(busy)).lq, 'starts light');
  await busy.page.evaluate(async () => (await import('/legends/js/core/adaptive.js')).adaptive.setChoice('high'));
  ok(await until(async () => (await root(busy)).light === '0' && !(await st(busy)).lq), 'High performance in Settings turns that off');
  await busy.page.evaluate(async () => { localStorage.setItem('legends.busyPhone', String(Date.now() - 4 * 864e5)); (await import('/legends/js/core/adaptive.js')).adaptive.setChoice('auto'); });
  ok((await root(busy)).light === '0', 'and after three days it is forgotten');

  section('5. the rest of the app');
  await H.go(vic.page, '/home'); await wait(1500);
  const blur = await vic.page.evaluate(() => [...document.querySelectorAll('body *')].filter(e => e.offsetParent && getComputedStyle(e).backdropFilter !== 'none').map(e => e.className));
  ok(!blur.length, `nothing on Home blurs what is behind it ${blur}`);
  await vic.page.screenshot({ path: `${__dirname}/output/light-home.png` });
  await K.finish('Lighter for every phone');
})().catch(e => { console.error('CRASH', e); process.exit(1); });

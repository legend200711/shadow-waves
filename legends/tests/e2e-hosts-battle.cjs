/**
 * e2e-hosts-battle.cjs — FOUR LIVES BATTLE, everyone for themselves (services/host-battle.js, ui/host-battle-ui.js):
 * the challenge and the answers, the same battle on every live, taps, a guest's camera resting, a host leaving,
 * the result and records, battling again with one who declines, and a live that ends in the middle.
 */
const { kit, H, wait, until } = require('./live-mods-kit.cjs');
const OUT = `${__dirname}/output`;
(async () => {
  const K = await kit(), { ok, section } = K;
  const mk = [['Ana Host', 'anahost'], ['Ben Host', 'benhost'], ['Cat Host', 'cathost'], ['Dan Host', 'danhost'], ['Vic View', 'vicview'], ['Gia Guest', 'giaguest']], P = [];
  for (const m of mk) P.push(await K.mk(...m));
  const [ana, ben, cat, dan, vic, gia] = P, hosts = [ana, ben, cat, dan];
  const battles = () => H.adminList('battles'), battle = id => H.adminGet(`battles/${id}`);
  const boxes = x => x.page.$$eval('.stage .tile-live', l => l.map(t => t.dataset.seat));
  const playing = x => x.page.$$eval('.stage .tile-live', l => l.filter(t => { const v = t.querySelector(':scope > video:not(.tl-blur)'); return v && v.readyState >= 2 && v.videoWidth > 0; }).map(t => t.dataset.seat));
  const tap = async (x, uid, n) => { for (let i = 0; i < n; i++) { await x.page.click(`[data-battle-flame="${uid}"]`); await wait(30); } };
  const taps = (x, uid) => x.page.$eval(`.hb-hud [data-competitor="${uid}"] [data-taps]`, e => Number(e.dataset.taps));
  const phase = (x, s) => x.page.waitForSelector(s, { timeout: 90000 });

  section('1. the challenge');
  for (const h of hosts) await K.startLive(h, `${h.name} live`);
  await K.join(ben, vic); await K.join(ana, gia);
  await H.adminPatch(`liveRooms/${ana.uid}`, { seats: { [gia.uid]: { name: 'Gia Guest', avatar: '', slot: 1 } } });
  await until(async () => (await playing(ana)).includes(gia.uid), 25000);
  await ana.page.click('[data-battle-btn]'); await ana.page.click('[data-hosts-mode="many"]'); await ana.page.click('[data-duel-length="60"]');
  ok(await ana.page.isDisabled('[data-hosts-send]'), 'nobody picked: nothing to send');
  for (const h of [ben, cat, dan]) await ana.page.click(`[data-hosts-pick="${h.uid}"]`);
  await ana.page.screenshot({ path: `${OUT}/hosts-pick.png` });
  await ana.page.click('[data-hosts-send]');
  for (const h of [ben, cat, dan]) await h.page.waitForSelector('[data-hosts-accept]');
  await ben.page.screenshot({ path: `${OUT}/hosts-invite.png` });
  ok(await ana.page.isDisabled('[data-hosts-start]'), 'it can\'t start before somebody accepts');
  await ben.page.click('[data-hosts-accept]'); await cat.page.click('[data-hosts-accept]');
  ok(await until(() => ana.page.$eval('[data-hosts-start]', e => /3/.test(e.textContent) && !e.disabled)), 'two accepted: it could start with three');
  await dan.page.click('[data-hosts-accept]');

  section('2. the battle on every live');
  await Promise.all([...hosts, vic].map(x => phase(x, '[data-duel-prep]')));
  ok(true, 'everybody answered: it starts by itself, on all four lives and for their viewers');
  await ana.page.screenshot({ path: `${OUT}/hosts-prep.png` });
  const id = (await K.roomDoc(ana)).battleId;
  ok((await Promise.all(hosts.map(h => K.roomDoc(h)))).every(r => r.battleId === id && r.battleKind === 'hosts' && r.status === 'live'), 'one battle, four lives still live');
  await ana.page.waitForFunction(() => /^0:5\d$/.test(document.querySelector('[data-battle-timer]')?.textContent || ''), null, { timeout: 20000 });
  for (const x of [...hosts, vic]) ok(await until(async () => (await playing(x)).length === 4, 30000), `${x.name} sees all four hosts`);
  const mine = await boxes(cat); ok(mine[0] === cat.uid && mine.length === 4, 'each live shows its own host first');
  ok(!(await boxes(ana)).includes(gia.uid) && await until(() => gia.page.evaluate(() => !window.__legendsStages.filter(s => s.active && s.publishing).at(-1).camOn), 5000), 'the guest\'s box is away and their camera rests');
  await vic.page.screenshot({ path: `${OUT}/hosts-battle.png` });
  ok(await vic.page.isDisabled('[data-request-seat]'), 'a viewer can\'t ask to come up now');
  await ben.page.click('[data-invite]'); await ben.page.waitForSelector('[data-hosts-only]'); ok(await ben.page.isDisabled(`[data-invite-user="${vic.uid}"]`), 'nor can a host bring anybody up'); await K.closeSheets(ben);
  const heard = await cat.page.$$eval('body > audio', l => l.map(a => a.srcObject?.getAudioTracks()[0]?.id)); ok(heard.length === 3 && new Set(heard).size === 3, `the other three are heard, once each (${heard.length})`);
  await tap(vic, cat.uid, 6); await tap(gia, ana.uid, 3); await tap(vic, dan.uid, 1);
  ok(await until(async () => (await Promise.all([...hosts, vic].map(async x => await taps(x, cat.uid) === 6 && await taps(x, ana.uid) === 3))).every(Boolean), 8000), 'taps from any live count on all of them');
  ok(await ben.page.$eval(`.stage [data-seat="${cat.uid}"] .sb-place`, e => e.textContent) === '#1', 'the leader is first');

  section('3. a host leaves');
  await dan.page.click('[data-battle-end]'); await K.yes(dan);
  ok(await until(async () => (await battle(id)).removed.includes(dan.uid) && !(await K.roomDoc(dan)).battleId, 8000), 'one host leaves: out of the battle');
  ok(await until(async () => (await Promise.all([ana, ben, cat, vic].map(x => boxes(x)))).every(b => b.length === 3), 8000) && (await battle(id)).status === 'active', 'the other three go on');
  ok((await K.roomDoc(dan)).status === 'live', 'their live carries on');

  section('4. the result');
  await Promise.all([ana, ben, cat, vic].map(x => phase(x, '[data-hosts-results]')));
  await wait(500); await ana.page.screenshot({ path: `${OUT}/hosts-results.png` });
  const b = await battle(id); ok(b.status === 'ended' && b.winner === cat.uid && b.scores[cat.uid] === 6, 'the most taps wins');
  ok(await vic.page.$$eval('[data-final][data-place]', l => l.map(e => e.dataset.place).join()) === '1,2,3', '1st, 2nd and 3rd place');
  const rec = async x => { const r = await H.adminGet(`battleStats/${x.uid}`); return r ? `${r.wins}-${r.losses}` : 'none'; };
  ok(await until(() => vic.page.isEnabled('[data-request-seat]'), 5000), 'after it a viewer can ask to come up again');
  ok(await rec(cat) === '1-0' && await rec(ana) === '0-1' && await rec(ben) === '0-1' && await rec(dan) === 'none', 'it counts in the Host vs Host records of those who stayed');
  ok(await until(() => gia.page.evaluate(() => window.__legendsStages.filter(s => s.active && s.publishing).at(-1).camOn), 5000) && await until(async () => (await boxes(ana)).includes(gia.uid), 5000), 'the guest is back, camera on');

  section('5. again, and somebody\'s live ends');
  await ana.page.click('[data-rematch]');
  await ben.page.waitForSelector('[data-hosts-accept]'); await cat.page.waitForSelector('[data-hosts-accept]');
  await ben.page.click('[data-hosts-accept]'); await cat.page.click('[data-hosts-accept]');
  const id2 = await until(async () => { const x = (await K.roomDoc(ben)).battleId; return x !== id && x; }, 20000);
  ok(id2 && (await battle(id2)).round === 2, 'battle again: a second round');
  await cat.page.waitForFunction(() => /^0:5\d$/.test(document.querySelector('[data-battle-timer]')?.textContent || ''), null, { timeout: 20000 });
  await H.adminPatch(`liveRooms/${cat.uid}`, { status: 'ended', isLive: false });
  ok(await until(async () => (await battle(id2)).removed.includes(cat.uid), 15000), 'a live ends in the middle: that host is out');
  ok(await until(async () => (await boxes(ana)).includes(gia.uid) && gia.page.evaluate(() => window.__legendsStages.filter(s => s.active && s.publishing).at(-1).camOn), 8000), 'two hosts left: guests are shown again');
  await ana.page.click('[data-battle-end]'); await K.yes(ana);
  ok(await until(async () => (await battle(id2)).status === 'cancelled' && !(await K.roomDoc(ben)).battleId && !(await K.roomDoc(ana)).battleId, 10000), 'the challenger ends it for everybody');
  ok((await K.roomDoc(ana)).status === 'live' && (await K.roomDoc(ben)).status === 'live' && (await battles()).length === 2, 'the lives carry on');

  section('6. somebody says no');
  await ana.page.click('[data-battle-btn]'); await ana.page.click('[data-hosts-mode="many"]'); await ana.page.click(`[data-hosts-pick="${ben.uid}"]`); await ana.page.click(`[data-hosts-pick="${dan.uid}"]`); await ana.page.click('[data-hosts-send]');
  await ben.page.waitForSelector('[data-hosts-accept]'); await dan.page.waitForSelector('[data-hosts-accept]');
  await dan.page.click('[data-hosts-decline]'); await ben.page.click('[data-hosts-accept]');
  const id3 = await until(async () => (await K.roomDoc(ben)).battleId, 15000), b3 = id3 && await battle(id3);
  ok(b3 && b3.participants.length === 2 && !b3.participants.includes(dan.uid), 'one declined: it starts with the two who are in');
  await until(async () => (await ben.page.$('[data-battle-end]')) && true, 8000);
  await ben.page.click('[data-battle-end]'); await K.yes(ben);
  ok(await until(async () => (await battle(id3)).status === 'cancelled' && !(await K.roomDoc(ana)).battleId, 10000), 'with two in it, one leaving ends it');
  await K.finish('Host battles');
})().catch(e => { console.error('CRASH', e); process.exit(1); });

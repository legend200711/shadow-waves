/**
 * e2e-box-names.cjs — the names in the boxes and the list of who is watching (views/live-room.js legendSheet, viewersSheet):
 * guests, viewers and the host follow each other from a live, and nobody leaves the stage for it.
 */
const { kit, H, wait, until } = require('./live-mods-kit.cjs');

(async () => {
  const K = await kit(), { ok, section } = K;
  const [ana, gus, gia, vic] = await Promise.all([['Ana Host', 'anahost'], ['Gus Guest', 'gusguest'], ['Gia Guest', 'giaguest'], ['Vic View', 'vicview']].map(a => K.mk(...a)));
  const follows = (a, b) => until(() => H.adminGet(`follows/${a.uid}_${b.uid}`), 6000);
  const flames = async () => (await K.roomDoc(ana)).flames;
  const tapName = async (x, who) => { await K.closeSheets(x); await x.page.locator(`.stage [data-box-name="${who.uid}"]`).click(); await x.page.waitForSelector(`[data-legend-sheet="${who.uid}"]`); };
  const seat = (x, slot) => ({ name: x.name, avatar: '', slot, joinedAt: slot, forceMuted: false, forceCamOff: false });
  await K.startLive(ana, 'Names'); await K.join(ana, gus, gia, vic);
  await H.adminPatch(`liveRooms/${ana.uid}`, { seats: { [gus.uid]: seat(gus, 1), [gia.uid]: seat(gia, 2) } });
  ok(await until(async () => (await K.playing(gus)).length === 3 && (await K.playing(gia)).length === 3, 40000), 'two guests on stage, everybody seen');

  section('1. from the boxes');
  const before = await flames();
  await tapName(gus, gia); await K.shot(gus, 'box-name');
  await gus.page.click(`[data-legend-sheet] [data-follow="${gia.uid}"]`);
  ok(await follows(gus, gia), 'a guest follows another guest');
  await tapName(gia, gus); await gia.page.click(`[data-legend-sheet] [data-follow="${gus.uid}"]`); ok(await follows(gia, gus), 'who follows back');
  await tapName(gus, ana); await gus.page.click(`[data-legend-sheet] [data-follow="${ana.uid}"]`); ok(await follows(gus, ana), 'a guest follows the host');
  await tapName(vic, gus); await vic.page.click(`[data-legend-sheet] [data-follow="${gus.uid}"]`); ok(await follows(vic, gus), 'a viewer follows a guest');
  await tapName(ana, gia); await ana.page.click(`[data-legend-sheet] [data-follow="${gia.uid}"]`); ok(await follows(ana, gia), 'the host follows a guest');
  ok(await ana.page.isVisible('[data-legend-moderate]'), 'and still gets to the moderation of them');
  await wait(2500); ok(await flames() === before, 'a tap on a name is not a flame');
  ok(!await K.has(gus, `.stage [data-box-name="${gus.uid}"]`), 'your own name does nothing');
  await tapName(gus, gia); const [tab] = await Promise.all([gus.ctx.waitForEvent('page'), gus.page.click('[data-legend-file]')]); await wait(1500);
  ok(tab.url().endsWith(`#/legend/${gia.uid}`) && (await K.roomDoc(ana)).seats[gus.uid] && (await K.playing(gia)).includes(gus.uid), 'a guest opens a Legend File beside the live, and stays on stage');
  await tab.close(); await K.closeSheets(gus);

  section('2. from the chat');
  await K.closeSheets(vic); await K.say(gia, ana, 'hello from Gia');
  await vic.page.locator('.room-chat .chat-line', { hasText: 'hello from Gia' }).locator('b').click();
  await vic.page.click(`[data-legend-sheet] [data-follow="${gia.uid}"]`); ok(await follows(vic, gia), 'a viewer follows somebody from the chat');
  await K.closeSheets(vic);

  section('3. who is watching');
  await K.closeSheets(ana); await ana.page.click('[data-viewers]');
  const names = () => ana.page.evaluate(() => [...document.querySelectorAll('[data-watching] .name')].map(n => n.textContent).sort().join());
  ok(await until(async () => await names() === 'Gia Guest,Gus Guest,Vic View', 8000), `the host taps the number and sees everybody (${await names()})`);
  await wait(400); await K.shot(ana, 'who-is-watching');
  await ana.page.click(`[data-watching="${vic.uid}"] [data-follow]`); ok(await follows(ana, vic), 'follows a viewer there');
  await ana.page.click(`[data-watching="${vic.uid}"] .name`); ok(await until(() => K.has(ana, `[data-legend-sheet="${vic.uid}"]`), 4000), 'or opens their card');
  await ana.page.keyboard.press('Escape'); await H.go(vic.page, '/home');
  ok(await until(async () => await names() === 'Gia Guest,Gus Guest', 10000), 'somebody leaves: gone from the list');
  ok(await gus.page.evaluate(() => document.querySelector('[data-viewers]').tagName) === 'SPAN', 'only the host opens it');
  await K.finish('Names in the boxes');
})().catch(e => { console.error('CRASH', e); process.exit(1); });

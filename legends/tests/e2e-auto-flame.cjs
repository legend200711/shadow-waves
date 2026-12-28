/**
 * e2e-auto-flame.cjs — Auto Flame (ui/auto-flame.js): the host allows it for so many people, each viewer switches it on
 * and off, and it stops by itself for a battle, linked lives, the host's "off" and after a while.
 */
const { kit, H, wait, until, OUT } = require('./live-mods-kit.cjs');

(async () => {
  const K = await kit(), { ok, section } = K;
  const [ana, vic, sam] = await Promise.all([['Ana Live', 'analive'], ['Vic View', 'vicview'], ['Sam View', 'samview']].map(a => K.mk(...a)));
  const flames = async () => (await K.roomDoc(ana))?.flames || 0;
  // Shorter waits, in the page's own copy of the module.
  const speed = (x, o) => x.page.evaluate(async v => { const u = performance.getEntriesByType('resource').map(r => r.name).find(n => /ui\/auto-flame\.js/.test(n)); Object.assign((await import(u)).AUTO, v); }, o);
  const isOn = x => x.page.evaluate(() => !!document.querySelector('[data-auto-on]'));
  const more = async x => { await K.closeSheets(x); await x.page.click('button[aria-label="More"]'); };
  const item = x => x.page.locator('.action-item', { hasText: 'Auto Flame' });
  const open = async x => { await more(x); await item(x).click(); };
  const sw = x => x.page.locator('[data-auto-switch]');
  const flip = x => x.page.locator('.switch:has([data-auto-switch]) span').click();
  const note = x => x.page.locator('[data-auto-note]').textContent();
  const limit = async n => { await open(ana); await ana.page.click(`[data-auto-limit="${n}"]`); await ana.page.waitForSelector(`[data-auto-limit="${n}"][aria-pressed="true"]`); };
  const told = (x, re) => until(() => x.page.evaluate(s => new RegExp(s).test(document.querySelector('.toasts')?.textContent || ''), re.source), 10000);

  await K.startLive(ana, 'Auto'); await K.join(ana, vic, sam);
  const usual = await vic.page.evaluate(async () => { const u = performance.getEntriesByType('resource').map(r => r.name).find(n => /ui\/auto-flame\.js/.test(n)); return (await import(u)).AUTO; });
  ok(usual.perSecond * usual.every / 1000 === 20 && usual.every === 4000, `20 flames every 4 seconds (${JSON.stringify(usual)})`);
  for (const x of [vic, sam]) await speed(x, { every: 2000 });

  section('1. off until the host allows it');
  await more(vic); ok(await item(vic).count() === 0, 'a viewer has no Auto Flame to begin with');
  await K.closeSheets(vic);
  await open(ana); ok(await ana.page.locator('[data-auto-limit="0"][aria-pressed="true"]').count() === 1 && /Nobody/.test(await ana.page.locator('[data-auto-using]').textContent()), 'the host sees it is off');
  await limit(5); await ana.page.screenshot({ path: `${OUT}/auto-host.png` });
  ok(await told(vic, /You can use Auto Flame/), 'viewers are told they can use it');

  section('2. a viewer switches it on and off');
  const base = await flames();
  await open(vic); ok(/5 flames a second/.test(await note(vic)) && !(await sw(vic).isChecked()), 'the switch is there, off');
  await flip(vic); ok(await until(() => isOn(vic), 8000), 'on: a dot shows next to the flames'); await vic.page.screenshot({ path: `${OUT}/auto-viewer.png` });
  ok(await until(async () => (await flames()) >= base + 20, 12000), 'flames come in by themselves');
  const n = await flames(); ok(n % 10 === base % 10, `ten every two seconds here, all counted (${base} → ${n})`);
  ok(!(await isOn(sam)), 'nobody else\'s phone does it');
  ok(await until(async () => /1 of 5/.test(await ana.page.locator('[data-auto-using]').textContent()), 5000), 'the host sees one person using it');
  await flip(vic); ok(await until(async () => !(await isOn(vic)), 5000), 'off again');
  await wait(3000); const still = await flames(); await wait(4500); ok((await flames()) === still, 'and no more flames');

  section('3. the limit');
  await H.adminPatch(`liveRooms/${ana.uid}`, { autoFlame: 1 });
  await K.closeSheets(vic); await open(vic); await flip(vic); await until(() => isOn(vic), 8000);
  await open(sam); ok(await sw(sam).isDisabled() && /full right now/.test(await note(sam)), `the place is taken: the next person can't (${await note(sam)})`);
  await flip(vic); ok(await until(async () => !(await sw(sam).isDisabled()), 8000), 'a place comes free: they can');
  // Both at the same moment: one gets it.
  await Promise.all([vic, sam].map(x => x.page.evaluate(() => document.querySelector('[data-auto-switch]').click()))); await wait(4000);
  const both = [await isOn(vic), await isOn(sam)]; ok(both.filter(Boolean).length === 1, `two at once for one place: one gets it (${both})`);
  const [has, other] = both[0] ? [vic, sam] : [sam, vic];
  await H.go(has.page, '/home'); await K.closeSheets(other); await open(other);
  ok(await until(async () => !(await sw(other).isDisabled()), 8000), 'who leaves the live gives the place back');
  await flip(other); ok(await until(() => isOn(other), 8000), 'and it is used again');

  section('4. it stops by itself');
  await K.closeSheets(other);
  await H.adminPatch(`liveRooms/${ana.uid}`, { battleId: 'none', battleKind: 'duel' });
  ok(await until(async () => !(await isOn(other)), 8000) && await told(other, /doesn't run in battles/), 'a battle: off, and they are told');
  await H.adminPatch(`liveRooms/${ana.uid}`, { battleId: null, battleKind: null }); await wait(1500);
  await open(other); await flip(other); ok(await until(() => isOn(other), 8000), 'afterwards they can switch it on again');
  await H.adminPatch(`liveRooms/${ana.uid}`, { link: { uid: 'somebody', name: 'Some Body', avatar: '' } });
  ok(await until(async () => !(await isOn(other)), 8000), 'linked with another live: off');
  await H.adminPatch(`liveRooms/${ana.uid}`, { link: null }); await wait(1500);
  await K.closeSheets(other); await open(other); await flip(other); await until(() => isOn(other), 8000);
  await limit(0); ok(await until(async () => !(await isOn(other)), 8000) && await told(other, /turned off for this live/), 'the host switches it off: off for everybody');
  await limit(5); await speed(other, { last: 3000 }); await K.closeSheets(other); await open(other); await flip(other); await until(() => isOn(other), 8000);
  ok(await until(async () => !(await isOn(other)), 8000) && await told(other, /still here/), 'after its time it goes off');

  section('5. a phone that is working hard');
  const hard = x => x.page.evaluate(() => { window.__legendsStages.filter(s => s.active).at(-1).health = 'bad'; });
  await speed(other, { last: 600000 }); await H.go(has.page, `/live/${ana.uid}`); await until(async () => (await K.playing(has)).includes(ana.uid), 40000);
  for (const x of [has, other]) { await K.closeSheets(x); await open(x); await flip(x); await until(() => isOn(x), 8000); }
  await hard(other);
  ok(await until(async () => !(await isOn(other)), 9000) && await told(other, /phone is working hard/), 'a viewer\'s: off for them, and they are told');
  ok(await sw(other).isDisabled() && /stays off/.test(await note(other)), 'and it stays off for them');
  ok(await isOn(has) && (await K.roomDoc(ana)).autoFlame === 5, 'for the others it goes on');
  await hard(ana);
  ok(await until(async () => (await K.roomDoc(ana)).autoFlame === 0 && !(await isOn(has)), 12000), 'the host\'s: off for everybody');
  await K.closeSheets(ana); await open(ana);
  ok(await ana.page.locator('[data-auto-limit="5"]').isDisabled() && /stays off/.test(await ana.page.locator('[data-auto-using]').textContent()), 'and it stays off for this live');
  await K.closeSheets(ana); await K.finish('Auto Flame');
})().catch(e => { console.error('CRASH', e); process.exit(1); });

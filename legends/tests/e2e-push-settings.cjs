/**
 * e2e-push-settings.cjs — turning notifications on and off, and choosing what to hear about, against the
 * emulators and the local Worker, in Chromium that really shows notifications (push-browser.cjs):
 *
 *   1. the offer: where it shows, "Not now", the card on the Notifications page
 *   2. a no to the browser's question: said politely, asked again only after a tap; blocked: the way out, and
 *      back again once the person has allowed it in their browser
 *   3. Settings: every kind, two quick changes, the text of messages, the test, off and on
 *   4. what can go wrong: no push service, no server, a server with a new key, a browser that forgot
 *
 *   node legends/tests/e2e-push-settings.cjs   (emulators + static server + worker-dev running)
 */
const H = require('./harness.cjs');
const { suite, until, wait } = require('./push-browser.cjs');

suite(async ({ ok, section, phone, person, write, toast, hash, devices, service, end }) => {
  const [ana, ben] = await Promise.all([phone('Ana', 'anapush', { answer: 'default' }), person('Ben Bold', 'benbold')]);
  const p = ana.page, has = sel => p.evaluate(s => !!document.querySelector(s), sel);
  const text = sel => p.evaluate(s => document.querySelector(s)?.textContent.replace(/\s+/g, ' ').trim() || '', sel);
  const visible = sel => p.locator(sel).first().isVisible();
  const prefs = async () => (await H.adminGet(`pushPrefs/${ana.uid}`)) || {};
  const memory = () => p.evaluate(() => JSON.parse(localStorage.getItem('legends.push') || '{}'));
  const state = () => p.getAttribute('[data-push-here]', 'data-push-here');
  const isOn = sel => p.evaluate(s => document.querySelector(`${s} input`)?.checked, sel);
  const flip = sel => p.click(`${sel}`);
  const settings = async () => { await H.go(p, '/home'); await H.go(p, '/settings?show=notifications'); await p.waitForSelector('[data-push-here]'); await wait(500); };
  const closeSheets = async () => { for (let i = 0; i < 20 && await has('.scrim'); i++) { await p.keyboard.press('Escape'); await wait(120); } };

  section('The offer');
  await p.waitForSelector('[data-push-offer]');
  ok(await text('[data-push-offer] b') === 'Get notified on this computer' && await visible('[data-push-later]'), 'on the Home page, with a way to say no');
  ok(!ana.asked.length, 'the browser asks nothing by itself');
  await H.go(p, '/search'); ok(await until(async () => !(await visible('[data-push-offer]')), 3000), 'not on other pages');
  await H.go(p, '/messages'); ok(await until(() => visible('[data-push-offer]'), 3000), 'on the page with the conversations too');
  await p.click('[data-push-later]');
  ok(await until(async () => !(await has('[data-push-offer]')), 3000), '"Not now" takes it away');
  await H.go(p, '/home'); await p.reload(); await p.waitForSelector('.nav-btn'); await wait(5500);
  ok(!(await has('[data-push-offer]')), '… for good, also after opening LEGENDS again');
  await H.go(p, '/notifications'); await p.waitForSelector('[data-push-offer]');
  ok(!(await has('[data-push-later]')), 'the Notifications page still says how to turn them on');

  section('No, thanks');
  await p.click('[data-push-yes]');
  ok(await toast(p, 'Notifications stay off. You can turn them on whenever you like.'), 'closing the browser\'s question: LEGENDS says that they stay off');
  ok(ana.asked.length === 1 && ana.asked[0].tapped && !ana.subscribed.length && !(await devices(ana)).length, 'nothing was turned on');
  await settings();
  ok(await state() === 'ok' && !(await isOn('[data-push-here]')), 'the switch in Settings is off');
  ana.answer = 'denied';
  await flip('[data-push-here] .switch');
  ok(await until(() => has('.scrim.open .push-steps'), 4000) && /blocked/i.test(await text('.scrim.open')), 'a no: LEGENDS shows how to allow them later');
  await closeSheets();
  ok(await state() === 'blocked' && !(await has('[data-push-here] .switch')), 'Settings says that they are blocked, without a switch that can\'t work');
  await p.click('[data-push-here]');
  ok(await until(() => has('.scrim.open .push-steps'), 3000), '… a tap there shows the way out');
  await closeSheets();
  await H.go(p, '/notifications'); await wait(700);
  ok(!(await has('[data-push-offer]')), 'and nobody nags');
  // They allow it in the browser's own settings, and come back.
  await settings(); await ana.desk.bringToFront(); await ana.allow('granted'); await p.bringToFront();
  ok(await until(async () => await state() === 'ok', 4000), 'allowed in the browser\'s settings: the switch is back');
  const asked = ana.asked.length;
  await flip('[data-push-here] .switch');
  ok(await ana.sees('Notifications are on'), 'they are on, and the first one shows');
  ok(ana.asked.length === asked && await until(async () => await state() === 'on', 4000) && (await devices(ana)).length === 1, 'without another question');

  section('What to hear about');
  await p.click('[data-push-kinds]'); await p.waitForSelector('[data-push-kind]');
  const kinds = await p.evaluate(() => [...document.querySelectorAll('[data-push-kind]')].map(x => [x.dataset.pushKind, x.querySelector('input').checked]));
  ok(kinds.map(k => k[0]).join() === 'messages,live,invites,comments,legends,flames,gifts,clips,team' && kinds.every(k => k[1]), `nine kinds, all on (${kinds.map(k => k[0])})`);
  await p.evaluate(() => ['flames', 'clips'].forEach(k => document.querySelector(`[data-push-kind="${k}"] input`).click())); // the second before the first is saved
  ok(await until(async () => JSON.stringify([...((await prefs()).off || [])].sort()) === '["clips","flames"]', 6000), `two quick changes are both kept (${(await prefs()).off})`);
  await flip('[data-push-kind="flames"]');
  ok(await until(async () => JSON.stringify((await prefs()).off) === '["clips"]', 6000), 'and one is taken back');
  await closeSheets();
  ok(await until(async () => /8 of 9 on/.test(await text('[data-push-kinds]')), 3000), 'Settings says "8 of 9 on"');
  await p.reload(); await p.waitForSelector('[data-push-here="on"]');
  await p.click('[data-push-kinds]'); await p.waitForSelector('[data-push-kind]');
  ok(!(await isOn('[data-push-kind="clips"]')) && await isOn('[data-push-kind="flames"]'), 'still so after opening LEGENDS again');
  await closeSheets();
  await flip('[data-push-preview]');
  ok(await until(async () => (await prefs()).preview === false, 5000), '"Show the text of messages" off');
  await ana.desk.bringToFront(); await write(ben, ana, 'A secret');
  ok(await ana.sees('Ben Bold', 'Sent you a message.') && !ana.centre.all.some(n => n.body.includes('A secret')), 'a notification then only says who wrote');
  await p.bringToFront(); await flip('[data-push-preview]'); await until(async () => (await prefs()).preview === true, 5000);
  await flip('[data-push-tell]');
  ok(await until(async () => (await prefs()).tell === false, 5000), '"Tell my Legends when I go live" off');
  await flip('[data-push-tell]'); await until(async () => (await prefs()).tell === true, 5000);
  let before = ana.centre.all.length;
  await p.click('[data-push-test]');
  ok(await toast(p, 'On its way') && await until(() => ana.centre.all.length === before + 1, 5000), 'a test arrives, also with LEGENDS in front');

  section('Off, and on again');
  await flip('[data-push-here] .switch');
  ok(await until(async () => await state() === 'ok' && !(await devices(ana)).length && ana.device === null, 5000), 'off: the server forgets this browser, and the browser its address');
  ok(!ana.centre.open().length, 'what was still on show is gone');
  ok(await p.evaluate(() => window.__icon) === 0, 'and the number on the icon');
  before = ana.centre.all.length;
  await ana.desk.bringToFront(); await write(ben, ana, 'Are you there?'); await wait(1800);
  ok(ana.centre.all.length === before, 'a message: the phone stays quiet');
  await p.bringToFront(); await p.reload(); await p.waitForSelector('[data-push-here]'); await wait(5500);
  ok(await state() === 'ok' && ana.device === null, 'they stay off when LEGENDS is opened again');
  await flip('[data-push-here] .switch');
  ok(await until(async () => await state() === 'on', 6000) && (await devices(ana)).length === 1, 'on again with one tap');

  section('When something goes wrong');
  await flip('[data-push-here] .switch'); await until(async () => await state() === 'ok', 5000);
  ana.fail = ['AbortError', 'Registration failed - push service error'];
  await flip('[data-push-here] .switch');
  ok(await toast(p, 'couldn\'t reach its notification service', 6000) && await until(async () => await state() === 'ok' && !(await isOn('[data-push-here]')), 3000), 'the browser\'s push service can\'t be reached: LEGENDS says so, the switch goes back');
  ana.fail = null;
  await p.route('**/legends/push/**', r => r.abort());
  await flip('[data-push-here] .switch');
  ok(await toast(p, 'LEGENDS can\'t be reached right now', 6000) && await until(async () => !(await isOn('[data-push-here]')), 3000), 'the server can\'t be reached: the same');
  await flip('[data-push-preview]');
  ok(await until(() => isOn('[data-push-preview]'), 4000), 'a choice that couldn\'t be kept goes back too');
  await p.unroute('**/legends/push/**');
  await flip('[data-push-here] .switch');
  ok(await until(async () => await state() === 'on', 6000), '… and then it works');
  // Once a day LEGENDS tells the server that this browser is still there.
  const yesterday = () => p.evaluate(() => { const m = JSON.parse(localStorage.getItem('legends.push')); m.here.at -= 2 * 864e5; localStorage.setItem('legends.push', JSON.stringify(m)); });
  const oldKey = (await memory()).here.key, oldAddress = ana.device.sub.endpoint;
  await H.adminDelete('serverKeys/webPush'); await fetch('http://127.0.0.1:8787/__test/fresh-isolate', { method: 'POST' });
  await yesterday(); await p.reload();
  ok(await until(async () => { const { here } = await memory(); return here && here.key !== oldKey && here.endpoint !== oldAddress; }, 12000), 'the server has a new key: the browser subscribes again by itself');
  await p.waitForSelector('.nav-btn'); await ana.desk.bringToFront(); await write(ben, ana, 'With the new key');
  ok(await ana.sees(/^Ben Bold/, 'With the new key'), '… and messages arrive');
  // The browser lost its address (its data was cleared, or its push service gave it up).
  service.devices.get(ana.device.path).answer = 410; ana.device = null;
  await p.bringToFront(); await p.reload();
  ok(await until(async () => ana.device && (await memory()).here?.endpoint === ana.device.sub.endpoint, 12000), 'a browser that lost its address gets a new one when LEGENDS opens');
  await p.waitForSelector('.nav-btn'); await ana.desk.bringToFront(); await write(ben, ana, 'With the new address');
  ok(await ana.sees(/^Ben Bold/, 'With the new address') && await until(async () => (await devices(ana)).length === 1, 4000), '… messages arrive, and the old address is forgotten');
  ok(await hash(p) !== '', '(the page is still there)');

  await end();
});

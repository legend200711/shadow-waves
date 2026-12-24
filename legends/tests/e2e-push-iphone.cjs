/**
 * e2e-push-iphone.cjs — notifications on iPhones, iPads and Macs, against the emulators and the local Worker.
 * Safari itself can't be had here: Chromium says it is an iPhone, its push service is "Apple's", and what iOS
 * does with a message by itself is worked out by WebKit's own published rules (appleShows() in push-kit.cjs).
 *
 *   1. LEGENDS in Safari: the steps to the Home Screen instead of a switch that can't work; iOS before 16.4
 *   2. on the Home Screen: an iPhone before iOS 18.4 leaves the showing to sw.js, newer ones show the same
 *   3. the address a tap opens, with LEGENDS running and closed; made-up addresses stay inside LEGENDS
 *   4. the note for iPhones that only bring LEGENDS to the front; a tap is followed once
 *
 *   node legends/tests/e2e-push-iphone.cjs   (emulators + static server + worker-dev running)
 */
const H = require('./harness.cjs');
const { appleShows } = require('./push-kit.cjs');
const { suite, until, wait, IPHONE } = require('./push-browser.cjs');

suite(async ({ ok, section, phone, person, write, notices, banner, hash, turnOn, devices, end }) => {
  const [dee, eli, old, ben] = await Promise.all([
    phone('Dee', 'deephone', { apple: true, userAgent: IPHONE(17, 6), standalone: true }),
    phone('Eli', 'elisafari', { apple: true, userAgent: IPHONE(18, 5) }),
    phone('Flo', 'flooldone', { apple: true, userAgent: IPHONE(15, 7) }),
    person('Ben Bold', 'benbold')]);
  const text = (x, sel) => x.page.evaluate(s => document.querySelector(s)?.textContent.replace(/\s+/g, ' ').trim() || '', sel);
  const settings = async x => { await H.go(x.page, '/settings?show=notifications'); await x.page.waitForSelector('[data-push-here]'); return x.page.getAttribute('[data-push-here]', 'data-push-here'); };

  section('LEGENDS in Safari on an iPhone');
  await eli.page.waitForSelector('[data-push-offer]');
  ok(await text(eli, '[data-push-offer] b') === 'Get notified on this iPhone' && await text(eli, '[data-push-yes]') === 'Show me how', 'the offer says that there are steps to take');
  await eli.page.click('[data-push-yes]'); await eli.page.waitForSelector('.push-steps');
  ok((await eli.page.locator('.push-steps li').count()) === 3 && /Add to Home Screen/.test(await text(eli, '.push-steps')), 'they are shown: share, add to the Home Screen, open LEGENDS from there');
  await eli.page.click('.sheet .btn-primary');
  ok(await until(() => eli.page.evaluate(() => !document.querySelector('[data-push-offer]')), 3000), 'the offer is gone after that');
  ok(await settings(eli) === 'install', 'in Settings there is no switch that couldn\'t work');
  await eli.page.click('[data-push-here]');
  ok(await until(() => eli.page.evaluate(() => !!document.querySelector('.scrim.open .push-steps')), 3000), '… a tap there shows the steps again');
  ok(!eli.asked.length && !(await devices(eli)).length, 'the browser was never asked');
  ok(await settings(old) === 'update' && /iOS 16\.4 or newer/.test(await text(old, '[data-push-here]')), 'an iPhone that is too old is told to update');
  await H.go(old.page, '/home'); await wait(300);
  ok(!(await old.page.$('[data-push-offer]')), '… and isn\'t offered what it can\'t do');

  section('An iPhone with LEGENDS on the Home Screen');
  await dee.page.waitForSelector('[data-push-offer]');
  ok(await text(dee, '[data-push-offer] b') === 'Get notified on this iPhone' && await text(dee, '[data-push-yes]') === 'Turn on', 'it can turn them on');
  ok(await turnOn(dee), 'an iPhone before iOS 18.4 leaves the showing to sw.js, which does');
  await dee.desk.bringToFront();
  await write(ben, dee, 'Hello iPhone');
  let n = await dee.sees('Ben Bold', 'Hello iPhone');
  const got = appleShows(dee.device.inbox.at(-1).raw);
  ok(n && got.title === 'Ben Bold' && got.body === 'Hello iPhone' && got.badge === 1, `newer ones show the same by themselves (${JSON.stringify([got.title, got.body, got.badge])})`);
  const address = new URL(got.navigate).hash;
  ok(address.startsWith(`#/push?to=${encodeURIComponent(`/messages/${ben.uid}`)}&n=`), `… and a tap opens ${address.slice(0, 30)}…`);
  // LEGENDS is running: only the part after the # changes.
  await dee.page.bringToFront(); await H.go(dee.page, '/search');
  const steps = await dee.page.evaluate(() => history.length);
  await dee.page.evaluate(h => { location.hash = h; }, address);
  ok(await until(async () => await hash(dee.page) === `#/messages/${ben.uid}`, 5000) && await until(() => dee.page.evaluate(() => document.querySelector('.bubble-row.them .bubble')?.textContent === 'Hello iPhone'), 6000), 'LEGENDS running: the conversation opens');
  ok(await dee.page.evaluate(() => history.length) === steps + 1, 'one step further, no more');
  await dee.page.goBack(); await wait(500);
  ok(await hash(dee.page) === '#/search', `Back leads to where they were (${await hash(dee.page)})`);
  ok(await until(async () => (await notices(dee)).filter(x => x.type === 'message').every(x => x.read), 5000), 'the notice is read');
  // LEGENDS starts with it.
  await dee.page.close();
  await write(ben, dee, 'Second one');
  await until(() => dee.device.inbox.some(m => m.raw.includes('Second one')), 6000);
  const second = new URL(appleShows(dee.device.inbox.at(-1).raw).navigate).hash;
  await dee.open(); await dee.page.goto(H.appUrl('/home').replace(/#.*/, second));
  ok(await until(async () => await hash(dee.page) === `#/messages/${ben.uid}`, 15000) && await until(() => dee.page.evaluate(() => [...document.querySelectorAll('.bubble-row.them .bubble')].at(-1)?.textContent === 'Second one'), 8000), 'LEGENDS closed: it starts on the conversation');
  // The phone only brings LEGENDS to the front: sw.js has written down which notification it was.
  const note = tap => dee.page.evaluate(async t => { const c = await caches.open('snw-push'); await c.put('/__push/open', new Response(JSON.stringify(t))); }, tap);
  await H.go(dee.page, '/search');
  await dee.desk.bringToFront(); await note({ path: `/messages/${ben.uid}`, id: '', at: Date.now() });
  await dee.page.bringToFront();
  ok(await until(async () => await hash(dee.page) === `#/messages/${ben.uid}`, 5000), 'brought to the front without an address: the note says where to go');
  ok(await dee.page.evaluate(async () => !(await (await caches.open('snw-push')).match('/__push/open'))), '… once');
  await H.go(dee.page, '/search');
  await dee.desk.bringToFront(); await note({ path: `/messages/${ben.uid}`, id: '', at: Date.now() - 90e3 });
  await dee.page.bringToFront(); await wait(900);
  ok(await hash(dee.page) === '#/search', 'an old note changes nothing');
  await dee.desk.bringToFront();
  await write(ben, dee, 'Third one');
  n = await dee.sees(/^Ben Bold/, 'Third one');
  dee.centre.tap(n);
  ok(await until(async () => await hash(dee.page) === `#/messages/${ben.uid}`, 6000), 'a real tap through sw.js: the conversation');
  await H.go(dee.page, '/search'); await dee.desk.bringToFront(); await wait(300); await dee.page.bringToFront(); await wait(900);
  ok(await hash(dee.page) === '#/search', '… and the same tap isn\'t followed twice');
  await write(ben, dee, 'While it is open');
  ok(!(await until(() => banner(dee.page), 2500)), 'an iPhone shows its notifications also while LEGENDS is open: no banner on top of that');
  for (const [bad, to] of [['#/push?to=https://example.com', '#/notifications'], ['#/push?to=//example.com', '#/notifications'], ['#/push', '#/notifications'], ['#/push?to=%2Fsearch&n=../../x', '#/search']]) {
    await H.go(dee.page, '/home'); await dee.page.evaluate(h => { location.hash = h; }, bad);
    ok(await until(async () => await hash(dee.page) === to, 4000), `a made-up address (${bad.slice(0, 32)}) leads to ${to} inside LEGENDS`);
  }

  await end();
});

/**
 * e2e-push-devices.cjs — notifications belong to a person, not to a browser: several devices, signing out, and
 * somebody else on the same phone. Against the emulators and the local Worker, in Chromium that really shows
 * notifications (push-browser.cjs):
 *
 *   1. a phone and a computer both get a message; removed from one, the other gets nothing more and knows it
 *   2. signing out: nothing more arrives, what is still on show goes away; other devices go on
 *   3. somebody else signs in on that phone: nobody's messages reach the wrong person; each has their own
 *   4. the first one comes back: on again without a question
 *   5. a sign-in that ends without "Sign out" (its session was ended elsewhere)
 *
 *   node legends/tests/e2e-push-devices.cjs   (emulators + static server + worker-dev running)
 */
const H = require('./harness.cjs');
const { suite, until, wait } = require('./push-browser.cjs');

suite(async ({ ok, section, phone, person, write, toast, hash, turnOn, devices, end }) => {
  const [ana, ben, laptop] = await Promise.all([phone('Ana', 'anapush'), person('Ben Bold', 'benbold'), phone('Ana\'s laptop', null, { viewport: { width: 1280, height: 800 } })]);
  await Promise.all([turnOn(ana), H.login(laptop.page, { email: 'anapush@test.dev' })]);
  laptop.uid = ana.uid;
  const memory = x => x.page.evaluate(() => JSON.parse(localStorage.getItem('legends.push') || '{}'));
  const settings = async x => { await H.go(x.page, '/home'); await H.go(x.page, '/settings?show=notifications'); await x.page.waitForSelector('[data-push-here]'); await wait(700); };
  const state = x => x.page.getAttribute('[data-push-here]', 'data-push-here');
  const quiet = async (x, act) => { const n = x.centre.all.length; await act(); await wait(1800); return x.centre.all.length === n; };
  const both = () => Promise.all([ana, laptop].map(x => x.desk.bringToFront()));

  section('A phone and a computer');
  ok(await turnOn(laptop), 'the computer is asked separately');
  ok((await devices(ana)).length === 2, 'the server knows both');
  await both(); await write(ben, ana, 'To both of you');
  ok((await Promise.all([ana, laptop].map(x => x.sees('Ben Bold', 'To both of you')))).every(Boolean), 'a message shows on both');
  await laptop.page.bringToFront(); await settings(laptop);
  ok(/Your other devices/.test(await laptop.page.textContent('[data-push-devices]')), 'Settings on the computer lists the phone');
  await laptop.page.click('[data-push-devices]'); await laptop.page.waitForSelector('[data-push-remove]');
  await laptop.page.click('[data-push-remove]'); await laptop.page.locator('.sheet-confirm .btn-danger, .sheet-confirm .btn-primary').last().click();
  ok(await until(async () => (await devices(ana)).length === 1, 5000), 'it is removed there');
  ok(await quiet(ana, () => write(ben, ana, 'Only the laptop')) && await laptop.sees(/^Ben Bold/, 'Only the laptop').then(n => n || laptop.centre.all.length > 0), 'the phone gets nothing more');
  await ana.page.bringToFront(); await settings(ana);
  ok(await until(async () => await state(ana) === 'ok', 5000) && !(await memory(ana)).here && ana.device === null, 'and Settings on the phone says that they are off there');
  await ana.page.click('[data-push-here] .switch');
  ok(await until(async () => await state(ana) === 'on', 6000) && (await devices(ana)).length === 2, 'one tap brings them back');

  section('Signing out on the phone');
  await both(); await write(ben, ana, 'Before you go');
  ok(await ana.sees(/^Ben Bold/, 'Before you go'), '(a message is still on the phone)');
  await ana.page.bringToFront(); await settings(ana);
  await ana.page.locator('.set-row', { hasText: 'Sign out' }).last().click();
  await ana.page.locator('.sheet-confirm .btn-danger, .sheet-confirm .btn-primary').last().click();
  ok(await until(async () => /^#\/(auth|welcome|splash|$)/.test(await hash(ana.page)), 10000), `Ana is signed out (${await hash(ana.page)})`);
  ok(await until(async () => (await devices(ana)).length === 1 && ana.device === null && !(await memory(ana)).here, 6000), 'the server forgets the phone');
  ok(!ana.centre.open().length, 'what was still on show is gone');
  await laptop.desk.bringToFront();
  ok(await quiet(ana, () => write(ben, ana, 'After you left')) && await laptop.sees(/^Ben Bold/, 'After you left'), 'a message shows on the computer, not on the phone');

  section('Somebody else on the same phone');
  const eve = { page: ana.page, name: 'Eve' };
  await H.register(eve.page, { name: 'Eve', username: 'eveother', email: 'eveother@test.dev' }); eve.uid = await H.uidOf(eve.page);
  await eve.page.waitForSelector('[data-push-offer]');
  ok(!(await memory(ana)).here && ana.device === null, 'they are off for Eve, and offered');
  ok(await quiet(ana, () => write(ben, ana, 'For Ana only')), 'a message to Ana doesn\'t reach Eve');
  await eve.page.click('[data-push-yes]'); await ana.sees('Notifications are on');
  ok(await until(async () => (await devices(eve)).length === 1, 5000), 'Eve turns them on for herself');
  await ana.desk.bringToFront(); await write(ben, eve, 'Hello Eve');
  ok(await ana.sees('Ben Bold', 'Hello Eve'), 'she gets her message');
  ok(await quiet(ana, () => write(ben, ana, 'Still for Ana only')), 'and none of Ana\'s');

  section('Ana comes back');
  await eve.page.bringToFront(); await eve.page.evaluate(async () => (await import('/legends/js/services/auth.js')).logout());
  await until(async () => (await devices(eve)).length === 0, 6000);
  const asked = ana.asked.length;
  await H.login(ana.page, { email: 'anapush@test.dev' });
  ok(await until(async () => (await devices(ana)).length === 2 && (await memory(ana)).here?.uid === ana.uid, 12000), 'her notifications are on again by themselves');
  ok(ana.asked.length === asked, 'without a question');
  await ana.desk.bringToFront(); await write(ben, ana, 'Welcome back');
  ok(await ana.sees(/^Ben Bold/, 'Welcome back'), 'and her messages arrive');
  ok(await quiet(ana, () => write(ben, eve, 'For Eve only')), 'Eve\'s don\'t');

  section('A sign-in that ends by itself');
  await ana.page.bringToFront();
  await ana.page.evaluate(async () => { const { auth } = await import('/legends/js/core/firebase.js'); await auth.signOut(); });
  ok(await until(async () => ana.device === null && !(await memory(ana)).here, 9000), 'the browser gives its address up');
  ok(await quiet(ana, () => write(ben, ana, 'Nobody is here')), 'nothing arrives any more');
  ok(await until(async () => (await devices(ana)).length === 1, 5000), 'and the server forgets the phone with the first message that can\'t be delivered');

  await end();
});

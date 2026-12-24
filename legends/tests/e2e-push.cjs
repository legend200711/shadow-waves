/**
 * e2e-push.cjs — NOTIFICATIONS ON PHONES AND COMPUTERS, as the person who gets them sees them, against the
 * emulators and the local Worker, in Chromium that really shows them and really is tapped (push-browser.cjs):
 *
 *   1. LEGENDS closed: a message shows, a second one replaces it, a tap opens LEGENDS on that conversation
 *   2. LEGENDS behind another tab: a tap brings that same window to the front
 *   3. LEGENDS in front: a small banner instead; nothing at all for what is on the screen already
 *   4. blocked people don't reach anyone; a kind that is off doesn't either
 *   5. a live is never ended by a tap: the host stays, and is told where to find it; after the live it opens
 * iPhones, iPads and Macs: e2e-push-iphone.cjs. Every kind of notice: e2e-push-kinds.cjs. Turning them on and
 * off, choices and devices: e2e-push-settings.cjs, e2e-push-devices.cjs. The server side: api-push.cjs.
 *
 *   node legends/tests/e2e-push.cjs   (emulators + static server + worker-dev running)
 */
const H = require('./harness.cjs');
const { suite, until, wait } = require('./push-browser.cjs');

suite(async ({ ok, section, phone, person, write, notices, banner, toast, hash, end }) => {
  const [ana, ben, cleo] = await Promise.all([phone('Ana', 'anapush'), person('Ben Bold', 'benbold'), person('Cleo', 'cleocat')]);
  const pages = () => ana.ctx.pages().filter(p => p !== ana.desk);

  section('Turning them on');
  await ana.page.waitForSelector('[data-push-offer]');
  await ana.page.click('[data-push-yes]');
  ok(await ana.sees('Notifications are on'), 'one tap on the offer, and the first notification arrives by itself');
  ok(ana.asked.length === 1 && ana.asked[0].tapped, 'the browser was asked once, and right after the tap');
  await ana.page.waitForFunction(() => !document.querySelector('[data-push-offer]'));

  /* ═══════════════ 1. LEGENDS is closed ═══════════════ */
  section('LEGENDS is closed');
  await ana.page.close();
  const before = ana.centre.all.length;
  await write(ben, ana, 'Hello Ana, are you there?');
  let n = await ana.sees('Ben Bold', 'Hello Ana, are you there?');
  ok(n, 'a message shows on the phone: who, and what');
  await write(ben, ana, 'I have news');
  n = await ana.sees('Ben Bold (2)', 'I have news');
  const waiting = ana.centre.open().filter(x => x.title.startsWith('Ben Bold'));
  ok(n && waiting.length === 1 && ana.centre.all.length === before + 2, `a second one takes its place and says how many (${waiting.map(x => x.title)})`);
  ok((await notices(ana)).filter(x => x.type === 'message' && !x.read).length === 2, 'both wait in the list under the bell');
  let opened = ana.ctx.waitForEvent('page', { timeout: 10000 }).catch(() => null);
  ana.centre.tap(n); let p = await opened;
  ok(p, 'a tap opens LEGENDS');
  ana.page = p;
  ok(await until(async () => await hash(p) === `#/messages/${ben.uid}`, 15000), `… on that conversation (${await hash(p)})`);
  ok(await until(() => p.evaluate(() => [...document.querySelectorAll('.bubble-row.them .bubble')].map(b => b.textContent).join('|') === 'Hello Ana, are you there?|I have news'), 8000), 'with both messages on the screen');
  ok(await until(async () => (await notices(ana)).filter(x => x.type === 'message').every(x => x.read), 6000), 'and both notices are read');
  ok(!ana.centre.open().some(x => x.title.startsWith('Ben Bold')), 'nothing of it is left on the phone');
  ok(await p.evaluate(() => window.__icon) === 0, `the number on the app's icon is gone (${await p.evaluate(() => window.__icon)})`);

  /* ═══════════════ 2. LEGENDS is behind something else ═══════════════ */
  section('LEGENDS is open, behind another tab');
  await H.go(p, '/live-feed');
  await ana.desk.bringToFront();
  ok(await until(() => p.evaluate(() => document.visibilityState === 'hidden'), 3000), '(another tab is in front)');
  await write(ben, ana, 'Look at this');
  n = await ana.sees(/^Ben Bold/, 'Look at this');
  ok(n, 'the phone shows it');
  ok(!(await banner(p)), 'LEGENDS itself shows nothing there');
  ok(await until(() => p.evaluate(() => window.__icon) === null ? false : p.evaluate(() => window.__icon === 1), 4000), 'the app\'s icon says 1');
  const windows = pages().length;
  ana.centre.tap(n);
  ok(await until(async () => await hash(p) === `#/messages/${ben.uid}`, 6000), 'a tap: that window goes to the conversation');
  ok(await until(() => p.evaluate(() => document.visibilityState === 'visible'), 3000) && pages().length === windows, 'it comes to the front; no second LEGENDS opens');

  /* ═══════════════ 3. LEGENDS is in front ═══════════════ */
  section('LEGENDS is open in front');
  await H.go(p, '/search');
  let shown = ana.centre.all.length;
  await write(ben, ana, 'Quick question');
  const b1 = await until(() => banner(p), 6000);
  ok(b1?.type === 'message' && b1.title === 'Ben Bold' && b1.body === 'Quick question', `a small banner says it (${JSON.stringify(b1)})`);
  await wait(1200);
  ok(ana.centre.all.length === shown, 'the phone itself stays quiet');
  await p.click('.nban-go');
  ok(await until(async () => await hash(p) === `#/messages/${ben.uid}`, 4000), 'a tap on the banner opens the conversation');
  await until(async () => (await notices(ana)).every(x => x.read), 6000);
  await write(ben, ana, 'Still there?');
  await p.waitForFunction(() => [...document.querySelectorAll('.bubble-row.them .bubble')].at(-1)?.textContent === 'Still there?');
  ok(await until(async () => (await notices(ana)).filter(x => x.text === 'Still there?').some(x => x.read), 6000), 'in the open conversation a new message counts as read at once');
  await wait(700);
  ok(!(await banner(p)) && ana.centre.all.length === shown, '… with no banner and no notification');
  await H.go(p, '/messages');
  await write(cleo, ana, 'Hi from Cleo');
  await p.waitForFunction(() => document.body.textContent.includes('Hi from Cleo'));
  await wait(900);
  ok(!(await banner(p)) && ana.centre.all.length === shown, 'in the list of conversations: no banner either, the list shows it');
  await H.go(p, '/notifications');
  await write(cleo, ana, 'And again');
  await p.waitForFunction(() => [...document.querySelectorAll('[data-notif="message"]')].some(x => x.textContent.includes('And again')));
  await wait(900);
  ok(!(await banner(p)) && ana.centre.all.length === shown, 'on the Notifications page: the list shows it, no banner');
  // The banner's part starts some seconds after LEGENDS itself. What comes in between must not get lost.
  await p.reload(); await p.waitForSelector('#nav .nav-item, .app nav a, .app nav button');
  await H.go(p, '/search'); shown = ana.centre.all.length;
  await write(ben, ana, 'Just after the start');
  ok(await until(async () => (await banner(p))?.body === 'Just after the start', 9000) && ana.centre.all.length === shown, 'a message in the very first seconds gets its banner too');
  // A banner goes when it is pushed away.
  await H.go(p, '/search');
  await write(cleo, ana, 'One more');
  await until(async () => (await banner(p))?.body === 'One more', 6000);
  const box = await p.locator('.nban.in').boundingBox();
  await p.mouse.move(box.x + 120, box.y + 40); await p.mouse.down(); await p.mouse.move(box.x + 120, box.y + 5, { steps: 4 }); await p.mouse.up();
  ok(await until(async () => !(await banner(p)), 1500), 'pushed upwards, the banner goes away');
  ok(await hash(p) === '#/search', '… and nothing is opened by that');

  /* ═══════════════ 4. Who and what doesn't reach me ═══════════════ */
  section('Blocked people, and what is switched off');
  await p.evaluate(async () => { const P = await import('/legends/js/services/push.js'); await P.saveChoices({ off: ['messages'] }); });
  await ana.desk.bringToFront();
  shown = ana.centre.all.length;
  await write(ben, ana, 'While messages are off');
  await until(async () => (await notices(ana)).some(x => x.text === 'While messages are off'), 5000); await wait(1500);
  ok(ana.centre.all.length === shown, 'messages switched off: the phone stays quiet, the list still has it');
  await p.bringToFront(); await H.go(p, '/search');
  await write(ben, ana, 'Off and open'); await wait(1500);
  const none = await banner(p);
  ok(!none, `… and no banner${none ? ` (${JSON.stringify(none)})` : ''}`);
  // Ben's message must be done with first: the Worker reads the choices as it sends, so switching messages
  // back on too soon lets his through, and it would look like the blocked one's below.
  await wait(4000);
  await p.evaluate(async uid => { const P = await import('/legends/js/services/push.js'); await P.saveChoices({ off: [] }); await (await import('/legends/js/services/social.js')).block(uid); }, cleo.uid);
  await ana.desk.bringToFront();
  shown = ana.centre.all.length;
  // Past the app's own check, as a changed app could: the database refuses the notice, and the Worker has nothing to send.
  await cleo.page.evaluate(async uid => (await import('/legends/js/services/notifications.js')).notify(uid, 'follow', {}), ana.uid); await wait(1500);
  ok(ana.centre.all.length === shown, 'somebody I blocked can\'t reach my phone');
  await p.evaluate(async uid => (await import('/legends/js/services/social.js')).unblock(uid), cleo.uid);

  /* ═══════════════ 5. My live is never ended by a tap ═══════════════ */
  section('While I host a live');
  await write(ben, ana, 'Can I join?');
  const early = await ana.sees(/^Ben Bold/, 'Can I join?');
  ok(early, '(a message that came before the live is still on the phone)');
  await p.bringToFront(); await H.go(p, '/go-live');
  await p.fill('#liveTitle', 'Night talk');
  await p.evaluate(() => { const sw = document.querySelector('[data-record-row] input'); if (sw?.checked) sw.click(); });
  await until(() => p.evaluate(() => document.querySelector('[data-start-live]').style.pointerEvents !== 'none'), 3000);
  await p.click('[data-start-live]');
  ok(await until(async () => await hash(p) === `#/live/${ana.uid}` && (await H.adminGet(`liveRooms/${ana.uid}`))?.status === 'live', 20000), '(Ana is live)');
  await until(() => p.evaluate(() => document.querySelector('.room')?.dataset.myRole === 'host'), 8000);
  shown = ana.centre.all.length;
  await write(ben, ana, 'You are live!'); await wait(1800);
  ok(!(await banner(p)) && ana.centre.all.length === shown, 'nothing covers the live screen of its host');
  await ana.desk.bringToFront();
  await write(ben, ana, 'Can you hear me?'); await wait(1800);
  ok(ana.centre.all.length === shown, 'nothing rings into the live, also with LEGENDS behind something else');
  ana.centre.tap(early);
  ok(await toast(p, 'Opening that would end your live'), 'a tap: LEGENDS says that opening it would end the live');
  await wait(600);
  ok(await hash(p) === `#/live/${ana.uid}` && (await H.adminGet(`liveRooms/${ana.uid}`)).status === 'live', '… and the live goes on');
  ok((await notices(ana)).filter(x => ['Can I join?', 'Can you hear me?'].includes(x.text) && !x.read).length === 2, 'the messages still wait under the bell');
  await p.bringToFront();
  await p.evaluate(async uid => (await import('/legends/js/services/live.js')).endRoom(uid), ana.uid);
  await until(() => p.evaluate(() => !document.querySelector('.room[data-my-role="host"]')), 8000);
  await ana.desk.bringToFront();
  await write(ben, ana, 'That was great');
  n = await ana.sees(/^Ben Bold/, 'That was great');
  ana.centre.tap(n);
  ok(n && await until(async () => await hash(p) === `#/messages/${ben.uid}`, 6000), 'once the live has ended, a tap opens the conversation');

  await end();
});

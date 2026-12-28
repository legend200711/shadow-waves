/**
 * e2e-read-aloud.cjs — ⋯ → Read comments aloud (ui/read-aloud.js): only on the phone of whoever switched it on, for this
 * live or every live. The phone's voice is a stand-in that writes down what it is told to say.
 */
const { kit, H, wait, until, OUT } = require('./live-mods-kit.cjs');

(async () => {
  const K = await kit(), { ok, section } = K;
  const [ana, vic, sam] = await Promise.all([['Ana Live', 'analive'], ['Vic View', 'vicview'], ['Sam View', 'samview']].map(a => K.mk(...a)));
  const fake = () => {
    window.__said = []; window.__voice = { ms: 50, block: false }; let cur = null, stopped = 0;
    window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
    const S = { speak(u) {
      if (window.__voice.block) return setTimeout(() => u.onerror?.({ error: 'not-allowed' }), 5);
      const how = window.__voice.how; window.__tried = (window.__tried || 0) + 1;
      if (Date.now() - stopped < 200) return; // swallowed, as phones do right after a stop
      if (how === 'silent') { cur = u; window.__voice.how = ''; return; }                                    // never starts
      if (how === 'fails') { window.__voice.how = ''; return setTimeout(() => u.onerror?.({ error: 'synthesis-failed' }), 5); }
      window.__said.push(u.text); cur = u; setTimeout(() => u.onstart?.({}), 1);
      if (how === 'endless') { window.__voice.how = ''; return setTimeout(() => { if (cur === u) cur = null; }, 100); } // never says it ended
      setTimeout(() => { if (cur === u) { cur = null; u.onend?.({}); } }, window.__voice.ms);
    }, resume() {}, getVoices: () => [{ lang: 'fr-FR', localService: true }, { lang: 'en-US', localService: true }], get speaking() { return !!cur; }, cancel() { const u = cur; cur = null; stopped = Date.now(); if (u) { window.__cancelled = (window.__cancelled || 0) + 1; setTimeout(() => u.onerror?.({ error: 'canceled' }), 1); } } };
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, get: () => S });
  };
  for (const x of [ana, vic, sam]) { await x.ctx.addInitScript(fake); await x.page.reload(); } await wait(1000);
  const said = x => x.page.evaluate(() => window.__said);
  const clear = x => x.page.evaluate(() => { window.__said = []; });
  const open = async x => { await K.closeSheets(x); await x.page.click('button[aria-label="More"]'); await x.page.locator('.action-item', { hasText: 'Read comments aloud' }).click(); await x.page.waitForSelector('[data-read]'); };
  const choose = async (x, v) => { await open(x); await x.page.click(`[data-read="${v}"]`); await x.page.waitForSelector(`[data-read="${v}"][aria-checked="true"]`); };
  const line = (id, text, from = sam, extra = {}) => H.adminSet(`liveRooms/${ana.uid}/liveMessages/${id}`, { type: 'chat', userId: from.uid, name: from.name || 'Sam View', avatar: '', text, createdAt: new Date(), ...extra });
  const hears = (x, s, ms = 6000) => until(async () => (await said(x)).some(t => t.includes(s)), ms);

  await K.startLive(ana, 'Read'); await K.join(ana, vic, sam);
  section('1. each person for themselves');
  await line('m0', 'before anybody listens'); await wait(1200);
  ok(!(await said(ana)).length && !(await said(vic)).length && !(await said(sam)).length, 'off for everybody to begin with');
  await open(vic); ok(await vic.page.locator('[data-read="off"][aria-checked="true"]').count() === 1 && /Only you hear it/.test(await vic.page.locator('[data-read-note]').textContent()), 'the sheet says off, and that only they hear it');
  await choose(vic, 'live'); await vic.page.screenshot({ path: `${OUT}/read-aloud.png` });
  ok(await hears(vic, 'Comments will be read'), 'on: a word right away, in the tap');
  await line('m1', 'love this song'); ok(await hears(vic, 'Sam View says: love this song'), 'a comment is read, with the name');
  ok(!(await said(ana)).length && !(await said(sam)).length, 'nobody else\'s phone says anything');
  ok(!(await said(vic)).some(t => /before anybody/.test(t)), 'older comments aren\'t read');
  await open(ana); ok(/use earbuds/.test(await ana.page.locator('[data-read-note]').textContent()), 'on stage: told to use earbuds');
  await choose(ana, 'live'); await line('m2', 'hello host'); ok(await hears(ana, 'hello host') && await hears(vic, 'hello host'), 'the host can have it too');

  section('2. what isn\'t read');
  await K.closeSheets(vic); await clear(vic); await line('m3', 'mine', vic); await line('m4', 'go to www.bad.com now'); await line('m5', '🔥🔥🔥'); for (let i = 0; i < 4; i++) await line(`m6${i}`, 'spam spam'); await line('m7', 'nice 🔥 soooooooo good');
  ok(await hears(vic, 'nice sooo good'), 'emoji and endless letters are taken out'); await wait(600);
  ok((await said(vic)).length === 3 && (await said(vic)).filter(t => /spam/.test(t)).length === 2, `not my own, a link, only emoji, or the same thing a third time (${JSON.stringify(await said(vic))})`);
  await vic.page.evaluate(() => { window.__voice.ms = 1500; }); await clear(vic);
  for (let i = 0; i < 9; i++) await line(`b${i}`, `busy number ${i}`);
  await hears(vic, 'busy number 8', 12000); const busy = await said(vic);
  ok(busy.length <= 8 && /number 8/.test(busy.at(-1)), `a busy chat: some are left out, the newest is read (${busy.length} of 9)`);
  await vic.page.evaluate(() => { window.__voice.ms = 4000; window.__cancelled = 0; }); await line('d1', 'something rude'); await hears(vic, 'something rude');
  await H.adminDelete(`liveRooms/${ana.uid}/liveMessages/d1`); ok(await until(() => vic.page.evaluate(() => window.__cancelled > 0), 3000), 'deleted while it is read: it stops');
  await vic.page.evaluate(() => { window.__voice.ms = 50; });

  section('3. a phone whose voice can\'t be trusted');
  for (const [how, what] of [['silent', 'it never starts'], ['fails', 'it fails'], ['endless', 'it never says that it ended']]) {
    await clear(vic); await vic.page.evaluate(h => { window.__voice.how = h; }, how);
    await line(`${how}1`, `first ${how}`); await line(`${how}2`, `second ${how}`);
    ok(await hears(vic, `second ${how}`, 9000) && (await said(vic)).filter(t => t.includes(`first ${how}`)).length === 1, `${what}: both comments are heard, once each`);
  }
  await choose(vic, 'off'); await clear(vic); await vic.page.click('[data-read="live"]'); ok(await hears(vic, 'Comments will be read'), 'off and on again');
  await until(() => vic.page.evaluate(() => !speechSynthesis.speaking)); await wait(300); // a tap while it is being said changes nothing
  await clear(vic); await vic.page.click('[data-read="live"]'); ok(await hears(vic, 'Comments will be read'), 'tapping it again says it again');
  await clear(vic); await line('r1', 'hi'); await wait(400); await line('r2', 'hi'); ok(await until(async () => (await said(vic)).length === 2, 5000), 'saying hi twice is read twice'); await K.closeSheets(vic);

  section('4. this live, or every live');
  await clear(vic); await H.go(vic.page, '/home'); await H.go(vic.page, `/live/${ana.uid}`); await vic.page.waitForSelector('button[aria-label="More"]'); await wait(1500);
  await line('e1', 'are you back'); await wait(1500); ok(!(await said(vic)).length, 'this live only: off after leaving it');
  await choose(vic, 'always'); await K.closeSheets(vic); await vic.page.reload(); await vic.page.waitForSelector('button[aria-label="More"]'); await wait(2500);
  await vic.page.evaluate(() => { window.__voice.block = true; }); await line('e2', 'every live now'); await wait(1200);
  ok(!(await said(vic)).length, 'a phone that wants a tap first says nothing yet');
  await vic.page.evaluate(() => { window.__voice.block = false; }); await open(vic); ok(await hears(vic, 'every live now'), 'every live: still on after a reload, and read after the first tap');
  await vic.page.click('[data-read="off"]'); await clear(vic); await line('e3', 'quiet please'); await wait(1500);
  ok(!(await said(vic)).length && await vic.page.evaluate(() => localStorage.getItem('legends.readAloud')) === null, 'off again: quiet, and forgotten');
  await K.closeSheets(vic, ana); await K.finish('Read aloud');
})().catch(e => { console.error('CRASH', e); process.exit(1); });

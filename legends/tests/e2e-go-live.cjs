/**
 * e2e-go-live.cjs — the Go Live button while the camera is still starting (views/go-live.js),
 * against the emulators + local Worker. The camera is the browser's test camera; the suite decides
 * when, and with what answer, the browser gives it to the page.
 *
 *   1. a tap before the camera is on counts: the button says it is waiting, a second tap changes
 *      nothing, and the live starts by itself, once, as soon as the camera is on, with the title and
 *      the choices as they are by then; the live goes on with the preview's camera
 *   2. the camera is refused: nothing starts by itself, the page says why and the button is back;
 *      whoever taps again goes live without a camera
 *   3. leaving the page while it waits: no live, and a camera that is allowed later is let go
 *   4. an account that can't go live is told at once, camera or not; a stop that comes while the
 *      button waits is respected too
 *   5. a start the database refuses: the message, the button back as it was, and the next tap works
 *   6. the camera already on: one tap starts the live at once
 *   7. the moderators' window opened while waiting doesn't stay over the live
 *   8. a double tap on the "Go Live" that opens the page doesn't start a live by accident
 *   9. phones upright and lying down, a tablet, a desktop: the title, the choices and the button are on
 *      the screen, and nothing moves when the button is tapped
 *
 *   node legends/tests/e2e-go-live.cjs   (emulators + static server + worker-dev running)
 */
const { kit, H, wait, until } = require('./live-mods-kit.cjs');

/** In the page: the browser's camera, given when the suite says so ('hold': it is still asking). */
const camera = mode => {
  const md = navigator.mediaDevices, c = window.__camera ||= { real: md.getUserMedia.bind(md), asking: [], given: [] };
  c.mode = mode;
  md.getUserMedia = async q => {
    if (c.mode === 'hold') await new Promise(r => c.asking.push(r));
    if (c.mode === 'refuse') throw new DOMException('Permission denied', 'NotAllowedError');
    const s = await c.real(q); c.given.push(s); return s;
  };
};
/** In the page: the person answers the browser. */
const answer = yes => { const c = window.__camera; c.mode = yes ? 'give' : 'refuse'; c.asking.splice(0).forEach(r => r()); };

(async () => {
  const K = await kit(), { ok, section } = K;
  const ana = await K.mk('Ana Live', 'analive', { width: 390, height: 780 });
  const room = () => K.roomDoc(ana), live = async () => (await room())?.status === 'live';
  const button = () => ana.page.evaluate(() => { const b = document.querySelector('[data-start-live]'); return b && { text: b.textContent.trim(), off: b.disabled, icon: !!b.querySelector('svg') }; });
  const says = () => ana.page.evaluate(() => document.querySelector('[data-live-status]')?.textContent || '');
  const hint = () => ana.page.evaluate(() => document.querySelector('[data-live-hint]')?.textContent || '');
  const hash = () => ana.page.evaluate(() => location.hash);
  const open = async mode => {
    await ana.page.evaluate(camera, mode); await ana.page.evaluate(() => { window.__camera.given = []; });
    await H.go(ana.page, '/go-live'); await ana.page.waitForSelector('[data-start-live]');
  };
  /** The button takes taps a moment after the page opens (see 8). */
  const ready = () => until(() => ana.page.evaluate(() => document.querySelector('[data-start-live]').style.pointerEvents !== 'none'), 3000);
  /** Taps where the button is, whatever it says now (a disabled one too). */
  const tap = async () => {
    await ready();
    const b = await ana.page.locator('[data-start-live]').boundingBox(); await ana.page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  };
  const started = async () => {
    if (await until(async () => (await hash()) === `#/live/${ana.uid}` && live(), 15000)) return true;
    console.log(`   on the screen: ${await ana.page.evaluate(() => `${location.hash} · button "${document.querySelector('[data-start-live]')?.textContent || ''}" · window "${document.querySelector('.scrim')?.textContent.replace(/\s+/g, ' ').slice(0, 120) || ''}"`)} · messages ${JSON.stringify(await K.toasts(ana))}`);
    return false;
  };
  const lines = async () => (await K.messages(ana)).filter(m => /started the live/.test(m.text || '')).length;
  const previewLetGo = () => ana.page.evaluate(() => { const g = window.__camera.given[0]; return !!g && g.getTracks().every(t => t.readyState === 'ended'); });
  /** The camera was asked for once, and the live sends that very one. */
  const keptOn = () => until(() => ana.page.evaluate(() => { const g = window.__camera.given, s = window.__legendsStages.filter(x => x.active).at(-1); return g.length === 1 && !!s && s.local.stream === g[0] && g[0].getTracks().length === 2 && g[0].getTracks().every(t => t.readyState === 'live' && t.enabled); }), 8000);
  const end = async () => {
    await ana.page.click('[data-end-live]'); await K.yes(ana);
    // The app tidies up and then opens the host's Legend File by itself.
    await until(async () => !(await live()) && (await hash()) === `#/legend/${ana.uid}`, 15000);
    await K.closeSheets(ana); await H.go(ana.page, '/home');
  };

  section('1. the tap comes before the camera');
  await open('hold');
  await ana.page.fill('#liveTitle', 'First title');
  await tap();
  let b = await button();
  ok(b.text === 'Waiting for your camera…' && b.off && b.icon, `the button says that it waits ("${b.text}")`);
  ok(/^Allow the camera/.test(await hint()) && /starts by itself/.test(await hint()), `and what for ("${await hint()}")`);
  await K.shot(ana, 'go-live-waiting');
  await wait(1500);
  ok(!(await live()) && (await hash()) === '#/go-live', 'nothing has started yet');
  await tap(); await ana.page.keyboard.press('Enter');
  await ana.page.fill('#liveTitle', 'The title in the end');
  await ana.page.evaluate(() => [...document.querySelectorAll('.live-setup .chips .chip')][2].click());
  const category = await ana.page.evaluate(() => document.querySelector('.live-setup .chip.active').textContent);
  ok(!await ana.page.isChecked('[data-record-row] input'), 'a replay is only recorded for who turns it on');
  await ana.page.click('[data-record-row] .switch'); await ana.page.click('[data-record-row] .switch'); // a replay, no: no replay
  ok((await button()).text === 'Waiting for your camera…', 'more taps, a new title, another category, no replay: it still waits');
  await ana.page.evaluate(answer, true);
  ok(await started(), 'the camera is on: the live starts by itself');
  const r1 = await room();
  ok(r1.title === 'The title in the end' && r1.category === category && r1.recordReplay === false, `with the title and the choices as they were by then ("${r1.title}", ${r1.category}, replay: ${r1.recordReplay})`);
  await wait(1200);
  ok(await lines() === 1, `once (${await lines()} "started the live" in the chat)`);
  ok(await keptOn(), 'the live goes on with the preview\'s camera and microphone, opened once');
  ok(await until(async () => (await K.playing(ana)).includes(ana.uid), 15000), 'and the live has a picture');
  await end();

  section('2. the camera is refused');
  await open('hold'); await tap();
  ok((await button()).off, 'the button waits');
  await ana.page.evaluate(answer, false);
  ok(await until(async () => { const x = await button(); return x.text === 'Go Live' && !x.off && x.icon; }, 4000), 'the button is back');
  ok(/unavailable/.test(await says()) && /You can still start the live/.test(await says()) && /^Once live/.test(await hint()), `the page says why ("${await says()}")`);
  await wait(1500);
  ok(!(await live()) && (await hash()) === '#/go-live', 'no live starts by itself without a camera');
  await tap();
  ok(await started(), 'whoever taps again goes live without one');
  await end();

  section('3. leaving while it waits');
  await open('hold'); await tap();
  await ana.page.click('.live-setup [aria-label="Close"]');
  ok(await until(async () => (await hash()) === '#/create', 4000), 'the X closes the page while the browser is still asking');
  await ana.page.evaluate(answer, true);
  ok(await until(previewLetGo, 6000), 'the camera, allowed too late, is let go at once');
  await wait(1500);
  ok(!(await live()) && (await hash()) === '#/create', 'and no live starts');

  section('4. an account that can\'t go live');
  await H.adminPatch(`users/${ana.uid}`, { moderation: { status: 'active', liveUntil: Date.now() + 3600000 } });
  await until(() => ana.page.evaluate(async () => (await import('/legends/js/core/store.js')).store.get().profile?.moderation?.liveUntil), 6000);
  await K.forget(ana); await open('hold'); await tap();
  ok(await K.told(ana, 'You can\'t go live until', 1500), 'told at once, while the camera is still starting');
  b = await button();
  ok(b.text === 'Go Live' && !b.off, 'the button doesn\'t wait for anything');
  const free = () => ana.page.evaluate(() => {
    const r = document.querySelector('[data-start-live]').getBoundingClientRect();
    return [...document.querySelectorAll('.toast')].every(t => { const q = t.getBoundingClientRect(); return q.bottom < r.top || q.top > r.bottom; });
  });
  await wait(350);
  ok(await free(), 'the message leaves the button free');
  await tap();
  ok(await until(async () => (await K.toasts(ana)).filter(t => t.includes('You can\'t go live until')).length === 2, 1500) && (await hash()) === '#/go-live', 'a second tap says it again, and the page stays');
  await H.adminPatch(`users/${ana.uid}`, { moderation: { status: 'active', liveUntil: null } });
  await until(() => ana.page.evaluate(async () => !(await import('/legends/js/core/store.js')).store.get().profile?.moderation?.liveUntil), 6000);
  const flag = on => H.adminSet('siteSettings/features', { live: on }).then(() => until(() => ana.page.evaluate(async on => ((await import('/legends/js/services/platform.js')).featureOn('live')) === on, on), 6000));
  await tap();
  ok((await button()).text === 'Waiting for your camera…', 'allowed again: the same button waits for the camera');
  await flag(false); await K.forget(ana);
  await ana.page.evaluate(answer, true);
  ok(await K.told(ana, 'Going live is paused', 5000), 'lives were paused in the meantime: the live doesn\'t start, and the page says so');
  ok(await until(async () => { const x = await button(); return x?.text === 'Go Live' && !x.off; }, 3000) && !(await live()), 'the button is back');

  section('5. a start the database refuses');
  await ana.page.evaluate(async () => { (await import('/legends/js/services/platform.js')).platform.get().features = { live: true }; }); // this phone doesn't know yet
  await K.forget(ana); await tap();
  ok(await until(async () => (await K.toasts(ana)).length > 0, 8000), `the app says that it failed ("${(await K.toasts(ana))[0]}")`);
  b = await until(async () => { const x = await button(); return x?.text === 'Go Live' && !x.off && x; }, 4000);
  ok(b?.icon && !(await live()), 'the button is back as it was, with its icon');
  ok(await free(), 'and the message leaves it free');
  await flag(true); await tap();
  ok(await started(), 'the next tap goes live');
  await end();

  section('6. the camera is already on');
  await open('give');
  await until(() => ana.page.evaluate(() => !!document.querySelector('.live-setup video')?.srcObject), 8000);
  ok(await says() === '' && (await button()).text === 'Go Live', 'the preview is on, the button is ready');
  await tap();
  ok((await button())?.text !== 'Waiting for your camera…' && await started(), 'one tap starts the live at once');
  ok(await keptOn(), 'the live goes on with the preview\'s camera and microphone, opened once');
  await end();

  section('7. the moderators\' window opened while waiting');
  await open('hold'); await tap();
  await ana.page.click('[data-mod-team]');
  ok(await until(async () => (await K.sheets(ana)) === 1, 6000), 'it opens as always');
  await ana.page.evaluate(answer, true);
  ok(await started() && await until(async () => (await K.sheets(ana)) === 0, 3000), 'the live starts, and the window doesn\'t stay over it');
  await end();

  section('8. a double tap on the "Go Live" that opens this page');
  await open('hold'); await tap(); // where the button is
  const spot = await ana.page.locator('[data-start-live]').boundingBox();
  await H.go(ana.page, '/live-feed'); await ana.page.waitForSelector('[data-go-live]');
  for (const ms of [60, 250, 450]) {
    const at = await ana.page.locator('[data-go-live]').boundingBox();
    await ana.page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    await ana.page.waitForSelector('[data-start-live]'); await wait(ms);
    const there = await ana.page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.live-setup'), { x: spot.x + spot.width / 2, y: spot.y + spot.height / 2 });
    await ana.page.mouse.click(spot.x + spot.width / 2, spot.y + spot.height / 2); await wait(150);
    b = await button();
    ok(there && b?.text === 'Go Live' && !b.off, `the second tap, ${ms} ms after the page opened, starts nothing`);
    await H.go(ana.page, '/live-feed'); await ana.page.waitForSelector('[data-go-live]');
  }
  await ana.page.evaluate(answer, true); await wait(600);
  ok(!(await live()), 'and no live has started');

  section('9. every screen: the whole page is on it, and nothing moves with the tap');
  for (const [width, height] of [[320, 568], [360, 640], [390, 844], [568, 320], [640, 360], [667, 375], [844, 390], [932, 430], [768, 1024], [1366, 768]]) {
    await ana.page.setViewportSize({ width, height });
    await open('hold'); await ready(); await ana.page.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove()));
    const look = () => ana.page.evaluate(() => {
      const R = e => e.getBoundingClientRect(), out = [], b = document.querySelector('[data-start-live]'), hint = document.querySelector('[data-live-hint]'), title = document.querySelector('#liveTitle');
      const parts = [['the title', title], ...[...document.querySelectorAll('.live-setup .chip')].map(c => [c.textContent, c]), ['the replay switch', document.querySelector('[data-record-row] .switch')], ['Moderators', document.querySelector('[data-mod-team]')], ['the button', b], ['its line', hint]];
      for (const [name, e] of parts) {
        let r = R(e);
        if (e.matches('.chip') && getComputedStyle(e.parentNode).flexWrap === 'nowrap') { e.scrollIntoView({ inline: 'center', block: 'nearest' }); r = R(e); } // one row that scrolls sideways
        if (r.left < 0 || r.right > innerWidth + 0.5 || r.top < 0 || r.bottom > innerHeight + 0.5) out.push(`${name} is off the screen (${Math.round(r.top)}–${Math.round(r.bottom)})`);
        else if (!e.disabled && e !== hint) { const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); if (!e.contains(at)) out.push(`${name} is covered`); }
      }
      for (const e of document.querySelectorAll('.live-setup .room-top > :is(button, .pill)')) { const a = R(e), t = R(title); if (a.left < t.right && a.right > t.left && a.top < t.bottom && a.bottom > t.top) out.push(`${e.getAttribute('aria-label') || e.textContent} lies over the title`); }
      if (b.scrollWidth > b.clientWidth + 1 || R(b).height > 60) out.push('the button\'s text doesn\'t fit');
      if (R(hint).top < R(b).bottom) out.push('the line is over the button');
      return { out, at: [title, b].map(e => Math.round(R(e).top)).join() };
    });
    const before = await look(); await tap(); await wait(120); const after = await look(), bad = [...new Set([...before.out, ...after.out])];
    if (before.at !== after.at) bad.push(`the page moved with the tap (${before.at} → ${after.at})`);
    ok(!bad.length && (await button()).off, `${width}×${height}${bad.length ? `: ${bad.join(', ')}` : ''}`);
    await K.shot(ana, `go-live-waiting-${width}x${height}`);
    await H.go(ana.page, '/home');
  }
  await ana.page.evaluate(answer, true); await wait(500);
  ok(!(await live()), 'none of these started a live after the page was left');

  section('10. from the preview to the live');
  await ana.page.setViewportSize({ width: 390, height: 780 });
  /** From the tap on: the longest time without my own moving picture on the screen. */
  const watchPicture = () => ana.page.evaluate(() => {
    const w = window.__w = { dark: 0, since: null, live: null, from: performance.now() };
    const look = () => {
      const on = [...document.querySelectorAll('.live-setup video, .stage video')].some(v => v.readyState >= 2 && !v.paused && v.srcObject?.active && v.getBoundingClientRect().height > 100), now = performance.now();
      if (on) w.since = null; else { w.since ??= now; w.dark = Math.max(w.dark, now - w.since); }
      if (on && w.live == null && location.hash.startsWith('#/live/')) w.live = now - w.from;
      if (now - w.from < 5000) requestAnimationFrame(look);
    }; look();
  });
  for (const music of [false, true]) {
    await ana.page.evaluate(m => localStorage.setItem('legends.sound', m ? 'music' : 'voice'), music);
    await open('give'); await ready(); await wait(1200);
    // Opening a camera again would take a real phone a while.
    await ana.page.evaluate(() => { const c = window.__camera, real = c.real; c.real = async q => { await new Promise(r => setTimeout(r, 1500)); return real(q); }; });
    await watchPicture(); await tap(); ok(await started() && await keptOn(), 'the live starts with the camera that is on'); await wait(5000);
    const w = await ana.page.evaluate(() => window.__w);
    ok(w.dark < 300 && w.live != null && w.live < 3000, `no black screen on the way (at most ${Math.round(w.dark)} ms; in the live after ${Math.round(w.live)} ms)`);
    const mic = await ana.page.evaluate(() => { const s = window.__legendsStages.filter(x => x.active).at(-1), m = s.local.audio.getSettings(); return { mode: s.sound, echo: m.echoCancellation, noise: m.noiseSuppression }; });
    ok(mic.echo && mic.noise === !music && mic.mode === (music ? 'music' : 'voice'), `the microphone is as chosen under Sound (${JSON.stringify(mic)})`);
    ok(!await ana.page.$('[data-early-camera]'), 'and the live\'s own picture has taken over');
    await end(); ok(await until(previewLetGo, 5000), 'the live over: camera and microphone are off');
    await ana.page.evaluate(() => { delete window.__camera; }); await ana.page.reload(); await wait(1500);
  }
  await ana.page.evaluate(() => localStorage.removeItem('legends.sound'));
  await open('give'); await ready(); await wait(800); await ana.page.evaluate(() => window.__camera.given[0].getVideoTracks()[0].stop());
  await tap(); ok(await started() && await until(async () => (await K.playing(ana)).includes(ana.uid), 15000), 'a preview camera that has stopped: the live opens it again');
  await end(); ok(await until(() => ana.page.evaluate(() => window.__camera.given.every(s => s.getTracks().every(t => t.readyState === 'ended'))), 5000), 'and nothing is left on');
  await K.finish('Go Live');
})().catch(e => { console.error('CRASH', e); process.exit(1); });

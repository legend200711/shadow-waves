/**
 * e2e-keep-awake.cjs — the screen stays on during a live (core/keep-awake.js), against the emulators +
 * local Worker. The browser's own screen lock is replaced by one the suite can look at, take away and refuse.
 *
 *   1. nothing is held before the live; it is held once for the host and for a viewer during it
 *   2. the page is hidden (the browser lets go) and shown again: held again
 *   3. a refusal (battery saver) doesn't touch the live, and a tap asks again
 *   4. leaving, and a live that ends: the phone may sleep again
 *   5. a browser without the feature: the live works as before
 *   6. an iPhone, which says yes only right after a tap until it has said yes once: held without another tap,
 *      however long the live takes to open; and a lock lost while the page is on the screen comes back by itself
 *
 *   node legends/tests/e2e-keep-awake.cjs   (emulators + static server + worker-dev running)
 */
const { kit, H, wait, until } = require('./live-mods-kit.cjs');

const fakeLock = () => {
  const W = window.__wake = { held: [], asked: 0, refuse: false };
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async type => {
    W.asked++;
    if (W.refuse) throw new DOMException('Low battery', 'NotAllowedError');
    const l = { type, released: false, release: async () => { l.released = true; W.held = W.held.filter(x => x !== l); } };
    W.held.push(l); return l;
  } } });
};
/** Says yes only within a second of a tap, until it has said yes once. */
const iPhoneLock = () => {
  const lock = navigator.wakeLock, ask = lock.request; let tapped = -1e9, trusted = false;
  addEventListener('click', () => { tapped = performance.now(); }, true);
  lock.request = async type => {
    if (!trusted && performance.now() - tapped > 1000) { window.__wake.asked++; throw new DOMException('A tap is needed', 'NotAllowedError'); }
    trusted = true; return ask(type);
  };
};
const noLock = () => { delete Navigator.prototype.wakeLock; Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: undefined }); };
/** What a browser does when the page is hidden or shown: the lock goes with the page. */
const turn = hidden => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
  if (hidden) for (const l of [...window.__wake.held]) l.release();
  document.dispatchEvent(new Event('visibilitychange'));
};

(async () => {
  const K = await kit(), { ok, section } = K;
  const ana = await K.mk('Ana Live', 'analive'), vic = await K.mk('Vic View', 'vicview'), old = await K.mk('Old Phone', 'oldphone');
  await ana.page.evaluate(fakeLock); await vic.page.evaluate(fakeLock); await old.page.evaluate(noLock);
  const held = x => x.page.evaluate(() => window.__wake.held.filter(l => l.type === 'screen').length);
  const asked = x => x.page.evaluate(() => window.__wake.asked);
  const holds = (x, n, ms = 6000) => until(async () => (await held(x)) === n, ms);
  const live = async () => (await K.roomDoc(ana))?.status === 'live';

  section('1. during the live');
  await H.go(ana.page, '/go-live'); await ana.page.waitForSelector('[data-start-live]');
  ok(await held(ana) === 0 && await asked(ana) === 0, 'nothing is held before the live');
  await K.startLive(ana, 'Awake');
  ok(await holds(ana, 1), 'the host\'s screen stays on');
  await K.join(ana, vic, old);
  ok(await holds(vic, 1), 'a viewer\'s screen too');

  section('2. away and back');
  await ana.page.evaluate(turn, true); await wait(400);
  ok(await held(ana) === 0, 'the page is hidden: the browser has let go, and it isn\'t asked meanwhile');
  await ana.page.evaluate(turn, false);
  ok(await holds(ana, 1), 'back on the live: held again');
  await ana.page.mouse.click(200, 300); await wait(300); await ana.page.mouse.click(200, 300); await wait(300);
  ok(await held(ana) === 1, 'taps don\'t ask for a second one');

  section('3. the browser refuses');
  await ana.page.evaluate(() => { window.__wake.refuse = true; }); await ana.page.evaluate(turn, true); await ana.page.evaluate(turn, false); await wait(500);
  ok(await held(ana) === 0 && await live() && await K.has(ana, '#liveChatInput'), 'the live goes on');
  await ana.page.evaluate(() => { window.__wake.refuse = false; });
  await ana.page.mouse.click(200, 300);
  ok(await holds(ana, 1), 'the next tap asks again');

  section('4. the end');
  await H.go(vic.page, '/home');
  ok(await holds(vic, 0), 'a viewer who leaves: the phone may sleep');
  await H.go(vic.page, `/live/${ana.uid}`); ok(await holds(vic, 1), 'and back in: it stays on');
  ok(await K.has(old, '#liveChatInput') && !old.page.errors.length, `a browser without the feature is in the live as before (${JSON.stringify(old.page.errors).slice(0, 200)})`);
  await ana.page.click('[data-end-live]'); await K.yes(ana);
  ok(await until(async () => !(await live()), 15000) && await holds(ana, 0), 'the host ends the live: the phone may sleep');
  ok(await until(() => K.has(vic, '.room-ended'), 15000) && await holds(vic, 0), 'and so may a viewer\'s, still on the "ended" screen');
  const before = await asked(vic); await vic.page.mouse.click(5, 300); await vic.page.evaluate(turn, true); await vic.page.evaluate(turn, false); await wait(400);
  ok(await asked(vic) === before && await held(vic) === 0, 'nothing asks for it any more');

  section('6. an iPhone');
  const ivy = await K.mk('Ivy Phone', 'ivyphone');
  await ivy.page.evaluate(fakeLock); await ivy.page.evaluate(iPhoneLock);
  // The camera takes 2.5 s: the live opens long after the tap.
  await ivy.page.evaluate(() => { const m = navigator.mediaDevices, get = m.getUserMedia.bind(m); m.getUserMedia = async c => { await new Promise(r => setTimeout(r, 2500)); return get(c); }; });
  await H.go(ivy.page, '/go-live'); await wait(700);
  ok(await asked(ivy) === 0, 'nothing is asked before the tap');
  await ivy.page.click('[data-start-live]');
  ok(await holds(ivy, 1, 1000), 'held from the tap on Go Live');
  await ivy.page.waitForSelector('#liveChatInput', { timeout: 30000 });
  ok(await holds(ivy, 1, 2000), 'and in the live, without another tap'); await wait(1500);
  ok(await held(ivy) === 1, 'once');
  await ivy.page.evaluate(() => window.__wake.held.forEach(l => l.release()));
  ok(await holds(ivy, 1, 8000), 'lost while the page is on the screen: held again by itself');
  await ivy.page.click('[data-end-live]'); await K.yes(ivy);
  ok(await holds(ivy, 0, 15000), 'the live ends: the phone may sleep');
  await K.finish('The screen stays on');
})().catch(e => { console.error('CRASH', e); process.exit(1); });

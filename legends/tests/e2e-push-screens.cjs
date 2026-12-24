/**
 * e2e-push-screens.cjs — the screens about notifications on a small phone, a phone lying down, a tablet and a
 * computer: the offer, the card on the Notifications page, Settings with everything that opens from it, the
 * steps for an iPhone and for a browser that blocks them, and the banner with a long name and a long message.
 * Measured on each: everything is on the screen, no text is cut off or runs into something else, what can be
 * tapped is big enough and really gets the tap. Pictures go to legends/tests/output/push-*.png.
 *
 *   node legends/tests/e2e-push-screens.cjs   (emulators + static server + worker-dev running)
 */
const fs = require('fs'), path = require('path');
const H = require('./harness.cjs');
const { suite, until, wait } = require('./push-browser.cjs');
const OUT = path.join(__dirname, 'output'); fs.mkdirSync(OUT, { recursive: true });
const SIZES = [['small phone', 360, 640], ['phone lying down', 844, 390], ['tablet', 820, 1180], ['computer', 1366, 768]];

/** In the page: what is wrong with the box `sel` and everything in it. */
const faults = sel => {
  const box = [...document.querySelectorAll(sel)].pop(), out = [], W = innerWidth;
  if (!box) return [`${sel} isn't there`];
  if (document.documentElement.scrollWidth > W + 1) out.push(`the page is ${document.documentElement.scrollWidth} wide`);
  const seen = e => { const s = getComputedStyle(e), r = e.getBoundingClientRect(); return s.visibility !== 'hidden' && s.display !== 'none' && r.width > 0 && r.height > 0; };
  for (const e of [box, ...box.querySelectorAll('*')]) {
    if (!seen(e) || e.closest('svg') && e.tagName !== 'svg') continue;
    const r = e.getBoundingClientRect(), what = (e.textContent || e.className || e.tagName).toString().trim().slice(0, 30);
    if (r.left < -0.5 || r.right > W + 0.5) out.push(`"${what}" sticks out (${Math.round(r.left)}–${Math.round(r.right)} of ${W})`);
    const own = [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()), s = getComputedStyle(e);
    if (own && e.scrollWidth > e.clientWidth + 1 && s.overflow !== 'visible' && s.textOverflow !== 'ellipsis') out.push(`"${what}" is cut off`);
    if (own && parseFloat(s.fontSize) < 10) out.push(`"${what}" is tiny (${s.fontSize})`);
  }
  for (const e of box.querySelectorAll('button, [role=button], .switch')) {
    if (!seen(e)) continue;
    e.scrollIntoView({ block: 'center' });
    const r = e.getBoundingClientRect(), what = (e.getAttribute('aria-label') || e.textContent || e.className).trim().slice(0, 30);
    if (r.height < 24 || r.width < 24) out.push(`"${what}" is too small to tap (${Math.round(r.width)}×${Math.round(r.height)})`);
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (!top || !(e.contains(top) || top.contains(e))) out.push(`"${what}" is covered by ${top?.className || top?.tagName || 'nothing'}`);
  }
  return [...new Set(out)];
};

suite(async ({ ok, section, phone, person, write, banner, end }) => {
  const [ana, ben, mac] = await Promise.all([phone('Ana', 'anapush', { answer: 'denied' }), person('Bartholomew Alexander Longname of the Northern Shadows', 'benlong'), phone('Ana\'s other one', null)]);
  await H.login(mac.page, { email: 'anapush@test.dev' });
  const p = ana.page, has = sel => p.evaluate(s => !!document.querySelector(s), sel);
  const size = async (w, h) => { ana.viewport = { width: w, height: h }; await p.setViewportSize(ana.viewport); await wait(150); };
  const closeSheets = async () => { for (let i = 0; i < 20 && await has('.scrim'); i++) { await p.keyboard.press('Escape'); await wait(120); } };
  const toasts = () => until(() => p.evaluate(() => !document.querySelector('.toast')), 9000);
  /** Measures one thing at every size, and takes its pictures. */
  async function look(name, sel, what, { before = async () => {}, after = async () => {} } = {}) {
    const bad = [];
    for (const [label, w, h] of SIZES) {
      await size(w, h); await before();
      const f = await p.evaluate(faults, sel); if (f.length) bad.push(`${label}: ${f.join('; ')}`);
      await p.evaluate(s => [...document.querySelectorAll(s)].pop()?.scrollIntoView({ block: 'center' }), sel);
      await p.screenshot({ path: path.join(OUT, `push-${name}-${w}.png`) }); await after();
    }
    ok(!bad.length, `${what}${bad.length ? `: ${bad.join(' | ').slice(0, 700)}` : ` (${SIZES.map(s => s[1]).join(', ')} wide)`}`);
  }

  section('The offer');
  await p.waitForSelector('[data-push-offer]');
  await H.go(p, '/live-feed'); await look('offer', '[data-push-offer]', 'the offer under the top bar');
  await H.go(p, '/home'); await look('offer-home', '[data-push-offer]', '… and on the Home page, over the videos');
  await H.go(p, '/notifications'); await p.waitForSelector('[data-push-offer]'); await look('card', '[data-push-offer]', 'the card on the Notifications page');

  section('Blocked');
  await p.click('[data-push-yes]'); await p.waitForSelector('.scrim.open .push-steps');
  await look('blocked', '.scrim.open .sheet', 'the way out when they are blocked');
  await closeSheets(); await H.go(p, '/settings?show=notifications'); await p.waitForSelector('[data-push-here="blocked"]');
  await look('settings-blocked', '[data-push-settings]', 'Settings while they are blocked');

  section('Settings');
  await ana.desk.bringToFront(); await ana.allow('granted'); await p.bringToFront(); await p.waitForSelector('[data-push-here="ok"]');
  await Promise.all([p.click('[data-push-here] .switch'), mac.page.waitForSelector('[data-push-offer]').then(() => mac.page.click('[data-push-yes]'))]);
  await p.waitForSelector('[data-push-here="on"]'); await mac.sees('Notifications are on');
  await H.go(p, '/home'); await H.go(p, '/settings?show=notifications'); await p.waitForSelector('[data-push-devices]'); await toasts();
  await look('settings', '[data-push-settings]', 'the group in Settings');
  // "Choose" and the bell lead right to it: its title and the first switch stand free under the top bar
  // (which floats over the Home page, so the way from there is a different one).
  const away = [];
  for (const [label, w, h] of SIZES) for (const from of ['/home', '/notifications']) {
    await size(w, h); await H.go(p, from); await H.go(p, '/settings?show=notifications'); await p.waitForSelector('[data-push-here="on"]'); await wait(300);
    const at = await p.evaluate(() => { const r = s => document.querySelector(s).getBoundingClientRect(); return { bar: r('.topbar').bottom, title: r('#setNotifications').top, row: r('[data-push-here]').bottom, end: Math.min(innerHeight, r('.nav').top || innerHeight) }; });
    if (at.title < at.bar || at.title > at.bar + 40 || at.row > at.end) away.push(`${label} from ${from}: title at ${Math.round(at.title)}, the bar ends at ${Math.round(at.bar)}, the first row at ${Math.round(at.row)} of ${Math.round(at.end)}`);
  }
  ok(!away.length, `the way there shows its title and the first switch${away.length ? `: ${away.join(' | ')}` : ''}`);
  await p.click('[data-push-kinds]'); await p.waitForSelector('.scrim.open [data-push-kind]'); await look('kinds', '.scrim.open .sheet', 'what to hear about'); await closeSheets();
  await p.evaluate(() => document.querySelector('[data-push-devices]').click()); await p.waitForSelector('.scrim.open [data-push-remove]'); await look('devices', '.scrim.open .sheet', 'the other devices'); await closeSheets();
  await p.evaluate(async () => (await import('/legends/js/ui/push-ui.js')).homeScreenSheet()); await p.waitForSelector('.scrim.open .push-steps'); await look('home-screen', '.scrim.open .sheet', 'the steps to the Home Screen'); await closeSheets();

  section('The banner');
  let i = 0, dots = 0;
  await H.go(p, '/search');
  await look('banner', '.nban', 'a long name and a long message', {
    before: async () => { const text = `${++i}: I wanted to tell you about the evening we had planned, because everything is different now and I need your help with it. https://example.com/averyveryverylongaddresswithoutanyspaceinit`; await write(ben, ana, text); await until(async () => (await banner(p))?.body.startsWith(`${i}:`), 6000); await wait(350); if ((await banner(p))?.body.endsWith('…')) dots++; },
    after: async () => { await p.evaluate(() => document.querySelector('.nban .icon-btn').click()); await until(async () => !(await banner(p)), 2000); await wait(300); } });
  ok(dots === SIZES.length, 'a text that goes on says so: "…"');

  await end();
});

/**
 * e2e-live-mods-screens.cjs — LIVE MODERATORS on every kind of screen (LEGENDS_LIVE_MODERATORS.md):
 * small and large phones upright, a phone lying down, tablets, a laptop and a desktop, against the
 * emulators + local Worker.
 *
 * On each size, for the host and for a trusted moderator:
 *   · the live: the shield is there and nothing covers it; the buttons don't run into the chat, the
 *     pinned message, the camera's controls or the edge; the pinned message is above the chat
 *   · every tab of the dashboard fits: nothing sticks out sideways, texts aren't squeezed, buttons
 *     are big enough for a finger, the last thing in each tab can be scrolled into view
 *   · the sheet for one person, the mute form and the emergency shutdown dialog: every button can be
 *     reached and tapped
 *   · a viewer's warning, and the text box while muted
 *   · the Moderators row on the Go Live page, and its window
 *
 *   node legends/tests/e2e-live-mods-screens.cjs   (emulators + static server + worker-dev running)
 *   SIZES=320x568,844x390 for some of them only
 */
const { kit, H, wait, until } = require('./live-mods-kit.cjs');
const SCREENS = [
  ['very small phone', 320, 568], ['small phone', 360, 640], ['phone', 390, 844], ['large phone', 430, 932],
  ['small phone lying down', 640, 360], ['phone lying down', 844, 390], ['tablet', 768, 1024], ['tablet lying down', 1024, 768], ['laptop', 1366, 768], ['desktop', 1920, 1080],
].filter(([, w, h]) => !process.env.SIZES || process.env.SIZES.split(',').includes(`${w}x${h}`));

/** In the page: what is wrong with how the open sheet's content sits (empty = nothing). */
const sheetProblems = min => {
  const panel = [...document.querySelectorAll('.scrim.open .sheet')].pop(); if (!panel) return ['no sheet open'];
  const out = [], P = panel.getBoundingClientRect(), name = e => (e.getAttribute('aria-label') || e.textContent || e.className).replace(/\s+/g, ' ').trim().slice(0, 40);
  if (P.left < -1 || P.right > innerWidth + 1 || P.top < -1 || P.bottom > innerHeight + 1) out.push(`the sheet is off the screen (${[P.left, P.top, P.right, P.bottom].map(Math.round)})`);
  for (const box of [panel, ...panel.querySelectorAll('.sheet-body, .mod-pane, .mod-panel, .mod-fold-body, .mod-add')]) if (box.scrollWidth > box.clientWidth + 1 && getComputedStyle(box).overflowX !== 'visible') out.push(`sideways scrolling in ${box.className} (${box.scrollWidth} > ${box.clientWidth})`);
  for (const e of panel.querySelectorAll('button, input, textarea, .mod-perm, .list-item, .mod-row, .mod-entry, .mod-msg')) {
    if (!e.checkVisibility?.() || e.closest('.chips') || e.closest('.switch')) continue;
    const r = e.getBoundingClientRect(); if (!r.width) continue;
    if (r.left < P.left - 1 || r.right > P.right + 1) out.push(`"${name(e)}" sticks out of the sheet`);
    if (e.tagName === 'BUTTON' && r.height < min && !e.classList.contains('mod-about')) out.push(`"${name(e)}" is only ${Math.round(r.height)} px high`);
  }
  // Names, titles and buttons must not be crushed to a few letters
  for (const e of panel.querySelectorAll('.mod-name b, .list-item .name, .mod-act span, .mod-tabs button span:not(.badge), .btn, .mod-perm .small')) {
    if (!e.checkVisibility?.()) continue;
    if (e.scrollWidth > e.clientWidth + 1 && e.clientWidth < 60) out.push(`"${name(e)}" is squeezed to ${e.clientWidth} px`);
  }
  return [...new Set(out)];
};
/** In the page: every button of the open sheet can be scrolled to and tapped (nothing on top of it). */
const untappable = () => {
  const panel = [...document.querySelectorAll('.scrim.open .sheet')].pop(), out = [];
  for (const b of panel.querySelectorAll('button, .switch')) {
    if (!b.checkVisibility?.()) continue;
    b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const r = b.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, hit = document.elementFromPoint(x, y);
    if (hit?.closest('.toast, .emu-badge')) continue; // a message that goes away by itself
    if (!hit || !(b.contains(hit) || hit.contains(b))) out.push(`${(b.getAttribute('aria-label') || b.textContent).trim().slice(0, 40) || b.className} → ${hit?.className || 'nothing'}`);
  }
  return out;
};
/** In the page: with the widest number on People and Chat at once, whose name is cut off in the tabs? */
const cutTabs = () => {
  for (const b of document.querySelectorAll('.mod-tabs [data-mod-tab="people"], .mod-tabs [data-mod-tab="chat"]')) {
    const n = b.querySelector('.badge') || b.appendChild(Object.assign(document.createElement('span'), { className: 'badge' })); n.textContent = '9+';
  }
  return [...document.querySelectorAll('.mod-tabs button span:not(.badge)')].filter(s => s.scrollWidth > s.clientWidth + 1).map(s => `the tab "${s.textContent}" is cut off`);
};
/** In the page: what is wrong with the live screen's own buttons, chat and pinned message. */
const liveProblems = () => {
  const out = [], R = e => e.getBoundingClientRect(), vis = e => e && e.checkVisibility?.() && R(e).width > 0;
  const hit = (a, b) => a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
  const shield = document.querySelector('[data-mod-open]');
  if (!vis(shield)) return ['no shield on the screen'];
  const s = R(shield), at = document.elementFromPoint(s.left + s.width / 2, s.top + s.height / 2);
  if (!shield.contains(at)) out.push(`the shield is covered by ${at?.className}`);
  if (s.width < 34) out.push(`the shield is only ${Math.round(s.width)} px`);
  const buttons = [...document.querySelectorAll('.room-tools .round-btn, .room-tools button, .room-bar button, .room-bar input')].filter(vis);
  for (const b of buttons) { const r = R(b); if (r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight) out.push(`${b.getAttribute('aria-label')} is off the screen`); }
  for (const a of buttons) for (const b of buttons) if (a !== b && !a.contains(b) && !b.contains(a) && hit(R(a), R(b))) out.push(`${a.getAttribute('aria-label')} overlaps ${b.getAttribute('aria-label')}`);
  const chat = document.querySelector('.room-chat'), pin = document.querySelector('.room-pin:not([hidden])'), top = document.querySelector('.room-top');
  const tools = [...document.querySelectorAll('.room-tools > *')].filter(vis);
  const tray = document.querySelector('[data-layout-tray]:not([hidden])');
  if (tray) { for (const t of [...tools, pin].filter(e => vis(e) && getComputedStyle(e).visibility !== 'hidden')) if (hit(R(tray), R(t))) out.push(`the layout picker runs into ${t.getAttribute('aria-label') || t.className}`); }
  if (!vis(pin)) out.push('the pinned message isn\'t shown');
  else if (getComputedStyle(pin).visibility === 'hidden') { if (!tray) out.push('the pinned message is hidden'); }
  else {
    const p = R(pin), c = R(chat);
    if (p.bottom > c.top + 1) out.push(`the pinned message covers the chat (${Math.round(p.bottom)} > ${Math.round(c.top)})`);
    if (c.top - p.bottom > 40) out.push(`the pinned message is ${Math.round(c.top - p.bottom)} px away from the chat`);
    if (p.left < 0 || p.right > innerWidth) out.push('the pinned message is off the screen');
    for (const t of tools) if (hit(p, R(t))) out.push(`the pinned message runs into ${t.getAttribute('aria-label') || t.className}`);
    if (hit(p, R(top))) out.push('the pinned message runs into the top bar');
  }
  for (const t of tools) { if (hit(R(chat), R(t))) out.push(`the chat runs into ${t.getAttribute('aria-label') || t.className}`); if (hit(R(top), R(t))) out.push(`the top bar runs into ${t.getAttribute('aria-label') || t.className}`); }
  if (R(chat).height < 56) out.push(`only ${Math.round(R(chat).height)} px of chat left`);
  if (chat.scrollHeight - chat.scrollTop - chat.clientHeight > 24) out.push('the chat isn\'t at its newest line');
  if (document.documentElement.scrollWidth > innerWidth) out.push('the page scrolls sideways');
  return [...new Set(out)];
};

(async () => {
  const K = await kit(), { ok, section } = K;
  const host = await K.mk('Hana Host', 'hanasize'), leo = await K.mk('Leonardo Lane-Longname', 'leonardolongname'), mia = await K.mk('Mia Moon', 'miasize'), vic = await K.mk('Vic Vale', 'vicsize'), dana = await K.mk('Dana Dee', 'danasize');
  await K.startLive(host, 'On every screen');
  await K.join(host, leo, mia, vic);
  await K.addMod(host, leo, { role: 'lead', saved: true }); await K.addMod(host, mia);
  await K.emergency(host, leo, true); await K.closeSheets(host);
  await host.page.evaluate(async ({ h, g }) => { // a guest on stage
    const L = await import('/legends/js/services/live.js'), { db } = await import('/legends/js/core/firebase.js'), { doc, getDoc } = await import('/legends/js/core/fb.js');
    const r = await getDoc(doc(db, 'liveRooms', h)); await L.inviteToSeat(h, g, L.normalizeRoom(r.id, r.data()));
  }, { h: host.uid, g: { uid: mia.uid, name: mia.name, avatar: '' } });
  await mia.page.click('[data-accept]');
  await until(async () => (await K.roomDoc(host)).seats?.[mia.uid]);
  for (const t of ['hello to everybody in here', 'this is a longer message, to see how the chat and its badges behave when a line has to break', 'www.not-real.example']) await K.say(vic, host, t);
  await K.say(leo, host, 'Please keep it friendly in here: no insults, no links, and respect the guests on stage. Thank you!');
  await K.openPerson(leo, leo, 'Please keep it friendly'); await K.act(leo, 'pin'); await until(async () => (await K.roomDoc(host)).pinned);
  for (const [op, args] of [['warn', { uid: vic.uid, reason: 'Unwanted links' }], ['mute', { uid: vic.uid, minutes: 30, reason: 'A reason somebody typed that is a little longer than the ready ones' }], ['report', { uid: vic.uid, text: 'He also writes to other viewers in private and asks for money.' }], ['say', { to: 'team', text: 'I take the left side of the chat, can somebody watch the requests?' }]]) await K.server(leo, host, op, args);
  await until(() => K.has(vic, '[data-mod-card="mute"]'));

  /** Until the open sheet stopped moving. */
  const still = x => x.page.evaluate(async () => {
    let last = null, same = 0; const t0 = performance.now();
    while (same < 6 && performance.now() - t0 < 3000) { await new Promise(r => requestAnimationFrame(r)); const p = [...document.querySelectorAll('.scrim.open .sheet')].pop()?.getBoundingClientRect(), k = p && `${p.top} ${p.height}`; same = k && k === last ? same + 1 : 0; last = k; }
  });
  const newest = x => x.page.evaluate(() => { const c = document.querySelector('.room-chat'); c.scrollTop = c.scrollHeight; }); // this suite scrolled up in the chat by tapping a name

  for (const [name, width, height] of SCREENS) {
    section(`${name}, ${width} × ${height}`);
    await Promise.all([host, leo].map(newest)); await wait(150);
    const size = { width, height }, big = width >= 768 && height >= 700;
    await Promise.all([host, leo, vic, dana].map(x => x.page.setViewportSize(size)));
    const tray = async on => { if (await host.page.evaluate(() => !document.querySelector('[data-layout-tray]').hidden) !== on) await host.page.click('[data-layout-btn]'); };
    await tray(true); await wait(700);
    const withTray = await host.page.evaluate(liveProblems);
    await K.shot(host, `130-mods-${width}x${height}-host-tray`);
    ok(!withTray.length, `the host picks a camera layout: the picker, the chat and the tools have their place${withTray.length ? `: ${withTray.slice(0, 4).join('; ')}` : ''}`);
    await tray(false); await wait(500);
    await Promise.all([host, leo].map(async x => {
      const who = x === host ? 'the host' : 'a moderator', bad = await x.page.evaluate(liveProblems);
      ok(!bad.length, `the live, for ${who}: the shield, the tools, the chat and the pinned message all have their place${bad.length ? `: ${bad.slice(0, 4).join('; ')}` : ''}`);
      await K.shot(x, `130-mods-${width}x${height}-${x === host ? 'host' : 'mod'}-live`);
      const problems = [];
      const look = async (what, { press = true } = {}) => {
        await still(x);
        (await x.page.evaluate(sheetProblems, 26)).forEach(p => problems.push(`${what}: ${p}`));
        if (press) (await x.page.evaluate(untappable)).forEach(p => problems.push(`${what}: can't tap ${p}`));
      };
      for (const tab of x === host ? ['team', 'people', 'chat', 'history'] : ['people', 'chat', 'me']) {
        await K.dash(x, tab);
        if (tab === 'team') { // everything open: a moderator, adding one, the emergency panel
          if (!await K.has(x, `[data-mod-panel="${leo.uid}"]`)) await x.page.click(`[data-mod="${leo.uid}"] .mod-row-head`);
          if (!await K.has(x, '[data-emergency]')) await x.page.click('[data-emergency-panel] .mod-fold-head');
          await K.shot(x, `131-mods-${width}x${height}-team`);
        }
        await look(tab);
        if (tab === 'people') problems.push(...await x.page.evaluate(cutTabs));
        if (tab !== 'team') await K.shot(x, `131-mods-${width}x${height}-${x === host ? 'host' : 'mod'}-${tab}`);
      }
      if (x === leo) {
        await x.page.click('[data-shutdown]'); await x.page.waitForSelector('[data-form="shutdown"]'); await look('shutdown'); await K.shot(x, `132-mods-${width}x${height}-shutdown`);
        const F = '[data-form="shutdown"]';
        await x.page.fill(`${F} [data-mod-reason]`, 'only trying the size'); await x.page.locator(`${F} .mod-agree .switch`).click();
        await x.page.locator(`${F} [data-confirm]`).click({ trial: true, timeout: 3000 }).catch(() => problems.push('shutdown: the button can\'t be tapped'));
        await x.page.keyboard.press('Escape'); await wait(300);
      }
      await K.openPerson(x, vic, 'hello to everybody'); await look('one person'); await K.shot(x, `133-mods-${width}x${height}-${x === host ? 'host' : 'mod'}-person`);
      await K.closeSheets(x);
      ok(!problems.length, `every tab, the person's sheet${x === leo ? ' and the shutdown dialog' : ''} fit, for ${who}${problems.length ? `: ${[...new Set(problems)].slice(0, 6).join('; ')}` : ''}`);
    }));
    // The dashboard doesn't fill a big screen, and leaves the live visible
    if (big) {
      await K.dash(host, 'team'); await still(host);
      const w = await host.page.evaluate(() => document.querySelector('.mod-dash').getBoundingClientRect().width / innerWidth);
      ok(width < 1000 || w < 0.8, `the dashboard is a window on this screen, not the whole width (${Math.round(w * 100)}%)`);
      await K.closeSheets(host);
    }
    const v = await vic.page.evaluate(() => {
      const c = document.querySelector('[data-mod-card]'), r = c?.getBoundingClientRect(), i = document.querySelector('#liveChatInput'), g = document.createElement('canvas').getContext('2d'), cs = getComputedStyle(i);
      g.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const top = document.querySelector('.room-top').getBoundingClientRect();
      return { on: !!r && r.left >= 0 && r.right <= innerWidth && r.bottom < innerHeight && r.top >= top.bottom - 1, says: i.placeholder, need: Math.round(g.measureText(i.placeholder).width), has: Math.round(i.getBoundingClientRect().width - parseFloat(cs.borderLeftWidth) * 2 - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)) };
    });
    ok(v.on && v.need <= v.has + 1 && /\d\d?:\d\d/.test(v.says), `a muted viewer: the message is fully on the screen under the top bar, and the text box shows all of "${v.says}" (${v.need} of ${v.has} px)`);
    await K.shot(vic, `134-mods-${width}x${height}-viewer`);
    // Before going live: the row on the Go Live page, and the window behind it
    await H.go(dana.page, '/home'); await H.go(dana.page, '/go-live'); await dana.page.waitForSelector('[data-mod-team]'); await wait(300);
    await until(() => dana.page.evaluate(() => document.querySelector('[data-start-live]').style.pointerEvents !== 'none'), 3000); // it takes taps a moment after the page opens
    const row = await dana.page.evaluate(() => {
      const e = document.querySelector('[data-mod-team]'), start = document.querySelector('[data-start-live]'), out = [], R = x => x.getBoundingClientRect();
      if (document.documentElement.scrollWidth > innerWidth) out.push('the page scrolls sideways');
      for (const b of [e, start]) { b.scrollIntoView({ block: 'center' }); const r = R(b), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); if (!hit || !b.contains(hit)) out.push(`can't tap ${b.textContent.trim().slice(0, 20)} (${hit?.className})`); if (r.left < 0 || r.right > innerWidth) out.push(`${b.textContent.trim().slice(0, 20)} is off the screen`); }
      const a = R(e), b = R(start); if (a.bottom > b.top + 1 && a.top < b.bottom - 1 && a.right > b.left + 1 && a.left < b.right - 1) out.push('the row runs into the button');
      return out;
    });
    await K.shot(dana, `135-mods-${width}x${height}-golive`);
    await dana.page.click('[data-mod-team]'); await dana.page.waitForSelector('.mod-dash [data-mod-tab]'); await still(dana);
    const win = await dana.page.evaluate(sheetProblems, 26); await K.shot(dana, `136-mods-${width}x${height}-saved`); await K.closeSheets(dana);
    ok(!row.length && !win.length, `the Go Live page: the Moderators row and its window fit${[...row, ...win].length ? `: ${[...row, ...win].slice(0, 5).join('; ')}` : ''}`);
  }

  await K.finish('MODERATORS ON EVERY SCREEN');
})().catch(e => { console.error('CRASH', e); process.exit(1); });

/**
 * e2e-cohost-layouts.cjs — the host's camera layout picker, against the emulators + local
 * Worker, with 7 phones (host, 5 guests, a viewer) on real phone-to-phone video.
 *
 *   · the picker opens on the host's phone when co-hosting starts; guests and viewers don't get it
 *   · 7 choices: Auto, Side by side, Two columns, Three columns, Large host, Equal grid,
 *     Spotlight (+ who is big)
 *   · Preview shows a layout on the host's phone only; Cancel goes back; Apply syncs it to
 *     everyone (viewer + guests) and a viewer who reloads sees it too
 *   · each layout's real geometry (columns × rows, spotlight big vs small) for 2, 3, 4 and 6
 *   · people joining are added to the chosen layout, nobody is dropped
 *   · every camera fully visible (on screen, not overlapping, not under bars / buttons / the
 *     picker / chat; filling its box or shown whole, never cropped past the stage's limits) and,
 *     on upright screens, the stage full width with thin dividers, on phone, tablet and desktop
 *     sizes (the pictures themselves are checked in e2e-cohost-stage.cjs)
 *   · switching layouts never touches a connection: every phone keeps its session and the
 *     host ↔ first guest RTCPeerConnection, with audio + video still flowing
 *   · a stage battle keeps its teams' places (picker locked) and the layout comes back after
 *
 *   node legends/tests/e2e-cohost-layouts.cjs   (emulators + static server + worker-dev running)
 */
const H = require('./harness.cjs');
const { frames, edgesOk } = require('./stage-check.cjs');
const path = require('path');
const OUT = path.join(__dirname, 'output');
require('fs').mkdirSync(OUT, { recursive: true });
let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); c ? passes++ : fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 10000, step = 300) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(step); } return null; }
const roomDoc = uid => H.adminGet(`liveRooms/${uid}`);

const playing = page => page.evaluate(() => [...document.querySelectorAll('.stage .tile-live')].filter(t => { const v = t.querySelector('video'); return v && v.readyState >= 2 && v.videoWidth > 0; }).map(t => t.dataset.seat));
const layoutOf = page => page.evaluate(() => document.querySelector('.stage')?.dataset.layout || null);
/** Box geometry + every visibility problem (stage-check.cjs: on screen, nothing over it, picture filling its box or whole). */
const geo = async page => {
  const f = await frames(page);
  const problems = [...f.problems.filter(p => !/no video/.test(p)), ...edgesOk(f)];
  const area = f.tiles.map(t => Math.round(t.r.width * t.r.height));
  return { n: f.n, problems, rows: f.perRow.length, cols: Math.max(0, ...f.perRow), perRow: f.perRow, area, order: f.tiles.map(t => t.uid), minW: Math.round(Math.min(...f.tiles.map(t => t.r.width))) };
};
/** One phone's live connection (session) and its link to one peer (tagged RTCPeerConnection + bytes). */
const link = (page, peer) => page.evaluate(async peer => {
  const all = (window.__legendsStages || []).filter(x => x.active && /^[A-Za-z0-9]+$/.test(x.host));
  const m = all[all.length - 1]; if (!m) return null;
  const c = peer && m.conns.get(peer);
  if (!c) return { session: m.session };
  c.pc.__testId = c.pc.__testId || Math.random().toString(36).slice(2, 10);
  let aIn = 0, vIn = 0;
  (await c.pc.getStats()).forEach(r => { if (r.type === 'inbound-rtp') r.kind === 'audio' ? (aIn = r.bytesReceived) : (vIn = r.bytesReceived); });
  return { session: m.session, id: c.pc.__testId, state: c.pc.connectionState, aIn, vIn };
}, peer);

(async () => {
  await H.resetEmulators();
  const browser = await H.launch();
  const vp = { width: 400, height: 760 };
  const names = [['Host Nova', 'hostnova'], ['Gia One', 'giaone'], ['Gus Two', 'gustwo'], ['Gwen Three', 'gwenthree'], ['Gil Four', 'gilfour'], ['Gemma Five', 'gemmafive'], ['Val Viewer', 'valviewer']];
  const U = [];
  for (const [n, u] of names) { const x = await H.newUser(browser, { name: u, viewport: vp }); await H.register(x.page, { name: n, username: u, email: `${u}@test.dev` }); x.uid = await H.uidOf(x.page); x.name = n; U.push(x); }
  const [host, ...rest] = U; const G = rest.slice(0, 5), V = rest[5];

  await H.go(host.page, '/go-live');
  await host.page.fill('#liveTitle', 'Layouts');
  await host.page.click('[data-start-live]');
  await host.page.waitForFunction(uid => location.hash === `#/live/${uid}`, host.uid, { timeout: 20000 });
  ok(await until(async () => (await roomDoc(host.uid))?.status === 'live'), 'host is live');
  ok(await until(() => host.page.evaluate(() => document.querySelector('[data-layout-tray]')?.hidden === true && !!document.querySelector('[data-end-live]') && !document.querySelector('[data-layout-btn]')), 8000), 'alone on stage: no layout picker');
  for (const x of [...G, V]) await H.go(x.page, `/live/${host.uid}`);
  await wait(1500);
  const invite = async g => {
    await host.page.evaluate(async ({ h, g }) => { const L = await import('/legends/js/services/live.js'); const { db } = await import('/legends/js/core/firebase.js'); const { doc, getDoc } = await import('/legends/js/core/fb.js'); const r = await getDoc(doc(db, 'liveRooms', h)); await L.inviteToSeat(h, { uid: g.uid, name: g.name }, L.normalizeRoom(r.id, r.data())); }, { h: host.uid, g: { uid: g.uid, name: g.name } });
    (await until(() => g.page.$('[data-accept]'), 10000))?.click();
    return until(async () => !!(await roomDoc(host.uid)).seats?.[g.uid], 10000);
  };

  /* ── Co-hosting starts → the picker opens for the host ── */
  ok(await invite(G[0]), 'first co-host joins');
  ok(await until(async () => (await playing(V.page)).length === 2, 60000), 'viewer sees both cameras');
  ok(await until(() => host.page.evaluate(() => !document.querySelector('[data-layout-tray]').hidden), 8000), 'co-hosting starts: the layout picker opens on the host\'s phone');
  const opts = await host.page.$$eval('[data-layout-pick]', b => b.map(x => x.dataset.layoutPick));
  ok(opts.join() === 'auto,side,grid2,grid3,host,grid,spotlight', `7 layouts to pick from (${opts.join(', ')})`);
  ok(await G[0].page.evaluate(() => document.querySelector('[data-layout-tray]').hidden && !document.querySelector('[data-layout-btn]')) && await V.page.evaluate(() => document.querySelector('[data-layout-tray]').hidden && !document.querySelector('[data-layout-btn]')), 'only the host can change the layout');
  await host.page.screenshot({ path: `${OUT}/70-layout-picker.png` });
  const trayClear = await host.page.evaluate(() => { const t = document.querySelector('[data-layout-tray]').getBoundingClientRect(); const hit = (a, b) => a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1; return [...document.querySelectorAll('.room-tools .round-btn, .room-bar button, .room-bar input')].filter(b => hit(t, b.getBoundingClientRect())).map(b => b.getAttribute('aria-label') || b.tagName); });
  ok(!trayClear.length, `the picker covers none of the host's buttons (${trayClear.join(', ') || 'ok'})`);

  // the connections every later step must keep
  const base = { host: await link(host.page, G[0].uid), g0: await link(G[0].page, host.uid), v: await link(V.page) };
  const stillSame = async label => {
    const h1 = await link(host.page, G[0].uid), g1 = await link(G[0].page, host.uid), v1 = await link(V.page);
    await wait(1200);
    const h2 = await link(host.page, G[0].uid);
    const same = h1.session === base.host.session && h1.id === base.host.id && g1.session === base.g0.session && g1.id === base.g0.id && v1.session === base.v.session;
    ok(same && h1.state === 'connected' && h2.aIn > h1.aIn && h2.vIn > h1.vIn, `${label}: nobody reconnected, host ↔ co-host still talking (audio +${h2.aIn - h1.aIn} B, video +${h2.vIn - h1.vIn} B)`);
  };
  /** Pick + apply through the picker, then wait for the viewer to show it. */
  const apply = async (key, spot) => {
    await host.page.click(`[data-layout-pick="${key}"]`);
    if (spot) await host.page.click(`[data-spot-pick="${spot}"]`);
    if (await until(() => host.page.$('[data-layout-apply]'), 3000)) await host.page.locator('[data-layout-apply]').click({ timeout: 5000 });
    return until(async () => { const r = await roomDoc(host.uid); return r.layout === key && (!spot || r.spotlight === spot) && await layoutOf(V.page) === key; }, 8000);
  };
  const check = async (label, want, page = V.page) => {
    const g = await until(async () => { const x = await geo(page); return !x.problems.length && want(x) && x; }, 6000, 250) || await geo(page);
    ok(!g.problems.length && want(g), `${label} (${g.n} cameras, ${g.rows} rows × ${g.cols} per row [${g.perRow}], ${g.problems.join('; ') || 'all fully visible'})`);
    return g;
  };

  /* ── Preview, cancel, apply ── */
  await host.page.click('[data-layout-pick="host"]');
  ok(await layoutOf(host.page) === 'host' && (await roomDoc(host.uid)).layout === 'auto', 'Preview: the host sees Large host, nothing saved yet');
  await wait(1500);
  ok(await layoutOf(V.page) === 'auto', 'Preview: viewers still see the current layout');
  await check('Preview on the host\'s phone: the host big, the guest smaller', g => g.n === 2 && g.order[0] === host.uid && g.area[1] * 1.5 < g.area[0], host.page);
  ok(await host.page.$('[data-layout-apply]') && await host.page.evaluate(() => /Preview/.test(document.querySelector('[data-layout-note]').textContent)), 'Preview: Apply / Cancel offered, the host is told only they see it');
  await host.page.screenshot({ path: `${OUT}/71-layout-preview.png` });
  await host.page.click('[data-layout-cancel]');
  ok(await layoutOf(host.page) === 'auto' && !(await host.page.$('[data-layout-apply]')), 'Cancel: back to the current layout');

  /* ── 2 people: Side by side, Large host ── */
  ok(await apply('side'), 'Apply Side by side: saved and shown to viewers');
  await check('Side by side, 2 people: two equal boxes in a row', g => g.n === 2 && g.rows === 1 && g.cols === 2 && Math.abs(g.area[0] - g.area[1]) < g.area[0] * 0.02);
  ok(await until(async () => await layoutOf(G[0].page) === 'side'), 'the co-host sees the same layout');
  ok(await apply('host'), 'Apply Large host');
  await check('Large host, 2 people: the host big, the guest smaller beside them', g => g.n === 2 && g.order[0] === host.uid && g.area[1] * 1.5 < g.area[0]);
  await V.page.screenshot({ path: `${OUT}/72-layout-large-host.png` });
  await stillSame('after switching layouts with 2 on stage');

  /* ── Someone joins: added to the chosen layout ── */
  ok(await apply('side'), 'back to Side by side');
  ok(await invite(G[1]) && await until(async () => (await playing(V.page)).length === 3, 60000), 'a third person joins');
  await check('Side by side with 3: nobody dropped, all three in the row', g => g.n === 3 && g.cols === 3 && g.rows === 1);
  ok((await roomDoc(host.uid)).layout === 'side', 'the chosen layout is kept when someone joins');
  ok(await apply('grid3'), 'Apply Three columns');
  await check('Three columns: three equal boxes', g => g.n === 3 && g.rows === 1 && g.cols === 3 && Math.max(...g.area) - Math.min(...g.area) < g.area[0] * 0.02);
  await V.page.screenshot({ path: `${OUT}/73-layout-three.png` });

  /* ── 4 people: 2 × 2 ── */
  ok(await invite(G[2]) && await until(async () => (await playing(V.page)).length === 4, 60000), 'a fourth person joins');
  await check('Three columns with 4: 3 + 1, nobody dropped', g => g.n === 4 && g.cols === 3 && g.rows === 2);
  ok(await apply('grid2'), 'Apply Two columns');
  await check('Two columns with 4: 2 × 2', g => g.n === 4 && g.rows === 2 && g.cols === 2);
  await V.page.screenshot({ path: `${OUT}/74-layout-grid2.png` });

  /* ── 6 people: 3 × 2, Spotlight, Auto ── */
  ok(await invite(G[3]) && await invite(G[4]) && await until(async () => (await playing(V.page)).length === 6, 90000), 'six on stage');
  await check('Two columns with 6: grows to 3 rows of 2, nobody dropped', g => g.n === 6 && g.cols === 2 && g.rows === 3);
  ok(await apply('grid3'), 'Apply Three columns');
  await check('Three columns with 6: 2 rows of 3', g => g.n === 6 && g.rows === 2 && g.cols === 3);
  await V.page.screenshot({ path: `${OUT}/75-layout-grid3.png` });
  ok(await apply('grid'), 'Apply Equal grid');
  await check('Equal grid with 6: six boxes of one size', g => g.n === 6 && Math.max(...g.area) - Math.min(...g.area) < g.area[0] * 0.03);
  ok(await apply('spotlight'), 'Apply Spotlight');
  let sp = await check('Spotlight: the host big, five small', g => g.n === 6 && g.order[0] === host.uid && g.area.slice(1).every(a => a * 2 < g.area[0]));
  await V.page.screenshot({ path: `${OUT}/76-layout-spotlight.png` });
  ok(await apply('spotlight', G[2].uid), 'Spotlight: the host puts Gwen in the big camera');
  sp = await check('Spotlight: Gwen big, the other five small', g => g.n === 6 && g.order[0] === G[2].uid && g.area.slice(1).every(a => a * 2 < g.area[0]));
  ok(await until(async () => (await geo(G[4].page)).order[0] === G[2].uid), 'a co-host sees Gwen in the spotlight too');
  await stillSame('after 8 layout changes and 4 people joining');

  /* ── Every screen size ── */
  const sizes = [['small phone', 360, 640], ['phone landscape', 760, 400], ['tablet', 768, 1024], ['tablet landscape', 1024, 768], ['desktop', 1280, 800]];
  for (const key of ['grid3', 'spotlight', 'host', 'side']) {
    ok(await apply(key, key === 'spotlight' ? G[2].uid : null), `Apply ${key} for the screen sizes`);
    for (const [label, w, hgt] of sizes) {
      await V.page.setViewportSize({ width: w, height: hgt }); await wait(700);
      const g = await until(async () => { const x = await geo(V.page); return !x.problems.length && x.n === 6 && x; }, 4000, 250) || await geo(V.page);
      ok(g.n === 6 && !g.problems.length, `${key} on ${label} ${w}×${hgt}: all 6 fully visible (${g.problems.join('; ') || `smallest ${g.minW}px`})`);
      if (key === 'spotlight' && w === 1280) await V.page.screenshot({ path: `${OUT}/77-layout-spotlight-desktop.png` });
    }
    await V.page.setViewportSize(vp);
  }
  await host.page.setViewportSize({ width: 1024, height: 768 }); await wait(800);
  await check('the host\'s own screen with the picker open (tablet landscape)', g => g.n === 6, host.page);
  await host.page.setViewportSize(vp); await wait(500);

  /* ── Auto, reload, battle ── */
  ok(await apply('auto'), 'Apply Auto (best fit)');
  await check('Auto with 6 on a phone', g => g.n === 6);
  ok(await apply('host'), 'Apply Large host again');
  await V.page.reload(); await V.page.waitForSelector('.stage', { timeout: 15000 });
  ok(await until(async () => await layoutOf(V.page) === 'host' && (await playing(V.page)).length === 6, 60000), 'a viewer who reloads gets the same layout');
  base.v = await link(V.page); // the reload gave the viewer a new connection on purpose
  const bid = await host.page.evaluate(async ({ h, a, b }) => { const SB = await import('/legends/js/services/battle-session.js'); const { db } = await import('/legends/js/core/firebase.js'); const { doc, getDoc } = await import('/legends/js/core/fb.js'); const r = (await getDoc(doc(db, 'liveRooms', h))).data(); const people = [{ uid: h, name: r.hostName, avatar: '' }, ...Object.entries(r.seats).map(([uid, s]) => ({ uid, name: s.name, avatar: '' }))]; return SB.startStageBattle({ hostUid: h, format: '1v1', teamOf: { [a]: 't0', [b]: 't1' }, people, durationSec: 60 }); }, { h: host.uid, a: host.uid, b: G[0].uid });
  ok(await until(async () => await layoutOf(V.page) === 'battle', 10000), 'a battle on stage uses its own team layout');
  ok(await until(() => host.page.evaluate(() => [...document.querySelectorAll('[data-layout-pick]')].every(b => b.disabled)), 8000), 'the picker is locked during the battle');
  await check('during the battle everyone is still fully visible', g => g.n === 6);
  await host.page.click('[data-stage-battle-end]'); await host.page.click('[data-confirm]');
  ok(await until(async () => !(await roomDoc(host.uid)).battleId && await layoutOf(V.page) === 'host', 10000), 'after the battle the chosen layout (Large host) comes back');
  ok(await until(() => host.page.evaluate(() => [...document.querySelectorAll('[data-layout-pick]')].every(b => !b.disabled)), 8000), 'the picker unlocks');
  await check('Large host with 6 after the battle', g => g.n === 6 && g.order[0] === host.uid && g.area.slice(1).every(a => a * 1.5 < g.area[0]));
  await stillSame('after the battle and every layout');

  /* ── Close / reopen, back to solo ── */
  await host.page.click('[data-layout-close]');
  ok(await host.page.evaluate(() => document.querySelector('[data-layout-tray]').hidden) && (await roomDoc(host.uid)).layout === 'host', 'closing the picker keeps the layout');
  await host.page.click('[data-layout-btn]');
  ok(await host.page.evaluate(() => !document.querySelector('[data-layout-tray]').hidden), 'the Layout button opens it again');
  for (const g of G) await g.page.click('[data-leave-stage]').catch(() => {});
  ok(await until(async () => !Object.keys((await roomDoc(host.uid)).seats).length, 15000), 'every co-host leaves');
  ok(await until(() => host.page.evaluate(() => document.querySelector('[data-layout-tray]').hidden && !document.querySelector('[data-layout-btn]')), 8000) && (await roomDoc(host.uid)).status === 'live', 'back to a solo live: the picker goes away, the live carries on');

  await host.page.click('[data-end-live]'); await host.page.click('[data-confirm]');
  ok(await until(async () => (await roomDoc(host.uid)).status === 'ended'), 'host ends the live');
  const errs = U.flatMap(u => u.page.errors).filter(e => !/favicon|Failed to load resource|WebSocket|websocket|ICE|could not|NotAllowedError|permission-denied|PERMISSION_DENIED|Missing or insufficient/i.test(e));
  ok(errs.length === 0, `no page errors (${errs.length})`);
  if (errs.length) console.log([...new Set(errs)].slice(0, 12).join('\n---\n'));
  console.log(`\n${passes} passed, ${fails} failed`);
  await browser.close();
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

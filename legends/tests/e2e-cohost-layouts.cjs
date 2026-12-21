/**
 * e2e-cohost-layouts.cjs — the host's camera layout picker, against the emulators + local
 * Worker, with 7 phones (host, 5 guests, a viewer) on real phone-to-phone video.
 *
 *   · the picker opens on the host's phone when co-hosting starts; guests and viewers don't get it
 *   · 7 choices: Auto, Side by side, Stacked, Three, 2 × 2, 3 × 2, Spotlight (+ who is big)
 *   · Preview shows a layout on the host's phone only; Cancel goes back; Apply syncs it to
 *     everyone (viewer + guests) and a viewer who reloads sees it too
 *   · each layout's real geometry (columns × rows, spotlight big vs small) for 2, 3, 4 and 6
 *   · people joining are added to the chosen layout, nobody is dropped
 *   · every camera fully visible (on screen, not overlapping, not under bars / buttons / the
 *     picker / chat, whole video, camera shape kept) on phone, tablet and desktop sizes
 *   · switching layouts never touches a connection: every phone keeps its session and the
 *     host ↔ first guest RTCPeerConnection, with audio + video still flowing
 *   · a stage battle keeps its team columns (picker locked) and the layout comes back after
 *
 *   node legends/tests/e2e-cohost-layouts.cjs   (emulators + static server + worker-dev running)
 */
const H = require('./harness.cjs');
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
/** Tile geometry + every visibility problem (same rules as e2e-cohost-battles). */
const geo = page => page.evaluate(() => {
  const vw = innerWidth, vh = innerHeight, E = 1;
  const tiles = [...document.querySelectorAll('.stage .tile-live')].map(t => ({ uid: t.dataset.seat, r: t.getBoundingClientRect(), v: t.querySelector('video') }));
  const vis = e => e && !e.hidden && !e.closest('.hidden') && e.getBoundingClientRect().height > 0;
  const blockers = ['.room-top', '.room-bar', '.room-tools', '.sb-hud', '.layout-tray'].map(s => document.querySelector(s)).filter(vis).map(e => ({ s: e.className.split(' ')[0], r: e.getBoundingClientRect() }));
  const chat = document.querySelector('.room-chat'); const chatR = chat && chat.children.length ? chat.getBoundingClientRect() : null;
  const hit = (a, b) => a.left < b.right - E && a.right > b.left + E && a.top < b.bottom - E && a.bottom > b.top + E;
  const problems = [];
  for (const t of tiles) {
    if (t.r.left < -E || t.r.top < -E || t.r.right > vw + E || t.r.bottom > vh + E) problems.push(`${t.uid.slice(0, 4)} off screen`);
    for (const b of blockers) if (hit(t.r, b.r)) problems.push(`${t.uid.slice(0, 4)} under ${b.s}`);
    if (chatR && hit(t.r, chatR)) problems.push(`${t.uid.slice(0, 4)} under chat`);
    if (t.v) {
      const fit = getComputedStyle(t.v).objectFit;
      if (fit !== 'contain') problems.push(`${t.uid.slice(0, 4)} video ${fit}`);
      if (t.v.videoWidth) { const va = t.v.videoWidth / t.v.videoHeight, ta = t.r.width / t.r.height; if (Math.abs(va - ta) / va > 0.06) problems.push(`${t.uid.slice(0, 4)} shape ${ta.toFixed(2)} vs camera ${va.toFixed(2)}`); }
    }
  }
  for (let i = 0; i < tiles.length; i++) for (let j = i + 1; j < tiles.length; j++) if (hit(tiles[i].r, tiles[j].r)) problems.push(`${tiles[i].uid.slice(0, 4)} overlaps ${tiles[j].uid.slice(0, 4)}`);
  const tops = [...new Set(tiles.map(t => Math.round(t.r.top / 3)))];
  const perRow = tops.map(y => tiles.filter(t => Math.round(t.r.top / 3) === y).length);
  const area = tiles.map(t => Math.round(t.r.width * t.r.height));
  return { n: tiles.length, problems, rows: tops.length, cols: Math.max(0, ...perRow), perRow, area, order: tiles.map(t => t.uid), minW: Math.round(Math.min(...tiles.map(t => t.r.width))) };
});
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
  ok(opts.join() === 'auto,side,stack,three,grid4,grid6,spotlight', `7 layouts to pick from (${opts.join(', ')})`);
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
  await host.page.click('[data-layout-pick="stack"]');
  ok(await layoutOf(host.page) === 'stack' && (await roomDoc(host.uid)).layout === 'auto', 'Preview: the host sees Stacked, nothing saved yet');
  await wait(1500);
  ok(await layoutOf(V.page) === 'auto', 'Preview: viewers still see the current layout');
  await check('Preview on the host\'s phone: stacked', g => g.rows === 2 && g.cols === 1, host.page);
  ok(await host.page.$('[data-layout-apply]') && await host.page.evaluate(() => /Preview/.test(document.querySelector('[data-layout-note]').textContent)), 'Preview: Apply / Cancel offered, the host is told only they see it');
  await host.page.screenshot({ path: `${OUT}/71-layout-preview.png` });
  await host.page.click('[data-layout-cancel]');
  ok(await layoutOf(host.page) === 'auto' && !(await host.page.$('[data-layout-apply]')), 'Cancel: back to the current layout');

  /* ── 2 people: Side by side, Stacked ── */
  ok(await apply('side'), 'Apply Side by side: saved and shown to viewers');
  await check('Side by side, 2 people: two equal panels in a row', g => g.n === 2 && g.rows === 1 && g.cols === 2 && Math.abs(g.area[0] - g.area[1]) < g.area[0] * 0.02);
  ok(await until(async () => await layoutOf(G[0].page) === 'side'), 'the co-host sees the same layout');
  ok(await apply('stack'), 'Apply Stacked');
  await check('Stacked, 2 people: one above the other', g => g.n === 2 && g.rows === 2 && g.cols === 1);
  await V.page.screenshot({ path: `${OUT}/72-layout-stacked.png` });
  await stillSame('after switching layouts with 2 on stage');

  /* ── Someone joins: added to the chosen layout ── */
  ok(await apply('side'), 'back to Side by side');
  ok(await invite(G[1]) && await until(async () => (await playing(V.page)).length === 3, 60000), 'a third person joins');
  await check('Side by side with 3: nobody dropped, a row added', g => g.n === 3 && g.cols === 2 && g.rows === 2);
  ok((await roomDoc(host.uid)).layout === 'side', 'the chosen layout is kept when someone joins');
  ok(await apply('three'), 'Apply Three');
  await check('Three: three equal panels', g => g.n === 3 && g.rows === 1 && g.cols === 3 && Math.max(...g.area) - Math.min(...g.area) < g.area[0] * 0.02);
  await V.page.screenshot({ path: `${OUT}/73-layout-three.png` });

  /* ── 4 people: 2 × 2 ── */
  ok(await invite(G[2]) && await until(async () => (await playing(V.page)).length === 4, 60000), 'a fourth person joins');
  await check('Three with 4: 3 + 1, nobody dropped', g => g.n === 4 && g.cols === 3 && g.rows === 2);
  ok(await apply('grid4'), 'Apply 2 × 2 grid');
  await check('2 × 2 grid', g => g.n === 4 && g.rows === 2 && g.cols === 2);
  await V.page.screenshot({ path: `${OUT}/74-layout-grid4.png` });

  /* ── 6 people: 3 × 2, Spotlight, Auto ── */
  ok(await invite(G[3]) && await invite(G[4]) && await until(async () => (await playing(V.page)).length === 6, 90000), 'six on stage');
  await check('2 × 2 grid with 6: grows to 2 × 3, nobody dropped', g => g.n === 6 && g.cols === 2 && g.rows === 3);
  ok(await apply('grid6'), 'Apply 3 × 2 grid');
  await check('3 × 2 grid', g => g.n === 6 && g.rows === 2 && g.cols === 3);
  await V.page.screenshot({ path: `${OUT}/75-layout-grid6.png` });
  ok(await apply('spotlight'), 'Apply Spotlight');
  let sp = await check('Spotlight: the host big, five small', g => g.n === 6 && g.order[0] === host.uid && g.area.slice(1).every(a => a * 2 < g.area[0]));
  await V.page.screenshot({ path: `${OUT}/76-layout-spotlight.png` });
  ok(await apply('spotlight', G[2].uid), 'Spotlight: the host puts Gwen in the big camera');
  sp = await check('Spotlight: Gwen big, the other five small', g => g.n === 6 && g.order[0] === G[2].uid && g.area.slice(1).every(a => a * 2 < g.area[0]));
  ok(await until(async () => (await geo(G[4].page)).order[0] === G[2].uid), 'a co-host sees Gwen in the spotlight too');
  await stillSame('after 8 layout changes and 4 people joining');

  /* ── Every screen size ── */
  const sizes = [['small phone', 360, 640], ['phone landscape', 760, 400], ['tablet', 768, 1024], ['tablet landscape', 1024, 768], ['desktop', 1280, 800]];
  for (const key of ['grid6', 'spotlight', 'stack', 'three']) {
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
  ok(await apply('stack'), 'Apply Stacked again');
  await V.page.reload(); await V.page.waitForSelector('.stage', { timeout: 15000 });
  ok(await until(async () => await layoutOf(V.page) === 'stack' && (await playing(V.page)).length === 6, 60000), 'a viewer who reloads gets the same layout');
  base.v = await link(V.page); // the reload gave the viewer a new connection on purpose
  const bid = await host.page.evaluate(async ({ h, a, b }) => { const SB = await import('/legends/js/services/battle-session.js'); const { db } = await import('/legends/js/core/firebase.js'); const { doc, getDoc } = await import('/legends/js/core/fb.js'); const r = (await getDoc(doc(db, 'liveRooms', h))).data(); const people = [{ uid: h, name: r.hostName, avatar: '' }, ...Object.entries(r.seats).map(([uid, s]) => ({ uid, name: s.name, avatar: '' }))]; return SB.startStageBattle({ hostUid: h, format: '1v1', teamOf: { [a]: 't0', [b]: 't1' }, people, durationSec: 60 }); }, { h: host.uid, a: host.uid, b: G[0].uid });
  ok(await until(async () => await layoutOf(V.page) === 'battle', 10000), 'a battle on stage uses its own team layout');
  ok(await until(() => host.page.evaluate(() => [...document.querySelectorAll('[data-layout-pick]')].every(b => b.disabled)), 8000), 'the picker is locked during the battle');
  await check('during the battle everyone is still fully visible', g => g.n === 6);
  await host.page.click('[data-stage-battle-end]'); await host.page.click('[data-confirm]');
  ok(await until(async () => !(await roomDoc(host.uid)).battleId && await layoutOf(V.page) === 'stack', 10000), 'after the battle the chosen layout (Stacked) comes back');
  ok(await until(() => host.page.evaluate(() => [...document.querySelectorAll('[data-layout-pick]')].every(b => !b.disabled)), 8000), 'the picker unlocks');
  await check('Stacked with 6 after the battle', g => g.n === 6 && g.cols === 1);
  await stillSame('after the battle and every layout');

  /* ── Close / reopen, back to solo ── */
  await host.page.click('[data-layout-close]');
  ok(await host.page.evaluate(() => document.querySelector('[data-layout-tray]').hidden) && (await roomDoc(host.uid)).layout === 'stack', 'closing the picker keeps the layout');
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

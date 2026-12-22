/**
 * e2e-cohost-stage.cjs — the co-host video stage (js/ui/stage-layout.js), against the emulators
 * + local Worker, on real WebRTC video from separate camera feeds.
 *
 * Feeds: video files played as each browser's camera (Chromium's fake capture). Everyone is on a
 * phone held upright (360×640) except one guest, who is on a laptop webcam (640×360). Each frame
 * has a coloured band along every edge (red top, blue bottom, green left, yellow right) and a
 * head-and-shoulders figure, so a real screenshot shows whether a head or the shoulders are cut
 * off, or covered by a badge or a button.
 *
 * For 2, 3, 4, 5 and 6 people, in each of the six layouts and Auto (Side by side, Two columns,
 * Three columns, Large host, Equal grid, Spotlight), on a viewer's Android phone and the host's
 * phone, and for some of them also on a small phone, a tablet (upright and turned) and a desktop:
 *   · every camera on screen, nobody overlapping, nothing over a camera (top bar, buttons, chat,
 *     bottom bar, layout picker)
 *   · upright screens: the stage spans the full width, boxes split by thin dividers (≤ 3 px)
 *   · each picture fills its box (object-fit: cover, centred a little above the middle) unless
 *     that would crop more than 40% of it: then it is shown whole over a blurred copy of itself
 *   · in a screenshot: the head and both shoulders of everyone visible (not cut off) and nothing
 *     over them; a picture shown whole keeps all four edge bands
 *   · the arrangement each layout promises (one row, 2 / 3 per row, large host, equal, spotlight)
 *   · each box: photo, name, HOST / CO-HOST, microphone state, connection dot
 * plus: switching layouts and screens reconnects nobody; people joining (invite) and leaving
 * (Leave stage, the host's Remove) re-arrange the stage; the host's framing moves one picture for
 * everyone and resets; the host muting a guest and a guest's camera going off show on their box;
 * who is talking lights up; stage battles (1v1 with two people benched, 2v2, 3v3) use the same
 * stage with team colours and taps off faces and everyone's whole name shown (2v2 also on an
 * iPhone, a compact Android phone and a small phone), and the co-host layout comes back after
 * them, still on the same connections.
 *
 *   node legends/tests/e2e-cohost-stage.cjs   (emulators + static server + worker-dev running)
 */
const H = require('./harness.cjs');
const { feed, launchWith, upright, frames, lookAt, edgesOk, infoOk, namesOk, link, OUT } = require('./stage-check.cjs');
let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); c ? passes++ : fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 10000, step = 300) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(step); } return null; }
const roomDoc = uid => H.adminGet(`liveRooms/${uid}`);

/** The arrangement each layout promises for n people (upright screens; wide ones only keep the ones that hold there). */
function arrangementOk(key, n, f) {
  const T = f.tiles, area = T.map(t => t.r.width * t.r.height), same = (a, b) => Math.abs(a - b) <= Math.max(a, b) * 0.03;
  const rows = f.perRow.join('+');
  const grid = cols => { const out = []; for (let left = n; left > 0; left -= cols) out.push(Math.min(cols, left)); return out.join('+'); };
  const rowsEqual = () => { const byTop = {}; for (const t of T) (byTop[Math.round(t.r.top / 4)] ||= []).push(t); return Object.values(byTop).every(r => r.every(t => same(t.r.width, r[0].r.width) && same(t.r.height, r[0].r.height))); };
  if (key === 'side') return rows === String(n) && rowsEqual() && T.every(t => same(area[0], t.r.width * t.r.height));
  if (key === 'grid2') return rows === grid(2) && rowsEqual();
  if (key === 'grid3') return rows === grid(Math.min(3, n)) && rowsEqual();
  if (key === 'grid') return area.every(a => same(a, area[0]));
  if (key === 'host') return T[0].role === 'host' && area.slice(1).every(a => a * 1.5 < area[0]);
  if (key === 'spotlight') return area.slice(1).every(a => a * 1.8 < area[0]) && area.slice(1).every(a => same(a, area[1]));
  return rowsEqual(); // auto: whichever shows everyone biggest; boxes in a row are equal
}
(async () => {
  await H.resetEmulators();
  const bP = await launchWith(feed('cohost-phone-cam', 360, 640)), bL = await launchWith(feed('cohost-laptop-cam', 640, 360));
  const PHONE = { width: 412, height: 915 };
  const SCREENS = [['small phone', { width: 360, height: 640 }], ['tablet', { width: 800, height: 1280 }], ['tablet landscape', { width: 1280, height: 800 }], ['desktop', { width: 1440, height: 900 }]];
  // More phones, for the 2v2 battle: its boxes are the squarest, the least room for the names and buttons.
  const PHONES = [['iPhone', { width: 390, height: 844 }], ['compact Android', { width: 360, height: 800 }]];
  const mk = async (br, n, u, phoneCam) => {
    const x = await H.newUser(br, { name: u, viewport: PHONE });
    if (phoneCam) await x.ctx.addInitScript(upright);
    await H.register(x.page, { name: n, username: u, email: `${u}@test.dev` }); x.uid = await H.uidOf(x.page); x.name = n; return x;
  };
  const host = await mk(bP, 'Anna Host', 'annastage', true);
  const G = [];
  for (const [i, n] of ['Bo Guest', 'Cy Guest', 'Di Guest', 'Ed Guest'].entries()) G.push(await mk(bP, n, `guest${i}stage`, true));
  G.push(await mk(bL, 'Lu Laptop', 'laptopstage', false)); // the laptop webcam
  const V = await mk(bP, 'Vic Viewer', 'vicstage', false);
  const all = [host, ...G, V];
  const tag = s => s.replace(/[^a-z0-9]+/gi, '-').toLowerCase();

  await H.go(host.page, '/go-live');
  await host.page.fill('#liveTitle', 'Stage');
  await host.page.click('[data-start-live]');
  await host.page.waitForFunction(uid => location.hash === `#/live/${uid}`, host.uid, { timeout: 20000 });
  ok(await until(async () => (await roomDoc(host.uid))?.status === 'live'), 'host is live');
  for (const x of [...G, V]) await H.go(x.page, `/live/${host.uid}`);
  await wait(1500);

  const invite = async g => {
    await host.page.evaluate(async ({ h, g }) => { const L = await import('/legends/js/services/live.js'); const { db } = await import('/legends/js/core/firebase.js'); const { doc, getDoc } = await import('/legends/js/core/fb.js'); const r = await getDoc(doc(db, 'liveRooms', h)); await L.inviteToSeat(h, { uid: g.uid, name: g.name }, L.normalizeRoom(r.id, r.data())); }, { h: host.uid, g: { uid: g.uid, name: g.name } });
    (await until(() => g.page.$('[data-accept]'), 10000))?.click();
    return until(async () => !!(await roomDoc(host.uid)).seats?.[g.uid], 10000);
  };
  const playing = page => page.evaluate(() => [...document.querySelectorAll('.stage .tile-live')].filter(t => { const v = t.querySelector(':scope > video:not(.tl-blur)'); return v && v.readyState >= 2 && v.videoWidth > 0; }).length);
  // With six cameras, seven browsers share four cores in this test and the host's phone also
  // records the replay: its page can run at a few frames a second. Give its buttons time.
  const SLOW = 20000;
  const trayOpen = () => host.page.$('[data-layout-tray]:not([hidden])');
  const closeTray = async () => { if (await trayOpen()) await host.page.locator('[data-layout-close]').click({ timeout: SLOW }).catch(() => {}); };
  const apply = async key => {
    if (!(await trayOpen())) await host.page.locator('[data-layout-btn]').click({ timeout: SLOW });
    await host.page.locator(`[data-layout-pick="${key}"]`).click({ timeout: SLOW });
    if (await until(() => host.page.$('[data-layout-apply]'), 2000)) await host.page.locator('[data-layout-apply]').click({ timeout: SLOW });
    await closeTray();
    return until(async () => (await roomDoc(host.uid)).layout === key && (await V.page.evaluate(() => document.querySelector('.stage')?.dataset.layout)) === key, 8000);
  };
  /** The connections (host ↔ each guest, the viewer's session) that layout changes must keep. */
  const snapshot = async () => { const guests = Object.keys((await roomDoc(host.uid)).seats || {}); const s = { v: await link(V.page) }; for (const g of guests) s[g] = await link(host.page, g); return s; };
  const kept = async (before, label) => {
    await wait(1200);
    const lost = [];
    for (const [g, b] of Object.entries(before)) {
      if (g === 'v') { const v = await link(V.page); if (v?.session !== b.session) lost.push('viewer'); continue; }
      const a = await link(host.page, g); if (!a?.id || a.id !== b.id || a.state !== 'connected' || !(a.vIn > b.vIn)) lost.push(`${g.slice(0, 4)} ${a?.state}`);
    }
    ok(!lost.length, `${label}: nobody reconnected (${Object.keys(before).length - 1} co-host connections and the viewer kept, video still arriving${lost.length ? '; lost ' + lost.join(', ') : ''})`);
  };

  /** Checks one phone: geometry, picture fill, arrangement, badges, then the screenshot. */
  const check = async (who, page, key, n, label, { battle = null } = {}) => {
    const good = g => g.n === n && !g.problems.length && (battle ? battle(g) === true : arrangementOk(key, n, g)) && !edgesOk(g).length;
    await until(async () => good(await frames(page)), 10000, 250);
    // Boxes glide to new places (0.25 s): wait until two looks 300 ms apart agree, and judge that.
    const at = async () => JSON.stringify((await frames(page)).tiles.map(t => t.r));
    let still = false, a = await at();
    for (let i = 0; i < 12 && !still; i++) { await wait(300); const b = await at(); still = a === b; a = b; }
    const f = await frames(page); if (!still) f.problems.push('boxes still moving');
    const shot = `${OUT}/96-stage-${tag(`${n}-${key}-${who}-${label}`)}.png`;
    const seen = f.n === n ? await lookAt(page, f, shot) : ['wrong number of cameras'];
    const arr = battle ? battle(f) : arrangementOk(key, n, f);
    const sizes = f.tiles.map(t => `${Math.round(t.r.width)}×${Math.round(t.r.height)}${t.fit === 'contain' ? 'w' : ''}`).join(' ');
    const why = [...f.problems, ...(arr === true ? [] : [typeof arr === 'string' ? arr : `arrangement ${f.perRow.join('+')}`]), ...edgesOk(f), ...(battle ? [] : infoOk(f, host.uid)), ...seen];
    ok(f.n === n && !why.length, `${n} people · ${key} · ${who} on ${label}: heads and shoulders visible, nothing over them (${f.perRow.join('+')} · ${sizes}${why.length ? ' · ' + why.join('; ') : ''})`);
    return f;
  };
  /** One number of people: every layout on the viewer's phone and the host's, some on other screens. */
  const phase = async (n, label, { screens = [], hostAll = false } = {}) => {
    ok(await until(async () => (await playing(V.page)) === n && (await playing(host.page)) === n, 60000), `${label}: the viewer and the host see all ${n} cameras playing`);
    await closeTray();
    const before = await snapshot();
    for (const key of ['auto', 'side', 'grid2', 'grid3', 'host', 'grid', 'spotlight']) {
      ok(!!(await apply(key)), `${n} people: the host applies ${key}, everyone gets it`);
      await check('viewer', V.page, key, n, `Android phone ${PHONE.width}×${PHONE.height}`);
      for (const [sl, size] of SCREENS) {
        if (!screens.includes(key)) continue;
        await V.page.setViewportSize(size);
        await check('viewer', V.page, key, n, `${sl} ${size.width}×${size.height}`);
      }
      await V.page.setViewportSize(PHONE);
      if (hostAll || key === 'auto') await check('host', host.page, key, n, `Android phone ${PHONE.width}×${PHONE.height}`);
    }
    await apply('auto');
    await kept(before, `${label}: 7 layouts and ${screens.length ? 'other screens' : 'two phones'}`);
  };

  /* ── Stage battles on the same stage ── */
  const startBattle = (format, teamOf) => host.page.evaluate(async ({ format, teamOf, h }) => {
    const SB = await import('/legends/js/services/battle-session.js');
    const { db } = await import('/legends/js/core/firebase.js'); const { doc, getDoc } = await import('/legends/js/core/fb.js');
    const r = (await getDoc(doc(db, 'liveRooms', h))).data();
    const people = [{ uid: h, name: r.hostName, avatar: '' }, ...Object.entries(r.seats).sort((a, b) => a[1].slot - b[1].slot).map(([uid, s]) => ({ uid, name: s.name, avatar: '' }))];
    return SB.startStageBattle({ hostUid: h, format, teamOf, people, durationSec: 60 });
  }, { format, teamOf, h: host.uid });
  /** Battlers in team blocks (one team per column or per row), each in its team's colour, with its taps; the benched below them. */
  const teamsOk = (teamOf, benched, format) => f => {
    const fighters = f.tiles.filter(t => teamOf[t.uid]), bench = f.tiles.filter(t => t.bench);
    if (fighters.length !== Object.keys(teamOf).length || bench.length !== benched) return `battlers ${fighters.length}, bench ${bench.length}`;
    if (f.layout !== 'battle' || !/battling/.test(f.stageCls)) return `stage ${f.stageCls} layout ${f.layout}`;
    const teams = [...new Set(Object.values(teamOf))];
    const box = k => { const m = fighters.filter(t => teamOf[t.uid] === k); return { left: Math.min(...m.map(t => t.r.left)), right: Math.max(...m.map(t => t.r.right)), top: Math.min(...m.map(t => t.r.top)), bottom: Math.max(...m.map(t => t.r.bottom)) }; };
    const [a, b] = teams.map(box);
    if (!(a.right <= b.left + 1 || a.bottom <= b.top + 1)) return 'teams mixed';
    // 1 vs 1 and 2 vs 2 are always side by side (Blue left, Violet right, like the score bar);
    // a 3 vs 3 may put the teams in rows when that shows everyone bigger.
    if (format !== '3v3' && !(a.right <= b.left + 1)) return 'teams not side by side';
    for (const t of fighters) if (!t.info.teamColor || t.info.taps == null || !/\d/.test(t.info.taps)) return `${t.id}: team colour "${t.info.teamColor}", taps ${t.info.taps}`;
    const cut = namesOk(f); if (cut.length) return cut.join(', ');
    const sizes = fighters.map(t => Math.round(t.r.width * t.r.height));
    if (Math.max(...sizes) > Math.min(...sizes) * 1.04) return `battlers not equal (${sizes.join(', ')})`;
    if (bench.length && !bench.every(t => t.r.top >= Math.max(...fighters.map(x => x.r.bottom)) - 1 && t.r.width * t.r.height < Math.min(...sizes))) return 'bench not below the battlers, smaller';
    return true;
  };
  const battleRound = async (label, format, teamOf, benched, screens = []) => {
    const n = (await playing(V.page));
    const before = await snapshot();
    const id = await startBattle(format, teamOf);
    ok(!!id && await until(async () => (await roomDoc(host.uid)).battleId === id, 10000), `${label}: battle started`);
    // past the 3-2-1 countdown (its dark overlay would hide everyone from the screenshots)
    const b = await H.adminGet(`battles/${id}`);
    await until(() => Date.now() > b.startsAt + 400, 15000, 100);
    ok(!!(await until(() => V.page.evaluate(() => !document.querySelector('[data-countdown]') && !!document.querySelector('.sb-hud:not(.hidden)')), 15000)), `${label}: countdown over, the battle is on`);
    await wait(600);
    await check('viewer', V.page, `battle-${format}`, n, `Android phone ${PHONE.width}×${PHONE.height}`, { battle: teamsOk(teamOf, benched, format) });
    for (const [sl, size] of [...PHONES, ...SCREENS].filter(([sl]) => screens.includes(sl))) {
      await V.page.setViewportSize(size);
      await check('viewer', V.page, `battle-${format}`, n, `${sl} ${size.width}×${size.height}`, { battle: teamsOk(teamOf, benched, format) });
    }
    await V.page.setViewportSize(PHONE);
    await check('host', host.page, `battle-${format}`, n, `Android phone ${PHONE.width}×${PHONE.height}`, { battle: teamsOk(teamOf, benched, format) });
    ok(await host.page.evaluate(() => [...document.querySelectorAll('[data-layout-pick]')].every(b => b.disabled)) || !(await trayOpen()), `${label}: the layout picker is locked while the battle runs`);
    await host.page.click('[data-stage-battle-end]'); await host.page.click('[data-confirm]');
    ok(await until(async () => !(await roomDoc(host.uid)).battleId, 10000), `${label}: the host ends the battle`);
    ok(await until(() => V.page.evaluate(() => { const s = document.querySelector('.stage'); return !s.classList.contains('battling') && s.dataset.layout === 'auto' && !document.querySelector('.sb-in, .sb-bench'); }), 10000), `${label}: back to co-hosting, the live's layout is back`);
    await check('viewer', V.page, 'auto', n, `Android phone after the ${format}`);
    await kept(before, `${label}: battle on, battle off`);
  };

  /* ── 2 people ── */
  ok(await invite(G[0]), 'a first co-host joins (invite → accept)');
  await phase(2, '2 phones', { screens: ['auto', 'side', 'host', 'spotlight'], hostAll: true });
  // the speaking light: the fake microphones beep, so a box's microphone lights up now and then
  ok(await until(() => V.page.evaluate(() => !!document.querySelector('.stage .tile-live.speaking .tl-mic.talking')), 15000, 150), 'who is talking lights up (their box and its microphone badge)');
  await battleRound('1v1 with 2 on stage', '1v1', { [host.uid]: 't0', [G[0].uid]: 't1' }, 0, ['tablet landscape', 'desktop']);

  /* ── 3 people + framing ── */
  ok(await invite(G[1]), 'a second co-host joins');
  await phase(3, '3 phones');
  ok(!!(await apply('host')), 'Large host for the framing check');
  const posOf = (page, uid) => page.evaluate(uid => { const v = document.querySelector(`.stage [data-seat="${uid}"] > video:not(.tl-blur)`); return v ? getComputedStyle(v).objectPosition : null; }, uid);
  ok(await posOf(V.page, G[1].uid) === '50% 35%', 'a picture is centred a little above the middle by default (50% 35%)');
  await host.page.locator(`[data-manage="${G[1].uid}"]`).click({ timeout: SLOW });
  await host.page.locator('.action-item', { hasText: 'Adjust framing' }).click({ timeout: SLOW });
  ok(!!(await until(() => host.page.$(`[data-framing="${G[1].uid}"]`), 4000)), "a guest's ⋯ menu → Adjust framing opens the framing arrows on them");
  await host.page.click('[data-frame-move="down"]'); await host.page.click('[data-frame-move="down"]'); await host.page.click('[data-frame-move="left"]');
  ok(await until(async () => { const f = (await roomDoc(host.uid)).framing?.[G[1].uid]; return f?.x === 40 && f?.y === 55; }, 6000), 'the host moves the picture (↓ ↓ ←): saved for everyone ({ x: 40, y: 55 })');
  ok(await until(async () => await posOf(V.page, G[1].uid) === '40% 55%' && await posOf(G[0].page, G[1].uid) === '40% 55%', 6000), 'the viewer and a co-host see it moved (object-position 40% 55%)');
  await check('viewer', V.page, 'host', 3, 'Android phone, framing moved');
  await host.page.click(`[data-frame-reset="${G[1].uid}"]`);
  ok(await until(async () => !(await roomDoc(host.uid)).framing?.[G[1].uid] && await posOf(V.page, G[1].uid) === '50% 35%', 6000), 'Reset puts it back for everyone');
  await closeTray(); await apply('auto');

  /* ── 4 people + a 1v1 with two benched + 2v2 ── */
  ok(await invite(G[2]), 'a third co-host joins');
  await phase(4, '4 phones', { screens: ['auto', 'grid2', 'spotlight'], hostAll: true });
  await battleRound('1v1 with 4 on stage', '1v1', { [host.uid]: 't0', [G[0].uid]: 't1' }, 2);
  await battleRound('2v2', '2v2', { [host.uid]: 't0', [G[0].uid]: 't0', [G[1].uid]: 't1', [G[2].uid]: 't1' }, 0, ['iPhone', 'compact Android', 'small phone', 'tablet', 'desktop']);

  /* ── 5 and 6 people + 3v3 ── */
  ok(await invite(G[3]), 'a fourth co-host joins');
  await phase(5, '5 phones');
  ok(await invite(G[4]), 'a fifth co-host joins, on a laptop webcam');
  await phase(6, '5 phones + a laptop', { screens: ['auto', 'grid3', 'host', 'grid', 'spotlight'], hostAll: true });
  await battleRound('3v3', '3v3', { [host.uid]: 't0', [G[0].uid]: 't0', [G[1].uid]: 't0', [G[2].uid]: 't1', [G[3].uid]: 't1', [G[4].uid]: 't1' }, 0, ['small phone', 'tablet', 'tablet landscape', 'desktop']);

  /* ── A guest's microphone and camera on their box ── */
  const micOf = (uid) => V.page.evaluate(uid => document.querySelector(`.stage [data-seat="${uid}"] .tl-mic`)?.dataset.micState, uid);
  await host.page.locator(`[data-manage="${G[0].uid}"]`).click({ timeout: SLOW });
  await host.page.locator('.action-item', { hasText: 'Mute microphone' }).click({ timeout: SLOW });
  ok(await until(async () => await micOf(G[0].uid) === 'muted', 10000), 'the host mutes a guest: their box shows "Muted by the host" to viewers');
  await host.page.locator(`[data-manage="${G[0].uid}"]`).click({ timeout: SLOW });
  await host.page.locator('.action-item', { hasText: 'Allow microphone' }).click({ timeout: SLOW });
  ok(await until(async () => await micOf(G[0].uid) === 'off', 10000), 'allowed again: no longer "muted by the host", their microphone stays off until they turn it on');
  await G[0].page.click('[data-mic]');
  ok(await until(async () => await micOf(G[0].uid) === 'on', 10000), 'the guest turns their microphone on: the badge shows it on');
  await G[3].page.click('[data-cam]');
  ok(await until(() => V.page.evaluate(uid => { const t = document.querySelector(`.stage [data-seat="${uid}"]`); return !!t?.querySelector('.tl-cam[data-cam-state="off"]') && !!t.querySelector('.tl-ph .av') && !t.querySelector(':scope > video'); }, G[3].uid), 10000), "a guest turns their camera off: their box shows their photo and a camera-off badge");
  await G[3].page.click('[data-cam]');
  ok(await until(async () => (await playing(V.page)) === 6, 20000), 'camera back on: their picture is back');

  /* ── Leaving: on their own, and removed by the host ── */
  let before = await snapshot();
  await G[1].page.click('[data-leave-stage]');
  ok(await until(async () => !(await roomDoc(host.uid)).seats?.[G[1].uid], 10000), 'a guest leaves the stage on their own (Leave stage)');
  delete before[G[1].uid];
  ok(await until(async () => (await playing(V.page)) === 5, 15000), 'the stage re-arranges for 5');
  await check('viewer', V.page, 'auto', 5, 'Android phone, after one left');
  await host.page.locator(`[data-manage="${G[2].uid}"]`).click({ timeout: SLOW });
  await host.page.locator('.action-item.danger').click({ timeout: SLOW });
  ok(await until(async () => !(await roomDoc(host.uid)).seats?.[G[2].uid], 10000), 'the host removes a guest (⋯ → Remove from stage)');
  delete before[G[2].uid];
  ok(await until(() => G[2].page.evaluate(() => !document.querySelector('[data-leave-stage]') && !!document.querySelector('[data-request-seat]')), 10000), 'the removed guest is back to watching, still in the live');
  ok(await until(async () => (await playing(V.page)) === 4, 15000), 'the stage re-arranges for 4');
  await check('viewer', V.page, 'auto', 4, 'Android phone, after a removal');
  await check('host', host.page, 'auto', 4, 'Android phone, after a removal');
  await kept(before, 'people leaving');

  const errs = all.flatMap(u => u.page.errors).filter(e => !/favicon|Failed to load resource|WebSocket|websocket|ICE|could not|NotAllowedError|permission-denied|PERMISSION_DENIED|Missing or insufficient/i.test(e));
  ok(errs.length === 0, `no page errors (${errs.length})`);
  if (errs.length) console.log([...new Set(errs)].slice(0, 12).join('\n---\n'));
  console.log(`\n${passes} passed, ${fails} failed`);
  await Promise.all([bP.close(), bL.close()]);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

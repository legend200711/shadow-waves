/**
 * e2e-duel-framing.cjs — a 1 vs 1 battle with another live (a duel) on this live's own co-host
 * video stage, against the emulators + local Worker: two hosts and a co-host on separate camera
 * feeds, and a viewer.
 *
 * A is on a phone held upright (360×640), with a co-host on a phone; B is on a laptop webcam
 * (640×360). Each frame has a head-and-shoulders figure and coloured edge bands (stage-check.cjs),
 * so a real screenshot shows whether a head or the shoulders are cut off or covered.
 *
 *   · the duel uses the stage, nothing else is drawn over it: A and B side by side in two equal
 *     boxes (full width on an upright screen, a thin divider), A's co-host still on screen,
 *     small, below them; B's own live shows B and A the same way
 *   · each picture fills its box, or (B's wide webcam in a phone-shaped box) is shown whole over
 *     a blurred copy of itself: both heads and shoulders visible, nothing over them (score bar,
 *     timer, names, Flame / Gift buttons)
 *   · side colours (this live's host on the left, blue; the other live's host on the right, violet)
 *     and Flame + Gift buttons on both hosts' boxes; both hosts' whole names shown (none cut short)
 *   · on an Android phone, a small phone, a tablet (upright and turned) and a desktop, for the
 *     viewer and for A
 *   · the cameras are sent as they come (track settings = the camera's own size); resizing and
 *     turning the screen reconnects nobody
 *   · ending the battle takes A's live back to co-hosting with its co-host: B's box goes, the
 *     live's layout comes back, nobody on A's live reconnected
 *
 *   node legends/tests/e2e-duel-framing.cjs   (emulators + static server + worker-dev running)
 */
const H = require('./harness.cjs');
const { feed, launchWith, upright, frames, lookAt, edgesOk, namesOk, link, OUT } = require('./stage-check.cjs');
let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); c ? passes++ : fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 10000, step = 300) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(step); } return null; }
const roomDoc = uid => H.adminGet(`liveRooms/${uid}`);

(async () => {
  await H.resetEmulators();
  const bP = await launchWith(feed('cohost-phone-cam', 360, 640)), bL = await launchWith(feed('cohost-laptop-cam', 640, 360));
  const phone = { width: 412, height: 915 };
  const mk = async (br, n, u, phoneCam) => {
    const x = await H.newUser(br, { name: u, viewport: phone });
    if (phoneCam) await x.ctx.addInitScript(upright);
    await H.register(x.page, { name: n, username: u, email: `${u}@test.dev` }); x.uid = await H.uidOf(x.page); x.name = n; return x;
  };
  const A = await mk(bP, 'Anna Host', 'annaduel', true), G = await mk(bP, 'Bo Guest', 'boduel', true);
  const B = await mk(bL, 'Chris Live', 'chrisduel', false), V = await mk(bP, 'Vic Viewer', 'vicduel', false);
  const goLive = async (x, t) => { await H.go(x.page, '/go-live'); await x.page.fill('#liveTitle', t); await x.page.click('[data-start-live]'); await x.page.waitForFunction(u => location.hash === `#/live/${u}`, x.uid, { timeout: 20000 }); };
  await goLive(A, 'Anna live'); await goLive(B, 'Chris live');
  await H.go(G.page, `/live/${A.uid}`); await H.go(V.page, `/live/${A.uid}`);
  await wait(1200);
  // A's co-host joins A's stage
  await A.page.evaluate(async ({ h, g }) => { const L = await import('/legends/js/services/live.js'); const { db } = await import('/legends/js/core/firebase.js'); const { doc, getDoc } = await import('/legends/js/core/fb.js'); const r = await getDoc(doc(db, 'liveRooms', h)); await L.inviteToSeat(h, g, L.normalizeRoom(r.id, r.data())); }, { h: A.uid, g: { uid: G.uid, name: G.name } });
  (await until(() => G.page.$('[data-accept]'), 10000))?.click();
  ok(await until(async () => !!(await roomDoc(A.uid)).seats?.[G.uid], 10000), "A's co-host joins A's stage");
  const playing = page => page.evaluate(() => [...document.querySelectorAll('.stage .tile-live')].filter(t => { const v = t.querySelector(':scope > video:not(.tl-blur)'); return v && v.readyState >= 2 && v.videoWidth > 0; }).map(t => t.dataset.seat));
  ok(await until(async () => (await playing(V.page)).length === 2, 40000), 'the viewer sees A and the co-host');
  await A.page.locator('[data-layout-close]').click({ timeout: 3000 }).catch(() => {});
  const cams = await Promise.all([A, B].map(x => x.page.evaluate(() => { const s = (window.__legendsStages || []).filter(s => s.active); const t = s[s.length - 1]?.local?.video; return t ? t.getSettings() : null; })));
  ok(cams[0]?.width === 360 && cams[0]?.height === 640 && cams[1]?.width === 640 && cams[1]?.height === 360, `two real camera feeds, sent as the cameras give them (A ${cams[0]?.width}×${cams[0]?.height} upright phone, B ${cams[1]?.width}×${cams[1]?.height} laptop)`);
  const coBefore = await link(A.page, G.uid, A.uid), vBefore = await link(V.page, null, A.uid);

  /* ── The duel ── */
  const id = await A.page.evaluate(async b => {
    const Bt = await import('/legends/js/services/battles.js'); const L = await import('/legends/js/services/live.js');
    const { db } = await import('/legends/js/core/firebase.js'); const { doc, getDoc } = await import('/legends/js/core/fb.js');
    const r = await getDoc(doc(db, 'liveRooms', b)); return Bt.challenge(L.normalizeRoom(r.id, r.data()), 180);
  }, B.uid);
  (await until(() => B.page.$('[data-accept-battle]:not([disabled])'), 15000))?.click();
  ok(await until(async () => (await roomDoc(A.uid))?.battleId === id && (await roomDoc(B.uid))?.battleId === id, 15000), '1 vs 1 battle running between the two lives');
  const duelOn = (page, n) => until(async () => (await playing(page)).length === n && await page.evaluate(() => { const s = document.querySelector('.stage'); return s.classList.contains('dueling') && s.dataset.layout === 'duel'; }), 40000);
  ok(!!(await duelOn(V.page, 3)) && !!(await duelOn(A.page, 3)) && !!(await duelOn(B.page, 2)), "the duel is on the stage: A and B playing for the viewer and both hosts, A's co-host still on screen");
  const b = await H.adminGet(`battles/${id}`);
  await until(() => Date.now() > b.startsAt + 400, 20000, 100);
  ok(await until(async () => !(await V.page.$('[data-countdown]')) && !(await A.page.$('[data-countdown]')), 30000), 'countdown over, the battle is live');
  await wait(1200);
  const oppBefore = await link(A.page, B.uid, B.uid);

  /** The duel as one phone shows it: two equal boxes side by side, the bench below, each in its side's colour. */
  const duelOk = (f, left, right, benched) => {
    const out = [], main = f.tiles.filter(t => !t.bench), bench = f.tiles.filter(t => t.bench);
    if (main.length !== 2 || bench.length !== benched) return [`${main.length} battlers, ${bench.length} on the bench`];
    const [L, R] = main;
    if (L.uid !== left || R.uid !== right) out.push('this live\'s host is not on the left');
    if (Math.abs(L.r.width - R.r.width) > 2 || Math.abs(L.r.height - R.r.height) > 2) out.push(`boxes not equal (${Math.round(L.r.width)}×${Math.round(L.r.height)} vs ${Math.round(R.r.width)}×${Math.round(R.r.height)})`);
    if (!(L.r.right <= R.r.left + 1 && Math.abs(L.r.top - R.r.top) < 2)) out.push('boxes not side by side');
    if (!/^#3aa0ff$/i.test(L.info.teamColor) || !/^#b06bff$/i.test(R.info.teamColor)) out.push(`side colours ${L.info.teamColor} / ${R.info.teamColor}`);
    if (!main.every(t => t.info.flame)) out.push('Flame / Gift buttons missing');
    if (bench.length && !bench.every(t => t.r.top >= L.r.bottom - 1 && t.r.width * t.r.height < L.r.width * L.r.height / 2)) out.push('the co-host is not small, below the battlers');
    if (f.layout !== 'duel') out.push(`layout ${f.layout}`);
    return out;
  };
  const screens = [['Android phone', phone], ['small phone', { width: 360, height: 640 }], ['tablet', { width: 800, height: 1280 }], ['tablet landscape', { width: 1280, height: 800 }], ['desktop', { width: 1440, height: 900 }]];
  const check = async (who, x, label, size, left, right, benched) => {
    await x.page.setViewportSize(size);
    const good = g => g && !g.problems.length && !duelOk(g, left, right, benched).length && !edgesOk(g).length;
    await until(async () => good(await frames(x.page)), 5000, 250);
    const at = async () => JSON.stringify((await frames(x.page)).tiles.map(t => t.r));
    let still = false, a = await at();
    for (let i = 0; i < 12 && !still; i++) { await wait(300); const c = await at(); still = a === c; a = c; }
    const f = await frames(x.page);
    const tag = `${label} ${size.width}×${size.height}`.replace(/\W+/g, '-');
    const seen = await lookAt(x.page, f, `${OUT}/90-duel-${who}-${tag}.png`);
    const why = [...f.problems, ...duelOk(f, left, right, benched), ...edgesOk(f), ...namesOk(f), ...seen, ...(still ? [] : ['boxes still moving'])];
    const sz = f.tiles.map(t => `${Math.round(t.r.width)}×${Math.round(t.r.height)}${t.fit === 'contain' ? 'w' : ''}`).join(' + ');
    ok(!why.length, `${label} ${size.width}×${size.height} (${who}): both hosts side by side, whole names, heads and shoulders visible, nothing over them (${sz}${why.length ? '; ' + why.join('; ') : ''})`);
  };
  for (const [label, size] of screens) {
    await check('viewer', V, label, size, A.uid, B.uid, 1);
    await check('host A', A, label, size, A.uid, B.uid, 1);
  }
  await check('host B', B, 'Android phone', phone, B.uid, A.uid, 0);
  for (const x of [V, A, B]) await x.page.setViewportSize(phone);
  await wait(1200);
  const oppAfter = await link(A.page, B.uid, B.uid), coAfter = await link(A.page, G.uid, A.uid);
  ok(oppBefore?.id && oppAfter?.id === oppBefore.id && oppAfter.state === 'connected' && oppAfter.vIn > oppBefore.vIn, `resizing / turning the screen reconnected nobody: A ↔ B the same connection (video +${(oppAfter?.vIn || 0) - (oppBefore?.vIn || 0)} B)`);
  ok(coAfter?.id === coBefore?.id && coAfter.state === 'connected' && coAfter.vIn > coBefore.vIn, "A ↔ A's co-host: the same connection through the battle start and every screen");
  ok(!(await A.page.evaluate(() => [...document.querySelectorAll('.stage .tile-live > video')].some(v => v.style.transform || v.style.width))), 'the camera streams are not zoomed or transformed by the layout');

  /* ── Battle over: back to co-hosting ── */
  await A.page.click('[data-battle-end]'); await A.page.click('[data-confirm]');
  ok(await until(async () => !(await roomDoc(A.uid)).battleId, 15000), 'A ends the battle');
  // Accepting the battle linked the two lives: they are still co-hosting after it. A ends that
  // too, to get back to the stage as it was before the battle.
  ok(await until(async () => (await roomDoc(A.uid)).link?.uid === B.uid && (await roomDoc(B.uid)).link?.uid === A.uid, 10000), 'after the battle A and B are still co-hosting (linked lives)');
  await A.page.click(`[data-link-end="${B.uid}"]`); await A.page.click('[data-confirm]');
  ok(await until(async () => !(await roomDoc(A.uid)).link && !(await roomDoc(B.uid)).link && (await roomDoc(B.uid)).status === 'live', 15000), 'A ends co-hosting with B: both lives unlinked, B still live');
  ok(await until(() => V.page.evaluate(({ a, g, b }) => { const s = document.querySelector('.stage'); const seats = [...s.querySelectorAll('.tile-live')].map(t => t.dataset.seat); return !s.classList.contains('battling') && s.dataset.layout === 'auto' && seats.length === 2 && seats.includes(a) && seats.includes(g) && !seats.includes(b) && !document.querySelector('.battle-hud:not([style*="none"])'); }, { a: A.uid, g: G.uid, b: B.uid }), 15000), "the viewer sees A's live co-hosting again: A and the co-host, B's box gone");
  const f = await frames(V.page);
  ok(f.n === 2 && !f.problems.length && !edgesOk(f).length && f.tiles.every(t => t.info.tag && !t.info.flame), `the co-host stage is back as it was (${f.tiles.map(t => `${Math.round(t.r.width)}×${Math.round(t.r.height)}`).join(' + ')}${f.problems.length ? '; ' + f.problems.join('; ') : ''})`);
  await wait(1200);
  const coEnd = await link(A.page, G.uid, A.uid), vEnd = await link(V.page, null, A.uid);
  ok(coEnd?.id === coBefore?.id && coEnd.state === 'connected' && vEnd?.session === vBefore?.session, 'nobody on A\'s live reconnected (co-host connection and the viewer\'s session kept)');

  const errs = [A, G, B, V].flatMap(u => u.page.errors).filter(e => !/favicon|Failed to load resource|WebSocket|websocket|ICE|could not|NotAllowedError|permission-denied|PERMISSION_DENIED|Missing or insufficient/i.test(e));
  ok(errs.length === 0, `no page errors (${errs.length})`);
  if (errs.length) console.log([...new Set(errs)].slice(0, 12).join('\n---\n'));
  console.log(`\n${passes} passed, ${fails} failed`);
  await Promise.all([bP.close(), bL.close()]);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

/**
 * e2e-battle-end.cjs — a battle ending never ends co-hosting. The exact sequence, all through
 * the app's own buttons, with a host, one co-host and a viewer on real phone-to-phone video:
 *
 *    1. start a livestream            2. invite a co-host
 *    3. both cameras and microphones work (audio + video bytes flowing both ways)
 *    4. start a battle                5. finish it (timer)
 *    6. both still connected: same connection objects, media still flowing, results shown,
 *       the host gets two choices, the results wait for the host
 *    7. BATTLE AGAIN                  8. new battle, scores + timer reset, nobody reconnected
 *    9. finish it                    10. JUST HANG OUT
 *   11. both keep talking (media flowing), no battle timer / scores / controls
 *   12. neither was disconnected at any point
 *   + the co-host leaves on their own in the middle of a battle
 *   + the host ends the live in the middle of a battle
 *
 *   node legends/tests/e2e-battle-end.cjs   (emulators + static server + worker-dev running)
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
const battle = id => H.adminGet(`battles/${id}`);
const modeOf = page => page.evaluate(() => document.querySelector('.room')?.dataset.liveMode || null);
const playing = page => page.evaluate(() => [...document.querySelectorAll('.stage .tile-live')].filter(t => { const v = t.querySelector('video'); return v && v.readyState >= 2 && v.videoWidth > 0; }).map(t => t.dataset.seat));
const noBattleUi = page => page.evaluate(() => !document.querySelector('.sb-hud:not(.hidden), .sb-timer, [data-countdown], [data-points], [data-team-score], [data-stage-flame], [data-stage-results], [data-stage-battle-end], .stage.battling'));

/** One phone's connection to one other phone: which RTCPeerConnection it is (tagged once, so a
 *  reconnect shows up as a new id), its state, and the audio / video counters both ways. */
const link = (page, peer) => page.evaluate(async peer => {
  const all = (window.__legendsStages || []).filter(x => x.active && /^[A-Za-z0-9]+$/.test(x.host));
  const m = all[all.length - 1]; if (!m) return null;
  const c = m.conns.get(peer); if (!c) return { missing: true, session: m.session };
  c.pc.__testId = c.pc.__testId || Math.random().toString(36).slice(2, 10);
  let aIn = 0, vIn = 0, aOut = 0, vOut = 0;
  (await c.pc.getStats()).forEach(r => {
    if (r.type === 'inbound-rtp') r.kind === 'audio' ? (aIn = r.bytesReceived) : (vIn = r.bytesReceived);
    if (r.type === 'outbound-rtp') r.kind === 'audio' ? (aOut = r.bytesSent) : (vOut = r.bytesSent);
  });
  const tracks = [m.local?.audio, m.local?.video].filter(Boolean).map(t => `${t.kind}:${t.readyState}:${t.enabled}`);
  return { id: c.pc.__testId, state: c.pc.connectionState, session: m.session, publishing: m.publishing, aIn, vIn, aOut, vOut, tracks };
}, peer);
/** Audio and video really moving both ways on a link (two samples 1.5 s apart). */
async function flowing(page, peer) {
  const a = await link(page, peer); await wait(1500); const b = await link(page, peer);
  if (!a || !b || a.missing || b.missing) return { ok: false, why: 'no connection', a, b };
  const live = b.tracks.length === 2 && b.tracks.every(t => /:live:true$/.test(t));
  const moving = b.aIn > a.aIn && b.vIn > a.vIn && b.aOut > a.aOut && b.vOut > a.vOut;
  return { ok: b.state === 'connected' && live && moving && a.id === b.id, id: b.id, session: b.session, why: `${b.state} tracks=${b.tracks} audio in +${b.aIn - a.aIn} out +${b.aOut - a.aOut} video in +${b.vIn - a.vIn} out +${b.vOut - a.vOut}` };
}

(async () => {
  await H.resetEmulators();
  const browser = await H.launch();
  const vp = { width: 400, height: 760 };
  const mk = async (n, u) => { const x = await H.newUser(browser, { name: u, viewport: vp }); await H.register(x.page, { name: n, username: u, email: `${u}@test.dev` }); x.uid = await H.uidOf(x.page); x.name = n; return x; };
  const host = await mk('Host Nova', 'hostnova'), co = await mk('Cody Cohost', 'codycohost'), V = await mk('Val Viewer', 'valviewer');
  const people = [host, co, V];

  /* 1. Start a livestream */
  await H.go(host.page, '/go-live');
  await host.page.fill('#liveTitle', 'Battle end');
  await host.page.click('[data-start-live]');
  await host.page.waitForFunction(uid => location.hash === `#/live/${uid}`, host.uid, { timeout: 20000 });
  ok(await until(async () => (await roomDoc(host.uid))?.status === 'live'), '1. host starts a livestream');
  // Alone on stage: the Battle sheet only offers other lives to challenge (no stage setup).
  await until(() => host.page.$('[data-battle-btn]'), 8000);
  await host.page.click('[data-battle-btn]');
  await host.page.waitForSelector('.sheet', { timeout: 8000 });
  const solo = await host.page.evaluate(() => ({ setup: !!document.querySelector('[data-stage-setup]'), other: /Battle another live/.test(document.querySelector('.sheet').textContent) }));
  ok(!solo.setup && solo.other, `alone: the Battle sheet shows only "Battle another live", no stage battle setup (${JSON.stringify(solo)})`);
  await host.page.screenshot({ path: `${OUT}/59-battle-sheet-alone.png` });
  await host.page.keyboard.press('Escape'); await wait(400);
  for (const x of [co, V]) await H.go(x.page, `/live/${host.uid}`);
  await wait(1500);

  /* 2. Invite a co-host */
  await host.page.click('[data-invite]');
  await host.page.locator(`[data-invite-user="${co.uid}"]:not([disabled])`).click({ timeout: 10000 });
  (await until(() => co.page.$('[data-accept]'), 10000))?.click();
  await host.page.keyboard.press('Escape');
  ok(await until(async () => !!(await roomDoc(host.uid)).seats?.[co.uid], 10000), '2. co-host accepts the invite and is on stage');

  /* 3. Both cameras and microphones work */
  ok(await until(async () => (await playing(V.page)).length === 2, 60000), '3. viewer sees both cameras');
  ok(await until(async () => (await playing(host.page)).length === 2 && (await playing(co.page)).length === 2, 30000), '3. host and co-host see each other');
  let fH = await until(async () => { const f = await flowing(host.page, co.uid); return f.ok && f; }, 30000, 500);
  let fC = await until(async () => { const f = await flowing(co.page, host.uid); return f.ok && f; }, 30000, 500);
  ok(fH && fC, `3. microphones and cameras live, audio + video flowing both ways (host: ${fH?.why}; co-host: ${fC?.why})`);
  const orig = { hostPc: fH?.id, coPc: fC?.id, hostSession: fH?.session, coSession: fC?.session };
  const same = async label => {
    const a = await flowing(host.page, co.uid), b = await flowing(co.page, host.uid);
    const sameConn = a.id === orig.hostPc && b.id === orig.coPc && a.session === orig.hostSession && b.session === orig.coSession;
    ok(a.ok && b.ok && sameConn, `${label}: both still connected on their original connections, talking both ways (host: ${a.why}; co-host: ${b.why}${sameConn ? '' : '; CONNECTION CHANGED'})`);
  };

  /* 4. Start a battle (Battle button → 1 vs 1 → 1 min → Start) */
  await host.page.click('[data-battle-btn]');
  ok(await until(() => host.page.$('[data-stage-setup] [data-start-stage-battle]:not([disabled])'), 8000), 'with a co-host on stage: the stage battle setup appears, ready to start');
  await host.page.keyboard.press('Escape'); await wait(400);
  const startFromSheet = async () => {
    await host.page.click('[data-battle-btn]');
    await host.page.waitForSelector('[data-start-stage-battle]', { timeout: 10000 });
    await host.page.click('[data-length="60"]');
    await host.page.click('[data-start-stage-battle]');
    return until(async () => (await roomDoc(host.uid)).battleId, 10000);
  };
  const b1 = await startFromSheet();
  const bb1 = b1 && await battle(b1);
  ok(bb1 && bb1.format === '1v1' && bb1.teamOf[host.uid] && bb1.teamOf[co.uid] && bb1.teamOf[host.uid] !== bb1.teamOf[co.uid], '4. host starts a 1 vs 1 battle with the co-host from the Battle button');
  await until(async () => Date.now() > bb1.startsAt + 400, 15000, 200);
  await until(() => V.page.$(`[data-stage-flame="${co.uid}"]`), 8000);
  for (let i = 0; i < 3; i++) { await V.page.click(`[data-stage-flame="${co.uid}"]`); await wait(80); }
  ok(await until(async () => (await battle(b1)).scores[bb1.teamOf[co.uid]] === 3), '4. the battle scores (3 flames for the co-host)');
  await same('4. during the battle');

  /* 5. Finish the battle (the timer runs out) */
  const e1 = await until(async () => { const b = await battle(b1); return b.status === 'ended' && b; }, 90000, 1000);
  ok(e1 && e1.winner === bb1.teamOf[co.uid], `5. the timer stops and the battle finishes, the co-host wins 3–0 (${e1?.winner})`);
  ok(await until(() => V.page.$('[data-stage-results]'), 8000) && await until(() => co.page.$('[data-stage-results]'), 8000), '5. results shown to the viewer and the co-host');
  const timerText = await V.page.evaluate(() => document.querySelector('.sb-timer')?.textContent);
  ok(timerText === 'FINAL', `5. the timer has stopped (${timerText})`);
  await wait(800); // opening animation
  const covers = page => page.evaluate(() => {
    const r = document.querySelector('[data-stage-results]')?.getBoundingClientRect(); if (!r) return 'no results';
    const hit = (a, b) => a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
    const bad = [...document.querySelectorAll('.stage .tile-live, .room-tools .round-btn, .room-top')].filter(e => hit(r, e.getBoundingClientRect())).map(e => e.dataset.seat ? 'camera' : e.className.split(' ')[0]);
    if (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) bad.push('off screen');
    return bad.join(', ') || 'ok';
  });
  const cv = await Promise.all([host, co, V].map(x => covers(x.page)));
  ok(cv.every(c => c === 'ok'), `5. the results card covers no camera or button and fits the screen (${cv.join(' | ')})`);
  await host.page.screenshot({ path: `${OUT}/60-battle-end-choice.png` });
  await co.page.screenshot({ path: `${OUT}/60-battle-end-cohost.png` });

  /* 6. Both remain connected; the host chooses */
  const r6 = await roomDoc(host.uid);
  ok(r6.status === 'live' && !!r6.seats[co.uid], '6. the livestream is still running and the co-host is still on stage');
  await same('6. after the battle finished');
  ok(await host.page.$('[data-post-battle] [data-rematch]') && await host.page.$('[data-post-battle] [data-hang-out]'), '6. the host sees BATTLE AGAIN and JUST HANG OUT');
  ok(await co.page.evaluate(() => !document.querySelector('[data-rematch], [data-hang-out]')), '6. only the host gets the choice');
  await wait(25000); // the results wait for the host (nothing closes on its own)
  ok((await roomDoc(host.uid)).battleId === b1 && await host.page.$('[data-hang-out]'), '6. 25 s later the results are still waiting for the host to choose');
  ok(await until(async () => (await playing(V.page)).length === 2, 10000), '6. both cameras still on screen for viewers');

  /* 7. BATTLE AGAIN */
  await host.page.click('[data-rematch]');
  const b2 = await until(async () => { const r = await roomDoc(host.uid); return r.battleId && r.battleId !== b1 && r.battleId; }, 10000);
  const bb2 = b2 && await battle(b2);
  ok(bb2 && bb2.round === 2 && bb2.teamOf[host.uid] === bb1.teamOf[host.uid] && bb2.teamOf[co.uid] === bb1.teamOf[co.uid] && bb2.participants.length === 2, '7. BATTLE AGAIN starts a new battle with the same two people (no invite)');

  /* 8. New battle, nothing reconnected */
  ok(bb2 && Object.values(bb2.scores).every(v => v === 0) && Object.values(bb2.points).every(v => v === 0) && bb2.durationSec === 60, '8. scores reset to 0 and the timer to 1:00');
  ok(await until(() => V.page.evaluate(() => !!document.querySelector('[data-countdown]') || /^0?1:00$|^00:[0-5]\d$/.test(document.querySelector('.sb-timer')?.textContent || '')), 8000), '8. the new battle\'s countdown / timer is on screen');
  ok(await until(() => V.page.evaluate(() => !document.querySelector('[data-stage-results]')), 8000), '8. the old results are gone');
  await same('8. new battle started');

  /* 9. Finish another battle */
  await until(async () => Date.now() > bb2.startsAt + 400, 15000, 200);
  await until(() => V.page.$(`[data-stage-flame="${host.uid}"]`), 8000);
  for (let i = 0; i < 2; i++) { await V.page.click(`[data-stage-flame="${host.uid}"]`); await wait(80); }
  const e2 = await until(async () => { const b = await battle(b2); return b.status === 'ended' && b; }, 90000, 1000);
  ok(e2 && e2.winner === bb2.teamOf[host.uid], `9. the second battle finishes, the host wins (${e2?.winner})`);
  ok(await until(() => host.page.$('[data-hang-out]'), 8000), '9. the host gets the choice again');
  await same('9. after the second battle');

  /* 10. JUST HANG OUT */
  await host.page.click('[data-hang-out]');
  ok(await until(async () => !(await roomDoc(host.uid)).battleId, 10000), '10. JUST HANG OUT closes the battle');

  /* 11. Both keep talking, no battle left */
  const views = await Promise.all(people.map(x => until(async () => await modeOf(x.page) === 'cohost' && await noBattleUi(x.page), 8000)));
  ok(views.every(Boolean), `11. host, co-host and viewer are back to normal co-hosting: no timer, scores or battle controls (${views})`);
  ok(await until(async () => (await playing(V.page)).length === 2, 10000), '11. both people still on camera for viewers');
  await host.page.screenshot({ path: `${OUT}/61-hang-out.png` });

  /* 12. Neither was disconnected */
  await same('12. hanging out after two battles');
  const r12 = await roomDoc(host.uid);
  ok(r12.status === 'live' && !!r12.seats[co.uid] && Object.keys(r12.seats).length === 1, '12. same livestream, the co-host never left the stage');

  /* The co-host leaves on their own in the middle of a battle */
  const b3 = await startFromSheet();
  await until(async () => Date.now() > (await battle(b3)).startsAt + 400, 15000, 200);
  const hostToViewer = await link(host.page, V.uid);
  await co.page.click('[data-leave-stage]');
  ok(await until(async () => !(await roomDoc(host.uid)).seats[co.uid], 10000), 'leaving: the co-host leaves the stage mid-battle');
  ok(await until(async () => (await battle(b3)).status === 'cancelled' && !(await roomDoc(host.uid)).battleId, 10000), 'leaving: the battle ends without a winner (one side left)');
  ok(await until(async () => await modeOf(V.page) === 'solo' && await noBattleUi(V.page), 8000) && (await roomDoc(host.uid)).status === 'live', 'leaving: the host carries on live alone');
  const hv = await link(host.page, V.uid);
  ok(hv && hostToViewer && hv.id === hostToViewer.id && hv.state === 'connected', 'leaving: the host\'s connection to the viewer was not touched');
  ok(await until(() => co.page.evaluate(() => !!document.querySelector('[data-request-seat]')), 10000) && await until(async () => (await playing(co.page)).includes(host.uid), 20000), 'leaving: the co-host is still in the live, watching the host');

  /* The host ends the live in the middle of a battle */
  await co.page.click('[data-request-seat]');
  await host.page.click('[data-invite]');
  await host.page.waitForSelector(`[data-accept-request="${co.uid}"]`, { timeout: 10000 });
  await host.page.click(`[data-accept-request="${co.uid}"]`);
  await host.page.keyboard.press('Escape');
  ok(await until(async () => !!(await roomDoc(host.uid)).seats[co.uid], 10000) && await until(async () => (await playing(V.page)).length === 2, 60000), 'the co-host rejoins');
  const b4 = await startFromSheet();
  await until(async () => Date.now() > (await battle(b4)).startsAt + 400, 15000, 200);
  await host.page.click('[data-end-live]'); await host.page.click('[data-confirm]');
  ok(await until(async () => (await roomDoc(host.uid)).status === 'ended', 10000), 'host ending the live ends it');
  ok(await until(async () => (await battle(b4)).status === 'cancelled', 10000), '…and cancels the battle that was running');
  ok(await until(() => co.page.$('.room-ended'), 10000) && await until(() => V.page.$('.room-ended'), 10000), 'co-host and viewer see that the live has ended');

  const errs = people.flatMap(u => u.page.errors).filter(e => !/favicon|Failed to load resource|WebSocket|websocket|ICE|could not|NotAllowedError|permission-denied|PERMISSION_DENIED|Missing or insufficient/i.test(e));
  ok(errs.length === 0, `no page errors (${errs.length})`);
  if (errs.length) console.log([...new Set(errs)].slice(0, 12).join('\n---\n'));
  console.log(`\n${passes} passed, ${fails} failed`);
  await browser.close();
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

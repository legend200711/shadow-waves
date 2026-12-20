/**
 * e2e-live.cjs — live streaming against a local LiveKit dev server + emulators + local Worker.
 * Host goes live → 5 viewers → chat / flames / gift → 6-person stage (request + invites)
 * → moderation (mute / remove) → second host → Live Battle with flames + gift → winner → end live.
 */
const H = require('./harness.cjs');
const path = require('path');
const OUT = path.join(__dirname, 'output');
let fails = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 10000, step = 300) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(step); } return null; }
const tileInfo = page => page.evaluate(() => [...document.querySelectorAll('.stage .tile-live')].map(t => { const v = t.querySelector('video'); return `${t.dataset.seat.slice(0, 4)}:${v ? `rs${v.readyState}/w${v.videoWidth}/p${v.paused ? 0 : 1}` : t.innerText.replace(/\n/g, ' ').slice(0, 30)}`; }).join(' | '));
const videosPlaying = page => page.evaluate(() => [...document.querySelectorAll('.stage .tile-live video, .battle-split video')].filter(v => v.readyState >= 2 && v.videoWidth > 0).length);

(async () => {
  await H.resetEmulators();
  const browser = await H.launch();
  const vp = { width: 400, height: 760 };
  const names = [['Hal Storm', 'halstorm'], ['Ivy Blaze', 'ivyblaze'], ['Vee One', 'veeone'], ['Vee Two', 'veetwo'], ['Vee Three', 'veethree'], ['Vee Four', 'veefour'], ['Vee Five', 'veefive']];
  const U = [];
  for (const [n, u] of names) {
    const x = await H.newUser(browser, { name: u, viewport: vp });
    await H.register(x.page, { name: n, username: u, email: `${u}@test.dev` });
    x.uid = await H.uidOf(x.page); x.name = n; U.push(x);
  }
  const [host, host2, ...V] = U;
  ok(U.every(u => u.uid), 'registered 7 users');

  // ── Go live ──
  await H.go(host.page, '/go-live');
  await host.page.fill('#liveTitle', 'Midnight session');
  await host.page.click('[data-start-live]');
  await host.page.waitForFunction(uid => location.hash === `#/live/${uid}`, host.uid, { timeout: 20000 });
  const room = await until(() => H.adminGet(`liveRooms/${host.uid}`));
  ok(room && room.status === 'live' && room.engine === 'livekit' && room.title === 'Midnight session', 'room doc live');
  ok(await until(async () => (await videosPlaying(host.page)) >= 1, 15000), 'host sees own camera');
  ok(await host.page.evaluate(() => { const w = document.createTreeWalker(document.querySelector('.room'), NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) if (n.nodeValue.trim() === 'null') return false; return true; }), 'no stray "null" text in the room');

  // ── Viewers ──
  await H.go(V[0].page, '/live-feed');
  ok(await until(() => V[0].page.evaluate(t => document.body.innerText.includes(t), 'Midnight session')), 'live appears in Live Feed');
  await V[0].page.screenshot({ path: `${OUT}/20-live-feed.png` });
  for (const v of V) await H.go(v.page, `/live/${host.uid}`);
  ok(await until(async () => (await videosPlaying(V[4].page)) >= 1, 20000), 'viewer receives host video');
  const vc = await until(async () => { const t = (await host.page.textContent('[data-viewers]')).trim(); return t === '5' && t; }, 15000);
  ok(!!vc, `viewer count shows 5 (${vc})`);

  // chat + flames
  await V[0].page.fill('#liveChatInput', 'Hello from the shadows');
  await V[0].page.keyboard.press('Enter');
  ok(await until(() => host.page.evaluate(() => document.querySelector('.room-chat').innerText.includes('Hello from the shadows'))), 'host sees chat');
  for (let i = 0; i < 4; i++) await V[1].page.click('[data-live-flame]');
  ok(await until(async () => (await H.adminGet(`liveRooms/${host.uid}`)).flames >= 4), 'live flames counted');
  // gift to host
  await H.adminSet(`wallets/${V[4].uid}`, { uid: V[4].uid, shadowCoins: 1000 });
  await V[4].page.click('[data-live-gift]');
  await V[4].page.waitForSelector('.gift-item');
  await V[4].page.click('[data-gift="wolf"]');
  await V[4].page.click('[data-send-gift]');
  ok(await until(() => host.page.evaluate(() => !!document.querySelector('.chat-line.gift'))), 'live gift line shown to host');
  ok(await until(async () => (await H.adminGet(`wallets/${V[4].uid}`)).shadowCoins === 900), 'viewer charged 100');
  await V[4].page.keyboard.press('Escape');
  await host.page.screenshot({ path: `${OUT}/21-live-host-solo.png` });

  // ── Co-hosting: V0 requests, V1..V3 invited (5 guests total incl. V4 via invite) ──
  await V[0].page.click('[data-request-seat]');
  await host.page.click('[data-invite]');
  await host.page.waitForSelector(`[data-accept-request="${V[0].uid}"]`, { timeout: 10000 });
  await host.page.click(`[data-accept-request="${V[0].uid}"]`);
  ok(await until(async () => (await videosPlaying(host.page)) >= 2, 20000), 'request accepted → 2 on stage');
  for (const v of V.slice(1)) {
    await host.page.locator(`[data-invite-user="${v.uid}"]:not([disabled])`).click({ timeout: 10000 });
    await host.page.locator(`[data-invite-user="${v.uid}"]`).filter({ hasText: 'Invited' }).waitFor({ timeout: 10000 }).catch(() => {});
  }
  for (const v of V.slice(1)) {
    const acc = await until(() => v.page.$('[data-accept]'), 10000);
    if (acc) await acc.click();
  }
  await host.page.keyboard.press('Escape');
  const seats = await until(async () => { const r = await H.adminGet(`liveRooms/${host.uid}`); return Object.keys(r.seats || {}).length === 5 && r.seats; }, 20000);
  ok(!!seats, 'five co-hosts seated');
  ok(seats && new Set(Object.values(seats).map(s => s.slot)).size === 5, 'unique seat slots');
  ok(await until(() => host.page.$('.stage.n6'), 10000), 'stage uses 6-person layout');
  const six = await until(async () => (await videosPlaying(V[2].page)) === 6 && 6, 30000);
  ok(six === 6, `guest sees 6 live videos (${await videosPlaying(V[2].page)})`);
  if (six !== 6) console.log('   V2 tiles:', await tileInfo(V[2].page));
  ok(await until(async () => (await videosPlaying(host2.page.isClosed() ? host.page : host.page)) === 6, 20000), 'host sees 6 live videos');
  await host.page.screenshot({ path: `${OUT}/22-stage-6-mobile.png` });
  await host.page.setViewportSize({ width: 1280, height: 800 }); await wait(800);
  await host.page.screenshot({ path: `${OUT}/23-stage-6-desktop.png` });
  await host.page.setViewportSize(vp);

  // a 6th guest is refused by rules (stage full)
  const extra = await host2.page.evaluate(async h => {
    const { db } = await import('/legends/js/core/firebase.js');
    const { doc, updateDoc } = await import('/legends/js/core/fb.js');
    try { await updateDoc(doc(db, 'liveRooms', h), { [`seats.${(await import('/legends/js/core/store.js')).store.get().user.uid}`]: { name: 'x', slot: 1 } }); return 'WROTE'; } catch (e) { return e.code; }
  }, host.uid);
  ok(extra === 'permission-denied', 'non-host cannot seat themselves');

  // moderation: mute V1's mic through LiveKit
  await host.page.click(`[data-manage="${V[1].uid}"]`); // corner button on the tile
  await host.page.click('.action-item >> text=Mute microphone');
  ok(await until(async () => (await H.adminGet(`liveRooms/${host.uid}`)).seats[V[1].uid].forceMuted === true), 'guest force-muted flag');
  ok(await until(() => V[1].page.evaluate(() => document.querySelector('[data-mic]')?.disabled === true), 8000), 'guest mic button locked');
  // remove V3 from stage
  // remove V3 from the Stage sheet's "On stage" list
  await host.page.click('[data-invite]');
  await host.page.locator(`[data-guest-remove="${V[3].uid}"]`).click({ timeout: 10000 });
  await host.page.keyboard.press('Escape');
  ok(await until(async () => !(await H.adminGet(`liveRooms/${host.uid}`)).seats[V[3].uid]), 'guest removed');
  ok(await until(() => host.page.$('.stage.n5'), 10000), 'layout adapts to 5');
  // V4 leaves on their own
  await V[4].page.click('[data-leave-stage]');
  ok(await until(() => host.page.$('.stage.n4'), 10000), 'layout adapts to 4');
  await host.page.screenshot({ path: `${OUT}/24-stage-4.png` });
  ok(await until(async () => (await videosPlaying(V[3].page)) >= 4, 20000), 'removed guest is back to watching');
  console.log('   V3 tiles:', await tileInfo(V[3].page));

  // ── Battle ──
  await H.go(host2.page, '/go-live');
  await host2.page.fill('#liveTitle', 'Ivy arena');
  await host2.page.click('[data-start-live]');
  await host2.page.waitForFunction(uid => location.hash === `#/live/${uid}`, host2.uid, { timeout: 20000 });
  // 30-second battle (UI default is 3 minutes) started through the service the Battle sheet uses.
  const battleId = await host.page.evaluate(async h2 => {
    const B = await import('/legends/js/services/battles.js');
    const L = await import('/legends/js/services/live.js');
    const { db } = await import('/legends/js/core/firebase.js');
    const { doc, getDoc } = await import('/legends/js/core/fb.js');
    const r = await getDoc(doc(db, 'liveRooms', h2));
    return B.challenge(L.normalizeRoom(r.id, r.data()), 30);
  }, host2.uid);
  ok(!!battleId, 'battle challenge sent');
  const acceptBtn = await until(() => host2.page.$('[data-accept-battle]'), 10000);
  ok(!!acceptBtn, 'opponent sees battle invite');
  await acceptBtn.click();
  const bt = await until(async () => { const b = await H.adminGet(`battles/${battleId}`); return b.status === 'active' && b; });
  ok(bt && bt.endsAt - bt.startsAt === 30000, 'battle active with 30 s window');
  ok(await until(async () => (await H.adminGet(`liveRooms/${host.uid}`)).battleId === battleId), 'challenger room linked');
  ok(await until(() => V[3].page.$('[data-countdown]'), 8000), 'viewers see countdown');
  ok(await until(async () => (await videosPlaying(V[3].page)) >= 2, 20000), 'battle split shows both hosts');
  await until(() => V[3].page.evaluate(() => !document.querySelector('[data-countdown]')), 10000);
  await V[3].page.screenshot({ path: `${OUT}/25-battle-viewer.png` });
  for (let i = 0; i < 6; i++) { await V[3].page.click('[data-battle-flame="A"]'); await wait(60); }
  ok(await until(async () => (await H.adminGet(`battles/${battleId}`)).scoreA >= 6), 'flames add to side A');
  await V[4].page.click('[data-battle-gift="B"]');
  await V[4].page.waitForSelector('.gift-item');
  await V[4].page.click('[data-gift="blue_flame"]');
  await V[4].page.click('[data-send-gift]');
  ok(await until(async () => (await H.adminGet(`battles/${battleId}`)).scoreB === 50), 'gift adds 50 to side B');
  ok(await until(() => host.page.evaluate(() => document.querySelector('.battle-bar .bb-b')?.textContent === '50')), 'score bar updates live');
  await wait(800);
  await host.page.screenshot({ path: `${OUT}/26-battle-host.png` });
  // wait for end + winner
  const ended = await until(async () => { const b = await H.adminGet(`battles/${battleId}`); return b.status === 'ended' && b; }, 45000, 1000);
  ok(ended && ended.winner === host2.uid, `battle finalised, winner = side B (${ended?.winner})`);
  ok(await until(() => V[3].page.$('[data-winner]'), 8000), 'winner announcement shown');
  await V[3].page.screenshot({ path: `${OUT}/27-battle-winner.png` });
  ok(await until(async () => !(await H.adminGet(`liveRooms/${host.uid}`)).battleId, 20000), 'room unlinked after battle');
  ok(await until(() => host.page.evaluate(() => !document.querySelector('.stage').classList.contains('hidden')), 10000), 'stage returns after battle');
  await H.go(host.page, '/legend'); // host leaves room screen → live ends
  ok(await until(async () => (await H.adminGet(`liveRooms/${host.uid}`)).status === 'ended'), 'leaving the room ends the live');
  ok(await until(() => V[0].page.evaluate(() => /ended/i.test(document.body.innerText))), 'viewers see live ended');
  const hist = await host.page.evaluate(async uid => (await import('/legends/js/services/battles.js')).battleHistory(uid).then(r => r.record), host.uid);
  ok(hist && hist.losses === 1, `battle history (${JSON.stringify(hist)})`);

  // end the second live via the UI
  await host2.page.click('[data-end-live]');
  await host2.page.click('[data-confirm]');
  ok(await until(async () => (await H.adminGet(`liveRooms/${host2.uid}`)).status === 'ended'), 'End live button ends room');

  const errs = U.flatMap(u => u.page.errors).filter(e => !/favicon|Failed to load resource|WebSocket|websocket|ICE|could not|NotAllowedError/i.test(e));
  ok(errs.length === 0, `no page errors (${errs.length})`);
  if (errs.length) console.log([...new Set(errs)].slice(0, 15).join('\n---\n'));
  await browser.close();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

/**
 * e2e-cohost-battles.cjs — multi-person co-hosting and STAGE BATTLES, against the emulators +
 * local Worker, with 7 phones (host, 5 guests, 1 viewer) on real phone-to-phone video.
 *
 *   1. host starts a live · a viewer's stage request is rejected · five guests join
 *      (two by request, three by invite)
 *   2. all six cameras fit on screen: inside the screen, not overlapping each other, not under
 *      the top bar / buttons / bottom bar / chat, whole video shown (contain), camera's shape kept
 *   3. 1v1 battle: only taps score (1 point a tap); a gift is paid, shown and recorded but
 *      adds nothing; taps in the last second still count; timer, results, winner by taps ·
 *      nobody disconnects
 *   4. another battle with no new invites (Rematch) · ended early → back to normal, still connected
 *   5. 2v2 started from the Battle sheet (format + teams) · teams side by side
 *   6. 2v2, 3v3 and six-person free-for-all battles played to the end: teammates' taps add up
 *      to the team's total, a gift to the trailing team changes nothing, the most taps wins
 *   7. rules: no one but the host starts / ends a battle, points can't be forged, winner must match
 *   8. a guest is removed and another leaves during the broadcast · the rest stay connected
 *   9. phone, tablet and desktop layouts (with and without a battle)
 *  10. battle history counts stage battles
 *
 *   node legends/tests/e2e-cohost-battles.cjs   (emulators + static server + worker-dev running)
 */
const H = require('./harness.cjs');
const path = require('path');
const OUT = path.join(__dirname, 'output');
require('fs').mkdirSync(OUT, { recursive: true });
let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); c ? passes++ : fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
const modeOf = page => page.evaluate(() => document.querySelector('.room')?.dataset.liveMode || null);
async function until(fn, ms = 10000, step = 300) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(step); } return null; }

/** Playing videos on stage tiles (by seat uid). */
const playing = page => page.evaluate(() => [...document.querySelectorAll('.stage .tile-live')].filter(t => { const v = t.querySelector('video'); return v && v.readyState >= 2 && v.videoWidth > 0; }).map(t => t.dataset.seat));
/** Every phone's live connection: still active, still publishing (guests), connections up. */
const conn = page => page.evaluate(() => { const s = (window.__legendsStages || []).filter(x => x.active && /^[A-Za-z0-9]+$/.test(x.host)); const m = s[s.length - 1]; return m ? { active: m.active, publishing: m.publishing, session: m.session, up: [...m.conns.values()].filter(c => c.pc.connectionState === 'connected').length } : null; });
/** Layout check: every tile fully visible, no overlaps, nothing on top, video not cropped. */
const layout = page => page.evaluate(() => {
  const vw = innerWidth, vh = innerHeight, E = 1;
  const tiles = [...document.querySelectorAll('.stage .tile-live')].map(t => ({ uid: t.dataset.seat, r: t.getBoundingClientRect(), v: t.querySelector('video') }));
  const vis = e => e && !e.closest('.hidden') && e.getBoundingClientRect().height > 0;
  const blockers = ['.room-top', '.room-bar', '.room-tools', '.sb-hud'].map(s => document.querySelector(s)).filter(vis).map(e => ({ s: e.className.split(' ')[0], r: e.getBoundingClientRect() }));
  // Controls inside the top bar / rail are the real blockers; the bars' empty margins are not drawn.
  const chat = document.querySelector('.room-chat'); const chatR = chat && chat.children.length ? chat.getBoundingClientRect() : null;
  const hit = (a, b) => a.left < b.right - E && a.right > b.left + E && a.top < b.bottom - E && a.bottom > b.top + E;
  const problems = [];
  for (const t of tiles) {
    if (t.r.left < -E || t.r.top < -E || t.r.right > vw + E || t.r.bottom > vh + E) problems.push(`${t.uid.slice(0, 4)} off screen`);
    for (const b of blockers) if (hit(t.r, b.r)) problems.push(`${t.uid.slice(0, 4)} under ${b.s}`);
    if (chatR && hit(t.r, chatR)) problems.push(`${t.uid.slice(0, 4)} under chat`);
    if (t.v) {
      const fit = getComputedStyle(t.v).objectFit;
      if (tiles.length > 1 && fit !== 'contain') problems.push(`${t.uid.slice(0, 4)} video ${fit}`);
      if (t.v.videoWidth) { const va = t.v.videoWidth / t.v.videoHeight, ta = t.r.width / t.r.height; if (Math.abs(va - ta) / va > 0.06) problems.push(`${t.uid.slice(0, 4)} shape ${ta.toFixed(2)} vs camera ${va.toFixed(2)}`); }
    }
  }
  for (let i = 0; i < tiles.length; i++) for (let j = i + 1; j < tiles.length; j++) if (hit(tiles[i].r, tiles[j].r)) problems.push(`${tiles[i].uid.slice(0, 4)} overlaps ${tiles[j].uid.slice(0, 4)}`);
  const minW = Math.min(...tiles.map(t => t.r.width));
  return { n: tiles.length, problems, minW: Math.round(minW), cls: document.querySelector('.stage')?.className };
});
const roomDoc = uid => H.adminGet(`liveRooms/${uid}`);
const battle = id => H.adminGet(`battles/${id}`);

(async () => {
  await H.resetEmulators();
  const browser = await H.launch();
  const vp = { width: 400, height: 760 };
  const names = [['Host Nova', 'hostnova'], ['Gia One', 'giaone'], ['Gus Two', 'gustwo'], ['Gwen Three', 'gwenthree'], ['Gil Four', 'gilfour'], ['Gemma Five', 'gemmafive'], ['Val Viewer', 'valviewer']];
  const U = [];
  for (const [n, u] of names) {
    const x = await H.newUser(browser, { name: u, viewport: vp });
    await H.register(x.page, { name: n, username: u, email: `${u}@test.dev` });
    x.uid = await H.uidOf(x.page); x.name = n; U.push(x);
  }
  const [host, ...rest] = U; const G = rest.slice(0, 5), V = rest[5];
  ok(U.every(u => u.uid), 'registered host, 5 guests and a viewer');

  /* ── 1. Live + co-hosts ── */
  await H.go(host.page, '/go-live');
  await host.page.fill('#liveTitle', 'Stage battles');
  await host.page.click('[data-start-live]');
  await host.page.waitForFunction(uid => location.hash === `#/live/${uid}`, host.uid, { timeout: 20000 });
  ok(await until(async () => (await roomDoc(host.uid))?.status === 'live'), 'host is live');
  ok(await until(async () => await modeOf(host.page) === 'solo'), 'NORMAL LIVE: host broadcasts alone (mode solo)');
  for (const x of [...G, V]) await H.go(x.page, `/live/${host.uid}`);
  await wait(1500);
  // rejected request: the viewer asks, the host declines
  await V.page.click('[data-request-seat]');
  await host.page.click('[data-invite]');
  await host.page.waitForSelector(`[data-request="${V.uid}"]`, { timeout: 10000 });
  await host.page.click(`[data-request="${V.uid}"] >> text=Decline`);
  ok(await until(async () => (await H.adminGet(`liveRooms/${host.uid}/invites/${V.uid}`))?.status === 'declined'), 'host rejects a stage request');
  // two guests by request
  for (const g of G.slice(0, 2)) await g.page.click('[data-request-seat]');
  for (const g of G.slice(0, 2)) { await host.page.waitForSelector(`[data-accept-request="${g.uid}"]`, { timeout: 10000 }); await host.page.click(`[data-accept-request="${g.uid}"]`); await wait(400); }
  // three by invite
  for (const g of G.slice(2)) {
    await host.page.locator(`[data-invite-user="${g.uid}"]:not([disabled])`).click({ timeout: 10000 });
    await host.page.locator(`[data-invite-user="${g.uid}"]`).filter({ hasText: 'Invited' }).waitFor({ timeout: 10000 }).catch(() => {});
  }
  for (const g of G.slice(2)) { const a = await until(() => g.page.$('[data-accept]'), 10000); if (a) await a.click(); }
  await host.page.keyboard.press('Escape');
  ok(await until(async () => Object.keys((await roomDoc(host.uid)).seats || {}).length === 5, 20000), 'five guests on stage (2 requests accepted, 3 invites accepted)');
  ok(await until(async () => (await playing(V.page)).length === 6, 90000), `viewer sees all 6 cameras (${(await playing(V.page)).length})`);
  ok(await until(async () => (await playing(host.page)).length === 6, 60000), 'host sees all 6 cameras');
  // CO-HOSTING: inviting guests is a live feature on its own. Nothing about battles appears.
  await wait(4000);
  const noBattleUi = page => page.evaluate(() => !document.querySelector('.sb-hud, .sb-timer, [data-countdown], [data-points], [data-team], [data-team-score], [data-stage-flame], [data-stage-results], .duel, .stage.battling'));
  {
    const r = await roomDoc(host.uid);
    ok(!r.battleId && !r.battleKind, 'CO-HOSTING: five guests joined and no battle started on its own');
    const docs = await host.page.evaluate(async h => { const { db } = await import('/legends/js/core/firebase.js'); const { collection, query, where, getDocs } = await import('/legends/js/core/fb.js'); return (await getDocs(query(collection(db, 'battles'), where('room', '==', h)))).size; }, host.uid).catch(e => 'ERR ' + e.message);
    ok(docs === 0, `CO-HOSTING: no battle record exists for this live (${docs})`);
    const modes = await Promise.all([host, G[0], G[4], V].map(x => modeOf(x.page)));
    ok(modes.every(m => m === 'cohost'), `CO-HOSTING: host, guests and viewers are all in co-hosting mode (${modes})`);
    const clean = await Promise.all([host, G[0], V].map(x => noBattleUi(x.page)));
    ok(clean.every(Boolean), `CO-HOSTING: no timer, scores, teams, points or battle buttons on anyone's screen (${clean})`);
    const guestNoBattleBtn = await G[0].page.evaluate(() => !document.querySelector('[data-battle-btn]'));
    ok(guestNoBattleBtn && await host.page.$('[data-battle-btn]'), 'only the host has the Battle button; guests just talk');
  }
  ok(await until(async () => (await playing(G[2].page)).length === 6, 60000), 'a guest sees all 6 cameras');

  /* ── 2. Six cameras fit (phone) ── */
  await wait(800);
  let L = await layout(V.page);
  ok(L.n === 6 && !L.problems.length, `phone: 6 cameras fully visible, nothing covers them (${L.problems.join('; ') || 'ok'}, smallest ${L.minW}px)`);
  L = await layout(host.page);
  ok(L.n === 6 && !L.problems.length, `phone (host controls): 6 cameras fully visible (${L.problems.join('; ') || 'ok'})`);
  await host.page.screenshot({ path: `${OUT}/40-cohost-6-phone.png` });

  const allConnected = async label => {
    const seats = Object.keys((await roomDoc(host.uid)).seats || {});
    const states = await Promise.all([host, ...G].map(x => conn(x.page)));
    const onStage = [host, ...G].filter(x => x === host || seats.includes(x.uid));
    const pubOk = onStage.every(x => { const s = states[[host, ...G].indexOf(x)]; return s && s.active && s.publishing; });
    const vids = (await playing(V.page)).length;
    ok(pubOk && vids === onStage.length && (await roomDoc(host.uid)).status === 'live',
      `${label}: live on, all ${onStage.length} on stage still connected and seen by viewers (${vids} videos)`);
    return states.map(s => s?.session);
  };
  const sessions0 = await allConnected('before battles');

  // coins for gifts
  await H.adminSet(`wallets/${V.uid}`, { uid: V.uid, shadowCoins: 5000 });

  /* ── 3. 1v1: host vs Gia (service, 30 s) ── */
  const start = (format, teamOf, durationSec = 30) => host.page.evaluate(async ({ format, teamOf, durationSec, h }) => {
    const SB = await import('/legends/js/services/battle-session.js');
    const { db } = await import('/legends/js/core/firebase.js'); const { doc, getDoc } = await import('/legends/js/core/fb.js');
    const r = (await getDoc(doc(db, 'liveRooms', h))).data();
    const people = [{ uid: h, name: r.hostName, avatar: '' }, ...Object.entries(r.seats).sort((a, b) => a[1].slot - b[1].slot).map(([uid, s]) => ({ uid, name: s.name, avatar: '' }))];
    return SB.startStageBattle({ hostUid: h, format, teamOf, people, durationSec });
  }, { format, teamOf, durationSec, h: host.uid });
  // Taps during the 3-2-1 countdown don't count (the app says so): wait until the battle runs on the viewer's screen.
  const liveNow = async id => {
    const b = await battle(id);
    await until(() => Date.now() > b.startsAt + 400, 15000, 100);
    return until(() => V.page.evaluate(id => !document.querySelector('[data-countdown]') && !!document.querySelector(`.sb-hud[data-stage-battle="${id}"]:not(.hidden)`), id), 8000);
  };
  const b1 = await start('1v1', { [host.uid]: 't0', [G[0].uid]: 't1' });
  ok(!!b1 && (await roomDoc(host.uid)).battleId === b1 && (await roomDoc(host.uid)).battleKind === 'stage', 'host starts a 1v1 stage battle');
  ok(await until(() => V.page.$('[data-countdown]'), 8000), 'countdown shown');
  ok(await until(() => V.page.$('.sb-hud .sb-timer'), 8000), 'battle timer shown');
  ok(await until(async () => await modeOf(V.page) === 'battle' && await modeOf(G[3].page) === 'battle'), 'BATTLE: the battle runs inside the same live (mode battle)');
  await until(() => V.page.evaluate(() => !document.querySelector('[data-countdown]')), 10000);
  ok(await until(async () => (await playing(V.page)).length === 6), 'during the battle every camera is still on screen');
  L = await layout(V.page);
  ok(!L.problems.length && /battling/.test(L.cls), `1v1: battlers side by side, the other 4 on the bench, all visible (${L.problems.join('; ') || 'ok'})`);
  const tileOrder = await V.page.evaluate(() => [...document.querySelectorAll('.stage .tile-live')].slice(0, 2).map(t => [t.dataset.seat, Math.round(t.getBoundingClientRect().left), Math.round(t.getBoundingClientRect().top)]));
  ok(tileOrder[0][0] === host.uid && tileOrder[1][0] === G[0].uid && tileOrder[0][1] < tileOrder[1][1] && Math.abs(tileOrder[0][2] - tileOrder[1][2]) < 2, '1v1 is side by side');
  await V.page.screenshot({ path: `${OUT}/41-battle-1v1.png` });
  // Taps are the only score: each tap is one point for that person and their team.
  for (let i = 0; i < 5; i++) { await V.page.click(`[data-stage-flame="${G[0].uid}"]`); await wait(60); }
  for (let i = 0; i < 3; i++) { await V.page.click(`[data-stage-flame="${host.uid}"]`); await wait(60); }
  ok(await until(async () => { const b = await battle(b1); return b.points[G[0].uid] === 5 && b.scores.t1 === 5 && b.points[host.uid] === 3 && b.scores.t0 === 3 && b; }), 'taps: exactly +1 a tap (Gia 5, host 3) for the person and their team');
  ok(await until(() => Promise.all([host, V, G[0]].map(x => x.page.evaluate(u => [document.querySelector('[data-team-score="t0"]')?.textContent, document.querySelector('[data-team-score="t1"]')?.textContent, document.querySelector(`[data-points="${u}"]`)?.textContent].join(' '), G[0].uid)))
    .then(v => v.every(t => t === '3 5 5')), 8000), 'everyone (host, viewer, Gia) sees the live team tap totals and Gia\'s taps on her tile');
  // A gift to the host: paid, animated, shown and recorded, but no points.
  const coins1 = (await H.adminGet(`wallets/${V.uid}`)).shadowCoins;
  await host.page.evaluate(() => { window.__fx = []; new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => n.nodeType === 1 && n.dataset.giftFx && window.__fx.push(n.dataset.giftFx)))).observe(document.body, { childList: true }); });
  await V.page.click(`[data-stage-gift="${host.uid}"]`);
  await V.page.waitForSelector('.gift-item'); await V.page.click('[data-gift="blue_flame"]'); await V.page.click('[data-send-gift]');
  ok(await until(async () => (await H.adminGet(`wallets/${V.uid}`)).shadowCoins === coins1 - 50), `the battle gift is still paid (${coins1} → ${coins1 - 50})`);
  await V.page.keyboard.press('Escape');
  const tx1 = await until(async () => (await H.adminList('giftTransactions')).find(t => t.battleId === b1 && t.recipientId === host.uid));
  ok(tx1 && tx1.coinAmount === 50 && tx1.side === 't0' && tx1.status === 'completed', 'the battle gift transaction is recorded (50 coins, Team Blue)');
  ok(await until(async () => (await H.adminList(`liveRooms/${host.uid}/liveMessages`)).some(m => m.type === 'gift' && m.giftId === 'blue_flame' && m.side === 't0')), 'the gift line shows in the live');
  ok(await until(() => host.page.evaluate(() => window.__fx.includes('blue_flame')), 8000), 'the gift animation plays for the host');
  await wait(2500);
  const g1 = await battle(b1);
  ok(g1.points[host.uid] === 3 && g1.scores.t0 === 3 && g1.points[G[0].uid] === 5 && g1.scores.t1 === 5, `the gift doesn't change any points or team score (${JSON.stringify(g1.points)} ${JSON.stringify(g1.scores)})`);
  ok(await host.page.evaluate(() => document.querySelector('[data-team-score="t0"]')?.textContent) === '3', 'the score bar still shows the taps only');
  // Taps in the very last second still count: they are sent after the end, and the winner waits for them.
  const late1 = await V.page.evaluate(async ({ u, endsAt }) => {
    while (Date.now() < endsAt - 700) await new Promise(r => setTimeout(r, 20));
    for (let i = 0; i < 2; i++) document.querySelector(`[data-stage-flame="${u}"]`).click();
    return endsAt - Date.now();
  }, { u: G[0].uid, endsAt: g1.endsAt });
  const e1 = await until(async () => { const b = await battle(b1); return b.status === 'ended' && b; }, 45000, 1000);
  ok(e1 && e1.points[G[0].uid] === 7 && e1.scores.t1 === 7 && e1.scores.t0 === 3, `2 taps ${late1} ms before the end still count (final ${JSON.stringify(e1?.scores)}, expected t0 3, t1 7)`);
  ok(e1 && e1.winner === 't1', `battle finished by the timer: the team with more taps wins (Gia), not the team that got the gift (${e1?.winner})`);
  ok(await until(() => V.page.$('[data-stage-results]'), 8000), 'results shown to viewers');
  const finals1 = await V.page.evaluate(() => [...document.querySelectorAll('[data-final]')].map(r => `${r.dataset.final}=${r.querySelector('b')?.textContent}`).join(' '));
  ok(finals1 === 't1=7 taps t0=3 taps', `the results show each team's taps (${finals1})`);
  await V.page.screenshot({ path: `${OUT}/42-battle-1v1-results.png` });
  await wait(2500);
  const sessions1 = await allConnected('after the 1v1');
  ok(sessions1.every((s, i) => s === sessions0[i]), 'nobody reconnected: every phone kept its original connection');

  /* ── 4. Another battle with no invites: Rematch, then end it early ── */
  await host.page.click('[data-rematch]');
  const b2 = await until(async () => { const r = await roomDoc(host.uid); return r.battleId && r.battleId !== b1 && r.battleId; }, 10000);
  const bb2 = b2 && await battle(b2);
  ok(bb2 && bb2.round === 2 && bb2.teamOf[host.uid] === 't0' && bb2.teamOf[G[0].uid] === 't1', 'Rematch starts a new battle with the same line-up (no invites)');
  await until(() => V.page.evaluate(() => !document.querySelector('[data-countdown]')), 10000);
  await host.page.click('[data-stage-battle-end]'); await host.page.click('[data-confirm]');
  ok(await until(async () => (await battle(b2)).status === 'cancelled'), 'host ends the battle early (cancelled, no winner)');
  ok(await until(async () => !(await roomDoc(host.uid)).battleId, 10000), 'stage returns to normal live mode');
  ok(await until(() => V.page.evaluate(() => !document.querySelector('.stage').classList.contains('battling') && !document.querySelector('.sb-hud')), 8000), 'viewers see the normal stage again');
  await wait(1500);
  const sessions2 = await allConnected('after the cancelled battle');
  ok(sessions2.every((s, i) => s === sessions0[i]), 'still the original connections');
  ok(await modeOf(V.page) === 'cohost' && await noBattleUi(V.page) && Object.keys((await roomDoc(host.uid)).seats).length === 5, 'after ending a battle the live is back to co-hosting with all 5 guests');

  /* ── 5. 2v2 from the Battle sheet ── */
  await host.page.click('[data-battle-btn]');
  await host.page.waitForSelector('[data-stage-setup]');
  await host.page.click('[data-format="2v2"]');
  await host.page.click(`[data-pick="${host.uid}:t0"]`); await host.page.click(`[data-pick="${G[0].uid}:t0"]`);
  await host.page.click(`[data-pick="${G[1].uid}:t1"]`); await host.page.click(`[data-pick="${G[2].uid}:t1"]`);
  for (const g of G.slice(3)) await host.page.click(`[data-pick="${g.uid}:out"]`);
  await host.page.screenshot({ path: `${OUT}/43-battle-sheet-2v2.png` });
  ok(await host.page.isEnabled('[data-start-stage-battle]'), 'Battle sheet: 2v2 line-up is valid');
  await host.page.click('[data-start-stage-battle]');
  const b3 = await until(async () => (await roomDoc(host.uid)).battleId, 10000);
  const bb3 = b3 && await battle(b3);
  ok(bb3 && bb3.format === '2v2' && bb3.teamOf[G[0].uid] === 't0' && bb3.teamOf[G[2].uid] === 't1' && bb3.participants.length === 4, 'Battle sheet starts the 2v2 with the chosen teams');
  await until(() => V.page.evaluate(() => !document.querySelector('[data-countdown]')), 10000);
  const teamCols = () => V.page.evaluate(() => [...document.querySelectorAll('.stage .tile-live.sb-in')].map(t => [t.dataset.team, Math.round(t.getBoundingClientRect().left)]));
  const sideBySide = c => c.length === 4 && c.filter(x => x[0] === 't0').every(x => c.filter(d => d[0] === 't1').every(d => x[1] < d[1]));
  const cols = (await until(async () => { const c = await teamCols(); return sideBySide(c) && c; }, 5000, 200)) || await teamCols();
  ok(sideBySide(cols), `teams side by side: Team Blue on the left, Team Violet on the right (${JSON.stringify(cols)})`);
  await V.page.screenshot({ path: `${OUT}/44-battle-2v2.png` });
  await host.page.click('[data-stage-battle-end]'); await host.page.click('[data-confirm]');
  await until(async () => !(await roomDoc(host.uid)).battleId, 10000);

  /* ── 6. 2v2, 3v3, free-for-all to the end ── */
  const play = async (label, format, teamOf, taps, expectWinner, autoClose = false, gift = null) => {
    const id = await start(format, teamOf);
    await liveNow(id);
    for (const [uid, n] of taps) for (let i = 0; i < n; i++) { await V.page.click(`[data-stage-flame="${uid}"]`); await wait(50); }
    const want = taps.reduce((m, [uid, n]) => ({ ...m, [teamOf[uid]]: (m[teamOf[uid]] || 0) + n }), {});
    const wantPts = Object.fromEntries(taps);
    const counted = b => Object.entries(want).every(([t, n]) => b.scores[t] === n) && Object.keys(b.scores).every(t => b.scores[t] === (want[t] || 0))
      && Object.keys(teamOf).every(u => (b.points?.[u] || 0) === (wantPts[u] || 0));
    ok(await until(async () => counted(await battle(id)), 10000), `${label}: each person's taps counted, teammates' taps added up per ${format === 'ffa' ? 'person' : 'team'} (${JSON.stringify(want)})`);
    const shown = await until(() => V.page.evaluate(w => Object.entries(w).every(([t, n]) => document.querySelector(`[data-team-score="${t}"]`)?.textContent.trim().endsWith(String(n))), want), 8000);
    ok(!!shown, `${label}: the live tap totals are on screen`);
    if (gift) {
      // A gift to someone on the trailing side: paid, but not a single point.
      const [to, giftId, coins] = gift, before = (await H.adminGet(`wallets/${V.uid}`)).shadowCoins;
      await V.page.click(`[data-stage-gift="${to}"]`);
      await V.page.waitForSelector('.gift-item'); await V.page.click(`[data-gift="${giftId}"]`); await V.page.click('[data-send-gift]');
      ok(await until(async () => (await H.adminGet(`wallets/${V.uid}`)).shadowCoins === before - coins), `${label}: a ${coins}-coin gift to the trailing ${format === 'ffa' ? 'person' : 'team'} is paid`);
      await V.page.keyboard.press('Escape');
      await wait(2500);
      const g = await battle(id);
      ok(counted(g), `${label}: …and changes no points or team score (${JSON.stringify(g.scores)})`);
    }
    L = await layout(V.page);
    ok(!L.problems.length, `${label}: everyone fully visible during the battle (${L.problems.join('; ') || 'ok'})`);
    await V.page.screenshot({ path: `${OUT}/45-battle-${format}.png` });
    const e = await until(async () => { const b = await battle(id); return b.status === 'ended' && b; }, 45000, 1000);
    ok(e && e.winner === expectWinner, `${label}: finished, winner ${expectWinner} (${e?.winner})`);
    ok(await until(() => V.page.evaluate(w => document.querySelector('[data-stage-results]')?.dataset.winner === w, expectWinner), 8000), `${label}: results show the winner`);
    await V.page.screenshot({ path: `${OUT}/46-battle-${format}-results.png` });
    if (autoClose) {
      // the results wait for the host's choice; nothing closes on its own, nobody is moved
      await wait(25000);
      ok((await roomDoc(host.uid)).battleId === id && await host.page.$('[data-hang-out]') && (await playing(V.page)).length === 6, `${label}: results wait for the host (25 s later still up, all 6 on camera)`);
      await host.page.click('[data-hang-out]');
      await until(async () => !(await roomDoc(host.uid)).battleId, 10000);
    } else {
      await host.page.click('[data-close-battle]');
      await until(async () => !(await roomDoc(host.uid)).battleId, 10000);
    }
    ok(await until(async () => await modeOf(V.page) === 'cohost' && await noBattleUi(V.page), 8000), `${label}: finished battle → back to co-hosting, no battle left on screen`);
    return id;
  };
  await play('2v2', '2v2', { [host.uid]: 't0', [G[1].uid]: 't0', [G[0].uid]: 't1', [G[2].uid]: 't1' }, [[G[0].uid, 3], [G[2].uid, 4], [host.uid, 2]], 't1', false, [host.uid, 'stay_legendary', 300]);
  await allConnected('after the 2v2');
  await play('3v3', '3v3', { [host.uid]: 't0', [G[0].uid]: 't0', [G[1].uid]: 't0', [G[2].uid]: 't1', [G[3].uid]: 't1', [G[4].uid]: 't1' }, [[G[1].uid, 6], [G[0].uid, 1], [G[4].uid, 2], [G[2].uid, 3]], 't0', false, [G[3].uid, 'blue_flame', 50]);
  await allConnected('after the 3v3');
  const ffaTeams = Object.fromEntries([host, ...G].map((x, i) => [x.uid, `t${i}`]));
  await play('six-person free-for-all', 'ffa', ffaTeams, [[G[3].uid, 7], [G[1].uid, 3], [host.uid, 1]], 't4', true);
  const sessions3 = await allConnected('after the free-for-all');
  ok(sessions3.every((s, i) => s === sessions0[i]), 'five battles later, every phone still has its original connection');

  /* ── 7. Rules ── */
  const b7 = await start('1v1', { [G[0].uid]: 't0', [G[1].uid]: 't1' }, 60);
  await until(async () => Date.now() > (await battle(b7)).startsAt + 300, 10000);
  const tryAs = (page, fn, arg) => page.evaluate(async ({ fn, arg }) => {
    const { db } = await import('/legends/js/core/firebase.js'); const F = await import('/legends/js/core/fb.js');
    try { await (new Function('F', 'db', 'arg', `return (${fn})(F, db, arg)`))(F, db, arg); return 'WROTE'; } catch (e) { return e.code || e.message; }
  }, { fn: fn.toString(), arg });
  const r7 = {
    viewerStarts: await tryAs(V.page, async (F, db, a) => F.addDoc(F.collection(db, 'battles'), { kind: 'stage', room: a.h, a: a.h, participants: [a.h, a.g], format: '1v1', teamOf: { [a.h]: 't0', [a.g]: 't1' }, teams: 2, names: {}, avatars: {}, status: 'active', durationSec: 30, startsAt: Date.now() + 5000, endsAt: Date.now() + 35000, round: 1, points: { [a.h]: 0, [a.g]: 0 }, scores: { t0: 0, t1: 0 }, winner: null }), { h: host.uid, g: G[0].uid }),
    hostAddsOutsider: await tryAs(host.page, async (F, db, a) => F.addDoc(F.collection(db, 'battles'), { kind: 'stage', room: a.h, a: a.h, participants: [a.h, a.v], format: '1v1', teamOf: { [a.h]: 't0', [a.v]: 't1' }, teams: 2, names: {}, avatars: {}, status: 'active', durationSec: 30, startsAt: Date.now() + 5000, endsAt: Date.now() + 35000, round: 1, points: { [a.h]: 0, [a.v]: 0 }, scores: { t0: 0, t1: 0 }, winner: null }), { h: host.uid, v: V.uid }),
    guestCancels: await tryAs(G[0].page, (F, db, a) => F.updateDoc(F.doc(db, 'battles', a.id), { status: 'cancelled', endedAt: F.serverTimestamp() }), { id: b7 }),
    hostFinalisesEarly: await tryAs(host.page, (F, db, a) => F.updateDoc(F.doc(db, 'battles', a.id), { status: 'ended', winner: 'draw', endedAt: F.serverTimestamp() }), { id: b7 }),
    tapTooMany: await tryAs(V.page, (F, db, a) => F.updateDoc(F.doc(db, 'battles', a.id), { [`points.${a.u}`]: F.increment(26), 'scores.t0': F.increment(26), tap: a.u }), { id: b7, u: G[0].uid }),
    tapWrongTeam: await tryAs(V.page, (F, db, a) => F.updateDoc(F.doc(db, 'battles', a.id), { [`points.${a.u}`]: F.increment(3), 'scores.t1': F.increment(3), tap: a.u }), { id: b7, u: G[0].uid }),
    tapNotBattling: await tryAs(V.page, (F, db, a) => F.updateDoc(F.doc(db, 'battles', a.id), { [`points.${a.u}`]: F.increment(3), 'scores.t0': F.increment(3), tap: a.u }), { id: b7, u: host.uid }),
    tapTwoPeople: await tryAs(V.page, (F, db, a) => F.updateDoc(F.doc(db, 'battles', a.id), { [`points.${a.u}`]: F.increment(1), [`points.${a.w}`]: F.increment(1), 'scores.t0': F.increment(1), tap: a.u }), { id: b7, u: G[0].uid, w: G[1].uid }),
    tapOk: await tryAs(V.page, (F, db, a) => F.updateDoc(F.doc(db, 'battles', a.id), { [`points.${a.u}`]: F.increment(3), 'scores.t0': F.increment(3), tap: a.u }), { id: b7, u: G[0].uid }),
  };
  ok(r7.viewerStarts === 'permission-denied', `a viewer can't start a battle on someone's stage (${r7.viewerStarts})`);
  ok(r7.hostAddsOutsider === 'permission-denied', `the host can't put someone who isn't on stage in a battle (${r7.hostAddsOutsider})`);
  ok(r7.guestCancels === 'permission-denied', `a guest can't end the host's battle (${r7.guestCancels})`);
  ok(r7.hostFinalisesEarly === 'permission-denied', `no one can finish a battle before its time (${r7.hostFinalisesEarly})`);
  ok(r7.tapTooMany === 'permission-denied' && r7.tapWrongTeam === 'permission-denied' && r7.tapNotBattling === 'permission-denied' && r7.tapTwoPeople === 'permission-denied',
    `forged points refused (${r7.tapTooMany}, ${r7.tapWrongTeam}, ${r7.tapNotBattling}, ${r7.tapTwoPeople})`);
  ok(r7.tapOk === 'WROTE', `a normal flame tap is accepted (${r7.tapOk})`);
  // A burst of 30 taps at once through the app: more than one write may carry (25), the rest goes in the next one.
  await liveNow(b7);
  const before7 = await battle(b7);
  await V.page.evaluate(u => { const b = document.querySelector(`[data-stage-flame="${u}"]`); for (let i = 0; i < 30; i++) b.click(); }, G[0].uid);
  ok(await until(async () => { const b = await battle(b7); return b.points[G[0].uid] === before7.points[G[0].uid] + 30 && b.scores.t0 === before7.scores.t0 + 30; }, 10000),
    `a burst of 30 taps counts 30 for the person and their team, none dropped (${JSON.stringify((await battle(b7)).scores)}, was ${JSON.stringify(before7.scores)})`);
  // a guest who isn't battling can't be sent a battle gift
  const giftRes = await V.page.evaluate(async ({ to, h, id }) => { const G = await import('/legends/js/services/gifts.js'); try { await G.sendGift('blue_flame', to, { type: 'battle', id: h, battleId: id }); return 'SENT'; } catch (e) { return e.code || e.message; } }, { to: G[4].uid, h: host.uid, id: b7 });
  ok(giftRes !== 'SENT', `battle gift to someone not battling is refused (${giftRes})`);
  await host.page.click('[data-stage-battle-end]'); await host.page.click('[data-confirm]');
  await until(async () => !(await roomDoc(host.uid)).battleId, 10000);

  /* ── 8. Remove one guest, another leaves ── */
  // The guest removed below is battling the host: the battle can't go on with one side, so it
  // ends (no winner) and everyone left keeps co-hosting.
  const b8 = await start('1v1', { [host.uid]: 't0', [G[4].uid]: 't1' }, 60);
  await liveNow(b8);
  await host.page.click('[data-invite]');
  await host.page.locator(`[data-guest-remove="${G[4].uid}"]`).click({ timeout: 10000 });
  await host.page.keyboard.press('Escape');
  ok(await until(async () => !(await roomDoc(host.uid)).seats[G[4].uid]), 'host removes one guest');
  ok(await until(async () => (await battle(b8)).status === 'cancelled' && !(await roomDoc(host.uid)).battleId, 10000), 'removing the only person on the other side ends that battle (no winner)');
  ok(await until(async () => await modeOf(V.page) === 'cohost' && await noBattleUi(V.page), 8000) && (await roomDoc(host.uid)).status === 'live', 'the live goes on as co-hosting with the other 4 guests');
  ok(await until(async () => (await playing(V.page)).length === 5, 20000), 'viewers now see 5 cameras');
  await wait(1500);
  const sessions4 = await allConnected('after removing a guest');
  ok([0, 1, 2, 3, 4].every(i => sessions4[i] === sessions0[i]), 'the remaining people kept their connections');
  ok(await until(() => G[4].page.evaluate(() => !document.querySelector('[data-leave-stage]') && !!document.querySelector('[data-request-seat]')), 10000), 'the removed guest is back to watching, still in the live');
  await G[3].page.click('[data-leave-stage]');
  ok(await until(async () => !(await roomDoc(host.uid)).seats[G[3].uid]), 'a guest leaves the stage on their own');
  ok(await until(async () => (await playing(V.page)).length === 4, 20000) && (await roomDoc(host.uid)).status === 'live', 'the broadcast goes on with 4 on stage');
  // When someone leaves, the stage re-makes its tiles, places them on the next frame and they
  // glide into place (0.25 s): read the grid once two reads 300 ms apart agree.
  const gridNow = () => V.page.evaluate(() => { const r = [...document.querySelectorAll('.stage .tile-live')].map(t => t.getBoundingClientRect()); return { xs: new Set(r.map(x => Math.round(x.left))).size, ys: new Set(r.map(x => Math.round(x.top))).size, minW: Math.round(Math.min(...r.map(x => x.width))), at: r.map(x => [Math.round(x.left), Math.round(x.top), Math.round(x.width), Math.round(x.height)]).join(' ') }; });
  const grid4 = (await until(async () => { const a = await gridNow(); await wait(300); const b = await gridNow(); return a.at === b.at && b.minW > 0 && b; }, 6000, 100)) || await gridNow();
  L = await layout(V.page);
  ok(L.n === 4 && !L.problems.length && /\bn4\b/.test(L.cls) && grid4.xs === 2 && grid4.ys === 2, `grid reorganised to 4 as 2×2 (${L.n} tiles, ${grid4.xs}×${grid4.ys}, ${L.cls}, ${L.problems.join('; ') || 'ok'})`);
  // bring them back for the layout tests
  for (const g of [G[3], G[4]]) {
    await host.page.evaluate(async ({ h, g }) => { const L = await import('/legends/js/services/live.js'); const { db } = await import('/legends/js/core/firebase.js'); const { doc, getDoc } = await import('/legends/js/core/fb.js'); const r = await getDoc(doc(db, 'liveRooms', h)); await L.inviteToSeat(h, { uid: g.uid, name: g.name }, L.normalizeRoom(r.id, r.data())); }, { h: host.uid, g: { uid: g.uid, name: g.name } });
    const a = await until(() => g.page.$('[data-accept]'), 10000); if (a) await a.click();
  }
  ok(await until(async () => (await playing(V.page)).length === 6, 60000), 'two guests rejoin: 6 on stage again');

  /* ── 9. Phone / tablet / desktop ── */
  const sizes = [['phone', 400, 760], ['small phone', 360, 640], ['phone landscape', 760, 400], ['tablet', 768, 1024], ['tablet landscape', 1024, 768], ['desktop', 1280, 800], ['wide desktop', 1600, 900]];
  for (const [label, w, h] of sizes) {
    await V.page.setViewportSize({ width: w, height: h }); await wait(700);
    L = await layout(V.page);
    ok(L.n === 6 && !L.problems.length, `${label} ${w}×${h}: all 6 cameras fully visible (${L.problems.join('; ') || 'ok'}, smallest ${L.minW}px)`);
    await V.page.screenshot({ path: `${OUT}/47-layout-${label.replace(/ /g, '-')}.png` });
  }
  const b9 = await start('3v3', { [host.uid]: 't0', [G[0].uid]: 't0', [G[1].uid]: 't0', [G[2].uid]: 't1', [G[3].uid]: 't1', [G[4].uid]: 't1' }, 60);
  await until(() => V.page.evaluate(() => !document.querySelector('[data-countdown]') && !!document.querySelector('.sb-hud')), 12000);
  for (const [label, w, h] of [['phone', 400, 760], ['tablet', 768, 1024], ['desktop', 1280, 800]]) {
    await V.page.setViewportSize({ width: w, height: h }); await wait(700);
    L = await layout(V.page);
    ok(L.n === 6 && !L.problems.length, `3v3 on ${label}: everyone visible (${L.problems.join('; ') || 'ok'})`);
    await V.page.screenshot({ path: `${OUT}/48-battle-3v3-${label}.png` });
  }
  await V.page.setViewportSize(vp);
  await host.page.click('[data-stage-battle-end]'); await host.page.click('[data-confirm]');
  await until(async () => !(await roomDoc(host.uid)).battleId, 10000);

  /* ── 10. History ── */
  const hist = await G[1].page.evaluate(async uid => (await import('/legends/js/services/battles.js')).battleHistory(uid).then(r => r.record), G[1].uid);
  ok(hist && hist.wins + hist.losses + hist.draws === 3, `battle history counts stage battles (${JSON.stringify(hist)})`);

  /* ── 11. Guests leave → back to a normal live ── */
  for (const g of G) await g.page.click('[data-leave-stage]').catch(() => {});
  ok(await until(async () => !Object.keys((await roomDoc(host.uid)).seats).length, 15000), 'every guest leaves the stage');
  ok(await until(async () => await modeOf(V.page) === 'solo' && await modeOf(host.page) === 'solo', 8000) && (await roomDoc(host.uid)).status === 'live', 'NORMAL LIVE again: the host carries on alone, the live never stopped');
  ok(await until(async () => (await playing(V.page)).length === 1, 20000), 'viewers see just the host');

  // end the live
  await host.page.click('[data-end-live]'); await host.page.click('[data-confirm]');
  ok(await until(async () => (await roomDoc(host.uid)).status === 'ended'), 'host ends the live');

  const errs = U.flatMap(u => u.page.errors).filter(e => !/favicon|Failed to load resource|WebSocket|websocket|ICE|could not|NotAllowedError|permission-denied|PERMISSION_DENIED|Missing or insufficient/i.test(e));
  ok(errs.length === 0, `no page errors (${errs.length})`);
  if (errs.length) console.log([...new Set(errs)].slice(0, 12).join('\n---\n'));
  await browser.close();
  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

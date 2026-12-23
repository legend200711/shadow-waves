/**
 * e2e-guest-battles.cjs — HOST VS GUESTS battles (services/guest-battle.js, ui/guest-lobby.js,
 * ui/stage-battle-ui.js), against the emulators + local Worker: 7 phones (a host, 5 guests and a
 * viewer) on real phone-to-phone video, every camera a head-and-shoulders figure (stage-check.cjs).
 *
 *   B1. the host only hosts, 2 guests (spec tests 1, 5): invitations from the Battle sheet
 *       (1 minute); a guest declines, stays on stage and connected, and is replaced; taps score;
 *       a gift shows on its recipient's chip and box but scores nothing; the host sees the whole
 *       competition from the bench; the winner; records for the two guests, none for the host
 *   B2. Battle again (tests 7, 8): the same guests invited again; the winner wins again: streak 2
 *   B3. the host only hosts, 5 guests (tests 2, 8, 9): a guest removed and invited again before
 *       the start; the host's docked summary; every layout the host can pick with 5 competitors
 *       (boxes in view, heads and shoulders visible); the ranking; the winner of B1 and B2 loses:
 *       streak 0, best 2 kept; still nothing for the host
 *   B4. New battle → invitations → cancelled: no battle, nobody leaves the stage
 *   B5. the host battles too, 2 guests (test 3): 3 competitors, the Large host layout, the
 *       host's own record counts
 *   B6. Battle again, ended early by the host: no winner, no records, the live carries on
 *   B7. the host battles too, 5 guests (tests 4, 6): 6 competitors; a guest's network drops and
 *       comes back (still battling); a guest leaves the stage (out: no result); a guest's phone
 *       closes and the host takes them out (no result); a draw for the top two
 *   then: the Legend Files (Host vs Guests records; no Host vs Host record written or changed:
 *   test 10, with e2e-host-battle*.cjs and e2e-battle-records.cjs), and the live never ended or
 *   restarted while the guests stayed connected to it.
 *
 *   node legends/tests/e2e-guest-battles.cjs   (emulators + static server + worker-dev running)
 */
const H = require('./harness.cjs');
const { feed, launchWith, upright, frames, lookAt, edgesOk } = require('./stage-check.cjs');
const path = require('path');
const OUT = path.join(__dirname, 'output');
require('fs').mkdirSync(OUT, { recursive: true });
let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); c ? passes++ : fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 10000, step = 300) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(step); } return null; }
const sameSet = (a, b) => Array.isArray(a) && a.length === b.length && b.every(x => a.includes(x));

const roomDoc = uid => H.adminGet(`liveRooms/${uid}`);
const battleDoc = id => H.adminGet(`battles/${id}`);
const rec = uid => H.adminGet(`battleStats/${uid}/modes/guests`);
const short = r => r && { w: r.wins, l: r.losses, d: r.draws, t: r.total, s: r.streak, b: r.best };
/** Playing videos on stage boxes (by seat uid). */
const playing = page => page.evaluate(() => [...document.querySelectorAll('.stage .tile-live')].filter(t => { const v = t.querySelector('video'); return v && v.readyState >= 2 && v.videoWidth > 0; }).map(t => t.dataset.seat));
/** A phone's live connection: still on, still sending (on stage), connections up. */
const conn = page => page.evaluate(() => { const s = (window.__legendsStages || []).filter(x => x.active && /^[A-Za-z0-9]+$/.test(x.host)); const m = s[s.length - 1]; return m ? { active: m.active, publishing: m.publishing, session: m.session, up: [...m.conns.values()].filter(c => c.pc.connectionState === 'connected').length } : null; });
/** The live score bar: each competitor's place, taps and gifts. */
const board = page => page.$$eval('[data-guest-board] [data-competitor]', els => els.map(e => ({ uid: e.dataset.competitor, place: +e.dataset.place, taps: +e.querySelector('[data-taps]').dataset.taps, gifts: +e.querySelector('[data-gifts]').dataset.gifts })));
/** The results: each competitor's result, taps, gifts and record line. */
const results = page => page.$$eval('[data-guest-final] [data-competitor]', els => els.map(e => { const r = e.querySelector('[data-record-line]'); return { uid: e.dataset.competitor, result: e.dataset.result, taps: e.querySelector('[data-final-taps]')?.dataset.finalTaps, gifts: e.querySelector('[data-final-gifts]')?.dataset.finalGifts, wins: r?.dataset.wins, losses: r?.dataset.losses, draws: r?.dataset.draws, streak: r?.dataset.streak, best: r?.dataset.best, text: r?.textContent || '' }; }));

(async () => {
  await H.resetEmulators();
  const br = await launchWith(feed('cohost-phone-cam', 360, 640));
  const vp = { width: 400, height: 760 };
  const names = [['Host Nova', 'hostnova'], ['Gia One', 'giaone'], ['Gus Two', 'gustwo'], ['Gwen Three', 'gwenthree'], ['Gil Four', 'gilfour'], ['Gemma Five', 'gemmafive'], ['Val Viewer', 'valviewer']];
  const U = [];
  for (const [n, u] of names) {
    const x = await H.newUser(br, { name: u, viewport: vp });
    await x.ctx.addInitScript(upright);
    x.uncaught = []; x.page.on('pageerror', e => x.uncaught.push(e.message));
    await H.register(x.page, { name: n, username: u, email: `${u}@test.dev` });
    x.uid = await H.uidOf(x.page); x.name = n; U.push(x);
  }
  const [host, G1, G2, G3, G4, G5, V] = U, G = [G1, G2, G3, G4, G5];
  ok(U.every(u => u.uid), 'registered a host, 5 guests and a viewer');

  /* ── The live, five guests on stage ── */
  await H.go(host.page, '/go-live');
  await host.page.fill('#liveTitle', 'Guest battles');
  await host.page.click('[data-start-live]');
  await host.page.waitForFunction(uid => location.hash === `#/live/${uid}`, host.uid, { timeout: 20000 });
  ok(await until(async () => (await roomDoc(host.uid))?.status === 'live'), 'the host is live');
  const live0 = await roomDoc(host.uid);
  for (const x of [...G, V]) await H.go(x.page, `/live/${host.uid}`);
  await wait(1500);
  await host.page.click('[data-invite]');
  for (const g of G) {
    await host.page.locator(`[data-invite-user="${g.uid}"]:not([disabled])`).click({ timeout: 10000 });
    await host.page.locator(`[data-invite-user="${g.uid}"]`).filter({ hasText: 'Invited' }).waitFor({ timeout: 10000 }).catch(() => {});
  }
  for (const g of G) { const a = await until(() => g.page.$('[data-accept]'), 10000); if (a) await a.click(); }
  await host.page.keyboard.press('Escape');
  ok(await until(async () => Object.keys((await roomDoc(host.uid)).seats || {}).length === 5, 20000), 'five guests on stage');
  ok(await until(async () => (await playing(V.page)).length === 6, 90000), `the viewer sees all 6 cameras (${(await playing(V.page)).length})`);
  ok(await until(async () => (await playing(host.page)).length === 6, 60000), 'the host sees all 6 cameras');
  await H.adminSet(`wallets/${V.uid}`, { uid: V.uid, shadowCoins: 5000 });
  const hvh0 = await Promise.all([host, ...G].map(x => H.adminGet(`battleStats/${x.uid}`)));

  /* ── Helpers: the host's Battle sheet, answers, taps, layouts ── */
  const sheet = {
    async open() { await host.page.click('[data-battle-btn]'); await host.page.waitForSelector('[data-guest-setup]', { timeout: 8000 }); await wait(400); },
    async close() { await host.page.keyboard.press('Escape'); await until(async () => !(await host.page.$('.scrim')), 4000, 100); },
    async setup({ guests, plays, sec = 60 }) {
      await host.page.waitForSelector('[data-guest-setup][data-mode="setup"] [data-send-invites]', { timeout: 8000 });
      await host.page.click(`[data-host-plays="${plays}"]`);
      await host.page.click(`[data-guest-length="${sec}"]`);
      for (const g of G) {
        const on = await host.page.$eval(`[data-guest-pick="${g.uid}"]`, b => b.getAttribute('aria-pressed') === 'true');
        if (on !== guests.includes(g)) await host.page.click(`[data-guest-pick="${g.uid}"]`);
      }
    },
    /* Sends the invitations: the sheet closes and their summary is docked on the stage; then
       Manage opens them in full again, where the steps below carry on. */
    async send(label) {
      const before = (await roomDoc(host.uid)).battleLobby || null;
      await host.page.click('[data-send-invites]');
      const id = await until(async () => { const r = await roomDoc(host.uid); return r.battleLobby && r.battleLobby !== before && r.battleLobby; }, 8000);
      const closed = await until(async () => !(await host.page.$('.scrim')), 6000, 100);
      const docked = id && await until(() => host.page.$(`[data-guest-dock]:not([hidden]) [data-guest-lobby="${id}"] [data-lobby-manage]`), 8000);
      ok(!!id && !!closed && !!docked, `${label}: sent, the window closes by itself and the invitations are docked on the stage`);
      if (docked) { await docked.click(); await host.page.waitForSelector('[data-guest-setup][data-mode="lobby"]', { timeout: 8000 }); await wait(300); }
      return id;
    },
  };
  const answer = async (x, yes) => {
    const sel = yes ? '[data-accept-guest-battle]' : '[data-decline-guest-battle]';
    await x.page.waitForSelector(sel, { timeout: 10000 });
    await x.page.click(sel);
  };
  const started = before => until(async () => { const r = await roomDoc(host.uid); return r.battleId && r.battleId !== before && r.battleId; }, 8000);
  // Taps during the 3-2-1 countdown don't count: wait until the battle runs on the viewer's screen.
  const liveNow = async id => { const b = await battleDoc(id); await until(() => Date.now() > b.startsAt + 500, 15000, 100); await until(() => V.page.$('[data-stage-flame]'), 8000); return b; };
  const tap = async (x, n) => { for (let i = 0; i < n; i++) { await V.page.click(`[data-stage-flame="${x.uid}"]`); await wait(110); } };
  const pointsAre = (id, want) => until(async () => { const d = await battleDoc(id); return want.every(([x, n]) => (d.points?.[x.uid] || 0) === n) && d; }, 10000);
  const ended = id => until(async () => { const d = await battleDoc(id); return d.status === 'ended' && d; }, 100000, 1000);
  const recIs = async (x, want, label) => {
    const r = await until(async () => { const d = await rec(x.uid); return d && Object.entries(want).every(([k, v]) => d[k] === v) && d; }, 10000);
    ok(!!r, `${label}: ${x.name}'s Host vs Guests record ${JSON.stringify(want)} (${JSON.stringify(short(r || await rec(x.uid)))})`);
  };
  const openTray = async () => { if (await host.page.$eval('[data-layout-tray]', t => t.hidden)) await host.page.click('[data-layout-btn]'); await host.page.waitForSelector('[data-guest-layout-pick]', { timeout: 5000 }); };
  /** Every camera box in view and uncovered (stage-check.cjs), none under the docked cards, heads and shoulders visible. */
  const look = async (x, label, n) => {
    await until(() => x.page.evaluate(() => !document.querySelector('.stage .score-pop, .stage .gift-pop')), 4000, 100);
    const f = await frames(x.page);
    const probs = [...f.problems, ...edgesOk(f)];
    const docked = await x.page.evaluate(() => { const d = document.querySelector('[data-guest-dock]:not([hidden])'); if (!d || !d.childElementCount) return true; const r = d.getBoundingClientRect(); return [...document.querySelectorAll('.stage .tile-live')].every(t => t.getBoundingClientRect().bottom <= r.top + 1); });
    if (!docked) probs.push('a box under the docked card');
    const seen = await lookAt(x.page, f, `${OUT}/gb-${label.replace(/[^\w]+/g, '-').toLowerCase()}.png`);
    ok(f.n === n && !probs.length && !seen.length, `${label}: ${f.n} cameras in view, nothing over them, heads and shoulders visible (${[...probs, ...seen].join('; ') || 'ok'}; smallest box ${Math.round(Math.min(...f.tiles.map(t => t.r.width)))}×${Math.round(Math.min(...f.tiles.map(t => t.r.height)))})`);
    return f;
  };
  const stillLive = async label => {
    const r = await roomDoc(host.uid), seats = Object.keys(r.seats || {});
    const onStage = [host, ...G].filter(x => !x.closed && (x === host || seats.includes(x.uid)));
    const states = await Promise.all(onStage.map(x => conn(x.page)));
    const vids = (await playing(V.page)).length;
    ok(r.status === 'live' && JSON.stringify(r.startedAt) === JSON.stringify(live0.startedAt) && states.every(s => s && s.active && s.publishing) && vids >= onStage.length,
      `${label}: the live goes on (the same broadcast), all ${onStage.length} on stage still connected and seen by the viewer (${vids} videos)`);
  };

  /* ── B1. The host only hosts, 2 guests; one declines and is replaced ── */
  await sheet.open();
  ok(await host.page.$('[data-host-plays="false"][aria-pressed="true"]'), 'B1: with five guests on stage the host only hosts by default ("Only host")');
  ok((await host.page.$$('[data-guest-pick]')).length === 5 && (await host.page.$$('[data-guest-length]')).length === 3, 'B1: the setup lists the 5 guests on stage and 3 lengths (1, 3, 5 minutes)');
  await sheet.setup({ guests: [G1, G2], plays: false, sec: 60 });
  await host.page.screenshot({ path: `${OUT}/gb-b1-setup.png` });
  const lobby1 = await sheet.send('B1');
  let L1 = await battleDoc(lobby1);
  ok(L1?.status === 'invited' && sameSet(L1.invited, [G1.uid, G2.uid]) && L1.hostPlays === false && L1.durationSec === 60 && L1.mode === 'guests', 'B1: invitations sent to Gia and Gus (1 minute, the host only hosts)');
  ok(await until(() => G1.page.$('[data-guest-invite] [data-accept-guest-battle]'), 10000) && await until(() => G2.page.$('[data-guest-invite] [data-decline-guest-battle]'), 10000), 'B1: each invited guest gets the invitation with Accept and Decline');
  ok(!(await G3.page.$('[data-guest-invite]')) && !(await V.page.$('[data-guest-invite]')), 'B1: guests not invited and viewers see no invitation');
  const details = await G1.page.$eval('[data-invite-details]', e => e.textContent);
  ok(/1 min/.test(details) && details.includes('Gus Two') && !details.includes('Host Nova (host)'), `B1: the invitation says the length and who else is invited ("${details}")`);
  await G1.page.screenshot({ path: `${OUT}/gb-b1-invitation.png` });
  await answer(G1, true); await answer(G2, false);
  ok(await until(() => host.page.$(`[data-invitee="${G1.uid}"] [data-invite-status="accepted"]`), 8000) && await until(() => host.page.$(`[data-invitee="${G2.uid}"] [data-invite-status="declined"]`), 8000), 'B1: the host sees each answer: Accepted, Declined');
  ok(await host.page.$eval('[data-start-guest-battle]', b => b.disabled), 'B1: one guest in and the host only hosts: Start waits (a battle needs two)');
  ok((await roomDoc(host.uid)).seats[G2.uid] && (await conn(G2.page))?.publishing, 'B1: the guest who declined stays on stage, connected and on camera');
  ok(await until(() => G2.page.$('[data-guest-dock]:not([hidden]) [data-my-answer="declined"]'), 8000), 'B1: the guest who declined sees a short docked note (with Join)');
  await host.page.screenshot({ path: `${OUT}/gb-b1-declined.png` });
  ok(await host.page.$(`[data-replace="${G2.uid}:${G3.uid}"]`), 'B1: a guest who declined can be replaced by anyone else on stage');
  await host.page.click(`[data-replace="${G2.uid}:${G3.uid}"]`);
  L1 = await until(async () => { const d = await battleDoc(lobby1); return sameSet(d.invited, [G1.uid, G3.uid]) && d; }, 8000);
  ok(!!L1 && !L1.declined.includes(G2.uid) && L1.accepted.includes(G1.uid), 'B1: replaced: Gwen is invited in Gus\'s place, Gia stays accepted');
  ok(await until(async () => !(await G2.page.$('[data-guest-invite]')), 8000), 'B1: Gus\'s invitation is gone (he stays on stage)');
  await answer(G3, true);
  ok(await until(() => host.page.$eval('[data-start-guest-battle]', b => !b.disabled), 8000), 'B1: two guests accepted: Start');
  ok(sameSet((await host.page.$eval('[data-competitors]', e => e.dataset.competitors)).split(','), [G1.uid, G3.uid]), 'B1: the battle will be Gia vs Gwen (the host only hosts)');
  await host.page.click('[data-start-guest-battle]');
  const b1 = await started(null);
  ok(b1 === lobby1, 'B1: the host starts the battle');
  ok(await until(async () => !(await host.page.$('.scrim')), 5000), 'B1: the sheet closes as it starts');
  let B = await battleDoc(b1);
  ok(B.status === 'active' && sameSet(B.participants, [G1.uid, G3.uid]) && B.endsAt - B.startsAt === 60000, 'B1: two competitors, the host not among them, 1 minute');
  ok((await roomDoc(host.uid)).battleLobby === null, 'B1: the invitations are closed on the live');
  await liveNow(b1);
  ok(await host.page.$(`.stage .tile-live.sb-bench[data-seat="${host.uid}"]`) && !(await host.page.$(`.stage [data-seat="${host.uid}"] .sb-pts`)), 'B1: the host is on the bench (small box), with no score');
  ok(await V.page.$(`.stage .tile-live.sb-bench[data-seat="${G2.uid}"]`) && await V.page.$(`.stage .tile-live.sb-in[data-seat="${G1.uid}"]`), 'B1: guests not battling sit on the bench too; the competitors have the big boxes');
  await tap(G1, 5); await tap(G3, 2);
  await V.page.click(`[data-stage-gift="${G3.uid}"]`);
  await V.page.waitForSelector('.gift-item'); await V.page.click('[data-gift="blue_flame"]'); await V.page.click('[data-send-gift]');
  ok(await until(() => host.page.$(`.stage [data-gift-pop="${G3.uid}"]`), 8000), 'B1: the gift pops on Gwen\'s box (the host\'s screen)');
  B = await pointsAre(b1, [[G1, 5], [G3, 2]]);
  ok(!!B, 'B1: taps score 1 point each; the gift adds nothing (Gia 5, Gwen 2)');
  for (const [x, label] of [[V, 'viewer'], [host, 'host']]) {
    const s = await until(async () => { const c = await board(x.page); const a = c.find(t => t.uid === G1.uid), b = c.find(t => t.uid === G3.uid); return c.length === 2 && a?.place === 1 && a.taps === 5 && b?.place === 2 && b.taps === 2 && b.gifts === 1 && a.gifts === 0 && c; }, 8000);
    ok(!!s, `B1: ${label}'s score bar: each competitor's place, photo, name, taps and gifts (${JSON.stringify(s || await board(x.page))})`);
  }
  ok(await host.page.$$eval('[data-guest-board] [data-competitor]', els => els.every(e => e.querySelector('.av') && e.querySelector('.gb-name')?.textContent.trim())), 'B1: every chip has the photo and the name');
  await look(V, 'B1 viewer, 2 battling', 6);
  await look(host, 'B1 host, 2 battling', 6);
  await host.page.screenshot({ path: `${OUT}/gb-b1-live-host.png` });
  const E1 = await ended(b1);
  ok(E1 && E1.winner === B.teamOf[G1.uid], `B1: time up: Gia wins with the most taps (${E1?.winner})`);
  ok(await until(() => V.page.$('[data-guest-results][data-winner]'), 8000) && (await V.page.$eval('[data-winner-names]', e => e.textContent)).includes('Gia One'), 'B1: the winner is announced');
  await recIs(G1, { wins: 1, losses: 0, draws: 0, total: 1, streak: 1, best: 1, lastBattle: b1 }, 'B1');
  await recIs(G3, { wins: 0, losses: 1, total: 1, streak: 0, best: 0, lastBattle: b1 }, 'B1');
  ok(!(await rec(host.uid)) && !(await rec(G2.uid)), 'B1: no record for the host (only hosted) or for the guest who declined');
  let R = await until(async () => { const r = await results(V.page); return r.length === 2 && r.every(x => x.wins !== undefined) && r; }, 10000);
  const r1 = R?.find(x => x.uid === G1.uid), r3 = R?.find(x => x.uid === G3.uid);
  ok(r1?.result === 'win' && r1.taps === '5' && r1.gifts === '0' && r1.wins === '1' && r1.streak === '1' && r3?.result === 'loss' && r3.gifts === '1' && r3.losses === '1',
    `B1: the results: place, taps, gifts, result and each one's updated record (${JSON.stringify(R)})`);
  ok(await V.page.$('[data-host-spectated]'), 'B1: the results say the host hosted: no result for the host');
  await V.page.screenshot({ path: `${OUT}/gb-b1-results-viewer.png` });
  await stillLive('B1');

  /* ── B2. Battle again: the same guests ── */
  await host.page.click('[data-guest-results] [data-rematch]');
  const lobby2 = await until(async () => { const r = await roomDoc(host.uid); return !r.battleId && r.battleLobby && r.battleLobby !== lobby1 && r.battleLobby; }, 8000);
  const L2 = lobby2 && await battleDoc(lobby2);
  ok(L2 && sameSet(L2.invited, [G1.uid, G3.uid]) && L2.round === 2 && L2.prev === b1 && L2.durationSec === 60 && L2.hostPlays === false, 'B2: Battle again invites the same guests again (round 2, the same length, the host still only hosts)');
  await answer(G1, true); await answer(G3, true);
  ok(await until(() => host.page.$('[data-guest-dock]:not([hidden]) [data-lobby-counts="2,0,0"]'), 8000), 'B2: the host\'s docked summary: 2 accepted');
  await host.page.click('[data-lobby-start]:not([disabled])');
  const b2 = await started(b1);
  ok(b2 === lobby2, 'B2: started from the docked summary');
  await liveNow(b2);
  await tap(G1, 4); await tap(G3, 1);
  ok(!!(await pointsAre(b2, [[G1, 4], [G3, 1]])), 'B2: taps counted (Gia 4, Gwen 1)');
  const E2 = await ended(b2);
  ok(E2?.winner === E2?.teamOf?.[G1.uid], 'B2: Gia wins again');
  await recIs(G1, { wins: 2, losses: 0, total: 2, streak: 2, best: 2, lastBattle: b2 }, 'B2: win streak 2');
  await recIs(G3, { wins: 0, losses: 2, total: 2, streak: 0, lastBattle: b2 }, 'B2');
  R = await until(async () => { const r = await results(V.page); const a = r.find(x => x.uid === G1.uid); return a?.streak === '2' && r; }, 10000);
  const t2 = R?.find(x => x.uid === G1.uid)?.text || '';
  ok(/2 win streak/.test(t2) && /best ever/.test(t2), `B2: the results show Gia's streak of 2, her best ever ("${t2}")`);

  /* ── B3. The host only hosts, 5 guests ── */
  await host.page.click('[data-guest-results] [data-new-battle]');
  ok(await until(async () => !(await roomDoc(host.uid)).battleId, 8000) && await until(() => host.page.$('[data-guest-setup][data-mode="setup"]'), 8000), 'B3: New battle closes the results and opens the setup');
  await sheet.setup({ guests: G, plays: false, sec: 60 });
  const lobby3 = await sheet.send('B3');
  ok(sameSet((await battleDoc(lobby3)).invited, G.map(g => g.uid)), 'B3: all five guests invited (the most there can be)');
  await host.page.click(`[data-uninvite="${G5.uid}"]`);
  ok(await until(async () => !(await battleDoc(lobby3)).invited.includes(G5.uid), 8000) && await until(async () => !(await G5.page.$('[data-guest-invite]')), 8000), 'B3: before the start the host removes a guest: their invitation is gone');
  await host.page.click(`[data-invite-guest="${G5.uid}"]`);
  ok(await until(async () => (await battleDoc(lobby3)).invited.includes(G5.uid), 8000) && await until(() => G5.page.$('[data-accept-guest-battle]'), 8000), 'B3: ... and invites them again');
  for (const g of G) await answer(g, true);
  await sheet.close();
  ok(await until(() => host.page.$('[data-guest-dock]:not([hidden]) [data-lobby-counts="5,0,0"]'), 8000), 'B3: the host\'s docked summary: 5 accepted, 0 waiting');
  await look(host, 'B3 host, invitations docked', 6);
  await host.page.screenshot({ path: `${OUT}/gb-b3-docked-host.png` });
  await host.page.click('[data-lobby-start]:not([disabled])');
  const b3 = await started(b2);
  B = await battleDoc(b3);
  ok(B.participants.length === 5 && sameSet(B.participants, G.map(g => g.uid)), 'B3: five competitors, the host not among them');
  await liveNow(b3);
  await tap(G2, 6); await tap(G3, 3); await tap(G4, 3); await tap(G1, 1);
  ok(!!(await pointsAre(b3, [[G2, 6], [G3, 3], [G4, 3], [G1, 1], [G5, 0]])), 'B3: taps counted');
  const places = await until(async () => { const c = await board(V.page); const p = Object.fromEntries(c.map(t => [t.uid, t.place])); return p[G2.uid] === 1 && p[G3.uid] === 2 && p[G4.uid] === 2 && p[G1.uid] === 4 && p[G5.uid] === 5 && p; }, 8000);
  ok(!!places, 'B3: the ranking: Gus 1st, Gwen and Gil share 2nd, Gia 4th, Gemma 5th');
  await openTray();
  const keys = await host.page.$$eval('[data-guest-layout-pick]', els => els.map(e => e.dataset.guestLayoutPick));
  // (the earlier six, plus the arena and Featured: the other new ones are for 2, 3 or 4 competitors, e2e-guest-layouts.cjs)
  ok(keys.length === 8 && !keys.includes('host') && keys.includes('arena') && keys.includes('featured'), `B3: 8 layouts to pick from while the host only hosts, with five competitors (${keys})`);
  for (const k of keys) {
    if (!(await host.page.$(`[data-guest-layout-pick="${k}"][aria-pressed="true"]`))) await host.page.click(`[data-guest-layout-pick="${k}"]`);
    ok(await until(() => V.page.evaluate(k => document.querySelector('.stage')?.dataset.guestLayout === k, k), 8000), `B3: layout "${k}" applied for everyone`);
    // (the arena and Featured show the competitors only: the host runs the battle without a box)
    const f = await look(V, `B3 viewer, 5 battling, layout ${k}`, ['arena', 'featured'].includes(k) ? 5 : 6);
    if (k === 'leader') {
      const big = f.tiles.filter(t => !t.bench).sort((a, b) => b.r.width * b.r.height - a.r.width * a.r.height)[0];
      ok(big?.uid === G2.uid, `B3: Leader big: the leader (Gus) has the biggest box (${big?.id})`);
    }
  }
  await host.page.click('[data-guest-layout-pick="auto"]');
  const E3 = await ended(b3);
  ok(E3?.winner === B.teamOf[G2.uid], 'B3: Gus wins');
  await recIs(G1, { wins: 2, losses: 1, total: 3, streak: 0, best: 2, lastBattle: b3 }, 'B3: streak back to 0, best 2 kept');
  await recIs(G2, { wins: 1, losses: 0, total: 1, streak: 1, best: 1, lastBattle: b3 }, 'B3');
  await recIs(G3, { losses: 3, total: 3, lastBattle: b3 }, 'B3');
  await recIs(G4, { losses: 1, total: 1, lastBattle: b3 }, 'B3');
  await recIs(G5, { losses: 1, total: 1, lastBattle: b3 }, 'B3');
  ok(!(await rec(host.uid)), 'B3: still no record for the host, who only hosted three battles');
  R = await until(async () => { const r = await results(V.page); return r.length === 5 && r.every(x => x.wins !== undefined) && r; }, 10000);
  const t3 = R?.find(x => x.uid === G1.uid)?.text || '';
  ok(R && /best 2/.test(t3) && R.find(x => x.uid === G1.uid).streak === '0', `B3: Gia's line keeps her best streak (2) though the streak is back to 0 ("${t3}")`);
  await V.page.screenshot({ path: `${OUT}/gb-b3-results-viewer.png` });
  await stillLive('B3');

  /* ── B4. Invitations cancelled ── */
  await host.page.click('[data-guest-results] [data-new-battle]');
  await host.page.waitForSelector('[data-guest-setup][data-mode="setup"]', { timeout: 8000 });
  await sheet.setup({ guests: [G1, G2], plays: false, sec: 60 });
  const lobby4 = await sheet.send('B4');
  ok(await until(() => G1.page.$('[data-accept-guest-battle]'), 8000), 'B4: invitations out');
  await host.page.click('[data-cancel-invites]');
  await host.page.click('[data-confirm]');
  ok(await until(async () => (await battleDoc(lobby4)).status === 'cancelled' && !(await roomDoc(host.uid)).battleLobby, 8000), 'B4: Cancel invitations withdraws them');
  ok(await until(async () => !(await G1.page.$('[data-guest-invite]')) && !(await G2.page.$('[data-guest-invite]')), 8000), 'B4: the guests\' invitation cards go away');
  ok(Object.keys((await roomDoc(host.uid)).seats).length === 5 && !(await roomDoc(host.uid)).battleId, 'B4: nobody leaves the stage and no battle starts');
  ok(await until(() => host.page.$('[data-guest-setup][data-mode="setup"]'), 8000), 'B4: the setup is back for new invitations');

  /* ── B5. The host battles too, 2 guests ── */
  await sheet.setup({ guests: [G4, G5], plays: true, sec: 60 });
  const lobby5 = await sheet.send('B5');
  ok((await battleDoc(lobby5)).hostPlays === true, 'B5: invitations with the host battling too ("Battle too")');
  ok((await G4.page.$eval('[data-invite-details]', e => e.textContent)).includes('Host Nova (host)'), 'B5: the invitation says the host battles too');
  await answer(G4, true); await answer(G5, true);
  ok(await until(async () => sameSet((await host.page.$eval('[data-competitors]', e => e.dataset.competitors)).split(','), [host.uid, G4.uid, G5.uid]), 8000), 'B5: the battle will be the host, Gil and Gemma');
  await host.page.click('[data-start-guest-battle]:not([disabled])');
  const b5 = await started(b3);
  B = await battleDoc(b5);
  ok(b5 === lobby5 && sameSet(B.participants, [host.uid, G4.uid, G5.uid]) && B.hostPlays === true, 'B5: three competitors: the host and two guests');
  await liveNow(b5);
  ok(!(await host.page.$(`[data-stage-flame="${host.uid}"]`)) && await host.page.$(`.stage .tile-live.sb-in[data-seat="${host.uid}"]`), 'B5: the host battles in a big box (no flame button for their own box)');
  await openTray();
  const keys5 = await host.page.$$eval('[data-guest-layout-pick]', els => els.map(e => e.dataset.guestLayoutPick));
  ok(keys5.length === 8 && keys5.includes('host') && keys5.includes('featured') && !['middle', 'above', 'trio'].some(k => keys5.includes(k)), `B5: 8 layouts while the host battles, Large host among them, none with the host's own box apart (${keys5})`);
  await host.page.click('[data-guest-layout-pick="host"]');
  ok(await until(() => V.page.evaluate(() => document.querySelector('.stage')?.dataset.guestLayout === 'host'), 8000), 'B5: Large host applied for everyone');
  const f5 = await look(V, 'B5 viewer, host and 2 guests, Large host', 6);
  const big5 = f5.tiles.filter(t => !t.bench).sort((a, b) => b.r.width * b.r.height - a.r.width * a.r.height)[0];
  ok(big5?.uid === host.uid, `B5: the host has the biggest box (${big5?.id})`);
  await host.page.click('[data-guest-layout-pick="auto"]');
  await look(V, 'B5 viewer, host and 2 guests, Auto', 6);
  await tap(host, 5); await tap(G4, 2); await tap(G5, 1);
  ok(!!(await pointsAre(b5, [[host, 5], [G4, 2], [G5, 1]])), 'B5: taps counted (host 5, Gil 2, Gemma 1)');
  const E5 = await ended(b5);
  ok(E5?.winner === B.teamOf[host.uid], 'B5: the host wins');
  await recIs(host, { wins: 1, losses: 0, draws: 0, total: 1, streak: 1, best: 1, lastBattle: b5 }, 'B5: the battling host\'s own record counts');
  await recIs(G4, { losses: 2, total: 2, lastBattle: b5 }, 'B5');
  await recIs(G5, { losses: 2, total: 2, lastBattle: b5 }, 'B5');
  ok(await until(async () => (await results(V.page)).some(x => x.uid === host.uid && x.result === 'win'), 8000) && !(await V.page.$('[data-host-spectated]')), 'B5: the host is in the results (WIN), with no "hosted" note');

  /* ── B6. Battle again, ended early ── */
  await host.page.click('[data-guest-results] [data-rematch]');
  const lobby6 = await until(async () => { const r = await roomDoc(host.uid); return !r.battleId && r.battleLobby && r.battleLobby !== lobby5 && r.battleLobby; }, 8000);
  ok(lobby6 && sameSet((await battleDoc(lobby6)).invited, [G4.uid, G5.uid]) && (await battleDoc(lobby6)).hostPlays === true, 'B6: Battle again: the same two guests, the host battling again');
  await answer(G4, true); await answer(G5, true);
  await host.page.click('[data-lobby-start]:not([disabled])');
  const b6 = await started(b5);
  await liveNow(b6);
  await tap(G4, 2);
  await host.page.click('[data-stage-battle-end]');
  await host.page.click('[data-confirm]');
  ok(await until(async () => (await battleDoc(b6)).status === 'cancelled' && !(await roomDoc(host.uid)).battleId, 8000), 'B6: the host ends it early: it stops without a winner');
  ok(await until(async () => !(await V.page.$('[data-guest-board]')), 8000), 'B6: the battle screen goes away');
  await recIs(host, { wins: 1, total: 1, lastBattle: b5 }, 'B6: unchanged');
  await recIs(G4, { losses: 2, total: 2, lastBattle: b5 }, 'B6: unchanged');
  await stillLive('B6');

  /* ── B7. The host battles too, 5 guests: six competitors ── */
  await sheet.open();
  await sheet.setup({ guests: G, plays: true, sec: 60 });
  await sheet.send('B7');
  for (const g of G) await answer(g, true);
  ok(await until(async () => (await host.page.$eval('[data-competitors]', e => e.dataset.competitors)).split(',').length === 6, 8000), 'B7: six will battle: the host and five guests (the most there can be)');
  await host.page.click('[data-start-guest-battle]:not([disabled])');
  const b7 = await started(b6);
  B = await battleDoc(b7);
  ok(B.participants.length === 6 && sameSet(B.participants, [host.uid, ...G.map(g => g.uid)]), 'B7: six competitors');
  await liveNow(b7);
  await look(V, 'B7 viewer, 6 battling', 6);
  await look(host, 'B7 host, 6 battling', 6);
  await V.page.screenshot({ path: `${OUT}/gb-b7-live-viewer.png` });
  await tap(host, 4); await tap(G1, 4); await tap(G2, 2); await tap(G3, 1); await tap(G4, 1); await tap(G5, 1);
  ok(!!(await pointsAre(b7, [[host, 4], [G1, 4], [G2, 2], [G3, 1], [G4, 1], [G5, 1]])), 'B7: taps counted');
  // A guest's network drops for a while, then comes back.
  await G5.ctx.setOffline(true);
  await wait(8000);
  let d7 = await battleDoc(b7);
  ok(d7.status === 'active' && !(d7.removed || []).includes(G5.uid) && (await roomDoc(host.uid)).seats[G5.uid], 'B7: while Gemma\'s network is down, the battle carries on and she is still in it (and on stage)');
  await G5.ctx.setOffline(false);
  ok(await until(async () => (await conn(G5.page))?.publishing && (await playing(V.page)).includes(G5.uid), 45000), 'B7: her network is back: she is on camera again, still battling');
  // A guest leaves the stage: out of the battle, no result.
  await G3.page.click('[data-leave-stage]');
  ok(await until(async () => !(await roomDoc(host.uid)).seats[G3.uid], 8000), 'B7: Gwen leaves the stage');
  ok(await until(async () => ((await battleDoc(b7)).removed || []).includes(G3.uid), 10000), 'B7: the host\'s app takes her out of the battle');
  ok(await until(async () => !(await board(V.page)).some(c => c.uid === G3.uid), 8000), 'B7: she is off the score bar');
  // A guest's phone closes: still on stage (no one is removed for their connection); the host takes him out.
  await G4.page.close(); G4.closed = true;
  await wait(2000);
  d7 = await battleDoc(b7);
  ok((await roomDoc(host.uid)).seats[G4.uid] && !(d7.removed || []).includes(G4.uid), 'B7: Gil\'s phone closed: nothing takes him off the stage or out of the battle on its own');
  await host.page.click(`[data-manage="${G4.uid}"]`);
  await host.page.click('.action-item:has-text("Take out of the battle")');
  await host.page.click('[data-confirm]');
  ok(await until(async () => ((await battleDoc(b7)).removed || []).includes(G4.uid), 8000), 'B7: the host takes Gil out of the battle');
  ok(await until(() => V.page.$(`.stage .tile-live.sb-bench[data-seat="${G4.uid}"][data-out]`), 8000) && (await roomDoc(host.uid)).seats[G4.uid], 'B7: his box moves to the bench, marked out; he stays on stage');
  const E7 = await ended(b7);
  ok(E7?.winner === 'draw', `B7: a draw: the host and Gia both have 4 taps (${E7?.winner})`);
  await recIs(host, { wins: 1, losses: 0, draws: 1, total: 2, streak: 1, best: 1, lastBattle: b7 }, 'B7: a draw keeps the streak');
  await recIs(G1, { wins: 2, losses: 1, draws: 1, total: 4, streak: 0, best: 2, lastBattle: b7 }, 'B7');
  await recIs(G2, { wins: 1, losses: 1, total: 2, streak: 0, best: 1, lastBattle: b7 }, 'B7: below the top it is a loss');
  await recIs(G5, { losses: 3, total: 3, lastBattle: b7 }, 'B7');
  await recIs(G3, { losses: 3, total: 3, lastBattle: b3 }, 'B7: left the stage: no result');
  await recIs(G4, { losses: 2, total: 2, lastBattle: b5 }, 'B7: taken out: no result');
  R = await until(async () => { const r = await results(V.page); return r.length === 6 && r.filter(x => x.result !== 'out').every(x => x.wins !== undefined) && r; }, 10000);
  const res = Object.fromEntries((R || []).map(x => [x.uid, x.result]));
  ok(res[host.uid] === 'draw' && res[G1.uid] === 'draw' && res[G2.uid] === 'loss' && res[G5.uid] === 'loss' && res[G3.uid] === 'out' && res[G4.uid] === 'out', `B7: the results: DRAW for the top two, LOSS below, OUT for the two taken out (${JSON.stringify(res)})`);
  await V.page.screenshot({ path: `${OUT}/gb-b7-results-viewer.png` });
  await stillLive('B7');
  const hvh1 = await Promise.all([host, ...G].map(x => H.adminGet(`battleStats/${x.uid}`)));
  ok(JSON.stringify(hvh1) === JSON.stringify(hvh0), 'Host vs Host records untouched by Host vs Guests battles');

  /* ── Legend Files ── */
  const gstats = async uid => {
    await H.go(V.page, `/legend/${uid}`); await V.page.click('[data-tab="battles"]', { timeout: 15000 });
    await V.page.waitForSelector('[data-battle-stats]', { timeout: 15000 });
    return V.page.evaluate(() => ({ g: Object.fromEntries([...document.querySelectorAll('[data-guest-stats] [data-gstat]')].map(e => [e.dataset.gstat, e.querySelector('b').textContent])),
      hvh: document.querySelector('[data-battle-stats] [data-stat="total"] b')?.textContent, rows: [...document.querySelectorAll('[data-battle]')].map(e => `${e.dataset.result}:${e.querySelector('.name')?.textContent.split(' · ')[0]}`) }));
  };
  let S = await gstats(G1.uid);
  ok(S.g.total === '4' && S.g.wins === '2' && S.g.losses === '1' && S.g.draws === '1' && S.g.winPct === '50%' && S.g.bestStreak === '2' && S.g.currentStreak === '0', `Gia's Legend File: Host vs Guests 4 battles, 2–1–1, best streak 2, now 0 (${JSON.stringify(S.g)})`);
  ok(S.rows.filter(r => /Host vs Guests/.test(r)).length === 4, `... her 4 battles listed (${S.rows.join(', ')})`);
  S = await gstats(host.uid);
  ok(S.g.total === '2' && S.g.wins === '1' && S.g.draws === '1' && S.g.losses === '0' && S.g.bestStreak === '1' && S.g.currentStreak === '1' && S.hvh === '0', `the host's Legend File: only the 2 battles they battled in, Host vs Host still 0 (${JSON.stringify(S.g)}, Host vs Host ${S.hvh})`);
  S = await gstats(G3.uid);
  ok(S.g.total === '3' && S.rows.includes('OUT:Host vs Guests'), `Gwen's Legend File: 3 counted; the battle she left listed as OUT (${JSON.stringify(S.g)}; ${S.rows.join(', ')})`);
  await V.page.screenshot({ path: `${OUT}/gb-legend-file.png`, fullPage: false });

  ok((await roomDoc(host.uid)).status === 'live', 'the live is still on after seven battles');
  const crashes = U.filter(x => !x.closed).flatMap(x => x.uncaught.map(e => `${x.name}: ${e}`));
  ok(!crashes.length, `no page errors (${crashes.slice(0, 5).join(' | ') || 'none'})`);
  console.log(`\n${passes} passed, ${fails} failed`);
  await br.close();
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

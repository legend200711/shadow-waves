/**
 * e2e-host-battle.cjs — HOST VS HOST battles between two independent livestreams, with two
 * separate host accounts (and a viewer on each live), against the emulators + local Worker.
 *
 *   1  both hosts go live, each in their own live
 *   2  host 1 invites host 2 (1 minute); host 2 declines; host 1 invites again (no duplicate invite)
 *   3  host 2 accepts: the lives link (co-hosting) and the battle shows on both lives
 *   4  preparation: both hosts, the length, the same countdown everywhere (host 2's phone clock
 *      is 25 s fast: the server clock keeps everyone together)
 *   5  a 1-minute battle: taps score on both lives, the leader shows, the timers agree; host 2
 *      reloads the page mid-battle and the live, the link and the battle carry on
 *   6  results: scoring stops, final scores, winner, both hosts get Battle again / Keep hanging
 *      out / End co-hosting, viewers wait; both lives still live
 *   7  Battle again (1 min): host 2 accepts on the results; round 2 starts with scores and timer
 *      reset, the earlier round kept, and NO new connection anywhere (same peer connections)
 *   8  host 1's internet drops for 15 s mid-round: live, link and battle recover
 *   9  both hosts press Battle again at the same moment: exactly one round 3
 *  10  series score and consecutive wins; wins and losses saved (Legend File stats, after a reload)
 *  11  Keep hanging out (host 1): battle off, still co-hosting; End co-hosting (host 2): both lives
 *      unlinked and still live, their viewers still watching
 *  12  a host leaves unexpectedly: mid-battle (3 min) host 2's app closes and they don't come back;
 *      their live waits 45 s for them, then host 1's phone cancels the battle (no result), host 1
 *      and their viewer are told, host 1's live carries on, host 2's viewer sees that live end
 *
 *   node legends/tests/e2e-host-battle.cjs   (emulators + static server + worker-dev running)
 *   QUICK=1 uses 30-second rounds started through the same service the Battle sheet uses.
 */
const H = require('./harness.cjs');
const path = require('path');
const OUT = path.join(__dirname, 'output');
require('fs').mkdirSync(OUT, { recursive: true });
let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); c ? passes++ : fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 10000, step = 300) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(step); } return null; }
const QUICK = !!process.env.QUICK;
const LEN = QUICK ? 30 : 60;
const R2LEN = 60; // round 2 holds the 15 s network drop
const SKEW = 25000; // host 2's phone clock is this far ahead
const SDK = 'https://www.gstatic.com/firebasejs/12.18.0/firebase-database.js';

const roomDoc = uid => H.adminGet(`liveRooms/${uid}`);
const battleDoc = id => H.adminGet(`battles/${id}`);
const allBattles = () => H.adminList('battles');
/** Seats playing video on this page's stage (data-seat of each box with a live picture). */
const playing = page => page.evaluate(() => [...document.querySelectorAll('.stage .tile-live')].filter(t => { const v = t.querySelector(':scope > video:not(.tl-blur)'); return v && v.readyState >= 2 && v.videoWidth > 0; }).map(t => t.dataset.seat));
const timerSecs = page => page.evaluate(() => { const t = document.querySelector('[data-battle-timer]')?.textContent || ''; const m = /^(\d+):(\d\d)$/.exec(t.trim()); return m ? +m[1] * 60 + +m[2] : t.trim(); });
const barText = page => page.evaluate(() => [document.querySelector('.battle-bar .bb-a')?.textContent, document.querySelector('.battle-bar .bb-b')?.textContent].join('–'));
const pcCount = page => page.evaluate(() => window.__pcCount || 0);
const rtdb = (page, on) => page.evaluate(async ([sdk, on]) => { const D = await import(sdk); const { rtdb } = await import('/legends/js/core/firebase.js'); on ? D.goOnline(rtdb) : D.goOffline(rtdb); }, [SDK, on]);
/** Taps on a side's Flame button on this page (A/B as the battle stores them). */
async function tap(page, side, n) { for (let i = 0; i < n; i++) { await page.click(`[data-battle-flame="${side}"]`, { timeout: 3000 }); await wait(40); } }
/** Every page's timer at the same moment: the spread between them (s). */
async function timerSpread(pages) {
  const t = await Promise.all(pages.map(timerSecs));
  if (t.some(x => typeof x !== 'number')) return { spread: Infinity, t };
  return { spread: Math.max(...t) - Math.min(...t), t };
}

// Counts the peer connections each page creates: a rematch must not create any.
const COUNT_PCS = () => {
  const O = window.RTCPeerConnection; if (!O || O.__counted) return;
  const W = function (...a) { window.__pcCount = (window.__pcCount || 0) + 1; return new O(...a); };
  W.prototype = O.prototype; W.__counted = true; Object.setPrototypeOf(W, O);
  window.RTCPeerConnection = W;
};
// Host 2's phone clock runs 25 s fast (Date.now and new Date()).
const SKEW_CLOCK = skew => {
  const D = Date, now = D.now.bind(D);
  class S extends D { constructor(...a) { if (a.length) super(...a); else super(now() + skew); } static now() { return now() + skew; } }
  window.Date = S;
};

(async () => {
  await H.resetEmulators();
  const browser = await H.launch();
  const vp = { width: 400, height: 780 };
  const mk = async (n, u, { skew = 0 } = {}) => {
    const x = await H.newUser(browser, { name: u, viewport: vp });
    await x.ctx.addInitScript(COUNT_PCS);
    if (skew) await x.ctx.addInitScript(SKEW_CLOCK, skew);
    await H.register(x.page, { name: n, username: u, email: `${u}@test.dev` });
    x.uid = await H.uidOf(x.page); x.name = n; return x;
  };
  const H1 = await mk('Nova Host', 'novahost'), H2 = await mk('Rex Live', 'rexlive', { skew: SKEW });
  const V1 = await mk('Vee Viewer', 'veeviewer'), V2 = await mk('Wade Viewer', 'wadeviewer');
  const all = [H1, H2, V1, V2], hosts = [H1, H2];
  const goLive = async (x, t) => { await H.go(x.page, '/go-live'); await x.page.fill('#liveTitle', t); await x.page.click('[data-start-live]'); await x.page.waitForFunction(u => location.hash === `#/live/${u}`, x.uid, { timeout: 20000 }); };

  /* ── 1. Two independent lives ── */
  await goLive(H1, 'Nova arena'); await goLive(H2, 'Rex den');
  await H.go(V1.page, `/live/${H1.uid}`); await H.go(V2.page, `/live/${H2.uid}`);
  ok(await until(async () => (await roomDoc(H1.uid))?.status === 'live' && (await roomDoc(H2.uid))?.status === 'live'), '1. both hosts are live, each in their own live');
  ok(await until(async () => (await playing(V1.page)).includes(H1.uid) && (await playing(V2.page)).includes(H2.uid), 40000), '1. each live\'s viewer sees their own host');
  const skewSeen = await H2.page.evaluate(async () => { const c = await import('/legends/js/core/clock.js'); for (let i = 0; i < 40 && !c.clockKnown(); i++) await new Promise(r => setTimeout(r, 250)); return { known: c.clockKnown(), offset: c.clockOffset() }; });
  ok(skewSeen.known && Math.abs(skewSeen.offset + SKEW) < 3000, `host 2's phone clock is 25 s fast and the server clock knows it (offset ${skewSeen.offset} ms)`);

  /* ── 2. Invite (1 minute), decline, invite again, no duplicate ── */
  const openSheet = async page => { await page.click('[data-battle-btn]'); await page.waitForSelector(`[data-challenge-btn]`, { timeout: 15000 }); };
  let firstId = null;
  if (QUICK) {
    firstId = await H1.page.evaluate(async ([h2, len]) => { const B = await import('/legends/js/services/battles.js'); return (await B.invite({ hostId: h2, hostName: 'Rex Live' }, len)).id; }, [H2.uid, LEN]);
  } else {
    await openSheet(H1.page);
    await H1.page.click('[data-duel-length="60"]');
    await H1.page.click(`[data-challenge-btn="${H2.uid}"]`);
    firstId = (await until(async () => (await allBattles()).find(b => b.a === H1.uid && b.status === 'invited')?.id, 10000));
    await H1.page.keyboard.press('Escape').catch(() => {});
  }
  const inv1 = firstId && await battleDoc(firstId);
  ok(inv1 && inv1.status === 'invited' && inv1.durationSec === LEN && inv1.round === 1 && inv1.series === firstId, `2. host 1 invites host 2 to a ${LEN / 60} minute battle (${inv1?.status}, ${inv1?.durationSec} s, round ${inv1?.round})`);
  const banner = await until(() => H2.page.$(`[data-battle-invite="${firstId}"]`), 10000);
  const bannerText = banner ? await banner.innerText() : '';
  ok(/challenges you/.test(bannerText) && /\d+ min battle/.test(bannerText), `2. host 2 sees the invite with its length ("${bannerText.replace(/\s+/g, ' ').slice(0, 80)}")`);
  await H2.page.click(`[data-battle-invite="${firstId}"] .btn:not(.btn-primary)`); // Decline
  ok(await until(async () => (await battleDoc(firstId)).status === 'declined', 8000), '2. host 2 declines: no battle');
  ok(!(await roomDoc(H1.uid)).battleId && !(await roomDoc(H2.uid)).battleId && (await roomDoc(H1.uid)).status === 'live' && (await roomDoc(H2.uid)).status === 'live', '2. after declining, both lives carry on with no battle');
  // Invite again; a second tap doesn't send a second invite.
  const inviteAgain = () => H1.page.evaluate(async ([h2, len]) => { const B = await import('/legends/js/services/battles.js'); return B.invite({ hostId: h2, hostName: 'Rex Live' }, len); }, [H2.uid, LEN]);
  let r1;
  if (QUICK) r1 = await inviteAgain();
  else {
    await openSheet(H1.page);
    await H1.page.click('[data-duel-length="60"]');
    await H1.page.click(`[data-challenge-btn="${H2.uid}"]`);
    await H1.page.keyboard.press('Escape').catch(() => {});
    r1 = { id: await until(async () => (await allBattles()).find(b => b.a === H1.uid && b.status === 'invited')?.id, 10000) };
  }
  const again = await inviteAgain();
  ok(again.outcome === 'already' && again.id === r1.id && (await allBattles()).filter(b => b.status === 'invited').length === 1, `2. inviting again while an invite is open sends no second invite (${again.outcome})`);

  /* ── 3. Accept: linked lives, the battle on both ── */
  const accept = await until(() => H2.page.$(`[data-accept-battle="${r1.id}"]:not([disabled])`), 10000);
  await accept?.click();
  const b1 = await until(async () => { const b = await battleDoc(r1.id); return b.status === 'active' && b; }, 10000);
  ok(!!b1 && b1.endsAt - b1.startsAt === LEN * 1000 && b1.startsAt - Date.now() > 3000, `3. host 2 accepts: the battle is active with preparation first (starts in ${b1 ? Math.round((b1.startsAt - Date.now()) / 1000) : '?'} s)`);
  ok(await until(async () => { const a = await roomDoc(H1.uid), b = await roomDoc(H2.uid); return a.battleId === r1.id && b.battleId === r1.id && a.link?.uid === H2.uid && b.link?.uid === H1.uid; }, 10000), '3. both lives show the battle and are linked to each other (co-hosting)');

  /* ── 4. Preparation ── */
  const prep = await Promise.all(all.map(x => until(() => x.page.evaluate(() => { const p = document.querySelector('[data-duel-prep]'); return p ? { len: p.querySelector('[data-prep-length]')?.dataset.prepLength, names: [...p.querySelectorAll('.dp-host b')].map(b => b.textContent), count: p.querySelector('[data-prep-count]')?.textContent } : null; }), 8000)));
  ok(prep.every(p => p && p.len === String(LEN) && p.names.length === 2), `4. preparation on all four phones: both hosts and the ${LEN} s length (${JSON.stringify(prep.map(p => p && p.names.join(' vs ')))})`);
  const counts = await Promise.all(all.map(x => x.page.evaluate(() => +document.querySelector('[data-prep-count]')?.textContent || null)));
  ok(counts.every(c => c && Math.abs(c - counts[0]) <= 1), `4. the same countdown on every phone, host 2's fast clock included (${counts.join(', ')})`);
  await H1.page.screenshot({ path: `${OUT}/hb-01-prep-host1.png` });
  ok(await until(async () => (await playing(H1.page)).includes(H2.uid) && (await playing(H2.page)).includes(H1.uid), 40000), '4. each host sees the other\'s camera on their own live');
  ok(await until(async () => (await playing(V1.page)).length >= 2 && (await playing(V2.page)).length >= 2, 40000), '4. both lives\' viewers see both hosts');

  /* ── 5. The battle ── */
  await until(async () => (await battleDoc(r1.id)).startsAt < Date.now() - 300, 20000, 300);
  await until(() => H1.page.evaluate(() => !document.querySelector('[data-duel-prep]')), 5000);
  const sp1 = await timerSpread(all.map(x => x.page));
  ok(sp1.spread <= 1, `5. the timer is the same on both hosts and both viewers (${sp1.t.join(', ')})`);
  const sideH1 = b1.a === H1.uid ? 'A' : 'B', sideH2 = sideH1 === 'A' ? 'B' : 'A';
  // Host 2 wins round 1: viewers tap.
  await tap(V1.page, sideH1, 3); await tap(V2.page, sideH2, 5);
  ok(await until(async () => { const b = await battleDoc(r1.id); return b[`score${sideH1}`] === 3 && b[`score${sideH2}`] === 5; }, 8000), '5. each tap is one point for its side, from both lives\' viewers');
  ok(await until(async () => (await barText(H1.page)) === '3–5' && (await barText(H2.page)) === '5–3' && (await barText(V1.page)) === '3–5' && (await barText(V2.page)) === '5–3', 8000), `5. both lives see the same scores, each with its own host on the left (${await barText(H1.page)} / ${await barText(H2.page)})`);
  const leadTxt = await H1.page.evaluate(() => document.querySelector('[data-leader]')?.textContent);
  ok(/Rex Live leads by 2/.test(leadTxt || ''), `5. the leader and the gap show ("${leadTxt}")`);
  // Host 2 reloads mid-battle.
  const pcBeforeReload = await pcCount(H1.page);
  await H2.page.reload();
  await H2.page.waitForSelector('.room', { timeout: 20000 });
  const awayMid = await roomDoc(H2.uid);
  ok(awayMid.status === 'live' && awayMid.battleId === r1.id && awayMid.link?.uid === H1.uid, '5. host 2 reloads: their live, the battle and the link are still on');
  ok(await until(async () => (await roomDoc(H2.uid)).awayAt === 0 && await H2.page.$('[data-battle-timer]'), 20000), '5. host 2 is back: the away mark is cleared and the battle is on their screen again');
  ok(await until(async () => (await playing(H1.page)).includes(H2.uid) && (await playing(V2.page)).includes(H2.uid), 40000), '5. host 2\'s camera is back for host 1 and for host 2\'s viewer');
  ok((await roomDoc(H1.uid)).link?.uid === H2.uid && (await roomDoc(H2.uid)).link?.uid === H1.uid, '5. still linked after the reload');
  const sp2 = await timerSpread(all.map(x => x.page));
  ok(sp2.spread <= 1, `5. after the reload the timers still agree (${sp2.t.join(', ')})`);
  ok(await until(async () => (await barText(H2.page)) === '5–3', 8000), '5. host 2 sees the same scores after the reload');
  await H1.page.screenshot({ path: `${OUT}/hb-02-battle-host1.png` });
  await V2.page.screenshot({ path: `${OUT}/hb-03-battle-viewer2.png` });

  /* ── 6. Results ── */
  const endsAt = (await battleDoc(r1.id)).endsAt;
  await until(async () => Date.now() > endsAt + 300, LEN * 1000 + 15000, 500);
  await tap(V1.page, sideH1, 2).catch(() => {}); // after the end: not counted
  const end1 = await until(async () => { const b = await battleDoc(r1.id); return b.status === 'ended' && b; }, 20000, 500);
  ok(end1 && end1.winner === H2.uid && end1[`score${sideH2}`] === 5 && end1[`score${sideH1}`] === 3, `6. scoring stops at the end; final 3–5, host 2 wins (${end1 && `${end1[`score${sideH1}`]}–${end1[`score${sideH2}`]}, winner ${end1?.winner === H2.uid ? 'host 2' : end1?.winner}`})`);
  const res = await Promise.all(all.map(x => until(() => x.page.evaluate(() => { const r = document.querySelector('[data-duel-results]'); return r ? { winner: r.dataset.winner, pills: [...r.querySelectorAll('[data-final-taps]')].map(p => p.textContent), again: !!r.querySelector('[data-rematch]'), hang: !!r.querySelector('[data-hang-out]'), end: !!r.querySelector('[data-end-cohost]'), wait: !!r.querySelector('[data-results-wait]') } : null; }), 10000)));
  ok(res.every(r => r && r.winner === H2.uid), '6. the winner is announced on all four phones');
  ok(res.every(r => r && r.pills.some(p => /: 5 taps/.test(p)) && r.pills.some(p => /: 3 taps/.test(p))), `6. final scores shown (${res[0]?.pills.join(' | ')})`);
  ok(res[0]?.again && res[0]?.hang && res[0]?.end && res[1]?.again && res[1]?.hang && res[1]?.end, '6. both hosts get Battle again / Keep hanging out / End co-hosting');
  ok(res[2]?.wait && !res[2]?.again && res[3]?.wait && !res[3]?.again, '6. viewers see the result and wait; they get no host buttons');
  ok((await roomDoc(H1.uid)).status === 'live' && (await roomDoc(H2.uid)).status === 'live' && (await roomDoc(H1.uid)).link?.uid === H2.uid, '6. the battle ended; both lives are still live and still linked');
  await H1.page.screenshot({ path: `${OUT}/hb-04-results-host1.png` });
  await V1.page.screenshot({ path: `${OUT}/hb-05-results-viewer1.png` });

  /* ── 7. Battle again without reconnecting ── */
  const pcs0 = await Promise.all(all.map(x => pcCount(x.page)));
  await H1.page.click(`[data-rematch-length="${R2LEN}"]`);
  await H1.page.click('[data-rematch]');
  const ask = await until(() => H2.page.$('[data-rematch-incoming]'), 10000);
  ok(!!ask && await H1.page.$('[data-rematch-waiting]'), '7. host 1 asks for a rematch; host 2 sees it on the results, host 1 sees "waiting"');
  await H2.page.click('[data-rematch-accept]');
  const r2 = await until(async () => { const a = await roomDoc(H1.uid), b = await roomDoc(H2.uid); return a.battleId && a.battleId !== r1.id && a.battleId === b.battleId && a.battleId; }, 15000);
  const b2 = r2 && await battleDoc(r2);
  ok(b2 && b2.round === 2 && b2.series === r1.id && b2.prev === r1.id && b2.scoreA === 0 && b2.scoreB === 0 && b2.durationSec === R2LEN, `7. round 2 starts: same series, scores reset (${b2?.round}, ${b2?.scoreA}–${b2?.scoreB}, ${b2?.durationSec} s)`);
  ok(await until(async () => (await timerSecs(H1.page)) === R2LEN && (await timerSecs(H2.page)) === R2LEN, 8000), `7. the timer is reset to ${R2LEN} s on both hosts during preparation`);
  ok((await battleDoc(r1.id)).status === 'ended' && (await battleDoc(r1.id)).winner === H2.uid, '7. round 1\'s result is kept');
  await until(async () => (await battleDoc(r2)).startsAt < Date.now() - 500, 20000, 300);
  const pcs1 = await Promise.all(all.map(x => pcCount(x.page)));
  ok(pcs1.every((n, i) => n === pcs0[i]), `7. no phone opened a new connection for the rematch (peer connections ${pcs0.join('/')} → ${pcs1.join('/')})`);
  ok((await playing(H1.page)).includes(H2.uid) && (await playing(V1.page)).length >= 2 && (await playing(V2.page)).length >= 2, '7. everyone still sees both hosts');

  /* ── 8. Host 1's internet drops for 15 s ── */
  const sideH1b = b2.a === H1.uid ? 'A' : 'B', sideH2b = sideH1b === 'A' ? 'B' : 'A';
  await tap(V2.page, sideH1b, 4); await tap(V1.page, sideH2b, 1);
  await H1.ctx.setOffline(true); await rtdb(H1.page, false);
  await wait(15000);
  const midDrop = await roomDoc(H1.uid);
  ok(midDrop.status === 'live' && midDrop.battleId === r2 && (await roomDoc(H2.uid)).link?.uid === H1.uid, '8. while host 1 is offline their live, the battle and host 2\'s link are kept');
  await H1.ctx.setOffline(false); await rtdb(H1.page, true);
  ok(await until(async () => (await playing(V1.page)).includes(H1.uid) && (await playing(H2.page)).includes(H1.uid), 45000), '8. back online: host 1\'s camera is back for their viewer and for host 2');
  await tap(V2.page, sideH1b, 3);
  ok(await until(async () => { const b = await battleDoc(r2); return b[`score${sideH1b}`] === 7 && b[`score${sideH2b}`] === 1; }, 10000), '8. taps keep counting after the drop');
  const sp3 = await timerSpread(all.map(x => x.page));
  ok(sp3.spread <= 1, `8. host 1's timer agrees with everyone again (${sp3.t.join(', ')})`);
  ok(await until(async () => (await barText(H1.page)) === '7–1', 10000), '8. host 1 sees the current scores again');
  const end2 = await until(async () => { const b = await battleDoc(r2); return b.status === 'ended' && b; }, R2LEN * 1000 + 20000, 1000);
  ok(end2 && end2.winner === H1.uid, '8. round 2 finishes normally: host 1 wins');

  /* ── 9. Both press Battle again at the same moment ── */
  await Promise.all(hosts.map(x => until(() => x.page.$('[data-rematch]'), 15000)));
  if (QUICK) await Promise.all(hosts.map(x => x.page.evaluate(async ([id, len]) => { const B = await import('/legends/js/services/battles.js'); const { db } = await import('/legends/js/core/firebase.js'); const { doc, getDoc } = await import('/legends/js/core/fb.js'); const s = await getDoc(doc(db, 'battles', id)); await B.rematch({ id, ...s.data() }, len).catch(e => e.message); }, [r2, LEN])));
  else {
    await Promise.all(hosts.map(x => x.page.click(`[data-rematch-length="${LEN}"]`)));
    await wait(800);
    // Both press at the same instant (a request arriving first would turn the other's button into Accept).
    await Promise.all(hosts.map(x => x.page.evaluate(() => document.querySelector('[data-rematch]')?.click())));
  }
  const r3 = await until(async () => { const a = await roomDoc(H1.uid), b = await roomDoc(H2.uid); return a.battleId && ![r1.id, r2].includes(a.battleId) && a.battleId === b.battleId && a.battleId; }, 20000);
  await wait(2500);
  const series = (await allBattles()).filter(b => b.series === r1.id);
  const live3 = series.filter(b => (b.round || 1) === 3 && ['active', 'ended'].includes(b.status));
  ok(!!r3 && live3.length === 1 && live3[0].id === r3 && !series.some(b => b.status === 'invited'), `9. both press Battle again: exactly one round 3 (${series.filter(b => b.round === 3).map(b => b.status).join(', ')})`);
  ok((await allBattles()).filter(b => b.status === 'active').length === 1, '9. never two battles running at once');
  await until(async () => (await battleDoc(r3)).startsAt < Date.now() - 500, 20000, 300);
  const b3 = await battleDoc(r3);
  const sideH1c = b3.a === H1.uid ? 'A' : 'B';
  await tap(V1.page, sideH1c, 6);
  const end3 = await until(async () => { const b = await battleDoc(r3); return b.status === 'ended' && b; }, LEN * 1000 + 25000, 1000);
  ok(end3 && end3.winner === H1.uid, '9. round 3 finishes: host 1 wins again');

  /* ── 10. Series, consecutive wins, saved statistics ── */
  // Each host's stored Host vs Host record (battleStats), and the corner counters on both hosts' phones.
  const rec1 = await H.adminGet(`battleStats/${H1.uid}`), rec2 = await H.adminGet(`battleStats/${H2.uid}`);
  ok(rec1 && rec1.total === 3 && rec1.wins === 2 && rec1.losses === 1 && rec1.streak === 2 && rec1.best === 2 && rec1.lastBattle === r3, `10. host 1's stored record: 3 battles, 2 wins, 1 loss, streak 2, best 2 (${JSON.stringify(rec1 && { ...rec1, updatedAt: undefined })})`);
  ok(rec2 && rec2.total === 3 && rec2.wins === 1 && rec2.losses === 2 && rec2.streak === 0 && rec2.best === 1, `10. host 2's stored record: 3 battles, 1 win, 2 losses, streak 0, best 1`);
  const corner = x => x.page.evaluate(uids => uids.map(u => { const r = document.querySelector(`.stage [data-duel-record="${u}"]`); return r ? `${r.querySelector('[data-record-wins]')?.dataset.recordWins}/${r.querySelector('[data-record-streak]')?.dataset.recordStreak}` : null; }), [H1.uid, H2.uid]);
  const corners = await Promise.all([H1, H2].map(x => until(async () => { const c = await corner(x); return c.join() === '2/2,1/0' && c; }, 8000)));
  ok(corners.every(Boolean), `10. both hosts' boxes show the records in the corner: host 1 2 wins / 2 streak, host 2 1 win / 0 (${JSON.stringify(await corner(H1))})`);
  const ser = await until(() => H1.page.evaluate(() => { const s = document.querySelector('[data-series]'); return s ? { score: s.dataset.series, streak: document.querySelector('[data-streak]')?.dataset.streak, rounds: document.querySelector('[data-rounds]')?.dataset.rounds } : null; }), 10000);
  ok(ser && ser.score === '2-1' && ser.streak === `${H1.uid}:2` && ser.rounds === '3', `10. host 1's results: series 2–1, 2 wins in a row, 3 rounds listed (${JSON.stringify(ser)})`);
  const ser2 = await until(() => H2.page.evaluate(() => document.querySelector('[data-series]')?.dataset.series), 10000);
  ok(ser2 === '1-2', `10. host 2 sees the same series from their side (${ser2})`);
  const statsOf = async x => {
    return until(() => x.page.evaluate(() => { const g = document.querySelector('[data-battle-stats]'); if (!g) return null; const v = k => g.querySelector(`[data-stat="${k}"] b`)?.textContent; return { total: v('total'), wins: v('wins'), losses: v('losses'), draws: v('draws'), pct: v('winPct'), longest: v('bestStreak'), current: v('currentStreak'), opp: document.querySelector('[data-opponents] .sub')?.textContent }; }), 15000);
  };
  // A viewer opens host 1's Legend File (hosts stay in their lives), Battles tab, then reloads it.
  const openStats = async (page, uid) => { await H.go(page, `/legend/${uid}`); await page.click('[data-tab="battles"]', { timeout: 15000 }); };
  await openStats(V1.page, H1.uid);
  const st1 = await statsOf(V1);
  ok(st1 && st1.total === '3' && st1.wins === '2' && st1.losses === '1' && st1.pct === '67%' && st1.longest === '2' && st1.current === '2', `10. host 1's statistics: 3 battles, 2 wins, 1 loss, 67%, best and current streak 2 (${JSON.stringify(st1)})`);
  ok(st1 && /3 battles · 2–1/.test(st1.opp || ''), `10. most battled: host 2, 3 battles 2–1 ("${st1?.opp}")`);
  await V1.page.reload(); await V1.page.click('[data-tab="battles"]', { timeout: 20000 });
  const st1b = await statsOf(V1);
  ok(st1b && st1b.total === '3' && st1b.wins === '2' && st1b.losses === '1', '10. the statistics are the same after a reload (stored)');
  await openStats(V2.page, H2.uid);
  const st2 = await statsOf(V2);
  ok(st2 && st2.total === '3' && st2.wins === '1' && st2.losses === '2' && st2.pct === '33%' && st2.longest === '1' && st2.current === '0', `10. host 2's statistics: 3 battles, 1 win, 2 losses (${JSON.stringify(st2)})`);
  await V1.page.screenshot({ path: `${OUT}/hb-06-stats.png` });
  await H.go(V1.page, `/live/${H1.uid}`); await H.go(V2.page, `/live/${H2.uid}`);

  /* ── 11. Keep hanging out, then End co-hosting ── */
  await H1.page.click('[data-hang-out]');
  ok(await until(async () => !(await roomDoc(H1.uid)).battleId, 8000) && (await roomDoc(H1.uid)).link?.uid === H2.uid, '11. host 1 keeps hanging out: the battle comes off their live, still co-hosting');
  ok(await until(async () => (await H1.page.evaluate(() => !document.querySelector('.stage.dueling, [data-duel-results]'))) && (await playing(H1.page)).includes(H2.uid), 15000), '11. host 1\'s stage is back to co-hosting with host 2 on it');
  ok(!!(await H2.page.$('[data-duel-results]')), '11. host 2\'s results stay until host 2 chooses');
  await H2.page.click('[data-end-cohost]');
  await H2.page.click('[data-confirm]');
  ok(await until(async () => { const a = await roomDoc(H1.uid), b = await roomDoc(H2.uid); return !a.link && !b.link && !b.battleId; }, 15000), '11. host 2 ends co-hosting: both lives unlink');
  const fin = [await roomDoc(H1.uid), await roomDoc(H2.uid)];
  ok(fin.every(r => r.status === 'live'), '11. both livestreams are still live after all the battles');
  ok(await until(async () => (await playing(V1.page)).includes(H1.uid) && (await playing(V2.page)).includes(H2.uid), 40000), '11. each live\'s viewer is still watching their host');
  ok(await until(async () => !(await playing(H1.page)).includes(H2.uid) && !(await playing(H2.page)).includes(H1.uid), 15000), '11. the other host is gone from each stage');
  await H1.page.screenshot({ path: `${OUT}/hb-07-after-host1.png` });

  /* ── 12. A host leaves unexpectedly mid-battle: the app closes and nobody comes back ── */
  const id12 = await H1.page.evaluate(async ([h2]) => { const B = await import('/legends/js/services/battles.js'); return (await B.invite({ hostId: h2, hostName: 'Rex Live' }, 180)).id; }, [H2.uid]);
  await until(() => H2.page.$(`[data-battle-invite="${id12}"]`), 10000);
  await H2.page.click(`[data-battle-invite="${id12}"] .btn-primary`);
  ok(await until(async () => { const b = await battleDoc(id12); return b?.status === 'active' && b.startsAt < Date.now() - 1000; }, 25000, 500) && await until(() => V1.page.$('[data-battle-flame]'), 10000), '12. a 3-minute battle is under way on both lives');
  // Toasts last 3 s: each page keeps a copy of every one shown from here on.
  await Promise.all([H1.page, V1.page].map(p => p.evaluate(() => { window.__toasts = []; new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => n.classList?.contains('toast') && window.__toasts.push(n.textContent)))).observe(document.body, { childList: true, subtree: true }); })));
  const left = Date.now();
  await H2.page.close(); // closing the app: the live is marked away (a reload would carry on), nobody comes back
  ok(await until(async () => (await roomDoc(H2.uid)).awayAt > 0, 8000) && (await roomDoc(H2.uid)).status === 'live', '12. host 2 closes the app: their live is marked away, not ended at once');
  await wait(15000);
  ok((await battleDoc(id12)).status === 'active', '12. 15 s later the battle is still on (host 2 could still be reloading)');
  const gone = await until(async () => (await battleDoc(id12)).status === 'cancelled', 60000, 500);
  const after = Math.round((Date.now() - left) / 1000), b12 = await battleDoc(id12);
  ok(gone && !b12.winner && after >= 40, `12. once host 2's live has waited 45 s, host 1's phone cancels the battle with no result (after ${after} s, winner ${b12.winner})`);
  const told = p => until(() => p.evaluate(() => window.__toasts.find(t => /live ended, so the battle was cancelled/.test(t)) || null), 8000);
  const [t1, tv1] = await Promise.all([told(H1.page), told(V1.page)]);
  ok(/Your live carries on/.test(t1 || '') && /This live carries on/.test(tv1 || ''), `12. host 1 and their viewer are told why ("${t1}" / "${tv1}")`);
  ok(await until(async () => { const r = await roomDoc(H1.uid); return r.status === 'live' && !r.battleId && !r.link; }, 15000), '12. host 1\'s live carries on: no battle and no link left on it');
  ok(await until(async () => (await playing(V1.page)).includes(H1.uid) && !(await V1.page.$('.stage.dueling, [data-duel-results]')), 20000), '12. host 1\'s viewer still watches host 1, the battle gone from the screen');
  ok(await until(() => V2.page.$('.room-ended'), 20000), '12. host 2\'s viewer sees that host 2\'s live has ended');
  await H1.page.screenshot({ path: `${OUT}/hb-08-opponent-left.png` });

  // Expected noise from the network cut: requests failing while offline, and the Realtime
  // Database's long-poll fallback, whose disconnect frame (served by the database) adds an
  // unload listener that Chrome reports.
  const errs = all.flatMap(x => x.page.errors.filter(e => !/favicon|ERR_INTERNET_DISCONNECTED|net::ERR|Failed to load resource|WebChannel|Could not reach Cloud Firestore|offline|transport errored|Permissions policy violation: unload/i.test(e)).map(e => `${x.name}: ${e}`));
  ok(!errs.length, `no page errors (${errs.slice(0, 3).join(' | ')})`);

  console.log(`\n${passes} passed, ${fails} failed`);
  await browser.close();
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

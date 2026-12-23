/**
 * e2e-host-battle-long.cjs — HOST VS HOST: a 3-minute and a 5-minute battle at the same time
 * (two separate pairs of hosts, each with a viewer), chosen in the Battle sheet, and every
 * battle layout on phone, small phone, tablet (upright and turned), laptop and desktop screens.
 *
 *  3 minutes: Cleo vs Dev. Chosen in the sheet (3 min), accepted, timers agree, taps score, ends
 *             on time (exactly 180 s), results with the three choices, both lives still live;
 *             Dev keeps hanging out, Cleo ends co-hosting.
 *  5 minutes: Anna (upright phone camera) vs Chris (laptop webcam), Anna's viewer. Chosen in the
 *             sheet (5 min). While it runs Anna picks each battle layout in the Battle layout
 *             picker; her viewer (and Anna) see it on every screen:
 *               · both hosts' boxes on screen, under nothing (header, score bar, chat, buttons)
 *               · the layout's own shape: side by side / top & bottom / the leader's box bigger
 *                 (and it follows the lead) / the corner box inside the big one, on top, off the
 *                 big one's face / two squares / 16:9 boxes
 *               · pictures never stretched: each fills its box (cut at most 40% of its height and
 *                 20% of an upright picture's width) or is shown whole over a blurred copy of itself
 *               · heads and shoulders visible in a real screenshot; whole names shown
 *             Then it ends on time (exactly 300 s) and both lives carry on.
 *
 *   node legends/tests/e2e-host-battle-long.cjs   (emulators + static server + worker-dev running)
 *   For work on the layouts only: LAYOUTS=pip-me,pip-them SKIP3=1 LEN5=120 (a shorter second battle).
 */
const H = require('./harness.cjs');
const { feed, launchWith, upright, frames, lookAt, namesOk, OUT } = require('./stage-check.cjs');
let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); c ? passes++ : fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 10000, step = 300) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(step); } return null; }
const roomDoc = uid => H.adminGet(`liveRooms/${uid}`);
const ALL_LAYOUTS = ['split', 'stack', 'leader', 'pip-me', 'pip-them', 'faceoff', 'cinema'];
const ONLY = process.env.LAYOUTS ? process.env.LAYOUTS.split(',') : ALL_LAYOUTS;
const LEN5 = Number(process.env.LEN5) || 300;
const battleDoc = id => H.adminGet(`battles/${id}`);
const playing = page => page.evaluate(() => [...document.querySelectorAll('.stage .tile-live')].filter(t => { const v = t.querySelector(':scope > video:not(.tl-blur)'); return v && v.readyState >= 2 && v.videoWidth > 0; }).map(t => t.dataset.seat));
const timerSecs = page => page.evaluate(() => { const t = document.querySelector('[data-battle-timer]')?.textContent || ''; const m = /^(\d+):(\d\d)$/.exec(t.trim()); return m ? +m[1] * 60 + +m[2] : t.trim(); });
async function tap(page, side, n) { for (let i = 0; i < n; i++) { await page.click(`[data-battle-flame="${side}"]`, { timeout: 3000 }); await wait(40); } }
const goLive = async (x, t) => { await H.go(x.page, '/go-live'); await x.page.fill('#liveTitle', t); await x.page.click('[data-start-live]'); await x.page.waitForFunction(u => location.hash === `#/live/${u}`, x.uid, { timeout: 20000 }); };
/** Challenge another live from the Battle sheet, with the length picked there. */
async function challengeFromSheet(x, opp, sec) {
  await x.page.click('[data-battle-btn]');
  await x.page.click(`[data-duel-length="${sec}"]`, { timeout: 15000 });
  await x.page.click(`[data-challenge-btn="${opp.uid}"]:not([disabled])`, { timeout: 15000 });
  await x.page.keyboard.press('Escape').catch(() => {});
}
/** Accept the invite and wait for both lives to show the battle; returns the battle. */
async function acceptAndStart(host, opp, label) {
  const id = await until(async () => (await H.adminList('battles')).find(b => b.a === host.uid && b.b === opp.uid && b.status === 'invited')?.id, 15000);
  (await until(() => opp.page.$(`[data-accept-battle="${id}"]:not([disabled])`), 15000))?.click();
  const b = await until(async () => { const d = await battleDoc(id); return d.status === 'active' && d; }, 15000);
  ok(!!b && (await until(async () => (await roomDoc(host.uid)).battleId === id && (await roomDoc(opp.uid)).battleId === id, 15000)), `${label}: accepted; the battle shows on both lives`);
  return { id, ...b };
}

/* ── The 3-minute battle ── */
async function threeMinutes(browser) {
  const L3 = '[3 min]';
  const mk = async (n, u) => { const x = await H.newUser(browser, { name: u, viewport: { width: 400, height: 780 } }); await H.register(x.page, { name: n, username: u, email: `${u}@test.dev` }); x.uid = await H.uidOf(x.page); x.name = n; return x; };
  const C = await mk('Cleo Host', 'cleohost'), D = await mk('Dev Live', 'devlive'), W = await mk('Wren Viewer', 'wrenview');
  await goLive(C, 'Cleo stage'); await goLive(D, 'Dev studio'); await H.go(W.page, `/live/${C.uid}`);
  ok(await until(async () => (await roomDoc(C.uid))?.status === 'live' && (await roomDoc(D.uid))?.status === 'live', 15000), `${L3} two hosts live on their own`);
  await challengeFromSheet(C, D, 180);
  const b = await acceptAndStart(C, D, L3);
  ok(b.durationSec === 180 && b.endsAt - b.startsAt === 180000, `${L3} the battle is 3 minutes (${b.durationSec} s)`);
  ok(await until(async () => (await timerSecs(C.page)) === 180 && (await timerSecs(D.page)) === 180 && (await timerSecs(W.page)) === 180, 10000), `${L3} the timer shows 3:00 on both hosts and the viewer before the start`);
  await until(async () => Date.now() > b.startsAt + 600, 20000, 200);
  const sideC = b.a === C.uid ? 'A' : 'B';
  await tap(W.page, sideC, 4);
  ok(await until(async () => (await battleDoc(b.id))[`score${sideC}`] === 4, 10000), `${L3} taps score`);
  // Half way, then near the end: the timers still agree.
  await until(async () => Date.now() > b.startsAt + 90000, 100000, 1000);
  const mid = await Promise.all([C, D, W].map(x => timerSecs(x.page)));
  ok(mid.every(t => typeof t === 'number' && Math.abs(t - mid[0]) <= 1 && Math.abs(t - 90) <= 3), `${L3} half way: the timers agree (${mid.join(', ')})`);
  const end = await until(async () => { const d = await battleDoc(b.id); return d.status === 'ended' && d; }, 120000, 1000);
  ok(end && end.winner === C.uid && end.endsAt - end.startsAt === 180000, `${L3} it ends on time; Cleo wins on taps`);
  const res = await Promise.all([C, D].map(x => until(() => x.page.evaluate(() => !!document.querySelector('[data-duel-results] [data-rematch]') && !!document.querySelector('[data-hang-out]') && !!document.querySelector('[data-end-cohost]')), 10000)));
  ok(res.every(Boolean), `${L3} both hosts get Battle again / Keep hanging out / End co-hosting`);
  ok((await roomDoc(C.uid)).status === 'live' && (await roomDoc(D.uid)).status === 'live', `${L3} both lives are still live`);
  await D.page.click('[data-hang-out]');
  ok(await until(async () => !(await roomDoc(D.uid)).battleId && (await roomDoc(D.uid)).link?.uid === C.uid, 10000), `${L3} Dev keeps hanging out: still co-hosting with Cleo`);
  await C.page.click('[data-end-cohost]'); await C.page.click('[data-confirm]');
  ok(await until(async () => !(await roomDoc(C.uid)).link && !(await roomDoc(D.uid)).link && !(await roomDoc(C.uid)).battleId, 15000), `${L3} Cleo ends co-hosting: both lives unlinked`);
  ok((await roomDoc(C.uid)).status === 'live' && (await roomDoc(D.uid)).status === 'live' && await until(async () => (await playing(W.page)).includes(C.uid), 20000), `${L3} both lives carry on; Cleo's viewer still watching`);
  return [C, D, W];
}

/* ── The 5-minute battle and the layouts ── */
const SCREENS = [['phone', { width: 412, height: 915 }], ['small phone', { width: 360, height: 640 }], ['tablet', { width: 800, height: 1280 }],
  ['tablet landscape', { width: 1280, height: 800 }], ['laptop', { width: 1366, height: 768 }], ['desktop', { width: 1920, height: 1080 }]];
/** The layout's own shape, for this live's host (left) and the opponent (right). lead: 0 this host, 1 the opponent. */
const hit = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
/** Each host's Host vs Host record (wins, win streak): in the top-left corner of their box, whole, clear of everything else on it. */
async function recordsOk(page, f) {
  const out = [];
  const cut = await page.evaluate(() => [...document.querySelectorAll('.stage .duel-record .dr-chip')].filter(c => c.scrollWidth > c.clientWidth + 1).map(c => c.closest('[data-duel-record]').dataset.duelRecord));
  for (const t of f.tiles.filter(x => !x.bench)) {
    const rec = t.over.find(o => o.s === 'duel-record');
    if (!rec) { out.push(`${t.id} has no record`); continue; }
    const r = rec.r;
    if (r.left < t.r.left - 0.5 || r.top < t.r.top - 0.5 || r.right > t.r.right + 0.5 || r.bottom > t.r.bottom + 0.5) out.push(`${t.id}'s record sticks out of the box`);
    if (r.left - t.r.left > 10 || r.top - t.r.top > 10) out.push(`${t.id}'s record isn't in the corner`);
    for (const o of t.over) if (o !== rec && !/pop$/.test(o.s) && hit(r, o.r)) out.push(`${t.id}'s record touches the ${o.s}`);
  }
  if (cut.length) out.push(`a record is cut short (${cut.join(', ')})`);
  return out;
}
function shapeOk(f, z, key, left, right, lead) {
  const main = f.tiles.filter(t => !t.bench);
  if (main.length !== 2) return [`${main.length} battlers on the stage`];
  const me = main.find(t => t.uid === left), opp = main.find(t => t.uid === right);
  if (!me || !opp) return ['a battler is missing'];
  const out = [], area = t => t.r.width * t.r.height;
  const eq = (a, b) => Math.abs(a.r.width - b.r.width) <= 2 && Math.abs(a.r.height - b.r.height) <= 2;
  const sideBySide = me.r.right <= opp.r.left + 1 && Math.abs(me.r.top - opp.r.top) < 2;
  const stacked = me.r.bottom <= opp.r.top + 1 && Math.abs(me.r.left - opp.r.left) < 2;
  const sz = t => `${Math.round(t.r.width)}×${Math.round(t.r.height)}`;
  switch (key) {
    case 'split': if (!eq(me, opp) || !sideBySide) out.push(`not two equal boxes side by side (${sz(me)}, ${sz(opp)})`); break;
    case 'stack': if (!eq(me, opp) || !stacked) out.push(`not two equal boxes one above the other (${sz(me)}, ${sz(opp)})`); break;
    case 'leader': {
      const big = lead === 0 ? me : opp, small = lead === 0 ? opp : me;
      if (!(me.r.right <= opp.r.left + 1)) out.push('not side by side');
      if (!(area(big) > area(small) * 1.5)) out.push(`the leader's box isn't bigger (${sz(big)} vs ${sz(small)})`);
      break;
    }
    case 'pip-me': case 'pip-them': {
      const big = key === 'pip-me' ? me : opp, small = key === 'pip-me' ? opp : me;
      const inside = small.r.left >= big.r.left - 1 && small.r.right <= big.r.right + 1 && small.r.top >= big.r.top - 1 && small.r.bottom <= big.r.bottom + 1;
      if (!inside) {
        // A screen too small for a corner box (stage-layout.js): side by side, the big one bigger, this host on the left.
        if (!(me.r.right <= opp.r.left + 1 && area(big) > area(small) * 1.5)) out.push('neither a corner box inside the big one nor a big box beside a small one');
        break;
      }
      if (!(area(big) > area(small) * 3)) out.push(`the big box is not much bigger (${sz(big)} vs ${sz(small)})`);
      if (!((z[small.uid] || 0) > (z[big.uid] || 0))) out.push('the corner box is not on top');
      break;
    }
    case 'faceoff': if (!eq(me, opp) || !sideBySide || Math.abs(me.r.width - me.r.height) > 3) out.push(`not two equal squares side by side (${sz(me)}, ${sz(opp)})`); break;
    case 'cinema': {
      if (Math.abs(me.r.width / me.r.height - 16 / 9) > 0.06 || !eq(me, opp)) out.push(`boxes ${sz(me)}, ${sz(opp)} not 16:9`);
      if (f.wide ? !sideBySide : !stacked) out.push(f.wide ? 'not side by side on a wide screen' : 'not one above the other on an upright screen');
      break;
    }
  }
  return out;
}

async function fiveMinutes() {
  const L5 = '[5 min]';
  const bP = await launchWith(feed('cohost-phone-cam', 360, 640)), bL = await launchWith(feed('cohost-laptop-cam', 640, 360));
  const phone = SCREENS[0][1];
  const mk = async (br, n, u, phoneCam) => {
    const x = await H.newUser(br, { name: u, viewport: phone });
    if (phoneCam) await x.ctx.addInitScript(upright);
    await H.register(x.page, { name: n, username: u, email: `${u}@test.dev` }); x.uid = await H.uidOf(x.page); x.name = n; return x;
  };
  const A = await mk(bP, 'Anna Host', 'annalong', true), B = await mk(bL, 'Chris Live', 'chrislong', false), V = await mk(bP, 'Vic Viewer', 'viclong', false);
  await goLive(A, 'Anna live'); await goLive(B, 'Chris live'); await H.go(V.page, `/live/${A.uid}`);
  ok(await until(async () => (await roomDoc(A.uid))?.status === 'live' && (await roomDoc(B.uid))?.status === 'live', 15000), `${L5} two hosts live on their own (phone camera and laptop webcam)`);
  if (LEN5 === 300) await challengeFromSheet(A, B, 300);
  else await A.page.evaluate(async ([b, len]) => { const Bt = await import('/legends/js/services/battles.js'); await Bt.invite({ hostId: b, hostName: 'Chris Live' }, len); }, [B.uid, LEN5]);
  const b = await acceptAndStart(A, B, L5);
  ok(b.durationSec === LEN5 && b.endsAt - b.startsAt === LEN5 * 1000, `${L5} the battle is ${LEN5 / 60} minutes (${b.durationSec} s)`);
  ok(await until(async () => (await timerSecs(A.page)) === LEN5 && (await timerSecs(V.page)) === LEN5, 10000), `${L5} the timer shows ${Math.floor(LEN5 / 60)}:${String(LEN5 % 60).padStart(2, '0')} before the start`);
  ok(await until(async () => (await playing(V.page)).length === 2 && (await playing(A.page)).length === 2, 40000), `${L5} both hosts' cameras play for the viewer and for Anna`);
  await until(async () => Date.now() > b.startsAt + 600, 20000, 200);
  const sideA = b.a === A.uid ? 'A' : 'B', sideB = sideA === 'A' ? 'B' : 'A';
  await tap(V.page, sideA, 3); // Anna leads
  await until(async () => (await battleDoc(b.id))[`score${sideA}`] === 3, 10000);

  /* Every battle layout, picked in Anna's Battle layout picker. */
  const apply = async key => {
    if (!(await A.page.$('[data-battle-layout-pick]'))) await A.page.click('[data-layout-btn]');
    await A.page.click(`[data-battle-layout-pick="${key}"]`, { timeout: 5000 });
    await until(async () => (await roomDoc(A.uid)).battleLayout === key, 8000);
    await A.page.click('[data-layout-close]', { timeout: 3000 }).catch(() => {});
    return until(() => V.page.evaluate(k => document.querySelector('.stage')?.dataset.battleLayout === k, key), 8000);
  };
  const look = async (x, who, key, label, size, lead) => {
    await x.page.setViewportSize(size);
    await wait(500);
    // A "+N" from a tap floats over the box for a second: measure once it has gone, so the
    // check only sees what stays on the picture.
    await until(() => x.page.evaluate(() => !document.querySelector('.stage .score-pop')), 3000, 100);
    const f = await frames(x.page);
    const z = await x.page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.stage .tile-live')].map(t => [t.dataset.seat, +getComputedStyle(t).zIndex || 0])));
    const pip = key.startsWith('pip');
    // The corner box sits on the big one on purpose; anything else overlapping is a problem.
    const problems = f.problems.filter(p => !(pip && / overlaps /.test(p)));
    if (pip) { // the corner box counts as covering the big box's picture: it must stay off its head and shoulders
      const main = f.tiles.filter(t => !t.bench), bigUid = key === 'pip-me' ? A.uid : B.uid;
      const big = main.find(t => t.uid === bigUid), small = main.find(t => t.uid !== bigUid);
      if (big && small) big.over.push({ s: 'corner box', r: small.r });
    }
    const tag = `${who}-${key}-${label}`.replace(/\W+/g, '-');
    const seen = await lookAt(x.page, f, `${OUT}/95-hb-${tag}.png`); // (the records are on the boxes: kept off heads and shoulders too)
    const why = [...problems, ...shapeOk(f, z, key, A.uid, B.uid, lead), ...seen, ...namesOk(f), ...await recordsOk(x.page, f)];
    const sz = f.tiles.filter(t => !t.bench).map(t => `${Math.round(t.r.width)}×${Math.round(t.r.height)}${t.fit === 'contain' ? 'w' : ''}`).join(' + ');
    ok(!why.length, `${L5} ${key} on a ${label} ${size.width}×${size.height} (${who}): ${sz}${why.length ? ' — ' + why.join('; ') : ''}`);
  };
  const t0 = Date.now();
  for (const l of ONLY) {
    ok(!!(await apply(l)), `${L5} Anna picks "${l}": her viewer's stage changes to it`);
    for (const [label, size] of SCREENS) await look(V, 'viewer', l, label, size, 0);
    for (const [label, size] of [SCREENS[0], SCREENS[5]]) await look(A, 'host', l, label, size, 0);
    await V.page.setViewportSize(phone); await A.page.setViewportSize(phone);
    if (l === 'leader') {
      // The lead changes hands: the bigger box follows it.
      await tap(V.page, sideB, 5);
      await until(async () => (await battleDoc(b.id))[`score${sideB}`] >= 5, 10000);
      await until(() => V.page.evaluate(u => document.querySelector(`.stage [data-seat="${u}"]`)?.dataset.leading === '1', B.uid), 8000);
      await look(V, 'viewer', l, 'phone, Chris ahead', phone, 1);
    }
  }
  console.log(`   (layouts checked in ${Math.round((Date.now() - t0) / 1000)} s)`);
  await V.page.setViewportSize(phone); await A.page.setViewportSize(phone);
  await apply('split');
  const left = await timerSecs(V.page);
  ok(typeof left === 'number' && left > 0, `${L5} still running after the layout checks (${left} s left)`);
  const end = await until(async () => { const d = await battleDoc(b.id); return d.status === 'ended' && d; }, LEN5 * 1000 + 30000, 2000);
  const winner = ONLY.includes('leader') ? B.uid : A.uid; // Chris overtakes in the leader check
  ok(end && end.endsAt - end.startsAt === LEN5 * 1000 && end.winner === winner, `${L5} it ends on time; ${winner === B.uid ? 'Chris' : 'Anna'} wins on taps`);
  ok(await until(() => A.page.$('[data-duel-results] [data-rematch]'), 10000) && await until(() => B.page.$('[data-duel-results] [data-rematch]'), 10000), `${L5} both hosts get the results and Battle again`);
  ok((await roomDoc(A.uid)).status === 'live' && (await roomDoc(B.uid)).status === 'live' && (await roomDoc(A.uid)).link?.uid === B.uid, `${L5} both lives still live and linked after ${LEN5 / 60} minutes`);
  ok(await until(async () => (await playing(V.page)).includes(A.uid), 20000), `${L5} Anna's viewer is still watching`);
  return { pages: [A, B, V], browsers: [bP, bL] };
}

(async () => {
  await H.resetEmulators();
  const browser = await H.launch();
  const [three, five] = await Promise.all([process.env.SKIP3 ? [] : threeMinutes(browser), fiveMinutes()]);
  const all = [...three, ...five.pages];
  const errs = all.flatMap(x => x.page.errors.filter(e => !/favicon|Failed to load resource|WebSocket|websocket|ICE|could not|NotAllowedError/i.test(e)).map(e => `${x.name}: ${e}`));
  ok(!errs.length, `no page errors (${errs.slice(0, 3).join(' | ')})`);
  console.log(`\n${passes} passed, ${fails} failed`);
  await Promise.all([browser.close(), ...five.browsers.map(b => b.close())]);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

/**
 * e2e-battle-records.cjs — HOST VS HOST battle records: each host's lifetime wins, current win
 * streak and best win streak, stored once per battle (battleStats/{uid}, written in the same
 * transaction that finishes the battle) and shown in the corner of each host's box. Two host
 * accounts, each live with their own viewer, battle one series through the real Battle sheet
 * and Battle again buttons, against the emulators + local Worker with the real security rules.
 *
 * Host 1's battles: W W W L W D
 *   B1  host 1 wins their first battle: 1 win, streak 1, best 1; the counters update on all
 *       four phones at once (and only the numbers that changed bump)
 *   B2  wins again; both hosts' phones finish it at the same moment, 3 times each: counted once
 *   B3  three wins in a row: streak 3, best 3
 *   B4  loses: streak back to 0, best still 3 (host 2: 1 win, streak 1); both hosts reload on
 *       the results: same records, the lives, the link and the battle carry on
 *   B5  wins again: streak 1, best still 3; both hosts' internet drops for a while mid-battle
 *   B6  a draw (2–2): both streaks stay as they were; host 2 (whose phone finishes battles
 *       first) is offline when it ends: host 1's phone finishes it, host 2 comes back to the
 *       same result, counted once; meanwhile host 1's viewer checks the counters on 6 screens
 * then: finishing all six again from both phones changes nothing; forged writes are refused (a
 * record by itself, an old-style finish without records, the wrong winner, extra wins, a
 * record skipped or changed, an extra field, someone else finishing, two writes at once, a
 * replay, deleting); Keep hanging out takes the counters off with the battle; End co-hosting
 * keeps both lives; the Legend File shows the stored figures, also after a reload.
 *
 *   node legends/tests/e2e-battle-records.cjs   (emulators + static server + worker-dev running)
 *   QUICK=1: 30-second battles started through the same service the Battle sheet uses.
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
const SDK = 'https://www.gstatic.com/firebasejs/12.18.0/firebase-database.js';

const roomDoc = uid => H.adminGet(`liveRooms/${uid}`);
const battleDoc = id => H.adminGet(`battles/${id}`);
const allBattles = () => H.adminList('battles');
const recDoc = uid => H.adminGet(`battleStats/${uid}`);
const KEYS = ['wins', 'losses', 'draws', 'total', 'streak', 'best'];
const same = (r, e) => !!r && KEYS.every(k => r[k] === e[k]);
const show = r => r ? `${r.wins} W · ${r.losses} L · ${r.draws} D · ${r.total} battles · streak ${r.streak} · best ${r.best}` : 'no record';
const ZERO = { wins: 0, losses: 0, draws: 0, total: 0, streak: 0, best: 0 };
// After each battle: [host 1, host 2] (worked out by hand from the rules in the spec).
const EXP = [
  [ZERO, ZERO],
  [{ wins: 1, losses: 0, draws: 0, total: 1, streak: 1, best: 1 }, { wins: 0, losses: 1, draws: 0, total: 1, streak: 0, best: 0 }],
  [{ wins: 2, losses: 0, draws: 0, total: 2, streak: 2, best: 2 }, { wins: 0, losses: 2, draws: 0, total: 2, streak: 0, best: 0 }],
  [{ wins: 3, losses: 0, draws: 0, total: 3, streak: 3, best: 3 }, { wins: 0, losses: 3, draws: 0, total: 3, streak: 0, best: 0 }],
  [{ wins: 3, losses: 1, draws: 0, total: 4, streak: 0, best: 3 }, { wins: 1, losses: 3, draws: 0, total: 4, streak: 1, best: 1 }],
  [{ wins: 4, losses: 1, draws: 0, total: 5, streak: 1, best: 3 }, { wins: 1, losses: 4, draws: 0, total: 5, streak: 0, best: 1 }],
  [{ wins: 4, losses: 1, draws: 1, total: 6, streak: 1, best: 3 }, { wins: 1, losses: 4, draws: 1, total: 6, streak: 0, best: 1 }],
];
const SCREENS = [['phone', { width: 412, height: 915 }], ['small phone', { width: 360, height: 640 }], ['tablet', { width: 800, height: 1280 }],
  ['tablet landscape', { width: 1280, height: 800 }], ['laptop', { width: 1366, height: 768 }], ['desktop', { width: 1920, height: 1080 }]];

/** Seats playing video on this page's stage (data-seat of each box with a live picture). */
const playing = page => page.evaluate(() => [...document.querySelectorAll('.stage .tile-live')].filter(t => { const v = t.querySelector(':scope > video:not(.tl-blur)'); return v && v.readyState >= 2 && v.videoWidth > 0; }).map(t => t.dataset.seat));
const rtdb = (page, on) => page.evaluate(async ([sdk, on]) => { const D = await import(sdk); const { rtdb } = await import('/legends/js/core/firebase.js'); on ? D.goOnline(rtdb) : D.goOffline(rtdb); }, [SDK, on]);
const offline = async (x, off) => { if (off) { await x.ctx.setOffline(true); await rtdb(x.page, false); } else { await x.ctx.setOffline(false); await rtdb(x.page, true); } };
/** Taps on a side's Flame button on this page (A/B as the battle stores them). */
async function tap(page, side, n) { for (let i = 0; i < n; i++) { await page.click(`[data-battle-flame="${side}"]`, { timeout: 3000 }); await wait(40); } }
/** The corner counters on this page's battle boxes: { uid: { wins, streak, text, hot, label } }. */
// (Measured once the stage's layout, which runs on the next animation frame before it is painted, has settled.)
const corners = page => page.evaluate(async () => { await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); return Object.fromEntries([...document.querySelectorAll('.stage .tile-live > [data-duel-record]')].map(r => {
  const chip = k => r.querySelector(`[data-record-${k}]`);
  const words = c => c ? [...c.children].filter(e => e.tagName.toLowerCase() !== 'svg' && getComputedStyle(e).display !== 'none').map(e => e.textContent).join(' ') : '';
  return [r.dataset.duelRecord, { wins: +chip('wins')?.dataset.recordWins, streak: +chip('streak')?.dataset.recordStreak, text: `${words(chip('wins'))} | ${words(chip('streak'))}`, hot: !!r.querySelector('.dr-streak.hot'), label: r.getAttribute('aria-label'),
    labels: getComputedStyle(r.querySelector('.dr-lbl')).display !== 'none', box: (b => `${Math.round(b.width)}×${Math.round(b.height)}`)(r.parentElement.getBoundingClientRect()),
    where: `${document.querySelectorAll('.stage').length} stage(s), ${document.querySelectorAll(`[data-duel-record="${r.dataset.duelRecord}"]`).length} counter(s) for them; box ${r.parentElement.className}; stage ${r.closest('.stage')?.className}; shown ${!!r.closest('.stage')?.offsetParent}` }];
})); });
/** Where each battling box's counters sit: inside the box, in its top-left corner, clear of its other overlays, whole. */
const cornerGeo = page => page.evaluate(async () => { await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); return [...document.querySelectorAll('.stage .tile-live.duel-side')].map(t => {
  const R = e => e.getBoundingClientRect(), tr = R(t), rec = t.querySelector(':scope > .duel-record');
  if (!rec) return { seat: t.dataset.seat, missing: true };
  const rr = R(rec);
  const hit = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
  const others = [...t.children].filter(e => e !== rec && e.tagName !== 'VIDEO' && !e.classList.contains('tl-ph') && !e.classList.contains('tl-blur') && getComputedStyle(e).display !== 'none' && !/pop$/.test(e.className.split(' ')[0]));
  const chips = [...rec.querySelectorAll('.dr-chip')];
  return {
    seat: t.dataset.seat, box: `${Math.round(tr.width)}×${Math.round(tr.height)}`, roomy: tr.width >= 300 && tr.height >= 190, size: `${Math.round(rr.width)}×${Math.round(rr.height)}`,
    inside: rr.left >= tr.left - 0.5 && rr.top >= tr.top - 0.5 && rr.right <= tr.right + 0.5 && rr.bottom <= tr.bottom + 0.5,
    corner: rr.left - tr.left <= 10 && rr.top - tr.top <= 10, touches: others.filter(o => hit(rr, R(o))).map(o => o.className.split(' ')[0]),
    cut: chips.some(c => c.scrollWidth > c.clientWidth + 1), labels: chips.every(c => getComputedStyle(c.querySelector('.dr-lbl')).display !== 'none'),
    share: (rr.width * rr.height) / (tr.width * tr.height),
  };
}); });
// Records each counter that bumps (a number that changed): window.__bumps = ['<uid>:wins:3', …].
const WATCH_BUMPS = () => {
  let seen = new Set();
  window.__bumps = [];
  window.__bumpsReset = () => { seen = new Set(); window.__bumps = []; };
  new MutationObserver(ms => {
    for (const m of ms) for (const n of m.addedNodes) {
      if (n.nodeType !== 1) continue;
      for (const c of n.matches('.dr-chip.bump') ? [n] : n.querySelectorAll('.dr-chip.bump')) {
        const uid = c.closest('[data-duel-record]')?.dataset.duelRecord;
        const k = c.dataset.recordWins !== undefined ? `${uid}:wins:${c.dataset.recordWins}` : `${uid}:streak:${c.dataset.recordStreak}`;
        if (!seen.has(k)) { seen.add(k); window.__bumps.push(k); }
      }
    }
  }).observe(document, { childList: true, subtree: true });
};
/** One batch of writes from this page (the way a modified app could write): data values '__ts' are server timestamps. */
const commit = (x, writes) => x.page.evaluate(async writes => {
  const F = await import('/legends/js/core/fb.js'); const { db } = await import('/legends/js/core/firebase.js');
  const val = d => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v === '__ts' ? F.serverTimestamp() : v]));
  const b = F.writeBatch(db);
  for (const w of writes) { const ref = F.doc(db, w.path); if (w.op === 'set') b.set(ref, val(w.data)); else if (w.op === 'update') b.update(ref, val(w.data)); else b.delete(ref); }
  try { await b.commit(); return 'ok'; } catch (e) { return e.code || String(e); }
}, writes);

(async () => {
  await H.resetEmulators();
  const browser = await H.launch();
  const vp = { width: 400, height: 780 };
  const mk = async (n, u) => {
    const x = await H.newUser(browser, { name: u, viewport: vp });
    await x.ctx.addInitScript(WATCH_BUMPS);
    await H.register(x.page, { name: n, username: u, email: `${u}@test.dev` });
    x.uid = await H.uidOf(x.page); x.name = n; return x;
  };
  const H1 = await mk('Nova Host', 'novahost'), H2 = await mk('Rex Live', 'rexlive');
  const V1 = await mk('Vee Viewer', 'veeviewer'), V2 = await mk('Wade Viewer', 'wadeviewer');
  const all = [H1, H2, V1, V2], hosts = [H1, H2];
  const who = s => String(s).split(H1.uid).join('host 1').split(H2.uid).join('host 2');
  const expOf = n => ({ [H1.uid]: EXP[n][0], [H2.uid]: EXP[n][1] });
  const goLive = async (x, t) => { await H.go(x.page, '/go-live'); await x.page.fill('#liveTitle', t); if (!await x.page.isChecked('[data-record-row] input')) await x.page.click('[data-record-row] label.switch'); await x.page.click('[data-start-live]'); await x.page.waitForFunction(u => location.hash === `#/live/${u}`, x.uid, { timeout: 20000 }); };
  /** Until every page shows both hosts' records in their boxes' corners as expected. */
  const cornersAre = (pages, exp, ms = 8000) => until(async () => {
    const cs = await Promise.all(pages.map(corners));
    return cs.every(c => [H1.uid, H2.uid].every(u => c[u] && c[u].wins === exp[u].wins && c[u].streak === exp[u].streak)) && cs;
  }, ms, 120);
  // What a counter reads: the words where the box has room for them, otherwise the numbers (by their icons); read out in full.
  const words = (r, labels) => labels ? `${r.wins} ${r.wins === 1 ? 'WIN' : 'WINS'} | ${r.streak} WIN STREAK` : `${r.wins} | ${r.streak}`;
  const spoken = r => `${r.wins} Host vs Host ${r.wins === 1 ? 'win' : 'wins'}, ${r.streak} win streak`;

  /* ── Two independent lives ── */
  await goLive(H1, 'Nova arena'); await goLive(H2, 'Rex den');
  await H.go(V1.page, `/live/${H1.uid}`); await H.go(V2.page, `/live/${H2.uid}`);
  ok(await until(async () => (await roomDoc(H1.uid))?.status === 'live' && (await roomDoc(H2.uid))?.status === 'live'), 'both hosts are live, each in their own live');
  ok(await until(async () => (await playing(V1.page)).includes(H1.uid) && (await playing(V2.page)).includes(H2.uid), 40000), 'each live\'s viewer sees their own host');
  ok(!(await recDoc(H1.uid)) && !(await recDoc(H2.uid)), 'neither host has a battle record yet');

  let series = null;
  /**
   * Battle n (id): the record so far on the preparation card and in the corners; taps (h1 for
   * host 1 from their viewer, h2 for host 2 from theirs); the hooks; then the result: the
   * winner, both stored records, the counters on all four phones (and how soon), the bumps,
   * the same result everywhere, both lives still live and co-hosting, the host buttons.
   */
  async function play(n, id, { h1, h2, winner, during, atEnd, shots = [] }) {
    const tag = `B${n}`, before = expOf(n - 1), after = expOf(n), shot = k => shots.includes(k);
    const b = await until(async () => { const d = await battleDoc(id); return d?.status === 'active' && { ...d, id }; }, 15000);
    ok(!!b && b.durationSec === LEN && b.scoreA === 0 && b.scoreB === 0 && (b.round || 1) === n && (n === 1 || b.series === series),
      `${tag} starts: round ${b?.round}, ${b?.durationSec} s, scores 0–0${n > 1 ? ', same series (rematch)' : ''}`);
    // Preparation: both hosts' records on the card, on all four phones.
    const line = r => `${r.wins} ${r.wins === 1 ? 'win' : 'wins'} · ${r.streak} win streak`;
    const prep = await Promise.all(all.map(x => until(() => x.page.evaluate(u => {
      const l = u.map(id => { const el = document.querySelector(`[data-prep-record="${id}"]`); return el ? [...el.querySelectorAll('span')].map(s => s.textContent.trim()).join(' · ') : ''; });
      return l.every(Boolean) && l;
    }, [H1.uid, H2.uid]), 6000, 100)));
    ok(prep.every(p => p && p[0] === line(before[H1.uid]) && p[1] === line(before[H2.uid])), `${tag} preparation on all four phones shows both records: host 1 "${prep[0]?.[0]}", host 2 "${prep[0]?.[1]}"`);
    if (shot('prep')) await H1.page.screenshot({ path: `${OUT}/br-01-prep-host1.png` });
    ok(!!(await cornersAre(all.map(x => x.page), before)), `${tag} both hosts' boxes show their record so far in the corner, on all four phones`);
    await until(async () => Date.now() > b.startsAt + 600, 20000, 200);
    const s1 = b.a === H1.uid ? 'A' : 'B', s2 = s1 === 'A' ? 'B' : 'A';
    if (h1) await tap(V1.page, s1, h1);
    if (h2) await tap(V2.page, s2, h2);
    ok(await until(async () => { const d = await battleDoc(id); return d[`score${s1}`] === h1 && d[`score${s2}`] === h2; }, 10000), `${tag} taps: host 1 ${h1}, host 2 ${h2}`);
    if (shot('battle')) await V1.page.screenshot({ path: `${OUT}/br-02-battle-viewer1.png` });
    if (during) await during(b);
    await Promise.all(all.map(x => x.page.evaluate(() => window.__bumpsReset?.())));
    if (atEnd) await atEnd(b);
    const end = await until(async () => { const d = await battleDoc(id); return d.status === 'ended' && d; }, LEN * 1000 + 40000, 200);
    const tEnd = Date.now();
    ok(!!end && end.winner === winner, `${tag} ends: ${winner === 'draw' ? 'a draw' : winner === H1.uid ? 'host 1 wins' : 'host 2 wins'} (${h1}–${h2})`);
    const [r1, r2] = await Promise.all([recDoc(H1.uid), recDoc(H2.uid)]);
    ok(same(r1, after[H1.uid]) && r1.lastBattle === id && r1.lastAt === b.endsAt, `${tag} host 1's stored record: ${show(r1)}`);
    ok(same(r2, after[H2.uid]) && r2.lastBattle === id && r2.lastAt === b.endsAt, `${tag} host 2's stored record: ${show(r2)}`);
    const seen = await cornersAre(all.map(x => x.page), after);
    const dt = ((Date.now() - tEnd) / 1000).toFixed(1);
    ok(!!seen, `${tag} the corner counters update on all four phones ${dt} s after the battle is seen ended: host 1 "${seen?.[0]?.[H1.uid]?.text}", host 2 "${seen?.[0]?.[H2.uid]?.text}"`);
    const readOk = !!seen && seen.every(c => [H1.uid, H2.uid].every(u => c[u].text === words(after[u], c[u].labels) && c[u].label.endsWith(spoken(after[u])) && c[u].hot === (after[u].streak > 0)));
    const odd = seen ? seen.flatMap((c, i) => [H1.uid, H2.uid].filter(u => c[u].box === '0×0').map(u => `${['host 1', 'host 2', 'viewer 1', 'viewer 2'][i]}'s phone, ${who(u)}: ${c[u].where}`)) : [];
    if (odd.length) console.log(`   (a counter in a box with no size: ${odd.join(' | ')})`);
    ok(readOk, `${tag} every counter reads right (words where the box has room: ${seen ? [...new Set(seen.flatMap(c => [H1.uid, H2.uid].map(u => `${c[u].box}${c[u].labels ? ' words' : ' numbers'}`)))].join(', ') : '?'}), is read out in full, and lights its flame only on a live streak`);
    // Host 1's live is being recorded (a replay): the recorder draws both counters (their badges and numbers).
    const want = [after[H1.uid].wins, after[H1.uid].streak, after[H2.uid].wins, after[H2.uid].streak].map(String).sort().join();
    const drawn = await H1.page.evaluate(async want => {
      const R = await import('/legends/js/services/replay-recorder.js');
      let last = null;
      // What the recorder would draw now (the boxes can be mid-redraw for a frame: a few tries, 4 s at most).
      for (let i = 0; i < 20; i++) {
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const comp = R.activeSession()?.recorder?.comp;
        if (comp) {
          comp.layout();
          const { boxes } = comp.items, chips = boxes.filter(b => b.fill === 'rgba(3,9,24,.8)');
          const inChip = b => chips.some(c => b !== c && b.rect.x >= c.rect.x - 0.5 && b.rect.y >= c.rect.y - 0.5 && b.rect.x + b.rect.w <= c.rect.x + c.rect.w + 0.5 && b.rect.y + b.rect.h <= c.rect.y + c.rect.h + 0.5);
          last = { chips: chips.length, texts: boxes.filter(b => b.text && inChip(b)).map(b => b.text) };
          if (last.chips === 4 && last.texts.filter(t => /^\d+$/.test(t)).sort().join() === want) break;
        }
        await new Promise(r => setTimeout(r, 200));
      }
      return last;
    }, want);
    ok(!!drawn && drawn.chips === 4 && drawn.texts.filter(t => /^\d+$/.test(t)).sort().join() === want, `${tag} host 1's live recording draws both counters (${drawn ? `${drawn.chips} badges: ${drawn.texts.join(' ')}` : 'not recording'})`);
    const changed = [];
    for (const u of [H1.uid, H2.uid]) { if (after[u].wins !== before[u].wins) changed.push(`${u}:wins:${after[u].wins}`); if (after[u].streak !== before[u].streak) changed.push(`${u}:streak:${after[u].streak}`); }
    const bumps = await Promise.all(all.map(x => x.page.evaluate(() => window.__bumps || [])));
    ok(bumps.every(bs => changed.every(k => bs.includes(k)) && bs.every(k => changed.includes(k))), `${tag} on every phone exactly the numbers that changed bump: ${changed.length ? who(changed.join(', ')) : 'none (nothing changed)'}${bumps.some(bs => bs.some(k => !changed.includes(k))) ? ` — also ${who(bumps.flat().join(', '))}` : ''}`);
    const res = await Promise.all(all.map(x => until(() => x.page.evaluate(() => document.querySelector('[data-duel-results]')?.dataset.winner), 10000)));
    ok(res.every(w => w === winner), `${tag} the same result on all four phones`);
    const [ra, rb] = await Promise.all([roomDoc(H1.uid), roomDoc(H2.uid)]);
    ok(ra.status === 'live' && rb.status === 'live' && ra.link?.uid === H2.uid && rb.link?.uid === H1.uid, `${tag} both lives are still live and still co-hosting`);
    ok(!!(await until(async () => (await playing(V1.page)).includes(H1.uid) && (await playing(V2.page)).includes(H2.uid) && (await playing(H1.page)).includes(H2.uid), 40000)), `${tag} each live's viewer still watches their host; host 1 still sees host 2`);
    const btns = await Promise.all(hosts.map(x => until(() => x.page.evaluate(() => {
      const r = document.querySelector('[data-duel-results]');
      return !!r && !!r.querySelector('[data-hang-out]') && !!r.querySelector('[data-end-cohost]') && !!r.querySelector('[data-rematch]')
        && [...r.querySelectorAll('[data-rematch-length]')].map(e => e.dataset.rematchLength).join() === '60,180,300';
    }), 10000)));
    ok(btns.every(Boolean), `${tag} both hosts get Battle again (1, 3 or 5 min), Keep hanging out and End co-hosting`);
    if (shot('results')) await H1.page.screenshot({ path: `${OUT}/br-03-results-host1.png` });
    return { b, end };
  }
  /** Battle again: one host asks (length LEN), the other accepts on their results. */
  async function rematch(asker, accepter, prev) {
    if (QUICK) await asker.page.evaluate(async ([id, len]) => { const B = await import('/legends/js/services/battles.js'); const { db } = await import('/legends/js/core/firebase.js'); const { doc, getDoc } = await import('/legends/js/core/fb.js'); const s = await getDoc(doc(db, 'battles', id)); await B.rematch({ id, ...s.data() }, len); }, [prev, LEN]);
    else { await asker.page.click(`[data-rematch-length="${LEN}"]`); await asker.page.click('[data-rematch]'); }
    const acc = await until(() => accepter.page.$('[data-rematch-accept]'), 10000);
    await acc?.click();
    return until(async () => { const a = await roomDoc(H1.uid), c = await roomDoc(H2.uid); return a.battleId && a.battleId !== prev && a.battleId === c.battleId && a.battleId; }, 15000);
  }

  /* ── B1: host 1 invites host 2 (the Battle sheet) and wins their first battle ── */
  let id1;
  if (QUICK) id1 = await H1.page.evaluate(async ([h2, len]) => { const B = await import('/legends/js/services/battles.js'); return (await B.invite({ hostId: h2, hostName: 'Rex Live' }, len)).id; }, [H2.uid, LEN]);
  else {
    await H1.page.click('[data-battle-btn]'); await H1.page.waitForSelector('[data-challenge-btn]', { timeout: 15000 });
    await H1.page.click(`[data-duel-length="${LEN}"]`);
    await H1.page.click(`[data-challenge-btn="${H2.uid}"]`);
    id1 = await until(async () => (await allBattles()).find(b => b.a === H1.uid && b.status === 'invited')?.id, 10000);
    await H1.page.keyboard.press('Escape').catch(() => {});
  }
  series = id1;
  await (await until(() => H2.page.$(`[data-accept-battle="${id1}"]:not([disabled])`), 10000))?.click();
  await play(1, id1, { h1: 3, h2: 1, winner: H1.uid });

  /* ── B2: wins again; both phones finish it at the same moment, 3 times each ── */
  const id2 = await rematch(H1, H2, id1);
  await play(2, id2, { h1: 4, h2: 2, winner: H1.uid, atEnd: async b => {
    await until(async () => Date.now() > b.endsAt + 300, LEN * 1000 + 10000, 100);
    const outs = (await Promise.all(hosts.map(x => x.page.evaluate(async id => {
      const B = await import('/legends/js/services/battles.js');
      return (await Promise.allSettled([0, 1, 2].map(() => B.finalizeBattle(id)))).map(v => v.status === 'fulfilled' ? 'ok' : (v.reason?.code || String(v.reason)));
    }, b.id)))).flat();
    ok(outs.every(o => o === 'ok'), `B2 both hosts' phones finish it at the same moment, 3 times each (as well as their own timers): ${outs.join(', ')}`);
  } });

  /* ── B3: three in a row ── */
  const id3 = await rematch(H2, H1, id2);
  await play(3, id3, { h1: 5, h2: 3, winner: H1.uid });

  /* ── B4: host 1 loses; both hosts reload on the results ── */
  const id4 = await rematch(H1, H2, id3);
  await play(4, id4, { h1: 1, h2: 4, winner: H2.uid, shots: ['prep', 'results'] });
  await Promise.all(hosts.map(x => x.page.reload()));
  await Promise.all(hosts.map(x => x.page.waitForSelector('.room', { timeout: 20000 })));
  const back = await Promise.all(hosts.map(x => until(() => x.page.$('[data-duel-results] [data-rematch]'), 25000)));
  ok(back.every(Boolean), 'both hosts reload on the results: the results and their buttons come back');
  ok(!!(await until(async () => { const a = await roomDoc(H1.uid), c = await roomDoc(H2.uid); return a.status === 'live' && c.status === 'live' && !a.awayAt && !c.awayAt && a.link?.uid === H2.uid && c.link?.uid === H1.uid && a.battleId === id4 && c.battleId === id4; }, 20000)),
    'after the reload both lives are live, still co-hosting, the battle still on them (away marks cleared)');
  ok(!!(await cornersAre(hosts.map(x => x.page), expOf(4), 15000)), 'after the reload both hosts\' phones show the same records (host 1: 3 wins, streak 0; host 2: 1 win, streak 1)');
  const reBumps = await Promise.all(hosts.map(x => x.page.evaluate(() => window.__bumps)));
  ok(reBumps.every(b => b.length === 0), 'nothing bumps after a reload (no number changed)');
  ok(same(await recDoc(H1.uid), EXP[4][0]) && same(await recDoc(H2.uid), EXP[4][1]), 'the stored records are unchanged by the reload: nothing counted twice');
  ok(!!(await until(async () => (await playing(H1.page)).includes(H2.uid) && (await playing(H2.page)).includes(H1.uid) && (await playing(V1.page)).includes(H1.uid) && (await playing(V2.page)).includes(H2.uid), 45000)),
    'both hosts reconnect after the reload: they see each other again, and their viewers see them');

  /* ── B5: host 1 wins again; both hosts' internet drops mid-battle ── */
  const id5 = await rematch(H2, H1, id4);
  await play(5, id5, { h1: 3, h2: 0, winner: H1.uid, shots: ['battle'], during: async b => {
    await Promise.all(hosts.map(x => offline(x, true)));
    await wait(QUICK ? 8000 : 12000);
    const mid = await Promise.all([roomDoc(H1.uid), roomDoc(H2.uid), battleDoc(b.id)]);
    ok(mid[0].status === 'live' && mid[1].status === 'live' && mid[0].link?.uid === H2.uid && mid[1].link?.uid === H1.uid && mid[2].status === 'active',
      `B5 both hosts offline for ${QUICK ? 8 : 12} s: both lives, the link and the battle are kept`);
    ok(!!(await cornersAre(all.map(x => x.page), expOf(4), 3000)), 'B5 while offline the counters stay on every phone');
    await Promise.all(hosts.map(x => offline(x, false)));
    ok(!!(await until(async () => (await playing(V1.page)).includes(H1.uid) && (await playing(V2.page)).includes(H2.uid) && (await playing(H1.page)).includes(H2.uid) && (await playing(H2.page)).includes(H1.uid), 45000)),
      'B5 both hosts reconnect: everyone sees both hosts again');
  } });

  /* ── B6: a draw; host 2 is offline when it ends; the counters on 6 screens ── */
  const id6 = await rematch(H2, H1, id5);
  await play(6, id6, { h1: 2, h2: 2, winner: 'draw', during: async () => {
    for (const [label, size] of SCREENS) {
      await V1.page.setViewportSize(size); await wait(450);
      const g = await cornerGeo(V1.page);
      const bad = g.flatMap(t => t.missing ? [`${who(t.seat)} has none`] : [!t.inside && 'sticks out', !t.corner && 'not in the corner', t.touches.length && `touches ${t.touches.join('+')}`, t.cut && 'cut short', t.share > 0.08 && `covers ${Math.round(t.share * 100)}% of the box`, t.labels !== t.roomy && (t.labels ? 'words on a small box' : 'no words on a roomy box')].filter(Boolean).map(p => `${who(t.seat)}: ${p}`));
      ok(g.length === 2 && !bad.length, `B6 counters on a ${label} ${size.width}×${size.height}: ${g.map(t => `${t.box} box → ${t.size}${t.labels ? ' with words' : ' numbers only'} (${(t.share * 100).toFixed(1)}%)`).join(', ')}${bad.length ? ' — ' + bad.join('; ') : ''}`);
      await V1.page.screenshot({ path: `${OUT}/br-05-${label.replace(/\W+/g, '-')}.png` });
    }
    await V1.page.setViewportSize(vp);
  }, atEnd: async b => {
    ok(b.a === H2.uid, 'B6 host 2 asked for it, so host 2\'s phone is the one that finishes it first');
    await until(async () => Date.now() > b.endsAt - 3000, LEN * 1000 + 10000, 100);
    await offline(H2, true);
    const done = await until(async () => { const d = await battleDoc(b.id); return d.status === 'ended' && d; }, 25000, 250);
    ok(!!done, `B6 host 2 is offline at the end: host 1's phone finishes it (${done ? ((Date.now() - b.endsAt) / 1000).toFixed(1) : '?'} s after the end)`);
    await wait(6000); // host 2's phone keeps trying while offline
    await offline(H2, false);
    ok(!!(await until(() => H2.page.evaluate(w => document.querySelector('[data-duel-results]')?.dataset.winner === w, 'draw'), 20000)), 'B6 host 2 comes back online to the same result (a draw)');
    await wait(5000); // and its phone has had every chance to finish it again
  } });

  /* ── Finishing again changes nothing ── */
  const ids = [id1, id2, id3, id4, id5, id6];
  const snap = async () => JSON.stringify([await recDoc(H1.uid), await recDoc(H2.uid)]);
  const before13 = await snap();
  const outs13 = (await Promise.all(hosts.map(x => x.page.evaluate(async ids => {
    const B = await import('/legends/js/services/battles.js');
    return (await Promise.allSettled(ids.flatMap(id => [B.finalizeBattle(id), B.finalizeBattle(id)]))).map(v => v.status === 'fulfilled' ? 'ok' : (v.reason?.code || String(v.reason)));
  }, ids)))).flat();
  await wait(1500);
  ok((await snap()) === before13 && outs13.every(o => o === 'ok'), `finishing all six battles again from both hosts' phones (twice each, all at once: ${outs13.length} calls) leaves both records exactly as they were`);
  ok(series && (await allBattles()).filter(b => b.series === series && b.status === 'ended').length === 6, 'six rounds in one series, all ended');

  /* ── Forged writes (a modified app) are refused ── */
  // A finished-in-time battle between the two viewers (from the database), and what finishing it honestly writes.
  const t0 = Date.now();
  const forge = { kind: 'duel', a: V1.uid, b: V2.uid, participants: [V1.uid, V2.uid], aName: 'Vee Viewer', bName: 'Wade Viewer', status: 'active', scoreA: 4, scoreB: 1, winner: null, durationSec: 60, startsAt: t0 - 70000, endsAt: t0 - 10000, round: 1, series: 'forge1' };
  await H.adminSet('battles/forge1', forge);
  const win = { wins: 1, losses: 0, draws: 0, total: 1, streak: 1, best: 1, lastBattle: 'forge1', lastAt: forge.endsAt, updatedAt: '__ts' };
  const loss = { wins: 0, losses: 1, draws: 0, total: 1, streak: 0, best: 0, lastBattle: 'forge1', lastAt: forge.endsAt, updatedAt: '__ts' };
  const fin = w => ({ op: 'update', path: 'battles/forge1', data: { status: 'ended', winner: w, endedAt: '__ts' } });
  const set = (u, d) => ({ op: 'set', path: `battleStats/${u}`, data: d });
  const attempts = [
    ['a record by itself (no battle finished)', V1, [set(V1.uid, win)]],
    ['finishing without the records (as older app versions do)', V1, [fin(V1.uid)]],
    ['the wrong winner, with records to match', V2, [fin(V2.uid), set(V1.uid, loss), set(V2.uid, win)]],
    ['an extra win in the winner\'s record', V1, [fin(V1.uid), set(V1.uid, { ...win, wins: 2 }), set(V2.uid, loss)]],
    ['the loser\'s record skipped', V1, [fin(V1.uid), set(V1.uid, win)]],
    ['the loss left out of the loser\'s record', V2, [fin(V1.uid), set(V1.uid, win), set(V2.uid, { ...loss, losses: 0 })]],
    ['a best streak that doesn\'t match', V1, [fin(V1.uid), set(V1.uid, { ...win, best: 0 }), set(V2.uid, loss)]],
    ['an extra field in a record', V1, [fin(V1.uid), set(V1.uid, { ...win, verified: true }), set(V2.uid, loss)]],
    ['someone who wasn\'t in the battle finishing it', H1, [fin(V1.uid), set(V1.uid, win), set(V2.uid, loss)]],
    ['a record written twice in one go', V1, [fin(V1.uid), set(V1.uid, win), set(V1.uid, { ...win, wins: 2, total: 2, streak: 2, best: 2 }), set(V2.uid, loss)]],
  ];
  for (const [what, x, writes] of attempts) {
    const r = await commit(x, writes);
    ok(r === 'permission-denied' || (r !== 'ok' && /same document|multiple writes/i.test(r)), `forged: ${what} — refused (${r})`);
  }
  ok((await battleDoc('forge1')).status === 'active' && !(await recDoc(V1.uid)) && !(await recDoc(V2.uid)), 'after the forged writes the battle is still unfinished and neither record exists');
  ok((await commit(V1, [fin(V1.uid), set(V1.uid, win), set(V2.uid, loss)])) === 'ok', 'the honest finish (the battle and both records, exactly as the result says) is accepted');
  ok(same(await recDoc(V1.uid), win) && same(await recDoc(V2.uid), loss), 'the winner has 1 win (streak 1, best 1), the loser 1 loss');
  const replays = [
    ['counting the finished battle again (record only)', V1, [set(V1.uid, { ...win, wins: 2, total: 2, streak: 2, best: 2 })]],
    ['finishing it again with the records', V1, [fin(V1.uid), set(V1.uid, { ...win, wins: 2, total: 2, streak: 2, best: 2 }), set(V2.uid, { ...loss, losses: 2, total: 2 })]],
    ['the loser wiping their record', V2, [set(V2.uid, { ...ZERO, lastBattle: 'forge1', lastAt: forge.endsAt, updatedAt: '__ts' })]],
    ['deleting a record', V2, [{ op: 'delete', path: `battleStats/${V2.uid}` }]],
  ];
  for (const [what, x, writes] of replays) ok((await commit(x, writes)) === 'permission-denied', `forged: ${what} — refused`);
  const outsF = await Promise.all([V1, V2].map(x => x.page.evaluate(async () => { const B = await import('/legends/js/services/battles.js'); try { await B.finalizeBattle('forge1'); return 'ok'; } catch (e) { return e.code || String(e); } })));
  ok(outsF.every(o => o === 'ok') && same(await recDoc(V1.uid), win) && same(await recDoc(V2.uid), loss), 'the app finishing it again from both players changes nothing');
  const readable = await V2.page.evaluate(async u => { const B = await import('/legends/js/services/battles.js'); return B.getRecord(u); }, H1.uid);
  ok(same(readable, EXP[6][0]), `any signed-in Legend can read a record (host 2's viewer reads host 1's: ${show(readable)})`);

  /* ── Keep hanging out, End co-hosting ── */
  await H1.page.click('[data-hang-out]');
  ok(!!(await until(async () => !(await roomDoc(H1.uid)).battleId && (await roomDoc(H1.uid)).link?.uid === H2.uid, 10000))
    && !!(await until(() => H1.page.evaluate(() => !document.querySelector('[data-duel-record]') && !document.querySelector('.stage.dueling')), 10000)),
    'host 1 keeps hanging out: the battle and its counters come off their live; still co-hosting');
  await H2.page.click('[data-end-cohost]'); await H2.page.click('[data-confirm]');
  ok(!!(await until(async () => { const a = await roomDoc(H1.uid), c = await roomDoc(H2.uid); return !a.link && !c.link && a.status === 'live' && c.status === 'live'; }, 15000)), 'host 2 ends co-hosting: both lives unlinked and still live');
  ok(!!(await until(async () => (await playing(V1.page)).includes(H1.uid) && (await playing(V2.page)).includes(H2.uid), 30000)), 'both lives carry on: each viewer still watching their host');

  /* ── The Legend File: the stored figures, also after a reload ── */
  const statsOf = page => until(() => page.evaluate(() => {
    const g = document.querySelector('[data-battle-stats]'); if (!g) return null;
    const v = k => g.querySelector(`[data-stat="${k}"] b`)?.textContent;
    return { total: v('total'), wins: v('wins'), losses: v('losses'), draws: v('draws'), pct: v('winPct'), best: v('bestStreak'), current: v('currentStreak'),
      rows: document.querySelectorAll('[data-battle]').length, opp: document.querySelector('[data-opponents] .sub')?.textContent, note: !!document.querySelector('[data-record-note]') };
  }), 15000);
  const openStats = async (page, uid) => { await H.go(page, `/legend/${uid}`); await page.click('[data-tab="battles"]', { timeout: 15000 }); };
  await openStats(V1.page, H1.uid);
  const st1 = await statsOf(V1.page);
  ok(st1 && st1.total === '6' && st1.wins === '4' && st1.losses === '1' && st1.draws === '1' && st1.pct === '67%' && st1.best === '3' && st1.current === '1' && !st1.note,
    `host 1's Legend File: 6 battles, 4 wins, 1 loss, 1 draw, 67%, best streak 3, current streak 1 (${JSON.stringify(st1)})`);
  ok(st1 && st1.rows === 6 && st1.opp === '6 battles · 4–1–1', `host 1's recent battles (6, with scores, lengths and dates) and most battled ("${st1?.opp}")`);
  await V1.page.screenshot({ path: `${OUT}/br-06-legend-file.png`, fullPage: true });
  await V1.page.reload(); await V1.page.click('[data-tab="battles"]', { timeout: 20000 });
  const st1b = await statsOf(V1.page);
  ok(st1b && st1b.total === '6' && st1b.wins === '4' && st1b.best === '3' && st1b.current === '1', 'the same figures after a reload');
  await openStats(V2.page, H2.uid);
  const st2 = await statsOf(V2.page);
  ok(st2 && st2.total === '6' && st2.wins === '1' && st2.losses === '4' && st2.draws === '1' && st2.pct === '17%' && st2.best === '1' && st2.current === '0',
    `host 2's Legend File: 6 battles, 1 win, 4 losses, 1 draw, 17%, best streak 1, current streak 0 (${JSON.stringify(st2)})`);

  await browser.close();
  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

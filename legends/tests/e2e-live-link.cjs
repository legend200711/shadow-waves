/**
 * e2e-live-link.cjs — co-hosting with another live, against the emulators + local Worker, with
 * 5 phones on real phone-to-phone video: host A (with co-host GA and viewer VA) and host B
 * (with viewer VB), each in their own live.
 *
 *   · A finds B under Battle → "Co-host"; B declines; A asks again from the Invite sheet; B accepts
 *   · both lives show both hosts: A's live shows A, GA and B; B's live shows B and A
 *   · no battle starts, no battle UI; B's voice reaches A's viewers and A's voice reaches B's
 *   · A's camera layout includes B; A's own connections never change
 *   · "Battle" on B's tile → B accepts → a duel between the linked lives reuses the link's
 *     connection (no second one), ends, and the two lives are still linked afterwards
 *   · B stops co-hosting → A's live drops the link by itself, both lives carry on
 *   · linked again, then B ends their live → A's live drops the link and carries on
 *   · rules: only the invited host accepts, only a live host invites
 *
 *   node legends/tests/e2e-live-link.cjs   (emulators + static server + worker-dev running)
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
const playing = page => page.evaluate(() => [...document.querySelectorAll('.stage:not(.hidden) .tile-live')].filter(t => { const v = t.querySelector('video'); return v && v.readyState >= 2 && v.videoWidth > 0; }).map(t => t.dataset.seat));
const modeOf = page => page.evaluate(() => document.querySelector('.room')?.dataset.liveMode || null);
const noBattleUi = page => page.evaluate(() => !document.querySelector('.sb-hud:not(.hidden), [data-countdown], [data-battle-timer], [data-duel-side], .stage.battling'));
/** This phone's connections into live X (its own live, or a linked / battling live). */
const into = (page, hostUid, peer) => page.evaluate(async ({ hostUid, peer }) => {
  const st = (window.__legendsStages || []).filter(s => s.active && s.host === hostUid);
  const s = st[st.length - 1]; if (!s) return { count: 0 };
  const c = s.conns.get(peer); if (!c) return { count: st.length, session: s.session };
  c.pc.__testId = c.pc.__testId || Math.random().toString(36).slice(2, 10);
  let aIn = 0, vIn = 0;
  (await c.pc.getStats()).forEach(r => { if (r.type === 'inbound-rtp') r.kind === 'audio' ? (aIn = r.bytesReceived) : (vIn = r.bytesReceived); });
  return { count: st.length, session: s.session, id: c.pc.__testId, state: c.pc.connectionState, aIn, vIn };
}, { hostUid, peer });
async function hearing(page, hostUid, peer) {
  const a = await into(page, hostUid, peer); await wait(1500); const b = await into(page, hostUid, peer);
  return { ok: !!b.id && b.id === a.id && b.state === 'connected' && b.aIn > a.aIn && b.vIn > a.vIn, a, b, why: `${b.count} conn, ${b.state}, audio +${(b.aIn || 0) - (a.aIn || 0)} video +${(b.vIn || 0) - (a.vIn || 0)}` };
}

(async () => {
  await H.resetEmulators();
  const browser = await H.launch();
  const vp = { width: 400, height: 760 };
  const mk = async (n, u) => { const x = await H.newUser(browser, { name: u, viewport: vp }); await H.register(x.page, { name: n, username: u, email: `${u}@test.dev` }); x.uid = await H.uidOf(x.page); x.name = n; return x; };
  const A = await mk('Anna Host', 'annahost'), B = await mk('Chris Live', 'chrislive'), GA = await mk('Gia Guest', 'giaguest'), VA = await mk('Vic Viewer', 'vicviewer'), VB = await mk('Wes Viewer', 'wesviewer');
  const all = [A, B, GA, VA, VB];
  const goLive = async (x, t) => { await H.go(x.page, '/go-live'); await x.page.fill('#liveTitle', t); await x.page.click('[data-start-live]'); await x.page.waitForFunction(u => location.hash === `#/live/${u}`, x.uid, { timeout: 20000 }); };
  await goLive(A, 'Anna live'); await goLive(B, 'Chris live');
  ok(await until(async () => (await roomDoc(A.uid))?.status === 'live' && (await roomDoc(B.uid))?.status === 'live'), 'two hosts are live, each in their own live');
  for (const x of [GA, VA]) await H.go(x.page, `/live/${A.uid}`);
  await H.go(VB.page, `/live/${B.uid}`);
  await wait(1500);
  await A.page.evaluate(async ({ h, g }) => { const L = await import('/legends/js/services/live.js'); const { db } = await import('/legends/js/core/firebase.js'); const { doc, getDoc } = await import('/legends/js/core/fb.js'); const r = await getDoc(doc(db, 'liveRooms', h)); await L.inviteToSeat(h, { uid: g.uid, name: g.name }, L.normalizeRoom(r.id, r.data())); }, { h: A.uid, g: { uid: GA.uid, name: GA.name } });
  (await until(() => GA.page.$('[data-accept]'), 10000))?.click();
  ok(await until(async () => (await playing(VA.page)).length === 2, 60000), 'Anna has a co-host on her own stage (Gia)');
  await A.page.keyboard.press('Escape').catch(() => {});
  const gaBase = await into(A.page, A.uid, GA.uid);

  /* ── Invite from the Battle sheet; B declines ── */
  await A.page.click('[data-battle-btn]');
  await A.page.waitForSelector(`[data-link-invite="${B.uid}"]`, { timeout: 15000 });
  ok(await A.page.$(`[data-live-other="${B.uid}"] .btn-primary`) !== null, 'Battle sheet: Chris\'s live is listed with Co-host and Challenge');
  await A.page.screenshot({ path: `${OUT}/80-link-battle-sheet.png` });
  await A.page.click(`[data-link-invite="${B.uid}"]`);
  ok(await until(async () => (await H.adminGet(`liveRooms/${B.uid}/links/${A.uid}`))?.status === 'pending'), 'Anna sends a co-host invite to Chris');
  ok(await until(() => A.page.evaluate(u => /Cancel invite/.test(document.querySelector(`[data-link-invite="${u}"]`)?.textContent || ''), B.uid), 5000), 'Anna sees "Cancel invite" while it waits');
  await A.page.keyboard.press('Escape');
  ok(await until(() => B.page.$(`[data-link-request="${A.uid}"]`), 10000), 'Chris sees "Anna wants to co-host with you"');
  await B.page.screenshot({ path: `${OUT}/81-link-request.png` });
  await B.page.click(`[data-link-decline="${A.uid}"]`);
  // Anna's app removes the declined invite as soon as it sees it, so either state proves it.
  ok(await until(async () => { const d = await H.adminGet(`liveRooms/${B.uid}/links/${A.uid}`); return !d || d.status === 'declined'; }), 'Chris declines');
  ok(await until(() => A.page.evaluate(() => /declined to co-host/.test(document.querySelector('.toasts')?.textContent || '')), 8000), 'Anna is told Chris declined');
  ok(!(await roomDoc(A.uid)).link && !(await roomDoc(B.uid)).link, 'nothing linked');

  /* ── Invite again from the Invite sheet; B accepts ── */
  await A.page.click('[data-invite]');
  await A.page.waitForSelector(`[data-other-lives] [data-link-invite="${B.uid}"]:not([disabled])`, { timeout: 15000 });
  ok(true, 'Invite sheet: "Co-host with another live" lists Chris');
  await A.page.click(`[data-other-lives] [data-link-invite="${B.uid}"]`);
  await A.page.keyboard.press('Escape');
  (await until(() => B.page.$(`[data-link-accept="${A.uid}"]:not([disabled])`), 10000))?.click();
  ok(await until(async () => (await roomDoc(A.uid)).link?.uid === B.uid && (await roomDoc(B.uid)).link?.uid === A.uid, 10000), 'Chris accepts: both lives are linked to each other');
  ok(await until(async () => !(await H.adminGet(`liveRooms/${B.uid}/links/${A.uid}`)), 8000), 'the invite is cleaned up');

  /* ── Both lives show both hosts, no battle ── */
  ok(await until(async () => { const p = await playing(VA.page); return p.length === 3 && p.includes(B.uid); }, 60000), `Anna's viewer sees Anna, Gia and Chris (${await playing(VA.page)})`);
  ok(await until(async () => { const p = await playing(VB.page); return p.length === 3 && p.includes(A.uid) && p.includes(GA.uid); }, 60000), `Chris's viewer sees Chris, Anna and Anna's co-host Gia (${await playing(VB.page)})`);
  ok(await until(async () => (await playing(GA.page)).includes(B.uid), 30000) && await until(async () => (await playing(A.page)).includes(B.uid), 30000) && await until(async () => (await playing(B.page)).includes(A.uid), 30000), 'Anna, Gia and Chris see each other');
  ok(await VA.page.$(`[data-seat="${B.uid}"] .tl-linked`) && await A.page.$(`[data-seat="${B.uid}"] [data-link-battle]`) && !(await VA.page.$('[data-link-battle]')), 'Chris\'s tile is marked CO-HOST LIVE; only Anna gets Battle / End on it');
  // Battle / End sit in a corner of Chris's camera, below the middle of the picture (the face) and clear of his name.
  const lf = await until(() => A.page.evaluate(uid => {
    const t = document.querySelector(`.stage [data-seat="${uid}"]`), v = t?.querySelector('video'), a = t?.querySelector('.tl-link-actions'), nm = t?.querySelector('.tl-name');
    if (!t || !v?.videoWidth || !a || !nm) return null;
    const vr = v.getBoundingClientRect(), k = Math.min(vr.width / v.videoWidth, vr.height / v.videoHeight), pw = v.videoWidth * k, ph = v.videoHeight * k;
    const x0 = vr.left + (vr.width - pw) / 2, y0 = vr.top + (vr.height - ph) / 2;
    const face = { left: x0 + 0.25 * pw, right: x0 + 0.75 * pw, top: y0 + 0.16 * ph, bottom: y0 + 0.66 * ph };
    const n = nm.getBoundingClientRect(), T = t.getBoundingClientRect();
    const hit = (p, q) => p.left < q.right - 1 && p.right > q.left + 1 && p.top < q.bottom - 1 && p.bottom > q.top + 1;
    const chips = [...a.querySelectorAll('.chip')].map(c => c.getBoundingClientRect());
    return { face: chips.some(r => hit(r, face)), name: chips.some(r => hit(r, n)), inside: chips.length === 2 && chips.every(r => r.left >= T.left - 1 && r.right <= T.right + 1 && r.top >= T.top - 1 && r.bottom <= T.bottom + 1),
      at: `${chips.map(r => `${Math.round(r.left - T.left)},${Math.round(r.top - T.top)} ${Math.round(r.width)}×${Math.round(r.height)}`).join(' + ')} in ${Math.round(T.width)}×${Math.round(T.height)}, name ${Math.round(n.width)}px` };
  }, B.uid), 8000);
  ok(lf && !lf.face && !lf.name && lf.inside, `Anna's Battle / End sit in a corner of Chris's camera, off his face and name (${lf?.at})`);
  // The CO-HOST LIVE badge stays visible on his camera, however small, in the top corner above his face.
  for (const [who, pg] of [['Anna', A.page], ["Anna's viewer", VA.page]]) {
    const bd = await pg.evaluate(uid => {
      const t = document.querySelector(`.stage [data-seat="${uid}"]`), v = t?.querySelector('video'), b = t?.querySelector('.tl-linked');
      if (!t || !v?.videoWidth || !b) return null;
      const vr = v.getBoundingClientRect(), k = Math.min(vr.width / v.videoWidth, vr.height / v.videoHeight), pw = v.videoWidth * k, ph = v.videoHeight * k;
      const x0 = vr.left + (vr.width - pw) / 2, y0 = vr.top + (vr.height - ph) / 2;
      const face = { left: x0 + 0.25 * pw, right: x0 + 0.75 * pw, top: y0 + 0.16 * ph, bottom: y0 + 0.66 * ph };
      const r = b.getBoundingClientRect(), T = t.getBoundingClientRect();
      const hit = (p, q) => p.left < q.right - 1 && p.right > q.left + 1 && p.top < q.bottom - 1 && p.bottom > q.top + 1;
      return { shown: r.width > 0 && r.height > 0 && getComputedStyle(b).display !== 'none', face: hit(r, face), inside: r.left >= T.left - 1 && r.right <= T.right + 1 && r.top >= T.top - 1 && r.bottom <= T.bottom + 1,
        at: `${Math.round(r.left - T.left)},${Math.round(r.top - T.top)} ${Math.round(r.width)}×${Math.round(r.height)} in ${Math.round(T.width)}×${Math.round(T.height)}` };
    }, B.uid);
    ok(bd && bd.shown && !bd.face && bd.inside, `${who}: Chris's CO-HOST LIVE badge is shown in his camera's top corner, above his face (${bd?.at})`);
  }
  const r1a = await roomDoc(A.uid), r1b = await roomDoc(B.uid);
  ok(!r1a.battleId && !r1b.battleId && await noBattleUi(VA.page) && await noBattleUi(VB.page), 'no battle started, no timer or scores anywhere');
  ok(await modeOf(VA.page) === 'cohost' && await modeOf(VB.page) === 'cohost', 'both lives are in co-hosting mode');
  let hv = await until(async () => { const x = await hearing(VA.page, B.uid, B.uid); return x.ok && x; }, 20000, 500);
  ok(hv, `Anna's viewer hears and sees Chris (${hv?.why})`);
  const linkConnVA = hv?.b;
  let hb = await until(async () => { const x = await hearing(VB.page, A.uid, A.uid); return x.ok && x; }, 20000, 500);
  ok(hb, `Chris's viewer hears and sees Anna (${hb?.why})`);
  await VA.page.screenshot({ path: `${OUT}/82-linked-viewer-a.png` });
  await VB.page.screenshot({ path: `${OUT}/83-linked-viewer-b.png` });
  await A.page.screenshot({ path: `${OUT}/84-linked-host-a.png` });
  const ga1 = await into(A.page, A.uid, GA.uid);
  ok(ga1.id === gaBase.id && ga1.session === gaBase.session, 'Anna ↔ Gia: same connection as before the link');

  /* ── Layout includes Chris ── */
  await A.page.click('[data-layout-btn]').catch(() => {});
  if (await A.page.evaluate(() => document.querySelector('[data-layout-tray]').hidden)) await A.page.click('[data-layout-btn]');
  await A.page.click('[data-layout-pick="spotlight"]');
  await A.page.click(`[data-spot-pick="${B.uid}"]`);
  await A.page.locator('[data-layout-apply]').click();
  ok(await until(() => VA.page.evaluate(u => document.querySelector('.stage')?.dataset.layout === 'spotlight' && document.querySelector('.stage .tile-live')?.dataset.seat === u, B.uid), 8000), 'Anna puts Chris in the Spotlight layout; her viewers see it');
  await A.page.click('[data-layout-close]').catch(() => {});

  /* ── Battle between the linked lives ── */
  await A.page.click(`[data-link-battle="${B.uid}"]`);
  await A.page.click('[data-duel-pick="60"]'); // the length: 1, 3 or 5 minutes
  (await until(() => B.page.$('[data-accept-battle]:not([disabled])'), 10000))?.click();
  ok(await until(async () => { const a = await roomDoc(A.uid), b = await roomDoc(B.uid); return a.battleId && a.battleId === b.battleId; }, 10000), 'Anna taps Battle on Chris\'s tile, Chris accepts: a battle between the two lives');
  ok(await until(() => VA.page.evaluate(({ a, b }) => { const s = document.querySelector('.stage'), L = s.querySelector('[data-duel-side][data-side="left"]'), R = s.querySelector('[data-duel-side][data-side="right"]'); return s.classList.contains('dueling') && L?.dataset.seat === a && R?.dataset.seat === b && !!R.querySelector(':scope > video:not(.tl-blur)')?.videoWidth; }, { a: A.uid, b: B.uid }), 20000), 'the battle shows on Anna\'s stage: Anna and Chris side by side');
  const during = await into(VA.page, B.uid, B.uid);
  ok(during.count === 1 && during.id === linkConnVA?.id, `the battle reuses the link's connection to Chris (connections into Chris's live: ${during.count})`);
  await until(async () => { const b = await H.adminGet(`battles/${(await roomDoc(A.uid)).battleId}`); return Date.now() > b.startsAt + 500; }, 15000, 300);
  await A.page.click('[data-battle-end]'); await A.page.click('[data-confirm]');
  ok(await until(async () => !(await roomDoc(A.uid)).battleId && !(await roomDoc(B.uid)).battleId, 15000), 'Anna ends the battle');
  ok(await until(async () => (await roomDoc(A.uid)).link?.uid === B.uid && (await roomDoc(B.uid)).link?.uid === A.uid, 5000), 'after the battle the two lives are still linked');
  ok(await until(async () => (await playing(VA.page)).includes(B.uid) && await noBattleUi(VA.page), 15000), 'Anna\'s viewers see Chris on her stage again, no battle UI');
  hv = await until(async () => { const x = await hearing(VA.page, B.uid, B.uid); return x.ok && x; }, 15000, 500);
  ok(hv && hv.b.id === linkConnVA?.id && hv.b.session === linkConnVA?.session, `…on the same connection, still talking (${hv?.why})`);
  const ga2 = await into(A.page, A.uid, GA.uid);
  ok(ga2.id === gaBase.id && ga2.session === gaBase.session, 'Anna ↔ Gia: still the original connection');

  /* ── Chris stops co-hosting ── */
  await B.page.click(`[data-link-end="${A.uid}"]`); await B.page.click('[data-confirm]');
  ok(await until(async () => !(await roomDoc(B.uid)).link && !(await roomDoc(A.uid)).link, 10000), 'Chris stops co-hosting: both lives drop the link');
  ok(await until(async () => { const p = await playing(VA.page); return p.length === 2 && !p.includes(B.uid); }, 15000), 'Anna\'s viewers see Anna and Gia');
  ok(await until(async () => (await playing(VB.page)).length === 1, 15000), 'Chris\'s viewers see Chris');
  ok((await roomDoc(A.uid)).status === 'live' && (await roomDoc(B.uid)).status === 'live' && !!(await roomDoc(A.uid)).seats[GA.uid], 'both lives carry on; Gia is still on Anna\'s stage');
  ok(await until(async () => (await into(VA.page, B.uid, B.uid)).count === 0, 8000), 'the connection into Chris\'s live is closed on Anna\'s viewer');

  /* ── Linked again; Chris's live ends ── */
  await A.page.click('[data-battle-btn]');
  await A.page.locator(`[data-link-invite="${B.uid}"]:not([disabled])`).click({ timeout: 15000 });
  await A.page.keyboard.press('Escape');
  (await until(() => B.page.$(`[data-link-accept="${A.uid}"]:not([disabled])`), 10000))?.click();
  ok(await until(async () => (await roomDoc(A.uid)).link?.uid === B.uid && (await roomDoc(B.uid)).link?.uid === A.uid, 10000) && await until(async () => (await playing(VA.page)).includes(B.uid), 30000), 'linked again');
  await B.page.click('[data-end-live]'); await B.page.click('[data-confirm]');
  ok(await until(async () => (await roomDoc(B.uid)).status === 'ended', 10000), 'Chris ends his live');
  ok(await until(async () => !(await roomDoc(A.uid)).link, 10000) && (await roomDoc(A.uid)).status === 'live', 'Anna\'s live drops the link by itself and carries on');
  ok(await until(async () => { const p = await playing(VA.page); return p.length === 2 && p.includes(GA.uid); }, 15000), 'Anna\'s viewers see Anna and Gia');
  const ga3 = await into(A.page, A.uid, GA.uid);
  ok(ga3.id === gaBase.id && ga3.session === gaBase.session, 'Anna ↔ Gia: the original connection through everything');

  /* ── Rules ── */
  const tryIt = (page, fn, arg) => page.evaluate(async ({ fn, arg }) => {
    const { db } = await import('/legends/js/core/firebase.js'); const F = await import('/legends/js/core/fb.js');
    try { await new Function('db', 'F', 'arg', `return (${fn})(db, F, arg)`)(db, F, arg); return 'WROTE'; } catch (e) { return e.code || e.message; }
  }, { fn: fn.toString(), arg });
  const viewerInvites = await tryIt(VA.page, (db, F, a) => F.setDoc(F.doc(db, 'liveRooms', a.h, 'links', a.me), { from: a.me, name: 'x', avatar: '', status: 'pending', createdAt: F.serverTimestamp() }), { h: A.uid, me: VA.uid });
  ok(viewerInvites === 'permission-denied', `someone who isn't live can't send a co-host invite (${viewerInvites})`);
  if (await until(() => B.page.$('[data-replay-discard]'), 5000)) { await B.page.click('[data-replay-discard]'); await B.page.click('[data-confirm]').catch(() => {}); await wait(500); }
  await goLive(B, 'Chris again');
  await B.page.evaluate(async t => (await import('/legends/js/services/live.js')).sendLinkInvite(t), { hostId: A.uid, hostName: A.name, hostAvatar: '' });
  const selfAccept = await tryIt(B.page, (db, F, a) => F.updateDoc(F.doc(db, 'liveRooms', a.h, 'links', a.me), { status: 'accepted' }), { h: A.uid, me: B.uid });
  ok(selfAccept === 'permission-denied', `the inviting host can't accept their own invite (${selfAccept})`);
  const otherAccepts = await tryIt(VA.page, (db, F, a) => F.updateDoc(F.doc(db, 'liveRooms', a.h, 'links', a.from), { status: 'accepted' }), { h: A.uid, from: B.uid });
  ok(otherAccepts === 'permission-denied', `a viewer can't accept it either (${otherAccepts})`);

  await A.page.click('[data-end-live]'); await A.page.click('[data-confirm]');
  ok(await until(async () => (await roomDoc(A.uid)).status === 'ended'), 'Anna ends her live');
  const errs = all.flatMap(u => u.page.errors).filter(e => !/favicon|Failed to load resource|WebSocket|websocket|ICE|could not|NotAllowedError|permission-denied|PERMISSION_DENIED|Missing or insufficient/i.test(e));
  ok(errs.length === 0, `no page errors (${errs.length})`);
  if (errs.length) console.log([...new Set(errs)].slice(0, 12).join('\n---\n'));
  console.log(`\n${passes} passed, ${fails} failed`);
  await browser.close();
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

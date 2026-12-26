/**
 * e2e-live.cjs — phone-to-phone live streaming (WebRTC mesh) against the emulators + local Worker.
 * Host goes live → 5 viewers → chat / flames / gift → 6-person stage (request + invites)
 * → moderation (mute / remove) → second host → Live Battle scored by taps only (a gift is paid
 * and shown but adds no points; last-second taps count) → winner by taps → end live.
 */
const H = require('./harness.cjs');
const path = require('path');
const OUT = path.join(__dirname, 'output');
let fails = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 10000, step = 300) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(step); } return null; }
// DEBUG_PC=1 prints every phone's connections, stages and the signaling state when a video check fails.
const pcInfo = async page => { if (!process.env.DEBUG_PC) return; console.log((await page.evaluate(async () => Promise.all((window.__pcs || []).filter(x => x.pc.connectionState !== 'closed').map(async ({ pc, rec }) => {
  const inb = []; (await pc.getStats()).forEach(r => { if (r.type === 'inbound-rtp') inb.push(`${r.kind}:${r.packetsReceived}`); });
  return `${(pc.peerUid || '?').slice(0, 4)} ${pc.connectionState}/${pc.signalingState} tx=[${pc.getTransceivers().map(t => `${t.mid}:${t.currentDirection}:${t.receiver.track?.kind}:${t.receiver.track?.muted ? 'M' : 'u'}`).join(' ')}] in=[${inb}] :: ${rec.log.join(',')}`;
})))).join('\n'));
};
const tileInfo = page => page.evaluate(() => [...document.querySelectorAll('.stage .tile-live')].map(t => { const v = t.querySelector('video'); return `${t.dataset.seat.slice(0, 4)}:${v ? `rs${v.readyState}/w${v.videoWidth}/p${v.paused ? 0 : 1}` : t.innerText.replace(/\n/g, ' ').slice(0, 30)}`; }).join(' | '));
// A camera box's picture (not the blurred copy behind a picture shown whole); duels use the same stage.
const videosPlaying = page => page.evaluate(() => [...document.querySelectorAll('.stage .tile-live > video:not(.tl-blur)')].filter(v => v.readyState >= 2 && v.videoWidth > 0).length);

(async () => {
  await H.resetEmulators();
  const browser = await H.launch();
  const vp = { width: 400, height: 760 };
  const names = [['Hal Storm', 'halstorm'], ['Ivy Blaze', 'ivyblaze'], ['Vee One', 'veeone'], ['Vee Two', 'veetwo'], ['Vee Three', 'veethree'], ['Vee Four', 'veefour'], ['Vee Five', 'veefive']];
  const U = [];
  for (const [n, u] of names) {
    const x = await H.newUser(browser, { name: u, viewport: vp });
    if (process.env.DEBUG_PC) await x.page.addInitScript(() => {
      window.__pcs = []; const O = window.RTCPeerConnection;
      window.RTCPeerConnection = class extends O { constructor(...a) { super(...a); const rec = { log: [] }; window.__pcs.push({ pc: this, rec });
        this.addEventListener('signalingstatechange', () => rec.log.push(this.signalingState)); this.addEventListener('negotiationneeded', () => rec.log.push('nn'));
        this.addEventListener('icecandidate', e => rec.log.push(e.candidate ? 'c' : 'c-end')); this.addEventListener('icegatheringstatechange', () => rec.log.push('g:' + this.iceGatheringState));
        const aic = this.addIceCandidate.bind(this); this.addIceCandidate = async (x) => { try { const r = await aic(x); rec.log.push('+ice'); return r; } catch (e) { rec.log.push('+iceERR'); throw e; } }; } };
    });
    if (process.env.DEBUG_PC) { x.page.warns = []; x.page.on('console', m => { if (/mesh|stage|\[live\]/.test(m.text())) x.page.warns.push(m.text().slice(0, 160)); }); }
    await H.register(x.page, { name: n, username: u, email: `${u}@test.dev` });
    x.uid = await H.uidOf(x.page); x.name = n; U.push(x);
  }
  const [host, host2, ...V] = U;
  async function dumpAll() {
    if (!process.env.DEBUG_PC) return;
      for (const x of [host, ...V]) { console.log(`--- ${x.name} (${x.uid.slice(0, 4)}) pcs`); await pcInfo(x.page); console.log('   warnings:', (x.page.warns || []).slice(-8).join(' || '));
        console.log('   stages:', await x.page.evaluate(() => (window.__legendsStages || []).map(st => `${st.session?.slice(0, 4)} active=${st.active} pub=${st.publishing} busy=${st._busy} early=${st.early.length} conns=${st.conns.size} local=${!!st.local.video}`).join(' | '))); }
      const mesh = await fetch(`http://127.0.0.1:9000/legendsMesh/${host.uid}.json?ns=shadow-nexus-wave-default-rtdb`, { headers: { Authorization: 'Bearer owner' } }).then(r => r.json());
      console.log('   presence:', Object.entries(mesh.peers || {}).map(([u, p]) => `${u.slice(0, 4)}:${p.session.slice(0, 4)}:${p.publish ? 'pub' : 'view'}`).join(' '));
      console.log('   undelivered:', Object.entries(mesh.signals || {}).map(([to, l]) => `${to.slice(0, 4)}←${Object.values(l).map(m => m.from.slice(0, 4) + ':' + m.type).join(',')}`).join(' | '));
      console.log('   seats:', Object.keys((await H.adminGet(`liveRooms/${host.uid}`)).seats || {}).map(u => u.slice(0, 4)).join(' '));
      }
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

  // ── Signaling rules (Realtime Database): no impersonation, no reading others' inboxes ──
  const rules = await V[2].page.evaluate(async ({ hostUid, other }) => {
    const { rtdb } = await import('/legends/js/core/firebase.js');
    const { dbRef, dbSet, dbPush, dbRemove, onValue } = await import('/legends/js/core/fb.js');
    const tryIt = p => p.then(() => 'ok', e => (/permission/i.test(e.message) ? 'denied' : e.message));
    const read = path => new Promise(res => { const u = onValue(dbRef(rtdb, path), () => { u(); res('ok'); }, e => res(/permission/i.test(e.message) ? 'denied' : e.message)); });
    const base = `legendsMesh/${hostUid}`;
    const sig = from => ({ from, fs: 'x', ts: 'y', type: 'ice', data: '""', t: Date.now() });
    return {
      fakePresence: await tryIt(dbSet(dbRef(rtdb, `${base}/peers/${other}`), { session: 's', publish: true, ts: 1 })),
      readOthersInbox: await read(`${base}/signals/${other}`),
      spoofFrom: await tryIt(dbPush(dbRef(rtdb, `${base}/signals/${other}`), sig(other))),
      validSignal: await tryIt(dbPush(dbRef(rtdb, `${base}/signals/${other}`), sig((await import('/legends/js/core/firebase.js')).auth.currentUser.uid))),
      wipeOthersInbox: await tryIt(dbRemove(dbRef(rtdb, `${base}/signals/${other}`))),
    };
  }, { hostUid: host.uid, other: V[3].uid });
  ok(rules.fakePresence === 'denied', `can't announce presence as someone else (${rules.fakePresence})`);
  ok(rules.readOthersInbox === 'denied', `can't read another user's signaling inbox (${rules.readOthersInbox})`);
  ok(rules.spoofFrom === 'denied', `can't send signals as someone else (${rules.spoofFrom})`);
  ok(rules.validSignal === 'ok', `can send signals as yourself (${rules.validSignal})`);
  ok(rules.wipeOthersInbox === 'denied', `can't delete another user's inbox (${rules.wipeOthersInbox})`);

  // ── Video capacity: first MAX_VIDEO_VIEWERS viewers (by join time) get video ──
  const cap = await V[2].page.evaluate(async () => {
    const { LiveStage, MAX_VIDEO_VIEWERS: N } = await import('/legends/js/services/media.js');
    const peers = new Map([['h', { publish: true, ts: 0, session: 'a' }], ...Array.from({ length: N + 1 }, (_, i) => [`v${String(i).padStart(2, '0')}`, { publish: false, ts: i + 1, session: 'x' }])]);
    const as = (me, publishing = false) => Object.assign(new LiveStage(), { host: 'h', me, peers, publishing });
    const last = `v${String(N).padStart(2, '0')}`, prev = `v${String(N - 1).padStart(2, '0')}`;
    return { N, lastGets: as(last).wanted('h'), prevGets: as(prev).wanted('h'), hostToLast: as('h', true).wanted(last), hostToFirst: as('h', true).wanted('v00'), viewerToViewer: as('v00').wanted('v01') };
  });
  ok(cap.prevGets && cap.hostToFirst && !cap.lastGets && !cap.hostToLast && !cap.viewerToViewer, `video limited to ${cap.N} viewers; viewers never connect to each other (${JSON.stringify(cap)})`);

  // ── A modified app pretending to be on stage (no seat) is ignored by every phone ──
  await host2.page.evaluate(async hostUid => {
    const { LiveStage } = await import('/legends/js/services/media.js');
    window.__rogue = new LiveStage({ policy: { isPublisher: () => true } }); // claims it may publish
    await window.__rogue.connect(`legends_${hostUid}`, { publish: true });
  }, host.uid);
  await wait(6000);
  const rogueSeen = await Promise.all([host.page, V[4].page].map(p => p.evaluate(uid => !!document.querySelector(`[data-seat="${uid}"]`), host2.uid)));
  ok(rogueSeen.every(x => !x), `unseated "publisher" is not shown (host ${rogueSeen[0]}, viewer ${rogueSeen[1]})`);
  ok((await videosPlaying(V[4].page)) === 1, 'viewer still sees only the host');
  await host2.page.evaluate(() => window.__rogue.disconnect());

  // chat + flames
  await V[0].page.fill('#liveChatInput', 'Hello from the shadows');
  await V[0].page.keyboard.press('Enter');
  ok(await until(() => host.page.evaluate(() => document.querySelector('.room-chat').innerText.includes('Hello from the shadows'))), 'host sees chat');
  for (let i = 0; i < 4; i++) await V[1].page.click('.stage .tile-live', { position: { x: 60, y: 90 } });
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
  ok(await until(async () => (await videosPlaying(host.page)) >= 2, 40000), 'request accepted → 2 on stage');
  if ((await videosPlaying(host.page)) < 2) { console.log('   host tiles:', await tileInfo(host.page)); await dumpAll(); }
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
  // Phone-to-phone: every publisher encodes one copy per receiver, so with 7 browsers on one
  // test machine (~36 encodes) video can take a while to start. Report how long it took.
  const t6 = Date.now();
  const six = await until(async () => (await videosPlaying(V[2].page)) === 6 && 6, 60000);
  console.log(`   (6 videos on a guest after ${Math.round((Date.now() - t6) / 1000)} s)`);
  ok(six === 6, `guest sees 6 live videos (${await videosPlaying(V[2].page)})`);
  if (six !== 6) {
    console.log('   V2 tiles:', await tileInfo(V[2].page)); await pcInfo(V[2].page); console.log('   uids:', U.map(u => u.name + '=' + u.uid.slice(0, 4)).join(' '));
    await dumpAll();
  }
  ok(await until(async () => (await videosPlaying(host.page)) === 6, 60000), 'host sees 6 live videos');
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

  // moderation: force-mute V1 — every phone stops playing V1's audio
  const audioFrom = (page, uid) => page.evaluate(() => [...document.querySelectorAll('audio')].filter(a => a.srcObject && a.srcObject.getAudioTracks().some(t => t.readyState === 'live')).length);
  const audioBefore = await audioFrom(V[2].page);
  await host.page.click(`[data-manage="${V[1].uid}"]`); // corner button on the tile
  await host.page.click('.action-item >> text=Mute microphone');
  ok(await until(async () => (await H.adminGet(`liveRooms/${host.uid}`)).seats[V[1].uid].forceMuted === true), 'guest force-muted flag');
  ok(await until(async () => (await audioFrom(V[2].page)) === audioBefore - 1, 8000), `other phones stop playing the muted guest (${audioBefore} → ${await audioFrom(V[2].page)})`);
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
  ok(await until(async () => (await videosPlaying(V[3].page)) >= 4, 40000), 'removed guest is back to watching');
  if ((await videosPlaying(V[3].page)) < 4) { console.log('   V3 tiles:', await tileInfo(V[3].page)); console.log('   uids:', U.map(u => u.name + '=' + u.uid.slice(0, 4)).join(' ')); await dumpAll(); }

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
  ok(await until(async () => (await videosPlaying(V[3].page)) >= 2, 40000), 'the duel shows both hosts on the stage');
  const guestsNow = Object.keys((await H.adminGet(`liveRooms/${host.uid}`)).seats || {}).length;
  ok(await until(() => V[3].page.evaluate(n => [...document.querySelectorAll('.stage [data-duel-guest] > video:not(.tl-blur)')].filter(v => v.readyState >= 2 && v.videoWidth > 0).length === n, guestsNow), 30000), `this live's ${guestsNow} co-hosts stay on screen during the duel`);
  if ((await videosPlaying(V[3].page)) < 2) { console.log('   uids:', U.map(u => u.name + '=' + u.uid.slice(0, 4)).join(' ')); await dumpAll(); }
  await until(() => V[3].page.evaluate(() => !document.querySelector('[data-countdown]')), 10000);
  await V[3].page.screenshot({ path: `${OUT}/25-battle-viewer.png` });
  // Taps are the only score: each tap is exactly one point for its side.
  for (let i = 0; i < 6; i++) { await V[3].page.click('[data-battle-flame="A"]'); await wait(60); }
  for (let i = 0; i < 2; i++) { await V[4].page.click('[data-battle-flame="B"]'); await wait(60); }
  ok(await until(async () => { const b = await H.adminGet(`battles/${battleId}`); return b.scoreA === 6 && b.scoreB === 2; }), 'each tap adds exactly one point to its side (6 taps → 6, 2 taps → 2)');
  const barText = p => p.evaluate(() => [document.querySelector('.battle-bar .bb-a')?.textContent, document.querySelector('.battle-bar .bb-b')?.textContent].join('–'));
  ok(await until(async () => (await barText(host.page)) === '6–2' && (await barText(host2.page)) === '2–6' && (await barText(V[3].page)) === '6–2'), `both lives and their viewers see the tap totals live (${await barText(host.page)} / ${await barText(host2.page)})`);
  // A burst of 30 taps at once: more than one write may carry (25), the rest goes in the next one.
  await V[3].page.evaluate(() => { const b = document.querySelector('[data-battle-flame="A"]'); for (let i = 0; i < 30; i++) b.click(); });
  ok(await until(async () => (await H.adminGet(`battles/${battleId}`)).scoreA === 36, 10000), `a burst of 30 taps counts 30, none dropped (side A ${(await H.adminGet(`battles/${battleId}`)).scoreA}, expected 36)`);
  // A big gift to the trailing side: paid, animated and shown, but no points.
  const coinsBefore = (await H.adminGet(`wallets/${V[4].uid}`)).shadowCoins;
  await host.page.evaluate(() => { window.__fx = []; new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => n.nodeType === 1 && n.dataset.giftFx && window.__fx.push(n.dataset.giftFx)))).observe(document.body, { childList: true }); });
  await V[4].page.click('[data-battle-gift="B"]');
  await V[4].page.waitForSelector('.gift-item');
  const footNote = await V[4].page.evaluate(() => [...document.querySelectorAll('.sheet p.tiny.muted')].map(p => p.textContent).join(' '));
  ok(footNote.includes('Gifts don\'t change the battle score: only taps do.'), `the gift panel says gifts don't change the battle score ("${footNote}")`);
  await V[4].page.click('[data-gift="blue_flame"]');
  await V[4].page.click('[data-send-gift]');
  ok(await until(async () => (await H.adminGet(`wallets/${V[4].uid}`)).shadowCoins === coinsBefore - 50), `the battle gift is still paid (${coinsBefore} → ${coinsBefore - 50})`);
  const giftTx = await until(async () => (await H.adminList('giftTransactions')).find(t => t.battleId === battleId && t.senderId === V[4].uid));
  ok(giftTx && giftTx.coinAmount === 50 && giftTx.side === 'B' && giftTx.recipientId === host2.uid, 'the battle gift transaction is recorded (50 coins to side B)');
  ok(await until(async () => (await H.adminList(`liveRooms/${host.uid}/liveMessages`)).some(m => m.type === 'gift' && m.giftId === 'blue_flame') && (await H.adminList(`liveRooms/${host2.uid}/liveMessages`)).some(m => m.type === 'gift' && m.giftId === 'blue_flame')), 'the gift line shows in both battling lives');
  ok(await until(() => host.page.evaluate(() => window.__fx.includes('blue_flame')), 8000), 'the gift animation plays in the other live');
  await wait(2500);
  const afterGift = await H.adminGet(`battles/${battleId}`);
  ok(afterGift.scoreA === 36 && afterGift.scoreB === 2, `the gift doesn't change the score (${afterGift.scoreA}–${afterGift.scoreB}, still 36–2)`);
  ok((await barText(host.page)) === '36–2', 'the score bar still shows the taps only');
  await host.page.screenshot({ path: `${OUT}/26-battle-host.png` });
  // Taps in the very last second still count: they are sent after the end, and the winner waits for them.
  const late = await V[3].page.evaluate(async endsAt => {
    while (Date.now() < endsAt - 700) await new Promise(r => setTimeout(r, 20));
    for (let i = 0; i < 3; i++) document.querySelector('[data-battle-flame="A"]').click();
    return endsAt - Date.now();
  }, afterGift.endsAt);
  // wait for end + winner
  const ended = await until(async () => { const b = await H.adminGet(`battles/${battleId}`); return b.status === 'ended' && b; }, 45000, 1000);
  ok(ended && ended.scoreA === 39 && ended.scoreB === 2, `3 taps ${late} ms before the end still count (final ${ended?.scoreA}–${ended?.scoreB}, expected 39–2)`);
  ok(ended && ended.winner === host.uid, `battle finalised: the side with more taps wins, not the side with the gift (${ended?.winner === host.uid ? 'side A' : ended?.winner})`);
  ok(await until(() => V[3].page.$('[data-winner]'), 8000), 'winner announcement shown');
  const finalPills = await V[3].page.evaluate(() => [...document.querySelectorAll('[data-final-taps]')].map(p => p.textContent).join(' | '));
  ok(/: 39 taps/.test(finalPills) && /: 2 taps/.test(finalPills), `the result shows each side's taps (${finalPills})`);
  await V[3].page.screenshot({ path: `${OUT}/27-battle-winner.png` });
  // The result stays on the live until its host chooses what's next (both lives carry on meanwhile).
  await wait(3000);
  const kept = await H.adminGet(`liveRooms/${host.uid}`);
  ok(kept.battleId === battleId && kept.status === 'live' && (await H.adminGet(`liveRooms/${host2.uid}`)).status === 'live', 'the result stays until the host chooses; both lives carry on');
  ok(await until(() => host.page.$('[data-post-battle] [data-rematch]'), 8000) && !!(await host.page.$('[data-hang-out]')) && !!(await host.page.$('[data-end-cohost]')), 'the host gets Battle again / Keep hanging out / End co-hosting');
  await host.page.click('[data-end-cohost]'); await host.page.click('[data-confirm]');
  ok(await until(async () => { const r = await H.adminGet(`liveRooms/${host.uid}`); return !r.battleId && !r.link; }, 20000), 'room unlinked after battle (End co-hosting)');
  ok(await until(async () => { const r = await H.adminGet(`liveRooms/${host2.uid}`); return !r.battleId && !r.link && r.status === 'live'; }, 20000), 'the other live unlinks too and is still live');
  ok(await until(() => host.page.evaluate(() => !document.querySelector('.stage').classList.contains('hidden')), 10000), 'stage returns after battle');
  ok(Object.keys((await H.adminGet(`liveRooms/${host.uid}`)).seats || {}).length === guestsNow && await until(async () => (await videosPlaying(V[3].page)) === guestsNow + 1, 30000), `after the duel the co-hosts are still on stage and seen (${await videosPlaying(V[3].page)} videos)`);
  await H.go(host.page, '/legend'); // host leaves room screen → live ends
  ok(await until(async () => (await H.adminGet(`liveRooms/${host.uid}`)).status === 'ended'), 'leaving the room ends the live');
  ok(await until(() => V[0].page.evaluate(() => /ended/i.test(document.body.innerText))), 'viewers see live ended');
  const hist = await host.page.evaluate(async uid => (await import('/legends/js/services/battles.js')).battleHistory(uid).then(r => r.record), host.uid);
  ok(hist && hist.wins === 1 && hist.losses === 0, `battle history: the host won on taps (${JSON.stringify(hist)})`);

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

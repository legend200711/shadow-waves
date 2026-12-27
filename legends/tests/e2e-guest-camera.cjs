/**
 * e2e-guest-camera.cjs — the host turns a guest's camera off, and allows it again, against the
 * emulators + local Worker, on real WebRTC video.
 *
 * A host, two guests on their stage and a viewer, each on a phone held upright with a test picture
 * as its camera. Checks that:
 *   · the host can do it from the guest's ⋯ menu and from the Stage sheet (also on a small phone)
 *   · every phone (the host's, the other guest's, a viewer's) stops showing that guest and shows
 *     their photo instead; they are still heard and nobody reconnects
 *   · the guest's own phone sends only black, says what happened and locks the camera button
 *   · the guest can't undo it: not with the button, not by reloading, not in the database, and a
 *     modified app that keeps sending isn't shown
 *   · allowing it again turns nobody's camera on: only the guest does that
 *   · a battle and the live's recording go on, without the guest's picture
 *   · a guest who left while the host's menu was open isn't put back on stage by what the host taps
 *     in it, nor by a change that reaches the room just after they left
 *   · a microphone the host muted stays off on the guest's own phone after a reload
 *   · an app that was open while this version arrived reloads itself when it opens a live
 *
 *   node legends/tests/e2e-guest-camera.cjs   (emulators + static server + worker-dev running)
 */
const H = require('./harness.cjs');
const { feed, launchWith, upright, link, OUT } = require('./stage-check.cjs');
let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); c ? passes++ : fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 10000, step = 150) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(step); } return null; }
const roomDoc = uid => H.adminGet(`liveRooms/${uid}`);

/* ── In every page: note each message shown, and each time a watched box shows a picture ── */
const watchers = () => {
  window.__toasts = []; window.__pictures = 0; window.__watch = null;
  new MutationObserver(ms => {
    for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1 && n.classList?.contains('toast')) window.__toasts.push(n.textContent);
    if (window.__watch && document.querySelector(`.stage [data-seat="${window.__watch}"] > video`)) window.__pictures++;
  }).observe(document, { childList: true, subtree: true });
};
/** One person's camera box as a phone shows it. */
const box = (page, uid) => page.evaluate(uid => {
  const t = document.querySelector(`.stage [data-seat="${uid}"]`); if (!t) return null;
  const v = t.querySelector(':scope > video:not(.tl-blur)'), cam = t.querySelector('.tl-cam');
  return { video: !!v, playing: !!v && v.readyState >= 2 && v.videoWidth > 0 && !v.paused, photo: !!t.querySelector('.tl-ph .av'), note: t.querySelector('.tl-ph .tiny')?.textContent || '', cam: cam?.dataset.camState || 'on', title: cam?.title || '', mic: t.querySelector('.tl-mic')?.dataset.micState || '' };
}, uid);
/** This phone's own side: on stage or not, what it sends, and its two buttons. */
const self = page => page.evaluate(() => {
  const s = (window.__legendsStages || []).filter(x => x.active).at(-1), c = document.querySelector('[data-cam]'), m = document.querySelector('[data-mic]');
  return { onStage: !!document.querySelector('[data-leave-stage]'), publishing: !!s?.publishing, camOn: !!s?.camOn, micOn: !!s?.micOn, camSends: !!s?.local?.video?.enabled, micSends: !!s?.local?.audio?.enabled, camLocked: !!c?.disabled, micLocked: !!m?.disabled };
});
/** Whether a phone plays someone's voice. */
const heard = (page, uid) => page.evaluate(uid => {
  const s = (window.__legendsStages || []).filter(x => x.active).at(-1), t = s?.participants().find(p => p.identity === uid)?.audio?.mediaStreamTrack;
  return !!t && [...document.querySelectorAll('audio')].some(a => !a.paused && a.srcObject?.getAudioTracks().includes(t));
}, uid);
/** Average brightness (0–255) of the picture a phone really receives from someone, shown by its app or not. */
const received = (page, uid) => page.evaluate(async uid => {
  const s = (window.__legendsStages || []).filter(x => x.active).at(-1), c = s?.conns.get(uid), t = c && s.receivedTrack(c, 'video'); if (!t) return null;
  const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.srcObject = new MediaStream([t]); v.play().catch(() => {});
  for (let i = 0; i < 40 && !(v.readyState >= 2 && v.videoWidth); i++) await new Promise(r => setTimeout(r, 50));
  await Promise.race([new Promise(r => v.requestVideoFrameCallback(() => r())), new Promise(r => setTimeout(r, 1200))]);
  const k = Object.assign(document.createElement('canvas'), { width: 36, height: 64 }), g = k.getContext('2d');
  g.drawImage(v, 0, 0, 36, 64); v.srcObject = null;
  const d = g.getImageData(0, 0, 36, 64).data; let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
  return Math.round(sum / (36 * 64 * 3));
}, uid);

(async () => {
  await H.resetEmulators();
  const br = await launchWith(feed('cohost-phone-cam', 360, 640));
  const PHONE = { width: 412, height: 915 }, SMALL = { width: 360, height: 640 };
  const mk = async (name, username) => {
    const x = await H.newUser(br, { name: username, viewport: PHONE });
    await x.ctx.addInitScript(upright); await x.ctx.addInitScript(watchers);
    await H.register(x.page, { name, username, email: `${username}@test.dev` }); x.uid = await H.uidOf(x.page); x.name = name; return x;
  };
  const host = await mk('Hana Host', 'hanacam'), G1 = await mk('Gia Guest', 'giacam'), G2 = await mk('Gus Guest', 'guscam'), V = await mk('Vic Viewer', 'viccam');
  const others = [host, G2, V]; // everyone who watches Gia
  const T = 15000;

  await H.go(host.page, '/go-live');
  await host.page.fill('#liveTitle', 'Camera test');
  await until(() => host.page.evaluate(() => !!document.querySelector('.live-setup video')?.srcObject), 20000); // the button works once the preview is on
  await host.page.click('[data-record-row] label.switch'); // recorded
  await host.page.click('[data-start-live]');
  await host.page.waitForFunction(uid => location.hash === `#/live/${uid}`, host.uid, { timeout: 20000 });
  for (const x of [G1, G2, V]) await H.go(x.page, `/live/${host.uid}`);
  await wait(1200);

  const invite = async g => {
    await host.page.evaluate(async ({ h, g }) => {
      const L = await import('/legends/js/services/live.js'); const { db } = await import('/legends/js/core/firebase.js'); const { doc, getDoc } = await import('/legends/js/core/fb.js');
      const r = await getDoc(doc(db, 'liveRooms', h)); await L.inviteToSeat(h, { uid: g.uid, name: g.name }, L.normalizeRoom(r.id, r.data()));
    }, { h: host.uid, g: { uid: g.uid, name: g.name } });
    (await until(() => g.page.$('[data-accept]')))?.click();
    return until(async () => Number.isInteger((await roomDoc(host.uid)).seats?.[g.uid]?.slot));
  };
  const seat = async uid => (await roomDoc(host.uid)).seats?.[uid];
  const openMenu = uid => host.page.locator(`[data-manage="${uid}"]`).click({ timeout: T });
  const tapEntry = label => host.page.locator('.action-item', { hasText: label }).click({ timeout: T });
  const menuOf = async uid => { await openMenu(uid); const l = await host.page.$$eval('.action-item', els => els.map(e => e.textContent.trim())); return l; };
  const closeMenu = async () => { await host.page.keyboard.press('Escape'); await until(() => host.page.evaluate(() => !document.querySelector('.scrim')), 3000, 50); };
  const told = (page, text) => page.evaluate(t => window.__toasts.some(x => x.includes(t)), text);
  const forget = page => page.evaluate(() => { window.__toasts = []; });
  const dbCam = uid => H.adminGet(`liveRooms/${host.uid}`).then(r => r.seats?.[uid]?.forceCamOff);
  /** On every given phone the box shows a photo, no picture. Resolves to how long each took (ms). */
  const hidden = async (uid, phones, t0 = Date.now()) => {
    const took = await Promise.all(phones.map(async x => (await until(async () => { const b = await box(x.page, uid); return b && !b.video && b.photo && b.cam === 'blocked'; }, 8000, 40)) ? Date.now() - t0 : null));
    return took.every(x => x != null) ? took : null;
  };
  const seen = (uid, phones, ms = 20000) => until(async () => (await Promise.all(phones.map(x => box(x.page, uid)))).every(b => b?.playing && b.cam === 'on'), ms);

  ok(await invite(G1) && await invite(G2), 'two guests join the stage');
  ok(await seen(G1.uid, others, 40000) && await seen(G2.uid, [host, G1, V], 40000), 'every phone shows the pictures of both guests');
  ok(await dbCam(G1.uid) === false, 'a new seat starts with the camera allowed');
  const bright = await received(V.page, G1.uid);
  ok(bright > 60, `the viewer's phone receives Gia's real picture (brightness ${bright} of 255)`);
  const rec = () => host.page.evaluate(async uid => {
    const c = (await import('/legends/js/services/replay-recorder.js')).activeSession()?.recorder?.comp, t = document.querySelector(`.stage [data-seat="${uid}"]`); if (!c || !t) return null;
    c.layout();
    return { inBox: c.items.videos.filter(v => t.contains(v.el)).length, all: c.items.videos.length, texts: c.items.boxes.map(b => b.text).filter(Boolean) };
  }, G1.uid);
  const rec0 = await until(async () => { const r = await rec(); return r?.inBox === 1 && r; });
  ok(rec0?.all === 3, `the live is being recorded, with the three pictures in it (${JSON.stringify(rec0 && { inBox: rec0.inBox, all: rec0.all })})`);

  /* ═════ 1. Off, from the guest's ⋯ menu ═════ */
  const conn0 = { host: await link(host.page, G1.uid), G2: await link(G2.page, G1.uid), V: await link(V.page, G1.uid) };
  const menu = await menuOf(G1.uid);
  ok(menu.indexOf('Turn off camera') === menu.indexOf('Mute microphone') + 1 && menu.includes('Turn off camera'), `the ⋯ menu on the guest's box has "Turn off camera", under the microphone (${menu.join(' · ')})`);
  await wait(300); await host.page.screenshot({ path: `${OUT}/110-guest-camera-menu.png` });
  await tapEntry('Turn off camera');
  const took = await hidden(G1.uid, others);
  ok(!!took, `every phone shows Gia's photo instead of the camera (host after ${took?.[0]} ms, other guest ${took?.[1]} ms, viewer ${took?.[2]} ms)`);
  ok(await dbCam(G1.uid) === true, 'the room keeps it on her seat');
  const b1 = await box(V.page, G1.uid), bh = await box(host.page, G1.uid);
  ok(b1.note === 'Camera off' && bh.note === 'Camera off' && b1.title === 'Camera turned off by the host', `the box says "${b1.note}", with a red camera badge ("${b1.title}")`);
  ok((await box(V.page, G2.uid)).playing && (await box(V.page, host.uid)).playing, 'the host\'s and the other guest\'s pictures carry on');

  // Her own phone
  ok(await until(async () => { const s = await self(G1.page); return s.camLocked && !s.camOn && !s.camSends && s; }), 'her phone switches the camera off and locks the button');
  ok(await told(G1.page, 'The host turned off your camera.'), 'her phone says "The host turned off your camera."');
  const own = await box(G1.page, G1.uid);
  ok(own.note === 'Turned off by the host' && own.photo && !own.video, `her own box says "${own.note}"`);
  const s1 = await self(G1.page);
  ok(s1.onStage && s1.publishing && s1.micOn && s1.micSends && !s1.micLocked, 'she stays on stage and her microphone stays on');
  await G1.page.screenshot({ path: `${OUT}/111-guest-camera-guest.png` });
  await V.page.screenshot({ path: `${OUT}/112-guest-camera-viewer.png` });
  await host.page.screenshot({ path: `${OUT}/113-guest-camera-host.png` });

  // What really goes out, the voice, the connection
  const dark = await until(async () => { const b = await received(V.page, G1.uid); return b != null && b < 8 ? { b } : null; }, 6000);
  ok(!!dark, `no picture leaves her phone: what the viewer's phone receives is black (brightness ${dark?.b}, was ${bright})`);
  const a0 = await link(V.page, G1.uid); await wait(1200); const a1 = await link(V.page, G1.uid);
  ok(await heard(V.page, G1.uid) && await heard(host.page, G1.uid) && a1.aIn > a0.aIn && b1.mic === 'on', `she is still heard by the host and the viewer (sound still arriving: ${a1.aIn - a0.aIn} bytes in 1.2 s)`);
  const kept = { host: await link(host.page, G1.uid), G2: await link(G2.page, G1.uid), V: a1 };
  ok(Object.keys(conn0).every(k => conn0[k].id && conn0[k].id === kept[k].id && kept[k].state === 'connected'), 'nobody reconnected: the same connections as before');
  const rec1 = await rec();
  ok(rec1?.inBox === 0 && rec1.all === 2 && rec1.texts.includes('Camera off'), `the recording has no picture of her while it is off, only her photo and "Camera off" (${rec1?.all} pictures)`);

  /* ═════ 2. The guest can't undo it ═════ */
  await G1.page.evaluate(() => document.querySelector('[data-cam]').click());
  const tries = await G1.page.evaluate(async ({ h, me }) => {
    const s = window.__legendsStages.filter(x => x.active).at(-1); await s.setCam(true); // the button's own call, as if it weren't locked
    const { db } = await import('/legends/js/core/firebase.js'); const { doc, updateDoc } = await import('/legends/js/core/fb.js');
    const attempt = async d => { try { await updateDoc(doc(db, 'liveRooms', h), d); return 'WROTE'; } catch (e) { return e.code; } };
    return [s.camOn, await attempt({ [`seats.${me}.forceCamOff`]: false }), await attempt({ [`seats.${me}`]: { name: 'Gia Guest', avatar: '', slot: 1, joinedAt: 1, forceMuted: false, forceCamOff: false } })];
  }, { h: host.uid, me: G1.uid });
  ok(tries[0] === false && !(await self(G1.page)).camSends, 'tapping the locked button does nothing');
  ok(tries[1] === 'permission-denied' && tries[2] === 'permission-denied', `the database refuses the guest's own changes to it (${tries.slice(1).join(', ')})`);
  await G1.page.evaluate(() => { const s = window.__legendsStages.filter(x => x.active).at(-1); s.policy.isCamOff = () => false; s.setCam(true); s.setCam = () => {}; });
  const sent = await until(async () => { const b = await received(V.page, G1.uid); return b > 60 && b; }, 8000);
  await wait(800);
  const boxes = await Promise.all(others.map(x => box(x.page, G1.uid)));
  ok(sent > 60 && boxes.every(b => !b.video && b.photo && b.cam === 'blocked'), `a modified app that keeps sending its picture (brightness ${sent} arrives) isn't shown on any phone`);

  /* ═════ 3. …nor by reloading. Muted as well, to check both ═════ */
  await openMenu(G1.uid); await tapEntry('Mute microphone');
  ok(await until(async () => (await self(G1.page)).micLocked && !(await heard(V.page, G1.uid))), 'the host mutes her too');
  for (const x of others) await x.page.evaluate(uid => { window.__pictures = 0; window.__watch = uid; }, G1.uid);
  await G1.page.reload();
  const back = await until(async () => { const s = await self(G1.page); return s.onStage && s.publishing && s; }, 25000);
  ok(back && !back.camOn && !back.camSends && back.camLocked, `she reloads the page: back on stage with the camera off (${JSON.stringify(back)})`);
  ok(back && !back.micOn && !back.micSends && back.micLocked, 'her microphone, muted by the host, is off on her own phone too');
  ok(await until(async () => await told(G1.page, 'The host turned off your camera.') && await told(G1.page, 'The host muted your microphone.'), 4000), 'her phone says so again after the reload');
  const re = await until(async () => { const k = await link(V.page, G1.uid); return k?.id && k.id !== kept.V.id && k.state === 'connected' && k; }, 25000);
  ok(!!re, 'the other phones are connected to her again');
  await wait(1500);
  const flashes = await Promise.all(others.map(x => x.page.evaluate(() => window.__pictures)));
  ok(flashes.every(n => n === 0) && (await hidden(G1.uid, others)), `her picture wasn't shown on any phone, not even for a moment (${flashes.join(', ')})`);
  const dark2 = await received(V.page, G1.uid);
  ok(dark2 != null && dark2 < 8, `and her phone sends only black (brightness ${dark2})`);

  /* ═════ 4. Allowed again, from the Stage sheet: only she can turn it on ═════ */
  await host.page.setViewportSize(SMALL);
  await host.page.locator('[data-invite]').click({ timeout: T });
  const row = `[data-guest="${G1.uid}"]`;
  await host.page.locator(`${row} [data-guest-cam]`).waitFor({ timeout: T });
  const list = await host.page.$$eval(`[data-guest]`, els => els.map(e => ({ sub: e.querySelector('.sub').textContent, buttons: [...e.querySelectorAll('button')].map(b => b.textContent) })));
  ok(/muted by you · camera off by you/.test(list[0].sub) && list[0].buttons.join('|') === 'Unmute|Allow camera|Remove', `the Stage sheet: "${list[0].sub}" with ${list[0].buttons.join(', ')}`);
  ok(/^Position \d$/.test(list[1].sub) && list[1].buttons.join('|') === 'Mute|Turn off camera|Remove', `the other guest: "${list[1].sub}" with ${list[1].buttons.join(', ')}`);
  /** The rows of the sheet on this screen: everything inside the row, nothing on top of anything, names whole. */
  const rowsFit = () => host.page.evaluate(() => {
    const bad = [], sheet = document.querySelector('.sheet').getBoundingClientRect();
    for (const r of document.querySelectorAll('[data-guest]')) {
      const R = r.getBoundingClientRect(), parts = [r.querySelector('.av'), r.querySelector('.meta'), ...r.querySelectorAll('button')].map(e => [e.textContent.trim().slice(0, 18) || 'photo', e.getBoundingClientRect()]);
      for (const [n, q] of parts) if (q.left < Math.max(0, sheet.left) || q.right > Math.min(innerWidth, sheet.right) || q.top < R.top - 1 || q.bottom > R.bottom + 1) bad.push(`${n} sticks out`);
      parts.forEach(([n, a], i) => parts.slice(i + 1).forEach(([m, b]) => { if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) bad.push(`${n} over ${m}`); }));
      const name = r.querySelector('.name'), sub = r.querySelector('.sub');
      if (name.scrollWidth > name.clientWidth + 1 || sub.scrollWidth > sub.clientWidth + 1) bad.push(`text cut: ${name.textContent}`);
      for (const b of r.querySelectorAll('button')) if (b.scrollWidth > b.clientWidth + 1 || b.getBoundingClientRect().height > 34) bad.push(`button text cut or wrapped: ${b.textContent}`);
    }
    return bad;
  });
  for (const [label, size] of [['small phone (360 px wide)', SMALL], ['Android phone (412 px)', PHONE], ['desktop (1280 px)', { width: 1280, height: 800 }]]) {
    await host.page.setViewportSize(size); await wait(350);
    const bad = await rowsFit();
    ok(!bad.length, `the sheet's rows fit on a ${label}${bad.length ? ': ' + bad.join('; ') : ''}`);
    await host.page.screenshot({ path: `${OUT}/114-guest-camera-sheet-${size.width}.png` });
  }
  await host.page.setViewportSize(PHONE);
  await forget(host.page); await forget(G1.page);
  await host.page.locator(`${row} [data-guest-cam]`).click({ timeout: T });
  ok(await until(async () => await dbCam(G1.uid) === false), 'the host taps "Allow camera"');
  ok(await until(async () => await told(host.page, 'Gia Guest can turn their camera on again.') && await told(G1.page, 'You can turn your camera on again.')), 'the host and Gia are both told that she can turn it on again');
  ok(await until(async () => { const s = await self(G1.page); return !s.camLocked && s.micLocked; }), 'her camera button is unlocked (her microphone, still muted, isn\'t)');
  await wait(2500);
  const still = await self(G1.page), nb = await Promise.all(others.map(x => box(x.page, G1.uid)));
  ok(!still.camOn && !still.camSends && nb.every(b => !b.video && b.cam === 'off') && (await box(G1.page, G1.uid)).note === 'Camera off', 'allowing it doesn\'t turn her camera on: still off on every phone');
  await G1.page.click('[data-cam]');
  ok(await seen(G1.uid, others), 'she turns it on herself: every phone shows her picture again');
  const v0 = await link(V.page, G1.uid); await wait(1000); const v1 = await link(V.page, G1.uid), lit = await received(V.page, G1.uid);
  ok(v1.vIn > v0.vIn && lit > 60 && v1.id === re.id, `it is her live picture (brightness ${lit}, still arriving), on the same connection`);
  ok(await until(async () => (await host.page.textContent(`${row} [data-guest-cam]`)) === 'Turn off camera'), 'the sheet offers "Turn off camera" again');

  /* ═════ 5. Off from the sheet, during a battle ═════ */
  await closeMenu();
  const battleId = await host.page.evaluate(async ({ h, g }) => {
    const SB = await import('/legends/js/services/battle-session.js');
    return SB.startStageBattle({ hostUid: h, format: '1v1', teamOf: { [h]: 't0', [g]: 't1' }, people: [{ uid: h, name: 'Hana Host', avatar: '' }, { uid: g, name: 'Gia Guest', avatar: '' }], durationSec: 60 });
  }, { h: host.uid, g: G1.uid });
  const battle = () => H.adminGet(`battles/${battleId}`);
  await until(async () => Date.now() > (await battle()).startsAt + 400);
  ok(await until(() => V.page.evaluate(id => !document.querySelector('[data-countdown]') && !!document.querySelector(`.sb-hud[data-stage-battle="${id}"]:not(.hidden)`), battleId)), 'a battle runs between the host and Gia');
  await host.page.locator('[data-invite]').click({ timeout: T });
  await host.page.locator(`${row} [data-guest-cam]`).click({ timeout: T });
  ok(!!(await hidden(G1.uid, others)), 'the host turns her camera off from the Stage sheet, mid-battle: gone on every phone');
  await closeMenu();
  for (let i = 0; i < 3; i++) { await V.page.click(`[data-stage-flame="${G1.uid}"]`); await wait(80); }
  const pts = await until(async () => { const b = await battle(); return b.points?.[G1.uid] === 3 && b; });
  ok(pts?.status === 'active' && pts.endsAt > Date.now(), 'the battle goes on and taps for her still count (3 taps, 3 points)');
  await V.page.screenshot({ path: `${OUT}/115-guest-camera-battle.png` });
  const inBattle = await menuOf(G1.uid);
  ok(inBattle.includes('Allow camera'), 'her ⋯ menu offers "Allow camera", also in a battle');
  await closeMenu();
  await host.page.click('[data-stage-battle-end]'); await host.page.click('[data-confirm]');
  ok(await until(async () => !(await roomDoc(host.uid)).battleId) && (await seat(G1.uid)).forceCamOff === true && !!(await hidden(G1.uid, others)), 'after the battle she is still on stage, her camera still off');

  /* ═════ 6. Leaving: nobody is put back on stage by what the host taps ═════ */
  const gone = async g => { await g.page.click('[data-leave-stage]'); return until(async () => !(await roomDoc(host.uid)).seats?.[g.uid] && !(await self(g.page)).onStage); };
  for (const label of ['Turn off camera', 'Mute microphone']) {
    if (!Number.isInteger((await seat(G2.uid))?.slot)) { ok(await invite(G2), 'Gus joins the stage again'); await until(async () => (await self(G2.page)).publishing, 20000); }
    await openMenu(G2.uid);
    await gone(G2); await forget(host.page);
    await tapEntry(label); await wait(2000);
    const s = await self(G2.page);
    ok(!(await seat(G2.uid)) && !s.onStage && !s.publishing, `Gus leaves while his menu is open, the host taps "${label}": he stays off the stage, camera and microphone off`);
    ok(await told(host.page, 'Gus Guest is no longer on stage.'), 'the host is told that he is no longer on stage');
  }
  // The host's change reaches the room just after he left: what is left on his seat isn't a seat.
  await host.page.evaluate(async ({ h, g }) => (await import('/legends/js/services/live.js')).setGuestCamOff(h, g, true), { h: host.uid, g: G2.uid });
  await wait(2500);
  const half = await seat(G2.uid), sg = await self(G2.page);
  ok(half && !('slot' in half) && !sg.onStage && !sg.publishing && !(await box(V.page, G2.uid)) && !(await box(host.page, G2.uid)), `a change that arrives just after he left (${JSON.stringify(half)}) doesn't put him on stage either`);
  ok(await invite(G2) && await until(async () => { const s = await self(G2.page); return s.onStage && s.camOn && s.micOn && !s.camLocked && !s.micLocked; }, 20000), 'invited and accepted again, he gets a normal seat: camera and microphone on, nothing locked');
  // Gia leaves with her camera off and comes back: a new seat starts allowed.
  await gone(G1); await forget(G1.page);
  ok(await invite(G1) && await until(async () => { const s = await self(G1.page); return s.publishing && s.camOn && !s.camLocked && !s.micLocked; }, 20000) && !(await told(G1.page, 'again')), 'Gia leaves and is invited again: a new seat, her camera is on');
  ok(await seen(G1.uid, others, 25000), 'every phone shows her');

  /* ═════ 7. An app that was already open when this version arrived ═════ */
  // It holds the live.js from before (without the camera switch); the live screen is the new one.
  await openMenu(G1.uid); await tapEntry('Turn off camera'); await hidden(G1.uid, others);
  let loads = 0;
  await V.page.route('**/legends/js/services/live.js*', async route => {
    if (++loads > 1) return route.continue();
    const r = await route.fetch(), src = await r.text(), old = src.replace(/^export const setGuestCamOff .*$/m, '');
    if (old === src) throw new Error('setGuestCamOff not found in live.js');
    await route.fulfill({ response: r, body: old });
  });
  await H.go(V.page, '/home'); await V.page.reload(); await until(() => loads === 1, 15000); await wait(1200);
  await H.go(V.page, `/live/${host.uid}`);
  ok(await until(async () => loads === 2 && (await box(V.page, host.uid))?.playing && (await box(V.page, G1.uid))?.cam === 'blocked', 30000), `an app still holding the older files reloads itself once and shows the live, Gia's camera off (${loads} loads)`);
  await V.page.unroute('**/legends/js/services/live.js*');

  const errs = [host, G1, G2, V].flatMap(u => u.page.errors).filter(e => !/favicon|Failed to load resource|WebSocket|websocket|ICE|could not|NotAllowedError|permission-denied|PERMISSION_DENIED|Missing or insufficient|view failed to load|does not provide an export named 'setGuestCamOff'/i.test(e));
  ok(errs.length === 0, `no page errors (${errs.length})`);
  if (errs.length) console.log([...new Set(errs)].slice(0, 12).join('\n---\n'));
  console.log(`\n${passes} passed, ${fails} failed`);
  await br.close();
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

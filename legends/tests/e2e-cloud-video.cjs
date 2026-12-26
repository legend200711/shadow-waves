/**
 * e2e-cloud-video.cjs — live video through Cloudflare Realtime (services/live-cloud.js, worker/rtc-api.js),
 * with a stand-in for Cloudflare (fake-realtime.cjs), the emulators and the local Worker.
 *
 *   1. off: no keys, keys but switched off, or tried on somebody else's lives: phone to phone, Cloudflare not called
 *   2. on: the host's phone sends once, however many watch; picture and sound arrive; a co-host too, both ways
 *   3. an older app in the same live, and a phone that can't get through, still get video phone to phone
 *   4. the 50-viewer limit, kept by the Worker as well as the app
 *   5. who may not: send, watch, or finish somebody else's connection; removed and blocked viewers are cut off
 *   6. the connection breaks, Cloudflare breaks, the switch goes off during a live: the live goes on
 */
const { kit, H, wait, until } = require('./live-mods-kit.cjs');
const { fakeRealtime, keys } = require('./fake-realtime.cjs');
const WORKER = process.env.WORKER_URL || 'http://127.0.0.1:8787', RTDB = 'http://127.0.0.1:9000', NS = 'ns=shadow-nexus-wave-default-rtdb';

(async () => {
  const K = await kit(), { ok, section } = K;
  const cf = await fakeRealtime(K.browser, `${H.APP_URL}offline.html`);
  const [ana, vic, sam, gus] = await Promise.all([['Ana Live', 'analive'], ['Vic View', 'vicview'], ['Sam View', 'samview'], ['Gus Guest', 'gusguest']].map(a => K.mk(...a)));
  globalThis.__people = K.people;
  const sw = (mode, hosts = []) => H.adminSet('siteSettings/liveVideo', { mode, hosts, names: [] });
  const rt = (path, method = 'GET', body) => fetch(`${RTDB}/${path}.json?${NS}`, { method, headers: { Authorization: 'Bearer owner' }, body: body === undefined ? undefined : JSON.stringify(body) }).then(r => r.json());
  const peers = () => rt(`legendsMesh/${ana.uid}/peers`).then(p => p || {});
  const st = x => x.page.evaluate(() => {
    const s = (window.__legendsStages || []).filter(x => x.active).at(-1); if (!s) return null;
    return { sending: s.sending?.id || null, limit: s.limit, full: s.full, conns: Object.fromEntries([...s.conns].map(([u, c]) => [u, `${c.cloud ? 'cloud' : 'phone'}:${c.pc.connectionState}`])) };
  });
  const bytes = (x, uid, kind) => x.page.evaluate(async ([u, k]) => {
    const c = (window.__legendsStages || []).filter(x => x.active).at(-1)?.conns.get(u); if (!c) return -1;
    let n = 0; (await c.pc.getStats()).forEach(r => { if (r.type === 'inbound-rtp' && r.kind === k) n += r.bytesReceived; }); return n;
  }, [uid, kind]);
  const flows = async (x, uid) => { const a = await bytes(x, uid, 'video'), b = await bytes(x, uid, 'audio'); await wait(1200); const c = await bytes(x, uid, 'video'), d = await bytes(x, uid, 'audio'); if (c > a && d > b) return true; console.log(`   picture ${a} → ${c}, sound ${b} → ${d}`); return false; };
  const sees = (x, uid, how, ms = 20000) => until(async () => (await st(x))?.conns[uid] === `${how}:connected` && (await K.playing(x)).includes(uid), ms);
  const ask = (x, op, body) => x.page.evaluate(async ([w, o, b]) => {
    const { auth } = await import('/legends/js/core/firebase.js');
    const r = await fetch(`${w}/legends/rtc/${o}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...b, idToken: await auth.currentUser.getIdToken() }) });
    return { status: r.status, ...(await r.json()) };
  }, [WORKER, op, body]);
  const end = async () => { await ana.page.click('[data-end-live]'); await K.yes(ana); await ana.page.waitForFunction(u => location.hash === `#/legend/${u}`, ana.uid, { timeout: 15000 }); await Promise.all([vic, sam, gus].map(x => H.go(x.page, '/home'))); };
  const fresh = () => Promise.all(K.people.map(async x => { await H.go(x.page, '/home'); await x.page.reload(); await wait(600); })); // forget what the Worker said about the keys

  section('1. switched off');
  await K.startLive(ana, 'No keys'); await K.join(ana, vic);
  ok(await sees(vic, ana.uid, 'phone'), 'no keys: phone to phone, as always');
  ok(!Object.values(await peers()).some(p => p.w || p.cf), 'and the phones say nothing about Cloudflare');
  await end(); await keys(WORKER, true); await fresh();
  for (const [name, mode, hosts] of [['never switched on', null], ['switched off', 'off'], ['tried on somebody else', 'test', [gus.uid]]]) {
    if (mode) await sw(mode, hosts);
    await K.startLive(ana, name); await K.join(ana, vic);
    ok(await sees(vic, ana.uid, 'phone') && !(await st(ana)).sending && !cf.log.length, `keys added, ${name}: phone to phone, Cloudflare isn't called`);
    await end();
  }

  section('2. switched on for this host');
  await sw('test', [ana.uid]);
  await K.startLive(ana, 'Through Cloudflare'); await K.join(ana, vic, sam);
  ok(await sees(vic, ana.uid, 'cloud') && await sees(sam, ana.uid, 'cloud'), 'two viewers see the host through Cloudflare');
  ok(await flows(vic, ana.uid) && await flows(sam, ana.uid), 'picture and sound keep coming');
  const s1 = await st(ana), l1 = await cf.look();
  ok(s1.sending && !Object.keys(s1.conns).length && l1.filter(s => s.sends.length && s.state === 'connected').length === 1, `the host's phone sends once, to nobody else (${JSON.stringify(s1)})`);
  const push = cf.log.find(x => x.path === 'tracks/new' && x.body.tracks[0].location === 'local').body, pull = cf.log.find(x => x.path === 'tracks/new' && x.body.tracks[0].location === 'remote').body;
  ok(/a=simulcast:send a;b/.test(push.sessionDescription.sdp) && push.tracks.length === 2, 'the camera is offered in two sizes');
  ok(!pull.sessionDescription && JSON.stringify(pull.tracks.find(t => t.trackName === 'camera').simulcast) === JSON.stringify({ preferredRid: 'a', priorityOrdering: 'asciibetical', ridNotAvailable: 'asciibetical' }), 'and Cloudflare may give a weak connection the small one');
  await ana.page.click('[data-cam]');
  ok(await until(async () => !(await K.playing(vic)).includes(ana.uid), 6000), 'the host turns the camera off: gone for the viewers');
  await ana.page.click('[data-cam]'); ok(await sees(vic, ana.uid, 'cloud', 8000), 'and back on');
  await ana.page.click('[aria-label="Flip camera"]'); await wait(800); ok(await flows(vic, ana.uid), 'turning the camera around keeps the picture coming');
  await H.adminPatch(`liveRooms/${ana.uid}`, { seats: { [gus.uid]: { name: 'Gus Guest', avatar: '', slot: 1 } } });
  await H.go(gus.page, `/live/${ana.uid}`);
  ok(await sees(gus, ana.uid, 'cloud', 25000) && await sees(ana, gus.uid, 'cloud') && await sees(vic, gus.uid, 'cloud') && await sees(sam, ana.uid, 'cloud'), 'a co-host: the host, the co-host and the viewers all see each other through Cloudflare');
  ok(await flows(ana, gus.uid) && await flows(vic, gus.uid), 'with sound');
  await H.adminPatch(`liveRooms/${ana.uid}`, { seats: {} });
  ok(await until(async () => !(await st(vic)).conns[gus.uid] && !(await st(ana)).conns[gus.uid], 10000) && await sees(gus, ana.uid, 'cloud'), 'they leave the stage and watch on');
  await H.go(gus.page, '/home');

  section('3. phones that can\'t use it');
  await sam.page.evaluate(() => { const s = window.__legendsStages.filter(x => x.active).at(-1); s.cloudOk = false; s.pushPresence(); s.reconcile(); }); // what an app from before this says
  ok(await sees(sam, ana.uid, 'phone') && (await st(vic)).conns[ana.uid] === 'cloud:connected', 'an older app gets the picture straight from the host, next to a viewer on Cloudflare');
  await sam.page.reload(); await sam.page.waitForSelector('#liveChatInput'); ok(await sees(sam, ana.uid, 'cloud'), 'after its update: through Cloudflare');

  section('4. the limit');
  await H.go(sam.page, '/home');
  await rt(`legendsMesh/${ana.uid}/peers`, 'PATCH', Object.fromEntries(Array.from({ length: 49 }, (_, i) => [`extra${i}`, { session: 'x', publish: false, ts: 1000 + i, w: 1 }])));
  ok(await sees(vic, ana.uid, 'cloud'), 'the 50th viewer has video');
  await H.go(sam.page, `/live/${ana.uid}`); await sam.page.waitForSelector('#liveChatInput');
  ok(await until(() => sam.page.evaluate(() => /limited to 50 viewers/.test(document.body.innerText)), 12000) && !(await st(sam)).conns[ana.uid], 'the 51st is told that the live is full, and can still chat');
  const past = await ask(sam, 'watch', { host: ana.uid, from: ana.uid });
  ok(past.status === 409 && past.error === 'full', `a changed app that asks anyway is refused by the server (${past.status} ${past.error})`);
  await rt(`legendsMesh/${ana.uid}/peers/extra0`, 'DELETE');
  ok(await sees(sam, ana.uid, 'cloud', 25000), 'somebody leaves: the next one gets the place');
  await rt(`legendsMesh/${ana.uid}/peers`, 'PATCH', Object.fromEntries(Array.from({ length: 49 }, (_, i) => [`extra${i}`, null])));

  section('5. who may not');
  const code = r => `${r.status} ${r.error || 'ok'}`, sdp = 'v=0\r\n';
  ok(code(await ask(vic, 'send', { host: ana.uid, sdp, tracks: [{ kind: 'video', mid: '0' }] })) === '403 not_on_stage', 'a viewer can\'t send a camera into the live');
  ok(code(await ask(vic, 'watch', { host: ana.uid, from: sam.uid })) === '403 not_on_stage', 'or ask for somebody who isn\'t on stage');
  ok(code(await ask(gus, 'watch', { host: ana.uid, from: ana.uid })) === '409 not_ready', 'or watch without being in the live');
  const w = await ask(vic, 'watch', { host: ana.uid, from: ana.uid });
  ok(w.status === 200 && code(await ask(sam, 'answer', { session: w.session, key: w.key, sdp })) === '403 not_yours' && code(await ask(vic, 'answer', { session: w.session, key: 'f'.repeat(64), sdp })) === '403 not_yours', 'or finish a connection that isn\'t theirs');
  ok(code(await ask(vic, 'drop', { host: ana.uid, uids: [sam.uid] })) === '403 host_only' && (await ask(ana, 'drop', { host: ana.uid, uids: [sam.uid] })).closed === 0, 'or cut somebody off; and the host can\'t either, before removing them');
  ok(!JSON.stringify([w, await ask(vic, 'send', {})]).includes('test-app'), 'no answer carries the key');
  const kept = await vic.page.evaluate(async ([h, me]) => { const { db } = await import('/legends/js/core/firebase.js'), { doc, getDoc } = await import('/legends/js/core/fb.js'); try { await getDoc(doc(db, 'rtcWatch', `${h}_${me}`)); return 'read'; } catch (e) { return e.code; } }, [ana.uid, vic.uid]);
  ok(kept === 'permission-denied' && (await H.adminGet(`rtcWatch/${ana.uid}_${vic.uid}`))?.open?.length > 0, 'the server\'s list of connections can\'t be read by an app');
  // A changed app that keeps its connection when it is removed
  await vic.page.evaluate(() => { const s = window.__legendsStages.filter(x => x.active).at(-1), c = [...s.conns.values()][0]; window.__kept = c.pc; c.pc.close = () => {}; });
  const keptBytes = () => vic.page.evaluate(async () => { let n = 0; (await window.__kept.getStats()).forEach(r => { if (r.type === 'inbound-rtp') n += r.bytesReceived; }); return n; });
  const b0 = await keptBytes(); await wait(800); const b1 = await keptBytes();
  await H.adminPatch(`liveRooms/${ana.uid}`, { removed: { [vic.uid]: { at: Date.now(), block: true } } });
  ok(b1 > b0 && await until(async () => { const a = await keptBytes(); await wait(1500); return (await keptBytes()) === a; }, 15000), 'blocked: Cloudflare stops sending to them, even when their app holds on');
  ok(code(await ask(vic, 'watch', { host: ana.uid, from: ana.uid })) === '403 blocked', 'and they can\'t ask again');
  ok(await sees(sam, ana.uid, 'cloud') && await flows(sam, ana.uid), 'nobody else notices');

  section('6. when something breaks');
  const was = (await st(ana)).sending; await cf.kill(was);
  ok(await until(async () => { const s = (await st(ana)).sending; return s && s !== was; }, 45000) && await sees(sam, ana.uid, 'cloud', 30000), 'the host\'s connection to Cloudflare is lost: a new one, and the viewer follows');
  await sw('off'); await H.go(gus.page, `/live/${ana.uid}`);
  ok(await sees(gus, ana.uid, 'phone', 25000) && (await st(sam)).conns[ana.uid] === 'cloud:connected', 'switched off during the live: who joins now is phone to phone');
  await sw('on'); cf.mode.down = true; await cf.kill((await st(ana)).sending);
  ok(await sees(sam, ana.uid, 'phone', 60000) && await sees(gus, ana.uid, 'phone') && !(await st(ana)).sending, 'Cloudflare is down: everybody goes on phone to phone');
  await end();
  await K.startLive(ana, 'Still down'); await K.join(ana, sam);
  ok(await sees(sam, ana.uid, 'phone', 25000), 'going live while it is down works too');
  await keys(WORKER, false); await cf.close();
  for (const x of K.people) x.page.errors = x.page.errors.filter(e => !/40[39]|502|429/.test(e)); // the refusals asked for above
  await K.finish('Live video through Cloudflare');
})().catch(async e => { console.error('CRASH', e); for (const [i, p] of (globalThis.__people || []).entries()) await p.page.screenshot({ path: `${__dirname}/output/cv-${i}.png` }).catch(() => {}); await keys(WORKER, false).catch(() => {}); process.exit(1); });

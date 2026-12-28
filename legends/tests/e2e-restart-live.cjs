/**
 * e2e-restart-live.cjs — a host ends a live and starts another: nothing of the first one comes along. Every live of a host
 * has the same room, so its chat still holds the old lines; they must not be shown, read aloud, played or counted again.
 */
const { kit, H, wait, until } = require('./live-mods-kit.cjs');

(async () => {
  const K = await kit(), { ok, section } = K;
  const [ana, vic, sam] = await Promise.all([['Ana Live', 'analive'], ['Vic View', 'vicview'], ['Sam View', 'samview']].map(a => K.mk(...a)));
  const watch = () => {
    localStorage.setItem('legends.readAloud', 'always');
    window.__said = []; window.__arrived = 0;
    window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
    const S = { speak(u) { window.__said.push(u.text); setTimeout(() => { u.onstart?.({}); u.onend?.({}); }, 20); }, cancel() {}, resume() {}, getVoices: () => [], speaking: false };
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, get: () => S });
    new MutationObserver(l => l.forEach(m => m.addedNodes.forEach(n => { if (n.nodeType === 1 && (n.matches('.df-arrival') || n.querySelector?.('.df-arrival'))) window.__arrived++; }))).observe(document, { childList: true, subtree: true });
  };
  for (const x of [ana, vic]) { await x.ctx.addInitScript(watch); await x.page.reload(); } await wait(1000);
  const said = x => x.page.evaluate(() => window.__said), arrived = x => x.page.evaluate(() => window.__arrived);
  const clear = () => Promise.all([ana, vic].map(x => x.page.evaluate(() => { window.__said = []; window.__arrived = 0; })));
  const flames = x => x.page.evaluate(() => Number(document.querySelector('[data-room-flames]')?.textContent.trim()));
  const line = (id, extra) => H.adminSet(`liveRooms/${ana.uid}/liveMessages/${id}`, { type: 'chat', userId: sam.uid, name: 'Sam View', avatar: '', createdAt: new Date(), ...extra });
  const end = async () => { await K.closeSheets(ana); await ana.page.click('[data-end-live]'); await K.yes(ana); await until(async () => (await K.roomDoc(ana)).status === 'ended', 10000);
    await ana.page.waitForFunction(() => location.hash.startsWith('#/legend/')); }; // the app takes them to their Legend File

  section('1. the first live');
  await K.startLive(ana, 'One'); await K.join(ana, vic); await wait(1500);
  for (let i = 0; i < 6; i++) await line(`one${i}`, { text: `old comment ${i}` });
  await line('flame1', { type: 'dailyFlame', level: 3, fromLevel: 2, streak: 2, text: 'sent a Daily Flame' });
  ok(await until(async () => (await said(ana)).some(t => /old comment/.test(t)) && await arrived(ana) === 1 && await arrived(vic) === 1, 12000), 'comments are read, and a Daily Flame arrives, once');
  await H.adminSet(`liveRooms/${ana.uid}/invites/${sam.uid}`, { uid: sam.uid, name: 'Sam View', avatar: '', kind: 'request', status: 'pending', createdAt: new Date() });
  await H.adminSet(`liveRooms/${ana.uid}/invites/${vic.uid}`, { uid: vic.uid, name: 'Vic View', avatar: '', kind: 'invite', status: 'pending', createdAt: new Date() });
  await vic.page.evaluate(async uid => { const u = performance.getEntriesByType('resource').map(r => r.name).find(n => /services\/live\.js/.test(n)); (await import(u)).liveFlame(uid, 90); }, ana.uid);
  await until(async () => (await K.roomDoc(ana)).flames > 0, 8000);

  // More lines than the app looks at (80): when one is deleted, an older one turns up.
  await Promise.all(Array.from({ length: 80 }, (_, i) => line(`fill${i}`, { type: 'system', text: `filler ${i}` })));

  section('2. the next one, right after it');
  await end(); await clear(); await K.startLive(ana, 'Two'); await K.join(ana, vic);
  await wait(9000);
  const a = await said(ana), v = await said(vic);
  ok(!a.some(t => /old comment/.test(t)), `the host doesn't hear the old comments (${JSON.stringify(a).slice(0, 200)})`);
  ok(!v.some(t => /old comment/.test(t)), `nor does a viewer (${JSON.stringify(v).slice(0, 200)})`);
  await Promise.all(Array.from({ length: 80 }, (_, i) => H.adminDelete(`liveRooms/${ana.uid}/liveMessages/fill${i}`))); await wait(2500);
  ok(!(await said(ana)).some(t => /old comment/.test(t)) && !(await said(vic)).some(t => /old comment/.test(t)), `nor when old lines turn up later (${JSON.stringify(await said(ana)).slice(0, 200)})`);
  ok(await arrived(ana) === 0 && await arrived(vic) === 0, `the old Daily Flame doesn't arrive again (${await arrived(ana)}, ${await arrived(vic)})`);
  ok((await K.roomDoc(ana)).flames === 0 && await flames(ana) === 0 && await flames(vic) === 0, `the flames start at 0 (${(await K.roomDoc(ana)).flames})`);
  ok(!(await K.chatOf(ana)).some(l => /old comment|Daily Flame/.test(l.text)) && !(await K.chatOf(vic)).some(l => /old comment/.test(l.text)), 'the chat starts empty');
  ok(!/wants to join|Sam View/.test(await ana.page.evaluate(() => document.querySelector('.live-room, #view')?.innerText || '')) && !(await vic.page.evaluate(() => /invited you|invites you/i.test(document.body.innerText))), 'no old requests or invitations either');
  await line('two1', { text: 'brand new hello' }); await line('flame2', { type: 'dailyFlame', level: 3, fromLevel: 3, streak: 3, text: 'sent a Daily Flame' });
  ok(await until(async () => (await said(ana)).some(t => /brand new/.test(t)) && (await said(vic)).some(t => /brand new/.test(t)) && await arrived(ana) === 1, 8000), 'what is new is read, and arrives');

  section('3. the host reloads during a live');
  await wait(2500); await clear(); await ana.page.reload(); await ana.page.waitForSelector('#liveChatInput', { timeout: 20000 }); await wait(5000);
  ok(!(await said(ana)).some(t => /brand new|old comment/.test(t)) && await arrived(ana) === 0, 'what they already heard isn\'t repeated');
  ok((await K.chatOf(ana)).some(l => /brand new/.test(l.text)), 'this live\'s chat is still there');
  await line('two2', { text: 'after the reload' }); ok(await until(async () => (await said(ana)).some(t => /after the reload/.test(t)), 8000), 'and new comments are read');
  await K.finish('Restarted live');
})().catch(e => { console.error('CRASH', e); process.exit(1); });

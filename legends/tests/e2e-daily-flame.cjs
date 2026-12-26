/**
 * e2e-daily-flame.cjs — THE DAILY FLAME in real browsers against the emulators.
 * Host goes live → viewer sees the Daily Flame button → panel → sends (confirmation + level-up)
 * → host sees it in chat, a level-up banner and the community → a second viewer reaches the
 * Level 10 milestone → chat badge + name colour → rewards / history tabs → already sent today
 * → logout + login keeps everything → notifications → Insights community tab → existing live
 * features (chat, flames, gifts, battles) still work.
 */
const H = require('./harness.cjs');
const path = require('path');
const OUT = path.join(__dirname, 'output');
let fails = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 10000, step = 250) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(step); } return null; }
const shot = (page, name) => page.screenshot({ path: `${OUT}/${name}.png` }).catch(() => {});

(async () => {
  const DF = await import('../shared/daily-flame.js');
  const msToReset = DF.nextResetAt(Date.now()) - Date.now();
  if (msToReset < 6 * 60000) { console.log(`Waiting ${Math.ceil(msToReset / 1000) + 5}s for the 00:00 UTC reset to pass…`); await wait(msToReset + 5000); }
  const today = DF.dayOf(Date.now());
  await H.resetEmulators();
  const browser = await H.launch();
  const phone = { width: 400, height: 800 };
  const host = await H.newUser(browser, { name: 'host', viewport: phone });
  const v1 = await H.newUser(browser, { name: 'v1', viewport: phone });
  const v2 = await H.newUser(browser, { name: 'v2', viewport: { width: 1280, height: 820 } });
  await H.register(host.page, { name: 'Nova Prime', username: 'novaprime', email: 'nova@test.dev' });
  await H.register(v1.page, { name: 'Kai Ember', username: 'kaiember', email: 'kai@test.dev' });
  await H.register(v2.page, { name: 'Rin Volt', username: 'rinvolt', email: 'rin@test.dev' });
  for (const x of [host, v1, v2]) x.uid = await H.uidOf(x.page);
  ok(host.uid && v1.uid && v2.uid, 'registered host + 2 viewers');

  // ── Host goes live ──
  await H.go(host.page, '/go-live');
  await host.page.fill('#liveTitle', 'Flame night');
  await host.page.click('[data-start-live]');
  await host.page.waitForFunction(uid => location.hash === `#/live/${uid}`, host.uid, { timeout: 20000 });
  ok(await until(() => host.page.$('[data-df-community]')), 'host has the Daily Flame community button');
  ok(!(await host.page.$('[data-df-btn]')), 'host has no Daily Flame send button (it is for viewers)');
  // record live overlays (banners and arrivals come and go within seconds)
  await host.page.evaluate(() => {
    window.__df = { banners: [], arrivals: [] };
    new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => {
      if (n.nodeType !== 1) return;
      if (n.dataset.dfBanner) window.__df.banners.push({ level: n.dataset.dfBanner, milestone: n.classList.contains('milestone'), text: n.innerText });
      if (n.classList.contains('df-arrival')) window.__df.arrivals.push({ text: n.innerText, fx: [...n.classList].find(c => c.startsWith('fx-')) || '' });
    }))).observe(document.body, { childList: true, subtree: true });
  });
  const banners = () => host.page.evaluate(() => window.__df.banners);

  // ── 1. The button inside the live ──
  await H.go(v1.page, `/live/${host.uid}`);
  const btn = await until(() => v1.page.$('[data-df-btn][data-df-state="ready"]'), 12000);
  ok(!!btn, 'viewer sees the Daily Flame button in the live, ready to send');
  ok(await v1.page.getAttribute('[data-df-btn]', 'data-df-level') === '1', 'button shows Level 1 before the first Daily Flame');
  ok(/Level 1, 10 XP to Level 2/.test(await v1.page.getAttribute('[data-df-btn]', 'aria-label')), 'button describes level, progress and today\'s status');
  await wait(800);
  await shot(v1.page, '40-df-button-mobile');

  // ── 2. The panel ──
  await v1.page.click('[data-df-btn]');
  await v1.page.waitForSelector('[data-df-panel] [data-df-send]', { timeout: 8000 });
  const panelText = await v1.page.textContent('[data-df-panel]');
  ok(panelText.includes('Nova Prime') && panelText.includes('@novaprime') && panelText.includes('Level 1') && panelText.includes('Flame Starter') && panelText.includes('ready'),
    'panel shows the creator, the viewer\'s level and title, and that today\'s Daily Flame is ready');
  ok(panelText.includes('0 / 10 XP') && panelText.includes('10 XP to Level 2') && panelText.includes('LEGEND OF THE FLAME') && panelText.includes('Next reward'),
    'panel shows XP, XP needed, the next reward and the Level 60 goal');
  await wait(500);
  await shot(v1.page, '41-df-panel-ready');

  // ── 3. Send ──
  await v1.page.click('[data-df-send]');
  ok(await until(() => v1.page.$('[data-df-sent-fx]'), 6000), 'confirmation animation plays');
  const lu = await until(() => v1.page.$('[data-df-levelup="2"]'), 6000);
  ok(!!lu, 'level-up celebration: Level 2');
  await wait(1700);
  await shot(v1.page, '42-df-levelup');
  await until(async () => !(await v1.page.$('[data-df-levelup]')), 6000);
  ok(await until(() => v1.page.$('[data-df-panel] [data-df-sent-today]'), 6000), 'panel switches to "Sent today" with the time of the next one');
  const sentText = await v1.page.textContent('[data-df-panel]');
  ok(/Next Daily Flame in \d+h? ?\d*m?/.test(sentText) && sentText.includes('00:00 UTC'), 'shows when the next Daily Flame is available (local time + UTC reset)');
  ok(sentText.includes('Level 2') && sentText.includes('10 XP'), 'panel shows Level 2 and 10 XP');
  await wait(500);
  await shot(v1.page, '43-df-panel-sent');
  ok(await until(async () => (await v1.page.getAttribute('[data-df-btn]', 'data-df-state')) === 'sent' && (await v1.page.getAttribute('[data-df-btn]', 'data-df-level')) === '2'), 'button now shows Level 2 and sent');
  await v1.page.keyboard.press('Escape');
  ok(await until(async () => !(await v1.page.$('[data-df-panel]'))), 'panel closes');
  const m1 = await H.adminGet(`dailyFlameCommunities/${host.uid}/members/${v1.uid}`);
  ok(m1 && m1.xp === 10 && m1.level === 2 && m1.lastDay === today, 'saved on the server');

  // host sees it live
  ok(await until(() => host.page.evaluate(() => document.querySelector('[data-df-line="2"]')?.innerText.includes('reached Level 2'))), 'host sees "Kai Ember reached Level 2" in the live chat');
  ok(await until(async () => (await banners()).some(b => b.level === '2' && b.text.includes('Kai Ember') && b.text.includes('reached Level 2')), 6000), 'host sees the "reached Level 2" banner');
  ok(await until(() => host.page.evaluate(() => window.__df.arrivals.some(a => a.text.includes('Kai Ember')))), 'host sees the Daily Flame arrive in the live');
  await shot(host.page, '44-df-host-live');
  ok(await until(async () => (await host.page.textContent('[data-df-community]')).trim() === '1'), 'host\'s community button counts 1 Daily Flame today');

  // ── 4. Creator management ──
  await host.page.click('[data-df-community]');
  await host.page.waitForSelector(`[data-df-community] [data-df-member="${v1.uid}"]`, { timeout: 8000 });
  const row = await host.page.textContent(`[data-df-member="${v1.uid}"]`);
  ok(row.includes('Kai Ember') && row.includes('Sent today') && row.includes('Flame Starter'), 'community lists the viewer with level, title and activity');
  ok(await until(async () => (await host.page.textContent('[data-df-stat="members"]')).includes('1') && (await host.page.textContent('[data-df-stat="today"]')).includes('1')), 'community stats: 1 member, 1 today');
  await host.page.click('[data-df-sort="levelups"]');
  ok(await until(() => host.page.$(`[data-df-levelup-item="${v1.uid}"]`)), 'community shows recent level-ups');
  await wait(500);
  await shot(host.page, '45-df-community');
  await host.page.keyboard.press('Escape');

  // ── 5. A second viewer reaches the Level 10 milestone ──
  const T = DF.LEVEL_XP;
  await H.adminSet(`dailyFlameCommunities/${host.uid}/members/${v2.uid}`, {
    creatorId: host.uid, viewerId: v2.uid, name: 'Rin Volt', username: 'rinvolt', avatar: '',
    xp: T[9] - 11, level: 9, prevLevel: 8, streak: 1, bestStreak: 6, lastDay: today - 1, firstDay: today - 14, total: 13, lastAward: 10,
    lastAt: new Date(Date.now() - 86400000), createdAt: new Date(Date.now() - 14 * 86400000),
  });
  for (const r of DF.unlockedRewards(9, 6, DF.normalizeConfig(null))) await H.adminSet(`dailyFlameCommunities/${host.uid}/members/${v2.uid}/rewards/${r.id}`, { rewardId: r.id, at: new Date(Date.now() - 86400000) });
  await H.go(v2.page, `/live/${host.uid}`);
  await until(() => v2.page.$('[data-df-btn][data-df-level="9"]'), 12000);
  await v2.page.click('[data-df-btn]');
  await v2.page.waitForSelector('[data-df-panel] [data-df-send]');
  ok((await v2.page.textContent('[data-df-panel] .df-status')).includes('day 2 of your streak'), 'panel tells the viewer this keeps their streak going');
  await wait(500);
  await shot(v2.page, '46-df-panel-desktop');
  await v2.page.click('[data-df-send]');
  ok(await until(() => v2.page.$('[data-df-levelup="10"].milestone'), 7000), 'Level 10 milestone celebration');
  await wait(1500);
  await shot(v2.page, '47-df-milestone-desktop');
  ok(await until(async () => (await banners()).some(b => b.level === '10' && b.milestone), 8000), 'host sees the Level 10 milestone banner');
  const m2 = await H.adminGet(`dailyFlameCommunities/${host.uid}/members/${v2.uid}`);
  ok(m2.level === 10 && m2.streak === 2 && m2.xp === T[9] && m2.bestStreak === 6, 'server: Level 10, streak 2, best streak kept');
  ok(!!(await H.adminGet(`dailyFlameCommunities/${host.uid}/members/${v2.uid}/rewards/L10-milestone`)), 'Level 10 reward recorded');
  await until(async () => !(await v2.page.$('[data-df-levelup]')), 7000);

  // rewards + history tabs
  await v2.page.click('[data-df-tab="rewards"]');
  ok(await until(async () => (await v2.page.getAttribute('[data-df-reward="L10-milestone"]', 'data-unlocked')) === '1'), 'rewards tab: Level 10 celebration unlocked');
  ok(await v2.page.getAttribute('[data-df-reward="L11-rising-badge"]', 'data-unlocked') === '0' && await v2.page.getAttribute('[data-df-reward="S7-week-of-flame"]', 'data-unlocked') === '0', 'rewards tab: higher rewards still locked');
  await wait(500);
  await shot(v2.page, '48-df-rewards');
  await v2.page.click('[data-df-tab="history"]');
  ok(await until(() => v2.page.$(`[data-df-claim="${today}"]`)), 'history tab: today\'s Daily Flame with its XP');
  ok(await until(() => v2.page.$('[data-df-levelup-row="10"]')), 'history tab: the Level 10 level-up');
  await v2.page.keyboard.press('Escape');

  // ── 6. Chat badge + name colour (Level 10 ≥ chat badge L3, electric name L6) ──
  await v2.page.fill('#liveChatInput', 'Level ten!');
  await v2.page.keyboard.press('Enter');
  const badge = await until(() => host.page.evaluate(() => {
    const line = [...document.querySelectorAll('.room-chat .chat-line')].find(l => l.innerText.includes('Level ten!'));
    return line && { chip: line.querySelector('[data-df-chip]')?.dataset.dfChip, color: line.querySelector('b')?.style.color };
  }));
  ok(badge && badge.chip === '10' && /79, 180, 255|4fb4ff/i.test(badge.color), `host sees the Level 10 chat badge and electric name colour (${JSON.stringify(badge)})`);
  const plain = await H.adminList(`liveRooms/${host.uid}/liveMessages`);
  ok(plain.some(m => m.text === 'Level ten!' && m.dfLevel === 10), 'chat message carries the verified level');
  await shot(host.page, '49-df-chat-badge');

  // ── 7. Once per day ──
  await v1.page.click('[data-df-btn]');
  await v1.page.waitForSelector('[data-df-panel] [data-df-sent-today]');
  ok(!(await v1.page.$('[data-df-panel] [data-df-send]')), 'no Send button once today\'s Daily Flame is sent');
  const again = await v1.page.evaluate(async hostUid => {
    const S = await import('/legends/js/services/daily-flame.js');
    try { await S.sendDailyFlame({ uid: hostUid, name: 'Nova Prime' }); return 'sent'; } catch (e) { return e.code; }
  }, host.uid);
  ok(again === 'df/already-sent', `sending again the same day is refused (${again})`);
  await v1.page.keyboard.press('Escape');

  // ── 8. Logout + login keeps everything ──
  await v1.page.evaluate(async () => { const { auth } = await import('/legends/js/core/firebase.js'); const { signOut } = await import('/legends/js/core/fb.js'); await signOut(auth); });
  await v1.page.waitForFunction(() => location.hash.startsWith('#/auth'), null, { timeout: 10000 });
  await H.login(v1.page, { email: 'kai@test.dev' });
  await H.go(v1.page, `/live/${host.uid}`);
  ok(await until(async () => (await v1.page.getAttribute('[data-df-btn]', 'data-df-level')) === '2' && (await v1.page.getAttribute('[data-df-btn]', 'data-df-state')) === 'sent', 12000), 'after logout and login: still Level 2, today already sent');

  // ── 9. Notifications ──
  const n1 = await H.adminList(`notifications/${v1.uid}/items`);
  ok(n1.some(n => n.type === 'df_level' && n.level === 2 && n.creatorId === host.uid), 'viewer has a level-up notification');
  const nh = await H.adminList(`notifications/${host.uid}/items`);
  ok(nh.some(n => n.type === 'df_milestone' && n.level === 10 && n.fromUid === v2.uid), 'creator is notified of the Level 10 milestone');
  await H.go(v1.page, '/notifications');
  ok(await until(() => v1.page.evaluate(() => document.querySelector('[data-notif="df_level"]')?.innerText.includes('Daily Flame Level 2'))), 'level-up notification shows in the notification center');

  // ── 10. Existing live features still work ──
  await H.go(v1.page, `/live/${host.uid}`);
  await v1.page.waitForSelector('#liveChatInput');
  await v1.page.fill('#liveChatInput', 'Still chatting');
  await v1.page.keyboard.press('Enter');
  ok(await until(() => host.page.evaluate(() => document.querySelector('.room-chat').innerText.includes('Still chatting'))), 'regular chat still works');
  const flamesBefore = (await H.adminGet(`liveRooms/${host.uid}`)).flames || 0;
  const tapScreen = () => v1.page.click('.stage .tile-live', { position: { x: 60, y: 90 } });
  await tapScreen(); // still in the chat box: this one only puts the keyboard away
  ok(await v1.page.evaluate(() => document.activeElement.id !== 'liveChatInput'), 'the first tap after typing puts the keyboard away');
  for (let i = 0; i < 3; i++) await tapScreen();
  ok(await until(async () => ((await H.adminGet(`liveRooms/${host.uid}`)).flames || 0) === flamesBefore + 3), 'tap flames still count');
  await v1.page.click('[data-live-gift]');
  ok(await until(() => v1.page.$('.gift-grid, [data-gift]')), 'gift panel still opens');
  await v1.page.keyboard.press('Escape');
  await host.page.click('[data-battle-btn]');
  ok(await until(() => host.page.evaluate(() => document.body.innerText.includes('Live Battles'))), 'battle sheet still opens');
  await host.page.keyboard.press('Escape');
  const roomDoc = await H.adminGet(`liveRooms/${host.uid}`);
  ok(roomDoc.status === 'live' && !roomDoc.battleId && Object.keys(roomDoc.seats || {}).length === 0, 'room state untouched by Daily Flame (no battle, no seats changed)');

  // ── 11. Insights: the creator's Daily Flame tab outside the live ──
  await host.page.click('[data-end-live]');
  await host.page.click('[data-confirm]');
  await host.page.waitForFunction(() => location.hash.startsWith('#/legend'), null, { timeout: 10000 });
  // Lives are recorded by default now: answer the "save your replay" sheet that opens after ending.
  if (await until(() => host.page.$('[data-replay-save]'), 8000)) {
    await host.page.click('[data-replay-save]');
    await until(async () => !(await host.page.$('.scrim.open')), 8000);
  }
  await H.go(host.page, '/insights?tab=dailyflame');
  ok(await until(async () => (await host.page.textContent('[data-df-stat="members"]'))?.includes('2')), 'Insights → Daily Flame: 2 members');
  ok(await until(async () => (await host.page.textContent('[data-df-stat="top"]'))?.includes('Lv 10')), 'Insights → Daily Flame: highest level 10');
  await host.page.click('[data-df-sort="level"]');
  ok(await until(async () => (await host.page.$$('[data-df-member]')).length === 2 && (await host.page.getAttribute('[data-df-member]', 'data-df-member')) === v2.uid), 'top levels: Rin (Level 10) first');
  await host.page.click('[data-df-sort="streak"]');
  ok(await until(() => host.page.evaluate(() => document.querySelector('[data-df-member] [data-df-activity]')?.innerText.includes('2-day streak'))), 'streaks: Rin\'s 2-day streak');
  await wait(500);
  await shot(host.page, '50-df-insights');
  const v3 = await H.newUser(browser, { name: 'v3', viewport: phone });
  await H.register(v3.page, { name: 'Zed Outsider', username: 'zedout', email: 'zed@test.dev' });
  const snoop = await v3.page.evaluate(async hostUid => {
    const S = await import('/legends/js/services/daily-flame.js');
    try { await S.communityMembers(hostUid); return 'read'; } catch (e) { return e.code; }
  }, host.uid);
  ok(snoop === 'permission-denied', `another Legend can't open this creator's community (${snoop})`);
  // the button only exists while live: the ended room shows the ended screen
  await H.go(v1.page, `/live/${host.uid}`);
  ok(await until(() => v1.page.evaluate(() => document.querySelector('.room-ended')?.textContent.includes('This live has ended'))), 'after the live ends, viewers see the ended screen');
  const late = await v3.page.evaluate(async hostUid => {
    const S = await import('/legends/js/services/daily-flame.js');
    try { await S.sendDailyFlame({ uid: hostUid, name: 'Nova Prime' }); return 'sent'; } catch (e) { return e.code; }
  }, host.uid);
  ok(late === 'df/not-live', `a Daily Flame can only be sent while the creator is live (${late})`);

  const errs = [host, v1, v2, v3].flatMap(x => x.page.errors.filter(e => !/favicon|ERR_|net::|Failed to load resource|WebSocket|webrtc|ICE/i.test(e)));
  ok(errs.length === 0, `no page errors (${errs.slice(0, 3).join(' | ')})`);
  await browser.close();
  console.log(`\n${fails ? 'FAILED' : 'ALL PASSED'} (${fails} failures)`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

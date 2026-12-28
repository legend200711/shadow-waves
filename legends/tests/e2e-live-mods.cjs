/**
 * e2e-live-mods.cjs — LIVE MODERATORS in real browsers (LEGENDS_LIVE_MODERATORS.md): a host, three
 * moderators and three viewers, each on their own phone, against the emulators + local Worker, with
 * real WebRTC video. Everything is done by tapping what is on the screen; what a changed app could
 * send past the buttons is tried separately and has to be refused by the server or the rules.
 *
 *   · adding moderators from who is watching and by username, for one live or for every live, with a
 *     confirmation; badges, the shield, the notification; removing them, and one stepping down
 *   · changing what a moderator may do while they are working: it counts at once
 *   · three warnings, mutes that end by themselves, removing, blocking and letting back in
 *   · deleting, pinning, clearing and links, and putting messages back
 *   · requests to join the stage, taking a guest off it, and two people getting there at once
 *   · two moderators acting on the same person at the same moment
 *   · the private chat, reports and emergencies: never in the public chat
 *   · the history, with who, whom, what, why and when, and taking things back
 *
 * The emergency shutdown is in e2e-live-mods-shutdown.cjs, screen sizes in e2e-live-mods-screens.cjs.
 *   node legends/tests/e2e-live-mods.cjs   (emulators + static server + worker-dev running)
 */
const { kit, H, wait, until } = require('./live-mods-kit.cjs');

(async () => {
  const K = await kit(), { ok, section, server, direct } = K;
  const { START_PERMS, PERM_KEYS } = await import('../shared/live-mod.js');
  const host = await K.mk('Hana Host', 'hanamod'), mia = await K.mk('Mia Moon', 'miamod'), leo = await K.mk('Leo Lane', 'leomod'), omar = await K.mk('Omar Oak', 'omarmod');
  const vic = await K.mk('Vic Vale', 'vicview'), gia = await K.mk('Gia Glen', 'giaguest'), nia = await K.mk('Nia Nash', 'niaview');
  const rec = x => H.adminGet(K.team(host, `mods/${x.uid}`)), room = () => K.roomDoc(host);
  const state = async x => H.adminGet(await K.inLive(host, `viewers/${x.uid}`));
  const input = x => x.page.evaluate(() => { const i = document.querySelector('#liveChatInput'); const g = document.createElement('canvas').getContext('2d'), c = getComputedStyle(i);
    g.font = `${c.fontWeight} ${c.fontSize} ${c.fontFamily}`;
    return { off: i.disabled, says: i.placeholder, fits: g.measureText(i.placeholder).width <= i.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight) + 1 }; });
  const on = perms => Object.entries(perms).filter(([, v]) => v).map(([k]) => k).sort().join();
  const lines = async (x, words) => (await K.chatOf(x)).filter(l => l.text.includes(words)).length;

  await K.startLive(host, 'Moderators at work');
  await K.join(host, mia, leo, vic, gia, nia);

  /* ═════ */
  section('Before there are moderators');
  await K.say(nia, host, 'look at www.not-real.example');
  ok(await K.told(host, 'Nia Nash sent a link.'), 'the very first message of a host\'s first live is looked at too: its link is pointed out to them');
  await Promise.all((await K.messages(host)).filter(m => m.userId === nia.uid && m.type === 'chat').map(m => H.adminDelete(`liveRooms/${host.uid}/liveMessages/${m._id || m.id}`)));
  await K.say(host, host, 'welcome everyone'); await K.say(vic, host, 'hello from Vic'); await K.say(mia, host, 'hello from Mia'); await K.say(leo, host, 'hello from Leo'); await K.say(gia, host, 'hello from Gia');
  ok(await K.has(host, '[data-mod-open]') && !(await K.has(mia, '[data-mod-open]')) && !(await K.has(vic, '[data-mod-open]')), 'the host has the shield button; nobody else does');
  ok(await until(async () => (await K.chatOf(vic)).some(l => l.name === 'Hana Host' && l.badge === 'host')) && (await K.chatOf(vic)).filter(l => l.badge).every(l => l.name === 'Hana Host'), 'the host has the gold crown in the chat, and nobody else has a badge');
  await vic.page.locator('.room-chat .chat-line', { hasText: 'hello from Mia' }).locator('b').click();
  await vic.page.waitForSelector('[data-legend-sheet]');
  ok((await vic.page.$$eval('[data-legend-sheet] button', l => l.map(e => e.textContent.trim()))).join() === 'Follow,View Legend File,Report', 'a viewer who taps a name can follow them, open the Legend File or report, and nothing else');
  await K.closeSheets(vic);

  /* ═════ */
  section('Adding moderators');
  await K.dash(host, 'team');
  ok((await K.text(host, '.mod-pane')).includes('No moderators yet'), 'the dashboard\'s Team tab starts empty');
  await host.page.click('[data-mod-add-open]');
  const offered = await until(async () => { const l = await host.page.$$eval('.mod-add [data-mod-add]', b => b.map(e => e.dataset.modAdd)); return l.length === 5 && l; });
  ok(offered && [mia, leo, vic, gia, nia].every(x => offered.includes(x.uid)), 'Add lists the five people who are watching now');
  await host.page.locator(`.mod-add [data-mod-add="${mia.uid}"]`).click();
  await host.page.waitForSelector('[data-form="add-mod"]');
  const asked = await K.text(host, '[data-form="add-mod"]');
  ok(asked.includes('Make Mia Moon a moderator?') && asked.includes('no access to your account, messages, coins or settings'), 'it asks "Make Mia Moon a moderator?" and says what a moderator never gets');
  await host.page.locator('[data-form="add-mod"] .btn', { hasText: 'Cancel' }).click();
  await wait(400);
  ok(!(await rec(mia)) && !(await room()).mods?.[mia.uid], 'cancelled: nothing was saved');
  const m1 = await K.addMod(host, mia);
  ok(m1 && m1.role === 'mod' && m1.saved === false && m1.emergency === false && on(m1.perms) === [...START_PERMS.mod].sort().join(), `Mia is a moderator for this live only, with the usual ${START_PERMS.mod.length} permissions and no emergency shutdown`);
  ok(await K.told(mia, 'You\'re now a moderator of this live') && await until(() => K.has(mia, '[data-mod-open]')), 'Mia\'s phone says so, and shows the shield');
  const m2 = await K.addMod(host, leo, { search: true, role: 'lead', saved: true });
  ok(m2 && m2.role === 'lead' && m2.saved === true && on(m2.perms) === [...PERM_KEYS].sort().join(), 'Leo is found by username and becomes lead moderator for every live, with every permission');
  const m3 = await K.addMod(host, omar, { search: true });
  ok(m3 && m3.role === 'mod', 'someone who isn\'t in the live can be added too (Omar)');
  await K.closeSheets(host);
  ok(await until(async () => { const l = await K.chatOf(vic); return l.some(m => m.name === 'Mia Moon' && m.badge === 'mod') && l.some(m => m.name === 'Leo Lane' && m.badge === 'lead'); }), 'everybody sees the badges in the chat: MOD for Mia, LEAD for Leo');
  ok(!(await K.has(vic, '[data-mod-open]')) && !(await K.has(nia, '[data-mod-open]')), 'the other viewers still have no shield');
  // Omar finds out from his notifications
  await H.go(omar.page, '/notifications');
  const note = omar.page.locator('.notif, .list-item, [data-notification]', { hasText: 'made you a moderator of their live' }).first();
  ok(await until(async () => note.isVisible(), 10000), 'Omar has a notification: "made you a moderator of their live"');
  await note.click();
  ok(await until(async () => (await omar.page.evaluate(() => location.hash)) === `#/live/${host.uid}` && K.has(omar, '[data-mod-open]'), 15000), 'it opens the live, where he has the shield at once');
  await K.dash(host, 'team');
  ok(await until(() => host.page.evaluate(ids => ids.every(id => document.querySelector(`[data-mod="${id}"] [data-here="1"]`)), [mia.uid, leo.uid, omar.uid]), 12000), 'the Team tab shows all three as here now');
  await K.closeSheets(host);
  // A one-minute mute, checked at the end: it has to end by itself.
  await nia.page.evaluate(() => { const i = document.querySelector('#liveChatInput'); window.__opened = 0; new MutationObserver(() => { if (!i.disabled && !window.__opened) window.__opened = Date.now(); }).observe(i, { attributes: true, attributeFilter: ['disabled'] }); });
  await K.say(nia, host, 'hello from Nia');
  await K.openPerson(leo, nia); await K.act(leo, 'mute'); await K.send(leo, 'mute', { choice: 1, pick: 'Disrupting the live' });
  const niaUntil = await until(async () => (await room()).mutes?.[nia.uid]);
  ok(niaUntil && Math.abs(niaUntil - Date.now() - 60000) < 8000 && await until(async () => (await input(nia)).off), 'Leo mutes Nia for 1 minute (checked again at the end)');

  /* ═════ */
  section('Each moderator can do what the host allows, and nothing else');
  await K.openPerson(mia, vic);
  ok((await K.actions(mia)).join() === 'warn,mute,delete,report,profile,flag', `Mia's choices for Vic: ${(await K.actions(mia)).join(', ')}`);
  await K.openPerson(leo, vic);
  ok((await K.actions(leo)).join() === 'warn,mute,delete,pin,clear,remove,block,report,profile,flag', `Leo's: ${(await K.actions(leo)).join(', ')}`);
  await K.openPerson(leo, mia);
  ok((await K.actions(leo)).join() === 'pin,report,profile,flag', 'nobody but the host can act against a moderator');
  await K.closeSheets(leo);
  await K.forget(mia);
  await K.dash(host, 'team');
  await host.page.click(`[data-mod="${mia.uid}"] .mod-row-head`); await host.page.waitForSelector(`[data-mod-panel="${mia.uid}"]`);
  ok(await host.page.isDisabled(`[data-mod-save="${mia.uid}"]`), 'Mia\'s permissions are listed as switches; nothing to save yet');
  await K.setPerms(host, `[data-mod-panel="${mia.uid}"]`, { pin: true, mute: false });
  await host.page.click(`[data-mod-save="${mia.uid}"]`); await host.page.waitForSelector('.sheet-confirm');
  const change = await K.text(host, '.sheet-confirm');
  ok(change.includes('Allowed from now on: pin messages') && change.includes('No longer allowed: mute viewers'), 'before saving, it says exactly what changes');
  ok(on((await rec(mia)).perms) === on(m1.perms), 'and until the host confirms, nothing does');
  await K.yes(host);
  ok(await until(async () => { const a = await K.actions(mia); return a.includes('pin') && !a.includes('mute') && a; }), 'the sheet Mia has open changes with it: Pin appears, Mute is gone');
  ok(await K.told(mia, 'The host changed what you may do here.'), 'and she is told');
  const no = async (who, op, args, status, error, what) => { const r = await server(who, host, op, args); ok(r.status === status && r.error === error, `${what}: refused by the server (${r.status} ${r.error})`); };
  await no(mia, 'mute', { uid: vic.uid, minutes: 5 }, 403, 'forbidden', 'Mia muting past the missing button');
  await no(mia, 'shutdown', { confirm: true, reason: 'just because' }, 403, 'emergency_only', 'Mia ending the live');
  await no(vic, 'warn', { uid: nia.uid }, 403, 'not_a_moderator', 'a viewer warning somebody');
  await no(mia, 'team/add', { uid: vic.uid, role: 'lead', perms: {} }, 403, 'host_only', 'a moderator adding a moderator');
  await no(leo, 'team/update', { uid: leo.uid, perms: {} }, 403, 'host_only', 'a lead changing permissions');
  await no(leo, 'warn', { uid: host.uid }, 403, 'target_is_host', 'warning the host');
  await no(leo, 'mute', { uid: mia.uid, minutes: 5 }, 403, 'target_is_moderator', 'muting another moderator');
  ok(await direct(mia, `await fb.updateDoc(fb.doc(db, 'liveTeams', args.h, 'mods', args.me), { 'perms.mute': true, emergency: true })`, { h: host.uid, me: mia.uid }) === 'permission-denied'
    && await direct(vic, `await fb.updateDoc(fb.doc(db, 'liveRooms', args.h), { ['mods.' + args.me]: 'lead' })`, { h: host.uid, me: vic.uid }) === 'permission-denied', 'nobody can write themselves a permission or a badge in the database');
  await K.setPerms(host, `[data-mod-panel="${mia.uid}"]`, { mute: true });
  await host.page.click(`[data-mod-save="${mia.uid}"]`); await host.page.waitForSelector('.sheet-confirm'); await K.yes(host);
  ok(await until(async () => (await K.actions(mia)).includes('mute')), 'given back, Mute returns');
  await K.closeSheets(host); await K.closeSheets(mia);

  /* ═════ */
  section('Warnings');
  await K.forget(host, omar);
  await Promise.all([K.openPerson(mia, vic), K.openPerson(leo, vic)]);
  await Promise.all([K.act(mia, 'warn'), K.act(leo, 'warn')]);
  await Promise.all([K.send(mia, 'warn', { pick: 'Spam' }), K.send(leo, 'warn', { pick: 'Spam' })]); // at the same moment
  const second = await until(async () => { for (const x of [mia, leo]) if ((await K.text(x, '[data-form="warn"] [data-mod-error]')).includes('just gave them the first warning')) return x; }, 9000);
  const winner = second === mia ? leo : mia;
  ok(second && await K.gone(winner, 'warn') && (await state(vic)).warnings === 1, `two moderators warn Vic at the same moment: one warning counts, and ${second?.name || 'the other'} is told and asked instead of a second one being given`);
  await K.closeSheets(second || leo);
  const card = async x => ({ kind: await x.page.evaluate(() => document.querySelector('[data-mod-card]')?.dataset.modCard || ''), text: await K.text(x, '[data-mod-card]') });
  const c1 = await until(async () => { const c = await card(vic); return c.kind === 'warn' && c; });
  ok(c1?.text.includes('First warning') && c1.text.includes('Reason: Spam') && !/Mia|Leo/.test(c1.text), `Vic sees it with the reason, not who gave it: "${c1?.text}"`);
  await vic.page.click('[data-mod-ok]');
  let lastWarned = 0;
  for (const [n, name] of [[2, 'Second warning'], [3, 'Final warning']]) {
    await K.openPerson(winner, vic);
    ok((await K.text(winner, '[data-status="warn"]')) === `${n - 1} of 3 warnings`, `the moderator's sheet says "${n - 1} of 3 warnings"`);
    await K.act(winner, 'warn'); await K.send(winner, 'warn', { reason: `reason number ${n}` }); lastWarned = Date.now();
    ok(await until(async () => { const c = await card(vic); return c.text.includes(name) && c.text.includes(`reason number ${n}`); }), `Vic sees "${name}"`);
    if (n === 2) await vic.page.click('[data-mod-ok]');
  }
  ok(await K.told(host, 'Vic Vale keeps causing problems: 3 in this live.') && await K.told(omar, 'Vic Vale keeps causing problems: 3 in this live.'), 'the third problem alerts the host and the other moderators');
  await K.openPerson(winner, vic);
  ok((await K.actions(winner)).includes('warn (off)'), 'after the final warning, warning again is switched off');
  await K.closeSheets(winner);
  await vic.page.reload(); await vic.page.waitForSelector('#liveChatInput');
  ok(await until(async () => (await card(vic)).text.includes('Final warning')), 'reloading doesn\'t make an unread warning go away');
  await vic.page.click('[data-mod-ok]');
  await vic.page.reload(); await vic.page.waitForSelector('#liveChatInput'); await wait(2500);
  ok(!(await K.has(vic, '[data-mod-card]')), 'and once read, it stays away');

  /* ═════ */
  section('Mutes');
  await wait(Math.max(0, lastWarned + 10500 - Date.now())); // sooner, Mia would be told about that warning and asked first
  await K.openPerson(mia, vic); await K.act(mia, 'mute'); await K.send(mia, 'mute', { choice: 5, reason: 'arguing with everyone' });
  const c2 = await until(async () => { const c = await card(vic); return c.kind === 'mute' && c; });
  ok(c2?.text.includes('You\'re muted until') && c2.text.includes('arguing with everyone'), `Vic sees until when, and why: "${c2?.text}"`);
  const i1 = await input(vic); await wait(1300); const i2 = await input(vic);
  ok(i1.off && i1.fits && /^(Muted |You're muted · )(5:00|4:5\d)( left)?$/.test(i1.says) && i1.says !== i2.says, `his text box is closed and counts down (${i1.says} → ${i2.says})`);
  ok(await direct(vic, `await L.sendChat(args.h, 'can I still write?')`, { h: host.uid }) === 'permission-denied', 'writing past the closed box is refused by the database');
  await vic.page.reload(); await vic.page.waitForSelector('#liveChatInput');
  ok(await until(async () => (await input(vic)).off), 'reloading doesn\'t lift the mute');
  await K.forget(vic);
  await K.dash(host, 'history');
  const muteRow = host.page.locator('[data-log="mute"]').first(); await muteRow.waitFor();
  const said = (await muteRow.textContent()).replace(/\s+/g, ' ');
  ok(['Muted · 5 minutes', 'Vic Vale', 'arguing with everyone', 'Mia Moon'].every(w => said.includes(w)) && /\d{1,2}:\d{2}/.test(said), `the history has it: ${said}`);
  await muteRow.locator('[data-undo]').click();
  ok(await K.told(vic, 'You can chat again.') && await until(async () => !(await input(vic)).off), 'the host takes it back there: Vic can chat again');
  ok(await until(async () => (await muteRow.textContent()).includes('Taken back by Hana Host')) && !(await muteRow.locator('[data-undo]').count()), 'and the entry says "Taken back by Hana Host"');
  await K.closeSheets(host);
  ok(await K.say(vic, host, 'thanks, I am back'), 'Vic writes again');
  await K.openPerson(leo, gia); await K.act(leo, 'mute'); await K.send(leo, 'mute', { choice: 0 });
  ok(await until(async () => { const i = await input(gia); return i.off && i.fits && ['Muted', 'You\'re muted in this live'].includes(i.says); }) && (await card(gia)).text.includes('for the rest of the live'), 'a mute for the rest of the live says so');
  await gia.page.click('[data-mod-ok]');
  await K.openPerson(leo, gia); await K.act(leo, 'unmute');
  ok(await until(async () => !(await input(gia)).off), 'and can be lifted from the same sheet');

  /* ═════ */
  section('Messages');
  await K.say(vic, host, 'something very rude');
  ok(await until(async () => await lines(nia, 'something very rude') === 1), 'everybody can read Vic\'s rude message');
  await K.openPerson(mia, vic, 'something very rude'); await K.act(mia, 'delete'); await K.send(mia, 'delete', { pick: 'Insults or harassment' });
  ok(await until(async () => await lines(nia, 'something very rude') === 0 && await lines(host, 'something very rude') === 0), 'Mia deletes it: it is gone from every screen');
  await K.dash(host, 'history');
  await host.page.locator('[data-log="delete"] [data-undo]').first().click();
  ok(await until(async () => { const l = await K.chatOf(nia); const a = l.findIndex(m => m.text.includes('thanks, I am back')), b = l.findIndex(m => m.text.includes('something very rude')); return a >= 0 && b === a + 1; }), 'the host puts it back, in its old place');
  await K.closeSheets(host);
  await K.openPerson(leo, mia, 'hello from Mia'); await K.act(leo, 'pin');
  ok(await until(async () => (await Promise.all([vic, host, nia, omar].map(x => K.text(x, '.room-pin:not([hidden])')))).every(t => t.includes('Mia Moon') && t.includes('hello from Mia'))), 'Leo pins Mia\'s message: it stands above everybody\'s chat');
  ok(!(await K.has(vic, '[data-unpin]')) && await K.has(host, '[data-unpin]'), 'only those who may can unpin it');
  await host.page.click('[data-unpin]');
  ok(await until(async () => !(await K.text(vic, '.room-pin:not([hidden])')) && !(await K.text(nia, '.room-pin:not([hidden])'))), 'the host unpins it');
  await K.forget(host, mia, leo);
  await K.say(vic, host, 'free coins at www.not-real.example'); await K.say(vic, host, 'or https://not-real.example/now');
  ok(await K.told(host, 'Vic Vale sent a link.') && await K.told(mia, 'Vic Vale sent a link.'), 'links are pointed out to the host and the moderators');
  await K.dash(leo, 'people'); await leo.page.click('[data-mod-links]'); await K.send(leo, 'links');
  ok(await until(async () => await lines(nia, 'not-real.example') === 0) && await lines(nia, 'thanks, I am back') === 1, 'Leo removes every message with a link in one go; the others stay');
  await K.closeSheets(leo);
  await K.dash(host, 'people'); await K.dash(host, 'team'); await K.forget(host);
  const peopleTab = async () => (await K.text(host, '[data-mod-tab="people"] .badge'));
  const quiet = await peopleTab();
  for (let i = 1; i <= 7; i++) await K.say(gia, host, `spam spam ${i}`);
  ok(await K.told(leo, 'Gia Glen is flooding the chat.'), 'someone flooding the chat is pointed out too');
  ok(!quiet && await until(async () => (await peopleTab()) === '1') && !(await K.toasts(host)).some(t => t.includes('flooding')), 'over an open dashboard nothing pops up: its People tab shows a 1');
  await K.dash(host, 'people');
  ok(await until(async () => (await K.text(host, `[data-watch="${gia.uid}"]`)).includes('is flooding the chat')) && !(await peopleTab()), 'there she is under "Needs attention", and the 1 is gone');
  await K.closeSheets(host);
  await K.openPerson(leo, gia); await K.act(leo, 'clear'); await K.send(leo, 'clear', { pick: 'Spam' });
  ok(await until(async () => (await K.chatOf(nia)).every(l => l.name !== 'Gia Glen')), 'Leo removes all of Gia\'s messages');

  /* ═════ */
  section('Requests and guests');
  await K.forget(leo);
  await gia.page.click('[data-request-seat]');
  ok(await until(async () => (await K.text(leo, '[data-mod-count]')) !== '' && true), 'Gia asks to join the stage: Leo\'s shield shows that something is waiting');
  await K.dash(leo, 'people'); await K.dash(mia, 'people');
  ok(await until(() => K.has(leo, `[data-mod-approve="${gia.uid}"]`)) && !(await K.has(mia, `[data-mod-request="${gia.uid}"]`)), 'Leo can answer it; Mia, without that permission, doesn\'t see it');
  await K.closeSheets(mia);
  await leo.page.click(`[data-mod-approve="${gia.uid}"]`);
  ok(await until(async () => (await room()).seats?.[gia.uid]) && await until(async () => (await K.playing(vic)).includes(gia.uid), 30000), 'approved: Gia is on stage and everybody sees her camera');
  ok(await until(() => K.has(leo, `[data-stage-person="${gia.uid}"]`)), 'the People tab lists her as on stage');
  await K.closeSheets(leo);
  await K.openPerson(leo, nia); await K.closeSheets(leo);
  await nia.page.click('[data-request-seat]');
  await K.dash(leo, 'people'); await leo.page.click(`[data-mod-decline="${nia.uid}"]`);
  ok(await until(async () => (await H.adminGet(`liveRooms/${host.uid}/invites/${nia.uid}`))?.status === 'declined') && !(await room()).seats?.[nia.uid], 'Nia\'s request is declined: she stays a viewer');
  await K.closeSheets(leo);
  ok(await K.has(leo, `.stage [data-manage="${gia.uid}"]`) && !(await K.has(mia, `.stage [data-manage="${gia.uid}"]`)), 'Leo has a ⋯ button on Gia\'s camera; Mia doesn\'t');
  await leo.page.click(`.stage [data-manage="${gia.uid}"]`); await leo.page.waitForSelector('[data-act="unseat"]');
  ok(!(await K.actions(leo)).some(a => a === 'remove' || a === 'block'), 'on stage, "remove" and "block" aren\'t offered: a guest is never disconnected by mistake');
  await no(leo, 'remove', { uid: gia.uid }, 409, 'on_stage', 'removing a guest who is on stage');
  await K.act(leo, 'unseat'); await K.send(leo, 'unseat', { reason: 'shouting over the host' });
  ok(await until(async () => !(await room()).seats?.[gia.uid]) && await until(async () => { const c = await card(gia); return c.kind === 'unseat' && c.text.includes('shouting over the host'); }), 'Leo takes her off the stage: she is told why');
  ok(await until(async () => (await K.playing(gia)).includes(host.uid), 25000) && (await room()).status === 'live', 'and she keeps watching the live as a viewer');
  await gia.page.click('[data-mod-ok]');

  /* ═════ */
  section('On stage in the same instant');
  const as = x => ({ uid: x.uid, name: x.name, avatar: '' }), now = `const r = await fb.getDoc(fb.doc(db, 'liveRooms', args.h)), room = L.normalizeRoom(r.id, r.data());`;
  const places = async () => { const s = (await room()).seats || {}; return [gia, nia].map(x => s[x.uid]?.slot || 0); };
  const offStage = async () => { await direct(host, `for (const u of args.who) await L.unseatGuest(args.h, u);`, { h: host.uid, who: [gia.uid, nia.uid] }); await until(async () => (await places()).join() === '0,0'); };
  // Two invited people accept at once: the host's phone hears about both before the room shows either.
  const together = await direct(host, `${now} let shared = false;
    const stop = L.watchRoom(args.h, x => { const s = Object.values(x?.seats || {}).map(p => p.slot); if (new Set(s).size < s.length) shared = true; });
    await Promise.all(args.who.map(w => L.seatGuest(args.h, w, room))); stop();
    if (shared) throw new Error('two people on one position');`, { h: host.uid, who: [as(gia), as(nia)] });
  ok(together === 'ok' && (await places()).join() === '1,2', `two people accept at once: each gets a position of their own (${together}; ${await places()})`);
  await offStage();
  // Leo approves Nia while the host's phone, which doesn't know yet, seats Gia.
  await nia.page.click('[data-request-seat]'); await until(async () => (await H.adminGet(`liveRooms/${host.uid}/invites/${nia.uid}`))?.status === 'pending');
  await direct(host, `${now} window.__earlier = room;`, { h: host.uid });
  const leoSays = await server(leo, host, 'approve', { uid: nia.uid });
  await direct(host, `await L.seatGuest(args.h, args.who, window.__earlier);`, { h: host.uid, who: as(gia) });
  ok(leoSays.ok && await until(async () => (await places()).join() === '2,1'), `Leo lets Nia on stage while the host's phone seats Gia: Nia, who was first, keeps her position and Gia gets the next one (${await places()})`);
  ok(await until(async () => { const p = await K.playing(vic); return p.includes(gia.uid) && p.includes(nia.uid); }, 40000), 'and everybody sees both cameras');
  await offStage();

  /* ═════ */
  section('Removing, blocking and letting back in');
  ok(await until(async () => (await K.playing(vic)).includes(host.uid), 20000) && await K.linkedTo(host, vic.uid), 'Vic is watching the host\'s camera');
  await K.openPerson(leo, vic, 'thanks, I am back'); await K.act(leo, 'remove'); await K.send(leo, 'remove', { reason: 'insults' });
  const outText = await until(async () => await K.has(vic, '[data-removed="remove"]') && (await K.text(vic, '[data-removed]')).includes('Reason: insults') && K.text(vic, '[data-removed]'));
  ok(outText, `Vic is out of the live, and told why: "${outText}"`);
  ok(await until(async () => !(await K.linkedTo(host, vic.uid))) && !(await vic.page.evaluate(() => (window.__legendsStages || []).some(s => s.active))), 'his video connection is closed on both sides');
  await K.dash(host, 'people');
  ok(await until(() => host.page.evaluate(uid => !document.querySelector(`[data-watching="${uid}"]`), vic.uid)), 'and he is no longer counted as watching');
  await K.closeSheets(host);
  await vic.page.locator('[data-removed] .btn', { hasText: 'Live Feed' }).click(); await wait(600);
  await H.go(vic.page, `/live/${host.uid}`); await vic.page.waitForSelector('#liveChatInput');
  ok(await until(async () => (await K.playing(vic)).includes(host.uid), 25000) && !(await K.has(vic, '[data-removed]')), 'removed is not blocked: he can come back and watch');
  await K.openPerson(leo, vic, 'thanks, I am back'); await K.act(leo, 'block'); await K.send(leo, 'block', { pick: 'Insults or harassment' });
  ok(await until(() => K.has(vic, '[data-removed="block"]')), 'blocked: he is out again, and told that he can\'t come back to this live');
  await vic.page.reload();
  ok(await until(() => K.has(vic, '[data-removed="block"]'), 15000), 'opening the live again shows the same');
  ok(await direct(vic, `await L.sendChat(args.h, 'let me in')`, { h: host.uid }) === 'permission-denied' && await direct(vic, `await L.requestSeat(args.h)`, { h: host.uid }) !== 'ok', 'he can\'t write or ask to join the stage past that screen');
  // A changed app that ignores the block and connects to the live's video by itself
  await vic.page.evaluate(async h => {
    const { LiveStage } = await import('/legends/js/services/media.js'), L = await import('/legends/js/services/live.js');
    window.__rogue = new LiveStage({ onUpdate() {}, onState() {}, policy: { isPublisher: u => u === h } });
    await window.__rogue.connect(L.roomNameFor(h), { publish: false });
  }, host.uid);
  await until(() => host.page.evaluate(uid => (window.__legendsStages || []).some(s => s.active && s.peers.has(uid)), vic.uid), 8000);
  await wait(5000);
  const stolen = await vic.page.evaluate(async h => { const c = window.__rogue.conns.get(h); if (!c) return 0; let n = 0; (await c.pc.getStats()).forEach(r => { if (r.type === 'inbound-rtp') n += r.bytesReceived; }); return n; }, host.uid);
  ok(stolen === 0 && !(await K.linkedTo(host, vic.uid)), `a changed app that connects anyway gets no picture and no sound: the host's phone refuses it (${stolen} bytes)`);
  await vic.page.evaluate(() => window.__rogue.disconnect());
  await K.dash(host, 'people');
  const row = host.page.locator(`[data-watch="${vic.uid}"]`); await row.waitFor();
  ok((await row.textContent()).includes('Blocked from this live'), 'the host finds him under "Needs attention"');
  await row.click(); await host.page.waitForSelector('[data-act="allow"]'); await K.act(host, 'allow');
  ok(await until(() => K.has(vic, '[data-removed="back"] [data-come-back]')), 'the host lets him back in: his screen says so');
  await vic.page.click('[data-come-back]');
  ok(await until(async () => (await K.playing(vic)).includes(host.uid), 25000), 'one tap, and he is watching again');
  await K.closeSheets(host);

  /* ═════ */
  section('Between the host and the moderators');
  await K.forget(host, mia, leo, vic);
  await K.openPerson(mia, vic, 'thanks, I am back'); await K.act(mia, 'report'); await K.send(mia, 'report', { reason: 'he is writing to people privately too' });
  ok(await K.told(host, 'Mia Moon about Vic Vale: he is writing to people privately too'), 'Mia reports a problem to the host, who sees it at once');
  await K.dash(host, 'chat'); await host.page.click(`[data-dest="${mia.uid}"]`);
  ok(await until(async () => (await K.text(host, '[data-mod-chat]')).includes('About Vic Vale')), 'it is in their private conversation, with whom it is about');
  await host.page.fill('[data-mod-say]', 'thank you, keep an eye on him'); await host.page.click('[data-mod-send]');
  ok(await K.told(mia, 'Hana Host: thank you, keep an eye on him') && !(await K.toasts(leo)).some(t => t.includes('keep an eye')), 'the host answers her; Leo doesn\'t get that');
  ok(await direct(leo, `await fb.getDocs(fb.query(fb.collection(db, 'liveTeams', args.h, 'mods', args.m, 'chat'), fb.limit(5)))`, { h: host.uid, m: mia.uid }) === 'permission-denied', 'and can\'t read it in the database');
  await K.closeSheets(host);
  // The host's own confirmation from the step before ("… can come back") has had its 3.5 seconds: only the moderators' messages count here.
  await until(() => host.page.evaluate(() => !document.querySelector('.toast')), 8000);
  for (const t of ['first thing', 'second thing', 'third thing']) await server(mia, host, 'say', { to: host.uid, text: t });
  await K.told(host, 'third thing'); await wait(200);
  const onTop = await host.page.evaluate(() => [...document.querySelectorAll('.toast')].map(t => t.textContent));
  ok(onTop && onTop.length <= 2 && onTop.some(t => t.includes('third thing')), `three messages in a row: at most two are on the live at once, the newest among them (${JSON.stringify(onTop)})`);
  await K.dash(leo, 'chat'); await leo.page.fill('[data-mod-say]', 'I take the left side of the chat'); await leo.page.click('[data-mod-send]');
  await K.dash(mia, 'chat'); await K.dash(host, 'chat'); await host.page.click('[data-dest="team"]');
  ok(await until(async () => (await K.text(mia, '[data-mod-chat]')).includes('I take the left side') && (await K.text(host, '[data-mod-chat]')).includes('I take the left side')), 'the team chat reaches every moderator and the host');
  await K.dash(host, 'team'); await host.page.locator('.mod-setting .switch').click();
  ok(await until(() => mia.page.isDisabled('[data-mod-say]')) && (await K.text(mia, '.mod-chat-pane')).includes('The host turned the team chat off'), 'the host turns the team chat off: the moderators\' box closes');
  await no(mia, 'say', { to: 'team', text: 'hello?' }, 403, 'channel_off', 'writing to it anyway');
  await K.forget(host);
  await mia.page.click('[data-mod-alert]'); await K.send(mia, 'alert', { reason: 'someone is showing a weapon' });
  ok(await K.told(host, 'Emergency from Mia Moon: someone is showing a weapon'), 'an emergency is shown to the host even over the open dashboard');
  await K.closeSheets(host);
  ok(await until(async () => (await Promise.all([host, omar].map(async x => (await card(x)).text))).every(t => t.includes('Emergency from Mia Moon') && t.includes('someone is showing a weapon'))), 'an emergency still reaches everyone, on top of whatever they do');
  await host.page.click('[data-mod-ok]'); await omar.page.click('[data-mod-ok]');
  const publicText = JSON.stringify(await K.messages(host));
  ok(!/weapon|left side|privately too|keep an eye|Emergency/.test(publicText) && !(await K.has(vic, '[data-mod-card]')) && !(await K.toasts(vic)).some(t => /weapon|left side|Emergency/.test(t)), 'none of it is in the public chat, or on a viewer\'s screen');
  ok(await direct(vic, `await fb.getDocs(fb.query(fb.collection(db, 'liveTeams', args.h, 'lives', args.l, 'chat'), fb.limit(5)))`, { h: host.uid, l: String(await K.liveKey(host)) }) === 'permission-denied', 'and a viewer can\'t read it in the database');
  await K.closeSheets(mia); await K.closeSheets(leo);

  /* ═════ */
  section('The history');
  await K.dash(host, 'history');
  const all = await K.log(host);
  const shown = await until(async () => { const n = await host.page.$$eval('[data-log]', l => l.length); return n === Math.min(50, all.length) && n; });
  ok(shown && all.every(e => e.by?.name && e.atMs > 0 && typeof e.reason === 'string' && 'reversed' in e), `every action is there: ${shown} entries, each with who did it, when, the reason and whether it was taken back`);
  await host.page.fill('.mod-pane .mod-find', 'nia');
  ok(await until(async () => (await host.page.$$eval('[data-log]', l => l.map(e => e.textContent))).every(t => t.includes('Nia Nash'))), 'it can be searched by name');
  await host.page.fill('.mod-pane .mod-find', ''); await host.page.click('[data-log-kind="message"]');
  ok(await until(async () => { const l = await host.page.$$eval('[data-log]', l => l.map(e => e.dataset.log)); return l.length && l.every(a => ['delete', 'clear', 'links', 'pin', 'unpin', 'reverse'].includes(a)); }), 'and filtered by kind');
  await K.closeSheets(host);
  ok(await direct(leo, `await fb.getDocs(fb.query(fb.collection(db, 'liveTeams', args.h, 'log'), fb.limit(5)))`, { h: host.uid }) === 'permission-denied', 'only the host can read it');

  /* ═════ */
  section('Removing a moderator');
  await K.forget(mia);
  await K.dash(mia, 'people');
  await K.dash(host, 'team'); await host.page.click(`[data-mod="${mia.uid}"] .mod-row-head`); await host.page.click(`[data-mod-remove="${mia.uid}"]`);
  await host.page.waitForSelector('.sheet-confirm');
  ok((await K.text(host, '.sheet-confirm')).includes('Remove Mia Moon as a moderator?') && !!(await rec(mia)), 'the host is asked first');
  await K.yes(host);
  ok(await until(async () => !(await rec(mia))) && await until(async () => !(await K.has(mia, '.mod-dash')) && !(await K.has(mia, '[data-mod-open]'))) && await K.told(mia, 'You\'re no longer a moderator of this live.'), 'at once, Mia\'s open dashboard closes and her shield is gone');
  await no(mia, 'warn', { uid: vic.uid }, 403, 'not_a_moderator', 'Mia warning somebody after that');
  ok(await until(async () => (await K.chatOf(vic)).filter(l => l.name === 'Mia Moon').every(l => !l.badge)), 'her badge disappears from the chat');
  await K.closeSheets(host);
  await K.dash(omar, 'me'); await omar.page.click('[data-step-down]'); await omar.page.waitForSelector('.sheet-confirm'); await K.yes(omar);
  ok(await until(async () => !(await rec(omar)) && !(await K.has(omar, '[data-mod-open]'))), 'a moderator can step down by themselves');
  const left = (await H.adminList(K.team(host, 'mods'))).map(m => m.id);
  ok(left.length === 1 && left[0] === leo.uid && (await room()).status === 'live', 'Leo is still there, and the live went on through all of it');

  /* ═════ */
  section('The one-minute mute');
  if (Date.now() < niaUntil) await wait(niaUntil - Date.now() + 1500);
  const opened = await until(() => nia.page.evaluate(() => window.__opened), 5000);
  ok(opened && opened >= niaUntil - 300 && opened - niaUntil < 2500, `Nia's text box opened by itself when the minute was over (${opened ? ((opened - niaUntil) / 1000).toFixed(1) : '?'} s after)`);
  ok(await K.told(nia, 'Your mute is over. You can chat again.') && await K.say(nia, host, 'I can write again'), 'she is told, and can write again');

  await K.finish('LIVE MODERATORS');
})().catch(e => { console.error('CRASH', e); process.exit(1); });

/**
 * e2e-live-mods-shutdown.cjs — the EMERGENCY SHUTDOWN of a live by a trusted moderator, in real
 * browsers (LEGENDS_LIVE_MODERATORS.md), against the emulators + local Worker, with real video.
 *
 *   · off for everyone until the host gives it, to two moderators at most, with a confirmation, and
 *     taken back at once; a moderator with every other permission can't end the live
 *   · END HOST'S LIVESTREAM explains what happens, wants a reason and a clear yes, and can be cancelled
 *   · either trusted moderator ends the live on their own (one live each)
 *   · with a guest on stage, a battle running, a recording and real gifts: everybody is disconnected,
 *     the running battle stops without a winner, the finished one, the gifts and coins and the
 *     statistics stay as they were, the replay is saved
 *   · the host is told who, when and why: on the screen, in the notifications, in the history
 *   · it opens nothing else of the host's: messages, wallet, earnings, settings, account
 *   · every other moderator action during a battle leaves the battle, the guests and their
 *     connections alone; a competitor can't be taken off the stage without being asked
 *   · with a second host's live linked and a Host vs Host battle on: only the one live ends
 *   · a host whose phone was offline finds out when it is back; the live stays ended; going live
 *     again works, with the saved moderators and without the temporary one, the mutes and the blocks
 *
 *   node legends/tests/e2e-live-mods-shutdown.cjs   (emulators + static server + worker-dev running)
 */
const { kit, H, wait, until } = require('./live-mods-kit.cjs');

(async () => {
  const K = await kit(), { ok, section, server, direct } = K;
  const host = await K.mk('Hana Host', 'hanaend'), leo = await K.mk('Leo Lane', 'leoend'), mia = await K.mk('Mia Moon', 'miaend'), omar = await K.mk('Omar Oak', 'omarend');
  const gia = await K.mk('Gia Glen', 'giaend'), vic = await K.mk('Vic Vale', 'vicend'), dana = await K.mk('Dana Dee', 'danaend');
  const room = (h = host) => K.roomDoc(h), rec = x => H.adminGet(K.team(host, `mods/${x.uid}`));
  const same = (a, b) => { const c = v => (Array.isArray(v) ? v.map(c) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, c(v[k])])) : v); return JSON.stringify(c(a)) === JSON.stringify(c(b)); };
  const closed = x => x.page.evaluate(() => !(window.__legendsStages || []).some(s => s.active) && ![...document.querySelectorAll('.stage video')].some(v => v.srcObject?.active && !v.paused && v.srcObject.getTracks().some(t => t.readyState === 'live' && !t.muted)));
  const seat = async g => {
    await host.page.evaluate(async ({ h, g }) => {
      const L = await import('/legends/js/services/live.js'), { db } = await import('/legends/js/core/firebase.js'), { doc, getDoc } = await import('/legends/js/core/fb.js');
      const r = await getDoc(doc(db, 'liveRooms', h)); await L.inviteToSeat(h, g, L.normalizeRoom(r.id, r.data()));
    }, { h: host.uid, g: { uid: g.uid, name: g.name, avatar: '' } });
    await g.page.click('[data-accept]');
    return until(async () => (await room()).seats?.[g.uid]);
  };
  const battle = len => host.page.evaluate(async ({ h, g, len }) => {
    const SB = await import('/legends/js/services/battle-session.js');
    return SB.startStageBattle({ hostUid: h.uid, format: '1v1', teamOf: { [h.uid]: 't0', [g.uid]: 't1' }, people: [h, g], durationSec: len });
  }, { h: { uid: host.uid, name: host.name, avatar: '' }, g: { uid: gia.uid, name: gia.name, avatar: '' }, len }).then(r => r?.id || r);
  await H.adminSet(`wallets/${vic.uid}`, { uid: vic.uid, shadowCoins: 5000 });

  const first = await K.startLive(host, 'An evening with Hana', { record: true });
  await K.join(host, leo, mia, omar, gia, vic);
  await K.addMod(host, leo, { role: 'lead', saved: true }); await K.addMod(host, mia, { saved: true }); await K.addMod(host, omar, { all: true });
  await K.closeSheets(host);
  ok(await seat(gia), 'Hana is live with a guest, three moderators and a viewer');
  await K.say(vic, host, 'good evening');
  const firstBattle = await battle(30);
  ok(firstBattle && await until(() => vic.page.$(`[data-stage-flame="${gia.uid}"]`), 15000), 'a first battle starts');
  // Taps count once the 3-2-1 is over. They come now, not later: on a busy computer the checks below can
  // take longer than the battle.
  await until(async () => { const b = await H.adminGet(`battles/${firstBattle}`); return b.status === 'active' && Date.now() > b.startsAt; }, 15000);
  await until(() => vic.page.evaluate(() => !document.querySelector('[data-countdown]')), 8000);
  for (let i = 0; i < 4; i++) { await vic.page.click(`[data-stage-flame="${gia.uid}"]`).catch(() => {}); await wait(60); }
  await until(async () => (await H.adminGet(`battles/${firstBattle}`)).scores?.t1 > 0, 10000);

  /* ═════ */
  section('Who may end the live');
  const perms = await Promise.all([leo, mia, omar].map(rec));
  ok(perms.every(p => p.emergency === false), 'nobody has the emergency shutdown to begin with, not even the lead moderator');
  await K.dash(leo, 'me'); await K.dash(omar, 'me');
  ok(!(await K.has(leo, '[data-shutdown]')) && !(await K.has(omar, '[data-shutdown]')), 'and nobody\'s dashboard has the button');
  const tryEnd = (x, more = {}) => server(x, host, 'shutdown', { confirm: true, reason: 'trying to end it', ...more });
  ok((await tryEnd(leo)).error === 'emergency_only' && (await tryEnd(omar)).error === 'emergency_only' && (await tryEnd(vic)).error === 'not_a_moderator', 'the server refuses the lead moderator, a moderator with all 13 permissions, and a viewer');
  const q1 = await K.emergency(host, leo, true);
  ok(q1.includes('Let Leo Lane end your live?') && q1.includes('no access to your account, private messages, coins or settings'), 'the host is asked, and told what it means');
  ok((await rec(leo)).emergency === true && await until(() => K.has(leo, '[data-shutdown]')), 'Leo\'s open dashboard shows END HOST\'S LIVESTREAM at once');
  await K.emergency(host, mia, true);
  ok(await until(async () => (await K.text(host, '[data-emergency-panel] .mod-fold-head')).includes('2 of 2')) && await host.page.isDisabled(`[data-emergency="${omar.uid}"] input`), 'Mia gets it too: 2 of 2, and Omar\'s switch is closed');
  const third = await server(host, host, 'team/emergency', { uid: omar.uid, on: true });
  ok(third.error === 'emergency_full' && !(await rec(omar)).emergency, 'the server refuses a third one, also from the host');
  await K.dash(mia, 'me'); await mia.page.waitForSelector('[data-shutdown]');
  await K.emergency(host, mia, false);
  ok(await until(async () => !(await K.has(mia, '[data-shutdown]'))) && (await tryEnd(mia)).error === 'emergency_only' && (await rec(mia)).perms.warn === true, 'taken back from Mia: her button is gone at once, the server refuses her, she is still a moderator');
  await K.emergency(host, mia, true);
  ok((await room()).status === 'live', 'the live goes on through all of this');
  await K.closeSheets(host); await K.closeSheets(mia); await K.closeSheets(omar);

  /* ═════ */
  section('A gift, and a finished battle');
  const gift = await vic.page.evaluate(async h => { const G = await import('/legends/js/services/gifts.js'); await G.loadCatalog(); const g = [...G.getCatalog()].filter(g => g.coins >= 50).sort((a, b) => a.coins - b.coins)[0]; const r = await G.sendGift(g.id, h, { type: 'live', id: h }); return { ...r, giftId: g.id }; }, host.uid);
  ok(gift.ok && gift.balance === 5000 - gift.coins, `Vic sends a real gift (${gift.coins} coins)`);
  const b1 = await until(async () => { const b = await H.adminGet(`battles/${firstBattle}`); return b.status === 'ended' && b.winner && b; }, 60000, 500);
  ok(b1 && b1.winner === 't1', `the first battle finishes: Gia wins ${b1?.scores?.t1}–${b1?.scores?.t0}`);
  await H.adminSet(`battleStats/${host.uid}`, { uid: host.uid, wins: 12, losses: 3, streak: 4, best: 6 }); // from earlier Host vs Host battles
  await host.page.click('[data-close-battle]');
  await until(async () => !(await room()).battleId, 15000);
  const secondBattle = await battle(300);
  ok(await until(async () => (await H.adminGet(`battles/${secondBattle}`))?.status === 'active' && (await room()).battleId === secondBattle), 'a second battle is running');

  /* ═════ */
  section('Moderating while a battle is on');
  await K.join(host, dana);
  const fight = async () => { const b = await H.adminGet(`battles/${secondBattle}`), r = await room(); return JSON.stringify([b.status, b.endsAt, b.participants, b.teamOf, b.removed || [], r.status, r.battleId, Object.keys(r.seats || {}).sort()]); };
  /** The very connections between two phones: a new one would carry a new mark. */
  const wire = (x, uid) => x.page.evaluate(uid => (window.__legendsStages || []).filter(s => s.active).flatMap(s => [...s.conns]).filter(([u]) => u === uid).map(([, c]) => { c.pc.__mark = c.pc.__mark || Math.random().toString(36).slice(2); return `${c.pc.__mark} ${c.pc.connectionState}`; }).join(), uid);
  const wires = async () => JSON.stringify([await wire(host, gia.uid), await wire(gia, host.uid), await wire(vic, host.uid), await wire(vic, gia.uid)]);
  const fight0 = await fight(), wires0 = await wires();
  await K.say(vic, host, 'something rude about the guest'); await K.say(dana, host, 'look at www.not-real.example'); await K.say(mia, host, 'Tap for Gia!');
  const did = {}; const note = async (what, p) => { const r = await p; did[what] = r.ok === true ? 'ok' : r.error; };
  const rude = (await K.messages(host)).find(m => m.text === 'something rude about the guest'), tapFor = (await K.messages(host)).find(m => m.text === 'Tap for Gia!');
  await note('warn', server(leo, host, 'warn', { uid: vic.uid, reason: 'Insults' })); await note('delete', server(leo, host, 'delete', { message: rude.id }));
  await note('mute', server(leo, host, 'mute', { uid: vic.uid, minutes: 1 })); await note('unmute', server(leo, host, 'unmute', { uid: vic.uid }));
  await note('pin', server(leo, host, 'pin', { message: tapFor.id })); await note('links', server(leo, host, 'links')); await note('unpin', server(leo, host, 'unpin'));
  await note('report', server(leo, host, 'report', { text: 'all fine here' })); await note('say', server(leo, host, 'say', { to: 'team', text: 'good battle' })); await note('alert', server(leo, host, 'alert', { text: 'only a test alarm' }));
  await note('remove', server(leo, host, 'remove', { uid: dana.uid, reason: 'only links' }));
  ok(Object.values(did).every(v => v === 'ok') && await until(() => K.has(dana, '[data-removed]')), `Leo warns, mutes, deletes, pins, clears links, reports, writes, sounds the alarm and removes a viewer (${Object.keys(did).length} actions)`);
  await host.page.click('[data-mod-ok]').catch(() => {}); await wait(1500);
  ok((await fight()) === fight0 && (await wires()) === wires0 && await K.has(vic, `[data-stage-flame="${gia.uid}"]`), 'the battle, the stage and every connection are exactly as before');
  await K.dash(leo, 'people'); await leo.page.click(`[data-stage-person="${gia.uid}"]`); await K.act(leo, 'unseat'); await K.send(leo, 'unseat', { reason: 'by mistake' });
  ok(await until(async () => (await K.text(leo, '[data-form="unseat"]')).includes('They\'re competing in the battle right now.')) && (await K.text(leo, '[data-form="unseat"] [data-confirm]')) === 'Take them out of the battle', 'taking a competitor off the stage isn\'t done at once: he is told what it means and asked again');
  await K.closeSheets(leo);
  ok((await fight()) === fight0 && (await wires()) === wires0, 'he leaves it: nothing happened to her or to the battle');

  /* ═════ */
  section('What must be kept, and what stays closed');
  const kept = async () => ({
    battle: await H.adminGet(`battles/${firstBattle}`), stats: (await H.adminList('battleStats')).sort((a, b) => (a.id < b.id ? -1 : 1)),
    wallets: await H.adminGet(`wallets/${vic.uid}`), earned: await H.adminGet(`creatorEarnings/${host.uid}`), gifts: await H.adminList('giftTransactions'),
    account: (({ isLive, ...u }) => u)(await H.adminGet(`users/${host.uid}`)),
  });
  const before = await kept();
  ok(before.battle.winner && before.stats.length === 1 && before.gifts.length === 1 && before.earned, 'there are a finished result, battle statistics, a gift and earnings to keep');
  // The rest of the host's account stays closed to a trusted moderator
  await H.adminSet(`waveDMs/${[host.uid, vic.uid].sort().join('_')}`, { participants: [host.uid, vic.uid], lastMessage: 'private words' });
  await H.adminSet(`wallets/${host.uid}`, { uid: host.uid, shadowCoins: 77 });
  await H.adminSet(`users/${host.uid}/private/settings`, { phone: 'secret' });
  const peek = {}; for (const [what, path] of Object.entries({ messages: ['waveDMs', [host.uid, vic.uid].sort().join('_')], wallet: ['wallets', host.uid], earnings: ['creatorEarnings', host.uid], payouts: ['paypalAccounts', host.uid], settings: ['users', host.uid, 'private', 'settings'], inbox: ['liveTeams', host.uid, 'log', 'x'] })) {
    peek[what] = await direct(leo, 'await fb.getDoc(fb.doc(db, ...args.path))', { path });
  }
  peek.profile = await direct(leo, `await fb.updateDoc(fb.doc(db, 'users', args.h), { bio: 'changed' })`, { h: host.uid });
  ok(Object.values(peek).every(v => v === 'permission-denied'), `Leo can't open the host's messages, wallet, earnings, payouts, settings or history, or change the profile (${Object.keys(peek).join(', ')}: all refused)`);

  /* ═════ */
  section('END HOST\'S LIVESTREAM');
  await K.forget(host);
  await K.dash(leo, 'me'); await leo.page.click('[data-shutdown]'); await leo.page.waitForSelector('[data-form="shutdown"]');
  const says = await K.text(leo, '[data-form="shutdown"]');
  ok(['All guests and viewers are disconnected', 'a battle that is still running stops', 'gifts and statistics are kept', 'Hana Host is told'].every(t => says.includes(t)), 'it explains what will happen before anything does');
  const goBtn = '[data-form="shutdown"] [data-confirm]', yesSwitch = '[data-form="shutdown"] .mod-agree .switch', why = '[data-form="shutdown"] [data-mod-reason]';
  ok((await K.text(leo, goBtn)) === 'END HOST\'S LIVESTREAM' && await leo.page.isDisabled(goBtn), 'the button is closed at first');
  await leo.page.fill(why, 'A stranger broke into the room'); const onlyReason = await leo.page.isDisabled(goBtn);
  await leo.page.fill(why, ''); await leo.page.click(yesSwitch); const onlyYes = await leo.page.isDisabled(goBtn);
  await leo.page.fill(why, 'A stranger broke into the room');
  ok(onlyReason && onlyYes && await leo.page.isEnabled(goBtn), 'it opens only with a reason and the switch "I understand"');
  await K.shot(leo, '120-mod-shutdown-dialog');
  await leo.page.locator('[data-form="shutdown"] .btn', { hasText: 'Cancel' }).click(); await wait(800);
  ok((await room()).status === 'live', 'cancelled: the live goes on');
  ok((await server(leo, host, 'shutdown', { reason: 'no confirmation sent' })).error === 'confirmation_required' && (await server(leo, host, 'shutdown', { confirm: true, reason: '' })).error === 'reason_required' && (await room()).status === 'live', 'the server wants the confirmation and the reason as well');
  const recording = await until(async () => (await room()).recording?.state === 'on' && (await H.adminList('videos')).find(v => v.kind === 'replay' && v.creatorId === host.uid), 5000);
  await leo.page.click('[data-shutdown]'); await leo.page.waitForSelector('[data-form="shutdown"]');
  await leo.page.click(yesSwitch); await leo.page.fill(why, 'A stranger broke into the room');
  const t0 = Date.now(); await leo.page.click(goBtn);
  const over = await until(async () => { const r = await room(); return r.status === 'ended' && r; });
  ok(over && over.endedBy === 'moderator' && over.isLive === false && !Object.keys(over.seats || {}).length && !over.battleId && !over.recording, `the live is over ${((Date.now() - t0) / 1000).toFixed(1)} s after the tap: nobody on stage, no battle`);
  const everyone = [host, leo, mia, omar, gia, vic];
  ok((await Promise.all(everyone.map(x => until(async () => await K.has(x, '.room-ended') && await closed(x), 12000)))).every(Boolean), 'all six phones show the end and are disconnected, camera and sound');
  const vt = await K.text(vic, '.room-ended'), gt = await K.text(gia, '.room-ended'), lt = await K.text(leo, '.room-ended');
  ok([vt, gt].every(t => t.includes('It was ended by the moderators of this live.') && !t.includes('Leo')) && lt.includes('You ended it.'), 'guests and viewers are told the moderators ended it, without a name; Leo sees that he did');
  ok(await until(async () => (await K.text(host, '[data-ended-by-moderator]')).includes('Leo Lane (@leoend) ended your live')) && (await K.text(host, '[data-ended-why]')) === 'Reason: A stranger broke into the room' && /\d{1,2}:\d{2}/.test(await K.text(host, '[data-ended-by-moderator]')), 'the host sees who ended it, when and why');
  ok(await K.told(host, 'Leo Lane ended your live. Reason: A stranger broke into the room'), 'also on top of the replay window');
  const b2 = await H.adminGet(`battles/${secondBattle}`);
  ok(b2.status === 'cancelled' && !b2.winner, 'the running battle stopped without a winner');
  const after = await kept();
  for (const [k, name] of [['battle', 'the finished battle\'s result'], ['stats', 'the battle statistics'], ['wallets', 'the sender\'s coins'], ['earned', 'the host\'s earnings'], ['gifts', 'the gift records'], ['account', 'the host\'s account']]) ok(same(before[k], after[k]), `${name}: unchanged`);
  // The replay
  ok(recording && await until(() => K.has(host, '[data-replay-save], .replay-saving'), 15000), 'the host\'s phone finishes the recording and offers to save it');
  await K.shot(host, '121-mod-shutdown-host');
  const replay = await until(async () => { const v = await H.adminGet(`videos/${recording.id}`); return v.status !== 'recording' && v; }, 40000, 500);
  ok(replay && Number(replay.duration || replay.durationSec || replay.replay?.durationSec || replay.replay?.duration || 1) > 0 && replay.status !== 'failed', `the replay is kept (${replay?.status})`);
  await K.closeSheets(host);
  // Where the host finds it afterwards
  await host.page.click('[data-mod-history-open]');
  const entry = host.page.locator('[data-log="shutdown"]'); await entry.waitFor();
  const line = (await entry.textContent()).replace(/\s+/g, ' ');
  ok(['Ended the livestream', 'An evening with Hana', '1 guest', 'A battle was stopped without a winner', 'A replay was being recorded', 'A stranger broke into the room', 'Leo Lane'].every(t => line.includes(t)) && !(await entry.locator('[data-undo]').count()), `the history has it all: ${line}`);
  await K.shot(host, '122-mod-shutdown-history');
  await K.closeSheets(host);
  await H.go(host.page, '/notifications');
  ok(await until(async () => (await host.page.textContent('#app, body')).includes('Your moderator Leo Lane (@leoend) ended your live')), 'and so do the host\'s notifications');
  ok((await tryEnd(leo)).error === 'not_live' && (await host.page.evaluate(async h => { const L = await import('/legends/js/services/live.js'); await L.heartbeat(h); await L.markBack?.(h); return true; }, host.uid).catch(() => true)) && (await room()).status === 'ended', 'it can\'t be ended twice, and the host\'s phone doesn\'t bring it back to life');

  /* ═════ */
  section('The host goes live again, and the other trusted moderator');
  await H.adminSet(`liveRooms/${host.uid}`, { ...(await room()), startedAt: new Date(first.startedAt), endedAt: new Date(over.endedAt), createdAt: new Date(first.createdAt || first.startedAt), mutedUids: [vic.uid], mutes: { [gia.uid]: Date.now() + 9e6 }, removed: { [vic.uid]: { at: 5, block: true } }, pinned: { id: 'x', uid: vic.uid, name: 'Vic', text: 'old' } });
  const again = await K.startLive(host, 'Hana is back');
  ok(again && again.startedAt !== first.startedAt && !again.endedBy && !again.endedLog, 'Hana goes live again');
  ok(same(again.mods, { [leo.uid]: 'lead', [mia.uid]: 'mod' }) && !again.mutedUids.length && !Object.keys(again.mutes).length && !Object.keys(again.removed).length && !again.pinned, 'the saved moderators are there from the start; the one for the last live isn\'t, and mutes, blocks and the pinned message are gone');
  await K.join(host, leo, mia, omar, vic);
  ok(await until(async () => await K.has(leo, '[data-mod-open]') && await K.has(mia, '[data-mod-open]')) && !(await K.has(omar, '[data-mod-open]')) && (await server(omar, host, 'warn', { uid: vic.uid })).error === 'not_a_moderator', 'Leo and Mia have their shield, Omar doesn\'t, and the server refuses him');
  ok(await K.say(vic, host, 'hello again Hana') && !(await K.text(mia, '.room-chat')).includes('good evening'), 'Vic can chat again; the last live\'s chat isn\'t shown');
  // A second host, co-hosting with Hana, and a Host vs Host battle between the two
  await K.startLive(dana, 'Dana\'s own live');
  await dana.page.click('[data-battle-btn]'); await dana.page.locator(`[data-link-invite="${host.uid}"]:not([disabled])`).click(); await dana.page.keyboard.press('Escape');
  await host.page.locator(`[data-link-accept="${dana.uid}"]:not([disabled])`).click();
  ok(await until(async () => (await room()).link?.uid === dana.uid && (await room(dana)).link?.uid === host.uid, 15000), 'Dana, live as well, co-hosts with her');
  const duelId = await dana.page.evaluate(async t => { const B = await import('/legends/js/services/battles.js'); return (await B.invite({ hostId: t.uid, hostName: t.name }, 180)).id; }, { uid: host.uid, name: host.name });
  await host.page.locator(`[data-accept-battle="${duelId}"]:not([disabled])`).click();
  ok(await until(async () => (await H.adminGet(`battles/${duelId}`))?.status === 'active' && (await room()).battleId === duelId && (await room(dana)).battleId === duelId, 20000), 'and they battle, host against host');
  await K.dash(mia, 'me'); await mia.page.click('[data-shutdown]'); await mia.page.waitForSelector('[data-form="shutdown"]');
  await mia.page.click(yesSwitch); await mia.page.fill(why, 'Hana does not answer us any more');
  await host.ctx.setOffline(true); await wait(500); // Hana's phone loses its connection
  await mia.page.click(goBtn);
  ok(await until(async () => (await room()).status === 'ended') && (await until(async () => (await K.text(mia, '.room-ended')).includes('You ended it.'))), 'Mia, the other trusted moderator, ends this one on her own, while Hana\'s phone has no connection');
  ok(await until(async () => { const r = await room(dana); return r.status === 'live' && !r.battleId && !r.link; }, 25000) && !(await K.has(dana, '.room-ended')), 'Dana\'s live goes on: the battle and the link are gone from it, nothing else');
  const duel = await H.adminGet(`battles/${duelId}`);
  ok(duel.status === 'cancelled' && !duel.winner, 'their battle stopped without a winner');
  ok(await until(() => dana.page.evaluate(uid => { const v = document.querySelector(`.stage [data-seat="${uid}"] video`); return !!v && v.videoWidth > 0; }, dana.uid)) && !(await dana.page.evaluate(() => !!document.querySelector('[data-battle-timer]'))), 'and Dana\'s stage is hers again');
  await host.ctx.setOffline(false);
  ok(await until(async () => (await K.text(host, '[data-ended-by-moderator]')).includes('Mia Moon (@miaend) ended your live'), 40000) && (await room()).status === 'ended', 'back online, Hana\'s phone shows that Mia ended it; the live stays ended');
  await K.closeSheets(host);
  const last = await K.startLive(host, 'Third time');
  ok(last?.status === 'live', 'and she can go live again');

  await K.finish('EMERGENCY SHUTDOWN');
})().catch(e => { console.error('CRASH', e); process.exit(1); });

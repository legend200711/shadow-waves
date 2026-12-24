/**
 * e2e-live-mods-refused.cjs — the database REFUSES the moderators' data at first, as it does until new
 * security rules are published and for some minutes after that (LEGENDS_LIVE_MODERATORS.md), in real
 * browsers against the emulators + local Worker.
 *
 *   · the live itself goes on: video and chat
 *   · Go Live → Moderators, Team and History say that the database refuses it, not that the connection
 *     is bad; "Try again" asks again at once
 *   · once the rules allow it, everything loads by itself, in the same live and without a reload: the
 *     host's team, and, for people who were there before, being a moderator and being warned
 *
 * It swaps the emulator's rules while it runs and puts the project's own back at the end.
 *
 *   node legends/tests/e2e-live-mods-refused.cjs   (emulators + static server + worker-dev running)
 */
const fs = require('fs'), path = require('path');
const { kit, H, wait, until } = require('./live-mods-kit.cjs');

const RULES = fs.readFileSync(path.join(__dirname, '../../firestore-wave.rules'), 'utf8');
const BEFORE = RULES.replace('match /liveTeams/{host} {', 'match /notYet/{host} {'); // nothing allows /liveTeams, as in older rules
async function publish(content) {
  const r = await fetch('http://127.0.0.1:8080/emulator/v1/projects/shadow-nexus-wave:securityRules', { method: 'PUT', body: JSON.stringify({ rules: { files: [{ name: 'firestore-wave.rules', content }] } }) });
  if (!r.ok) throw new Error(`the emulator didn't take the rules: ${r.status} ${(await r.text()).slice(0, 300)}`);
}

(async () => {
  if (BEFORE === RULES) throw new Error('the rules have no /liveTeams any more: this suite needs to know what replaced it');
  const K = await kit(), { ok, section } = K;
  const host = await K.mk('Hana Host', 'hanaref'), mia = await K.mk('Mia Moon', 'miaref'), vic = await K.mk('Vic Vale', 'vicref');
  const notice = x => K.text(x, '[data-cant-load]'), refused = t => t.includes('The LEGENDS database refuses it') && t.includes('Code: permission-denied') && !t.includes('connection');
  /** Marks the notice that is on the screen, so another one after it can be told from it. */
  const mark = x => x.page.evaluate(() => { document.querySelector('[data-cant-load]').dataset.old = '1'; });
  const again = x => until(() => K.has(x, '[data-cant-load]:not([data-old])'), 8000);

  section('Before the rules allow it');
  await publish(BEFORE);
  await H.go(host.page, '/go-live'); await host.page.click('[data-mod-team]');
  ok(refused(await until(() => notice(host)) || ''), 'Go Live → Moderators says that the database refuses it');
  await K.closeSheets(host);
  const live = await K.startLive(host, 'Rules on their way');
  await K.join(host, mia, vic);
  await K.say(vic, host, 'hello everyone');
  ok(live?.status === 'live' && await until(async () => (await K.chatOf(host)).some(l => l.text.includes('hello everyone'))) && await until(async () => (await K.playing(vic)).length > 0, 20000), 'the live works: viewers see the video, the host reads the chat');
  await K.dash(host, 'team');
  ok(refused(await until(() => notice(host)) || '') && !(await K.has(host, '[data-mod-add-open]')), 'the Team tab says it too, and offers no adding');
  await mark(host); await host.page.click('[data-try-again]');
  ok(await again(host) && refused(await notice(host)), '"Try again" asks again at once');
  await K.dash(host, 'history');
  ok(refused(await until(() => notice(host)) || ''), 'and so does the History tab');
  await mark(host); await host.page.click('[data-try-again]');
  ok(await again(host), 'with its own "Try again"');

  section('The rules allow it now: nobody reloads or starts the live again');
  await host.page.evaluate(() => { window.__sameHost = 1; }); for (const x of [mia, vic]) await x.page.evaluate(() => { window.__same = 1; });
  await publish(RULES);
  ok(await until(() => host.page.evaluate(() => !document.querySelector('[data-cant-load]') && document.querySelector('[data-mod-history]')?.textContent.includes('shows up here')), 35000), 'the open History tab loads by itself');
  await K.dash(host, 'team');
  ok(await until(() => K.has(host, '[data-mod-add-open]'), 35000) && (await K.text(host, '.mod-head')).includes('No moderators yet'), 'so does the team');
  ok(await K.addMod(host, mia), 'the host makes Mia a moderator');
  await K.closeSheets(host);
  ok(await until(() => K.has(mia, '[data-mod-open]'), 70000), 'Mia, who came in while it was refused, gets her shield');
  ok((await K.server(mia, host, 'warn', { uid: vic.uid, reason: 'Unwanted links' })).status === 200 && await until(async () => (await K.text(vic, '[data-mod-card="warn"]')).includes('Unwanted links'), 70000), 'Vic, there since before as well, gets the warning');
  ok(await until(async () => { await K.dash(host, 'history'); return (await K.text(host, '[data-log="warn"]')).includes('Vic Vale'); }), 'and it is in the history');
  ok(await host.page.evaluate(() => window.__sameHost === 1) && await mia.page.evaluate(() => window.__same === 1) && await vic.page.evaluate(() => window.__same === 1) && Date.parse((await K.roomDoc(host)).startedAt) === Date.parse(live.startedAt), 'all of it in the same live, without a reload');

  await publish(RULES);
  await K.finish('MODERATORS WHILE THE DATABASE REFUSES THEM');
})().catch(async e => { console.error('CRASH', e); await publish(RULES).catch(() => {}); process.exit(1); });

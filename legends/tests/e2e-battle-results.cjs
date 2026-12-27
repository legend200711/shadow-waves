/**
 * e2e-battle-results.cjs — the battle results card on every kind of screen (.sb-results; built by
 * ui/stage-battle-ui.js and ui/battle-ui.js, placed by views/live-room.js relayout), against the
 * emulators + local Worker. Five real phones: a host, a guest on stage, a viewer, and another live's
 * host; the other people on stage and the finished battles are written straight into the database,
 * so each kind of result can be put on every screen in a minute.
 *
 * For the host, the guest and the viewer, small phones to desktops, upright and lying down:
 *   · the card covers no button of the live: the header, the row (or column) of tools with
 *     Leave stage and End live, the bottom bar with the microphone, the camera and the chat box
 *   · it is inside the screen, nothing in it sticks out sideways, and it tells who won
 *   · the host's choices are whole, uncovered and in view without scrolling
 *   · everything else in it can be scrolled into view
 * Then for real, six people on stage on a small phone: a guest leaves the stage by the button and
 * the live goes on; the host's End live asks first; a stage invitation, a moderator's notice and the
 * sound button stand above the card; the last guest leaves and the card moves beside the buttons;
 * the host closes the results.
 *
 *   node legends/tests/e2e-battle-results.cjs   (emulators + static server + worker-dev running)
 *   SIZES=360x640,390x480 (any sizes) and KINDS="2 vs 2|round 6" for some of them only; SHOTS=1 for a picture of each
 */
const { kit, H, wait, until, OUT } = require('./live-mods-kit.cjs');
const SCREENS = process.env.SIZES ? process.env.SIZES.split(',').map(s => s.split('x').map(Number)) : [
  [320, 568], [360, 640], [375, 667], [390, 844], [400, 760], [412, 915], [430, 932], // phones
  [390, 480], // the keyboard open, in a browser that makes the page shorter for it
  [568, 320], [640, 360], [667, 375], [844, 390], [932, 430], // phones lying down
  [768, 1024], [1024, 768], [1366, 768], [1920, 1080],
];

/** In the page: what is wrong with the results card (empty = nothing), once the screen has settled. */
const cardProblems = async () => {
  const R = e => e.getBoundingClientRect(), shown = e => e.checkVisibility?.() && R(e).width > 0 && R(e).height > 0, out = [];
  let card = null; // the one on the screen: it is drawn anew when more is known about the rounds
  const places = () => { card = document.querySelector('[data-stage-results], [data-duel-results]'); return JSON.stringify([innerWidth, ...[card, ...document.querySelectorAll('.room-tools, .room-bar, .room-top, .layout-tray, .stage .tile-live')].map(e => { const r = e && R(e); return r && [r.left, r.top, r.width, r.height]; })]); };
  for (let last = '', same = 0, t = performance.now(); same < 5 && performance.now() - t < 2500;) { await new Promise(r => requestAnimationFrame(r)); const now = places(); same = now === last ? same + 1 : 0; last = now; }
  if (!card) return ['no results on the screen'];
  const c = R(card), name = e => (e.getAttribute('aria-label') || e.placeholder || e.textContent || e.className).replace(/\s+/g, ' ').trim().slice(0, 28);
  const over = (a, b) => a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;
  /** A tap there, at its middle and near its corners, reaches it. */
  const reached = (e, where = [[.5, .5], [.12, .2], [.88, .2], [.12, .8], [.88, .8]]) => { const r = R(e); return where.every(([x, y]) => e.contains(document.elementFromPoint(r.left + r.width * x, r.top + r.height * y))); };
  // The live's own buttons (.key-only shows only for a keyboard: likes come from tapping the screen)
  const buttons = [...document.querySelectorAll('.room-top button, .room-tools button, .room-bar button, .room-bar input')].filter(e => shown(e) && !e.classList.contains('key-only'));
  for (const b of buttons) { if (over(c, R(b))) out.push(`covers ${name(b)}`); else if (!reached(b, [[.5, .5]])) out.push(`${name(b)} can't be tapped`); }
  if (buttons.length < 5) out.push(`only ${buttons.length} buttons on the screen`);
  // The card itself
  const room = R(document.querySelector('.room'));
  if (c.left < room.left - 0.5 || c.right > room.right + 0.5 || c.top < 0 || c.bottom > innerHeight) out.push(`off the screen (${[c.left, c.top, c.right, c.bottom].map(Math.round)})`);
  if (card.scrollWidth > card.clientWidth + 1) out.push(`${card.scrollWidth - card.clientWidth} px wider inside than the card`);
  const host = card.querySelector('[data-post-battle]'), choices = host ? [...host.querySelectorAll('button')] : [];
  const end = host ? R(host).top : c.bottom, wins = card.querySelector('[data-winner-name], [data-winner-names], .col b') || card.querySelector('h2');
  card.scrollTop = 0;
  const w = R(wins), title = R(card.querySelector('h2'));
  if (title.top < c.top || title.bottom > end + 6) out.push('its title is out of view');
  if (w.top < c.top || w.bottom > end + 6) out.push(`the winner's name is out of view (${Math.round(w.bottom - end)} px too low)`);
  const pad = host ? parseFloat(getComputedStyle(host).paddingLeft) : 0;
  for (const b of choices) {
    const r = R(b);
    if (r.left < c.left + pad - 1 || r.right > c.right - pad + 1 || r.bottom > c.bottom + 0.5) out.push(`"${name(b)}" sticks out of the card`);
    else if (!b.disabled && !reached(b)) out.push(`"${name(b)}" can't be tapped`);
    if (r.height < 28) out.push(`"${name(b)}" is only ${Math.round(r.height)} px high`);
    if (b.scrollWidth > b.clientWidth + 1) out.push(`"${name(b)}" doesn't fit its button`);
  }
  // The rest can be scrolled into view, clear of the choices
  for (const row of card.querySelectorAll('.sb-final-row, .dr-row, .gb-host-note, .duel-final')) {
    row.scrollIntoView({ block: 'start' });
    const r = R(row); if (r.top < c.top - 1 || r.bottom > (host ? R(host).top + 11 : c.bottom + 1)) { out.push(`"${name(row)}" can't be scrolled into view`); break; }
  }
  card.scrollTop = card.scrollHeight;
  if (host && Math.abs(R(host).bottom - c.bottom) > 2) out.push(`the choices end ${Math.round(c.bottom - R(host).bottom)} px above the card's end`);
  card.scrollTop = 0;
  return [...new Set(out)];
};

(async () => {
  const K = await kit(), { ok, section } = K;
  const host = await K.mk('Hana Host', 'hanaresults'), gia = await K.mk('Gia Guest', 'giaresults'), vic = await K.mk('Vic Viewer', 'vicresults'), rex = await K.mk('Rex Rival', 'rexresults');
  await K.startLive(host, 'After the battle'); await K.startLive(rex, 'The other live');
  await K.join(host, gia, vic);
  const invite = who => host.page.evaluate(async ({ h, g }) => {
    const L = await import('/legends/js/services/live.js'), { db } = await import('/legends/js/core/firebase.js'), { doc, getDoc } = await import('/legends/js/core/fb.js');
    const r = await getDoc(doc(db, 'liveRooms', h)); await L.inviteToSeat(h, g, L.normalizeRoom(r.id, r.data()));
  }, { h: host.uid, g: { uid: who.uid, name: who.name, avatar: '' } });
  await invite(gia); await gia.page.click('[data-accept]');
  const giasSeat = await until(async () => (await K.roomDoc(host)).seats?.[gia.uid]);
  ok(!!giasSeat, 'a guest is on stage in a live with a viewer');

  /* ── The results: each kind as the app stores it, on a stage of n people ── */
  const people = [{ uid: host.uid, name: host.name }, { uid: gia.uid, name: gia.name }, ...['Gus Two', 'Gwendolyn Three-Longname', 'Gil Four', 'Gemma Five'].map((name, i) => ({ uid: `stand-in-${i}`, name }))];
  const seats = n => Object.fromEntries(people.slice(1, n).map((p, i) => [p.uid, p.uid === gia.uid ? giasSeat : { name: p.name, avatar: '', slot: i + 1, joinedAt: Date.now(), forceMuted: false, forceCamOff: false }]));
  const now = Date.now(), over = { status: 'ended', durationSec: 60, startsAt: now - 70000, endsAt: now - 10000 };
  const inTeams = (n, per, from = 0) => Object.fromEntries(people.slice(from, n).map((p, i) => [p.uid, `t${Math.floor(i / per)}`]));
  const stage = (format, teamOf, { draw = false, ...more } = {}) => {
    const participants = Object.keys(teamOf), keys = [...new Set(Object.values(teamOf))], points = Object.fromEntries(participants.map((u, i) => [u, draw ? 0 : 12 + i * 3]));
    const scores = Object.fromEntries(keys.map(k => [k, participants.filter(u => teamOf[u] === k).reduce((a, u) => a + points[u], 0)]));
    return { kind: 'stage', a: host.uid, room: host.uid, ...over, round: 1, format, participants, teamOf, teams: keys.length, names: Object.fromEntries(people.map(p => [p.uid, p.name])), avatars: {}, points, scores,
      winner: draw ? 'draw' : keys.reduce((a, k) => (scores[k] > scores[a] ? k : a), keys[0]), ...more };
  };
  const guests = (n, hostPlays, more = {}) => { const g = people.slice(1, n).map(p => p.uid); return stage('ffa', inTeams(n, 1, hostPlays ? 0 : 1), { mode: 'guests', hostPlays, invited: g, accepted: g, declined: [], ...more }); };
  const duel = (series, round, winner) => ({ kind: 'duel', a: host.uid, b: rex.uid, participants: [host.uid, rex.uid], aName: host.name, aAvatar: '', bName: rex.name, bAvatar: '', aLive: 0, bLive: 0, ...over,
    startsAt: now - 900000 + round * 70000, endsAt: now - 840000 + round * 70000, scoreA: winner === host.uid ? 31 : 12, scoreB: winner === rex.uid ? 27 : 12, winner, series, round, prev: null });
  const KINDS = [
    { name: '1 vs 1', n: 2, doc: stage('1v1', inTeams(2, 1)) },
    { name: '2 vs 2', n: 4, doc: stage('2v2', inTeams(4, 2)) },
    { name: '2 vs 2, a draw', n: 4, doc: stage('2v2', inTeams(4, 2), { draw: true }) },
    { name: '3 vs 3', n: 6, doc: stage('3v3', inTeams(6, 3)) },
    { name: 'free-for-all, six', n: 6, doc: stage('ffa', inTeams(6, 1)) },
    { name: 'host vs guests, two', n: 3, doc: guests(3, false) },
    { name: 'host vs guests, six', n: 6, doc: guests(6, true) },
    { name: 'host vs guests, five, one taken out', n: 6, doc: guests(6, false, { removed: ['stand-in-1'] }) },
    { name: 'host vs guests, nobody scored', n: 6, doc: guests(6, true, { draw: true }) },
    { name: 'host vs host, round 1', rounds: 1 },
    { name: 'host vs host, round 6', rounds: 6 },
    { name: 'host vs host, a draw', rounds: 1, draw: true },
    { name: 'host vs host, a rematch asked for', rounds: 3, asked: true },
  ].filter(k => !process.env.KINDS || process.env.KINDS.split('|').some(x => k.name.includes(x)));
  const watching = [['the host', host], ['the guest', gia], ['the viewer', vic]];
  const setRoom = (x, data) => H.adminPatch(`liveRooms/${x.uid}`, data);

  for (const k of KINDS) {
    section(k.name);
    const id = `results-${k.name.replace(/\W+/g, '-')}`, link = x => ({ uid: x.uid, name: x.name, avatar: '', since: now });
    if (k.doc) {
      await H.adminPatch(`battles/${id}`, k.doc);
      await setRoom(host, { battleId: id, battleKind: 'stage', seats: seats(k.n) });
    } else {
      for (let r = 1; r <= k.rounds; r++) await H.adminPatch(`battles/${r === k.rounds ? id : `${id}-${r}`}`, duel(id, r, k.draw ? 'draw' : r % 3 ? host.uid : rex.uid));
      await setRoom(rex, { battleId: id, battleKind: 'duel', link: link(host) });
      await setRoom(host, { battleId: id, battleKind: 'duel', link: link(rex), seats: seats(2) });
      if (k.asked) await H.adminPatch(`battles/${id}-ask`, { ...duel(id, k.rounds + 1, null), a: rex.uid, b: host.uid, participants: [rex.uid, host.uid], aName: rex.name, bName: host.name, status: 'invited', durationSec: 180, scoreA: 0, scoreB: 0, startsAt: null, endsAt: null, prev: id });
    }
    const up = await Promise.all(watching.map(([, x]) => until(() => x.page.evaluate(({ k, boxes }) => {
      const card = document.querySelector('[data-stage-results], [data-duel-results]');
      return !!card && document.querySelectorAll('.stage .tile-live').length === boxes && (k.rounds > 1 ? card.querySelectorAll('[data-round]').length === k.rounds : k.rounds ? card.querySelector('[data-round-n]') : true) && (!k.asked || !card.querySelector('[data-post-battle]') || card.querySelector('[data-rematch-incoming]'));
    }, { k: { rounds: k.rounds || 0, asked: !!k.asked }, boxes: k.n || 3 }), 12000)));
    ok(up.every(Boolean), 'the results are up for the host, the guest and the viewer');
    await wait(500); // its opening animation
    const wrong = { 'the host': [], 'the guest': [], 'the viewer': [] };
    for (const [width, height] of SCREENS) {
      await Promise.all(watching.map(([, x]) => x.page.setViewportSize({ width, height })));
      await Promise.all(watching.map(async ([who, x]) => {
        const bad = await x.page.evaluate(cardProblems);
        if (bad.length) wrong[who].push(`${width}×${height}: ${bad.slice(0, 5).join(', ')}`);
        if (bad.length || process.env.SHOTS) await x.page.screenshot({ path: `${OUT}/results-${id.slice(8)}-${width}x${height}-${who.slice(4)}.png` });
      }));
    }
    for (const [who] of watching) ok(SCREENS.length > 0 && !wrong[who].length, `${who}: every button of the live is free and the card is right on ${SCREENS.length} screens${wrong[who].length ? ` — ${wrong[who].length} wrong: ${wrong[who].slice(0, 4).join(' · ')}` : ''}`);
  }
  if (process.env.SIZES || process.env.KINDS) return K.finish('Battle results (some of them)');

  /* ── For real, on a small phone ── */
  section('six people on stage, a small phone: the buttons at work while the results show');
  // The other host stops co-hosting: the app itself takes the finished battle and the link off this live.
  await setRoom(rex, { battleId: null, battleKind: null, link: null });
  await until(async () => { const r = await K.roomDoc(host); return !r.link && !r.battleId; }, 30000);
  await H.adminPatch('battles/results-real', guests(6, true));
  await setRoom(host, { battleId: 'results-real', battleKind: 'stage', link: null, seats: seats(6) });
  await Promise.all(watching.map(([, x]) => x.page.setViewportSize({ width: 400, height: 760 })));
  await until(() => gia.page.evaluate(() => document.querySelectorAll('.stage .tile-live').length === 6 && !!document.querySelector('[data-guest-results]')), 12000);
  await wait(600);
  const live0 = await K.roomDoc(host);
  await gia.page.click('[data-leave-stage]', { timeout: 4000 }).catch(e => console.log(`   ${e.message.split('\n')[0]}`));
  ok(await until(async () => !(await K.roomDoc(host)).seats?.[gia.uid], 8000), 'the guest taps Leave stage: off the stage at once');
  ok(await until(() => gia.page.evaluate(() => !!document.querySelector('[data-request-seat]') && !!document.querySelector('[data-stage-results]')), 8000), '... and watches on as a viewer, the results still there');
  await host.page.click('[data-end-live]', { timeout: 4000 }).catch(e => console.log(`   ${e.message.split('\n')[0]}`));
  ok(await until(() => K.has(host, '.sheet-confirm'), 4000), 'the host\'s End live answers (it asks first)');
  await K.closeSheets(host);
  await host.page.click('[data-mic]', { timeout: 4000 }).catch(() => {});
  ok(await until(() => host.page.evaluate(() => !!document.querySelector('[data-mic].off')), 4000), 'the host\'s microphone button works');
  await host.page.click('[data-mic]');
  const live1 = await K.roomDoc(host);
  ok(live1.status === 'live' && live1.startedAt === live0.startedAt && live1.battleId === 'results-real', 'the live and the results go on');

  await invite(vic);
  const above = (x, sel) => until(() => x.page.evaluate(s => { const e = document.querySelector(s); if (!e) return false; const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }, sel), 8000);
  ok(await above(vic, '[data-accept]'), 'a viewer invited on stage meanwhile sees the invitation above the results');
  await vic.page.click('[data-accept]', { timeout: 4000 }).catch(e => console.log(`   ${e.message.split('\n')[0]}`));
  ok(await until(async () => (await K.roomDoc(host)).seats?.[vic.uid], 8000), '... and joins from it');
  await K.server(host, host, 'warn', { uid: gia.uid, reason: 'Please keep it friendly' });
  ok(await above(gia, '[data-mod-ok]'), 'a moderators\' notice stands above the results');
  await gia.page.click('[data-mod-ok]', { timeout: 4000 }).catch(() => {});
  // A browser that blocks sound asks for a tap: the button is the live screen's own (views/live-room.js showAudioUnlock).
  const sound = await gia.page.evaluate(() => { const b = document.createElement('button'); b.className = 'btn btn-primary audio-unlock'; b.textContent = 'Tap to hear the live'; document.querySelector('.room').appendChild(b); const r = b.getBoundingClientRect(), free = b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); b.remove(); return free; });
  ok(sound, 'the "Tap to hear the live" button too');

  section('the last guest leaves: one camera, the card beside the buttons');
  await setRoom(host, { seats: {} });
  for (const [width, height] of [[400, 760], [320, 568], [844, 390], [1366, 768]]) {
    await Promise.all(watching.map(([, x]) => x.page.setViewportSize({ width, height })));
    await until(() => host.page.evaluate(() => document.querySelectorAll('.stage .tile-live').length === 1), 8000); await wait(400);
    const bad = await Promise.all(watching.map(async ([who, x]) => { const b = await x.page.evaluate(cardProblems); return b.length ? `${who}: ${b.slice(0, 4).join(', ')}` : ''; }));
    ok(!bad.some(Boolean), `${width}×${height}: the card is right for the host and those watching${bad.some(Boolean) ? ` — ${bad.filter(Boolean).join(' · ')}` : ''}`);
    await K.shot(host, `results-one-camera-${width}x${height}`);
  }
  await host.page.setViewportSize({ width: 400, height: 760 }); await wait(300);
  await host.page.click('[data-hang-out]', { timeout: 4000 });
  ok(await until(async () => !(await K.roomDoc(host)).battleId && !(await K.has(host, '[data-stage-results]')) && !(await K.has(vic, '[data-stage-results]')), 8000), '"Just hang out" closes the results for everybody, the live goes on');
  ok((await K.roomDoc(host)).status === 'live', 'still live');

  await K.finish('Battle results');
})().catch(e => { console.error('CRASH', e); process.exit(1); });

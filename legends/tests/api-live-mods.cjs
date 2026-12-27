/**
 * api-live-mods.cjs — LIVE MODERATORS, server side (legends/worker/live-mod-api.js), against the
 * emulators and the real Worker code, without a browser (LEGENDS_LIVE_MODERATORS.md):
 *   who may change the team; every permission on its own (allowed with it, refused without it);
 *   temporary and saved moderators over two lives; warnings, mutes and their expiry, removals and
 *   blocks; several moderators acting at the same moment; repeated requests; chat clean-ups and
 *   putting messages back; guest requests and guests, with a battle running; the private channel;
 *   the history and undo; the emergency shutdown: two people at most, each on their own, nobody
 *   else, and everything it must leave alone (finished battles, gifts, coins, the host's account).
 * What the apps may read directly is in live-mod-rules.cjs.
 * Run: node legends/tests/api-live-mods.cjs   (emulators and worker-dev.mjs must be running)
 */
const crypto = require('crypto');
const { adminSet, adminGet, adminList, adminDelete, resetEmulators } = require('./harness.cjs');
const W = 'http://127.0.0.1:8787';
const AUTH = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1';
const FS = 'http://127.0.0.1:8080/v1/projects/shadow-nexus-wave/databases/(default)/documents';
const RTDB = 'http://127.0.0.1:9000';
let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (c) passes++; else fails++; };
const section = t => console.log(`\n── ${t}`);
const j = x => JSON.stringify(x)?.slice(0, 260);
/** The same content, whatever order the database returns the fields in. */
const canon = v => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])])) : v);
const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const newId = () => crypto.randomUUID().replace(/-/g, '');
const wait = ms => new Promise(r => setTimeout(r, ms));

const post = (path, body) => fetch(W + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173' }, body: typeof body === 'string' ? body : JSON.stringify(body) })
  .then(async r => ({ status: r.status, ...(await r.json().catch(() => ({}))) }));
/** A new Worker isolate: its per-minute limits start again (this suite acts far faster than people do). */
const freshLimits = () => fetch(`${W}/__test/fresh-isolate`, { method: 'POST' });
function toFs(v) {
  if (v === null) return { nullValue: null };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toFs) } };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toFs(x)])) } };
}
/** Change some fields of a document, as an administrator. */
async function patch(path, data) {
  const r = await fetch(`${FS}/${path}?${Object.keys(data).map(k => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&')}`, { method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: toFs(data).mapValue.fields }) });
  if (!r.ok) throw new Error(await r.text());
}
const presence = (host, data) => fetch(`${RTDB}/livePresence/${host}.json?ns=shadow-nexus-wave-default-rtdb`, { method: 'PUT', headers: { Authorization: 'Bearer owner' }, body: JSON.stringify(data) });

async function user(name) {
  const r = await fetch(`${AUTH}/accounts:signUp?key=fake`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: `${name.toLowerCase()}@test.dev`, password: 'Legend123!', returnSecureToken: true }) });
  const d = await r.json();
  await adminSet(`users/${d.localId}`, { displayName: name, username: name.toLowerCase(), usernameLower: name.toLowerCase(), avatar: '', followers: 3, isLive: false });
  return { uid: d.localId, idToken: d.idToken, name };
}

let HOST, LIVE;
const roomDoc = () => adminGet(`liveRooms/${HOST.uid}`);
/** The host goes live, with the fields the app writes (services/live.js startRoom). */
async function goLive({ mods = {}, ...more } = {}) {
  const at = new Date();
  await adminSet(`liveRooms/${HOST.uid}`, {
    hostId: HOST.uid, hostName: HOST.name, title: 'Night talk', category: 'Just Chatting', engine: 'livekit', status: 'live', isLive: true,
    viewers: 7, flames: 41, likes: 0, giftCount: 2, seats: {}, mutedUids: [], mutes: {}, removed: {}, pinned: null, mods, battleId: null, battleKind: null, battleLobby: null,
    link: null, layout: 'grid', recording: { state: 'on', at: 1 }, startedAt: at, createdAt: at, ...more,
  });
  await patch(`users/${HOST.uid}`, { isLive: true });
  LIVE = at.getTime();
}
const act = (who, op, args = {}) => post(`/legends/live/mod/${op}`, { idToken: who.idToken, host: HOST.uid, live: LIVE, id: newId(), ...args });
const refused = (r, status, error) => r.status === status && r.error === error;
/** The live's private data. */
const team = rest => `liveTeams/${HOST.uid}${rest ? `/${rest}` : ''}`;
const inLive = (rest, live = LIVE) => `liveTeams/${HOST.uid}/lives/${live}/${rest}`;
const log = async () => (await adminList(team('log'))).sort((a, b) => a.atMs - b.atMs);
const lastLog = async () => (await log()).pop();
const chatLog = async (live = LIVE) => (await adminList(inLive('chat', live))).sort((a, b) => a.atMs - b.atMs);
const messages = () => adminList(`liveRooms/${HOST.uid}/liveMessages`);
let msgN = 0;
async function say(who, text, { ago = 0, type = 'chat', id = `m${++msgN}` } = {}) {
  await adminSet(`liveRooms/${HOST.uid}/liveMessages/${id}`, { type, userId: who.uid, name: who.name, avatar: '', text, createdAt: new Date(Date.now() - ago) });
  return id;
}
const ask = who => adminSet(`liveRooms/${HOST.uid}/invites/${who.uid}`, { uid: who.uid, name: who.name, avatar: '', kind: 'request', status: 'pending', createdAt: new Date() });
const seat = (who, slot) => ({ [who.uid]: { name: who.name, avatar: '', slot, joinedAt: 1, forceMuted: false, forceCamOff: false } });

(async () => {
  await resetEmulators();
  const { MOD_PERMS, PERM_KEYS, REST_OF_LIVE } = await import('../shared/live-mod.js');
  const { LIVE_MOD_OPS } = await import('../worker/live-mod-api.js');
  const GIFT = (await import('../shared/gift-catalog.js')).GIFTS[0].id;
  const [host, milo, lena, tess, kai, zoe, bo, rex] = await Promise.all(['Nova', 'Milo', 'Lena', 'Tess', 'Kai', 'Zoe', 'Bo', 'Rex'].map(user));
  HOST = host;
  const all = Object.fromEntries(PERM_KEYS.map(k => [k, true]));
  const perms = (...on) => Object.fromEntries(PERM_KEYS.map(k => [k, on.includes(k)]));
  await goLive();

  section('Every request is checked');
  ok((await post('/legends/live/mod/warn', { host: host.uid, live: LIVE, id: newId(), uid: kai.uid })).status === 401, 'no sign-in: refused (401)');
  ok((await post('/legends/live/mod/warn', { idToken: 'x.y.z', host: host.uid, live: LIVE, id: newId(), uid: kai.uid })).status === 401, 'a made-up token: refused (401)');
  ok((await post('/legends/live/mod/warn', '{oops')).error === 'invalid_json', 'broken JSON: refused');
  ok((await act(host, 'nothing/here')).status === 404 && (await act(host, 'constructor')).status === 404, 'an unknown operation: 404');
  ok((await act(host, 'warn', { uid: '../x' })).status === 400 && (await act(host, 'warn', { uid: kai.uid, id: 'x' })).status === 400, 'a bad person or request id: refused');
  ok(refused(await act(host, 'warn', { uid: kai.uid, live: LIVE - 5000 }), 409, 'not_live'), 'an action meant for another broadcast never lands in this one');
  ok(!(await adminGet(inLive(`viewers/${kai.uid}`))) && !(await log()).length, 'and none of these left a trace');

  section('Only the host picks and changes moderators');
  const teamOps = { 'team/add': { uid: rex.uid, perms: all }, 'team/update': { uid: milo.uid, perms: all }, 'team/remove': { uid: milo.uid }, 'team/emergency': { uid: milo.uid, on: true }, 'team/channel': { on: false }, reverse: { log: newId() } };
  for (const [op, args] of Object.entries(teamOps)) ok(refused(await act(rex, op, args), 403, 'host_only'), `a viewer can't use ${op}`);
  const addId = newId();
  let r = await act(host, 'team/add', { uid: milo.uid, role: 'mod', perms: perms('warn', 'mute'), id: addId });
  let rec = await adminGet(team(`mods/${milo.uid}`)), room = await roomDoc();
  ok(r.status === 200 && r.ok, 'the host adds Milo as a moderator for this live');
  ok(rec?.role === 'mod' && rec.saved === false && rec.live === LIVE && rec.emergency === false && rec.perms.warn === true && rec.perms.block === false && Object.keys(rec.perms).length === PERM_KEYS.length,
    'the record: this live only, exactly the permissions the host ticked, emergency shutdown off');
  ok(room.mods?.[milo.uid] === 'mod' && room.status === 'live' && room.flames === 41, 'everyone\'s app gets the badge from the room; nothing else in it changed');
  const note = (await adminList(`notifications/${milo.uid}/items`))[0];
  ok(note?.type === 'live_mod' && note.fromUid === host.uid && note.hostUid === host.uid && note.read === false, 'Milo gets a notification');
  let entry = await lastLog();
  ok(entry?.action === 'mod_add' && entry.by.uid === host.uid && entry.by.role === 'host' && entry.target.uid === milo.uid && entry.detail.gave.join() === 'warn,mute' && entry.at, 'the history says who added whom, with which permissions, and when');
  r = await act(host, 'team/add', { uid: milo.uid, role: 'mod', perms: all, id: addId });
  ok(r.ok && r.duplicate === true && (await log()).length === 1 && (await adminGet(team(`mods/${milo.uid}`))).perms.block === false, 'the same tap sent twice is done once');
  ok(refused(await act(host, 'team/add', { uid: milo.uid, perms: all }), 409, 'already_moderator'), 'adding someone twice: refused');
  ok(refused(await act(host, 'team/add', { uid: host.uid, perms: all }), 403, 'target_is_host'), 'the host can\'t add themselves');
  ok(refused(await act(host, 'team/add', { uid: 'nobody123', perms: all }), 404, 'user_not_found'), 'an account that doesn\'t exist: refused');
  ok(refused(await act(host, 'team/add', { uid: rex.uid, role: 'owner', perms: all }), 400, 'bad_request') && refused(await act(host, 'team/add', { uid: rex.uid, role: 'toString', perms: all }), 400, 'bad_request'), 'a role that doesn\'t exist: refused');
  await adminSet(`waveBlocks/${rex.uid}_${host.uid}`, { blocker: rex.uid, blocked: host.uid });
  ok(refused(await act(host, 'team/add', { uid: rex.uid, perms: all }), 409, 'account_blocked'), 'someone who blocked the host can\'t be made a moderator');
  await adminDelete(`waveBlocks/${rex.uid}_${host.uid}`);
  await patch(`users/${rex.uid}`, { moderation: { status: 'suspended', until: null } });
  ok(refused(await act(host, 'team/add', { uid: rex.uid, perms: all }), 409, 'target_restricted'), 'a suspended account can\'t be made a moderator');
  await patch(`users/${rex.uid}`, { moderation: { status: 'active' } });
  for (const [op, args] of Object.entries(teamOps)) if (op !== 'team/remove') ok(refused(await act(milo, op, args), 403, 'host_only'), `a moderator can't use ${op} (no permissions for themselves or others)`);
  ok(refused(await act(milo, 'team/remove', { uid: lena.uid }), 403, 'host_only'), 'a moderator can\'t remove another moderator');
  r = await act(host, 'team/add', { uid: lena.uid, role: 'lead', perms: all, saved: true });
  rec = await adminGet(team(`mods/${lena.uid}`));
  ok(r.ok && rec.role === 'lead' && rec.saved === true && rec.live === null && (await roomDoc()).mods[lena.uid] === 'lead', 'Lena is saved as lead moderator for every live');
  const doc = await adminGet(team());
  ok(doc.uids.sort().join() === [milo.uid, lena.uid].sort().join() && doc.emergency.length === 0, 'two moderators at the same time');
  r = await act(host, 'team/update', { uid: milo.uid, perms: { warn: true, nonsense: true, emergency: true } });
  rec = await adminGet(team(`mods/${milo.uid}`));
  ok(r.ok && rec.perms.warn === true && rec.perms.mute === false && !('nonsense' in rec.perms) && !('emergency' in rec.perms) && rec.emergency === false, 'the host changes permissions at any time; unknown ones (and a sneaked-in "emergency") are dropped');
  entry = await lastLog();
  ok(entry.action === 'mod_update' && entry.detail.took.join() === 'mute' && !entry.detail.gave.length, 'and the history says what changed');

  section('Each permission works on its own');
  await freshLimits();
  await goLive({ mods: { [milo.uid]: 'mod', [lena.uid]: 'lead' }, seats: seat(bo, 1) });
  await act(host, 'team/remove', { uid: milo.uid });
  await act(host, 'team/add', { uid: milo.uid, perms: perms() });
  const clean = async t => { await adminDelete(inLive(`viewers/${t.uid}`)); await patch(`liveRooms/${host.uid}`, { mutes: {}, mutedUids: [], removed: {}, pinned: null, seats: seat(bo, 1) }); };
  const CASES = {
    deleteMessages: [async () => ['delete', { message: await say(kai, 'hello') }]],
    warn: [() => ['warn', { uid: kai.uid }]],
    mute: [() => ['mute', { uid: kai.uid, minutes: 1 }], () => ['unmute', { uid: kai.uid }]],
    remove: [() => ['remove', { uid: kai.uid }]],
    block: [() => ['remove', { uid: kai.uid, block: true }], () => ['allow', { uid: kai.uid }]],
    pin: [async () => ['pin', { message: await say(kai, 'important') }], () => ['unpin', {}]],
    cleanup: [async () => { await say(kai, 'spam'); return ['clear', { uid: kai.uid }]; }, async () => { await say(kai, 'see www.spam.example'); return ['links', {}]; }],
    report: [() => ['report', { text: 'Someone keeps shouting' }], () => ['say', { to: host.uid, text: 'Can you look?' }]],
    viewers: [() => ['viewers', {}]],
    approve: [async () => { await ask(zoe); return ['approve', { uid: zoe.uid }]; }, async () => { await ask(kai); return ['decline', { uid: kai.uid }]; }],
    unseat: [() => ['unseat', { uid: bo.uid }]],
  };
  const readOnly = ['monitor', 'requests']; // nothing to do, only to see: live-mod-rules.cjs
  ok(MOD_PERMS.every(p => CASES[p.key] || readOnly.includes(p.key)), 'every permission is covered here or in the rules suite');
  for (const [perm, cases] of Object.entries(CASES)) {
    const setTo = p => patch(team(`mods/${milo.uid}`), { perms: p });
    const got = [];
    await clean(kai);
    for (const make of cases) { // everything but this permission: refused
      await setTo({ ...all, [perm]: false });
      const [op, args] = await make();
      const no = await act(milo, op, args);
      await setTo(perms(perm)); // only this permission: allowed
      const yes = await act(milo, op, args);
      got.push([op, refused(no, 403, 'forbidden') && no.perm === perm, yes.status === 200 && yes.ok === true, no, yes]);
      await freshLimits();
    }
    for (const [op, no, yes, a, b] of got) ok(no && yes, `${op}: refused without "${perm}" even with everything else, allowed with nothing but it${no && yes ? '' : ` (${j(a)} / ${j(b)})`}`);
  }
  await patch(team(`mods/${milo.uid}`), { perms: perms() });
  ok((await act(milo, 'say', { text: 'hi team' })).ok && (await act(milo, 'alert', { text: 'Someone is threatening people' })).ok, 'with no permission at all: the team chat and an emergency message to the team still work');
  ok(LIVE_MOD_OPS.length === 24, 'the list of operations this suite knows is complete');

  section('Removed, temporary and saved moderators');
  await patch(team(`mods/${milo.uid}`), { perms: all });
  await clean(kai);
  const warnsByMilo = async () => (await log()).filter(l => l.action === 'warn' && l.live === LIVE && l.by.uid === milo.uid).length, warnsBefore = await warnsByMilo();
  const parallel = await Promise.all([act(host, 'team/remove', { uid: milo.uid }), ...Array.from({ length: 4 }, () => act(milo, 'warn', { uid: kai.uid, again: true }))]);
  const after = await act(milo, 'mute', { uid: kai.uid, minutes: 5 });
  ok(parallel[0].ok && refused(after, 403, 'not_a_moderator'), 'a removed moderator is refused from that moment on, whatever their app still shows');
  const removedLog = (await log()).filter(l => l.action === 'mod_remove').pop();
  const accepted = parallel.slice(1).filter(x => x.ok).length, turned = parallel.slice(1).filter(x => refused(x, 403, 'not_a_moderator')).length;
  ok(accepted + turned === 4 && ((await adminGet(inLive(`viewers/${kai.uid}`)))?.warnings || 0) === accepted && (await warnsByMilo()) - warnsBefore === accepted, `racing the removal: each request was either complete before it or refused (${accepted} before, ${turned} refused)`);
  room = await roomDoc();
  ok(removedLog && !room.mods[milo.uid] && room.mods[lena.uid] === 'lead' && !(await adminGet(team())).uids.includes(milo.uid), 'their badge and record are gone; Lena\'s are untouched');
  await act(host, 'team/add', { uid: milo.uid, perms: all });
  ok((await act(milo, 'warn', { uid: zoe.uid })).ok, 'added again, Milo can moderate again');
  const oldLive = LIVE;
  await wait(5);
  await goLive();
  ok(refused(await act(milo, 'warn', { uid: zoe.uid }), 403, 'not_a_moderator'), 'the next live: the moderator for one live has no power there');
  ok((await act(lena, 'warn', { uid: zoe.uid })).ok, 'the saved moderator has');
  ok((await adminGet(inLive(`viewers/${zoe.uid}`))).warnings === 1 && (await adminGet(inLive(`viewers/${zoe.uid}`, oldLive))).warnings === 1, 'warnings start again with each live');
  r = await act(host, 'team/add', { uid: tess.uid, perms: all });
  ok(r.ok && !(await adminGet(team(`mods/${milo.uid}`))) && (await adminGet(team(`mods/${lena.uid}`))), 'old one-live records are cleaned up, saved ones stay');
  r = await act(host, 'team/update', { uid: tess.uid, saved: true });
  ok(r.ok && (await adminGet(team(`mods/${tess.uid}`))).saved === true, 'the host saves Tess for future lives');
  r = await act(host, 'team/update', { uid: tess.uid, saved: false });
  ok(r.ok && (await adminGet(team(`mods/${tess.uid}`))).live === LIVE, 'and back to this live only');
  ok((await act(tess, 'team/remove', { uid: tess.uid })).ok && (await lastLog()).action === 'mod_leave' && !(await adminGet(team(`mods/${tess.uid}`))), 'a moderator can step down');
  await patch(`liveRooms/${host.uid}`, { status: 'ended', isLive: false });
  ok(refused(await act(lena, 'warn', { uid: zoe.uid, again: true }), 409, 'not_live'), 'no moderating after the live has ended');
  ok(refused(await act(host, 'team/add', { uid: tess.uid, perms: all }), 409, 'not_live') && (await act(host, 'team/add', { uid: tess.uid, perms: all, saved: true })).ok, 'without a live the host can save moderators for the next one, not add one for "this live"');
  for (let i = 0; i < 18; i++) await adminSet(team(`mods/extra${i}`), { uid: `extra${i}`, name: `Extra ${i}`, role: 'mod', perms: perms(), saved: true, live: null, emergency: false });
  ok(refused(await act(host, 'team/add', { uid: milo.uid, perms: all, saved: true }), 409, 'team_full'), '20 moderators at most');
  for (let i = 0; i < 18; i++) await adminDelete(team(`mods/extra${i}`));

  section('Warnings and mutes');
  await freshLimits();
  await goLive({ mods: { [lena.uid]: 'lead', [tess.uid]: 'mod' } });
  await act(host, 'team/add', { uid: milo.uid, perms: all });
  const notice = t => adminGet(inLive(`notices/${t.uid}`)), state = t => adminGet(inLive(`viewers/${t.uid}`));
  for (const [i, label] of [[1, 'first'], [2, 'second'], [3, 'final']]) {
    r = await act(milo, 'warn', { uid: kai.uid, reason: `Reason ${i}` });
    const n = await notice(kai);
    ok(r.ok && r.level === i && n.kind === 'warn' && n.level === i && n.reason === `Reason ${i}`, `${label} warning: recorded, and Kai is told, with the reason`);
  }
  ok(!JSON.stringify(await notice(kai)).includes(milo.uid) && !JSON.stringify(await notice(kai)).includes('Milo'), 'the viewer isn\'t told which moderator it was');
  ok(refused(await act(milo, 'warn', { uid: kai.uid }), 409, 'final_given'), 'after the final warning there is no fourth');
  const alert = await adminGet(inLive(`alerts/${kai.uid}`));
  ok(alert?.problems === 3 && alert.who.uid === kai.uid && alert.warnings === 3, 'the third problem alerts the host and the moderators');
  const warnings = (await log()).filter(l => l.action === 'warn' && l.live === LIVE);
  ok((await act(host, 'reverse', { log: warnings[2].id })).ok && (await state(kai)).warnings === 2 && (await notice(kai)).kind === 'warn_back' && !(await adminGet(inLive(`alerts/${kai.uid}`))), 'the host takes the final warning back: 2 left, Kai is told, the alert is gone');
  entry = await adminGet(team(`log/${warnings[2].id}`));
  ok(entry.reversed?.by.uid === host.uid && entry.reversed.atMs > entry.atMs && entry.reason === 'Reason 3', 'the history keeps the entry and says it was taken back, by whom and when');
  ok(refused(await act(host, 'reverse', { log: warnings[2].id }), 409, 'already_reversed'), 'once only');
  ok(refused(await act(host, 'reverse', { log: newId() }), 404, 'not_found'), 'an entry that doesn\'t exist: 404');

  for (const m of [1, 5, 10, 30]) {
    await patch(`liveRooms/${host.uid}`, { mutes: {}, mutedUids: [] });
    const t0 = Date.now(); r = await act(milo, 'mute', { uid: zoe.uid, minutes: m, reason: 'Spam' }); const t1 = Date.now();
    const until = (await roomDoc()).mutes?.[zoe.uid], n = await notice(zoe);
    ok(r.ok && until >= t0 + m * 60000 && until <= t1 + m * 60000 && r.until === until && n.kind === 'mute' && n.until === until && n.reason === 'Spam', `mute for ${m} minute${m === 1 ? '' : 's'}: ends at the right time, Zoe is told until when and why`);
  }
  ok(refused(await act(milo, 'mute', { uid: zoe.uid, minutes: 7 }), 400, 'bad_request') && refused(await act(milo, 'mute', { uid: zoe.uid, minutes: '5' }), 400, 'bad_request') && refused(await act(milo, 'mute', { uid: zoe.uid }), 400, 'bad_request'), 'any other length is refused');
  const before = (await roomDoc()).mutes[zoe.uid];
  r = await act(milo, 'mute', { uid: zoe.uid, minutes: 1 });
  ok(refused(r, 409, 'already_muted') && r.until === before && (await roomDoc()).mutes[zoe.uid] === before, 'a shorter mute never cuts a longer one short');
  r = await act(milo, 'mute', { uid: zoe.uid, minutes: 0 });
  room = await roomDoc();
  ok(r.ok && r.until === REST_OF_LIVE && room.mutedUids.join() === zoe.uid && !room.mutes[zoe.uid], 'the rest of the live: the mute the app has always used');
  const muteLog = await lastLog();
  r = await act(lena, 'unmute', { uid: zoe.uid, again: true });
  room = await roomDoc();
  ok(r.ok && !room.mutedUids.length && !room.mutes[zoe.uid] && (await notice(zoe)).kind === 'unmute', 'another moderator unmutes Zoe, who is told');
  ok((await adminGet(team(`log/${muteLog.id}`))).reversed?.by.uid === lena.uid, 'and the mute in the history says it was lifted, and by whom');
  ok(refused(await act(lena, 'unmute', { uid: zoe.uid }), 409, 'not_muted'), 'unmuting someone who isn\'t muted: refused');
  await patch(`liveRooms/${host.uid}`, { mutes: { [zoe.uid]: Date.now() - 1000 } });
  ok(refused(await act(lena, 'unmute', { uid: zoe.uid }), 409, 'not_muted') && (await act(milo, 'mute', { uid: zoe.uid, minutes: 1, again: true })).ok, 'an expired mute counts as over: nothing to lift, and a new short one works');
  const shortMute = await lastLog();
  await patch(`liveRooms/${host.uid}`, { mutes: { [zoe.uid]: Date.now() - 1000 } });
  ok(refused(await act(host, 'reverse', { log: shortMute.id }), 409, 'already_over'), 'taking back a mute that has run out: nothing left to do');
  ok(refused(await act(host, 'mute', { uid: zoe.uid, minutes: 30 }), 409, 'just_handled'), 'the host is asked too when a moderator dealt with the same person seconds ago');
  r = await act(host, 'mute', { uid: zoe.uid, minutes: 30, reason: 'My decision', again: true });
  ok(r.ok && refused(await act(lena, 'unmute', { uid: zoe.uid, again: true }), 403, 'set_by_host'), 'a mute the host gave can\'t be lifted by a moderator');
  await patch(`liveRooms/${host.uid}`, { mutes: {}, mutedUids: [bo.uid] });
  ok(refused(await act(lena, 'unmute', { uid: bo.uid }), 403, 'set_by_host') && (await act(host, 'unmute', { uid: bo.uid })).ok, 'nor one the host gave from an app without moderators; the host can lift it');
  r = await act(host, 'mute', { uid: zoe.uid, minutes: 10, again: true });
  const hostMute = await lastLog();
  ok(r.ok && (await act(host, 'reverse', { log: hostMute.id })).ok && !(await roomDoc()).mutes[zoe.uid], 'the host takes a mute back from the history');

  section('Removing and blocking viewers');
  await freshLimits();
  await goLive({ mods: { [lena.uid]: 'lead', [tess.uid]: 'mod' }, seats: { ...seat(bo, 1), ...seat(zoe, 2) } });
  await act(host, 'team/add', { uid: milo.uid, perms: all });
  await ask(kai);
  const pinId = await say(kai, 'pin me'); await act(milo, 'pin', { message: pinId });
  r = await act(milo, 'remove', { uid: kai.uid, reason: 'Shouting' });
  room = await roomDoc();
  ok(r.ok && room.removed[kai.uid].block === false && Math.abs(room.removed[kai.uid].at - Date.now()) < 5000 && (await notice(kai)).kind === 'remove' && (await notice(kai)).reason === 'Shouting', 'Kai is removed: their app is told, with the reason');
  ok(!(await adminGet(`liveRooms/${host.uid}/invites/${kai.uid}`)) && room.pinned === null, 'their request to join the stage and their pinned message go too');
  ok(room.status === 'live' && Object.keys(room.seats).length === 2, 'the live and everyone on stage go on');
  r = await act(milo, 'remove', { uid: kai.uid, block: true, reason: 'Came back shouting' });
  ok(r.ok && (await roomDoc()).removed[kai.uid].block === true && (await notice(kai)).kind === 'block', 'and blocked from this live');
  ok(refused(await act(lena, 'remove', { uid: kai.uid, block: true, again: true }), 409, 'already_blocked'), 'blocking twice: refused');
  await adminSet(`wallets/${kai.uid}`, { shadowCoins: 5000 });
  const gift = () => post('/legends/gift', { idToken: kai.idToken, giftId: GIFT, recipientUid: host.uid, context: { type: 'live', id: host.uid }, clientTxId: newId() });
  const g1 = await gift();
  ok(refused(g1, 403, 'blocked') && (await adminGet(`wallets/${kai.uid}`)).shadowCoins === 5000, `a blocked viewer can't send gifts into this live, and no coins move (${g1.error})`);
  r = await act(lena, 'allow', { uid: kai.uid });
  ok(r.ok && !(await roomDoc()).removed[kai.uid] && (await notice(kai)).kind === 'allow', 'another moderator lets them back in');
  const g2 = await gift();
  ok(g2.status === 200 && g2.ok && g2.balance < 5000, `then gifts work as before (${g2.error || 'sent'})`);
  ok(refused(await act(lena, 'allow', { uid: kai.uid }), 409, 'not_blocked'), 'letting in someone who isn\'t blocked: refused');
  r = await act(host, 'remove', { uid: kai.uid, block: true, again: true });
  ok(r.ok && refused(await act(lena, 'allow', { uid: kai.uid, again: true }), 403, 'set_by_host'), 'a block the host gave stays until the host lifts it');
  ok((await act(host, 'reverse', { log: (await lastLog()).id })).ok && !(await roomDoc()).removed[kai.uid], 'the host takes it back from the history');
  ok(refused(await act(milo, 'remove', { uid: bo.uid }), 409, 'on_stage') && refused(await act(milo, 'remove', { uid: bo.uid, block: true }), 409, 'on_stage') && Object.keys((await roomDoc()).seats).length === 2, 'someone on stage can\'t be thrown out as a viewer: the guests stay connected');
  for (const [op, args] of [['warn', {}], ['mute', { minutes: 5 }], ['remove', {}], ['remove', { block: true }], ['clear', {}], ['unseat', {}]]) {
    const a = await act(milo, op, { uid: host.uid, ...args }), b = await act(milo, op, { uid: lena.uid, ...args }), c = await act(milo, op, { uid: milo.uid, ...args }), d = await act(host, op, { uid: lena.uid, ...args });
    ok(refused(a, 403, 'target_is_host') && refused(b, 403, 'target_is_moderator') && refused(c, 400, 'cannot_target_yourself') && refused(d, 403, 'target_is_moderator'), `${op}${args.block ? ' (block)' : ''}: never on the host, another moderator or yourself`);
  }

  section('Several moderators at the same moment');
  await freshLimits();
  await goLive({ mods: { [lena.uid]: 'lead', [tess.uid]: 'mod' } });
  await act(host, 'team/add', { uid: milo.uid, perms: all });
  await patch(team(`mods/${tess.uid}`), { perms: all });
  const three = await Promise.all([milo, lena, tess].map(m => act(m, 'warn', { uid: kai.uid, reason: m.name })));
  const won = three.filter(x => x.ok), asked = three.filter(x => refused(x, 409, 'just_handled'));
  ok(won.length === 1 && asked.length === 2 && asked.every(x => x.action === 'warn' && x.by) && (await state(kai)).warnings === 1, 'three moderators warn the same person at once: one warning, the other two are told who just did it');
  const other = [milo, lena, tess].find(m => m.name !== asked[0].by);
  r = await act(other, 'mute', { uid: kai.uid, minutes: 5, again: true });
  ok(r.ok && (await state(kai)).problems === 2 && (await state(kai)).warnings === 1, 'they can still go on after being asked');
  const sameId = newId();
  const ten = await Promise.all(Array.from({ length: 10 }, () => act(lena, 'warn', { uid: zoe.uid, id: sameId })));
  ok(ten.every(x => x.ok) && ten.filter(x => !x.duplicate).length === 1 && (await state(zoe)).warnings === 1, `one tap sent ten times at once: one warning (${ten.map(x => (x.ok ? (x.duplicate ? 'dup' : 'done') : x.error)).join(' ')})`);
  ok(refused(await act(milo, 'warn', { uid: bo.uid, id: sameId }), 409, 'conflict'), 'a request id belongs to the person who used it');
  const mixed = await Promise.all([act(milo, 'remove', { uid: bo.uid }), act(lena, 'mute', { uid: rex.uid, minutes: 1 }), act(tess, 'warn', { uid: zoe.uid, again: true })]);
  room = await roomDoc();
  ok(mixed.every(x => x.ok) && room.removed[bo.uid] && room.mutes[rex.uid] && room.mutes[kai.uid], 'three different actions at once all count, and none undoes another');
  const events = await chatLog();
  ok(events.filter(e => e.kind === 'event').length >= 6 && events.some(e => /Kai/.test(e.text) && e.who.uid === kai.uid), 'the whole team sees in the private channel what was done');

  section('Chat messages');
  await freshLimits();
  const before0 = await say(kai, 'from an earlier live https://old.example', { ago: 3600e3 });
  const [k1, k2, h1, l1, z1, z2] = [await say(kai, 'bad words'), await say(kai, 'join t.me/spam'), await say(host, 'my shop: www.nova.example'), await say(lena, 'rules: https://rules.example'), await say(zoe, 'free coins at coins-4u.xyz'), await say(zoe, 'I love this song.')];
  const has = async id => !!(await adminGet(`liveRooms/${host.uid}/liveMessages/${id}`));
  const kept = await adminGet(`liveRooms/${host.uid}/liveMessages/${k1}`);
  r = await act(milo, 'delete', { message: k1, reason: 'Insults' });
  const delLog = await lastLog();
  ok(r.ok && !(await has(k1)) && delLog.action === 'delete' && delLog.target.uid === kai.uid && delLog.reason === 'Insults' && delLog.detail.message.text === 'bad words' && (await state(kai)).deleted === 1, 'a message is deleted; the history keeps what it said, who wrote it and who removed it');
  ok(refused(await act(milo, 'delete', { message: k1 }), 409, 'message_gone'), 'already gone: refused');
  ok(refused(await act(milo, 'delete', { message: h1 }), 403, 'target_is_host') && refused(await act(milo, 'delete', { message: l1 }), 403, 'target_is_moderator') && (await has(h1)) && (await has(l1)), 'moderators can\'t delete what the host or another moderator wrote');
  ok((await act(host, 'reverse', { log: delLog.id })).ok, 'the host puts the message back');
  const back = await adminGet(`liveRooms/${host.uid}/liveMessages/${k1}`);
  ok(back && back.text === kept.text && back.userId === kai.uid && back.name === 'Kai' && Math.abs(Date.parse(back.createdAt) - Date.parse(kept.createdAt)) < 2, 'the same author, text and place in the chat');
  await act(milo, 'pin', { message: z2 });
  ok((await roomDoc()).pinned?.text === 'I love this song.' && (await roomDoc()).pinned.uid === zoe.uid, 'a message is pinned for everyone');
  r = await act(milo, 'links', { reason: 'Links' });
  ok(r.ok && r.count === 2 && !(await has(k2)) && !(await has(z1)) && (await has(z2)) && (await has(h1)) && (await has(l1)) && (await has(before0)), 'links: every viewer\'s message with a link goes; ordinary messages, the host\'s, a moderator\'s and earlier lives\' stay');
  ok((await roomDoc()).pinned?.id === z2, 'the pinned message, which stays, stays pinned');
  const linkLog = await lastLog();
  ok((await act(host, 'reverse', { log: linkLog.id })).ok && (await has(k2)) && (await has(z1)) && !(await adminGet(team(`log/${linkLog.id}/kept/chat`))), 'the host puts them all back with one tap');
  r = await act(milo, 'clear', { uid: zoe.uid, reason: 'Spam' });
  ok(r.ok && r.count === 2 && !(await has(z1)) && !(await has(z2)) && (await has(k1)) && (await roomDoc()).pinned === null, 'everything one person wrote: gone, with the pin on it; nobody else\'s');
  r = await act(milo, 'clear', { uid: zoe.uid });
  ok(r.ok && r.count === 0, 'nothing left to clear: says so, without a history entry');
  ok((await act(milo, 'delete', { message: await say(milo, 'typo') })).ok && (await act(host, 'delete', { message: l1 })).ok, 'a moderator can delete their own message, the host anyone\'s');
  const sys = await say(host, 'Nova started the live', { type: 'system' });
  ok(refused(await act(milo, 'delete', { message: sys }), 400, 'not_a_message') && refused(await act(milo, 'pin', { message: sys }), 400, 'not_a_message'), 'system lines aren\'t chat messages');

  section('Guests, with a battle running');
  await freshLimits();
  const B = 'battle_live1', DONE = 'battle_done1';
  const battle = { kind: 'stage', format: 'ffa', room: host.uid, a: host.uid, status: 'active', participants: [bo.uid, zoe.uid], teamOf: { [bo.uid]: 't0', [zoe.uid]: 't1' }, points: { [bo.uid]: 12, [zoe.uid]: 9 }, scores: { t0: 12, t1: 9 }, startsAt: Date.now() - 10000, endsAt: Date.now() + 170000, durationSec: 180 };
  await adminSet(`battles/${B}`, battle);
  await goLive({ mods: { [lena.uid]: 'lead', [tess.uid]: 'mod' }, seats: { ...seat(bo, 1), ...seat(zoe, 2) }, battleId: B, battleKind: 'stage' });
  await act(host, 'team/add', { uid: milo.uid, perms: all });
  await ask(kai);
  r = await act(milo, 'approve', { uid: kai.uid });
  room = await roomDoc();
  ok(r.ok && r.slot === 3 && room.seats[kai.uid]?.slot === 3 && room.seats[kai.uid].forceMuted === false && !(await adminGet(`liveRooms/${host.uid}/invites/${kai.uid}`)), 'a request is approved: Kai gets the next free place, exactly as when the host accepts');
  const line = (await messages()).filter(m => m.type === 'system' && m.text === 'Kai joined the stage').pop();
  ok(line && line.userId === host.uid, 'everyone reads "Kai joined the stage"; it doesn\'t say which moderator');
  ok(refused(await act(milo, 'approve', { uid: rex.uid }), 409, 'request_gone'), 'approving someone who didn\'t ask: refused');
  await ask(rex);
  ok((await act(milo, 'decline', { uid: rex.uid })).ok && (await adminGet(`liveRooms/${host.uid}/invites/${rex.uid}`)).status === 'declined' && refused(await act(lena, 'approve', { uid: rex.uid }), 409, 'request_gone'), 'a request is declined, and stays declined for the other moderators');
  await ask(rex);
  await patch(`liveRooms/${host.uid}`, { seats: { ...seat(bo, 1), ...seat(zoe, 2), ...seat(kai, 3), a1: { name: 'A', slot: 4 }, a2: { name: 'B', slot: 5 } } });
  ok(refused(await act(milo, 'approve', { uid: rex.uid }), 409, 'stage_full') && Object.keys((await roomDoc()).seats).length === 5, 'a full stage stays at six');
  await patch(`liveRooms/${host.uid}`, { seats: { ...seat(bo, 1), ...seat(zoe, 2), ...seat(kai, 3), a1: { name: 'A', slot: 4 }, a2: { name: 'B', slot: 4 } } });
  ok(refused(await act(milo, 'approve', { uid: rex.uid }), 409, 'stage_full') && Object.keys((await roomDoc()).seats).length === 5, 'also when two of the five share a position: people are counted, not positions');
  // Nine boxes: only when the room says so and this host's lives may go through Cloudflare.
  const five = (await roomDoc()).seats, video = d => (d ? adminSet('siteSettings/liveVideo', d) : adminDelete('siteSettings/liveVideo'));
  await patch(`liveRooms/${host.uid}`, { stageMax: 9 });
  ok(refused(await act(milo, 'approve', { uid: rex.uid }), 409, 'stage_full'), 'a room that says nine boxes, without Cloudflare: still six');
  await video({ mode: 'test', hosts: [host.uid] }); await patch(`liveRooms/${host.uid}`, { stageMax: 6 });
  ok(refused(await act(milo, 'approve', { uid: rex.uid }), 409, 'stage_full'), 'Cloudflare allowed, but the host\'s phone isn\'t on it: six');
  await patch(`liveRooms/${host.uid}`, { stageMax: 9 });
  r = await act(milo, 'approve', { uid: rex.uid });
  ok(r.ok && Object.keys((await roomDoc()).seats).length === 6 && !Object.values(five).some(s => s.slot === r.slot), `through Cloudflare a sixth guest gets a free place (${r.slot})`);
  await ask(rex); await patch(`liveRooms/${host.uid}`, { seats: Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`b${i}`, { name: 'B', slot: i + 1 }])) });
  ok(refused(await act(milo, 'approve', { uid: rex.uid }), 409, 'stage_full'), 'a stage of nine is full');
  await video(null); await patch(`liveRooms/${host.uid}`, { seats: five, stageMax: 6 });
  for (const [op, args] of [['warn', {}], ['mute', { minutes: 5 }], ['unmute', {}], ['clear', {}]]) await act(milo, op, { uid: bo.uid, ...args });
  ok(same(await adminGet(`battles/${B}`), battle) && (await roomDoc()).battleId === B && (await roomDoc()).seats[bo.uid], 'warning, muting and clearing a competitor\'s messages leaves the battle, the score and their place alone');
  r = await act(milo, 'unseat', { uid: bo.uid });
  ok(refused(r, 409, 'in_battle') && (await roomDoc()).seats[bo.uid], 'taking a competitor off the stage by accident isn\'t possible: refused while they battle');
  r = await act(milo, 'unseat', { uid: kai.uid, reason: 'Rude' });
  room = await roomDoc();
  ok(r.ok && !room.seats[kai.uid] && room.seats[bo.uid] && room.seats[zoe.uid] && room.battleId === B && (await notice(kai)).kind === 'unseat', 'a guest who isn\'t battling is taken off; the two competitors and the battle go on');
  r = await act(milo, 'unseat', { uid: bo.uid, battleOk: true, again: true });
  room = await roomDoc();
  ok(r.ok && !room.seats[bo.uid] && room.seats[zoe.uid] && same(await adminGet(`battles/${B}`), battle), 'with the extra confirmation the competitor leaves the stage; the server itself doesn\'t touch the battle');
  ok(refused(await act(milo, 'unseat', { uid: bo.uid, again: true }), 409, 'not_on_stage'), 'someone who isn\'t on stage: refused');
  await presence(host.uid, { [kai.uid]: { name: 'Kai', avatar: '', at: 1 }, [rex.uid]: { name: 'Rex', at: 1 } });
  await act(milo, 'remove', { uid: rex.uid, block: true });
  r = await act(milo, 'viewers');
  ok(r.ok && r.total === 1 && r.viewers[0].uid === kai.uid && r.viewers[0].name === 'Kai', 'the list of people watching, without the ones who are blocked');

  section('The private channel');
  const publicBefore = (await messages()).length;
  const sayId = newId();
  ok((await act(milo, 'say', { text: 'Watch Kai', id: sayId })).ok && (await act(milo, 'say', { text: 'Watch Kai', id: sayId })).duplicate, 'a message to the team; sent twice, it is there once');
  ok((await chatLog()).filter(m => m.kind === 'text' && m.text === 'Watch Kai' && m.from.uid === milo.uid && m.from.role === 'mod').length === 1, 'the team chat has it once, with who wrote it');
  ok((await act(milo, 'report', { text: 'Kai keeps insulting Zoe', uid: kai.uid })).ok, 'a private report to the host about Kai');
  const inbox = await adminList(team('inbox')), rep = inbox.find(m => m.kind === 'report' && m.who?.uid === kai.uid);
  ok(rep && rep.from.uid === milo.uid && rep.mod.uid === milo.uid && (await adminGet(team(`mods/${milo.uid}/chat/${rep.id}`)))?.text === rep.text, 'it is in the host\'s inbox and in Milo\'s own thread');
  ok((await act(host, 'say', { to: milo.uid, text: 'On it, thanks' })).ok && (await adminList(team(`mods/${milo.uid}/chat`))).some(m => m.text === 'On it, thanks' && m.from.role === 'host') && !(await adminList(team(`mods/${lena.uid}/chat`))).some(m => m.text === 'On it, thanks'), 'the host answers Milo alone');
  ok(refused(await act(milo, 'say', { to: lena.uid, text: 'psst' }), 403, 'host_only') && refused(await act(host, 'say', { to: rex.uid, text: 'hi' }), 409, 'not_a_moderator_now') && refused(await act(rex, 'say', { text: 'let me in' }), 403, 'not_a_moderator') && refused(await act(rex, 'alert', { text: 'fire' }), 403, 'not_a_moderator'), 'nobody else can write there');
  ok((await act(host, 'team/channel', { on: false })).ok && refused(await act(milo, 'say', { text: 'hello?' }), 403, 'channel_off') && (await act(milo, 'alert', { text: 'Threats in the chat' })).ok && (await act(host, 'say', { text: 'Quiet please' })).ok, 'the host switches the team chat off: moderators can\'t chat, an emergency still gets through');
  ok((await act(host, 'team/channel', { on: true })).ok && (await act(milo, 'say', { text: 'back' })).ok, 'and on again');
  ok(refused(await act(milo, 'say', { text: '   ' }), 400, 'text_required'), 'an empty message: refused');
  ok((await messages()).length === publicBefore && !(await messages()).some(m => /Watch Kai|insulting|On it|Threats/.test(m.text)), 'none of it is ever in the public chat');

  section('Emergency shutdown: only the people the host trusted with it');
  await freshLimits();
  const settle = async ({ battle: withBattle = false } = {}) => {
    await adminSet(`battles/${B}`, battle); await adminSet(`battles/lobby1`, { kind: 'stage', status: 'invited', room: host.uid });
    await goLive({ mods: { [lena.uid]: 'lead', [tess.uid]: 'mod' }, seats: { ...seat(bo, 1), ...seat(zoe, 2) }, ...(withBattle ? { battleId: B, battleKind: 'stage', battleLobby: 'lobby1', link: { uid: rex.uid, name: 'Rex' } } : {}) });
  };
  await settle({ battle: true });
  await act(host, 'team/add', { uid: milo.uid, perms: all, saved: true });
  for (const m of [milo, lena, tess]) ok((await adminGet(team(`mods/${m.uid}`))).emergency === false && refused(await act(m, 'shutdown', { confirm: true, reason: 'Threats' }), 403, 'emergency_only'), `${m.name} has every ordinary permission, and still can't end the live`);
  ok(refused(await act(rex, 'shutdown', { confirm: true, reason: 'Threats' }), 403, 'not_a_moderator') && refused(await act(milo, 'team/emergency', { uid: milo.uid, on: true }), 403, 'host_only') && (await roomDoc()).status === 'live', 'nor can a viewer, nor can a moderator give it to themselves');
  const grants = await Promise.all([milo, lena, tess].map(m => act(host, 'team/emergency', { uid: m.uid, on: true })));
  const holders = (await adminGet(team())).emergency, flags = await Promise.all([milo, lena, tess].map(m => adminGet(team(`mods/${m.uid}`))));
  ok(grants.filter(x => x.ok).length === 2 && grants.filter(x => refused(x, 409, 'emergency_full')).length === 1 && holders.length === 2 && flags.filter(f => f.emergency).length === 2, 'the host trusts three at the same moment: two get it, the third is refused');
  const [A, C] = [milo, lena, tess].filter(m => holders.includes(m.uid)), third = [milo, lena, tess].find(m => !holders.includes(m.uid));
  ok(refused(await act(host, 'team/emergency', { uid: third.uid, on: true }), 409, 'emergency_full') && refused(await act(third, 'shutdown', { confirm: true, reason: 'Threats' }), 403, 'emergency_only'), 'never more than two');
  ok((await act(host, 'team/emergency', { uid: C.uid, on: false })).ok && refused(await act(C, 'shutdown', { confirm: true, reason: 'Threats' }), 403, 'emergency_only'), 'the host takes it back: refused at once');
  ok((await act(host, 'team/emergency', { uid: C.uid, on: true })).ok, 'and gives it again');
  ok(refused(await act(A, 'shutdown', { reason: 'Threats' }), 400, 'confirmation_required') && refused(await act(A, 'shutdown', { confirm: true, reason: ' ' }), 400, 'reason_required') && (await roomDoc()).status === 'live', 'without the confirmation or a reason nothing happens');

  const result = { ...battle, status: 'ended', winner: 't0', endedAt: new Date(Date.now() - 60000) };
  await adminSet(`battles/${DONE}`, result); await adminSet(`battleStats/${zoe.uid}`, { wins: 3, losses: 1, streak: 2 });
  await adminSet(`wallets/${host.uid}`, { shadowCoins: 777 }); await adminSet('giftTransactions/lg_x_1', { sender: kai.uid, recipient: host.uid, coins: 50, status: 'completed' });
  await adminSet(`creatorEarnings/${host.uid}`, { total: 35 }); await adminSet(`waveDMs/${host.uid}_x`, { last: 'private' });
  const keepPaths = [`battles/${DONE}`, `battleStats/${zoe.uid}`, `wallets/${host.uid}`, 'giftTransactions/lg_x_1', `creatorEarnings/${host.uid}`, `waveDMs/${host.uid}_x`, `battles/${B}x`];
  const keepBefore = await Promise.all(keepPaths.map(adminGet)), meBefore = await adminGet(`users/${host.uid}`), roomBefore = await roomDoc();
  const endId = newId();
  r = await act(A, 'shutdown', { confirm: true, reason: 'Threats against a guest', id: endId });
  room = await roomDoc();
  ok(r.ok && r.ended && room.status === 'ended' && room.isLive === false && room.endedBy === 'moderator' && room.endedAt, `${A.name} ends the host's live`);
  ok(!Object.keys(room.seats).length && room.battleId === null && room.battleLobby === null && room.link === null && room.recording === null, 'the stage is empty and the link to another live is gone: every phone disconnects');
  ok((await adminGet(`battles/${B}`)).status === 'cancelled' && (await adminGet('battles/lobby1')).status === 'cancelled' && !(await adminGet(`battles/${B}`)).winner, 'the running battle and the open invitations stop, without a winner');
  ok(keepBefore.filter(Boolean).length === 6 && same(await Promise.all(keepPaths.map(adminGet)), keepBefore), 'finished battles, records, coins, gifts, earnings and private messages are exactly as before');
  ok(['viewers', 'flames', 'giftCount', 'title', 'startedAt'].every(k => same(room[k], roomBefore[k])), 'and so are the live\'s own statistics');
  const meAfter = await adminGet(`users/${host.uid}`);
  ok(meAfter.isLive === false && same({ ...meAfter, isLive: 0 }, { ...meBefore, isLive: 0 }), 'on the host\'s account only "is live" changed');
  entry = await adminGet(team(`log/${endId}`));
  ok(entry.action === 'shutdown' && entry.by.uid === A.uid && entry.by.name === A.name && entry.reason === 'Threats against a guest' && entry.at && entry.atMs && entry.detail.guests === 2 && entry.detail.battles === 2, 'the history says who did it, when and why');
  const told = (await adminList(`notifications/${host.uid}/items`)).find(n => n.log === endId);
  ok(told && told.fromUid === 'legends-team' && told.type === 'admin_action' && told.title.includes(A.name) && told.text.includes('Threats against a guest'), 'the host is notified, with who and why');
  ok((await messages()).some(m => m.text === 'The moderation team ended this live.' && m.userId === host.uid) && !JSON.stringify({ ...room, mods: 0 }).includes(A.uid), 'viewers aren\'t told which moderator it was');
  ok((await act(A, 'shutdown', { confirm: true, reason: 'Threats against a guest', id: endId })).duplicate === true && refused(await act(C, 'shutdown', { confirm: true, reason: 'Me too' }), 409, 'not_live'), 'the same request again is done already; the other one finds the live over');
  ok((await adminList(`notifications/${host.uid}/items`)).filter(n => n.type === 'admin_action').length === 1, 'one shutdown, one notice');

  await freshLimits(); await wait(5);
  await settle();
  ok((await roomDoc()).status === 'live' && (await adminGet(team(`mods/${C.uid}`))).emergency === true, 'the host goes live again; the trust they gave still stands');
  if (!(await adminGet(team(`mods/${C.uid}`))).saved) await patch(team(`mods/${C.uid}`), { saved: true, live: null });
  // A raid: both have used up what one person can do in a minute, and what matters most still works.
  const useUp = async p => { for (let i = 0; i < 80; i++) if ((await act(p, 'delete', { message: 'gone12345678' })).status === 429) return i; return 0; };
  const spent = await Promise.all([useUp(C), useUp(host)]), stop = { confirm: true, reason: 'A raid' };
  ok(spent.every(n => n > 30) && (await act(C, 'alert', { text: 'A raid' })).ok && (await act(host, 'team/emergency', { uid: C.uid, on: false })).ok && refused(await act(C, 'shutdown', stop), 403, 'emergency_only') && (await act(host, 'team/emergency', { uid: C.uid, on: true })).ok,
    `after ${spent.join(' and ')} actions in a minute (more are refused) the alarm still goes out, and the host can still take the shutdown back or give it`);
  r = await act(C, 'shutdown', { confirm: true, reason: 'Again' });
  ok(r.ok && (await roomDoc()).status === 'ended', `${C.name}, the other one, can end it alone too, also in that same minute`);
  await wait(5); await settle();
  await act(host, 'team/remove', { uid: A.uid });
  ok(!(await adminGet(team())).emergency.includes(A.uid) && refused(await act(A, 'shutdown', { confirm: true, reason: 'Still me' }), 403, 'not_a_moderator'), 'removed as a moderator, the shutdown is gone with it');
  ok((await act(host, 'team/emergency', { uid: third.uid, on: true })).ok, 'and its place is free for someone else');
  const both = await Promise.all([act(C, 'shutdown', { confirm: true, reason: 'Both at once' }), act(third, 'shutdown', { confirm: true, reason: 'Both at once' })]);
  ok(both.filter(x => x.ok).length === 1 && both.filter(x => refused(x, 409, 'not_live')).length === 1, 'both press it at the same moment: it ends once, with one entry');

  section('The history');
  const entries = await log();
  ok(entries.length > 40 && entries.every(e => e.by?.uid && e.by.name && e.action && e.atMs && e.at && 'reason' in e && 'target' in e && 'reversed' in e), 'every entry has the moderator, the person, the action, the reason, the time and whether it was taken back');
  await freshLimits();
  let n = 0; for (; n < 80; n++) if ((await act(rex, 'warn', { uid: kai.uid })).status === 429) break;
  ok(n > 30 && n < 80, `a flood of requests is slowed down (after ${n} in a minute)`);

  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error('FAIL suite stopped:', e); process.exit(1); });

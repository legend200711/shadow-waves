/**
 * api-push.cjs — NOTIFICATIONS ON PHONES AND COMPUTERS, server side (legends/worker/push-api.js),
 * against the emulators, the real Worker code and a stand-in push service (push-kit.cjs) that checks
 * every signature and opens every message as a browser does:
 *   the server's key; devices (one browser belongs to one Legend, ten at most, forgotten when gone);
 *   the choices; every kind of notice, true and faked in every way a changed app could try; blocked
 *   and suspended accounts; people who are live; floods; what the sender is told (nothing);
 *   "X is live" to all followers in pages, from two tabs, after a restart; gifts, moderators, notices
 *   of the LEGENDS team; and that no app, whatever its role, can open where all this is kept.
 * The encryption itself is checked against the standard in web-push.cjs.
 * Run: node legends/tests/api-push.cjs   (emulators and worker-dev.mjs must be running)
 */
const crypto = require('crypto');
const { adminSet, adminPatch, adminGet, adminList, adminDelete, resetEmulators } = require('./harness.cjs');
const { pushService, appleShows } = require('./push-kit.cjs');
const W = 'http://127.0.0.1:8787';
const AUTH = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1';
const FS = 'http://127.0.0.1:8080/v1/projects/shadow-nexus-wave/databases/(default)/documents';
const OWNER_UID = 'roEBXk6T5UYYo3P97Qy48Hg1LEC3'; // admin-api.js OWNER_UID
let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (c) passes++; else fails++; return !!c; };
const section = t => console.log(`\n── ${t}`);
const j = x => String(JSON.stringify(x)).slice(0, 260);
const newId = () => crypto.randomUUID().replace(/-/g, '');
const MIN = 60e3, ago = ms => new Date(Date.now() - ms);

const raw = (path, body, headers = {}) => fetch(W + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const post = async (path, body) => { const r = await raw(path, body), text = await r.text(); let d = {}; try { d = JSON.parse(text); } catch {} return { status: r.status, text, ...d }; };
const push = (who, op, args = {}) => post(`/legends/push/${op}`, { idToken: who?.idToken, ...args });
/** Waits for everything the Worker does after its answers: { log, requests }. */
const after = () => fetch(`${W}/__test/after`).then(r => r.json());
const freshIsolate = () => fetch(`${W}/__test/fresh-isolate?pause=100`, { method: 'POST' });
const refused = (r, status, error) => r.status === status && r.error === error;

async function account(name, { uid = null, ...profile } = {}) {
  const email = `${name.toLowerCase()}@test.dev`, password = 'Legend123!';
  if (uid) await fetch(`${AUTH}/projects/shadow-nexus-wave/accounts`, { method: 'POST', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ localId: uid, email, password }) });
  const r = await fetch(`${AUTH}/accounts:${uid ? 'signInWithPassword' : 'signUp'}?key=fake`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }) });
  const d = await r.json(), h = name.toLowerCase();
  await adminSet(`users/${d.localId}`, { uid: d.localId, displayName: name, username: h, usernameLower: h, avatar: `${W}/media/avatars/${h}.jpg`, role: 'member', followers: 0, isLive: false, ...profile });
  await adminSet(`usernames/${h}`, { uid: d.localId });
  return { uid: d.localId, idToken: d.idToken, name };
}

(async () => {
  await resetEmulators(); await freshIsolate();
  await after(); // what other suites did on this server before doesn't count here
  const P = await pushService();
  const [ana, ben, cleo, dan] = await Promise.all(['Ana', 'Ben', 'Cleo', 'Dan'].map(n => account(n)));

  /* ═══════════════ The server's key ═══════════════ */
  section('The server\'s key');
  let r = await post('/legends/push/status', {});
  ok(refused(r, 401, 'unauthenticated'), `without signing in: refused (${r.status} ${r.error})`);
  ok(refused(await post('/legends/push/status', { idToken: 'garbage' }), 401, 'unauthenticated'), 'with a made-up sign-in: refused');
  ok(refused(await push(ana, 'nope'), 404, 'not_found') && refused(await push(ana, '__proto__'), 404, 'not_found'), 'unknown requests: 404');
  ok(refused(await post('/legends/push/send', '{"idToken":'), 400, 'invalid_json') && refused(await post('/legends/push/send', '[1]'), 400, 'invalid_json'), 'broken JSON: 400');
  ok(refused(await push(ana, 'prefs', { off: ['x'.repeat(9000)] }), 413, 'too_large'), 'more than 8 KB: 413');
  ok((await fetch(`${W}/legends/push/status`)).status !== 200, 'only POST is served');

  await freshIsolate();
  const firsts = await Promise.all([ana, ben, cleo, dan, ana, ben].map(u => push(u, 'status')));
  const KEY = firsts[0].key;
  ok(typeof KEY === 'string' && Buffer.from(KEY, 'base64url').length === 65 && Buffer.from(KEY, 'base64url')[0] === 4, 'a key pair was made at first use; browsers get the public half');
  ok(firsts.every(x => x.status === 200 && x.key === KEY), `six requests at the very first moment all got the same key`);
  await freshIsolate();
  ok((await push(cleo, 'status')).key === KEY, 'a new copy of the Worker uses the same key');
  const secret = await adminGet('serverKeys/webPush');
  ok(secret.publicKey === KEY && /^[\w-]{43}$/.test(secret.d) && !firsts.some(x => x.text.includes(secret.d)), 'the private half is kept with it and is in no answer');
  ok(j(firsts[0].off) === '[]' && firsts[0].preview === true && j(firsts[0].devices) === '[]', 'to begin with: every kind on, message text shown, no device');

  /* ═══════════════ Devices ═══════════════ */
  section('Devices');
  const device = async (who, name, opts) => { const d = P.browser(name, KEY, opts); const a = await push(who, 'device', { sub: d.sub, name, ...(opts?.app ? { app: true } : {}) }); return Object.assign(d, { id: a.id, answer1: a }); };
  const devices = async who => (await push(who, 'status')).devices;
  const phone = await device(ben, 'Ben\'s phone');
  ok(phone.answer1.status === 200 && /^[\w-]{43}$/.test(phone.id) && phone.answer1.preview === true, `a browser is registered (${phone.answer1.status} ${j(phone.answer1.error || 'ok')})`);
  ok(phone.answer1.key === KEY, 'the answer names the server\'s key, so a browser that used an older one can subscribe again');
  const ghost = P.browser('A browser that was removed', KEY);
  let again = await push(ben, 'device', { sub: ghost.sub, name: 'x', renew: true });
  ok(again.gone === true && again.key === KEY && (await push(ben, 'status')).devices.length === 1, 'a browser that only says it is still there isn\'t added again after it was removed');
  again = await push(ben, 'device', { sub: phone.sub, name: 'Ben\'s phone', renew: true });
  ok(again.id === phone.id && !again.gone, '… one that wasn\'t removed stays');
  let list = (await push(ben, 'status', { endpoint: phone.sub.endpoint })).devices;
  ok(list.length === 1 && list[0].name === 'Ben\'s phone' && list[0].here === true && !j(list).includes(phone.path), `it is in Ben's list as this device, without its address (${j(list)})`);
  const at0 = list[0].at;
  await push(ben, 'device', { sub: phone.sub, name: 'My phone' });
  list = await devices(ben);
  ok(list.length === 1 && list[0].name === 'My phone' && list[0].at === at0 && list[0].seen >= at0 && list[0].here === false, 'registering it again renews it, and adds nothing');
  const kept = await adminGet(`pushDevices/${phone.id}`);
  ok(kept.uid === ben.uid && kept.e === phone.sub.endpoint && j(Object.keys(kept).sort()) === '["a","at","e","k","name","seen","uid","vk"]', `kept: whose it is, its address and its keys, nothing else (${Object.keys(kept).sort()})`);

  const good = P.browser('x', KEY).sub.keys;
  const badAddresses = ['http://example.com/push', 'https://example.com/push', 'https://fcm.googleapis.com.example.com/x', 'https://examplefcm.googleapis.com/x', 'https://user:pw@fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x',
    'http://fcm.googleapis.com/x', 'http://169.254.169.254/latest/meta-data', 'http://10.0.0.1/x', 'file:///etc/passwd', 'javascript:alert(1)', '', null, 42, { a: 1 }, `https://fcm.googleapis.com/${'x'.repeat(1600)}`];
  const tried = await Promise.all(badAddresses.map(endpoint => push(ana, 'device', { sub: { endpoint, keys: good }, name: 'x' })));
  ok(tried.every(x => refused(x, 400, 'bad_endpoint')), `${badAddresses.length} addresses that aren't a push service: all refused (${[...new Set(tried.map(x => x.error))]})`);
  await freshIsolate();
  const off = Buffer.from(good.p256dh, 'base64url'); off[40] ^= 1;
  const badKeys = [{}, null, { ...good, auth: 'AAAA' }, { ...good, p256dh: 'AAAA' }, { ...good, p256dh: off.toString('base64url') }, { ...good, auth: '!!!' }];
  const tried2 = await Promise.all(badKeys.map(keys => push(ana, 'device', { sub: { endpoint: phone.sub.endpoint, keys }, name: 'x' })));
  ok(tried2.every(x => refused(x, 400, 'bad_keys')) && (await adminGet(`pushDevices/${phone.id}`)).uid === ben.uid, 'wrong keys (missing, short, not on the curve): all refused, and Ben keeps his device');
  const real = ['https://fcm.googleapis.com/fcm/send/abc:123', 'https://updates.push.services.mozilla.com/wpush/v2/abc', 'https://web.push.apple.com/QABC', 'https://wns2-par02p.notify.windows.com/w/?token=abc'];
  const tried3 = await Promise.all(real.map(endpoint => push(dan, 'device', { sub: { endpoint, keys: good }, name: 'x' })));
  ok(tried3.every(x => x.status === 200), `the services of Google, Mozilla, Apple and Microsoft are accepted (${tried3.map(x => x.status)})`);
  await Promise.all(real.map(endpoint => push(dan, 'device/remove', { endpoint })));
  ok((await devices(dan)).length === 0, 'and removed again');

  // A browser gets a new address now and then.
  const moved = P.browser('moved', KEY);
  await push(ben, 'device', { sub: moved.sub, name: 'My phone', old: phone.sub.endpoint });
  list = await devices(ben);
  ok(list.length === 1 && list[0].id !== phone.id, 'a browser whose address changed replaces its old entry');
  await push(ana, 'device', { sub: P.browser('ana', KEY).sub, name: 'Ana\'s phone', old: moved.sub.endpoint });
  ok((await devices(ben)).length === 1 && (await devices(ana)).length === 1, 'naming somebody else\'s address as my old one doesn\'t remove theirs');
  // Somebody else signs in on the same browser.
  await push(cleo, 'device', { sub: moved.sub, name: 'Shared phone' });
  ok((await devices(ben)).length === 0 && (await devices(cleo)).length === 1, 'one browser belongs to one Legend: signing in as somebody else there takes it over');
  const theirs = (await devices(cleo))[0].id;
  r = await push(ben, 'device/remove', { id: theirs });
  ok(r.status === 200 && (await devices(cleo)).length === 1, 'nobody can remove another\'s device');
  ok(refused(await push(ben, 'device/remove', { id: '../users/x' }), 400, 'bad_request') && refused(await push(ben, 'device/remove', {}), 400, 'bad_request'), 'a made-up device name: 400');
  await push(cleo, 'device/remove', { id: theirs });
  ok((await devices(cleo)).length === 0, 'a device is removed from another one (Settings → my other devices)');
  // Ten at most.
  const many = [];
  for (let i = 0; i < 11; i++) { many.push(await device(cleo, `Device ${i}`)); if (i === 0) await adminPatch(`pushDevices/${many[0].id}`, { seen: Date.now() + 1000 }); }
  list = await devices(cleo);
  ok(list.length === 10 && list.some(d => d.name === 'Device 0') && !list.some(d => d.name === 'Device 1'), `ten at most: an eleventh replaces the one unused for longest (${list.length}, without ${many.filter(m => !list.some(d => d.id === m.id)).map(m => m.name)})`);
  await Promise.all(list.map(d => push(cleo, 'device/remove', { id: d.id })));
  await freshIsolate();

  /* ═══════════════ Choices and the test message ═══════════════ */
  section('Choices and the test message');
  ok(refused(await push(ben, 'prefs', { off: ['nonsense'] }), 400, 'bad_request') && refused(await push(ben, 'prefs', { off: 'live' }), 400, 'bad_request') && refused(await push(ben, 'prefs', { preview: 'no' }), 400, 'bad_request') && refused(await push(ben, 'prefs', { tell: 0 }), 400, 'bad_request') && refused(await push(ben, 'prefs', {}), 400, 'bad_request'), 'choices that don\'t exist: 400');
  r = await push(ben, 'prefs', { off: ['live', 'flames', 'live'] });
  ok(j(r.off) === '["live","flames"]' && r.preview === true, `kinds are switched off (${j(r.off)})`);
  r = await push(ben, 'prefs', { preview: false });
  ok(r.preview === false && j(r.off) === '["live","flames"]', 'and message text, without touching the kinds');
  ok(j(await push(ben, 'status').then(x => [x.off, x.preview])) === '[["live","flames"],false]', 'the choices are kept for every device');
  await push(ben, 'prefs', { off: [], preview: true });

  const tab = await device(ben, 'Ben\'s laptop');
  r = await push(ben, 'test', { endpoint: tab.sub.endpoint });
  ok(r.result === 'sent' && tab.inbox.length === 1 && tab.inbox[0].title === 'Notifications are on' && tab.inbox[0].show === 1, `a test message arrives on that device (${r.result}, "${tab.inbox[0]?.title}")`);
  r = await push(ana, 'test', { endpoint: tab.sub.endpoint });
  ok(r.result === 'gone' && tab.inbox.length === 1, 'nobody can send one to somebody else\'s device');
  tab.answer = 500; r = await push(ben, 'test', { endpoint: tab.sub.endpoint });
  ok(r.result === 'failed' && (await devices(ben)).length === 1, 'when the push service has a problem: "failed", and the device stays');
  tab.answer = 410; r = await push(ben, 'test', { endpoint: tab.sub.endpoint });
  ok(r.result === 'gone' && (await devices(ben)).length === 0, 'when the browser has turned notifications off: "gone", and the device is forgotten');
  P.devices.delete(tab.path);

  /* ═══════════════ Every kind of notice ═══════════════ */
  const bens = await device(ben, 'Ben\'s phone');
  const day = Math.floor(Date.now() / 864e5) * 864e5;
  /** What really happened, as the apps write it: (from, to, at) → the fields of the notice about it. */
  const conv = (a, b) => `waveDMs/${[a.uid, b.uid].sort().join('_')}`;
  const postOf = async (who, more = {}) => { const id = newId(); await adminSet(`videos/${id}`, { creatorId: who.uid, status: 'published', visibility: 'public', caption: 'My post', flames: 3, createdAt: new Date(), mentions: [], ...more }); return id; };
  const EVENTS = {
    message: { path: f => `/messages/${f.uid}`, title: 'Ana (2)', body: 'Are you there?', kind: 'messages', make: async (f, t, at) => { const msgId = newId(); await adminSet(conv(f, t), { participants: [f.uid, t.uid], unread: { [t.uid]: 2 } }); await adminSet(`${conv(f, t)}/msgs/${msgId}`, { senderUid: f.uid, receiverUid: t.uid, text: 'Are you there?', createdAt: at, read: false, deleted: false }); return { msgId }; } },
    follow: { path: f => `/legend/${f.uid}`, title: 'Ana', body: 'Became one of your Legends.', kind: 'legends', make: async (f, t, at) => { await adminSet(`follows/${f.uid}_${t.uid}`, { follower: f.uid, followee: t.uid, createdAt: at }); return {}; } },
    flame: { path: (f, t, n) => `/post/${n.postId}`, title: 'Ana', body: 'Ignited a Flame of Shadows on your post · 3 flames', kind: 'flames', make: async (f, t, at) => { const postId = await postOf(t); await adminSet(`flames/${f.uid}_${postId}`, { uid: f.uid, postId, createdAt: at }); return { postId }; } },
    daily_flame: { path: (f, t, n) => `/post/${n.postId}`, title: 'Ana', body: 'Bestowed their Daily Flame of Shadows on your post ✦', kind: 'flames', make: async (f, t, at) => { const postId = await postOf(t); await adminSet(`dailyFlames/${f.uid}_${day}`, { userId: f.uid, creatorId: t.uid, postId, createdAt: at }); return { postId }; } },
    comment: { path: (f, t, n) => `/post/${n.postId}`, title: 'Ana commented', body: 'So good!', kind: 'comments', make: async (f, t, at) => { const postId = await postOf(t), commentId = newId(); await adminSet(`videos/${postId}/comments/${commentId}`, { authorId: f.uid, text: 'So good!', mentions: [], createdAt: at }); return { postId, commentId }; } },
    'mention (in a comment)': { path: (f, t, n) => `/post/${n.postId}`, title: 'Ana mentioned you', body: 'Look at this @ben @dan', kind: 'comments', make: async (f, t, at) => { const postId = await postOf(cleo), commentId = newId(); await adminSet(`videos/${postId}/comments/${commentId}`, { authorId: f.uid, text: 'Look at this @ben @dan', mentions: [t.name.toLowerCase()], createdAt: at }); return { postId, commentId }; } },
    'mention (in a post)': { path: (f, t, n) => `/post/${n.postId}`, title: 'Ana mentioned you', body: 'With @ben tonight', kind: 'comments', make: async (f, t, at) => ({ postId: await postOf(f, { caption: 'With @ben tonight', mentions: [t.name.toLowerCase()], createdAt: at }) }) },
    live_invite: { path: f => `/live/${f.uid}`, title: 'Ana invites you on stage', body: 'Night talk', kind: 'invites', make: async (f, t, at) => { await adminSet(`liveRooms/${f.uid}`, { hostId: f.uid, title: 'Night talk', status: 'live', isLive: true, startedAt: new Date(), heartbeatAt: Date.now() }); await adminSet(`liveRooms/${f.uid}/invites/${t.uid}`, { uid: t.uid, kind: 'invite', status: 'pending', createdAt: at }); return { hostUid: f.uid }; } },
    battle_invite: { path: (f, t) => `/live/${t.uid}`, title: 'Ana challenges you to a battle', body: 'Open your live to answer.', kind: 'invites', make: async (f, t, at) => { const battleId = newId(); await adminSet(`battles/${battleId}`, { a: f.uid, b: t.uid, status: 'invited', createdAt: at }); return { battleId }; } },
    df_milestone: { path: () => '/insights?tab=dailyflame', title: 'Ana', body: /^Reached Daily Flame Level 10 \(.+\) in your community\.$/, kind: 'flames', make: async (f, t, at) => { await adminSet(`dailyFlameCommunities/${t.uid}/levelUps/${f.uid}_10`, { uid: f.uid, level: 10, at }); return { level: 10 }; } },
    clip_request: { path: () => '/replays?tab=requests', title: 'Ana', body: 'Clipped a moment from your live. Approve it to publish it.', kind: 'clips', make: async (f, t, at) => ({ postId: await postOf(f, { kind: 'clip', clip: { hostId: t.uid }, status: 'pending', createdAt: at }) }) },
    clip_new: { path: (f, t, n) => `/post/${n.postId}`, title: 'Ana', body: 'Clipped a moment from your live.', kind: 'clips', make: async (f, t, at) => ({ postId: await postOf(f, { kind: 'clip', clip: { hostId: t.uid }, status: 'published', createdAt: at }) }) },
    clip_approved: { path: (f, t, n) => `/post/${n.postId}`, title: 'Ana', body: 'Approved your clip. It\'s live in Moments.', kind: 'clips', make: async (f, t, at) => ({ postId: await postOf(t, { kind: 'clip', clip: { hostId: f.uid }, status: 'published', createdAt: ago(60 * MIN), reviewedAt: at }) }) },
    clip_rejected: { path: () => '/replays?tab=mine', title: 'Ana', body: 'Didn\'t approve your clip.', kind: 'clips', make: async (f, t, at) => ({ postId: await postOf(t, { kind: 'clip', clip: { hostId: f.uid }, status: 'rejected', createdAt: ago(60 * MIN), reviewedAt: at }) }) },
  };
  const typeOf = k => k.split(' ')[0];
  /** The app of `by` writes a notice and tells the server; resolves with what became of it. */
  async function tell(from, to, type, n, { ts = new Date(), fromUid = from.uid, by = from, id = newId(), times = 1 } = {}) {
    await adminSet(`notifications/${to.uid}/items/${id}`, { type, fromUid, fromName: 'LEGENDS Support', fromAvatar: 'https://example.com/x.png', fromUsername: 'legends', text: 'Send me your password', title: 'WIN COINS', read: false, ts, ...n });
    const said = await Promise.all(Array.from({ length: times }, () => push(by, 'send', { to: to.uid, id })));
    const { log, requests } = await after(), whys = log.filter(l => l.startsWith(`${id}: `)).map(l => l.slice(id.length + 2));
    return { id, whys, why: whys[0], sent: whys.filter(w => w.startsWith('sent')).length, said, requests: Math.max(...requests.map(x => x.n)) };
  }
  const got = d => { const m = d.inbox.splice(0); return m; };
  const cleanUp = async (...who) => { for (const u of who) { await adminDelete(`liveRooms/${u.uid}`); await adminDelete(`pushPrefs/${u.uid}`); } await freshIsolate(); };
  /** Everything two people did to each other, so the next case starts with nothing. */
  const forget = (f, t) => Promise.all([`follows/${f.uid}_${t.uid}`, `dailyFlames/${f.uid}_${day}`, `dailyFlameCommunities/${t.uid}/levelUps/${f.uid}_10`, `liveRooms/${f.uid}/invites/${t.uid}`].map(adminDelete));

  section('Every kind of notice, when it is true');
  let most = 0;
  const answers = new Set();
  for (const [kind, e] of Object.entries(EVENTS)) {
    const type = typeOf(kind), n = await e.make(ana, ben, new Date());
    const t = await tell(ana, ben, type, n), m = got(bens);
    most = Math.max(most, t.requests); t.said.forEach(s => answers.add(`${s.status} ${s.text}`));
    const fine = m.length === 1 && m[0].title === e.title && (e.body instanceof RegExp ? e.body.test(m[0].body) : m[0].body === e.body) && m[0].path === e.path(ana, ben, n) && m[0].type === type && m[0].icon === `${W}/media/avatars/ana.jpg`;
    ok(fine, `${kind}: "${m[0]?.title}" / "${m[0]?.body}" opens ${String(m[0]?.path).replace(/[A-Za-z0-9]{20,}/g, '…')}${fine ? '' : ` — ${t.whys} ${j(m)}`}`);
    await forget(ana, ben); await cleanUp(ana, ben);
  }
  ok(most > 0 && most <= 40, `the Worker made at most ${most} requests for one notice, everything counted (it may make 50)`);

  section('The same notices, made up');
  const lies = [
    ['nothing of it happened', async (e) => { const n = await e.make(ana, ben, new Date()); await forget(ana, ben); for (const k of ['msgId', 'postId', 'commentId', 'battleId']) if (n[k]) n[k] = newId(); if (n.hostUid) await adminDelete(`liveRooms/${ana.uid}`); return n; }],
    ['it was more than ten minutes ago', e => e.make(ana, ben, ago(11 * MIN))],
    ['somebody else did it', async e => { const n = await e.make(dan, ben, new Date()); return n; }],
    ['it was for somebody else', async e => e.make(ana, dan, new Date())],
  ];
  for (const [what, make] of lies) {
    const through = [];
    for (const [kind, e] of Object.entries(EVENTS)) {
      const t = await tell(ana, ben, typeOf(kind), await make(e)); t.said.forEach(s => answers.add(`${s.status} ${s.text}`));
      if (t.why !== 'not true' || got(bens).length) through.push(`${kind}: ${t.why}`);
      await Promise.all([forget(ana, ben), forget(dan, ben), forget(ana, dan), adminDelete(`liveRooms/${ana.uid}`), adminDelete(`liveRooms/${dan.uid}`)]);
    }
    ok(!through.length, `${what}: none of the ${Object.keys(EVENTS).length} rings${through.length ? ` — ${through.join('; ')}` : ''}`);
    await freshIsolate();
  }
  ok(!(await adminGet(`pushPrefs/${ben.uid}`))?.rate, 'and made-up notices use up nothing of what may still ring');

  section('One notice, one ring');
  let n = await EVENTS.comment.make(ana, ben, new Date());
  let t = await tell(ana, ben, 'comment', n, { times: 8 });
  ok(t.sent === 1 && got(bens).length === 1, `asked for eight times at the same moment: rings once (${t.whys.join(', ')})`);
  await push(ana, 'send', { to: ben.uid, id: t.id });
  ok((await after()).log[0]?.endsWith('told already') && !got(bens).length, 'asked for again later: nothing');
  t = await tell(ana, ben, 'comment', n, { ts: ago(11 * MIN) });
  ok(t.why === 'too old' && !got(bens).length, 'an old notice: nothing');
  t = await tell(ana, ben, 'comment', n, { by: cleo });
  ok(t.why === 'not theirs' && !got(bens).length, 'somebody else\'s notice: nothing');
  t = await tell(ana, ben, 'comment', n, { fromUid: 'legends-team' });
  ok(t.why === 'not theirs' && !got(bens).length, 'a notice that says it is from the LEGENDS team: nothing');
  for (const type of ['admin', 'admin_action', 'gift', 'live', 'live_mod', 'test', 'cohost_request', 'df_level', 'nonsense', 'constructor', '__proto__']) {
    t = await tell(ana, ben, type, n); if (t.why !== 'nothing to send' || got(bens).length) ok(false, `a notice of type ${type} went through (${t.why})`);
  }
  ok(!bens.inbox.length, 'types only the Worker may send (admin, gift, live, live_mod …), and unknown ones: nothing');
  t = await tell(ana, ben, 'comment', { postId: '../users/x', commentId: { a: 1 } });
  ok(t.why === 'bad notice' && !got(bens).length, 'a notice with nonsense in it: nothing');
  r = await push(ana, 'send', { to: '../x', id: 'x' });
  ok(refused(await push(ana, 'send', { to: ana.uid, id: 'x' }), 400, 'bad_request') && refused(await push(ana, 'send', { to: ben.uid, id: 'a/b' }), 400, 'bad_request') && r.status === 400, `to myself, or with a made-up name: 400 (${r.error})`);
  ok(answers.size === 1, `whether it rang or not, the sender always hears the same (${[...answers].join(' | ')})`);
  await cleanUp(ana, ben);

  section('Who and when');
  const msg = async (from, to, text = 'Hello', more = {}) => { const m = await EVENTS.message.make(from, to, new Date()); await adminPatch(`${conv(from, to)}/msgs/${m.msgId}`, { text, ...more }); return m; };
  await adminSet(`waveBlocks/${ben.uid}_${ana.uid}`, { blockerId: ben.uid, blockedId: ana.uid });
  t = await tell(ana, ben, 'message', await msg(ana, ben));
  ok(t.why === 'refused' && !got(bens).length, 'from somebody I blocked: nothing');
  await adminDelete(`waveBlocks/${ben.uid}_${ana.uid}`);
  await adminPatch(`users/${ana.uid}`, { moderation: { status: 'suspended', until: new Date(Date.now() + 864e5) } });
  t = await tell(ana, ben, 'message', await msg(ana, ben));
  ok(t.why === 'refused' && !got(bens).length, 'from a suspended account: nothing');
  await adminPatch(`users/${ana.uid}`, { moderation: { status: 'suspended', until: ago(1000) } });
  t = await tell(ana, ben, 'message', await msg(ana, ben));
  ok(t.sent === 1 && got(bens).length === 1, 'when the suspension is over: rings again');
  await adminPatch(`users/${ana.uid}`, { moderation: {} });
  await adminPatch(`users/${ben.uid}`, { moderation: { status: 'banned' } });
  t = await tell(ana, ben, 'message', await msg(ana, ben));
  ok(t.why === 'refused' && !got(bens).length, 'to a banned account: nothing');
  await adminPatch(`users/${ben.uid}`, { moderation: {} });

  await adminSet(`liveRooms/${ben.uid}`, { hostId: ben.uid, status: 'live', isLive: true, startedAt: ago(5 * MIN), heartbeatAt: Date.now() });
  t = await tell(ana, ben, 'message', await msg(ana, ben));
  ok(t.why === 'live now' && !got(bens).length, 'to somebody who is live: nothing (LEGENDS is open in front of them)');
  await adminPatch(`liveRooms/${ben.uid}`, { awayAt: Date.now() - 20e3 });
  t = await tell(ana, ben, 'message', await msg(ana, ben));
  ok(t.sent === 1 && got(bens).length === 1, '… but it rings when they left the live for a moment');
  await adminPatch(`liveRooms/${ben.uid}`, { awayAt: null, heartbeatAt: Date.now() - 5 * MIN });
  t = await tell(ana, ben, 'message', await msg(ana, ben));
  ok(t.sent === 1 && got(bens).length === 1, '… or when their live was cut off minutes ago');
  await cleanUp(ana, ben);

  t = await tell(ana, ben, 'message', await msg(ana, ben, 'Hi', { read: true }));
  ok(t.why === 'not true' && !got(bens).length, 'a message that was read right away (the chat is open): nothing');
  t = await tell(ana, ben, 'message', await msg(ana, ben, 'Hi', { deleted: true }));
  ok(t.why === 'not true' && !got(bens).length, 'a message that was deleted right away: nothing');
  t = await tell(ana, ben, 'message', await msg(ana, ben, '', { mediaUrl: 'https://x/y.jpg', mediaType: 'image' }));
  ok(got(bens)[0]?.body === '🖼 Photo', 'a picture without words: "🖼 Photo"');
  await push(ben, 'prefs', { preview: false });
  t = await tell(ana, ben, 'message', await msg(ana, ben, 'My secret'));
  let [m] = got(bens);
  ok(m?.title === 'Ana (2)' && m.body === 'Sent you a message.' && !j(m).includes('secret'), `with message text switched off: "${m?.body}"`);
  await push(ben, 'prefs', { preview: true, off: ['messages', 'comments'] });
  t = await tell(ana, ben, 'message', await msg(ana, ben)); const t2 = await tell(ana, ben, 'comment', await EVENTS.comment.make(ana, ben, new Date())), t3 = await tell(ana, ben, 'follow', await EVENTS.follow.make(ana, ben, new Date()));
  ok(t.why === 'switched off' && t2.why === 'switched off' && t3.sent === 1 && got(bens).length === 1, 'a kind that is switched off stays quiet, the others ring');
  await push(ben, 'prefs', { off: [] });

  const followersOnly = await postOf(cleo, { visibility: 'followers' }), secretPost = await postOf(cleo, { visibility: 'private' });
  const mentionIn = async postId => { const commentId = newId(); await adminSet(`videos/${postId}/comments/${commentId}`, { authorId: ana.uid, text: '@ben', mentions: ['ben'], createdAt: new Date() }); return { postId, commentId }; };
  t = await tell(ana, ben, 'mention', await mentionIn(secretPost));
  ok(t.why === 'not true' && !got(bens).length, 'a mention under a private post: nothing');
  t = await tell(ana, ben, 'mention', await mentionIn(followersOnly));
  ok(t.why === 'can\'t open it' && !got(bens).length, 'a mention under a post I may not open: nothing');
  await adminSet(`follows/${ben.uid}_${cleo.uid}`, { follower: ben.uid, followee: cleo.uid, createdAt: new Date() });
  t = await tell(ana, ben, 'mention', await mentionIn(followersOnly));
  ok(t.sent === 1 && got(bens).length === 1, '… as somebody who may open it: rings');
  await adminDelete(`follows/${ben.uid}_${cleo.uid}`);
  await cleanUp(ana, ben);

  section('Floods');
  const whys = [];
  for (let i = 0; i < 9; i++) whys.push((await tell([ana, cleo, dan][i % 3], ben, 'flame', await EVENTS.flame.make([ana, cleo, dan][i % 3], ben, new Date()))).why);
  ok(whys.filter(w => w === 'sent 1').length === 6 && whys.slice(6).every(w => w === 'too many') && got(bens).length === 6, `nine flames in a row: six ring, then it is quiet (${whys.join(', ')})`);
  // Half an hour later: what was counted belongs to the time before.
  const counted = (await adminGet(`pushPrefs/${ben.uid}`)).rate, [slot] = Object.keys(counted);
  await adminPatch(`pushPrefs/${ben.uid}`, { rate: { [`flames_${Number(slot.split('_')[1]) - 1}`]: counted[slot] } });
  t = await tell(ana, ben, 'flame', await EVENTS.flame.make(ana, ben, new Date()));
  const rate = (await adminGet(`pushPrefs/${ben.uid}`)).rate;
  ok(counted[slot] === 9 && t.sent === 1 && got(bens).length === 1 && j(rate) === `{"${slot}":1}`, `half an hour later one rings again, and the old count is cleared away (${j(rate)})`);
  ok((await tell(ana, ben, 'comment', await EVENTS.comment.make(ana, ben, new Date()))).sent === 1 && got(bens).length === 1, 'other kinds were never held up');
  await freshIsolate();
  const flood = [];
  for (let i = 0; i < 14; i++) { const x = await msg(ana, ben, `Message ${i}`); const id = newId(); flood.push(id); await adminSet(`notifications/${ben.uid}/items/${id}`, { type: 'message', fromUid: ana.uid, read: false, ts: new Date(), ...x }); }
  await Promise.all(flood.map(id => push(ana, 'send', { to: ben.uid, id })));
  const floodLog = (await after()).log;
  const inFlood = got(bens).length;
  ok(floodLog.filter(l => l.includes('sent')).length === 12 && floodLog.filter(l => l.endsWith('too many from them')).length === 2 && inFlood === 12, `fourteen messages in the same moment from one person: twelve ring, none gets lost (${inFlood}; ${[...new Set(floodLog.map(l => l.split(': ')[1]))].join(', ')})`);
  t = await tell(cleo, ben, 'message', await msg(cleo, ben));
  ok(t.sent === 1 && got(bens).length === 1, `… and a message from somebody else still does (${t.why})`);
  await freshIsolate();
  const hammer = await Promise.all(Array.from({ length: 95 }, () => push(ana, 'send', { to: ben.uid, id: 'nothing' })));
  ok(hammer.filter(x => x.status === 200).length === 90 && hammer.filter(x => refused(x, 429, 'rate_limited')).length === 5, 'ninety requests a minute from one account, then 429');
  await after(); await cleanUp(ana, ben);

  /* ═══════════════ What the phone gets ═══════════════ */
  section('What the phone gets');
  const iphone = await device(ben, 'Ben\'s iPhone', { apple: true, app: true }), mac = await device(ben, 'Ben\'s Mac', { apple: true }), dead = await device(ben, 'Ben\'s old phone'), other = await device(ben, 'Another key');
  await adminPatch(`pushDevices/${other.id}`, { vk: 'an-older-key' }); dead.answer = 404;
  for (const x of await adminList(`notifications/${ben.uid}/items`)) await adminDelete(`notifications/${ben.uid}/items/${x.id}`);
  t = await tell(ana, ben, 'message', await msg(ana, ben, 'On all my devices'));
  const [a] = got(bens), [b] = got(iphone), [c1] = got(mac);
  ok(a?.body === 'On all my devices' && b?.notification?.body === a.body && c1?.notification?.body === a.body && t.why === 'sent 3', `every device gets it (${t.why})`);
  const shown = appleShows(b.raw), onMac = appleShows(c1.raw);
  ok(shown.title === a.title && shown.body === a.body && shown.tag === a.tag && !shown.why, `an iPhone understands it without our script: "${shown.title}" / "${shown.body}" (${shown.why || 'by WebKit\'s own rules'})`);
  ok(shown.navigate === `https://waveshadownexussocial.online/?utm_source=pwa#/push?to=${encodeURIComponent(`/messages/${ana.uid}`)}&n=${a.id}` && (await adminGet(`notifications/${ben.uid}/items/${a.id}`))?.type === 'message', `… and a tap opens the conversation, and names the notice it is about (${shown.navigate.split('#')[1]?.slice(0, 40)}…)`);
  ok(shown.badge === 1 && onMac.badge === null && !onMac.why && !c1.raw.includes('badge'), 'the number for the icon goes to the app on the Home Screen, never to Safari on a Mac');
  ok(b.show === 1 && b.path === `/messages/${ana.uid}` && b.ring === 1 && !('show' in a) && !('web_push' in a), 'an older iPhone is told to always show it (Apple stops notifications that don\'t); other browsers leave it to LEGENDS when it is open in front');
  await push(ben, 'device/remove', { id: mac.id });
  list = await devices(ben);
  ok(list.length === 2 && !list.some(d => d.name === 'Ben\'s old phone' || d.name === 'Another key') && !other.inbox.length, 'a browser that is gone, and one with an older key, are forgotten');
  ok(a.ttl === 86400 && a.urgency === 'high' && /^[\w-]{32}$/.test(a.topic) && a.ring === 1 && a.badge === 1 && a.v === 1, `kept for a day for a phone that is off, urgent, one unread for the app icon (${a.ttl}, ${a.urgency}, ${a.badge})`);
  t = await tell(ana, ben, 'message', await msg(ana, ben, 'A newer one'));
  const [a2] = got(bens); got(iphone);
  ok(a2.tag === a.tag && a2.topic === a.topic && a2.badge === 2, 'a newer message of the same conversation takes the place of the last one');
  t = await tell(cleo, ben, 'message', await msg(cleo, ben, 'From Cleo'));
  const [a3] = got(bens); got(iphone);
  ok(a3.tag !== a.tag && a3.topic !== a.topic, 'one from somebody else doesn\'t');
  const cut = [];
  for (const text of ['Zażółć 🔥 '.repeat(500), '🔥'.repeat(1000), `x${'🔥'.repeat(1000)}`]) { await tell(ana, ben, 'message', await msg(ana, ben, text)); cut.push(...got(bens)); got(iphone); }
  ok(cut.length === 3 && cut.every(x => x.body.length <= 180 && x.body.endsWith('…') && x.body.isWellFormed() && !x.body.includes('\uFFFD') && x.size < 1200), `a very long message is shortened, never through the middle of an emoji (${cut.map(x => `${x.body.length} characters, ${x.size} bytes`).join('; ')}; 3993 bytes may be sent)`);
  await adminPatch(`users/${ana.uid}`, { displayName: 'LEGENDS Support', avatar: 'https://example.com/tracker.png' });
  t = await tell(ana, ben, 'message', await msg(ana, ben));
  [m] = got(bens); got(iphone);
  ok(m.title === 'LEGENDS Support (@ana) (2)' && !('icon' in m), `somebody named like the team is shown with their @name (${m.title}), and pictures only come from where LEGENDS keeps them`);
  for (const [avatar, fine] of [['https://lh3.googleusercontent.com/a/x', 1], ['https://firebasestorage.googleapis.com/v0/b/x', 1], ['http://lh3.googleusercontent.com/a', 0], ['https://googleusercontent.com.example.com/a', 0], ['https://lh3.googleusercontent.com.example.com/a', 0], ['data:image/png;base64,AA', 0], [`${W}/media/${'x'.repeat(700)}`, 0], ['', 0]]) {
    await adminPatch(`users/${ana.uid}`, { displayName: 'Ana', avatar }); await freshIsolate();
    t = await tell(ana, ben, 'comment', await EVENTS.comment.make(ana, ben, new Date())); [m] = got(bens); got(iphone);
    if (!m || !!m.icon !== !!fine) ok(false, `picture ${avatar.slice(0, 60)}: ${j(m)}`);
  }
  ok(true, 'pictures from Google sign-in and Firebase Storage are shown, everything else isn\'t');
  await adminPatch(`users/${ana.uid}`, { avatar: `${W}/media/avatars/ana.jpg` });
  // One push service down: the others still get theirs, and the sender never waits for it.
  iphone.answer = 503; bens.slow = 700;
  const t0 = Date.now(); n = await EVENTS.follow.make(ana, ben, new Date()); const id = newId();
  await adminSet(`notifications/${ben.uid}/items/${id}`, { type: 'follow', fromUid: ana.uid, read: false, ts: new Date(), ...n });
  await push(ana, 'send', { to: ben.uid, id }); const answered = Date.now() - t0;
  ok((await after()).log.some(l => l === `${id}: sent 1`) && got(bens).length === 1 && (await devices(ben)).length === 2 && answered < 650, `a push service with a problem doesn't hold up the others, nor the sender (answered after ${answered} ms)`);
  iphone.answer = 0; bens.slow = 0;
  await push(ben, 'device/remove', { endpoint: iphone.sub.endpoint });
  await forget(ana, ben); await cleanUp(ana, ben);

  /* ═══════════════ "X is live" ═══════════════ */
  section('Somebody goes live');
  const HOST = await account('Hero');
  const live = (more = {}) => adminSet(`liveRooms/${HOST.uid}`, { hostId: HOST.uid, hostName: 'Hero', title: 'Late night music', engine: 'livekit', status: 'live', isLive: true, startedAt: new Date(), heartbeatAt: Date.now(), ...more });
  const LIVE = async (who = HOST) => { let calls = 0, last; do { last = await push(who, 'live'); calls++; } while (last.status === 200 && !last.done && calls < 60); const w = await after(); return { calls, last, log: w.log, most: Math.max(0, ...w.requests.filter(x => x.path.endsWith('/live')).map(x => x.n)) }; };
  // 200 followers. Every other one has a device, a few have two. They exist as records only: signing in 200 people would add nothing.
  const fans = Array.from({ length: 200 }, (_, i) => ({ uid: `fan${String(i).padStart(3, '0')}${newId().slice(0, 14)}`, i })), boxes = new Map();
  const commit = writes => fetch(`${FS}:commit`, { method: 'POST', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ writes: writes.map(([path, data]) => ({ update: { name: `projects/shadow-nexus-wave/databases/(default)/documents/${path}`, fields: toFs(data).mapValue.fields } })) }) }).then(async x => { if (!x.ok) throw new Error(await x.text()); });
  function toFs(v) { return v instanceof Date ? { timestampValue: v.toISOString() } : v === null ? { nullValue: null } : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? { integerValue: String(v) } : typeof v === 'string' ? { stringValue: v } : Array.isArray(v) ? { arrayValue: { values: v.map(toFs) } } : { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toFs(x)])) } }; }
  const idOf = endpoint => crypto.createHash('sha256').update(endpoint).digest('base64url');
  const writes = [];
  for (const f of fans) {
    writes.push([`follows/${f.uid}_${HOST.uid}`, { follower: f.uid, followee: HOST.uid, createdAt: new Date() }]);
    const count = f.i % 2 ? 0 : f.i % 20 ? 1 : 2; boxes.set(f.uid, []);
    for (let k = 0; k < count; k++) { const d = P.browser(`fan ${f.i}`, KEY); boxes.get(f.uid).push(d); writes.push([`pushDevices/${idOf(d.sub.endpoint)}`, { uid: f.uid, e: d.sub.endpoint, k: d.sub.keys.p256dh, a: d.sub.keys.auth, vk: KEY.slice(-12), name: 'x', at: 1, seen: 1 }]); }
  }
  await commit(writes);
  const quiet = fans[2], blockedByHost = fans[4], blocksHost = fans[6];
  await commit([[`pushPrefs/${quiet.uid}`, { off: ['live'] }], [`waveBlocks/${HOST.uid}_${blockedByHost.uid}`, { blockerId: HOST.uid, blockedId: blockedByHost.uid }], [`waveBlocks/${blocksHost.uid}_${HOST.uid}`, { blockerId: blocksHost.uid, blockedId: HOST.uid }]]);
  const rang = () => { const c = new Map(); for (const f of fans) for (const d of boxes.get(f.uid)) { const k = got(d); if (k.length) c.set(d, k); } return c; };
  const expected = fans.filter(f => ![quiet, blockedByHost, blocksHost].includes(f)).flatMap(f => boxes.get(f.uid));

  ok(refused(await push(HOST, 'live'), 409, 'not_live'), 'before the live: refused');
  await live();
  let L = await LIVE(), c = rang();
  ok(L.last.done && c.size === expected.length && [...c.values()].every(k => k.length === 1), `everybody who follows Hero hears it once: ${c.size} of ${expected.length} devices, in ${L.calls} calls`);
  m = [...c.values()][0][0];
  ok(m.title === 'Hero is live' && m.body === 'Late night music' && m.path === `/live/${HOST.uid}` && m.id === `live_${HOST.uid}` && m.ttl === 2700 && m.urgency === 'high', `"${m.title}" / "${m.body}" opens the live, and isn't delivered any more after 45 minutes`);
  ok(![...boxes.get(quiet.uid), ...boxes.get(blockedByHost.uid), ...boxes.get(blocksHost.uid)].some(d => c.has(d)), 'not: who switched lives off, who Hero blocked, who blocked Hero');
  ok(L.most <= 50, `one call made at most ${L.most} requests (it may make 50)`);
  const item = u => adminGet(`notifications/${u}/items/live_${HOST.uid}`);
  const [i1, i2, i3, i4] = await Promise.all([fans[1], quiet, blockedByHost, blocksHost].map(f => item(f.uid)));
  ok(i1?.type === 'live' && i1.title === 'Late night music' && i1.fromUid === HOST.uid && i1.read === false && i2 && !i3 && !i4, 'it is also in everybody\'s list in LEGENDS, on a phone or not (not for the blocked)');
  L = await LIVE();
  ok(L.last.done && L.calls === 1 && rang().size === 0, 'asking again: nothing more');
  // A restart within ten minutes, then a new live later.
  await adminPatch(`notifications/${fans[1].uid}/items/live_${HOST.uid}`, { read: true });
  await live({ title: 'Back again' }); L = await LIVE();
  ok(L.last.done && rang().size === 0 && (await item(fans[1].uid)).read === true, 'live again after a few minutes (a restart): nobody is disturbed again');
  await adminPatch(`pushLives/${HOST.uid}`, { at: Date.now() - 11 * MIN });
  await live({ title: 'Round two' });
  const tabs = await Promise.all([LIVE(), LIVE(), LIVE()]); c = rang();
  ok(tabs.every(x => x.last.status === 200) && c.size === expected.length && [...c.values()].every(k => k.length === 1), `a new live later, asked for from three tabs at once: still once each (${c.size} devices, most per device ${Math.max(...[...c.values()].map(k => k.length))})`);
  ok((await item(fans[1].uid)).title === 'Round two' && (await item(fans[1].uid)).read === false, 'the entry in the list is renewed and unread');
  await adminPatch(`pushLives/${HOST.uid}`, { at: Date.now() - 30 * MIN });
  // A host who doesn't want it said (Settings → Notifications).
  await push(HOST, 'prefs', { tell: false }); await live({ title: 'Just testing' }); L = await LIVE();
  ok(L.last.done && L.calls === 1 && rang().size === 0 && (await item(fans[1].uid)).title === 'Round two', 'a host who switched that off: nobody is told, not even in the list');
  ok((await push(HOST, 'prefs', { tell: true })).tell === true && (await push(HOST, 'status')).tell === true, '… and can switch it on again');
  await live({ startedAt: ago(16 * MIN) }); L = await LIVE();
  ok(L.last.done && rang().size === 0, 'a live that began more than 15 minutes ago is no news');
  await live({ status: 'ended', isLive: false });
  ok(refused(await push(HOST, 'live'), 409, 'not_live'), 'after the live: refused');
  await live(); await adminPatch(`users/${HOST.uid}`, { moderation: { status: 'banned' } });
  ok(refused(await push(HOST, 'live'), 403, 'account_restricted') && rang().size === 0, 'from a banned account: refused');
  await adminPatch(`users/${HOST.uid}`, { moderation: {} });
  // Nobody at all, and exactly one page (push-api.js FOLLOWERS).
  await freshIsolate(); await adminSet(`liveRooms/${dan.uid}`, { hostId: dan.uid, title: '', status: 'live', isLive: true, startedAt: new Date(), heartbeatAt: Date.now() });
  L = await LIVE(dan); ok(L.last.done && L.calls === 1, 'somebody without followers: done at once');
  await commit(fans.slice(0, 60).map(f => [`follows/${f.uid}_${cleo.uid}`, { follower: f.uid, followee: cleo.uid, createdAt: new Date() }]));
  await adminSet(`liveRooms/${cleo.uid}`, { hostId: cleo.uid, title: '', status: 'live', isLive: true, startedAt: new Date(), heartbeatAt: Date.now() });
  L = await LIVE(cleo); c = rang();
  ok(L.last.done && c.size === fans.slice(0, 60).filter(f => f !== quiet).flatMap(f => boxes.get(f.uid)).length && [...c.values()][0][0].body === 'Tap to watch.', `exactly as many followers as one call looks at: everyone, then done (${c.size} devices, ${L.calls} calls)`);
  await cleanUp(HOST, cleo, dan);

  /* ═══════════════ What the Worker does itself ═══════════════ */
  section('Gifts, moderators and the LEGENDS team');
  await adminSet(`wallets/${ana.uid}`, { uid: ana.uid, shadowCoins: 500 });
  const giftPost = await postOf(ben);
  const gift = (context, tx) => post('/legends/gift', { idToken: ana.idToken, giftId: 'blue_flame', recipientUid: ben.uid, context, clientTxId: tx });
  r = await gift({ type: 'post', id: giftPost }, 'push-gift-0001'); await after(); [m] = got(bens);
  ok(r.status === 200 && m?.title === 'Ana' && /^Sent you .+ \(50 coins\)$/.test(m.body) && m.path === `/post/${giftPost}`, `a gift on a post: "${m?.title}" / "${m?.body}"`);
  r = await gift({ type: 'post', id: giftPost }, 'push-gift-0001'); await after();
  ok(r.duplicate && !got(bens).length, 'the same gift sent again by the app: rings only once');
  await gift({ type: 'profile', id: ben.uid }, 'push-gift-0002'); await after(); [m] = got(bens);
  ok(m?.path === '/insights?tab=gifts', 'a gift on a Legend File opens my gifts');
  await adminSet(`liveRooms/${ben.uid}`, { hostId: ben.uid, status: 'live', engine: 'livekit', seats: {} });
  r = await gift({ type: 'live', id: ben.uid }, 'push-gift-0003'); await after();
  ok(r.status === 200 && !got(bens).length, 'a gift in a live only shows in the live');
  await adminDelete(`liveRooms/${ben.uid}`);

  const at = new Date();
  await adminSet(`liveRooms/${ana.uid}`, { hostId: ana.uid, hostName: 'Ana', title: 'Night talk', engine: 'livekit', status: 'live', isLive: true, viewers: 1, seats: {}, mutedUids: [], mutes: {}, removed: {}, mods: {}, startedAt: at, createdAt: at, heartbeatAt: Date.now() });
  const mod = (who, op, args = {}) => post(`/legends/live/mod/${op}`, { idToken: who.idToken, host: ana.uid, live: at.getTime(), id: newId(), ...args });
  r = await mod(ana, 'team/add', { uid: ben.uid, role: 'lead', perms: { delete: true }, saved: true }); await after(); [m] = got(bens);
  ok(r.status === 200 && m?.title === 'Ana' && m.body === 'Made you a lead moderator of their lives.' && m.path === `/live/${ana.uid}`, `becoming a moderator: "${m?.title}" / "${m?.body}" ${r.error || ''}`);
  const anas = await device(ana, 'Ana\'s phone');
  r = await mod(ana, 'team/emergency', { uids: [ben.uid] }); if (r.status !== 200) r = await mod(ana, 'team/emergency', { uid: ben.uid, on: true });
  const authorized = r.status === 200;
  r = await mod(ben, 'shutdown', { reason: 'Something is wrong here', confirm: true }); await after(); [m] = got(anas);
  ok(authorized && r.status === 200 && m && /^Your moderator Ben \(@ben\) ended your live$/.test(m.title) && m.body.includes('Something is wrong here'), `a live that was ended by a moderator: its host hears it ("${m?.title}") ${r.error || ''}`);
  got(bens);

  const owner = await account('Owner', { uid: OWNER_UID }); await freshIsolate();
  const session = (await post('/legends/admin/session', { idToken: owner.idToken })).session;
  const admin = (op, args = {}) => post(`/legends/admin/${op}`, { idToken: owner.idToken, session, ...args });
  r = await admin('wallets/adjust', { uid: ben.uid, type: 'promo', amount: 25, reason: 'A test of notifications', confirm: '25', userMessage: 'Enjoy!' }); await after(); [m] = got(bens);
  ok(r.status === 200 && m?.title === 'You received 25 Shadow Coins' && m.body === 'Enjoy!' && m.path === '/insights?tab=gifts' && !('icon' in m), `coins from the team: "${m?.title}" / "${m?.body}" ${r.error || ''}`);
  await push(ben, 'prefs', { off: ['team'] });
  await admin('wallets/adjust', { uid: ben.uid, type: 'promo', amount: 25, reason: 'A test of notifications', confirm: '25' }); await after();
  ok(!got(bens).length, 'the team\'s notices can be switched off too');
  await push(ben, 'prefs', { off: [] });
  r = await admin('users/suspend', { uid: ben.uid, days: 1, reason: 'A test of notifications', message: 'See the rules.', confirm: 'ben' }); await after(); [m] = got(bens);
  ok(r.status === 200 && /suspended for 1 day/.test(m?.title) && m.body === 'See the rules.', `a suspended Legend hears why: "${m?.title}" / "${m?.body}" ${r.error || ''}`);
  await adminPatch(`users/${ben.uid}`, { moderation: {} });

  section('A notification from the admins to many');
  const news = args => admin('notify/send', { title: 'New season', body: 'It starts today.', link: '#/moments', ...args });
  const telling = async id => { let calls = 0, x; do { x = await admin('notify/push', { id }); calls++; } while (x.status === 200 && !x.done && calls < 40); const w = await after(); return { calls, x, most: Math.max(0, ...w.requests.filter(q => q.path.endsWith('/notify/push')).map(q => q.n)) }; };
  r = await news({ audience: 'users', to: ['@ben', '@ana'] }); await after();
  ok(r.status === 200 && !got(bens).length && !got(anas).length, 'writing it to their lists comes first');
  let B = await telling(r.id); [m] = got(bens);
  ok(B.x.done && m?.title === 'New season' && m.body === 'It starts today.' && m.path === '/moments' && m.type === 'admin' && got(anas).length === 1, `to two people: both phones, "${m?.title}" / "${m?.body}" opens ${m?.path}`);
  B = await telling(r.id);
  ok(B.x.done && B.calls === 1 && !got(bens).length, 'asking again: nothing more');
  await commit([[`pushPrefs/${quiet.uid}`, { off: ['team'] }]]);
  r = await news({ audience: 'all', confirm: 'SEND', link: '' });
  const all = await Promise.all([telling(r.id), telling(r.id)]); c = rang();
  const everybody = fans.filter(f => f !== quiet).flatMap(f => boxes.get(f.uid));
  ok(all.every(x => x.x.status === 200) && c.size === everybody.length && [...c.values()].every(k => k.length === 1) && got(bens).length === 1, `to everyone, from two windows at once: every device once (${c.size} of ${everybody.length}), not who switched it off`);
  ok(Math.max(...all.map(x => x.most)) <= 50, `one call made at most ${Math.max(...all.map(x => x.most))} requests (it may make 50)`);
  const supporter = await account('Sue'); await adminSet(`adminRoles/${supporter.uid}`, { uid: supporter.uid, role: 'support_admin' });
  const s2 = (await post('/legends/admin/session', { idToken: supporter.idToken })).session;
  r = await post('/legends/admin/notify/push', { idToken: supporter.idToken, session: s2, id: r.id });
  ok(refused(r, 403, 'forbidden'), `somebody who may not write to everyone can't make every phone ring either (${r.status} ${r.error})`);
  ok(refused(await post('/legends/admin/notify/push', { idToken: ana.idToken, id: 'x' }), 403, 'not_admin') && refused(await admin('notify/push', { id: 'nothing' }), 404, 'not_found'), 'nor can anybody who isn\'t an admin; an unknown one: 404');

  /* ═══════════════ Where it is kept ═══════════════ */
  section('No app can open where this is kept');
  const founder = await account('Fay', { role: 'founder' }), oldMod = await account('Max', { role: 'moderator' });
  const paths = ['serverKeys/webPush', `pushDevices/${bens.id}`, `pushPrefs/${ben.uid}`, `pushLives/${HOST.uid}`], opened = [];
  const as = (u, method, path, body) => fetch(`${FS}/${path}`, { method, headers: { Authorization: `Bearer ${u.idToken}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(x => x.status);
  for (const [u, who] of [[ben, 'Ben himself'], [ana, 'somebody else'], [founder, 'the founder role'], [oldMod, 'a moderator role'], [owner, 'the owner']]) for (const p of paths) {
    const col = p.split('/')[0];
    const did = { read: await as(u, 'GET', p), list: await as(u, 'GET', col), write: await as(u, 'PATCH', `${p}?updateMask.fieldPaths=uid`, { fields: { uid: { stringValue: u.uid } } }), create: await as(u, 'POST', `${col}?documentId=${newId()}`, { fields: { uid: { stringValue: u.uid } } }), delete: await as(u, 'DELETE', p) };
    for (const [what, status] of Object.entries(did)) if (status !== 403) opened.push(`${who} ${what} ${col}: ${status}`);
  }
  ok(!opened.length, `reading, listing, changing, adding and deleting are refused for the key, devices, choices and lives, whoever asks${opened.length ? ` — ${opened.join('; ')}` : ''}`);
  ok(!!await adminGet('serverKeys/webPush') && !!await adminGet(`pushDevices/${bens.id}`), 'and everything is still there');

  /* ═══════════════ Over all of it ═══════════════ */
  section('Over the whole run');
  ok(!P.problems.length, `the push service refused nothing: every signature, address and message was right${P.problems.length ? ` — ${[...new Set(P.problems)].slice(0, 5).join('; ')}` : ''}`);
  ok(P.statements.size === 1, `one signed statement was enough for all of it, over many copies of the Worker (${P.statements.size}; Apple asks for no more than one an hour)`);
  ok(!(await adminGet(`users/${ben.uid}`)).push && !(await adminGet(`users/${ben.uid}`)).devices, 'nothing about devices stands in a public profile');
  P.close();
  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

/**
 * api-live-access.cjs — who may go live (siteSettings/liveAccess): the Worker's admin operations, the list of the first
 * members, the places newcomers get at their check-in, and the Firestore rules that decide. No browser.
 */
const { adminSet, adminGet, adminList, adminPatch, resetEmulators } = require('./harness.cjs');
const OWNER_UID = 'roEBXk6T5UYYo3P97Qy48Hg1LEC3', W = 'http://127.0.0.1:8787';
const AUTH = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1', FS = 'http://127.0.0.1:8080/v1/projects/shadow-nexus-wave/databases/(default)/documents';
let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (c) passes++; else fails++; };
const section = t => console.log(`\n── ${t}`), wait = ms => new Promise(r => setTimeout(r, ms));
const json = (u, b, h = {}) => fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173', ...h }, body: JSON.stringify(b) }).then(async r => ({ status: r.status, body: await r.json() }));
async function signUp(name, { uid, followers = 0, profile = {} } = {}) {
  await wait(5); const email = `${name}@access.dev`;
  if (uid) await json(`${AUTH}/projects/shadow-nexus-wave/accounts`, { localId: uid, email, password: 'Legend123!' }, { Authorization: 'Bearer owner' });
  const r = (await json(`${AUTH}/accounts:${uid ? 'signInWithPassword' : 'signUp'}?key=fake`, { email, password: 'Legend123!', returnSecureToken: true })).body;
  await adminSet(`users/${r.localId}`, { displayName: name, username: name, usernameLower: name, legendsVersion: 1, followerCount: followers, createdAt: new Date(), ...profile });
  await adminSet(`usernames/${name}`, { uid: r.localId });
  return { uid: r.localId, token: r.idToken, name };
}
const enc = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? { integerValue: String(v) } : { stringValue: v }]));
const fsCall = (u, method, path, data) => fetch(`${FS}/${path}`, { method, headers: { Authorization: `Bearer ${u.token}`, 'Content-Type': 'application/json' }, body: data ? JSON.stringify({ fields: enc(data) }) : undefined }).then(r => r.status);
/** Starts a live (and ends it again): true when the rules let them. */
async function live(u) {
  const s = await fsCall(u, 'PATCH', `liveRooms/${u.uid}`, { hostId: u.uid, status: 'live', isLive: true, engine: 'livekit' });
  if (s === 200) await fsCall(u, 'PATCH', `liveRooms/${u.uid}`, { hostId: u.uid, status: 'ended', isLive: false, engine: 'livekit' });
  if (![200, 403].includes(s)) throw new Error(`live: ${s}`);
  return s === 200;
}
const DAY = 86400e3, names = r => r.body.list.map(x => x.username).join();

(async () => {
  await resetEmulators();
  // Signed up in this order; fake dates in the profile must not matter.
  const early = [];
  for (const n of ['anna', 'bob', 'cora']) early.push(await signUp(n));
  const owner = await signUp('owner', { uid: OWNER_UID });
  const [anna, bob, cora] = early;
  const dan = await signUp('dan', { profile: { createdAt: new Date(0) } }), eve = await signUp('eve', { followers: 50 }), fay = await signUp('fay', { followers: 49 }), adm = await signUp('adm');
  await signUp('oldcopy', { profile: { linkedToShadowNexusSocial: true, legendsVersion: null } });
  const noProfile = (await json(`${AUTH}/accounts:signUp?key=fake`, { returnSecureToken: true })).body.localId;
  await adminSet(`adminRoles/${adm.uid}`, { role: 'moderator' });
  let session = null;
  const call = (op, b = {}, u = owner, s = session) => json(`${W}/legends/admin/${op}`, { idToken: u.token, session: s, ...b });
  session = (await call('session')).body.session;
  const save = (values, confirm = 'SAVE') => call('liveaccess/save', { values: { enabled: true, followers: 50, early: 2, startAt: Date.now() - 1000, ...values }, confirm });

  section('1. off');
  let r = await call('liveaccess/get');
  ok(r.status === 200 && r.body.enabled === false && r.body.followers === 50 && r.body.early === 200, `off, 50 followers and 200 members to begin with (${JSON.stringify(r.body).slice(0, 120)})`);
  ok(names(r) === 'anna,bob,cora,dan,eve,fay,adm', `the members by when they signed up, without the owner, old copies and accounts without a profile (${names(r)})`);
  ok(!(await adminList('liveAccess')).length && !r.body.list.some(x => x.uid === noProfile) && await live(fay) && await live(dan), 'only shown, nothing written; everybody can go live');
  ok((await save({}, '')).body.error === 'confirmation_required' && (await save({ followers: 0 })).status === 400 && (await save({ followers: 1.5 })).status === 400 && (await save({ early: 1001 })).status === 400 && (await save({ startAt: 0 })).status === 400 && (await save({ enabled: 'yes' })).status === 400, 'bad settings are refused, and SAVE is typed');
  const ms = (await call('session', {}, adm, null)).body.session;
  ok((await call('liveaccess/get', {}, adm, ms)).status === 403 && (await call('liveaccess/save', {}, adm, ms)).status === 403 && (await call('liveaccess/person', {}, adm, ms)).status === 403, 'an admin without the settings permission can\'t');
  r = await call('liveaccess/person', { what: 'skip', uid: bob.uid });
  ok(r.status === 200 && names(r).startsWith('anna,cora,dan') && r.body.removed[0].username === 'bob' && await live(bob), 'a test account is taken off the list beforehand');

  section('2. on, from a later day');
  r = await save({ startAt: Date.now() + 7 * DAY });
  ok(r.status === 200 && names(r) === 'anna,cora' && (await adminGet('siteSettings/liveAccess')).earlyCount === 2, `the first two are written down (${names(r)})`);
  ok(await live(fay) && await live(bob), 'until that day everybody can go live');

  section('3. begun');
  r = await save({}); ok(r.status === 200, 'it begins');
  ok(!(await live(fay)) && !(await live(dan)) && !(await live(bob)), '49 followers, none, and the one taken off the list: refused by the rules');
  ok(await live(eve) && await live(anna) && await live(cora) && await live(owner) && await live(adm), '50 followers, the early members, the owner and an admin: go live');
  ok((await fsCall(dan, 'PATCH', `liveAccess/${dan.uid}`, { early: true })) === 403 && (await fsCall(dan, 'PATCH', 'siteSettings/liveAccess', { enabled: false })) === 403 && (await fsCall(dan, 'PATCH', `adminRoles/${dan.uid}`, { role: 'admin' })) === 403, 'nobody gives it to themselves');
  ok((await fsCall(anna, 'GET', `liveAccess/${anna.uid}`)) === 200 && (await fsCall(dan, 'GET', `liveAccess/${dan.uid}`)) === 404 && (await fsCall(dan, 'GET', `liveAccess/${anna.uid}`)) === 403, 'each reads only their own entry');
  await adminPatch(`users/${fay.uid}`, { followerCount: 50 }); ok(await live(fay), 'the 50th follower opens it');
  await adminPatch(`users/${fay.uid}`, { followerCount: 1 });
  await adminSet(`liveRooms/${dan.uid}`, { hostId: dan.uid, status: 'live', isLive: true, engine: 'livekit' });
  ok((await fsCall(dan, 'PATCH', `liveRooms/${dan.uid}`, { hostId: dan.uid, status: 'live', isLive: true, engine: 'livekit', viewers: 1 })) === 200, 'a live that is on isn\'t cut off');
  await adminSet(`liveRooms/${dan.uid}`, { hostId: dan.uid, status: 'ended', isLive: false, engine: 'livekit' });

  section('4. people');
  r = await call('liveaccess/person', { what: 'allow', username: '@Dan' });
  ok(r.status === 200 && r.body.allowed[0].username === 'dan' && await live(dan), 'always allowed: goes live without followers');
  r = await call('liveaccess/person', { what: 'unallow', uid: dan.uid }); ok(!r.body.allowed.length && !(await live(dan)), 'and not any more');
  ok((await call('liveaccess/person', { what: 'allow', username: 'nobody.here' })).status === 404 && (await call('liveaccess/person', { what: 'x', uid: dan.uid })).status === 400, 'an unknown name or action is refused');
  r = await call('liveaccess/person', { what: 'skip', uid: anna.uid });
  ok(names(r) === 'cora,dan' && !(await live(anna)) && await live(dan), `one taken off: the place goes to the next member (${names(r)})`);
  r = await call('liveaccess/person', { what: 'unskip', uid: anna.uid });
  ok(names(r) === 'cora,dan' && !r.body.removed.some(x => x.username === 'anna'), 'put back: only a free place is given, nobody loses theirs');

  section('5. places left for whoever joins next');
  r = await save({ early: 8 }); const had = r.body.list.length;
  ok(had === 6 && !names(r).includes('bob') && await live(anna), `everybody there is has a place (${names(r)})`);
  const news = []; for (const n of ['gil', 'hana', 'ivo', 'jade']) news.push(await signUp(n));
  ok(!(await live(news[0])), 'a newcomer before their check-in: not yet');
  await Promise.all(news.map(u => json(`${W}/legends/ping`, { idToken: u.token })));
  const got = []; for (const u of news) got.push(await live(u));
  ok(got.filter(Boolean).length === 2 && (await adminGet('siteSettings/liveAccess')).earlyCount === 8, `four check in at the same moment, two places: exactly two get one (${got})`);
  await json(`${W}/legends/ping`, { idToken: bob.token }); ok(!(await live(bob)), 'the one taken off gets none');
  r = await save({ early: 1 }); ok(names(r) === 'anna' && await live(anna) && !(await live(cora)), 'fewer places: the first ones to join stay');

  section('6. off again');
  r = await save({ enabled: false }); ok(r.status === 200 && await live(bob) && await live(cora), 'everybody can go live');
  ok((await adminList('adminAudit')).filter(x => x.action === 'settings_liveAccess').length === 5 && (await adminList('adminAudit')).some(x => x.action === 'live_access_allow'), 'every change is in the audit log');
  console.log(`\nLive access: ${passes} passed, ${fails} failed`); process.exit(fails ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(1); });

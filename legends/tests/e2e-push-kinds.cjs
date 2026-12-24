/**
 * e2e-push-kinds.cjs — every kind of notification, from what people really do in LEGENDS to what the phone says
 * and the page a tap opens. Against the emulators and the local Worker, in Chromium that really shows
 * notifications and is really tapped (push-browser.cjs):
 *
 *   1. a new Legend, flames, the Daily Flame, a comment, a mention, a TEST gift
 *   2. somebody I follow goes live: once, a few seconds after the start; nobody is called to a live that ended
 *      at once, nor when its host doesn't want to tell; who doesn't follow hears nothing
 *   3. an invitation on stage: from the phone to the stage; a tap doesn't take anyone off it; moderator
 *   4. a notice of the LEGENDS team to everyone, from the Admin Control Center
 * The clips and the Daily Flame milestones are in api-push.cjs, like everything somebody could try to fake.
 *
 *   node legends/tests/e2e-push-kinds.cjs   (emulators + static server + worker-dev running)
 */
const H = require('./harness.cjs');
const { suite, until, wait } = require('./push-browser.cjs');
const OWNER_UID = 'roEBXk6T5UYYo3P97Qy48Hg1LEC3'; // admin-api.js OWNER_UID

suite(async ({ ok, section, phone, person, write, notices, banner, toast, hash, turnOn, others, end }) => {
  const [ana, ben, cleo, owner] = await Promise.all([phone('Ana', 'anapush'), person('Ben Bold', 'benbold'), person('Cleo', 'cleocat'), H.newUser(others, { name: 'owner', viewport: { width: 1280, height: 860 } })]);
  await Promise.all([turnOn(ana), H.registerWithUid(owner.page, OWNER_UID, { name: 'Olive Owner', username: 'olive', email: 'olive@test.dev' })]);
  const p = ana.page;
  /** Runs one of LEGENDS' own functions in somebody's app. */
  const does = (x, file, fn, ...args) => x.page.evaluate(async ({ file, fn, args }) => (await import(`/legends/js/services/${file}.js`))[fn](...args), { file, fn, args });
  const post = (x, caption) => x.page.evaluate(async c => { const P = await import('/legends/js/services/posts.js'); return (await P.createPost({ mediaType: 'text', caption: c })).id; }, caption);
  const onPost = (x, file, fn, id, ...args) => x.page.evaluate(async ({ file, fn, id, args }) => { const P = await import('/legends/js/services/posts.js'); await (await import(`/legends/js/services/${file}.js`))[fn](await P.getPost(id), ...args); }, { file, fn, id, args });
  const away = () => ana.desk.bringToFront();
  /** Taps it, and tells whether LEGENDS came to the front on that page. */
  const opens = async (n, path) => { if (!n) return false; ana.centre.tap(n); return !!(await until(async () => await hash(p) === `#${path}` && await p.evaluate(() => document.visibilityState === 'visible'), 7000)); };
  const live = async x => (await H.adminGet(`liveRooms/${x.uid}`))?.status === 'live';
  const goLive = async (x, title) => {
    await H.go(x.page, '/go-live'); await x.page.fill('#liveTitle', title);
    await x.page.evaluate(() => { const sw = document.querySelector('[data-record-row] input'); if (sw?.checked) sw.click(); });
    await until(() => x.page.evaluate(() => document.querySelector('[data-start-live]').style.pointerEvents !== 'none'), 3000);
    await x.page.click('[data-start-live]');
    if (!await until(async () => await hash(x.page) === `#/live/${x.uid}` && live(x), 20000)) throw new Error(`${x.name} couldn't go live`);
  };
  /** As their own app does it from the live screen: inviteToSeat(host, to, room), modCall(op, host, room, args). */
  const inRoom = (x, what, arg) => x.page.evaluate(async ({ uid, what, arg }) => {
    const L = await import('/legends/js/services/live.js'), { db } = await import('/legends/js/core/firebase.js'), { doc, getDoc } = await import('/legends/js/core/fb.js');
    const d = await getDoc(doc(db, 'liveRooms', uid)), room = L.normalizeRoom(d.id, d.data());
    if (what === 'invite') await L.inviteToSeat(uid, arg, room); else await (await import('/legends/js/services/live-mod.js')).modCall(what, uid, room, arg);
  }, { uid: x.uid, what, arg });

  section('People and posts');
  const [mine, bens] = await Promise.all([post(ana, 'My first post'), post(ben, 'Bens post')]);
  await away();
  await does(ben, 'social', 'follow', ana.uid);
  let n = await ana.sees('Ben Bold', 'Became one of your Legends.');
  ok(await opens(n, `/legend/${ben.uid}`), 'a new Legend: "Ben Bold" / "Became one of your Legends." opens his Legend File');
  await away(); await onPost(ben, 'flames', 'toggleFlame', mine);
  n = await ana.sees('Ben Bold', 'Ignited a Flame of Shadows on your post.');
  ok(n, 'a flame');
  await onPost(cleo, 'flames', 'toggleFlame', mine);
  n = await ana.sees('Cleo', 'Ignited a Flame of Shadows on your post · 2 flames');
  ok(n && ana.centre.open().filter(x => /Flame/.test(x.body)).length === 1, 'a second one takes its place and counts them');
  ok(await opens(n, `/post/${mine}`), '… and opens the post');
  await away(); await onPost(ben, 'flames', 'bestowDailyFlame', mine);
  ok(await ana.sees('Ben Bold', 'Bestowed their Daily Flame of Shadows on your post ✦'), 'the Daily Flame');
  await onPost(ben, 'comments', 'addComment', mine, 'What a start!');
  n = await ana.sees('Ben Bold commented', 'What a start!');
  ok(await opens(n, `/post/${mine}`), 'a comment, with its text, opens the post');
  await away(); await onPost(ben, 'comments', 'addComment', bens, 'Look at this, @anapush');
  n = await ana.sees('Ben Bold mentioned you', 'Look at this, @anapush');
  ok(await opens(n, `/post/${bens}`), 'a mention opens the post it is under');
  await H.adminSet(`testEntitlements/${ben.uid}`, { unlimitedGiftCoins: true, username: 'benbold' });
  await away(); await does(ben, 'gifts', 'sendGift', await ben.page.evaluate(async () => { const G = await import('/legends/js/services/gifts.js'); return (await G.loadCatalog())[0].id; }), ana.uid, { type: 'profile', id: ana.uid }, { test: true });
  n = await ana.sees('Ben Bold', /^Sent you .+ · TEST gift \(no coins\)$/);
  ok(await opens(n, `/legend/${ben.uid}`), `a gift (${n?.body}) opens who sent it`);

  section('Somebody goes live');
  await does(ana, 'social', 'follow', ben.uid); await does(ana, 'social', 'follow', cleo.uid);
  await does(cleo, 'push', 'saveChoices', { tell: false });
  await away();
  let before = ana.centre.all.length, asked = 0;
  await ben.page.route('**/legends/push/live', r => (asked++ ? r.continue() : r.abort())); // no connection at that moment: his app tries again
  await Promise.all([goLive(ben, 'Late talk'), goLive(cleo, 'Quiet one')]);
  n = await ana.sees('Ben Bold is live', 'Late talk', 20000);
  ok(n && asked > 1, 'somebody I follow goes live: "Ben Bold is live" / "Late talk", also when his first try got lost');
  ok(await opens(n, `/live/${ben.uid}`), 'a tap opens the live');
  await p.waitForSelector('#liveChatInput');
  const inList = async who => (await notices(ana)).filter(x => x.type === 'live' && x.fromUid === who.uid);
  ok((await inList(ben)).length === 1 && await until(async () => (await inList(ben))[0].read, 4000), 'it is in the list under the bell too, and read');
  await wait(3500);
  ok(ana.centre.all.length === before + 1 && !(await inList(cleo)).length, 'once; and nothing about Cleo, who doesn\'t want to tell');
  ok(!(await H.adminList(`notifications/${owner.uid || OWNER_UID}/items`)).some(x => x.type === 'live'), 'who doesn\'t follow them hears nothing');
  await does(cleo, 'live', 'endRoom', cleo.uid); await H.go(cleo.page, '/home');
  await does(cleo, 'push', 'saveChoices', { tell: true });
  await until(async () => !(await live(cleo)), 5000); await H.go(cleo.page, '/live-feed');
  before = ana.centre.all.length;
  await goLive(cleo, 'A slip'); await does(cleo, 'live', 'endRoom', cleo.uid); await H.go(cleo.page, '/home');
  await wait(7000);
  ok(ana.centre.all.length === before && !(await inList(cleo)).length, 'a live that is ended at once calls nobody');

  section('Watching, invited, on the stage');
  await onPost(ben, 'comments', 'addComment', mine, 'While you watch'); await wait(1500);
  ok(!(await banner(p)) && ana.centre.all.length === before, 'watching a live: a comment elsewhere doesn\'t disturb');
  await write(cleo, ana, 'Are you watching Ben?');
  ok(await until(async () => (await banner(p))?.body === 'Are you watching Ben?', 6000), '… a message does show as a banner');
  await away();
  await inRoom(ben, 'invite', { uid: ana.uid, name: 'Ana' });
  n = await ana.sees('Ben Bold invites you on stage', 'Late talk');
  ok(await opens(n, `/live/${ben.uid}`), 'an invitation on stage shows, and a tap leads there');
  await p.click('[data-accept]', { timeout: 8000 });
  ok(await until(() => p.evaluate(() => document.querySelector('.room')?.dataset.myRole === 'guest'), 15000), 'from there it is one tap to the stage');
  await until(() => p.evaluate(() => !document.querySelector('.nban')), 8000);
  before = ana.centre.all.length;
  await write(cleo, ana, 'You look great'); await wait(1800);
  ok(!(await banner(p)) && ana.centre.all.length === before, 'on the stage nothing covers the screen');
  await away(); await write(cleo, ana, 'Call me later');
  n = await ana.sees(/^Cleo/, 'Call me later');
  if (n) ana.centre.tap(n);
  ok(n && await toast(p, 'Opening that would take you off the stage'), 'a tapped notification says that it would take her off the stage');
  await wait(500);
  ok(await hash(p) === `#/live/${ben.uid}` && Object.keys((await H.adminGet(`liveRooms/${ben.uid}`)).seats || {}).includes(ana.uid), '… and she stays on it');
  await p.bringToFront(); await p.click('[data-leave-stage]');
  await until(() => p.evaluate(() => document.querySelector('.room')?.dataset.myRole === 'viewer'), 10000);
  await H.go(p, '/search'); await away();
  await inRoom(ben, 'team/add', { uid: ana.uid, role: 'mod', perms: {}, saved: false });
  n = await ana.sees('Ben Bold', 'Made you a moderator of their live.');
  ok(await opens(n, `/live/${ben.uid}`), 'made a moderator: shows, and opens the live');
  await does(ben, 'live', 'endRoom', ben.uid);

  section('From the LEGENDS team');
  await H.go(p, '/search'); await away();
  const o = owner.page;
  await H.go(o, '/admin/notifications'); await o.waitForSelector('[data-admin-enter], [data-admin-section]', { timeout: 20000 });
  if (await o.$('[data-admin-enter]')) await o.click('[data-admin-enter]');
  await o.waitForSelector('[data-admin-section="notifications"]', { timeout: 20000 });
  await o.click('[data-tab="send"]'); await o.click('[data-action="notify-open"]');
  const field = name => o.locator(`.scrim.open .sheet-admin [name="${name}"]`);
  await field('audience').selectOption('all'); await field('title').fill('A big evening'); await field('body').fill('Join us tonight.'); await field('link').fill('#/live-feed'); await field('confirmAll').fill('SEND');
  await o.click('.scrim.open .sheet-admin [data-submit]');
  n = await ana.sees('A big evening', 'Join us tonight.', 15000);
  ok(n, 'a notice to everyone, sent from the Admin Control Center, shows on the phone');
  ok(await opens(n, '/live-feed'), 'and opens the page the team linked');

  await end();
});

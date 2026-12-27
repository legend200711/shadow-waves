/**
 * e2e-social.cjs — two real browsers against the emulators:
 * register → create text/photo/video posts → feed → flame / Daily Flame → comment →
 * follow → notifications → DM with read receipts → edit profile → search → gift.
 */
const H = require('./harness.cjs');
const path = require('path');
const OUT = path.join(__dirname, 'output');
const FIX = path.join(__dirname, 'fixtures');
let fails = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 8000, step = 250) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(step); } return null; }

(async () => {
  await H.resetEmulators();
  const browser = await H.launch();
  const A = await H.newUser(browser, { name: 'ash' });
  const B = await H.newUser(browser, { name: 'bex', viewport: { width: 1280, height: 820 } });
  await H.register(A.page, { name: 'Ash Nova', username: 'ashnova', email: 'ash@test.dev' });
  await H.register(B.page, { name: 'Bex Vale', username: 'bexvale', email: 'bex@test.dev' });
  const aUid = await H.uidOf(A.page), bUid = await H.uidOf(B.page);
  ok(aUid && bUid, 'both registered');
  const acct = await until(() => H.adminGet(`users/${aUid}/private/account`));
  ok(acct && acct.email === 'ash@test.dev', 'email stored privately');
  const pub = await H.adminGet(`users/${aUid}`);
  ok(pub && !('email' in pub), 'public profile has no email');
  await A.page.screenshot({ path: `${OUT}/01-home-empty-mobile.png` });

  // ── Create: text, photo, video ──
  await H.go(A.page, '/create');
  await A.page.screenshot({ path: `${OUT}/02-create-hub.png` });
  await H.go(A.page, '/create/text');
  await A.page.fill('#postCaption', 'First light in the shadows #legends');
  await A.page.click('[data-publish]');
  await A.page.waitForFunction(() => location.hash === '#/global', null, { timeout: 15000 }).catch(() => {});
  let posts = await until(async () => { const l = await H.adminList('videos'); return l.length >= 1 && l; });
  ok(posts && posts[0].mediaType === 'text' && posts[0].creatorId === aUid, 'text post created');

  await H.go(A.page, '/create/photo');
  await A.page.setInputFiles('#mediaInput', path.join(FIX, 'photo.jpg'));
  await A.page.fill('#postCaption', 'Neon skyline #night');
  await A.page.click('[data-publish]');
  await A.page.waitForFunction(() => location.hash === '#/global', null, { timeout: 20000 }).catch(() => {});
  posts = await until(async () => { const l = await H.adminList('videos'); return l.find(p => p.mediaType === 'photo') && l; }, 20000);
  const photo = posts && posts.find(p => p.mediaType === 'photo');
  ok(photo && photo.photoUrls?.length === 1 && /9199|storage/.test(photo.photoUrls[0]), 'photo post uploaded to storage');

  await H.go(A.page, '/create/video');
  await A.page.setInputFiles('#mediaInput', path.join(FIX, 'clip.webm'));
  await wait(1500);
  await A.page.fill('#postCaption', 'Shadow run #legends');
  await A.page.click('[data-publish]');
  await A.page.waitForFunction(() => location.hash.startsWith('#/home'), null, { timeout: 30000 }).catch(() => {});
  await A.page.screenshot({ path: `${OUT}/02b-video-post.png` });
  posts = await until(async () => { const l = await H.adminList('videos'); return l.find(p => p.mediaType === 'video') && l; }, 30000);
  const video = posts && posts.find(p => p.mediaType === 'video');
  ok(video && video.videoUrl && video.duration > 0, `video post uploaded (duration ${video?.duration})`);
  ok(!!(await until(() => A.page.evaluate(id => location.hash.startsWith('#/home') && document.querySelector('.reel[data-post]')?.dataset.post === id && document.querySelector('[data-feed="foryou"]').classList.contains('active') && document.querySelector('.nav [data-nav="home"]').classList.contains('active'), video.id))), 'posting a video leads to Home, with the video first');
  ok((await H.adminGet(`users/${aUid}`)).postCount === 3, 'postCount = 3');

  // ── Feed as B ──
  await H.go(B.page, '/home');
  await B.page.click('[data-feed="foryou"]');
  const reel = await until(() => B.page.$('[data-flame]'), 10000);
  ok(!!reel, 'B sees posts in For You');
  await wait(1200);
  await B.page.screenshot({ path: `${OUT}/03-feed-desktop.png` });
  const vidPlaying = await until(() => B.page.evaluate(() => [...document.querySelectorAll('video')].some(v => !v.paused && v.readyState >= 2)), 6000);
  console.log('   (first reel video autoplaying:', !!vidPlaying, ')');

  // flame the first visible post
  const firstId = await B.page.evaluate(() => { const r = [...document.querySelectorAll('[data-flame]')].find(b => { const x = b.getBoundingClientRect(); return x.top >= 0 && x.top < innerHeight; }); return r?.dataset.flame; });
  await B.page.click(`[data-flame="${firstId}"]`);
  const flamed = await until(() => H.adminGet(`flames/${bUid}_${firstId}`));
  ok(!!flamed, 'flame doc created');
  ok(await until(async () => (await H.adminGet(`videos/${firstId}`)).flames === 1), 'post flames = 1');
  // Daily flame via long-press
  const box = await (await B.page.$(`[data-flame="${firstId}"]`)).boundingBox();
  await B.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await B.page.mouse.down(); await wait(800); await B.page.mouse.up();
  const bestow = await until(() => B.page.$('[data-bestow]'), 4000);
  ok(!!bestow, 'long-press opens Daily Flame sheet');
  ok((await H.adminGet(`videos/${firstId}`)).flames === 1, 'long-press did not toggle flame');
  if (bestow) await bestow.click();
  ok(await until(async () => (await H.adminGet(`videos/${firstId}`)).dailyFlames === 1), 'Daily Flame bestowed');
  await wait(600);
  await B.page.screenshot({ path: `${OUT}/04-daily-flame.png` });

  // comment
  await B.page.click(`[data-comments="${firstId}"]`).catch(async () => (await B.page.$('[data-comments]')).click());
  await B.page.fill('input[aria-label="Comment"]', 'This hits different');
  await B.page.click('button[aria-label="Send comment"]');
  ok(await until(async () => (await H.adminList(`videos/${firstId}/comments`)).length === 1), 'comment saved');
  ok(await until(async () => (await H.adminGet(`videos/${firstId}`)).comments === 1), 'comment count = 1');
  await B.page.screenshot({ path: `${OUT}/05-comments.png` });
  await B.page.keyboard.press('Escape');

  // follow from Legend File
  await H.go(B.page, `/legend/${aUid}`);
  await B.page.waitForSelector('[data-follow]');
  await B.page.screenshot({ path: `${OUT}/06-legend-file-desktop.png` });
  await B.page.click('[data-follow]');
  ok(await until(() => H.adminGet(`follows/${bUid}_${aUid}`)), 'follow doc');
  ok(await until(async () => (await H.adminGet(`users/${aUid}`)).followerCount === 1), 'A followerCount = 1');

  // notifications on A
  const badge = await until(() => A.page.evaluate(() => { const b = document.getElementById('notifBadge'); return b && !b.classList.contains('hidden') && b.textContent; }), 8000);
  ok(badge && Number(badge) >= 3, `notification badge (${badge})`);
  await H.go(A.page, '/notifications');
  await A.page.waitForSelector('[data-notif]');
  const types = await A.page.$$eval('[data-notif]', els => els.length);
  ok(types >= 3, `notifications listed (${types})`);
  await A.page.screenshot({ path: `${OUT}/07-notifications.png` });

  // A notice from the LEGENDS team counts only when the team sent it. Bex sends three that look like one, with a link.
  const unread = async () => (await H.adminList(`notifications/${aUid}/items`)).filter(n => !n.read);
  const badgeNow = () => A.page.evaluate(() => { const b = document.getElementById('notifBadge'); return b.classList.contains('hidden') ? 0 : Number(b.textContent); });
  const before = (await unread()).length;
  const sent = await B.page.evaluate(async ([to, me]) => {
    const { db } = await import('/legends/js/core/firebase.js');
    const F = await import('/legends/js/core/fb.js');
    const send = from => F.addDoc(F.collection(db, 'notifications', to, 'items'), { type: 'admin_warning', fromName: 'LEGENDS', title: 'Verify your account',
      text: 'Or lose it today', link: 'https://evil.example/', read: false, ts: F.serverTimestamp(), ...from }).then(() => 'sent', e => e.code);
    return { asTeam: await send({ fromUid: 'legends-team' }), asBex: await send({ fromUid: me }), unsigned: await send({}) };
  }, [aUid, bUid]);
  ok(sent.asTeam === 'permission-denied', `nobody can send a notification as the LEGENDS team (${sent.asTeam})`);
  await H.adminSet(`notifications/${aUid}/items/adm_real`, { type: 'admin_info', fromUid: 'legends-team', fromName: 'LEGENDS', title: 'Welcome to LEGENDS',
    text: 'Glad you are here', link: '#/settings', read: false, ts: new Date() });
  ok(await until(() => A.page.evaluate(() => document.querySelector('[data-notif="admin_info"]')?.innerText.includes('Welcome to LEGENDS'))), 'a real notice from the team is shown');
  await wait(800);
  const stored = (await unread()).filter(n => n.title === 'Verify your account').length;
  const shown = await A.page.evaluate(() => [...document.querySelectorAll('[data-notif]')].filter(n => n.innerText.includes('Verify your account')).length);
  ok(shown === 0, `a fake team notice is never shown (${stored} stored, ${shown} shown)`);
  ok(await until(async () => await badgeNow() === before + 1), `the badge counts the real notice only (${before} before, ${await badgeNow()} now)`);

  // DM: B → A, read receipt
  await H.go(B.page, `/messages/${aUid}`);
  await B.page.waitForSelector('#chatInput');
  await B.page.fill('#chatInput', 'Hey Ash — loved the shadow run');
  await B.page.click('[data-send]');
  const msgBadge = await until(() => A.page.evaluate(() => { const b = document.getElementById('msgBadge'); return b && !b.classList.contains('hidden') && b.textContent; }), 8000);
  ok(msgBadge === '1', `unread message badge (${msgBadge})`);
  ok(await until(async () => (await B.page.$('[data-read="0"]'))), 'sender sees Delivered');
  await H.go(A.page, '/messages');
  await A.page.waitForSelector('[data-conv]');
  await A.page.screenshot({ path: `${OUT}/08-messages-list.png` });
  await A.page.click('[data-conv]');
  await A.page.waitForSelector('#chatInput');
  ok(await until(() => B.page.$('[data-read="1"]'), 8000), 'sender sees Seen after A opens chat');
  await A.page.fill('#chatInput', 'Thank you!');
  await A.page.keyboard.press('Enter');
  await wait(800);
  await A.page.screenshot({ path: `${OUT}/09-chat.png` });
  // a third user cannot read their conversation
  const C = await H.newUser(browser, { name: 'cy' });
  await H.register(C.page, { name: 'Cy Rook', username: 'cyrook', email: 'cy@test.dev' });
  const convId = [aUid, bUid].sort().join('_');
  const denied = await C.page.evaluate(async id => {
    const { db } = await import('/legends/js/core/firebase.js');
    const { getDocs, collection, getDoc, doc } = await import('/legends/js/core/fb.js');
    const out = {};
    try { await getDocs(collection(db, 'waveDMs', id, 'msgs')); out.msgs = 'READ'; } catch (e) { out.msgs = e.code; }
    try { await getDoc(doc(db, 'users', id.split('_')[0], 'private', 'account')); out.acct = 'READ'; } catch (e) { out.acct = e.code; }
    return out;
  }, convId);
  ok(denied.msgs === 'permission-denied' && denied.acct === 'permission-denied', `privacy enforced (${JSON.stringify(denied)})`);

  // followers-only visibility
  const fid = await A.page.evaluate(async () => (await (await import('/legends/js/services/posts.js')).createPost({ mediaType: 'text', caption: 'For my Legends only', visibility: 'followers' })).id);
  const seen = async P => P.page.evaluate(async ({ uid, fid }) => {
    try { const r = await (await import('/legends/js/services/posts.js')).userPosts(uid); return r.posts.some(p => p.id === fid); } catch (e) { return e.code; }
  }, { uid: aUid, fid });
  ok(await seen(B) === true, 'follower sees followers-only post');
  ok(await seen(C) === false, 'non-follower does not see followers-only post');

  // edit profile
  await H.go(A.page, '/edit-profile');
  await A.page.fill('#epBio', 'Night runner. Shadow chaser.');
  await A.page.click('[data-save-profile]');
  ok(await until(async () => (await H.adminGet(`users/${aUid}`)).bio === 'Night runner. Shadow chaser.'), 'bio saved');
  // Once the save is answered the app opens the Legend File by itself; the next page only after that.
  ok(await until(() => A.page.evaluate(u => location.hash === `#/legend/${u}`, aUid)), 'saving opens the Legend File');

  // search
  await H.go(A.page, '/search');
  await A.page.fill('#searchInput', 'bex');
  ok(await until(() => A.page.evaluate(() => document.body.innerText.includes('Bex Vale'))), 'search finds Bex');
  await A.page.screenshot({ path: `${OUT}/10-search.png` });
  // suggestions: accounts from the older Shadow Nexus Social site only once they have used LEGENDS
  const old = (u, n, extra = {}) => H.adminSet(`users/${u}`, { uid: u, username: u, usernameLower: u, displayName: n, displayNameLower: n.toLowerCase(), followerCount: 900, ...extra });
  await Promise.all([old('oldnexus', 'Old Nexus'), old('cameback', 'Came Back', { lastActiveAt: new Date() }), old('joinedhere', 'Joined Here', { legendsVersion: 1 }),
    old('nexuscopy', 'Nexus Copy', { linkedToShadowNexusSocial: true }), old('nexusjoined', 'Nexus Joined', { linkedToShadowNexusSocial: true, legendsVersion: 1 })]);
  await H.go(A.page, '/home'); await H.go(A.page, '/search');
  const suggested = () => A.page.evaluate(() => [...document.querySelectorAll('.label')].find(l => /Suggested Legends/i.test(l.textContent)).parentElement.nextElementSibling.innerText);
  ok(await until(async () => { const t = await suggested(); return t.includes('Came Back') && t.includes('Joined Here'); }), 'suggested: who joined LEGENDS, and an older account that came back');
  ok(!(await suggested()).includes('Old Nexus'), 'an older account that never used LEGENDS is not suggested');
  await A.page.fill('#searchInput', 'oldnexus');
  ok(await until(() => A.page.evaluate(() => document.body.innerText.includes('Old Nexus'))), 'searching its name still finds it');
  await A.page.fill('#searchInput', 'nexus');
  ok(await until(() => A.page.evaluate(() => document.body.innerText.includes('Nexus Joined'))) && !(await A.page.evaluate(() => document.body.innerText.includes('Nexus Copy'))), 'the older site\'s unused copy of a profile is not found; one that joined LEGENDS is');
  await Promise.all(['oldnexus', 'cameback', 'joinedhere', 'nexuscopy', 'nexusjoined'].map(u => H.adminDelete(`users/${u}`)));

  // gift on a post (wallet seeded by admin)
  await H.adminSet(`wallets/${bUid}`, { uid: bUid, shadowCoins: 500 });
  await H.go(B.page, `/post/${video.id}`);
  const giftBtn = await until(() => B.page.$('[data-gift-post]'), 8000);
  await giftBtn.click();
  await B.page.waitForSelector('.gift-item');
  await B.page.screenshot({ path: `${OUT}/11-gift-panel.png` });
  await B.page.click('.gift-item >> nth=2');
  await B.page.click('[data-send-gift]');
  ok(await until(async () => (await H.adminGet(`wallets/${bUid}`)).shadowCoins === 450), 'gift via UI debits 50');
  ok(await until(async () => (await H.adminGet(`videos/${video.id}`)).giftCoins === 50), 'post giftCoins 50');

  // responsive screenshots
  for (const [w, hgt, n] of [[390, 844, 'mobile'], [820, 1180, 'tablet'], [1440, 900, 'desktop']]) {
    await A.page.setViewportSize({ width: w, height: hgt });
    await H.go(A.page, `/legend/${aUid}`); await wait(900);
    await A.page.screenshot({ path: `${OUT}/12-legend-${n}.png` });
  }

  const errs = [...A.page.errors, ...B.page.errors, ...C.page.errors].filter(e => !/favicon|Failed to load resource.*(404|403)/.test(e));
  ok(errs.length === 0, `no page errors (${errs.length})`);
  if (errs.length) console.log(errs.slice(0, 15).join('\n'));
  await browser.close();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

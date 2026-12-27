/**
 * e2e-global-feed.cjs — the Global Feed: words and pictures made with Create, what shows there and what
 * shows on Home, flames, comments, fold, menu, followers-only posts, blocks, paging, phone sizes.
 */
const H = require('./harness.cjs');
const path = require('path'), fs = require('fs');
const OUT = path.join(__dirname, 'output'), PHOTO = path.join(__dirname, 'fixtures', 'photo.jpg');
let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); c ? passes++ : fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 10000) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(200); } return null; }

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  await H.resetEmulators();
  const browser = await H.launch(), size = { width: 390, height: 844 };
  const A = await H.newUser(browser, { name: 'ash', viewport: size }), B = await H.newUser(browser, { name: 'bex', viewport: size });
  await H.register(A.page, { name: 'Ash Nova', username: 'ashnova', email: 'ash@test.dev' });
  await H.register(B.page, { name: 'Bex Vale', username: 'bexvale', email: 'bex@test.dev' });
  const a = A.page, b = B.page, aUid = await H.uidOf(a), bUid = await H.uidOf(b);
  const posts = () => H.adminList('videos'), find = text => until(async () => (await posts()).find(p => p.caption === text));
  const seed = (id, extra, ago) => H.adminSet(`videos/${id}`, { creatorId: 'cy', creatorName: 'Cy', creatorUsername: 'cylive', status: 'published', visibility: 'public', views: 3, caption: id, createdAt: new Date(Date.now() - ago * 60000), ...extra });
  const cards = p => p.$$eval('[data-card]', els => els.map(e => e.dataset.card));
  const onHome = async (p, tab) => { await H.go(p, '/search'); await H.go(p, `/home?feed=${tab}`); await p.waitForSelector('.reel'); await wait(1500); return p.$$eval('.reel[data-post]', els => els.map(e => e.dataset.post)); };

  await seed('vid1', { mediaType: 'video', videoUrl: '/legends/tests/fixtures/clip.webm' }, 5);
  await seed('vid2', { mediaType: 'video', videoUrl: '/legends/tests/fixtures/clip.webm' }, 6);

  // Posting
  await a.click('.nav [data-nav="global"]'); await a.waitForSelector('.gf');
  ok(await a.evaluate(() => location.hash === '#/global' && document.querySelector('.nav [data-nav="global"]').classList.contains('active')), 'Global is in the menu, and lit when open');
  ok(!!(await until(() => a.evaluate(() => /Nothing here yet/.test(document.querySelector('.gf').textContent)))), 'with only videos in LEGENDS, it is empty and says so');
  ok(!(await a.$('.gf textarea, .gf input')), 'it is for reading: no box to write in');
  await H.go(a, '/create/text'); await a.fill('#postCaption', 'Hello everyone #first @bexvale <b>hi</b>'); await a.click('[data-publish]');
  const words = await find('Hello everyone #first @bexvale <b>hi</b>');
  ok(words?.mediaType === 'text' && words.visibility === 'public' && words.creatorId === aUid, 'words are posted for everyone');
  ok(!!(await until(async () => await a.evaluate(() => location.hash === '#/global' && document.querySelector('.nav [data-nav="global"]').classList.contains('active')) && (await cards(a))[0] === words.id)), 'posting words leads to the Global Feed, with the post at the top');
  ok(await a.evaluate(() => !document.querySelector('.pc-words b')), 'typed HTML stays text');
  ok(!!(await until(async () => (await H.adminList(`notifications/${bUid}/items`)).some(n => n.type === 'mention' && n.postId === words.id))), 'a person named with @ is told');
  await H.go(a, '/create/photo'); await a.setInputFiles('#mediaInput', [PHOTO, PHOTO]); await a.waitForFunction(() => document.querySelectorAll('.thumbs img').length === 2);
  await a.fill('#postCaption', 'Two pictures'); await a.click('[data-publish]');
  const pics = await until(async () => (await posts()).find(p => p.caption === 'Two pictures'), 20000);
  ok(pics?.mediaType === 'photo' && pics.photoUrls.length === 2 && !!pics.thumbnailUrl, 'pictures are posted, with a small preview');
  ok(!!(await until(async () => await a.evaluate(() => location.hash) === '#/global' && JSON.stringify(await cards(a)) === JSON.stringify([pics.id, words.id]))), 'posting pictures leads there too');

  // Somebody else reads it
  await H.go(b, '/global');
  ok(JSON.stringify(await until(async () => { const c = await cards(b); return c.length === 2 && c; })) === JSON.stringify([pics.id, words.id]), 'another person sees both, newest first, and no videos');
  ok(!!(await until(() => b.evaluate(() => { const i = document.querySelector('.pc-strip img'); return i.complete && i.naturalWidth > 0; }))), 'the picture loads');
  await b.screenshot({ path: `${OUT}/global-feed.png` });
  for (const tab of ['foryou', 'trending']) { const ids = await onHome(b, tab); ok(ids.length === 2 && !ids.includes(pics.id) && !ids.includes(words.id), `Home (${tab}) shows none of it`); }
  await H.go(b, '/global'); await b.waitForSelector(`[data-flame="${words.id}"]`);
  await b.click(`[data-flame="${words.id}"]`);
  ok(!!(await until(async () => (await H.adminGet(`videos/${words.id}`)).flames === 1)), 'a flame counts');
  await b.click(`[data-comments="${words.id}"]`); await b.fill('input[aria-label="Comment"]', 'Welcome!'); await b.click('button[aria-label="Send comment"]');
  ok(!!(await until(async () => (await H.adminGet(`videos/${words.id}`)).comments === 1 && (await b.textContent(`[data-comments="${words.id}"]`)).trim() === '1')), 'a comment counts');
  await b.keyboard.press('Escape'); await wait(500);
  await b.click(`[data-card="${words.id}"] [data-more]`); await b.waitForSelector('.action-item');
  const menu = await b.$$eval('.action-item', els => els.map(e => e.textContent).join('|'));
  ok(/Report post/.test(menu) && /Block Ash Nova/.test(menu), 'report and block are in the menu');
  await b.keyboard.press('Escape'); await wait(400);

  // Its own page, and the Legend File
  await H.go(b, `/post/${words.id}`);
  ok(!!(await b.waitForSelector(`.gf [data-card="${words.id}"]`).catch(() => null)), 'a link to the post opens it as a card');
  await H.go(b, `/post/vid1`); ok(!!(await b.waitForSelector('.reel[data-post="vid1"]').catch(() => null)), 'a video still opens full screen');
  await H.go(b, `/legend/${aUid}?tab=notes`); ok(!!(await b.waitForSelector(`.tile[data-post="${words.id}"]`).catch(() => null)), 'the words are on the Legend File too');

  // What is made with Create: words and pictures go there too, never to Home; a picture post from before as well
  await H.go(a, '/create/text'); await a.fill('#postCaption', 'A Shadow Note'); await a.click('[data-publish]');
  ok((await find('A Shadow Note'))?.mediaType === 'text', 'a Shadow Note is made with Create');
  await H.go(a, '/create/photo'); await a.setInputFiles('#mediaInput', [PHOTO]); await a.fill('#postCaption', 'A Home picture'); await a.click('[data-publish]');
  const homePic = await until(async () => (await posts()).find(p => p.caption === 'A Home picture'), 20000);
  ok(homePic?.photoUrls.length === 1 && !!homePic.thumbnailUrl, 'a picture is posted with Create');
  await seed('oldpic', { mediaType: 'photo', photoUrls: ['/icon-512.png'] }, 7);
  for (const tab of ['foryou', 'trending']) { const ids = await onHome(b, tab); ok(ids.length > 0 && ids.every(i => /^vid[12]$/.test(i)), `Home (${tab}) is videos only (${ids})`); }
  await H.adminSet(`videos/vidA`, { creatorId: aUid, creatorName: 'Ash Nova', status: 'published', visibility: 'public', mediaType: 'video', videoUrl: '/legends/tests/fixtures/clip.webm', caption: 'vidA', createdAt: new Date() });
  await H.go(b, `/legend/${aUid}`); await b.click('[data-follow]'); await until(() => H.adminGet(`follows/${bUid}_${aUid}`));
  ok(JSON.stringify(await onHome(b, 'legends')) === '["vidA"]', 'Home (Legends) is videos only too');
  await H.go(b, '/global'); ok(!!(await until(async () => { const c = await cards(b); return c.includes(homePic.id) && c.includes('oldpic'); })), 'the pictures are in the Global Feed, also one from before it existed');

  // Followers only
  await H.go(a, '/create/text'); await a.click('.seg >> text=Legends only');
  await a.fill('#postCaption', 'Only my Legends'); await a.click('[data-publish]');
  const priv = await find('Only my Legends');
  ok(priv?.visibility === 'followers', '"Legends only" is kept');
  ok(!!(await until(() => a.evaluate(id => location.hash === `#/post/${id}` && !!document.querySelector(`[data-card="${id}"]`), priv.id))), '… and leads to the post itself, as it is not in the Global Feed');
  await H.go(b, '/search'); await H.go(b, '/global'); await until(async () => (await cards(b)).length >= 3);
  ok(!(await cards(b)).includes(priv.id), '… and others don\'t see it in the feed');

  // Long posts, many videos in between, paging
  const long = 'A long story. '.repeat(90).trim();
  await seed('longone', { mediaType: 'text', caption: long }, 1);
  for (let i = 0; i < 45; i++) await seed(`v${i}`, { mediaType: 'video', videoUrl: '/legends/tests/fixtures/clip.webm' }, 10 + i);
  for (let i = 0; i < 24; i++) await seed(`g${i}`, { mediaType: 'text', caption: `Older words ${i}` }, 100 + i);
  await b.click('[data-gf-refresh]'); await b.waitForSelector('[data-card="longone"]');
  ok(await b.evaluate(() => { const c = document.querySelector('[data-card="longone"]'), w = c.querySelector('.pc-words'), before = w.clientHeight; c.querySelector('.pc-text .link-btn').click(); return before < 220 && w.clientHeight > before * 1.5; }), 'a long post is folded, and opens with Read more');
  const all = await until(async () => { await b.evaluate(() => scrollTo(0, 1e6)); await b.mouse.wheel(0, 9000); const c = await cards(b); return c.includes('g23') && c; }, 20000);
  ok(all && new Set(all).size === all.length && Array.from({ length: 24 }, (_, i) => `g${i}`).every(g => all.includes(g)), `scrolling loads the rest past 45 videos, none twice (${all?.length})`);
  ok(!!(await until(() => b.evaluate(() => /all caught up/.test(document.querySelector('.gf').textContent)))), 'and says when that was all');

  // Delete, block
  await H.go(a, '/search'); await H.go(a, '/global'); await a.waitForSelector(`[data-card="${pics.id}"]`);
  await a.click(`[data-card="${pics.id}"] [data-more]`); await a.click('.action-item >> text=/^Delete/'); await a.click('[data-confirm]');
  ok(!!(await until(async () => !(await H.adminGet(`videos/${pics.id}`)) && !(await cards(a)).includes(pics.id))), 'my own post can be deleted');
  await H.adminSet(`waveBlocks/${bUid}_${aUid}`, { blockerId: bUid, blockedId: aUid, blockerUid: bUid, blockedUid: aUid, createdAt: new Date() });
  await b.reload(); await H.go(b, '/search'); await H.go(b, '/global'); await b.waitForSelector('[data-card="longone"]');
  ok(!(await cards(b)).includes(words.id), 'posts of someone I blocked are not shown');

  // Phones and a computer: nothing sticks out, the menu's words fit
  for (const [w, h] of [[320, 568], [360, 740], [430, 932], [1280, 820]]) {
    await a.setViewportSize({ width: w, height: h }); await wait(400);
    const bad = await a.evaluate(() => {
      const out = []; if (document.documentElement.scrollWidth > innerWidth) out.push('page wider than the screen');
      for (const s of document.querySelectorAll('.nav-btn span')) { const r = s.getBoundingClientRect(), p = s.parentElement.getBoundingClientRect(); if (r.left < p.left - 1 || r.right > p.right + 1) out.push(s.textContent); }
      for (const e of document.querySelectorAll('.post-card')) if (e.getBoundingClientRect().right > innerWidth) out.push(e.className);
      return out;
    });
    ok(!bad.length, `${w} px wide: everything fits${bad.length ? `: ${bad}` : ''}`);
    if (w < 400 || w > 1000) await a.screenshot({ path: `${OUT}/global-feed-${w}.png` });
  }
  const strange = [A, B].flatMap(x => x.page.errors.filter(e => !/net::ERR|favicon|404|Failed to load resource|WebSocket/.test(e)));
  ok(!strange.length, `no errors on the pages${strange.length ? `: ${JSON.stringify(strange).slice(0, 500)}` : ''}`);
  await browser.close();
  console.log(`\nGlobal Feed: ${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(1); });

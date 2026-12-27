/**
 * e2e-video-recorder.cjs — recording a video for a post (ui/video-recorder.js, media/recording.js), with a
 * camera that plays a figure (stage-check.cjs) and the emulators:
 *   the two choices · countdown and cancelling it · recording, stopping, watching, again, use, post ·
 *   the posted file's length, sound and picture · back button, X and Escape · front/back camera ·
 *   too short · the 60 second limit · the app in the background · a refused, missing or lost camera ·
 *   MP4 · a browser that can't record · screens
 */
const H = require('./harness.cjs');
const { feed, launchWith } = require('./stage-check.cjs');
const OUT = `${__dirname}/output`;
const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 10000, step = 100) => { const end = Date.now() + ms; for (;;) { const v = await Promise.resolve(fn()).catch(() => null); if (v) return v; if (Date.now() > end) return null; await wait(step); } };
let passes = 0, fails = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); c ? passes++ : fails++; return !!c; };
const section = t => console.log(`\n── ${t}`);

/** Counts the cameras that are on, and lets a test move the clock, refuse the camera or hide the page. */
const spy = () => {
  const md = navigator.mediaDevices, g = md.getUserMedia.bind(md), now = performance.now.bind(performance);
  window.__t = { cams: [], asked: [], skew: 0, refuse: '', hidden: false };
  md.getUserMedia = async c => { __t.asked.push(c.video?.facingMode); if (__t.refuse) throw new DOMException('no', __t.refuse); const s = await g(c); __t.cams.push(s); return s; };
  performance.now = () => now() + __t.skew;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (__t.hidden ? 'hidden' : 'visible') });
};

(async () => {
  await H.resetEmulators();
  const browser = await launchWith(feed('cohost-phone-cam', 360, 640));
  const A = await H.newUser(browser, { name: 'A' }); await A.ctx.addInitScript(spy);
  const p = A.page; p.setDefaultTimeout(10000);
  await H.register(p, { name: 'Ana Record', username: 'anarecord', email: 'anarecord@test.dev' });
  const uid = await H.uidOf(p);
  const state = s => until(() => p.evaluate(s => (document.querySelector('.vr')?.dataset.state || 'closed') === s, s));
  const cams = () => p.evaluate(() => __t.cams.filter(s => s.getTracks().some(t => t.readyState === 'live')).length);
  const open = async () => { await p.click('[data-record-video]'); return state('ready'); };
  const film = async (ms = 1800) => { await p.click('[data-shoot]'); await state('recording'); await wait(ms); };
  const hide = on => p.evaluate(on => { __t.hidden = on; document.dispatchEvent(new Event('visibilitychange')); }, on);
  const posts = () => H.adminList('videos');

  section('Two choices');
  await H.go(p, '/create'); await p.click('[data-create="/create/video"]');
  await p.waitForSelector('.pick-media').catch(() => {});
  ok(await p.isVisible('[data-record-video]') && await p.isVisible('.pick-media .dropzone:not(.record-choice)'), 'Video offers Record a video and Upload a video');
  await p.screenshot({ path: `${OUT}/recorder-choices.png` });
  await H.go(p, '/create/photo'); await p.waitForSelector('.pick-media'); ok(!await p.$('[data-record-video]'), 'photos: no recorder');
  await H.go(p, '/create'); await H.go(p, '/create/video');

  section('Recording and posting');
  ok(await open() && await cams() === 1, 'the camera opens at once');
  const first = await p.textContent('.vr-idea span'); await p.click('[data-next-idea]');
  ok(first.length > 10 && await p.textContent('.vr-idea span') !== first, `an idea to talk about, and another one ("${first}")`);
  await p.click('[data-shoot]');
  ok(await p.evaluate(() => document.querySelector('.vr .countdown')?.textContent) === '3', '3-2-1 before it starts');
  await p.click('[data-shoot]'); ok(await state('ready'), 'a tap during the countdown stops it');
  await wait(3300); ok(await state('ready'), 'and nothing starts by itself later');
  await film(1200); await p.screenshot({ path: `${OUT}/recorder-filming.png` });
  ok(/^0:0[1-3] \/ 1:00$/.test(await p.textContent('[data-rec-time]')) && await p.isHidden('[data-next-idea]'), `the time runs (${await p.textContent('[data-rec-time]')})`);
  await wait(1500); await p.click('[data-shoot]');
  ok(await state('review') && await cams() === 0, 'stopped: the video plays, and the camera is off');
  ok(await until(() => p.evaluate(() => { const v = document.querySelector('.vr-watch'); return !v.paused && v.videoWidth > 0 && v.currentTime > 0.2 && !v.muted; })), 'it plays with sound');
  await p.screenshot({ path: `${OUT}/recorder-review.png` });
  await p.click('[data-again]'); ok(await state('ready') && await cams() === 1, 'Record again: back to the camera');
  await film(2600); await p.click('[data-shoot]'); await state('review');
  await p.click('[data-use]');
  ok(await state('closed') && await cams() === 0 && await p.evaluate(() => location.hash) === '#/create/video', 'Use this: back on the post, camera off');
  ok(await p.isVisible('.preview-media') && /Your recording/.test(await p.textContent('.page')) && await p.isHidden('[data-record-video]'), 'the video is in the post');
  await p.fill('#postCaption', 'Good morning #positive'); await p.click('[data-publish]');
  ok(await until(() => p.evaluate(() => location.hash.startsWith('#/home')), 30000), 'posted: on to Home');
  const post = await until(async () => (await posts()).find(x => x.caption?.includes('#positive')), 15000);
  if (!post?.thumbnailUrl) console.log('   ', JSON.stringify(post));
  ok(post?.mediaType === 'video' && post.creatorId === uid && post.duration >= 2 && post.duration <= 4 && !!post.thumbnailUrl, `the post has its length and cover (${post?.duration} s)`);
  ok(await until(() => p.evaluate(id => document.querySelector('.reel[data-post]')?.dataset.post === id, post.id || post._id), 8000), 'and it is first in For You');
  const file = u => p.evaluate(async u => {
    const b = await (await fetch(u)).blob(), v = document.createElement('video'); v.muted = true; v.src = URL.createObjectURL(b);
    await new Promise((r, j) => { v.onloadedmetadata = r; v.onerror = () => j(new Error('unplayable')); });
    const d = v.duration; v.currentTime = 1; await new Promise(r => { v.onseeked = r; });
    const a = await new AudioContext().decodeAudioData(await b.arrayBuffer()).then(x => x.duration, () => 0);
    return { type: b.type, d, at: v.currentTime, w: v.videoWidth, a };
  }, u);
  const f = await file(post.videoUrl);
  ok(f.d > 2 && f.d < 4.5 && f.at === 1 && f.w > 0 && f.a > 1.5, `the file has its length, can be skipped through, and has sound (${JSON.stringify(f)})`);

  section('Leaving');
  await H.go(p, '/create'); await H.go(p, '/create/video'); await p.fill('#postCaption', 'Kept words');
  await open(); await p.goBack();
  ok(await state('closed') && await cams() === 0 && await p.inputValue('#postCaption') === 'Kept words', 'the phone\'s back button closes the camera, and the post is still there');
  await p.goBack(); ok(await until(() => p.evaluate(() => location.hash === '#/create')), 'back once more leaves the post, as before');
  await H.go(p, '/create/video'); await open(); await film(); await p.goBack();
  ok(await until(() => p.isVisible('.sheet-confirm')) && await p.evaluate(() => !!document.querySelector('.vr')), 'back while filming asks first');
  await p.locator('.sheet-confirm .btn-ghost').click(); await until(async () => !await p.$('.sheet-confirm')); await p.click('[data-shoot]');
  ok(await state('review'), 'Cancel: nothing is lost');
  await p.click('[data-rec-close]'); await p.click('.sheet-confirm [data-confirm]'); ok(await state('closed'), 'the X asks too, and Delete closes it');
  await open(); await p.keyboard.press('Escape'); ok(await state('closed') && await cams() === 0, 'Escape closes the camera');
  await open(); await p.evaluate(() => { location.hash = '#/global'; }); ok(await state('closed') && await cams() === 0, 'another page: the camera goes off');

  section('While filming');
  await H.go(p, '/create/video'); await open(); await p.click('[data-flip]'); await state('ready');
  ok(await p.evaluate(() => __t.asked.at(-1)) === 'environment' && await cams() === 1 && await p.evaluate(() => !document.querySelector('.vr-live').classList.contains('mirror')), 'the other camera: one camera on, not mirrored');
  await film(0); await p.click('[data-shoot]'); ok(await until(() => p.evaluate(() => /too short/.test(document.body.textContent))) && await state('ready'), 'under a second: told, and back to the camera');
  // Stopped before the first frame: the recorder hands over nothing at all.
  const kinds = () => p.evaluate(() => __t.kinds);
  await p.evaluate(() => { const R = MediaRecorder; __t.kinds = []; __t.R = R; __t.empty = true; window.MediaRecorder = class extends R { constructor(s, o) { super(s, o); __t.kinds.push(o.mimeType); } set ondataavailable(f) { super.ondataavailable = e => { if (!__t.empty) f(e); }; } }; });
  await until(() => p.evaluate(() => !document.querySelector('.toast')), 12000);
  await film(0); await p.click('[data-shoot]');
  ok(await until(() => p.evaluate(() => /too short/.test(document.querySelector('.toasts')?.textContent))) && await state('ready'), 'stopped before the first frame: also "too short"');
  await p.evaluate(() => { __t.empty = false; }); await film(1300); await p.click('[data-shoot]');
  const k = await kinds(); ok(await state('review') && k.length === 2 && k[0] === k[1], `and the next video is recorded the same way (${k})`);
  await p.evaluate(() => { window.MediaRecorder = __t.R; }); await p.click('[data-again]'); await state('ready');
  await film(1500); await p.evaluate(() => { __t.skew += 60000; });
  ok(await state('review') && await p.textContent('[data-rec-time]') === '1:00', 'after 60 seconds it stops by itself and keeps the video');
  await p.click('[data-again]'); await state('ready'); await film(1500); await hide(true);
  ok(await state('review') && await cams() === 0, 'another app opens: filming ends, the video is kept'); await hide(false);
  await p.click('[data-again]'); await state('ready'); await hide(true);
  ok(await state('asleep') && await cams() === 0, 'in the background the camera is off'); await hide(false); ok(await state('ready'), 'and on again when back');
  await film(1500); await p.evaluate(() => __t.cams.at(-1).getTracks().forEach(t => { t.stop(); t.dispatchEvent(new Event('ended')); }));
  ok(await state('review'), 'the camera is taken away: what was filmed is kept');
  await p.click('[data-rec-close]'); await p.click('.sheet-confirm [data-confirm]'); await state('closed');

  section('No camera');
  await p.evaluate(() => { __t.refuse = 'NotAllowedError'; }); await p.click('[data-record-video]');
  ok(await state('error') && /Allow them/.test(await p.textContent('.vr-note')), 'refused: how to allow it'); await p.screenshot({ path: `${OUT}/recorder-refused.png` });
  await p.evaluate(() => { __t.refuse = ''; }); await p.click('[data-retry]'); ok(await state('ready'), 'Try again works once it is allowed');
  await p.keyboard.press('Escape'); await state('closed'); await p.evaluate(() => { __t.refuse = 'NotReadableError'; }); await p.click('[data-record-video]'); await state('error');
  const [chooser] = await Promise.all([p.waitForEvent('filechooser'), p.click('[data-upload-instead]')]);
  ok(!!chooser && await state('closed'), 'or upload a video instead'); await p.evaluate(() => { __t.refuse = ''; });

  section('MP4');
  await p.evaluate(() => { const s = MediaRecorder.isTypeSupported; window.__was = s; MediaRecorder.isTypeSupported = t => !/webm/.test(t) && s.call(MediaRecorder, t); });
  await open(); await film(2200); await p.click('[data-shoot]'); await state('review'); await p.click('[data-use]'); await p.fill('#postCaption', 'As mp4 #mp4'); await p.click('[data-publish]');
  const mp4 = await until(async () => (await posts()).find(x => x.caption?.includes('#mp4')), 30000), m = mp4 && await file(mp4.videoUrl);
  ok(m?.type === 'video/mp4' && mp4.duration >= 2 && m.d > 1.5 && m.w > 0 && m.a > 1, `where the browser records MP4, that is posted (${JSON.stringify(m)})`);
  await p.evaluate(() => { MediaRecorder.isTypeSupported = window.__was; });

  section('Screens');
  await until(() => p.evaluate(() => location.hash.startsWith('#/home')));
  for (const [w, h] of [[320, 568], [390, 844], [844, 390], [1366, 768]]) {
    await p.setViewportSize({ width: w, height: h }); await H.go(p, '/create/video'); await open();
    const look = () => p.evaluate(() => {
      const seen = [...document.querySelectorAll('.vr button, .vr-idea, .vr-time')].filter(e => e.offsetParent !== null && !e.closest('.hidden')).map(e => ({ n: e.dataset.shoot ? 'shoot' : e.className || e.textContent, e, r: e.getBoundingClientRect() })), bad = [];
      for (const a of seen) { if (a.r.left < 0 || a.r.top < 0 || a.r.right > innerWidth + 1 || a.r.bottom > innerHeight + 1) bad.push(`${a.n} off screen`);
        for (const b of seen) if (a !== b && !a.e.contains(b.e) && !b.e.contains(a.e) && a.r.left < b.r.right - 1 && b.r.left < a.r.right - 1 && a.r.top < b.r.bottom - 1 && b.r.top < a.r.bottom - 1) bad.push(`${a.n} over ${b.n}`); }
      return bad;
    });
    const bad = await look(); await film(1300); await p.click('[data-shoot]'); await state('review'); bad.push(...await look());
    const v = await p.evaluate(() => document.querySelector('.vr-watch').getBoundingClientRect().bottom <= document.querySelector('.vr-bar').getBoundingClientRect().top + 1);
    ok(!bad.length && v, `${w}×${h}: every button in view and free, the video above them ${bad.join('; ')}`);
    if (w === 844) await p.screenshot({ path: `${OUT}/recorder-lying.png` });
    await p.click('[data-rec-close]'); await p.click('.sheet-confirm [data-confirm]'); await state('closed'); await H.go(p, '/home');
  }

  section('A browser that can\'t record');
  const p2 = await A.ctx.newPage(); await p2.addInitScript(() => { delete window.MediaRecorder; });
  await p2.goto(p.url().split('#')[0] + '#/create/video'); await p2.waitForSelector('.pick-media .dropzone', { timeout: 20000 });
  ok(!await p2.$('[data-record-video]') && await p2.isVisible('.pick-media .dropzone'), 'only the upload is offered');

  const strange = p.errors?.filter(e => !/net::ERR|favicon|404|Failed to load resource|WebSocket|Could not reach Cloud Firestore|transport errored/i.test(e)) || [];
  ok(!strange.length, `no errors on screen ${JSON.stringify(strange).slice(0, 500)}`);
  await browser.close();
  console.log(`\nVideo recorder: ${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(1); });

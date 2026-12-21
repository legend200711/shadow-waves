/**
 * e2e-studio-post.cjs — a Virtual Studio recording posted to the Legends feed, against the
 * emulators + local Worker. The camera is a generated green-screen scene.
 *
 *   • the video composer has "Record with Virtual Studio", which opens the studio in Record mode
 *   • the studio records with the effect; the file is seekable with a real duration (WebM rebuilt)
 *   • "Post to feed" hands the file to the composer on this device; it is previewed there
 *   • posting it uploads through the usual path: the post has the video, duration and a cover
 *   • the hand-off is taken once: reopening the composer link shows a message, not an old video
 *
 *   node legends/tests/e2e-studio-post.cjs   (emulators + static server + worker-dev running;
 *   playwright on NODE_PATH; ffmpeg)
 */
const H = require('./harness.cjs');
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');
const OUT = path.join(__dirname, 'output');
fs.mkdirSync(OUT, { recursive: true });
let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); c ? passes++ : fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 10000, step = 300) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(step); } return null; }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'legends-sp-'));
const FIXTURE = path.join(tmp, 'green.y4m');
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x00b140:s=640x360:r=30:d=2', '-vf', [
  'drawbox=x=240:y=150:w=160:h=210:color=0xf0f0f0:t=fill', 'drawbox=x=280:y=60:w=80:h=90:color=0xc08060:t=fill', 'noise=alls=5:allf=t',
].join(','), '-pix_fmt', 'yuv420p', FIXTURE]);
const LOOK = JSON.stringify({
  settings: { enabled: true, mode: 'green', keyColor: '#00b140', intensity: 0.5, softness: 0.3, smoothing: 0.35, separation: 0.1, spill: 0.6, blur: 0.6, bgColor: '#ff0000', layout: 'full', pipCorner: 'br', pipSize: 0.38, matte: false },
  background: 'color', quality: '720p', deviceId: '',
});

/** Duration and seekability of a video URL, as a browser sees it. */
const inspect = (page, url) => page.evaluate(url => new Promise(res => {
  const v = document.createElement('video'); v.muted = true; v.preload = 'auto'; v.src = url;
  v.onloadedmetadata = () => {
    const d = v.duration, s = v.seekable.length ? v.seekable.end(0) : 0;
    v.currentTime = Number.isFinite(d) ? d / 2 : 1;
    v.onseeked = () => res({ duration: d, seekable: s, at: v.currentTime });
  };
  v.onerror = () => res({ error: v.error?.code });
  setTimeout(() => res({ timeout: true, duration: v.duration }), 10000);
}), url);

(async () => {
  await H.resetEmulators();
  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${FIXTURE}`, '--autoplay-policy=no-user-gesture-required'] });
  const me = await H.newUser(browser, { name: 'creator', viewport: { width: 400, height: 800 } });
  const page = me.page;
  page.on('pageerror', e => console.log('  [pageerror]', e.message));
  await H.register(page, { name: 'Stu Dio', username: 'studio', email: 'stu@test.dev' });
  const uid = await H.uidOf(page);
  ok(!!uid, 'creator registered');
  await page.evaluate(l => localStorage.setItem('legends.studio.v1', l), LOOK);

  /* ── composer → studio ── */
  await H.go(page, '/create/video');
  ok(await until(() => page.isVisible('[data-open-studio="post"]')), 'video composer offers "Record with Virtual Studio"');
  await page.screenshot({ path: path.join(OUT, '90-composer-studio-button.png') });
  await page.click('[data-open-studio="post"]');
  await page.waitForURL(/legends\/studio\/\?mode=record&return=post/);
  ok(await until(() => page.isVisible('[data-rec="start"]:not([disabled])'), 15000), 'studio opens in Record mode');
  ok((await page.textContent('[data-done]')).includes('Back to post'), 'studio shows "Back to post"');

  /* ── record ── */
  await wait(1500);
  await page.click('[data-rec="start"]');
  await wait(3500);
  await page.click('[data-rec="stop"]');
  ok(await until(() => page.isVisible('[data-post]'), 15000), 'recording done: "Post to feed" is offered');
  const res = await page.evaluate(() => { const v = document.querySelector('[data-result]'); return v?.src; });
  const info = await inspect(page, res);
  ok(Number.isFinite(info.duration) && info.duration > 2.5 && info.duration < 6, `recording has a real duration (${info.duration?.toFixed?.(2)} s)`);
  ok(info.seekable > 2.5 && Math.abs(info.at - info.duration / 2) < 0.6, `recording is seekable (seekable to ${info.seekable?.toFixed?.(2)} s, seeked to ${info.at?.toFixed?.(2)} s)`);
  await page.screenshot({ path: path.join(OUT, '91-studio-recorded.png') });

  /* ── hand-off ── */
  await page.click('[data-post]');
  await page.waitForFunction(() => location.hash === '#/create/video?studio=1', null, { timeout: 15000 });
  const pv = await until(() => page.evaluate(() => { const v = document.querySelector('.preview-media'); return v && v.readyState >= 1 && { d: v.duration, name: v.closest('div').parentElement.textContent }; }), 15000);
  ok(!!pv && Number.isFinite(pv.d) && pv.d > 2.5, `composer previews the studio recording (${pv?.d?.toFixed?.(2)} s)`);
  ok(!!pv && /legends-studio-.*\.webm/.test(pv.name), 'composer shows the studio file name');
  ok(!(await page.isVisible('.dropzone')) && !(await page.isVisible('[data-open-studio="post"]')), 'picker and studio button hide while a video is chosen');
  await page.screenshot({ path: path.join(OUT, '92-composer-with-recording.png') });

  /* ── post ── */
  await page.fill('#postCaption', 'Recorded in the studio #greenscreen');
  await page.click('[data-publish]');
  await page.waitForFunction(() => location.hash.startsWith('#/post/'), null, { timeout: 30000 }).catch(() => {});
  const posts = await until(async () => { const l = await H.adminList('videos'); return l.find(p => p.mediaType === 'video') && l; }, 30000);
  const post = posts?.find(p => p.mediaType === 'video');
  ok(!!post?.videoUrl, 'video post created with the uploaded video');
  ok(post?.duration >= 3 && post?.duration <= 5, `post duration from the recording (${post?.duration} s)`);
  ok(!!post?.thumbnailUrl, 'post has a cover image');
  ok(post?.authorId === uid || post?.uid === uid || post?.userId === uid || JSON.stringify(post).includes(uid), 'post belongs to the creator');
  if (post?.videoUrl) {
    const up = await inspect(page, post.videoUrl);
    ok(Number.isFinite(up.duration) && up.duration > 2.5, `uploaded video plays with its duration (${up.duration?.toFixed?.(2)} s)`);
  }
  await wait(1500);
  await page.screenshot({ path: path.join(OUT, '93-posted.png') });

  /* ── taken once ── */
  await H.go(page, '/home');
  await H.go(page, '/create/video?studio=1');
  const msg = await until(async () => { const t = await page.textContent('.error-text'); return /no longer here/.test(t) && t; });
  ok(!!msg, 'the hand-off is used once: reopening shows a message');
  ok(!(await page.$('.preview-media')), 'no old video is reused');

  await browser.close();
  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

/**
 * e2e-live-greenscreen.cjs — the Virtual Studio green screen in Legends live, against the
 * emulators + local Worker. The host's camera is a generated scene: a "person" (hair, face,
 * white shirt) in front of a green screen, with a shadow band and camera noise.
 *
 *   • Go Live: the Green screen row shows the saved look, the preview shows the effect, the
 *     switch turns it off and on, and "Studio" opens the Virtual Studio (with Done back here)
 *   • viewers receive the keyed camera (screen replaced, person kept), with the host's microphone
 *   • the host flips the camera: the outgoing track stays the same, viewers keep receiving
 *   • the host turns effects off and on during the live from the green-screen button
 *   • clean plate: viewers get a blur (never the room) until the host captures the empty background
 *   • with the green screen off, the camera is sent exactly as before (no processing created)
 *   • ending the live stops the camera and the processing
 *
 *   node legends/tests/e2e-live-greenscreen.cjs   (emulators + static server + worker-dev running;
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
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const fmt = p => p ? `rgb(${p.join(',')})` : 'none';
const RED = [255, 0, 0], SKIN = [192, 128, 96], SCREEN = [0, 177, 64];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'legends-gs-'));
const FIXTURE = path.join(tmp, 'green.y4m');
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x00b140:s=640x360:r=30:d=2', '-vf', [
  'drawbox=x=0:y=300:w=640:h=60:color=0x007a2c:t=fill', 'drawbox=x=240:y=150:w=160:h=210:color=0xf0f0f0:t=fill',
  'drawbox=x=280:y=60:w=80:h=90:color=0xc08060:t=fill', 'drawbox=x=280:y=40:w=80:h=25:color=0x2b1d14:t=fill', 'noise=alls=5:allf=t',
].join(','), '-pix_fmt', 'yuv420p', FIXTURE]);

const LOOK = (patch = {}, background = 'color') => JSON.stringify({
  settings: { enabled: true, mode: 'green', keyColor: '#00b140', intensity: 0.5, softness: 0.3, smoothing: 0.35, separation: 0.1, spill: 0.6, blur: 0.6, bgColor: '#ff0000', layout: 'full', pipCorner: 'br', pipSize: 0.38, matte: false, ...patch },
  background, quality: '720p', deviceId: '',
});
const setLook = (page, look) => page.evaluate(l => localStorage.setItem('legends.studio.v1', l), look);

/** Pixels (corner of the screen, face) of a playing <video> matched by selector. */
const sample = (page, sel) => page.evaluate(sel => {
  const v = [...document.querySelectorAll(sel)].find(v => v.readyState >= 2 && v.videoWidth > 0);
  if (!v) return null;
  const c = Object.assign(document.createElement('canvas'), { width: v.videoWidth, height: v.videoHeight }), x = c.getContext('2d');
  x.drawImage(v, 0, 0);
  const p = (u, w) => Array.from(x.getImageData(Math.round(u * (c.width - 1)), Math.round(w * (c.height - 1)), 1, 1).data.slice(0, 3));
  return { corner: p(0.05, 0.1), face: p(0.5, 0.29), w: v.videoWidth };
}, sel);
const TILE = '.stage .tile-live video';
async function sees(page, test, ms = 20000) { let last = null; const r = await until(async () => { last = await sample(page, TILE); return last && test(last); }, ms); return { ok: !!r, last }; }
const hostStage = page => page.evaluate(() => { const s = (window.__legendsStages || []).filter(s => s.active).pop(); return s ? { gs: !!s.greenScreen, out: s.local.video?.id, outLive: s.local.video?.readyState, rawVideo: s.raw?.getVideoTracks()[0]?.id, micSame: !!s.local.audio && s.local.audio === s.raw?.getAudioTracks()[0], holding: s.greenScreen?.engine.holding, needsPlate: s.greenScreen?.engine.needsPlate } : null; });

async function endLive(page, uid) {
  await page.click('[data-end-live]'); await page.click('[data-confirm]');
  const ended = await until(async () => (await H.adminGet(`liveRooms/${uid}`))?.status === 'ended', 15000);
  // the live was recorded (replays are on by default): keep it with the defaults
  if (await until(() => page.isVisible('[data-replay-save]'), 5000)) await page.click('[data-replay-save]');
  await until(async () => !(await page.isVisible('.scrim.open')), 5000);
  return ended;
}
async function goLive(page, uid, title) {
  await H.go(page, '/go-live');
  await page.fill('#liveTitle', title);
  await page.click('[data-start-live]');
  await page.waitForFunction(u => location.hash === `#/live/${u}`, uid, { timeout: 20000 });
  return until(async () => (await H.adminGet(`liveRooms/${uid}`))?.status === 'live', 15000);
}

(async () => {
  await H.resetEmulators();
  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${FIXTURE}`, '--autoplay-policy=no-user-gesture-required'] });
  const vp = { width: 400, height: 760 };
  const host = await H.newUser(browser, { name: 'host', viewport: vp });
  const viewer = await H.newUser(browser, { name: 'viewer', viewport: vp });
  await H.register(host.page, { name: 'Gail Screen', username: 'gailscreen', email: 'gail@test.dev' });
  await H.register(viewer.page, { name: 'Wes Watch', username: 'weswatch', email: 'wes@test.dev' });
  host.uid = await H.uidOf(host.page);
  ok(!!host.uid, 'host and viewer registered');

  /* ── Go Live screen ── */
  await setLook(host.page, LOOK());
  await H.go(host.page, '/go-live');
  const summary = await until(async () => { const t = await host.page.textContent('[data-gs-summary]'); return /Green screen/.test(t) && t; });
  ok(!!summary, `Go Live shows the saved look (${summary})`);
  let p = await until(async () => { const s = await sample(host.page, '.live-setup video'); return s && dist(s.corner, RED) < 50 && s; }, 15000);
  ok(!!p && dist(p.face, SKIN) < 50, `Go Live preview shows the green screen effect (${fmt(p?.corner)}, ${fmt(p?.face)})`);
  await host.page.screenshot({ path: path.join(OUT, '80-go-live-green-screen.png') });
  await host.page.click('[data-gs-row] .switch');
  p = await until(async () => { const s = await sample(host.page, '.live-setup video'); return s && dist(s.corner, SCREEN) < 50 && s; }, 15000);
  ok(!!p, `switching it off shows the camera as it is (${fmt(p?.corner)})`);
  ok(JSON.parse(await host.page.evaluate(() => localStorage.getItem('legends.studio.v1'))).settings.enabled === false, 'the switch is remembered');
  await host.page.click('[data-gs-row] .switch');
  p = await until(async () => { const s = await sample(host.page, '.live-setup video'); return s && dist(s.corner, RED) < 50 && s; }, 15000);
  ok(!!p, 'switching it back on restores the effect');
  ok(await host.page.getAttribute('[data-open-studio]', 'href') === 'legends/studio/?return=go-live', 'Studio button opens the Virtual Studio');
  await host.page.click('[data-open-studio]');
  await host.page.waitForURL(/legends\/studio/);
  ok(await until(() => host.page.isVisible('[data-done]')), 'Virtual Studio opens with a Done button');
  await host.page.click('[data-done]');
  await host.page.waitForFunction(() => location.hash === '#/go-live', null, { timeout: 15000 });
  ok(true, 'Done returns to Go Live');

  /* ── Live with the green screen ── */
  ok(await goLive(host.page, host.uid, 'Green room'), 'host goes live');
  await H.go(viewer.page, '/home'); await H.go(viewer.page, `/live/${host.uid}`);
  let r = await sees(viewer.page, s => dist(s.corner, RED) < 60 && dist(s.face, SKIN) < 60);
  ok(r.ok, `viewer receives the keyed camera: screen replaced, person kept (${fmt(r.last?.corner)}, ${fmt(r.last?.face)})`);
  await viewer.page.screenshot({ path: path.join(OUT, '81-viewer-green-screen.png') });
  let st = await hostStage(host.page);
  ok(st?.gs && st.micSame, 'host sends the processed camera with the original microphone track');
  ok(await host.page.isVisible('[data-green-screen]'), 'green-screen button in the host controls');
  await host.page.screenshot({ path: path.join(OUT, '82-host-green-screen.png') });

  // flip camera
  const before = st.out, rawBefore = st.rawVideo;
  await host.page.click('button[aria-label="Flip camera"]');
  const flipped = await until(async () => { const s = await hostStage(host.page); return s.rawVideo && s.rawVideo !== rawBefore && s; }, 10000);
  ok(flipped && flipped.out === before && flipped.outLive === 'live', 'flip camera: new camera feeds the green screen, the outgoing track stays the same');
  const framesAt = () => viewer.page.evaluate(() => [...document.querySelectorAll('.stage .tile-live video')].reduce((n, v) => n + (v.getVideoPlaybackQuality?.().totalVideoFrames || 0), 0));
  const f0 = await framesAt(); await wait(1500);
  ok(await framesAt() > f0, 'viewer keeps receiving frames after the flip');
  r = await sees(viewer.page, s => dist(s.corner, RED) < 60);
  ok(r.ok, 'effect still on after the flip');

  // effects off/on during the live
  await host.page.click('[data-green-screen]');
  await host.page.locator('.action-item', { hasText: 'Turn effects off' }).click();
  r = await sees(viewer.page, s => dist(s.corner, SCREEN) < 60);
  ok(r.ok, `host turns effects off mid-live: viewer sees the camera as it is (${fmt(r.last?.corner)})`);
  await host.page.click('[data-green-screen]');
  await host.page.locator('.action-item', { hasText: 'Turn effects on' }).click();
  r = await sees(viewer.page, s => dist(s.corner, RED) < 60);
  ok(r.ok, 'and back on, with no reconnect');
  ok(await host.page.evaluate(b => (window.__legendsStages || []).filter(s => s.active).pop().local.video.id === b, before), 'same outgoing track throughout');

  // end live: camera and processing stopped
  ok(await endLive(host.page, host.uid), 'host ends the live');
  const cleaned = await until(() => host.page.evaluate(() => document.querySelectorAll('body > video[aria-hidden="true"]').length === 0 && (window.__legendsStages || []).every(s => !s.raw && !s.local.stream)), 10000);
  ok(cleaned, 'ending the live stops the camera and the green screen processing');

  /* ── Clean plate: privacy hold until captured ── */
  await setLook(host.page, LOOK({ mode: 'plate' }));
  ok(await goLive(host.page, host.uid, 'Plate room'), 'host goes live with clean plate');
  await H.go(viewer.page, '/home'); await H.go(viewer.page, `/live/${host.uid}`);
  st = await until(() => hostStage(host.page).then(s => s?.gs && s), 15000);
  ok(st?.holding && st.needsPlate, 'clean plate not captured yet: privacy hold on');
  r = await sees(viewer.page, s => dist(s.face, SKIN) > 40);
  ok(r.ok, `viewer gets a blur, not the sharp room/person (face ${fmt(r.last?.face)})`);
  ok(await host.page.locator('[data-green-screen] .badge').count() === 1, 'host is prompted to capture the empty background');
  await host.page.click('[data-green-screen]');
  await host.page.locator('.action-item', { hasText: 'Capture empty background' }).click();
  st = await until(() => hostStage(host.page).then(s => s && !s.holding && s), 12000);
  ok(!!st, 'empty background captured after the countdown');
  r = await sees(viewer.page, s => dist(s.face, RED) < 60 && dist(s.corner, RED) < 60);
  ok(r.ok, `viewer now sees the virtual background (static scene = all background) (${fmt(r.last?.corner)})`);
  ok(await endLive(host.page, host.uid), 'live ended');

  /* ── Green screen off: unchanged behaviour ── */
  await setLook(host.page, LOOK({ enabled: false }));
  ok(await goLive(host.page, host.uid, 'Plain room'), 'host goes live with the green screen off');
  await H.go(viewer.page, '/home'); await H.go(viewer.page, `/live/${host.uid}`);
  r = await sees(viewer.page, s => dist(s.corner, SCREEN) < 60 && dist(s.face, SKIN) < 60);
  ok(r.ok, 'viewer receives the camera as it is');
  st = await hostStage(host.page);
  ok(st && !st.gs && st.out === st.rawVideo, 'no processing created: the camera track itself is sent');
  ok(!(await host.page.isVisible('[data-green-screen]')), 'no green-screen button when it is off');
  ok(await endLive(host.page, host.uid), 'live ended');

  const errs = [...host.page.errors, ...viewer.page.errors].filter(e => !/favicon|Failed to load resource/.test(e));
  ok(errs.length === 0, `no page errors (${errs.join(' | ').slice(0, 400)})`);
  await browser.close();
  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

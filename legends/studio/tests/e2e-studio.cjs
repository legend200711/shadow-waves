/**
 * e2e-studio.cjs — the Virtual Studio in real Chromium, with a fake camera playing a generated
 * green-screen (and blue-screen) scene: a "person" (hair, face, white shirt) in front of a
 * screen with a shadow band and camera noise. Pixels of the processed output are checked.
 *
 * Covers: green / blue / custom / auto-detect keying, effects on/off (instant), matte view,
 * built-in, animated, blur, colour and uploaded (picture + video) backgrounds, picture-in-picture
 * layout, the test broadcast over WebRTC (what viewers receive), recording a video file (with the
 * effect in it and the microphone), the output track staying the same across camera switches,
 * the microphone passed through untouched, settings kept on reload, clean plate, AI segmentation
 * (real model download) and its fallback when it can't load, the CPU renderer, browsers without
 * WebGL / canvas capture / camera, a refused camera, and phone and tablet layouts.
 *
 *   node legends/studio/tests/e2e-studio.cjs      (needs playwright + ffmpeg; network for the AI test,
 *                                                  SKIP_AI=1 to skip it)
 * Screenshots go to legends/studio/tests/output/.
 */
const { chromium, devices } = require('playwright');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '../../..');
const OUT = path.join(__dirname, 'output');
fs.mkdirSync(OUT, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'legends-studio-'));
let passes = 0, fails = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); c ? passes++ : fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 10000, step = 200) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(step); } return null; }
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const fmt = p => `rgb(${p.join(',')})`;

/* ── fixtures: a person in front of a screen ── */
function scene(name, screen, shadow) {
  const file = path.join(tmp, `${name}.y4m`);
  const vf = [
    `drawbox=x=0:y=300:w=640:h=60:color=${shadow}:t=fill`,       // shadow on the floor
    'drawbox=x=240:y=150:w=160:h=210:color=0xf0f0f0:t=fill',     // white shirt
    'drawbox=x=280:y=60:w=80:h=90:color=0xc08060:t=fill',        // face
    'drawbox=x=280:y=40:w=80:h=25:color=0x2b1d14:t=fill',        // hair
    'noise=alls=5:allf=t',                                       // camera noise
  ].join(',');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${screen}:s=640x360:r=30:d=2`, '-vf', vf, '-pix_fmt', 'yuv420p', file]);
  return file;
}
const GREEN = scene('green', '0x00b140', '0x007a2c');
const BLUE = scene('blue', '0x0047bb', '0x002e7a');
const P = { corner: [0.05, 0.1], shadow: [0.05, 0.92], face: [0.5, 0.29], shirt: [0.5, 0.7], hair: [0.5, 0.145], topRight: [0.95, 0.08] };
const SKIN = [192, 128, 96], WHITE = [240, 240, 240], HAIR = [43, 29, 20], SCREEN_G = [0, 177, 64], SCREEN_B = [0, 71, 187], RED = [255, 0, 0];

/* ── static server for the repo ── */
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.ico': 'image/x-icon', '.png': 'image/png', '.jpg': 'image/jpeg', '.webm': 'video/webm' };
const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
});

async function launch(fixture, extra = []) {
  return chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${fixture}`, '--autoplay-policy=no-user-gesture-required', ...extra] });
}
async function open(browser, { query = '', viewport = { width: 1366, height: 860 }, device, init, offline, blockAi, storage } = {}) {
  const ctx = await browser.newContext({ ...(device || { viewport }), permissions: ['camera', 'microphone'] });
  if (init) await ctx.addInitScript(init);
  if (storage) await ctx.addInitScript(s => { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('legends.studio.v1', s); sessionStorage.setItem('seeded', '1'); } }, storage);
  if (blockAi) await ctx.route(/jsdelivr|googleapis/, r => r.abort());
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', e => { page.errors.push(e.message); console.log('  [pageerror]', e.message); });
  page.on('console', m => { if (m.type() === 'error') page.errors.push(m.text()); if (process.env.VERBOSE) console.log('  [console]', m.text()); });
  await page.goto(`${BASE}legends/studio/index.html?test=1${query}`);
  return { ctx, page };
}
const ready = page => until(() => page.evaluate(() => window.__studio?.ready && window.__studio.engine.stats?.fps > 0), 20000);
/** Output pixels (after a couple of frames so the latest settings are drawn). */
async function px(page, points, frames = 3) {
  return page.evaluate(async ({ points, frames }) => {
    let img;
    for (let i = 0; i < frames; i++) img = await window.__studio.engine.grab();
    return points.map(([x, y]) => { const i = (Math.round(y * (img.height - 1)) * img.width + Math.round(x * (img.width - 1))) * 4; return [img.data[i], img.data[i + 1], img.data[i + 2]]; });
  }, { points, frames });
}
const setBgColor = (page, hex) => page.evaluate(hex => {
  window.__studio.engine.set({ bgColor: hex });
  document.querySelector('[data-tab="background"]').click();
  document.querySelector('[data-bgtab="color"]').click();
  const input = document.querySelector('input.color.big'); input.value = hex; input.dispatchEvent(new Event('input', { bubbles: true }));
}, hex);

let BASE;
(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${server.address().port}/`;

  /* ═══ Green screen, full flow ═══ */
  let browser = await launch(GREEN);
  let { ctx, page } = await open(browser);
  ok(await ready(page), 'studio starts: camera on, frames rendered');
  ok(await page.evaluate(() => window.__studio.engine.rendererKind) === 'gpu', 'GPU (WebGL) renderer in use');
  let [c, f] = await px(page, [P.corner, P.face]);
  ok(dist(c, SCREEN_G) < 40 && dist(f, SKIN) < 40, `effect off: output is the camera as it is (${fmt(c)}, ${fmt(f)})`);
  const audioSame = await page.evaluate(() => { const s = window.__studio; return s.engine.output.getAudioTracks()[0] === s.ui.stream.getAudioTracks()[0] && s.engine.output.getAudioTracks().length === 1; });
  ok(audioSame, 'microphone: the output carries the original microphone track, untouched');
  await page.screenshot({ path: path.join(OUT, 'desktop-off.png') });

  await page.click('[data-mode="green"]');
  await setBgColor(page, '#ff0000');
  let [corner, shadow, face, shirt, hair] = await px(page, [P.corner, P.shadow, P.face, P.shirt, P.hair]);
  ok(dist(corner, RED) < 40, `green screen removed (${fmt(corner)})`);
  ok(dist(shadow, RED) < 50, `shadow on the green screen removed (${fmt(shadow)})`);
  ok(dist(face, SKIN) < 40 && dist(shirt, WHITE) < 40 && dist(hair, HAIR) < 40, `person kept: face ${fmt(face)}, shirt ${fmt(shirt)}, hair ${fmt(hair)}`);

  // instant on/off
  const t0 = Date.now();
  await page.click('[data-fx-switch]');
  [c] = await px(page, [P.corner], 2);
  ok(dist(c, SCREEN_G) < 40 && Date.now() - t0 < 1500, `effects off instantly: camera shown (${fmt(c)}, ${Date.now() - t0} ms)`);
  await page.click('[data-fx-switch]');
  [c] = await px(page, [P.corner], 2);
  ok(dist(c, RED) < 40, 'effects on again');
  // E key toggles too
  await page.keyboard.press('e'); [c] = await px(page, [P.corner], 2); await page.keyboard.press('e');
  ok(dist(c, SCREEN_G) < 40, 'keyboard shortcut E toggles the effect');

  // matte
  await page.click('button[aria-label="Show matte"]');
  [c, f] = await px(page, [P.corner, P.face]);
  ok(c[0] < 20 && f[0] > 235, `matte view: background black, person white (${c[0]}, ${f[0]})`);
  await page.click('button[aria-label="Show matte"]');

  // hold to compare
  await page.hover('button[aria-label="Hold to compare"]'); await page.mouse.down();
  [c] = await px(page, [P.corner], 2);
  await page.mouse.up();
  const [c2] = await px(page, [P.corner], 2);
  ok(dist(c, SCREEN_G) < 40 && dist(c2, RED) < 40, 'hold-to-compare shows the original, release restores the effect');

  // adjust tab sliders
  await page.click('[data-tab="adjust"]');
  for (const id of ['slIntensity', 'slSoftness', 'slSmoothing', 'slSeparation', 'slSpill']) ok(await page.isEnabled(`#${id}`), `adjust: ${id} available for green screen`);
  await page.fill('#slSeparation', '1'); await page.dispatchEvent('#slSeparation', 'input');
  ok(await page.evaluate(() => window.__studio.engine.settings.separation) === 1, 'foreground separation slider drives the engine');
  [f] = await px(page, [P.face]);
  ok(dist(f, SKIN) < 40, 'person still kept at strongest separation');
  await page.fill('#slSeparation', '0.1'); await page.dispatchEvent('#slSeparation', 'input');
  await page.screenshot({ path: path.join(OUT, 'desktop-adjust.png') });

  // backgrounds
  await page.click('[data-tab="background"]'); await page.click('[data-bgtab="library"]');
  const tiles = await page.locator('.bg-grid .bg-tile').count();
  ok(tiles >= 9, `built-in library shows ${tiles - 1} backgrounds + Original`);
  await page.click('[data-bg="neon-horizon"]');
  [c] = await px(page, [P.corner]);
  ok(dist(c, RED) > 60 && dist(c, SCREEN_G) > 60, `library background drawn behind the person (${fmt(c)})`);
  await page.screenshot({ path: path.join(OUT, 'desktop-library.png') });
  await page.click('[data-bgtab="animated"]');
  ok(await page.locator('.bg-grid .bg-tile').count() >= 5, 'animated backgrounds listed');
  await page.click('[data-bg="pulse-rings"]');
  const grid = []; for (let gy = 0.05; gy < 1; gy += 0.1) for (let gx = 0.03; gx < 0.35; gx += 0.04) grid.push([gx, gy]); // left of the person
  const a1 = await px(page, grid); await wait(700); const a2 = await px(page, grid);
  const moved = a1.filter((p, i) => dist(p, a2[i]) > 6).length;
  ok(moved > 3, `animated background moves (${moved}/${grid.length} sample points changed)`);
  await page.click('[data-bgtab="blur"]'); await page.click('[data-bg="blur"]');
  ok(await page.evaluate(() => window.__studio.engine.bg.kind) === 'blur', 'background blur selected');
  [f] = await px(page, [P.face]); ok(dist(f, SKIN) < 40, 'person sharp in front of the blur');
  // uploads
  await page.click('[data-bgtab="uploads"]');
  await page.setInputFiles('#bgUpload', path.join(ROOT, 'legends/tests/fixtures/photo.jpg'));
  ok(await until(() => page.evaluate(() => window.__studio.engine.bg.id === 'saved-upload' && window.__studio.engine.bg.kind === 'image' && !!localStorage.getItem('legends.studio.upload'))), 'uploaded picture becomes the background and is kept on the device for lives');
  [c] = await px(page, [P.corner]); ok(dist(c, SCREEN_G) > 60, `uploaded picture drawn (${fmt(c)})`);
  await page.setInputFiles('#bgUpload', path.join(ROOT, 'legends/tests/fixtures/clip.webm'));
  ok(await until(() => page.evaluate(() => window.__studio.engine.bg.kind === 'video')), 'uploaded video becomes an animated background');
  ok(await page.locator('.bg-grid .bg-tile').count() === 2, 'uploads listed with remove buttons');
  await page.locator('.tile-x').first().click();
  ok(await page.locator('.bg-grid .bg-tile').count() === 1, 'an upload can be removed');
  await page.evaluate(() => { const f = new File(['x'], 'notes.txt', { type: 'text/plain' }); const dt = new DataTransfer(); dt.items.add(f); const i = document.querySelector('#bgUpload'); i.files = dt.files; i.dispatchEvent(new Event('change')); });
  ok(await until(() => page.locator('.toast.error', { hasText: 'Pick a picture or a video' }).count()), 'a file that is not a picture or video is refused with a message');

  // picture-in-picture layout
  await setBgColor(page, '#ff0000');
  await page.click('[data-tab="adjust"]'); await page.click('[data-layout="pip"]'); await page.click('[data-corner="br"]');
  // the inset covers x,y ∈ [0.59, 0.97]: its centre is (0.78, 0.78); the face is at 29% of the inset height
  const [tl, insetFace] = await px(page, [[0.3, 0.3], [0.59 + 0.38 * 0.5, 0.59 + 0.38 * 0.29]]);
  ok(dist(tl, RED) < 40 && dist(insetFace, SKIN) < 45, `picture-in-picture layout: person inset in the corner (${fmt(tl)}, ${fmt(insetFace)})`);
  await page.screenshot({ path: path.join(OUT, 'desktop-pip-layout.png') });
  await page.click('[data-layout="full"]');
  ok(await page.isVisible('[data-pip]'), 'picture-in-picture window button offered');

  // live test broadcast
  const outId = await page.evaluate(() => window.__studio.engine.outTrack.id);
  await page.click('[data-loopback="start"]');
  const stats = await until(() => page.evaluate(() => { const s = window.__studio.loopStats; return s?.video?.frames > 10 && s.audioPackets > 0 && s; }), 15000);
  ok(stats, `test broadcast: viewers receive video ${stats?.video?.w}×${stats?.video?.h} and the microphone (${stats?.audioPackets} audio packets)`);
  const remotePx = await page.evaluate(async () => {
    const v = document.querySelector('.viewer-video'); await new Promise(r => v.videoWidth ? r() : (v.onloadeddata = r));
    const c = Object.assign(document.createElement('canvas'), { width: v.videoWidth, height: v.videoHeight }), x = c.getContext('2d');
    x.drawImage(v, 0, 0);
    const p = (u, w) => Array.from(x.getImageData(Math.round(u * (c.width - 1)), Math.round(w * (c.height - 1)), 1, 1).data.slice(0, 3));
    return [p(0.05, 0.1), p(0.5, 0.29)];
  });
  ok(dist(remotePx[0], RED) < 60 && dist(remotePx[1], SKIN) < 60, `viewers see the effect (${fmt(remotePx[0])}, ${fmt(remotePx[1])})`);
  await page.screenshot({ path: path.join(OUT, 'desktop-test-broadcast.png') });
  // switch effects while broadcasting: same track, no renegotiation
  await page.evaluate(() => window.__studio.engine.set({ mode: 'blue' }));
  await page.evaluate(() => window.__studio.engine.set({ mode: 'green' }));
  await page.click('button[aria-label="Switch camera"]');
  await until(() => page.evaluate(() => !document.querySelector('.stage-msg:not(.hidden)')), 10000);
  const sameTrack = await page.evaluate(id => window.__studio.engine.outTrack.id === id && window.__studio.engine.outTrack.readyState === 'live', outId);
  ok(sameTrack, 'output video track unchanged after changing modes and switching camera');
  const framesBefore = await page.evaluate(() => window.__studio.loopStats.video.frames); await wait(1500);
  ok(await page.evaluate(n => window.__studio.loopStats.video.frames > n, framesBefore), 'broadcast keeps flowing after the camera switch');
  await page.click('[data-loopback="stop"]');
  ok(!(await page.isVisible('[data-viewer]')), 'test broadcast stops');

  // recording
  await page.click('[data-view="record"]');
  await page.click('[data-rec="start"]');
  await wait(1200);
  await page.click('[data-rec="pause"]'); await wait(700); await page.click('[data-rec="pause"]');
  await wait(1300);
  await page.click('[data-rec="stop"]');
  const rec = await until(() => page.evaluate(() => window.__studio.lastRecording), 10000);
  ok(rec && rec.size > 20000, `recorded a ${rec?.type} file of ${Math.round((rec?.size || 0) / 1024)} KB`);
  ok(rec && rec.durationMs > 2000 && rec.durationMs < 3600, `recording length excludes the pause (${rec?.durationMs} ms)`);
  const recFile = path.join(OUT, 'recording.webm');
  const b64 = await page.evaluate(async url => { const b = await (await fetch(url)).blob(); return new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result.split(',')[1]); fr.readAsDataURL(b); }); }, rec.url);
  fs.writeFileSync(recFile, Buffer.from(b64, 'base64'));
  // decode a frame 1 s in with ffmpeg and look at it
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-ss', '1', '-i', recFile, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  const [rw, rh] = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', recFile]).toString().trim().split(',').map(Number);
  const rp = (u, v) => { const o = (Math.round(v * (rh - 1)) * rw + Math.round(u * (rw - 1))) * 3; return [raw[o], raw[o + 1], raw[o + 2]]; };
  const recPx = { w: rw, corner: rp(0.05, 0.1), face: rp(0.5, 0.29) };
  ok(recPx.w > 0 && dist(recPx.corner, RED) < 60 && dist(recPx.face, SKIN) < 60, `the recorded video has the effect in it (${rw}×${rh}: ${fmt(recPx.corner)}, ${fmt(recPx.face)})`);
  ok(await page.evaluate(() => new Promise(r => { const v = document.querySelector('[data-result]'); v.readyState >= 1 ? r(v.videoWidth > 0) : (v.onloadedmetadata = () => r(v.videoWidth > 0)); })), 'the recording plays back in the result card');
  const streams = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', recFile]).toString().trim().split('\n').sort().join('+');
  ok(streams === 'audio+video', `the file holds video and the microphone (${streams})`);
  ok(await page.isVisible('[data-download]'), 'download offered');
  await page.screenshot({ path: path.join(OUT, 'desktop-recorded.png') });

  // custom colour + auto-detect, settings kept on reload
  await page.click('[data-view="live"]').catch(() => {});
  await page.evaluate(() => document.querySelector('[data-tab="effect"]').click());
  await page.click('[data-mode="custom"]');
  await page.evaluate(() => window.__studio.engine.set({ keyColor: '#ff00ff' }));
  [c] = await px(page, [P.corner]); ok(dist(c, SCREEN_G) < 40, 'custom colour (magenta) leaves the green screen alone');
  await page.click('[data-autokey]');
  const key = await until(() => page.evaluate(() => window.__studio.engine.settings.keyColor !== '#ff00ff' && window.__studio.engine.settings.keyColor));
  [c] = await px(page, [P.corner]);
  ok(key && dist(c, RED) < 40, `auto-detect picks the screen colour (${key}) and keys it`);
  await page.evaluate(() => window.__studio.engine.set({ keyColor: '#ff00ff' }));
  await page.click('[data-eyedrop]');
  const box = await page.locator('[data-stage-canvas]').boundingBox();
  await page.mouse.click(box.x + box.width * 0.95, box.y + box.height * 0.1); // mirrored preview: this is the camera's left edge
  const eyed = await until(() => page.evaluate(() => window.__studio.engine.settings.keyColor !== '#ff00ff' && window.__studio.engine.settings.keyColor));
  await wait(300);
  [c] = await px(page, [P.corner]);
  ok(dist(c, RED) < 40, `eyedropper picks the screen colour from the preview (${eyed})`);
  await wait(400);
  await page.reload();
  await ready(page);
  const kept = await page.evaluate(() => ({ mode: window.__studio.engine.settings.mode, bg: window.__studio.ui.background, color: window.__studio.engine.settings.bgColor }));
  ok(kept.mode === 'custom' && kept.bg === 'color' && kept.color === '#ff0000', `settings kept on this device after reload (${JSON.stringify(kept)})`);
  ok(page.errors.length === 0, `no page errors (${page.errors.join(' | ')})`);
  await ctx.close();

  /* ═══ Clean plate (deterministic canvas camera) ═══ */
  ({ ctx, page } = await open(browser));
  await ready(page);
  const plate = await page.evaluate(async () => {
    const S = window.__studio, cv = Object.assign(document.createElement('canvas'), { width: 640, height: 360 }), x = cv.getContext('2d');
    let person = false;
    const draw = () => {
      x.fillStyle = '#b0a898'; x.fillRect(0, 0, 640, 360);           // wall
      x.fillStyle = '#5a4030'; x.fillRect(40, 200, 140, 160);         // a cupboard
      x.fillStyle = '#8a9cb0'; x.fillRect(460, 40, 140, 90);          // a window
      if (person) { x.fillStyle = '#c08060'; x.fillRect(280, 80, 80, 90); x.fillStyle = '#203050'; x.fillRect(240, 170, 160, 190); }
    };
    const iv = setInterval(draw, 30); draw();
    await S.engine.replaceVideoTrack(cv.captureStream(30).getVideoTracks()[0]);
    S.engine.set({ mode: 'plate', bgColor: '#ff0000' }); S.engine.setBackground({ kind: 'color' });
    for (let i = 0; i < 4; i++) await S.engine.grab();
    S.capturePlateNow();
    person = true;
    let img; for (let i = 0; i < 10; i++) img = await S.engine.grab();
    const p = (u, v) => { const o = (Math.round(v * (img.height - 1)) * img.width + Math.round(u * (img.width - 1))) * 4; return [img.data[o], img.data[o + 1], img.data[o + 2]]; };
    clearInterval(iv);
    return { wall: p(0.1, 0.15), cupboard: p(0.17, 0.8), face: p(0.5, 0.35), body: p(0.5, 0.75) };
  });
  ok(dist(plate.wall, RED) < 40 && dist(plate.cupboard, RED) < 40, `clean plate: the empty room is replaced (${fmt(plate.wall)}, ${fmt(plate.cupboard)})`);
  ok(dist(plate.face, SKIN) < 40 && dist(plate.body, [32, 48, 80]) < 40, `clean plate: the person who stepped in is kept (${fmt(plate.face)}, ${fmt(plate.body)})`);
  await ctx.close();

  /* ═══ AI segmentation unavailable → clean plate fallback ═══ */
  ({ ctx, page } = await open(browser, { blockAi: true }));
  await ready(page);
  await page.click('[data-mode="ai"]');
  const fb = await until(() => page.evaluate(() => window.__studio.engine.aiState === 'failed' && window.__studio.engine.settings.mode), 60000);
  ok(fb === 'plate', 'AI blocked: falls back to clean plate automatically');
  ok(await until(() => page.locator('.toast', { hasText: 'Clean plate is on instead' }).count()), 'and says so');
  ok(await page.locator('[data-mode="plate"].active').count() === 1, 'clean plate shown as the active mode, with its capture button');
  [f] = await px(page, [P.face]); ok(dist(f, SKIN) < 40, 'camera keeps working during the fallback');
  await page.screenshot({ path: path.join(OUT, 'desktop-ai-fallback.png') });
  await ctx.close();

  /* ═══ AI segmentation (real model, on device) ═══ */
  if (!process.env.SKIP_AI) {
    ({ ctx, page } = await open(browser));
    await ready(page);
    await page.click('[data-mode="ai"]');
    const st = await until(() => page.evaluate(() => { const e = window.__studio.engine; return (e.aiState === 'ready' && e.segMask) || e.aiState === 'failed' ? e.aiState : null; }), 90000, 500);
    if (st === 'ready') {
      const info = await page.evaluate(() => { const e = window.__studio.engine; return { w: e.segMask.width, h: e.segMask.height, delegate: e.seg.delegate, ms: e.seg.ms }; });
      ok(true, `AI segmentation loads and runs on the device (${info.delegate}, mask ${info.w}×${info.h}, ${info.ms.toFixed(1)} ms)`);
      ok(await page.evaluate(() => window.__studio.engine.frameState(performance.now()).mode === 2), 'AI mask used for the output');
      const fps = await until(() => page.evaluate(() => window.__studio.engine.stats.fps >= 10 && window.__studio.engine.stats.fps), 5000);
      ok(fps, `output keeps ${fps} fps with AI on`);
      await page.screenshot({ path: path.join(OUT, 'desktop-ai.png') });
    } else ok(false, `AI segmentation did not load (${st})`);
    ok(page.errors.filter(e => !/WebGL|GL_|gpu|INFO:|W0000|I0000/i.test(e)).length === 0, `no page errors with AI (${page.errors.join(' | ').slice(0, 300)})`);
    await ctx.close();
  }

  /* ═══ Compatibility renderer and unsupported browsers ═══ */
  ({ ctx, page } = await open(browser, { query: '&cpu=1' }));
  await ready(page);
  await page.click('[data-mode="green"]'); await setBgColor(page, '#ff0000');
  [corner, face, shirt] = await px(page, [P.corner, P.face, P.shirt]);
  ok(await page.evaluate(() => window.__studio.engine.rendererKind) === 'cpu', 'CPU renderer forced');
  ok(dist(corner, RED) < 40 && dist(face, SKIN) < 40 && dist(shirt, WHITE) < 40, `CPU renderer keys the same way (${fmt(corner)}, ${fmt(face)})`);
  await ctx.close();

  ({ ctx, page } = await open(browser, { init: () => { const g = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (t, o) { return /webgl/.test(t) ? null : g.call(this, t, o); }; } }));
  await ready(page);
  ok(await page.evaluate(() => window.__studio.engine.rendererKind) === 'cpu', 'no WebGL: the compatibility renderer takes over by itself');
  await page.click('[data-tab="camera"]');
  ok(await until(() => page.locator('.checklist li.no', { hasText: 'GPU effects' }).count()), 'device check explains GPU effects are unavailable');
  await ctx.close();

  ({ ctx, page } = await open(browser, { init: () => { delete HTMLCanvasElement.prototype.captureStream; } }));
  await until(() => page.evaluate(() => window.__studio?.ready));
  ok(await page.isDisabled('[data-loopback="start"]'), 'no canvas capture: test broadcast disabled');
  await page.click('[data-view="record"]');
  ok(await page.isDisabled('[data-rec="start"]'), 'no canvas capture: recording disabled');
  ok(await page.evaluate(() => window.__studio.engine.frames >= 0) && page.errors.length === 0, 'preview still works without errors');
  await ctx.close();

  ({ ctx, page } = await open(browser, { init: () => { Object.defineProperty(navigator, 'mediaDevices', { value: undefined }); } }));
  ok(await until(() => page.locator('.stage-msg', { hasText: 'Camera not available' }).isVisible()), 'browser without camera access: clear message');
  await ctx.close();

  ({ ctx, page } = await open(browser, { init: () => { navigator.mediaDevices.getUserMedia = () => Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' })); } }));
  ok(await until(() => page.locator('.stage-msg', { hasText: 'Camera access was blocked' }).isVisible()), 'camera refused: explains how to allow it, with Try again');
  ok(await page.isVisible('.stage-msg button'), 'Try again offered');
  await ctx.close();

  ({ ctx, page } = await open(browser, { init: () => { const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices); navigator.mediaDevices.getUserMedia = c => c.audio ? Promise.reject(Object.assign(new Error('busy'), { name: 'NotReadableError' })) : gum(c); } }));
  ok(await ready(page), 'microphone busy: the camera still starts (video only)');
  ok(await until(() => page.locator('.toast', { hasText: 'Microphone unavailable' }).count()), 'and says the microphone is unavailable');
  await ctx.close();

  /* ═══ Phones and tablets ═══ */
  for (const name of ['Pixel 7', 'Galaxy Tab S4', 'iPad Pro 11']) {
    ({ ctx, page } = await open(browser, { device: devices[name] }));
    await ready(page);
    await page.click('[data-mode="green"]');
    await page.click('[data-tab="background"]'); await page.click('[data-bg="electric-grid"]');
    await page.waitForTimeout(300);
    const lay = await page.evaluate(() => ({ over: document.documentElement.scrollWidth - innerWidth, stage: document.querySelector('.stage').getBoundingClientRect().height, tabs: !!document.querySelector('.tabs').offsetParent }));
    ok(lay.over <= 0 && lay.stage > 150 && lay.tabs, `${name}: fits the screen (overflow ${lay.over}px, stage ${Math.round(lay.stage)}px)`);
    const vis = await page.evaluate(() => { const r = document.querySelector('.stage').getBoundingClientRect(), a = document.querySelector('.action-bar').getBoundingClientRect(); return { top: r.top, bottom: a.bottom <= innerHeight + 1 }; });
    ok(vis.top >= -1 && vis.bottom, `${name}: preview stays on screen while the controls scroll, actions at the bottom`);
    await page.screenshot({ path: path.join(OUT, `${name.replace(/\s+/g, '-').toLowerCase()}.png`) });
    await page.evaluate(() => scrollTo(0, 0)); await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(OUT, `${name.replace(/\s+/g, '-').toLowerCase()}-top.png`) });
    await ctx.close();
  }
  await browser.close();

  /* ═══ Blue screen ═══ */
  browser = await launch(BLUE);
  ({ ctx, page } = await open(browser));
  await ready(page);
  await page.click('[data-mode="green"]'); await setBgColor(page, '#ff0000');
  [c] = await px(page, [P.corner]);
  ok(dist(c, SCREEN_B) < 45, `green mode leaves a blue screen alone (${fmt(c)})`);
  await page.evaluate(() => document.querySelector('[data-tab="effect"]').click());
  await page.click('[data-mode="blue"]');
  [corner, shadow, face, shirt, hair] = await px(page, [P.corner, P.shadow, P.face, P.shirt, P.hair]);
  ok(dist(corner, RED) < 40 && dist(shadow, RED) < 50, `blue screen removed, shadow too (${fmt(corner)}, ${fmt(shadow)})`);
  ok(dist(face, SKIN) < 40 && dist(shirt, WHITE) < 40 && dist(hair, HAIR) < 40, 'person kept in front of the blue screen');
  await page.screenshot({ path: path.join(OUT, 'desktop-blue.png') });
  await ctx.close();
  await browser.close();

  server.close();
  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

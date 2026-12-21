/**
 * e2e-duel-framing.cjs — 1 vs 1 battle camera framing, against the emulators + local Worker,
 * with two hosts on two separate camera feeds and a viewer.
 *
 * The feeds are video files played as each browser's camera (Chromium's fake capture): A has a
 * portrait phone camera (720×960), B a landscape webcam (1280×720). The app asks every camera
 * for 640×360 and a phone held upright answers with the same size turned (360×640); Chromium's
 * fake camera can't turn, so on A's phone the test swaps the two numbers, as the phone does. Each frame has a red band
 * along its very top and a blue band along its very bottom, so a cropped / zoomed picture
 * (the top of a head cut off) shows up as a missing band.
 *
 *   · two equal panels side by side
 *   · each camera shown whole: object-fit contain, no object-position, the stream untouched
 *     (track settings = the camera's own size)
 *   · the whole picture on screen and below the score bar / names / flame + gift buttons,
 *     above the bottom bar: top and bottom bands visible in a real screenshot
 *   · the picture uses its panel (no needless shrinking)
 *   · on an Android-size phone, a small phone, a tablet and a desktop
 *   · resizing / turning the screen never reconnects anyone
 *
 *   node legends/tests/e2e-duel-framing.cjs   (emulators + static server + worker-dev running)
 */
const H = require('./harness.cjs');
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const OUT = path.join(__dirname, 'output');
fs.mkdirSync(OUT, { recursive: true });
let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); c ? passes++ : fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 10000, step = 300) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(step); } return null; }
const roomDoc = uid => H.adminGet(`liveRooms/${uid}`);

/** A camera feed: grey frame, red band on top, blue band at the bottom, a moving square. */
function feed(name, w, hgt) {
  const file = path.join(OUT, `${name}.y4m`);
  if (!fs.existsSync(file)) {
    const band = Math.round(hgt * 0.05);
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `color=c=0x808080:s=${w}x${hgt}:r=10:d=2`,
      '-vf', `drawbox=x=0:y=0:w=iw:h=${band}:color=red:t=fill,drawbox=x=0:y=ih-${band}:w=iw:h=${band}:color=blue:t=fill,drawbox=x='mod(t*200,iw-80)':y=ih/2-40:w=80:h=80:color=white:t=fill`,
      '-pix_fmt', 'yuv420p', file]);
  }
  return file;
}
const launchWith = file => chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${file}`, '--autoplay-policy=no-user-gesture-required'] });

/** The duel's two panels, the picture inside each video, and what floats over the top / bottom. */
const framing = page => page.evaluate(() => {
  const split = document.querySelector('.battle-split'); if (!split) return null;
  const sides = [...split.querySelectorAll('.side')].map(s => {
    const r = s.getBoundingClientRect(), v = s.querySelector('video');
    if (!v || !v.videoWidth) return { r, v: null };
    const vr = v.getBoundingClientRect(), cs = getComputedStyle(v);
    const k = Math.min(vr.width / v.videoWidth, vr.height / v.videoHeight), pw = v.videoWidth * k, ph = v.videoHeight * k;
    const pic = { left: vr.left + (vr.width - pw) / 2, top: vr.top + (vr.height - ph) / 2, width: pw, height: ph };
    pic.right = pic.left + pw; pic.bottom = pic.top + ph;
    return { r: { left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom }, vr: { width: vr.width, height: vr.height, top: vr.top, bottom: vr.bottom }, pic, fit: cs.objectFit, pos: cs.objectPosition, vw: v.videoWidth, vh: v.videoHeight };
  });
  const rect = e => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height }; };
  const over = [...document.querySelectorAll('.battle-hud, .battle-split .side-actions, .duel-bench, .room-top > *, .room-bar')].filter(e => e.getBoundingClientRect().height && e.children.length !== undefined).map(e => ({ s: e.className.split(' ')[0], ...rect(e) }));
  return { sides, over, vw: innerWidth, vh: innerHeight };
});
/** Problems with the framing on this screen. */
function problems(f) {
  const out = [];
  if (!f || f.sides.length !== 2) return ['no duel panels'];
  const [L, R] = f.sides;
  if (Math.abs(L.r.width - R.r.width) > 2 || Math.abs(L.r.height - R.r.height) > 2) out.push(`panels not equal (${Math.round(L.r.width)}×${Math.round(L.r.height)} vs ${Math.round(R.r.width)}×${Math.round(R.r.height)})`);
  if (!(L.r.right <= R.r.left + 4 && Math.abs(L.r.top - R.r.top) < 2)) out.push('panels not side by side');
  for (const [i, s] of f.sides.entries()) {
    const who = i ? 'right' : 'left';
    if (!s.pic) { out.push(`${who}: no video`); continue; }
    if (s.fit !== 'contain') out.push(`${who}: object-fit ${s.fit}`);
    if (s.pos !== '50% 50%') out.push(`${who}: object-position ${s.pos}`);
    const p = s.pic;
    if (p.left < s.r.left - 1 || p.right > s.r.right + 1 || p.top < s.r.top - 1 || p.bottom > s.r.bottom + 1) out.push(`${who}: picture leaves its panel`);
    if (p.top < -1 || p.bottom > f.vh + 1) out.push(`${who}: picture off screen`);
    for (const o of f.over) {
      if (o.right < p.left + 1 || o.left > p.right - 1) continue;
      if (o.bottom > p.top + 1 && o.top < p.bottom - 1) out.push(`${who}: ${o.s} over the picture (${Math.round(o.top)}–${Math.round(o.bottom)} vs ${Math.round(p.top)}–${Math.round(p.bottom)})`);
    }
    // Uses its panel: as wide as the panel, or as tall as the space left between the overlays.
    if (p.width < s.r.width - 3 && p.height < s.vr.height - 3) out.push(`${who}: picture smaller than it could be (${Math.round(p.width)}×${Math.round(p.height)} in ${Math.round(s.vr.width)}×${Math.round(s.vr.height)})`);
  }
  return out;
}
/** Colour at a screen point of a screenshot (PNG decoded in the page). */
async function bands(page, f, file) {
  const png = await page.screenshot({ path: file });
  return page.evaluate(async ({ b64, pts }) => {
    const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const x = c.getContext('2d'); x.drawImage(img, 0, 0);
    const sx = img.width / innerWidth;
    return pts.map(([px, py]) => { const d = x.getImageData(Math.round(px * sx), Math.round(py * sx), 1, 1).data; return [d[0], d[1], d[2]]; });
  }, { b64: png.toString('base64'), pts: f.sides.flatMap(s => [[s.pic.left + s.pic.width / 2 + 50 > s.pic.right ? s.pic.left + 4 : s.pic.left + s.pic.width * 0.15, s.pic.top + s.pic.height * 0.02], [s.pic.left + s.pic.width * 0.15, s.pic.bottom - s.pic.height * 0.02]]) });
}
const red = ([r, g, b]) => r > 150 && g < 90 && b < 90, blue = ([r, g, b]) => b > 150 && r < 90 && g < 110;
/** A's connection into B's live (the duel's opponent link). */
const oppLink = (page, hostUid) => page.evaluate(async hostUid => {
  const st = (window.__legendsStages || []).filter(s => s.active && s.host === hostUid);
  const s = st[st.length - 1]; if (!s) return null;
  const c = s.conns.get(hostUid); if (!c) return { session: s.session };
  c.pc.__testId = c.pc.__testId || Math.random().toString(36).slice(2, 10);
  let vIn = 0; (await c.pc.getStats()).forEach(r => { if (r.type === 'inbound-rtp' && r.kind === 'video') vIn = r.bytesReceived; });
  return { session: s.session, id: c.pc.__testId, state: c.pc.connectionState, vIn };
}, hostUid);

(async () => {
  await H.resetEmulators();
  const bA = await launchWith(feed('cam-portrait', 720, 960)), bB = await launchWith(feed('cam-landscape', 1280, 720)), bV = await H.launch();
  const phone = { width: 412, height: 915 };
  const mk = async (br, n, u) => { const x = await H.newUser(br, { name: u, viewport: phone }); await H.register(x.page, { name: n, username: u, email: `${u}@test.dev` }); x.uid = await H.uidOf(x.page); x.name = n; return x; };
  // A: a phone held upright (the camera answers 640×360 asks with 360×640).
  const upright = () => { const g = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices); navigator.mediaDevices.getUserMedia = c => { if (c?.video && typeof c.video === 'object' && c.video.width && c.video.height) c = { ...c, video: { ...c.video, width: c.video.height, height: c.video.width } }; return g(c); }; };
  const A = await mk(bA, 'Anna Host', 'annaduel'), B = await mk(bB, 'Chris Live', 'chrisduel'), V = await mk(bV, 'Vic Viewer', 'vicduel');
  const goLive = async (x, t) => { await H.go(x.page, '/go-live'); await x.page.fill('#liveTitle', t); await x.page.click('[data-start-live]'); await x.page.waitForFunction(u => location.hash === `#/live/${u}`, x.uid, { timeout: 20000 }); };
  await A.ctx.addInitScript(upright); await A.page.reload(); await A.page.waitForFunction(() => location.hash.startsWith('#/home'), null, { timeout: 20000 }).catch(() => {});
  await goLive(A, 'Anna live'); await goLive(B, 'Chris live');
  await H.go(V.page, `/live/${A.uid}`);
  const cams = await Promise.all([A, B].map(x => x.page.evaluate(() => { const s = (window.__legendsStages || []).filter(s => s.active); const t = s[s.length - 1]?.local?.video; return t ? t.getSettings() : null; })));
  ok(cams[0]?.width < cams[0]?.height && cams[1]?.width > cams[1]?.height, `two real camera feeds, sent as the cameras give them (A ${cams[0]?.width}×${cams[0]?.height} portrait, B ${cams[1]?.width}×${cams[1]?.height} landscape)`);

  const id = await A.page.evaluate(async b => {
    const Bt = await import('/legends/js/services/battles.js'); const L = await import('/legends/js/services/live.js');
    const { db } = await import('/legends/js/core/firebase.js'); const { doc, getDoc } = await import('/legends/js/core/fb.js');
    const r = await getDoc(doc(db, 'liveRooms', b)); return Bt.challenge(L.normalizeRoom(r.id, r.data()), 180);
  }, B.uid);
  (await until(() => B.page.$('[data-accept-battle]:not([disabled])'), 15000))?.click();
  ok(await until(async () => (await roomDoc(A.uid))?.battleId === id && (await roomDoc(B.uid))?.battleId === id, 15000), '1 vs 1 battle running between the two lives');
  const bothPlaying = page => until(async () => { const f = await framing(page); return f?.sides.every(s => s.pic) && f; }, 40000);
  ok(!!(await bothPlaying(V.page)) && !!(await bothPlaying(A.page)) && !!(await bothPlaying(B.page)), 'both cameras playing in the battle on the viewer and both hosts');
  ok(await until(async () => !(await V.page.$('[data-countdown]')) && !(await A.page.$('[data-countdown]')), 30000), 'countdown over, the battle is live');
  await wait(1500);
  const base = await oppLink(A.page, B.uid);

  const screens = [['Android phone', phone], ['small phone', { width: 360, height: 640 }], ['tablet', { width: 800, height: 1280 }], ['tablet landscape', { width: 1280, height: 800 }], ['desktop', { width: 1440, height: 900 }]];
  for (const [label, size] of screens) {
    for (const [who, x] of [['viewer', V], ['host', A]]) {
      await x.page.setViewportSize(size);
      const f = await until(async () => { const g = await framing(x.page); return g && !problems(g).length && g; }, 5000, 250) || await framing(x.page);
      const p = problems(f);
      const tag = `${label} ${size.width}×${size.height}`.replace(/\W+/g, '-');
      const c = f?.sides.every(s => s.pic) ? await bands(x.page, f, `${OUT}/90-duel-${who}-${tag}.png`) : [];
      const seen = c.length === 4 && red(c[0]) && blue(c[1]) && red(c[2]) && blue(c[3]);
      const sz = f?.sides.map(s => s.pic ? `${Math.round(s.pic.width)}×${Math.round(s.pic.height)}` : '-').join(' + ');
      ok(!p.length && seen, `${label} ${size.width}×${size.height} (${who}): both competitors whole, nothing over them, top + bottom of both frames visible (${sz}${p.length ? '; ' + p.join('; ') : ''}${seen ? '' : `; bands ${JSON.stringify(c)}`})`);
    }
  }
  for (const x of [V, A]) await x.page.setViewportSize(phone);
  await wait(1200);
  const after = await oppLink(A.page, B.uid);
  ok(base?.id && after?.id === base.id && after.session === base.session && after.state === 'connected' && after.vIn > base.vIn, `resizing / turning the screen reconnected nobody (same connection, video +${(after?.vIn || 0) - (base?.vIn || 0)} B)`);
  ok(!(await A.page.evaluate(() => document.querySelector('.battle-split .side video')?.style.transform)), 'the camera stream is not zoomed or transformed by the layout');

  console.log(`\n${passes} passed, ${fails} failed`);
  await Promise.all([bA.close(), bB.close(), bV.close()]);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

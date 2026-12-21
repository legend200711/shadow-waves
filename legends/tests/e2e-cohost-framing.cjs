/**
 * e2e-cohost-framing.cjs — co-hosting camera framing for 2–6 people, against the emulators +
 * local Worker, on real WebRTC video from separate camera feeds.
 *
 * Feeds: video files played as each browser's camera (Chromium's fake capture). Everyone is on a
 * phone held upright (360×640) except one guest, who is on a laptop webcam (640×360). Each frame
 * has a coloured band along every edge (red top, blue bottom, green left, yellow right) and a
 * head-and-shoulders figure in the middle, so a real screenshot shows whether a picture is
 * cropped (a band missing) or a face is covered (the head not visible).
 *
 * For 2, 3, 4, 5 and 6 people, in every layout (Auto, Side by side, Stacked, Three, 2 × 2, 3 × 2,
 * Spotlight), on a viewer's Android phone; with 2, 4 and 6 people also on the host's phone, a
 * small phone, a tablet and a desktop (with 3 and 5, Auto there):
 *   · every camera on screen, nobody overlapping, nothing over a camera (bars, buttons, chat, picker)
 *   · every camera shown whole (object-fit: contain, centred, not zoomed or transformed), in a
 *     panel of its own shape: no black bars around a picture, the laptop camera included
 *   · no control over the middle of a picture, where the face and upper body are
 *   · in a screenshot: all four edge bands, the head and the shoulders of every camera visible
 *   · the arrangement each layout promises (rows × per row, spotlight big + small)
 * plus: the host's phone carries the host's ⋯ button on each guest, layout switches and screen
 * changes never reconnect anyone, inviting co-hosts and removing a guest still work, and after a
 * removal the layouts are checked again with 5 people and with 2 (a phone and the laptop).
 *
 *   node legends/tests/e2e-cohost-framing.cjs   (emulators + static server + worker-dev running)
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

/* ── Camera feeds ── */
const BAND = 0.08; // edge band thickness, as a share of the frame's shorter side
const FIG = { // where the figure is in each kind of frame (shares of width / height)
  portrait: { head: [0.32, 0.20, 0.68, 0.44], body: [0.12, 0.58, 0.88, 1] },
  landscape: { head: [0.40, 0.16, 0.60, 0.50], body: [0.28, 0.60, 0.72, 1] },
};
function feed(name, w, hgt) {
  const file = path.join(OUT, `${name}.y4m`);
  if (fs.existsSync(file)) return file;
  const b = Math.round(BAND * Math.min(w, hgt)), f = FIG[w < hgt ? 'portrait' : 'landscape'];
  const box = ([x0, y0, x1, y1], c) => `drawbox=x=${Math.round(x0 * w)}:y=${Math.round(y0 * hgt)}:w=${Math.round((x1 - x0) * w)}:h=${Math.round((y1 - y0) * hgt)}:color=${c}:t=fill`;
  const vf = [
    box(f.body, '0x8a3fc0'), box(f.head, '0xe0ac69'),
    `drawbox=x=0:y=0:w=iw:h=${b}:color=0xff0000:t=fill`, `drawbox=x=0:y=ih-${b}:w=iw:h=${b}:color=0x0000ff:t=fill`,
    `drawbox=x=0:y=${b}:w=${b}:h=ih-${2 * b}:color=0x00c000:t=fill`, `drawbox=x=iw-${b}:y=${b}:w=${b}:h=ih-${2 * b}:color=0xffff00:t=fill`,
    // something moving, so the encoders keep sending (left of the figure, clear of the checks)
    `drawbox=x='${b + 4}+mod(t*30\\,${Math.round(w * 0.06)})':y=${Math.round(hgt * 0.5)}:w=${Math.round(Math.min(w, hgt) * 0.05)}:h=${Math.round(Math.min(w, hgt) * 0.05)}:color=white:t=fill`,
  ].join(',');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `color=c=0x6a6a6a:s=${w}x${hgt}:r=10:d=2`, '-vf', vf, '-pix_fmt', 'yuv420p', file]);
  return file;
}
const launchWith = file => chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${file}`, '--autoplay-policy=no-user-gesture-required'] });
// A phone held upright answers the app's 640×360 camera request with 360×640; Chromium's fake
// camera can't turn, so on the phone users the request is swapped, as the phone does.
const upright = () => { const g = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices); navigator.mediaDevices.getUserMedia = c => { if (c?.video && typeof c.video === 'object' && c.video.width && c.video.height) c = { ...c, video: { ...c.video, width: c.video.height, height: c.video.width } }; return g(c); }; };

/* ── What a phone shows ── */
/** Every tile: its rect, the picture inside its video (contain), what sits on it, problems. */
const frames = (page, { face = [0.25, 0.16, 0.75, 0.66] } = {}) => page.evaluate(face => {
  const vw = innerWidth, vh = innerHeight, E = 1;
  const R = e => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
  const vis = e => e && !e.hidden && !e.closest('.hidden') && e.getBoundingClientRect().height > 0 && getComputedStyle(e).visibility !== 'hidden' && getComputedStyle(e).display !== 'none';
  const hit = (a, b) => a.left < b.right - E && a.right > b.left + E && a.top < b.bottom - E && a.bottom > b.top + E;
  const blockers = ['.room-top', '.room-bar', '.room-tools', '.sb-hud', '.layout-tray'].map(s => document.querySelector(s)).filter(vis).map(e => ({ s: e.className.split(' ')[0], r: R(e) }));
  const chat = document.querySelector('.room-chat'); if (chat && chat.children.length && vis(chat)) blockers.push({ s: 'chat', r: R(chat) });
  const problems = [];
  const tiles = [...document.querySelectorAll('.stage .tile-live')].map(t => {
    const id = t.dataset.seat.slice(0, 4), r = R(t), v = t.querySelector('video');
    const over = [...t.children].filter(e => e !== v && vis(e)).map(e => ({ s: e.className.split(' ')[0], r: R(e) }));
    const out = { id, uid: t.dataset.seat, r, over, pic: null };
    if (r.left < -E || r.top < -E || r.right > vw + E || r.bottom > vh + E) problems.push(`${id} off screen`);
    for (const b of blockers) if (hit(r, b.r)) problems.push(`${id} under ${b.s}`);
    if (!v || !v.videoWidth) { problems.push(`${id} no video`); return out; }
    const cs = getComputedStyle(v), vr = R(v);
    if (cs.objectFit !== 'contain') problems.push(`${id} object-fit ${cs.objectFit}`);
    if (cs.objectPosition !== '50% 50%') problems.push(`${id} object-position ${cs.objectPosition}`);
    if (cs.transform !== 'none' && cs.transform !== 'matrix(-1, 0, 0, 1, 0, 0)') problems.push(`${id} transform ${cs.transform}`);
    const k = Math.min(vr.width / v.videoWidth, vr.height / v.videoHeight), pw = v.videoWidth * k, ph = v.videoHeight * k;
    const pic = { left: vr.left + (vr.width - pw) / 2, top: vr.top + (vr.height - ph) / 2, width: pw, height: ph };
    pic.right = pic.left + pw; pic.bottom = pic.top + ph;
    out.pic = pic; out.portrait = v.videoWidth < v.videoHeight; out.mirror = cs.transform !== 'none';
    if (pic.left < r.left - E || pic.top < r.top - E || pic.right > r.right + E || pic.bottom > r.bottom + E) problems.push(`${id} picture outside its panel`);
    // The panel has the camera's own shape: no black bars around the picture.
    if (r.width - pw > 3 || r.height - ph > 3) problems.push(`${id} black bars (picture ${Math.round(pw)}×${Math.round(ph)} in panel ${Math.round(r.width)}×${Math.round(r.height)})`);
    // Nothing over the middle of the picture, where the face and upper body are.
    const zone = { left: pic.left + face[0] * pw, top: pic.top + face[1] * ph, right: pic.left + face[2] * pw, bottom: pic.top + face[3] * ph };
    for (const o of over) if (hit(zone, o.r)) problems.push(`${id} ${o.s} over the face`);
    return out;
  });
  for (let i = 0; i < tiles.length; i++) for (let j = i + 1; j < tiles.length; j++) if (hit(tiles[i].r, tiles[j].r)) problems.push(`${tiles[i].id} overlaps ${tiles[j].id}`);
  // Rows: tiles sharing a vertical centre (a row's tiles are centred on one line), ±4 px.
  const perRow = [];
  [...tiles].map(t => t.r.top + t.r.height / 2).sort((a, b) => a - b).forEach((c, i, all) => { if (!i || c - all[i - 1] > 4) perRow.push(0); perRow[perRow.length - 1]++; });
  const area = tiles.map(t => Math.round(t.r.width * t.r.height));
  return { n: tiles.length, tiles, problems, perRow, area, layout: document.querySelector('.stage')?.dataset.layout, vw, vh };
}, face);

/** Points to sample in a picture: the four edge bands (away from anything on the panel), the head, the body. */
function samplePoints(t, blockers) {
  const p = t.pic, f = FIG[t.portrait ? 'portrait' : 'landscape'];
  // a third of the way into each band from the picture's edge (labels start a few px further in)
  const bx = BAND * (t.portrait ? 1 : 360 / 640) * 0.35, by = BAND * (t.portrait ? 360 / 640 : 1) * 0.35;
  const at = (fx, fy) => ({ x: p.left + fx * p.width, y: p.top + fy * p.height });
  const inside = (q, o, m) => q.x >= o.r.left - m && q.x <= o.r.right + m && q.y >= o.r.top - m && q.y <= o.r.bottom + m;
  const free = q => !t.over.some(o => inside(q, o, 1)) && !blockers.some(o => inside(q, o, 0));
  const why = {};
  // the first free point along a band; if none is free, note what covers its middle
  const first = (k, list) => {
    const q = list.map(([fx, fy]) => at(fx, fy)).find(free);
    if (!q) { const m = at(...list[0]); why[k] = [...t.over.filter(o => inside(m, o, 1)), ...blockers.filter(o => inside(m, o, 0))].map(o => `${o.s}@${Math.round(o.r.left)},${Math.round(o.r.top)}-${Math.round(o.r.right)},${Math.round(o.r.bottom)}`).join('+') || `nothing at ${Math.round(m.x)},${Math.round(m.y)}`; }
    return q || null;
  };
  // middle first, then outwards (a name label can cover most of a small camera's bottom edge)
  const along = [0.5, 0.42, 0.58, 0.35, 0.65, 0.75, 0.25, 0.85, 0.15, 0.9, 0.1];
  return { why, p: {
    top: first('top', along.map(x => [x, by])), bottom: first('bottom', along.map(x => [x, 1 - by])),
    left: first('left', along.map(y => [bx, y])), right: first('right', along.map(y => [1 - bx, y])),
    head: at((f.head[0] + f.head[2]) / 2, (f.head[1] + f.head[3]) / 2),
    body: at((f.body[0] + f.body[2]) / 2, f.body[1] + 0.25 * (f.body[3] - f.body[1])),
  } };
}
const COLORS = { red: [230, 20, 20], blue: [25, 25, 230], green: [10, 185, 10], yellow: [235, 235, 15], skin: [220, 170, 105], body: [135, 65, 190], grey: [106, 106, 106] };
const nearest = c => Object.entries(COLORS).map(([k, v]) => [k, Math.hypot(c[0] - v[0], c[1] - v[1], c[2] - v[2])]).sort((a, b) => a[1] - b[1])[0];
/** Screenshot the phone, then read the colour at every sample point of every picture. */
async function lookAt(page, f, file) {
  const blockers = await page.evaluate(() => ['.room-top', '.room-bar', '.room-tools', '.layout-tray', '.room-chat'].map(s => document.querySelector(s)).filter(e => e && !e.hidden && e.getBoundingClientRect().height).map(e => { const r = e.getBoundingClientRect(); return { s: e.className.split(' ')[0], r: { left: r.left, top: r.top, right: r.right, bottom: r.bottom } }; }));
  const pts = f.tiles.filter(t => t.pic).map(t => { const sp = samplePoints(t, blockers); return { id: t.id, mirror: t.mirror, p: sp.p, why: sp.why }; });
  const png = await page.screenshot({ path: file });
  const colours = await page.evaluate(async ({ b64, pts }) => {
    const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const x = c.getContext('2d'); x.drawImage(img, 0, 0);
    const s = img.width / innerWidth;
    const px = q => { if (!q) return null; const d = x.getImageData(Math.round(q.x * s), Math.round(q.y * s), 1, 1).data; return [d[0], d[1], d[2]]; };
    return pts.map(t => ({ id: t.id, mirror: t.mirror, why: t.why, c: Object.fromEntries(Object.entries(t.p).map(([k, q]) => [k, px(q)])) }));
  }, { b64: png.toString('base64'), pts });
  const bad = [];
  for (const t of colours) {
    const is = (k, want) => { const c = t.c[k]; if (!c) return `${k} band covered (${t.why?.[k]})`; const [name, d] = nearest(c); return want.includes(name) && d < 95 ? null : `${k} ${name}(${c.join(',')})`; };
    const sideL = t.mirror ? ['yellow'] : ['green'], sideR = t.mirror ? ['green'] : ['yellow'];
    const errs = [is('top', ['red']), is('bottom', ['blue']), is('left', sideL), is('right', sideR), is('head', ['skin']), is('body', ['body'])].filter(Boolean);
    if (errs.length) bad.push(`${t.id}: ${errs.join(', ')}`);
  }
  return bad;
}

/** The arrangement each layout promises for n people. */
function arrangementOk(key, n, f) {
  const rows = f.perRow.join('+');
  const grid = cols => { const out = []; for (let left = n; left > 0; left -= cols) out.push(Math.min(cols, left)); return out.join('+'); };
  if (key === 'spotlight') {
    const [big, ...small] = f.area;
    return small.every(a => a < big * 0.6);
  }
  if (key === 'auto') return ({ 2: ['2'], 3: ['3', '2+1'], 4: ['2+2'], 5: ['3+2', '2+2+1'], 6: ['3+3', '2+2+2'] })[n].includes(rows);
  const cols = { side: 2, grid4: 2, stack: 1, three: 3, grid6: 3 }[key];
  return rows === grid(Math.min(cols, n));
}

/** One phone's live connection (session) and its link to one peer (tagged RTCPeerConnection + bytes). */
const link = (page, peer) => page.evaluate(async peer => {
  const all = (window.__legendsStages || []).filter(x => x.active && /^[A-Za-z0-9]+$/.test(x.host));
  const m = all[all.length - 1]; if (!m) return null;
  const c = peer && m.conns.get(peer);
  if (!c) return { session: m.session };
  c.pc.__testId = c.pc.__testId || Math.random().toString(36).slice(2, 10);
  let aIn = 0, vIn = 0;
  (await c.pc.getStats()).forEach(r => { if (r.type === 'inbound-rtp') r.kind === 'audio' ? (aIn = r.bytesReceived) : (vIn = r.bytesReceived); });
  return { session: m.session, id: c.pc.__testId, state: c.pc.connectionState, aIn, vIn };
}, peer);

(async () => {
  await H.resetEmulators();
  const bP = await launchWith(feed('cohost-phone-cam', 360, 640)), bL = await launchWith(feed('cohost-laptop-cam', 640, 360));
  const PHONE = { width: 412, height: 915 };
  const SCREENS = [['Android phone', PHONE], ['small phone', { width: 360, height: 640 }], ['tablet', { width: 800, height: 1280 }], ['desktop', { width: 1440, height: 900 }]];
  const mk = async (br, n, u, phoneCam) => {
    const x = await H.newUser(br, { name: u, viewport: PHONE });
    if (phoneCam) await x.ctx.addInitScript(upright);
    await H.register(x.page, { name: n, username: u, email: `${u}@test.dev` }); x.uid = await H.uidOf(x.page); x.name = n; return x;
  };
  const host = await mk(bP, 'Anna Host', 'annaframe', true);
  const G = [];
  for (const [i, n] of ['Bo Guest', 'Cy Guest', 'Di Guest', 'Ed Guest'].entries()) G.push(await mk(bP, n, `guest${i}frame`, true));
  G.push(await mk(bL, 'Lu Laptop', 'laptopframe', false)); // the laptop webcam
  const V = await mk(bP, 'Vic Viewer', 'vicframe', false);
  const tag = s => s.replace(/[^a-z0-9]+/gi, '-').toLowerCase();

  await H.go(host.page, '/go-live');
  await host.page.fill('#liveTitle', 'Framing');
  await host.page.click('[data-start-live]');
  await host.page.waitForFunction(uid => location.hash === `#/live/${uid}`, host.uid, { timeout: 20000 });
  ok(await until(async () => (await roomDoc(host.uid))?.status === 'live'), 'host is live');
  for (const x of [...G, V]) await H.go(x.page, `/live/${host.uid}`);
  await wait(1500);
  const cams = await Promise.all([host, G[0], G[4]].map(x => x.page.evaluate(() => { const s = (window.__legendsStages || []).filter(s => s.active); const t = s[s.length - 1]?.local?.video; return t ? t.getSettings() : null; })));
  ok(cams[0]?.width === 360 && cams[0]?.height === 640, `the host's phone camera is sent as it comes, upright (${cams[0]?.width}×${cams[0]?.height})`);

  const invite = async g => {
    await host.page.evaluate(async ({ h, g }) => { const L = await import('/legends/js/services/live.js'); const { db } = await import('/legends/js/core/firebase.js'); const { doc, getDoc } = await import('/legends/js/core/fb.js'); const r = await getDoc(doc(db, 'liveRooms', h)); await L.inviteToSeat(h, { uid: g.uid, name: g.name }, L.normalizeRoom(r.id, r.data())); }, { h: host.uid, g: { uid: g.uid, name: g.name } });
    (await until(() => g.page.$('[data-accept]'), 10000))?.click();
    return until(async () => !!(await roomDoc(host.uid)).seats?.[g.uid], 10000);
  };
  const playing = page => page.evaluate(() => [...document.querySelectorAll('.stage .tile-live')].filter(t => { const v = t.querySelector('video'); return v && v.readyState >= 2 && v.videoWidth > 0; }).length);
  const closeTray = async () => { if (await host.page.$('[data-layout-tray]:not([hidden]) [data-layout-close]')) await host.page.locator('[data-layout-close]').click({ timeout: 5000 }).catch(() => {}); };
  const apply = async key => {
    if (await host.page.$('[data-layout-tray][hidden]')) await host.page.locator('[data-layout-btn]').click({ timeout: 5000 });
    await host.page.locator(`[data-layout-pick="${key}"]`).click({ timeout: 5000 });
    if (await until(() => host.page.$('[data-layout-apply]'), 2000)) await host.page.locator('[data-layout-apply]').click({ timeout: 5000 });
    await closeTray();
    return until(async () => (await roomDoc(host.uid)).layout === key && (await V.page.evaluate(() => document.querySelector('.stage')?.dataset.layout)) === key, 8000);
  };
  const vBase = await link(V.page);

  /** Checks one phone in one layout: geometry, framing, arrangement, then the screenshot. */
  const check = async (who, page, key, n, label) => {
    await until(async () => { const g = await frames(page); return g.n === n && !g.problems.length && arrangementOk(key, n, g); }, 4000, 250);
    // Tiles glide to new places (0.25 s): wait until two looks 300 ms apart agree, and judge that.
    const at = async () => JSON.stringify((await frames(page)).tiles.map(t => t.r));
    let still = false, a = await at();
    for (let i = 0; i < 12 && !still; i++) { await wait(300); const b = await at(); still = a === b; a = b; }
    const f = await frames(page); if (!still) f.problems.push('tiles still moving');
    const shot = `${OUT}/95-frame-${tag(`${n}-${phaseTag}-${key}-${who}-${label}`)}.png`;
    const seen = f.n === n ? await lookAt(page, f, shot) : ['wrong number of cameras'];
    const sizes = f.tiles.map(t => `${Math.round(t.r.width)}×${Math.round(t.r.height)}`).join(' ');
    const why = [...f.problems, ...(arrangementOk(key, n, f) ? [] : [`arrangement ${f.perRow.join('+')}`]), ...seen];
    ok(f.n === n && !why.length, `${n} people · ${key} · ${who} on ${label}: everyone whole, nothing over a face (${f.perRow.join('+')} · ${sizes}${why.length ? ' · ' + why.join('; ') : ''})`);
  };
  /** A phase: every layout on the viewer's phone (and other screens where asked) and the host's phone. */
  let phaseTag = '';
  const phase = async (n, label, { screens = 'all', hostLayouts = 'all' } = {}) => {
    phaseTag = /laptop/.test(label) ? 'laptop' : 'phones';
    ok(await until(async () => (await playing(V.page)) === n && (await playing(host.page)) === n, 60000), `${label}: the viewer and the host see all ${n} cameras playing`);
    const guests = Object.keys((await roomDoc(host.uid)).seats || {});
    const before = {}; for (const g of guests) before[g] = await link(host.page, g);
    for (const key of ['auto', 'side', 'stack', 'three', 'grid4', 'grid6', 'spotlight']) {
      ok(!!(await apply(key)), `${n} people: host applies ${key}, everyone gets it`);
      for (const [sl, size] of SCREENS) {
        if (sl !== 'Android phone' && !(screens === 'all' || (screens === 'auto' && key === 'auto'))) continue;
        await V.page.setViewportSize(size);
        await check('viewer', V.page, key, n, `${sl} ${size.width}×${size.height}`);
      }
      await V.page.setViewportSize(PHONE);
      if (hostLayouts === 'all' || key === 'auto') await check('host', host.page, key, n, `Android phone ${PHONE.width}×${PHONE.height}`);
    }
    await apply('auto');
    await wait(1200);
    const lost = [];
    for (const g of guests) { const a = await link(host.page, g); if (!a?.id || a.id !== before[g]?.id || a.state !== 'connected' || !(a.vIn > before[g].vIn)) lost.push(`${g.slice(0, 4)} ${a?.state}`); }
    const v = await link(V.page);
    ok(!lost.length && v?.session === vBase.session, `${label}: switching layouts and screens reconnected nobody (${guests.length} co-host connections kept, video still arriving${lost.length ? '; lost ' + lost.join(', ') : ''})`);
  };

  /* ── 2 to 6 people, phones (one laptop webcam from 6 on) ── */
  ok(await invite(G[0]), 'a first co-host joins (invite → accept)');
  await closeTray();
  await phase(2, '2 phones');
  ok(await invite(G[1]), 'a second co-host joins');
  await phase(3, '3 phones', { screens: 'auto', hostLayouts: 'auto' });
  ok(await invite(G[2]), 'a third co-host joins');
  await phase(4, '4 phones');
  ok(await invite(G[3]), 'a fourth co-host joins');
  await phase(5, '5 phones', { screens: 'auto', hostLayouts: 'auto' });
  ok(await invite(G[4]), 'a fifth co-host joins, on a laptop webcam');
  await phase(6, '5 phones + a laptop');

  /* ── Removing guests (the host's own button on their camera) ── */
  const remove = async g => {
    await host.page.locator(`[data-manage="${g.uid}"]`).click({ timeout: 5000 });
    await host.page.locator('.action-item.danger').click({ timeout: 5000 });
    return until(async () => !(await roomDoc(host.uid)).seats?.[g.uid], 10000);
  };
  ok(await remove(G[1]), 'the host removes a guest from their camera\'s menu');
  ok(await until(() => G[1].page.evaluate(() => !document.querySelector('[data-leave-stage]') && !!document.querySelector('[data-request-seat]')), 10000), 'the removed guest is back to watching, still in the live');
  await phase(5, '4 phones + a laptop', { screens: 'auto', hostLayouts: 'auto' });
  for (const g of [G[0], G[2], G[3]]) ok(await remove(g), `the host removes ${g.name}`);
  await phase(2, 'a phone + a laptop');

  console.log(`\n${passes} passed, ${fails} failed`);
  await Promise.all([bP.close(), bL.close()]);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

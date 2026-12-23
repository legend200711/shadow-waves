/**
 * stage-check.cjs — what the co-host video stage shows, read from a real phone screen: shared by
 * e2e-cohost-stage.cjs and e2e-duel-framing.cjs.
 *
 *   feed(name, w, h)       a camera feed file: a head-and-shoulders figure, coloured edge bands
 *   launchWith(file)       a Chromium whose camera plays that file
 *   upright                init script: the phone is held upright (camera asks are turned)
 *   frames(page)           every camera box: rect, picture as drawn, badges on it, problems
 *   lookAt(page, f, file)  screenshot + colours: heads and shoulders visible and uncovered
 *   edgesOk(f)             upright screens: full width; thin dividers
 *   infoOk(f, hostUid)     each box: photo, name, HOST / CO-HOST, microphone, connection
 *   namesOk(f)             each battler's whole name shown (none ends in "…")
 *   link(page, peer, host) a phone's live connection and its RTCPeerConnection to a peer
 */
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const OUT = path.join(__dirname, 'output');
fs.mkdirSync(OUT, { recursive: true });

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
/** Every camera box: its rect, its picture as drawn (cover at object-position, or contain), what sits on it, problems. */
const frames = page => page.evaluate(async () => {
  // After a change (someone joins, a new layout, the screen turns) the stage places its boxes on
  // the next animation frame and they glide to their new places (a .25 s transition). Measure
  // where they come to rest: every box placed, none gliding, nothing moved between two looks.
  {
    const raf2 = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const boxes = () => [...document.querySelectorAll('.stage.fit .tile-live')];
    const placed = () => !boxes().some(t => !t.style.width || t.getBoundingClientRect().width < 1);
    const where = () => boxes().map(t => { const b = t.getBoundingClientRect(); return [b.left, b.top, b.width, b.height].map(Math.round).join(','); }).join(' ');
    const gliding = () => document.getAnimations().filter(a => a.playState === 'running' && a.transitionProperty && a.effect?.target?.classList?.contains('tile-live'));
    let last = null;
    for (let i = 0; i < 40; i++) {
      await raf2();
      const g = gliding();
      if (g.length) { await Promise.race([Promise.all(g.map(a => a.finished.catch(() => {}))), new Promise(r => setTimeout(r, 2000))]); last = null; continue; }
      const now = where();
      if (placed() && now === last) break;
      last = now;
    }
  }
  const vw = innerWidth, vh = innerHeight, E = 1;
  const R = e => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
  const vis = e => e && !e.hidden && !e.closest('.hidden') && e.getBoundingClientRect().height > 0 && getComputedStyle(e).visibility !== 'hidden' && getComputedStyle(e).display !== 'none';
  const hit = (a, b) => a.left < b.right - E && a.right > b.left + E && a.top < b.bottom - E && a.bottom > b.top + E;
  const blockers = ['.room-top', '.room-bar', '.room-tools', '.sb-hud:not(.hidden)', '.battle-hud', '.layout-tray'].map(s => document.querySelector(s)).filter(vis).map(e => ({ s: e.className.split(' ')[0], r: R(e) }));
  const chat = document.querySelector('.room-chat'); if (chat && chat.children.length && vis(chat)) blockers.push({ s: 'chat', r: R(chat) });
  const problems = [];
  // The header and a battle's score bar never cover each other (the bar sits just below the header, wherever it ends).
  const head = blockers.find(b => b.s === 'room-top');
  for (const b of blockers) if (head && /hud/.test(b.s) && hit(head.r, b.r)) problems.push(`header over the ${b.s}`);
  const stage = document.querySelector('.stage');
  const tiles = [...stage.querySelectorAll('.tile-live')].map(t => {
    const id = (t.querySelector('.tl-nm')?.textContent || t.dataset.seat).split(' ')[0], r = R(t), v = t.querySelector(':scope > video:not(.tl-blur)');
    // What sits on the picture (not the picture, its placeholder or the backdrop behind it).
    const over = [...t.children].filter(e => e.tagName !== 'VIDEO' && !e.classList.contains('tl-ph') && !e.classList.contains('tl-blur') && vis(e)).map(e => ({ s: e.className.split(' ')[0], r: R(e) }));
    const out = { id, uid: t.dataset.seat, role: t.dataset.role, team: t.dataset.team || t.dataset.duelSide || null, bench: t.classList.contains('sb-bench'), r, over, pic: null, fit: t.dataset.fit,
      info: { photo: !!t.querySelector('.tl-name .av'), name: t.querySelector('.tl-nm')?.textContent || '', cut: (n => !!n && n.scrollWidth > n.clientWidth + 1)(t.querySelector('.tl-nm')), tag: t.querySelector('[data-role-tag]')?.dataset.roleTag || null,
        mic: t.querySelector('.tl-mic')?.dataset.micState || null, net: t.querySelector('.q-dot')?.dataset.net || null, cam: t.querySelector('.tl-cam')?.dataset.camState || null,
        taps: t.querySelector('.sb-pts') ? t.querySelector('.sb-pts').textContent : null, flame: !!t.querySelector('[data-stage-flame], [data-battle-flame]'), teamColor: getComputedStyle(t).getPropertyValue('--team').trim() } };
    if (r.left < -E || r.top < -E || r.right > vw + E || r.bottom > vh + E) problems.push(`${id} off screen`);
    for (const b of blockers) if (hit(r, b.r)) problems.push(`${id} under ${b.s}`);
    if (!v || !v.videoWidth) { problems.push(`${id} no video`); return out; }
    const cs = getComputedStyle(v), vr = R(v);
    if (Math.abs(vr.left - r.left) > 1 || Math.abs(vr.top - r.top) > 1 || Math.abs(vr.width - r.width) > 1 || Math.abs(vr.height - r.height) > 1) problems.push(`${id} picture doesn't fill its box`);
    const cover = cs.objectFit === 'cover';
    if (!cover && cs.objectFit !== 'contain') problems.push(`${id} object-fit ${cs.objectFit}`);
    if ((cover ? 'cover' : 'contain') !== t.dataset.fit) problems.push(`${id} object-fit ${cs.objectFit} but fit ${t.dataset.fit}`);
    const [px, py] = cs.objectPosition.split(/\s+/).map(x => parseFloat(x) / 100);
    const k = (cover ? Math.max : Math.min)(r.width / v.videoWidth, r.height / v.videoHeight), pw = v.videoWidth * k, ph = v.videoHeight * k;
    out.pic = { left: r.left + (r.width - pw) * (cover ? px : 0.5), top: r.top + (r.height - ph) * (cover ? py : 0.5), width: pw, height: ph };
    out.portrait = v.videoWidth < v.videoHeight; out.mirror = /matrix\(-1/.test(cs.transform); out.pos = cs.objectPosition;
    out.shown = { x: Math.min(1, r.width / pw), y: Math.min(1, r.height / ph) };
    // a fill may cut 40% of a picture's height, but only 20% of an upright phone picture's width (its shoulders)
    if (cover && (out.shown.x < (out.portrait ? 0.795 : 0.595) || out.shown.y < 0.595)) problems.push(`${id} cropped to ${Math.round(100 * out.shown.x)}%×${Math.round(100 * out.shown.y)}%`);
    if (!cover) {
      // its backdrop: a small canvas of the same picture, shown, and drawn (not blank)
      const b = t.querySelector(':scope > canvas.tl-blur');
      const drawn = b && b.width && getComputedStyle(b).display !== 'none' && b.getContext('2d').getImageData(b.width >> 1, b.height >> 1, 1, 1).data[3] > 0;
      if (!drawn) problems.push(`${id} shown whole without its blurred backdrop`);
    }
    if (cs.transform !== 'none' && cs.transform !== 'matrix(-1, 0, 0, 1, 0, 0)') problems.push(`${id} transform ${cs.transform}`);
    return out;
  });
  for (let i = 0; i < tiles.length; i++) for (let j = i + 1; j < tiles.length; j++) if (hit(tiles[i].r, tiles[j].r)) problems.push(`${tiles[i].id} overlaps ${tiles[j].id}`);
  // Dividers: the gap to the next box on the right / below, where there is one touching that side.
  const gaps = [];
  for (const a of tiles) for (const b of tiles) {
    if (a === b) continue;
    const sideBySide = b.r.left >= a.r.right - E && Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top) > 10;
    const above = b.r.top >= a.r.bottom - E && Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left) > 10;
    if (sideBySide) gaps.push(b.r.left - a.r.right); if (above) gaps.push(b.r.top - a.r.bottom);
  }
  // Rows: boxes sharing a top edge (±3 px)
  const perRow = []; let last = null;
  [...tiles].sort((a, b) => a.r.top - b.r.top).forEach(t => { if (last === null || t.r.top - last > 3) { perRow.push(0); last = t.r.top; } perRow[perRow.length - 1]++; });
  const room = document.querySelector('.room');
  return { n: tiles.length, tiles, problems, perRow, layout: stage.dataset.layout, stageCls: stage.className, vw, vh, wide: room.classList.contains('room-wide'), blockers,
    minGap: Math.min(...gaps.map(g => Math.round(g * 10) / 10)), maxGap: Math.max(0, ...gaps.map(g => Math.round(g * 10) / 10)),
    // the closest gap from each box to a neighbour (dividers, not the space to the next row's centred box)
    nearGaps: tiles.map(a => Math.min(...tiles.filter(b => b !== a).flatMap(b => [b.r.left - a.r.right, a.r.left - b.r.right, b.r.top - a.r.bottom, a.r.top - b.r.bottom].filter(g => g >= -E)))) };
});

/* The parts of the figure that must stay visible: the head and both shoulders (shares of the frame). */
const PARTS = {
  portrait: { head: [[0.5, 0.215], [0.5, 0.32], [0.35, 0.32], [0.65, 0.32]], shoulders: [[0.17, 0.62], [0.83, 0.62], [0.5, 0.66]] },
  landscape: { head: [[0.5, 0.18], [0.5, 0.33], [0.42, 0.33], [0.58, 0.33]], shoulders: [[0.31, 0.64], [0.69, 0.64], [0.5, 0.7]] },
};
const BANDS = { top: [0.5, 0.02], bottom: [0.5, 0.98], left: [0.02, 0.5], right: [0.98, 0.5] };
/** A point of the camera's frame (shares) → where it is on screen (mirrored if the picture is). */
const onScreen = (t, [fx, fy]) => {
  const x = t.pic.left + fx * t.pic.width, y = t.pic.top + fy * t.pic.height;
  return { x: t.mirror ? t.r.left + t.r.right - x : x, y };
};
const inside = (q, r, m = 0) => q.x >= r.left - m && q.x <= r.right + m && q.y >= r.top - m && q.y <= r.bottom + m;
/** For each box: what cuts off or covers the head / shoulders, and the points to read in a screenshot. */
function figureCheck(f, t) {
  const bad = [], pts = [];
  const parts = PARTS[t.portrait ? 'portrait' : 'landscape'];
  for (const [part, list] of Object.entries(parts)) for (const p of list) {
    const q = onScreen(t, p);
    if (!inside(q, t.r, -1)) { bad.push(`${part} cut off`); continue; }
    // (an entry of over with parts covers only those: a box placed over others on purpose)
    const on = [...t.over.filter(o => inside(q, o.r, 1) && (!o.parts || o.parts.includes(part))), ...f.blockers.filter(o => inside(q, o.r, 0))];
    if (on.length) { bad.push(`${on.map(o => o.s).join('+')} over the ${part}`); continue; }
    if (t.over.some(o => o.parts && inside(q, o.r, 1))) continue; // under a box placed over it on purpose: not read
    pts.push({ part, q, want: part === 'head' ? 'skin' : 'body' });
  }
  if (t.fit === 'contain') for (const [k, p] of Object.entries(BANDS)) {
    // (a band is 8% of the frame: too thin to read on a picture under 80 px)
    if ((k === 'top' || k === 'bottom' ? t.pic.height : t.pic.width) < 80) continue;
    const q = onScreen(t, p);
    if (t.over.some(o => inside(q, o.r, 1)) || f.blockers.some(o => inside(q, o.r, 0))) continue; // a badge on a band: fine
    // (onScreen already mirrors the point: the colour wanted is the frame's own)
    pts.push({ part: `${k} band`, q, want: { top: 'red', bottom: 'blue', left: 'green', right: 'yellow' }[k] });
  }
  return { bad: [...new Set(bad)], pts };
}
const COLORS = { red: [230, 20, 20], blue: [25, 25, 230], green: [10, 185, 10], yellow: [235, 235, 15], skin: [220, 170, 105], body: [135, 65, 190], grey: [106, 106, 106] };
const nearest = c => Object.entries(COLORS).map(([k, v]) => [k, Math.hypot(c[0] - v[0], c[1] - v[1], c[2] - v[2])]).sort((a, b) => a[1] - b[1])[0];
/** Screenshot the phone, then read the colour at every point of every picture. */
async function lookAt(page, f, file) {
  const checks = f.tiles.filter(t => t.pic).map(t => ({ id: t.id, ...figureCheck(f, t) }));
  const png = await page.screenshot({ path: file, timeout: 60000 });
  const colours = await page.evaluate(async ({ b64, pts }) => {
    const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const x = c.getContext('2d'); x.drawImage(img, 0, 0);
    const s = img.width / innerWidth;
    return pts.map(list => list.map(({ q }) => { const d = x.getImageData(Math.round(q.x * s), Math.round(q.y * s), 1, 1).data; return [d[0], d[1], d[2]]; }));
  }, { b64: png.toString('base64'), pts: checks.map(c => c.pts) });
  const bad = [];
  checks.forEach((t, i) => {
    const errs = [...t.bad];
    t.pts.forEach((p, j) => { const [name, d] = nearest(colours[i][j]); if (name !== p.want || d > 95) errs.push(`${p.part} shows ${name}(${colours[i][j].join(',')})`); });
    if (errs.length) bad.push(`${t.id}: ${[...new Set(errs)].join(', ')}`);
  });
  return bad;
}

/** Upright screens: the stage is as wide as the screen; boxes are split by thin dividers. */
function edgesOk(f) {
  const out = [];
  if (!f.wide) {
    const L = Math.min(...f.tiles.map(t => t.r.left)), Rr = Math.max(...f.tiles.map(t => t.r.right));
    if (L > 1 || Rr < f.vw - 1) out.push(`stage ${Math.round(L)}–${Math.round(Rr)} of ${f.vw} wide`);
  }
  if (f.n > 1 && (f.minGap < 1 || Math.max(...f.nearGaps) > 4.5)) out.push(`dividers ${f.minGap}–${Math.max(...f.nearGaps).toFixed(1)} px`);
  return out;
}
/** Each box tells who it is and how they are doing. */
function infoOk(f, hostUid) {
  const out = [];
  for (const t of f.tiles) {
    const i = t.info, want = t.uid === hostUid ? 'host' : 'cohost';
    if (!i.photo || !i.name || i.tag !== want || !i.mic || !i.net) out.push(`${t.id}: photo ${i.photo}, name "${i.name}", tag ${i.tag}, mic ${i.mic}, connection ${i.net}`);
  }
  return out;
}

/** In a battle, everyone's whole name is shown on their box (none cut short with "…"). */
function namesOk(f) {
  return f.tiles.filter(t => !t.bench && (t.team || t.info.flame)).filter(t => t.info.cut).map(t => `${t.id}: name "${t.info.name}" cut short`);
}

/** One phone's live connection (session) and its link to one peer (tagged RTCPeerConnection + bytes). */
const link = (page, peer, host = null) => page.evaluate(async ({ peer, host }) => {
  // (host: the live whose connection to read, when a phone is in two: its own and a battle opponent's)
  const all = (window.__legendsStages || []).filter(x => x.active && (host ? x.host === host : /^[A-Za-z0-9]+$/.test(x.host)));
  const m = all[all.length - 1]; if (!m) return null;
  const c = peer && m.conns.get(peer);
  if (!c) return { session: m.session };
  c.pc.__testId = c.pc.__testId || Math.random().toString(36).slice(2, 10);
  let aIn = 0, vIn = 0;
  (await c.pc.getStats()).forEach(r => { if (r.type === 'inbound-rtp') r.kind === 'audio' ? (aIn = r.bytesReceived) : (vIn = r.bytesReceived); });
  return { session: m.session, id: c.pc.__testId, state: c.pc.connectionState, aIn, vIn };
}, { peer, host });


module.exports = { FIG, feed, launchWith, upright, frames, lookAt, figureCheck, edgesOk, infoOk, namesOk, link, OUT };

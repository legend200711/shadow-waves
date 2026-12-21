/**
 * stage-layout.js — fits 2–6 camera tiles inside the part of the live screen that nothing
 * covers: below the top bar (and a battle's score bar), above the bottom bar, left of the
 * button rail and, on wide screens, right of the chat. While co-hosting each tile has its own
 * camera's exact shape (a phone held upright, a laptop webcam, a phone turned sideways) and the
 * video inside it is shown whole (object-fit: contain), so nobody is zoomed, cropped or shrunk
 * into someone else's shape; a battle gives everyone one shape (its team columns). Recomputed
 * when people join or leave, the screen turns or resizes, or a camera's size becomes known.
 *
 * Layouts (spec): 2 side by side · 3 in a row or 2 + 1 · 4 as 2×2 · 5 as 3 + 2 or 2 + 2 + 1 ·
 * 6 as 3×2 or 2×3 — whichever gives the biggest tiles on this screen. A team battle puts each
 * team in its own column (cols = teams), a free-for-all uses the normal grid.
 */
const GAP = 4;

/**
 * Camera layouts the host can pick (synced to everyone through the room's `layout` field).
 * cols: column count of a grid layout. With more people than the layout was made for, rows
 * are added (nobody is ever dropped); with fewer, the columns shrink to the people there.
 */
export const LAYOUTS = [
  { key: 'auto', label: 'Auto', hint: 'Best fit for everyone on stage' },
  { key: 'side', label: 'Side by side', hint: 'Two equal panels', cols: 2 },
  { key: 'stack', label: 'Stacked', hint: 'Panels one above the other', cols: 1 },
  { key: 'three', label: 'Three', hint: 'Three equal panels in a row', cols: 3 },
  { key: 'grid4', label: '2 × 2 grid', hint: 'Two by two', cols: 2 },
  { key: 'grid6', label: '3 × 2 grid', hint: 'Three by two', cols: 3 },
  { key: 'spotlight', label: 'Spotlight', hint: 'One big camera, the others small beside it' },
];
export const layoutKey = k => (LAYOUTS.some(l => l.key === k) ? k : 'auto');

/**
 * Tile rectangles for n tiles in a box with the chosen layout. team: a battle's team columns
 * (a running stage battle always uses them). aspects: each tile's own camera shape (w/h);
 * without it every tile has the shape `aspect`. Returns { tiles: [rect], bottom }.
 */
export function arrange(n, box, aspect, { layout = 'auto', team = null, aspects = null } = {}) {
  if (team) return placeTiles(n, box, planGrid(n, box, aspect, { cols: team.cols, rows: team.rows }), team.cells);
  const A = Array.from({ length: n }, (_, i) => aspects?.[i] || aspect);
  const L = LAYOUTS.find(l => l.key === layout);
  if (n >= 2 && L?.key === 'spotlight') return spotlight(n, box, A);
  return fitRows(n, box, A, n >= 2 && L?.cols ? [Math.min(L.cols, n)] : colsFor(n));
}

/** The biggest rectangle of shape a (w/h) inside w × h. */
const fit = (a, w, h) => (w / a > h ? { w: h * a, h } : { w, h: w / a });

/* Rows of cameras, each in a panel of its own shape. For each column count allowed, every
   camera gets the biggest panel of its shape that fits one cell; the count whose smallest
   camera is biggest wins (then the one using the most screen). Rows are packed side by side
   and centred, so cameras of one shape line up as a plain grid, and a camera of another shape
   (a laptop among phones) keeps its own shape instead of being shrunk into theirs. */
function fitRows(n, box, A, options) {
  let best = null;
  for (const cols of options) {
    const rows = Math.ceil(n / cols);
    const cw = (box.w - GAP * (cols - 1)) / cols, ch = (box.h - GAP * (rows - 1)) / rows;
    if (cw <= 0 || ch <= 0) continue;
    const exact = A.map(a => fit(a, cw, ch)), sizes = exact.map(s => ({ w: Math.floor(s.w), h: Math.floor(s.h) }));
    const area = l => l.map(s => s.w * s.h), sum = l => l.reduce((t, x) => t + x, 0);
    // Compared as planGrid always did (this count's exact size against the best's whole-pixel
    // size), so with one camera shape the same column count wins as before.
    const minX = Math.min(...area(exact)), min = Math.min(...area(sizes));
    if (!best || minX > best.min || (minX === best.min && sum(area(exact)) > best.total)) best = { cols, rows, sizes, min, total: sum(area(sizes)) };
  }
  if (!best) return placeTiles(n, box, { cols: 1, rows: n, w: 0, h: 0 });
  const { cols, rows, sizes } = best;
  const lines = Array.from({ length: rows }, (_, r) => sizes.slice(r * cols, (r + 1) * cols));
  const lineH = lines.map(l => Math.max(...l.map(s => s.h)));
  const blockH = lineH.reduce((t, x) => t + x, 0) + GAP * (rows - 1);
  let y = box.y + Math.max(0, (box.h - blockH) / 2 * (box.centerY ? 1 : 0)), right = 0;
  const out = [];
  lines.forEach((l, r) => {
    const lineW = l.reduce((t, s) => t + s.w, 0) + GAP * (l.length - 1);
    let x = box.x + (box.w - lineW) / 2;
    for (const s of l) { out.push({ left: Math.round(x), top: Math.round(y + (lineH[r] - s.h) / 2), width: s.w, height: s.h }); x += s.w + GAP; }
    right = Math.max(right, x - GAP);
    y += lineH[r] + GAP;
  });
  return { tiles: out, bottom: y - GAP, right };
}

/** Where the i-th of a row / column of tiles starts (same sizes: i steps, as before). */
const offset = (list, k, i) => (list.every(s => s[k] === list[0][k]) ? i * (list[0][k] + GAP) : list.slice(0, i).reduce((t, s) => t + s[k] + GAP, 0));

/* Spotlight: the first tile big; the rest small in a row below it (tall screens) or in a
   column beside it (wide screens). Every tile keeps its own camera's shape. */
function spotlight(n, box, A) {
  const k = n - 1, out = [];
  let bottom;
  if (box.h > box.w) {
    const small = A.slice(1).map(a => fit(a, Math.min((box.w - GAP * (k - 1)) / k, box.w * 0.34), box.h * 0.3));
    const sh = Math.max(...small.map(s => s.h));
    const big = fit(A[0], box.w, box.h - sh - GAP);
    const total = big.h + GAP + sh, y0 = box.y + (box.centerY ? Math.max(0, (box.h - total) / 2) : 0);
    out.push({ left: box.x + (box.w - big.w) / 2, top: y0, width: big.w, height: big.h });
    const x0 = box.x + (box.w - (small.reduce((t, s) => t + s.w, 0) + (k - 1) * GAP)) / 2;
    small.forEach((s, i) => out.push({ left: x0 + offset(small, 'w', i), top: y0 + big.h + GAP + (sh - s.h) / 2, width: s.w, height: s.h }));
    bottom = y0 + total;
  } else {
    const small = A.slice(1).map(a => fit(a, box.w * 0.3, Math.min((box.h - GAP * (k - 1)) / k, box.h * 0.34)));
    const sw = Math.max(...small.map(s => s.w));
    const big = fit(A[0], box.w - sw - GAP, box.h);
    const total = big.w + GAP + sw, x0 = box.x + (box.w - total) / 2;
    const y0 = box.y + (box.centerY ? Math.max(0, (box.h - big.h) / 2) : 0);
    out.push({ left: x0, top: y0, width: big.w, height: big.h });
    const colH = small.reduce((t, s) => t + s.h, 0) + (k - 1) * GAP, sy = Math.max(box.y, y0 + (big.h - colH) / 2);
    small.forEach((s, i) => out.push({ left: x0 + big.w + GAP + (sw - s.w) / 2, top: sy + offset(small, 'h', i), width: s.w, height: s.h }));
    bottom = Math.max(y0 + big.h, sy + colH);
  }
  return { tiles: out.map(r => ({ left: Math.round(r.left), top: Math.round(r.top), width: Math.floor(r.width), height: Math.floor(r.height) })), bottom };
}

/** Column counts allowed for n tiles. */
function colsFor(n) {
  if (n <= 1) return [1];
  if (n === 2) return [2];
  if (n === 4) return [2];
  return [2, 3];
}

/**
 * Best grid for n tiles of aspect (w/h) in a box. Returns { cols, rows, w, h } (tile size),
 * the largest tiles among the allowed column counts.
 */
export function planGrid(n, box, aspect, { cols: fixedCols, rows: fixedRows } = {}) {
  let best = null;
  for (const cols of fixedCols ? [fixedCols] : colsFor(n)) {
    const rows = fixedRows || Math.ceil(n / cols);
    const cw = (box.w - GAP * (cols - 1)) / cols, ch = (box.h - GAP * (rows - 1)) / rows;
    if (cw <= 0 || ch <= 0) continue;
    // The biggest tile of this aspect that fits a cell.
    let w = cw, h = cw / aspect;
    if (h > ch) { h = ch; w = ch * aspect; }
    if (!best || w * h > best.w * best.h) best = { cols, rows, w: Math.floor(w), h: Math.floor(h) };
  }
  return best || { cols: 1, rows: n, w: 0, h: 0 };
}

/**
 * Cell positions (left/top inside the box) for n tiles in a plan: rows top-down, the last row
 * centred when it is short; the whole grid centred horizontally and placed at the top.
 * cells (optional): explicit [{ col, row }] per tile (team columns).
 */
export function placeTiles(n, box, plan, cells) {
  const { cols, rows, w, h } = plan;
  const gridW = cols * w + (cols - 1) * GAP, gridH = rows * h + (rows - 1) * GAP;
  const x0 = box.x + (box.w - gridW) / 2, y0 = box.y + Math.max(0, (box.h - gridH) / 2 * (box.centerY ? 1 : 0));
  const out = [];
  for (let i = 0; i < n; i++) {
    const c = cells?.[i];
    const row = c ? c.row : Math.floor(i / cols), col = c ? c.col : i % cols;
    const inRow = c ? cols : (row === rows - 1 ? n - row * cols : cols);
    const shift = c ? 0 : (cols - inRow) * (w + GAP) / 2;
    out.push({ left: Math.round(x0 + shift + col * (w + GAP)), top: Math.round(y0 + row * (h + GAP)), width: w, height: h });
  }
  return { tiles: out, bottom: y0 + gridH, right: x0 + gridW };
}

/** The cameras' shape: the most common aspect among playing videos, else a sensible default. */
export function cameraAspect(videos, fallbackPortrait) {
  const seen = new Map();
  for (const v of videos) {
    if (!v.videoWidth || !v.videoHeight) continue;
    const a = Math.round((v.videoWidth / v.videoHeight) * 20) / 20;
    seen.set(a, (seen.get(a) || 0) + 1);
  }
  if (!seen.size) return fallbackPortrait ? 3 / 4 : 16 / 9;
  return [...seen.entries()].sort((x, y) => y[1] - x[1])[0][0];
}

/**
 * Lays out the stage. stage: the .stage element (position: relative, the size of the room).
 * tiles: the participant tiles in order; bench: tiles of people on stage but not battling
 * (shown small along the bottom of the free area). reserve: elements whose area the tiles
 * must avoid { top: [els], bottom: [els], right: [els], chat }.
 * team: { cols, cells } for a team battle. Returns { free: px left below the grid, chatW: px of
 * the chat column on wide screens (0 on tall ones) }.
 */
export function layoutStage(stage, tiles, { bench = [], reserve = {}, team = null, layout = 'auto', battle = false } = {}) {
  const S = stage.getBoundingClientRect();
  if (!S.width || !S.height) return { free: 0, chatW: 0 };
  const below = (els, edge) => Math.max(0, ...els.filter(Boolean).map(e => { const r = e.getBoundingClientRect(); return r.height ? edge(r) : 0; }));
  const top = below(reserve.top || [], r => r.bottom - S.top) + 6;
  const bottom = below(reserve.bottom || [], r => S.bottom - r.top) + 6;
  const right = below(reserve.right || [], r => S.right - r.left) + 6;
  const portrait = S.height > S.width * 1.1;
  // Wide screens: the chat gets its own column on the left. Tall screens: it goes below the grid.
  const chatW = !portrait && reserve.chat ? Math.floor(Math.min(360, S.width * 0.3)) : 0;
  const chatH = portrait && reserve.chat ? Math.min(150, S.height * 0.2) : 0;
  const benchH = bench.length ? Math.min(96, Math.max(64, S.height * 0.11)) : 0;
  const box = { x: (chatW ? 16 : 6) + chatW, y: top, w: S.width - (chatW ? 22 : 12) - chatW - right, h: S.height - top - bottom - chatH - (benchH ? benchH + GAP : 0), centerY: !portrait };
  const videos = [...tiles, ...bench].map(t => t.querySelector('video')).filter(Boolean);
  const aspect = cameraAspect(videos, portrait);
  // Co-hosting (no battle): each camera gets a panel of its own exact shape, so the picture
  // fills it with no black bars, and a laptop camera among phones isn't shrunk into a phone's
  // shape. A battle keeps one shape for everyone (its team columns), as before.
  const aspects = battle || team ? null : tiles.map(t => ownAspect(t.querySelector('video')) || aspect);
  const { tiles: rects, bottom: gridBottom } = arrange(tiles.length, box, aspect, { layout, team, aspects });
  tiles.forEach((t, i) => { Object.assign(t.style, px(rects[i])); sizeClass(t, battle ? null : rects[i]); });
  let freeTop = gridBottom;
  if (bench.length) {
    const bw = Math.min(Math.floor(benchH * aspect), Math.floor((box.w - GAP * (bench.length - 1)) / bench.length));
    const bh = Math.floor(bw / aspect);
    const total = bench.length * bw + (bench.length - 1) * GAP;
    const x0 = box.x + (box.w - total) / 2, y0 = gridBottom + GAP;
    bench.forEach((t, i) => Object.assign(t.style, px({ left: x0 + i * (bw + GAP), top: y0, width: bw, height: bh })));
    freeTop = y0 + bh;
  }
  // freeTop / right: where the space below the cameras starts and how much the rail takes, for
  // panels that must not cover anyone (the battle results).
  return { free: Math.max(0, S.height - bottom - freeTop), chatW: Math.floor(chatW), freeTop: Math.round(freeTop), right: Math.round(right), left: Math.round(box.x), box, aspect };
}
/** A camera's own shape (w/h) from its video, once its size is known. */
const ownAspect = v => (v?.videoWidth && v.videoHeight ? Math.round((v.videoWidth / v.videoHeight) * 1000) / 1000 : 0);
/* Badges and buttons on a camera shrink with it (styles in legends.css), so on small cameras
   they stay in the corners, above and below the face, instead of reaching across it. */
function sizeClass(t, r) {
  const thumb = !!r && (r.height < 56 || r.width < 44);
  const xs = !!r && !thumb && (r.height < 125 || r.width < 72), sm = !!r && !thumb && !xs && (r.height < 180 || r.width < 110);
  t.classList.toggle('tl-thumb', thumb); t.classList.toggle('tl-xs', xs); t.classList.toggle('tl-sm', sm);
  t.classList.toggle('tl-wide', !!r && r.width >= r.height);
}
const px = r => ({ left: `${Math.round(r.left)}px`, top: `${Math.round(r.top)}px`, width: `${Math.round(r.width)}px`, height: `${Math.round(r.height)}px` });

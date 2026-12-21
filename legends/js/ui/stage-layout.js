/**
 * stage-layout.js — fits 2–6 camera tiles inside the part of the live screen that nothing
 * covers: below the top bar (and a battle's score bar), above the bottom bar, left of the
 * button rail and, on wide screens, right of the chat. Each tile keeps the cameras' aspect
 * ratio and the video inside it is shown whole (object-fit: contain), so no face or camera
 * window is cut off. Recomputed when people join or leave, the screen turns or resizes, or a
 * camera's size becomes known.
 *
 * Layouts (spec): 2 side by side · 3 in a row or 2 + 1 · 4 as 2×2 · 5 as 3 + 2 or 2 + 2 + 1 ·
 * 6 as 3×2 or 2×3 — whichever gives the biggest tiles on this screen. A team battle puts each
 * team in its own column (cols = teams), a free-for-all uses the normal grid.
 */
const GAP = 4;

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
export function layoutStage(stage, tiles, { bench = [], reserve = {}, team = null } = {}) {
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
  const plan = team ? planGrid(tiles.length, box, aspect, { cols: team.cols, rows: team.rows }) : planGrid(tiles.length, box, aspect);
  const { tiles: rects, bottom: gridBottom } = placeTiles(tiles.length, box, plan, team?.cells);
  tiles.forEach((t, i) => Object.assign(t.style, px(rects[i])));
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
  return { free: Math.max(0, S.height - bottom - freeTop), chatW: Math.floor(chatW), freeTop: Math.round(freeTop), right: Math.round(right), left: Math.round(box.x) };
}
const px = r => ({ left: `${Math.round(r.left)}px`, top: `${Math.round(r.top)}px`, width: `${Math.round(r.width)}px`, height: `${Math.round(r.height)}px` });

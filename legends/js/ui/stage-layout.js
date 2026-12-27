/**
 * stage-layout.js — the co-host video stage: 2–9 cameras in boxes split by thin black
 * dividers, laid out like a phone live.
 *
 *   • Phone held upright, tablet: the stage spans the screen's full width, right below the top
 *     bar (and a battle's score bar). The chat and the buttons sit below it, never on a camera.
 *   • Wide screen (desktop, a phone turned sideways): the stage sits between the chat column on
 *     the left and the button column on the right, centred.
 *
 * Every picture fills its box (object-fit: cover), placed a little above the middle so faces and
 * upper bodies stay in view; the host can move each person's picture (room.framing). A camera
 * whose shape is far from its box's (a laptop webcam in a phone-shaped box, a phone in a tall
 * narrow box) would lose too much that way, so it is shown whole (contain) over a blurred copy of
 * itself: nobody's head or shoulders are cut off, and no box shows empty black bars.
 *
 * Layouts (the host picks one, everyone sees it): Auto · Side by side · Two columns · Three
 * columns · Large host · Equal grid · Spotlight. A host vs host battle has its own layouts
 * (BATTLE_LAYOUTS, also picked by the host): Side by side · Top & bottom · Leader big · Me big ·
 * Opponent big · Face-off · Widescreen. Stage battles use the same stage: one team per column
 * (1v1, 2v2) or per row (3v3 on a phone), whichever shows everyone bigger; a free-for-all uses
 * the Auto grid. People on stage who aren't battling sit small along the bottom (the bench).
 * Recomputed when people join or leave, the screen turns or resizes, or a camera's size changes.
 */
import { isLight } from '../core/adaptive.js';
export const DIVIDER = 2; // px between two boxes
const TEAM_DIVIDER = 4; // px between two teams
/** Where a filled picture sits in its box (object-position, %): centred, a little above the middle. */
export const FOCUS = { x: 50, y: 35 };
// A picture fills its box when the crop keeps at least 60% of its height (what goes is below the
// chest and a little above the head) and, for a phone held upright, 80% of its width: its sides
// are where the shoulders are. A wide camera's people sit in its middle: 60% of its width will do.
const COVER_MIN = 0.6, COVER_MIN_SIDES = 0.8;
const PHONE = 9 / 16; // a phone held upright: the usual camera here
const WIDE_MAX = 1.3; // wide screens: a box at most this much wider than the cameras' shape

/**
 * Camera layouts the host can pick (synced to everyone through the room's `layout` field).
 * With more people than a layout is drawn for, rows are added: nobody is ever dropped.
 */
export const LAYOUTS = [
  { key: 'auto', label: 'Auto', hint: 'The biggest boxes for everyone on stage' },
  { key: 'side', label: 'Side by side', hint: 'Everyone in one row of equal boxes (two rows from seven people on a phone)' },
  { key: 'grid2', label: 'Two columns', hint: 'Two boxes a row, the rows filling the width' },
  { key: 'grid3', label: 'Three columns', hint: 'Up to three boxes a row, the rows filling the width' },
  { key: 'host', label: 'Large host', hint: 'The host big, the guests smaller beside them' },
  { key: 'grid', label: 'Equal grid', hint: 'Everyone in boxes of one size' },
  { key: 'spotlight', label: 'Spotlight', hint: 'One person big, everyone else small below' },
];
// Layouts of the earlier picker, still stored in some rooms: shown as their closest new one.
const LEGACY = { stack: 'auto', three: 'grid3', grid4: 'grid2', grid6: 'grid3' };
export const layoutKey = k => (LAYOUTS.some(l => l.key === k) ? k : LEGACY[k] || 'auto');

/**
 * Host vs host battle layouts: this live's host and the other live's host (in that order),
 * synced to everyone on this live through the room's `battleLayout`. Pictures are never
 * stretched: each box shows its camera filled (cropped a little) or whole over a blurred copy
 * of itself, as everywhere on the stage.
 */
export const BATTLE_LAYOUTS = [
  { key: 'split', label: 'Side by side', hint: 'Both hosts in equal boxes, side by side' },
  { key: 'stack', label: 'Top & bottom', hint: 'One host above the other, each the full width' },
  { key: 'leader', label: 'Leader big', hint: 'Whoever is ahead gets the bigger box' },
  { key: 'pip-me', label: 'Me big', hint: 'This live\'s host big, the opponent in a corner' },
  { key: 'pip-them', label: 'Opponent big', hint: 'The opponent big, this live\'s host in a corner' },
  { key: 'faceoff', label: 'Face-off', hint: 'Two square boxes, more room for the chat' },
  { key: 'cinema', label: 'Widescreen', hint: 'Wide boxes, for laptop and desktop cameras' },
];
export const battleLayoutKey = k => (BATTLE_LAYOUTS.some(l => l.key === k) ? k : 'split');

/**
 * Host vs Guests battle layouts (services/guest-battle.js): the 2–6 competitors in the host's
 * pick, synced to everyone on the live through the room's `guestLayout`. Each one is drawn by a
 * stage plan (plan), with the competitors in an order that suits it: Leader big puts whoever
 * leads first, Large host the host (only offered when the host battles), Featured and Champion
 * the competitor the host picks (room.guestSpot; by default the first, and for Champion the one
 * on the longest Host vs Guests winning streak). Anyone else on stage who isn't battling sits on
 * the bench below, as in every battle.
 *   host: where the host is while they only host: 'bench' (with the others, small, below),
 *     'none' (not shown: they run the battle unseen, and are still heard), 'float' (a small box
 *     over the middle of the competitors' lower edge, just above their names), 'top' (a box
 *     above them, centred), 'row' (a box like theirs, first in the row).
 *   fits(n, plays): offered for n competitors and whether the host battles; once one no longer
 *     fits (a competitor taken out), Auto is used.
 *   vs: a VS badge between the two boxes. spot: the host's pick ('featured': big; 'champion':
 *     gold border, crown and win streak). short: its name in the layout tray.
 * After Auto come the eight designs the host asked for, then the earlier ones.
 */
export const GUEST_LAYOUTS = [
  { key: 'auto', plan: 'auto', label: 'Auto', hint: 'The biggest boxes for every competitor' },
  { key: 'split', plan: 'side', label: 'Full-screen split', short: 'Split', host: 'none', vs: true, fits: n => n === 2, hint: 'Two big equal boxes, VS between them; you run the battle without a box' },
  { key: 'middle', plan: 'guest-middle', label: 'Host in the middle', short: 'Host middle', host: 'float', fits: (n, plays) => n === 2 && !plays, hint: 'Both competitors big, you in a small box between them' },
  { key: 'above', plan: 'guest-above', label: 'Host above', short: 'Host above', host: 'top', fits: (n, plays) => n <= 3 && !plays, hint: 'You above the battle, the competitors big below you' },
  { key: 'trio', plan: 'side', label: 'Three equal boxes', short: '3 equal', host: 'row', fits: (n, plays) => n === 2 && !plays, hint: 'You and both competitors in three equal boxes' },
  { key: 'champion', plan: 'side', label: 'Champion vs Challenger', short: 'Champion', host: 'none', vs: true, spot: 'champion', fits: n => n === 2, hint: 'The champion (longest winning streak, or your pick): gold border, crown and streak' },
  { key: 'grid4', plan: 'grid2', label: 'Four-guest grid', short: '2×2 grid', host: 'none', fits: n => n === 4, hint: 'Four equal boxes, two by two' },
  { key: 'arena', plan: 'arena', label: 'Five-guest arena', short: 'Arena', host: 'none', fits: n => n >= 5, hint: 'Three on top, the others centred below them' },
  { key: 'featured', plan: 'host-battle', label: 'Featured competitor', short: 'Featured', host: 'none', spot: 'featured', fits: n => n >= 2, hint: 'The competitor you pick big, the others smaller beside them' },
  { key: 'grid', plan: 'grid', label: 'Equal grid', hint: 'Every competitor in a box of one size' },
  { key: 'side', plan: 'side', label: 'Side by side', hint: 'All the competitors in one row' },
  { key: 'grid2', plan: 'grid2', label: 'Two columns', hint: 'Two competitors a row' },
  { key: 'grid3', plan: 'grid3', label: 'Three columns', hint: 'Up to three competitors a row' },
  { key: 'leader', plan: 'leader-battle', label: 'Leader big', hint: 'Whoever leads big, the others below' },
  { key: 'host', plan: 'host-battle', label: 'Large host', hint: 'You big, the guests beside or below you (when you battle)', hostOnly: true },
];
const guestLayout = k => GUEST_LAYOUTS.find(x => x.key === k);
/** Whether a layout is offered for n competitors (n unknown: any number) and whether the host battles. */
export const guestFits = (l, hostPlays, n = null) => !!l && (!l.hostOnly || hostPlays) && (!l.fits || n == null || l.fits(n, hostPlays));
/** The layout to use: the host's pick if it fits these competitors (Large host only while the host battles), else Auto. */
export const guestLayoutKey = (k, hostPlays = true, n = null) => (guestFits(guestLayout(k), hostPlays, n) ? k : 'auto');
export const guestPlan = k => guestLayout(k)?.plan || 'auto';
/** What a layout shows besides the competitors: where the host is while they only host, a VS badge, the host's pick. */
export const guestSpec = k => { const l = guestLayout(k) || GUEST_LAYOUTS[0]; return { host: l.host || 'bench', vs: !!l.vs, spot: l.spot || null }; };
const WIDESCREEN = 16 / 9;

/* ── Geometry: every plan returns { w, h, cells: [{ x, y, w, h }] } from its own top-left ── */

/** The share of a picture of shape fa (w/h) that stays in view when it fills a box of shape ba. */
export const coverShare = (ba, fa) => Math.min(ba / fa, fa / ba);
/** Whether a picture of shape fa fills a box of shape ba (cover), or is shown whole (contain). */
export const fills = (ba, fa) => (ba >= fa ? fa / ba >= COVER_MIN : ba / fa >= (fa < 1 ? COVER_MIN_SIDES : COVER_MIN));
/** How big a person looks in a w × h box (the picture's area on screen): what layouts compare. */
const shown = (w, h, a) => (fills(w / h, a) ? w * h : w * h * coverShare(w / h, a));

/** Rows of boxes; each row fills the width w, every row rh high. */
function rows(counts, w, rh, gap = () => DIVIDER) {
  const cells = [];
  let y = 0;
  counts.forEach((k, r) => {
    const cw = (w - DIVIDER * (k - 1)) / k;
    for (let i = 0; i < k; i++) cells.push({ x: i * (cw + DIVIDER), y, w: cw, h: rh });
    y += rh + (r < counts.length - 1 ? gap(r) : 0);
  });
  return { w, h: y, cells };
}

/** Rows that fill the width: their height comes from the narrowest box (the cameras' shape), capped by the room. */
function fillRows(counts, W, Hmax, a, wide) {
  const most = Math.max(...counts), n = counts.length;
  let cw = (W - DIVIDER * (most - 1)) / most;
  const rh = Math.max(1, Math.min(cw / a, (Hmax - DIVIDER * (n - 1)) / n));
  // Wide screens: keep boxes close to the cameras' shape (a narrower stage, centred) rather than flat.
  if (wide && cw / rh > a * WIDE_MAX) cw = rh * a * WIDE_MAX;
  return rows(counts, cw * most + DIVIDER * (most - 1), rh);
}

/* More than six on stage (lives through Cloudflare): people in one row would get slivers, so from
   there a row that can't give everyone ROW_MIN px becomes two. Up to six, one row as always. */
const ROW_MIN = 72;
const perRow = (n, W) => (n <= 6 || (W - DIVIDER * (n - 1)) / n >= ROW_MIN ? n : Math.ceil(n / 2));

/** n split into rows of at most `per`, the last row taking what is left. */
const chunk = (n, per) => Array.from({ length: Math.ceil(n / per) }, (_, i) => Math.min(per, n - i * per));

/** Boxes of one size; the column count that shows people biggest. A short last row is centred. */
function equalGrid(n, W, Hmax, a, wide) {
  let best = null;
  for (let c = 1; c <= n; c++) {
    const r = Math.ceil(n / c);
    let cw = (W - DIVIDER * (c - 1)) / c;
    const ch = Math.min(cw / a, (Hmax - DIVIDER * (r - 1)) / r);
    if (cw <= 0 || ch <= 0) continue;
    if (wide && cw / ch > a * WIDE_MAX) cw = ch * a * WIDE_MAX;
    const s = shown(cw, ch, a);
    if (!best || s > best.s * 1.01) best = { s, c, r, cw, ch };
  }
  if (!best) return rows([n], W, 1);
  const { c, r, cw, ch } = best, w = c * cw + DIVIDER * (c - 1), cells = [];
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / c), inRow = row === r - 1 ? n - row * c : c;
    const x0 = (w - (inRow * cw + DIVIDER * (inRow - 1))) / 2;
    cells.push({ x: x0 + (i % c) * (cw + DIVIDER), y: row * (ch + DIVIDER), w: cw, h: ch });
  }
  return { w, h: r * ch + DIVIDER * (r - 1), cells };
}

/* Large host: the host (first) in a big box on the left, the guests in a column beside it (two
   columns on a wide screen from 5 guests, on an upright one from 6). The host's box has the cameras' shape; the guests'
   boxes are a little wider (3:4 for phones), so small faces lose less. */
function largeHost(n, W, Hmax, a, wide) {
  const k = n - 1, gc = k >= (wide ? 5 : 6) ? 2 : 1, gr = Math.ceil(k / gc), ag = Math.min(1, a * 4 / 3);
  // The height at which the host's box has the cameras' shape and the guests' boxes are ag.
  let H = Math.min(Hmax, (W - gc * DIVIDER + gc * ag * (gr - 1) * DIVIDER / gr) / (a + gc * ag / gr));
  let gw = ag * (H - DIVIDER * (gr - 1)) / gr, hw;
  if (!wide) {
    // Full width: the guests' column stays between a fifth and two fifths of the screen.
    gw = Math.max(W * 0.2 / gc, Math.min(W * 0.38 / gc, gw));
    hw = W - gc * (gw + DIVIDER);
    H = Math.min(Hmax, Math.max(H, hw / a));
  } else {
    // Wide: the host's box keeps the cameras' shape and stays the biggest; the stage is centred.
    hw = Math.min(H * a, W - gc * (gw + DIVIDER));
    gw = Math.min(gw, hw * (gc === 1 ? 0.6 : 0.375));
  }
  const gh = (H - DIVIDER * (gr - 1)) / gr, cells = [{ x: 0, y: 0, w: hw, h: H }];
  chunk(k, gc).forEach((cnt, r) => {
    const cw = (gc * gw + (gc - 1) * DIVIDER - (cnt - 1) * DIVIDER) / cnt; // a short last row fills its width
    for (let i = 0; i < cnt; i++) cells.push({ x: hw + DIVIDER + i * (cw + DIVIDER), y: r * (gh + DIVIDER), w: cw, h: gh });
  });
  return { w: hw + gc * (gw + DIVIDER), h: H, cells };
}

/* Spotlight: one person (first) big on top, everyone else small in a row below it (two rows when
   there are too many for one). */
function spotlight(n, W, Hmax, a, wide) {
  const k = n - 1;
  const strips = (k <= 5 ? [k] : [k, Math.ceil(k / 2)]).map(per => {
    const slots = Math.max(per, 3), list = chunk(k, per);
    let sw = (W - DIVIDER * (slots - 1)) / slots;
    const sh = Math.min(sw / a, Hmax * (list.length > 1 ? 0.2 : 0.26));
    if (wide) sw = Math.min(sw, sh * a * WIDE_MAX);
    return { per, list, sw, sh };
  });
  const { per, list, sw, sh } = strips.reduce((x, y) => (Math.min(y.sw, y.sh) > Math.min(x.sw, x.sh) ? y : x));
  const below = list.length * (sh + DIVIDER), hb = Math.max(1, Math.min(Hmax - below, W / a));
  const bw = wide ? Math.min(W, hb * a * WIDE_MAX) : W;
  const strip = c => c * sw + (c - 1) * DIVIDER, w = Math.max(bw, strip(per));
  const cells = [{ x: (w - bw) / 2, y: 0, w: bw, h: hb }];
  list.forEach((c, r) => { for (let i = 0; i < c; i++) cells.push({ x: (w - strip(c)) / 2 + i * (sw + DIVIDER), y: hb + DIVIDER + r * (sh + DIVIDER), w: sw, h: sh }); });
  return { w, h: hb + below, cells };
}

/* Leader big / Large host in a Host vs Guests battle. Every competitor's box carries their place,
   taps and Flame and Gift buttons, which need room beside the face: on an upright screen where
   Spotlight's single row (or Large host's column) would make the others' boxes narrower than
   96 px (five others on a phone), the big box stays on top and the others go in rows of up to
   three below it, all the same size (a short last row centred). On a wide screen, see below.
   Where even that leaves them too
   short for a face, a name and the buttons (six battling on a small phone), the boxes are the
   same size as in Auto, the leader (or the host) first. Otherwise as Spotlight / Large host. */
function battleSpot(n, W, Hmax, a, wide, host) {
  const k = n - 1, base = () => (host ? largeHost(n, W, Hmax, a, wide) : spotlight(n, W, Hmax, a, wide));
  if (k < 4) return base();
  if (wide) {
    // A wide screen keeps Spotlight's row below the leader, unless its boxes get too small for
    // a face, a name and the buttons (a short stage: the host's own screen with the layout tray
    // open): then the others go beside the leader in two columns, as in Large host.
    const p = base(), small = q => Math.min(...q.cells.slice(1).map(c => c.w * c.h));
    if (host || p.cells.slice(1).every(c => c.w >= 96 && c.h >= 120)) return p;
    const q = largeHost(n, W, Hmax, a, wide);
    return small(q) > small(p) ? q : p;
  }
  if (!host && (W - DIVIDER * (Math.max(k, 3) - 1)) / Math.max(k, 3) >= 96) return base();
  const per = 3, rowsN = Math.ceil(k / per), sw = (W - DIVIDER * (per - 1)) / per;
  // The others keep the cameras' shape, up to half the height; the big box gets the rest.
  const sh = Math.max(1, Math.min(sw / a, (Hmax * 0.5 - DIVIDER * (rowsN - 1)) / rowsN));
  if (sh < 90) return auto(n, W, Hmax, a, wide);
  const hb = Math.max(1, Math.min(Hmax - rowsN * (sh + DIVIDER), W / a));
  const cells = [{ x: 0, y: 0, w: W, h: hb }];
  chunk(k, per).forEach((cnt, r) => {
    const x0 = (W - (cnt * sw + DIVIDER * (cnt - 1))) / 2;
    for (let i = 0; i < cnt; i++) cells.push({ x: x0 + i * (sw + DIVIDER), y: hb + DIVIDER + r * (sh + DIVIDER), w: sw, h: sh });
  });
  return { w: W, h: hb + rowsN * (sh + DIVIDER), cells };
}

/* Five-guest arena: rows of three boxes of one size, a short last row centred (5: three on top,
   two below them; 6: three and three). */
function arena(n, W, Hmax, a, wide) {
  const per = Math.min(3, n), r = Math.ceil(n / per);
  let cw = (W - DIVIDER * (per - 1)) / per;
  const ch = Math.max(1, Math.min(cw / a, (Hmax - DIVIDER * (r - 1)) / r));
  if (wide && cw / ch > a * WIDE_MAX) cw = ch * a * WIDE_MAX;
  const w = per * cw + DIVIDER * (per - 1), cells = [];
  chunk(n, per).forEach((cnt, row) => {
    const x0 = (w - (cnt * cw + DIVIDER * (cnt - 1))) / 2;
    for (let i = 0; i < cnt; i++) cells.push({ x: x0 + i * (cw + DIVIDER), y: row * (ch + DIVIDER), w: cw, h: ch });
  });
  return { w, h: r * ch + DIVIDER * (r - 1), cells };
}
/* The host's own box in a Host vs Guests layout while they only host (the last of the n boxes):
   upright (3:4) for a phone held upright, the cameras' shape (up to 4:3) for wider ones. */
const hostShape = a => (a < 1 ? 0.75 : Math.min(a, 4 / 3));
const HOST_MIN = 96; // the shortest host box whose name label stays below the shoulders (legends.css .tl-xs)
/* Host in the middle: the competitors side by side, each as big as in one row, and the host in a
   small box over the middle of their lower edge, just above their names (name heights as in
   legends.css): it covers only the inner edge of each competitor's box, never a face or a name. */
function hostMiddle(n, W, Hmax, a, wide) {
  const p = fillRows([n - 1], W, Hmax, a, wide), c = p.cells[0];
  const nameRow = c.h < 125 || c.w < 80 ? 23 : c.h < 190 || c.w < 120 ? 29 : 38, ha = hostShape(a);
  let hw = Math.max(72, Math.min(150, p.w * 0.22)), hh = hw / ha;
  // Up to 40% of their height; at least HOST_MIN tall (its own name stays below its shoulders).
  if (hh > c.h * 0.4) { hh = Math.min(Math.max(c.h * 0.4, HOST_MIN), c.h - nameRow - 32); hw = hh * ha; }
  p.cells.push({ x: (p.w - hw) / 2, y: c.h - nameRow - hh, w: hw, h: hh, z: 2, float: true });
  return p;
}
/* Host above: the host in a box above the competitors, centred; the competitors below in one row
   of equal boxes, as big as the rest of the room lets them be. */
function hostAbove(n, W, Hmax, a, wide) {
  // 28% of the height, from HOST_MIN to 200 px, leaving the competitors at least 64 px.
  const hh = Math.max(48, Math.min(Math.max(HOST_MIN, Math.min(200, Hmax * 0.28)), Hmax - DIVIDER - 64));
  const row = fillRows([n - 1], W, Math.max(40, Hmax - hh - DIVIDER), a, wide);
  const hw = Math.min(hh * hostShape(a), row.w * 0.6), w = Math.max(row.w, hw);
  const cells = row.cells.map(c => ({ ...c, x: c.x + (w - row.w) / 2, y: c.y + hh + DIVIDER }));
  cells.push({ x: (w - hw) / 2, y: 0, w: hw, h: hh });
  return { w, h: hh + DIVIDER + row.h, cells };
}

/* A battle between teams: one team per column, or per row; whichever shows people bigger
   (teams in columns when it's a tie, like the score bar). A 1 vs 1 is always side by side, and
   so is any battle whose grid is the same either way (2 vs 2: 2 × 2). sizes: people per team. */
function teamPlan(sizes, W, Hmax, a, wide) {
  const t = sizes.length, m = Math.max(...sizes), plans = [];
  for (const byCol of m === 1 || m === t ? [true] : [true, false]) {
    const across = byCol ? t : m, down = byCol ? m : t;
    const gx = byCol ? TEAM_DIVIDER : DIVIDER, gy = byCol ? DIVIDER : TEAM_DIVIDER;
    let cw = (W - gx * (across - 1)) / across;
    const ch = Math.min(cw / a, (Hmax - gy * (down - 1)) / down);
    if (cw <= 0 || ch <= 0) continue;
    if (wide && cw / ch > a * WIDE_MAX) cw = ch * a * WIDE_MAX;
    const w = across * cw + gx * (across - 1), h = down * ch + gy * (down - 1), cells = [];
    sizes.forEach((size, team) => {
      for (let i = 0; i < size; i++) {
        // A smaller team is centred along its column / row.
        const off = (m - size) * ((byCol ? ch : cw) + (byCol ? gy : gx)) / 2;
        cells.push(byCol ? { x: team * (cw + gx), y: off + i * (ch + gy), w: cw, h: ch } : { x: off + i * (cw + gx), y: team * (ch + gy), w: cw, h: ch });
      }
    });
    plans.push({ s: shown(cw, ch, a), w, h, cells, byCol });
  }
  if (!plans.length) return rows([sizes.reduce((x, y) => x + y, 0)], W, 1);
  return plans.reduce((x, y) => (y.s > x.s * 1.01 ? y : x));
}

/* A host vs host battle (two boxes: this live's host, then the opponent). lead: 0 (this live's
   host is ahead), 1 (the opponent is) or null, for Leader big. A corner box gets z: 2. */
function duelPlan(key, W, Hmax, a, wide, lead) {
  const G = TEAM_DIVIDER;
  const pair = (w0, w1, h) => ({ w: w0 + G + w1, h, cells: [{ x: 0, y: 0, w: w0, h }, { x: w0 + G, y: 0, w: w1, h }] });
  switch (battleLayoutKey(key)) {
    case 'stack': {
      let cw = W;
      const ch = Math.max(1, Math.min((Hmax - G) / 2, cw / Math.min(a, 1)));
      if (wide && cw / ch > a * WIDE_MAX) cw = ch * a * WIDE_MAX;
      return { w: cw, h: 2 * ch + G, cells: [{ x: 0, y: 0, w: cw, h: ch }, { x: 0, y: ch + G, w: cw, h: ch }] };
    }
    case 'leader': {
      const f = lead === 0 ? 0.62 : lead === 1 ? 0.38 : 0.5;
      let big = (W - G) * Math.max(f, 1 - f);
      const ch = Math.max(1, Math.min(Hmax, big / a));
      if (wide && big / ch > a * WIDE_MAX) big = ch * a * WIDE_MAX;
      const small = big * Math.min(f, 1 - f) / Math.max(f, 1 - f);
      return lead === 1 ? pair(small, big, ch) : pair(big, small, ch);
    }
    case 'pip-me': case 'pip-them': {
      let bw = W;
      const bh = Math.max(1, Math.min(Hmax, W / Math.min(a, 1)));
      if (wide && bw / bh > a * WIDE_MAX) bw = bh * a * WIDE_MAX;
      // The corner box: under a third of the big one's width (a centred face spans its middle
      // third or so, so the corner stays beside it), the cameras' shape, at the top on the right.
      const sw = Math.max(Math.min(96, bw * 0.3), Math.min(bw * 0.28, 170)), sh = Math.min(sw / a, bh * 0.42), m = Math.round(Math.max(6, bw * 0.025));
      // Too small for a face and its buttons (a small phone): the two side by side instead, the
      // big one 62% of the width; this live's host stays on the left.
      if (sw < 110 || sh < 150) {
        let big = (W - G) * 0.62;
        const ch = Math.max(1, Math.min(Hmax, big / a));
        if (wide && big / ch > a * WIDE_MAX) big = ch * a * WIDE_MAX;
        const small = big * 0.38 / 0.62;
        return key === 'pip-me' ? pair(big, small, ch) : pair(small, big, ch);
      }
      const bigCell = { x: 0, y: 0, w: bw, h: bh }, corner = { x: bw - sw - m, y: m, w: sw, h: sh, z: 2 };
      return { w: bw, h: bh, cells: key === 'pip-me' ? [bigCell, corner] : [corner, bigCell] };
    }
    case 'faceoff': {
      const side = Math.max(1, Math.min((W - G) / 2, Hmax));
      return pair(side, side, side);
    }
    case 'cinema': {
      if (wide) {
        let cw = (W - G) / 2, ch = cw / WIDESCREEN;
        if (ch > Hmax) { ch = Hmax; cw = ch * WIDESCREEN; }
        return pair(cw, cw, ch);
      }
      let cw = W, ch = W / WIDESCREEN;
      if (2 * ch + G > Hmax) { ch = Math.max(1, (Hmax - G) / 2); cw = ch * WIDESCREEN; }
      return { w: cw, h: 2 * ch + G, cells: [{ x: 0, y: 0, w: cw, h: ch }, { x: 0, y: ch + G, w: cw, h: ch }] };
    }
    default: { // split: like a 1 vs 1 stage battle
      let cw = (W - G) / 2;
      const ch = Math.max(1, Math.min(cw / a, Hmax));
      if (wide && cw / ch > a * WIDE_MAX) cw = ch * a * WIDE_MAX;
      return pair(cw, cw, ch);
    }
  }
}

/** Auto: the layout that shows the smallest face biggest (then: no empty space, fewer rows). */
function auto(n, W, Hmax, a, wide) {
  const smallest = p => Math.min(...p.cells.map(c => shown(c.w, c.h, a)));
  const plans = [fillRows([n], W, Hmax, a, wide), fillRows(chunk(n, 2), W, Hmax, a, wide), fillRows(chunk(n, 3), W, Hmax, a, wide), equalGrid(n, W, Hmax, a, wide)];
  const best = plans.reduce((x, y) => (smallest(y) > smallest(x) * 1.01 ? y : x));
  // Nine: three by three, unless that makes people much smaller (a phone lying down).
  return n === 9 && smallest(plans[2]) >= smallest(best) * 0.7 ? plans[2] : best;
}

/**
 * Where n boxes go in a W × Hmax area. layout: a LAYOUTS key; team: people per team in a team
 * battle (the people come grouped by team); duel: { layout: a BATTLE_LAYOUTS key, lead } for a
 * host vs host battle; a: the cameras' shape (w/h); wide: a wide screen.
 */
export function plan(n, W, Hmax, a = PHONE, { layout = 'auto', team = null, wide = false, duel = null } = {}) {
  if (n <= 1) return { w: W, h: Hmax, cells: [{ x: 0, y: 0, w: W, h: Hmax }] };
  if (duel && n === 2) return duelPlan(duel.layout, W, Hmax, a, wide, duel.lead ?? null);
  if (team && team.length >= 2) return teamPlan(team, W, Hmax, a, wide);
  // Host vs Guests (GUEST_LAYOUTS): Leader big and Large host with room for each competitor's buttons.
  if (layout === 'leader-battle' || layout === 'host-battle') return battleSpot(n, W, Hmax, a, wide, layout === 'host-battle');
  if (layout === 'arena') return arena(n, W, Hmax, a, wide);
  if (layout === 'guest-middle') return hostMiddle(n, W, Hmax, a, wide);
  if (layout === 'guest-above') return hostAbove(n, W, Hmax, a, wide);
  switch (layoutKey(layout)) {
    case 'side': return fillRows(chunk(n, perRow(n, W)), W, Hmax, a, wide);
    // (more than six on a low screen: three a row, or the boxes would be slivers)
    case 'grid2': return fillRows(chunk(n, n > 6 && Hmax / Math.ceil(n / 2) < 56 ? 3 : 2), W, Hmax, a, wide);
    case 'grid3': return fillRows(chunk(n, 3), W, Hmax, a, wide);
    case 'host': return largeHost(n, W, Hmax, a, wide);
    case 'grid': return equalGrid(n, W, Hmax, a, wide);
    case 'spotlight': return spotlight(n, W, Hmax, a, wide);
    default: return auto(n, W, Hmax, a, wide);
  }
}

/** Box rectangles for n boxes in a box { x, y, w, h } (the layout picker's drawings). */
export function arrange(n, box, aspect = PHONE, { layout = 'auto', team = null, duel = null, wide = box.w > box.h * 1.1 } = {}) {
  const p = plan(n, box.w, box.h, aspect, { layout, team, wide, duel });
  const x0 = box.x + (box.w - p.w) / 2, y0 = box.y + (wide ? Math.max(0, (box.h - p.h) / 2) : 0);
  return { tiles: p.cells.map(c => ({ ...snap({ left: x0 + c.x, top: y0 + c.y, width: c.w, height: c.h }), z: c.z || 0 })), bottom: y0 + p.h, right: x0 + p.w };
}
/* Whole pixels that still leave the dividers: edges are rounded, not sizes. */
const snap = r => { const left = Math.round(r.left), top = Math.round(r.top); return { left, top, width: Math.round(r.left + r.width) - left, height: Math.round(r.top + r.height) - top }; };

/** The cameras' shape: the most common among playing videos (on a tie, the most upright one:
    phones held upright come first), else a phone held upright. */
export function cameraAspect(videos) {
  const seen = new Map();
  for (const v of videos) {
    if (!v?.videoWidth || !v.videoHeight) continue;
    const a = Math.round((v.videoWidth / v.videoHeight) * 20) / 20;
    seen.set(a, (seen.get(a) || 0) + 1);
  }
  if (!seen.size) return PHONE;
  const top = [...seen.entries()].sort((x, y) => y[1] - x[1] || x[0] - y[0])[0][0];
  return Math.max(PHONE, Math.min(16 / 9, top));
}

/**
 * Lays out the stage. stage: the .stage element (the size of the room). tiles: the main boxes in
 * order; bench: people on stage who aren't battling (small, below). reserve: what the boxes must
 * avoid { top: [els] (top bar, score bar), bottom: [els] (bottom bar, buttons, picker),
 * right: [els] (button column, wide screens only), chat (true: keep room for it) }. team: people
 * per team in a team battle. duel: { layout, lead } for a host vs host battle (BATTLE_LAYOUTS).
 * sides: in a host vs host battle, how many of the bench are this live's own (on the left, under
 * their host; the other live's on the right). framing: uid → { x, y } picture positions set by the host.
 * Returns where the stage ended up, for the chat and the panels around it.
 */
export function layoutStage(stage, tiles, { bench = [], sides = null, reserve = {}, team = null, layout = 'auto', duel = null, framing = {}, vs = null } = {}) {
  const S = stage.getBoundingClientRect();
  if (!S.width || !S.height) return null;
  const edge = (els, f) => Math.max(0, ...els.filter(Boolean).map(e => { const r = e.getBoundingClientRect(); return r.height && r.width ? f(r) : 0; }));
  const wide = S.width > S.height * 1.1;
  const top = edge(reserve.top || [], r => r.bottom - S.top) + 4;
  const bottom = edge(reserve.bottom || [], r => S.bottom - r.top) + 4;
  const right = wide ? edge(reserve.right || [], r => S.right - r.left) + 8 : 0;
  // Wide screens: the chat gets a column on the left. Upright screens: it goes below the stage.
  const chatW = wide && reserve.chat ? Math.floor(Math.min(360, S.width * 0.3)) : 0;
  const chatH = !wide && reserve.chat ? Math.round(Math.max(80, Math.min(150, S.height * 0.13))) : 0;
  const rowH = Math.round(Math.min(96, Math.max(60, S.height * 0.1)));
  const most = sides == null ? 0 : Math.max(sides, bench.length - sides);
  // Three or four guests a side on an upright phone: two rows of bigger boxes, if the hosts keep enough room.
  const two = most > 2 && !wide && S.width / 2 / most < 64 && S.height - top - bottom - chatH - 2 * (rowH + DIVIDER) >= 200;
  const benchH = bench.length ? (two ? 2 * rowH + DIVIDER : rowH) : 0;
  const box = wide
    ? { x: chatW + 16, y: top, w: S.width - chatW - 16 - right, h: S.height - top - bottom - (benchH ? benchH + DIVIDER : 0) }
    : { x: 0, y: top, w: S.width, h: S.height - top - bottom - chatH - (benchH ? benchH + DIVIDER : 0) };
  const videos = [...tiles, ...bench].map(t => mainVideo(t));
  const aspect = cameraAspect(videos);
  const p = plan(tiles.length, box.w, Math.max(40, box.h), aspect, { layout, team, wide, duel });
  const x0 = box.x + (box.w - p.w) / 2, y0 = box.y + (wide ? Math.max(0, (box.h - p.h) / 2) : 0);
  // What sits over the boxes (a floating host box, the VS badge): each box's buttons keep clear of it.
  const vsBox = vs ? vsSpot(p.cells) : null;
  const over = [...p.cells.filter(c => c.float), ...(vsBox ? [vsBox] : [])];
  tiles.forEach((t, i) => {
    const c = p.cells[i];
    const avoid = over.filter(o => o !== c && o.x < c.x + c.w && o.x + o.w > c.x && o.y < c.y + c.h && o.y + o.h > c.y)
      .map(o => ({ x0: o.x - c.x, y0: o.y - c.y, x1: o.x + o.w - c.x, y1: o.y + o.h - c.y }));
    place(t, snap({ left: x0 + c.x, top: y0 + c.y, width: c.w, height: c.h }), aspect, framing, c, avoid);
  });
  if (vs) {
    vs.hidden = !vsBox;
    if (vsBox) Object.assign(vs.style, { left: `${Math.round(x0 + vsBox.x)}px`, top: `${Math.round(y0 + vsBox.y)}px`, width: `${Math.round(vsBox.w)}px`, height: `${Math.round(vsBox.h)}px`, fontSize: `${Math.round(vsBox.w * 0.36)}px` });
  }
  let end = y0 + p.h;
  if (bench.length && sides != null) end = placeSides(box, p.w, end + DIVIDER, rowH, two ? 2 : 1);
  else if (bench.length) {
    let bw = benchH * aspect;
    bw = Math.min(bw, (box.w - DIVIDER * (bench.length - 1)) / bench.length);
    const bh = Math.min(benchH, bw / aspect), total = bench.length * bw + (bench.length - 1) * DIVIDER;
    const bx = box.x + (box.w - total) / 2, by = end + DIVIDER;
    bench.forEach((t, i) => place(t, snap({ left: bx + i * (bw + DIVIDER), top: by, width: bw, height: bh }), aspect, framing, { w: bw, h: bh }));
    end = by + bh;
  }
  /* A battle's guests: each side centred under its own half. Boxes a little wider than an upright camera, so faces are
     bigger, but only as wide as leaves the shoulders above the name (battleFocusY: head to shoulders is 0.46 of the picture). */
  function placeSides(area, stageW, y, rh, nRows) {
    const per = Math.max(1, Math.ceil(most / nRows)), ratio = aspect < 1 ? Math.max(aspect, 0.88) : aspect;
    const room = (area.w - TEAM_DIVIDER) / 2, bw = Math.min(rh * ratio, aspect < 1 ? Math.max(rh * aspect, ((rh - 26) / 0.46) * aspect) : Infinity, (room - DIVIDER * (per - 1)) / per), bh = Math.min(rh, bw / Math.min(aspect, 1));
    const need = per * bw + (per - 1) * DIVIDER, half = Math.min(room, Math.max(need, (stageW - TEAM_DIVIDER) / 2)), mid = area.x + area.w / 2;
    let low = y;
    [bench.slice(0, sides), bench.slice(sides)].forEach((side, k) => {
      const x0 = k ? mid + TEAM_DIVIDER / 2 : mid - TEAM_DIVIDER / 2 - half;
      side.forEach((t, i) => {
        const r = Math.floor(i / per), inRow = Math.min(per, side.length - r * per), left = x0 + (half - (inRow * bw + (inRow - 1) * DIVIDER)) / 2;
        place(t, snap({ left: left + (i % per) * (bw + DIVIDER), top: y + r * (bh + DIVIDER), width: bw, height: bh }), aspect, framing, { w: bw, h: bh });
        low = Math.max(low, y + r * (bh + DIVIDER) + bh);
      });
    });
    return low;
  }
  stage.style.setProperty('--stage-top', `${Math.round(y0)}px`);
  stage.style.setProperty('--stage-bottom', `${Math.round(end)}px`);
  return {
    wide, box, aspect, right: Math.round(right), left: Math.round(box.x), chatW,
    stage: { left: Math.round(x0), top: Math.round(y0), width: Math.round(p.w), height: Math.round(end - y0) },
    // Where the space below the cameras starts, and how much of it there is (chat, battle results).
    freeTop: Math.round(end), free: Math.max(0, Math.round(S.height - bottom - end)),
  };
}

/* The VS badge: on the divider between the first two boxes when they are side by side, halfway
   down; smaller on small boxes, none on the smallest. */
function vsSpot(cells) {
  const [a, b] = cells;
  if (!a || !b || a.z || b.z || Math.abs(a.y - b.y) > 1 || Math.abs(a.h - b.h) > 1 || b.x < a.x + a.w - 1 || b.x > a.x + a.w + 8) return null;
  const w = Math.min(a.w, b.w);
  if (a.h < 125 || w < 80) return null;
  const d = a.h < 190 || w < 120 ? 32 : 42;
  return { x: (a.x + a.w + b.x) / 2 - d / 2, y: a.y + a.h / 2 - d / 2, w: d, h: d };
}

/** A box's main picture (not the blurred copy behind it). */
const mainVideo = t => t.querySelector(':scope > video:not(.tl-blur)');
/** A camera's own shape (w/h), once its size is known. */
const ownAspect = v => (v?.videoWidth && v.videoHeight ? v.videoWidth / v.videoHeight : 0);

/* One box: its place r (whole pixels), how its picture fills it, and its badges' size. Those two
   are decided on the layout's own cell c, before rounding: boxes of one size in a layout come out
   alike, even where rounding leaves one a pixel wider than the box beside it. */
function place(t, r, aspect, framing, c = { w: r.width, h: r.height }, avoid = []) {
  Object.assign(t.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, zIndex: c.z ? String(c.z) : '' });
  t.classList.toggle('tl-corner', !!c.z && !c.float); // a box over a corner of another (battle layouts Me big / Opponent big)
  t.classList.toggle('tl-float', !!c.float); // the host's small box over two competitors (Host in the middle)
  const v = mainVideo(t), fa = ownAspect(v) || aspect;
  const fill = fills(c.w / c.h, fa);
  t.dataset.fit = fill ? 'cover' : 'contain';
  const f = framing?.[t.dataset.seat];
  const fx = f ? f.x : FOCUS.x, fy = f ? f.y : fill ? battleFocusY(t, c.w, c.h, fa) : FOCUS.y;
  t.style.setProperty('--fx', `${fx}%`);
  t.style.setProperty('--fy', `${fy}%`);
  backdrop(t, v, !fill && !isLight());
  sizeClass(t, { width: c.w, height: c.h }, { fill, aspect: fa, fx, fy, avoid });
}

/* A Host vs Guests competitor's box has their place and taps at the top and their name at the
   bottom. Five or six battling on a phone (the host's own phone, with the layout tray open)
   makes short boxes, and an upright picture filling one is cut at the top and bottom: from
   FOCUS, the name would be over the shoulders. Then the picture moves up, just enough for the
   shoulders to clear the name, never past the top of the head (the chip is in the corner,
   beside the head). The same for the hosts' guests under a Host vs Host battle. Other boxes, and anyone's own framing, keep FOCUS. Name heights as in
   legends.css. */
function battleFocusY(t, w, h, a) {
  if (!t.dataset.duelGuest && (!t.classList.contains('sb-in') || !t.closest('.stage[data-guest-layout]'))) return FOCUS.y;
  const ph = Math.max(h, w / a); // the picture's height on screen, filling the box
  if (ph <= h + 1) return FOCUS.y; // cut at the sides only
  const xs = h < 125 || w < 80, sm = h < 190 || w < 120;
  const nameTop = h - (xs ? 20 : sm ? 25 : 32);
  const [headTop, shoulders] = a < 1 ? [0.2, 0.66] : [0.16, 0.7]; // shares of the picture, as FIGURE
  const top0 = ((h - ph) * FOCUS.y) / 100;
  if (top0 + shoulders * ph <= nameTop - 3) return FOCUS.y;
  const top = Math.max(h - ph, 1 - headTop * ph, nameTop - 3 - shoulders * ph);
  return Math.round(Math.min(100, Math.max(FOCUS.y, (top * 100) / (h - ph))) * 10) / 10;
}

/* A picture shown whole gets a blurred, darkened copy of itself behind it, filling its box: the
   picture drawn 4 times a second into a canvas a few pixels wide (blurred there, where it costs
   next to nothing) and stretched over the box. Nothing new is received, and the phone never
   blurs a second live video every frame (that cost about half a CPU core for six boxes). */
const BLUR_PX = 64, BLUR_MS = 250;
const blurs = new WeakMap(); // picture → its backdrop
const backdrops = new Set(); // backdrops on screen, redrawn by one timer
let blurTimer = 0;
function paintBlur(b) {
  const v = b._v;
  if (!v || v.readyState < 2 || !v.videoWidth) return;
  const a = v.videoWidth / v.videoHeight;
  const w = a >= 1 ? BLUR_PX : Math.max(4, Math.round(BLUR_PX * a)), h = a >= 1 ? Math.max(4, Math.round(BLUR_PX / a)) : BLUR_PX;
  if (b.width !== w || b.height !== h) { b.width = w; b.height = h; }
  const g = b.getContext('2d');
  if (!g) return;
  try {
    if ('filter' in g) { g.filter = 'blur(3px) brightness(.45) saturate(1.2)'; g.drawImage(v, 0, 0, w, h); }
    else {
      // No canvas filters (older Safari): fewer pixels stretched further, and a dark veil.
      const sw = Math.max(2, w >> 2), sh = Math.max(2, h >> 2);
      g.clearRect(0, 0, w, h); g.drawImage(v, 0, 0, sw, sh); g.drawImage(b, 0, 0, sw, sh, 0, 0, w, h);
      g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(0, 0, w, h);
    }
  } catch { /* no frame yet */ }
}
function blurTick() {
  // A backdrop off screen (its box gone, or not shown whole any more) stops being drawn; it is
  // picked up again when its box is placed.
  for (const b of backdrops) { if (b.isConnected && b.offsetParent) paintBlur(b); else backdrops.delete(b); }
  if (!backdrops.size) { clearInterval(blurTimer); blurTimer = 0; }
}
function track(b) {
  if (!backdrops.has(b)) { backdrops.add(b); paintBlur(b); }
  if (!blurTimer) blurTimer = setInterval(blurTick, BLUR_MS);
}
/** Moves a picture's backdrop along with it when its box is rebuilt (no flash of black). */
export function keepBackdrop(t, v) { const b = blurs.get(v); if (b) t.insertBefore(b, v); }
function backdrop(t, v, on) {
  let b = v ? blurs.get(v) : null;
  if (on && v) {
    if (!b) {
      b = document.createElement('canvas');
      b.className = 'tl-blur'; b.setAttribute('aria-hidden', 'true'); b._v = v;
      blurs.set(v, b);
    }
    if (b.parentNode !== t || b.nextSibling !== v) t.insertBefore(b, v);
    track(b);
  } else {
    for (const x of t.querySelectorAll(':scope > .tl-blur')) { backdrops.delete(x); x.remove(); }
    if (b && !on) blurs.delete(v);
  }
}

/* Someone framed in a camera picture (shares of the frame, upright phone or laptop picture, as
   FOCUS frames them): their head and shoulders, which a battle's buttons must not cover. */
const FIGURE = {
  portrait: [[0.5, 0.215], [0.35, 0.32], [0.65, 0.32], [0.17, 0.62], [0.83, 0.62], [0.5, 0.66]],
  landscape: [[0.5, 0.18], [0.42, 0.33], [0.58, 0.33], [0.31, 0.64], [0.69, 0.64], [0.5, 0.7]],
};
/** Those points in a w×h box: the picture filling it from (fx, fy) %, or shown whole, centred. */
function figurePoints(w, h, { fill, aspect, fx, fy }) {
  const pw = fill ? Math.max(w, h * aspect) : Math.min(w, h * aspect), ph = pw / aspect;
  const left = fill ? ((w - pw) * fx) / 100 : (w - pw) / 2, top = fill ? ((h - ph) * fy) / 100 : (h - ph) / 2;
  return FIGURE[aspect < 1 ? 'portrait' : 'landscape'].map(([x, y]) => [left + x * pw, top + y * ph]);
}

/* Badges and buttons on a box shrink with it (styles in legends.css), so on small boxes they
   stay in the corners instead of reaching across a face. */
function sizeClass(t, r, pic = null) {
  const thumb = r.height < 56 || r.width < 44;
  const xs = !thumb && (r.height < 125 || r.width < 80), sm = !thumb && !xs && (r.height < 190 || r.width < 120);
  t.classList.toggle('tl-thumb', thumb); t.classList.toggle('tl-xs', xs); t.classList.toggle('tl-sm', sm);
  t.classList.toggle('tl-wide', r.width >= r.height);
  t.classList.toggle('tl-narrow', r.width < 170);
  t.classList.toggle('tl-slim', r.width < 72);
  // Room for words beside a badge's number in a top corner and still clear of the face (a battle's
  // win counters, battle-ui.js): elsewhere the numbers stand by their icons.
  t.classList.toggle('tl-roomy', r.width >= 300 && r.height >= 190);
  // A battle's Flame and Gift buttons, on a box too narrow for them and a whole name side by side
  // (under 260 px: phones, and 3v3 on a turned tablet or a computer). Tall boxes (1v1, 3v3 on most
  // phones) have room below the shoulders for both: the buttons go just above the name. Shorter
  // ones (2v2 on phones, battles on small phones) have room there for one row only, the name's:
  // the buttons go up the box's right side, beside the face (tl-side).
  const tall = r.height >= r.width * 1.6 && r.height >= 220;
  let side = !tall && !thumb && r.width >= 100 && r.width < 260 && r.height >= 104, up = null, row = tall, left = false;
  if (pic && !thumb && pic.aspect > 0 && t.classList.contains('sb-in')) {
    // A stage battle's box (Host vs Guests, all vs all, teams; a duel's boxes keep the rule
    // above, and a duel's corner box has its buttons at the top): where the picture puts the
    // head and shoulders decides between the two places, the corner (one row) and the right
    // edge (one above the other, halfway down). The one above is kept unless it would cover
    // them and the other wouldn't: on a small box filled by an upright picture the right edge
    // is on a shoulder; on one showing it whole, the corner is. Whatever sits over the box
    // (pic.avoid: a Host vs Guests layout's VS badge or the host's floating box) is kept clear
    // the same way, tall boxes included (their row above the name moves up the right edge): the
    // buttons go up the right edge, raised above it, else down the left edge (the left box of
    // two, whose right edge has the VS badge or the host's box on it), else in the corner.
    // (button sizes and insets as legends.css sets them; a Host vs Guests battle's smallest boxes
    // have slightly smaller buttons, tighter in the corner: five or six battle on a phone)
    const guests = xs && !!t.closest('.stage[data-guest-layout]');
    const narrow = r.width < 170, b = xs ? (guests ? 22 : 24) : sm ? (narrow ? 24 : 26) : narrow ? 30 : 36, inset = guests ? 3 : xs || sm ? 4 : 6, gap = inset;
    const pts = figurePoints(r.width, r.height, pic), colH = 2 * b + gap, avoid = pic.avoid || [];
    const covers = (x0, y0, x1, y1) => pts.some(([x, y]) => x >= x0 - 2 && x <= x1 + 2 && y >= y0 - 2 && y <= y1 + 2);
    const blocked = (x0, y0, x1, y1) => avoid.some(o => x0 < o.x1 + 3 && x1 > o.x0 - 3 && y0 < o.y1 + 3 && y1 > o.y0 - 3);
    const x0 = r.width - inset - b, x1 = r.width - inset;
    const colOk = (y, xa = x0, xb = x1) => y >= 0 && y + colH <= r.height && !covers(xa, y, xb, y + colH) && !blocked(xa, y, xb, y + colH);
    const mid = (r.height - colH) / 2, roomy = r.height >= colH + 2 * inset, sideOk = roomy && colOk(mid);
    // The left edge, halfway down: clear of the taps badge above and the name below (legends.css sizes).
    const leftOk = () => !!avoid.length && roomy && colOk(mid, inset, inset + b)
      && mid >= (xs || sm ? 20 : 30) + gap && mid + colH <= r.height - (xs ? 23 : sm ? 29 : 38) - gap;
    // The right edge, raised to just above what is below it (a shoulder, or something over the
    // box), if that's still below the corner's Manage button (on the host's phone) and clear of the head.
    const raised = () => {
      const minTop = (xs ? 22 : sm ? 27 : 32) + gap;
      const under = [...pts.filter(([x, y]) => x >= x0 - 2 && x <= x1 + 2 && y > minTop + colH / 2).map(([, y]) => y),
        ...avoid.filter(o => o.x0 < x1 + 3 && o.x1 > x0 - 3 && o.y1 > minTop + colH / 2).map(o => o.y0)];
      const y0 = Math.min(mid, (under.length ? Math.min(...under) : r.height) - 3 - colH);
      return y0 >= minTop && colOk(y0) ? Math.round(y0) : null;
    };
    const cx0 = r.width - inset - 2 * b - gap, cy0 = r.height - inset - b;
    const cornerOk = !covers(cx0, cy0, x1, r.height - inset) && !blocked(cx0, cy0, x1, r.height - inset);
    if (tall) {
      // One row just above the name (legends.css .tl-tall), unless something sits over it there.
      const y1 = r.height - 38;
      if (blocked(r.width - inset - 2 * b - gap, y1 - b, x1, y1)) {
        const y = sideOk ? null : raised();
        if (sideOk || y != null) { row = false; side = true; up = y; }
        else if (leftOk()) { row = false; side = true; left = true; }
      }
    } else if (side && !sideOk && roomy && !covers(x0, mid, x1, mid + colH)) {
      // Halfway down the right edge is clear of the picture but not of what sits over the box
      // (the VS badge, the host's box): raised above it, else the left edge, else the corner
      // (where the name has less room).
      const y = raised();
      if (y != null) up = y; else if (leftOk()) left = true; else if (cornerOk) side = false;
    } else {
      if (side && !sideOk && cornerOk) side = false;
      else if (!side && !cornerOk && sideOk) side = true;
      // Neither (a short box, the picture moved up for the name: battleFocusY; or something over
      // the box): the right edge, raised; else the left edge.
      else if (!sideOk && !cornerOk) { const y = raised(); if (y != null) { side = true; up = y; } else if (leftOk()) { side = true; left = true; } }
    }
  }
  t.classList.toggle('tl-tall', row);
  t.classList.toggle('tl-side', side);
  t.classList.toggle('tl-act-up', up != null);
  t.classList.toggle('tl-act-left', left);
  if (up != null) t.style.setProperty('--act-top', `${up}px`); else t.style.removeProperty('--act-top');
}

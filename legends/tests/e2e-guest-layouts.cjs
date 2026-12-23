/**
 * e2e-guest-layouts.cjs — the eight HOST VS GUESTS layouts (ui/stage-layout.js GUEST_LAYOUTS),
 * against the emulators + local Worker: a host, 5 guests and a viewer on real phone-to-phone
 * video, every camera a head-and-shoulders figure (stage-check.cjs). Each layout the host picks
 * is checked on the host's phone and on the viewer's screen at three sizes (phone, tablet,
 * computer): every box in view and uncovered, heads and shoulders visible (the VS badge and the
 * host's floating box count as covering them), names and buttons whole and clear of the VS badge
 * and the floating box, and the arrangement the design asks for:
 *
 *   L1. the host only hosts, 2 guests: the layouts offered for two (and not the others);
 *       Full-screen split (two equal boxes, VS on the divider, the host not shown but still
 *       heard on a viewer's and a competitor's phone), Host in the
 *       middle (the host's box over the middle of the competitors' lower edge, above their
 *       names, on top), Host above (the host's box above the two), Three equal boxes (the host
 *       first), Champion vs Challenger (the longest winning streak crowned: gold border, crown,
 *       streak; the host crowns the other), Featured (the host features the other); a replay
 *       drawn while the host's box floats over the two shows it on top
 *   L2. 3 guests: Host above with three below, Featured (from the first competitor again: the
 *       host's pick in L1 held for that battle only)
 *   L3. 4 guests: the four-guest grid (two by two)
 *   L4. 5 guests: the arena (three on top, two centred below); a guest taken out: four left,
 *       the arena no longer fits and every screen goes back to Auto
 *   L5. the host battles too, with 5 guests: six competitors, the arena three and three; Featured
 *   then: the live never ended or restarted, and everyone on stage stayed connected.
 *
 *   node legends/tests/e2e-guest-layouts.cjs   (emulators + static server + worker-dev running)
 */
const H = require('./harness.cjs');
const { feed, launchWith, upright, frames, lookAt, edgesOk, namesOk } = require('./stage-check.cjs');
const path = require('path');
const OUT = path.join(__dirname, 'output');
require('fs').mkdirSync(OUT, { recursive: true });
let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); c ? passes++ : fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 10000, step = 300) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(step); } return null; }
const sameSet = (a, b) => Array.isArray(a) && a.length === b.length && b.every(x => a.includes(x));

const roomDoc = uid => H.adminGet(`liveRooms/${uid}`);
/** Whether a phone plays someone's audio: their track from the stage (an emulator-only hook), in an <audio> element, playing. */
const heard = (page, uid) => page.evaluate(uid => {
  const s = (window.__legendsStages || []).filter(x => x.active && /^[A-Za-z0-9]+$/.test(x.host)).pop();
  const t = s?.participants().find(q => q.identity === uid)?.audio?.mediaStreamTrack;
  if (!t || t.readyState !== 'live') return 'no live audio track';
  const el = [...document.querySelectorAll('audio')].find(a => a.srcObject?.getAudioTracks().includes(t));
  return !el ? 'no audio element' : el.paused ? 'paused' : el.muted ? 'muted' : 'playing';
}, uid);
const battleDoc = id => H.adminGet(`battles/${id}`);
const playing = page => page.evaluate(() => [...document.querySelectorAll('.stage .tile-live')].filter(t => { const v = t.querySelector('video'); return v && v.readyState >= 2 && v.videoWidth > 0; }).map(t => t.dataset.seat));
const conn = page => page.evaluate(() => { const s = (window.__legendsStages || []).filter(x => x.active && /^[A-Za-z0-9]+$/.test(x.host)); const m = s[s.length - 1]; return m ? { active: m.active, publishing: m.publishing, session: m.session } : null; });

/* ── Geometry ── */
const hit = (a, b, m = 1) => a.left < b.right - m && a.right > b.left + m && a.top < b.bottom - m && a.bottom > b.top + m;
const near = (a, b, d = 2) => Math.abs(a - b) <= d;
const cx = r => (r.left + r.right) / 2, cy = r => (r.top + r.bottom) / 2, area = r => r.width * r.height;
const sz = r => `${Math.round(r.width)}×${Math.round(r.height)}`;
/** The stage as one screen shows it: each box (competitor, the host's own box, bench), what sits on it, the VS badge. */
const geo = page => page.evaluate(() => {
  const R = e => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
  const shown = e => e && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0;
  const st = document.querySelector('.stage');
  const tiles = [...st.querySelectorAll('.tile-live')].map(t => ({
    uid: t.dataset.seat, r: R(t), z: +getComputedStyle(t).zIndex || 0,
    sbin: t.classList.contains('sb-in'), bench: t.classList.contains('sb-bench'), hostBox: t.classList.contains('gb-host-box'), float: t.classList.contains('tl-float'),
    champ: t.classList.contains('gb-champ'), crown: t.querySelector('[data-champion]')?.dataset.streak ?? null, crownText: t.querySelector('[data-champion]')?.textContent.trim() || '',
    parts: ['tl-name', 'sb-actions', 'sb-pts', 'gb-rec', 'gb-crown', 'tl-manage', 'tl-tag'].map(c => [c, t.querySelector(`:scope > .${c}`)]).filter(([, e]) => shown(e)).map(([c, e]) => ({ c, r: R(e) })),
  }));
  const vs = st.querySelector('.gb-vs');
  return { layout: st.dataset.guestLayout || null, tiles, vs: vs && !vs.hidden && shown(vs) ? R(vs) : null };
});
/** Rows of boxes (sharing a top edge), each left to right. */
const rowsOf = ts => {
  const rows = [];
  [...ts].sort((a, b) => a.r.top - b.r.top || a.r.left - b.r.left).forEach(t => { const row = rows.find(r => near(r[0].r.top, t.r.top, 3)); row ? row.push(t) : rows.push([t]); });
  return rows.map(r => r.sort((a, b) => a.r.left - b.r.left));
};
const sameSize = ts => ts.every(t => near(t.r.width, ts[0].r.width, 2) && near(t.r.height, ts[0].r.height, 2));

(async () => {
  await H.resetEmulators();
  const br = await launchWith(feed('cohost-phone-cam', 360, 640));
  const SIZES = { phone: { width: 400, height: 760 }, tablet: { width: 820, height: 1180 }, computer: { width: 1280, height: 800 } };
  const names = [['Host Nova', 'hostnova'], ['Gia One', 'giaone'], ['Gus Two', 'gustwo'], ['Gwen Three', 'gwenthree'], ['Gil Four', 'gilfour'], ['Gemma Five', 'gemmafive'], ['Val Viewer', 'valviewer']];
  const U = [];
  for (const [n, u] of names) {
    const x = await H.newUser(br, { name: u, viewport: SIZES.phone });
    await x.ctx.addInitScript(upright);
    x.uncaught = []; x.page.on('pageerror', e => x.uncaught.push(e.message));
    await H.register(x.page, { name: n, username: u, email: `${u}@test.dev` });
    x.uid = await H.uidOf(x.page); x.name = n; U.push(x);
  }
  const [host, G1, G2, G3, G4, G5, V] = U, G = [G1, G2, G3, G4, G5];
  const who = uid => U.find(x => x.uid === uid)?.name.split(' ')[0] || uid;
  ok(U.every(u => u.uid), 'registered a host, 5 guests and a viewer');
  // Gus is on a 3-win Host vs Guests streak, Gia on none: Champion vs Challenger crowns Gus.
  await H.adminSet(`battleStats/${G2.uid}/modes/guests`, { wins: 4, losses: 1, draws: 0, total: 5, streak: 3, best: 3 });
  await H.adminSet(`battleStats/${G1.uid}/modes/guests`, { wins: 1, losses: 2, draws: 0, total: 3, streak: 0, best: 1 });

  /* ── The live, five guests on stage ── */
  await H.go(host.page, '/go-live');
  await host.page.fill('#liveTitle', 'Guest layouts');
  await host.page.click('[data-start-live]');
  await host.page.waitForFunction(uid => location.hash === `#/live/${uid}`, host.uid, { timeout: 20000 });
  ok(await until(async () => (await roomDoc(host.uid))?.status === 'live'), 'the host is live');
  const live0 = await roomDoc(host.uid);
  for (const x of [...G, V]) await H.go(x.page, `/live/${host.uid}`);
  await wait(1500);
  await host.page.click('[data-invite]');
  for (const g of G) {
    await host.page.locator(`[data-invite-user="${g.uid}"]:not([disabled])`).click({ timeout: 10000 });
    await host.page.locator(`[data-invite-user="${g.uid}"]`).filter({ hasText: 'Invited' }).waitFor({ timeout: 10000 }).catch(() => {});
  }
  for (const g of G) { const a = await until(() => g.page.$('[data-accept]'), 10000); if (a) await a.click(); }
  await host.page.keyboard.press('Escape');
  ok(await until(async () => Object.keys((await roomDoc(host.uid)).seats || {}).length === 5, 20000), 'five guests on stage');
  ok(await until(async () => (await playing(V.page)).length === 6, 90000), `the viewer sees all 6 cameras (${(await playing(V.page)).length})`);
  ok(await until(async () => (await playing(host.page)).length === 6, 60000), 'the host sees all 6 cameras');

  /* ── Helpers: a battle, the layout tray, one screen's checks ── */
  const sheet = {
    async open() { await host.page.click('[data-battle-btn]'); await host.page.waitForSelector('[data-guest-setup]', { timeout: 8000 }); await wait(400); },
    async setup({ guests, plays, sec = 300 }) {
      await host.page.waitForSelector('[data-guest-setup][data-mode="setup"] [data-send-invites]', { timeout: 8000 });
      await host.page.click(`[data-host-plays="${plays}"]`);
      await host.page.click(`[data-guest-length="${sec}"]`);
      for (const g of G) {
        const on = await host.page.$eval(`[data-guest-pick="${g.uid}"]`, b => b.getAttribute('aria-pressed') === 'true');
        if (on !== guests.includes(g)) await host.page.click(`[data-guest-pick="${g.uid}"]`);
      }
    },
  };
  let lastBattle = null;
  /** Invitations to these guests, all accept, the host starts; resolves once the battle runs. */
  const begin = async (label, guests, plays) => {
    await sheet.open();
    await sheet.setup({ guests, plays });
    const before = (await roomDoc(host.uid)).battleLobby || null;
    await host.page.click('[data-send-invites]');
    const lobby = await until(async () => { const r = await roomDoc(host.uid); return r.battleLobby && r.battleLobby !== before && r.battleLobby; }, 8000);
    for (const g of guests) { await g.page.waitForSelector('[data-accept-guest-battle]', { timeout: 10000 }); await g.page.click('[data-accept-guest-battle]'); }
    // Every answer in on the host's phone (the summary docked on the live) before the start:
    // Start works as soon as two have accepted, and starts with those who have.
    await until(() => host.page.$(`[data-guest-dock]:not([hidden]) [data-lobby-counts="${guests.length},0,0"]`), 10000);
    await host.page.waitForSelector('[data-lobby-start]:not([disabled])', { timeout: 10000 });
    await host.page.click('[data-lobby-start]:not([disabled])');
    const id = await until(async () => { const r = await roomDoc(host.uid); return r.battleId && r.battleId !== lastBattle && r.battleId; }, 8000);
    const b = id && await battleDoc(id);
    ok(id === lobby && sameSet(b.participants, [...guests.map(g => g.uid), ...(plays ? [host.uid] : [])]), `${label}: the battle starts with ${b?.participants?.length} competitors (${plays ? 'the host battling too' : 'the host only hosting'})`);
    await until(() => Date.now() > b.startsAt + 500, 15000, 100);
    await until(() => V.page.$('[data-stage-flame]'), 8000);
    lastBattle = id;
    return id;
  };
  const endEarly = async (label, id) => {
    await host.page.click('[data-stage-battle-end]');
    await host.page.click('[data-confirm]');
    ok(await until(async () => (await battleDoc(id)).status === 'cancelled' && !(await roomDoc(host.uid)).battleId, 8000) && await until(async () => !(await V.page.$('[data-guest-board]')), 8000), `${label}: the host ends it; the live goes on`);
  };
  const openTray = async () => { if (await host.page.$eval('[data-layout-tray]', t => t.hidden)) await host.page.click('[data-layout-btn]'); await host.page.waitForSelector('[data-guest-layout-pick]', { timeout: 5000 }); };
  const offered = async () => { await openTray(); return host.page.$$eval('[data-guest-layout-pick]', els => els.map(e => e.dataset.guestLayoutPick)); };
  const applied = (x, k) => until(() => x.page.evaluate(k => document.querySelector('.stage')?.dataset.guestLayout === k, k), 8000);
  const pick = async (label, k) => {
    await openTray();
    if (!(await host.page.$(`[data-guest-layout-pick="${k}"][aria-pressed="true"]`))) await host.page.click(`[data-guest-layout-pick="${k}"]`);
    ok(!!(await applied(host, k)) && !!(await applied(V, k)), `${label}: "${k}" picked, applied on the host's and the viewer's screens`);
  };
  /** The host's or a competitor's box: its names, buttons, badges whole in it, clear of the VS badge and of a box over it; the crown clear of the rest. */
  const clearOk = g => {
    const out = [], over = g.tiles.filter(t => t.z > 0);
    for (const t of g.tiles.filter(t => t.sbin || t.hostBox)) {
      for (const p of t.parts) {
        if (p.r.left < t.r.left - 1 || p.r.right > t.r.right + 1 || p.r.top < t.r.top - 1 || p.r.bottom > t.r.bottom + 1) out.push(`${who(t.uid)}'s ${p.c} sticks out of the box`);
        if (g.vs && hit(p.r, g.vs)) out.push(`VS over ${who(t.uid)}'s ${p.c}`);
        for (const o of over) if (o !== t && o.z > t.z && hit(p.r, o.r)) out.push(`the host's box over ${who(t.uid)}'s ${p.c}`);
      }
      const crown = t.parts.find(p => p.c === 'gb-crown');
      if (crown) for (const p of t.parts) if (p !== crown && hit(p.r, crown.r)) out.push(`the crown touches ${who(t.uid)}'s ${p.c}`);
    }
    return out;
  };
  const comps = g => g.tiles.filter(t => t.sbin);
  const hostTile = g => g.tiles.find(t => t.uid === host.uid);
  /* What each layout must look like (g: geo(), want: what this battle expects). */
  const SHAPE = {
    split(g) {
      const c = comps(g), [a, b] = c, out = [];
      if (c.length !== 2 || !sameSize(c) || !near(a.r.top, b.r.top) || b.r.left < a.r.right - 1) out.push(`not two equal boxes side by side (${c.map(t => sz(t.r)).join(' ')})`);
      if (hostTile(g)) out.push('the host is shown');
      if (!g.vs) out.push('no VS'); else if (a && b && !(near(cx(g.vs), (a.r.right + b.r.left) / 2) && near(cy(g.vs), cy(a.r)))) out.push('VS not on the divider halfway down');
      return out;
    },
    middle(g) {
      const c = comps(g), [a, b] = c, h = hostTile(g), out = [];
      if (c.length !== 2 || !sameSize(c) || !near(a.r.top, b.r.top)) out.push(`not two equal boxes side by side (${c.map(t => sz(t.r)).join(' ')})`);
      if (!h || !h.hostBox || !h.float) return [...out, 'no floating host box'];
      if (!(h.z > Math.max(a.z, b.z))) out.push('the host box is not on top');
      if (!(h.r.left > a.r.left && h.r.right < b.r.right && h.r.top >= a.r.top - 1 && h.r.bottom <= a.r.bottom + 1)) out.push('the host box is not over the two');
      if (!near(cx(h.r), (a.r.right + b.r.left) / 2)) out.push('the host box is not over the middle');
      const nameTop = Math.min(...c.map(t => t.parts.find(p => p.c === 'tl-name')?.r.top ?? Infinity));
      if (!(h.r.bottom <= nameTop - 2)) out.push('the host box comes down onto the names');
      if (h.r.bottom < a.r.bottom - a.r.height / 2) out.push('the host box is not on the lower half');
      if (g.vs) out.push('a VS badge');
      return out;
    },
    above(g) {
      const c = comps(g), h = hostTile(g), out = [], rows = rowsOf(c);
      if (rows.length !== 1 || !sameSize(c)) out.push(`the competitors not in one row of equal boxes (${c.map(t => sz(t.r)).join(' ')})`);
      if (!h || !h.hostBox || h.float) return [...out, 'no host box above'];
      if (!(h.r.bottom <= Math.min(...c.map(t => t.r.top)) + 1)) out.push('the host box is not above the competitors');
      const L = Math.min(...c.map(t => t.r.left)), Rr = Math.max(...c.map(t => t.r.right));
      if (!near(cx(h.r), (L + Rr) / 2, 3)) out.push('the host box is not centred over them');
      return out;
    },
    trio(g) {
      const c = comps(g), h = hostTile(g), all = h ? [h, ...c] : c, out = [];
      if (!h || !h.hostBox) out.push('no host box');
      if (all.length !== 3 || rowsOf(all).length !== 1 || !sameSize(all)) out.push(`not three equal boxes in a row (${all.map(t => sz(t.r)).join(' ')})`);
      if (h && !(h.r.right <= Math.min(...c.map(t => t.r.left)) + 1)) out.push('the host is not first');
      return out;
    },
    champion(g, want) {
      const c = comps(g), out = SHAPE.split(g), champs = c.filter(t => t.champ);
      if (champs.length !== 1) return [...out, `${champs.length} champions`];
      const t = champs[0], crown = t.parts.find(p => p.c === 'gb-crown');
      if (want?.champion && t.uid !== want.champion) out.push(`${who(t.uid)} crowned, not ${who(want.champion)}`);
      if (!crown) return [...out, 'no crown shown'];
      if (!near(cx(crown.r), cx(t.r), 3) || crown.r.top - t.r.top > 8) out.push('the crown is not at the top centre');
      if (want?.streak != null && t.crown !== String(want.streak)) out.push(`the crown's streak ${t.crown}, not ${want.streak}`);
      return out;
    },
    featured(g, want) {
      const c = comps(g), out = [];
      if (hostTile(g) && !c.some(t => t.uid === host.uid)) out.push('the host is shown');
      const big = [...c].sort((x, y) => area(y.r) - area(x.r))[0];
      // Six on a phone: no room for a big box with five beside it big enough for a face, a name
      // and the buttons (stage-layout.js battleSpot): boxes of one size, the featured one first.
      if (c.length === 6 && sameSize(c)) {
        const first = rowsOf(c)[0][0];
        if (want?.featured && first.uid !== want.featured) out.push(`equal boxes, ${who(first.uid)} first, not ${who(want.featured)}`);
        return out;
      }
      if (!big || c.some(t => t !== big && area(big.r) < area(t.r) * 1.4)) out.push(`no one box bigger than the others (${c.map(t => sz(t.r)).join(' ')})`);
      else if (want?.featured && big.uid !== want.featured) out.push(`${who(big.uid)} featured, not ${who(want.featured)}`);
      return out;
    },
    grid4(g) {
      const c = comps(g), rows = rowsOf(c);
      return c.length === 4 && sameSize(c) && rows.map(r => r.length).join() === '2,2' ? [] : [`not two by two (${rows.map(r => r.length).join('+')}: ${c.map(t => sz(t.r)).join(' ')})`];
    },
    arena(g) {
      const c = comps(g), rows = rowsOf(c), want = c.length === 5 ? '3,2' : '3,3', out = [];
      if (!sameSize(c) || rows.map(r => r.length).join() !== want) out.push(`not ${want} equal boxes (${rows.map(r => r.length).join('+')}: ${c.map(t => sz(t.r)).join(' ')})`);
      else if (!near(cx({ left: rows[1][0].r.left, right: rows[1].at(-1).r.right }), cx({ left: rows[0][0].r.left, right: rows[0].at(-1).r.right }), 3)) out.push('the lower row is not centred');
      if (hostTile(g) && !c.some(t => t.uid === host.uid)) out.push('the host is shown');
      return out;
    },
    auto: () => [],
  };
  /** One screen: the checker's look, with the VS badge and the floating box counted as covering the boxes under them, then the layout's shape. */
  const look = async (x, label, k, n, want = {}) => {
    await until(() => x.page.evaluate(() => !document.querySelector('.stage .score-pop, .stage .gift-pop')), 4000, 100);
    const f = await frames(x.page);
    const g = await geo(x.page);
    const float = g.tiles.find(t => t.float);
    const fid = float && f.tiles.find(t => t.uid === float.uid)?.id;
    // The host's box floats over the two on purpose; anything else overlapping is a problem. As
    // in the design, it sits over the inner edge of each competitor's shoulders: never their heads.
    const probs = f.problems.filter(p => !(fid && / overlaps /.test(p) && p.split(' overlaps ').includes(fid)));
    for (const t of f.tiles) if (!t.bench && t.uid !== float?.uid) {
      if (float && hit(t.r, float.r)) t.over.push({ s: 'host box', r: float.r, parts: ['head'] });
      if (g.vs && hit(t.r, g.vs)) t.over.push({ s: 'VS', r: g.vs });
    }
    const edges = edgesOk({ ...f, nearGaps: f.nearGaps.filter((_, i) => f.tiles[i].uid !== float?.uid) });
    const seen = await lookAt(x.page, f, `${OUT}/gl-${label.replace(/[^\w]+/g, '-').toLowerCase()}.png`);
    // (whole names: checked where the two competitors have the row to themselves; three boxes in
    // a row on a short phone stage, Three equal boxes too, shorten names with "…" as Side by side
    // always has: the buttons go in the corner there, below the shoulders)
    const why = [...probs, ...edges, ...seen, ...clearOk(g), ...(SHAPE[k] ? SHAPE[k](g, want) : []), ...(comps(g).length === 2 && k !== 'trio' ? namesOk(f) : [])];
    if (g.layout !== k) why.push(`layout ${g.layout}`);
    const h = hostTile(g);
    ok(f.n === n && !why.length, `${label}: ${f.n}/${n} boxes; competitors ${comps(g).map(t => sz(t.r)).join(' ')}${h && !h.bench && !h.sbin ? `, host ${sz(h.r)}` : ''}${g.vs ? `, VS ${Math.round(g.vs.width)}` : ''}${why.length ? ' — ' + why.join('; ') : ''}`);
    return g;
  };
  /** The host's phone, then the viewer's screen as a phone, a tablet and a computer. */
  const everywhere = async (label, k, n, want) => {
    await look(host, `${label} host phone, ${k}`, k, n, want);
    for (const [name, size] of Object.entries(SIZES)) {
      if (name !== 'phone') { await V.page.setViewportSize(size); await wait(700); }
      await look(V, `${label} viewer ${name} ${size.width}×${size.height}, ${k}`, k, n, want);
    }
    await V.page.setViewportSize(SIZES.phone); await wait(500);
  };
  const stillLive = async label => {
    const r = await roomDoc(host.uid), seats = Object.keys(r.seats || {});
    const states = await Promise.all([host, ...G].map(x => conn(x.page)));
    ok(r.status === 'live' && JSON.stringify(r.startedAt) === JSON.stringify(live0.startedAt) && seats.length === 5 && states.every(s => s && s.active && s.publishing),
      `${label}: the live goes on (the same broadcast), all 6 on stage still connected`);
  };

  /* ── L1. The host only hosts, 2 guests ── */
  const b1 = await begin('L1', [G1, G2], false);
  let keys = await offered();
  const two = ['split', 'middle', 'above', 'trio', 'champion', 'featured'];
  ok(two.every(k => keys.includes(k)) && !['grid4', 'arena', 'host'].some(k => keys.includes(k)), `L1: two competitors, the host only hosting: the layouts for two offered, not the four-guest grid, the arena or Large host (${keys})`);
  await host.page.screenshot({ path: `${OUT}/gl-l1-tray.png` });
  await pick('L1', 'split');
  await everywhere('L1', 'split', 5);
  // No box for the host, but they are still heard (each person's audio plays apart from the boxes).
  ok(!(await V.page.$(`.stage [data-seat="${host.uid}"]`)), "L1: Full-screen split: no box for the host on the viewer's phone");
  for (const x of [V, G1]) { const st = await heard(x.page, host.uid); ok(st === 'playing', `L1: Full-screen split: the host is still heard on ${x.name}'s phone (${st})`); }
  await pick('L1', 'middle');
  await everywhere('L1', 'middle', 6);
  // The replay: drawn from the host's screen (media/stage-recorder.js) with the host's box on top.
  {
    const f = await frames(host.page);
    const t = f.tiles.find(x => x.uid === host.uid);
    const pts = [[0.35, 0.32], [0.65, 0.32]].map(([fx, fy]) => { const X = t.pic.left + fx * t.pic.width; return { x: t.mirror ? t.r.left + t.r.right - X : X, y: t.pic.top + fy * t.pic.height }; });
    const px = await host.page.evaluate(async pts => {
      const { StageRecorder } = await import('/legends/js/media/stage-recorder.js');
      const root = document.querySelector('.room');
      const rec = new StageRecorder({ root, getAudioTracks: () => [], onChunk: () => {}, onError: () => {} });
      rec.start();
      await new Promise(r => setTimeout(r, 800));
      rec.comp.layout(); rec.comp.draw();
      const c = rec.comp.canvas, R = root.getBoundingClientRect();
      const s = Math.min(c.width / R.width, c.height / R.height), ox = (c.width - R.width * s) / 2, oy = (c.height - R.height * s) / 2;
      // the raw camera frame is drawn unmirrored: these head points mirror onto each other
      const out = pts.map(p => [...rec.comp.ctx.getImageData(Math.round(ox + (p.x - R.left) * s), Math.round(oy + (p.y - R.top) * s), 1, 1).data].slice(0, 3));
      await rec.stop();
      return out;
    }, pts);
    const skin = c => Math.hypot(c[0] - 220, c[1] - 170, c[2] - 105) < 95;
    ok(px.every(skin), `L1: a replay drawn now shows the host's own box on top of the two competitors' pictures (its head ${px.map(c => c.join(',')).join(' / ')})`);
  }
  await pick('L1', 'above');
  await everywhere('L1', 'above', 6);
  await pick('L1', 'trio');
  await everywhere('L1', 'trio', 6);
  await pick('L1', 'champion');
  await everywhere('L1', 'champion', 5, { champion: G2.uid, streak: 3 });
  const champTxt = await V.page.$eval(`.stage [data-seat="${G2.uid}"] [data-champion]`, e => e.textContent.trim()).catch(() => '');
  ok(/3/.test(champTxt), `L1: Gus, on a 3-win streak, is the champion: gold border, crown and "${champTxt}"`);
  await openTray();
  ok(await host.page.$(`[data-guest-spot-row="champion"] [data-guest-spot="${G2.uid}"][aria-pressed="true"]`), 'L1: the tray shows who is crowned');
  await host.page.click(`[data-guest-spot="${G1.uid}"]`);
  ok(await until(() => V.page.$(`.stage .tile-live.gb-champ[data-seat="${G1.uid}"] [data-champion="${G1.uid}"]`), 8000) && !(await V.page.$(`.stage [data-seat="${G2.uid}"] [data-champion]`)), 'L1: the host crowns Gia instead: the crown moves for everyone');
  await everywhere('L1', 'champion', 5, { champion: G1.uid, streak: 0 });
  await pick('L1', 'featured');
  await everywhere('L1', 'featured', 5, { featured: G1.uid });
  await openTray();
  await host.page.click(`[data-guest-spot="${G2.uid}"]`);
  ok(!!(await until(async () => { const g = await geo(V.page); return !SHAPE.featured(g, { featured: G2.uid }).length; }, 8000)), 'L1: the host features Gus instead: his box is the big one for everyone');
  await everywhere('L1', 'featured', 5, { featured: G2.uid });
  await endEarly('L1', b1);
  await stillLive('L1');

  /* ── L2. 3 guests ── */
  const b2 = await begin('L2', [G1, G2, G3], false);
  keys = await offered();
  ok(['above', 'featured'].every(k => keys.includes(k)) && !['split', 'middle', 'trio', 'champion', 'grid4', 'arena'].some(k => keys.includes(k)), `L2: three competitors: Host above and Featured offered, not the layouts for two, four or five (${keys})`);
  await pick('L2', 'above');
  await everywhere('L2', 'above', 6);
  await pick('L2', 'featured');
  // The host's pick (Gus, in the last battle) holds only for the battle it was made in: this one
  // starts from the default, the first competitor.
  const spot2 = (await roomDoc(host.uid)).guestSpot;
  ok(spot2?.battle === b1 && spot2?.uid === G2.uid, `L2: the room still holds the last battle's pick, for that battle (${JSON.stringify(spot2)})`);
  await everywhere('L2', 'featured', 5, { featured: G1.uid });
  await endEarly('L2', b2);

  /* ── L3. 4 guests ── */
  const b3 = await begin('L3', [G1, G2, G3, G4], false);
  keys = await offered();
  ok(keys.includes('grid4') && !['above', 'arena', 'split'].some(k => keys.includes(k)), `L3: four competitors: the four-guest grid offered (${keys})`);
  await pick('L3', 'grid4');
  await everywhere('L3', 'grid4', 5);
  await endEarly('L3', b3);

  /* ── L4. 5 guests; one taken out ── */
  const b4 = await begin('L4', G, false);
  keys = await offered();
  ok(keys.includes('arena') && keys.includes('featured') && !['grid4', 'above', 'split'].some(k => keys.includes(k)), `L4: five competitors: the arena offered (${keys})`);
  await pick('L4', 'arena');
  await everywhere('L4', 'arena', 5);
  await host.page.click(`[data-manage="${G5.uid}"]`);
  await host.page.click('.action-item:has-text("Take out of the battle")');
  await host.page.click('[data-confirm]');
  ok(await until(async () => ((await battleDoc(b4)).removed || []).includes(G5.uid), 8000), 'L4: the host takes Gemma out of the battle');
  ok(!!(await applied(V, 'auto')) && !!(await applied(host, 'auto')), 'L4: four left: the arena no longer fits, every screen goes back to Auto');
  keys = await offered();
  ok(keys.includes('grid4') && !keys.includes('arena') && await host.page.$('[data-guest-layout-pick="auto"][aria-pressed="true"]'), `L4: the tray now offers the four-guest grid, marks Auto (${keys})`);
  await everywhere('L4', 'auto', 6);
  await endEarly('L4', b4);

  /* ── L5. The host battles too, 5 guests: six competitors ── */
  const b5 = await begin('L5', G, true);
  keys = await offered();
  ok(['arena', 'featured', 'host'].every(k => keys.includes(k)) && !['middle', 'above', 'trio'].some(k => keys.includes(k)), `L5: six competitors, the host among them: the arena, Featured and Large host offered; none with the host's own box (${keys})`);
  await pick('L5', 'arena');
  await everywhere('L5', 'arena', 6);
  await pick('L5', 'featured');
  await openTray();
  await host.page.click(`[data-guest-spot="${G3.uid}"]`);
  await until(async () => !SHAPE.featured(await geo(V.page), { featured: G3.uid }).length, 8000);
  await everywhere('L5', 'featured', 6, { featured: G3.uid });
  await endEarly('L5', b5);
  await stillLive('L5');

  ok((await roomDoc(host.uid)).status === 'live', 'the live is still on after five battles');
  const crashes = U.flatMap(x => x.uncaught.map(e => `${x.name}: ${e}`));
  ok(!crashes.length, `no page errors (${crashes.slice(0, 5).join(' | ') || 'none'})`);
  console.log(`\n${passes} passed, ${fails} failed`);
  await br.close();
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

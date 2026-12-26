/**
 * stage-battle-ui.js — what a STAGE BATTLE looks like on the live screen (see
 * services/battle-session.js). It uses the live's own camera stage and never replaces it: the
 * cameras only move into their teams (one team per column, or per row when that shows everyone
 * bigger), connected as before. It adds
 *   • a score bar under the top bar: each team's live tap total (2 teams) or each person's
 *     (free-for-all), the countdown timer and the host's "End battle";
 *   • on each battling camera: its team colour, the person's taps (top corner) and Flame / Gift
 *     buttons (bottom corner), off faces;
 *   • the 3-2-1 countdown and the results (winning team or person, final tap totals), with
 *     Rematch / New battle / Close for the host.
 * Only viewers' taps score (1 point a tap, teammates' taps added up); gifts never change a score.
 * People on stage who aren't battling are shown small along the bottom (the "bench").
 *
 * A Host vs Guests battle (services/guest-battle.js, mode 'guests') adds: the score bar ranks
 * every competitor with their photo, name, taps and gifts received; each competitor's box shows
 * their place, and their Host vs Guests record where there is room; competitors the host took
 * out go to the bench; the results show each one's result and record, with Battle again (the
 * same guests invited again), New battle and Just hang out for the host.
 *
 * mountStageBattle(layer, opts) → { id, active, guests, spot, arrange(people, { layout, spot }), decorate(tile, person), competing(uid), giftEvent(msg), hud, destroy() }
 */
import { giftingOpen } from '../core/android-app.js';
import { h, raw, mount } from '../core/dom.js';
import { icon } from './icons.js';
import { avatar } from './components.js';
import { toast, errMsg } from './toast.js';
import { confirmSheet } from './sheet.js';
import { fmtNum, fmtTimer } from '../core/format.js';
import { burst } from './flame.js';
import * as S from '../services/battle-session.js';
import * as GB from '../services/guest-battle.js';
import { watchModeRecord } from '../services/battles.js';

/* A tap total, marked with the Flame (the tap button's icon). */
const tapsNum = (n, size = 12) => [raw(icon('flame', size)), fmtNum(n || 0)];
const tapsText = n => `${fmtNum(n || 0)} ${n === 1 ? 'tap' : 'taps'}`;
const giftsText = n => `${fmtNum(n || 0)} ${n === 1 ? 'gift' : 'gifts'}`;
/* The replay recorder (media/stage-recorder.js) draws a photo as a coloured circle. */
const recPhoto = el => { Object.assign((el.querySelector?.('.av') || el).dataset, { rec: '', recFill: '#1a3a6e' }); return el; };

export function mountStageBattle(layer, { battleId, me, isHost, onChange, onGift, onRematch, onNewBattle, onLead }) {
  let st = { battle: null, phase: 'none', standings: { teams: [], ranked: [] } };
  let lastPoints = {}, overlayKind = null, destroyed = false, hudKey = '', boardKey = '';
  // Host vs Guests: gifts each competitor received (from the live's gift lines), their records, who leads.
  const gifts = new Map(), seenGifts = new Set(), records = new Map(), recUnsubs = new Map();
  let giftsLoaded = false, lead = null, removedKey = '';
  // The Host vs Guests layout the stage was last arranged for, and the competitor it puts first
  // for Featured / Champion (spot), the champion's crown (champ).
  const view = { layout: 'auto', spot: null, champ: null };
  const hud = h('div.sb-hud', { 'data-stage-battle': battleId, 'data-rec': 'bg', 'data-rec-fill': 'rgba(2,6,18,.72)' });
  // One button for the whole battle: the bar is redrawn as the scores and the timer change, and a
  // tap must not land on a button that was replaced between finger down and finger up.
  const endBtn = isHost ? h('button.chip', { 'data-stage-battle-end': '1', onclick: endEarly }, 'End battle') : null;
  const overlay = h('div.sb-overlay');
  mount(layer, hud, overlay);

  const guestMode = () => GB.isGuestBattle(st.battle);
  const session = new S.BattleSession({ battleId, isHost, me, onChange: s => {
    const was = ctl.active;
    st = s;
    if (guestMode()) followGuests();
    paintHud(); paintOverlay(); popPoints();
    // Someone taken out moves to the bench: the stage is arranged again.
    const rk = (s.battle?.removed || []).join();
    if (ctl.active !== was || s.phase !== ctl._phase || rk !== removedKey) { ctl._phase = s.phase; removedKey = rk; onChange?.(); }
  } });

  const ctl = {
    id: battleId, hud, _phase: 'none',
    get active() { return session.active; },
    get battle() { return st.battle; },
    get phase() { return st.phase; },
    /** A Host vs Guests battle. */
    get guests() { return guestMode(); },
    /** Whoever leads a Host vs Guests battle now (Leader big puts them first). */
    get lead() { return lead; },
    /** Still battling in it: in, not taken out, and it hasn't ended. */
    competing(uid) {
      const b = st.battle;
      return !!b?.teamOf?.[uid] && !(b.removed || []).includes(uid) && ['countdown', 'live'].includes(st.phase);
    },
    /** Host vs Guests, Featured / Champion: the competitor in the big or crowned box now. */
    get spot() { return view.spot; },
    /** Battling people first (grouped by team), then the bench. layout: a Host vs Guests layout
        key; spot: the competitor the host picked for Featured / Champion (room.guestSpot). */
    arrange(people, { layout = 'auto', spot = null } = {}) {
      const b = st.battle;
      if (!b) return { main: people, bench: [] };
      const out = new Set(b.removed || []);
      const inB = people.filter(p => b.teamOf?.[p.uid] && !out.has(p.uid));
      const bench = people.filter(p => !b.teamOf?.[p.uid] || out.has(p.uid));
      view.layout = layout; view.spot = null; view.champ = null;
      if (b.format === 'ffa' || !inB.length) {
        let main = inB.length ? inB : people;
        // Leader big: whoever leads first (the big box); Featured and Champion: the host's pick
        // (Champion by default the one on the longest winning streak); the others in stage order.
        const spotty = guestMode() && inB.length && (layout === 'featured' || layout === 'champion');
        if (spotty) { view.spot = spotOf(layout, spot, inB); if (layout === 'champion') view.champ = view.spot; }
        const first = !guestMode() ? null : layout === 'leader' ? lead : view.spot;
        if (first) main = [...main.filter(p => p.uid === first), ...main.filter(p => p.uid !== first)];
        return { main, bench: inB.length ? bench : [] };
      }
      // Grouped by team; the stage puts one team per column or per row (ui/stage-layout.js).
      const main = [], sizes = [];
      st.standings.teams.forEach(t => { const m = inB.filter(p => b.teamOf[p.uid] === t.key); if (m.length) { main.push(...m); sizes.push(m.length); } });
      return { main, bench, team: sizes.length >= 2 ? sizes : null };
    },
    /** Team colour, points and Flame / Gift buttons on a battling person's tile. */
    decorate(tile, person) {
      const b = st.battle; const team = b?.teamOf?.[person.uid];
      if (!team || (b.removed || []).includes(person.uid)) { tile.classList.add('sb-bench'); if (team) tile.dataset.out = '1'; return; }
      const i = S.TEAM_KEYS.indexOf(team);
      tile.classList.add('sb-in'); tile.style.setProperty('--team', S.TEAM_COLORS[i]);
      tile.dataset.team = team;
      tile.append(h('span.sb-pts', { 'data-points': person.uid, 'data-rec': '', 'data-rec-fill': S.TEAM_COLORS[i], title: guestMode() ? 'Place and taps' : 'Taps' }, ptsContent(person.uid)));
      if (guestMode()) { const r = recordChip(person.uid); if (r) tile.append(r); }
      // Champion vs Challenger: the champion's gold border, crown and win streak.
      if (guestMode() && view.champ === person.uid) { tile.classList.add('gb-champ'); tile.append(crownBadge(person.uid)); }
      if (person.uid === me || !['countdown', 'live'].includes(st.phase)) return;
      tile.append(h('div.sb-actions',
        h('button.round-btn.lit.sb-flame', { 'aria-label': `Send flames to ${person.name}`, 'data-stage-flame': person.uid, onclick: e => {
          if (st.phase !== 'live') return toast(st.phase === 'countdown' ? 'The battle is about to start…' : 'This battle is over.');
          S.stageFlame(battleId, person.uid);
          bump(person.uid, 1);
          const r = e.currentTarget.getBoundingClientRect(); burst(r.left + r.width / 2, r.top, 8);
        } }, raw(icon('flame', 18))),
        giftingOpen() && h('button.round-btn.gold.sb-gift', { 'aria-label': `Send a gift to ${person.name}`, title: 'Gift', 'data-stage-gift': person.uid, onclick: () => onGift?.(person) }, raw(icon('gift', 16)))));
    },
    /** A gift line just arrived in this live (live-room's chat): a Host vs Guests battle counts it and pops it on the box. Gifts never score. */
    giftEvent(m) {
      if (!guestMode() || !GB.giftCounts(st.battle, m)) return;
      addGift(m);
      const tile = document.querySelector(`.stage [data-seat="${m.toUid}"]`);
      if (!tile || st.phase === 'ended') return;
      const pop = h('div.gift-pop', { 'data-gift-pop': m.toUid }, raw(icon('gift', 13)), h('span.truncate', `${m.giftName || 'a gift'} · ${m.name || 'A Legend'}`));
      tile.appendChild(pop); setTimeout(() => pop.remove(), 2600);
    },
    destroy,
  };

  /* ── Host vs Guests: places, gifts, records, the leader ── */
  /** Each competitor's place (1 = the top; a shared score shares the place). */
  function places() {
    const out = new Map(), ranked = st.standings.ranked;
    ranked.forEach(t => out.set(t.members[0], 1 + ranked.filter(x => x.score > t.score).length));
    return out;
  }
  function ptsContent(uid) {
    if (!guestMode()) return tapsNum(st.battle?.points?.[uid], 11);
    const place = places().get(uid);
    return [place ? h('b.sb-place', { 'data-place': String(place), 'data-rec': '' }, `#${place}`) : null, ...tapsNum(st.battle?.points?.[uid], 11)];
  }
  function followGuests() {
    const b = st.battle;
    // Records: watched for everyone in it (each one changes in the write that ends the battle).
    for (const uid of b.participants || []) if (!recUnsubs.has(uid)) {
      recUnsubs.set(uid, watchModeRecord(uid, 'guests', r => {
        if (destroyed) return;
        records.set(uid, r);
        document.querySelectorAll(`.stage [data-seat="${uid}"] .gb-rec`).forEach(el => { const n = recordChip(uid); if (n) el.replaceWith(n); });
        paintBoard();
        // Champion vs Challenger crowns the longest winning streak: arranged again as records come in.
        if (view.layout === 'champion') onLead?.();
      }));
    }
    // Gifts so far, once (a phone that opens the battle after it started); new ones come from the chat.
    if (!giftsLoaded && b.startsAt && b.status !== 'invited') {
      giftsLoaded = true;
      GB.battleGiftLines(b).then(lines => { lines.forEach(addGift); }).catch(e => console.warn('[guest battle] gifts', e.code || e));
    }
    // Who leads (a tie keeps the one who led).
    const ranked = st.standings.ranked;
    const top = ranked[0]?.score;
    const tied = ranked.filter(t => t.score === top).map(t => t.members[0]);
    const next = !tied.length ? null : tied.includes(lead) ? lead : tied[0];
    if (next !== lead) { lead = next; onLead?.(); }
  }
  function addGift(m) {
    if (seenGifts.has(m.id)) return;
    seenGifts.add(m.id);
    const g = gifts.get(m.toUid) || { n: 0, coins: 0 };
    g.n += 1; g.coins += typeof m.coins === 'number' ? m.coins : 0;
    gifts.set(m.toUid, g);
    paintHud(); paintBoard();
  }
  /** Featured / Champion: the host's pick while they battle; else, for Champion, the one on the
      longest Host vs Guests winning streak (then the most wins); else the first in stage order. */
  function spotOf(layout, pick, inB) {
    const ids = inB.map(p => p.uid);
    if (pick && ids.includes(pick)) return pick;
    if (layout !== 'champion') return ids[0] || null;
    const k = u => [records.get(u)?.streak || 0, records.get(u)?.wins || 0];
    return [...ids].sort((x, y) => k(y)[0] - k(x)[0] || k(y)[1] - k(x)[1])[0] || null;
  }
  /** The champion's crown, with their win streak (words beside it where the box has room). */
  function crownBadge(uid) {
    const n = records.get(uid)?.streak || 0;
    return h('span.gb-crown', { 'data-champion': uid, 'data-streak': String(n), 'data-rec': 'box', 'data-rec-fill': '#f2b544', title: n ? `Champion · ${n}-win streak` : 'Champion' },
      raw(icon('crown', 14)), n ? h('b', { 'data-rec': '' }, fmtNum(n)) : null, n ? h('span.gb-crown-txt', { 'data-rec': '' }, `${n === 1 ? 'win' : 'wins'} in a row`) : null);
  }
  /** A competitor's Host vs Guests record on their box (shown where the box has room for it). */
  function recordChip(uid) {
    const r = records.get(uid);
    if (!r) return null;
    return h('span.gb-rec', { 'data-guest-record': uid, 'data-wins': String(r.wins), 'data-streak': String(r.streak), 'data-rec': 'box', 'data-rec-fill': 'rgba(3,9,24,.8)',
      title: `Host vs Guests: ${fmtNum(r.wins)} ${r.wins === 1 ? 'win' : 'wins'}, win streak ${fmtNum(r.streak)}` },
      raw(icon('trophy', 11)), h('b', { 'data-rec': '' }, fmtNum(r.wins)), h('i.gb-dot'), raw(icon('bolt', 11)), h('b', { 'data-rec': '' }, fmtNum(r.streak)));
  }

  /* ── Score bar ── */
  function paintHud() {
    const b = st.battle;
    if (!b || !session.active) { hud.classList.add('hidden'); hudKey = ''; return; }
    hud.classList.remove('hidden');
    const { teams, ranked, ffa } = st.standings;
    const timerText = st.phase === 'countdown' ? fmtTimer(b.durationSec) : st.phase === 'live' ? fmtTimer(st.left) : st.phase === 'ended' ? 'FINAL' : '00:00';
    const hot = st.phase === 'live' && st.left <= 10;
    const end = ['countdown', 'live'].includes(st.phase) ? endBtn : null;
    const guestsOn = guestMode();
    const fmt = guestsOn ? 'Host vs Guests' : S.FORMATS[b.format]?.label || '';
    // The session reports 4 times a second: redraw only when something shown has changed.
    const key = JSON.stringify([timerText, hot, !!end, fmt, ffa, teams.map(t => [t.key, t.score, t.label, t.color]), ranked.map(t => [t.key, t.score, t.label, t.color]),
      guestsOn ? ranked.map(t => gifts.get(t.members[0])?.n || 0) : 0]);
    if (key === hudKey) return;
    hudKey = key;
    const timer = h(`span.sb-timer${hot ? '.hot' : ''}`, { 'data-battle-timer': '1', 'data-rec': '' }, timerText);
    if (guestsOn) {
      const place = places();
      mount(hud,
        h('div.sb-meta', h('span.sb-fmt', { 'data-rec': '' }, `${fmt} · ${ranked.length}`), h('div.row.gap-sm', timer, end)),
        h('div.gb-board', { 'data-guest-board': '1' }, ranked.map(t => {
          const u = t.members[0], g = gifts.get(u)?.n || 0, name = b.names?.[u] || 'Legend';
          return h('div.gb-chip', { style: { borderColor: t.color }, 'data-team-score': t.key, 'data-competitor': u, 'data-place': String(place.get(u)), 'data-rec': 'box', 'data-rec-fill': 'rgba(0,0,0,.55)' },
            h('b.gb-place', { 'data-rec': '' }, String(place.get(u))),
            recPhoto(avatar({ displayName: name, avatar: b.avatars?.[u] || '' }, 'xs')),
            h('span.truncate.gb-name', { 'data-rec': '' }, u === b.room ? `${name} (host)` : name),
            h('span.sb-n', { style: { color: t.color }, 'data-taps': String(t.score), 'data-rec': '', title: tapsText(t.score) }, tapsNum(t.score, 11)),
            h('span.gb-gifts', { 'data-gifts': String(g), 'data-rec': '', title: giftsText(g) }, raw(icon('gift', 11)), fmtNum(g)));
        })));
    } else if (!ffa && teams.length === 2) {
      const [A, B] = teams, total = A.score + B.score, pct = total ? Math.max(10, Math.min(90, (A.score / total) * 100)) : 50;
      mount(hud,
        h('div.sb-bar', { title: 'Team taps' }, h('div.sb-a', { style: { flexGrow: String(pct), background: A.color }, 'data-team-score': A.key, 'data-rec': '', 'data-rec-fill': A.color }, tapsNum(A.score)),
          h('div.sb-b', { style: { flexGrow: String(100 - pct), background: B.color }, 'data-team-score': B.key, 'data-rec': '', 'data-rec-fill': B.color }, fmtNum(B.score), raw(icon('flame', 12)))),
        h('div.sb-meta', h('span.sb-team', { style: { color: A.color }, 'data-rec': '' }, A.label), h('div.row.gap-sm', h('span.sb-fmt', fmt), timer, end), h('span.sb-team', { style: { color: B.color }, 'data-rec': '' }, B.label)));
    } else {
      mount(hud,
        h('div.sb-meta', h('span.sb-fmt', `${fmt} · ${ranked.length}`), h('div.row.gap-sm', timer, end)),
        h('div.sb-ffa', ranked.map((t, i) => h('span.sb-chip', { style: { borderColor: t.color }, 'data-team-score': t.key, 'data-rec': '', 'data-rec-fill': 'rgba(0,0,0,.5)' },
          h('b', `${i + 1}`), h('span.truncate', t.label), h('span.sb-n', { style: { color: t.color } }, tapsNum(t.score, 11))))));
    }
  }
  /* Score pops on a tile when someone's points go up. */
  function popPoints() {
    const p = st.battle?.points || {};
    for (const [uid, v] of Object.entries(p)) {
      const before = lastPoints[uid];
      if (before != null && v > before) bump(uid, v - before, true);
    }
    lastPoints = { ...p };
    // Places move when anyone's taps do: every competitor's corner follows.
    if (guestMode()) document.querySelectorAll('.stage .tile-live.sb-in .sb-pts[data-points]').forEach(el => mount(el, ptsContent(el.dataset.points)));
  }
  function bump(uid, n, fromServer) {
    const tile = document.querySelector(`.stage [data-seat="${uid}"]`);
    if (!tile) return;
    if (fromServer) { const pts = tile.querySelector('.sb-pts'); if (pts) mount(pts, ptsContent(uid)); }
    if (!fromServer) return; // the tap itself shows a burst; the number moves when the server counts it
    const pop = h('div.score-pop', { style: { left: `${30 + Math.random() * 40}%`, top: '40%', color: tile.style.getPropertyValue('--team') || '#fff' } }, `+${fmtNum(n)}`);
    tile.appendChild(pop); setTimeout(() => pop.remove(), 1000);
  }

  /* ── Countdown and results ── */
  function paintOverlay() {
    const kind = st.phase === 'countdown' ? 'countdown' : st.phase === 'ended' ? 'results' : null;
    if (kind === 'countdown') {
      if (overlayKind !== 'countdown') mount(overlay, h('div.countdown', { 'data-countdown': '1' }, h('span')));
      const span = overlay.querySelector('.countdown span'), text = String(st.countdown);
      if (span.textContent !== text) { span.textContent = text; span.style.animation = 'none'; void span.offsetWidth; span.style.animation = ''; }
    } else if (kind === 'results') {
      if (overlayKind !== 'results') { boardKey = ''; mount(overlay, guestMode() ? guestResults() : results()); paintBoard(); }
    } else if (overlayKind) mount(overlay);
    overlayKind = kind;
  }
  function results() {
    const b = st.battle, { ranked, ffa } = st.standings;
    const w = b.winner || S.winnerOf(b.scores), draw = w === 'draw';
    const win = ranked.find(t => t.key === w);
    const people = win ? win.members.map(u => ({ uid: u, displayName: b.names?.[u] || 'Legend', avatar: b.avatars?.[u] || '' })) : [];
    return h('div.sb-results', { 'data-winner': draw ? 'draw' : w, 'data-stage-results': '1' },
      h('div.w-crown', raw(icon('crown', 38))),
      h('h2', draw ? 'DRAW' : ffa ? 'WINNER' : 'VICTORY'),
      draw ? h('div.muted', 'Evenly matched Legends') : h('div.col.gap-sm', { style: { alignItems: 'center' } },
        h('div.row.gap-sm', people.map(p => avatar(p, people.length > 1 ? 'md' : 'lg', { ring: true }))),
        h('b', { style: { color: win.color } }, ffa ? win.label : `${win.label} · ${people.map(p => p.displayName).join(' & ')}`)),
      h('div.sb-final', ranked.map((t, i) => h('div.sb-final-row', { 'data-final': t.key },
        h('span.sb-rank', String(i + 1)), h('i', { style: { background: t.color } }),
        h('span.grow.truncate', ffa ? t.label : `${t.label}: ${t.members.map(u => b.names?.[u] || 'Legend').join(', ')}`),
        h('b', tapsText(t.score))))),
      // The host chooses what happens next; until then the results stay up and everyone stays on stage.
      isHost ? h('div.sb-next', { 'data-post-battle': '1' },
        h('button.btn.btn-primary', { 'data-rematch': '1', onclick: e => choose(e, () => onRematch?.(b)) }, raw(icon('battle', 18)), 'Battle again'),
        h('button.btn', { 'data-hang-out': '1', 'data-close-battle': '1', onclick: e => choose(e, () => S.closeStageBattle(b.room)) }, 'Just hang out'))
        : h('div.tiny.muted', 'Battle over. Everyone stays on stage while the host decides what\'s next.'));
  }
  /* Host vs Guests results: the winner (or the competitors sharing the top), every competitor's
     place, taps, gifts, result and record, and anyone taken out. The table follows the records
     and late gift lines; the buttons stay put. */
  const board = h('div.sb-final.gb-final', { 'data-guest-final': '1' });
  function guestResults() {
    const b = st.battle, { ranked } = st.standings;
    const w = b.winner || S.winnerOf(b.scores), draw = w === 'draw';
    const top = ranked[0]?.score ?? 0;
    const winners = (draw ? ranked.filter(t => t.score === top) : ranked.filter(t => t.key === w)).map(t => t.members[0]);
    const person = u => ({ uid: u, displayName: b.names?.[u] || 'Legend', avatar: b.avatars?.[u] || '' });
    return h('div.sb-results.gb-results', { 'data-winner': draw ? 'draw' : w, 'data-stage-results': '1', 'data-guest-results': '1' },
      h('div.w-crown', raw(icon('crown', 38))),
      h('h2', draw ? 'DRAW' : 'WINNER'),
      h('div.col.gap-sm', { style: { alignItems: 'center' } },
        h('div.row.gap-sm', winners.map(u => avatar(person(u), winners.length > 3 ? 'sm' : winners.length > 1 ? 'md' : 'lg', { ring: true }))),
        h('b', { 'data-winner-names': '1' }, draw ? `${winners.map(u => person(u).displayName).join(' & ')} share the top` : person(winners[0]).displayName)),
      board,
      isHost ? h('div.sb-next.gb-next', { 'data-post-battle': '1' },
        h('button.btn.btn-primary', { 'data-rematch': '1', onclick: e => choose(e, () => onRematch?.(b)) }, raw(icon('battle', 18)), 'Battle again'),
        h('button.btn', { 'data-new-battle': '1', onclick: e => choose(e, () => onNewBattle?.(b)) }, raw(icon('userPlus', 16)), 'New battle'),
        h('button.btn', { 'data-hang-out': '1', 'data-close-battle': '1', onclick: e => choose(e, () => S.closeStageBattle(b.room)) }, 'Just hang out'),
        h('div.tiny.muted.gb-next-note', 'Battle again invites the same guests; each one answers again.'))
        : h('div.tiny.muted', 'Battle over. Everyone stays on stage while the host decides what\'s next.'));
  }
  function paintBoard() {
    const b = st.battle;
    if (!b || overlayKind !== 'results' || !guestMode() || !board.isConnected) return;
    const { ranked } = st.standings;
    const w = b.winner || S.winnerOf(b.scores), draw = w === 'draw', top = ranked[0]?.score ?? 0;
    const place = places(), out = (b.removed || []).filter(u => b.teamOf?.[u]);
    const rows = ranked.map(t => {
      const u = t.members[0];
      const result = t.key === w ? 'win' : draw && t.score === top ? 'draw' : 'loss';
      return { u, t, result };
    });
    const key = JSON.stringify([rows.map(r => [r.u, r.t.score, r.result]), out, [...records].map(([u, r]) => [u, r?.wins, r?.streak, r?.best, r?.lastBattle]), [...gifts].map(([u, g]) => [u, g.n])]);
    if (key === boardKey) return;
    boardKey = key;
    const recLine = (u, result) => {
      const r = records.get(u);
      // The record shows once this battle is in it (its write is the one that ended the battle).
      if (!r || r.lastBattle !== b.id) return h('span.tiny.muted', { 'data-record-line': u }, '…');
      // Their Host vs Guests record: wins–losses(–draws), the win streak now and their best ever.
      const streak = r.streak > 0 ? ` · ${fmtNum(r.streak)} win streak` : '';
      return h('span.tiny.gb-recline', { 'data-record-line': u, 'data-wins': String(r.wins), 'data-losses': String(r.losses), 'data-draws': String(r.draws), 'data-streak': String(r.streak), 'data-best': String(r.best),
        title: `${fmtNum(r.wins)} ${r.wins === 1 ? 'win' : 'wins'}, ${fmtNum(r.losses)} ${r.losses === 1 ? 'loss' : 'losses'}, ${fmtNum(r.draws)} ${r.draws === 1 ? 'draw' : 'draws'} · best win streak ${fmtNum(r.best)}` },
        `Record ${fmtNum(r.wins)}–${fmtNum(r.losses)}${r.draws ? `–${fmtNum(r.draws)}` : ''}${streak}${r.best > r.streak ? ` · best ${fmtNum(r.best)}` : result === 'win' && r.best === r.streak && r.streak > 1 ? ' · best ever' : ''}`);
    };
    mount(board,
      ...rows.map(({ u, t, result }) => h(`div.sb-final-row.gb-row.gb-${result}`, { 'data-final': t.key, 'data-competitor': u, 'data-result': result },
        h('span.sb-rank', String(place.get(u))), recPhoto(avatar({ displayName: b.names?.[u] || 'Legend', avatar: b.avatars?.[u] || '' }, 'sm')),
        h('div.grow.gb-who', h('div.truncate', { style: { fontWeight: 800 } }, b.names?.[u] || 'Legend', u === b.room ? h('span.tiny.muted', ' · host') : null), recLine(u, result)),
        h('div.gb-nums', h('b', { 'data-final-taps': String(t.score) }, tapsText(t.score)), h('span.tiny.muted', { 'data-final-gifts': String(gifts.get(u)?.n || 0) }, giftsText(gifts.get(u)?.n || 0))),
        h(`span.gb-badge.gb-${result}`, result === 'win' ? 'WIN' : result === 'draw' ? 'DRAW' : 'LOSS'))),
      ...out.map(u => h('div.sb-final-row.gb-row.gb-out', { 'data-competitor': u, 'data-result': 'out' },
        h('span.sb-rank', '–'), recPhoto(avatar({ displayName: b.names?.[u] || 'Legend', avatar: b.avatars?.[u] || '' }, 'sm')),
        h('div.grow.gb-who', h('div.truncate', { style: { fontWeight: 800 } }, b.names?.[u] || 'Legend'), h('span.tiny.muted', 'Taken out: no result')),
        h('div.gb-nums', h('b', tapsText(b.points?.[u] || 0)), h('span.tiny.muted', giftsText(gifts.get(u)?.n || 0))),
        h('span.gb-badge.gb-out', 'OUT'))),
      b.hostPlays ? null : h('div.tiny.muted.gb-host-note', { 'data-host-spectated': '1' }, `${b.names?.[b.room] || 'The host'} hosted this battle: no result for the host.`));
  }
  /* The buttons lock while one choice is being saved; a failed choice unlocks them. */
  async function choose(e, run) {
    const btns = [...e.currentTarget.parentNode.querySelectorAll('button')];
    btns.forEach(x => { x.disabled = true; });
    try { await run(); } catch (x) { toast(errMsg(x), { type: 'error' }); btns.forEach(y => { y.disabled = false; }); }
  }

  function endEarly() {
    confirmSheet({ title: 'End this battle?', message: 'The battle stops without a winner. Everyone stays on stage and the live carries on.', confirm: 'End battle', danger: true })
      .then(ok => ok && S.cancelStageBattle(battleId).catch(e => toast(errMsg(e), { type: 'error' })));
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true; session.destroy(); hud.remove(); overlay.remove();
    recUnsubs.forEach(f => f()); recUnsubs.clear();
  }
  return ctl;
}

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
 * mountStageBattle(layer, opts) → { id, active, arrange(people), decorate(tile, uid), hud, destroy() }
 */
import { h, raw, mount } from '../core/dom.js';
import { icon } from './icons.js';
import { avatar } from './components.js';
import { toast, errMsg } from './toast.js';
import { confirmSheet } from './sheet.js';
import { fmtNum, fmtTimer } from '../core/format.js';
import { burst } from './flame.js';
import * as S from '../services/battle-session.js';

/* A tap total, marked with the Flame (the tap button's icon). */
const tapsNum = (n, size = 12) => [raw(icon('flame', size)), fmtNum(n || 0)];
const tapsText = n => `${fmtNum(n || 0)} ${n === 1 ? 'tap' : 'taps'}`;

export function mountStageBattle(layer, { battleId, me, isHost, onChange, onGift, onRematch }) {
  let st = { battle: null, phase: 'none', standings: { teams: [], ranked: [] } };
  let lastPoints = {}, overlayKind = null, destroyed = false, hudKey = '';
  const hud = h('div.sb-hud', { 'data-stage-battle': battleId, 'data-rec': 'bg', 'data-rec-fill': 'rgba(2,6,18,.72)' });
  // One button for the whole battle: the bar is redrawn as the scores and the timer change, and a
  // tap must not land on a button that was replaced between finger down and finger up.
  const endBtn = isHost ? h('button.chip', { 'data-stage-battle-end': '1', onclick: endEarly }, 'End battle') : null;
  const overlay = h('div.sb-overlay');
  mount(layer, hud, overlay);

  const session = new S.BattleSession({ battleId, isHost, onChange: s => {
    const was = ctl.active;
    st = s;
    paintHud(); paintOverlay(); popPoints();
    if (ctl.active !== was || s.phase !== ctl._phase) { ctl._phase = s.phase; onChange?.(); }
  } });

  const ctl = {
    id: battleId, hud, _phase: 'none',
    get active() { return session.active; },
    get battle() { return st.battle; },
    get phase() { return st.phase; },
    /** Battling people first (grouped by team), then the bench. */
    arrange(people) {
      const b = st.battle;
      if (!b) return { main: people, bench: [] };
      const inB = people.filter(p => b.teamOf?.[p.uid]);
      const bench = people.filter(p => !b.teamOf?.[p.uid]);
      if (b.format === 'ffa' || !inB.length) return { main: inB.length ? inB : people, bench: inB.length ? bench : [] };
      // Grouped by team; the stage puts one team per column or per row (ui/stage-layout.js).
      const main = [], sizes = [];
      st.standings.teams.forEach(t => { const m = inB.filter(p => b.teamOf[p.uid] === t.key); if (m.length) { main.push(...m); sizes.push(m.length); } });
      return { main, bench, team: sizes.length >= 2 ? sizes : null };
    },
    /** Team colour, points and Flame / Gift buttons on a battling person's tile. */
    decorate(tile, person) {
      const b = st.battle; const team = b?.teamOf?.[person.uid];
      if (!team) { tile.classList.add('sb-bench'); return; }
      const i = S.TEAM_KEYS.indexOf(team);
      tile.classList.add('sb-in'); tile.style.setProperty('--team', S.TEAM_COLORS[i]);
      tile.dataset.team = team;
      tile.append(h('span.sb-pts', { 'data-points': person.uid, 'data-rec': '', 'data-rec-fill': S.TEAM_COLORS[i], title: 'Taps' }, tapsNum(b.points?.[person.uid], 11)));
      if (person.uid === me || !['countdown', 'live'].includes(st.phase)) return;
      tile.append(h('div.sb-actions',
        h('button.round-btn.lit.sb-flame', { 'aria-label': `Send flames to ${person.name}`, 'data-stage-flame': person.uid, onclick: e => {
          if (st.phase !== 'live') return toast(st.phase === 'countdown' ? 'The battle is about to start…' : 'This battle is over.');
          S.stageFlame(battleId, person.uid);
          bump(person.uid, 1);
          const r = e.currentTarget.getBoundingClientRect(); burst(r.left + r.width / 2, r.top, 8);
        } }, raw(icon('flame', 18))),
        h('button.round-btn.gold.sb-gift', { 'aria-label': `Send a gift to ${person.name}`, title: 'Gift', 'data-stage-gift': person.uid, onclick: () => onGift?.(person) }, raw(icon('gift', 16)))));
    },
    destroy,
  };

  /* ── Score bar ── */
  function paintHud() {
    const b = st.battle;
    if (!b || !session.active) { hud.classList.add('hidden'); hudKey = ''; return; }
    hud.classList.remove('hidden');
    const { teams, ranked, ffa } = st.standings;
    const timerText = st.phase === 'countdown' ? fmtTimer(b.durationSec) : st.phase === 'live' ? fmtTimer(st.left) : st.phase === 'ended' ? 'FINAL' : '00:00';
    const hot = st.phase === 'live' && st.left <= 10;
    const end = ['countdown', 'live'].includes(st.phase) ? endBtn : null;
    const fmt = S.FORMATS[b.format]?.label || '';
    // The session reports 4 times a second: redraw only when something shown has changed.
    const key = JSON.stringify([timerText, hot, !!end, fmt, ffa, teams.map(t => [t.key, t.score, t.label, t.color]), ranked.map(t => [t.key, t.score, t.label, t.color])]);
    if (key === hudKey) return;
    hudKey = key;
    const timer = h(`span.sb-timer${hot ? '.hot' : ''}`, { 'data-battle-timer': '1', 'data-rec': '' }, timerText);
    if (!ffa && teams.length === 2) {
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
  }
  function bump(uid, n, fromServer) {
    const tile = document.querySelector(`.stage [data-seat="${uid}"]`);
    if (!tile) return;
    if (fromServer) { const pts = tile.querySelector('.sb-pts'); if (pts) mount(pts, tapsNum(st.battle.points[uid], 11)); }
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
      if (overlayKind !== 'results') mount(overlay, results());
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
  /* Both buttons lock while one choice is being saved; a failed choice unlocks them. */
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
  }
  return ctl;
}

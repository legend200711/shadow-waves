/**
 * battle-ui.js — a Live Battle with another live (a duel), on this live's own stage.
 *
 * The duel uses the same co-host video stage as everything else on a live (see views/live-room.js
 * and ui/stage-layout.js): this room's host and the opponent (the other live's host) side by side
 * in two equal boxes, this live's co-hosts small below them, nobody disconnected. This module adds
 *   • the score bar (each side's live tap total) and the timer, under the top bar;
 *   • on each side's box: its colour and the Flame (tap) / Gift buttons, and score pops;
 *   • the 3-2-1 countdown and the winner, after which the stage goes back to co-hosting.
 * Only taps score; gifts never change the score. The opponent's video and voice are pulled from
 * their live room (phone-to-phone) as a receive-only viewer, or from the link when the two lives
 * already co-host. All timing derives from the battle doc (startsAt / endsAt), so every viewer
 * sees the same phase without a server tick.
 *
 * mountBattle(container, opts) → { id, active, hud, opponent, note, participant(), decorate(tile, person),
 *   audioTracks(), refresh(), destroy() }
 */
import { h, raw, mount } from '../core/dom.js';
import { icon } from './icons.js';
import { avatar } from './components.js';
import { toast, errMsg } from './toast.js';
import { confirmSheet } from './sheet.js';
import { fmtNum, fmtTimer } from '../core/format.js';
import * as B from '../services/battles.js';
import * as L from '../services/live.js';
import { LiveStage, LiveUnavailableError } from '../services/media.js';
import { burst } from './flame.js';

const WINNER_MS = 9000;
const taps = n => `${fmtNum(n || 0)} ${n === 1 ? 'tap' : 'taps'}`;

export function mountBattle(container, { battleId, hostUid, isHost, getLink, onActiveChange, onChange, onGift }) {
  let battle = null, phase = 'none', destroyed = false, active = false;
  let oppStage = null, oppParts = [], oppUid = null, oppNote = '';
  let borrowed = null, unBorrow = [];
  let finalizing = false, unlinkTimer = null, endedSeenAt = 0;
  const audioEls = new Map();

  /* ── Score bar + timer (data-rec: drawn into the host's live replay recording) ── */
  const barA = h('div.bb-a', { 'data-rec': '', 'data-rec-fill': '#2f8cff' }, '0'), barB = h('div.bb-b', { 'data-rec': '', 'data-rec-fill': '#9a55ff' }, '0'), spark = h('div.bb-spark');
  const timer = h('div.battle-timer', { 'data-battle-timer': '1', 'data-rec': '' }, '--:--');
  const nameL = h('span.pill.pill-dark.bm-a', { 'data-rec': '' }), nameR = h('span.pill.pill-dark.bm-b', { 'data-rec': '' });
  const forfeitBtn = isHost ? h('button.chip', { 'data-battle-end': '1', onclick: forfeit }, 'End battle') : null;
  const hud = h('div.battle-hud', { 'data-battle': battleId }, h('div.battle-bar', barA, barB, spark),
    h('div.battle-meta', nameL, h('div.row.gap-sm', h('span.vs', { 'data-rec': '', 'data-rec-fill': '#7a6bff' }, 'VS'), timer, forfeitBtn), nameR));
  const overlay = h('div');
  const root = h('div', { style: { display: 'contents' } }, hud, overlay);

  /* ── Sides: this room's host is always on the left ── */
  const sideOf = uid => (battle && uid === battle.a ? 'A' : 'B');
  const nameOf = uid => (battle ? (uid === battle.a ? battle.aName : battle.bName) : '') || 'Legend';
  const avatarOf = uid => (battle ? (uid === battle.a ? battle.aAvatar : battle.bAvatar) : '') || '';

  const ctl = {
    id: battleId, hud,
    get active() { return active; },
    /** The other live's host, once the battle has started: { uid, name, avatar }. */
    get opponent() { return oppUid ? { uid: oppUid, name: nameOf(oppUid), avatar: avatarOf(oppUid) } : null; },
    get note() { return oppNote; },
    /** The opponent's camera and microphone (from their live), when connected. */
    participant: () => oppParts.find(p => p.identity === oppUid) || null,
    /** Side colour, Flame (tap) and Gift buttons on the two hosts' boxes; co-hosts on the bench stay as they are. */
    decorate(tile, person) {
      if (!battle || (person.uid !== hostUid && person.uid !== oppUid)) { tile.classList.add('sb-bench'); tile.dataset.duelGuest = '1'; return; }
      const side = sideOf(person.uid);
      tile.classList.add('duel-side', person.uid === hostUid ? 'duel-left' : 'duel-right');
      tile.dataset.side = person.uid === hostUid ? 'left' : 'right';
      tile.dataset.duelSide = side;
      tile.append(h('div.sb-actions',
        h('button.round-btn.lit', {
          'aria-label': `Send flames to ${nameOf(person.uid)}`, 'data-battle-flame': side,
          onclick: e => {
            if (phase !== 'live') { toast(phase === 'countdown' ? 'The battle is about to start…' : 'This battle is over.'); return; }
            B.battleFlame(battleId, side);
            L.liveFlame(person.uid);
            const r = e.currentTarget.getBoundingClientRect();
            burst(r.left + r.width / 2, r.top, 8);
          },
        }, raw(icon('flame', 18))),
        h('button.round-btn.gold.sb-gift', { 'aria-label': `Send a gift to ${nameOf(person.uid)}`, title: 'Gift', 'data-battle-gift': side, onclick: () => onGift?.(side, { uid: person.uid, displayName: nameOf(person.uid), name: nameOf(person.uid), avatar: avatarOf(person.uid) }) }, raw(icon('gift', 16)))));
    },
    refresh: () => syncOpponentAudio(),
    destroy,
    // The opponent's audio, for the host's live replay recording.
    audioTracks: () => oppParts.filter(p => !p.isLocal && p.audio?.mediaStreamTrack).map(p => p.audio.mediaStreamTrack),
  };

  /* The opponent's room audio (their host and co-hosts): played while the duel is on screen. */
  function syncOpponentAudio() {
    const live = new Set();
    if (active) oppParts.forEach(p => {
      if (!p.audio) return;
      live.add(p.audio.sid);
      if (!audioEls.has(p.audio.sid)) {
        const a = p.audio.attach(); a.hidden = true; document.body.appendChild(a);
        audioEls.set(p.audio.sid, { track: p.audio, el: a });
      }
    });
    for (const [sid, { track, el }] of audioEls) if (!live.has(sid)) { track.detach(el); el.remove(); audioEls.delete(sid); }
  }
  function partsChanged(ps) { oppParts = ps; syncOpponentAudio(); if (active) onChange?.(); }

  async function connectOpponent() {
    if (oppStage || borrowed || !oppUid || destroyed) return;
    // Battling the live this one co-hosts with: use the link's connection to them (nothing
    // new opens, nothing closes when the battle ends). If the link ends mid-battle, connect.
    const link = getLink?.(oppUid);
    if (link) {
      borrowed = link;
      unBorrow = [link.onParts(partsChanged), link.onGone(() => { unBorrow.forEach(f => f()); unBorrow = []; borrowed = null; partsChanged([]); connectOpponent(); })];
      partsChanged(link.parts());
      return;
    }
    oppStage = new LiveStage({ onUpdate: partsChanged });
    try {
      await oppStage.connect(L.roomNameFor(oppUid), { publish: false });
      if (destroyed) oppStage.disconnect();
    } catch (e) {
      oppNote = e instanceof LiveUnavailableError ? 'Opponent video unavailable' : 'Could not load opponent video';
      console.warn('[battle] opponent stage', e);
      if (active) onChange?.();
    }
  }

  /* ── Scores ── */
  let lastA = null, lastB = null;
  function paintScores() {
    const a = battle.scoreA || 0, b = battle.scoreB || 0;
    const leftIsA = hostUid === battle.a;
    const [l, r] = leftIsA ? [a, b] : [b, a];
    // Each side's tap total (the flame is the tap button's icon).
    mount(barA, raw(icon('flame', 12)), fmtNum(l)); mount(barB, fmtNum(r), raw(icon('flame', 12)));
    const total = l + r, pct = total ? Math.max(12, Math.min(88, (l / total) * 100)) : 50;
    barA.style.flexGrow = String(pct); barB.style.flexGrow = String(100 - pct);
    spark.style.left = pct + '%';
    if (lastA != null && a > lastA) scorePop(battle.a, a - lastA, 'var(--side-a)');
    if (lastB != null && b > lastB) scorePop(battle.b, b - lastB, 'var(--side-b)');
    lastA = a; lastB = b;
    nameL.textContent = nameOf(hostUid);
    nameR.textContent = nameOf(oppUid);
  }
  function scorePop(uid, n, color) {
    const tile = document.querySelector(`.stage [data-seat="${uid}"]`);
    if (!tile) return;
    const p = h('div.score-pop', { style: { left: `${30 + Math.random() * 40}%`, top: '45%', color } }, `+${fmtNum(n)}`);
    tile.appendChild(p);
    setTimeout(() => p.remove(), 1000);
  }

  /* ── Phase loop ── */
  function setActive(v) {
    if (active === v) return;
    active = v;
    root.style.display = v ? 'contents' : 'none';
    syncOpponentAudio();
    onActiveChange?.(v);
  }
  function tick() {
    if (!battle || destroyed) return;
    const now = Date.now();
    phase = B.phaseOf(battle, now);
    if (phase === 'countdown') {
      const s = Math.ceil((battle.startsAt - now) / 1000);
      timer.textContent = fmtTimer(battle.durationSec);
      timer.classList.remove('hot');
      showOverlay('countdown', String(Math.max(1, s)));
    } else if (phase === 'live') {
      const left = Math.max(0, Math.ceil((battle.endsAt - now) / 1000));
      timer.textContent = fmtTimer(left);
      timer.classList.toggle('hot', left <= 10);
      showOverlay(null);
    } else if (phase === 'finishing') {
      timer.textContent = '00:00'; timer.classList.remove('hot');
      showOverlay(null);
      // The winner is decided once the last taps are in (sent every 0.9 s, accepted until 2 s after the end).
      if (isHost && !finalizing && now >= battle.endsAt + B.TAP_WINDOW_MS) {
        finalizing = true;
        B.finalizeBattle(battleId).catch(e => console.warn('[battle] finalize', e.code || e)).finally(() => setTimeout(() => { finalizing = false; }, 3000));
      }
    } else if (phase === 'ended') {
      timer.textContent = 'FINAL'; timer.classList.remove('hot');
      if (!endedSeenAt) endedSeenAt = now;
      showOverlay('winner');
      if (now - endedSeenAt > WINNER_MS) { showOverlay(null); setActive(false); }
      if (isHost && !unlinkTimer) unlinkTimer = setTimeout(() => B.unlinkRoom(), WINNER_MS + 1000);
    }
    if (forfeitBtn) forfeitBtn.hidden = !(phase === 'countdown' || phase === 'live');
  }

  let overlayKind = null;
  function showOverlay(kind, text) {
    if (kind === 'countdown') {
      if (overlayKind !== 'countdown') mount(overlay, h('div.countdown', { 'data-countdown': '1' }, h('span')));
      const span = overlay.querySelector('.countdown span');
      if (span.textContent !== text) { span.textContent = text; span.style.animation = 'none'; void span.offsetWidth; span.style.animation = ''; }
    } else if (kind === 'winner') {
      if (overlayKind !== 'winner') {
        const w = battle.winner;
        const draw = w === 'draw' || !w;
        mount(overlay, h('div.winner', { 'data-winner': draw ? 'draw' : w },
          h('div.col.gap-sm', { style: { alignItems: 'center' } },
            h('div.w-crown', raw(icon('crown', 64))),
            draw ? h('h2', 'DRAW') : h('h2', 'VICTORY'),
            draw ? h('div.muted', 'Evenly matched Legends') : h('div.col.gap-sm', { style: { alignItems: 'center' } },
              avatar({ displayName: nameOf(w), avatar: avatarOf(w) }, 'xl', { ring: true }), h('b', nameOf(w))),
            h('div.row.gap', h('span.pill', { style: { background: 'var(--side-a)' }, 'data-final-taps': 'A' }, `${battle.aName}: ${taps(battle.scoreA)}`),
              h('span.pill', { style: { background: 'var(--side-b)' }, 'data-final-taps': 'B' }, `${battle.bName}: ${taps(battle.scoreB)}`)))));
      }
    } else if (overlayKind) mount(overlay);
    overlayKind = kind;
  }

  function forfeit() {
    confirmSheet({ title: 'End this battle?', message: 'The battle will be cancelled for both rooms without a winner.', confirm: 'End battle', danger: true })
      .then(ok => ok && B.cancelBattle(battleId).catch(e => toast(errMsg(e), { type: 'error' })));
  }

  /* ── Wiring ── */
  root.style.display = 'none';
  mount(container, root);
  let built = false;
  const unsub = B.watchBattle(battleId, b => {
    if (destroyed) return;
    battle = b;
    if (!b) { setActive(false); if (isHost) B.unlinkRoom(); return; }
    if (b.status === 'declined' || b.status === 'cancelled') {
      if (active && b.status === 'cancelled') toast('The battle was ended early.');
      setActive(false);
      if (isHost) B.unlinkRoom();
      return;
    }
    if (b.status === 'invited') return; // not started yet
    if (!built) {
      built = true;
      oppUid = hostUid === b.a ? b.b : b.a;
      connectOpponent();
    }
    // A late joiner who arrives long after the end just sees the normal stage.
    if (b.status === 'ended' && !active && b.endsAt && Date.now() - b.endsAt > WINNER_MS + 15000) { if (isHost) B.unlinkRoom(); return; }
    setActive(true);
    paintScores(); tick();
  });
  const iv = setInterval(tick, 250);

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    unsub(); clearInterval(iv); clearTimeout(unlinkTimer);
    oppStage?.disconnect();
    unBorrow.forEach(f => f()); unBorrow = []; borrowed = null;
    for (const { track, el } of audioEls.values()) { try { track.detach(el); } catch {} el.remove(); }
    audioEls.clear();
    root.remove();
    if (active) { active = false; onActiveChange?.(false); }
  }
  return ctl;
}

/**
 * battle-ui.js — Live Battle overlay for a live room.
 *
 * Renders a split stage (this room's host on the left, the opponent on the right),
 * a score bar (each side's live tap total) + timer HUD, countdown / winner overlays, per-side
 * flame + gift buttons and score pops. Only taps score; gifts never change the score.
 * The opponent's video is pulled from their live room (phone-to-phone) as a
 * receive-only viewer. All timing derives from the battle doc (startsAt / endsAt),
 * so every viewer sees the same phase without a server tick.
 *
 * mountBattle(container, opts) → { id, active, refresh(), destroy() }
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

export function mountBattle(container, { battleId, hostUid, me, isHost, getParticipants, getPeople, getLink, onActiveChange, onGift }) {
  let battle = null, phase = 'none', destroyed = false, active = false;
  let oppStage = null, oppParts = [], oppUid = null, oppNote = '';
  let borrowed = null, unBorrow = [];
  let finalizing = false, unlinkTimer = null, endedSeenAt = 0;
  const audioEls = new Map();
  const ctl = { id: battleId, get active() { return active; }, refresh: () => paintSides(), destroy,
    // The opponent's audio, for the host's live replay recording.
    audioTracks: () => oppParts.filter(p => !p.isLocal && p.audio?.mediaStreamTrack).map(p => p.audio.mediaStreamTrack) };

  /* ── DOM ── */
  const sideL = h('div.side.a', { 'data-side': 'left' });
  // This live's co-hosts: still connected during a duel, shown small on the host's side.
  const bench = h('div.duel-bench', { 'data-duel-bench': '1' }); const benchEls = new Map();
  const sideR = h('div.side.b', { 'data-side': 'right' });
  // data-rec: drawn into the host's live replay recording (media/stage-recorder.js).
  const split = h('div.battle-split', { 'data-battle': battleId }, sideL, sideR, h('div.vs', { 'data-rec': '', 'data-rec-fill': '#7a6bff' }, 'VS'));
  const barA = h('div.bb-a', { 'data-rec': '', 'data-rec-fill': '#2f8cff' }, '0'), barB = h('div.bb-b', { 'data-rec': '', 'data-rec-fill': '#9a55ff' }, '0'), spark = h('div.bb-spark');
  const timer = h('div.battle-timer', { 'data-battle-timer': '1', 'data-rec': '' }, '--:--');
  const nameL = h('span.pill.pill-dark', { 'data-rec': '' }), nameR = h('span.pill.pill-dark', { 'data-rec': '' });
  const forfeitBtn = isHost ? h('button.chip', { 'data-battle-end': '1', onclick: forfeit }, 'End battle') : null;
  const hud = h('div.battle-hud', h('div.battle-bar', barA, barB, spark),
    h('div.battle-meta', nameL, h('div.row.gap-sm', timer, forfeitBtn), nameR));
  const overlay = h('div');
  const root = h('div', { style: { display: 'contents' } }, split, hud, overlay);

  /* ── Sides: left is always this room's host ── */
  const sideOf = uid => (battle && uid === battle.a ? 'A' : 'B');
  const leftUid = () => hostUid;
  const nameOf = uid => (battle ? (uid === battle.a ? battle.aName : battle.bName) : '') || 'Legend';
  const avatarOf = uid => (battle ? (uid === battle.a ? battle.aAvatar : battle.bAvatar) : '') || '';

  function sideActions(uid, el) {
    const side = sideOf(uid);
    const flameBtn = h('button.round-btn.lit', {
      'aria-label': `Send flames to ${nameOf(uid)}`, 'data-battle-flame': side,
      onclick: e => {
        if (phase !== 'live') { toast(phase === 'countdown' ? 'The battle is about to start…' : 'This battle is over.'); return; }
        B.battleFlame(battleId, side);
        L.liveFlame(uid);
        const r = e.currentTarget.getBoundingClientRect();
        burst(r.left + r.width / 2, r.top, 8);
      },
    }, raw(icon('flame', 22)));
    const giftBtn = h('button.chip', {
      'data-battle-gift': side,
      onclick: () => onGift?.(side, { uid, displayName: nameOf(uid), name: nameOf(uid), avatar: avatarOf(uid) }),
    }, raw(icon('gift', 14)), 'Gift');
    // Placed under the score HUD, clear of the chat overlay at the bottom.
    el.append(h('div.side-actions', flameBtn, giftBtn));
  }

  function attachInto(el, track, mirror) {
    let v = el.querySelector('video');
    if (!v || v._sid !== track.sid) {
      v?.remove();
      v = track.attach(); v.muted = true; v.playsInline = true; v._sid = track.sid;
      el.prepend(v);
    }
    el.classList.toggle('mirror', !!mirror);
  }
  function placeholder(el, uid, note) {
    el.querySelector('video')?.remove();
    let ph = el.querySelector('.tl-ph');
    if (!ph) { ph = h('div.tl-ph'); el.prepend(ph); }
    mount(ph, h('div.col.gap-sm', { style: { alignItems: 'center' } },
      avatar({ displayName: nameOf(uid), avatar: avatarOf(uid) }, 'xl', { ring: true }),
      h('span.tiny.muted', note)));
  }

  function paintSides() {
    if (!battle || destroyed) return;
    const lUid = leftUid();
    const lp = (getParticipants?.() || []).find(p => p.identity === lUid);
    if (lp?.video) { sideL.querySelector('.tl-ph')?.remove(); attachInto(sideL, lp.video, lp.isLocal); }
    else placeholder(sideL, lUid, lp ? 'Camera off' : 'Connecting…');
    paintBench(); requestAnimationFrame(frame);
    const rp = oppParts.find(p => p.identity === oppUid);
    if (rp?.video) { sideR.querySelector('.tl-ph')?.remove(); attachInto(sideR, rp.video, false); }
    else placeholder(sideR, oppUid, oppNote || (rp ? 'Camera off' : 'Connecting…'));
    // Opponent room audio (the opponent host and their co-hosts).
    const live = new Set();
    oppParts.forEach(p => {
      if (!p.audio) return;
      live.add(p.audio.sid);
      if (!audioEls.has(p.audio.sid)) {
        const a = p.audio.attach(); a.hidden = true; document.body.appendChild(a);
        audioEls.set(p.audio.sid, { track: p.audio, el: a });
      }
    });
    for (const [sid, { track, el }] of audioEls) if (!live.has(sid)) { track.detach(el); el.remove(); audioEls.delete(sid); }
  }

  function paintBench() {
    const names = new Map((getPeople?.() || []).map(p => [p.uid, p.name]));
    const guests = (getParticipants?.() || []).filter(p => p.identity !== hostUid && names.has(p.identity));
    const keep = new Set();
    for (const p of guests) {
      keep.add(p.identity);
      let x = benchEls.get(p.identity);
      if (!x) { x = { el: h('div.duel-mini', { 'data-duel-guest': p.identity, 'data-rec': 'bg', 'data-rec-fill': '#03060d' }, h('span', { 'data-rec': '' }, names.get(p.identity))), sid: null }; benchEls.set(p.identity, x); }
      if (p.video && x.sid !== p.video.sid) { x.el.querySelector('video')?.remove(); const v = p.video.attach(); v.muted = true; v.playsInline = true; x.el.prepend(v); x.sid = p.video.sid; }
      if (!p.video && x.sid) { x.el.querySelector('video')?.remove(); x.sid = null; }
      x.el.classList.toggle('mirror', !!p.isLocal);
      if (x.el.parentNode !== bench) bench.appendChild(x.el);
    }
    for (const [uid, x] of benchEls) if (!keep.has(uid)) { x.el.remove(); benchEls.delete(uid); }
    if (bench.parentNode !== sideL) sideL.appendChild(bench);
  }

  async function connectOpponent() {
    if (oppStage || borrowed || !oppUid || destroyed) return;
    // Battling the live this one co-hosts with: use the link's connection to them (nothing
    // new opens, nothing closes when the battle ends). If the link ends mid-battle, connect.
    const link = getLink?.(oppUid);
    if (link) {
      borrowed = link; oppParts = link.parts();
      unBorrow = [link.onParts(ps => { oppParts = ps; paintSides(); }), link.onGone(() => { unBorrow.forEach(f => f()); unBorrow = []; borrowed = null; oppParts = []; connectOpponent(); })];
      paintSides();
      return;
    }
    oppStage = new LiveStage({ onUpdate: ps => { oppParts = ps; paintSides(); } });
    try {
      await oppStage.connect(L.roomNameFor(oppUid), { publish: false });
      if (destroyed) oppStage.disconnect();
    } catch (e) {
      oppNote = e instanceof LiveUnavailableError ? 'Opponent video unavailable' : 'Could not load opponent video';
      console.warn('[battle] opponent stage', e);
      paintSides();
    }
  }

  /* ── Scores ── */
  let lastA = null, lastB = null;
  function paintScores() {
    const a = battle.scoreA || 0, b = battle.scoreB || 0;
    const leftIsA = leftUid() === battle.a;
    const [l, r] = leftIsA ? [a, b] : [b, a];
    // Each side's tap total (the flame is the tap button's icon).
    mount(barA, raw(icon('flame', 12)), fmtNum(l)); mount(barB, fmtNum(r), raw(icon('flame', 12)));
    const total = l + r, pct = total ? Math.max(12, Math.min(88, (l / total) * 100)) : 50;
    barA.style.flexGrow = String(pct); barB.style.flexGrow = String(100 - pct);
    spark.style.left = pct + '%';
    if (lastA != null && a > lastA) scorePop(leftIsA ? sideL : sideR, a - lastA, 'var(--side-a)');
    if (lastB != null && b > lastB) scorePop(leftIsA ? sideR : sideL, b - lastB, 'var(--side-b)');
    lastA = a; lastB = b;
    nameL.textContent = nameOf(leftUid());
    nameR.textContent = nameOf(oppUid);
  }
  function scorePop(sideEl, n, color) {
    const p = h('div.score-pop', { style: { left: `${30 + Math.random() * 40}%`, top: '45%', color } }, `+${fmtNum(n)}`);
    sideEl.appendChild(p);
    setTimeout(() => p.remove(), 1000);
  }

  /* ── Phase loop ── */
  function setActive(v) {
    if (active === v) return;
    active = v;
    root.style.display = v ? 'contents' : 'none';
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
  /* Framing: each camera is shown whole (object-fit: contain, its own shape, nothing cropped or
     zoomed), centred in the part of its panel that the score bar, names, flame / gift buttons
     and the bottom bar leave clear, so no head sits under them. Both panels use the same area. */
  function frame() {
    if (destroyed) return;
    const S = split.getBoundingClientRect(); if (!S.height) return;
    const bottomOf = els => Math.max(S.top, ...els.filter(e => e && e.getBoundingClientRect().height).map(e => e.getBoundingClientRect().bottom));
    const top = bottomOf([hud, ...split.querySelectorAll('.side-actions'), bench.children.length ? bench : null]) - S.top + 6;
    const bar = container.closest('.room')?.querySelector('.room-bar');
    const bt = bar?.getBoundingClientRect();
    const bottom = bt?.height ? Math.max(0, S.bottom - bt.top) + 6 : 0;
    split.style.setProperty('--duel-top', `${Math.round(Math.max(0, top))}px`);
    split.style.setProperty('--duel-bottom', `${Math.round(bottom)}px`);
  }
  const framer = new ResizeObserver(() => frame()); framer.observe(split); framer.observe(hud); framer.observe(bench);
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
      sideActions(leftUid(), sideL);
      sideActions(oppUid, sideR);
      connectOpponent();
    }
    // A late joiner who arrives long after the end just sees the normal stage.
    if (b.status === 'ended' && !active && b.endsAt && Date.now() - b.endsAt > WINNER_MS + 15000) { if (isHost) B.unlinkRoom(); return; }
    setActive(true);
    paintScores(); paintSides(); tick();
  });
  const iv = setInterval(tick, 250);

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    unsub(); clearInterval(iv); clearTimeout(unlinkTimer); framer.disconnect();
    oppStage?.disconnect();
    unBorrow.forEach(f => f()); unBorrow = []; borrowed = null;
    for (const { track, el } of audioEls.values()) { try { track.detach(el); } catch {} el.remove(); }
    audioEls.clear();
    root.remove();
    if (active) { active = false; onActiveChange?.(false); }
  }
  return ctl;
}

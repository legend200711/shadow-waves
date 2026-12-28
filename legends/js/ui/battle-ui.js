/**
 * battle-ui.js — a HOST VS HOST battle (a duel with another live), on this live's own stage.
 *
 * A battle is not a livestream: both hosts stay in their own lives the whole time. The duel uses
 * the same co-host video stage as everything else on a live (see views/live-room.js and
 * ui/stage-layout.js): this room's host and the opponent (the other live's host) in one of the
 * battle layouts the host picks (room.battleLayout), the guests of both lives small below them,
 * each under their own host, nobody disconnected. This module adds
 *   • preparation: both hosts, the battle's length and round, and a countdown;
 *   • the score bar (each side's live tap total), the timer, and who leads and by how much;
 *   • on each side's box: its colour, the Flame (tap) / Gift buttons, score pops and gift events,
 *     and in its top-left corner the host's Host vs Host record (lifetime wins and current win
 *     streak, battleStats/{uid}), live: it updates on every phone the moment a battle is counted;
 *   • the results: winner, final taps, the series (rounds, score, wins in a row) and, for each
 *     host on their own live, Battle again (choose 1, 3 or 5 minutes) / Keep hanging out /
 *     End co-hosting. They stay until the host picks; nobody's live or link ends with them.
 * Only taps score; gifts never change the score. The opponent's video and voice come from the
 * link between the two lives (accepting a battle links them), or, while there is none, from
 * their live room as a receive-only viewer. All timing derives from the battle doc (startsAt /
 * endsAt, server time) and the server's clock (core/clock.js), so every phone agrees.
 *
 * mountBattle(container, opts) → { id, active, phase, battle, hud, opponent, note, lead,
 *   opponentGone, participant(), theirGuests(), parts(), sync(), decorate(tile, person), setInvites(list), giftEvent(msg),
 *   audioTracks(), refresh(), destroy() }
 */
import { giftingOpen } from '../core/android-app.js';
import { h, raw, mount } from '../core/dom.js';
import { icon } from './icons.js';
import { avatar } from './components.js';
import { toast, errMsg } from './toast.js';
import { confirmSheet } from './sheet.js';
import { fmtNum, fmtTimer } from '../core/format.js';
import * as B from '../services/battles.js';
import * as L from '../services/live.js';
import { LiveStage, LiveUnavailableError } from '../services/media.js';
import { guestsShown } from '../../shared/live-video.js';
import { partnerPolicy } from './live-link.js';
import { burst } from './flame.js';

// While the two lives' link is being set up, wait this long for it before opening a second
// connection to the opponent's live.
const LINK_WAIT_MS = 12000;
const LENGTHS = B.DUEL_LENGTHS || [60, 180, 300];
const taps = n => `${fmtNum(n || 0)} ${n === 1 ? 'tap' : 'taps'}`;
const minutes = s => `${Math.max(1, Math.round((s || 0) / 60))} min`;
const now = () => (B.serverNow ? B.serverNow() : Date.now());

export function mountBattle(container, { battleId, hostUid, isHost, getRoom, getLink, linkIntended, onActiveChange, onChange, onLead, onGift, heardHere = () => false }) {
  let battle = null, phase = 'none', destroyed = false, active = false;
  let oppStage = null, oppParts = [], oppUid = null, oppNote = '', oppRoom, oppRoomUnsub = null;
  let borrowed = null, unBorrow = [], linkWaitT = 0;
  let finalizing = false, cancelling = false, lead = null;
  let invites = [], rounds = null, roundsFor = null, rematchLen = null, resultsKey = '';
  const audioEls = new Map();
  // Both hosts' Host vs Host records (services/battles.js watchRecord), what each counter last
  // showed (a number that changes bumps once), and the counter on each host's box now.
  const records = new Map(), shownRec = new Map(), recEls = new Map();
  let recUnsubs = [];
  B.startClock?.();

  /* ── Score bar, timer and leader (data-rec: drawn into the host's live replay recording) ── */
  const barA = h('div.bb-a', { 'data-rec': '', 'data-rec-fill': '#2f8cff' }, '0'), barB = h('div.bb-b', { 'data-rec': '', 'data-rec-fill': '#9a55ff' }, '0'), spark = h('div.bb-spark');
  const timer = h('div.battle-timer', { 'data-battle-timer': '1', 'data-rec': '' }, '--:--');
  const nameL = h('span.pill.pill-dark.bm-a', { 'data-rec': '' }), nameR = h('span.pill.pill-dark.bm-b', { 'data-rec': '' });
  const leadEl = h('div.duel-lead', { 'data-leader': '', 'data-rec': '', hidden: true });
  const forfeitBtn = isHost ? h('button.chip', { 'data-battle-end': '1', onclick: forfeit }, 'End battle') : null;
  const hud = h('div.battle-hud', { 'data-battle': battleId }, h('div.battle-bar', barA, barB, spark),
    h('div.battle-meta', nameL, h('div.row.gap-sm', h('span.vs', { 'data-rec': '', 'data-rec-fill': '#7a6bff' }, 'VS'), timer, forfeitBtn), nameR), leadEl);
  const overlay = h('div.sb-overlay');
  const root = h('div', { style: { display: 'contents' } }, hud, overlay);

  /* ── Sides: this room's host is always on the left ── */
  const sideOf = uid => (battle && uid === battle.a ? 'A' : 'B');
  const nameOf = uid => (battle ? (uid === battle.a ? battle.aName : uid === battle.b ? battle.bName : '') : '') || 'Legend';
  const avatarOf = uid => (battle ? (uid === battle.a ? battle.aAvatar : battle.bAvatar) : '') || '';
  const scoreOf = (b, uid) => (uid === b.a ? b.scoreA : b.scoreB) || 0;
  const oppGone = () => oppRoom !== undefined && (!oppRoom || oppRoom.status !== 'live' || L.isStale(oppRoom));

  const theirGuests = () => (oppUid && !oppGone() ? guestsShown(oppRoom, getRoom()) : []);
  let guestsKey = '';
  /** Their guests, or this live's own, changed. */
  function sync() {
    const key = JSON.stringify(theirGuests());
    if (key === guestsKey) return;
    guestsKey = key; oppStage?.reconcile(); if (active) onChange?.();
  }
  const ctl = {
    id: battleId, hud,
    get active() { return active; },
    get phase() { return phase; },
    get battle() { return battle; },
    /** Who leads: 0 this live's host, 1 the opponent, null a tie (the Leader big layout follows it). */
    get lead() { return lead; },
    get opponentGone() { return oppGone(); },
    /** The other live's host, once the battle has started: { uid, name, avatar }. */
    get opponent() { return oppUid ? { uid: oppUid, name: nameOf(oppUid), avatar: avatarOf(oppUid) } : null; },
    get note() { return oppRoom?.awayAt > 0 && !oppGone() ? 'Reconnecting…' : oppNote; },
    /** The opponent's camera and microphone (from their live), when connected. */
    participant: () => oppParts.find(p => p.identity === oppUid) || null,
    /** The opponent's guests shown on this live (shared/live-video.js), and everyone received from there. */
    theirGuests, parts: () => oppParts, sync,
    /** Side colour, Flame (tap) and Gift buttons on the two hosts' boxes; guests only get their side's colour (they don't score). */
    decorate(tile, person) {
      if (!battle || (person.uid !== hostUid && person.uid !== oppUid)) { tile.classList.add('sb-bench', person.theirs ? 'duel-right' : 'duel-left'); tile.dataset.duelGuest = person.theirs ? 'right' : 'left'; return; }
      const side = sideOf(person.uid);
      tile.classList.add('duel-side', person.uid === hostUid ? 'duel-left' : 'duel-right');
      tile.dataset.side = person.uid === hostUid ? 'left' : 'right';
      tile.dataset.duelSide = side;
      if (lead !== null && (lead === 0) === (person.uid === hostUid) && phase !== 'countdown') tile.dataset.leading = '1';
      // Their record, in the corner, from preparation to the results.
      const rec = recordBadge(person.uid);
      if (rec) tile.append(rec);
      if (phase === 'ended') return; // the results take over: no more taps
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
        giftingOpen() && h('button.round-btn.gold.sb-gift', { 'aria-label': `Send a gift to ${nameOf(person.uid)}`, title: 'Gift', 'data-battle-gift': side, onclick: () => onGift?.(side, { uid: person.uid, displayName: nameOf(person.uid), name: nameOf(person.uid), avatar: avatarOf(person.uid) }) }, raw(icon('gift', 16)))));
    },
    /** The host's battle invites (live-room watches them): a rematch asked for shows on the results. */
    setInvites(list) { invites = list || []; paintOverlay(); },
    /** A gift line just arrived in this live: during the battle it pops on the battling host's box (gifts never score). */
    giftEvent(m) {
      if (!active || !battle || phase === 'ended' || (m.toUid !== hostUid && m.toUid !== oppUid)) return;
      const tile = document.querySelector(`.stage [data-seat="${m.toUid}"]`);
      if (!tile) return;
      const pop = h('div.gift-pop', { 'data-gift-pop': m.toUid }, raw(icon('gift', 13)), h('span.truncate', `${m.giftName || 'a gift'} · ${m.name || 'A Legend'}`));
      tile.appendChild(pop); setTimeout(() => pop.remove(), 2600);
    },
    /** The link between the two lives changed: use it for the opponent if it is up now. */
    refresh: () => { connectOpponent(); syncOpponentAudio(); },
    destroy,
    // The opponent's audio, for the host's live replay recording.
    audioTracks: () => oppParts.filter(p => !p.isLocal && p.audio?.mediaStreamTrack && !heardHere(p.identity)).map(p => p.audio.mediaStreamTrack),
  };

  /* The opponent's room audio (their host): played while the duel is on screen. */
  function syncOpponentAudio() {
    const live = new Set();
    if (active) oppParts.forEach(p => {
      if (!p.audio || heardHere(p.identity)) return;
      live.add(p.audio.sid);
      if (!audioEls.has(p.audio.sid)) {
        const a = p.audio.attach(); a.hidden = true; document.body.appendChild(a);
        audioEls.set(p.audio.sid, { track: p.audio, el: a });
      }
    });
    for (const [sid, { track, el }] of audioEls) if (!live.has(sid)) { track.detach(el); el.remove(); audioEls.delete(sid); }
  }
  function partsChanged(ps) { oppParts = ps; syncOpponentAudio(); if (active) onChange?.(); }

  /* The opponent's camera: the link between the two lives when there is one (nothing new opens,
     nothing closes when the battle ends or restarts); while it is being set up, wait for it;
     without one, connect to their live as a viewer. */
  function connectOpponent() {
    if (destroyed || !oppUid) return;
    const link = getLink?.(oppUid);
    if (link && borrowed !== link) {
      if (oppStage) { oppStage.disconnect(); oppStage = null; }
      unBorrow.forEach(f => f()); borrowed = link; clearTimeout(linkWaitT); oppNote = '';
      // The link closing (co-hosting ended): a finished battle needs no other connection.
      unBorrow = [link.onParts(partsChanged), link.onGone(() => { unBorrow.forEach(f => f()); unBorrow = []; borrowed = null; partsChanged([]); if (phase !== 'ended') connectOpponent(); })];
      partsChanged(link.parts());
      return;
    }
    if (borrowed || oppStage) return;
    if (linkIntended?.(oppUid) && !linkWaitT) { linkWaitT = setTimeout(() => { linkWaitT = -1; connectOpponent(); }, LINK_WAIT_MS); return; }
    if (linkWaitT > 0) return;
    ownConnection();
  }
  async function ownConnection() {
    const st = oppStage = new LiveStage({ onUpdate: partsChanged, policy: partnerPolicy(oppUid, theirGuests, () => oppRoom) });
    try {
      await st.connect(L.roomNameFor(oppUid), { publish: false });
      if (destroyed || oppStage !== st) st.disconnect();
    } catch (e) {
      if (oppStage !== st) return;
      oppNote = e instanceof LiveUnavailableError ? 'Opponent video unavailable' : 'Could not load opponent video';
      console.warn('[battle] opponent stage', e);
      if (active) onChange?.();
    }
  }

  /* ── Scores and the leader ── */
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
    const next = l === r ? null : l > r ? 0 : 1;
    const showLead = phase === 'live' || phase === 'finishing' || phase === 'ended';
    leadEl.hidden = !showLead;
    if (showLead) {
      const who = next === null ? null : next === 0 ? hostUid : oppUid, gap = fmtNum(Math.abs(l - r));
      const you = who === hostUid && isHost;
      leadEl.dataset.leader = who || 'tie';
      leadEl.textContent = phase === 'ended'
        ? (who ? `${you ? 'You won' : `${nameOf(who)} won`} by ${gap}` : 'Draw')
        : who ? `${you ? 'You lead' : `${nameOf(who)} leads`} by ${gap}` : (total ? 'Tied' : 'Tap a side to score');
    }
    if (next !== lead) { lead = next; onLead?.(lead); }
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
    const t = now(), prev = phase;
    phase = B.phaseOf(battle, t);
    if (phase === 'countdown') {
      timer.textContent = fmtTimer(battle.durationSec);
      timer.classList.remove('hot');
    } else if (phase === 'live') {
      const left = Math.max(0, Math.ceil((battle.endsAt - t) / 1000));
      timer.textContent = fmtTimer(left);
      timer.classList.toggle('hot', left <= 10);
    } else if (phase === 'finishing') {
      timer.textContent = '0:00'; timer.classList.remove('hot');
      // The winner is decided once the last taps are in (sent every 0.9 s, accepted until 2 s after
      // the end): by the challenger's phone, or the other host's a few seconds later if it hasn't been.
      if (isHost && !finalizing && t >= battle.endsAt + B.TAP_WINDOW_MS + (battle.a === hostUid ? 0 : 4000)) {
        finalizing = true;
        B.finalizeBattle(battleId).catch(e => console.warn('[battle] finalize', e.code || e)).finally(() => setTimeout(() => { finalizing = false; }, 3000));
      }
    } else if (phase === 'ended') {
      timer.textContent = 'FINAL'; timer.classList.remove('hot');
      if (roundsFor !== battle.id) loadRounds();
    }
    // The other live ended (not a moment's drop: AWAY_GRACE_MS / 3 min without a heartbeat) while
    // the battle runs: it can't be finished fairly, so it is cancelled (no result). My live carries on.
    if (isHost && !cancelling && (phase === 'countdown' || phase === 'live') && oppGone()) {
      cancelling = true;
      B.cancelBattle(battleId).catch(() => { cancelling = false; }); // everyone is told when it comes back cancelled
    }
    if (forfeitBtn) forfeitBtn.hidden = !(phase === 'countdown' || phase === 'live');
    paintOverlay();
    if (prev !== phase) { paintScores(); onChange?.(); }
  }

  /* ── Preparation, finishing and results ── */
  let overlayKind = null;
  function paintOverlay() {
    if (!battle) return;
    const kind = phase === 'countdown' ? 'prep' : phase === 'finishing' ? 'finishing' : phase === 'ended' ? 'results' : null;
    if (kind === 'prep') {
      if (overlayKind !== 'prep') mount(overlay, prepCard());
      const left = String(Math.max(1, Math.ceil((battle.startsAt - now()) / 1000)));
      const span = overlay.querySelector('[data-prep-count]');
      if (span && span.textContent !== left) { span.textContent = left; span.style.animation = 'none'; void span.offsetWidth; span.style.animation = ''; }
    } else if (kind === 'finishing') {
      if (overlayKind !== 'finishing') mount(overlay, h('div.duel-finishing', { 'data-finishing': '1' }, 'Time! Counting the last taps…'));
    } else if (kind === 'results') {
      const key = resultsState();
      // Redrawn when something on it changes (a rematch asked for, the series loaded): it only
      // animates in the first time.
      if (overlayKind !== 'results' || key !== resultsKey) { const again = overlayKind === 'results'; resultsKey = key; const el = results(); if (again) el.classList.add('no-anim'); mount(overlay, el); }
    } else if (overlayKind) mount(overlay);
    overlayKind = kind;
  }
  /* ── Host vs Host records: lifetime wins and the current win streak of each host ── */
  // The boxes are redrawn now and then: a bump that has started carries on where it was (a
  // negative animation delay) instead of starting again or stopping.
  const BUMP_MS = 900;
  function bumpAt(key, value) {
    const was = shownRec.get(key), t = Date.now();
    if (!was) { shownRec.set(key, { value, at: 0 }); return 0; }
    if (was.value !== value) { shownRec.set(key, { value, at: t }); return t; }
    return was.at && t - was.at < BUMP_MS ? was.at : 0;
  }
  function recordBadge(uid) {
    const r = records.get(uid);
    if (!r) return null;
    const chip = (kind, value, ico, label) => {
      const at = bumpAt(`${uid}:${kind}`, value);
      return h(`span.dr-chip.dr-${kind}${kind === 'streak' && value > 0 ? '.hot' : ''}${at ? '.bump' : ''}`, {
        [`data-record-${kind}`]: String(value), 'data-rec': 'box', 'data-rec-fill': 'rgba(3,9,24,.8)', 'aria-hidden': 'true',
        style: at ? { animationDelay: `${-(Date.now() - at)}ms` } : null,
      }, raw(icon(ico, 12)), h('b', { 'data-rec': '' }, fmtNum(value)), h('span.dr-lbl', { 'data-rec': '' }, label)); // (a replay draws the chip and its words)
    };
    const el = h('div.duel-record', { 'data-duel-record': uid, role: 'group', 'aria-label': `${nameOf(uid)}: ${fmtNum(r.wins)} Host vs Host ${r.wins === 1 ? 'win' : 'wins'}, ${fmtNum(r.streak)} win streak` },
      chip('wins', r.wins, 'trophy', r.wins === 1 ? 'WIN' : 'WINS'),
      chip('streak', r.streak, 'flame', 'WIN STREAK'));
    recEls.set(uid, el);
    return el;
  }
  /** A host's record on the preparation card (a blank line until it has loaded). */
  function prepRecord(uid) {
    const r = records.get(uid);
    return h('div.dp-rec', { 'data-prep-record': uid }, r
      ? [h('span', raw(icon('trophy', 12)), `${fmtNum(r.wins)} ${r.wins === 1 ? 'win' : 'wins'}`), h('span', raw(icon('flame', 12)), `${fmtNum(r.streak)} win streak`)]
      : '\u00a0');
  }
  function prepCard() {
    const side = (uid, cls) => h(`div.dp-host.${cls}`, avatar({ displayName: nameOf(uid), avatar: avatarOf(uid) }, 'lg', { ring: true }), h('b.truncate', nameOf(uid)), prepRecord(uid));
    return h('div.duel-prep', { 'data-countdown': '1', 'data-duel-prep': '1' },
      h('div.dp-title', (battle.round || 1) > 1 ? `Round ${battle.round}` : 'Host vs host battle'),
      h('div.dp-hosts', side(hostUid, 'dp-a'), h('span.dp-vs', 'VS'), side(oppUid, 'dp-b')),
      h('div.dp-len', { 'data-prep-length': String(battle.durationSec) }, `${minutes(battle.durationSec)} battle · viewers' taps decide`),
      h('div.dp-count', h('span', { 'data-prep-count': '' }, '')));
  }
  async function loadRounds() {
    const b = battle; roundsFor = b.id; rounds = null;
    const list = B.seriesRounds ? await B.seriesRounds(b).catch(() => [b]) : [b];
    if (destroyed || battle?.id !== b.id) return;
    rounds = list; paintOverlay();
  }
  /* What the results show depends on: the rematch invites between the two hosts, the series,
     whether the other live is still on. Redrawn only when one of them changes. */
  const rematchInvites = () => invites.filter(x => x.status === 'invited' && x.kind !== 'stage' && (x.participants || []).includes(oppUid) && (x.participants || []).includes(hostUid));
  function resultsState() {
    return JSON.stringify([battle.id, battle.winner, rematchInvites().map(x => [x.id, x.a, x.durationSec]), rounds ? rounds.map(r => [r.id, r.winner]) : null, oppGone(), rematchLen]);
  }
  function results() {
    const b = battle, w = b.winner, draw = !w || w === 'draw';
    const L0 = hostUid, R0 = oppUid;
    const sum = rounds && B.seriesSummary ? B.seriesSummary(rounds) : null;
    return h('div.sb-results.duel-results', { 'data-winner': draw ? 'draw' : w, 'data-duel-results': '1' },
      h('div.dr-head',
        h('div.w-crown', raw(icon('crown', 28))),
        h('h2', draw ? 'DRAW' : 'VICTORY')),
      draw ? h('div.muted.small', 'Evenly matched Legends') : h('div.dr-winner',
        avatar({ displayName: nameOf(w), avatar: avatarOf(w) }, 'md', { ring: true }), h('b', { 'data-winner-name': '1' }, nameOf(w))),
      h('div.row.gap.duel-final', { style: { justifyContent: 'center', flexWrap: 'wrap' } },
        h('span.pill', { style: { background: 'var(--side-a)' }, 'data-final-taps': sideOf(L0) }, `${nameOf(L0)}: ${taps(scoreOf(b, L0))}`),
        h('span.pill', { style: { background: 'var(--side-b)' }, 'data-final-taps': sideOf(R0) }, `${nameOf(R0)}: ${taps(scoreOf(b, R0))}`)),
      seriesBlock(b, sum, L0, R0),
      isHost ? choices(b) : h('div.tiny.muted', { 'data-results-wait': '1', style: { marginTop: '10px' } }, 'Battle over. Both lives carry on while the hosts choose what\'s next.'));
  }
  function seriesBlock(b, sum, L0, R0) {
    if (!sum) return h('div.duel-series.tiny.muted', { 'data-series-loading': '1' }, `Round ${b.round || 1}`);
    const wl = sum.wins[L0] || 0, wr = sum.wins[R0] || 0;
    return h('div.duel-series', { 'data-series': `${wl}-${wr}`, 'data-round-n': String(b.round || 1) },
      h('div.small', h('b', `Round ${b.round || 1}`), ` · Series ${nameOf(L0)} ${wl} – ${wr} ${nameOf(R0)}${sum.draws ? ` · ${sum.draws} draw${sum.draws > 1 ? 's' : ''}` : ''}`),
      sum.streak.n >= 2 ? h('div.small.duel-streak', { 'data-streak': `${sum.streak.uid}:${sum.streak.n}` }, raw(icon('flame', 12)), `${nameOf(sum.streak.uid)}: ${sum.streak.n} wins in a row`) : null,
      rounds.length > 1 ? h('div.duel-rounds', { 'data-rounds': String(rounds.length) }, rounds.slice(-6).map(r => h('div.dr-row', { 'data-round': String(r.round || 1) },
        h('span.dr-n', `R${r.round || 1}`), h('span.grow.truncate', `${nameOf(L0)} ${fmtNum(scoreOf(r, L0))} – ${fmtNum(scoreOf(r, R0))} ${nameOf(R0)}`),
        h('b.dr-w', r.winner === 'draw' || !r.winner ? 'Draw' : `${nameOf(r.winner)} won`)))) : null);
  }
  /* Each host chooses for their own live; neither choice ends a live. */
  function choices(b) {
    if (oppGone()) return h('div', { 'data-post-battle': '1' },
      h('p.small.muted', { 'data-opponent-gone': '1' }, `${nameOf(oppUid)}'s live has ended. Yours carries on.`),
      h('div.sb-next.one', h('button.btn.btn-primary', { 'data-hang-out': '1', onclick: e => choose(e, () => B.unlinkRoom()) }, 'Close')));
    const inv = rematchInvites(), incoming = inv.find(x => x.a === oppUid), outgoing = inv.find(x => x.a === hostUid);
    const len = rematchLen || b.durationSec || 180;
    let ask;
    if (incoming) ask = h('div.duel-ask', { 'data-rematch-incoming': incoming.id },
      h('div', h('b', `${nameOf(oppUid)} wants a rematch`), h('div.tiny.muted', `${minutes(incoming.durationSec)} · round ${incoming.round || (b.round || 1) + 1}`)),
      h('div.row.gap-sm', h('button.btn.btn-sm', { 'data-rematch-decline': '1', onclick: e => choose(e, () => B.declineBattle(incoming.id)) }, 'Not now'),
        h('button.btn.btn-sm.btn-primary', { 'data-rematch-accept': '1', onclick: e => choose(e, () => B.acceptBattle(incoming.id)) }, 'Accept')));
    else if (outgoing) ask = h('div.duel-ask', { 'data-rematch-waiting': outgoing.id },
      h('div', h('b', `Waiting for ${nameOf(oppUid)}…`), h('div.tiny.muted', `You asked for a ${minutes(outgoing.durationSec)} rematch`)),
      h('button.btn.btn-sm', { 'data-rematch-cancel': '1', onclick: e => choose(e, () => B.cancelBattle(outgoing.id)) }, 'Cancel'));
    else ask = h('div.duel-again',
      h('div.seg', { role: 'group', 'aria-label': 'Rematch length' }, LENGTHS.map(sec => h(`button${sec === len ? '.active' : ''}`, { type: 'button', 'data-rematch-length': String(sec), onclick: () => { rematchLen = sec; paintOverlay(); } }, minutes(sec)))),
      h('button.btn.btn-primary.btn-block', { 'data-rematch': '1', onclick: e => choose(e, async () => {
        const r = await (B.rematch ? B.rematch(b, len) : Promise.reject(Object.assign(new Error('old'), { userMessage: 'Reload the app to battle again.' })));
        toast(r.outcome === 'accepted' ? 'Rematch on!' : r.outcome === 'already' ? `Waiting for ${nameOf(oppUid)}…` : `Rematch request sent to ${nameOf(oppUid)}.`);
      }) }, raw(icon('battle', 18)), 'Battle again'));
    return h('div', { 'data-post-battle': '1' }, ask,
      h('div.sb-next',
        h('button.btn', { 'data-hang-out': '1', onclick: e => choose(e, async () => { await B.clearInvitesWith?.(oppUid); await B.unlinkRoom(); }) }, 'Keep hanging out'),
        h('button.btn', { 'data-end-cohost': '1', onclick: e => choose(e, async () => {
          if (!(await confirmSheet({ title: `End co-hosting with ${nameOf(oppUid)}?`, message: 'Both lives carry on on their own, with their own viewers and co-hosts.', confirm: 'End co-hosting' }))) return;
          await B.clearInvitesWith?.(oppUid);
          await (B.endCohosting ? B.endCohosting() : B.unlinkRoom());
        }) }, 'End co-hosting')));
  }
  /* The results' buttons lock while one choice is being saved; a failed choice unlocks them. */
  async function choose(e, run) {
    const box = e.currentTarget.closest('[data-post-battle]') || e.currentTarget.parentNode;
    const btns = [...box.querySelectorAll('button')];
    btns.forEach(x => { x.disabled = true; });
    try { await run(); } catch (x) { toast(errMsg(x), { type: 'error' }); }
    if (box.isConnected) btns.forEach(y => { y.disabled = false; });
  }

  function forfeit() {
    confirmSheet({ title: 'End this battle?', message: 'The battle stops for both lives without a winner. Both lives carry on, still co-hosting.', confirm: 'End battle', danger: true })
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
      // Ended early by a host, or because the other live ended (then only this one carries on).
      if (active && b.status === 'cancelled') {
        toast(built && oppGone() ? `${nameOf(oppUid)}'s live ended, so the battle was cancelled. ${isHost ? 'Your' : 'This'} live carries on.` : 'The battle was ended early. Both lives carry on.');
      }
      setActive(false);
      if (isHost) B.unlinkRoom();
      return;
    }
    if (b.status === 'invited') return; // not started yet
    if (!built) {
      built = true;
      oppUid = hostUid === b.a ? b.b : b.a;
      // The other live: if it ends while the battle runs, the battle is cancelled (see tick).
      oppRoomUnsub = L.watchRoom(oppUid, r => { oppRoom = r; sync(); if (phase === 'ended') paintOverlay(); });
      // Both hosts' records, live (the corner counters and the preparation card).
      if (B.watchRecord) recUnsubs = [hostUid, oppUid].map(u => B.watchRecord(u, r => {
        if (destroyed || !r) return;
        records.set(u, r);
        overlay.querySelector(`[data-prep-record="${u}"]`)?.replaceWith(prepRecord(u));
        // The counter on their box changes in place (the boxes and their videos stay as they are);
        // the first time, the boxes are drawn again to get one.
        const el = recEls.get(u);
        if (el?.isConnected) el.replaceWith(recordBadge(u)); else if (active) onChange?.();
      }));
      connectOpponent();
    }
    setActive(true);
    tick(); paintScores();
  });
  const iv = setInterval(tick, 250);
  // A phone coming back to the app catches up at once (timers are slowed in the background).
  const onVis = () => { if (document.visibilityState === 'visible') tick(); };
  document.addEventListener('visibilitychange', onVis);

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    unsub(); oppRoomUnsub?.(); recUnsubs.forEach(f => f()); recUnsubs = []; clearInterval(iv); clearTimeout(linkWaitT);
    document.removeEventListener('visibilitychange', onVis);
    oppStage?.disconnect(); oppStage = null;
    unBorrow.forEach(f => f()); unBorrow = []; borrowed = null;
    for (const { track, el } of audioEls.values()) { try { track.detach(el); } catch {} el.remove(); }
    audioEls.clear();
    root.remove();
    if (active) { active = false; onActiveChange?.(false); }
  }
  return ctl;
}

/**
 * host-battle-ui.js — a battle between three or four lives (services/host-battle.js) on this live's own stage.
 *
 * Every live shows the same: its own host first, then the other hosts, in equal boxes, each with their place and
 * taps. The other hosts' video and voice come from their own lives, received like a viewer, or over the link when
 * two of the lives are co-hosting. Guests stay on their live, heard, and their boxes come back with the results.
 *
 * mountHostBattle(container, opts) → what live-room.js needs of a battle (see battle-ui.js), and people(): the
 *   hosts in it, this live's first.
 * hostsLobby(b, me): the invitations, for the challenger (answers, Start) and for who was challenged.
 */
import { giftingOpen } from '../core/android-app.js';
import { h, raw, mount } from '../core/dom.js';
import { icon } from './icons.js';
import { avatar } from './components.js';
import { toast, errMsg } from './toast.js';
import { confirmSheet } from './sheet.js';
import { fmtNum, fmtTimer } from '../core/format.js';
import * as B from '../services/battles.js';
import * as HB from '../services/host-battle.js';
import * as L from '../services/live.js';
import { LiveStage, LiveUnavailableError } from '../services/media.js';
import { partnerPolicy } from './live-link.js';
import { burst } from './flame.js';

const mins = s => `${Math.max(1, Math.round((s || 0) / 60))} min`;
const taps = n => `${fmtNum(n || 0)} ${n === 1 ? 'tap' : 'taps'}`;
/** A button that locks while it works; if that fails it says why and unlocks. */
const act = (tag, attrs, label, run) => h(tag, { ...attrs, onclick: async e => {
  const b = e.currentTarget; b.disabled = true;
  try { await run(); } catch (x) { toast(errMsg(x), { type: 'error' }); b.disabled = false; }
} }, label);

export function mountHostBattle(container, { battleId, hostUid, isHost, getRoom, getLink, onActiveChange, onChange, onGift, onRematch, heardHere = () => false }) {
  let battle = null, phase = 'none', active = false, destroyed = false, finishing = false, hudKey = '', overlayKind = null, last = null, drawnPhase = 'none';
  const others = new Map(); // the other hosts: uid → { parts, note, room, stop() }
  const audioEls = new Map(), removing = new Set();
  B.startClock();
  const hud = h('div.sb-hud.hb-hud', { 'data-battle': battleId, 'data-hosts-battle': '1' }), overlay = h('div.sb-overlay');
  const root = h('div', { style: { display: 'contents' } }, hud, overlay);
  root.style.display = 'none'; mount(container, root);

  const person = uid => ({ uid, name: battle.names?.[uid] || 'Legend', avatar: battle.avatars?.[uid] || '', host: true, opponent: uid !== hostUid });
  const find = uid => HB.standings(battle).find(x => x.uid === uid);
  const gone = uid => { const r = others.get(uid)?.room; return r !== undefined && (!r || r.status !== 'live' || L.isStale(r)); };
  const running = () => phase === 'countdown' || phase === 'live';

  /* ── The other hosts' video and voice ── */
  function connect(uid) {
    const o = { parts: [], note: '', room: undefined }, offs = [];
    others.set(uid, o);
    let own = null, link = null;
    const got = ps => { o.parts = ps; syncAudio(); if (active) onChange?.(); };
    o.pick = () => {
      const l = getLink?.(uid);
      if (o.over || (l && l === link) || (!l && own)) return;
      if (l) { own?.disconnect(); own = null; link = l; offs.push(l.onParts(got), l.onGone(() => { if (link === l) { link = null; got([]); o.pick(); } })); return got(l.parts()); }
      const st = own = new LiveStage({ onUpdate: got, policy: partnerPolicy(uid, () => [], () => o.room) });
      st.connect(L.roomNameFor(uid), { publish: false }).then(() => { if (own !== st) st.disconnect(); }, e => {
        if (own !== st) return;
        o.note = e instanceof LiveUnavailableError ? 'Video unavailable' : 'Could not load video';
        console.warn('[host battle] video', e); if (active) onChange?.();
      });
    };
    offs.push(L.watchRoom(uid, r => { const was = o.room?.awayAt > 0; o.room = r; if (was !== r?.awayAt > 0 && active) onChange?.(); }));
    o.stop = () => { o.over = true; offs.forEach(f => f?.()); own?.disconnect(); own = null; others.delete(uid); };
    o.pick();
  }
  const received = () => [...others.values()].flatMap(o => o.parts).filter(p => !p.isLocal);
  const heard = () => received().filter(p => p.audio && !heardHere(p.identity));
  function syncAudio() {
    const live = new Set(active ? heard().map(p => p.audio) : []);
    for (const t of live) if (!audioEls.has(t)) { const a = t.attach(); a.hidden = true; document.body.appendChild(a); audioEls.set(t, a); }
    for (const [t, a] of audioEls) if (!live.has(t)) { try { t.detach(a); } catch {} a.remove(); audioEls.delete(t); }
  }

  const ctl = {
    id: battleId, hud,
    get active() { return active; }, get phase() { return phase; }, get battle() { return battle; },
    people: () => [person(hostUid), ...HB.stillIn(battle).filter(u => u !== hostUid).map(person)],
    noteOf: uid => (others.get(uid)?.room?.awayAt > 0 && !gone(uid) ? 'Reconnecting…' : others.get(uid)?.note || ''),
    parts: received,
    audioTracks: () => heard().map(p => p.audio.mediaStreamTrack).filter(Boolean),
    refresh: () => others.forEach(o => o.pick()),
    decorate(tile, who) {
      const x = find(who.uid);
      if (!x) { tile.classList.add('sb-bench'); return; }
      tile.classList.add('sb-in'); tile.style.setProperty('--team', x.color);
      tile.append(h('span.sb-pts', { 'data-points': x.uid, 'data-rec': '', 'data-rec-fill': x.color, title: 'Place and taps' }, points(x)));
      if (!running()) return;
      tile.append(h('div.sb-actions',
        h('button.round-btn.lit.sb-flame', { 'aria-label': `Send flames to ${x.name}`, 'data-battle-flame': x.uid, onclick: e => {
          if (phase !== 'live') return toast(phase === 'countdown' ? 'The battle is about to start…' : 'This battle is over.');
          HB.hostFlame(battleId, x.uid); L.liveFlame(x.uid);
          const r = e.currentTarget.getBoundingClientRect(); burst(r.left + r.width / 2, r.top, 8);
        } }, raw(icon('flame', 18))),
        giftingOpen() && h('button.round-btn.gold.sb-gift', { 'aria-label': `Send a gift to ${x.name}`, title: 'Gift', 'data-battle-gift': x.uid, onclick: () => onGift?.({ uid: x.uid, displayName: x.name, name: x.name, avatar: x.avatar }) }, raw(icon('gift', 16)))));
    },
    giftEvent(m) {
      const tile = running() && find(m.toUid) && document.querySelector(`.stage [data-seat="${m.toUid}"]`);
      if (!tile) return;
      const pop = h('div.gift-pop', { 'data-gift-pop': m.toUid }, raw(icon('gift', 13)), h('span.truncate', `${m.giftName || 'a gift'} · ${m.name || 'A Legend'}`));
      tile.appendChild(pop); setTimeout(() => pop.remove(), 2600);
    },
    /** This live's host ends it: the challenger for everybody, anyone else only for themselves. */
    async endAsk() {
      const all = battle.a === hostUid, ok = await confirmSheet(all
        ? { title: 'End this battle?', message: 'It stops for every live, without a winner. All the lives carry on.', confirm: 'End battle', danger: true }
        : { title: 'Leave this battle?', message: 'You are out of it, without a result. Your live carries on, and so does the battle while two hosts are left.', confirm: 'Leave battle', danger: true });
      if (ok) await (all ? HB.cancelHosts(battleId) : HB.leaveHosts(battleId));
    },
    destroy,
  };

  /* ── Scores ── */
  const points = x => [h('b.sb-place', { 'data-place': String(x.place), 'data-rec': '' }, `#${x.place}`), raw(icon('flame', 11)), fmtNum(x.score)];
  const endBtn = isHost ? h('button.chip', { 'data-battle-end': '1', onclick: () => ctl.endAsk().catch(e => toast(errMsg(e), { type: 'error' })) }, '') : null;
  function paint() {
    const list = HB.standings(battle), left = Math.max(0, Math.ceil((battle.endsAt - B.serverNow()) / 1000));
    const time = phase === 'countdown' ? fmtTimer(battle.durationSec) : phase === 'live' ? fmtTimer(left) : phase === 'ended' ? 'FINAL' : '0:00';
    const key = JSON.stringify([time, phase, list.map(x => [x.uid, x.score])]);
    if (key === hudKey) return;
    hudKey = key;
    if (endBtn) endBtn.textContent = battle.a === hostUid ? 'End battle' : 'Leave battle';
    mount(hud,
      h('div.sb-meta', h('span.sb-fmt', { 'data-rec': '' }, `Host vs Host · ${list.length}`), h('div.row.gap-sm', h(`span.sb-timer${phase === 'live' && left <= 10 ? '.hot' : ''}`, { 'data-battle-timer': '1', 'data-rec': '' }, time), running() ? endBtn : null)),
      h('div.gb-board', list.map(x => h('div.gb-chip', { style: { borderColor: x.color }, 'data-competitor': x.uid, 'data-place': String(x.place), 'data-rec': 'box', 'data-rec-fill': 'rgba(0,0,0,.55)' },
        h('b.gb-place', { 'data-rec': '' }, String(x.place)), h('span.truncate.gb-name', { 'data-rec': '' }, x.name),
        h('span.sb-n', { style: { color: x.color }, 'data-taps': String(x.score), 'data-rec': '' }, raw(icon('flame', 11)), fmtNum(x.score))))));
    for (const x of list) {
      const tile = document.querySelector(`.stage [data-seat="${x.uid}"]`), pts = tile?.querySelector('.sb-pts');
      if (pts) mount(pts, points(x));
      const more = last ? x.score - (last[x.uid] || 0) : 0;
      if (tile && more > 0) { const p = h('div.score-pop', { style: { left: `${30 + Math.random() * 40}%`, top: '45%', color: x.color } }, `+${fmtNum(more)}`); tile.appendChild(p); setTimeout(() => p.remove(), 1000); }
    }
    last = { ...battle.scores };
  }

  /* ── Preparation and results ── */
  function paintOverlay() {
    const kind = phase === 'countdown' ? 'prep' : phase === 'finishing' ? 'finishing' : phase === 'ended' ? 'results' : null;
    if (kind !== overlayKind) mount(overlay, kind === 'prep' ? prep() : kind === 'finishing' ? h('div.duel-finishing', { 'data-finishing': '1' }, 'Time! Counting the last taps…') : kind === 'results' ? results() : null);
    overlayKind = kind;
    if (kind !== 'prep') return;
    const span = overlay.querySelector('[data-prep-count]'), n = String(Math.max(1, Math.ceil((battle.startsAt - B.serverNow()) / 1000)));
    if (span.textContent !== n) { span.textContent = n; span.style.animation = 'none'; void span.offsetWidth; span.style.animation = ''; }
  }
  const prep = () => h('div.duel-prep', { 'data-countdown': '1', 'data-duel-prep': '1' },
    h('div.dp-title', battle.round > 1 ? `Round ${battle.round}` : `${ctl.people().length} hosts battle`),
    h('div.dp-hosts.hb-hosts', ctl.people().map(p => h('div.dp-host', avatar({ displayName: p.name, avatar: p.avatar }, 'md', { ring: true }), h('b.truncate', p.name)))),
    h('div.dp-len', { 'data-prep-length': String(battle.durationSec) }, `${mins(battle.durationSec)} battle · everyone for themselves · viewers' taps decide`),
    h('div.dp-count', h('span', { 'data-prep-count': '' }, '')));
  function results() {
    const list = HB.standings(battle), w = battle.winner, draw = !w || w === 'draw', top = list.filter(x => x.place === 1);
    const out = (battle.removed || []).map(person);
    return h('div.sb-results.gb-results', { 'data-winner': draw ? 'draw' : w, 'data-hosts-results': '1' },
      h('div.w-crown', raw(icon('crown', 34))), h('h2', draw ? 'DRAW' : 'WINNER'),
      h('div.col.gap-sm', { style: { alignItems: 'center' } }, h('div.row.gap-sm', top.map(x => avatar({ displayName: x.name, avatar: x.avatar }, 'md', { ring: true }))),
        h('b', { 'data-winner-names': '1' }, draw ? `${top.map(x => x.name).join(' & ')} share the top` : top[0]?.name || 'Legend')),
      h('div.sb-final', list.map(x => h(`div.sb-final-row${x.uid === w ? '.gb-win' : ''}`, { 'data-final': x.uid, 'data-place': String(x.place) },
        h('span.sb-rank', String(x.place)), h('i', { style: { background: x.color } }), h('span.grow.truncate', x.name), h('b', taps(x.score)))),
      out.map(p => h('div.sb-final-row.gb-out', { 'data-final': p.uid }, h('span.sb-rank', '–'), h('span.grow.truncate', p.name), h('span.tiny.muted', 'Left')))),
      isHost ? h('div.sb-next', { 'data-post-battle': '1' },
        battle.a === hostUid ? act('button.btn.btn-primary', { 'data-rematch': '1' }, [raw(icon('battle', 18)), 'Battle again'], () => onRematch?.(battle)) : null,
        act('button.btn', { 'data-hang-out': '1' }, 'Close', () => B.unlinkRoom()))
        : h('div.tiny.muted', { 'data-results-wait': '1', style: { marginTop: '10px' } }, 'Battle over. Every live carries on.'));
  }

  /* ── Four times a second: the phase, from the battle's times and the server's clock ── */
  function setActive(v) {
    if (active === v) return;
    active = v; root.style.display = v ? 'contents' : 'none';
    syncAudio(); onActiveChange?.(v);
  }
  function tick() {
    if (!battle || destroyed || !active) return;
    const t = B.serverNow();
    phase = B.phaseOf(battle, t);
    if (isHost && phase === 'finishing' && !finishing) {
      // The first host's phone decides it, the next one's a few seconds later if it hasn't.
      const turn = HB.stillIn(battle).indexOf(hostUid);
      if (turn >= 0 && t >= battle.endsAt + B.TAP_WINDOW_MS + turn * 3000) {
        finishing = true;
        HB.finishHosts(battleId).catch(e => console.warn('[host battle] finish', e.code || e)).finally(() => setTimeout(() => { finishing = false; }, 3000));
      }
    }
    if (isHost && running()) for (const uid of others.keys()) if (!removing.has(uid) && gone(uid)) {
      removing.add(uid);
      HB.takeOut(battleId, uid).catch(e => { console.warn('[host battle] out', e.code || e); setTimeout(() => removing.delete(uid), 4000); });
    }
    paint(); paintOverlay();
    if (drawnPhase !== phase) { drawnPhase = phase; onChange?.(); }
  }
  let out = '';
  const unsub = B.watchBattle(battleId, b => {
    if (destroyed || (b && b.status === 'invited')) return;
    const mine = b && HB.stillIn(b).includes(hostUid);
    if (!b || b.status === 'cancelled' || !mine) {
      if (active) toast(b?.status === 'cancelled' ? 'The battle was ended. Every live carries on.' : isHost ? 'You are out of the battle. Your live carries on.' : 'This host left the battle.');
      setActive(false);
      if (isHost) B.unlinkRoom();
      return;
    }
    battle = b;
    const left = HB.stillIn(b);
    for (const u of left) if (u !== hostUid && !others.has(u)) connect(u);
    for (const [u, o] of [...others]) if (!left.includes(u)) o.stop();
    const now = (b.removed || []).join();
    if (now !== out && active) toast(`${person(b.removed.at(-1)).name} left the battle.`);
    const moved = now !== out; out = now;
    phase = B.phaseOf(b);
    setActive(true); tick();
    if (moved) { syncAudio(); onChange?.(); }
  });
  const iv = setInterval(tick, 250);
  const onVis = () => { if (document.visibilityState === 'visible') tick(); };
  document.addEventListener('visibilitychange', onVis);
  function destroy() {
    if (destroyed) return;
    destroyed = true; unsub(); clearInterval(iv); document.removeEventListener('visibilitychange', onVis);
    const was = active; active = false;
    [...others.values()].forEach(o => o.stop()); syncAudio(); root.remove();
    if (was) onActiveChange?.(false);
  }
  return ctl;
}

const ANSWER = { accepted: ['ok', 'Accepted'], pending: ['wait', 'Waiting…'], declined: ['no', 'Declined'] };
/** A challenge that hasn't started: who answered what; Start and Cancel, or Accept and Decline. */
export function hostsLobby(b, me) {
  const mine = b.a === me, yes = b.accepted.length, answer = HB.answerOf(b, me), nameOf = u => b.names?.[u] || 'Legend';
  return h('div.card.hb-lobby', { 'data-hosts-lobby': b.id },
    h('b', mine ? 'Your host battle' : `${nameOf(b.a)} challenges you`),
    h('div.small.muted', `${b.participants.length} hosts, everyone for themselves · ${mins(b.durationSec)} · you stay in your own live`),
    h('div.gb-banner-list', b.participants.filter(u => u !== b.a).map(u => { const [cls, label] = ANSWER[HB.answerOf(b, u)];
      return h(`span.gb-mini.${cls}`, { 'data-invitee': u, 'data-answer': HB.answerOf(b, u) }, avatar({ displayName: nameOf(u), avatar: b.avatars?.[u] || '' }, 'xs'), h('span.truncate', nameOf(u)), h('span.tiny', label)); })),
    h('div.row.gap.end', { style: { marginTop: '10px' } }, mine
      ? [act('button.btn.btn-sm', { 'data-hosts-cancel': '1' }, 'Cancel', () => HB.cancelHosts(b.id)),
        h('button.btn.btn-sm.btn-primary', { 'data-hosts-start': '1', disabled: !yes, onclick: async e => { const x = e.currentTarget; x.disabled = true; try { await HB.startHostBattle(b.id); } catch (err) { toast(errMsg(err), { type: 'error' }); x.disabled = false; } } }, yes ? `Start with ${yes + 1}` : 'Start')]
      : answer === 'accepted' ? [h('span.small.muted.grow', `Waiting for ${nameOf(b.a)} to start…`), act('button.btn.btn-sm', { 'data-hosts-decline': '1' }, 'Leave', () => HB.answerHosts(b, false))]
        : [act('button.btn.btn-sm', { 'data-hosts-decline': '1' }, 'Decline', () => HB.answerHosts(b, false)),
          act('button.btn.btn-sm.btn-primary', { 'data-hosts-accept': '1' }, 'Accept', () => HB.answerHosts(b, true))]));
}

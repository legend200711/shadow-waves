/**
 * auto-flame.js — Auto Flame: a viewer's phone taps for them, in a live whose host allows it (⋯ → Auto Flame).
 *
 *   room.autoFlame   how many people may use it at once in this live, set by the host (0: nobody, and how every live starts)
 *   livePresence/{hostUid}/{uid}.af   since when I use it (server time). The first room.autoFlame of these have it; a
 *                    phone that leaves or loses its connection takes its entry, and so its place, with it.
 * Never while two lives are linked and never in a battle, where taps decide who wins: it switches itself off. It also
 * stops after a while, so it doesn't run on with nobody there, and rests while the app isn't on the screen.
 * Taps go out together every AUTO.every ms: each write reaches every phone in the live.
 */
import { h, mount } from '../core/dom.js';
import { openSheet } from './sheet.js';
import { toggle } from './components.js';
import { toast, errMsg } from './toast.js';
import * as L from '../services/live.js';

export const AUTO = { perSecond: 2, every: 10000, last: 10 * 60000 };
export const LIMITS = [0, 5, 10, 20];
/** May it run in this live now? */
const fits = r => !!r && !r.link && !r.battleId;
const using = list => list.filter(p => typeof p.af === 'number').sort((a, b) => a.af - b.af || (a.uid < b.uid ? -1 : 1));

export function mountAutoFlame({ hostUid, me, isHost, getRoom, tapped, painted }) {
  let on = false, busy = false, seen = false, list = [], timer = null, end = null, repaint = null, before = null, claim = 0;
  const limit = () => getRoom()?.autoFlame || 0;
  const paint = () => { painted(); repaint?.(); };
  function off(why) {
    if (!on && !busy) return;
    on = busy = false; claim++;
    clearInterval(timer); clearTimeout(end);
    L.claimAutoFlame(hostUid, false).catch(() => {});
    if (why) toast(why);
    paint();
  }
  /** Known once the list has my entry: do I have one of the places? */
  function check() {
    if (!on && !busy) return;
    const all = using(list), at = all.findIndex(p => p.uid === me);
    if (at < 0) { if (seen) off('Auto Flame stopped.'); return; } // (lost with the connection)
    if (at >= limit()) return off(`Auto Flame is full right now (${limit()} of ${limit()}). Try again later.`);
    seen = true;
    if (!busy) return;
    busy = false; on = true;
    timer = setInterval(() => { if (!document.hidden) tapped(AUTO.perSecond * AUTO.every / 1000); }, AUTO.every);
    end = setTimeout(() => off('Auto Flame is off. Turn it on again if you\'re still here.'), AUTO.last);
    paint();
  }
  async function start() {
    if (on || busy) return;
    if (!limit() || !fits(getRoom())) return paint();
    if (using(list).length >= limit()) { toast(`Auto Flame is full right now (${limit()} of ${limit()}). Try again later.`); return paint(); }
    busy = true; seen = false; paint();
    const mine = ++claim;
    try { await L.claimAutoFlame(hostUid, true); if (claim === mine) check(); }
    catch (e) { if (claim === mine) { off(); toast(errMsg(e), { type: 'error' }); } }
  }

  function hostSheet() {
    const seg = h('div.seg', { role: 'group', 'aria-label': 'How many people may use Auto Flame' }), now = h('p.small.muted', { 'data-auto-using': '', style: { marginTop: '12px' } });
    repaint = () => {
      mount(seg, LIMITS.map(n => h(`button${n === limit() ? '.active' : ''}`, { type: 'button', 'data-auto-limit': String(n), 'aria-pressed': String(n === limit()),
        onclick: () => { if (n !== limit()) L.setAutoFlame(hostUid, n).catch(e => toast(errMsg(e), { type: 'error' })); } }, n ? String(n) : 'Off')));
      now.textContent = limit() ? `${Math.min(using(list).length, limit())} of ${limit()} using it now.` : 'Nobody can use it in this live.';
    };
    repaint();
    openSheet({ title: 'Auto Flame', onClose: () => { repaint = null; }, content: [
      h('p.small.muted', { style: { marginBottom: '12px' } }, 'Lets viewers\' phones send you flames by themselves. How many people may use it at the same time?'), seg, now,
      h('p.small.muted', { style: { marginTop: '12px' } }, 'It never runs in battles or while you co-host with another live.')] });
  }
  function viewerSheet() {
    const box = h('div');
    repaint = () => {
      const r = getRoom(), n = limit(), can = n > 0 && fits(r), full = !on && !busy && using(list).length >= n;
      const sw = toggle(on || busy, v => (v ? start() : off()), 'Auto Flame');
      sw.querySelector('input').disabled = !on && (busy || !can || full);
      sw.querySelector('input').dataset.autoSwitch = '';
      mount(box, h('div.row.gap', h('div.grow', h('b', 'Auto Flame'), h('p.small.muted', { 'data-auto-note': '' }, !n ? 'The host hasn\'t turned this on for this live.'
        : !can ? 'Not during battles or while two lives are linked.' : full ? `It's full right now (${n} of ${n}). Try again later.`
        : `Your phone sends ${AUTO.perSecond} flames a second for you, for ${AUTO.last / 60000} minutes.`)), sw));
    };
    repaint();
    openSheet({ title: 'Auto Flame', content: box, onClose: () => { repaint = null; } });
  }
  return {
    get on() { return on; },
    /** The room changed. */
    room() {
      const n = limit(), ok = fits(getRoom());
      if (on || busy) { if (!n) off('The host turned Auto Flame off.'); else if (!ok) off('Auto Flame is off: it doesn\'t run in battles or linked lives.'); else check(); }
      if (before !== null && before !== n) { if (!isHost && !before && ok) toast('You can use Auto Flame in this live: ⋯ → Auto Flame.'); repaint?.(); }
      before = n;
    },
    presence(all) { const was = using(list).length; list = all; check(); if (using(list).length !== was) repaint?.(); },
    menuItem: () => (isHost || limit() || on) && { label: 'Auto Flame', icon: 'flame', onClick: isHost ? hostSheet : viewerSheet },
    destroy() { off(); },
  };
}

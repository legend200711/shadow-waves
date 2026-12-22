/**
 * net-status.js — the small connection pill. It only shows when it helps:
 *   offline        while the browser is offline
 *   reconnecting   after 3 s without the realtime connection (signed in)
 *   weak           for 6 s when the connection turns weak, at most once every 2 minutes
 *   back online    for 2.5 s after being offline or reconnecting
 * Nothing is shown while the connection is fine. role="status": screen readers hear changes.
 */
import { h } from '../core/dom.js';
import { connection } from '../services/connection.js';
import { adaptive } from '../core/adaptive.js';

const TEXT = {
  offline: 'You\'re offline · live, messages and gifts need a connection',
  reconnecting: 'Reconnecting…',
  weak: 'Weak connection · video quality may drop',
  back: 'Back online',
};

export function mountNetStatus() {
  if (document.querySelector('[data-net-status]')) return;
  const el = h('div.net-pill.hidden', { 'data-net-status': '', role: 'status', 'aria-live': 'polite' }, h('i'), h('span'));
  document.body.appendChild(el);
  let shown = null, hideT = null, reconnectT = null, lastWeak = 0, wasDown = false;
  const show = (kind, ms = 0) => {
    clearTimeout(hideT);
    shown = kind;
    el.dataset.netStatus = kind;
    el.className = `net-pill net-${kind}`;
    el.lastChild.textContent = TEXT[kind];
    if (ms) hideT = setTimeout(hide, ms);
  };
  const hide = () => { clearTimeout(hideT); shown = null; el.dataset.netStatus = ''; el.className = 'net-pill hidden'; };

  const paint = () => {
    const s = connection.get().status;
    clearTimeout(reconnectT);
    if (s === 'offline') { wasDown = true; return show('offline'); }
    if (s === 'reconnecting') {
      if (shown !== 'reconnecting') reconnectT = setTimeout(() => { if (connection.get().status === 'reconnecting') { wasDown = true; show('reconnecting'); } }, 3000);
      return;
    }
    if (wasDown) { wasDown = false; return show('back', 2500); }
    if (shown === 'offline' || shown === 'reconnecting') hide();
  };
  connection.subscribe(paint);
  adaptive.subscribe((next, prev) => {
    if (next.quality !== 'weak' || prev?.quality === 'weak' || shown) return;
    if (Date.now() - lastWeak < 120000) return;
    lastWeak = Date.now();
    show('weak', 6000);
  });
  paint();
}

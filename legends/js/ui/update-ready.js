/**
 * update-ready.js — "Update ready": a new LEGENDS is on this phone, but the app that is open still runs the old one.
 *
 * sw.js fetches a new version by itself and replaces the old copies (its cache is named after the version). An app that
 * is never closed keeps what it loaded before that: when only another version's cache is there, a strip under the top
 * bar offers to refresh (app.js shows it, and only on pages where nothing can be lost: never in a live or while
 * something is being made). It never refreshes by itself.
 * An open app also asks for a new version now and then: browsers do that only when a page is opened.
 */
import { h, raw } from '../core/dom.js';
import { icon } from './icons.js';
import { SHADOW_WAVE_VERSION } from '../../../snw-config.js';

const SHELL = 'snw-shell-snw-v', MINE = SHELL + SHADOW_WAVE_VERSION;
const LOOK = 60000, ASK = 15 * 60000;

/** Another version has taken this one's place on the phone. */
async function replaced() {
  const shells = (await caches.keys()).filter(k => k.startsWith(SHELL));
  return shells.length > 0 && !shells.includes(MINE);
}
/** A replay on its way up would start again. */
const saving = () => !!document.querySelector('[data-replay-saving]:not(.hidden):not(.done):not(.failed)');
const inLive = () => document.body.dataset.bare === '1';

/** strip(el): app.js shows it (null takes it away). */
export function startUpdates({ strip }) {
  if (!('serviceWorker' in navigator) || !('caches' in window)) return;
  let asked = Date.now(), shown = false, later = false; // opening the app has just asked
  const offer = () => h('div.ann.ann-success', { 'data-update-ready': '1', role: 'status' },
    h('button.upd', { type: 'button', 'data-update-now': '1', onclick: e => { e.currentTarget.disabled = true; location.reload(); } },
      h('span.ann-ico', raw(icon('sparkle', 16))),
      h('span.ann-t', h('b', 'Update ready'), 'Tap to refresh and get the newest LEGENDS.')),
    h('button.icon-btn.ann-x', { type: 'button', 'aria-label': 'Later', onclick: () => { later = true; show(false); } }, raw(icon('close', 16))));
  function show(on) { if (on !== shown) { shown = on; strip(on ? offer() : null); } }
  async function look() {
    if (document.visibilityState !== 'visible') return;
    show(!later && !saving() && await replaced().catch(() => false));
    // Not during a live: fetching a new version takes some of its connection.
    if (shown || later || inLive() || Date.now() - asked < ASK) return;
    asked = Date.now();
    navigator.serviceWorker.getRegistration('/').then(r => r?.update()).catch(() => {});
  }
  navigator.serviceWorker.addEventListener('message', e => { if (e.data?.type === 'SW_UPDATED') look(); });
  document.addEventListener('visibilitychange', look);
  setInterval(look, LOOK);
  look();
}

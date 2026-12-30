/** Go Live setup: camera preview, title, category. */
import { h, raw, mount } from '../core/dom.js';
import { icon } from '../ui/icons.js';
import { navigate } from '../core/router.js';
import { keepAwake } from '../core/keep-awake.js';
import { startRoom, goLiveRefusal } from '../services/live.js';
import { openCamera as openMine, handOver } from '../services/camera.js';
import { ping } from '../services/presence.js';
import { liveAccess, liveAccessText, onLiveAccess } from '../services/live-access.js';
import { LIVE_CATEGORIES } from '../core/config.js';
import { toast, errMsg } from '../ui/toast.js';
import { giftingOpen } from '../core/android-app.js';
import { toggle } from '../ui/components.js';
import { recordingSupported } from '../media/stage-recorder.js';
import { openTeamSheet } from '../ui/live-mod.js';
import { closeAllSheets } from '../ui/sheet.js';
import { store } from '../core/store.js';
import { openSplitSheet } from '../ui/earnings-ui.js';

export async function render(root) {
  let mine = null, cat = LIVE_CATEGORIES[0];
  // camera: 'starting' (or the browser is still asking for it) | 'on' | 'off' (refused or missing).
  // go: null | 'waiting' (tapped, the live starts as soon as the camera is on) | 'starting' (the live is being opened).
  let camera = 'starting', go = null, left = false;
  // The screen stays on from the tap on Go Live: an iPhone only agrees to that in the tap itself, and the live
  // opens too long after it. The live then holds it by itself (views/live-room.js).
  let letSleep = null;
  const awake = on => { if (on) letSleep ||= keepAwake(); else { letSleep?.(); letSleep = null; } };
  const video = h('video', { autoplay: true, muted: true, playsInline: true });
  const status = h('div.small.muted', { 'data-live-status': '1' });
  const hint = h('p.tiny.muted', { role: 'status', 'data-live-hint': '1' });
  // How many followers going live takes, when the LEGENDS team asks for some.
  const access = h('p.small.ls-access', { role: 'status', 'data-live-access': '1' });
  let asked = false;
  const paintAccess = () => {
    const a = liveAccess(); access.textContent = liveAccessText(a); access.classList.toggle('hidden', !access.textContent);
    if (a && !a.keeps && a.places && !asked) { asked = true; ping(); } // a new member: the check-in gives one of the places left
  };
  const stopAccess = [onLiveAccess(paintAccess), store.subscribe(paintAccess)];
  paintAccess();
  const title = h('input.input', { id: 'liveTitle', placeholder: 'What\'s happening on your live?', maxlength: 80 });
  const chips = h('div.chips.ls-cats', { role: 'group', 'aria-label': 'Category' });
  const paintChips = () => mount(chips, ...LIVE_CATEGORIES.map(c => h(`button.chip${c === cat ? '.active' : ''}`, { type: 'button', 'aria-pressed': String(c === cat), onclick: () => { cat = c; paintChips(); } }, c)));
  paintChips();
  const goBtn = h('button.btn.btn-live.btn-block', { 'data-start-live': '1', onclick: tapGo });
  const paintGo = () => {
    goBtn.disabled = !!go; goBtn.dataset.go = go || '';
    mount(goBtn, raw(icon('live', 20)), go === 'starting' ? 'Starting…' : go === 'waiting' ? 'Waiting for your camera…' : 'Go Live');
    // The line under the button, so nothing moves when it is tapped.
    hint.textContent = go === 'waiting' ? 'Allow the camera if asked. Your live then starts by itself.'
      : 'Once live, you can invite up to five co-hosts or start a battle.';
  };
  paintGo();
  // The second tap of a double tap on the "Go Live" that opened this page can land here: it must not start a live.
  goBtn.style.pointerEvents = 'none';
  setTimeout(() => { goBtn.style.pointerEvents = ''; }, 600);
  // Live replay: recorded on this phone and saved to the Legend File when the live ends.
  const canRecord = recordingSupported();
  // Off for every new live until the host turns it on: it keeps the phone busy, and hot, for the whole live.
  let record = false;
  /** One line of the settings card: an icon, a name, what it does, and its switch or arrow. */
  const row = (tag, attrs, ic, name, lines, end) => h(`${tag}.ls-record`, attrs, h('span.ls-ico', raw(icon(ic, 18))),
    h('span.ls-text', h('span.ls-name', name), lines.map(l => h('span.ls-sub', l))), end);
  const arrow = () => raw(icon('back', 16, 'mod-chev'));
  const recordRow = row('div', { 'data-record-row': '1' }, 'record', 'Record a replay', [canRecord ? 'For this live only. Off keeps your phone cooler.' : 'This browser can\'t record lives.'],
    canRecord ? toggle(record, v => { record = v; }, 'Record a replay') : null);
  // Moderators saved for every live, and what they did in earlier ones.
  const modRow = row('button.ls-mods', { type: 'button', 'data-mod-team': '1', onclick: () => openTeamSheet(store.get().user.uid) }, 'shield', 'Moderators', ['Trusted people who help in your lives.'], arrow());
  // The revenue split, before anyone earns.
  const splitRow = row('button.ls-mods.ls-split', { type: 'button', 'data-split-info': '1', onclick: openSplitSheet }, 'gift',
    ['Gifts', giftingOpen() ? null : h('span.ls-soon', 'Gifting coming soon')], ['You: 80% you / 20% LEGENDS', 'Guests: 80% guest / 20% you / 0% LEGENDS'], arrow());
  // A phone lying down has no room for that row: the same button, on one line at the top.
  const splitTop = h('button.pill.pill-dark.ls-split-top', { type: 'button', 'data-split-top': '1', onclick: openSplitSheet }, 'Gifts 80% you / 20% LEGENDS · Guest boxes 80% guest / 20% you');
  root.append(h('div.live-setup', video,
    h('div.room-top', h('button.round-btn', { 'aria-label': 'Close', onclick: () => navigate('/create') }, raw(icon('close', 20))), splitTop, h('div.grow'), h('span.pill.pill-dark', 'PREVIEW')),
    h('div.ls-panel', h('div', h('h2', 'Go Live'), title, chips, h('div.ls-group', recordRow, modRow, splitRow), access, status, goBtn, hint))));

  /** The browser's own answer (allowed, refused, no camera): the preview, or what to do without it. */
  async function openCamera() {
    let s = null, c = null;
    try { c = await openMine(); s = c.stream; } catch { /* s stays null */ }
    if (left) { s?.getTracks().forEach(t => t.stop()); return; } // the page was closed while the browser was asking
    camera = s ? 'on' : 'off';
    if (s) { mine = c; video.srcObject = s; }
    status.textContent = s ? '' : 'Camera/microphone unavailable — allow access in your browser to broadcast. You can still start the live and enable them later.';
    if (go !== 'waiting') return;
    // Without a camera nothing starts by itself: the button is back, for whoever wants to go live without one.
    if (s) start(); else { go = null; awake(false); paintGo(); }
  }
  /** Why this account can't go live now, told at once. */
  function refused() {
    const refusal = goLiveRefusal();
    if (refusal) toast(refusal.text, { type: 'error', ms: 6000, action: refusal.kind === 'live' ? { label: 'Details', onClick: () => navigate('/restricted?type=live') } : undefined });
    return !!refusal;
  }
  /* The button works from the start: a tap while the camera is still starting counts, and the live
     starts by itself as soon as the camera is on (with the title and choices as they are then). */
  function tapGo() {
    if (go || refused()) return;
    awake(true);
    if (camera !== 'starting') return start();
    go = 'waiting'; paintGo();
  }
  async function start() {
    if (refused()) { go = null; awake(false); paintGo(); return; }
    go = 'starting'; paintGo();
    closeAllSheets(); // the moderators' window, opened while waiting: the live takes over the screen
    try {
      const id = await startRoom({ title: title.value, category: cat, recordReplay: record });
      ping({ live: true }).catch(() => {});
      if (mine) { handOver(mine); mine = null; } // still on: the live goes on with it
      navigate(`/live/${id}`, { replace: true });
    } catch (e) { toast(errMsg(e), { type: 'error' }); go = null; awake(false); paintGo(); }
  }
  // What the live needs, fetched while the host is still choosing.
  import('./live-room.js').then(() => import('../services/media.js')).then(m => m.warmUp()).catch(() => {});
  openCamera(); // not awaited: the page (and leaving it) works while the browser is asking
  return () => { stopAccess.forEach(f => f()); left = true; go = null; awake(false); mine?.stream.getTracks().forEach(t => t.stop()); mine = null; };
}

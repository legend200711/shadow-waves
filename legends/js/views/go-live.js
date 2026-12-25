/** Go Live setup: camera preview, title, category. */
import { h, raw, mount } from '../core/dom.js';
import { icon } from '../ui/icons.js';
import { navigate } from '../core/router.js';
import { startRoom, goLiveRefusal } from '../services/live.js';
import { ping } from '../services/presence.js';
import { LIVE_CATEGORIES } from '../core/config.js';
import { toast, errMsg } from '../ui/toast.js';
import { giftingOpen } from '../core/android-app.js';
import { toggle } from '../ui/components.js';
import { replaySettings, saveReplaySettings } from '../services/replays.js';
import { recordingSupported } from '../media/stage-recorder.js';
import { openTeamSheet } from '../ui/live-mod.js';
import { closeAllSheets } from '../ui/sheet.js';
import { store } from '../core/store.js';
import { openSplitSheet } from '../ui/earnings-ui.js';

export async function render(root) {
  let stream = null, cat = LIVE_CATEGORIES[0];
  // camera: 'starting' (or the browser is still asking for it) | 'on' | 'off' (refused or missing).
  // go: null | 'waiting' (tapped, the live starts as soon as the camera is on) | 'starting' (the live is being opened).
  let camera = 'starting', go = null, left = false;
  const video = h('video', { autoplay: true, muted: true, playsInline: true });
  const status = h('div.small.muted', { 'data-live-status': '1' });
  const hint = h('p.tiny.muted', { role: 'status', 'data-live-hint': '1', style: { textAlign: 'center', marginTop: '10px' } });
  const title = h('input.input', { id: 'liveTitle', placeholder: 'What\'s happening on your live?', maxlength: 80 });
  const chips = h('div.chips.wrap', { style: { margin: '10px 0' } });
  const paintChips = () => mount(chips, ...LIVE_CATEGORIES.map(c => h(`button.chip${c === cat ? '.active' : ''}`, { onclick: () => { cat = c; paintChips(); } }, c)));
  paintChips();
  const goBtn = h('button.btn.btn-live.btn-block', { 'data-start-live': '1', onclick: tapGo });
  const paintGo = () => {
    goBtn.disabled = !!go; goBtn.dataset.go = go || '';
    mount(goBtn, raw(icon('live', 18)), go === 'starting' ? 'Starting…' : go === 'waiting' ? 'Waiting for your camera…' : 'Go Live');
    // The line under the button, so nothing moves when it is tapped.
    hint.textContent = go === 'waiting' ? 'Allow the camera if your browser asks. Your live starts by itself once it is on.'
      : 'Once live, invite up to five co-hosts or challenge another live Legend to a battle.';
  };
  paintGo();
  // The second tap of a double tap on the "Go Live" that opened this page can land here: it must not start a live.
  goBtn.style.pointerEvents = 'none';
  setTimeout(() => { goBtn.style.pointerEvents = ''; }, 600);
  // Live replay: recorded on this phone and saved to the Legend File when the live ends.
  const canRecord = recordingSupported();
  let record = canRecord && replaySettings().record !== false;
  const recordRow = h('div.ls-record', { 'data-record-row': '1' }, raw(icon('record', 18)),
    h('div.grow', h('div.small', { style: { fontWeight: 700 } }, 'Record a replay'),
      h('div.tiny.muted', canRecord ? 'Saved when the live ends — you choose who can watch it.' : 'This browser can\'t record lives.')),
    canRecord ? toggle(record, v => { record = v; saveReplaySettings({ record: v }).catch(() => {}); }, 'Record a replay') : null);
  // Moderators saved for every live, and what they did in earlier ones.
  const modRow = h('button.ls-record.ls-mods', { type: 'button', 'data-mod-team': '1', onclick: () => openTeamSheet(store.get().user.uid) }, raw(icon('shield', 18)),
    h('span.grow', h('span.small', { style: { fontWeight: 700, display: 'block' } }, 'Moderators'), h('span.tiny.muted', { style: { display: 'block' } }, 'Trusted people who help in every live of yours.')), raw(icon('back', 15, 'mod-chev')));
  // The revenue split, before anyone earns.
  const splitRow = h('button.ls-record.ls-mods.ls-split', { type: 'button', 'data-split-info': '1', onclick: openSplitSheet }, raw(icon('gift', 18)),
    h('span.grow', h('span.small', { style: { fontWeight: 700, display: 'block' } }, 'Your gifts: 80% you / 20% LEGENDS'), h('span.tiny.muted', { style: { display: 'block' } }, 'Guest boxes: 80% guest / 20% you / 0% LEGENDS'), giftingOpen() ? null : h('span.tiny.gifting-soon-tag', 'Gifting coming soon')), raw(icon('back', 15, 'mod-chev')));
  // A phone lying down has no room for that row: the same button, on one line at the top.
  const splitTop = h('button.pill.pill-dark.ls-split-top', { type: 'button', 'data-split-top': '1', onclick: openSplitSheet }, 'Gifts 80% you / 20% LEGENDS · Guest boxes 80% guest / 20% you');
  root.append(h('div.live-setup', video,
    h('div.room-top', h('button.round-btn', { 'aria-label': 'Close', onclick: () => navigate('/create') }, raw(icon('close', 20))), splitTop, h('div.grow'), h('span.pill.pill-dark', 'PREVIEW')),
    h('div.ls-panel', h('div', h('h2.display', { style: { fontSize: '18px', marginBottom: '10px' } }, 'Go Live'), title, chips, recordRow, modRow, splitRow, status, h('div', { style: { height: '10px' } }), goBtn, hint))));

  /** The browser's own answer (allowed, refused, no camera): the preview, or what to do without it. */
  async function openCamera() {
    let s = null;
    try { s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: true }); } catch { /* s stays null */ }
    if (left) { s?.getTracks().forEach(t => t.stop()); return; } // the page was closed while the browser was asking
    camera = s ? 'on' : 'off';
    if (s) { stream = s; video.srcObject = s; }
    status.textContent = s ? '' : 'Camera/microphone unavailable — allow access in your browser to broadcast. You can still start the live and enable them later.';
    if (go !== 'waiting') return;
    // Without a camera nothing starts by itself: the button is back, for whoever wants to go live without one.
    if (s) start(); else { go = null; paintGo(); }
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
    if (go) return;
    if (camera !== 'starting') return start();
    if (refused()) return;
    go = 'waiting'; paintGo();
  }
  async function start() {
    if (refused()) { go = null; paintGo(); return; }
    go = 'starting'; paintGo();
    closeAllSheets(); // the moderators' window, opened while waiting: the live takes over the screen
    try {
      stream?.getTracks().forEach(t => t.stop()); stream = null;
      const id = await startRoom({ title: title.value, category: cat, recordReplay: record });
      ping({ live: true }).catch(() => {});
      navigate(`/live/${id}`, { replace: true });
    } catch (e) { toast(errMsg(e), { type: 'error' }); go = null; paintGo(); }
  }
  openCamera(); // not awaited: the page (and leaving it) works while the browser is asking
  return () => { left = true; go = null; stream?.getTracks().forEach(t => t.stop()); };
}

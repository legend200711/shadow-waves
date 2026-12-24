/** Go Live setup: camera preview, title, category. */
import { h, raw, mount } from '../core/dom.js';
import { icon } from '../ui/icons.js';
import { navigate } from '../core/router.js';
import { startRoom, goLiveRefusal } from '../services/live.js';
import { ping } from '../services/presence.js';
import { LIVE_CATEGORIES } from '../core/config.js';
import { toast, errMsg } from '../ui/toast.js';
import { toggle } from '../ui/components.js';
import { replaySettings, saveReplaySettings } from '../services/replays.js';
import { recordingSupported } from '../media/stage-recorder.js';
import { openTeamSheet } from '../ui/live-mod.js';
import { store } from '../core/store.js';

export async function render(root) {
  let stream = null, cat = LIVE_CATEGORIES[0];
  const video = h('video', { autoplay: true, muted: true, playsInline: true });
  const status = h('div.small.muted');
  const title = h('input.input', { id: 'liveTitle', placeholder: 'What\'s happening on your live?', maxlength: 80 });
  const chips = h('div.chips.wrap', { style: { margin: '10px 0' } });
  const paintChips = () => mount(chips, ...LIVE_CATEGORIES.map(c => h(`button.chip${c === cat ? '.active' : ''}`, { onclick: () => { cat = c; paintChips(); } }, c)));
  paintChips();
  const goBtn = h('button.btn.btn-live.btn-block', { 'data-start-live': '1' }, raw(icon('live', 18)), 'Go Live');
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
  root.append(h('div.live-setup', video,
    h('div.room-top', h('button.round-btn', { 'aria-label': 'Close', onclick: () => navigate('/create') }, raw(icon('close', 20))), h('div.grow'), h('span.pill.pill-dark', 'PREVIEW')),
    h('div.ls-panel', h('div', h('h2.display', { style: { fontSize: '18px', marginBottom: '10px' } }, 'Go Live'), title, chips, recordRow, modRow, status, h('div', { style: { height: '10px' } }), goBtn,
      h('p.tiny.muted', { style: { textAlign: 'center', marginTop: '10px' } }, 'Once live, invite up to five co-hosts or challenge another live Legend to a battle.')))));
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: true });
    video.srcObject = stream;
  } catch (e) {
    status.textContent = 'Camera/microphone unavailable — allow access in your browser to broadcast. You can still start the live and enable them later.';
  }
  goBtn.addEventListener('click', async () => {
    const refusal = goLiveRefusal();
    if (refusal) { toast(refusal.text, { type: 'error', ms: 6000, action: refusal.kind === 'live' ? { label: 'Details', onClick: () => navigate('/restricted?type=live') } : undefined }); return; }
    goBtn.disabled = true; goBtn.textContent = 'Starting…';
    try {
      stream?.getTracks().forEach(t => t.stop()); stream = null;
      const id = await startRoom({ title: title.value, category: cat, recordReplay: record });
      ping({ live: true }).catch(() => {});
      navigate(`/live/${id}`, { replace: true });
    } catch (e) { toast(errMsg(e), { type: 'error' }); goBtn.disabled = false; goBtn.textContent = 'Go Live'; }
  });
  return () => stream?.getTracks().forEach(t => t.stop());
}

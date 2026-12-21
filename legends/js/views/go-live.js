/** Go Live setup: camera preview, title, category. */
import { h, raw, mount } from '../core/dom.js';
import { icon } from '../ui/icons.js';
import { navigate } from '../core/router.js';
import { startRoom } from '../services/live.js';
import { LIVE_CATEGORIES } from '../core/config.js';
import { toast, errMsg } from '../ui/toast.js';
import { toggle } from '../ui/components.js';
import { replaySettings, saveReplaySettings } from '../services/replays.js';
import { recordingSupported } from '../media/stage-recorder.js';

/* Virtual Studio green screen: loaded on demand; without it Go Live works exactly as before. */
const studio = () => import('../../studio/js/integration.js').catch(() => null);

export async function render(root) {
  let stream = null, cat = LIVE_CATEGORIES[0], gs = null, closed = false;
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
  // Green screen: summary of the look saved in the Virtual Studio, a quick on/off, and a way in.
  const gsText = h('div.tiny.muted', { 'data-gs-summary': '1' }, 'Loading…');
  const gsSlot = h('span', { style: { display: 'contents' } }); // the switch lays out as a direct child of the row
  const gsRow = h('div.ls-record', { 'data-gs-row': '1' }, raw(icon('sparkle', 18)),
    h('div.grow', h('div.small', { style: { fontWeight: 700 } }, 'Green screen'), gsText), gsSlot,
    h('a.btn.btn-ghost.btn-sm', { href: 'legends/studio/?return=go-live', 'data-open-studio': '1' }, 'Studio'));
  async function paintGreenScreen() {
    const G = await studio();
    if (closed) return;
    if (!G || !G.canProcessCamera()) { gsText.textContent = 'Not available in this browser'; mount(gsSlot); return; }
    const sum = G.greenScreenSummary();
    gsText.textContent = sum.on ? sum.text : 'Off — set up backgrounds in the Virtual Studio';
    const { settings } = (await import('../../studio/js/settings.js')).loadSettings();
    const configured = settings.mode !== 'off' || settings.layout === 'pip';
    mount(gsSlot, configured ? toggle(settings.enabled, async v => { G.setGreenScreenEnabled(v); await preview(); }, 'Green screen') : null);
  }
  /** (Re)starts the preview with the green screen as viewers will see it. */
  let previewSeq = 0;
  async function preview() {
    const seq = ++previewSeq;
    gs?.stop(); gs = null;
    if (stream) {
      const G = await studio();
      const next = G ? await G.withGreenScreen(stream) : null;
      if (closed || seq !== previewSeq) { next?.stop(); return; } // closed, or switched again meanwhile
      gs = next;
      video.srcObject = gs?.stream || stream;
    }
    paintGreenScreen();
  }

  root.append(h('div.live-setup', video,
    h('div.room-top', h('button.round-btn', { 'aria-label': 'Close', onclick: () => navigate('/create') }, raw(icon('close', 20))), h('div.grow'), h('span.pill.pill-dark', 'PREVIEW')),
    h('div.ls-panel', h('div', h('h2.display', { style: { fontSize: '18px', marginBottom: '10px' } }, 'Go Live'), title, chips, recordRow, gsRow, status, h('div', { style: { height: '10px' } }), goBtn,
      h('p.tiny.muted', { style: { textAlign: 'center', marginTop: '10px' } }, 'Once live, invite up to five co-hosts or challenge another live Legend to a battle.')))));
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: true });
    video.srcObject = stream;
  } catch (e) {
    status.textContent = 'Camera/microphone unavailable — allow access in your browser to broadcast. You can still start the live and enable them later.';
  }
  if (closed) { stream?.getTracks().forEach(t => t.stop()); return; }
  preview();
  goBtn.addEventListener('click', async () => {
    goBtn.disabled = true; goBtn.textContent = 'Starting…';
    try {
      gs?.stop(); gs = null;
      stream?.getTracks().forEach(t => t.stop()); stream = null;
      const id = await startRoom({ title: title.value, category: cat, recordReplay: record });
      navigate(`/live/${id}`, { replace: true });
    } catch (e) { toast(errMsg(e), { type: 'error' }); goBtn.disabled = false; goBtn.textContent = 'Go Live'; }
  });
  return () => { closed = true; gs?.stop(); stream?.getTracks().forEach(t => t.stop()); };
}

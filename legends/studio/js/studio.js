/**
 * studio.js — the LEGENDS Virtual Studio page (green screen only), standalone and isolated.
 *
 * It uses no Firebase, no Worker, no Legends module: only the camera, the GPU and the browser.
 * "Live" mode previews the camera before going live and can run a local test broadcast (a
 * WebRTC connection inside this page, the same way Legends live sends a camera) to show what
 * viewers would receive. "Record" mode records a video file for the feed on the device.
 */
import { GreenScreenEngine, DEFAULTS } from './engine/green-screen.js';
import { builtInBackgrounds, animatedBackgrounds, backgroundFromFile, releaseBackground, saveUploadedPicture, loadSavedUpload, forgetSavedUpload, SAVED_UPLOAD_ID } from './engine/backgrounds.js';
import { openCamera, listCameras, stopStream, QUALITY } from './engine/camera.js';
import { detectCapabilities, describeCapabilities } from './engine/capabilities.js';
import { StudioRecorder, MAX_RECORDING_MS } from './engine/recorder.js';
import { guessKeyColor, rgbToHex, KEY_PRESETS } from './engine/keying.js';
import { loadSettings, saveSettings } from './settings.js';
import { putRecording } from './handoff.js';
import { icon } from './icons.js';

/* ── tiny DOM helper (text children are always text, never HTML) ── */
function h(tag, attrs, ...kids) {
  let id = null;
  tag = tag.replace(/#([\w-]+)/, (_, x) => { id = x; return ''; });
  const [name, ...cls] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (cls.length) el.className = cls.join(' ');
  if (id) el.id = id;
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs) || attrs.__html !== undefined)) { kids.unshift(attrs); attrs = null; }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') Object.assign(el.style, v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false) continue;
    if (c instanceof Node) el.append(c);
    else if (c.__html !== undefined) el.insertAdjacentHTML('beforeend', c.__html);
    else el.append(String(c));
  }
  return el;
}
/** Replaces an element's children, skipping empty (null/false) entries. */
const fill = (el, ...kids) => el.replaceChildren(...kids.flat().filter(k => k != null && k !== false));
const I = (name, size) => ({ __html: icon(name, size) });
const $ = sel => document.querySelector(sel);
const fmtTime = ms => { const s = Math.floor(ms / 1000); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
const fmtBytes = b => b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`;

/* ── state ── */
const TEST = new URLSearchParams(location.search).has('test');
const QS = new URLSearchParams(location.search);
const RETURN = QS.get('return') === 'go-live';
const FROM_POST = QS.get('return') === 'post'; // opened from the video post composer
const caps = detectCapabilities();
const saved = loadSettings();
const ui = {
  view: QS.get('mode') === 'record' || FROM_POST ? 'record' : 'live', // live | record
  tab: 'effect',           // effect | background | adjust | camera
  bgTab: 'library',
  facing: 'user', deviceId: saved.deviceId, quality: saved.quality,
  mirror: true,
  stream: null, micError: null,
  library: [], animated: [], uploads: [],
  background: saved.background,
  recorder: null, result: null,
  loop: null,
};
const engine = new GreenScreenEngine({ forceCpu: new URLSearchParams(location.search).has('cpu') });
engine.set(saved.settings);
if (TEST) window.__studio = { engine, ui, caps };

let saveTimer = null;
/** The background id lives use: uploaded videos aren't kept, so lives fall back to the default. */
function savedBackgroundId() {
  if (!ui.background.startsWith('upload-')) return ui.background;
  return 'midnight-stage';
}
function persistNow() {
  clearTimeout(saveTimer); saveTimer = null;
  saveSettings({ settings: { ...engine.settings, matte: false, enabled: comparing ? (ui.enabledBeforeCompare ?? true) : engine.settings.enabled }, background: savedBackgroundId(), quality: ui.quality, deviceId: ui.deviceId });
}
function persist() { clearTimeout(saveTimer); saveTimer = setTimeout(persistNow, 250); }

/* ── toasts ── */
function toast(text, type = 'info', ms = 3800) {
  const t = h(`div.toast.${type}`, { role: 'status' }, I(type === 'error' ? 'warn' : type === 'ok' ? 'check' : 'sparkle', 18), h('span', text));
  $('#toasts').append(t);
  requestAnimationFrame(() => t.classList.add('in'));
  setTimeout(() => { t.classList.remove('in'); setTimeout(() => t.remove(), 400); }, ms);
}

/* ══════════════ Layout ══════════════ */
const stageFrame = h('div.stage-frame');
const stageMsg = h('div.stage-msg.hidden');
const pill = h('div.pill', h('span.dot'), h('span.pill-text', 'PREVIEW'));
const statsChip = h('span.chip.mono', '— fps');
const rendererChip = h('span.chip', '');
const countdown = h('div.countdown.hidden');
const fxSwitch = h('button.fx-switch', { type: 'button', role: 'switch', 'aria-label': 'Effects on or off', 'data-fx-switch': '1', onclick: () => setEnabled(!engine.settings.enabled) },
  h('span.track', h('span.knob')), h('span.fx-label', 'EFFECTS'));
const compareBtn = h('button.icon-btn', { type: 'button', title: 'Hold to compare with the original camera', 'aria-label': 'Hold to compare' }, I('compare'));
const matteBtn = h('button.icon-btn', { type: 'button', title: 'Show the matte (white = kept)', 'aria-label': 'Show matte', 'aria-pressed': 'false', onclick: () => { engine.set({ matte: !engine.settings.matte }); paintTools(); } }, I('matte'));
const mirrorBtn = h('button.icon-btn', { type: 'button', title: 'Mirror the preview (viewers always see it unmirrored)', 'aria-label': 'Mirror preview', onclick: () => { ui.mirror = !ui.mirror; paintTools(); } }, I('mirror'));
const pipBtn = h('button.icon-btn', { type: 'button', title: 'Picture-in-picture window', 'aria-label': 'Picture-in-picture', 'data-pip': '1', onclick: togglePip }, I('pip'));
const flipBtn = h('button.icon-btn', { type: 'button', title: 'Switch camera', 'aria-label': 'Switch camera', onclick: flipCamera }, I('flip'));
let comparing = false;
const compareOn = e => { e.preventDefault(); comparing = true; engine.set({ enabled: false }); stageFrame.classList.add('comparing'); };
const compareOff = () => { if (!comparing) return; comparing = false; engine.set({ enabled: ui.enabledBeforeCompare ?? true }); stageFrame.classList.remove('comparing'); };
compareBtn.addEventListener('pointerdown', e => { ui.enabledBeforeCompare = engine.settings.enabled; compareOn(e); });
['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => compareBtn.addEventListener(ev, compareOff));

const stage = h('section.stage', { 'aria-label': 'Preview' },
  stageFrame, stageMsg, countdown,
  h('div.stage-top', pill, h('div.grow'), statsChip),
  h('div.stage-tools', flipBtn, mirrorBtn, matteBtn, compareBtn, caps.pip ? pipBtn : null),
  h('div.stage-bottom', fxSwitch));

const actionBar = h('div.action-bar');
const tabsNav = h('nav.tabs', { role: 'tablist' });
const panelBody = h('div.panel-body');
const panel = h('aside.panel.glass', tabsNav, panelBody);

const viewSeg = h('div.seg.view-seg', { role: 'tablist', 'aria-label': 'Studio mode' });
function paintViewSeg() {
  viewSeg.replaceChildren(...[['live', 'live', 'Live'], ['record', 'record', 'Record']].map(([v, ic, l]) =>
    h(`button${ui.view === v ? '.active' : ''}`, { type: 'button', role: 'tab', 'aria-selected': String(ui.view === v), 'data-view': v, onclick: () => setView(v) }, I(ic, 16), l)));
}

document.body.append(h('div.app',
  h('header.topbar.glass',
    h('div.brand', h('span.brand-hex', I('hex', 30)), h('div', h('div.brand-name', 'LEGENDS'), h('div.brand-sub', 'VIRTUAL STUDIO · GREEN SCREEN'))),
    viewSeg,
    h('div.top-chips', rendererChip,
      h('span.chip.chip-iso', { title: 'Your look is saved on this device and used when you go live on Legends. Video is processed on this device only.' }, 'USED IN YOUR LIVES'),
      FROM_POST
        ? h('a.btn.primary.done-btn', { href: '../../#/create/video', 'data-done': '1' }, I('check', 16), 'Back to post')
        : h('a.btn.primary.done-btn', { href: '../../#/go-live', 'data-done': '1' }, I('check', 16), RETURN ? 'Done' : 'Go Live'))),
  h('main.main', h('div.stage-col', stage, actionBar), panel),
  h('div#toasts'),
  h('video#pipVideo', { muted: true, playsInline: true, 'aria-hidden': 'true' })));

/* ══════════════ Panel ══════════════ */
const TABS = [['effect', 'sparkle', 'Effect'], ['background', 'layers', 'Background'], ['adjust', 'sliders', 'Adjust'], ['camera', 'camera', 'Camera']];
function paintTabs() {
  tabsNav.replaceChildren(...TABS.map(([id, ic, label]) => h(`button.tab${ui.tab === id ? '.active' : ''}`, { type: 'button', role: 'tab', 'aria-selected': String(ui.tab === id), 'data-tab': id, onclick: () => { ui.tab = id; paintTabs(); paintPanel(); } }, I(ic, 18), h('span', label))));
}

const MODE_CARDS = [
  ['off', 'off', 'No effect', 'Your camera as it is'],
  ['green', 'green', 'Green screen', 'Physical green backdrop'],
  ['blue', 'blue', 'Blue screen', 'Physical blue backdrop'],
  ['custom', 'custom', 'Custom color', 'Any solid-colour backdrop'],
  ['ai', 'ai', 'AI background', 'No green screen needed'],
  ['plate', 'plate', 'Clean plate', 'No screen, no AI — fallback'],
];

function slider({ id, label, min = 0, max = 1, step = 0.01, value, hint, disabled, onInput, fmt = v => `${Math.round(v * 100)}` }) {
  const out = h('output.sl-val', fmt(value));
  const input = h('input', { type: 'range', id, min, max, step, value, disabled, 'aria-label': label,
    oninput: e => { const v = +e.target.value; out.textContent = fmt(v); input.style.setProperty('--p', `${((v - min) / (max - min)) * 100}%`); onInput(v); } });
  input.style.setProperty('--p', `${((value - min) / (max - min)) * 100}%`);
  return h(`label.slider${disabled ? '.disabled' : ''}`, h('div.sl-head', h('span', label), out), input, hint ? h('div.sl-hint', hint) : null);
}

function paintPanel() {
  const s = engine.settings;
  panelBody.classList.remove('enter'); void panelBody.offsetWidth; panelBody.classList.add('enter');
  if (ui.tab === 'effect') {
    const cards = h('div.mode-grid', MODE_CARDS.map(([id, ic, title, sub]) => {
      const unavailable = id === 'ai' && (!caps.ai || engine.aiState === 'failed');
      return h(`button.mode-card${s.mode === id ? '.active' : ''}${unavailable ? '.warn' : ''}`, { type: 'button', 'data-mode': id, 'aria-pressed': String(s.mode === id), onclick: () => setMode(id) },
        h(`span.mc-ico.mc-${id}`, I(ic, 22)), h('span.mc-title', title), h('span.mc-sub', unavailable ? 'Unavailable here — uses clean plate' : sub));
    }));
    const extra = [];
    if (s.mode === 'custom') {
      const color = h('input.color', { type: 'color', value: s.keyColor, 'aria-label': 'Key colour', oninput: e => { engine.set({ keyColor: e.target.value }); persist(); } });
      extra.push(h('div.sub-card',
        h('div.row', h('div.grow', h('div.sc-title', 'Key colour'), h('div.sc-text', 'Pick the colour of your backdrop.')), color),
        h('div.row.gap', h('button.btn.ghost', { type: 'button', 'data-eyedrop': '1', onclick: startEyedrop }, I('drop', 16), 'Pick from preview'), h('button.btn.ghost', { type: 'button', 'data-autokey': '1', onclick: autoKey }, I('wand', 16), 'Auto-detect'))));
    }
    if (s.mode === 'green' || s.mode === 'blue') {
      extra.push(h('div.sub-card', h('div.sc-text', s.mode === 'green'
        ? 'Light the green screen evenly and stand about 1–2 m in front of it. Avoid green clothes.'
        : 'Blue screens suit people wearing green, or blond hair. Avoid blue clothes.'),
      h('div.row.gap', h('button.btn.ghost', { type: 'button', onclick: () => { setMode('custom'); autoKey(); } }, I('wand', 16), 'My screen is a different shade'))));
    }
    if (s.mode === 'ai') {
      const st = engine.aiState;
      extra.push(h('div.sub-card', h('div.row',
        h(`span.status-dot.${st}`),
        h('div.grow', h('div.sc-title', st === 'ready' ? 'AI is separating you from the background' : st === 'loading' ? (engine.aiStatus || 'Loading AI…') : st === 'failed' ? 'AI unavailable on this device' : 'AI background'),
          h('div.sc-text', 'Runs on this device. The model downloads once (about 14 MB), then works offline from the browser cache. Your video never leaves the device.')))));
    }
    if (s.mode === 'plate') {
      extra.push(h('div.sub-card',
        h('div.sc-title', engine.plateReady ? 'Empty background captured' : 'Capture your empty background'),
        h('div.sc-text', 'Works without a green screen or AI: the studio remembers the empty room, then keeps whatever differs from it. Keep the camera still. Best with steady light.'),
        h('button.btn.primary', { type: 'button', 'data-capture-plate': '1', onclick: () => capturePlate() }, I('plate', 16), engine.plateReady ? 'Capture again' : 'Step out & capture (5 s)')));
    }
    fill(panelBody, h('div.section-title', 'Background removal'), cards, ...extra);
  } else if (ui.tab === 'background') {
    paintBackgroundTab();
  } else if (ui.tab === 'adjust') {
    const chroma = ['green', 'blue', 'custom'].includes(s.mode);
    const keyed = s.mode !== 'off';
    const set = k => v => { engine.set({ [k]: v }); persist(); };
    const layoutSeg = h('div.seg.small', ['full', 'pip'].map(l => h(`button${s.layout === l ? '.active' : ''}`, { type: 'button', 'data-layout': l, onclick: () => { engine.set({ layout: l }); persist(); paintPanel(); } }, l === 'full' ? 'Full frame' : 'Picture-in-picture')));
    const corners = h('div.corners', ['tl', 'tr', 'bl', 'br'].map(c => h(`button${s.pipCorner === c ? '.active' : ''}`, { type: 'button', 'aria-label': `Corner ${c}`, 'data-corner': c, onclick: () => { engine.set({ pipCorner: c }); persist(); paintPanel(); } })));
    fill(panelBody, 
      h('div.section-title', chroma ? 'Chroma key' : s.mode === 'ai' ? 'AI mask' : s.mode === 'plate' ? 'Clean plate' : 'Keying'),
      !keyed ? h('div.sub-card', h('div.sc-text', 'Choose a background removal in Effect to adjust it.')) : null,
      slider({ id: 'slIntensity', label: chroma ? 'Key intensity' : s.mode === 'ai' ? 'Mask strength' : 'Sensitivity', value: s.intensity, disabled: !keyed, onInput: set('intensity'),
        hint: chroma ? 'Higher removes more of the screen colour (and shadows on it).' : 'Higher removes more around you.' }),
      slider({ id: 'slSoftness', label: 'Edge softness', value: s.softness, disabled: !keyed, onInput: set('softness'), hint: 'Width of the see-through band at the edges (hair, motion blur).' }),
      slider({ id: 'slSmoothing', label: 'Edge smoothing', value: s.smoothing, disabled: !keyed, onInput: set('smoothing'), hint: 'Smooths jagged or noisy edges.' }),
      slider({ id: 'slSeparation', label: 'Foreground separation', min: -0.5, max: 1, value: s.separation, disabled: !keyed, onInput: set('separation'), fmt: v => (v > 0 ? '+' : '') + Math.round(v * 100),
        hint: 'Positive cuts away a halo of background around you; negative keeps more edge detail.' }),
      slider({ id: 'slSpill', label: 'Spill removal', value: s.spill, disabled: !chroma, onInput: set('spill'), hint: chroma ? 'Removes the screen colour reflected on skin, hair and clothes.' : 'Only for green, blue and custom colour screens.' }),
      h('div.section-title', 'Layout'),
      layoutSeg,
      s.layout === 'pip' ? h('div.sub-card', h('div.row', h('div.grow', h('div.sc-title', 'Inset position'), h('div.sc-text', 'You appear in a corner over the background.')), corners),
        slider({ id: 'slPip', label: 'Inset size', min: 0.2, max: 0.6, value: s.pipSize, onInput: set('pipSize') })) : null,
      h('button.btn.ghost.block', { type: 'button', onclick: () => { const keep = { mode: s.mode, keyColor: s.keyColor, enabled: s.enabled }; engine.set({ ...DEFAULTS, ...keep }); persist(); paintPanel(); toast('Adjustments reset.'); } }, I('reset', 16), 'Reset adjustments'));
  } else {
    paintCameraTab();
  }
}

/* ── Background tab ── */
function allBackgrounds() { return [...ui.library, ...ui.animated, ...ui.uploads]; }
function paintBackgroundTab() {
  const s = engine.settings;
  const SUB = [['library', 'Library'], ['animated', 'Animated'], ['blur', 'Blur'], ['color', 'Colour'], ['uploads', 'Upload']];
  const sub = h('div.chips', SUB.map(([id, l]) => h(`button.chipbtn${ui.bgTab === id ? '.active' : ''}`, { type: 'button', 'data-bgtab': id, onclick: () => { ui.bgTab = id; paintPanel(); } }, l)));
  const tile = (bg, extra) => h(`button.bg-tile${ui.background === bg.id ? '.active' : ''}`, { type: 'button', 'data-bg': bg.id, title: bg.name, onclick: () => chooseBackground(bg.id) },
    h('img', { src: bg.thumb, alt: '' }), bg.kind === 'animated' || bg.kind === 'video' ? h('span.tile-badge', bg.kind === 'video' ? 'VIDEO' : 'LIVE') : null, h('span.tile-name', bg.name), extra);
  let body;
  if (ui.bgTab === 'library') body = h('div.bg-grid', tile({ id: 'none', name: 'Original', thumb: blankThumb('#0d1a33', 'ORIGINAL') }), ui.library.map(b => tile(b)));
  else if (ui.bgTab === 'animated') body = h('div.bg-grid', ui.animated.map(b => tile(b)));
  else if (ui.bgTab === 'blur') {
    body = h('div',
      h('button.btn.block' + (ui.background === 'blur' ? '.primary' : '.ghost'), { type: 'button', 'data-bg': 'blur', onclick: () => chooseBackground('blur') }, I('sparkle', 16), ui.background === 'blur' ? 'Background blur is on' : 'Blur my background'),
      slider({ id: 'slBlur', label: 'Blur strength', value: s.blur, onInput: v => { engine.set({ blur: v }); persist(); } }),
      h('div.sc-text', 'Works with AI background or clean plate (no green screen needed), or with a green screen.'));
  } else if (ui.bgTab === 'color') {
    const color = h('input.color.big', { type: 'color', value: s.bgColor, 'aria-label': 'Background colour', oninput: e => { engine.set({ bgColor: e.target.value }); chooseBackground('color', true); persist(); } });
    const swatches = ['#050b18', '#000000', '#0b2a6b', '#1b7cff', '#39ff88', '#ffffff'];
    body = h('div', h('div.row.gap', color, h('div.swatches', swatches.map(c => h('button.swatch', { type: 'button', style: { background: c }, 'aria-label': c, onclick: () => { engine.set({ bgColor: c }); color.value = c; chooseBackground('color'); persist(); } })))),
      h('div.sc-text', 'A solid colour behind you.'));
  } else {
    const input = h('input', { type: 'file', accept: 'image/*,video/*', hidden: true, id: 'bgUpload', onchange: e => { const f = e.target.files[0]; e.target.value = ''; if (f) addUpload(f); } });
    const drop = h('button.dropzone', { type: 'button', onclick: () => input.click() }, I('upload', 28), h('b', 'Upload a background'), h('span', 'Picture (JPG, PNG, WebP, GIF · 25 MB) or video loop (MP4, WebM · 200 MB). Stays on this device.'));
    ['dragover', 'dragenter'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('drag'); }));
    ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, () => drop.classList.remove('drag')));
    drop.addEventListener('drop', e => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) addUpload(f); });
    body = h('div', input, drop, ui.uploads.length ? h('div.bg-grid', ui.uploads.map(b => tile(b, h('span.tile-x', { role: 'button', 'aria-label': 'Remove', onclick: e => { e.stopPropagation(); removeUpload(b.id); } }, I('close', 14))))) : null);
  }
  const hint = s.mode === 'off' && !['none'].includes(ui.background)
    ? h('div.sub-card.attn', h('div.sc-text', 'Choose a background removal in Effect (or pick a background here and AI turns on).')) : null;
  fill(panelBody, h('div.section-title', 'Background'), sub, body, hint);
}
function blankThumb(color, text) {
  const c = Object.assign(document.createElement('canvas'), { width: 96, height: 96 }), x = c.getContext('2d');
  x.fillStyle = color; x.fillRect(0, 0, 96, 96);
  x.strokeStyle = 'rgba(127,227,255,.5)'; x.setLineDash([4, 4]); x.strokeRect(10, 10, 76, 76);
  x.fillStyle = '#b4c6e4'; x.font = '700 10px system-ui'; x.textAlign = 'center'; x.fillText(text, 48, 52);
  return c.toDataURL();
}

function chooseBackground(id, quiet) {
  ui.background = id;
  if (id === 'none') engine.setBackground({ kind: 'none' });
  else if (id === 'blur') engine.setBackground({ kind: 'blur' });
  else if (id === 'color') engine.setBackground({ kind: 'color' });
  else engine.setBackground(allBackgrounds().find(b => b.id === id) || { kind: 'none' });
  if (id !== 'none' && engine.settings.mode === 'off' && !quiet) {
    setMode(caps.ai && engine.aiState !== 'failed' ? 'ai' : 'plate', true);
    toast(engine.settings.mode === 'ai' ? 'AI background switched on — no green screen needed.' : 'Clean plate switched on — capture your empty background.');
  }
  if (!engine.settings.enabled) setEnabled(true);
  persist();
  if (!quiet) paintPanel();
}
async function addUpload(file) {
  try {
    const bg = await backgroundFromFile(file);
    if (bg.kind === 'image' && saveUploadedPicture(bg)) {
      // kept on this device for lives: it replaces the previously kept picture
      ui.uploads = ui.uploads.filter(u => u.id !== SAVED_UPLOAD_ID);
      releaseBackground(bg); // the kept copy is used from now on
      const kept = await loadSavedUpload();
      ui.uploads.push(kept);
      chooseBackground(kept.id);
      toast('Background added — it\'s also used when you go live.', 'ok');
    } else {
      ui.uploads.push(bg);
      chooseBackground(bg.id);
      toast(bg.kind === 'video' ? 'Video background added for this preview. Lives use pictures, library, animated, blur or colour backgrounds.' : 'Background added for this preview.', 'ok', 6000);
    }
  } catch (e) { toast(e.message, 'error'); }
}
function removeUpload(id) {
  const i = ui.uploads.findIndex(b => b.id === id);
  if (i < 0) return;
  if (ui.background === id) chooseBackground('midnight-stage', true);
  if (id === SAVED_UPLOAD_ID) forgetSavedUpload();
  releaseBackground(ui.uploads[i]);
  ui.uploads.splice(i, 1);
  paintPanel();
}

/* ── Camera tab ── */
async function paintCameraTab() {
  const cams = await listCameras();
  if (ui.tab !== 'camera') return;
  const sel = h('select.select', { 'aria-label': 'Camera', 'data-camera-select': '1', onchange: e => { ui.deviceId = e.target.value; persist(); startCamera(); } },
    h('option', { value: '' }, ui.facing === 'user' ? 'Front camera (default)' : 'Back camera'),
    cams.map(c => h('option', { value: c.id, selected: c.id === ui.deviceId }, c.label)));
  const q = h('select.select', { 'aria-label': 'Quality', onchange: e => { ui.quality = e.target.value; persist(); startCamera(); } },
    Object.keys(QUALITY).map(k => h('option', { value: k, selected: k === ui.quality }, k)));
  const track = ui.stream?.getVideoTracks()[0];
  const st = track?.getSettings?.() || {};
  const mic = ui.stream?.getAudioTracks()[0];
  const meter = h('div.meter', h('i#micLevel'));
  fill(panelBody, 
    h('div.section-title', 'Camera'),
    h('label.field', h('span', 'Camera'), sel),
    h('div.row.gap', h('label.field.grow', h('span', 'Quality'), q), h('button.btn.ghost', { type: 'button', style: { alignSelf: 'flex-end' }, onclick: flipCamera }, I('flip', 16), 'Flip')),
    h('div.sc-text.mono', track ? `${st.width || '?'}×${st.height || '?'} @ ${Math.round(st.frameRate || 0) || '?'} fps · ${track.label || 'camera'}` : 'No camera'),
    h('div.section-title', 'Microphone'),
    h('div.sub-card', h('div.row', I('mic', 18), h('div.grow', h('div.sc-title', mic ? (mic.label || 'Microphone') : 'No microphone'),
      h('div.sc-text', mic ? 'Passed through untouched — the effect never processes your audio.' : (ui.micError ? 'Microphone unavailable: ' + (ui.micError.message || ui.micError.name) : 'Not in use')))), mic ? meter : null),
    h('div.section-title', 'Device check'),
    h('ul.checklist', describeCapabilities(caps).map(([name, ok, text]) => h(`li.${ok ? 'ok' : 'no'}`, I(ok ? 'check' : 'warn', 16), h('div', h('b', name), h('span', text))))),
    h('div.sc-text.mono', { 'data-renderer': engine.rendererKind }, `Renderer: ${engine.rendererKind === 'gpu' ? 'GPU (WebGL)' : 'CPU (compatibility)'}`));
  if (mic) startMeter(mic);
}
let meterCtx = null, meterRaf = 0;
function startMeter(track) {
  try {
    meterCtx ||= new (window.AudioContext || window.webkitAudioContext)();
    meterCtx.resume?.();
    const src = meterCtx.createMediaStreamSource(new MediaStream([track]));
    const an = meterCtx.createAnalyser(); an.fftSize = 512; src.connect(an);
    const buf = new Uint8Array(an.fftSize);
    cancelAnimationFrame(meterRaf);
    const loop = () => {
      const el = document.getElementById('micLevel');
      if (!el) { src.disconnect(); return; }
      an.getByteTimeDomainData(buf);
      let peak = 0; for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
      el.style.width = `${Math.min(100, peak / 1.1)}%`;
      meterRaf = requestAnimationFrame(loop);
    };
    loop();
  } catch {}
}

/* ══════════════ Actions ══════════════ */
function setView(v) {
  if (ui.recorder) return toast('Stop the recording first.');
  ui.view = v;
  if (v === 'record') stopLoopback();
  paintViewSeg(); paintActions(); paintTools();
}
function setEnabled(on) {
  engine.set({ enabled: on });
  persist();
  paintTools();
}
function setMode(mode, quiet) {
  if (mode === 'ai' && (!caps.ai || engine.aiState === 'failed')) {
    toast('AI background isn\'t available here — using clean plate instead.', 'error');
    mode = 'plate';
  }
  engine.set({ mode, enabled: true });
  if (mode !== 'off' && ui.background === 'none') chooseBackground('midnight-stage', true);
  if (mode === 'plate' && !engine.plateReady && !quiet) toast('Step out of frame and tap "Step out & capture".');
  persist(); paintTools();
  if (!quiet || ui.tab === 'effect') paintPanel();
}

function capturePlate(seconds = 5) {
  if (!ui.stream) return toast('Start the camera first.', 'error');
  let n = seconds;
  countdown.classList.remove('hidden');
  const step = () => {
    if (n === 0) {
      countdown.classList.add('hidden');
      if (engine.capturePlate()) { toast('Empty background captured. Step back in!', 'ok'); }
      else toast('The camera isn\'t ready yet.', 'error');
      paintPanel(); return;
    }
    countdown.replaceChildren(h('div.cd-num', String(n)), h('div.cd-text', 'Step out of the frame'));
    n--; setTimeout(step, 1000);
  };
  step();
}
if (TEST) window.__studio.capturePlateNow = () => engine.capturePlate();

async function frameAt(clientX, clientY) {
  // where the picture is inside the canvas element (object-fit: contain)
  const r = engine.canvas.getBoundingClientRect();
  const k = Math.min(r.width / engine.canvas.width, r.height / engine.canvas.height);
  const cw = engine.canvas.width * k, ch = engine.canvas.height * k;
  let x = (clientX - r.left - (r.width - cw) / 2) / cw, y = (clientY - r.top - (r.height - ch) / 2) / ch;
  x = Math.min(1, Math.max(0, x)); y = Math.min(1, Math.max(0, y));
  if (stageFrame.classList.contains('mirrored')) x = 1 - x;
  // sample the camera itself (effects off for one frame)
  const was = engine.settings.enabled; engine.set({ enabled: false });
  const img = await engine.grab(); engine.set({ enabled: was });
  const px = Math.round(x * (img.width - 1)), py = Math.round(y * (img.height - 1));
  let r0 = 0, g0 = 0, b0 = 0, n = 0;
  for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) {
    const xx = Math.min(img.width - 1, Math.max(0, px + i)), yy = Math.min(img.height - 1, Math.max(0, py + j));
    const o = (yy * img.width + xx) * 4; r0 += img.data[o]; g0 += img.data[o + 1]; b0 += img.data[o + 2]; n++;
  }
  return [r0 / n / 255, g0 / n / 255, b0 / n / 255];
}
function startEyedrop() {
  stage.classList.add('eyedrop');
  toast('Tap your backdrop in the preview.');
  const once = async e => {
    stage.removeEventListener('click', once, true);
    stage.classList.remove('eyedrop');
    e.stopPropagation();
    const rgb = await frameAt(e.clientX, e.clientY);
    engine.set({ keyColor: rgbToHex(rgb), mode: 'custom' }); persist(); paintPanel();
    toast(`Key colour set to ${rgbToHex(rgb)}.`, 'ok');
  };
  stage.addEventListener('click', once, true);
}
async function autoKey() {
  const was = engine.settings.enabled; engine.set({ enabled: false });
  const img = await engine.grab(); engine.set({ enabled: was });
  const rgb = guessKeyColor(img.data, img.width, img.height);
  if (!rgb) return toast('No backdrop colour found at the edges of the picture.', 'error');
  engine.set({ keyColor: rgbToHex(rgb), mode: 'custom' }); persist(); paintPanel();
  toast(`Backdrop colour detected: ${rgbToHex(rgb)}.`, 'ok');
}

/* ── Camera ── */
async function startCamera() {
  stageMsg.classList.remove('hidden');
  stageMsg.replaceChildren(h('div.spinner'), h('div', 'Starting camera…'));
  const old = ui.stream;
  try {
    const { stream, micError } = await openCamera({ deviceId: ui.deviceId || undefined, facingMode: ui.facing, quality: ui.quality, audio: true });
    ui.micError = micError;
    if (micError) toast('Microphone unavailable — video only.', 'error', 6000);
    ui.stream = stream;
    if (!engine.source || !ui.loop) await engine.setSource(stream);
    else {
      // live test running: keep the outgoing track, swap what feeds it
      await engine.replaceVideoTrack(stream.getVideoTracks()[0]);
      for (const t of engine.output.getAudioTracks()) engine.output.removeTrack(t);
      for (const t of stream.getAudioTracks()) engine.output.addTrack(t);
      ui.loop?.swapAudio(stream.getAudioTracks()[0]);
      engine.source = stream;
    }
    stopStream(old);
    const facing = stream.getVideoTracks()[0]?.getSettings?.().facingMode;
    if (facing) ui.facing = facing === 'environment' ? 'environment' : 'user';
    stageMsg.classList.add('hidden');
    paintTools();
    if (ui.tab === 'camera') paintPanel();
  } catch (e) {
    console.warn('[studio] camera', e);
    stageMsg.replaceChildren(I('camera', 34), h('div.msg-title', 'Camera unavailable'), h('div.msg-text', e.userMessage || e.message),
      h('button.btn.primary', { type: 'button', onclick: startCamera }, I('retry', 16), 'Try again'));
  }
}
async function flipCamera() {
  ui.facing = ui.facing === 'user' ? 'environment' : 'user';
  ui.deviceId = '';
  await startCamera();
}

/* ── Picture-in-picture ── */
async function togglePip() {
  const v = $('#pipVideo');
  try {
    if (document.pictureInPictureElement) { await document.exitPictureInPicture(); return; }
    if (!engine.outTrack) return toast('This browser can\'t show the processed camera in a window.', 'error');
    v.srcObject = new MediaStream([engine.outTrack]);
    await v.play().catch(() => {});
    if (v.requestPictureInPicture) await v.requestPictureInPicture();
    else if (v.webkitSetPresentationMode) v.webkitSetPresentationMode(v.webkitPresentationMode === 'picture-in-picture' ? 'inline' : 'picture-in-picture');
  } catch (e) { toast('Picture-in-picture is not available: ' + (e.message || e.name), 'error'); }
}
$('#pipVideo').addEventListener('enterpictureinpicture', () => pipBtn.classList.add('on'));
$('#pipVideo').addEventListener('leavepictureinpicture', () => pipBtn.classList.remove('on'));

/* ── Live: local test broadcast ── */
async function startLoopback() {
  if (!caps.live) return toast('This browser can\'t send a processed camera.', 'error');
  if (!ui.stream) return toast('Start the camera first.', 'error');
  const a = new RTCPeerConnection(), b = new RTCPeerConnection();
  a.onicecandidate = e => e.candidate && b.addIceCandidate(e.candidate).catch(() => {});
  b.onicecandidate = e => e.candidate && a.addIceCandidate(e.candidate).catch(() => {});
  const remote = new MediaStream();
  b.ontrack = e => remote.addTrack(e.track);
  // exactly what Legends live does with the camera stream: addTrack(track, stream) per track
  const senders = engine.output.getTracks().map(t => a.addTrack(t, engine.output));
  const offer = await a.createOffer(); await a.setLocalDescription(offer); await b.setRemoteDescription(offer);
  const answer = await b.createAnswer(); await b.setLocalDescription(answer); await a.setRemoteDescription(answer);
  const view = h('video.viewer-video', { autoplay: true, playsInline: true, muted: true, srcObject: remote });
  const info = h('div.viewer-info.mono', 'connecting…');
  const card = h('div.viewer-card.glass', { 'data-viewer': '1' }, h('div.viewer-head', h('span.dot.live'), h('b', 'What viewers receive'), h('div.grow'), h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Stop test', onclick: stopLoopback }, I('close', 14))), view, info);
  stage.append(card);
  const timer = setInterval(async () => {
    try {
      const st = await b.getStats();
      let v = null, au = null;
      st.forEach(r => { if (r.type === 'inbound-rtp' && r.kind === 'video') v = r; if (r.type === 'inbound-rtp' && r.kind === 'audio') au = r; });
      info.textContent = v ? `${v.frameWidth || '?'}×${v.frameHeight || '?'} · ${Math.round(v.framesPerSecond || 0)} fps · audio ${au && au.packetsReceived ? 'received' : '—'}` : 'connecting…';
      if (TEST) window.__studio.loopStats = { video: v && { w: v.frameWidth, h: v.frameHeight, fps: v.framesPerSecond, frames: v.framesDecoded }, audioPackets: au?.packetsReceived || 0 };
    } catch {}
  }, 1000);
  ui.loop = {
    a, b, remote, view, card, timer,
    swapAudio(track) { const s = senders.find(x => x.track?.kind === 'audio' || (!x.track && track)); s?.replaceTrack(track).catch(() => {}); },
  };
  if (TEST) window.__studio.loopRemote = remote;
  paintActions(); paintTools();
  toast('Test broadcast running — this stays on your device.', 'ok');
}
function stopLoopback() {
  const l = ui.loop; if (!l) return;
  clearInterval(l.timer); l.a.close(); l.b.close(); l.card.remove();
  ui.loop = null;
  paintActions(); paintTools();
}

/* ── Record ── */
function startRecording() {
  if (!caps.record) return toast('This browser can\'t record video.', 'error');
  if (!ui.stream) return toast('Start the camera first.', 'error');
  try {
    ui.recorder = new StudioRecorder(engine.output, {
      onTick: ms => { const t = document.getElementById('recTime'); if (t) t.textContent = fmtTime(ms); pill.querySelector('.pill-text').textContent = `REC ${fmtTime(ms)}`; },
      onLimit: () => { toast(`Recordings can be up to ${MAX_RECORDING_MS / 60000} minutes.`); stopRecording(); },
    });
    ui.recorder.start();
  } catch (e) { ui.recorder = null; return toast(e.message, 'error'); }
  paintActions(); paintTools();
}
function pauseRecording() {
  const r = ui.recorder; if (!r) return;
  r.state === 'paused' ? r.resume() : r.pause();
  paintActions(); paintTools();
}
async function stopRecording() {
  const r = ui.recorder; if (!r) return;
  ui.recorder = null;
  try {
    const res = await r.stop();
    if (ui.result) URL.revokeObjectURL(ui.result.url);
    ui.result = res;
    if (TEST) window.__studio.lastRecording = { size: res.file.size, type: res.type, durationMs: res.durationMs, name: res.file.name, url: res.url };
  } catch (e) { toast('Recording failed: ' + e.message, 'error'); }
  paintActions(); paintTools();
}
/** Hands the recording to the Legends video composer on this device; the creator adds a caption and posts there. */
async function postToFeed(btn) {
  const res = ui.result; if (!res) return;
  btn.disabled = true;
  try {
    await putRecording({ file: res.file, durationMs: res.durationMs });
    persistNow();
    location.href = '../../#/create/video?studio=1';
  } catch (e) {
    btn.disabled = false;
    toast('Couldn\'t pass the video to the post screen. Download it and select it there instead.', 'error');
    console.warn('[studio] hand-off', e);
  }
}
function discardResult() { if (ui.result) URL.revokeObjectURL(ui.result.url); ui.result = null; paintActions(); }

function paintActions() {
  if (ui.view === 'live') {
    actionBar.replaceChildren(
      h('div.ab-text', h('b', 'Camera preview before going live'), h('span', 'Your look is saved on this device and used when you go live. Run a test broadcast to see exactly what viewers get.')),
      h('div.ab-btns',
        ui.loop
          ? h('button.btn.ghost', { type: 'button', 'data-loopback': 'stop', onclick: stopLoopback }, I('stop', 16), 'Stop test')
          : h('button.btn.ghost', { type: 'button', 'data-loopback': 'start', disabled: !caps.live, onclick: () => startLoopback().catch(e => toast(e.message, 'error')) }, I('broadcast', 16), 'Test broadcast'),
        h('a.btn.live', { href: '../../#/go-live', 'data-go-live': '1', title: 'Your look is saved and used when you go live.' }, I('live', 16), 'Go Live')));
    return;
  }
  const r = ui.recorder;
  if (r) {
    actionBar.replaceChildren(
      h('div.ab-text', h('b.rec-time', h('span.dot.live'), h('span#recTime', fmtTime(r.ms))), h('span', r.state === 'paused' ? 'Paused' : 'Recording with your effects…')),
      h('div.ab-btns',
        h('button.btn.ghost', { type: 'button', 'data-rec': 'pause', onclick: pauseRecording }, I(r.state === 'paused' ? 'play' : 'pause', 16), r.state === 'paused' ? 'Resume' : 'Pause'),
        h('button.btn.rec', { type: 'button', 'data-rec': 'stop', onclick: stopRecording }, I('stop', 16), 'Stop')));
    return;
  }
  if (ui.result) {
    const res = ui.result;
    actionBar.replaceChildren(h('div.result',
      h('video.result-video', { src: res.url, controls: true, playsInline: true, 'data-result': '1' }),
      h('div.result-side',
        h('b', 'Your video is ready'),
        h('span.mono', `${fmtTime(res.durationMs)} · ${fmtBytes(res.file.size)} · ${res.type.replace('video/', '').toUpperCase()}`),
        h('div.ab-btns',
          h('a.btn.primary', { href: res.url, download: res.file.name, 'data-download': '1' }, I('download', 16), 'Download'),
          h('button.btn.ghost', { type: 'button', onclick: discardResult }, I('retry', 16), 'Retake'),
          h('button.btn.live', { type: 'button', 'data-post': '1', title: 'Add a caption and post it to your Legends feed.', onclick: e => postToFeed(e.currentTarget) }, I('upload', 16), 'Post to feed')))));
    return;
  }
  actionBar.replaceChildren(
    h('div.ab-text', h('b', 'Background preview before recording'), h('span', caps.record ? 'What you see is what gets recorded, with your microphone.' : 'This browser can\'t record video — preview only.')),
    h('div.ab-btns', h('button.btn.rec', { type: 'button', 'data-rec': 'start', disabled: !caps.record, onclick: startRecording }, I('record', 16), 'Record')));
}

function paintTools() {
  const s = engine.settings;
  fxSwitch.classList.toggle('on', s.enabled);
  fxSwitch.setAttribute('aria-checked', String(s.enabled));
  fxSwitch.querySelector('.fx-label').textContent = s.enabled ? 'EFFECTS ON' : 'EFFECTS OFF';
  matteBtn.classList.toggle('on', !!s.matte); matteBtn.setAttribute('aria-pressed', String(!!s.matte));
  const mirrored = ui.mirror && ui.facing === 'user';
  stageFrame.classList.toggle('mirrored', mirrored);
  mirrorBtn.classList.toggle('on', ui.mirror);
  const rec = ui.recorder;
  pill.className = 'pill' + (rec ? ' rec' : ui.loop ? ' live' : '');
  pill.querySelector('.pill-text').textContent = rec ? `REC ${fmtTime(rec.ms)}${rec.state === 'paused' ? ' · PAUSED' : ''}` : ui.loop ? 'TEST BROADCAST' : ui.view === 'live' ? 'LIVE PREVIEW' : 'RECORD PREVIEW';
  rendererChip.textContent = engine.rendererKind === 'gpu' ? 'GPU' : 'CPU';
  rendererChip.title = engine.rendererKind === 'gpu' ? 'Effects run on the graphics chip (WebGL)' : 'Compatibility renderer (no WebGL)';
}

/* ══════════════ Engine events ══════════════ */
function mountCanvas() { stageFrame.replaceChildren(engine.canvas); engine.canvas.classList.add('stage-canvas'); engine.canvas.setAttribute('data-stage-canvas', '1'); }
engine.addEventListener('stats', e => {
  const { fps, width, height } = e.detail;
  statsChip.textContent = `${fps} fps · ${width}×${height}`;
  const ar = `${width} / ${height}`;
  if (stage.style.aspectRatio !== ar) stage.style.aspectRatio = ar; // portrait phones get a portrait stage
});
engine.addEventListener('status', () => {
  if (ui.tab === 'effect' && document.activeElement?.tagName !== 'INPUT') paintPanel();
});
engine.addEventListener('fallback', e => {
  const d = e.detail;
  if (d.from === 'ai') toast('AI background couldn\'t start here, so Clean plate is on instead: step out and capture your empty background.', 'error', 7000);
  if (d.from === 'gpu') toast('Graphics were reset — switched to the compatibility renderer.', 'error', 6000);
  persist(); paintPanel(); paintTools();
});
engine.addEventListener('trackchange', e => {
  mountCanvas();
  const { oldTrack, newTrack } = e.detail;
  ui.loop?.a.getSenders().forEach(s => { if (s.track === oldTrack || (!s.track && newTrack)) s.replaceTrack(newTrack).catch(() => {}); });
});

document.addEventListener('keydown', e => {
  if (e.target.closest('input, select, textarea')) return;
  if (e.key === 'e' || e.key === 'E') setEnabled(!engine.settings.enabled);
});
window.addEventListener('pagehide', () => { if (saveTimer) persistNow(); stopStream(ui.stream); engine.destroy(); });
document.addEventListener('click', e => { if (e.target.closest('[data-done], [data-go-live]') && saveTimer) persistNow(); }, true);

/* ══════════════ Start ══════════════ */
(async function init() {
  mountCanvas();
  paintViewSeg(); paintTabs(); paintActions(); paintTools();
  // the library is painted after the first frame so the page shows at once
  await new Promise(r => setTimeout(r, 0));
  ui.library = builtInBackgrounds();
  ui.animated = animatedBackgrounds();
  const kept = await loadSavedUpload();
  if (kept) ui.uploads.push(kept);
  if (!['none', 'blur', 'color'].includes(ui.background) && !allBackgrounds().some(b => b.id === ui.background)) ui.background = 'midnight-stage';
  chooseBackground(ui.background, true);
  paintPanel();
  if (!caps.camera || !caps.secure) {
    stageMsg.classList.remove('hidden');
    stageMsg.replaceChildren(I('warn', 34), h('div.msg-title', 'Camera not available'), h('div.msg-text', !caps.secure ? 'Open the studio over https to use the camera.' : 'This browser can\'t use a camera. Try Chrome, Edge, Firefox or Safari.'));
    return;
  }
  if (!caps.captureStream) toast('This browser can preview effects but can\'t broadcast or record them.', 'error', 7000);
  await startCamera();
  if (TEST) window.__studio.ready = true;
})();

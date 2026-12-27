/**
 * video-recorder.js — record a short video with the camera, for a post: camera → 3-2-1 → up to 60 seconds →
 * watch it → use it or record again. Opened by the video composer (views/create.js).
 *
 *   const close = openVideoRecorder({ onUse(file), onUpload() });   // close(): the page is left
 *
 * Nothing is uploaded here. The camera is on only while this is open and there is something to film: it is
 * let go while the video is being watched, and when the app is in the background.
 */
import { h, raw, mount } from '../core/dom.js';
import { icon } from './icons.js';
import { toast } from './toast.js';
import { confirmSheet } from './sheet.js';
import { keepAwake } from '../core/keep-awake.js';
import { recordStream } from '../media/recording.js';

export const MAX_SECONDS = 60;
export const PROMPTS = [
  'Share something positive today.',
  'Who are you thankful for?',
  'What are you proud of this week?',
  'What made you smile today?',
  'Say something kind to someone who needs it.',
  'What gets you through a hard day?',
  'What is one good thing that happened today?',
  'Tell us about someone who believed in you.',
  'What are you looking forward to?',
  'What would you tell your younger self?',
];
const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function openVideoRecorder({ onUse, onUpload }) {
  let state = 'opening', facing = 'user', stream = null, rec = null, take = null, url = '', closed = false, asking = false, ask = 0, timer = 0, left = 0;
  let prompt = Math.floor(Math.random() * PROMPTS.length);
  const letSleep = keepAwake();

  const live = h('video.vr-live', { autoplay: true, playsInline: true, muted: true });
  const watch = h('video.vr-watch', { playsInline: true, loop: true, controls: true });
  const idea = h('span', PROMPTS[prompt]);
  const ideaBox = h('div.vr-idea', { 'data-idea': '1' }, idea,
    h('button.link-btn.small', { type: 'button', 'data-next-idea': '1', onclick: () => { prompt = (prompt + 1) % PROMPTS.length; idea.textContent = PROMPTS[prompt]; } }, 'Another idea'));
  const time = h('span.pill.pill-dark.vr-time', { 'data-rec-time': '1' });
  const count = h('div.countdown', { 'aria-live': 'assertive' });
  const note = h('div.vr-note', { role: 'status' });
  const flip = h('button.round-btn', { type: 'button', 'aria-label': 'Switch camera', 'data-flip': '1', onclick: () => { facing = facing === 'user' ? 'environment' : 'user'; openCamera(); } }, raw(icon('flip', 20)));
  const shoot = h('button.vr-shoot', { type: 'button', 'data-shoot': '1', onclick: tap }, h('i'));
  const bar = h('div.vr-bar');
  const box = h('div.vr', { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Record a video' }, live, watch, count,
    h('div.room-top', h('button.round-btn', { type: 'button', 'aria-label': 'Close', 'data-rec-close': '1', onclick: leave }, raw(icon('close', 20))), h('div.grow'), time),
    h('div.vr-foot', ideaBox, note, bar));

  function paint(next, text = '') {
    state = next; box.dataset.state = next;
    note.textContent = text;
    const film = ['opening', 'ready', 'counting', 'recording'].includes(next);
    live.classList.toggle('hidden', !film); live.classList.toggle('mirror', facing === 'user');
    watch.classList.toggle('hidden', next !== 'review');
    ideaBox.classList.toggle('hidden', !film); ideaBox.lastChild.classList.toggle('hidden', next !== 'opening' && next !== 'ready');
    time.classList.toggle('hidden', !['ready', 'recording', 'review'].includes(next));
    time.textContent = next === 'review' ? clock(Math.min(take.seconds, MAX_SECONDS)) : next === 'recording' ? `0:00 / ${clock(MAX_SECONDS)}` : `Up to ${MAX_SECONDS} seconds`;
    if (next !== 'counting') mount(count);
    count.classList.toggle('hidden', next !== 'counting');
    shoot.disabled = next === 'opening';
    shoot.setAttribute('aria-label', next === 'recording' ? 'Stop recording' : next === 'counting' ? 'Cancel' : 'Start recording');
    flip.disabled = next !== 'ready';
    mount(bar, ...(film ? [h('span.vr-side'), shoot, h('span.vr-side', flip)]
      : next === 'review' ? [h('button.btn.btn-ghost', { type: 'button', 'data-again': '1', onclick: again }, 'Record again'), h('button.btn.btn-primary', { type: 'button', 'data-use': '1', onclick: use }, 'Use this')]
      : next === 'error' ? [h('button.btn.btn-ghost', { type: 'button', 'data-upload-instead': '1', onclick: () => { close(); onUpload?.(); } }, 'Upload a video'), h('button.btn.btn-primary', { type: 'button', 'data-retry': '1', onclick: openCamera }, 'Try again')]
      : [h('div.spinner', { role: 'progressbar', 'aria-label': 'Loading' })]));
  }

  /* ── Camera ── */
  function cameraOff() { ask++; const s = stream; stream = null; live.srcObject = null; s?.getTracks().forEach(t => { t.onended = null; t.stop(); }); }
  async function openCamera() {
    cameraOff(); // phones can't open the second camera while the first is on
    const mine = ask;
    paint('opening', 'Starting your camera…');
    let s;
    try {
      s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }, audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (e) {
      if (closed || mine !== ask) return;
      return paint('error', e.name === 'NotAllowedError' ? 'LEGENDS needs your camera and microphone to record. Allow them in your browser\'s settings for this site, then try again.'
        : e.name === 'NotFoundError' ? 'No camera or microphone was found on this device.' : 'Your camera couldn\'t start. Another app may be using it.');
    }
    if (closed || mine !== ask) return s.getTracks().forEach(t => t.stop());
    stream = s; live.srcObject = s; live.play().catch(() => {});
    s.getTracks().forEach(t => { t.onended = () => lost(); });
    paint('ready');
  }
  /** The camera or microphone was taken away: what was filmed so far is kept. */
  function lost() {
    if (state === 'recording') return finish();
    if (state === 'counting' || state === 'ready') { stopClock(); cameraOff(); paint('error', 'Your camera stopped. Another app may be using it.'); }
  }

  /* ── Recording ── */
  function stopClock() { clearInterval(timer); timer = 0; }
  function tap() {
    if (state === 'ready') {
      left = 3; paint('counting'); mount(count, h('span', String(left)));
      timer = setInterval(() => { if (--left) mount(count, h('span', String(left))); else { stopClock(); start(); } }, 1000);
    } else if (state === 'counting') { stopClock(); paint('ready'); }
    else if (state === 'recording') finish();
  }
  function start() {
    try {
      rec = recordStream(stream, {
        onDone: t => { rec = null; stopClock(); cameraOff(); if (t.seconds < 1) { toast('That was too short. Hold on for at least a second.', { type: 'error' }); return openCamera(); }
          take = t; url = URL.createObjectURL(t.file); watch.src = url; paint('review'); watch.play().catch(() => {}); },
        onFail: e => { console.warn('[record]', e?.message || e); rec = null; stopClock(); toast('That didn\'t record. Please try again.', { type: 'error' }); openCamera(); },
      });
    } catch (e) { console.warn('[record]', e?.message || e); cameraOff(); return paint('error', 'This browser couldn\'t record. You can upload a video instead.'); }
    paint('recording');
    timer = setInterval(() => {
      const s = rec?.elapsed() || 0;
      time.textContent = `${clock(Math.min(s, MAX_SECONDS))} / ${clock(MAX_SECONDS)}`;
      shoot.style.setProperty('--done', `${Math.min(100, s / MAX_SECONDS * 100)}%`);
      if (s >= MAX_SECONDS) finish();
    }, 100);
  }
  function finish() { stopClock(); shoot.style.removeProperty('--done'); paint('saving', 'Getting your video ready…'); rec?.stop(); }
  function dropTake() { watch.pause(); watch.removeAttribute('src'); watch.load(); URL.revokeObjectURL(url); take = null; url = ''; }
  function again() { dropTake(); openCamera(); }
  function use() { const f = take.file; close(); onUse(f); }

  /* ── Leaving: the X, Escape or the phone's back button. A video that would be lost is asked about first. ── */
  async function leave() {
    if (asking || closed) return;
    if (['recording', 'saving', 'review'].includes(state)) {
      asking = true;
      const yes = await confirmSheet({ title: 'Delete this video?', message: 'It hasn\'t been posted yet.', confirm: 'Delete', danger: true });
      asking = false;
      if (!yes) return;
    }
    close();
  }
  const onPop = () => { history.pushState({ recorder: 1 }, ''); leave(); };
  const onKey = e => { if (e.key === 'Escape' && !asking) leave(); };
  const onHide = () => {
    if (document.visibilityState === 'visible') { if (state === 'asleep') openCamera(); return; }
    if (state === 'recording') finish(); // a call or another app: keep what was filmed
    else if (state === 'counting' || state === 'ready') { stopClock(); cameraOff(); paint('asleep'); }
  };
  function close({ page = false } = {}) {
    if (closed) return;
    closed = true;
    stopClock(); rec?.cancel(); cameraOff(); if (url) dropTake(); letSleep();
    window.removeEventListener('popstate', onPop); window.removeEventListener('keydown', onKey); document.removeEventListener('visibilitychange', onHide);
    box.remove();
    if (!page && history.state?.recorder) history.back(); // takes away the step added below
  }
  history.pushState({ recorder: 1 }, ''); // so the phone's back button closes the camera, not the post
  window.addEventListener('popstate', onPop); window.addEventListener('keydown', onKey); document.addEventListener('visibilitychange', onHide);
  document.body.append(box);
  openCamera();
  return () => close({ page: true });
}

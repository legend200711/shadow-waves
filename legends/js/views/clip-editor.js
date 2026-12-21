/**
 * CLIP — cut a moment out of a live replay.
 *
 *   1. Trim: the overview bar is the whole replay (tap or drag to move around); the trim bar
 *      below zooms in around the selection, with handles for the start and the end. Nudge
 *      buttons and "set at playhead" give exact control. "Play selection" loops it.
 *   2. Preview: the clip is cut (media/clipper.js: only its bytes are downloaded and copied, no
 *      re-encoding for WebM replays) and played back exactly as it will be published.
 *   3. Publish: caption, moment, who can see it (own replays) — published at once, or sent to
 *      the creator for approval when they asked for that. The clip credits the creator and
 *      links back to the full replay.
 */
import { h, raw, mount } from '../core/dom.js';
import { icon } from '../ui/icons.js';
import { navigate } from '../core/router.js';
import { getMedia, playableUrl, clipPermission, publishClip, CLIP_MAX_S, HIGHLIGHT_MAX_S, CLIP_MIN_S } from '../services/replays.js';
import { loadIndex, makeClip, frameAt } from '../media/clipper.js';
import { empty, loader, pageHeader, avatar } from '../ui/components.js';
import { toast, errMsg } from '../ui/toast.js';
import { fmtDur, fmtPrecise, segmented, momentChips, VISIBILITY } from '../ui/replay-ui.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export async function render(root, { params, query }) {
  const id = params.id;
  root.append(loader());
  let r = null;
  try { r = await getMedia(id); } catch (e) { console.warn('[clip] load', e.code || e.message); }
  mount(root);
  const fail = (title, text) => root.append(h('div.page', pageHeader('Clip a moment', { back: true }),
    empty({ icon: 'scissors', title, text, action: r ? h('button.btn', { onclick: () => navigate(`/replay/${id}`) }, 'Back to the replay') : null })));
  if (!r || r.kind !== 'replay' || r.status !== 'published') return fail('This replay can\'t be clipped', 'It isn\'t available (yet), or it was deleted.');
  const perm = clipPermission(r);
  if (!perm.can) return fail('Clips are off', perm.reason);
  let url;
  try { url = await playableUrl(r); } catch (e) { return fail('This replay can\'t be opened', errMsg(e)); }

  const host = r.creatorUsername ? `@${r.creatorUsername}` : r.creatorName;
  let total = r.duration || 0;
  let mode = 'clip';
  const maxLen = () => (mode === 'clip' ? CLIP_MAX_S : HIGHLIGHT_MAX_S);
  const t0 = Number(query.get('t')) || 0;
  let start = Math.max(0, t0 - 10), end = start + 15;
  let keyframes = null;              // ms, once the replay's index is read
  let previewing = false, busy = null, cut = null, step = 'trim';
  const view = { a: 0, b: 0 };

  /* ── Player ── */
  const video = h('video.clip-video', { playsInline: true, preload: 'auto', src: url, 'data-clip-source': r.id });
  video.setAttribute('playsinline', '');
  const playBtn = h('button.round-btn.clip-play', { 'aria-label': 'Play or pause', 'data-clip-play': '1', onclick: () => togglePlay() });
  const timeEl = h('span.clip-time');
  const stageBox = h(`div.clip-stage${!r.width || r.height >= r.width ? '.portrait' : ''}`, video, playBtn, timeEl);

  /* ── Timelines ── */
  const overview = h('div.clip-overview', { 'data-clip-overview': '1' }, h('div.co-view'), h('div.co-sel'), h('div.co-head'));
  const track = h('div.clip-track', { 'data-clip-track': '1' },
    h('div.ct-ticks'),
    h('div.ct-sel', { 'data-drag': 'body' }, h('div.ct-h.left', { 'data-drag': 'left', 'aria-label': 'Clip start' }), h('div.ct-h.right', { 'data-drag': 'right', 'aria-label': 'Clip end' })),
    h('div.ct-head'));
  const startEl = h('b', { 'data-clip-start': '1' }), endEl = h('b', { 'data-clip-end': '1' }), lenEl = h('b', { 'data-clip-len': '1' });
  const keyNote = h('div.tiny.muted', { 'data-key-note': '1' });
  const nudge = (label, fn, attr) => h('button.btn.btn-xs', { type: 'button', [attr]: '1', onclick: () => { fn(); settle(); paint(); } }, label);
  const modeSeg = segmented([['clip', `Clip · up to ${CLIP_MAX_S} s`], ['highlight', `Highlight · up to ${HIGHLIGHT_MAX_S / 60} min`]], mode, v => {
    mode = v;
    if (end - start > maxLen()) end = start + maxLen();
    fitView(true); paint();
  }, 'data-clip-mode');
  const loopBtn = h('button.btn.btn-sm', { 'data-clip-loop': '1', onclick: () => (previewing ? stopLoop() : playSelection()) });
  const nextBtn = h('button.btn.btn-primary.grow', { 'data-clip-next': '1', onclick: makePreview }, raw(icon('scissors', 16)), 'Preview clip');

  const trimPanel = h('div.clip-panel',
    modeSeg,
    h('div.clip-tl', overview, track),
    h('div.clip-times',
      h('div.ct-col', h('span.tiny.muted', 'Start'), startEl,
        h('div.row.gap-sm', nudge('−1s', () => setStart(start - 1), 'data-start-minus'), nudge('+1s', () => setStart(start + 1), 'data-start-plus')),
        h('button.link-btn', { 'data-set-start': '1', onclick: () => { setStart(video.currentTime); settle(); paint(); } }, 'Set at playhead')),
      h('div.ct-col.mid', h('span.tiny.muted', 'Length'), lenEl, keyNote),
      h('div.ct-col.right', h('span.tiny.muted', 'End'), endEl,
        h('div.row.gap-sm', nudge('−1s', () => setEnd(end - 1), 'data-end-minus'), nudge('+1s', () => setEnd(end + 1), 'data-end-plus')),
        h('button.link-btn', { 'data-set-end': '1', onclick: () => { setEnd(video.currentTime); settle(); paint(); } }, 'Set at playhead'))),
    h('div.row.gap', loopBtn, nextBtn));

  /* ── Review & publish ── */
  const reviewVideo = h('video.clip-video', { playsInline: true, loop: true, controls: true, 'data-clip-preview': '1' });
  reviewVideo.setAttribute('playsinline', '');
  const caption = h('textarea.textarea', { id: 'clipCaption', maxlength: 300, rows: 3, placeholder: 'What happened? #tags and @mentions work' });
  const moments = momentChips(r.topic && /music/i.test(r.topic) ? 'music' : r.topic && /gam/i.test(r.topic) ? 'gaming' : 'funny');
  const vis = perm.own ? segmented(VISIBILITY, r.visibility === 'private' ? 'private' : 'public', null, 'data-clip-vis') : null;
  const reviewInfo = h('div.small.muted');
  const progressBar = h('i');
  const progress = h('div.progress.hidden', progressBar);
  const statusEl = h('div.small', { 'data-clip-status': '1' });
  const publishBtn = h('button.btn.btn-primary.grow', { 'data-clip-publish': '1', onclick: publish },
    raw(icon(perm.status === 'pending' ? 'send' : 'check', 16)), perm.status === 'pending' ? `Send to ${host} for approval` : 'Publish clip');
  const backBtn = h('button.btn', { 'data-clip-back': '1', onclick: () => { step = 'trim'; paintStep(); } }, 'Trim again');
  const reviewPanel = h('div.clip-panel',
    reviewInfo,
    h('label.field', { style: { marginTop: '10px' } }, h('span', 'Caption'), caption),
    h('div.field', h('span', 'Moment'), moments),
    vis ? h('div.field', h('span', 'Who can see it'), vis) : null,
    h('div.clip-credit-note', avatar({ displayName: r.creatorName, avatar: r.creatorAvatar }, 'xs'),
      h('span', perm.own ? 'Shows "From your live" and links to the full replay.' : `Credits ${host} and links back to the full replay.${perm.status === 'pending' ? ` ${r.creatorName} approves clips before they appear.` : ''}`)),
    progress, statusEl,
    h('div.row.gap', backBtn, publishBtn));

  const body = h('div');
  root.append(h('div.page.clip-editor', pageHeader('Clip a moment', { back: true }),
    h('div.small.muted', { style: { margin: '-6px 0 10px' } }, `From ${r.creatorName}'s live · ${r.title || 'Live replay'}`), body));

  function paintStep() {
    if (step === 'trim') {
      reviewVideo.pause();
      mount(body, stageBox, trimPanel);
      paint();
    } else {
      video.pause(); stopLoop();
      mount(body, h(`div.clip-stage${cut && cut.height >= cut.width ? '.portrait' : ''}`, reviewVideo), reviewPanel);
    }
  }

  /* ── Selection ── */
  function setStart(t) { start = clamp(t, Math.max(0, end - maxLen()), end - CLIP_MIN_S); }
  function setEnd(t) { end = clamp(t, start + CLIP_MIN_S, Math.min(total || Infinity, start + maxLen())); }
  /** Keeps the trim bar's window around the selection (the whole replay when it's short). */
  function fitView(force) {
    const span = mode === 'clip' ? 120 : 1200;
    if (!total || total <= span) { view.a = 0; view.b = total || Math.max(end, 1); return; }
    if (!force && start >= view.a && end <= view.b && view.b - view.a === span) return;
    view.a = clamp((start + end) / 2 - span / 2, 0, total - span); view.b = view.a + span;
  }
  function settle() { fitView(); }
  /** Where the clip will really start: the key frame at or before the chosen start. */
  function keyStart() {
    if (!keyframes?.length) return start;
    let k = 0;
    for (const t of keyframes) { if (t <= start * 1000 + 1) k = t; else break; }
    return k / 1000;
  }

  const pctOf = (t, a, b) => `${clamp((t - a) / Math.max(0.001, b - a), 0, 1) * 100}%`;
  function paint() {
    if (step !== 'trim') return;
    const sel = track.querySelector('.ct-sel');
    sel.style.left = pctOf(start, view.a, view.b);
    sel.style.width = `calc(${pctOf(end, view.a, view.b)} - ${pctOf(start, view.a, view.b)})`;
    track.querySelector('.ct-head').style.left = pctOf(video.currentTime, view.a, view.b);
    const T = total || Math.max(end, 1);
    Object.assign(overview.querySelector('.co-view').style, { left: pctOf(view.a, 0, T), width: `calc(${pctOf(view.b, 0, T)} - ${pctOf(view.a, 0, T)})` });
    Object.assign(overview.querySelector('.co-sel').style, { left: pctOf(start, 0, T), width: `calc(${pctOf(end, 0, T)} - ${pctOf(start, 0, T)})` });
    overview.querySelector('.co-head').style.left = pctOf(video.currentTime, 0, T);
    startEl.textContent = fmtPrecise(start); endEl.textContent = fmtPrecise(end);
    lenEl.textContent = `${(end - start).toFixed(1)} s`;
    const ks = keyStart();
    keyNote.textContent = keyframes ? (start - ks > 0.05 ? `Starts ${(start - ks).toFixed(1)} s earlier, on a key frame` : 'Starts on a key frame') : '';
    timeEl.textContent = `${fmtDur(video.currentTime)} / ${fmtDur(total)}`;
    mount(playBtn, raw(icon(video.paused ? 'play' : 'pause', 22)));
    mount(loopBtn, raw(icon(previewing ? 'pause' : 'replay', 14)), previewing ? 'Stop' : 'Play selection');
    paintTicks();
  }
  let tickKey = '';
  function paintTicks() {
    const key = `${view.a}|${view.b}`;
    if (key === tickKey) return;
    tickKey = key;
    const span = view.b - view.a, steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
    const stepS = steps.find(s => span / s <= 6) || 1200;
    const ticks = [];
    for (let t = Math.ceil(view.a / stepS) * stepS; t <= view.b; t += stepS) ticks.push(h('span', { style: { left: pctOf(t, view.a, view.b) } }, fmtDur(t)));
    mount(track.querySelector('.ct-ticks'), ...ticks);
  }

  /* ── Dragging: handles, the selection, or seeking ── */
  function dragOn(el, timeAt, handler) {
    el.addEventListener('pointerdown', e => {
      e.preventDefault();
      const what = e.target.closest('[data-drag]')?.dataset.drag || 'seek';
      el.setPointerCapture?.(e.pointerId);
      const s0 = start, e0 = end, t0 = timeAt(e.clientX);
      const move = ev => { handler(what, timeAt(ev.clientX), { s0, e0, t0 }); paint(); };
      const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); settle(); paint(); };
      el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
      move(e);
    });
  }
  const timeIn = (el, a, b) => x => { const R = el.getBoundingClientRect(); return a() + clamp((x - R.left) / R.width, 0, 1) * (b() - a()); };
  dragOn(track, timeIn(track, () => view.a, () => view.b), (what, t, { s0, e0, t0 }) => {
    if (what === 'left') setStart(t);
    else if (what === 'right') setEnd(t);
    else if (what === 'body') { const len = e0 - s0; start = clamp(s0 + (t - t0), 0, Math.max(0, (total || e0) - len)); end = start + len; }
    else seek(t);
  });
  dragOn(overview, timeIn(overview, () => 0, () => total || Math.max(end, 1)), (what, t) => {
    seek(t);
    // Moving far away carries the selection along, so the trim bar shows where you are.
    if (t < view.a || t > view.b) { const len = end - start; start = clamp(t - len / 2, 0, Math.max(0, total - len)); end = start + len; fitView(true); }
  });

  /* ── Playback ── */
  function seek(t) { stopLoop(); video.currentTime = clamp(t, 0, total || t); }
  function togglePlay() {
    if (video.paused) { video.muted = false; video.play().catch(() => { video.muted = true; video.play().catch(() => {}); }); }
    else { video.pause(); stopLoop(); }
    paint();
  }
  function playSelection() { previewing = true; video.currentTime = keyStart(); video.muted = false; video.play().catch(() => {}); paint(); }
  function stopLoop() { previewing = false; }
  video.addEventListener('timeupdate', () => {
    if (previewing && video.currentTime >= end) video.currentTime = keyStart();
    paint();
  });
  video.addEventListener('play', paint); video.addEventListener('pause', paint);
  video.addEventListener('loadedmetadata', () => {
    if (Number.isFinite(video.duration) && video.duration > 0) total = video.duration;
    end = Math.min(end, total); if (end - start < CLIP_MIN_S) start = Math.max(0, end - 15);
    fitView(true);
    video.currentTime = start;
    paint();
  });
  let renewedAt = 0;
  video.addEventListener('error', async () => {
    // The signed link expired while the editor was open: get a new one (at most once a minute).
    if (url !== r.videoUrl && Date.now() - renewedAt > 60000) {
      renewedAt = Date.now();
      try { const t = video.currentTime; url = await playableUrl(r, { fresh: true }); video.src = url; video.currentTime = t; return; } catch {}
    }
    if (!stageBox.querySelector('.clip-err')) stageBox.append(h('div.notice.error.clip-err', 'This replay can\'t be played right now.'));
  });

  // The replay's key frames (to show where the clip really starts); a WebM index read with ranges.
  loadIndex(url, r.mimeType).then(ix => {
    keyframes = ix?.keyframes || null;
    if (ix?.durationMs && !total) total = ix.durationMs / 1000;
    paint();
  }).catch(e => console.warn('[clip] index', e.message));

  /* ── Cut, preview, publish ── */
  async function makePreview() {
    if (busy) return;
    stopLoop(); video.pause();
    const ac = new AbortController();
    busy = ac;
    nextBtn.disabled = true;
    mount(nextBtn, h('span.spinner.sm'), 'Cutting… 0%');
    try {
      url = await playableUrl(r); // still valid for 10 minutes or more (a new link if needed)
      cut = await makeClip(url, {
        startMs: start * 1000, endMs: end * 1000, mimeType: r.mimeType, signal: ac.signal,
        onProgress: f => { mount(nextBtn, h('span.spinner.sm'), `Cutting… ${Math.round(f * 100)}%`); },
      });
      if (!cut.blob.size) throw new Error('The clip came out empty. Try a slightly different start.');
      if (reviewVideo.src) URL.revokeObjectURL(reviewVideo.src);
      reviewVideo.src = URL.createObjectURL(cut.blob);
      reviewInfo.textContent = `${(cut.durationMs / 1000).toFixed(1)} s · ${fmtPrecise(cut.startMs / 1000)} – ${fmtPrecise(cut.endMs / 1000)} of the replay${cut.copied ? '' : ' · re-encoded'}`;
      step = 'review'; paintStep();
      reviewVideo.play().catch(() => {});
    } catch (e) {
      if (!e.cancelled) toast(`Couldn't cut the clip: ${errMsg(e)}`, { type: 'error', ms: 6000 });
    } finally {
      busy = null; nextBtn.disabled = false;
      mount(nextBtn, raw(icon('scissors', 16)), 'Preview clip');
    }
  }

  async function publish() {
    if (busy || !cut) return;
    const ac = new AbortController();
    busy = ac;
    publishBtn.disabled = backBtn.disabled = true;
    progress.classList.remove('hidden');
    statusEl.textContent = 'Uploading…'; statusEl.className = 'small';
    try {
      const thumb = await frameAt(cut.blob, Math.min(0.6, cut.durationMs / 2000));
      const res = await publishClip(r, cut, {
        caption: caption.value, moment: moments.value, visibility: vis?.value || 'public', thumb, signal: ac.signal,
        onProgress: f => { progressBar.style.width = `${Math.round(f * 100)}%`; statusEl.textContent = f < 0.9 ? `Uploading… ${Math.round(f / 0.9 * 100)}%` : 'Finishing…'; },
      });
      busy = null;
      if (res.status === 'pending') {
        toast(`Sent to ${host} for approval — you'll get a notification.`, { type: 'success', ms: 5000 });
        navigate(`/replay/${r.id}`, { replace: true });
      } else {
        toast('Clip published!', { type: 'success' });
        navigate(`/post/${res.id}`, { replace: true });
      }
    } catch (e) {
      busy = null;
      progress.classList.add('hidden');
      statusEl.textContent = errMsg(e); statusEl.className = 'small error-text';
      publishBtn.disabled = backBtn.disabled = false;
    }
  }

  fitView(true);
  paintStep();
  return () => {
    busy?.abort?.();
    video.pause(); video.removeAttribute('src'); video.load();
    if (reviewVideo.src) { URL.revokeObjectURL(reviewVideo.src); reviewVideo.removeAttribute('src'); }
  };
}

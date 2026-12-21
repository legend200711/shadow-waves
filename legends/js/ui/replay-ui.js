/**
 * replay-ui.js — live replays and clips inside the app's screens: the REC badge, the
 * end-of-live "Save your replay" sheet, the saving indicator, replay/clip cards, the
 * "Clipped from" credit, and the small option pickers they share.
 */
import { h, raw, safeUrl, mount } from '../core/dom.js';
import { icon } from './icons.js';
import { navigate, currentPath } from '../core/router.js';
import { store } from '../core/store.js';
import { openSheet, confirmSheet } from './sheet.js';
import { toast, errMsg } from './toast.js';
import { avatar } from './components.js';
import { fmtNum, timeAgo } from '../core/format.js';
import { CLIP_POLICIES, replaySettings, momentLabel, MOMENTS } from '../services/replays.js';
import { onReplayState, savingSessions, retrySaving } from '../services/replay-recorder.js';

export const VISIBILITY = [['public', 'Everyone', 'globe'], ['followers', 'Legends only', 'users'], ['private', 'Only me', 'lock']];
export const visibilityLabel = v => VISIBILITY.find(x => x[0] === v)?.[1] || 'Everyone';
export const policyLabel = p => CLIP_POLICIES.find(x => x[0] === p)?.[1] || 'Off';

/** 75 → "1:15", 3725 → "1:02:05". */
export function fmtDur(sec) {
  const s = Math.max(0, Math.round(sec || 0)), hh = Math.floor(s / 3600), mm = Math.floor(s % 3600 / 60), ss = s % 60;
  return hh ? `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${mm}:${String(ss).padStart(2, '0')}`;
}
/** Seconds with one decimal, for the clip editor: 12.4 → "0:12.4". */
export const fmtPrecise = sec => `${fmtDur(Math.floor(sec))}.${Math.floor((sec % 1) * 10)}`;

/** A segmented picker. options = [[value, label, icon?]]; returns the element with .value. */
export function segmented(options, value, onChange, attr = 'data-opt') {
  const el = h('div.seg', { role: 'radiogroup' });
  const paint = () => mount(el, ...options.map(([v, l, ic]) => h(`button${v === value ? '.active' : ''}`, {
    type: 'button', role: 'radio', 'aria-checked': String(v === value), [attr]: v,
    onclick: () => { value = v; paint(); onChange?.(v); },
  }, ic ? raw(icon(ic, 14)) : null, l)));
  paint();
  Object.defineProperty(el, 'value', { get: () => value, set: v => { value = v; paint(); } });
  return el;
}

/** The REC badge on a live (state 'on' | 'paused'). */
export function recBadge(state) {
  if (!state) return null;
  return h(`span.pill.pill-rec${state === 'paused' ? '.paused' : ''}`, { 'data-rec-badge': state, title: state === 'paused' ? 'Recording paused' : 'This live is being recorded' },
    state === 'paused' ? raw(icon('pause', 10)) : null, state === 'paused' ? 'PAUSED' : 'REC');
}

/* ═══════════════ End of a live: "Save your replay" ═══════════════ */

const stateText = s => {
  if (s.error && s.state === 'failed') return `Not saved yet: ${errMsg(s.error)}`;
  switch (s.state) {
    case 'recording': case 'paused': case 'stopped': return 'Finishing the recording…';
    case 'uploading': return `Uploading · ${Math.round((s.progress || 0) * 100)}%`;
    case 'done': return 'Saved.';
    case 'discarded': return 'Discarded.';
    default: return 'Saving…';
  }
};

/**
 * The host chooses what happens to the replay of the live they just ended (or stopped
 * recording): title, who can watch, viewer clips — or discards it. Closing the sheet without
 * choosing keeps the replay private (it can be changed later).
 */
export function openSaveReplaySheet(session) {
  const settings = replaySettings();
  let chosen = false;
  const title = h('input.input', { id: 'replayTitle', maxlength: 120, value: session.rec.title || '' });
  const vis = segmented(VISIBILITY, settings.visibility, null, 'data-replay-vis');
  const clips = segmented(CLIP_POLICIES.map(([v, l]) => [v, l]), session.rec.clipPolicy || settings.viewerClips, () => paintHint(), 'data-replay-clips');
  const clipHint = h('div.hint');
  const paintHint = () => { clipHint.textContent = CLIP_POLICIES.find(p => p[0] === clips.value)?.[2] || ''; };
  paintHint();
  const status = h('div.replay-status', { 'data-replay-status': '1' });
  const bar = h('i');
  const progress = h('div.progress', bar);
  const meta = h('div.small.muted');
  const save = h('button.btn.btn-primary.grow', { 'data-replay-save': '1' }, raw(icon('check', 16)), 'Save replay');
  const discard = h('button.btn.btn-danger', { 'data-replay-discard': '1' }, raw(icon('trash', 16)), 'Discard');
  const retry = h('button.btn.btn-sm.hidden', { 'data-replay-retry': '1', onclick: () => { retrySaving(session); paint(); } }, 'Try again');
  const paint = () => {
    status.textContent = stateText(session);
    bar.style.width = `${Math.round((session.state === 'done' ? 1 : session.progress || 0) * 100)}%`;
    const secs = Math.round((session.rec.elapsed || session.elapsed || 0) / 1000);
    meta.textContent = secs ? `${fmtDur(secs)} recorded` : '';
    retry.classList.toggle('hidden', session.state !== 'failed');
    status.classList.toggle('error-text', session.state === 'failed');
  };
  paint();
  const off = onReplayState(paint);
  const s = openSheet({
    title: 'Save your live replay', cls: 'sheet-tall',
    onClose: () => {
      off();
      if (!chosen && session.state !== 'discarded') toast('Your replay is kept private. Change it anytime on your Legend File.', { ms: 5000 });
    },
    content: [
      h('div.replay-save-head', raw(icon('replay', 22)), h('div.grow', status, meta), retry),
      progress,
      h('label.field', { style: { marginTop: '14px' } }, h('span', 'Title'), title),
      h('div.field', h('span', 'Who can watch'), vis),
      h('div.field', h('span', 'Viewer clips'), clips, clipHint),
      h('p.tiny.muted', 'Saving continues in the background — you can leave this screen. If you close this without choosing, the replay is kept private.'),
      h('div.row.gap', discard, save),
    ],
  });
  save.addEventListener('click', async () => {
    save.disabled = discard.disabled = true;
    try {
      await session.choose({ title: title.value, visibility: vis.value, clipPolicy: clips.value });
      chosen = true;
      toast(session.state === 'done' ? 'Replay saved.' : 'Saving your replay — it will appear on your Legend File.', { type: 'success' });
      s.close();
    } catch (e) { toast(errMsg(e), { type: 'error' }); save.disabled = discard.disabled = false; }
  });
  discard.addEventListener('click', async () => {
    if (!(await confirmSheet({ title: 'Discard this replay?', message: 'The recording is deleted from this device and from LEGENDS. This can\'t be undone.', confirm: 'Discard', danger: true }))) return;
    save.disabled = discard.disabled = true;
    try { await session.choose({ discard: true }); chosen = true; toast('Replay discarded.'); s.close(); }
    catch (e) { toast(errMsg(e), { type: 'error' }); save.disabled = discard.disabled = false; }
  });
  return s;
}

/* ═══════════════ Saving indicator (any screen) ═══════════════ */

/** A small chip that shows replays being saved in the background; tap to open or retry. */
export function mountSavingIndicator() {
  const el = h('button.replay-saving.hidden', { 'data-replay-saving': '1', 'aria-live': 'polite' });
  document.body.appendChild(el);
  let shown = null;
  const paint = () => {
    const list = savingSessions().filter(s => !['recording', 'paused', 'discarded'].includes(s.state));
    const inRoom = currentPath().startsWith('/live/');
    shown = list.find(s => s.state === 'failed') || list.find(s => s.state !== 'done') || list[0] || null;
    el.classList.toggle('hidden', !shown || inRoom);
    if (!shown) return;
    const pct = Math.round((shown.state === 'done' ? 1 : shown.progress || 0) * 100);
    el.className = `replay-saving${inRoom ? ' hidden' : ''}${shown.state === 'failed' ? ' failed' : shown.state === 'done' ? ' done' : ''}`;
    mount(el, raw(icon(shown.state === 'failed' ? 'history' : shown.state === 'done' ? 'check' : 'replay', 16)),
      h('span', shown.state === 'failed' ? 'Replay not saved · Tap to retry' : shown.state === 'done' ? 'Replay saved' : `Saving replay · ${pct}%`),
      list.length > 1 ? h('span.badge', String(list.length)) : null);
  };
  el.addEventListener('click', () => {
    if (!shown) return;
    if (shown.state === 'failed') { retrySaving(shown); paint(); return; }
    navigate(`/replay/${shown.id}`);
  });
  onReplayState(paint);
  window.addEventListener('hashchange', paint);
  paint();
}

/* ═══════════════ Cards and credits ═══════════════ */

const statusPill = r => r.status === 'published' ? null
  : r.status === 'failed' ? h('span.pill.pill-danger', 'NOT SAVED')
  : r.status === 'pending' ? h('span.pill.pill-dark', 'WAITING FOR APPROVAL')
  : r.status === 'rejected' ? h('span.pill.pill-danger', 'NOT APPROVED')
  : h('span.pill.pill-dark', r.status === 'recording' ? 'RECORDING' : 'SAVING…');
const visPill = r => r.visibility === 'private' ? h('span.pill.pill-dark', raw(icon('lock', 11)), 'ONLY ME')
  : r.visibility === 'followers' ? h('span.pill.pill-dark', raw(icon('users', 11)), 'LEGENDS') : null;

/** A replay in a grid (Live Feed → Replays, Legend File → Replays). */
export function replayCard(r, { onClick } = {}) {
  const open = onClick || (() => navigate(`/replay/${r.id}`));
  return h('div.media-card', { role: 'link', tabindex: 0, 'data-replay': r.id, onclick: open, onkeydown: e => e.key === 'Enter' && open() },
    r.thumbnailUrl ? h('img.mc-bg', { src: safeUrl(r.thumbnailUrl), alt: '', loading: 'lazy' }) : h('div.mc-av', avatar({ displayName: r.creatorName, avatar: r.creatorAvatar }, 'xl')),
    h('div.mc-shade'),
    h('div.mc-top', h('div.row.gap-sm.wrap', h('span.pill.pill-replay', raw(icon('replay', 11)), 'REPLAY'), statusPill(r), visPill(r)),
      r.duration ? h('span.pill.pill-dark', fmtDur(r.duration)) : null),
    h('div.mc-bottom', h('div.mc-title.clamp2', r.title || r.caption || 'Live replay'),
      h('div.mc-host', avatar({ displayName: r.creatorName, avatar: r.creatorAvatar }, 'xs'), h('span.truncate', r.creatorName),
        h('span.muted', `· ${timeAgo(r.replay?.liveStartedAt || r.createdAt)}`), r.views ? h('span.muted', `· ${fmtNum(r.views)} views`) : null)));
}

/** A clip in a row or grid (Moments). */
export function clipCard(c, { onClick } = {}) {
  const open = onClick || (() => navigate(`/post/${c.id}`));
  return h('div.media-card.clip', { role: 'link', tabindex: 0, 'data-clip': c.id, onclick: open, onkeydown: e => e.key === 'Enter' && open() },
    c.thumbnailUrl ? h('img.mc-bg', { src: safeUrl(c.thumbnailUrl), alt: '', loading: 'lazy' }) : h('div.mc-av', avatar({ displayName: c.clip?.hostName, avatar: c.clip?.hostAvatar }, 'xl')),
    h('div.mc-shade'),
    h('div.mc-top', h('div.row.gap-sm.wrap', h('span.pill.pill-clip', raw(icon('scissors', 11)), c.clip?.highlight ? 'HIGHLIGHT' : 'CLIP'), statusPill(c), visPill(c)),
      c.duration ? h('span.pill.pill-dark', fmtDur(c.duration)) : null),
    h('div.mc-bottom', h('div.mc-title.clamp2', c.caption || c.title || momentLabel(c.moment)),
      h('div.mc-host', avatar({ displayName: c.clip?.hostName, avatar: c.clip?.hostAvatar }, 'xs'),
        h('span.truncate', `@${c.clip?.hostUsername || c.clip?.hostName || 'legend'}`),
        h('span.muted', `· ${fmtNum(c.flames + c.dailyFlames * 10)}`), raw(icon('flame', 11)))));
}

/** "Clipped from @host's live · Watch full replay" — credit and link back on every clip. */
export function clipCredit(post, { dark = true } = {}) {
  if (post.kind !== 'clip' || !post.clip) return null;
  const c = post.clip;
  return h(`div.clip-credit${dark ? '' : '.light'}`, { 'data-clip-credit': post.id },
    raw(icon('scissors', 13)),
    h('span', c.hostId === post.creatorId ? 'From ' : 'Clipped from ',
      h('b', { role: 'link', onclick: e => { e.stopPropagation(); navigate(`/legend/${c.hostId}`); } }, `@${c.hostUsername || c.hostName}`),
      c.hostId === post.creatorId ? '\'s live' : '\'s live'),
    c.replayId ? h('button.link-btn', { 'data-open-replay': c.replayId, onclick: e => { e.stopPropagation(); navigate(`/replay/${c.replayId}?t=${Math.floor(c.start)}`); } }, 'Watch full replay') : null);
}

/** Moment picker chips for the clip editor. */
export function momentChips(value, onChange) {
  const el = h('div.chips.wrap');
  const paint = () => mount(el, ...MOMENTS.map(([m, l, ic]) => h(`button.chip${m === value ? '.active' : ''}`, { type: 'button', 'data-moment': m, onclick: () => { value = m; paint(); onChange?.(m); } }, raw(icon(ic, 14)), l)));
  paint();
  Object.defineProperty(el, 'value', { get: () => value });
  return el;
}

/** Owner: edit a replay's title, who can watch and viewer clips. */
export function editReplaySheet(replay, onSaved) {
  const title = h('input.input', { maxlength: 120, value: replay.title || '' });
  const vis = segmented(VISIBILITY, replay.visibility, null, 'data-edit-vis');
  const clips = segmented(CLIP_POLICIES.map(([v, l]) => [v, l]), replay.replay?.clipPolicy || 'off', () => { hint.textContent = CLIP_POLICIES.find(p => p[0] === clips.value)?.[2] || ''; }, 'data-edit-clips');
  const hint = h('div.hint', CLIP_POLICIES.find(p => p[0] === clips.value)?.[2] || '');
  const saveBtn = h('button.btn.btn-primary.btn-block', { 'data-edit-save': '1' }, 'Save');
  const s = openSheet({ title: 'Replay settings', content: [
    h('label.field', h('span', 'Title'), title),
    h('div.field', h('span', 'Who can watch'), vis),
    h('div.field', h('span', 'Viewer clips'), clips, hint),
    h('p.tiny.muted', 'Clips already published stay up; you can remove them from Replays & clips.'),
    saveBtn] });
  saveBtn.addEventListener('click', async () => {
    saveBtn.disabled = true;
    try {
      const { updateReplay } = await import('../services/replays.js');
      await updateReplay(replay.id, { title: title.value, visibility: vis.value, clipPolicy: clips.value });
      replay.title = title.value.trim() || 'Live replay'; replay.caption = replay.title; replay.visibility = vis.value;
      if (replay.replay) replay.replay.clipPolicy = clips.value;
      toast('Replay updated.', { type: 'success' });
      s.close(); onSaved?.(replay);
    } catch (e) { toast(errMsg(e), { type: 'error' }); saveBtn.disabled = false; }
  });
}

/** Whether the signed-in user created this replay. */
export const ownsReplay = r => r && r.creatorId === store.get().user?.uid;

/**
 * Creator controls for lives (Settings, and Replays & clips): record lives by default, who new
 * replays are shown to (preselected when a live ends), and whether viewers may clip them.
 */
export function replaySettingsRows() {
  const st = replaySettings();
  const save = async (patch, msg) => {
    try { const { saveReplaySettings } = await import('../services/replays.js'); await saveReplaySettings(patch); toast(msg); }
    catch (e) { toast(errMsg(e), { type: 'error' }); }
  };
  const select = (opts, value, onchange, attr) => h('select.select', { style: { width: 'auto', maxWidth: '46vw' }, [attr]: '1', onclick: e => e.stopPropagation(), onchange: e => onchange(e.target.value) },
    opts.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
  const input = h('input', { type: 'checkbox', checked: st.record !== false, 'aria-label': 'Record my lives', 'data-set-record': '1',
    onchange: e => save({ record: e.target.checked }, e.target.checked ? 'Your lives will be recorded.' : 'Your lives won\'t be recorded.') });
  const row = (ic, title, sub, right) => h('div.set-row', raw(icon(ic, 20)), h('div.grow', h('div', title), sub ? h('div', sub) : null), right);
  return [
    row('record', 'Record my lives', 'Turned on when you go live (you can switch it off for one live). Recording happens on your phone and uploads as you stream.', h('label.switch', input, h('span'))),
    row('globe', 'New replays are shown to', 'What the end-of-live sheet suggests; you choose for every replay.',
      select(VISIBILITY.map(([v, l]) => [v, l]), st.visibility, v => save({ visibility: v }, 'Saved.'), 'data-set-visibility')),
    row('scissors', 'Viewer clips', 'Whether viewers can clip your new replays. Change it per replay anytime.',
      select(CLIP_POLICIES.map(([v, l]) => [v, l]), st.viewerClips, v => save({ viewerClips: v }, 'Saved.'), 'data-set-viewer-clips')),
  ];
}

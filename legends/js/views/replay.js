/**
 * REPLAY — watch a saved live replay: who was live, Flames, comments, gifts, sharing, the clips
 * cut from it, "Clip a moment", and the creator's controls (who can watch, viewer clips, delete).
 * Private and Legends-only replays play through short-lived signed links from the Worker.
 */
import { giftingOpen } from '../core/android-app.js';
import { h, raw, mount, safeUrl } from '../core/dom.js';
import { icon } from '../ui/icons.js';
import { navigate } from '../core/router.js';
import { store } from '../core/store.js';
import { getMedia, playableUrl, clipsOfReplay, clipPermission, clipRequests } from '../services/replays.js';
import { savingSessions, onReplayState, retrySaving } from '../services/replay-recorder.js';
import { deletePost, recordView } from '../services/posts.js';
import { avatar, followButton, empty, loader, pageHeader } from '../ui/components.js';
import { flameButton } from '../ui/flame.js';
import { openComments } from '../ui/comments-ui.js';
import { openGiftPanel } from '../ui/gifts-ui.js';
import { sharePost, reportSheet } from '../ui/post-actions.js';
import { actionSheet, confirmSheet } from '../ui/sheet.js';
import { toast, errMsg } from '../ui/toast.js';
import { fmtNum, timeAgo, toDate } from '../core/format.js';
import { fmtDur, clipCard, editReplaySheet, visibilityLabel, policyLabel } from '../ui/replay-ui.js';

export async function render(root, { params, query }) {
  const id = params.id;
  const me = store.get().user.uid;
  root.append(loader());
  let r = null;
  try { r = await getMedia(id); } catch (e) { console.warn('[replay] load', e.code || e.message); }
  if (r && r.kind !== 'replay') { navigate(`/post/${id}`, { replace: true }); return; }
  mount(root);
  if (!r) {
    root.append(h('div.page', pageHeader('Replay', { back: true }),
      empty({ icon: 'replay', title: 'Replay unavailable', text: 'It was deleted, or its creator only shares it with some people.', action: h('button.btn', { onclick: () => navigate('/live-feed?tab=replays') }, 'Browse replays') })));
    return;
  }
  const mine = r.creatorId === me;
  const cleanups = [];

  /* ── Player ── */
  const portrait = !r.width || r.height >= r.width;
  const video = h('video', { controls: true, playsInline: true, preload: 'metadata', poster: safeUrl(r.thumbnailUrl) || undefined, 'data-replay-video': r.id });
  video.setAttribute('playsinline', '');
  const playerNote = h('div');
  const player = h(`div.replay-player${portrait ? '.portrait' : ''}`, video, playerNote);
  let viewed = false, renewedAt = 0;
  video.addEventListener('timeupdate', () => { if (!viewed && video.currentTime > 3) { viewed = true; recordView(r.id); } });
  video.addEventListener('error', async () => {
    if (!video.getAttribute('src')) return;
    // A signed link that expired while the page was open: ask for a new one (the rules are checked
    // again, so a replay made private meanwhile stops here). At most once a minute, so no loops.
    if (!(r.status === 'published' && r.visibility === 'public') && Date.now() - renewedAt > 60000) {
      renewedAt = Date.now();
      try {
        const t = video.currentTime, playing = !video.paused;
        video.src = await playableUrl(r, { fresh: true });
        video.currentTime = t;
        if (playing) video.play().catch(() => {});
        return;
      } catch {}
    }
    mount(playerNote, h('div.notice.error', { style: { margin: '10px' } }, 'This replay can\'t be played right now.'));
  });
  async function load() {
    if (r.status !== 'published') return;
    try {
      video.src = await playableUrl(r);
      const t = Number(query.get('t'));
      if (t > 0) video.addEventListener('loadedmetadata', () => { video.currentTime = Math.min(t, (video.duration || t) - 0.5); }, { once: true });
    } catch (e) { mount(playerNote, h('div.notice.error', { style: { margin: '10px' } }, errMsg(e))); }
  }

  /* ── Owner: a replay that isn't published yet ── */
  const statusBox = h('div');
  function paintStatus() {
    if (r.status === 'published') return mount(statusBox);
    const s = savingSessions().find(x => x.id === r.id);
    if (s && s.state === 'done') { reload(); return; }
    const text = r.status === 'recording' ? 'This replay is being recorded right now.'
      : r.status === 'failed' ? 'This replay couldn\'t be saved.'
      : s ? (s.state === 'failed' ? `Saving stopped: ${errMsg(s.error)}` : `Saving… ${Math.round((s.progress || 0) * 100)}%`)
      : 'Still being saved by the phone or tablet that recorded it. Open LEGENDS there to finish saving.';
    mount(statusBox, h(`div.notice${r.status === 'failed' || s?.state === 'failed' ? '.error' : '.info'}`, { style: { margin: '12px 0' }, 'data-replay-state': r.status },
      raw(icon('replay', 18)), h('div.grow', text),
      s?.state === 'failed' ? h('button.btn.btn-xs', { onclick: () => retrySaving(s) }, 'Try again') : null));
  }
  async function reload() {
    const next = await getMedia(id).catch(() => null);
    if (!next) return;
    const was = r.status;
    r = next;
    paintStatus(); paintInfo();
    if (was !== 'published' && r.status === 'published') load();
  }
  if (mine && r.status !== 'published') cleanups.push(onReplayState(paintStatus));

  /* ── Info, actions ── */
  const info = h('div.replay-info');
  const commentCount = h('span', fmtNum(r.comments));
  function paintInfo() {
    const perm = clipPermission(r);
    const started = r.replay?.liveStartedAt ? toDate(r.replay.liveStartedAt) : null;
    const cohosts = (r.replay?.cohosts || []).filter(c => c.uid !== r.creatorId);
    mount(info,
      h('h1.replay-title', r.title || 'Live replay'),
      h('div.replay-meta',
        h('span.pill.pill-replay', raw(icon('replay', 11)), 'REPLAY'),
        r.visibility !== 'public' ? h('span.pill.pill-dark', raw(icon(r.visibility === 'private' ? 'lock' : 'users', 11)), visibilityLabel(r.visibility)) : null,
        started ? h('span', `Live ${started.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`) : h('span', timeAgo(r.createdAt)),
        r.duration ? h('span', fmtDur(r.duration)) : null,
        r.views ? h('span', `${fmtNum(r.views)} views`) : null,
        r.topic ? h('span', r.topic) : null),
      h('div.replay-creator',
        h('div.row.gap.grow', { style: { cursor: 'pointer', minWidth: 0 }, onclick: () => navigate(`/legend/${r.creatorId}`) },
          avatar({ displayName: r.creatorName, avatar: r.creatorAvatar }, 'md', { ring: true }),
          h('div', { style: { minWidth: 0 } }, h('div.name.truncate', r.creatorName), r.creatorUsername ? h('div.small.muted', `@${r.creatorUsername}`) : null)),
        !mine ? followButton(r.creatorId, { size: 'sm' }) : null),
      cohosts.length ? h('div.replay-cohosts', h('span.small.muted', 'On stage'),
        ...cohosts.slice(0, 8).map(c => h('button.chip', { onclick: () => navigate(`/legend/${c.uid}`) }, avatar({ displayName: c.name, avatar: c.avatar }, 'xs'), c.name))) : null,
      statusBox,
      r.status === 'published' ? h('div.replay-actions',
        flameButton(r),
        h('button.rail-btn', { 'aria-label': 'Comments', 'data-comments': r.id, onclick: () => openComments(r, n => { commentCount.textContent = fmtNum(n); }) },
          h('span.rail-ico', raw(icon('comment', 24))), commentCount),
        !mine && giftingOpen() ? h('button.rail-btn', { 'aria-label': 'Send gift', 'data-gift-post': r.id, onclick: () => openGiftPanel({ uid: r.creatorId, name: r.creatorName }, { type: 'post', id: r.id }) },
          h('span.rail-ico', raw(icon('gift', 24))), r.giftCoins ? fmtNum(r.giftCoins) : 'Gift') : null,
        h('button.rail-btn', { 'aria-label': 'Share', onclick: () => sharePost(r) }, h('span.rail-ico', raw(icon('share', 22))), r.shares ? fmtNum(r.shares) : 'Share'),
        h(`button.rail-btn${perm.can ? '' : '.muted-btn'}`, { 'aria-label': 'Clip a moment', 'data-clip-btn': r.id, onclick: () => {
          if (!perm.can) return toast(perm.reason);
          navigate(`/clip/${r.id}?t=${Math.floor(video.currentTime || 0)}`);
        } }, h('span.rail-ico', raw(icon('scissors', 22))), 'Clip'),
        h('button.rail-btn', { 'aria-label': 'More options', 'data-replay-more': r.id, onclick: more }, h('span.rail-ico', raw(icon('more', 22))), 'More')) : null,
      r.status === 'published' ? h('div.small.muted', { style: { marginTop: '8px' } }, raw(icon('scissors', 12)), ' Viewer clips: ', h('b', policyLabel(r.replay?.clipPolicy)),
        !mine && perm.status === 'pending' ? ' — your clip is sent to the creator for approval.' : '') : null);
    paintStatus();
  }

  function more() {
    actionSheet('Replay', [
      { label: 'Copy link', icon: 'link', onClick: async () => { await navigator.clipboard?.writeText(`${location.origin}${location.pathname}#/replay/${r.id}`).catch(() => {}); toast('Link copied.'); } },
      !mine && { label: `View ${r.creatorName}'s Legend File`, icon: 'legend', onClick: () => navigate(`/legend/${r.creatorId}`) },
      mine && { label: 'Replay settings', icon: 'settings', onClick: () => editReplaySheet(r, () => paintInfo()) },
      mine && { label: 'Replays & clips', icon: 'film', onClick: () => navigate('/replays') },
      mine && { label: 'Delete replay', icon: 'trash', danger: true, onClick: remove },
      !mine && { label: 'Report replay', icon: 'flag', danger: true, onClick: () => reportSheet({ type: 'replay', targetId: r.id, targetUid: r.creatorId, title: 'Report replay' }) },
    ]);
  }
  async function remove() {
    if (!(await confirmSheet({ title: 'Delete this replay?', message: 'The recording, its Flames and comments are removed for good. Clips already made from it stay up unless you remove them.', confirm: 'Delete', danger: true }))) return;
    try { await deletePost(r); toast('Replay deleted.'); navigate(`/legend/${me}?tab=replays`, { replace: true }); }
    catch (e) { toast(errMsg(e), { type: 'error' }); }
  }

  /* ── Clips from this live ── */
  const clipsBox = h('div');
  async function loadClips() {
    if (r.status !== 'published') return;
    try {
      const [{ items }, req] = await Promise.all([clipsOfReplay(r.id), mine ? clipRequests({ max: 30 }).catch(() => ({ items: [] })) : { items: [] }]);
      const waiting = req.items.filter(c => c.clip?.replayId === r.id).length;
      mount(clipsBox,
        h('div.section-head', h('div.label', `Clips from this live${items.length ? ` · ${items.length}` : ''}`),
          waiting ? h('button.btn.btn-xs.btn-primary', { onclick: () => navigate('/replays?tab=requests') }, `${waiting} waiting for approval`) : null),
        items.length ? h('div.media-row', items.map(c => clipCard(c))) : h('p.small.muted', mine ? 'No clips yet. Clip the best moments of your live.' : 'No clips yet — be the first to clip a moment.'));
    } catch (e) { mount(clipsBox, h('p.small.muted', `Clips couldn't load: ${errMsg(e)}`)); }
  }

  root.append(h('div.page.replay-page', pageHeader('Live replay', { back: true }), player, info, clipsBox));
  paintInfo(); load(); loadClips();
  return () => { cleanups.forEach(f => f()); video.pause(); video.removeAttribute('src'); video.load(); };
}

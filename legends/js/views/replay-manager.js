/**
 * REPLAYS & CLIPS — the creator's controls for live replays:
 *   Replays          every replay of mine (saving, saved, private…): who can watch, viewer
 *                    clips, delete; replays being saved on this device, with retry
 *   Clip requests    viewers' clips of my lives waiting for my approval: watch, approve, reject
 *   Clips of my lives every clip cut from my lives: remove any of them
 *   My clips         clips I made (of my lives or others'): status, delete
 * plus the defaults (record lives, who new replays are shown to, viewer clips).
 */
import { h, raw, mount, safeUrl } from '../core/dom.js';
import { icon } from '../ui/icons.js';
import { navigate } from '../core/router.js';
import { store } from '../core/store.js';
import { userReplays, clipRequests, clipsOfMyLives, myClips, reviewClip, playableUrl, momentLabel } from '../services/replays.js';
import { savingSessions, onReplayState, retrySaving } from '../services/replay-recorder.js';
import { deletePost } from '../services/posts.js';
import { pageHeader, empty, loader, infiniteScroll } from '../ui/components.js';
import { openSheet, confirmSheet } from '../ui/sheet.js';
import { toast, errMsg } from '../ui/toast.js';
import { fmtNum, timeAgo } from '../core/format.js';
import { fmtDur, editReplaySheet, replaySettingsRows, visibilityLabel, policyLabel } from '../ui/replay-ui.js';

const TABS = [['replays', 'Replays'], ['requests', 'Clip requests'], ['clips', 'Clips of my lives'], ['mine', 'My clips']];

export function render(root, { query }) {
  const me = store.get().user.uid;
  let tab = TABS.some(t => t[0] === query.get('tab')) ? query.get('tab') : 'replays';
  const tabsEl = h('div.chips', { role: 'tablist', style: { margin: '4px 0 12px' } });
  const content = h('div');
  const savingBox = h('div');
  root.append(h('div.page', pageHeader('Replays & clips', { back: true }), tabsEl, savingBox, content));
  let stopScroll = null, gen = 0;

  function paintTabs() {
    mount(tabsEl, ...TABS.map(([t, l]) => h(`button.chip${t === tab ? '.active' : ''}`, { role: 'tab', 'data-rm-tab': t, onclick: () => {
      tab = t; history.replaceState(null, '', `#/replays?tab=${t}`); paintTabs(); load();
    } }, l)));
  }

  /* ── Replays being saved on this device ── */
  function paintSaving() {
    const list = savingSessions().filter(s => !['recording', 'paused', 'discarded'].includes(s.state));
    if (tab !== 'replays' || !list.length) return mount(savingBox);
    mount(savingBox, h('div.card', { style: { marginBottom: '12px' } }, h('div.label', 'Saving on this device'),
      ...list.map(s => h('div.list-item', { 'data-saving': s.id },
        h('div.n-ico', raw(icon('replay', 20))),
        h('div.meta', h('div.name.truncate', s.rec.title || 'Live replay'),
          h('div.sub', s.state === 'failed' ? `Not saved: ${errMsg(s.error)}` : s.state === 'done' ? 'Saved' : `Uploading · ${Math.round((s.progress || 0) * 100)}%`)),
        s.state === 'failed' ? h('button.btn.btn-xs', { onclick: () => retrySaving(s) }, 'Try again')
          : s.state === 'done' ? h('button.btn.btn-xs', { onclick: () => navigate(`/replay/${s.id}`) }, 'Open') : h('span.spinner.sm')))));
  }
  const offSaving = onReplayState(() => { paintSaving(); });

  /* ── Lists ── */
  function list(loadPage, row, { emptyState, head } = {}) {
    stopScroll?.(); stopScroll = null;
    const myGen = ++gen;
    const box = h('div.list'), sentinel = h('div', { style: { height: '1px' } }), status = h('div', loader());
    mount(content, ...(head || []), box, status, sentinel);
    let cursor = null, done = false, busy = false, shown = 0;
    const more = async () => {
      if (busy || done || myGen !== gen) return;
      busy = true;
      try {
        const r = await loadPage({ cursor });
        if (myGen !== gen) return;
        cursor = r.cursor; done = r.done;
        r.items.forEach(x => box.appendChild(row(x)));
        shown += r.items.length;
        mount(status);
        if (!shown && done) mount(status, emptyState);
      } catch (e) { mount(status, empty({ icon: 'shield', title: 'Couldn\'t load this list', text: errMsg(e) })); done = true; }
      busy = false;
    };
    more().then(() => { if (myGen === gen && !done) stopScroll = infiniteScroll(sentinel, more); });
  }

  const thumb = p => h('div.rm-thumb', { onclick: () => navigate(p.kind === 'replay' ? `/replay/${p.id}` : `/post/${p.id}`) },
    p.thumbnailUrl ? h('img', { src: safeUrl(p.thumbnailUrl), alt: '', loading: 'lazy' }) : raw(icon(p.kind === 'replay' ? 'replay' : 'scissors', 22)),
    p.duration ? h('span', fmtDur(p.duration)) : null);
  const statusText = p => ({ recording: 'Recording', processing: 'Saving…', failed: 'Not saved', pending: 'Waiting for approval', rejected: 'Not approved', published: '' })[p.status] ?? '';

  function replayRow(p) {
    const el = h('div.list-item.rm-item', { 'data-rm-replay': p.id }, thumb(p),
      h('div.meta', h('div.name.truncate', p.title || 'Live replay'),
        h('div.sub', [statusText(p), p.status === 'published' ? visibilityLabel(p.visibility) : '', p.status === 'published' ? `Clips: ${policyLabel(p.replay?.clipPolicy)}` : '', timeAgo(p.createdAt)].filter(Boolean).join(' · ')),
        p.status === 'published' ? h('div.sub', `${fmtNum(p.views)} views · ${fmtNum(p.flames)} flames · ${fmtNum(p.comments)} comments`) : null),
      h('div.row.gap-sm',
        p.status === 'published' ? h('button.btn.btn-xs', { 'data-rm-edit': p.id, onclick: () => editReplaySheet(p, () => el.replaceWith(replayRow(p))) }, 'Settings') : null,
        h('button.btn.btn-xs.btn-danger', { 'data-rm-delete': p.id, onclick: async () => {
          const saving = savingSessions().find(s => s.id === p.id && !['done', 'discarded', 'failed'].includes(s.state));
          if (saving) return toast('This replay is still being saved on this device. Delete it once it\'s saved, or discard it from the save sheet.');
          if (!(await confirmSheet({ title: 'Delete this replay?', message: 'The recording, its Flames and comments are removed for good.', confirm: 'Delete', danger: true }))) return;
          try { await deletePost(p); el.remove(); toast('Replay deleted.'); } catch (e) { toast(errMsg(e), { type: 'error' }); }
        } }, 'Delete')));
    return el;
  }

  function watchClip(c) {
    const v = h('video', { controls: true, playsInline: true, autoplay: true, loop: true, style: { width: '100%', maxHeight: '60vh', background: '#000', borderRadius: '12px' } });
    const s = openSheet({ title: c.caption ? c.caption.slice(0, 60) : 'Clip', content: [v,
      h('p.small.muted', `${momentLabel(c.moment)} · ${fmtDur(c.duration)} · from ${fmtDur(c.clip?.start || 0)} in your replay`)],
      onClose: () => { v.pause(); v.removeAttribute('src'); v.load(); } });
    playableUrl(c).then(u => { v.src = u; }).catch(e => { toast(errMsg(e), { type: 'error' }); s.close(); });
  }

  function clipRow(c, { host = false } = {}) {
    const by = c.creatorId === me ? 'You' : c.creatorName;
    const el = h('div.list-item.rm-item', { 'data-rm-clip': c.id }, thumb(c),
      h('div.meta', h('div.name.truncate', c.caption || momentLabel(c.moment)),
        h('div.sub', [host ? `by ${by}` : `from @${c.clip?.hostUsername || c.clip?.hostName}'s live`, statusText(c), momentLabel(c.moment), timeAgo(c.createdAt)].filter(Boolean).join(' · '))),
      h('div.row.gap-sm.wrap.end',
        h('button.btn.btn-xs', { onclick: () => watchClip(c) }, 'Watch'),
        host && c.status !== 'published' ? h('button.btn.btn-xs.btn-primary', { 'data-approve': c.id, onclick: async e => {
          e.target.disabled = true;
          try { await reviewClip(c, true); c.status = 'published'; el.replaceWith(clipRow(c, { host })); toast('Clip approved — it\'s live in Moments.', { type: 'success' }); }
          catch (x) { toast(errMsg(x), { type: 'error' }); e.target.disabled = false; }
        } }, 'Approve') : null,
        host && c.status === 'pending' ? h('button.btn.btn-xs', { 'data-reject': c.id, onclick: async e => {
          e.target.disabled = true;
          try { await reviewClip(c, false); c.status = 'rejected'; el.replaceWith(clipRow(c, { host })); toast('Clip not approved.'); }
          catch (x) { toast(errMsg(x), { type: 'error' }); e.target.disabled = false; }
        } }, 'Reject') : null,
        h('button.btn.btn-xs.btn-danger', { 'data-rm-delete': c.id, onclick: async () => {
          const theirs = c.creatorId !== me;
          if (!(await confirmSheet({ title: theirs ? 'Remove this clip?' : 'Delete this clip?', message: theirs ? `${c.creatorName}'s clip of your live is deleted for good.` : 'The clip, its Flames and comments are removed for good.', confirm: theirs ? 'Remove' : 'Delete', danger: true }))) return;
          try { await deletePost(c); el.remove(); toast(theirs ? 'Clip removed.' : 'Clip deleted.'); } catch (e) { toast(errMsg(e), { type: 'error' }); }
        } }, c.creatorId === me ? 'Delete' : 'Remove')));
    return el;
  }

  function load() {
    paintSaving();
    if (tab === 'replays') {
      list(({ cursor }) => userReplays(me, { cursor }), replayRow, {
        head: [h('div.set-group.card', { style: { marginBottom: '12px' } }, ...replaySettingsRows())],
        emptyState: empty({ icon: 'replay', title: 'No replays yet', text: 'Go live with "Record a replay" on, and your live is saved here when it ends.', action: h('button.btn.btn-live', { onclick: () => navigate('/go-live') }, 'Go Live') }),
      });
    } else if (tab === 'requests') {
      list(({ cursor }) => clipRequests({ cursor }), c => clipRow(c, { host: true }), {
        head: [h('p.small.muted', 'Viewers\' clips of replays where you chose "With my approval". Approved clips appear in Moments and credit you.')],
        emptyState: empty({ icon: 'scissors', title: 'No clips waiting', text: 'When viewers clip your replays, their clips wait here for you.' }),
      });
    } else if (tab === 'clips') {
      list(({ cursor }) => clipsOfMyLives({ cursor }), c => clipRow(c, { host: true }), {
        emptyState: empty({ icon: 'scissors', title: 'No clips of your lives yet', text: 'Clips you and your viewers cut from your replays appear here.' }),
      });
    } else {
      list(({ cursor }) => myClips({ cursor }), c => clipRow(c), {
        emptyState: empty({ icon: 'scissors', title: 'You haven\'t clipped anything yet', text: 'Open a replay and tap Clip to cut a moment.', action: h('button.btn', { onclick: () => navigate('/live-feed?tab=replays') }, 'Browse replays') }),
      });
    }
  }

  paintTabs(); load();
  return () => { stopScroll?.(); offSaving(); gen++; };
}

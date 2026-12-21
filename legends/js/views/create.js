/** CREATE — post videos, photos, text, or start a live stream. */
import { h, raw, mount } from '../core/dom.js';
import { icon } from '../ui/icons.js';
import { navigate, currentPath } from '../core/router.js';
import { pageHeader, toggle } from '../ui/components.js';
import { toast, errMsg } from '../ui/toast.js';
import { checkFile, uploadImage, uploadVideo, probeVideo } from '../services/uploads.js';
import { createPost } from '../services/posts.js';
import { notify } from '../services/notifications.js';
import { getUserByUsername } from '../services/users.js';
import { TOPICS, APP } from '../core/config.js';
import { fmtBytes } from '../core/format.js';
import { store } from '../core/store.js';

export function render(root, { params, query }) {
  const kind = params.kind;
  if (!kind) return renderHub(root);
  if (!['video', 'photo', 'text'].includes(kind)) return navigate('/create', { replace: true });
  return renderComposer(root, kind, { fromStudio: kind === 'video' && query?.get('studio') === '1' });
}

/** A recording handed over by the Virtual Studio (legends/studio/js/handoff.js), loaded only when asked for. */
async function takeStudioRecording() {
  try { return await (await import('../../studio/js/handoff.js')).takeRecording(); } catch (e) { console.warn('[create] studio hand-off', e); return null; }
}

function renderHub(root) {
  const tile = (cls, ic, title, text, path) => h(`button.create-tile${cls}`, { 'data-create': path, onclick: () => navigate(path) },
    h('span.ct-ico', raw(icon(ic, 26))), h('div', h('h3', title), h('p', text)));
  root.append(h('div.page',
    h('div.section-head', h('h1.display', { style: { fontSize: '20px' } }, 'Create'), h('span.muted.small', 'Share your world')),
    h('div.create-hero',
      tile('.live', 'live', 'Go Live', 'Broadcast now. Invite up to five co-hosts or start a battle.', '/go-live'),
      tile('', 'video', 'Video', 'Upload a vertical video up to 2 GB.', '/create/video'),
      tile('', 'image', 'Photos', 'Share up to 10 photos in one post.', '/create/photo'),
      tile('', 'edit', 'Shadow Note', 'A text post, styled for the feed.', '/create/text'))));
}

function renderComposer(root, kind, { fromStudio = false } = {}) {
  let files = [], probe = null, knownMs = 0, visibility = store.get().profile?.isPrivate ? 'followers' : 'public', allowComments = true, topic = '', abort = null;
  const previewBox = h('div');
  const caption = h('textarea.textarea', { id: 'postCaption', maxlength: 2200, placeholder: kind === 'text' ? 'What\'s on your mind, Legend?' : 'Write a caption… use #tags and @mentions', rows: kind === 'text' ? 7 : 4 });
  const count = h('span.hint', '0 / 2200');
  caption.addEventListener('input', () => { count.textContent = `${caption.value.length} / 2200`; });
  const err = h('div.error-text', { role: 'alert' });
  const progress = h('i'); const progLabel = h('span.small.muted');
  const progBox = h('div.col.gap-sm.hidden', h('div.progress', progress), h('div.row.between', progLabel, h('button.link-btn.small', { onclick: () => abort?.abort() }, 'Cancel')));
  const postBtn = h('button.btn.btn-primary.btn-block', { 'data-publish': '1' }, raw(icon('send', 18)), 'Post');

  const input = h('input', { type: 'file', accept: kind === 'video' ? 'video/*' : 'image/*', multiple: kind === 'photo', hidden: true, id: 'mediaInput',
    onchange: e => addFiles([...e.target.files]) });
  const drop = h('div.dropzone', { tabindex: 0, role: 'button', onclick: () => input.click(), onkeydown: e => e.key === 'Enter' && input.click() },
    raw(icon(kind === 'video' ? 'video' : 'image', 36)),
    h('b', kind === 'video' ? 'Select a video' : 'Select photos'),
    h('span.small', kind === 'video' ? 'MP4, MOV or WebM · up to 2 GB · vertical looks best' : 'JPG, PNG, WebP or GIF · up to 10 photos'));
  ['dragover', 'dragenter'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, () => drop.classList.remove('drag')));
  drop.addEventListener('drop', e => { e.preventDefault(); addFiles([...e.dataTransfer.files]); });

  // A recording's length may be missing from its file; the studio tells us how long it is.
  const probeFile = async f => {
    const p = await probeVideo(f);
    if (knownMs && !(Number.isFinite(p.duration) && p.duration > 0)) p.duration = Math.round(knownMs / 1000);
    return p;
  };
  async function addFiles(list, { durationMs = 0 } = {}) {
    err.textContent = '';
    if (kind === 'video') {
      const f = list[0]; const bad = checkFile(f, 'video'); if (bad) return (err.textContent = bad);
      files = [f]; probe = null; knownMs = durationMs;
      const url = URL.createObjectURL(f);
      mount(previewBox, h('video.preview-media', { src: url, controls: true, playsInline: true, muted: true }),
        h('div.row.between.small.muted', { style: { marginTop: '6px' } }, h('span', `${f.name} · ${fmtBytes(f.size)}`), h('button.link-btn', { onclick: () => { files = []; mount(previewBox); drop.classList.remove('hidden'); studioLink?.classList.remove('hidden'); } }, 'Remove')));
      drop.classList.add('hidden'); studioLink?.classList.add('hidden');
      probe = await probeFile(f);
    } else {
      for (const f of list) {
        const bad = checkFile(f, 'image'); if (bad) { err.textContent = bad; continue; }
        if (files.length >= 10) { err.textContent = 'Up to 10 photos per post.'; break; }
        files.push(f);
      }
      paintThumbs();
    }
  }
  function paintThumbs() {
    const thumbs = files.map((f, i) => h('div.th',
      h('img', { src: URL.createObjectURL(f), alt: '' }),
      h('button', { 'aria-label': 'Remove photo', onclick: () => { files.splice(i, 1); paintThumbs(); } }, raw(icon('close', 14)))));
    const addMore = files.length < 10
      ? h('button.th.dropzone', { style: { padding: 0, justifyContent: 'center' }, onclick: () => input.click(), 'aria-label': 'Add more photos' }, raw(icon('plus', 24)))
      : null;
    mount(previewBox, files.length ? h('div.thumbs', thumbs, addMore) : '');
    drop.classList.toggle('hidden', files.length > 0);
  }

  const visSeg = h('div.seg');
  const paintVis = () => mount(visSeg, ...[['public', 'globe', 'Everyone'], ['followers', 'users', 'Legends only']].map(([v, ic, l]) =>
    h(`button${visibility === v ? '.active' : ''}`, { type: 'button', onclick: () => { visibility = v; paintVis(); } }, raw(icon(ic, 16)), l)));
  paintVis();
  const topicSel = h('select.select', { onchange: e => { topic = e.target.value; } }, h('option', { value: '' }, 'No topic'), TOPICS.map(t => h('option', { value: t }, t)));

  postBtn.addEventListener('click', async () => {
    err.textContent = '';
    if (kind !== 'text' && !files.length) return (err.textContent = kind === 'video' ? 'Select a video first.' : 'Select at least one photo.');
    if (kind === 'text' && caption.value.trim().length < 2) return (err.textContent = 'Write something to share.');
    postBtn.disabled = true; abort = new AbortController();
    progBox.classList.toggle('hidden', kind === 'text');
    try {
      const media = {};
      if (kind === 'video') {
        if (!probe) probe = await probeFile(files[0]);
        progLabel.textContent = 'Uploading video…';
        const v = await uploadVideo(files[0], { signal: abort.signal, onProgress: p => { progress.style.width = `${Math.round(p * 92)}%`; progLabel.textContent = `Uploading video… ${Math.round(p * 100)}%`; } });
        Object.assign(media, { videoUrl: v.url, r2Key: v.r2Key || null, storagePath: v.path || null, duration: probe.duration, width: probe.width, height: probe.height });
        if (probe.thumb) { progLabel.textContent = 'Creating cover…'; media.thumbnailUrl = (await uploadImage('thumbnails', new File([probe.thumb], 'cover.jpg', { type: 'image/jpeg' }), { maxDim: 720 })).url; }
      } else if (kind === 'photo') {
        media.photoUrls = [];
        for (let i = 0; i < files.length; i++) {
          progLabel.textContent = `Uploading photo ${i + 1} of ${files.length}…`;
          const r = await uploadImage('posts', files[i], { signal: abort.signal, onProgress: p => { progress.style.width = `${Math.round(((i + p) / files.length) * 95)}%`; } });
          media.photoUrls.push(r.url);
        }
      }
      progLabel.textContent = 'Publishing…'; progress.style.width = '98%';
      const { id, mentions } = await createPost({ mediaType: kind, caption: caption.value, visibility, topic, allowComments, media });
      for (const m of mentions) { const u = await getUserByUsername(m).catch(() => null); if (u) notify(u.uid, 'mention', { postId: id, text: caption.value.slice(0, 120) }); }
      progress.style.width = '100%';
      // Only jump to the new post if the creator is still on this composer.
      if (currentPath() === `/create/${kind}`) { toast('Posted to LEGENDS.', { type: 'success' }); navigate(`/post/${id}`, { replace: true }); }
      else toast('Your post is live.', { type: 'success', action: { label: 'View', onClick: () => navigate(`/post/${id}`) } });
    } catch (e) {
      console.error('[create]', e);
      err.textContent = e.cancelled ? 'Upload cancelled.' : errMsg(e);
      postBtn.disabled = false; progBox.classList.add('hidden'); progress.style.width = '0';
    }
  });

  // Video only: record with green screen / virtual backgrounds in the Virtual Studio, then come back here.
  const studioLink = kind === 'video'
    ? h('a.btn.btn-ghost.btn-block', { href: 'legends/studio/?mode=record&return=post', 'data-open-studio': 'post', style: { marginTop: '10px' } },
        raw(icon('video', 18)), 'Record with Virtual Studio')
    : null;
  if (fromStudio) {
    takeStudioRecording().then(rec => {
      if (!root.isConnected || files.length) return;
      if (rec) { addFiles([rec.file], { durationMs: rec.durationMs }); caption.focus(); }
      else err.textContent = 'That studio recording is no longer here. Record it again, or select a video.';
    });
  }

  const titles = { video: 'New video', photo: 'New photo post', text: 'New Shadow Note' };
  root.append(h('div.page',
    pageHeader(titles[kind], { back: true }),
    kind !== 'text' ? h('div', input, drop, studioLink, previewBox) : null,
    h('div', { style: { height: '16px' } }),
    h('label.field', h('span', kind === 'text' ? 'Your note' : 'Caption'), caption, count),
    h('div.field', h('span', 'Topic'), topicSel),
    h('div.field', h('span', 'Who can see this'), visSeg),
    h('div.row.between.field', h('span', 'Allow comments'), toggle(true, v => { allowComments = v; }, 'Allow comments')),
    progBox, err, postBtn));
  return () => abort?.abort();
}

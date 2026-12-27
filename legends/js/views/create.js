/** CREATE — post videos, photos, text, or start a live stream. */
import { h, raw, mount } from '../core/dom.js';
import { icon } from '../ui/icons.js';
import { navigate, currentPath } from '../core/router.js';
import { pageHeader, toggle } from '../ui/components.js';
import { toast, errMsg } from '../ui/toast.js';
import { checkFile, uploadImage, uploadPhotos, uploadVideo, probeVideo } from '../services/uploads.js';
import { createPost } from '../services/posts.js';
import { notifyMentions } from '../services/notifications.js';
import { TOPICS, APP } from '../core/config.js';
import { fmtBytes } from '../core/format.js';
import { store } from '../core/store.js';
import { canRecordVideo } from '../media/recording.js';
import { openVideoRecorder } from '../ui/video-recorder.js';

export function render(root, { params }) {
  const kind = params.kind;
  if (!kind) return renderHub(root);
  if (!['video', 'photo', 'text'].includes(kind)) return navigate('/create', { replace: true });
  return renderComposer(root, kind);
}

function renderHub(root) {
  const tile = (cls, ic, title, text, path) => h(`button.create-tile${cls}`, { 'data-create': path, onclick: () => navigate(path) },
    h('span.ct-ico', raw(icon(ic, 26))), h('div', h('h3', title), h('p', text)));
  root.append(h('div.page',
    h('div.section-head', h('h1.display', { style: { fontSize: '20px' } }, 'Create'), h('span.muted.small', 'Share your world')),
    h('div.create-hero',
      tile('.live', 'live', 'Go Live', 'Broadcast now. Invite up to five co-hosts or start a battle.', '/go-live'),
      tile('', 'video', 'Video', 'For Home. Record one here, or upload one up to 2 GB.', '/create/video'),
      tile('', 'image', 'Photos', 'Up to 10 photos in one post, for the Global Feed.', '/create/photo'),
      tile('', 'edit', 'Shadow Note', 'Your words, for the Global Feed.', '/create/text'))));
}

function renderComposer(root, kind) {
  let files = [], probe = null, visibility = store.get().profile?.isPrivate ? 'followers' : 'public', allowComments = true, topic = '', abort = null, closeRecorder = null;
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
    h('b', kind === 'video' ? 'Upload a video' : 'Select photos'),
    h('span.small', kind === 'video' ? 'MP4, MOV or WebM · up to 2 GB · vertical looks best' : 'JPG, PNG, WebP or GIF · up to 10 photos'));
  const recordBtn = kind === 'video' && canRecordVideo() ? h('button.dropzone.record-choice', { type: 'button', 'data-record-video': '1', onclick: () => {
    closeRecorder = openVideoRecorder({ onUse: f => addFiles([f]), onUpload: () => input.click() });
  } }, raw(icon('record', 36)), h('b', 'Record a video'), h('span.small', 'Open the camera and share a message · up to 60 seconds')) : null;
  const pick = h('div.pick-media', recordBtn, drop);
  ['dragover', 'dragenter'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, () => drop.classList.remove('drag')));
  drop.addEventListener('drop', e => { e.preventDefault(); addFiles([...e.dataTransfer.files]); });

  async function addFiles(list) {
    err.textContent = '';
    if (kind === 'video') {
      const f = list[0]; const bad = checkFile(f, 'video'); if (bad) return (err.textContent = bad);
      files = [f]; probe = null;
      const url = URL.createObjectURL(f);
      mount(previewBox, h('video.preview-media', { src: url, controls: true, playsInline: true, muted: true }),
        h('div.row.between.small.muted', { style: { marginTop: '6px' } }, h('span', `${f.recordedSec ? 'Your recording' : f.name} · ${fmtBytes(f.size)}`), h('button.link-btn', { onclick: () => { files = []; mount(previewBox); pick.classList.remove('hidden'); } }, 'Remove')));
      pick.classList.add('hidden');
      probe = await probeVideo(f);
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
    if (kind !== 'text' && !files.length) return (err.textContent = kind === 'video' ? 'Add a video first.' : 'Select at least one photo.');
    if (kind === 'text' && caption.value.trim().length < 2) return (err.textContent = 'Write something to share.');
    postBtn.disabled = true; abort = new AbortController();
    progBox.classList.toggle('hidden', kind === 'text');
    try {
      const media = {};
      if (kind === 'video') {
        if (!probe) probe = await probeVideo(files[0]);
        progLabel.textContent = 'Uploading video…';
        const v = await uploadVideo(files[0], { signal: abort.signal, onProgress: p => { progress.style.width = `${Math.round(p * 92)}%`; progLabel.textContent = `Uploading video… ${Math.round(p * 100)}%`; } });
        Object.assign(media, { videoUrl: v.url, r2Key: v.r2Key || null, storagePath: v.path || null, duration: probe.duration, width: probe.width, height: probe.height });
        if (probe.thumb) { progLabel.textContent = 'Creating cover…'; media.thumbnailUrl = (await uploadImage('thumbnails', new File([probe.thumb], 'cover.jpg', { type: 'image/jpeg' }), { maxDim: 720 })).url; }
      } else if (kind === 'photo') {
        Object.assign(media, await uploadPhotos(files, { signal: abort.signal, onStep: (i, n, p) => {
          progLabel.textContent = i < n ? `Uploading photo ${i + 1} of ${n}…` : 'Creating preview…';
          progress.style.width = `${Math.round(Math.min(1, (i + p) / n) * 95)}%`;
        } }));
      }
      progLabel.textContent = 'Publishing…'; progress.style.width = '98%';
      const { id, mentions } = await createPost({ mediaType: kind, caption: caption.value, visibility, topic, allowComments, media });
      notifyMentions(id, mentions, caption.value);
      progress.style.width = '100%';
      // Only jump to the new post if the creator is still on this composer.
      // On to where the post is the newest: Home (For You) for a video, the Global Feed for words and pictures.
      // "Legends only" posts are in neither, so the post itself opens.
      const [feed, path] = visibility !== 'public' ? ['LEGENDS', `/post/${id}`] : kind === 'video' ? ['Home', '/home?feed=foryou'] : ['the Global Feed', '/global'];
      if (currentPath() === `/create/${kind}`) { toast(`Posted to ${feed}.`, { type: 'success' }); navigate(path, { replace: true }); }
      else toast('Your post is live.', { type: 'success', action: { label: 'View', onClick: () => navigate(`/post/${id}`) } });
    } catch (e) {
      console.error('[create]', e);
      err.textContent = e.cancelled ? 'Upload cancelled.' : errMsg(e);
      postBtn.disabled = false; progBox.classList.add('hidden'); progress.style.width = '0';
    }
  });

  const titles = { video: 'New video', photo: 'New photo post', text: 'New Shadow Note' };
  root.append(h('div.page',
    pageHeader(titles[kind], { back: true }),
    kind !== 'text' ? h('div', input, pick, previewBox) : null,
    h('div', { style: { height: '16px' } }),
    h('label.field', h('span', kind === 'text' ? 'Your note' : 'Caption'), caption, count),
    h('div.field', h('span', 'Topic'), topicSel),
    h('div.field', h('span', 'Who can see this'), visSeg),
    h('div.row.between.field', h('span', 'Allow comments'), toggle(true, v => { allowComments = v; }, 'Allow comments')),
    progBox, err, postBtn));
  return () => { abort?.abort(); closeRecorder?.(); };
}

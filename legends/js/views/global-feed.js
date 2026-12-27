/** GLOBAL FEED — what everybody has to say: words, with or without pictures. Videos stay on Home. */
import { h, raw, mount } from '../core/dom.js';
import { icon } from '../ui/icons.js';
import { avatar, empty, loader, infiniteScroll } from '../ui/components.js';
import { postCard } from '../ui/post-card.js';
import { toast, errMsg } from '../ui/toast.js';
import { globalPage, createPost, getPost } from '../services/posts.js';
import { checkFile, uploadPhotos } from '../services/uploads.js';
import { notifyMentions } from '../services/notifications.js';
import { store } from '../core/store.js';

const MAX_PHOTOS = 10;
let draft = ''; // kept while the app is open: leaving the page doesn't lose what was typed

export function render(root) {
  const list = h('div.gf-list'), foot = h('div'), sentinel = h('div', { style: { height: '1px' } });
  let cursor = null, done = false, busy = false, failed = false, gen = 0, left = false;
  const shown = new Set();

  async function more() {
    if (busy || done || failed) return;
    busy = true; const my = gen;
    mount(foot, loader());
    try {
      const page = await globalPage(cursor);
      if (my !== gen) return;
      cursor = page.cursor; done = page.done;
      for (const p of page.posts) add(p);
      paintFoot();
    } catch (e) {
      if (my !== gen) return;
      console.error('[global] feed', e);
      failed = true;
      mount(foot, empty({ icon: 'shield', title: 'Couldn\'t load the Global Feed', text: e.offline ? 'Can\'t reach LEGENDS right now. Try again in a moment.' : errMsg(e), action: h('button.btn', { onclick: retry }, 'Try again') }));
    }
    busy = false;
    // Still room on the screen: the observer only speaks when the end comes into view.
    if (!done && !failed && !left && sentinel.getBoundingClientRect().top < innerHeight + 600) more();
  }
  function add(p, first = false) {
    if (shown.has(p.id)) return;
    shown.add(p.id);
    const card = postCard(p, { onDeleted: () => { shown.delete(p.id); paintFoot(); } });
    first ? list.prepend(card) : list.append(card);
  }
  function paintFoot() {
    if (!done) return mount(foot);
    mount(foot, shown.size ? h('p.muted.small.gf-end', 'You\'re all caught up.')
      : empty({ icon: 'globe', title: 'Nothing here yet', text: 'Be the first to say something to everyone on LEGENDS.' }));
  }
  function retry() { failed = false; more(); }
  function refresh() {
    gen++; busy = false; failed = false; done = false; cursor = null; shown.clear(); mount(list); more();
  }

  const box = composer(p => { add(p, true); paintFoot(); });
  root.append(h('div.page.gf',
    h('div.section-head', h('h1.display', { style: { fontSize: '20px' } }, 'Global Feed'),
      h('button.icon-btn', { 'aria-label': 'Refresh', 'data-gf-refresh': '1', onclick: refresh }, raw(icon('flip', 20)))),
    box.el, list, foot, sentinel));
  const stop = infiniteScroll(sentinel, more);
  const onOnline = () => { if (failed) retry(); };
  window.addEventListener('online', onOnline);
  more();
  return () => { left = true; gen++; stop(); box.stop(); window.removeEventListener('online', onOnline); };
}

function composer(onPosted) {
  const me = store.get().profile;
  let files = [], urls = [], abort = null, visibility = me?.isPrivate ? 'followers' : 'public';
  const text = h('textarea.gf-input', { id: 'globalText', rows: 1, maxlength: 2200, placeholder: 'What\'s on your mind?', 'aria-label': 'What\'s on your mind?' });
  text.value = draft;
  const thumbs = h('div.thumbs.hidden'), err = h('div.error-text', { role: 'alert' }), note = h('span.small.muted');
  const input = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, id: 'globalPhotos', onchange: e => { pick([...e.target.files]); e.target.value = ''; } });
  const photoBtn = h('button.btn.btn-sm', { type: 'button', onclick: () => input.click() }, raw(icon('image', 17)), 'Photo');
  const who = h('button.btn.btn-sm', { type: 'button', 'data-gf-who': '1', onclick: () => { visibility = visibility === 'public' ? 'followers' : 'public'; paint(); } });
  const post = h('button.btn.btn-sm.btn-primary', { type: 'button', 'data-gf-post': '1', onclick: send }, 'Post');

  function paint() {
    const sending = !!abort;
    post.disabled = sending || (text.value.trim().length < 2 && !files.length);
    photoBtn.disabled = who.disabled = text.disabled = sending;
    mount(who, raw(icon(visibility === 'public' ? 'globe' : 'users', 16)), visibility === 'public' ? 'Everyone' : 'Legends only');
    thumbs.classList.toggle('hidden', !files.length);
    text.style.height = 'auto'; text.style.height = `${Math.min(text.scrollHeight, 260)}px`;
  }
  function paintThumbs() {
    urls.forEach(u => URL.revokeObjectURL(u)); urls = files.map(f => URL.createObjectURL(f));
    mount(thumbs, ...urls.map((u, i) => h('div.th', h('img', { src: u, alt: '' }),
      h('button', { type: 'button', 'aria-label': 'Remove photo', onclick: () => { if (abort) return; files.splice(i, 1); paintThumbs(); } }, raw(icon('close', 14))))));
    paint();
  }
  function pick(list) {
    err.textContent = '';
    for (const f of list) {
      const bad = checkFile(f, 'image'); if (bad) { err.textContent = bad; continue; }
      if (files.length >= MAX_PHOTOS) { err.textContent = `Up to ${MAX_PHOTOS} photos per post.`; break; }
      files.push(f);
    }
    paintThumbs();
  }
  async function send() {
    if (abort) return;
    err.textContent = ''; abort = new AbortController();
    const caption = text.value, mediaType = files.length ? 'photo' : 'text';
    paint(); note.textContent = 'Posting…';
    try {
      const media = files.length ? await uploadPhotos(files, { signal: abort.signal, onStep: (i, n) => { note.textContent = i < n ? `Uploading photo ${i + 1} of ${n}…` : 'Posting…'; } }) : {};
      const { id, mentions } = await createPost({ mediaType, caption, visibility, media, place: 'global' });
      notifyMentions(id, mentions, caption);
      text.value = draft = ''; files = []; paintThumbs();
      toast(visibility === 'public' ? 'Posted to the Global Feed.' : 'Posted. Only your Legends can see it, on your Legend File.', { type: 'success' });
      const p = await getPost(id).catch(() => null);
      if (p) onPosted(p);
    } catch (e) {
      console.error('[global] post', e);
      if (!e.cancelled) err.textContent = errMsg(e);
    }
    abort = null; note.textContent = ''; paint();
  }
  text.addEventListener('input', () => { draft = text.value; paint(); });
  const el = h('div.card.gf-composer',
    h('div.gf-row', avatar(me, 'md'), text), thumbs, err,
    h('div.gf-tools', input, photoBtn, who, note, post));
  requestAnimationFrame(paint); paint();
  return { el, stop: () => { abort?.abort(); urls.forEach(u => URL.revokeObjectURL(u)); } };
}

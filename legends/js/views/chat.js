/** A private conversation. */
import { h, raw, safeUrl, mount } from '../core/dom.js';
import { icon } from '../ui/icons.js';
import { navigate } from '../core/router.js';
import { store } from '../core/store.js';
import { getUser } from '../services/users.js';
import { ensureConversation, watchMessages, sendMessage, markConversationRead, unsendMessage, canMessage, convIdFor } from '../services/messages.js';
import { keepMessageNoticesRead } from '../services/notifications.js';
import { uploadImage, uploadVideo, checkFile } from '../services/uploads.js';
import { avatar, empty, loader } from '../ui/components.js';
import { actionSheet } from '../ui/sheet.js';
import { reportSheet } from '../ui/post-actions.js';
import { clock, toDate } from '../core/format.js';
import { toast, errMsg } from '../ui/toast.js';

export async function render(root, { params }) {
  const me = store.get().user.uid, otherUid = params.uid;
  if (otherUid === me) return navigate('/messages', { replace: true });
  root.append(loader());
  const other = await getUser(otherUid);
  mount(root);
  if (!other) return root.append(h('div.page', empty({ icon: 'legend', title: 'Legend not found' })));

  const scroll = h('div.chat-scroll', { 'aria-live': 'polite' });
  const ta = h('textarea.textarea', { rows: 1, placeholder: 'Message…', maxlength: 2000, id: 'chatInput', 'aria-label': 'Message' });
  const sendBtn = h('button.round-btn', { 'aria-label': 'Send', 'data-send': '1', style: { background: 'var(--blue)' } }, raw(icon('send', 20)));
  const fileIn = h('input', { type: 'file', accept: 'image/*,video/*', hidden: true, id: 'chatMedia' });
  const notice = h('div');
  const composer = h('form.chat-composer', { onsubmit: e => { e.preventDefault(); send(); } },
    h('button.round-btn', { type: 'button', 'aria-label': 'Share photo or video', onclick: () => fileIn.click() }, raw(icon('image', 20))), fileIn,
    h('div.grow', ta), sendBtn);
  root.append(h('div.chat',
    h('div.chat-head', h('button.icon-btn', { 'aria-label': 'Back', onclick: () => navigate('/messages') }, raw(icon('back', 22))),
      h('div.row.gap.grow', { style: { cursor: 'pointer', minWidth: 0 }, onclick: () => navigate(`/legend/${otherUid}`) }, avatar(other, 'sm', { live: other.isLive }),
        h('div', { style: { minWidth: 0 } }, h('b.truncate', other.displayName), h('div.tiny.muted', `@${other.username}`))),
      h('button.icon-btn', { 'aria-label': 'Conversation options', onclick: () => actionSheet(other.displayName, [
        { label: 'View Legend File', icon: 'legend', onClick: () => navigate(`/legend/${otherUid}`) },
        { label: 'Report conversation', icon: 'flag', danger: true, onClick: () => reportSheet({ type: 'message', targetId: convIdFor(me, otherUid), targetUid: otherUid, title: 'Report conversation' }) },
      ]) }, raw(icon('more', 20)))),
    scroll, notice, composer));
  ta.addEventListener('input', () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 120) + 'px'; });
  ta.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });

  const perm = await canMessage(other);
  let convId = convIdFor(me, otherUid);
  if (!perm.ok) { mount(notice, h('div.notice', { style: { margin: '8px' } }, perm.why)); composer.classList.add('hidden'); }
  else { try { convId = await ensureConversation(otherUid); } catch (e) { mount(notice, h('div.notice.error', { style: { margin: '8px' } }, errMsg(e))); } }

  let msgs = [];
  const unsub = watchMessages(convId, (list, err) => {
    if (err && err.code === 'permission-denied' && !perm.ok) { mount(scroll, empty({ icon: 'message', title: 'No messages' })); return; }
    msgs = list; paint();
    if (document.visibilityState === 'visible') markConversationRead(convId, list);
  });

  function paint() {
    const atBottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 80;
    const nodes = []; let lastDay = '';
    if (!msgs.length) nodes.push(empty({ icon: 'message', title: `Say hello to ${other.displayName}`, text: 'Messages are private between you two.' }));
    const lastMineIdx = msgs.map(m => m.senderUid).lastIndexOf(me);
    msgs.forEach((m, i) => {
      const d = toDate(m.createdAt) || new Date();
      const day = d.toDateString();
      if (day !== lastDay) { nodes.push(h('div.day-sep', day === new Date().toDateString() ? 'Today' : d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }))); lastDay = day; }
      const mine = m.senderUid === me;
      const media = m.mediaUrl && !m.deleted ? h('div.bubble-media', m.mediaType === 'video'
        ? h('video', { src: safeUrl(m.mediaUrl), controls: true, playsInline: true, preload: 'metadata' })
        : h('img', { src: safeUrl(m.mediaUrl), alt: 'Shared photo', loading: 'lazy', onclick: () => window.open(safeUrl(m.mediaUrl), '_blank', 'noopener') })) : null;
      const bubble = (m.text || m.deleted) ? h(`div.bubble${m.deleted ? '.deleted' : ''}`, m.deleted ? 'Message unsent' : m.text) : null;
      const row = h(`div.bubble-row.${mine ? 'me' : 'them'}`, { 'data-msg': m.id }, media, bubble,
        h('div.bubble-meta', clock(m.createdAt), mine && i === lastMineIdx ? h('span', { 'data-read': m.read ? '1' : '0' }, m.pending ? '· Sending' : m.read ? '· Seen' : '· Delivered') : null));
      if (mine && !m.deleted) row.addEventListener('contextmenu', e => { e.preventDefault(); actionSheet('Message', [{ label: 'Unsend', icon: 'trash', danger: true, onClick: () => unsendMessage(convId, m.id).catch(x => toast(errMsg(x), { type: 'error' })) }]); });
      nodes.push(row);
    });
    mount(scroll, ...nodes);
    if (atBottom || msgs.at(-1)?.senderUid === me) scroll.scrollTop = scroll.scrollHeight;
  }

  async function send() {
    const t = ta.value; if (!t.trim()) return;
    ta.value = ''; ta.style.height = 'auto';
    try { await sendMessage(convId, otherUid, { text: t }); }
    catch (e) { ta.value = t; toast(e.code === 'permission-denied' ? `You can't message ${other.displayName} right now.` : errMsg(e), { type: 'error' }); }
  }
  fileIn.addEventListener('change', async () => {
    const f = fileIn.files[0]; fileIn.value = ''; if (!f) return;
    const isVid = f.type.startsWith('video/');
    const bad = checkFile(f, isVid ? 'video' : 'image'); if (bad) return toast(bad, { type: 'error' });
    if (isVid && f.size > 200 * 1024 * 1024) return toast('Videos in messages must be under 200 MB.', { type: 'error' });
    toast(isVid ? 'Sending video…' : 'Sending photo…');
    try {
      const r = isVid ? await uploadVideo(f, { folder: 'dm', convId }) : await uploadImage('dm', f, { convId, maxDim: 1600 });
      await sendMessage(convId, otherUid, { mediaUrl: r.url, mediaType: isVid ? 'video' : 'image' });
    } catch (e) { toast(errMsg(e), { type: 'error' }); }
  });
  const onVis = () => { if (document.visibilityState === 'visible') markConversationRead(convId, msgs); };
  document.addEventListener('visibilitychange', onVis);
  const stopNotices = keepMessageNoticesRead(me, otherUid); // what I'm reading here isn't news on the bell
  setTimeout(() => ta.focus(), 100);
  return () => { unsub(); stopNotices(); document.removeEventListener('visibilitychange', onVis); };
}

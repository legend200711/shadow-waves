/** Edit Legend File — picture, cover, name, bio, links, accent, Legend name. */
import { h, raw, safeUrl } from '../core/dom.js';
import { icon } from '../ui/icons.js';
import { store } from '../core/store.js';
import { navigate } from '../core/router.js';
import { updateMyProfile } from '../services/users.js';
import { uploadImage, checkFile } from '../services/uploads.js';
import { claimLegendName, validateUsername, normalizeUsername, isUsernameAvailable } from '../services/auth.js';
import { avatar, pageHeader } from '../ui/components.js';
import { toast, errMsg } from '../ui/toast.js';

const ACCENTS = [['electric', '#4fb4ff'], ['ice', '#7fe3ff'], ['violet', '#8a7dff'], ['ember', '#ff7a59'], ['gold', '#ffc861']];

export function render(root) {
  const p = store.get().profile;
  let avatarUrl = p.avatar || '', coverUrl = p.cover || '', accent = p.accent || 'electric';
  const avBox = h('div'), coverBox = h('div.lf-cover', { style: { height: '140px', borderRadius: 'var(--r-lg)', cursor: 'pointer' } });
  const paintMedia = () => {
    avBox.replaceChildren(avatar({ displayName: name.value || p.displayName, avatar: avatarUrl }, 'xl', { ring: true }));
    coverBox.replaceChildren(coverUrl ? h('img', { src: safeUrl(coverUrl), alt: '' }) : h('div.grid-lines'),
      h('span.pill.pill-dark', { style: { position: 'absolute', right: '10px', bottom: '10px', zIndex: 2 } }, raw(icon('image', 14)), 'Change cover'));
  };
  const name = h('input.input', { id: 'epName', value: p.displayName, maxlength: 40 });
  const uname = h('input.input', { id: 'epUsername', value: p.username || '', maxlength: 24 });
  const unameHint = h('div.hint', 'Changing your Legend name frees your old one for others.');
  const bio = h('textarea.textarea', { id: 'epBio', maxlength: 300 }); bio.value = p.bio || '';
  const bioCount = h('span.hint', `${bio.value.length} / 300`);
  bio.addEventListener('input', () => { bioCount.textContent = `${bio.value.length} / 300`; });
  const loc = h('input.input', { value: p.location || '', maxlength: 60, placeholder: 'City, planet…' });
  const web = h('input.input', { value: p.website || '', maxlength: 120, placeholder: 'yoursite.com', type: 'url' });
  const err = h('div.error-text');
  uname.addEventListener('input', async () => {
    uname.value = normalizeUsername(uname.value);
    const e = validateUsername(uname.value);
    if (e) { unameHint.className = 'error-text'; unameHint.textContent = e; return; }
    if (uname.value === p.usernameLower) { unameHint.className = 'hint'; unameHint.textContent = 'This is your current Legend name.'; return; }
    const ok = await isUsernameAvailable(uname.value).catch(() => true);
    unameHint.className = ok ? 'ok-text' : 'error-text'; unameHint.textContent = ok ? `@${uname.value} is available` : `@${uname.value} is taken`;
  });

  const pick = (folder, set, maxDim) => {
    const inp = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: async e => {
      const f = e.target.files[0]; const bad = checkFile(f, 'image'); if (bad) return toast(bad, { type: 'error' });
      toast('Uploading…');
      try { set((await uploadImage(folder, f, { maxDim })).url); paintMedia(); toast('Uploaded — tap Save to apply.'); }
      catch (x) { toast(errMsg(x), { type: 'error' }); }
    } });
    document.body.appendChild(inp); inp.click(); setTimeout(() => inp.remove(), 60000);
  };
  coverBox.addEventListener('click', () => pick('covers', u => { coverUrl = u; }, 1800));

  const accentRow = h('div.row.gap');
  const paintAccent = () => accentRow.replaceChildren(...ACCENTS.map(([a, c]) => h('button', { 'aria-label': `${a} accent`, onclick: () => { accent = a; paintAccent(); },
    style: { width: '34px', height: '34px', clipPath: 'var(--hex)', border: 0, cursor: 'pointer', background: c, outline: accent === a ? '2px solid #fff' : 'none', boxShadow: accent === a ? `0 0 14px ${c}` : 'none' } })));
  paintAccent(); paintMedia();
  name.addEventListener('input', paintMedia);

  const save = h('button.btn.btn-primary.btn-block', { 'data-save-profile': '1', onclick: async () => {
    err.textContent = ''; save.disabled = true;
    try {
      if (normalizeUsername(uname.value) !== p.usernameLower) await claimLegendName(store.get().user, { username: uname.value, displayName: name.value });
      await updateMyProfile(p.uid, { displayName: name.value, bio: bio.value, avatar: avatarUrl, cover: coverUrl, accent, location: loc.value.trim(), website: web.value.trim() });
      toast('Legend File updated.', { type: 'success' });
      navigate(`/legend/${p.uid}`);
    } catch (x) { err.textContent = errMsg(x); save.disabled = false; }
  } }, 'Save');

  root.append(h('div.page',
    pageHeader('Edit Legend File', { back: true }),
    coverBox,
    h('div.row.gap', { style: { marginTop: '-40px', padding: '0 14px', position: 'relative', zIndex: 3 } }, avBox,
      h('button.btn.btn-sm', { style: { marginTop: '40px' }, onclick: () => pick('avatars', u => { avatarUrl = u; }, 600) }, raw(icon('image', 14)), 'Change picture'),
      avatarUrl ? h('button.btn.btn-sm.btn-ghost', { style: { marginTop: '40px' }, onclick: () => { avatarUrl = ''; paintMedia(); } }, 'Remove') : null),
    h('div', { style: { height: '18px' } }),
    h('label.field', h('span', 'Display name'), name),
    h('label.field', h('span', 'Legend name'), uname, unameHint),
    h('label.field', h('span', 'Bio'), bio, bioCount),
    h('label.field', h('span', 'Location'), loc),
    h('label.field', h('span', 'Website'), web),
    h('div.field', h('span', 'Legend File accent'), accentRow),
    err, save));
}

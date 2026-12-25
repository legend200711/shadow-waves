import { h, raw } from '../core/dom.js';
// Namespace import: a tab opened before the new logo still holds the old icons module, without
// logoArt. Its screens then show the old crest instead of failing to load.
import * as Icons from '../ui/icons.js';
import { store } from '../core/store.js';
import { claimLegendName, validateUsername, normalizeUsername, isUsernameAvailable, logout } from '../services/auth.js';
import { errMsg } from '../ui/toast.js';

/** Shown to Google sign-ins and legacy Wave accounts that have no Legend name yet. */
export function render(root) {
  const { user, profile } = store.get();
  const suggestion = normalizeUsername((profile?.username || user.email?.split('@')[0] || '').replace(/[^a-z0-9_.]/gi, '')).slice(0, 20);
  const name = h('input.input', { id: 'obName', value: profile?.displayName || user.displayName || '', maxlength: 40 });
  const uname = h('input.input', { id: 'obUsername', value: suggestion.length >= 3 ? suggestion : '', maxlength: 24 });
  const hint = h('div.hint', 'This is your unique @handle.');
  const err = h('div.error-text');
  const btn = h('button.btn.btn-primary.btn-block', { type: 'submit' }, 'Claim my Legend name');
  uname.addEventListener('input', async () => {
    uname.value = normalizeUsername(uname.value);
    const e = validateUsername(uname.value);
    hint.className = e ? 'hint' : 'hint'; hint.textContent = e || 'Checking…';
    if (!e) { const ok = await isUsernameAvailable(uname.value).catch(() => true); hint.className = ok ? 'ok-text' : 'error-text'; hint.textContent = ok ? `@${uname.value} is available` : `@${uname.value} is taken`; }
  });
  // The old Wave profile can arrive after this screen renders: fill empty fields from it.
  let nameTouched = false, unameTouched = false;
  name.addEventListener('input', () => { nameTouched = true; });
  uname.addEventListener('input', () => { unameTouched = true; });
  const unsub = store.subscribe(({ profile: p }) => {
    if (!p) return;
    if (!nameTouched && !name.value && p.displayName) name.value = p.displayName;
    const s = normalizeUsername((p.username || '').replace(/[^a-z0-9_.]/gi, '')).slice(0, 20);
    if (!unameTouched && !uname.value && s.length >= 3) { uname.value = s; uname.dispatchEvent(new Event('input')); unameTouched = false; }
  });
  root.append(h('div.auth', h('form.auth-card.glass', { onsubmit: async e => {
    e.preventDefault(); err.textContent = '';
    if (!name.value.trim()) return (err.textContent = 'Enter a display name.');
    btn.disabled = true;
    try { await claimLegendName(user, { username: uname.value, displayName: name.value }); }
    catch (x) { err.textContent = errMsg(x); btn.disabled = false; }
  } },
    h('div.auth-brand', raw(Icons.logoArt ? Icons.logoArt(132) : Icons.logo(48)), h('h2', 'Claim your Legend name'), h('div.auth-tag', 'One last step before you enter.')),
    h('label.field', h('span', 'Display name'), name),
    h('label.field', h('span', 'Legend name'), uname, hint),
    h('p.tiny.muted', { 'data-agree': '1' }, 'By claiming your name you confirm that you are 18 or older and agree to the ', h('a', { href: 'terms.html' }, 'Terms & community guidelines'), ' and the ', h('a', { href: 'privacy.html' }, 'Privacy Policy'), '.'),
    err, btn,
    h('button.btn.btn-ghost.btn-block', { type: 'button', style: { marginTop: '8px' }, onclick: () => logout() }, 'Sign out'))));
  return unsub;
}

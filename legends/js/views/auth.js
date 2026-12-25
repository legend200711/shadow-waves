import { h, raw } from '../core/dom.js';
import { icon } from '../ui/icons.js';
// Namespace import: a tab opened before the new logo still holds the old icons module, without
// logoArt. Its screens then show the old crest instead of failing to load.
import * as Icons from '../ui/icons.js';
import { toast, errMsg } from '../ui/toast.js';
import {
  login, register, loginWithGoogle, resetPassword, validateEmail, validatePassword,
  validateUsername, isUsernameAvailable, normalizeUsername,
} from '../services/auth.js';
import { navigate } from '../core/router.js';

export function render(root, { params }) {
  const mode = ['login', 'register', 'reset'].includes(params.mode) ? params.mode : 'login';
  const err = h('div.error-text', { role: 'alert' });
  const field = (label, input, hint) => h('label.field', h('span', label), input, hint || null);
  const pwInput = (id, ac) => {
    const inp = h('input.input', { id, type: 'password', autocomplete: ac, required: true, minlength: 8 });
    const t = h('button.icon-btn', { type: 'button', 'aria-label': 'Show password', onclick: () => { inp.type = inp.type === 'password' ? 'text' : 'password'; t.innerHTML = icon(inp.type === 'password' ? 'eye' : 'close', 18); } }, raw(icon('eye', 18)));
    return h('div.input-wrap', inp, t);
  };
  const busy = (btn, on, label) => { btn.disabled = on; btn.textContent = on ? 'Please wait…' : label; };

  let form;
  if (mode === 'login') {
    const email = h('input.input', { type: 'email', autocomplete: 'email', required: true, id: 'loginEmail' });
    const pw = pwInput('loginPassword', 'current-password');
    const btn = h('button.btn.btn-primary.btn-block', { type: 'submit' }, 'Enter LEGENDS');
    form = h('form', { novalidate: true, onsubmit: async e => {
      e.preventDefault(); err.textContent = '';
      const ev = validateEmail(email.value); if (ev) return (err.textContent = ev);
      const pv = pw.querySelector('input').value; if (!pv) return (err.textContent = 'Enter your password.');
      busy(btn, true);
      try { await login(email.value, pv); } catch (x) { err.textContent = errMsg(x); busy(btn, false, 'Enter LEGENDS'); }
    } },
      field('Email', email), field('Password', pw), err, btn,
      h('div.row.between', { style: { marginTop: '12px' } },
        h('a.small', { href: '#/auth/reset' }, 'Forgot password?'),
        h('a.small', { href: '#/auth/register' }, 'Create a Legend File')));
  } else if (mode === 'register') {
    const name = h('input.input', { autocomplete: 'name', maxlength: 40, id: 'regName', required: true });
    const uname = h('input.input', { autocomplete: 'username', maxlength: 24, id: 'regUsername', required: true, placeholder: 'yourname' });
    const unameHint = h('div.hint', '3–24 characters: letters, numbers, _ or .');
    const email = h('input.input', { type: 'email', autocomplete: 'email', id: 'regEmail', required: true });
    const pw = pwInput('regPassword', 'new-password');
    const terms = h('input', { type: 'checkbox', id: 'regTerms' });
    const btn = h('button.btn.btn-primary.btn-block', { type: 'submit' }, 'Become a Legend');
    let t;
    uname.addEventListener('input', () => {
      clearTimeout(t);
      const v = normalizeUsername(uname.value); uname.value = v;
      const e = validateUsername(v);
      if (e) { unameHint.className = 'hint'; unameHint.textContent = v ? e : '3–24 characters: letters, numbers, _ or .'; return; }
      unameHint.textContent = 'Checking…';
      t = setTimeout(async () => {
        try {
          const ok = await isUsernameAvailable(v);
          unameHint.className = ok ? 'ok-text' : 'error-text';
          unameHint.textContent = ok ? `@${v} is available` : `@${v} is taken`;
        } catch { unameHint.textContent = ''; }
      }, 350);
    });
    form = h('form', { novalidate: true, onsubmit: async e => {
      e.preventDefault(); err.textContent = '';
      const pv = pw.querySelector('input').value;
      const msg = (!name.value.trim() && 'Enter a display name.') || validateUsername(uname.value) || validateEmail(email.value) || validatePassword(pv) || (!terms.checked && 'Please accept the Terms & community guidelines.');
      if (msg) return (err.textContent = msg);
      busy(btn, true);
      try { await register({ email: email.value, password: pv, displayName: name.value, username: uname.value }); toast('Welcome to LEGENDS.', { type: 'success' }); }
      catch (x) { err.textContent = errMsg(x); busy(btn, false, 'Become a Legend'); }
    } },
      field('Display name', name), field('Legend name', h('div.input-wrap', uname), unameHint),
      field('Email', email), field('Password', pw, h('div.hint', 'At least 8 characters with a letter and a number.')),
      h('label.row.gap.small', { style: { margin: '4px 0 12px' } }, terms, h('span.muted', 'I am 13 or older and I agree to the ', h('a', { href: 'terms.html' }, 'Terms & community guidelines'), '. I have read the ', h('a', { href: 'privacy.html' }, 'Privacy Policy'), '.')),
      err, btn,
      h('div.row.center', { style: { marginTop: '12px' } }, h('a.small', { href: '#/auth/login' }, 'Already a Legend? Sign in')));
  } else {
    const email = h('input.input', { type: 'email', autocomplete: 'email', id: 'resetEmail' });
    const ok = h('div.ok-text');
    const btn = h('button.btn.btn-primary.btn-block', { type: 'submit' }, 'Send reset link');
    form = h('form', { novalidate: true, onsubmit: async e => {
      e.preventDefault(); err.textContent = ''; ok.textContent = '';
      busy(btn, true);
      try { await resetPassword(email.value); ok.textContent = 'If that email has a Legend File, a reset link is on its way.'; }
      catch (x) {
        if (x.code === 'auth/user-not-found') ok.textContent = 'If that email has a Legend File, a reset link is on its way.';
        else err.textContent = errMsg(x);
      }
      busy(btn, false, 'Send reset link');
    } },
      h('p.muted.small', 'Enter your account email and we\'ll send you a secure link to choose a new password.'),
      field('Email', email), err, ok, btn,
      h('div.row.center', { style: { marginTop: '12px' } }, h('a.small', { href: '#/auth/login' }, 'Back to sign in')));
  }

  const google = mode !== 'reset' ? [
    h('div.or', 'or'),
    h('button.btn.btn-block', { type: 'button', onclick: async () => {
      err.textContent = '';
      try { await loginWithGoogle(); } catch (x) { err.textContent = errMsg(x); }
    } }, raw(icon('globe', 18)), 'Continue with Google'),
  ] : [];

  root.append(h('div.auth', h('div.auth-card.glass',
    h('div.auth-brand', raw(Icons.logoArt ? Icons.logoArt(176) : Icons.logo(54)), h('div.auth-tag', mode === 'register' ? 'Create your Legend File' : mode === 'reset' ? 'Recover your account' : 'Video. Live. Battles. Your Legends.')),
    mode !== 'reset' ? h('div.seg', { style: { marginBottom: '18px' } },
      h(`button${mode === 'login' ? '.active' : ''}`, { type: 'button', onclick: () => navigate('/auth/login') }, 'Sign in'),
      h(`button${mode === 'register' ? '.active' : ''}`, { type: 'button', onclick: () => navigate('/auth/register') }, 'Join')) : null,
    form, ...google,
    h('p.tiny.muted', { style: { textAlign: 'center', marginTop: '14px' } }, h('a', { href: 'privacy.html' }, 'Privacy'), ' · ', h('a', { href: 'terms.html' }, 'Terms'), ' · ', h('a', { href: 'child-safety.html' }, 'Child safety')))));
  root.querySelector('input')?.focus();
}

/**
 * admin.js — the Admin Control Center, inside the Legends app (#/admin, #/admin/:section).
 *
 * Who gets in is decided by the Worker on every request: the account's adminRoles record, an
 * admin session (re-authentication, two-factor sign-in, idle and absolute timeouts), and the
 * permission of each operation. This screen only mirrors those answers: a Legend without a
 * role sees a plain "not available" page and no admin navigation.
 */
import { h, raw, mount } from '../core/dom.js';
import { icon, logo } from '../ui/icons.js';
import { navigate } from '../core/router.js';
import { auth } from '../core/firebase.js';
import { store } from '../core/store.js';
import { EmailAuthProvider, GoogleAuthProvider, reauthenticateWithCredential, reauthenticateWithPopup } from '../core/fb.js';
import { openSheet } from '../ui/sheet.js';
import { toast } from '../ui/toast.js';
import { adminMe, startAdminSession, endAdminSession, currentSession, onAdminSession, adminErrorText, admin, markSessionFull } from '../services/admin.js';
import { badge, errorBlock, loading, copyBtn } from '../ui/admin/kit.js';

export const SECTIONS = [
  { id: 'overview', label: 'Dashboard', ic: 'chart', perms: ['dashboard.view'] },
  { id: 'users', label: 'Users', ic: 'users', perms: ['users.view'] },
  { id: 'wallets', label: 'Coins & wallets', ic: 'coin', perms: ['wallets.view'] },
  { id: 'revenue', label: 'Creator revenue', ic: 'chart', perms: ['wallets.view'] },
  { id: 'gifts', label: 'Gifts', ic: 'gift', perms: ['gifts.manage'] },
  { id: 'live', label: 'Livestreams', ic: 'live', perms: ['live.view'] },
  { id: 'phones', label: 'Phone health', ic: 'bolt', perms: ['live.view'] },
  { id: 'data', label: 'Data & costs', ic: 'chart', perms: ['settings.manage'] },
  { id: 'battles', label: 'Battles', ic: 'battle', perms: ['battles.view'] },
  { id: 'moderation', label: 'Moderation', ic: 'shield', perms: ['moderation.view', 'appeals.manage'] },
  { id: 'notifications', label: 'Notifications', ic: 'bell', perms: ['notify.targeted', 'notify.announce'] },
  { id: 'analytics', label: 'Analytics', ic: 'sparkle', perms: ['analytics.view'] },
  { id: 'settings', label: 'Platform settings', ic: 'settings', perms: ['settings.manage', 'roles.manage', 'security.manage'] },
  { id: 'audit', label: 'Audit log', ic: 'history', perms: ['audit.view'] },
  { id: 'security', label: 'My security', ic: 'lock', perms: [] },
];
const allowed = (s, me) => !s.perms.length || s.perms.some(p => me.admin.permissions.includes(p));

let meCache = null; // { uid, at, data }
async function getMe(force = false) {
  const uid = auth.currentUser?.uid;
  if (!force && meCache && meCache.uid === uid && Date.now() - meCache.at < 120e3) return meCache.data;
  let data;
  try { data = await adminMe(); }
  catch (e) {
    // No longer an admin: take the Admin button away too.
    if (e.code === 'not_admin' && store.get().admin) store.set({ admin: null });
    throw e;
  }
  meCache = { uid, at: Date.now(), data };
  // Keep the app's Admin button in step with what the Worker says now.
  const a = data.admin, cur = store.get().admin;
  if (a && (!cur || cur.role !== a.role || String(cur.permissions) !== String(a.permissions))) store.set({ admin: { role: a.role, label: a.label, permissions: a.permissions } });
  return data;
}

/** admin.css is loaded only here, the first time the Control Center opens. */
function ensureCss() {
  if (document.querySelector('link[data-admin-css]')) return Promise.resolve();
  return new Promise(resolve => {
    const link = h('link', { rel: 'stylesheet', href: new URL('../../css/admin.css', import.meta.url).href, 'data-admin-css': '1' });
    link.onload = link.onerror = () => resolve();
    setTimeout(resolve, 2500);
    document.head.append(link);
  });
}

export async function render(root, ctx) {
  await ensureCss();
  document.body.classList.add('adm-open');
  const shell = h('div.adm', { 'data-admin-root': '1' });
  root.append(shell);
  const cleanups = [() => document.body.classList.remove('adm-open')];
  const cleanup = () => cleanups.splice(0).forEach(fn => { try { fn(); } catch {} });

  mount(shell, h('div.adm-center', loading('Checking access…')));
  let me;
  try { me = await getMe(); }
  catch (e) {
    if (['not_admin', 'unauthenticated'].includes(e.code)) { mount(shell, notAvailable()); return cleanup; }
    mount(shell, h('div.adm-center', h('div.adm-card', errorBlock(e, () => navigate(ctx.path + (ctx.query.toString() ? `?${ctx.query}` : ''), { replace: true })))));
    return cleanup;
  }
  if (!shell.isConnected) return cleanup;
  cleanups.push(onAdminSession(ev => { if (ev === 'expired' && shell.isConnected) { meCache = null; toast('Your admin session ended. Sign in again.', { type: 'error' }); gate(); } }));

  const want = ctx.params.section || 'overview';
  const gate = () => mount(shell, signIn(me, async () => { me = await getMe(true).catch(() => me); open(); }));
  const open = () => {
    const s = currentSession();
    if (!s) return gate();
    if (s.limited === 'enroll') return mount(shell, enrolPage(me, () => { markSessionFull(); me.mfa.enrolled = true; open(); }));
    const sec = SECTIONS.find(x => x.id === want && allowed(x, me)) || SECTIONS.find(x => allowed(x, me));
    mountShell(shell, me, sec, ctx, cleanups);
  };
  open();
  return cleanup;
}

function notAvailable() {
  return h('div.adm-center', { 'data-admin-denied': '1' }, h('div.adm-card.adm-card-plain',
    raw(icon('lock', 30)), h('h2', 'This page isn\'t available'), h('p.muted', 'There\'s nothing here for this account.'),
    h('button.btn.btn-primary', { onclick: () => navigate('/home') }, 'Back to LEGENDS')));
}

/* ── Sign-in to the Control Center: re-authentication and two-factor ── */
function signIn(me, onIn) {
  const { admin: a, mfa } = me;
  let needCode = !!mfa.enrolled;
  const code = h('input.input.adm-code', { name: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 11, placeholder: '123 456', 'aria-label': 'Authenticator code or recovery code' });
  const codeRow = h('label.field', h('span', 'Authenticator code'), code, h('div.hint', 'The 6-digit code from your authenticator app, or one of your recovery codes.'));
  const err = h('div.error-text', { role: 'alert', 'data-signin-error': '1' });
  const btn = h('button.btn.btn-primary.btn-block', { type: 'submit', 'data-admin-enter': '1' }, raw(icon('shield', 16)), 'Enter the Control Center');
  const paint = () => codeRow.classList.toggle('hidden', !needCode);
  const submit = async e => {
    e?.preventDefault(); err.textContent = '';
    if (needCode && !code.value.trim()) { err.textContent = 'Enter your authenticator code.'; code.focus(); return; }
    btn.disabled = true;
    try {
      await startAdminSession(needCode ? { code: code.value.replace(/\s+/g, '') } : {});
      await onIn();
    } catch (x) {
      btn.disabled = false;
      if (x.code === 'reauth_required') { if (await reauthenticate()) return submit(); err.textContent = 'Confirm your sign-in to continue.'; return; }
      if (x.code === 'mfa_required') { needCode = true; paint(); code.focus(); }
      if (x.code === 'mfa_invalid') { code.value = ''; code.focus(); }
      err.textContent = adminErrorText(x);
    }
  };
  paint();
  return h('div.adm-center.adm-gate', { 'data-admin-gate': '1' }, h('form.adm-card', { onsubmit: submit, novalidate: true },
    h('div.adm-gate-brand', raw(logo(34)), h('span.adm-gate-kicker', 'Control Center')),
    h('h2', 'Administrator sign-in'),
    h('p.muted.small', 'Signed in as ', h('b', a.name || 'Admin'), a.username ? ` (@${a.username})` : '', '. ', badge(a.label, a.role === 'owner' ? 'gold' : 'blue')),
    mfa.required && !mfa.enrolled ? h('div.notice.info', 'The owner requires two-factor sign-in. You\'ll set it up next.') : null,
    !mfa.enrolled && !mfa.required ? h('p.tiny.muted', 'Tip: turn on two-factor sign-in under My security after you enter.') : null,
    codeRow, err, btn,
    h('button.btn.btn-ghost.btn-block', { type: 'button', onclick: () => navigate('/home') }, 'Back to LEGENDS')));
}

/** Confirm the sign-in again (password, or the Google popup). Resolves true when done. */
export function reauthenticate() {
  const user = auth.currentUser;
  const providers = (user?.providerData || []).map(p => p.providerId);
  return new Promise(resolve => {
    let ok = false;
    const err = h('div.error-text', { role: 'alert' });
    const pw = h('input.input', { type: 'password', name: 'password', autocomplete: 'current-password', placeholder: 'Your LEGENDS password' });
    const finish = async () => { await user.getIdToken(true); ok = true; s.close(); };
    const content = h('div.adm-form',
      h('p.muted.small', 'For your security, confirm it\'s you. Admin sign-in needs a recent sign-in when two-factor sign-in is off.'),
      providers.includes('password') ? h('form', { onsubmit: async e => {
        e.preventDefault(); err.textContent = '';
        try { await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, pw.value)); await finish(); }
        catch (x) { err.textContent = /wrong-password|invalid-credential|invalid-login/.test(x.code || '') ? 'That password isn\'t right.' : (x.message || 'Couldn\'t confirm your sign-in.'); }
      } }, h('label.field', h('span', 'Password'), pw), h('button.btn.btn-primary.btn-block', { type: 'submit', 'data-reauth-password': '1' }, 'Confirm')) : null,
      providers.includes('google.com') ? h('button.btn.btn-block', { type: 'button', style: { marginTop: '10px' }, onclick: async () => {
        err.textContent = '';
        try { await reauthenticateWithPopup(user, new GoogleAuthProvider()); await finish(); }
        catch (x) { err.textContent = x.code === 'auth/popup-closed-by-user' ? 'The Google window was closed.' : (x.message || 'Couldn\'t confirm your sign-in.'); }
      } }, 'Confirm with Google') : null,
      err);
    const s = openSheet({ title: 'Confirm your sign-in', cls: 'sheet-admin', content, onClose: () => resolve(ok) });
    setTimeout(() => pw.focus(), 60);
  });
}

/* ── Two-factor enrolment (forced when the owner's policy requires it) ── */
export function enrolPage(me, onDone, { forced = true } = {}) {
  const box = h('div.adm-card.adm-enrol', { 'data-admin-enrol': '1' });
  const step1 = async () => {
    mount(box, loading('Preparing your key…'));
    let setup;
    try { setup = await admin('2fa/setup'); } catch (e) { mount(box, errorBlock(e, step1)); return; }
    const code = h('input.input.adm-code', { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 7, placeholder: '123 456', 'aria-label': 'Code from your authenticator app' });
    const err = h('div.error-text', { role: 'alert' });
    const btn = h('button.btn.btn-primary.btn-block', { type: 'submit', 'data-enrol-verify': '1' }, 'Turn on two-factor sign-in');
    const grouped = setup.secret.replace(/(.{4})/g, '$1 ').trim();
    mount(box,
      h('h2', 'Set up two-factor sign-in'),
      forced ? h('div.notice.info', 'The owner requires two-factor sign-in for all admins. Set it up to continue.') : null,
      h('ol.adm-steps',
        h('li', 'Open an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy…).'),
        h('li', 'Add an account with this setup key (time-based, 6 digits):',
          h('div.adm-secret', { 'data-totp-secret': setup.secret }, h('code', grouped), copyBtn(setup.secret, 'Copy key')),
          h('a.small', { href: setup.uri }, 'On this phone? Open it in your authenticator app')),
        h('li', 'Enter the 6-digit code it shows.')),
      h('form', { onsubmit: async e => {
        e.preventDefault(); err.textContent = ''; btn.disabled = true;
        try { const r = await admin('2fa/enable', { code: code.value.replace(/\s+/g, '') }); recovery(r.recoveryCodes); }
        catch (x) { err.textContent = adminErrorText(x); btn.disabled = false; code.value = ''; code.focus(); }
      } }, h('label.field', h('span', 'Code from the app'), code), err, btn),
      forced ? h('button.btn.btn-ghost.btn-block', { type: 'button', onclick: async () => { await endAdminSession(); navigate('/home'); } }, 'Not now (leave the Control Center)') : null);
    setTimeout(() => code.focus(), 60);
  };
  const recovery = codes => {
    mount(box,
      h('h2', 'Two-factor sign-in is on'),
      h('p.muted.small', 'Save these recovery codes somewhere safe. Each works once, if you lose your phone. They won\'t be shown again.'),
      h('div.adm-recovery', { 'data-recovery-codes': '1' }, ...codes.map(c => h('code', c))),
      h('div.row.gap', copyBtn(codes.join('\n'), 'Copy all codes')),
      h('button.btn.btn-primary.btn-block', { style: { marginTop: '14px' }, onclick: onDone }, 'I saved them — continue'));
  };
  step1();
  return forced ? h('div.adm-center', box) : box;
}

/* ── The Control Center frame: navigation + the open section ── */
function mountShell(shell, me, sec, ctx, cleanups) {
  const a = me.admin;
  const can = p => a.permissions.includes(p);
  const go = (id, q) => navigate(`/admin/${id}${q && Object.keys(q).length ? `?${new URLSearchParams(q)}` : ''}`);
  const counts = {};
  const navItems = SECTIONS.filter(s => allowed(s, me)).map(s => h(`button.adm-nav-btn${s.id === sec.id ? '.active' : ''}`, {
    'data-admin-nav': s.id, 'aria-current': s.id === sec.id ? 'page' : null, onclick: () => go(s.id),
  }, raw(icon(s.ic, 19)), h('span', s.label), counts[s.id] = h('span.adm-count.hidden')));
  const content = h('div.adm-content', { 'data-admin-section': sec.id });
  const sess = currentSession();
  const left = h('span.adm-session-left');
  const tick = () => { const m = Math.max(0, Math.round((currentSession()?.expiresAt - Date.now()) / 60e3)); left.textContent = m ? `${m >= 60 ? `${Math.floor(m / 60)}h ` : ''}${m % 60}m left` : 'ending'; };
  tick();
  const timer = setInterval(tick, 30e3);
  cleanups.push(() => clearInterval(timer));
  const closeNav = () => { shell.classList.remove('nav-open'); menuBtn.setAttribute('aria-expanded', 'false'); };
  const menuBtn = h('button.icon-btn.adm-menu-btn', { 'aria-label': 'Open the Control Center menu', 'aria-expanded': 'false', 'data-admin-menu': '1', onclick: () => {
    const open = !shell.classList.contains('nav-open');
    shell.classList.toggle('nav-open', open); menuBtn.setAttribute('aria-expanded', String(open));
  } }, raw(icon('menu', 22)));
  const onKey = e => { if (e.key === 'Escape') closeNav(); };
  document.addEventListener('keydown', onKey);
  cleanups.push(() => document.removeEventListener('keydown', onKey));
  shell.classList.remove('nav-open');
  mount(shell,
    h('div.adm-scrim', { onclick: closeNav }),
    h('aside.adm-side',
      h('a.adm-brand', { href: '#/admin', 'aria-label': 'Control Center home' }, raw(logo(26)), h('span.adm-brand-sub', 'Control Center')),
      h('nav.adm-nav', { 'aria-label': 'Control Center' }, ...navItems),
      h('div.adm-side-foot',
        h('div.adm-me', h('b.truncate', a.name || 'Admin'), h('span', badge(a.label, a.role === 'owner' ? 'gold' : 'blue'))),
        h('a.btn.btn-sm.btn-ghost', { href: '#/home', 'data-admin-exit': '1' }, raw(icon('back', 14)), 'Back to LEGENDS'),
        h('button.btn.btn-sm.btn-ghost', { 'data-admin-signout': '1', onclick: async () => { await endAdminSession(); navigate('/home'); toast('Signed out of the Control Center.'); } }, raw(icon('logout', 14)), 'Sign out of admin'))),
    h('div.adm-main',
      h('header.adm-top',
        menuBtn,
        h('div.grow', h('div.adm-kicker', 'Control Center'), h('h1', sec.label)),
        h('div.adm-session', { title: 'Your admin session' },
          h('span.adm-live-dot'), h('span.adm-session-t', sess?.limited ? 'Limited' : me.mfa.enrolled ? '2FA on' : 'Session'), left),
        h('a.icon-btn.adm-exit', { href: '#/home', 'aria-label': 'Back to LEGENDS' }, raw(icon('close', 20)))),
      content));
  // Pending work shown on the navigation (one cheap read).
  if (can('dashboard.view')) admin('dashboard').then(d => {
    const set = (id, n) => { const el = counts[id]; if (el && typeof n === 'number' && n > 0) { el.textContent = n > 99 ? '99+' : String(n); el.classList.remove('hidden'); } };
    set('moderation', (d.moderation?.pendingReports || 0) + (d.moderation?.openAppeals || 0));
    set('wallets', can('wallets.approve') ? d.moderation?.pendingAdjustments : 0);
    set('live', typeof d.live?.active === 'number' ? d.live.active : 0);
  }).catch(() => {});

  const sctx = { me, can, go, query: ctx.query, params: ctx.params, refresh: () => navigate(`/admin/${sec.id}${ctx.query.toString() ? `?${ctx.query}` : ''}`, { replace: true }) };
  mount(content, loading());
  import(`./admin/${sec.id}.js`).then(async m => {
    if (!content.isConnected) return;
    content.replaceChildren();
    const c = await m.render(content, sctx);
    if (typeof c === 'function') cleanups.push(c);
  }).catch(e => { console.error('[admin] section', e); mount(content, errorBlock(e)); });
}

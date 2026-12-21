/**
 * app.js — LEGENDS bootstrap: shell, navigation, auth gate, routes.
 */
import { h, raw, $ } from './core/dom.js';
import { icon, logo } from './ui/icons.js';
import { store } from './core/store.js';
import { route, setOutlet, setGuard, startRouter, resolve, navigate, currentPath } from './core/router.js';
import { initAuth, needsOnboarding } from './services/auth.js';
import { watchMyGraph } from './services/social.js';
import { watchUnreadCount } from './services/notifications.js';
import { watchUnreadMessages } from './services/messages.js';
import { EMULATOR } from './core/config.js';
import { toast } from './ui/toast.js';

/* ── Routes (lazy-loaded views) ── */
const v = name => () => import(`./views/${name}.js`);
route('/auth', v('auth'), { public: true, bare: true });
route('/auth/:mode', v('auth'), { public: true, bare: true });
route('/onboarding', v('onboarding'), { bare: true, onboarding: true });
route('/home', v('home'), { nav: 'home', immersive: true });
route('/create', v('create'), { nav: 'create' });
route('/create/:kind', v('create'), { nav: 'create' });
route('/go-live', v('go-live'), { nav: 'create', bare: true });
route('/legend', v('legend'), { nav: 'legend' });
route('/legend/:uid', v('legend'), { nav: 'legend' });
route('/legend/:uid/legends', v('connections'), { nav: 'legend' });
route('/edit-profile', v('edit-profile'), { nav: 'legend' });
route('/settings', v('settings'), { nav: 'legend' });
route('/insights', v('insights'), { nav: 'legend' });
route('/live-feed', v('live-feed'), { nav: 'live' });
route('/live/:hostUid', v('live-room'), { nav: 'live', bare: true });
route('/post/:id', v('post'), { nav: 'home' });
route('/search', v('search'), { nav: 'home' });
route('/messages', v('messages'), { nav: null });
route('/messages/:uid', v('chat'), { nav: null });
route('/notifications', v('notifications'), { nav: null });
// Live replays & clips
route('/replay/:id', v('replay'), { nav: 'live' });
route('/clip/:id', v('clip-editor'), { nav: 'live' });
route('/moments', v('moments'), { nav: 'live', immersive: true });
route('/replays', v('replay-manager'), { nav: 'legend' });

/* ── Shell ── */
const NAV = [
  { id: 'home', label: 'Home', icon: 'home', path: '/home' },
  { id: 'create', label: 'Create', icon: 'create', path: '/create' },
  { id: 'legend', label: 'Legend', icon: 'legend', path: '/legend' },
  { id: 'live', label: 'Live Feed', icon: 'live', path: '/live-feed' },
];
const badge = id => h('span.badge.hidden', { id });
const topbar = h('header.topbar',
  h('a', { href: '#/home', 'aria-label': 'LEGENDS home' }, raw(logo(26))),
  h('div.spacer'),
  h('button.icon-btn', { 'aria-label': 'Search', onclick: () => navigate('/search') }, raw(icon('search', 22))),
  h('button.icon-btn', { 'aria-label': 'Messages', 'data-nav': 'messages', onclick: () => navigate('/messages') }, raw(icon('message', 22)), badge('msgBadge')),
  h('button.icon-btn', { 'aria-label': 'Notifications', 'data-nav': 'notifications', onclick: () => navigate('/notifications') }, raw(icon('bell', 22)), badge('notifBadge')));
const nav = h('nav.nav', { 'aria-label': 'Primary' },
  h('div.nav-logo', raw(logo(30).replace('<span class="logo-word">LEGENDS</span>', ''))),
  NAV.map(n => h('button.nav-btn', { 'data-nav': n.id, 'aria-label': n.label, onclick: () => navigate(n.path) }, raw(icon(n.icon, 24)), h('span', n.label))));
const view = h('main.view#view', { tabindex: -1 });
const app = h('div.app#app', topbar, view, nav);
document.body.appendChild(app);
if (EMULATOR) document.body.appendChild(h('div', { style: { position: 'fixed', bottom: '4px', right: '6px', zIndex: 999, fontSize: '10px', color: '#ffc861', opacity: .7, pointerEvents: 'none' } }, 'EMULATOR'));

setOutlet(view);
setGuard((r, path) => {
  const { user } = store.get();
  if (!r.opts.public && !user) return `/auth?next=${encodeURIComponent(path)}`;
  if (user && needsOnboarding() && !r.opts.onboarding && !r.opts.public) return '/onboarding';
  if (user && r.opts.public && !needsOnboarding()) return '/home';
  return null;
});
document.addEventListener('legends:route', e => {
  const r = e.detail.pattern;
  const opts = { bare: ['/auth', '/auth/:mode', '/onboarding', '/go-live', '/live/:hostUid'].includes(r), immersive: r === '/home' || r === '/moments' };
  topbar.classList.toggle('hidden', opts.bare);
  nav.classList.toggle('hidden', ['/auth', '/auth/:mode', '/onboarding'].includes(r));
  app.dataset.immersive = opts.immersive ? '1' : '0';
  const active = r.startsWith('/live') || ['/replay/:id', '/clip/:id', '/moments'].includes(r) ? 'live' : r.startsWith('/legend') || ['/edit-profile', '/settings', '/insights', '/replays'].includes(r) ? 'legend'
    : r.startsWith('/create') || r === '/go-live' ? 'create' : ['/home', '/post/:id', '/search'].includes(r) ? 'home' : null;
  nav.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.nav === active));
  topbar.querySelectorAll('[data-nav]').forEach(b => b.classList.toggle('on', r.startsWith('/' + b.dataset.nav)));
});

/* ── Live badges ── */
let stopBadges = null, stopGraph = null, lastUid = null;
function setBadge(id, n) {
  const el = $('#' + id); if (!el) return;
  el.textContent = n > 99 ? '99+' : String(n); el.classList.toggle('hidden', !n);
}
store.subscribe(s => {
  const uid = s.user?.uid || null;
  if (uid === lastUid) return;
  lastUid = uid;
  stopBadges?.(); stopGraph?.(); stopBadges = stopGraph = null;
  if (!uid) return;
  stopGraph = watchMyGraph(uid);
  const a = watchUnreadCount(uid, n => { store.set({ unread: { ...store.get().unread, notifications: n } }); setBadge('notifBadge', n); });
  const b = watchUnreadMessages(uid, n => { store.set({ unread: { ...store.get().unread, messages: n } }); setBadge('msgBadge', n); });
  stopBadges = () => { a(); b(); };
});

/* ── Live replays: background saving, and replays left unfinished by a crash or closed tab ── */
let replayUid = null;
store.subscribe(s => {
  const uid = s.user && s.profile ? s.user.uid : null;
  if (uid === replayUid) return;
  replayUid = uid;
  if (!uid) return;
  import('./ui/replay-ui.js').then(m => { if (!document.querySelector('[data-replay-saving]')) m.mountSavingIndicator(); }).catch(() => {});
  // A moment after start-up, so it never slows the first screen down.
  setTimeout(() => import('./services/replay-recorder.js').then(R => R.recoverReplays({
    onSaved: n => toast(n === 1 ? 'The replay of your last live was saved (only you can see it). Open it from your Legend File.' : `${n} replays of your lives were saved (only you can see them).`,
      { type: 'success', ms: 7000, action: { label: 'Open', onClick: () => navigate(`/legend/${uid}?tab=replays`) } }),
    onFailed: () => toast('A replay of an earlier live couldn\'t be saved.', { type: 'error', ms: 6000 }),
  })).catch(e => console.warn('[replay] recovery', e.message)), 2500);
});

/* ── Boot: wait for the first auth answer, then route ── */
view.append(h('div.loader', { style: { minHeight: '70vh' } }, h('div.spinner')));
initAuth();
let started = false, lastAuthKey = null;
store.subscribe(s => {
  if (!s.authReady) return;
  const key = `${s.user?.uid || ''}|${needsOnboarding()}`;
  if (!started) { started = true; lastAuthKey = key; startRouter(); return; }
  if (key !== lastAuthKey) {
    lastAuthKey = key;
    const path = currentPath();
    if (!s.user) navigate('/auth', { replace: true });
    else if (needsOnboarding()) navigate('/onboarding', { replace: true });
    else if (path.startsWith('/auth') || path === '/onboarding') {
      const next = new URLSearchParams(location.hash.split('?')[1] || '').get('next');
      navigate(next && next.startsWith('/') && !next.startsWith('/auth') ? next : '/home', { replace: true });
    } else resolve();
  }
});

/* ── PWA service worker (existing sw.js) ── */
if ('serviceWorker' in navigator && !EMULATOR && location.protocol === 'https:') {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

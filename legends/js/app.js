/**
 * app.js — LEGENDS bootstrap: shell, navigation, auth gate, routes.
 */
import { h, raw, $ } from './core/dom.js';
import { icon, logo } from './ui/icons.js';
import { store } from './core/store.js';
import './core/android-app.js'; // first: it reads who opened the page
import { route, setOutlet, setGuard, startRouter, resolve, navigate, currentPath } from './core/router.js';
import { initAuth, needsOnboarding } from './services/auth.js';
import { watchMyGraph } from './services/social.js';
import { watchUnreadCount } from './services/notifications.js';
import { watchUnreadMessages } from './services/messages.js';
import { EMULATOR, PUSH } from './core/config.js';
import { watchTaps, firstPage, iconNumber, pushMemory } from './core/push-open.js';
import { toast } from './ui/toast.js';
import { restrictionOf } from '../shared/admin-roles.js';
import { startPlatform, platform } from './services/platform.js';
import { startLiveAccess } from './services/live-access.js';
import { startPresence, stopPresence, startCheckIns, stopCheckIns, markAnnouncementSeen } from './services/presence.js';
import { dropAdminSession } from './services/admin.js';
import { adaptive } from './core/adaptive.js';
import { watchRealtime } from './services/connection.js';
import { mountNetStatus } from './ui/net-status.js';

/* ── This device and connection: performance mode (core/adaptive.js) ── */
adaptive.get();

/* Which first screen to expect, for index.html's preloading: was this device signed in last time? */
const SIGNED_IN_HINT = 'legends.signedIn';
const setSignedInHint = on => { try { on ? localStorage.setItem(SIGNED_IN_HINT, '1') : localStorage.removeItem(SIGNED_IN_HINT); } catch {} };

/* ── Routes (lazy-loaded views) ── */
const v = name => () => import(`./views/${name}.js`);
route('/auth', v('auth'), { public: true, bare: true });
route('/auth/:mode', v('auth'), { public: true, bare: true });
route('/onboarding', v('onboarding'), { bare: true, onboarding: true });
route('/home', v('home'), { nav: 'home', immersive: true });
route('/global', v('global-feed'), { nav: 'global' });
route('/create', v('create'), { nav: 'create' });
route('/create/:kind', v('create'), { nav: 'create' });
route('/go-live', v('go-live'), { nav: 'create', bare: true });
route('/legend', v('legend'), { nav: 'legend' });
route('/legend/:uid', v('legend'), { nav: 'legend' });
route('/legend/:uid/legends', v('connections'), { nav: 'legend' });
route('/edit-profile', v('edit-profile'), { nav: 'legend' });
route('/settings', v('settings'), { nav: 'legend' });
route('/delete-account', v('delete-account'), { nav: 'legend', restricted: true, onboarding: true }); // for everybody who can sign in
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
// Admin Control Center (the Worker checks the account's role on every request) and account states
route('/admin', v('admin'), { nav: null, admin: true });
route('/admin/:section', v('admin'), { nav: null, admin: true });
route('/restricted', v('restricted'), { bare: true, restricted: true });
route('/maintenance', v('maintenance'), { bare: true, maintenance: true });

/* ── Shell ── */
const NAV = [
  { id: 'home', label: 'Home', icon: 'home', path: '/home' },
  { id: 'global', label: 'Global', icon: 'globe', path: '/global' },
  { id: 'create', label: 'Create', icon: 'create', path: '/create' },
  { id: 'legend', label: 'Legend', icon: 'legend', path: '/legend' },
  { id: 'live', label: 'Live Feed', icon: 'live', path: '/live-feed' },
];
const badge = id => h('span.badge.hidden', { id });
const searchBtn = h('button.icon-btn', { 'aria-label': 'Search', onclick: () => navigate('/search') }, raw(icon('search', 22)));
const topbar = h('header.topbar',
  h('a', { href: '#/home', 'aria-label': 'LEGENDS home' }, raw(logo(30))),
  h('div.spacer'),
  searchBtn,
  h('button.icon-btn', { 'aria-label': 'Messages', 'data-nav': 'messages', onclick: () => navigate('/messages') }, raw(icon('message', 22)), badge('msgBadge')),
  h('button.icon-btn', { 'aria-label': 'Notifications', 'data-nav': 'notifications', onclick: () => navigate('/notifications') }, raw(icon('bell', 22)), badge('notifBadge')));
const nav = h('nav.nav', { 'aria-label': 'Primary' },
  h('div.nav-logo', raw(logo(44, { word: false }))),
  NAV.map(n => h('button.nav-btn', { 'data-nav': n.id, 'aria-label': n.label, onclick: () => navigate(n.path) }, raw(icon(n.icon, 24)), h('span', n.label))));
const view = h('main.view#view', { tabindex: -1 });
const annBar = h('div.ann-bar.hidden', { 'data-announcements': '1', role: 'region', 'aria-label': 'Announcements' });
const app = h('div.app#app', topbar, annBar, view, nav);
document.body.appendChild(app);
if (EMULATOR) document.body.appendChild(h('div', { style: { position: 'fixed', bottom: '4px', right: '6px', zIndex: 999, fontSize: '10px', color: '#ffc861', opacity: .7, pointerEvents: 'none' } }, 'EMULATOR'));

setOutlet(view);
/* Signed in, but the Legend File can't be loaded yet (offline, nothing cached): say so until it
   arrives. The router replaces this with the first screen. */
const waitingCard = h('div.page', { 'data-connecting': '1', style: { textAlign: 'center', paddingTop: '22vh' } },
  h('div.spinner', { style: { margin: '0 auto 14px' } }), h('div', { style: { fontWeight: 800, fontSize: '18px' } }, 'Connecting to LEGENDS…'),
  h('p.muted', { style: { marginTop: '6px' } }, 'Your Legend File opens as soon as there\'s a connection.'));
store.subscribe(s => {
  if (s.profilePending && !s.authReady && !waitingCard.isConnected) view.replaceChildren(waitingCard); // in place of the start-up spinner
  else if (s.authReady && waitingCard.isConnected) waitingCard.remove();
});
/** Suspended or banned: the security rules refuse what they can't do; the app shows why. */
const accountBlocked = () => restrictionOf(store.get().profile).blocked;
/** Maintenance mode is for everyone but admins (the admin role comes with the daily check-in). */
const maintenanceFor = () => platform.get().features?.maintenance === true && !store.get().admin;
setGuard((r, path) => {
  const { user } = store.get();
  if (!r.opts.public && !user) return `/auth?next=${encodeURIComponent(path)}`;
  if (user && accountBlocked() && !r.opts.restricted) return '/restricted';
  if (user && needsOnboarding() && !r.opts.onboarding && !r.opts.public && !r.opts.restricted) return '/onboarding';
  if (user && r.opts.public && !needsOnboarding()) return '/home';
  if (user && maintenanceFor() && !r.opts.maintenance && !r.opts.restricted && !r.opts.admin && !r.opts.public) return '/maintenance';
  if (r.opts.maintenance && !maintenanceFor()) return '/home';
  return null;
});
document.addEventListener('legends:route', e => {
  const r = e.detail.pattern;
  const adminRoute = r === '/admin' || r === '/admin/:section';
  const opts = { bare: ['/auth', '/auth/:mode', '/onboarding', '/go-live', '/live/:hostUid', '/restricted', '/maintenance'].includes(r) || adminRoute, immersive: r === '/home' || r === '/moments' };
  topbar.classList.toggle('hidden', opts.bare);
  nav.classList.toggle('hidden', ['/auth', '/auth/:mode', '/onboarding', '/restricted', '/maintenance'].includes(r) || adminRoute);
  annRoute = !opts.bare; stripRoute = ['/home', '/live-feed', '/messages'].includes(r);
  updateRoute = ['/home', '/global', '/live-feed', '/messages', '/notifications', '/legend', '/legend/:uid', '/search', '/settings'].includes(r); // nothing half-written to lose
  document.body.dataset.bare = opts.bare ? '1' : '0';
  paintAnnouncements();
  app.dataset.immersive = opts.immersive ? '1' : '0';
  const active = r.startsWith('/live') || ['/replay/:id', '/clip/:id', '/moments'].includes(r) ? 'live' : r.startsWith('/legend') || ['/edit-profile', '/settings', '/delete-account', '/insights', '/replays'].includes(r) ? 'legend'
    : r.startsWith('/create') || r === '/go-live' ? 'create' : ['/home', '/post/:id', '/search'].includes(r) ? 'home' : r === '/global' ? 'global' : null;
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
  watchRealtime(!!uid);
  if (store.get().authReady) setSignedInHint(!!uid);
  if (!uid) { stopCheckIns(); stopPresence(); dropAdminSession(); iconNumber(0); return; }
  // Online presence and the daily check-in (activity counts, the admin role, announcements).
  startPresence(uid);
  startCheckIns();
  stopGraph = watchMyGraph(uid);
  const a = watchUnreadCount(uid, n => { store.set({ unread: { ...store.get().unread, notifications: n } }); setBadge('notifBadge', n); iconNumber(n); });
  const b = watchUnreadMessages(uid, n => { store.set({ unread: { ...store.get().unread, messages: n } }); setBadge('msgBadge', n); });
  stopBadges = () => { a(); b(); };
});

/* ── Live replays: background saving, and replays left unfinished by a crash or closed tab.
   Both load the recorder, so they wait until the first screen is up and the browser is idle:
   they never compete with the first screen for the connection. ── */
const firstScreen = new Promise(r => {
  document.addEventListener('legends:route', r, { once: true });
  setTimeout(r, 15000); // a first screen that never finishes doesn't hold these back for good
});
const afterFirstScreen = fn => firstScreen.then(() => setTimeout(() =>
  (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: 3000 }) : fn()), 2000));
let replayUid = null;
store.subscribe(s => {
  const uid = s.user && s.profile ? s.user.uid : null;
  if (uid === replayUid) return;
  replayUid = uid;
  if (!uid) return;
  afterFirstScreen(() => {
    if (store.get().user?.uid !== uid) return;
    import('./ui/replay-ui.js').then(m => { if (!document.querySelector('[data-replay-saving]')) m.mountSavingIndicator(); }).catch(() => {});
    import('./services/replay-recorder.js').then(R => R.recoverReplays({
      onSaved: n => toast(n === 1 ? 'The replay of your last live was saved (only you can see it). Open it from your Legend File.' : `${n} replays of your lives were saved (only you can see them).`,
        { type: 'success', ms: 7000, action: { label: 'Open', onClick: () => navigate(`/legend/${uid}?tab=replays`) } }),
      onFailed: () => toast('A replay of an earlier live couldn\'t be saved.', { type: 'error', ms: 6000 }),
    })).catch(e => console.warn('[replay] recovery', e.message));
  });
});

/* ── Notifications on this phone or computer (ui/push-ui.js): after the first screen, for the Legend who
   is signed in. Signed out, a browser that still got somebody's notifications stops getting them. ── */
let pushFor = null, stopPush = null, pushStrip = null;
if (PUSH) store.subscribe(s => {
  if (!s.authReady) return;
  const uid = s.user && s.profile?.usernameLower ? s.user.uid : null; // not before the Legend name is claimed
  if (uid === pushFor) return;
  pushFor = uid; stopPush?.(); stopPush = null;
  afterFirstScreen(() => {
    if (pushFor !== uid) return;
    if (uid) import('./ui/push-ui.js').then(m => { if (pushFor === uid) stopPush = m.startPush({ strip: el => { pushStrip = el; paintAnnouncements(); } }); }).catch(e => console.warn('[push]', e.message));
    else if (!store.get().user && pushMemory().here) import('./services/push.js').then(P => P.syncPush()).catch(() => {});
  });
});

/* ── Admin button: only for accounts the Worker names as admins (the Worker checks every request) ── */
let adminBtn = null;
store.subscribe(s => {
  if (s.admin && !adminBtn) {
    adminBtn = h('button.admin-btn', { 'aria-label': 'Admin Control Center', 'data-admin-button': '1', 'data-nav': 'admin', onclick: () => navigate('/admin') }, raw(icon('shield', 16)), h('span', 'Admin'));
    topbar.insertBefore(adminBtn, searchBtn);
  } else if (!s.admin && adminBtn) { adminBtn.remove(); adminBtn = null; }
});

/* ── Platform announcements (from the check-in), shown until dismissed ── */
let annRoute = false, stripRoute = false, updateRoute = false, updateStrip = null;
const ANN_HIDDEN = 'legends.annDismissed', ANN_SEEN = 'legends.annSeen';
const readSet = k => { try { return new Set(JSON.parse(localStorage.getItem(k) || '[]')); } catch { return new Set(); } };
const writeSet = (k, set) => { try { localStorage.setItem(k, JSON.stringify([...set].slice(-100))); } catch {} };
function paintAnnouncements() {
  const hidden = readSet(ANN_HIDDEN);
  const list = (store.get().announcements || []).filter(a => a && a.id && !hidden.has(a.id)).slice(0, 2);
  const first = updateStrip && updateRoute ? [updateStrip] : []; // a new version to refresh to (ui/update-ready.js)
  const strip = pushStrip && stripRoute && list.length + first.length < 2 ? [pushStrip] : []; // the offer to turn notifications on
  const any = annRoute && first.length + list.length + strip.length > 0;
  annBar.classList.toggle('hidden', !any);
  if (!any) { annBar.replaceChildren(); return; }
  const seen = readSet(ANN_SEEN);
  annBar.replaceChildren(...first, ...list.map(a => {
    if (!seen.has(a.id)) { seen.add(a.id); markAnnouncementSeen(a.id); }
    const level = ['info', 'success', 'warning', 'critical'].includes(a.level) ? a.level : 'info';
    const link = typeof a.link === 'string' && (a.link.startsWith('#/') || a.link.startsWith('https://')) ? a.link : null;
    return h(`div.ann.ann-${level}`, { 'data-announcement': a.id },
      h('span.ann-ico', raw(icon(level === 'critical' || level === 'warning' ? 'flag' : level === 'success' ? 'check' : 'bell', 16))),
      h('div.ann-t', h('b', a.title), a.body ? h('p', a.body) : null,
        link ? h('a.ann-link', link.startsWith('#/') ? { href: link } : { href: link, target: '_blank', rel: 'noopener noreferrer' }, 'Open') : null),
      h('button.icon-btn.ann-x', { 'aria-label': 'Dismiss announcement', onclick: () => { hidden.add(a.id); writeSet(ANN_HIDDEN, hidden); paintAnnouncements(); } }, raw(icon('close', 16))));
  }), ...strip);
  writeSet(ANN_SEEN, seen);
}
let lastAnn = null;
store.subscribe(s => { if (s.announcements !== lastAnn) { lastAnn = s.announcements; paintAnnouncements(); } });

/* ── Boot: wait for the first auth answer, then route ── */
view.append(h('div.loader', { style: { minHeight: '70vh' } }, h('div.spinner')));
watchTaps(); // before the router listens: a tapped notification opens its page
initAuth();
let started = false, lastAuthKey = null;
// What the route guard last decided on: restricted account | maintenance mode (see gateCheck).
let gateKey = null;
/** The page somebody asked for before signing in. Kept here: a profile still on its way takes them past /onboarding first. */
let wanted = '';
const gateNow = () => `${accountBlocked()}|${maintenanceFor()}`;
store.subscribe(s => {
  if (!s.authReady) return;
  const key = `${s.user?.uid || ''}|${needsOnboarding()}`;
  if (!started) { started = true; lastAuthKey = key; gateKey = gateNow(); setSignedInHint(!!s.user); firstPage(); startRouter(); return; }
  if (key !== lastAuthKey) {
    lastAuthKey = key;
    gateKey = gateNow();
    const path = currentPath();
    if (path.startsWith('/auth')) wanted = new URLSearchParams(location.hash.split('?')[1] || '').get('next') || '';
    if (!s.user) { wanted = ''; navigate('/auth', { replace: true }); }
    else if (needsOnboarding()) navigate('/onboarding', { replace: true });
    else if (path.startsWith('/auth') || path === '/onboarding') {
      const next = wanted; wanted = '';
      navigate(next.startsWith('/') && !next.startsWith('/auth') ? next : '/home', { replace: true });
    } else resolve();
  }
});

/* ── Account restrictions and maintenance mode: re-check the open page when either changes ── */
const gateCheck = () => {
  if (!started || !store.get().user) return;
  const key = gateNow();
  if (key === gateKey) return;
  gateKey = key;
  const path = currentPath();
  if (!accountBlocked() && path === '/restricted' && !location.hash.includes('type=live')) navigate('/home', { replace: true });
  else if (!maintenanceFor() && path === '/maintenance') navigate('/home', { replace: true });
  else resolve();
};
store.subscribe(gateCheck);
platform.subscribe(gateCheck);
startPlatform();
startLiveAccess();

/* ── Connection pill: offline, reconnecting, weak (ui/net-status.js) ── */
mountNetStatus();

/* ── PWA service worker (existing sw.js). Registered once the first screen is up and the browser
   is idle: installing it downloads the offline copy of the app, which shouldn't compete with
   the first screen on a slow connection. It also shows the notifications (PUSH: not in emulator runs
   that don't ask for them). ── */
if ('serviceWorker' in navigator && PUSH && (EMULATOR || location.protocol === 'https:')) {
  afterFirstScreen(() => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
    import('./ui/update-ready.js').then(m => m.startUpdates({ strip: el => { updateStrip = el; paintAnnouncements(); } })).catch(e => console.warn('[update]', e.message));
  });
}

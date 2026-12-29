/** Settings — account, privacy, security, blocked Legends, sign out. */
import { h, raw, mount } from '../core/dom.js';
import { icon } from '../ui/icons.js';
import { store } from '../core/store.js';
import { navigate } from '../core/router.js';
import { updateMyProfile } from '../services/users.js';
import { logout, changePassword, resetPassword, getPrivateAccount } from '../services/auth.js';
import { listBlocked, unblock } from '../services/social.js';
import { pageHeader, toggle, userRow, loader, empty } from '../ui/components.js';
import { openSheet, confirmSheet } from '../ui/sheet.js';
import { toast, errMsg } from '../ui/toast.js';
import { replaySettingsRows } from '../ui/replay-ui.js';
import { problemSheet } from '../ui/problem-sheet.js';
import { pushSettings } from '../ui/push-ui.js';
import { restrictionOf } from '../../shared/admin-roles.js';
import { adaptive, CHOICES, MODE_LABELS, QUALITY_LABELS } from '../core/adaptive.js';

export async function render(root, { query }) {
  const p = store.get().profile, user = store.get().user;
  const priv = await getPrivateAccount(user.uid).catch(() => ({}));
  const row = (ic, title, sub, right, onclick) => h('div.set-row', { onclick, role: onclick ? 'button' : null },
    raw(icon(ic, 20)), h('div.grow', h('div', title), sub ? h('div', sub) : null), right || (onclick ? raw(icon('back', 16, 'flip-x')) : null));
  const dmSel = h('select.select', { style: { width: 'auto' }, onclick: e => e.stopPropagation(), onchange: async e => {
    try { await updateMyProfile(user.uid, { dmPolicy: e.target.value }); toast('Message settings saved.'); } catch (x) { toast(errMsg(x), { type: 'error' }); }
  } }, [['everyone', 'Everyone'], ['legends', 'Legends I follow'], ['nobody', 'Nobody']].map(([v, l]) => h('option', { value: v, selected: (p.dmPolicy || 'everyone') === v }, l)));

  /* Performance & data (core/adaptive.js): the mode, and the connection as the browser reports it. */
  const modeSel = h('select.select', { style: { width: 'auto' }, 'data-perf-mode': '1', 'aria-label': 'Performance mode', onclick: e => e.stopPropagation(),
    onchange: e => { adaptive.setChoice(e.target.value); toast(e.target.value === 'auto' ? 'Performance mode: Automatic.' : `Performance mode: ${MODE_LABELS[e.target.value]}.`); } },
  CHOICES.map(c => h('option', { value: c }, c === 'auto' ? 'Automatic (recommended)' : MODE_LABELS[c])));
  const modeSub = h('div', { 'data-perf-sub': '1' }), netSub = h('div', { 'data-net-sub': '1' });
  const why = a => a.quality === 'offline' ? 'offline, so it stays as it was' : a.net.saveData ? 'Save-Data is on' : a.device.reducedData ? 'reduced data is on' : a.quality === 'weak' ? 'slow connection'
    : a.mode === 'high' ? 'fast connection, capable device' : a.quality === 'unknown' ? 'this browser doesn\'t report connection speed' : 'connection is fine';
  const paintPerf = () => {
    const a = adaptive.get();
    modeSel.value = a.choice;
    modeSub.textContent = a.choice === 'auto' ? `Now ${a.label} · ${why(a)}${a.light ? ' · lighter video for this phone' : ''}` : {
      high: 'Prepares more of the feed ahead of time',
      balanced: 'The everyday setting',
      saver: 'Less downloaded ahead, smaller photos where available, lower-quality live video, no decorative animations',
    }[a.mode];
    const n = a.net;
    netSub.textContent = !n.online ? 'Offline'
      : n.supported && n.effectiveType ? `${QUALITY_LABELS[a.quality]}${n.downlink ? ` · about ${n.downlink >= 10 ? '10+' : n.downlink} Mbps` : ''}${n.rtt ? `, ${n.rtt} ms` : ''} (your browser's estimate)`
      : 'This browser doesn\'t report connection speed';
  };
  paintPerf();
  const offPerf = adaptive.subscribe(paintPerf);
  const push = pushSettings();

  const isPasswordUser = user.providerData.some(x => x.providerId === 'password');
  root.append(h('div.page',
    pageHeader('Settings', { back: true }),
    h('div.label', 'Account'),
    h('div.set-group',
      row('legend', 'Edit Legend File', 'Name, picture, cover, bio', null, () => navigate('/edit-profile')),
      row('message', 'Email', user.email || priv.email || 'Not set'),
      isPasswordUser ? row('lock', 'Change password', 'Requires your current password', null, passwordSheet) : null,
      row('shield', 'Send password reset email', user.email, null, async () => {
        try { await resetPassword(user.email); toast('Reset email sent.'); } catch (x) { toast(errMsg(x), { type: 'error' }); }
      })),
    h('div.label', { id: 'setNotifications' }, 'Notifications'),
    push.el,
    h('div.label', 'Privacy'),
    h('div.set-group',
      row('lock', 'Private Legend File', 'New posts are shared with your Legends (followers) only, and only they see your post grid and lists', toggle(!!p.isPrivate, async v => {
        try { await updateMyProfile(user.uid, { isPrivate: v }); toast(v ? 'Your Legend File is now private. New posts default to Legends only.' : 'Your Legend File is now public.'); }
        catch (x) { toast(errMsg(x), { type: 'error' }); }
      }, 'Private account')),
      h('div', { 'data-show-online': '1' }, row('dot', 'Show when I\'m online', 'Only to Legends you follow who follow you back', toggle(!p.hideOnline, async v => {
        try { await updateMyProfile(user.uid, { hideOnline: !v }); toast(v ? 'Your friends can see when you\'re online.' : 'Nobody can see when you\'re online.'); }
        catch (x) { toast(errMsg(x), { type: 'error' }); }
      }, 'Show when I\'m online'))),
      row('message', 'Who can message you', null, dmSel),
      row('block', 'Blocked Legends', 'Manage who you\'ve blocked', null, blockedSheet)),
    h('div.label', 'Creator'),
    h('div.set-group',
      row('chart', 'Insights', 'Flames, Daily Flames and gifts', null, () => navigate('/insights')),
      row('gift', 'Creator earnings', 'Your share of gifts as a host and as a guest', null, () => navigate('/insights?tab=earnings')),
      row('coin', 'Gifts & coins', 'Wallet and gift history', null, () => navigate('/insights?tab=gifts'))),
    h('div.label', 'Performance & data'),
    h('div.set-group', { 'data-perf-settings': '1' },
      h('div.set-row', raw(icon('bolt', 20)), h('div.grow', h('div', 'Performance mode'), modeSub), modeSel),
      h('div.set-row', raw(icon('signal', 20)), h('div.grow', h('div', 'Connection'), netSub)),
      h('p.tiny.muted', { style: { margin: '8px 4px 0' } }, 'Automatic picks Data saver when Save-Data is on or the connection is slow, and High performance on a fast connection and a capable device. Your choice is kept on this device.')),
    h('div.label', 'Live replays & clips'),
    h('div.set-group', { 'data-replay-settings': '1' },
      ...replaySettingsRows(),
      row('film', 'Replays & clips', 'Your replays, clip requests to approve, clips of your lives', null, () => navigate('/replays'))),
    // Only for accounts the Worker names as admins (it checks the role on every admin request).
    store.get().admin ? h('div.label', 'Administration') : null,
    store.get().admin ? h('div.set-group', { 'data-admin-settings': '1' },
      row('shield', 'Admin Control Center', `${store.get().admin.label} access`, null, () => navigate('/admin'))) : null,
    restrictionOf(p).live ? h('div.label', 'Account status') : null,
    restrictionOf(p).live ? h('div.set-group', row('live', 'Live restriction', 'See why and appeal', null, () => navigate('/restricted?type=live'))) : null,
    h('div.label', 'Help'),
    h('div.set-group', h('div', { 'data-report-problem': '1' }, row('alert', 'Report a problem', 'Something not working? Tell us', null, () => problemSheet()))),
    h('div.label', 'About LEGENDS'),
    h('div.set-group', { 'data-legal': '1' },
      ...[['Privacy Policy', 'privacy.html'], ['Terms & community guidelines', 'terms.html'], ['Child safety', 'child-safety.html']]
        .map(([t, to]) => row('shield', t, null, null, () => { location.href = to; }))),
    h('div.label', 'Session'),
    h('div.set-group',
      row('logout', 'Sign out', 'You can sign back in anytime', null, async () => {
        if (await confirmSheet({ title: 'Sign out of LEGENDS?', message: 'You\'ll need your email and password (or Google) to sign back in.', confirm: 'Sign out' })) await logout();
      }),
      row('trash', 'Delete account', 'What is deleted, and how to ask for it', null, () => navigate('/delete-account'))),
    h('p.tiny.muted', { style: { textAlign: 'center' } }, 'LEGENDS · built on the Shadow Nexus Wave platform')));
  // In the next frame: only then is the top bar in its place (it floats over the Home page).
  if (query.get('show') === 'notifications') requestAnimationFrame(() => document.getElementById('setNotifications')?.scrollIntoView());
  return () => { offPerf(); push.stop(); }; // the router calls it on leaving Settings

  function passwordSheet() {
    const cur = h('input.input', { type: 'password', autocomplete: 'current-password' });
    const nw = h('input.input', { type: 'password', autocomplete: 'new-password' });
    const err = h('div.error-text');
    const s = openSheet({ title: 'Change password', content: [h('label.field', h('span', 'Current password'), cur), h('label.field', h('span', 'New password'), nw, h('div.hint', 'At least 8 characters with a letter and a number.')), err,
      h('button.btn.btn-primary.btn-block', { onclick: async e => {
        e.target.disabled = true; err.textContent = '';
        try { await changePassword(cur.value, nw.value); toast('Password changed.', { type: 'success' }); s.close(); }
        catch (x) { err.textContent = errMsg(x); e.target.disabled = false; }
      } }, 'Update password')] });
  }
  async function blockedSheet() {
    const list = h('div.list', loader());
    openSheet({ title: 'Blocked Legends', content: list });
    const users = await listBlocked(user.uid).catch(() => []);
    mount(list, ...(users.length ? users.map(u => userRow(u, { onClick: () => {}, action: h('button.btn.btn-xs', { onclick: async e => { await unblock(u.uid); e.target.closest('.list-item').remove(); toast('Unblocked.'); } }, 'Unblock') })) : [empty({ icon: 'block', title: 'No one blocked' })]));
  }
}

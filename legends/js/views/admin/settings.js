/** Platform settings: features, application settings, admin roles and the admin security policy. */
import { h, raw, mount } from '../../core/dom.js';
import { icon } from '../../ui/icons.js';
import { admin } from '../../services/admin.js';
import { panel, table, badge, userChip, load, dateTime, words, tabs, actionBtn, formSheet, searchInput, emptyBlock } from '../../ui/admin/kit.js';
import { ROLES, ROLE_PERMISSIONS, PERMISSIONS, OWNER_ONLY } from '../../../shared/admin-roles.js';
import * as act from '../../ui/admin/actions.js';
import { liveAccessView } from '../../ui/admin/live-access.js';
import { toast } from '../../ui/toast.js';
import { GIFTING_OPEN } from '../../../shared/gift-catalog.js';

const FEATURES = [
  ['live', 'Going live', 'Legends can start livestreams.'],
  ['battles', 'Battles', 'Hosts can start battles (scored by taps only).'],
  ['gifts', 'Gifts', GIFTING_OPEN ? 'Viewers can send gifts.' : 'Gifting isn\'t open yet ("coming soon"), so gifts stay off even when this is on.'],
  ['dailyFlame', 'Daily Flame', 'The Daily Flame streaks and rewards.'],
  ['uploads', 'Posting & uploads', 'Legends can create new posts (photos, videos and text). Live replays and clips are not affected.'],
  ['registrations', 'New sign-ups', 'New accounts can claim a Legend name.'],
  ['maintenance', 'Maintenance mode', 'Everyone except admins sees a maintenance screen.'],
];

export async function render(el, { can, query, me }) {
  const TABS = [can('settings.manage') ? ['features', 'Features'] : null, can('settings.manage') ? ['access', 'Going live'] : null, can('settings.manage') ? ['app', 'Application'] : null,
    can('roles.manage') ? ['roles', 'Admin roles'] : null, can('security.manage') ? ['security', 'Admin security'] : null, ['reference', 'Role reference']].filter(Boolean);
  let tab = TABS.some(t => t[0] === query.get('tab')) ? query.get('tab') : TABS[0][0];
  const head = h('div'), box = h('div');
  const paint = () => { mount(head, tabs(TABS, tab, t => { tab = t; paint(); })); mount(box, view(tab, me)); };
  el.append(head, box);
  paint();
}
function view(tab, me) {
  if (tab === 'roles') return roles(me);
  if (tab === 'reference') return reference();
  if (tab === 'access') return liveAccessView();
  const box = h('div');
  load(box, () => admin('settings/get'), d => (tab === 'features' ? features(d) : tab === 'app' ? appSettings(d) : security(d)));
  return box;
}
const saveSection = (section, values) => formSheet({
  title: 'Save settings', submit: 'Save', tone: 'primary', confirm: { expect: 'SAVE' },
  intro: 'This applies to every Legend at once. It is recorded in the audit log.',
  onSubmit: v => admin('settings/save', { section, values, confirm: v.confirm }),
});

function features(d) {
  const state = { ...d.features };
  const msg = h('textarea.textarea', { rows: 2, maxlength: 300, placeholder: 'Shown on the maintenance screen (optional)' }, d.maintenanceMessage || '');
  const rows = FEATURES.map(([k, label, desc]) => {
    const input = h('input', { type: 'checkbox', checked: !!state[k], 'data-feature': k, onchange: e => { state[k] = e.target.checked; } });
    return h('label.adm-switch-row', h('div.grow', h('b', label), h('p.small.muted', desc)), h('span.switch', input, h('span')),
      k === 'maintenance' ? null : null);
  });
  return panel({ title: 'Features', sub: 'Turn parts of LEGENDS on or off for everyone. The server and the security rules enforce these, not just the app.', id: 'features' },
    h('div.adm-switches', ...rows),
    h('label.field', h('span', 'Maintenance message'), msg),
    h('div.adm-actions', actionBtn('Save features', async () => {
      const changed = Object.fromEntries(Object.entries(state).filter(([k, v]) => v !== d.features[k]));
      if (msg.value.trim() !== (d.maintenanceMessage || '')) changed.maintenanceMessage = msg.value.trim();
      if (!Object.keys(changed).length) return toast('Nothing changed.');
      if (await saveSection('features', changed)) { toast('Features saved.', { type: 'success' }); Object.assign(d.features, state); d.maintenanceMessage = msg.value.trim(); }
    }, { tone: 'primary', small: false, id: 'save-features' })),
    d.updatedAt ? h('p.tiny.muted', `Last changed ${dateTime(d.updatedAt)}`) : null);
}
function appSettings(d) {
  const len = h('select.select', { 'data-setting': 'defaultBattleSeconds' }, ...[[60, '1 minute'], [180, '3 minutes'], [300, '5 minutes']].map(([v, l]) => h('option', { value: v, selected: d.app.defaultBattleSeconds === v }, l)));
  const test = h('input', { type: 'checkbox', checked: d.app.testCoinsEnabled, 'data-setting': 'testCoinsEnabled' });
  return h('div.col.gap', panel({ title: 'Application', id: 'app-settings' },
    h('label.field', h('span', 'Default battle length'), len, h('div.hint', 'The length the battle setup starts on. Hosts can still choose 1, 3 or 5 minutes.')),
    h('label.adm-switch-row', h('div.grow', h('b', 'TEST coins'), h('p.small.muted', 'Accounts granted unlimited TEST coins can send free TEST gifts (no real coins move).')), h('span.switch', test, h('span'))),
    h('div.adm-actions', actionBtn('Save application settings', async () => {
      const values = {};
      if (Number(len.value) !== d.app.defaultBattleSeconds) values.defaultBattleSeconds = Number(len.value);
      if (test.checked !== d.app.testCoinsEnabled) values.testCoinsEnabled = test.checked;
      if (!Object.keys(values).length) return toast('Nothing changed.');
      if (await saveSection('app', values)) { toast('Application settings saved.', { type: 'success' }); Object.assign(d.app, values); }
    }, { tone: 'primary', small: false, id: 'save-app' }))), liveVideo(d));
}
/** Live video through Cloudflare: off, a try-out for named Legends, or everybody. */
function liveVideo(d) {
  const now = d.liveVideo;
  if (!now) return null; // an older Worker
  const names = h('input.input', { value: now.names.map(n => `@${n}`).join(', '), placeholder: '@username', autocapitalize: 'none', autocomplete: 'off', 'data-setting': 'videoHosts' });
  const who = h('label.field', h('span', 'Whose lives to try it on'), names, h('div.hint', 'Up to 5 usernames, with commas between them.'));
  const mode = h('select.select', { 'data-setting': 'videoMode', onchange: () => paint() }, ...[['off', 'Off'], ['test', 'Try it on some lives'], ['on', 'On for every live']].map(([v, l]) => h('option', { value: v, selected: now.mode === v }, l)));
  const paint = () => who.classList.toggle('hidden', mode.value !== 'test');
  paint();
  return panel({ title: 'Live video through Cloudflare', id: 'live-video', sub: `Off: video goes from phone to phone, for up to 12 viewers. On: up to ${now.limit} viewers, and 9 boxes on stage instead of 6. Cloudflare charges for what viewers watch once the free monthly amount is used up.` },
    now.ready ? null : h('p.small', { 'data-video-keys': 'missing' }, 'The secret REALTIME_APP_SECRET isn\'t on the server yet, so nothing changes until it is.'),
    h('label.field', h('span', 'Use it for'), mode), who,
    h('p.small.muted', 'Turning it on also moves lives that are already running, within a few seconds. Turning it off also moves the viewers of a running live back to phone to phone when they next connect.'),
    h('div.adm-actions', actionBtn('Save live video', async () => {
      const values = { mode: mode.value, names: names.value.split(/[\s,]+/).filter(Boolean) };
      if (values.mode === 'test' && !values.names.length) return toast('Add at least one username to try it on.', { type: 'error' });
      if (await saveSection('liveVideo', values)) { toast('Live video saved.', { type: 'success' }); Object.assign(now, values); }
    }, { tone: 'primary', small: false, id: 'save-video' })));
}
function security(d) {
  const s = d.security;
  if (!s) return emptyBlock('Only the owner manages the admin security policy.', 'lock');
  const req = h('input', { type: 'checkbox', checked: s.require2fa, 'data-setting': 'require2fa' });
  const idle = h('input.input', { type: 'number', min: 5, max: 240, value: s.idleMinutes, 'data-setting': 'idleMinutes' });
  const max = h('input.input', { type: 'number', min: 1, max: 24, value: s.maxHours, 'data-setting': 'maxHours' });
  return panel({ title: 'Admin security', sub: 'Applies to every admin session. Sessions already open keep their timeouts until they end.', id: 'security-policy' },
    h('label.adm-switch-row', h('div.grow', h('b', 'Require two-factor sign-in'), h('p.small.muted', 'Admins without it can only set it up. Turn on your own first.')), h('span.switch', req, h('span'))),
    h('div.adm-grid2', h('label.field', h('span', 'Sign out after inactivity (minutes)'), idle), h('label.field', h('span', 'Longest session (hours)'), max)),
    h('div.adm-actions', actionBtn('Save security policy', async () => {
      const values = { require2fa: req.checked, idleMinutes: Number(idle.value), maxHours: Number(max.value) };
      if (await saveSection('security', values)) toast('Security policy saved.', { type: 'success' });
    }, { tone: 'primary', small: false, id: 'save-security' })));
}

function roles(me) {
  const box = h('div'), find = h('div');
  const run = () => load(box, () => admin('roles/list'), d => table({ rows: d.roles, rowId: r => r.uid, empty: 'No admins yet.', columns: [
    { label: 'Admin', cell: r => userChip({ uid: r.uid, displayName: r.name, username: r.username, avatar: r.avatar }) },
    { label: 'Role', cell: r => badge(r.label, r.role === 'owner' ? 'gold' : 'blue') },
    { label: 'Permissions', cell: r => (r.role === 'owner' ? 'Everything' : `${r.permissions.length}${r.custom ? ' (custom)' : ''}`) },
    { label: '2FA', cell: r => (r.twoFactor ? badge('On', 'green') : badge('Off', 'orange')) },
    { label: 'Granted by', cell: r => r.grantedBy },
    { label: '', cell: r => (r.role === 'owner' || r.uid === me.admin.uid ? h('small.muted', r.role === 'owner' ? 'Permanent owner' : 'You') : h('div.adm-actions',
      actionBtn('Change', () => act.setRole({ uid: r.uid, username: r.username, displayName: r.name }, r).then(x => x && run()), { id: `role-change-${r.uid}` }),
      actionBtn('Remove', () => act.removeRole({ uid: r.uid, username: r.username, displayName: r.name }).then(x => x && run()), { tone: 'danger', id: `role-remove-${r.uid}` }))) },
  ] }));
  run();
  return h('div.adm-stack',
    panel({ title: 'Admins', sub: 'Only the owner can grant or change roles. Nobody can change their own.', id: 'roles' }, box),
    panel({ title: 'Add an admin', sub: 'Find the Legend, then pick a role.', id: 'role-add' },
      searchInput({ placeholder: '@name or email', id: 'role-find', onSearch: q => load(find, () => admin('users/search', { q }), d => table({ rows: d.users, rowId: u => u.uid, empty: 'No match.', columns: [
        { label: 'Legend', cell: u => userChip(u) },
        { label: '', cell: u => (u.adminRole ? badge(words(u.adminRole), 'gold') : actionBtn('Make admin', () => act.setRole(u).then(x => x && run()), { tone: 'primary', id: `make-admin-${u.uid}` })) },
      ] })) }), find));
}
function reference() {
  const label = id => [...PERMISSIONS, ...OWNER_ONLY].find(p => p.id === id)?.label || id;
  return panel({ title: 'Roles', sub: 'What each role can do. A Super Admin\'s permissions are chosen by the owner.', id: 'role-reference' },
    h('div.adm-roles', ...Object.entries(ROLES).map(([id, r]) => h('div.adm-role', { 'data-role': id },
      h('div.adm-role-head', badge(r.label, id === 'owner' ? 'gold' : 'blue'), h('span.small.muted', r.desc)),
      h('ul', ...(ROLE_PERMISSIONS[id] || []).map(p => h('li', raw(icon('check', 12)), label(p))))))));
}

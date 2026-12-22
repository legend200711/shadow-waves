/** My security: two-factor sign-in, recovery codes and admin sessions. */
import { h, mount } from '../../core/dom.js';
import { admin, adminMe, endAdminSession } from '../../services/admin.js';
import { navigate } from '../../core/router.js';
import { panel, table, badge, load, dateTime, ago, words, actionBtn, formSheet, infoSheet, copyBtn, kv } from '../../ui/admin/kit.js';
import { enrolPage } from '../admin.js';
import { toast } from '../../ui/toast.js';

const device = ua => {
  const s = String(ua || '');
  const os = /iPhone|iPad/.test(s) ? 'iPhone/iPad' : /Android/.test(s) ? 'Android' : /Mac OS X/.test(s) ? 'Mac' : /Windows/.test(s) ? 'Windows' : /Linux/.test(s) ? 'Linux' : 'Device';
  const br = /Edg\//.test(s) ? 'Edge' : /Chrome\//.test(s) ? 'Chrome' : /Firefox\//.test(s) ? 'Firefox' : /Safari\//.test(s) ? 'Safari' : 'Browser';
  return `${br} on ${os}`;
};

export async function render(el, { me, can, refresh }) {
  const twofa = h('div'), sess = h('div');
  el.append(panel({ title: 'Two-factor sign-in', sub: 'A code from your authenticator app each time you enter the Control Center.', id: 'my-2fa' }, twofa),
    panel({ title: can('security.manage') ? 'Admin sessions (everyone)' : 'My admin sessions', sub: 'Open Control Center sessions. Ending one signs that device out of the Control Center.', id: 'sessions' }, sess));
  const paint2fa = async () => {
    const m = await adminMe().catch(() => me);
    const on = m.mfa.enrolled;
    mount(twofa,
      kv([['Status', on ? badge('On', 'green') : badge('Off', 'orange')], ['Required by the owner', m.mfa.required ? 'Yes' : 'No']]),
      h('div.adm-actions.wrap',
        on ? null : actionBtn('Set up two-factor sign-in', () => setup(), { tone: 'primary', id: '2fa-setup' }),
        on ? actionBtn('New recovery codes', () => newCodes(), { id: '2fa-recovery' }) : null,
        on && !m.mfa.required ? actionBtn('Turn off', () => disable(), { tone: 'danger', id: '2fa-disable' }) : null));
  };
  const setup = () => new Promise(resolve => {
    let s;
    const done = () => { s?.close(); toast('Two-factor sign-in is on.', { type: 'success' }); paint2fa(); resolve(true); };
    import('../../ui/sheet.js').then(({ openSheet }) => { s = openSheet({ title: 'Two-factor sign-in', cls: 'sheet-admin', content: enrolPage(me, done, { forced: false }), onClose: () => resolve(false) }); });
  });
  const newCodes = () => formSheet({
    title: 'New recovery codes', submit: 'Make new codes', tone: 'primary', intro: 'Your old recovery codes stop working.',
    fields: [{ name: 'code', label: 'Code from your authenticator app', required: true, max: 7 }],
    onSubmit: async v => {
      const r = await admin('2fa/recovery', { code: v.code.replace(/\s+/g, '') });
      infoSheet('Your new recovery codes', h('p.muted.small', 'Save them somewhere safe. Each works once.'), h('div.adm-recovery', ...r.recoveryCodes.map(c => h('code', c))), copyBtn(r.recoveryCodes.join('\n'), 'Copy all codes'));
      return r;
    },
  });
  const disable = () => formSheet({
    title: 'Turn off two-factor sign-in', submit: 'Turn off', tone: 'danger', intro: 'Your account becomes easier to take over. Admin sign-in will ask you to confirm your password instead.',
    fields: [{ name: 'code', label: 'Code from your authenticator app', required: true, max: 11 }],
    onSubmit: v => admin('2fa/disable', { code: v.code.replace(/\s+/g, '') }),
  }).then(r => { if (r) { toast('Two-factor sign-in is off.'); paint2fa(); } });

  const runSessions = () => load(sess, () => admin('sessions'), d => table({ rows: d.sessions, rowId: s => s.id.slice(0, 12), empty: 'No open sessions.', columns: [
    can('security.manage') ? { label: 'Admin', cell: s => `${s.name || s.uid}${s.role ? ` · ${words(s.role)}` : ''}` } : null,
    { label: 'Device', cell: s => device(s.ua) },
    { label: 'Started', cell: s => dateTime(s.createdAt) },
    { label: 'Last used', cell: s => ago(s.lastSeenAt) },
    { label: 'Ends', cell: s => dateTime(s.expiresAt) },
    { label: '2FA', cell: s => (s.mfa ? badge('Yes', 'green') : badge('No', 'orange')) },
    { label: '', cell: s => (s.current ? h('span', badge('This device', 'blue'), ' ', actionBtn('Sign out', async () => { await endAdminSession(); navigate('/home'); }, { id: 'session-end-current' }))
      : actionBtn('End', () => admin('sessions/revoke', { id: s.id }).then(() => { toast('Session ended.'); runSessions(); }), { tone: 'danger', id: `session-revoke-${s.id.slice(0, 8)}` })) },
  ].filter(Boolean) }));
  paint2fa();
  runSessions();
}

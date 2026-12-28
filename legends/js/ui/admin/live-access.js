/** Settings → Going live: how many followers it takes, from when, and who keeps live access anyway. */
import { h, mount } from '../../core/dom.js';
import { admin, adminErrorText } from '../../services/admin.js';
import { db } from '../../core/firebase.js';
import { doc, getDoc } from '../../core/fb.js';
import { myUid } from '../../core/store.js';
import { panel, table, badge, userChip, load, dateOnly, n, actionBtn, formSheet, typedConfirm } from './kit.js';
import { toast } from '../toast.js';

const localDay = ms => { const d = new Date(ms), p = x => String(x).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
/** The rules that enforce this are published by hand: with them, everybody may read their own entry. */
const rulesReady = () => getDoc(doc(db, 'liveAccess', myUid())).then(() => true, e => e.code !== 'permission-denied');

export function liveAccessView() {
  const box = h('div');
  load(box, () => Promise.all([admin('liveaccess/get'), rulesReady()]), ([d, ready]) => view(d, ready));
  return box;
}
function view(d, ready) {
  const root = h('div.col.gap'), show = x => mount(root, ...parts(x));
  const act = (what, who) => admin('liveaccess/person', { what, ...who }).then(x => { show(x); return x; });
  function parts(d) {
    const on = h('input', { type: 'checkbox', checked: d.enabled, 'data-access': 'enabled' });
    const followers = h('input.input', { type: 'number', inputmode: 'numeric', min: 1, max: 1000000, value: d.followers, 'data-access': 'followers' });
    const start = h('input.input', { type: 'date', value: localDay(d.startAt || Date.now() + 14 * 86400e3), 'data-access': 'startAt' });
    const early = h('input.input', { type: 'number', inputmode: 'numeric', min: 0, max: 1000, value: d.early, 'data-access': 'early' });
    const name = h('input.input', { placeholder: '@username', autocapitalize: 'none', autocomplete: 'off', 'data-access': 'name' });
    const people = (rows, id, empty, label, what) => table({ rows, rowId: u => `${id}-${u.uid}`, empty, columns: [
      ...(id === 'early' ? [{ label: '#', cell: u => rows.indexOf(u) + 1, cls: 'num' }] : []),
      { label: 'Legend', cell: u => userChip(u) }, { label: 'Followers', cell: u => n(u.followers), cls: 'num' }, { label: 'Joined', cell: u => dateOnly(u.joined) },
      { label: '', cell: u => actionBtn(label, () => what === 'skip' && d.enabled
        ? typedConfirm({ title: 'Remove from the early members', message: `@${u.username} loses the live access that early members keep. The place goes to the next member.`, expect: u.username, submit: 'Remove', onSubmit: () => act(what, { uid: u.uid }) })
        : act(what, { uid: u.uid }), { id: `access-${what}-${u.uid}` }) }] });
    const state = !d.enabled ? badge('Off: everyone can go live', 'orange') : d.startAt > Date.now() ? badge(`Starts ${dateOnly(d.startAt)}`, 'blue') : badge('On', 'green');
    return [
      panel({ title: 'Who can go live', id: 'live-access', sub: 'Ask for a number of followers before a Legend can go live. Watching, and joining somebody\'s box, stays open to everyone. You and the other admins can always go live.' },
        h('p', { 'data-access-state': '1' }, state),
        ready ? null : h('div.notice.info', { 'data-access-rules': 'missing' }, 'The new Firestore rules aren\'t published yet. You can set everything up, but switching it on waits until they are.'),
        h('label.adm-switch-row', h('div.grow', h('b', 'Followers needed to go live'), h('p.small.muted', 'Off: nothing changes for anybody.')), h('span.switch', on, h('span'))),
        h('div.adm-grid2', h('label.field', h('span', 'Followers needed'), followers), h('label.field', h('span', 'Starts on'), start, h('div.hint', 'Until that day everyone can go live, and the Go Live screen tells them.'))),
        h('label.field', h('span', 'First members who keep live access'), early, h('div.hint', 'By who signed up first. Up to 1,000.')),
        h('div.adm-actions', actionBtn('Save', async () => {
          const at = start.value ? new Date(`${start.value}T00:00:00`).getTime() : 0;
          const values = { enabled: on.checked, followers: Number(followers.value || NaN), early: Number(early.value === '' ? NaN : early.value), startAt: at };
          if (!Number.isInteger(values.followers) || values.followers < 1 || values.followers > 1000000) return toast('Followers needed is a whole number, 1 or more.', { type: 'error' });
          if (!Number.isInteger(values.early) || values.early < 0 || values.early > 1000) return toast('First members is a whole number, 0 to 1,000.', { type: 'error' });
          if (!at) return toast('Pick the day it starts.', { type: 'error' });
          if (values.enabled && !ready) return toast('Publish the new Firestore rules first, then open this page again.', { type: 'error', ms: 6000 });
          const intro = values.enabled ? `From ${dateOnly(at)}, only Legends with ${n(values.followers)} followers, the first ${n(values.early)} members and the people you always allow can go live.` : 'Off: everyone can go live.';
          const x = await formSheet({ title: 'Save who can go live', submit: 'Save', intro, confirm: { expect: 'SAVE' }, onSubmit: v => admin('liveaccess/save', { values, confirm: v.confirm }) });
          if (x) { toast('Saved.', { type: 'success' }); show(x); }
        }, { tone: 'primary', small: false, id: 'save-access' }))),
      panel({ title: 'Always allowed', id: 'access-allowed', sub: 'They can go live whatever their followers.' },
        h('div.adm-actions', name, actionBtn('Allow', async () => {
          if (!name.value.trim()) return toast('Type a username.', { type: 'error' });
          await act('allow', { username: name.value }).then(() => toast('Added.', { type: 'success' }), e => toast(adminErrorText(e), { type: 'error' }));
        }, { tone: 'primary', id: 'access-allow' })),
        people(d.allowed, 'allowed', 'Nobody yet.', 'Remove', 'unallow')),
      panel({ title: `Early members: ${n(d.list.length)} of ${n(d.early)}`, id: 'access-early', sub: d.enabled
        ? (d.list.length < d.early ? 'They keep live access. The next Legends to join get the places left.' : 'They keep live access.')
        : 'Who it would be right now. Remove your test accounts; the list is saved when you switch it on.' },
        people(d.list, 'early', 'Nobody yet.', 'Remove', 'skip')),
      d.removed.length ? panel({ title: 'Removed from the early members', id: 'access-removed' }, people(d.removed, 'removed', '', 'Put back', 'unskip')) : null,
    ].filter(Boolean);
  }
  show(d);
  return root;
}

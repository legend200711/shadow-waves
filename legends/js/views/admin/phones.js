/** Phone health: how well the phones in the running lives keep up (services/phone-health.js). Not a temperature. */
import { h } from '../../core/dom.js';
import { admin } from '../../services/admin.js';
import { panel, table, badge, userChip, load, n, statCard, actionBtn } from '../../ui/admin/kit.js';

const STATE = { bad: ['Struggling', 'red'], busy: ['Working hard', 'orange'], ok: ['Fine', 'green'] };
const ROLE = { host: 'Host', guest: 'Guest', viewer: 'Watching' };
const mins = ms => (ms < 60000 ? 'under a minute' : `${Math.floor(ms / 60000)} min`);

export function render(el, { go }) {
  const box = h('div.adm-stack');
  const run = () => load(box, () => admin('live/health'), d => [
    h('div.adm-stats', ...['bad', 'busy', 'ok'].map(s => statCard({ label: STATE[s][0], value: d.phones.filter(p => p.s === s).length, tone: STATE[s][1], ic: 'live', id: `phones-${s}` }))),
    table({ rows: d.phones, rowId: p => p.uid, onRow: p => go('live', { host: p.host }), empty: d.lives ? 'No phone has reported yet. Phones report a few seconds after they join, once they have the newest version.' : 'Nobody is live right now.', columns: [
      { label: 'Person', cell: p => userChip({ uid: p.uid, displayName: p.name, username: p.username }) },
      { label: 'Phone', cell: p => badge(...STATE[p.s]) },
      { label: 'Role', cell: p => ROLE[p.role] },
      { label: 'In the live of', cell: p => p.hostName },
      { label: 'On stage', cell: p => (p.stageMs == null ? '—' : mins(p.stageMs)) },
      { label: 'Cameras shown', cell: p => n(p.cams), cls: 'num' },
      { label: 'Video copies sent', cell: p => n(p.out), cls: 'num' },
      { label: 'Lighter video', cell: p => (p.light ? 'On' : 'Off') },
      { label: 'Charging', cell: p => (p.chg == null ? 'Not shared' : p.chg ? 'Yes' : 'No') },
    ] }),
  ]);
  el.append(panel({ title: 'Phones in lives', id: 'phones', actions: [actionBtn('Refresh', run, { ic: 'replay', id: 'refresh' })],
    sub: 'Shows whether a phone keeps up with the video. Phones don\'t share their temperature, so a phone can be hot and still say Fine: anybody whose phone feels hot should stop.' }, box));
  run();
  const timer = setInterval(() => { if (document.visibilityState === 'visible' && box.isConnected) run(); }, 20e3);
  return () => clearInterval(timer);
}

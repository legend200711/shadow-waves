/** Battle management: active battles, participants, teams, tap totals and history. Taps only. */
import { h, raw, mount } from '../../core/dom.js';
import { icon } from '../../ui/icons.js';
import { admin } from '../../services/admin.js';
import { panel, table, badge, load, n, dateTime, ago, tabs, emptyBlock, typedConfirm } from '../../ui/admin/kit.js';
import { toast } from '../../ui/toast.js';

const TAPS_NOTE = 'Taps are the only way to win a battle. Gifts never count toward battle scores.';
const statusBadge = s => badge(s === 'active' ? 'Running' : s, s === 'active' ? 'live' : s === 'cancelled' ? 'orange' : 'blue');
const teamName = t => { const s = String(t ?? ''); if (s === 'A' || s === 'B') return `Side ${s}`; const m = s.match(/^t?(\d+)$/); return m ? `Team ${Number(m[1]) + 1}` : s || 'Team'; };
// Stage battles store the winning team ('t0'…), duels the winning host's uid; both may be 'draw'.
const winnerText = b => (b.winner === 'draw' ? 'Draw' : b.kind === 'duel' ? (b.participants.find(p => p.uid === b.winner)?.name || 'Side') : teamName(b.winner));

export function battleCard(b) {
  const top = Math.max(0, ...b.teams.map(t => t.taps));
  return h('div.adm-battle', { 'data-battle': b.id },
    h('div.adm-battle-head', statusBadge(b.status), h('b', b.format || (b.kind === 'duel' ? '1 vs 1' : 'Battle')), h('span.muted.small', ` · ${b.kind === 'duel' ? 'live vs live' : 'on one stage'} · ${Math.round(b.durationSec / 60) || 0} min · round ${b.round}`)),
    h('div.adm-teams', ...b.teams.map(t => h(`div.adm-team${b.status !== 'active' && t.taps === top && top > 0 ? '.lead' : ''}`, { 'data-team': t.team },
      h('div.adm-team-head', h('span', teamName(t.team)), h('b', { 'data-team-taps': String(t.taps) }, `${n(t.taps)} taps`)),
      h('ul', ...t.members.map(m => h('li', h('span.truncate', m.name || m.uid), m.taps != null ? h('span.tiny.muted', `${n(m.taps)} taps`) : null)))))),
    h('p.tiny.muted', b.status === 'active' && b.endsAt ? `Ends at ${new Date(b.endsAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' })}.` : b.winner != null ? (b.winner === 'draw' ? 'Draw (equal taps).' : `Winner: ${winnerText(b)} (most taps).`) : b.cancelledBy === 'admin' ? 'Cancelled by an admin (tap scores kept).' : ''));
}

const count = (x, one, many) => `${n(x)} ${x === 1 ? one : many}`;
/** The owner only: start everybody's battle history again. One step after another until the Worker says done. */
function resetPanel(onDone) {
  const box = h('div');
  const run = () => load(box, () => admin('battles/reset', { preview: true }), d => [
    h('p.small', { 'data-reset-count': `${d.battles}-${d.records}` }, `${count(d.battles, 'battle', 'battles')} and the records of ${count(d.records, 'Legend', 'Legends')}.`),
    d.running ? h('p.small.muted', { 'data-reset-running': '1' }, 'A battle is on right now: wait until it has ended.') : null,
    h('button.btn.btn-danger', { 'data-reset-battles': '1', disabled: !!d.running || !(d.battles + d.records), onclick: async () => {
      const done = await typedConfirm({ title: 'Clear the battle history', expect: 'CLEAR', submit: 'Clear battle history',
        message: 'This deletes every finished battle and everybody\'s wins, losses, draws and win streaks. There is no undo. Accounts, posts, followers, lives, gifts and coins stay as they are.',
        onSubmit: async v => {
          for (let i = 0; i < 200; i++) if ((await admin('battles/reset', { confirm: v.confirm })).done) return true;
          throw Object.assign(new Error('busy'), { code: 'busy' });
        } });
      if (done) toast('Battle history cleared.');
      run(); onDone();
    } }, 'Clear battle history')]);
  run();
  return panel({ title: 'Clear battle history', sub: 'For a fresh start, for example right before launch. Only the owner sees this.', id: 'battles-reset' }, box);
}

export async function render(el, { query, go, me }) {
  const id = query.get('id');
  if (id) return detail(el, id, go);
  let status = query.get('status') || 'active';
  const head = h('div'), box = h('div');
  const run = () => load(box, () => admin('battles/list', { status, limit: 60 }), d => (d.battles.length
    ? h('div.adm-battle-grid', ...d.battles.map(b => h('div.clickable', { onclick: () => go('battles', { id: b.id }) }, battleCard(b))))
    : emptyBlock(status === 'active' ? 'No battle is running.' : 'No battles yet.', 'battle')));
  const paint = () => mount(head, tabs([['active', 'Running now'], ['recent', 'History']], status, s => { status = s; paint(); run(); }));
  paint();
  el.append(h('div.notice.info.adm-note', { 'data-taps-only': '1' }, raw(icon('battle', 16)), TAPS_NOTE), panel({ title: 'Battles', id: 'battles' }, head, box));
  if (me.admin.role === 'owner') el.append(resetPanel(run));
  run();
  const timer = setInterval(() => { if (status === 'active' && document.visibilityState === 'visible' && box.isConnected) run(); }, 15e3);
  return () => clearInterval(timer);
}

function detail(el, id, go) {
  const body = h('div.adm-stack');
  el.append(h('div.adm-toolbar', h('button.btn.btn-sm.btn-ghost', { onclick: () => go('battles') }, raw(icon('back', 14)), 'Battles')), body);
  load(body, () => admin('battles/get', { id }), d => [
    panel({ title: 'Battle', id: 'battle' }, battleCard(d.battle),
      h('div.adm-actions.wrap', d.battle.room ? h('button.btn.btn-sm', { onclick: () => go('live', { host: d.battle.room }) }, 'Open the live') : null)),
    panel({ title: 'Participants' }, table({ rows: d.battle.participants, columns: [
      { label: 'Legend', cell: p => h('a', { href: `#/admin/users?uid=${p.uid}` }, p.name || p.uid) },
      { label: 'Team', cell: p => teamName(p.team) },
      { label: 'Taps', cell: p => (p.taps == null ? '—' : n(p.taps)), cls: 'num' },
    ] })),
    panel({ title: 'Gifts during this battle', sub: d.gifts.note, id: 'battle-gifts' },
      h('p.small', `${n(d.gifts.count)} gifts · ${n(d.gifts.coins)} coins (not part of the score)`),
      d.gifts.rows.length ? table({ rows: d.gifts.rows, columns: [
        { label: 'When', cell: r => dateTime(r.at) }, { label: 'Gift', cell: r => r.giftName || r.giftId },
        { label: 'From', cell: r => r.senderName || r.senderId }, { label: 'To', cell: r => r.recipientName || r.recipientId }, { label: 'Coins', cell: r => n(r.coins), cls: 'num' },
      ] }) : null),
  ]);
}

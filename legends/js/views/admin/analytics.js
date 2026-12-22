/** Analytics: user growth, daily and monthly activity, livestreams, gifts and engagement. */
import { h, mount } from '../../core/dom.js';
import { admin } from '../../services/admin.js';
import { panel, statCard, tabs, loading, errorBlock, n } from '../../ui/admin/kit.js';
import { lineChart, columnChart, tableView } from '../../ui/admin/charts.js';

const SERIES = [
  ['newUsers', 'New Legends'], ['active', 'Daily active Legends'], ['lives', 'Lives started'], ['battles', 'Battles'],
  ['posts', 'Posts'], ['follows', 'New follows'], ['flames', 'Daily Flames'], ['gifts', 'Gifts sent'], ['giftCoins', 'Coins spent on gifts'],
];

export async function render(el, { query }) {
  let days = [7, 30, 90].includes(Number(query.get('days'))) ? Number(query.get('days')) : 30;
  let showTable = false;
  // One filter row above everything it scopes.
  const filter = h('div.adm-filter-row');
  const body = h('div.adm-stack');
  el.append(filter, body);
  let last = null;
  const paintFilter = () => mount(filter, tabs([[7, 'Last 7 days'], [30, 'Last 30 days'], [90, 'Last 90 days']], days, d => { days = d; paintFilter(); run(); }));
  async function run() {
    if (last) body.classList.add('adm-refetch'); else mount(body, loading('Counting…'));
    try {
      last = await admin('analytics', { days });
      body.classList.remove('adm-refetch');
      paint(last);
    } catch (e) { body.classList.remove('adm-refetch'); mount(body, errorBlock(e, run)); }
  }
  function paint(d) {
    const t = d.totals;
    const toggle = h('button.btn.btn-sm', { 'data-table-toggle': '1', 'aria-expanded': String(showTable), onclick: () => { showTable = !showTable; paint(d); } }, showTable ? 'Hide the table' : 'Show as a table');
    mount(body,
      h('div.adm-stats',
        statCard({ label: 'Registered Legends', value: d.totalUsers, ic: 'users', id: 'a-total' }),
        statCard({ label: 'New Legends', value: t.newUsers, ic: 'userPlus', id: 'a-new', sub: `in ${days} days` }),
        statCard({ label: 'Monthly active', value: d.mau, ic: 'sparkle', tone: 'green', id: 'a-mau', sub: 'Active in the last 30 days' }),
        statCard({ label: 'Average daily active', value: t.avgDailyActive, ic: 'chart', id: 'a-dau', sub: t.avgDays ? `over ${t.avgDays === 1 ? '1 day' : `${t.avgDays} days`} with check-ins` : 'No check-ins yet' }),
        statCard({ label: 'Lives started', value: t.lives, ic: 'live', tone: 'live', id: 'a-lives', sub: `${n(d.liveNow)} live now` }),
        statCard({ label: 'Gifts sent', value: t.gifts, ic: 'gift', tone: 'gold', id: 'a-gifts', sub: `${n(t.giftCoins)} coins` })),
      panel({ title: 'Daily', sub: `Each chart has its own scale. ${d.notes?.activity || ''}`, id: 'daily', actions: [toggle] },
        showTable
          ? tableView({ caption: `Daily figures, last ${days} days`, rows: d.series, columns: [['date', 'Day'], ...SERIES] })
          : h('div.viz-grid', ...SERIES.map(([k, label]) => lineChart({ title: label, id: k, summary: k === 'active' ? 'peak' : 'total', points: d.series.map(p => ({ date: p.date, value: p[k] })) })))),
      panel({ title: 'Monthly active Legends', sub: 'Legends who opened the app at least once that month.', id: 'monthly' },
        columnChart({ title: 'Monthly active Legends', id: 'mau', bars: d.monthly.map(m => ({ label: monthLabel(m.month), value: m.active })) }),
        showTable ? tableView({ caption: 'Monthly activity', rows: d.monthly.map(m => ({ ...m, month: monthLabel(m.month) })), columns: [['month', 'Month'], ['active', 'Active Legends'], ['lives', 'Lives started']] }) : null));
  }
  paintFilter();
  run();
}
const monthLabel = ym => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', year: '2-digit', timeZone: 'UTC' });

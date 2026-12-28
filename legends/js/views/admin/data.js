/** Data & costs: about how much live video Cloudflare sent this month, by host, and the monthly limit (worker/cloud-usage.js). */
import { h } from '../../core/dom.js';
import { admin } from '../../services/admin.js';
import { panel, table, userChip, load, ago, statCard, actionBtn, formSheet } from '../../ui/admin/kit.js';
import { toast } from '../../ui/toast.js';

const gb = n => (n > 0 && n < 0.1 ? 'under 0.1 GB' : `${n.toLocaleString('en-US', { maximumFractionDigits: n < 10 ? 1 : 0 })} GB`);
const usd = n => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const time = sec => { const m = Math.round(sec / 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
const monthName = m => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

export function render(el, { go }) {
  const box = h('div.adm-stack');
  const run = () => load(box, () => admin('data/get'), d => {
    const part = d.limitGB ? d.gb / d.limitGB : 0;
    const change = () => formSheet({
      title: 'Monthly limit', submit: 'Save', confirm: { expect: 'SAVE' },
      intro: `Once this month's lives have used this much, new lives go phone to phone: 12 viewers at most, and more work for the phones on stage. Lives already running carry on. The first ${gb(d.freeGB)} a month are free; after that Cloudflare charges about ${usd(d.usdPerGB)} per GB.`,
      fields: [{ name: 'limitGB', label: 'Limit in GB (0 for no limit)', type: 'number', min: 0, max: 100000, required: true, value: String(d.limitGB || d.freeGB) }],
      onSubmit: v => admin('data/limit', { limitGB: Number(v.limitGB), confirm: v.confirm }),
    }).then(r => { if (r) { toast('Limit saved.', { type: 'success' }); run(); } });
    return [
      d.capped ? h('div.notice', { 'data-data-state': 'reached' }, `The limit is reached: new lives go phone to phone until ${monthName(d.month)} is over, or until you raise the limit.`)
        : part >= 0.8 ? h('div.notice', { 'data-data-state': 'near' }, `${Math.floor(part * 100)}% of your limit is used.`) : null,
      d.on ? null : h('div.notice', { 'data-data-state': 'off' }, 'Live video through Cloudflare is switched off, so nothing is being used.'),
      h('div.adm-stats',
        statCard({ label: 'Used this month', value: gb(d.gb), sub: monthName(d.month), ic: 'chart', id: 'data-used' }),
        statCard({ label: 'Cost so far', value: usd(d.cost), sub: d.gb < d.freeGB ? `${gb(d.freeGB - d.gb)} left of the free ${gb(d.freeGB)}` : 'after the free part', tone: 'green', ic: 'coin', id: 'data-cost' }),
        statCard({ label: 'Monthly limit', value: d.limitGB ? gb(d.limitGB) : 'None', sub: d.limitGB ? `costs up to about ${usd(Math.max(0, d.limitGB - d.freeGB) * d.usdPerGB)}` : 'Tap to set one', tone: d.capped ? 'red' : 'blue', ic: 'lock', id: 'data-limit', onClick: change }),
        statCard({ label: 'Right now', value: d.now ? `${gb(d.now.gbHour)} an hour` : '—', sub: d.now ? `${d.now.lives} ${d.now.lives === 1 ? 'live' : 'lives'} through Cloudflare` : 'Not counted yet', ic: 'live', id: 'data-now' })),
      h('div.adm-actions', actionBtn(d.limitGB ? 'Change the limit' : 'Set a monthly limit', change, { tone: 'primary', small: false, id: 'data-limit' })),
      table({ rows: d.hosts, rowId: x => x.uid, onRow: x => go('users', { uid: x.uid }), empty: 'No live has used Cloudflare since counting began this month.', columns: [
        { label: 'Host', cell: x => userChip({ uid: x.uid, displayName: x.name, username: x.username, avatar: x.avatar }) },
        { label: 'Data', cell: x => gb(x.gb), cls: 'num' },
        { label: 'Share', cell: x => `${d.gb ? Math.round(x.gb / d.gb * 100) : 0}%`, cls: 'num' },
        { label: 'Live through Cloudflare', cell: x => time(x.sec) },
      ] }),
      h('p.small.muted', d.last ? `${monthName(d.last.month)}: ${gb(d.last.gb)}, ${usd(d.last.cost)}. ` : '', d.at ? `Last counted ${ago(d.at)}.` : 'Counting starts within a few minutes.'),
    ].filter(Boolean);
  });
  el.append(panel({ title: 'Live video data', id: 'data', actions: [actionBtn('Refresh', run, { ic: 'replay', id: 'refresh' })],
    sub: 'An estimate on the high side, counted every 5 minutes. Cloudflare\'s own dashboard has the exact number and the bill.' }, box));
  run();
}

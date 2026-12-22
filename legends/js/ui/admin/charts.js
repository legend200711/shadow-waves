/**
 * charts.js — small inline-SVG charts for the Admin Control Center (no library).
 *
 * One measure per chart (never two y-scales): the daily metrics are small multiples, each a
 * single-series line with a 10% area wash, a crosshair that snaps to the nearest day, and a
 * tooltip; the monthly chart is columns with the value on each cap. Colours come from CSS
 * custom properties on .adm (--viz-*), validated against the chart surface: series #3a8fff on
 * #0b1630 passes the lightness band, chroma floor and 3:1 contrast. Text never wears the series
 * colour. Every value is also in the table view (tableView below), so the tooltip never gates.
 */
import { h } from '../../core/dom.js';

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}, ...kids) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, String(v));
  kids.flat(Infinity).forEach(k => k != null && el.append(k instanceof Node ? k : document.createTextNode(String(k))));
  return el;
};
/** Clean axis ticks for counts: 0, half and max, all whole numbers (max is 2, 4, or a 1/2/5 step). */
function niceMax(v) {
  if (!(v > 0)) return 4;
  if (v <= 2) return 2;
  if (v <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
const full = v => Number(v).toLocaleString('en-US');
const compact = v => (Math.abs(v) >= 10000 ? (v >= 1e6 ? `${+(v / 1e6).toFixed(1)}M` : `${+(v / 1e3).toFixed(1)}K`) : full(v));
const shortDate = iso => new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });

/**
 * Draws a chart at its container's real width (and again when that changes), so text, marks and
 * hit areas keep their sizes on phones, tablets and desktops instead of scaling with the panel.
 * draw(W) returns the new <svg>; it replaces the old one.
 */
function sized(wrap, draw, fallback = 320) {
  let w0 = 0, cur = null;
  const paint = w => { w0 = w; const el = draw(w); if (cur) cur.replaceWith(el); else wrap.prepend(el); cur = el; };
  paint(fallback);
  if (typeof ResizeObserver !== 'function') return;
  const ro = new ResizeObserver(es => {
    const w = Math.floor(es[0].contentRect.width);
    if (!wrap.isConnected) { ro.disconnect(); return; }
    if (w >= 120 && Math.abs(w - w0) >= 2) paint(w);
  });
  ro.observe(wrap);
}

/**
 * A single-series daily line. points: [{ date: 'YYYY-MM-DD', value: number|null }].
 * A null value (not available) breaks the line and reads "not available" in the tooltip.
 * summary: 'total' (a count of things, e.g. posts) or 'peak' (a count of people per day).
 */
export function lineChart({ title, points, unit = '', id, summary = 'total' }) {
  const H = 150, L = 34, R = 12, T = 14, B = 26, ph = H - T - B;
  const vals = points.map(p => (typeof p.value === 'number' ? p.value : null));
  const known = vals.filter(v => v != null);
  const max = niceMax(Math.max(0, ...known));
  const total = known.reduce((s, v) => s + v, 0), peak = known.length ? Math.max(...known) : 0;
  const last = [...vals].reverse().find(v => v != null);
  const lastIdx = vals.length - 1 - [...vals].reverse().findIndex(v => v != null);
  const tip = h('div.viz-tip.hidden', { role: 'status' });
  const wrap = h('div.viz-chart', { 'data-chart': id || null }, tip);
  let at = -1;
  sized(wrap, W => {
    const pw = W - L - R;
    const x = i => L + (points.length <= 1 ? pw / 2 : (i * pw) / (points.length - 1));
    const y = v => T + ph - (v / max) * ph;
    const grid = [0, max / 2, max].map(t => svg('g', {},
      svg('line', { x1: L, x2: W - R, y1: y(t), y2: y(t), class: t === 0 ? 'viz-base' : 'viz-gridline' }),
      svg('text', { x: L - 6, y: y(t) + 3.5, 'text-anchor': 'end', class: 'viz-tick' }, compact(t))));
    // Line segments over the known values; a gap where a day is unavailable.
    const segs = []; let cur = [];
    vals.forEach((v, i) => { if (v == null) { if (cur.length) segs.push(cur); cur = []; } else cur.push([x(i), y(v)]); });
    if (cur.length) segs.push(cur);
    const paths = segs.map(sg => {
      const d = sg.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join('');
      const area = `${d}L${sg[sg.length - 1][0].toFixed(1)},${y(0)}L${sg[0][0].toFixed(1)},${y(0)}Z`;
      return [svg('path', { d: area, class: 'viz-area' }), svg('path', { d, class: 'viz-line' })];
    });
    const endDot = last != null ? svg('circle', { cx: x(lastIdx), cy: y(last), r: 4, class: 'viz-dot' }) : null;
    const xLabels = points.length ? [0, Math.floor((points.length - 1) / 2), points.length - 1].filter((v, i, a) => a.indexOf(v) === i)
      .map((i, k, a) => svg('text', { x: x(i), y: H - 8, 'text-anchor': a.length === 1 ? 'middle' : k === 0 ? 'start' : k === a.length - 1 ? 'end' : 'middle', class: 'viz-tick' }, shortDate(points[i].date))) : [];
    const cross = svg('line', { x1: 0, x2: 0, y1: T, y2: T + ph, class: 'viz-cross', visibility: 'hidden' });
    const hoverDot = svg('circle', { r: 4, class: 'viz-dot', visibility: 'hidden' });
    const hit = svg('rect', { x: L, y: 0, width: pw, height: H, fill: 'transparent' });
    const chart = svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'viz-svg', role: 'img', tabindex: 0, 'aria-label': `${title}: ${summary === 'peak' ? `at most ${full(peak)} a day` : `${full(total)} in ${points.length} days`}${last != null ? `, ${full(last)} on the last day` : ''}. Use the arrow keys to read each day.` },
      grid, paths, endDot, xLabels, cross, hoverDot, hit);
    const show = i => {
      if (i < 0 || i >= points.length) return;
      at = i;
      const v = vals[i];
      cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.setAttribute('visibility', 'visible');
      if (v != null) { hoverDot.setAttribute('cx', x(i)); hoverDot.setAttribute('cy', y(v)); hoverDot.setAttribute('visibility', 'visible'); } else hoverDot.setAttribute('visibility', 'hidden');
      tip.replaceChildren(h('b', v == null ? 'Not available' : `${full(v)}${unit}`), h('span', shortDate(points[i].date)));
      tip.classList.remove('hidden');
      tip.style.left = `${Math.min(Math.max(x(i), 52), W - 52)}px`;
    };
    const hide = () => { cross.setAttribute('visibility', 'hidden'); hoverDot.setAttribute('visibility', 'hidden'); tip.classList.add('hidden'); };
    const nearest = e => Math.round(((e.clientX - chart.getBoundingClientRect().left - L) / pw) * (points.length - 1));
    chart.addEventListener('pointermove', e => show(Math.min(Math.max(nearest(e), 0), points.length - 1)));
    chart.addEventListener('pointerleave', hide);
    chart.addEventListener('focus', () => show(at >= 0 ? at : points.length - 1));
    chart.addEventListener('blur', hide);
    chart.addEventListener('keydown', e => {
      if (e.key === 'ArrowLeft') { e.preventDefault(); show(Math.max(0, at - 1)); }
      if (e.key === 'ArrowRight') { e.preventDefault(); show(Math.min(points.length - 1, at + 1)); }
    });
    hide();
    return chart;
  });
  const head = !known.length || (!total && last == null) ? 'No data yet' : summary === 'peak' ? `peak ${full(peak)}${unit}` : `${full(total)}${unit} total`;
  return h('figure.viz', { 'data-viz': id || null },
    h('figcaption.viz-head', h('span.viz-title', title), h('span.viz-total', head)),
    wrap);
}

/** Columns with the value on each cap. bars: [{ label, value }]. */
export function columnChart({ title, bars, id, sub }) {
  const H = 180, L = 8, R = 8, T = 22, B = 26, ph = H - T - B;
  const max = niceMax(Math.max(0, ...bars.map(b => b.value || 0)));
  const y = v => T + ph - (v / max) * ph;
  const tip = h('div.viz-tip.hidden', { role: 'status' });
  const wrap = h('div.viz-chart', { 'data-chart': id || null }, tip);
  sized(wrap, W => {
    const pw = W - L - R, band = pw / Math.max(bars.length, 1);
    const bw = Math.min(24, band * 0.6);
    const marks = bars.map((b, i) => {
      const v = b.value || 0, cx = L + band * i + band / 2, top = y(v), hgt = Math.max(0, T + ph - top);
      const r = Math.min(4, hgt);
      // 4px rounded data-end, square at the baseline.
      const d = hgt <= 0 ? '' : `M${cx - bw / 2},${T + ph}V${top + r}Q${cx - bw / 2},${top} ${cx - bw / 2 + r},${top}H${cx + bw / 2 - r}Q${cx + bw / 2},${top} ${cx + bw / 2},${top + r}V${T + ph}Z`;
      const g = svg('g', { class: 'viz-col', tabindex: 0, role: 'img', 'aria-label': `${b.label}: ${full(v)}` },
        svg('rect', { x: cx - band / 2, y: 0, width: band, height: H, fill: 'transparent' }),
        d ? svg('path', { d, class: 'viz-bar' }) : null,
        svg('text', { x: cx, y: top - 6, 'text-anchor': 'middle', class: 'viz-val' }, compact(v)),
        svg('text', { x: cx, y: H - 8, 'text-anchor': 'middle', class: 'viz-tick' }, b.label));
      const on = () => { tip.replaceChildren(h('b', full(v)), h('span', b.label)); tip.classList.remove('hidden'); tip.style.left = `${Math.min(Math.max(cx, 52), W - 52)}px`; g.classList.add('on'); };
      const off = () => { tip.classList.add('hidden'); g.classList.remove('on'); };
      g.addEventListener('pointerenter', on); g.addEventListener('pointerleave', off);
      g.addEventListener('focus', on); g.addEventListener('blur', off);
      return g;
    });
    tip.classList.add('hidden');
    return svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'viz-svg', role: 'group', 'aria-label': title },
      svg('line', { x1: L, x2: W - R, y1: T + ph, y2: T + ph, class: 'viz-base' }), marks);
  });
  return h('figure.viz', { 'data-viz': id || null },
    h('figcaption.viz-head', h('span.viz-title', title), sub ? h('span.viz-total', sub) : null),
    wrap);
}

/** The table view behind the charts. columns: [[key, label]] */
export function tableView({ rows, columns, caption }) {
  return h('div.adm-table-wrap.viz-table', h('table.adm-table.num',
    caption ? h('caption.sr-only', caption) : null,
    h('thead', h('tr', ...columns.map(([, l]) => h('th', l)))),
    h('tbody', ...rows.map(r => h('tr', ...columns.map(([k, l], i) => h('td', { 'data-label': l, class: i ? 'num' : null }, r[k] == null ? '—' : typeof r[k] === 'number' ? full(r[k]) : String(r[k]))))))));
}

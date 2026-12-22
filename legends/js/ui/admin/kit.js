/**
 * kit.js — reusable building blocks for the Admin Control Center: panels, stat cards, tables,
 * badges, buttons that run an admin operation, form and typed-confirmation dialogs.
 * Everything is built with h() (text is never parsed as HTML).
 */
import { h, raw, mount, safeUrl } from '../../core/dom.js';
import { icon } from '../icons.js';
import { openSheet } from '../sheet.js';
import { toast } from '../toast.js';
import { toDate, timeAgo, initials } from '../../core/format.js';
import { adminErrorText } from '../../services/admin.js';

/* ── Formatting ── */
export const n = v => (v == null || typeof v === 'object' ? '—' : Number(v).toLocaleString('en-US'));
export const dateTime = v => { const d = toDate(v); return d && !isNaN(d) ? d.toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—'; };
export const dateOnly = v => { const d = toDate(v); return d && !isNaN(d) ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—'; };
export const ago = v => (v ? timeAgo(v) : '—');
export const words = s => String(s || '').replace(/_/g, ' ');
/** A metric that the server could not compute arrives as { error }. */
export const metric = v => (v && typeof v === 'object' && 'error' in v ? null : v);

/* ── Display ── */
export function panel({ title, sub, actions = [], cls = '', id } = {}, ...children) {
  return h(`section.adm-panel${cls ? `.${cls}` : ''}`, { 'data-panel': id || null },
    title || actions.length ? h('header.adm-panel-head', h('div.grow', title ? h('h2', title) : null, sub ? h('p.adm-sub', sub) : null), actions.length ? h('div.adm-actions', ...actions) : null) : null,
    h('div.adm-panel-body', ...children));
}
export function statCard({ label, value, sub, tone = 'blue', ic = 'chart', id, onClick }) {
  const v = metric(value);
  return h(`div.adm-stat.tone-${tone}${onClick ? '.clickable' : ''}`, { 'data-stat': id || null, onclick: onClick || null, role: onClick ? 'button' : null, tabindex: onClick ? 0 : null },
    h('div.adm-stat-top', h('span.adm-stat-label', label), raw(icon(ic, 18))),
    h('div.adm-stat-value', v == null ? '—' : typeof v === 'number' ? n(v) : v),
    sub ? h('div.adm-stat-sub', sub) : v == null && value?.error ? h('div.adm-stat-sub', `Unavailable (${value.error})`) : null);
}
export const badge = (text, tone = 'blue') => h(`span.adm-badge.tone-${tone}`, text);
export const dot = ok => h(`span.adm-dot.${ok ? 'ok' : 'bad'}`, { 'aria-label': ok ? 'OK' : 'Problem' });
export function userChip(u, { sub } = {}) {
  if (!u) return h('span.muted', '—');
  const name = u.displayName || u.name || '';
  const handle = u.username ? `@${u.username}` : u.uid ? u.uid.slice(0, 10) : '';
  const src = safeUrl(u.avatar || '');
  return h('span.adm-user',
    h('span.adm-av', src ? h('img', { src, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onerror: e => e.target.replaceWith(document.createTextNode(initials(name))) }) : initials(name)),
    h('span.adm-user-t', h('b.truncate', name || handle || 'Legend'), h('small.truncate', sub ?? handle)));
}
export function kv(rows) {
  return h('dl.adm-kv', ...rows.filter(Boolean).flatMap(([k, v]) => [h('dt', k), h('dd', v == null || v === '' ? '—' : v)]));
}
export const loading = (text = 'Loading…') => h('div.adm-loading', h('div.spinner'), h('span', text));
export const emptyBlock = (text, ic = 'sparkle') => h('div.adm-empty', raw(icon(ic, 26)), h('p', text));
export function errorBlock(e, retry) {
  return h('div.adm-error', { 'data-admin-error': e?.code || 'error' }, raw(icon('shield', 22)), h('p', adminErrorText(e)), retry ? h('button.btn.btn-sm', { onclick: retry }, 'Try again') : null);
}
/** Tabs as chips. items: [[id, label, count?]] */
export function tabs(items, active, onChange) {
  return h('div.adm-tabs', { role: 'tablist' }, ...items.map(([id, label, count]) => h(`button.adm-tab${id === active ? '.active' : ''}`, {
    role: 'tab', 'aria-selected': String(id === active), 'data-tab': id, onclick: () => onChange(id),
  }, label, count ? h('span.adm-count', String(count)) : null)));
}
/**
 * columns: [{ label, cell(row) → node|string, cls }]. On phones each row becomes a card, every
 * cell labelled with its column (data-label).
 */
export function table({ columns, rows, empty = 'Nothing here yet.', onRow, rowId }) {
  if (!rows?.length) return emptyBlock(empty);
  return h('div.adm-table-wrap', h('table.adm-table',
    h('thead', h('tr', ...columns.map(c => h('th', { class: c.cls || null }, c.label)))),
    h('tbody', ...rows.map(r => h(`tr${onRow ? '.clickable' : ''}`, { onclick: onRow ? () => onRow(r) : null, 'data-row': rowId ? rowId(r) : null },
      ...columns.map(c => { const v = c.cell(r); return h('td', { 'data-label': c.label, class: c.cls || null }, v == null || v === '' ? '—' : v); }))))));
}
export function copyBtn(text, label = 'Copy') {
  return h('button.btn.btn-xs', { type: 'button', onclick: async e => {
    e.stopPropagation();
    try { await navigator.clipboard.writeText(text); toast('Copied.'); } catch { toast('Copy failed. Select the text instead.', { type: 'error' }); }
  } }, raw(icon('check', 12)), label);
}

/* ── Actions ── */
/** A button that runs an async action: disabled while it runs, errors shown as a toast. */
export function actionBtn(label, onClick, { ic, tone = '', small = true, id, title } = {}) {
  const b = h(`button.btn${small ? '.btn-sm' : ''}${tone ? `.btn-${tone}` : ''}`, { type: 'button', 'data-action': id || null, title: title || null },
    ic ? raw(icon(ic, 14)) : null, label);
  b.addEventListener('click', async e => {
    e.stopPropagation();
    if (b.disabled) return;
    b.disabled = true;
    try { await onClick(e); } catch (err) { if (err?.code !== 'cancelled') toast(adminErrorText(err), { type: 'error', ms: 5000 }); }
    if (b.isConnected) b.disabled = false;
  });
  return b;
}

function control(f) {
  const common = { name: f.name, id: `adm-f-${f.name}`, required: f.required || null, placeholder: f.placeholder || null, autocomplete: 'off' };
  if (f.type === 'textarea') return h('textarea.textarea', { ...common, rows: f.rows || 3, maxlength: f.max || 600 }, f.value ?? '');
  if (f.type === 'select') return h('select.select', common, ...(f.options || []).map(([v, l]) => h('option', { value: v, selected: String(f.value ?? '') === String(v) }, l)));
  if (f.type === 'checkbox') return h('input', { ...common, type: 'checkbox', checked: !!f.value, class: 'adm-check' });
  if (f.type === 'checks') return h('div.adm-checks', { 'data-checks': f.name }, ...(f.options || []).map(([v, l]) => h('label.adm-checkrow', h('input', { type: 'checkbox', value: v, checked: (f.value || []).includes(v) }), h('span', l))));
  if (f.type === 'file') return h('input.input', { ...common, type: 'file', accept: f.accept || null });
  return h('input.input', { ...common, type: f.type || 'text', value: f.value ?? '', min: f.min ?? null, max: f.type === 'number' ? f.max ?? null : null, maxlength: f.type === 'number' ? null : f.max || 300, step: f.step || null, inputmode: f.type === 'number' ? 'numeric' : null });
}
function readControl(f, el) {
  if (f.type === 'checkbox') return el.checked;
  if (f.type === 'checks') return [...el.querySelectorAll('input:checked')].map(x => x.value);
  if (f.type === 'number') return el.value === '' ? null : Number(el.value);
  if (f.type === 'file') return el.files?.[0] || null;
  return el.value.trim();
}
/**
 * A form dialog. fields: [{ name, label, type, value, options, hint, required, show(values) }]
 * confirm: { expect, label } — the submit button stays off until `expect` is typed (destructive
 * operations; the Worker checks the same). onSubmit(values) runs the operation; its error stays
 * in the dialog. Resolves with onSubmit's result, or null when closed.
 */
export function formSheet({ title, intro, fields = [], submit = 'Save', tone = 'primary', confirm = null, onSubmit, cls = '' }) {
  return new Promise(resolve => {
    let done = false;
    const els = {};
    const rows = fields.map(f => {
      const el = control(f); els[f.name] = el;
      const row = f.type === 'checkbox'
        ? h('label.adm-checkrow.field', { 'data-field': f.name }, el, h('span', f.label), f.hint ? h('div.hint', f.hint) : null)
        : h('label.field', { 'data-field': f.name }, h('span', f.label), el, f.hint ? h('div.hint', f.hint) : null);
      return { f, row };
    });
    // confirm.expect: the text to type, or a function of the form's values (e.g. the amount).
    const want = v => (typeof confirm?.expect === 'function' ? String(confirm.expect(v) ?? '') : String(confirm?.expect ?? ''));
    const conf = confirm ? h('input.input', { name: 'confirm', id: 'adm-f-confirm', autocomplete: 'off', autocapitalize: 'none', spellcheck: false }) : null;
    const err = h('div.error-text', { 'data-form-error': '1', role: 'alert' });
    const btn = h(`button.btn.btn-${tone}.btn-block`, { type: 'submit', 'data-submit': '1', disabled: !!confirm }, submit);
    const norm = s => String(s || '').trim().replace(/^@/, '').toLowerCase();
    const values = () => Object.fromEntries(rows.map(({ f }) => [f.name, readControl(f, els[f.name])]));
    const refresh = () => {
      const v = values();
      rows.forEach(({ f, row }) => row.classList.toggle('hidden', !!f.show && !f.show(v)));
      if (confirm) { const w = want(v); conf.placeholder = w; btn.disabled = !w || norm(conf.value) !== norm(w); }
    };
    const form = h(`form.adm-form${cls ? `.${cls}` : ''}`, { novalidate: true, oninput: refresh, onchange: refresh, onsubmit: async e => {
      e.preventDefault(); err.textContent = '';
      if (btn.disabled) return;
      for (const { f, row } of rows) {
        if (row.classList.contains('hidden') || !f.required) continue;
        const val = readControl(f, els[f.name]);
        if (val === '' || val == null) { err.textContent = `${f.label} is required.`; els[f.name].focus(); return; }
      }
      btn.disabled = true; const label = btn.textContent; btn.textContent = 'Working…';
      try {
        const v = values(); if (confirm) v.confirm = conf.value.trim();
        const out = await onSubmit(v);
        done = true; s.close(); resolve(out ?? true);
      } catch (x) { err.textContent = adminErrorText(x); btn.disabled = false; btn.textContent = label; refresh(); }
    } },
      intro ? (typeof intro === 'string' ? h('p.muted.small', intro) : intro) : null,
      ...rows.map(r => r.row),
      confirm ? h('label.field.adm-confirm', h('span', confirm.label || `Type ${want({})} to confirm`), conf) : null,
      err, btn);
    const s = openSheet({ title, cls: 'sheet-admin', content: form, onClose: () => { if (!done) resolve(null); } });
    refresh();
    // The first field, unless one was picked already: on a busy device this can run late, and
    // it mustn't move what's being typed into another field.
    setTimeout(() => { if (!form.contains(document.activeElement)) (form.querySelector('input:not([type=checkbox]),textarea,select') || conf)?.focus(); }, 60);
  });
}
/** Typed confirmation only (plus an optional reason). */
export function typedConfirm({ title, message, expect, submit = 'Confirm', tone = 'danger', reason = false, onSubmit }) {
  return formSheet({ title, intro: message, submit, tone, confirm: { expect },
    fields: reason ? [{ name: 'reason', label: 'Reason (kept in the audit log)', type: 'textarea', required: true }] : [], onSubmit });
}
/** A simple information dialog. */
export function infoSheet(title, ...content) {
  return openSheet({ title, cls: 'sheet-admin', content: h('div.adm-form', ...content) });
}
/** A search field that calls onSearch after typing stops. */
export function searchInput({ placeholder = 'Search', onSearch, value = '', delay = 350, id }) {
  let t = null;
  const input = h('input.input.adm-search', { type: 'search', placeholder, value, 'data-search': id || null, autocomplete: 'off', autocapitalize: 'none', spellcheck: false,
    oninput: () => { clearTimeout(t); t = setTimeout(() => onSearch(input.value.trim()), delay); },
    onkeydown: e => { if (e.key === 'Enter') { clearTimeout(t); onSearch(input.value.trim()); } } });
  return h('div.adm-search-wrap', raw(icon('search', 18)), input);
}
/** Loads data into an element with loading and error states. render(data) → node(s). */
export async function load(el, fetcher, render) {
  mount(el, loading());
  try { const d = await fetcher(); mount(el, ...[].concat(render(d))); return d; }
  catch (e) { mount(el, errorBlock(e, () => load(el, fetcher, render))); return null; }
}

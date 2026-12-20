/**
 * sheet.js — bottom sheet (mobile) / centred dialog (desktop).
 * openSheet({ title, content, onClose }) → { close, body }
 */
import { h } from '../core/dom.js';
import { icon } from './icons.js';
import { raw } from '../core/dom.js';

const stack = [];
export function openSheet({ title, content, onClose, cls = '', dismissible = true } = {}) {
  const body = h('div.sheet-body');
  const panel = h(`div.sheet.${cls || 'sheet-default'}`, { role: 'dialog', 'aria-modal': 'true', 'aria-label': title || 'Dialog' },
    h('div.sheet-grip'),
    title ? h('div.sheet-head', h('h2.sheet-title', title),
      h('button.icon-btn.sheet-x', { 'aria-label': 'Close', onclick: () => close() }, raw(icon('close', 20)))) : null,
    body);
  const scrim = h('div.scrim', { onclick: e => { if (e.target === scrim && dismissible) close(); } }, panel);
  if (content) body.append(...[].concat(content));
  document.body.appendChild(scrim);
  requestAnimationFrame(() => scrim.classList.add('open'));
  const onKey = e => { if (e.key === 'Escape' && dismissible && stack.at(-1) === api) close(); };
  document.addEventListener('keydown', onKey);
  let closed = false;
  function close() {
    if (closed) return; closed = true;
    document.removeEventListener('keydown', onKey);
    stack.splice(stack.indexOf(api), 1);
    scrim.classList.remove('open');
    setTimeout(() => scrim.remove(), 250);
    onClose?.();
  }
  const api = { close, body, panel };
  stack.push(api);
  return api;
}
export function closeAllSheets() { [...stack].forEach(s => s.close()); }

/** Promise-based confirm dialog. */
export function confirmSheet({ title, message, confirm = 'Confirm', danger = false }) {
  return new Promise(resolve => {
    let done = false;
    const s = openSheet({ title, cls: 'sheet-confirm', onClose: () => { if (!done) resolve(false); },
      content: [
        h('p.muted', message),
        h('div.row.gap.end',
          h('button.btn.btn-ghost', { onclick: () => { done = true; resolve(false); s.close(); } }, 'Cancel'),
          h(`button.btn.${danger ? 'btn-danger' : 'btn-primary'}`, { 'data-confirm': '1', onclick: () => { done = true; resolve(true); s.close(); } }, confirm)),
      ] });
  });
}

/** Action menu: items = [{ label, icon, danger, onClick }] */
export function actionSheet(title, items) {
  const s = openSheet({ title, cls: 'sheet-actions', content: h('div.action-list', items.filter(Boolean).map(it =>
    h(`button.action-item${it.danger ? '.danger' : ''}`, { onclick: () => { s.close(); it.onClick(); } },
      it.icon ? raw(icon(it.icon, 20)) : null, h('span', it.label)))) });
  return s;
}

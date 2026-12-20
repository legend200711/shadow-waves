/**
 * dom.js — tiny, XSS-safe element builder.
 * Strings passed as children become text nodes, never HTML.
 * Use `raw(html)` only for trusted, static markup (icons).
 */
const RAW = Symbol('raw');
export const raw = html => ({ [RAW]: html });

export function h(tag, attrs, ...children) {
  // tag syntax: 'name.class1.class2#id' (the #id part is optional and may come anywhere)
  let id = null;
  tag = tag.replace(/#([\w-]+)/, (_, x) => { id = x; return ''; });
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (classes.length) el.className = classes.join(' ');
  if (id) el.id = id;
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs) || attrs[RAW] !== undefined)) {
    children.unshift(attrs); attrs = null;
  }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = [el.className, v].filter(Boolean).join(' ');
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'ref' && typeof v === 'function') v(el);
    else if (k in el && typeof v !== 'string' && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, children);
  return el;
}

export function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    if (c instanceof Node) el.appendChild(c);
    else if (typeof c === 'object' && c[RAW] !== undefined) el.insertAdjacentHTML('beforeend', c[RAW]);
    else el.appendChild(document.createTextNode(String(c)));
  }
  return el;
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
export function mount(el, ...children) { clear(el); return append(el, children); }

/** Only allow http(s)/blob/data-image URLs into src/href attributes. */
export function safeUrl(u) {
  if (!u || typeof u !== 'string') return '';
  if (/^(https?:|blob:)/i.test(u)) return u;
  if (/^data:image\//i.test(u)) return u;
  if (u.startsWith('/') || u.startsWith('#')) return u;
  return '';
}

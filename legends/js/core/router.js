/**
 * router.js — hash router. Routes look like  '#/legend/:uid'.
 * A view module exports `render(root, ctx)` and may return a cleanup function.
 */
const routes = [];
let current = { cleanup: null, path: null };
let outlet = null;
let guard = null;

export function route(pattern, loader, opts = {}) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
  routes.push({ pattern, re, keys, loader, opts });
}
export function setOutlet(el) { outlet = el; }
export function setGuard(fn) { guard = fn; }
export function navigate(path, { replace = false } = {}) {
  const hash = '#' + path;
  if (replace) history.replaceState(null, '', hash); else if (location.hash !== hash) { location.hash = hash; return; }
  resolve();
}
let depth = 0;
export function back(fallback = '/home') {
  if (depth > 1) history.back(); else navigate(fallback, { replace: true });
}
export function currentPath() { return (location.hash.slice(1) || '/home').split('?')[0]; }

export async function resolve() {
  const full = location.hash.slice(1) || '/home';
  const [path, qs] = full.split('?');
  let match = null, params = {};
  for (const r of routes) {
    const m = path.match(r.re);
    if (m) { match = r; r.keys.forEach((k, i) => params[k] = decodeURIComponent(m[i + 1])); break; }
  }
  if (!match) { navigate('/home', { replace: true }); return; }
  if (guard) {
    const redirect = guard(match, path);
    if (redirect && redirect !== path) { navigate(redirect, { replace: true }); return; }
  }
  const token = Symbol();
  current.token = token;
  try { current.cleanup?.(); } catch (e) { console.error('[router] cleanup', e); }
  current.cleanup = null;
  const mod = await match.loader();
  if (current.token !== token) return; // navigated again while loading
  // Each render gets its own container: an async view that finishes after the user
  // has already navigated away writes into a detached node, never over the new page.
  const view = document.createElement('div');
  view.className = 'route-view';
  outlet.replaceChildren(view);
  outlet.dataset.route = match.pattern.split('/')[1] || 'home';
  window.scrollTo(0, 0);
  const ctx = { params, query: new URLSearchParams(qs || ''), path };
  let cleanup = null;
  try {
    cleanup = (await mod.render(view, ctx)) || null;
  } catch (e) {
    if (current.token === token) {
      console.error('[router] render failed', e);
      const { renderError } = await import('../ui/components.js');
      view.replaceChildren(renderError(e));
    }
  }
  if (current.token !== token) { try { cleanup?.(); } catch {} return; }
  current.cleanup = cleanup;
  current.path = path;
  depth++;
  document.dispatchEvent(new CustomEvent('legends:route', { detail: { path, pattern: match.pattern } }));
}

export function startRouter() {
  window.addEventListener('hashchange', resolve);
  resolve();
}

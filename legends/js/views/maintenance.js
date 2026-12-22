/** maintenance.js — shown to everyone but admins while the Admin Control Center has maintenance mode on. */
import { h, raw } from '../core/dom.js';
// Namespace import: a tab opened before the new logo still holds the old icons module, without
// logoArt. Its screens then show the old crest instead of failing to load.
import * as Icons from '../ui/icons.js';
import { platform } from '../services/platform.js';
import { logout } from '../services/auth.js';

export function render(root) {
  const text = h('p.muted');
  root.append(h('div.auth', h('div.auth-card.glass', { 'data-maintenance': '1' },
    h('div.auth-brand', raw(Icons.logoArt ? Icons.logoArt(132) : Icons.logo(48)), h('h2', 'LEGENDS is under maintenance'), h('div.auth-tag', 'We\'ll be back shortly.')),
    text,
    h('button.btn.btn-ghost.btn-block', { onclick: () => logout() }, 'Sign out'))));
  return platform.subscribe(s => { text.textContent = s.features?.maintenanceMessage || 'The LEGENDS team is improving the platform. Please check back in a little while.'; });
}

/**
 * restricted.js — what a suspended or banned Legend sees (#/restricted), and the details of a
 * live restriction (#/restricted?type=live): the reason, the end date, and an appeal.
 * The restriction itself is enforced by the security rules and the Worker, not by this screen.
 */
import { h, raw, mount } from '../core/dom.js';
import { icon } from '../ui/icons.js';
// Namespace import: a tab opened before the new logo still holds the old icons module, without
// logoArt. Its screens then show the old crest instead of failing to load.
import * as Icons from '../ui/icons.js';
import { navigate } from '../core/router.js';
import { logout } from '../services/auth.js';
import { accountStatus, sendAppeal } from '../services/presence.js';
import { errMsg, toast } from '../ui/toast.js';
import { toDate } from '../core/format.js';

const when = v => { const d = toDate(v); return d && !isNaN(d) ? d.toLocaleString(undefined, { month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''; };

export function render(root, { query }) {
  const live = query.get('type') === 'live';
  const card = h('div.auth-card.glass.restricted-card', { 'data-restricted': live ? 'live' : 'account' }, h('div.loader', h('div.spinner')));
  root.append(h('div.auth.restricted', card));
  const paint = s => {
    const r = live ? s.live : s.account;
    if (!r) {
      mount(card, h('div.auth-brand', raw(Icons.logoArt ? Icons.logoArt(124) : Icons.logo(44))), h('h2', live ? 'You can go live' : 'Your account is active'),
        h('p.muted', live ? 'There is no live restriction on your account.' : 'There are no restrictions on your account.'),
        h('button.btn.btn-primary.btn-block', { onclick: () => navigate('/home', { replace: true }) }, 'Go to LEGENDS'));
      return;
    }
    const banned = !live && r.status === 'banned';
    const title = live ? 'You can\'t go live right now' : banned ? 'Your account is banned' : 'Your account is suspended';
    const until = r.until ? when(r.until) : '';
    const appeal = s.appeal && (!r.case || s.appeal.caseId === r.case.id) ? s.appeal : null;
    const msg = h('textarea.textarea', { rows: 4, maxlength: 1000, placeholder: 'Tell the LEGENDS team why this should be reviewed.' });
    const err = h('div.error-text', { role: 'alert' });
    const send = h('button.btn.btn-primary.btn-block', { 'data-appeal-send': '1', onclick: async () => {
      err.textContent = ''; send.disabled = true;
      try { await sendAppeal(msg.value.trim(), live ? 'live' : 'account'); toast('Your appeal was sent.', { type: 'success' }); load(); }
      catch (e) { err.textContent = errMsg(e); send.disabled = false; }
    } }, 'Send appeal');
    mount(card,
      h('div.auth-brand', raw(Icons.logoArt ? Icons.logoArt(124) : Icons.logo(44))),
      h('div.restricted-ico', raw(icon(live ? 'live' : banned ? 'block' : 'lock', 28))),
      h('h2', title),
      h('p.muted', banned ? 'This ban has no end date.' : until ? `Until ${until}.` : ''),
      r.case?.reason ? h('div.notice', h('div', h('b', 'Reason: '), r.case.reason)) : null,
      r.case?.message ? h('p.small', r.case.message) : null,
      h('p.small.muted', live ? 'You can still use the rest of LEGENDS.' : 'While your account is restricted you can\'t post, message, comment, follow, send gifts or go live.'),
      appeal
        ? h('div.notice.info', { 'data-appeal-status': appeal.status }, h('div',
          h('b', appeal.status === 'open' ? 'Your appeal is being reviewed.' : appeal.status === 'approved' ? 'Your appeal was approved.' : 'Your appeal was denied.'),
          appeal.response ? h('p.small', appeal.response) : null))
        : r.case ? h('div.restricted-appeal', h('label.field', h('span', 'Appeal this decision'), msg), err, send) : null,
      live ? h('button.btn.btn-ghost.btn-block', { onclick: () => navigate('/home') }, 'Back to LEGENDS')
        : h('button.btn.btn-ghost.btn-block', { onclick: () => logout() }, 'Sign out'));
  };
  const load = () => accountStatus().then(paint).catch(e => mount(card, h('p.error-text', errMsg(e)), h('button.btn.btn-block', { onclick: load }, 'Try again'),
    live ? null : h('button.btn.btn-ghost.btn-block', { onclick: () => logout() }, 'Sign out')));
  load();
  // When the restriction is lifted while this screen is open, the app (app.js) takes the Legend home.
}

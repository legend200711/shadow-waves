/** Delete account: says what goes and what stays, and sends the request to the LEGENDS team (also from delete-account.html). */
import { h, raw, mount } from '../core/dom.js';
import { icon } from '../ui/icons.js';
import { store } from '../core/store.js';
import { submitReport } from '../services/reports.js';
import { pageHeader } from '../ui/components.js';
import { errMsg } from '../ui/toast.js';

export function render(root) {
  const { user, profile } = store.get();
  const box = h('div');
  const li = t => h('li', t);
  const word = h('input.input', { id: 'delWord', autocomplete: 'off', autocapitalize: 'characters', 'aria-label': 'Type DELETE to confirm' });
  const err = h('div.error-text', { role: 'alert' });
  const btn = h('button.btn.btn-danger.btn-block', { type: 'submit', disabled: true, 'data-delete-send': '1' }, 'Request deletion');
  word.addEventListener('input', () => { btn.disabled = word.value.trim().toUpperCase() !== 'DELETE'; });
  mount(box, h('form', { onsubmit: async e => {
    e.preventDefault(); if (btn.disabled) return;
    btn.disabled = true; err.textContent = '';
    try {
      await submitReport({ type: 'account_deletion', targetId: user.uid, targetUid: user.uid, reason: 'Account deletion request', details: `@${profile?.username || '(no name yet)'} asked for their own account to be deleted.` });
      mount(box, h('div.set-group', { 'data-delete-done': '1' }, h('div.set-row', raw(icon('check', 20)), h('div.grow',
        h('div', 'We have your request'), h('div', 'Your account will be deleted within 30 days. You can keep using LEGENDS, or sign out, until then.')))));
    } catch (x) { err.textContent = errMsg(x); btn.disabled = false; }
  } },
  h('p', 'This deletes your LEGENDS account for good. It can\'t be undone.'),
  h('div.label', 'What is deleted'),
  h('ul', li('Your sign-in, Legend File, name, pictures and settings'), li('Your posts, replays, clips, comments and messages'), li('Your follows, Flames, Daily Flames and battle records'), li('Your Shadow Coins and anything you unlocked. Coins you haven\'t used are lost')),
  h('div.label', 'What we have to keep'),
  h('ul', li('Records of purchases, gifts, earnings and payouts, for accounting, refunds and disputes'), li('Records about safety, such as reports and bans, for as long as they are needed')),
  h('p.muted.small', 'If you have earnings to cash out, do that first. More in the ', h('a', { href: 'privacy.html' }, 'Privacy Policy'), '.'),
  h('label.field', h('span', 'Type DELETE to confirm'), word), err, btn));
  root.append(h('div.page.delete-account', pageHeader('Delete account', { back: true }), box));
}

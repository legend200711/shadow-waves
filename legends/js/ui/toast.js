import { h } from '../core/dom.js';
let host;
export function toast(msg, { type = 'info', ms = 3200, action = null } = {}) {
  if (!host) { host = h('div.toasts', { role: 'status', 'aria-live': 'polite' }); document.body.appendChild(host); }
  const t = h(`div.toast.toast-${type}`, msg,
    action ? h('button.toast-action', { onclick: () => { action.onClick(); t.remove(); } }, action.label) : null);
  host.appendChild(t);
  requestAnimationFrame(() => t.classList.add('in'));
  setTimeout(() => { t.classList.remove('in'); setTimeout(() => t.remove(), 300); }, ms);
  return t;
}
/** Turn a Firebase/network error into a human message. */
export function errMsg(e) {
  const code = e?.code || '';
  const map = {
    'auth/invalid-credential': 'Email or password is incorrect.',
    'auth/wrong-password': 'Email or password is incorrect.',
    'auth/user-not-found': 'No Legend found with that email.',
    'auth/email-already-in-use': 'That email already has a Legends account.',
    'auth/weak-password': 'Password must be at least 8 characters.',
    'auth/invalid-email': 'Enter a valid email address.',
    'auth/too-many-requests': 'Too many attempts. Please wait and try again.',
    'auth/network-request-failed': 'Network error — check your connection.',
    'auth/popup-closed-by-user': 'Sign-in window was closed.',
    'auth/requires-recent-login': 'Please sign in again to do that.',
    'auth/unauthorized-domain': 'This domain is not authorised for sign-in yet (Firebase console → Authorized domains).',
    'permission-denied': 'You don\'t have permission to do that.',
    'unavailable': 'Legends servers are unreachable. Check your connection.',
    'failed-precondition': 'The database needs an index for this view (deploy firestore indexes).',
  };
  return map[code] || e?.userMessage || e?.message || 'Something went wrong.';
}

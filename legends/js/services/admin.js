/**
 * admin.js — the app's client for the Admin Control Center (Worker /legends/admin/*).
 *
 * Every call carries the Firebase ID token and the admin session token. The Worker checks both,
 * the admin's role and the operation's permission on every request: what the app shows or hides
 * is only convenience, never the security check. The session token lives in sessionStorage (this
 * tab only) and is dropped on sign-out, when it expires, or when the Worker refuses it.
 */
import { auth } from '../core/firebase.js';
import { WORKER_URL } from '../core/config.js';

const KEY = 'legends.adminSession';
const listeners = new Set();
let session = null;
try { session = JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch { session = null; }

function saveSession(s) {
  session = s;
  try { if (s) sessionStorage.setItem(KEY, JSON.stringify(s)); else sessionStorage.removeItem(KEY); } catch {}
}
/** fn(event) for 'expired' (the Worker refused the session) and 'signed-out'. */
export const onAdminSession = fn => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = e => listeners.forEach(fn => { try { fn(e); } catch {} });
export const currentSession = () => (session && session.uid === auth.currentUser?.uid && Date.now() < session.expiresAt ? session : null);

const MESSAGES = {
  stop_below_limit: 'The phone to phone limit must be the same as the saver mode limit, or higher (or 0 for never).',
  unauthenticated: 'Your sign-in has expired. Sign in again.',
  not_admin: 'This account has no access to the Admin Control Center.',
  session_required: 'Sign in to the Admin Control Center first.',
  session_expired: 'Your admin session ended. Sign in again.',
  reauth_required: 'For your security, confirm your sign-in again.',
  mfa_required: 'Enter the 6-digit code from your authenticator app.',
  mfa_invalid: 'That code isn\'t right. Check your authenticator app and try again.',
  mfa_locked: 'Too many wrong codes. Wait a few minutes, or ask the owner to reset your two-factor sign-in.',
  mfa_enrollment_required: 'Turn on two-factor sign-in to continue.',
  forbidden: 'Your role doesn\'t include this.',
  rate_limited: 'Slow down: too many actions in a short time. Try again shortly.',
  confirmation_required: 'Type the confirmation exactly as shown.',
  reason_required: 'Give a reason (at least a few words).',
  response_required: 'Write a short answer for the Legend.',
  target_outranks_you: 'You can\'t act on an admin with an equal or higher role.',
  target_is_owner: 'This is the owner\'s account: no other admin can do this to it.',
  cannot_target_yourself: 'You can\'t do this to your own account.',
  cannot_change_own_role: 'Nobody can change their own role.',
  owner_role_permanent: 'The owner role is permanent: it can\'t be given, changed or removed.',
  account_restricted: 'This account is suspended or banned.',
  insufficient_balance: 'That would make the balance negative.',
  bad_amount: 'Enter a whole number of coins (promotional coins are positive).',
  already_reversed: 'This gift was already refunded or charged back.',
  not_reversible: 'This gift can\'t be reversed: its record isn\'t a completed paid gift.',
  own_gift: 'You can\'t reverse a gift you sent, received or hosted.',
  owner_only_amount: 'Only the owner can reverse a gift this large.',
  not_pending: 'This request was already decided.',
  cannot_approve_own_request: 'You can\'t approve your own request.',
  gift_exists: 'A gift with that name already exists.',
  image_required: 'A new gift needs an image.',
  built_in_gift: 'Built-in gifts can be turned off, not deleted.',
  unsupported_type: 'That file type isn\'t supported.',
  too_large: 'That file is too large.',
  battle_running: 'A battle is on right now. Wait until it has ended, then try again.',
  not_live: 'That live has already ended.',
  not_found: 'Not found. It may have been removed.',
  user_not_found: 'That account doesn\'t exist.',
  conflict: 'Something changed at the same moment. Refresh and try again.',
  busy: 'The server is busy. Try again.',
  already_enabled: 'Two-factor sign-in is already on.',
  setup_expired: 'The setup took too long. Start again.',
  required_by_policy: 'The owner requires two-factor sign-in for all admins.',
  enable_your_2fa_first: 'Turn on your own two-factor sign-in before requiring it for everyone.',
  not_open: 'This appeal was already decided.',
  no_recipients: 'No one to send this to.',
  duplicate_category: 'Two categories have the same name.',
  not_banned: 'This account isn\'t banned.',
  not_suspended: 'This account isn\'t suspended.',
  not_live_restricted: 'This account isn\'t restricted from going live.',
  bad_role: 'Pick a role.',
  not_configured: 'The admin server isn\'t configured (service account secrets missing).',
};
export function adminErrorText(e) {
  if (!e) return '';
  const base = MESSAGES[e.code] || e.userMessage || e.message || 'Something went wrong.';
  if (e.code === 'forbidden' && e.extra?.perm) return `${base} (${e.extra.perm})`;
  if (e.code === 'confirmation_required' && e.extra?.expected) return `Type ${e.extra.expected} to confirm.`;
  if (e.code === 'rate_limited' && e.extra?.retryAfter) return `${base} (${e.extra.retryAfter}s)`;
  if (e.code === 'bad_request' && e.extra?.field) return `Check the ${e.extra.field} field.`;
  return base;
}

async function send(op, body, { form = null } = {}) {
  const user = auth.currentUser;
  if (!user) throw Object.assign(new Error('unauthenticated'), { code: 'unauthenticated' });
  const go = async fresh => {
    const idToken = await user.getIdToken(fresh);
    if (form) {
      form.set('idToken', idToken);
      if (session?.token) form.set('session', session.token);
      return fetch(`${WORKER_URL}/legends/admin/${op}`, { method: 'POST', body: form });
    }
    return fetch(`${WORKER_URL}/legends/admin/${op}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, idToken, session: session?.token || null }),
    });
  };
  let res;
  try {
    res = await go(false);
    if (res.status === 401) {
      const peek = await res.clone().json().catch(() => ({}));
      if (peek.error === 'unauthenticated') res = await go(true);
    }
  } catch { throw Object.assign(new Error('network'), { code: 'network', userMessage: 'The admin server is unreachable. Check your connection.' }); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const { error, ...extra } = data;
    const err = Object.assign(new Error(error || `http_${res.status}`), { code: error || `http_${res.status}`, status: res.status, extra });
    if (['session_expired', 'session_required'].includes(err.code) || (err.code === 'not_admin' && session)) { saveSession(null); emit('expired'); }
    throw err;
  }
  return data;
}

/** Calls one admin operation: admin('users/search', { q }). */
export const admin = (op, args = {}) => send(op, args);

/** My admin role (no session needed): { admin, mfa: { enrolled, required } }. Throws not_admin. */
export const adminMe = () => send('me', {});

/** Starts an admin session (code: the authenticator or a recovery code when 2FA is on). */
export async function startAdminSession({ code } = {}) {
  const r = await send('session', code ? { code } : {});
  saveSession({ token: r.session, uid: auth.currentUser.uid, expiresAt: r.expiresAt, limited: r.limited || null, role: r.admin.role });
  return r;
}
export function markSessionFull() { if (session) saveSession({ ...session, limited: null }); }
export async function endAdminSession() {
  if (session) await send('session/end', {}).catch(() => {});
  saveSession(null);
  emit('signed-out');
}
/** Forget the session locally (e.g. on app sign-out); the Worker ends it at its timeout. */
export function dropAdminSession() { saveSession(null); }

/** Uploads a gift image or animation to R2 (multipart). */
export function uploadGiftAsset(file, kind) {
  const form = new FormData();
  form.set('kind', kind);
  form.set('file', file, file.name || `${kind}`);
  return send('gifts/upload', null, { form });
}

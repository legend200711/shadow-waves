/**
 * actions.js — the account actions of the Admin Control Center, shared by the user, moderation
 * and live screens. Each opens a dialog, runs the Worker operation, and resolves with its
 * result (null when closed). Restricting actions need the account's @name typed: the Worker
 * checks that too, plus the role and the permission.
 */
import { h } from '../../core/dom.js';
import { toast } from '../toast.js';
import { admin } from '../../services/admin.js';
import { formSheet } from './kit.js';
import { ROLES, ASSIGNABLE_ROLES, PERMISSIONS, ROLE_PERMISSIONS, isGrantable, WALLET_LIMITS } from '../../../shared/admin-roles.js';

export const handle = u => String(u?.username || u?.uid || '').toLowerCase();
const who = u => `${u.displayName || u.name || 'this Legend'}${u.username ? ` (@${u.username})` : ''}`;
const nameConfirm = u => ({ expect: handle(u), label: `Type ${u.username ? '@' + u.username : 'the account id'} to confirm` });
const done = (msg, r) => { if (r) toast(msg, { type: 'success' }); return r; };

const DAYS = [['1', '1 day'], ['3', '3 days'], ['7', '7 days'], ['14', '14 days'], ['30', '30 days'], ['90', '90 days']];
const reasonField = (label = 'Reason (kept in the audit log)') => ({ name: 'reason', label, type: 'textarea', required: true, hint: 'At least 5 characters. Only admins see this.' });
const messageField = { name: 'message', label: 'Message to the Legend (optional)', type: 'textarea', hint: 'Shown on their restricted screen and in their notifications.' };

export async function warnUser(u, { reportId } = {}) {
  const r = await formSheet({
    title: `Warn ${who(u)}`, submit: 'Send warning', tone: 'primary',
    intro: 'A warning is added to the account record and sent to the Legend as a notification. It does not restrict anything.',
    fields: [reasonField(), { name: 'message', label: 'Message to the Legend', type: 'textarea', required: true }],
    onSubmit: v => admin('users/warn', { uid: u.uid, reason: v.reason, message: v.message, reportId }),
  });
  return done('Warning sent.', r);
}
export async function suspendUser(u, { reportId } = {}) {
  const r = await formSheet({
    title: `Suspend ${who(u)}`, submit: 'Suspend account', tone: 'danger', confirm: nameConfirm(u),
    intro: 'While suspended the Legend can sign in only to see why and to appeal. They can\'t post, message, comment, follow, gift or go live. Their live ends now.',
    fields: [{ name: 'days', label: 'Length', type: 'select', options: DAYS, value: '7' }, reasonField(), messageField],
    onSubmit: v => admin('users/suspend', { uid: u.uid, days: Number(v.days), reason: v.reason, message: v.message, confirm: v.confirm, reportId }),
  });
  return done('Account suspended.', r);
}
export async function banUser(u, { reportId } = {}) {
  const r = await formSheet({
    title: `Ban ${who(u)}`, submit: 'Ban account', tone: 'danger', confirm: nameConfirm(u),
    intro: 'A ban has no end date. The Legend can sign in only to see why and to appeal, unless you also block sign-in.',
    fields: [reasonField(), messageField,
      { name: 'blockSignIn', label: 'Also block sign-in (signs them out on every device)', type: 'checkbox', hint: 'Then they can\'t open the app to appeal: they have to contact support.' }],
    onSubmit: v => admin('users/ban', { uid: u.uid, reason: v.reason, message: v.message, blockSignIn: v.blockSignIn, confirm: v.confirm, reportId }),
  });
  return done('Account banned.', r);
}
export async function liftRestriction(u, kind) {
  const op = { restore: 'users/restore', unban: 'users/unban', live: 'live/unrestrict' }[kind];
  const title = { restore: 'Restore account', unban: 'Unban account', live: 'Allow going live again' }[kind];
  const r = await formSheet({
    title: `${title}: ${who(u)}`, submit: title, tone: 'primary',
    fields: [reasonField(), { name: 'message', label: 'Message to the Legend (optional)', type: 'textarea' }],
    onSubmit: v => admin(op, { uid: u.uid, reason: v.reason, message: v.message }),
  });
  return done(kind === 'unban' ? 'Ban lifted.' : kind === 'live' ? 'The Legend can go live again.' : 'Account restored.', r);
}
export async function restrictLive(u, { reportId } = {}) {
  const r = await formSheet({
    title: `Restrict live: ${who(u)}`, submit: 'Restrict going live', tone: 'danger', confirm: nameConfirm(u),
    intro: 'The Legend keeps their account but can\'t go live until the restriction ends.',
    fields: [{ name: 'days', label: 'Length', type: 'select', options: DAYS, value: '7' }, reasonField(), messageField,
      { name: 'endLive', label: 'End their live now if they are live', type: 'checkbox', value: true }],
    onSubmit: v => admin('live/restrict', { uid: u.uid, days: Number(v.days), reason: v.reason, message: v.message, endLive: v.endLive, confirm: v.confirm, reportId }),
  });
  return done('Going live is restricted.', r);
}
export async function endLive(room, { reportId } = {}) {
  const u = { uid: room.host, username: room.hostUsername, displayName: room.hostName };
  const r = await formSheet({
    title: `End the live of ${who(u)}`, submit: 'End broadcast', tone: 'danger', confirm: nameConfirm(u),
    intro: 'The broadcast stops for everyone. Co-hosts leave the stage; a running battle is cancelled with its tap scores kept. The host is told why.',
    fields: [reasonField(), { name: 'message', label: 'Message to the host (optional)', type: 'textarea' }],
    onSubmit: v => admin('live/end', { host: room.host, reason: v.reason, message: v.message, confirm: v.confirm, reportId }),
  });
  return done('The live has ended.', r);
}
export async function adjustCoins(u, me, type = 'promo') {
  const can = p => me.permissions.includes(p);
  const types = [can('wallets.promo') ? ['promo', 'Promotional coins (adds coins)'] : null, can('wallets.correct') ? ['correction', 'Balance correction (adds or removes)'] : null].filter(Boolean);
  if (!types.length) return null;
  if (!types.some(([t]) => t === type)) type = types[0][0];
  const limit = me.role === 'owner' ? null : type === 'promo' ? WALLET_LIMITS.promoPerOp : WALLET_LIMITS.correctionPerOp;
  const r = await formSheet({
    title: `Coins: ${who(u)}`, submit: 'Apply', tone: 'gold',
    intro: h('div', h('p.muted.small', 'Every change is recorded with its reason in the wallet\'s history and the audit log. Coins never go below zero.'),
      me.role === 'owner' ? null : h('p.muted.small', `Over ${WALLET_LIMITS.promoPerOp.toLocaleString('en-US')} promotional coins (${WALLET_LIMITS.promoPerDay.toLocaleString('en-US')} a day) or ${WALLET_LIMITS.correctionPerOp.toLocaleString('en-US')} corrected coins needs the owner\'s approval: the request waits until the owner decides.`)),
    fields: [
      { name: 'type', label: 'Type', type: 'select', options: types, value: type },
      { name: 'amount', label: 'Coins (a correction can be negative, e.g. -250)', type: 'number', required: true, step: 1, hint: limit ? `Up to ${limit.toLocaleString('en-US')} without approval.` : null },
      reasonField(),
      { name: 'userMessage', label: 'Note to the Legend (optional)', type: 'textarea' },
    ],
    // The amount, typed again, is the confirmation (the Worker checks it).
    confirm: { expect: v => (v.amount == null || !Number.isFinite(v.amount) ? '' : String(v.amount)), label: 'Type the amount again to confirm' },
    onSubmit: v => admin('wallets/adjust', { uid: u.uid, type: v.type, amount: v.amount, reason: v.reason, userMessage: v.userMessage, confirm: v.confirm }),
    cls: 'adm-coins-form',
  });
  if (!r) return null;
  toast(r.pending ? 'Request sent to the owner for approval.' : `Done. New balance: ${Number(r.after).toLocaleString('en-US')} coins.`, { type: 'success', ms: 5000 });
  return r;
}

export async function setRole(u, current = null) {
  const perms = PERMISSIONS.filter(p => isGrantable(p.id));
  const r = await formSheet({
    title: `${current ? 'Change role' : 'Make admin'}: ${who(u)}`, submit: current ? 'Change role' : 'Grant role', tone: 'primary', confirm: nameConfirm(u),
    intro: 'Only the owner can grant or change admin roles. The Legend is notified, and has to turn on two-factor sign-in if the policy requires it.',
    fields: [
      { name: 'role', label: 'Role', type: 'select', options: ASSIGNABLE_ROLES.map(r => [r, `${ROLES[r].label} — ${ROLES[r].desc}`]), value: current?.role || 'moderator' },
      { name: 'permissions', label: 'Super Admin permissions', type: 'checks', options: perms.map(p => [p.id, `${p.group}: ${p.label}`]), value: current?.role === 'super_admin' ? current.permissions : ROLE_PERMISSIONS.super_admin || [], show: v => v.role === 'super_admin' },
      { name: 'reason', label: 'Note (kept in the audit log)', type: 'textarea' },
    ],
    onSubmit: v => admin('roles/set', { uid: u.uid, role: v.role, permissions: v.role === 'super_admin' ? v.permissions : null, reason: v.reason, confirm: v.confirm }),
  });
  return done('Role saved.', r);
}
export async function removeRole(u) {
  const r = await formSheet({
    title: `Remove admin access: ${who(u)}`, submit: 'Remove access', tone: 'danger', confirm: nameConfirm(u),
    intro: 'Their admin sessions end immediately.',
    fields: [{ name: 'reason', label: 'Reason (kept in the audit log)', type: 'textarea' }],
    onSubmit: v => admin('roles/remove', { uid: u.uid, reason: v.reason, confirm: v.confirm }),
  });
  return done('Admin access removed.', r);
}
export async function reset2fa(u) {
  const r = await formSheet({
    title: `Reset two-factor sign-in: ${who(u)}`, submit: 'Reset', tone: 'danger', confirm: nameConfirm(u),
    intro: 'Use this when an admin lost their authenticator and recovery codes. Their admin sessions end; they set up two-factor sign-in again on their next sign-in.',
    fields: [reasonField()],
    onSubmit: v => admin('2fa/reset', { uid: u.uid, reason: v.reason, confirm: v.confirm }),
  });
  return done('Two-factor sign-in reset.', r);
}

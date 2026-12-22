/**
 * admin-roles.js — Admin Control Center roles and permissions.
 * Imported by the Worker (worker/admin-api.js), which enforces them on every request, and by the
 * browser (services/admin.js), which only uses them to decide what to show. Showing or hiding
 * something in the app is never a security check: the Worker re-checks every operation.
 *
 * Roles live in Firestore adminRoles/{uid} ({ role, permissions? }), which no app user can read
 * or write. The OWNER is one account, pinned in the Worker (admin-api.js OWNER_UID), never in the
 * database; the owner assigns every other role.
 */
export const ROLES = {
  owner:         { label: 'Owner',         desc: 'Full access. One permanent account; no one can give, change or remove it.' },
  super_admin:   { label: 'Super Admin',   desc: 'Configurable administrative access.' },
  moderator:     { label: 'Moderator',     desc: 'Moderation tools: reports, warnings, suspensions, bans, appeals, livestreams.' },
  finance_admin: { label: 'Finance Admin', desc: 'Wallets, transactions, promotional coins and gift prices.' },
  support_admin: { label: 'Support Admin', desc: 'Account support and troubleshooting.' },
};
/** Roles the owner can assign from the Control Center (never owner: that role is permanent). */
export const ASSIGNABLE_ROLES = ['super_admin', 'moderator', 'finance_admin', 'support_admin'];

export const PERMISSIONS = [
  { id: 'dashboard.view',  group: 'Dashboard',     label: 'View the dashboard and platform health' },
  { id: 'users.view',      group: 'Users',         label: 'Search users and view account information' },
  { id: 'users.history',   group: 'Users',         label: 'Review account history' },
  { id: 'users.warn',      group: 'Users',         label: 'Send warnings' },
  { id: 'users.suspend',   group: 'Users',         label: 'Suspend and restore accounts' },
  { id: 'users.ban',       group: 'Users',         label: 'Ban and unban accounts' },
  { id: 'wallets.view',    group: 'Coins',         label: 'View balances and transactions' },
  { id: 'wallets.promo',   group: 'Coins',         label: 'Issue promotional coins' },
  { id: 'wallets.correct', group: 'Coins',         label: 'Correct balances' },
  { id: 'gifts.manage',    group: 'Gifts',         label: 'Add, edit, price, enable and disable gifts' },
  { id: 'live.view',       group: 'Livestreams',   label: 'View livestreams, hosts, co-hosts and viewers' },
  { id: 'live.manage',     group: 'Livestreams',   label: 'End broadcasts and restrict going live' },
  { id: 'battles.view',    group: 'Battles',       label: 'View battles, teams, taps and history' },
  { id: 'moderation.view', group: 'Moderation',    label: 'View reports and moderation cases' },
  { id: 'moderation.act',  group: 'Moderation',    label: 'Resolve reports and remove content' },
  { id: 'appeals.manage',  group: 'Moderation',    label: 'Decide appeals' },
  { id: 'notify.targeted', group: 'Notifications', label: 'Send notifications to chosen users' },
  { id: 'notify.announce', group: 'Notifications', label: 'Platform-wide announcements' },
  { id: 'analytics.view',  group: 'Analytics',     label: 'View analytics' },
  { id: 'settings.manage', group: 'Settings',      label: 'Feature management and application settings' },
  { id: 'audit.view',      group: 'Security',      label: 'View the audit log' },
];
/** Never assignable: only an owner has these. */
export const OWNER_ONLY = [
  { id: 'roles.manage',    group: 'Security', label: 'Assign and change administrator roles' },
  { id: 'security.manage', group: 'Security', label: 'Admin security policy, sessions and 2FA resets' },
  { id: 'wallets.approve', group: 'Coins',    label: 'Approve adjustments above an admin\'s limit' },
];
const GRANTABLE = PERMISSIONS.map(p => p.id);
const ALL = [...GRANTABLE, ...OWNER_ONLY.map(p => p.id)];

export const ROLE_PERMISSIONS = {
  owner: ALL,
  super_admin: GRANTABLE, // the default; the owner can turn any of these off per super admin
  moderator: ['dashboard.view', 'users.view', 'users.history', 'users.warn', 'users.suspend', 'users.ban',
    'live.view', 'live.manage', 'battles.view', 'moderation.view', 'moderation.act', 'appeals.manage'],
  finance_admin: ['dashboard.view', 'users.view', 'wallets.view', 'wallets.promo', 'wallets.correct',
    'gifts.manage', 'analytics.view', 'audit.view'],
  support_admin: ['dashboard.view', 'users.view', 'users.history', 'users.warn', 'wallets.view',
    'moderation.view', 'appeals.manage', 'notify.targeted'],
};
/** How senior a role is, for "who may act on whom" (a moderator can't suspend a super admin). */
export const RANK = { owner: 100, super_admin: 50, finance_admin: 20, moderator: 20, support_admin: 10 };

/** The permissions a role record grants. A super admin's list is the owner's choice (grantable only). */
export function permissionsFor(rec) {
  if (!rec || !ROLES[rec.role]) return [];
  if (rec.role === 'super_admin' && Array.isArray(rec.permissions)) return rec.permissions.filter(p => GRANTABLE.includes(p));
  return ROLE_PERMISSIONS[rec.role].slice();
}
export const isGrantable = p => GRANTABLE.includes(p);

/** Wallet adjustment limits for admins other than the owner (larger ones wait for the owner's approval). */
export const WALLET_LIMITS = { promoPerOp: 10000, promoPerDay: 50000, correctionPerOp: 5000, maxPerOp: 1000000 };

/** Account restrictions (users/{uid}.moderation), read by the app, the Worker and the security rules. */
export function restrictionOf(profile, now = Date.now()) {
  const m = profile?.moderation || {};
  const t = v => (v == null ? null : typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : v?.toMillis ? v.toMillis() : v?.seconds ? v.seconds * 1000 : null);
  const until = t(m.until), liveUntil = t(m.liveUntil);
  const account = m.status === 'banned' ? { status: 'banned', until: null }
    : m.status === 'suspended' && (until == null || until > now) ? { status: 'suspended', until } : null;
  const live = liveUntil && liveUntil > now ? { until: liveUntil } : null;
  return { account, live, blocked: !!account };
}

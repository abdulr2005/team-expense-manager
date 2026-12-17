/**
 * Client-side permission helpers.
 *
 * These helpers decide what the interface offers to a signed-in user.
 * They are NOT the security boundary: Firestore and Storage Security Rules
 * independently enforce every read and write on the server.
 */

export const ROLES = Object.freeze({ admin: 'admin', member: 'member' });

export const PAGES = Object.freeze({
  dashboard: { title: 'Dashboard', roles: ['admin', 'member'] },
  expenses: { title: 'Expenses', roles: ['admin', 'member'] },
  payments: { title: 'Payments', roles: ['admin', 'member'] },
  'invoice-scan': { title: 'Invoice Scan', roles: ['admin', 'member'] },
  members: { title: 'Members', roles: ['admin', 'member'] },
  approvals: { title: 'Approvals', roles: ['admin'] },
  profile: { title: 'Profile', roles: ['admin', 'member'] },
});

export const NAV_SECTIONS = Object.freeze([
  {
    label: 'Workspace',
    items: [
      { id: 'dashboard', label: 'Dashboard', href: 'dashboard.html', icon: 'grid', roles: ['admin', 'member'] },
      { id: 'expenses', label: 'Expenses', href: 'expenses.html', icon: 'receipt', roles: ['admin', 'member'] },
      { id: 'payments', label: 'Payments', href: 'payments.html', icon: 'wallet', roles: ['admin', 'member'] },
      { id: 'invoice-scan', label: 'Invoice Scan', href: 'invoice-scan.html', icon: 'scan', roles: ['admin', 'member'] },
    ],
  },
  {
    label: 'Team',
    items: [
      { id: 'members', label: 'Members', href: 'members.html', icon: 'users', roles: ['admin', 'member'] },
      { id: 'approvals', label: 'Approvals', href: 'approvals.html', icon: 'shield', roles: ['admin'], badgeKey: 'approvals' },
    ],
  },
  {
    label: 'Account',
    items: [
      { id: 'profile', label: 'Profile', href: 'profile.html', icon: 'user', roles: ['admin', 'member'] },
    ],
  },
]);

export function isActiveProfile(profile) {
  return Boolean(
    profile &&
      profile.active === true &&
      (profile.role === 'admin' || profile.role === 'member')
  );
}

export function isAdmin(profile) {
  return isActiveProfile(profile) && profile.role === 'admin';
}

export function isMember(profile) {
  return isActiveProfile(profile) && profile.role === 'member';
}

/** Active administrators and members can create submissions; rules enforce the same boundary. */
export function canSubmitExpense(profile) {
  return isActiveProfile(profile);
}

export function canSubmitPayment(profile) {
  return isActiveProfile(profile);
}

export function canScanInvoices(profile) {
  return isActiveProfile(profile);
}

export function canReviewSubmissions(profile) {
  return isAdmin(profile);
}

export function canManageMembers(profile) {
  return isAdmin(profile);
}

export function canViewAuditLogs(profile) {
  return isAdmin(profile);
}

export function canManageAdjustments(profile) {
  return isAdmin(profile);
}

export function canEditProjectSettings(profile) {
  return isAdmin(profile);
}

export function canAccessPage(profile, pageId) {
  if (!isActiveProfile(profile)) return false;
  const meta = PAGES[pageId];
  return Boolean(meta && meta.roles.includes(profile.role));
}

export function getNavSections(profile) {
  if (!isActiveProfile(profile)) return [];
  return NAV_SECTIONS.map((section) => ({
    label: section.label,
    items: section.items.filter((item) => item.roles.includes(profile.role)),
  })).filter((section) => section.items.length > 0);
}

export function roleLabel(role) {
  return role === 'admin' ? 'Administrator' : 'Team member';
}

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PAGES,
  canAccessPage,
  canEditProjectSettings,
  canManageAdjustments,
  canManageMembers,
  canReviewSubmissions,
  canScanInvoices,
  canSubmitExpense,
  canSubmitPayment,
  canViewAuditLogs,
  isActiveProfile,
  isAdmin,
  isMember,
  roleLabel,
} from '../js/permissions.js';

const admin = { uid: 'admin', displayName: 'Abdulrahman', role: 'admin', active: true, memberNumber: 1 };
const member = { uid: 'm1', displayName: 'Omar', role: 'member', active: true, memberNumber: 2 };
const inactiveAdmin = { uid: 'admin2', role: 'admin', active: false, memberNumber: 3 };
const inactiveMember = { uid: 'm9', role: 'member', active: false, memberNumber: 9 };
const noSeatAdmin = { uid: 'admin3', role: 'admin', active: true };

test('the administrator keeps every elevated permission and can also use participant flows', () => {
  assert.equal(isActiveProfile(admin), true);
  assert.equal(isAdmin(admin), true);
  assert.equal(isMember(admin), false);

  // Elevated permissions are unchanged by the seat model.
  assert.equal(canReviewSubmissions(admin), true);
  assert.equal(canManageMembers(admin), true);
  assert.equal(canViewAuditLogs(admin), true);
  assert.equal(canManageAdjustments(admin), true);
  assert.equal(canEditProjectSettings(admin), true);
  assert.equal(canAccessPage(admin, 'approvals'), true);
  assert.equal(canAccessPage(admin, 'members'), true);

  // The administrator can also submit expenses, scan invoices, and record payments.
  assert.equal(canSubmitExpense(admin), true);
  assert.equal(canScanInvoices(admin), true);
  assert.equal(canSubmitPayment(admin), true);
  assert.equal(canAccessPage(admin, 'invoice-scan'), true);
  assert.equal(canAccessPage(admin, 'expenses'), true);
  assert.equal(canAccessPage(admin, 'payments'), true);
});

test('members keep participant flows but never administrator permissions', () => {
  assert.equal(isActiveProfile(member), true);
  assert.equal(isMember(member), true);
  assert.equal(isAdmin(member), false);

  assert.equal(canSubmitExpense(member), true);
  assert.equal(canScanInvoices(member), true);
  assert.equal(canSubmitPayment(member), true);
  assert.equal(canAccessPage(member, 'expenses'), true);
  assert.equal(canAccessPage(member, 'payments'), true);

  assert.equal(canReviewSubmissions(member), false);
  assert.equal(canManageMembers(member), false);
  assert.equal(canViewAuditLogs(member), false);
  assert.equal(canManageAdjustments(member), false);
  assert.equal(canEditProjectSettings(member), false);
  assert.equal(canAccessPage(member, 'approvals'), false);
});

test('the seat is independent of the role and of account status', () => {
  // A seat holder can be an administrator or a member — permissions follow the role.
  assert.equal(isAdmin(admin), true);
  assert.equal(isAdmin(member), false);
  // An administrator without an assigned seat keeps every permission.
  assert.equal(canReviewSubmissions(noSeatAdmin), true);
  assert.equal(canSubmitExpense(noSeatAdmin), true);
  // Inactive accounts lose access regardless of role.
  assert.equal(isActiveProfile(inactiveAdmin), false);
  assert.equal(isActiveProfile(inactiveMember), false);
  assert.equal(canReviewSubmissions(inactiveAdmin), false);
  assert.equal(canSubmitExpense(inactiveMember), false);
  assert.equal(canSubmitPayment(inactiveMember), false);
  assert.equal(canAccessPage(inactiveAdmin, 'approvals'), false);
});

test('page metadata and role labels match the product specification', () => {
  assert.deepEqual(PAGES.approvals.roles, ['admin']);
  assert.deepEqual(PAGES['invoice-scan'].roles, ['admin', 'member']);
  assert.deepEqual(PAGES.dashboard.roles, ['admin', 'member']);
  assert.equal(roleLabel('admin'), 'Administrator');
  assert.equal(roleLabel('member'), 'Team member');
});

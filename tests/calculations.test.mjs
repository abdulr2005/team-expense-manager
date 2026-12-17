import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ADJUSTMENT_TYPES,
  EXPENSE_CATEGORIES,
  PAYMENT_METHODS,
  PAYMENT_SOURCES,
  TEAM_SIZE,
  balanceStatus,
  calculateFinancials,
  calculateMemberShare,
  calculatePaymentDue,
  computeLineTotal,
  formatPiastres,
  isValidDateString,
  parsePiastres,
  parseQuantity,
  piastresToInput,
  todayIso,
  validateAdjustmentDraft,
  validateExpenseDraft,
  validateExpenseMath,
  validatePaymentAmount,
  validatePaymentDraft,
} from '../js/calculations.js';

const baseExpense = {
  supplier: 'RAM Electronics',
  category: 'Electronics',
  invoiceNumber: 'RE-1',
  purchaseDate: '2026-12-01',
  paymentSource: 'personal',
  lineItems: [
    { description: 'Arduino Uno', quantity: 2, unitPrice: 62000, lineTotal: 124000 },
    { description: 'Jumper wires', quantity: 1, unitPrice: 18500, lineTotal: 18500 },
  ],
  subtotal: 142500,
  tax: 19950,
  discount: 0,
  totalAmount: 162450,
};

function makeMembers(count = 10) {
  return Array.from({ length: count }, (_, i) => ({
    uid: `m${i + 1}`,
    displayName: `Member ${i + 1}`,
    email: `m${i + 1}@example.test`,
    role: 'member',
    active: true,
    memberNumber: i + 1,
  }));
}

test('constants match the product specification', () => {
  assert.equal(TEAM_SIZE, 10);
  assert.equal(EXPENSE_CATEGORIES.length, 9);
  assert.deepEqual(Object.keys(PAYMENT_SOURCES), ['personal', 'shared']);
  assert.deepEqual(Object.keys(PAYMENT_METHODS), ['cash', 'bank_transfer', 'instapay', 'mobile_wallet', 'other']);
  assert.deepEqual(Object.keys(ADJUSTMENT_TYPES), ['personal_expense', 'shared_expense', 'payment', 'manual_credit']);
});

test('parsePiastres converts decimal EGP strings into integer piastres', () => {
  assert.equal(parsePiastres('1234.50'), 123450);
  assert.equal(parsePiastres('1,234.50'), 123450);
  assert.equal(parsePiastres('0'), 0);
  assert.equal(parsePiastres('0.05'), 5);
  assert.equal(parsePiastres('١٢٣٫٤٥'), 12345);
  assert.equal(parsePiastres(19.99), 1999);
  assert.equal(parsePiastres('-50.00', { allowNegative: true }), -5000);
  assert.ok(Number.isNaN(parsePiastres('-50.00')));
  assert.ok(Number.isNaN(parsePiastres('12.345')));
  assert.ok(Number.isNaN(parsePiastres('abc')));
  assert.ok(Number.isNaN(parsePiastres('')));
  assert.ok(Number.isNaN(parsePiastres('0', { allowZero: false })));
});

test('piastresToInput and formatPiastres are exact and deterministic', () => {
  assert.equal(piastresToInput(123450), '1234.50');
  assert.equal(piastresToInput(5), '0.05');
  assert.equal(piastresToInput(-5000), '-50.00');
  assert.equal(piastresToInput(NaN), '');
  assert.equal(formatPiastres(123450), 'EGP 1,234.50');
  assert.equal(formatPiastres(0), 'EGP 0.00');
  assert.equal(formatPiastres(-366075), '-EGP 3,660.75');
  assert.equal(formatPiastres(5000, { showPlus: true }), '+EGP 50.00');
  assert.equal(formatPiastres(undefined), '—');
});

test('quantity and line-total arithmetic round deterministically', () => {
  assert.equal(parseQuantity('2'), 2);
  assert.equal(parseQuantity('1.5'), 1.5);
  assert.ok(Number.isNaN(parseQuantity('0')));
  assert.ok(Number.isNaN(parseQuantity('-1')));
  assert.ok(Number.isNaN(parseQuantity('1.2345')));
  assert.equal(computeLineTotal(2, 62000), 124000);
  assert.equal(computeLineTotal(1.5, 333), 500); // 499.5 rounds to 500 piastres
  assert.ok(Number.isNaN(computeLineTotal(0, 100)));
});

test('validateExpenseMath accepts a balanced expense', () => {
  const result = validateExpenseMath(baseExpense);
  assert.equal(result.valid, true, result.errors.join('\n'));
  assert.equal(result.lineSum, 142500);
  assert.equal(result.expectedTotal, 162450);
});

test('validateExpenseMath rejects every arithmetic mismatch without inventing values', () => {
  const wrongLine = validateExpenseMath({
    ...baseExpense,
    lineItems: [{ description: 'Arduino Uno', quantity: 2, unitPrice: 62000, lineTotal: 124500 }],
    subtotal: 124500,
    totalAmount: 124500,
    tax: 0,
  });
  assert.equal(wrongLine.valid, false);
  assert.match(wrongLine.errors.join(' '), /quantity × unit price equals EGP 1,240.00/);

  const wrongSubtotal = validateExpenseMath({ ...baseExpense, subtotal: 140000 });
  assert.equal(wrongSubtotal.valid, false);
  assert.match(wrongSubtotal.errors.join(' '), /Line items sum to EGP 1,425.00/);

  const wrongTotal = validateExpenseMath({ ...baseExpense, totalAmount: 160000 });
  assert.equal(wrongTotal.valid, false);
  assert.match(wrongTotal.errors.join(' '), /Subtotal \+ tax − discount equals EGP 1,624.50/);

  const missing = validateExpenseMath({ ...baseExpense, tax: null, discount: undefined });
  assert.equal(missing.valid, false);
  assert.match(missing.errors.join(' '), /Tax \(VAT\) is required/);
  assert.match(missing.errors.join(' '), /Discount is required/);

  const discountTooLarge = validateExpenseMath({
    ...baseExpense,
    subtotal: 142500,
    tax: 0,
    discount: 200000,
    totalAmount: 0,
  });
  assert.equal(discountTooLarge.valid, false);
  assert.match(discountTooLarge.errors.join(' '), /Discount cannot be greater than subtotal plus tax/);
});

test('validateExpenseDraft checks metadata and dates', () => {
  const good = validateExpenseDraft(baseExpense);
  assert.equal(good.valid, true, good.errors.join('\n'));
  assert.equal(good.sanitized.currency, 'EGP');

  const future = validateExpenseDraft({ ...baseExpense, purchaseDate: '2099-01-01' });
  assert.equal(future.valid, false);
  assert.match(future.errors.join(' '), /future/);

  const bad = validateExpenseDraft({
    ...baseExpense,
    supplier: 'A',
    category: 'Travel',
    paymentSource: 'cash',
    purchaseDate: '2026-02-30',
  });
  assert.equal(bad.valid, false);
  assert.match(bad.errors.join(' '), /Supplier \/ store name/);
  assert.match(bad.errors.join(' '), /valid category/);
  assert.match(bad.errors.join(' '), /valid payment source/);
  assert.match(bad.errors.join(' '), /valid purchase date/);
});

test('validatePaymentDraft validates amount, method, and date', () => {
  const good = validatePaymentDraft({
    memberId: 'm1',
    amount: 50000,
    paymentMethod: 'cash',
    paymentDate: todayIso(),
  });
  assert.equal(good.valid, true, good.errors.join('\n'));

  const bad = validatePaymentDraft({
    memberId: '',
    amount: 0,
    paymentMethod: 'crypto',
    paymentDate: 'not-a-date',
  });
  assert.equal(bad.valid, false);
  assert.equal(bad.errors.length, 4);
});

test('validateAdjustmentDraft derives flags from type and enforces kind rules', () => {
  const manual = validateAdjustmentDraft({
    memberId: 'm1',
    type: 'manual_credit',
    kind: 'manual',
    amount: 5000,
    reason: 'Bank cashback credit',
    targetId: '',
    reversesAdjustmentId: '',
  });
  assert.equal(manual.valid, true, manual.errors.join('\n'));
  assert.equal(manual.sanitized.affectsProjectTotal, false);
  assert.equal(manual.sanitized.affectsMemberCredit, true);

  const personal = validateAdjustmentDraft({
    memberId: 'm1',
    type: 'personal_expense',
    kind: 'correction',
    amount: -1000,
    reason: 'Overstated receipt total',
    targetId: 'exp-1',
    reversesAdjustmentId: '',
  });
  assert.equal(personal.valid, true, personal.errors.join('\n'));
  assert.equal(personal.sanitized.affectsProjectTotal, true);
  assert.equal(personal.sanitized.affectsMemberCredit, true);

  const bad = validateAdjustmentDraft({
    memberId: '',
    type: 'manual_credit',
    kind: 'manual',
    amount: 0,
    reason: 'x',
    targetId: 'exp-1',
    reversesAdjustmentId: '',
  });
  assert.equal(bad.valid, false);
  assert.ok(bad.errors.length >= 4);

  const badFlags = validateAdjustmentDraft({
    memberId: 'm1',
    type: 'shared_expense',
    kind: 'correction',
    amount: 100,
    reason: 'Mismatched flags',
    affectsProjectTotal: false,
    affectsMemberCredit: true,
  });
  assert.equal(badFlags.valid, false);
  assert.match(badFlags.errors.join(' '), /does not match its type/);
});

test('equal split uses integer piastres and allocates remainders deterministically', () => {
  assert.equal(calculateMemberShare(100000, 1), 10000);
  assert.equal(calculateMemberShare(100000, 10), 10000);
  assert.equal(calculateMemberShare(100001, 1), 10001);
  assert.equal(calculateMemberShare(100001, 2), 10000);
  assert.equal(calculateMemberShare(100009, 9), 10001);
  assert.equal(calculateMemberShare(100009, 10), 10000);
  const total = Array.from({ length: 10 }, (_, i) => calculateMemberShare(100009, i + 1)).reduce((a, b) => a + b, 0);
  assert.equal(total, 100009);
  assert.equal(calculateMemberShare(100000, 11), 0);
  assert.equal(calculateMemberShare(100000, 0), 0);
});

test('calculateFinancials computes shares, credits, balances, and dashboard cards', () => {
  const members = makeMembers(10);
  const expenses = [
    // Personal advance by member 1
    { status: 'approved', totalAmount: 240000, paymentSource: 'personal', createdBy: 'm1' },
    // Shared expense
    { status: 'approved', totalAmount: 60000, paymentSource: 'shared', createdBy: 'm2' },
    // Pending personal expense must be ignored
    { status: 'pending', totalAmount: 999999, paymentSource: 'personal', createdBy: 'm1' },
    // Rejected must be ignored
    { status: 'rejected', totalAmount: 500000, paymentSource: 'personal', createdBy: 'm3' },
  ];
  const payments = [
    { status: 'verified', memberId: 'm2', amount: 50000 },
    { status: 'pending', memberId: 'm3', amount: 40000 },
    { status: 'rejected', memberId: 'm4', amount: 30000 },
  ];
  const adjustments = [
    { affectsProjectTotal: false, affectsMemberCredit: true, memberId: 'm4', amount: 5000, kind: 'manual' },
    { affectsProjectTotal: true, affectsMemberCredit: true, memberId: 'm1', amount: -10000, kind: 'correction' },
    { affectsProjectTotal: true, affectsMemberCredit: false, memberId: 'm1', amount: -5000, kind: 'correction' },
  ];

  const f = calculateFinancials({ expenses, payments, adjustments, members });

  // Net project total = 300000 - 10000 - 5000 = 285000
  assert.equal(f.approvedExpenseTotal, 300000);
  assert.equal(f.projectAdjustments, -15000);
  assert.equal(f.totalExpenses, 285000);
  assert.equal(f.totalVerifiedPayments, 50000);
  // Personal advances = 240000 - 10000 (personal credit adjustment) = 230000
  assert.equal(f.totalPersonalAdvances, 230000);
  assert.equal(f.pendingExpenses, 1);
  assert.equal(f.pendingPayments, 1);
  assert.equal(f.pendingExpenseTotal, 999999);
  assert.equal(f.pendingPaymentTotal, 40000);

  // 285000 / 10 = 28500 exactly
  const m1 = f.memberRows.find((r) => r.memberId === 'm1');
  const m2 = f.memberRows.find((r) => r.memberId === 'm2');
  const m4 = f.memberRows.find((r) => r.memberId === 'm4');
  assert.equal(m1.share, 28500);
  assert.equal(m1.advances, 240000);
  assert.equal(m1.creditAdjustments, -10000);
  assert.equal(m1.credits, 230000);
  assert.equal(m1.balance, -201500);
  assert.equal(m1.status, 'reimbursement');

  assert.equal(m2.payments, 50000);
  assert.equal(m2.balance, -21500);
  assert.equal(m2.status, 'reimbursement');

  assert.equal(m4.creditAdjustments, 5000);
  assert.equal(m4.credits, 5000);
  assert.equal(m4.balance, 23500);
  assert.equal(m4.status, 'owes');

  // Members 3, 5..10 owe 28500 each = 7 * 28500 = 199500; plus m4 23500
  assert.equal(f.outstandingAmount, 199500 + 23500);
  assert.equal(f.reimbursementCredits, 201500 + 21500);
  assert.equal(f.netBalance, f.outstandingAmount - f.reimbursementCredits);
  assert.equal(f.unassignedShare, 0);
  assert.equal(f.reconciliationOk, true);
  assert.equal(f.rosterComplete, true);
});

test('calculateFinancials distributes rounding piastres and handles an incomplete roster', () => {
  const members = makeMembers(10);
  const expenses = [
    { status: 'approved', totalAmount: 100009, paymentSource: 'shared', createdBy: 'm1' },
  ];
  const f = calculateFinancials({ expenses, payments: [], adjustments: [], members });
  assert.deepEqual(
    f.memberRows.map((r) => r.share),
    [10001, 10001, 10001, 10001, 10001, 10001, 10001, 10001, 10001, 10000]
  );
  assert.equal(f.unassignedShare, 0);
  assert.equal(f.outstandingAmount, 100009);
  assert.equal(f.reimbursementCredits, 0);
  assert.equal(f.reconciliationOk, true);

  const partial = calculateFinancials({
    expenses: [{ status: 'approved', totalAmount: 100000, paymentSource: 'shared', createdBy: 'm1' }],
    payments: [],
    adjustments: [],
    members: makeMembers(8),
  });
  assert.equal(partial.memberRows.length, 8);
  assert.equal(partial.unassignedShare, 20000);
  assert.equal(partial.outstandingAmount, 80000);
  assert.equal(partial.reconciliationOk, true);
  assert.equal(partial.rosterComplete, false);
  assert.equal(partial.activeMemberCount, 8);
});

test('administrator occupies one of the ten seats and receives their own share and credits', () => {
  const admin = { uid: 'admin', displayName: 'Admin', role: 'admin', active: true, memberNumber: 1 };
  const members = [
    admin,
    ...makeMembers(9).map((member) => ({ ...member, memberNumber: member.memberNumber + 1 })),
  ];
  const expenses = [
    { status: 'approved', totalAmount: 12500, paymentSource: 'personal', createdBy: 'admin' },
    { status: 'approved', totalAmount: 7500, paymentSource: 'shared', createdBy: 'admin' },
    { status: 'pending', totalAmount: 9000, paymentSource: 'personal', createdBy: 'admin' },
    { status: 'approved', totalAmount: 3000, paymentSource: 'personal', createdBy: 'm1' },
  ];

  const f = calculateFinancials({ expenses, payments: [], adjustments: [], members });
  const adminRow = f.memberRows.find((row) => row.memberId === 'admin');
  const firstMemberRow = f.memberRows.find((row) => row.memberId === 'm1');

  assert.equal(f.memberRows.length, 10);
  assert.equal(f.memberSeatCount, 10);
  assert.equal(f.activeMemberCount, 10);
  assert.equal(f.rosterComplete, true);
  assert.equal(f.unassignedShare, 0);
  assert.equal(f.totalPersonalAdvances, 15500);

  assert.equal(adminRow.memberNumber, 1);
  assert.equal(adminRow.share, 2300);
  assert.equal(adminRow.advances, 12500);
  assert.equal(adminRow.credits, 12500);
  assert.equal(adminRow.balance, -10200);
  assert.equal(adminRow.status, 'reimbursement');

  assert.equal(firstMemberRow.memberNumber, 2);
  assert.equal(firstMemberRow.share, 2300);
  assert.equal(firstMemberRow.advances, 3000);
  assert.equal(firstMemberRow.balance, -700);
  assert.equal(f.reconciliationOk, true);
});

test('calculateFinancials sorts administrator and member accounts together by assigned seat', () => {
  const admin = { uid: 'admin', displayName: 'Admin', role: 'admin', active: true, memberNumber: 1 };
  const members = [
    ...makeMembers(9).reverse().map((member) => ({ ...member, memberNumber: member.memberNumber + 1 })),
    admin,
  ];
  const f = calculateFinancials({ expenses: [], payments: [], adjustments: [], members });
  assert.equal(f.memberRows.length, 10);
  assert.deepEqual(f.memberRows.map((row) => row.memberNumber), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(f.memberRows[0].memberId, 'admin');
});

test('exactly ten seats exist: one administrator plus nine members, admin keeps role and one share', () => {
  const admin = { uid: 'admin', displayName: 'Abdulrahman', role: 'admin', active: true, memberNumber: 1 };
  const members = [
    admin,
    ...makeMembers(9).map((member) => ({ ...member, memberNumber: member.memberNumber + 1 })),
  ];
  const expenses = [
    { id: 'e1', status: 'approved', totalAmount: 100000, paymentSource: 'shared', createdBy: 'm1' },
  ];
  const f = calculateFinancials({ expenses, payments: [], adjustments: [], members });

  // The administrator occupies one seat — they are not an 11th person and no
  // extra share is created for them.
  assert.equal(f.memberRows.length, 10);
  assert.equal(f.memberSeatCount, 10);
  assert.equal(f.teamSize, 10);
  const adminRows = f.memberRows.filter((row) => row.memberId === 'admin');
  assert.equal(adminRows.length, 1);
  assert.equal(adminRows[0].memberNumber, 1);
  assert.equal(adminRows[0].share, 10000);
  // The role itself is unchanged on the account record.
  assert.equal(admin.role, 'admin');
  // All ten seats together receive exactly the project total.
  assert.equal(f.memberRows.reduce((sum, row) => sum + row.share, 0), 100000);
  assert.equal(f.unassignedShare, 0);
  assert.equal(f.reconciliationOk, true);
});

test('pending and rejected expenses never affect any seat share', () => {
  const members = makeMembers(10);
  const approved = [
    { id: 'e1', status: 'approved', totalAmount: 99991, paymentSource: 'shared', createdBy: 'm1' },
  ];
  const withNoise = [
    ...approved,
    { id: 'e2', status: 'pending', totalAmount: 500000, paymentSource: 'personal', createdBy: 'm2' },
    { id: 'e3', status: 'rejected', totalAmount: 700000, paymentSource: 'shared', createdBy: 'm3' },
  ];
  const base = calculateFinancials({ expenses: approved, payments: [], adjustments: [], members });
  const noisy = calculateFinancials({ expenses: withNoise, payments: [], adjustments: [], members });
  assert.equal(base.totalExpenses, noisy.totalExpenses);
  assert.deepEqual(
    base.memberRows.map((row) => row.share),
    noisy.memberRows.map((row) => row.share)
  );
  assert.equal(noisy.pendingExpenses, 1);
  assert.equal(noisy.pendingExpenseTotal, 500000);
});

test('approving a new expense recalculates every seat share cumulatively', () => {
  const members = makeMembers(10);
  const first = [
    { id: 'e1', status: 'approved', totalAmount: 100000, paymentSource: 'shared', createdBy: 'm1' },
  ];
  const f1 = calculateFinancials({ expenses: first, payments: [], adjustments: [], members });
  assert.ok(f1.memberRows.every((row) => row.share === 10000));

  // A second approval arrives later: every seat recalculates automatically.
  const second = [
    ...first,
    { id: 'e2', status: 'approved', totalAmount: 50000, paymentSource: 'personal', createdBy: 'm5' },
  ];
  const f2 = calculateFinancials({ expenses: second, payments: [], adjustments: [], members });
  assert.equal(f2.totalExpenses, 150000);
  assert.ok(f2.memberRows.every((row) => row.share === 15000));
  const m5 = f2.memberRows.find((row) => row.memberId === 'm5');
  assert.equal(m5.advances, 50000);
  assert.equal(m5.balance, -35000);
  assert.equal(f2.reconciliationOk, true);
});

test('only verified payments reduce the paying seat and never the project total', () => {
  const members = makeMembers(10);
  const expenses = [
    { id: 'e1', status: 'approved', totalAmount: 100000, paymentSource: 'shared', createdBy: 'm1' },
  ];
  const payments = [
    { id: 'p1', status: 'verified', memberId: 'm2', amount: 4000 },
    { id: 'p2', status: 'pending', memberId: 'm3', amount: 3000 },
    { id: 'p3', status: 'rejected', memberId: 'm4', amount: 2000 },
  ];
  const f = calculateFinancials({ expenses, payments, adjustments: [], members });

  // Verification credits a seat; it never redistributes project expenses.
  assert.equal(f.totalExpenses, 100000);
  assert.ok(f.memberRows.every((row) => row.share === 10000));

  const rowOf = (uid) => f.memberRows.find((row) => row.memberId === uid);
  assert.equal(rowOf('m1').balance, 10000);
  assert.equal(rowOf('m2').balance, 6000); // verified payment reduces m2 only
  assert.equal(rowOf('m3').balance, 10000); // pending payment does not reduce
  assert.equal(rowOf('m3').pendingPayments, 3000);
  assert.equal(rowOf('m4').balance, 10000); // rejected payment does not reduce
  assert.equal(f.totalVerifiedPayments, 4000);
  assert.equal(f.reconciliationOk, true);
});

test('calculatePaymentDue quotes the exact remaining amount and blocks overpayment risk', () => {
  const members = makeMembers(10);
  const expenses = [
    { id: 'e1', status: 'approved', totalAmount: 100000, paymentSource: 'shared', createdBy: 'm1' },
  ];
  const payments = [
    { id: 'p1', status: 'verified', memberId: 'm1', amount: 2000 },
    { id: 'p2', status: 'pending', memberId: 'm2', amount: 1500 },
    { id: 'p3', status: 'rejected', memberId: 'm3', amount: 999 },
  ];

  // m1: share 10000 − 2000 verified = 8000 payable.
  const due1 = calculatePaymentDue({ expenses, payments, adjustments: [], members, memberId: 'm1' });
  assert.equal(due1.hasSeat, true);
  assert.equal(due1.canPay, true);
  assert.equal(due1.payableAmount, 8000);
  assert.equal(due1.remainingDue, 8000);

  // m2 already has a payment awaiting verification → blocked until resolved.
  const due2 = calculatePaymentDue({ expenses, payments, adjustments: [], members, memberId: 'm2' });
  assert.equal(due2.canPay, false);
  assert.equal(due2.pendingPaymentTotal, 1500);
  assert.match(due2.reason, /awaiting verification/);

  // m3: a rejected payment never reduces the amount due.
  const due3 = calculatePaymentDue({ expenses, payments, adjustments: [], members, memberId: 'm3' });
  assert.equal(due3.canPay, true);
  assert.equal(due3.payableAmount, 10000);

  // A settled seat cannot pay again.
  const due4 = calculatePaymentDue({
    expenses,
    payments: [...payments, { id: 'p4', status: 'verified', memberId: 'm4', amount: 10000 }],
    adjustments: [],
    members,
    memberId: 'm4',
  });
  assert.equal(due4.canPay, false);
  assert.equal(due4.payableAmount, 0);
  assert.match(due4.reason, /no outstanding amount/);

  // An account without one of the ten seats cannot pay.
  const due5 = calculatePaymentDue({ expenses, payments: [], adjustments: [], members, memberId: 'ghost' });
  assert.equal(due5.hasSeat, false);
  assert.equal(due5.canPay, false);
  assert.match(due5.reason, /ten financial seats/);
});

test('the administrator can pay toward their own seat at the calculated amount', () => {
  const admin = { uid: 'admin', displayName: 'Admin', role: 'admin', active: true, memberNumber: 3 };
  const memberNumbers = [1, 2, 4, 5, 6, 7, 8, 9, 10];
  const members = [
    admin,
    ...memberNumbers.map((memberNumber, index) => ({
      uid: `m${index + 1}`,
      displayName: `Member ${index + 1}`,
      email: `m${index + 1}@example.test`,
      role: 'member',
      active: true,
      memberNumber,
    })),
  ];
  const expenses = [
    { id: 'e1', status: 'approved', totalAmount: 100000, paymentSource: 'shared', createdBy: 'm1' },
  ];
  const payments = [{ id: 'p1', status: 'verified', memberId: 'admin', amount: 2500 }];

  const f = calculateFinancials({ expenses, payments, adjustments: [], members });
  const adminRow = f.memberRows.find((row) => row.memberId === 'admin');
  assert.equal(adminRow.memberNumber, 3);
  assert.equal(adminRow.share, 10000);
  assert.equal(adminRow.payments, 2500);
  assert.equal(adminRow.balance, 7500);

  const due = calculatePaymentDue({ expenses, payments, adjustments: [], members, memberId: 'admin' });
  assert.equal(due.canPay, true);
  assert.equal(due.payableAmount, 7500);
  assert.equal(validatePaymentAmount({ amount: 7500, due }).valid, true);
  assert.equal(f.reconciliationOk, true);
});

test('validatePaymentAmount rejects amounts lower or higher than the calculated amount', () => {
  const members = makeMembers(10);
  const expenses = [
    { id: 'e1', status: 'approved', totalAmount: 100000, paymentSource: 'shared', createdBy: 'm1' },
  ];
  const due = calculatePaymentDue({ expenses, payments: [], adjustments: [], members, memberId: 'm1' });
  assert.equal(due.payableAmount, 10000);

  assert.equal(validatePaymentAmount({ amount: 10000, due }).valid, true);

  const lower = validatePaymentAmount({ amount: 5000, due });
  assert.equal(lower.valid, false);
  assert.match(lower.errors.join(' '), /system-calculated amount of EGP 100.00/);

  const higher = validatePaymentAmount({ amount: 20000, due });
  assert.equal(higher.valid, false);
  assert.match(higher.errors.join(' '), /Manual amount entry is disabled/);

  // Seats with nothing outstanding or a pending payment reject every amount.
  const settledDue = { ...due, canPay: false, payableAmount: 0, reason: 'This seat has no outstanding amount due.' };
  assert.equal(validatePaymentAmount({ amount: 1, due: settledDue }).valid, false);
  assert.equal(validatePaymentAmount({ amount: 10000, due: { ...due, hasSeat: false, canPay: false } }).valid, false);
});

test('balanceStatus maps signs to labels', () => {
  assert.equal(balanceStatus(1), 'owes');
  assert.equal(balanceStatus(-1), 'reimbursement');
  assert.equal(balanceStatus(0), 'settled');
});

test('isValidDateString checks real calendar dates', () => {
  assert.equal(isValidDateString('2026-12-16'), true);
  assert.equal(isValidDateString('2024-02-29'), true);
  assert.equal(isValidDateString('2026-02-29'), false);
  assert.equal(isValidDateString('2026-13-01'), false);
  assert.equal(isValidDateString('16-12-2026'), false);
});

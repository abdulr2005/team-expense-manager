/**
 * Pure financial and validation logic for TeamLedger.
 *
 * Every monetary value in Firestore and in these calculations is an integer
 * number of Egyptian piastres (EGP 1.00 = 100 piastres). No floating point
 * value is ever persisted as money.
 *
 * The ten financial seats are the participants, not the roles: the
 * administrator occupies one of the seats when their users/{uid}.memberNumber
 * is 1–10, exactly like a member. Approved expenses are split equally across
 * all ten seats and payment amounts are always derived from the ledger
 * (see calculatePaymentDue / validatePaymentAmount) — never typed by hand.
 */

export const TEAM_SIZE = 10;
export const CURRENCY = 'EGP';

export const EXPENSE_CATEGORIES = Object.freeze([
  'Electronics',
  'Sensors',
  'Components',
  'Subscriptions',
  'Software',
  'Mechanical Parts',
  'Transportation',
  'Shipping',
  'Other',
]);

export const PAYMENT_SOURCES = Object.freeze({
  personal: 'Personally Paid',
  shared: 'Shared Project Funds',
});

export const PAYMENT_METHODS = Object.freeze({
  cash: 'Cash',
  bank_transfer: 'Bank Transfer',
  instapay: 'InstaPay',
  mobile_wallet: 'Mobile Wallet',
  other: 'Other',
});

export const EXPENSE_STATUSES = Object.freeze(['pending', 'approved', 'rejected']);
export const PAYMENT_STATUSES = Object.freeze(['pending', 'verified', 'rejected']);

export const ADJUSTMENT_TYPES = Object.freeze({
  personal_expense: {
    label: 'Personally paid expense correction',
    shortLabel: 'Personal expense',
    description: 'Changes the project total and the selected member’s credit.',
    affectsProjectTotal: true,
    affectsMemberCredit: true,
  },
  shared_expense: {
    label: 'Shared-funds expense correction',
    shortLabel: 'Shared expense',
    description: 'Changes the project total only. Member credits are unaffected.',
    affectsProjectTotal: true,
    affectsMemberCredit: false,
  },
  payment: {
    label: 'Verified payment correction',
    shortLabel: 'Payment',
    description: 'Changes the selected member’s credit only.',
    affectsProjectTotal: false,
    affectsMemberCredit: true,
  },
  manual_credit: {
    label: 'Manual credit or charge',
    shortLabel: 'Manual credit',
    description: 'Changes the selected member’s credit only. No source record is required.',
    affectsProjectTotal: false,
    affectsMemberCredit: true,
  },
});

export const ADJUSTMENT_KINDS = Object.freeze(['correction', 'reversal', 'manual']);

const ARABIC_DIGIT_MAP = {
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
  '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
  '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
};

/** Convert Arabic-Indic and Extended Arabic-Indic digits to Western digits. */
export function westernDigits(value) {
  return String(value ?? '').replace(/[٠-٩۰-۹]/g, (d) => ARABIC_DIGIT_MAP[d] || d);
}

function groupThousands(wholeString) {
  return String(wholeString).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/**
 * Parse an EGP amount typed by a user or supplied as a number into piastres.
 * Returns NaN when the value is invalid or outside the allowed range.
 *
 * @param {string|number} value
 * @param {{allowNegative?: boolean, allowZero?: boolean}} [options]
 */
export function parsePiastres(value, options = {}) {
  const { allowNegative = false, allowZero = true } = options;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return NaN;
    const rounded = Math.round(value * 100);
    if (!Number.isSafeInteger(rounded)) return NaN;
    if (!allowNegative && rounded < 0) return NaN;
    if (!allowZero && rounded === 0) return NaN;
    return rounded;
  }
  let text = westernDigits(value).trim().replace(/\u00a0/g, ' ');
  if (!text) return NaN;
  text = text.replace(/\u066b/g, '.').replace(/\u066c/g, ',').replace(/\s+/g, '');
  if (!allowNegative && text.startsWith('-')) return NaN;
  // Accept properly grouped thousands or plain digits, with at most 2 decimals.
  if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(text)) return NaN;
  const negative = text.startsWith('-');
  const unsigned = text.replace(/^[+-]/, '').replace(/,/g, '');
  if (negative && !allowNegative) return NaN;
  const [whole, fraction = ''] = unsigned.split('.');
  const frac = (fraction + '00').slice(0, 2);
  const piastres = Number(whole) * 100 + Number(frac);
  if (!Number.isSafeInteger(piastres) || piastres > 9_000_000_000_000) return NaN;
  if (piastres === 0 && !allowZero) return NaN;
  return negative ? -piastres : piastres;
}

/** Convert piastres into a plain decimal string for an input field (e.g. "1234.50"). */
export function piastresToInput(piastres) {
  if (!Number.isFinite(piastres)) return '';
  const rounded = Math.round(piastres);
  const negative = rounded < 0;
  const abs = Math.abs(rounded);
  const whole = Math.floor(abs / 100);
  const fraction = String(abs % 100).padStart(2, '0');
  return `${negative ? '-' : ''}${whole}.${fraction}`;
}

/** Format integer piastres as "EGP 1,234.50" (deterministic across locales). */
export function formatPiastres(piastres, options = {}) {
  if (typeof piastres !== 'number' || !Number.isFinite(piastres)) return '—';
  const { showPlus = false, compactSymbol = false } = options;
  const rounded = Math.round(piastres);
  const abs = Math.abs(rounded);
  const whole = Math.floor(abs / 100);
  const fraction = String(abs % 100).padStart(2, '0');
  const sign = rounded < 0 ? '-' : showPlus && rounded > 0 ? '+' : '';
  const symbol = compactSymbol ? '' : 'EGP ';
  return `${sign}${symbol}${groupThousands(whole)}.${fraction}`;
}

/** Parse a quantity (up to 3 decimal places, greater than zero). */
export function parseQuantity(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return NaN;
    const scaled = Math.round(value * 1000);
    if (Math.abs(value * 1000 - scaled) > 1e-6) return NaN;
    return value;
  }
  const text = westernDigits(value).trim().replace(',', '.');
  if (!/^\d+(?:\.\d{1,3})?$/.test(text)) return NaN;
  const quantity = Number(text);
  if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 100000) return NaN;
  return quantity;
}

/** Deterministic line total in piastres: round(quantity × unit price). */
export function computeLineTotal(quantity, unitPricePiastres) {
  if (typeof quantity !== 'number' || !Number.isFinite(quantity) || quantity <= 0) return NaN;
  if (!Number.isInteger(unitPricePiastres) || unitPricePiastres < 0) return NaN;
  return Math.round(quantity * unitPricePiastres);
}

export function isValidDateString(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/** Local calendar date as YYYY-MM-DD. */
export function todayIso(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Validate the arithmetic of an expense. Missing values are never coerced to 0.
 *
 * @param {{lineItems?: Array, subtotal?: number, tax?: number, discount?: number, totalAmount?: number}} expense
 */
export function validateExpenseMath(expense = {}) {
  const errors = [];
  const items = Array.isArray(expense.lineItems) ? expense.lineItems : [];
  let lineSum = 0;
  let allLineTotalsValid = true;

  if (items.length === 0) {
    errors.push('Add at least one line item.');
  }
  if (items.length > 100) {
    errors.push('An expense can contain at most 100 line items.');
  }

  items.forEach((item, index) => {
    const label = `Line ${index + 1}`;
    const description = typeof item?.description === 'string' ? item.description.trim() : '';
    if (description.length < 1 || description.length > 160) {
      errors.push(`${label}: enter an item description (1–160 characters).`);
    }
    const quantity = parseQuantity(item?.quantity);
    if (!Number.isFinite(quantity)) {
      errors.push(`${label}: quantity must be greater than 0 (up to 3 decimals).`);
    }
    const unitPrice = item?.unitPrice;
    const unitValid = Number.isInteger(unitPrice) && unitPrice >= 0;
    if (!unitValid) {
      errors.push(`${label}: unit price must be a valid amount of EGP 0.00 or more.`);
    }
    const lineTotal = item?.lineTotal;
    const totalValid = Number.isInteger(lineTotal) && lineTotal >= 0;
    if (!totalValid) {
      errors.push(`${label}: line total must be a valid amount of EGP 0.00 or more.`);
    }
    if (!totalValid) {
      allLineTotalsValid = false;
    } else {
      lineSum += lineTotal;
    }
    if (Number.isFinite(quantity) && unitValid && totalValid) {
      const expected = computeLineTotal(quantity, unitPrice);
      if (expected !== lineTotal) {
        errors.push(
          `${label}: quantity × unit price equals ${formatPiastres(expected)}, but the line total is ${formatPiastres(lineTotal)}.`
        );
      }
    }
  });

  const subtotal = expense.subtotal;
  const tax = expense.tax;
  const discount = expense.discount;
  const totalAmount = expense.totalAmount;

  const subtotalValid = Number.isInteger(subtotal) && subtotal >= 0;
  const taxValid = Number.isInteger(tax) && tax >= 0;
  const discountValid = Number.isInteger(discount) && discount >= 0;
  const totalValid = Number.isInteger(totalAmount) && totalAmount >= 0;

  if (!subtotalValid) errors.push('Subtotal is required and must be EGP 0.00 or more.');
  if (!taxValid) errors.push('Tax (VAT) is required — enter 0 if the invoice has no tax.');
  if (!discountValid) errors.push('Discount is required — enter 0 if there is no discount.');
  if (!totalValid) errors.push('Grand total is required and must be EGP 0.00 or more.');

  let expectedTotal = NaN;
  if (subtotalValid && taxValid && discountValid) {
    expectedTotal = subtotal + tax - discount;
    if (expectedTotal < 0) {
      errors.push('Discount cannot be greater than subtotal plus tax.');
    }
  }

  if (subtotalValid && allLineTotalsValid && items.length > 0 && lineSum !== subtotal) {
    errors.push(
      `Line items sum to ${formatPiastres(lineSum)}, but the subtotal is ${formatPiastres(subtotal)}.`
    );
  }

  if (totalValid && Number.isFinite(expectedTotal) && expectedTotal >= 0 && expectedTotal !== totalAmount) {
    errors.push(
      `Subtotal + tax − discount equals ${formatPiastres(expectedTotal)}, but the grand total is ${formatPiastres(totalAmount)}.`
    );
  }

  if (totalValid && totalAmount === 0) {
    errors.push('Grand total must be greater than EGP 0.00.');
  }

  return {
    valid: errors.length === 0,
    errors,
    lineSum,
    expectedTotal,
  };
}

export function normalizeLineItems(lineItems = []) {
  return lineItems.map((item) => ({
    description: String(item?.description ?? '').trim().replace(/\s+/g, ' '),
    quantity: typeof item?.quantity === 'number' ? item.quantity : Number(item?.quantity),
    unitPrice: item?.unitPrice,
    lineTotal: item?.lineTotal,
  }));
}

/**
 * Validate a full expense draft coming from a manual form or OCR review.
 * `receiptFile` and OCR metadata are handled by the data layer.
 */
export function validateExpenseDraft(draft = {}, options = {}) {
  const errors = [];
  const supplier = String(draft.supplier ?? '').trim().replace(/\s+/g, ' ');
  const invoiceNumber = String(draft.invoiceNumber ?? '').trim();
  const category = String(draft.category ?? '');
  const paymentSource = String(draft.paymentSource ?? '');
  const purchaseDate = String(draft.purchaseDate ?? '');
  const lineItems = normalizeLineItems(draft.lineItems);
  const subtotal = draft.subtotal;
  const tax = draft.tax;
  const discount = draft.discount;
  const totalAmount = draft.totalAmount;

  if (supplier.length < 2 || supplier.length > 120) {
    errors.push('Supplier / store name must be 2–120 characters.');
  }
  if (!EXPENSE_CATEGORIES.includes(category)) {
    errors.push('Choose a valid category.');
  }
  if (invoiceNumber.length > 80) {
    errors.push('Invoice number must be 80 characters or fewer.');
  }
  if (!isValidDateString(purchaseDate)) {
    errors.push('Enter a valid purchase date (YYYY-MM-DD).');
  } else if (purchaseDate > todayIso()) {
    errors.push('Purchase date cannot be in the future.');
  }
  if (!Object.prototype.hasOwnProperty.call(PAYMENT_SOURCES, paymentSource)) {
    errors.push('Choose a valid payment source.');
  }

  const math = validateExpenseMath({ lineItems, subtotal, tax, discount, totalAmount });
  errors.push(...math.errors);

  return {
    valid: errors.length === 0,
    errors,
    math,
    sanitized: {
      supplier,
      category,
      invoiceNumber,
      purchaseDate,
      currency: CURRENCY,
      lineItems,
      subtotal,
      tax,
      discount,
      totalAmount,
      paymentSource,
    },
  };
}

export function validatePaymentDraft(draft = {}) {
  const errors = [];
  const memberId = String(draft.memberId ?? '');
  const amount = draft.amount;
  const paymentMethod = String(draft.paymentMethod ?? '');
  const paymentDate = String(draft.paymentDate ?? '');

  if (!memberId) errors.push('A payment must belong to a team member.');
  if (!Number.isInteger(amount) || amount <= 0) {
    errors.push('Payment amount must be greater than EGP 0.00.');
  }
  if (!Object.prototype.hasOwnProperty.call(PAYMENT_METHODS, paymentMethod)) {
    errors.push('Choose a valid payment method.');
  }
  if (!isValidDateString(paymentDate)) {
    errors.push('Enter a valid payment date (YYYY-MM-DD).');
  } else if (paymentDate > todayIso()) {
    errors.push('Payment date cannot be in the future.');
  }

  return {
    valid: errors.length === 0,
    errors,
    sanitized: { memberId, amount, paymentMethod, paymentDate },
  };
}

export function getAdjustmentFlags(type) {
  const meta = ADJUSTMENT_TYPES[type];
  if (!meta) return null;
  return {
    affectsProjectTotal: meta.affectsProjectTotal,
    affectsMemberCredit: meta.affectsMemberCredit,
  };
}

export function validateAdjustmentDraft(draft = {}) {
  const errors = [];
  const memberId = String(draft.memberId ?? '');
  const type = String(draft.type ?? '');
  const kind = String(draft.kind ?? '');
  const reason = String(draft.reason ?? '').trim();
  const targetId = String(draft.targetId ?? '').trim();
  const reversesAdjustmentId = String(draft.reversesAdjustmentId ?? '').trim();
  const amount = draft.amount;
  const flags = getAdjustmentFlags(type);

  if (!memberId) errors.push('Choose the affected team member.');
  if (!flags) errors.push('Choose a valid adjustment type.');
  if (!Number.isInteger(amount) || amount === 0) {
    errors.push('Adjustment amount must be a non-zero EGP value.');
  } else if (Math.abs(amount) > 9_000_000_000_000) {
    errors.push('Adjustment amount is too large.');
  }
  if (!ADJUSTMENT_KINDS.includes(kind)) errors.push('Choose a valid adjustment kind.');
  if (reason.length < 5 || reason.length > 500) {
    errors.push('Reason must be 5–500 characters.');
  }
  if (targetId.length > 128) errors.push('Related record ID must be 128 characters or fewer.');

  if (kind === 'manual') {
    if (type !== 'manual_credit') errors.push('A manual adjustment must use the manual credit type.');
    if (targetId) errors.push('A manual adjustment cannot reference another record.');
    if (reversesAdjustmentId) errors.push('A manual adjustment cannot reverse another adjustment.');
  }
  if (kind === 'reversal' && !reversesAdjustmentId) {
    errors.push('A reversal must reference the adjustment it reverses.');
  }
  if (kind !== 'reversal' && reversesAdjustmentId) {
    errors.push('Only reversal adjustments may reference a reversed adjustment.');
  }
  if ((kind === 'correction' || kind === 'reversal') && type === 'manual_credit' && targetId) {
    errors.push('Manual credit adjustments cannot reference another record.');
  }
  if (flags) {
    if (draft.affectsProjectTotal !== undefined && draft.affectsProjectTotal !== flags.affectsProjectTotal) {
      errors.push('Adjustment project-total flag does not match its type.');
    }
    if (draft.affectsMemberCredit !== undefined && draft.affectsMemberCredit !== flags.affectsMemberCredit) {
      errors.push('Adjustment member-credit flag does not match its type.');
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    sanitized: {
      memberId,
      type,
      kind,
      amount,
      reason,
      targetId,
      reversesAdjustmentId,
      affectsProjectTotal: flags?.affectsProjectTotal ?? false,
      affectsMemberCredit: flags?.affectsMemberCredit ?? false,
    },
  };
}

function safeInt(value) {
  return Number.isInteger(value) ? value : 0;
}

function memberSort(a, b) {
  const na = Number.isInteger(a?.memberNumber) ? a.memberNumber : 999;
  const nb = Number.isInteger(b?.memberNumber) ? b.memberNumber : 999;
  if (na !== nb) return na - nb;
  return String(a?.displayName ?? '').localeCompare(String(b?.displayName ?? ''), 'en');
}

/**
 * Deterministic equal split of an integer piastre total across `teamSize` seats.
 * The first `total % teamSize` seats receive one extra piastre so that the
 * allocated shares always add up to the total exactly.
 */
export function calculateMemberShare(totalExpenses, slotIndex, teamSize = TEAM_SIZE) {
  if (!Number.isInteger(totalExpenses)) return 0;
  if (!Number.isInteger(teamSize) || teamSize <= 0) return 0;
  if (!Number.isInteger(slotIndex) || slotIndex < 1 || slotIndex > teamSize) return 0;
  const base = Math.floor(totalExpenses / teamSize);
  const remainder = totalExpenses - base * teamSize; // 0..teamSize-1, also correct for negatives
  return base + (slotIndex <= remainder ? 1 : 0);
}

export function balanceStatus(balance) {
  if (balance > 0) return 'owes';
  if (balance < 0) return 'reimbursement';
  return 'settled';
}

export const BALANCE_STATUS_META = Object.freeze({
  owes: { label: 'Amount owed', shortLabel: 'Owes' },
  reimbursement: { label: 'Reimbursement due', shortLabel: 'Reimbursement' },
  settled: { label: 'Settled', shortLabel: 'Settled' },
});

/**
 * Compute every financial figure shown in the application from approved
 * expenses, verified payments, and posted adjustments only.
 *
 * Adjustments:
 *  - affectsProjectTotal: added to the net project expense pool.
 *  - affectsMemberCredit: added to (positive) or subtracted from (negative)
 *    the selected member's credit.
 */
export function calculateFinancials({
  expenses = [],
  payments = [],
  adjustments = [],
  members = [],
  teamSize = TEAM_SIZE,
} = {}) {
  const approvedExpenses = expenses.filter((e) => e?.status === 'approved');
  const pendingExpenses = expenses.filter((e) => e?.status === 'pending');
  const verifiedPayments = payments.filter((p) => p?.status === 'verified');
  const pendingPayments = payments.filter((p) => p?.status === 'pending');

  const approvedExpenseTotal = approvedExpenses.reduce((sum, e) => sum + safeInt(e.totalAmount), 0);
  const projectAdjustments = adjustments
    .filter((a) => a?.affectsProjectTotal === true)
    .reduce((sum, a) => sum + safeInt(a.amount), 0);
  const totalExpenses = approvedExpenseTotal + projectAdjustments;

  const totalVerifiedPayments = verifiedPayments.reduce((sum, p) => sum + safeInt(p.amount), 0);

  const personalExpenseAdvances = approvedExpenses
    .filter((e) => e.paymentSource === 'personal')
    .reduce((sum, e) => sum + safeInt(e.totalAmount), 0);
  const personalAdvanceAdjustments = adjustments
    .filter((a) => a?.affectsProjectTotal === true && a?.affectsMemberCredit === true)
    .reduce((sum, a) => sum + safeInt(a.amount), 0);
  const totalPersonalAdvances = personalExpenseAdvances + personalAdvanceAdjustments;

  const totalCreditAdjustments = adjustments
    .filter((a) => a?.affectsMemberCredit === true)
    .reduce((sum, a) => sum + safeInt(a.amount), 0);

  const pendingExpenseTotal = pendingExpenses.reduce((sum, e) => sum + safeInt(e.totalAmount), 0);
  const pendingPaymentTotal = pendingPayments.reduce((sum, p) => sum + safeInt(p.amount), 0);

  // A seat belongs to a person, not to a role. The administrator is one of
  // the ten participants when their users/{uid}.memberNumber is 1–10.
  const memberSeats = members
    .filter((m) =>
      ['admin', 'member'].includes(m?.role)
      && Number.isInteger(m?.memberNumber)
      && m.memberNumber >= 1
      && m.memberNumber <= teamSize
    )
    .slice()
    .sort(memberSort);

  const memberRows = memberSeats.map((member) => {
    // Use the assigned seat number, not the array position, so an empty seat
    // never shifts another person's share onto the wrong account.
    const slot = member.memberNumber;
    const share = calculateMemberShare(totalExpenses, slot, teamSize);
    const memberPayments = verifiedPayments
      .filter((p) => p?.memberId === member.uid)
      .reduce((sum, p) => sum + safeInt(p.amount), 0);
    // Pending payments never reduce the balance, but they block a second
    // payment for the same seat so overpayments cannot be created silently.
    const memberPendingPayments = pendingPayments
      .filter((p) => p?.memberId === member.uid)
      .reduce((sum, p) => sum + safeInt(p.amount), 0);
    const advances = approvedExpenses
      .filter((e) => e?.paymentSource === 'personal' && e?.createdBy === member.uid)
      .reduce((sum, e) => sum + safeInt(e.totalAmount), 0);
    const creditAdjustments = adjustments
      .filter((a) => a?.affectsMemberCredit === true && a?.memberId === member.uid)
      .reduce((sum, a) => sum + safeInt(a.amount), 0);
    const credits = memberPayments + advances + creditAdjustments;
    const balance = share - credits;
    return {
      memberId: member.uid,
      name: member.displayName || member.email || 'Unnamed member',
      email: member.email || '',
      memberNumber: member.memberNumber,
      active: member.active !== false,
      slot,
      share,
      payments: memberPayments,
      pendingPayments: memberPendingPayments,
      advances,
      creditAdjustments,
      credits,
      balance,
      status: balanceStatus(balance),
    };
  });

  const assignedShares = memberRows.reduce((sum, row) => sum + row.share, 0);
  const unassignedShare = totalExpenses - assignedShares;
  const outstandingAmount = memberRows
    .filter((row) => row.balance > 0)
    .reduce((sum, row) => sum + row.balance, 0);
  const reimbursementCredits = memberRows
    .filter((row) => row.balance < 0)
    .reduce((sum, row) => sum - row.balance, 0);
  const totalCredits = memberRows.reduce((sum, row) => sum + row.credits, 0);
  const activeMemberCount = memberRows.filter((row) => row.active).length;

  return {
    teamSize,
    approvedExpenseCount: approvedExpenses.length,
    approvedExpenseTotal,
    projectAdjustments,
    totalExpenses,
    totalVerifiedPayments,
    personalExpenseAdvances,
    personalAdvanceAdjustments,
    totalPersonalAdvances,
    totalCreditAdjustments,
    pendingExpenses: pendingExpenses.length,
    pendingExpenseTotal,
    pendingPayments: pendingPayments.length,
    pendingPaymentTotal,
    memberRows,
    activeMemberCount,
    memberSeatCount: memberRows.length,
    rosterComplete: activeMemberCount === teamSize && memberRows.length === teamSize,
    unassignedShare,
    totalCredits,
    outstandingAmount,
    reimbursementCredits,
    netBalance: outstandingAmount - reimbursementCredits,
    reconciliationOk:
      assignedShares - totalCredits - (outstandingAmount - reimbursementCredits) === 0,
  };
}

/**
 * Determine the exact amount a seat holder may pay right now.
 *
 * The payable amount is always the FULL remaining amount due for the seat:
 *
 *   remaining = total share − verified payments − approved personal advances
 *               − seat credit adjustments
 *
 * Rules of the payment workflow:
 *  - Pending or rejected payments never reduce the amount due.
 *  - A seat that already has a payment awaiting verification is blocked
 *    (canPay: false) so a second submission cannot create an overpayment once
 *    the first one is verified.
 *  - A settled seat (or a seat owed a reimbursement) cannot pay.
 *  - Partial payments are not supported; the form always proposes the exact
 *    remaining amount and manual amount entry is disabled.
 *
 * @returns {{
 *   memberId: string,
 *   hasSeat: boolean,
 *   row: object|null,
 *   remainingDue: number,
 *   pendingPaymentTotal: number,
 *   payableAmount: number,
 *   canPay: boolean,
 *   reason: string,
 * }}
 */
export function calculatePaymentDue({
  expenses = [],
  payments = [],
  adjustments = [],
  members = [],
  memberId,
} = {}) {
  const financials = calculateFinancials({ expenses, payments, adjustments, members });
  const row = financials.memberRows.find((item) => item.memberId === memberId) || null;
  if (!row) {
    return {
      memberId: memberId || '',
      hasSeat: false,
      row: null,
      remainingDue: 0,
      pendingPaymentTotal: 0,
      payableAmount: 0,
      canPay: false,
      reason: 'This account does not hold one of the ten financial seats.',
    };
  }

  const remainingDue = Math.max(0, row.balance);
  const pendingPaymentTotal = safeInt(row.pendingPayments);
  const base = { memberId: row.memberId, hasSeat: true, row, remainingDue, pendingPaymentTotal };

  if (row.balance < 0) {
    return {
      ...base,
      payableAmount: 0,
      canPay: false,
      reason: `This seat is fully settled — the project owes it ${formatPiastres(-row.balance)} in reimbursements.`,
    };
  }
  if (remainingDue === 0) {
    return {
      ...base,
      payableAmount: 0,
      canPay: false,
      reason: 'This seat has no outstanding amount due.',
    };
  }
  if (pendingPaymentTotal > 0) {
    return {
      ...base,
      payableAmount: 0,
      canPay: false,
      reason: `A payment of ${formatPiastres(pendingPaymentTotal)} is already awaiting verification. It must be verified or rejected before another payment can be recorded.`,
    };
  }
  return { ...base, payableAmount: remainingDue, canPay: true, reason: '' };
}

/**
 * Enforce that a payment equals the system-calculated amount for its seat.
 * Amounts lower or higher than the calculated value are rejected, as are
 * payments for seats with nothing outstanding or a pending payment.
 *
 * This is the single source of truth used by both the payment form and the
 * data layer (js/database.js) before a payment document is written.
 */
export function validatePaymentAmount({ amount, due } = {}) {
  const errors = [];
  if (!due || due.hasSeat !== true) {
    errors.push('Payments can only be recorded for the ten assigned financial seats.');
    return { valid: false, errors };
  }
  if (!due.canPay) {
    errors.push(due.reason || 'There is no outstanding amount to pay for this seat.');
    return { valid: false, errors };
  }
  if (!Number.isInteger(amount) || amount !== due.payableAmount) {
    errors.push(
      `Payment amount must equal the system-calculated amount of ${formatPiastres(due.payableAmount)}. Manual amount entry is disabled.`
    );
  }
  return { valid: errors.length === 0, errors };
}

/** Build a compact lookup of member rows by uid. */
export function indexMemberRows(financials) {
  const map = new Map();
  for (const row of financials.memberRows || []) map.set(row.memberId, row);
  return map;
}

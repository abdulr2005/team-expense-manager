/**
 * Local demo backend for TeamLedger.
 *
 * This module is used ONLY when Firebase is not configured (or when
 * appConfig.dataMode === 'demo'). It keeps everything in localStorage and
 * IndexedDB inside the current browser so the static site can be evaluated
 * on GitHub Pages without backend credentials.
 *
 * It is intentionally clearly labelled in the UI and is NOT a substitute for
 * Firebase Security Rules. Production data protection comes from the rules
 * in /firebase and the Firebase backend itself.
 */

import {
  ADJUSTMENT_TYPES,
  PAYMENT_METHODS,
  PAYMENT_SOURCES,
  calculateFinancials,
  formatPiastres,
  isValidDateString,
  todayIso,
} from './calculations.js';

const STORAGE_KEY = 'teamledger-demo-v1';
const SESSION_KEY = 'teamledger-demo-session';
const FILE_DB_NAME = 'teamledger-demo-files';
const FILE_STORE_NAME = 'files';
const DEMO_PASSWORD = 'Demo1234!';

export const DEMO_ACCOUNTS = Object.freeze([
  { uid: 'demo-admin', email: 'admin@demo.local', displayName: 'Layla Hassan', role: 'admin', memberNumber: 0 },
  { uid: 'demo-m1', email: 'omar@demo.local', displayName: 'Omar Khaled', role: 'member', memberNumber: 1 },
  { uid: 'demo-m2', email: 'mariam@demo.local', displayName: 'Mariam Adel', role: 'member', memberNumber: 2 },
  { uid: 'demo-m3', email: 'youssef@demo.local', displayName: 'Youssef Ibrahim', role: 'member', memberNumber: 3 },
  { uid: 'demo-m4', email: 'salma@demo.local', displayName: 'Salma Nabil', role: 'member', memberNumber: 4 },
  { uid: 'demo-m5', email: 'karim@demo.local', displayName: 'Karim Mostafa', role: 'member', memberNumber: 5 },
  { uid: 'demo-m6', email: 'nour@demo.local', displayName: 'Nour El-Din', role: 'member', memberNumber: 6 },
  { uid: 'demo-m7', email: 'hana@demo.local', displayName: 'Hana Samir', role: 'member', memberNumber: 7 },
  { uid: 'demo-m8', email: 'tarek@demo.local', displayName: 'Tarek Mahmoud', role: 'member', memberNumber: 8 },
  { uid: 'demo-m9', email: 'farida@demo.local', displayName: 'Farida Aziz', role: 'member', memberNumber: 9 },
  { uid: 'demo-m10', email: 'ahmed@demo.local', displayName: 'Ahmed Fathy', role: 'member', memberNumber: 10 },
]);

export const DEMO_CREDENTIALS = Object.freeze({
  password: DEMO_PASSWORD,
  adminEmail: 'admin@demo.local',
  memberEmail: 'omar@demo.local',
});

export const DEMO_COLLECTIONS = Object.freeze([
  'users',
  'expenses',
  'payments',
  'adjustments',
  'auditLogs',
  'projectSettings',
]);

const listeners = new Map();
let memoryState = null;
let memoryFiles = new Map();
let storageListenerAttached = false;

function isoAt(value) {
  return new Date(value).toISOString();
}

function nowIso() {
  return new Date().toISOString();
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function randomId(prefix) {
  const random = Math.random().toString(36).slice(2, 9);
  return `${prefix}_${Date.now().toString(36)}${random}`;
}

function hasLocalStorage() {
  try {
    return typeof localStorage !== 'undefined';
  } catch {
    return false;
  }
}

function buildSeedState() {
  const users = DEMO_ACCOUNTS.map((account) => ({
    uid: account.uid,
    email: account.email,
    displayName: account.displayName,
    role: account.role,
    active: true,
    memberNumber: account.memberNumber,
    createdAt: isoAt('2026-11-20T09:00:00Z'),
    updatedAt: isoAt('2026-11-20T09:00:00Z'),
  }));

  const displayName = (uid) => users.find((u) => u.uid === uid)?.displayName || 'Unknown';

  const expenses = [
    {
      id: 'exp-1',
      createdBy: 'demo-m1',
      supplier: 'RAM Electronics',
      category: 'Electronics',
      invoiceNumber: 'RE-20481',
      purchaseDate: '2026-11-28',
      currency: 'EGP',
      lineItems: [
        { description: 'Arduino Uno R3', quantity: 2, unitPrice: 62000, lineTotal: 124000 },
        { description: 'Ultrasonic Sensor HC-SR04', quantity: 4, unitPrice: 17500, lineTotal: 70000 },
        { description: 'Jumper Wires 120pcs', quantity: 1, unitPrice: 18500, lineTotal: 18500 },
      ],
      subtotal: 212500,
      tax: 29750,
      discount: 0,
      totalAmount: 242250,
      paymentSource: 'personal',
      receiptPath: 'assets/demo/receipt-exp-1.png',
      status: 'approved',
      createdAt: isoAt('2026-11-28T14:20:00Z'),
      reviewedBy: 'demo-admin',
      reviewedAt: isoAt('2026-11-29T09:15:00Z'),
      updatedAt: isoAt('2026-11-29T09:15:00Z'),
      reviewNote: 'Receipt, VAT, and line items match. Approved.',
      ocrText:
        'RAM ELECTRONICS\nTAX INVOICE\nInvoice No: RE-20481\nDate: 28/11/2026\nArduino Uno R3 2 620.00 1,240.00\nUltrasonic Sensor HC-SR04 4 175.00 700.00\nJumper Wires 120pcs 1 185.00 185.00\nSubtotal 2,125.00\nVAT 14% 297.50\nDiscount 0.00\nGrand Total 2,422.50',
      ocrLanguage: 'eng',
      ocrConfidence: 91,
      ocrProcessedAt: isoAt('2026-11-28T14:18:00Z'),
      userVerifiedAt: isoAt('2026-11-28T14:20:00Z'),
    },
    {
      id: 'exp-2',
      createdBy: 'demo-m2',
      supplier: 'Delta Components',
      category: 'Components',
      invoiceNumber: 'DC-7782',
      purchaseDate: '2026-12-02',
      currency: 'EGP',
      lineItems: [
        { description: 'PCB prototype fabrication (5 pcs)', quantity: 1, unitPrice: 185000, lineTotal: 185000 },
        { description: 'SMD resistor assortment kit', quantity: 2, unitPrice: 21000, lineTotal: 42000 },
      ],
      subtotal: 227000,
      tax: 0,
      discount: 0,
      totalAmount: 227000,
      paymentSource: 'shared',
      receiptPath: 'assets/demo/receipt-exp-2.png',
      status: 'approved',
      createdAt: isoAt('2026-12-02T12:10:00Z'),
      reviewedBy: 'demo-admin',
      reviewedAt: isoAt('2026-12-03T08:50:00Z'),
      updatedAt: isoAt('2026-12-03T08:50:00Z'),
      reviewNote: 'Approved for the prototype build.',
    },
    {
      id: 'exp-3',
      createdBy: 'demo-m2',
      supplier: 'GitHub',
      category: 'Subscriptions',
      invoiceNumber: 'GH-2026-12',
      purchaseDate: '2026-12-04',
      currency: 'EGP',
      lineItems: [{ description: 'GitHub Team seats (monthly)', quantity: 4, unitPrice: 19000, lineTotal: 76000 }],
      subtotal: 76000,
      tax: 0,
      discount: 0,
      totalAmount: 76000,
      paymentSource: 'personal',
      receiptPath: 'assets/demo/receipt-exp-3.png',
      status: 'approved',
      createdAt: isoAt('2026-12-04T09:35:00Z'),
      reviewedBy: 'demo-admin',
      reviewedAt: isoAt('2026-12-04T13:05:00Z'),
      updatedAt: isoAt('2026-12-04T13:05:00Z'),
      reviewNote: 'Approved. Reimbursement due to Mariam.',
    },
    {
      id: 'exp-4',
      createdBy: 'demo-m3',
      supplier: 'Aramex',
      category: 'Shipping',
      invoiceNumber: 'ARX-55810',
      purchaseDate: '2026-12-06',
      currency: 'EGP',
      lineItems: [{ description: 'Domestic priority shipping', quantity: 1, unitPrice: 34500, lineTotal: 34500 }],
      subtotal: 34500,
      tax: 0,
      discount: 0,
      totalAmount: 34500,
      paymentSource: 'shared',
      receiptPath: '',
      status: 'approved',
      createdAt: isoAt('2026-12-06T15:45:00Z'),
      reviewedBy: 'demo-admin',
      reviewedAt: isoAt('2026-12-07T09:10:00Z'),
      updatedAt: isoAt('2026-12-07T09:10:00Z'),
      reviewNote: 'Courier invoice matches the shipment.',
    },
    {
      id: 'exp-5',
      createdBy: 'demo-m3',
      supplier: 'Cairo Hardware',
      category: 'Mechanical Parts',
      invoiceNumber: 'CH-3310',
      purchaseDate: '2026-12-08',
      currency: 'EGP',
      lineItems: [
        { description: 'Aluminium extrusion 2020 (1 m)', quantity: 4, unitPrice: 24000, lineTotal: 96000 },
        { description: 'Corner bracket set', quantity: 1, unitPrice: 18500, lineTotal: 18500 },
      ],
      subtotal: 114500,
      tax: 0,
      discount: 0,
      totalAmount: 114500,
      paymentSource: 'personal',
      receiptPath: '',
      status: 'approved',
      createdAt: isoAt('2026-12-08T18:05:00Z'),
      reviewedBy: 'demo-admin',
      reviewedAt: isoAt('2026-12-09T08:30:00Z'),
      updatedAt: isoAt('2026-12-09T08:30:00Z'),
      reviewNote: 'Approved. Parts are in the project store.',
    },
    {
      id: 'exp-6',
      createdBy: 'demo-m4',
      supplier: 'RAM Electronics',
      category: 'Sensors',
      invoiceNumber: 'RE-20517',
      purchaseDate: '2026-12-13',
      currency: 'EGP',
      lineItems: [
        { description: 'DHT22 temperature & humidity sensor', quantity: 3, unitPrice: 22000, lineTotal: 66000 },
        { description: 'BMP280 pressure sensor', quantity: 2, unitPrice: 18000, lineTotal: 36000 },
      ],
      subtotal: 102000,
      tax: 0,
      discount: 0,
      totalAmount: 102000,
      paymentSource: 'personal',
      receiptPath: 'assets/demo/receipt-exp-6.png',
      status: 'pending',
      createdAt: isoAt('2026-12-13T17:45:00Z'),
      ocrText:
        'RAM ELECTRONICS\nInvoice No: RE-20517\nDate: 13/12/2026\nDHT22 sensor 3 220.00 660.00\nBMP280 sensor 2 180.00 360.00\nSubtotal 1,020.00\nDiscount 0.00\nTotal 1,020.00',
      ocrLanguage: 'eng',
      ocrConfidence: 87,
      ocrProcessedAt: isoAt('2026-12-13T17:43:00Z'),
      userVerifiedAt: isoAt('2026-12-13T17:45:00Z'),
    },
    {
      id: 'exp-7',
      createdBy: 'demo-m5',
      supplier: 'Figma',
      category: 'Software',
      invoiceNumber: 'FIG-2026-12',
      purchaseDate: '2026-12-14',
      currency: 'EGP',
      lineItems: [{ description: 'Figma Professional seat (1 month)', quantity: 2, unitPrice: 67500, lineTotal: 135000 }],
      subtotal: 135000,
      tax: 0,
      discount: 0,
      totalAmount: 135000,
      paymentSource: 'shared',
      receiptPath: 'assets/demo/receipt-exp-7.png',
      status: 'pending',
      createdAt: isoAt('2026-12-14T10:10:00Z'),
    },
    {
      id: 'exp-8',
      createdBy: 'demo-m10',
      supplier: 'Amazon EG',
      category: 'Other',
      invoiceNumber: 'AMZ-9912',
      purchaseDate: '2026-12-09',
      currency: 'EGP',
      lineItems: [{ description: 'USB-C 65W charger', quantity: 1, unitPrice: 45000, lineTotal: 45000 }],
      subtotal: 45000,
      tax: 0,
      discount: 0,
      totalAmount: 45000,
      paymentSource: 'personal',
      receiptPath: '',
      status: 'rejected',
      createdAt: isoAt('2026-12-09T11:30:00Z'),
      reviewedBy: 'demo-admin',
      reviewedAt: isoAt('2026-12-10T08:40:00Z'),
      updatedAt: isoAt('2026-12-10T08:40:00Z'),
      reviewNote: 'Duplicate of an expense already submitted under invoice AMZ-9912.',
    },
    {
      id: 'exp-9',
      createdBy: 'demo-m6',
      supplier: 'Careem',
      category: 'Transportation',
      invoiceNumber: 'CR-44190',
      purchaseDate: '2026-12-01',
      currency: 'EGP',
      lineItems: [{ description: 'Round-trip rides to supplier site', quantity: 1, unitPrice: 28000, lineTotal: 28000 }],
      subtotal: 28000,
      tax: 0,
      discount: 0,
      totalAmount: 28000,
      paymentSource: 'shared',
      receiptPath: '',
      status: 'approved',
      createdAt: isoAt('2026-12-01T19:05:00Z'),
      reviewedBy: 'demo-admin',
      reviewedAt: isoAt('2026-12-02T09:00:00Z'),
      updatedAt: isoAt('2026-12-02T12:00:00Z'),
      reviewNote: 'Approved as a shared project trip.',
    },
  ];

  const payments = [
    {
      id: 'pay-1', memberId: 'demo-m1', amount: 40000, paymentMethod: 'cash', paymentDate: '2026-12-02',
      proofPath: '', status: 'verified', createdAt: isoAt('2026-12-02T15:10:00Z'), reviewedBy: 'demo-admin',
      reviewedAt: isoAt('2026-12-02T16:00:00Z'), updatedAt: isoAt('2026-12-02T16:00:00Z'), reviewNote: 'Cash received in the project box.',
    },
    {
      id: 'pay-2', memberId: 'demo-m2', amount: 50000, paymentMethod: 'bank_transfer', paymentDate: '2026-12-03',
      proofPath: '', status: 'verified', createdAt: isoAt('2026-12-03T12:25:00Z'), reviewedBy: 'demo-admin',
      reviewedAt: isoAt('2026-12-03T14:10:00Z'), updatedAt: isoAt('2026-12-03T14:10:00Z'), reviewNote: 'Bank transfer reference verified.',
    },
    {
      id: 'pay-3', memberId: 'demo-m3', amount: 60000, paymentMethod: 'instapay', paymentDate: '2026-12-04',
      proofPath: '', status: 'verified', createdAt: isoAt('2026-12-04T17:40:00Z'), reviewedBy: 'demo-admin',
      reviewedAt: isoAt('2026-12-05T09:05:00Z'), updatedAt: isoAt('2026-12-05T09:05:00Z'), reviewNote: 'InstaPay transfer confirmed.',
    },
    {
      id: 'pay-4', memberId: 'demo-m4', amount: 25000, paymentMethod: 'cash', paymentDate: '2026-12-05',
      proofPath: '', status: 'verified', createdAt: isoAt('2026-12-05T13:15:00Z'), reviewedBy: 'demo-admin',
      reviewedAt: isoAt('2026-12-05T15:30:00Z'), updatedAt: isoAt('2026-12-05T15:30:00Z'), reviewNote: 'Cash received.',
    },
    {
      id: 'pay-5', memberId: 'demo-m5', amount: 50000, paymentMethod: 'bank_transfer', paymentDate: '2026-12-06',
      proofPath: '', status: 'verified', createdAt: isoAt('2026-12-06T10:05:00Z'), reviewedBy: 'demo-admin',
      reviewedAt: isoAt('2026-12-06T11:20:00Z'), updatedAt: isoAt('2026-12-06T11:20:00Z'), reviewNote: 'Transfer matched the bank statement.',
    },
    {
      id: 'pay-6', memberId: 'demo-m6', amount: 72225, paymentMethod: 'instapay', paymentDate: '2026-12-07',
      proofPath: '', status: 'verified', createdAt: isoAt('2026-12-07T18:30:00Z'), reviewedBy: 'demo-admin',
      reviewedAt: isoAt('2026-12-08T08:45:00Z'), updatedAt: isoAt('2026-12-08T08:45:00Z'), reviewNote: 'Full remaining share received.',
    },
    {
      id: 'pay-7', memberId: 'demo-m7', amount: 30000, paymentMethod: 'cash', paymentDate: '2026-12-13',
      proofPath: 'assets/demo/proof-pay-7.png', status: 'pending', createdAt: isoAt('2026-12-13T12:50:00Z'),
    },
    {
      id: 'pay-8', memberId: 'demo-m8', amount: 35000, paymentMethod: 'mobile_wallet', paymentDate: '2026-12-14',
      proofPath: 'assets/demo/proof-pay-8.png', status: 'pending', createdAt: isoAt('2026-12-14T16:20:00Z'),
    },
    {
      id: 'pay-9', memberId: 'demo-m10', amount: 50000, paymentMethod: 'cash', paymentDate: '2026-12-07',
      proofPath: 'assets/demo/proof-pay-9.png', status: 'verified', createdAt: isoAt('2026-12-07T09:30:00Z'), reviewedBy: 'demo-admin',
      reviewedAt: isoAt('2026-12-07T11:00:00Z'), updatedAt: isoAt('2026-12-07T11:00:00Z'), reviewNote: 'Cash received.',
    },
    {
      id: 'pay-10', memberId: 'demo-m9', amount: 20000, paymentMethod: 'cash', paymentDate: '2026-12-10',
      proofPath: '', status: 'rejected', createdAt: isoAt('2026-12-10T18:15:00Z'), reviewedBy: 'demo-admin',
      reviewedAt: isoAt('2026-12-11T09:25:00Z'), updatedAt: isoAt('2026-12-11T09:25:00Z'),
      reviewNote: 'Amount does not match the transfer reference. Resubmit with clear proof.',
    },
  ];

  const adjustments = [
    {
      id: 'adj-1',
      memberId: 'demo-m5',
      type: 'manual_credit',
      kind: 'manual',
      amount: 5000,
      affectsProjectTotal: false,
      affectsMemberCredit: true,
      reason: 'Bank cashback credited to the project account.',
      targetId: '',
      reversesAdjustmentId: '',
      createdBy: 'demo-admin',
      createdAt: isoAt('2026-12-12T12:00:00Z'),
    },
  ];

  const auditLogs = [];
  const audit = (id, action, actorId, targetId, targetLabel, summary, createdAt) => {
    const actor = users.find((u) => u.uid === actorId);
    auditLogs.push({
      id,
      action,
      actorId,
      actorRole: actor.role,
      actorName: actor.displayName,
      targetId,
      targetLabel,
      summary,
      createdAt: isoAt(createdAt),
    });
  };

  audit('expense_exp-1_submitted', 'expense.submitted', 'demo-m1', 'exp-1', 'RAM Electronics', `Submitted an expense for EGP 2,422.50 (Pending approval).`, '2026-11-28T14:20:00Z');
  audit('expense_exp-1_approved', 'expense.approved', 'demo-admin', 'exp-1', 'RAM Electronics', 'Approved a personally paid expense of EGP 2,422.50.', '2026-11-29T09:15:00Z');
  audit('payment_pay-1_submitted', 'payment.submitted', 'demo-m1', 'pay-1', 'Cash', 'Submitted a cash payment of EGP 400.00.', '2026-12-02T15:10:00Z');
  audit('payment_pay-1_verified', 'payment.verified', 'demo-admin', 'pay-1', 'Cash', 'Verified a cash payment of EGP 400.00.', '2026-12-02T16:00:00Z');
  audit('expense_exp-2_submitted', 'expense.submitted', 'demo-m2', 'exp-2', 'Delta Components', 'Submitted an expense for EGP 2,270.00 (Pending approval).', '2026-12-02T12:10:00Z');
  audit('expense_exp-2_approved', 'expense.approved', 'demo-admin', 'exp-2', 'Delta Components', 'Approved a shared-funds expense of EGP 2,270.00.', '2026-12-03T08:50:00Z');
  audit('payment_pay-2_submitted', 'payment.submitted', 'demo-m2', 'pay-2', 'Bank Transfer', 'Submitted a bank transfer payment of EGP 500.00.', '2026-12-03T12:25:00Z');
  audit('payment_pay-2_verified', 'payment.verified', 'demo-admin', 'pay-2', 'Bank Transfer', 'Verified a bank transfer payment of EGP 500.00.', '2026-12-03T14:10:00Z');
  audit('expense_exp-3_submitted', 'expense.submitted', 'demo-m2', 'exp-3', 'GitHub', 'Submitted an expense for EGP 760.00 (Pending approval).', '2026-12-04T09:35:00Z');
  audit('expense_exp-3_approved', 'expense.approved', 'demo-admin', 'exp-3', 'GitHub', 'Approved a personally paid expense of EGP 760.00.', '2026-12-04T13:05:00Z');
  audit('payment_pay-3_submitted', 'payment.submitted', 'demo-m3', 'pay-3', 'InstaPay', 'Submitted an InstaPay payment of EGP 600.00.', '2026-12-04T17:40:00Z');
  audit('payment_pay-3_verified', 'payment.verified', 'demo-admin', 'pay-3', 'InstaPay', 'Verified an InstaPay payment of EGP 600.00.', '2026-12-05T09:05:00Z');
  audit('payment_pay-4_submitted', 'payment.submitted', 'demo-m4', 'pay-4', 'Cash', 'Submitted a cash payment of EGP 250.00.', '2026-12-05T13:15:00Z');
  audit('payment_pay-4_verified', 'payment.verified', 'demo-admin', 'pay-4', 'Cash', 'Verified a cash payment of EGP 250.00.', '2026-12-05T15:30:00Z');
  audit('payment_pay-5_submitted', 'payment.submitted', 'demo-m5', 'pay-5', 'Bank Transfer', 'Submitted a bank transfer payment of EGP 500.00.', '2026-12-06T10:05:00Z');
  audit('payment_pay-5_verified', 'payment.verified', 'demo-admin', 'pay-5', 'Bank Transfer', 'Verified a bank transfer payment of EGP 500.00.', '2026-12-06T11:20:00Z');
  audit('expense_exp-4_submitted', 'expense.submitted', 'demo-m3', 'exp-4', 'Aramex', 'Submitted an expense for EGP 345.00 (Pending approval).', '2026-12-06T15:45:00Z');
  audit('expense_exp-4_approved', 'expense.approved', 'demo-admin', 'exp-4', 'Aramex', 'Approved a shared-funds expense of EGP 345.00.', '2026-12-07T09:10:00Z');
  audit('payment_pay-6_submitted', 'payment.submitted', 'demo-m6', 'pay-6', 'InstaPay', 'Submitted an InstaPay payment of EGP 722.25.', '2026-12-07T18:30:00Z');
  audit('payment_pay-6_verified', 'payment.verified', 'demo-admin', 'pay-6', 'InstaPay', 'Verified an InstaPay payment of EGP 722.25.', '2026-12-08T08:45:00Z');
  audit('expense_exp-5_submitted', 'expense.submitted', 'demo-m3', 'exp-5', 'Cairo Hardware', 'Submitted an expense for EGP 1,145.00 (Pending approval).', '2026-12-08T18:05:00Z');
  audit('expense_exp-5_approved', 'expense.approved', 'demo-admin', 'exp-5', 'Cairo Hardware', 'Approved a personally paid expense of EGP 1,145.00.', '2026-12-09T08:30:00Z');
  audit('expense_exp-8_submitted', 'expense.submitted', 'demo-m10', 'exp-8', 'Amazon EG', 'Submitted an expense for EGP 450.00 (Pending approval).', '2026-12-09T11:30:00Z');
  audit('expense_exp-8_rejected', 'expense.rejected', 'demo-admin', 'exp-8', 'Amazon EG', 'Rejected an expense of EGP 450.00. Reason: Duplicate of an expense already submitted under invoice AMZ-9912.', '2026-12-10T08:40:00Z');
  audit('expense_exp-9_submitted', 'expense.submitted', 'demo-m6', 'exp-9', 'Careem', 'Submitted an expense for EGP 280.00 (Pending approval).', '2026-12-01T19:05:00Z');
  audit('expense_exp-9_approved', 'expense.approved', 'demo-admin', 'exp-9', 'Careem', 'Approved a shared-funds expense of EGP 280.00.', '2026-12-02T09:00:00Z');
  audit('payment_pay-9_submitted', 'payment.submitted', 'demo-m10', 'pay-9', 'Cash', 'Submitted a cash payment of EGP 500.00.', '2026-12-07T09:30:00Z');
  audit('payment_pay-9_verified', 'payment.verified', 'demo-admin', 'pay-9', 'Cash', 'Verified a cash payment of EGP 500.00.', '2026-12-07T11:00:00Z');
  audit('payment_pay-10_submitted', 'payment.submitted', 'demo-m9', 'pay-10', 'Cash', 'Submitted a cash payment of EGP 200.00.', '2026-12-10T18:15:00Z');
  audit('payment_pay-10_rejected', 'payment.rejected', 'demo-admin', 'pay-10', 'Cash', 'Rejected a cash payment of EGP 200.00. Reason: Amount does not match the transfer reference. Resubmit with clear proof.', '2026-12-11T09:25:00Z');
  audit('adjustment_adj-1_created', 'adjustment.created', 'demo-admin', 'adj-1', 'Karim Mostafa', 'Recorded manual adjustment +EGP 50.00 for Karim Mostafa. Reason: Bank cashback credited to the project account.', '2026-12-12T12:00:00Z');
  audit('payment_pay-7_submitted', 'payment.submitted', 'demo-m7', 'pay-7', 'Cash', 'Submitted a cash payment of EGP 300.00.', '2026-12-13T12:50:00Z');
  audit('expense_exp-6_submitted', 'expense.submitted', 'demo-m4', 'exp-6', 'RAM Electronics', 'Submitted an expense for EGP 1,020.00 (Pending approval).', '2026-12-13T17:45:00Z');
  audit('expense_exp-7_submitted', 'expense.submitted', 'demo-m5', 'exp-7', 'Figma', 'Submitted an expense for EGP 1,350.00 (Pending approval).', '2026-12-14T10:10:00Z');
  audit('payment_pay-8_submitted', 'payment.submitted', 'demo-m8', 'pay-8', 'Mobile Wallet', 'Submitted a mobile wallet payment of EGP 350.00.', '2026-12-14T16:20:00Z');

  return {
    version: 1,
    seededAt: nowIso(),
    users,
    expenses,
    payments,
    adjustments,
    auditLogs,
    projectSettings: {
      teamSize: 10,
      currency: 'EGP',
      projectName: 'Autonomous Rover Project',
      updatedAt: isoAt('2026-11-20T09:30:00Z'),
      updatedBy: 'demo-admin',
    },
  };
}

function getStorage() {
  if (!hasLocalStorage()) return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function readState() {
  if (memoryState) return memoryState;
  const storage = getStorage();
  if (storage) {
    try {
      const raw = storage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.version === 1 && Array.isArray(parsed.users) && parsed.users.length) {
          memoryState = parsed;
          return memoryState;
        }
      }
    } catch {
      // Corrupt local demo data is replaced with a clean seed below.
    }
  }
  memoryState = buildSeedState();
  persistState(memoryState, { silent: true });
  return memoryState;
}

function persistState(state, { silent = false } = {}) {
  memoryState = state;
  const storage = getStorage();
  if (storage) {
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Private browsing or quota exhaustion: keep the in-memory copy only.
    }
  }
  if (!silent) notifyAll();
}

function notifyCollection(name, state = readState()) {
  const callbacks = listeners.get(name);
  if (!callbacks || callbacks.size === 0) return;
  const value =
    name === 'projectSettings'
      ? clone(state.projectSettings || null)
      : clone(state[name] || []);
  [...callbacks].forEach((callback) => {
    try {
      callback(value);
    } catch (error) {
      console.error(`Demo listener for ${name} failed`, error);
    }
  });
}

function notifyAll() {
  const state = readState();
  DEMO_COLLECTIONS.forEach((name) => notifyCollection(name, state));
}

function ensureStorageListener() {
  if (storageListenerAttached || typeof window === 'undefined' || !hasLocalStorage()) return;
  storageListenerAttached = true;
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY) return;
    memoryState = null;
    memoryState = readState();
    notifyAll();
  });
}

function subscribe(name, callback) {
  if (!DEMO_COLLECTIONS.includes(name)) throw new Error(`Unknown demo collection: ${name}`);
  ensureStorageListener();
  if (!listeners.has(name)) listeners.set(name, new Set());
  listeners.get(name).add(callback);
  const state = readState();
  queueMicrotask(() => {
    if (!listeners.get(name)?.has(callback)) return;
    notifyCollection(name, state);
  });
  return () => {
    listeners.get(name)?.delete(callback);
  };
}

function getSessionUid() {
  const storage = getStorage();
  if (storage) {
    try {
      return storage.getItem(SESSION_KEY);
    } catch {
      return null;
    }
  }
  return memorySessionUid;
}

let memorySessionUid = null;

function setSessionUid(uid) {
  const storage = getStorage();
  if (storage) {
    try {
      if (uid) storage.setItem(SESSION_KEY, uid);
      else storage.removeItem(SESSION_KEY);
    } catch {
      // ignore storage errors
    }
  }
  memorySessionUid = uid || null;
}

function findUser(state, uid) {
  return state.users.find((u) => u.uid === uid) || null;
}

function requireActive(state, uid) {
  const user = findUser(state, uid);
  if (!user || user.active !== true) throw new Error('Your account is inactive or not authorized.');
  return user;
}

function requireAdmin(state, uid) {
  const user = requireActive(state, uid);
  if (user.role !== 'admin') throw new Error('Only administrators can perform this action.');
  return user;
}

function requireMember(state, uid) {
  const user = requireActive(state, uid);
  if (user.role !== 'member') throw new Error('Only active team members can submit expenses or payments.');
  return user;
}

function getSessionUser() {
  const uid = getSessionUid();
  if (!uid) return null;
  const state = readState();
  const user = findUser(state, uid);
  if (!user) return null;
  return { uid: user.uid, email: user.email, profile: clone(user) };
}

function login(email, password) {
  const normalized = String(email ?? '').trim().toLowerCase();
  const account = DEMO_ACCOUNTS.find((a) => a.email === normalized);
  if (!account || password !== DEMO_PASSWORD) {
    const error = new Error('Incorrect email or password.');
    error.code = 'auth/invalid-credential';
    throw error;
  }
  const state = readState();
  const user = findUser(state, account.uid);
  if (!user || user.active !== true) {
    const error = new Error('This account has been deactivated. Contact your administrator.');
    error.code = 'auth/inactive';
    throw error;
  }
  setSessionUid(account.uid);
  return { uid: user.uid, email: user.email, profile: clone(user) };
}

function logout() {
  setSessionUid(null);
}

// ---------------------------------------------------------------------------
// IndexedDB storage for demo receipt/proof files
// ---------------------------------------------------------------------------

function hasIndexedDb() {
  return typeof indexedDB !== 'undefined';
}

function openFileDb() {
  return new Promise((resolve, reject) => {
    if (!hasIndexedDb()) {
      reject(new Error('IndexedDB is not available in this browser.'));
      return;
    }
    const request = indexedDB.open(FILE_DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(FILE_STORE_NAME)) {
        db.createObjectStore(FILE_STORE_NAME, { keyPath: 'path' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not open demo file storage.'));
  });
}

async function saveDemoFile(path, blob) {
  if (!hasIndexedDb()) {
    memoryFiles.set(path, blob);
    return;
  }
  const db = await openFileDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(FILE_STORE_NAME, 'readwrite');
    tx.objectStore(FILE_STORE_NAME).put({ path, blob, type: blob.type, updatedAt: nowIso() });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Could not save file in demo storage.'));
  });
  db.close();
}

async function getDemoFile(path) {
  if (!path) return null;
  if (memoryFiles.has(path)) return memoryFiles.get(path);
  if (hasIndexedDb()) {
    const db = await openFileDb();
    const record = await new Promise((resolve, reject) => {
      const tx = db.transaction(FILE_STORE_NAME, 'readonly');
      const request = tx.objectStore(FILE_STORE_NAME).get(path);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || new Error('Could not read demo file.'));
    });
    db.close();
    if (record?.blob) return record.blob;
  }
  // Seeded demo records point at bundled sample images under assets/. Files
  // uploaded in demo mode are stored in IndexedDB above; anything else that
  // looks like a bundled asset path is fetched from the static site.
  if (/^assets\/[A-Za-z0-9._/-]+$/.test(path) && typeof fetch === 'function') {
    try {
      const response = await fetch(path, { cache: 'force-cache' });
      if (!response.ok) return null;
      const blob = await response.blob();
      return blob && blob.size > 0 ? blob : null;
    } catch {
      return null;
    }
  }
  return null;
}

async function clearDemoFiles() {
  memoryFiles = new Map();
  if (!hasIndexedDb()) return;
  try {
    const db = await openFileDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(FILE_STORE_NAME, 'readwrite');
      tx.objectStore(FILE_STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore cleanup errors
  }
}

// ---------------------------------------------------------------------------
// Demo writes (mirror the business rules enforced by Firebase Security Rules)
// ---------------------------------------------------------------------------

function extensionForMime(mime) {
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  return 'jpg';
}

function auditEntry(state, { id, action, actor, targetId, targetLabel, summary }) {
  return {
    id,
    action,
    actorId: actor.uid,
    actorRole: actor.role,
    actorName: actor.displayName,
    targetId,
    targetLabel,
    summary,
    createdAt: nowIso(),
  };
}

async function submitExpense(actor, payload, file, handlers = {}) {
  const state = clone(readState());
  const member = requireMember(state, actor.uid);
  const id = randomId('exp');
  let receiptPath = '';
  if (file) {
    receiptPath = `receipts/${member.uid}/${id}/receipt-${Date.now()}.${extensionForMime(file.type)}`;
    try {
      handlers.onProgress?.(0.35);
      await saveDemoFile(receiptPath, file);
      handlers.onProgress?.(1);
    } catch (error) {
      throw new Error(`Receipt upload failed: ${error.message}`);
    }
  }

  const now = nowIso();
  const expense = {
    ...payload,
    id,
    createdBy: member.uid,
    receiptPath,
    status: 'pending',
    createdAt: now,
  };
  if (payload.ocrText) {
    expense.ocrProcessedAt = now;
    expense.userVerifiedAt = now;
  }

  state.expenses.push(expense);
  state.auditLogs.push(
    auditEntry(state, {
      id: `expense_${id}_submitted`,
      action: 'expense.submitted',
      actor: member,
      targetId: id,
      targetLabel: payload.supplier,
      summary: `Submitted an expense for ${formatPiastres(payload.totalAmount)} (Pending approval).`,
    })
  );
  persistState(state);
  return clone(expense);
}

function reviewExpense(actor, expenseId, decision, note) {
  const state = clone(readState());
  const admin = requireAdmin(state, actor.uid);
  const expense = state.expenses.find((e) => e.id === expenseId);
  if (!expense) throw new Error('Expense not found.');
  if (expense.status !== 'pending') throw new Error('Only pending expenses can be reviewed.');
  if (!['approved', 'rejected'].includes(decision)) throw new Error('Invalid review decision.');
  const cleanNote = String(note ?? '').trim();
  if (decision === 'rejected' && cleanNote.length < 3) {
    throw new Error('A rejection reason of at least 3 characters is required.');
  }
  const now = nowIso();
  Object.assign(expense, {
    status: decision,
    reviewedBy: admin.uid,
    reviewedAt: now,
    updatedAt: now,
    reviewNote: cleanNote,
  });
  const label = decision === 'approved' ? 'Approved' : 'Rejected';
  const kind = expense.paymentSource === 'personal' ? 'a personally paid expense' : 'a shared-funds expense';
  state.auditLogs.push(
    auditEntry(state, {
      id: `expense_${expenseId}_${decision}`,
      action: `expense.${decision}`,
      actor: admin,
      targetId: expenseId,
      targetLabel: expense.supplier,
      summary: `${label} ${kind} of ${formatPiastres(expense.totalAmount)}.${decision === 'rejected' ? ` Reason: ${cleanNote}` : ''}`,
    })
  );
  persistState(state);
  return clone(expense);
}

async function submitPayment(actor, payload, file, handlers = {}) {
  const state = clone(readState());
  const member = requireMember(state, actor.uid);
  const id = randomId('pay');
  let proofPath = '';
  if (file) {
    proofPath = `proofs/${member.uid}/${id}/proof-${Date.now()}.${extensionForMime(file.type)}`;
    try {
      handlers.onProgress?.(0.35);
      await saveDemoFile(proofPath, file);
      handlers.onProgress?.(1);
    } catch (error) {
      throw new Error(`Payment proof upload failed: ${error.message}`);
    }
  }
  const now = nowIso();
  const payment = {
    ...payload,
    id,
    memberId: member.uid,
    proofPath,
    status: 'pending',
    createdAt: now,
  };
  state.payments.push(payment);
  state.auditLogs.push(
    auditEntry(state, {
      id: `payment_${id}_submitted`,
      action: 'payment.submitted',
      actor: member,
      targetId: id,
      targetLabel: PAYMENT_METHODS[payload.paymentMethod] || 'Payment',
      summary: `Submitted a ${PAYMENT_METHODS[payload.paymentMethod] || 'payment'} payment of ${formatPiastres(payload.amount)}.`,
    })
  );
  persistState(state);
  return clone(payment);
}

function reviewPayment(actor, paymentId, decision, note) {
  const state = clone(readState());
  const admin = requireAdmin(state, actor.uid);
  const payment = state.payments.find((p) => p.id === paymentId);
  if (!payment) throw new Error('Payment not found.');
  if (payment.status !== 'pending') throw new Error('Only pending payments can be reviewed.');
  if (!['verified', 'rejected'].includes(decision)) throw new Error('Invalid verification decision.');
  const cleanNote = String(note ?? '').trim();
  if (decision === 'rejected' && cleanNote.length < 3) {
    throw new Error('A rejection reason of at least 3 characters is required.');
  }
  const now = nowIso();
  Object.assign(payment, {
    status: decision,
    reviewedBy: admin.uid,
    reviewedAt: now,
    updatedAt: now,
    reviewNote: cleanNote,
  });
  const label = decision === 'verified' ? 'Verified' : 'Rejected';
  const method = PAYMENT_METHODS[payment.paymentMethod] || 'payment';
  state.auditLogs.push(
    auditEntry(state, {
      id: `payment_${paymentId}_${decision}`,
      action: `payment.${decision}`,
      actor: admin,
      targetId: paymentId,
      targetLabel: method,
      summary: `${label} a ${method} payment of ${formatPiastres(payment.amount)}.${decision === 'rejected' ? ` Reason: ${cleanNote}` : ''}`,
    })
  );
  persistState(state);
  return clone(payment);
}

function createAdjustment(actor, payload) {
  const state = clone(readState());
  const admin = requireAdmin(state, actor.uid);
  const member = findUser(state, payload.memberId);
  if (!member || member.role !== 'member') throw new Error('Adjustments can only be posted to a team member.');
  const flags = ADJUSTMENT_TYPES[payload.type];
  if (!flags) throw new Error('Invalid adjustment type.');
  if (payload.amount === 0 || !Number.isInteger(payload.amount)) throw new Error('Adjustment amount must be a non-zero EGP value.');

  if (payload.kind === 'reversal') {
    const original = state.adjustments.find((a) => a.id === payload.reversesAdjustmentId);
    if (!original) throw new Error('The adjustment being reversed was not found.');
    if (original.kind === 'reversal') throw new Error('A reversal record cannot be reversed.');
    if (state.adjustments.some((a) => a.reversesAdjustmentId === original.id)) {
      throw new Error('This adjustment has already been reversed.');
    }
    if (
      original.memberId !== payload.memberId ||
      original.type !== payload.type ||
      original.amount !== -payload.amount ||
      original.targetId !== payload.targetId ||
      original.affectsProjectTotal !== payload.affectsProjectTotal ||
      original.affectsMemberCredit !== payload.affectsMemberCredit
    ) {
      throw new Error('A reversal must exactly mirror the original adjustment with the opposite amount.');
    }
  } else {
    if (payload.kind === 'manual' && (payload.type !== 'manual_credit' || payload.targetId)) {
      throw new Error('A manual adjustment must be a manual credit with no linked record.');
    }
    if (payload.kind === 'correction' && payload.type === 'manual_credit') {
      throw new Error('Use the manual kind for manual credits.');
    }
  }

  const candidateId = randomId('adj');
  const candidate = {
    ...payload,
    id: candidateId,
    affectsProjectTotal: flags.affectsProjectTotal,
    affectsMemberCredit: flags.affectsMemberCredit,
    createdBy: admin.uid,
    createdAt: nowIso(),
  };
  const nextAdjustments = [...state.adjustments, candidate];
  const nextFinancials = calculateFinancials({
    expenses: state.expenses,
    payments: state.payments,
    adjustments: nextAdjustments,
    members: state.users,
  });
  if (nextFinancials.totalExpenses < 0) {
    throw new Error('This adjustment would make total project expenses negative. Review existing records first.');
  }
  state.adjustments.push(candidate);
  const amountLabel = formatPiastres(candidate.amount, { showPlus: true });
  state.auditLogs.push(
    auditEntry(state, {
      id: `adjustment_${candidateId}_created`,
      action: 'adjustment.created',
      actor: admin,
      targetId: candidateId,
      targetLabel: member.displayName,
      summary: `Recorded ${candidate.kind} adjustment ${amountLabel} (${ADJUSTMENT_TYPES[candidate.type].shortLabel}) for ${member.displayName}. Reason: ${candidate.reason}`,
    })
  );
  persistState(state);
  return clone(candidate);
}

function updateOwnProfile(actor, patch) {
  const state = clone(readState());
  const user = requireActive(state, actor.uid);
  const displayName = String(patch.displayName ?? '').trim().replace(/\s+/g, ' ');
  if (displayName.length < 2 || displayName.length > 80) {
    throw new Error('Display name must be 2–80 characters.');
  }
  user.displayName = displayName;
  user.updatedAt = nowIso();
  persistState(state);
  return clone(user);
}

function adminUpdateMember(actor, targetUid, patch) {
  const state = clone(readState());
  const admin = requireAdmin(state, actor.uid);
  const target = findUser(state, targetUid);
  if (!target) throw new Error('Member not found.');
  const next = { ...target };
  let changed = false;

  if (Object.prototype.hasOwnProperty.call(patch, 'displayName')) {
    const displayName = String(patch.displayName ?? '').trim().replace(/\s+/g, ' ');
    if (displayName.length < 2 || displayName.length > 80) {
      throw new Error('Display name must be 2–80 characters.');
    }
    if (displayName !== target.displayName) changed = true;
    next.displayName = displayName;
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'active')) {
    if (typeof patch.active !== 'boolean') throw new Error('Active status must be true or false.');
    if (targetUid === admin.uid && patch.active !== true) {
      throw new Error('You cannot deactivate your own administrator account.');
    }
    if (patch.active !== target.active) changed = true;
    next.active = patch.active;
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'memberNumber') && target.role === 'member') {
    const memberNumber = Number(patch.memberNumber);
    if (!Number.isInteger(memberNumber) || memberNumber < 1 || memberNumber > 10) {
      throw new Error('Member number must be between 1 and 10.');
    }
    const conflict = state.users.find(
      (u) => u.uid !== targetUid && u.role === 'member' && u.memberNumber === memberNumber
    );
    if (conflict) throw new Error(`Seat #${memberNumber} is already assigned to ${conflict.displayName}.`);
    if (memberNumber !== target.memberNumber) changed = true;
    next.memberNumber = memberNumber;
  }
  if (!changed) throw new Error('No changes to save.');

  next.updatedAt = nowIso();
  const index = state.users.findIndex((u) => u.uid === targetUid);
  state.users[index] = next;
  const changes = [];
  if (next.displayName !== target.displayName) changes.push(`name → ${next.displayName}`);
  if (next.active !== target.active) changes.push(next.active ? 'reactivated' : 'deactivated');
  if (next.memberNumber !== target.memberNumber) changes.push(`seat #${target.memberNumber} → #${next.memberNumber}`);
  state.auditLogs.push(
    auditEntry(state, {
      id: randomId('audit'),
      action: 'member.updated',
      actor: admin,
      targetId: targetUid,
      targetLabel: next.displayName,
      summary: `Updated member record: ${changes.join(', ')}.`,
    })
  );
  persistState(state);
  return clone(next);
}

function updateProjectSettings(actor, patch) {
  const state = clone(readState());
  const admin = requireAdmin(state, actor.uid);
  const projectName = String(patch.projectName ?? '').trim().replace(/\s+/g, ' ');
  if (projectName.length < 2 || projectName.length > 80) {
    throw new Error('Project name must be 2–80 characters.');
  }
  const previous = state.projectSettings?.projectName || '';
  if (projectName === previous) throw new Error('No changes to save.');
  state.projectSettings = {
    teamSize: 10,
    currency: 'EGP',
    projectName,
    updatedAt: nowIso(),
    updatedBy: admin.uid,
  };
  state.auditLogs.push(
    auditEntry(state, {
      id: randomId('audit'),
      action: 'settings.updated',
      actor: admin,
      targetId: 'global',
      targetLabel: 'Project settings',
      summary: `Renamed the project from “${previous || 'Unnamed'}” to “${projectName}”.`,
    })
  );
  persistState(state);
  return clone(state.projectSettings);
}

function resetDemo() {
  memoryState = buildSeedState();
  persistState(memoryState, { silent: true });
  clearDemoFiles().catch(() => {});
  notifyAll();
  return true;
}

export const demoBackend = {
  mode: 'demo',
  subscribe,
  getSessionUser,
  login,
  logout,
  getFile: getDemoFile,
  uploadFile: saveDemoFile,
  reset: resetDemo,
  submitExpense,
  reviewExpense,
  submitPayment,
  reviewPayment,
  createAdjustment,
  updateOwnProfile,
  adminUpdateMember,
  updateProjectSettings,
  // exported for diagnostics / tests
  _debug: { readState, buildSeedState, STORAGE_KEY, SESSION_KEY },
};

/**
 * Data access layer.
 *
 * Every page talks to Firestore and private file storage through this module.
 * Firestore remains on Firebase; new file uploads and downloads use Supabase
 * Storage with Firebase ID tokens and Storage RLS. Legacy Firebase files remain
 * readable during the migration period.
 */

import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import {
  getBlob,
  ref,
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-storage.js';
import {
  supabaseStorageClient,
  SUPABASE_STORAGE_BUCKET,
} from './supabase-config.js';

import {
  firebaseDbInstance as db,
  firebaseStorageInstance as legacyFirebaseStorage,
  isConfigComplete,
  isEmulatorMode,
} from './firebase-config.js';
import {
  ADJUSTMENT_TYPES,
  PAYMENT_METHODS,
  calculateFinancials,
  calculatePaymentDue,
  formatPiastres,
  validateAdjustmentDraft,
  validateExpenseDraft,
  validatePaymentAmount,
  validatePaymentDraft,
} from './calculations.js?v=share20261217';

export const DATA_RUNTIME = { mode: isEmulatorMode ? 'emulator' : 'firebase', configComplete: isConfigComplete };

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const EXTENSION_BY_MIME = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const DEFAULT_SETTINGS = Object.freeze({
  teamSize: 10,
  currency: 'EGP',
  projectName: 'Team Expense Ledger',
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function friendlyFirebaseError(error, fallback = 'Something went wrong. Please try again.') {
  if (!error) return fallback;
  const code = String(error.code || '');
  const map = {
    'permission-denied': 'Permission denied. Your account may be inactive, or this action is restricted by the Security Rules.',
    unauthenticated: 'Your session has expired. Please sign in again.',
    unavailable: 'Firebase is unreachable right now. Check your internet connection and try again.',
    'failed-precondition': 'Firebase is not fully set up. Make sure Firestore, Authentication, Storage, and the Security Rules are deployed.',
    'not-found': 'The requested record no longer exists.',
    'storage/unauthorized': 'Storage denied this file operation. Check your account status and file size/type.',
    'storage/unauthenticated': 'Your session has expired. Please sign in again.',
    'storage/canceled': 'The file upload was cancelled.',
    'storage/retry-limit-exceeded': 'The upload timed out. Check your connection and try again.',
    'auth/too-many-requests': 'Too many attempts. Wait a moment and try again.',
    'auth/network-request-failed': 'Cannot reach Firebase Authentication. Check your internet connection.',
  };
  if (map[code]) return map[code];
  return error.message || fallback;
}

function cleanString(value, max = 500) {
  return String(value ?? '').trim().slice(0, max);
}

function stripUndefined(value) {
  if (Array.isArray(value)) return value.map((item) => (item === undefined ? null : stripUndefined(item)));
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const result = {};
    for (const [key, val] of Object.entries(value)) {
      if (val !== undefined) result[key] = stripUndefined(val);
    }
    return result;
  }
  return value;
}

function docsFromSnapshot(snapshot) {
  return snapshot.docs.map((item) => ({ id: item.id, ...item.data() }));
}

function assertActor(actor) {
  if (!actor || !actor.uid) throw new Error('You must be signed in.');
}

export function validateAttachmentFile(file) {
  if (!file) return;
  if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
    throw new Error('Only JPG, PNG, or WEBP images can be uploaded.');
  }
  if (file.size <= 0) throw new Error('The selected file is empty.');
  if (file.size > MAX_FILE_BYTES) throw new Error('Images must be 10 MB or smaller.');
}

function auditPayload(actor, { action, targetId, targetLabel, summary }) {
  // Do not pass FieldValue.serverTimestamp() through stripUndefined().
  // FieldValue is a special Firebase sentinel, not a plain object; recursively
  // copying it can turn it into an empty map and Firestore Rules then reject
  // createdAt because it is not a timestamp.
  return {
    action,
    actorId: actor.uid,
    actorRole: actor.role,
    actorName: cleanString(actor.displayName || actor.email || 'User', 80),
    targetId: cleanString(targetId, 128),
    targetLabel: cleanString(targetLabel, 120),
    summary: cleanString(summary, 700),
    createdAt: serverTimestamp(),
  };
}

function prepareOcrFields(draft) {
  if (!draft?.ocr) return null;
  if (draft.ocrVerified !== true) {
    throw new Error('Confirm that you compared the extracted fields with the original invoice before submitting.');
  }
  const ocr = draft.ocr;
  const confidence = Number(ocr.confidence);
  const ocrConfidence = Number.isFinite(confidence) ? Math.min(100, Math.max(0, Math.round(confidence))) : 0;
  const language = cleanString(ocr.language || 'eng', 20) || 'eng';
  const rawText = String(ocr.rawText ?? ocr.ocrText ?? '').trim().slice(0, 50000);
  const extraction = stripUndefined({
    storeName: ocr.storeName ?? null,
    invoiceNumber: ocr.invoiceNumber ?? null,
    date: ocr.date ?? null,
    lineItems: Array.isArray(ocr.lineItems)
      ? ocr.lineItems.slice(0, 100).map((item) => ({
          description: String(item?.description ?? ''),
          quantity: Number.isFinite(item?.quantity) ? item.quantity : null,
          unitPrice: Number.isInteger(item?.unitPrice) ? item.unitPrice : null,
          lineTotal: Number.isInteger(item?.lineTotal) ? item.lineTotal : null,
          uncertain: Boolean(item?.uncertain),
          confidence: Number.isFinite(item?.confidence) ? item.confidence : 0,
        }))
      : [],
    subtotal: ocr.subtotal ?? null,
    tax: ocr.tax ?? null,
    discount: ocr.discount ?? null,
    totalAmount: ocr.totalAmount ?? null,
    currency: 'EGP',
    fieldConfidence: ocr.fieldConfidence || {},
    uncertainFields: Array.isArray(ocr.uncertainFields) ? ocr.uncertainFields.map(String) : [],
    warnings: Array.isArray(ocr.warnings)
      ? ocr.warnings.slice(0, 50).map((warning) => ({
          field: String(warning?.field ?? ''),
          message: String(warning?.message ?? '').slice(0, 500),
          severity: warning?.severity === 'info' ? 'info' : 'warning',
        }))
      : [],
    language,
    confidence: ocrConfidence,
    parserVersion: 1,
  });
  return {
    ocrText: rawText,
    ocrLanguage: language,
    ocrConfidence,
    ocrExtraction: extraction,
  };
}

function buildOcrFieldsForFirestore(ocrFields) {
  if (!ocrFields) return {};
  return {
    ...ocrFields,
    ocrProcessedAt: serverTimestamp(),
    userVerifiedAt: serverTimestamp(),
  };
}

// ---------------------------------------------------------------------------
// Real-time listeners
// ---------------------------------------------------------------------------

function subscribeCollection(name, callback, onError) {
  return onSnapshot(
    collection(db, name),
    (snapshot) => callback(docsFromSnapshot(snapshot)),
    (error) => {
      console.error(`Snapshot listener failed for ${name}`, error);
      onError?.(error);
    }
  );
}

export function subscribeUsers(callback, onError) {
  return subscribeCollection('users', callback, onError);
}

export function subscribeExpenses(callback, onError) {
  return subscribeCollection('expenses', callback, onError);
}

export function subscribePayments(callback, onError) {
  return subscribeCollection('payments', callback, onError);
}

export function subscribeAdjustments(callback, onError) {
  return subscribeCollection('adjustments', callback, onError);
}

export function subscribeAuditLogs(callback, onError) {
  return subscribeCollection('auditLogs', callback, onError);
}

export function subscribeProjectSettings(callback, onError) {
  return onSnapshot(
    doc(db, 'projectSettings', 'global'),
    (snapshot) => callback(snapshot.exists() ? { id: snapshot.id, ...snapshot.data() } : null),
    (error) => {
      console.error('Snapshot listener failed for projectSettings', error);
      onError?.(error);
    }
  );
}

export async function getProjectSettings() {
  try {
    const snapshot = await getDoc(doc(db, 'projectSettings', 'global'));
    return { ...DEFAULT_SETTINGS, ...(snapshot.exists() ? snapshot.data() : {}) };
  } catch (error) {
    throw new Error(friendlyFirebaseError(error));
  }
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

function validatePrivateStoragePath(path) {
  const segments = String(path || '').split('/');
  if (
    segments.length !== 4
    || !['receipts', 'proofs'].includes(segments[0])
    || segments.some((segment) => !segment || segment === '.' || segment === '..')
  ) {
    throw new Error('Invalid private file path.');
  }
  return segments.join('/');
}

function supabaseStorageErrorMessage(error, fallback) {
  const message = String(error?.message || '');
  const status = String(error?.statusCode || error?.status || '');
  if (
    status === '401'
    || status === '403'
    || /row-level security|unauthorized|forbidden/i.test(message)
  ) {
    return 'Supabase Storage denied this file operation. Sign out and sign in again to refresh your account permissions.';
  }
  if (status === '404' || /object not found|not found/i.test(message)) {
    return 'The file could not be found in private storage.';
  }
  if (status === '409' || /already exists|duplicate/i.test(message)) {
    return 'A file already exists at this path. Submit the record again with a new file.';
  }
  return message || fallback;
}

async function uploadPrivateFile(path, file, onProgress) {
  validateAttachmentFile(file);
  const safePath = validatePrivateStoragePath(path);
  if (!supabaseStorageClient) throw new Error('Supabase Storage is not configured.');

  onProgress?.(0);
  const { data, error } = await supabaseStorageClient
    .storage
    .from(SUPABASE_STORAGE_BUCKET)
    .upload(safePath, file, {
      contentType: file.type,
      cacheControl: '0',
      upsert: false,
    });

  if (error) {
    throw new Error(supabaseStorageErrorMessage(error, 'Upload failed.'));
  }
  onProgress?.(1);
  return data?.path || safePath;
}

/** Download a private receipt or proof through Supabase RLS and return an object URL. */
export async function getReceiptUrl(path) {
  if (!path) throw new Error('No receipt image is attached to this record.');
  const safePath = validatePrivateStoragePath(path);
  if (!supabaseStorageClient) throw new Error('Supabase Storage is not configured.');

  const { data, error } = await supabaseStorageClient
    .storage
    .from(SUPABASE_STORAGE_BUCKET)
    .download(safePath);

  if (error) {
    const status = String(error?.statusCode || error?.status || '');
    const message = String(error?.message || '');
    const isMissingFromSupabase =
      status === '404' || /object not found|not found/i.test(message);

    // Compatibility for attachments uploaded before the Supabase migration.
    // New uploads always go to Supabase; Firebase is read only as a legacy fallback.
    if (isMissingFromSupabase && legacyFirebaseStorage) {
      try {
        const legacyBlob = await getBlob(ref(legacyFirebaseStorage, safePath));
        if (legacyBlob) return URL.createObjectURL(legacyBlob);
      } catch (legacyError) {
        throw new Error(friendlyFirebaseError(
          legacyError,
          'The file was not found in Supabase or legacy Firebase Storage.'
        ));
      }
    }

    throw new Error(supabaseStorageErrorMessage(error, 'The receipt image could not be loaded.'));
  }
  if (!data) throw new Error('The file could not be found in private storage.');
  return URL.createObjectURL(data);
}

// ---------------------------------------------------------------------------
// Expenses
// ---------------------------------------------------------------------------

export async function submitExpense(actor, draft, receiptFile, handlers = {}) {
  assertActor(actor);
  if (!['member', 'admin'].includes(actor.role)) {
    throw new Error('Only active team members and administrators can submit expenses.');
  }
  const validation = validateExpenseDraft(draft);
  if (!validation.valid) throw new Error(validation.errors.join(' '));
  if (receiptFile) validateAttachmentFile(receiptFile);
  let ocrFields;
  try {
    ocrFields = prepareOcrFields(draft);
  } catch (error) {
    throw new Error(error.message);
  }

  const expenseRef = doc(collection(db, 'expenses'));
  const expenseId = expenseRef.id;
  let receiptPath = '';
  if (receiptFile) {
    const extension = EXTENSION_BY_MIME[receiptFile.type] || 'jpg';
    receiptPath = `receipts/${actor.uid}/${expenseId}/receipt-${Date.now()}.${extension}`;
    try {
      await uploadPrivateFile(receiptPath, receiptFile, handlers.onProgress);
    } catch (error) {
      throw new Error(friendlyFirebaseError(error, 'Receipt upload failed.'));
    }
  }

  const payload = {
    ...validation.sanitized,
    createdBy: actor.uid,
    receiptPath,
    status: 'pending',
    createdAt: serverTimestamp(),
    ...buildOcrFieldsForFirestore(ocrFields),
  };
  const auditRef = doc(db, 'auditLogs', `expense_${expenseId}_submitted`);
  const audit = auditPayload(actor, {
    action: 'expense.submitted',
    targetId: expenseId,
    targetLabel: validation.sanitized.supplier,
    summary: `Submitted an expense for ${formatPiastres(validation.sanitized.totalAmount)} at ${validation.sanitized.supplier} (Pending approval).`,
  });

  try {
    const batch = writeBatch(db);
    batch.set(expenseRef, payload);
    batch.set(auditRef, audit);
    await batch.commit();
  } catch (error) {
    const lineItems = validation.sanitized.lineItems || [];
    const expenseRequiredKeys = [
      'createdBy', 'supplier', 'category', 'invoiceNumber', 'purchaseDate',
      'currency', 'lineItems', 'subtotal', 'tax', 'discount', 'totalAmount',
      'paymentSource', 'receiptPath', 'status', 'createdAt',
    ];
    const ocrOptionalKeys = [
      'ocrText', 'ocrLanguage', 'ocrConfidence', 'ocrExtraction',
      'ocrProcessedAt', 'userVerifiedAt',
    ];
    const auditRequiredKeys = [
      'action', 'actorId', 'actorRole', 'actorName',
      'targetId', 'targetLabel', 'summary', 'createdAt',
    ];
    const ruleDiagnostics = {
      expenseMissingKeys: expenseRequiredKeys.filter((key) => !Object.prototype.hasOwnProperty.call(payload, key)),
      expenseUnexpectedKeys: Object.keys(payload).filter((key) => !expenseRequiredKeys.includes(key) && !ocrOptionalKeys.includes(key)),
      expenseCreatedAtPresent: payload.createdAt !== undefined && payload.createdAt !== null,
      lineItemChecks: lineItems.map((item) => ({
        keys: Object.keys(item || {}),
        descriptionIsString: typeof item?.description === 'string',
        descriptionLength: item?.description?.length ?? null,
        quantityIsNumber: typeof item?.quantity === 'number',
        quantityIsInteger: Number.isInteger(item?.quantity),
        unitPriceIsInteger: Number.isInteger(item?.unitPrice),
        lineTotalIsInteger: Number.isInteger(item?.lineTotal),
      })),
      auditMissingKeys: auditRequiredKeys.filter((key) => !Object.prototype.hasOwnProperty.call(audit, key)),
      auditUnexpectedKeys: Object.keys(audit).filter((key) => !auditRequiredKeys.includes(key)),
      auditActorNameIsString: typeof audit.actorName === 'string',
      auditActorNameLength: audit.actorName?.length ?? null,
      auditCreatedAtPresent: audit.createdAt !== undefined && audit.createdAt !== null,
      actorRole: actor.role || null,
      actorActive: actor.active === true,
      createdByMatchesActor: payload.createdBy === actor.uid,
      supplierLength: payload.supplier?.length ?? null,
      category: payload.category,
      invoiceNumberLength: payload.invoiceNumber?.length ?? null,
      purchaseDate: payload.purchaseDate,
      purchaseDateFormatOk: /^\d{4}-\d{2}-\d{2}$/.test(payload.purchaseDate || ''),
      currency: payload.currency,
      lineItemsCount: lineItems.length,
      lineItemsHaveDescriptions: lineItems.every((item) => typeof item.description === 'string' && item.description.trim().length > 0),
      subtotalIsInteger: Number.isInteger(payload.subtotal),
      taxIsInteger: Number.isInteger(payload.tax),
      discountIsInteger: Number.isInteger(payload.discount),
      totalIsInteger: Number.isInteger(payload.totalAmount),
      arithmeticMatches: payload.totalAmount === payload.subtotal + payload.tax - payload.discount,
      paymentSource: payload.paymentSource,
      receiptPath: payload.receiptPath,
      status: payload.status,
      ocrFieldsPresent: Object.keys(payload).filter((key) => ['ocrText', 'ocrLanguage', 'ocrConfidence', 'ocrExtraction', 'ocrProcessedAt', 'userVerifiedAt'].includes(key)),
      auditActorRole: audit.actorRole,
      auditActorMatches: audit.actorId === actor.uid,
      auditAction: audit.action,
      auditTargetMatches: audit.targetId === expenseId,
      auditTargetLabelLength: audit.targetLabel?.length ?? null,
      auditSummaryLength: audit.summary?.length ?? null,
    };
    console.error('[TeamLedger] Expense batch commit failed', {
      code: error?.code || null,
      message: error?.message || null,
      name: error?.name || null,
      customData: error?.customData || null,
      expenseId,
      ruleDiagnostics,
    });
    throw new Error(friendlyFirebaseError(error, 'The expense could not be saved.'));
  }
  return { id: expenseId, ...validation.sanitized, receiptPath, status: 'pending', ...(ocrFields || {}) };
}

export async function reviewExpense(actor, expense, decision, note = '') {
  assertActor(actor);
  if (actor.role !== 'admin') throw new Error('Only administrators can review expenses.');
  if (!expense?.id) throw new Error('Expense reference is missing.');
  if (!['approved', 'rejected'].includes(decision)) throw new Error('Invalid review decision.');
  const reviewNote = cleanString(note, 500);
  if (decision === 'rejected' && reviewNote.length < 3) {
    throw new Error('Enter a rejection reason (at least 3 characters).');
  }

  const label = decision === 'approved' ? 'Approved' : 'Rejected';
  const sourceLabel =
    expense.paymentSource === 'personal' ? 'a personally paid expense' : 'a shared-funds expense';
  const audit = auditPayload(actor, {
    action: `expense.${decision}`,
    targetId: expense.id,
    targetLabel: expense.supplier || 'Expense',
    summary: `${label} ${sourceLabel} of ${formatPiastres(expense.totalAmount || 0)}.${decision === 'rejected' ? ` Reason: ${reviewNote}` : ''}`,
  });

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'expenses', expense.id), {
      status: decision,
      reviewedBy: actor.uid,
      reviewedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      reviewNote,
    });
    batch.set(doc(db, 'auditLogs', `expense_${expense.id}_${decision}`), audit);
    await batch.commit();
  } catch (error) {
    throw new Error(friendlyFirebaseError(error, 'The review could not be saved.'));
  }
  return { ...expense, status: decision, reviewNote };
}

// ---------------------------------------------------------------------------
// Payments
// ---------------------------------------------------------------------------

export async function submitPayment(actor, draft, proofFile, handlers = {}) {
  assertActor(actor);
  if (!['member', 'admin'].includes(actor.role)) {
    throw new Error('Only active team members and administrators can record payments.');
  }
  // Payments always belong to the authenticated account. Never trust a
  // client-supplied memberId, including when the actor is an administrator.
  const memberId = actor.uid;

  // Load the credited seat and the ledger before writing anything. The amount
  // is re-derived here from approved expenses, verified payments, advances,
  // and adjustments so a manipulated form cannot record an arbitrary amount.
  let target;
  let ledger;
  try {
    const [memberSnapshot, expensesSnap, paymentsSnap, adjustmentsSnap] = await Promise.all([
      getDoc(doc(db, 'users', memberId)),
      getDocs(collection(db, 'expenses')),
      getDocs(collection(db, 'payments')),
      getDocs(collection(db, 'adjustments')),
    ]);
    target = memberSnapshot.exists() ? { uid: memberId, ...memberSnapshot.data() } : null;
    ledger = {
      expenses: docsFromSnapshot(expensesSnap),
      payments: docsFromSnapshot(paymentsSnap),
      adjustments: docsFromSnapshot(adjustmentsSnap),
    };
  } catch (error) {
    throw new Error(friendlyFirebaseError(error, 'Could not load the ledger needed to verify the payment amount.'));
  }

  const hasSeat = Boolean(target)
    && Number.isInteger(target.memberNumber)
    && target.memberNumber >= 1
    && target.memberNumber <= 10;
  const isAllowedTarget = Boolean(target)
    && target.uid === actor.uid
    && target.active === true
    && hasSeat
    && target.role === actor.role
    && ['member', 'admin'].includes(target.role);
  if (!isAllowedTarget) {
    throw new Error(
      actor.role === 'admin'
        ? 'Your administrator account must be assigned one of the ten financial seats before you can submit your own payment. Open Members and assign your own seat number.'
        : 'Your account does not hold one of the ten financial seats. Ask an administrator to assign your seat.'
    );
  }

  const validation = validatePaymentDraft({ ...draft, memberId });
  if (!validation.valid) throw new Error(validation.errors.join(' '));

  const due = calculatePaymentDue({ ...ledger, members: [target], memberId });
  const amountValidation = validatePaymentAmount({ amount: validation.sanitized.amount, due });
  if (!amountValidation.valid) throw new Error(amountValidation.errors.join(' '));

  if (proofFile) validateAttachmentFile(proofFile);

  const paymentRef = doc(collection(db, 'payments'));
  const paymentId = paymentRef.id;
  let proofPath = '';
  if (proofFile) {
    const extension = EXTENSION_BY_MIME[proofFile.type] || 'jpg';
    proofPath = `proofs/${memberId}/${paymentId}/proof-${Date.now()}.${extension}`;
    try {
      await uploadPrivateFile(proofPath, proofFile, handlers.onProgress);
    } catch (error) {
      throw new Error(friendlyFirebaseError(error, 'Payment proof upload failed.'));
    }
  }

  const methodLabel = PAYMENT_METHODS[validation.sanitized.paymentMethod] || 'payment';
  const payload = {
    ...validation.sanitized,
    memberId,
    recordedBy: actor.uid,
    proofPath,
    status: 'pending',
    createdAt: serverTimestamp(),
  };
  const audit = auditPayload(actor, {
    action: 'payment.submitted',
    targetId: paymentId,
    targetLabel: methodLabel,
    summary: `Submitted a ${methodLabel} payment of ${formatPiastres(validation.sanitized.amount)} for their own seat.`,
  });

  try {
    const batch = writeBatch(db);
    batch.set(paymentRef, payload);
    batch.set(doc(db, 'auditLogs', `payment_${paymentId}_submitted`), audit);
    await batch.commit();
  } catch (error) {
    throw new Error(friendlyFirebaseError(error, 'The payment could not be saved.'));
  }
  return { id: paymentId, ...validation.sanitized, memberId, recordedBy: actor.uid, proofPath, status: 'pending' };
}

export async function reviewPayment(actor, payment, decision, note = '') {
  assertActor(actor);
  if (actor.role !== 'admin') throw new Error('Only administrators can verify payments.');
  if (!payment?.id) throw new Error('Payment reference is missing.');
  if (!['verified', 'rejected'].includes(decision)) throw new Error('Invalid verification decision.');
  const reviewNote = cleanString(note, 500);
  if (decision === 'rejected' && reviewNote.length < 3) {
    throw new Error('Enter a rejection reason (at least 3 characters).');
  }

  const methodLabel = PAYMENT_METHODS[payment.paymentMethod] || 'payment';
  const label = decision === 'verified' ? 'Verified' : 'Rejected';
  const audit = auditPayload(actor, {
    action: `payment.${decision}`,
    targetId: payment.id,
    targetLabel: methodLabel,
    summary: `${label} a ${methodLabel} payment of ${formatPiastres(payment.amount || 0)}.${decision === 'rejected' ? ` Reason: ${reviewNote}` : ''}`,
  });

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'payments', payment.id), {
      status: decision,
      reviewedBy: actor.uid,
      reviewedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      reviewNote,
    });
    batch.set(doc(db, 'auditLogs', `payment_${payment.id}_${decision}`), audit);
    await batch.commit();
  } catch (error) {
    throw new Error(friendlyFirebaseError(error, 'The verification could not be saved.'));
  }
  return { ...payment, status: decision, reviewNote };
}

// ---------------------------------------------------------------------------
// Adjustments (append-only corrections / reversals / manual credits)
// ---------------------------------------------------------------------------

export async function createAdjustment(actor, draft) {
  assertActor(actor);
  if (actor.role !== 'admin') throw new Error('Only administrators can post adjustments.');
  const validation = validateAdjustmentDraft(draft);
  if (!validation.valid) throw new Error(validation.errors.join(' '));
  const sanitized = validation.sanitized;

  let member;
  let existingExpenses;
  let existingAdjustments;
  try {
    const [memberSnap, expensesSnap, adjustmentsSnap] = await Promise.all([
      getDoc(doc(db, 'users', sanitized.memberId)),
      getDocs(collection(db, 'expenses')),
      getDocs(collection(db, 'adjustments')),
    ]);
    member = memberSnap.exists() ? memberSnap.data() : null;
    existingExpenses = docsFromSnapshot(expensesSnap);
    existingAdjustments = docsFromSnapshot(adjustmentsSnap);
  } catch (error) {
    throw new Error(friendlyFirebaseError(error, 'Could not load the records needed for this adjustment.'));
  }
  const memberHasSeat = member
    && ['admin', 'member'].includes(member.role)
    && Number.isInteger(member.memberNumber)
    && member.memberNumber >= 1
    && member.memberNumber <= 10;
  if (!memberHasSeat) {
    throw new Error('Adjustments can only be posted to an assigned team seat.');
  }

  if (sanitized.kind === 'reversal') {
    const original = existingAdjustments.find((a) => a.id === sanitized.reversesAdjustmentId);
    if (!original) throw new Error('The adjustment being reversed was not found.');
    if (original.kind === 'reversal') throw new Error('A reversal record cannot be reversed.');
    if (existingAdjustments.some((a) => a.reversesAdjustmentId === original.id)) {
      throw new Error('This adjustment has already been reversed.');
    }
    if (
      original.memberId !== sanitized.memberId ||
      original.type !== sanitized.type ||
      original.amount !== -sanitized.amount ||
      (original.targetId || '') !== sanitized.targetId ||
      Boolean(original.affectsProjectTotal) !== sanitized.affectsProjectTotal ||
      Boolean(original.affectsMemberCredit) !== sanitized.affectsMemberCredit
    ) {
      throw new Error('A reversal must exactly mirror the original adjustment with the opposite amount.');
    }
  }

  const preview = calculateFinancials({
    expenses: existingExpenses,
    payments: [],
    adjustments: [...existingAdjustments, sanitized],
    members: [],
  });
  if (preview.totalExpenses < 0) {
    throw new Error('This adjustment would make total project expenses negative. Review existing records first.');
  }
  if (preview.approvedExpenseTotal + preview.projectAdjustments !== preview.totalExpenses) {
    throw new Error('Could not validate the adjusted project total.');
  }

  const adjustmentRef = doc(collection(db, 'adjustments'));
  const adjustmentId = adjustmentRef.id;
  const amountLabel = formatPiastres(sanitized.amount, { showPlus: true });
  const payload = {
    memberId: sanitized.memberId,
    type: sanitized.type,
    kind: sanitized.kind,
    amount: sanitized.amount,
    affectsProjectTotal: sanitized.affectsProjectTotal,
    affectsMemberCredit: sanitized.affectsMemberCredit,
    reason: sanitized.reason,
    targetId: sanitized.targetId,
    reversesAdjustmentId: sanitized.reversesAdjustmentId,
    createdBy: actor.uid,
    createdAt: serverTimestamp(),
  };
  const audit = auditPayload(actor, {
    action: 'adjustment.created',
    targetId: adjustmentId,
    targetLabel: member.displayName || member.email || 'Member',
    summary: `Recorded ${sanitized.kind} adjustment ${amountLabel} (${ADJUSTMENT_TYPES[sanitized.type].shortLabel}) for ${member.displayName || 'member'}. Reason: ${sanitized.reason}`,
  });

  try {
    const batch = writeBatch(db);
    batch.set(adjustmentRef, payload);
    batch.set(doc(db, 'auditLogs', `adjustment_${adjustmentId}_created`), audit);
    await batch.commit();
  } catch (error) {
    throw new Error(friendlyFirebaseError(error, 'The adjustment could not be saved.'));
  }
  return { id: adjustmentId, ...payload };
}

// ---------------------------------------------------------------------------
// Users / profile / project settings
// ---------------------------------------------------------------------------

export async function updateOwnProfile(actor, patch) {
  assertActor(actor);
  const displayName = String(patch?.displayName ?? '').trim().replace(/\s+/g, ' ');
  if (displayName.length < 2 || displayName.length > 80) {
    throw new Error('Display name must be 2–80 characters.');
  }
  try {
    await updateDoc(doc(db, 'users', actor.uid), {
      displayName,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    throw new Error(friendlyFirebaseError(error, 'Your profile could not be updated.'));
  }
  return { ...actor, displayName };
}

export async function adminUpdateMember(actor, targetUid, patch) {
  assertActor(actor);
  if (actor.role !== 'admin') throw new Error('Only administrators can manage members.');
  const allowedKeys = ['displayName', 'active', 'memberNumber'];
  const incomingKeys = Object.keys(patch || {}).filter((key) => allowedKeys.includes(key));
  if (incomingKeys.length === 0) throw new Error('No changes to save.');
  if (incomingKeys.some((key) => patch[key] === undefined)) throw new Error('Invalid member update.');

  let targetSnap;
  let usersSnap;
  try {
    [targetSnap, usersSnap] = await Promise.all([
      getDoc(doc(db, 'users', targetUid)),
      getDocs(collection(db, 'users')),
    ]);
  } catch (error) {
    throw new Error(friendlyFirebaseError(error, 'Could not load the member directory.'));
  }
  if (!targetSnap.exists()) throw new Error('Member not found.');
  const target = { id: targetSnap.id, ...targetSnap.data() };
  const allUsers = docsFromSnapshot(usersSnap);

  const updates = {};
  const changes = [];

  if (incomingKeys.includes('displayName')) {
    const displayName = String(patch.displayName ?? '').trim().replace(/\s+/g, ' ');
    if (displayName.length < 2 || displayName.length > 80) {
      throw new Error('Display name must be 2–80 characters.');
    }
    if (displayName !== target.displayName) {
      updates.displayName = displayName;
      changes.push(`name → ${displayName}`);
    }
  }
  if (incomingKeys.includes('active')) {
    if (typeof patch.active !== 'boolean') throw new Error('Active status must be true or false.');
    if (targetUid === actor.uid && patch.active !== true) {
      throw new Error('You cannot deactivate your own administrator account.');
    }
    if (patch.active !== target.active) {
      updates.active = patch.active;
      changes.push(patch.active ? 'reactivated' : 'deactivated');
    }
  }
  if (incomingKeys.includes('memberNumber')
    && (target.role === 'member' || (target.role === 'admin' && targetUid === actor.uid))) {
    const memberNumber = Number(patch.memberNumber);
    if (!Number.isInteger(memberNumber) || memberNumber < 1 || memberNumber > 10) {
      throw new Error('Member number must be between 1 and 10.');
    }
    const conflict = allUsers.find(
      (u) => u.uid !== targetUid
        && ['admin', 'member'].includes(u.role)
        && u.memberNumber === memberNumber
    );
    if (conflict) throw new Error(`Seat #${memberNumber} is already assigned to ${conflict.displayName}.`);
    if (memberNumber !== target.memberNumber) {
      updates.memberNumber = memberNumber;
      changes.push(`seat #${target.memberNumber} → #${memberNumber}`);
    }
  }
  if (changes.length === 0) throw new Error('No changes to save.');

  const nextName = updates.displayName || target.displayName;
  const audit = auditPayload(actor, {
    action: 'member.updated',
    targetId: targetUid,
    targetLabel: nextName,
    summary: `Updated member record: ${changes.join(', ')}.`,
  });

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'users', targetUid), { ...updates, updatedAt: serverTimestamp() });
    batch.set(doc(collection(db, 'auditLogs')), audit);
    await batch.commit();
  } catch (error) {
    throw new Error(friendlyFirebaseError(error, 'The member update could not be saved.'));
  }
  return { ...target, ...updates };
}

export async function updateProjectSettings(actor, patch) {
  assertActor(actor);
  if (actor.role !== 'admin') throw new Error('Only administrators can change project settings.');
  const projectName = String(patch?.projectName ?? '').trim().replace(/\s+/g, ' ');
  if (projectName.length < 2 || projectName.length > 80) {
    throw new Error('Project name must be 2–80 characters.');
  }

  let previousSettings;
  try {
    const snap = await getDoc(doc(db, 'projectSettings', 'global'));
    previousSettings = snap.exists() ? snap.data() : null;
  } catch (error) {
    throw new Error(friendlyFirebaseError(error, 'Could not load project settings.'));
  }
  if ((previousSettings?.projectName || '') === projectName) throw new Error('No changes to save.');

  const data = {
    teamSize: 10,
    currency: 'EGP',
    projectName,
    updatedAt: serverTimestamp(),
    updatedBy: actor.uid,
  };
  const audit = auditPayload(actor, {
    action: 'settings.updated',
    targetId: 'global',
    targetLabel: 'Project settings',
    summary: `Renamed the project from "${previousSettings?.projectName || 'Unnamed'}" to "${projectName}".`,
  });

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'projectSettings', 'global'), data);
    batch.set(doc(collection(db, 'auditLogs')), audit);
    await batch.commit();
  } catch (error) {
    throw new Error(friendlyFirebaseError(error, 'Project settings could not be saved.'));
  }
  return data;
}

export function resetDemoData() {
  throw new Error('Demo data reset is not available in production mode.');
}

export async function setProjectSettingsDoc(data) {
  // Utility for setup tooling; not used by the UI.
  await setDoc(doc(db, 'projectSettings', 'global'), data);
}
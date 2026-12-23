/**
 * Approvals (administrators only): review expense submissions, verify member
 * payments, post append-only adjustments and reversals, and read the audit log.
 *
 * Every decision goes through database.js, which mirrors the Firestore Rules:
 * only pending records can be reviewed, rejections require a reason, financial
 * records are never edited in place, and adjustments/audit entries are append-only.
 */

import { initProtectedPage, updateApprovalsBadge } from './auth.js';
import {
  createAdjustment,
  getReceiptUrl,
  reviewExpense,
  reviewPayment,
  subscribeAdjustments,
  subscribeAuditLogs,
  subscribeExpenses,
  subscribePayments,
  subscribeUsers,
} from './database.js?v=supabase20261223';
import {
  ADJUSTMENT_TYPES,
  PAYMENT_METHODS,
  PAYMENT_SOURCES,
  formatPiastres,
  parsePiastres,
  piastresToInput,
  validateAdjustmentDraft,
} from './calculations.js?v=share20261217';
import {
  auditActionLabel,
  avatarHtml,
  closeDialog,
  debounce,
  emptyStateHtml,
  escapeHtml,
  formatDateTime,
  formatPurchaseDate,
  getQueryParam,
  icon,
  openDialog,
  openReceiptViewer,
  setButtonLoading,
  statusPill,
  toDate,
  toast,
} from './ui.js';

const TABS = ['expenses', 'payments', 'adjustments', 'audit'];

const EXPENSE_QUEUE_FILTERS = [
  { id: 'pending', label: 'Pending' },
  { id: 'approved', label: 'Approved' },
  { id: 'rejected', label: 'Rejected' },
  { id: 'all', label: 'All' },
];

const PAYMENT_QUEUE_FILTERS = [
  { id: 'pending', label: 'Pending' },
  { id: 'verified', label: 'Verified' },
  { id: 'rejected', label: 'Rejected' },
  { id: 'all', label: 'All' },
];

const AUDIT_TONES = {
  'expense.submitted': 'slate',
  'expense.approved': 'green',
  'expense.rejected': 'red',
  'payment.submitted': 'slate',
  'payment.verified': 'green',
  'payment.rejected': 'red',
  'adjustment.created': 'violet',
  'member.updated': 'blue',
  'settings.updated': 'blue',
};

const KIND_LABELS = { correction: 'Correction', reversal: 'Reversal', manual: 'Manual' };

function formatSigned(amount) {
  return formatPiastres(amount, { showPlus: true });
}

function loadingBlock(text) {
  return `
    <div class="empty-state" role="status">
      <span class="spinner spinner-lg" aria-hidden="true"></span>
      <p>${escapeHtml(text)}</p>
    </div>
  `;
}

function sortNewest(rows) {
  return rows
    .slice()
    .sort((a, b) => (toDate(b.createdAt)?.getTime() || 0) - (toDate(a.createdAt)?.getTime() || 0));
}

document.addEventListener('DOMContentLoaded', async () => {
  const ctx = await initProtectedPage({ page: 'approvals' });
  if (!ctx) return;
  const { profile } = ctx;

  const requestedTab = getQueryParam('tab');
  const initialTab = TABS.includes(requestedTab) ? requestedTab : 'expenses';

  const state = {
    users: null,
    expenses: null,
    payments: null,
    adjustments: null,
    auditLogs: null,
    activeTab: initialTab,
    expenseFilter: 'pending',
    expenseSearch: '',
    paymentFilter: 'pending',
    paymentSearch: '',
    auditAction: 'all',
    auditSearch: '',
    review: null,
  };
  let errorShown = false;
  let deepLinkChecked = false;

  // -------------------------------------------------------------------------
  // Shared helpers
  // -------------------------------------------------------------------------
  const noticesRoot = document.getElementById('approvals-notices');
  const tabsRoot = document.querySelector('.tabs');
  const reviewDialog = document.getElementById('review-dialog');

  function showDataError(error) {
    toast(error?.message || 'Approval data could not be loaded.', 'error');
    if (errorShown) return;
    errorShown = true;
    if (noticesRoot) {
      noticesRoot.hidden = false;
      noticesRoot.innerHTML = `
        <div class="banner-strip banner-strip-warning" role="alert">
          ${icon('alert', 17)}
          <div><strong>Live updates are unavailable.</strong> ${escapeHtml(error?.message || 'Check your connection and reload the page.')}</div>
        </div>
      `;
    }
  }

  function usersMap() {
    return new Map((state.users || []).map((user) => [user.uid, user]));
  }

  function memberName(uid) {
    const user = usersMap().get(uid);
    return user?.displayName || user?.email || 'Unknown member';
  }

  function setTabCount(tab, count, highlight = false) {
    const badge = document.querySelector(`[data-tab-count="${tab}"]`);
    if (!badge) return;
    badge.textContent = String(count);
    badge.classList.toggle('has-items', Boolean(highlight && count > 0));
  }

  function refreshApprovalsBadge() {
    if (state.expenses === null || state.payments === null) return;
    const pendingExpenses = state.expenses.filter((e) => e.status === 'pending').length;
    const pendingPayments = state.payments.filter((p) => p.status === 'pending').length;
    updateApprovalsBadge(pendingExpenses + pendingPayments);
  }

  // -------------------------------------------------------------------------
  // Tabs
  // -------------------------------------------------------------------------
  function setActiveTab(tab, { focus = false, updateUrl = true } = {}) {
    const target = TABS.includes(tab) ? tab : 'expenses';
    state.activeTab = target;
    document.querySelectorAll('.tab-btn').forEach((button) => {
      const active = button.dataset.tab === target;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
      if (active && focus) button.focus();
    });
    TABS.forEach((name) => {
      const panel = document.getElementById(`panel-${name}`);
      if (panel) panel.hidden = name !== target;
    });
    if (updateUrl) {
      try {
        const url = new URL(window.location.href);
        if (target === 'expenses') url.searchParams.delete('tab');
        else url.searchParams.set('tab', target);
        url.searchParams.delete('review');
        url.searchParams.delete('type');
        window.history.replaceState({}, '', url);
      } catch {
        // History updates are a convenience only.
      }
    }
  }

  tabsRoot?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-tab]');
    if (!button) return;
    setActiveTab(button.dataset.tab);
  });

  tabsRoot?.addEventListener('keydown', (event) => {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
    const currentIndex = TABS.indexOf(state.activeTab);
    let nextIndex = currentIndex;
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % TABS.length;
    if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + TABS.length) % TABS.length;
    if (event.key === 'Home') nextIndex = 0;
    if (event.key === 'End') nextIndex = TABS.length - 1;
    event.preventDefault();
    setActiveTab(TABS[nextIndex], { focus: true });
  });

  // -------------------------------------------------------------------------
  // Expenses queue
  // -------------------------------------------------------------------------
  const expenseChipsRoot = document.getElementById('approval-expense-chips');
  const expenseSearchInput = document.getElementById('approval-expense-search');
  const expensesTableRoot = document.getElementById('approval-expenses-table');
  const expenseSub = document.getElementById('approval-expense-sub');

  function renderExpenseChips() {
    if (!expenseChipsRoot || state.expenses === null) return;
    const counts = { all: state.expenses.length, pending: 0, approved: 0, rejected: 0 };
    state.expenses.forEach((expense) => {
      if (counts[expense.status] !== undefined) counts[expense.status] += 1;
    });
    expenseChipsRoot.innerHTML = EXPENSE_QUEUE_FILTERS.map((filter) => {
      const active = state.expenseFilter === filter.id;
      return `
        <button type="button" class="chip ${active ? 'is-active' : ''}" data-expense-filter="${filter.id}" aria-pressed="${active}">
          ${escapeHtml(filter.label)}<span class="chip-count">${counts[filter.id] ?? 0}</span>
        </button>
      `;
    }).join('');
  }

  function renderExpenses() {
    if (!expensesTableRoot) return;
    if (state.expenses === null || state.users === null) {
      expensesTableRoot.innerHTML = loadingBlock('Loading expense submissions…');
      return;
    }
    renderExpenseChips();
    setTabCount('expenses', state.expenses.filter((e) => e.status === 'pending').length, true);

    const users = usersMap();
    let visible = state.expenses.slice();
    if (state.expenseFilter !== 'all') {
      visible = visible.filter((expense) => expense.status === state.expenseFilter);
    }
    if (state.expenseSearch) {
      visible = visible.filter((expense) => {
        const creator = users.get(expense.createdBy);
        const haystack = [
          expense.id,
          expense.supplier,
          expense.invoiceNumber,
          expense.category,
          PAYMENT_SOURCES[expense.paymentSource],
          creator?.displayName,
          creator?.email,
          expense.reviewNote,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return haystack.includes(state.expenseSearch);
      });
    }
    visible.sort((a, b) => {
      if (state.expenseFilter === 'all') {
        const ap = a.status === 'pending' ? 0 : 1;
        const bp = b.status === 'pending' ? 0 : 1;
        if (ap !== bp) return ap - bp;
      }
      return (toDate(b.createdAt)?.getTime() || 0) - (toDate(a.createdAt)?.getTime() || 0);
    });

    const filterLabel = EXPENSE_QUEUE_FILTERS.find((f) => f.id === state.expenseFilter)?.label || 'All';
    if (expenseSub) {
      expenseSub.textContent = `${visible.length} of ${state.expenses.length} expense record${state.expenses.length === 1 ? '' : 's'} shown · ${state.expenseFilter === 'pending' ? 'pending review queue' : state.expenseFilter === 'all' ? 'all statuses' : `${filterLabel.toLowerCase()} expenses`}${state.expenseSearch ? ' · filtered by search' : ''}${state.expenseFilter === 'all' ? ' · pending first, then newest' : ' · newest first'}`;
    }

    if (visible.length === 0) {
      const anyPending = state.expenses.some((e) => e.status === 'pending');
      const hasAny = state.expenses.length > 0;
      expensesTableRoot.innerHTML = emptyStateHtml({
        iconName: state.expenseFilter === 'pending' && !state.expenseSearch ? 'checkCircle' : hasAny ? 'filter' : 'receipt',
        title:
          state.expenseFilter === 'pending' && !state.expenseSearch
            ? 'Nothing waiting for approval'
            : hasAny
              ? 'No submissions match these filters'
              : 'No expense submissions yet',
        message:
          state.expenseFilter === 'pending' && !state.expenseSearch
            ? anyPending
              ? 'No pending expenses remain in this queue.'
              : 'New member expense submissions arrive here for review. Approved records remain available under the Approved and All filters.'
            : hasAny
              ? 'Try clearing the search or switching the status filter.'
              : 'When team members submit expenses or scan invoices, they will appear here for you to review.',
      });
      return;
    }

    const rows = visible
      .map((expense) => {
        const creator = users.get(expense.createdBy);
        const creatorName = creator?.displayName || creator?.email || 'Unknown member';
        const sourceTone = expense.paymentSource === 'personal' ? 'badge-blue' : 'badge-slate';
        const actions = [];
        if (expense.receiptPath) {
          actions.push(
            `<button type="button" class="btn btn-sm btn-secondary" data-view-expense-receipt="${escapeHtml(expense.id)}" title="Open attached receipt">${icon('eye', 15)}<span>Receipt</span></button>`
          );
        }
        if (expense.status === 'pending') {
          actions.push(
            `<button type="button" class="btn btn-sm btn-primary" data-review-expense="${escapeHtml(expense.id)}">${icon('shield', 15)}<span>Review</span></button>`
          );
        } else {
          actions.push(
            `<button type="button" class="btn btn-sm btn-secondary" data-review-expense="${escapeHtml(expense.id)}">${icon('file', 15)}<span>Details</span></button>`
          );
        }
        const note = expense.reviewNote
          ? `<span class="cell-sub" style="max-width: 230px; white-space: normal;">${escapeHtml(expense.reviewNote)}</span>`
          : expense.reviewedAt && expense.status !== 'pending'
            ? `<span class="cell-sub">${escapeHtml(formatDateTime(expense.reviewedAt))}</span>`
            : '';
        const ocrBadge = expense.ocrExtraction || expense.ocrText
          ? ` <span class="badge badge-violet no-dot" title="Submitted with OCR evidence verified by the member">OCR</span>`
          : '';
        return `
          <tr>
            <td>
              <span class="cell-main">${escapeHtml(expense.supplier || 'Unnamed supplier')}${ocrBadge}</span>
              <span class="cell-sub">${expense.invoiceNumber ? `Invoice ${escapeHtml(expense.invoiceNumber)}` : 'No invoice number'} · ${escapeHtml(expense.category || 'Uncategorised')}</span>
            </td>
            <td>
              <div class="cell-stack">
                ${avatarHtml(creatorName, expense.createdBy, 'sm')}
                <div>
                  <span class="cell-main">${escapeHtml(creatorName)}</span>
                  <span class="cell-sub">Bought ${escapeHtml(formatPurchaseDate(expense.purchaseDate))}</span>
                </div>
              </div>
            </td>
            <td><span class="badge ${sourceTone} no-dot">${escapeHtml(PAYMENT_SOURCES[expense.paymentSource] || 'Unknown')}</span></td>
            <td class="num cell-strong">${escapeHtml(formatPiastres(expense.totalAmount))}</td>
            <td>${escapeHtml(formatDateTime(expense.createdAt))}</td>
            <td>
              ${statusPill(expense.status, 'expense')}
              ${note}
            </td>
            <td class="col-actions"><div class="row-actions">${actions.join('')}</div></td>
          </tr>
        `;
      })
      .join('');

    expensesTableRoot.innerHTML = `
      <div class="table-wrap">
        <table class="data-table" aria-label="Expense submissions">
          <thead>
            <tr>
              <th scope="col">Supplier / invoice</th>
              <th scope="col">Member</th>
              <th scope="col">Payment source</th>
              <th scope="col" class="num">Total</th>
              <th scope="col">Submitted</th>
              <th scope="col">Status</th>
              <th scope="col" class="col-actions">Actions</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  expenseChipsRoot?.addEventListener('click', (event) => {
    const chip = event.target.closest('[data-expense-filter]');
    if (!chip) return;
    state.expenseFilter = chip.dataset.expenseFilter || 'pending';
    renderExpenses();
  });

  if (expenseSearchInput) {
    const apply = debounce(() => {
      state.expenseSearch = expenseSearchInput.value.trim().toLowerCase();
      renderExpenses();
    }, 120);
    expenseSearchInput.addEventListener('input', apply);
  }

  expensesTableRoot?.addEventListener('click', (event) => {
    const receiptTrigger = event.target.closest('[data-view-expense-receipt]');
    if (receiptTrigger) {
      const expense = (state.expenses || []).find((e) => e.id === receiptTrigger.dataset.viewExpenseReceipt);
      if (!expense?.receiptPath) return;
      openReceiptViewer(expense.receiptPath, {
        title: `Receipt · ${expense.supplier || 'Expense'}`,
        subtitle: `${memberName(expense.createdBy)} · ${formatPiastres(expense.totalAmount)} · ${formatPurchaseDate(expense.purchaseDate)}`,
      });
      return;
    }
    const reviewTrigger = event.target.closest('[data-review-expense]');
    if (reviewTrigger) {
      const expense = (state.expenses || []).find((e) => e.id === reviewTrigger.dataset.reviewExpense);
      if (expense) openReview('expense', expense);
    }
  });

  // -------------------------------------------------------------------------
  // Payments queue
  // -------------------------------------------------------------------------
  const paymentChipsRoot = document.getElementById('approval-payment-chips');
  const paymentSearchInput = document.getElementById('approval-payment-search');
  const paymentsTableRoot = document.getElementById('approval-payments-table');
  const paymentSub = document.getElementById('approval-payment-sub');

  function renderPaymentChips() {
    if (!paymentChipsRoot || state.payments === null) return;
    const counts = { all: state.payments.length, pending: 0, verified: 0, rejected: 0 };
    state.payments.forEach((payment) => {
      if (counts[payment.status] !== undefined) counts[payment.status] += 1;
    });
    paymentChipsRoot.innerHTML = PAYMENT_QUEUE_FILTERS.map((filter) => {
      const active = state.paymentFilter === filter.id;
      return `
        <button type="button" class="chip ${active ? 'is-active' : ''}" data-payment-filter="${filter.id}" aria-pressed="${active}">
          ${escapeHtml(filter.label)}<span class="chip-count">${counts[filter.id] ?? 0}</span>
        </button>
      `;
    }).join('');
  }

  function renderPayments() {
    if (!paymentsTableRoot) return;
    if (state.payments === null || state.users === null) {
      paymentsTableRoot.innerHTML = loadingBlock('Loading payment submissions…');
      return;
    }
    renderPaymentChips();
    setTabCount('payments', state.payments.filter((p) => p.status === 'pending').length, true);

    const users = usersMap();
    let visible = state.payments.slice();
    if (state.paymentFilter !== 'all') {
      visible = visible.filter((payment) => payment.status === state.paymentFilter);
    }
    if (state.paymentSearch) {
      visible = visible.filter((payment) => {
        const member = users.get(payment.memberId);
        const haystack = [
          payment.id,
          member?.displayName,
          member?.email,
          PAYMENT_METHODS[payment.paymentMethod],
          payment.paymentMethod,
          payment.paymentDate,
          formatPurchaseDate(payment.paymentDate),
          payment.reviewNote,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return haystack.includes(state.paymentSearch);
      });
    }
    visible.sort((a, b) => {
      if (state.paymentFilter === 'all') {
        const ap = a.status === 'pending' ? 0 : 1;
        const bp = b.status === 'pending' ? 0 : 1;
        if (ap !== bp) return ap - bp;
      }
      return (toDate(b.createdAt)?.getTime() || 0) - (toDate(a.createdAt)?.getTime() || 0);
    });

    const filterLabel = PAYMENT_QUEUE_FILTERS.find((f) => f.id === state.paymentFilter)?.label || 'All';
    if (paymentSub) {
      paymentSub.textContent = `${visible.length} of ${state.payments.length} payment record${state.payments.length === 1 ? '' : 's'} shown · ${state.paymentFilter === 'pending' ? 'pending verification queue' : state.paymentFilter === 'all' ? 'all statuses' : `${filterLabel.toLowerCase()} payments`}${state.paymentSearch ? ' · filtered by search' : ''}${state.paymentFilter === 'all' ? ' · pending first, then newest' : ' · newest first'}`;
    }

    if (visible.length === 0) {
      const hasAny = state.payments.length > 0;
      paymentsTableRoot.innerHTML = emptyStateHtml({
        iconName: state.paymentFilter === 'pending' && !state.paymentSearch ? 'checkCircle' : hasAny ? 'filter' : 'wallet',
        title:
          state.paymentFilter === 'pending' && !state.paymentSearch
            ? 'Nothing waiting for verification'
            : hasAny
              ? 'No payments match these filters'
              : 'No payment submissions yet',
        message:
          state.paymentFilter === 'pending' && !state.paymentSearch
            ? 'New member payment records arrive here for verification. Verified records remain available under the Verified and All filters.'
            : hasAny
              ? 'Try clearing the search or switching the status filter.'
              : 'When team members record payments, they will appear here for you to verify.',
      });
      return;
    }

    const rows = visible
      .map((payment) => {
        const member = users.get(payment.memberId);
        const memberDisplay = member?.displayName || member?.email || 'Unknown member';
        const actions = [];
        if (payment.proofPath) {
          actions.push(
            `<button type="button" class="btn btn-sm btn-secondary" data-view-payment-proof="${escapeHtml(payment.id)}" title="Open payment proof">${icon('eye', 15)}<span>Proof</span></button>`
          );
        }
        if (payment.status === 'pending') {
          actions.push(
            `<button type="button" class="btn btn-sm btn-primary" data-review-payment="${escapeHtml(payment.id)}">${icon('shield', 15)}<span>Verify</span></button>`
          );
        } else {
          actions.push(
            `<button type="button" class="btn btn-sm btn-secondary" data-review-payment="${escapeHtml(payment.id)}">${icon('file', 15)}<span>Details</span></button>`
          );
        }
        const note = payment.reviewNote
          ? `<span class="cell-sub" style="max-width: 230px; white-space: normal;">${escapeHtml(payment.reviewNote)}</span>`
          : payment.reviewedAt && payment.status !== 'pending'
            ? `<span class="cell-sub">${escapeHtml(formatDateTime(payment.reviewedAt))}</span>`
            : '';
        return `
          <tr>
            <td>
              <div class="cell-stack">
                ${avatarHtml(memberDisplay, payment.memberId, 'sm')}
                <div>
                  <span class="cell-main">${escapeHtml(memberDisplay)}</span>
                  <span class="cell-sub">${escapeHtml(member?.email || 'No email on file')}</span>
                </div>
              </div>
            </td>
            <td><span class="badge badge-slate no-dot">${escapeHtml(PAYMENT_METHODS[payment.paymentMethod] || 'Other')}</span></td>
            <td>${escapeHtml(formatPurchaseDate(payment.paymentDate))}</td>
            <td class="num cell-strong">${escapeHtml(formatPiastres(payment.amount))}</td>
            <td>${payment.proofPath ? '<span class="badge badge-green">Attached</span>' : '<span class="badge badge-slate">None</span>'}</td>
            <td>${escapeHtml(formatDateTime(payment.createdAt))}</td>
            <td>
              ${statusPill(payment.status, 'payment')}
              ${note}
            </td>
            <td class="col-actions"><div class="row-actions">${actions.join('')}</div></td>
          </tr>
        `;
      })
      .join('');

    paymentsTableRoot.innerHTML = `
      <div class="table-wrap">
        <table class="data-table" aria-label="Payment submissions">
          <thead>
            <tr>
              <th scope="col">Member</th>
              <th scope="col">Method</th>
              <th scope="col">Payment date</th>
              <th scope="col" class="num">Amount</th>
              <th scope="col">Proof</th>
              <th scope="col">Submitted</th>
              <th scope="col">Status</th>
              <th scope="col" class="col-actions">Actions</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  paymentChipsRoot?.addEventListener('click', (event) => {
    const chip = event.target.closest('[data-payment-filter]');
    if (!chip) return;
    state.paymentFilter = chip.dataset.paymentFilter || 'pending';
    renderPayments();
  });

  if (paymentSearchInput) {
    const apply = debounce(() => {
      state.paymentSearch = paymentSearchInput.value.trim().toLowerCase();
      renderPayments();
    }, 120);
    paymentSearchInput.addEventListener('input', apply);
  }

  paymentsTableRoot?.addEventListener('click', (event) => {
    const proofTrigger = event.target.closest('[data-view-payment-proof]');
    if (proofTrigger) {
      const payment = (state.payments || []).find((p) => p.id === proofTrigger.dataset.viewPaymentProof);
      if (!payment?.proofPath) return;
      openReceiptViewer(payment.proofPath, {
        title: `Payment proof · ${memberName(payment.memberId)}`,
        subtitle: `${formatPiastres(payment.amount)} · ${PAYMENT_METHODS[payment.paymentMethod] || 'Payment'} · ${formatPurchaseDate(payment.paymentDate)}`,
      });
      return;
    }
    const reviewTrigger = event.target.closest('[data-review-payment]');
    if (reviewTrigger) {
      const payment = (state.payments || []).find((p) => p.id === reviewTrigger.dataset.reviewPayment);
      if (payment) openReview('payment', payment);
    }
  });

  // -------------------------------------------------------------------------
  // Review dialog
  // -------------------------------------------------------------------------
  const reviewEyebrow = document.getElementById('review-dialog-eyebrow');
  const reviewTitle = document.getElementById('review-dialog-title');
  const reviewSubtitle = document.getElementById('review-dialog-subtitle');
  const reviewReceipt = document.getElementById('review-receipt');
  const reviewDetails = document.getElementById('review-details');
  const reviewNoteField = document.getElementById('review-note-field');
  const reviewNote = document.getElementById('review-note');
  const reviewNoteError = document.getElementById('review-note-error');
  const reviewButtons = document.getElementById('review-buttons');
  const reviewCancelBtn = document.getElementById('review-cancel-btn');
  const reviewRejectBtn = document.getElementById('review-reject-btn');
  const reviewApproveBtn = document.getElementById('review-approve-btn');
  // The label spans are re-created whenever a button switches to its loading
  // state and back, so always look them up fresh instead of caching them.
  const reviewRejectLabel = () => document.getElementById('review-reject-label');
  const reviewApproveLabel = () => document.getElementById('review-approve-label');

  function viewerStateHtml({ iconName = 'image', title, text, isError = false }) {
    return `
      <div class="viewer-state ${isError ? 'viewer-state-error' : ''}">
        <span class="viewer-state-icon">${icon(iconName, 24)}</span>
        <h3>${escapeHtml(title)}</h3>
        <p class="muted">${escapeHtml(text)}</p>
      </div>
    `;
  }

  function loadReviewReceipt(review, kind, path) {
    if (!reviewReceipt) return;
    if (!path) {
      reviewReceipt.innerHTML = viewerStateHtml({
        iconName: 'image',
        title: kind === 'expense' ? 'No receipt image attached' : 'No payment proof attached',
        text:
          kind === 'expense'
            ? 'This expense was submitted without a receipt image. Review the entered values and line items carefully before deciding.'
            : 'This payment was submitted without proof. Confirm the cash handover or transfer directly before verifying.',
      });
      return;
    }
    reviewReceipt.innerHTML = `
      <div class="viewer-state" role="status">
        <span class="spinner" aria-hidden="true"></span>
        <p class="muted">Loading private image…</p>
      </div>
    `;
    getReceiptUrl(path)
      .then((url) => {
        if (state.review !== review || !reviewDialog.open) {
          URL.revokeObjectURL(url);
          return;
        }
        review.receiptUrl = url;
        reviewReceipt.innerHTML = `
          <figure class="receipt-figure">
            <img src="${url}" alt="${kind === 'expense' ? 'Original receipt image' : 'Original payment proof image'}" />
          </figure>
        `;
      })
      .catch((error) => {
        if (state.review !== review) return;
        reviewReceipt.innerHTML = viewerStateHtml({
          iconName: 'alert',
          title: kind === 'expense' ? 'Receipt image unavailable' : 'Proof image unavailable',
          text: error?.message || 'The private image could not be loaded.',
          isError: true,
        });
      });
  }

  function expenseReviewDetails(expense) {
    const users = usersMap();
    const creator = users.get(expense.createdBy);
    const creatorName = creator?.displayName || creator?.email || 'Unknown member';
    const reviewer = expense.reviewedBy ? users.get(expense.reviewedBy) : null;
    const items = Array.isArray(expense.lineItems) ? expense.lineItems : [];
    const sourceLabel = PAYMENT_SOURCES[expense.paymentSource] || 'Unknown source';

    const itemRows = items
      .map(
        (item) => `
        <div class="review-item-row">
          <div class="item-copy">
            <strong>${escapeHtml(item.description || 'Item')}</strong>
            <span>${escapeHtml(String(item.quantity ?? '—'))} × ${escapeHtml(formatPiastres(item.unitPrice))}</span>
          </div>
          <span class="item-total">${escapeHtml(formatPiastres(item.lineTotal))}</span>
        </div>
      `
      )
      .join('');

    const ocr = expense.ocrExtraction;
    let ocrBlock = '';
    if (ocr || expense.ocrText) {
      const uncertain = Array.isArray(ocr?.uncertainFields) ? ocr.uncertainFields : [];
      const confidenceText = ocr && Number.isFinite(Number(ocr.confidence)) ? `${Math.round(Number(ocr.confidence))}%` : 'unknown';
      ocrBlock = `
        <div class="ocr-evidence">
          <strong>OCR evidence attached</strong>${
            ocr
              ? ` · Confidence ${escapeHtml(confidenceText)} · Language ${escapeHtml(ocr.language || 'eng')} · Flagged fields: ${escapeHtml(uncertain.length ? uncertain.join(', ') : 'none')}`
              : ''
          }
          <br />The member confirmed they compared every extracted value with the original invoice before submitting. OCR never approves an expense.
          ${
            expense.ocrText
              ? `<details><summary>Show raw OCR text</summary><pre>${escapeHtml(expense.ocrText)}</pre></details>`
              : ''
          }
        </div>
      `;
    }

    return `
      <div class="form-alert form-alert-error" id="review-error" role="alert" hidden></div>
      <div class="review-amount">
        <div>
          <span>${escapeHtml(sourceLabel)} · ${escapeHtml(expense.category || 'Uncategorised')}</span>
          <strong>${escapeHtml(formatPiastres(expense.totalAmount))}</strong>
        </div>
        ${statusPill(expense.status, 'expense')}
      </div>
      <dl class="detail-grid">
        <div class="detail-item"><dt>Supplier</dt><dd>${escapeHtml(expense.supplier || '—')}</dd></div>
        <div class="detail-item"><dt>Invoice number</dt><dd>${escapeHtml(expense.invoiceNumber || 'Not provided')}</dd></div>
        <div class="detail-item"><dt>Purchase date</dt><dd>${escapeHtml(formatPurchaseDate(expense.purchaseDate))}</dd></div>
        <div class="detail-item"><dt>Payment source</dt><dd>${escapeHtml(sourceLabel)}</dd></div>
        <div class="detail-item"><dt>Submitted by</dt><dd>${escapeHtml(creatorName)}<small>${escapeHtml(creator?.email || '')}</small></dd></div>
        <div class="detail-item"><dt>Submitted at</dt><dd>${escapeHtml(formatDateTime(expense.createdAt))}</dd></div>
        ${
          expense.reviewedAt
            ? `<div class="detail-item"><dt>Reviewed by</dt><dd>${escapeHtml(reviewer?.displayName || 'Administrator')}<small>${escapeHtml(formatDateTime(expense.reviewedAt))}</small></dd></div>`
            : ''
        }
        ${
          expense.reviewNote
            ? `<div class="detail-item" style="grid-column: 1 / -1;"><dt>Review note</dt><dd>${escapeHtml(expense.reviewNote)}</dd></div>`
            : ''
        }
      </dl>
      <div class="review-items">
        <div class="review-items-head"><span>Line items (${items.length})</span><span>Line total</span></div>
        ${itemRows || '<div class="review-item-row"><span class="muted small">No line items recorded.</span></div>'}
      </div>
      <div class="review-totals">
        <div><span>Subtotal</span><strong>${escapeHtml(formatPiastres(expense.subtotal))}</strong></div>
        <div><span>Tax / VAT</span><strong>${escapeHtml(formatPiastres(expense.tax))}</strong></div>
        <div><span>Discount</span><strong>${escapeHtml(formatPiastres(Number.isInteger(expense.discount) ? expense.discount : 0))}</strong></div>
        <div><span>Receipt image</span><strong>${expense.receiptPath ? 'Attached' : 'None'}</strong></div>
        <div class="is-grand"><span>Grand total</span><strong>${escapeHtml(formatPiastres(expense.totalAmount))}</strong></div>
      </div>
      ${ocrBlock}
    `;
  }

  function paymentReviewDetails(payment) {
    const users = usersMap();
    const member = users.get(payment.memberId);
    const memberDisplay = member?.displayName || member?.email || 'Unknown member';
    const reviewer = payment.reviewedBy ? users.get(payment.reviewedBy) : null;
    // The credited seat (memberId) and the person who recorded the payment
    // (recordedBy) can differ when an administrator enters a payment for
    // another seat holder. Keep that distinction visible during verification.
    const recorder = payment.recordedBy && payment.recordedBy !== payment.memberId
      ? users.get(payment.recordedBy)
      : null;
    const methodLabel = PAYMENT_METHODS[payment.paymentMethod] || 'Other';
    return `
      <div class="form-alert form-alert-error" id="review-error" role="alert" hidden></div>
      <div class="review-amount">
        <div>
          <span>${escapeHtml(methodLabel)} · paid ${escapeHtml(formatPurchaseDate(payment.paymentDate))}</span>
          <strong>${escapeHtml(formatPiastres(payment.amount))}</strong>
        </div>
        ${statusPill(payment.status, 'payment')}
      </div>
      <dl class="detail-grid">
        <div class="detail-item"><dt>Member (credited seat)</dt><dd>${escapeHtml(memberDisplay)}</dd></div>
        <div class="detail-item"><dt>Email</dt><dd style="font-weight: 500;">${escapeHtml(member?.email || 'No email on file')}</dd></div>
        ${recorder ? `<div class="detail-item"><dt>Recorded by</dt><dd>${escapeHtml(recorder.displayName || recorder.email || 'Administrator')}</dd></div>` : ''}
        <div class="detail-item"><dt>Payment method</dt><dd>${escapeHtml(methodLabel)}</dd></div>
        <div class="detail-item"><dt>Payment date</dt><dd>${escapeHtml(formatPurchaseDate(payment.paymentDate))}</dd></div>
        <div class="detail-item"><dt>Submitted at</dt><dd>${escapeHtml(formatDateTime(payment.createdAt))}</dd></div>
        <div class="detail-item"><dt>Proof image</dt><dd>${payment.proofPath ? 'Attached privately' : 'Not attached'}</dd></div>
        ${
          payment.reviewedAt
            ? `<div class="detail-item"><dt>Reviewed by</dt><dd>${escapeHtml(reviewer?.displayName || 'Administrator')}<small>${escapeHtml(formatDateTime(payment.reviewedAt))}</small></dd></div>`
            : ''
        }
        ${
          payment.reviewNote
            ? `<div class="detail-item" style="grid-column: 1 / -1;"><dt>Review note</dt><dd>${escapeHtml(payment.reviewNote)}</dd></div>`
            : ''
        }
      </dl>
      <div class="ocr-evidence">
        <strong>Verification checklist</strong><br />
        Confirm the amount and date match the transfer receipt, wallet screenshot, or cash handover, and that the payment belongs to this member.
        Verifying adds ${escapeHtml(formatPiastres(payment.amount))} to their credit and reduces their remaining balance. Rejecting leaves balances unchanged.
      </div>
    `;
  }

  function openReview(kind, recordOrId) {
    const list = kind === 'expense' ? state.expenses : state.payments;
    const id = typeof recordOrId === 'string' ? recordOrId : recordOrId?.id;
    const record = (list || []).find((item) => item.id === id);
    if (!record) {
      toast('That record could not be found.', 'warning');
      return;
    }
    if (state.review?.receiptUrl) URL.revokeObjectURL(state.review.receiptUrl);

    const review = { kind, id: record.id, record, receiptUrl: null, submitting: false };
    state.review = review;
    const isExpense = kind === 'expense';
    const pending = record.status === 'pending';
    const memberDisplay = isExpense
      ? memberName(record.createdBy)
      : memberName(record.memberId);

    if (reviewEyebrow) reviewEyebrow.textContent = isExpense ? 'Expense approval' : 'Payment verification';
    if (reviewTitle) {
      reviewTitle.textContent = isExpense
        ? record.supplier || 'Expense submission'
        : `${memberDisplay} · payment`;
    }
    if (reviewSubtitle) {
      reviewSubtitle.textContent = `${formatPiastres(isExpense ? record.totalAmount : record.amount)} · submitted ${formatDateTime(record.createdAt)} by ${memberDisplay}${pending ? '' : ' · already reviewed (read-only)'}`;
    }

    loadReviewReceipt(review, kind, isExpense ? record.receiptPath : record.proofPath);

    if (reviewDetails) {
      reviewDetails.innerHTML = isExpense ? expenseReviewDetails(record) : paymentReviewDetails(record);
    }

    if (reviewNote) {
      reviewNote.value = '';
      reviewNote.disabled = !pending;
    }
    if (reviewNoteError) {
      reviewNoteError.hidden = true;
      reviewNoteError.textContent = '';
    }
    if (reviewNoteField) reviewNoteField.hidden = !pending;
    if (reviewButtons) reviewButtons.hidden = !pending;
    if (reviewCancelBtn) reviewCancelBtn.textContent = pending ? 'Cancel' : 'Close';
    const rejectLabel = reviewRejectLabel();
    if (rejectLabel) rejectLabel.textContent = isExpense ? 'Reject expense' : 'Reject payment';
    const approveLabel = reviewApproveLabel();
    if (approveLabel) approveLabel.textContent = isExpense ? 'Approve expense' : 'Verify payment';

    openDialog(reviewDialog);
  }

  function showReviewError(message) {
    const box = document.getElementById('review-error');
    if (!box) {
      toast(message, 'error');
      return;
    }
    box.hidden = false;
    box.innerHTML = `<div>${escapeHtml(message)}</div>`;
    box.scrollIntoView({ block: 'nearest' });
  }

  async function handleReviewDecision(approve) {
    const review = state.review;
    if (!review || review.submitting) return;
    const isExpense = review.kind === 'expense';
    const list = isExpense ? state.expenses : state.payments;
    const latest = (list || []).find((item) => item.id === review.id) || review.record;
    const box = document.getElementById('review-error');
    if (box) {
      box.hidden = true;
      box.innerHTML = '';
    }
    if (reviewNoteError) {
      reviewNoteError.hidden = true;
      reviewNoteError.textContent = '';
    }
    if (latest.status !== 'pending') {
      showReviewError('This submission has already been reviewed. Close the dialog and refresh the queue.');
      return;
    }

    const note = (reviewNote?.value || '').trim();
    if (!approve && note.length < 3) {
      if (reviewNoteError) {
        reviewNoteError.hidden = false;
        reviewNoteError.textContent = `Enter a short reason (at least 3 characters) for rejecting this ${isExpense ? 'expense' : 'payment'}.`;
      }
      reviewNote?.focus();
      return;
    }
    if (note.length > 500) {
      if (reviewNoteError) {
        reviewNoteError.hidden = false;
        reviewNoteError.textContent = 'Review notes must be 500 characters or fewer.';
      }
      reviewNote?.focus();
      return;
    }

    review.submitting = true;
    if (reviewApproveBtn) reviewApproveBtn.disabled = true;
    if (reviewRejectBtn) reviewRejectBtn.disabled = true;
    const activeButton = approve ? reviewApproveBtn : reviewRejectBtn;
    setButtonLoading(activeButton, true, approve ? (isExpense ? 'Approving…' : 'Verifying…') : 'Rejecting…');

    try {
      if (isExpense) {
        await reviewExpense(profile, latest, approve ? 'approved' : 'rejected', note);
      } else {
        await reviewPayment(profile, latest, approve ? 'verified' : 'rejected', note);
      }
      closeDialog(reviewDialog, approve ? 'approved' : 'rejected');
      if (isExpense) {
        toast(
          approve
            ? 'Expense approved. It now counts in total project expenses' +
                (latest.paymentSource === 'personal' ? ' and the member’s reimbursable advances.' : '.')
            : 'Expense rejected. Balances are unchanged and the reason was recorded.',
          approve ? 'success' : 'info'
        );
      } else {
        toast(
          approve
            ? 'Payment verified. It now counts toward the member’s credit.'
            : 'Payment rejected. Balances are unchanged and the reason was recorded.',
          approve ? 'success' : 'info'
        );
      }
    } catch (error) {
      const message = error?.message || 'The review decision could not be saved.';
      showReviewError(message);
      toast(message, 'error');
    } finally {
      review.submitting = false;
      if (reviewApproveBtn) {
        reviewApproveBtn.disabled = false;
        setButtonLoading(reviewApproveBtn, false);
      }
      if (reviewRejectBtn) {
        reviewRejectBtn.disabled = false;
        setButtonLoading(reviewRejectBtn, false);
      }
    }
  }

  reviewApproveBtn?.addEventListener('click', () => handleReviewDecision(true));
  reviewRejectBtn?.addEventListener('click', () => handleReviewDecision(false));

  reviewDialog?.addEventListener('close', () => {
    if (state.review?.receiptUrl) URL.revokeObjectURL(state.review.receiptUrl);
    state.review = null;
    if (reviewReceipt) reviewReceipt.innerHTML = '';
    if (reviewDetails) reviewDetails.innerHTML = '';
    if (reviewNote) reviewNote.value = '';
  });

  // -------------------------------------------------------------------------
  // Adjustments
  // -------------------------------------------------------------------------
  const adjForm = document.getElementById('adjustment-form');
  const adjError = document.getElementById('adj-form-error');
  const adjMember = document.getElementById('adj-member');
  const adjKind = document.getElementById('adj-kind');
  const adjReverseField = document.getElementById('adj-reverse-field');
  const adjReverse = document.getElementById('adj-reverse');
  const adjType = document.getElementById('adj-type');
  const adjTargetField = document.getElementById('adj-target-field');
  const adjTarget = document.getElementById('adj-target');
  const adjAmount = document.getElementById('adj-amount');
  const adjAmountHint = document.getElementById('adj-amount-hint');
  const adjReason = document.getElementById('adj-reason');
  const adjPreview = document.getElementById('adj-preview');
  const adjReset = document.getElementById('adj-reset');
  const adjSubmit = document.getElementById('adj-submit');
  const adjLedgerRoot = document.getElementById('adjustments-ledger');
  const adjLedgerSub = document.getElementById('adj-ledger-sub');
  const manualTypeOption = adjType?.querySelector('option[value="manual_credit"]') || null;
  let adjSubmitting = false;

  function reversibleAdjustments() {
    const all = state.adjustments || [];
    const reversedIds = new Set(all.filter((a) => a.reversesAdjustmentId).map((a) => a.reversesAdjustmentId));
    return all.filter((a) => a.kind !== 'reversal' && !reversedIds.has(a.id));
  }

  function selectedReversalOriginal() {
    if (!adjReverse?.value) return null;
    return (state.adjustments || []).find((a) => a.id === adjReverse.value) || null;
  }

  function populateAdjustmentMembers() {
    if (!adjMember) return;
    const current = adjMember.value;
    const members = (state.users || [])
      .filter((user) =>
        ['admin', 'member'].includes(user.role)
        && Number.isInteger(user.memberNumber)
        && user.memberNumber >= 1
        && user.memberNumber <= 10
      )
      .sort((a, b) => (a.memberNumber ?? 999) - (b.memberNumber ?? 999) || String(a.displayName || '').localeCompare(String(b.displayName || ''), 'en'));
    adjMember.innerHTML = `
      <option value="">Choose a seat holder…</option>
      ${members
        .map(
          (member) => `
          <option value="${escapeHtml(member.uid)}">#${escapeHtml(String(member.memberNumber))} · ${escapeHtml(member.displayName || member.email || 'Seat holder')}${member.role === 'admin' ? ' · Administrator' : ''}${member.active === false ? ' (inactive)' : ''}</option>
        `
        )
        .join('')}
    `;
    if (members.some((member) => member.uid === current)) adjMember.value = current;
  }

  function populateReversalOptions() {
    if (!adjReverse) return;
    const current = adjReverse.value;
    const reversible = reversibleAdjustments();
    adjReverse.innerHTML = reversible.length
      ? reversible
          .map(
            (adj) => `
            <option value="${escapeHtml(adj.id)}">${escapeHtml(ADJUSTMENT_TYPES[adj.type]?.shortLabel || adj.type)} · ${escapeHtml(memberName(adj.memberId))} · ${escapeHtml(formatSigned(adj.amount))} · ${escapeHtml((adj.reason || '').slice(0, 60))}</option>
          `
          )
          .join('')
      : '<option value="">No reversible adjustments available</option>';
    if (reversible.some((adj) => adj.id === current)) adjReverse.value = current;
  }

  function clearAdjErrors() {
    if (adjError) {
      adjError.hidden = true;
      adjError.innerHTML = '';
    }
    adjForm?.querySelectorAll('.field-error').forEach((el) => {
      el.hidden = true;
      el.textContent = '';
    });
    adjForm?.querySelectorAll('.is-invalid').forEach((el) => el.classList.remove('is-invalid'));
  }

  function setAdjFieldError(key, message) {
    const errorEl = adjForm?.querySelector(`[data-error-for="${key}"]`);
    if (errorEl) {
      errorEl.hidden = false;
      errorEl.textContent = message;
    }
    const input =
      key === 'memberId' ? adjMember : key === 'amount' ? adjAmount : key === 'reason' ? adjReason : key === 'type' ? adjType : null;
    if (input) {
      input.classList.add('is-invalid');
      if (key === 'memberId' || key === 'amount' || key === 'reason') input.focus?.();
    }
  }

  function showAdjErrors(errors) {
    errors.forEach((error) => {
      let key = null;
      if (/team member/i.test(error)) key = 'memberId';
      else if (/adjustment type/i.test(error)) key = 'type';
      else if (/amount/i.test(error)) key = 'amount';
      else if (/reason/i.test(error)) key = 'reason';
      else if (/record ID/i.test(error)) key = 'targetId';
      else if (/revers/i.test(error)) key = 'reversesAdjustmentId';
      if (key && ['memberId', 'type', 'amount', 'reason'].includes(key)) setAdjFieldError(key, error);
    });
    if (adjError) {
      adjError.hidden = false;
      adjError.innerHTML = `
        <div>
          <strong>Please fix ${errors.length === 1 ? 'this issue' : `these ${errors.length} issues`} before posting:</strong>
          <ul style="margin: 6px 0 0; padding-left: 18px; list-style: disc;">
            ${errors.slice(0, 8).map((error) => `<li>${escapeHtml(error)}</li>`).join('')}
          </ul>
        </div>
      `;
      adjError.scrollIntoView({ block: 'nearest' });
    }
  }

  function updateAdjustmentPreview() {
    if (!adjPreview) return;
    const kind = adjKind?.value || 'correction';
    const type = adjType?.value || 'personal_expense';
    const meta = ADJUSTMENT_TYPES[type];
    const original = kind === 'reversal' ? selectedReversalOriginal() : null;
    const flags = [];
    if (meta?.affectsProjectTotal) flags.push('Changes project total');
    if (meta?.affectsMemberCredit) flags.push('Changes member credit');
    if (flags.length === 0) flags.push('No ledger effect');
    adjPreview.innerHTML = `
      ${icon(kind === 'reversal' ? 'undo' : kind === 'manual' ? 'refreshCircle' : 'edit', 17)}
      <div>
        <strong>${escapeHtml(KIND_LABELS[kind] || 'Adjustment')} · ${escapeHtml(meta?.label || 'Adjustment')}</strong>
        <span>${escapeHtml(meta?.description || '')}${
          original
            ? ` Reverses ${escapeHtml(ADJUSTMENT_TYPES[original.type]?.shortLabel || original.type)} ${escapeHtml(formatSigned(original.amount))} for ${escapeHtml(memberName(original.memberId))}.`
            : ''
        }</span>
        <div class="flag-pills">${flags.map((flag) => `<span class="flag-pill">${escapeHtml(flag)}</span>`).join('')}</div>
      </div>
    `;
  }

  function syncAdjustmentForm() {
    if (!adjKind) return;
    const kind = adjKind.value;
    if (manualTypeOption) {
      manualTypeOption.hidden = kind !== 'manual';
    }

    if (kind === 'manual') {
      adjReverseField.hidden = true;
      adjReverse.disabled = true;
      adjTargetField.hidden = true;
      adjTarget.disabled = true;
      adjTarget.value = '';
      adjType.value = 'manual_credit';
      adjType.disabled = true;
      adjMember.disabled = false;
      adjAmount.disabled = false;
      if (adjAmountHint) adjAmountHint.textContent = 'Use a minus sign for a charge that reduces the member’s credit, or a plain/plus amount to increase it. Stored as integer piastres.';
    } else if (kind === 'reversal') {
      adjReverseField.hidden = false;
      adjReverse.disabled = false;
      adjType.disabled = true;
      adjTargetField.hidden = true;
      adjTarget.disabled = true;
      adjMember.disabled = true;
      adjAmount.disabled = true;
      const original = selectedReversalOriginal();
      if (original) {
        adjMember.value = original.memberId;
        adjType.value = original.type;
        adjTarget.value = original.targetId || '';
        adjAmount.value = piastresToInput(-original.amount);
        if (adjAmountHint) adjAmountHint.textContent = 'Auto-filled as the exact opposite of the original adjustment and locked. Each adjustment can be reversed only once.';
      } else {
        adjMember.value = '';
        adjType.value = 'personal_expense';
        adjTarget.value = '';
        adjAmount.value = '';
        if (adjAmountHint) adjAmountHint.textContent = 'Choose an adjustment to reverse. The member, type, and opposite amount are filled in automatically.';
      }
    } else {
      adjReverseField.hidden = true;
      adjReverse.disabled = true;
      adjType.disabled = false;
      adjTargetField.hidden = false;
      adjTarget.disabled = false;
      adjMember.disabled = false;
      adjAmount.disabled = false;
      if (adjType.value === 'manual_credit') adjType.value = 'personal_expense';
      if (adjAmountHint) adjAmountHint.textContent = 'Use a minus sign to reduce a total or credit, or a plain/plus amount to increase it. Stored as integer piastres.';
    }
    updateAdjustmentPreview();
  }

  function resetAdjustmentForm() {
    adjForm?.reset();
    if (adjKind) adjKind.value = 'correction';
    if (adjType) adjType.value = 'personal_expense';
    if (adjMember) adjMember.value = '';
    if (adjTarget) adjTarget.value = '';
    if (adjAmount) adjAmount.value = '';
    if (adjReason) adjReason.value = '';
    clearAdjErrors();
    syncAdjustmentForm();
  }

  function startReversal(adjustmentId) {
    const reversible = reversibleAdjustments();
    if (!reversible.some((adj) => adj.id === adjustmentId)) {
      toast('That adjustment can no longer be reversed.', 'warning');
      return;
    }
    adjKind.value = 'reversal';
    adjReverse.value = adjustmentId;
    clearAdjErrors();
    syncAdjustmentForm();
    updateAdjustmentPreview();
    document.getElementById('adjustment-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    window.setTimeout(() => adjReason?.focus(), 250);
    const original = selectedReversalOriginal();
    if (original) {
      toast(`Reversal pre-filled: ${formatSigned(-original.amount)} for ${memberName(original.memberId)}. Add a reason and post it.`, 'info');
    }
  }

  function renderAdjustments() {
    if (adjForm && state.users !== null) {
      populateAdjustmentMembers();
      populateReversalOptions();
      // Keep the form consistent if the selected reversal is no longer available.
      if (adjKind?.value === 'reversal') syncAdjustmentForm();
    }
    if (!adjLedgerRoot) return;
    if (state.adjustments === null || state.users === null) {
      adjLedgerRoot.innerHTML = loadingBlock('Loading adjustments…');
      adjLedgerSub.textContent = 'Loading adjustments…';
      return;
    }
    setTabCount('adjustments', state.adjustments.length);
    if (adjLedgerSub) {
      adjLedgerSub.textContent = `${state.adjustments.length} adjustment record${state.adjustments.length === 1 ? '' : 's'} · append-only · newest first`;
    }
    if (state.adjustments.length === 0) {
      adjLedgerRoot.innerHTML = emptyStateHtml({
        iconName: 'refreshCircle',
        title: 'No adjustments posted',
        message: 'Corrections, manual credits, and reversals will appear here. Use the form to post the first one.',
      });
      return;
    }

    const reversibleIds = new Set(reversibleAdjustments().map((adj) => adj.id));
    const reversedOriginalIds = new Set(
      state.adjustments.filter((a) => a.reversesAdjustmentId).map((a) => a.reversesAdjustmentId)
    );
    const adjustmentsById = new Map(state.adjustments.map((a) => [a.id, a]));

    const items = sortNewest(state.adjustments)
      .map((adjustment) => {
        const meta = ADJUSTMENT_TYPES[adjustment.type];
        const kind = adjustment.kind || 'correction';
        const kindTone = kind === 'reversal' ? 'badge-amber' : kind === 'manual' ? 'badge-blue' : 'badge-violet';
        const amountClass = adjustment.amount > 0 ? 'is-plus' : 'is-minus';
        const isReversed = reversedOriginalIds.has(adjustment.id);
        const canReverse = reversibleIds.has(adjustment.id);
        const original = adjustment.kind === 'reversal' ? adjustmentsById.get(adjustment.reversesAdjustmentId) : null;
        const targetText = adjustment.targetId
          ? `<span class="cell-sub" style="display:inline; margin-left:6px;">Linked record: <span style="font-family: var(--mono); font-size: .72rem;">${escapeHtml(adjustment.targetId)}</span></span>`
          : '';
        const reverseButton = canReverse
          ? `<button type="button" class="btn btn-sm btn-secondary" data-reverse-adjustment="${escapeHtml(adjustment.id)}">${icon('undo', 14)}<span>Reverse</span></button>`
          : '';
        return `
          <div class="adjustment-item">
            <span class="adjustment-icon kind-${escapeHtml(kind)}">${icon(kind === 'reversal' ? 'undo' : kind === 'manual' ? 'refreshCircle' : 'edit', 17)}</span>
            <div class="adjustment-copy">
              <p class="adjustment-title">
                <span>${escapeHtml(meta?.label || 'Adjustment')}</span>
                <span class="badge ${kindTone} no-dot">${escapeHtml(KIND_LABELS[kind] || kind)}</span>
                ${isReversed ? '<span class="badge badge-slate no-dot">Reversed</span>' : ''}
                ${original ? `<span class="badge badge-slate no-dot">Reverses ${escapeHtml(ADJUSTMENT_TYPES[original.type]?.shortLabel || 'adjustment')} ${escapeHtml(formatSigned(original.amount))}</span>` : ''}
              </p>
              <p class="adjustment-reason">${escapeHtml(adjustment.reason || 'No reason recorded.')}</p>
              <p class="adjustment-meta">
                ${escapeHtml(memberName(adjustment.memberId))} · posted by ${escapeHtml(memberName(adjustment.createdBy))} · ${escapeHtml(formatDateTime(adjustment.createdAt))}
                ${targetText}
                · <span style="font-family: var(--mono); font-size: .7rem;">${escapeHtml(adjustment.id)}</span>
              </p>
            </div>
            <div class="adjustment-side">
              <span class="adjustment-amount ${amountClass}">${escapeHtml(formatSigned(adjustment.amount))}</span>
              ${reverseButton}
            </div>
          </div>
        `;
      })
      .join('');
    adjLedgerRoot.innerHTML = items;
  }

  adjKind?.addEventListener('change', () => {
    clearAdjErrors();
    syncAdjustmentForm();
  });
  adjReverse?.addEventListener('change', () => {
    clearAdjErrors();
    syncAdjustmentForm();
  });
  adjType?.addEventListener('change', () => {
    clearAdjErrors();
    updateAdjustmentPreview();
  });
  adjMember?.addEventListener('change', () => {
    adjForm?.querySelector('[data-error-for="memberId"]')?.setAttribute('hidden', '');
    adjMember.classList.remove('is-invalid');
  });
  adjAmount?.addEventListener('input', () => {
    const el = adjForm?.querySelector('[data-error-for="amount"]');
    if (el) {
      el.hidden = true;
      el.textContent = '';
    }
    adjAmount.classList.remove('is-invalid');
  });
  adjReason?.addEventListener('input', () => {
    const el = adjForm?.querySelector('[data-error-for="reason"]');
    if (el) {
      el.hidden = true;
      el.textContent = '';
    }
    adjReason.classList.remove('is-invalid');
  });
  adjReset?.addEventListener('click', () => {
    if (adjSubmitting) return;
    resetAdjustmentForm();
  });

  adjLedgerRoot?.addEventListener('click', (event) => {
    const trigger = event.target.closest('[data-reverse-adjustment]');
    if (!trigger) return;
    startReversal(trigger.dataset.reverseAdjustment);
  });

  adjForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (adjSubmitting) return;
    clearAdjErrors();

    const kind = adjKind.value;
    const type = adjType.value;
    const memberId = adjMember.value;
    const reason = adjReason.value.trim();
    let amount;
    let targetId = '';
    let reversesAdjustmentId = '';
    const original = kind === 'reversal' ? selectedReversalOriginal() : null;

    if (kind === 'reversal') {
      reversesAdjustmentId = adjReverse.value || '';
      targetId = original?.targetId || '';
      amount = original ? -original.amount : NaN;
    } else if (kind === 'manual') {
      amount = adjAmount.value.trim() === '' ? NaN : parsePiastres(adjAmount.value, { allowNegative: true, allowZero: false });
    } else {
      targetId = adjTarget.value.trim();
      amount = adjAmount.value.trim() === '' ? NaN : parsePiastres(adjAmount.value, { allowNegative: true, allowZero: false });
    }

    const draft = { memberId, type, kind, amount, reason, targetId, reversesAdjustmentId };
    const validation = validateAdjustmentDraft(draft);
    const errors = validation.errors.slice();
    if (kind === 'reversal' && !original) {
      errors.unshift('Choose an adjustment to reverse.');
    }
    if (kind !== 'reversal' && adjAmount.value.trim() !== '' && Number.isNaN(amount)) {
      const already = errors.some((error) => /amount/i.test(error));
      if (!already) errors.push('Adjustment amount must be a valid signed EGP value with up to 2 decimals.');
    }
    if (errors.length > 0) {
      showAdjErrors(errors);
      toast('Please fix the highlighted issues before posting.', 'error');
      return;
    }

    adjSubmitting = true;
    setButtonLoading(adjSubmit, true, 'Posting…');
    try {
      const created = await createAdjustment(profile, validation.sanitized);
      const amountLabel = formatSigned(created.amount);
      resetAdjustmentForm();
      toast(`Adjustment posted: ${amountLabel} for ${memberName(created.memberId)}.`, 'success');
    } catch (error) {
      const message = error?.message || 'The adjustment could not be posted.';
      showAdjErrors([message]);
      toast(message, 'error');
    } finally {
      adjSubmitting = false;
      setButtonLoading(adjSubmit, false);
    }
  });

  // -------------------------------------------------------------------------
  // Audit log
  // -------------------------------------------------------------------------
  const auditSearchInput = document.getElementById('audit-search');
  const auditActionFilter = document.getElementById('audit-action-filter');
  const auditTableRoot = document.getElementById('audit-table');
  const auditSub = document.getElementById('audit-table-sub');

  function renderAudit() {
    if (!auditTableRoot) return;
    if (state.auditLogs === null) {
      auditTableRoot.innerHTML = loadingBlock('Loading audit log…');
      return;
    }
    setTabCount('audit', state.auditLogs.length);

    let visible = sortNewest(state.auditLogs);
    if (state.auditAction !== 'all') {
      visible = visible.filter((log) => log.action === state.auditAction);
    }
    if (state.auditSearch) {
      visible = visible.filter((log) => {
        const haystack = [log.summary, log.actorName, log.targetLabel, log.targetId, log.action, auditActionLabel(log.action), log.id]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return haystack.includes(state.auditSearch);
      });
    }

    if (auditSub) {
      auditSub.textContent = `${visible.length} of ${state.auditLogs.length} audit entr${state.auditLogs.length === 1 ? 'y' : 'ies'} shown${state.auditAction !== 'all' || state.auditSearch ? ' (filtered)' : ''} · newest first`;
    }

    if (visible.length === 0) {
      const hasAny = state.auditLogs.length > 0;
      auditTableRoot.innerHTML = emptyStateHtml({
        iconName: hasAny ? 'filter' : 'file',
        title: hasAny ? 'No audit entries match these filters' : 'No audit entries yet',
        message: hasAny
          ? 'Try clearing the search or switching the action filter back to “All actions”.'
          : 'Submissions, reviews, adjustments, member updates, and settings changes will be recorded here automatically.',
      });
      return;
    }

    const rows = visible
      .map((log) => {
        const tone = AUDIT_TONES[log.action] || 'slate';
        return `
          <tr>
            <td style="white-space: nowrap;">${escapeHtml(formatDateTime(log.createdAt))}</td>
            <td><span class="badge badge-${tone} no-dot">${escapeHtml(auditActionLabel(log.action))}</span></td>
            <td>
              <span class="cell-main">${escapeHtml(log.actorName || 'Unknown')}</span>
              <span class="cell-sub">${escapeHtml(log.actorRole === 'admin' ? 'Administrator' : 'Team member')}</span>
            </td>
            <td>
              <span class="cell-main">${escapeHtml(log.targetLabel || '—')}</span>
              <span class="cell-sub" style="font-family: var(--mono); font-size: .7rem;">${escapeHtml(log.targetId || '')}</span>
            </td>
            <td><div class="audit-cell-summary">${escapeHtml(log.summary || '')}</div></td>
            <td><span class="audit-id">${escapeHtml(log.id || '')}</span></td>
          </tr>
        `;
      })
      .join('');

    auditTableRoot.innerHTML = `
      <div class="table-wrap">
        <table class="data-table data-table-compact" aria-label="Audit log">
          <thead>
            <tr>
              <th scope="col">When</th>
              <th scope="col">Action</th>
              <th scope="col">Actor</th>
              <th scope="col">Target</th>
              <th scope="col">Summary</th>
              <th scope="col">Record ID</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  if (auditSearchInput) {
    const apply = debounce(() => {
      state.auditSearch = auditSearchInput.value.trim().toLowerCase();
      renderAudit();
    }, 120);
    auditSearchInput.addEventListener('input', apply);
  }
  auditActionFilter?.addEventListener('change', () => {
    state.auditAction = auditActionFilter.value || 'all';
    renderAudit();
  });

  // -------------------------------------------------------------------------
  // Deep link from dashboard / expenses / payments (?tab=payments&review=ID&type=payment)
  // -------------------------------------------------------------------------
  function maybeOpenDeepLink() {
    if (deepLinkChecked) return;
    const reviewId = getQueryParam('review');
    if (!reviewId) {
      deepLinkChecked = true;
      return;
    }
    const kind = getQueryParam('type') === 'payment' ? 'payment' : 'expense';
    const collection = kind === 'expense' ? state.expenses : state.payments;
    if (collection === null || state.users === null) return;
    deepLinkChecked = true;

    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('review');
      url.searchParams.delete('type');
      url.searchParams.delete('tab');
      window.history.replaceState({}, '', url);
    } catch {
      // ignore
    }

    const record = collection.find((item) => item.id === reviewId);
    if (!record) {
      toast('That submission could not be found. It may be an outdated link.', 'warning');
      return;
    }
    setActiveTab(kind === 'expense' ? 'expenses' : 'payments', { updateUrl: false });
    window.setTimeout(() => openReview(kind, record), 80);
  }

  // -------------------------------------------------------------------------
  // Orchestration
  // -------------------------------------------------------------------------
  function renderAll() {
    renderExpenses();
    renderPayments();
    renderAdjustments();
    renderAudit();
    refreshApprovalsBadge();
    maybeOpenDeepLink();
  }

  // Initial skeletons
  if (expensesTableRoot) expensesTableRoot.innerHTML = loadingBlock('Loading expense submissions…');
  if (paymentsTableRoot) paymentsTableRoot.innerHTML = loadingBlock('Loading payment submissions…');
  if (adjLedgerRoot) adjLedgerRoot.innerHTML = loadingBlock('Loading adjustments…');
  if (auditTableRoot) auditTableRoot.innerHTML = loadingBlock('Loading audit log…');
  if (adjForm) syncAdjustmentForm();
  setActiveTab(initialTab, { updateUrl: false });

  const unsubscribers = [
    subscribeUsers((rows) => {
      state.users = Array.isArray(rows) ? rows : [];
      renderAll();
    }, showDataError),
    subscribeExpenses((rows) => {
      state.expenses = Array.isArray(rows) ? rows : [];
      renderAll();
    }, showDataError),
    subscribePayments((rows) => {
      state.payments = Array.isArray(rows) ? rows : [];
      renderAll();
    }, showDataError),
    subscribeAdjustments((rows) => {
      state.adjustments = Array.isArray(rows) ? rows : [];
      renderAll();
    }, showDataError),
    subscribeAuditLogs((rows) => {
      state.auditLogs = Array.isArray(rows) ? rows : [];
      renderAll();
    }, showDataError),
  ];

  window.addEventListener(
    'pagehide',
    () => {
      unsubscribers.forEach((unsubscribe) => {
        try {
          unsubscribe?.();
        } catch {
          // ignore cleanup failures
        }
      });
      if (state.review?.receiptUrl) URL.revokeObjectURL(state.review.receiptUrl);
    },
    { once: true }
  );
});

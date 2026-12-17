/**
 * Payments page: live list of member payment records, summary tiles, filters,
 * proof viewer, and the "Record payment" form for active members and the
 * administrator.
 *
 * The payment amount is never typed by hand: it is the exact Remaining Amount
 * Due for the selected seat (calculated from approved expenses, verified
 * payments, advances, and adjustments). The field is read-only, submission is
 * disabled when nothing is outstanding, and a seat with a pending payment is
 * blocked until that payment is verified or rejected — so overpayments cannot
 * be created silently. Only verified payments count toward a member's credit.
 */

import { initProtectedPage, updateApprovalsBadge } from './auth.js';
import {
  submitPayment,
  subscribeAdjustments,
  subscribeExpenses,
  subscribePayments,
  subscribeUsers,
  validateAttachmentFile,
} from './database.js?v=share20261217';
import {
  PAYMENT_METHODS,
  calculatePaymentDue,
  formatPiastres,
  piastresToInput,
  todayIso,
  validatePaymentAmount,
  validatePaymentDraft,
} from './calculations.js?v=share20261217';
import {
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
  toast,
} from './ui.js';

const STATUS_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'pending', label: 'Pending' },
  { id: 'verified', label: 'Verified' },
  { id: 'rejected', label: 'Rejected' },
];

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

document.addEventListener('DOMContentLoaded', async () => {
  const ctx = await initProtectedPage({ page: 'payments' });
  if (!ctx) return;
  const { profile } = ctx;
  const isMember = profile.role === 'member';
  const isAdmin = profile.role === 'admin';
  const canRecordPayments = isMember || isAdmin;

  const state = {
    payments: null,
    users: null,
    expenses: null,
    adjustments: null,
    statusFilter: 'all',
    mineOnly: isMember,
    search: '',
  };
  let errorShown = false;
  let paymentById = new Map();

  const summaryRoot = document.getElementById('payments-summary');
  const chipsRoot = document.getElementById('payment-filter-chips');
  const searchInput = document.getElementById('payment-search');
  const mineWrap = document.getElementById('payment-mine-wrap');
  const mineInput = document.getElementById('payment-mine-only');
  const tableContainer = document.getElementById('payments-table-container');
  const tableSub = document.getElementById('payment-table-sub');
  const noticesRoot = document.getElementById('payments-notices');
  const openDialogButton = document.getElementById('open-payment-dialog');
  const adminReviewLink = document.getElementById('payments-admin-review');

  if (openDialogButton) openDialogButton.hidden = !canRecordPayments;
  if (adminReviewLink) adminReviewLink.hidden = isMember;
  if (mineWrap) mineWrap.hidden = false;

  if (tableContainer) {
    tableContainer.innerHTML = `
      <div class="empty-state" role="status">
        <span class="spinner spinner-lg" aria-hidden="true"></span>
        <p>Loading payments…</p>
      </div>
    `;
  }

  function showDataError(error) {
    toast(error?.message || 'Payments could not be loaded.', 'error');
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

  function sumAmounts(rows) {
    return rows.reduce((total, p) => total + (Number.isInteger(p.amount) ? p.amount : 0), 0);
  }

  function renderSummary() {
    if (!summaryRoot || !state.payments) return;
    const verified = state.payments.filter((p) => p.status === 'verified');
    const pending = state.payments.filter((p) => p.status === 'pending');
    const rejected = state.payments.filter((p) => p.status === 'rejected');
    const mineVerified = verified.filter((p) => p.memberId === profile.uid);

    const tiles = [
      {
        tone: 'tile-green',
        icon: 'checkCircle',
        label: `Verified payments · ${verified.length}`,
        value: formatPiastres(sumAmounts(verified)),
      },
      {
        tone: 'tile-amber',
        icon: 'clock',
        label: `Pending verification · ${pending.length}`,
        value: formatPiastres(sumAmounts(pending)),
      },
      {
        tone: 'tile-violet',
        icon: 'xCircle',
        label: `Rejected payments · ${rejected.length}`,
        value: formatPiastres(sumAmounts(rejected)),
      },
    ];
    if (isMember || (Number.isInteger(profile.memberNumber) && profile.memberNumber >= 1 && profile.memberNumber <= 10)) {
      tiles.push({
        tone: 'tile-blue',
        icon: 'userCheck',
        label: `My verified payments · ${mineVerified.length}`,
        value: formatPiastres(sumAmounts(mineVerified)),
      });
    }
    if (isAdmin) {
      const seatHolders = (state.users || []).filter((user) =>
        ['admin', 'member'].includes(user.role)
        && Number.isInteger(user.memberNumber)
        && user.memberNumber >= 1
        && user.memberNumber <= 10
      );
      const contributing = new Set(verified.map((p) => p.memberId)).size;
      tiles.push({
        tone: 'tile-blue',
        icon: 'users',
        label: 'Seats with verified payments',
        value: `${contributing} of ${seatHolders.length}`,
      });
    }

    summaryRoot.innerHTML = tiles
      .map(
        (tile) => `
        <div class="summary-tile ${tile.tone}">
          <span class="summary-tile-icon">${icon(tile.icon, 18)}</span>
          <div class="summary-tile-copy">
            <span>${escapeHtml(tile.label)}</span>
            <strong>${escapeHtml(tile.value)}</strong>
          </div>
        </div>
      `
      )
      .join('');
  }

  function baseScopedPayments() {
    const all = state.payments || [];
    return state.mineOnly ? all.filter((p) => p.memberId === profile.uid) : all;
  }

  function renderChips() {
    if (!chipsRoot) return;
    const scoped = baseScopedPayments();
    chipsRoot.innerHTML = STATUS_FILTERS.map((filter) => {
      const count =
        filter.id === 'all' ? scoped.length : scoped.filter((p) => p.status === filter.id).length;
      const active = state.statusFilter === filter.id;
      return `
        <button type="button" class="chip ${active ? 'is-active' : ''}" data-filter="${filter.id}" aria-pressed="${active}">
          ${escapeHtml(filter.label)}<span class="chip-count">${count}</span>
        </button>
      `;
    }).join('');
  }

  function renderTable() {
    if (!tableContainer || !state.payments || !state.users) return;
    const usersByUid = new Map(state.users.map((u) => [u.uid, u]));
    let visible = baseScopedPayments();
    if (state.statusFilter !== 'all') visible = visible.filter((p) => p.status === state.statusFilter);
    if (state.search) {
      visible = visible.filter((payment) => {
        const member = usersByUid.get(payment.memberId);
        const haystack = [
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
        return haystack.includes(state.search);
      });
    }
    visible = visible
      .slice()
      .sort((a, b) => (new Date(b.createdAt || 0).getTime() || 0) - (new Date(a.createdAt || 0).getTime() || 0));

    paymentById = new Map(visible.map((p) => [p.id, p]));

    if (tableSub) {
      const scopeLabel = state.mineOnly ? 'my payment records' : 'all team payments';
      tableSub.textContent = `${visible.length} of ${state.payments.length} payment record${state.payments.length === 1 ? '' : 's'} shown${state.search || state.statusFilter !== 'all' ? ' (filtered)' : ''} · ${scopeLabel} · newest first`;
    }

    if (visible.length === 0) {
      const hasAny = state.payments.length > 0;
      tableContainer.innerHTML = emptyStateHtml({
        iconName: hasAny ? 'filter' : 'wallet',
        title: hasAny ? 'No payments match these filters' : 'No payments recorded yet',
        message: hasAny
          ? 'Try clearing the search, switching the status filter, or turning off “Only my payments”.'
          : canRecordPayments
            ? (isAdmin
              ? 'Record a contribution for yourself or another seat holder. Choose the seat whose balance should receive the credit.'
              : 'When you pay cash or transfer money toward your share, record it here with proof so an administrator can verify it.')
            : 'No payment records are available for this account.',
      });
      return;
    }

    const rows = visible
      .map((payment) => {
        const member = usersByUid.get(payment.memberId);
        const memberName = member?.displayName || member?.email || 'Unknown member';
        const isSelf = payment.memberId === profile.uid;
        const recorder = payment.recordedBy && payment.recordedBy !== payment.memberId
          ? usersByUid.get(payment.recordedBy)
          : null;
        const recorderNote = recorder
          ? ` · recorded by ${escapeHtml(recorder.displayName || recorder.email || 'an administrator')}`
          : '';
        const actions = [];
        if (payment.proofPath) {
          actions.push(
            `<button type="button" class="btn btn-sm btn-secondary" data-view-proof="${escapeHtml(payment.id)}" title="Open payment proof">${icon('eye', 15)}<span>Proof</span></button>`
          );
        }
        if (!isMember && payment.status === 'pending') {
          actions.push(
            `<a class="btn btn-sm btn-primary" href="approvals.html?tab=payments&review=${encodeURIComponent(payment.id)}&type=payment">${icon('shield', 15)}<span>Verify</span></a>`
          );
        }
        const noteBlock = payment.reviewNote
          ? `<span class="cell-sub" style="max-width: 230px; white-space: normal;">${escapeHtml(payment.reviewNote)}</span>`
          : payment.reviewedAt && payment.status !== 'pending'
            ? `<span class="cell-sub">${escapeHtml(formatDateTime(payment.reviewedAt))}</span>`
            : '';

        return `
          <tr>
            <td>
              <div class="cell-stack">
                ${avatarHtml(memberName, payment.memberId, 'sm')}
                <div>
                  <span class="cell-main">${escapeHtml(memberName)}${isSelf ? ' <span class="tag-you">You</span>' : ''}</span>
                  <span class="cell-sub">Submitted ${escapeHtml(formatDateTime(payment.createdAt))}${recorderNote}</span>
                </div>
              </div>
            </td>
            <td>
              <span class="badge badge-slate no-dot">${escapeHtml(PAYMENT_METHODS[payment.paymentMethod] || 'Other')}</span>
            </td>
            <td>${escapeHtml(formatPurchaseDate(payment.paymentDate))}</td>
            <td class="num cell-strong">${escapeHtml(formatPiastres(payment.amount))}</td>
            <td>
              ${payment.proofPath ? `<span class="badge badge-green">Attached</span>` : `<span class="badge badge-slate">None</span>`}
            </td>
            <td>
              ${statusPill(payment.status, 'payment')}
              ${noteBlock}
            </td>
            <td class="col-actions">
              <div class="row-actions">${actions.join('') || '<span class="muted small">—</span>'}</div>
            </td>
          </tr>
        `;
      })
      .join('');

    tableContainer.innerHTML = `
      <div class="table-wrap">
        <table class="data-table" aria-label="Payment records">
          <thead>
            <tr>
              <th scope="col">Member</th>
              <th scope="col">Method</th>
              <th scope="col">Payment date</th>
              <th scope="col" class="num">Amount</th>
              <th scope="col">Proof</th>
              <th scope="col">Status</th>
              <th scope="col" class="col-actions">Actions</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  function renderList() {
    if (state.payments === null || state.users === null) return;
    renderSummary();
    renderChips();
    renderTable();
    if (!isMember) {
      updateApprovalsBadge(state.payments.filter((p) => p.status === 'pending').length);
    }
  }

  chipsRoot?.addEventListener('click', (event) => {
    const chip = event.target.closest('[data-filter]');
    if (!chip) return;
    state.statusFilter = chip.dataset.filter || 'all';
    renderChips();
    renderTable();
  });

  if (searchInput) {
    const applySearch = debounce(() => {
      state.search = searchInput.value.trim().toLowerCase();
      renderTable();
    }, 120);
    searchInput.addEventListener('input', applySearch);
  }

  if (mineInput) {
    mineInput.addEventListener('change', () => {
      state.mineOnly = mineInput.checked;
      renderChips();
      renderTable();
    });
  }

  tableContainer?.addEventListener('click', (event) => {
    const trigger = event.target.closest('[data-view-proof]');
    if (!trigger) return;
    const payment = paymentById.get(trigger.dataset.viewProof);
    if (!payment?.proofPath) return;
    const member = (state.users || []).find((u) => u.uid === payment.memberId);
    openReceiptViewer(payment.proofPath, {
      title: `Payment proof · ${member?.displayName || 'Team member'}`,
      subtitle: `${formatPiastres(payment.amount)} · ${PAYMENT_METHODS[payment.paymentMethod] || 'Payment'} · ${formatPurchaseDate(payment.paymentDate)}`,
    });
  });

  // -------------------------------------------------------------------------
  // Record payment dialog
  // -------------------------------------------------------------------------
  const dialog = document.getElementById('payment-dialog');
  const form = document.getElementById('payment-form');

  let refreshPaymentMemberOptions = () => {};
  let refreshPaymentDue = () => {};
  if (form && dialog && canRecordPayments) {
    const formError = document.getElementById('payment-form-error');
    const contextBox = document.getElementById('payment-context');
    const memberField = document.getElementById('payment-member-field');
    const memberSelect = document.getElementById('pay-member');
    if (memberField) memberField.hidden = !isAdmin;
    if (memberSelect) memberSelect.required = isAdmin;
    const amountInput = document.getElementById('pay-amount');
    const amountNote = document.getElementById('payment-amount-note');
    const methodSelect = document.getElementById('pay-method');
    const dateInput = document.getElementById('pay-date');
    const proofInput = document.getElementById('payment-proof');
    const dropZone = document.getElementById('payment-drop');
    const proofBrowse = document.getElementById('payment-proof-browse');
    const proofPreview = document.getElementById('payment-proof-preview');
    const uploadProgress = document.getElementById('payment-upload-progress');
    const uploadBar = document.getElementById('payment-upload-bar');
    const uploadText = document.getElementById('payment-upload-text');
    const submitButton = document.getElementById('payment-submit');
    if (amountInput) {
      amountInput.readOnly = true;
      amountInput.setAttribute('aria-readonly', 'true');
    }

    const ui = { proofFile: null, proofUrl: null, submitting: false };

    const FIELD_MAP = [
      { test: /team member|member/i, key: 'memberId', input: () => memberSelect },
      { test: /amount/i, key: 'amount', input: () => amountInput },
      { test: /payment method/i, key: 'paymentMethod', input: () => methodSelect },
      { test: /payment date/i, key: 'paymentDate', input: () => dateInput },
    ];

    function clearFieldError(input, key) {
      input?.classList.remove('is-invalid');
      input?.removeAttribute('aria-invalid');
      const el = form.querySelector(`[data-error-for="${key}"]`);
      if (el) {
        el.hidden = true;
        el.textContent = '';
      }
    }

    function applyFieldErrors(errors) {
      FIELD_MAP.forEach(({ key, input }) => clearFieldError(input(), key));
      errors.forEach((error) => {
        const match = FIELD_MAP.find(({ test }) => test.test(error));
        if (!match) return;
        const input = match.input();
        input?.classList.add('is-invalid');
        input?.setAttribute('aria-invalid', 'true');
        const el = form.querySelector(`[data-error-for="${match.key}"]`);
        if (el) {
          el.hidden = false;
          el.textContent = error;
        }
      });
    }

    FIELD_MAP.forEach(({ key, input }) => {
      const el = input();
      el?.addEventListener('input', () => clearFieldError(el, key));
      el?.addEventListener('change', () => clearFieldError(el, key));
    });

    function hideFormError() {
      if (!formError) return;
      formError.hidden = true;
      formError.innerHTML = '';
    }

    function showFormError(errors) {
      if (!formError) return;
      formError.hidden = false;
      formError.innerHTML = `
        <div>
          <strong>Please fix ${errors.length === 1 ? 'this issue' : `these ${errors.length} issues`} before submitting:</strong>
          <ul style="margin: 6px 0 0; padding-left: 18px; list-style: disc;">
            ${errors.slice(0, 8).map((error) => `<li>${escapeHtml(error)}</li>`).join('')}
          </ul>
        </div>
      `;
      formError.scrollIntoView({ block: 'nearest' });
    }

    function refreshMemberOptions() {
      if (!memberSelect || !isAdmin) return;
      const previous = memberSelect.value;
      const activeMembers = (state.users || [])
        .filter((user) =>
          ['admin', 'member'].includes(user.role)
          && user.active === true
          && Number.isInteger(user.memberNumber)
          && user.memberNumber >= 1
          && user.memberNumber <= 10
        )
        .slice()
        .sort((a, b) => (Number(a.memberNumber) || 0) - (Number(b.memberNumber) || 0));
      memberSelect.innerHTML = `<option value="">Choose a team member…</option>` + activeMembers
        .map((member) => `<option value="${escapeHtml(member.uid)}">${escapeHtml(member.displayName || member.email || 'Team member')} · Seat #${escapeHtml(String(member.memberNumber))}${member.role === 'admin' ? ' · Administrator' : ''}</option>`)
        .join('');
      if (activeMembers.some((member) => member.uid === previous)) memberSelect.value = previous;
      else memberSelect.value = '';
      updateContext();
    }

    refreshPaymentMemberOptions = refreshMemberOptions;

    function computeDue(targetUid) {
      if (!targetUid
        || state.expenses === null
        || state.payments === null
        || state.adjustments === null
        || state.users === null) {
        return null;
      }
      return calculatePaymentDue({
        expenses: state.expenses,
        payments: state.payments,
        adjustments: state.adjustments,
        members: state.users,
        memberId: targetUid,
      });
    }

    /**
     * Recompute the exact amount due for the selected seat and mirror it into
     * the form: the amount is populated read-only, submission is disabled when
     * nothing is outstanding, and the helper text explains why.
     */
    function updateContext() {
      const targetUid = isAdmin ? (memberSelect?.value || '') : profile.uid;
      const target = isAdmin
        ? (state.users || []).find((user) => user.uid === targetUid)
        : profile;

      if (!targetUid || !target) {
        if (amountInput) amountInput.value = '';
        if (submitButton) submitButton.disabled = true;
        if (amountNote) amountNote.textContent = 'The amount is calculated automatically once a seat is selected.';
        if (contextBox) {
          contextBox.innerHTML = `${icon('info', 15)}<span>Choose the active seat whose contribution this payment records. The selected seat receives the credit only after verification.</span>`;
        }
        return;
      }

      const due = computeDue(targetUid);
      if (!due) {
        if (amountInput) amountInput.value = '';
        if (submitButton) submitButton.disabled = true;
        if (amountNote) amountNote.textContent = 'Calculating the remaining amount due from the ledger…';
        if (contextBox) {
          contextBox.innerHTML = `${icon('info', 15)}<span>Loading the ledger to calculate the remaining amount due…</span>`;
        }
        return;
      }

      const targetName = escapeHtml(target.displayName || target.email || 'Team member');
      const seatLabel = due.row?.memberNumber ? ` · Seat #${escapeHtml(String(due.row.memberNumber))}` : '';
      if (amountInput) amountInput.value = due.canPay ? piastresToInput(due.payableAmount) : '';
      if (submitButton) submitButton.disabled = !due.canPay;

      if (due.canPay) {
        if (amountNote) {
          amountNote.textContent = `Calculated automatically by the system: ${formatPiastres(due.payableAmount)}. Manual amount entry is disabled.`;
        }
        if (contextBox) {
          contextBox.innerHTML = isAdmin
            ? `${icon('info', 15)}<span>Recording a payment for <strong>${targetName}</strong>${seatLabel}. The amount <strong>${escapeHtml(formatPiastres(due.payableAmount))}</strong> was calculated automatically from approved expenses, verified payments, advances, and adjustments. The selected seat receives credit only after verification.</span>`
            : `${icon('info', 15)}<span>Paying as <strong>${targetName}</strong>${seatLabel}. Your remaining amount due is <strong>${escapeHtml(formatPiastres(due.payableAmount))}</strong>, calculated automatically from approved expenses, verified payments, advances, and adjustments. Pending payments do not reduce your balance until an administrator verifies them.</span>`;
        }
      } else {
        if (amountNote) amountNote.textContent = due.reason;
        if (contextBox) {
          contextBox.innerHTML = `${icon('info', 15)}<span>${escapeHtml(due.reason)}</span>`;
        }
      }
    }

    refreshPaymentDue = updateContext;

    function resetProofPreview() {
      if (ui.proofUrl) {
        URL.revokeObjectURL(ui.proofUrl);
        ui.proofUrl = null;
      }
      if (proofPreview) {
        proofPreview.hidden = true;
        proofPreview.innerHTML = '';
      }
    }

    function clearProof(clearInput = true) {
      ui.proofFile = null;
      resetProofPreview();
      if (clearInput && proofInput) proofInput.value = '';
    }

    function acceptProofFile(file) {
      if (!file) return;
      try {
        validateAttachmentFile(file);
      } catch (error) {
        toast(error.message, 'error');
        return;
      }
      ui.proofFile = file;
      resetProofPreview();
      ui.proofUrl = URL.createObjectURL(file);
      proofPreview.hidden = false;
      proofPreview.innerHTML = `
        <img src="${ui.proofUrl}" alt="Selected payment proof preview" />
        <div class="file-preview-copy">
          <strong>${escapeHtml(file.name || 'payment-proof')}</strong>
          <span>${escapeHtml(formatBytes(file.size))} · ${escapeHtml((file.type || '').replace('image/', '').toUpperCase())}</span>
        </div>
        <button type="button" class="btn btn-sm btn-ghost" id="payment-proof-clear">Remove</button>
      `;
      proofPreview.querySelector('#payment-proof-clear')?.addEventListener('click', () => clearProof(true));
    }

    function resetForm() {
      form.reset();
      clearProof(true);
      hideFormError();
      if (uploadProgress) uploadProgress.hidden = true;
      if (uploadBar) uploadBar.style.width = '0%';
      FIELD_MAP.forEach(({ key, input }) => clearFieldError(input(), key));
      dateInput.value = todayIso();
      methodSelect.value = 'cash';
      if (isAdmin && memberSelect) {
        const ownSeat = (state.users || []).find((user) =>
          user.uid === profile.uid
          && user.role === 'admin'
          && user.active === true
          && Number.isInteger(user.memberNumber)
          && user.memberNumber >= 1
          && user.memberNumber <= 10
        );
        memberSelect.value = ownSeat ? profile.uid : '';
      }
      updateContext();
    }

    function openPaymentDialog() {
      if (!canRecordPayments) return;
      refreshMemberOptions();
      resetForm();
      openDialog(dialog);
      window.setTimeout(() => amountInput?.focus(), 60);
    }

    memberSelect?.addEventListener('change', () => {
      clearFieldError(memberSelect, 'memberId');
      updateContext();
    });
    openDialogButton?.addEventListener('click', openPaymentDialog);

    proofBrowse?.addEventListener('click', (event) => {
      event.stopPropagation();
      proofInput?.click();
    });
    dropZone?.addEventListener('click', (event) => {
      if (event.target.closest('button')) return;
      proofInput?.click();
    });
    proofInput?.addEventListener('change', () => {
      const file = proofInput.files?.[0];
      if (!file) {
        clearProof(false);
        return;
      }
      acceptProofFile(file);
    });
    ['dragenter', 'dragover'].forEach((type) => {
      dropZone?.addEventListener(type, (event) => {
        event.preventDefault();
        dropZone.classList.add('is-dragover');
      });
    });
    ['dragleave', 'dragend', 'drop'].forEach((type) => {
      dropZone?.addEventListener(type, (event) => {
        event.preventDefault();
        dropZone.classList.remove('is-dragover');
      });
    });
    dropZone?.addEventListener('drop', (event) => {
      const file = event.dataTransfer?.files?.[0];
      if (file) acceptProofFile(file);
    });

    function setUploadProgress(fraction, text) {
      if (!uploadProgress) return;
      uploadProgress.hidden = false;
      const pct = Math.max(0, Math.min(100, Math.round((Number(fraction) || 0) * 100)));
      if (uploadBar) uploadBar.style.width = `${pct}%`;
      if (uploadText) uploadText.textContent = text || `Uploading… ${pct}%`;
    }

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (ui.submitting) return;
      hideFormError();
      const targetUid = isAdmin ? (memberSelect?.value || '') : profile.uid;
      const due = computeDue(targetUid);
      if (!due) {
        showFormError(['The ledger is still loading. Wait a moment and try again.']);
        toast('The ledger is still loading. Wait a moment and try again.', 'error');
        return;
      }
      // The amount is always the system-calculated Remaining Amount Due.
      // Re-validate it here so a manipulated form cannot record a different value.
      const amountValidation = validatePaymentAmount({ amount: due.payableAmount, due });
      if (!amountValidation.valid) {
        applyFieldErrors(amountValidation.errors);
        showFormError(amountValidation.errors);
        updateContext();
        toast(amountValidation.errors[0] || 'This payment cannot be submitted.', 'error');
        return;
      }
      const draft = {
        memberId: targetUid,
        amount: due.payableAmount,
        paymentMethod: methodSelect.value,
        paymentDate: dateInput.value,
      };
      const validation = validatePaymentDraft(draft);
      if (!validation.valid) {
        applyFieldErrors(validation.errors);
        showFormError(validation.errors);
        toast('Please fix the highlighted issues before submitting.', 'error');
        return;
      }
      if (ui.proofFile) {
        try {
          validateAttachmentFile(ui.proofFile);
        } catch (error) {
          showFormError([error.message]);
          toast(error.message, 'error');
          return;
        }
      }

      ui.submitting = true;
      setButtonLoading(submitButton, true, ui.proofFile ? 'Uploading proof…' : 'Submitting…');
      setUploadProgress(0.06, ui.proofFile ? 'Preparing proof upload…' : 'Saving payment…');
      try {
        await submitPayment(profile, validation.sanitized, ui.proofFile, {
          onProgress: (fraction) => {
            const pct = Math.round((Number(fraction) || 0) * 100);
            setUploadProgress(fraction, ui.proofFile ? `Uploading proof… ${pct}%` : 'Saving payment…');
          },
        });
        closeDialog(dialog, 'submitted');
        toast('Payment recorded. It stays pending until an administrator verifies it.', 'success');
      } catch (error) {
        const message = error?.message || 'The payment could not be saved. Please try again.';
        showFormError([message]);
        toast(message, 'error');
      } finally {
        ui.submitting = false;
        setButtonLoading(submitButton, false);
        updateContext();
        if (uploadProgress) uploadProgress.hidden = true;
      }
    });

    dialog.addEventListener('close', resetForm);

    if (getQueryParam('action') === 'new') {
      window.setTimeout(openPaymentDialog, 0);
    }
  }

  // -------------------------------------------------------------------------
  // Live data
  // -------------------------------------------------------------------------
  const unsubscribers = [
    subscribeUsers((rows) => {
      state.users = Array.isArray(rows) ? rows : [];
      refreshPaymentMemberOptions();
      refreshPaymentDue();
      renderList();
    }, showDataError),
    subscribePayments((rows) => {
      state.payments = Array.isArray(rows) ? rows : [];
      refreshPaymentDue();
      renderList();
    }, showDataError),
    subscribeExpenses((rows) => {
      state.expenses = Array.isArray(rows) ? rows : [];
      refreshPaymentDue();
      renderList();
    }, showDataError),
    subscribeAdjustments((rows) => {
      state.adjustments = Array.isArray(rows) ? rows : [];
      refreshPaymentDue();
      renderList();
    }, showDataError),
  ];

  window.addEventListener(
    'pagehide',
    () => unsubscribers.forEach((unsubscribe) => { try { unsubscribe?.(); } catch { /* ignore */ } }),
    { once: true }
  );
});

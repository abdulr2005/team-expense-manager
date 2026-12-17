/**
 * Expenses page: live list of all expense records, summary tiles, filters,
 * receipt viewer, and the manual "New expense" form with integer-piastre
 * arithmetic validation before submission.
 */

import { initProtectedPage } from './auth.js';
import {
  submitExpense,
  subscribeExpenses,
  subscribeUsers,
  validateAttachmentFile,
} from './database.js?v=6785a5d8030bb3c48c116826f4785a0149e9b028';
import {
  EXPENSE_CATEGORIES,
  PAYMENT_SOURCES,
  computeLineTotal,
  formatPiastres,
  parsePiastres,
  parseQuantity,
  piastresToInput,
  todayIso,
  validateExpenseDraft,
} from './calculations.js';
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
  { id: 'approved', label: 'Approved' },
  { id: 'rejected', label: 'Rejected' },
];

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function emptyLineMessage() {
  return `<div class="line-items-empty" id="line-items-empty">No line items yet — choose “Add item” to begin.</div>`;
}

function lineRowHtml(item = {}) {
  const description = escapeHtml(item.description || '');
  const quantity = item.quantity !== undefined && item.quantity !== null ? escapeHtml(String(item.quantity)) : '';
  const unitPrice =
    typeof item.unitPrice === 'string' ? escapeHtml(item.unitPrice) : Number.isInteger(item.unitPrice) ? piastresToInput(item.unitPrice) : '';
  return `
    <div class="line-item-row" data-line-row>
      <div class="line-cell line-desc" data-label="Description">
        <input type="text" data-field="description" maxlength="160" placeholder="e.g. Arduino Uno R3" value="${description}" aria-label="Item description" autocomplete="off" />
      </div>
      <div class="line-cell" data-label="Qty">
        <input type="text" inputmode="decimal" data-field="quantity" placeholder="1" value="${quantity}" aria-label="Quantity" autocomplete="off" />
      </div>
      <div class="line-cell" data-label="Unit price (EGP)">
        <div class="money-field">
          <span class="currency-prefix">EGP</span>
          <input type="text" inputmode="decimal" data-field="unitPrice" placeholder="0.00" value="${unitPrice}" aria-label="Unit price in EGP" autocomplete="off" />
        </div>
      </div>
      <div class="line-cell line-total-cell" data-label="Line total">
        <div class="money-field">
          <span class="currency-prefix">EGP</span>
          <input type="text" data-field="lineTotal" readonly tabindex="-1" placeholder="0.00" aria-label="Calculated line total" />
        </div>
      </div>
      <button type="button" class="icon-btn icon-btn-danger line-remove" data-remove-line aria-label="Remove line item">${icon('trash', 16)}</button>
    </div>
  `;
}

document.addEventListener('DOMContentLoaded', async () => {
  const ctx = await initProtectedPage({ page: 'expenses' });
  if (!ctx) return;
  const { profile } = ctx;
  const isMember = profile.role === 'member';
  const canSubmitExpenses = profile.role === 'admin' || isMember;

  // -------------------------------------------------------------------------
  // List rendering
  // -------------------------------------------------------------------------
  const state = {
    expenses: null,
    users: null,
    statusFilter: 'all',
    search: '',
    mineOnly: false,
  };
  let errorShown = false;
  let expenseById = new Map();

  const summaryRoot = document.getElementById('expenses-summary');
  const chipsRoot = document.getElementById('expense-filter-chips');
  const searchInput = document.getElementById('expense-search');
  const mineWrap = document.getElementById('expense-mine-wrap');
  const mineInput = document.getElementById('expense-mine-only');
  const tableContainer = document.getElementById('expenses-table-container');
  const tableSub = document.getElementById('expense-table-sub');
  const noticesRoot = document.getElementById('expenses-notices');
  const openDialogButton = document.getElementById('open-expense-dialog');
  const scanLink = document.getElementById('expenses-scan-link');
  const adminReviewLink = document.getElementById('expenses-admin-review');

  if (openDialogButton) openDialogButton.hidden = !canSubmitExpenses;
  if (scanLink) scanLink.hidden = !canSubmitExpenses;
  if (adminReviewLink) adminReviewLink.hidden = isMember;
  if (mineWrap) mineWrap.hidden = !isMember;

  if (tableContainer) {
    tableContainer.innerHTML = `
      <div class="empty-state" role="status">
        <span class="spinner spinner-lg" aria-hidden="true"></span>
        <p>Loading expenses…</p>
      </div>
    `;
  }

  function showDataError(error) {
    toast(error?.message || 'Expenses could not be loaded.', 'error');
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

  function renderSummary() {
    if (!summaryRoot || !state.expenses) return;
    const approved = state.expenses.filter((e) => e.status === 'approved');
    const pending = state.expenses.filter((e) => e.status === 'pending');
    const rejected = state.expenses.filter((e) => e.status === 'rejected');
    const advances = approved.filter((e) => e.paymentSource === 'personal');
    const sum = (list) => list.reduce((total, e) => total + (Number.isInteger(e.totalAmount) ? e.totalAmount : 0), 0);
    const tiles = [
      {
        tone: 'tile-green',
        icon: 'checkCircle',
        label: `Approved expenses · ${approved.length}`,
        value: formatPiastres(sum(approved)),
      },
      {
        tone: 'tile-amber',
        icon: 'clock',
        label: `Pending approval · ${pending.length}`,
        value: formatPiastres(sum(pending)),
      },
      {
        tone: 'tile-blue',
        icon: 'wallet',
        label: 'Approved personal advances',
        value: formatPiastres(sum(advances)),
      },
      {
        tone: 'tile-violet',
        icon: 'xCircle',
        label: `Rejected expenses · ${rejected.length}`,
        value: formatPiastres(sum(rejected)),
      },
    ];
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

  function baseScopedExpenses() {
    const all = state.expenses || [];
    return state.mineOnly && isMember ? all.filter((e) => e.createdBy === profile.uid) : all;
  }

  function renderChips() {
    if (!chipsRoot) return;
    const scoped = baseScopedExpenses();
    chipsRoot.innerHTML = STATUS_FILTERS.map((filter) => {
      const count = filter.id === 'all' ? scoped.length : scoped.filter((e) => e.status === filter.id).length;
      const active = state.statusFilter === filter.id;
      return `
        <button type="button" class="chip ${active ? 'is-active' : ''}" data-filter="${filter.id}" aria-pressed="${active}">
          ${escapeHtml(filter.label)}<span class="chip-count">${count}</span>
        </button>
      `;
    }).join('');
  }

  function renderTable() {
    if (!tableContainer || !state.expenses || !state.users) return;
    const usersByUid = new Map(state.users.map((u) => [u.uid, u]));
    let visible = baseScopedExpenses();
    if (state.statusFilter !== 'all') visible = visible.filter((e) => e.status === state.statusFilter);
    if (state.search) {
      visible = visible.filter((expense) => {
        const creator = usersByUid.get(expense.createdBy);
        const haystack = [
          expense.supplier,
          expense.invoiceNumber,
          expense.category,
          PAYMENT_SOURCES[expense.paymentSource],
          creator?.displayName,
          creator?.email,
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

    expenseById = new Map(visible.map((e) => [e.id, e]));

    if (tableSub) {
      const scopedLabel = state.mineOnly && isMember ? 'my submissions' : 'all team expenses';
      tableSub.textContent = `${visible.length} of ${state.expenses.length} expense record${state.expenses.length === 1 ? '' : 's'} shown${state.search || state.statusFilter !== 'all' ? ' (filtered)' : ''} · ${scopedLabel} · newest first`;
    }

    if (visible.length === 0) {
      const hasAny = state.expenses.length > 0;
      tableContainer.innerHTML = emptyStateHtml({
        iconName: hasAny ? 'filter' : 'receipt',
        title: hasAny ? 'No expenses match these filters' : 'No expenses yet',
        message: hasAny
          ? 'Try clearing the search, switching the status filter, or unticking “Only my submissions”.'
          : canSubmitExpenses
            ? 'Submit a project purchase or scan an invoice. It will stay pending until an administrator reviews it.'
            : 'No expense records are available for this account.',
      });
      return;
    }

    const rows = visible
      .map((expense) => {
        const creator = usersByUid.get(expense.createdBy);
        const creatorName = creator?.displayName || creator?.email || 'Unknown member';
        const isSelf = expense.createdBy === profile.uid;
        const sourceTone = expense.paymentSource === 'personal' ? 'badge-blue' : 'badge-slate';
        const sourceLabel = PAYMENT_SOURCES[expense.paymentSource] || 'Unknown source';
        const hasOcr = Boolean(expense.ocrText || expense.ocrExtraction);
        const notes = [];
        if (expense.reviewNote) {
          notes.push(`<span class="cell-sub" style="max-width: 230px; white-space: normal;">${escapeHtml(expense.reviewNote)}</span>`);
        } else if (expense.reviewedAt && expense.status !== 'pending') {
          notes.push(`<span class="cell-sub">${escapeHtml(formatDateTime(expense.reviewedAt))}</span>`);
        }
        const actions = [];
        if (expense.receiptPath) {
          actions.push(
            `<button type="button" class="btn btn-sm btn-secondary" data-view-receipt="${escapeHtml(expense.id)}" title="Open attached receipt">${icon('eye', 15)}<span>Receipt</span></button>`
          );
        }
        if (!isMember && expense.status === 'pending') {
          actions.push(
            `<a class="btn btn-sm btn-primary" href="approvals.html?tab=expenses&review=${encodeURIComponent(expense.id)}&type=expense">${icon('shield', 15)}<span>Review</span></a>`
          );
        }
        return `
          <tr>
            <td>
              <span class="cell-main">${escapeHtml(expense.supplier || 'Unnamed supplier')}</span>
              <span class="cell-sub">
                ${expense.invoiceNumber ? `Invoice ${escapeHtml(expense.invoiceNumber)}` : 'No invoice number'}${hasOcr ? ' · OCR verified' : ''}
              </span>
            </td>
            <td>${escapeHtml(expense.category || '—')}</td>
            <td>
              <div class="cell-stack">
                ${avatarHtml(creatorName, expense.createdBy, 'sm')}
                <div>
                  <span class="cell-main">${escapeHtml(creatorName)}${isSelf ? ' <span class="tag-you">You</span>' : ''}</span>
                  <span class="cell-sub">Bought ${escapeHtml(formatPurchaseDate(expense.purchaseDate))}</span>
                </div>
              </div>
            </td>
            <td><span class="badge ${sourceTone} no-dot">${escapeHtml(sourceLabel)}</span></td>
            <td class="num cell-strong">${escapeHtml(formatPiastres(expense.totalAmount))}</td>
            <td>
              ${statusPill(expense.status, 'expense')}
              ${notes.join('')}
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
        <table class="data-table" aria-label="Expense records">
          <thead>
            <tr>
              <th scope="col">Supplier / invoice</th>
              <th scope="col">Category</th>
              <th scope="col">Purchased by</th>
              <th scope="col">Payment source</th>
              <th scope="col" class="num">Total</th>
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
    if (state.expenses === null || state.users === null) return;
    renderSummary();
    renderChips();
    renderTable();
  }

  if (chipsRoot) {
    chipsRoot.addEventListener('click', (event) => {
      const chip = event.target.closest('[data-filter]');
      if (!chip) return;
      state.statusFilter = chip.dataset.filter || 'all';
      renderChips();
      renderTable();
    });
  }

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

  if (tableContainer) {
    tableContainer.addEventListener('click', (event) => {
      const trigger = event.target.closest('[data-view-receipt]');
      if (!trigger) return;
      const expense = expenseById.get(trigger.dataset.viewReceipt);
      if (!expense?.receiptPath) return;
      const creator = (state.users || []).find((u) => u.uid === expense.createdBy);
      openReceiptViewer(expense.receiptPath, {
        title: `Receipt · ${expense.supplier || 'Expense'}`,
        subtitle: `${creator?.displayName || 'Team member'} · ${formatPiastres(expense.totalAmount)} · ${formatPurchaseDate(expense.purchaseDate)}`,
      });
    });
  }

  // -------------------------------------------------------------------------
  // New expense dialog
  // -------------------------------------------------------------------------
  const dialog = document.getElementById('expense-dialog');
  const form = document.getElementById('expense-form');

  if (form && dialog && canSubmitExpenses) {
    const formError = document.getElementById('expense-form-error');
    const supplierInput = document.getElementById('exp-supplier');
    const categorySelect = document.getElementById('exp-category');
    const invoiceInput = document.getElementById('exp-invoice');
    const dateInput = document.getElementById('exp-date');
    const sourceSelect = document.getElementById('exp-source');
    const lineItemsBody = document.getElementById('line-items-body');
    const addLineButton = document.getElementById('add-line-item');
    const lineSumDisplay = document.getElementById('line-sum-display');
    const applyLineSumButton = document.getElementById('apply-line-sum');
    const subtotalInput = document.getElementById('exp-subtotal');
    const taxInput = document.getElementById('exp-tax');
    const discountInput = document.getElementById('exp-discount');
    const totalInput = document.getElementById('exp-total');
    const mathFeedback = document.getElementById('expense-math-feedback');
    const receiptInput = document.getElementById('expense-receipt');
    const dropZone = document.getElementById('expense-drop');
    const receiptBrowse = document.getElementById('expense-receipt-browse');
    const receiptPreview = document.getElementById('expense-receipt-preview');
    const uploadProgress = document.getElementById('expense-upload-progress');
    const uploadBar = document.getElementById('expense-upload-bar');
    const uploadText = document.getElementById('expense-upload-text');
    const submitButton = document.getElementById('expense-submit');

    const ui = {
      receiptFile: null,
      receiptUrl: null,
      subtotalAuto: true,
      totalAuto: true,
      submitting: false,
    };

    function rowElements() {
      return Array.from(lineItemsBody.querySelectorAll('[data-line-row]'));
    }

    function inspectRows() {
      return rowElements().map((row) => {
        const description = row.querySelector('[data-field="description"]').value.trim();
        const quantityRaw = row.querySelector('[data-field="quantity"]').value.trim();
        const unitRaw = row.querySelector('[data-field="unitPrice"]').value.trim();
        const quantity = quantityRaw === '' ? NaN : parseQuantity(quantityRaw);
        const unitPrice = unitRaw === '' ? NaN : parsePiastres(unitRaw);
        const lineTotalValue = Number.isFinite(quantity) && Number.isFinite(unitPrice) ? computeLineTotal(quantity, unitPrice) : NaN;
        return {
          row,
          description,
          quantityRaw,
          unitRaw,
          quantity,
          unitPrice,
          lineTotalValue,
          numbersValid: Number.isFinite(quantity) && Number.isFinite(unitPrice),
        };
      });
    }

    function readLineItems() {
      return inspectRows().map((row) => ({
        description: row.description,
        quantity: Number.isFinite(row.quantity) ? row.quantity : row.quantityRaw || NaN,
        unitPrice: Number.isFinite(row.unitPrice) ? row.unitPrice : row.unitRaw || NaN,
        lineTotal: row.lineTotalValue,
      }));
    }

    function readDraft() {
      return {
        supplier: supplierInput.value.trim(),
        category: categorySelect.value,
        invoiceNumber: invoiceInput.value.trim(),
        purchaseDate: dateInput.value,
        currency: 'EGP',
        lineItems: readLineItems(),
        subtotal: subtotalInput.value.trim() === '' ? NaN : parsePiastres(subtotalInput.value),
        tax: taxInput.value.trim() === '' ? NaN : parsePiastres(taxInput.value),
        discount: discountInput.value.trim() === '' ? NaN : parsePiastres(discountInput.value),
        totalAmount: totalInput.value.trim() === '' ? NaN : parsePiastres(totalInput.value),
        paymentSource: sourceSelect.value,
      };
    }

    function setLineSumDisplay(text) {
      if (lineSumDisplay) lineSumDisplay.textContent = text;
    }

    function updateRowTotals() {
      inspectRows().forEach((info) => {
        const target = info.row.querySelector('[data-field="lineTotal"]');
        target.value = Number.isFinite(info.lineTotalValue) ? piastresToInput(info.lineTotalValue) : '';
      });
    }

    function updateTotalFromFields() {
      if (!ui.totalAuto) return;
      const subtotal = parsePiastres(subtotalInput.value);
      const tax = parsePiastres(taxInput.value);
      const discount = parsePiastres(discountInput.value);
      if (Number.isFinite(subtotal) && Number.isFinite(tax) && Number.isFinite(discount)) {
        const expected = subtotal + tax - discount;
        totalInput.value = expected >= 0 ? piastresToInput(expected) : '';
      } else {
        totalInput.value = '';
      }
    }

    function refreshMath() {
      updateRowTotals();
      const rows = inspectRows();
      const allRowsUsable = rows.length > 0 && rows.every((r) => r.numbersValid && r.description.length > 0);
      const lineSum = rows.length > 0 && rows.every((r) => r.numbersValid)
        ? rows.reduce((sum, r) => sum + r.lineTotalValue, 0)
        : null;

      setLineSumDisplay(lineSum === null ? '—' : formatPiastres(lineSum));

      if (ui.subtotalAuto) {
        subtotalInput.value = lineSum !== null && rows.length > 0 ? piastresToInput(lineSum) : '';
      }
      updateTotalFromFields();

      const checks = [];
      if (rows.length === 0) {
        checks.push({ kind: 'info', text: 'Add at least one line item to begin the arithmetic check.' });
      } else if (rows.some((r) => !r.numbersValid)) {
        checks.push({ kind: 'bad', text: 'Each line needs a quantity greater than 0 and a unit price of EGP 0.00 or more (up to 2 decimals).' });
      } else if (rows.some((r) => !r.description)) {
        checks.push({ kind: 'bad', text: 'Give every line item a short description.' });
      } else {
        checks.push({ kind: 'ok', text: `Each line total equals quantity × unit price. Line items sum to ${formatPiastres(lineSum)}.` });
      }

      // Subtotals and rows
      rows.forEach((r) => {
        r.row.classList.toggle(
          'has-error',
          (r.description !== '' || r.quantityRaw !== '' || r.unitRaw !== '') && (!r.numbersValid || !r.description)
        );
      });

      const subtotalRaw = subtotalInput.value.trim();
      const subtotal = subtotalRaw === '' ? NaN : parsePiastres(subtotalInput.value);
      const tax = taxInput.value.trim() === '' ? NaN : parsePiastres(taxInput.value);
      const discount = discountInput.value.trim() === '' ? NaN : parsePiastres(discountInput.value);
      const total = totalInput.value.trim() === '' ? NaN : parsePiastres(totalInput.value);

      if (!Number.isFinite(subtotal)) {
        if (subtotalRaw !== '') checks.push({ kind: 'bad', text: 'Subtotal must be a valid EGP amount (for example 1,250.00).' });
        else if (allRowsUsable) checks.push({ kind: 'info', text: 'Enter the subtotal printed on the invoice to compare it with the line items.' });
      } else if (allRowsUsable) {
        if (lineSum === subtotal) {
          checks.push({ kind: 'ok', text: `Subtotal matches the line items (${formatPiastres(subtotal)}).` });
        } else {
          checks.push({ kind: 'bad', text: `Line items sum to ${formatPiastres(lineSum)}, but the subtotal is ${formatPiastres(subtotal)}.` });
        }
      } else if (lineSum !== null && rows.length > 0) {
        checks.push({ kind: 'info', text: 'Finish the line item descriptions before comparing the subtotal.' });
      }

      if (!Number.isFinite(tax) || !Number.isFinite(discount)) {
        if ((taxInput.value.trim() !== '' && !Number.isFinite(tax)) || (discountInput.value.trim() !== '' && !Number.isFinite(discount))) {
          checks.push({ kind: 'bad', text: 'Tax and discount must be valid EGP amounts. Enter 0 if the invoice shows none.' });
        } else {
          checks.push({ kind: 'info', text: 'Enter tax and discount (use 0.00 when the invoice does not show them).' });
        }
      } else if (Number.isFinite(subtotal)) {
        const expected = subtotal + tax - discount;
        if (expected < 0) {
          checks.push({ kind: 'bad', text: 'Discount cannot be greater than subtotal plus tax.' });
        } else if (!Number.isFinite(total)) {
          checks.push({
            kind: 'info',
            text: `Subtotal + tax − discount equals ${formatPiastres(expected)}. Enter the printed grand total to confirm.`,
          });
        } else if (total === expected && total > 0) {
          checks.push({ kind: 'ok', text: `Subtotal + tax − discount = ${formatPiastres(expected)} — matches the grand total.` });
        } else if (total === expected) {
          checks.push({ kind: 'bad', text: 'Grand total must be greater than EGP 0.00.' });
        } else {
          checks.push({
            kind: 'bad',
            text: `Subtotal + tax − discount equals ${formatPiastres(expected)}, but the grand total is ${formatPiastres(total)}.`,
          });
        }
      }

      if (mathFeedback) {
        mathFeedback.innerHTML = `<div class="math-checks">${checks
          .map(
            (check) => `
            <div class="math-check is-${check.kind}">
              ${icon(check.kind === 'ok' ? 'checkCircle' : check.kind === 'bad' ? 'alert' : 'info', 15)}
              <span>${escapeHtml(check.text)}</span>
            </div>
          `
          )
          .join('')}</div>`;
      }
    }

    function addLine(item = {}, focus = false) {
      if (rowElements().length >= 50) {
        toast('An expense can contain at most 50 line items.', 'warning');
        return;
      }
      const empty = document.getElementById('line-items-empty');
      if (empty) empty.remove();
      lineItemsBody.insertAdjacentHTML('beforeend', lineRowHtml(item));
      if (focus) {
        const rows = rowElements();
        rows[rows.length - 1]?.querySelector('[data-field="description"]')?.focus();
      }
      refreshMath();
    }

    function resetReceiptPreview() {
      if (ui.receiptUrl) {
        URL.revokeObjectURL(ui.receiptUrl);
        ui.receiptUrl = null;
      }
      if (receiptPreview) {
        receiptPreview.hidden = true;
        receiptPreview.innerHTML = '';
      }
    }

    function clearReceipt(clearInput = true) {
      ui.receiptFile = null;
      resetReceiptPreview();
      if (clearInput && receiptInput) receiptInput.value = '';
    }

    function acceptReceiptFile(file) {
      if (!file) return;
      try {
        validateAttachmentFile(file);
      } catch (error) {
        toast(error.message, 'error');
        return;
      }
      ui.receiptFile = file;
      resetReceiptPreview();
      ui.receiptUrl = URL.createObjectURL(file);
      receiptPreview.hidden = false;
      receiptPreview.innerHTML = `
        <img src="${ui.receiptUrl}" alt="Selected receipt preview" />
        <div class="file-preview-copy">
          <strong>${escapeHtml(file.name || 'receipt')}</strong>
          <span>${escapeHtml(formatBytes(file.size))} · ${escapeHtml((file.type || '').replace('image/', '').toUpperCase())}</span>
        </div>
        <button type="button" class="btn btn-sm btn-ghost" id="expense-receipt-clear">Remove</button>
      `;
      receiptPreview.querySelector('#expense-receipt-clear')?.addEventListener('click', () => clearReceipt(true));
    }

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

    const FIELD_ERROR_MAP = [
      { test: /supplier/i, input: () => supplierInput, key: 'supplier' },
      { test: /category/i, input: () => categorySelect, key: 'category' },
      { test: /purchase date/i, input: () => dateInput, key: 'purchaseDate' },
      { test: /payment source/i, input: () => sourceSelect, key: 'paymentSource' },
    ];

    function clearFieldError(input, key) {
      input?.classList.remove('is-invalid');
      input?.removeAttribute('aria-invalid');
      const errorEl = form.querySelector(`[data-error-for="${key}"]`);
      if (errorEl) {
        errorEl.hidden = true;
        errorEl.textContent = '';
      }
    }

    function applyFieldErrors(errors) {
      FIELD_ERROR_MAP.forEach(({ input, key }) => clearFieldError(input(), key));
      errors.forEach((error) => {
        const match = FIELD_ERROR_MAP.find(({ test }) => test.test(error));
        if (!match) return;
        const input = match.input();
        input?.classList.add('is-invalid');
        input?.setAttribute('aria-invalid', 'true');
        const errorEl = form.querySelector(`[data-error-for="${match.key}"]`);
        if (errorEl) {
          errorEl.hidden = false;
          errorEl.textContent = error;
        }
      });
    }

    FIELD_ERROR_MAP.forEach(({ input, key }) => {
      const el = input();
      el?.addEventListener('input', () => clearFieldError(el, key));
      el?.addEventListener('change', () => clearFieldError(el, key));
    });

    function resetExpenseForm() {
      form.reset();
      clearReceipt(true);
      hideFormError();
      if (uploadProgress) uploadProgress.hidden = true;
      if (uploadBar) uploadBar.style.width = '0%';
      FIELD_ERROR_MAP.forEach(({ input, key }) => clearFieldError(input(), key));
      dateInput.value = todayIso();
      taxInput.value = '0.00';
      discountInput.value = '0.00';
      subtotalInput.value = '';
      totalInput.value = '';
      ui.subtotalAuto = true;
      ui.totalAuto = true;
      lineItemsBody.innerHTML = lineRowHtml();
      refreshMath();
    }

    function openExpenseDialog() {
      if (!canSubmitExpenses) return;
      resetExpenseForm();
      openDialog(dialog);
      window.setTimeout(() => supplierInput?.focus(), 60);
    }

    openDialogButton?.addEventListener('click', openExpenseDialog);

    addLineButton?.addEventListener('click', () => addLine({}, true));

    lineItemsBody.addEventListener('input', (event) => {
      const field = event.target.closest('[data-field]');
      if (!field) return;
      const row = field.closest('[data-line-row]');
      if (!row) return;
      const name = field.dataset.field;
      if (name === 'quantity' || name === 'unitPrice') {
        if (ui.subtotalAuto) {
          // Subtotal follows the line sum until the user overrides it.
        }
        refreshMath();
      }
    });

    lineItemsBody.addEventListener('click', (event) => {
      const removeButton = event.target.closest('[data-remove-line]');
      if (!removeButton) return;
      const row = removeButton.closest('[data-line-row]');
      row?.remove();
      if (rowElements().length === 0) {
        lineItemsBody.innerHTML = emptyLineMessage();
        refreshMath();
      } else {
        refreshMath();
      }
    });

    subtotalInput.addEventListener('input', () => {
      ui.subtotalAuto = false;
      refreshMath();
    });
    taxInput.addEventListener('input', refreshMath);
    discountInput.addEventListener('input', refreshMath);
    totalInput.addEventListener('input', () => {
      ui.totalAuto = false;
      refreshMath();
    });
    [taxInput, discountInput, subtotalInput].forEach((input) => {
      input.addEventListener('change', () => updateTotalFromFields());
    });

    applyLineSumButton?.addEventListener('click', () => {
      const rows = inspectRows();
      if (rows.length === 0 || rows.some((r) => !r.numbersValid)) {
        toast('Complete the quantity and unit price for every line item first.', 'warning');
        return;
      }
      const lineSum = rows.reduce((sum, r) => sum + r.lineTotalValue, 0);
      subtotalInput.value = piastresToInput(lineSum);
      ui.subtotalAuto = true;
      refreshMath();
    });

    // Receipt picker, drag & drop
    receiptBrowse?.addEventListener('click', (event) => {
      event.stopPropagation();
      receiptInput?.click();
    });
    dropZone?.addEventListener('click', (event) => {
      if (event.target.closest('button')) return;
      receiptInput?.click();
    });
    receiptInput?.addEventListener('change', () => {
      const file = receiptInput.files?.[0];
      if (!file) {
        clearReceipt(false);
        return;
      }
      acceptReceiptFile(file);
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
      if (file) acceptReceiptFile(file);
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
      const draft = readDraft();
      const validation = validateExpenseDraft(draft);
      applyFieldErrors(validation.errors);
      if (!validation.valid) {
        showFormError(validation.errors);
        toast('Please fix the highlighted issues before submitting.', 'error');
        return;
      }
      if (ui.receiptFile) {
        try {
          validateAttachmentFile(ui.receiptFile);
        } catch (error) {
          showFormError([error.message]);
          toast(error.message, 'error');
          return;
        }
      }

      ui.submitting = true;
      setButtonLoading(submitButton, true, ui.receiptFile ? 'Uploading receipt…' : 'Submitting…');
      setUploadProgress(0.06, ui.receiptFile ? 'Preparing receipt upload…' : 'Saving expense…');
      try {
        await submitExpense(profile, validation.sanitized, ui.receiptFile, {
          onProgress: (fraction) => {
            const pct = Math.round((Number(fraction) || 0) * 100);
            setUploadProgress(fraction, ui.receiptFile ? `Uploading receipt… ${pct}%` : 'Saving expense…');
          },
        });
        closeDialog(dialog, 'submitted');
        toast('Expense submitted for approval. An administrator will review it shortly.', 'success');
      } catch (error) {
        const message = error?.message || 'The expense could not be saved. Please try again.';
        showFormError([message]);
        toast(message, 'error');
      } finally {
        ui.submitting = false;
        setButtonLoading(submitButton, false);
        if (uploadProgress) uploadProgress.hidden = true;
      }
    });

    dialog.addEventListener('close', () => {
      resetExpenseForm();
    });

    if (getQueryParam('action') === 'new') {
      window.setTimeout(openExpenseDialog, 0);
    }
  }

  // -------------------------------------------------------------------------
  // Live data
  // -------------------------------------------------------------------------
  const unsubscribers = [
    subscribeUsers((rows) => {
      state.users = Array.isArray(rows) ? rows : [];
      renderList();
    }, showDataError),
    subscribeExpenses((rows) => {
      state.expenses = Array.isArray(rows) ? rows : [];
      renderList();
    }, showDataError),
  ];

  window.addEventListener(
    'pagehide',
    () => unsubscribers.forEach((unsubscribe) => { try { unsubscribe?.(); } catch { /* ignore */ } }),
    { once: true }
  );
});

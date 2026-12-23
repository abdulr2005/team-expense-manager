/**
 * Invoice Scan (active members and administrators).
 *
 * OCR runs entirely in the browser with Tesseract.js 7 (loaded on demand as an
 * ES module from jsDelivr). The extracted draft pre-fills a review form shown
 * beside the original image. Uncertain or missing fields are flagged, nothing
 * is guessed or defaulted, and the member must explicitly confirm that they
 * compared every value with the invoice before submitting. Submitted expenses
 * always start as Pending and are reviewed by an administrator.
 */

import { initProtectedPage } from './auth.js';
import { submitExpense, validateAttachmentFile } from './database.js?v=supabase20261223';
import {
  computeLineTotal,
  formatPiastres,
  parsePiastres,
  parseQuantity,
  piastresToInput,
  todayIso,
  validateExpenseDraft,
} from './calculations.js?v=share20261217';
import { parseReceiptText } from './ocr-parser.js';
import { escapeHtml, icon, setButtonLoading, toast } from './ui.js';

const TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.esm.min.js';

const LANGUAGE_LABELS = {
  eng: 'English',
  ara: 'Arabic',
  'ara+eng': 'Arabic + English',
};

const OCR_FIELDS = [
  { key: 'storeName', inputId: 'ocr-supplier', wrap: 'storeName', errorKey: 'supplier' },
  { key: 'invoiceNumber', inputId: 'ocr-invoice', wrap: 'invoiceNumber' },
  { key: 'purchaseDate', inputId: 'ocr-date', wrap: 'purchaseDate', errorKey: 'purchaseDate' },
  { key: 'subtotal', inputId: 'ocr-subtotal', wrap: 'subtotal', money: true },
  { key: 'tax', inputId: 'ocr-tax', wrap: 'tax', money: true },
  { key: 'discount', inputId: 'ocr-discount', wrap: 'discount', money: true },
  { key: 'totalAmount', inputId: 'ocr-total', wrap: 'totalAmount', money: true },
];

const FIELD_ERROR_MAP = [
  { test: /supplier/i, key: 'supplier', inputId: 'ocr-supplier' },
  { test: /category/i, key: 'category', inputId: 'ocr-category' },
  { test: /purchase date/i, key: 'purchaseDate', inputId: 'ocr-date' },
  { test: /payment source/i, key: 'paymentSource', inputId: 'ocr-source' },
];

function lineRowHtml(item = {}) {
  const description = escapeHtml(item.description || '');
  const quantity =
    item.quantity !== undefined && item.quantity !== null && Number.isFinite(Number(item.quantity))
      ? escapeHtml(String(item.quantity))
      : '';
  const unitPrice = Number.isInteger(item.unitPrice) ? piastresToInput(item.unitPrice) : '';
  const uncertain = Boolean(item.uncertain);
  return `
    <div class="line-item-row ${uncertain ? 'is-uncertain' : ''}" data-line-row>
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
  const ctx = await initProtectedPage({ page: 'invoice-scan' });
  if (!ctx) return;
  const { profile } = ctx;

  // -------------------------------------------------------------------------
  // Element references
  // -------------------------------------------------------------------------
  const noticesRoot = document.getElementById('ocr-notices');
  const dropZone = document.getElementById('ocr-drop');
  const fileInput = document.getElementById('ocr-file-input');
  const cameraInput = document.getElementById('ocr-camera-input');
  const cameraBtn = document.getElementById('ocr-camera-btn');
  const fileBtn = document.getElementById('ocr-file-btn');
  const previewEl = document.getElementById('ocr-preview');
  const previewImg = document.getElementById('ocr-preview-img');
  const removeBtn = document.getElementById('ocr-remove-btn');
  const languageSelect = document.getElementById('ocr-language');
  const scanBtn = document.getElementById('ocr-scan-btn');
  const scanBtnLabel = document.getElementById('ocr-scan-btn-label');
  const cancelBtn = document.getElementById('ocr-cancel-btn');
  const progressEl = document.getElementById('ocr-progress');
  const progressLabel = document.getElementById('ocr-progress-label');
  const progressPct = document.getElementById('ocr-progress-pct');
  const progressBar = document.getElementById('ocr-progress-bar');
  const progressMeter = document.getElementById('ocr-progress-meter');
  const progressNote = document.getElementById('ocr-progress-note');

  const reviewCard = document.getElementById('ocr-review-card');
  const placeholder = document.getElementById('ocr-placeholder');
  const formWrap = document.getElementById('ocr-form-wrap');
  const successEl = document.getElementById('ocr-success');
  const successMessage = document.getElementById('ocr-success-message');
  const anotherBtn = document.getElementById('ocr-another-btn');

  const metaBar = document.getElementById('ocr-meta-bar');
  const warningsEl = document.getElementById('ocr-warnings');
  const form = document.getElementById('ocr-form');
  const formError = document.getElementById('ocr-form-error');
  const supplierInput = document.getElementById('ocr-supplier');
  const categorySelect = document.getElementById('ocr-category');
  const invoiceInput = document.getElementById('ocr-invoice');
  const dateInput = document.getElementById('ocr-date');
  const sourceSelect = document.getElementById('ocr-source');
  const currencyInput = document.getElementById('ocr-currency');
  const lineItemsBody = document.getElementById('ocr-line-items');
  const addLineButton = document.getElementById('ocr-add-line');
  const lineSumDisplay = document.getElementById('ocr-line-sum');
  const applyLineSumButton = document.getElementById('ocr-apply-line-sum');
  const subtotalInput = document.getElementById('ocr-subtotal');
  const taxInput = document.getElementById('ocr-tax');
  const discountInput = document.getElementById('ocr-discount');
  const totalInput = document.getElementById('ocr-total');
  const mathFeedback = document.getElementById('ocr-math-feedback');
  const evidenceSummary = document.getElementById('ocr-evidence-summary');
  const rawTextPre = document.getElementById('ocr-raw-text');
  const verifyCheck = document.getElementById('ocr-verify-check');
  const submitButton = document.getElementById('ocr-submit');
  const resetButton = document.getElementById('ocr-reset-btn');

  if (!form || !lineItemsBody) return;

  const state = {
    file: null,
    previewUrl: null,
    scanning: false,
    cancelRequested: false,
    worker: null,
    extraction: null,
    usedLanguage: '',
    flaggedFields: new Set(),
    confirmedFields: new Set(),
    autoSubtotal: false,
    autoTotal: false,
    submitting: false,
  };

  // -------------------------------------------------------------------------
  // Small UI helpers
  // -------------------------------------------------------------------------
  function showNotice(tone, html) {
    if (!noticesRoot) return;
    noticesRoot.hidden = false;
    noticesRoot.innerHTML = `
      <div class="banner-strip ${tone === 'info' ? 'banner-strip-info' : 'banner-strip-warning'}" role="${tone === 'info' ? 'status' : 'alert'}">
        ${icon(tone === 'info' ? 'info' : 'alert', 17)}
        <div>${html}</div>
      </div>
    `;
  }

  function clearNotice() {
    if (!noticesRoot) return;
    noticesRoot.hidden = true;
    noticesRoot.innerHTML = '';
  }

  function setProgress(fraction, label) {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0));
    const pct = Math.round(clamped * 100);
    progressEl.hidden = false;
    progressBar.style.width = `${pct}%`;
    progressPct.textContent = `${pct}%`;
    progressMeter.setAttribute('aria-valuenow', String(pct));
    if (label) progressLabel.textContent = label;
    if (clamped >= 1) {
      progressNote.textContent = 'Done. Compare the extracted values on the right with the original image before submitting.';
    } else {
      progressNote.textContent =
        'OCR runs in this browser tab. The first scan downloads the engine and language data (a few MB), so it can take a bit longer.';
    }
  }

  function handleOcrLog(message) {
    if (!state.scanning || !message) return;
    const status = String(message.status || '').toLowerCase();
    const progress = Number.isFinite(message.progress) ? Math.max(0, Math.min(1, message.progress)) : 0;

    if (status.includes('loading tesseract core')) {
      setProgress(0.03 + progress * 0.1, 'Loading OCR engine…');
    } else if (status.includes('initializing tesseract')) {
      setProgress(0.13 + progress * 0.03, 'Initializing OCR engine…');
    } else if (status.includes('loading language traineddata')) {
      setProgress(0.16 + progress * 0.14, progress >= 1 ? 'Language data loaded.' : 'Loading language data…');
    } else if (status.includes('initializing api')) {
      setProgress(0.3 + progress * 0.05, 'Preparing text recognition…');
    } else if (status.includes('recognizing text')) {
      setProgress(0.35 + progress * 0.65, 'Reading text from invoice…');
    }
  }

  function updateScanUi() {
    if (!scanBtn) return;
    scanBtn.disabled = !state.file || state.scanning || state.submitting;
    scanBtnLabel.textContent = state.scanning
      ? 'Scanning…'
      : state.extraction || state.submitting
        ? 'Re-run extraction'
        : 'Extract invoice data';
    cancelBtn.hidden = !state.scanning;
    if (fileBtn) fileBtn.disabled = state.scanning || state.submitting;
    if (cameraBtn) cameraBtn.disabled = state.scanning || state.submitting;
    if (removeBtn) removeBtn.disabled = state.scanning || state.submitting;
    languageSelect.disabled = state.scanning || state.submitting;
    addLineButton.disabled = state.submitting;
    resetButton.disabled = state.submitting;
    if (submitButton) {
      submitButton.disabled = !verifyCheck.checked || !state.extraction || state.scanning || state.submitting;
    }
  }

  // -------------------------------------------------------------------------
  // Image selection
  // -------------------------------------------------------------------------
  function revokePreview() {
    if (state.previewUrl) {
      URL.revokeObjectURL(state.previewUrl);
      state.previewUrl = null;
    }
  }

  function clearFileOnly() {
    revokePreview();
    state.file = null;
    if (previewImg) previewImg.removeAttribute('src');
    if (previewEl) previewEl.hidden = true;
    if (fileInput) fileInput.value = '';
    if (cameraInput) cameraInput.value = '';
    progressEl.hidden = true;
  }

  function acceptFile(file) {
    if (!file || state.scanning || state.submitting) return;
    try {
      validateAttachmentFile(file);
    } catch (error) {
      showNotice('warning', `<strong>Unsupported image.</strong> ${escapeHtml(error.message)}`);
      toast(error.message, 'error');
      return;
    }
    clearNotice();
    revokePreview();
    state.file = file;
    state.previewUrl = URL.createObjectURL(file);
    previewImg.src = state.previewUrl;
    previewEl.hidden = false;
    // A new image invalidates any previous extraction.
    state.extraction = null;
    state.usedLanguage = '';
    state.flaggedFields = new Set();
    state.confirmedFields = new Set();
    verifyCheck.checked = false;
    if (formWrap) formWrap.hidden = true;
    if (successEl) successEl.hidden = true;
    if (placeholder) placeholder.hidden = false;
    progressEl.hidden = true;
    updateScanUi();
    toast('Image ready. Choose a language and run “Extract invoice data”.', 'info');
  }

  function clearExtractionState() {
    state.extraction = null;
    state.usedLanguage = '';
    state.flaggedFields = new Set();
    state.confirmedFields = new Set();
    verifyCheck.checked = false;
    if (formWrap) formWrap.hidden = true;
    if (successEl) successEl.hidden = true;
    if (placeholder) placeholder.hidden = false;
    if (warningsEl) warningsEl.innerHTML = '';
    if (metaBar) metaBar.innerHTML = '';
    progressEl.hidden = true;
    clearNotice();
    updateScanUi();
  }

  function discardExtraction() {
    clearFileOnly();
    clearExtractionState();
    toast('Scan discarded.', 'info');
  }

  // Drop zone & pickers
  dropZone?.addEventListener('click', (event) => {
    if (state.scanning || state.submitting) return;
    if (event.target.closest('button')) return;
    fileInput?.click();
  });
  dropZone?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    if (state.scanning || state.submitting) return;
    fileInput?.click();
  });
  fileBtn?.addEventListener('click', () => fileInput?.click());
  cameraBtn?.addEventListener('click', () => cameraInput?.click());
  fileInput?.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (file) acceptFile(file);
    fileInput.value = '';
  });
  cameraInput?.addEventListener('change', () => {
    const file = cameraInput.files?.[0];
    if (file) acceptFile(file);
    cameraInput.value = '';
  });

  ['dragenter', 'dragover'].forEach((type) => {
    dropZone?.addEventListener(type, (event) => {
      event.preventDefault();
      if (state.scanning || state.submitting) return;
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
    if (file) acceptFile(file);
  });

  removeBtn?.addEventListener('click', () => {
    if (state.scanning || state.submitting) return;
    clearFileOnly();
    clearExtractionState();
  });

  // -------------------------------------------------------------------------
  // OCR execution
  // -------------------------------------------------------------------------
  function cancelError() {
    const error = new Error('Scan cancelled.');
    error.cancelled = true;
    return error;
  }

  async function createWorkerWithProgress(createWorker, language) {
    return createWorker(language, 1, {
      logger: (message) => handleOcrLog(message),
    });
  }

  async function runScan() {
    if (!state.file || state.scanning) return;
    const requestedLanguage = languageSelect.value || 'eng';
    clearNotice();
    state.scanning = true;
    state.cancelRequested = false;
    state.worker = null;
    updateScanUi();
    setProgress(0.02, 'Loading OCR engine…');

    let worker = null;
    try {
      const module = await import(/* @vite-ignore */ TESSERACT_URL);
      if (state.cancelRequested) throw cancelError();
      const createWorker = module.default?.createWorker || module.createWorker;
      if (typeof createWorker !== 'function') {
        throw new Error('The OCR engine did not load correctly. Check your connection and try again.');
      }

      let usedLanguage = requestedLanguage;
      try {
        worker = await createWorkerWithProgress(createWorker, requestedLanguage);
      } catch (firstError) {
        if (state.cancelRequested) throw cancelError();
        if (requestedLanguage === 'eng') throw firstError;
        // Arabic language data may be unavailable; fall back to English and tell the user.
        showNotice(
          'info',
          `<strong>Arabic OCR data could not be loaded.</strong> This scan ran with English language data instead. ${escapeHtml(firstError?.message || '')}`
        );
        usedLanguage = 'eng';
        setProgress(0.16, 'Loading English language data instead…');
        worker = await createWorkerWithProgress(createWorker, 'eng');
      }

      if (state.cancelRequested) {
        await worker.terminate().catch(() => {});
        throw cancelError();
      }
      state.worker = worker;
      setProgress(0.35, 'Reading text from invoice…');
      const result = await worker.recognize(state.file);
      await worker.terminate().catch(() => {});
      state.worker = null;
      worker = null;
      if (state.cancelRequested) throw cancelError();

      const text = typeof result?.data?.text === 'string' ? result.data.text : '';
      const confidence = typeof result?.data?.confidence === 'number' ? result.data.confidence : null;
      const parsed = parseReceiptText(text, { confidence, language: usedLanguage });

      state.extraction = parsed;
      state.usedLanguage = usedLanguage;
      state.scanning = false;
      state.cancelRequested = false;
      setProgress(1, 'Extraction complete');
      populateForm(parsed);
      updateScanUi();

      const detectedSomething = Boolean(parsed.storeName || parsed.totalAmount !== null || parsed.lineItems.length > 0);
      toast(
        detectedSomething
          ? 'Invoice data extracted. Check every flagged field against the original image before submitting.'
          : 'Scan finished, but very little text was detected. Please enter the details from the invoice.',
        detectedSomething ? 'success' : 'warning'
      );
      if (window.innerWidth < 1024) {
        reviewCard?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    } catch (error) {
      if (worker) await worker.terminate().catch(() => {});
      state.worker = null;
      state.scanning = false;
      const wasCancelled = state.cancelRequested || error?.cancelled === true;
      state.cancelRequested = false;
      progressEl.hidden = true;
      clearNotice();
      if (wasCancelled) {
        toast('Scan cancelled. Your image is still selected.', 'info');
      } else {
        const message = error?.message || 'The scan could not be completed.';
        showNotice('warning', `<strong>OCR failed.</strong> ${escapeHtml(message)} You can try again or <a href="expenses.html?action=new" style="font-weight:700; text-decoration:underline;">enter the expense manually</a>.`);
        toast(`OCR failed: ${message}`, 'error');
      }
      updateScanUi();
    }
  }

  scanBtn?.addEventListener('click', runScan);

  cancelBtn?.addEventListener('click', async () => {
    if (!state.scanning) return;
    state.cancelRequested = true;
    toast('Cancelling scan…', 'info');
    try {
      await state.worker?.terminate();
    } catch {
      // The recognise() promise rejects when the worker is terminated; handled in runScan.
    }
  });

  // -------------------------------------------------------------------------
  // Flags, warnings and evidence
  // -------------------------------------------------------------------------
  function renderFlags() {
    OCR_FIELDS.forEach(({ key, wrap }) => {
      const wrapper = form.querySelector(`[data-field-wrap="${wrap}"]`);
      const flag = form.querySelector(`[data-flag-for="${wrap}"]`);
      const flagged = state.flaggedFields.has(key);
      const confirmed = state.confirmedFields.has(key);
      if (wrapper) wrapper.classList.toggle('is-uncertain', flagged && !confirmed);
      if (flag) {
        if (!flagged) {
          flag.hidden = true;
          flag.textContent = '';
        } else {
          flag.hidden = false;
          flag.textContent = confirmed ? 'Confirmed' : 'Check';
          flag.classList.toggle('field-flag-confirmed', confirmed);
        }
      }
    });
    updateMeta();
  }

  function confirmField(key) {
    if (OCR_FIELDS.some((field) => field.key === key)) {
      if (state.flaggedFields.has(key) && !state.confirmedFields.has(key)) {
        state.confirmedFields.add(key);
        renderFlags();
      }
    }
  }

  function countUnconfirmed() {
    let count = 0;
    state.flaggedFields.forEach((key) => {
      if (key === 'lineItems') {
        count += lineItemsBody.querySelectorAll('.line-item-row.is-uncertain').length;
      } else if (OCR_FIELDS.some((field) => field.key === key)) {
        if (!state.confirmedFields.has(key)) count += 1;
      }
    });
    return count;
  }

  function updateMeta() {
    if (!metaBar || !state.extraction) return;
    const parsed = state.extraction;
    const confidence = parsed.confidence;
    const confidenceText = confidence === null ? 'OCR confidence unknown' : `OCR confidence ${confidence}%`;
    const confTone = confidence === null ? 'slate' : confidence >= 80 ? 'green' : confidence >= 60 ? 'amber' : 'red';
    const languageLabel = LANGUAGE_LABELS[state.usedLanguage] || state.usedLanguage || 'eng';
    const flaggedTotal = Array.from(state.flaggedFields).filter(
      (key) => key === 'lineItems' || OCR_FIELDS.some((field) => field.key === key)
    ).length;
    const pending = countUnconfirmed();
    let flagBadge;
    if (flaggedTotal === 0) {
      flagBadge = '<span class="badge badge-green">No uncertain fields detected</span>';
    } else if (pending === 0) {
      flagBadge = '<span class="badge badge-green">All flagged fields checked</span>';
    } else {
      flagBadge = `<span class="badge badge-amber">${pending} flagged field${pending === 1 ? '' : 's'} to check</span>`;
    }
    metaBar.innerHTML = `
      <span class="badge badge-${confTone}">${escapeHtml(confidenceText)}</span>
      <span class="badge badge-slate no-dot">${escapeHtml(languageLabel)}</span>
      ${flagBadge}
      <span>OCR output is only a draft — you are responsible for the values you submit.</span>
    `;
  }

  function renderWarnings(parsed) {
    const warnings = Array.isArray(parsed.warnings) ? parsed.warnings.slice() : [];
    if (!parsed.rawText || !parsed.rawText.trim()) {
      warnings.unshift({
        field: 'ocr',
        severity: 'warning',
        message:
          'No text was recognized in this image. Try a sharper, brighter photo, or type the values directly from the invoice.',
      });
    }
    if (warnings.length === 0) {
      warningsEl.innerHTML = `
        <div class="ocr-warning is-info">
          ${icon('checkCircle', 15)}
          <span>OCR raised no arithmetic conflicts. Still compare every field with the original image before submitting.</span>
        </div>
      `;
      return;
    }
    warningsEl.innerHTML = warnings
      .map(
        (warning) => `
        <div class="ocr-warning ${warning.severity === 'info' ? 'is-info' : ''}">
          ${icon(warning.severity === 'info' ? 'info' : 'alert', 15)}
          <span>${escapeHtml(warning.message)}</span>
        </div>
      `
      )
      .join('');
  }

  function renderEvidence(parsed) {
    const languageLabel = LANGUAGE_LABELS[state.usedLanguage] || state.usedLanguage || 'eng';
    const missing = [];
    if (!parsed.storeName) missing.push('store name');
    if (!parsed.date) missing.push('purchase date');
    if (!parsed.invoiceNumber) missing.push('invoice number');
    if (parsed.lineItems.length === 0) missing.push('line items');
    if (parsed.subtotal === null) missing.push('subtotal');
    if (parsed.tax === null) missing.push('tax / VAT');
    if (parsed.discount === null) missing.push('discount');
    if (parsed.totalAmount === null) missing.push('grand total');

    const confidenceText = parsed.confidence === null ? 'unknown' : `${parsed.confidence}%`;
    const summaryBits = [
      `<strong>Extraction summary</strong> · ${escapeHtml(languageLabel)} · OCR confidence ${escapeHtml(confidenceText)} · ${parsed.lineItems.length} line item${parsed.lineItems.length === 1 ? '' : 's'} detected.`,
    ];
    if (missing.length > 0) {
      summaryBits.push(`Left blank because OCR did not detect them (enter from the invoice): ${escapeHtml(missing.join(', '))}.`);
    } else {
      summaryBits.push('All summary fields were detected — still verify every value.');
    }
    summaryBits.push('Submitting does not approve the expense. An administrator reviews it first.');
    evidenceSummary.innerHTML = summaryBits.map((line) => `<span style="display:block; margin-top:4px;">${line}</span>`).join('');
    rawTextPre.textContent = parsed.rawText && parsed.rawText.trim() ? parsed.rawText : '(no text was recognized)';
  }

  // -------------------------------------------------------------------------
  // Line items and arithmetic
  // -------------------------------------------------------------------------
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
      const lineTotalValue =
        Number.isFinite(quantity) && Number.isFinite(unitPrice) ? computeLineTotal(quantity, unitPrice) : NaN;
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

  function renderLineItems(items) {
    const list = Array.isArray(items) && items.length > 0 ? items : [{}];
    lineItemsBody.innerHTML = list.map((item) => lineRowHtml(item)).join('');
  }

  function readMoney(input) {
    return input.value.trim() === '' ? NaN : parsePiastres(input.value);
  }

  function readDraft() {
    return {
      supplier: supplierInput.value.trim(),
      category: categorySelect.value,
      invoiceNumber: invoiceInput.value.trim(),
      purchaseDate: dateInput.value,
      currency: 'EGP',
      lineItems: readLineItems(),
      subtotal: readMoney(subtotalInput),
      tax: readMoney(taxInput),
      discount: readMoney(discountInput),
      totalAmount: readMoney(totalInput),
      paymentSource: sourceSelect.value,
    };
  }

  function updateTotalFromFields() {
    if (!state.autoTotal) return;
    const subtotal = readMoney(subtotalInput);
    const tax = readMoney(taxInput);
    const discount = readMoney(discountInput);
    if (Number.isFinite(subtotal) && Number.isFinite(tax) && Number.isFinite(discount)) {
      const expected = subtotal + tax - discount;
      totalInput.value = expected >= 0 ? piastresToInput(expected) : '';
    } else {
      totalInput.value = '';
    }
  }

  function refreshMath() {
    inspectRows().forEach((info) => {
      const target = info.row.querySelector('[data-field="lineTotal"]');
      target.value = Number.isFinite(info.lineTotalValue) ? piastresToInput(info.lineTotalValue) : '';
    });

    const rows = inspectRows();
    const allRowsUsable = rows.length > 0 && rows.every((r) => r.numbersValid && r.description.length > 0);
    const lineSum =
      rows.length > 0 && rows.every((r) => r.numbersValid) ? rows.reduce((sum, r) => sum + r.lineTotalValue, 0) : null;

    lineSumDisplay.textContent = lineSum === null ? '—' : formatPiastres(lineSum);

    if (state.autoSubtotal) {
      subtotalInput.value = allRowsUsable && lineSum !== null ? piastresToInput(lineSum) : '';
    }
    updateTotalFromFields();

    const checks = [];
    if (rows.length === 0) {
      checks.push({ kind: 'info', text: 'Add at least one line item to begin the arithmetic check.' });
    } else if (rows.some((r) => !r.numbersValid)) {
      checks.push({
        kind: 'bad',
        text: 'Each line needs a quantity greater than 0 and a unit price of EGP 0.00 or more (up to 2 decimals).',
      });
    } else if (rows.some((r) => !r.description)) {
      checks.push({ kind: 'bad', text: 'Give every line item a short description.' });
    } else {
      checks.push({
        kind: 'ok',
        text: `Each line total equals quantity × unit price. Line items sum to ${formatPiastres(lineSum)}.`,
      });
    }

    rows.forEach((r) => {
      const touched = r.description !== '' || r.quantityRaw !== '' || r.unitRaw !== '';
      r.row.classList.toggle('has-error', touched && (!r.numbersValid || !r.description));
    });

    const subtotalRaw = subtotalInput.value.trim();
    const subtotal = readMoney(subtotalInput);
    const tax = readMoney(taxInput);
    const discount = readMoney(discountInput);
    const total = readMoney(totalInput);

    if (!Number.isFinite(subtotal)) {
      if (subtotalRaw !== '') checks.push({ kind: 'bad', text: 'Subtotal must be a valid EGP amount (for example 1,250.00).' });
      else if (allRowsUsable) checks.push({ kind: 'info', text: 'Enter the subtotal printed on the invoice to compare it with the line items.' });
    } else if (allRowsUsable) {
      if (lineSum === subtotal) {
        checks.push({ kind: 'ok', text: `Subtotal matches the line items (${formatPiastres(subtotal)}).` });
      } else {
        checks.push({
          kind: 'bad',
          text: `Line items sum to ${formatPiastres(lineSum)}, but the subtotal is ${formatPiastres(subtotal)}.`,
        });
      }
    } else if (lineSum !== null && rows.length > 0) {
      checks.push({ kind: 'info', text: 'Finish the line item descriptions before comparing the subtotal.' });
    }

    if (!Number.isFinite(tax) || !Number.isFinite(discount)) {
      if (
        (taxInput.value.trim() !== '' && !Number.isFinite(tax)) ||
        (discountInput.value.trim() !== '' && !Number.isFinite(discount))
      ) {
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

  // -------------------------------------------------------------------------
  // Populate the review form from the OCR draft
  // -------------------------------------------------------------------------
  function populateForm(parsed) {
    clearFormErrors();
    supplierInput.value = parsed.storeName || '';
    categorySelect.value = '';
    invoiceInput.value = parsed.invoiceNumber || '';
    dateInput.value = parsed.date || '';
    dateInput.max = todayIso();
    sourceSelect.value = 'personal';
    currencyInput.value = 'EGP';

    subtotalInput.value = Number.isInteger(parsed.subtotal) ? piastresToInput(parsed.subtotal) : '';
    taxInput.value = Number.isInteger(parsed.tax) ? piastresToInput(parsed.tax) : '';
    discountInput.value = Number.isInteger(parsed.discount) ? piastresToInput(parsed.discount) : '';
    totalInput.value = Number.isInteger(parsed.totalAmount) ? piastresToInput(parsed.totalAmount) : '';
    state.autoSubtotal = parsed.subtotal === null;
    state.autoTotal = parsed.totalAmount === null;

    renderLineItems(
      parsed.lineItems.map((item) => ({
        description: item.description || '',
        quantity: Number.isFinite(item.quantity) ? item.quantity : null,
        unitPrice: Number.isInteger(item.unitPrice) ? item.unitPrice : null,
        uncertain: Boolean(item.uncertain),
      }))
    );

    state.flaggedFields = new Set(
      (Array.isArray(parsed.uncertainFields) ? parsed.uncertainFields : []).filter((key) => key !== 'currency')
    );
    state.confirmedFields = new Set();
    verifyCheck.checked = false;

    renderWarnings(parsed);
    renderEvidence(parsed);

    placeholder.hidden = true;
    successEl.hidden = true;
    formWrap.hidden = false;

    refreshMath();
    renderFlags();
    updateMeta();
    updateScanUi();
  }

  // -------------------------------------------------------------------------
  // Form events
  // -------------------------------------------------------------------------
  function clearFieldError(inputId, key) {
    const input = document.getElementById(inputId);
    input?.classList.remove('is-invalid');
    input?.removeAttribute('aria-invalid');
    const errorEl = form.querySelector(`[data-error-for="${key}"]`);
    if (errorEl) {
      errorEl.hidden = true;
      errorEl.textContent = '';
    }
  }

  function clearFormErrors() {
    if (formError) {
      formError.hidden = true;
      formError.innerHTML = '';
    }
    FIELD_ERROR_MAP.forEach(({ inputId, key }) => clearFieldError(inputId, key));
  }

  function applyFieldErrors(errors) {
    FIELD_ERROR_MAP.forEach(({ inputId, key }) => clearFieldError(inputId, key));
    errors.forEach((error) => {
      const match = FIELD_ERROR_MAP.find(({ test }) => test.test(error));
      if (!match) return;
      const input = document.getElementById(match.inputId);
      input?.classList.add('is-invalid');
      input?.setAttribute('aria-invalid', 'true');
      const errorEl = form.querySelector(`[data-error-for="${match.key}"]`);
      if (errorEl) {
        errorEl.hidden = false;
        errorEl.textContent = error;
      }
    });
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

  FIELD_ERROR_MAP.forEach(({ inputId, key }) => {
    const input = document.getElementById(inputId);
    const handler = () => clearFieldError(inputId, key);
    input?.addEventListener('input', handler);
    input?.addEventListener('change', handler);
  });

  // Scalar OCR fields: editing marks a flagged field as confirmed.
  supplierInput.addEventListener('input', () => confirmField('storeName'));
  invoiceInput.addEventListener('input', () => confirmField('invoiceNumber'));
  dateInput.addEventListener('input', () => confirmField('purchaseDate'));
  dateInput.addEventListener('change', () => confirmField('purchaseDate'));

  subtotalInput.addEventListener('input', () => {
    state.autoSubtotal = false;
    confirmField('subtotal');
    refreshMath();
  });
  taxInput.addEventListener('input', () => {
    confirmField('tax');
    refreshMath();
  });
  discountInput.addEventListener('input', () => {
    confirmField('discount');
    refreshMath();
  });
  totalInput.addEventListener('input', () => {
    state.autoTotal = false;
    confirmField('totalAmount');
    refreshMath();
  });
  [subtotalInput, taxInput, discountInput].forEach((input) => {
    input.addEventListener('change', () => updateTotalFromFields());
  });

  addLineButton.addEventListener('click', () => {
    if (state.submitting) return;
    lineItemsBody.insertAdjacentHTML('beforeend', lineRowHtml({}));
    const rows = rowElements();
    rows[rows.length - 1]?.querySelector('[data-field="description"]')?.focus();
    refreshMath();
  });

  lineItemsBody.addEventListener('input', (event) => {
    const field = event.target.closest('[data-field]');
    if (!field) return;
    const row = field.closest('[data-line-row]');
    if (!row) return;
    if (row.classList.contains('is-uncertain')) {
      row.classList.remove('is-uncertain');
      row.dataset.ocrConfirmed = 'true';
    }
    refreshMath();
    updateMeta();
  });

  lineItemsBody.addEventListener('click', (event) => {
    const removeButton = event.target.closest('[data-remove-line]');
    if (!removeButton || state.submitting) return;
    const row = removeButton.closest('[data-line-row]');
    row?.remove();
    if (rowElements().length === 0) renderLineItems([{}]);
    refreshMath();
    updateMeta();
    updateScanUi();
  });

  applyLineSumButton.addEventListener('click', () => {
    const rows = inspectRows();
    if (rows.length === 0 || rows.some((r) => !r.numbersValid)) {
      toast('Complete the quantity and unit price for every line item first.', 'warning');
      return;
    }
    const lineSum = rows.reduce((sum, r) => sum + r.lineTotalValue, 0);
    subtotalInput.value = piastresToInput(lineSum);
    state.autoSubtotal = true;
    confirmField('subtotal');
    refreshMath();
  });

  verifyCheck.addEventListener('change', updateScanUi);

  resetButton.addEventListener('click', () => {
    if (state.submitting) return;
    discardExtraction();
  });

  // -------------------------------------------------------------------------
  // Submit
  // -------------------------------------------------------------------------
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (state.submitting) return;
    clearFormErrors();

    if (!state.extraction) {
      showFormError(['Run the OCR scan again before submitting.']);
      return;
    }
    if (!state.file) {
      showFormError(['The invoice image is missing. Select the image again and re-run the scan.']);
      return;
    }
    if (!verifyCheck.checked) {
      showFormError(['Tick the verification box to confirm you compared the extracted fields with the original invoice.']);
      const box = document.getElementById('ocr-verify-check');
      box?.focus();
      return;
    }

    const draft = readDraft();
    const validation = validateExpenseDraft(draft);
    applyFieldErrors(validation.errors);
    if (!validation.valid) {
      showFormError(validation.errors);
      toast('Please fix the highlighted issues before submitting.', 'error');
      return;
    }

    const ocr = {
      ...state.extraction,
      rawText: state.extraction.rawText || '',
      language: state.usedLanguage || state.extraction.language || 'eng',
    };

    state.submitting = true;
    updateScanUi();
    setButtonLoading(submitButton, true, 'Uploading receipt…');
    setProgress(0.05, 'Uploading receipt image…');
    try {
      await submitExpense(
        profile,
        { ...validation.sanitized, ocr, ocrVerified: true },
        state.file,
        {
          onProgress: (fraction) => {
            const clamped = Math.max(0, Math.min(1, Number(fraction) || 0));
            setProgress(0.05 + clamped * 0.95, clamped >= 1 ? 'Saving expense record…' : 'Uploading receipt image…');
          },
        }
      );
      const supplier = validation.sanitized.supplier;
      const total = validation.sanitized.totalAmount;
      showSuccess(supplier, total);
      toast('Verified expense submitted for approval.', 'success');
    } catch (error) {
      const message = error?.message || 'The expense could not be submitted. Please try again.';
      showFormError([message]);
      toast(message, 'error');
      progressEl.hidden = true;
    } finally {
      state.submitting = false;
      setButtonLoading(submitButton, false);
      updateScanUi();
    }
  });

  function showSuccess(supplier, total) {
    clearFileOnly();
    state.extraction = null;
    state.usedLanguage = '';
    state.flaggedFields = new Set();
    state.confirmedFields = new Set();
    verifyCheck.checked = false;
    formWrap.hidden = true;
    placeholder.hidden = true;
    successEl.hidden = false;
    successMessage.textContent = `“${supplier}” for ${formatPiastres(total)} was submitted with its receipt image and OCR evidence. It stays Pending — and is excluded from balances — until an administrator approves it.`;
    updateScanUi();
    reviewCard?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  anotherBtn?.addEventListener('click', () => {
    clearFileOnly();
    clearExtractionState();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  // Clean up resources if the page is left mid-scan.
  window.addEventListener(
    'pagehide',
    () => {
      revokePreview();
      if (state.worker) {
        state.cancelRequested = true;
        state.worker.terminate().catch(() => {});
        state.worker = null;
      }
    },
    { once: true }
  );

  // Initial state
  dateInput.max = todayIso();
  updateScanUi();
});

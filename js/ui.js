/**
 * Shared browser UI helpers: icons, formatting, toasts, dialogs and previews.
 * Every dynamic string inserted through innerHTML is escaped first.
 */

import { getReceiptUrl } from './database.js?v=supabase20261223';

const ICONS = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  receipt: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3Z"/><path d="M9 8h6M9 12h6M9 16h3"/>',
  wallet: '<rect x="3" y="6" width="18" height="14" rx="2"/><path d="M3 10h18"/><circle cx="16.5" cy="15" r="1"/>',
  scan: '<path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"/><path d="M7 12h10"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 5a3.5 3.5 0 0 1 0 6.8"/><path d="M18 14.5a5.5 5.5 0 0 1 3.5 5.1"/>',
  shield: '<path d="M12 3 4.5 6v5.2c0 4.6 3.2 8.2 7.5 9.8 4.3-1.6 7.5-5.2 7.5-9.8V6L12 3Z"/><path d="m9 12 2 2 4-4"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0"/>',
  logout: '<path d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4"/><path d="m15 16 4-4-4-4"/><path d="M19 12H9"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  upload: '<path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M5 20h14"/>',
  camera: '<path d="M4 8h3l1.5-2h7L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z"/><circle cx="12" cy="13.5" r="3.5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  download: '<path d="M12 4v12"/><path d="m7 11 5 5 5-5"/><path d="M5 20h14"/>',
  file: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9l-6-6Z"/><path d="M14 3v6h6"/><path d="M8 13h8M8 17h5"/>',
  alert: '<path d="M12 4 2.8 19a1.2 1.2 0 0 0 1 1.8h16.4a1.2 1.2 0 0 0 1-1.8L12 4Z"/><path d="M12 9v4.5"/><circle cx="12" cy="17" r=".7" fill="currentColor"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><circle cx="12" cy="8" r=".7" fill="currentColor"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m8 12.5 2.8 2.8L16.5 9.5"/>',
  xCircle: '<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6M15 9l-6 6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.6-4.5L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.6 4.5L20 16"/><path d="M20 20v-4h-4"/>',
  eye: '<path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.8"/>',
  lock: '<rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  arrowRight: '<path d="M4 12h16"/><path d="m14 6 6 6-6 6"/>',
  arrowLeft: '<path d="M20 12H4"/><path d="m10 6-6 6 6 6"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="16" rx="2"/><path d="M8 3v4M16 3v4M3.5 10h17"/>',
  filter: '<path d="M4 5h16l-6 7.2V19l-4 1.5v-8.3L4 5Z"/>',
  trash: '<path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="m6 7 .8 12a2 2 0 0 0 2 1.8h6.4a2 2 0 0 0 2-1.8L18 7"/><path d="M10 11v5M14 11v5"/>',
  edit: '<path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3Z"/><path d="m13.5 7.5 3 3"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 8-8 2 2-2 2 1.5 1.5-2 2L17 10l-2.5 2.5"/>',
  external: '<path d="M14 4h6v6"/><path d="M20 4 10 14"/><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m21 15-5-5L5 20"/>',
  banknote: '<rect x="2.5" y="6" width="19" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 9.5v5M18 9.5v5"/>',
  trendUp: '<path d="m3 17 6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
  refreshCircle: '<path d="M3 12a9 9 0 0 1 15.5-6.2L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16"/><path d="M3 21v-5h5"/>',
  undo: '<path d="M9 7 4 12l5 5"/><path d="M4 12h10a6 6 0 0 1 6 6v1"/>',
  userCheck: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 11.2-4.5"/><path d="m15 17.5 2 2 4-4"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>',
};

export function icon(name, size = 18, extraClass = '') {
  const body = ICONS[name] || ICONS.info;
  return `<svg class="icon ${extraClass}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function initials(name) {
  const clean = String(name ?? '').trim();
  if (!clean) return '?';
  const parts = clean.split(/\s+/).filter(Boolean);
  const firstTwo = parts.length >= 2 ? [parts[0], parts[1]] : [parts[0]];
  const chars = firstTwo.map((part) => Array.from(part)[0] || '').join('');
  return (chars || '?').toUpperCase();
}

export function avatarTone(seed) {
  const text = String(seed ?? '');
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  return (hash % 6) + 1;
}

export function avatarHtml(name, seed = name, size = 'md') {
  return `<span class="avatar avatar-${size} avatar-tone-${avatarTone(seed)}" aria-hidden="true">${escapeHtml(initials(name))}</span>`;
}

// ---------------------------------------------------------------------------
// Dates and formatting
// ---------------------------------------------------------------------------

export function toDate(value) {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value?.toDate === 'function') {
    try {
      const date = value.toDate();
      return date instanceof Date && !Number.isNaN(date.getTime()) ? date : null;
    } catch {
      return null;
    }
  }
  if (typeof value?.seconds === 'number') {
    const date = new Date(value.seconds * 1000);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

const DATE_FMT = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
const DATETIME_FMT = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const LONG_DATE_FMT = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});
const TIME_FMT = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

export function formatDate(value, fallback = '—') {
  const date = toDate(value);
  return date ? DATE_FMT.format(date) : fallback;
}

export function formatDateTime(value, fallback = '—') {
  const date = toDate(value);
  return date ? DATETIME_FMT.format(date) : fallback;
}

export function formatTime(value, fallback = '') {
  const date = toDate(value);
  return date ? TIME_FMT.format(date) : fallback;
}

export function formatLongDate(date = new Date()) {
  return LONG_DATE_FMT.format(date);
}

export function formatRelative(value, fallback = '—') {
  const date = toDate(value);
  if (!date) return fallback;
  const diff = Date.now() - date.getTime();
  if (diff < 45 * 1000) return 'just now';
  if (diff < 60 * 60 * 1000) return `${Math.max(1, Math.round(diff / 60000))}m ago`;
  if (diff < 24 * 60 * 60 * 1000) return `${Math.round(diff / 3600000)}h ago`;
  if (diff < 7 * 24 * 60 * 60 * 1000) return `${Math.round(diff / 86400000)}d ago`;
  return formatDate(date);
}

/** Format a YYYY-MM-DD date-only string without timezone drift. */
export function formatPurchaseDate(value, fallback = '—') {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(year, month - 1, day);
    return DATE_FMT.format(date);
  }
  return formatDate(value, fallback);
}

export function getQueryParam(name) {
  return new URLSearchParams(window.location.search).get(name);
}

// ---------------------------------------------------------------------------
// Badges
// ---------------------------------------------------------------------------

const BADGE_MAP = {
  expense: {
    pending: ['amber', 'Pending'],
    approved: ['green', 'Approved'],
    rejected: ['red', 'Rejected'],
  },
  payment: {
    pending: ['amber', 'Pending'],
    verified: ['green', 'Verified'],
    rejected: ['red', 'Rejected'],
  },
  balance: {
    owes: ['amber', 'Owes'],
    reimbursement: ['blue', 'Reimbursement due'],
    settled: ['green', 'Settled'],
  },
  adjustment: {
    manual: ['blue', 'Manual'],
    correction: ['violet', 'Correction'],
    reversal: ['amber', 'Reversal'],
  },
  member: {
    active: ['green', 'Active'],
    inactive: ['slate', 'Inactive'],
  },
  audit: {
    'expense.submitted': ['slate', 'Expense submitted'],
    'expense.approved': ['green', 'Expense approved'],
    'expense.rejected': ['red', 'Expense rejected'],
    'payment.submitted': ['slate', 'Payment submitted'],
    'payment.verified': ['green', 'Payment verified'],
    'payment.rejected': ['red', 'Payment rejected'],
    'adjustment.created': ['violet', 'Adjustment posted'],
    'member.updated': ['blue', 'Member updated'],
    'settings.updated': ['blue', 'Settings updated'],
  },
  receipt: {
    yes: ['green', 'Attached'],
    no: ['slate', 'None'],
  },
};

export function statusPill(status, type = 'expense') {
  const entry = BADGE_MAP[type]?.[status] || ['slate', String(status ?? 'Unknown')];
  return `<span class="badge badge-${entry[0]}">${escapeHtml(entry[1])}</span>`;
}

export function auditActionLabel(action) {
  return BADGE_MAP.audit[action]?.[1] || action || 'Action';
}

// ---------------------------------------------------------------------------
// Buttons, toasts, dialogs
// ---------------------------------------------------------------------------

export function setButtonLoading(button, loading, loadingText = 'Working…') {
  if (!button) return;
  if (loading) {
    if (!button.dataset.originalHtml) button.dataset.originalHtml = button.innerHTML;
    button.disabled = true;
    button.classList.add('is-loading');
    button.innerHTML = `<span class="btn-spinner" aria-hidden="true"></span><span>${escapeHtml(loadingText)}</span>`;
  } else {
    button.disabled = false;
    button.classList.remove('is-loading');
    if (button.dataset.originalHtml) {
      button.innerHTML = button.dataset.originalHtml;
      delete button.dataset.originalHtml;
    }
  }
}

function ensureToastRegion() {
  let region = document.getElementById('toast-region');
  if (!region) {
    region = document.createElement('div');
    region.id = 'toast-region';
    region.className = 'toast-region';
    region.setAttribute('aria-live', 'polite');
    region.setAttribute('aria-atomic', 'false');
    document.body.appendChild(region);
  }
  return region;
}

const TOAST_META = {
  success: { icon: 'checkCircle', title: 'Success' },
  error: { icon: 'alert', title: 'Something went wrong' },
  warning: { icon: 'alert', title: 'Please check' },
  info: { icon: 'info', title: 'Note' },
};

export function toast(message, type = 'info', options = {}) {
  const region = ensureToastRegion();
  const meta = TOAST_META[type] || TOAST_META.info;
  const title = options.title || meta.title;
  const element = document.createElement('div');
  element.className = `toast toast-${type}`;
  element.setAttribute('role', type === 'error' ? 'alert' : 'status');
  element.innerHTML = `
    <span class="toast-icon">${icon(meta.icon, 19)}</span>
    <div class="toast-body">
      <p class="toast-title">${escapeHtml(title)}</p>
      <p class="toast-message">${escapeHtml(message)}</p>
    </div>
    <button type="button" class="toast-close" aria-label="Dismiss notification">${icon('x', 16)}</button>
  `;
  const remove = () => {
    if (!element.isConnected) return;
    element.classList.add('is-leaving');
    window.setTimeout(() => element.remove(), 160);
  };
  element.querySelector('.toast-close').addEventListener('click', remove);
  region.appendChild(element);
  window.setTimeout(remove, type === 'error' ? 7000 : 4500);
  return remove;
}

export function openDialog(target) {
  const dialog = typeof target === 'string' ? document.getElementById(target) : target;
  if (!dialog) return null;
  if (typeof dialog.showModal === 'function') {
    if (!dialog.open) dialog.showModal();
  } else {
    dialog.setAttribute('open', '');
  }
  return dialog;
}

export function closeDialog(target, returnValue = '') {
  const dialog = typeof target === 'string' ? document.getElementById(target) : target;
  if (!dialog) return;
  if (typeof dialog.close === 'function') {
    if (dialog.open) dialog.close(returnValue);
  } else {
    dialog.removeAttribute('open');
    dialog.dispatchEvent(new Event('close'));
  }
}

function setupGlobalDialogBehaviour() {
  if (typeof document === 'undefined' || document.body?.dataset.dialogGlobals === 'ready') return;
  if (document.body) document.body.dataset.dialogGlobals = 'ready';

  document.addEventListener('click', (event) => {
    const closer = event.target.closest?.('[data-close-dialog]');
    if (closer) {
      const dialog = closer.closest('dialog');
      if (dialog) closeDialog(dialog, 'cancel');
      return;
    }
    if (event.target instanceof HTMLDialogElement) {
      const dialog = event.target;
      if (dialog.dataset.staticBackdrop === 'true') return;
      const rect = dialog.getBoundingClientRect();
      const inside =
        event.clientX >= rect.left &&
        event.clientX <= rect.right &&
        event.clientY >= rect.top &&
        event.clientY <= rect.bottom;
      if (!inside) closeDialog(dialog, 'cancel');
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    document.querySelectorAll('dialog[open]').forEach((dialog) => {
      if (dialog.dataset.staticBackdrop === 'true') {
        event.preventDefault();
      }
    });
  });
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', setupGlobalDialogBehaviour, { once: true });
  } else {
    setupGlobalDialogBehaviour();
  }
}

/** Accessible promise-based confirmation dialog. Resolves true when confirmed. */
export function confirmDialog({
  title = 'Are you sure?',
  message = '',
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'primary',
} = {}) {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'modal modal-sm';
    const confirmClass =
      tone === 'danger' ? 'btn-danger' : tone === 'warning' ? 'btn-amber' : 'btn-primary';
    dialog.innerHTML = `
      <div class="modal-header">
        <div>
          <p class="eyebrow">Please confirm</p>
          <h2 class="modal-title">${escapeHtml(title)}</h2>
        </div>
        <button type="button" class="icon-btn" data-close-dialog aria-label="Close dialog">${icon('x', 18)}</button>
      </div>
      <div class="modal-body">
        <p class="confirm-message">${escapeHtml(message)}</p>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" data-action="cancel">${escapeHtml(cancelLabel)}</button>
        <button type="button" class="btn ${confirmClass}" data-action="confirm">${escapeHtml(confirmLabel)}</button>
      </div>
    `;
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
      dialog.remove();
    };
    dialog.querySelector('[data-action="cancel"]').addEventListener('click', () => {
      closeDialog(dialog, 'cancel');
    });
    dialog.querySelector('[data-action="confirm"]').addEventListener('click', () => {
      closeDialog(dialog, 'confirm');
    });
    dialog.addEventListener('close', () => finish(dialog.returnValue === 'confirm'));
    dialog.addEventListener('cancel', () => {
      // Native Escape: the close event resolves the promise.
    });
    document.body.appendChild(dialog);
    openDialog(dialog);
    dialog.querySelector('[data-action="confirm"]')?.focus();
  });
}

/**
 * Open an authenticated receipt/proof preview. The file is fetched through the
 * Storage SDK (which applies Storage Rules) and shown through a temporary blob URL.
 */
export function openReceiptViewer(path, { title = 'Attached receipt', subtitle = '' } = {}) {
  const dialog = document.createElement('dialog');
  dialog.className = 'modal modal-lg receipt-dialog';
  dialog.innerHTML = `
    <div class="modal-header">
      <div>
        <p class="eyebrow">Original document</p>
        <h2 class="modal-title">${escapeHtml(title)}</h2>
        ${subtitle ? `<p class="modal-subtitle">${escapeHtml(subtitle)}</p>` : ''}
      </div>
      <button type="button" class="icon-btn" data-close-dialog aria-label="Close preview">${icon('x', 18)}</button>
    </div>
    <div class="modal-body receipt-viewer-body" data-receipt-body>
      <div class="viewer-state">
        <span class="spinner" aria-hidden="true"></span>
        <p class="muted">Loading private image securely…</p>
      </div>
    </div>
    <div class="modal-footer">
      <a class="btn btn-secondary" data-receipt-download href="#" download="receipt-image" hidden>
        ${icon('download', 16)}<span>Download image</span>
      </a>
      <button type="button" class="btn btn-primary" data-close-dialog>Close</button>
    </div>
  `;
  document.body.appendChild(dialog);
  openDialog(dialog);

  const body = dialog.querySelector('[data-receipt-body]');
  const downloadLink = dialog.querySelector('[data-receipt-download]');
  let objectUrl = null;

  dialog.addEventListener('close', () => {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    dialog.remove();
  }, { once: true });

  getReceiptUrl(path)
    .then((url) => {
      if (!dialog.isConnected) {
        URL.revokeObjectURL(url);
        return;
      }
      objectUrl = url;
      body.innerHTML = `
        <figure class="receipt-figure">
          <img src="${url}" alt="${escapeHtml(title)}" />
        </figure>
      `;
      downloadLink.href = url;
      downloadLink.hidden = false;
    })
    .catch((error) => {
      body.innerHTML = `
        <div class="viewer-state viewer-state-error">
          <span class="viewer-state-icon">${icon('alert', 24)}</span>
          <h3>Image unavailable</h3>
          <p class="muted">${escapeHtml(error.message || 'The image could not be loaded.')}</p>
        </div>
      `;
    });
}

export function emptyStateHtml({ iconName = 'info', title = 'Nothing here yet', message = '', actionHtml = '' }) {
  return `
    <div class="empty-state">
      <span class="empty-state-icon">${icon(iconName, 24)}</span>
      <h3>${escapeHtml(title)}</h3>
      <p>${escapeHtml(message)}</p>
      ${actionHtml}
    </div>
  `;
}

export function debounce(fn, wait = 180) {
  let timer = null;
  return (...args) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => fn(...args), wait);
  };
}

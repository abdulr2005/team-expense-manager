/**
 * Members page: team directory with live per-member balances.
 * Administrators can edit display names, reassign member seats (1–10) and
 * activate/deactivate accounts. Accounts themselves are provisioned in the
 * Firebase Console; there is no public registration.
 */

import { initProtectedPage } from './auth.js';
import {
  adminUpdateMember,
  subscribeAdjustments,
  subscribeExpenses,
  subscribePayments,
  subscribeUsers,
} from './database.js?v=supabase20261223';
import { calculateFinancials, formatPiastres } from './calculations.js?v=share20261217';
import { roleLabel } from './permissions.js';
import {
  avatarHtml,
  closeDialog,
  debounce,
  emptyStateHtml,
  escapeHtml,
  formatDateTime,
  icon,
  openDialog,
  setButtonLoading,
  statusPill,
  toast,
} from './ui.js';

const FILTERS = [
  { id: 'all', label: 'Everyone' },
  { id: 'member', label: 'Members' },
  { id: 'admin', label: 'Administrators' },
  { id: 'inactive', label: 'Inactive' },
];

function formatSigned(amount) {
  return formatPiastres(amount, { showPlus: true });
}

document.addEventListener('DOMContentLoaded', async () => {
  const ctx = await initProtectedPage({ page: 'members' });
  if (!ctx) return;
  const { profile } = ctx;
  const isAdmin = profile.role === 'admin';

  const state = {
    users: null,
    expenses: null,
    payments: null,
    adjustments: null,
    filter: 'all',
    search: '',
  };
  let errorShown = false;
  let rosterByUid = new Map();

  const summaryRoot = document.getElementById('members-summary');
  const noticesRoot = document.getElementById('members-notices');
  const chipsRoot = document.getElementById('members-filter-chips');
  const searchInput = document.getElementById('members-search');
  const tableContainer = document.getElementById('members-table-container');
  const tableSub = document.getElementById('members-table-sub');
  const auditLink = document.getElementById('members-audit-link');

  if (auditLink) auditLink.hidden = !isAdmin;

  if (tableContainer) {
    tableContainer.innerHTML = `
      <div class="empty-state" role="status">
        <span class="spinner spinner-lg" aria-hidden="true"></span>
        <p>Loading team roster…</p>
      </div>
    `;
  }

  function showDataError(error) {
    toast(error?.message || 'Members could not be loaded.', 'error');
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

  function buildRoster() {
    const financials = calculateFinancials({
      expenses: state.expenses || [],
      payments: state.payments || [],
      adjustments: state.adjustments || [],
      members: state.users || [],
    });
    const rowsByUid = new Map(financials.memberRows.map((row) => [row.memberId, row]));

    const roster = (state.users || [])
      .map((user) => {
        const role = user.role === 'admin' ? 'admin' : user.role === 'member' ? 'member' : 'unknown';
        const seat = Number.isInteger(user.memberNumber) ? user.memberNumber : null;
        return {
          uid: user.uid,
          displayName: user.displayName || user.email || 'Unnamed account',
          email: user.email || '',
          role,
          seat,
          active: user.active !== false,
          updatedAt: user.updatedAt || null,
          hasSeat: ['admin', 'member'].includes(role) && Number.isInteger(seat) && seat >= 1 && seat <= 10,
          row: rowsByUid.get(user.uid) || null,
        };
      })
      .sort((a, b) => {
        // All assigned seats are ordered together, regardless of account role.
        if (a.hasSeat !== b.hasSeat) return a.hasSeat ? -1 : 1;
        if (a.hasSeat && b.hasSeat && a.seat !== b.seat) return a.seat - b.seat;
        if (a.role !== b.role) return a.role === 'admin' ? -1 : 1;
        return a.displayName.localeCompare(b.displayName, 'en');
      });

    return { roster, financials };
  }

  function renderSummary(financials, roster) {
    if (!summaryRoot) return;
    const seatHolders = roster.filter((entry) => entry.hasSeat);
    const activeMembers = seatHolders.filter((entry) => entry.active).length;
    const inactiveAccounts = roster.filter((entry) => !entry.active).length;
    const activeAdmins = roster.filter((entry) => entry.role === 'admin' && entry.active).length;
    const tiles = [
      {
        tone: 'tile-green',
        icon: 'userCheck',
        label: 'Active financial seats',
        value: `${activeMembers} of 10`,
      },
      {
        tone: 'tile-blue',
        icon: 'users',
        label: 'Administrators active',
        value: `${activeAdmins}`,
      },
      {
        tone: 'tile-amber',
        icon: 'clock',
        label: 'Inactive accounts',
        value: `${inactiveAccounts}`,
      },
      {
        tone: 'tile-violet',
        icon: 'refreshCircle',
        label: 'Unassigned share',
        value: formatPiastres(financials.unassignedShare),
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

  function renderNotices(financials, roster) {
    if (!noticesRoot) return;
    const items = [];
    const seatHolders = roster.filter((entry) => entry.hasSeat);
    const activeMembers = seatHolders.filter((entry) => entry.active).length;

    if (seatHolders.length !== 10) {
      items.push(
        `<strong>Roster incomplete — ${seatHolders.length} of 10 seats assigned.</strong> Required shares are split across 10 seats, so ${escapeHtml(formatPiastres(financials.unassignedShare))} is currently unassigned. The administrator can occupy one seat; create the remaining member accounts with unique seat numbers.`
      );
    }
    if (seatHolders.length === 10 && activeMembers !== 10) {
      items.push(
        `<strong>${10 - activeMembers} member seat${10 - activeMembers === 1 ? ' is' : 's are'} inactive.</strong> Inactive accounts cannot sign in or submit expenses and payments, but their seat and balance remain reserved in the ledger.`
      );
    }
    if (!financials.reconciliationOk) {
      items.push(
        `<strong>Reconciliation warning.</strong> Seat-holder credits and remaining balances do not reconcile with the ledger. Review the records before relying on these figures.`
      );
    }
    if (items.length === 0) {
      noticesRoot.hidden = true;
      noticesRoot.innerHTML = '';
      return;
    }
    noticesRoot.hidden = false;
    noticesRoot.innerHTML = items
      .map(
        (html) =>
          `<div class="banner-strip banner-strip-warning" role="status">${icon('alert', 17)}<div>${html}</div></div>`
      )
      .join('');
  }

  function filteredRoster(roster) {
    let visible = roster;
    if (state.filter === 'member' || state.filter === 'admin') {
      visible = visible.filter((entry) => entry.role === state.filter);
    } else if (state.filter === 'inactive') {
      visible = visible.filter((entry) => !entry.active);
    }
    if (state.search) {
      visible = visible.filter((entry) => {
        const haystack = [
          entry.displayName,
          entry.email,
          entry.hasSeat ? `member seat ${entry.seat}` : entry.role === 'admin' ? 'administrator admin' : 'team member',
          roleLabel(entry.role),
          entry.active ? 'active' : 'inactive',
        ]
          .join(' ')
          .toLowerCase();
        return haystack.includes(state.search);
      });
    }
    return visible;
  }

  function renderChips(roster) {
    if (!chipsRoot) return;
    chipsRoot.innerHTML = FILTERS.map((filter) => {
      let count = roster.length;
      if (filter.id === 'member' || filter.id === 'admin') {
        count = roster.filter((entry) => entry.role === filter.id).length;
      } else if (filter.id === 'inactive') {
        count = roster.filter((entry) => !entry.active).length;
      }
      const active = state.filter === filter.id;
      return `
        <button type="button" class="chip ${active ? 'is-active' : ''}" data-filter="${filter.id}" aria-pressed="${active}">
          ${escapeHtml(filter.label)}<span class="chip-count">${count}</span>
        </button>
      `;
    }).join('');
  }

  function renderTable(roster) {
    if (!tableContainer) return;
    const visible = filteredRoster(roster);
    rosterByUid = new Map(visible.map((entry) => [entry.uid, entry]));

    if (tableSub) {
      const total = roster.length;
      tableSub.textContent = `${visible.length} of ${total} account${total === 1 ? '' : 's'} shown${state.search || state.filter !== 'all' ? ' (filtered)' : ''} · role, seat, cash position, and account status`;
    }

    if (visible.length === 0) {
      const hasAny = roster.length > 0;
      tableContainer.innerHTML = emptyStateHtml({
        iconName: hasAny ? 'filter' : 'users',
        title: hasAny ? 'No accounts match these filters' : 'No accounts yet',
        message: hasAny
          ? 'Try clearing the search or switching back to "Everyone".'
          : 'Provision the Firebase Authentication accounts and matching users documents in the Firebase Console.',
      });
      return;
    }

    const rows = visible
      .map((entry) => {
        const isSelf = entry.uid === profile.uid;
        const row = entry.row;
        const seatCell = entry.hasSeat
          ? `#${entry.seat}`
          : '<span class="badge badge-amber">Unassigned</span>';
        const roleBadge =
          entry.role === 'admin'
            ? '<span class="badge badge-violet no-dot">Administrator</span>'
            : '<span class="badge badge-teal no-dot">Member</span>';
        const financialCells =
          Boolean(row)
            ? `
              <td class="num">${escapeHtml(formatPiastres(row.payments))}</td>
              <td class="num">${escapeHtml(formatPiastres(row.advances))}</td>
              <td class="num">${escapeHtml(formatSigned(row.creditAdjustments))}</td>
              <td class="num ${row.balance > 0 ? 'amount-due' : row.balance < 0 ? 'amount-credit' : 'amount-ok'}">${escapeHtml(formatPiastres(row.balance))}</td>
              <td>${statusPill(row.status, 'balance')}</td>
            `
            : `
              <td class="num muted">—</td>
              <td class="num muted">—</td>
              <td class="num muted">—</td>
              <td class="num muted">—</td>
              <td class="muted small">No financial seat</td>
            `;
        const editButton = isAdmin
          ? `<button type="button" class="btn btn-sm btn-secondary" data-edit-member="${escapeHtml(entry.uid)}">${icon('edit', 15)}<span>Edit</span></button>`
          : '';
        const updatedNote = entry.updatedAt
          ? `<span class="cell-sub">Updated ${escapeHtml(formatDateTime(entry.updatedAt))}</span>`
          : '';

        return `
          <tr class="${isSelf ? 'is-self' : ''} ${entry.active ? '' : 'is-inactive'}">
            <td>
              <div class="member-cell">
                ${avatarHtml(entry.displayName, entry.uid, 'md')}
                <div class="member-cell-copy">
                  <span class="member-cell-name">
                    ${escapeHtml(entry.displayName)}
                    ${isSelf ? '<span class="tag-you">You</span>' : ''}
                    ${entry.active ? '' : '<span class="tag-inactive">Inactive</span>'}
                  </span>
                  <span class="member-cell-sub">${escapeHtml(entry.email || 'No email on file')}</span>
                </div>
              </div>
            </td>
            <td class="cell-strong">${seatCell}</td>
            <td>${roleBadge}</td>
            ${financialCells}
            <td>
              ${statusPill(entry.active ? 'active' : 'inactive', 'member')}
              ${updatedNote}
            </td>
            <td class="col-actions">
              <div class="row-actions">${editButton || '<span class="muted small">View only</span>'}</div>
            </td>
          </tr>
        `;
      })
      .join('');

    tableContainer.innerHTML = `
      <div class="table-wrap">
        <table class="data-table" aria-label="Team directory and balances">
          <thead>
            <tr>
              <th scope="col">Member</th>
              <th scope="col">Seat</th>
              <th scope="col">Role</th>
              <th scope="col" class="num">Verified payments</th>
              <th scope="col" class="num">Approved advances</th>
              <th scope="col" class="num">Credit adjustments</th>
              <th scope="col" class="num">Remaining balance</th>
              <th scope="col">Ledger status</th>
              <th scope="col">Account</th>
              <th scope="col" class="col-actions">Actions</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;

    const footNote = document.getElementById('members-foot-note');
    if (footNote) {
      footNote.innerHTML = isAdmin
        ? `Administrators retain their elevated permissions and may also occupy one of the ten financial seats. They can edit member seat assignments. <strong>Roles, emails, and passwords are immutable here</strong> — manage credentials in the Firebase Console. ` +
          `Remaining balance = required share − verified payments − approved advances − credit adjustments.`
        : `<strong>View only.</strong> Only an administrator can edit member records. Remaining balance = required share − verified payments − approved advances − credit adjustments.`;
    }
  }

  function renderAll() {
    if (state.users === null || state.expenses === null || state.payments === null || state.adjustments === null) {
      return;
    }
    const { roster, financials } = buildRoster();
    renderSummary(financials, roster);
    renderNotices(financials, roster);
    renderChips(roster);
    renderTable(roster);
  }

  chipsRoot?.addEventListener('click', (event) => {
    const chip = event.target.closest('[data-filter]');
    if (!chip) return;
    state.filter = chip.dataset.filter || 'all';
    renderAll();
  });

  if (searchInput) {
    const applySearch = debounce(() => {
      state.search = searchInput.value.trim().toLowerCase();
      renderAll();
    }, 120);
    searchInput.addEventListener('input', applySearch);
  }

  // -------------------------------------------------------------------------
  // Edit member dialog (admin)
  // -------------------------------------------------------------------------
  const dialog = document.getElementById('member-dialog');
  const form = document.getElementById('member-form');

  if (form && dialog && isAdmin) {
    const formError = document.getElementById('member-form-error');
    const identity = document.getElementById('member-dialog-identity');
    const subtitle = document.getElementById('member-dialog-subtitle');
    const nameInput = document.getElementById('member-name');
    const seatField = document.getElementById('member-seat-field');
    const seatInput = document.getElementById('member-seat');
    const emailInput = document.getElementById('member-email');
    const activeField = document.getElementById('member-active-field');
    const activeInput = document.getElementById('member-active');
    const activeHint = document.getElementById('member-active-hint');
    const roleNote = document.getElementById('member-role-note');
    const saveButton = document.getElementById('member-save');

    let current = null;
    let saving = false;

    function clearErrors() {
      if (formError) {
        formError.hidden = true;
        formError.innerHTML = '';
      }
      form.querySelectorAll('.field-error').forEach((el) => {
        el.hidden = true;
        el.textContent = '';
      });
      [nameInput, seatInput].forEach((input) => {
        input.classList.remove('is-invalid');
        input.removeAttribute('aria-invalid');
      });
    }

    function showError(message, key = null) {
      if (key) {
        const input = key === 'memberNumber' ? seatInput : nameInput;
        input.classList.add('is-invalid');
        input.setAttribute('aria-invalid', 'true');
        const fieldError = form.querySelector(`[data-error-for="${key}"]`);
        if (fieldError) {
          fieldError.hidden = false;
          fieldError.textContent = message;
        }
        input.focus();
        return;
      }
      if (!formError) return;
      formError.hidden = false;
      formError.innerHTML = `<div>${escapeHtml(message)}</div>`;
      formError.scrollIntoView({ block: 'nearest' });
    }

    function renderIdentity(name) {
      if (!identity || !current) return;
      identity.innerHTML = `
        ${avatarHtml(name || current.displayName, current.uid, 'lg')}
        <div class="member-dialog-identity-copy">
          <strong>${escapeHtml(name || current.displayName)}</strong>
          <span>${escapeHtml(roleLabel(current.role))}${current.seat >= 1 && current.seat <= 10 ? ` · Seat #${current.seat}` : ''}${current.uid === profile.uid ? ' · This is you' : ''}</span>
        </div>
      `;
    }

    function openEditDialog(entry) {
      current = entry;
      clearErrors();
      const isSelf = entry.uid === profile.uid;
      const isMemberRole = entry.role === 'member';
      const canEditSeat = isMemberRole || (isSelf && entry.role === 'admin');

      if (subtitle) {
        subtitle.textContent = isSelf
          ? 'You are editing your administrator account. You can update your display name and assign your own seat, while keeping administrator permissions.'
          : isMemberRole
            ? 'Update this member’s display name, seat assignment, or active status.'
            : 'Update this administrator’s display name or active status. Their assigned seat remains part of the ten-person split.';
      }
      nameInput.value = entry.displayName;
      emailInput.value = entry.email || '—';
      renderIdentity(entry.displayName);

      if (canEditSeat) {
        seatField.hidden = false;
        seatInput.disabled = false;
        seatInput.value = entry.seat >= 1 && entry.seat <= 10 ? entry.seat : '';
      } else {
        seatField.hidden = true;
        seatInput.disabled = true;
        seatInput.value = '';
      }

      activeInput.checked = entry.active;
      if (entry.uid === profile.uid) {
        activeInput.disabled = true;
        activeField.classList.add('is-locked');
        if (activeHint) {
          activeHint.textContent = 'You cannot deactivate your own administrator account — this prevents locking the team out of approvals.';
        }
      } else {
        activeInput.disabled = false;
        activeField.classList.remove('is-locked');
        if (activeHint) {
          activeHint.textContent = 'Deactivated accounts keep their history and seat, but cannot sign in to submit expenses or payments until reactivated.';
        }
      }

      if (roleNote) {
        roleNote.innerHTML = isMemberRole
          ? `<strong>Role and credentials are immutable here</strong>This account occupies one of the ten financial seats. To change their email or reset their password, use the Firebase Console (Authentication → Users).`
          : `<strong>Administrator account</strong>You keep all management and approval permissions and may also occupy one of the ten financial seats. Your seat number is part of the shared project split.`;
      }

      openDialog(dialog);
      window.setTimeout(() => {
        nameInput.focus();
        nameInput.select?.();
      }, 60);
    }

    tableContainer?.addEventListener('click', (event) => {
      const trigger = event.target.closest('[data-edit-member]');
      if (!trigger) return;
      const entry = rosterByUid.get(trigger.dataset.editMember);
      if (entry) openEditDialog(entry);
    });

    nameInput.addEventListener('input', () => {
      const errorEl = form.querySelector('[data-error-for="displayName"]');
      if (errorEl) errorEl.hidden = true;
      nameInput.classList.remove('is-invalid');
      renderIdentity(nameInput.value.trim() || current?.displayName || '');
    });
    seatInput.addEventListener('input', () => {
      const errorEl = form.querySelector('[data-error-for="memberNumber"]');
      if (errorEl) errorEl.hidden = true;
      seatInput.classList.remove('is-invalid');
    });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (saving || !current) return;
      clearErrors();

      const displayName = nameInput.value.trim().replace(/\s+/g, ' ');
      if (displayName.length < 2 || displayName.length > 80) {
        showError('Display name must be 2–80 characters.', 'displayName');
        return;
      }
      const patch = {};
      if (displayName !== current.displayName) patch.displayName = displayName;

      if (current.role === 'member' || (current.role === 'admin' && current.uid === profile.uid)) {
        const seatRaw = seatInput.value.trim();
        const seatNumber = Number(seatRaw);
        if (seatRaw === '' || !Number.isInteger(seatNumber) || seatNumber < 1 || seatNumber > 10) {
          showError('Member number must be a whole number between 1 and 10.', 'memberNumber');
          return;
        }
        if (seatNumber !== current.seat) patch.memberNumber = seatNumber;
      }

      if (current.uid !== profile.uid) {
        const active = Boolean(activeInput.checked);
        if (active !== current.active) patch.active = active;
      }

      if (Object.keys(patch).length === 0) {
        showError('No changes to save. Adjust the name, seat, or active status first.');
        return;
      }

      saving = true;
      setButtonLoading(saveButton, true, 'Saving…');
      try {
        await adminUpdateMember(profile, current.uid, patch);
        closeDialog(dialog, 'saved');
        const targetName = patch.displayName || current.displayName;
        toast(`${targetName} was updated.`, 'success');
      } catch (error) {
        showError(error?.message || 'The member could not be updated. Please try again.');
      } finally {
        saving = false;
        setButtonLoading(saveButton, false);
      }
    });

    dialog.addEventListener('close', () => {
      current = null;
      clearErrors();
    });
  }

  // -------------------------------------------------------------------------
  // Live data
  // -------------------------------------------------------------------------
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
  ];

  window.addEventListener(
    'pagehide',
    () => unsubscribers.forEach((unsubscribe) => { try { unsubscribe?.(); } catch { /* ignore */ } }),
    { once: true }
  );
});

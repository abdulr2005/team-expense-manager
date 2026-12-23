/**
 * Dashboard page: live KPI cards, member balance table, recent transactions,
 * approval notifications, personal position and collection progress.
 * Everything is derived from approved expenses, verified payments, and
 * adjustments via the pure calculations module.
 */

import { initProtectedPage, updateApprovalsBadge } from './auth.js';
import {
  subscribeAdjustments,
  subscribeExpenses,
  subscribePayments,
  subscribeProjectSettings,
  subscribeUsers,
} from './database.js?v=supabase20261223';
import {
  ADJUSTMENT_TYPES,
  PAYMENT_METHODS,
  PAYMENT_SOURCES,
  calculateFinancials,
  formatPiastres,
} from './calculations.js?v=share20261217';
import {
  avatarHtml,
  emptyStateHtml,
  escapeHtml,
  formatDate,
  formatPurchaseDate,
  formatRelative,
  icon,
  statusPill,
  toDate,
} from './ui.js';

const DEFAULT_SETTINGS = { teamSize: 10, currency: 'EGP', projectName: 'Team Expense Ledger' };

function plural(count, singular, pluralForm = `${singular}s`) {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function memberName(usersByUid, uid) {
  const user = usersByUid.get(uid);
  return user?.displayName || user?.email || 'Team member';
}

function formatSigned(amount) {
  return formatPiastres(amount, { showPlus: true });
}

function renderSkeletons() {
  const kpiGrid = document.getElementById('kpi-grid');
  if (kpiGrid) {
    kpiGrid.innerHTML = Array.from({ length: 4 }, () => `
      <div class="kpi-card" aria-hidden="true">
        <div class="skeleton" style="width: 34px; height: 34px; border-radius: 10px;"></div>
        <div class="skeleton" style="width: 55%; height: 11px; margin-top: 6px;"></div>
        <div class="skeleton" style="width: 78%; height: 20px;"></div>
        <div class="skeleton" style="width: 62%; height: 10px;"></div>
      </div>
    `).join('');
  }
  const balances = document.getElementById('member-balances');
  if (balances) {
    balances.innerHTML = `
      <div style="padding: 22px; display: flex; flex-direction: column; gap: 12px;" aria-hidden="true">
        ${Array.from({ length: 5 }, () => '<div class="skeleton" style="height: 34px;"></div>').join('')}
      </div>
      <span class="sr-only" role="status">Loading member balances…</span>
    `;
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  const ctx = await initProtectedPage({ page: 'dashboard' });
  if (!ctx) return;

  const { profile } = ctx;
  const content = document.getElementById('page-content');
  if (!content) return;

  renderSkeletons();

  const state = {
    users: null,
    expenses: null,
    payments: null,
    adjustments: null,
    settings: { ...DEFAULT_SETTINGS },
  };
  let errorShown = false;
  let listenersBound = false;

  const kpiGrid = document.getElementById('kpi-grid');
  const memberBalances = document.getElementById('member-balances');
  const balancesFoot = document.getElementById('balances-foot');
  const rosterPill = document.getElementById('roster-pill');
  const recentActivity = document.getElementById('recent-activity');
  const attentionPanel = document.getElementById('attention-panel');
  const progressPanel = document.getElementById('progress-panel');
  const quickActions = document.getElementById('quick-actions');
  const notices = document.getElementById('dash-notices');
  const projectLine = document.getElementById('dash-project-line');
  const dashActions = document.getElementById('dash-actions');
  const positionCard = document.getElementById('member-position-card');
  const positionPanel = document.getElementById('position-panel');
  const positionStatus = document.getElementById('position-status');

  function showDataError(error) {
    toast(error?.message || 'Live data could not be loaded. Check your connection and refresh.', 'error');
    if (errorShown) return;
    errorShown = true;
    if (notices) {
      notices.hidden = false;
      notices.innerHTML = `
        <div class="banner-strip banner-strip-warning" role="alert">
          ${icon('alert', 17)}
          <div><strong>Live updates are unavailable.</strong> ${escapeHtml(error?.message || 'Check your connection and reload the page.')}</div>
        </div>
      `;
    }
  }

  function updateProjectLine() {
    if (!projectLine) return;
    const name = state.settings?.projectName || DEFAULT_SETTINGS.projectName;
    projectLine.textContent = `${name} · Equal split across 10 team seats, including the administrator when assigned · Ledger figures include approved expenses, verified payments, and posted adjustments only.`;
  }

  function renderHeaderActions(f) {
    if (!dashActions) return;
    if (profile.role === 'admin') {
      const queue = (f?.pendingExpenses || 0) + (f?.pendingPayments || 0);
      dashActions.innerHTML = `
        <a class="btn btn-secondary" href="expenses.html?action=new">${icon('receipt', 16)}<span>Add expense</span></a>
        <a class="btn btn-secondary" href="payments.html?action=new">${icon('wallet', 16)}<span>Record payment</span></a>
        <a class="btn btn-secondary" href="invoice-scan.html">${icon('scan', 16)}<span>Scan invoice</span></a>
        <a class="btn btn-secondary" href="members.html">${icon('users', 16)}<span>Manage members</span></a>
        <a class="btn btn-primary" href="approvals.html">${icon('shield', 16)}<span>Open approvals${queue ? ` (${queue})` : ''}</span></a>
      `;
    } else {
      dashActions.innerHTML = `
        <a class="btn btn-secondary" href="payments.html?action=new">${icon('wallet', 16)}<span>Record payment</span></a>
        <a class="btn btn-primary" href="invoice-scan.html">${icon('scan', 16)}<span>Scan invoice</span></a>
      `;
    }
  }

  function renderNotices(f) {
    if (!notices) return;
    const items = [];
    if (f.memberRows.length !== 10) {
      items.push(
`<strong>Roster incomplete.</strong> ${plural(f.memberRows.length, 'seat holder')} found for 10 seats — required shares are still split across 10 seats, so ${escapeHtml(formatPiastres(f.unassignedShare))} is currently unassigned. The administrator may occupy one seat; add the remaining member accounts in the Firebase Console.`
      );
    }
    if (f.activeMemberCount !== 10) {
      items.push(
        `<strong>${f.activeMemberCount} of 10 seat holders are active.</strong> Inactive accounts keep their seat and balance, but cannot submit new expenses or payments. <a href="members.html" style="font-weight:700; text-decoration:underline;">Review members</a>`
      );
    }
    if (!f.reconciliationOk) {
      items.push(
        `<strong>Reconciliation warning.</strong> Seat credits and balances do not reconcile with the ledger. Please review records before relying on these figures.`
      );
    }
    if (items.length === 0) {
      notices.hidden = true;
      notices.innerHTML = '';
      return;
    }
    notices.hidden = false;
    notices.innerHTML = items
      .map(
        (html) =>
          `<div class="banner-strip banner-strip-warning" role="status">${icon('alert', 17)}<div>${html}</div></div>`
      )
      .join('');
  }

  function renderKpis(f) {
    if (!kpiGrid) return;
    const verifiedCount = state.payments.filter((p) => p?.status === 'verified').length;
    const owedBy = f.memberRows.filter((row) => row.balance > 0).length;
    const dueTo = f.memberRows.filter((row) => row.balance < 0).length;

    const cards = [
      {
        tone: 'kpi-primary',
        icon: 'trendUp',
        tag: 'All time',
        label: 'Total Project Expenses',
        value: formatPiastres(f.totalExpenses),
        meta:
          `${plural(f.approvedExpenseCount, 'approved expense')}` +
          (f.projectAdjustments !== 0
            ? ` · adjustments ${formatSigned(f.projectAdjustments)}`
            : ''),
      },
      {
        tone: 'kpi-green',
        icon: 'checkCircle',
        tag: 'Collected',
        label: 'Total Verified Payments',
        value: formatPiastres(f.totalVerifiedPayments),
        meta: `${plural(verifiedCount, 'verified payment record')}`,
      },
      {
        tone: 'kpi-blue',
        icon: 'wallet',
        tag: 'Reimbursable',
        label: 'Total Personal Advances',
        value: formatPiastres(f.totalPersonalAdvances),
        meta: 'Approved personally paid purchases',
      },
      {
        tone: 'kpi-amber',
        icon: 'receipt',
        tag: 'Awaiting review',
        label: 'Pending Expenses',
        value: formatPiastres(f.pendingExpenseTotal),
        meta: `${plural(f.pendingExpenses, 'expense')} not counted until approved`,
      },
      {
        tone: 'kpi-violet',
        icon: 'clock',
        tag: 'Awaiting verification',
        label: 'Pending Payments',
        value: formatPiastres(f.pendingPaymentTotal),
        meta: `${plural(f.pendingPayments, 'payment')} not counted until verified`,
      },
      {
        tone: 'kpi-red',
        icon: 'banknote',
        tag: 'Owed to project',
        label: 'Outstanding Amount',
        value: formatPiastres(f.outstandingAmount),
        meta: `${plural(owedBy, 'seat holder')} still owe${owedBy === 1 ? 's' : ''}`,
      },
      {
        tone: 'kpi-green',
        icon: 'refreshCircle',
        tag: 'Owed to members',
        label: 'Reimbursement Credits',
        value: formatPiastres(f.reimbursementCredits),
        meta: `${plural(dueTo, 'seat holder')} due reimbursement`,
      },
    ];

    kpiGrid.innerHTML = cards
      .map(
        (card) => `
        <article class="kpi-card ${card.tone}">
          <div class="kpi-top">
            <span class="kpi-icon">${icon(card.icon, 18)}</span>
            <span class="kpi-tag">${escapeHtml(card.tag)}</span>
          </div>
          <p class="kpi-label">${escapeHtml(card.label)}</p>
          <p class="kpi-value">${escapeHtml(card.value)}</p>
          <p class="kpi-meta">${escapeHtml(card.meta)}</p>
        </article>
      `
      )
      .join('');
  }

  function renderMemberBalances(f) {
    if (!memberBalances) return;
    if (rosterPill) {
      rosterPill.textContent = f.rosterComplete
        ? `Roster complete · ${f.activeMemberCount}/10 active`
        : `${f.activeMemberCount}/10 active · ${f.memberRows.length}/10 seats`;
    }
    if (f.memberRows.length === 0) {
      memberBalances.innerHTML = emptyStateHtml({
        iconName: 'users',
        title: 'No financial seats assigned yet',
        message: 'Assign the administrator and nine member accounts to the ten financial seats to calculate shares.',
      });
      if (balancesFoot) balancesFoot.textContent = '';
      return;
    }

    const rows = f.memberRows
      .map((row) => {
        const isSelf = row.memberId === profile.uid;
        const balanceClass =
          row.balance > 0 ? 'amount-due' : row.balance < 0 ? 'amount-credit' : 'amount-ok';
        return `
          <tr class="${isSelf ? 'is-self' : ''} ${row.active ? '' : 'is-inactive'}">
            <td>
              <div class="member-cell">
                ${avatarHtml(row.name, row.memberId, 'md')}
                <div class="member-cell-copy">
                  <span class="member-cell-name">
                    ${escapeHtml(row.name)}
                    ${isSelf ? '<span class="tag-you">You</span>' : ''}
                    ${row.active ? '' : '<span class="tag-inactive">Inactive</span>'}
                  </span>
                  <span class="member-cell-sub">${escapeHtml(row.email || 'No email on file')}</span>
                </div>
              </div>
            </td>
            <td class="num">${escapeHtml(formatPiastres(row.share))}</td>
            <td class="num">${escapeHtml(formatPiastres(row.payments))}</td>
            <td class="num">${escapeHtml(formatPiastres(row.advances))}</td>
            <td class="num ${balanceClass}">${escapeHtml(formatPiastres(row.balance))}</td>
            <td>${statusPill(row.status, 'balance')}</td>
          </tr>
        `;
      })
      .join('');

    memberBalances.innerHTML = `
      <div class="table-wrap">
        <table class="data-table" aria-label="Ten seat-holder balances">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col" class="num">Required Share</th>
              <th scope="col" class="num">Payments</th>
              <th scope="col" class="num">Advances</th>
              <th scope="col" class="num">Remaining Balance</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;

    if (balancesFoot) {
      balancesFoot.innerHTML = `
        <strong>Outstanding from seat holders:</strong> ${escapeHtml(formatPiastres(f.outstandingAmount))}
        &nbsp;·&nbsp; <strong>Reimbursements due to seat holders:</strong> ${escapeHtml(formatPiastres(f.reimbursementCredits))}
        &nbsp;·&nbsp; <strong>Net ledger balance:</strong> ${escapeHtml(formatPiastres(f.netBalance))}
        <br />
        Payments = verified cash/transfer payments · Advances = approved personally paid purchases · Remaining = required share − payments − advances − credit adjustments.
      `;
    }
  }

  function renderRecentActivity() {
    if (!recentActivity) return;
    const usersByUid = new Map(state.users.map((u) => [u.uid, u]));
    const entries = [];

    state.expenses.forEach((expense) => {
      const isApproved = expense.status === 'approved';
      const isPending = expense.status === 'pending';
      entries.push({
        createdAt: expense.createdAt,
        icon: 'receipt',
        tone: isApproved ? 'green' : isPending ? 'amber' : 'red',
        title: expense.supplier || 'Expense',
        meta: `${expense.category || 'Uncategorised'} · ${PAYMENT_SOURCES[expense.paymentSource] || 'Expense'} · ${memberName(usersByUid, expense.createdBy)}`,
        amount: formatPiastres(expense.totalAmount),
        badge: statusPill(expense.status, 'expense'),
      });
    });

    state.payments.forEach((payment) => {
      entries.push({
        createdAt: payment.createdAt,
        icon: 'wallet',
        tone: payment.status === 'verified' ? 'green' : payment.status === 'pending' ? 'amber' : 'red',
        title: `Payment · ${PAYMENT_METHODS[payment.paymentMethod] || 'Other'}`,
        meta: `${memberName(usersByUid, payment.memberId)} · paid ${formatPurchaseDate(payment.paymentDate)}`,
        amount: formatPiastres(payment.amount),
        badge: statusPill(payment.status, 'payment'),
      });
    });

    state.adjustments.forEach((adjustment) => {
      const meta = ADJUSTMENT_TYPES[adjustment.type];
      entries.push({
        createdAt: adjustment.createdAt,
        icon: adjustment.kind === 'reversal' ? 'undo' : 'refreshCircle',
        tone: adjustment.kind === 'reversal' ? 'amber' : adjustment.kind === 'manual' ? 'blue' : 'violet',
        title: `Adjustment · ${meta?.shortLabel || 'Ledger'}`,
        meta: `${memberName(usersByUid, adjustment.memberId)} · ${adjustment.reason || 'No reason recorded'}`,
        amount: formatSigned(adjustment.amount),
        badge: statusPill(adjustment.kind, 'adjustment'),
      });
    });

    entries.sort((a, b) => (toDate(b.createdAt)?.getTime() || 0) - (toDate(a.createdAt)?.getTime() || 0));
    const visible = entries.slice(0, 8);

    if (visible.length === 0) {
      recentActivity.innerHTML = emptyStateHtml({
        iconName: 'receipt',
        title: 'No transactions yet',
        message: 'Submitted expenses, recorded payments, and ledger adjustments will appear here as they happen.',
      });
      return;
    }

    recentActivity.innerHTML = visible
      .map(
        (entry) => `
        <div class="activity-row">
          <span class="activity-icon tone-${entry.tone}">${icon(entry.icon, 18)}</span>
          <div class="activity-copy">
            <p class="activity-title">${escapeHtml(entry.title)}</p>
            <p class="activity-meta">${escapeHtml(entry.meta)}</p>
          </div>
          <div class="activity-amount">
            <strong>${escapeHtml(entry.amount)}</strong>
            <span>${entry.badge} &nbsp;${escapeHtml(formatRelative(entry.createdAt))}</span>
          </div>
        </div>
      `
      )
      .join('');
  }

  function renderAttention(f) {
    if (!attentionPanel) return;
    const usersByUid = new Map(state.users.map((u) => [u.uid, u]));
    const items = [];

    if (profile.role === 'admin') {
      if (f.pendingExpenses > 0) {
        items.push(`
          <a class="notice-item is-actionable" href="approvals.html?tab=expenses">
            <span class="notice-icon">${icon('receipt', 17)}</span>
            <span class="notice-copy">
              <span class="notice-title">${plural(f.pendingExpenses, 'expense')} awaiting review</span>
              <span class="notice-text">${escapeHtml(formatPiastres(f.pendingExpenseTotal))} is excluded from balances until you approve or reject each submitted expense.</span>
            </span>
            <span class="notice-count">${f.pendingExpenses}</span>
          </a>
        `);
      }
      if (f.pendingPayments > 0) {
        items.push(`
          <a class="notice-item is-actionable" href="approvals.html?tab=payments">
            <span class="notice-icon">${icon('wallet', 17)}</span>
            <span class="notice-copy">
              <span class="notice-title">${plural(f.pendingPayments, 'payment')} awaiting verification</span>
              <span class="notice-text">${escapeHtml(formatPiastres(f.pendingPaymentTotal))} in seat-holder payments needs proof verification before it reduces balances.</span>
            </span>
            <span class="notice-count">${f.pendingPayments}</span>
          </a>
        `);
      }
      if (!f.rosterComplete) {
        items.push(`
          <a class="notice-item" href="members.html">
            <span class="notice-icon">${icon('users', 17)}</span>
            <span class="notice-copy">
              <span class="notice-title">Roster needs attention</span>
              <span class="notice-text">${f.activeMemberCount} active seat holders across ${f.memberRows.length} seats. The administrator can occupy one of the ten seats.</span>
            </span>
          </a>
        `);
      }
      if (items.length === 0) {
        attentionPanel.innerHTML = `
          <div class="empty-state" style="padding: 16px 8px 10px;">
            <span class="empty-state-icon" style="background: var(--green-bg); color: var(--green);">${icon('checkCircle', 24)}</span>
            <h3>All caught up</h3>
            <p>No pending expense reviews or payment verifications. The ledger is fully reconciled.</p>
          </div>
        `;
        return;
      }
      attentionPanel.innerHTML = `<div class="notice-list">${items.join('')}</div>`;
      return;
    }

    // Team member notifications: own pending items and recent decisions.
    const ownPendingExpenses = state.expenses.filter(
      (e) => e.createdBy === profile.uid && e.status === 'pending'
    );
    const ownPendingPayments = state.payments.filter(
      (p) => p.memberId === profile.uid && p.status === 'pending'
    );

    if (ownPendingExpenses.length > 0) {
      const total = ownPendingExpenses.reduce((sum, e) => sum + (Number.isInteger(e.totalAmount) ? e.totalAmount : 0), 0);
      items.push(`
        <a class="notice-item" href="expenses.html">
          <span class="notice-icon">${icon('clock', 17)}</span>
          <span class="notice-copy">
            <span class="notice-title">${plural(ownPendingExpenses.length, 'expense')} waiting for approval</span>
            <span class="notice-text">${escapeHtml(formatPiastres(total))} will count once an administrator approves ${ownPendingExpenses.length === 1 ? 'it' : 'them'}.</span>
          </span>
        </a>
      `);
    }
    if (ownPendingPayments.length > 0) {
      const total = ownPendingPayments.reduce((sum, p) => sum + (Number.isInteger(p.amount) ? p.amount : 0), 0);
      items.push(`
        <a class="notice-item" href="payments.html">
          <span class="notice-icon">${icon('clock', 17)}</span>
          <span class="notice-copy">
            <span class="notice-title">${plural(ownPendingPayments.length, 'payment')} awaiting verification</span>
            <span class="notice-text">${escapeHtml(formatPiastres(total))} is pending proof verification.</span>
          </span>
        </a>
      `);
    }

    const decisions = [
      ...state.expenses
        .filter((e) => e.createdBy === profile.uid && (e.status === 'approved' || e.status === 'rejected') && e.reviewedAt)
        .map((e) => ({
          kind: 'expense',
          status: e.status,
          label: e.supplier || 'Expense',
          amount: e.totalAmount,
          reviewedAt: e.reviewedAt,
          note: e.reviewNote || '',
        })),
      ...state.payments
        .filter((p) => p.memberId === profile.uid && (p.status === 'verified' || p.status === 'rejected') && p.reviewedAt)
        .map((p) => ({
          kind: 'payment',
          status: p.status,
          label: `${PAYMENT_METHODS[p.paymentMethod] || 'Payment'} payment`,
          amount: p.amount,
          reviewedAt: p.reviewedAt,
          note: p.reviewNote || '',
        })),
    ]
      .sort((a, b) => (toDate(b.reviewedAt)?.getTime() || 0) - (toDate(a.reviewedAt)?.getTime() || 0))
      .slice(0, 3);

    decisions.forEach((decision) => {
      const positive = decision.status === 'approved' || decision.status === 'verified';
      const verb = decision.status === 'verified' ? 'verified' : decision.status;
      items.push(`
        <a class="notice-item" href="${decision.kind === 'expense' ? 'expenses.html' : 'payments.html'}">
          <span class="notice-icon ${positive ? 'tone-green' : 'tone-red'}">${icon(positive ? 'checkCircle' : 'xCircle', 17)}</span>
          <span class="notice-copy">
            <span class="notice-title">${escapeHtml(decision.label)} was ${verb}</span>
            <span class="notice-text">${escapeHtml(formatPiastres(decision.amount))} · ${escapeHtml(formatDate(decision.reviewedAt))}${decision.note ? ` · ${escapeHtml(decision.note)}` : ''}</span>
          </span>
        </a>
      `);
    });

    if (items.length === 0) {
      attentionPanel.innerHTML = `
        <div class="empty-state" style="padding: 16px 8px 10px;">
          <span class="empty-state-icon">${icon('info', 24)}</span>
          <h3>No notifications</h3>
          <p>Updates about your submitted expenses and payments will appear here.</p>
        </div>
      `;
      return;
    }
    attentionPanel.innerHTML = `<div class="notice-list">${items.join('')}</div>`;
  }

  function renderPosition(f) {
    if (!positionCard || !positionPanel) return;
    // The administrator holds one of the ten financial seats exactly like a
    // member, so this personal card is rendered for both roles.
    const row = f.memberRows.find((item) => item.memberId === profile.uid);
    const roleBadge = profile.role === 'admin'
      ? '<span class="badge badge-violet no-dot">Administrator</span> '
      : '';
    positionCard.hidden = false;

    if (!row) {
      if (positionStatus) positionStatus.innerHTML = roleBadge;
      positionPanel.style.gridTemplateColumns = '1fr';
      positionPanel.innerHTML = `<p class="muted small">${profile.role === 'admin'
        ? 'Your administrator account does not hold one of the ten financial seats yet. Open the team directory to assign your own seat — your role and permissions stay unchanged.'
        : 'Your account does not hold one of the ten financial seats yet. Ask an administrator to assign your seat.'}</p>`;
      return;
    }

    if (positionStatus) {
      positionStatus.innerHTML = `${roleBadge}${statusPill(row.status, 'balance')}`;
    }
    positionPanel.style.gridTemplateColumns = '';
    const balanceClass = row.balance > 0 ? 'text-amber' : row.balance < 0 ? 'text-success' : '';
    const pendingNote = row.pendingPayments > 0
      ? `<p class="helper-note" style="grid-column: 1 / -1;">${icon('clock', 15)}<span>${escapeHtml(formatPiastres(row.pendingPayments))} in payments is awaiting verification and is not counted yet.</span></p>`
      : '';
    positionPanel.innerHTML = `
      <div class="mini-stat">
        <span>Total share</span>
        <strong>${escapeHtml(formatPiastres(row.share))}</strong>
      </div>
      <div class="mini-stat">
        <span>Total paid</span>
        <strong>${escapeHtml(formatPiastres(row.payments))}</strong>
      </div>
      <div class="mini-stat">
        <span>Personal advances</span>
        <strong>${escapeHtml(formatPiastres(row.advances))}</strong>
      </div>
      <div class="mini-stat">
        <span>Remaining amount due</span>
        <strong class="${balanceClass}">${escapeHtml(formatPiastres(row.balance))}</strong>
      </div>
      <div class="mini-stat">
        <span>Credit adjustments</span>
        <strong>${escapeHtml(formatSigned(row.creditAdjustments))}</strong>
      </div>
      <div class="mini-stat">
        <span>Financial seat</span>
        <strong>#${escapeHtml(String(row.memberNumber))}</strong>
      </div>
      <p class="helper-note" style="grid-column: 1 / -1;">${icon('info', 15)}<span>Remaining amount due = total share − total paid − personal advances − credit adjustments. Only approved expenses and verified payments count.</span></p>
      ${pendingNote}
    `;
  }

  function renderProgress(f) {
    if (!progressPanel) return;
    const rawPct = f.totalExpenses > 0 ? (f.totalVerifiedPayments / f.totalExpenses) * 100 : 0;
    const widthPct = Math.max(0, Math.min(100, rawPct));
    const labelPct = f.totalExpenses > 0 ? `${Math.round(rawPct)}%` : '—';
    progressPanel.innerHTML = `
      <div class="meter-legend">
        <span>Collected through verified payments</span>
        <strong>${escapeHtml(labelPct)}</strong>
      </div>
      <div class="meter" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(widthPct)}" aria-label="Share of project expenses collected">
        <div class="meter-fill ${widthPct < 50 ? 'meter-amber' : ''}" style="width: ${widthPct}%;"></div>
      </div>
      <div class="meter-rows">
        <div class="meter-row"><span>Total approved project expenses</span><strong>${escapeHtml(formatPiastres(f.totalExpenses))}</strong></div>
        <div class="meter-row"><span>Verified payments received</span><strong>${escapeHtml(formatPiastres(f.totalVerifiedPayments))}</strong></div>
        <div class="meter-row"><span>Outstanding from seat holders</span><strong>${escapeHtml(formatPiastres(f.outstandingAmount))}</strong></div>
        <div class="meter-row"><span>Reimbursements due to seat holders</span><strong>${escapeHtml(formatPiastres(f.reimbursementCredits))}</strong></div>
        <div class="meter-row"><span>Net ledger balance</span><strong>${escapeHtml(formatPiastres(f.netBalance))}</strong></div>
      </div>
      ${f.projectAdjustments !== 0 ? `<p class="helper-note" style="margin-top: 13px;">${icon('info', 15)}<span>Total project expenses include ${escapeHtml(formatSigned(f.projectAdjustments))} of posted project-total adjustments.</span></p>` : ''}
    `;
  }

  function renderQuickActions() {
    if (!quickActions) return;
    const actions =
      profile.role === 'admin'
        ? [
            { href: 'expenses.html?action=new', icon: 'receipt', label: 'Add expense' },
            { href: 'invoice-scan.html', icon: 'scan', label: 'Scan invoice' },
            { href: 'payments.html?action=new', icon: 'wallet', label: 'Record payment' },
            { href: 'approvals.html', icon: 'shield', label: 'Review approvals' },
            { href: 'approvals.html?tab=adjustments', icon: 'refreshCircle', label: 'Post adjustment' },
            { href: 'members.html', icon: 'users', label: 'Manage members' },
            { href: 'approvals.html?tab=audit', icon: 'file', label: 'Audit log' },
            { href: 'expenses.html', icon: 'receipt', label: 'All expenses' },
            { href: 'payments.html', icon: 'wallet', label: 'All payments' },
          ]
        : [
            { href: 'invoice-scan.html', icon: 'scan', label: 'Scan invoice' },
            { href: 'expenses.html?action=new', icon: 'receipt', label: 'Submit expense' },
            { href: 'payments.html?action=new', icon: 'wallet', label: 'Record payment' },
            { href: 'members.html', icon: 'users', label: 'Team directory' },
          ];
    quickActions.innerHTML = actions
      .map(
        (action) => `
        <a class="quick-action" href="${action.href}">
          ${icon(action.icon, 17)}<span>${escapeHtml(action.label)}</span>
        </a>
      `
      )
      .join('');
  }

  function renderAll() {
    if (state.users === null || state.expenses === null || state.payments === null || state.adjustments === null) {
      return;
    }
    const f = calculateFinancials({
      expenses: state.expenses,
      payments: state.payments,
      adjustments: state.adjustments,
      members: state.users,
    });
    renderHeaderActions(f);
    renderNotices(f);
    renderKpis(f);
    renderMemberBalances(f);
    renderRecentActivity();
    renderAttention(f);
    renderPosition(f);
    renderProgress(f);
    if (!listenersBound) {
      renderQuickActions();
      listenersBound = true;
    }
    if (profile.role === 'admin') {
      updateApprovalsBadge(f.pendingExpenses + f.pendingPayments);
    }
  }

  updateProjectLine();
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
    subscribeProjectSettings((settings) => {
      state.settings = { ...DEFAULT_SETTINGS, ...(settings || {}) };
      updateProjectLine();
      if (state.users !== null) renderAll();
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
    },
    { once: true }
  );
});

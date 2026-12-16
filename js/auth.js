/**
 * Authentication, route protection and shared application shell.
 *
 * Firebase mode uses Firebase Authentication + the users/{uid} membership
 * document. Demo mode mirrors the same flow against browser storage.
 * In both modes an active membership document is required before any page
 * content is revealed, and Firestore/Storage Rules enforce the same on reads
 * and writes.
 */

import {
  onAuthStateChanged,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import { doc, getDoc } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';

import {
  firebaseAuthInstance as auth,
  firebaseDbInstance as db,
  isDemoMode,
  runtime,
} from './firebase-config.js';
import {
  DEMO_ACCOUNTS,
  DEMO_CREDENTIALS,
  demoBackend,
} from './demo-backend.js';
import {
  PAGES,
  canAccessPage,
  getNavSections,
  isActiveProfile,
  roleLabel,
} from './permissions.js';
import {
  DATA_RUNTIME,
  friendlyFirebaseError,
  getProjectSettings,
  resetDemoData,
  subscribeAdjustments,
  subscribeExpenses,
  subscribePayments,
  subscribeUsers,
  updateOwnProfile,
  updateProjectSettings,
} from './database.js';
import {
  avatarHtml,
  closeDialog,
  confirmDialog,
  escapeHtml,
  formatDate,
  formatDateTime,
  formatLongDate,
  getQueryParam,
  icon,
  openDialog,
  setButtonLoading,
  statusPill,
  toast,
} from './ui.js';
import { calculateFinancials, formatPiastres, parsePiastres } from './calculations.js';

// ---------------------------------------------------------------------------
// Session helpers
// ---------------------------------------------------------------------------

let initialAuthPromise = null;

function waitForInitialAuthUser() {
  if (initialAuthPromise) return initialAuthPromise;
  initialAuthPromise = new Promise((resolve, reject) => {
    let settled = false;
    let unsubscribe = null;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        unsubscribe?.();
      } catch {
        // ignore
      }
      const error = new Error('Authentication is taking too long. Check your connection and try again.');
      error.code = 'app/auth-timeout';
      reject(error);
    }, 15000);
    unsubscribe = onAuthStateChanged(
      auth,
      (user) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(user);
      },
      (error) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        reject(error);
      }
    );
  });
  return initialAuthPromise;
}

async function fetchOwnProfile(uid) {
  const snapshot = await getDoc(doc(db, 'users', uid));
  if (!snapshot.exists()) return null;
  const data = snapshot.data();
  return { ...data, uid: data.uid || snapshot.id };
}

/** Returns the current session even if the membership document is inactive. */
export async function getCurrentSession() {
  if (runtime.mode === 'config-error') return null;
  if (isDemoMode) return demoBackend.getSessionUser();
  if (runtime.mode !== 'firebase') return null;
  try {
    const user = await waitForInitialAuthUser();
    if (!user) return null;
    const profile = await fetchOwnProfile(user.uid);
    return { uid: user.uid, email: user.email || profile?.email || '', profile };
  } catch (error) {
    throw new Error(friendlyFirebaseError(error, 'Could not verify your session.'));
  }
}

/** Returns a session only when the linked membership document is active. */
export async function resolveActiveSession() {
  const session = await getCurrentSession();
  if (!session) return null;
  if (!isActiveProfile(session.profile)) return null;
  return session;
}

const LOGIN_ERROR_MESSAGES = {
  'auth/invalid-credential': 'Incorrect email or password.',
  'auth/invalid-email': 'Enter a valid email address.',
  'auth/user-not-found': 'Incorrect email or password.',
  'auth/wrong-password': 'Incorrect email or password.',
  'auth/missing-password': 'Enter your password.',
  'auth/too-many-requests': 'Too many attempts. Wait a moment and try again.',
  'auth/user-disabled': 'This account has been disabled by an administrator.',
  'auth/network-request-failed': 'Cannot reach Firebase Authentication. Check your internet connection.',
  'app/inactive': 'This account is inactive. Contact your team administrator.',
  'app/no-profile': 'No membership profile is linked to this account. Contact your team administrator.',
};

function normalizeLoginError(error) {
  const code = error?.code || '';
  const message =
    LOGIN_ERROR_MESSAGES[code] ||
    error?.message ||
    'Sign in failed. Please try again.';
  const friendly = new Error(message);
  friendly.code = code;
  return friendly;
}

export async function login(email, password) {
  if (runtime.mode === 'config-error') throw new Error(runtime.configError);
  const cleanEmail = String(email ?? '').trim();
  const cleanPassword = String(password ?? '');
  if (!cleanEmail || !cleanPassword) {
    const error = new Error('Enter your email and password.');
    error.code = 'app/missing-fields';
    throw error;
  }

  if (isDemoMode) {
    try {
      return demoBackend.login(cleanEmail, cleanPassword);
    } catch (error) {
      throw normalizeLoginError(error);
    }
  }

  if (runtime.mode !== 'firebase') {
    throw new Error('Application mode is not configured correctly.');
  }

  try {
    const credential = await signInWithEmailAndPassword(auth, cleanEmail, cleanPassword);
    let profile;
    try {
      profile = await fetchOwnProfile(credential.user.uid);
    } catch (error) {
      await signOut(auth).catch(() => {});
      throw new Error(friendlyFirebaseError(error, 'Could not verify your membership profile.'));
    }
    if (!profile) {
      await signOut(auth).catch(() => {});
      const error = new Error(LOGIN_ERROR_MESSAGES['app/no-profile']);
      error.code = 'app/no-profile';
      throw error;
    }
    if (!isActiveProfile(profile)) {
      await signOut(auth).catch(() => {});
      const error = new Error(LOGIN_ERROR_MESSAGES['app/inactive']);
      error.code = 'app/inactive';
      throw error;
    }
    return { uid: credential.user.uid, email: credential.user.email || cleanEmail, profile };
  } catch (error) {
    if (error?.code === 'app/no-profile' || error?.code === 'app/inactive') {
      throw normalizeLoginError(error);
    }
    if (error?.code === 'auth/user-not-found' || error?.code === 'auth/wrong-password' || error?.code === 'auth/invalid-credential') {
      // Uniform error for all credential failures (avoids account enumeration).
      const generic = new Error(LOGIN_ERROR_MESSAGES['auth/invalid-credential']);
      generic.code = 'auth/invalid-credential';
      throw generic;
    }
    if (String(error?.message || '').startsWith('Could not verify')) throw normalizeLoginError(error);
    if (String(error?.message || '').includes('Permission denied') || String(error?.message || '').includes('Firebase is not fully')) {
      throw normalizeLoginError(error);
    }
    throw normalizeLoginError(error);
  }
}

export async function logout() {
  if (isDemoMode) {
    demoBackend.logout();
    return;
  }
  if (runtime.mode === 'firebase') {
    await signOut(auth);
  }
}

export async function requestPasswordReset(email) {
  const cleanEmail = String(email ?? '').trim();
  if (!cleanEmail) throw new Error('Enter your email address first.');
  if (isDemoMode) {
    throw new Error('Password reset is not available in demo mode. Use the demo quick sign-in instead.');
  }
  if (runtime.mode !== 'firebase') throw new Error(runtime.configError || 'Firebase is not configured.');
  try {
    await sendPasswordResetEmail(auth, cleanEmail);
  } catch (error) {
    if (error?.code === 'auth/user-not-found' || error?.code === 'auth/invalid-credential') {
      return; // Do not reveal whether an account exists.
    }
    if (error?.code === 'auth/invalid-email') throw new Error('Enter a valid email address.');
    throw new Error(friendlyFirebaseError(error, 'The password reset email could not be sent.'));
  }
}

// ---------------------------------------------------------------------------
// Protected shell
// ---------------------------------------------------------------------------

function setGate(html) {
  const gate = document.getElementById('page-gate');
  if (gate) {
    gate.innerHTML = html;
    gate.hidden = false;
  }
  const content = document.getElementById('page-content');
  if (content) content.hidden = true;
}

function loadingGateHtml(message = 'Checking your session and membership…') {
  return `
    <div class="gate-card gate-loading" role="status" aria-live="polite">
      <span class="spinner spinner-lg" aria-hidden="true"></span>
      <h1 class="gate-title">${escapeHtml(message)}</h1>
      <p class="gate-text">TeamLedger is verifying that your account has an active seat on this workspace.</p>
    </div>
  `;
}

function errorGateHtml({ title, message, iconName = 'alert', retry = true, actionHtml = '' }) {
  return `
    <div class="gate-card" role="alert">
      <span class="gate-icon gate-icon-warn">${icon(iconName, 26)}</span>
      <h1 class="gate-title">${escapeHtml(title)}</h1>
      <p class="gate-text">${escapeHtml(message)}</p>
      <div class="gate-actions">
        ${actionHtml}
        ${retry ? `<button type="button" class="btn btn-primary" onclick="window.location.reload()">${icon('refresh', 16)}<span>Try again</span></button>` : ''}
        <a class="btn btn-secondary" href="login.html">Back to sign in</a>
      </div>
    </div>
  `;
}

function buildSidebarHtml(profile, activePage) {
  const sections = getNavSections(profile);
  const navigation = sections
    .map(
      (section) => `
        <div class="nav-section">
          <p class="nav-label">${escapeHtml(section.label)}</p>
          <div class="nav-list">
            ${section.items
              .map((item) => {
                const active = item.id === activePage;
                const badge =
                  item.badgeKey === 'approvals'
                    ? `<span class="nav-badge" id="nav-approvals-badge" hidden></span>`
                    : '';
                return `
                  <a class="nav-link ${active ? 'is-active' : ''}" href="${item.href}" ${active ? 'aria-current="page"' : ''}>
                    <span class="nav-icon">${icon(item.icon, 19)}</span>
                    <span class="nav-text">${escapeHtml(item.label)}</span>
                    ${badge}
                  </a>
                `;
              })
              .join('')}
          </div>
        </div>
      `
    )
    .join('');

  return `
    <aside class="sidebar" id="app-sidebar" aria-label="Main navigation">
      <div class="sidebar-top">
        <a class="brand" href="dashboard.html" aria-label="TeamLedger dashboard">
          <img src="assets/favicon.svg" width="36" height="36" alt="" class="brand-mark" />
          <span class="brand-copy">
            <span class="brand-name">TeamLedger</span>
            <span class="brand-sub">Expense workspace</span>
          </span>
        </a>
        <button type="button" class="icon-btn sidebar-close" id="sidebar-close" aria-label="Close navigation">
          ${icon('x', 18)}
        </button>
      </div>
      <nav class="sidebar-nav" aria-label="Workspace">
        ${navigation}
      </nav>
      <div class="sidebar-foot">
        <div class="sidebar-user">
          <a class="sidebar-user-link" href="profile.html" aria-label="Open profile">
            <span id="sidebar-user-avatar">${avatarHtml(profile.displayName || profile.email, profile.uid, 'sm')}</span>
            <span class="sidebar-user-copy">
              <span class="sidebar-user-name" id="sidebar-user-name">${escapeHtml(profile.displayName || profile.email || 'Account')}</span>
              <span class="sidebar-user-role">${escapeHtml(roleLabel(profile.role))}</span>
            </span>
          </a>
          <button type="button" class="sidebar-logout" id="sidebar-logout" aria-label="Sign out" title="Sign out">
            ${icon('logout', 18)}
          </button>
        </div>
      </div>
    </aside>
  `;
}

function buildTopbarHtml(profile, pageTitle) {
  const modeChip = isDemoMode
    ? `<span class="mode-chip mode-chip-demo" title="Data stays in this browser only">Demo</span>`
    : `<span class="mode-chip mode-chip-live" title="Connected to Firebase">Firebase</span>`;
  return `
    <div class="topbar-left">
      <button type="button" class="icon-btn topbar-menu" id="mobile-menu-btn" aria-label="Open navigation" aria-controls="app-sidebar" aria-expanded="false">
        ${icon('menu', 20)}
      </button>
      <p class="breadcrumb"><span>Workspace</span><span class="breadcrumb-sep">/</span><strong>${escapeHtml(pageTitle)}</strong></p>
    </div>
    <div class="topbar-right">
      <span class="topbar-date">${escapeHtml(formatLongDate())}</span>
      ${modeChip}
    </div>
  `;
}

function updateSidebarProfile(profile) {
  const nameEl = document.getElementById('sidebar-user-name');
  const avatarEl = document.getElementById('sidebar-user-avatar');
  if (nameEl) nameEl.textContent = profile.displayName || profile.email || 'Account';
  if (avatarEl) avatarEl.innerHTML = avatarHtml(profile.displayName || profile.email, profile.uid, 'sm');
}

export function updateApprovalsBadge(count) {
  const badge = document.getElementById('nav-approvals-badge');
  if (!badge) return;
  const numeric = Number(count) || 0;
  if (numeric > 0) {
    badge.textContent = numeric > 99 ? '99+' : String(numeric);
    badge.hidden = false;
  } else {
    badge.hidden = true;
  }
}

function bindShellInteractions(profile) {
  const shell = document.getElementById('app-shell');
  const backdrop = document.getElementById('sidebar-backdrop');
  const menuButton = document.getElementById('mobile-menu-btn');
  const closeButton = document.getElementById('sidebar-close');

  const setOpen = (open) => {
    shell?.classList.toggle('nav-open', open);
    document.body.classList.toggle('nav-open', open);
    menuButton?.setAttribute('aria-expanded', String(open));
    backdrop?.setAttribute('aria-hidden', String(!open));
  };

  menuButton?.addEventListener('click', () => setOpen(!shell?.classList.contains('nav-open')));
  closeButton?.addEventListener('click', () => setOpen(false));
  backdrop?.addEventListener('click', () => setOpen(false));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && shell?.classList.contains('nav-open')) setOpen(false);
  });
  window.addEventListener('resize', () => {
    if (window.innerWidth > 1024) setOpen(false);
  });
  document.querySelectorAll('.sidebar-nav a').forEach((link) => {
    link.addEventListener('click', () => setOpen(false));
  });

  const logoutButton = document.getElementById('sidebar-logout');
  logoutButton?.addEventListener('click', async () => {
    if (logoutButton.disabled) return;
    logoutButton.disabled = true;
    try {
      await logout();
    } catch (error) {
      console.error('Sign out failed', error);
    }
    window.location.replace('login.html?reason=signed-out');
  });
}

/**
 * Guard a protected page, build the shell, and return the active session.
 * Returns null if the page is redirecting or access is denied.
 */
export async function initProtectedPage({ page, allowRoles = null } = {}) {
  const pageMeta = PAGES[page] || { title: 'Workspace', roles: [] };
  const allowedRoles = allowRoles || pageMeta.roles;
  setGate(loadingGateHtml());

  if (runtime.mode === 'config-error') {
    setGate(
      errorGateHtml({
        title: 'Firebase configuration required',
        message: runtime.configError,
        iconName: 'settings',
        retry: true,
      })
    );
    return null;
  }

  let session;
  try {
    session = await getCurrentSession();
  } catch (error) {
    setGate(
      errorGateHtml({
        title: 'Could not verify your session',
        message: error.message || 'Check your internet connection and try again.',
        iconName: 'alert',
        retry: true,
      })
    );
    return null;
  }

  if (!session) {
    window.location.replace('login.html');
    return null;
  }

  if (!session.profile) {
    await logout().catch(() => {});
    window.location.replace('login.html?reason=no-profile');
    return null;
  }

  if (!isActiveProfile(session.profile)) {
    await logout().catch(() => {});
    window.location.replace('login.html?reason=inactive');
    return null;
  }

  const profile = session.profile;
  const sidebarRoot = document.getElementById('sidebar-root');
  const topbarRoot = document.getElementById('topbar-root');
  const bannerRoot = document.getElementById('mode-banner-root');
  const shell = document.getElementById('app-shell');
  const gate = document.getElementById('page-gate');
  const content = document.getElementById('page-content');

  if (!sidebarRoot || !topbarRoot || !content || !shell) {
    console.error('Protected page shell markup is missing.');
    return null;
  }

  sidebarRoot.innerHTML = buildSidebarHtml(profile, page);
  topbarRoot.innerHTML = buildTopbarHtml(profile, pageMeta.title);

  if (bannerRoot) {
    bannerRoot.innerHTML = isDemoMode
      ? `
        <div class="demo-banner" role="note">
          <span class="demo-banner-icon">${icon('info', 17)}</span>
          <p><strong>Local demo mode.</strong> Firebase is not connected — records and uploaded files stay in this browser only.
            <a href="index.html#setup">Setup guide</a>
          </p>
        </div>
      `
      : '';
  }

  if (!document.getElementById('sidebar-backdrop')) {
    const backdrop = document.createElement('button');
    backdrop.type = 'button';
    backdrop.id = 'sidebar-backdrop';
    backdrop.className = 'sidebar-backdrop';
    backdrop.setAttribute('aria-label', 'Close navigation');
    backdrop.setAttribute('tabindex', '-1');
    backdrop.setAttribute('aria-hidden', 'true');
    shell.appendChild(backdrop);
  }

  shell.classList.add('is-ready');
  shell.setAttribute('aria-busy', 'false');
  bindShellInteractions(profile);

  if (page !== 'profile') {
    updateSidebarProfile(profile);
  }

  if (!allowedRoles.includes(profile.role) || !canAccessPage(profile, page)) {
    const memberTryingAdmin = page === 'approvals';
    setGate(
      errorGateHtml({
        title: 'Access restricted',
        iconName: 'lock',
        retry: false,
        message: memberTryingAdmin
          ? 'Approvals, adjustments, and audit logs are restricted to administrators. Members can submit expenses, submit payments, and track their balance from the workspace pages.'
          : 'Invoice scanning and expense submission are available to active team members. Administrators review submitted expenses from the Approvals page.',
        actionHtml:
          page === 'approvals'
            ? `<a class="btn btn-primary" href="dashboard.html">Back to dashboard</a>`
            : `<a class="btn btn-primary" href="approvals.html">Open approvals</a>`,
      })
    );
    return null;
  }

  if (gate) gate.hidden = true;
  if (gate) gate.innerHTML = '';
  content.hidden = false;

  return {
    ...session,
    profile,
    isDemo: isDemoMode,
    mode: runtime.mode,
  };
}

// ---------------------------------------------------------------------------
// Login page
// ---------------------------------------------------------------------------

const LOGIN_REASON_MESSAGES = {
  inactive: 'This account is inactive. Contact your team administrator to restore access.',
  'no-profile': 'No membership profile is linked to that account. Contact your team administrator.',
  'signed-out': 'You have been signed out.',
  'session-expired': 'Your session expired. Sign in again to continue.',
};

function setLoginMessage(element, message) {
  if (!element) return;
  if (!message) {
    element.hidden = true;
    element.textContent = '';
  } else {
    element.hidden = false;
    element.textContent = message;
  }
}

function setLoginFormDisabled(form, disabled) {
  form.querySelectorAll('input, button').forEach((control) => {
    control.disabled = disabled;
  });
}

/** Initialise login.html. */
export async function initLoginPage() {
  const form = document.getElementById('login-form');
  if (!form) return;
  const emailInput = document.getElementById('login-email');
  const passwordInput = document.getElementById('login-password');
  const errorBox = document.getElementById('login-error');
  const infoBox = document.getElementById('login-info');
  const submitButton = document.getElementById('login-submit');
  const forgotButton = document.getElementById('forgot-password-btn');
  const toggleButton = document.getElementById('toggle-password');
  const demoPanel = document.getElementById('demo-panel');
  const demoEmailLabel = document.getElementById('demo-admin-email');
  const demoPasswordLabel = document.getElementById('demo-password-label');
  const demoMemberLabel = document.getElementById('demo-member-email');
  const modeNote = document.getElementById('login-mode-note');

  const reason = getQueryParam('reason');
  if (reason && LOGIN_REASON_MESSAGES[reason]) {
    setLoginMessage(infoBox, LOGIN_REASON_MESSAGES[reason]);
  }

  if (runtime.mode === 'config-error') {
    setLoginMessage(errorBox, runtime.configError);
    setLoginFormDisabled(form, true);
    return;
  }

  if (isDemoMode) {
    if (demoPanel) demoPanel.hidden = false;
    if (demoEmailLabel) demoEmailLabel.textContent = DEMO_CREDENTIALS.adminEmail;
    if (demoMemberLabel) demoMemberLabel.textContent = DEMO_CREDENTIALS.memberEmail;
    if (demoPasswordLabel) demoPasswordLabel.textContent = DEMO_CREDENTIALS.password;
    if (modeNote) {
      modeNote.hidden = false;
      modeNote.innerHTML = `${icon('info', 16)}<span>Firebase is not configured yet, so this deployment is running in a clearly labelled local demo. Data stays in this browser.</span>`;
    }
  } else {
    if (demoPanel) demoPanel.hidden = true;
  }

  // If a valid session already exists, go straight to the dashboard.
  try {
    const existing = await getCurrentSession();
    if (existing) {
      if (isActiveProfile(existing.profile)) {
        window.location.replace('dashboard.html');
        return;
      }
      await logout().catch(() => {});
      if (existing.profile && existing.profile.active === false) {
        setLoginMessage(infoBox, LOGIN_REASON_MESSAGES.inactive);
      } else if (!existing.profile) {
        setLoginMessage(infoBox, LOGIN_REASON_MESSAGES['no-profile']);
      }
    }
  } catch (error) {
    // Stay on the login page so the user can retry signing in.
    console.warn('Existing session check failed', error);
  }

  toggleButton?.addEventListener('click', () => {
    const showing = passwordInput.type === 'text';
    passwordInput.type = showing ? 'password' : 'text';
    toggleButton.textContent = showing ? 'Show' : 'Hide';
    toggleButton.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
    passwordInput.focus();
  });

  let busy = false;
  const performLogin = async (email, password) => {
    if (busy) return;
    busy = true;
    setLoginMessage(errorBox, '');
    setLoginMessage(infoBox, '');
    setButtonLoading(submitButton, true, 'Signing in…');
    try {
      await login(email, password);
      window.location.replace('dashboard.html');
    } catch (error) {
      setLoginMessage(errorBox, error.message || 'Sign in failed. Please try again.');
      setButtonLoading(submitButton, false);
      busy = false;
      passwordInput.focus();
      passwordInput.select();
    }
  };

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const email = emailInput.value.trim();
    const password = passwordInput.value;
    if (!email || !password) {
      setLoginMessage(errorBox, 'Enter your email and password.');
      (!email ? emailInput : passwordInput).focus();
      return;
    }
    performLogin(email, password);
  });

  forgotButton?.addEventListener('click', async () => {
    setLoginMessage(errorBox, '');
    setLoginMessage(infoBox, '');
    const email = emailInput.value.trim();
    if (!email) {
      setLoginMessage(errorBox, 'Enter your email address first, then choose “Forgot password”.');
      emailInput.focus();
      return;
    }
    if (isDemoMode) {
      setLoginMessage(infoBox, 'Password reset is not available in local demo mode. Use the demo credentials shown on this page.');
      return;
    }
    forgotButton.disabled = true;
    try {
      await requestPasswordReset(email);
      setLoginMessage(infoBox, 'If an account exists for that email, Firebase has sent a password reset link. Check your inbox and spam folder.');
    } catch (error) {
      setLoginMessage(errorBox, error.message || 'The password reset email could not be sent.');
    } finally {
      forgotButton.disabled = false;
    }
  });

  if (isDemoMode && demoPanel) {
    demoPanel.querySelectorAll('[data-demo-login]').forEach((button) => {
      button.addEventListener('click', () => {
        const type = button.dataset.demoLogin;
        const email = type === 'admin' ? DEMO_CREDENTIALS.adminEmail : DEMO_CREDENTIALS.memberEmail;
        emailInput.value = email;
        passwordInput.value = DEMO_CREDENTIALS.password;
        performLogin(email, DEMO_CREDENTIALS.password);
      });
    });
  }
}

// ---------------------------------------------------------------------------
// Landing page
// ---------------------------------------------------------------------------

/** Initialise index.html: auth-aware call to action and mode notice. */
export async function initLandingPage() {
  document.querySelectorAll('[data-current-year]').forEach((el) => {
    el.textContent = String(new Date().getFullYear());
  });

  const modeNotes = document.querySelectorAll('[data-landing-mode-note]');
  modeNotes.forEach((note) => {
    if (isDemoMode) {
      note.hidden = false;
      note.innerHTML = `${icon('info', 17)}<span><strong>Preview mode:</strong> Firebase is not connected on this deployment yet. The workspace opens in a local demo with sample data so every screen can be explored.</span>`;
    } else if (runtime.mode === 'config-error') {
      note.hidden = false;
      note.innerHTML = `${icon('alert', 17)}<span><strong>Configuration needed:</strong> ${escapeHtml(runtime.configError)}</span>`;
    } else {
      note.hidden = true;
    }
  });

  let session = null;
  try {
    session = await resolveActiveSession();
  } catch (error) {
    console.warn('Could not check session on landing page', error);
  }

  const primaryCtas = document.querySelectorAll('[data-cta="primary"]');
  primaryCtas.forEach((cta) => {
    if (session) {
      cta.setAttribute('href', 'dashboard.html');
      const label = cta.querySelector('[data-cta-label]');
      if (label) label.textContent = 'Open dashboard';
    } else {
      cta.setAttribute('href', 'login.html');
    }
  });
  const navLogin = document.querySelector('[data-nav-login]');
  if (navLogin && session) {
    navLogin.setAttribute('href', 'dashboard.html');
    navLogin.textContent = 'Open dashboard';
  }
}

// ---------------------------------------------------------------------------
// Profile page
// ---------------------------------------------------------------------------

function renderProfileIdentity(profile) {
  const root = document.getElementById('profile-identity');
  if (!root) return;
  root.innerHTML = `
    ${avatarHtml(profile.displayName || profile.email, profile.uid, 'xl')}
    <div class="profile-identity-copy">
      <h2>${escapeHtml(profile.displayName || 'Unnamed user')}</h2>
      <p class="profile-email">${icon('mail', 15)}<span>${escapeHtml(profile.email || '')}</span></p>
      <div class="profile-tags">
        <span class="badge ${profile.role === 'admin' ? 'badge-violet' : 'badge-blue'}">${escapeHtml(roleLabel(profile.role))}</span>
        ${statusPill(profile.active ? 'active' : 'inactive', 'member')}
        ${profile.role === 'member' ? `<span class="badge badge-slate">Seat #${escapeHtml(profile.memberNumber ?? '—')}</span>` : ''}
      </div>
    </div>
  `;
}

function renderFinanceSnapshot(root, profile, data) {
  if (!root) return;
  const financials = calculateFinancials({
    expenses: data.expenses,
    payments: data.payments,
    adjustments: data.adjustments,
    members: data.users,
  });

  if (profile.role === 'admin') {
    root.innerHTML = `
      <div class="profile-finance-grid">
        <div class="finance-stat"><span>Total project expenses</span><strong>${escapeHtml(formatPiastres(financials.totalExpenses))}</strong></div>
        <div class="finance-stat"><span>Outstanding from members</span><strong>${escapeHtml(formatPiastres(financials.outstandingAmount))}</strong></div>
        <div class="finance-stat"><span>Reimbursements due</span><strong>${escapeHtml(formatPiastres(financials.reimbursementCredits))}</strong></div>
      </div>
      <p class="helper-note">${icon('info', 15)}<span>Administrators oversee the workspace and do not hold one of the 10 member shares.</span></p>
    `;
    return;
  }

  const row = financials.memberRows.find((item) => item.memberId === profile.uid);
  if (!row) {
    root.innerHTML = `<p class="muted">No member balance is available yet. Ask an administrator to confirm your member seat.</p>`;
    return;
  }
  const balanceNote =
    row.status === 'owes'
      ? 'This amount is still owed by you.'
      : row.status === 'reimbursement'
        ? 'The project owes you this amount.'
        : 'Your share is fully settled.';
  root.innerHTML = `
    <div class="profile-finance-hero">
      <div>
        <p class="eyebrow">Your remaining balance</p>
        <p class="profile-balance-amount ${row.status === 'reimbursement' ? 'is-credit' : row.status === 'owes' ? 'is-due' : 'is-settled'}">${escapeHtml(formatPiastres(Math.abs(row.balance)))}</p>
        <p class="profile-balance-note">${escapeHtml(balanceNote)}</p>
      </div>
      <div>${statusPill(row.status, 'balance')}</div>
    </div>
    <div class="profile-finance-grid">
      <div class="finance-stat"><span>Required share</span><strong>${escapeHtml(formatPiastres(row.share))}</strong></div>
      <div class="finance-stat"><span>Verified payments</span><strong>${escapeHtml(formatPiastres(row.payments))}</strong></div>
      <div class="finance-stat"><span>Approved personal advances</span><strong>${escapeHtml(formatPiastres(row.advances))}</strong></div>
      <div class="finance-stat"><span>Credit adjustments</span><strong>${escapeHtml(formatPiastres(row.creditAdjustments, { showPlus: true }))}</strong></div>
    </div>
    <p class="helper-note">${icon('info', 15)}<span>Remaining balance = required share − verified payments − approved personal advances − credit adjustments. Only approved expenses and verified payments count.</span></p>
  `;
}

function renderWorkspaceSettings(profile, settings, root, form) {
  if (root) {
    root.innerHTML = `
      <dl class="detail-list">
        <div><dt>Project name</dt><dd>${escapeHtml(settings.projectName || 'Team Expense Ledger')}</dd></div>
        <div><dt>Team size</dt><dd>${escapeHtml(String(settings.teamSize || 10))} equal shares</dd></div>
        <div><dt>Currency</dt><dd>${escapeHtml(settings.currency || 'EGP')} (stored in piastres)</dd></div>
        <div><dt>Last updated</dt><dd>${escapeHtml(settings.updatedAt ? formatDateTime(settings.updatedAt) : 'Default settings')}</dd></div>
      </dl>
    `;
  }
  if (form && profile.role === 'admin') {
    form.hidden = false;
    const input = form.querySelector('input[name="projectName"]');
    if (input) input.value = settings.projectName || '';
  }
}

/** Initialise profile.html. */
export async function initProfilePage() {
  const ctx = await initProtectedPage({ page: 'profile' });
  if (!ctx) return;
  let profile = ctx.profile;

  const renderProfile = () => {
    renderProfileIdentity(profile);
    updateSidebarProfile(profile);
    const nameInput = document.getElementById('profile-display-name');
    const emailInput = document.getElementById('profile-email');
    const roleInput = document.getElementById('profile-role');
    const seatInput = document.getElementById('profile-seat');
    const statusInput = document.getElementById('profile-status');
    if (nameInput) nameInput.value = profile.displayName || '';
    if (emailInput) emailInput.value = profile.email || '';
    if (roleInput) roleInput.value = roleLabel(profile.role);
    if (seatInput) seatInput.value = profile.role === 'admin' ? 'Administrator (no member seat)' : `Seat #${profile.memberNumber ?? '—'}`;
    if (statusInput) statusInput.value = profile.active ? 'Active' : 'Inactive';
    const nameForm = document.getElementById('profile-name-form');
    if (nameForm) nameForm.hidden = false;
    const security = document.getElementById('profile-security');
    if (security) security.hidden = false;
  };
  renderProfile();

  // Display-name update
  const nameForm = document.getElementById('profile-name-form');
  nameForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = document.getElementById('profile-display-name');
    const submit = nameForm.querySelector('button[type="submit"]');
    const displayName = input.value.trim().replace(/\s+/g, ' ');
    if (displayName.length < 2 || displayName.length > 80) {
      toast('Display name must be 2–80 characters.', 'error');
      input.focus();
      return;
    }
    setButtonLoading(submit, true, 'Saving…');
    try {
      const updated = await updateOwnProfile(profile, { displayName });
      profile = { ...profile, displayName: updated.displayName };
      renderProfile();
      toast('Your display name was updated.', 'success');
      input.blur();
    } catch (error) {
      toast(error.message || 'Could not update your profile.', 'error');
    } finally {
      setButtonLoading(submit, false);
    }
  });

  // Password reset
  const resetButton = document.getElementById('profile-reset-password');
  resetButton?.addEventListener('click', async () => {
    if (isDemoMode) {
      toast('Password reset is not available in demo mode. Sign in with the shared demo password instead.', 'info');
      return;
    }
    setButtonLoading(resetButton, true, 'Sending…');
    try {
      await requestPasswordReset(profile.email || ctx.email);
      toast('If the account exists, a password reset link has been sent to your email.', 'success');
    } catch (error) {
      toast(error.message || 'Could not send the reset email.', 'error');
    } finally {
      setButtonLoading(resetButton, false);
    }
  });

  // Workspace settings
  const settingsView = document.getElementById('workspace-settings-view');
  const settingsForm = document.getElementById('project-settings-form');
  let currentSettings = { teamSize: 10, currency: 'EGP', projectName: 'Team Expense Ledger' };
  try {
    currentSettings = await getProjectSettings();
  } catch (error) {
    toast(error.message || 'Could not load project settings.', 'error');
  }
  renderWorkspaceSettings(profile, currentSettings, settingsView, settingsForm);
  settingsForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = settingsForm.querySelector('input[name="projectName"]');
    const submit = settingsForm.querySelector('button[type="submit"]');
    const projectName = input.value.trim().replace(/\s+/g, ' ');
    if (projectName.length < 2 || projectName.length > 80) {
      toast('Project name must be 2–80 characters.', 'error');
      input.focus();
      return;
    }
    if (projectName === (currentSettings.projectName || '')) {
      toast('That is already the project name.', 'info');
      return;
    }
    setButtonLoading(submit, true, 'Saving…');
    try {
      const updated = await updateProjectSettings(profile, { projectName });
      currentSettings = {
        ...currentSettings,
        ...updated,
        updatedAt: new Date(),
      };
      renderWorkspaceSettings(profile, currentSettings, settingsView, settingsForm);
      toast('Project settings saved.', 'success');
    } catch (error) {
      toast(error.message || 'Project settings could not be saved.', 'error');
    } finally {
      setButtonLoading(submit, false);
    }
  });

  // Personal finance snapshot (real-time)
  const financeRoot = document.getElementById('profile-finance');
  if (financeRoot) {
    const state = { users: null, expenses: null, payments: null, adjustments: null };
    const renderIfReady = () => {
      if (Object.values(state).some((value) => value === null)) return;
      renderFinanceSnapshot(financeRoot, profile, state);
    };
    const onError = (error) => {
      financeRoot.innerHTML = `<p class="muted">Balance data is unavailable right now. ${escapeHtml(friendlyFirebaseError(error))}</p>`;
    };
    const unsubscribers = [
      subscribeUsers((rows) => {
        state.users = rows;
        const fresh = rows.find((u) => u.uid === profile.uid);
        if (fresh) {
          profile = { ...profile, ...fresh };
          renderProfileIdentity(profile);
          updateSidebarProfile(profile);
        }
        renderIfReady();
      }, onError),
      subscribeExpenses((rows) => {
        state.expenses = rows;
        renderIfReady();
      }, onError),
      subscribePayments((rows) => {
        state.payments = rows;
        renderIfReady();
      }, onError),
      subscribeAdjustments((rows) => {
        state.adjustments = rows;
        renderIfReady();
      }, onError),
    ];
    window.addEventListener('pagehide', () => unsubscribers.forEach((fn) => fn?.()), { once: true });
  }

  // Demo tools
  const demoPanel = document.getElementById('profile-demo-tools');
  if (demoPanel) demoPanel.hidden = !isDemoMode;
  const resetDemoButton = document.getElementById('reset-demo-data');
  resetDemoButton?.addEventListener('click', async () => {
    const confirmed = await confirmDialog({
      title: 'Reset local demo data?',
      message: 'This restores the sample team, expenses, payments, audit log, and removes files uploaded in demo mode. It only affects this browser.',
      confirmLabel: 'Reset demo',
      tone: 'warning',
    });
    if (!confirmed) return;
    try {
      resetDemoData();
      toast('Demo data restored.', 'success');
      window.setTimeout(() => window.location.reload(), 500);
    } catch (error) {
      toast(error.message || 'Demo data could not be reset.', 'error');
    }
  });

  const logoutButton = document.getElementById('profile-signout');
  logoutButton?.addEventListener('click', async () => {
    await logout().catch(() => {});
    window.location.replace('login.html?reason=signed-out');
  });
}

// ---------------------------------------------------------------------------
// Auto-initialise standalone pages (login, landing, profile)
// ---------------------------------------------------------------------------

if (typeof document !== 'undefined') {
  const standalonePage = document.body?.dataset.page;
  if (standalonePage === 'login') initLoginPage();
  else if (standalonePage === 'landing') initLandingPage();
  else if (standalonePage === 'profile') initProfilePage();
}

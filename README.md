# TeamLedger — Team Expense Manager

A static, client-side **Team Expense Manager** for exactly **10 financial seats: 1 administrator + 9 members**, built with **HTML5, CSS3, vanilla JavaScript (ES modules)**, **Firebase Auth + Firestore**, **Supabase Storage** for private receipts/proofs (using Firebase ID tokens), **Firestore Security Rules**, **Supabase Storage RLS**, and **Tesseract.js** for OCR. Deployable on **GitHub Pages** — no custom backend server required.

---

## ✨ Features

- **Role-based access**: The administrator keeps elevated management and approval permissions while also occupying one of the ten financial seats; the other nine seats belong to members. Both roles can submit expenses and use the financial workflows.
- **Integer-piastre financial engine**: All amounts in EGP piastres (1 EGP = 100 piastres). Every approved expense is split equally across the fixed 10 financial seats (including the administrator's seat) with the first `total % 10` seats receiving +1 piastre, so the shares always add up to the total exactly.
- **Automatic payment amounts**: The "Record payment" form shows the exact Remaining Amount Due (recalculated from the ledger) as a read-only value — participants never type or choose the amount. Submission is disabled when nothing is outstanding, a seat with a payment awaiting verification cannot submit another one, and the data layer re-checks the amount before writing, so overpayments cannot be created silently.
- **OCR invoice scanning**: Camera capture or JPG/PNG/WEBP upload → Tesseract.js (English + Arabic) → structured extraction (store, invoice number, date, line items, totals) → **mandatory human verification** with arithmetic validation (`qty × unit = lineTotal`, `Σlines = subtotal`, `subtotal + tax − discount = total`).
- **Immutable financial records**: Approved expenses/verified payments are never edited. Corrections/reversals append `adjustments` documents. Audit log is append-only.
- **Real-time dashboards**: KPI cards, member balance table, recent transactions, approval notifications via Firestore `onSnapshot` listeners.
- **Professional responsive UI**: Sidebar navigation, summary cards, responsive tables, modals, invoice preview, OCR progress, status badges.
- **Security-first**: Firestore Security Rules protect ledger records; Supabase Storage RLS protects private receipts/proofs; active membership and Firebase-issued identity are required; every participant (including the administrator) submits their own pending expenses and payments; administrators review submissions and manage the project; no file overwrites or deletes.
- **Zero build step**: Runs directly from `file://` or any static host (GitHub Pages, Netlify, Vercel, Firebase Hosting).

---

## 📁 File Structure

```
team-expense-manager/
├── index.html              # Landing page (signed-in → dashboard, else → login)
├── login.html              # Email/password login
├── dashboard.html          # KPIs, member balances, activity, notifications
├── expenses.html           # Expense list, filters, submit expense (+ receipt)
├── payments.html           # Payment list, filters, submit payment (+ proof)
├── members.html            # Admin: member table, edit/deactivate/seat assign
├── invoice-scan.html       # Member: OCR scan → review form → submit
├── approvals.html          # Admin: 4 tabs (Expenses, Payments, Adjustments, Audit)
├── profile.html            # Display name, project name, security
│
├── css/
│   ├── style.css           # Global tokens, layout, components, tables, forms
│   ├── dashboard.css       # Dashboard grid, KPI cards, member balance table
│   └── responsive.css      # Breakpoints ≤1024, ≤768, ≤480, ≤390
│
├── js/
│   ├── firebase-config.js  # Firebase init, config validation, emulators
│   ├── auth.js             # Auth state, protected-page gate, shell, login/logout
│   ├── database.js         # Firestore ledger + Supabase private-file operations
│   ├── permissions.js      # Role helpers, canEditMember, canReview, etc.
│   ├── calculations.js     # Pure financial engine (calculateFinancials, parse/formatPiastres)
│   ├── ui.js               # Shared UI: modals, toasts, tables, badges, icon()
│   ├── dashboard.js        # Dashboard real-time listeners & rendering
│   ├── expenses.js         # Expenses page logic
│   ├── payments.js         # Payments page logic
│   ├── members.js          # Members page logic (admin)
│   ├── invoice-ocr.js      # Tesseract.js worker, scan, parse, populate review
│   ├── admin.js            # Approvals tabs, review dialog, adjustments, audit log
│   ├── ocr-parser.js       # Pure regex/heuristic parser for Tesseract text
│
├── firebase/
│   ├── firestore.rules     # Complete Firestore security rules
│   └── storage.rules       # Legacy Firebase Storage read-only fallback
│
├── tests/
│   ├── calculations.test.mjs       # Unit tests for financial engine
│   ├── ocr-parser.test.mjs         # Unit tests for OCR parser
│   └── security-test-cases.md      # Rule→test mapping (run via emulator)
│
├── assets/
│   ├── logo.svg
│   └── favicon.svg
│
├── firebase.json           # Emulator config (firestore, storage, no hosting)
├── firestore.indexes.json  # Required composite indexes
├── package.json            # npm test, serve scripts
├── .nojekyll               # GitHub Pages: serve dotfiles
├── .gitignore
└── README.md               # This file
```

---

## 💰 Financial Model

All amounts are **integer piastres** (1 EGP = 100 piastres). No floating-point math anywhere. The split always uses the **fixed 10 seats**, never the number of signed-in or active accounts: an inactive account keeps its seat and balance, and an empty seat keeps its share unassigned instead of redistributing it.

| Concept | Formula |
|---------|---------|
| **Total Share** | `floor(totalApprovedExpenses / 10)` — the first `total % 10` seat numbers get +1 piastre |
| **Total Paid** | Σ verified payments credited to the seat |
| **Personal Advances** | Σ approved personally paid purchases created by the seat holder |
| **Credit Adjustments** | Σ adjustments with `affectsMemberCredit` for the seat |
| **Remaining Amount Due** | `Total Share − Total Paid − Personal Advances − Credit Adjustments` (positive = still owed) |
| **Remaining < 0** | The seat is **due reimbursement** |
| **Shared-funded purchases** | Count toward project total, **not** personal credit |

The administrator is one of the ten seat holders: their `users/{uid}.memberNumber` (1–10) gives them exactly one share, one set of advances, and one balance — never an extra 11th share. Role (`admin`) and seat (1–10) are independent concepts. When the administrator pays, the payment form targets their own UID automatically; it never asks them to choose another person.

### Automatic Payment Amount Policy

- Every signed-in participant, including the administrator, submits payment for their **own UID/seat only**. There is no recipient selector in the payment form. It retrieves the signed-in seat's **Remaining Amount Due** and displays it as a **read-only** field.
- A payment is always credited to the signed-in person's own UID/seat; neither a member nor an administrator can choose another person's `memberId`. Firestore enforces `memberId == request.auth.uid`.
- A payment is accepted only when `amount === Remaining Amount Due`. Lower and higher amounts are rejected by the form, re-validated in `js/database.js` (`submitPayment`) before the document is written, and unit-tested in `tests/calculations.test.mjs`.
- Partial payments are not supported. Each verified payment settles the full remaining amount for that seat, and the next payment (after a later expense is approved) is recalculated from scratch.
- A seat that already has a payment awaiting verification is blocked from submitting another one, so verified payments can never exceed the amount due.
- Pending and rejected payments never reduce the balance; verification only credits the relevant seat and **never** recalculates or redistributes project expenses.

### Reconciliation Invariants

- `Total Project Expenses = Σ Approved Expenses + Project-level Adjustments`
- `Seat Holder Credits = Verified Payments + Approved Personal Expenses created by that seat holder + Seat Credit Adjustments`
- `Σ Remaining Seat Balances = Total Project Expenses − Σ Seat Holder Credits`
- The administrator's personally paid purchases are included in the administrator's own seat credit, not in a separate off-ledger balance.

All verified in `js/calculations.js` → `calculateFinancials()` returning `{ reconciliationOk, unassignedShare, rosterComplete, activeMemberCount, memberSeatCount }`, plus `calculatePaymentDue()` / `validatePaymentAmount()` for the payment workflow.

---

## 🔐 Security Rules Summary

### Firestore (`firebase/firestore.rules`)

| Collection | Create | Read | Update | Delete |
|------------|--------|------|--------|--------|
| `users/{uid}` | ❌ (provisioned in Console) | ✅ Active users | ✅ Self: `displayName`; Admin: own seat number; Admin: `displayName, active, memberNumber` on other member seats | ❌ |
| `expenses/{id}` | ✅ Active member/admin: pending, own `createdBy`, valid math | ✅ Active users | ✅ Admin: single pending→approved/rejected + review fields | ❌ |
| `payments/{id}` | ✅ Member/Admin: own active assigned seat only; `memberId = request.auth.uid` and `recordedBy = request.auth.uid` (amount equals system-calculated due — app layer) | ✅ Active users | ✅ Admin: single pending→verified/rejected + review fields | ❌ |
| `adjustments/{id}` | ✅ Admin only for any assigned financial seat (manual/correction/reversal) | ✅ Active users | ❌ | ❌ |
| `auditLogs/{id}` | ✅ Member submissions; Admin submissions, payment entry, reviews, adjustments, member updates, settings (deterministic IDs) | ✅ Admin only | ❌ | ❌ |
| `projectSettings/global` | ❌ | ✅ Active users (global only) | ✅ Admin only (fixed schema) | ❌ |

**Key helpers**: `isActive()` → `exists(/databases/.../users/$(uid)) && get(...).data.active == true`; `isAdmin()` → `isActive() && get(...).data.role == 'admin'`; `hasFinancialSeat(uid)` → `role in ['admin','member'] && memberNumber is int && 1 <= memberNumber <= 10`.

> **Enforcement boundary**: Firestore Rules cannot aggregate collection totals, so the exact payment amount ("must equal the Remaining Amount Due") and the "no second payment while one is pending" rule are enforced in the application layer (`js/calculations.js` + `js/database.js`) and by the administrator's verification step. The rules still enforce the credited seat, `recordedBy`, a positive integer amount, immutability, and single verification. See **Limitations** for the smallest server-side upgrade path.

### Private file storage (Supabase bucket `teamledger-files`)

| Path | Read | Create | Update/Delete |
|------|------|--------|---------------|
| `receipts/{ownerUid}/{expenseId}/{fileName}` | Owner or administrator | Only the signed-in owner | ❌ |
| `proofs/{ownerUid}/{paymentId}/{fileName}` | Owner or administrator | Only the signed-in owner | ❌ |
| Other paths | ❌ | ❌ | ❌ |

- The bucket is **private**, limited to **10 MB**, and accepts only JPG, PNG, and WEBP images.
- Supabase Firebase Third-Party Auth is enabled for the Firebase project. Every Firebase user has the `role: authenticated` claim; the additional `team_role` claim is `admin` or `member`.
- Storage policies compare the Firebase UID from `auth.jwt()->>'sub'` with the second path segment. Administrators can read all team files; members can read only their own.
- New uploads and normal downloads use Supabase Storage. For backward compatibility, the app reads from Firebase Storage only when a legacy object is missing from Supabase; old files are not copied automatically.

---

## 🚀 Production Setup

### Prerequisites

- A Google account
- GitHub account (for GitHub Pages deployment)

### 1. Create Firebase Project

1. Go to [Firebase Console](https://console.firebase.google.com/) → **Add project** → name it (e.g., `team-ledger-prod`)
2. Disable Google Analytics (optional)

### 2. Enable Authentication

1. **Authentication** → **Sign-in method** → **Email/Password** → **Enable**
2. **Authentication** → **Settings** → **Authorized domains** → add `your-username.github.io` (for GitHub Pages)

### 3. Provision Users (10 Seats Total)

In **Authentication** → **Users**, create **10 accounts** with Email/Password: one administrator and nine members.

| Seat # | Email | Role | Notes |
|---|-------|------|-------|
| 1 | `admin@yourdomain.com` | Admin | Administrator also occupies seat 1 |
| 2–10 | `member1@...` … `member9@...` | Member | Nine remaining seats |

Copy each generated **UID** — you need them for step 5.

### 4. Enable Firestore and configure Supabase Storage

1. In Firebase, create **Firestore Database** in production mode.
2. In Supabase, create the `teamledger-files` bucket as **Private**, with a 10 MB limit and JPG/PNG/WEBP allowed MIME types.
3. In Supabase **Authentication → Third-Party Auth**, enable Firebase and enter the Firebase project ID.
4. Add the Storage RLS policies for the `receipts/{uid}/...` and `proofs/{uid}/...` paths, using `auth.jwt()->>'sub'` for the Firebase UID and `auth.jwt()->>'team_role'` for administrator read access.
5. Set Firebase custom claims for every user: `role: 'authenticated'` and `team_role: 'admin'` or `'member'`. Issue fresh ID tokens after updating claims.

### 5. Create `users/{uid}` Documents

In **Firestore** → **Data**, create collection `users` with **10 documents** (ID = UID from step 3):

```json
// Admin document
{
  "email": "admin@yourdomain.com",
  "displayName": "Layla Hassan",
  "role": "admin",
  "active": true,
  "memberNumber": 1,
  "createdAt": <serverTimestamp>,
  "updatedAt": <serverTimestamp>
}

// Member documents (repeat for 9 members, memberNumber 2–10)
{
  "email": "member1@yourdomain.com",
  "displayName": "Omar Khaled",
  "role": "member",
  "active": true,
  "memberNumber": 2,
  "createdAt": <serverTimestamp>,
  "updatedAt": <serverTimestamp>
}
```

- Exactly **one admin** with a unique seat number from `1` to `10`
- Exactly **nine members** filling the other seat numbers (unique)
- Exactly **10 assigned seats total**, including the administrator
- All `active: true`

#### Assigning the administrator's seat without creating a second account

The administrator uses the **same UID** for administrative actions and personal financial calculations — there is no second "member" account:

1. If the admin document already exists with `memberNumber: 0` (legacy setup), sign in as the administrator and open **Members → Edit (your own row) → Member seat**, then set a seat number from `1` to `10`. The role stays `admin` and every permission is retained; the seat simply makes the account one of the ten financial participants.
2. Alternatively, set `memberNumber` (1–10) directly on the admin's `users/{uid}` document in the Firebase Console.
3. If the seat number you want is already taken, either pick another free number or move the other account first — seat numbers must stay unique across all ten participants. The Members page and `adminUpdateMember()` refuse a duplicate seat number.

### 6. Create `projectSettings/global`

```json
{
  "teamSize": 10,
  "currency": "EGP",
  "projectName": "Your Project Name",
  "updatedAt": <serverTimestamp>,
  "updatedBy": "<admin-uid>"
}
```

### 7. Configure `js/firebase-config.js`

Open `js/firebase-config.js` and replace the placeholder config:

```js
export const firebaseConfig = Object.freeze({
  apiKey: "YOUR_API_KEY",
  authDomain: "your-project.firebaseapp.com",
  projectId: "your-project-id",
  storageBucket: "your-project.appspot.com",
  messagingSenderId: "123456789",
  appId: "1:123456789:web:abcdef123456"
});
```

- Get these values from **Project Settings** → **General** → **Your apps** → **Web app (</>)**

### 8. Deploy Security Rules

```bash
# Install Firebase CLI
npm i -g firebase-tools

# Login
firebase login

# Deploy Firestore Security Rules (from repo root)
firebase deploy --only firestore:rules --project your-project-id
```

### 9. Storage migration notes

- New receipt and payment-proof files are uploaded to the private Supabase bucket through the Supabase JavaScript client.
- No Firebase Storage CORS setup is needed for new uploads.
- Firebase Storage is an optional, read-only legacy fallback. Skip deploying `storage` rules unless the Firebase Storage bucket has already been created and the project still needs to read legacy attachments stored there.
- If legacy Firebase Storage attachments must remain readable, initialize that bucket in Firebase Console first, then deploy its restrictive rules separately with `firebase deploy --only storage --project your-project-id`.
- Existing Firebase Storage objects remain readable through the temporary legacy fallback. Copy them to the matching paths in `teamledger-files` before removing that fallback or retiring the Firebase Storage bucket.

### 10. Deploy Firestore Indexes

```bash
firebase deploy --only firestore:indexes --project your-project-id
```

Indexes defined in `firestore.indexes.json`:
- `expenses`: `status ASC, createdAt DESC`
- `expenses`: `createdBy ASC, status ASC, createdAt DESC`
- `payments`: `status ASC, createdAt DESC`
- `payments`: `memberId ASC, status ASC, createdAt DESC`
- `adjustments`: `memberId ASC, createdAt DESC`
- `auditLogs`: `actorId ASC, createdAt DESC`

### 11. Test Real Firebase Connection

```bash
npx serve .
# Open http://localhost:3000
# Login with a real provisioned account
# Verify: configuration error disappears, data persists across reloads
```

---

## 🧪 Testing

### Unit Tests (Pure Logic)

```bash
npm test
```

Runs `tests/calculations.test.mjs`, `tests/ocr-parser.test.mjs`, and `tests/permissions.test.mjs`. Node prints the current pass/fail count. The tests use Node.js built-ins and require no npm packages.

Covered cases include: exactly 10 seats with one administrator and nine members; the administrator receiving exactly one share while keeping `role: "admin"`; equal splits across all ten seats; pending/rejected expenses never affecting shares; cumulative recalculation when a new expense is approved; verified payments reducing only the paying seat; pending/rejected payments never reducing balances; `calculatePaymentDue`/`validatePaymentAmount` rejecting amounts lower or higher than the calculated amount; the administrator paying toward their own seat; administrator permissions staying intact; and the reconciliation invariants.

### Security Rules Review

`tests/security-test-cases.md` is a **manual review matrix**, not an executable emulator test suite. This repository does not currently contain `tests/rules-test.mjs` or a Firebase Rules Unit Testing harness. Do not run the old emulator command shown in earlier versions of this README.

Before public launch, verify Firestore Rules and Supabase Storage RLS in their respective consoles or add a dedicated automated rules-test harness. Firebase Storage rules now permit reads of legacy attachments only and deny all writes; new file operations are governed by Supabase Storage RLS.

See `tests/security-test-cases.md` for the Firestore review matrix and legacy Firebase Storage read restrictions. Supabase RLS must be checked separately for owner-only uploads, owner reads, admin reads across all ten seats, and denial for other members.
---

## 🌐 GitHub Pages Deployment

This repository is already configured for GitHub Pages and is deployed from the `master` branch at the repository root. The Pages build/deployment workflow runs when changes reach `master`.

- Repository: https://github.com/abdulr2005/team-expense-manager
- Published site: https://abdulr2005.github.io/team-expense-manager/
- To verify the source in GitHub: **Settings → Pages → Build and deployment** should show **Deploy from a branch → master / (root)**.

For a future manual configuration, select `master` (not `main`) as the deployment branch. Do not initialize a second repository or create another GitHub repository for this existing project.

> The repo includes `.nojekyll` so GitHub Pages serves dotfiles correctly.
> `firebase.json` intentionally omits `hosting` — GitHub Pages is the host.

---

## ⚙️ Configuration Options

### `js/firebase-config.js` — `appConfig`

| Option | Description |
|--------|-------------|
| `useEmulators` | Connect to local Firebase Emulator Suite (development/testing) |
| `emulatorHost` | Emulator host (default: `127.0.0.1`) |
| `authEmulatorPort` | Auth emulator port (default: 9099) |
| `firestoreEmulatorPort` | Firestore emulator port (default: 8080) |
| `storageEmulatorPort` | Storage emulator port (default: 9199) |
| `teamSize` | Number of financial seats (default: 10, fixed by rules) |
| `currency` | Display currency (default: `EGP`, fixed by rules) |

### Runtime Override (Tests / Emulators)

```html
<script>
  window.__TEAM_EXPENSE_CONFIG__ = {
    firebaseConfig: { /* your config */ },
    appConfig: { useEmulators: true, emulatorHost: '127.0.0.1', ... }
  };
</script>
```

---

## 📦 Dependencies (Browser, via CDN)

| Package | Version | URL |
|---------|---------|-----|
| Firebase App | 13.5.1 | `https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js` |
| Firebase Auth | 13.5.1 | `https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js` |
| Firebase Firestore | 13.5.1 | `https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js` |
| Firebase Storage | 13.5.1 | `https://www.gstatic.com/firebasejs/13.5.1/firebase-storage.js` (legacy read fallback only) |
| Supabase JS | 2.x | `https://esm.sh/@supabase/supabase-js@2` |
| Tesseract.js | 7.0.0 | `https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.esm.min.js` |

Browser modules load as ES modules directly from their CDNs; no local npm build step is required.

---

## 🧩 Architecture Notes

- **No build step**: All JS loads via `<script type="module">` directly from `js/`.
- **Protected pages** (`dashboard.html`, `expenses.html`, …) share a shell (`#app-shell`, `#sidebar-root`, `#page-gate`, `#page-content`) and call `initProtectedPage({ page })` from their module.
- **Landing/Login/Profile** auto-initialize from `body[data-page]` inside `auth.js`.
- **Deep-link approval reviews**: `approvals.html?tab=expenses&review=exp-123&type=expense` → `admin.js` consumes and strips via `history.replaceState()`.
- **Audit log IDs** are deterministic: `expense_{id}_submitted`, `expense_{id}_approved`, `payment_{id}_verified`, `adjustment_{id}_created`, etc.

---

## ⚠️ Limitations & Known Gaps

| Area | Limitation |
|------|------------|
| **Seat number uniqueness** | Enforced in the app layer (`js/members.js`, `js/database.js`), not in rules (Firestore rules cannot enforce cross-doc uniqueness). |
| **Exact payment amount / no overpayment** | Enforced in the app layer: the form populates a read-only amount, `js/calculations.js` (`calculatePaymentDue` + `validatePaymentAmount`) derives and validates it, and `js/database.js` re-checks it before writing. Firestore Rules cannot aggregate collection totals, so a hand-crafted client that bypasses the app could still write a wrong amount — the administrator's verification step is the authoritative gate. **Smallest safe server-side fix**: a Cloud Function (or Admin SDK script) that recomputes `calculatePaymentDue` and rejects/ignores any payment whose amount does not match (or blocks a second pending payment) before it can be verified. No such backend exists in this static deployment. |
| **Pending-payment double submission** | Same boundary as above: blocked by the app and re-checked in `js/database.js`; a custom client could write two pending records, but only verified records credit the seat and the administrator can reject duplicates. |
| **Already-reversed check** | App-layer only (`js/admin.js`). |
| **Future-dated purchases/payments** | App-layer validation only. |
| **Line-item structure/sums** | App-layer + OCR review; rules only check total arithmetic. |
| **Project total negative preview** | App-layer `reconciliationOk` flag. |
| **Legacy Firebase Storage fallback** | Used only when an attachment is missing from Supabase; reads require an active Firestore membership profile. All Firebase Storage writes are denied. |
| **Tesseract.js WASM** | Loads ~10 MB `.wasm` on first scan; cached after. Works offline after first load. |
| **Arabic OCR** | Requires `ara` language pack (auto-downloaded by Tesseract.js). |

---

## 📄 License

MIT — free to use, modify, and distribute.

---

## 🙏 Acknowledgments

- [Firebase](https://firebase.google.com/) for Auth, Firestore, Security Rules, and the legacy attachment read fallback.
- [Tesseract.js](https://tesseract.projectnaptha.com/) for in-browser OCR.
- [Inter font](https://rsms.me/inter/) via Google Fonts.
- All icons are inline SVG via `js/ui.js` `icon()` — zero external icon fonts.
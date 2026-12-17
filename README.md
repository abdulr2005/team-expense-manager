# TeamLedger — Team Expense Manager

A static, client-side **Team Expense Manager** for exactly **10 financial seats: 1 administrator + 9 members**, built with **HTML5, CSS3, vanilla JavaScript (ES modules)**, **Firebase Web SDK** (Auth, Firestore, Storage), **Firebase Security Rules**, and **Tesseract.js** for OCR. Deployable on **GitHub Pages** — no backend server required.

---

## ✨ Features

- **Role-based access**: The administrator keeps elevated management and approval permissions while also occupying one of the ten financial seats; the other nine seats belong to members. Both roles can submit expenses and use member financial workflows.
- **Integer-piastre financial engine**: All amounts in EGP piastres (1 EGP = 100 piastres). Equal split among 10 member seats with first `total % 10` seats receiving +1 piastre.
- **OCR invoice scanning**: Camera capture or JPG/PNG/WEBP upload → Tesseract.js (English + Arabic) → structured extraction (store, invoice number, date, line items, totals) → **mandatory human verification** with arithmetic validation (`qty × unit = lineTotal`, `Σlines = subtotal`, `subtotal + tax − discount = total`).
- **Immutable financial records**: Approved expenses/verified payments are never edited. Corrections/reversals append `adjustments` documents. Audit log is append-only.
- **Real-time dashboards**: KPI cards, member balance table, recent transactions, approval notifications via Firestore `onSnapshot` listeners.
- **Professional responsive UI**: Sidebar navigation, summary cards, responsive tables, modals, invoice preview, OCR progress, status badges.
- **Security-first**: Server-enforced Firestore + Storage rules; active membership required; members create their own pending submissions; administrators may submit their own expenses and record payments for active member seats; administrators review submissions; no deletes; receipts/proofs private to the owner and administrators.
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
│   ├── database.js         # All Firestore/Storage writes (submit, review, adjust, audit)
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
│   └── storage.rules       # Complete Storage security rules (cross-service)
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

All amounts are **integer piastres** (1 EGP = 100 piastres). No floating-point math anywhere.

| Concept | Formula |
|---------|---------|
| **Member Share** | `ceil(totalApprovedExpenses / 10)` — first `total % 10` seats get +1 piastre |
| **Member Credit** | `Verified Cash Payments` + `Approved Personally Paid Purchases` + `Adjustments (affectsMemberCredit)` |
| **Remaining Balance** | `Share − Credit` |
| **Remaining > 0** | Member **owes** the project |
| **Remaining < 0** | Member is **due reimbursement** |
| **Shared-funded purchases** | Count toward project total, **not** personal credit |

### Reconciliation Invariants

- `Total Project Expenses = Σ Approved Expenses + Project-level Adjustments`
- `Seat Holder Credits = Verified Payments + Approved Personal Expenses created by that seat holder + Seat Credit Adjustments`
- `Σ Remaining Seat Balances = Total Project Expenses − Σ Seat Holder Credits`
- The administrator's personally paid purchases are included in the administrator's own seat credit, not in a separate off-ledger balance.

All verified in `js/calculations.js` → `calculateFinancials()` returning `{ reconciliationOk, unassignedShare, rosterComplete, activeMemberCount, memberSeatCount }`.

---

## 🔐 Security Rules Summary

### Firestore (`firebase/firestore.rules`)

| Collection | Create | Read | Update | Delete |
|------------|--------|------|--------|--------|
| `users/{uid}` | ❌ (provisioned in Console) | ✅ Active users | ✅ Self: `displayName`; Admin: own seat number; Admin: `displayName, active, memberNumber` on other member seats | ❌ |
| `expenses/{id}` | ✅ Active member/admin: pending, own `createdBy`, valid math | ✅ Active users | ✅ Admin: single pending→approved/rejected + review fields | ❌ |
| `payments/{id}` | ✅ Member: own seat; Admin: any active member seat or their own admin seat, with `recordedBy` audit | ✅ Active users | ✅ Admin: single pending→verified/rejected + review fields | ❌ |
| `adjustments/{id}` | ✅ Admin only for any assigned financial seat (manual/correction/reversal) | ✅ Active users | ❌ | ❌ |
| `auditLogs/{id}` | ✅ Member submissions; Admin submissions, payment entry, reviews, adjustments, member updates, settings (deterministic IDs) | ✅ Admin only | ❌ | ❌ |
| `projectSettings/global` | ❌ | ✅ Active users (global only) | ✅ Admin only (fixed schema) | ❌ |

**Key helpers**: `isActive()` → `exists(/databases/.../users/$(uid)) && get(...).data.active == true`; `isAdmin()` → `isActive() && get(...).data.role == 'admin'`.

### Storage (`firebase/storage.rules`)

| Path | Read | Create | Update/Delete |
|------|------|--------|---------------|
| `receipts/{ownerId}/{expenseId}/{fileName}` | Owner or Admin (if `users/{ownerId}.active`) | Active owner, `resource == null` (no overwrite), `image/jpeg|png|webp`, ≤10 MB | ❌ |
| `proofs/{ownerId}/{paymentId}/{fileName}` | Owner or Admin (if `users/{ownerId}.active`) | Member self-upload or Admin for an active member seat / own active admin seat, `resource == null`, `image/jpeg|png|webp`, ≤10 MB | ❌ |
| Other paths | ❌ | ❌ | ❌ |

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

### 4. Enable Firestore & Storage

1. **Firestore Database** → **Create database** → **Start in production mode** → choose region
2. **Storage** → **Get started** → **Start in production mode** → same region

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

# Deploy rules (from repo root)
firebase deploy --only firestore:rules,storage --project your-project-id
```

### 9. Configure Storage CORS (required for browser uploads)

Create `cors.json`:

```json
[{
  "origin": ["https://your-username.github.io", "http://localhost:3000"],
  "method": ["GET", "PUT", "POST", "HEAD", "DELETE"],
  "maxAgeSeconds": 3600,
  "responseHeader": ["Content-Type", "Access-Control-Allow-Origin"]
}]
```

```bash
gsutil cors set cors.json gs://your-project.appspot.com
```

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
# Runs: calculations.test.mjs, ocr-parser.test.mjs
# Expected: 24 pass / 0 fail
```

### Security Rules Tests (Emulator)

Requires **JRE 21** (`java -version` → 21.x).

```bash
# From repo root
firebase emulators:exec --project demo-teamledger \
  --config firebase.json --only firestore,storage \
  "node tests/rules-test.mjs"
# Expected: 184 pass / 0 fail
```

See `tests/security-test-cases.md` for the full rule→test mapping.

---

## 🌐 GitHub Pages Deployment

```bash
# 1. Initialize git (if not already)
git init
git add .
git commit -m "TeamLedger: production-ready static app"

# 2. Create public repo & push (requires gh CLI auth)
gh auth refresh -h github.com -u YOUR_USERNAME
gh repo create YOUR_USERNAME/team-expense-manager --public --source=. --remote=origin --push

# 3. Enable Pages: Settings → Pages → Source: "Deploy from a branch" → main / (root)
# 4. Wait ~1 minute, then visit:
#    https://YOUR_USERNAME.github.io/team-expense-manager/
```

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
| `teamSize` | Number of member seats (default: 10, fixed by rules) |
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
| Firebase Storage | 13.5.1 | `https://www.gstatic.com/firebasejs/13.5.1/firebase-storage.js` |
| Tesseract.js | 7.0.0 | `https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.esm.min.js` |

All five URLs verified **HTTP 200**. No npm dependencies in browser — pure ES modules.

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
| **Member seat uniqueness** | Enforced in app layer (`js/members.js`), not in rules (Firestore rules cannot enforce cross-doc uniqueness). |
| **Already-reversed check** | App-layer only (`js/admin.js`). |
| **Future-dated purchases/payments** | App-layer validation only. |
| **Line-item structure/sums** | App-layer + OCR review; rules only check total arithmetic. |
| **Project total negative preview** | App-layer `reconciliationOk` flag. |
| **Storage cross-service `firestore.get`** | Requires Firestore + Storage emulators running together (verified in test suite). |
| **Tesseract.js WASM** | Loads ~10 MB `.wasm` on first scan; cached after. Works offline after first load. |
| **Arabic OCR** | Requires `ara` language pack (auto-downloaded by Tesseract.js). |

---

## 📄 License

MIT — free to use, modify, and distribute.

---

## 🙏 Acknowledgments

- [Firebase](https://firebase.google.com/) for Auth, Firestore, Storage, and Emulator Suite.
- [Tesseract.js](https://tesseract.projectnaptha.com/) for in-browser OCR.
- [Inter font](https://rsms.me/inter/) via Google Fonts.
- All icons are inline SVG via `js/ui.js` `icon()` — zero external icon fonts.
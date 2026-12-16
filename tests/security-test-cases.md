# TeamLedger Security Test Cases

This document maps every Firestore and Cloud Storage security rule to explicit test cases with expected allow/deny outcomes. Run the automated suite via:

```bash
firebase emulators:exec --project demo-teamledger --only firestore,storage "node rules-test.mjs"
```

---

## 1. Active Membership Required (Global Precondition)

Every read/write operation requires an authenticated user who has an **active** `users/{uid}` document (`active == true`).

| # | Rule Area | Test | Expected |
|---|-----------|------|----------|
| 1.1 | Users | Unauthenticated read `users/{uid}` | **DENY** |
| 1.2 | Expenses | Unauthenticated list `expenses` | **DENY** |
| 1.3 | Users | Signed-in user **without** `users/{uid}` doc reads users | **DENY** |
| 1.4 | Expenses | Signed-in user without `users/{uid}` reads expenses | **DENY** |
| 1.5 | Expenses | Signed-in user without `users/{uid}` creates expense | **DENY** |
| 1.6 | Users | Inactive member (`active: false`) reads users | **DENY** |
| 1.7 | Expenses | Inactive member reads expenses | **DENY** |
| 1.8 | Payments | Inactive member reads payments | **DENY** |
| 1.9 | Adjustments | Inactive member reads adjustments | **DENY** |
| 1.10 | Settings | Inactive member reads `projectSettings/global` | **DENY** |
| 1.11 | Expenses | Inactive member creates expense | **DENY** |
| 1.12 | Payments | Inactive member creates payment | **DENY** |
| 1.13 | Users | Active member reads any user doc | **ALLOW** |
| 1.14 | Users | Active member lists users | **ALLOW** |
| 1.15 | Settings | Active member reads `projectSettings/global` | **ALLOW** |
| 1.16 | Users | Active admin reads users | **ALLOW** |
| 1.17 | Storage | Inactive member uploads receipt | **DENY** |
| 1.18 | Storage | User without `users/{uid}` uploads receipt | **DENY** |
| 1.19 | Storage | Deactivating a member immediately revokes storage access | **DENY** |

---

## 2. Users — Provisioned Only, Immutable Roles, Narrow Self/Admin Edits

Accounts are provisioned only in the Firebase Console. No client-side registration. Roles and `memberNumber` are immutable; email is immutable.

| # | Rule Area | Test | Expected |
|---|-----------|------|----------|
| 2.1 | Users | Member creates a user doc | **DENY** |
| 2.2 | Users | Admin creates a user doc (client) | **DENY** |
| 2.3 | Users | Member deletes own user doc | **DENY** |
| 2.4 | Users | Admin deletes a member user doc | **DENY** |
| 2.5 | Users | Member updates own `displayName` (2–60 chars) | **ALLOW** |
| 2.6 | Users | Member updates own `role` | **DENY** |
| 2.7 | Users | Member updates own `active` | **DENY** |
| 2.8 | Users | Member updates own `memberNumber` | **DENY** |
| 2.9 | Users | Member updates own `email` | **DENY** |
| 2.10 | Users | Member updates another user | **DENY** |
| 2.11 | Users | Member updates own `displayName` without `updatedAt` | **DENY** |
| 2.12 | Users | Member updates `displayName` to 1 char | **DENY** |
| 2.13 | Users | Admin updates member `displayName`/`memberNumber`/`active` | **ALLOW** |
| 2.14 | Users | Admin deactivates a member | **ALLOW** |
| 2.15 | Users | Admin reactivates a member with seat | **ALLOW** |
| 2.16 | Users | Admin changes a member `role` | **DENY** |
| 2.17 | Users | Admin changes a member `email` | **DENY** |
| 2.18 | Users | Admin sets `memberNumber: 0` | **DENY** |
| 2.19 | Users | Admin sets `memberNumber: 11` | **DENY** |
| 2.20 | Users | Admin deactivates own account | **DENY** |
| 2.21 | Users | Admin changes own role via admin path | **DENY** |
| 2.22 | Users | Admin deactivates another admin | **DENY** |
| 2.23 | Users | Admin renames own `displayName` via self path | **ALLOW** |

> **App-layer only (not enforceable in rules):**
> - `memberNumber` uniqueness (1..10 per member) enforced in `js/members.js` and `js/database.js`.

---

## 3. Expenses — Member-Owned Pending Submissions, Admin-Only Single Review

Members may **only** create `status: 'pending'` expenses with all required fields and correct integer-piastre arithmetic (`totalAmount == subtotal + tax - discount`). Admins may review **once** (pending → approved/rejected) and cannot edit financial fields afterward.

| # | Rule Area | Test | Expected |
|---|-----------|------|----------|
| 3.1 | Expenses | Member creates valid pending expense | **ALLOW** |
| 3.2 | Expenses | Member creates expense with receipt in own folder | **ALLOW** |
| 3.3 | Expenses | Member creates OCR-verified pending expense | **ALLOW** |
| 3.4 | Expenses | Admin creates an expense | **DENY** |
| 3.5 | Expenses | Member creates expense for another member (`createdBy`) | **DENY** |
| 3.6 | Expenses | Member creates expense with `status: 'approved'` | **DENY** |
| 3.7 | Expenses | Member creates expense with `totalAmount ≠ subtotal + tax - discount` | **DENY** |
| 3.8 | Expenses | Member creates expense with negative `tax` | **DENY** |
| 3.9 | Expenses | Member creates expense with zero `totalAmount` | **DENY** |
| 3.10 | Expenses | Member creates expense with fractional `totalAmount` | **DENY** |
| 3.11 | Expenses | Member creates expense missing required field | **DENY** |
| 3.12 | Expenses | Member creates expense with extra field (e.g., `reviewedBy`) | **DENY** |
| 3.13 | Expenses | Member creates expense with invalid `category` | **DENY** |
| 3.14 | Expenses | Member creates expense with non-EGP `currency` | **DENY** |
| 3.15 | Expenses | Member creates expense with empty `lineItems` | **DENY** |
| 3.16 | Expenses | Member creates expense with `receiptPath` in another member folder | **DENY** |
| 3.17 | Expenses | Member creates expense with `receiptPath` referencing different `expenseId` | **DENY** |
| 3.18 | Expenses | Member creates expense with partial OCR block | **DENY** |
| 3.19 | Expenses | Member updates own pending expense | **DENY** |
| 3.20 | Expenses | Other member updates pending expense | **DENY** |
| 3.21 | Expenses | Admin edits financial fields of any expense | **DENY** |
| 3.22 | Expenses | Admin approves with wrong `reviewedBy` | **DENY** |
| 3.23 | Expenses | Admin sets invalid status (not `approved`/`rejected`) | **DENY** |
| 3.24 | Expenses | Admin approves pending expense (valid) | **ALLOW** |
| 3.25 | Expenses | Admin re-reviews an approved expense | **DENY** |
| 3.26 | Expenses | Admin edits an approved expense | **DENY** |
| 3.27 | Expenses | Admin deletes an approved expense | **DENY** |
| 3.28 | Expenses | Member deletes own pending expense | **DENY** |
| 3.29 | Expenses | Admin rejects without `reviewNote` | **DENY** |
| 3.30 | Expenses | Admin rejects with 2-char `reviewNote` | **DENY** |
| 3.31 | Expenses | Admin rejects with valid `reviewNote` (≥3 chars) | **ALLOW** |
| 3.32 | Expenses | Rejected expense cannot be approved afterwards | **DENY** |
| 3.33 | Expenses | Member reads all expenses | **ALLOW** |
| 3.34 | Expenses | `createdAt` must be `serverTimestamp()` (== `request.time`) | **DENY** if client-set |

> **App-layer only (not enforceable in rules):**
> - Per-line `quantity * unitPrice == lineTotal` (validated in `js/calculations.js` + OCR review).
> - Sum of `lineTotal` equals `subtotal` (validated in `js/calculations.js`).
> - `purchaseDate` not in the future (validated in `js/expenses.js`).
> - `lineItems` structure (description, quantity>0, integer prices).
> - OCR `userVerifiedAt` presence when OCR block exists (form requires checkbox).

---

## 4. Payments — Member-Owned Pending Submissions, Admin-Only Verification

Members submit `status: 'pending'` payments with positive integer `amount`, allowed `paymentMethod`, optional proof in own folder. Admins verify/reject **once**.

| # | Rule Area | Test | Expected |
|---|-----------|------|----------|
| 4.1 | Payments | Member creates valid pending payment | **ALLOW** |
| 4.2 | Payments | Member creates payment with proof in own folder | **ALLOW** |
| 4.3 | Payments | Admin creates a payment | **DENY** |
| 4.4 | Payments | Member creates payment for another member | **DENY** |
| 4.5 | Payments | Member creates zero `amount` | **DENY** |
| 4.6 | Payments | Member creates negative `amount` | **DENY** |
| 4.7 | Payments | Member creates fractional `amount` | **DENY** |
| 4.8 | Payments | Member creates `status: 'verified'` | **DENY** |
| 4.9 | Payments | Member creates payment with invalid `paymentMethod` | **DENY** |
| 4.10 | Payments | Member creates payment with `proofPath` in another member folder | **DENY** |
| 4.11 | Payments | Member creates payment with extra field (`reviewedBy`) | **DENY** |
| 4.12 | Payments | Member verifies own payment | **DENY** |
| 4.13 | Payments | Admin edits payment `amount` | **DENY** |
| 4.14 | Payments | Admin verifies pending payment (valid) | **ALLOW** |
| 4.15 | Payments | Admin re-verifies a verified payment | **DENY** |
| 4.16 | Payments | Admin deletes a payment | **DENY** |
| 4.17 | Payments | Admin rejects without `reviewNote` | **DENY** |
| 4.18 | Payments | Admin rejects with valid `reviewNote` | **ALLOW** |
| 4.19 | Payments | `createdAt` must be `serverTimestamp()` | **DENY** if client-set |

> **App-layer only:**
> - `paymentDate` not in the future (validated in `js/payments.js`).
> - `proofPath` format validated in `js/database.js` (own folder + expenseId-like segment).

---

## 5. Adjustments — Append-Only, Admin-Only, Mirrored Reversals

Three kinds: `manual` (credit only, no target), `correction` (mirrors original expense/payment type/flags), `reversal` (negates a prior adjustment with exact opposite amount, same member, same type/flags). All `amount` are non-zero integer piastres. Reason 5–500 chars.

| # | Rule Area | Test | Expected |
|---|-----------|------|----------|
| 5.1 | Adjustments | Admin creates `manual_credit` adjustment | **ALLOW** |
| 5.2 | Adjustments | Admin creates negative `personal_expense` correction | **ALLOW** |
| 5.3 | Adjustments | Admin creates recovery reversal of manual credit | **ALLOW** |
| 5.4 | Adjustments | Member creates an adjustment | **DENY** |
| 5.5 | Adjustments | Admin adjustment with `amount: 0` | **DENY** |
| 5.6 | Adjustments | Admin adjustment with fractional `amount` | **DENY** |
| 5.7 | Adjustments | Admin adjustment targeting another admin | **DENY** |
| 5.8 | Adjustments | Admin adjustment targeting nonexistent member | **DENY** |
| 5.9 | Adjustments | Admin adjustment with short reason (<5 chars) | **DENY** |
| 5.10 | Adjustments | `kind: 'manual'` with wrong `type` (not `manual_credit`) | **DENY** |
| 5.11 | Adjustments | `kind: 'manual'` referencing `targetId` | **DENY** |
| 5.12 | Adjustments | `kind: 'manual'` carrying `reversesAdjustmentId` | **DENY** |
| 5.13 | Adjustments | `kind: 'correction'` with mismatched `affectsMemberCredit` flag | **DENY** |
| 5.14 | Adjustments | `kind: 'correction'` using `manual_credit` type | **DENY** |
| 5.15 | Adjustments | `kind: 'correction'` carrying `reversesAdjustmentId` | **DENY** |
| 5.16 | Adjustments | `kind: 'reversal'` with same-sign amount | **DENY** |
| 5.17 | Adjustments | `kind: 'reversal'` for a different member | **DENY** |
| 5.18 | Adjustments | `kind: 'reversal'` with different `type`/`flags` | **DENY** |
| 5.19 | Adjustments | `kind: 'reversal'` of a nonexistent adjustment | **DENY** |
| 5.20 | Adjustments | `kind: 'reversal'` of a reversal | **DENY** |
| 5.21 | Adjustments | `kind: 'reversal'` with mismatched `targetId` | **DENY** |
| 5.22 | Adjustments | Admin updates an adjustment | **DENY** |
| 5.23 | Adjustments | Admin deletes an adjustment | **DENY** |
| 5.24 | Adjustments | Member reads adjustments | **ALLOW** |

> **App-layer only:**
> - Already-reversed check (cannot reverse twice) enforced in `js/admin.js`.
> - Seat uniqueness not applicable here.

---

## 6. Audit Logs — Append-Only, Actor-Bound, Admin-Only Reads

Members may log only their own `expense.submitted` and `payment.submitted` with deterministic IDs (`expense_{id}_submitted`, `payment_{id}_submitted`). Admins log reviews (`expense.approved/rejected`, `payment.verified/rejected`), adjustments, member updates, settings updates with strict target existence checks. All entries require `actorId == request.auth.uid`, `actorRole` matches token, `createdAt == request.time`.

| # | Rule Area | Test | Expected |
|---|-----------|------|----------|
| 6.1 | Audit | Member logs own expense submission (deterministic ID) | **ALLOW** |
| 6.2 | Audit | Member logs own payment submission (deterministic ID) | **ALLOW** |
| 6.3 | Audit | Member logs with arbitrary audit ID | **DENY** |
| 6.4 | Audit | Member forges `actorRole: 'admin'` | **DENY** |
| 6.5 | Audit | Member logs an approval action | **DENY** |
| 6.6 | Audit | Member logs under another `actorId` | **DENY** |
| 6.7 | Audit | Member logs with client-chosen `createdAt` | **DENY** |
| 6.8 | Audit | Member reads single audit log | **DENY** |
| 6.9 | Audit | Member lists audit logs | **DENY** |
| 6.10 | Audit | Admin logs approval of pending expense (deterministic ID) | **ALLOW** |
| 6.11 | Audit | Admin approves the same pending expense (Firestore) | **ALLOW** |
| 6.12 | Audit | Admin logs verification of pending payment | **ALLOW** |
| 6.13 | Audit | Admin verifies the same pending payment | **ALLOW** |
| 6.14 | Audit | Admin logs `adjustment.created` (auto ID) | **ALLOW** |
| 6.15 | Audit | Admin logs `member.updated` for existing user | **ALLOW** |
| 6.16 | Audit | Admin logs `settings.updated` for `global` | **ALLOW** |
| 6.17 | Audit | Admin logs approval with non-deterministic ID | **DENY** |
| 6.18 | Audit | Admin logs approval for already-approved expense | **DENY** |
| 6.19 | Audit | Admin logs approval for nonexistent expense | **DENY** |
| 6.20 | Audit | Admin logs verification for nonexistent payment | **DENY** |
| 6.21 | Audit | Admin logs `member.updated` for nonexistent user | **DENY** |
| 6.22 | Audit | Admin logs `settings.updated` with wrong target | **DENY** |
| 6.23 | Audit | Admin logs with spoofed `member` role | **DENY** |
| 6.24 | Audit | Admin logs under another `actorId` | **DENY** |
| 6.25 | Audit | Admin reads single audit log | **ALLOW** |
| 6.26 | Audit | Admin lists audit logs | **ALLOW** |
| 6.27 | Audit | Admin updates an audit log | **DENY** |
| 6.28 | Audit | Admin deletes an audit log | **DENY** |
| 6.29 | Audit | Member updates an audit log | **DENY** |
| 6.30 | Audit | Member deletes an audit log | **DENY** |

---

## 7. Project Settings — Admin-Only, Fixed Schema

Only `projectSettings/global` exists. Fields: `teamSize: 10`, `currency: 'EGP'`, `projectName`, `updatedAt` (server timestamp), `updatedBy` (actor UID). Admin writes only; reads limited to `global` for active users.

| # | Rule Area | Test | Expected |
|---|-----------|------|----------|
| 7.1 | Settings | Admin updates `projectSettings/global` | **ALLOW** |
| 7.2 | Settings | Member updates `projectSettings/global` | **DENY** |
| 7.3 | Settings | Admin changes `teamSize` | **DENY** |
| 7.4 | Settings | Admin changes `currency` | **DENY** |
| 7.5 | Settings | Admin writes non-`global` settings doc | **DENY** |
| 7.6 | Settings | Admin writes with spoofed `updatedBy` | **DENY** |
| 7.7 | Settings | Admin adds extra field to settings | **DENY** |
| 7.8 | Settings | Admin deletes `projectSettings/global` | **DENY** |
| 7.9 | Settings | Member reads non-`global` settings doc | **DENY** |

---

## 8. Cloud Storage — Private Receipts & Proofs

Paths: `receipts/{ownerId}/{expenseId}/{fileName}`, `proofs/{ownerId}/{paymentId}/{fileName}`.  
Rules:
- `allow create: if resource == null && isMember() && request.auth.uid == ownerId && isAllowedImage()` — `resource == null` prevents overwriting reviewed files.
- `allow read: if canRead(ownerId)` — owner or admin, requires active `users/{ownerId}`.
- `allow update, delete: if false` — immutable.
- `isAllowedImage()` → `image/jpeg|png|webp`, size ≤ 10 MB.

| # | Rule Area | Test | Expected |
|---|-----------|------|----------|
| 8.1 | Storage | Member uploads JPEG receipt to own folder | **ALLOW** |
| 8.2 | Storage | Member uploads PNG proof to own folder | **ALLOW** |
| 8.3 | Storage | Member uploads WEBP receipt to own folder | **ALLOW** |
| 8.4 | Storage | Member uploads receipt into another member folder | **DENY** |
| 8.5 | Storage | Member uploads proof into another member folder | **DENY** |
| 8.6 | Storage | Admin uploads a receipt | **DENY** |
| 8.7 | Storage | Admin uploads receipt into a member folder | **DENY** |
| 8.8 | Storage | Member uploads text file as receipt | **DENY** |
| 8.9 | Storage | Member uploads GIF receipt | **DENY** |
| 8.10 | Storage | Member uploads SVG receipt | **DENY** |
| 8.11 | Storage | Member uploads empty receipt | **DENY** |
| 8.12 | Storage | Member uploads receipt > 10 MB | **DENY** |
| 8.13 | Storage | Member uploads to unrelated path (`misc/`) | **DENY** |
| 8.14 | Storage | Unauthenticated user uploads receipt | **DENY** |
| 8.15 | Storage | Owner reads own receipt | **ALLOW** |
| 8.16 | Storage | Admin reads a member receipt | **ALLOW** |
| 8.17 | Storage | Admin reads a member proof | **ALLOW** |
| 8.18 | Storage | Owner reads own proof | **ALLOW** |
| 8.19 | Storage | Other member reads a receipt | **DENY** |
| 8.20 | Storage | Other member reads a proof | **DENY** |
| 8.21 | Storage | Unauthenticated user reads a receipt | **DENY** |
| 8.22 | Storage | Owner overwrites existing receipt (reviewed path) | **DENY** |
| 8.23 | Storage | Owner overwrites existing payment proof | **DENY** |
| 8.24 | Storage | Admin overwrites a receipt | **DENY** |
| 8.25 | Storage | Owner changes receipt metadata | **DENY** |
| 8.26 | Storage | Owner deletes a receipt | **DENY** |
| 8.27 | Storage | Admin deletes a receipt | **DENY** |
| 8.28 | Storage | Owner deletes a proof | **DENY** |
| 8.29 | Storage | Inactive member uploads receipt | **DENY** |
| 8.30 | Storage | Signed-in user without `users/{uid}` uploads receipt | **DENY** |
| 8.31 | Storage | Deactivated member cannot upload/read | **DENY** |

---

## Summary of App-Layer Enforced Constraints (Not in Rules)

| Constraint | Enforced In |
|------------|-------------|
| `memberNumber` uniqueness (1–10 per member) | `js/members.js`, `js/database.js` |
| Already-reversed adjustment check | `js/admin.js` |
| `purchaseDate` / `paymentDate` not in future | `js/expenses.js`, `js/payments.js` |
| Per-line `quantity × unitPrice = lineTotal` | `js/calculations.js`, OCR review |
| `sum(lineItems.lineTotal) = subtotal` | `js/calculations.js`, OCR review |
| `subtotal + tax - discount = totalAmount` | `js/calculations.js`, `js/database.js` (create), rules (create) |
| `lineItems` non-empty, positive integers | `js/expenses.js`, `js/calculations.js` |
| OCR `userVerifiedAt` presence when OCR block submitted | `invoice-scan.html` (checkbox) |
| Deterministic audit ID pattern for member submissions | `js/database.js` `auditPayload` |
| Project total never negative preview | `js/calculations.js` `reconciliationOk` |

---

## Running the Tests

```bash
# From the repo root (requires JRE 21 in PATH or JAVA_HOME)
firebase emulators:exec --project demo-teamledger \
  --config firebase.json --only firestore,storage \
  "node C:/Users/abdul/AppData/Local/Temp/opencode/fb/rules-test.mjs"
```

Expected output:
```
Rules test summary: 184 passed, 0 failed
```
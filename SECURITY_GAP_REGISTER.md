# SHADOW HUNTER FITNESS SYSTEM — SECURITY GAP REGISTER

**Audit Date:** 2026-11-19  
**Version:** Security Remediation Phase V1.0  
**Security Standard:** OWASP Top 10 API Security Risks (2023)  
**Automated Test Verification:** 65/65 Tests Passing (100% across 4 suites)

---

## Remediated Vulnerabilities & Security Status

### SEC-01: Meta WhatsApp Webhook Signature Verification
- **Severity**: **HIGH (CVSS 7.5)**
- **Vulnerability Category**: Broken Authentication / Server-Side Request Forgery Risk
- **Locations**:
  - `server/src/index.ts` (Raw body buffer capture before JSON parsing)
  - `server/src/routes/whatsapp.ts` (`verifyMetaWebhookSignature`, `POST /api/whatsapp/webhook`, `POST /api/gyms/whatsapp/webhook`)
- **Remediation Implemented**:
  1. **Raw Body Buffer Capture:** Configured Express JSON middleware with `verify: (req, _res, buf) => { req.rawBody = buf; }`, preserving original request bytes for signature verification while maintaining normal JSON parsing for all routes.
  2. **Timing-Safe HMAC-SHA256:** Validates `X-Hub-Signature-256` using HMAC-SHA256 against `META_WA_APP_SECRET`. Enforces `sha256=` prefix and 64-character hex length format before using `crypto.timingSafeEqual` to prevent timing attacks.
  3. **Production Fail-Closed Guard:** In `NODE_ENV === 'production'`, if `META_WA_APP_SECRET` is missing, the middleware fails closed immediately with HTTP 500 (`Server Configuration Error: Webhook app secret not configured.`).
  4. **Tampered Payload Rejection:** Modifying even a single byte of the request body after signature calculation invalidates the digest and triggers an immediate HTTP 401 Unauthorized rejection.
  5. **Unified Security across Both Routes:** Shared middleware protects both `/api/whatsapp/webhook` and `/api/gyms/whatsapp/webhook`.
- **Status**: **CLOSED (FIXED AND RETESTED)**
- **Automated Regression Evidence (`server/test/security_regression.cjs`)**:
  - Valid signature on primary route (`/api/whatsapp/webhook`): HTTP 200 (PASS)
  - Valid signature on secondary route (`/api/gyms/whatsapp/webhook`): HTTP 200 (PASS)
  - Invalid signature: HTTP 401 Unauthorized (PASS)
  - Missing signature header: HTTP 401 Unauthorized (PASS)
  - Modified request body after signing (tampered raw payload): HTTP 401 Unauthorized (PASS)
  - Missing production `META_WA_APP_SECRET`: Fails closed with HTTP 500 (PASS)

---

### SEC-02: Trainer Assignment & Cross-Gym Authorization Scoping
- **Severity**: **MEDIUM (CVSS 5.3)**
- **Vulnerability Category**: Broken Object Level Authorization (BOLA)
- **Location**: [server/src/routes/gyms.ts](file:///C:/Users/sasidhar/OneDrive/Desktop/SHADOW%20HUNTER%20FITNESS/server/src/routes/gyms.ts#L1180-L1210) (`GET /:id/pt/sessions`)
- **Remediation Implemented**:
  1. Enforces strict session scoping for callers with trainer roles: Only sessions where `s.trainerId === req.user.id` or `s.trainerName === profile.fullName` are returned.
  2. Restricts cross-gym facility access: If a trainer or gym owner attempts to access personal training sessions of a gym facility they do not belong to (`userGymId !== gymId`), the request is rejected with **HTTP 403 Forbidden**.
  3. Preserves full facility visibility for authorized Gym Owners and Super Admins.
- **Status**: **CLOSED (FIXED AND RETESTED)**
- **Automated Regression Evidence (`server/test/security_regression.cjs`)**:
  - Trainer A receives only 2 assigned sessions (`pt-sess-1`, `pt-sess-2`) (PASS)
  - Trainer B's session (`pt-sess-3`) is strictly excluded from Trainer A (PASS)
  - Trainer B receives only 1 assigned session (`pt-sess-3`) (PASS)
  - Trainer accessing foreign gym: HTTP 403 Forbidden (PASS)
  - Gym Owner accessing foreign gym: HTTP 403 Forbidden (PASS)

---

### SEC-03: Startup-Blocking Production JWT Secret Guard
- **Severity**: **HIGH (CVSS 8.2)**
- **Vulnerability Category**: Cryptographic Failure / Broken Authentication
- **Location**: [server/src/middleware/auth.ts](file:///C:/Users/sasidhar/OneDrive/Desktop/SHADOW%20HUNTER%20FITNESS/server/src/middleware/auth.ts#L15-L20)
- **Remediation Implemented**:
  Elevated the production JWT secret check from a warning-only message to a **startup-blocking fatal Error**:
  ```ts
  const JWT_SECRET = process.env.JWT_SECRET || 'shadow_hunter_fitness_super_secure_jwt_secret_2025_prod_key';

  if (process.env.NODE_ENV === 'production' && (!process.env.JWT_SECRET || process.env.JWT_SECRET === 'shadow_hunter_fitness_super_secure_jwt_secret_2025_prod_key')) {
    throw new Error('FATAL SECURITY ERROR: Strong customized JWT_SECRET environment variable is mandatory for commercial production.');
  }
  ```
- **Status**: **CLOSED (FIXED AND RETESTED)**
- **Automated Regression Evidence (`server/test/security_regression.cjs`)**:
  - Missing or default `JWT_SECRET` in `NODE_ENV === 'production'` throws fatal startup error (PASS).

---

### SEC-04: Database Concurrency, Backup Restoration & Audit Log Immutability
- **Severity**: **MEDIUM (CVSS 6.1)**
- **Vulnerability Category**: Race Condition / Data Integrity Loss / Audit Log Tampering
- **Locations**:
  - `server/src/db/store.ts` (`save()`, `createBackup()`, `listBackups()`, `restoreBackup()`, `addAuditLog()`)
  - `server/src/routes/admin.ts` (`/api/admin/backups/*`, `/api/admin/audit-logs`)
- **Inspection Findings**:
  - **Empirical Concurrency Testing (`server/test/db_concurrency_test.cjs`)**: 30 rapid parallel writes completed with 100% HTTP success. File integrity check verified `db.json` remained valid JSON without corruption.
  - **Atomic Snapshots**: `createBackup(label)` writes complete JSON snapshots to `/data/backups/db-backup-<timestamp>-<label>.json` and records audit entries.
  - **Corrupted Snapshot Defense**: `restoreBackup(filename)` strictly validates core schema tables (`users`, `userProfiles`, `gyms`). Tested corrupted backup missing `userProfiles`: rejected with **HTTP 400 Bad Request** before altering in-memory state.
  - **Audit Log API Immutability**: Verified **zero** mutating API endpoints (`POST`, `PUT`, `DELETE`) exist for audit logs. Logs are strictly append-only in code via `dbStore.addAuditLog()`.
  - **Residual Tampering Risks**:
    1. Direct filesystem access allows raw edits to `db.json`.
    2. Restoring an older valid backup snapshot overwrites newer audit entries.
    3. Multi-instance concurrency: Separate container instances cannot share an in-memory JSON database.
- **Status**: **INSPECTED & SCHEDULED FOR P1 COMMERCIAL RELEASE**
- **Action Plan**:
  - Implement write-to-temp and atomic rename (`fs.renameSync`) for single-instance operations.
  - Transition to dual-driver PostgreSQL database adapter for production multi-instance autoscaling.

---

### SEC-05: Plaintext Password Seed Hashes in Database & Source Code
- **Severity**: **CRITICAL (CVSS 9.1)**
- **Vulnerability Category**: Cryptographic Failure
- **Locations**:
  - `server/data/db.json`
  - `server/src/db/store.ts` (`createInitialData()`)
- **Remediation Implemented**:
  1. Ran `server/scripts/migratePasswords.js` to hash all user accounts in `server/data/db.json` with 10-round bcrypt.
  2. Updated `createInitialData()` in `server/src/db/store.ts` to use precomputed bcrypt hashes (`$2a$10$...`) for seed accounts (`user-admin-1`, `user-owner-1`, `user-member-1`, `user-athlete-1`) instead of plaintext strings.
- **Status**: **CLOSED (FIXED AND RETESTED)**
- **Automated Regression Evidence (`server/test/security_regression.cjs`)**:
  - Scanned all registered users in `db.json`: **0 plaintext passwords detected**, 100% bcrypt hashes (PASS).

---

### SEC-06: Razorpay Payment Signature Verification & Webhook Secret Separation
- **Severity**: **HIGH (CVSS 7.8)**
- **Vulnerability Category**: Cryptographic Failure / Payment Replay & Forgery
- **Location**: [server/src/routes/subscriptions.ts](file:///C:/Users/sasidhar/OneDrive/Desktop/SHADOW%20HUNTER%20FITNESS/server/src/routes/subscriptions.ts) (`/create-order`, `/verify-payment`, `/payment-cancelled`, `/webhook`)
- **Remediation Implemented**:
  1. **Strict Test Mode Guard:** `ensureTestModeOnly()` blocks keys starting with `rzp_live_` with HTTP 403 Forbidden.
  2. **Zero Secret Leakage:** `POST /create-order` returns only `orderId`, `amountInr`, `currency`, `planName`, and public `keyId`. Never exposes `RAZORPAY_KEY_SECRET`.
  3. **Timing-Safe HMAC-SHA256 Verification:** Verifies `${razorpay_order_id}|${razorpay_payment_id}` using `crypto.timingSafeEqual` after strict byte length validation.
  4. **Duplicate Replay Attack Prevention:** Looks up existing successful transactions with `razorpayPaymentId === razorpay_payment_id`. Duplicate attempts are rejected with **HTTP 409 Conflict**.
  5. **Post-Verification State Mutation:** `profile.subscriptionTier` is only upgraded after HMAC signature validation succeeds.
  6. **Checkout Cancellation Flow:** `POST /payment-cancelled` records failed transactions and audit logs without mutating subscription tiers.
  7. **Distinct Webhook Secret Enforcement:** `/api/subscriptions/webhook` requires `RAZORPAY_WEBHOOK_SECRET` and strictly refuses to fall back or reuse `RAZORPAY_KEY_SECRET`, failing closed with **HTTP 500** if unconfigured.
- **Status**: **CLOSED (FIXED AND RETESTED)**
- **Automated Regression Evidence (`server/test/razorpay_test.cjs`)**:
  - 36 assertions passing (100% PASS across order creation, discount calculation, tamper rejection, duplicate rejection, cancellation, and transaction ledger recording).

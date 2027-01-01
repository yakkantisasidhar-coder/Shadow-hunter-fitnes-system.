# SHADOW HUNTER FITNESS SYSTEM — Security Penetration Test & QA Report

**Date:** 2027-01-01  
**Scope:** Authorized static security review, route/middleware inspection, dependency audit, header/rate-limit hardening, and build verification across frontend (`client/`), backend (`server/`), and deployment configs.  
**Constraint:** No destructive tests, real Razorpay charges, or live production database modifications were performed.

---

## A. Executive Summary

| Metric | Result |
|---|---|
| High/Critical prod dependency vulns (`server`) | **0** (`npm audit --omit=dev --audit-level=high`) |
| High/Critical prod dependency vulns (`client`) | **0** (`npm audit --omit=dev --audit-level=high`) |
| Dangerous client XSS sinks (`dangerouslySetInnerHTML`, `innerHTML`, `eval`, `document.write`) | **0** matches |
| Confirmed local hardening gaps fixed in this pass | **3** (registration rate limiting, Express fingerprinting, COOP / Cross-Domain policy headers) |
| Overall Assessment | **HARDENED — PRODUCTION DASHBOARD CHECKS PENDING** |

---

## B. Testing Scope & Methods

- **Frontend:** `client/src/**/*.{ts,tsx}` (auth context, API client, storage usage, XSS sink scan, role-gated navigation).
- **Backend:** `server/src/index.ts`, `server/src/middleware/auth.ts`, `server/src/routes/admin.ts`, `server/src/routes/auth.ts`, `server/src/routes/gyms.ts`, `server/src/routes/notifications.ts`.
- **Database / RLS:** Repository context isolation (`withDbContext`) and row-level ownership checks on notifications, admin suspension, and gym authorization.
- **Dependencies:** `npm audit --omit=dev --audit-level=high` for both `server` and `client`.
- **Limitations:** No live DAST/fuzzing was run against Render/Vercel production URLs or live Supabase data; manual dashboard checks remain documented in Section K.

---

## C. Vulnerability Register

| ID | Title | Severity | Component | Root Cause | Implemented Fix | Retest |
|---|---|---|---|---|---|---|
| **SH-SEC-01** | Missing rate limit on `/api/auth/register` | **Medium** | `server/src/index.ts` | Registration path was omitted from the `auth_sensitive` rate limiter array | Added `'/api/auth/register'` to the `auth_sensitive` rate limiter (15 req / 60s) | Verified via code review & `server` `tsc` build |
| **SH-SEC-02** | Express `X-Powered-By` fingerprinting header enabled | **Low** | `server/src/index.ts` | Default Express header exposed stack name | Added `app.disable('x-powered-by')` | Verified via code review & `server` `tsc` build |
| **SH-SEC-03** | Missing `X-Permitted-Cross-Domain-Policies` & `Cross-Origin-Opener-Policy` headers | **Low** | `server/src/index.ts` | Security header middleware lacked COOP/cross-domain policy | Added `X-Permitted-Cross-Domain-Policies: none` and `Cross-Origin-Opener-Policy: same-origin-allow-popups` (keeps Google Sign-In popup functional) | Verified via code review & `server` `tsc` build |
| **SH-SEC-04** | PG `adminRepository.listUsers()` snake_case mismatch broke suspension targeting & status display | **High** | `server/src/db/repositories/adminRepository.ts` | Raw PG rows omitted `id` / `isSuspended` camelCase keys | Fixed in commit `43e8d1e` with camelCase mapping, `super_admin` guard (`403`), `token_version` + `sessions_revoked_at` revocation | Previously built & pushed (`43e8d1e`) |

---

## D. Authentication QA

- **JWT Secret Enforcement:** `server/src/middleware/auth.ts` throws fatal startup error in production if `JWT_SECRET` is missing or `< 32` chars; no static fallback secret embedded.
- **Dual Auth Verification:** Firebase ID tokens verified server-side via Firebase Admin SDK; custom JWTs checked for signature, expiry, `sessionsRevokedAt`, and `tokenVersion`.
- **Suspension Enforcement:** `requireAuth()` blocks `!isActive || isSuspended` with HTTP `403` for both Firebase and JWT sessions.
- **Google Sign-In:** Friendly error handling for popup cancellation, blocked popups, unauthorized domains, and account credential conflicts.

---

## E. Authorization QA (Role Boundaries)

- **Super Admin (`/api/admin/*`):** Router-level `adminRouter.use(requireAuth, requireSuperAdmin)` independently protects all admin routes regardless of frontend state.
- **Notifications (`/api/notifications/*`):** Read, mark-read, mark-all-read, and delete queries strictly filter by `user_id = req.user.id`.
- **Gym Ownership:** `POST /api/gyms/register` enforces active `gym_owner` grant (`403`) and active paid subscription (`402`), sets `status: 'pending'` without auto-approval.
- **Public Gym Directory (`GET /api/gyms`, `GET /api/gyms/:id`):** Intentionally public and sanitized via `sanitizePublicGymRecord` / `sanitizePublicGymTrainer`.

---

## F. API Security QA

- Request body size capped at `10mb` with raw byte capture for cryptographic webhook signature verification.
- Production global error handler masks internal 500 error details (`Internal Server Error`) and sanitizes PG error messages.
- CORS enforces normalized origin allowlist from `CORS_ORIGIN` / `FRONTEND_URL` and rejects disallowed origins with HTTP `403`.
- Global API limiter + targeted `/api/auth/login` + `/api/auth/register` / OTP / reset limiters active.

---

## G. Database Security QA

- Runtime app connects as non-superuser role (`shadow_app_runtime`, `BYPASSRLS = false`) with context-scoped `withDbContext()`.
- Sensitive bank payout numbers encrypted with AES-256-GCM (`PAYOUT_ENCRYPTION_KEY`) and masked in API responses.
- No live Supabase migrations or destructive queries were executed in this audit.

---

## H. Payment Security QA

- Razorpay webhook verifies raw body HMAC signatures before activating subscriptions.
- No live charges, refunds, or credential changes were performed.

---

## I. Frontend Security QA

- `0` unsafe DOM injection sinks (`dangerouslySetInnerHTML`, `innerHTML`, `eval`, `new Function`, `document.write`) found.
- `localStorage` stores only session token/user ID, theme preference, featured badge IDs, and non-sensitive local daily hydration/step fallbacks.
- `0` high/critical production dependency vulnerabilities.

---

## J. Regression Testing & Build Verification

- `npm --prefix server run build` (`tsc`): Verified after edits.
- `npm --prefix client run build` (`tsc && npx vite build`): Verified (`✓ built in 6.08s` in commit `b1269bc`).
- Existing server tests: Run separately during release checks; note any environment-dependent live DB tests require configured credentials.

---

## K. Remaining Risks & Production Checks Required

1. **Firebase Console:** Confirm `shadow-hunter-fitnes-system.vercel.app` is listed in Authorized Domains.
2. **Render Env Vars:** Ensure `CORS_ORIGIN`, `FRONTEND_URL`, `JWT_SECRET` (32+ chars), `GEMINI_API_KEY`, `PAYOUT_ENCRYPTION_KEY`, and `RESEND_API_KEY` are configured in production.
3. **Full Content-Security-Policy (CSP):** Intentionally not enabled globally yet without live staging verification to avoid breaking Firebase Auth popups, Razorpay Checkout, Google Fonts, or Unsplash imagery.
4. **Migration `019` (`gym_payout_management`):** Prepared locally; execute on live Supabase only with explicit owner approval.
5. **Web Push (VAPID) Background Notifications:** Requires separate VAPID key provisioning and subscription table migration if true closed-app push is needed.

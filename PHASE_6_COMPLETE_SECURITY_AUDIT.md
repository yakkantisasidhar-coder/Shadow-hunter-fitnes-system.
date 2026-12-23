# SHADOW HUNTER FITNESS SYSTEM
## Phase 6 — Complete Security & Production Readiness Audit

**Date:** 2026-12-14  
**Auditor Role:** Senior Backend Architect / PostgreSQL Security Engineer / Firebase Auth Specialist / SaaS Production Auditor  
**Audit Mode:** Strictly Read-Only (zero source edits, zero migrations created, zero SQL executed, zero Supabase modifications, zero env changes, zero secrets exposed)  
**Active Default Backend:** `DB_BACKEND=json` (`server/data/db.json` untouched)  
**Production Readiness Verdict:** **NOT PRODUCTION-READY** — Critical & High security, auth, multi-tenant RLS, migration-governance, and live-verification blockers must be resolved before commercial cutover.

---

## 1. Executive Summary

| Severity | Confirmed | Suspected / Unverified | Total |
|---|---:|---:|---:|
| **Critical** | 8 | 0 | **8** |
| **High** | 7 | 0 | **7** |
| **Medium** | 6 | 1 | **7** |
| **Low** | 2 | 0 | **2** |
| **Total** | **23** | **1** | **24** |

### Key Positive Controls Verified
- **SQL Injection (Repositories):** Scanning `server/src/db/repositories/*.ts` found `0` interpolated `query(...${...})` calls; repositories use parameterized SQL (`$1`, `$2`, ...).
- **Dedicated Runtime Connection:** `server/src/db/pg.ts` (L74–L79) strictly requires `RUNTIME_DATABASE_URL` with zero fallback to `DATABASE_URL`.
- **Fail-Fast Startup & Health Check:** `server/src/index.ts` (L123–L127, L172–L185) and `server/src/db/lifecycle.ts` (L51–L176) initialize the pool before `app.listen()`, expose `GET /api/health` (HTTP `503` on PG failure), and implement idempotent graceful shutdown.
- **Webhook Raw-Body HMAC Verification:** `server/src/routes/subscriptions.ts` (L360–L381) fails closed if `RAZORPAY_WEBHOOK_SECRET` is missing and validates raw bytes with `crypto.timingSafeEqual`.
- **PostgreSQL Firebase Resolver (`004`):** `app.resolve_auth_by_firebase_uid` (`004_pre_auth_resolver.sql:L47–L95`) only links unlinked accounts (`u.firebase_uid IS NULL`) when verified email is supplied (`authResolver.ts:L75`).

---

## 2. Detailed Security Findings

### P6-01 — Self-Assigned Role Privilege Escalation in `/api/auth/register`
- **Severity:** **Critical**
- **Status:** Confirmed
- **Location:** `server/src/routes/auth.ts:257, 287, 295–300`
- **Technical Problem:** `role = 'individual'` is read directly from `req.body` and written verbatim to both `userProfiles` and `users` without an allowlist check. An unauthenticated caller can register with `"role": "super_admin"`, `"gym_owner"`, or `"trainer"` and immediately receive a signed JWT with that privilege.
- **Business/Security Impact:** Complete platform takeover by any unauthenticated attacker.
- **Recommended Forward-Only Correction:** Hardcode registration role to `'individual'` (ignore or reject any privileged `role` supplied in `req.body`). Elevated roles must be assigned only through verified administrative or gym-onboarding workflows.
- **Required Automated Tests:** Negative tests asserting `POST /api/auth/register` with `role: 'super_admin'`, `'gym_owner'`, `'trainer'` either rejects with `400/403` or stores `'individual'`.
- **Required Live Verification:** Re-test registration against live PostgreSQL once `/register` supports `DB_BACKEND=postgres`.

### P6-02 — Live Password Reset Token Returned in API Response
- **Severity:** **Critical**
- **Status:** Confirmed
- **Location:** `server/src/routes/auth.ts:371–406` (specifically `L405`: `simulatedResetToken: resetToken`)
- **Technical Problem:** `/forgot-password` returns the actual live `resetToken` directly in the HTTP response body, enabling instant takeover of any account by email address. It also uses non-cryptographic `Date.now()` + `Math.random()` (`L377`), stores tokens in plaintext (`L380–L383`), and returns different responses when an email exists vs. does not exist (`L374` vs `L404`), allowing user enumeration.
- **Business/Security Impact:** Full account takeover of any user (including `super_admin` and `gym_owner`) without email access.
- **Recommended Forward-Only Correction:** Remove `simulatedResetToken` from the API response completely; generate tokens with `crypto.randomBytes(32).toString('hex')`; store only SHA-256 hashes with expiry; return an identical generic message regardless of email existence; revoke active sessions upon password reset.
- **Required Automated Tests:** Assert response never contains reset tokens, identical response for existing/non-existing emails, token expiry, single-use enforcement, and session invalidation after reset.
- **Required Live Verification:** End-to-end SMTP reset flow in staging without leaking tokens in logs or responses.

### P6-03 — Insecure Email-Based Account Linking in `/api/auth/firebase-login`
- **Severity:** **Critical**
- **Status:** Confirmed
- **Location:** `server/src/routes/auth.ts:98, 109–125`
- **Technical Problem:** `/firebase-login` computes `emailVerified = fbDecoded.email_verified || false` (`L98`) but **never checks `emailVerified === true`** before matching an existing user by email (`L110–L114`) and linking `firebaseUid` (`L123–L125`). Also has zero PostgreSQL branch and uses `Math.random()` (`L169`) for placeholder passwords.
- **Business/Security Impact:** Attackers registering an unverified Firebase email can hijack existing accounts by email address.
- **Recommended Forward-Only Correction:** Require `emailVerified === true` before email matching/linking, refuse linking if the target account already has a different `firebaseUid`, use `crypto.randomBytes(32)` for managed random passwords, and implement the PostgreSQL branch using `app.resolve_auth_by_firebase_uid`.
- **Required Automated Tests:** Verify unverified Firebase email cannot link or log into an existing account; verify already-linked account rejects a different Firebase UID.
- **Required Live Verification:** Test live Firebase token login and linking against PostgreSQL under `shadow_app_runtime`.

### P6-04 — `app.book_group_class()` Lacks Caller Authorization & `p_user_id` Validation
- **Severity:** **Critical**
- **Status:** Confirmed
- **Location:** `server/src/db/sql/002_gym_trainer_pt_classes.sql:296–367`
- **Technical Problem:** `SECURITY DEFINER` function `app.book_group_class(...)` never checks `app.current_user_id()`, never validates that `p_user_id = app.current_user_id()` (for self-booking), never verifies `app.has_gym_role(p_gym_id, ...)` (for staff/guest booking), and never checks gym membership or `app.current_gym_id()`.
- **Business/Security Impact:** Cross-gym booking manipulation, unauthorized enrollment of arbitrary users, and class capacity exhaustion (DoS).
- **Recommended Forward-Only Correction:** Forward-only migration replacing `app.book_group_class(...)` to require `app.current_user_id() IS NOT NULL` and authorize either (a) `p_booking_type = 'registered'` with `p_user_id = app.current_user_id()` (and gym membership/public policy as intended), or (b) `app.has_gym_role(p_gym_id, 'gym_owner', 'manager', 'trainer', 'receptionist')` or `app.is_super_admin()`.
- **Required Automated Tests:** Negative tests for unauthenticated caller, mismatched `p_user_id`, and cross-gym guest/member booking.
- **Required Live Verification:** Test `app.book_group_class()` inside `BEGIN ... ROLLBACK` as `shadow_app_runtime` with Gym A / Gym B synthetic contexts.

### P6-05 — `app.claim_trainer_profile()` Allows Any User to Hijack Unclaimed Trainers
- **Severity:** **Critical**
- **Status:** Confirmed
- **Location:** `server/src/db/sql/002_gym_trainer_pt_classes.sql:369–410`
- **Technical Problem:** Checks only that `app.current_user_id()` is non-null and `v_trainer.user_id IS NULL`. Performs no email match, no gym membership check, no invite token validation, and no owner/admin approval.
- **Business/Security Impact:** Any authenticated user can hijack any unclaimed trainer profile in any gym across the platform and gain access to that trainer's clients (`listAssignedClients` checks `t.user_id = $3`).
- **Recommended Forward-Only Correction:** Require a cryptographically verified invite/claim token or verified email match (`LOWER(u.email) = LOWER(v_trainer.email)` with `u.is_verified = TRUE`) plus active gym association or owner approval.
- **Required Automated Tests:** Reject claim by unrelated user, wrong email, unverified email, and already-claimed trainer.
- **Required Live Verification:** Verify inside `BEGIN ... ROLLBACK` as `shadow_app_runtime`.

### P6-06 — `public.users` & `public.user_profiles` RLS Allows Self-Escalation of `role` / `is_active` / `is_verified`
- **Severity:** **Critical**
- **Status:** Confirmed
- **Location:** `server/src/db/sql/004_pre_auth_resolver.sql:16–21, 31–36`
- **Technical Problem:** `policy_users_insert` and `policy_users_update` check only `id = app.current_user_id() OR app.is_super_admin()` without column-level restrictions or `WITH CHECK` guards preventing a non-admin from changing `role`, `is_active`, or `is_verified`. Similarly, `policy_user_profiles_update` does not prevent changing `role`, `is_suspended`, or `subscription_tier`.
- **Business/Security Impact:** If any endpoint passes user-controlled fields into an `UPDATE`, or a query is misused, a normal user can escalate to `super_admin` or unsuspend themselves at the database level.
- **Recommended Forward-Only Correction:** Enforce column-level `REVOKE UPDATE (...)` or a `BEFORE UPDATE` trigger / hardened `WITH CHECK` blocking non-super-admins from modifying `role`, `is_active`, `is_verified`, `is_suspended`, `subscription_tier`, `token_version`, and `sessions_revoked_at`.
- **Required Automated Tests:** Verify non-super-admin `UPDATE public.users SET role = 'super_admin'` fails.
- **Required Live Verification:** Execute negative `UPDATE` inside `BEGIN ... ROLLBACK` as `shadow_app_runtime`.

### P6-07 — Audit Log Spoofing via Permissive `INSERT` RLS Policy
- **Severity:** **Critical**
- **Status:** Confirmed
- **Location:** `server/src/db/sql/001_core_schema.sql:209–210`
- **Technical Problem:** `policy_audit_logs_insert` uses `FOR INSERT WITH CHECK (app.current_user_id() IS NOT NULL OR app.is_super_admin());`. Any authenticated user can insert forged records impersonating another `actor_id`, `actor_email`, `actor_role`, `user_id`, or `gym_id`.
- **Business/Security Impact:** Destruction of audit trail integrity, repudiation risk, and cross-gym compliance pollution.
- **Recommended Forward-Only Correction:** Enforce `actor_id = app.current_user_id()` (and `gym_id IS NULL OR gym_id = app.current_gym_id()` unless `app.is_super_admin()`), or restrict writes to a `SECURITY DEFINER` `app.write_audit_log(...)` helper deriving `actor_id` server-side.
- **Required Automated Tests:** Reject inserts where `actor_id <> current_user_id` or `gym_id` belongs to another gym.
- **Required Live Verification:** Negative `INSERT` test inside `BEGIN ... ROLLBACK` as `shadow_app_runtime`.

### P6-08 — PostgreSQL JWT Session Revocation Completely Absent & JSON Version Check Bypassable
- **Severity:** **Critical**
- **Status:** Confirmed
- **Location:** `server/src/db/sql/001_core_schema.sql:39–82`; `server/src/db/sql/004_pre_auth_resolver.sql:99–127`; `server/src/middleware/auth.ts:97–108, 126`
- **Technical Problem:** `public.users` and `public.user_profiles` lack `token_version` and `sessions_revoked_at` columns. `app.resolve_auth_by_jwt_user` returns neither, and `auth.ts` skips all revocation checks in PostgreSQL mode (`L97–L108`). Additionally, JSON mode (`L126`) checks `if (profile?.tokenVersion && decoded.tokenVersion && decoded.tokenVersion < profile.tokenVersion)` — a JWT without `tokenVersion` bypasses the check.
- **Business/Security Impact:** Revoked, stolen, or post-password-change JWTs remain valid for up to `7d` in PostgreSQL mode.
- **Recommended Forward-Only Correction:** Add `token_version INTEGER NOT NULL DEFAULT 1` and `sessions_revoked_at TIMESTAMPTZ NULL` to `public.users` (forward-only migration); return them from `app.resolve_auth_by_jwt_user`; enforce strict version & `iat` checks in `auth.ts` (rejecting tokens missing `tokenVersion` when server version > 0); bump on logout-all, password change, password reset, and account deletion.
- **Required Automated Tests:** Old JWT rejected after revoke/password-change/reset; JWT missing `tokenVersion` rejected.
- **Required Live Verification:** Verify live revocation flow under `shadow_app_runtime`.

---

### P6-09 — `user_profiles.is_suspended` Not Checked in PostgreSQL Auth
- **Severity:** **High**
- **Status:** Confirmed
- **Location:** `server/src/db/sql/004_pre_auth_resolver.sql:47–127`; `server/src/middleware/auth.ts:52–66, 97–108`; `server/src/db/repositories/authResolver.ts:5–54`
- **Technical Problem:** Both `resolve_auth_by_firebase_uid` and `resolve_auth_by_jwt_user` return only `u.is_active` and never return or check `p.is_suspended` (`user_profiles.is_suspended` exists at `001_core_schema.sql:76`).
- **Business/Security Impact:** Users suspended via `user_profiles.is_suspended = TRUE` remain fully authenticated in PostgreSQL mode if `users.is_active` is still `TRUE`.
- **Recommended Forward-Only Correction:** Return `COALESCE(p.is_suspended, FALSE) AS is_suspended` from both resolvers and reject when `!resolved.isActive || resolved.isSuspended`.
- **Required Automated Tests:** Verify user with `is_active=true, is_suspended=true` gets HTTP `403` in both Firebase and JWT PostgreSQL auth paths.
- **Required Live Verification:** Verify inside `BEGIN ... ROLLBACK` as `shadow_app_runtime`.

### P6-10 — Auth & Challenges Routes Remain JSON-Only in PostgreSQL Mode
- **Severity:** **High**
- **Status:** Confirmed
- **Location:** `server/src/routes/auth.ts` (12/14 endpoints: `/login`, `/firebase-login`, `/register`, `/verify-email`, `/forgot-password`, `/reset-password`, `/switch-account`, `/privacy-settings`, `/export-my-data`, `/revoke-all-sessions`, `/delete-account`, `/change-password`); `server/src/routes/challenges.ts` (0 PG branches); `server/src/routes/subscriptions.ts:58–75, 457–505` (`/verify-discount-code`, `/payment-history`, `/my-subscription`)
- **Technical Problem:** Even when `DB_BACKEND=postgres`, these routes read/write `dbStore` (`server/data/db.json`) exclusively.
- **Business/Security Impact:** Split-brain data corruption, auth/payment divergence, and inability to deploy safely with PostgreSQL.
- **Recommended Forward-Only Correction:** Migrate all remaining routes to PostgreSQL repositories with `getActiveBackend() === 'postgres'` branches and strict error handling (no silent JSON fallback).
- **Required Automated Tests:** Route-level integration tests verifying `DB_BACKEND=postgres` executes zero `dbStore` calls.
- **Required Live Verification:** Full staging smoke test of all auth, challenges, and subscription endpoints on PostgreSQL.

### P6-11 — Cross-Role Write Over-Permissiveness in `002` & `003` Tenant RLS Policies
- **Severity:** **High**
- **Status:** Confirmed
- **Location:** `server/src/db/sql/002_gym_trainer_pt_classes.sql:427–462`; `server/src/db/sql/003_fitness_billing_whatsapp.sql:427–435`
- **Technical Problem:** Policies such as `policy_gym_trainers_write`, `policy_trainer_avail_iso`, `policy_pt_packages_iso`, `policy_pt_sessions_iso`, `policy_gym_attendance_iso`, `policy_gym_brandings_iso`, `policy_gym_gallery_iso`, `policy_team_members_iso`, `policy_team_invites_iso`, `policy_gym_entitlements_iso`, `policy_gym_invoices_iso`, and `policy_gym_payments_iso` check `gym_id = app.current_gym_id() OR app.is_super_admin()` without `app.has_gym_role(...)` or separate `WITH CHECK` clauses.
- **Business/Security Impact:** Any context carrying `app.current_gym_id` (even a non-owner member/receptionist if a bug sets `gymId`) can mutate sensitive gym tables (`team_members`, `team_invites`, `gym_entitlements`, `gym_invoices`, `gym_payments`).
- **Recommended Forward-Only Correction:** Add explicit `USING` + `WITH CHECK` clauses incorporating `app.has_gym_role(gym_id, ...)` matching least-privilege roles per table.
- **Required Automated Tests:** Negative cross-role tests verifying a `gym_member` or `trainer` cannot mutate `team_members`, `gym_entitlements`, or `gym_invoices`.
- **Required Live Verification:** Test with synthetic Gym A/B roles inside `BEGIN ... ROLLBACK` as `shadow_app_runtime`.

### P6-12 — Firebase ID Token Revocation Not Checked (`checkRevoked`)
- **Severity:** **High**
- **Status:** Confirmed
- **Location:** `server/src/config/firebase.ts:93`
- **Technical Problem:** `auth.verifyIdToken(token)` is called without `checkRevoked = true` (`verifyIdToken(token, true)`).
- **Business/Security Impact:** Revoked Firebase sessions (compromised accounts, disabled users, password resets in Firebase) stay valid until token expiry (~1 hour).
- **Recommended Forward-Only Correction:** Call `await auth.verifyIdToken(token, true)` in production and explicitly handle `auth/id-token-revoked` and `auth/user-disabled` with HTTP `401/403`.
- **Required Automated Tests:** Mock revoked token error and confirm HTTP `401` rejection without falling through to Custom JWT silently.
- **Required Live Verification:** Test revoking a Firebase test user's refresh tokens and verifying rejection.

### P6-13 — `mock_fb_token_` Auth Bypass Active Whenever `NODE_ENV !== 'production'`
- **Severity:** **High**
- **Status:** Confirmed
- **Location:** `server/src/config/firebase.ts:97–99, 105–107, 112–140`
- **Technical Problem:** Any bearer token prefixed with `mock_fb_token_` is accepted as a verified `email_verified: true` Firebase token whenever `NODE_ENV !== 'production'`.
- **Business/Security Impact:** If a staging or misconfigured production instance omits `NODE_ENV=production`, anyone can impersonate any user (including `super_admin`) using a crafted string.
- **Recommended Forward-Only Correction:** Restrict mock tokens strictly to `process.env.NODE_ENV === 'test' && process.env.ALLOW_MOCK_FIREBASE === 'true'` (never default-enabled in `development` or staging).
- **Required Automated Tests:** Verify `mock_fb_token_` is rejected when `NODE_ENV` is `'development'`, `'staging'`, or `'production'`.
- **Required Live Verification:** Confirm staging rejects `mock_fb_token_` with HTTP `401`.

### P6-14 — Mass Assignment in JSON `PUT /api/auth/profile`
- **Severity:** **High**
- **Status:** Confirmed
- **Location:** `server/src/routes/auth.ts:491–498`
- **Technical Problem:** `const updated = { ...currentProfile, ...req.body, id, email, role, updatedAt };` allows callers to overwrite `isSuspended`, `isVerified`, `subscriptionTier`, `gymAccess`, `gymId`, `gymStatus`, `tokenVersion`, `sessionsRevokedAt`, and `subRoles` in JSON mode.
- **Business/Security Impact:** Complete privilege escalation, suspension bypass, and free subscription activation in JSON mode.
- **Recommended Forward-Only Correction:** Explicitly pick only allowlisted editable profile fields (`fullName`, `age`, `gender`, `height`, `currentWeight`, `targetWeight`, `fitnessExperience`, `fitnessGoal`, `workoutLocation`, `activityLevel`, `dietaryPreferences`, `availableWorkoutTime`, `publicDisplayName`, `publicBio`, `customAvatarUrl`).
- **Required Automated Tests:** Assert `PUT /api/auth/profile` ignores `isSuspended`, `subscriptionTier`, `gymAccess`, `tokenVersion`, `subRoles`.
- **Required Live Verification:** Verify the PostgreSQL `userProfileRepository.updateOwnProfile` uses the exact same field allowlist.

### P6-15 — No Migration Runner or Schema Migration History Table
- **Severity:** **High**
- **Status:** Confirmed
- **Location:** `server/src/db/sql/` (`001`–`009`); `server/src/db/lifecycle.ts`
- **Technical Problem:** Migrations `001`–`009` are manual SQL files with no automated runner, no `schema_migrations` tracking table, and no checksum verification. (For example, `009_trainer_public_profile.sql` exists on disk, and live drift previously occurred with `relrowsecurity=true` on the 4 global catalogs and `service_role` retaining `TRUNCATE`.)
- **Business/Security Impact:** High risk of environment drift, skipped or out-of-order migrations, and undetected schema mismatches between staging and production.
- **Recommended Forward-Only Correction:** Introduce a versioned migration history table (`app.schema_migrations` with filename, SHA-256 checksum, `applied_at`, `applied_by`) and a manual CLI migration runner that uses `DATABASE_URL` (never `RUNTIME_DATABASE_URL`).
- **Required Automated Tests:** Verify checksum mismatch detection, idempotent skip of applied migrations, and transaction rollback on failed migration.
- **Required Live Verification:** Audit live Supabase against `001`–`009` and baseline `app.schema_migrations` (do not assume `009` is applied without querying `information_schema.columns`).

---

### P6-16 — Production Deployment Misconfiguration (`render.yaml` & `Dockerfile`)
- **Severity:** **Medium**
- **Status:** Confirmed
- **Location:** `render.yaml:6, 19–20, 10–32`; `Dockerfile:45–46, 57`
- **Technical Problem:**
  - `render.yaml:20` sets `CORS_ORIGIN: "*"`.
  - `render.yaml:6` deploys in `region: oregon` while Supabase PostgreSQL is in Mumbai (`ap-south-1`).
  - `render.yaml` omits `DB_BACKEND`, `RUNTIME_DATABASE_URL`, `PG_SSL_CA`, `WA_TOKEN_ENCRYPTION_KEY`, `FIREBASE_*`, and `REQUIRE_FIREBASE`.
  - `Dockerfile` runs as `root` (no `USER node`), copies `server/src/db` (`L45`) and `server/data` (`L46`) into the runtime image.
- **Business/Security Impact:** Overly permissive CORS, high DB latency, missing runtime env vars, and increased container blast radius.
- **Recommended Forward-Only Correction:** Set explicit `CORS_ORIGIN` allowlist, align Render region to Singapore/closest to `ap-south-1`, declare required env var keys (`sync: false`), run container as non-root `USER node`, and exclude `server/src/db` / `server/data` from the runner stage when running on PostgreSQL.
- **Required Automated Tests:** CI check asserting no wildcard CORS in production config and non-root `USER` in `Dockerfile`.
- **Required Live Verification:** Verify `/api/health` and CORS headers on staging deployment.

### P6-17 — `public.gym_trainers` Table RLS Allows Direct Read of `email` & `public_contact`
- **Severity:** **Medium**
- **Status:** Confirmed
- **Location:** `server/src/db/sql/002_gym_trainer_pt_classes.sql:110, 430`; `server/src/db/repositories/trainerRepository.ts:39–55, 250–258`
- **Technical Problem:** While `listPublicGymTrainers` omits `email`/`public_contact` and `getPublicTrainerById` gates `public_contact` on `showContact === true` (good), the underlying RLS policy `policy_gym_trainers_select` (`is_active = TRUE`) allows any database session selecting `SELECT * FROM public.gym_trainers` to read raw `email` and `public_contact` regardless of consent.
- **Business/Security Impact:** Potential trainer PII exposure if any future query selects `*` from `public.gym_trainers` in a public route.
- **Recommended Forward-Only Correction:** Create a sanitized `public.trainer_public_profiles` view (mirroring `gym_public_directory`) that masks `public_contact` unless `showContact = true` and omits private `email`.
- **Required Automated Tests:** Assert public trainer queries never return `email` or unconsented `public_contact`.
- **Required Live Verification:** Confirm `trainer_public_profiles` view omits PII on live PostgreSQL.

### P6-18 — Razorpay Webhook Missing Deterministic Event ID Fallback & Default Amount `2999`
- **Severity:** **Medium**
- **Status:** Confirmed
- **Location:** `server/src/routes/subscriptions.ts:388, 397`
- **Technical Problem:** Uses `wh-${Date.now()}` if `x-razorpay-event-id` header is absent (defeating idempotency on retry) and defaults missing `paymentEntity?.amount` to `2999` instead of rejecting.
- **Business/Security Impact:** Duplicate webhook records on retries lacking the header; malformed webhook payloads accepted with hardcoded amount.
- **Recommended Forward-Only Correction:** Derive fallback `eventId` via SHA-256 hash of `rawBodyBuffer`, and reject missing/non-positive `paymentEntity.amount` with HTTP `400`.
- **Required Automated Tests:** Retry identical webhook without `x-razorpay-event-id` header and assert idempotent dedupe; missing amount rejected with `400`.
- **Required Live Verification:** Razorpay test-mode webhook retry test.

### P6-19 — Client-Supplied `razorpayOrderId` Accepted in `/api/subscriptions/create-order`
- **Severity:** **Medium**
- **Status:** Confirmed
- **Location:** `server/src/routes/subscriptions.ts:82, 89–92`
- **Technical Problem:** PostgreSQL `/create-order` accepts `razorpayOrderId` directly from `req.body`.
- **Business/Security Impact:** Allows clients to attempt order-ID collision or pre-seed arbitrary order IDs in `public.payments`.
- **Recommended Forward-Only Correction:** Generate order IDs strictly server-side via Razorpay Orders API (or server CSPRNG in test mode); ignore client-supplied `razorpayOrderId`.
- **Required Automated Tests:** Verify client-supplied `razorpayOrderId` is ignored.
- **Required Live Verification:** Razorpay test-mode order creation check.

### P6-20 — Hardcoded Fallback `JWT_SECRET` Outside Production & `NODE_ENV` Reliance
- **Severity:** **Medium**
- **Status:** Confirmed
- **Location:** `server/src/middleware/auth.ts:20–24`
- **Technical Problem:** Falls back to a hardcoded secret string whenever `NODE_ENV !== 'production'`.
- **Business/Security Impact:** Predictable forged JWTs in any environment where `NODE_ENV` is unset or set to `development`/`staging`.
- **Recommended Forward-Only Correction:** Require `JWT_SECRET` (or generate an ephemeral CSPRNG secret per process in local dev) so no static secret exists in source code.
- **Required Automated Tests:** Verify server rejects startup without `JWT_SECRET` in staging/production.
- **Required Live Verification:** Confirm production/staging environment injects a strong secret via secret manager.

### P6-21 — Outbox Consumers Are Currently Stubs (No Live Delivery)
- **Severity:** **Medium**
- **Status:** Confirmed
- **Location:** `server/src/outbox/outboxConsumers.ts:83–182`
- **Technical Problem:** All registered outbox consumers (`email`, `notification`, `billing`, `booking`, `whatsapp`) are non-delivery logging stubs.
- **Business/Security Impact:** Transactional events will be marked `completed` without sending emails, WhatsApp messages, or push notifications in production.
- **Recommended Forward-Only Correction:** Implement real idempotent consumers (SMTP, Meta WhatsApp Cloud API with AES-256-GCM decryption, push notifications) behind feature flags before go-live.
- **Required Automated Tests:** Integration tests verifying real consumer error propagation, retry, and dead-letter handling.
- **Required Live Verification:** End-to-end delivery test on staging with test recipients.

### P6-22 — Live Backup Restoration & Disaster Recovery Untested
- **Severity:** **Medium**
- **Status:** Suspected / Unverified *(documented in prior Phase 2 report)*
- **Location:** Supabase project & `$HOME\Documents\SHADOW_HUNTER_BACKUPS`
- **Technical Problem:** A baseline `pg_dump` exists (`shadow_hunter_baseline_20261209_134038.dump`), but **no actual restore test has been executed** and no off-site/second physical copy exists; Supabase Free tier backup/PITR status is unverified.
- **Business/Security Impact:** Potential permanent data loss during a production incident.
- **Recommended Forward-Only Correction:** Perform a test `pg_restore` into an isolated disposable database, store an encrypted second backup copy off-machine, and confirm Supabase plan backup/PITR settings before launch.
- **Required Automated Tests:** Automated backup verification checklist.
- **Required Live Verification:** Disposable restore test returning matching table counts and checksums.

### P6-23 — Weak Password Policy (`length < 6`) & No Session Revocation on Password Change
- **Severity:** **Low**
- **Status:** Confirmed
- **Location:** `server/src/routes/auth.ts:416, 774, 786–788`
- **Technical Problem:** Allows 6-character passwords with no complexity check, and `/change-password` does not bump `tokenVersion`/`sessionsRevokedAt`.
- **Business/Security Impact:** Brute-force/credential-stuffing susceptibility and lingering stolen sessions after password change.
- **Recommended Forward-Only Correction:** Enforce minimum 10–12 characters (with common-password check) and revoke all other sessions on password change.
- **Required Automated Tests:** Reject short passwords; verify old JWT fails after `/change-password`.
- **Required Live Verification:** Manual staging test.

### P6-24 — `POST /api/auth/switch-account` Enabled When `NODE_ENV !== 'production'`
- **Severity:** **Low** *(High if misconfigured in staging/prod)*
- **Status:** Confirmed
- **Location:** `server/src/routes/auth.ts:504–591`
- **Technical Problem:** Unauthenticated persona switcher is active whenever `NODE_ENV !== 'production'` (or `ENABLE_DEMO_SWITCH === 'true'`).
- **Business/Security Impact:** Unauthenticated `super_admin` login if `NODE_ENV` is misconfigured.
- **Recommended Forward-Only Correction:** Remove from production build or gate strictly behind `NODE_ENV === 'development' && ENABLE_DEMO_SWITCH === 'true'`.
- **Required Automated Tests:** Confirm HTTP `403` when `NODE_ENV !== 'development'` or flag unset.
- **Required Live Verification:** Confirm HTTP `403` on staging and production.

---

## 3. Prioritized Implementation Plan

| Phase | Priority | Findings Addressed | Deliverable |
|---|---|---|---|
| **P0 — Immediate Auth & Reset Fixes** | Critical | `P6-01`, `P6-02`, `P6-03`, `P6-14`, `P6-20`, `P6-23`, `P6-24` | Lock `/register` role to `'individual'`, remove `simulatedResetToken` + CSPRNG/hashed tokens, enforce `emailVerified === true` in `/firebase-login`, allowlist `/profile` updates, remove hardcoded JWT secret, harden `/switch-account`. |
| **P0 — Database Security Migration (`010`)** | Critical | `P6-04`, `P6-05`, `P6-06`, `P6-07`, `P6-08`, `P6-09`, `P6-11`, `P6-17` | Forward-only SQL adding `token_version`/`sessions_revoked_at`, checking `is_suspended` in auth resolvers, fixing `book_group_class`, `claim_trainer_profile`, `audit_logs` INSERT policy, `users`/`user_profiles` column protections, tenant RLS `has_gym_role` checks, and `trainer_public_profiles` view. |
| **P1 — Auth, Challenges & Billing PG Parity** | High | `P6-10`, `P6-12`, `P6-13`, `P6-18`, `P6-19` | Migrate remaining `auth.ts`, `challenges.ts`, and `subscriptions.ts` endpoints to PostgreSQL; enable Firebase `checkRevoked=true`; restrict `mock_fb_token_`; harden webhook fallback event ID & server-side order IDs. |
| **P1 — Runtime Role & Migration Governance** | High | `P6-15`, Live Verification | Configure `RUNTIME_DATABASE_URL` (`shadow_app_runtime`), introduce `app.schema_migrations` + checksum runner, verify `001`–`009` on live Supabase, run live `BEGIN ... ROLLBACK` RLS tests. |
| **P2 — Deployment, Outbox & DR** | Medium | `P6-16`, `P6-21`, `P6-22` | Fix `render.yaml` (`CORS_ORIGIN`, region, env vars), harden `Dockerfile` (non-root `USER node`), implement real outbox consumers, perform disposable `pg_restore` test. |

---

## 4. Explicitly Unverified / Missing Information

1. **Live Migration `009` Status:** Not queried in this read-only audit; cannot confirm whether `009_trainer_public_profile.sql` has been executed on live Supabase.
2. **Live `shadow_app_runtime` Execution:** `RUNTIME_DATABASE_URL` is not yet configured in `server/.env`, and live Step 3B execution output has not been verified in this session.
3. **Disposable Restore Test:** Not yet performed; disaster recovery is **not** verified.
4. **Live SMTP / Firebase / Razorpay / Meta WhatsApp Credentials:** Not inspected (secrets redacted); live end-to-end provider flows remain pending.

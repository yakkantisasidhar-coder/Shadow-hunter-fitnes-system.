# SHADOW HUNTER FITNESS SYSTEM — FIREBASE VERIFICATION REPORT

**Status:** Code Hardening Verified Locally; **Live Firebase Project Verification PENDING**

---

## 1. Verified Code Controls
1. **Token Verification (`server/src/config/firebase.ts`):**
   - Uses `firebase-admin/auth` `getAuth().verifyIdToken(token, process.env.NODE_ENV === 'production')` (enforces revocation check in production).
   - `mock_fb_token_` fallback is strictly restricted to `NODE_ENV === 'test' && ALLOW_MOCK_FIREBASE === 'true'`.
2. **Email Verification & Anti-Hijacking (`server/src/routes/auth.ts`, `server/src/middleware/auth.ts`, `server/src/db/sql/004_pre_auth_resolver.sql`, `013_auth_lifecycle_functions.sql`):**
   - Requires `email_verified === true` before matching or linking an existing account by email.
   - Rejects linking if the target account already has a different `firebase_uid` (`409 Conflict`).
   - Enforces `is_active = TRUE` and `is_suspended = FALSE` on both Firebase and JWT authentication paths.
   - Never trusts `userId`, `gymId`, or `role` from request headers.

## 2. Manual Live Verification Checklist (Run with Staging Firebase Credentials)
1. Configure `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, and `FIREBASE_PRIVATE_KEY` privately (never commit or print).
2. Obtain a real Firebase ID token for a verified user and call `POST /api/auth/firebase-login` -> expect `200` and identity bound to `decoded.uid`.
3. Test an unverified Firebase email (`email_verified: false`) matching an existing account -> expect rejection / no account link.
4. Revoke refresh tokens in Firebase Admin and verify `verifyIdToken(token, true)` rejects the revoked token in production mode.
5. Suspend user (`is_suspended = true`) and verify API requests return `403`.

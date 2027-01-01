# PRODUCTION VERIFICATION CHECKLIST — SHADOW HUNTER FITNESS SYSTEM

**Date:** 2027-01-01

## Local Code & Build Checks
- [x] Frontend TypeScript + Vite build (`PASS`, `345e91d`)
- [x] Backend TypeScript build (`PASS`, `b10535b`)
- [x] 8 automated server regression suites (`23/23 PASS`)
- [x] Zero high/critical production dependency vulnerabilities (`PASS`)
- [x] Zero unsafe DOM XSS sinks (`PASS`)
- [x] `git diff --check` clean (`PASS`)
- [x] Local JSON DB backups excluded from git (`PASS`)

## Owner Production Dashboard Checks (`NEEDS OWNER ACTION`)
- [ ] **Firebase Console → Auth → Settings → Authorized Domains:** Confirm `shadow-hunter-fitnes-system.vercel.app` is listed.
- [ ] **Render Environment Variables:** Verify `CORS_ORIGIN`, `FRONTEND_URL`, `JWT_SECRET` (32+ chars), `GEMINI_API_KEY`, `PAYOUT_ENCRYPTION_KEY`, and `RESEND_API_KEY` + `EMAIL_FROM` are set.
- [ ] **Supabase Migration `019`:** Approve and execute `server/src/db/sql/019_gym_payout_management.sql` when ready to enable live payout bank storage.
- [ ] **Vercel / Render Deployment Verification:** Confirm latest `main` commit (`345e91d`+) deployed cleanly on both platforms.
- [ ] **Android Device Smoke Test:** Hard-refresh / reopen installed PWA twice so `shadow-hunter-pwa-v10` clears old blue cached assets; verify bottom nav, scroll/back behavior, suspend/restore, and Google Sign-In.
- [ ] **VAPID Web Push Setup (Optional):** Provision VAPID keys + push subscription table if closed-app background notifications are desired.

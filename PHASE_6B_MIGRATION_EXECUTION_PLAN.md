# SHADOW HUNTER FITNESS SYSTEM — PHASE 6B MIGRATION EXECUTION PLAN

**Target Database:** Supabase PostgreSQL 17.12 (`aws-1-ap-south-1`)  
**Status:** **NOT APPLIED** (Do not execute without explicit user approval)

---

## Ordered Execution Sequence (Migrations 009–015)

| Order | Migration File | Dependencies | Key Changes | Repeatability / Notes |
|---|---|---|---|---|
| **1** | `009_trainer_public_profile.sql` | `002`, `008` | Adds 7 JSONB public-profile columns to `public.gym_trainers` | Idempotent (`ADD COLUMN IF NOT EXISTS`) |
| **2** | `010_phase6_security_hardening.sql` | `001`–`009` | Auth/profile `token_version` & `sessions_revoked_at`, privileged-column triggers, hardened `book_group_class` & `claim_trainer_profile`, `audit_logs` RLS, `trainer_public_profiles` view | Transactional (`BEGIN...COMMIT`) |
| **3** | `011_whatsapp_webhook_tenant_isolation.sql` | `003` | Unique active `phone_number_id` index & `app.resolve_whatsapp_webhook_gym()` | **Must NOT be skipped** (may already be applied live; verify first) |
| **4** | `012_trainer_select_rls.sql` | `010` | `trainer_public_profiles` grants & `policy_gym_trainers_select_hardened` | Idempotent (`DROP POLICY IF EXISTS`) |
| **5** | `013_auth_lifecycle_functions.sql` | `001`, `003`, `004`, `010` | `app.auth_*` lifecycle RPCs + `app.billing_activate_own_subscription_tier()` (`IF NOT FOUND` check) | Transactional (`BEGIN...COMMIT`) |
| **6** | `014_immutable_payment_plan_id.sql` | `003`, `007`, `010`, `013` | `uq_subscription_plans_active_lower_name`, `payments.plan_id` FK, unambiguous historical backfill, `trg_payments_immutable_plan`, `plan_id`-based activation | Fails safely (`23505`) if duplicate active plan names exist |
| **7** | `015_phase6b_rls_and_views_hardening.sql` | `001`, `002`, `010`, `012` | `public_gym_directory` (`security_invoker = true`), `trainer_public_profiles` safe JSONB + suspension filter, `app.get_public_member_profile()`, `gym_members` split RLS + trigger, `book_group_class` active membership check | Transactional (`BEGIN...COMMIT`) |

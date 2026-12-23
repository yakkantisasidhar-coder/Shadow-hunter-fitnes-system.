# SHADOW HUNTER FITNESS SYSTEM — SUPABASE LIVE VERIFICATION RUNBOOK

**Target:** Supabase PostgreSQL 17.12 (`aws-1-ap-south-1`)  
**Status:** **PENDING MANUAL EXECUTION** (No live SQL executed by agent)

---

## 1. Read-Only Pre-Execution Audit SQL (Run in Supabase SQL Editor)

```sql
-- 1. Verify runtime & application role attributes
SELECT rolname, rolsuper, rolbypassrls, rolcanlogin, rolcreatedb, rolcreaterole
FROM pg_roles
WHERE rolname IN ('shadow_app_runtime', 'shadow_app_user', 'service_role')
ORDER BY rolname;

-- 2. Verify RLS & FORCE RLS status across all public tables
SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS force_rls
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind = 'r'
ORDER BY c.relname;

-- 3. Verify view security & privileges (public_gym_directory, trainer_public_profiles)
SELECT table_name, is_updatable, is_insertable_into
FROM information_schema.views
WHERE table_schema = 'public'
  AND table_name IN ('public_gym_directory', 'trainer_public_profiles');

SELECT grantee, table_name, privilege_type
FROM information_schema.table_privileges
WHERE table_schema = 'public'
  AND table_name IN ('public_gym_directory', 'trainer_public_profiles')
ORDER BY table_name, grantee, privilege_type;

-- 4. Check for duplicate active subscription plan names before Migration 014
SELECT LOWER(BTRIM(name)) AS normalized_name, COUNT(*) AS active_count
FROM public.subscription_plans
WHERE is_active = TRUE
GROUP BY LOWER(BTRIM(name))
HAVING COUNT(*) > 1;
```

## 2. Pending Migrations (Apply in Strict Order Only After Review & Approval)
1. `server/src/db/sql/009_trainer_public_profile.sql`
2. `server/src/db/sql/010_phase6_security_hardening.sql`
3. `server/src/db/sql/012_trainer_select_rls.sql`
4. `server/src/db/sql/013_auth_lifecycle_functions.sql`
5. `server/src/db/sql/014_immutable_payment_plan_id.sql`
6. `server/src/db/sql/015_phase6b_rls_and_views_hardening.sql`

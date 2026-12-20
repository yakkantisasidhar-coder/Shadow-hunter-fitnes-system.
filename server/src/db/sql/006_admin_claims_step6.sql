-- server/src/db/sql/006_admin_claims_step6.sql
-- Task 4 Step 7A: Super Admin, Platform Team, Staff Groups, Gym Claims, and Least-Privilege Grants
-- Non-destructive, idempotent DDL. Requires 001..005.

-- ============================================================
-- 1. GYM CLAIMS TABLE
-- ============================================================
CREATE TABLE IF NOT EXISTS public.gym_claims (
    id                              VARCHAR(64)     PRIMARY KEY,
    gym_id                          VARCHAR(64)     NOT NULL REFERENCES public.gyms(id) ON DELETE CASCADE,
    gym_name                        VARCHAR(255)    NOT NULL,
    claimant_user_id                VARCHAR(64)     NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    claimant_name                   VARCHAR(255)    NOT NULL,
    claimant_email                  VARCHAR(255)    NOT NULL,
    business_registration_number    VARCHAR(128)    NULL,
    proof_document_url              TEXT            NULL,
    status                          VARCHAR(32)     NOT NULL DEFAULT 'pending'
                                        CHECK (status IN ('pending', 'under_review', 'approved', 'rejected')),
    reviewed_by                     VARCHAR(64)     NULL,
    review_notes                    TEXT            NULL,
    rejection_reason                TEXT            NULL,
    reviewed_at                     TIMESTAMPTZ     NULL,
    created_at                      TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gym_claims_gym_status
    ON public.gym_claims (gym_id, status);

-- ============================================================
-- 2. PLATFORM TEAM MEMBERS & STAFF GROUPS (SUPER ADMIN)
-- ============================================================
CREATE TABLE IF NOT EXISTS public.platform_team_members (
    id          VARCHAR(64)     PRIMARY KEY,
    email       VARCHAR(255)    NOT NULL UNIQUE,
    full_name   VARCHAR(255)    NOT NULL,
    role        VARCHAR(64)     NOT NULL,
    permissions JSONB           NOT NULL DEFAULT '[]'::jsonb,
    status      VARCHAR(32)     NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active', 'invited', 'suspended', 'revoked')),
    invited_by  VARCHAR(64)     NULL,
    created_at  TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.platform_staff_groups (
    id          VARCHAR(64)     PRIMARY KEY,
    name        VARCHAR(255)    NOT NULL UNIQUE,
    permissions JSONB           NOT NULL DEFAULT '[]'::jsonb,
    created_by  VARCHAR(64)     NULL,
    created_at  TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

-- ============================================================
-- 3. IDEMPOTENT STEP 6 COLUMN GUARDS
-- ============================================================
ALTER TABLE public.gyms ADD COLUMN IF NOT EXISTS announcements_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.gyms ADD COLUMN IF NOT EXISTS website_url TEXT NULL;
ALTER TABLE public.gyms ADD COLUMN IF NOT EXISTS website_status VARCHAR(32) NOT NULL DEFAULT 'unverified';
ALTER TABLE public.gyms ADD COLUMN IF NOT EXISTS website_verified_at TIMESTAMPTZ NULL;
ALTER TABLE public.gyms ADD COLUMN IF NOT EXISTS ownership_history JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.gym_trainers ADD COLUMN IF NOT EXISTS verification_status VARCHAR(32) NOT NULL DEFAULT 'unverified';

-- ============================================================
-- 4. ROW LEVEL SECURITY POLICIES
-- ============================================================
ALTER TABLE public.gym_claims ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_gym_claims_select ON public.gym_claims
    FOR SELECT USING (
        claimant_user_id = app.current_user_id()
        OR gym_id = app.current_gym_id()
        OR app.is_super_admin()
    );

CREATE POLICY policy_gym_claims_insert ON public.gym_claims
    FOR INSERT WITH CHECK (
        claimant_user_id = app.current_user_id()
        OR app.is_super_admin()
    );

CREATE POLICY policy_gym_claims_update ON public.gym_claims
    FOR UPDATE USING (app.is_super_admin());

ALTER TABLE public.platform_team_members ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_platform_team_super ON public.platform_team_members
    FOR ALL USING (app.is_super_admin());

ALTER TABLE public.platform_staff_groups ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_platform_staff_groups_super ON public.platform_staff_groups
    FOR ALL USING (app.is_super_admin());

-- ============================================================
-- 5. LEAST-PRIVILEGE ROLE GRANTS FOR shadow_app_user
-- ============================================================
GRANT USAGE ON SCHEMA public, app TO shadow_app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO shadow_app_user;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO shadow_app_user;

-- ============================================================
-- 6. GLOBAL CATALOG READ-ONLY PROTECTION (STEP 7B-1)
-- Global reference catalogs (no RLS) must be strictly SELECT-only
-- for application and API roles (PUBLIC, shadow_app_user, anon, authenticated).
-- ============================================================
REVOKE ALL PRIVILEGES ON TABLE
    public.exercises,
    public.workout_programs,
    public.subscription_plans,
    public.dynamic_missions
FROM PUBLIC, shadow_app_user;

GRANT SELECT ON TABLE
    public.exercises,
    public.workout_programs,
    public.subscription_plans,
    public.dynamic_missions
TO shadow_app_user;

DO $$
DECLARE
    r_name TEXT;
BEGIN
    FOREACH r_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r_name) THEN
            EXECUTE pg_catalog.format(
                'REVOKE ALL PRIVILEGES ON TABLE public.exercises, public.workout_programs, public.subscription_plans, public.dynamic_missions FROM %I',
                r_name
            );
            EXECUTE pg_catalog.format(
                'GRANT SELECT ON TABLE public.exercises, public.workout_programs, public.subscription_plans, public.dynamic_missions TO %I',
                r_name
            );
        END IF;
    END LOOP;
END $$;

-- Prevent future tables created by postgres (both global and public-schema) from inheriting broad privileges
ALTER DEFAULT PRIVILEGES FOR ROLE postgres
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON TABLES FROM PUBLIC;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres
    REVOKE TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON TABLES FROM shadow_app_user;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON TABLES FROM PUBLIC;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
    REVOKE TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON TABLES FROM shadow_app_user;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO shadow_app_user;

DO $$
DECLARE
    r_name TEXT;
BEGIN
    FOREACH r_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r_name) THEN
            EXECUTE pg_catalog.format(
                'ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON TABLES FROM %I',
                r_name
            );
            EXECUTE pg_catalog.format(
                'ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON TABLES FROM %I',
                r_name
            );
        END IF;
    END LOOP;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON TABLES FROM service_role';
        EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON TABLES FROM service_role';
    END IF;
END $$;

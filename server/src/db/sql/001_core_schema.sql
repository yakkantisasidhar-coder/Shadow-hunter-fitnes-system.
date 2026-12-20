-- server/src/db/sql/001_core_schema.sql
-- Task 4 Step 7A: Core Database Schema (Users, Profiles, Gym Access RBAC, Audit Logs, RLS Helpers)
-- Non-destructive, idempotent DDL. Does not drop existing tables or overwrite data.

-- ============================================================
-- 1. APPLICATION ROLE & SCHEMA
-- ============================================================
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'shadow_app_user') THEN
        CREATE ROLE shadow_app_user NOLOGIN;
    END IF;
END $$;

CREATE SCHEMA IF NOT EXISTS app;

-- ============================================================
-- 2. TRANSACTION-LOCAL RLS CONTEXT HELPERS
-- ============================================================
CREATE OR REPLACE FUNCTION app.current_user_id()
RETURNS VARCHAR(64)
LANGUAGE sql
STABLE
AS $$
    SELECT NULLIF(pg_catalog.current_setting('app.current_user_id', TRUE), '')::VARCHAR(64);
$$;

CREATE OR REPLACE FUNCTION app.current_gym_id()
RETURNS VARCHAR(64)
LANGUAGE sql
STABLE
AS $$
    SELECT NULLIF(pg_catalog.current_setting('app.current_gym_id', TRUE), '')::VARCHAR(64);
$$;

-- ============================================================
-- 3. CORE IDENTITY TABLES
-- ============================================================
CREATE TABLE IF NOT EXISTS public.users (
    id                  VARCHAR(64)     PRIMARY KEY,
    email               VARCHAR(255)    NOT NULL,
    password_hash       TEXT            NOT NULL,
    role                VARCHAR(32)     NOT NULL DEFAULT 'user'
                            CHECK (role IN ('super_admin', 'gym_owner', 'trainer', 'user')),
    is_verified         BOOLEAN         NOT NULL DEFAULT FALSE,
    verification_token  VARCHAR(255)    NULL,
    reset_token         VARCHAR(255)    NULL,
    reset_token_expires TIMESTAMPTZ     NULL,
    firebase_uid        VARCHAR(128)    NULL,
    is_active           BOOLEAN         NOT NULL DEFAULT TRUE,
    created_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email_lower
    ON public.users (LOWER(email));

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_firebase_uid
    ON public.users (firebase_uid)
    WHERE firebase_uid IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.user_profiles (
    id                      VARCHAR(64)     PRIMARY KEY,
    user_id                 VARCHAR(64)     NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    email                   VARCHAR(255)    NOT NULL,
    full_name               VARCHAR(255)    NOT NULL,
    role                    VARCHAR(32)     NOT NULL DEFAULT 'individual',
    sub_roles               JSONB           NOT NULL DEFAULT '[]'::jsonb,
    subscription_tier       VARCHAR(32)     NOT NULL DEFAULT 'free',
    custom_avatar_url       TEXT            NULL,
    public_profile_enabled  BOOLEAN         NOT NULL DEFAULT TRUE,
    public_display_name     VARCHAR(255)    NULL,
    public_bio              TEXT            NULL,
    privacy_settings        JSONB           NOT NULL DEFAULT '{"showBio":true,"showBadges":true,"showChallenges":true,"showConsistency":true,"showRankings":true}'::jsonb,
    gym_status              VARCHAR(32)     NULL,
    is_suspended            BOOLEAN         NOT NULL DEFAULT FALSE,
    district_rank           INTEGER         NULL,
    state_rank              INTEGER         NULL,
    national_rank           INTEGER         NULL,
    created_at              TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_user_profiles_user_id
    ON public.user_profiles (user_id);

-- ============================================================
-- 4. GYM ACCESS & RBAC TABLE
-- ============================================================
CREATE TABLE IF NOT EXISTS public.user_gym_access (
    user_id     VARCHAR(64)     NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    gym_id      VARCHAR(64)     NOT NULL,
    role        VARCHAR(32)     NOT NULL DEFAULT 'gym_owner'
                    CHECK (role IN ('super_admin', 'gym_owner', 'manager', 'trainer', 'receptionist', 'gym_member')),
    status      VARCHAR(32)     NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active', 'pending', 'suspended', 'revoked')),
    permissions JSONB           NOT NULL DEFAULT '[]'::jsonb,
    granted_by  VARCHAR(64)     NULL,
    created_at  TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, gym_id)
);

CREATE INDEX IF NOT EXISTS idx_user_gym_access_gym_id
    ON public.user_gym_access (gym_id, status);

-- ============================================================
-- 5. SECURITY DEFINER AUTHORIZATION HELPERS
-- ============================================================
CREATE OR REPLACE FUNCTION app.is_super_admin()
RETURNS BOOLEAN
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE sql
STABLE
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.users u
        WHERE u.id = app.current_user_id()
          AND u.role = 'super_admin'
          AND u.is_active = TRUE
    );
$$;

CREATE OR REPLACE FUNCTION app.has_gym_role(
    p_gym_id VARCHAR(64),
    VARIADIC p_roles TEXT[]
)
RETURNS BOOLEAN
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE sql
STABLE
AS $$
    SELECT app.is_super_admin() OR EXISTS (
        SELECT 1
        FROM public.user_gym_access uga
        WHERE uga.user_id = app.current_user_id()
          AND uga.gym_id = p_gym_id
          AND uga.status = 'active'
          AND uga.role = ANY(p_roles)
    );
$$;

REVOKE ALL ON FUNCTION app.is_super_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.is_super_admin() TO shadow_app_user;

REVOKE ALL ON FUNCTION app.has_gym_role(VARCHAR, TEXT[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.has_gym_role(VARCHAR, TEXT[]) TO shadow_app_user;

-- ============================================================
-- 6. AUDIT LOGS TABLE
-- ============================================================
CREATE TABLE IF NOT EXISTS public.audit_logs (
    id          VARCHAR(64)     PRIMARY KEY DEFAULT ('audit-' || pg_catalog.substr(pg_catalog.md5(pg_catalog.random()::text || pg_catalog.clock_timestamp()::text), 1, 16)),
    actor_id    VARCHAR(64)     NULL,
    user_id     VARCHAR(64)     NULL,
    actor_email VARCHAR(255)    NULL,
    actor_role  VARCHAR(64)     NULL,
    action      VARCHAR(128)    NOT NULL,
    target_type VARCHAR(64)     NULL,
    target_id   VARCHAR(64)     NULL,
    gym_id      VARCHAR(64)     NULL,
    details     TEXT            NULL,
    ip_address  VARCHAR(64)     NULL,
    timestamp   TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_gym_timestamp
    ON public.audit_logs (gym_id, timestamp DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_timestamp
    ON public.audit_logs (timestamp DESC);

-- ============================================================
-- 7. RLS POLICIES FOR USER_GYM_ACCESS & AUDIT_LOGS
-- (Note: RLS for public.users and public.user_profiles is enabled in 004_pre_auth_resolver.sql)
-- ============================================================
ALTER TABLE public.user_gym_access ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_user_gym_access_select ON public.user_gym_access
    FOR SELECT USING (
        user_id = app.current_user_id()
        OR gym_id = app.current_gym_id()
        OR app.is_super_admin()
    );

CREATE POLICY policy_user_gym_access_write ON public.user_gym_access
    FOR ALL USING (
        app.is_super_admin()
        OR (gym_id = app.current_gym_id() AND app.has_gym_role(gym_id, 'gym_owner', 'manager'))
    )
    WITH CHECK (
        app.is_super_admin()
        OR (gym_id = app.current_gym_id() AND app.has_gym_role(gym_id, 'gym_owner', 'manager'))
    );

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_audit_logs_select ON public.audit_logs
    FOR SELECT USING (
        app.is_super_admin()
        OR (gym_id IS NOT NULL AND gym_id = app.current_gym_id())
        OR actor_id = app.current_user_id()
        OR user_id = app.current_user_id()
    );

CREATE POLICY policy_audit_logs_insert ON public.audit_logs
    FOR INSERT WITH CHECK (app.current_user_id() IS NOT NULL OR app.is_super_admin());

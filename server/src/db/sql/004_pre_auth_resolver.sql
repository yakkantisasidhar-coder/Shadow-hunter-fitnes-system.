-- server/src/db/sql/004_pre_auth_resolver.sql
-- Task 4 Step 3: Pre-Authentication RLS Security Correction & Search-Path Hardening
-- DESIGN SPECIFICATION FOR TASK 3/4 DEPLOYMENT (NOT EXECUTED IN STEP 3)

-- 0. Prevent untrusted roles from creating or replacing objects in app or public schemas
REVOKE CREATE ON SCHEMA public, app FROM PUBLIC;
REVOKE CREATE ON SCHEMA public, app FROM shadow_app_user;

-- 1. Enable RLS on public.users and public.user_profiles so shadow_app_user
--    cannot run broad unrestricted SELECT queries or enumerate users.
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_users_select ON public.users
    FOR SELECT USING (id = app.current_user_id() OR app.is_super_admin());

CREATE POLICY policy_users_insert ON public.users
    FOR INSERT WITH CHECK (id = app.current_user_id() OR app.is_super_admin());

CREATE POLICY policy_users_update ON public.users
    FOR UPDATE USING (id = app.current_user_id() OR app.is_super_admin())
    WITH CHECK (id = app.current_user_id() OR app.is_super_admin());

CREATE POLICY policy_users_delete ON public.users
    FOR DELETE USING (app.is_super_admin());

ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_user_profiles_select ON public.user_profiles
    FOR SELECT USING (user_id = app.current_user_id() OR app.is_super_admin());

CREATE POLICY policy_user_profiles_insert ON public.user_profiles
    FOR INSERT WITH CHECK (user_id = app.current_user_id() OR app.is_super_admin());

CREATE POLICY policy_user_profiles_update ON public.user_profiles
    FOR UPDATE USING (user_id = app.current_user_id() OR app.is_super_admin())
    WITH CHECK (user_id = app.current_user_id() OR app.is_super_admin());

CREATE POLICY policy_user_profiles_delete ON public.user_profiles
    FOR DELETE USING (user_id = app.current_user_id() OR app.is_super_admin());

-- 2. Narrowly scoped SECURITY DEFINER Firebase identity resolver.
--    Uses pg_catalog first and pg_temp last in search_path + fully qualified object names.
--    Accepts ONLY a cryptographically verified Firebase UID (and optional verified email
--    from the same Firebase token ONLY when email_verified === true).
--    Never accepts an arbitrary internal user_id, never returns password_hash or tokens,
--    and prevents one Firebase UID from hijacking another already-linked account.
CREATE OR REPLACE FUNCTION app.resolve_auth_by_firebase_uid(
    p_firebase_uid VARCHAR(128),
    p_verified_email VARCHAR(255) DEFAULT NULL
)
RETURNS TABLE (
    id VARCHAR(64),
    email VARCHAR(255),
    db_role VARCHAR(32),
    profile_role VARCHAR(32),
    firebase_uid VARCHAR(128),
    is_active BOOLEAN,
    is_verified BOOLEAN
)
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql AS $$
BEGIN
    IF p_firebase_uid IS NULL OR pg_catalog.btrim(p_firebase_uid) = '' THEN
        RAISE EXCEPTION 'Verified Firebase UID is required' USING ERRCODE = 'SH030';
    END IF;

    -- Priority 1: Exact match on linked firebase_uid
    RETURN QUERY
    SELECT u.id, u.email, u.role AS db_role, p.role AS profile_role,
           u.firebase_uid, u.is_active, u.is_verified
    FROM public.users u
    LEFT JOIN public.user_profiles p ON p.user_id = u.id
    WHERE u.firebase_uid = pg_catalog.btrim(p_firebase_uid)
    LIMIT 1;

    IF FOUND THEN
        RETURN;
    END IF;

    -- Priority 2: Safe initial account-linking ONLY when u.firebase_uid IS NULL
    -- and the verified Firebase token's email matches. Never links to an account
    -- already bound to a different Firebase UID.
    IF p_verified_email IS NOT NULL AND pg_catalog.btrim(p_verified_email) != '' THEN
        RETURN QUERY
        SELECT u.id, u.email, u.role AS db_role, p.role AS profile_role,
               u.firebase_uid, u.is_active, u.is_verified
        FROM public.users u
        LEFT JOIN public.user_profiles p ON p.user_id = u.id
        WHERE pg_catalog.lower(u.email) = pg_catalog.lower(pg_catalog.btrim(p_verified_email))
          AND u.firebase_uid IS NULL
        LIMIT 1;
    END IF;
END;
$$;

-- 3. Narrowly scoped SECURITY DEFINER Custom JWT identity resolver.
--    Used ONLY after server-side jwt.verify(token, JWT_SECRET) succeeds.
CREATE OR REPLACE FUNCTION app.resolve_auth_by_jwt_user(
    p_user_id VARCHAR(64)
)
RETURNS TABLE (
    id VARCHAR(64),
    email VARCHAR(255),
    db_role VARCHAR(32),
    profile_role VARCHAR(32),
    firebase_uid VARCHAR(128),
    is_active BOOLEAN,
    is_verified BOOLEAN
)
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql AS $$
BEGIN
    IF p_user_id IS NULL OR pg_catalog.btrim(p_user_id) = '' THEN
        RAISE EXCEPTION 'Verified JWT user ID is required' USING ERRCODE = 'SH031';
    END IF;

    RETURN QUERY
    SELECT u.id, u.email, u.role AS db_role, p.role AS profile_role,
           u.firebase_uid, u.is_active, u.is_verified
    FROM public.users u
    LEFT JOIN public.user_profiles p ON p.user_id = u.id
    WHERE u.id = pg_catalog.btrim(p_user_id)
    LIMIT 1;
END;
$$;

-- 4. Strict Privilege Hardening
ALTER FUNCTION app.resolve_auth_by_firebase_uid(VARCHAR, VARCHAR) OWNER TO postgres;
REVOKE ALL ON FUNCTION app.resolve_auth_by_firebase_uid(VARCHAR, VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.resolve_auth_by_firebase_uid(VARCHAR, VARCHAR) TO shadow_app_user;

ALTER FUNCTION app.resolve_auth_by_jwt_user(VARCHAR) OWNER TO postgres;
REVOKE ALL ON FUNCTION app.resolve_auth_by_jwt_user(VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.resolve_auth_by_jwt_user(VARCHAR) TO shadow_app_user;

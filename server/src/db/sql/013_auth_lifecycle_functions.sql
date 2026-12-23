-- server/src/db/sql/013_auth_lifecycle_functions.sql
-- SHADOW HUNTER FITNESS SYSTEM
-- Authentication & Subscription Lifecycle Functions
-- DO NOT EXECUTE AUTOMATICALLY.

BEGIN;

-- ============================================================
-- 1. EMAIL/PASSWORD LOGIN LOOKUP
-- ============================================================

DROP FUNCTION IF EXISTS app.auth_login_lookup(VARCHAR);

CREATE FUNCTION app.auth_login_lookup(
    p_email VARCHAR(255)
)
RETURNS TABLE (
    id                VARCHAR(64),
    email             VARCHAR(255),
    password_hash     TEXT,
    db_role           VARCHAR(32),
    profile_role      VARCHAR(32),
    full_name         VARCHAR(255),
    subscription_tier VARCHAR(32),
    is_active         BOOLEAN,
    is_verified       BOOLEAN,
    is_suspended      BOOLEAN,
    token_version     INTEGER
)
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql AS $$
BEGIN
    IF p_email IS NULL OR pg_catalog.btrim(p_email) = '' THEN
        RAISE EXCEPTION 'Email is required for login lookup'
            USING ERRCODE = 'SH030';
    END IF;

    RETURN QUERY
    SELECT
        u.id,
        u.email,
        u.password_hash,
        u.role AS db_role,
        p.role AS profile_role,
        p.full_name,
        COALESCE(p.subscription_tier, 'free')::VARCHAR(32),
        u.is_active,
        u.is_verified,
        COALESCE(p.is_suspended, FALSE),
        COALESCE(u.token_version, 1)
    FROM public.users u
    LEFT JOIN public.user_profiles p ON p.user_id = u.id
    WHERE pg_catalog.lower(u.email) =
          pg_catalog.lower(pg_catalog.btrim(p_email))
    LIMIT 1;
END;
$$;

ALTER FUNCTION app.auth_login_lookup(VARCHAR) OWNER TO postgres;

REVOKE ALL ON FUNCTION app.auth_login_lookup(VARCHAR)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION app.auth_login_lookup(VARCHAR)
TO shadow_app_user;


-- ============================================================
-- 2. INDIVIDUAL REGISTRATION
-- ============================================================

DROP FUNCTION IF EXISTS app.auth_register_individual(
    VARCHAR, VARCHAR, TEXT, VARCHAR, VARCHAR, VARCHAR, BOOLEAN
);

CREATE FUNCTION app.auth_register_individual(
    p_id                 VARCHAR(64),
    p_email              VARCHAR(255),
    p_password_hash      TEXT,
    p_full_name          VARCHAR(255),
    p_verification_token VARCHAR(255) DEFAULT NULL,
    p_firebase_uid       VARCHAR(128) DEFAULT NULL,
    p_is_verified        BOOLEAN DEFAULT FALSE
)
RETURNS TABLE (
    id                VARCHAR(64),
    sh_id             VARCHAR(64),
    email             VARCHAR(255),
    full_name         VARCHAR(255),
    role              VARCHAR(32),
    subscription_tier VARCHAR(32),
    is_verified       BOOLEAN,
    created_at        TIMESTAMPTZ
)
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
    v_email      VARCHAR(255);
    v_profile_id VARCHAR(64);
    v_now        TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
    IF p_id IS NULL OR pg_catalog.btrim(p_id) = '' THEN
        RAISE EXCEPTION 'User ID is required'
            USING ERRCODE = 'SH030';
    END IF;

    IF p_email IS NULL OR pg_catalog.btrim(p_email) = '' THEN
        RAISE EXCEPTION 'Email is required'
            USING ERRCODE = 'SH030';
    END IF;

    IF p_password_hash IS NULL OR pg_catalog.btrim(p_password_hash) = '' THEN
        RAISE EXCEPTION 'Password hash is required'
            USING ERRCODE = 'SH030';
    END IF;

    v_email := pg_catalog.lower(pg_catalog.btrim(p_email));
    v_profile_id := 'prof-' || pg_catalog.btrim(p_id);

    INSERT INTO public.users (
        id,
        email,
        password_hash,
        role,
        is_verified,
        verification_token,
        firebase_uid,
        is_active,
        token_version,
        created_at,
        updated_at
    )
    VALUES (
        pg_catalog.btrim(p_id),
        v_email,
        p_password_hash,
        'user',
        COALESCE(p_is_verified, FALSE),
        p_verification_token,
        NULLIF(pg_catalog.btrim(COALESCE(p_firebase_uid, '')), ''),
        TRUE,
        1,
        v_now,
        v_now
    );

    INSERT INTO public.user_profiles (
        id,
        user_id,
        email,
        full_name,
        role,
        subscription_tier,
        created_at,
        updated_at
    )
    VALUES (
        v_profile_id,
        pg_catalog.btrim(p_id),
        v_email,
        COALESCE(
            NULLIF(pg_catalog.btrim(p_full_name), ''),
            'Fitness User'
        ),
        'individual',
        'free',
        v_now,
        v_now
    );

    RETURN QUERY
    SELECT
        pg_catalog.btrim(p_id)::VARCHAR(64),
        NULL::VARCHAR(64),
        v_email::VARCHAR(255),
        COALESCE(
            NULLIF(pg_catalog.btrim(p_full_name), ''),
            'Fitness User'
        )::VARCHAR(255),
        'individual'::VARCHAR(32),
        'free'::VARCHAR(32),
        COALESCE(p_is_verified, FALSE),
        v_now;
END;
$$;

ALTER FUNCTION app.auth_register_individual(
    VARCHAR, VARCHAR, TEXT, VARCHAR, VARCHAR, VARCHAR, BOOLEAN
) OWNER TO postgres;

REVOKE ALL ON FUNCTION app.auth_register_individual(
    VARCHAR, VARCHAR, TEXT, VARCHAR, VARCHAR, VARCHAR, BOOLEAN
) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION app.auth_register_individual(
    VARCHAR, VARCHAR, TEXT, VARCHAR, VARCHAR, VARCHAR, BOOLEAN
) TO shadow_app_user;


-- ============================================================
-- 3. VERIFIED FIREBASE ACCOUNT LINKING
-- ============================================================

DROP FUNCTION IF EXISTS app.auth_link_firebase_uid(VARCHAR, VARCHAR, VARCHAR);
DROP FUNCTION IF EXISTS app.auth_link_firebase_uid(VARCHAR, VARCHAR);

CREATE FUNCTION app.auth_link_firebase_uid(
    p_firebase_uid   VARCHAR(128),
    p_verified_email VARCHAR(255)
)
RETURNS TABLE (
    id           VARCHAR(64),
    firebase_uid VARCHAR(128),
    is_verified  BOOLEAN
)
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
    v_user RECORD;
    v_prev_uid TEXT;
BEGIN
    IF p_firebase_uid IS NULL
       OR pg_catalog.btrim(p_firebase_uid) = ''
       OR p_verified_email IS NULL
       OR pg_catalog.btrim(p_verified_email) = '' THEN

        RAISE EXCEPTION 'Verified Firebase UID and email are required'
            USING ERRCODE = 'SH030';
    END IF;

    SELECT
        u.id,
        u.email,
        u.firebase_uid,
        u.is_active
    INTO v_user
    FROM public.users u
    WHERE pg_catalog.lower(pg_catalog.btrim(u.email)) =
          pg_catalog.lower(pg_catalog.btrim(p_verified_email))
    FOR UPDATE;

    IF NOT FOUND OR NOT v_user.is_active THEN
        RAISE EXCEPTION 'Target user account not found or inactive'
            USING ERRCODE = 'SH004';
    END IF;

    IF v_user.firebase_uid IS NOT NULL
       AND v_user.firebase_uid <> pg_catalog.btrim(p_firebase_uid) THEN

        RAISE EXCEPTION 'Account already linked to another Firebase identity'
            USING ERRCODE = '23505';
    END IF;

    v_prev_uid := pg_catalog.current_setting(
        'app.current_user_id',
        TRUE
    );

    PERFORM pg_catalog.set_config('app.current_user_id', '', TRUE);

    BEGIN
        UPDATE public.users
        SET
            firebase_uid = pg_catalog.btrim(p_firebase_uid),
            is_verified = TRUE,
            updated_at = pg_catalog.clock_timestamp()
        WHERE public.users.id = v_user.id;

    EXCEPTION WHEN OTHERS THEN
        PERFORM pg_catalog.set_config(
            'app.current_user_id',
            COALESCE(v_prev_uid, ''),
            TRUE
        );
        RAISE;
    END;

    PERFORM pg_catalog.set_config(
        'app.current_user_id',
        COALESCE(v_prev_uid, ''),
        TRUE
    );

    RETURN QUERY
    SELECT
        v_user.id::VARCHAR(64),
        pg_catalog.btrim(p_firebase_uid)::VARCHAR(128),
        TRUE;
END;
$$;

ALTER FUNCTION app.auth_link_firebase_uid(VARCHAR, VARCHAR)
OWNER TO postgres;

REVOKE ALL ON FUNCTION app.auth_link_firebase_uid(VARCHAR, VARCHAR)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION app.auth_link_firebase_uid(VARCHAR, VARCHAR)
TO shadow_app_user;


-- ============================================================
-- 4. OWN-SESSION REVOCATION
-- ============================================================

DROP FUNCTION IF EXISTS app.auth_revoke_own_sessions();

CREATE FUNCTION app.auth_revoke_own_sessions()
RETURNS TABLE (
    user_id              VARCHAR(64),
    token_version        INTEGER,
    sessions_revoked_at TIMESTAMPTZ
)
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
    v_user_id VARCHAR(64);
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_ver INTEGER;
BEGIN
    v_user_id := app.current_user_id();

    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required to revoke sessions'
            USING ERRCODE = 'SH010';
    END IF;

    PERFORM pg_catalog.set_config('app.current_user_id', '', TRUE);

    BEGIN
        UPDATE public.users u
        SET
            token_version = COALESCE(u.token_version, 1) + 1,
            sessions_revoked_at = v_now,
            updated_at = v_now
        WHERE u.id = v_user_id
          AND u.is_active = TRUE
        RETURNING u.token_version INTO v_ver;

    EXCEPTION WHEN OTHERS THEN
        PERFORM pg_catalog.set_config(
            'app.current_user_id',
            v_user_id,
            TRUE
        );
        RAISE;
    END;

    PERFORM pg_catalog.set_config(
        'app.current_user_id',
        v_user_id,
        TRUE
    );

    IF v_ver IS NULL THEN
        RAISE EXCEPTION 'Authenticated user not found or inactive'
            USING ERRCODE = 'SH004';
    END IF;

    RETURN QUERY SELECT v_user_id, v_ver, v_now;
END;
$$;

ALTER FUNCTION app.auth_revoke_own_sessions() OWNER TO postgres;

REVOKE ALL ON FUNCTION app.auth_revoke_own_sessions()
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION app.auth_revoke_own_sessions()
TO shadow_app_user;


-- ============================================================
-- 5. OWN-PASSWORD CHANGE
-- ============================================================

DROP FUNCTION IF EXISTS app.auth_change_own_password(TEXT);

CREATE FUNCTION app.auth_change_own_password(
    p_new_password_hash TEXT
)
RETURNS TABLE (
    user_id              VARCHAR(64),
    token_version        INTEGER,
    sessions_revoked_at TIMESTAMPTZ
)
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
    v_user_id VARCHAR(64);
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_ver INTEGER;
BEGIN
    v_user_id := app.current_user_id();

    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required to change password'
            USING ERRCODE = 'SH010';
    END IF;

    IF p_new_password_hash IS NULL
       OR pg_catalog.btrim(p_new_password_hash) = '' THEN

        RAISE EXCEPTION 'New password hash is required'
            USING ERRCODE = 'SH030';
    END IF;

    PERFORM pg_catalog.set_config('app.current_user_id', '', TRUE);

    BEGIN
        UPDATE public.users u
        SET
            password_hash = p_new_password_hash,
            token_version = COALESCE(u.token_version, 1) + 1,
            sessions_revoked_at = v_now,
            updated_at = v_now
        WHERE u.id = v_user_id
          AND u.is_active = TRUE
        RETURNING u.token_version INTO v_ver;

    EXCEPTION WHEN OTHERS THEN
        PERFORM pg_catalog.set_config(
            'app.current_user_id',
            v_user_id,
            TRUE
        );
        RAISE;
    END;

    PERFORM pg_catalog.set_config(
        'app.current_user_id',
        v_user_id,
        TRUE
    );

    IF v_ver IS NULL THEN
        RAISE EXCEPTION 'Authenticated user not found or inactive'
            USING ERRCODE = 'SH004';
    END IF;

    RETURN QUERY SELECT v_user_id, v_ver, v_now;
END;
$$;

ALTER FUNCTION app.auth_change_own_password(TEXT) OWNER TO postgres;

REVOKE ALL ON FUNCTION app.auth_change_own_password(TEXT)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION app.auth_change_own_password(TEXT)
TO shadow_app_user;


-- ============================================================
-- 6. VERIFIED PAYMENT SUBSCRIPTION TIER ACTIVATION
-- ============================================================

DROP FUNCTION IF EXISTS app.billing_activate_own_subscription_tier(
    VARCHAR, VARCHAR
);

CREATE FUNCTION app.billing_activate_own_subscription_tier(
    p_payment_id VARCHAR(64),
    p_new_tier VARCHAR(32)
)
RETURNS VARCHAR(32)
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
    v_user_id VARCHAR(64);
    v_plan_id TEXT;
    v_billing_cycle TEXT;
    v_resolved_tier VARCHAR(32);
BEGIN
    v_user_id := app.current_user_id();

    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required to activate subscription tier'
            USING ERRCODE = 'SH010';
    END IF;

    IF p_new_tier IS NULL
       OR p_new_tier NOT IN (
           'monthly',
           'quarterly',
           'annual',
           'gym_collab'
       ) THEN

        RAISE EXCEPTION 'Invalid subscription tier'
            USING ERRCODE = 'SH030';
    END IF;

    BEGIN
        SELECT
            pg_catalog.lower(pg_catalog.btrim(sp.id)),
            pg_catalog.lower(pg_catalog.btrim(sp.billing_cycle))
        INTO STRICT
            v_plan_id,
            v_billing_cycle
        FROM public.payments pay
        INNER JOIN public.subscription_plans sp
            ON pg_catalog.lower(pg_catalog.btrim(sp.name)) =
               pg_catalog.lower(pg_catalog.btrim(pay.plan_name))
           AND sp.is_active = TRUE
        WHERE pay.id = p_payment_id
          AND pay.user_id = v_user_id
          AND pay.status = 'success'
        FOR SHARE OF pay, sp;

    EXCEPTION
        WHEN NO_DATA_FOUND THEN
            RAISE EXCEPTION
                'Verified successful payment and single active subscription plan required'
                USING ERRCODE = '42501';

        WHEN TOO_MANY_ROWS THEN
            RAISE EXCEPTION
                'Ambiguous active subscription plans matched verified payment'
                USING ERRCODE = '42501';
    END;

    IF v_plan_id IS NULL
       OR v_plan_id = ''
       OR v_plan_id = 'plan-free' THEN
        v_resolved_tier := NULL;

    ELSIF v_plan_id LIKE '%collab%'
       OR v_plan_id LIKE '%gym%' THEN
        v_resolved_tier := 'gym_collab';

    ELSIF v_plan_id LIKE '%annual%'
       OR v_billing_cycle = 'annual' THEN
        v_resolved_tier := 'annual';

    ELSIF v_plan_id LIKE '%quarterly%'
       OR v_billing_cycle = 'quarterly' THEN
        v_resolved_tier := 'quarterly';

    ELSIF v_plan_id LIKE '%monthly%'
       OR v_billing_cycle = 'monthly' THEN
        v_resolved_tier := 'monthly';

    ELSE
        v_resolved_tier := NULL;
    END IF;

    IF v_resolved_tier IS NULL THEN
        RAISE EXCEPTION 'Unsupported or unknown subscription plan'
            USING ERRCODE = '42501';
    END IF;

    IF v_resolved_tier <> p_new_tier THEN
        RAISE EXCEPTION
            'Payment plan does not match requested subscription tier'
            USING ERRCODE = '42501';
    END IF;

    PERFORM pg_catalog.set_config('app.current_user_id', '', TRUE);

    BEGIN
        UPDATE public.user_profiles up
        SET
            subscription_tier = p_new_tier,
            updated_at = pg_catalog.clock_timestamp()
        WHERE up.user_id = v_user_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION
                'Authenticated user profile not found for subscription tier activation'
                USING ERRCODE = 'SH013';
        END IF;

    EXCEPTION WHEN OTHERS THEN
        PERFORM pg_catalog.set_config(
            'app.current_user_id',
            v_user_id,
            TRUE
        );
        RAISE;
    END;

    PERFORM pg_catalog.set_config(
        'app.current_user_id',
        v_user_id,
        TRUE
    );

    RETURN p_new_tier;
END;
$$;

ALTER FUNCTION app.billing_activate_own_subscription_tier(
    VARCHAR, VARCHAR
) OWNER TO postgres;

REVOKE ALL ON FUNCTION app.billing_activate_own_subscription_tier(
    VARCHAR, VARCHAR
) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION app.billing_activate_own_subscription_tier(
    VARCHAR, VARCHAR
) TO shadow_app_user;

COMMIT;
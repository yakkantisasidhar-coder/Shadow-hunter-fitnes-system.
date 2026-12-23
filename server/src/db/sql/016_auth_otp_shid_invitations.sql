-- ============================================================
-- Migration 016: 6-Digit Email OTP, Unique 10-Digit SH ID & Gym Invitations
-- Dependencies:
--   - 001_core_schema.sql (users, user_profiles, user_gym_access)
--   - 002_gym_trainer_pt_classes.sql (gyms, gym_members)
--   - 010_phase6_security_hardening.sql (privileged-column guards)
--   - 013_auth_lifecycle_functions.sql (auth_login_lookup, auth_register_individual)
-- DO NOT EXECUTE AUTOMATICALLY.
-- ============================================================

BEGIN;

-- ============================================================
-- 1. UNIQUE 10-DIGIT SH ID ON USERS & USER_PROFILES
-- ============================================================
ALTER TABLE public.users
    ADD COLUMN IF NOT EXISTS sh_id VARCHAR(10) NULL;

ALTER TABLE public.user_profiles
    ADD COLUMN IF NOT EXISTS sh_id VARCHAR(10) NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_users_sh_id_format'
    ) THEN
        ALTER TABLE public.users
            ADD CONSTRAINT chk_users_sh_id_format CHECK (sh_id IS NULL OR sh_id ~ '^[0-9]{10}$');
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_user_profiles_sh_id_format'
    ) THEN
        ALTER TABLE public.user_profiles
            ADD CONSTRAINT chk_user_profiles_sh_id_format CHECK (sh_id IS NULL OR sh_id ~ '^[0-9]{10}$');
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_sh_id
    ON public.users (sh_id)
    WHERE sh_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_user_profiles_sh_id
    ON public.user_profiles (sh_id)
    WHERE sh_id IS NOT NULL;

CREATE OR REPLACE FUNCTION app.generate_unique_sh_id()
RETURNS VARCHAR(10)
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
    v_attempt INTEGER := 0;
    v_candidate VARCHAR(10);
BEGIN
    WHILE v_attempt < 30 LOOP
        v_attempt := v_attempt + 1;
        -- 10-digit numeric ID starting with 1-9 (1000000000..9999999999)
        v_candidate := (1000000000::BIGINT + pg_catalog.floor(pg_catalog.random() * 9000000000::DOUBLE PRECISION)::BIGINT)::TEXT;
        IF NOT EXISTS (SELECT 1 FROM public.users WHERE sh_id = v_candidate)
           AND NOT EXISTS (SELECT 1 FROM public.user_profiles WHERE sh_id = v_candidate) THEN
            RETURN v_candidate;
        END IF;
    END LOOP;

    RAISE EXCEPTION 'Unable to allocate unique 10-digit SH ID after % attempts', v_attempt USING ERRCODE = 'SH032';
END;
$$;

ALTER FUNCTION app.generate_unique_sh_id() OWNER TO postgres;
REVOKE ALL ON FUNCTION app.generate_unique_sh_id() FROM PUBLIC, anon, authenticated, service_role;

-- Backfill existing users and user_profiles safely without modifying existing sh_id values
DO $$
DECLARE
    v_rec RECORD;
    v_new_sh_id VARCHAR(10);
BEGIN
    FOR v_rec IN
        SELECT u.id
        FROM public.users u
        WHERE u.sh_id IS NULL
        ORDER BY u.created_at ASC
    LOOP
        v_new_sh_id := app.generate_unique_sh_id();
        UPDATE public.users SET sh_id = v_new_sh_id WHERE id = v_rec.id AND sh_id IS NULL;
        UPDATE public.user_profiles SET sh_id = v_new_sh_id WHERE user_id = v_rec.id AND sh_id IS NULL;
    END LOOP;

    -- Ensure any profile whose user already has sh_id is synced
    UPDATE public.user_profiles up
    SET sh_id = u.sh_id
    FROM public.users u
    WHERE up.user_id = u.id
      AND up.sh_id IS NULL
      AND u.sh_id IS NOT NULL;
END $$;

CREATE OR REPLACE FUNCTION app.guard_immutable_sh_id()
RETURNS TRIGGER
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.sh_id IS NOT NULL AND NEW.sh_id IS DISTINCT FROM OLD.sh_id THEN
        RAISE EXCEPTION 'sh_id is permanent and cannot be modified once assigned' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END;
$$;

ALTER FUNCTION app.guard_immutable_sh_id() OWNER TO postgres;
REVOKE ALL ON FUNCTION app.guard_immutable_sh_id() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_users_immutable_sh_id ON public.users;
CREATE TRIGGER trg_users_immutable_sh_id
    BEFORE UPDATE ON public.users
    FOR EACH ROW
    EXECUTE FUNCTION app.guard_immutable_sh_id();

DROP TRIGGER IF EXISTS trg_user_profiles_immutable_sh_id ON public.user_profiles;
CREATE TRIGGER trg_user_profiles_immutable_sh_id
    BEFORE UPDATE ON public.user_profiles
    FOR EACH ROW
    EXECUTE FUNCTION app.guard_immutable_sh_id();

-- ============================================================
-- 2. EMAIL OTP VERIFICATION TABLE & FUNCTIONS
-- ============================================================
CREATE TABLE IF NOT EXISTS public.email_otps (
    id              VARCHAR(64)     PRIMARY KEY,
    user_id         VARCHAR(64)     NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    email           VARCHAR(255)    NOT NULL,
    otp_hash        VARCHAR(128)    NOT NULL,
    expires_at      TIMESTAMPTZ     NOT NULL,
    attempts        INTEGER         NOT NULL DEFAULT 0,
    max_attempts    INTEGER         NOT NULL DEFAULT 5,
    consumed_at     TIMESTAMPTZ     NULL,
    invalidated_at  TIMESTAMPTZ     NULL,
    created_at      TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_email_otps_email_created
    ON public.email_otps (LOWER(email), created_at DESC);

CREATE INDEX IF NOT EXISTS idx_email_otps_user_created
    ON public.email_otps (user_id, created_at DESC);

ALTER TABLE public.email_otps ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.email_otps FROM PUBLIC, anon, authenticated, service_role, shadow_app_user;

CREATE OR REPLACE FUNCTION app.auth_issue_email_otp(
    p_user_id          VARCHAR(64),
    p_email            VARCHAR(255),
    p_otp_hash         VARCHAR(128),
    p_cooldown_seconds INTEGER DEFAULT 60
)
RETURNS TABLE (
    otp_id     VARCHAR(64),
    expires_at TIMESTAMPTZ
)
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
    v_email      VARCHAR(255) := pg_catalog.lower(pg_catalog.btrim(p_email));
    v_now        TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_last_at    TIMESTAMPTZ;
    v_otp_id     VARCHAR(64);
    v_expires_at TIMESTAMPTZ;
BEGIN
    IF p_user_id IS NULL OR pg_catalog.btrim(p_user_id) = '' OR v_email = '' OR p_otp_hash IS NULL OR pg_catalog.btrim(p_otp_hash) = '' THEN
        RAISE EXCEPTION 'Invalid OTP issuance parameters' USING ERRCODE = 'SH030';
    END IF;

    SELECT MAX(eo.created_at)
    INTO v_last_at
    FROM public.email_otps eo
    WHERE eo.user_id = p_user_id
      AND eo.consumed_at IS NULL
      AND eo.invalidated_at IS NULL;

    IF v_last_at IS NOT NULL AND v_last_at > (v_now - (COALESCE(p_cooldown_seconds, 60) || ' seconds')::INTERVAL) THEN
        RAISE EXCEPTION 'Please wait before requesting another verification code' USING ERRCODE = 'SH031';
    END IF;

    UPDATE public.email_otps
    SET invalidated_at = v_now
    WHERE user_id = p_user_id
      AND consumed_at IS NULL
      AND invalidated_at IS NULL;

    v_otp_id := 'otp-' || pg_catalog.substr(pg_catalog.md5(pg_catalog.random()::TEXT || v_now::TEXT), 1, 16);
    v_expires_at := v_now + INTERVAL '10 minutes';

    INSERT INTO public.email_otps (id, user_id, email, otp_hash, expires_at, attempts, max_attempts, created_at)
    VALUES (v_otp_id, p_user_id, v_email, p_otp_hash, v_expires_at, 0, 5, v_now);

    RETURN QUERY SELECT v_otp_id, v_expires_at;
END;
$$;

ALTER FUNCTION app.auth_issue_email_otp(VARCHAR, VARCHAR, VARCHAR, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION app.auth_issue_email_otp(VARCHAR, VARCHAR, VARCHAR, INTEGER) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION app.auth_issue_email_otp(VARCHAR, VARCHAR, VARCHAR, INTEGER) TO shadow_app_user;

CREATE OR REPLACE FUNCTION app.auth_verify_email_otp(
    p_email    VARCHAR(255),
    p_otp_hash VARCHAR(128)
)
RETURNS TABLE (
    status             VARCHAR(32),
    user_id            VARCHAR(64),
    sh_id              VARCHAR(10),
    attempts_remaining INTEGER
)
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
    v_email      VARCHAR(255) := pg_catalog.lower(pg_catalog.btrim(p_email));
    v_now        TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_otp        RECORD;
    v_sh_id      VARCHAR(10);
    v_next_att   INTEGER;
    v_prev_uid   TEXT;
BEGIN
    SELECT eo.*
    INTO v_otp
    FROM public.email_otps eo
    WHERE pg_catalog.lower(eo.email) = v_email
      AND eo.consumed_at IS NULL
      AND eo.invalidated_at IS NULL
    ORDER BY eo.created_at DESC
    LIMIT 1
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN QUERY SELECT 'not_found'::VARCHAR(32), NULL::VARCHAR(64), NULL::VARCHAR(10), 0;
        RETURN;
    END IF;

    IF v_otp.expires_at <= v_now THEN
        UPDATE public.email_otps SET invalidated_at = v_now WHERE id = v_otp.id;
        RETURN QUERY SELECT 'expired'::VARCHAR(32), v_otp.user_id, NULL::VARCHAR(10), 0;
        RETURN;
    END IF;

    IF v_otp.attempts >= v_otp.max_attempts THEN
        RETURN QUERY SELECT 'max_attempts_exceeded'::VARCHAR(32), v_otp.user_id, NULL::VARCHAR(10), 0;
        RETURN;
    END IF;

    IF v_otp.otp_hash <> p_otp_hash THEN
        v_next_att := v_otp.attempts + 1;
        UPDATE public.email_otps
        SET attempts = v_next_att,
            invalidated_at = CASE WHEN v_next_att >= v_otp.max_attempts THEN v_now ELSE invalidated_at END
        WHERE id = v_otp.id;
        RETURN QUERY SELECT
            CASE WHEN v_next_att >= v_otp.max_attempts THEN 'max_attempts_exceeded'::VARCHAR(32) ELSE 'invalid_otp'::VARCHAR(32) END,
            v_otp.user_id,
            NULL::VARCHAR(10),
            GREATEST(0, v_otp.max_attempts - v_next_att);
        RETURN;
    END IF;

    UPDATE public.email_otps SET consumed_at = v_now WHERE id = v_otp.id;

    SELECT u.sh_id INTO v_sh_id FROM public.users u WHERE u.id = v_otp.user_id;
    IF v_sh_id IS NULL THEN
        v_sh_id := app.generate_unique_sh_id();
    END IF;

    v_prev_uid := pg_catalog.current_setting('app.current_user_id', TRUE);
    PERFORM pg_catalog.set_config('app.current_user_id', '', TRUE);

    BEGIN
        UPDATE public.users
        SET is_verified = TRUE,
            verification_token = NULL,
            sh_id = COALESCE(public.users.sh_id, v_sh_id),
            updated_at = v_now
        WHERE public.users.id = v_otp.user_id;

        UPDATE public.user_profiles
        SET sh_id = COALESCE(public.user_profiles.sh_id, v_sh_id),
            updated_at = v_now
        WHERE public.user_profiles.user_id = v_otp.user_id;
    EXCEPTION WHEN OTHERS THEN
        PERFORM pg_catalog.set_config('app.current_user_id', COALESCE(v_prev_uid, ''), TRUE);
        RAISE;
    END;

    PERFORM pg_catalog.set_config('app.current_user_id', COALESCE(v_prev_uid, ''), TRUE);

    RETURN QUERY SELECT 'verified'::VARCHAR(32), v_otp.user_id, v_sh_id, v_otp.max_attempts - v_otp.attempts;
END;
$$;

ALTER FUNCTION app.auth_verify_email_otp(VARCHAR, VARCHAR) OWNER TO postgres;
REVOKE ALL ON FUNCTION app.auth_verify_email_otp(VARCHAR, VARCHAR) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION app.auth_verify_email_otp(VARCHAR, VARCHAR) TO shadow_app_user;

-- ============================================================
-- 3. GYM INVITATIONS TABLE & RLS
-- ============================================================
CREATE TABLE IF NOT EXISTS public.gym_invitations (
    id                  VARCHAR(64)     PRIMARY KEY,
    gym_id              VARCHAR(64)     NOT NULL REFERENCES public.gyms(id) ON DELETE CASCADE,
    invited_user_id     VARCHAR(64)     NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    invited_sh_id       VARCHAR(10)     NOT NULL,
    invited_by_user_id  VARCHAR(64)     NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    status              VARCHAR(32)     NOT NULL DEFAULT 'pending'
                            CHECK (status IN ('pending', 'accepted', 'declined', 'expired', 'cancelled')),
    expires_at          TIMESTAMPTZ     NOT NULL DEFAULT (NOW() + INTERVAL '7 days'),
    responded_at        TIMESTAMPTZ     NULL,
    created_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_gym_invitations_pending
    ON public.gym_invitations (gym_id, invited_user_id)
    WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_gym_invitations_user_status
    ON public.gym_invitations (invited_user_id, status);

ALTER TABLE public.gym_invitations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.gym_invitations FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.gym_invitations TO shadow_app_user;

DROP POLICY IF EXISTS policy_gym_invitations_select ON public.gym_invitations;
CREATE POLICY policy_gym_invitations_select ON public.gym_invitations
    FOR SELECT USING (
        app.is_super_admin()
        OR invited_user_id = app.current_user_id()
        OR (
            gym_id = app.current_gym_id()
            AND app.has_gym_role(gym_id, VARIADIC ARRAY['gym_owner', 'manager']::text[])
        )
    );

DROP POLICY IF EXISTS policy_gym_invitations_insert ON public.gym_invitations;
CREATE POLICY policy_gym_invitations_insert ON public.gym_invitations
    FOR INSERT WITH CHECK (
        app.is_super_admin()
        OR (
            gym_id = app.current_gym_id()
            AND app.has_gym_role(gym_id, VARIADIC ARRAY['gym_owner', 'manager']::text[])
        )
    );

DROP POLICY IF EXISTS policy_gym_invitations_update ON public.gym_invitations;
CREATE POLICY policy_gym_invitations_update ON public.gym_invitations
    FOR UPDATE USING (
        app.is_super_admin()
        OR invited_user_id = app.current_user_id()
        OR (
            gym_id = app.current_gym_id()
            AND app.has_gym_role(gym_id, VARIADIC ARRAY['gym_owner', 'manager']::text[])
        )
    );

-- ============================================================
-- 4. UPDATE auth_register_individual TO ASSIGN UNIQUE SH_ID
--    AND ADD SAFE SH_ID LOOKUP RPC
-- ============================================================
DROP FUNCTION IF EXISTS app.auth_register_individual(VARCHAR, VARCHAR, TEXT, VARCHAR, VARCHAR, VARCHAR, BOOLEAN);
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
    sh_id             VARCHAR(10),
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
    v_sh_id      VARCHAR(10);
    v_now        TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
    IF p_id IS NULL OR pg_catalog.btrim(p_id) = '' THEN
        RAISE EXCEPTION 'User ID is required' USING ERRCODE = 'SH030';
    END IF;
    IF p_email IS NULL OR pg_catalog.btrim(p_email) = '' THEN
        RAISE EXCEPTION 'Email is required' USING ERRCODE = 'SH030';
    END IF;
    IF p_password_hash IS NULL OR pg_catalog.btrim(p_password_hash) = '' THEN
        RAISE EXCEPTION 'Password hash is required' USING ERRCODE = 'SH030';
    END IF;

    v_email := pg_catalog.lower(pg_catalog.btrim(p_email));
    v_profile_id := 'prof-' || pg_catalog.btrim(p_id);
    v_sh_id := app.generate_unique_sh_id();

    INSERT INTO public.users (
        id, sh_id, email, password_hash, role, is_verified, verification_token, firebase_uid, is_active, token_version, created_at, updated_at
    ) VALUES (
        pg_catalog.btrim(p_id),
        v_sh_id,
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
        id, user_id, sh_id, email, full_name, role, subscription_tier, created_at, updated_at
    ) VALUES (
        v_profile_id,
        pg_catalog.btrim(p_id),
        v_sh_id,
        v_email,
        COALESCE(NULLIF(pg_catalog.btrim(p_full_name), ''), 'Fitness User'),
        'individual',
        'free',
        v_now,
        v_now
    );

    RETURN QUERY
    SELECT pg_catalog.btrim(p_id)::VARCHAR(64),
           v_sh_id,
           v_email::VARCHAR(255),
           COALESCE(NULLIF(pg_catalog.btrim(p_full_name), ''), 'Fitness User')::VARCHAR(255),
           'individual'::VARCHAR(32),
           'free'::VARCHAR(32),
           COALESCE(p_is_verified, FALSE),
           v_now;
END;
$$;

ALTER FUNCTION app.auth_register_individual(VARCHAR, VARCHAR, TEXT, VARCHAR, VARCHAR, VARCHAR, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION app.auth_register_individual(VARCHAR, VARCHAR, TEXT, VARCHAR, VARCHAR, VARCHAR, BOOLEAN) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION app.auth_register_individual(VARCHAR, VARCHAR, TEXT, VARCHAR, VARCHAR, VARCHAR, BOOLEAN) TO shadow_app_user;

DROP FUNCTION IF EXISTS app.auth_lookup_by_sh_id(VARCHAR);
CREATE FUNCTION app.auth_lookup_by_sh_id(
    p_sh_id VARCHAR(10)
)
RETURNS TABLE (
    id          VARCHAR(64),
    sh_id       VARCHAR(10),
    email       VARCHAR(255),
    full_name   VARCHAR(255),
    role        VARCHAR(32),
    is_verified BOOLEAN,
    is_active   BOOLEAN
)
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
    v_caller_id VARCHAR(64);
BEGIN
    v_caller_id := app.current_user_id();
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required to search by SH ID' USING ERRCODE = 'SH010';
    END IF;

    IF p_sh_id IS NULL OR pg_catalog.btrim(p_sh_id) !~ '^[0-9]{10}$' THEN
        RETURN;
    END IF;

    RETURN QUERY
    SELECT u.id,
           u.sh_id,
           u.email,
           COALESCE(p.full_name, 'Fitness User')::VARCHAR(255),
           COALESCE(p.role, 'individual')::VARCHAR(32),
           u.is_verified,
           u.is_active
    FROM public.users u
    LEFT JOIN public.user_profiles p ON p.user_id = u.id
    WHERE u.sh_id = pg_catalog.btrim(p_sh_id)
      AND u.is_active = TRUE
      AND COALESCE(p.is_suspended, FALSE) = FALSE
    LIMIT 1;
END;
$$;

ALTER FUNCTION app.auth_lookup_by_sh_id(VARCHAR) OWNER TO postgres;
REVOKE ALL ON FUNCTION app.auth_lookup_by_sh_id(VARCHAR) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION app.auth_lookup_by_sh_id(VARCHAR) TO shadow_app_user;

COMMIT;

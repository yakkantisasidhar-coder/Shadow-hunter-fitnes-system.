-- server/src/db/sql/010_phase6_security_hardening.sql
-- SHADOW HUNTER FITNESS SYSTEM
-- Phase 6: Forward-Only Security Hardening Migration (NOT EXECUTED AUTOMATICALLY)
-- Addresses: P6-04, P6-05, P6-06, P6-07, P6-08, P6-09, P6-11, P6-15, P6-17
-- Requires migrations 001..009.

BEGIN;

-- ============================================================
-- 1. P6-15: SCHEMA MIGRATION TRACKING TABLE
-- ============================================================
CREATE TABLE IF NOT EXISTS app.schema_migrations (
    filename    VARCHAR(255)    PRIMARY KEY,
    sha256      CHAR(64)        NOT NULL,
    applied_at  TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    applied_by  VARCHAR(128)    NOT NULL DEFAULT current_user
);

REVOKE ALL ON TABLE app.schema_migrations FROM PUBLIC;
GRANT SELECT ON TABLE app.schema_migrations TO shadow_app_user;

-- ============================================================
-- 2. P6-08: SESSION REVOCATION COLUMNS ON public.users
-- ============================================================
ALTER TABLE public.users
    ADD COLUMN IF NOT EXISTS token_version       INTEGER     NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS sessions_revoked_at TIMESTAMPTZ NULL;

-- ============================================================
-- 3. P6-08 & P6-09: HARDENED AUTH RESOLVERS (is_suspended + revocation)
-- ============================================================
DROP FUNCTION IF EXISTS app.resolve_auth_by_firebase_uid(VARCHAR, VARCHAR);
CREATE FUNCTION app.resolve_auth_by_firebase_uid(
    p_firebase_uid   VARCHAR(128),
    p_verified_email VARCHAR(255) DEFAULT NULL
)
RETURNS TABLE (
    id            VARCHAR(64),
    email         VARCHAR(255),
    db_role       VARCHAR(32),
    profile_role  VARCHAR(32),
    firebase_uid  VARCHAR(128),
    is_active     BOOLEAN,
    is_verified   BOOLEAN,
    is_suspended  BOOLEAN
)
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql AS $$
BEGIN
    IF p_firebase_uid IS NULL OR pg_catalog.btrim(p_firebase_uid) = '' THEN
        RAISE EXCEPTION 'Verified Firebase UID is required' USING ERRCODE = 'SH030';
    END IF;

    RETURN QUERY
    SELECT u.id, u.email, u.role AS db_role, p.role AS profile_role,
           u.firebase_uid, u.is_active, u.is_verified,
           COALESCE(p.is_suspended, FALSE) AS is_suspended
    FROM public.users u
    LEFT JOIN public.user_profiles p ON p.user_id = u.id
    WHERE u.firebase_uid = pg_catalog.btrim(p_firebase_uid)
    LIMIT 1;

    IF FOUND THEN
        RETURN;
    END IF;

    IF p_verified_email IS NOT NULL AND pg_catalog.btrim(p_verified_email) <> '' THEN
        RETURN QUERY
        SELECT u.id, u.email, u.role AS db_role, p.role AS profile_role,
               u.firebase_uid, u.is_active, u.is_verified,
               COALESCE(p.is_suspended, FALSE) AS is_suspended
        FROM public.users u
        LEFT JOIN public.user_profiles p ON p.user_id = u.id
        WHERE pg_catalog.lower(u.email) = pg_catalog.lower(pg_catalog.btrim(p_verified_email))
          AND u.firebase_uid IS NULL
        LIMIT 1;
    END IF;
END;
$$;

ALTER FUNCTION app.resolve_auth_by_firebase_uid(VARCHAR, VARCHAR) OWNER TO postgres;
REVOKE ALL ON FUNCTION app.resolve_auth_by_firebase_uid(VARCHAR, VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.resolve_auth_by_firebase_uid(VARCHAR, VARCHAR) TO shadow_app_user;

DROP FUNCTION IF EXISTS app.resolve_auth_by_jwt_user(VARCHAR);
CREATE FUNCTION app.resolve_auth_by_jwt_user(
    p_user_id VARCHAR(64)
)
RETURNS TABLE (
    id                  VARCHAR(64),
    email               VARCHAR(255),
    db_role             VARCHAR(32),
    profile_role        VARCHAR(32),
    firebase_uid        VARCHAR(128),
    is_active           BOOLEAN,
    is_verified         BOOLEAN,
    is_suspended        BOOLEAN,
    token_version       INTEGER,
    sessions_revoked_at TIMESTAMPTZ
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
           u.firebase_uid, u.is_active, u.is_verified,
           COALESCE(p.is_suspended, FALSE) AS is_suspended,
           u.token_version,
           u.sessions_revoked_at
    FROM public.users u
    LEFT JOIN public.user_profiles p ON p.user_id = u.id
    WHERE u.id = pg_catalog.btrim(p_user_id)
    LIMIT 1;
END;
$$;

ALTER FUNCTION app.resolve_auth_by_jwt_user(VARCHAR) OWNER TO postgres;
REVOKE ALL ON FUNCTION app.resolve_auth_by_jwt_user(VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.resolve_auth_by_jwt_user(VARCHAR) TO shadow_app_user;

-- ============================================================
-- 4. P6-06: PREVENT SELF-ESCALATION ON public.users & user_profiles
-- ============================================================
CREATE OR REPLACE FUNCTION app.guard_users_privileged_columns()
RETURNS TRIGGER
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql AS $$
BEGIN
    IF app.current_user_id() IS NOT NULL AND NOT app.is_super_admin() THEN
        IF NEW.role IS DISTINCT FROM OLD.role
           OR NEW.is_active IS DISTINCT FROM OLD.is_active
           OR NEW.is_verified IS DISTINCT FROM OLD.is_verified
           OR NEW.token_version IS DISTINCT FROM OLD.token_version
           OR NEW.sessions_revoked_at IS DISTINCT FROM OLD.sessions_revoked_at THEN
            RAISE EXCEPTION 'Forbidden: Only Super Administrators may modify privileged user columns'
                USING ERRCODE = '42501';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_users_privileged_columns ON public.users;
CREATE TRIGGER trg_guard_users_privileged_columns
    BEFORE UPDATE ON public.users
    FOR EACH ROW
    EXECUTE FUNCTION app.guard_users_privileged_columns();

CREATE OR REPLACE FUNCTION app.guard_user_profiles_privileged_columns()
RETURNS TRIGGER
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql AS $$
BEGIN
    IF app.current_user_id() IS NOT NULL AND NOT app.is_super_admin() THEN
        IF NEW.role IS DISTINCT FROM OLD.role
           OR NEW.is_suspended IS DISTINCT FROM OLD.is_suspended
           OR NEW.subscription_tier IS DISTINCT FROM OLD.subscription_tier THEN
            RAISE EXCEPTION 'Forbidden: Only Super Administrators may modify privileged profile columns'
                USING ERRCODE = '42501';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_user_profiles_privileged_columns ON public.user_profiles;
CREATE TRIGGER trg_guard_user_profiles_privileged_columns
    BEFORE UPDATE ON public.user_profiles
    FOR EACH ROW
    EXECUTE FUNCTION app.guard_user_profiles_privileged_columns();

-- ============================================================
-- 5. P6-07: AUDIT LOG INSERT ANTI-SPOOFING POLICY
-- ============================================================
DROP POLICY IF EXISTS policy_audit_logs_insert ON public.audit_logs;
DROP POLICY IF EXISTS policy_audit_logs_insert_hardened ON public.audit_logs;
CREATE POLICY policy_audit_logs_insert_hardened ON public.audit_logs
    FOR INSERT WITH CHECK (
        app.is_super_admin()
        OR (
            app.current_user_id() IS NOT NULL
            AND actor_id = app.current_user_id()
            AND (gym_id IS NULL OR gym_id = app.current_gym_id())
        )
    );

-- ============================================================
-- 6. P6-04: HARDEN app.book_group_class() AUTHORIZATION
-- ============================================================
CREATE OR REPLACE FUNCTION app.book_group_class(
    p_gym_id        VARCHAR(64),
    p_class_id      VARCHAR(64),
    p_user_id       VARCHAR(64),
    p_member_id     VARCHAR(64),
    p_guest_name    VARCHAR(255),
    p_guest_phone   VARCHAR(32),
    p_guest_email   VARCHAR(255),
    p_booking_type  VARCHAR(32)
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql
AS $$
DECLARE
    v_caller_id     VARCHAR(64);
    v_is_staff      BOOLEAN;
    v_class         RECORD;
    v_enrollment_id VARCHAR(64);
    v_new_count     INTEGER;
BEGIN
    v_caller_id := app.current_user_id();
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required to book group class' USING ERRCODE = 'SH010';
    END IF;

    v_is_staff := app.is_super_admin()
        OR app.has_gym_role(p_gym_id, VARIADIC ARRAY['gym_owner', 'manager', 'trainer', 'receptionist']::text[]);

    IF p_booking_type = 'registered' THEN
        IF p_user_id IS NULL THEN
            RAISE EXCEPTION 'User ID is required for registered booking' USING ERRCODE = 'SH011';
        END IF;
        IF NOT v_is_staff AND p_user_id <> v_caller_id THEN
            RAISE EXCEPTION 'Forbidden: Cannot book a class on behalf of another user' USING ERRCODE = '42501';
        END IF;
    ELSIF p_booking_type = 'guest' THEN
        IF NOT v_is_staff THEN
            RAISE EXCEPTION 'Forbidden: Only authorized gym staff may book guest enrollments' USING ERRCODE = '42501';
        END IF;
    ELSE
        RAISE EXCEPTION 'Invalid booking type' USING ERRCODE = 'SH012';
    END IF;

    SELECT id, gym_id, capacity, booked_count, is_active
    INTO v_class
    FROM public.gym_group_classes
    WHERE id = p_class_id AND gym_id = p_gym_id
    FOR UPDATE;

    IF NOT FOUND OR NOT v_class.is_active THEN
        RAISE EXCEPTION 'Group class not found or inactive' USING ERRCODE = 'SH004';
    END IF;

    IF v_class.booked_count >= v_class.capacity THEN
        RAISE EXCEPTION 'Group class capacity is full' USING ERRCODE = 'SH001';
    END IF;

    IF p_booking_type = 'registered' AND p_user_id IS NOT NULL THEN
        IF EXISTS (
            SELECT 1 FROM public.class_enrollments
            WHERE class_id = p_class_id AND user_id = p_user_id AND status = 'confirmed'
        ) THEN
            RAISE EXCEPTION 'User is already enrolled in this class' USING ERRCODE = 'SH002';
        END IF;
    ELSIF p_booking_type = 'guest' AND p_guest_phone IS NOT NULL THEN
        IF EXISTS (
            SELECT 1 FROM public.class_enrollments
            WHERE class_id = p_class_id AND guest_phone = p_guest_phone AND status = 'confirmed'
        ) THEN
            RAISE EXCEPTION 'Guest is already enrolled in this class' USING ERRCODE = 'SH003';
        END IF;
    END IF;

    v_enrollment_id := 'enr-' || pg_catalog.substr(pg_catalog.md5(pg_catalog.random()::text || pg_catalog.clock_timestamp()::text), 1, 16);

    INSERT INTO public.class_enrollments (
        id, gym_id, class_id, user_id, member_id,
        guest_name, guest_phone, guest_email, booking_type, status
    ) VALUES (
        v_enrollment_id, p_gym_id, p_class_id, p_user_id, p_member_id,
        p_guest_name, p_guest_phone, p_guest_email, p_booking_type, 'confirmed'
    );

    UPDATE public.gym_group_classes
    SET booked_count = booked_count + 1
    WHERE id = p_class_id AND gym_id = p_gym_id
    RETURNING booked_count INTO v_new_count;

    RETURN pg_catalog.jsonb_build_object(
        'success', TRUE,
        'enrollmentId', v_enrollment_id,
        'newBookedCount', v_new_count
    );
END;
$$;

ALTER FUNCTION app.book_group_class(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) OWNER TO postgres;
REVOKE ALL ON FUNCTION app.book_group_class(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.book_group_class(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) TO shadow_app_user;

-- ============================================================
-- 7. P6-05: HARDEN app.claim_trainer_profile() OWNERSHIP CHECK
-- ============================================================
CREATE OR REPLACE FUNCTION app.claim_trainer_profile(
    p_profile_id VARCHAR(64)
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql
AS $$
DECLARE
    v_user_id      VARCHAR(64);
    v_user_email   VARCHAR(255);
    v_is_verified  BOOLEAN;
    v_trainer      RECORD;
    v_is_gym_admin BOOLEAN;
BEGIN
    v_user_id := app.current_user_id();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required to claim trainer profile' USING ERRCODE = 'SH010';
    END IF;

    SELECT email, is_verified
    INTO v_user_email, v_is_verified
    FROM public.users
    WHERE id = v_user_id AND is_active = TRUE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Authenticated user not found or inactive' USING ERRCODE = 'SH010';
    END IF;

    SELECT id, gym_id, user_id, email, name
    INTO v_trainer
    FROM public.gym_trainers
    WHERE id = p_profile_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Trainer profile not found' USING ERRCODE = 'SH004';
    END IF;

    IF v_trainer.user_id IS NOT NULL AND v_trainer.user_id <> v_user_id THEN
        RAISE EXCEPTION 'Trainer profile is already claimed by another user' USING ERRCODE = 'SH014';
    END IF;

    v_is_gym_admin := app.is_super_admin()
        OR app.has_gym_role(v_trainer.gym_id, VARIADIC ARRAY['gym_owner', 'manager']::text[]);

    IF NOT v_is_gym_admin THEN
        IF v_trainer.email IS NULL
           OR NOT COALESCE(v_is_verified, FALSE)
           OR pg_catalog.lower(pg_catalog.btrim(v_trainer.email)) <> pg_catalog.lower(pg_catalog.btrim(v_user_email)) THEN
            RAISE EXCEPTION 'Forbidden: Verified email match or gym administrator approval required to claim trainer profile'
                USING ERRCODE = '42501';
        END IF;
    END IF;

    UPDATE public.gym_trainers
    SET user_id = v_user_id, updated_at = NOW()
    WHERE id = p_profile_id;

    RETURN pg_catalog.jsonb_build_object(
        'success', TRUE,
        'trainerId', v_trainer.id,
        'gymId', v_trainer.gym_id,
        'userId', v_user_id
    );
END;
$$;

ALTER FUNCTION app.claim_trainer_profile(VARCHAR) OWNER TO postgres;
REVOKE ALL ON FUNCTION app.claim_trainer_profile(VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.claim_trainer_profile(VARCHAR) TO shadow_app_user;

-- ============================================================
-- 8. P6-11: ROLE-SCOPED TENANT RLS POLICIES (USING + WITH CHECK)
-- ============================================================
DROP POLICY IF EXISTS policy_team_members_iso ON public.team_members;
CREATE POLICY policy_team_members_select ON public.team_members
    FOR SELECT USING (gym_id = app.current_gym_id() OR app.is_super_admin());
CREATE POLICY policy_team_members_write ON public.team_members
    FOR ALL
    USING (app.is_super_admin() OR (gym_id = app.current_gym_id() AND app.has_gym_role(gym_id, VARIADIC ARRAY['gym_owner', 'manager']::text[])))
    WITH CHECK (app.is_super_admin() OR (gym_id = app.current_gym_id() AND app.has_gym_role(gym_id, VARIADIC ARRAY['gym_owner', 'manager']::text[])));

DROP POLICY IF EXISTS policy_team_invites_iso ON public.team_invites;
CREATE POLICY policy_team_invites_select ON public.team_invites
    FOR SELECT USING (gym_id = app.current_gym_id() OR app.is_super_admin());
CREATE POLICY policy_team_invites_write ON public.team_invites
    FOR ALL
    USING (app.is_super_admin() OR (gym_id = app.current_gym_id() AND app.has_gym_role(gym_id, VARIADIC ARRAY['gym_owner', 'manager']::text[])))
    WITH CHECK (app.is_super_admin() OR (gym_id = app.current_gym_id() AND app.has_gym_role(gym_id, VARIADIC ARRAY['gym_owner', 'manager']::text[])));

DROP POLICY IF EXISTS policy_gym_entitlements_iso ON public.gym_entitlements;
CREATE POLICY policy_gym_entitlements_select ON public.gym_entitlements
    FOR SELECT USING (gym_id = app.current_gym_id() OR app.is_super_admin());
CREATE POLICY policy_gym_entitlements_write ON public.gym_entitlements
    FOR ALL
    USING (app.is_super_admin())
    WITH CHECK (app.is_super_admin());

DROP POLICY IF EXISTS policy_gym_invoices_iso ON public.gym_invoices;
CREATE POLICY policy_gym_invoices_select ON public.gym_invoices
    FOR SELECT USING (gym_id = app.current_gym_id() OR app.is_super_admin());
CREATE POLICY policy_gym_invoices_write ON public.gym_invoices
    FOR ALL
    USING (app.is_super_admin() OR (gym_id = app.current_gym_id() AND app.has_gym_role(gym_id, VARIADIC ARRAY['gym_owner', 'manager', 'receptionist']::text[])))
    WITH CHECK (app.is_super_admin() OR (gym_id = app.current_gym_id() AND app.has_gym_role(gym_id, VARIADIC ARRAY['gym_owner', 'manager', 'receptionist']::text[])));

DROP POLICY IF EXISTS policy_gym_payments_iso ON public.gym_payments;
CREATE POLICY policy_gym_payments_select ON public.gym_payments
    FOR SELECT USING (gym_id = app.current_gym_id() OR app.is_super_admin());
CREATE POLICY policy_gym_payments_write ON public.gym_payments
    FOR ALL
    USING (app.is_super_admin() OR (gym_id = app.current_gym_id() AND app.has_gym_role(gym_id, VARIADIC ARRAY['gym_owner', 'manager', 'receptionist']::text[])))
    WITH CHECK (app.is_super_admin() OR (gym_id = app.current_gym_id() AND app.has_gym_role(gym_id, VARIADIC ARRAY['gym_owner', 'manager', 'receptionist']::text[])));

DROP POLICY IF EXISTS policy_gym_trainers_write ON public.gym_trainers;
DROP POLICY IF EXISTS policy_gym_trainers_write_hardened ON public.gym_trainers;
CREATE POLICY policy_gym_trainers_write_hardened ON public.gym_trainers
    FOR ALL
    USING (app.is_super_admin() OR (gym_id = app.current_gym_id() AND app.has_gym_role(gym_id, VARIADIC ARRAY['gym_owner', 'manager']::text[])))
    WITH CHECK (app.is_super_admin() OR (gym_id = app.current_gym_id() AND app.has_gym_role(gym_id, VARIADIC ARRAY['gym_owner', 'manager']::text[])));

DROP POLICY IF EXISTS policy_gym_brandings_iso ON public.gym_brandings;
CREATE POLICY policy_gym_brandings_select ON public.gym_brandings
    FOR SELECT USING (gym_id = app.current_gym_id() OR app.is_super_admin());
CREATE POLICY policy_gym_brandings_write ON public.gym_brandings
    FOR ALL
    USING (app.is_super_admin() OR (gym_id = app.current_gym_id() AND app.has_gym_role(gym_id, VARIADIC ARRAY['gym_owner', 'manager']::text[])))
    WITH CHECK (app.is_super_admin() OR (gym_id = app.current_gym_id() AND app.has_gym_role(gym_id, VARIADIC ARRAY['gym_owner', 'manager']::text[])));

DROP POLICY IF EXISTS policy_gym_gallery_iso ON public.gym_gallery_items;
CREATE POLICY policy_gym_gallery_select ON public.gym_gallery_items
    FOR SELECT USING (gym_id = app.current_gym_id() OR app.is_super_admin());
CREATE POLICY policy_gym_gallery_write ON public.gym_gallery_items
    FOR ALL
    USING (app.is_super_admin() OR (gym_id = app.current_gym_id() AND app.has_gym_role(gym_id, VARIADIC ARRAY['gym_owner', 'manager']::text[])))
    WITH CHECK (app.is_super_admin() OR (gym_id = app.current_gym_id() AND app.has_gym_role(gym_id, VARIADIC ARRAY['gym_owner', 'manager']::text[])));

DROP POLICY IF EXISTS policy_pt_packages_iso ON public.pt_packages;
CREATE POLICY policy_pt_packages_select ON public.pt_packages
    FOR SELECT USING (gym_id = app.current_gym_id() OR app.is_super_admin());
CREATE POLICY policy_pt_packages_write ON public.pt_packages
    FOR ALL
    USING (app.is_super_admin() OR (gym_id = app.current_gym_id() AND app.has_gym_role(gym_id, VARIADIC ARRAY['gym_owner', 'manager', 'trainer']::text[])))
    WITH CHECK (app.is_super_admin() OR (gym_id = app.current_gym_id() AND app.has_gym_role(gym_id, VARIADIC ARRAY['gym_owner', 'manager', 'trainer']::text[])));

-- ============================================================
-- 9. P6-17: SANITIZED PUBLIC TRAINER PROFILE VIEW
-- ============================================================
CREATE OR REPLACE VIEW public.trainer_public_profiles AS
SELECT
    t.id,
    t.gym_id,
    t.name,
    t.specialty,
    t.experience_years,
    t.bio,
    t.profile_photo_url,
    t.verification_status,
    t.average_rating,
    t.review_count,
    t.district_rank,
    t.state_rank,
    t.national_rank,
    t.qualifications,
    t.certifications,
    t.specializations,
    t.associated_gyms,
    t.rating_breakdown,
    t.achievements,
    t.approved_reviews,
    CASE
        WHEN COALESCE((t.public_contact ->> 'showContact')::boolean, FALSE) = TRUE
            THEN t.public_contact
        ELSE '{"showContact": false}'::jsonb
    END AS public_contact
FROM public.gym_trainers t
WHERE t.is_active = TRUE;

GRANT SELECT ON TABLE public.trainer_public_profiles TO shadow_app_user;

COMMIT;

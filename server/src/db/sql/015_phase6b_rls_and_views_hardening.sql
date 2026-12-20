-- ============================================================
-- Migration 015: Phase 6B Views, Member RLS, Trainer Privacy & Booking Hardening
-- Dependencies:
--   - 001_core_schema.sql (users, user_profiles)
--   - 002_gym_trainer_pt_classes.sql (gyms, public_gym_directory, gym_members, gym_trainers)
--   - 010_phase6_security_hardening.sql (trainer_public_profiles, book_group_class)
--   - 012_trainer_select_rls.sql (trainer_public_profiles grants)
-- DO NOT EXECUTE AUTOMATICALLY.
-- ============================================================

BEGIN;

-- ============================================================
-- 1. P1-A: HARDEN public.public_gym_directory (READ-ONLY, SECURITY INVOKER)
-- Prevents view-based INSERT/UPDATE/DELETE against public.gyms.
-- ============================================================
DROP VIEW IF EXISTS public.public_gym_directory;
CREATE VIEW public.public_gym_directory
WITH (security_invoker = true) AS
SELECT
    id,
    name,
    address,
    city,
    capacity,
    member_count,
    facilities,
    status,
    claim_status,
    verification_status,
    logo_url,
    cover_image_url
FROM public.gyms
WHERE status = 'approved';

ALTER VIEW public.public_gym_directory OWNER TO postgres;
REVOKE ALL ON TABLE public.public_gym_directory FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.public_gym_directory TO shadow_app_user;

-- ============================================================
-- 2. P2-C: HARDEN public.trainer_public_profiles (SAFE JSONB + SUSPENSION FILTER)
-- Replaces unsafe ::boolean cast with lowercase text check and excludes suspended users.
-- ============================================================
DROP VIEW IF EXISTS public.trainer_public_profiles;
CREATE VIEW public.trainer_public_profiles AS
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
        WHEN pg_catalog.jsonb_typeof(t.public_contact) = 'object'
         AND pg_catalog.lower(pg_catalog.btrim(COALESCE(t.public_contact ->> 'showContact', ''))) = 'true'
            THEN pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
                'showContact', TRUE,
                'email', t.public_contact ->> 'email',
                'phone', t.public_contact ->> 'phone'
            ))
        ELSE '{"showContact": false}'::jsonb
    END AS public_contact
FROM public.gym_trainers t
LEFT JOIN public.users u ON u.id = t.user_id
LEFT JOIN public.user_profiles up ON up.user_id = t.user_id
WHERE t.is_active = TRUE
  AND COALESCE(u.is_active, TRUE) = TRUE
  AND COALESCE(up.is_suspended, FALSE) = FALSE;

ALTER VIEW public.trainer_public_profiles OWNER TO postgres;
REVOKE ALL ON TABLE public.trainer_public_profiles FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.trainer_public_profiles TO shadow_app_user;

-- ============================================================
-- 3. P2-D: SANITIZED PUBLIC MEMBER PROFILE RESOLVER
-- Never returns email, phone, billing, medical, weight, or progress photos.
-- ============================================================
CREATE OR REPLACE FUNCTION app.get_public_member_profile(
    p_member_id VARCHAR(64)
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
    v_prof    RECORD;
    v_privacy JSONB;
    v_show_bio BOOLEAN;
    v_show_rankings BOOLEAN;
    v_show_consistency BOOLEAN;
    v_workouts_count INTEGER := 0;
    v_total_volume NUMERIC := 0;
    v_total_minutes INTEGER := 0;
BEGIN
    IF p_member_id IS NULL OR pg_catalog.btrim(p_member_id) = '' THEN
        RETURN pg_catalog.jsonb_build_object('status', 'not_found');
    END IF;

    SELECT up.user_id,
           COALESCE(NULLIF(pg_catalog.btrim(up.public_display_name), ''), up.full_name) AS display_name,
           up.custom_avatar_url,
           up.public_profile_enabled,
           up.public_bio,
           up.privacy_settings,
           up.district_rank,
           up.state_rank,
           up.national_rank,
           up.is_suspended,
           u.is_active,
           gm.gym_id,
           g.name AS gym_name,
           g.city AS gym_city,
           g.district AS gym_district,
           g.state AS gym_state
    INTO v_prof
    FROM public.user_profiles up
    INNER JOIN public.users u ON u.id = up.user_id
    LEFT JOIN public.gym_members gm
           ON gm.user_id = up.user_id AND gm.status = 'active'
    LEFT JOIN public.gyms g
           ON g.id = gm.gym_id AND g.status = 'approved'
    WHERE up.user_id = pg_catalog.btrim(p_member_id)
    ORDER BY gm.approved_at DESC NULLS LAST
    LIMIT 1;

    IF NOT FOUND OR NOT v_prof.is_active OR v_prof.is_suspended THEN
        RETURN pg_catalog.jsonb_build_object('status', 'not_found');
    END IF;

    IF COALESCE(v_prof.public_profile_enabled, TRUE) = FALSE THEN
        RETURN pg_catalog.jsonb_build_object('status', 'private');
    END IF;

    v_privacy := COALESCE(v_prof.privacy_settings, '{}'::jsonb);
    v_show_bio := pg_catalog.lower(COALESCE(v_privacy ->> 'showBio', 'true')) = 'true';
    v_show_rankings := pg_catalog.lower(COALESCE(v_privacy ->> 'showRankings', 'true')) = 'true';
    v_show_consistency := pg_catalog.lower(COALESCE(v_privacy ->> 'showConsistency', 'true')) = 'true';

    IF v_show_consistency THEN
        SELECT pg_catalog.count(*)::INTEGER,
               COALESCE(pg_catalog.sum(wl.total_volume_kg), 0),
               COALESCE(pg_catalog.sum(wl.duration_minutes), 0)::INTEGER
        INTO v_workouts_count, v_total_volume, v_total_minutes
        FROM public.workout_logs wl
        WHERE wl.user_id = v_prof.user_id;
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'status', 'found',
        'member', pg_catalog.jsonb_build_object(
            'id', v_prof.user_id,
            'displayName', v_prof.display_name,
            'avatarUrl', v_prof.custom_avatar_url,
            'gymId', v_prof.gym_id,
            'gymName', v_prof.gym_name,
            'district', v_prof.gym_district,
            'state', v_prof.gym_state,
            'bio', CASE WHEN v_show_bio THEN v_prof.public_bio ELSE NULL END,
            'districtRank', CASE WHEN v_show_rankings THEN v_prof.district_rank ELSE NULL END,
            'stateRank', CASE WHEN v_show_rankings THEN v_prof.state_rank ELSE NULL END,
            'nationalRank', CASE WHEN v_show_rankings THEN v_prof.national_rank ELSE NULL END,
            'workoutConsistency', CASE
                WHEN v_show_consistency THEN pg_catalog.jsonb_build_object(
                    'totalWorkouts', v_workouts_count,
                    'totalVolumeKg', v_total_volume,
                    'totalTrainingMinutes', v_total_minutes
                )
                ELSE NULL
            END,
            'badges', '[]'::jsonb,
            'privacy', pg_catalog.jsonb_build_object(
                'isPublic', TRUE,
                'hiddenFieldsConcealed', TRUE
            )
        )
    );
END;
$$;

ALTER FUNCTION app.get_public_member_profile(VARCHAR) OWNER TO postgres;
REVOKE ALL ON FUNCTION app.get_public_member_profile(VARCHAR) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION app.get_public_member_profile(VARCHAR) TO shadow_app_user;

-- ============================================================
-- 4. P3-F: SPLIT public.gym_members RLS & PROTECT PRIVILEGED FIELDS
-- Prevents members from modifying gym_id, status, assigned_trainer_id, plan_id, etc.
-- ============================================================
DROP POLICY IF EXISTS policy_gym_members_iso ON public.gym_members;
DROP POLICY IF EXISTS policy_gym_members_select ON public.gym_members;
DROP POLICY IF EXISTS policy_gym_members_insert ON public.gym_members;
DROP POLICY IF EXISTS policy_gym_members_update ON public.gym_members;
DROP POLICY IF EXISTS policy_gym_members_delete ON public.gym_members;

CREATE POLICY policy_gym_members_select ON public.gym_members
    FOR SELECT USING (
        app.is_super_admin()
        OR gym_id = app.current_gym_id()
        OR user_id = app.current_user_id()
    );

CREATE POLICY policy_gym_members_insert ON public.gym_members
    FOR INSERT WITH CHECK (
        app.is_super_admin()
        OR (
            gym_id = app.current_gym_id()
            AND app.has_gym_role(gym_id, VARIADIC ARRAY['gym_owner', 'manager', 'receptionist']::text[])
        )
        OR (
            user_id = app.current_user_id()
            AND status = 'pending'
            AND assigned_trainer_id IS NULL
            AND approved_at IS NULL
        )
    );

CREATE POLICY policy_gym_members_update ON public.gym_members
    FOR UPDATE USING (
        app.is_super_admin()
        OR (
            gym_id = app.current_gym_id()
            AND app.has_gym_role(gym_id, VARIADIC ARRAY['gym_owner', 'manager', 'trainer', 'receptionist']::text[])
        )
        OR user_id = app.current_user_id()
    )
    WITH CHECK (
        app.is_super_admin()
        OR (
            gym_id = app.current_gym_id()
            AND app.has_gym_role(gym_id, VARIADIC ARRAY['gym_owner', 'manager', 'trainer', 'receptionist']::text[])
        )
        OR user_id = app.current_user_id()
    );

CREATE POLICY policy_gym_members_delete ON public.gym_members
    FOR DELETE USING (
        app.is_super_admin()
        OR (
            gym_id = app.current_gym_id()
            AND app.has_gym_role(gym_id, VARIADIC ARRAY['gym_owner', 'manager']::text[])
        )
    );

CREATE OR REPLACE FUNCTION app.guard_gym_members_protected_fields()
RETURNS TRIGGER
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
    v_is_staff BOOLEAN;
BEGIN
    IF app.is_super_admin() THEN
        RETURN NEW;
    END IF;

    v_is_staff := (
        OLD.gym_id = app.current_gym_id()
        AND app.has_gym_role(OLD.gym_id, VARIADIC ARRAY['gym_owner', 'manager', 'trainer', 'receptionist']::text[])
    );

    IF v_is_staff THEN
        IF NEW.gym_id IS DISTINCT FROM OLD.gym_id OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
            RAISE EXCEPTION 'Forbidden: Cannot reassign gym_id or user_id on gym_members' USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
    END IF;

    IF NEW.gym_id IS DISTINCT FROM OLD.gym_id
       OR NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.status IS DISTINCT FROM OLD.status
       OR NEW.member_category IS DISTINCT FROM OLD.member_category
       OR NEW.active_services IS DISTINCT FROM OLD.active_services
       OR NEW.plan_id IS DISTINCT FROM OLD.plan_id
       OR NEW.plan_name IS DISTINCT FROM OLD.plan_name
       OR NEW.monthly_fee IS DISTINCT FROM OLD.monthly_fee
       OR NEW.start_date IS DISTINCT FROM OLD.start_date
       OR NEW.expiry_date IS DISTINCT FROM OLD.expiry_date
       OR NEW.assigned_trainer_id IS DISTINCT FROM OLD.assigned_trainer_id
       OR NEW.assigned_trainer_name IS DISTINCT FROM OLD.assigned_trainer_name
       OR NEW.approved_at IS DISTINCT FROM OLD.approved_at THEN
        RAISE EXCEPTION 'Forbidden: Members cannot modify protected membership, trainer, or billing fields' USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
END;
$$;

ALTER FUNCTION app.guard_gym_members_protected_fields() OWNER TO postgres;
REVOKE ALL ON FUNCTION app.guard_gym_members_protected_fields() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_gym_members_protect_fields ON public.gym_members;
CREATE TRIGGER trg_gym_members_protect_fields
    BEFORE UPDATE ON public.gym_members
    FOR EACH ROW
    EXECUTE FUNCTION app.guard_gym_members_protected_fields();

-- ============================================================
-- 5. P4-G: HARDEN app.book_group_class() ACTIVE MEMBERSHIP & MEMBER_ID CHECK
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
    v_member_row_id VARCHAR(64);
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
        IF NOT v_is_staff THEN
            IF p_user_id <> v_caller_id THEN
                RAISE EXCEPTION 'Forbidden: Cannot book a class on behalf of another user' USING ERRCODE = '42501';
            END IF;

            SELECT gm.id
            INTO v_member_row_id
            FROM public.gym_members gm
            WHERE gm.gym_id = p_gym_id
              AND gm.user_id = v_caller_id
              AND gm.status = 'active'
            LIMIT 1;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'Forbidden: Active gym membership required to book group class' USING ERRCODE = '42501';
            END IF;

            IF p_member_id IS NOT NULL AND p_member_id <> v_member_row_id AND p_member_id <> v_caller_id THEN
                RAISE EXCEPTION 'Forbidden: Invalid member_id for authenticated user' USING ERRCODE = '42501';
            END IF;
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
        v_enrollment_id, p_gym_id, p_class_id, p_user_id, COALESCE(v_member_row_id, p_member_id),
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
REVOKE ALL ON FUNCTION app.book_group_class(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION app.book_group_class(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) TO shadow_app_user;

COMMIT;

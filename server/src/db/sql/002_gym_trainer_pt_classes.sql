-- server/src/db/sql/002_gym_trainer_pt_classes.sql
-- Task 4 Step 7A: Gyms, Public Directory, Members, Trainers, PT, Group Classes, Attendance, Branding, Gallery, Team
-- Non-destructive, idempotent DDL. Requires 001_core_schema.sql.

-- ============================================================
-- 1. GYMS & PUBLIC DIRECTORY VIEW
-- ============================================================
CREATE TABLE IF NOT EXISTS public.gyms (
    id                  VARCHAR(64)     PRIMARY KEY,
    name                VARCHAR(255)    NOT NULL,
    owner_id            VARCHAR(64)     NOT NULL REFERENCES public.users(id),
    owner_email         VARCHAR(255)    NOT NULL,
    owner_name          VARCHAR(255)    NOT NULL,
    address             TEXT            NOT NULL,
    city                VARCHAR(128)    NOT NULL,
    district            VARCHAR(128)    NULL,
    state               VARCHAR(128)    NULL,
    country             VARCHAR(128)    NULL DEFAULT 'India',
    phone               VARCHAR(32)     NULL,
    join_code           VARCHAR(32)     NOT NULL,
    capacity            INTEGER         NOT NULL DEFAULT 100,
    member_count        INTEGER         NOT NULL DEFAULT 0,
    announcements_count INTEGER         NOT NULL DEFAULT 0,
    facilities          JSONB           NOT NULL DEFAULT '[]'::jsonb,
    partnership_tier    VARCHAR(64)     NOT NULL DEFAULT 'standard',
    status              VARCHAR(32)     NOT NULL DEFAULT 'pending'
                            CHECK (status IN ('pending', 'approved', 'suspended')),
    claim_status        VARCHAR(32)     NOT NULL DEFAULT 'verified'
                            CHECK (claim_status IN ('unclaimed', 'pending_review', 'verified', 'rejected')),
    verification_status VARCHAR(32)     NOT NULL DEFAULT 'verified'
                            CHECK (verification_status IN ('unverified', 'under_review', 'verified', 'rejected')),
    logo_url            TEXT            NULL,
    cover_image_url     TEXT            NULL,
    website_url         TEXT            NULL,
    website_status      VARCHAR(32)     NOT NULL DEFAULT 'unverified',
    website_verified_at TIMESTAMPTZ     NULL,
    ownership_history   JSONB           NOT NULL DEFAULT '[]'::jsonb,
    created_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_gyms_join_code
    ON public.gyms (join_code);

CREATE INDEX IF NOT EXISTS idx_gyms_status_city
    ON public.gyms (status, city);

-- Sanitized public gym directory (excludes owner_email, owner_name, phone, join_code)
CREATE OR REPLACE VIEW public.public_gym_directory AS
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

-- ============================================================
-- 2. GYM MEMBERS
-- ============================================================
CREATE TABLE IF NOT EXISTS public.gym_members (
    id                      VARCHAR(64)     PRIMARY KEY,
    gym_id                  VARCHAR(64)     NOT NULL REFERENCES public.gyms(id) ON DELETE CASCADE,
    user_id                 VARCHAR(64)     NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    user_name               VARCHAR(255)    NOT NULL,
    user_email              VARCHAR(255)    NOT NULL,
    phone                   VARCHAR(32)     NULL,
    status                  VARCHAR(32)     NOT NULL DEFAULT 'pending'
                                CHECK (status IN ('pending', 'active', 'suspended', 'inactive', 'expired', 'rejected')),
    member_category         VARCHAR(64)     NOT NULL DEFAULT 'general',
    active_services         JSONB           NOT NULL DEFAULT '["general_membership"]'::jsonb,
    plan_id                 VARCHAR(64)     NULL,
    plan_name               VARCHAR(255)    NULL,
    monthly_fee             NUMERIC(12,2)   NOT NULL DEFAULT 0,
    start_date              DATE            NULL,
    expiry_date             DATE            NULL,
    fitness_goal            VARCHAR(255)    NULL,
    assigned_trainer_id     VARCHAR(64)     NULL,
    assigned_trainer_name   VARCHAR(255)    NULL,
    whatsapp_consent        BOOLEAN         NOT NULL DEFAULT FALSE,
    whatsapp_opt_out        BOOLEAN         NOT NULL DEFAULT FALSE,
    whatsapp_number         VARCHAR(32)     NULL,
    applied_at              TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    approved_at             TIMESTAMPTZ     NULL,
    updated_at              TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_gym_members_gym_user
    ON public.gym_members (gym_id, user_id);

CREATE INDEX IF NOT EXISTS idx_gym_members_gym_status
    ON public.gym_members (gym_id, status);

-- ============================================================
-- 3. TRAINERS & AVAILABILITY
-- ============================================================
CREATE TABLE IF NOT EXISTS public.gym_trainers (
    id                      VARCHAR(64)     PRIMARY KEY,
    gym_id                  VARCHAR(64)     NOT NULL REFERENCES public.gyms(id) ON DELETE CASCADE,
    user_id                 VARCHAR(64)     NULL REFERENCES public.users(id) ON DELETE SET NULL,
    name                    VARCHAR(255)    NOT NULL,
    email                   VARCHAR(255)    NULL,
    specialty               VARCHAR(255)    NOT NULL,
    experience_years        INTEGER         NOT NULL DEFAULT 3,
    bio                     TEXT            NULL,
    profile_photo_url       TEXT            NULL,
    assigned_clients_count  INTEGER         NOT NULL DEFAULT 0,
    approved_reviews        JSONB           NOT NULL DEFAULT '[]'::jsonb,
    review_count            INTEGER         NOT NULL DEFAULT 0,
    average_rating          NUMERIC(4,2)    NOT NULL DEFAULT 5.00,
    district_rank           INTEGER         NULL,
    state_rank              INTEGER         NULL,
    national_rank           INTEGER         NULL,
    verification_status     VARCHAR(32)     NOT NULL DEFAULT 'unverified',
    is_active               BOOLEAN         NOT NULL DEFAULT TRUE,
    created_at              TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gym_trainers_gym_active
    ON public.gym_trainers (gym_id, is_active);

CREATE TABLE IF NOT EXISTS public.trainer_availabilities (
    trainer_id      VARCHAR(64)     PRIMARY KEY REFERENCES public.gym_trainers(id) ON DELETE CASCADE,
    gym_id          VARCHAR(64)     NOT NULL REFERENCES public.gyms(id) ON DELETE CASCADE,
    working_days    JSONB           NOT NULL DEFAULT '[]'::jsonb,
    time_slots      JSONB           NOT NULL DEFAULT '[]'::jsonb,
    max_clients     INTEGER         NOT NULL DEFAULT 15,
    updated_at      TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

-- ============================================================
-- 4. PERSONAL TRAINING (PT) PACKAGES & SESSIONS
-- ============================================================
CREATE TABLE IF NOT EXISTS public.pt_packages (
    id                          VARCHAR(64)     PRIMARY KEY,
    gym_id                      VARCHAR(64)     NOT NULL REFERENCES public.gyms(id) ON DELETE CASCADE,
    name                        VARCHAR(255)    NOT NULL,
    type                        VARCHAR(32)     NOT NULL DEFAULT 'one_on_one'
                                    CHECK (type IN ('one_on_one', 'group')),
    total_sessions              INTEGER         NOT NULL,
    price_inr                   NUMERIC(12,2)   NOT NULL,
    validity_days               INTEGER         NOT NULL DEFAULT 30,
    description                 TEXT            NULL,
    trainer_specialty_required  VARCHAR(255)    NULL,
    is_active                   BOOLEAN         NOT NULL DEFAULT TRUE,
    created_at                  TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pt_packages_gym_active
    ON public.pt_packages (gym_id, is_active);

CREATE TABLE IF NOT EXISTS public.pt_sessions (
    id                  VARCHAR(64)     PRIMARY KEY,
    gym_id              VARCHAR(64)     NOT NULL REFERENCES public.gyms(id) ON DELETE CASCADE,
    trainer_id          VARCHAR(64)     NOT NULL REFERENCES public.gym_trainers(id) ON DELETE CASCADE,
    trainer_name        VARCHAR(255)    NOT NULL,
    member_id           VARCHAR(64)     NOT NULL,
    member_name         VARCHAR(255)    NOT NULL,
    package_id          VARCHAR(64)     NULL REFERENCES public.pt_packages(id) ON DELETE SET NULL,
    package_name        VARCHAR(255)    NULL,
    scheduled_at        TIMESTAMPTZ     NOT NULL,
    duration_minutes    INTEGER         NOT NULL DEFAULT 60,
    status              VARCHAR(32)     NOT NULL DEFAULT 'scheduled'
                            CHECK (status IN ('scheduled', 'completed', 'cancelled')),
    session_notes       TEXT            NULL,
    logged_by           VARCHAR(64)     NULL,
    completed_at        TIMESTAMPTZ     NULL,
    created_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pt_sessions_gym_scheduled
    ON public.pt_sessions (gym_id, scheduled_at DESC);

-- ============================================================
-- 5. ATTENDANCE & GROUP CLASSES
-- ============================================================
CREATE TABLE IF NOT EXISTS public.gym_attendance (
    id              VARCHAR(64)     PRIMARY KEY,
    gym_id          VARCHAR(64)     NOT NULL REFERENCES public.gyms(id) ON DELETE CASCADE,
    member_id       VARCHAR(64)     NOT NULL,
    member_name     VARCHAR(255)    NOT NULL,
    check_in_time   TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    check_out_time  TIMESTAMPTZ     NULL,
    date            DATE            NOT NULL DEFAULT CURRENT_DATE
);

CREATE INDEX IF NOT EXISTS idx_gym_attendance_gym_date
    ON public.gym_attendance (gym_id, date DESC, check_in_time DESC);

CREATE TABLE IF NOT EXISTS public.gym_group_classes (
    id                  VARCHAR(64)     PRIMARY KEY,
    gym_id              VARCHAR(64)     NOT NULL REFERENCES public.gyms(id) ON DELETE CASCADE,
    title               VARCHAR(255)    NOT NULL,
    instructor_name     VARCHAR(255)    NULL,
    day_of_week         VARCHAR(32)     NOT NULL,
    start_time          VARCHAR(32)     NOT NULL,
    duration_minutes    INTEGER         NOT NULL DEFAULT 60,
    capacity            INTEGER         NOT NULL DEFAULT 20,
    booked_count        INTEGER         NOT NULL DEFAULT 0 CHECK (booked_count >= 0),
    is_active           BOOLEAN         NOT NULL DEFAULT TRUE,
    created_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gym_group_classes_gym_active
    ON public.gym_group_classes (gym_id, is_active);

CREATE TABLE IF NOT EXISTS public.class_enrollments (
    id              VARCHAR(64)     PRIMARY KEY,
    gym_id          VARCHAR(64)     NOT NULL REFERENCES public.gyms(id) ON DELETE CASCADE,
    class_id        VARCHAR(64)     NOT NULL REFERENCES public.gym_group_classes(id) ON DELETE CASCADE,
    user_id         VARCHAR(64)     NULL REFERENCES public.users(id) ON DELETE SET NULL,
    member_id       VARCHAR(64)     NULL,
    guest_name      VARCHAR(255)    NULL,
    guest_phone     VARCHAR(32)     NULL,
    guest_email     VARCHAR(255)    NULL,
    booking_type    VARCHAR(32)     NOT NULL DEFAULT 'registered'
                        CHECK (booking_type IN ('registered', 'guest')),
    status          VARCHAR(32)     NOT NULL DEFAULT 'confirmed'
                        CHECK (status IN ('confirmed', 'cancelled')),
    enrolled_at     TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_class_enrollments_user_active
    ON public.class_enrollments (class_id, user_id)
    WHERE user_id IS NOT NULL AND status = 'confirmed';

CREATE UNIQUE INDEX IF NOT EXISTS uq_class_enrollments_guest_active
    ON public.class_enrollments (class_id, guest_phone)
    WHERE guest_phone IS NOT NULL AND status = 'confirmed';

-- ============================================================
-- 6. GYM BRANDING, GALLERY, AND GYM TEAM
-- ============================================================
CREATE TABLE IF NOT EXISTS public.gym_brandings (
    gym_id              VARCHAR(64)     PRIMARY KEY REFERENCES public.gyms(id) ON DELETE CASCADE,
    gym_name            VARCHAR(255)    NOT NULL,
    primary_color       VARCHAR(32)     NOT NULL DEFAULT '#E11D48',
    secondary_color     VARCHAR(32)     NOT NULL DEFAULT '#0F172A',
    logo_url            TEXT            NULL,
    cover_image_url     TEXT            NULL,
    tagline             TEXT            NULL,
    custom_domain       VARCHAR(255)    NULL,
    white_label_enabled BOOLEAN         NOT NULL DEFAULT FALSE,
    updated_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.gym_gallery_items (
    id              VARCHAR(64)     PRIMARY KEY,
    gym_id          VARCHAR(64)     NOT NULL REFERENCES public.gyms(id) ON DELETE CASCADE,
    image_url       TEXT            NOT NULL,
    caption         TEXT            NULL,
    display_order   INTEGER         NOT NULL DEFAULT 0,
    uploaded_at     TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gym_gallery_items_gym
    ON public.gym_gallery_items (gym_id, display_order ASC);

CREATE TABLE IF NOT EXISTS public.team_members (
    id          VARCHAR(64)     PRIMARY KEY,
    gym_id      VARCHAR(64)     NOT NULL REFERENCES public.gyms(id) ON DELETE CASCADE,
    user_id     VARCHAR(64)     NULL REFERENCES public.users(id) ON DELETE SET NULL,
    email       VARCHAR(255)    NOT NULL,
    full_name   VARCHAR(255)    NULL,
    role        VARCHAR(64)     NOT NULL,
    permissions JSONB           NOT NULL DEFAULT '[]'::jsonb,
    status      VARCHAR(32)     NOT NULL DEFAULT 'active',
    invited_at  TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.team_invites (
    id              VARCHAR(64)     PRIMARY KEY,
    gym_id          VARCHAR(64)     NOT NULL REFERENCES public.gyms(id) ON DELETE CASCADE,
    email           VARCHAR(255)    NOT NULL,
    role            VARCHAR(64)     NOT NULL,
    permissions     JSONB           NOT NULL DEFAULT '[]'::jsonb,
    invite_token    VARCHAR(128)    NOT NULL UNIQUE,
    status          VARCHAR(32)     NOT NULL DEFAULT 'pending',
    expires_at      TIMESTAMPTZ     NOT NULL,
    created_by      VARCHAR(64)     NULL,
    created_at      TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

-- ============================================================
-- 7. HARDENED SECURITY DEFINER STORED PROCEDURES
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
    v_class         RECORD;
    v_enrollment_id VARCHAR(64);
    v_new_count     INTEGER;
BEGIN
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

CREATE OR REPLACE FUNCTION app.claim_trainer_profile(
    p_profile_id VARCHAR(64)
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql
AS $$
DECLARE
    v_user_id VARCHAR(64);
    v_trainer RECORD;
BEGIN
    v_user_id := app.current_user_id();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required to claim trainer profile' USING ERRCODE = 'SH010';
    END IF;

    SELECT id, gym_id, user_id, name INTO v_trainer
    FROM public.gym_trainers
    WHERE id = p_profile_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Trainer profile not found' USING ERRCODE = 'SH004';
    END IF;

    IF v_trainer.user_id IS NOT NULL AND v_trainer.user_id <> v_user_id THEN
        RAISE EXCEPTION 'Trainer profile is already claimed by another user' USING ERRCODE = 'SH014';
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

REVOKE ALL ON FUNCTION app.book_group_class(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.book_group_class(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) TO shadow_app_user;

REVOKE ALL ON FUNCTION app.claim_trainer_profile(VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.claim_trainer_profile(VARCHAR) TO shadow_app_user;

-- ============================================================
-- 8. ROW LEVEL SECURITY POLICIES
-- ============================================================
ALTER TABLE public.gyms ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_gyms_select ON public.gyms FOR SELECT USING (status = 'approved' OR owner_id = app.current_user_id() OR id = app.current_gym_id() OR app.is_super_admin());
CREATE POLICY policy_gyms_insert ON public.gyms FOR INSERT WITH CHECK (owner_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_gyms_update ON public.gyms FOR UPDATE USING (owner_id = app.current_user_id() OR id = app.current_gym_id() OR app.is_super_admin());

ALTER TABLE public.gym_members ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_gym_members_iso ON public.gym_members FOR ALL USING (gym_id = app.current_gym_id() OR user_id = app.current_user_id() OR app.is_super_admin());

ALTER TABLE public.gym_trainers ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_gym_trainers_select ON public.gym_trainers FOR SELECT USING (is_active = TRUE OR gym_id = app.current_gym_id() OR app.is_super_admin());
CREATE POLICY policy_gym_trainers_write ON public.gym_trainers FOR ALL USING (gym_id = app.current_gym_id() OR app.is_super_admin());

ALTER TABLE public.trainer_availabilities ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_trainer_avail_iso ON public.trainer_availabilities FOR ALL USING (gym_id = app.current_gym_id() OR app.is_super_admin());

ALTER TABLE public.pt_packages ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_pt_packages_iso ON public.pt_packages FOR ALL USING (gym_id = app.current_gym_id() OR app.is_super_admin());

ALTER TABLE public.pt_sessions ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_pt_sessions_iso ON public.pt_sessions FOR ALL USING (gym_id = app.current_gym_id() OR app.is_super_admin());

ALTER TABLE public.gym_attendance ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_gym_attendance_iso ON public.gym_attendance FOR ALL USING (gym_id = app.current_gym_id() OR app.is_super_admin());

ALTER TABLE public.gym_group_classes ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_gym_classes_select ON public.gym_group_classes FOR SELECT USING (gym_id = app.current_gym_id() OR is_active = TRUE OR app.is_super_admin());
CREATE POLICY policy_gym_classes_write ON public.gym_group_classes FOR ALL USING (gym_id = app.current_gym_id() OR app.is_super_admin()) WITH CHECK (gym_id = app.current_gym_id() OR app.is_super_admin());

ALTER TABLE public.class_enrollments ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_class_enrollments_iso ON public.class_enrollments FOR ALL USING (gym_id = app.current_gym_id() OR user_id = app.current_user_id() OR app.is_super_admin());

ALTER TABLE public.gym_brandings ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_gym_brandings_iso ON public.gym_brandings FOR ALL USING (gym_id = app.current_gym_id() OR app.is_super_admin());

ALTER TABLE public.gym_gallery_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_gym_gallery_iso ON public.gym_gallery_items FOR ALL USING (gym_id = app.current_gym_id() OR app.is_super_admin());

ALTER TABLE public.team_members ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_team_members_iso ON public.team_members FOR ALL USING (gym_id = app.current_gym_id() OR app.is_super_admin());

ALTER TABLE public.team_invites ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_team_invites_iso ON public.team_invites FOR ALL USING (gym_id = app.current_gym_id() OR app.is_super_admin());

-- server/src/db/sql/003_fitness_billing_whatsapp.sql
-- Task 4 Step 7A: Fitness, Billing, Subscriptions, Communication, Missions, and WhatsApp Modules
-- Non-destructive, idempotent DDL. Requires 001_core_schema.sql and 002_gym_trainer_pt_classes.sql.

-- ============================================================
-- 1. FITNESS, WORKOUTS, NUTRITION & PROGRESS
-- ============================================================
CREATE TABLE IF NOT EXISTS public.exercises (
    id              VARCHAR(64)     PRIMARY KEY,
    name            VARCHAR(255)    NOT NULL,
    muscle_group    VARCHAR(64)     NOT NULL,
    equipment       VARCHAR(128)    NULL,
    difficulty      VARCHAR(32)     NULL,
    instructions    TEXT            NULL,
    video_url       TEXT            NULL
);

CREATE TABLE IF NOT EXISTS public.workout_programs (
    id              VARCHAR(64)     PRIMARY KEY,
    title           VARCHAR(255)    NOT NULL,
    category        VARCHAR(64)     NOT NULL,
    difficulty      VARCHAR(32)     NULL,
    duration_weeks  INTEGER         NULL,
    description     TEXT            NULL,
    exercises       JSONB           NOT NULL DEFAULT '[]'::jsonb,
    created_at      TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.workout_history (
    id                  VARCHAR(64)     PRIMARY KEY,
    user_id             VARCHAR(64)     NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    program_title       VARCHAR(255)    NOT NULL,
    completed_at        TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    duration_minutes    INTEGER         NOT NULL DEFAULT 0,
    calories_burned     INTEGER         NOT NULL DEFAULT 0,
    exercises_count     INTEGER         NOT NULL DEFAULT 0,
    total_sets          INTEGER         NOT NULL DEFAULT 0,
    total_volume_kg     NUMERIC(12,2)   NOT NULL DEFAULT 0,
    sets_data           JSONB           NOT NULL DEFAULT '[]'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_workout_history_user_completed
    ON public.workout_history (user_id, completed_at DESC);

CREATE TABLE IF NOT EXISTS public.nutrition_logs (
    id                  VARCHAR(64)     PRIMARY KEY,
    user_id             VARCHAR(64)     NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    date                DATE            NOT NULL,
    calorie_target      INTEGER         NOT NULL DEFAULT 2200,
    water_target_ml     INTEGER         NOT NULL DEFAULT 3000,
    water_current_ml    INTEGER         NOT NULL DEFAULT 0,
    meals               JSONB           NOT NULL DEFAULT '[]'::jsonb
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_nutrition_logs_user_date
    ON public.nutrition_logs (user_id, date);

CREATE TABLE IF NOT EXISTS public.body_measurements (
    id          VARCHAR(64)     PRIMARY KEY,
    user_id     VARCHAR(64)     NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    date        DATE            NOT NULL,
    weight_kg   NUMERIC(6,2)    NULL,
    chest_cm    NUMERIC(6,2)    NULL,
    waist_cm    NUMERIC(6,2)    NULL,
    arms_cm     NUMERIC(6,2)    NULL,
    thighs_cm   NUMERIC(6,2)    NULL,
    hips_cm     NUMERIC(6,2)    NULL,
    calves_cm   NUMERIC(6,2)    NULL,
    notes       TEXT            NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_body_measurements_user_date
    ON public.body_measurements (user_id, date);

CREATE TABLE IF NOT EXISTS public.progress_photos (
    id          VARCHAR(64)     PRIMARY KEY,
    user_id     VARCHAR(64)     NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    date        DATE            NOT NULL,
    tag         VARCHAR(64)     NULL,
    image_url   TEXT            NOT NULL,
    weight_kg   NUMERIC(6,2)    NULL,
    notes       TEXT            NULL,
    created_at  TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_progress_photos_user_date
    ON public.progress_photos (user_id, date DESC);

-- ============================================================
-- 2. BILLING, SUBSCRIPTIONS, ENTITLEMENTS & WEBHOOKS
-- ============================================================
CREATE TABLE IF NOT EXISTS public.subscription_plans (
    id              VARCHAR(64)     PRIMARY KEY,
    name            VARCHAR(255)    NOT NULL,
    price_inr       NUMERIC(12,2)   NOT NULL,
    billing_cycle   VARCHAR(32)     NOT NULL DEFAULT 'monthly',
    features        JSONB           NOT NULL DEFAULT '[]'::jsonb,
    is_active       BOOLEAN         NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.gym_plans (
    id              VARCHAR(64)     PRIMARY KEY,
    gym_id          VARCHAR(64)     NOT NULL REFERENCES public.gyms(id) ON DELETE CASCADE,
    name            VARCHAR(255)    NOT NULL,
    monthly_fee     NUMERIC(12,2)   NOT NULL,
    billing_cycle   VARCHAR(32)     NOT NULL DEFAULT 'monthly',
    duration_months INTEGER         NOT NULL DEFAULT 1,
    features        JSONB           NOT NULL DEFAULT '[]'::jsonb,
    is_active       BOOLEAN         NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.gym_entitlements (
    gym_id              VARCHAR(64)     PRIMARY KEY REFERENCES public.gyms(id) ON DELETE CASCADE,
    plan_id             VARCHAR(64)     NOT NULL,
    plan_name           VARCHAR(255)    NOT NULL,
    status              VARCHAR(32)     NOT NULL DEFAULT 'active'
                            CHECK (status IN ('active', 'suspended', 'expired')),
    start_date          TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    expiry_date         TIMESTAMPTZ     NOT NULL,
    max_members         INTEGER         NOT NULL DEFAULT 500,
    max_staff           INTEGER         NOT NULL DEFAULT 20,
    enabled_features    JSONB           NOT NULL DEFAULT '[]'::jsonb,
    updated_by          VARCHAR(64)     NULL,
    updated_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.gym_invoices (
    id              VARCHAR(64)     PRIMARY KEY,
    gym_id          VARCHAR(64)     NOT NULL REFERENCES public.gyms(id) ON DELETE CASCADE,
    member_id       VARCHAR(64)     NULL,
    member_name     VARCHAR(255)    NOT NULL,
    member_email    VARCHAR(255)    NULL,
    amount          NUMERIC(12,2)   NOT NULL,
    paid_amount     NUMERIC(12,2)   NOT NULL DEFAULT 0,
    billing_month   VARCHAR(32)     NOT NULL,
    due_date        DATE            NOT NULL,
    status          VARCHAR(32)     NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'partial', 'paid', 'overdue', 'cancelled')),
    receipt_number  VARCHAR(64)     NULL,
    items           JSONB           NOT NULL DEFAULT '[]'::jsonb,
    generated_at    TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gym_invoices_gym_generated
    ON public.gym_invoices (gym_id, generated_at DESC);

CREATE TABLE IF NOT EXISTS public.gym_payments (
    id              VARCHAR(64)     PRIMARY KEY,
    gym_id          VARCHAR(64)     NOT NULL REFERENCES public.gyms(id) ON DELETE CASCADE,
    member_id       VARCHAR(64)     NULL,
    member_name     VARCHAR(255)    NOT NULL,
    amount          NUMERIC(12,2)   NOT NULL,
    payment_method  VARCHAR(32)     NOT NULL
                        CHECK (payment_method IN ('cash', 'upi', 'card', 'bank_transfer', 'online')),
    receipt_number  VARCHAR(64)     NOT NULL,
    invoice_id      VARCHAR(64)     NULL REFERENCES public.gym_invoices(id) ON DELETE SET NULL,
    recorded_by     VARCHAR(64)     NULL,
    notes           TEXT            NULL,
    paid_at         TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gym_payments_gym_paid
    ON public.gym_payments (gym_id, paid_at DESC);

CREATE TABLE IF NOT EXISTS public.payments (
    id                  VARCHAR(64)     PRIMARY KEY,
    user_id             VARCHAR(64)     NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    gym_id              VARCHAR(64)     NULL REFERENCES public.gyms(id) ON DELETE SET NULL,
    user_email          VARCHAR(255)    NOT NULL,
    razorpay_order_id   VARCHAR(128)    NOT NULL UNIQUE,
    razorpay_payment_id VARCHAR(128)    NULL,
    amount_inr          NUMERIC(12,2)   NOT NULL,
    currency            VARCHAR(8)      NOT NULL DEFAULT 'INR',
    plan_name           VARCHAR(255)    NOT NULL,
    status              VARCHAR(32)     NOT NULL DEFAULT 'created'
                            CHECK (status IN ('created', 'captured', 'success', 'failed', 'refunded')),
    discount_applied    BOOLEAN         NOT NULL DEFAULT FALSE,
    created_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.webhook_events (
    id                  VARCHAR(128)    PRIMARY KEY,
    provider            VARCHAR(64)     NOT NULL,
    event_type          VARCHAR(128)    NOT NULL,
    status              VARCHAR(32)     NOT NULL DEFAULT 'created'
                            CHECK (status IN ('created', 'processing', 'processed', 'ignored', 'failed')),
    payload             JSONB           NOT NULL DEFAULT '{}'::jsonb,
    processing_attempts INTEGER         NOT NULL DEFAULT 0,
    last_attempted_at   TIMESTAMPTZ     NULL,
    processed_at        TIMESTAMPTZ     NULL,
    created_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

-- ============================================================
-- 3. COMMUNICATION, NOTIFICATIONS & MISSIONS
-- ============================================================
CREATE TABLE IF NOT EXISTS public.notifications (
    id          VARCHAR(64)     PRIMARY KEY DEFAULT ('notif-' || pg_catalog.substr(pg_catalog.md5(pg_catalog.random()::text || pg_catalog.clock_timestamp()::text), 1, 16)),
    user_id     VARCHAR(64)     NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    title       VARCHAR(255)    NOT NULL,
    message     TEXT            NOT NULL,
    type        VARCHAR(64)     NOT NULL DEFAULT 'system',
    read        BOOLEAN         NOT NULL DEFAULT FALSE,
    created_at  TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_user_created
    ON public.notifications (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.chat_messages (
    id          VARCHAR(64)     PRIMARY KEY,
    user_id     VARCHAR(64)     NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    role        VARCHAR(32)     NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
    content     TEXT            NOT NULL,
    timestamp   TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_user_ts
    ON public.chat_messages (user_id, timestamp ASC);

CREATE TABLE IF NOT EXISTS public.gym_announcements (
    id          VARCHAR(64)     PRIMARY KEY,
    gym_id      VARCHAR(64)     NOT NULL REFERENCES public.gyms(id) ON DELETE CASCADE,
    title       VARCHAR(255)    NOT NULL,
    content     TEXT            NOT NULL,
    priority    VARCHAR(32)     NOT NULL DEFAULT 'normal',
    author      VARCHAR(255)    NULL,
    created_at  TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gym_announcements_gym
    ON public.gym_announcements (gym_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.gym_messages (
    id                  VARCHAR(64)     PRIMARY KEY,
    gym_id              VARCHAR(64)     NOT NULL REFERENCES public.gyms(id) ON DELETE CASCADE,
    sender_id           VARCHAR(64)     NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    sender_name         VARCHAR(255)    NOT NULL,
    sender_role         VARCHAR(64)     NOT NULL,
    channel             VARCHAR(32)     NOT NULL DEFAULT 'community'
                            CHECK (channel IN ('community', 'trainer_qa')),
    target_trainer_id   VARCHAR(64)     NULL,
    target_trainer_name VARCHAR(255)    NULL,
    content             TEXT            NOT NULL,
    created_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gym_messages_gym_channel
    ON public.gym_messages (gym_id, channel, created_at ASC);

CREATE TABLE IF NOT EXISTS public.dynamic_missions (
    id          VARCHAR(64)     PRIMARY KEY,
    title       VARCHAR(255)    NOT NULL,
    description TEXT            NULL,
    category    VARCHAR(64)     NULL,
    points      INTEGER         NOT NULL DEFAULT 50,
    is_active   BOOLEAN         NOT NULL DEFAULT TRUE,
    created_at  TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.user_mission_progress (
    id          VARCHAR(64)     PRIMARY KEY,
    user_id     VARCHAR(64)     NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    mission_id  VARCHAR(64)     NOT NULL REFERENCES public.dynamic_missions(id) ON DELETE CASCADE,
    progress    INTEGER         NOT NULL DEFAULT 0,
    completed   BOOLEAN         NOT NULL DEFAULT FALSE,
    updated_at  TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.point_transactions (
    id                  VARCHAR(64)     PRIMARY KEY,
    user_id             VARCHAR(64)     NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    points_earned       INTEGER         NOT NULL,
    reason              TEXT            NULL,
    verification_status VARCHAR(32)     NOT NULL DEFAULT 'verified',
    timestamp           TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

-- ============================================================
-- 4. WHATSAPP & CREATIVE STUDIO TABLES
-- ============================================================
CREATE TABLE IF NOT EXISTS public.whatsapp_integrations (
    gym_id                      VARCHAR(64)     PRIMARY KEY REFERENCES public.gyms(id) ON DELETE CASCADE,
    status                      VARCHAR(32)     NOT NULL DEFAULT 'disconnected',
    phone_number_id             VARCHAR(128)    NULL,
    waba_id                     VARCHAR(128)    NULL,
    access_token_encrypted      TEXT            NULL, -- AES-256-GCM encrypted envelope only
    display_phone_number        VARCHAR(64)     NULL,
    verified_name               VARCHAR(255)    NULL,
    quality_rating              VARCHAR(32)     NULL DEFAULT 'GREEN',
    messaging_limit_tier        VARCHAR(32)     NULL DEFAULT 'TIER_1K',
    webhook_verified            BOOLEAN         NOT NULL DEFAULT FALSE,
    monthly_message_allowance   INTEGER         NOT NULL DEFAULT 2500,
    monthly_messages_sent       INTEGER         NOT NULL DEFAULT 0,
    provider_charges_inr        NUMERIC(12,2)   NOT NULL DEFAULT 0,
    last_health_check           TIMESTAMPTZ     NULL,
    connected_at                TIMESTAMPTZ     NULL,
    disconnected_at             TIMESTAMPTZ     NULL,
    updated_at                  TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.whatsapp_templates (
    id                          VARCHAR(64)     PRIMARY KEY,
    gym_id                      VARCHAR(64)     NOT NULL,
    name                        VARCHAR(255)    NOT NULL,
    category                    VARCHAR(64)     NOT NULL DEFAULT 'MARKETING',
    language                    VARCHAR(16)     NOT NULL DEFAULT 'en',
    header_type                 VARCHAR(32)     NOT NULL DEFAULT 'NONE',
    header_text_or_media_url    TEXT            NULL,
    body_text                   TEXT            NOT NULL,
    footer_text                 TEXT            NULL,
    example_variables           JSONB           NOT NULL DEFAULT '[]'::jsonb,
    status                      VARCHAR(32)     NOT NULL DEFAULT 'APPROVED',
    created_at                  TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.whatsapp_campaigns (
    id                  VARCHAR(64)     PRIMARY KEY,
    gym_id              VARCHAR(64)     NOT NULL REFERENCES public.gyms(id) ON DELETE CASCADE,
    name                VARCHAR(255)    NOT NULL,
    template_id         VARCHAR(64)     NULL,
    total_recipients    INTEGER         NOT NULL DEFAULT 0,
    status              VARCHAR(32)     NOT NULL DEFAULT 'queued',
    created_by          VARCHAR(64)     NULL,
    created_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.whatsapp_message_logs (
    id                  VARCHAR(64)     PRIMARY KEY,
    gym_id              VARCHAR(64)     NOT NULL REFERENCES public.gyms(id) ON DELETE CASCADE,
    campaign_id         VARCHAR(64)     NULL REFERENCES public.whatsapp_campaigns(id) ON DELETE SET NULL,
    member_id           VARCHAR(64)     NULL,
    member_name         VARCHAR(255)    NULL,
    recipient_phone     VARCHAR(32)     NOT NULL,
    template_name       VARCHAR(255)    NULL,
    provider_message_id VARCHAR(128)    NULL,
    status              VARCHAR(32)     NOT NULL DEFAULT 'queued',
    failure_reason      TEXT            NULL,
    submitted_at        TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    delivered_at        TIMESTAMPTZ     NULL,
    read_at             TIMESTAMPTZ     NULL
);

CREATE INDEX IF NOT EXISTS idx_wa_message_logs_provider_id
    ON public.whatsapp_message_logs (provider_message_id)
    WHERE provider_message_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.whatsapp_automation_settings (
    gym_id                      VARCHAR(64)     PRIMARY KEY REFERENCES public.gyms(id) ON DELETE CASCADE,
    expiry_reminder_days_before INTEGER         NOT NULL DEFAULT 3,
    birthday_wishes_enabled     BOOLEAN         NOT NULL DEFAULT TRUE,
    welcome_message_enabled     BOOLEAN         NOT NULL DEFAULT TRUE,
    payment_receipt_enabled     BOOLEAN         NOT NULL DEFAULT TRUE,
    class_reminder_hours_before INTEGER         NOT NULL DEFAULT 2,
    quiet_hours_start           VARCHAR(16)     NOT NULL DEFAULT '21:00',
    quiet_hours_end             VARCHAR(16)     NOT NULL DEFAULT '08:00',
    settings_json               JSONB           NOT NULL DEFAULT '{}'::jsonb,
    updated_at                  TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.whatsapp_consent_records (
    id              VARCHAR(64)     PRIMARY KEY,
    gym_id          VARCHAR(64)     NOT NULL REFERENCES public.gyms(id) ON DELETE CASCADE,
    member_id       VARCHAR(64)     NULL,
    member_name     VARCHAR(255)    NOT NULL,
    phone_number    VARCHAR(32)     NULL,
    whatsapp_number VARCHAR(32)     NOT NULL,
    country_code    VARCHAR(16)     NOT NULL DEFAULT '+91',
    has_consent     BOOLEAN         NOT NULL DEFAULT FALSE, -- Strict default FALSE
    opted_out       BOOLEAN         NOT NULL DEFAULT FALSE,
    opted_out_at    TIMESTAMPTZ     NULL,
    consent_date    TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    consent_source  VARCHAR(64)     NOT NULL DEFAULT 'in_person',
    updated_at      TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_wa_consent_gym_number
    ON public.whatsapp_consent_records (gym_id, whatsapp_number);

CREATE TABLE IF NOT EXISTS public.whatsapp_consent_audit (
    id              VARCHAR(64)     PRIMARY KEY,
    gym_id          VARCHAR(64)     NOT NULL REFERENCES public.gyms(id) ON DELETE CASCADE,
    member_id       VARCHAR(64)     NULL,
    whatsapp_number VARCHAR(32)     NOT NULL,
    previous_state  JSONB           NULL,
    new_state       JSONB           NOT NULL,
    action          VARCHAR(64)     NOT NULL,
    source          VARCHAR(64)     NOT NULL,
    ip_address      VARCHAR(64)     NULL,
    reason          TEXT            NULL,
    created_at      TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.gym_design_templates (
    id          VARCHAR(64)     PRIMARY KEY,
    gym_id      VARCHAR(64)     NOT NULL,
    title       VARCHAR(255)    NOT NULL,
    category    VARCHAR(64)     NOT NULL,
    image_url   TEXT            NULL,
    design_json JSONB           NOT NULL DEFAULT '{}'::jsonb,
    created_at  TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

-- ============================================================
-- 5. ROW LEVEL SECURITY POLICIES
-- ============================================================
ALTER TABLE public.workout_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_workout_history_own ON public.workout_history FOR ALL USING (user_id = app.current_user_id() OR app.is_super_admin());

ALTER TABLE public.nutrition_logs ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_nutrition_logs_own ON public.nutrition_logs FOR ALL USING (user_id = app.current_user_id() OR app.is_super_admin());

ALTER TABLE public.body_measurements ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_body_measurements_own ON public.body_measurements FOR ALL USING (user_id = app.current_user_id() OR app.is_super_admin());

ALTER TABLE public.progress_photos ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_progress_photos_own ON public.progress_photos FOR ALL USING (user_id = app.current_user_id() OR app.is_super_admin());

ALTER TABLE public.gym_plans ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_gym_plans_select ON public.gym_plans FOR SELECT USING (gym_id = app.current_gym_id() OR is_active = TRUE OR app.is_super_admin());
CREATE POLICY policy_gym_plans_write ON public.gym_plans FOR ALL USING (gym_id = app.current_gym_id() OR app.is_super_admin()) WITH CHECK (gym_id = app.current_gym_id() OR app.is_super_admin());

ALTER TABLE public.gym_entitlements ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_gym_entitlements_iso ON public.gym_entitlements FOR ALL USING (gym_id = app.current_gym_id() OR app.is_super_admin());

ALTER TABLE public.gym_invoices ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_gym_invoices_iso ON public.gym_invoices FOR ALL USING (gym_id = app.current_gym_id() OR app.is_super_admin());

ALTER TABLE public.gym_payments ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_gym_payments_iso ON public.gym_payments FOR ALL USING (gym_id = app.current_gym_id() OR app.is_super_admin());

ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_payments_own ON public.payments FOR ALL USING (user_id = app.current_user_id() OR app.is_super_admin());

-- Privileged SaaS payment settlement helper for verified webhooks (restricted to trusted backend role shadow_app_user).
-- Resolves ownership strictly from the stored public.payments order record rather than trusting webhook notes.userId.
CREATE OR REPLACE FUNCTION app.settle_saas_payment_from_webhook(
    p_razorpay_order_id VARCHAR(128),
    p_razorpay_payment_id VARCHAR(128),
    p_expected_amount NUMERIC(12,2),
    p_expected_currency VARCHAR(8),
    p_claimed_user_id VARCHAR(64) DEFAULT NULL,
    p_expected_gym_id VARCHAR(64) DEFAULT NULL
)
RETURNS TABLE (
    found BOOLEAN,
    activated BOOLEAN,
    already_processed BOOLEAN,
    resolved_user_id VARCHAR(64),
    resolved_gym_id VARCHAR(64),
    payment_id VARCHAR(64),
    mismatch_reason TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
AS $$
DECLARE
    v_payment public.payments%ROWTYPE;
BEGIN
    IF p_razorpay_order_id IS NULL OR length(trim(p_razorpay_order_id)) = 0 THEN
        RETURN QUERY SELECT FALSE, FALSE, FALSE, NULL::VARCHAR(64), NULL::VARCHAR(64), NULL::VARCHAR(64), 'Missing razorpay_order_id'::TEXT;
        RETURN;
    END IF;

    SELECT * INTO v_payment
    FROM public.payments
    WHERE razorpay_order_id = p_razorpay_order_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN QUERY SELECT FALSE, FALSE, FALSE, NULL::VARCHAR(64), NULL::VARCHAR(64), NULL::VARCHAR(64), 'Unknown razorpay_order_id'::TEXT;
        RETURN;
    END IF;

    IF p_claimed_user_id IS NOT NULL AND length(trim(p_claimed_user_id)) > 0 AND v_payment.user_id <> p_claimed_user_id THEN
        RETURN QUERY SELECT TRUE, FALSE, FALSE, v_payment.user_id, v_payment.gym_id, v_payment.id, 'Claimed user_id does not match stored payment owner'::TEXT;
        RETURN;
    END IF;

    IF p_expected_gym_id IS NOT NULL AND length(trim(p_expected_gym_id)) > 0 AND v_payment.gym_id IS NOT NULL AND v_payment.gym_id <> p_expected_gym_id THEN
        RETURN QUERY SELECT TRUE, FALSE, FALSE, v_payment.user_id, v_payment.gym_id, v_payment.id, 'Gym ID mismatch against stored order'::TEXT;
        RETURN;
    END IF;

    IF v_payment.razorpay_payment_id IS NOT NULL AND p_razorpay_payment_id IS NOT NULL AND v_payment.razorpay_payment_id <> p_razorpay_payment_id THEN
        RETURN QUERY SELECT TRUE, FALSE, FALSE, v_payment.user_id, v_payment.gym_id, v_payment.id, 'razorpay_payment_id mismatch against stored order'::TEXT;
        RETURN;
    END IF;

    IF p_expected_amount IS NULL OR v_payment.amount_inr <> p_expected_amount OR upper(v_payment.currency) <> upper(COALESCE(p_expected_currency, 'INR')) THEN
        RETURN QUERY SELECT TRUE, FALSE, FALSE, v_payment.user_id, v_payment.gym_id, v_payment.id, 'Amount or currency mismatch against stored order'::TEXT;
        RETURN;
    END IF;

    IF v_payment.status = 'success' THEN
        RETURN QUERY SELECT TRUE, FALSE, TRUE, v_payment.user_id, v_payment.gym_id, v_payment.id, NULL::TEXT;
        RETURN;
    END IF;

    UPDATE public.payments
    SET status = 'success',
        razorpay_payment_id = COALESCE(p_razorpay_payment_id, razorpay_payment_id),
        updated_at = NOW()
    WHERE id = v_payment.id;

    RETURN QUERY SELECT TRUE, TRUE, FALSE, v_payment.user_id, v_payment.gym_id, v_payment.id, NULL::TEXT;
END;
$$;

REVOKE ALL ON FUNCTION app.settle_saas_payment_from_webhook(VARCHAR, VARCHAR, NUMERIC, VARCHAR, VARCHAR, VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.settle_saas_payment_from_webhook(VARCHAR, VARCHAR, NUMERIC, VARCHAR, VARCHAR, VARCHAR) TO shadow_app_user;

ALTER TABLE public.webhook_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_webhook_events_admin ON public.webhook_events FOR ALL USING (app.is_super_admin()) WITH CHECK (app.is_super_admin());

-- Privileged server-side webhook processing helpers (restricted to trusted backend role shadow_app_user)
CREATE OR REPLACE FUNCTION app.claim_webhook_event(
    p_id VARCHAR(128),
    p_provider VARCHAR(64),
    p_event_type VARCHAR(128),
    p_status VARCHAR(32),
    p_payload JSONB
)
RETURNS TABLE (inserted BOOLEAN, event_row public.webhook_events)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
AS $$
DECLARE
    v_row public.webhook_events;
BEGIN
    INSERT INTO public.webhook_events (
        id, provider, event_type, status, payload, processing_attempts, last_attempted_at
    ) VALUES (
        p_id, p_provider, p_event_type, p_status, COALESCE(p_payload, '{}'::jsonb), 1, NOW()
    )
    ON CONFLICT (id) DO NOTHING
    RETURNING * INTO v_row;

    IF v_row.id IS NOT NULL THEN
        RETURN QUERY SELECT TRUE, v_row;
    ELSE
        RETURN QUERY SELECT FALSE, NULL::public.webhook_events;
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION app.update_webhook_event_status(
    p_id VARCHAR(128),
    p_status VARCHAR(32)
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
AS $$
BEGIN
    UPDATE public.webhook_events
    SET status = p_status,
        processed_at = NOW()
    WHERE id = p_id;
END;
$$;

REVOKE ALL ON FUNCTION app.claim_webhook_event(VARCHAR, VARCHAR, VARCHAR, VARCHAR, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.claim_webhook_event(VARCHAR, VARCHAR, VARCHAR, VARCHAR, JSONB) TO shadow_app_user;
REVOKE ALL ON FUNCTION app.update_webhook_event_status(VARCHAR, VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.update_webhook_event_status(VARCHAR, VARCHAR) TO shadow_app_user;

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_notifications_own ON public.notifications FOR ALL USING (user_id = app.current_user_id() OR app.is_super_admin());

ALTER TABLE public.chat_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_chat_messages_own ON public.chat_messages FOR ALL USING (user_id = app.current_user_id() OR app.is_super_admin());

ALTER TABLE public.gym_announcements ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_gym_announcements_iso ON public.gym_announcements FOR ALL USING (gym_id = app.current_gym_id() OR app.is_super_admin());

ALTER TABLE public.gym_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_gym_messages_iso ON public.gym_messages FOR ALL USING (gym_id = app.current_gym_id() OR app.is_super_admin());

ALTER TABLE public.user_mission_progress ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_mission_progress_own ON public.user_mission_progress FOR ALL USING (user_id = app.current_user_id() OR app.is_super_admin());

ALTER TABLE public.point_transactions ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_point_tx_own ON public.point_transactions FOR ALL USING (user_id = app.current_user_id() OR app.is_super_admin());

ALTER TABLE public.whatsapp_integrations ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_wa_integrations_iso ON public.whatsapp_integrations FOR ALL USING (gym_id = app.current_gym_id() OR app.is_super_admin());

ALTER TABLE public.whatsapp_templates ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_wa_templates_select ON public.whatsapp_templates FOR SELECT USING (gym_id = app.current_gym_id() OR gym_id = 'system' OR app.is_super_admin());
CREATE POLICY policy_wa_templates_write ON public.whatsapp_templates FOR ALL USING ((gym_id = app.current_gym_id() AND gym_id <> 'system') OR app.is_super_admin()) WITH CHECK ((gym_id = app.current_gym_id() AND gym_id <> 'system') OR app.is_super_admin());

ALTER TABLE public.whatsapp_campaigns ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_wa_campaigns_iso ON public.whatsapp_campaigns FOR ALL USING (gym_id = app.current_gym_id() OR app.is_super_admin());

ALTER TABLE public.whatsapp_message_logs ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_wa_logs_iso ON public.whatsapp_message_logs FOR ALL USING (gym_id = app.current_gym_id() OR app.is_super_admin());

ALTER TABLE public.whatsapp_automation_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_wa_auto_iso ON public.whatsapp_automation_settings FOR ALL USING (gym_id = app.current_gym_id() OR app.is_super_admin());

ALTER TABLE public.whatsapp_consent_records ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_wa_consent_iso ON public.whatsapp_consent_records FOR ALL USING (gym_id = app.current_gym_id() OR app.is_super_admin());

ALTER TABLE public.whatsapp_consent_audit ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_wa_consent_audit_iso ON public.whatsapp_consent_audit FOR ALL USING (gym_id = app.current_gym_id() OR app.is_super_admin());

ALTER TABLE public.gym_design_templates ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_gym_design_templates_select ON public.gym_design_templates FOR SELECT USING (gym_id = app.current_gym_id() OR gym_id = 'system' OR app.is_super_admin());
CREATE POLICY policy_gym_design_templates_write ON public.gym_design_templates FOR ALL USING ((gym_id = app.current_gym_id() AND gym_id <> 'system') OR app.is_super_admin()) WITH CHECK ((gym_id = app.current_gym_id() AND gym_id <> 'system') OR app.is_super_admin());

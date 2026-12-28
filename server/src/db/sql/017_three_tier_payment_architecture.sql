-- ============================================================
-- Migration 017: Three-Tier Subscription, Gym Membership & Direct UPI QR Architecture
-- Strictly additive. Preserves all existing users, gyms, plans, payments, RLS & triggers.
-- Dependencies:
--   - 001_core_schema.sql (users, user_profiles, user_gym_access)
--   - 002_gym_trainer_pt_classes.sql (gyms, gym_members)
--   - 003_fitness_billing_whatsapp.sql (subscription_plans, gym_plans, gym_entitlements, payments)
--   - 014_immutable_payment_plan_id.sql (payments.plan_id)
--   - 016_auth_otp_shid_invitations.sql (users.sh_id)
-- ============================================================

BEGIN;

-- ============================================================
-- 1. EXTEND public.subscription_plans FOR AUDIENCE & ENTITLEMENTS
-- ============================================================
ALTER TABLE public.subscription_plans
    ADD COLUMN IF NOT EXISTS plan_audience VARCHAR(32) NOT NULL DEFAULT 'individual';

ALTER TABLE public.subscription_plans
    ADD COLUMN IF NOT EXISTS description TEXT NULL;

ALTER TABLE public.subscription_plans
    ADD COLUMN IF NOT EXISTS entitlements_json JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.subscription_plans
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE public.user_profiles
    ADD COLUMN IF NOT EXISTS subscription_expires_at TIMESTAMPTZ NULL;

-- Restricted SECURITY DEFINER function for Super Admin plan updates.
-- shadow_app_user retains SELECT-only on public.subscription_plans; direct UPDATE is not granted.
CREATE OR REPLACE FUNCTION app.admin_update_subscription_plan(
    p_plan_id           VARCHAR(64),
    p_name              VARCHAR(255) DEFAULT NULL,
    p_price_inr         NUMERIC(12,2) DEFAULT NULL,
    p_description       TEXT DEFAULT NULL,
    p_features          JSONB DEFAULT NULL,
    p_entitlements_json JSONB DEFAULT NULL,
    p_is_active         BOOLEAN DEFAULT NULL
)
RETURNS TABLE (
    id                VARCHAR(64),
    name              VARCHAR(255),
    price_inr         NUMERIC(12,2),
    billing_cycle     VARCHAR(32),
    plan_audience     VARCHAR(32),
    description       TEXT,
    features          JSONB,
    entitlements_json JSONB,
    is_active         BOOLEAN,
    updated_at        TIMESTAMPTZ
)
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql AS $$
BEGIN
    IF NOT app.is_super_admin() THEN
        RAISE EXCEPTION 'Forbidden: Super Admin clearance required to update platform plans' USING ERRCODE = '42501';
    END IF;

    IF p_plan_id IS NULL OR pg_catalog.btrim(p_plan_id) = '' THEN
        RAISE EXCEPTION 'Plan ID is required' USING ERRCODE = '22023';
    END IF;

    IF p_price_inr IS NOT NULL AND p_price_inr < 0 THEN
        RAISE EXCEPTION 'Plan price must be non-negative' USING ERRCODE = '22023';
    END IF;

    IF p_name IS NOT NULL AND pg_catalog.btrim(p_name) = '' THEN
        RAISE EXCEPTION 'Plan name cannot be empty' USING ERRCODE = '22023';
    END IF;

    RETURN QUERY
    UPDATE public.subscription_plans sp
    SET name              = COALESCE(NULLIF(pg_catalog.btrim(p_name), ''), sp.name),
        price_inr         = COALESCE(p_price_inr, sp.price_inr),
        description       = CASE WHEN p_description IS NOT NULL THEN p_description ELSE sp.description END,
        features          = CASE WHEN p_features IS NOT NULL THEN p_features ELSE sp.features END,
        entitlements_json = CASE WHEN p_entitlements_json IS NOT NULL THEN COALESCE(sp.entitlements_json, '{}'::jsonb) || p_entitlements_json ELSE sp.entitlements_json END,
        is_active         = COALESCE(p_is_active, sp.is_active),
        updated_at        = NOW()
    WHERE sp.id = pg_catalog.btrim(p_plan_id)
    RETURNING sp.id, sp.name, sp.price_inr, sp.billing_cycle, sp.plan_audience,
              sp.description, sp.features, sp.entitlements_json, sp.is_active, sp.updated_at;
END;
$$;

ALTER FUNCTION app.admin_update_subscription_plan(VARCHAR, VARCHAR, NUMERIC, TEXT, JSONB, JSONB, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION app.admin_update_subscription_plan(VARCHAR, VARCHAR, NUMERIC, TEXT, JSONB, JSONB, BOOLEAN) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION app.admin_update_subscription_plan(VARCHAR, VARCHAR, NUMERIC, TEXT, JSONB, JSONB, BOOLEAN) TO shadow_app_user;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_subscription_plans_audience'
    ) THEN
        ALTER TABLE public.subscription_plans
            ADD CONSTRAINT chk_subscription_plans_audience
            CHECK (plan_audience IN ('individual', 'gym_owner'));
    END IF;
END $$;

-- Seed canonical Individual Monthly Plans (Basic ₹99, Pro ₹199, Premium ₹299)
-- and Gym Owner Platform Plans without overwriting any existing customized rows.
INSERT INTO public.subscription_plans (id, name, price_inr, billing_cycle, plan_audience, description, features, entitlements_json, is_active)
VALUES
  (
    'plan-ind-basic',
    'Basic',
    99.00,
    'monthly',
    'individual',
    'Standard workout access, basic fitness tracking, and standard dashboard.',
    '["Standard workout access", "Basic fitness tracking", "Standard dashboard"]'::jsonb,
    '{"aiAssistant": false, "advancedProgress": false, "personalizedRecommendations": false, "premiumInsights": false}'::jsonb,
    TRUE
  ),
  (
    'plan-ind-pro',
    'Pro',
    199.00,
    'monthly',
    'individual',
    'Everything in Basic plus AI fitness assistance, personalized workout recommendations, and advanced progress tracking.',
    '["Everything in Basic", "AI fitness assistance", "Personalized workout recommendations", "Advanced progress tracking"]'::jsonb,
    '{"aiAssistant": true, "advancedProgress": true, "personalizedRecommendations": true, "premiumInsights": false}'::jsonb,
    TRUE
  ),
  (
    'plan-ind-premium',
    'Premium',
    299.00,
    'monthly',
    'individual',
    'Everything in Pro plus advanced AI assistance, personalized fitness insights, and premium fitness features.',
    '["Everything in Pro", "Advanced AI assistance", "Personalized fitness insights", "Premium fitness features"]'::jsonb,
    '{"aiAssistant": true, "advancedProgress": true, "personalizedRecommendations": true, "premiumInsights": true}'::jsonb,
    TRUE
  ),
  (
    'plan-gym-owner-standard',
    'Gym Owner Standard',
    999.00,
    'monthly',
    'gym_owner',
    'Shadow Hunter gym management platform for growing single-location gyms.',
    '["Up to 150 active gym members", "SH ID member onboarding", "Gym-specific UPI QR memberships", "Branding & member dashboard"]'::jsonb,
    '{"maxMembers": 150, "maxStaff": 10, "whiteLabel": true}'::jsonb,
    TRUE
  ),
  (
    'plan-gym-owner-pro',
    'Gym Owner Pro',
    2499.00,
    'monthly',
    'gym_owner',
    'Full commercial gym management platform with unlimited staff & advanced analytics.',
    '["Up to 1000 active gym members", "SH ID member onboarding", "Gym-specific UPI QR memberships", "Trainer matrix & revenue reports", "Custom branding"]'::jsonb,
    '{"maxMembers": 1000, "maxStaff": 50, "whiteLabel": true}'::jsonb,
    TRUE
  )
ON CONFLICT (id) DO NOTHING;

-- ============================================================
-- 2. EXTEND public.payments FOR THREE-TIER PAYMENT SEPARATION
-- ============================================================
ALTER TABLE public.payments
    ADD COLUMN IF NOT EXISTS payment_type VARCHAR(32) NOT NULL DEFAULT 'individual_subscription';

ALTER TABLE public.payments
    ADD COLUMN IF NOT EXISTS member_id VARCHAR(64) NULL;

ALTER TABLE public.payments
    ADD COLUMN IF NOT EXISTS sh_id VARCHAR(10) NULL;

ALTER TABLE public.payments
    ADD COLUMN IF NOT EXISTS payment_provider VARCHAR(32) NOT NULL DEFAULT 'razorpay';

ALTER TABLE public.payments
    ADD COLUMN IF NOT EXISTS payment_destination VARCHAR(255) NOT NULL DEFAULT 'platform_razorpay';

ALTER TABLE public.payments
    ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_payments_payment_type'
    ) THEN
        ALTER TABLE public.payments
            ADD CONSTRAINT chk_payments_payment_type
            CHECK (payment_type IN ('individual_subscription', 'gym_owner_subscription', 'gym_member_membership'));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_payments_type_created
    ON public.payments (payment_type, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_payments_gym_type
    ON public.payments (gym_id, payment_type)
    WHERE gym_id IS NOT NULL;

-- ============================================================
-- 3. GYM PAYMENT DESTINATIONS (DIRECT GYM OWNER UPI SETTINGS)
-- ============================================================
CREATE TABLE IF NOT EXISTS public.gym_payment_destinations (
    gym_id               VARCHAR(64)  PRIMARY KEY REFERENCES public.gyms(id) ON DELETE CASCADE,
    upi_id               VARCHAR(128) NOT NULL,
    account_holder_name  VARCHAR(255) NOT NULL,
    qr_image_url         TEXT         NULL,
    is_verified          BOOLEAN      NOT NULL DEFAULT FALSE,
    is_active            BOOLEAN      NOT NULL DEFAULT TRUE,
    verified_at          TIMESTAMPTZ  NULL,
    verified_by          VARCHAR(64)  NULL,
    updated_by           VARCHAR(64)  NULL,
    created_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

ALTER TABLE public.gym_payment_destinations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.gym_payment_destinations FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.gym_payment_destinations TO shadow_app_user;

DROP POLICY IF EXISTS policy_gym_pay_dest_select ON public.gym_payment_destinations;
CREATE POLICY policy_gym_pay_dest_select ON public.gym_payment_destinations
    FOR SELECT USING (
        app.is_super_admin()
        OR gym_id = app.current_gym_id()
    );

DROP POLICY IF EXISTS policy_gym_pay_dest_write ON public.gym_payment_destinations;
CREATE POLICY policy_gym_pay_dest_write ON public.gym_payment_destinations
    FOR ALL USING (
        app.is_super_admin()
        OR (
            gym_id = app.current_gym_id()
            AND app.has_gym_role(gym_id, VARIADIC ARRAY['gym_owner', 'manager']::text[])
        )
    )
    WITH CHECK (
        app.is_super_admin()
        OR (
            gym_id = app.current_gym_id()
            AND app.has_gym_role(gym_id, VARIADIC ARRAY['gym_owner', 'manager']::text[])
        )
    );

-- ============================================================
-- 4. GYM MEMBER DYNAMIC UPI QR PAYMENTS (PENDING / RECONCILED)
-- Never activates membership solely from QR scan or screenshot.
-- ============================================================
CREATE TABLE IF NOT EXISTS public.gym_member_qr_payments (
    id                 VARCHAR(64)    PRIMARY KEY,
    gym_id             VARCHAR(64)    NOT NULL REFERENCES public.gyms(id) ON DELETE CASCADE,
    member_id          VARCHAR(64)    NOT NULL,
    user_id            VARCHAR(64)    NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    sh_id              VARCHAR(10)    NULL,
    plan_id            VARCHAR(64)    NOT NULL REFERENCES public.gym_plans(id) ON DELETE RESTRICT,
    plan_name          VARCHAR(255)   NOT NULL,
    duration_months    INTEGER        NOT NULL CHECK (duration_months >= 1),
    amount_inr         NUMERIC(12,2)  NOT NULL CHECK (amount_inr > 0),
    currency           VARCHAR(8)     NOT NULL DEFAULT 'INR',
    payment_reference  VARCHAR(64)    NOT NULL UNIQUE,
    upi_id             VARCHAR(128)   NOT NULL,
    upi_uri            TEXT           NOT NULL,
    status             VARCHAR(32)    NOT NULL DEFAULT 'pending_reconciliation'
                           CHECK (status IN ('pending_reconciliation', 'verified', 'rejected', 'expired')),
    utr_reference      VARCHAR(128)   NULL,
    submitted_note     TEXT           NULL,
    reconciled_by      VARCHAR(64)    NULL,
    verified_at        TIMESTAMPTZ    NULL,
    created_at         TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
    updated_at         TIMESTAMPTZ    NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gym_qr_payments_gym_status
    ON public.gym_member_qr_payments (gym_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_gym_qr_payments_user
    ON public.gym_member_qr_payments (user_id, created_at DESC);

ALTER TABLE public.gym_member_qr_payments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.gym_member_qr_payments FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.gym_member_qr_payments TO shadow_app_user;

DROP POLICY IF EXISTS policy_gym_qr_pay_select ON public.gym_member_qr_payments;
CREATE POLICY policy_gym_qr_pay_select ON public.gym_member_qr_payments
    FOR SELECT USING (
        app.is_super_admin()
        OR user_id = app.current_user_id()
        OR (
            gym_id = app.current_gym_id()
            AND app.has_gym_role(gym_id, VARIADIC ARRAY['gym_owner', 'manager']::text[])
        )
    );

DROP POLICY IF EXISTS policy_gym_qr_pay_insert ON public.gym_member_qr_payments;
CREATE POLICY policy_gym_qr_pay_insert ON public.gym_member_qr_payments
    FOR INSERT WITH CHECK (
        status = 'pending_reconciliation'
        AND (
            app.is_super_admin()
            OR (
                user_id = app.current_user_id()
                AND EXISTS (
                    SELECT 1
                    FROM public.gym_members gm
                    WHERE gm.gym_id = gym_member_qr_payments.gym_id
                      AND gm.user_id = app.current_user_id()
                      AND gm.status = 'active'
                )
            )
        )
    );

DROP POLICY IF EXISTS policy_gym_qr_pay_update ON public.gym_member_qr_payments;
CREATE POLICY policy_gym_qr_pay_update ON public.gym_member_qr_payments
    FOR UPDATE USING (
        app.is_super_admin()
        OR (
            gym_id = app.current_gym_id()
            AND app.has_gym_role(gym_id, VARIADIC ARRAY['gym_owner', 'manager']::text[])
        )
    );

-- Restricted SECURITY DEFINER RPC allowing an authenticated member to submit ONLY
-- their own UTR / note on a pending_reconciliation QR payment without widening UPDATE RLS.
CREATE OR REPLACE FUNCTION app.submit_own_gym_qr_utr(
    p_payment_id    VARCHAR(64),
    p_gym_id        VARCHAR(64),
    p_utr_reference VARCHAR(128),
    p_note          TEXT DEFAULT NULL
)
RETURNS SETOF public.gym_member_qr_payments
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
    v_uid VARCHAR(64) := app.current_user_id();
    v_cur public.gym_member_qr_payments%ROWTYPE;
BEGIN
    IF v_uid IS NULL OR pg_catalog.btrim(v_uid) = '' THEN
        RAISE EXCEPTION 'Authentication required to submit UTR reference' USING ERRCODE = '42501';
    END IF;

    IF p_utr_reference IS NULL OR pg_catalog.length(pg_catalog.btrim(p_utr_reference)) < 6 THEN
        RAISE EXCEPTION 'Valid UTR reference is required' USING ERRCODE = '22023';
    END IF;

    SELECT *
    INTO v_cur
    FROM public.gym_member_qr_payments
    WHERE id = p_payment_id
      AND gym_id = p_gym_id
      AND user_id = v_uid
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN;
    END IF;

    IF v_cur.status <> 'pending_reconciliation' THEN
        RAISE EXCEPTION 'Payment is already %', v_cur.status USING ERRCODE = 'SH049';
    END IF;

    RETURN QUERY
    UPDATE public.gym_member_qr_payments
    SET utr_reference  = pg_catalog.btrim(p_utr_reference),
        submitted_note = CASE WHEN p_note IS NULL THEN NULL ELSE pg_catalog.left(p_note, 200) END,
        updated_at     = NOW()
    WHERE id = p_payment_id
      AND gym_id = p_gym_id
      AND user_id = v_uid
      AND status = 'pending_reconciliation'
    RETURNING *;
END;
$$;

ALTER FUNCTION app.submit_own_gym_qr_utr(VARCHAR, VARCHAR, VARCHAR, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION app.submit_own_gym_qr_utr(VARCHAR, VARCHAR, VARCHAR, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION app.submit_own_gym_qr_utr(VARCHAR, VARCHAR, VARCHAR, TEXT) TO shadow_app_user;

-- ============================================================
-- 5. ENFORCE ONE ACTIVE GYM PER MEMBER (PREVENT SILENT MULTI-GYM)
-- ============================================================
CREATE UNIQUE INDEX IF NOT EXISTS uq_gym_members_single_active_user
    ON public.gym_members (user_id)
    WHERE status = 'active' AND user_id IS NOT NULL;

COMMIT;

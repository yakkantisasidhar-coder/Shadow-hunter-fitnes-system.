-- ============================================================
-- Migration 018: Individual Subscription Expiry, Status, Idempotent Activation & Tier Mapping
-- Strictly additive & idempotent. Preserves all existing users, payments, plans, RLS & triggers.
-- Dependencies:
--   - 014_immutable_payment_plan_id.sql (payments.plan_id, app.billing_activate_own_subscription_tier)
--   - 015_webhook_subscription_tier_activation.sql (app.billing_activate_subscription_tier_from_webhook)
--   - 017_three_tier_payment_architecture.sql (user_profiles.subscription_expires_at, plan-ind-*)
-- ============================================================

BEGIN;

-- 1. ADDITIVE COLUMNS & CONSTRAINTS
ALTER TABLE public.user_profiles
    ADD COLUMN IF NOT EXISTS subscription_expires_at TIMESTAMPTZ NULL;

ALTER TABLE public.user_profiles
    ADD COLUMN IF NOT EXISTS subscription_status VARCHAR(32) NOT NULL DEFAULT 'free';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_user_profiles_subscription_status'
    ) THEN
        ALTER TABLE public.user_profiles
            ADD CONSTRAINT chk_user_profiles_subscription_status
            CHECK (subscription_status IN ('free', 'active', 'expired', 'cancelled'));
    END IF;
END $$;

ALTER TABLE public.payments
    ADD COLUMN IF NOT EXISTS subscription_activated_at TIMESTAMPTZ NULL;

CREATE INDEX IF NOT EXISTS idx_user_profiles_sub_expires
    ON public.user_profiles (subscription_expires_at)
    WHERE subscription_expires_at IS NOT NULL;

-- 2. SAFE BILLING-CYCLE EXPIRY HELPER
CREATE OR REPLACE FUNCTION app.compute_subscription_expiry(
    p_current_expires TIMESTAMPTZ,
    p_billing_cycle   VARCHAR(32)
)
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
VOLATILE
AS $$
DECLARE
    v_now   TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_base  TIMESTAMPTZ;
    v_cycle TEXT := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_billing_cycle, '')));
BEGIN
    v_base := CASE
        WHEN p_current_expires IS NOT NULL AND p_current_expires > v_now THEN p_current_expires
        ELSE v_now
    END;

    IF v_cycle = 'monthly' THEN
        RETURN v_base + INTERVAL '1 month';
    ELSIF v_cycle = 'quarterly' THEN
        RETURN v_base + INTERVAL '3 months';
    ELSIF v_cycle = 'half_yearly' THEN
        RETURN v_base + INTERVAL '6 months';
    ELSIF v_cycle = 'annual' THEN
        RETURN v_base + INTERVAL '12 months';
    ELSE
        RAISE EXCEPTION 'Invalid billing cycle for subscription expiry: %', p_billing_cycle USING ERRCODE = '22023';
    END IF;
END;
$$;

ALTER FUNCTION app.compute_subscription_expiry(TIMESTAMPTZ, VARCHAR) OWNER TO postgres;
REVOKE ALL ON FUNCTION app.compute_subscription_expiry(TIMESTAMPTZ, VARCHAR) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION app.compute_subscription_expiry(TIMESTAMPTZ, VARCHAR) TO shadow_app_user;

-- 3. UPGRADE app.billing_activate_own_subscription_tier
-- Supports basic/pro/premium + legacy tiers, writes subscription_expires_at & subscription_status,
-- and enforces one-time idempotent extension via payments.subscription_activated_at.
CREATE OR REPLACE FUNCTION app.billing_activate_own_subscription_tier(
    p_payment_id VARCHAR(64),
    p_new_tier   VARCHAR(32)
)
RETURNS VARCHAR(32)
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
    v_user_id          VARCHAR(64);
    v_plan_id          TEXT;
    v_billing_cycle    TEXT;
    v_already_applied  TIMESTAMPTZ;
    v_resolved_tier    VARCHAR(32);
    v_cur_expires      TIMESTAMPTZ;
    v_next_expires     TIMESTAMPTZ;
    v_now              TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
    v_user_id := app.current_user_id();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required to activate subscription tier' USING ERRCODE = 'SH010';
    END IF;

    IF p_new_tier IS NULL OR p_new_tier NOT IN ('basic', 'pro', 'premium', 'monthly', 'quarterly', 'annual', 'gym_collab') THEN
        RAISE EXCEPTION 'Invalid subscription tier' USING ERRCODE = 'SH030';
    END IF;

    BEGIN
        SELECT pg_catalog.lower(pg_catalog.btrim(sp.id)),
               pg_catalog.lower(pg_catalog.btrim(sp.billing_cycle)),
               pay.subscription_activated_at
        INTO STRICT v_plan_id, v_billing_cycle, v_already_applied
        FROM public.payments pay
        INNER JOIN public.subscription_plans sp
                ON sp.id = pay.plan_id
               AND sp.is_active = TRUE
        WHERE pay.id = p_payment_id
          AND pay.user_id = v_user_id
          AND pay.status = 'success'
          AND pay.plan_id IS NOT NULL
        FOR UPDATE OF pay;
    EXCEPTION
        WHEN NO_DATA_FOUND THEN
            RAISE EXCEPTION 'Verified successful payment with valid active plan_id required for tier activation' USING ERRCODE = '42501';
        WHEN TOO_MANY_ROWS THEN
            RAISE EXCEPTION 'Ambiguous active subscription plans matched verified payment' USING ERRCODE = '42501';
    END;

    IF v_plan_id IS NULL OR v_plan_id = '' OR v_plan_id = 'plan-free' THEN
        v_resolved_tier := NULL;
    ELSIF v_plan_id = 'plan-ind-basic' THEN
        v_resolved_tier := 'basic';
    ELSIF v_plan_id = 'plan-ind-pro' THEN
        v_resolved_tier := 'pro';
    ELSIF v_plan_id = 'plan-ind-premium' THEN
        v_resolved_tier := 'premium';
    ELSIF v_plan_id LIKE '%collab%' OR v_plan_id LIKE '%gym%' THEN
        v_resolved_tier := 'gym_collab';
    ELSIF v_plan_id LIKE '%annual%' OR v_billing_cycle = 'annual' THEN
        v_resolved_tier := 'annual';
    ELSIF v_plan_id LIKE '%quarterly%' OR v_billing_cycle = 'quarterly' THEN
        v_resolved_tier := 'quarterly';
    ELSIF v_plan_id LIKE '%monthly%' OR v_billing_cycle = 'monthly' THEN
        v_resolved_tier := 'monthly';
    ELSE
        v_resolved_tier := NULL;
    END IF;

    IF v_resolved_tier IS NULL THEN
        RAISE EXCEPTION 'Unsupported or unknown subscription plan for tier activation' USING ERRCODE = '42501';
    END IF;

    IF v_resolved_tier <> p_new_tier THEN
        RAISE EXCEPTION 'Payment plan does not match requested subscription tier' USING ERRCODE = '42501';
    END IF;

    -- Idempotency: if this payment already extended the user's expiry, return immediately without double-extending.
    IF v_already_applied IS NOT NULL THEN
        RETURN v_resolved_tier;
    END IF;

    PERFORM pg_catalog.set_config('app.current_user_id', '', TRUE);
    BEGIN
        SELECT up.subscription_expires_at
        INTO v_cur_expires
        FROM public.user_profiles up
        WHERE up.user_id = v_user_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Authenticated user profile not found for subscription tier activation' USING ERRCODE = 'SH013';
        END IF;

        v_next_expires := app.compute_subscription_expiry(v_cur_expires, v_billing_cycle);

        UPDATE public.user_profiles up
        SET subscription_tier       = p_new_tier,
            subscription_status     = 'active',
            subscription_expires_at = v_next_expires,
            updated_at              = v_now
        WHERE up.user_id = v_user_id;

        UPDATE public.payments
        SET subscription_activated_at = v_now,
            verified_at               = COALESCE(verified_at, v_now),
            updated_at                = v_now
        WHERE id = p_payment_id
          AND user_id = v_user_id
          AND subscription_activated_at IS NULL;
    EXCEPTION WHEN OTHERS THEN
        PERFORM pg_catalog.set_config('app.current_user_id', v_user_id, TRUE);
        RAISE;
    END;
    PERFORM pg_catalog.set_config('app.current_user_id', v_user_id, TRUE);

    RETURN p_new_tier;
END;
$$;

ALTER FUNCTION app.billing_activate_own_subscription_tier(VARCHAR, VARCHAR) OWNER TO postgres;
REVOKE ALL ON FUNCTION app.billing_activate_own_subscription_tier(VARCHAR, VARCHAR) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION app.billing_activate_own_subscription_tier(VARCHAR, VARCHAR) TO shadow_app_user;

-- 4. UPGRADE app.billing_activate_subscription_tier_from_webhook
CREATE OR REPLACE FUNCTION app.billing_activate_subscription_tier_from_webhook(
    p_payment_id       VARCHAR(64),
    p_expected_user_id VARCHAR(64),
    p_expected_gym_id  VARCHAR(64)
)
RETURNS VARCHAR(32)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
AS $$
DECLARE
    v_user_id          VARCHAR(64);
    v_plan_id          TEXT;
    v_billing_cycle    TEXT;
    v_already_applied  TIMESTAMPTZ;
    v_tier             VARCHAR(32);
    v_cur_expires      TIMESTAMPTZ;
    v_next_expires     TIMESTAMPTZ;
    v_previous_user_id TEXT;
    v_now              TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
    IF p_payment_id IS NULL OR pg_catalog.btrim(p_payment_id) = ''
       OR p_expected_user_id IS NULL OR pg_catalog.btrim(p_expected_user_id) = '' THEN
        RAISE EXCEPTION 'Payment and owner identifiers are required'
            USING ERRCODE = '42501';
    END IF;

    SELECT pay.user_id,
           pg_catalog.lower(pg_catalog.btrim(sp.id::text)),
           pg_catalog.lower(pg_catalog.btrim(sp.billing_cycle::text)),
           pay.subscription_activated_at
    INTO v_user_id, v_plan_id, v_billing_cycle, v_already_applied
    FROM public.payments pay
    JOIN public.subscription_plans sp
      ON sp.id = pay.plan_id
     AND sp.is_active = TRUE
    WHERE pay.id = p_payment_id
      AND pay.user_id = p_expected_user_id
      AND pay.gym_id IS NOT DISTINCT FROM p_expected_gym_id
      AND pay.status = 'success'
      AND pay.plan_id IS NOT NULL
    FOR UPDATE OF pay;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Verified payment, owner, gym context, or active plan could not be validated'
            USING ERRCODE = '42501';
    END IF;

    IF v_plan_id IS NULL OR v_plan_id = '' OR v_plan_id = 'plan-free' THEN
        RAISE EXCEPTION 'Free or invalid plan cannot activate a paid subscription';
    ELSIF v_plan_id = 'plan-ind-basic' THEN
        v_tier := 'basic';
    ELSIF v_plan_id = 'plan-ind-pro' THEN
        v_tier := 'pro';
    ELSIF v_plan_id = 'plan-ind-premium' THEN
        v_tier := 'premium';
    ELSIF v_plan_id LIKE '%collab%' OR v_plan_id LIKE '%gym%' THEN
        v_tier := 'gym_collab';
    ELSIF v_plan_id LIKE '%annual%' OR v_billing_cycle = 'annual' THEN
        v_tier := 'annual';
    ELSIF v_plan_id LIKE '%quarterly%' OR v_billing_cycle = 'quarterly' THEN
        v_tier := 'quarterly';
    ELSIF v_plan_id LIKE '%monthly%' OR v_billing_cycle = 'monthly' THEN
        v_tier := 'monthly';
    ELSE
        RAISE EXCEPTION 'Unsupported subscription plan: %', v_plan_id;
    END IF;

    -- Idempotency: duplicate webhooks must NOT extend subscription_expires_at multiple times.
    IF v_already_applied IS NOT NULL THEN
        RETURN v_tier;
    END IF;

    v_previous_user_id := NULLIF(pg_catalog.current_setting('app.current_user_id', true), '');
    PERFORM pg_catalog.set_config('app.current_user_id', '', TRUE);

    BEGIN
        SELECT up.subscription_expires_at
        INTO v_cur_expires
        FROM public.user_profiles up
        WHERE up.user_id = v_user_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'User profile not found for verified payment owner';
        END IF;

        v_next_expires := app.compute_subscription_expiry(v_cur_expires, v_billing_cycle);

        UPDATE public.user_profiles
        SET subscription_tier       = v_tier,
            subscription_status     = 'active',
            subscription_expires_at = v_next_expires,
            updated_at              = v_now
        WHERE user_id = v_user_id;

        UPDATE public.payments
        SET subscription_activated_at = v_now,
            verified_at               = COALESCE(verified_at, v_now),
            updated_at                = v_now
        WHERE id = p_payment_id
          AND user_id = v_user_id
          AND subscription_activated_at IS NULL;
    EXCEPTION WHEN OTHERS THEN
        PERFORM pg_catalog.set_config('app.current_user_id', COALESCE(v_previous_user_id, ''), TRUE);
        RAISE;
    END;

    PERFORM pg_catalog.set_config('app.current_user_id', COALESCE(v_previous_user_id, ''), TRUE);

    RETURN v_tier;
END;
$$;

ALTER FUNCTION app.billing_activate_subscription_tier_from_webhook(VARCHAR, VARCHAR, VARCHAR) OWNER TO postgres;
REVOKE ALL ON FUNCTION app.billing_activate_subscription_tier_from_webhook(VARCHAR, VARCHAR, VARCHAR) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION app.billing_activate_subscription_tier_from_webhook(VARCHAR, VARCHAR, VARCHAR) TO shadow_app_user;

COMMIT;

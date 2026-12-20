-- ============================================================
-- Migration 014: Immutable Payment Plan ID & Catalog Uniqueness
-- Dependencies:
--   - 003_fitness_billing_whatsapp.sql (public.subscription_plans, public.payments)
--   - 007_webhook_security_hardening.sql (app.settle_saas_payment_from_webhook)
--   - 010_phase6_security_hardening.sql (user_profiles privileged-column guard)
--   - 013_auth_lifecycle_functions.sql (app.billing_activate_own_subscription_tier)
-- ============================================================

BEGIN;

-- ============================================================
-- 1. SUBSCRIPTION PLAN CATALOG UNIQUENESS (ACTIVE LOWERCASE NAME)
-- Deployment prerequisite:
--   Ensure no duplicate active rows share the same trimmed lowercase name
--   in public.subscription_plans before applying this migration.
-- ============================================================
DO $$
DECLARE
    v_dup_count INTEGER;
BEGIN
    SELECT pg_catalog.count(*)::INTEGER
    INTO v_dup_count
    FROM (
        SELECT pg_catalog.lower(pg_catalog.btrim(name)) AS norm_name
        FROM public.subscription_plans
        WHERE is_active = TRUE
        GROUP BY pg_catalog.lower(pg_catalog.btrim(name))
        HAVING pg_catalog.count(*) > 1
    ) dups;

    IF v_dup_count > 0 THEN
        RAISE EXCEPTION 'Cannot create uq_subscription_plans_active_lower_name: % duplicate active subscription plan name(s) exist', v_dup_count
            USING ERRCODE = '23505';
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_subscription_plans_active_lower_name
    ON public.subscription_plans (pg_catalog.lower(pg_catalog.btrim(name)))
    WHERE is_active = TRUE;

-- ============================================================
-- 2. ADD NULLABLE PLAN_ID FOREIGN KEY ON PUBLIC.PAYMENTS
-- Nullable for historical payment compatibility; new SaaS orders
-- must persist plan_id at creation time.
-- ============================================================
ALTER TABLE public.payments
    ADD COLUMN IF NOT EXISTS plan_id VARCHAR(64) NULL
    REFERENCES public.subscription_plans(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_payments_plan_id
    ON public.payments (plan_id)
    WHERE plan_id IS NOT NULL;

-- ============================================================
-- 3. HISTORICAL PAYMENT BACKFILL (BEFORE IMMUTABILITY TRIGGER)
-- Backfills payments.plan_id ONLY when subscription_plans has an
-- unambiguous (count = 1) trimmed lowercase name match.
-- Ambiguous or unknown historical rows remain plan_id IS NULL
-- (quarantined from new tier activation) and are explicitly reported.
-- ============================================================
DO $$
DECLARE
    v_total_null_before      INTEGER := 0;
    v_backfilled_count       INTEGER := 0;
    v_unresolved_total       INTEGER := 0;
    v_unresolved_success     INTEGER := 0;
    v_invalid_backfill_count INTEGER := 0;
BEGIN
    SELECT pg_catalog.count(*)::INTEGER
    INTO v_total_null_before
    FROM public.payments
    WHERE plan_id IS NULL;

    WITH unambiguous_plans AS (
        SELECT pg_catalog.lower(pg_catalog.btrim(name)) AS norm_name,
               pg_catalog.min(id) AS resolved_plan_id
        FROM public.subscription_plans
        GROUP BY pg_catalog.lower(pg_catalog.btrim(name))
        HAVING pg_catalog.count(*) = 1
    )
    UPDATE public.payments pay
    SET plan_id = up.resolved_plan_id
    FROM unambiguous_plans up
    WHERE pay.plan_id IS NULL
      AND pg_catalog.lower(pg_catalog.btrim(pay.plan_name)) = up.norm_name;

    GET DIAGNOSTICS v_backfilled_count = ROW_COUNT;

    SELECT pg_catalog.count(*)::INTEGER,
           pg_catalog.count(*) FILTER (WHERE status = 'success')::INTEGER
    INTO v_unresolved_total, v_unresolved_success
    FROM public.payments
    WHERE plan_id IS NULL;

    SELECT pg_catalog.count(*)::INTEGER
    INTO v_invalid_backfill_count
    FROM public.payments pay
    LEFT JOIN public.subscription_plans sp ON sp.id = pay.plan_id
    WHERE pay.plan_id IS NOT NULL
      AND sp.id IS NULL;

    IF v_invalid_backfill_count > 0 THEN
        RAISE EXCEPTION 'Backfill validation failed: % payment(s) reference missing subscription_plans', v_invalid_backfill_count
            USING ERRCODE = '23503';
    END IF;

    RAISE NOTICE 'Migration 014 backfill summary: null_before=%, backfilled=%, unresolved_total=%, unresolved_success=%',
        v_total_null_before, v_backfilled_count, v_unresolved_total, v_unresolved_success;
END $$;

-- ============================================================
-- 4. IMMUTABILITY TRIGGER ON PUBLIC.PAYMENTS (AFTER BACKFILL)
-- ============================================================
CREATE OR REPLACE FUNCTION app.guard_payments_immutable_plan()
RETURNS TRIGGER
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.plan_id IS DISTINCT FROM OLD.plan_id THEN
        RAISE EXCEPTION 'public.payments.plan_id is immutable after payment creation' USING ERRCODE = '42501';
    END IF;

    IF NEW.plan_name IS DISTINCT FROM OLD.plan_name THEN
        RAISE EXCEPTION 'public.payments.plan_name is immutable after payment creation' USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
END;
$$;

ALTER FUNCTION app.guard_payments_immutable_plan() OWNER TO postgres;
REVOKE ALL ON FUNCTION app.guard_payments_immutable_plan() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_payments_immutable_plan ON public.payments;
CREATE TRIGGER trg_payments_immutable_plan
    BEFORE UPDATE ON public.payments
    FOR EACH ROW
    EXECUTE FUNCTION app.guard_payments_immutable_plan();

-- ============================================================
-- 5. AUTHORITATIVE PLAN_ID-BASED SUBSCRIPTION TIER ACTIVATION
-- Resolves subscription_plans strictly through pay.plan_id (never plan_name),
-- rejects NULL p_new_tier or NULL pay.plan_id, and verifies user_profiles FOUND.
-- ============================================================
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
    v_resolved_tier    VARCHAR(32);
BEGIN
    v_user_id := app.current_user_id();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required to activate subscription tier' USING ERRCODE = 'SH010';
    END IF;

    IF p_new_tier IS NULL OR p_new_tier NOT IN ('monthly', 'quarterly', 'annual', 'gym_collab') THEN
        RAISE EXCEPTION 'Invalid subscription tier' USING ERRCODE = 'SH030';
    END IF;

    BEGIN
        SELECT pg_catalog.lower(pg_catalog.btrim(sp.id)),
               pg_catalog.lower(pg_catalog.btrim(sp.billing_cycle))
        INTO STRICT v_plan_id, v_billing_cycle
        FROM public.payments pay
        INNER JOIN public.subscription_plans sp
                ON sp.id = pay.plan_id
               AND sp.is_active = TRUE
        WHERE pay.id = p_payment_id
          AND pay.user_id = v_user_id
          AND pay.status = 'success'
          AND pay.plan_id IS NOT NULL
        FOR SHARE OF pay, sp;
    EXCEPTION
        WHEN NO_DATA_FOUND THEN
            RAISE EXCEPTION 'Verified successful payment with valid active plan_id required for tier activation' USING ERRCODE = '42501';
        WHEN TOO_MANY_ROWS THEN
            RAISE EXCEPTION 'Ambiguous active subscription plans matched verified payment' USING ERRCODE = '42501';
    END;

    IF v_plan_id IS NULL OR v_plan_id = '' OR v_plan_id = 'plan-free' THEN
        v_resolved_tier := NULL;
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

    PERFORM pg_catalog.set_config('app.current_user_id', '', TRUE);
    BEGIN
        UPDATE public.user_profiles up
        SET subscription_tier = p_new_tier,
            updated_at        = pg_catalog.clock_timestamp()
        WHERE up.user_id = v_user_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Authenticated user profile not found for subscription tier activation' USING ERRCODE = 'SH013';
        END IF;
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

COMMIT;

BEGIN;

CREATE OR REPLACE FUNCTION app.billing_activate_subscription_tier_from_webhook(
    p_payment_id VARCHAR(64),
    p_expected_user_id VARCHAR(64),
    p_expected_gym_id VARCHAR(64)
)
RETURNS VARCHAR(32)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
AS $$
DECLARE
    v_user_id VARCHAR(64);
    v_plan_id TEXT;
    v_billing_cycle TEXT;
    v_tier VARCHAR(32);
    v_previous_user_id TEXT;
BEGIN
    IF p_payment_id IS NULL OR btrim(p_payment_id) = ''
       OR p_expected_user_id IS NULL OR btrim(p_expected_user_id) = '' THEN
        RAISE EXCEPTION 'Payment and owner identifiers are required'
            USING ERRCODE = '42501';
    END IF;

    SELECT pay.user_id,
           lower(btrim(sp.id::text)),
           lower(btrim(sp.billing_cycle::text))
    INTO v_user_id, v_plan_id, v_billing_cycle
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

    v_previous_user_id :=
        NULLIF(current_setting('app.current_user_id', true), '');

    PERFORM set_config('app.current_user_id', '', TRUE);

    BEGIN
        UPDATE public.user_profiles
        SET subscription_tier = v_tier,
            updated_at = clock_timestamp()
        WHERE user_id = v_user_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION
                'User profile not found for verified payment owner';
        END IF;
    EXCEPTION WHEN OTHERS THEN
        PERFORM set_config(
            'app.current_user_id',
            COALESCE(v_previous_user_id, ''),
            TRUE
        );
        RAISE;
    END;

    PERFORM set_config(
        'app.current_user_id',
        COALESCE(v_previous_user_id, ''),
        TRUE
    );

    RETURN v_tier;
END;
$$;

ALTER FUNCTION app.billing_activate_subscription_tier_from_webhook(
    VARCHAR(64), VARCHAR(64), VARCHAR(64)
) OWNER TO postgres;

REVOKE ALL ON FUNCTION app.billing_activate_subscription_tier_from_webhook(
    VARCHAR(64), VARCHAR(64), VARCHAR(64)
) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION app.billing_activate_subscription_tier_from_webhook(
    VARCHAR(64), VARCHAR(64), VARCHAR(64)
) TO shadow_app_user;

COMMIT;
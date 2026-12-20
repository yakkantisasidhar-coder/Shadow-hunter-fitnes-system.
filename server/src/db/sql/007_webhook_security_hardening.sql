-- server/src/db/sql/007_webhook_security_hardening.sql
-- Forward-only security hardening for webhook SECURITY DEFINER functions.
-- Preserves 003_fitness_billing_whatsapp.sql untouched. Requires 001..006.

BEGIN;

-- 1. Hardened app.claim_webhook_event(...)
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
    v_id         VARCHAR(128);
    v_provider   VARCHAR(64);
    v_event_type VARCHAR(128);
    v_status     VARCHAR(32);
    v_row        public.webhook_events;
BEGIN
    v_id := trim(COALESCE(p_id, ''));
    IF length(v_id) = 0 THEN
        RAISE EXCEPTION 'Webhook event id is required' USING ERRCODE = '22023';
    END IF;

    v_provider := lower(trim(COALESCE(p_provider, '')));
    IF v_provider NOT IN ('razorpay') THEN
        RAISE EXCEPTION 'Unsupported webhook provider: %', COALESCE(p_provider, '<null>') USING ERRCODE = '22023';
    END IF;

    v_event_type := trim(COALESCE(p_event_type, ''));
    IF length(v_event_type) = 0 THEN
        RAISE EXCEPTION 'Webhook event_type is required' USING ERRCODE = '22023';
    END IF;

    v_status := lower(trim(COALESCE(p_status, '')));
    IF v_status NOT IN ('created', 'processing') THEN
        RAISE EXCEPTION 'Invalid initial webhook claim status: %', COALESCE(p_status, '<null>') USING ERRCODE = '22023';
    END IF;

    IF p_payload IS NULL OR pg_catalog.jsonb_typeof(p_payload) <> 'object' THEN
        RAISE EXCEPTION 'Webhook payload must be a JSON object' USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.webhook_events (
        id, provider, event_type, status, payload, processing_attempts, last_attempted_at
    ) VALUES (
        v_id, v_provider, v_event_type, v_status, p_payload, 1, NOW()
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

-- 2. Hardened app.update_webhook_event_status(...)
CREATE OR REPLACE FUNCTION app.update_webhook_event_status(
    p_id VARCHAR(128),
    p_status VARCHAR(32)
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
AS $$
DECLARE
    v_id             VARCHAR(128);
    v_target_status  VARCHAR(32);
    v_current_status VARCHAR(32);
BEGIN
    v_id := trim(COALESCE(p_id, ''));
    IF length(v_id) = 0 THEN
        RAISE EXCEPTION 'Webhook event id is required' USING ERRCODE = '22023';
    END IF;

    v_target_status := lower(trim(COALESCE(p_status, '')));
    IF v_target_status NOT IN ('processing', 'processed', 'ignored', 'failed') THEN
        RAISE EXCEPTION 'Invalid target webhook status: %', COALESCE(p_status, '<null>') USING ERRCODE = '22023';
    END IF;

    SELECT status INTO v_current_status
    FROM public.webhook_events
    WHERE id = v_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Webhook event % not found', v_id USING ERRCODE = 'P0002';
    END IF;

    -- Enforce valid state machine transitions; preserve retry from failed -> processing/ignored
    IF NOT (
        (v_current_status = 'created'    AND v_target_status IN ('processing', 'ignored', 'failed')) OR
        (v_current_status = 'processing' AND v_target_status IN ('processed', 'ignored', 'failed')) OR
        (v_current_status = 'failed'     AND v_target_status IN ('processing', 'ignored'))
    ) THEN
        RAISE EXCEPTION 'Invalid webhook status transition from % to %', v_current_status, v_target_status
            USING ERRCODE = '22023';
    END IF;

    UPDATE public.webhook_events
    SET status = v_target_status,
        processed_at = CASE WHEN v_target_status IN ('processed', 'ignored') THEN NOW() ELSE processed_at END,
        last_attempted_at = CASE WHEN v_target_status = 'processing' THEN NOW() ELSE last_attempted_at END,
        processing_attempts = CASE WHEN v_target_status = 'processing' THEN processing_attempts + 1 ELSE processing_attempts END
    WHERE id = v_id;
END;
$$;

-- 3. Hardened app.settle_saas_payment_from_webhook(...)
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
    v_order_id   VARCHAR(128);
    v_payment_id VARCHAR(128);
    v_currency   VARCHAR(8);
    v_gym_id     VARCHAR(64);
    v_payment    public.payments%ROWTYPE;
BEGIN
    v_order_id := trim(COALESCE(p_razorpay_order_id, ''));
    IF length(v_order_id) = 0 THEN
        RETURN QUERY SELECT FALSE, FALSE, FALSE, NULL::VARCHAR(64), NULL::VARCHAR(64), NULL::VARCHAR(64), 'Missing razorpay_order_id'::TEXT;
        RETURN;
    END IF;

    v_payment_id := trim(COALESCE(p_razorpay_payment_id, ''));
    IF length(v_payment_id) = 0 THEN
        RETURN QUERY SELECT FALSE, FALSE, FALSE, NULL::VARCHAR(64), NULL::VARCHAR(64), NULL::VARCHAR(64), 'Missing razorpay_payment_id'::TEXT;
        RETURN;
    END IF;

    v_currency := upper(trim(COALESCE(p_expected_currency, '')));
    IF p_expected_amount IS NULL OR p_expected_amount <= 0 OR v_currency <> 'INR' THEN
        RETURN QUERY SELECT FALSE, FALSE, FALSE, NULL::VARCHAR(64), NULL::VARCHAR(64), NULL::VARCHAR(64), 'Invalid expected amount or currency'::TEXT;
        RETURN;
    END IF;

    SELECT * INTO v_payment
    FROM public.payments
    WHERE razorpay_order_id = v_order_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN QUERY SELECT FALSE, FALSE, FALSE, NULL::VARCHAR(64), NULL::VARCHAR(64), NULL::VARCHAR(64), 'Unknown razorpay_order_id'::TEXT;
        RETURN;
    END IF;

    IF p_claimed_user_id IS NOT NULL AND length(trim(p_claimed_user_id)) > 0 AND v_payment.user_id <> trim(p_claimed_user_id) THEN
        RETURN QUERY SELECT TRUE, FALSE, FALSE, v_payment.user_id, v_payment.gym_id, v_payment.id, 'Claimed user_id does not match stored payment owner'::TEXT;
        RETURN;
    END IF;

    -- Strict gym_id match: if caller supplies p_expected_gym_id, stored gym_id must match (reject even if stored gym_id IS NULL)
    IF p_expected_gym_id IS NOT NULL AND length(trim(p_expected_gym_id)) > 0 THEN
        v_gym_id := trim(p_expected_gym_id);
        IF v_payment.gym_id IS NULL OR v_payment.gym_id <> v_gym_id THEN
            RETURN QUERY SELECT TRUE, FALSE, FALSE, v_payment.user_id, v_payment.gym_id, v_payment.id, 'Gym ID mismatch against stored order'::TEXT;
            RETURN;
        END IF;
    END IF;

    IF v_payment.razorpay_payment_id IS NOT NULL AND v_payment.razorpay_payment_id <> v_payment_id THEN
        RETURN QUERY SELECT TRUE, FALSE, FALSE, v_payment.user_id, v_payment.gym_id, v_payment.id, 'razorpay_payment_id mismatch against stored order'::TEXT;
        RETURN;
    END IF;

    IF v_payment.amount_inr <> p_expected_amount OR upper(v_payment.currency) <> v_currency THEN
        RETURN QUERY SELECT TRUE, FALSE, FALSE, v_payment.user_id, v_payment.gym_id, v_payment.id, 'Amount or currency mismatch against stored order'::TEXT;
        RETURN;
    END IF;

    IF v_payment.status = 'success' THEN
        RETURN QUERY SELECT TRUE, FALSE, TRUE, v_payment.user_id, v_payment.gym_id, v_payment.id, NULL::TEXT;
        RETURN;
    END IF;

    -- Never transition failed or refunded payments to success
    IF v_payment.status NOT IN ('created', 'captured') THEN
        RETURN QUERY SELECT TRUE, FALSE, FALSE, v_payment.user_id, v_payment.gym_id, v_payment.id, ('Cannot settle payment in status ' || v_payment.status)::TEXT;
        RETURN;
    END IF;

    UPDATE public.payments
    SET status = 'success',
        razorpay_payment_id = COALESCE(v_payment.razorpay_payment_id, v_payment_id),
        updated_at = NOW()
    WHERE id = v_payment.id;

    RETURN QUERY SELECT TRUE, TRUE, FALSE, v_payment.user_id, v_payment.gym_id, v_payment.id, NULL::TEXT;
END;
$$;

REVOKE ALL ON FUNCTION app.claim_webhook_event(VARCHAR, VARCHAR, VARCHAR, VARCHAR, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.claim_webhook_event(VARCHAR, VARCHAR, VARCHAR, VARCHAR, JSONB) TO shadow_app_user;

REVOKE ALL ON FUNCTION app.update_webhook_event_status(VARCHAR, VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.update_webhook_event_status(VARCHAR, VARCHAR) TO shadow_app_user;

REVOKE ALL ON FUNCTION app.settle_saas_payment_from_webhook(VARCHAR, VARCHAR, NUMERIC, VARCHAR, VARCHAR, VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.settle_saas_payment_from_webhook(VARCHAR, VARCHAR, NUMERIC, VARCHAR, VARCHAR, VARCHAR) TO shadow_app_user;

COMMIT;

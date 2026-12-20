-- server/src/db/sql/008_gym_payments_razorpay_identity.sql
-- Forward-only migration: add nullable razorpay_payment_id to public.gym_payments
-- with partial uniqueness and update app.insert_system_outbox_event(...) to verify
-- exact Razorpay payment identity for billing.payment_captured events.
-- Requires 001..007. Preserves offline/historical gym_payments (razorpay_payment_id IS NULL).

BEGIN;

ALTER TABLE public.gym_payments
    ADD COLUMN IF NOT EXISTS razorpay_payment_id VARCHAR(128) NULL;

-- Prevent duplicate Razorpay payment IDs across different gym_payments records
-- while allowing unlimited NULLs for offline/cash/historical payments.
CREATE UNIQUE INDEX IF NOT EXISTS uq_gym_payments_razorpay_payment_id
    ON public.gym_payments (razorpay_payment_id)
    WHERE razorpay_payment_id IS NOT NULL;

CREATE OR REPLACE FUNCTION app.insert_system_outbox_event(
    p_id              VARCHAR(64),
    p_idempotency_key VARCHAR(256),
    p_event_type      VARCHAR(128),
    p_aggregate_type  VARCHAR(64),
    p_aggregate_id    VARCHAR(64),
    p_payload         JSONB,
    p_gym_id          VARCHAR(64),
    p_user_id         VARCHAR(64),
    p_max_attempts    SMALLINT DEFAULT 5
)
RETURNS SETOF public.outbox_events
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
    v_id               VARCHAR(64);
    v_idempotency_key  VARCHAR(256);
    v_event_type       VARCHAR(128);
    v_max_attempts     SMALLINT;
    v_webhook_event_id VARCHAR(128);
    v_webhook          public.webhook_events%ROWTYPE;
    v_wh_order_id      VARCHAR(128);
    v_wh_payment_id    VARCHAR(128);
    v_wh_amount_raw    TEXT;
    v_wh_amount_inr    NUMERIC(12,2);
    v_wh_currency      VARCHAR(16);
    v_wh_invoice_id    VARCHAR(64);
    v_wh_gym_id        VARCHAR(64);
    v_norm_gym_id      VARCHAR(64);
    v_norm_user_id     VARCHAR(64);
    v_saas_payment     public.payments%ROWTYPE;
    v_gym_payment      public.gym_payments%ROWTYPE;
    v_gym_invoice      public.gym_invoices%ROWTYPE;
    v_final_payload    JSONB;
BEGIN
    v_id := pg_catalog.btrim(COALESCE(p_id, ''));
    IF length(v_id) = 0 THEN
        RAISE EXCEPTION 'Outbox event id is required' USING ERRCODE = 'SH055';
    END IF;

    v_idempotency_key := pg_catalog.btrim(COALESCE(p_idempotency_key, ''));
    IF length(v_idempotency_key) = 0 THEN
        RAISE EXCEPTION 'Outbox idempotency_key is required' USING ERRCODE = 'SH056';
    END IF;

    v_event_type := pg_catalog.btrim(COALESCE(p_event_type, ''));
    IF v_event_type NOT IN ('billing.payment_captured', 'billing.subscription_activated') THEN
        RAISE EXCEPTION 'Unsupported system outbox event_type: %', COALESCE(p_event_type, '<null>') USING ERRCODE = 'SH057';
    END IF;

    IF p_payload IS NULL OR pg_catalog.jsonb_typeof(p_payload) <> 'object' THEN
        RAISE EXCEPTION 'Outbox payload must be a JSON object' USING ERRCODE = 'SH058';
    END IF;

    v_webhook_event_id := pg_catalog.btrim(COALESCE(p_payload ->> 'eventId', ''));
    IF length(v_webhook_event_id) = 0 THEN
        RAISE EXCEPTION 'System outbox payload.eventId is required' USING ERRCODE = 'SH059';
    END IF;

    SELECT * INTO v_webhook
    FROM public.webhook_events w
    WHERE w.id = v_webhook_event_id
      AND w.status = 'processing';

    IF NOT FOUND THEN
        RAISE EXCEPTION 'No active processing webhook claim found for event %', v_webhook_event_id USING ERRCODE = 'SH060';
    END IF;

    IF lower(pg_catalog.btrim(COALESCE(v_webhook.provider, ''))) <> 'razorpay' THEN
        RAISE EXCEPTION 'Unsupported webhook provider % for system outbox event', v_webhook.provider USING ERRCODE = 'SH072';
    END IF;

    IF lower(pg_catalog.btrim(COALESCE(v_webhook.event_type, ''))) NOT IN ('payment.captured', 'order.paid') THEN
        RAISE EXCEPTION 'Ineligible webhook event_type % for billing outbox event', v_webhook.event_type USING ERRCODE = 'SH073';
    END IF;

    v_norm_gym_id := NULLIF(pg_catalog.btrim(COALESCE(p_gym_id, '')), '');
    v_norm_user_id := NULLIF(pg_catalog.btrim(COALESCE(p_user_id, '')), '');

    IF v_event_type = 'billing.subscription_activated' THEN
        IF p_aggregate_id IS NULL OR length(pg_catalog.btrim(p_aggregate_id)) = 0 THEN
            RAISE EXCEPTION 'razorpay_order_id aggregate_id is required for billing.subscription_activated' USING ERRCODE = 'SH061';
        END IF;

        IF v_norm_user_id IS NULL THEN
            RAISE EXCEPTION 'user_id is required for billing.subscription_activated' USING ERRCODE = 'SH062';
        END IF;

        SELECT * INTO v_saas_payment
        FROM public.payments p
        WHERE p.razorpay_order_id = pg_catalog.btrim(p_aggregate_id);

        IF NOT FOUND THEN
            RAISE EXCEPTION 'No payment record found for razorpay_order_id %', p_aggregate_id USING ERRCODE = 'SH063';
        END IF;

        v_wh_order_id := NULLIF(pg_catalog.btrim(COALESCE(
            v_webhook.payload #>> '{payload,payment,entity,order_id}',
            v_webhook.payload ->> 'razorpayOrderId',
            v_webhook.payload ->> 'order_id',
            ''
        )), '');
        IF v_wh_order_id IS NULL OR v_wh_order_id <> v_saas_payment.razorpay_order_id THEN
            RAISE EXCEPTION 'Webhook payload order_id does not match payment order %', v_saas_payment.razorpay_order_id USING ERRCODE = 'SH074';
        END IF;

        v_wh_payment_id := NULLIF(pg_catalog.btrim(COALESCE(
            v_webhook.payload #>> '{payload,payment,entity,id}',
            v_webhook.payload ->> 'razorpayPaymentId',
            ''
        )), '');
        IF (v_saas_payment.razorpay_payment_id IS NOT NULL AND (v_wh_payment_id IS NULL OR v_wh_payment_id <> v_saas_payment.razorpay_payment_id))
           OR (v_wh_payment_id IS NULL) THEN
            RAISE EXCEPTION 'Webhook payload payment_id is missing or does not match stored payment' USING ERRCODE = 'SH075';
        END IF;

        v_wh_amount_raw := NULLIF(pg_catalog.btrim(COALESCE(
            v_webhook.payload #>> '{payload,payment,entity,amount}',
            ''
        )), '');
        IF v_wh_amount_raw IS NULL OR v_wh_amount_raw !~ '^[0-9]+$' THEN
            RAISE EXCEPTION 'Malformed or missing Razorpay webhook amount (paise)' USING ERRCODE = 'SH084';
        END IF;
        v_wh_amount_inr := pg_catalog.round((v_wh_amount_raw::NUMERIC) / 100.0, 2);
        IF v_wh_amount_inr <> v_saas_payment.amount_inr THEN
            RAISE EXCEPTION 'Webhook payload amount does not match payment amount_inr' USING ERRCODE = 'SH085';
        END IF;

        v_wh_currency := NULLIF(upper(pg_catalog.btrim(COALESCE(
            v_webhook.payload #>> '{payload,payment,entity,currency}',
            v_webhook.payload ->> 'currency',
            ''
        ))), '');
        IF v_wh_currency IS NULL OR v_wh_currency <> upper(v_saas_payment.currency) THEN
            RAISE EXCEPTION 'Webhook payload currency does not match payment currency' USING ERRCODE = 'SH086';
        END IF;

        IF v_saas_payment.user_id <> v_norm_user_id THEN
            RAISE EXCEPTION 'Payment owner mismatch for billing.subscription_activated' USING ERRCODE = 'SH064';
        END IF;

        IF v_saas_payment.gym_id IS DISTINCT FROM v_norm_gym_id THEN
            RAISE EXCEPTION 'Payment gym_id mismatch for billing.subscription_activated' USING ERRCODE = 'SH065';
        END IF;

        IF v_saas_payment.status NOT IN ('captured', 'success') THEN
            RAISE EXCEPTION 'Payment status % is not eligible for subscription activation', v_saas_payment.status USING ERRCODE = 'SH066';
        END IF;

        IF (p_payload ? 'razorpayOrderId' AND (p_payload ->> 'razorpayOrderId') IS DISTINCT FROM v_saas_payment.razorpay_order_id)
           OR (p_payload ? 'paymentId' AND (p_payload ->> 'paymentId') IS DISTINCT FROM v_saas_payment.id)
           OR (p_payload ? 'amount' AND (p_payload ->> 'amount')::NUMERIC <> v_saas_payment.amount_inr)
           OR (p_payload ? 'currency' AND upper(p_payload ->> 'currency') <> upper(v_saas_payment.currency)) THEN
            RAISE EXCEPTION 'Outbox payload contradicts verified payment record' USING ERRCODE = 'SH076';
        END IF;

        v_final_payload := pg_catalog.jsonb_build_object(
            'eventId', v_webhook.id,
            'razorpayOrderId', v_saas_payment.razorpay_order_id,
            'paymentId', v_saas_payment.id,
            'amount', v_saas_payment.amount_inr,
            'currency', v_saas_payment.currency
        );
    ELSIF v_event_type = 'billing.payment_captured' THEN
        IF p_aggregate_id IS NULL OR length(pg_catalog.btrim(p_aggregate_id)) = 0 THEN
            RAISE EXCEPTION 'gym_payment aggregate_id is required for billing.payment_captured' USING ERRCODE = 'SH067';
        END IF;

        IF v_norm_gym_id IS NULL THEN
            RAISE EXCEPTION 'gym_id is required for billing.payment_captured' USING ERRCODE = 'SH068';
        END IF;

        SELECT * INTO v_gym_payment
        FROM public.gym_payments gp
        WHERE gp.id = pg_catalog.btrim(p_aggregate_id);

        IF NOT FOUND THEN
            RAISE EXCEPTION 'No gym_payment record found for id %', p_aggregate_id USING ERRCODE = 'SH069';
        END IF;

        IF v_gym_payment.payment_method <> 'online' THEN
            RAISE EXCEPTION 'gym_payment method % is not eligible for online webhook capture', v_gym_payment.payment_method USING ERRCODE = 'SH077';
        END IF;

        IF v_gym_payment.razorpay_payment_id IS NULL OR length(pg_catalog.btrim(v_gym_payment.razorpay_payment_id)) = 0 THEN
            RAISE EXCEPTION 'gym_payment razorpay_payment_id is required for billing.payment_captured' USING ERRCODE = 'SH087';
        END IF;

        IF v_gym_payment.gym_id <> v_norm_gym_id THEN
            RAISE EXCEPTION 'gym_payment gym_id mismatch for billing.payment_captured' USING ERRCODE = 'SH070';
        END IF;

        IF v_gym_payment.recorded_by IS DISTINCT FROM v_norm_user_id THEN
            RAISE EXCEPTION 'gym_payment recorded_by mismatch for billing.payment_captured' USING ERRCODE = 'SH071';
        END IF;

        IF v_gym_payment.invoice_id IS NULL THEN
            RAISE EXCEPTION 'gym_payment invoice_id is required for billing.payment_captured' USING ERRCODE = 'SH078';
        END IF;

        SELECT * INTO v_gym_invoice
        FROM public.gym_invoices gi
        WHERE gi.id = v_gym_payment.invoice_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Linked gym_invoice % not found', v_gym_payment.invoice_id USING ERRCODE = 'SH079';
        END IF;

        IF v_gym_invoice.gym_id <> v_gym_payment.gym_id THEN
            RAISE EXCEPTION 'Linked gym_invoice gym_id mismatch' USING ERRCODE = 'SH080';
        END IF;

        IF v_gym_invoice.status NOT IN ('partial', 'paid') THEN
            RAISE EXCEPTION 'Linked gym_invoice status % is not partial or paid', v_gym_invoice.status USING ERRCODE = 'SH081';
        END IF;

        v_wh_payment_id := NULLIF(pg_catalog.btrim(COALESCE(
            v_webhook.payload #>> '{payload,payment,entity,id}',
            v_webhook.payload ->> 'razorpayPaymentId',
            ''
        )), '');
        IF v_wh_payment_id IS NULL OR v_wh_payment_id <> v_gym_payment.razorpay_payment_id THEN
            RAISE EXCEPTION 'Webhook payload payment_id is missing or does not match gym_payment' USING ERRCODE = 'SH088';
        END IF;

        v_wh_invoice_id := NULLIF(pg_catalog.btrim(COALESCE(
            v_webhook.payload #>> '{payload,payment,entity,notes,invoiceId}',
            v_webhook.payload ->> 'invoiceId',
            ''
        )), '');
        v_wh_gym_id := NULLIF(pg_catalog.btrim(COALESCE(
            v_webhook.payload #>> '{payload,payment,entity,notes,gymId}',
            v_webhook.payload ->> 'gymId',
            ''
        )), '');
        IF v_wh_invoice_id IS NULL OR v_wh_invoice_id <> v_gym_payment.invoice_id
           OR v_wh_gym_id IS NULL OR v_wh_gym_id <> v_gym_payment.gym_id THEN
            RAISE EXCEPTION 'Webhook payload does not match gym_payment invoice/gym' USING ERRCODE = 'SH082';
        END IF;

        v_wh_amount_raw := NULLIF(pg_catalog.btrim(COALESCE(
            v_webhook.payload #>> '{payload,payment,entity,amount}',
            ''
        )), '');
        IF v_wh_amount_raw IS NULL OR v_wh_amount_raw !~ '^[0-9]+$' THEN
            RAISE EXCEPTION 'Malformed or missing Razorpay webhook amount (paise)' USING ERRCODE = 'SH084';
        END IF;
        v_wh_amount_inr := pg_catalog.round((v_wh_amount_raw::NUMERIC) / 100.0, 2);
        IF v_wh_amount_inr <> v_gym_payment.amount THEN
            RAISE EXCEPTION 'Webhook payload amount does not match gym_payment amount' USING ERRCODE = 'SH085';
        END IF;

        v_wh_currency := NULLIF(upper(pg_catalog.btrim(COALESCE(
            v_webhook.payload #>> '{payload,payment,entity,currency}',
            v_webhook.payload ->> 'currency',
            ''
        ))), '');
        IF v_wh_currency IS NULL OR v_wh_currency <> 'INR' THEN
            RAISE EXCEPTION 'Webhook payload currency must be INR' USING ERRCODE = 'SH086';
        END IF;

        IF (p_payload ? 'gymId' AND (p_payload ->> 'gymId') IS DISTINCT FROM v_gym_payment.gym_id)
           OR (p_payload ? 'invoiceId' AND (p_payload ->> 'invoiceId') IS DISTINCT FROM v_gym_payment.invoice_id)
           OR (p_payload ? 'amount' AND (p_payload ->> 'amount')::NUMERIC <> v_gym_payment.amount)
           OR (p_payload ? 'paymentMethod' AND (p_payload ->> 'paymentMethod') IS DISTINCT FROM v_gym_payment.payment_method)
           OR (p_payload ? 'receiptNumber' AND (p_payload ->> 'receiptNumber') IS DISTINCT FROM v_gym_payment.receipt_number)
           OR (p_payload ? 'razorpayPaymentId' AND (p_payload ->> 'razorpayPaymentId') IS DISTINCT FROM v_gym_payment.razorpay_payment_id) THEN
            RAISE EXCEPTION 'Outbox payload contradicts verified gym_payment record' USING ERRCODE = 'SH083';
        END IF;

        v_final_payload := pg_catalog.jsonb_build_object(
            'eventId', v_webhook.id,
            'gymId', v_gym_payment.gym_id,
            'invoiceId', v_gym_payment.invoice_id,
            'razorpayPaymentId', v_gym_payment.razorpay_payment_id,
            'amount', v_gym_payment.amount,
            'paymentMethod', v_gym_payment.payment_method,
            'receiptNumber', v_gym_payment.receipt_number
        );
    END IF;

    v_max_attempts := LEAST(GREATEST(COALESCE(p_max_attempts, 5), 1), 20);

    RETURN QUERY
    INSERT INTO public.outbox_events (
        id, idempotency_key, event_type,
        aggregate_type, aggregate_id,
        payload, gym_id, user_id,
        status, max_attempts
    ) VALUES (
        v_id, v_idempotency_key, v_event_type,
        p_aggregate_type, p_aggregate_id,
        v_final_payload, v_norm_gym_id, v_norm_user_id,
        'pending', v_max_attempts
    )
    ON CONFLICT (event_type, idempotency_key) DO NOTHING
    RETURNING *;
END;
$$;

ALTER FUNCTION app.insert_system_outbox_event(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, JSONB, VARCHAR, VARCHAR, SMALLINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION app.insert_system_outbox_event(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, JSONB, VARCHAR, VARCHAR, SMALLINT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.insert_system_outbox_event(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, JSONB, VARCHAR, VARCHAR, SMALLINT) TO shadow_app_user;

COMMIT;

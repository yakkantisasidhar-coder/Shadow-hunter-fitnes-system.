-- server/src/db/sql/005_outbox.sql
-- Task 4 Step 5: Transactional Outbox Infrastructure
-- DESIGN SPECIFICATION — NOT EXECUTED AGAINST LIVE SUPABASE IN THIS STEP.
-- Apply manually to Supabase after review.

BEGIN;

-- ============================================================
-- 1. OUTBOX EVENTS TABLE
-- ============================================================
CREATE TABLE IF NOT EXISTS public.outbox_events (
    -- Identity
    id                  VARCHAR(64)         NOT NULL,
    idempotency_key     VARCHAR(256)        NOT NULL,

    -- Classification
    event_type          VARCHAR(128)        NOT NULL,
    aggregate_type      VARCHAR(64)         NULL,   -- e.g. 'gym', 'user', 'booking'
    aggregate_id        VARCHAR(64)         NULL,   -- e.g. the gym/user/booking id

    -- Payload (safe, validated JSON — no raw secrets)
    payload             JSONB               NOT NULL DEFAULT '{}',

    -- Tenant isolation (matches existing RLS context pattern)
    gym_id              VARCHAR(64)         NULL,
    user_id             VARCHAR(64)         NULL,

    -- Processing state machine
    status              VARCHAR(32)         NOT NULL DEFAULT 'pending'
                            CHECK (status IN ('pending', 'processing', 'completed', 'retry', 'dead_letter')),

    -- Timing
    created_at          TIMESTAMPTZ         NOT NULL DEFAULT NOW(),
    processing_started_at TIMESTAMPTZ       NULL,
    completed_at        TIMESTAMPTZ         NULL,
    next_retry_at       TIMESTAMPTZ         NULL,

    -- Retry metadata
    attempt_count       SMALLINT            NOT NULL DEFAULT 0,
    max_attempts        SMALLINT            NOT NULL DEFAULT 5,
    last_error          TEXT                NULL,

    -- Lease (prevents concurrent workers stealing the same event)
    lease_owner         VARCHAR(128)        NULL,
    lease_expires_at    TIMESTAMPTZ         NULL,

    -- Dead-letter flag (denormalized for fast filtering)
    is_dead_letter      BOOLEAN             NOT NULL DEFAULT FALSE,

    PRIMARY KEY (id)
);

-- ============================================================
-- 2. UNIQUENESS CONSTRAINTS
-- ============================================================

-- Idempotency key must be unique per event_type to prevent duplicate dispatch
CREATE UNIQUE INDEX IF NOT EXISTS uq_outbox_events_idempotency
    ON public.outbox_events (event_type, idempotency_key);

-- ============================================================
-- 3. PERFORMANCE INDEXES
-- ============================================================

-- Primary worker poll index: pick pending or retryable events in order
CREATE INDEX IF NOT EXISTS idx_outbox_events_worker_poll
    ON public.outbox_events (status, next_retry_at NULLS FIRST, created_at)
    WHERE status IN ('pending', 'retry');

-- Lease recovery: expired processing events
CREATE INDEX IF NOT EXISTS idx_outbox_events_lease_recovery
    ON public.outbox_events (lease_expires_at, status)
    WHERE status = 'processing';

-- Dead-letter queue lookup
CREATE INDEX IF NOT EXISTS idx_outbox_events_dead_letter
    ON public.outbox_events (created_at DESC)
    WHERE is_dead_letter = TRUE;

-- Gym-scoped event lookup (for audit / tenant isolation)
CREATE INDEX IF NOT EXISTS idx_outbox_events_gym_id
    ON public.outbox_events (gym_id, created_at DESC)
    WHERE gym_id IS NOT NULL;

-- ============================================================
-- 4. ROW LEVEL SECURITY
-- ============================================================
ALTER TABLE public.outbox_events ENABLE ROW LEVEL SECURITY;

-- Strict tenant/user ownership validation for direct outbox inserts.
-- Gym-scoped events require active gym context; user-scoped events require
-- authenticated user identity; global/system events require super_admin or
-- the privileged app.insert_system_outbox_event(...) SECURITY DEFINER helper.
CREATE POLICY policy_outbox_events_insert ON public.outbox_events
    FOR INSERT WITH CHECK (
        app.is_super_admin()
        OR (
            gym_id IS NOT NULL
            AND gym_id = app.current_gym_id()
            AND (
                user_id IS NULL
                OR user_id = app.current_user_id()
                OR app.has_gym_role(gym_id, VARIADIC ARRAY['owner', 'admin', 'trainer']::text[])
            )
        )
        OR (
            gym_id IS NULL
            AND user_id IS NOT NULL
            AND user_id = app.current_user_id()
        )
    );

-- Privileged system/webhook outbox insertion helper (restricted to shadow_app_user).
-- Used ONLY by verified server-side webhook processors where app.current_user_id() is NULL.
-- Enforces:
--   1. Strict event_type allowlist ('billing.payment_captured', 'billing.subscription_activated').
--   2. Active 'processing' claim in public.webhook_events bound to provider='razorpay',
--      eligible webhook event_type, and matching stored webhook payload order/invoice ID.
--   3. Authoritative public.payments or public.gym_payments + public.gym_invoices checks.
--   4. Payload integrity validation + server-constructed JSONB payload from DB records.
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

        -- Bind stored webhook payload to the exact Razorpay order/payment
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

        -- Validate caller payload fields cannot contradict verified DB record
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

        -- Bind stored webhook payload to the gym, invoice, amount (paise->INR), and currency ('INR')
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

        -- Validate caller payload fields cannot contradict verified gym_payment record
        IF (p_payload ? 'gymId' AND (p_payload ->> 'gymId') IS DISTINCT FROM v_gym_payment.gym_id)
           OR (p_payload ? 'invoiceId' AND (p_payload ->> 'invoiceId') IS DISTINCT FROM v_gym_payment.invoice_id)
           OR (p_payload ? 'amount' AND (p_payload ->> 'amount')::NUMERIC <> v_gym_payment.amount)
           OR (p_payload ? 'paymentMethod' AND (p_payload ->> 'paymentMethod') IS DISTINCT FROM v_gym_payment.payment_method)
           OR (p_payload ? 'receiptNumber' AND (p_payload ->> 'receiptNumber') IS DISTINCT FROM v_gym_payment.receipt_number) THEN
            RAISE EXCEPTION 'Outbox payload contradicts verified gym_payment record' USING ERRCODE = 'SH083';
        END IF;

        v_final_payload := pg_catalog.jsonb_build_object(
            'eventId', v_webhook.id,
            'gymId', v_gym_payment.gym_id,
            'invoiceId', v_gym_payment.invoice_id,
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

CREATE POLICY policy_outbox_events_select ON public.outbox_events
    FOR SELECT USING (
        gym_id  = current_setting('app.current_gym_id',  TRUE)
        OR user_id = current_setting('app.current_user_id', TRUE)
        OR current_setting('app.current_user_id', TRUE) IS NOT NULL
           AND EXISTS (
               SELECT 1 FROM public.users u
               WHERE u.id = current_setting('app.current_user_id', TRUE)
                 AND u.role = 'super_admin'
           )
    );

-- ============================================================
-- 5. SECURITY DEFINER — WORKER CLAIM FUNCTION
-- ============================================================
-- The worker must atomically claim a batch of pending events without
-- exposing raw pool access or bypassing tenant context more than
-- strictly necessary. It uses SECURITY DEFINER and a pg_catalog-first
-- search_path so untrusted roles cannot shadow referenced objects.

CREATE OR REPLACE FUNCTION app.claim_outbox_events(
    p_batch_size    INT     DEFAULT 10,
    p_lease_seconds INT     DEFAULT 60,
    p_worker_id     VARCHAR(128) DEFAULT 'default'
)
RETURNS SETOF public.outbox_events
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
    IF p_batch_size IS NULL OR p_batch_size < 1 OR p_batch_size > 500 THEN
        RAISE EXCEPTION 'p_batch_size must be between 1 and 500' USING ERRCODE = 'SH050';
    END IF;
    IF p_lease_seconds IS NULL OR p_lease_seconds < 10 OR p_lease_seconds > 3600 THEN
        RAISE EXCEPTION 'p_lease_seconds must be between 10 and 3600' USING ERRCODE = 'SH051';
    END IF;
    IF p_worker_id IS NULL OR pg_catalog.btrim(p_worker_id) = '' THEN
        RAISE EXCEPTION 'p_worker_id is required' USING ERRCODE = 'SH052';
    END IF;

    RETURN QUERY
    UPDATE public.outbox_events SET
        status               = 'processing',
        processing_started_at = v_now,
        lease_owner          = pg_catalog.btrim(p_worker_id),
        lease_expires_at     = v_now + (p_lease_seconds * INTERVAL '1 second'),
        attempt_count        = attempt_count + 1
    WHERE id IN (
        SELECT id FROM public.outbox_events
        WHERE (
            (status = 'pending')
            OR (status = 'retry'  AND (next_retry_at IS NULL OR next_retry_at <= v_now))
            OR (status = 'processing' AND lease_expires_at < v_now)  -- recover abandoned leases
        )
        AND is_dead_letter = FALSE
        ORDER BY next_retry_at NULLS FIRST, created_at
        LIMIT p_batch_size
        FOR UPDATE SKIP LOCKED
    )
    RETURNING *;
END;
$$;

ALTER FUNCTION app.claim_outbox_events(INT, INT, VARCHAR) OWNER TO postgres;
REVOKE ALL ON FUNCTION app.claim_outbox_events(INT, INT, VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.claim_outbox_events(INT, INT, VARCHAR) TO shadow_app_user;

-- ============================================================
-- 6. WORKER COMPLETE FUNCTION
-- ============================================================
CREATE OR REPLACE FUNCTION app.complete_outbox_event(
    p_event_id  VARCHAR(64),
    p_worker_id VARCHAR(128)
)
RETURNS VOID
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql AS $$
BEGIN
    UPDATE public.outbox_events SET
        status        = 'completed',
        completed_at  = pg_catalog.clock_timestamp(),
        last_error    = NULL,
        lease_owner   = NULL,
        lease_expires_at = NULL
    WHERE id          = p_event_id
      AND lease_owner = pg_catalog.btrim(p_worker_id)
      AND status      = 'processing';

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Event % not owned by worker % or not in processing state',
            p_event_id, p_worker_id USING ERRCODE = 'SH053';
    END IF;
END;
$$;

ALTER FUNCTION app.complete_outbox_event(VARCHAR, VARCHAR) OWNER TO postgres;
REVOKE ALL ON FUNCTION app.complete_outbox_event(VARCHAR, VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.complete_outbox_event(VARCHAR, VARCHAR) TO shadow_app_user;

-- ============================================================
-- 7. WORKER RETRY / DEAD-LETTER FUNCTION
-- ============================================================
CREATE OR REPLACE FUNCTION app.fail_outbox_event(
    p_event_id      VARCHAR(64),
    p_worker_id     VARCHAR(128),
    p_error_message TEXT,
    p_retry_delay_s INT DEFAULT 60
)
RETURNS VOID
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
    v_event RECORD;
    v_now   TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
    SELECT * INTO v_event
    FROM public.outbox_events
    WHERE id          = p_event_id
      AND lease_owner = pg_catalog.btrim(p_worker_id)
      AND status      = 'processing'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Event % not owned by worker % or not in processing state',
            p_event_id, p_worker_id USING ERRCODE = 'SH054';
    END IF;

    IF v_event.attempt_count >= v_event.max_attempts THEN
        UPDATE public.outbox_events SET
            status          = 'dead_letter',
            is_dead_letter  = TRUE,
            last_error      = LEFT(p_error_message, 2000),
            lease_owner     = NULL,
            lease_expires_at = NULL
        WHERE id = p_event_id;
    ELSE
        UPDATE public.outbox_events SET
            status           = 'retry',
            last_error       = LEFT(p_error_message, 2000),
            next_retry_at    = v_now + (p_retry_delay_s * INTERVAL '1 second'),
            lease_owner      = NULL,
            lease_expires_at = NULL
        WHERE id = p_event_id;
    END IF;
END;
$$;

ALTER FUNCTION app.fail_outbox_event(VARCHAR, VARCHAR, TEXT, INT) OWNER TO postgres;
REVOKE ALL ON FUNCTION app.fail_outbox_event(VARCHAR, VARCHAR, TEXT, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.fail_outbox_event(VARCHAR, VARCHAR, TEXT, INT) TO shadow_app_user;

-- ============================================================
-- 8. OUTBOX CONSUMER RECEIPTS (DURABLE IDEMPOTENCY)
-- ============================================================
-- Tracks consumer-level event execution persistently so that:
-- - Worker restarts, crashes, and redeliveries do NOT duplicate side effects.
-- - Concurrent workers cannot simultaneously execute the same consumer side effect.
-- - At-least-once delivery is maintained with durable deduplication.

CREATE TABLE IF NOT EXISTS public.outbox_consumer_receipts (
    id              VARCHAR(64)     NOT NULL,
    consumer_name   VARCHAR(128)    NOT NULL,
    event_id        VARCHAR(64)     NOT NULL REFERENCES public.outbox_events(id) ON DELETE CASCADE,
    event_type      VARCHAR(128)    NOT NULL,
    gym_id          VARCHAR(64)     NULL,
    processed_at    TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    worker_id       VARCHAR(128)    NOT NULL,
    metadata        JSONB           NULL DEFAULT '{}',

    PRIMARY KEY (id),
    CONSTRAINT uq_consumer_event_receipt UNIQUE (consumer_name, event_id)
);

CREATE INDEX IF NOT EXISTS idx_consumer_receipts_event
    ON public.outbox_consumer_receipts (event_id);

CREATE INDEX IF NOT EXISTS idx_consumer_receipts_consumer
    ON public.outbox_consumer_receipts (consumer_name, processed_at DESC);

CREATE INDEX IF NOT EXISTS idx_consumer_receipts_gym
    ON public.outbox_consumer_receipts (gym_id)
    WHERE gym_id IS NOT NULL;

ALTER TABLE public.outbox_consumer_receipts ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_consumer_receipts_select ON public.outbox_consumer_receipts
    FOR SELECT USING (
        gym_id = current_setting('app.current_gym_id', TRUE)
        OR current_setting('app.current_user_id', TRUE) IS NOT NULL
           AND EXISTS (
               SELECT 1 FROM public.users u
               WHERE u.id = current_setting('app.current_user_id', TRUE)
                 AND u.role = 'super_admin'
           )
    );

-- Atomically claims a consumer receipt. Returns TRUE if this is the first
-- delivery attempt (inserted), or FALSE if a receipt already exists (duplicate).
CREATE OR REPLACE FUNCTION app.claim_consumer_receipt(
    p_receipt_id    VARCHAR(64),
    p_consumer_name VARCHAR(128),
    p_event_id      VARCHAR(64),
    p_event_type    VARCHAR(128),
    p_gym_id        VARCHAR(64),
    p_worker_id     VARCHAR(128),
    p_metadata      JSONB DEFAULT '{}'
)
RETURNS BOOLEAN
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
    v_inserted_id VARCHAR(64);
BEGIN
    INSERT INTO public.outbox_consumer_receipts (
        id, consumer_name, event_id, event_type, gym_id, processed_at, worker_id, metadata
    ) VALUES (
        p_receipt_id,
        pg_catalog.btrim(p_consumer_name),
        p_event_id,
        p_event_type,
        p_gym_id,
        pg_catalog.clock_timestamp(),
        pg_catalog.btrim(p_worker_id),
        COALESCE(p_metadata, '{}'::jsonb)
    )
    ON CONFLICT (consumer_name, event_id) DO NOTHING
    RETURNING id INTO v_inserted_id;

    RETURN (v_inserted_id IS NOT NULL);
END;
$$;

ALTER FUNCTION app.claim_consumer_receipt(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION app.claim_consumer_receipt(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.claim_consumer_receipt(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, JSONB) TO shadow_app_user;

-- Releases an unconfirmed receipt on consumer side-effect failure
-- so that subsequent retry cycles can re-attempt processing.
CREATE OR REPLACE FUNCTION app.release_consumer_receipt(
    p_consumer_name VARCHAR(128),
    p_event_id      VARCHAR(64)
)
RETURNS VOID
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM public.outbox_consumer_receipts
    WHERE consumer_name = pg_catalog.btrim(p_consumer_name)
      AND event_id      = p_event_id;
END;
$$;

ALTER FUNCTION app.release_consumer_receipt(VARCHAR, VARCHAR) OWNER TO postgres;
REVOKE ALL ON FUNCTION app.release_consumer_receipt(VARCHAR, VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.release_consumer_receipt(VARCHAR, VARCHAR) TO shadow_app_user;

COMMIT;

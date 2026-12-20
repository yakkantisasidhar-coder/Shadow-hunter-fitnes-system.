BEGIN;

-- 1. Prevent multiple gyms from claiming the same active Meta phone ID.
CREATE UNIQUE INDEX IF NOT EXISTS
    uq_whatsapp_integrations_connected_phone_id
ON public.whatsapp_integrations (phone_number_id)
WHERE status = 'connected'
  AND phone_number_id IS NOT NULL
  AND BTRIM(phone_number_id) <> '';

-- 2. Resolve a Meta phone ID to its registered gym only.
-- This function returns the gym ID, never credentials or tokens.
CREATE OR REPLACE FUNCTION app.resolve_whatsapp_webhook_gym(
    p_phone_number_id TEXT
)
RETURNS TEXT
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app, public, pg_temp
AS $$
    SELECT wi.gym_id::TEXT
    FROM public.whatsapp_integrations AS wi
    WHERE p_phone_number_id IS NOT NULL
      AND BTRIM(p_phone_number_id) <> ''
      AND wi.phone_number_id = BTRIM(p_phone_number_id)
      AND wi.status = 'connected'
    LIMIT 1;
$$;

-- 3. Restrict function ownership and execution.
ALTER FUNCTION app.resolve_whatsapp_webhook_gym(TEXT)
OWNER TO postgres;

REVOKE ALL ON FUNCTION
    app.resolve_whatsapp_webhook_gym(TEXT)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    app.resolve_whatsapp_webhook_gym(TEXT)
TO shadow_app_user;

COMMIT;
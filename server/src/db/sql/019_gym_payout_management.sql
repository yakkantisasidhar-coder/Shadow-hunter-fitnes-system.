-- server/src/db/sql/019_gym_payout_management.sql
-- Gym Owner Payment & Bank Details + Super Admin Payout Approval & Transfer Ledger
-- NOTE: Prepare-only migration. Do NOT run against live Supabase without explicit approval.

BEGIN;

CREATE TABLE IF NOT EXISTS public.gym_payout_accounts (
  gym_id TEXT PRIMARY KEY REFERENCES public.gyms(id) ON DELETE RESTRICT,
  account_holder_name TEXT NOT NULL,
  account_number_encrypted TEXT NOT NULL,
  account_number_iv TEXT NOT NULL,
  account_number_tag TEXT NOT NULL,
  account_last4 CHAR(4) NOT NULL,
  ifsc_code TEXT NOT NULL,
  bank_name TEXT NOT NULL,
  branch_name TEXT NOT NULL,
  upi_id TEXT,
  verification_status TEXT NOT NULL DEFAULT 'pending_review'
    CHECK (verification_status IN ('pending_review', 'approved', 'rejected', 'correction_required', 'suspended')),
  admin_note TEXT,
  reviewed_by TEXT REFERENCES public.users(id),
  reviewed_at TIMESTAMPTZ,
  updated_by TEXT REFERENCES public.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.gym_payout_transfers (
  id TEXT PRIMARY KEY,
  gym_id TEXT NOT NULL REFERENCES public.gyms(id) ON DELETE RESTRICT,
  amount_inr NUMERIC(12, 2) NOT NULL CHECK (amount_inr > 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'completed', 'failed', 'cancelled')),
  transfer_reference TEXT,
  provider TEXT NOT NULL DEFAULT 'manual_bank_transfer'
    CHECK (provider IN ('manual_bank_transfer', 'razorpay_route', 'razorpayx')),
  provider_payout_id TEXT,
  failure_reason TEXT,
  note TEXT,
  initiated_by TEXT REFERENCES public.users(id),
  initiated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gym_payout_accounts_status
  ON public.gym_payout_accounts(verification_status);

CREATE INDEX IF NOT EXISTS idx_gym_payout_transfers_gym_id
  ON public.gym_payout_transfers(gym_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_gym_payout_transfers_status
  ON public.gym_payout_transfers(status);

ALTER TABLE public.gym_payout_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gym_payout_transfers ENABLE ROW LEVEL SECURITY;

-- Strict multi-tenant isolation: gym owners access only their own gym; super_admin has platform oversight.
DROP POLICY IF EXISTS policy_gym_payout_accounts_select ON public.gym_payout_accounts;
CREATE POLICY policy_gym_payout_accounts_select ON public.gym_payout_accounts
  FOR SELECT
  USING (
    app.is_super_admin()
    OR app.has_gym_role(gym_id, 'gym_owner')
    OR EXISTS (SELECT 1 FROM public.gyms g WHERE g.id = gym_id AND g.owner_id = app.current_user_id())
  );

DROP POLICY IF EXISTS policy_gym_payout_accounts_write ON public.gym_payout_accounts;
CREATE POLICY policy_gym_payout_accounts_write ON public.gym_payout_accounts
  FOR ALL
  USING (
    app.is_super_admin()
    OR app.has_gym_role(gym_id, 'gym_owner')
    OR EXISTS (SELECT 1 FROM public.gyms g WHERE g.id = gym_id AND g.owner_id = app.current_user_id())
  )
  WITH CHECK (
    app.is_super_admin()
    OR app.has_gym_role(gym_id, 'gym_owner')
    OR EXISTS (SELECT 1 FROM public.gyms g WHERE g.id = gym_id AND g.owner_id = app.current_user_id())
  );

DROP POLICY IF EXISTS policy_gym_payout_transfers_select ON public.gym_payout_transfers;
CREATE POLICY policy_gym_payout_transfers_select ON public.gym_payout_transfers
  FOR SELECT
  USING (
    app.is_super_admin()
    OR app.has_gym_role(gym_id, 'gym_owner')
    OR EXISTS (SELECT 1 FROM public.gyms g WHERE g.id = gym_id AND g.owner_id = app.current_user_id())
  );

DROP POLICY IF EXISTS policy_gym_payout_transfers_admin_write ON public.gym_payout_transfers;
CREATE POLICY policy_gym_payout_transfers_admin_write ON public.gym_payout_transfers
  FOR ALL
  USING (app.is_super_admin())
  WITH CHECK (app.is_super_admin());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'shadow_app_user') THEN
    GRANT SELECT, INSERT, UPDATE ON public.gym_payout_accounts TO shadow_app_user;
    GRANT SELECT, INSERT, UPDATE ON public.gym_payout_transfers TO shadow_app_user;
  END IF;
END $$;

COMMIT;

-- Rollback instructions (manual, only if needed):
-- DROP TABLE IF EXISTS public.gym_payout_transfers;
-- DROP TABLE IF EXISTS public.gym_payout_accounts;

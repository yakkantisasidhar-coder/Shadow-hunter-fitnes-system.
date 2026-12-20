-- SHADOW HUNTER FITNESS SYSTEM
-- Migration 009: Trainer Public Profile Schema
-- Forward-only, additive and idempotent.
-- Requires migrations 001-008.

BEGIN;

ALTER TABLE public.gym_trainers
    ADD COLUMN IF NOT EXISTS qualifications JSONB
        NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS certifications JSONB
        NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS specializations JSONB
        NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS associated_gyms JSONB
        NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS rating_breakdown JSONB
        NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS achievements JSONB
        NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS public_contact JSONB
        NOT NULL DEFAULT '{"showContact": false}'::jsonb;

COMMENT ON COLUMN public.gym_trainers.public_contact IS
    'Public contact details. Contact visibility requires explicit trainer consent.';

COMMENT ON COLUMN public.gym_trainers.certifications IS
    'Trainer certification records. Verification claims require supporting evidence.';

COMMIT;
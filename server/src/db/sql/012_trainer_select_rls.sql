-- server/src/db/sql/012_trainer_select_rls.sql
-- SHADOW HUNTER FITNESS SYSTEM
-- TDE-03: Tighten public.gym_trainers SELECT RLS after public reads migrate to public.trainer_public_profiles.
-- Forward-only, idempotent. Requires migrations 001..010 (specifically public.trainer_public_profiles from 010).
-- DO NOT EXECUTE AUTOMATICALLY.

BEGIN;

-- 1. Ensure sanitized public view is owned by postgres and readable only by shadow_app_user
ALTER VIEW public.trainer_public_profiles OWNER TO postgres;
REVOKE ALL ON TABLE public.trainer_public_profiles FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.trainer_public_profiles TO shadow_app_user;

-- 2. Restrict raw public.gym_trainers SELECT to the active gym context, the owning trainer, or Super Admin
DROP POLICY IF EXISTS policy_gym_trainers_select ON public.gym_trainers;
DROP POLICY IF EXISTS policy_gym_trainers_select_hardened ON public.gym_trainers;
CREATE POLICY policy_gym_trainers_select_hardened ON public.gym_trainers
    FOR SELECT USING (
        gym_id = app.current_gym_id()
        OR user_id = app.current_user_id()
        OR app.is_super_admin()
    );

COMMIT;

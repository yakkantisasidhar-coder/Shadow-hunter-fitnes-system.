# SHADOW HUNTER FITNESS SYSTEM — PHASE 6B SUPABASE VERIFICATION

**Status:** **PENDING MANUAL EXECUTION**  
Refer to [PHASE_6_SUPABASE_LIVE_VERIFICATION.md](file:///c:/Users/sasidhar/OneDrive/Desktop/SHADOW%20HUNTER%20FITNESS/PHASE_6_SUPABASE_LIVE_VERIFICATION.md) for the read-only pre-execution SQL script covering:
1. Role attributes (`shadow_app_runtime`, `shadow_app_user`, `service_role`).
2. `RLS` and `FORCE RLS` status across all 50 `public` tables.
3. View updatability and grants on `public_gym_directory` and `trainer_public_profiles`.
4. Pre-Migration `014` duplicate active `subscription_plans` check.
5. `011` (`resolve_whatsapp_webhook_gym`) presence check before applying `009`–`015`.

# scratch/apply_consolidated_fixes.py
import os
import re

print("Starting apply_consolidated_fixes.py...")

# ============================================================================
# 1. UPDATE scratch/final_report_part2.py (DDL Updates)
# ============================================================================
with open('scratch/final_report_part2.py', 'r', encoding='utf-8') as f:
    part2_text = f.read()

# Update Table 54 DDL to the full comprehensive specification
comprehensive_outbox_ddl = """-- 54. migration_outbox (Transactional Outbox for Asynchronous JSON & Disaster Recovery Sync)
CREATE TABLE IF NOT EXISTS migration_outbox (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    idempotency_key VARCHAR(128) NOT NULL UNIQUE,
    event_type VARCHAR(64) NOT NULL,
    entity_type VARCHAR(64) NOT NULL,
    entity_id VARCHAR(64) NOT NULL,
    gym_id VARCHAR(64),
    payload JSONB NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'pending' 
        CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'dead_letter')),
    retry_count INTEGER NOT NULL DEFAULT 0,
    max_retries INTEGER NOT NULL DEFAULT 5,
    next_retry_at TIMESTAMPTZ,
    locked_by VARCHAR(64),
    locked_at TIMESTAMPTZ,
    lease_timeout_at TIMESTAMPTZ,
    last_error TEXT,
    error_stack TEXT,
    processed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_migration_outbox_queue ON migration_outbox(status, next_retry_at) 
    WHERE status IN ('pending', 'failed');
CREATE INDEX IF NOT EXISTS idx_migration_outbox_lease ON migration_outbox(status, lease_timeout_at) 
    WHERE status = 'processing';
CREATE INDEX IF NOT EXISTS idx_migration_outbox_created ON migration_outbox(created_at);
CREATE INDEX IF NOT EXISTS idx_migration_outbox_entity ON migration_outbox(entity_type, entity_id);

-- ============================================================================
-- 55. SANITIZED PUBLIC GYM DIRECTORY VIEW (Security Protection against Column Exposure)
-- ============================================================================
-- Restricts public gym discovery to safe marketing columns; seals owner_email, owner_name, phone, join_code
CREATE OR REPLACE VIEW public_gym_directory AS
SELECT 
    id,
    name,
    address,
    city,
    capacity,
    member_count,
    facilities,
    status,
    claim_status,
    verification_status,
    logo_url,
    cover_image_url
FROM gyms
WHERE status = 'active';
"""

# Replace existing outbox DDL
part2_text = re.sub(
    r"-- 54\. migration_outbox.*?(?=\Z|`\s*\Z)",
    comprehensive_outbox_ddl,
    part2_text,
    flags=re.DOTALL
)

with open('scratch/final_report_part2.py', 'w', encoding='utf-8') as f:
    f.write(part2_text)
print("Updated scratch/final_report_part2.py successfully.")

# ============================================================================
# 2. UPDATE scratch/final_report_part3.py (RLS & Security Updates)
# ============================================================================
with open('scratch/final_report_part3.py', 'r', encoding='utf-8') as f:
    part3_text = f.read()

# Update Table 4 in Section 5 or inventory if present: platform_staff_roles has 0 FKs
part3_text = part3_text.replace(
    "| `platform_staff_roles.id` |",
    "| `platform_staff_roles` (No Foreign Keys) | *Global Role Template Definition* | N/A | None | Permission template group definitions. Foreign Keys: 0. |\n| `platform_staff_roles.id` |"
) if "| `platform_staff_roles.id` |" in part3_text else part3_text

# Harden policy_gyms_select: Direct table access restricted; public uses public_gym_directory
part3_text = re.sub(
    r"CREATE POLICY policy_gyms_select ON gyms FOR SELECT USING \([^)]+\);",
    "CREATE POLICY policy_gyms_select ON gyms FOR SELECT USING (app.is_super_admin() OR owner_id = app.current_user_id() OR app.has_gym_role(id, 'gym_owner', 'manager', 'trainer', 'receptionist'));",
    part3_text
)

# Add user-level RLS policies for user-specific fitness tables
user_rls_block = """
-- ============================================================================
-- 6.3 USER-SPECIFIC FITNESS DATA RLS POLICIES (DATABASE-KERNEL ISOLATION)
-- ============================================================================
-- Enforces that individual user fitness records are strictly isolated to the owning user and Super Admins.
-- Prevents cross-user data leakage even within the same gym facility.

-- 1. workout_history
ALTER TABLE workout_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_workout_history_select ON workout_history FOR SELECT USING (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_workout_history_insert ON workout_history FOR INSERT WITH CHECK (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_workout_history_update ON workout_history FOR UPDATE USING (user_id = app.current_user_id() OR app.is_super_admin()) WITH CHECK (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_workout_history_delete ON workout_history FOR DELETE USING (user_id = app.current_user_id() OR app.is_super_admin());

-- 2. nutrition_logs
ALTER TABLE nutrition_logs ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_nutrition_logs_select ON nutrition_logs FOR SELECT USING (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_nutrition_logs_insert ON nutrition_logs FOR INSERT WITH CHECK (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_nutrition_logs_update ON nutrition_logs FOR UPDATE USING (user_id = app.current_user_id() OR app.is_super_admin()) WITH CHECK (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_nutrition_logs_delete ON nutrition_logs FOR DELETE USING (user_id = app.current_user_id() OR app.is_super_admin());

-- 3. body_measurements
ALTER TABLE body_measurements ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_body_measurements_select ON body_measurements FOR SELECT USING (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_body_measurements_insert ON body_measurements FOR INSERT WITH CHECK (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_body_measurements_update ON body_measurements FOR UPDATE USING (user_id = app.current_user_id() OR app.is_super_admin()) WITH CHECK (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_body_measurements_delete ON body_measurements FOR DELETE USING (user_id = app.current_user_id() OR app.is_super_admin());

-- 4. progress_photos
ALTER TABLE progress_photos ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_progress_photos_select ON progress_photos FOR SELECT USING (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_progress_photos_insert ON progress_photos FOR INSERT WITH CHECK (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_progress_photos_update ON progress_photos FOR UPDATE USING (user_id = app.current_user_id() OR app.is_super_admin()) WITH CHECK (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_progress_photos_delete ON progress_photos FOR DELETE USING (user_id = app.current_user_id() OR app.is_super_admin());

-- 5. notifications
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_notifications_select ON notifications FOR SELECT USING (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_notifications_insert ON notifications FOR INSERT WITH CHECK (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_notifications_update ON notifications FOR UPDATE USING (user_id = app.current_user_id() OR app.is_super_admin()) WITH CHECK (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_notifications_delete ON notifications FOR DELETE USING (user_id = app.current_user_id() OR app.is_super_admin());

-- 6. chat_messages
ALTER TABLE chat_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_chat_messages_select ON chat_messages FOR SELECT USING (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_chat_messages_insert ON chat_messages FOR INSERT WITH CHECK (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_chat_messages_update ON chat_messages FOR UPDATE USING (user_id = app.current_user_id() OR app.is_super_admin()) WITH CHECK (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_chat_messages_delete ON chat_messages FOR DELETE USING (user_id = app.current_user_id() OR app.is_super_admin());

-- 7. user_achievements
ALTER TABLE user_achievements ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_user_achievements_select ON user_achievements FOR SELECT USING (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_user_achievements_insert ON user_achievements FOR INSERT WITH CHECK (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_user_achievements_update ON user_achievements FOR UPDATE USING (user_id = app.current_user_id() OR app.is_super_admin()) WITH CHECK (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_user_achievements_delete ON user_achievements FOR DELETE USING (user_id = app.current_user_id() OR app.is_super_admin());

-- 8. user_mission_progress
ALTER TABLE user_mission_progress ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_user_mission_progress_select ON user_mission_progress FOR SELECT USING (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_user_mission_progress_insert ON user_mission_progress FOR INSERT WITH CHECK (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_user_mission_progress_update ON user_mission_progress FOR UPDATE USING (user_id = app.current_user_id() OR app.is_super_admin()) WITH CHECK (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_user_mission_progress_delete ON user_mission_progress FOR DELETE USING (user_id = app.current_user_id() OR app.is_super_admin());

-- 9. point_transactions
ALTER TABLE point_transactions ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_point_transactions_select ON point_transactions FOR SELECT USING (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_point_transactions_insert ON point_transactions FOR INSERT WITH CHECK (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_point_transactions_update ON point_transactions FOR UPDATE USING (user_id = app.current_user_id() OR app.is_super_admin()) WITH CHECK (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_point_transactions_delete ON point_transactions FOR DELETE USING (app.is_super_admin());
"""

if "6.3 USER-SPECIFIC FITNESS DATA RLS POLICIES" not in part3_text:
    part3_text = part3_text.replace(
        "CREATE POLICY policy_wa_audit_delete ON whatsapp_consent_audit FOR DELETE USING (app.is_super_admin());",
        "CREATE POLICY policy_wa_audit_delete ON whatsapp_consent_audit FOR DELETE USING (app.is_super_admin());\n" + user_rls_block
    )

with open('scratch/final_report_part3.py', 'w', encoding='utf-8') as f:
    f.write(part3_text)
print("Updated scratch/final_report_part3.py successfully.")

# ============================================================================
# 3. UPDATE scratch/final_report_part4.py (Procedures Updates)
# ============================================================================
with open('scratch/final_report_part4.py', 'r', encoding='utf-8') as f:
    part4_text = f.read()

# Perfect app.book_group_class with explicit guest parameter validation & anti-spoofing
fully_hardened_book_group_class = """CREATE OR REPLACE FUNCTION app.book_group_class(
    p_gym_id VARCHAR(64),
    p_class_id VARCHAR(64),
    p_user_id VARCHAR(64) DEFAULT NULL,
    p_member_id VARCHAR(64) DEFAULT NULL,
    p_guest_name VARCHAR(128) DEFAULT NULL,
    p_guest_phone VARCHAR(32) DEFAULT NULL,
    p_guest_email VARCHAR(255) DEFAULT NULL,
    p_booking_type VARCHAR(32) DEFAULT 'registered'
) RETURNS JSONB 
SECURITY DEFINER
SET search_path = app, public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
    v_auth_user_id VARCHAR(64);
    v_class RECORD;
    v_member RECORD;
    v_enrollment_id VARCHAR(64);
BEGIN
    -- 1. Validate booking payload structure & prevent parameter spoofing
    IF p_booking_type = 'registered' THEN
        IF p_user_id IS NULL OR p_member_id IS NULL THEN
            RAISE EXCEPTION 'Registered booking requires user_id and member_id' USING ERRCODE = 'SH007';
        END IF;

        -- 2. Verify caller identity: Caller must be the registered user, OR a privileged facility staff member
        v_auth_user_id := app.current_user_id();
        IF v_auth_user_id IS NULL THEN
            RAISE EXCEPTION 'Authentication required for registered booking' USING ERRCODE = 'SH020';
        END IF;

        IF p_user_id != v_auth_user_id AND NOT app.has_gym_role(p_gym_id, 'gym_owner', 'manager', 'receptionist') THEN
            RAISE EXCEPTION 'Cannot book classes on behalf of another user (caller %, target %)', v_auth_user_id, p_user_id USING ERRCODE = 'SH017';
        END IF;

        -- 3. Verify member record belongs to target user and matches target gym
        SELECT id, gym_id, user_id, status INTO v_member
        FROM public.gym_members
        WHERE id = p_member_id AND user_id = p_user_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Member record % does not belong to user %', p_member_id, p_user_id USING ERRCODE = 'SH021';
        END IF;

        IF v_member.gym_id != p_gym_id THEN
            RAISE EXCEPTION 'Member gym (%) does not match booking gym (%)', v_member.gym_id, p_gym_id USING ERRCODE = 'SH022';
        END IF;

        -- 4. Validate active membership status
        IF v_member.status != 'active' THEN
            RAISE EXCEPTION 'Member % does not hold an active gym membership (current status: %)', p_member_id, v_member.status USING ERRCODE = 'SH018';
        END IF;

    ELSIF p_booking_type = 'guest' THEN
        -- 5. Anti-spoofing: Guest bookings cannot mix user_id or member_id parameters
        IF p_user_id IS NOT NULL OR p_member_id IS NOT NULL THEN
            RAISE EXCEPTION 'Guest bookings cannot contain user_id or member_id parameters' USING ERRCODE = 'SH026';
        END IF;

        -- 6. Validate guest name and phone format
        IF p_guest_name IS NULL OR TRIM(p_guest_name) = '' THEN
            RAISE EXCEPTION 'Guest booking requires a valid non-empty guest_name' USING ERRCODE = 'SH008';
        END IF;

        IF p_guest_phone IS NULL OR TRIM(p_guest_phone) !~ '^\+?[0-9\s\-]{7,20}$' THEN
            RAISE EXCEPTION 'Guest booking requires a valid phone number (7-20 digits)' USING ERRCODE = 'SH027';
        END IF;
    ELSE
        RAISE EXCEPTION 'Invalid booking_type: %', p_booking_type USING ERRCODE = 'SH009';
    END IF;

    -- 7. Lock class record with pessimistic row lock
    SELECT id, gym_id, capacity, booked_count, is_active
    INTO v_class
    FROM public.gym_group_classes
    WHERE id = p_class_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Class with ID % not found', p_class_id USING ERRCODE = 'SH004';
    END IF;

    -- 8. Verify class facility ownership
    IF v_class.gym_id != p_gym_id THEN
        RAISE EXCEPTION 'Class % does not belong to gym %', p_class_id, p_gym_id USING ERRCODE = 'SH005';
    END IF;

    -- 9. Verify class is active
    IF NOT v_class.is_active THEN
        RAISE EXCEPTION 'Class % is currently inactive', p_class_id USING ERRCODE = 'SH006';
    END IF;

    -- 10. Capacity check (enforced inside exclusive lock)
    IF v_class.booked_count >= v_class.capacity THEN
        RAISE EXCEPTION 'Class is fully booked (% of % slots filled)', v_class.booked_count, v_class.capacity USING ERRCODE = 'SH001';
    END IF;

    -- 11. Check duplicate registered booking
    IF p_booking_type = 'registered' THEN
        IF EXISTS (
            SELECT 1 FROM public.class_enrollments
            WHERE class_id = p_class_id 
              AND user_id = p_user_id 
              AND status IN ('confirmed', 'attended')
        ) THEN
            RAISE EXCEPTION 'Member already enrolled in this class session' USING ERRCODE = 'SH002';
        END IF;
    END IF;

    -- 12. Check duplicate guest booking by phone
    IF p_booking_type = 'guest' THEN
        IF EXISTS (
            SELECT 1 FROM public.class_enrollments
            WHERE class_id = p_class_id 
              AND guest_phone = TRIM(p_guest_phone) 
              AND status IN ('confirmed', 'attended')
        ) THEN
            RAISE EXCEPTION 'Guest phone % already booked for this class session', TRIM(p_guest_phone) USING ERRCODE = 'SH003';
        END IF;
    END IF;

    -- 13. Insert enrollment record
    v_enrollment_id := gen_random_uuid()::text;
    INSERT INTO public.class_enrollments (
        id, gym_id, class_id, user_id, member_id, 
        guest_name, guest_phone, guest_email, booking_type, status, enrolled_at
    ) VALUES (
        v_enrollment_id, p_gym_id, p_class_id, p_user_id, p_member_id,
        TRIM(p_guest_name), TRIM(p_guest_phone), TRIM(p_guest_email), p_booking_type, 'confirmed', NOW()
    );

    -- 14. Increment booked count atomically inside lock
    -- (Permitted under SECURITY DEFINER without granting ordinary members direct UPDATE table privileges!)
    UPDATE public.gym_group_classes
    SET booked_count = booked_count + 1
    WHERE id = p_class_id;

    -- 15. Return confirmation payload
    RETURN jsonb_build_object(
        'success', TRUE,
        'enrollmentId', v_enrollment_id,
        'classId', p_class_id,
        'gymId', p_gym_id,
        'newBookedCount', v_class.booked_count + 1,
        'capacity', v_class.capacity,
        'bookingType', p_booking_type
    );
END;
$$;"""

part4_text = re.sub(
    r"CREATE OR REPLACE FUNCTION app\.book_group_class\(.*?ALTER FUNCTION app\.book_group_class",
    lambda m: fully_hardened_book_group_class + "\n\nALTER FUNCTION app.book_group_class",
    part4_text,
    flags=re.DOTALL
)

# Correct app.claim_trainer_profile effectiveRole return value
fully_hardened_claim_trainer_profile = """CREATE OR REPLACE FUNCTION app.claim_trainer_profile(
    p_profile_id VARCHAR(64)
) RETURNS JSONB 
SECURITY DEFINER
SET search_path = app, public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
    v_caller_id VARCHAR(64);
    v_caller_email VARCHAR(255);
    v_caller_verified BOOLEAN;
    v_caller_active BOOLEAN;
    v_profile RECORD;
    v_trainer RECORD;
    v_existing_role VARCHAR(32);
    v_final_role VARCHAR(32);
BEGIN
    -- 1. Identify caller from trusted session context
    v_caller_id := app.current_user_id();
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required to claim trainer profile' USING ERRCODE = 'SH010';
    END IF;

    -- 2. Query caller verification status in users table
    SELECT email, is_verified, is_active INTO v_caller_email, v_caller_verified, v_caller_active
    FROM public.users
    WHERE id = v_caller_id;

    IF NOT FOUND OR NOT v_caller_active THEN
        RAISE EXCEPTION 'Caller user account % does not exist or is inactive', v_caller_id USING ERRCODE = 'SH011';
    END IF;

    IF NOT v_caller_verified THEN
        RAISE EXCEPTION 'Email verification required before claiming a coach profile' USING ERRCODE = 'SH012';
    END IF;

    -- 3. Validate caller email is not NULL or blank
    IF v_caller_email IS NULL OR TRIM(v_caller_email) = '' THEN
        RAISE EXCEPTION 'Caller account has no valid email registered' USING ERRCODE = 'SH024';
    END IF;

    -- 4. Lock profile record to prevent concurrent claims
    SELECT id, email, user_id, full_name
    INTO v_profile
    FROM public.user_profiles
    WHERE id = p_profile_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Target trainer profile % not found', p_profile_id USING ERRCODE = 'SH013';
    END IF;

    -- 5. Prevent claiming already-claimed profile
    IF v_profile.user_id IS NOT NULL THEN
        RAISE EXCEPTION 'Trainer profile % has already been claimed by user %', p_profile_id, v_profile.user_id USING ERRCODE = 'SH014';
    END IF;

    -- 6. Validate profile email is not NULL or blank (Fixes NULL comparison loophole)
    IF v_profile.email IS NULL OR TRIM(v_profile.email) = '' THEN
        RAISE EXCEPTION 'Target profile % has no registered email for verification', p_profile_id USING ERRCODE = 'SH023';
    END IF;

    -- 7. Enforce identity parity (caller verified email MUST match profile email)
    IF LOWER(TRIM(v_profile.email)) != LOWER(TRIM(v_caller_email)) THEN
        RAISE EXCEPTION 'Caller email (%) does not match profile email (%)', v_caller_email, v_profile.email USING ERRCODE = 'SH015';
    END IF;

    -- 8. Lock and verify associated gym_trainers record exists (Finding B / SH016)
    SELECT id, gym_id, user_id INTO v_trainer
    FROM public.gym_trainers
    WHERE profile_id = p_profile_id AND user_id IS NULL
    FOR UPDATE;

    IF NOT FOUND OR v_trainer.id IS NULL THEN
        RAISE EXCEPTION 'No matching unlinked gym_trainers record found for profile %', p_profile_id USING ERRCODE = 'SH016';
    END IF;

    -- 9. Atomically link profile and trainer records
    UPDATE public.user_profiles 
    SET user_id = v_caller_id, 
        updated_at = NOW() 
    WHERE id = p_profile_id;

    UPDATE public.gym_trainers 
    SET user_id = v_caller_id, 
        updated_at = NOW() 
    WHERE id = v_trainer.id;

    -- 10. Safely handle user_gym_access without downgrading higher roles & calculate effectiveRole
    SELECT role INTO v_existing_role
    FROM public.user_gym_access
    WHERE user_id = v_caller_id AND gym_id = v_trainer.gym_id;

    IF FOUND THEN
        -- If user already holds gym_owner or manager role, PRESERVE IT!
        IF v_existing_role IN ('gym_owner', 'manager') THEN
            v_final_role := v_existing_role;
            UPDATE public.user_gym_access
            SET status = 'active',
                updated_at = NOW()
            WHERE user_id = v_caller_id AND gym_id = v_trainer.gym_id;
        ELSE
            -- User was gym_member or other lower role: promote to trainer!
            v_final_role := 'trainer';
            UPDATE public.user_gym_access
            SET role = 'trainer',
                status = 'active',
                updated_at = NOW()
            WHERE user_id = v_caller_id AND gym_id = v_trainer.gym_id;
        END IF;
    ELSE
        v_final_role := 'trainer';
        INSERT INTO public.user_gym_access (user_id, gym_id, role, status)
        VALUES (v_caller_id, v_trainer.gym_id, 'trainer', 'active');
    END IF;

    -- 11. Record claim in audit ledger
    INSERT INTO public.audit_logs (
        actor_id, actor_email, actor_role, action, 
        target_type, target_id, gym_id, details
    ) VALUES (
        v_caller_id, v_caller_email, 'trainer', 'CLAIM_TRAINER_PROFILE',
        'gym_trainers', v_trainer.id, v_trainer.gym_id,
        jsonb_build_object('profileId', p_profile_id, 'claimedAt', NOW(), 'preservedRole', v_existing_role, 'assignedRole', v_final_role)
    );

    -- 12. Return accurate final effective role (Fixes effectiveRole reporting bug)
    RETURN jsonb_build_object(
        'success', TRUE,
        'profileId', p_profile_id,
        'trainerId', v_trainer.id,
        'gymId', v_trainer.gym_id,
        'userId', v_caller_id,
        'effectiveRole', v_final_role
    );
END;
$$;"""

part4_text = re.sub(
    r"CREATE OR REPLACE FUNCTION app\.claim_trainer_profile\(.*?ALTER FUNCTION app\.claim_trainer_profile",
    lambda m: fully_hardened_claim_trainer_profile + "\n\nALTER FUNCTION app.claim_trainer_profile",
    part4_text,
    flags=re.DOTALL
)

with open('scratch/final_report_part4.py', 'w', encoding='utf-8') as f:
    f.write(part4_text)
print("Updated scratch/final_report_part4.py successfully.")

# ============================================================================
# 4. UPDATE scratch/final_report_part5.py (Outbox Procedures & Trust Boundary)
# ============================================================================
with open('scratch/final_report_part5.py', 'r', encoding='utf-8') as f:
    part5_text = f.read()

outbox_procedures_sql = """
### 15.3 Complete Transactional Outbox Stored Procedures & Atomic Engine

```sql
-- 1. Atomic Transactional Enqueue Helper
CREATE OR REPLACE FUNCTION app.enqueue_outbox_event(
    p_idempotency_key VARCHAR(128),
    p_event_type VARCHAR(64),
    p_entity_type VARCHAR(64),
    p_entity_id VARCHAR(64),
    p_gym_id VARCHAR(64),
    p_payload JSONB
) RETURNS VARCHAR(64)
SET search_path = app, public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
    v_outbox_id VARCHAR(64);
BEGIN
    INSERT INTO public.migration_outbox (
        idempotency_key, event_type, entity_type, entity_id, gym_id, payload, status
    ) VALUES (
        p_idempotency_key, p_event_type, p_entity_type, p_entity_id, p_gym_id, p_payload, 'pending'
    )
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING id INTO v_outbox_id;

    RETURN v_outbox_id;
END;
$$;

-- 2. Atomic Worker Claiming Engine with Lease Expiration Recovery (SKIP LOCKED)
CREATE OR REPLACE FUNCTION app.claim_outbox_batch(
    p_worker_id VARCHAR(64),
    p_batch_size INTEGER DEFAULT 50,
    p_lease_seconds INTEGER DEFAULT 300
) RETURNS SETOF public.migration_outbox
SET search_path = app, public, pg_temp
LANGUAGE plpgsql AS $$
BEGIN
    RETURN QUERY
    WITH candidate_events AS (
        SELECT id
        FROM public.migration_outbox
        WHERE (status = 'pending' AND (next_retry_at IS NULL OR next_retry_at <= NOW()))
           OR (status = 'processing' AND lease_timeout_at < NOW()) -- Automatic lease recovery for crashed workers!
        ORDER BY created_at ASC
        LIMIT p_batch_size
        FOR UPDATE SKIP LOCKED
    )
    UPDATE public.migration_outbox o
    SET status = 'processing',
        locked_by = p_worker_id,
        locked_at = NOW(),
        lease_timeout_at = NOW() + (p_lease_seconds || ' seconds')::INTERVAL,
        retry_count = CASE WHEN o.status = 'processing' THEN o.retry_count + 1 ELSE o.retry_count END,
        updated_at = NOW()
    FROM candidate_events c
    WHERE o.id = c.id
    RETURNING o.*;
END;
$$;

-- 3. Atomic Event Completion
CREATE OR REPLACE FUNCTION app.complete_outbox_event(
    p_event_id VARCHAR(64),
    p_worker_id VARCHAR(64)
) RETURNS BOOLEAN
SET search_path = app, public, pg_temp
LANGUAGE plpgsql AS $$
BEGIN
    UPDATE public.migration_outbox
    SET status = 'completed',
        processed_at = NOW(),
        lease_timeout_at = NULL,
        locked_by = NULL,
        updated_at = NOW()
    WHERE id = p_event_id AND locked_by = p_worker_id;

    RETURN FOUND;
END;
$$;

-- 4. Atomic Failure Handling with Exponential Backoff and Dead-Letter Queue
CREATE OR REPLACE FUNCTION app.fail_outbox_event(
    p_event_id VARCHAR(64),
    p_worker_id VARCHAR(64),
    p_error TEXT,
    p_stack TEXT DEFAULT NULL
) RETURNS VARCHAR(32)
SET search_path = app, public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
    v_retries INTEGER;
    v_max_retries INTEGER;
    v_new_status VARCHAR(32);
    v_backoff_seconds INTEGER;
BEGIN
    SELECT retry_count + 1, max_retries INTO v_retries, v_max_retries
    FROM public.migration_outbox
    WHERE id = p_event_id AND locked_by = p_worker_id;

    IF NOT FOUND THEN
        RETURN 'not_found';
    END IF;

    IF v_retries >= v_max_retries THEN
        v_new_status := 'dead_letter';
    ELSE
        v_new_status := 'failed';
        -- Exponential backoff: 2^attempts * 10 seconds (10s, 20s, 40s, 80s, 160s)
        v_backoff_seconds := (POWER(2, v_retries) * 10)::INTEGER;
    END IF;

    UPDATE public.migration_outbox
    SET status = v_new_status,
        retry_count = v_retries,
        last_error = p_error,
        error_stack = p_stack,
        next_retry_at = CASE WHEN v_new_status = 'failed' THEN NOW() + (v_backoff_seconds || ' seconds')::INTERVAL ELSE NULL END,
        lease_timeout_at = NULL,
        locked_by = NULL,
        updated_at = NOW()
    WHERE id = p_event_id;

    RETURN v_new_status;
END;
$$;

-- 5. Retention Pruning Engine
CREATE OR REPLACE FUNCTION app.cleanup_outbox_events(
    p_retention_days INTEGER DEFAULT 14
) RETURNS INTEGER
SET search_path = app, public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
    v_deleted INTEGER;
BEGIN
    DELETE FROM public.migration_outbox
    WHERE status = 'completed'
      AND processed_at < NOW() - (p_retention_days || ' days')::INTERVAL;
    
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    RETURN v_deleted;
END;
$$;
```
"""

if "15.3 Complete Transactional Outbox Stored Procedures" not in part5_text:
    part5_text = part5_text.replace(
        "## 16. DISASTER RECOVERY, BACKUP & RESTORATION ARCHITECTURE",
        outbox_procedures_sql + "\n## 16. DISASTER RECOVERY, BACKUP & RESTORATION ARCHITECTURE"
    )

with open('scratch/final_report_part5.py', 'w', encoding='utf-8') as f:
    f.write(part5_text)
print("Updated scratch/final_report_part5.py successfully.")

print("All parts updated with consolidated fixes successfully.")

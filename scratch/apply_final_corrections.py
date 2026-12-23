# scratch/apply_final_corrections.py
import os
import re

print("Starting apply_final_corrections.py...")

# ============================================================================
# 1. UPDATE scratch/final_report_part1.py
# ============================================================================
with open('scratch/final_report_part1.py', 'r', encoding='utf-8') as f:
    part1_text = f.read()

# Replace mentions of 53 tables with 54 tables in executive text
part1_text = part1_text.replace("53 production tables", "54 production tables")
part1_text = part1_text.replace("53 relational tables", "54 relational tables")
part1_text = part1_text.replace("53 tables", "54 tables")
part1_text = part1_text.replace("23 facility-scoped tables", "31 facility-scoped tables")
part1_text = part1_text.replace("23 tables with RLS", "31 tables with RLS")
part1_text = part1_text.replace("92 Row-Level Security policies", "124 Row-Level Security policies")
part1_text = part1_text.replace("92 production SQL policies", "124 production SQL policies")
part1_text = part1_text.replace("92 RLS policies", "124 RLS policies")

# Add Table 54 to inventory if not present
if "migration_outbox" not in part1_text:
    old_end = '| **53** | `gym_design_templates` | Creative Studio | `id VARCHAR(64)` | **Yes** (`gym_id`) | `gymDesignTemplates` (7 rows) | Social media design templates, festival banners, typography, branding layouts. |'
    new_end = old_end + '\n| **54** | `migration_outbox` | Infrastructure & DR | `id VARCHAR(64)` | No (Internal Engine) | Disaster Recovery & Outbox | Transactional outbox for async disaster recovery, dual-write prevention, and replay. |'
    part1_text = part1_text.replace(old_end, new_end)

with open('scratch/final_report_part1.py', 'w', encoding='utf-8') as f:
    f.write(part1_text)
print("Updated scratch/final_report_part1.py successfully.")

# ============================================================================
# 2. UPDATE scratch/final_report_part3.py
# ============================================================================
with open('scratch/final_report_part3.py', 'r', encoding='utf-8') as f:
    part3_text = f.read()

part3_text = part3_text.replace("all 53 tables", "all 54 tables")
part3_text = part3_text.replace("23 Gym-Scoped Tables (92 Production Policies)", "31 Gym-Scoped Tables (124 Production Policies)")

# Add Role Provisioning block before helper functions if not present
role_provisioning_block = """-- ============================================================================
-- 6.0 DATABASE ROLE PROVISIONING & LEAST PRIVILEGE SPECIFICATION
-- ============================================================================
-- Safe idempotent creation of application connection role
DO $$ 
BEGIN 
    IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'shadow_app_user') THEN 
        CREATE ROLE shadow_app_user WITH LOGIN NOINHERIT; 
    END IF; 
END $$;

-- Schema usage and permissions
GRANT USAGE ON SCHEMA public, app TO shadow_app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO shadow_app_user;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO shadow_app_user;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO shadow_app_user;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO shadow_app_user;
"""

if "6.0 DATABASE ROLE PROVISIONING" not in part3_text:
    part3_text = part3_text.replace(
        "## 6. COMPLETE ROW-LEVEL SECURITY (RLS) POLICIES & SECURITY DEFINER FUNCTIONS",
        "## 6. COMPLETE ROW-LEVEL SECURITY (RLS) POLICIES & SECURITY DEFINER FUNCTIONS\n\n" + role_provisioning_block
    )

# Harden gym_plans SELECT policy (Fixes tenant leakage)
old_plans_policy = "CREATE POLICY policy_gym_plans_select ON gym_plans FOR SELECT USING (status = 'active' OR app.is_super_admin() OR owner_id = app.current_user_id() OR app.is_gym_member(id));"
# Look for exact existing policy for gym_plans:
part3_text = re.sub(
    r"CREATE POLICY policy_gym_plans_select ON gym_plans FOR SELECT USING \([^)]+\);",
    "CREATE POLICY policy_gym_plans_select ON gym_plans FOR SELECT USING (app.is_super_admin() OR app.has_gym_role(gym_id, 'gym_owner', 'manager') OR (is_active = TRUE AND gym_id = app.current_gym_id()));",
    part3_text
)

# Harden pt_packages SELECT policy (Fixes tenant leakage)
part3_text = re.sub(
    r"CREATE POLICY policy_pt_packages_select ON pt_packages FOR SELECT USING \([^)]+\);",
    "CREATE POLICY policy_pt_packages_select ON pt_packages FOR SELECT USING (app.is_super_admin() OR app.has_gym_role(gym_id, 'gym_owner', 'manager', 'trainer') OR (is_active = TRUE AND gym_id = app.current_gym_id()));",
    part3_text
)

# Add RLS policies for gym_design_templates and all 7 WhatsApp tables
additional_policies = """
-- 24. gym_design_templates
ALTER TABLE gym_design_templates ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_design_templates_select ON gym_design_templates FOR SELECT USING (app.is_super_admin() OR app.has_gym_role(gym_id, 'gym_owner', 'manager') OR (is_active = TRUE AND gym_id = app.current_gym_id()));
CREATE POLICY policy_design_templates_insert ON gym_design_templates FOR INSERT WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_design_templates_update ON gym_design_templates FOR UPDATE USING (app.has_gym_role(gym_id, 'gym_owner', 'manager')) WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_design_templates_delete ON gym_design_templates FOR DELETE USING (app.has_gym_role(gym_id, 'gym_owner'));

-- 25. whatsapp_integrations (Credentials Restricted to Gym Owner / Manager)
ALTER TABLE whatsapp_integrations ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_wa_integrations_select ON whatsapp_integrations FOR SELECT USING (app.is_super_admin() OR app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_wa_integrations_insert ON whatsapp_integrations FOR INSERT WITH CHECK (app.is_super_admin() OR app.has_gym_role(gym_id, 'gym_owner'));
CREATE POLICY policy_wa_integrations_update ON whatsapp_integrations FOR UPDATE USING (app.is_super_admin() OR app.has_gym_role(gym_id, 'gym_owner')) WITH CHECK (app.is_super_admin() OR app.has_gym_role(gym_id, 'gym_owner'));
CREATE POLICY policy_wa_integrations_delete ON whatsapp_integrations FOR DELETE USING (app.is_super_admin() OR app.has_gym_role(gym_id, 'gym_owner'));

-- 26. whatsapp_templates
ALTER TABLE whatsapp_templates ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_wa_templates_select ON whatsapp_templates FOR SELECT USING (app.is_super_admin() OR app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist'));
CREATE POLICY policy_wa_templates_insert ON whatsapp_templates FOR INSERT WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_wa_templates_update ON whatsapp_templates FOR UPDATE USING (app.has_gym_role(gym_id, 'gym_owner', 'manager')) WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_wa_templates_delete ON whatsapp_templates FOR DELETE USING (app.has_gym_role(gym_id, 'gym_owner'));

-- 27. whatsapp_campaigns
ALTER TABLE whatsapp_campaigns ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_wa_campaigns_select ON whatsapp_campaigns FOR SELECT USING (app.is_super_admin() OR app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_wa_campaigns_insert ON whatsapp_campaigns FOR INSERT WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_wa_campaigns_update ON whatsapp_campaigns FOR UPDATE USING (app.has_gym_role(gym_id, 'gym_owner', 'manager')) WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_wa_campaigns_delete ON whatsapp_campaigns FOR DELETE USING (app.has_gym_role(gym_id, 'gym_owner'));

-- 28. whatsapp_message_logs
ALTER TABLE whatsapp_message_logs ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_wa_logs_select ON whatsapp_message_logs FOR SELECT USING (app.is_super_admin() OR app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist'));
CREATE POLICY policy_wa_logs_insert ON whatsapp_message_logs FOR INSERT WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist'));
CREATE POLICY policy_wa_logs_update ON whatsapp_message_logs FOR UPDATE USING (app.has_gym_role(gym_id, 'gym_owner', 'manager')) WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_wa_logs_delete ON whatsapp_message_logs FOR DELETE USING (app.has_gym_role(gym_id, 'gym_owner'));

-- 29. whatsapp_automation_settings
ALTER TABLE whatsapp_automation_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_wa_automation_select ON whatsapp_automation_settings FOR SELECT USING (app.is_super_admin() OR app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_wa_automation_insert ON whatsapp_automation_settings FOR INSERT WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_wa_automation_update ON whatsapp_automation_settings FOR UPDATE USING (app.has_gym_role(gym_id, 'gym_owner', 'manager')) WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_wa_automation_delete ON whatsapp_automation_settings FOR DELETE USING (app.has_gym_role(gym_id, 'gym_owner'));

-- 30. whatsapp_consent_records
ALTER TABLE whatsapp_consent_records ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_wa_consent_select ON whatsapp_consent_records FOR SELECT USING (app.is_super_admin() OR app.has_gym_role(gym_id, 'gym_owner', 'manager') OR (user_id = app.current_user_id()));
CREATE POLICY policy_wa_consent_insert ON whatsapp_consent_records FOR INSERT WITH CHECK (app.is_super_admin() OR app.has_gym_role(gym_id, 'gym_owner', 'manager') OR (user_id = app.current_user_id()));
CREATE POLICY policy_wa_consent_update ON whatsapp_consent_records FOR UPDATE USING (app.has_gym_role(gym_id, 'gym_owner', 'manager') OR (user_id = app.current_user_id())) WITH CHECK (app.is_super_admin() OR app.has_gym_role(gym_id, 'gym_owner', 'manager') OR (user_id = app.current_user_id()));
CREATE POLICY policy_wa_consent_delete ON whatsapp_consent_records FOR DELETE USING (app.has_gym_role(gym_id, 'gym_owner'));

-- 31. whatsapp_consent_audit (APPEND-ONLY REGULATORY AUDIT LEDGER)
ALTER TABLE whatsapp_consent_audit ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_wa_audit_select ON whatsapp_consent_audit FOR SELECT USING (app.is_super_admin() OR app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_wa_audit_insert ON whatsapp_consent_audit FOR INSERT WITH CHECK (app.is_super_admin() OR app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_wa_audit_update ON whatsapp_consent_audit FOR UPDATE USING (app.is_super_admin()) WITH CHECK (app.is_super_admin());
CREATE POLICY policy_wa_audit_delete ON whatsapp_consent_audit FOR DELETE USING (app.is_super_admin());
"""

if "policy_wa_integrations_select" not in part3_text:
    target_str = "CREATE POLICY policy_competitions_delete ON gym_competitions FOR DELETE USING (app.has_gym_role(gym_id, 'gym_owner'));"
    part3_text = part3_text.replace(target_str, target_str + "\n" + additional_policies)

with open('scratch/final_report_part3.py', 'w', encoding='utf-8') as f:
    f.write(part3_text)
print("Updated scratch/final_report_part3.py successfully.")

# ============================================================================
# 3. UPDATE scratch/final_report_part4.py
# ============================================================================
with open('scratch/final_report_part4.py', 'r', encoding='utf-8') as f:
    part4_text = f.read()

part4_text = part4_text.replace("53-TABLE MIGRATION MAPPING", "54-TABLE MIGRATION MAPPING")

# Replace book_group_class with valid dollar-quoted SECURITY DEFINER function
corrected_book_group_class = """CREATE OR REPLACE FUNCTION app.book_group_class(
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
    -- 1. Validate booking payload structure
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
        IF p_guest_name IS NULL OR TRIM(p_guest_name) = '' OR p_guest_phone IS NULL OR TRIM(p_guest_phone) = '' THEN
            RAISE EXCEPTION 'Guest booking requires valid guest_name and guest_phone' USING ERRCODE = 'SH008';
        END IF;
    ELSE
        RAISE EXCEPTION 'Invalid booking_type: %', p_booking_type USING ERRCODE = 'SH009';
    END IF;

    -- 5. Lock class record with pessimistic row lock
    SELECT id, gym_id, capacity, booked_count, is_active
    INTO v_class
    FROM public.gym_group_classes
    WHERE id = p_class_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Class with ID % not found', p_class_id USING ERRCODE = 'SH004';
    END IF;

    -- 6. Verify class facility ownership
    IF v_class.gym_id != p_gym_id THEN
        RAISE EXCEPTION 'Class % does not belong to gym %', p_class_id, p_gym_id USING ERRCODE = 'SH005';
    END IF;

    -- 7. Verify class is active
    IF NOT v_class.is_active THEN
        RAISE EXCEPTION 'Class % is currently inactive', p_class_id USING ERRCODE = 'SH006';
    END IF;

    -- 8. Capacity check
    IF v_class.booked_count >= v_class.capacity THEN
        RAISE EXCEPTION 'Class is fully booked (% of % slots filled)', v_class.booked_count, v_class.capacity USING ERRCODE = 'SH001';
    END IF;

    -- 9. Check duplicate registered booking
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

    -- 10. Check duplicate guest booking
    IF p_booking_type = 'guest' THEN
        IF EXISTS (
            SELECT 1 FROM public.class_enrollments
            WHERE class_id = p_class_id 
              AND guest_phone = TRIM(p_guest_phone) 
              AND status IN ('confirmed', 'attended')
        ) THEN
            RAISE EXCEPTION 'Guest phone % already booked for this class session', p_guest_phone USING ERRCODE = 'SH003';
        END IF;
    END IF;

    -- 11. Insert enrollment record
    v_enrollment_id := gen_random_uuid()::text;
    INSERT INTO public.class_enrollments (
        id, gym_id, class_id, user_id, member_id, 
        guest_name, guest_phone, guest_email, booking_type, status, enrolled_at
    ) VALUES (
        v_enrollment_id, p_gym_id, p_class_id, p_user_id, p_member_id,
        TRIM(p_guest_name), TRIM(p_guest_phone), TRIM(p_guest_email), p_booking_type, 'confirmed', NOW()
    );

    -- 12. Increment booked count atomically inside lock
    -- (Allowed under SECURITY DEFINER without giving members direct UPDATE table privileges!)
    UPDATE public.gym_group_classes
    SET booked_count = booked_count + 1
    WHERE id = p_class_id;

    -- 13. Return confirmation payload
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

# Replace existing book_group_class
part4_text = re.sub(
    r"CREATE OR REPLACE FUNCTION app\.book_group_class\(.*?ALTER FUNCTION app\.book_group_class",
    corrected_book_group_class + "\n\nALTER FUNCTION app.book_group_class",
    part4_text,
    flags=re.DOTALL
)

# Replace claim_trainer_profile with valid dollar-quoted SECURITY DEFINER function + NULL email fix
corrected_claim_trainer_profile = """CREATE OR REPLACE FUNCTION app.claim_trainer_profile(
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

    -- 10. Safely handle user_gym_access without downgrading higher roles
    SELECT role INTO v_existing_role
    FROM public.user_gym_access
    WHERE user_id = v_caller_id AND gym_id = v_trainer.gym_id;

    IF FOUND THEN
        -- If user already holds gym_owner or manager role, PRESERVE IT!
        IF v_existing_role IN ('gym_owner', 'manager') THEN
            UPDATE public.user_gym_access
            SET status = 'active',
                updated_at = NOW()
            WHERE user_id = v_caller_id AND gym_id = v_trainer.gym_id;
        ELSE
            UPDATE public.user_gym_access
            SET role = 'trainer',
                status = 'active',
                updated_at = NOW()
            WHERE user_id = v_caller_id AND gym_id = v_trainer.gym_id;
        END IF;
    ELSE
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
        jsonb_build_object('profileId', p_profile_id, 'claimedAt', NOW(), 'preservedRole', v_existing_role)
    );

    RETURN jsonb_build_object(
        'success', TRUE,
        'profileId', p_profile_id,
        'trainerId', v_trainer.id,
        'gymId', v_trainer.gym_id,
        'userId', v_caller_id,
        'effectiveRole', COALESCE(v_existing_role, 'trainer')
    );
END;
$$;"""

part4_text = re.sub(
    r"CREATE OR REPLACE FUNCTION app\.claim_trainer_profile\(.*?ALTER FUNCTION app\.claim_trainer_profile",
    corrected_claim_trainer_profile + "\n\nALTER FUNCTION app.claim_trainer_profile",
    part4_text,
    flags=re.DOTALL
)

# Expand Mermaid ER Diagram to include all 54 tables
mermaid_additions = """
    %% DOMAIN 8: WORKOUTS & EXERCISES (COMPLETING 54 TABLES)
    users ||--o{ workout_programs : "authors"
    workout_programs ||--o{ exercises : "comprises"
    users ||--o{ platform_staff_roles : "assigned"
    payments ||--o{ webhook_events : "originates_from"
    gyms ||--o{ migration_outbox : "records_events_for"
"""

if "workout_programs ||--o{ exercises" not in part4_text:
    part4_text = part4_text.replace(
        '    whatsapp_campaigns ||--o{ whatsapp_message_logs : "dispatches"',
        '    whatsapp_campaigns ||--o{ whatsapp_message_logs : "dispatches"' + mermaid_additions
    )

with open('scratch/final_report_part4.py', 'w', encoding='utf-8') as f:
    f.write(part4_text)
print("Updated scratch/final_report_part4.py successfully.")

# ============================================================================
# 4. UPDATE scratch/final_report_part5.py
# ============================================================================
with open('scratch/final_report_part5.py', 'r', encoding='utf-8') as f:
    part5_text = f.read()

part5_text = part5_text.replace("53-table", "54-table")
part5_text = part5_text.replace("53 tables", "54 tables")
part5_text = part5_text.replace("53 production tables", "54 production tables")
part5_text = part5_text.replace("23 facility tables", "31 facility tables")
part5_text = part5_text.replace("23 tables with RLS", "31 tables with RLS")
part5_text = part5_text.replace("92 Row-Level Security policies", "124 Row-Level Security policies")
part5_text = part5_text.replace("92 RLS policies", "124 RLS policies")

with open('scratch/final_report_part5.py', 'w', encoding='utf-8') as f:
    f.write(part5_text)
print("Updated scratch/final_report_part5.py successfully.")

print("All parts updated successfully.")

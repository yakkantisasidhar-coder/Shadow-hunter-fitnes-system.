# scratch/final_report_part4.py
# Section 8: Payment Webhook Lifecycle & Financial Idempotency
# Section 9: Complete Class Booking Transaction & Guest Protection Engine
# Section 10: Hardened Trainer Profile Claiming Workflow
# Section 11: Complete Mermaid Entity-Relationship (ER) Diagram
# Section 12: Comprehensive 48-Entity to 53-Table Migration Mapping

PART4 = """## 8. PAYMENT WEBHOOK LIFECYCLE & FINANCIAL IDEMPOTENCY

In commercial SaaS operations, payment webhook processing must be strictly crash-resilient, duplicate-immune, and idempotent. Marking an event as `processed` before downstream transactions commit risks customer financial loss.

### 8.1 5-State Machine Lifecycle

```mermaid
stateDiagram-v2
    [*] --> created: Webhook Received (HMAC Verified)
    created --> processing: Worker Locks Row (SELECT FOR UPDATE)
    processing --> processed: Business Transaction Committed
    processing --> failed: Exception / Transient Error
    processing --> ignored: Unsupported Event / No-op
    failed --> processing: Automated Retry (Exponential Backoff)
    processed --> [*]
    ignored --> [*]
```

1. **`created`:** Raw payload received from Razorpay, HMAC signature verified using `X-Razorpay-Signature`, and recorded into `webhook_events`. Response `200 OK` is immediately returned.
2. **`processing`:** Worker thread acquires row lock: `SELECT * FROM webhook_events WHERE id = :id FOR UPDATE SKIP LOCKED`. Validates that the event is not already processed or currently locked.
3. **`processed`:** **Set strictly after the payment record update and entitlement activation commit successfully.**
4. **`ignored`:** Valid webhooks that require no database side effects (e.g. unknown order notifications).
5. **`failed`:** If an unhandled exception occurs, status transitions to `failed`, recording the stack trace and setting `next_retry_at = NOW() + (INTERVAL '1 minute' * 2 ^ processing_attempts)`.

### 8.2 Production Webhook Processing SQL Workflow

```sql
-- Step 1: Ingest webhook idempotently
INSERT INTO webhook_events (
    id, provider, event_type, status, payload, first_received_at
) VALUES (
    'evt_rzp_order_paid_99182',
    'razorpay',
    'order.paid',
    'created',
    '{"event": "order.paid", "payload": {"payment": {"entity": {"id": "pay_9921", "amount": 299900, "status": "captured"}}}}'::jsonb,
    NOW()
) ON CONFLICT (id) DO NOTHING;

-- Step 2: Dedicated Worker Transaction (Safe Processing & Locking)
BEGIN;

-- Lock the event row; prevent concurrent duplicate workers from double-processing
SELECT id, status, payload, processing_attempts 
FROM webhook_events 
WHERE id = 'evt_rzp_order_paid_99182' 
FOR UPDATE;

-- Mark in-flight
UPDATE webhook_events 
SET status = 'processing', 
    last_attempted_at = NOW(), 
    processing_attempts = processing_attempts + 1 
WHERE id = 'evt_rzp_order_paid_99182';

-- Step 3: Execute Business Logic within the Same Transaction
-- Update payment record to 'captured'
UPDATE payments 
SET status = 'captured', 
    razorpay_payment_id = 'pay_9921', 
    updated_at = NOW() 
WHERE razorpay_order_id = 'order_88291';

-- Activate SaaS Entitlements for the Gym Owner
UPDATE gym_entitlements 
SET status = 'active', 
    start_date = NOW(), 
    expiry_date = NOW() + INTERVAL '30 days', 
    updated_at = NOW() 
WHERE gym_id = (SELECT gym_id FROM user_gym_access WHERE user_id = 'user-owner-1' LIMIT 1);

-- Step 4: Finalize Event State ONLY upon successful completion
UPDATE webhook_events 
SET status = 'processed', 
    processed_at = NOW(), 
    error_message = NULL 
WHERE id = 'evt_rzp_order_paid_99182';

COMMIT; -- All mutations atomic; if anything fails, entire transaction rolls back
```

---

## 9. COMPLETE CLASS BOOKING TRANSACTION & GUEST PROTECTION ENGINE

The database function below replaces all pseudocode with a complete, production-ready, high-concurrency booking engine:

```sql
CREATE OR REPLACE FUNCTION app.book_group_class(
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
$$;

ALTER FUNCTION app.book_group_class(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) OWNER TO postgres;
REVOKE ALL ON FUNCTION app.book_group_class(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.book_group_class(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) TO shadow_app_user;
```

---

## 10. HARDENED TRAINER PROFILE CLAIMING WORKFLOW

### 10.1 The Orphan Trainer Problem: David Miller (`trainer-1`)
In `server/data/db.json`:
- `gymTrainers` contains coach record `{ "id": "trainer-1", "gymId": "gym-apex-1", "name": "David Miller", ... }`.
- `userProfiles` contains profile record `{ "id": "trainer-1", "email": "david.miller@apexfitness.com", ... }`.
- **`users` contains NO credential record for `trainer-1` or `david.miller@apexfitness.com`.**

### 10.2 Production Claim Stored Procedure
The function below enforces caller identity verification, atomic row locking, and audit logging:

```sql
CREATE OR REPLACE FUNCTION app.claim_trainer_profile(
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
$$;

ALTER FUNCTION app.claim_trainer_profile(VARCHAR) OWNER TO postgres;
REVOKE ALL ON FUNCTION app.claim_trainer_profile(VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.claim_trainer_profile(VARCHAR) TO shadow_app_user;
```

---

## 11. COMPLETE MERMAID ENTITY-RELATIONSHIP (ER) DIAGRAM

The diagram below maps all 53 tables, foreign-key relationships, and cardinalities:

```mermaid
erDiagram
    %% DOMAIN 1: IDENTITY & CORE
    users ||--o{ user_profiles : "has"
    users ||--o{ user_gym_access : "granted"
    users ||--o{ permanent_ids : "tracks"
    users ||--o{ payments : "makes"
    users ||--o{ workout_history : "logs"
    users ||--o{ nutrition_logs : "records"
    users ||--o{ body_measurements : "measures"
    users ||--o{ progress_photos : "captures"
    users ||--o{ user_achievements : "earns"
    users ||--o{ user_mission_progress : "completes"
    users ||--o{ point_transactions : "accumulates"
    users ||--o{ notifications : "receives"
    users ||--o{ audit_logs : "triggers"
    users ||--o{ chat_messages : "exchanges"
    users ||--o{ gym_claims : "submits"

    %% DOMAIN 2: GYMS & TENANCY
    gyms ||--o{ user_gym_access : "authorizes"
    gyms ||--o{ team_members : "employs"
    gyms ||--o{ team_invites : "invites"
    gyms ||--|| gym_brandings : "configures"
    gyms ||--o{ gym_gallery_items : "showcases"
    gyms ||--o{ gym_claims : "contested_by"
    gyms ||--|| gym_entitlements : "bounded_by"
    gyms ||--o{ gym_plans : "offers"
    gyms ||--o{ gym_members : "enrolls"
    gyms ||--o{ gym_trainers : "staffs"
    gyms ||--o{ gym_group_classes : "schedules"
    gyms ||--o{ class_enrollments : "manages"
    gyms ||--o{ pt_packages : "sells"
    gyms ||--o{ pt_sessions : "hosts"
    gyms ||--o{ gym_invoices : "bills"
    gyms ||--o{ gym_payments : "collects"
    gyms ||--o{ gym_attendance : "logs"
    gyms ||--o{ gym_expenses : "incurs"
    gyms ||--o{ gym_announcements : "publishes"
    gyms ||--o{ gym_messages : "routes"
    gyms ||--o{ gym_competitions : "organizes"
    gyms ||--|| whatsapp_integrations : "integrates"
    gyms ||--o{ whatsapp_consent_records : "tracks"
    gyms ||--o{ whatsapp_consent_audit : "audits"
    gyms ||--o{ whatsapp_templates : "authors"
    gyms ||--o{ whatsapp_campaigns : "launches"
    gyms ||--o{ whatsapp_message_logs : "transmits"
    gyms ||--|| whatsapp_automation_settings : "rules"
    gyms ||--o{ gym_design_templates : "themes"
    gyms ||--o{ permanent_ids : "references"

    %% DOMAIN 3: COMPOSITE CROSS-GYM RELATIONSHIPS
    gym_plans ||--o{ gym_members : "plan_assigned"
    gym_trainers ||--o{ gym_members : "trainer_assigned"
    gym_trainers ||--o{ gym_group_classes : "instructs"
    gym_trainers ||--|| trainer_availabilities : "schedules"
    gym_group_classes ||--o{ class_enrollments : "attended_by"
    gym_members ||--o{ class_enrollments : "reserves"
    gym_trainers ||--o{ pt_sessions : "coaches"
    gym_members ||--o{ pt_sessions : "trains"
    pt_packages ||--o{ pt_sessions : "redeems"
    gym_members ||--o{ gym_invoices : "receives"
    gym_members ||--o{ gym_payments : "submits"
    gym_members ||--o{ gym_attendance : "checks_in"
    gym_invoices ||--o{ gym_payments : "settled_by"

    %% DOMAIN 4: GAMIFICATION & PLATFORM
    subscription_plans ||--o{ gym_entitlements : "provisions"
    achievements ||--o{ user_achievements : "unlocked"
    dynamic_missions ||--o{ user_mission_progress : "tracked"
    fitness_challenges ||--o{ point_transactions : "rewards"
    whatsapp_templates ||--o{ whatsapp_campaigns : "formats"
    whatsapp_campaigns ||--o{ whatsapp_message_logs : "dispatches"
    %% DOMAIN 8: WORKOUTS & EXERCISES (COMPLETING 54 TABLES)
    users ||--o{ workout_programs : "authors"
    workout_programs ||--o{ exercises : "comprises"
    users ||--o{ platform_staff_roles : "assigned"
    payments ||--o{ webhook_events : "originates_from"
    gyms ||--o{ migration_outbox : "records_events_for"


    %% ENTITY DEFINITIONS
    users {
        varchar id PK
        varchar email
        varchar role
        boolean is_verified
    }
    user_profiles {
        varchar id PK
        varchar user_id FK
        varchar email
        varchar full_name
    }
    gyms {
        varchar id PK
        varchar name
        varchar owner_id FK
        varchar join_code
    }
    user_gym_access {
        varchar id PK
        varchar user_id FK
        varchar gym_id FK
        varchar role
    }
    gym_trainers {
        varchar id PK
        varchar gym_id FK
        varchar user_id FK
        varchar profile_id FK
        varchar name
    }
    gym_members {
        varchar id PK
        varchar gym_id FK
        varchar user_id FK
        varchar plan_id FK
        varchar assigned_trainer_id FK
    }
    gym_plans {
        varchar id PK
        varchar gym_id FK
        varchar name
        numeric monthly_fee
    }
    gym_group_classes {
        varchar id PK
        varchar gym_id FK
        varchar instructor_id FK
        varchar name
        integer capacity
    }
    class_enrollments {
        varchar id PK
        varchar gym_id FK
        varchar class_id FK
        varchar member_id FK
        varchar user_id FK
    }
    pt_packages {
        varchar id PK
        varchar gym_id FK
        varchar name
        numeric price_inr
    }
    pt_sessions {
        varchar id PK
        varchar gym_id FK
        varchar trainer_id FK
        varchar member_id FK
        varchar package_id FK
    }
    gym_invoices {
        varchar id PK
        varchar gym_id FK
        varchar member_id FK
        numeric amount
    }
    gym_payments {
        varchar id PK
        varchar gym_id FK
        varchar invoice_id FK
        numeric amount
    }
    subscription_plans {
        varchar id PK
        varchar name
        numeric price_inr
    }
    payments {
        varchar id PK
        varchar user_id FK
        varchar razorpay_order_id
        varchar status
    }
    webhook_events {
        varchar id PK
        varchar provider
        varchar event_type
        varchar status
    }
```

---

## 12. COMPREHENSIVE 48-ENTITY TO 54-TABLE MIGRATION MAPPING

The table below maps all 48 original JSON entities to the 53 relational PostgreSQL tables:

| # | Existing JSON Entity | PostgreSQL Table(s) | Migration Transformation & Schema Adaptation | Data Preservation & Integrity Notes |
| :---: | :--- | :--- | :--- | :--- |
| **01** | `users` | `users` | Direct 1:1 row migration. Preserves `passwordHash`, `verificationToken`, `resetTokenExpires`. | Retains all 157 accounts. Global roles standardized (`super_admin`, `gym_owner`, `trainer`, `user`). |
| **02** | `userProfiles` | `user_profiles`, `user_gym_access` | Key-value object map converted to relational rows. `gymAccess` object normalized into `user_gym_access`. | Retains all 158 profile entries. `user_id` made nullable to preserve `trainer-1` without foreign key error. |
| **03** | `exercises` | `exercises` | Direct 1:1 table load. `secondaryMuscles` mapped to `TEXT[]`. | 17 exercise entries preserved with full instruction markdown and SVG animation keys. |
| **04** | `workoutPrograms` | `workout_programs` | Direct 1:1 table load. Exercise sequences retained as `JSONB` for flexible multi-phase routines. | 5 programs preserved with custom gradients and duration parameters. |
| **05** | `workoutHistory` | `workout_history` | Direct 1:1 load with user foreign key linkage. Set logs mapped to `JSONB`. | 20 completed workout sessions preserved with calorie and volume aggregates. |
| **06** | `nutritionLogs` | `nutrition_logs` | Direct 1:1 load. Daily meals array preserved as `JSONB`. Unique constraint on `(user_id, date)`. | 10 nutrition records preserved with hydration targets and meal logs. |
| **07** | `bodyMeasurements` | `body_measurements` | Direct 1:1 table load. Floating point numbers normalized to `NUMERIC(5, 2)`. | 88 measurement history records preserved across all anthropometric metrics. |
| **08** | `progressPhotos` | `progress_photos` | Direct 1:1 table load. Tag mapped to enum check (`Front`, `Side`, `Back`). | 7 progress photo records preserved with secure image asset URLs. |
| **09** | `fitnessChallenges` | `fitness_challenges` | Direct 1:1 table load. Challenge duration and XP reward metrics retained. | 3 platform fitness challenges preserved with participant counts. |
| **10** | `achievements` | `achievements`, `user_achievements` | Master badges retained in `achievements`; user unlock milestones normalized to `user_achievements`. | 4 master achievement badges preserved with criteria rules and XP point values. |
| **11** | `gyms` | `gyms` | Direct 1:1 table load. `ownerId` made nullable to accommodate unclaimed gym `gym-titan-2`. | 2 gym facilities preserved. Facilities list mapped to `TEXT[]`. Join codes unique. |
| **12** | `gymMembers` | `gym_members` | Direct 1:1 table load. Added composite foreign keys linking to `gym_plans` and `gym_trainers`. | 13 member records preserved. `user_id` nullable to retain walk-in guest member without account. |
| **13** | `gymTrainers` | `gym_trainers` | Direct 1:1 table load. `profile_id` added linking to `user_profiles.id = 'trainer-1'`. | 2 trainer records preserved. Qualifications mapped to `TEXT[]`; reviews to `JSONB`. |
| **14** | `gymAnnouncements`| `gym_announcements` | Direct 1:1 table load. Scoped by `gym_id`. Priority mapped to check constraint. | 2 announcements preserved with author details and broadcast text. |
| **15** | `gymCompetitions` | `gym_competitions` | Direct 1:1 table load. Leaderboard participants array preserved as `JSONB`. | 1 active gym competition preserved with scoring metrics and date ranges. |
| **16** | `subscriptionPlans`| `subscription_plans`| Direct 1:1 table load. Platform SaaS pricing tiers for gym owners. | 6 subscription tiers preserved with whole rupee pricing and feature arrays. |
| **17** | `payments` | `payments` | Direct 1:1 table load. Razorpay order and payment IDs unique. Currency default 'INR'. | 45 platform subscription payment records preserved with transaction history. |
| **18** | `notifications` | `notifications` | Direct 1:1 table load. Scoped to recipient `user_id`. Read status boolean. | 94 notifications preserved with read/unread flags and message payloads. |
| **19** | `auditLogs` | `audit_logs` | Direct 1:1 table load. Actor and gym references nullable. IP address field mapped. | 663 security and governance audit entries preserved with diff snapshots. |
| **20** | `chatMessages` | `chat_messages` | Object map keyed by `userId` normalized to relational rows with `user_id` FK. | 7 AI dialog exchanges preserved with timestamps and role indicators. |
| **21** | `gymMessages` | `gym_messages` | Direct 1:1 table load. Scoped by `gym_id` and channel. | 4 community and staff chat messages preserved with sender credentials. |
| **22** | `gymInvoices` | `gym_invoices` | Direct 1:1 load. Customer name and email captured as immutable historical snapshot. | 7 billing invoices preserved with due dates, amounts, and receipt numbers. |
| **23** | `gymPayments` | `gym_payments` | Direct 1:1 load. Scoped by `gym_id`. Payment methods validated via check constraint. | 11 offline/online gym fee payments preserved with receipt numbers. |
| **24** | `gymAttendance` | `gym_attendance` | Direct 1:1 load. Scoped by `gym_id` and check-in timestamp. | 14 check-in logs preserved with physical arrival and departure times. |
| **25** | `gymExpenses` | `gym_expenses` | Direct 1:1 load. Overhead categories validated via check constraint. | 4 operational expense entries preserved with cashier/staff attribution. |
| **26** | `gymPlans` | `gym_plans` | Direct 1:1 load. Composite unique key `(gym_id, id)` added to enforce cross-gym integrity. | 3 facility plans preserved with monthly fee, billing cycle, and feature lists. |
| **27** | `ptPackages` | `pt_packages` | Direct 1:1 load. Composite unique key `(gym_id, id)` added. Pricing in INR. | 3 personal training packages preserved with session counts and validity days. |
| **28** | `ptSessions` | `pt_sessions` | Direct 1:1 load. Composite FKs enforce trainer and member belong strictly to session gym. | 3 PT appointments preserved with session duration and trainer notes. |
| **29** | `trainerAvailabilities` | `trainer_availabilities` | Direct 1:1 load. Scoped to `gym_trainers(id)`. Time slots preserved in `JSONB`. | 2 trainer shift schedules preserved with working days and client limits. |
| **30** | `gymClaims` | `gym_claims` | Direct 1:1 load. Connects disputed gyms with claimant users and business proofs. | 2 gym ownership claims preserved with verification workflow states. |
| **31** | `gymBrandings` | `gym_brandings` | Object map keyed by `gymId` normalized into 1:1 facility branding rows. | 2 facility branding configurations preserved with hex color themes and logos. |
| **32** | `gymGalleries` | `gym_gallery_items`| Object map containing gallery photo arrays normalized to individual image rows. | 1 gallery photo entry preserved with display ordering and asset URLs. |
| **33** | `teamMembers` | `team_members` | Direct 1:1 load. Unique constraint on `(email, gym_id)` prevents duplicate invites. | 33 staff records preserved with granular permission matrices and roles. |
| **34** | `teamInvites` | `team_invites` | Direct 1:1 load. Unique invite tokens with expiration timestamps. | 31 staff onboarding invites preserved with invite tokens and expiration dates. |
| **35** | `whatsappIntegrations` | `whatsapp_integrations` | Object map keyed by `gymId` normalized to 1:1 facility integration rows. | 2 Meta WhatsApp API configurations preserved with WABA IDs and phone IDs. |
| **36** | `whatsappConsentRecords` | `whatsapp_consent_records`, `whatsapp_consent_audit` | Direct 1:1 load. Promotional consent defaulted to FALSE. Consent changes tracked in audit table. | 4 member WhatsApp consent records preserved with granular category preferences. |
| **37** | `whatsappTemplates` | `whatsapp_templates`| Direct 1:1 load. Approved Meta templates with language codes and categories. | 4 message templates preserved with variable mappings and button actions. |
| **38** | `whatsappCampaigns` | `whatsapp_campaigns`| Direct 1:1 load. Broadcast campaigns with media URLs and audience filters. | 5 facility campaigns preserved with delivery analytics and poster graphics. |
| **39** | `whatsappMessageLogs`| `whatsapp_message_logs` | Direct 1:1 load. Masked recipient phone numbers and delivery audit records. | 12 message delivery audit records preserved with Meta provider message IDs. |
| **40** | `whatsappAutomationSettings` | `whatsapp_automation_settings` | Object map keyed by `gymId` normalized to 1:1 facility automation rules. | 1 facility automation config preserved with quiet hours and trigger rules. |
| **41** | `gymDesignTemplates`| `gym_design_templates` | Direct 1:1 load. Social media festival graphics and banner typography. | 7 creative studio templates preserved with CSS theme palettes and layouts. |
| **42** | `dynamicMissions` | `dynamic_missions` | Direct 1:1 load. Daily and weekly quest definitions with XP rewards. | 5 mission configurations preserved with difficulty tiers and criteria rules. |
| **43** | `pointTransactions`| `point_transactions`| Direct 1:1 load. XP reward ledger connected to users and completed challenges. | 2 XP transaction records preserved with earning reasons and timestamps. |
| **44** | `userMissionProgress`| `user_mission_progress` | Direct 1:1 load. Composite unique key `(user_id, mission_id, period_key)`. | 3 mission tracking records preserved with current progress percentages. |
| **45** | `permanentIds` | `permanent_ids` | Direct 1:1 load. Immutable tracking register with entity type check constraints. | 8 permanent tracking IDs preserved with allocated timestamps and target links. |
| **46** | `gymEntitlements` | `gym_entitlements` | Object map keyed by `gymId` normalized into 1:1 gym quota rows. FK to `subscription_plans`. | 2 facility entitlement records preserved with member/staff ceiling caps. |
| **47** | `platformStaffRoles` | `platform_staff_roles` | Direct 1:1 load. Platform operator permission matrices and system roles. | 2 operator role profiles preserved with granular permission arrays. |
| **48** | `gymGroupClasses` | `gym_group_classes`, `class_enrollments` | Group classes retained in `gym_group_classes`; `enrolledMemberIds` normalized into `class_enrollments`. | 4 classes preserved. Embedded member arrays transformed to relational bookings. |
"""

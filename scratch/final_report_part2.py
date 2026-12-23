# scratch/final_report_part2.py
# Section 4: Full DDL for All 53 Tables with Corrected Composite FK Deletion Rules

PART2 = """## 4. FULL PRODUCTION DDL FOR ALL 54 TABLES

The DDL below defines all 53 PostgreSQL tables required for SHADOW HUNTER FITNESS SYSTEM on Supabase PostgreSQL. All primary keys default to `VARCHAR(64)` matching the existing legacy identifier format, generated with `gen_random_uuid()::text` for new records.

```sql
-- ============================================================================
-- EXTENSIONS & HELPER SCHEMAS
-- ============================================================================
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE SCHEMA IF NOT EXISTS app;

-- ============================================================================
-- DOMAIN 1: IDENTITY, AUTHENTICATION & ACCESS CONTROL
-- ============================================================================

-- 01. users (Platform Authentication & Credentials)
CREATE TABLE IF NOT EXISTS users (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    email VARCHAR(255) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role VARCHAR(32) NOT NULL DEFAULT 'user' CHECK (role IN ('super_admin', 'gym_owner', 'trainer', 'user')),
    is_verified BOOLEAN NOT NULL DEFAULT FALSE,
    verification_token VARCHAR(255),
    reset_token VARCHAR(255),
    reset_token_expires TIMESTAMPTZ,
    firebase_uid VARCHAR(128),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_users_email UNIQUE (email)
);
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
CREATE INDEX IF NOT EXISTS idx_users_firebase_uid ON users(firebase_uid);

-- 02. user_profiles (Display Profile & Gamification Stats)
-- NOTE: user_id is NULLABLE to safely support orphan/unclaimed trainer profiles (e.g. trainer-1)
CREATE TABLE IF NOT EXISTS user_profiles (
    id VARCHAR(64) PRIMARY KEY, -- matches legacy user profile ID (or user_id)
    user_id VARCHAR(64) REFERENCES users(id) ON DELETE CASCADE,
    email VARCHAR(255),
    full_name VARCHAR(128) NOT NULL,
    role VARCHAR(32) NOT NULL DEFAULT 'gym_member',
    sub_roles TEXT[] DEFAULT '{}',
    subscription_tier VARCHAR(32) NOT NULL DEFAULT 'free',
    custom_avatar_url TEXT,
    public_profile_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    public_display_name VARCHAR(128),
    public_bio TEXT,
    privacy_settings JSONB NOT NULL DEFAULT '{"showBio": true, "showBadges": true, "showChallenges": true, "showConsistency": true, "showRankings": true}',
    district_rank INTEGER,
    state_rank INTEGER,
    national_rank INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_user_profiles_user_id UNIQUE (user_id)
);
CREATE INDEX IF NOT EXISTS idx_user_profiles_user_id ON user_profiles(user_id);
CREATE INDEX IF NOT EXISTS idx_user_profiles_email ON user_profiles(email);

-- 03. permanent_ids (Global Entity Identifier Register)
CREATE TABLE IF NOT EXISTS permanent_ids (
    id VARCHAR(64) PRIMARY KEY,
    entity_type VARCHAR(32) NOT NULL CHECK (entity_type IN ('user', 'gym', 'gym_member', 'gym_trainer', 'gym_class', 'gym_plan', 'global_exercise')),
    target_user_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
    target_gym_id VARCHAR(64), -- FK to gyms(id) added after gyms table creation
    allocated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    notes TEXT
);
CREATE INDEX IF NOT EXISTS idx_perm_ids_entity ON permanent_ids(entity_type);
CREATE INDEX IF NOT EXISTS idx_perm_ids_user ON permanent_ids(target_user_id);

-- 04. platform_staff_roles (Internal Platform Operator Role Catalog)
CREATE TABLE IF NOT EXISTS platform_staff_roles (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    name VARCHAR(64) NOT NULL UNIQUE,
    description TEXT,
    permissions TEXT[] NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- DOMAIN 2: GYM CORE & FACILITY MANAGEMENT
-- ============================================================================

-- 05. gyms (Root Multi-Tenant Facility Record)
CREATE TABLE IF NOT EXISTS gyms (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    name VARCHAR(255) NOT NULL,
    owner_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL, -- Nullable for unclaimed gyms
    owner_email VARCHAR(255),
    owner_name VARCHAR(128),
    address TEXT NOT NULL,
    city VARCHAR(64) NOT NULL,
    phone VARCHAR(32) NOT NULL,
    join_code VARCHAR(16) NOT NULL UNIQUE,
    capacity INTEGER NOT NULL DEFAULT 100,
    member_count INTEGER NOT NULL DEFAULT 0,
    facilities TEXT[] DEFAULT '{}',
    status VARCHAR(32) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'pending_approval', 'deactivated')),
    claim_status VARCHAR(32) NOT NULL DEFAULT 'unclaimed' CHECK (claim_status IN ('unclaimed', 'pending', 'claimed', 'disputed')),
    verification_status VARCHAR(32) NOT NULL DEFAULT 'pending' CHECK (verification_status IN ('pending', 'verified', 'rejected', 'pending_owner_claim')),
    logo_url TEXT,
    cover_image_url TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_gyms_owner_id ON gyms(owner_id);
CREATE INDEX IF NOT EXISTS idx_gyms_join_code ON gyms(join_code);
CREATE INDEX IF NOT EXISTS idx_gyms_city ON gyms(city);

-- Add permanent_ids FK to gyms
ALTER TABLE permanent_ids ADD CONSTRAINT fk_permanent_ids_gym FOREIGN KEY (target_gym_id) REFERENCES gyms(id) ON DELETE SET NULL;

-- 06. user_gym_access (Facility-Scoped Authorization & Roles)
CREATE TABLE IF NOT EXISTS user_gym_access (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    gym_id VARCHAR(64) NOT NULL REFERENCES gyms(id) ON DELETE CASCADE,
    role VARCHAR(32) NOT NULL CHECK (role IN ('gym_owner', 'manager', 'trainer', 'gym_member')),
    status VARCHAR(32) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'suspended', 'revoked')),
    permissions JSONB NOT NULL DEFAULT '{}',
    assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_user_gym_access UNIQUE (user_id, gym_id)
);
CREATE INDEX IF NOT EXISTS idx_uga_user_id ON user_gym_access(user_id);
CREATE INDEX IF NOT EXISTS idx_uga_gym_id ON user_gym_access(gym_id);
CREATE INDEX IF NOT EXISTS idx_uga_role ON user_gym_access(gym_id, role);

-- 07. team_members (Staff Account Registry)
CREATE TABLE IF NOT EXISTS team_members (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    user_id VARCHAR(64) REFERENCES users(id) ON DELETE CASCADE,
    gym_id VARCHAR(64) NOT NULL REFERENCES gyms(id) ON DELETE CASCADE,
    email VARCHAR(255) NOT NULL,
    full_name VARCHAR(128) NOT NULL,
    role VARCHAR(32) NOT NULL CHECK (role IN ('manager', 'trainer', 'receptionist', 'support')),
    status VARCHAR(32) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'invited', 'suspended')),
    permissions JSONB NOT NULL DEFAULT '{}',
    invited_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    invited_by VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
    accepted_at TIMESTAMPTZ,
    CONSTRAINT uq_team_members_email_gym UNIQUE (email, gym_id)
);
CREATE INDEX IF NOT EXISTS idx_team_members_gym ON team_members(gym_id);

-- 08. team_invites (Pending Staff Onboarding Invitations)
CREATE TABLE IF NOT EXISTS team_invites (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    gym_id VARCHAR(64) NOT NULL REFERENCES gyms(id) ON DELETE CASCADE,
    email VARCHAR(255) NOT NULL,
    role VARCHAR(32) NOT NULL CHECK (role IN ('manager', 'trainer', 'receptionist', 'support')),
    permissions JSONB NOT NULL DEFAULT '{}',
    invite_token VARCHAR(255) NOT NULL UNIQUE,
    status VARCHAR(32) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'expired', 'revoked')),
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_team_invites_gym ON team_invites(gym_id);
CREATE INDEX IF NOT EXISTS idx_team_invites_token ON team_invites(invite_token);

-- 09. gym_brandings (Facility White-Label Branding)
CREATE TABLE IF NOT EXISTS gym_brandings (
    gym_id VARCHAR(64) PRIMARY KEY REFERENCES gyms(id) ON DELETE CASCADE,
    gym_name VARCHAR(255) NOT NULL,
    primary_color VARCHAR(16) NOT NULL DEFAULT '#6366F1',
    secondary_color VARCHAR(16) NOT NULL DEFAULT '#4F46E5',
    logo_url TEXT,
    cover_image_url TEXT,
    tagline VARCHAR(255),
    custom_domain VARCHAR(255),
    white_label_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 10. gym_gallery_items (Media Gallery Items)
CREATE TABLE IF NOT EXISTS gym_gallery_items (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    gym_id VARCHAR(64) NOT NULL REFERENCES gyms(id) ON DELETE CASCADE,
    image_url TEXT NOT NULL,
    caption VARCHAR(255),
    display_order INTEGER NOT NULL DEFAULT 0,
    uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_gym_gallery_gym ON gym_gallery_items(gym_id);

-- 11. gym_claims (Facility Ownership Claim Workflows)
CREATE TABLE IF NOT EXISTS gym_claims (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    gym_id VARCHAR(64) NOT NULL REFERENCES gyms(id) ON DELETE CASCADE,
    gym_name VARCHAR(255) NOT NULL,
    claimant_user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    claimant_name VARCHAR(128) NOT NULL,
    claimant_email VARCHAR(255) NOT NULL,
    business_registration_number VARCHAR(64) NOT NULL,
    proof_document_url TEXT NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'under_review', 'approved', 'rejected')),
    submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    reviewed_at TIMESTAMPTZ,
    reviewed_by VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
    rejection_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_gym_claims_gym ON gym_claims(gym_id);

-- 28. subscription_plans (Defined early for gym_entitlements reference)
CREATE TABLE IF NOT EXISTS subscription_plans (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    name VARCHAR(64) NOT NULL,
    type VARCHAR(32) NOT NULL CHECK (type IN ('monthly', 'quarterly', 'annual')),
    billing_cycle VARCHAR(32) NOT NULL,
    price_inr NUMERIC(10, 2) NOT NULL,
    original_price_inr NUMERIC(10, 2),
    discount_percentage INTEGER DEFAULT 0,
    features TEXT[] NOT NULL DEFAULT '{}',
    popular BOOLEAN NOT NULL DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 12. gym_entitlements (SaaS Subscription Tier Limits & Features)
CREATE TABLE IF NOT EXISTS gym_entitlements (
    gym_id VARCHAR(64) PRIMARY KEY REFERENCES gyms(id) ON DELETE CASCADE,
    plan_id VARCHAR(64) NOT NULL REFERENCES subscription_plans(id) ON DELETE RESTRICT,
    plan_name VARCHAR(64) NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'past_due', 'canceled', 'trialing')),
    start_date TIMESTAMPTZ NOT NULL,
    expiry_date TIMESTAMPTZ NOT NULL,
    max_members INTEGER NOT NULL DEFAULT 50,
    max_staff INTEGER NOT NULL DEFAULT 5,
    current_members INTEGER NOT NULL DEFAULT 0,
    current_staff INTEGER NOT NULL DEFAULT 0,
    enabled_features TEXT[] NOT NULL DEFAULT '{}',
    notes TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_by VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_gym_entitlements_plan ON gym_entitlements(plan_id);

-- 13. gym_plans (Gym Membership Plans for Members)
CREATE TABLE IF NOT EXISTS gym_plans (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    gym_id VARCHAR(64) NOT NULL REFERENCES gyms(id) ON DELETE CASCADE,
    name VARCHAR(128) NOT NULL,
    monthly_fee NUMERIC(10, 2) NOT NULL,
    billing_cycle VARCHAR(32) NOT NULL DEFAULT 'monthly' CHECK (billing_cycle IN ('monthly', 'quarterly', 'half_yearly', 'annual')),
    duration_months INTEGER NOT NULL DEFAULT 1,
    features TEXT[] NOT NULL DEFAULT '{}',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_gym_plans_gym_id UNIQUE (gym_id, id) -- Required for composite FK
);
CREATE INDEX IF NOT EXISTS idx_gym_plans_gym ON gym_plans(gym_id);

-- ============================================================================
-- DOMAIN 3: GYM MEMBERS, TRAINERS & SHIFTS
-- ============================================================================

-- 15. gym_trainers (Defined before gym_members to allow trainer assignment FK)
CREATE TABLE IF NOT EXISTS gym_trainers (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    gym_id VARCHAR(64) NOT NULL REFERENCES gyms(id) ON DELETE CASCADE,
    user_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL, -- Nullable for orphan coach profiles
    profile_id VARCHAR(64) REFERENCES user_profiles(id) ON DELETE SET NULL, -- Links to David Miller user_profiles row
    name VARCHAR(128) NOT NULL,
    email VARCHAR(255) NOT NULL,
    specialty VARCHAR(128) NOT NULL,
    experience_years INTEGER NOT NULL DEFAULT 0,
    bio TEXT,
    assigned_clients_count INTEGER NOT NULL DEFAULT 0,
    profile_photo_url TEXT,
    qualifications TEXT[] DEFAULT '{}',
    certifications JSONB DEFAULT '[]',
    specializations TEXT[] DEFAULT '{}',
    associated_gyms JSONB DEFAULT '[]',
    district_rank INTEGER,
    state_rank INTEGER,
    national_rank INTEGER,
    average_rating NUMERIC(3, 2) DEFAULT 0.00,
    review_count INTEGER DEFAULT 0,
    rating_breakdown JSONB DEFAULT '{"1": 0, "2": 0, "3": 0, "4": 0, "5": 0}',
    achievements TEXT[] DEFAULT '{}',
    public_contact JSONB DEFAULT '{"email": "", "phone": "", "showContact": false}',
    approved_reviews JSONB DEFAULT '[]',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_gym_trainers_gym_id UNIQUE (gym_id, id) -- Required for composite FK
);
CREATE INDEX IF NOT EXISTS idx_gym_trainers_gym ON gym_trainers(gym_id);
CREATE INDEX IF NOT EXISTS idx_gym_trainers_user ON gym_trainers(user_id);

-- 16. trainer_availabilities (Trainer Working Hours & Client Capacity)
CREATE TABLE IF NOT EXISTS trainer_availabilities (
    trainer_id VARCHAR(64) PRIMARY KEY REFERENCES gym_trainers(id) ON DELETE CASCADE,
    gym_id VARCHAR(64) NOT NULL REFERENCES gyms(id) ON DELETE CASCADE,
    working_days TEXT[] NOT NULL DEFAULT '{}',
    time_slots JSONB NOT NULL DEFAULT '[]',
    max_clients INTEGER NOT NULL DEFAULT 20,
    active_clients INTEGER NOT NULL DEFAULT 0,
    rating NUMERIC(3, 2) DEFAULT 0.00,
    completed_sessions INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_trainer_avail_gym ON trainer_availabilities(gym_id);

-- 14. gym_members (Active Gym Memberships)
CREATE TABLE IF NOT EXISTS gym_members (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    gym_id VARCHAR(64) NOT NULL REFERENCES gyms(id) ON DELETE CASCADE,
    user_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL, -- Nullable for walk-in guest members
    user_name VARCHAR(128) NOT NULL,
    user_email VARCHAR(255) NOT NULL,
    phone VARCHAR(32),
    status VARCHAR(32) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'frozen', 'cancelled', 'pending')),
    plan_id VARCHAR(64),
    plan_name VARCHAR(128),
    monthly_fee NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
    start_date TIMESTAMPTZ NOT NULL,
    expiry_date TIMESTAMPTZ NOT NULL,
    workouts_completed INTEGER NOT NULL DEFAULT 0,
    outstanding_balance NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
    member_category VARCHAR(32) DEFAULT 'general',
    active_services TEXT[] DEFAULT '{}',
    service_details JSONB DEFAULT '{}',
    assigned_trainer_id VARCHAR(64),
    whatsapp_consent BOOLEAN NOT NULL DEFAULT FALSE,
    whatsapp_opt_out BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_gym_members_gym_id UNIQUE (gym_id, id), -- Required for composite FK
    -- RESTRICT deletion prevents deleting active plan or trainer while assigned to member:
    CONSTRAINT fk_gym_members_plan FOREIGN KEY (gym_id, plan_id) REFERENCES gym_plans(gym_id, id) ON DELETE RESTRICT,
    CONSTRAINT fk_gym_members_trainer FOREIGN KEY (gym_id, assigned_trainer_id) REFERENCES gym_trainers(gym_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_gym_members_gym ON gym_members(gym_id);
CREATE INDEX IF NOT EXISTS idx_gym_members_user ON gym_members(user_id);
CREATE INDEX IF NOT EXISTS idx_gym_members_status ON gym_members(gym_id, status);

-- ============================================================================
-- DOMAIN 4: CLASSES, PERSONAL TRAINING & ENROLLMENTS
-- ============================================================================

-- 17. gym_group_classes (Scheduled Group Fitness Classes)
CREATE TABLE IF NOT EXISTS gym_group_classes (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    gym_id VARCHAR(64) NOT NULL REFERENCES gyms(id) ON DELETE CASCADE,
    name VARCHAR(128) NOT NULL,
    instructor_name VARCHAR(128) NOT NULL,
    instructor_id VARCHAR(64),
    day_of_week VARCHAR(16) NOT NULL CHECK (day_of_week IN ('Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday')),
    start_time TIME NOT NULL,
    end_time TIME NOT NULL,
    capacity INTEGER NOT NULL DEFAULT 20,
    booked_count INTEGER NOT NULL DEFAULT 0 CHECK (booked_count >= 0 AND booked_count <= capacity),
    room VARCHAR(64),
    difficulty VARCHAR(32) DEFAULT 'All Levels',
    description TEXT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_gym_group_classes_gym_id UNIQUE (gym_id, id), -- Required for composite FK
    -- RESTRICT prevents deleting an instructor who is actively scheduled to teach:
    CONSTRAINT fk_gym_classes_instructor FOREIGN KEY (gym_id, instructor_id) REFERENCES gym_trainers(gym_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_gym_classes_gym ON gym_group_classes(gym_id);

-- 18. class_enrollments (Class Bookings for Members & Guests)
CREATE TABLE IF NOT EXISTS class_enrollments (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    gym_id VARCHAR(64) NOT NULL REFERENCES gyms(id) ON DELETE CASCADE,
    class_id VARCHAR(64) NOT NULL,
    user_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL, -- Nullable for guest walk-ins
    member_id VARCHAR(64), -- Nullable for guests
    guest_name VARCHAR(128), -- Populated for guest walk-ins
    guest_phone VARCHAR(32), -- Populated for guest walk-ins
    guest_email VARCHAR(255), -- Populated for guest walk-ins
    booking_type VARCHAR(32) NOT NULL DEFAULT 'registered' CHECK (booking_type IN ('registered', 'guest', 'converted_guest')),
    status VARCHAR(32) NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'attended', 'cancelled', 'no_show')),
    enrolled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    conversion_date TIMESTAMPTZ, -- Set when guest registers an account
    CONSTRAINT fk_class_enrollments_class FOREIGN KEY (gym_id, class_id) REFERENCES gym_group_classes(gym_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_class_enrollments_member FOREIGN KEY (gym_id, member_id) REFERENCES gym_members(gym_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_class_enrollments_gym ON class_enrollments(gym_id);
CREATE INDEX IF NOT EXISTS idx_class_enrollments_class ON class_enrollments(class_id);
-- Partial unique indexes to prevent double-booking per session:
CREATE UNIQUE INDEX IF NOT EXISTS uq_enrollment_registered ON class_enrollments(class_id, user_id) WHERE user_id IS NOT NULL AND status IN ('confirmed', 'attended');
CREATE UNIQUE INDEX IF NOT EXISTS uq_enrollment_guest_phone ON class_enrollments(class_id, guest_phone) WHERE user_id IS NULL AND guest_phone IS NOT NULL AND status IN ('confirmed', 'attended');

-- 19. pt_packages (Personal Training Service Packages)
CREATE TABLE IF NOT EXISTS pt_packages (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    gym_id VARCHAR(64) NOT NULL REFERENCES gyms(id) ON DELETE CASCADE,
    name VARCHAR(128) NOT NULL,
    type VARCHAR(32) NOT NULL CHECK (type IN ('one_on_one', 'partner', 'small_group')),
    total_sessions INTEGER NOT NULL CHECK (total_sessions > 0),
    price_inr NUMERIC(10, 2) NOT NULL,
    validity_days INTEGER NOT NULL CHECK (validity_days > 0),
    description TEXT,
    trainer_specialty_required VARCHAR(128),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_pt_packages_gym_id UNIQUE (gym_id, id) -- Required for composite FK
);
CREATE INDEX IF NOT EXISTS idx_pt_packages_gym ON pt_packages(gym_id);

-- 20. pt_sessions (Individual 1-on-1 PT Appointments)
CREATE TABLE IF NOT EXISTS pt_sessions (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    gym_id VARCHAR(64) NOT NULL REFERENCES gyms(id) ON DELETE CASCADE,
    trainer_id VARCHAR(64) NOT NULL,
    trainer_name VARCHAR(128) NOT NULL,
    member_id VARCHAR(64) NOT NULL,
    member_name VARCHAR(128) NOT NULL,
    package_id VARCHAR(64),
    package_name VARCHAR(128),
    scheduled_at TIMESTAMPTZ NOT NULL,
    duration_minutes INTEGER NOT NULL DEFAULT 60,
    status VARCHAR(32) NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'completed', 'cancelled', 'no_show', 'rescheduled')),
    session_notes TEXT,
    completed_at TIMESTAMPTZ,
    logged_by VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- RESTRICT prevents deleting trainer, member, or package involved in active/past sessions:
    CONSTRAINT fk_pt_sessions_trainer FOREIGN KEY (gym_id, trainer_id) REFERENCES gym_trainers(gym_id, id) ON DELETE RESTRICT,
    CONSTRAINT fk_pt_sessions_member FOREIGN KEY (gym_id, member_id) REFERENCES gym_members(gym_id, id) ON DELETE RESTRICT,
    CONSTRAINT fk_pt_sessions_package FOREIGN KEY (gym_id, package_id) REFERENCES pt_packages(gym_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_pt_sessions_gym ON pt_sessions(gym_id);
CREATE INDEX IF NOT EXISTS idx_pt_sessions_trainer ON pt_sessions(trainer_id);
CREATE INDEX IF NOT EXISTS idx_pt_sessions_member ON pt_sessions(member_id);

-- ============================================================================
-- DOMAIN 5: FINANCIAL, BILLING & FACILITY EXPENSES
-- ============================================================================

-- 21. gym_invoices (Member Dues Billing Invoices)
CREATE TABLE IF NOT EXISTS gym_invoices (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    gym_id VARCHAR(64) NOT NULL REFERENCES gyms(id) ON DELETE CASCADE,
    member_id VARCHAR(64) REFERENCES gym_members(id) ON DELETE SET NULL,
    -- Immutable historical snapshot fields:
    member_name VARCHAR(128) NOT NULL,
    member_email VARCHAR(255) NOT NULL,
    amount NUMERIC(10, 2) NOT NULL,
    paid_amount NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
    billing_month VARCHAR(16) NOT NULL,
    due_date DATE NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid', 'partially_paid', 'paid', 'void', 'overdue')),
    receipt_number VARCHAR(64) UNIQUE,
    items JSONB NOT NULL DEFAULT '[]',
    generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_gym_invoices_gym ON gym_invoices(gym_id);
CREATE INDEX IF NOT EXISTS idx_gym_invoices_member ON gym_invoices(member_id);

-- 22. gym_payments (Facility Cash / UPI / Card Payment Records)
CREATE TABLE IF NOT EXISTS gym_payments (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    gym_id VARCHAR(64) NOT NULL REFERENCES gyms(id) ON DELETE CASCADE,
    member_id VARCHAR(64) REFERENCES gym_members(id) ON DELETE SET NULL,
    member_name VARCHAR(128) NOT NULL,
    amount NUMERIC(10, 2) NOT NULL,
    payment_method VARCHAR(32) NOT NULL CHECK (payment_method IN ('cash', 'upi', 'credit_card', 'debit_card', 'bank_transfer', 'razorpay')),
    receipt_number VARCHAR(64) NOT NULL UNIQUE,
    invoice_id VARCHAR(64) REFERENCES gym_invoices(id) ON DELETE SET NULL,
    recorded_by VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    notes TEXT
);
CREATE INDEX IF NOT EXISTS idx_gym_payments_gym ON gym_payments(gym_id);
CREATE INDEX IF NOT EXISTS idx_gym_payments_invoice ON gym_payments(invoice_id);

-- 23. gym_attendance (Member Facility Check-ins)
CREATE TABLE IF NOT EXISTS gym_attendance (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    gym_id VARCHAR(64) NOT NULL REFERENCES gyms(id) ON DELETE CASCADE,
    member_id VARCHAR(64) REFERENCES gym_members(id) ON DELETE SET NULL,
    member_name VARCHAR(128) NOT NULL,
    check_in_time TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    check_out_time TIMESTAMPTZ,
    date DATE NOT NULL DEFAULT CURRENT_DATE
);
CREATE INDEX IF NOT EXISTS idx_gym_attendance_gym_date ON gym_attendance(gym_id, date);

-- 24. gym_expenses (Facility Operational Overhead)
CREATE TABLE IF NOT EXISTS gym_expenses (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    gym_id VARCHAR(64) NOT NULL REFERENCES gyms(id) ON DELETE CASCADE,
    category VARCHAR(64) NOT NULL CHECK (category IN ('rent', 'equipment', 'utilities', 'salaries', 'maintenance', 'marketing', 'other')),
    title VARCHAR(255) NOT NULL,
    amount NUMERIC(10, 2) NOT NULL,
    date DATE NOT NULL DEFAULT CURRENT_DATE,
    recorded_by VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_gym_expenses_gym ON gym_expenses(gym_id);

-- 25. gym_announcements (Facility Notice Board)
CREATE TABLE IF NOT EXISTS gym_announcements (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    gym_id VARCHAR(64) NOT NULL REFERENCES gyms(id) ON DELETE CASCADE,
    title VARCHAR(255) NOT NULL,
    content TEXT NOT NULL,
    priority VARCHAR(16) NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
    author VARCHAR(128) NOT NULL,
    author_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_gym_announcements_gym ON gym_announcements(gym_id);

-- 26. gym_messages (Facility Internal Chat & Notice Channels)
CREATE TABLE IF NOT EXISTS gym_messages (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    gym_id VARCHAR(64) NOT NULL REFERENCES gyms(id) ON DELETE CASCADE,
    sender_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    sender_name VARCHAR(128) NOT NULL,
    sender_role VARCHAR(32) NOT NULL,
    channel VARCHAR(32) NOT NULL DEFAULT 'community' CHECK (channel IN ('community', 'staff', 'trainers')),
    content TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_gym_messages_gym_channel ON gym_messages(gym_id, channel);

-- 27. gym_competitions (Facility Challenges & Leaderboards)
CREATE TABLE IF NOT EXISTS gym_competitions (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    gym_id VARCHAR(64) NOT NULL REFERENCES gyms(id) ON DELETE CASCADE,
    title VARCHAR(255) NOT NULL,
    description TEXT NOT NULL,
    start_date DATE NOT NULL,
    end_date DATE NOT NULL,
    metric VARCHAR(64) NOT NULL,
    participants JSONB NOT NULL DEFAULT '[]',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_gym_competitions_gym ON gym_competitions(gym_id);

-- ============================================================================
-- DOMAIN 6: PLATFORM BILLING, PAYMENTS & WEBHOOKS
-- ============================================================================

-- 29. payments (Platform SaaS Subscription Transactions)
CREATE TABLE IF NOT EXISTS payments (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    user_email VARCHAR(255) NOT NULL,
    razorpay_order_id VARCHAR(128) NOT NULL UNIQUE,
    razorpay_payment_id VARCHAR(128) UNIQUE,
    amount_inr NUMERIC(10, 2) NOT NULL,
    currency VARCHAR(8) NOT NULL DEFAULT 'INR',
    plan_name VARCHAR(64) NOT NULL,
    status VARCHAR(32) NOT NULL CHECK (status IN ('created', 'authorized', 'captured', 'failed', 'cancelled', 'refunded', 'partially_refunded')),
    discount_applied NUMERIC(10, 2) DEFAULT 0.00,
    refunded_amount_inr NUMERIC(10, 2) DEFAULT 0.00,
    refund_notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_payments_user ON payments(user_id);
CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(razorpay_order_id);
CREATE INDEX IF NOT EXISTS idx_payments_payment_id ON payments(razorpay_payment_id);

-- 30. webhook_events (Idempotency Ledger for External Webhooks)
CREATE TABLE IF NOT EXISTS webhook_events (
    id VARCHAR(128) PRIMARY KEY, -- provider event ID (e.g. razorpay event id or sha256)
    provider VARCHAR(32) NOT NULL CHECK (provider IN ('razorpay', 'meta_whatsapp', 'firebase')),
    event_type VARCHAR(64) NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'processing', 'processed', 'ignored', 'failed')),
    payload JSONB NOT NULL,
    error_message TEXT,
    processing_attempts INTEGER NOT NULL DEFAULT 0,
    first_received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_attempted_at TIMESTAMPTZ,
    processed_at TIMESTAMPTZ,
    next_retry_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_webhook_status_retry ON webhook_events(status, next_retry_at);

-- ============================================================================
-- DOMAIN 7: FITNESS, WORKOUTS & USER TRACKING
-- ============================================================================

-- 31. exercises (Global Master Exercise Catalog)
CREATE TABLE IF NOT EXISTS exercises (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    name VARCHAR(128) NOT NULL UNIQUE,
    muscle_group VARCHAR(64) NOT NULL,
    secondary_muscles TEXT[] DEFAULT '{}',
    equipment VARCHAR(64) NOT NULL,
    difficulty VARCHAR(32) NOT NULL CHECK (difficulty IN ('Beginner', 'Intermediate', 'Advanced', 'Elite')),
    instructions TEXT NOT NULL,
    safety_tips TEXT,
    default_sets INTEGER NOT NULL DEFAULT 3,
    default_reps INTEGER NOT NULL DEFAULT 10,
    animation_svg_key VARCHAR(64),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_exercises_muscle ON exercises(muscle_group);

-- 32. workout_programs (Curated Workout Programs)
CREATE TABLE IF NOT EXISTS workout_programs (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    title VARCHAR(128) NOT NULL,
    description TEXT NOT NULL,
    category VARCHAR(64) NOT NULL,
    duration_weeks INTEGER NOT NULL DEFAULT 4,
    days_per_week INTEGER NOT NULL DEFAULT 3,
    difficulty VARCHAR(32) NOT NULL CHECK (difficulty IN ('Beginner', 'Intermediate', 'Advanced')),
    cover_gradient VARCHAR(128),
    exercises JSONB NOT NULL DEFAULT '[]',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 33. workout_history (Logged Member Workout Sessions)
CREATE TABLE IF NOT EXISTS workout_history (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    program_title VARCHAR(128),
    completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    duration_minutes INTEGER NOT NULL DEFAULT 0,
    calories_burned INTEGER NOT NULL DEFAULT 0,
    exercises_count INTEGER NOT NULL DEFAULT 0,
    total_sets INTEGER NOT NULL DEFAULT 0,
    total_volume_kg NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
    sets_data JSONB NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS idx_workout_history_user ON workout_history(user_id);

-- 34. nutrition_logs (Daily Dietary & Hydration Records)
CREATE TABLE IF NOT EXISTS nutrition_logs (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    date DATE NOT NULL DEFAULT CURRENT_DATE,
    calorie_target INTEGER NOT NULL DEFAULT 2000,
    water_target_ml INTEGER NOT NULL DEFAULT 3000,
    water_current_ml INTEGER NOT NULL DEFAULT 0,
    meals JSONB NOT NULL DEFAULT '[]',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_nutrition_user_date UNIQUE (user_id, date)
);
CREATE INDEX IF NOT EXISTS idx_nutrition_user_date ON nutrition_logs(user_id, date);

-- 35. body_measurements (Anthropometric Progress Tracking)
CREATE TABLE IF NOT EXISTS body_measurements (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    date DATE NOT NULL DEFAULT CURRENT_DATE,
    weight_kg NUMERIC(5, 2) NOT NULL,
    chest_cm NUMERIC(5, 2),
    waist_cm NUMERIC(5, 2),
    arms_cm NUMERIC(5, 2),
    thighs_cm NUMERIC(5, 2),
    hips_cm NUMERIC(5, 2),
    calves_cm NUMERIC(5, 2),
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_body_measurements_user_date UNIQUE (user_id, date)
);
CREATE INDEX IF NOT EXISTS idx_body_measurements_user ON body_measurements(user_id);

-- 36. progress_photos (Member Transformation Media)
CREATE TABLE IF NOT EXISTS progress_photos (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    date DATE NOT NULL DEFAULT CURRENT_DATE,
    tag VARCHAR(32) NOT NULL DEFAULT 'Front' CHECK (tag IN ('Front', 'Side', 'Back')),
    image_url TEXT NOT NULL,
    weight_kg NUMERIC(5, 2),
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_progress_photos_user ON progress_photos(user_id);

-- ============================================================================
-- DOMAIN 8: GAMIFICATION, COMMUNICATIONS & WHATSAPP CLOUD
-- ============================================================================

-- 37. fitness_challenges (Gamified Fitness Challenges)
CREATE TABLE IF NOT EXISTS fitness_challenges (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    title VARCHAR(128) NOT NULL,
    description TEXT NOT NULL,
    category VARCHAR(64) NOT NULL,
    target_goal VARCHAR(128) NOT NULL,
    duration_days INTEGER NOT NULL DEFAULT 30,
    xp_points INTEGER NOT NULL DEFAULT 100,
    badge_name VARCHAR(64),
    participants_count INTEGER NOT NULL DEFAULT 0,
    progress_percent INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 38. achievements (Master Gamification Badges)
CREATE TABLE IF NOT EXISTS achievements (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    title VARCHAR(128) NOT NULL,
    description TEXT NOT NULL,
    icon VARCHAR(64) NOT NULL,
    category VARCHAR(64) NOT NULL,
    criteria JSONB NOT NULL DEFAULT '{}',
    xp_value INTEGER NOT NULL DEFAULT 50,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 39. user_achievements (User Badge Unlocks)
CREATE TABLE IF NOT EXISTS user_achievements (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    achievement_id VARCHAR(64) NOT NULL REFERENCES achievements(id) ON DELETE CASCADE,
    unlocked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_user_achievements UNIQUE (user_id, achievement_id)
);
CREATE INDEX IF NOT EXISTS idx_user_achievements_user ON user_achievements(user_id);

-- 40. dynamic_missions (Daily & Weekly Quest Engine)
CREATE TABLE IF NOT EXISTS dynamic_missions (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    title VARCHAR(128) NOT NULL,
    description TEXT NOT NULL,
    discipline VARCHAR(64) NOT NULL,
    frequency VARCHAR(32) NOT NULL CHECK (frequency IN ('daily', 'weekly', 'special')),
    difficulty VARCHAR(32) NOT NULL CHECK (difficulty IN ('Easy', 'Medium', 'Hard', 'Legendary')),
    xp_points INTEGER NOT NULL DEFAULT 25,
    badge_name VARCHAR(64),
    start_date DATE,
    end_date DATE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    verification_method VARCHAR(32) NOT NULL DEFAULT 'automatic',
    criteria JSONB NOT NULL DEFAULT '{}',
    participants_count INTEGER NOT NULL DEFAULT 0,
    completions_count INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 41. user_mission_progress (Mission Completion Tracking)
CREATE TABLE IF NOT EXISTS user_mission_progress (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mission_id VARCHAR(64) NOT NULL REFERENCES dynamic_missions(id) ON DELETE CASCADE,
    frequency VARCHAR(32) NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'completed', 'claimed')),
    current_value INTEGER NOT NULL DEFAULT 0,
    target_value INTEGER NOT NULL DEFAULT 1,
    percent INTEGER NOT NULL DEFAULT 0,
    period_key VARCHAR(32) NOT NULL, -- e.g. '2026-W47' or '2026-11-24'
    verified_at TIMESTAMPTZ,
    claimed_at TIMESTAMPTZ,
    CONSTRAINT uq_user_mission_period UNIQUE (user_id, mission_id, period_key)
);
CREATE INDEX IF NOT EXISTS idx_user_mission_progress_user ON user_mission_progress(user_id);

-- 42. point_transactions (XP & Loyalty Points Ledger)
CREATE TABLE IF NOT EXISTS point_transactions (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    gym_id VARCHAR(64) REFERENCES gyms(id) ON DELETE SET NULL,
    challenge_id VARCHAR(64) REFERENCES fitness_challenges(id) ON DELETE SET NULL,
    points_earned INTEGER NOT NULL,
    reason VARCHAR(255) NOT NULL,
    verification_status VARCHAR(32) NOT NULL DEFAULT 'verified' CHECK (verification_status IN ('pending', 'verified', 'rejected')),
    verified_by VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
    transaction_ref VARCHAR(128),
    timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_point_transactions_user ON point_transactions(user_id);

-- 43. notifications (In-App Member Notifications)
CREATE TABLE IF NOT EXISTS notifications (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title VARCHAR(255) NOT NULL,
    message TEXT NOT NULL,
    type VARCHAR(32) NOT NULL DEFAULT 'general' CHECK (type IN ('general', 'workout', 'billing', 'social', 'system')),
    read BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications(user_id, read);

-- 44. audit_logs (System-Wide Security & Compliance Trail)
CREATE TABLE IF NOT EXISTS audit_logs (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    actor_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
    actor_email VARCHAR(255),
    actor_role VARCHAR(32),
    action VARCHAR(128) NOT NULL,
    target_type VARCHAR(64) NOT NULL,
    target_id VARCHAR(64),
    gym_id VARCHAR(64) REFERENCES gyms(id) ON DELETE SET NULL,
    details JSONB NOT NULL DEFAULT '{}',
    ip_address VARCHAR(45)
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_timestamp ON audit_logs(timestamp);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON audit_logs(actor_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_gym ON audit_logs(gym_id);

-- 45. chat_messages (AI Fitness Coach Chat Dialogs)
CREATE TABLE IF NOT EXISTS chat_messages (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role VARCHAR(16) NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
    content TEXT NOT NULL,
    timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_chat_messages_user ON chat_messages(user_id, timestamp);

-- 46. whatsapp_integrations (Meta WhatsApp Business Cloud API Facility Configuration)
CREATE TABLE IF NOT EXISTS whatsapp_integrations (
    gym_id VARCHAR(64) PRIMARY KEY REFERENCES gyms(id) ON DELETE CASCADE,
    status VARCHAR(32) NOT NULL DEFAULT 'not_connected' CHECK (status IN ('connected', 'not_connected', 'pending_approval', 'suspended')),
    phone_number_id VARCHAR(64),
    waba_id VARCHAR(64),
    display_phone_number VARCHAR(32),
    verified_name VARCHAR(128),
    quality_rating VARCHAR(16) DEFAULT 'UNKNOWN',
    messaging_limit_tier VARCHAR(32) DEFAULT 'TIER_1K',
    webhook_verified BOOLEAN NOT NULL DEFAULT FALSE,
    monthly_message_allowance INTEGER NOT NULL DEFAULT 1000,
    monthly_messages_sent INTEGER NOT NULL DEFAULT 0,
    provider_charges_inr NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
    access_token_encrypted TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 47. whatsapp_consent_records (Member Consent & Preferences)
CREATE TABLE IF NOT EXISTS whatsapp_consent_records (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    gym_id VARCHAR(64) NOT NULL REFERENCES gyms(id) ON DELETE CASCADE,
    member_id VARCHAR(64) REFERENCES gym_members(id) ON DELETE SET NULL,
    member_name VARCHAR(128) NOT NULL,
    phone_number VARCHAR(32) NOT NULL,
    whatsapp_number VARCHAR(32) NOT NULL,
    country_code VARCHAR(8) NOT NULL DEFAULT '+91',
    has_consent BOOLEAN NOT NULL DEFAULT FALSE, -- Marketing consent defaults to FALSE
    consent_promotional BOOLEAN NOT NULL DEFAULT FALSE, -- STRICT FALSE
    consent_transactional BOOLEAN NOT NULL DEFAULT TRUE, -- Allowed for active members
    consent_date TIMESTAMPTZ,
    consent_source VARCHAR(64) DEFAULT 'onboarding',
    preferences JSONB NOT NULL DEFAULT '{"attendance": true, "billing": true, "promotions": false, "festivalGreetings": false}',
    opted_out BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_whatsapp_consent_gym_number UNIQUE (gym_id, whatsapp_number)
);
CREATE INDEX IF NOT EXISTS idx_wa_consent_gym ON whatsapp_consent_records(gym_id);

-- 48. whatsapp_consent_audit (Regulatory Audit Ledger for Consent Transitions)
CREATE TABLE IF NOT EXISTS whatsapp_consent_audit (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    gym_id VARCHAR(64) NOT NULL REFERENCES gyms(id) ON DELETE CASCADE,
    member_id VARCHAR(64),
    whatsapp_number VARCHAR(32) NOT NULL,
    previous_state BOOLEAN,
    new_state BOOLEAN NOT NULL,
    action VARCHAR(32) NOT NULL CHECK (action IN ('opt_in', 'opt_out', 'preference_update', 'keyword_stop', 'keyword_start')),
    source VARCHAR(64) NOT NULL, -- e.g. 'webhook_keyword', 'portal_profile', 'staff_manual'
    ip_address VARCHAR(45),
    reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_wa_consent_audit_gym ON whatsapp_consent_audit(gym_id);
CREATE INDEX IF NOT EXISTS idx_wa_consent_audit_num ON whatsapp_consent_audit(whatsapp_number);

-- 49. whatsapp_templates (Approved Meta Message Templates)
CREATE TABLE IF NOT EXISTS whatsapp_templates (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    gym_id VARCHAR(64) NOT NULL REFERENCES gyms(id) ON DELETE CASCADE,
    name VARCHAR(128) NOT NULL,
    category VARCHAR(32) NOT NULL CHECK (category IN ('AUTHENTICATION', 'MARKETING', 'UTILITY')),
    language VARCHAR(16) NOT NULL DEFAULT 'en_US',
    meta_status VARCHAR(32) NOT NULL DEFAULT 'APPROVED' CHECK (meta_status IN ('APPROVED', 'PENDING', 'REJECTED', 'PAUSED')),
    header_type VARCHAR(16) DEFAULT 'NONE' CHECK (header_type IN ('NONE', 'TEXT', 'IMAGE', 'VIDEO', 'DOCUMENT')),
    header_text_or_media_url TEXT,
    body_text TEXT NOT NULL,
    footer_text VARCHAR(128),
    buttons JSONB DEFAULT '[]',
    example_variables JSONB DEFAULT '[]',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_wa_templates_gym ON whatsapp_templates(gym_id);

-- 50. whatsapp_campaigns (Facility Broadcast Campaigns)
CREATE TABLE IF NOT EXISTS whatsapp_campaigns (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    gym_id VARCHAR(64) NOT NULL REFERENCES gyms(id) ON DELETE CASCADE,
    name VARCHAR(128) NOT NULL,
    type VARCHAR(32) NOT NULL CHECK (type IN ('broadcast', 'festival', 'announcement', 'reminder')),
    occasion_key VARCHAR(64),
    template_id VARCHAR(64) REFERENCES whatsapp_templates(id) ON DELETE SET NULL,
    message_body TEXT NOT NULL,
    poster_image_url TEXT,
    poster_title VARCHAR(128),
    target_audience VARCHAR(64) NOT NULL DEFAULT 'all_members',
    status VARCHAR(32) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'processing', 'completed', 'failed', 'cancelled')),
    stats JSONB NOT NULL DEFAULT '{"totalRecipients": 0, "sent": 0, "delivered": 0, "read": 0, "failed": 0}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_wa_campaigns_gym ON whatsapp_campaigns(gym_id);

-- 51. whatsapp_message_logs (Outbound Message Delivery History)
CREATE TABLE IF NOT EXISTS whatsapp_message_logs (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    gym_id VARCHAR(64) NOT NULL REFERENCES gyms(id) ON DELETE CASCADE,
    campaign_id VARCHAR(64) REFERENCES whatsapp_campaigns(id) ON DELETE SET NULL,
    campaign_name VARCHAR(128),
    member_id VARCHAR(64) REFERENCES gym_members(id) ON DELETE SET NULL,
    member_name VARCHAR(128) NOT NULL,
    recipient_number_masked VARCHAR(32) NOT NULL,
    category VARCHAR(32) NOT NULL,
    provider_message_id VARCHAR(128),
    message_content_snippet VARCHAR(255),
    has_media BOOLEAN NOT NULL DEFAULT FALSE,
    status VARCHAR(32) NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'sent', 'delivered', 'read', 'failed')),
    is_simulation BOOLEAN NOT NULL DEFAULT FALSE,
    retry_count INTEGER NOT NULL DEFAULT 0,
    last_retry_at TIMESTAMPTZ,
    submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    delivered_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_wa_logs_gym ON whatsapp_message_logs(gym_id);
CREATE INDEX IF NOT EXISTS idx_wa_logs_provider_id ON whatsapp_message_logs(provider_message_id);

-- 52. whatsapp_automation_settings (Automated Event Triggers & Quiet Hours)
CREATE TABLE IF NOT EXISTS whatsapp_automation_settings (
    gym_id VARCHAR(64) PRIMARY KEY REFERENCES gyms(id) ON DELETE CASCADE,
    quiet_hours JSONB NOT NULL DEFAULT '{"enabled": true, "start": "21:00", "end": "08:00"}',
    timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
    duplicate_suppression_hours INTEGER NOT NULL DEFAULT 24,
    is_paused BOOLEAN NOT NULL DEFAULT FALSE,
    triggers JSONB NOT NULL DEFAULT '{"attendance": true, "feeReminder": true, "birthday": true, "inactivityAlert": true}',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 53. gym_design_templates (Creative Studio Banner Templates)
CREATE TABLE IF NOT EXISTS gym_design_templates (
    id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
    gym_id VARCHAR(64) NOT NULL REFERENCES gyms(id) ON DELETE CASCADE,
    title VARCHAR(128) NOT NULL,
    category VARCHAR(64) NOT NULL,
    sub_category VARCHAR(64),
    background_url TEXT,
    background_color VARCHAR(16) DEFAULT '#1E293B',
    headline VARCHAR(255) NOT NULL,
    subheadline VARCHAR(255),
    badge_text VARCHAR(64),
    font_family VARCHAR(64) DEFAULT 'Inter',
    text_color VARCHAR(16) DEFAULT '#FFFFFF',
    accent_color VARCHAR(16) DEFAULT '#6366F1',
    show_logo BOOLEAN NOT NULL DEFAULT TRUE,
    show_gym_name BOOLEAN NOT NULL DEFAULT TRUE,
    show_contact_info BOOLEAN NOT NULL DEFAULT TRUE,
    preview_url TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_gym_design_templates_gym ON gym_design_templates(gym_id);
``
-- ============================================================================
-- DOMAIN 9: MIGRATION & DISASTER RECOVERY OUTBOX
-- ============================================================================

-- 54. migration_outbox (Transactional Outbox for Asynchronous JSON & Disaster Recovery Sync)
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
```
"""

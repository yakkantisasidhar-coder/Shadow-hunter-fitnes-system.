# scratch/sections_part3.py
# Section 5: Relationship & Foreign-Key Definitions
# Section 6: Complete RLS Policies
# Section 7: Cross-Gym Relational Integrity Design

PART3 = """## 5. COMPLETE RELATIONSHIP AND FOREIGN-KEY DEFINITIONS

Every relational connection across all 53 tables is explicitly documented below. Each relationship is classified into its structural category: Strict FK, Composite FK, Nullable FK, Deliberate Immutable Snapshot, or Documented Exception:

| Source Table & Column | Target Table & Column | Relational Classification | ON DELETE Action | Business Rationale & Integrity Purpose |
| :--- | :--- | :---: | :---: | :--- |
| `user_profiles.user_id` | `users.id` | Nullable FK (1:1) | `CASCADE` | Nullable to allow orphan/pre-provisioned coach profiles (e.g. `trainer-1`) before user registration. Cascades if user is deleted. |
| `permanent_ids.target_user_id` | `users.id` | Nullable FK (M:1) | `SET NULL` | Identifies global user entities while retaining tracking history if user account is removed. |
| `permanent_ids.target_gym_id` | `gyms.id` | Nullable FK (M:1) | `SET NULL` | Enforces validity of gym tenant IDs tracked in the permanent register. |
| `gyms.owner_id` | `users.id` | Nullable FK (M:1) | `SET NULL` | Nullable to support unclaimed gyms (e.g. `gym-titan-2`) awaiting verification and ownership claim. |
| `user_gym_access.user_id` | `users.id` | Strict FK (M:1) | `CASCADE` | Links platform user to facility authorization record. |
| `user_gym_access.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Scopes access permissions to target gym facility. |
| `team_members.user_id` | `users.id` | Nullable FK (M:1) | `CASCADE` | Nullable during invitation; populated upon acceptance. |
| `team_members.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Restricts staff membership strictly to the owning gym. |
| `team_members.invited_by` | `users.id` | Nullable FK (M:1) | `SET NULL` | Preserves staff invite audit trail even if inviter account is removed. |
| `team_invites.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Scopes pending staff invitations to the specific facility. |
| `team_invites.created_by` | `users.id` | Nullable FK (M:1) | `SET NULL` | Audit tracking of the administrator who dispatched the invitation. |
| `gym_brandings.gym_id` | `gyms.id` | Strict FK (1:1 PK) | `CASCADE` | Enforces 1-to-1 relationship with facility tenant root. |
| `gym_gallery_items.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Scopes media gallery photos to parent facility. |
| `gym_claims.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Connects business verification claim to the disputed facility. |
| `gym_claims.claimant_user_id` | `users.id` | Strict FK (M:1) | `CASCADE` | Enforces registered account identity for all gym claim submissions. |
| `gym_claims.reviewed_by` | `users.id` | Nullable FK (M:1) | `SET NULL` | Tracks the platform administrator who adjudicated the claim. |
| `gym_entitlements.gym_id` | `gyms.id` | Strict FK (1:1 PK) | `CASCADE` | Enforces exactly one SaaS tier entitlement quota per gym. |
| `gym_entitlements.plan_id` | `subscription_plans.id` | Strict FK (M:1) | `RESTRICT` | Connects gym facility to active SaaS pricing tier. Prevents deleting active plans. |
| `gym_entitlements.updated_by` | `users.id` | Nullable FK (M:1) | `SET NULL` | Audit log of administrator who adjusted tier quotas. |
| `gym_plans.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Facility membership plans belong exclusively to the creating gym. |
| `gym_trainers.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Scopes trainer profile to facility. |
| `gym_trainers.user_id` | `users.id` | Nullable FK (M:1) | `SET NULL` | Nullable for unlinked coaches (`trainer-1`); links upon claim. |
| `gym_trainers.profile_id` | `user_profiles.id` | Nullable FK (M:1) | `SET NULL` | Links coach to public user profile without violating user FK. |
| `trainer_availabilities.trainer_id` | `gym_trainers.id` | Strict FK (1:1 PK) | `CASCADE` | Scopes availability hours directly to the trainer record. |
| `trainer_availabilities.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Multi-tenant scoping for trainer scheduling queries. |
| `gym_members.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Scopes member record to facility tenant. |
| `gym_members.user_id` | `users.id` | Nullable FK (M:1) | `SET NULL` | Nullable to support walk-in guest members without accounts. |
| `gym_members.(gym_id, plan_id)` | `gym_plans.(gym_id, id)` | **Composite FK** (M:1) | `SET NULL` | **Prevents cross-gym plan assignment.** Member can only hold a plan from their gym. |
| `gym_members.(gym_id, assigned_trainer_id)` | `gym_trainers.(gym_id, id)` | **Composite FK** (M:1) | `SET NULL` | **Prevents cross-gym trainer assignment.** Assigned coach must belong to member's gym. |
| `gym_group_classes.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Scopes group fitness class schedule to facility. |
| `gym_group_classes.(gym_id, instructor_id)` | `gym_trainers.(gym_id, id)` | **Composite FK** (M:1) | `SET NULL` | **Prevents cross-gym instructor assignment.** Class instructor must belong to class gym. |
| `class_enrollments.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Scopes class booking to facility tenant. |
| `class_enrollments.(gym_id, class_id)` | `gym_group_classes.(gym_id, id)` | **Composite FK** (M:1) | `CASCADE` | Enforces that class belongs to the enrollment's gym. |
| `class_enrollments.(gym_id, member_id)` | `gym_members.(gym_id, id)` | **Composite FK** (M:1) | `SET NULL` | **Prevents cross-gym member enrollment.** Registered member must belong to class gym. |
| `class_enrollments.user_id` | `users.id` | Nullable FK (M:1) | `SET NULL` | Nullable for guest walk-ins; links upon account conversion. |
| `pt_packages.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Scopes PT package offerings to facility. |
| `pt_sessions.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Scopes PT session booking to facility tenant. |
| `pt_sessions.(gym_id, trainer_id)` | `gym_trainers.(gym_id, id)` | **Composite FK** (M:1) | `RESTRICT` | **Prevents cross-gym trainer booking.** Trainer must belong to session gym. |
| `pt_sessions.(gym_id, member_id)` | `gym_members.(gym_id, id)` | **Composite FK** (M:1) | `RESTRICT` | **Prevents cross-gym member booking.** Trainee must belong to session gym. |
| `pt_sessions.(gym_id, package_id)` | `pt_packages.(gym_id, id)` | **Composite FK** (M:1) | `SET NULL` | Ensures redeemed package was sold by the session's gym. |
| `pt_sessions.logged_by` | `users.id` | Nullable FK (M:1) | `SET NULL` | Audit log of staff member who recorded session completion. |
| `gym_invoices.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Scopes financial invoice to issuing facility. |
| `gym_invoices.member_id` | `gym_members.id` | Nullable FK (M:1) | `SET NULL` | Links invoice to member while retaining immutable customer snapshot. |
| `gym_invoices.customer_name/email` | *N/A (Historical Snapshot)* | **Immutable Snapshot** | *None* | Preserves legally binding tax/billing state even if member profile updates. |
| `gym_payments.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Scopes cash/UPI collection record to facility. |
| `gym_payments.member_id` | `gym_members.id` | Nullable FK (M:1) | `SET NULL` | Connects payment to member account if registered. |
| `gym_payments.invoice_id` | `gym_invoices.id` | Nullable FK (M:1) | `SET NULL` | Links payment directly to the invoice being settled. |
| `gym_payments.recorded_by` | `users.id` | Nullable FK (M:1) | `SET NULL` | Financial audit trail identifying cashier/staff member. |
| `gym_attendance.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Scopes physical check-in log to facility. |
| `gym_attendance.member_id` | `gym_members.id` | Nullable FK (M:1) | `SET NULL` | Connects attendance to gym member profile. |
| `gym_expenses.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Scopes overhead expense entry to facility. |
| `gym_expenses.recorded_by` | `users.id` | Nullable FK (M:1) | `SET NULL` | Staff audit tracking for expense logging. |
| `gym_announcements.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Scopes announcement to facility board. |
| `gym_announcements.author_id` | `users.id` | Nullable FK (M:1) | `SET NULL` | Preserves notice history if staff author departs. |
| `gym_messages.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Scopes message to facility channel. |
| `gym_messages.sender_id` | `users.id` | Strict FK (M:1) | `CASCADE` | Enforces verified user identity on all gym messages. |
| `gym_competitions.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Scopes leaderboard and competition to facility. |
| `payments.user_id` | `users.id` | Strict FK (M:1) | `RESTRICT` | Connects platform subscription payment to payer. Restricts user deletion if charges exist. |
| `workout_history.user_id` | `users.id` | Strict FK (M:1) | `CASCADE` | Private member workout session history. |
| `nutrition_logs.user_id` | `users.id` | Strict FK (M:1) | `CASCADE` | Private member nutrition records. |
| `body_measurements.user_id` | `users.id` | Strict FK (M:1) | `CASCADE` | Private member body measurement records. |
| `progress_photos.user_id` | `users.id` | Strict FK (M:1) | `CASCADE` | Private member transformation photos. |
| `user_achievements.user_id` | `users.id` | Strict FK (M:1) | `CASCADE` | User gamification badge unlock link. |
| `user_achievements.achievement_id` | `achievements.id` | Strict FK (M:1) | `CASCADE` | Master achievement definition reference. |
| `user_mission_progress.user_id` | `users.id` | Strict FK (M:1) | `CASCADE` | User dynamic mission tracking link. |
| `user_mission_progress.mission_id` | `dynamic_missions.id` | Strict FK (M:1) | `CASCADE` | Target dynamic mission definition. |
| `point_transactions.user_id` | `users.id` | Strict FK (M:1) | `CASCADE` | Connects XP transaction to member account. |
| `point_transactions.gym_id` | `gyms.id` | Nullable FK (M:1) | `SET NULL` | Scopes reward points to issuing facility if applicable. |
| `point_transactions.challenge_id` | `fitness_challenges.id` | Nullable FK (M:1) | `SET NULL` | Connects XP earned directly to completed challenge. |
| `point_transactions.verified_by` | `users.id` | Nullable FK (M:1) | `SET NULL` | Staff member who verified point issuance. |
| `notifications.user_id` | `users.id` | Strict FK (M:1) | `CASCADE` | Scopes notification directly to recipient. |
| `audit_logs.actor_id` | `users.id` | Nullable FK (M:1) | `SET NULL` | Identifies responsible actor while retaining log. |
| `audit_logs.gym_id` | `gyms.id` | Nullable FK (M:1) | `SET NULL` | Scopes audit action to affected facility if tenant-specific. |
| `chat_messages.user_id` | `users.id` | Strict FK (M:1) | `CASCADE` | Scopes AI dialog to member user account. |
| `whatsapp_integrations.gym_id` | `gyms.id` | Strict FK (1:1 PK) | `CASCADE` | Connects Meta Cloud API config to gym tenant. |
| `whatsapp_consent_records.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Scopes consent preferences to facility. |
| `whatsapp_consent_records.member_id` | `gym_members.id` | Nullable FK (M:1) | `SET NULL` | Links consent record to active gym member. |
| `whatsapp_consent_audit.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Scopes compliance audit trail to facility. |
| `whatsapp_templates.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Scopes approved Meta message templates to facility. |
| `whatsapp_campaigns.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Scopes broadcast campaign to facility. |
| `whatsapp_campaigns.template_id` | `whatsapp_templates.id` | Nullable FK (M:1) | `SET NULL` | Links campaign to underlying Meta template. |
| `whatsapp_message_logs.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Scopes delivery audit log to facility. |
| `whatsapp_message_logs.campaign_id` | `whatsapp_campaigns.id` | Nullable FK (M:1) | `SET NULL` | Links message dispatch to parent campaign. |
| `whatsapp_message_logs.member_id` | `gym_members.id` | Nullable FK (M:1) | `SET NULL` | Links delivery record to recipient member. |
| `whatsapp_automation_settings.gym_id`| `gyms.id` | Strict FK (1:1 PK) | `CASCADE` | Facility automation rules and quiet hours. |
| `gym_design_templates.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Scopes creative studio banners to facility. |

---

## 6. COMPLETE ROW-LEVEL SECURITY (RLS) POLICIES

### 6.1 Security Boundary & Role Architecture
To provide cryptographic isolation without relying on client-supplied claims:
1. **Application Connection Role (`shadow_app_user`):** The pooled database connection role used by the Node.js backend. It possesses `CONNECT`, `SELECT`, `INSERT`, `UPDATE`, and `DELETE` on public tables, but **does NOT possess `BYPASSRLS` or superuser privileges**.
2. **Transaction-Scoped Context (`SET LOCAL`):** The backend sets the session context at the beginning of each HTTP request inside a transaction:
   ```sql
   SET LOCAL app.current_user_id = 'user-uuid-123';
   SET LOCAL app.current_gym_id = 'gym-apex-1'; -- Set when request targets a gym context
   ```
   *`SET LOCAL` guarantees that when the transaction commits or aborts, the parameters are discarded, completely preventing connection pool socket leakage in `pg-pool`.*
3. **Elimination of Caller-Controlled `app.is_super_admin`:** The database **never** trusts an application-provided boolean. Instead, super admin verification is performed strictly by a `SECURITY DEFINER` function that queries the active record in `users`.

### 6.2 Trusted Security Definer Functions
```sql
-- Helper function to safely read transaction context
CREATE OR REPLACE FUNCTION app.current_user_id() 
RETURNS VARCHAR(64) STABLE LANGUAGE sql AS $$
    SELECT NULLIF(current_setting('app.current_user_id', true), '');
$$;

CREATE OR REPLACE FUNCTION app.current_gym_id() 
RETURNS VARCHAR(64) STABLE LANGUAGE sql AS $$
    SELECT NULLIF(current_setting('app.current_gym_id', true), '');
$$;

-- Secure Super Admin verification against database state
CREATE OR REPLACE FUNCTION app.is_super_admin() 
RETURNS BOOLEAN STABLE SECURITY DEFINER LANGUAGE plpgsql AS $$
BEGIN
    RETURN EXISTS (
        SELECT 1 FROM users
        WHERE id = app.current_user_id()
          AND role = 'super_admin'
          AND is_active = TRUE
    );
END;
$$;

-- Facility Role verification against user_gym_access table
CREATE OR REPLACE FUNCTION app.has_gym_role(p_gym_id VARCHAR(64), VARIADIC p_roles VARCHAR(32)[]) 
RETURNS BOOLEAN STABLE SECURITY DEFINER LANGUAGE plpgsql AS $$
BEGIN
    IF app.is_super_admin() THEN
        RETURN TRUE;
    END IF;
    RETURN EXISTS (
        SELECT 1 FROM user_gym_access
        WHERE user_id = app.current_user_id()
          AND gym_id = p_gym_id
          AND status = 'active'
          AND role = ANY(p_roles)
    );
END;
$$;

-- Facility Member verification (Owner, Trainer, or Member)
CREATE OR REPLACE FUNCTION app.is_gym_member(p_gym_id VARCHAR(64)) 
RETURNS BOOLEAN STABLE SECURITY DEFINER LANGUAGE plpgsql AS $$
BEGIN
    RETURN app.has_gym_role(p_gym_id, 'gym_owner', 'manager', 'trainer', 'gym_member');
END;
$$;
```

### 6.3 Complete SQL Policies for All 23 Gym-Scoped Tables

```sql
-- ============================================================================
-- 1. gyms
-- ============================================================================
ALTER TABLE gyms ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_gyms_select ON gyms FOR SELECT USING (
    status = 'active' 
    OR app.is_super_admin() 
    OR owner_id = app.current_user_id()
    OR app.is_gym_member(id)
);

CREATE POLICY policy_gyms_insert ON gyms FOR INSERT WITH CHECK (
    app.is_super_admin() 
    OR owner_id = app.current_user_id()
);

CREATE POLICY policy_gyms_update ON gyms FOR UPDATE USING (
    app.is_super_admin() 
    OR owner_id = app.current_user_id()
) WITH CHECK (
    app.is_super_admin() 
    OR owner_id = app.current_user_id()
);

CREATE POLICY policy_gyms_delete ON gyms FOR DELETE USING (
    app.is_super_admin()
);

-- ============================================================================
-- 2. user_gym_access
-- ============================================================================
ALTER TABLE user_gym_access ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_uga_select ON user_gym_access FOR SELECT USING (
    user_id = app.current_user_id()
    OR app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_uga_insert ON user_gym_access FOR INSERT WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_uga_update ON user_gym_access FOR UPDATE USING (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
) WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_uga_delete ON user_gym_access FOR DELETE USING (
    app.has_gym_role(gym_id, 'gym_owner')
);

-- ============================================================================
-- 3. team_members
-- ============================================================================
ALTER TABLE team_members ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_team_members_select ON team_members FOR SELECT USING (
    app.has_gym_role(gym_id, 'gym_owner', 'manager', 'trainer', 'receptionist')
);

CREATE POLICY policy_team_members_insert ON team_members FOR INSERT WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_team_members_update ON team_members FOR UPDATE USING (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
) WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_team_members_delete ON team_members FOR DELETE USING (
    app.has_gym_role(gym_id, 'gym_owner')
);

-- ============================================================================
-- 4. team_invites
-- ============================================================================
ALTER TABLE team_invites ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_team_invites_select ON team_invites FOR SELECT USING (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_team_invites_insert ON team_invites FOR INSERT WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_team_invites_update ON team_invites FOR UPDATE USING (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
) WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_team_invites_delete ON team_invites FOR DELETE USING (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

-- ============================================================================
-- 5. gym_brandings
-- ============================================================================
ALTER TABLE gym_brandings ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_branding_select ON gym_brandings FOR SELECT USING (TRUE); -- Publicly viewable for member portals

CREATE POLICY policy_branding_insert ON gym_brandings FOR INSERT WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner')
);

CREATE POLICY policy_branding_update ON gym_brandings FOR UPDATE USING (
    app.has_gym_role(gym_id, 'gym_owner')
) WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner')
);

CREATE POLICY policy_branding_delete ON gym_brandings FOR DELETE USING (
    app.is_super_admin()
);

-- ============================================================================
-- 6. gym_gallery_items
-- ============================================================================
ALTER TABLE gym_gallery_items ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_gallery_select ON gym_gallery_items FOR SELECT USING (TRUE);

CREATE POLICY policy_gallery_insert ON gym_gallery_items FOR INSERT WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_gallery_update ON gym_gallery_items FOR UPDATE USING (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
) WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_gallery_delete ON gym_gallery_items FOR DELETE USING (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

-- ============================================================================
-- 7. gym_claims
-- ============================================================================
ALTER TABLE gym_claims ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_claims_select ON gym_claims FOR SELECT USING (
    claimant_user_id = app.current_user_id() 
    OR app.is_super_admin()
);

CREATE POLICY policy_claims_insert ON gym_claims FOR INSERT WITH CHECK (
    claimant_user_id = app.current_user_id()
);

CREATE POLICY policy_claims_update ON gym_claims FOR UPDATE USING (
    app.is_super_admin()
) WITH CHECK (
    app.is_super_admin()
);

CREATE POLICY policy_claims_delete ON gym_claims FOR DELETE USING (
    app.is_super_admin()
);

-- ============================================================================
-- 8. gym_entitlements
-- ============================================================================
ALTER TABLE gym_entitlements ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_entitlements_select ON gym_entitlements FOR SELECT USING (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_entitlements_insert ON gym_entitlements FOR INSERT WITH CHECK (
    app.is_super_admin()
);

CREATE POLICY policy_entitlements_update ON gym_entitlements FOR UPDATE USING (
    app.is_super_admin()
) WITH CHECK (
    app.is_super_admin()
);

CREATE POLICY policy_entitlements_delete ON gym_entitlements FOR DELETE USING (
    app.is_super_admin()
);

-- ============================================================================
-- 9. gym_plans
-- ============================================================================
ALTER TABLE gym_plans ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_plans_select ON gym_plans FOR SELECT USING (
    is_active = TRUE 
    OR app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_plans_insert ON gym_plans FOR INSERT WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_plans_update ON gym_plans FOR UPDATE USING (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
) WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_plans_delete ON gym_plans FOR DELETE USING (
    app.has_gym_role(gym_id, 'gym_owner')
);

-- ============================================================================
-- 10. gym_members
-- ============================================================================
ALTER TABLE gym_members ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_members_select ON gym_members FOR SELECT USING (
    user_id = app.current_user_id() 
    OR app.has_gym_role(gym_id, 'gym_owner', 'manager', 'trainer', 'receptionist')
);

CREATE POLICY policy_members_insert ON gym_members FOR INSERT WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist')
);

CREATE POLICY policy_members_update ON gym_members FOR UPDATE USING (
    app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist')
) WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist')
);

CREATE POLICY policy_members_delete ON gym_members FOR DELETE USING (
    app.has_gym_role(gym_id, 'gym_owner')
);

-- ============================================================================
-- 11. gym_trainers
-- ============================================================================
ALTER TABLE gym_trainers ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_trainers_select ON gym_trainers FOR SELECT USING (
    is_active = TRUE 
    OR user_id = app.current_user_id()
    OR app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_trainers_insert ON gym_trainers FOR INSERT WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_trainers_update ON gym_trainers FOR UPDATE USING (
    user_id = app.current_user_id() 
    OR app.has_gym_role(gym_id, 'gym_owner', 'manager')
) WITH CHECK (
    user_id = app.current_user_id() 
    OR app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_trainers_delete ON gym_trainers FOR DELETE USING (
    app.has_gym_role(gym_id, 'gym_owner')
);

-- ============================================================================
-- 12. trainer_availabilities
-- ============================================================================
ALTER TABLE trainer_availabilities ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_trainer_avail_select ON trainer_availabilities FOR SELECT USING (
    app.is_gym_member(gym_id)
);

CREATE POLICY policy_trainer_avail_insert ON trainer_availabilities FOR INSERT WITH CHECK (
    EXISTS (SELECT 1 FROM gym_trainers WHERE id = trainer_id AND user_id = app.current_user_id())
    OR app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_trainer_avail_update ON trainer_availabilities FOR UPDATE USING (
    EXISTS (SELECT 1 FROM gym_trainers WHERE id = trainer_id AND user_id = app.current_user_id())
    OR app.has_gym_role(gym_id, 'gym_owner', 'manager')
) WITH CHECK (
    EXISTS (SELECT 1 FROM gym_trainers WHERE id = trainer_id AND user_id = app.current_user_id())
    OR app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_trainer_avail_delete ON trainer_availabilities FOR DELETE USING (
    app.has_gym_role(gym_id, 'gym_owner')
);

-- ============================================================================
-- 13. gym_group_classes
-- NOTE: Corrected to eliminate global cross-gym public exposure
-- ============================================================================
ALTER TABLE gym_group_classes ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_classes_select ON gym_group_classes FOR SELECT USING (
    app.has_gym_role(gym_id, 'gym_owner', 'manager', 'trainer', 'gym_member')
    OR (is_active = TRUE AND gym_id = app.current_gym_id()) -- Scoped to visited gym storefront
);

CREATE POLICY policy_classes_insert ON gym_group_classes FOR INSERT WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_classes_update ON gym_group_classes FOR UPDATE USING (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
) WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_classes_delete ON gym_group_classes FOR DELETE USING (
    app.has_gym_role(gym_id, 'gym_owner')
);

-- ============================================================================
-- 14. class_enrollments
-- ============================================================================
ALTER TABLE class_enrollments ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_enrollments_select ON class_enrollments FOR SELECT USING (
    user_id = app.current_user_id()
    OR app.has_gym_role(gym_id, 'gym_owner', 'manager', 'trainer', 'receptionist')
);

CREATE POLICY policy_enrollments_insert ON class_enrollments FOR INSERT WITH CHECK (
    user_id = app.current_user_id()
    OR (booking_type = 'guest' AND gym_id = app.current_gym_id())
    OR app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist')
);

CREATE POLICY policy_enrollments_update ON class_enrollments FOR UPDATE USING (
    user_id = app.current_user_id()
    OR app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist')
) WITH CHECK (
    user_id = app.current_user_id()
    OR app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist')
);

CREATE POLICY policy_enrollments_delete ON class_enrollments FOR DELETE USING (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

-- ============================================================================
-- 15. pt_packages
-- ============================================================================
ALTER TABLE pt_packages ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_pt_packages_select ON pt_packages FOR SELECT USING (
    is_active = TRUE 
    OR app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_pt_packages_insert ON pt_packages FOR INSERT WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_pt_packages_update ON pt_packages FOR UPDATE USING (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
) WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_pt_packages_delete ON pt_packages FOR DELETE USING (
    app.has_gym_role(gym_id, 'gym_owner')
);

-- ============================================================================
-- 16. pt_sessions
-- ============================================================================
ALTER TABLE pt_sessions ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_pt_sessions_select ON pt_sessions FOR SELECT USING (
    EXISTS (SELECT 1 FROM gym_members WHERE id = member_id AND user_id = app.current_user_id())
    OR EXISTS (SELECT 1 FROM gym_trainers WHERE id = trainer_id AND user_id = app.current_user_id())
    OR app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_pt_sessions_insert ON pt_sessions FOR INSERT WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager', 'trainer')
);

CREATE POLICY policy_pt_sessions_update ON pt_sessions FOR UPDATE USING (
    EXISTS (SELECT 1 FROM gym_trainers WHERE id = trainer_id AND user_id = app.current_user_id())
    OR app.has_gym_role(gym_id, 'gym_owner', 'manager')
) WITH CHECK (
    EXISTS (SELECT 1 FROM gym_trainers WHERE id = trainer_id AND user_id = app.current_user_id())
    OR app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_pt_sessions_delete ON pt_sessions FOR DELETE USING (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

-- ============================================================================
-- 17. gym_invoices
-- ============================================================================
ALTER TABLE gym_invoices ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_invoices_select ON gym_invoices FOR SELECT USING (
    EXISTS (SELECT 1 FROM gym_members WHERE id = member_id AND user_id = app.current_user_id())
    OR app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist')
);

CREATE POLICY policy_invoices_insert ON gym_invoices FOR INSERT WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist')
);

CREATE POLICY policy_invoices_update ON gym_invoices FOR UPDATE USING (
    app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist')
) WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist')
);

CREATE POLICY policy_invoices_delete ON gym_invoices FOR DELETE USING (
    app.has_gym_role(gym_id, 'gym_owner')
);

-- ============================================================================
-- 18. gym_payments
-- ============================================================================
ALTER TABLE gym_payments ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_gym_payments_select ON gym_payments FOR SELECT USING (
    EXISTS (SELECT 1 FROM gym_members WHERE id = member_id AND user_id = app.current_user_id())
    OR app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist')
);

CREATE POLICY policy_gym_payments_insert ON gym_payments FOR INSERT WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist')
);

CREATE POLICY policy_gym_payments_update ON gym_payments FOR UPDATE USING (
    app.has_gym_role(gym_id, 'gym_owner')
) WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner')
);

CREATE POLICY policy_gym_payments_delete ON gym_payments FOR DELETE USING (
    app.has_gym_role(gym_id, 'gym_owner')
);

-- ============================================================================
-- 19. gym_attendance
-- ============================================================================
ALTER TABLE gym_attendance ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_attendance_select ON gym_attendance FOR SELECT USING (
    EXISTS (SELECT 1 FROM gym_members WHERE id = member_id AND user_id = app.current_user_id())
    OR app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist')
);

CREATE POLICY policy_attendance_insert ON gym_attendance FOR INSERT WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist')
);

CREATE POLICY policy_attendance_update ON gym_attendance FOR UPDATE USING (
    app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist')
) WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist')
);

CREATE POLICY policy_attendance_delete ON gym_attendance FOR DELETE USING (
    app.has_gym_role(gym_id, 'gym_owner')
);

-- ============================================================================
-- 20. gym_expenses
-- ============================================================================
ALTER TABLE gym_expenses ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_expenses_select ON gym_expenses FOR SELECT USING (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_expenses_insert ON gym_expenses FOR INSERT WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_expenses_update ON gym_expenses FOR UPDATE USING (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
) WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_expenses_delete ON gym_expenses FOR DELETE USING (
    app.has_gym_role(gym_id, 'gym_owner')
);

-- ============================================================================
-- 21. gym_announcements
-- ============================================================================
ALTER TABLE gym_announcements ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_announcements_select ON gym_announcements FOR SELECT USING (
    app.is_gym_member(gym_id)
);

CREATE POLICY policy_announcements_insert ON gym_announcements FOR INSERT WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_announcements_update ON gym_announcements FOR UPDATE USING (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
) WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_announcements_delete ON gym_announcements FOR DELETE USING (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

-- ============================================================================
-- 22. gym_messages
-- ============================================================================
ALTER TABLE gym_messages ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_gym_messages_select ON gym_messages FOR SELECT USING (
    app.is_gym_member(gym_id)
);

CREATE POLICY policy_gym_messages_insert ON gym_messages FOR INSERT WITH CHECK (
    app.is_gym_member(gym_id) AND sender_id = app.current_user_id()
);

CREATE POLICY policy_gym_messages_update ON gym_messages FOR UPDATE USING (
    sender_id = app.current_user_id()
) WITH CHECK (
    sender_id = app.current_user_id()
);

CREATE POLICY policy_gym_messages_delete ON gym_messages FOR DELETE USING (
    sender_id = app.current_user_id() 
    OR app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

-- ============================================================================
-- 23. gym_competitions
-- ============================================================================
ALTER TABLE gym_competitions ENABLE ROW LEVEL SECURITY;

CREATE POLICY policy_competitions_select ON gym_competitions FOR SELECT USING (
    app.is_gym_member(gym_id)
);

CREATE POLICY policy_competitions_insert ON gym_competitions FOR INSERT WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_competitions_update ON gym_competitions FOR UPDATE USING (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
) WITH CHECK (
    app.has_gym_role(gym_id, 'gym_owner', 'manager')
);

CREATE POLICY policy_competitions_delete ON gym_competitions FOR DELETE USING (
    app.has_gym_role(gym_id, 'gym_owner')
);
```

---

## 7. CROSS-GYM RELATIONAL INTEGRITY DESIGN

Standard relational databases allow foreign keys to match primary keys across arbitrary rows unless multi-column composite constraints are enforced. In a multi-tenant fitness system, single-column foreign keys permit dangerous cross-tenant pollution:
- An instructor from *Gym A* could be assigned to teach a class at *Gym B*.
- A member from *Gym B* could be registered in a session at *Gym A*.
- A membership plan defined at *Gym A* could be attached to a member at *Gym B*.

### 7.1 Composite Foreign Key Architecture
To mathematically eliminate cross-gym entity mixing at the database storage engine layer:
1. Every target table exposes a composite unique constraint containing its tenant scope and primary key: `CONSTRAINT uq_<table>_gym_id UNIQUE (gym_id, id)`.
2. Every child table includes both `gym_id` and the entity ID column, bound by a composite foreign key: `FOREIGN KEY (gym_id, <entity>_id) REFERENCES <table>(gym_id, id)`.

```mermaid
flowchart TD
    subgraph GymTenantA ["Facility: Gym Apex (gym-apex-1)"]
        G1[gyms: gym-apex-1]
        T1[gym_trainers: trainer-1, gym-apex-1]
        M1[gym_members: member-1, gym-apex-1]
        P1[gym_plans: plan-pro-1, gym-apex-1]
        C1[gym_group_classes: class-1, gym-apex-1]
    end

    subgraph GymTenantB ["Facility: Titan Fitness (gym-titan-2)"]
        G2[gyms: gym-titan-2]
        T2[gym_trainers: trainer-2, gym-titan-2]
        M2[gym_members: member-2, gym-titan-2]
    end

    C1 -->|"Composite FK (gym_id, instructor_id)"| T1
    C1 -.->|"BLOCKED BY DATABASE ENGINE"| T2
    M1 -->|"Composite FK (gym_id, plan_id)"| P1
    M2 -.->|"BLOCKED BY DATABASE ENGINE"| P1
```

### 7.2 Database Enforcement Proof
When an application bug or compromised script attempts to link entities across facilities:

```sql
-- ATTEMPT: Assign Titan Fitness trainer (trainer-titan-2) to an Apex Athletic class (class-apex-1)
INSERT INTO gym_group_classes (
    id, gym_id, name, instructor_name, instructor_id, day_of_week, start_time, end_time
) VALUES (
    'class-apex-99', 
    'gym-apex-1',  -- Gym A
    'Morning Powerlifting', 
    'Alex Titan', 
    'trainer-titan-2', -- Belonging to Gym B!
    'Monday', '07:00:00', '08:00:00'
);
```

**PostgreSQL Storage Engine Response:**
```text
ERROR: insert or update on table "gym_group_classes" violates foreign key constraint "fk_gym_classes_instructor"
DETAIL: Key (gym_id, instructor_id)=(gym-apex-1, trainer-titan-2) is not present in table "gym_trainers".
SQLSTATE: 23503
```
Because `trainer-titan-2` only exists with `gym_id = 'gym-titan-2'`, the composite key `('gym-apex-1', 'trainer-titan-2')` does not exist in `gym_trainers`, causing PostgreSQL to abort the transaction with zero risk of silent cross-tenant pollution.
"""

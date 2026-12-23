# scratch/final_report_part3.py
# Section 5: Relationship & Foreign-Key Definitions
# Section 6: Complete RLS Policies & Hardened SECURITY DEFINER Functions
# Section 7: Cross-Gym Relational Integrity & Composite Deletion Design

PART3 = """## 5. COMPLETE RELATIONSHIP AND FOREIGN-KEY DEFINITIONS

Every relational connection across all 54 tables is explicitly documented below. Each relationship is classified into its structural category: Strict FK, Composite FK, Nullable FK, Deliberate Immutable Snapshot, or Documented Exception:

| Source Table & Column | Target Table & Column | Relational Classification | ON DELETE Action | Business Rationale & Integrity Purpose |
| :--- | :--- | :---: | :---: | :--- |
| `user_profiles.user_id` | `users.id` | Nullable FK (1:1) | `CASCADE` | Nullable to allow orphan coach profiles (e.g. `trainer-1`) before user registration. Cascades if user is deleted. |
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
| `gym_members.(gym_id, plan_id)` | `gym_plans.(gym_id, id)` | **Composite FK** (M:1) | `RESTRICT` | **Prevents cross-gym plan assignment.** Cannot delete plan with active members. |
| `gym_members.(gym_id, assigned_trainer_id)` | `gym_trainers.(gym_id, id)` | **Composite FK** (M:1) | `RESTRICT` | **Prevents cross-gym trainer assignment.** Cannot delete trainer with assigned members. |
| `gym_group_classes.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Scopes group fitness class schedule to facility. |
| `gym_group_classes.(gym_id, instructor_id)` | `gym_trainers.(gym_id, id)` | **Composite FK** (M:1) | `RESTRICT` | **Prevents cross-gym instructor assignment.** Protects gym_id from NULL corruption. |
| `class_enrollments.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Scopes class booking to facility tenant. |
| `class_enrollments.(gym_id, class_id)` | `gym_group_classes.(gym_id, id)` | **Composite FK** (M:1) | `CASCADE` | Enforces that class belongs to the enrollment's gym. Cascades if class is cancelled. |
| `class_enrollments.(gym_id, member_id)` | `gym_members.(gym_id, id)` | **Composite FK** (M:1) | `RESTRICT` | **Prevents cross-gym member enrollment.** Registered member must belong to class gym. |
| `class_enrollments.user_id` | `users.id` | Nullable FK (M:1) | `SET NULL` | Nullable for guest walk-ins; links upon account conversion. |
| `pt_packages.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Scopes PT package offerings to facility. |
| `pt_sessions.gym_id` | `gyms.id` | Strict FK (M:1) | `CASCADE` | Scopes PT session booking to facility tenant. |
| `pt_sessions.(gym_id, trainer_id)` | `gym_trainers.(gym_id, id)` | **Composite FK** (M:1) | `RESTRICT` | **Prevents cross-gym trainer booking.** Trainer must belong to session gym. |
| `pt_sessions.(gym_id, member_id)` | `gym_members.(gym_id, id)` | **Composite FK** (M:1) | `RESTRICT` | **Prevents cross-gym member booking.** Trainee must belong to session gym. |
| `pt_sessions.(gym_id, package_id)` | `pt_packages.(gym_id, id)` | **Composite FK** (M:1) | `RESTRICT` | Ensures redeemed package was sold by the session's gym. |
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

## 6. COMPLETE ROW-LEVEL SECURITY (RLS) POLICIES & SECURITY DEFINER FUNCTIONS

-- ============================================================================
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


### 6.1 Hardened SECURITY DEFINER Functions with Protected search_path
To prevent `search_path` hijacking attacks (where a malicious user creates temporary objects mimicking standard library tables), all `SECURITY DEFINER` functions explicitly set `search_path = app, public, pg_temp`:

```sql
-- Safe session parameter accessors
CREATE OR REPLACE FUNCTION app.current_user_id() 
RETURNS VARCHAR(64) STABLE 
SET search_path = app, public, pg_temp
LANGUAGE sql AS $$
    SELECT NULLIF(current_setting('app.current_user_id', true), '');
$$;

CREATE OR REPLACE FUNCTION app.current_gym_id() 
RETURNS VARCHAR(64) STABLE 
SET search_path = app, public, pg_temp
LANGUAGE sql AS $$
    SELECT NULLIF(current_setting('app.current_gym_id', true), '');
$$;

-- Secure Super Admin verification against database state
-- Never trusts caller-controlled parameters
CREATE OR REPLACE FUNCTION app.is_super_admin() 
RETURNS BOOLEAN STABLE SECURITY DEFINER 
SET search_path = app, public, pg_temp
LANGUAGE plpgsql AS $$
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
RETURNS BOOLEAN STABLE SECURITY DEFINER 
SET search_path = app, public, pg_temp
LANGUAGE plpgsql AS $$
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
RETURNS BOOLEAN STABLE SECURITY DEFINER 
SET search_path = app, public, pg_temp
LANGUAGE plpgsql AS $$
BEGIN
    RETURN app.has_gym_role(p_gym_id, 'gym_owner', 'manager', 'trainer', 'gym_member');
END;
$$;

-- ============================================================================
-- FUNCTION PERMISSIONS & OWNERSHIP HARDENING (FINDING A)
-- ============================================================================
-- 1. Revoke public usage on schema app
REVOKE ALL ON SCHEMA app FROM PUBLIC;
GRANT USAGE ON SCHEMA app TO shadow_app_user;

-- 2. Revoke default PUBLIC execution on all functions in schema app
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA app REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- 3. Explicitly grant execution ONLY to application database role
GRANT EXECUTE ON FUNCTION app.current_user_id() TO shadow_app_user;
GRANT EXECUTE ON FUNCTION app.current_gym_id() TO shadow_app_user;
GRANT EXECUTE ON FUNCTION app.is_super_admin() TO shadow_app_user;
GRANT EXECUTE ON FUNCTION app.has_gym_role(VARCHAR, VARCHAR[]) TO shadow_app_user;
GRANT EXECUTE ON FUNCTION app.is_gym_member(VARCHAR) TO shadow_app_user;

-- 4. Explicit function ownership assigned to administrative role
ALTER FUNCTION app.current_user_id() OWNER TO postgres;
ALTER FUNCTION app.current_gym_id() OWNER TO postgres;
ALTER FUNCTION app.is_super_admin() OWNER TO postgres;
ALTER FUNCTION app.has_gym_role(VARCHAR, VARCHAR[]) OWNER TO postgres;
ALTER FUNCTION app.is_gym_member(VARCHAR) OWNER TO postgres;
```

### 6.2 Complete SQL Policies for All 31 Gym-Scoped Tables (124 Production Policies)

```sql
-- 1. gyms
ALTER TABLE gyms ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_gyms_select ON gyms FOR SELECT USING (status = 'active' OR app.is_super_admin() OR owner_id = app.current_user_id() OR app.is_gym_member(id));
CREATE POLICY policy_gyms_insert ON gyms FOR INSERT WITH CHECK (app.is_super_admin() OR owner_id = app.current_user_id());
CREATE POLICY policy_gyms_update ON gyms FOR UPDATE USING (app.is_super_admin() OR owner_id = app.current_user_id()) WITH CHECK (app.is_super_admin() OR owner_id = app.current_user_id());
CREATE POLICY policy_gyms_delete ON gyms FOR DELETE USING (app.is_super_admin());

-- 2. user_gym_access
ALTER TABLE user_gym_access ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_uga_select ON user_gym_access FOR SELECT USING (user_id = app.current_user_id() OR app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_uga_insert ON user_gym_access FOR INSERT WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_uga_update ON user_gym_access FOR UPDATE USING (app.has_gym_role(gym_id, 'gym_owner', 'manager')) WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_uga_delete ON user_gym_access FOR DELETE USING (app.has_gym_role(gym_id, 'gym_owner'));

-- 3. team_members
ALTER TABLE team_members ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_team_members_select ON team_members FOR SELECT USING (app.has_gym_role(gym_id, 'gym_owner', 'manager', 'trainer', 'receptionist'));
CREATE POLICY policy_team_members_insert ON team_members FOR INSERT WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_team_members_update ON team_members FOR UPDATE USING (app.has_gym_role(gym_id, 'gym_owner', 'manager')) WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_team_members_delete ON team_members FOR DELETE USING (app.has_gym_role(gym_id, 'gym_owner'));

-- 4. team_invites
ALTER TABLE team_invites ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_team_invites_select ON team_invites FOR SELECT USING (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_team_invites_insert ON team_invites FOR INSERT WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_team_invites_update ON team_invites FOR UPDATE USING (app.has_gym_role(gym_id, 'gym_owner', 'manager')) WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_team_invites_delete ON team_invites FOR DELETE USING (app.has_gym_role(gym_id, 'gym_owner', 'manager'));

-- 5. gym_brandings
ALTER TABLE gym_brandings ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_branding_select ON gym_brandings FOR SELECT USING (TRUE);
CREATE POLICY policy_branding_insert ON gym_brandings FOR INSERT WITH CHECK (app.has_gym_role(gym_id, 'gym_owner'));
CREATE POLICY policy_branding_update ON gym_brandings FOR UPDATE USING (app.has_gym_role(gym_id, 'gym_owner')) WITH CHECK (app.has_gym_role(gym_id, 'gym_owner'));
CREATE POLICY policy_branding_delete ON gym_brandings FOR DELETE USING (app.is_super_admin());

-- 6. gym_gallery_items
ALTER TABLE gym_gallery_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_gallery_select ON gym_gallery_items FOR SELECT USING (TRUE);
CREATE POLICY policy_gallery_insert ON gym_gallery_items FOR INSERT WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_gallery_update ON gym_gallery_items FOR UPDATE USING (app.has_gym_role(gym_id, 'gym_owner', 'manager')) WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_gallery_delete ON gym_gallery_items FOR DELETE USING (app.has_gym_role(gym_id, 'gym_owner', 'manager'));

-- 7. gym_claims
ALTER TABLE gym_claims ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_claims_select ON gym_claims FOR SELECT USING (claimant_user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_claims_insert ON gym_claims FOR INSERT WITH CHECK (claimant_user_id = app.current_user_id());
CREATE POLICY policy_claims_update ON gym_claims FOR UPDATE USING (app.is_super_admin()) WITH CHECK (app.is_super_admin());
CREATE POLICY policy_claims_delete ON gym_claims FOR DELETE USING (app.is_super_admin());

-- 8. gym_entitlements
ALTER TABLE gym_entitlements ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_entitlements_select ON gym_entitlements FOR SELECT USING (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_entitlements_insert ON gym_entitlements FOR INSERT WITH CHECK (app.is_super_admin());
CREATE POLICY policy_entitlements_update ON gym_entitlements FOR UPDATE USING (app.is_super_admin()) WITH CHECK (app.is_super_admin());
CREATE POLICY policy_entitlements_delete ON gym_entitlements FOR DELETE USING (app.is_super_admin());

-- 9. gym_plans
ALTER TABLE gym_plans ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_plans_select ON gym_plans FOR SELECT USING (is_active = TRUE OR app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_plans_insert ON gym_plans FOR INSERT WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_plans_update ON gym_plans FOR UPDATE USING (app.has_gym_role(gym_id, 'gym_owner', 'manager')) WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_plans_delete ON gym_plans FOR DELETE USING (app.has_gym_role(gym_id, 'gym_owner'));

-- 10. gym_members
ALTER TABLE gym_members ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_members_select ON gym_members FOR SELECT USING (user_id = app.current_user_id() OR app.has_gym_role(gym_id, 'gym_owner', 'manager', 'trainer', 'receptionist'));
CREATE POLICY policy_members_insert ON gym_members FOR INSERT WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist'));
CREATE POLICY policy_members_update ON gym_members FOR UPDATE USING (app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist')) WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist'));
CREATE POLICY policy_members_delete ON gym_members FOR DELETE USING (app.has_gym_role(gym_id, 'gym_owner'));

-- 11. gym_trainers
ALTER TABLE gym_trainers ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_trainers_select ON gym_trainers FOR SELECT USING (is_active = TRUE OR user_id = app.current_user_id() OR app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_trainers_insert ON gym_trainers FOR INSERT WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_trainers_update ON gym_trainers FOR UPDATE USING (user_id = app.current_user_id() OR app.has_gym_role(gym_id, 'gym_owner', 'manager')) WITH CHECK (user_id = app.current_user_id() OR app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_trainers_delete ON gym_trainers FOR DELETE USING (app.has_gym_role(gym_id, 'gym_owner'));

-- 12. trainer_availabilities
ALTER TABLE trainer_availabilities ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_trainer_avail_select ON trainer_availabilities FOR SELECT USING (app.is_gym_member(gym_id));
CREATE POLICY policy_trainer_avail_insert ON trainer_availabilities FOR INSERT WITH CHECK (EXISTS (SELECT 1 FROM gym_trainers WHERE id = trainer_id AND user_id = app.current_user_id()) OR app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_trainer_avail_update ON trainer_availabilities FOR UPDATE USING (EXISTS (SELECT 1 FROM gym_trainers WHERE id = trainer_id AND user_id = app.current_user_id()) OR app.has_gym_role(gym_id, 'gym_owner', 'manager')) WITH CHECK (EXISTS (SELECT 1 FROM gym_trainers WHERE id = trainer_id AND user_id = app.current_user_id()) OR app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_trainer_avail_delete ON trainer_availabilities FOR DELETE USING (app.has_gym_role(gym_id, 'gym_owner'));

-- 13. gym_group_classes
ALTER TABLE gym_group_classes ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_classes_select ON gym_group_classes FOR SELECT USING (app.has_gym_role(gym_id, 'gym_owner', 'manager', 'trainer', 'gym_member') OR (is_active = TRUE AND gym_id = app.current_gym_id()));
CREATE POLICY policy_classes_insert ON gym_group_classes FOR INSERT WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_classes_update ON gym_group_classes FOR UPDATE USING (app.has_gym_role(gym_id, 'gym_owner', 'manager')) WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_classes_delete ON gym_group_classes FOR DELETE USING (app.has_gym_role(gym_id, 'gym_owner'));

-- 14. class_enrollments
ALTER TABLE class_enrollments ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_enrollments_select ON class_enrollments FOR SELECT USING (user_id = app.current_user_id() OR app.has_gym_role(gym_id, 'gym_owner', 'manager', 'trainer', 'receptionist'));
CREATE POLICY policy_enrollments_insert ON class_enrollments FOR INSERT WITH CHECK (user_id = app.current_user_id() OR (booking_type = 'guest' AND gym_id = app.current_gym_id()) OR app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist'));
CREATE POLICY policy_enrollments_update ON class_enrollments FOR UPDATE USING (user_id = app.current_user_id() OR app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist')) WITH CHECK (user_id = app.current_user_id() OR app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist'));
CREATE POLICY policy_enrollments_delete ON class_enrollments FOR DELETE USING (app.has_gym_role(gym_id, 'gym_owner', 'manager'));

-- 15. pt_packages
ALTER TABLE pt_packages ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_pt_packages_select ON pt_packages FOR SELECT USING (is_active = TRUE OR app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_pt_packages_insert ON pt_packages FOR INSERT WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_pt_packages_update ON pt_packages FOR UPDATE USING (app.has_gym_role(gym_id, 'gym_owner', 'manager')) WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_pt_packages_delete ON pt_packages FOR DELETE USING (app.has_gym_role(gym_id, 'gym_owner'));

-- 16. pt_sessions
ALTER TABLE pt_sessions ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_pt_sessions_select ON pt_sessions FOR SELECT USING (EXISTS (SELECT 1 FROM gym_members WHERE id = member_id AND user_id = app.current_user_id()) OR EXISTS (SELECT 1 FROM gym_trainers WHERE id = trainer_id AND user_id = app.current_user_id()) OR app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_pt_sessions_insert ON pt_sessions FOR INSERT WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager', 'trainer'));
CREATE POLICY policy_pt_sessions_update ON pt_sessions FOR UPDATE USING (EXISTS (SELECT 1 FROM gym_trainers WHERE id = trainer_id AND user_id = app.current_user_id()) OR app.has_gym_role(gym_id, 'gym_owner', 'manager')) WITH CHECK (EXISTS (SELECT 1 FROM gym_trainers WHERE id = trainer_id AND user_id = app.current_user_id()) OR app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_pt_sessions_delete ON pt_sessions FOR DELETE USING (app.has_gym_role(gym_id, 'gym_owner', 'manager'));

-- 17. gym_invoices
ALTER TABLE gym_invoices ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_invoices_select ON gym_invoices FOR SELECT USING (EXISTS (SELECT 1 FROM gym_members WHERE id = member_id AND user_id = app.current_user_id()) OR app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist'));
CREATE POLICY policy_invoices_insert ON gym_invoices FOR INSERT WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist'));
CREATE POLICY policy_invoices_update ON gym_invoices FOR UPDATE USING (app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist')) WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist'));
CREATE POLICY policy_invoices_delete ON gym_invoices FOR DELETE USING (app.has_gym_role(gym_id, 'gym_owner'));

-- 18. gym_payments
ALTER TABLE gym_payments ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_gym_payments_select ON gym_payments FOR SELECT USING (EXISTS (SELECT 1 FROM gym_members WHERE id = member_id AND user_id = app.current_user_id()) OR app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist'));
CREATE POLICY policy_gym_payments_insert ON gym_payments FOR INSERT WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist'));
CREATE POLICY policy_gym_payments_update ON gym_payments FOR UPDATE USING (app.has_gym_role(gym_id, 'gym_owner')) WITH CHECK (app.has_gym_role(gym_id, 'gym_owner'));
CREATE POLICY policy_gym_payments_delete ON gym_payments FOR DELETE USING (app.has_gym_role(gym_id, 'gym_owner'));

-- 19. gym_attendance
ALTER TABLE gym_attendance ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_attendance_select ON gym_attendance FOR SELECT USING (EXISTS (SELECT 1 FROM gym_members WHERE id = member_id AND user_id = app.current_user_id()) OR app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist'));
CREATE POLICY policy_attendance_insert ON gym_attendance FOR INSERT WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist'));
CREATE POLICY policy_attendance_update ON gym_attendance FOR UPDATE USING (app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist')) WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager', 'receptionist'));
CREATE POLICY policy_attendance_delete ON gym_attendance FOR DELETE USING (app.has_gym_role(gym_id, 'gym_owner'));

-- 20. gym_expenses
ALTER TABLE gym_expenses ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_expenses_select ON gym_expenses FOR SELECT USING (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_expenses_insert ON gym_expenses FOR INSERT WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_expenses_update ON gym_expenses FOR UPDATE USING (app.has_gym_role(gym_id, 'gym_owner', 'manager')) WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_expenses_delete ON gym_expenses FOR DELETE USING (app.has_gym_role(gym_id, 'gym_owner'));

-- 21. gym_announcements
ALTER TABLE gym_announcements ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_announcements_select ON gym_announcements FOR SELECT USING (app.is_gym_member(gym_id));
CREATE POLICY policy_announcements_insert ON gym_announcements FOR INSERT WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_announcements_update ON gym_announcements FOR UPDATE USING (app.has_gym_role(gym_id, 'gym_owner', 'manager')) WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_announcements_delete ON gym_announcements FOR DELETE USING (app.has_gym_role(gym_id, 'gym_owner', 'manager'));

-- 22. gym_messages
ALTER TABLE gym_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_gym_messages_select ON gym_messages FOR SELECT USING (app.is_gym_member(gym_id));
CREATE POLICY policy_gym_messages_insert ON gym_messages FOR INSERT WITH CHECK (app.is_gym_member(gym_id) AND sender_id = app.current_user_id());
CREATE POLICY policy_gym_messages_update ON gym_messages FOR UPDATE USING (sender_id = app.current_user_id()) WITH CHECK (sender_id = app.current_user_id());
CREATE POLICY policy_gym_messages_delete ON gym_messages FOR DELETE USING (sender_id = app.current_user_id() OR app.has_gym_role(gym_id, 'gym_owner', 'manager'));

-- 23. gym_competitions
ALTER TABLE gym_competitions ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_competitions_select ON gym_competitions FOR SELECT USING (app.is_gym_member(gym_id));
CREATE POLICY policy_competitions_insert ON gym_competitions FOR INSERT WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_competitions_update ON gym_competitions FOR UPDATE USING (app.has_gym_role(gym_id, 'gym_owner', 'manager')) WITH CHECK (app.has_gym_role(gym_id, 'gym_owner', 'manager'));
CREATE POLICY policy_competitions_delete ON gym_competitions FOR DELETE USING (app.has_gym_role(gym_id, 'gym_owner'));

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

-- 6. chat_messages (AI Fitness Coach Dialogs: user_id FK; immutable to user UPDATE; user can clear own history)
ALTER TABLE chat_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_chat_messages_select ON chat_messages FOR SELECT USING (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_chat_messages_insert ON chat_messages FOR INSERT WITH CHECK (user_id = app.current_user_id() OR app.is_super_admin());
CREATE POLICY policy_chat_messages_update ON chat_messages FOR UPDATE USING (app.is_super_admin()) WITH CHECK (app.is_super_admin());
CREATE POLICY policy_chat_messages_delete ON chat_messages FOR DELETE USING (user_id = app.current_user_id() OR app.is_super_admin());

-- Grant sanitized public gym directory view access to application role
GRANT SELECT ON public.public_gym_directory TO shadow_app_user;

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


```

---

## 7. CROSS-GYM RELATIONAL INTEGRITY & COMPOSITE DELETION DESIGN

### 7.1 The Composite Foreign-Key Deletion Trap
In PostgreSQL, foreign keys defined across multiple columns behave differently from single-column foreign keys during `ON DELETE SET NULL` operations:
```sql
-- FLAWED DESIGN:
CONSTRAINT fk_gym_classes_instructor 
FOREIGN KEY (gym_id, instructor_id) 
REFERENCES gym_trainers (gym_id, id) 
ON DELETE SET NULL;
```
If a row in `gym_trainers` is deleted, PostgreSQL attempts to set **ALL referencing columns** to `NULL` (both `gym_id` AND `instructor_id`). Because `gym_group_classes.gym_id` is defined as `NOT NULL`, this action results in an immediate constraint violation error:
```text
ERROR: null value in column "gym_id" of relation "gym_group_classes" violates not-null constraint
```
If `gym_id` were mistakenly made nullable, the class would become an orphan record stripped of its tenant ownership, creating massive data corruption.

### 7.2 The Solution: RESTRICT Deletion & Soft-Delete Architecture
To eliminate this vulnerability across all 8 composite relationships:
1. Every composite foreign key is configured with **`ON DELETE RESTRICT`** (with the single exception of `class_enrollments(class_id)` which cascades when a class is deleted).
2. Deleting an active trainer, plan, or package is strictly blocked by the database storage engine if active dependent rows exist.
3. Instead of destructive deletions, commercial entities utilize **Soft Deletion** (`is_active = FALSE` or `status = 'cancelled'`).
4. When an instructor departs, the gym manager explicitly reassigns the classes or sets `instructor_id = NULL` via application update, which modifies only `instructor_id` while keeping `gym_id` 100% intact:
   ```sql
   UPDATE gym_group_classes 
   SET instructor_id = NULL, instructor_name = 'Unassigned Coach' 
   WHERE gym_id = :gym_id AND instructor_id = :departed_trainer_id;
   ```

### 7.3 Composite Foreign Keys Audit Table

| Dependent Table & Columns | Referenced Parent Table & Key | Corrected Action | Tenant Integrity Protection |
| :--- | :--- | :---: | :--- |
| `gym_group_classes(gym_id, instructor_id)` | `gym_trainers(gym_id, id)` | `RESTRICT` | Blocks trainer deletion if assigned to classes. Preserves class `gym_id`. |
| `pt_sessions(gym_id, trainer_id)` | `gym_trainers(gym_id, id)` | `RESTRICT` | Preserves coach attribution on historical PT sessions. |
| `pt_sessions(gym_id, member_id)` | `gym_members(gym_id, id)` | `RESTRICT` | Preserves member booking and payment audit trail. |
| `pt_sessions(gym_id, package_id)` | `pt_packages(gym_id, id)` | `RESTRICT` | Preserves package redemption history. |
| `class_enrollments(gym_id, class_id)` | `gym_group_classes(gym_id, id)` | `CASCADE` | Both share `gym_id`; class deletion cleanly cleans up session bookings. |
| `class_enrollments(gym_id, member_id)` | `gym_members(gym_id, id)` | `RESTRICT` | Prevents deleting member with active class bookings. |
| `gym_members(gym_id, plan_id)` | `gym_plans(gym_id, id)` | `RESTRICT` | Blocks plan deletion while active members are subscribed. |
| `gym_members(gym_id, assigned_trainer_id)` | `gym_trainers(gym_id, id)` | `RESTRICT` | Mandates member reassignment before trainer de-roster. |
"""
